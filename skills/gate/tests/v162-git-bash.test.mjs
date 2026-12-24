import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bashThere, gitBash } from '../scripts/git-bash.mjs';
import { spawnInJob, spawnLineInJob } from '../scripts/win-job.mjs';
import { hereFallback, runCommand } from '../scripts/evidence.mjs';
import { runChecks } from '../scripts/pre-review.mjs';
import { taskOf } from '../../../scripts/remote/task-folder.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const plugin = path.resolve(here, '..', '..', '..');
const slash = (p) => String(p).replace(/\\/g, '/');
const skip = process.platform !== 'win32' && 'Windows only';
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'git-bash-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });

// 2026-12-18 (owner, bash on the second PC): "make Sanad find Git Bash itself (from Git's install path), never by the bare
// name, and refuse with one clear line when there is none". The notes of the one Codex check of these lines are here too.
/** process.env with another program named bash.exe first on PATH, as Windows' empty WSL launcher is on the second PC. */
function wslFirst(more = []) {
  const dir = path.join(root, 'wsl');
  fs.mkdirSync(dir, { recursive: true });
  const stub = path.join(dir, 'bash.exe');
  if (!fs.existsSync(stub)) fs.copyFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe'), stub);
  const env = { ...process.env };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  env[key] = [dir, ...more, env[key]].join(path.delimiter);
  return env;
}
/** process.env of a PC with git but no Git Bash: git names a folder with no bash, and no install folder holds one. */
function noGitBash() {
  const none = path.join(root, 'none');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:ProgramFiles|ProgramW6432|ProgramFiles\(x86\)|LOCALAPPDATA)$/i.test(k)));
  return { ...env, GIT_EXEC_PATH: path.join(none, 'mingw64', 'libexec', 'git-core'), ProgramFiles: none, ProgramW6432: none, 'ProgramFiles(x86)': none, LOCALAPPDATA: none };
}
const outputOf = (child) => new Promise((resolve) => { let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; }); child.on('error', (e) => resolve(String(e.message))); child.on('close', (code) => resolve(`${code}: ${out.trim()}`)); });

