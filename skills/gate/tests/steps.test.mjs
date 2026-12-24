import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
// Review F15 (2026-12-12): steps.mjs askOwner (a stub that returned no note) is gone; the tests below that called it now
// assert it is not exported.
import { STEPS, LANES, pathFor, due, render, reopensRound, q, switchLines } from '../scripts/steps.mjs';
import * as stepsTool from '../scripts/steps.mjs';

// The facts of a small task after its first commit; a test changes only what it is about.
function facts(over = {}) {
  const base = {
    lane: 'small', size: 'small', testsOnly: false, last: false, round: 0, stop: 3, base: 'origin/staging',
    switches: { stopRound: '', testsOnlyLane: false, designChoice: false, reviewEarly: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true },
    open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false,
    proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] },
    // The checks before the proof passed on this code (2026-11-23); a test of that order sets it false.
    checks: { code: undefined, all: undefined, beforeProof: true },
    suite: { done: false, receipt: null, ci: '', mark: 'full' },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false,
    // The author read its own diff at this commit (the self-read step is done); a test of that step sets it.
    selfRead: 'h2',
    // 2026-12-16 (Codex review PR 113, family 22): the plan stop passed (rests-on.mjs and promises.mjs ok records): the
    // two steps are done only by these records now, never by a commit; a test of the plan stop sets them null.
    restsOn: { ok: true }, promises: { ok: true },
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? { ...base[k], ...v } : v;
  return base;
}
const ctx = { gate: '/g', repo: '/r/my repo', notes: '/n', base: 'origin/staging', engine: 'claude', size: 'small', lane: 'small', sides: [{ name: 'page', cwd: '/r/my repo/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }] };
const text = (f) => render(due(f), ctx, f).join('\n');
const ids = (f) => due(f).map((s) => s.id);

// 2026-11-22 (owner, PR 3 item 1; attack): the author reads its own diff before the checks, and again after a fix
// committed after a review, before the re-check.
test('self-read is due after the commit until recorded for HEAD, and again for a fix after a review', () => {
  assert.deepEqual(ids(facts({ selfRead: '' })), ['self-read']);
  assert.deepEqual(ids(facts({ selfRead: 'h1' })), ['self-read'], 'a record for an older commit does not count');
  assert.notDeepEqual(ids(facts({ selfRead: 'h2' })), ['self-read']);
  const fixRound = { pins: [{ round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' }], lastPin: { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' }, pinAtHead: false };
  assert.deepEqual(ids(facts({ ...fixRound, selfRead: 'h1' })), ['self-read'], 'the fix commit h2 is read before the re-check');
  assert.deepEqual(ids(facts({ ...fixRound, selfRead: 'h2' })), ['fix-round']);
  assert.match(text(facts({ selfRead: '' })), /\$ node \S*sanad\.mjs self-read --repo '\/r\/my repo' --notes \/n --found FOUND/);
});

test('step ids are unique', () => {
  const all = STEPS.map((s) => s.id);
  assert.equal(new Set(all).size, all.length);
});

test('every size has a full path from start to the steps after the push', () => {
  for (const lane of LANES) {
    const path = pathFor(lane).map((s) => s.id);
    assert.equal(path[0], 'start', lane);
    assert.equal(path[path.length - 1], 'after-push', lane);
    for (const need of ['size', 'tests-fix', 'commit', 'review', 'notes', 'fix-round', 'last-round', 'verdict', 'gate', 'ready']) assert.ok(path.includes(need), `${lane} has ${need}`);
  }
  // Text only has no list, no break and no proof; the others have all three.
  for (const id of ['places', 'second-look', 'breaks', 'proof']) {
    assert.equal(pathFor('text').some((s) => s.id === id), false, id);
    for (const lane of ['small', 'medium', 'big']) assert.ok(pathFor(lane).some((s) => s.id === id), `${lane} ${id}`);
  }
  assert.throws(() => pathFor('huge'), /unknown size/);
});

test('the tests-only light path drops the places list and the second look, and keeps the proof', () => {
  const light = pathFor('small', { testsOnlyLight: true }).map((s) => s.id);
  for (const id of ['places', 'second-look', 'places-closed']) assert.equal(light.includes(id), false, id);
  for (const id of ['breaks', 'proof']) assert.equal(light.includes(id), false, id);
  assert.ok(light.includes('review'));
  // Without the owner's switch a tests-only change keeps the whole Small path.
  assert.deepEqual(ids(facts({ testsOnly: true, has: { places: false } })), ['places']);
  assert.notDeepEqual(ids(facts({ testsOnly: true, has: { places: false }, switches: { testsOnlyLane: true } })), ['places']);
});

test('Y5: tests-only lane (switch on and tests only) prints no breaks and no proof step; otherwise both stay', () => {
  // 2026-11-30 (light path A): Big, a path with the break plan.
  const noBreaks = { has: { breaks: false }, testsOnly: true, lane: 'big' };
  assert.ok(ids(facts({ ...noBreaks })).includes('breaks'));
  const on = facts({ ...noBreaks, switches: { testsOnlyLane: true } });
  assert.ok(!ids(on).includes('breaks') && !ids(on).includes('proof'));
  assert.ok(!/breaks\.mjs|red-proof/.test(text(on)));
  // The switch alone is not enough: the change must be tests only.
  assert.ok(ids(facts({ lane: 'big', has: { breaks: false }, testsOnly: false, switches: { testsOnlyLane: true } })).includes('breaks'));
  // The last round of the light lane is done without a proof.
  const pin = { round: 1, kind: 'recheck', commit: 'h2', ref: 'r' };
  const last = facts({ testsOnly: true, switches: { testsOnlyLane: true }, pins: [pin], lastPin: pin, pinAtHead: true, suite: { done: true }, notes: { known: true, all: [], open: [] }, checks: { full: true } });
  assert.ok(!ids(last).includes('last-round'));
  // 2026-12-07 (owner, speed part 1, task 3): the last round ends only after a whole passing run on this tree.
  const unchecked = facts({ testsOnly: true, switches: { testsOnlyLane: true }, pins: [pin], lastPin: pin, pinAtHead: true, suite: { done: true }, notes: { known: true, all: [], open: [] } });
  assert.ok(ids(unchecked).includes('last-round'));
  assert.match(text(unchecked), /pre-review\.mjs --repo '[^']*' --base \S+ --was/);
});

test('Y5: the printed gate command carries --notes, so the goals can be counted', () => {
  const ready = STEPS.find((s) => s.id === 'ready');
  assert.match(ready.lines(ctx, facts()).map((l) => l.text).join('\n'), /verdict --gate --repo .* --notes \/n$/m);
});

// 2026-11-22 (owner): from the stop round on, only a Blocker, a security note and a ticket-line note reopen a round;
// every other open note of the round goes to the owner's list.
// 2026-11-29 (owner, task 2): only a Blocker or a Bug opens a fix past the stop round, and a ticket line not met counts
// as a Bug; a security word in a Gap no longer keeps it off the end list (note 4), and a Bug never goes to it (note 6).
// 2026-12-12 (owner, PR 2 item 6): the stop round is retired; no note goes to the owner list because of a round count.
test('Y5: no note goes to the owner list by round count, past any round (PR 2 item 6)', () => {
  const notes = [
    { n: 1, kind: 'Gap', text: 'a rare timing case on a slow network (RARE)', round: 3 },
    { n: 2, kind: 'Gap', text: 'the saved data is deleted on retry', round: 3 },
    { n: 3, kind: 'Gap', text: 'the ticket line 4 is not met (RARE)', round: 3 },
    { n: 4, kind: 'Gap', text: 'a user may get more permissions (RARE)', round: 3 },
    { n: 5, kind: 'Bug', text: 'T2: the header shows the filter count', round: 3 },
    { n: 6, kind: 'Bug', text: 'the add panel shows "no match" when its first page fails', round: 3 },
  ];
  assert.equal(notes.length, 6);
  assert.equal(typeof stepsTool.askOwner, 'undefined', 'no round-count end list exists');
});

test('a Big task asks the owner for the design only with the switch on', () => {
  assert.equal(pathFor('big').some((s) => s.id === 'design-choice'), false);
  const f = facts({ lane: 'big', git: { ahead: 0 }, switches: { designChoice: true }, restsOn: null, promises: null });
  // 2026-12-15 (owner, 1.5.0 item 38): the plan's "What this change rests on" section is printed beside the design choice.
  // 2026-12-15 (owner, 1.5.0 item 48): and the plan's promises beside them.
  assert.deepEqual(ids(f), ['design-choice', 'rests-on', 'promises']);
  // 2026-11-29 (owner, task 1): the design choice is asked inside the plan, before the go: one stop.
  assert.match(text(f), /ASK, inside the plan before the go \(one stop\): the two designs/);
  assert.notDeepEqual(ids(facts({ lane: 'big', git: { ahead: 0 }, switches: { designChoice: true }, decisions: [{ kind: 'design', words: 'the simple one' }] })), ['design-choice']);
});

// 2026-12-12 (owner, PR 2 item 6): the stop round and sanad.stopRound are retired; askOwner returns no note at any round.
test('a Blocker is never on the owner list, and no round count puts a note there', () => {
  const notes = [
    { n: 1, kind: 'Gap', text: 'a rare timing case on a slow network', round: 2 },
    { n: 2, kind: 'Blocker', text: 'the list is empty for every teacher', round: 2 },
    { n: 3, kind: 'Bug', text: 'a student can read a file of another tenant (access)', round: 2 },
    { n: 4, kind: 'Gap', text: '[T2] the due date is not shown', round: 2 },
    { n: 5, kind: 'Gap', text: 'the saved total changes', round: 2, changesOutcome: true },
    { n: 6, kind: 'Bug', text: 'the crash the ticket names', round: 2, confirmedBug: true },
    { n: 7, kind: 'Gap', text: 'an old rare case from round 1', round: 1 },
  ];
  assert.equal(notes.length, 7);
  assert.equal(typeof stepsTool.askOwner, 'undefined', 'no round count puts a note on the owner list');
  assert.equal(reopensRound(notes[1]), true, 'a Blocker is fixed, never on the owner list');
});

test('[T2.1] past the stop round only a Blocker or a Bug opens a fix; a ticket line not met counts as a Bug; a security word in a Gap does not', () => {
  const at = (kind, text) => ({ n: 1, kind, text, round: 2 });
  assert.equal(reopensRound(at('Blocker', 'two saves at once')), true);
  assert.equal(reopensRound(at('Bug', 'the export crashes on a role named Constructor')), true);
  assert.equal(reopensRound(at('Gap', '[T3] the role does not follow a live switch')), true, 'a ticket line not met');
  assert.equal(reopensRound(at('Gap', 'no test for the access check of the role list')), false, 'a security word alone');
  assert.equal(reopensRound(at('EXTRA TEST', 'a page-level export test')), false);
});

// 2026-12-12 (owner, PR 2 item 6): the stop round is retired. Past any round a Gap is fixed like a Blocker; only a
// Question (or a note that asks the owner) is named for the end list, never asked mid-task.
test('past any round a Gap is still fixed; only a Question is named for the end list', () => {
  const pin = (n, short = false) => ({ round: n, kind: n === 1 ? 'full' : 'recheck', short, commit: 'h1', ref: `refs/sanad/review/t/${n}` });
  const open = [{ n: 4, kind: 'Gap', text: 'a rare case on a slow network' }, { n: 5, kind: 'Blocker', text: 'the save is lost' }, { n: 6, kind: 'Question', text: 'keep the old order?' }];
  const after = { round: 2, pins: [pin(1), pin(2), pin(3, true)], lastPin: pin(3, true), notes: { known: true, all: open, open }, stop: 2 };
  const two = text(facts(after));
  assert.match(two, /FOR THE END LIST \(asked once, at the end; go on with the rest\)/);
  assert.doesNotMatch(two, /ASK THE OWNER/);
  const ownerPart = two.slice(two.indexOf('FOR THE END LIST')).split('\n').filter((l, i) => i === 0 || /^ {4}/.test(l)).join('\n');
  assert.match(ownerPart, /NOTE 6: keep the old order/);
  assert.doesNotMatch(ownerPart, /NOTE [45]/);
  assert.match(two, /the proof and the re-check wait: 2 note\(s\) still to fix and answer \(notes\.mjs answer\): NOTE 4, NOTE 5/);
});

// 2026-11-30 (light path A): on a path with the break plan (Big here); Small and Medium without risk rerun the one-run proof.
// 2026-12-19 (owner, 1.6.3 item 2): the fix round runs no break proof any more (it ran a partial one, --changed-since):
// only the check that the new tests fail on the old code; the whole proof and the suite wait for the last review.
test('after a fix commit the fix round prints --before-proof and the red check, never a break proof', () => {
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' };
  // 2026-12-12 (owner, PR 2 item 1, D1): the checks before the proof no longer hold the proof and the re-check; all
  // three are printed together. (Was 2026-11-23: the proof and the re-check waited for their pass.)
  const unchecked = facts({ round: 1, pins: [pin], lastPin: pin, proof: { done: false }, checks: { beforeProof: false } });
  const first = text(unchecked);
  assert.match(first, /^ {2}\$ node \/g\/pre-review\.mjs --before-proof /m);
  assert.doesNotMatch(first, /BACKGROUND \$ node \/g\/pre-review/);
  assert.doesNotMatch(first, /the checks before the proof have not passed/);
  assert.match(first, /red-proof\.mjs/);
  assert.match(first, /review-brief\.mjs --recheck/);
  const f = facts({ lane: 'big', round: 1, pins: [pin], lastPin: pin, proof: { done: false } });
  assert.deepEqual(ids(f), ['fix-round']);
  const out = text(f);
  assert.doesNotMatch(out, /pre-review\.mjs --before-proof/, 'passed on this code: not printed again');
  assert.match(out, /red-proof\.mjs [^\n]*--then-green --red-check[^\n]*\n {2}the new tests again: red on the old code/);
  assert.doesNotMatch(out, /red-proof\.mjs [^\n]*--breaks|--changed-since/);
  assert.ok(out.includes(stepsTool.FINALS_WAIT), out);
  assert.match(out, /review-brief\.mjs --recheck /);
  assert.doesNotMatch(out, /the last round: the full proof/);
  // 2026-11-25 (owner, "the check fits the change"): the full proof and the suite run once, at the end (the last-round
  // step below), never in a fix round.
  const last = text(facts({ lane: 'big', round: 1, pins: [pin], lastPin: pin, last: true }));
  assert.doesNotMatch(last, /red-proof\.mjs [^\n]*--breaks/);
  assert.doesNotMatch(last, /the last round: the full proof/);
  assert.doesNotMatch(last, /the full suite, once/);
  // After the last check, with no note open: the full proof and the suite, once.
  const re = { round: 2, kind: 'recheck', short: true, commit: 'h2', ref: 'refs/sanad/review/t/2' };
  // 2026-12-22 (third read of 1.6.5): here and below, every round before it is in (roundsIn): a passed re-check no longer skips that.
  const end = text(facts({ lane: 'big', round: 1, pins: [pin, re], lastPin: re, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: false }, notes: { known: true, all: [], open: [] } }));
  assert.match(end, /red-proof\.mjs [^\n]*--breaks [^\n]*--then-green/);
  assert.match(end, /the full suite, once/);   // 2026-12-22 (owner, 1.6.5 addition U): together with the proof
  const proved = text(facts({ lane: 'big', round: 1, pins: [pin, re], lastPin: re, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: true }, notes: { known: true, all: [], open: [] } }));
  assert.match(proved, /the full suite, once/);
});

test('after a clean re-check the full proof and the suite are printed; a suite that passed on this tree is not printed again', () => {
  const pin = { round: 2, kind: 'recheck', commit: 'h2', ref: 'refs/sanad/review/t/2' };
  const f = facts({ lane: 'big', round: 2, pins: [pin], lastPin: pin, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: false } });
  assert.deepEqual(ids(f), ['last-round']);
  const out = text(f);
  assert.match(out, /red-proof\.mjs --repo '\/r\/my repo' --base origin\/staging --old origin\/staging --files web\/a\.ts --breaks \/n\/breaks\.json --then-green/);
  assert.doesNotMatch(out, /--changed-since/);
  assert.match(out, /the full suite, once/);   // 2026-12-22 (owner, 1.6.5 addition U): together with the proof
  const again = facts({ lane: 'big', round: 2, pins: [pin], lastPin: pin, pinAtHead: true, proof: { done: true }, suite: { done: true, receipt: { runId: 'r' } } });
  assert.doesNotMatch(text(again), /the full suite, once/);
  // Small with the suite left to CI names the job and prints no suite run.
  // 2026-12-07 (owner, speed part 1, task 3): the whole checks on this tree come first; then the gate names the CI job.
  const unchecked = facts({ round: 2, pins: [pin], lastPin: pin, pinAtHead: true, proof: { done: true }, suite: { done: true, ci: 'backend-tests' } });
  assert.deepEqual(ids(unchecked), ['last-round']);
  assert.match(text(unchecked), /pre-review\.mjs --repo '[^']*' --base \S+ --was/);
  const ci = facts({ round: 2, pins: [pin], lastPin: pin, pinAtHead: true, proof: { done: true }, suite: { done: true, ci: 'backend-tests' }, checks: { full: true } });
  assert.match(text(ci), /left to CI: backend-tests/);
  assert.doesNotMatch(text(ci), /the full suite, once/);
});

// 2026-11-22 (owner): early review is the default; there is no switch for it.
test('the review starts with the proof once both first runs are in the log, with no switch', () => {
  // 2026-11-30 (owner, part D task 1): once the checks before the proof passed, the first review starts with the proof.
  assert.deepEqual(ids(facts({ checks: { code: true } })), ['proof', 'review']);
  assert.deepEqual(ids(facts({ checks: { code: true }, proof: { early: true } })), ['proof', 'review']);
  assert.ok(!ids(facts({ checks: { code: true }, proof: { early: true }, git: { clean: false } })).includes('review'), 'not on an unsaved tree');
  // The cheap checks have no record of their own, so the proof is printed beside them, not first: the review still starts.
  assert.ok(ids(facts({ checks: { code: undefined }, proof: { early: true } })).includes('review'), 'proof beside the checks');
});

test('a path with a space, a dollar sign, a backtick or Arabic letters is one shell word', () => {
  assert.equal(q('/a/b.md'), '/a/b.md');
  assert.equal(q('/a/my repo'), "'/a/my repo'");
  assert.equal(q('/a/$HOME`x`'), "'/a/$HOME`x`'");
  assert.equal(q("/a/it's"), "'/a/it'\\''s'");
  assert.equal(q('/a/ملف'), "'/a/ملف'");
});

test('the steps printed side by side: the second look with the check lines, the cheap checks with the breaks', () => {
  assert.deepEqual(ids(facts({ has: { siblings: false, check: false } })), ['check-lines', 'second-look']);
  // 2026-12-12 (owner, PR 2 item 8): sanad.lateCheckLines is retired; the second look always starts beside the check lines.
  assert.deepEqual(ids(facts({ has: { siblings: false, check: false }, switches: { lateCheckLines: false } })), ['check-lines', 'second-look']);
  // 2026-12-12 (owner, PR 2 item 1, D1): the review starts beside the cheap checks and the break plan.
  // 2026-12-19 (owner, 1.6.3 item 2): the proof step too, for its red check, which needs no break plan.
  assert.deepEqual(ids(facts({ lane: 'big', has: { breaks: false }, checks: { beforeProof: false } })), ['checks-before-proof', 'breaks', 'proof', 'review']);
  const cheap = text(facts({ lane: 'big', has: { breaks: false }, checks: { beforeProof: false } }));
  assert.match(cheap, /^ {2}\$ node \/g\/pre-review\.mjs --before-proof --repo '\/r\/my repo' --base \S+ --was/m);
  assert.doesNotMatch(cheap, /--part code|BACKGROUND \$ node \/g\/pre-review/);
  assert.doesNotMatch(cheap, /the proof waits until it passes on this commit/);
});

// Re-check 3, 2026-11-23: a full review pinned with a Blocker open holds the proof (its fix changes the code); the
// last round names the command that opens the proof when its checks have not passed.
test('a pinned full review with a note to fix holds the proof; the last round prints the checks command it waits for', () => {
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' };
  const blocker = { n: 1, kind: 'Blocker', text: 'the rows are lost' };
  const held = text(facts({ round: 1, pins: [pin], lastPin: pin, pinAtHead: true, proof: { done: false }, notes: { known: true, all: [blocker], open: [blocker] } }));
  assert.doesNotMatch(held, /red-proof\.mjs/);
  const re = { round: 1, kind: 'recheck', commit: 'h1', ref: 'refs/sanad/review/t/1r' };
  // 2026-12-12 (owner, PR 2 item 1, D1): the proof no longer waits for the checks; both are printed together.
  const last = text(facts({ round: 1, pins: [pin, re], lastPin: re, pinAtHead: true, checks: { beforeProof: false }, proof: { done: false }, notes: { known: true, all: [], open: [] } }));
  assert.doesNotMatch(last, /the proof waits/);
  assert.match(last, /^ {2}\$ node \/g\/pre-review\.mjs --before-proof[^\n]*\n {2}\$ node \/g\/red-proof\.mjs/m);
});

// Re-check, 2026-11-23: at a pinned commit the checks step is over, so the proof step itself names the checks command.
// 2026-12-12 (owner, PR 2 item 1, D1): it prints it beside the proof, which no longer waits for it.
test('a pinned commit without passing checks: the proof step prints the checks command beside the proof', () => {
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' };
  const out = text(facts({ round: 1, pins: [pin], lastPin: pin, pinAtHead: true, checks: { beforeProof: false }, proof: { done: false }, notes: { known: true, all: [], open: [] } }));
  assert.doesNotMatch(out, /the proof waits/);
  assert.match(out, /^ {2}\$ node \/g\/pre-review\.mjs --before-proof[^\n]*\n {2}\$ node \/g\/red-proof\.mjs/m);
});

// 2026-11-23 (owner, one proof per round): the proof is offered only after every code change of the round.
test('one proof per round: the proof is not offered while a note to fix is open; the checks no longer hold it', () => {
  // 2026-12-12 (owner, PR 2 item 1, D1): before the first review the checks, the proof and the review start together.
  assert.deepEqual(ids(facts({ checks: { beforeProof: false } })), ['checks-before-proof', 'proof', 'review']);
  assert.deepEqual(ids(facts({ checks: { beforeProof: true } })), ['proof', 'review'], 'the first review starts beside the proof (2026-11-30)');
  // A fix round: a Bug or a Gap still open holds the proof and the re-check; a Question or a note that asks the owner does not.
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' };
  const round = (open) => text(facts({ lane: 'big', round: 1, pins: [pin], lastPin: pin, notes: { known: true, all: open, open } }));
  const held = round([{ n: 3, kind: 'Bug', text: 'the list skips a row' }]);
  assert.match(held, /the proof and the re-check wait: 1 note\(s\) still to fix and answer \(notes\.mjs answer\): NOTE 3/);
  assert.doesNotMatch(held, /red-proof\.mjs|review-brief\.mjs --recheck/);
  const free = round([{ n: 4, kind: 'Question', text: 'keep the old order?' }, { n: 5, kind: 'Gap', text: 'you decide: a known limit', asks: true }]);
  assert.match(free, /red-proof\.mjs [^\n]*--red-check/);
  assert.match(free, /review-brief\.mjs --recheck/);
  // The builder's own read not recorded for this commit: that step comes first.
  assert.deepEqual(ids(facts({ round: 1, pins: [pin], lastPin: pin, selfRead: 'h1' })), ['self-read']);
});

// 2026-12-11 (owner, PR 1 item 8): only where the commit check would ask for an ID (f.ticket.required, ticketRule).
test('the start step adds --no-ticket when the ticket text file holds no ticket ID and an ID is asked for', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticket-'));
  const cmd = (body, ticket) => {
    const f = facts({ has: { lines: false }, ticket });
    fs.writeFileSync(path.join(dir, 'ticket-text.md'), body);
    return render(due(f), { ...ctx, notes: dir.split(path.sep).join('/') }, f).join('\n');
  };
  const asked = { hasId: false, marked: false, required: true };
  assert.doesNotMatch(cmd('LRK-843 show the date', { ...asked, hasId: true }), /--no-ticket/);
  assert.match(cmd('show the date in the list', asked), /lines\.mjs --from .* --out .* --no-ticket --repo '\/r\/my repo'/);
  assert.doesNotMatch(cmd('show the date in the list', { ...asked, required: false }), /--no-ticket/, 'no ID asked: no mark');
  assert.doesNotMatch(cmd('show the date in the list', { ...asked, marked: true }), /--no-ticket/, 'marked already');
  assert.doesNotMatch(cmd('show the date in the list', undefined), /--no-ticket/, 'no ticket facts: no mark');
  fs.rmSync(dir, { recursive: true, force: true });
});

