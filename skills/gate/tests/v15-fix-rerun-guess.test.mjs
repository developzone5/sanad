import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 32, rounds 1-4): reading source to find which tests and which proof breaks a
// change reaches cannot be made certain (a comment, an alias, a tsconfig extends, a folder load, a file: package, a
// renamed test function, a helper with no extension each hid a reader). So rerun-scope.mjs reads no source; it narrows
// from the load record of a passing Node run (round 4). helper-tests.mjs is main's file (main's fast check).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { affects, scopeItems, SKIP_WHY, readLoads } from '../scripts/rerun-scope.mjs';
import { pathToFileURL } from 'node:url';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-rerun-guess-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// Codex round 3, rerun-scope.mjs:72: "the partial proof skips direct importers of changed files — cart.js requires
// ./price.js and only price.js changes". From the record, a break runs again when one test file loaded its file and a
// changed file; with no record, or a change the record cannot answer, every break runs. No source is read.
test('R4: a break runs again when a recorded test loaded its file and a changed file; no record, every break', () => {
  const textOf = () => { throw new Error('no source is read'); };
  const record = { tests: { 'test/cart.test.js': ['test/cart.test.js', 'src/cart.js', 'src/price.js'], 'test/label.test.js': ['test/label.test.js', 'src/label.js'] }, shared: [] };
  assert.deepEqual(affects('src/price.js', ['src/price.js'], { textOf, record }), { rerun: true, why: 'src/price.js changed' });
  assert.deepEqual(affects('src/cart.js', ['src/price.js'], { textOf, record }), { rerun: true, why: 'test/cart.test.js loaded src/cart.js and src/price.js' });
  assert.deepEqual(affects('src/label.js', ['src/price.js'], { textOf, record }), { rerun: false, why: SKIP_WHY });
  assert.match(affects('src/label.js', ['src/price.js'], { textOf, record: null }).why, /^not sure: no load record/);
  assert.match(affects('src/label.js', ['src/price.json'], { textOf, record }).why, /^not sure: src\/price\.json is not JS or TS/);
  assert.match(affects('src/label.js', ['src/new.js'], { textOf, record }).why, /^not sure: src\/new\.js was loaded by no recorded test file/);
  const all = scopeItems([{ file: 'src/label.js' }], ['src/price.js', 'tsconfig.json'], { textOf, record });
  assert.equal(all[0].rerun, true, JSON.stringify(all));
  assert.match(all[0].why, /^not sure: tsconfig\.json changed/);
});

// CI on Windows, 2026-12-16: V8 recorded the file a test loaded through a junction (node_modules/shop → src) by the
// junction's path, and the record dropped it as node_modules, so a test that loaded the changed file was skipped.
test('R4: a file loaded through a link in node_modules counts as the repository file it points to', () => {
  const repo = fs.mkdtempSync(path.join(root, 'link-'));
  fs.mkdirSync(path.join(repo, 'src')); fs.mkdirSync(path.join(repo, 'test')); fs.mkdirSync(path.join(repo, 'node_modules'));
  fs.mkdirSync(path.join(repo, 'node_modules', 'dep'));
  fs.writeFileSync(path.join(repo, 'src', 'price.js'), 'exports.price = 1;\n');
  fs.writeFileSync(path.join(repo, 'node_modules', 'dep', 'index.js'), 'exports.dep = 1;\n');
  fs.writeFileSync(path.join(repo, 'test', 'shop.test.cjs'), '');
  fs.symlinkSync(path.join(repo, 'src'), path.join(repo, 'node_modules', 'shop'), 'junction');
  const cov = fs.mkdtempSync(path.join(root, 'cov-'));
  const url = (f) => pathToFileURL(path.join(repo, f)).href;
  fs.writeFileSync(path.join(cov, 'coverage-1.json'), JSON.stringify({ result: ['test/shop.test.cjs', 'node_modules/shop/price.js', 'node_modules/dep/index.js'].map((f) => ({ url: url(f) })) }));
  const loads = readLoads(repo, cov);
  assert.deepEqual(loads.tests['test/shop.test.cjs'], ['test/shop.test.cjs', 'src/price.js'], JSON.stringify(loads));
});

const PRICE = {
  'src/price.js': 'exports.price = 1;\nexports.tax = 2;\n',
  'test/direct.test.cjs': "const test = require('node:test');\nconst { price } = require('../src/price.js');\ntest('direct holds', () => { price; });\n",
};

