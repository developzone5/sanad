// 2026-12-11 (owner, PR 1, node:test proofs): "Every change gets tests. Prove each new test with the red-proof tool: it fails on the old
// code and passes on the new." Sanad's own tests are node:test files, and red-proof could not prove them: with node's TAP
// report (the default) the YAML line `  error: |-` read as a compiler error (SETUP), and with --test-reporter=spec no failing
// test was named (NOT RED). Here a failing node:test test is named by its title, its reason is read, a test file that fails
// to load stays a setup failure, and the vitest and dotnet names are read as before.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// The tool as a whole module: compilerErrors is exported only since this change, and a named import of it would stop this
// file from loading on the old code (a setup failure, not a red test).
import * as tool from '../scripts/red-proof.mjs';
import { declaredTests, suitesOf } from '../scripts/proof-record.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-red-proof-node-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
// The runs below start `node --test` themselves: without NODE_TEST_CONTEXT, so they print node's own report, not this
// runner's child protocol.
const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
delete env.NODE_TEST_CONTEXT;
const SPEC = '--test-reporter=spec';
const { failureReasons, fileLoadFailure, redOldMatches, survivors } = tool;
function compilerErrors(output) {
  assert.equal(typeof tool.compilerErrors, 'function', 'red-proof.mjs exports compilerErrors');
  return tool.compilerErrors(output);
}

const HEAD = "const { test, describe } = require('node:test');\nconst assert = require('node:assert/strict');\nconst { add } = require('./calc.cjs');\n";
const OLDER = "test('keeps zero', () => { assert.equal(add(0, 0), 0); });\n";
const NEW_RED = "describe('sums', () => {\n  test('adds two numbers', () => { assert.equal(add(2, 3), 5); });\n});\n";
const NEW_GREEN_ON_OLD = "test('keeps one', () => { assert.equal(add(1, 0), 1); });\n";

let n = 0;
// A repository on a task branch. main: calc.cjs subtracts (the bug) and calc.test.cjs holds one older test. The task fixes
// calc.cjs and adds `added` to the test file (committed, or left untracked in a new test file). `legacy`: the old calc.cjs
// also requires legacy.cjs, which the fix deletes, so on the old code (with only calc.cjs put back) the test file fails to
// load. `helper`: the fix adds helper.cjs and a new test file that imports it.
function fixture({ added = NEW_RED, commit = true, legacy = false, helper = false } = {}) {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  const write = (f, text) => fs.writeFileSync(path.join(repo, f), text);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  write('calc.cjs', (legacy ? "require('./legacy.cjs');\n" : '') + 'exports.add = (a, b) => a - b;\n');
  if (legacy) write('legacy.cjs', 'module.exports = {};\n');
  write('calc.test.cjs', HEAD + OLDER);
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  write('calc.cjs', 'exports.add = (a, b) => a + b;\n');
  if (legacy) git('rm', '-q', 'legacy.cjs');
  if (helper) {
    write('helper.cjs', 'exports.twice = (x) => x * 2;\n');
    write('helper.test.cjs', "const { test } = require('node:test');\nconst assert = require('node:assert/strict');\nconst { twice } = require('./helper.cjs');\ntest('doubles a number', () => { assert.equal(twice(2), 4); });\n");
  }
  if (commit) write('calc.test.cjs', HEAD + OLDER + added);
  else write('new.test.cjs', HEAD + added);
  git('add', ...(commit ? ['calc.cjs', 'calc.test.cjs'] : ['calc.cjs']), ...(helper ? ['helper.cjs', 'helper.test.cjs'] : []));
  git('commit', '-qm', 'fix');
  return repo;
}
function proof(repo, { files = 'calc.cjs', tests = ['calc.test.cjs'], reporter = [], base = ['--base', 'main'], extra = [] } = {}) {
  return spawnSync(process.execPath, [script, '--repo', repo, '--local', ...base, '--old', 'main', '--files', files, '--then-green', '--strict-tests', ...extra,
    '--', process.execPath, '--test', ...reporter, ...tests], { encoding: 'utf8', windowsHide: true, timeout: 180000, env });
}
const out = (r) => r.stdout + r.stderr;
// node --test's own report of a test file in `dir`, as the proof reads it.
function nodeReport(dir, file, text, reporter = []) {
  fs.writeFileSync(path.join(dir, file), text);
  const r = spawnSync(process.execPath, ['--test', ...reporter, file], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 60000, env });
  return r.stdout + r.stderr;
}

