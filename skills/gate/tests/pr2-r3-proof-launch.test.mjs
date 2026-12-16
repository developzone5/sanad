// 2026-12-13 (Codex re-check r2, PR 110 F1 and F12).
// F1: on Windows an npm proof with many test paths (155 paths with spaces) builds a cmd.exe line past its 8191-character
// limit; cmd.exe printed "The command line is too long." and exited 1 with no spawn error, so a failed proof entry stayed
// and blocked the finish. Now such a launch is a setup stop that leaves the earlier entry as it was; a real test failure
// still records red.
// F12: a configured suite `npm test -- --grep "say \"hi\""` was cut so its last word became `say \hi"`.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readRecord, writeEntry, entryKey } from '../scripts/proof-record.mjs';
import { markWords, sameCommand } from '../scripts/sanad.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const script = path.join(scripts, 'red-proof.mjs');
// The new helpers, if they exist (the old code has none: the tests then fail by assertion).
let rp = {};
try { rp = await import(pathToFileURL(script).href); } catch { rp = {}; }

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r3-proof-launch-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
process.env.SANAD_STATE_DIR ||= path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR ||= path.join(root, 'locks');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const winEnv = { Path: 'C:\\tools;C:\\Windows\\System32', PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\system32\\cmd.exe' };
// 155 test paths with spaces, as the re-check's input.
const manyPaths = (count) => Array.from({ length: count }, (_, i) => `tests/feature folder ${i}/case with spaces ${i}.test.cjs`);

test('[r3 110 F1] a cmd.exe line over 8191 characters is refused before it starts (E2BIG); a line under it and an .exe start', () => {
  assert.equal(typeof rp.cmdLaunch, 'function', 'red-proof.mjs exports cmdLaunch');
  const npm = { platform: 'win32', env: winEnv, cwd: 'C:\\repo', resolve: () => 'C:\\tools\\npm.cmd' };
  const long = rp.cmdLaunch(['npm', 'test', '--', ...manyPaths(155)], npm);
  assert.equal(long.viaCmd, true);
  assert.equal(long.error?.code, 'E2BIG', 'the long line is a start that cannot happen');
  assert.match(long.error.message, /over its limit of 8191/);
  const short = rp.cmdLaunch(['npm', 'test', '--', ...manyPaths(20)], npm);
  assert.deepEqual(short, { viaCmd: true, error: null });
  const exe = rp.cmdLaunch(['dotnet', 'test', ...manyPaths(400)], { ...npm, resolve: () => 'C:\\Program Files\\dotnet\\dotnet.exe' });
  assert.deepEqual(exe, { viaCmd: false, error: null }, 'an .exe does not go through cmd.exe, so its limit does not apply');
  assert.deepEqual(rp.cmdLaunch(['npm', 'test', ...manyPaths(400)], { ...npm, platform: 'linux' }), { viaCmd: false, error: null });
  assert.equal(typeof rp.cmdSaidTooLong, 'function', 'red-proof.mjs exports cmdSaidTooLong');
  assert.equal(rp.cmdSaidTooLong({ status: 1, stdout: '', stderr: 'The command line is too long.\r\n' }), true);
  assert.equal(rp.cmdSaidTooLong({ status: 1, stdout: ' FAIL  a.test.js > x\nThe command line is too long.\n', stderr: '' }), false, 'other output: a real run');
  assert.equal(rp.cmdSaidTooLong({ status: 0, stdout: 'The command line is too long.', stderr: '' }), false);
});

// A repository on a task branch, as pr2-r2-win-command.test.mjs: app.cjs holds the fix, app.test.cjs two new tests, and
// check.cjs is the runner (it fails while app.cjs is the old code).
let n = 0;
function fixture() {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  const it = (title) => `  it('${title}', () => {\n    expect(1).toBe(1);\n  });\n`;
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), `describe('app', () => {\n${it('older test')}});\n`);
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    'const nl = String.fromCharCode(10);',
    'if (require("./app.cjs") !== 2 || process.env.FAKE_FAIL) {',
    '  console.log([" FAIL  app.test.cjs > app > keeps the total", "AssertionError: expected 1 to be 2", " FAIL  app.test.cjs > app > shows the label", "AssertionError: expected 1 to be 2"].join(nl)); process.exit(1);',
    '}',
    'process.exit(0);', ''].join('\n'));
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), `describe('app', () => {\n${it('older test')}${it('keeps the total')}${it('shows the label')}});\n`);
  git('add', 'app.cjs', 'app.test.cjs'); git('commit', '-qm', 'fix');
  // A fake tool on PATH that forwards its arguments with %*, as npm.cmd does, to the fixture's runner; or, with
  // FAKE_TOO_LONG, answers as cmd.exe does when the batch file's own line is too long.
  const bin = path.join(root, 'bin' + n);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'run.cjs'), 'require(require("path").join(process.cwd(), "check.cjs"));\n');
  fs.writeFileSync(path.join(bin, 'fake-tool.cmd'), [
    '@if defined FAKE_TOO_LONG (>&2 echo The command line is too long.& exit /b 1)',
    '@"%FAKE_NODE%" "%~dp0run.cjs" %*', ''].join('\r\n'));
  const env = { ...process.env, FAKE_NODE: process.execPath };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = bin + path.delimiter + (env[key] || '');
  const proof = (command, extra = {}) => spawnSync(process.execPath, [script, '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--', ...command],
    { encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...env, ...extra } });
  const entry = (command) => readRecord(repo)?.entries?.[entryKey(command, '')];
  return { repo, proof, entry };
}

