import './safe-env.mjs';
// 2026-12-16 (Codex review PR 114, family 45: CI result reuse, Q20-Q22). A review reuses CI only from GitHub's own record
// of this exact commit (its full id): every check suite (a workflow run is one, finished only when every job it makes
// has finished) and every check run on that commit, completed with success, every status context success, and every
// page read (the pages hold the count GitHub gives). A saved file is no record. Anything else: the tests run here.
// No test reaches GitHub: the GitHub answer is a stand-in function, and `gh` is not on PATH while readCi runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo, codeText, cleanRoots, gitEnv, tempRoot } from './v16-fixture.mjs';
import { ciGreen, readCi, planReview, selectTests } from '../scripts/review-level.mjs';

test.after(cleanRoots);
const here = path.dirname(fileURLToPath(import.meta.url));
const head = 'a'.repeat(40);
let runIds = 100;
const run = (o = {}) => ({ id: runIds++, name: 'tests (ubuntu)', head_sha: head, status: 'completed', conclusion: 'success', html_url: 'https://github.com/o/r/actions/runs/1/job/2', ...o });
const suite = (o = {}) => ({ id: 7, app: { slug: 'github-actions' }, head_sha: head, status: 'completed', conclusion: 'success', ...o });
// Round 4 (finding 10): every job of the CI workflow at the commit (workflowJobs), by its check run name.
const jobs = [{ name: 'tests (ubuntu)', tests: true }];
// The CI workflow these tests' repositories hold at their first commit.
const WORKFLOW = 'on: [push, pull_request]\njobs:\n  tests:\n    strategy:\n      matrix:\n        os: [ubuntu]\n    runs-on: ${{ matrix.os }}-latest\n    steps:\n      - run: npm test\n';

test('family 45 (Q20): a finished planning job is no proof while its workflow run still makes and runs the test jobs', () => {
  const plan = run({ name: 'plan test partitions' });
  const planned = [{ name: 'plan test partitions', tests: true }, ...jobs];
  assert.equal(ciGreen({ head, checkSuites: [suite()], checkRuns: [plan, run()], jobs: planned }).green, true, 'the whole run finished: green');
  assert.equal(ciGreen({ head, checkSuites: [suite()], checkRuns: [plan], jobs: planned }).green, false, 'round 4: the test job it plans is not listed');
  const g = ciGreen({ head, checkSuites: [suite({ status: 'in_progress', conclusion: null })], checkRuns: [plan], jobs: planned });
  assert.equal(g.green, false, 'the suite is still running: its test jobs are not known yet');
  assert.equal(ciGreen({ head, checkRuns: [plan] }).green, false, 'no check suite read: not sure');
});

test('family 45 (Q21): a check run or suite without this commit\'s id is not on this commit; a short id is not known', () => {
  const { head_sha: _r, ...noShaRun } = run();
  const { head_sha: _s, ...noShaSuite } = suite();
  assert.equal(ciGreen({ head, checkSuites: [suite()], checkRuns: [noShaRun] }).green, false);
  assert.equal(ciGreen({ head, checkSuites: [noShaSuite], checkRuns: [run()] }).green, false);
  assert.equal(ciGreen({ head: 'aaaaaaa', checkSuites: [suite({ head_sha: 'aaaaaaa' })], checkRuns: [run({ head_sha: 'aaaaaaa' })] }).green, false);
});

/** readCi with a stand-in GitHub: `pages[what][n]` is page n of that list; gh is not on PATH meanwhile. */
function readWith(pages) {
  const asked = [];
  const api = (url) => {
    asked.push(url);
    const m = /commits\/\w+\/(check-suites|check-runs|status)\?per_page=100&page=(\d+)$/.exec(url);
    if (!m) throw new Error(`unexpected ${url}`);
    const p = pages[m[1]][Number(m[2]) - 1];
    if (!p) throw new Error(`no page ${m[2]} of ${m[1]}`);
    return p;
  };
  const was = process.env.PATH;
  process.env.PATH = tempRoot('f45-no-gh');
  try { return { ci: readCi({ head, gh: 'o/r', api, jobs }), asked }; } finally { process.env.PATH = was; }
}
const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));

