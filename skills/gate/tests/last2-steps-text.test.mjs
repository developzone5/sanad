// 2026-12-08 (owner, last fix part 2, C10 and B4).
// C10: "The tests brief tells the test writer that a test must not depend on a short wait for a first lazy import
// (problem 5), and a test-only edit waits until the reviewers return (problem 6)."
// B4: "A Question never holds the proof or the re-check. The end list is asked once, after them, and holds no item whose
// work is already done."
import test from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, due, render, proofHold, waitsForOwner, roundPlan } from '../scripts/steps.mjs';

const pin = (n, kind = 'full') => ({ round: n, kind, commit: 'h' + n, ref: 'refs/sanad/review/t/' + n });
function facts(over = {}) {
  return {
    lane: 'small', size: 'small', testsOnly: false, round: 1, stop: 3, base: 'origin/staging',
    switches: { stopRound: '', testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true }, open: { places: 0, siblings: 0 },
    git: { head: 'h1', headTree: 't1', tree: 't1', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [pin(1)], lastPin: pin(1), pinAtHead: true, reviewReported: true,
    proof: { done: true, early: false, breaks: 0, entries: 1, progress: [], logs: [] },
    checks: { beforeProof: true, full: true }, suite: { done: true, receipt: {}, ci: '', mark: 'full' },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h1', ...over,
  };
}
const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'origin/staging', engine: 'claude', size: 'small', lane: 'small', sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }] };
const stepText = (id, f = facts()) => STEPS.find((s) => s.id === id).lines(ctx, f).map((l) => l.text).join('\n');

test('[C10] the tests brief forbids a short wait for a first lazy import (rule 5)', () => {
  assert.match(stepText('tests-fix'), /\(5\) a test never depends on a short wait for a first lazy import \(a lazy-loaded module, language bundle or chunk\): load it before the test acts \(await the import in beforeAll\), then assert; read and own its diff before the commit/);
});

test('[C10] the review step says no edit while the reviewers read, test files included', () => {
  assert.match(stepText('review'), /^no edit while the reviewers read, test files included: a test-only fix waits until both reviewers return, then goes in the fix round$/m);
});

// Test 11, N9: a Question whose text begins with its ticket line ("T1 — …") held the proof and the re-check.
test('[B4] a Question that names its ticket line waits for the owner and holds neither the proof nor the re-check', () => {
  const n9 = { n: 9, kind: 'Question', text: 'T1 — should the Settings badges and the export ship in this change?' };
  const f = facts({ pins: [pin(1)], lastPin: pin(1), pinAtHead: false, git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false }, selfRead: 'h2', proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] }, notes: { known: true, all: [n9], open: [n9] } });
  assert.deepEqual(waitsForOwner(f).map((n) => n.n), [9]);
  assert.equal(proofHold(f, { notes: true }), '');
  const out = render(due(f), ctx, f).join('\n');
  assert.doesNotMatch(out, /the proof and the re-check wait/);
  assert.match(out, /review-brief\.mjs --recheck/);
  assert.match(out, /FOR THE END LIST \(asked once, at the end; go on with the rest\): 1 note\(s\) that need the owner's words, for the end list, later: asked once the proof and the re-check are done/);
  assert.doesNotMatch(out, /ASK THE END LIST/);
});

test('[B4] the end list is asked only once the proof and the re-check are done, never in the middle', () => {
  const q = { n: 4, kind: 'Question', text: 'one shared helper for all screens?' };
  const notes = { known: true, all: [q], open: [q] };
  const verdict = (f) => STEPS.find((s) => s.id === 'verdict').lines(ctx, f).map((l) => l.text).join('\n');
  // The proof is not done: the list waits.
  const early = verdict(facts({ notes, proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] } }));
  assert.match(early, /^the end list waits: the proof is not done yet; it is asked once, after them, never in the middle$/m);
  assert.doesNotMatch(early, /ASK THE END LIST|notes\.mjs ask/);
  // The re-check of a fix has not reported yet.
  const recheck = verdict(facts({ notes, pins: [pin(1), pin(2, 'recheck')], lastPin: pin(2, 'recheck'), reviewReported: false }));
  assert.match(recheck, /^the end list waits: the re-check has not reported yet;/m);
  assert.doesNotMatch(recheck, /ASK THE END LIST/);
  // Both done: asked once.
  const done = verdict(facts({ notes, pins: [pin(1), pin(2, 'recheck')], lastPin: pin(2, 'recheck') }));
  assert.match(done, /ASK THE END LIST, once, in one message: the 1 note\(s\) above/);
  assert.match(done, /notes\.mjs ask --repo \/r --notes \/n/);
});

