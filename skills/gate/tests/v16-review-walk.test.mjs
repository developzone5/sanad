// 2026-12-15 (owner, 1.6.0, Checking): "Walk tests: a small, a medium and a full review from the request to the Slack reply
// text, showing the level, where the tests ran, and the five-line reply."
// Each walk is one review as the bot runs it, on a real git repository of the test's own: the plan (review-level.mjs plan:
// level, reviewers, tests, place), the services (review-services.mjs, with a docker of the test's own), the heavy run
// (review-place.mjs runAtPlace, with the heavy-job lock of the test's own), the stages with their times (review-reply.mjs),
// the findings (pr-findings.mjs), and the reply. No ssh, no docker, no network: the second PC's answer and docker are
// stand-ins; the bot setting is written by the real switch hook into the test's own state folder. No clock is read.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { planReview } from '../scripts/review-level.mjs';
import { runAtPlace } from '../scripts/review-place.mjs';
import { servicesUp, servicesDown } from '../scripts/review-services.mjs';
import * as reply from '../scripts/review-reply.mjs';
import * as findings from '../scripts/pr-findings.mjs';
import { tempRoot, cleanRoots, makeRepo, codeText, gitEnv } from './v16-fixture.mjs';
import { fakeDocker } from './v16-fix-fake-docker.mjs';
import { ran, passedRun } from './v16-fix-plan-record.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const switchHook = createRequire(import.meta.url)(path.join(here, '..', '..', '..', 'hooks', 'sanad-switch.js'));
test.after(cleanRoots);
const MIN = 60000;
const BOT = { ORCA_BOT_TOOLS_TOKEN: 'bot-run-key' };

/** The environment of the bot session: its own state folder (where the owner's setting lives) and Claude settings folder. */
function botEnv({ allowed }) {
  const dir = tempRoot('v16-walk-state');
  const state = path.join(dir, 'state'), claude = path.join(dir, 'claude');
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(claude, { recursive: true });
  const env = gitEnv({ SANAD_STATE_DIR: state, CLAUDE_CONFIG_DIR: claude, SANAD_SUITES: '' });
  if (allowed) switchHook.answer({ hook_event_name: 'UserPromptSubmit', prompt: 'The bot may use the second PC.', session_id: 'owner-session', cwd: dir }, env);
  return { ...env, ...BOT };
}
// 2026-12-16 (Codex review of PR 114, families 40, 50-52): docker is v16-fix-fake-docker.mjs (ids in docker's own shape,
// by label; every call kept as { argv, input, cwd }); the compose file is the reviewed commit's; the second PC's host is
// the real second-PC check's answer for the walk's own environment, never a name the walk passes.
const COMPOSE = 'services:\n  db:\n    image: postgres:16\n  cache:\n    image: redis:7\n';

/** One review, from the request to the reply. Returns what the bot would post and what ran where. */
async function walk({ repo, from, at, env, probe, gh = '', api, stages, add }) {
  const notes = path.join(tempRoot('v16-walk-notes'), 'notes');
  // 1. The plan: level, reviewers, tests and place, chosen by the tools from the diff (CI read from GitHub's stand-in).
  const plan = await planReview({ repo, from, at, gh, api, env, probe, notes });
  // 2. The services, where the place says, under this review's own name; removed by id at the end.
  const docker = fakeDocker();
  const up = servicesUp({ notes, id: `pr-${at.slice(0, 7)}`, repo, file: 'docker-compose.yml', place: plan.place, env, run: docker.run });
  // 3. The heavy run: on this PC under the lock and the core limit, or refused here when the second PC is in use.
  const held = [];
  const said = [];
  const runEnv = { ...env };
  const code = await runAtPlace(plan.place, ['npm', 'test'], { say: (l) => said.push(l), env: runEnv, runHeld: (words, o) => { held.push({ words, tool: o.tool, suites: runEnv.SANAD_SUITES }); return 0; } });
  // 4. The stages, with fixed times, and the findings.
  // Round 3 (family 46): a stage ends by the id its start printed.
  for (const [name, kind, from_, to, status] of stages) {
    if (to === null) reply.stageStart(notes, name, kind, from_ * MIN);
    else ran(reply, notes, name, kind, from_ * MIN, to * MIN, status || 'done');
    // Round 4 (finding 3): the tests stage ran its tests through evidence.mjs, which saved their passed receipt.
    if (kind === 'tests' && to !== null && !status) passedRun(notes, repo, at);
  }
  const file = path.join(notes, `findings-${at}.json`);
  for (const a of add) findings.main(['add', '--file', file, ...a]);
  const down = servicesDown({ notes, id: `pr-${at.slice(0, 7)}`, repo, env, run: docker.run });
  // 5. The reply, as the bot posts it.
  const out = reply.main(['reply', '--notes', notes, '--findings', file]);
  const report = fs.readFileSync(path.join(notes, 'review-report.md'), 'utf8');
  return { plan, up, down, docker, held, said, code, out, lines: out.out.split('\n'), report };
}
const noPath = (lines) => { for (const l of lines) assert.doesNotMatch(l, /[\\/]|\.(?:js|ts|mjs|json|yml)\b|:\d+/, l); };

