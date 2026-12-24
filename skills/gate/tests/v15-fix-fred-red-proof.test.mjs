// 2026-12-16 (Codex review PR 113, "check fred", families 7, 8 and 35, red-proof.mjs): each finding with a test that
// fails before its fix. The readers are run as functions; the proof's own verdicts by the real tool on a temp repository
// whose test runner is a stand-in named `pytest` (it prints the output files the test gives it).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readRecord } from '../scripts/proof-record.mjs';

const script = process.env.RED_PROOF_TEST_SCRIPT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const m = await import(pathToFileURL(script).href);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fred-red-proof-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const lines = (...l) => l.join('\n');

// ---- family 7: what counts as a sure red ----

test('[fred family 7, red-proof:464] two node failures of one name: the second reason (a setup error) takes the test off', () => {
  const tap = lines('TAP version 13', '# Subtest: save', 'not ok 1 - save', '  ---', '  duration_ms: 1', "  location: '/r/tests/a.test.cjs:1:1'",
    "  failureType: 'testCodeFailure'", "  error: 'Expected values to be strictly equal'", "  code: 'ERR_ASSERTION'", "  name: 'AssertionError'", '  ...',
    '# Subtest: save', 'not ok 2 - save', '  ---', '  duration_ms: 1', "  location: '/r/tests/a.test.cjs:9:1'", "  failureType: 'testCodeFailure'",
    "  error: 'Cannot find module ./config.json'", "  code: 'ERR_TEST_FAILURE'", "  name: 'Error'", '  ...', '1..2', '# tests 2', '# fail 2');
  const why = m.failureReasons(tap);
  assert.ok(why.some((w) => /save$/.test(w.name)), JSON.stringify(why));
  assert.deepEqual(m.sureRedNames(why), [], JSON.stringify(why));
});

test('[fred family 7, red-proof:493] a later pytest progress ERROR of a test is read: it is not a sure red', () => {
  const out = lines('============================= test session starts ==============================', 'tests/test_x.py::test_a FAILED',
    'tests/test_x.py::test_a ERROR', '=========================== short test summary info ============================',
    'FAILED tests/test_x.py::test_a - assert 1 == 2', '========================= 1 failed, 1 error in 0.01s =========================');
  const why = m.failureReasons(out);
  assert.deepEqual(m.sureRedNames(why), [], JSON.stringify(why));
});

test('[fred family 7, red-proof:505] pytest-like lines under totals that count no failure are no red', () => {
  const printed = lines('FAILED tests/test_x.py::test_a - assert 1 == 2', '1 passed in 0.01s');
  assert.deepEqual(m.sureRedNames(m.failureReasons(printed)), []);
  // The real report still reads.
  const real = lines('FAILED tests/test_x.py::test_a - assert 1 == 2', '1 failed in 0.01s');
  assert.deepEqual(m.sureRedNames(m.failureReasons(real)), ['tests/test_x.py > test_a']);
});

test('[fred family 7, red-proof:1270] a plain Error that holds "expected … to" is no assertion', () => {
  const why = m.failureReasons(lines(' FAIL  src/a.test.ts > save', 'Error: expected config.json to exist'));
  assert.deepEqual(m.sureRedNames(why), [], JSON.stringify(why));
  const real = m.failureReasons(lines(' FAIL  src/a.test.ts > save', 'AssertionError: expected 1 to be 2'));
  assert.deepEqual(m.sureRedNames(real), ['src/a.test.ts > save']);
});

test('[fred family 7, red-proof:1201] an absolute path credits only the file under a folder the proof ran in', () => {
  const t = { file: 'tests/a.test.cjs', line: 2, titles: ['save'], suites: [] };
  assert.deepEqual(m.redOldMatches([t], ['C:/repo/legacy/tests/a.test.cjs > save'], { roots: ['C:/repo'] }), [], 'legacy/tests is another folder');
  assert.deepEqual(m.redOldMatches([t], ['C:/repo/tests/a.test.cjs > save'], { roots: ['C:\\repo'] }), [t]);
  assert.deepEqual(m.redOldMatches([t], ['/tmp/copy-2/tests/a.test.cjs > save'], { roots: ['/r', '/tmp/copy-2/'] }), [t], 'a kept copy');
  // The test machine sends its names relative to its own folders.
  assert.deepEqual(m.relativeNames(['C:/r/repo/tests/a.test.cjs > save', 'C:/elsewhere/tests/a.test.cjs > save', 'tests/b.py > test_b'], ['C:\\r\\repo']),
    ['tests/a.test.cjs > save', 'C:/elsewhere/tests/a.test.cjs > save', 'tests/b.py > test_b']);
});

