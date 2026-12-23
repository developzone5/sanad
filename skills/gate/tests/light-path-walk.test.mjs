// 2026-12-01 (owner, light path A round 2): "Before the reviews, walk a Small task, a Medium task and a 'go quick' task
// through every printed step from start to 'ready' in a test, and show me that each one reaches 'ready' with no step that
// cannot be done." The walk plays an honest builder: at each turn it reads the steps sanad.mjs next would print (due and
// render, the same calls), checks each printed command can be done (its tool is there, a file it reads was made by an
// earlier printed step, no step of another size is printed), then does what the step asks and records what that leaves
// (the facts the tools would read). A walk that stops before "ready", or prints a step it cannot leave, fails.
// The tools' own refusals on these paths are tested where each lives: the short check on Small (round-limit [H1.1]),
// the gate on Small and after go quick (ready-trusted [H1.2], [H1.3]), and "ready" itself (ready-trusted [W.*]).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { due, render, breakPlan } from '../scripts/steps.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const ctx = (lane) => ({ gate: '/g', repo: '/r/repo', notes: '/n', base: 'origin/main', engine: 'claude', size: lane, lane, sides: [{ name: 'page', cwd: '/r/repo/web', test: 'npx vitest run src/a.test.ts', fixFiles: ['web/src/a.ts'] }] });

