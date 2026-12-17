import './safe-env.mjs';
// 2026-12-16 (Codex review PR 114, family 49): a blocker closed by a sibling PR (family 27's rule: only the reviewer's own
// recheck on the combined code of an open sibling PR saves the mark) gives MERGE only together with that PR: the verdict
// names it and its MERGE ORDER line, in the standalone verdict and in the bot's reply. A mark without its order line does
// not close the finding. Item: R21.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as findings from '../scripts/pr-findings.mjs';
import * as reply from '../scripts/review-reply.mjs';
import { tempRoot, cleanRoots } from './v16-fixture.mjs';
import { openPlan, ran } from './v16-fix-plan-record.mjs';
import { seriesWorld, ORDER } from './v16-series-fixture.mjs';

test.after(cleanRoots);
const root = tempRoot('v16-order');
let n = 0;
const world = seriesWorld();
// Round 3 (family 49): the review of PR #11 reviews PR #11's head; a closure counts only for that commit.
const HEAD = world.head11;
const P1 = { severity: 'P1', where: 'src/reset.js:8', text: 'The reset-all endpoint has no admin check.', verified: 'session', session: 'check F1', by: [{ by: 'claude', severity: 'P1' }] };
/** The plan's record of `at` (PR #11's head), holding the P1 with that closed-by mark; its reviewer, check and proof stages
 *  finished (round 3, family 46: the standalone verdict reads them too). */
const record = (closedBy, at = HEAD) => {
  const notes = path.join(root, `notes-${++n}`);
  const { file } = openPlan(notes, at, { tests: 'none' });
  for (const [name, kind] of [['claude', 'reviewer'], ['check F1', 'check'], ['proof F1', 'proof']]) ran(reply, notes, name, kind, 0, 60000);
  fs.writeFileSync(file, JSON.stringify({ findings: [{ ...P1, closedBy }], skipped: [] }));
  return file;
};

