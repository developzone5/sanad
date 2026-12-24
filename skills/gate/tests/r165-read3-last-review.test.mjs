import './safe-env.mjs';
// 2026-12-22 (third read of 1.6.5; owner, 1.6.5 addition U: "Do not make the final checks wait for each other"): when the
// whole proof and the suite may start, and what the round starts together. Read from the steps with facts of this test's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as steps from '../scripts/steps.mjs';
import { earlierRoundsIn } from '../scripts/sanad.mjs';
import { pairOf } from '../scripts/run-steps.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-last-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const slash = (p) => String(p).replace(/\\/g, '/');

const FIRST = { round: 1, kind: 'full', commit: 'h1' }, RECHECK = { round: 2, kind: 'recheck', commit: 'h2' };
const SUITE = 'node /g/evidence.mjs --spec /n/evidence/auto-suite.json', SIDE = 'node /g/evidence.mjs --spec /n/evidence/auto-tests-server.json';
/** The re-check of the last fix has passed on this commit, with everything before it. */
function facts(over = {}) {
  const base = {
    lane: 'big', size: 'big', testsOnly: false, round: 2, stop: 1, base: 'origin/dev', installs: [], switches: {}, quick: null,
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true }, open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [FIRST, RECHECK], lastPin: RECHECK, pinAtHead: true, reviewReported: true, otherRead: null, unread: [],
    roundsIn: true, earlierUnread: [], promiseWhy: '', promiseRuns: false,
    proof: { done: false, early: false, redCheck: true, breaks: 0, entries: 0, progress: [], logs: [] }, checks: { beforeProof: true },
    suite: { done: false, receipt: null, ci: '', mark: 'dotnet test', run: SUITE, runs: [], focused: false, focusedRun: SIDE, focusedRuns: [SIDE] },
    notes: { known: true, all: [{ n: 1, kind: 'Bug', text: 'x', state: 'fixed' }], open: [] }, decisions: [], pushed: false, selfRead: 'h2', restsOn: { ok: true }, promises: { ok: true },
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? { ...base[k], ...v } : v;
  return base;
}
const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'c33e1cb', engine: 'claude', size: 'big', lane: 'big', sides: [{ name: 'server', cwd: '/r', test: 'dotnet test', fixFiles: ['a.cs'] }] };
const lines = (f) => steps.roundPlan(ctx, f).lines;
const QUICK = { quick: { words: 'go quick' }, pins: [], lastPin: null, pinAtHead: false, reviewReported: false, round: 0, roundsIn: undefined, notes: { all: [] } };

test('uncommitted work makes the whole proof wait after a passed review too; "go quick" waits for nothing', () => {
  assert.equal(steps.reviewWait(facts()), '', 'the re-check passed on this clean commit');
  const first = { pins: [{ ...FIRST, commit: 'h2' }], lastPin: { ...FIRST, commit: 'h2' }, round: 1, roundsIn: undefined, notes: { all: [] } };
  assert.equal(steps.reviewWait(facts(first)), '', 'the first review passed with nothing to fix');
  for (const [name, over] of [['a passed re-check', {}], ['a passed first review', first]]) {
    assert.match(steps.reviewWait(facts({ ...over, git: { clean: false } })), /there is uncommitted work/, name);
    assert.match(steps.reviewWait(facts({ ...over, git: { clean: undefined } })), /there is uncommitted work/, `${name}, git not known`);
  }
  assert.equal(steps.reviewWait(facts(QUICK)), '');
  assert.equal(steps.reviewWait(facts({ ...QUICK, git: { clean: false } })), '', 'no review reads the code');
});

test('a reviewer of an earlier round that still reads makes the whole proof wait after the re-check passed too', () => {
  for (const roundsIn of [false, undefined]) {
    const f = facts({ roundsIn });
    assert.match(steps.reviewWait(f), /a round before this re-check still has a reviewer with no finished report/);
    assert.deepEqual(lines(f).filter((l) => l.step === 'proof' || l.step === 'suite'), []);
  }
  assert.match(steps.reviewWait(facts({ earlierUnread: ['review-fresh.md fails the change'] })), /its notes are not read yet/);
});