test('walk: a small review — one reviewer, the touched tests, on this PC (no second PC is set)', async () => {
  const r = makeRepo('walk-small', { 'src/cart.js': codeText(20, 'cart'), 'test/cart.test.js': "import '../src/cart.js';\n", 'test/other.test.js': 'export {};\n', 'docker-compose.yml': COMPOSE });
  const at = r.write({ 'src/cart.js': codeText(30, 'cart'), 'test/cart.test.js': "import '../src/cart.js';\nimport '../src/cart.js';\n" }, 'cart: ten more lines, and its test');
  const w = await walk({
    repo: r.repo, from: r.first, at, env: botEnv({ allowed: false }), probe: () => { throw new Error('never probed'); },
    stages: [['plan', 'other', 0, 0.2], ['touched tests', 'tests', 0.2, 1.5], ['claude', 'reviewer', 0.2, 3]],
    add: [['--severity', 'P2', '--where', 'src/cart.js:12', '--text', 'The name cart12 reads badly.', '--verified', 'code-only', '--by', 'claude:P2']],
  });
  assert.equal(w.plan.level.level, 'small');
  assert.deepEqual(w.plan.lines.slice(0, 3), [
    'LEVEL: small — 11 lines changed in 2 files (small: at most 100 and 8), no risky area',
    'REVIEWERS: one independent reviewer (this engine, the brief of full-pr-review.md)',
    'TESTS: 1 test file(s) on this PC: test/cart.test.js',
  ]);
  assert.match(w.plan.lines.find((l) => l.startsWith('PLACE:')), /^PLACE: this PC — no second PC is set; heavy runs use at most \d+ of \d+ cores and wait for the heavy-job lock/);
  assert.match(w.up.line, /^SERVICES: db, cache up on this PC as sanad-review-pr-/);
  assert.ok(w.docker.calls.every((c) => c.argv[0] === 'docker'), 'every docker call is on this PC');
  assert.deepEqual(w.held, [{ words: ['npm', 'test'], tool: 'review', suites: 'here' }], 'the heavy run waits for the lock, within the one-PC core limit');
  assert.match(w.down.line, /^SERVICES: removed 2 container\(s\), 1 volume\(s\) and 1 network\(s\)/);
  assert.equal(w.out.code, 0);
  assert.ok(w.lines.length <= 5);
  assert.equal(w.lines[0], 'Verdict: MERGE (small review: 11 lines changed in 2 files, no risky area).');
  assert.deepEqual(w.lines.slice(1), ['Why: no open bug.', 'Blockers: 0.', 'First blocker: none.', 'Details: in the review notes folder.']);
  noPath(w.lines);
  assert.match(w.report, /TOTAL: 3:00 — small review; aim 3 to 5 minutes \(reported, never enforced\)/);
  assert.match(w.report, /RAN TOGETHER: touched tests, claude/);
});

