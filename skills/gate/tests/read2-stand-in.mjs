// read2-stand-in.mjs — a stand-in second PC for the r165-read2 tests (not a test file itself).
//
// 2026-12-22 (owner, 1.6.5): "No test may touch the real second PC." The host's name ends in .invalid, so no such machine can
// exist; ssh and scp are small programs in the test's own temp folder that run each command line with cmd.exe in a local
// folder, as the Windows second PC does. Every call is written down in `calls`. Files in its bin folder change what it does:
//   down        no answer at all             name-down   only a saved address answers
//   no-copy     scp fails and names the address           once.mjs    run once, before the first call is answered
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const top = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const REMOTE = path.join(top, 'scripts', 'remote');
export const SCRIPTS = path.join(top, 'skills', 'gate', 'scripts');
export const HOST = 'second-pc-test.invalid';
export const ADDRESS = 'second-pc-address.invalid';
export const windowsOnly = { skip: process.platform !== 'win32' && 'the stand-in second PC runs cmd.exe lines', timeout: 300000 };
for (const k of ['ORCA_BOT_TOOLS_TOKEN', 'ORCA_AGENT_SESSION_ID', 'ORCA_TERMINAL_HANDLE', 'ORCA_USER_DATA_PATH', 'SANAD_TEST_SECOND_PC']) delete process.env[k];
process.env.CLAUDE_CODE_SESSION_ID = '';

let n = 0;
export const newRoot = (name) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
export const write = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
/** git in a throwaway repository, always named by its full path (git -C), and never one outside the temp folder. */
export const gitIn = (dir) => {
  const from = path.relative(fs.realpathSync.native(os.tmpdir()), dir);
  if (!path.isAbsolute(dir) || !from || from.startsWith('..') || path.isAbsolute(from)) throw new Error(`not a folder under the temp folder: ${dir}`);
  return (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
};
/** A repository with one commit, the second PC saved, no task. */
export function repository(root, { files = { 'app.js': 'export const a = 1;\n' }, clone = '', name = 'repo' } = {}) {
  const repo = path.join(root, 'case-' + (++n), name), git = gitIn(repo);
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'work'); git('config', 'core.autocrlf', 'false');
  write(repo, files);
  // Its own message: two repositories with the same files, made in the same second, had the same commit id.
  git('add', '-A'); git('commit', '-qm', `base of case ${n}`);
  git('config', 'sanad.remoteHost', HOST);
  if (clone) git('config', 'sanad.remoteRepo', clone);
  const config = (key) => { try { return git('config', '--local', '--get', key); } catch { return ''; } };
  return { repo, git, config };
}

