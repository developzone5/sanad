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
import { openPlan } from './v16-fix-plan-record.mjs';

test.after(cleanRoots);
const root = tempRoot('v16-order');
let n = 0;
const HEAD = 'c'.repeat(40);
const ORDER = 'MERGE ORDER: merge them together, or in order: PR #11 (PR 1 of 2), then PR #13 (PR 2 of 2)';
const P1 = { severity: 'P1', where: 'src/reset.js:8', text: 'The reset-all endpoint has no admin check.', verified: 'session', session: 'check F1', by: [{ by: 'claude', severity: 'P1' }] };
/** The plan's record of HEAD, holding the P1 with that closed-by mark. */
const record = (closedBy) => {
  const { file } = openPlan(path.join(root, `notes-${++n}`), HEAD);
  fs.writeFileSync(file, JSON.stringify({ findings: [{ ...P1, closedBy }], skipped: [] }));
  return file;
};

test('R21: the standalone verdict names the sibling PR and its merge order', () => {
  const file = record({ pr: 13, order: ORDER, combined: 'e'.repeat(40), how: 'the admin check is there in the combined code' });
  const lines = findings.main(['verdict', '--file', file]).split('\n');
  assert.match(lines[0], /^VERDICT FROM FINDINGS: MERGE only with PR #13 — 0 open blocker\(s\), 1 closed by another PR of the series/);
  assert.deepEqual(lines.slice(1), [ORDER]);
});

test('R21: a closed-by mark without its merge order line does not close the finding', () => {
  const file = record({ pr: 13, order: '', combined: 'e'.repeat(40), how: 'x' });
  const v = findings.verdictOf(findings.readFindings(file));
  assert.deepEqual([v.verdict, v.blockers.length, v.closed.length], ['DO NOT MERGE', 1, 0]);
});

test('R21: the bot\'s reply says MERGE only with the sibling PR, with the merge order', () => {
  const file = record({ pr: 13, order: ORDER, combined: 'e'.repeat(40), how: 'x' });
  const plan = { version: 1, at: HEAD, level: 'small', plainWhy: 'a short change', reviewers: 1, tests: { mode: 'ci' }, lines: [] };
  const stages = { at: HEAD, stages: [{ name: 'reviewer', kind: 'reviewer', start: 0, end: 60000, status: 'done' }] };
  const r = reply.buildReply({ plan, record: stages, findings: findings.readFindings(file), findingsAt: HEAD });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.equal(r.lines[0], 'Verdict: MERGE only with PR #13 (small review: a short change).');
  assert.equal(r.lines[1], 'Why: no open bug; 1 closed by #13: merge them together, or in order: PR #11 (PR 1 of 2), then PR #13 (PR 2 of 2).');
  assert.ok(r.lines.length <= 5);
});
