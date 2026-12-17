import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, families 23 and 24, the notes.mjs and lines.mjs part):
// Family 24: a review pin carries its split PR (`pr`, none = PR 1); notes.mjs reads only the current split PR's pins
// (review-brief.mjs pinsOf and splitPrOf), so PR 2 never takes PR 1's re-check as its own.
// Family 23, F30: lines.mjs honours a `[set aside: PR k of N]` mark only when the saved split binds that line to PR k (not
// the current PR, N its PR count); a mark with no split behind it is a live line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noBehaviorWhy } from '../scripts/notes.mjs';
import { seedCheck, dropLine } from '../scripts/lines.mjs';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-split-pins-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const A = 'a'.repeat(40), B = 'b'.repeat(40);
const LINES = '# Lines\n\nT1. Fix the title\nT2. [set aside: PR 2 of 2] Show it once\n';

test('[family 24] the re-check of PR 1 is not PR 2\'s: on PR 2 no re-check is pinned yet', () => {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [
    { kind: 'full', commit: A, tree: A, mergeBase: A, round: 1, at: '2026-12-16T09:00:00.000Z' },
    { kind: 'recheck', commit: B, tree: B, mergeBase: A, round: 2, pr: 1, at: '2026-12-16T09:30:00.000Z' },
  ] }));
  fs.writeFileSync(path.join(notes, 'lines.md'), LINES);
  fs.writeFileSync(path.join(notes, 'split.json'), JSON.stringify({ prs: 2, current: 2, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-16T10:00:00.000Z' }));
  const note = { n: 1, text: 'Bug | src/a.ts:3 | x | y' };
  assert.match(noBehaviorWhy(notes, note, ''), /^no re-check of the fix round is pinned yet/);
  // PR 1 current: its own re-check counts (the report is what is missing next).
  fs.writeFileSync(path.join(notes, 'split.json'), JSON.stringify({ prs: 2, current: 1, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-16T10:00:00.000Z' }));
  assert.match(noBehaviorWhy(notes, note, ''), /^the re-check report is not saved/);
});

test('[red-proof cycle] notes.mjs reads the old failures as old-failures.mjs does, and loads neither it nor review-brief.mjs', async () => {
  const notesTool = await import('../scripts/notes.mjs');
  const oldTool = await import('../scripts/old-failures.mjs');
  const src = fs.readFileSync(new URL('../scripts/notes.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /import\b[^;]*['"]\.\/(?:old-failures|review-brief)\.mjs['"]/, 'both load red-proof.mjs, which reaches notes.mjs');
  const cases = [
    null, '{ not json', [], { kind: 'other', tests: {} }, { kind: 'sanad-baseline' },
    { kind: 'sanad-baseline', tests: {}, last: { passed: true, old: ['a > one', '', 7, 'b > two'] } },
    { kind: 'sanad-baseline', tests: {}, last: { passed: false, old: ['a > one'] } },
  ];
  for (const c of cases) {
    const d = fs.mkdtempSync(path.join(root, 'base-'));
    if (c !== null) fs.writeFileSync(path.join(d, 'baseline.json'), typeof c === 'string' ? c : JSON.stringify(c));
    assert.deepEqual(notesTool.oldFailuresOf(d), oldTool.oldFailuresOf(d), JSON.stringify(c));
  }
  assert.equal(`${notesTool.OLD_FAILURE_WORDS}: x`, oldTool.endListLine('x'));
});

test('[F30] lines.mjs: a set-aside mark with no split behind it is a live line; a bound one is set aside', () => {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  fs.writeFileSync(path.join(notes, 'lines.md'), LINES);
  assert.deepEqual(seedCheck(LINES, { notes }).numbers, [1, 2], 'no split: T2 asks its check line');
  assert.match(dropLine(LINES, 'T1', 'leave the title for later', notes).text, /^T1\. \[dropped by the user/m, 'T2 is live, so T1 is not the last line');
  fs.writeFileSync(path.join(notes, 'split.json'), JSON.stringify({ prs: 2, current: 1, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-16T10:00:00.000Z' }));
  assert.deepEqual(seedCheck(LINES, { notes }).numbers, [1], 'the split binds T2 to PR 2: set aside');
  assert.throws(() => dropLine(LINES, 'T1', 'leave the title for later', notes), /the last ticket line left/);
});
