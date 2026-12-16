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
import { ciGreen, readCi } from '../scripts/review-level.mjs';

test.after(cleanRoots);
const here = path.dirname(fileURLToPath(import.meta.url));
const head = 'a'.repeat(40);
const run = (o = {}) => ({ name: 'tests (ubuntu)', head_sha: head, status: 'completed', conclusion: 'success', html_url: 'https://github.com/o/r/actions/runs/1/job/2', ...o });
const suite = (o = {}) => ({ id: 7, app: { slug: 'github-actions' }, head_sha: head, status: 'completed', conclusion: 'success', ...o });

test('family 45 (Q20): a finished planning job is no proof while its workflow run still makes and runs the test jobs', () => {
  const plan = run({ name: 'plan test partitions' });
  assert.equal(ciGreen({ head, checkSuites: [suite()], checkRuns: [plan] }).green, true, 'the whole run finished: green');
  const g = ciGreen({ head, checkSuites: [suite({ status: 'in_progress', conclusion: null })], checkRuns: [plan] });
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
  try { return { ci: readCi({ head, gh: 'o/r', api }), asked }; } finally { process.env.PATH = was; }
}
const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));

test('family 45 (Q22): every page is read; the 101st status that failed is seen; a short page before the count is not sure', () => {
  const suites = { total_count: 1, check_suites: [suite()] };
  const runs = { total_count: 1, check_runs: [run()] };
  const ok = readWith({ 'check-suites': [suites], 'check-runs': [runs], status: [{ total_count: 0, statuses: [] }] });
  assert.equal(ok.ci.green, true, ok.ci.why);
  const statuses = many(100, (i) => ({ context: `ci/${i}`, state: 'success' }));
  const failed = readWith({ 'check-suites': [suites], 'check-runs': [runs], status: [{ total_count: 101, statuses }, { total_count: 101, statuses: [{ context: 'ci/last', state: 'failure' }] }] });
  assert.equal(failed.ci.green, false);
  assert.match(failed.ci.why, /ci\/last/);
  const short = readWith({ 'check-suites': [suites], 'check-runs': [{ total_count: 150, check_runs: many(100, () => run()) }, { total_count: 150, check_runs: [] }], status: [{ total_count: 0, statuses: [] }] });
  assert.equal(short.ci.green, false, 'GitHub counted 150 check runs and gave 100');
  const noCount = readWith({ 'check-suites': [{ check_suites: [suite()] }], 'check-runs': [runs], status: [{ total_count: 0, statuses: [] }] });
  assert.equal(noCount.ci.green, false, 'a page with no count is not known to be the last');
});

test('family 45 (Q21): a saved CI file is no record: the plan never reads one', () => {
  const r = makeRepo('f45-file', { 'src/a.js': codeText(3), 'src/a.test.js': "import './a.js';\n" });
  const at = r.write({ 'src/a.js': codeText(4) });
  const file = path.join(tempRoot('f45-ci'), 'ci.json');
  fs.writeFileSync(file, JSON.stringify({ check_runs: [run({ head_sha: at })], statuses: [] }));
  const out = spawnSync(process.execPath, [path.join(here, '..', 'scripts', 'review-level.mjs'), 'plan', '--repo', r.repo, '--from', r.first, '--at', at, '--ci-json', file], { env: gitEnv(), encoding: 'utf8', windowsHide: true });
  assert.doesNotMatch(out.stdout, /CI passed/, out.stdout + out.stderr);
});
