// 2026-12-15 (owner, 1.5.0 item 21): "The proof tool on Python projects: read pytest results; put only product code back
// and keep every test file and test helper at the new state; run the proofs of one round together."
// No Python is needed: the end-to-end proofs run a small node script that prints pytest-shaped output and fails or passes
// by the files it reads, as pytest would on that code.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as m from '../scripts/red-proof.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-red-proof-python-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const tmp = path.join(root, 'tmp');
fs.mkdirSync(tmp);
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
// Every state file, lock, backup and copy of the proofs these tests start stays in this test's own folder.
const env = {
  ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'), SANAD_CODEX_DIR: path.join(root, 'codex'),
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp,
};
const ONE_RUN_PROVED = /^RED-PROOF: PROVED ✓ — one run \(no break plan\): every new test failed on the old code, and the fix is green; files restored\.$/gm;

const lines = (...l) => l.join('\n') + '\n';
const rule = (t) => `${'='.repeat(12)} ${t} ${'='.repeat(12)}`;

test('[21a] pytest: the short summary and -v lines name each failing test by its file, class and name, with its reason', () => {
  assert.equal(typeof m.pytestFailures, 'function', 'red-proof.mjs reads pytest output');
  const out = lines(
    rule('test session starts'),
    'platform linux -- Python 3.12.1, pytest-8.0.0, pluggy-1.4.0',
    'collected 5 items',
    '',
    'tests/test_calc.py::test_older PASSED                                    [ 20%]',
    'tests/test_calc.py::test_adds FAILED                                     [ 40%]',
    'tests/test_calc.py::TestCalc::test_adds_negative FAILED                  [ 60%]',
    'tests/test_calc.py::test_divides[2-1] FAILED                             [ 80%]',
    'tests/test_db.py::test_saves ERROR                                       [100%]',
    '',
    rule('FAILURES'),
    '    def test_adds():',
    '>       assert add(2, 3) == 5',
    'E       assert -1 == 5',
    rule('short test summary info'),
    'FAILED tests/test_calc.py::test_adds - assert -1 == 5',
    'FAILED tests/test_calc.py::TestCalc::test_adds_negative - AssertionError: wrong sign',
    'FAILED tests/test_calc.py::test_divides[2-1] - ZeroDivisionError: division by zero',
    'ERROR tests/test_db.py::test_saves - psycopg2.OperationalError: connection refused',
    '==================== 3 failed, 1 passed, 1 error in 0.12s =====================');
  assert.deepEqual(m.failureReasons(out), [
    { name: 'tests/test_calc.py > test_adds', kind: 'assert', why: 'assert -1 == 5', runner: 'pytest' },
    { name: 'tests/test_calc.py > TestCalc > test_adds_negative', kind: 'assert', why: 'AssertionError: wrong sign', runner: 'pytest' },
    { name: 'tests/test_calc.py > test_divides', kind: 'other', why: 'ZeroDivisionError: division by zero', runner: 'pytest' },
    { name: 'tests/test_db.py > test_saves', kind: 'env', why: 'psycopg2.OperationalError: connection refused', runner: 'pytest' },
  ]);
});

test('[21a] pytest: a test that failed in several cases is one failing test; -v lines alone name it; a missing name is a setup failure', () => {
  assert.equal(typeof m.pytestFailures, 'function', 'red-proof.mjs reads pytest output');
  const verbose = lines(
    'tests/test_x.py::test_a[1] PASSED',
    'tests/test_x.py::test_a[2] FAILED',
    'tests/test_x.py::test_a[3] FAILED',
    '===== 2 failed, 1 passed in 0.01s =====');
  assert.deepEqual(m.failureReasons(verbose), [{ name: 'tests/test_x.py > test_a', kind: 'other', why: '', runner: 'pytest' }]);
  // -q: no rule around the totals. The old code lacks a function the new test calls: a setup failure, as in the other runners.
  const quiet = lines(
    '.F.                                                                      [100%]',
    rule('short test summary info'),
    "FAILED tests/test_x.py::test_b - AttributeError: module 'calc' has no attribute 'mul'",
    '1 failed, 2 passed in 0.03s');
  const why = m.failureReasons(quiet);
  assert.deepEqual(why, [{ name: 'tests/test_x.py > test_b', kind: 'setup', why: "AttributeError: module 'calc' has no attribute 'mul'", runner: 'pytest' }]);
  assert.equal(m.noTestRan({ output: quiet, why }), false, 'the totals show tests that ran');
});