test('[fred family 7, red-proof:1206] a .NET class with a letter outside ASCII still tells two classes apart', () => {
  const cs = { file: 'Api.Tests/NewTests.cs', line: 3, titles: ['Save'] };
  Object.defineProperty(cs, 'klass', { value: 'NewTests', enumerable: false });
  assert.deepEqual(m.redOldMatches([cs], ['App.OldTésts.Save']), []);
  const accented = { file: 'Api.Tests/Tésts.cs', line: 3, titles: ['Save'] };
  Object.defineProperty(accented, 'klass', { value: 'Tésts', enumerable: false });
  assert.deepEqual(m.redOldMatches([accented], ['App.Tésts.Save']), [accented]);
});

// ---- family 35: a command answers only for its own language ----

test('[fred family 35, red-proof:1547] a Python launcher (uv run, poetry run, python -m) runs Python tests only', () => {
  for (const cmd of [['uv', 'run', 'pytest'], ['poetry', 'run', 'pytest', '-q'], ['pipenv', 'run', 'python', '-m', 'pytest'], ['pdm', 'run', 'pytest'], ['hatch', 'run', 'pytest']]) {
    assert.equal(m.proofLanguage(cmd), 'py', cmd.join(' '));
    assert.deepEqual(m.proofScope(cmd, ['tests/test_x.py', 'web/a.test.ts']), ['tests/test_x.py'], cmd.join(' '));
  }
  assert.equal(m.proofLanguage(['uv', 'run', 'node', '--test']), 'js');
  assert.equal(m.proofLanguage(['uv', 'run', 'make']), '', 'an unknown program keeps every file');
});

// ---- the real tool on a repository whose runner is a stand-in named pytest ----

let n = 0;
// main: calc.py V = 1 and one test; the task: V = 2 and a new test test_new (and, with js, a new JavaScript test). The
// runner prints out-<V>.txt and exits with code-<V>.txt (0 when missing); a break puts V = 3.
function fixture({ js = false } = {}) {
  const repo = path.join(root, 'repo' + (++n));
  const bin = path.join(root, 'bin' + n);
  fs.mkdirSync(repo); fs.mkdirSync(bin);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(repo, 'tests'));
  fs.writeFileSync(path.join(repo, 'calc.py'), 'V = 1\n');
  fs.writeFileSync(path.join(repo, 'tests/test_x.py'), 'def test_older():\n    assert True\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older js', () => {});\n});\n");
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'calc.py'), 'V = 2\n');
  fs.writeFileSync(path.join(repo, 'tests/test_x.py'), 'def test_older():\n    assert True\n\ndef test_new():\n    assert True\n');
  if (js) fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older js', () => {});\n  it('new js', () => {});\n});\n");
  git('add', '--all'); git('commit', '-qm', 'fix');
  const runner = path.join(bin, 'runner.cjs');
  fs.writeFileSync(runner, [
    'const fs = require("fs"), path = require("path");',
    'const v = /V = (\\d)/.exec(fs.readFileSync("calc.py", "utf8"))[1];',
    `const at = (f) => path.join(${JSON.stringify(bin)}, f);`,
    'fs.appendFileSync(at("ran.txt"), v + " " + fs.realpathSync(process.cwd()) + "\\n");',
    // hold-<V>.txt: the run starts a worker in its own process group, says both pids in held-<V>.txt and waits.
    'if (fs.existsSync(at("hold-" + v + ".txt"))) {',
    '  const w = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });',
    '  fs.writeFileSync(at("held-" + v + ".txt"), process.pid + " " + w.pid + " " + fs.realpathSync(process.cwd()));',
    '  setInterval(() => {}, 1000);',
    '} else {',
    'if (fs.existsSync(at("out-" + v + ".txt"))) process.stdout.write(fs.readFileSync(at("out-" + v + ".txt"), "utf8") + "\\n");',
    'process.exit(fs.existsSync(at("code-" + v + ".txt")) ? Number(fs.readFileSync(at("code-" + v + ".txt"), "utf8")) : 0);', '}', ''].join('\n'));
  let pytest;
  if (process.platform === 'win32') { pytest = path.join(bin, 'pytest.cmd'); fs.writeFileSync(pytest, `@"${process.execPath}" "${runner}" %*\r\n`); }
  else { pytest = path.join(bin, 'pytest'); fs.writeFileSync(pytest, `#!/bin/sh\nexec "${process.execPath}" "${runner}" "$@"\n`); fs.chmodSync(pytest, 0o755); }
  const out = (v, text, code = 0) => { fs.writeFileSync(path.join(bin, `out-${v}.txt`), text); fs.writeFileSync(path.join(bin, `code-${v}.txt`), String(code)); };
  // `node`: node options before the script (a --import that plays an editor's save at one moment); `env`: added variables.
  const proof = (args, cmd = [pytest], { node = [], env = {} } = {}) => spawnSync(process.execPath, [...node, script, '--repo', repo, '--base', 'main', ...args, '--', ...cmd],
    { encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, ...env } });
  return { repo, bin, git, out, proof, pytest };
}
const PY_OLD = lines('FAILED tests/test_x.py::test_new - assert 1 == 2', '1 failed, 1 passed in 0.01s');

