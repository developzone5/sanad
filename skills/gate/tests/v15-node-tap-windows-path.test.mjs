// 2026-12-15 (1.5.0, found by the Windows CI walks): node's TAP report writes a failing test's location as a quoted JS
// string, so on Windows each \ of the path comes doubled ('C:\\Users\\...\\src\\limit.test.mjs:5:1'). The proof read it as
// written: the name ended in //src//limit.test.mjs, never in /src/limit.test.mjs, so a new test in a sub-folder that
// failed on the old code was not credited and the one-run proof said TEST NOT PROVEN. A file at the top of the repository
// still matched, which hid it. The doubled \ is now read as one; a path with no \ (macOS, Linux) reads as before.
import './safe-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nodeFailures, redOldMatches } from '../scripts/red-proof.mjs';

// One failing test in node's TAP report, its location as node writes it on Windows.
const tap = (location) => [
  'TAP version 13',
  '# Subtest: [C1] the order limit comes from the ORDER_LIMIT setting',
  'not ok 1 - [C1] the order limit comes from the ORDER_LIMIT setting',
  '  ---',
  '  duration_ms: 1.2',
  `  location: '${location}'`,
  "  failureType: 'testCodeFailure'",
  "  error: 'Expected values to be strictly equal'",
  "  code: 'ERR_ASSERTION'",
  "  name: 'AssertionError'",
  '  ...',
  '1..1',
  '# tests 1',
];
const fresh = [{ file: 'src/limit.test.mjs', line: 5, titles: ['[C1] the order limit comes from the ORDER_LIMIT setting'] }];

test('a Windows TAP location with doubled \\ names the test file as one path, and the new test in its sub-folder is credited', () => {
  const found = nodeFailures(tap(String.raw`C:\\Users\\me\\Temp\\red-proof-copies\\1\\src\\limit.test.mjs:5:1`));
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, 'assert');
  assert.equal(found[0].name, 'C:/Users/me/Temp/red-proof-copies/1/src/limit.test.mjs > [C1] the order limit comes from the ORDER_LIMIT setting');
  assert.deepEqual(redOldMatches(fresh, found.map((f) => f.name)), fresh, 'the new test failed on the old code');
});

test('a location with no \\ reads as before, and another folder\'s file of the same name is still not credited', () => {
  const found = nodeFailures(tap('/tmp/copies/1/src/limit.test.mjs:5:1'));
  assert.equal(found[0].name, '/tmp/copies/1/src/limit.test.mjs > [C1] the order limit comes from the ORDER_LIMIT setting');
  assert.deepEqual(redOldMatches(fresh, found.map((f) => f.name)), fresh);
  const other = nodeFailures(tap(String.raw`C:\\Users\\me\\other\\limit.test.mjs:5:1`));
  assert.deepEqual(redOldMatches(fresh, other.map((f) => f.name)), [], 'other/limit.test.mjs is not src/limit.test.mjs');
});
