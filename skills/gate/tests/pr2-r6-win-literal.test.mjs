// 2026-12-13 (Codex re-check r2, PR 110 F7, F8, F9, F10): the words of a developer's command on Windows. Owner: "simple
// and safe by default" — every word reaches the program literally, or a setup stop names the word that cannot.
// F7: `--testNamePattern=^orders "12\" monitor" "%OS%"` (one escaped quote) went to cmd.exe as written: ^ dropped and %OS%
// expanded, here and on a Windows test machine. F8: `"say ""hi"""` reached a Windows test machine as `say hi`. F9:
// `"{\"label\":\"100%\"}"` reached a Windows test machine as 100^%. F10: an 8,190-character proof command passed the
// length check, but cmd.exe counts its own start too: "The command line is too long."
// The choice of words is unit-tested on every platform; the real starts through cmd.exe run only on Windows.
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

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r6-win-literal-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'locks');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.SANAD_MACHINE_HELD;

const WIN = process.platform === 'win32';
const STOP = (word) => new RegExp(`the word \`${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\` cannot be passed to cmd\\.exe literally for certain: put the command in a script file and run that file`);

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
const winRemote = { host: 'pc2', repo: 'C:/r/app', node: '' };
const posixRemote = { host: 'pc2', repo: '/home/r/app', node: '' };
const buildCheck = (repo, remote) => pre.planChecks({ repo, base: 'base', node: process.execPath, remote }).checks.find((c) => c.name.startsWith('build'));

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

const F7_WORDS = '--testNamePattern=^orders "12\\" monitor" "%OS%"';

test('[r5 110 F7] a line with one \\" is cut into its literal words here; a Windows test machine gets a setup stop that names the word', async () => {
  assert.equal(typeof wc.lineCommand, 'function');
  const lc = (line, platform = 'win32') => wc.lineCommand(line, { platform, cwd: 'C:\\repo' });
  assert.deepEqual(lc(`npm test -- ${F7_WORDS}`), { argv: ['npm', 'test', '--', '--testNamePattern=^orders', '12" monitor', '%OS%'], cwd: 'C:\\repo' });
  assert.equal(lc(`npm test -- ${F7_WORDS}`, 'linux'), null, 'off Windows: the shell, as before');
  assert.equal(lc('tool "x \\" & echo y'), null, 'an operator cmd.exe sees still keeps the shell');
  // The build on a Windows test machine: a setup stop, never a line with a changed word.
  const build = `node rec.cjs ${F7_WORDS}`;
  const repo = buildRepo('f7-plan', build);
  const stopped = buildCheck(repo, winRemote);
  assert.equal(stopped?.cmd, undefined, 'nothing is sent to the test machine: ' + JSON.stringify(stopped));
  assert.match(String(stopped?.notRun), STOP('12" monitor'));
  assert.equal(buildCheck(repo, posixRemote)?.args?.at(-1), `cd '/home/r/app' && ${build}`, 'a POSIX test machine: as written, as before');
  if (!WIN) return;
  // Here every word reaches the program literally, through a .cmd wrapper and through an .exe.
  const dir = path.join(root, 'f7-run');
  recorder(dir, 'rec.cmd');
  for (const cmd of [`.\\rec.cmd ${F7_WORDS}`, `node rec.cjs ${F7_WORDS}`]) {
    const out = recFile();
    const [r] = await pre.runChecks([{ name: 'build', cmd, args: [], cwd: dir, shell: true }]);
    assert.equal(r.code, 0, cmd + '\n' + r.out);
    assert.deepEqual(words(out), ['--testNamePattern=^orders', '12" monitor', '%OS%'], cmd);
  }
});

test('[r5 110 F7] a proof test word a Windows test machine cannot get literally stops before the sync, and leaves no proof entry', () => {
  for (const [name, word] of [['f7-proof', '12" monitor'], ['f9-proof', '{"label":"100%"}']]) {
    const r = remoteRepo(name);
    const res = r.proof(['node', 'x.cjs', '--testNamePattern=^orders', word]);
    assert.equal(res.status, 2, res.stdout + res.stderr);
    assert.match(res.stdout, new RegExp(`^RED-PROOF: SETUP ✗ — ${STOP(word).source}, or run it on this PC with --local\\. Nothing ran; files untouched\\.$`, 'm'));
    assert.match(res.stdout, /^RED-PROOF: SETUP — no test ran before this stop, so it leaves no proof entry behind$/m);
    assert.equal(r.synced(), false, 'the code was never synced');
    assert.deepEqual(Object.keys(record.readRecord?.(r.repo)?.entries || {}), [], 'no proof entry');
  }
});

