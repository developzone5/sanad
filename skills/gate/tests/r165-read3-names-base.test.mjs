import './safe-env.mjs';
// 2026-12-22 (third read of 1.6.5): which declared test a failure belongs to, and one rule for a missing base.
// - A test in no suite was a rival of a table's failing row in a suite, though the runner printed that suite.
// - A plain test and a table on one line with one title were read as one test, so the table's row proved the plain test.
// - breaks.mjs add and replace refused a --base with no merge base, and the plan check took it; with no --base and no merge
//   base, add and replace took words the plan check refuses.
// The proof runs use a fake runner (a node script that prints vitest's lines), each in its own repository and state folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-names-base-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
function envOf() {
  const tmp = fresh('tmp');
  return Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: fresh('state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'), TMPDIR: tmp, TMP: tmp, TEMP: tmp })
    .filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
}
const said = (r) => r.stdout + r.stderr;
const FILE = 'src/page.test.ts';
const table = (title) => `it.each([[1]])('${title}', (v) => { expect(run(v)).toBe(1); });`;
const plain = (title) => `it('${title}', () => { expect(run()).toBe(1); });`;

// A repository whose branch `task` adds the test file; the fake runner prints a failing line per name while app.cjs is broken.
function repoOf(env, testLines, names) {
  const repo = fresh('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  const lines = names.flatMap((name) => [` FAIL  ${FILE} > ${name}`, 'AssertionError: expected 1 to be 2']);
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = { ok: true };\n');
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    "if (!require('./app.cjs').ok) { console.log(Buffer.from('" + Buffer.from(lines.join('\n')).toString('base64') + "', 'base64').toString()); process.exit(1); }",
    "console.log(' Test Files  1 passed (1)');", ''].join('\n'));
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.memoryFloor', '0');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, FILE), ["import { it, describe, expect } from 'vitest';", "const { run } = require('../app.cjs');", ...testLines, ''].join('\n'));
  git('add', '--all'); git('commit', '-qm', 'tests');
  return { repo, git };
}
function proof(repo, env, mustFail, extra = ['--then-green'], base = ['--base', 'main']) {
  const breaks = path.join(fresh('breaks'), 'breaks.json');
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'the rule off', file: 'app.cjs', find: 'ok: true', put: 'ok: false', mustFail: [mustFail] }]));
  return spawnSync(process.execPath, [path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--local', ...base, '--breaks', breaks, ...extra, '--', process.execPath, 'check.cjs'],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env });
}
const proofOf = (testLines, names, mustFail) => { const env = envOf(); return proof(repoOf(env, testLines, names).repo, env, mustFail); };

test('a row of a table in a suite proves the table, beside a test in no suite whose title the row fits', () => {
  const r = proofOf([plain('case 1'), "describe('inner', () => {", '  ' + table('case %i'), '});'], ['inner > case 1'], 'case %i');
  assert.match(r.stdout, /BREAK ✓ the rule off: all 1 named test\(s\) fail/, said(r));
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/, said(r));
});

test('a longer suite path is another path: a table in "outer > inner" beside a test in "outer"', () => {
  const r = proofOf(["describe('outer', () => {", '  ' + plain('case 1'), "  describe('inner', () => {", '    ' + table('case %i'), '  });', '});'], ['outer > inner > case 1'], 'case %i');
  assert.match(r.stdout, /BREAK ✓ the rule off: all 1 named test\(s\) fail/, said(r));
});

test('control: a failure in no suite is not the table\'s, and a test whose suite is not known for certain stays a rival', () => {
  const inner = ["describe('inner', () => {", '  ' + table('case %i'), '});'];
  const away = proofOf([plain('case 1'), ...inner], ['case 1'], 'case %i');
  assert.match(away.stdout, /BREAK ✗ the rule off/, said(away));
  // Each of these may print the suite "inner" around its test, and the reader cannot see it.
  for (const around of ["describe.each(['inner'])('%s', () => {", 'describe(suiteName, () => {', "for (const s of ['inner']) describe(s, () => {", "inSuite('inner', () => {"]) {
    const r = proofOf([around, '  ' + plain('case 1'), '});', ...inner], ['inner > case 1'], 'case %i');
    assert.match(r.stdout, /BREAK ✗ the rule off/, `${around}\n${said(r)}`);
  }
});

test('a plain test and a table on one line with one title: the table\'s failing row does not prove the plain test', () => {
  const r = proofOf([plain('case %s') + ' ' + table('case %s')], ['case 1'], 'case %s');
  assert.match(r.stdout, /BREAK ✗ the rule off/, said(r));
  assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED ✓/, said(r));
  assert.notEqual(r.status, 0, said(r));
});

test('two suites on one line are told apart: a row in one of them never proves the other', () => {
  const line = ['a', 'b'].map((s) => `describe('${s}', () => { ${table('case %i')} });`).join(' ');
  const one = proofOf([line], ['a > case 1'], 'case %i');
  assert.match(one.stdout, /BREAK ✗ the rule off/, said(one));
  const both = proofOf([line], ['a > case 1', 'b > case 1'], 'case %i');
  assert.match(both.stdout, /BREAK ✓ the rule off: all 1 named test\(s\) fail/, said(both));
});

const breaksTool = (repo, env, list, command, mustFail, extra) => spawnSync(process.execPath, [path.join(scripts, 'breaks.mjs'), command, '--breaks', list, '--repo', repo, '--file', 'app.cjs', '--line', '1',
  '--put', 'module.exports = {};', '--must-fail', mustFail, ...extra], { cwd: repo, encoding: 'utf8', windowsHide: true, env });

test('a --base with no merge base is refused by add, replace, the plan check and the proof alike', () => {
  const env = envOf();
  const { repo } = repoOf(env, [plain('keeps the rule')], ['keeps the rule']);
  const list = path.join(fresh('list'), 'breaks.json');
  assert.equal(breaksTool(repo, env, list, 'add', 'keeps the rule', ['--base', 'main']).status, 0);
  for (const command of ['add', 'replace']) {
    const r = breaksTool(repo, env, list, command, 'keeps the rule', ['--base', 'no-such-ref', ...(command === 'replace' ? ['--nth', '1'] : [])]);
    assert.match(r.stderr, /No merge base with no-such-ref/, said(r));
    assert.equal(r.status, 2, said(r));
  }
  for (const extra of [['--check-plan'], ['--then-green']]) {
    const r = proof(repo, env, 'keeps the rule', extra, ['--base', 'no-such-ref']);
    assert.match(r.stdout, /RED-PROOF: No merge base with no-such-ref/, said(r));
    assert.doesNotMatch(r.stdout, /PLAN OK|BREAK ✓/, said(r));
    assert.equal(r.status, 2, said(r));
  }
});

test('with no --base and no merge base, add gives the plan check\'s answer: words no file holds are refused, words a file holds are taken', () => {
  const env = envOf();
  const { repo } = repoOf(env, [plain('keeps the rule')], []);
  const list = path.join(fresh('list'), 'breaks.json');
  for (const [words, ok] of [['a title nobody wrote', false], ['keeps the rule', true]]) {
    const plan = proof(repo, env, words, ['--check-plan'], []);
    assert.equal(/^PLAN OK$/m.test(plan.stdout), ok, said(plan));
    const added = breaksTool(repo, env, list, 'add', words, []);
    assert.equal(added.status, ok ? 0 : 2, said(added));
  }
});