test('[N1] a new node:test test red on the old code and green on the fix is PROVED, with the TAP report (the default)', () => {
  const repo = fixture();
  const r = proof(repo);
  assert.equal(r.status, 0, out(r));
  assert.doesNotMatch(r.stdout, /SETUP/);
  // Node 22 names the test file by its path (a folder may hold a space), Node 25 and later by its name alone: both are
  // the same test.
  assert.match(r.stdout, /✓ assert {2}(?:.*[\\/])?calc\.test\.cjs > sums > adds two numbers — AssertionError \[ERR_ASSERTION\]/);
  assert.match(r.stdout, /RED-PROOF: RED ✓ — the tests fail on main for calc\.cjs \(exit 1; 1 of 1 failing test\(s\) by an assertion\)/);
  assert.match(r.stdout, /TEST ✓ adds two numbers: old code RED/);
  assert.match(r.stdout, /^RED-PROOF: PROVED ✓ — one run/m);
});

test('[N2] the same proof with the spec report (--test-reporter=spec) is PROVED too', () => {
  const repo = fixture();
  const r = proof(repo, { reporter: [SPEC] });
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /✓ assert {2}calc\.test\.cjs > sums > adds two numbers — AssertionError \[ERR_ASSERTION\]/);
  assert.match(r.stdout, /TEST ✓ adds two numbers: old code RED/);
  assert.match(r.stdout, /^RED-PROOF: PROVED ✓ — one run/m);
});

test('[N3] a new node:test test that already passes on the old code is NOT RED, in both reports', () => {
  const repo = fixture({ added: NEW_GREEN_ON_OLD });
  for (const reporter of [[], [SPEC]]) {
    const r = proof(repo, { reporter });
    assert.equal(r.status, 1, out(r));
    assert.match(r.stdout, /RED-PROOF: NOT RED ✗ — the tests pass on main, so they do not prove the fix/);
    assert.match(r.stdout, /TEST NOT PROVEN ✗ keeps one: it did not fail on the old code, so it cannot fail/);
    assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED/);
  }
  // Beside a new test that is red there, it is named NOT PROVEN by its own title: the other test's failure proves only that one.
  const both = fixture({ added: NEW_GREEN_ON_OLD + NEW_RED });
  for (const reporter of [[], [SPEC]]) {
    const r = proof(both, { reporter });
    assert.equal(r.status, 1, out(r));
    assert.match(r.stdout, /RED-PROOF: RED ✓ — the tests fail on main/);
    assert.match(r.stdout, /TEST ✓ adds two numbers: old code RED/);
    assert.match(r.stdout, /TEST NOT PROVEN ✗ keeps one: it did not fail on the old code, so it cannot fail/);
    assert.match(r.stdout, /RED-PROOF: NOT PROVED ✗/);
  }
});

test('[N4] a test file that fails to load on the old code (a missing module) is SETUP, never a red proof, in both reports', () => {
  const repo = fixture({ legacy: true });
  for (const reporter of [[], [SPEC]]) {
    const r = proof(repo, { reporter });
    assert.equal(r.status, 3, out(r));
    assert.match(r.stdout, /✗ setup +calc\.test\.cjs \[ calc\.test\.cjs \] — Error: Cannot find module '\.\/legacy\.cjs'/);
    assert.match(r.stdout, /RED-PROOF: SETUP ✗ — 1 failed for a setup reason/);
    assert.doesNotMatch(r.stdout, /RED ✓|PROVED/);
  }
});

test('[N5] a new test file left untracked (not committed yet) counts as new', () => {
  const repo = fixture({ commit: false });
  const r = proof(repo, { tests: ['new.test.cjs'] });
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /TEST ✓ adds two numbers: old code RED/);
  assert.match(r.stdout, /^RED-PROOF: PROVED ✓ — one run/m);
});

test('[N6] with no merge base (the base is not in this clone) the proof says so, not that the files hold no new test', () => {
  const repo = fixture();
  const r = proof(repo, { base: ['--base', 'origin/no-such-branch'] });
  assert.equal(r.status, 1, out(r));
  assert.match(r.stdout, /TEST NOT PROVEN ✗ no merge base of origin\/no-such-branch and HEAD here, so no test file reads as changed and no test as new: pass --base/);
  assert.doesNotMatch(r.stdout, /hold no new test/);
});

test('[N7] a break under the TAP report is caught by the new test it names (the full path node prints is that test file)', () => {
  const repo = fixture();
  const breaks = path.join(root, `breaks-${n}.json`);
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'adds', file: 'calc.cjs', find: 'a + b', put: 'a * b', mustFail: ['adds two numbers'] }]));
  const r = proof(repo, { extra: ['--breaks', breaks] });
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/);
  assert.doesNotMatch(r.stdout, /not seen failing|NOT PROVED/);
});

