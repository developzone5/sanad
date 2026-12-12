// 2026-12-08 (owner, last fix part 2, C6; test 11 problem 12): "The PR text says 'left to CI' for a side only when the
// repo's CI really runs that side's suite. Where it does not, a Small task runs that side's suite once and the text says so."
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main, readFacts, evidenceBlock, ciRunsSuite } from '../scripts/sanad.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-last2-ci-'));
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
function fixture(workflows = {}) {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'web'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'Api'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'web', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'Api', 'b.cs'), 'class B {}\n');
  if (Object.keys(workflows).length) fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });
  for (const [n, t] of Object.entries(workflows)) fs.writeFileSync(path.join(repo, '.github', 'workflows', n), t);
  gitIn(repo, 'init', '-q', '-b', 'base');
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const fx = { dir, repo, notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
  process.env.SANAD_STATE_DIR = fx.state;
  return fx;
}
async function start(fx) {
  const lines = [];
  const status = await main(['start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'base', '--suite', 'npx vitest run', '--side', 'page', '--cwd', 'web', '--fix-files', 'web/a.ts', '--', 'npx', 'vitest', 'run', 'a.test.ts'], (l) => lines.push(l));
  assert.equal(status, 0, lines.join('\n'));
  fs.writeFileSync(path.join(fx.notes, 'size.txt'), 'small\n');
  fs.writeFileSync(path.join(fx.repo, 'web', 'a.ts'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix(a): two');
}
const BACKEND_ONLY = `name: CI
on:
  pull_request:
    branches: [staging]
jobs:
  build-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Test
        run: dotnet test Api/Api.sln -c Release
`;
const FRONTEND_JOB = `name: Web
on: [push, pull_request]
jobs:
  web:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: web
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - name: Tests
        run: |
          npx vitest run
`;

test('C6: the CI files say which folders CI runs tests in; what cannot be told is not run by CI', () => {
  const fx = fixture({ 'ci.yml': BACKEND_ONLY,
    'cd.yml': 'on:\n  push:\njobs:\n  e2e:\n    steps:\n      - run: cd tools && npm test\n',
    'nightly.yml': 'on:\n  schedule:\n    - cron: "0 0 * * *"\njobs:\n  web:\n    steps:\n      - run: npm test\n        working-directory: nightly\n',
    'expr.yml': 'on: pull_request\njobs:\n  any:\n    steps:\n      - run: npm test\n        working-directory: ${{ matrix.dir }}\n' });
  assert.equal(ciRunsSuite(fx.repo, 'Api', 'origin/staging').runs, true, 'a test command at the top naming the folder');
  assert.equal(ciRunsSuite(fx.repo, 'tools').runs, true, 'cd <folder> before the test command');
  assert.equal(ciRunsSuite(fx.repo, 'web').runs, false, 'no job runs tests in web');
  assert.match(ciRunsSuite(fx.repo, 'web').why, /no CI job in \.github\/workflows runs a test command in web/);
  assert.equal(ciRunsSuite(fx.repo, 'nightly').runs, false, 'a schedule-only workflow never runs on the PR');
  assert.equal(ciRunsSuite(fixture().repo, 'web').runs, false, 'no CI files');
  assert.equal(ciRunsSuite(fixture({ 'web.yml': FRONTEND_JOB }).repo, path.join('web')).runs, true, 'the job\'s working-directory');
});

// Review by Codex (2026-12-08): a workflow that runs only on a push to main, or a pull request into another branch, runs
// nothing on the task's PR; a test command naming one test file or a filter runs part of the suite only.
test('C6: CI counts only when it runs on the task\'s PR, and only a whole-suite command counts', () => {
  const job = (on, run = 'npx vitest run') => `${on}\njobs:\n  web:\n    steps:\n      - run: ${run}\n        working-directory: web\n`;
  const runs = (on, base, run) => ciRunsSuite(fixture({ 'w.yml': job(on, run) }).repo, 'web', base).runs;
  assert.equal(runs('on:\n  push:\n    branches: [main]', 'origin/staging'), false, 'a push only to main');
  assert.equal(runs('on:\n  push:', 'origin/staging'), true, 'a push to any branch runs on the feature branch');
  assert.equal(runs('on:\n  pull_request:\n    branches: [main]', 'origin/staging'), false, 'a PR into main only');
  assert.equal(runs('on:\n  pull_request:\n    branches: [main, staging]', 'origin/staging'), true, 'a PR into staging');
  assert.equal(runs('on:\n  pull_request:\n    branches:\n      - staging', 'staging'), true, 'the list form');
  assert.equal(runs('on:\n  pull_request:\n    branches: [staging]', ''), false, 'a branch filter with no known base');
  assert.equal(runs('on:\n  pull_request:\n    branches-ignore: [staging]', 'origin/staging'), false, 'the base ignored');
  assert.equal(runs('on: pull_request', 'origin/staging', 'npx vitest run smoke.test.ts'), false, 'one test file');
  assert.equal(runs('on: pull_request', 'origin/staging', 'npx vitest run -t smoke'), false, 'a name filter');
  assert.equal(runs('on: pull_request', 'origin/staging', 'npm test'), true, 'the whole suite');
});

test('C6: Small with no CI job for the page side: the suite is due here, and the PR text never says left to CI', async () => {
  const fx = fixture({ 'ci.yml': BACKEND_ONLY });
  await start(fx);
  const f = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.equal(f.lane, 'small');
  assert.equal(f.suite.ci, '', 'not left to CI');
  assert.equal(f.suite.done, false, 'the suite step is due');
  f.trustedFacts = { size: 'small', receipt: null };
  const none = evidenceBlock(f).find((l) => l.startsWith('- Suite:'));
  assert.match(none, /^- Suite: NOT RUN on this tree — the repo's CI does not run the suite of page \(no CI job in \.github\/workflows runs a test command in web\)/);
  f.trustedFacts = { size: 'small', receipt: { runId: 'run-7' } };
  const ran = evidenceBlock(f).find((l) => l.startsWith('- Suite:'));
  assert.match(ran, /^- Suite: full suite: run once here \(receipt run-7\) — the repo's CI does not run the suite of page/);
  assert.doesNotMatch(evidenceBlock(f).join('\n'), /left to CI/);
});

test('C6: Small with a CI job for the page side: the suite is left to CI, as before', async () => {
  const fx = fixture({ 'web.yml': FRONTEND_JOB });
  // 2026-12-12 (Codex re-check PR 110 N1): CI covers the suite only in the folder the suite runs in here; web's package.json
  // makes web that folder.
  fs.writeFileSync(path.join(fx.repo, 'web', 'package.json'), '{}\n'); gitIn(fx.repo, 'add', 'web/package.json'); gitIn(fx.repo, 'commit', '-q', '-m', 'web package');
  await start(fx);
  const f = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.match(f.suite.ci, /the PR's CI checks/);
  f.trustedFacts = { size: 'small', receipt: null };
  assert.match(evidenceBlock(f).find((l) => l.startsWith('- Suite:')), /^- Suite: left to CI: /);
});