test('[bash] no tool starts bash by its bare name, and no script of the second PC starts another through one', () => {
  const found = [];
  const look = (dir, ext, bad) => {
    for (const f of fs.readdirSync(path.join(plugin, dir))) {
      if (!ext.test(f)) continue;
      fs.readFileSync(path.join(plugin, dir, f), 'utf8').split(/\r?\n/).forEach((l, i) => { if (!/^\s*(?:#|\/\/|\*|echo )/.test(l) && bad.test(l)) found.push(`${dir}/${f}:${i + 1}`); });
    }
  };
  for (const dir of ['skills/gate/scripts', 'scripts', 'scripts/remote', 'hooks', 'hooks/lib']) look(dir, /\.(?:mjs|cjs|js)$/, /(?:spawn|spawnSync|execFile|execFileSync)\(\s*['"`](?:bash|sh)['"`]/);
  look('scripts/remote', /\.sh$/, /(?:^|[\s;&|(])bash +"/);
  assert.deepEqual(found, []);
});

test('[bash] no Git for Windows: one clear line, never the bare name; Git off PATH is found in its install folder', () => {
  const none = { platform: 'win32', env: { ProgramFiles: 'P:\\none' }, execPath: () => '', exists: () => false };
  assert.throws(() => gitBash(none), (e) => /^NO GIT BASH: /.test(e.message) && !/\n/.test(e.message));
  const inFolder = { ...none, env: { ProgramFiles: 'C:\\Apps' }, exists: (p) => /^C:\\Apps\\Git\\(?:usr\\)?bin\\bash\.exe$/.test(p) };
  assert.equal(gitBash(inFolder).exe, 'C:\\Apps\\Git\\usr\\bin\\bash.exe');
  const elsewhere = { ...none, execPath: () => 'D:/Tools/Git/mingw64/libexec/git-core', exists: (p) => /^D:\\Tools\\Git\\/.test(p) };
  assert.equal(gitBash(elsewhere).exe, 'D:\\Tools\\Git\\usr\\bin\\bash.exe');
  assert.equal(gitBash({ ...none, platform: 'linux' }).exe, 'bash', 'elsewhere the system\'s own bash');
});

test('[bash] a project command that starts with bash runs in Git Bash, alone, in a shell line and through a shell', { skip }, async () => {
  const env = wslFirst();
  const options = { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] };
  const real = 'printf ran-; echo a | sed s/a/here/';
  assert.equal(await outputOf(spawnInJob(['bash', '-c', real], options)), '0: ran-here');
  assert.equal(await outputOf(spawnLineInJob('cd . && bash -c "printf ran-; echo a | sed s/a/here/"', options)), '0: ran-here');
  assert.equal(await outputOf(spawnInJob(['cmd', '/d', '/c', 'bash', '-c', 'echo ran-here'], options)), '0: ran-here');
  assert.equal(await outputOf(spawnInJob(['powershell', '-NoProfile', '-Command', "bash -c 'echo ran-here'"], options)), '0: ran-here');
  fs.writeFileSync(path.join(root, 'in.sh'), 'echo ran-here\n');
  assert.equal(await outputOf(spawnLineInJob('bash<in.sh', options)), '0: ran-here');
  // A command that does not name bash keeps the caller's own PATH, to the letter.
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  assert.equal(await outputOf(spawnInJob([process.execPath, '-p', `process.env[${JSON.stringify(key)}]`], options)), `0: ${env[key].trim()}`);
});

test('[bash] a bash.exe in the run\'s own folder, where Windows may look first, is not taken for Git\'s bash', { skip }, async () => {
  wslFirst();
  const look = process.env.NoDefaultCurrentDirectoryInExePath;
  delete process.env.NoDefaultCurrentDirectoryInExePath;
  try { assert.equal(await outputOf(spawnInJob(['bash', '-c', 'echo ran-here'], { cwd: path.join(root, 'wsl'), stdio: ['ignore', 'pipe', 'pipe'] })), '0: ran-here'); }
  finally { if (look !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = look; }
});

test('[bash] the promise breaker runs in Git Bash when another bash comes first; with none, an earlier pass no longer holds', { skip }, () => {
  const repo = path.join(root, 'breaker-repo'), notes = path.join(root, 'breaker-notes'), bin = path.join(root, 'breaker-bin');
  for (const d of [repo, notes, bin]) fs.mkdirSync(d, { recursive: true });
  const g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 't'); g('config', 'user.email', 't@example.invalid'); g('config', 'core.autocrlf', 'false'); g('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, 'a.mjs'), 'export const a = 1;\n'); g('add', 'a.mjs'); g('commit', '-qm', 'base');
  fs.writeFileSync(path.join(repo, 'a.mjs'), 'export const a = "two";\n'); g('commit', '-qam', 'fix');
  const promises = '# What this change promises\n- the order total never goes below zero | test: total.test.mjs keeps zero for a full refund\n';
  fs.writeFileSync(path.join(notes, 'promises.md'), promises);
  const head = `PROMISES TREE: ${g('rev-parse', 'HEAD^{tree}')} ${crypto.createHash('sha256').update(promises).digest('hex')}`;
  // A stand-in codex: it writes the clean report to the file after -o; no model runs.
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && printf '%s\\n%s\\n' '${head}' 'PROMISES: none broken' > "$2"; shift; done\n`);
  const run = (env) => spawnSync(process.execPath, [path.join(scripts, 'promises.mjs'), 'run', '--notes', notes, '--repo', repo, '--base', 'main~1', '--engine', 'codex'], { encoding: 'utf8', windowsHide: true, env });
  let r = run(wslFirst([bin]));
  assert.match(r.stdout, /^PROMISE BREAKER: held /, r.stdout + r.stderr);
  r = run(noGitBash());
  assert.match(r.stdout, /^PROMISE BREAKER: refused — NO GIT BASH: /, r.stdout + r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(notes, 'promise-breaker-receipt.json'), 'utf8')).state, 'broken');
});

test('[bash] run -- "<line>": a copy that cannot find Git Bash starts nothing', { skip }, () => {
  // test-machine-lock.mjs in a folder with only the files it cannot load without: the line must not go to a bare bash.
  const dir = path.join(root, 'alone');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['test-machine-lock.mjs', 'help.mjs', 'is-main.mjs']) fs.copyFileSync(path.join(scripts, f), path.join(dir, f));
  const code = `import(${JSON.stringify(pathToFileURL(path.join(dir, 'test-machine-lock.mjs')).href)}).then((m) => m.launchOf(['echo hi'])).then((h) => console.log('STARTS ' + h.file), (e) => console.log('REFUSED ' + e.message))`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', windowsHide: true });
  assert.match(r.stdout, /^REFUSED .*Git Bash/, r.stdout + r.stderr);
});

test('[bash] with no Git Bash, a held command and a printed step each say the one clear line', { skip }, () => {
  const env = { ...noGitBash(), SANAD_STATE_DIR: path.join(root, 'held-state') };
  const held = spawnSync(process.execPath, [path.join(scripts, 'test-machine-lock.mjs'), 'run', '--', 'bash', 'check.sh'], { cwd: root, encoding: 'utf8', windowsHide: true, env });
  assert.equal(held.status, 127, held.stderr);
  assert.match(held.stderr, /NO GIT BASH: /);
  const code = `import(${JSON.stringify(pathToFileURL(path.join(scripts, 'run-steps.mjs')).href)}).then((m) => m.runShell('echo hi', process.cwd(), (l) => console.log('SAID ' + l))).then((r) => console.log(r.code))`;
  const step = spawnSync(process.execPath, ['-e', code], { cwd: root, encoding: 'utf8', windowsHide: true, env });
  assert.match(step.stdout, /^SAID .*NO GIT BASH: .*\r?\n127/, step.stdout + step.stderr);
});

test('[bash] a proof looks for Git Bash only once it goes to the second PC: placed here, it runs without one', () => {
  const text = fs.readFileSync(path.join(scripts, 'red-proof.mjs'), 'utf8');
  const placed = text.indexOf("if (place.where === 'here') return RUN_HERE;"), asked = text.indexOf('try { gitBash(); }'), held = text.indexOf("holdTestMachine(remoteHost, 'proof'");
  assert.ok(placed > 0 && asked > placed && asked < held, `placed ${placed}, asked ${asked}, held ${held}`);
});

// ---- over ssh: a Windows second PC, whose PATH puts the WSL launcher first ----
// A program named ssh that runs the stand-in below: it answers the look for Git Bash (after a login banner that names a
// folder), the tree questions with the real git, and keeps the check's own line in a file.
const HOST = 'pc2';
const standIn = path.join(root, 'second-pc.cjs');
fs.writeFileSync(standIn, `const fs = require('node:fs'), { execFileSync } = require('node:child_process');
const line = process.argv.slice(3).join(' '), git = process.env.STAND_IN_GIT || '';
if (git === 'lost') process.exit(255);
if (/git --exec-path/.test(line)) {
  if (git === 'lost-look') process.exit(255);
  console.log('C:/Users/tester');
  if (git) console.log('GITBIN=' + git + '/mingw64/libexec/git-core/../../../bin');
  process.exit(0);
}
// 1.6.4 item 8: the look for the raise tool there; this stand-in has none, so the check runs as written.
if (/^if exist "/.test(line) || / - "NOT STARTED: the raise tool there /.test(line)) process.exit(0);
const cd = /^cd \\/d "([^"]+)" && (git .*)$/.exec(line);
// The last part, in brackets, looks for files git leaves out (1.6.5): this clean clone has none, so it prints nothing.
if (cd) { for (const part of cd[2].split(' && ').filter((p) => p[0] !== '(')) process.stdout.write(execFileSync('git', part.split(' ').slice(1).map((w) => w.replace(/\\^\\^/g, '^')), { cwd: cd[1], encoding: 'utf8', windowsHide: true })); process.exit(0); }
fs.appendFileSync(process.env.STAND_IN_LOG, line + '\\n');
`);
const sshCopy = path.join(root, 'ssh.exe');
async function onSecondPc(git, run) {
  const log = path.join(root, `line-${crypto.randomUUID()}.log`);
  Object.assign(process.env, { STAND_IN_GIT: git, STAND_IN_LOG: log });
  if (!fs.existsSync(sshCopy)) fs.copyFileSync(process.execPath, sshCopy);
  try { const result = await run(); return { result, line: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim() : '' }; }
  finally { delete process.env.STAND_IN_GIT; delete process.env.STAND_IN_LOG; }
}

test('[bash] a check sent to the second PC names Git\'s own bash there, and does not start when there is none', { skip }, async () => {
  Object.assign(process.env, { SANAD_CHECK_LOCK_DIR: path.join(root, 'locks'), SANAD_STATE_DIR: path.join(root, 'state') });
  const repo = path.join(root, 'app'), project = slash(path.join(root, 'clone'));
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(process.env.SANAD_STATE_DIR, { recursive: true });
  const g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q'); g('config', 'user.name', 't'); g('config', 'user.email', 't@example.invalid'); g('config', 'core.autocrlf', 'false'); g('config', 'commit.gpgsign', 'false');
  g('config', 'sanad.remoteHost', HOST); g('config', 'sanad.remoteRepo', project); g('config', 'sanad.remoteNode', 'C:/node20/node.exe');
  fs.writeFileSync(path.join(repo, 'check.sh'), 'echo ok\n'); g('add', 'check.sh'); g('commit', '-qm', 'base');
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR });
  const there = taskOf(repo).folder;
  g('clone', '-q', '-c', 'core.autocrlf=false', repo, there);
  const check = (command, more = {}) => () => runCommand({ ...more, executable: sshCopy, args: [standIn, HOST, `cd /d "${there}" && ${command}`], cwd: repo, outputRoot: path.join(root, 'out') });
  let r = await onSecondPc('C:/Program Files/Git', check('bash check.sh'));
  assert.equal(r.result.status, 'passed', r.result.reason);
  assert.equal(r.line, `set "PATH=C:\\node20;C:\\Program Files\\Git\\bin;%PATH%" && cd /d "${there}" && bash check.sh`);
  r = await onSecondPc('', check('bash check.sh'));
  assert.equal(r.result.status, 'failed');
  assert.match(String(r.result.reason), /^NO GIT BASH: .*pc2/);
  assert.equal(r.line, '', 'nothing ran there');
  r = await onSecondPc('', check('bash check.sh', { secrets: ['Git for Windows'] }));
  assert.match(String(r.result.reason), /^NO GIT BASH: .*\[REDACTED\]/, 'a secret word stays out of the reason');
  assert.doesNotMatch(String(r.result.reason), /Git for Windows/);
  // No answer to the look: the spec's own command for this PC may run instead, as for every lost answer before the check.
  r = await onSecondPc('lost-look', check('bash check.sh'));
  assert.equal(hereFallback({ here: { executable: 'node', args: ['-e', '0'], cwd: repo } }, r.result), true, r.result.reason);
  assert.equal(r.line, '');
  // A check that does not name bash asks nothing more and goes as before.
  r = await onSecondPc('', check('npm test'));
  assert.equal(r.line, `set "PATH=C:\\node20;%PATH%" && cd /d "${there}" && npm test`);
});

test('[bash] a build sent to the second PC names Git\'s own bash there; no answer reads as a lost connection', { skip }, async () => {
  const build = (line) => () => runChecks([{ name: 'build .', cmd: sshCopy, args: [standIn, HOST, line], cwd: root, remote: true }]);
  let r = await onSecondPc('D:/Git', build('cd /d D:\\work && bash build.sh'));
  assert.equal(r.result[0].code, 0, r.result[0].out);
  assert.equal(r.line, 'set "PATH=D:\\Git\\bin;%PATH%" && cd /d D:\\work && bash build.sh');
  r = await onSecondPc('', build('cd /d D:\\work && bash build.sh'));
  assert.deepEqual([r.result[0].code, /^NO GIT BASH: /.test(r.result[0].out), r.line], [1, true, '']);
  r = await onSecondPc('lost', build('cd /d D:\\work && bash build.sh'));
  assert.equal(r.result[0].code, 255);
});

test('[bash] only a program counts: a folder or an argument that holds the word bash asks the second PC nothing', async () => {
  const ssh = path.join(root, 'no-such-ssh');
  for (const line of ['cd /d "D:\\Git Bash Projects\\app" && npm test', 'cd /d D:\\work && npm test -- bash', 'cd /d D:\\work && node bash.mjs']) assert.deepEqual(await bashThere(line, { ssh }), { line });
  for (const line of ['bash a.sh', 'cd /d D:\\work && "bash" a.sh', 'cmd /c "bash a.sh"', 'cd x&&call bash.exe a.sh']) assert.ok((await bashThere(line, { ssh })).lost, line);
});
