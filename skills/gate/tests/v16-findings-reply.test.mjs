// 2026-12-15 (owner, 1.6.0):
//   3. "The verdict line and the report say which level ran and why."
//   8. "A finding that both reviewers confirmed is never lowered by the main session. A confirmed bug cannot become a
//      question. Only a separate checking session can dismiss a finding, with file and line."
//   9. "Keep the series rule of #113: a finding that a sibling PR's real diff closes is 'closed by #x, merge together or in
//      order'."
//  10. "The Slack reply is at most five lines: the verdict, one line of why, the count of blockers, the first blocker in
//      plain words, and 'details' for the rest. No file paths or line numbers in those five lines. The full report stays in
//      the review notes folder."
//  11. "An incomplete review (a stage failed or was stopped) is never posted as a verdict; the reply says which stage did
//      not finish."
//  12. "The report shows the time of each stage, what ran together, and the level. Aims, reported and never enforced:
//      small 3 to 5 minutes, medium 6 to 8, full 12 to 15."
// pr-findings.mjs (add --by, dismiss, verdict) and review-reply.mjs (stages, times, reply). Temp folders only; every time
// is a fixed number handed to the tools, so no test depends on the clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as findings from '../scripts/pr-findings.mjs';
import * as reply from '../scripts/review-reply.mjs';
import { tempRoot, cleanRoots } from './v16-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const replyFile = path.join(here, '..', 'scripts', 'review-reply.mjs');
test.after(cleanRoots);
const root = tempRoot('v16-findings-');
let n = 0;
const fresh = () => path.join(root, `findings-${++n}.json`);
const add = (file, ...a) => findings.main(['add', '--file', file, ...a]);
const read = (file) => findings.readFindings(file);
const MIN = 60000;

// A plan as review-level.mjs plan writes it (only the fields the reply reads).
const plan = (level, reviewers, plainWhy, lines = []) => ({ version: 1, level, reviewers, why: plainWhy, plainWhy, lines: [`LEVEL: ${level} — ${plainWhy}`, ...lines] });
// Stages with fixed times (minutes from 0).
const stage = (name, kind, from, to, status = 'done') => ({ name, kind, start: from * MIN, end: to === null ? 0 : to * MIN, status: to === null ? 'running' : status });

test('8. two reviewers confirmed it: the main session cannot record it lower, nor as a release question', () => {
  const file = fresh();
  assert.throws(() => add(file, '--severity', 'P2', '--where', 'src/a.js:3', '--text', 'The owner check is skipped.', '--verified', 'code-only', '--by', 'claude:P1,codex:P1'),
    /REFUSED: two reviewers confirmed this finding \(claude P1, codex P1\): the main session never records it below severity P1/);
  assert.throws(() => add(file, '--severity', 'release', '--where', 'src/a.js:3', '--text', 'Is the owner check needed?', '--fact', 'x', '--searched', 'docs/', '--by', 'claude:P1,codex:P2'),
    /never records it below severity P2, and a confirmed bug is never a release question/);
  assert.equal(fs.existsSync(file), false, 'nothing recorded');
  // The two severities differ: the less severe of the two is the floor.
  assert.equal(findings.floorOf(findings.parseBy('claude:P0,codex:P2')), 'P2');
  // One reviewer, or the same reviewer twice, is not two reviewers: the main session's severity stands (today's rule).
  assert.equal(findings.floorOf(findings.parseBy('claude:P0,claude:P0')), '');
  assert.match(add(file, '--severity', 'P2', '--where', 'src/b.js:9', '--text', 'A slow loop.', '--verified', 'code-only', '--by', 'claude:P1'), /^RECORDED: F1 · severity P2/);
  // At or above the floor: recorded, with who reported it.
  assert.match(add(file, '--severity', 'P0', '--where', 'src/a.js:3', '--text', 'The owner check is skipped.', '--verified', 'session', '--session', 'check-f2', '--by', 'claude:P1,codex:P1'), /^RECORDED: F2 · severity P0/);
  const rep = findings.report(read(file));
  assert.match(rep, /reported by claude \(severity P1\), codex \(severity P1\); confirmed by two reviewers, never recorded below severity P1/);
  // A --by that is not plain pairs is refused, never guessed.
  assert.throws(() => add(file, '--severity', 'P1', '--where', 'a.js:1', '--text', 't', '--verified', 'code-only', '--by', 'both reviewers'), /REFUSED: --by takes <reviewer>:<severity> pairs/);
});

