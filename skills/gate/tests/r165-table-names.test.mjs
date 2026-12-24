import './safe-env.mjs';
// 2026-12-21 (owner, 1.6.5 item 8): "One reading of a test's name ... a table test named in mustFail by its template title
// or by a row's real title gets the same answer from `breaks.mjs add`, `red-proof.mjs --check-plan` and the proof's own
// judgement, before any run; one shared pattern." From a trial: the page proof ran four times in five minutes and the
// session rewrote its `it.each` tests as plain tests to get through. The titles below are the trial's own shapes:
//   "[C10] count %i picks %s" named by "count 11 picks tasksMany" (a row's title): "names no test" before any run;
//   "[C3] the card has no roster button in %s" named by "the card has no roster button in en": its "nothing happens"
//     check was "named by no caught break";
//   "[C12] the %s tour copy no longer mentions the roster button" named by its template title: named before the run,
//     "not seen failing" after it.
// Fake runner output (a node script that prints vitest's lines), each test's own repository and state folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// A namespace import: on the code before this change the new names are missing, and each test fails by its assertion.
import * as names from '../scripts/test-names.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const redProof = path.join(here, '..', 'scripts', 'red-proof.mjs');
const breaksTool = path.join(here, '..', 'scripts', 'breaks.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-names-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
function envOf() {
  const tmp = fresh('tmp');
  return Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'),
    TMPDIR: tmp, TMP: tmp, TEMP: tmp }).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
}

const ROSTER = '[C3] the card has no roster button in %s';
const COUNT = '[C10] count %i picks %s';
const TOUR = '[C12] the %s tour copy no longer mentions the roster button';
const PAGE_TEST = [
  "import { it, expect } from 'vitest';",
  "const app = require('../app.cjs');",
  'it.each([',
  '  [1, \'tasksOne\'],',
  '  [11, \'tasksMany\'],',
  `])('${COUNT}', (count, key) => {`,
  '  expect(app.word(count)).toBe(key);',
  '});',
  "it.each([['en'], ['ar']])('" + ROSTER + "', (lang) => {",
  // Joined at run time, so the "nothing happens" scan of this test file does not take the fixture's line for its own.
  '  expect(app.roster(lang)).' + ['toBe', 'Null'].join('') + '();',
  '});',
  "it.each([['en'], ['ar']])('" + TOUR + "', (lang) => {",
  '  expect(app.tour(lang)).toBe(\'click the card\');',
  '});',
  '',
].join('\n');
const APP_FIXED = "module.exports = { word: (n) => (n === 1 ? 'tasksOne' : 'tasksMany'), roster: () => null, tour: () => 'click the card' };\n";
// The fake runner: vitest's lines for each row that fails on app.cjs as it is in the run's folder.
const CHECK = [
  "const app = require('./app.cjs');",
  'const out = [];',
  `if (app.word(11) !== 'tasksMany') out.push(' FAIL  src/page.test.ts > ${COUNT.replace('%i', '11').replace('%s', 'tasksMany')}', 'AssertionError: expected 1 to be 2');`,
  `for (const lang of ['en', 'ar']) if (app.roster(lang) !== null) out.push(' FAIL  src/page.test.ts > ${ROSTER.replace('%s', "' + lang + '")}', 'AssertionError: expected [] to be null');`,
  `for (const lang of ['en', 'ar']) if (app.tour(lang) !== 'click the card') out.push(' FAIL  src/page.test.ts > ${TOUR.replace('%s', "' + lang + '")}', 'AssertionError: expected 1 to be 2');`,
  "if (out.length) { console.log(out.join('\\n')); process.exit(1); }",
  "console.log(' Test Files  1 passed (1)');",
  '',
].join('\n');

function repoOf(env) {
  const repo = fresh('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(repo, 'app.cjs'), "module.exports = { word: () => 'tasksMany', roster: () => [], tour: () => 'open roster' };\n");
  fs.writeFileSync(path.join(repo, 'check.cjs'), CHECK);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.memoryFloor', '0');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'app.cjs'), APP_FIXED);
  fs.writeFileSync(path.join(repo, 'src', 'page.test.ts'), PAGE_TEST);
  git('add', '--all'); git('commit', '-qm', 'fix');
  return { repo, git };
}
const breakOf = (name, find, put, mustFail) => ({ name, file: 'app.cjs', find, put, mustFail: [mustFail] });
const BREAKS = [
  breakOf('11 takes the one word', "n === 1 ? 'tasksOne'", "n === 1 || n === 11 ? 'tasksOne'", 'count 11 picks tasksMany'),
  breakOf('roster word back on the card', 'roster: () => null', "roster: () => ['Roster']", 'the card has no roster button in en'),
  breakOf('tour copy names the roster button', "tour: () => 'click the card'", "tour: () => 'open roster'", TOUR),
];
const said = (r) => r.stdout + r.stderr;
const proof = (repo, breaksFile, env, extra = []) => spawnSync(process.execPath, [redProof, '--repo', repo, '--local', '--base', 'main', '--breaks', breaksFile, ...extra,
  '--', process.execPath, 'check.cjs'], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env });

