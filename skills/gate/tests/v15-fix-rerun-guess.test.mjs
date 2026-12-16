import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 32, D20 D21 D23 F29): the rerun scope (rerun-scope.mjs affects) and the fast
// check's test list (helper-tests.mjs testsReading) guessed. A require('./price') with both price.mjs and price.js there
// took the first name only (D20); `require /* c */ ('./price')` was not seen as a load at all (D21); a test that reads a
// file through an alias (`@/price`, a tsconfig paths name) was skipped by the test list (D23); a test file that also
// loads a path not written out was narrowed to the tests of its plain imports (F29). The rule, the same in both: a file
// narrows only when every require/import in it is a written-out relative path that names exactly one file here, or a
// built-in or package with no alias source in the repository; anything else is "not sure", and runs.
// Pure functions on texts given in memory: no repository, no git, no child process.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { affects, aliasesIn, importsOf } from '../scripts/rerun-scope.mjs';
import { testsReading } from '../scripts/helper-tests.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-rerun-guess-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const scope = (texts) => ({ textOf: (f) => { if (!(f in texts)) throw new Error('gone'); return texts[f]; }, known: (f) => f in texts });
const reading = (files, changed) => testsReading({ top: root, changed, files: Object.keys(files), read: (f) => files[f] });
const byFile = (r) => Object.fromEntries(r.tests.map((t) => [t.file, t.names]));

test('D20: an import that may name several files reads the change when one of them changed, and is not sure otherwise', () => {
  const texts = {
    'src/price.mjs': 'export const price = 1;\n',
    'src/price.js': 'exports.price = 2;\n',
    'src/cart.cjs': "const { price } = require('./price');\nmodule.exports = price;\n",
    'src/one.cjs': "const { price } = require('./price.js');\nmodule.exports = price;\n",
    'src/other.mjs': 'export const other = 3;\n',
  };
  assert.deepEqual(affects('src/cart.cjs', ['src/price.js'], scope(texts)), { rerun: true, why: 'src/cart.cjs imports src/price.js' });
  const none = affects('src/cart.cjs', ['src/other.mjs'], scope(texts));
  assert.equal(none.rerun, true, JSON.stringify(none));
  assert.match(none.why, /^not sure: src\/cart\.cjs imports \.\/price, which may be any of src\/price\.mjs, src\/price\.js$/);
  // A path that names one file only is still plain.
  assert.equal(affects('src/one.cjs', ['src/other.mjs'], scope(texts)).rerun, false);
  // The test list: the test that requires '../src/price' reads src/price.js.
  const files = {
    'src/price.mjs': texts['src/price.mjs'],
    'src/price.js': texts['src/price.js'],
    'test/price.test.cjs': "const test = require('node:test');\nconst { price } = require('../src/price');\ntest('price holds', () => { price; });\n",
    'test/direct.test.mjs': "import test from 'node:test';\nimport { price } from '../src/price.mjs';\ntest('direct holds', () => { price; });\n",
  };
  const r = reading(files, ['src/price.js']);
  assert.ok('test/price.test.cjs' in byFile(r), JSON.stringify(r));
  assert.equal(byFile(r)['test/price.test.cjs'], null, 'not sure which file it reads: the whole file runs');
});

test('D21: a require or import that is not a plain call of a written-out path is not sure', () => {
  const texts = {
    'src/price.js': 'exports.price = 2;\n',
    'src/cart.cjs': "const { price } = require /* the price */ ('./price');\nmodule.exports = price;\n",
    'src/alias.cjs': "const load = require;\nmodule.exports = load('./price');\n",
    'src/resolve.cjs': "module.exports = require.resolve('./price');\n",
    'src/glob.ts': "export const all = import.meta.glob('./*.js');\n",
    'src/plain.mjs': "import fs from 'node:fs';\nimport { x } from './x.mjs';\nconst here = new URL('./x.mjs', import.meta.url);\n// a comment may require words like import\nconst s = 'require it, then import it';\nexport { fs, x, here, s };\n",
    'src/x.mjs': 'export const x = 1;\n',
  };
  for (const f of ['src/cart.cjs', 'src/alias.cjs', 'src/resolve.cjs', 'src/glob.ts']) {
    const a = affects(f, ['src/price.js'], scope(texts));
    assert.equal(a.rerun, true, `${f}: ${JSON.stringify(a)}`);
    assert.match(a.why, /^not sure: /, f);
  }
  assert.match(importsOf(texts['src/cart.cjs']).unsure, /require/);
  assert.equal(importsOf(texts['src/plain.mjs']).unsure, '', 'static imports, import.meta.url and the words in a comment or a string are plain');
  // The word in a comment above a real import does not take that import into a comment; createRequire from node:module
  // bound to require is plain.
  assert.equal(importsOf("// the import of x, used below\nimport * as x from './x.mjs';\nexport { x };\n").unsure, '');
  assert.equal(importsOf("const { createRequire } = await import('node:module');\nconst require = createRequire(import.meta.url);\nconst x = require('./x.cjs');\n").unsure, '');
  assert.match(importsOf("import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);\nload('./x.cjs');\n").unsure, /createRequire/);
  // A call written in a comment or a string still counts (the old safe side): it only makes a rerun more likely.
  assert.match(importsOf("// require(name)\nexport const a = 1;\n").unsure, /a dynamic require/);
  assert.equal(affects('src/plain.mjs', ['src/price.js'], scope(texts)).rerun, false);
  // The test list: such a test file reads every change and runs whole.
  const files = {
    'src/price.js': texts['src/price.js'],
    'test/direct.test.mjs': "import test from 'node:test';\nimport { price } from '../src/price.js';\ntest('direct holds', () => { price; });\n",
    'test/comment.test.cjs': "const test = require('node:test');\nconst { price } = require /* c */ ('../src/price');\ntest('price holds', () => { price; });\n",
    'test/plain.test.mjs': "import test from 'node:test';\ntest('nothing here', () => {});\n",
  };
  const r = reading(files, ['src/price.js']);
  assert.deepEqual(Object.keys(byFile(r)).sort(), ['test/comment.test.cjs', 'test/direct.test.mjs'], JSON.stringify(r));
  assert.equal(byFile(r)['test/comment.test.cjs'], null);
  // A literal import() with options is a read of its file, not a miss.
  const opt = {
    'src/w.mjs': 'export const w = 1;\n',
    'test/w.test.mjs': "import test from 'node:test';\ntest('w holds', async () => { await import('../src/w.mjs', {}); });\n",
  };
  const w = reading(opt, ['src/w.mjs']);
  assert.deepEqual(w.whole, [], JSON.stringify(w));
  assert.ok('test/w.test.mjs' in byFile(w));
});

