import './safe-env.mjs';
// The fast-path walks of each size, and the promise breaker (pr2-walk-steps.mjs). The other walks: pr2-walk-again.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pr2Everywhere, walk } from './pr2-walk-steps.mjs';

test('[D12.1] a Small task walks start to ready 7 of 7: checks together, suite left to CI, no budget stop, linked tickets and background at the plan, task report', (t) => {
  const w = walk(t, { size: 'small' });
  pr2Everywhere(w);
  assert.match(w.planOut, /^ {2}LINKED TICKETS: none$/m, w.planOut);
  assert.ok(!w.trace.includes('STEP breaks'), 'no break plan on Small');
});

test('[D12.2] a Medium task with two sides walks to ready 7 of 7: each side warmed, both suites left to CI, a linked ticket that names the same place is a clash', (t) => {
  const w = walk(t, { size: 'medium', web: true, linked: true });
  pr2Everywhere(w, { sides: 2 });
  assert.match(w.planOut, /^ {2}LINKED TICKETS: SHOP-9 \(this task: SHOP-12\)$/m, w.planOut);
  assert.match(w.planOut, /^ {4}CLASH: SHOP-9 names dueLabel, place P\d+ of this task \(src\/due\.mjs\) — say it in the plan, before the go$/m, w.planOut);
  // Both sides are proved and tested in the rounds, each in its own folder.
  const ran = w.rounds.join('\n').split('\n').filter((l) => /^RUN STEP \d+ \([^)]*\): \$ /.test(l)).join('\n');
  for (const side of ['app', 'web']) assert.match(ran, new RegExp(`red-proof\\.mjs [^\\n]*--log \\S+/proof-${side}\\.log`), `the proof of the side ${side}\n${ran}`);
  for (const side of ['app', 'web']) assert.match(ran, new RegExp(`evidence\\.mjs --spec \\S+/auto-tests-${side}\\.json`), `the tests of the side ${side}\n${ran}`);
  assert.match(w.planOut, /--warm --cwd \S+\/work\/shop\/web -- node \.\.\/node_modules\/vitest\/vitest\.mjs run src\/badge\.test\.mjs$/m, w.planOut);
});

test('[D12.3] a Big task with a break plan walks to ready 7 of 7: the breaks prove the test, the suite is still left to CI', (t) => {
  const w = walk(t, { size: 'big' });
  pr2Everywhere(w, { breaks: true });
  assert.ok(w.trace.includes('STEP breaks'), 'the break plan step\n' + w.trace.join('\n'));
  assert.match(w.rounds.join('\n'), /^RUN STEP \d+ \([^)]*\): \$ node \S+\/red-proof\.mjs [^\n]*--breaks \S+\/breaks\.json/m, 'the proof runs the break plan');
  // 2026-12-19 (owner, 1.6.3 item 2): the red check runs beside the review; the break proof only in a later round, once the
  // review of the final commit reported with no note open, and once.
  const red = w.rounds.findIndex((r) => /^RUN STEP \d+ \(red check\): \$ node \S+\/red-proof\.mjs [^\n]*--then-green --red-check /m.test(r));
  const whole = w.rounds.map((r, i) => (/^RUN STEP \d+ \([^)]*\): \$ node \S+\/red-proof\.mjs [^\n]*--breaks /m.test(r) ? i : -1)).filter((i) => i >= 0);
  assert.ok(red >= 0, 'the red check ran\n' + w.rounds.join('\n'));
  assert.equal(whole.length, 1, 'the break proof ran in one round only\n' + w.rounds.join('\n'));
  assert.ok(whole[0] > red, 'the break proof came after the red check\n' + w.rounds.join('\n'));
  assert.doesNotMatch(w.rounds[whole[0]], /\(red check\)|ROUND PAUSE/, 'the break proof round is after the review\n' + w.rounds[whole[0]]);
});

// 2026-12-15 (owner, 1.5.0 item 48): "a walk where the promise-breaker finds a break blocks 'ready'".
test('[1.5.0 48] walk: the promise breaker finds a break, and "ready" holds until its report on the final commit holds every promise', (t) => {
  const w = walk(t, { size: 'small', promiseBreak: true });
  assert.match(w.breakHeld, /^ {2}\| READY NOT DONE — review: the promise breaker's run on this tree counts as broken/m, w.breakHeld);
  assert.match(w.ready, /^ {2}\| READY: yes — 7 of 7 done/m, w.ready);
});
