// 2026-12-07 (bench 10, problem 2): the old-code run is the real old tree. A file the change added is absent there, so a
// test of a new helper fails on the old code as it should, and the one-run proof says PROVED. Before, such a file stayed
// at the fix for the old-code run (it "only adds lines" and the tests use its names), the test passed there, and the
// proof said TEST NOT PROVEN; with the helper as the only fix file, the test file failed to load and the proof stopped
// as SETUP. A load failure that names a module the change did not add still stops as SETUP.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readRecord } from '../scripts/proof-record.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'red-proof-added-file-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';

let n = 0;
// A repository on a task branch. The fix adds helper.cjs (a new file) and helper.test.cjs, whose two tests import it.
// `alsoApp`: the fix also edits app.cjs to call the helper (two files in --files, so the old rule kept the helper at
// the fix). The runner (check.cjs) acts as vitest does: with helper.cjs absent, the test file fails to load and names
// the import it could not resolve (`missing`: "./helper", the added file, or another module). `plainSecond`: the second
// test checks the unchanged app.cjs and uses no name it imports from the helper.
function fixture({ alsoApp = false, missing = './helper', plainSecond = false } = {}) {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    'const fs = require("fs");',
    'const nl = String.fromCharCode(10);',
    'if (!fs.existsSync("helper.cjs")) {',
    `  console.log([" FAIL  helper.test.cjs [ helper.test.cjs ]", "Error: Failed to resolve import \\"${missing}\\" from \\"helper.test.cjs\\". Does the file exist?"].join(nl));`,
    '  process.exit(1);',
    '}',
    'console.log(" Tests  2 passed (2)");',
    'process.exit(0);', ''].join('\n'));
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'helper.cjs'), 'function addOne(x) {\n  return x + 1;\n}\nmodule.exports = { addOne };\n');
  fs.writeFileSync(path.join(repo, 'helper.test.cjs'), [
    "const { addOne } = require('./helper');",
    "describe('helper', () => {",
    "  it('adds one to a number', () => {",
    '    expect(addOne(1)).toBe(2);',
    '  });',
    ...(plainSecond ? ["  it('keeps the app value', () => {", "    expect(require('./app.cjs')).toBe(1);", '  });']
      : ["  it('adds one to zero', () => {", '    expect(addOne(0)).toBe(1);', '  });']),
    '});', ''].join('\n'));
  const files = ['helper.cjs'];
  if (alsoApp) {
    fs.writeFileSync(path.join(repo, 'app.cjs'), "const { addOne } = require('./helper.cjs');\nmodule.exports = addOne(1);\n");
    files.push('app.cjs');
  }
  git('add', '--all'); git('commit', '-qm', 'fix');
  const proof = () => spawnSync(process.execPath, [script, '--repo', repo, '--base', 'main', '--old', 'main', '--files', files.join(','), '--then-green', '--strict-tests', '--', process.execPath, 'check.cjs'],
    { encoding: 'utf8', windowsHide: true, env: process.env });
  const entries = () => Object.values(readRecord(repo)?.entries || {});
  return { repo, proof, entries };
}

test('[P2.1] the fix adds only a new helper: its test fails to load on the old tree, each of its tests is red there, and the one-run proof is PROVED', () => {
  const f = fixture();
  const r = f.proof();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /SETUP/);
  assert.doesNotMatch(r.stdout, /stays at the fix for the old-code run/);
  assert.match(r.stdout, /imports helper\.cjs, which the old tree does not have/);
  assert.match(r.stdout, /TEST ✓ adds one to a number: old code RED/);
  assert.match(r.stdout, /TEST ✓ adds one to zero: old code RED/);
  assert.match(r.stdout, /^RED-PROOF: PROVED ✓ — one run \(no break plan\)/m);
  const [e] = f.entries();
  assert.equal(e.ok, true);
  assert.deepEqual(e.caught['helper.test.cjs'].map((t) => t.title), ['adds one to a number', 'adds one to zero']);
});

test('[P2.2] a new helper is never kept at the fix, also beside an edited file: the old-code run removes it, and the proof is PROVED', () => {
  const f = fixture({ alsoApp: true });
  const r = f.proof();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /helper\.cjs stays at the fix/);
  assert.doesNotMatch(r.stdout, /TEST NOT PROVEN/);
  assert.match(r.stdout, /TEST ✓ adds one to a number: old code RED/);
  assert.match(r.stdout, /TEST ✓ adds one to zero: old code RED/);
  assert.match(r.stdout, /^RED-PROOF: PROVED ✓ — one run \(no break plan\)/m);
});