// 2026-12-16 (Codex review PR 113, family 32, round 4: "restore every feature; simplify how it works, never what it
// does"): item 39 narrows again, from a receipt of the run itself: a node test run recorded with NODE_V8_COVERAGE gives
// each test file the files its process loaded, so a file: package, a folder require, a package.json imports alias and a
// commented require are all seen as V8 resolved them. A real repository, a real recorded run, a late change.
test('R4: the load record reruns exactly the test files that loaded a changed file; the others are skipped', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process');
  const scope = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', 'scripts', 'rerun-scope.mjs');
  const repo = fs.mkdtempSync(path.join(root, 'r4-'));
  const tmp = fs.mkdtempSync(path.join(root, 'r4tmp-'));
  const t = (load) => `const test = require('node:test');\nconst x = ${load};\ntest('t', () => { if (!x) throw new Error('none'); });\n`;
  const files = {
    '.gitignore': 'node_modules/\n',
    'package.json': '{ "name": "app", "imports": { "#price": "./src/price.js" }, "dependencies": { "shop": "file:./src" } }\n',
    'src/price.js': 'exports.price = 1;\n', 'src/index.js': 'exports.idx = 1;\n', 'src.mjs': 'export const s = 1;\n', 'src/other.js': 'exports.other = 1;\n',
    'test/direct.test.cjs': t("require('../src/price.js')"),
    'test/shop.test.cjs': t("require('shop/price.js')"),
    'test/alias.test.cjs': t("require('#price')"),
    'test/comment.test.cjs': t("require /* price */ ('../src/price.js')"),
    'test/dir.test.cjs': t("require('../src')"),
    'test/far.test.cjs': t("require('../src/other.js')"),
  };
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); }
  fs.mkdirSync(path.join(repo, 'node_modules'));
  fs.symlinkSync(path.join(repo, 'src'), path.join(repo, 'node_modules', 'shop'), 'junction');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'base');
  const since = git('rev-parse', 'HEAD');
  const env = { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  const run = (...a) => { const r = spawnSync(process.execPath, [scope, ...a], { cwd: repo, env, encoding: 'utf8', windowsHide: true, timeout: 120000 }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
  const tests = Object.keys(files).filter((f) => f.startsWith('test/'));
  const rec = run('--record', '--repo', repo, '--', process.execPath, '--test', ...tests);
  assert.equal(rec.code, 0, rec.out);
  assert.match(rec.out, /^LOAD RECORD: saved /m, rec.out);
  // A late change to src/price.js: the four tests that loaded it run again, by any of the four ways; two are skipped.
  fs.writeFileSync(path.join(repo, 'src/price.js'), 'exports.price = 2;\n');
  const a = run('--repo', repo, '--since', since);
  assert.equal(a.code, 0, a.out);
  assert.match(a.out, /^RERUN: tests test\/alias\.test\.cjs, test\/comment\.test\.cjs, test\/direct\.test\.cjs, test\/shop\.test\.cjs \(/m, a.out);
  assert.match(a.out, /^SKIPPED: tests test\/dir\.test\.cjs, test\/far\.test\.cjs — its recorded loads hold no changed file$/m, a.out);
  // A late change to the folder's index: only the test that required the folder runs again.
  fs.writeFileSync(path.join(repo, 'src/price.js'), files['src/price.js']);
  fs.writeFileSync(path.join(repo, 'src/index.js'), 'exports.idx = 2;\n');
  const b = run('--repo', repo, '--since', since);
  assert.match(b.out, /^RERUN: tests test\/dir\.test\.cjs \(test\/dir\.test\.cjs loaded src\/index\.js\)$/m, b.out);
  // Not sure: a page changed, so every test file runs, said in one line.
  fs.writeFileSync(path.join(repo, 'NOTES.md'), 'x\n');
  assert.match(run('--repo', repo, '--since', since).out, /^RERUN: tests .*\(every test file runs: NOTES\.md is not JS or TS/m);
});

test('R4: with no load record, the report reruns every test file (a file: package hid a reader before)', async () => {
  const { execFileSync } = await import('node:child_process');
  const { main } = await import('../scripts/rerun-scope.mjs');
  const repo = fs.mkdtempSync(path.join(root, 'r3-'));
  const files = { ...PRICE, 'package.json': '{ "name": "app", "dependencies": { "shop": "file:./src" } }',
    'test/shop.test.cjs': "const test = require('node:test');\nconst { price } = require('shop/price');\ntest('shop', () => { price; });\n",
    'test/far.test.cjs': "const test = require('node:test');\ntest('far', () => {});\n" };
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), t); }
  const git = (...a) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'base');
  const since = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'src/price.js'), 'exports.price = 3;\n');
  const lines = [];
  assert.equal(await main(['--repo', repo, '--since', since], (l) => lines.push(l)), 0, lines.join('\n'));
  const out = lines.join('\n');
  assert.doesNotMatch(out, /^SKIPPED: tests/m, out);
  assert.match(out, /^RERUN: tests test\/direct\.test\.cjs, test\/far\.test\.cjs, test\/shop\.test\.cjs \(every test file runs: no load record/m, out);
});