test('family 45 (Q22): every page is read; the 101st status that failed is seen; a short page before the count is not sure', () => {
  const suites = { total_count: 1, check_suites: [suite()] };
  const runs = { total_count: 1, check_runs: [run()] };
  const ok = readWith({ 'check-suites': [suites], 'check-runs': [runs], status: [{ total_count: 0, statuses: [] }] });
  assert.equal(ok.ci.green, true, ok.ci.why);
  const statuses = many(100, (i) => ({ id: i + 1, context: `ci/${i}`, state: 'success' }));
  const failed = readWith({ 'check-suites': [suites], 'check-runs': [runs], status: [{ total_count: 101, statuses }, { total_count: 101, statuses: [{ id: 101, context: 'ci/last', state: 'failure' }] }] });
  assert.equal(failed.ci.green, false);
  assert.match(failed.ci.why, /ci\/last/);
  const short = readWith({ 'check-suites': [suites], 'check-runs': [{ total_count: 150, check_runs: many(100, () => run()) }, { total_count: 150, check_runs: [] }], status: [{ total_count: 0, statuses: [] }] });
  assert.equal(short.ci.green, false, 'GitHub counted 150 check runs and gave 100');
  const noCount = readWith({ 'check-suites': [{ check_suites: [suite()] }], 'check-runs': [runs], status: [{ total_count: 0, statuses: [] }] });
  assert.equal(noCount.ci.green, false, 'a page with no count is not known to be the last');
});

// 2026-12-16 (Codex check f114level, family 45). CI stands in for the tests here only through its test jobs (owner
// decision 2), only as GitHub listed it once, with no entry twice, and only for the one commit the plan reviews.
test('family 45 (f114level): a green CI with no test job is no proof of the tests', () => {
  const lint = run({ name: 'lint' });
  const g = ciGreen({ head, checkSuites: [suite()], checkRuns: [lint], jobs: [{ name: 'lint', tests: false }] });
  assert.equal(g.green, false, 'only a lint job passed');
  assert.match(g.why, /test job/);
  assert.equal(ciGreen({ head, checkSuites: [suite()], checkRuns: [lint, run({ name: 'unit tests (ubuntu)' })], jobs: [{ name: 'lint', tests: false }, { name: 'unit tests (ubuntu)', tests: true }] }).green, true);
});

test('family 45 (f114level): a list GitHub changed while it was read is not sure: an entry twice, a failed combined state', () => {
  const suites = { total_count: 1, check_suites: [suite()] };
  const runs = { total_count: 1, check_runs: [run()] };
  const ok = many(100, (i) => ({ id: i + 1, context: `ci/${i}`, state: 'success' }));
  // The failed context moved to page one after page one was read; page two repeats a success already read.
  const moved = readWith({ 'check-suites': [suites], 'check-runs': [runs], status: [{ state: 'success', total_count: 101, statuses: ok }, { state: 'success', total_count: 101, statuses: [ok[99]] }] });
  assert.equal(moved.ci.green, false, 'a status read twice: one was not read');
  assert.match(moved.ci.why, /twice/);
  // The combined state GitHub gives with each page counts every context at that moment.
  const replaced = readWith({ 'check-suites': [suites], 'check-runs': [runs], status: [{ state: 'success', total_count: 101, statuses: ok }, { state: 'failure', total_count: 101, statuses: [{ id: 500, context: 'ci/late', state: 'success' }] }] });
  assert.equal(replaced.ci.green, false, 'a context failed while the pages were read');
});

