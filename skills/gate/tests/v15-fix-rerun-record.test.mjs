import './safe-env.mjs';
// 2026-12-16 (hand-over F32, round 3, item 39: "rerun only affected tests"): what a late change can affect comes from the
// load record of a passing Node test run (rerun-scope.mjs). Two places still did not use it:
//   1. evidence.mjs: a passing local Node test run (the round's own run of a side's tests) kept no record, so the next
//      fix round had none and every test and break ran again.
//   2. sanad.mjs fastRuns: the fix's fast check still guessed the readers from source (helper-tests.mjs testsReading),
//      which misses a test that reaches the changed file through a package.json imports alias (Codex f32c, helper-tests:68).
// Temp folders only (safe-env.mjs: a temp home, state and lock folder).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runCommand } from '../scripts/evidence.mjs';
import { loadsAt, readLoads, testScope } from '../scripts/rerun-scope.mjs';
import * as sanad from '../scripts/sanad.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-rerun-record-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
delete process.env.NODE_V8_COVERAGE;   // the runner's own coverage setting, if any, is not this test's
delete process.env.NODE_TEST_CONTEXT;  // the shop's `node --test` is a run of its own, not a child of this test run
let n = 0;

// A shop: price.cjs, label.cjs; price.test.cjs loads price directly, alias.test.cjs loads it through `#price`
// (package.json imports), label.test.cjs loads label. Committed, so the tree is HEAD's.
function shop() {
  const repo = path.join(root, `shop${++n}`);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  const files = {
    'package.json': '{ "name": "shop", "imports": { "#price": "./src/price.cjs" } }\n',
    'src/price.cjs': 'module.exports = { price: 1 };\n',
    'src/label.cjs': 'module.exports = { label: "a" };\n',
    'test/price.test.cjs': "const test = require('node:test');\nconst { price } = require('../src/price.cjs');\ntest('price holds', () => { if (price !== 1) throw new Error('off'); });\n",
    'test/alias.test.cjs': "const test = require('node:test');\nconst { price } = require('#price');\ntest('alias holds', () => { if (price !== 1) throw new Error('off'); });\n",
    'test/label.test.cjs': "const test = require('node:test');\nconst { label } = require('../src/label.cjs');\ntest('label holds', () => { if (label !== 'a') throw new Error('off'); });\n",
  };
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); }
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  git('add', '-A'); git('commit', '-qm', 'shop');
  return { repo, git };
}
const TESTS = ['test/price.test.cjs', 'test/alias.test.cjs', 'test/label.test.cjs'];
const outputRoot = () => fs.mkdtempSync(path.join(root, 'out-'));

test('[39] a passing local Node test run through the evidence helper keeps the load record of its tree; a failing one keeps none', async () => {
  const { repo, git } = shop();
  const notes = [];
  const r = await runCommand({ executable: process.execPath, args: ['--test', ...TESTS], cwd: repo, outputRoot: outputRoot(), note: (l) => notes.push(l) });
  assert.equal(r.status, 'passed', JSON.stringify(r));
  const record = loadsAt(repo, 'HEAD');
  assert.ok(record, 'the record of HEAD is kept: ' + notes.join('\n'));
  assert.deepEqual(Object.keys(record.tests).sort(), [...TESTS].sort());
  assert.ok(record.tests['test/alias.test.cjs'].includes('src/price.cjs'), 'the alias test loaded price.cjs: ' + JSON.stringify(record));
  assert.ok(notes.some((l) => /^LOAD RECORD: saved for tree /.test(l)), notes.join('\n'));
  // A failing run on another tree keeps nothing for it.
  fs.writeFileSync(path.join(repo, 'src/label.cjs'), 'module.exports = { label: "b" };\n');
  git('commit', '-qam', 'break label');
  const failed = await runCommand({ executable: process.execPath, args: ['--test', ...TESTS], cwd: repo, outputRoot: outputRoot(), note: () => {} });
  assert.equal(failed.status, 'failed');
  assert.equal(loadsAt(repo, 'HEAD'), null, 'no record for a failing run');
});