test('walk: a medium review — two reviewers, CI already green on the commit, on the second PC the owner\'s setting allows', async () => {
  const files = {};
  for (let i = 0; i < 12; i++) files[`src/part${i}.js`] = codeText(5, `p${i}x`);
  // Round 4 (finding 10): CI stands in for the tests only when every test job of its workflow at the commit is listed.
  const workflow = 'on: [pull_request]\njobs:\n  tests:\n    strategy:\n      matrix:\n        os: [ubuntu-latest, windows-latest]\n    runs-on: ${{ matrix.os }}\n    steps:\n      - run: npm test\n';
  const r = makeRepo('walk-medium', { ...files, 'docker-compose.yml': COMPOSE, '.github/workflows/ci.yml': workflow });
  const next = {};
  for (let i = 0; i < 12; i++) next[`src/part${i}.js`] = codeText(20, `p${i}x`);
  const at = r.write(next, 'parts: more');
  r.git('config', 'sanad.remoteHost', 'pc2');
  r.git('config', 'sanad.remoteRepo', 'C:/r/App');
  const probed = [];
  // GitHub's own record of the commit, as gh api gives it (2026-12-16, f114level: the plan reads CI itself, for its commit).
  const done = { head_sha: at, status: 'completed', conclusion: 'success' };
  const pages = {
    'check-suites': { total_count: 1, check_suites: [{ id: 1, app: { slug: 'github-actions' }, ...done }] },
    'check-runs': { total_count: 2, check_runs: [{ id: 2, name: 'tests (ubuntu-latest)', ...done }, { id: 3, name: 'tests (windows-latest)', ...done }] },
    status: { state: 'pending', total_count: 0, statuses: [] },
  };
  const api = (url) => pages[new RegExp(`commits/${at}/([\\w-]+)\\?per_page=100&page=1$`).exec(url)[1]];
  const w = await walk({
    repo: r.repo, from: r.first, at, env: botEnv({ allowed: true }), probe: (h) => { probed.push(h); return true; }, gh: 'o/r', api,
    // Round 3 (family 46): with CI green the CI-skipped tests that cover the change still run, and the confirmed finding
    // has its proof stage.
    stages: [['plan', 'other', 0, 0.3], ['claude review', 'reviewer', 0.3, 5], ['codex review', 'reviewer', 0.3, 5.5], ['check F1', 'check', 5.5, 7], ['ci-skipped tests', 'tests', 5.5, 6], ['proof F1', 'proof', 6, 7]],
    add: [['--severity', 'P1', '--where', 'src/part3.js:4', '--text', 'part3 drops the last item of the list (src/part3.js:4), so totals are short by one.', '--verified', 'session', '--session', 'check-f1', '--by', 'claude:P1,codex:P1']],
  });
  assert.equal(w.plan.level.level, 'medium');
  assert.match(w.plan.lines[0], /^LEVEL: medium — 180 lines changed in 12 files/);
  assert.match(w.plan.lines[1], /^REVIEWERS: two independent reviewers/);
  assert.match(w.plan.lines[2], /^TESTS: none run again — CI passed on this commit: 2 check run\(s\) passed on/);
  assert.deepEqual(probed, ['pc2']);
  assert.equal(w.plan.lines.at(-1), 'PLACE: second PC (pc2) — allowed by the owner\'s standing setting for bot sessions; it answered. Tests, builds, proofs and services run there; no container and no heavy run starts on this PC');
  // Nothing heavy and no container on this PC: every docker call goes over ssh, and the heavy run is refused here.
  assert.match(w.up.line, /^SERVICES: db, cache up on the second PC \(pc2\) as /);
  assert.ok(w.docker.calls.length && w.docker.calls.every((c) => c.argv[0] === 'ssh' && c.argv.includes('pc2')), JSON.stringify(w.docker.calls));
  assert.equal(w.code, 4);
  assert.deepEqual(w.held, []);
  assert.match(w.said[0], /^PLACE: refused on this PC — the second PC \(pc2\) is in use for this review/);
  assert.deepEqual(w.lines, [
    'Verdict: DO NOT MERGE (medium review: 180 lines changed in 12 files, no risky area).',
    'Why: one bug confirmed by a checking session or a failing test.',
    'Blockers: 1.',
    'First blocker: see the details, so totals are short by one.',
    'Details: in the review notes folder.',
  ]);
  noPath(w.lines);
  assert.match(w.report, /RAN TOGETHER: claude review, codex review/);
  assert.match(w.report, /TOTAL: 7:00 — medium review; aim 6 to 8 minutes/);
  assert.match(w.report, /never recorded below severity P1/);
});

test('walk: a full review — a risky area, today\'s path, on this PC because the second PC did not answer; an unfinished stage posts no verdict', async () => {
  const r = makeRepo('walk-full', { 'src/auth/login.js': codeText(4, 'login'), 'docker-compose.yml': COMPOSE });
  const at = r.write({ 'src/auth/login.js': codeText(6, 'login') }, 'login: two lines');
  r.git('config', 'sanad.remoteHost', 'pc2');
  r.git('config', 'sanad.remoteRepo', 'C:/r/App');
  const w = await walk({
    repo: r.repo, from: r.first, at, env: botEnv({ allowed: true }), probe: () => false,
    stages: [['plan', 'other', 0, 0.3], ['all tests', 'tests', 0.3, 6], ['claude review', 'reviewer', 0.3, 9], ['codex review', 'reviewer', 0.3, 10, 'failed']],
    add: [['--severity', 'P2', '--where', 'src/auth/login.js:2', '--text', 'A nit.', '--verified', 'code-only', '--by', 'claude:P2,codex:none']],
  });
  assert.equal(w.plan.level.level, 'full');
  assert.match(w.plan.lines[0], /^LEVEL: full — 2 lines changed in 1 file; touches a risky area: role gating in the UI \(login\.js\)/);
  assert.match(w.plan.lines[1], /^REVIEWERS: today's full review/);
  assert.match(w.plan.lines[2], /^TESTS: the whole suite on this PC/);
  assert.match(w.plan.lines.at(-1), /^PLACE: this PC — the second PC \(pc2\) did not answer; heavy runs use at most \d+ of \d+ cores and wait for the heavy-job lock/);
  assert.ok(w.docker.calls.every((c) => c.argv[0] === 'docker'));
  assert.deepEqual(w.held.map((h) => h.suites), ['here']);
  // One reviewer's stage failed: no verdict, the reply names the stage.
  assert.equal(w.out.code, 1);
  assert.deepEqual(w.lines, [
    'Review not finished: the stage "codex review" failed.',
    'No verdict is posted until every stage finishes.',
    'Level: full review: 2 lines changed in 1 file, touches role gating in the UI, auth.',
    'Details: in the review notes folder.',
  ]);
  noPath(w.lines);
  assert.match(w.report, /TIME: codex review \(reviewer\) 9:42, failed/);
  assert.match(w.report, /TOTAL: 10:00 — full review; aim 12 to 15 minutes \(reported, never enforced\)/);
});
