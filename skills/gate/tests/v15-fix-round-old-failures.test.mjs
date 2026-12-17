import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 1, check f1c: sanad.mjs:1087). A receipt with `oldFailures` (only an earlier
// 1.5.0 build wrote it) is no pass for the scanner (transcript-scan.js receiptLine) or for trusted.mjs seenReceipts. The
// saved round records must read it the same way: two identical suite runs on one tree, the first passed and the second
// carrying `oldFailures`, leave no passing receipt, and a later such run shown in the session takes a round's pass back.
// Pure functions on records built here: no file, session folder or process is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { roundReceipts, roundReceiptWhy } from '../scripts/run-record.mjs';

const tree = 'a'.repeat(40);
const receipt = (extra = {}) => ({ runId: '00000000-0000-4000-8000-00000000000' + (extra.n || 1), cwd: '/work', executable: 'npm', args: ['test'], status: 'passed',
  nativeExitCode: 0, source: { treeBefore: tree, treeAfter: tree }, ...extra });
const line = (r) => 'CHECK_COMPLETED ' + JSON.stringify(r);
const round = (lines, start, end) => ({ run: {}, record: { lines, startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString() } });

test('[f1c sanad.mjs:1087] saved rounds: a later identical run with oldFailures takes the earlier pass back', () => {
  const pass = receipt({ n: 1 }), old = receipt({ n: 2, oldFailures: { tests: ['t'], firstExitCode: 1 } });
  assert.deepEqual(roundReceipts([round([line(pass), line(old)], 1000, 2000)], tree), [], 'one round holding both');
  assert.deepEqual(roundReceipts([round([line(pass)], 1000, 2000), round([line(old)], 3000, 4000)], tree), [], 'two rounds');
  assert.deepEqual(roundReceipts([round([line(old)], 1000, 2000)], tree), [], 'the oldFailures receipt alone');
  assert.equal(roundReceipts([round([line(pass)], 1000, 2000)], tree).length, 1, 'a plain pass still counts');
});

test('[f1c sanad.mjs:1087] roundReceiptWhy: a later run of the same command shown with oldFailures is the latest result, a failure', () => {
  const pass = receipt({ n: 1 });
  const [kept] = roundReceipts([round([line(pass)], 1000, 2000)], tree);
  const passing = [{ cwd: '/work', treeBefore: tree, treeAfter: tree }];
  const runs = [{ at: new Date(5000).toISOString(), output: line(receipt({ n: 3, oldFailures: { tests: ['t'] } })) }];
  assert.match(roundReceiptWhy(kept, { passing, runs }), /later run of the same command on this tree that failed/);
  assert.equal(roundReceiptWhy(kept, { passing, runs: [] }), '');
});