const FAKE = `import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const d = path.dirname(process.argv[2]), tool = process.argv[3], args = process.argv.slice(4), has = (f) => fs.existsSync(path.join(d, f));
if (has('once.mjs')) { fs.renameSync(path.join(d, 'once.mjs'), path.join(d, 'done.mjs')); spawnSync(process.execPath, [path.join(d, 'done.mjs')], { stdio: 'ignore', windowsHide: true }); }
fs.appendFileSync(path.join(d, 'calls'), JSON.stringify([tool, ...args]) + '\\n');
if (has('down') || (has('name-down') && !args.some((a) => a.startsWith('HostName=')))) { console.error('ssh: connect to ${ADDRESS}: timed out'); process.exit(255); }
const home = fs.readFileSync(path.join(d, 'home'), 'utf8');
if (tool === 'ssh') {
  const r = spawnSync('cmd.exe', ['/d', '/s', '/c', '"' + args.at(-1) + '"'], { cwd: home, env: { ...process.env, USERPROFILE: home }, windowsVerbatimArguments: true, windowsHide: true, stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
if (has('no-copy')) { console.error('ssh: connect to host ${ADDRESS} port 22: timed out'); process.exit(1); }
const words = args.filter((a, i) => a !== '-q' && a !== '-r' && a !== '-o' && args[i - 1] !== '-o'), to = words.pop().replace(/^[^:]*:/, '');
for (const f of words) fs.cpSync(f, fs.existsSync(to) && fs.statSync(to).isDirectory() ? path.join(to, path.basename(f)) : to, { recursive: true });
`;
export function standIn(root) {
  const dir = path.join(root, 'pc-' + (++n)), bin = path.join(dir, 'bin'), home = path.join(dir, 'home of tester');
  for (const d of [bin, home]) fs.mkdirSync(d, { recursive: true });
  write(bin, { 'fake.mjs': FAKE, home });
  for (const tool of ['ssh', 'scp']) {
    fs.writeFileSync(path.join(bin, tool + '.cmd'), `@"${process.execPath}" "%~dp0fake.mjs" "%~f0" ${tool} %*\r\n`);
    // Git Bash (remote-sync.sh) starts this one: its own paths become Windows paths, every other word stays as it is.
    fs.writeFileSync(path.join(bin, tool), `#!/usr/bin/env bash\nd=$(cygpath -m "$(dirname "$0")"); w=()\nfor a in "$@"; do case "$a" in /*) w+=("$(cygpath -m "$a")") ;; *) w+=("$a") ;; esac; done\nMSYS2_ARG_CONV_EXCL='*' exec "${process.execPath.replace(/\\/g, '/')}" "$d/fake.mjs" "$d/${tool}" ${tool} "\${w[@]}"\n`, { mode: 0o755 });
  }
  const gitRoot = path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '..', '..', '..');
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const windows = process.env.SystemRoot || 'C:\\Windows', state = path.join(dir, 'state');
  const basic = [path.dirname(process.execPath), path.join(gitRoot, 'cmd'), path.join(windows, 'System32'), windows];
  const env = { ...base, SANAD_TEST_SECOND_PC: HOST, SANAD_STATE_DIR: state, SANAD_SYNC_RETRY_SECONDS: '0' };
  // The setup's PATH holds no other ssh at all (Windows' own is in a folder of its own that is left out).
  const forNode = { ...env, PATH: [bin, ...basic].join(path.delimiter) };
  const forBash = { ...env, PATH: [bin, path.join(gitRoot, 'usr', 'bin'), ...basic].join(path.delimiter) };
  const start = (exe, args, o) => new Promise((resolve) => {
    const child = spawn(exe, args, { windowsHide: true, ...o });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err, all: out + err }));
  });
  const bash = path.join(gitRoot, 'usr', 'bin', 'bash.exe'), clones = path.join(home, 'sanad-clones');
  const node = (file) => (repo, args = [], more = {}) => start(process.execPath, [file, ...args], { env: { ...forNode, ...more }, cwd: repo });
  return {
    bin, home, state, forNode,
    flag: (f, on = true) => (on ? fs.writeFileSync(path.join(bin, f), '') : fs.rmSync(path.join(bin, f), { force: true })),
    once: (code) => fs.writeFileSync(path.join(bin, 'once.mjs'), code),
    // Every folder there but a sync's own work folder: that one is a git work tree of the clone, so its .git is a file.
    folders: () => (fs.existsSync(clones) ? fs.readdirSync(clones).filter((f) => !fs.statSync(path.join(clones, f, '.git'), { throwIfNoEntry: false })?.isFile()) : []),
    calls: () => (fs.existsSync(path.join(bin, 'calls')) ? fs.readFileSync(path.join(bin, 'calls'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
    host: (repo, more) => node(path.join(REMOTE, 'second-pc.mjs'))(repo, ['host', repo], more),
    setup: (repo, more) => node(path.join(REMOTE, 'second-pc-setup.mjs'))(repo, ['run', repo], more),
    sanad: (repo, args) => node(path.join(SCRIPTS, 'sanad.mjs'))(repo, args),
    sync: (repo, more = {}) => start(bash, [path.join(REMOTE, 'remote-sync.sh')], { env: { ...forBash, ...more }, cwd: repo }),
    script: (repo, name, args) => start(bash, [path.join(REMOTE, name), ...args], { env: forBash, cwd: repo }),
  };
}
/** The text of every file under `dir`. */
export const everyText = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.readFileSync(path.join(f.parentPath || f.path, f.name), 'latin1')).join('\n') : '');