test('[fred family 7, red-proof:2735] a green run that names its passing tests must name the new one', () => {
  const f = fixture();
  f.out(1, PY_OLD, 1);
  f.out(2, lines('tests/test_x.py::test_older PASSED', '1 passed in 0.01s'));
  const r = f.proof(['--old', 'main', '--files', 'calc.py', '--then-green', '--strict-tests']);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ test_new: the green run names the tests that passed, and this one is not among them/);
  assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED/);
  // Named among the passing tests: proved.
  f.out(2, lines('tests/test_x.py::test_older PASSED', 'tests/test_x.py::test_new PASSED', '2 passed in 0.01s'));
  const ok = f.proof(['--old', 'main', '--files', 'calc.py', '--then-green', '--strict-tests']);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

test('[fred family 7, red-proof:1270] a pytest ERROR with an element message is no sure red, also after a passing green', () => {
  const f = fixture();
  f.out(1, lines('ERROR tests/test_x.py::test_new - RuntimeError: Unable to find role=button', '1 passed, 1 error in 0.01s'), 1);
  f.out(2, lines('tests/test_x.py::test_older PASSED', 'tests/test_x.py::test_new PASSED', '2 passed in 0.01s'));
  const r = f.proof(['--old', 'main', '--files', 'calc.py', '--then-green', '--strict-tests']);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /RED-PROOF: RED ✓|TEST ✓ test_new/);
});

test('[fred family 7, red-proof:3572] a later green that skips the new test takes back the red the old-code run saved', () => {
  const f = fixture();
  f.out(1, PY_OLD, 1);
  const first = f.proof(['--old', 'main', '--files', 'calc.py']);
  assert.match(first.stdout, /RED-PROOF: RED ✓/, first.stdout + first.stderr);
  const key = () => Object.values(readRecord(f.repo)?.runs || {}).flatMap((trees) => Object.values(trees));
  assert.ok(key().some((e) => Object.keys(e.redOld || {}).length), 'the old-code run saved its red test');
  f.out(2, lines('tests/test_x.py::test_older PASSED', 'tests/test_x.py::test_new SKIPPED (later)', '1 passed, 1 skipped in 0.01s'));
  const green = f.proof(['--old', 'main', '--files', 'calc.py', '--then-green']);
  assert.match(green.stdout, /GREEN ✓/, green.stdout + green.stderr);
  assert.deepEqual(key().flatMap((e) => Object.values(e.redOld || {}).flat().map((t) => t.title)), [], JSON.stringify(readRecord(f.repo)?.runs));
});

