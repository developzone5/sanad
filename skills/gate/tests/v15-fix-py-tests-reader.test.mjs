import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 6: D24, DS1, F7): how a Python test file's tests are read. A triple quote opens a
// string only at the start of a code statement, never on or after a `#`; a file whose triple quotes cannot be paired for
// certain counts every `def test…` in it as a running test. Only an unconditional @pytest.mark.skip / @unittest.skip marks
// a test skipped: skipif, skipIf, skipUnless and xfail count as running, so a new test under them is asked for evidence.
// red-proof.mjs (pythonTests) and proof-record.mjs (declaredTests, testSpans, skippedLines) read with one function.
import test from 'node:test';
import assert from 'node:assert/strict';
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

test('[F7] a triple quote inside a one-line string opens nothing; a statement-start docstring still hides its text', () => {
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
  assert.deepEqual(both(text), ['test_after_quoted', 'test_after_docstring']);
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
  assert.deepEqual(both(text), ['test_skipif', 'test_xfail', 'CalcCase::test_unittest_skipif', 'CalcCase::test_unittest_skipunless',
    'CalcCase::test_expected_failure', 'TestGuarded::test_guarded']);
  const skipped = record.testSpans(text, FILE).filter((s) => s.skipped).map((s) => s.titles[0]);
  assert.deepEqual(skipped, ['test_skip', 'test_unittest_skip']);
  // A new skipif test is a new test the evidence check asks for (check-test-asserts reads markNewTests + declaredTests).
  const fresh = proof.markNewTests(text, lines('import pytest, sys, unittest'), FILE).filter((t) => t.isNew).map((t) => t.titles[0]);
  assert.ok(fresh.includes('test_skipif') && fresh.includes('test_xfail') && !fresh.includes('test_skip'), fresh.join(', '));
});