test('R21: the standalone verdict names the sibling PR and its merge order', () => {
  world.sibling('open');
  const file = record(world.closedBy);
  const lines = findings.main(['verdict', '--file', file]).split('\n');
  assert.match(lines[0], /^VERDICT FROM FINDINGS: MERGE only with PR #13 — 0 open blocker\(s\), 1 closed by another PR of the series/);
  assert.deepEqual(lines.slice(1), [ORDER]);
});

test('R21: a closed-by mark without its merge order line does not close the finding', () => {
  world.sibling('open');
  const file = record({ pr: 13, order: '', combined: 'e'.repeat(40), how: 'x' });
  const v = findings.verdictOf(findings.readFindings(file));
  assert.deepEqual([v.verdict, v.blockers.length, v.closed.length], ['DO NOT MERGE', 1, 0]);
});

// 2026-12-16 (round 2, family 27 with 49): the report asked GitHub again before it showed a closed-by mark, but the verdict
// and the bot's reply trusted the saved mark: a sibling closed since the recheck still gave "MERGE only with PR #13", next
// to a report that said the finding was not closed. Both now ask GitHub the same way, and only the order line of now counts.
const plan = { version: 1, at: HEAD, level: 'small', plainWhy: 'a short change', reviewers: 1, tests: { mode: 'none' }, lines: [] };
const stages = { at: HEAD, stages: [['claude', 'reviewer'], ['check F1', 'check'], ['proof F1', 'proof']].map(([name, kind]) => ({ name, kind, start: 0, end: 60000, status: 'done' })) };
test('R21: a saved mark whose sibling is no longer open, or that holds no recheck, closes nothing in the verdict and the reply', () => {
  for (const [why, closedBy, state, merged] of [
    ['sibling closed', world.closedBy, 'closed', false],
    ['sibling merged', world.closedBy, 'closed', true],
    ['another combined code', { ...world.closedBy, combined: 'e'.repeat(40) }, 'open', false],
    ['no recheck saved', { pr: 13, order: ORDER }, 'open', false],
  ]) {
    world.sibling(state, merged);
    const file = record(closedBy);
    const v = findings.verdictOf(findings.readFindings(file));
    assert.deepEqual([v.verdict, v.blockers.length, v.closed.length], ['DO NOT MERGE', 1, 0], why);
    assert.match(findings.main(['verdict', '--file', file]), /^VERDICT FROM FINDINGS: DO NOT MERGE — 1 open blocker/, why);
    const r = reply.buildReply({ plan, record: stages, findings: findings.readFindings(file), findingsAt: HEAD });
    assert.match(r.lines[0], /^Verdict: DO NOT MERGE/, `${why}: ${r.lines.join('\n')}`);
    assert.doesNotMatch(r.lines.join('\n'), /only with PR #13|MERGE ORDER/, why);
  }
  world.sibling('open');
});

test('R21: the bot\'s reply says MERGE only with the sibling PR, with the merge order', () => {
  world.sibling('open');
  const file = record(world.closedBy);
  const r = reply.buildReply({ plan, record: stages, findings: findings.readFindings(file), findingsAt: HEAD });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.equal(r.lines[0], 'Verdict: MERGE only with PR #13 (small review: a short change).');
  assert.equal(r.lines[1], 'Why: no open bug; 1 closed by #13: merge them together, or in order: PR #11 (PR 1 of 2), then PR #13 (PR 2 of 2).');
  assert.ok(r.lines.length <= 5);
});

// ---- Round 3 (Codex check f114find, families 49 and 53). ----
const blocked = (file, why) => {
  const v = findings.verdictOf(findings.readFindings(file));
  assert.deepEqual([v.verdict, v.blockers.length, v.closed.length], ['DO NOT MERGE', 1, 0], why);
  assert.match(findings.main(['verdict', '--file', file]), /^VERDICT FROM FINDINGS: DO NOT MERGE — 1 open blocker/, why);
};

test('f114find 49: a saved merge-order line that names other PRs is never shown; the order of now names the sibling', () => {
  world.sibling('open');
  const file = record({ ...world.closedBy, order: 'MERGE ORDER: merge them together, or in order: PR #11 (PR 1 of 3), then PR #15 (PR 3 of 3)' });
  const lines = findings.main(['verdict', '--file', file]).split('\n');
  assert.match(lines[0], /^VERDICT FROM FINDINGS: MERGE only with PR #13 — /);
  assert.deepEqual(lines.slice(1), [ORDER]);
  assert.doesNotMatch(findings.report(findings.readFindings(file)), /PR #15/);
});

test('f114find 49: the full report never shows a blocker closed whose mark holds no recheck or merge order', () => {
  world.sibling('open');
  const file = record({ pr: 13, order: '' });
  const rep = findings.report(findings.readFindings(file));
  assert.doesNotMatch(rep, /closed by PR #13; merge together|CLOSED BY ANOTHER PR|MERGE ORDER/, rep);
  assert.match(rep, /not closed by PR #13 now — the saved mark holds no recheck/);
  blocked(file, 'empty order');
});

test('f114find 49: a sibling closed since the recheck, or the PR itself named as its sibling, closes nothing', () => {
  world.sibling('closed');
  blocked(record(world.closedBy), 'abandoned sibling');
  world.sibling('open');
  blocked(record({ ...world.closedBy, pr: 11, order: 'MERGE ORDER: merge them together, or in order: PR #11 (PR 1 of 2), then PR #11 (PR 1 of 2)' }), 'itself as its sibling');
});

test('f114find 49: a recheck of another commit of the PR never clears the reviewed commit\'s blocker', () => {
  world.sibling('open');
  // The review is of an earlier commit of PR #11 (A); the recheck read the combined code of PR #11's head now (B).
  const file = record(world.closedBy, 'd'.repeat(40));
  blocked(file, 'review of A, recheck of B');
  assert.match(findings.report(findings.readFindings(file)), /not closed by PR #13 now — the recheck read PR #11 at [0-9a-f]{12}, not the reviewed commit d{12}/);
});

test('f114find 53: a merge order is checked before the reply shows it: five lines, no path', () => {
  world.sibling('open');
  const file = record({ ...world.closedBy, order: 'MERGE ORDER: x\ninternal/path.js:3\nthird line' });
  const r = reply.buildReply({ plan, record: stages, findings: findings.readFindings(file), findingsAt: HEAD });
  assert.ok(r.lines.length <= 5, r.lines.join('\n'));
  for (const l of r.lines) assert.doesNotMatch(l, /internal|path\.js|third line|\n/, l);
});
