import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 7: F1, F2, F3, F5, F6): how the proof reads red and green.
//   - On the old code a test counts red only when every failure line its runner printed for it (each parameter case) names
//     it and gives an assertion reason (or 'missing' after a passing green). 'other', 'setup' or an empty reason is not sure:
//     not counted in the RED ✓ verdict, the one-run list or the saved facts.
//   - A new test counts green only when the green run does not hide it: when the green totals count skipped tests the runner
//     did not name one by one (pytest -q "1 skipped"), no new test of that command counts green.
//   - A failing name credits a test only when its suite path equals the test's suite path exactly, both ways.
// No Python is needed: a node script prints pytest-shaped output by the code it reads, as in v15-red-proof-python.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as m from '../scripts/red-proof.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-red-green-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const tmp = path.join(root, 'tmp');
fs.mkdirSync(tmp);
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
const env = {
  ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'), SANAD_CODEX_DIR: path.join(root, 'codex'),
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp,
};
const lines = (...l) => l.join('\n') + '\n';
const rule = (t) => `${'='.repeat(12)} ${t} ${'='.repeat(12)}`;

// Round 2 (2026-12-16, strict rule): a pytest test is a sure red only with ONE FAILED summary line whose reason starts with
// an assertion, no ERROR line and no parametrised case. ERROR before FAILED, a parameter id with " - ",
// "FileNotFoundError: expected …", an ERROR "Unable to find role=button" and a progress line alone are not sure.
test('[F1][F2][F3][F6] pytest: only one plain FAILED line with an assertion reason is a sure red', () => {
  const out = lines(rule('test session starts'),
    'tests/test_x.py::test_progress_only FAILED',
    rule('short test summary info'),
    'ERROR tests/test_x.py::test_a - RuntimeError: teardown',
    'FAILED tests/test_x.py::test_a - assert 1 == 2',
    'FAILED tests/test_x.py::test_b[1] - assert 1 == 2',
    'FAILED tests/test_x.py::test_b[a - b] - FileNotFoundError: no file',
    'FAILED tests/test_x.py::test_c - FileNotFoundError: expected config.json to exist',
    'ERROR tests/test_x.py::test_d - RuntimeError: Unable to find role=button',
    'FAILED tests/test_x.py::test_e - assert 1 == 2',
    'FAILED tests/test_x.py::test_e - assert 1 == 2',
    'FAILED tests/test_x.py::test_ok - AssertionError: expected 2',
    '6 failed, 2 errors in 0.02s');
  const why = m.failureReasons(out);
  assert.deepEqual(m.sureRedNames(why), ['tests/test_x.py > test_ok']);
});

test('[F1][F2] only an assertion (or a missing element after green) is a sure red: another error or no reason is not', () => {
  const why = [{ name: 'a.test.ts > s > ok', kind: 'assert', why: 'AssertionError: expected 1 to be 2', runner: 'vitest' },
    { name: 'a.test.ts > s > other', kind: 'other', why: 'Error: ENOENT', runner: 'vitest' },
    { name: 'a.test.ts > s > none', kind: 'assert', why: '', runner: 'vitest' }];
  assert.deepEqual(m.sureRedNames(why), ['a.test.ts > s > ok']);
  assert.deepEqual(m.sureRedNames([{ name: 'a.test.ts > s > t', kind: 'missing', why: 'Unable to find an element', runner: 'vitest' }]), ['a.test.ts > s > t']);
  // A dotnet theory: one case by an assertion, one by an exception: the test is not sure.
  const theory = [{ name: 'Api.T.Adds(x: 1)', kind: 'assert', why: 'Assert.Equal() Failure', runner: 'dotnet' }, { name: 'Api.T.Adds(x: 2)', kind: 'other', why: 'System.IO.IOException', runner: 'dotnet' }];
  assert.deepEqual(m.sureRedNames(theory), []);
});