test('[39] the fix\'s fast check takes its tests from the load record: the alias reader of the changed file runs too', async () => {
  const { repo, git } = shop();
  const notesDir = path.join(root, `notes${n}`);
  fs.mkdirSync(notesDir);
  const command = `node --test ${TESTS.join(' ')}`;
  const facts = () => ({ notesDir, top: repo, base: 'HEAD', config: {}, task: { sides: [{ name: 'shop', test: command, cwd: '' }] },
    suite: { focusSides: [{ test: command, cwd: repo }] }, lastPin: { commit: pin }, pinAtHead: false });
  const argsOf = (line) => { const m = /--spec '?([^']+?)'?$/.exec(line); return JSON.parse(fs.readFileSync(m[1], 'utf8')).args; };
  const pin = git('rev-parse', 'HEAD');
  // The review's own passing run keeps the record of the reviewed tree.
  const r = await runCommand({ executable: process.execPath, args: ['--test', ...TESTS], cwd: repo, outputRoot: outputRoot(), note: () => {} });
  assert.equal(r.status, 'passed');
  fs.writeFileSync(path.join(repo, 'src/price.cjs'), 'module.exports = { price: 1 }; // rounded\n');
  git('commit', '-qam', 'fix price');
  const f = sanad.fillSpecs(facts());
  const fast = (f.suite.fastRuns || []).flatMap(argsOf).filter((w) => /\.test\.cjs$/.test(w)).sort();
  assert.deepEqual(fast, ['test/alias.test.cjs', 'test/price.test.cjs'], 'the tests that loaded price.cjs, the alias one too; label is skipped');
  // Codex f32c (rerun-scope.mjs:163): the report names the very tests the fast check runs, and skips the same.
  const rep = report(repo, pin);
  assert.match(rep, /^RERUN: tests test\/alias\.test\.cjs, test\/price\.test\.cjs \(/m, rep);
  assert.match(rep, /^SKIPPED: tests test\/label\.test\.cjs — its recorded loads hold no changed file$/m, rep);
});
const report = (repo, since) => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/rerun-scope.mjs', import.meta.url)), '--repo', repo, '--since', since], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
};

// Codex f32c (rerun-scope.mjs:72, helper-tests.mjs:70-191): the old source reading lost tests that reach the change through
// a caller, a comment inside an import, a path in a variable, or a renamed test function; and its extension guess took
// price.mjs for price.cjs. The load record holds what each test file really loaded, so each of them runs, and a test that
// only loaded the other price.mjs is skipped.
test('[39, f32c] every way a test loads the changed file is in the record; the file of the same name is not', async () => {
  const { repo, git } = shop();
  const more = {
    'src/cart.cjs': "const { price } = require('./price.cjs');\nmodule.exports = { total: () => price * 2 };\n",
    'src/price.mjs': 'export const price = 9;\n',
    'test/cart.test.cjs': "const test = require('node:test');\nconst { total } = require('../src/cart.cjs');\ntest('cart holds', () => { if (total() !== 2) throw new Error('off'); });\n",
    'test/comment.test.cjs': "const test = require('node:test');\nconst { price } = require /* price */ ('../src/price.cjs');\ntest('comment holds', () => { if (price !== 1) throw new Error('off'); });\n",
    'test/variable.test.mjs': "import { test as check } from 'node:test';\nconst where = '../src/' + 'price.cjs';\ncheck('variable holds', async () => { const m = await import(where); if (m.default.price !== 1) throw new Error('off'); });\n",
    'test/other.test.mjs': "import test from 'node:test';\nimport { price } from '../src/price.mjs';\ntest('other holds', () => { if (price !== 9) throw new Error('off'); });\n",
  };
  for (const [f, text] of Object.entries(more)) fs.writeFileSync(path.join(repo, f), text);
  git('add', '-A'); git('commit', '-qm', 'more readers');
  const all = [...TESTS, 'test/cart.test.cjs', 'test/comment.test.cjs', 'test/variable.test.mjs', 'test/other.test.mjs'];
  const notesDir = path.join(root, `notes${n}`);
  fs.mkdirSync(notesDir);
  const command = `node --test ${all.join(' ')}`;
  const pin = git('rev-parse', 'HEAD');
  const r = await runCommand({ executable: process.execPath, args: ['--test', ...all], cwd: repo, outputRoot: outputRoot(), note: () => {} });
  assert.equal(r.status, 'passed', JSON.stringify(r));
  fs.writeFileSync(path.join(repo, 'src/price.cjs'), 'module.exports = { price: 1 }; // rounded\n');
  git('commit', '-qam', 'fix price');
  const argsOf = (line) => { const m = /--spec '?([^']+?)'?$/.exec(line); return JSON.parse(fs.readFileSync(m[1], 'utf8')).args; };
  const f = sanad.fillSpecs({ notesDir, top: repo, base: 'HEAD', config: {}, task: { sides: [{ name: 'shop', test: command, cwd: '' }] },
    suite: { focusSides: [{ test: command, cwd: repo }] }, lastPin: { commit: pin }, pinAtHead: false });
  const fast = (f.suite.fastRuns || []).flatMap(argsOf).filter((w) => /\.test\.[cm]js$/.test(w)).sort();
  assert.deepEqual(fast, ['test/alias.test.cjs', 'test/cart.test.cjs', 'test/comment.test.cjs', 'test/price.test.cjs', 'test/variable.test.mjs'],
    'the caller, the comment, the variable and the renamed test run; label and the other price.mjs are skipped');
  assert.ok(!(f.suite.fastRuns || []).flatMap(argsOf).some((w) => /test-name-pattern/.test(w)), 'whole files run: no test is picked by its name');
});

