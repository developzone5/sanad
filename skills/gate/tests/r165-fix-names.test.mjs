import './safe-env.mjs';
// 2026-12-21 (Codex review of 1.6.5, A6, A7, A8, A12, A13): how a table test's name is read. A row's failure proves only the
// row the part names, only the table that alone could own it, and each declared test once; breaks.mjs takes the proof's own
// --base; the check before a run and the judgement after it fill a placeholder by the same rule, and quickly.
// The proof runs use a fake runner (a node script that prints vitest's lines), each in its own repository and state folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { partNames, titleMatches } from '../scripts/test-names.mjs';
import { survivors, caughtTests } from '../scripts/red-proof.mjs';
import { testSpans } from '../scripts/proof-record.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-fix-names-')));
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
const fails = (...names) => names.map((name) => ({ name: `${FILE} > ${name}`, kind: 'assert', why: 'AssertionError: no', runner: 'vitest' }));
const table = (title, rows = "['x']") => `it.each([${rows}])('${title}', (v) => { expect(run(v)).toBe(1); });`;
const plain = (title) => `it('${title}', () => { expect(run()).toBe(1); });`;
const spansOf = (...lines) => testSpans(lines.join('\n') + '\n', FILE);
// What the proof shows (the parts not seen failing) and what it saves (the titles it credits), for one part.
const shown = (part, failed, spans) => survivors([part], failed, [], spans);
const saved = (part, failed, spans) => caughtTests([part], failed, [], spans).map((t) => t.title);

test('[A6] a part that names the row "case 1" takes no credit from the failing row "case 10"', () => {
  for (const title of ['case %i', 'case %s', 'case $id', 'case ${id}']) {
    const spans = spansOf(table(title));
    assert.notDeepEqual(shown('case 1', fails('case 10'), spans), [], `${title}: only the row case 10 failed`);
    assert.deepEqual(saved('case 1', fails('case 10'), spans), [], `${title}: nothing is saved as caught`);
    assert.deepEqual(shown('case 1', fails('case 10', 'case 1'), spans), [], `${title}: its own row failed`);
    assert.deepEqual(saved('case 1', fails('case 10', 'case 1'), spans), [title]);
  }
  // The part's end falls inside a row's value in the middle of the title too.
  const picks = spansOf(table('count %i picks %s'));
  assert.notDeepEqual(shown('count 1 picks one', fails('count 1 picks one more'), picks), []);
  assert.deepEqual(shown('1 picks one', fails('count 11 picks one'), picks), ['1 picks one']);
});

test('[A6] a table whose whole title is a placeholder: its row "case 10" does not hold the part "case 1", its row "case 1" does', () => {
  const spans = spansOf(table('%s'));
  assert.deepEqual(shown('case 1', fails('case 10'), spans), ['case 1']);
  assert.deepEqual(shown('case 1', fails('case 1.5'), spans), ['case 1']);
  assert.deepEqual(shown('case 1', fails('case 1'), spans), []);
  assert.deepEqual(shown('a missing name', fails('refuses a missing name'), spans), [], 'whole words of the row, as before');
});

test('[A7] a passing table "case %i" takes no credit from a failing test "case backup": a number stands for a number', () => {
  const spans = spansOf(table('case %i'), plain('case backup'));
  assert.notDeepEqual(shown('case %i', fails('case backup'), spans), []);
  assert.deepEqual(saved('case %i', fails('case backup'), spans), []);
  for (const hole of ['%i', '%d', '%f', '%#', '%$', '%c']) {
    assert.equal(titleMatches(`case ${hole}`, new Set(['case backup'])), false, hole);
    assert.equal(partNames('case backup', `case ${hole}`), false, `${hole}: the check before the run reads it the same way`);
  }
  assert.equal(titleMatches('case %i', new Set(['case 1.5'])), false, '%i prints no fraction');
});

test('[A7] a failure whose name a plain test declares is that test\'s, never the row of a table the name fits', () => {
  const spans = spansOf(table('case %s'), plain('case backup'));
  assert.notDeepEqual(shown('case %s', fails('case backup'), spans), []);
  assert.deepEqual(saved('case %s', fails('case backup'), spans), []);
  assert.deepEqual(shown('case %s', fails('case backup', 'case restore'), spans), [], 'a row of its own failed');
  assert.deepEqual(saved('case backup', fails('case backup'), spans), ['case backup']);
});