test('[21a] pytest: a test file that did not load is a whole-file setup failure, and no test ran', () => {
  assert.equal(typeof m.pytestFailures, 'function', 'red-proof.mjs reads pytest output');
  const out = lines(
    rule('ERRORS'),
    "ImportError while importing test module '/work/tests/test_new.py'.",
    "E   ModuleNotFoundError: No module named 'calc2'",
    rule('short test summary info'),
    "ERROR tests/test_new.py - ModuleNotFoundError: No module named 'calc2'",
    '!!!!!!!!!!!!!!!!!!!! Interrupted: 1 error during collection !!!!!!!!!!!!!!!!!!!!',
    '1 error in 0.05s');
  const why = m.failureReasons(out);
  assert.deepEqual(why, [{ name: 'tests/test_new.py [ tests/test_new.py ]', kind: 'setup', why: "ModuleNotFoundError: No module named 'calc2'", runner: 'pytest' }]);
  assert.equal(m.fileLoadFailure(why[0]), true);
  assert.equal(m.noTestRan({ output: out, why }), true, 'a file that did not load ran no test');
});

test("[21a] pytest lines quoted in a node test's failure details are that test's reason, not a pytest run", () => {
  assert.equal(typeof m.pytestFailures, 'function', 'red-proof.mjs reads pytest output');
  const tap = lines(
    'TAP version 13',
    '# Subtest: reads pytest',
    'not ok 1 - reads pytest',
    '  ---',
    "  duration_ms: 1.2",
    "  location: '/w/a.test.mjs:3:1'",
    "  failureType: 'testCodeFailure'",
    '  error: |-',
    '    Expected values to be strictly equal:',
    '    FAILED tests/test_x.py::test_a - assert 1 == 2',
    '    ======= 1 failed in 0.01s =======',
    "  code: 'ERR_ASSERTION'",
    "  name: 'AssertionError'",
    '  ...',
    '1..1',
    '# tests 1');
  const why = m.failureReasons(tap);
  assert.equal(why.length, 1, JSON.stringify(why));
  assert.equal(why[0].runner, 'node');
});

test('[21a] a pytest failure is named by its own test name, also after it crossed from the test machine', () => {
  assert.deepEqual([...m.ownNames({ name: 'tests/test_x.py > TestA > test_b', runner: 'pytest' })], ['test_b']);
  const back = m.readCaughtLine(m.caughtLine(0, [{ name: 'tests/test_x.py > test_b', runner: 'pytest' }]));
  assert.deepEqual(back.failed, [{ name: 'tests/test_x.py > test_b', runner: 'pytest', kind: 'other' }]);
});