test('[r5 110 F8] "" inside quotes goes to cmd.exe as written; with a ^ beside it, a setup stop here and on a Windows test machine', async () => {
  assert.equal(typeof wc.lineStop, 'function', 'win-command.mjs exports lineStop');
  const lc = (line) => wc.lineCommand(line, { platform: 'win32', cwd: 'C:\\repo' });
  const quoted = 'node rec.cjs "say ""hi"""';
  assert.equal(lc(quoted), null, 'not cut: the program reads "" itself');
  assert.equal(wc.lineStop(quoted, { platform: 'win32' }), '', 'nothing cmd.exe changes: it starts as written');
  assert.equal(buildCheck(buildRepo('f8-plan', quoted), winRemote)?.args?.at(-1), `cd /d C:\\r\\app && ${quoted}`, 'the test machine gets it as written');
  const caret = 'node rec.cjs --x=^a "say ""hi"""';
  assert.match(wc.lineStop(caret, { platform: 'win32' }), STOP('--x=^a'));
  assert.equal(wc.lineStop(caret, { platform: 'linux' }), '', 'off Windows: as before');
  const stopped = buildCheck(buildRepo('f8-stop', caret), winRemote);
  assert.equal(stopped?.cmd, undefined, JSON.stringify(stopped));
  assert.match(String(stopped?.notRun), STOP('--x=^a'));
  if (!WIN) return;
  const dir = path.join(root, 'f8-run');
  recorder(dir);
  let out = recFile();
  let [r] = await pre.runChecks([{ name: 'build', cmd: quoted, args: [], cwd: dir, shell: true }]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(words(out), ['say "hi"'], 'here: the same words as the line typed into cmd.exe');
  out = recFile();
  [r] = await pre.runChecks([{ name: 'build', cmd: caret, args: [], cwd: dir, shell: true }]);
  assert.equal(r.code, 1);
  assert.match(r.out, STOP('--x=^a'));
  assert.equal(words(out), null, 'the command never started');
  // The line the test machine gets, through cmd.exe: the same words.
  const repo = buildRepo('f8-run-remote', quoted);
  const line = buildCheck(repo, { host: 'pc2', repo: repo.replace(/\\/g, '/'), node: '' })?.args?.at(-1);
  out = recFile();
  const c = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, env: process.env, timeout: 120000 });
  assert.equal(c.status, 0, line + '\n' + c.stdout + c.stderr);
  assert.deepEqual(words(out), ['say "hi"']);
});

test('[r5 110 F9] a word with " and % is a setup stop for a Windows test machine, never 100^%; here it stays literal', async () => {
  assert.equal(typeof wc.cmdWordUnsure, 'function', 'win-command.mjs exports cmdWordUnsure');
  assert.equal(wc.cmdWordUnsure('{"label":"100%"}'), true);
  assert.equal(wc.cmdWordUnsure('a"b'), true, 'an odd count of " flips the quotes of every later word');
  assert.equal(wc.cmdWordUnsure('a "b^c" d'), true, 'a ^ that cmd.exe reads outside its quotes');
  assert.equal(wc.cmdWordUnsure('say "hi"'), false, 'as before: pinned by [r4 110 F5]');
  assert.equal(wc.cmdWordUnsure('%OS%'), false);
  assert.equal(wc.cmdWordUnsure('--t=^a'), false);
  const build = 'node rec.cjs "{\\"label\\":\\"100%\\"}"';
  assert.equal(wc.cmdShellLine(build), build, 'never rewritten into a line that gives 100^%');
  const repo = buildRepo('f9-plan', build);
  const stopped = buildCheck(repo, winRemote);
  assert.equal(stopped?.cmd, undefined, JSON.stringify(stopped));
  assert.match(String(stopped?.notRun), STOP('{"label":"100%"}'));
  if (!WIN) return;
  const out = recFile();
  const [r] = await pre.runChecks([{ name: 'build', cmd: build, args: [], cwd: repo, shell: true }]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(words(out), ['{"label":"100%"}']);
});

test('[r5 110 F10] the length check counts cmd.exe\'s own start on a Windows test machine', () => {
  assert.equal(typeof rp.remoteLineError, 'function');
  const start = '"C:\\Windows\\System32\\cmd.exe" /c ""'.length;
  const line = (length) => 'rem ' + 'x'.repeat(length - 4);
  const e = rp.remoteLineError(line(8190), { windows: true });
  assert.equal(e?.code, 'E2BIG');
  assert.match(e.message, new RegExp(`the command for the test machine is 8190 characters, and with the ${start} of cmd\\.exe's own start there it is over the 8191 its cmd\\.exe reads: run fewer test files at once`));
  assert.equal(rp.remoteLineError(line(8191 - start), { windows: true }), null, 'the longest line cmd.exe runs');
  assert.equal(rp.remoteLineError(line(8191 - start + 1), { windows: true })?.code, 'E2BIG');
  assert.equal(rp.remoteLineError(line(8190), { windows: false }), null, 'a POSIX test machine: as before');
  if (!WIN) return;
  // Real cmd.exe, started as the ssh server starts it: the same border.
  const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  const run = (length) => spawnSync(system, ['/c', `"${line(length)}"`], { argv0: '"C:\\Windows\\System32\\cmd.exe"', encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, timeout: 60000 });
  const ok = run(8191 - start);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const long = run(8191 - start + 1);
  assert.match(long.stdout + long.stderr, /The command line is too long\./);
});