test('[r3 110 F1] Windows: an npm-like proof of 155 test paths is a setup stop that keeps the earlier proof entry; a real failure still records red', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const f = fixture();
  const command = ['fake-tool', 'test', '--', ...manyPaths(155)];
  const earlier = { ok: true, breaks: 0, files: ['app.cjs'], command, cwd: '' };
  writeEntry(f.repo, entryKey(command, ''), earlier);
  const before = f.entry(command);
  const r = f.proof(command);
  assert.equal(r.status, 2, 'nothing ran (as every such stop): ' + r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: SETUP ✗ — the test command could not start \(E2BIG\)/);
  assert.match(r.stdout, /RED-PROOF: SETUP — no test ran before this stop, so it leaves no proof entry behind/);
  assert.deepEqual(f.entry(command), before, 'the earlier entry is left as it was, no failed entry');

  // cmd.exe's own answer, when the batch file's line is the long one, is read the same way.
  const short = ['fake-tool', 'test'];
  const r2 = f.proof(short, { FAKE_TOO_LONG: '1' });
  assert.equal(r2.status, 2, r2.stdout + r2.stderr);
  assert.match(r2.stdout, /could not start \(E2BIG\)/);
  assert.equal(f.entry(short), undefined, 'no failed entry is left');

  // A line under the limit starts and proves; a real failing test still records red.
  const fine = ['fake-tool', 'test', '--', ...manyPaths(60)];
  const ok = f.proof(fine);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /RED-PROOF: PROVED ✓/);
  const red = f.proof(fine, { FAKE_FAIL: '1' });
  assert.equal(red.status, 1, red.stdout + red.stderr);
  assert.doesNotMatch(red.stdout, /could not start/);
  assert.equal(f.entry(fine)?.ok, false, 'a real test failure leaves its failed entry, as before');
});

test('[r3 110 F12] a configured suite with \\" inside a double-quoted argument keeps the quote marks: say "hi"', () => {
  const line = 'npm test -- --grep "say \\"hi\\""';
  assert.deepEqual(markWords(line), ['npm', 'test', '--', '--grep', 'say "hi"']);
  assert.equal(sameCommand(['npm', 'test', '--', '--grep', 'say "hi"'], line), true);
  // Single quotes and a backslash before another sign stay as written (Windows paths).
  assert.deepEqual(markWords(`node --test 'a\\"b' "C:\\dir\\x.test.mjs"`), ['node', '--test', 'a\\"b', 'C:\\dir\\x.test.mjs']);
});
