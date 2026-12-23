import './safe-env.mjs';
// 2026-12-23 (fourth read of 1.6.5): a break may run only the tests its mustFail names when they pass alone on the unchanged
// code. They were tried once, in the copy where the whole passing run had just been, and the answer held for every copy and
// every later break. A file git ignores that an earlier test had left there made a test pass that needs it; its break then
// ran where that file was missing, and that failure was counted as a caught break. They are now tried in each place,
// right before the first break there that names them. The real node runs the tests; each proof has its own repository and state folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// A namespace import: on the code before this change a new name is missing, and its test fails by its assertion.
import * as redProofTool from '../scripts/red-proof.mjs';

const redProof = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read4-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
function envOf() {
  const tmp = fresh('tmp');
  return Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: fresh('state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'), TMPDIR: tmp, TMP: tmp, TEMP: tmp })
    .filter(([k]) => !/^NODE_(?:TEST_CONTEXT|OPTIONS|V8_COVERAGE)$/.test(k)));
}
// The first test makes .state/ready anew, a file git ignores; the second needs it. `rule` is what the second checks of the app.
const needsState = (rule) => `test('prepares the state', () => {
  fs.rmSync('.state', { recursive: true, force: true });
  assert.equal(ok, true);
  fs.mkdirSync('.state');
  fs.writeFileSync('.state/ready', '');
});
test('uses the state', () => { assert.equal(fs.existsSync('.state/ready') && ${rule}, true); });`;
function proofOf(tests, breaks, copies) {
  const env = envOf(), repo = fresh('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  fs.writeFileSync(path.join(repo, 'app.mjs'), 'export const ok = true;\nexport const size = 1;\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.state/\n');
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.memoryFloor', '0');
  git('add', '--all'); git('commit', '-qm', 'base'); git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.test.mjs'), `import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ok, size } from './app.mjs';
${tests}
`);
  git('add', '--all'); git('commit', '-qm', 'tests');
  const list = path.join(fresh('breaks'), 'breaks.json');
  fs.writeFileSync(list, JSON.stringify(breaks));
  const r = spawnSync(process.execPath, [redProof, '--repo', repo, '--local', '--base', 'main', '--breaks', list, '--then-green', '--parallel', String(copies), '--', process.execPath, '--test', 'app.test.mjs'],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env });
  return { out: r.stdout + r.stderr, status: r.status };
}
const NOT_OK = { name: 'not ok', file: 'app.mjs', find: 'ok = true', put: 'ok = false', mustFail: ['prepares the state'] };
const BIGGER = { name: 'bigger', file: 'app.mjs', find: 'size = 1', put: 'size = 2', mustFail: ['uses the state'] };

test('a file the passing run left in its own copy does not make a named test count as passing alone in another copy', () => {
  // The second test checks nothing of the app: no break of it can be caught.
  const r = proofOf(needsState('true'), [BIGGER], 2);
  assert.match(r.out, /BREAK ✗ bigger: still pass/, r.out);
  assert.doesNotMatch(r.out, /RED-PROOF: PROVED ✓/, r.out);
  assert.notEqual(r.status, 0, r.out);
});

test('a break whose run removed that file does not make the next break in the same place count as caught', () => {
  const r = proofOf(needsState('true'), [NOT_OK, BIGGER], 1);
  assert.match(r.out, /BREAK ✓ not ok: all 1 named test\(s\) fail/, r.out);
  assert.match(r.out, /BREAK ✗ bigger: still pass/, r.out);
  assert.doesNotMatch(r.out, /RED-PROOF: PROVED ✓/, r.out);
});

test('control: with a real rule in the second test, its break is caught by the full command, in copies and in the work folder', () => {
  for (const copies of [2, 1]) {
    const r = proofOf(needsState('size === 1'), [NOT_OK, BIGGER], copies);
    assert.match(r.out, /BREAK ✓ bigger: all 1 named test\(s\) fail/, r.out);
    assert.match(r.out, /RED-PROOF: PROVED ✓ — 2 break\(s\) caught, green on the fix/, r.out);
  }
});

// 2026-12-23 (last read of 1.6.5): the named test passed alone and left a file that made its next run fail, break or no break.
test('a named test that passes alone only once, for what it leaves behind, catches no break', () => {
  const clear = "fs.rmSync('.state', { recursive: true, force: true });";
  const tests = `test('clears before', () => { ${clear} });
test('uses the state', () => { assert.equal(fs.existsSync('.state'), false); fs.mkdirSync('.state'); });
test('clears after', () => { ${clear} });`;
  for (const copies of [1, 2]) {
    const r = proofOf(tests, [BIGGER], copies);
    assert.match(r.out, /BREAK ✗ bigger: still pass/, r.out);
    assert.doesNotMatch(r.out, /RED-PROOF: PROVED ✓/, r.out);
  }
});

// 2026-12-23 (last read of 1.6.5): green wrote its reports into a fresh results folder, the old code and the breaks into the
// project's own. `dotnet` here is a copy of node: `dotnet test` runs test.js, whose test fails when its results folder holds
// old.txt (or, with T_RULE, when A.cs is not the fixed one). With T_REFUSES it knows no --logger and says those words.
function dotnetProof(more) {
  const dotnet = path.join(fresh('bin'), process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
  fs.copyFileSync(process.execPath, dotnet);
  if (process.platform !== 'win32') fs.chmodSync(dotnet, 0o755);
  const env = { ...envOf(), ...more }, repo = fresh('dotnet');
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  put('.gitignore', 'TestResults/\n'); put('Lib/Lib.csproj', '<Project/>'); put('Lib/A.cs', 'class A { int B() { return 1; } }\n');
  put('test.js', `const fs = require('node:fs'), at = process.argv.indexOf('--results-directory');
if (process.argv.includes('--list-tests')) process.exit(0);
if (process.env.T_REFUSES && process.argv.includes('--logger')) { console.log(process.env.T_REFUSES); process.exit(1); }
const good = !fs.existsSync((at < 0 ? 'TestResults' : process.argv[at + 1]) + '/old.txt') && (!process.env.T_RULE || fs.readFileSync('Lib/A.cs', 'utf8').includes('return 2;'));
if (!good) console.log('  Failed App.ATests.One [1 ms]\\n  Error Message:\\n   Assert.Equal() Failure: Values differ');
console.log((good ? 'Passed!' : 'Failed!') + '  - Failed:     ' + (good ? 0 : 1) + ', Passed:     ' + (good ? 1 : 0) + ', Skipped:     0, Total:     1, Duration: 1 ms - App.dll (net8.0)');
process.exit(good ? 0 : 1);\n`);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.memoryFloor', '0');
  git('add', '--all'); git('commit', '-qm', 'base'); git('checkout', '-q', '-b', 'task');
  put('Lib/A.cs', 'class A { int B() { return 2; } }\n');
  put('Tests/ATests.cs', 'using NUnit.Framework;\nnamespace App;\npublic class ATests {\n  [Theory]\n  public void One() { Assert.Equal(2, new A().B()); }\n}\n');
  git('add', '--all'); git('commit', '-qm', 'fix');
  if (!more.T_RULE) put('TestResults/old.txt', '');
  const list = path.join(fresh('breaks'), 'breaks.json');
  fs.writeFileSync(list, JSON.stringify([{ name: 'B is 9', file: 'Lib/A.cs', find: 'return 2;', put: 'return 9;', mustFail: ['One'] }]));
  const r = spawnSync(process.execPath, [redProof, '--repo', repo, '--local', '--base', 'main', '--old', 'main', '--files', 'Lib/A.cs', '--breaks', list, '--then-green', '--parallel', '1', '--', dotnet, 'test'],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env });
  return r.stdout + r.stderr;
}

test('an old file in the results folder makes neither the old code red nor a break caught', () => {
  const out = dotnetProof({});
  assert.doesNotMatch(out, /RED-PROOF: RED ✓/, out);
  assert.doesNotMatch(out, /BREAK ✓/, out);
  assert.doesNotMatch(out, /RED-PROOF: PROVED ✓/, out);
  assert.match(out, /BREAK ✗ B is 9: still pass/, out);
});

test('control: a real rule is still proved, also where the runner knows no --logger', () => {
  for (const more of [{ T_RULE: '1' }, { T_RULE: '1', T_REFUSES: REFUSALS[0] }]) {
    const out = dotnetProof(more);
    assert.match(out, /RED-PROOF: PROVED ✓ — red on the old code, 1 break\(s\) caught/, out);
  }
});

// The words of the .NET SDK (dotnet, MSBuild, vstest) for an option it does not know.
const REFUSALS = [
  "Unrecognized command or argument '--logger'.\nUnrecognized command or argument 'trx;LogFilePrefix=green'.",
  "MSBUILD : error MSB1001: Unknown switch.\n    Full command line: 'MSBuild.dll --logger trx;LogFilePrefix=green'\nSwitch: --logger\n\nFor switch syntax, type \"MSBuild -help\"",
  "Could not find a test logger with AssemblyQualifiedName, URI or FriendlyName 'trx'.",
];
// 2026-12-23: a failed run starts once more without the report options only when the runner refused those very options.
test('only a runner that names our own option as unknown, and ran no test, refused the reports', () => {
  assert.equal(typeof redProofTool.refusedTrx, 'function', 'red-proof.mjs says whether the runner refused the reports');
  const refused = (stdout, more = {}) => redProofTool.refusedTrx({ status: 1, stdout, stderr: '', ...more });
  for (const words of REFUSALS) {
    assert.equal(refused(words), true, words);
    assert.equal(refused('', { stderr: words }), true, words);
    assert.equal(refused(words, { status: 0 }), false, 'a run that passed');
    assert.equal(refused(words, { status: null, timedOut: true }), false, 'a run stopped at its limit');
    assert.equal(refused(`${words}\nFailed!  - Failed:     1, Passed:     0, Skipped:     0, Total:     1, Duration: 1 ms - App.dll (net8.0)`), false, 'a test ran');
    assert.equal(refused(`  Failed App.ATests.One [1 ms]\n  Error Message:\n   ${words}`), false, 'a test that failed with these words');
  }
  for (const words of ['', 'Build FAILED.', "Unrecognized command or argument '--fitler'.", "MSBUILD : error MSB1001: Unknown switch.\n    Full command line: 'MSBuild.dll --logger trx --nope'\nSwitch: --nope",
    "Could not find a test logger with AssemblyQualifiedName, URI or FriendlyName 'html'.", "Unknown option '--logger-level'"]) assert.equal(refused(words), false, words);
});