test('[21a] a Python test file: its module and class tests are read, skipped and nested ones are not; the new ones match pytest names', () => {
  assert.equal(typeof m.pythonTests, 'function', 'red-proof.mjs reads Python test files');
  // 2026-12-16 (Codex review PR 113, family 6, round 2): a sure file (no triple quote, no f-string) is read in full; the
  // same file with a docstring is not sure, and is checked below.
  const text = lines(
    'import pytest',
    'import unittest',
    'from calc import add',
    '',
    'def helper():',
    '    def test_nested():',
    '        pass',
    '',
    'def test_module_level():',
    '    assert add(1, 2) == 3',
    '',
    '@pytest.mark.skip(reason="later")',
    'def test_skipped():',
    '    pass',
    '',
    '@pytest.mark.parametrize("a,b", [',
    '    (1, 2),',
    '])',
    'def test_param(a, b):',
    '    assert add(a, b) == a + b',
    '',
    'async def test_async():',
    '    pass',
    '',
    'class TestCalc:',
    '    def setup_method(self):',
    '        pass',
    '',
    '    def test_in_class(self):',
    '        def test_inner():',
    '            pass',
    '        assert True',
    '',
    '@pytest.mark.skip',
    'class TestSkipped:',
    '    def test_never(self):',
    '        pass',
    '',
    'class Helper:',
    '    def test_not_collected(self):',
    '        pass',
    '',
    'class CalcCase(unittest.TestCase):',
    '    def test_unittest(self):',
    '        pass');
  const at = (s) => text.split('\n').findIndex((l) => l.includes(s)) + 1;
  assert.deepEqual(m.pythonTests(text, 'tests/test_calc.py'), [
    { file: 'tests/test_calc.py', line: at('def test_module_level'), titles: ['test_module_level'], suites: [] },
    // Round 3: only the plainest skip line skips; `@pytest.mark.skip(reason=…)` runs (the bare one above TestSkipped skips).
    { file: 'tests/test_calc.py', line: at('def test_skipped'), titles: ['test_skipped'], suites: [] },
    { file: 'tests/test_calc.py', line: at('def test_param'), titles: ['test_param'], suites: [] },
    { file: 'tests/test_calc.py', line: at('def test_async'), titles: ['test_async'], suites: [] },
    { file: 'tests/test_calc.py', line: at('def test_in_class'), titles: ['test_in_class'], suites: ['TestCalc'] },
    { file: 'tests/test_calc.py', line: at('def test_unittest'), titles: ['test_unittest'], suites: ['CalcCase'] },
  ]);
  // Not sure (a docstring): every def test counts as a running test, the one in the docstring, the nested ones and the
  // skipped ones too (more evidence asked, never less).
  const unsure = lines('"""Module docstring.', 'def test_in_docstring():', '"""', text);
  assert.deepEqual(m.pythonTests(unsure, 'tests/test_calc.py').map((t) => [...t.suites, ...t.titles].join('::')), ['test_in_docstring', 'test_nested',
    'test_module_level', 'test_skipped', 'test_param', 'test_async', 'TestCalc::test_in_class', 'TestCalc::test_inner', 'TestSkipped::test_never',
    'Helper::test_not_collected', 'CalcCase::test_unittest']);
  // The new tests of a change, and the old-code run's pytest names that make them red there.
  const base = lines('from calc import add', '', 'def test_older():', '    assert add(0, 0) == 0');
  const now = lines(base, 'def test_adds():', '    assert add(2, 3) == 5', '', 'class TestCalc:', '    def test_adds(self):', '        assert add(-1, -2) == -3');
  const fresh = m.markNewTests(now, base, 'tests/test_calc.py').filter((t) => t.isNew);
  assert.deepEqual(fresh.map((t) => [t.titles[0], t.suites || []]), [['test_adds', []], ['test_adds', ['TestCalc']]]);
  const names = m.failureReasons(lines(rule('short test summary info'),
    'FAILED tests/test_calc.py::test_adds - assert -1 == 5', 'FAILED tests/test_calc.py::TestCalc::test_adds - assert 1 == -3', '2 failed, 1 passed in 0.02s')).map((w) => w.name);
  assert.deepEqual(m.redOldTests(fresh, names).map((t) => t.line), fresh.map((t) => t.line), 'each new test is red by its own pytest name');
  // Only the class test failed: the module-level test of the same name is not credited by it.
  assert.deepEqual(m.redOldTests(fresh, ['tests/test_calc.py > TestCalc > test_adds']).map((t) => t.line), [fresh[1].line]);
});

test('[21b] test code: test files, any file in a tests/ or test/ folder, and conftest.py; product code is not', () => {
  assert.equal(typeof m.isTestCode, 'function', 'red-proof.mjs tells test code from product code');
  const cases = [
    ['tests/helpers.py', true], ['tests/data/fixture.json', true], ['test/util.js', true], ['src/conftest.py', true], ['conftest.py', true],
    ['tests/test_x.py', true], ['pkg/x_test.py', true], ['web/src/app.test.tsx', true], ['Api.Tests/OrderTests.cs', true], ['tests\\win\\helper.py', true],
    ['src/calc.py', false], ['src/testing.py', false], ['app.cjs', false], ['contests/x.py', false], ['src/latest/x.py', false],
  ];
  for (const [file, want] of cases) assert.equal(m.isTestCode(file), want, file);
});

// ---- End to end: a Python project, its tests run by a stand-in for pytest ----

// The stand-in: pytest-shaped output from the code it reads. calc.py holds the fix when it adds; the new tests use the
// fixture tests/conftest.py adds (HELPER = 2): without it they stop at setup, as pytest's "fixture not found".
// --always-pass: every test passes, whatever the code.
const FAKE_PYTEST = `import fs from 'node:fs';
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const fixed = read('calc.py').includes('return a + b');
const fixture = read('tests/conftest.py').includes('HELPER = 2');
const pass = process.argv.includes('--always-pass');
const rule = (t) => '='.repeat(12) + ' ' + t + ' ' + '='.repeat(12);
const out = [rule('test session starts'), 'platform linux -- Python 3.12.1, pytest-8.0.0', 'collected 3 items', ''];
const ids = ['tests/test_calc.py::test_older', 'tests/test_calc.py::test_adds', 'tests/test_calc.py::TestCalc::test_adds_negative'];
let code = 0;
if (pass || (fixed && fixture)) {
  for (const id of ids) out.push(id + ' PASSED');
  out.push(rule('3 passed in 0.02s'));
} else if (!fixture) {
  out.push(ids[0] + ' PASSED', ids[1] + ' ERROR', ids[2] + ' ERROR', rule('short test summary info'));
  for (const id of ids.slice(1)) out.push('ERROR ' + id + " - fixture 'calc_pair' not found");
  out.push(rule('1 passed, 2 errors in 0.02s'));
  code = 1;
} else {
  out.push(ids[0] + ' PASSED', ids[1] + ' FAILED', ids[2] + ' FAILED', rule('FAILURES'), 'E       assert -1 == 5', rule('short test summary info'));
  out.push('FAILED ' + ids[1] + ' - assert -1 == 5', 'FAILED ' + ids[2] + ' - AssertionError: assert 1 == -3');
  out.push(rule('2 failed, 1 passed in 0.03s'));
  code = 1;
}
console.log(out.join(String.fromCharCode(10)));
process.exit(code);
`;