test('[F6] a failing name credits a test only when its suite path is the test\'s, both ways', () => {
  const top = { file: 'tests/test_s.py', line: 3, titles: ['test_save'], suites: [] };
  assert.deepEqual(m.redOldMatches([top], ['tests/test_s.py > TestOld > test_save']), [], 'a class test never credits a module-level test');
  assert.deepEqual(m.redOldMatches([top], ['tests/test_s.py > test_save']), [top]);
  const suited = { file: 'tests/test_s.py', line: 9, titles: ['test_save'], suites: ['TestNew'] };
  assert.deepEqual(m.redOldMatches([suited], ['tests/test_s.py > test_save']), [], 'a module-level failure never credits a class test');
  assert.deepEqual(m.redOldMatches([suited], ['tests/test_s.py > TestOld > test_save']), []);
  assert.deepEqual(m.redOldMatches([suited], ['tests/test_s.py > TestNew > test_save']), [suited]);
  const js = { file: 'src/a.test.ts', line: 2, titles: ['adds'] };
  assert.deepEqual(m.redOldMatches([js], ['src/a.test.ts > older suite > adds']), [], 'a suited vitest failure never credits a top-level test');
});

test('[F5] skipped tests the green run counts but does not name hide every new test of the command', () => {
  assert.equal(m.unnamedSkips('..s\n2 passed, 1 skipped in 0.01s\n'), true);
  assert.equal(m.unnamedSkips('tests/test_x.py::test_a SKIPPED (later)\n========= 2 passed, 1 skipped in 0.01s =========\n'), false);
  assert.equal(m.unnamedSkips('..\n2 passed in 0.01s\n'), false);
  assert.equal(m.unnamedSkips('      Tests  2 passed | 1 skipped (3)\n'), true);
  assert.equal(m.unnamedSkips('Passed!  - Failed:     0, Passed:     2, Skipped:     1, Total:     3\n'), true);
  assert.equal(m.unnamedSkips('# tests 3\n# pass 2\n# skipped 1\n'), true);
  // Named one by one: not hidden. A dotnet run's longer summary counts the same skip again; it is read once.
  assert.equal(m.unnamedSkips('  Skipped Api.T.Later [< 1 ms]\nTotal tests: 3\n     Passed: 2\n    Skipped: 1\nPassed!  - Failed:     0, Passed:     2, Skipped:     1, Total:     3\n'), false);
  assert.equal(m.unnamedSkips('  ○ skipped later\nTests:       1 skipped, 2 passed, 3 total\n'), false);
});

// ---- End to end: a one-run proof with a stand-in for pytest ----

const FAKE_PYTEST = `import fs from 'node:fs';
const fixed = fs.readFileSync('calc.py', 'utf8').includes('return a + b');
const mode = process.env.FAKE_MODE;
const rule = (t) => '='.repeat(12) + ' ' + t + ' ' + '='.repeat(12);
const out = [];
let code = 0;
if (fixed) {
  if (mode === 'skipq') out.push('.s', '1 passed, 1 skipped in 0.01s');
  else out.push(rule('test session starts'), 'tests/test_calc.py::test_older PASSED', 'tests/test_calc.py::test_adds PASSED', rule('2 passed in 0.02s'));
} else {
  const reason = mode === 'other' ? 'FileNotFoundError: [Errno 2] No such file or directory: data.csv' : 'assert -1 == 5';
  out.push(rule('test session starts'), 'tests/test_calc.py::test_older PASSED', 'tests/test_calc.py::test_adds FAILED', rule('short test summary info'),
    'FAILED tests/test_calc.py::test_adds - ' + reason, rule('1 failed, 1 passed in 0.03s'));
  code = 1;
}
console.log(out.join(String.fromCharCode(10)));
process.exit(code);
`;
let n = 0;
function repoOf() {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  const write = (f, text) => fs.writeFileSync(path.join(repo, f), text);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  write('calc.py', 'def add(a, b):\n    return a - b\n');
  write('tests/test_calc.py', 'from calc import add\n\ndef test_older():\n    assert add(0, 0) == 0\n');
  write('fake_pytest.mjs', FAKE_PYTEST);
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  write('calc.py', 'def add(a, b):\n    return a + b\n');
  write('tests/test_calc.py', 'from calc import add\n\ndef test_older():\n    assert add(0, 0) == 0\n\ndef test_adds():\n    assert add(2, 3) == 5\n');
  git('add', '--all'); git('commit', '-qm', 'fix');
  return (mode) => spawnSync(process.execPath, [script, '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'calc.py', '--then-green', '--strict-tests', '--parallel', '1',
    '--', process.execPath, 'fake_pytest.mjs'], { encoding: 'utf8', windowsHide: true, timeout: 180000, env: { ...env, FAKE_MODE: mode } });
}

