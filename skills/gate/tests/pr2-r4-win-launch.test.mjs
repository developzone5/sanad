// 2026-12-13 (Codex re-check r2, PR 110 F3, F4, F5, F12): how Sanad starts the developer's own commands on Windows.
// F3: a proof of 155 test paths sent to a Windows test machine built an ssh command past the 8191 characters cmd.exe
// there reads ("The command line is too long."): the proof failed before any test ran. It is now a setup stop before the
// machine is held or synced. F4: one \" in a line (`"say \"hi\""`) sent the whole line to cmd.exe, so ^ and "%OS%" of its
// other words changed. F5: a named build sent to a Windows test machine went to its cmd.exe as written (^ dropped, %OS%
// expanded). F12: a build line `call node --version` started `call` as a program: spawn call ENOENT.
// The choice of words is unit-tested on every platform (a Linux platform argument or a POSIX test machine keeps the line
// as before); the real starts through cmd.exe run only on Windows.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const load = async (name) => { try { return await import(pathToFileURL(path.join(scripts, name)).href); } catch { return {}; } };
const wc = await load('win-command.mjs');
const rp = await load('red-proof.mjs');
const pre = await load('pre-review.mjs');
const record = await load('proof-record.mjs');

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r4-win-launch-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'locks');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.SANAD_MACHINE_HELD;

const WIN = process.platform === 'win32';
const manyPaths = (count) => Array.from({ length: count }, (_, i) => `tests/feature folder ${i}/case with spaces ${i}.test.cjs`);

// A program in `dir` that writes the words it was given to the file REC_OUT names; `name` (a .cmd) forwards to it.
let n = 0;
function recorder(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rec.cjs'), "require('fs').writeFileSync(process.env.REC_OUT, JSON.stringify(process.argv.slice(2)));\n");
  if (name) fs.writeFileSync(path.join(dir, name), `@"${process.execPath}" "%~dp0rec.cjs" %*\r\n`);
}
function recFile() {
  const file = path.join(root, `rec-${++n}.json`);
  process.env.REC_OUT = file;
  return file;
}
const words = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

test('[r4 110 F3] a proof command longer than cmd.exe reads is an error for a Windows test machine only', () => {
  assert.equal(typeof rp.remoteLineError, 'function', 'red-proof.mjs exports remoteLineError');
  const long = 'node red-proof.mjs -- node --test ' + manyPaths(155).map((p) => `"${p}"`).join(' ');
  assert.ok(long.length > 8191, 'the input is past the limit: ' + long.length);
  const e = rp.remoteLineError(long, { windows: true });
  assert.equal(e?.code, 'E2BIG');
  assert.match(e.message, new RegExp(`the command for the test machine is ${long.length} characters, over the 8191 its cmd\\.exe reads`));
  assert.equal(rp.remoteLineError('node red-proof.mjs -- node --test a.test.cjs', { windows: true }), null, 'a short line starts');
  assert.equal(rp.remoteLineError(long, { windows: false }), null, 'a POSIX test machine has no such limit: as before');
});

