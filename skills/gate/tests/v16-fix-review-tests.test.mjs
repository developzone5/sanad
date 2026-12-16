import './safe-env.mjs';
// 2026-12-16 (Codex review PR 114, family 44: tests narrowed when unsure, Q12-Q19). A small or medium review runs fewer
// tests only when it is sure: the changed list comes from the level's own git read, every changed code file is a
// JavaScript, TypeScript or Python file that at least one test file names as a word (git grep over every file at NEW),
// and that search worked. The tests that run: the changed test files and every test file that names a changed file.
// Anything else runs the whole suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo, codeText, cleanRoots, gitEnv } from './v16-fixture.mjs';
import { selectTests, planReview } from '../scripts/review-level.mjs';

test.after(cleanRoots);

/** A search of the test files at NEW: { word: [test files that name it] }; a word listed as 'fail' makes git fail. */
const finder = (map) => (word) => {
  if (map[word] === 'fail') throw new Error('git grep failed');
  return map[word] || [];
};

test('family 44 (Q12): changed files that are not known run the whole suite, never nothing', () => {
  const sel = selectTests({ find: finder({}), level: 'small' });
  assert.equal(sel.mode, 'all', JSON.stringify(sel));
});

test('family 44 (owner: "every change has a test"): a changed file that no test the PR changes names runs the whole suite', () => {
  // src/cart.test.ts names cart.ts, but the PR does not change it: not sure the change is tested.
  const all = ['src/cart.ts', 'src/cart.test.ts'];
  const sel = selectTests({ changed: ['src/cart.ts'], all, read: () => "import { add } from './cart';\n", find: finder({ cart: ['src/cart.test.ts'] }), level: 'small' });
  assert.equal(sel.mode, 'all', JSON.stringify(sel));
  assert.match(sel.why[0], /no test file the PR changes names src\/cart\.ts/);
});

test('family 44 (Q13): a locale module is code: the tests that name it run', () => {
  const sel = selectTests({ changed: ['src/locales/en.ts', 'tests/app.test.ts'], find: finder({ en: ['tests/app.test.ts'], app: ['tests/app.test.ts'] }), level: 'small' });
  assert.deepEqual([sel.mode, sel.files], ['some', ['tests/app.test.ts']]);
});

test('family 44 (Q14): small runs the direct importers too, not only the test named after the file', () => {
  const all = ['src/cart.ts', 'src/cart.test.ts', 'tests/checkout.test.ts'];
  const read = (f) => (f === 'tests/checkout.test.ts' ? "import { add } from '../src/cart.js';\n" : "import { add } from './cart';\n");
  const sel = selectTests({ changed: ['src/cart.ts', 'src/cart.test.ts'], all, read, find: finder({ cart: ['src/cart.test.ts', 'tests/checkout.test.ts'] }), level: 'small' });
  assert.deepEqual(sel.files, ['src/cart.test.ts', 'tests/checkout.test.ts']);
});

test('family 44 (Q15): a changed test helper runs every test file that names it', () => {
  const users = ['skills/gate/tests/a.test.mjs', 'skills/gate/tests/b.test.mjs', 'skills/gate/tests/c.test.mjs', 'skills/gate/tests/d.test.mjs'];
  const helper = 'skills/gate/tests/v16-fixture.mjs';
  const read = () => "import { makeRepo } from './v16-fixture.mjs';\n";
  const sel = selectTests({ changed: [helper], all: [helper, ...users], read, find: finder({ 'v16-fixture': users }), level: 'small' });
  for (const u of users) assert.ok(sel.mode === 'all' || sel.files.includes(u), `${u} runs (${JSON.stringify(sel)})`);
  assert.equal(sel.mode, 'some');
});

test('family 44 (Q16, Q17): an alias import and a Python package import are found by the word search', () => {
  const all = ['src/a.ts', 'src/a.test.ts', 'tests/b.test.ts'];
  const read = (f) => (f === 'tests/b.test.ts' ? "import { a } from '@/a';\n" : "import { a } from './a';\n");
  const ts = selectTests({ changed: ['src/a.ts', 'src/a.test.ts'], all, read, find: finder({ a: ['src/a.test.ts', 'tests/b.test.ts'] }), level: 'medium' });
  assert.deepEqual(ts.files, ['src/a.test.ts', 'tests/b.test.ts']);
  const pyAll = ['pkg/widgets.py', 'tests/test_widgets.py', 'tests/test_shop.py'];
  const pyRead = (f) => (f === 'tests/test_shop.py' ? 'from pkg import widgets\n' : 'import pkg.widgets\n');
  const py = selectTests({ changed: ['pkg/widgets.py', 'tests/test_widgets.py'], all: pyAll, read: pyRead, find: finder({ widgets: ['tests/test_shop.py', 'tests/test_widgets.py'] }), level: 'medium' });
  assert.deepEqual(py.files, ['tests/test_shop.py', 'tests/test_widgets.py']);
});

test('family 44 (Q18): a search that fails is not "no importer": the whole suite runs', () => {
  const all = ['src/cart.ts', 'src/cart.test.ts', 'tests/checkout.test.ts'];
  const read = (f) => { if (f === 'tests/checkout.test.ts') throw new Error('unreadable'); return "import { add } from './cart';\n"; };
  const sel = selectTests({ changed: ['src/cart.ts'], all, read, find: finder({ cart: 'fail' }), level: 'medium' });
  assert.equal(sel.mode, 'all', JSON.stringify(sel));
});

test('family 44 (Q19): one changed file with no test runs the whole suite, whatever the others found', () => {
  const all = ['src/a.js', 'src/b.js', 'src/a.test.js'];
  const sel = selectTests({ changed: ['src/a.js', 'src/b.js', 'src/a.test.js'], all, read: () => "import './a.js';\n", find: finder({ a: ['src/a.test.js'] }), level: 'small' });
  assert.equal(sel.mode, 'all', JSON.stringify(sel));
  assert.match(sel.why[0], /src\/b\.js/);
});

test('family 44: other languages, an index module and a deleted test only are not sure; prose only runs none', () => {
  assert.equal(selectTests({ changed: ['Tool/Run.cs'], find: finder({ run: ['Tool.Tests/RunTests.cs'] }), level: 'small' }).mode, 'all');
  assert.equal(selectTests({ changed: ['src/widgets/index.ts'], find: finder({ index: ['src/x.test.ts'] }), level: 'small' }).mode, 'all');
  assert.equal(selectTests({ changed: ['tests/old.test.js'], gone: ['tests/old.test.js'], find: finder({}), level: 'small' }).mode, 'all');
  assert.equal(selectTests({ changed: ['README.md'], find: finder({}), level: 'small' }).mode, 'none');
});

test('family 44: the plan searches every file at NEW: the test named after the file and its importer both run', async () => {
  const r = makeRepo('f44-plan', {
    'src/cart.js': codeText(5, 'cart'),
    'test/cart.test.js': "import '../src/cart.js';\n",
    'test/checkout.test.js': "import { cart0 } from '../src/cart.js';\n",
    'test/other.test.js': 'export {};\n',
  });
  const at = r.write({ 'src/cart.js': codeText(8, 'cart'), 'test/cart.test.js': "import '../src/cart.js';\nexport {};\n" });
  const p = await planReview({ repo: r.repo, from: r.first, at, env: gitEnv(), probe: () => { throw new Error('never probed'); } });
  assert.equal(p.level.level, 'small', p.level.why);
  assert.deepEqual([p.tests.mode, p.tests.files], ['some', ['test/cart.test.js', 'test/checkout.test.js']]);
});
