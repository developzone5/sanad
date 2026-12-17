import './safe-env.mjs';
// Round 4 (verified Codex findings on PR 113, red-proof.mjs and proof-record.mjs): one test per finding that a pure call
// can show. The remote one-run crash, the REMOTE-DOWN placement and the ordinary verdict's sync mismatch are proved by
// the real proof in red-proof-stuck-db.test.mjs and v15-fix-proof-placement.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as proof from '../scripts/red-proof.mjs';
import * as record from '../scripts/proof-record.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r4-red-proof-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const lines = (...l) => l.join('\n') + '\n';
const cs = (klass, method) => { const t = { file: 'App.Tests/NewTests.cs', line: 3, titles: [method] }; Object.defineProperty(t, 'klass', { value: klass }); return t; };

test('[r4 F2, red-proof:3789] a fully qualified dotnet --filter word drops no new test: no pick, every new test stays', () => {
  const save = cs('NewTests', 'Save'), other = cs('NewTests', 'Other');
  assert.equal(proof.nameFilterOf(['dotnet', 'test', '--filter', 'FullyQualifiedName~App.Tests.NewTests'], [save, other]), null);
  assert.equal(proof.nameFilterOf(['dotnet', 'test', '--filter', 'Category=Unit'], [save, other]), null, 'a word that names no test');
  // A word that names one test in full (namespace and all) still picks it, and only it.
  const pick = proof.nameFilterOf(['dotnet', 'test', '--filter', 'FullyQualifiedName~App.Tests.NewTests.Save'], [save, other]);
  assert.equal(pick(save), true);
  assert.equal(pick(other), false);
  // The short class word keeps its pick, as before.
  assert.equal(proof.nameFilterOf(['dotnet', 'test', '--filter', 'FullyQualifiedName~NewTests'], [save])(save), true);
});

test('[r4 F3, red-proof:1554] a swapped executable comes back with its mode (POSIX)', { skip: process.platform === 'win32' && 'file modes: POSIX only (CI)' }, () => {
  const file = path.join(root, 'run.sh');
  fs.writeFileSync(file, '#!/bin/sh\necho one\n');
  fs.chmodSync(file, 0o755);
  assert.equal(proof.swapIf(file, sha('#!/bin/sh\necho one\n'), '#!/bin/sh\necho two\n'), true);
  assert.equal(fs.statSync(file).mode & 0o777, 0o755);
  assert.equal(proof.swapIf(file, sha('#!/bin/sh\necho two\n'), '#!/bin/sh\necho one\n'), true);
  assert.equal(fs.statSync(file).mode & 0o777, 0o755);
});

test('[r4 F3, red-proof:1554] a link stays a link: the file it points to is swapped and put back', (t) => {
  const dir = fs.mkdtempSync(path.join(root, 'link-'));
  const real = path.join(dir, 'real.cjs'), link = path.join(dir, 'link.cjs');
  fs.writeFileSync(real, 'one\n');
  try { fs.symlinkSync('real.cjs', link); } catch (e) { if (e.code === 'EPERM') { t.skip('this PC cannot make links (Windows without developer mode): CI proves it'); return; } throw e; }
  assert.equal(proof.swapIf(link, sha('one\n'), 'two\n'), true);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true, 'the link is still a link');
  assert.equal(fs.readFileSync(real, 'utf8'), 'two\n');
  assert.equal(proof.swapIf(link, sha('two\n'), 'one\n'), true);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(real, 'utf8'), 'one\n');
});

test('[r4 F4, proof-record:714] in a module with a docstring an unchanged skipif test is not new; a skip taken away still is', () => {
  const FILE = 'tests/test_calc.py';
  const base = lines('"""Calc tests."""', 'import pytest', '', '@pytest.mark.skipif(True, reason="slow")', 'def test_slow():', '    assert 1', '', 'def test_old():', '    assert 1');
  const now = base + lines('', 'def test_new():', '    assert 2');
  assert.deepEqual(proof.markNewTests(now, base, FILE).filter((t) => t.isNew).map((t) => t.titles[0]), ['test_new']);
  assert.ok(record.pythonBaseTests(now, base, FILE).some((s) => s.titles[0] === 'test_slow'), 'the unchanged skipif base test is counted');
  // The skip taken away: the test runs now, so it asks for a proof (item 21's rule stays).
  const unskipped = base.replace('@pytest.mark.skipif(True, reason="slow")\n', '');
  assert.deepEqual(proof.markNewTests(unskipped, base, FILE).filter((t) => t.isNew).map((t) => t.titles[0]), ['test_slow']);
});

test('[r4 F6, red-proof:512] an assert reason under totals with no failed count ("1 error") is no sure red', () => {
  const error = ['FAILED tests/test_a.py::test_one - assert 1 == 2', '1 error in 0.10s'];
  assert.notEqual(proof.pytestFailures(error)[0]?.kind, 'assert', JSON.stringify(proof.pytestFailures(error)));
  const failed = ['FAILED tests/test_a.py::test_one - assert 1 == 2', '1 failed in 0.10s'];
  assert.equal(proof.pytestFailures(failed)[0]?.kind, 'assert');
});

