import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

// 2026-12-17 (owner, item 2 after 1.6.0): "Run Codex on the one change it never reviewed: the fake test clock in the run
// placement code. Fix what is real." Codex found two real faults in place-run.mjs:
//   1. the waited seconds in the placement line were read before this PC's own check, so its time was left out;
//   2. the waits read the wall clock, so moving the PC's clock forward (a time sync) ended a 90-minute wait at once.
const place = await import('../scripts/place-run.mjs');

// A clock whose sleep moves it on at once; `cost` is what one reading of this PC's load takes on it.
const fakeClock = () => { const c = { t: 0, now: () => c.t, sleep: async (ms) => { c.t += ms; } }; return c; };

test('Codex 1: the placement line counts the time of this PC\'s own check in the seconds waited', async () => {
  const clock = fakeClock();
  let readings = 0;
  const here = async () => { clock.t += 2000; readings++; return readings === 1 ? 'this PC is busy (CPU 90%)' : ''; };
  // 1.6.4 item 3: a busy second PC that answers takes the run at once; the wait is for one that does not answer.
  const p = await place.placeRun({ host: 'pc2', say: () => {}, clock, stepMs: 15000, there: () => ({ answered: false, cpu: null }), here });
  assert.equal(p.where, 'here');
  // 2 s (first check) + 15 s (the wait) + 2 s (second check) = 19 s, all before the run is placed.
  assert.match(p.why, /after 19 s of waiting$/, p.why);
});

test('Codex 2: moving the wall clock forward does not end the waits early', async () => {
  const realNow = Date.now;
  let calls = 0;
  // Every reading after the first is three hours later on the wall clock, as after a time sync.
  Date.now = () => realNow() + (calls++ > 0 ? 3 * 60 * 60 * 1000 : 0);
  try {
    let busy = 3;
    // 1.6.4 item 3: the wait is for a second PC that does not answer (a busy one that answers takes the run at once).
    const p = await place.placeRun({ host: 'pc2', say: () => {}, stepMs: 5, there: () => (busy-- > 0 ? { answered: false, cpu: null } : { answered: true, cpu: 10 }), here: () => 'this PC is busy (CPU 90%)' });
    assert.equal(p.where, 'there', 'the 90-minute wait ended at once on a wall-clock jump: ' + p.line);
    let left = 3;
    const stop = await place.waitHere({ why: 'pc2 does not answer', say: () => {}, stepMs: 5, here: () => (left-- > 0 ? 'this PC is busy (CPU 90%)' : '') });
    assert.equal(stop, '', 'the wait for this PC ended at once on a wall-clock jump: ' + stop);
  } finally { Date.now = realNow; }
});