test('8. only a separate checking session dismisses a finding, and only with file and line', () => {
  const file = fresh();
  add(file, '--severity', 'P1', '--where', 'src/a.js:3', '--text', 'The owner check is skipped.', '--verified', 'session', '--session', 'check-f1', '--by', 'claude:P1,codex:P1');
  assert.equal(findings.verdictOf(read(file)).verdict, 'DO NOT MERGE');
  const dismiss = (...a) => findings.main(['dismiss', '--file', file, '--id', 'F1', ...a]);
  for (const session of ['main', 'main session', 'me', 'author', '']) {
    assert.throws(() => dismiss('--session', session, '--at', 'src/a.js:3', '--why', 'checked'), /REFUSED: only a separate checking session can dismiss a finding/, session);
  }
  assert.throws(() => dismiss('--session', 'codex', '--at', 'src/a.js:3', '--why', 'checked'), /REFUSED: "codex" reported this finding/);
  assert.throws(() => dismiss('--session', 'check-2', '--at', 'src/a.js', '--why', 'checked'), /names the file and line/);
  assert.throws(() => dismiss('--session', 'check-2', '--at', 'somewhere', '--why', 'checked'), /names the file and line/);
  assert.throws(() => dismiss('--session', 'check-2', '--at', 'src/a.js:3'), /--why/);
  assert.equal(findings.verdictOf(read(file)).verdict, 'DO NOT MERGE', 'every refusal recorded nothing');
  assert.match(dismiss('--session', 'check-2', '--at', 'src/guard.js:14', '--why', 'the guard at that line returns 404 first'), /^RECORDED: F1 dismissed by the checking session "check-2" at src\/guard.js:14/);
  const v = findings.verdictOf(read(file));
  assert.deepEqual([v.verdict, v.blockers.length, v.dismissed.length], ['MERGE', 0, 1]);
  assert.match(findings.report(read(file)), /dismissed by the checking session "check-2" at src\/guard.js:14 — the guard at that line returns 404 first/);
  // A finding with no checking session yet keeps the review not complete (full-pr-review.md, After the reports, item 5).
  const open = fresh();
  add(open, '--severity', 'P1', '--where', 'src/a.js:3', '--text', 'x', '--verified', 'code-only');
  assert.equal(findings.verdictOf(read(open)).verdict, 'NOT COMPLETE');
  assert.match(findings.main(['verdict', '--file', open]), /^VERDICT FROM FINDINGS: NOT COMPLETE — 1 open blocker\(s\), 1 still code only/);
});