test('the round of a quick task starts its suite with the proof', () => {
  assert.deepEqual(lines(facts(QUICK)).map((l) => l.step).filter((s) => s === 'proof' || s === 'suite'), ['proof', 'suite']);
  // With no pinned review and no "go quick" it waits, as before.
  assert.deepEqual(lines(facts({ ...QUICK, quick: null })).map((l) => l.step).filter((s) => s === 'proof' || s === 'suite'), []);
});

test('one command that is a side\'s tests and the suite runs once, as the suite', () => {
  const f = facts({ suite: { run: SUITE, focusedRun: SUITE, focusedRuns: [SUITE] } });
  assert.deepEqual(lines(f).filter((l) => l.text === SUITE).map((l) => l.step), ['suite']);
  // Two commands stay two steps, each with its own name.
  assert.deepEqual(lines(facts()).filter((l) => [SIDE, SUITE].includes(l.text)).map((l) => [l.step, l.text]), [['tests', SIDE], ['suite', SUITE]]);
});

test('beside the proof the suite goes before the other tests, and the other chains keep their order', () => {
  const spec = (name) => { const file = path.join(root, `${name}.json`); fs.writeFileSync(file, JSON.stringify({ executable: 'dotnet', args: ['test'] })); return `node /g/evidence.mjs --spec '${slash(file)}'`; };
  const chain = (k, step, text) => [{ k, l: { step, text } }];
  const pair = pairOf([chain(1, 'proof', 'node red-proof.mjs --breaks b.json -- dotnet test'), chain(2, 'tests', spec('one')), chain(3, 'tests', spec('two')), chain(4, 'suite', spec('suite')), chain(5, 'suite', spec('suite-2'))]);
  assert.deepEqual(pair.lane.map((g) => g[0].k), [4, 5, 2, 3]);
});

// ---- the rounds before the re-check ---------------------------------------------------------------------------------

const at = (m) => new Date(Date.parse('2026-12-22T09:00:00.000Z') + m * 60000).toISOString();
const run = (seat, from, to) => ({ id: `${seat}${from}`, seat, launchAt: at(from), doneAt: to === null ? undefined : at(to) });
const rounds = (seats, reviews, more = {}) => earlierRoundsIn([{ round: 1, kind: 'full', commit: 'h1', at: at(0), ...(seats ? { seats } : {}) }, { round: 2, kind: 'recheck', commit: 'h2', at: at(60), seats: ['whole diff'], ...more }], { reviews, dir: root, engine: 'claude' });

test('a round whose saved seats are missing or empty is not in: who was owed is not known', () => {
  const one = [run('fresh eyes', 1, 20)];
  assert.equal(rounds(['fresh eyes'], one), true, 'the one seat it names has reported');
  for (const seats of [null, [], ['', ' ']]) assert.equal(rounds(seats, one), false, JSON.stringify(seats));
});

test('a first-round reviewer launched again after the re-check was pinned fills its own seat, and no other run does', () => {
  const seats = ['fresh eyes', 'security'], fresh = run('fresh eyes', 1, 20);
  assert.equal(rounds(seats, [fresh, run('security', 2, null)]), false, 'one reviewer never reported');
  assert.equal(rounds(seats, [fresh, run('security', 70, 80)]), true, 'that seat, launched again, reported');
  assert.equal(rounds(seats, [fresh, run('security', 70, null)]), false, 'launched again and still reading');
  assert.equal(rounds(seats, [fresh, run('re-check', 61, 80)]), false, 'the re-check fills no seat of the first round');
  assert.equal(rounds(seats, [fresh, run('security', 70, 80)], { seats: ['security'] }), false, 'a later round has a seat of that name');
});
