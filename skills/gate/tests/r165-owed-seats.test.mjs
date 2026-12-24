// 2026-12-21 (owner, 1.6.5 item 4, corrected): "a big LOOK signal adds the risk-files seat to the first review on Small as
// well as on Medium." review-brief.mjs saves that seat in the first round's pin; the ready check (sanad.mjs trustedFacts)
// built its seat list from the size alone, so it asked one seat fewer than the pinned round. It now owes every seat the first
// full pin names too: the list only grows.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
// Before 1.6.5 the ready check used the size's seats as they were: that is the stand-in when the helper is not there.
const sanad = await import('../scripts/sanad.mjs');
const owedSeats = typeof sanad.owedSeats === 'function' ? sanad.owedSeats : (seats) => seats;

test('[item 4] the ready check owes the risk-files seat a big LOOK line added to the first round', () => {
  const pins = [{ kind: 'full', seats: ['fresh eyes', 'risk files', 'other engine'] }, { kind: 'recheck', seats: ['recheck'] }];
  assert.deepEqual(owedSeats(['fresh eyes', 'other engine'], pins), ['fresh eyes', 'other engine', 'risk files']);
});

test('[item 4] the list never shrinks: no pin, a pin with fewer seats, or no size keeps it as it is', () => {
  assert.deepEqual(owedSeats(['fresh eyes', 'other engine'], []), ['fresh eyes', 'other engine']);
  assert.deepEqual(owedSeats(['fresh eyes', 'risk files', 'other engine'], [{ kind: 'full', seats: ['fresh eyes'] }]), ['fresh eyes', 'risk files', 'other engine']);
  assert.deepEqual(owedSeats([], [{ kind: 'full', seats: ['fresh eyes'] }]), [], 'no size: no seat list, as before');
  assert.deepEqual(owedSeats(['fresh eyes'], [{ kind: 'full', seats: [7, '', null] }]), ['fresh eyes'], 'only seat names count');
});