let n = 0;
// `head` (round 4): lines put before the test file's text at the base (`base`) and at the fix.
function pythonRepo({ base: baseHead = '', head = '' } = {}) {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  const write = (f, text) => fs.writeFileSync(path.join(repo, f), text);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  write('calc.py', 'def add(a, b):\n    return a - b\n');
  write('tests/conftest.py', 'HELPER = 1\n');
  write('tests/test_calc.py', baseHead + 'from calc import add\n\ndef test_older():\n    assert add(0, 0) == 0\n');
  write('fake_pytest.mjs', FAKE_PYTEST);
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  write('calc.py', 'def add(a, b):\n    return a + b\n');
  write('tests/conftest.py', 'HELPER = 2\n');
  write('tests/test_calc.py', head + 'from calc import add\n\ndef test_older():\n    assert add(0, 0) == 0\n\ndef test_adds(calc_pair):\n    assert add(2, 3) == 5\n\nclass TestCalc:\n    def test_adds_negative(self, calc_pair):\n        assert add(-1, -2) == -3\n');
  git('add', '--all'); git('commit', '-qm', 'fix');
  const run = (args) => spawnSync(process.execPath, [script, '--repo', repo, ...args], { encoding: 'utf8', windowsHide: true, timeout: 180000, env });
  const proofArgs = ['--base', 'main', '--old', 'main', '--files', 'calc.py,tests/conftest.py', '--then-green', '--strict-tests', '--parallel', '1'];
  const read = (f) => fs.readFileSync(path.join(repo, f), 'utf8');
  return { repo, git, run, proofArgs, read };
}
const lastLine = (r) => r.stdout.trim().split(/\r?\n/).pop();

test('[21a][21b] a Python change is proved: pytest failures are read, and a test helper named in --files stays at the new state', () => {
  const f = pythonRepo();
  const r = f.run([...f.proofArgs, '--', process.execPath, 'fake_pytest.mjs']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^RED-PROOF: tests\/conftest\.py is test code \(a test file or a test helper\), so the old-code run keeps it at the new state; only product code goes back\.$/m);
  assert.match(r.stdout, /RED-PROOF: RED ✓ — the tests fail on main for calc\.py \(exit 1; 2 of 2 failing test\(s\) by an assertion\)/);
  assert.match(r.stdout, /TEST ✓ test_adds: old code RED/);
  assert.match(r.stdout, /TEST ✓ test_adds_negative: old code RED/);
  assert.match(r.stdout, /GREEN ✓ the tests pass on the fixed tree/);
  assert.equal((r.stdout.match(ONE_RUN_PROVED) || []).length, 1, r.stdout);
  assert.equal(f.read('calc.py'), 'def add(a, b):\n    return a + b\n', 'the product file is back at the fix');
  assert.equal(f.read('tests/conftest.py'), 'HELPER = 2\n', 'the helper was never put back');
  assert.equal(f.git('status', '--porcelain'), '', 'the work tree is as it was');
});

// Round 4 (Codex, red-proof:2164): the base had a module docstring (not read for certain: it marks nothing skipped), the fix
// drops it and keeps an unchanged skipped test. That test is not one "this change adds skipped": the proof is proved.
test('[r4 2164] an unchanged skipped test is not newly skipped when the base module had a docstring', () => {
  const skipped = 'import pytest\n\n@pytest.mark.skip\ndef test_skipped():\n    pass\n\n';
  const f = pythonRepo({ base: '"""Calc tests."""\n' + skipped, head: skipped });
  const r = f.run([...f.proofArgs, '--', process.execPath, 'fake_pytest.mjs']);
  assert.doesNotMatch(r.stdout, /test_skipped: this change adds it skipped/, r.stdout);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal((r.stdout.match(ONE_RUN_PROVED) || []).length, 1, r.stdout);
});

