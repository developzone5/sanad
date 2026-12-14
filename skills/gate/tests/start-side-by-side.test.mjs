// 2026-11-28 (owner, batch b task 3): the start of a task runs side by side. While the builder reads the ticket and the
// code, a helper runs the places search, and the second look starts as soon as places.md exists; the plan waits for
// both. The tests are written by a helper beside the fix, from the ticket and check lines, never from the fix's code.
// 2026-12-10 (plugin PR, Part 4): the tests of loop.md's words and of the printed prose went; what steps.mjs decides
// stays: which steps are due, the START command, and which helper agent the tests step names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, due, render } from '../scripts/steps.mjs';

const step = (id) => STEPS.find((s) => s.id === id);
const ctx = { gate: 'G', lane: 'small', repo: 'R', notes: 'N', base: 'origin/x', engine: 'claude', size: 'small', textProof: false, ticket: '', sides: [] };
// The facts of a task that was just started: no lines file yet.
const facts = (has = {}) => ({
  lane: 'small', size: '', textProof: false, testsOnly: false, pins: [], lastPin: null, decisions: [], suite: {}, proof: {}, checks: {}, notes: { known: false, all: [], open: [] },
  switches: { remoteHost: '', testsOnlyLane: false, designChoice: false, lateCheckLines: true },
  has: { lines: false, places: false, siblings: false, check: false, size: false, breaks: false, ...has },
  open: { places: 0, siblings: 0 }, git: { ahead: 0, changed: false, clean: true, tree: '', head: '' },
});

test('the start prints the places search beside it, with the side-by-side line', () => {
  const steps = due(facts());
  assert.deepEqual(steps.map((s) => s.id), ['start', 'places']);
  const text = render(steps, ctx, facts()).join('\n');
  // 2026-12-07 (owner, speed part 1, task 1): one command runs the start's routine steps, in order.
  assert.match(text, /^START: .*node G\/sanad\.mjs start --repo R --notes N --names NAMES --data DATA/m);
  const later = facts({ lines: true, places: true, check: true, siblings: true });
  assert.doesNotMatch(render(due(later), ctx, later).join('\n'), /^START:/m, 'not once the second look is recorded');
  // Once the places list exists, the check lines and the second look are printed together.
  assert.deepEqual(due(facts({ lines: true, places: true })).map((s) => s.id), ['check-lines', 'second-look']);
});

// Owner list (batch b, items 7 and 8): the tests step named sonnet-worker on a Codex task.
// 2026-12-10 (plugin PR): a Claude task names the plugin agent sanad:sonnet-worker; the Codex role keeps its name.
test('the tests step names the helper of the task engine', () => {
  const claude = step('tests-fix').lines(ctx, facts()).map((l) => l.text).join('\n');
  assert.match(claude, /\bsanad:sonnet-worker\b/);
  const codex = step('tests-fix').lines({ ...ctx, engine: 'codex' }, facts()).map((l) => l.text).join('\n');
  assert.match(codex, /\bsanad-worker\b/);
  assert.doesNotMatch(codex, /sonnet-worker/);
});

// 2026-12-12 (owner, PR 2 item 8): sanad.lateCheckLines is retired: the second look starts beside the check lines even
// with the old switch set false; the start command is printed either way.
test('the retired late-check-lines switch no longer holds the second look', () => {
  const late = (has) => { const f = facts(has); f.switches = { ...f.switches, lateCheckLines: false }; return f; };
  assert.deepEqual(due(late({ lines: true, places: true })).map((s) => s.id), ['check-lines', 'second-look']);
  assert.deepEqual(due(late({ lines: true, places: true, check: true })).map((s) => s.id), ['second-look']);
  const codex = render(due(facts()), { ...ctx, engine: 'codex' }, facts()).join('\n');
  assert.match(codex, /^START: /m);
});