test('[P2.3] a load failure that names a module the change did not add still stops as SETUP', () => {
  const f = fixture({ missing: './other-lib' });
  const r = f.proof();
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: SETUP ✗/);
  assert.doesNotMatch(r.stdout, /which the old tree does not have/);
  assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED/);
});

// Review (2026-12-07): a test file that imports the new helper and also tests unchanged behavior. Its file did not load on
// the old tree, so the test that uses no name from the helper never ran there: it is not proven, and the line says why.
test('[P2.5] a test of unchanged behavior in a file that imports the new helper never ran on the old code: NOT PROVED, and it is named', () => {
  const f = fixture({ plainSecond: true });
  const r = f.proof();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST ✓ adds one to a number: old code RED/);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ keeps the app value: it never ran on the old code, because its file imports helper\.cjs, which the old tree does not have: move it to a test file that does not import helper\.cjs, or make it use the new helper/);
  assert.doesNotMatch(r.stdout, /TEST ✓ keeps the app value/);
  assert.match(r.stdout, /^RED-PROOF: NOT PROVED ✗/m);
  assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED ✓/);
});

test('[P2.4] absentImports: only a load failure that names an added file becomes one red test per declared test that uses its names', async () => {
  const { absentImports } = await import('../scripts/red-proof.mjs');
  const text = "const { addOne } = require('./lib/helper');\ndescribe('helper', () => {\n  it('adds one', () => { addOne(1); });\n});\n";
  const load = (spec) => ({ name: 'src/a.test.ts [ src/a.test.ts ]', kind: 'setup', why: `Error: Failed to resolve import "${spec}" from "src/a.test.ts". Does the file exist?`, runner: 'vitest' });
  const textOf = () => text;
  const red = absentImports([load('./lib/helper')], ['src/lib/helper.ts'], ['src/a.test.ts'], textOf);
  assert.deepEqual(red, [{ name: 'src/a.test.ts > helper > adds one', kind: 'other', why: 'imports src/lib/helper.ts, which the old tree does not have', runner: 'vitest' }]);
  // Another module, a module of the same name elsewhere, and an ordinary failing test stay as they are.
  const other = load('./lib/other');
  assert.deepEqual(absentImports([other], ['src/lib/helper.ts'], ['src/a.test.ts'], textOf), [other]);
  const pkg = load('pkg/lib/helper');
  assert.deepEqual(absentImports([pkg], ['lib/helper.ts'], ['src/a.test.ts'], textOf), [pkg]);
  const plain = { name: 'src/a.test.ts > helper > adds one', kind: 'assert', why: 'AssertionError: expected 1 to be 2', runner: 'vitest' };
  assert.deepEqual(absentImports([plain], ['src/lib/helper.ts'], ['src/a.test.ts'], textOf), [plain]);
  // node's "Cannot find module" with a full path names the added file too.
  const node = { ...load('x'), why: "Error: Cannot find module 'C:\\work\\repo\\src\\lib\\helper.ts' imported from src/a.test.ts" };
  assert.equal(absentImports([node], ['src/lib/helper.ts'], ['src/a.test.ts'], textOf)[0].why, 'imports src/lib/helper.ts, which the old tree does not have');
  // A default, namespace or renamed import counts when the test's own lines use it; a test that uses none never ran.
  const mixed = "import helper, * as all from './lib/helper';\nimport { addOne as plus } from './lib/helper';\nit('default', () => { helper(); });\nit('namespace', () => { all.x(); });\nit('alias', () => { plus(1); });\nit('plain uses plus only in its title', () => { expect(1).toBe(1); });\n";
  const kinds = absentImports([load('./lib/helper')], ['src/lib/helper.ts'], ['src/a.test.ts'], () => mixed).map((w) => [w.name, w.kind]);
  assert.deepEqual(kinds, [['src/a.test.ts > default', 'other'], ['src/a.test.ts > namespace', 'other'], ['src/a.test.ts > alias', 'other'], ['src/a.test.ts > plain uses plus only in its title', 'unrun']]);
});