// 2026-12-12 (owner, PR 2 item 8): sanad.stopRound is retired; steps.mjs prints no switch line for it (sanad.mjs says it
// is retired).
// Review F15 (2026-12-12): switchLines no longer filters retired keys, since sanad.mjs never reads one into switchHits
// (pr2-sanad-fast item 8 checks that); the hits here are the ones readFacts can give.
test('P20: switch lines show scope and origin, none for the retired stop round; the steps print the new tool flags', () => {
  const lines = switchLines({ switchHits: [{ key: 'testsOnlyLane', value: 'true', scope: 'global', origin: '~/.gitconfig' }] });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Owner switch on: sanad\.testsOnlyLane = true \(global; origin: ~\/\.gitconfig\)/);
  const c = { gate: '/g', repo: '/r', notes: '/n', base: 'origin/staging', sides: [{ name: 'api', test: 't', server: true }] };
  const text = (id, f) => render([STEPS.find((s) => s.id === id)], c, f).join('\n');
  assert.match(text('breaks', {}), /--put-file/);
  assert.match(text('start', { switches: { remoteHost: 'pc2' } }), /remote-preflight\.sh --connect[\s\S]*remote-preflight\.sh --db/);
  assert.doesNotMatch(text('start', { switches: { remoteHost: '' } }), /--db/);
  assert.match(text('after-push', {}), /review-brief\.mjs --drop-pins --notes/);
});

