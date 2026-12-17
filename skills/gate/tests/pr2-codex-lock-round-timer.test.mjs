// 2026-12-12 (Codex review PR 110, F13, F14, F23): one heavy job at a time also inside one process (two local builds of
// different folders); each independent test command of a round starts in its own chain, so a failing first command
// never drops the second; the TASK REPORT usage never sums logs from before the task. Temp folders only; no real lock,
// session log or state folder is touched.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-codex-lock-round-timer-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
// Never the holder of a run that started this test process: this process must take the lock itself.
delete process.env.SANAD_MACHINE_HELD;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { holdTestMachine, THIS_PC } = await import('../scripts/test-machine-lock.mjs');
const { roundPlan } = await import('../scripts/steps.mjs');
const timer = await import('../scripts/sanad-timer.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('[codex 110 F13] two local builds started together by one process run one at a time on this PC', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const quiet = { alone: true, waitMs: 5000, stepMs: 50, say: () => {} };
  const first = await holdTestMachine(THIS_PC, 'check', 'pre-review build web', quiet);
  assert.equal(typeof first, 'function', 'the first build holds this PC');
  let second = null, settled = false;
  const waiting = holdTestMachine(THIS_PC, 'check', 'pre-review build api', quiet).then((f) => { second = f; settled = true; return f; });
  await sleep(400);
  assert.equal(settled, false, 'the second build of the same process went on beside the first');
  first();
  await waiting;
  assert.equal(typeof second, 'function', 'the second build did not go on once the first ended');
  // A hold queued behind one that is never freed stops in its own time (null), and never runs beside it.
  const lines = [];
  const third = await holdTestMachine(THIS_PC, 'proof', 'proof', { ...quiet, waitMs: 300, say: (l) => lines.push(l) });
  assert.equal(third, null, 'a third heavy job of the same process ran beside the second');
  assert.match(lines.join('\n'), /still busy with another heavy job of this run/);
  second();
  const fourth = await holdTestMachine(THIS_PC, 'check', 'after', quiet);
  assert.equal(typeof fourth, 'function', 'this PC stayed held after every hold ended');
  fourth();
});

function facts(over = {}) {
  const base = {
    lane: 'small', size: 'small', testsOnly: false, last: false, round: 0, stop: 3, base: 'origin/staging', installs: [],
    switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: true, places: false, siblings: true, check: true, size: true, breaks: false },
    open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false, reviewReported: false,
    proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] },
    checks: { beforeProof: false },
    suite: { done: true, receipt: null, ci: "the PR's own checks", mark: '', focused: null, focusedEach: [false, false],
      focusedRuns: ['node /g/evidence.mjs --spec /n/evidence/auto-tests-api.json', 'node /g/evidence.mjs --spec /n/evidence/auto-tests-page.json'] },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h2',
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? { ...base[k], ...v } : v;
  return base;
}

test('[codex 110 F14] each independent test command of a two-sided round starts in its own chain', () => {
  const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'b0', engine: 'claude', size: 'small', lane: 'small',
    sides: [{ name: 'api', cwd: '/r/api', test: 'dotnet test', fixFiles: ['api/a.cs'] }, { name: 'page', cwd: '/r/web', test: 'npx vitest run', fixFiles: ['web/a.ts'] }] };
  const pinned = { round: 1, kind: 'full', commit: 'h2', ref: 'refs/sanad/review/t/1' };
  const p = roundPlan(ctx, facts({ pins: [pinned], lastPin: pinned, pinAtHead: true }));
  const tests = p.lines.filter((l) => l.step === 'tests');
  assert.equal(tests.length, 2, JSON.stringify(p.lines));
  assert.ok(tests.every((l) => l.chain), 'each test command starts together with the other steps');
  // run-steps.mjs runs one chain's lines in order and stops that chain at its first failure: one chain each.
  assert.notEqual(tests[0].chain, tests[1].chain, 'both test commands share one chain, so a failing first drops the second');
  const chains = p.lines.filter((l) => l.chain).map((l) => l.chain);
  assert.equal(new Set(chains).size, chains.length, 'every chained line has a chain of its own: ' + chains.join(', '));
});

const T = (hhmm) => `2026-12-12T${hhmm}:00.000Z`;
const reply = (time, id, usage) => JSON.stringify({ type: 'assistant', timestamp: T(time), requestId: 'q-' + id, message: { id, role: 'assistant', usage } });

test('[codex 110 F23] with no timer marks the usage counts only from the saved task start, else it is unavailable', () => {
  const logs = path.join(root, 'projects');
  fs.mkdirSync(logs, { recursive: true });
  const older = path.join(logs, 'older.jsonl'), current = path.join(logs, 'current.jsonl');
  fs.writeFileSync(older, reply('08:00', 'old', { input_tokens: 5000, output_tokens: 5000 }) + '\n');
  fs.writeFileSync(current, [reply('09:30', 'before', { input_tokens: 700, output_tokens: 700 }), reply('10:30', 'mine', { input_tokens: 12, output_tokens: 3 })].join('\n') + '\n');
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo: root, startedAt: T('10:00') }) + '\n');
  const now = new Date(T('11:00'));
  const text = timer.taskReport(notes, { transcripts: [older, current], now });
  assert.match(text, /^TASK REPORT: time — no timer marks for this task$/m);
  assert.match(text, /^TASK REPORT: usage — input 12 · output 3 · cache write 0 · cache read 0 tokens \(1 reply · 1 of 2 session logs read/m, text);
  // No saved start either: the usage is said to be unavailable, never the whole history.
  const bare = fs.mkdtempSync(path.join(root, 'bare-'));
  fs.writeFileSync(path.join(bare, 'task.json'), JSON.stringify({ repo: root }) + '\n');
  const none = timer.taskReport(bare, { transcripts: [older, current], now });
  assert.doesNotMatch(none, /input 5,712/, 'the logs from before the task were summed');
  assert.match(none, /^TASK REPORT: usage — unavailable: no timer marks and no saved task start time/m, none);
  const one = timer.taskReport(bare, { transcript: current, now });
  assert.match(one, /^TASK REPORT: usage — unavailable: /m, one);
});