// A repository whose second PC (a Windows clone, an address that never resolves) the owner asked for, with one break.
function remoteRepo(name) {
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  fs.writeFileSync(path.join(repo, 'rule.cjs'), 'module.exports = { blocks: true };\n');
  git('add', 'rule.cjs'); git('commit', '-qm', 'rule');
  fs.writeFileSync(path.join(repo, 'a.test.cjs'), "describe('form', () => {\n  it('saves nothing', () => {});\n});\n");
  const breaks = path.join(root, name + '-breaks.json');
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'the rule does not block', file: 'rule.cjs', find: 'blocks: true', put: 'blocks: false', mustFail: ['saves nothing'] }]));
  git('config', 'sanad.remoteHost', 'pc-test.invalid'); git('config', 'sanad.remoteRepo', 'C:/r/repo');
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR, merged: true });
  // A stand-in for the sync script: it leaves a mark, and says the machine does not answer.
  const remoteDir = path.join(root, name + '-remote');
  fs.mkdirSync(remoteDir);
  const mark = path.join(root, name + '-synced.txt');
  fs.writeFileSync(path.join(remoteDir, 'remote-sync.sh'), `echo called > '${mark.replace(/\\/g, '/')}'\necho "REMOTE-DOWN: pc-test.invalid does not answer"\nexit 4\n`);
  const proof = (command) => spawnSync(process.execPath, [path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--base', 'HEAD', '--breaks', breaks, '--', ...command],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_REMOTE_DIR: remoteDir }, timeout: 180000 });
  return { repo, proof, synced: () => fs.existsSync(mark) };
}

test('[r4 110 F3] a proof too long for a Windows test machine stops in setup before it is synced, and leaves no proof entry', () => {
  const r = remoteRepo('long-remote');
  const res = r.proof(['node', 'x.cjs', ...manyPaths(155)]);
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.match(res.stdout, /^RED-PROOF: SETUP ✗ — the command for the test machine is \d+ characters, over the 8191 its cmd\.exe reads: run fewer test files at once/m);
  assert.match(res.stdout, /^RED-PROOF: SETUP — no test ran before this stop, so it leaves no proof entry behind$/m);
  assert.equal(r.synced(), false, 'the code was never synced');
  assert.deepEqual(Object.keys(record.readRecord?.(r.repo)?.entries || {}), [], 'no proof entry');
  // A short command goes on to the sync, as before.
  const short = remoteRepo('short-remote');
  const ok = short.proof(['node', 'x.cjs', 'a.test.cjs']);
  assert.doesNotMatch(ok.stdout, /over the 8191/);
  assert.equal(short.synced(), true, 'the sync ran: ' + ok.stdout + ok.stderr);
});

test('[r4 110 F4] a line with \\" is cut into its literal words on Windows; an operator cmd.exe sees keeps the shell; Linux as before', () => {
  assert.equal(typeof wc.lineCommand, 'function');
  const lc = (line, platform = 'win32') => wc.lineCommand(line, { platform, cwd: 'C:\\repo' });
  assert.deepEqual(lc('npm test -- --testNamePattern=^orders "say \\"hi\\"" "%OS%"'), { argv: ['npm', 'test', '--', '--testNamePattern=^orders', 'say "hi"', '%OS%'], cwd: 'C:\\repo' });
  // An even run of backslashes before a " is half as many backslashes, and the " closes.
  assert.deepEqual(lc('dotnet test --results-directory "C:\\My Tests\\\\" --no-build'), { argv: ['dotnet', 'test', '--results-directory', 'C:\\My Tests\\', '--no-build'], cwd: 'C:\\repo' });
  // An odd run is half as many backslashes and a literal ".
  assert.deepEqual(lc('tool a\\\\\\"b\\" c\\d'), { argv: ['tool', 'a\\"b"', 'c\\d'], cwd: 'C:\\repo' });
  // cmd.exe reads every " as a quote: here its & is outside them, so cmd.exe must run the line.
  assert.equal(lc('tool "x \\" & echo y"'), null);
  assert.equal(lc('tool "open'), null);
  assert.equal(lc('npm test -- --testNamePattern=^orders "say \\"hi\\""', 'linux'), null, 'off Windows: the shell, as before');
});

test('[r4 110 F4] on Windows a named build with \\" keeps ^ and %OS% literal', { skip: !WIN && 'Windows only' }, async () => {
  assert.equal(typeof pre.runChecks, 'function');
  const dir = path.join(root, 'f4-build');
  recorder(dir, 'rec.cmd');
  const out = recFile();
  // By path: cmd.exe skips its own folder where NoDefaultCurrentDirectoryInExePath is set.
  const [r] = await pre.runChecks([{ name: 'build', cmd: '.\\rec.cmd --testNamePattern=^orders "say \\"hi\\"" "%OS%"', args: [], cwd: dir, shell: true }]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(words(out), ['--testNamePattern=^orders', 'say "hi"', '%OS%']);
});

// A repository with one build named for its top folder, and a changed code file.
function buildRepo(name, command) {
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  recorder(repo);
  fs.writeFileSync(path.join(repo, 'a.js'), 'module.exports = 1;\n');
  git('add', '.'); git('commit', '-qm', 'base'); git('branch', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'module.exports = 2;\n');
  git('config', '--add', 'sanad.build', `.|${command}`);
  return repo;
}
const remoteBuildLine = (repo, remote) => {
  const build = pre.planChecks({ repo, base: 'base', node: process.execPath, remote }).checks.find((c) => c.name.startsWith('build'));
  return build?.args?.at(-1);
};

test('[r4 110 F5] a named build for a Windows test machine keeps ^ and %OS% literal; a POSIX machine, an operator and a cmd.exe command go as written', () => {
  assert.equal(typeof pre.planChecks, 'function');
  const build = 'node rec.cjs --testNamePattern=^orders "%OS%" "say \\"hi\\""';
  const repo = buildRepo('f5-plan', build);
  const winRemote = { host: 'pc2', repo: 'C:/r/app', node: '' };
  assert.equal(remoteBuildLine(repo, winRemote), 'cd /d C:\\r\\app && node rec.cjs "--testNamePattern=^orders" ""^%"OS"^%"" "say \\"hi\\""');
  assert.equal(remoteBuildLine(repo, { host: 'pc2', repo: '/home/r/app', node: '' }), `cd '/home/r/app' && ${build}`, 'a POSIX test machine: as written, as before');
  for (const line of ['node --version && node build.js', 'call gradlew.bat build', 'cd "a b" && echo %OS%']) {
    assert.equal(remoteBuildLine(buildRepo('f5-as-written-' + (++n), line), winRemote), `cd /d C:\\r\\app && ${line}`, line);
  }
  assert.equal(remoteBuildLine(buildRepo('f5-cd-' + (++n), 'cd web && node b.js ^x "" "C:\\a b\\\\"'), winRemote), 'cd /d C:\\r\\app && cd web && node b.js "^x" "" "C:\\a b\\\\"',
    'a leading cd stays; an empty word and a trailing backslash stay whole');
});

test('[r4 110 F5] on Windows cmd.exe gives the program of a remote build line its words literally', { skip: !WIN && 'Windows only' }, () => {
  const repo = buildRepo('f5-run', 'node rec.cjs --testNamePattern=^orders "%OS%" "say \\"hi\\"" "C:\\My Tests\\\\" ""');
  const line = remoteBuildLine(repo, { host: 'pc2', repo: repo.replace(/\\/g, '/'), node: '' });
  const out = recFile();
  const c = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, env: process.env, timeout: 120000 });
  assert.equal(c.status, 0, line + '\n' + c.stdout + c.stderr);
  assert.deepEqual(words(out), ['--testNamePattern=^orders', '%OS%', 'say "hi"', 'C:\\My Tests\\', '']);
});

