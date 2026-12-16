import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 6: D24, DS1, F7): how a Python test file's tests are read. A triple quote opens a
// string only at the start of a code statement, never on or after a `#`; a file whose triple quotes cannot be paired for
// certain counts every `def test…` in it as a running test. Only an unconditional @pytest.mark.skip / @unittest.skip marks
// a test skipped: skipif, skipIf, skipUnless and xfail count as running, so a new test under them is asked for evidence.
// red-proof.mjs (pythonTests) and proof-record.mjs (declaredTests, testSpans, skippedLines) read with one function.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as proof from '../scripts/red-proof.mjs';
import * as record from '../scripts/proof-record.mjs';

const FILE = 'tests/test_calc.py';
const lines = (...l) => l.join('\n') + '\n';
const names = (list) => list.map((t) => [...(t.suites || []), ...t.titles].join('::'));
const both = (text) => {
  const a = names(proof.pythonTests(text, FILE));
  const b = names(record.declaredTests(text, FILE));
  assert.deepEqual(a, b, 'red-proof and proof-record read the same tests');
  return a;
};
// The tests proof-record's evidenceOf asks a proof for, when tests/test_live.py goes from `base` to `now` in one commit.
function newTestsOf(base, now) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-py-new-'));
  try {
    const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(root, 'tests'));
    fs.writeFileSync(path.join(root, 'tests', 'test_live.py'), base);
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('branch', 'base');
    fs.writeFileSync(path.join(root, 'tests', 'test_live.py'), now);
    git('commit', '-q', '-am', 'the change');
    return record.evidenceOf(root, { base: 'base', record: null }) || [];
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('[F7][D24] a comment with an odd triple quote opens no string: the tests after it are read', () => {
  const text = lines(
    'import pytest',
    '# the old reader thought """ here opened a docstring',
    'def test_after_comment():',
    '    assert 1 == 1',
    '',
    'def test_after_trailing_comment():  # a """ in a trailing comment',
    '    assert 2 == 2',
    '',
    'def test_last():',
    '    assert 3 == 3');
  assert.deepEqual(both(text), ['test_after_comment', 'test_after_trailing_comment', 'test_last']);
});

// 2026-12-16 (round 2): any triple quote makes the file "not sure", so the def test inside the docstring counts too.
test('[F7] a file with a triple quote anywhere is not sure: every def test counts, the one in a docstring too', () => {
  const text = lines(
    'X = \'"""\'',
    'def test_after_quoted():',
    '    pass',
    '',
    '"""Module notes.',
    'def test_in_docstring():',
    '"""',
    'def test_after_docstring():',
    '    """Its own docstring."""',
    '    pass');
  assert.deepEqual(both(text), ['test_after_quoted', 'test_in_docstring', 'test_after_docstring']);
});

test('[F7] triple quotes that cannot be paired for certain: every def test counts as a running test, skip marks too', () => {
  // A file that ends inside a string: the old reader hid every test after the open quote.
  const open = lines('"""never closed', 'def test_hidden_before():', '    pass');
  assert.deepEqual(both(open), ['test_hidden_before']);
  // A multi-line string opened after code (not at a statement start): its text is not certain, so every def test counts,
  // the one inside the string and the one under an unconditional skip included (more evidence asked, never less).
  const mid = lines(
    'import pytest, textwrap',
    'EXPECTED = textwrap.dedent("""',
    'def test_inside_string():',
    '""")',
    '',
    '@pytest.mark.skip(reason="later")',
    'def test_skipped():',
    '    pass',
    '',
    'class TestCalc:',
    '    def test_in_class(self):',
    '        pass');
  assert.deepEqual(both(mid), ['test_inside_string', 'test_skipped', 'TestCalc::test_in_class']);
  assert.equal(record.testSpans(mid, FILE).some((s) => s.skipped), false, 'nothing is read as skipped');
  assert.equal(record.skippedLines(mid, FILE).size, 0);
});