test('[A7] a failure two tables could own proves neither, and the proof says which two', () => {
  const spans = spansOf(table('case %s'), table('case ${id}'));
  const left = shown('case %s', fails('case 7'), spans);
  assert.equal(left.length, 1);
  assert.match(left[0], /the failing "src\/page\.test\.ts > case 7" fits two declared tests, "case %s" and "case \$\{id\}"/);
  assert.deepEqual(saved('case %s', fails('case 7'), spans), []);
});

test('[A7 control] each number placeholder takes every number node\'s format prints there', () => {
  const values = [0, -0, 7, -12, 1.5, -2.25e-9, 1e21, 1.5e300, NaN, Infinity, -Infinity, 12345678901234567890n, '42', 'x'];
  for (const hole of ['%i', '%d', '%f', '%s', '%j', '%o', '%O']) {
    for (const v of values) {
      if (hole === '%j' && typeof v === 'bigint') continue; // JSON has no bigint
      const row = format(`case ${hole} ends`, v).toLowerCase();
      assert.equal(titleMatches(`case ${hole} ends`, new Set([row])), true, `${hole}: ${row}`);
      assert.equal(partNames(row, `case ${hole} ends`), true, `${hole}: ${row}, before the run`);
    }
  }
  assert.equal(titleMatches('row %# is %$', new Set(['row 0 is 1'])), true);
  assert.equal(titleMatches('a %cred word', new Set(['a red word'])), true);
  assert.equal(titleMatches('case %i of %i', new Set(['case 3 of %i'])), true, 'no value for it: printed as written');
});

test('[A13] an empty value: the real row title "case []" of "case [%s]" is named before the run as it is judged after it', () => {
  assert.equal(partNames('case []', 'case [%s]'), true);
  assert.equal(partNames('shows  twice', 'shows %s twice'), true);
  const spans = spansOf(table('case [%s]', "[''], ['a']"));
  assert.deepEqual(shown('case []', fails('case []'), spans), []);
  assert.deepEqual(saved('case []', fails('case []'), spans), ['case [%s]']);
  assert.notDeepEqual(shown('case []', fails('case [a]'), spans), []);
});