// 2026-11-25 (owner, batch x task 2): "It runs when the change touches a page, at the point where the builder would say ready."
test('the ready step prints the browser check for a page side, and nothing for a server-only task', () => {
  const ready = STEPS.find((s) => s.id === 'ready');
  const page = ready.lines(ctx, facts({ switches: { remoteHost: 'pc2' } })).map((l) => l.text).join('\n');
  assert.match(page, /the change touches a page: write \/n\/browser-plan\.json from the ticket \(pages, roles, languages/);
  assert.match(page, /the run below starts the app itself/);
  // Review (2026-12-02): without a test machine, or without its start command, nothing starts the app, and the line says so.
  // 2026-12-11 (owner, PR 1 item 3): the test machine is switches.remoteHost, set only when the owner asked for it in this
  // task; a saved config.remotehost alone starts nothing there.
  const told = (config, remoteHost = '') => ready.lines(ctx, facts({ config, switches: { ...facts().switches, remoteHost } })).map((l) => l.text).join(' ');
  for (const [config, host] of [[{}, ''], [{}, 'pc2'], [{ remotewebup: 'up' }, ''], [{ remotehost: 'pc2', remotewebup: 'up' }, '']]) {
    assert.match(told(config, host), /start the app first at the address of the accounts record/);
    assert.doesNotMatch(told(config, host), /the run below starts the app itself/);
  }
  assert.match(told({ remotehost: 'pc2', remotewebup: 'up' }, 'pc2'), /the run below starts the app itself/);
  assert.doesNotMatch(page, /remote-web\.sh/);
  assert.match(page, /node \/g\/browser-check\.mjs run --notes \/n --repo '\/r\/my repo' --steps-file \/n\/try-it-steps\.json\nits table and screenshot paths go in the final report/);
  assert.ok(page.search(/browser-check\.mjs run/) < page.search(/notes\.mjs verdict --gate/), 'before the gate and ready list');
  const server = ready.lines({ ...ctx, sides: [{ name: 'api', cwd: '/r/my repo/api', test: 'dotnet test', server: true }] }, facts()).map((l) => l.text).join('\n');
  assert.doesNotMatch(server, /browser-check/);
  assert.match(ready.lines({ ...ctx, sides: [{ name: 'tests', test: 'node node_modules/vitest/vitest.mjs run' }] }, facts()).map((l) => l.text).join('\n'), /browser-check\.mjs run/, 'a vitest side holds pages');
  assert.equal(ready.done(facts({ pushed: false })), false, 'the done test is unchanged: nothing reads the browser result');
});

// 2026-12-07 (owner, speed part 3 tasks 1 and 3): the gate types no result and loads no skill file; the gate and ready
// are one command, printed after the PR text.
test('the gate and ready are one printed command, with no typed result and no /gate skill', () => {
  const gate = STEPS.find((s) => s.id === 'gate'), ready = STEPS.find((s) => s.id === 'ready');
  const out = [...gate.lines(ctx, facts()), ...ready.lines(ctx, facts())].map((l) => l.text).join('\n');
  for (const flag of ['--tests', '--build', '--attack', '--security', '--ran', 'real result', '/gate ', 'sanad.mjs ready']) assert.ok(!out.includes(flag), flag);
  assert.match(out, /notes\.mjs verdict --gate --repo .* --notes \/n$/m);
  assert.ok(out.search(/pr-body --repo/) < out.search(/verdict --gate/), 'the PR text first: ready reads it');
});

test('U3: on the tests-only lane the review-brief command has no --proof-log; the normal lane keeps it', () => {
  const pin = { round: 1, kind: 'full', commit: 'h1' };
  const light = facts({ testsOnly: true, switches: { testsOnlyLane: true }, pins: [], git: { clean: true, ahead: 1 } });
  const lightText = text(facts({ ...light, has: { breaks: false } }));
  assert.match(lightText, /review-brief\.mjs --pin/);
  assert.doesNotMatch(lightText, /--proof-log/);
  assert.match(text(facts({ proof: { done: true }, proofLogs: ['/n/proof-page.log'] })), /review-brief\.mjs --pin .*--proof-log \/n\/proof-page\.log/);
  const fix = facts({ testsOnly: true, switches: { testsOnlyLane: true }, pins: [pin], lastPin: pin, pinAtHead: false });
  assert.doesNotMatch(text(fix), /--proof-log/);
});

// 2026-11-30 (light path A task 2): the text path has no break plan: a test file it adds gets the one-run proof.
test('U3: a text-path change that adds a test file has the proof step (one run, no breaks); without a test it has neither', () => {
  assert.equal(pathFor('text', { textProof: true }).some((s) => s.id === 'breaks'), false);
  assert.equal(pathFor('text', { textProof: true }).some((s) => s.id === 'proof'), true);
  assert.equal(pathFor('text').some((s) => s.id === 'proof'), false);
  const withTest = facts({ lane: 'text', size: 'tiny', textProof: true, has: { breaks: false } });
  assert.ok(!ids(withTest).includes('breaks'));
  // The first review starts beside the proof once the checks passed (2026-11-30, part D task 1).
  assert.deepEqual(ids(withTest), ['proof', 'review']);
  assert.match(text(withTest), /red-proof\.mjs [^\n]*--then-green --strict-tests/);
  const noTest = facts({ lane: 'text', size: 'tiny', textProof: false, has: { breaks: false } });
  assert.ok(!ids(noTest).includes('breaks'));
  // The proof log is passed to the brief on this path, as the proof exists.
  const pinned = facts({ lane: 'text', size: 'tiny', textProof: true, proof: { done: true }, proofLogs: ['/n/proof-page.log'] });
  assert.match(text(pinned), /--proof-log/);
  // The last round asks for the proof on the text path with a test, and not without one.
  const pin = { round: 2, kind: 'recheck', commit: 'h2', ref: 'r' };
  // (2026-12-07, speed part 1, task 3: the whole checks passed on this tree, so only the proof can keep the step.)
  const last = (textProof) => facts({ lane: 'text', size: 'tiny', textProof, pins: [pin], lastPin: pin, pinAtHead: true, suite: { done: true }, notes: { known: true, all: [], open: [] }, checks: { full: true } });
  assert.ok(ids(last(true)).includes('last-round'));
  assert.ok(!ids(last(false)).includes('last-round'));
});

// 2026-11-20 (timed task): a page proof and a server proof make two logs; the printed review-brief command named one,
// and the author joined the files by hand. Every proof log of the notes folder goes in, as one comma list.
test('the review step passes every proof log of the folder; before any log exists, one per side', () => {
  const two = text(facts({ proof: { done: true }, proofLogs: ['/n/proof-page.log', '/n/proof-server.log'] }));
  assert.match(two, /review-brief\.mjs --pin .*--proof-log \/n\/proof-page\.log --proof-log \/n\/proof-server\.log /);
});

// 2026-11-20 (fix round): one quoted --proof-log per log (a folder name may hold a comma); with no log on disk the
// option is left out, never the name of a file that is not there.
test('the review step names one --proof-log per existing log, and none when no log exists', () => {
  const commaDir = text(facts({ proof: { done: true }, proofLogs: ['/n,x/proof-page.log', '/n,x/proof-server.log'] }));
  assert.match(commaDir, /--proof-log \/n,x\/proof-page\.log --proof-log \/n,x\/proof-server\.log /);
  assert.doesNotMatch(text(facts({ proof: { done: true } })), /--proof-log/);
  assert.doesNotMatch(text(facts({ proof: { done: true }, proofLogs: [] })), /--proof-log/);
});

// 2026-11-25 (owner, "the checks pass the first time"): the printed steps prepare the checks, never offer the full
// checks before the proof, and say where the suite receipt goes.
test('before the checks the three steps that failed most in test 4 are printed, in order', () => {
  const out = text(facts({ checks: { beforeProof: false } }));
  const at = (re) => out.search(re);
  assert.ok(at(/1\) the places of the changed code: node \/g\/places\.mjs --refresh \/n\/places\.md --repo '\/r\/my repo' --add-changed --base origin\/staging/) >= 0, out);
  assert.ok(at(/2\) one commit on the base/) > at(/1\) the places/));
  assert.ok(at(/3\) each new test has its \[Cn\] tag in its title and quotes its ticket line/) > at(/2\) one commit/));
  assert.ok(at(/pre-review\.mjs --before-proof/) > at(/3\) each new test/));
});

