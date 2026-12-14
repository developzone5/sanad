// 2026-12-12 (owner, PR 2): the review rounds.
//   item 4 (D4): the last round runs the partial proof (what changed since the review before) where the facts' reader
//     counts it; the whole proof only when the fix touched a shared helper whose callers cannot be found;
//   item 5 (D5): no question in the middle of a task: a Question gets the safe default, recorded for the end list;
//   item 6 (D6): the time budget and the round count are shown, never a stop: no note goes to the end list because of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// Review F15 (2026-12-12): askOwner (a stub) is gone from steps.mjs; [D6] asserts it is not exported.
import { STEPS, due, render, roundPlan, waitsForOwner } from '../scripts/steps.mjs';
import * as stepsTool from '../scripts/steps.mjs';

const state = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-steps-rounds-'));
process.env.SANAD_STATE_DIR = state;
test.after(() => fs.rmSync(state, { recursive: true, force: true }));

function facts(over = {}) {
  const base = {
    lane: 'big', size: 'big', testsOnly: false, last: false, round: 1, stop: 2, base: 'origin/staging', installs: [],
    switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: true, places: false, siblings: true, check: true, size: true, breaks: true },
    open: { places: 0, siblings: 0 },
    git: { head: 'h3', headTree: 't3', tree: 't3', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false, reviewReported: false,
    proof: { done: false, early: false, breaks: 2, entries: 1, progress: [], logs: [] },
    checks: { beforeProof: true },
    suite: { done: true, receipt: null, ci: 'ci', mark: '', focused: { runId: 'r' }, focusedRuns: [] },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h3',
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? { ...base[k], ...v } : v;
  return base;
}
const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'b', engine: 'claude', size: 'big', lane: 'big', sides: [{ name: 'api', cwd: '', test: 'dotnet test', fixFiles: ['src/a.cs'] }] };
const text = (f) => render(due(f), ctx, f).join('\n');
const proofLines = (f) => roundPlan(ctx, f).lines.filter((l) => /red-proof/.test(l.text)).map((l) => l.text);
const full = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' };
const fix = { round: 2, kind: 'recheck', commit: 'h2', ref: 'refs/sanad/review/t/2' };
const again = { round: 3, kind: 'recheck', commit: 'h3', ref: 'refs/sanad/review/t/3' };
// After a re-check of this commit that reported with no open note: the last round.
const last = (proof = {}) => facts({ pins: [full, fix, again], lastPin: again, pinAtHead: true, reviewReported: true, proof });

// Review F9 (2026-12-12): f.proof.partialCounts and f.proof.wholeNeeded were never set by any reader; they are gone. The
// last round keeps the whole proof (the push guard reads it, decision I11); a fix round reruns only what the fix affects.
test('[D4][F9] the last round always runs the whole proof: a leftover partialCounts fact changes nothing', () => {
  for (const proof of [{}, { partialCounts: true }]) {
    const p = proofLines(last(proof));
    assert.equal(p.length, 1);
    assert.doesNotMatch(p[0], /--changed-since/, JSON.stringify(proof));
    assert.doesNotMatch(text(last(proof)), /red-proof\.mjs [^\n]*--changed-since/, JSON.stringify(proof));
  }
  // Always: also while the checks before the proof have not passed yet. They no longer hold the proof (D1), so the last
  // round runs the whole proof beside them; before PR 2 it waited for them.
  const early = facts({ pins: [full, fix, again], lastPin: again, pinAtHead: true, reviewReported: true, checks: { beforeProof: false } });
  const p = proofLines(early);
  assert.equal(p.length, 1, 'the whole proof starts beside the checks before the proof');
  assert.doesNotMatch(p[0], /--changed-since/);
  assert.doesNotMatch(text(early), /the proof waits: the checks before the proof/);
});

test('[D4][F9] a fix round runs the partial proof since the review before; a leftover wholeNeeded fact changes nothing', () => {
  for (const proof of [{}, { wholeNeeded: true }]) {
    const out = text(facts({ pins: [full], lastPin: full, proof }));
    assert.match(out, /red-proof\.mjs [^\n]*--changed-since refs\/sanad\/review\/t\/1 /, JSON.stringify(proof));
    assert.doesNotMatch(out, /shared helper whose callers cannot be found/);
  }
  // Right after the fix commit the checks before the proof have not passed yet: they no longer hold the partial proof
  // (D1); before PR 2 the fix round printed "the proof and the re-check wait" instead.
  const early = text(facts({ pins: [full], lastPin: full, checks: { beforeProof: false } }));
  assert.match(early, /red-proof\.mjs [^\n]*--changed-since refs\/sanad\/review\/t\/1 /);
  assert.doesNotMatch(early, /the proof and the re-check wait/);
  // The break proof runs whole until a break run of this task passed, with its reason.
  const out = text(facts({ pins: [full], lastPin: full, proof: { breaksEver: false } }));
  assert.match(out, /red-proof\.mjs (?:(?!--changed-since)[^\n])*\n {2}the break proof, whole: no break run of this task has passed yet/);
});

test('[D5] a Question is never asked mid-task: the notes step takes the safe default and records it', () => {
  const q = { n: 2, kind: 'Question', text: 'drop the old export button? it cannot be undone' };
  const f = facts({ pins: [full], lastPin: full, pinAtHead: true, reviewReported: true, notes: { known: true, all: [q], open: [q] } });
  const step = STEPS.find((s) => s.id === 'notes').lines(ctx, f).map((l) => l.text).join('\n');
  assert.doesNotMatch(step, /ask --now|at once/);
  assert.match(step, /A Question is never asked now/);
  assert.match(step, /notes\.mjs decide --kind mine/);
  assert.match(step, /Only these stop for the owner now: a one-way door[^\n]*the push and PR approval, the browser check, and a blocker with no safe default/);
  // The Question holds neither the proof nor the re-check: it waits for the end list.
  assert.deepEqual(waitsForOwner(f).map((n) => n.n), [2]);
});

test('[D6] a used-up budget and a round past the old stop round send no note to the end list; every note is fixed', () => {
  const gap = { n: 4, kind: 'Gap', text: 'no test for a value of 0' };
  const short = { ...again, short: true };
  const f = facts({ round: 5, stop: 1, pins: [full, fix, short], lastPin: short, notes: { known: true, all: [gap], open: [gap] },
    budget: { size: 'big', minutes: 75, used: 200, over: true, reached: true, from: 'default' } });
  assert.deepEqual(waitsForOwner(f), []);
  assert.equal(typeof stepsTool.askOwner, 'undefined', 'no round-count end list exists');
  const out = text(f);
  assert.doesNotMatch(out, /FOR THE END LIST|BUDGET REACHED|time budget/);
  assert.match(out, /1 note\(s\) still to fix and answer \(notes\.mjs answer\): NOTE 4/);
});