test('[F1] a new test that fails on the old code by another error (FileNotFoundError) is not red: NOT RED, never PROVED', () => {
  const run = repoOf();
  const ok = run('assert');
  assert.equal(ok.status, 0, 'an assertion is red: ' + ok.stdout + ok.stderr);
  const r = run('other');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: NOT RED ✗ — 1 test\(s\) fail on main/);
  assert.doesNotMatch(r.stdout, /RED ✓|PROVED ✓|TEST ✓ test_adds/);
});

// ---- Round 2 (2026-12-16): the rest of family 7 ----

test('[F4] a name the runner printed twice (an assertion, then another reason) is not a sure red', () => {
  const out = lines(' FAIL  src/a.test.ts > s > saves', 'AssertionError: expected 1 to be 2', '',
    ' FAIL  src/a.test.ts > s > saves', 'Error: missing configuration', '', '      Tests  1 failed (1)');
  const why = m.failureReasons(out);
  assert.equal(why.length, 1);
  assert.deepEqual(m.sureRedNames(why), []);
});

test('[F5] a test whose file failed to load because it imports an added file is never a sure red', () => {
  const text = "import { helper } from './lib/helper';\ndescribe('s', () => {\n  it('uses it', () => { expect(helper()).toBe(1); });\n});\n";
  const load = { name: 'src/a.test.ts [ src/a.test.ts ]', kind: 'setup', why: 'Error: Failed to resolve import "./lib/helper" from "src/a.test.ts"', runner: 'vitest' };
  const why = m.absentImports([load], ['src/lib/helper.ts'], ['src/a.test.ts'], () => text);
  assert.ok(why.length >= 1 && why[0].why.startsWith('imports src/lib/helper.ts'), JSON.stringify(why));
  assert.deepEqual(m.sureRedNames(why), []);
});

test('[F7][F8][F9] a failing name credits only the exact test: case, file path and .NET class included', () => {
  const t = { file: 'src/a.test.ts', line: 2, titles: ['save'], suites: ['TestAPI'] };
  assert.deepEqual(m.redOldMatches([t], ['src/a.test.ts > TestApi > save']), [], 'TestApi is not TestAPI');
  assert.deepEqual(m.redOldMatches([t], ['src/a.test.ts > TestAPI > save']), [t]);
  assert.deepEqual(m.redOldMatches([t], ['legacy/src/a.test.ts > TestAPI > save']), [], 'a relative path that only ends with the file is another file');
  assert.deepEqual(m.redOldMatches([t], ['C:/copies/1/src/a.test.ts > TestAPI > save']), [t], 'an absolute path (node TAP, a kept copy) ends with the file');
  const web = { file: 'web/src/a.test.ts', line: 2, titles: ['save'], suites: ['TestAPI'] };
  assert.deepEqual(m.redOldMatches([web], ['src/a.test.ts > TestAPI > save']), []);
  assert.deepEqual(m.redOldMatches([web], ['src/a.test.ts > TestAPI > save'], { cwd: 'web' }), [web], 'printed from the proof folder web/');
  const cs = { file: 'Api.Tests/NewTests.cs', line: 3, titles: ['Save'] };
  Object.defineProperty(cs, 'klass', { value: 'NewTests', enumerable: false });
  assert.deepEqual(m.redOldMatches([cs], ['App.Tests.OldTests.Save']), [], 'OldTests.Save is another class');
  assert.deepEqual(m.redOldMatches([cs], ['App.Tests.NewTests.Save']), [cs]);
});