test('the full checks are never offered before the proof: the review step and the last round print --before-proof only', () => {
  // The review step, with the proof not done for this code.
  const step = STEPS.find((s) => s.id === 'review');
  const review = step.lines(ctx, facts({ proof: { done: false, early: true }, checks: { beforeProof: false } })).map((l) => l.text).join('\n');
  assert.doesNotMatch(review, /pre-review\.mjs --repo '[^']*' --base \S+ --was/, 'no full checks before the proof');
  assert.match(review, /pre-review\.mjs --before-proof/);
  // 2026-12-07 (owner, speed part 1, task 3): checks that passed on this tree are not printed again.
  assert.doesNotMatch(step.lines(ctx, facts({ proof: { done: false, early: true } })).map((l) => l.text).join('\n'), /pre-review\.mjs/);
  assert.doesNotMatch(step.lines(ctx, facts({ proof: { done: true }, checks: { full: true } })).map((l) => l.text).join('\n'), /pre-review\.mjs/);
  assert.match(review, /the full checks run after the proof/);
  assert.match(step.lines(ctx, facts({ proof: { done: true } })).map((l) => l.text).join('\n'), /pre-review\.mjs --repo '[^']*' --base \S+ --was/);
  const pin = { round: 1, kind: 'recheck', commit: 'h2', ref: 'refs/sanad/review/t/1' };
  const last = text(facts({ round: 1, pins: [pin], lastPin: pin, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: false } }));
  assert.doesNotMatch(last, /pre-review\.mjs --repo '[^']*' --base \S+ --was/);
  assert.match(last, /the full checks run after the proof/);
  // With the proof done, the full checks are offered.
  const done = text(facts({ round: 1, pins: [pin], lastPin: pin, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: true } }));
  assert.match(done, /pre-review\.mjs --repo '[^']*' --base \S+ --was/);
  // Review finding: when the proof and the suite are both done, the last round is over; the full checks still come,
  // before the verdict line.
  // 2026-12-07 (owner, speed part 1, task 3): the last round holds the full checks, so the verdict line waits for them.
  const over = text(facts({ round: 1, pins: [pin], lastPin: pin, pinAtHead: true, proof: { done: true }, suite: { done: true, receipt: { runId: 'r' } } }));
  assert.match(over, /pre-review\.mjs --repo '[^']*' --base \S+ --was/);
  assert.doesNotMatch(over, /notes\.mjs verdict --review/, over);
  const checked = text(facts({ round: 1, pins: [pin], lastPin: pin, pinAtHead: true, proof: { done: true }, suite: { done: true, receipt: { runId: 'r' } }, checks: { full: true } }));
  assert.match(checked, /notes\.mjs verdict --review/);
  assert.doesNotMatch(checked, /pre-review\.mjs/, 'passed on this tree: not printed again');
  // Review finding (Claude): an early full review with no note never reaches the last round; the full checks still
  // come once the proof is done, before the verdict.
  const full = { round: 1, kind: 'full', commit: 'h2', ref: 'refs/sanad/review/t/1' };
  const early = text(facts({ round: 1, pins: [full], lastPin: full, pinAtHead: true, proof: { done: true }, reviewReported: true, notes: { known: true, all: [], open: [] } }));
  assert.ok(early.search(/pre-review\.mjs --repo '[^']*' --base \S+ --was/) >= 0 && early.search(/pre-review\.mjs --repo '[^']*' --base \S+ --was/) < early.search(/notes\.mjs verdict --review/), early);
});

