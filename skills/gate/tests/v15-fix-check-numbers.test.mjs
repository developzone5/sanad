import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 25): check line numbers never change. A check line split.mjs set aside for
// another PR keeps its C number and is skipped, never renumbered, so a test tag [Cn] and a place's Cn always mean the
// same check line, whichever PR is current. Pure functions only; no folder is written.
// Round 2 (family 23): a mark counts only with the saved split that holds the line (checkRows' second argument, as
// split.mjs readSplit gives it); with none, the line is a normal line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLines, checkRows } from '../scripts/check-ticket-lines.mjs';
import { coverageProblems } from '../scripts/review-brief.mjs';

const PR1 = '- [T1] the limit comes from the setting\n- [set aside: PR 2 of 2] [T2] the page shows the limit\n- [T3] [change] the limit is logged\n';
const PR2 = '- [set aside: PR 1 of 2] [T1] the limit comes from the setting\n- [T2] the page shows the limit\n- [set aside: PR 1 of 2] [T3] [change] the limit is logged\n';
const map = { T1: 1, T2: 2, T3: 1 };
const SPLIT1 = { prs: 2, current: 1, lines: map }, SPLIT2 = { prs: 2, current: 2, lines: map };
const asideOf = (text, split) => new Set(checkRows(text, split).filter((r) => r.aside).map((r) => r.n));
const texts = (text) => checkRows(text).map((r) => r.text);

test('[family 25] a set-aside check line keeps its C number: C3 is the same line in PR 1 and in PR 2', () => {
  const one = checkLines(PR1), two = checkLines(PR2);
  assert.equal(one.length, 3);
  assert.equal(two.length, 3);
  assert.equal(one[2], '[T3] [change] the limit is logged', 'C3 in PR 1');
  assert.match(two[1], /^\[T2\] the page shows the limit$/, 'C2 in PR 2 stays C2');
  assert.deepEqual(checkRows(PR1, SPLIT1).map((r) => [r.n, r.aside]), [[1, false], [2, true], [3, false]]);
  assert.deepEqual(checkRows(PR2, SPLIT2).map((r) => [r.n, r.aside]), [[1, true], [2, false], [3, true]]);
  assert.equal(checkRows(PR2, SPLIT2)[1].text, '[T2] the page shows the limit');
  // No split given: no mark counts.
  assert.deepEqual(checkRows(PR2).map((r) => r.aside), [false, false, false]);
});

test('[family 25] the coverage check skips a set-aside check line by its own number: it is neither a problem nor a cover', () => {
  const ticket = ['T1: the limit comes from the setting', 'T2: the page shows the limit', 'T3: the limit is logged'];
  // PR 1: T2 is set aside (dropped from this PR's lines); C2 is skipped, C1 and C3 cover T1 and T3.
  assert.deepEqual(coverageProblems(ticket, texts(PR1), [2], asideOf(PR1, SPLIT1)), []);
  // A set-aside check line never covers a live ticket line.
  assert.deepEqual(coverageProblems(ticket, texts(PR1), [], asideOf(PR1, SPLIT1)), ['T2 has no Check line: T2: the page shows the limit']);
  // A problem names the line's own number: C3 stays C3 with C2 set aside before it.
  const bad = '- [T1] a\n- [set aside: PR 2 of 2] [T2] b\n- no source here\n';
  assert.deepEqual(coverageProblems(ticket, texts(bad), [2, 3], asideOf(bad, SPLIT1)), ['C3 names no source ([T1], [change], [rule: ...] or [design]): no source here']);
});