test('[DS1] only an unconditional skip marks a test skipped; skipif, skipIf, skipUnless and xfail count as running', () => {
  const text = lines(
    'import pytest, sys, unittest',
    '',
    '@pytest.mark.skip(reason="later")',
    'def test_skip():',
    '    pass',
    '',
    '@pytest.mark.skipif(sys.platform == "win32", reason="posix")',
    'def test_skipif():',
    '    pass',
    '',
    '@pytest.mark.xfail(reason="known")',
    'def test_xfail():',
    '    pass',
    '',
    'class CalcCase(unittest.TestCase):',
    '    @unittest.skip("later")',
    '    def test_unittest_skip(self):',
    '        pass',
    '',
    '    @unittest.skipIf(True, "x")',
    '    def test_unittest_skipif(self):',
    '        pass',
    '',
    '    @unittest.skipUnless(False, "x")',
    '    def test_unittest_skipunless(self):',
    '        pass',
    '',
    '    @unittest.expectedFailure',
    '    def test_expected_failure(self):',
    '        pass',
    '',
    '@pytest.mark.skipif(True, reason="whole class")',
    'class TestGuarded:',
    '    def test_guarded(self):',
    '        pass');
  // 2026-12-16 (round 3): only the plainest skip counts: `@pytest.mark.skip(reason=…)` runs as a test here too.
  assert.deepEqual(both(text), ['test_skip', 'test_skipif', 'test_xfail', 'CalcCase::test_unittest_skipif', 'CalcCase::test_unittest_skipunless',
    'CalcCase::test_expected_failure', 'TestGuarded::test_guarded']);
  const skipped = record.testSpans(text, FILE).filter((s) => s.skipped).map((s) => s.titles[0]);
  assert.deepEqual(skipped, ['test_unittest_skip']);
  // A new skipif test is a new test the evidence check asks for (check-test-asserts reads markNewTests + declaredTests).
  const fresh = proof.markNewTests(text, lines('import pytest, sys, unittest'), FILE).filter((t) => t.isNew).map((t) => t.titles[0]);
  assert.ok(fresh.includes('test_skipif') && fresh.includes('test_xfail') && !fresh.includes('test_unittest_skip'), fresh.join(', '));
});

// 2026-12-16 (Codex review PR 113, family 6, round 2): the reader is made simpler. A file is "sure" only when it holds no
// triple quote, no f-string, no line that ends in a backslash and no quote left open on its line. Only a sure file reads a
// skip mark, and only a decorator line that is exactly @pytest.mark.skip, @pytest.mark.skip(...) or @unittest.skip(...)
// with nothing after its closing bracket. A file that is not sure counts every `def test…` as a running test, and its
// base declarations are not taken off (every test of it is new and asks for a proof). Names are Unicode letters and digits.
test('[family 6 r2, proof-record:649] a decorator that only starts with an unconditional skip does not skip the test', () => {
  const text = lines(
    'import unittest',
    '@unittest.skip("later") if False else (lambda fn: fn)',
    'def test_live():',
    '    pass',
    '',
    '@unittest.skip("later")  # trailing words',
    'def test_commented():',
    '    pass',
    '',
    '@unittest.skip("later")',
    'def test_skipped():',
    '    pass');
  // A comment after a decorator makes the whole file not sure (round 3): nothing in it is skipped.
  assert.deepEqual(both(text), ['test_live', 'test_commented', 'test_skipped']);
  assert.deepEqual(both(lines('import unittest', '@unittest.skip("later") if False else (lambda fn: fn)', 'def test_live():', '    pass',
    '', '@unittest.skip("later")', 'def test_skipped():', '    pass')), ['test_live']);
});

// 2026-12-16 (Codex review PR 113, family 6, round 3): a comment after a decorator makes a file not sure; the only skips
// are a line that is exactly `@pytest.mark.skip` or `@unittest.skip("…")`; names hold letters, marks, digits and _.
test('[family 6 r3, proof-record:652] a commented skip at the base takes no test off: removing it asks for a proof', () => {
  const asked = newTestsOf(lines('import unittest', '@unittest.skip("later") # issue 123', 'def test_live():', '    pass'),
    lines('import unittest', 'def test_live():', '    assert 1 == 1'));
  assert.ok(asked.some((t) => t.titles.includes('test_live')), JSON.stringify(asked));
  // Round 3 (item 21): the base, read wide, still takes a test under any skip mark off, its class's mark too, so a
  // test that was skipped there and runs now asks for a proof.
  const inClass = newTestsOf(lines('import unittest', '@unittest.skipIf(OLD, "x") # later', 'class TestA(unittest.TestCase):', '    def test_on(self):', '        pass'),
    lines('import unittest', 'class TestA(unittest.TestCase):', '    def test_on(self):', '        assert 1'));
  assert.ok(inClass.some((t) => t.titles.includes('test_on')), JSON.stringify(inClass));
});

test('[family 6 r3, proof-record:652] only the plainest skip line skips', () => {
  const text = lines('import pytest, unittest', '@pytest.mark.skip(reason="later")', 'def test_a(): pass', '@unittest.skip(reason)', 'def test_b(): pass',
    '@pytest.mark.skip', 'def test_c(): pass', '@unittest.skip("later")', 'def test_d(): pass');
  assert.deepEqual(both(text), ['test_a', 'test_b']);
});

test('[family 6 r3, proof-record:653] a name with combining marks is read, in a file that is not sure too', () => {
  assert.deepEqual(both(lines('"""Module."""', 'def test_नमस्ते(): pass')), ['test_नमस्ते']);
  assert.deepEqual(both(lines('def test_नमस्ते(): pass')), ['test_नमस्ते']);
});