test('the suite step says where its receipt goes, and asks for the suite command when the task names none', () => {
  const pin = { round: 1, kind: 'recheck', commit: 'h2', ref: 'refs/sanad/review/t/1' };
  const named = text(facts({ round: 1, pins: [pin], lastPin: pin, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: true }, suite: { done: false, mark: 'npm run test' } }));
  assert.match(named, /its receipt goes in \/n\/evidence \(the spec's outputRoot\), with the command the task names: npm run test/);
  const none = text(facts({ round: 1, pins: [pin], lastPin: pin, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: true }, suite: { done: false, mark: '' } }));
  assert.match(none, /first name the suite command: node \/g\/sanad\.mjs start --repo '\/r\/my repo' --notes \/n --suite "<the full suite command>"; its receipt goes in \/n\/evidence/);
});

// Owner list (PR 3 item 12): the text lane and the tests-only lane have no places list, so the refresh would be a
// usage error there.
test('the checks before the proof print the places refresh only where a places list exists', () => {
  const lines = (c, f) => STEPS.find((s) => s.id === 'checks-before-proof').lines(c, f).map((l) => l.text).join('\n');
  const prep = facts({ checks: { beforeProof: false } });
  assert.match(lines(ctx, prep), /places\.mjs --refresh/);
  assert.doesNotMatch(lines({ ...ctx, lane: 'text' }, facts({ lane: 'text', checks: { beforeProof: false } })), /places\.mjs --refresh/);
  assert.doesNotMatch(lines(ctx, facts({ testsOnly: true, switches: { testsOnlyLane: true }, checks: { beforeProof: false } })), /places\.mjs --refresh/);
  assert.match(lines({ ...ctx, lane: 'text' }, facts({ lane: 'text', checks: { beforeProof: false } })), /one commit on the base/);
});