test('[r4 110 F12] a line that starts with a cmd.exe command (call, echo, set, ...) keeps cmd.exe; a program with a like name does not', () => {
  assert.equal(typeof wc.lineCommand, 'function');
  const lc = (line, platform = 'win32') => wc.lineCommand(line, { platform, cwd: 'C:\\repo' });
  for (const line of ['call node --version', 'CALL gradlew.bat build', 'cd web && call gradlew build', '@echo off', 'echo. done', 'echo.', 'set X=1', 'if exist a.txt type a.txt', 'for %f in (*.txt) do type %f']) {
    assert.equal(lc(line), null, line);
  }
  assert.deepEqual(lc('caller run'), { argv: ['caller', 'run'], cwd: 'C:\\repo' });
  assert.deepEqual(lc('echoer.exe hi'), { argv: ['echoer.exe', 'hi'], cwd: 'C:\\repo' });
  assert.equal(lc('call node --version', 'linux'), null, 'off Windows: the shell, as before');
});

test('[r4 110 F12] on Windows a build line `call node --version` runs through cmd.exe and prints the version', { skip: !WIN && 'Windows only' }, async () => {
  assert.equal(typeof pre.runChecks, 'function');
  const dir = path.join(root, 'f12-build');
  fs.mkdirSync(dir, { recursive: true });
  const [r] = await pre.runChecks([{ name: 'build', cmd: 'call node --version', args: [], cwd: dir, shell: true }]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^v\d+\.\d+\.\d+/m);
});