// 2026-12-12 (owner, PR 2 item 5, D5): no Question is asked mid-task any more, not even an undoable or pick-less one:
// the safe default is built (nothing, for a choice that cannot be undone) and recorded; it holds neither the proof nor
// the re-check. (Was: loop.md:64 asked it at once with `ask --now`.)
test('[B4] the notes step asks no Question now: it takes the safe default and holds neither the proof nor the re-check', () => {
  const g = { n: 5, kind: 'Gap', text: 'no test for the odd name' };
  const out = stepText('notes', facts({ notes: { known: true, all: [g], open: [g] } }));
  assert.doesNotMatch(out, /ask --now|ask the owner at once/);
  assert.match(out, /A Question is never asked now: take your pick, or the safe default when you have none or the choice cannot be undone[^\n]*notes\.mjs decide --kind mine[^\n]*holds neither of them/);
});

// Review by Codex (2026-12-08): the reviewers return only a Question before the proof ends. The round must go on: the
// end list waits for the proof, so a round that waited for the Question's answer could never finish.
test('[B4] a Question returned before the proof does not stop the round', () => {
  const q = { n: 2, kind: 'Question', text: 'one shared helper for all screens?' };
  const f = facts({ notes: { known: true, all: [q], open: [q] }, proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] }, suite: { done: false, receipt: null, ci: '', mark: '', focusedRuns: [], focusedEach: [] } });
  assert.doesNotMatch(roundPlan(ctx, f).waits.join('\n'), /the open notes are answered first/);
  const bug = { n: 3, kind: 'Bug', text: 'the date is a day off' };
  const g = facts({ notes: { known: true, all: [bug], open: [bug] }, proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] } });
  assert.match(roundPlan(ctx, g).waits.join('\n'), /1 note\(s\) still to fix and answer|the open notes are answered first/, 'a Bug still comes first');
});

// Review by Codex (2026-12-08): a no-behavior fix closes only after the re-check, so the note that answer recorded as
// waiting for the re-check (notes.mjs recheck-wait.json) holds neither the proof nor the re-check; once the re-check
// reported, it is due again.
test('[B2] a note waiting for the re-check of its no-behavior fix holds neither the proof nor the re-check', () => {
  const gap = { n: 3, kind: 'Gap', text: 'src/a.ts:12 | the same label code twice | one helper' };
  const fixRound = { pins: [pin(1)], lastPin: pin(1), pinAtHead: false, git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false }, selfRead: 'h2' };
  assert.match(proofHold(facts({ ...fixRound, notes: { known: true, all: [gap], open: [gap] } }), { notes: true }), /1 note\(s\) still to fix and answer/);
  const waiting = facts({ ...fixRound, notes: { known: true, all: [gap], open: [gap], recheckWait: [{ n: 3, text: gap.text }] } });
  assert.equal(proofHold(waiting, { notes: true }), '');
  assert.match(render(due(waiting), ctx, waiting).join('\n'), /review-brief\.mjs --recheck/);
  const reported = facts({ pins: [pin(1), pin(2, 'recheck')], lastPin: pin(2, 'recheck'), pinAtHead: true, reviewReported: true, notes: { known: true, all: [gap], open: [gap], recheckWait: [{ n: 3, text: gap.text }] } });
  assert.match(roundPlan(ctx, reported).waits.join('\n'), /the open notes are answered first/, 'after the re-check reported, the answer comes first');
});

// The sibling walk (2026-12-08): an open S line names a sibling with the ticket's fault. The places step prints the exact
// command that puts its name on the list and the one that closes the S line, not only "add it with places.mjs --names".
test('[A2] the places step prints the exact commands for an open sibling line', () => {
  const text = stepText('places-closed', facts({ open: { places: 1, siblings: 1 }, siblingAdds: [{ n: 1, name: 'card' }] }));
  assert.ok(text.includes('/g/places.mjs --repo /r --names card --out /n/places.md'), text);
  assert.ok(text.includes('/g/siblings.mjs --close /n/siblings.md --set "S1=P<n>" --places /n/places.md'), text);
  assert.doesNotMatch(stepText('places-closed', facts({ open: { places: 1, siblings: 0 }, siblingAdds: [] })), /--names/);
});