// Owner list (speed item 10, batch x item 9): a printed command with its note in brackets after it fails with a syntax
// error when pasted whole into bash. A command line holds only the command; its note is a plain line of its own.
test('no printed command line carries a note in brackets after the command', () => {
  const pin = { round: 1, kind: 'recheck', commit: 'h1', ref: 'refs/sanad/review/t/1' };
  const shapes = [
    facts({ has: { lines: false }, installs: [{ dir: 'C:/w/web', command: 'npm ci' }] }),
    facts({ git: { clean: false, changed: true, ahead: 0 }, ticket: { hasId: false, marked: false, required: true } }),
    facts({ selfRead: '' }),
    facts({ round: 1, pins: [pin], lastPin: pin, pinAtHead: false, notes: { known: true, all: [{ n: 1 }], open: [] } }),
    facts({ pushed: true }),
  ];
  const bad = [];
  for (const f of shapes) {
    for (const s of STEPS) {
      let lines = [];
      try { lines = s.lines({ ...ctx, sides: [...ctx.sides, { name: 'api', cwd: '/r/my repo/api', test: 'dotnet test', server: true }] }, f); } catch { continue; }
      for (const l of lines) if (!l.plain && /\s{2,}\(/.test(l.text)) bad.push(`${s.id}: ${l.text}`);
    }
  }
  const ready = STEPS.find((s) => s.id === 'ready').lines(ctx, facts({ switches: { remoteHost: 'pc2' } }));
  for (const l of ready) if (!l.plain && /\s{2,}\(/.test(l.text)) bad.push(`ready: ${l.text}`);
  assert.deepEqual(bad, []);
});

// 2026-12-12 (owner, PR 2 item 6: "budgets and the round count are shown, never a stop"): a time budget that is used
// up sends no note to the end list; every note to fix is still fixed. (Was 2026-11-30, light path A task 3.)
test('[A3.3] budget used up: a Gap and a Bug are both still fixed; no end-list line comes from the budget', () => {
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' };
  const open = [{ n: 4, kind: 'Gap', text: 'no test for a value of 0' }, { n: 5, kind: 'Bug', text: 'the total is a day off' }];
  const base = { lane: 'big', round: 1, pins: [pin], lastPin: pin, notes: { known: true, all: open, open } };
  const spent = text(facts({ ...base, budget: { size: 'big', minutes: 75, used: 80, over: true, reached: true, from: 'default' } }));
  assert.match(spent, /2 note\(s\) still to fix and answer \(notes\.mjs answer\): NOTE 4, NOTE 5/);
  assert.doesNotMatch(spent, /FOR THE END LIST|BUDGET REACHED/);
  const f = facts({ ...base, pinAtHead: true, proof: { done: true }, notes: { known: true, all: [open[0]], open: [open[0]] }, budget: { size: 'big', minutes: 75, used: 80, over: true, reached: true, from: 'default' } });
  const out = STEPS.find((s) => s.id === 'verdict').lines(ctx, f).map((l) => l.text).join('\n');
  assert.doesNotMatch(out, /time budget/);
});

// 2026-12-12 (owner, PR 2 item 6): the stop round is retired: on every size a Gap of a short check after round 1 is
// still fixed, never sent to the end list by a round count. (Was 2026-11-30, light path A task 1.)
test('[A1.2] no size stops after a round: a Gap of the short check after round 1 is fixed like a Blocker', () => {
  const pin = (n, short = false) => ({ round: n, kind: n === 1 ? 'full' : 'recheck', short, commit: 'h1', ref: `refs/sanad/review/t/${n}` });
  const open = [{ n: 4, kind: 'Gap', text: 'a rare case on a slow network' }, { n: 5, kind: 'Blocker', text: 'the save is lost' }];
  const after = text(facts({ round: 1, pins: [pin(1), pin(2, true)], lastPin: pin(2, true), notes: { known: true, all: open, open }, stop: 1 }));
  assert.doesNotMatch(after, /FOR THE END LIST/);
  assert.match(after, /still to fix and answer \(notes\.mjs answer\): NOTE 4, NOTE 5/);
});

test('[A1.1] the break plan: Big always, Medium only with a risk signal, Small and text never; without it the proof is one run', () => {
  assert.equal(typeof stepsTool.breakPlan, 'function', 'steps.mjs has breakPlan');
  assert.equal(stepsTool.breakPlan({ lane: 'big' }), true);
  assert.equal(stepsTool.breakPlan({ lane: 'medium', riskSignals: ['query'] }), true);
  assert.equal(stepsTool.breakPlan({ lane: 'medium', riskSignals: null }), true, 'a size check that could not be read counts as a risk');
  assert.equal(stepsTool.breakPlan({ lane: 'medium', riskSignals: [] }), false);
  assert.equal(stepsTool.breakPlan({ lane: 'small', riskSignals: ['query'] }), false);
  assert.equal(stepsTool.breakPlan({ lane: 'text' }), false);
  // Small: no breaks step; the proof line is the one-run proof (no --breaks, --strict-tests).
  const small = facts({ has: { breaks: false }, checks: { beforeProof: true } });
  assert.deepEqual(ids(small), ['proof', 'review'], 'the first review starts beside the proof (part D task 1)');
  const line = text(small);
  assert.doesNotMatch(line, /--breaks|breaks\.mjs/);
  assert.match(line, /red-proof\.mjs --repo '\/r\/my repo' --base origin\/staging --old origin\/staging --files web\/a\.ts --then-green --strict-tests --log \/n\/proof-page\.log/);
  // Medium without a risk signal: the same; with one: the breaks step comes first.
  assert.deepEqual(ids(facts({ lane: 'medium', riskSignals: [], has: { breaks: false } })), ['proof', 'review']);
  // 2026-12-12 (owner, PR 2 item 1, D1): the review starts beside the break plan; the whole proof still waits for it
  // (2026-12-19, 1.6.3 item 2: and for the last review; its red check starts now).
  assert.deepEqual(ids(facts({ lane: 'medium', riskSignals: ['contract'], has: { breaks: false } })), ['breaks', 'proof', 'review']);
});

test('[A2.7] on a path with the break plan a proof entry with no breaks is no proof; on Small it is', () => {
  const oneRun = { done: true, withBreaks: false, early: false, breaks: 0, entries: 1, progress: [], logs: [] };
  const step = STEPS.find((s) => s.id === 'proof');
  assert.equal(step.done(facts({ proof: oneRun })), true, 'small: the one-run proof is the proof');
  assert.equal(step.done(facts({ lane: 'big', proof: oneRun })), false, 'big: the break proof is needed');
  assert.equal(step.done(facts({ lane: 'big', proof: { ...oneRun, withBreaks: true, breaks: 3 } })), true);
});

test('[A1.6] "go quick": the path keeps the places, the code and the tests with their proof, and has no review step', () => {
  assert.ok(Array.isArray(stepsTool.QUICK_SKIP), 'steps.mjs has QUICK_SKIP');
  const quick = pathFor('small', { quick: true }).map((s) => s.id);
  for (const id of ['review', 'notes', 'fix-round', 'last-round', 'verdict', 'second-look']) assert.equal(quick.includes(id), false, id);
  for (const id of ['places', 'places-closed', 'tests-fix', 'commit', 'proof', 'gate', 'ready']) assert.ok(quick.includes(id), id);
  // After the proof the next step is the gate, never the review.
  const f = facts({ quick: { words: 'go quick' }, proof: { done: true, withBreaks: false }, checks: { beforeProof: true } });
  assert.ok(!ids(f).includes('review'), ids(f).join(','));
  assert.equal(ids(f)[0], 'gate');
  // Without the owner's words the review stays.
  assert.ok(ids(facts({ proof: { done: true, withBreaks: false } })).includes('review'));
});

// 2026-12-19 (owner, 1.6.3 item 2): no size runs a full suite before the last review (Medium ran the page suite early).
test('[A1.4] no size runs the page suite before the review', () => {
  const f = (lane) => facts({ lane, checks: { beforeProof: false }, suite: { done: false, ci: '', mark: 'npm test', run: 'node evidence.mjs --spec page.json' } });
  for (const lane of ['small', 'medium', 'big']) assert.doesNotMatch(text(f(lane)), /the page suite is fast|--spec page\.json/, lane);
});

// ---- Review of light path A (2026-12-01) ----
// Hole 4: a Medium change that gets a risk signal after the review: the fix round printed --breaks breaks.json, which was
// never made. Now the break plan comes first, and the break proof runs whole.
// 2026-12-19 (owner, 1.6.3 item 2): the plan is still made in the fix round; the break proof waits for the last review.
test('[H1.4] medium with a risk signal after the review: the fix round makes the break plan; the break proof comes after the last review', () => {
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' };
  const f = facts({ lane: 'medium', size: 'medium', riskSignals: ['query'], round: 1, pins: [pin], lastPin: pin, proof: { done: false, breaksEver: false }, has: { breaks: false } });
  const out = text(f);
  // 2026-12-22 (owner, 1.6.5 addition U): the whole proof starts beside the last re-check, so its plan is made now.
  assert.match(out, /the break plan is not made yet: make it now; the whole proof beside the last re-check needs it/);
  assert.match(out, /breaks\.mjs seed --breaks \/n\/breaks\.json/);
  assert.match(out, /breaks\.mjs add --breaks \/n\/breaks\.json/);
  assert.match(out, /red-proof\.mjs [^\n]*--red-check/);
  assert.doesNotMatch(out, /red-proof\.mjs [^\n]*--breaks|--changed-since/, 'no break runs before the last review');
  // The plan filled in since: it is not asked for again, and still no break runs.
  const filled = text(facts({ lane: 'medium', size: 'medium', riskSignals: ['query'], round: 1, pins: [pin], lastPin: pin, proof: { done: false, breaksEver: false }, has: { breaks: true } }));
  assert.doesNotMatch(filled, /breaks\.mjs seed|--changed-since/);
  assert.doesNotMatch(filled, /red-proof\.mjs [^\n]*--breaks/);
  // The re-check passed: the whole break proof, once.
  const passed = { round: 2, kind: 'recheck', commit: 'h2' };
  const made = text(facts({ lane: 'medium', size: 'medium', riskSignals: ['query'], round: 2, pins: [pin, passed], lastPin: passed, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: false }, has: { breaks: true } }));
  assert.doesNotMatch(made, /breaks\.mjs seed|--changed-since/);
  assert.match(made, /red-proof\.mjs [^\n]*--breaks \/n\/breaks\.json/);
  // A text change with no proof step gets no proof in its fix round (review round 2, H1).
  assert.doesNotMatch(text(facts({ lane: 'text', size: 'tiny', round: 1, pins: [pin], lastPin: pin, proof: { done: false } })), /red-proof\.mjs/);
  // The last round after a re-check names the plan too when it is still missing.
  const re = { round: 2, kind: 'recheck', commit: 'h2' };
  const last = text(facts({ lane: 'medium', size: 'medium', riskSignals: ['query'], round: 1, pins: [pin, re], lastPin: re, pinAtHead: true, proof: { done: false }, has: { breaks: false }, notes: { known: true, all: [], open: [] } }));
  assert.match(last, /breaks\.mjs seed --breaks/);
});

// Hole 2 (steps): with the suite left to CI the gate step names the focused tests' evidence run.
test('[H1.5] small: the gate step asks for the focused tests through the evidence helper, not the full suite', () => {
  const f = facts({ pins: [{ round: 1, kind: 'full', commit: 'h2' }], lastPin: { round: 1, kind: 'full', commit: 'h2' }, pinAtHead: true, round: 1, proof: { done: true, withBreaks: false }, suite: { done: true, ci: 'ci: full', focused: null, focusedRun: 'node /g/evidence.mjs --spec /n/evidence/focus.json' }, pushed: false });
  const gate = STEPS.find((s) => s.id === 'gate');
  const out = gate.lines(ctx, f).map((l) => l.text).join('\n');
  assert.match(out, /left to CI: ci: full/);
  assert.match(out, /the focused tests, once, through the evidence helper, on this tree: node \/g\/evidence\.mjs --spec \/n\/evidence\/focus\.json/);
  assert.equal(gate.done(f), false);
  assert.equal(gate.done({ ...f, suite: { ...f.suite, focused: { runId: 'x' } } }), true);
});

// Review round 2 (H3): after "go quick" an early suite receipt never ends the gate step, the only one with the full checks.
test('[R1.1] go quick: the gate step stays printed, with the full checks, though the suite already has a receipt', () => {
  const f = facts({ lane: 'medium', size: 'medium', riskSignals: [], quick: { words: 'go quick' }, proof: { done: true, withBreaks: false }, suite: { done: true, receipt: { runId: 'r1' }, ci: '', mark: 'full' } });
  const ids = due(f).map((s) => s.id);
  assert.ok(ids.includes('gate'), ids.join(', '));
  assert.match(text(f), /pre-review\.mjs --repo (?:'[^']*'|\S+) --base \S+ --was [^\n]*--notes \/n$/m);
});