test('[21b] --files that names test code alone is refused: nothing would go back', () => {
  const f = pythonRepo();
  const r = f.run(['--base', 'main', '--old', 'main', '--files', 'tests/conftest.py,tests/test_calc.py', '--then-green', '--parallel', '1', '--', process.execPath, 'fake_pytest.mjs']);
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stdout, /--files names only test code \(a test file or a test helper\): tests\/conftest\.py, tests\/test_calc\.py/);
  assert.equal(lastLine(r), 'RED-PROOF: REFUSED — nothing ran');
  assert.doesNotMatch(r.stdout, /RED ✓|GREEN/);
});

test('[21c] --round runs the proofs of one round in one command: each proof as alone, each with its own log, then one round line', () => {
  const f = pythonRepo();
  const round = path.join(root, `round-${n}.json`);
  fs.writeFileSync(round, JSON.stringify([[process.execPath, 'fake_pytest.mjs'], { command: [process.execPath, 'fake_pytest.mjs', 'tests/test_calc.py'] }]));
  const log = path.join(root, `proof-${n}.log`);
  const r = f.run([...f.proofArgs, '--log', log, '--round', round]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^RED-PROOF: ROUND 1 of 2 — .*fake_pytest\.mjs; its log: .*proof-\d+-1\.log$/m);
  assert.match(r.stdout, /^RED-PROOF: ROUND 2 of 2 — .*fake_pytest\.mjs tests\/test_calc\.py; its log: .*proof-\d+-2\.log$/m);
  assert.equal((r.stdout.match(ONE_RUN_PROVED) || []).length, 2, r.stdout);
  assert.ok(r.stdout.indexOf('ROUND 2 of 2') > r.stdout.search(ONE_RUN_PROVED), 'the second proof starts after the first ended');
  assert.equal(lastLine(r), 'RED-PROOF: ROUND ✓ — all 2 proof(s) passed (exit 0), one after another in this one command; each proof\'s own lines are above.');
  for (const k of [1, 2]) {
    const own = fs.readFileSync(log.replace(/\.log$/, `-${k}.log`), 'utf8');
    assert.match(own.split(/\r?\n/)[0], /^RED-PROOF-LOG: tree [0-9a-f]{40,64} at /);
    assert.match(own, /RED-PROOF: PROVED ✓ — one run/);
  }
  assert.equal(fs.existsSync(log), false, 'the round itself keeps no log of its own');
  assert.equal(f.git('status', '--porcelain'), '', 'the work tree is as it was');
});

test('[21c] --round runs every proof, also after one that failed, and ends with the first failing exit code', () => {
  const f = pythonRepo();
  const round = path.join(root, `round-${n}.json`);
  fs.writeFileSync(round, JSON.stringify([[process.execPath, 'fake_pytest.mjs', '--always-pass'], [process.execPath, 'fake_pytest.mjs']]));
  const r = f.run([...f.proofArgs, '--round', round]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: NOT RED ✗ — the tests pass on main/);
  assert.equal((r.stdout.match(ONE_RUN_PROVED) || []).length, 1, 'the second proof still ran and passed');
  assert.equal(lastLine(r), "RED-PROOF: ROUND ✗ — 1 of 2 proof(s) did not pass: proof 1 (exit 1); each proof's own lines are above.");
});

test('[21c] --round is refused, before anything runs, with a command after -- or a file that is not a list of commands', () => {
  const f = pythonRepo();
  const good = path.join(root, `round-${n}-good.json`);
  fs.writeFileSync(good, JSON.stringify([[process.execPath, 'fake_pytest.mjs']]));
  const bad = path.join(root, `round-${n}-bad.json`);
  fs.writeFileSync(bad, JSON.stringify([[process.execPath, 'fake_pytest.mjs'], { command: 'node fake_pytest.mjs' }]));
  const cases = [
    ['a command after --', [...f.proofArgs, '--round', good, '--', process.execPath, 'fake_pytest.mjs'], /no command may follow --/],
    ['an entry that is not a list of words', [...f.proofArgs, '--round', bad], /must be a JSON list of one or more test commands/],
    ['a file that is not there', [...f.proofArgs, '--round', path.join(root, 'no-such-round.json')], /cannot read --round/],
  ];
  for (const [name, args, line] of cases) {
    const r = f.run(args);
    assert.equal(r.status, 2, name + ': ' + r.stdout);
    assert.match(r.stdout, line, name);
    assert.equal(lastLine(r), 'RED-PROOF: REFUSED — nothing ran', name);
    assert.doesNotMatch(r.stdout, /ROUND 1 of|RED ✓|GREEN/, name);
  }
});