// 2026-12-16 (Codex review PR 113 round 2, family 7: F5): the test whose file imports a file the change added never ran on
// the old tree: it is named, never a sure red, so the proof is not proved on it; the test of a file that loaded stays red.
test('[N8] a node:test file that imports a file the change added: its test is not a sure red; the other file\'s test is', () => {
  const repo = fixture({ helper: true });
  const r = proof(repo, { files: 'calc.cjs,helper.cjs', tests: ['calc.test.cjs', 'helper.test.cjs'] });
  assert.equal(r.status, 1, out(r));
  assert.match(r.stdout, /TEST ✓ adds two numbers: old code RED/);
  assert.doesNotMatch(r.stdout, /TEST ✓ doubles a number: old code RED/);
  assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED ✓/);
});

test('[N9] node\'s reports are read: suites, escaped titles, kinds; a failing suite or parent test is no test', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const dir = fs.mkdtempSync(path.join(root, 'kinds-'));
  const text = [
    "import test, { describe, it, before } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('keeps the total', () => { assert.equal(1, 2, 'the total is kept'); });",
    "test('throws plain', () => { throw new Error('boom'); });",
    "test('reads a field', () => { const row = undefined; return row.id; });",
    "test('waits', { timeout: 20 }, async () => { await new Promise((r) => setTimeout(r, 400)); });",
    "describe('outer', () => { describe('inner', () => { it('deep fails', () => { assert.deepEqual({ a: 1 }, { a: 2 }); }); }); });",
    "describe('hooked', () => { before(() => { throw new Error('hook broke'); }); it('under hook', () => {}); });",
    "test('parent', async (t) => { await t.test('child fails', () => { assert.equal(1, 3); }); });",
    "test('a # in the title', () => { assert.equal('a', 'b'); });",
    "test('passes', () => {});", ''].join('\n');
  const want = {
    'keeps the total': 'assert', 'throws plain': 'other', 'reads a field': 'setup', waits: 'setup', 'outer > inner > deep fails': 'assert',
    'hooked > under hook': 'setup', 'parent > child fails': 'assert', 'a # in the title': 'assert' };
  for (const reporter of [[], [SPEC]]) {
    const report = nodeReport(dir, 'kinds.test.mjs', text, reporter);
    const why = failureReasons(report);
    const got = Object.fromEntries(why.filter((w) => !/^hooked$|kinds\.test\.mjs > hooked$/.test(w.name)).map((w) => [w.name.replace(/^.*kinds\.test\.mjs > /, ''), w.kind]));
    assert.deepEqual(got, want, JSON.stringify(why, null, 1));
    for (const w of why) {
      assert.equal(w.runner, 'node');
      assert.match(w.name, /kinds\.test\.mjs > /, 'each failing test is named with its file');
      assert.doesNotMatch(w.name, / > (?:outer|inner|parent)$/, 'a suite or parent test is no failing test');
    }
    assert.match(why.find((w) => w.name.endsWith('keeps the total')).why, /^AssertionError \[ERR_ASSERTION\]: the total is kept/);
    // A suite stopped by its hook is a setup failure (TAP names it; spec lists only its cancelled test): never red.
    assert.ok(why.filter((w) => /hooked$/.test(w.name)).every((w) => w.kind === 'setup'));
    assert.deepEqual(compilerErrors(report), [], 'no YAML line of the report is a compiler error');
  }
});