// A task right after `sanad.mjs start`: nothing made yet.
function fresh(lane, { quick = false, risk = [] } = {}) {
  const ci = lane === 'small' ? "the PR's CI checks" : '';
  return {
    lane, size: lane, testsOnly: false, last: false, round: 0, stop: lane === 'big' ? 3 : 1, base: 'origin/main', textProof: false,
    switches: { stopRound: '', testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: false, places: false, siblings: false, check: false, size: false, breaks: false },
    open: { places: 0, siblings: 0 },
    git: { head: 'h1', headTree: 't1', tree: 't1', clean: true, changed: false, ahead: 0, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false,
    proof: { done: false, withBreaks: false, early: false, breaks: 0, entries: 0, progress: [], logs: [], missingSides: [], oldBlocking: [] },
    checks: { code: undefined, all: undefined, beforeProof: false },
    suite: { done: Boolean(ci), receipt: null, ci, ciJob: '', mark: 'npx vitest run', run: 'node /g/evidence.mjs --spec /n/evidence/suite.json', focused: null, focusTests: ['npx vitest run src/a.test.ts'], focusedRun: ci ? 'node /g/evidence.mjs --spec /n/evidence/focus.json' : '' },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: '',
    riskSignals: risk, quick: quick ? { words: 'go quick', at: '2026-12-01T08:00:00Z' } : null,
    budget: { size: lane, minutes: 20, from: 'default', used: 1, reached: false },
  };
}

// What each step's printed work leaves behind, as the tools record it. `seen` holds the files earlier steps made.
const commit = (f) => { const n = Number(f.git.head.slice(1)) + 1; f.git = { ...f.git, head: 'h' + n, headTree: 't' + n, tree: 't' + n, ahead: 1, clean: true, changed: false }; };
const DO = {
  start: (f) => { f.has.lines = true; },
  places: (f) => { f.has.places = true; },
  'check-lines': (f) => { f.has.check = true; },
  'second-look': (f) => { f.has.siblings = true; },
  'places-closed': () => {},
  size: (f) => { f.has.size = true; },
  // 2026-12-15 (1.5.0 item 38): the plan's section "What this change rests on" is written, every line checked.
  'rests-on': (f) => { f.restsOn = { exists: true, lines: [{ n: 1, load: true, mark: 'checked' }], errors: [], blocking: [], ok: true }; },
  // 2026-12-15 (1.5.0 item 48): the plan's promises are written, each with its test.
  promises: (f) => { f.promises = { exists: true, promises: [{ n: 1, kind: 'plain', paths: [] }], errors: [], untested: [], ok: true }; },
  'tests-fix': (f) => { f.git.changed = true; f.git.clean = false; },
  'new-tests-once': (f) => commit(f),
  commit: (f) => commit(f),
  'self-read': (f) => { f.selfRead = f.git.head; },
  'checks-before-proof': (f) => { f.checks.beforeProof = true; },
  breaks: (f, seen) => { f.has.breaks = true; seen.add('breaks.json'); },
  proof: (f) => { f.proof = { ...f.proof, done: true, withBreaks: breakPlan(f), breaks: breakPlan(f) ? 2 : 0, entries: 1 }; },
  // The first review: one Bug note, which the builder fixes (a fix after the review is the path every size must survive).
  review: (f) => { f.checks.all = true; const pin = { round: 1, kind: 'full', commit: f.git.head, ref: 'refs/sanad/review/t/1', seats: ['fresh eyes', 'other engine'] }; f.pins = [pin]; f.lastPin = pin; f.pinAtHead = true; f.round = 1;
    f.notes = { known: true, all: [{ n: 1, kind: 'Bug', text: 'Bug — a.ts:3 — a 0 is shown as empty', state: 'open' }], open: [{ n: 1, kind: 'Bug', text: 'Bug — a.ts:3 — a 0 is shown as empty', state: 'open' }] }; },
  notes: (f) => { commit(f); f.pinAtHead = false; f.proof = { ...f.proof, done: false }; f.checks.beforeProof = true; f.notes = { known: true, all: [{ n: 1, kind: 'Bug', state: 'fixed' }], open: [] }; },
  // The re-check (the short check on a one-round size); the printed proof of the fix ran with it.
  'fix-round': (f) => { const pin = { round: 2, kind: 'recheck', short: f.lane !== 'big', commit: f.git.head, seats: ['whole diff'] }; f.pins = [...f.pins, pin]; f.lastPin = pin; f.pinAtHead = true;
    // 2026-12-19 (owner, 1.6.3 item 2): the re-check passed, so the whole proof comes next, and the suite after it.
    // 2026-12-23 (1.6.5): and the first round's reviewers have reported, as sanad.mjs reads it (roundsIn).
    f.reviewReported = true; f.roundsIn = true; f.proof = { ...f.proof, redCheck: true }; },
  'last-round': (f) => { if (!f.proof.done) { f.proof = { ...f.proof, done: true, withBreaks: breakPlan(f) }; return; } if (!f.suite.done) f.suite = { ...f.suite, done: true, receipt: { runId: 'r1' } }; f.checks.all = true; f.checks.full = true; },
  verdict: (f) => { f.verdictSaid = true; },
  gate: (f) => { if (f.suite.ci) f.suite = { ...f.suite, focused: { runId: 'f1' } }; else f.suite = { ...f.suite, done: true, receipt: { runId: 'r1' } }; f.checks.all = true; f.checks.full = true; f.gateSaid = true; },
};

// The walk. Returns the steps in the order they were printed and every printed line.
function walk(lane, opts = {}) {
  const f = fresh(lane, opts);
  const c = ctx(lane);
  const seen = new Set();
  const order = [];
  const printed = [];
  for (let turn = 0; turn < 60; turn++) {
    const steps = due(f);
    assert.ok(steps.length, `${lane}: no step printed at turn ${turn}, before ready (${order.join(' → ')})`);
    const lines = render(steps, c, f);
    printed.push(...lines);
    for (const l of lines) {
      // Every tool a printed command names is there.
      for (const m of l.matchAll(/\/g\/([\w-]+\.mjs)/g)) assert.ok(fs.existsSync(path.join(scripts, m[1])), `${lane}: ${m[1]} is printed but not in scripts: ${l}`);
      // A file a printed command reads was made by an earlier printed step, or in the same print before it.
      if (/red-proof\.mjs .*--breaks \/n\/breaks\.json/.test(l)) assert.ok(seen.has('breaks.json') || lines.some((x) => /breaks\.mjs seed/.test(x)), `${lane}: the proof reads breaks.json, which no printed step made: ${l}`);
    }
    const ids = steps.map((s) => s.id);
    // "ready": every step before it is done, or is one with no record of its own (the verdict, the gate) already done here.
    if (ids[0] === 'ready' || (ids.includes('ready') && (f.verdictSaid || f.quick) && f.gateSaid)) { order.push('ready'); break; }
    const first = steps[0];
    const act = DO[first.id];
    assert.ok(act, `${lane}: step ${first.id} is printed and no honest builder action is known for it (${order.join(' → ')})`);
    const before = JSON.stringify(f);
    act(f, seen);
    order.push(first.id);
    // The steps printed beside the first one are done in the same turn (a review printed early waits for its own turn).
    for (const s of steps.slice(1)) if (s.id !== 'ready' && DO[s.id] && s.id !== 'review' && s.id !== 'verdict') { DO[s.id](f, seen); order.push(s.id); }
    if (first.id === 'verdict' && !order.includes('gate')) { DO.gate(f); order.push('gate'); }
    assert.notEqual(JSON.stringify(f), before, `${lane}: doing step ${first.id} changed nothing, so it would be printed again forever`);
  }
  assert.equal(order[order.length - 1], 'ready', `${lane}: the walk did not reach ready: ${order.join(' → ')}`);
  return { order, text: printed.join('\n'), f };
}

test('[W.1] a Small task reaches ready: places, second look, tests, the one-run proof, one review with the short check of the fix, the focused tests', () => {
  const { order, text } = walk('small');
  for (const id of ['places', 'second-look', 'proof', 'review', 'fix-round', 'gate']) assert.ok(order.includes(id), `small walks ${id}: ${order.join(' → ')}`);
  assert.ok(!order.includes('breaks'), 'no break plan on Small');
  assert.doesNotMatch(text, /breaks\.mjs|--changed-since/, 'no break plan, no partial break proof');
  assert.match(text, /red-proof\.mjs [^\n]*--then-green --strict-tests/, 'the one-run proof');
  assert.doesNotMatch(text, /the full suite, once/, 'the full suite is left to CI');
  assert.match(text, /the focused tests, once, through the evidence helper/);
  assert.match(text, /review-brief\.mjs --recheck/, 'the fix after the review gets its short check');
  assert.doesNotMatch(text, /the page suite is fast/);
});

test('[W.2] a Medium task with no risk signal reaches ready: the one-run proof, one review, the full suite once', () => {
  const { order, text } = walk('medium');
  assert.ok(!order.includes('breaks'), 'no break plan without a risk signal');
  assert.match(text, /--then-green --strict-tests/);
  assert.match(text, /the full suite, once, through the evidence helper/);
  assert.match(text, /review-brief\.mjs --recheck/);
});

test('[W.3] a Medium task with a risk signal reaches ready: the break plan first, then the break proof', () => {
  const { order, text } = walk('medium', { risk: ['query'] });
  assert.ok(order.indexOf('breaks') > -1 && order.indexOf('breaks') < order.indexOf('proof'), order.join(' → '));
  assert.match(text, /red-proof\.mjs [^\n]*--breaks \/n\/breaks\.json/);
});

test('[W.4] a "go quick" task reaches ready: places, code, tests and their proof, the full checks and the gate; no review step', () => {
  const { order, text } = walk('small', { quick: true });
  for (const id of ['review', 'notes', 'fix-round', 'last-round', 'verdict', 'second-look']) assert.ok(!order.includes(id), `go quick has no ${id}: ${order.join(' → ')}`);
  for (const id of ['places', 'proof', 'gate']) assert.ok(order.includes(id), `go quick walks ${id}: ${order.join(' → ')}`);
  assert.doesNotMatch(text, /review-brief\.mjs/);
  assert.match(text, /pre-review\.mjs --repo \S+ --base \S+ --was [^\n]*--notes \/n$/m, 'the full checks the gate reads are printed (not --before-proof)');
  assert.match(text, /notes\.mjs verdict --gate/);
});

// Hole 6: loop.md's fix round told a Small task to run a partial break proof and the full suite.
// 2026-12-12 (owner, PR 2, D2 + D8): the suite is left to CI whenever the repo's CI runs it, and there is no stop round.
test('[H1.10] loop.md: the fix round of a path without breaks runs the one-run proof again; the suite is left to CI when CI runs it; no round limit', () => {
  const loop = fs.readFileSync(path.join(scripts, '..', '..', 'sanad', 'reference', 'loop.md'), 'utf8');
  const fix = (/\*\*Fix round\.\*\*[^\n]*/.exec(loop) || [''])[0];
  // 2026-12-15 (1.5.0 item 39): a late change reruns only what it can affect; the whole proof and the suite run at the end.
  // 2026-12-19 (owner, 1.6.3 item 2), 2026-12-22 (1.6.5 addition U): the long runs start beside the last re-check.
  assert.match(fix, /With breaks, the red check again; without, the one-run proof again\./);
  assert.match(fix, /The whole proof and the full suite run once, beside the last re-check, on the final commit, before "ready" \(the suite is left to CI when the repo's CI runs it\)\./);
  assert.doesNotMatch(fix, /--changed-since/);
  assert.match(fix, /\*\*Rounds:\*\* the round count is shown, never a limit; review goes on until every note is closed\./);
  assert.doesNotMatch(fix, /stop round|sanad\.stopRound/);
  assert.match(loop, /\*\*Breaks\*\* \(Big; Medium with a risk signal\)/);
  assert.match(loop, /No break plan: no `--breaks`, add `--strict-tests` \(one run\)\./);
  assert.ok(Buffer.byteLength(loop) < 14000, `loop.md is ${Buffer.byteLength(loop)} bytes`);
});