// 2026-12-16 (owner, 1.5.0 item 21, round 3: "read base and head with the same wide reader; only names missing from base
// are new"): a file that is not sure, at the base or now, is read wide on both sides (every `def test…`, at any indent,
// in the last class written at a line's start). So a name the base had, even only in a docstring's example, is not new:
// the owner's rule, which keeps "one new test proven alone" in a documented module (Codex fred red-proof.mjs:816).
test('[family 6 r3, proof-record:702 → item 21] a name the base had, read wide, is not new; only a missing name is', () => {
  const asked = newTestsOf(lines('class TestA:', '    def test_x(self):', '        pass'),
    lines('class TestB:', '    """Example:', 'class TestA:', '    """', '    def test_x(self):', '        assert 1 == 1', '    def test_y(self):', '        assert 1 == 1'));
  assert.deepEqual(asked.map((t) => t.titles[0]), ['test_y'], JSON.stringify(asked));
});

test('[item 21, Codex fred red-proof.mjs:816] one test added beside unchanged tests in a documented module is the only new one', () => {
  const base = lines('"""Calc tests."""', 'def test_old():', '    """Adds."""', '    assert 1 + 1 == 2', '', 'class TestCalc:', '    def test_kept(self):', '        assert True');
  const now = base + lines('', 'def test_new():', '    assert 2 * 2 == 4');
  const marked = proof.markNewTests(now, base, FILE).map((t) => [[...(t.suites || []), ...t.titles].join('::'), t.isNew]);
  assert.deepEqual(marked, [['test_old', false], ['TestCalc::test_kept', false], ['test_new', true]]);
  assert.deepEqual(newTestsOf(base, now).map((t) => t.titles[0]), ['test_new']);
  // A name that is in neither side's other tests stays new when the base was sure and now is not.
  const sureBase = lines('def test_old():', '    assert 1');
  assert.deepEqual(proof.markNewTests(lines('"""Doc."""') + sureBase + lines('def test_two():', '    assert 1'), sureBase, FILE).map((t) => [t.titles[0], t.isNew]),
    [['test_old', false], ['test_two', true]]);
});

test('[Codex fred proof-record.mjs:653] a name with combining marks or a connector reads as Python names it (NFKC)', () => {
  const decomposed = 'test_é';
  for (const head of ['', lines('"""Module."""')]) {
    assert.deepEqual(both(head + lines(`def ${decomposed}(): pass`)), [decomposed.normalize('NFKC')]);
    assert.deepEqual(both(head + lines('def test_a‿b(): pass')), ['test_a‿b']);
  }
});

test('[family 6 r2, proof-record:698] an f-string with triple quotes in its expression cannot hide a later test', () => {
  const text = lines('X = f"""{', '    42 # """', '}', '"""', 'def test_hidden(): pass', '# """');
  assert.deepEqual(both(text), ['test_hidden']);
  // Any f-string makes the file not sure, a one-line one too: nothing is read as skipped there.
  const fline = lines('import pytest', 'X = f"{1}"', '@pytest.mark.skip', 'def test_marked(): pass');
  assert.deepEqual(both(fline), ['test_marked']);
});

test('[family 6 r2, proof-record:723] a file that is not sure still reads Unicode test names', () => {
  const text = lines('X = """', 'a', '"""', 'Y = [', '    1,', ']', 'def test_é(): pass', 'class TestÜ:', '    def test_ñ2(self): pass');
  assert.deepEqual(both(text), ['test_é', 'TestÜ::test_ñ2']);
  const sure = lines('def test_é(): pass', 'class TestÜ:', '    def test_ñ2(self): pass');
  assert.deepEqual(both(sure), ['test_é', 'TestÜ::test_ñ2']);
});

// 2026-12-16 (owner, 1.5.0 item 21, round 3): read wide on both sides, the base's example `def test_live()` is a name the
// base had, so test_live is not new (the owner's rule); test_more, a name the base never had, is.
test('[family 6 r2, proof-record:680 → item 21] a base file that is not sure is read wide: only a name it lacked asks for a proof', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-py-r2-'));
  try {
    const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(root, 'tests'));
    const file = path.join(root, 'tests', 'test_live.py');
    fs.writeFileSync(file, lines('EXAMPLE = """', 'def test_live():', '    pass', '"""', 'def test_old():', '    pass'));
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('branch', 'base');
    // The change drops the example, adds a real test_live and a test_more: only test_more is a name the base lacked.
    fs.writeFileSync(file, lines('def test_old():', '    pass', '', 'def test_live():', '    assert 1 == 1', 'def test_more():', '    assert 2 == 2'));
    git('commit', '-q', '-am', 'the change');
    const asked = record.evidenceOf(root, { base: 'base', record: null }) || [];
    assert.deepEqual(asked.map((t) => [t.titles[0], t.line]), [['test_more', 6]], JSON.stringify(asked));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