test('[fred family 35, red-proof:3558] a pytest proof with breaks answers only for the Python tests', () => {
  const f = fixture({ js: true });
  const breaks = path.join(f.bin, 'breaks.json');
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'calc off', file: 'calc.py', find: 'V = 2', put: 'V = 3', mustFail: ['test_new'] }]));
  f.out(3, lines('FAILED tests/test_x.py::test_new - assert 3 == 2', '1 failed, 1 passed in 0.01s'), 1);
  f.out(2, lines('tests/test_x.py::test_older PASSED', 'tests/test_x.py::test_new PASSED', '2 passed in 0.01s'));
  const r = f.proof(['--breaks', breaks, '--then-green', '--strict-tests']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /new js/);
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/);
});

test('[fred family 12, red-proof:3106] one --break with --parallel above 1 runs in a kept copy, never in the working folder', () => {
  const f = fixture();
  f.out(3, lines('FAILED tests/test_x.py::test_new - assert 3 == 2', '1 failed, 1 passed in 0.01s'), 1);
  f.out(2, lines('tests/test_x.py::test_older PASSED', 'tests/test_x.py::test_new PASSED', '2 passed in 0.01s'));
  const r = f.proof(['--break', 'calc.py', '--find', 'V = 2', '--put', 'V = 3', '--then-green', '--parallel', '2']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const ran = fs.readFileSync(path.join(f.bin, 'ran.txt'), 'utf8').trim().split('\n').map((l) => l.split(' '));
  const broken = ran.filter(([v]) => v === '3');
  assert.ok(broken.length >= 1, JSON.stringify(ran));
  assert.ok(broken.every(([, cwd]) => cwd !== fs.realpathSync(f.repo)), 'the break ran in the working folder: ' + JSON.stringify(ran));
  assert.equal(fs.readFileSync(path.join(f.repo, 'calc.py'), 'utf8'), 'V = 2\n');
});

// ---- family 8: a round passes only on receipts of one tree ----

test('[fred family 8, red-proof:3520] one break whose run fails with no named failure proves nothing', () => {
  const f = fixture();
  f.out(3, '', 1);
  f.out(2, lines('tests/test_x.py::test_older PASSED', 'tests/test_x.py::test_new PASSED', '2 passed in 0.01s'));
  const result = path.join(f.bin, 'single.json');
  const r = f.proof(['--break', 'calc.py', '--find', 'V = 2', '--put', 'V = 3', '--then-green', '--result', result]);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /RED-PROOF: RED ✓/);
  assert.equal(JSON.parse(fs.readFileSync(result, 'utf8')).passed, false);
});

test('[fred family 8, red-proof:1775] a partial proof (--changed-since) never passes a round', () => {
  const f = fixture();
  f.out(1, PY_OLD, 1);
  f.out(2, lines('tests/test_x.py::test_older PASSED', 'tests/test_x.py::test_new PASSED', '2 passed in 0.01s'));
  const breaks = path.join(f.bin, 'breaks.json');
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'calc off', file: 'calc.py', find: 'V = 2', put: 'V = 3', mustFail: ['test_new'] }]));
  f.out(3, lines('FAILED tests/test_x.py::test_new - assert 3 == 2', '1 failed, 1 passed in 0.01s'), 1);
  const round = path.join(f.bin, 'round.json');
  fs.writeFileSync(round, JSON.stringify([[f.pytest]]));
  const r = spawnSync(process.execPath, [script, '--repo', f.repo, '--base', 'main', '--round', round, '--breaks', breaks, '--changed-since', 'HEAD', '--old', 'main', '--files', 'calc.py'],
    { encoding: 'utf8', windowsHide: true, timeout: 120000, env: process.env });
  assert.match(r.stdout, /RED-PROOF: PARTIAL ✓/, r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: ROUND ✗/);
  assert.notEqual(r.status, 0);
});

