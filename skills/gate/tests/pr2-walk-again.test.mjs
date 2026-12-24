import './safe-env.mjs';
// 2026-12-23 (1.6.5): the second half of pr2-walk.test.mjs: one file took 11 of the 15 minutes of a CI job on Windows. The quick
// lane, a task that was interrupted, and a fix round.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pr2Everywhere, walk } from './pr2-walk-steps.mjs';

test('[D12.4] the quick lane (sanad.quickUpTo = small) walks to ready 5 of 5 with no reviewer, and the end still prints the task report', (t) => {
  const w = walk(t, { size: 'small', quick: true });
  pr2Everywhere(w);
  assert.match(w.sizeOut, /^LANE: the quick lane, taken by your setting sanad\.quickUpTo = small/m, w.sizeOut);
  assert.doesNotMatch(w.calls.join('\n'), /review-brief\.mjs --pin/, 'no review is pinned on the quick lane');
  assert.match(w.ready, /NOT REVIEWED \(quick lane: the owner's setting/, w.ready);
});

test('[D12.5] an interrupted task resumes: a new process finds it through the notes folder and next goes on from the step it stopped at, to ready 7 of 7', (t) => {
  const w = walk(t, { size: 'small', interrupt: true });
  pr2Everywhere(w);
  assert.ok(w.interruptedAt, 'the walk was interrupted\n' + w.trace.join('\n'));
  // The step after the interruption is the next one in order, not a step done before it.
  const at = w.trace.indexOf('STEP ' + w.interruptedAt);
  const after = w.trace.slice(at + 1).filter((l) => /^STEP /.test(l));
  assert.equal(after[0], 'STEP self-read', w.trace.join('\n'));
  for (const done of ['STEP start', 'STEP places-closed', 'STEP size', 'STEP tests-fix']) assert.ok(!after.includes(done), `${done} is not printed again after the resume\n${w.trace.join('\n')}`);
  // The new process was given the repository only: its status and its next steps come from the task's own notes folder.
  assert.match(w.resumeOut, /^STATUS — size small · tree [0-9a-f]{10} · 1 commit\(s\) on origin\/staging$/m, w.resumeOut);
  assert.match(w.resumeOut, /^rounds: 0 \(no round limit: review goes on until every note is closed\)$/m, w.resumeOut);
  assert.match(w.resumeNext, /^STEP self-read /m, w.resumeNext);
  assert.ok(w.resumeNext.includes(`--notes ${w.notes} --found FOUND`), 'the resumed steps name the same notes folder\n' + w.resumeNext);
  // Review F12 + F10: the resume ran in a new session with its own log; the task report sums both sessions' logs.
  assert.match(w.ready, /^(?: {2}\| )?TASK REPORT: usage — .* · 2 of 2 session logs read had replies inside the task's time\)$/m, w.ready);
  assert.deepEqual(w.sessions, ['21111111-2222-4333-8444-555555555555', '31111111-2222-4333-8444-666666666666'], 'the resume ran in a new session');
  assert.match(w.resumeStart, /^START: task notes \S+\/notes\/due for /m, 'start again in the new session keeps the task\n' + w.resumeStart);
});

test('[D12.6][F12] a fix round: a reviewer note, a fix commit, the fast check runs only the tests that read the fixed file, the note is answered and closed, to ready 7 of 7', (t) => {
  const w = walk(t, { size: 'small', fixRound: true });
  pr2Everywhere(w, { sideIsSuite: true });
  const why = '\n--- the walk:\n' + w.trace.join('\n');
  assert.ok(w.fixed, 'the note was answered as fixed' + why);
  assert.match(w.fixed, /^NOTE 1: fixed — /m, w.fixed);
  assert.ok(w.trace.includes('STEP fix-round'), 'the fix round step ran' + why);
  // The fix round's fast check: only the test file that reads the fixed file, never the whole suite.
  assert.ok(w.fastCheck, 'the fix round ran its fast check' + why);
  const spec = JSON.parse(w.fastCheck.slice(w.fastCheck.indexOf('\n') + 1));
  assert.deepEqual(spec.args, ['node_modules/vitest/vitest.mjs', 'run', 'src/due.test.mjs'], 'the side runs every test file; the fast check runs only the one that reads src/due.mjs\n' + w.fastCheck);
  assert.ok(w.trace.some((l) => /^STEP fix-round$/.test(l)) && w.trace.filter((l) => /^stop: /.test(l)).length >= 2, 'the note answer was sent alone, then the verdict' + why);
  assert.match(w.ready, /^ {2}\| READY done +— notes: every note answered/m, w.ready);
  assert.match(w.ready, /^ {2}\| - Notes: 1 fixed, 0 decided by the user, 0 refuted, 0 open$/m, w.ready);
});