test('[A7] a long title with many placeholders is read in seconds, also against a long name that nearly fits', () => {
  const code = `const m = await import(${JSON.stringify(pathToFileURL(path.join(scripts, 'test-names.mjs')).href)});
    const title = 'rule ' + 'a%s'.repeat(40) + 'q z end', long = 'rule ' + 'a'.repeat(400) + ' z end', row = 'rule ' + 'a'.repeat(400) + 'q z end';
    const numbers = 'n ' + '%d'.repeat(30) + ' x';
    const seen = { fits: m.titleMatches(title, new Set([row])), near: m.titleMatches(title, new Set([long])), part: m.partNames(long, title),
      numbers: m.titleMatches(numbers, new Set(['n ' + '1'.repeat(400) + 'y x'])), row: m.rowNamed('a'.repeat(200) + 'q z', title, row) };
    console.log(JSON.stringify(seen));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  assert.equal(r.error?.code, undefined, 'the reading ended inside its 20 seconds');
  assert.equal(r.status, 0, said(r));
  assert.deepEqual(JSON.parse(r.stdout), { fits: true, near: false, part: false, numbers: false, row: true }, said(r));
});

// ---- Through the tools ----
const APP = 'module.exports = { ok: true };\n';
// A repository whose branch `task` adds the test file; the fake runner prints a failing line per name while app.cjs is broken.
function repoOf(env, testLines, names) {
  const repo = fresh('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  const lines = names.flatMap((name) => [` FAIL  ${FILE} > ${name}`, 'AssertionError: expected 1 to be 2']);
  fs.writeFileSync(path.join(repo, 'app.cjs'), APP);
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
function proof(repo, env, mustFail, extra = ['--then-green'], base = 'main') {
  const breaks = path.join(fresh('breaks'), 'breaks.json');
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'the rule off', file: 'app.cjs', find: 'ok: true', put: 'ok: false', mustFail: [mustFail] }]));
  return spawnSync(process.execPath, [path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--local', '--base', base, '--breaks', breaks, ...extra, '--', process.execPath, 'check.cjs'],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env });
}

test('[A8] a plain test titled "charges $5" is one declared test: its one failure is its proof', () => {
  const env = envOf();
  const { repo } = repoOf(env, [plain('charges $5')], ['charges $5']);
  const r = proof(repo, env, 'charges $5');
  assert.match(r.stdout, /BREAK ✓ the rule off: all 1 named test\(s\) fail/, said(r));
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/, said(r));
});

test('[A7] a test behind skipIf owns its own failure: a passing table its name fits is not proven by it', () => {
  const env = envOf();
  const { repo } = repoOf(env, [table('case %s'), "it.skipIf(process.env.CI)('case backup', () => { expect(run()).toBe(1); });"], ['case backup']);
  const r = proof(repo, env, 'case %s');
  assert.match(r.stdout, /BREAK ✗ the rule off/, said(r));
  assert.notEqual(r.status, 0, said(r));
});

const suites = ['create', 'update'].flatMap((s) => [`describe('${s}', () => {`, '  ' + table('rejects %s'), '});']);
test('[A7] one table title in two suites: the rows of one suite never prove the other', () => {
  const env = envOf();
  const { repo } = repoOf(env, suites, ['create > rejects a', 'create > rejects b']);
  const r = proof(repo, env, 'rejects %s');
  assert.match(r.stdout, /BREAK ✗ the rule off/, said(r));
  assert.notEqual(r.status, 0, said(r));
});

test('[A7 control] one table title in two suites: a failing row in each suite proves both', () => {
  const env = envOf();
  const { repo } = repoOf(env, suites, ['create > rejects a', 'update > rejects a']);
  const r = proof(repo, env, 'rejects %s');
  assert.match(r.stdout, /BREAK ✓ the rule off: all 1 named test\(s\) fail/, said(r));
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/, said(r));
});

const add = (repo, env, list, command, mustFail, extra) => spawnSync(process.execPath, [path.join(scripts, 'breaks.mjs'), command, '--breaks', list, '--repo', repo, '--file', 'app.cjs', '--line', '1',
  '--put', 'module.exports = {};', '--must-fail', mustFail, ...extra], { cwd: repo, encoding: 'utf8', windowsHide: true, env });

test('[A12] breaks.mjs add and replace take the proof\'s --base: a row title the plan check names is written', () => {
  const env = envOf();
  const { repo, git } = repoOf(env, [table('count %i picks')], []);
  // The integration branch already holds the test file: it changed since the proof's base, not since that branch.
  git('update-ref', 'refs/remotes/origin/staging', 'task');
  const plan = proof(repo, env, 'count 11 picks', ['--check-plan']);
  assert.match(plan.stdout, /^PLAN OK$/m, said(plan));
  const list = path.join(fresh('list'), 'breaks.json');
  const added = add(repo, env, list, 'add', 'count 11 picks', ['--base', 'main']);
  assert.equal(added.status, 0, said(added));
  const again = add(repo, env, list, 'replace', 'count 11 picks', ['--base', 'main', '--nth', '1']);
  assert.equal(again.status, 0, said(again));
  // Without --base the default stays (the integration branch), and the refusal names the way out.
  const usual = add(repo, env, list, 'add', 'count 12 picks', []);
  assert.equal(usual.status, 2, said(usual));
  assert.match(usual.stderr, /changed since origin\/staging .*give the same --base here/, said(usual));
  const lost = add(repo, env, list, 'add', 'count 12 picks', ['--base', 'no-such-ref']);
  assert.equal(lost.status, 2, said(lost));
  assert.match(lost.stderr, /No merge base with no-such-ref/, said(lost));
  assert.equal(JSON.parse(fs.readFileSync(list, 'utf8')).length, 1, 'no refused break was written');
});

test('[A13] add, the plan check and the proof give one answer to the row title of an empty value', () => {
  const env = envOf();
  const { repo, git } = repoOf(env, [table('case [%s]', "[''], ['a']")], ['case []']);
  git('update-ref', 'refs/remotes/origin/staging', 'main');
  const added = add(repo, env, path.join(fresh('list'), 'breaks.json'), 'add', 'case []', []);
  assert.equal(added.status, 0, said(added));
  const plan = proof(repo, env, 'case []', ['--check-plan']);
  assert.match(plan.stdout, /^PLAN OK$/m, said(plan));
  const run = proof(repo, env, 'case []');
  assert.match(run.stdout, /RED-PROOF: PROVED ✓/, said(run));
});