test('[1.6.5 item 8] one placeholder pattern, and a part names a table test by its template title or by a row\'s title', () => {
  assert.equal(typeof names.partNames, 'function', 'test-names.mjs reads a mustFail part against a title');
  assert.ok(names.PLACEHOLDER instanceof RegExp, 'test-names.mjs holds the one placeholder pattern');
  // vitest and jest: %s %d %i %f %j %o %O %c %p %# %$, %% (a written %), $name / $a.b / $0 of a row, ${...} of a template.
  for (const t of ['a %s', 'a %d', 'a %i', 'a %f', 'a %j', 'a %o', 'a %O', 'a %c', 'a %p', 'a %#', 'a %$', 'a %%', 'a $name', 'a $a.b', 'a $0', 'a ${x}']) {
    assert.equal(names.hasPlaceholder(t), true, t);
  }
  assert.equal(names.hasPlaceholder('plain words'), false);
  // The trial's parts, each against its table test's title.
  assert.equal(names.partNames('count 11 picks tasksMany', COUNT), true);
  assert.equal(names.partNames('the card has no roster button in en', ROSTER), true);
  assert.equal(names.partNames('the en tour copy no longer mentions the roster button', TOUR), true);
  assert.equal(names.partNames(TOUR, TOUR), true, 'the template title as written');
  assert.equal(names.partNames('the card has no roster button in', ROSTER), true, 'words of the written title');
  // A part that stops inside a row's value, or holds no written word of the title, names nothing.
  assert.equal(names.partNames('count 11', COUNT), false);
  assert.equal(names.partNames('anything', '%s works'), false);
  assert.equal(names.partNames('the en tour copy mentions', TOUR), false);
  assert.equal(names.titleMatches(TOUR, new Set(['[c12] the ar tour copy no longer mentions the roster button'])), true);
});

test('[1.6.5 item 8] --check-plan names a table test by a row\'s title, and counts its "nothing happens" check proven', () => {
  const env = envOf();
  const { repo } = repoOf(env);
  const breaksFile = path.join(fresh('breaks'), 'breaks.json');
  fs.writeFileSync(breaksFile, JSON.stringify(BREAKS));
  const r = proof(repo, breaksFile, env, ['--check-plan']);
  assert.doesNotMatch(r.stdout, /BREAK UNNAMED/, said(r));
  assert.doesNotMatch(r.stdout, /UNPROVEN/, said(r));
  assert.match(r.stdout, /^PLAN OK$/m, said(r));
  assert.equal(r.status, 0, said(r));
});

test('[1.6.5 item 8] the proof catches each break whose part names a table test by its template or a row\'s title', () => {
  const env = envOf();
  const { repo } = repoOf(env);
  const breaksFile = path.join(fresh('breaks'), 'breaks.json');
  fs.writeFileSync(breaksFile, JSON.stringify(BREAKS));
  const r = proof(repo, breaksFile, env, ['--then-green', '--parallel', '2']);
  for (const b of BREAKS) assert.match(r.stdout, new RegExp(`BREAK ✓ ${b.name.replace(/[[\]()]/g, '\\$&')}: all 1 named test\\(s\\) fail`), said(r));
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/, said(r));
  assert.equal(r.status, 0, said(r));
});

test('[1.6.5 item 8] breaks.mjs add gives the answer --check-plan gives: a row\'s title names, words of no test are refused', () => {
  const env = envOf();
  const { repo, git } = repoOf(env);
  // The base the tools compare with (origin/<sanad.integration or staging>).
  git('update-ref', 'refs/remotes/origin/staging', 'main');
  const breaksFile = path.join(fresh('breaks'), 'breaks.json');
  const add = (mustFail) => spawnSync(process.execPath, [breaksTool, 'add', '--breaks', breaksFile, '--repo', repo, '--file', 'app.cjs', '--line', '1', '--put', 'module.exports = {};', '--must-fail', mustFail],
    { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  const row = add('count 11 picks tasksMany');
  assert.equal(row.status, 0, said(row));
  const none = add('a title no test has');
  assert.equal(none.status, 2, said(none));
  assert.match(none.stderr, /BREAKS: --must-fail "a title no test has" names no test/, said(none));
  assert.match(none.stderr, /red-proof refuses it the same way \(BREAK UNNAMED\)/, said(none));
  assert.equal(JSON.parse(fs.readFileSync(breaksFile, 'utf8')).length, 1, 'the refused break was not written');
  // The same words, as red-proof reads them before any run (with the roster break, so the "nothing happens" check of the
  // roster test is named and the plan check reaches the name check).
  fs.writeFileSync(breaksFile, JSON.stringify([BREAKS[1], breakOf('x', "tour: () => 'click the card'", 'tour: () => 1', 'a title no test has')]));
  const plan = proof(repo, breaksFile, env, ['--check-plan']);
  assert.match(plan.stdout, /BREAK UNNAMED ✗ x: mustFail part "a title no test has" names no test/, said(plan));
});
