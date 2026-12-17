import './safe-env.mjs';
// 2026-12-17 (Codex round 4, review-level.mjs, findings 1 to 11). The plan command saves its record from the command
// line; the tests a small review runs narrow for C# and Go too, never below what 34264b7 ran; a subfolder reads the whole
// repository; Node's own test names count; an inherited tsconfig runs everything; an import in a string, another
// extension or a second folder covers nothing; a deleted file runs its importers; a helper counts only through import
// lines; CI stands in for tests only when every test job of its workflow is listed; a new plan sets old skipped steps aside.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo, codeText, cleanRoots, gitEnv, tempRoot } from './v16-fixture.mjs';
import * as L from '../scripts/review-level.mjs';
import { STAGES_FILE } from '../scripts/pr-findings.mjs';
import * as reply from '../scripts/review-reply.mjs';

test.after(cleanRoots);
const { selectTests, planReview, levelOf, importsFile, aliasSettings, ciGreen, jobNamesOf } = L;
const here = path.dirname(fileURLToPath(import.meta.url));
const finder = (map) => (word) => map[word] || [];
const reader = (texts) => (f) => { if (!(f in texts)) throw new Error(`no such file ${f}`); return texts[f]; };
const plan = (r, at, o = {}) => planReview({ repo: r.repo, from: r.first, at, env: gitEnv(), probe: () => { throw new Error('never probed'); }, ...o });
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('r4 finding 1: the documented `plan --notes` command saves its record from the command line', () => {
  const r = makeRepo('r4-cli', { 'src/a.js': codeText(3), 'src/a.test.js': "import './a.js';\n" });
  const at = r.write({ 'src/a.js': codeText(4), 'src/a.test.js': "import './a.js';\nexport {};\n" });
  const notes = path.join(tempRoot('r4-cli-notes'), 'notes');
  const out = spawnSync(process.execPath, [path.join(here, '..', 'scripts', 'review-level.mjs'), 'plan', '--repo', r.repo, '--from', r.first, '--at', at, '--notes', notes], { env: gitEnv(), encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /^LEVEL: small — /m);
  assert.equal(json(path.join(notes, 'review-plan.json')).at, at);
  assert.equal(json(path.join(notes, STAGES_FILE)).at, at, 'the stage record is the one pr-findings.mjs reads');
});

test('r4 finding 2: a small C# and a small Go change run their own tests, fewer than the whole suite, never below 34264b7', () => {
  const list = () => ['Tool/Run.cs', 'Tool.Tests/RunTests.cs', 'Tool.Tests/OtherTests.cs', 'Legacy.Tests/RunTest.cs', 'shop/cart.go', 'shop/cart_test.go', 'shop/order_test.go'];
  const cs = selectTests({ changed: ['Tool/Run.cs', 'Tool.Tests/RunTests.cs'], find: finder({ run: ['Tool.Tests/RunTests.cs', 'web/run.test.js'] }), list, level: 'small' });
  // 34264b7 ran the test of the same stem anywhere (Legacy.Tests/RunTest.cs); the unrelated OtherTests.cs does not run.
  assert.deepEqual([cs.mode, cs.files], ['some', ['Legacy.Tests/RunTest.cs', 'Tool.Tests/RunTests.cs']]);
  // A Go package is one unit: every test of the package runs (round 4b, 402).
  const go = selectTests({ changed: ['shop/cart.go', 'shop/cart_test.go'], find: finder({ cart: ['shop/cart_test.go'] }), list, level: 'small' });
  assert.deepEqual([go.mode, go.files], ['some', ['shop/cart_test.go', 'shop/order_test.go']]);
  // Not sure, the whole suite: no changed test named for the file, a medium change (34264b7 ran all), two files of one name.
  assert.equal(selectTests({ changed: ['Tool/Run.cs'], find: finder({}), list, level: 'small' }).mode, 'all');
  assert.equal(selectTests({ changed: ['Tool/Run.cs', 'Tool.Tests/RunTests.cs'], find: finder({}), list, level: 'medium' }).mode, 'all');
  assert.equal(selectTests({ changed: ['east/Run.cs', 'west/Run.cs', 'Tool.Tests/RunTests.cs'], find: finder({}), list, level: 'small' }).mode, 'all');
});

test('r4 finding 2: a JavaScript change also runs the test of the same stem 34264b7 ran', () => {
  const list = () => ['src/cart.ts', 'src/cart.test.ts', 'legacy/cart.spec.ts'];
  const read = reader({ 'src/cart.test.ts': "import { add } from './cart';\n" });
  const sel = selectTests({ changed: ['src/cart.ts', 'src/cart.test.ts'], find: finder({ cart: ['src/cart.test.ts'] }), read, aliases: () => [], list, level: 'small' });
  assert.deepEqual([sel.mode, sel.files], ['some', ['legacy/cart.spec.ts', 'src/cart.test.ts']]);
});

test('r4 finding 3: a plan run from a subfolder reads the whole repository: a hidden [AllowAnonymous] change is full', () => {
  const old = 'public class Shop\n{\n    public int Count() => 1;\n}\n';
  const r = makeRepo('r4-sub', { 'Web/Shop.cs': old, 'docs/readme.txt': 'docs\n' });
  const at = r.write({ 'Web/Shop.cs': 'public class Shop\n{\n    [AllowAnonymous]\n    public int Count() => 1;\n}\n' });
  // git stops comparing Web/Shop.cs, and the work folder holds its old text: the work folder is not NEW.
  r.git('update-index', '--skip-worktree', 'Web/Shop.cs');
  fs.writeFileSync(path.join(r.repo, 'Web', 'Shop.cs'), old);
  const top = levelOf(r.repo, r.first, at);
  assert.equal(top.level, 'full', top.why);
  const sub = levelOf(path.join(r.repo, 'docs'), r.first, at);
  assert.equal(sub.level, 'full', sub.why);
  assert.match(sub.why, /Web\/Shop\.cs is not compared with the work folder/);
});

test('r4 finding 4: Node\'s own test names (test-*.js, test.js) run when they import the changed file', async () => {
  const r = makeRepo('r4-node', { 'cart.js': codeText(5, 'cart'), 'cart.test.js': "import './cart.js';\n", 'test-shop.js': "import { cart0 } from './cart.js';\n", 'other.js': 'export {};\n' });
  const at = r.write({ 'cart.js': codeText(7, 'cart'), 'cart.test.js': "import './cart.js';\nexport {};\n" });
  const p = await plan(r, at);
  assert.equal(p.level.level, 'small', p.level.why);
  assert.deepEqual([p.tests.mode, p.tests.files], ['some', ['cart.test.js', 'test-shop.js']]);
});

test('r4 finding 5: a tsconfig that inherits its paths through `extends` is not sure: the whole suite', async () => {
  const r = makeRepo('r4-extends', {
    'tsconfig.json': '{ "extends": "./config/paths.json" }\n',
    'config/paths.json': '{ "compilerOptions": { "baseUrl": "..", "paths": { "@basket": ["src/cart.ts"] } } }\n',
    'src/cart.ts': codeText(5, 'cart'),
    'src/cart.test.ts': "import { cart0 } from './cart';\n",
    'tests/shop.test.ts': "import { cart1 } from '@basket';\n",
  });
  const at = r.write({ 'src/cart.ts': codeText(7, 'cart'), 'src/cart.test.ts': "import { cart0 } from './cart';\nexport {};\n" });
  assert.ok(aliasSettings(r.repo, at).some((s) => s.file === 'tsconfig.json'));
  const p = await plan(r, at);
  assert.equal(p.tests.mode, 'all', JSON.stringify(p.tests));
});

test('r4 finding 6: an import inside a string or a docstring is no import', () => {
  assert.equal(importsFile('tests/a.test.js', "const s = \"import x from '../src/cart.js'\";\n", 'src/cart.js'), false);
  assert.equal(importsFile('tests/a.test.js', "const s = `require('../src/cart.js')`;\n", 'src/cart.js'), false);
  assert.equal(importsFile('tests/a.test.js', "const u = 'http://x'; import { add } from '../src/cart.js';\n", 'src/cart.js'), true);
  assert.equal(importsFile('tests/test_a.py', '"""\nfrom pkg.cart import add\n"""\nx = "import pkg.cart"\n', 'pkg/cart.py'), false);
  assert.equal(importsFile('tests/test_a.py', '"""doc"""\nfrom pkg.cart import add\n', 'pkg/cart.py'), true);
});

test('r4 finding 7: an import with an extension reaches that file only; one absolute import reaches one module', () => {
  assert.equal(importsFile('src/cart.test.js', "import './cart.mjs';\n", 'src/cart.js'), false);
  assert.equal(importsFile('src/cart.test.js', "import './cart.cjs';\n", 'src/cart.mjs'), false);
  assert.equal(importsFile('src/cart.test.js', "import './cart.mjs';\n", 'src/cart.mjs'), true);
  assert.equal(importsFile('src/cart.test.ts', "import './cart.js';\n", 'src/cart.ts'), true, 'TypeScript writes .js for the .ts file');
  assert.equal(importsFile('src/cart.test.js', "import './cart';\n", 'src/cart.js'), true);
  const has = (p) => ['cart.py', 'src/cart.py'].includes(p);
  assert.equal(importsFile('tests/test_x.py', 'import cart\n', 'cart.py', has), true);
  assert.equal(importsFile('tests/test_x.py', 'import cart\n', 'src/cart.py', has), false, 'cart.py is the module `import cart` reaches');
});

test('r4 finding 8: a deleted file runs the tests that still import it', () => {
  const read = reader({ 'tests/test_a.py': 'from pkg.a import x\n', 'tests/test_orders.py': 'from tests.test_utils import make\n', 'tests/b.test.js': "import '../src/old.js';\n", 'src/a.test.js': "import './a.js';\n" });
  const py = selectTests({ changed: ['pkg/a.py', 'tests/test_a.py', 'tests/test_utils.py'], gone: ['tests/test_utils.py'], find: finder({ a: ['tests/test_a.py'], utils: [], test_utils: ['tests/test_orders.py'] }), read, level: 'small' });
  assert.deepEqual([py.mode, py.files], ['some', ['tests/test_a.py', 'tests/test_orders.py']]);
  const js = selectTests({ changed: ['src/a.js', 'src/old.js', 'src/a.test.js'], gone: ['src/old.js'], find: finder({ a: ['src/a.test.js'], old: ['tests/b.test.js'] }), read, aliases: () => [], level: 'small' });
  assert.deepEqual([js.mode, js.files], ['some', ['src/a.test.js', 'tests/b.test.js']]);
});

test('r4 finding 9: a changed helper counts only through import lines; its users through other helpers run, never the helper', () => {
  const read = reader({ 'tests/b.test.js': '// fixtures are made here\nexport {};\n', 'tests/more.js': "import './fixtures.js';\n", 'tests/c.test.js': "import './more.js';\n" });
  const comment = selectTests({ changed: ['tests/fixtures.js'], find: finder({ fixtures: ['tests/b.test.js'] }), read, aliases: () => [], level: 'small' });
  assert.equal(comment.mode, 'all', JSON.stringify(comment));
  const chain = selectTests({ changed: ['tests/fixtures.js'], find: finder({ fixtures: ['tests/more.js'], more: ['tests/c.test.js'] }), read, aliases: () => [], level: 'small' });
  assert.deepEqual([chain.mode, chain.files], ['some', ['tests/c.test.js', 'tests/more.js']]);
});

// Round 4b (Codex 460, 457, 493, 494, 465): no job is a test job by a word. Every job of the workflows a push or a pull
// request starts needs its own successful check run of exactly its name, each matrix combination its own.
const head = 'a'.repeat(40);
const done = { head_sha: head, status: 'completed', conclusion: 'success' };
const checkSuites = [{ id: 1, app: { slug: 'github-actions' }, ...done }];
let ids = 10;
const runs = (...names) => names.map((name) => ({ id: ids++, name, ...done }));
const green = (jobs, ...names) => ciGreen({ head, checkSuites, checkRuns: runs(...names), jobs: jobs.map((name) => ({ name, tests: true, file: 'ci.yml' })) }).green;

test('r4 finding 10: CI stands in for the tests only when every job of the workflow at NEW has its own green run', () => {
  const workflow = "name: ci\non:\n  pull_request:\njobs:\n  plan:\n    name: plan test partitions\n    runs-on: ubuntu-latest\n    steps:\n    - run: node plan.mjs\n  'unit':\n    needs: plan\n    strategy:\n      matrix:\n        os: [ubuntu-latest, windows-latest]\n    runs-on: ${{ matrix.os }}\n    steps:\n      - run: npm test\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: python -m unittest discover\n";
  const names = jobNamesOf(workflow).map((j) => j.name);
  assert.deepEqual(names, ['plan test partitions', 'unit (ubuntu-latest)', 'unit (windows-latest)', 'check']);
  const lintOnly = jobNamesOf('on: [push]\njobs:\n  lint:\n    steps:\n      - run: npm run lint\n');
  assert.equal(ciGreen({ head, checkSuites, checkRuns: runs('lint'), jobs: lintOnly }).green, false, 'main step 2: a CI with no test job is no proof');
  assert.equal(green(names, 'plan test partitions'), false, 'only the planning job ran');
  assert.equal(green(names, 'plan test partitions', 'unit (ubuntu-latest)', 'check'), false, 'one matrix result is not the matrix');
  assert.equal(green(names, 'plan test partitions', 'unit (ubuntu-latest)', 'unit (windows-latest)'), false, 'the check job running unittest has no run');
  assert.equal(green(names, 'plan test partitions', 'unit (ubuntu-latest)', 'unit (windows-latest)', 'check'), true);
  assert.equal(green(['unit', 'unit'], 'unit'), false, 'two workflows declare unit: one run proves one');
  assert.equal(green(['test'], 'test planner'), false, 'a shared prefix proves nothing');
  assert.equal(ciGreen({ head, checkSuites, checkRuns: runs('tests') }).green, false, 'no workflow read: not sure');
  assert.deepEqual(jobNamesOf('on: workflow_dispatch\njobs:\n  unit:\n    steps:\n      - run: npm test\n'), [], 'a workflow no push or pull request starts');
  // A name only an expression gives, a matrix include or a called workflow: not known here, the tests run here.
  assert.throws(() => jobNamesOf('on: [push]\njobs:\n  tests:\n    name: test ${{ matrix.os }}\n    runs-on: x\n'), /expression/);
  assert.throws(() => jobNamesOf('on: [push]\njobs:\n  tests:\n    strategy:\n      matrix:\n        include:\n          - os: a\n'), /include/);
  assert.throws(() => jobNamesOf('on: [push]\njobs:\n  tests:\n    uses: ./.github/workflows/t.yml\n'), /calls another workflow/);
});

test('r4 finding 11 (Codex 608): a step skipped before is cleared only by its retry stage finishing on the new plan', async () => {
  const r = makeRepo('r4-skip', { 'src/a.js': codeText(3) });
  const at = r.write({ 'src/a.js': codeText(4) });
  const notes = path.join(tempRoot('r4-skip-notes'), 'notes');
  await plan(r, at, { notes });
  const file = path.join(notes, `findings-${at}.json`);
  const finding = { severity: 'P2', where: 'src/a.js:1', text: 'a name', verified: 'code-only', by: [{ by: 'claude', severity: 'P2' }] };
  fs.writeFileSync(file, JSON.stringify({ findings: [finding], skipped: [{ step: 'db tests', why: 'the database did not start' }] }));
  const p = await plan(r, at, { notes });
  assert.deepEqual(json(file), { findings: [finding], skipped: [] }, 'the findings stay');
  const open = json(path.join(notes, STAGES_FILE)).stages;
  assert.deepEqual(open.map((s) => [s.name, s.status]), [['retry db tests', 'running']], 'the skipped step is an open stage of the new plan');
  assert.match(p.lines.join('\n'), new RegExp(`^RETRY: "db tests" did not run before \\(the database did not start\\); its stage ${open[0].id} is open`, 'm'));
  const aside = fs.readdirSync(notes).filter((f) => /^review-skipped\.before-.+\.json$/.test(f));
  assert.deepEqual(json(path.join(notes, aside[0])).skipped, [{ step: 'db tests', why: 'the database did not start' }]);
  // Until the retry stage ends done, no verdict; a second plan of the commit keeps it open.
  const out = reply.main(['reply', '--notes', notes, '--findings', file]);
  assert.equal(out.code, 1, out.out);
  assert.match(out.out, /the stage "retry db tests" did not end/);
  await plan(r, at, { notes });
  const again = json(path.join(notes, STAGES_FILE)).stages;
  assert.deepEqual(again.map((s) => [s.name, s.status]), [['retry db tests', 'running']], 'a replan never drops an open retry');
  reply.stageEnd(notes, again[0].id);
  assert.doesNotMatch(reply.main(['reply', '--notes', notes, '--findings', file]).out, /retry db tests/);
  await plan(r, at, { notes });
  assert.deepEqual(json(path.join(notes, STAGES_FILE)).stages, [], 'a retry that ended done is not opened again');
});

test('r4b (Codex 404, 412, 402): never fewer tests than 34264b7 chose for the same change', () => {
  const list = () => ['shop/cart.go', 'shop/cart_test.go', 'shop/basket_test.go', 'legacy/cart_test.go', 'pkg/util.py', 'tests/test_extra.py', 'src/Cart.java', 'src/CartTest.java', 'src/OtherTest.java', 'test-cart.js', 'cart.js'];
  const read = reader({ 'tests/test_extra.py': 'from pkg.util import x\n', 'test-cart.js': "import './cart.js';\n" });
  // Mixed languages: 34264b7 ran the whole suite (util.py had no test of its name, and Go imports are not read).
  const mixed = selectTests({ changed: ['shop/cart.go', 'shop/cart_test.go', 'pkg/util.py', 'tests/test_extra.py'], find: finder({ cart: ['shop/cart_test.go'], util: ['tests/test_extra.py'] }), read, list, level: 'small' });
  assert.equal(mixed.mode, 'all', JSON.stringify(mixed));
  // Java: 34264b7 knew no Java test file, so it ran the whole suite.
  assert.equal(selectTests({ changed: ['src/Cart.java', 'src/CartTest.java'], find: finder({}), list, level: 'small' }).mode, 'all');
  // A root test-cart.js alone: 34264b7 read it as code with no test, so the whole suite.
  assert.equal(selectTests({ changed: ['test-cart.js'], find: finder({ 'test-cart': [] }), read, aliases: () => [], list, level: 'small' }).mode, 'all');
  // The own test is in another package: not the file's test.
  assert.equal(selectTests({ changed: ['shop/cart.go', 'legacy/cart_test.go'], find: finder({}), list, level: 'small' }).mode, 'all');
  const go = selectTests({ changed: ['shop/cart.go', 'shop/cart_test.go'], find: finder({}), list, level: 'small' });
  assert.ok(go.files.includes('shop/basket_test.go'), `the package's other test uses the changed names: ${JSON.stringify(go)}`);
});

test('r4b (Codex 390, 411): import lines reach a test through any helper, also one with a runnable name', () => {
  // find(word): the test files that name the word; find(word, true): the files whose import line names it.
  const finder2 = (words, imports) => (w, imp) => (imp ? imports : words)[w] || [];
  const read = reader({ 'tests/test-utils.js': "import './fixtures.js';\n", 'tests/shop.test.js': "import './test-utils.js';\n", 'helpers/setup.js': "import '../test-old.js';\n", 'shop.test.js': "import './helpers/setup.js';\n", 'notes.test.js': '// test-old\n', 'src/a.test.js': "import './a.js';\n" });
  const chain = selectTests({ changed: ['tests/fixtures.js'], find: finder2({ fixtures: ['tests/test-utils.js'] }, { fixtures: ['tests/test-utils.js'], 'test-utils': ['tests/shop.test.js'] }), read, aliases: () => [], level: 'small' });
  assert.ok(chain.files.includes('tests/shop.test.js'), JSON.stringify(chain));
  const gone = selectTests({ changed: ['src/a.js', 'src/a.test.js', 'test-old.js'], gone: ['test-old.js'], find: finder2({ a: ['src/a.test.js'], 'test-old': ['notes.test.js'] }, { a: ['src/a.test.js'], 'test-old': ['helpers/setup.js', 'notes.test.js'], setup: ['shop.test.js'] }), read, aliases: () => [], level: 'small' });
  assert.ok(gone.mode === 'all' || gone.files.includes('shop.test.js'), JSON.stringify(gone));
});

test('r4b (Codex 254, 373): a Babel extends counts; an extends counts only for its own folder', async () => {
  const r = makeRepo('r4-babel', { 'babel.config.json': '{ "extends": "./config/opts.json" }\n', 'config/opts.json': '{ "plugins": [] }\n', 'src/cart.js': codeText(3) });
  assert.deepEqual(aliasSettings(r.repo, r.first), [{ file: 'babel.config.json', scoped: true }]);
  const read = reader({ 'src/cart.test.js': "import './cart.js';\n" });
  const base = { changed: ['src/cart.js', 'src/cart.test.js'], find: finder({ cart: ['src/cart.test.js'] }), read, level: 'small' };
  assert.equal(selectTests({ ...base, aliases: () => [{ file: 'examples/tsconfig.json', scoped: true }] }).mode, 'some');
  assert.equal(selectTests({ ...base, aliases: () => [{ file: 'src/tsconfig.json', scoped: true }] }).mode, 'all');
});

test('r4b (Codex 262, 277, 290): a quote in a regex, an import two files answer, a name of a module file', () => {
  assert.equal(importsFile('a.test.js', "const quote = /\"/; const demo = \"import './cart.js'\";\n", 'cart.js'), false);
  assert.equal(importsFile('a.test.js', "const quote = /\"/; import { x } from './cart.js';\n", 'cart.js'), true);
  const both = (p) => ['src/cart.js', 'src/cart.mjs'].includes(p);
  assert.equal(importsFile('src/x.test.js', "require('./cart');\n", 'src/cart.js', both), false, 'cart.js or cart.mjs: not sure which');
  assert.equal(importsFile('src/x.test.js', "require('./cart');\n", 'src/cart.js', (p) => p === 'src/cart.js'), true);
  const py = (p) => ['pkg.py', 'src/pkg/cart.py', 'src/', 'src/pkg/'].includes(p);
  assert.equal(importsFile('tests/test_x.py', 'from pkg import cart\n', 'src/pkg/cart.py', py), false, 'cart is a name of pkg.py');
  assert.equal(importsFile('tests/test_x.py', 'from pkg import cart\n', 'pkg.py', py), true);
});

test('r4b (Codex 387): only files whose import line names the changed file are read, in one read per step', () => {
  const many = Array.from({ length: 300 }, (_, i) => `tests/t${i}.test.js`);
  let files = 0, calls = 0;
  const readMany = (list) => { calls++; files += list.length; return new Map(list.map((f) => [f, "import './cart.js';\n"])); };
  const sel = selectTests({ changed: ['tests/cart.js', 'tests/cart.test.js'], find: (w, imp) => (imp ? ['tests/cart.test.js'] : many), readMany, aliases: () => [], level: 'small' });
  assert.equal(sel.mode, 'some', JSON.stringify(sel));
  assert.ok(files <= 2 && calls <= 3, `${files} files read in ${calls} reads`);
});