test('9. a finding a sibling PR\'s real diff closes is "closed by #x, merge together or in order", not a blocker', () => {
  // The record pr-findings.mjs close saves after series.mjs checked the sibling's real diff (v15-series.test.mjs).
  const file = fresh();
  add(file, '--severity', 'P1', '--where', 'src/reset.js:8', '--text', 'The reset-all endpoint has no admin check.', '--verified', 'session', '--session', 'check-f1');
  const data = read(file);
  data.findings[0].closedBy = { pr: 13, order: 'MERGE ORDER: #11 and #13 together, or #13 first' };
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  const v = findings.verdictOf(read(file));
  assert.deepEqual([v.verdict, v.blockers.length, v.closed.length], ['MERGE', 0, 1]);
  const r = reply.buildReply({ plan: plan('small', 1, '40 lines of real code in 3 files'), stages: [stage('reviewer', 'reviewer', 0, 2), stage('check F1', 'check', 2, 3)], findings: read(file) });
  assert.equal(r.ok, true);
  assert.equal(r.lines[1], 'Why: no open bug; 1 closed by #13, merge together or in order.');
  assert.match(r.report, /closed by PR #13; merge together or in order/);
  // Without the record (no sibling, or its diff does not close it) the finding stays a blocker.
  const still = fresh();
  add(still, '--severity', 'P1', '--where', 'src/reset.js:8', '--text', 'The reset-all endpoint has no admin check.', '--verified', 'session', '--session', 'check-f1');
  assert.equal(findings.verdictOf(read(still)).verdict, 'DO NOT MERGE');
});

test('3, 10. the reply: five lines at most, the level and why, no path or line number; the full report stays in the notes', () => {
  const notes = path.join(root, 'notes-10');
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(path.join(notes, 'review-plan.json'), JSON.stringify(plan('medium', 2, '180 lines of real code in 12 files', ['PLACE: this PC — no second PC is set', 'TESTS: 4 test files the diff can affect'])) + '\n');
  const file = path.join(notes, 'findings.json');
  add(file, '--severity', 'P1', '--where', 'src/api/users.js:42', '--text', 'The handler in src/api/users.js:42 skips the owner check (see `lib/auth.ts` line 10), so any signed-in user reads another user\'s orders.', '--verified', 'session', '--session', 'check-f1', '--by', 'claude:P1,codex:P1');
  add(file, '--severity', 'P1', '--where', 'src/api/orders.js:7', '--text', 'Second fault.', '--verified', 'session', '--session', 'check-f2');
  // The CLI, as the bot runs it: stages with their kinds, then the reply. Times are handed in (main's second argument).
  const cli = (argv, now) => reply.main(['--notes', notes, ...argv], now);
  cli(['stage', 'start', '--name', 'claude review', '--kind', 'reviewer'], 0);
  cli(['stage', 'start', '--name', 'codex review', '--kind', 'reviewer'], 10000);
  cli(['stage', 'start', '--name', 'affected tests', '--kind', 'tests'], 20000);
  cli(['stage', 'end', '--name', 'affected tests'], 100000);
  cli(['stage', 'end', '--name', 'claude review'], 4 * MIN);
  cli(['stage', 'end', '--name', 'codex review'], 5 * MIN);
  cli(['stage', 'start', '--name', 'check F2', '--kind', 'check'], 5 * MIN);
  cli(['stage', 'end', '--name', 'check F2'], 7 * MIN);
  const r = spawnSync(process.execPath, [replyFile, 'reply', '--notes', notes, '--findings', file], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  assert.ok(lines.length <= 5, r.stdout);
  assert.deepEqual(lines, [
    'Verdict: DO NOT MERGE (medium review: 180 lines of real code in 12 files).',
    'Why: 2 bugs confirmed by a checking session or a failing test.',
    'Blockers: 2.',
    'First blocker: The handler in skips the owner check, so any signed-in user reads another user\'s orders.',
    'Details: in the review notes folder.',
  ]);
  for (const l of lines) {
    assert.doesNotMatch(l, /[\\/]|\.(?:js|ts|mjs|cs|py)\b|:\d+|\bline \d+/i, l);
  }
  // The full report is in the notes folder: the level, the plan's lines (where the tests ran), the times, the findings.
  const full = fs.readFileSync(path.join(notes, 'review-report.md'), 'utf8');
  for (const want of ['LEVEL: medium — 180 lines of real code in 12 files', 'PLACE: this PC — no second PC is set', 'TESTS: 4 test files the diff can affect', 'src/api/users.js:42', 'TIME: claude review (reviewer) 4:00, done']) {
    assert.ok(full.includes(want), want);
  }
});

test('11. a stage that failed, was stopped or never ended: no verdict is posted, and the reply names the stage', () => {
  const p = plan('small', 1, '40 lines of real code in 3 files');
  const file = fresh();
  add(file, '--severity', 'P2', '--where', 'a.js:1', '--text', 'A nit.', '--verified', 'code-only');
  const data = read(file);
  for (const [stages, says] of [
    [[stage('reviewer', 'reviewer', 0, 2, 'failed')], 'Review not finished: the stage "reviewer" failed.'],
    [[stage('reviewer', 'reviewer', 0, 2), stage('touched tests', 'tests', 0, 1, 'stopped')], 'Review not finished: the stage "touched tests" was stopped.'],
    [[stage('reviewer', 'reviewer', 0, null)], 'Review not finished: the stage "reviewer" did not end.'],
    [[], 'Review not finished: the reviewer stage did not finish (0 of 1 reviewers).'],
  ]) {
    const r = reply.buildReply({ plan: p, stages, findings: data });
    assert.equal(r.ok, false, says);
    assert.equal(r.lines[0], says);
    assert.ok(r.lines.length <= 5);
    assert.ok(!r.lines.some((l) => /^Verdict:/.test(l) || /\bMERGE\b/.test(l)), r.lines.join('\n'));
  }
  // A medium review needs both reviewers; no plan, or no findings, is not finished either.
  assert.match(reply.buildReply({ plan: plan('medium', 2, 'x'), stages: [stage('claude', 'reviewer', 0, 3)], findings: data }).lines[0], /1 of 2 reviewers/);
  assert.match(reply.buildReply({ plan: null, stages: [], findings: data }).lines[0], /the plan stage/);
  assert.match(reply.buildReply({ plan: p, stages: [stage('reviewer', 'reviewer', 0, 2)], findings: null }).lines[0], /the findings stage/);
  // The command line says so with exit 1 and writes the report anyway.
  const notes = path.join(root, 'notes-11');
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(path.join(notes, 'review-plan.json'), JSON.stringify(p) + '\n');
  reply.main(['stage', 'start', '--notes', notes, '--name', 'reviewer', '--kind', 'reviewer'], 0);
  reply.main(['stage', 'end', '--notes', notes, '--name', 'reviewer', '--status', 'stopped'], MIN);
  const r = spawnSync(process.execPath, [replyFile, 'reply', '--notes', notes, '--findings', file], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout.split('\n')[0], 'Review not finished: the stage "reviewer" was stopped.');
  assert.ok(fs.existsSync(path.join(notes, 'review-report.md')));
});

test('12. the report shows each stage\'s time, what ran together, the level and its aim; nothing stops on time', () => {
  const stages = [stage('claude review', 'reviewer', 0, 9), stage('codex review', 'reviewer', 1, 11), stage('all tests', 'tests', 2, 6), stage('check F1', 'check', 12, 14)];
  const lines = reply.timeLines(stages, 'full');
  assert.deepEqual(lines, [
    'TIME: claude review (reviewer) 9:00, done',
    'TIME: codex review (reviewer) 10:00, done',
    'TIME: all tests (tests) 4:00, done',
    'TIME: check F1 (check) 2:00, done',
    'RAN TOGETHER: claude review, codex review, all tests',
    'TOTAL: 14:00 — full review; aim 12 to 15 minutes (reported, never enforced)',
  ]);
  assert.deepEqual(reply.AIMS, { small: [3, 5], medium: [6, 8], full: [12, 15] });
  assert.match(reply.timeLines([stage('r', 'reviewer', 0, 2)], 'small').at(-1), /aim 3 to 5 minutes \(reported, never enforced\)$/);
  // A review far over its aim still gets its verdict: the time is reported, never enforced.
  const file = fresh();
  add(file, '--severity', 'P2', '--where', 'a.js:1', '--text', 'A nit.', '--verified', 'code-only');
  const r = reply.buildReply({ plan: plan('small', 1, '10 lines of real code in 1 file'), stages: [stage('reviewer', 'reviewer', 0, 90)], findings: read(file) });
  assert.equal(r.ok, true);
  assert.equal(r.lines[0], 'Verdict: MERGE (small review: 10 lines of real code in 1 file).');
  assert.match(r.report, /TOTAL: 90:00 — small review; aim 3 to 5 minutes \(reported, never enforced\)/);
});
