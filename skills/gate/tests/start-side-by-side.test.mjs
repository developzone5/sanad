// 2026-11-28 (owner, batch b task 3): the start of a task runs side by side. While the builder reads the ticket and the
// code, a helper runs the places search, and the second look starts as soon as places.md exists; the plan waits for
// both. The tests are written by a helper beside the fix, from the ticket and check lines, never from the fix's code.
// Text and printed steps only: no guard changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STEPS, due, render } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const reference = path.join(here, '..', '..', 'sanad', 'reference');
const lf = (file) => fs.readFileSync(path.join(reference, file), 'utf8').replace(/\r\n/g, '\n');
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
  assert.match(text, /side by side: while you read the ticket and the code, the START command below runs the places search/);
  // 2026-12-07 (owner, speed part 1, task 1): one command runs the start's routine steps, in order.
  assert.match(text, /^START: one command runs the lines, the places search, the check lines and the second look's brief, in order: node G\/sanad\.mjs start --repo R --notes N --names NAMES --data DATA/m);
  const later = facts({ lines: true, places: true, check: true, siblings: true });
  assert.doesNotMatch(render(due(later), ctx, later).join('\n'), /^START:/m, 'not once the second look is recorded');
  assert.match(text, /when places\.md exists, launch the second look at once; the check lines and the plan wait for both answers, before any code/);
  // Once the places list exists, the check lines and the second look are printed together.
  assert.deepEqual(due(facts({ lines: true, places: true })).map((s) => s.id), ['check-lines', 'second-look']);
});

test('the tests-and-fix step prints the test helper beside the fix', () => {
  const lines = step('tests-fix').lines(ctx, facts()).map((l) => l.text).join('\n');
  assert.match(lines, /side by side: a sonnet-worker writes the tests from the ticket lines and the check lines \(with the planned breaks in words\), never from the fix's code, while you write the fix; .*read and own its diff before the commit/);
  // 2026-11-29 (owner, task 4 item 3): its brief says each ticket line is quoted word for word.
  assert.match(lines, /its brief says each test quotes its ticket line word for word in a comment above it, with the \[Cn\] tag in its title/);
});

test('loop.md says it in Step 1 and Step 3, stays under 14,000 bytes, and keeps its two fixed lines', () => {
  const loop = lf('loop.md');
  assert.ok(Buffer.byteLength(loop) < 14000, `loop.md is ${Buffer.byteLength(loop)} bytes`);
  assert.match(loop, /3\. \*\*Read the code\.\*\* .*`sanad\.mjs start --names` runs item 4 and item 6's brief at once; the plan waits for both\./);
  assert.match(loop, /1\. \*\*Tests\.\*\* A `sonnet-worker` writes them beside the fix, from the ticket and check lines and the planned breaks, never from the fix's code; I own its diff\./);
  for (const fixed of ['Never reword a line to pass a lock.', 'Nothing else becomes a check line.']) assert.ok(loop.includes(fixed), fixed);
});

test('every line cut from loop.md keeps its twin in loop-rare-cases.md, word for word', () => {
  const loop = lf('loop.md'), rare = lf('loop-rare-cases.md');
  for (const cut of [
    'A server change: also warm the proof copies in the background.',
    'Create the test data yourself; give a direct link, the account and at most three actions, each with its exact value and expected result. `remote-web.sh stop` when the user reports.',
    'A set-aside note (separate PR, known limit) keeps its cause and file:line; a later fix that calls or copies that code checks the fault there.',
  ]) {
    assert.ok(rare.includes(cut), 'twin missing: ' + cut);
    assert.ok(!loop.includes(cut), 'still in loop.md: ' + cut);
  }
  // The loop points at the twins.
  assert.match(loop, /Server proofs: Warm copies in \[loop-rare-cases\.md\]\(loop-rare-cases\.md\)\./);
  assert.match(loop, /the rest: Browser check in \[loop-rare-cases\.md\]\(loop-rare-cases\.md\)\./);
});

// Owner list (batch b, items 7 and 8): the tests step said "write the tests, then the fix" above "a helper writes the
// tests beside the fix", and named sonnet-worker on a Codex task; with sanad.lateCheckLines false the start said to
// launch the second look when places.md exists, though it then waits for check.md.
test('the tests step says one order and names the helper of the task engine', () => {
  const claude = step('tests-fix').lines(ctx, facts()).map((l) => l.text).join('\n');
  assert.doesNotMatch(claude, /write the tests, then the fix/);
  assert.match(claude, /^write the fix of the rule in every place that shares it/m);
  const codex = step('tests-fix').lines({ ...ctx, engine: 'codex' }, facts()).map((l) => l.text).join('\n');
  assert.match(codex, /side by side: a sanad-worker writes the tests/);
  assert.doesNotMatch(codex, /sonnet-worker/);
});

test('with late check lines off, the start launches the second look once check.md exists', () => {
  const late = facts();
  late.switches = { ...late.switches, lateCheckLines: false };
  const text = render(due(late), ctx, late).join('\n');
  assert.match(text, /launch the second look once check\.md exists/);
  assert.doesNotMatch(text, /when places\.md exists, launch the second look at once/);
  const codex = render(due(facts()), { ...ctx, engine: 'codex' }, facts()).join('\n');
  assert.match(codex, /^START: /m);
});