test('[fred family 8, red-proof:1737] a round whose proofs ran on two versions of the code does not pass', () => {
  const f = fixture();
  f.out(1, PY_OLD, 1);
  f.out(2, lines('tests/test_x.py::test_older PASSED', 'tests/test_x.py::test_new PASSED', '2 passed in 0.01s'));
  // A product file changes just as the second proof starts (an editor saving between two proofs). 2026-12-22 (1.6.5, Codex
  // finding A5): the edit used to come from the second test command; a proof now stops by itself on an edit made while it
  // runs, so here the edit is made before that proof reads anything.
  const second = path.join(f.bin, 'second-command.cjs');
  const notes = path.join(f.repo, 'notes.py');
  fs.writeFileSync(second, `require(${JSON.stringify(path.join(f.bin, 'runner.cjs'))});\n`);
  const saves = path.join(f.bin, 'saves-between.cjs');
  fs.writeFileSync(saves, `const fs = require('fs'), [, tool, ...words] = process.argv;\nif (/red-proof\\.mjs$/.test(tool || '') && words.some((w) => w.endsWith('second-command.cjs')) && !fs.existsSync(${JSON.stringify(notes)})) fs.writeFileSync(${JSON.stringify(notes)}, 'X = 1\\n');\n`);
  const round = path.join(f.bin, 'round.json');
  fs.writeFileSync(round, JSON.stringify([[f.pytest], [process.execPath, second]]));
  const r = spawnSync(process.execPath, [script, '--repo', f.repo, '--base', 'main', '--round', round, '--old', 'main', '--files', 'calc.py', '--then-green'],
    { encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(saves.replace(/\\/g, '/'))}` } });
  assert.equal(fs.existsSync(notes), true, 'the edit was made: ' + r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: ROUND ✗ — [^\n]*the code changed between the proofs/, r.stdout + r.stderr);
  assert.notEqual(r.status, 0);
});

test('[fred family 8, red-proof:1695/1699] the round masks the --test-env values in every line it prints, or prints no command word', () => {
  const f = fixture();
  const envFile = path.join(f.bin, 'test.env');
  fs.writeFileSync(envFile, 'API_TOKEN=tok-sekret-123\n');
  const round = path.join(f.bin, 'round.json');
  fs.writeFileSync(round, JSON.stringify([{ command: [f.pytest], cwd: path.join(f.repo, 'tok-sekret-123') }]));
  const bad = spawnSync(process.execPath, [script, '--repo', f.repo, '--round', round, '--test-env', envFile], { encoding: 'utf8', windowsHide: true, timeout: 60000, env: process.env });
  assert.equal(bad.status, 2, bad.stdout + bad.stderr);
  assert.doesNotMatch(bad.stdout + bad.stderr, /tok-sekret-123/, 'the folder check prints through the mask');
  // A --test-env file that is not on this PC (the test machine's): the round cannot know its values, so it prints no command word.
  fs.writeFileSync(round, JSON.stringify([[f.pytest, '--token=tok-remote-456']]));
  const away = spawnSync(process.execPath, [script, '--repo', f.repo, '--base', 'main', '--round', round, '--test-env', path.join(f.bin, 'not-here.env'), '--then-green'],
    { encoding: 'utf8', windowsHide: true, timeout: 60000, env: process.env });
  assert.doesNotMatch(away.stdout.split('\n').filter((l) => /^RED-PROOF: ROUND/.test(l)).join('\n'), /tok-remote-456/, away.stdout);
  assert.match(away.stdout, /RED-PROOF: ROUND 1 of 1 — its command is not shown/);
});

// ---- family 9: a swap and a put-back never lose the user's file or its only backup ----

// An editor's save at one exact moment, played inside the proof's own process (node --import): mode `write` saves the
// user's text just before the proof's first write of a text that holds RACE_MARK to the target; mode `delete` deletes the
// target just before the proof's first rename or removal of it.
const race = path.join(root, 'race.mjs');
fs.writeFileSync(race, [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  'const { RACE_MODE: mode, RACE_TARGET: target, RACE_USER: user, RACE_MARK: mark } = process.env;',
  'let done = false;',
  'const realWrite = fs.writeFileSync, realRm = fs.rmSync, realRename = fs.renameSync;',
  'const hit = (f) => !done && typeof f === "string" && path.resolve(f) === path.resolve(target);',
  'fs.writeFileSync = function (f, data, ...rest) {',
  '  if (mode === "write" && hit(f) && String(data).includes(mark)) { done = true; realWrite.call(fs, target, user); }',
  '  return realWrite.call(this, f, data, ...rest);',
  '};',
  'if (mode === "delete") {',
  '  fs.rmSync = function (f, ...rest) { if (hit(f)) { done = true; realRm.call(fs, target); } return realRm.call(this, f, ...rest); };',
  '  fs.renameSync = function (f, ...rest) { if (hit(f)) { done = true; realRm.call(fs, target); } return realRename.call(this, f, ...rest); };',
  '}', ''].join('\n'));
const raceNode = ['--import', pathToFileURL(race).href];

test('[fred family 9, red-proof:2830] an edit saved between the swap\'s check and its write is kept', () => {
  const f = fixture();
  f.out(3, lines('FAILED tests/test_x.py::test_new - assert 3 == 2', '1 failed, 1 passed in 0.01s'), 1);
  const target = path.join(f.repo, 'calc.py');
  const r = f.proof(['--break', 'calc.py', '--find', 'V = 2', '--put', 'V = 3'], undefined,
    { node: raceNode, env: { RACE_MODE: 'write', RACE_TARGET: target, RACE_USER: 'V = 2  # the user\'s edit\n', RACE_MARK: 'V = 3' } });
  assert.equal(fs.readFileSync(target, 'utf8'), 'V = 2  # the user\'s edit\n', 'the user\'s save is kept: ' + r.stdout + r.stderr);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /calc\.py changed while the proof ran/);
});

test('[fred family 9, red-proof:1635] an edit saved during the put-back, after its check, is kept', () => {
  const f = fixture();
  f.out(3, lines('FAILED tests/test_x.py::test_new - assert 3 == 2', '1 failed, 1 passed in 0.01s'), 1);
  const target = path.join(f.repo, 'calc.py');
  const r = f.proof(['--break', 'calc.py', '--find', 'V = 2', '--put', 'V = 3'], undefined,
    { node: raceNode, env: { RACE_MODE: 'write', RACE_TARGET: target, RACE_USER: 'V = 4  # the user\'s edit\n', RACE_MARK: 'V = 2' } });
  assert.equal(fs.readFileSync(target, 'utf8'), 'V = 4  # the user\'s edit\n', 'the user\'s save is kept: ' + r.stdout + r.stderr);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /RESTORE FAILED — calc\.py changed while the proof ran/);
});

test('[fred family 9, red-proof:2824] a file the user deletes just before the proof removes it stays deleted', () => {
  const f = fixture();
  const extra = path.join(f.repo, 'extra.py');
  fs.writeFileSync(extra, 'E = 1\n');
  f.git('add', 'extra.py'); f.git('commit', '-qm', 'extra');
  f.out(1, PY_OLD, 1);
  const r = f.proof(['--old', 'main', '--files', 'calc.py,extra.py', '--parallel', '1'], undefined, { node: raceNode, env: { RACE_MODE: 'delete', RACE_TARGET: extra } });
  assert.equal(fs.existsSync(extra), false, 'the user\'s delete is not undone: ' + r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(f.repo, 'calc.py'), 'utf8'), 'V = 2\n', 'the file the proof did swap is put back');
  assert.equal(r.status, 2, r.stdout + r.stderr);
});

test('[fred family 9, red-proof:1633] --restore puts back a backup written by an older proof, and keeps a backup it cannot use', () => {
  const f = fixture();
  const target = path.join(f.repo, 'calc.py');
  const backup = (manifestExtra, entryExtra) => {
    const dir = fs.mkdtempSync(path.join(root, 'backup-'));
    fs.writeFileSync(path.join(dir, 'file-0'), 'V = 2\n');
    const sha = execFileSync(process.execPath, ['-e', "process.stdout.write(require('crypto').createHash('sha256').update('V = 2\\n').digest('hex'))"], { encoding: 'utf8' });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ repo: f.repo, ...manifestExtra, files: [{ file: 'calc.py', existed: true, backup: 'file-0', sha, ...entryExtra }] }));
    return dir;
  };
  const restore = (dir) => spawnSync(process.execPath, [script, '--restore', dir], { encoding: 'utf8', windowsHide: true, timeout: 60000, env: process.env });
  // A manifest of an older proof (no `wrote`, no version) whose file was already swapped: put back, as that proof did.
  fs.writeFileSync(target, 'V = 3\n');
  const older = backup({}, {});
  const r = restore(older);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), 'V = 2\n');
  assert.equal(fs.existsSync(older), false);
  // A manifest of this version whose file was never written (no `wrote`) but differs now: the file is the user's, and the
  // only backup stays.
  fs.writeFileSync(target, 'V = 5  # the user\'s edit\n');
  const mine = backup({ v: 2 }, {});
  const kept = restore(mine);
  assert.equal(kept.status, 2, kept.stdout + kept.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), 'V = 5  # the user\'s edit\n');
  assert.ok(fs.existsSync(path.join(mine, 'file-0')), 'the backup is kept');
  // Never written and unchanged: nothing to do.
  fs.writeFileSync(target, 'V = 2\n');
  const clean = backup({ v: 2 }, {});
  assert.equal(restore(clean).status, 0);
  assert.equal(fs.existsSync(clean), false);
});

test('[fred family 9, red-proof:1459] a --cwd reached through a link runs each kept copy in its own folder', () => {
  const f = fixture();
  f.out(3, lines('FAILED tests/test_x.py::test_new - assert 3 == 2', '1 failed, 1 passed in 0.01s'), 1);
  f.out(2, lines('tests/test_x.py::test_older PASSED', 'tests/test_x.py::test_new PASSED', '2 passed in 0.01s'));
  const link = path.join(f.bin, 'here');
  fs.symlinkSync(f.repo, link, 'junction');
  const r = f.proof(['--cwd', link, '--break', 'calc.py', '--find', 'V = 2', '--put', 'V = 3', '--then-green', '--parallel', '2']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const ran = fs.readFileSync(path.join(f.bin, 'ran.txt'), 'utf8').trim().split('\n').map((l) => l.split(' '));
  const broken = ran.filter(([v]) => v === '3');
  assert.ok(broken.length >= 1, JSON.stringify(ran));
  assert.ok(broken.every(([, cwd]) => cwd !== fs.realpathSync(f.repo) && fs.existsSync(path.join(cwd, 'tests', 'test_x.py'))), JSON.stringify(ran));
  assert.equal(fs.readFileSync(path.join(f.repo, 'calc.py'), 'utf8'), 'V = 2\n');
});

// ---- family 11: a stop leaves nothing running and nothing swapped ----

// A process is alive when ps lists it and it is not a zombie (a dead process its parent has not read yet).
const alive = (pid) => {
  const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  return r.status === 0 && Boolean(r.stdout.trim()) && !r.stdout.trim().startsWith('Z');
};
// Round 4: it waits up to 60 s for the held processes, so it is on the time-limit list and runs on GitHub only.
test('[fred family 11, red-proof:2795/2796] a stop ends a worker in its own process group and puts back the kept copy\'s file',
  { skip: process.env.GITHUB_ACTIONS !== 'true' ? 'time limit: runs on GitHub only' : process.platform === 'win32' && 'a stop by signal is POSIX here; taskkill /T stops the whole tree on Windows' }, async () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.bin, 'hold-3.txt'), '');
    const proof = spawn(process.execPath, [script, '--repo', f.repo, '--base', 'main', '--break', 'calc.py', '--find', 'V = 2', '--put', 'V = 3', '--parallel', '2', '--', f.pytest],
      { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    let out = '';
    proof.stdout.on('data', (d) => { out += d; }); proof.stderr.on('data', (d) => { out += d; });
    const exited = new Promise((resolve) => proof.on('exit', (code) => resolve(code)));
    const held = path.join(f.bin, 'held-3.txt');
    const t0 = Date.now();
    while (!(fs.existsSync(held) && fs.readFileSync(held, 'utf8').split(' ').length === 3) && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 100));
    const [runner, worker, copy] = fs.readFileSync(held, 'utf8').split(' ');
    try {
      assert.equal(fs.readFileSync(path.join(copy, 'calc.py'), 'utf8'), 'V = 3\n', 'the break is in place while its run waits');
      proof.kill('SIGTERM');
      const code = await exited;
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(code, 2, out);
      assert.match(out, /stopped by SIGTERM; files restored/, out);
      assert.equal(alive(worker), false, 'the worker in its own process group is stopped: ' + out);
      assert.equal(fs.readFileSync(path.join(copy, 'calc.py'), 'utf8'), 'V = 2\n', 'the kept copy\'s file is put back');
    } finally {
      for (const pid of [worker, runner]) if (alive(pid)) process.kill(Number(pid), 'SIGKILL');
      if (proof.exitCode === null) proof.kill('SIGKILL');
    }
  });