test('[39] no load record for the reviewed tree: the fast check is not narrowed (the whole command runs)', () => {
  const { repo, git } = shop();
  const notesDir = path.join(root, `notes${n}`);
  fs.mkdirSync(notesDir);
  const pin = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'src/price.cjs'), 'module.exports = { price: 1 }; // rounded\n');
  git('commit', '-qam', 'fix price');
  const command = `node --test ${TESTS.join(' ')}`;
  const f = sanad.fillSpecs({ notesDir, top: repo, base: 'HEAD', config: {}, task: { sides: [{ name: 'shop', test: command, cwd: '' }] },
    suite: { focusSides: [{ test: command, cwd: repo }] }, lastPin: { commit: pin }, pinAtHead: false });
  assert.deepEqual(f.suite.fastRuns, [], 'not sure: no narrowed fast check');
  // The report says the same: every test file runs, none is skipped.
  const rep = report(repo, pin);
  assert.match(rep, /^RERUN: tests [^\n]*\(every test file runs: no load record/m, rep);
  assert.doesNotMatch(rep, /^SKIPPED: tests/m, rep);
});

// 2026-12-16 (PR 113, item 39 rule: a test is left out only when the record proves it does not load the change): a runner
// that runs several test files in one process (the walk's old runner) gives V8 one list for all of them. The record
// cannot tell them apart, so each file's set holds every file that process loaded, and a change to one reruns them all.
test('[39] test files run in one process: the record cannot tell them apart, so a change to one reruns every one', () => {
  const top = path.join(root, `one-process${++n}`), cov = path.join(root, `cov${n}`);
  fs.mkdirSync(top);
  fs.mkdirSync(cov);
  const url = (f) => pathToFileURL(path.join(top, f)).href;
  const write = (name, files) => fs.writeFileSync(path.join(cov, name), JSON.stringify({ result: files.map((f) => ({ url: url(f), functions: [] })) }));
  write('coverage-1.json', ['src/due.test.mjs', 'src/due.mjs', 'src/name.test.mjs', 'src/name.mjs']);
  write('coverage-2.json', ['src/list.test.mjs', 'src/list.mjs']);
  const record = readLoads(top, cov);
  assert.deepEqual(record.tests['src/name.test.mjs'].sort(), ['src/due.mjs', 'src/due.test.mjs', 'src/name.mjs', 'src/name.test.mjs']);
  const tests = ['src/due.test.mjs', 'src/list.test.mjs', 'src/name.test.mjs'];
  const picked = testScope(tests, ['src/due.mjs'], record).node.filter((a) => a.rerun).map((a) => a.item.file);
  assert.deepEqual(picked, ['src/due.test.mjs', 'src/name.test.mjs'], 'the file run in its own process is left out; the two run together both run');
});