test('[N10] a whole test file that fails to load is a file failure (setup), named "<file> [ <file> ]", in both reports', () => {
  const dir = fs.mkdtempSync(path.join(root, 'load-'));
  for (const reporter of [[], [SPEC]]) {
    for (const [file, text, reason] of [
      ['load.test.cjs', "require('node:test');\nrequire('./missing.cjs');\n", /Cannot find module '\.\/missing\.cjs'/],
      ['esm.test.mjs', "import test from 'node:test';\nimport { x } from './nope.mjs';\ntest('x', () => x);\n", /Cannot find module .*nope\.mjs/],
      ['syn.test.cjs', "require('node:test')('bad', () => { ;;\n", /SyntaxError/]]) {
      const why = failureReasons(nodeReport(dir, file, text, reporter));
      assert.equal(why.length, 1, JSON.stringify(why));
      assert.equal(why[0].name, `${file} [ ${file} ]`);
      assert.equal(why[0].kind, 'setup');
      assert.match(why[0].why, reason);
      assert.equal(fileLoadFailure(why[0]), true);
    }
  }
  // A long temp folder (as on Windows and macOS runners): the missing module's whole path is kept, its name included.
  const deep = path.join(dir, 'x'.repeat(90), 'y'.repeat(90));
  fs.mkdirSync(deep, { recursive: true });
  for (const reporter of [[], [SPEC]]) {
    const why = failureReasons(nodeReport(deep, 'esm.test.mjs', "import test from 'node:test';\nimport { x } from './nope.mjs';\ntest('x', () => x);\n", reporter));
    assert.equal(why.length, 1, JSON.stringify(why));
    assert.match(why[0].why, /Cannot find module .*nope\.mjs'/);
  }
});

test('[N13] a node:test failure whose details quote vitest or dotnet lines names only the node test', () => {
  const dir = fs.mkdtempSync(path.join(root, 'quoted-'));
  const text = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n" +
    "test('reads the report', () => { assert.fail(' FAIL  src/a.test.ts > form > saves\\nTypeError: boom\\n  Failed Api.Tests.T.Saves [1 ms]\\n  Error Message:\\n   Unable to connect'); });\n";
  for (const reporter of [[], [SPEC]]) {
    const why = failureReasons(nodeReport(dir, 'quoted.test.mjs', text, reporter));
    assert.deepEqual(why.map((w) => [w.name.replace(/^.*quoted\.test\.mjs > /, ''), w.kind, w.runner]), [['reads the report', 'assert', 'node']], JSON.stringify(why));
  }
});

test('[N11] the names match the declared node:test tests: by suite, and by file (a full TAP path is that file)', () => {
  const text = HEAD + OLDER + NEW_RED;
  const d = declaredTests(text, 'src/calc.test.cjs').find((t) => t.titles[0] === 'adds two numbers');
  assert.equal(suitesOf(text, 'src/calc.test.cjs', d.line).join(), 'sums', 'node:test describe() is a suite');
  const fresh = [{ file: 'src/calc.test.cjs', line: d.line, titles: d.titles, suites: ['sums'] }];
  assert.deepEqual(redOldMatches(fresh, ['/tmp/x y/src/calc.test.cjs > sums > adds two numbers']), fresh);
  assert.deepEqual(redOldMatches(fresh, ['src/other.test.cjs > sums > adds two numbers']), [], 'another file\'s test');
  const failing = [{ name: 'C:/Users/a b/copy/src/calc.test.cjs > sums > adds two numbers', kind: 'assert', why: 'x', runner: 'node' }];
  assert.deepEqual(survivors(['adds two numbers'], failing, [], [{ file: 'src/calc.test.cjs', line: 5, titles: ['adds two numbers'] }]), []);
  const elsewhere = [{ name: '/copy/src/other.test.cjs > sums > adds two numbers', kind: 'assert', why: 'x', runner: 'node' }];
  assert.equal(survivors(['adds two numbers'], elsewhere, [], [{ file: 'src/calc.test.cjs', line: 5, titles: ['adds two numbers'] }]).length, 1);
});

test('[N12] vitest, dotnet and plain output read exactly as before; a compiler error line is still one', () => {
  const vitest = ' FAIL  src/a.test.ts > form > saves nothing\nAssertionError: expected 1 to be 0\n FAIL  src/b.test.ts [ src/b.test.ts ]\nError: Failed to resolve import "./x" from "src/b.test.ts". Does the file exist?\n';
  assert.deepEqual(failureReasons(vitest), [
    { name: 'src/a.test.ts > form > saves nothing', kind: 'assert', why: 'AssertionError: expected 1 to be 0', runner: 'vitest' },
    { name: 'src/b.test.ts [ src/b.test.ts ]', kind: 'setup', why: 'Error: Failed to resolve import "./x" from "src/b.test.ts". Does the file exist?', runner: 'vitest' }]);
  const dotnet = '  Failed Api.Tests.T.Saves [1 ms]\n  Error Message:\n   Assert.True() Failure\n';
  assert.deepEqual(failureReasons(dotnet), [{ name: 'Api.Tests.T.Saves', kind: 'assert', why: 'Assert.True() Failure', runner: 'dotnet' }]);
  // Another runner's TAP (no node "# Subtest:" lines) and plain text name nothing, as before.
  assert.deepEqual(failureReasons('TAP version 13\nnot ok 1 - adds\n  ---\n  error: x\n  ...\n1..1\n'), []);
  assert.deepEqual(failureReasons('Error: boom\nexit 1\n'), []);
  assert.deepEqual(compilerErrors('src/a.cs(3,5): error CS0103: The name \'X\' does not exist\nerror: linker failed\n'),
    ["src/a.cs(3,5): error CS0103: The name 'X' does not exist", 'error: linker failed']);
  // Outside a TAP report, an indented `error:` line is still read as one (only TAP's YAML blocks are left out).
  assert.deepEqual(compilerErrors('  ---\n  error: x\n'), ['  error: x']);
  // In a TAP report, the YAML `error:` lines are left out and a compiler's own line is still read.
  const tap = "TAP version 13\n# Subtest: adds\nnot ok 1 - adds\n  ---\n  error: |-\n    1 !== 2\n  code: 'ERR_ASSERTION'\n  ...\n# Subtest: f.test.cjs\nnot ok 2 - f.test.cjs\n  ---\n  exitCode: 1\n  error: 'test failed'\n  ...\nsrc/a.ts(1,1): error TS2304: Cannot find name 'X'.\n1..2\n";
  assert.deepEqual(compilerErrors(tap), ["src/a.ts(1,1): error TS2304: Cannot find name 'X'."]);
});