test('D23: a bare import is not sure when the repository maps import names to files; an alias always is', () => {
  // The alias sources: tsconfig paths, package.json workspaces or imports, a bundler alias, jest moduleNameMapper.
  const src = {
    'tsconfig.json': '{ "compilerOptions": { "paths": { "shop/*": ["src/*"] } } }',
    'a/package.json': '{ "name": "a", "imports": { "#price": "./src/price.js" } }',
    'vite.config.ts': "export default { resolve: { alias: { shop: '/src' } } };\n",
    'jest.config.js': "module.exports = { moduleNameMapper: { '^shop/(.*)$': '<rootDir>/src/$1' } };\n",
    'b/package.json': '{ "name": "b", "jest": { "moduleNameMapper": { "^shop/(.*)$": "<rootDir>/src/$1" } } }',
  };
  for (const f of Object.keys(src)) assert.notEqual(aliasesIn([f], (x) => src[x]), '', `${f} is an alias source`);
  assert.equal(aliasesIn(['package.json', 'vite.config.ts'], () => '{ "name": "plain" }'), '', 'no alias: none');
  const files = {
    'src/price.js': 'export const price = 2;\n',
    'test/direct.test.mjs': "import test from 'node:test';\nimport { price } from '../src/price.js';\ntest('direct holds', () => { price; });\n",
    'test/at.test.mjs': "import test from 'node:test';\nimport { price } from '@/price';\ntest('at holds', () => { price; });\n",
    'test/bare.test.mjs': "import test from 'node:test';\nimport { price } from 'shop/price';\ntest('bare holds', () => { price; });\n",
  };
  const plain = reading(files, ['src/price.js']);
  assert.deepEqual(Object.keys(byFile(plain)).sort(), ['test/at.test.mjs', 'test/direct.test.mjs'], 'with no alias source a bare import is a package');
  assert.equal(byFile(plain)['test/at.test.mjs'], null);
  const mapped = reading({ ...files, 'tsconfig.json': src['tsconfig.json'] }, ['src/price.js']);
  assert.deepEqual(Object.keys(byFile(mapped)).sort(), ['test/at.test.mjs', 'test/bare.test.mjs', 'test/direct.test.mjs'], JSON.stringify(mapped));
  assert.equal(byFile(mapped)['test/bare.test.mjs'], null);
});

test('F29: a test file with any unsure load runs whole, never narrowed by its plain imports', () => {
  const files = {
    'src/a.mjs': 'export const a = 1;\n',
    'test/mixed.test.mjs': [
      "import test from 'node:test';",
      "import { a } from '../src/a.mjs';",
      "test('direct', () => { a; });",
      "test('by name', async () => { const n = process.env.N; await import(n); });",
      "test('other', () => {});",
      '',
    ].join('\n'),
    'test/named.test.mjs': [
      "import test from 'node:test';",
      "import { a } from '../src/a.mjs';",
      "test('uses a', () => { a; });",
      "test('does not', () => {});",
      '',
    ].join('\n'),
  };
  const r = reading(files, ['src/a.mjs']);
  assert.equal(byFile(r)['test/mixed.test.mjs'], null, JSON.stringify(r));
  assert.deepEqual(byFile(r)['test/named.test.mjs'], ['uses a'], 'a plain file is still narrowed to its tests');
});