test('[F9] a dotnet theory case (a name with arguments) is a parametrised test: not a sure red', () => {
  assert.deepEqual(m.sureRedNames([{ name: 'App.T.Adds(x: 1)', kind: 'assert', why: 'Assert.Equal() Failure', runner: 'dotnet' }]), []);
  assert.deepEqual(m.sureRedNames([{ name: 'App.T.Adds', kind: 'assert', why: 'Assert.Equal() Failure', runner: 'dotnet' }]), ['App.T.Adds']);
});

test('[F11] a green run whose totals leave tests out (deselected, todo) hides every new test', () => {
  assert.equal(m.unnamedSkips('.\n1 passed, 1 deselected in 0.01s\n'), true);
  assert.equal(m.unnamedSkips('# tests 2\n# pass 1\n# todo 1\n'), true);
  assert.equal(m.unnamedSkips('.\n1 passed in 0.01s\n'), false);
});

// 2026-12-16 (owner, 1.5.0 item 21, round 3): a file not read for certain is read wide on both sides; only a name the
// base lacked is new (was: every test of it counted as new, so one added test asked a proof of all of them).
test('[family 6 → item 21] a Python file not read for certain is read wide on both sides: only a name the base lacked is new', () => {
  const base = 'def test_old():\n    assert 1\n';
  const sure = m.markNewTests(base + 'def test_new():\n    assert 1\n', base, 'tests/test_a.py');
  assert.deepEqual(sure.map((t) => [t.titles[0], t.isNew]), [['test_old', false], ['test_new', true]]);
  const doc = '"""a docstring"""\n';
  const unsure = m.markNewTests(doc + base, doc + base, 'tests/test_a.py');
  assert.deepEqual(unsure.map((t) => [t.titles[0], t.isNew]), [['test_old', false]]);
});

// F12: a new test red on the old code by an assertion and skipped on the fixed tree saves no "red on the old code" fact.
const FAKE_VITEST = `const fs = require('node:fs');
if (fs.readFileSync('app.cjs', 'utf8').includes('2')) { console.log('      Tests  1 skipped (1)'); process.exit(0); }
console.log(' FAIL  src/a.test.cjs > app > is two'); console.log('AssertionError: expected 1 to be 2'); console.log('      Tests  1 failed (1)');
process.exit(1);
`;
test('[F12] a new test skipped on the fixed tree saves no passing evidence', () => {
  const repo = path.join(root, 'repo-f12');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'check.cjs'), FAKE_VITEST);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), "describe('app', () => {\n  it('is two', () => {});\n});\n");
  git('add', '--all'); git('commit', '-qm', 'fix');
  const r = spawnSync(process.execPath, [script, '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--parallel', '1',
    '--', process.execPath, 'check.cjs'], { encoding: 'utf8', windowsHide: true, timeout: 180000, env });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: RED ✓/);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ is two: the green run counts skipped/);
  const saved = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else saved.push(fs.readFileSync(p, 'utf8')); } };
  walk(path.join(root, 'state'));
  assert.equal(saved.some((s) => s.includes('"redOld"') && s.includes('is two')), false, 'no red-on-the-old-code fact names the skipped test');
});

test('[F5] green with pytest -q and an unnamed "1 skipped": the new test does not count green, never PROVED', () => {
  const run = repoOf();
  const r = run('skipq');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ test_adds: .*skipped/);
  assert.doesNotMatch(r.stdout, /PROVED ✓/);
});