test('[r4 F7, proof-record:345] a test the green did not pass stays off when an old-code run of the same run id adds its red', () => {
  const top = fs.mkdtempSync(path.join(root, 'facts-'));
  execFileSync('git', ['init', '-q'], { cwd: top, windowsHide: true });
  fs.writeFileSync(path.join(top, 'a.test.cjs'), 'x\n');
  const tree = 'a'.repeat(40);
  record.writeRunFacts(top, 'k', { tree, run: 'green-1', green: true, notGreen: [{ file: 'a.test.cjs', line: 3 }] });
  record.writeRunFacts(top, 'k', { tree, run: 'green-1', redOld: [{ file: 'a.test.cjs', line: 3, title: 'skipped on green' }, { file: 'a.test.cjs', line: 9, title: 'ran' }], old: 'b'.repeat(40) });
  const facts = record.readRecord(top).runs.k[tree];
  assert.deepEqual((facts.redOld['a.test.cjs'] || []).map((t) => t.line), [9], JSON.stringify(facts));
  assert.equal(facts.green, true);
});

// ---- Round 4, Codex check of the fixes above ----
test('[r4c 1637/1638] a dotnet filter picks only a clause that may run exactly one new test, named by its class', () => {
  const save = cs('NewTests', 'Save'), saveOther = cs('NewTests', 'SaveOther');
  const pick = (filter, tests) => proof.nameFilterOf(['dotnet', 'test', '--filter', filter], tests);
  // ~ is "contains": App.NewTests.Save runs SaveOther too, so no pick: both stay.
  assert.equal(pick('FullyQualifiedName~App.NewTests.Save', [save, saveOther]), null);
  for (const f of ['Category=Unit', 'FullyQualifiedName!=App.NewTests.Save', 'FullyQualifiedName~Tests', 'FullyQualifiedName~NewTests.Save&Category=Unit', 'DisplayName~Save'])
    assert.equal(pick(f, [save, saveOther]), null, f);
  // = is the whole name: it runs Save alone.
  const exact = pick('FullyQualifiedName=App.NewTests.Save', [save, saveOther]);
  assert.equal(exact(save), true);
  assert.equal(exact(saveOther), false);
  assert.equal(pick('FullyQualifiedName~NewTests.SaveOther', [save, saveOther])(saveOther), true);
});

test('[r4c 514/539] pytest FAILED lines beyond the failed count are read as no failing test at all', () => {
  const two = ['FAILED tests/test_a.py::test_new - assert 1 == 2', 'FAILED tests/test_a.py::test_old - assert 3 == 4', '1 failed, 1 passed in 0.10s'];
  assert.deepEqual(proof.pytestFailures(two), []);
  assert.deepEqual(proof.pytestFailures(['FAILED tests/test_x.py::test_new - assert 1 == 2', '1 error in 0.10s']), []);
  assert.equal(proof.pytestFailures(['FAILED tests/test_a.py::test_new - assert 1 == 2', '1 failed in 0.10s'])[0]?.kind, 'assert');
});

test('[r4c 1551] removing a link removes the link, never the file it points to', (t) => {
  const dir = fs.mkdtempSync(path.join(root, 'unlink-'));
  const real = path.join(dir, 'real.cjs'), link = path.join(dir, 'link.cjs');
  fs.writeFileSync(real, 'one\n');
  try { fs.symlinkSync('real.cjs', link); } catch (e) { if (e.code === 'EPERM') { t.skip('this PC cannot make links (Windows without developer mode): CI proves it'); return; } throw e; }
  assert.equal(proof.swapIf(link, sha('one\n'), null), true);
  assert.equal(fs.readFileSync(real, 'utf8'), 'one\n', 'the file the link pointed to is still there');
  assert.throws(() => fs.lstatSync(link), /ENOENT/);
});

test('[r4c 1570] a removed executable is put back with its mode (POSIX)', { skip: process.platform === 'win32' && 'file modes: POSIX only (CI)' }, () => {
  const file = path.join(root, 'tool.sh');
  fs.writeFileSync(file, '#!/bin/sh\n');
  fs.chmodSync(file, 0o755);
  assert.equal(proof.swapIf(file, sha('#!/bin/sh\n'), null), true);
  assert.equal(proof.swapIf(file, null, '#!/bin/sh\n', 0o755), true);
  assert.equal(fs.statSync(file).mode & 0o777, 0o755);
});

test('[r4c 700] a changed skip condition in a documented module asks for a proof', () => {
  const FILE = 'tests/test_calc.py';
  const base = lines('"""Calc tests."""', 'import pytest', '', '@pytest.mark.skipif(True, reason="off")', 'def test_slow():', '    assert 1');
  const now = base.replace('skipif(True', 'skipif(False');
  assert.deepEqual(proof.markNewTests(now, base, FILE).filter((t) => t.isNew).map((t) => t.titles[0]), ['test_slow']);
});

test('[r4c 2857] the green receipt the test machine sends keeps the lines that name passed tests', () => {
  const sent = proof.readGreenSkipLine(proof.greenSkipLine(proof.skipFactLines('tests/test_a.py::test_old PASSED\n1 passed in 0.10s\n')));
  assert.deepEqual([...(proof.passedTitles(sent.join('\n')) || [])], ['test_old']);
});

test('[r4 F8, red-proof:1856] a round tree id that holds " dirty" names no version: the round is mixed', () => {
  const head = 'c'.repeat(40);
  assert.equal(proof.roundMixed(new Set([head + ' dirty'])), true);
  assert.equal(proof.roundMixed(new Set([head])), false);
  assert.equal(proof.roundMixed(new Set([head, 'unknown'])), true);
});