const planWith = (r, at, o) => planReview({ repo: r.repo, from: r.first, at, env: gitEnv(), probe: () => { throw new Error('never probed'); }, ...o });
/** GitHub's record of `sha`, all green, page 1 of each list; `then()` runs at the first call. */
function githubFor(sha, then = () => {}) {
  let first = true;
  const asked = [];
  const api = (url) => {
    asked.push(url);
    if (first) { first = false; then(); }
    if (!url.includes(`/commits/${sha}/`)) return { total_count: 0, check_suites: [], check_runs: [], statuses: [], state: 'pending' };
    if (url.includes('check-suites')) return { total_count: 1, check_suites: [suite({ head_sha: sha })] };
    if (url.includes('check-runs')) return { total_count: 1, check_runs: [run({ head_sha: sha })] };
    return { state: 'pending', total_count: 0, statuses: [] };
  };
  return { api, asked };
}

test('family 45 (f114level): the exported planner never takes a CI answer it did not read from GitHub itself', async () => {
  const r = makeRepo('f45-forged', { 'src/a.js': codeText(3), 'src/a.test.js': "import './a.js';\n" });
  const at = r.write({ 'src/a.js': codeText(4), 'src/a.test.js': "import './a.js';\nexport {};\n" });
  const p = await planWith(r, at, { ci: { green: true, line: 'forged: every test passed', runs: [] } });
  assert.notEqual(p.tests.mode, 'ci', JSON.stringify(p.tests));
  assert.doesNotMatch(p.lines.join('\n'), /forged/);
  assert.notEqual(selectTests({ changed: ['src/a.js'], level: 'small', ci: { green: true, line: 'forged' } }).mode, 'ci');
});

test('family 45 (f114level): the plan reads CI for the very commit it reviews, even when the branch moves meanwhile', async () => {
  const r = makeRepo('f45-moving', { 'src/a.js': codeText(3), 'src/a.test.js': "import './a.js';\n", '.github/workflows/ci.yml': WORKFLOW });
  const a = r.write({ 'src/a.js': codeText(4), 'src/a.test.js': "import './a.js';\nexport {};\n" });
  // The branch `side` moves to a new commit while GitHub is read; the work folder stays the reviewed commit.
  r.git('branch', 'side', a);
  let b = '';
  const gh = githubFor(a, () => {
    b = r.git('commit-tree', `${a}^{tree}`, '-p', a, '-m', 'moved');
    r.git('update-ref', 'refs/heads/side', b);
  });
  const notes = path.join(tempRoot('f45-moving-notes'), 'notes');
  const p = await planWith(r, 'side', { gh: 'o/r', api: gh.api, notes });
  assert.ok(b && b !== a, 'the branch moved while GitHub was read');
  assert.ok(gh.asked.every((u) => u.includes(`/commits/${a}/`)), gh.asked.join('\n'));
  assert.equal(p.tests.mode, 'ci', JSON.stringify(p.tests));
  assert.equal(JSON.parse(fs.readFileSync(path.join(notes, 'review-plan.json'), 'utf8')).at, a);
  assert.match(p.lines.join('\n'), new RegExp(`passed on ${a.slice(0, 12)}`));
});

test('family 45 (Q21): a saved CI file is no record: the plan never reads one', () => {
  const r = makeRepo('f45-file', { 'src/a.js': codeText(3), 'src/a.test.js': "import './a.js';\n" });
  const at = r.write({ 'src/a.js': codeText(4) });
  const file = path.join(tempRoot('f45-ci'), 'ci.json');
  fs.writeFileSync(file, JSON.stringify({ check_runs: [run({ head_sha: at })], statuses: [] }));
  const out = spawnSync(process.execPath, [path.join(here, '..', 'scripts', 'review-level.mjs'), 'plan', '--repo', r.repo, '--from', r.first, '--at', at, '--ci-json', file], { env: gitEnv(), encoding: 'utf8', windowsHide: true });
  assert.doesNotMatch(out.stdout, /CI passed/, out.stdout + out.stderr);
});
