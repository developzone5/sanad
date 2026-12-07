// Bench 10 problem 8 (2026-12-07): an old failed proof entry, for a command that named a test file the builder later
// deleted, kept "proof done" false after a passing proof of today's tree; only a pass of that same old command (which can
// no longer run) cleared it. The newest proof of today's tree wins over such an entry; a failure newer than the pass still blocks.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { oldEntries, testFileHashes } from '../scripts/proof-record.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-newest-wins-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
function folder(files) {
  const top = path.join(root, 'f' + (++n));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(top, f)), { recursive: true }); fs.writeFileSync(path.join(top, f), text); }
  return top;
}
const TODAY = 'a'.repeat(40);
const OLD_AT = '2026-12-07T04:00:00.000Z', NEW_AT = '2026-12-07T05:00:00.000Z', LATER_AT = '2026-12-07T06:00:00.000Z';
const T1 = "it('[C1] shows the role', () => { expect(1).toBe(1); });\n";
function pass(top, at, file = 't/a.test.js') {
  return { ok: true, breaks: 1, code: TODAY, at, command: ['node', '--test', file], cwd: '',
    targets: testFileHashes(top, ['src/a.js']), files: testFileHashes(top, [file]),
    caught: { [file]: [{ line: 1, title: '[C1] shows the role', ran: file + ' > [C1] shows the role' }] } };
}
const failed = (at, cwd = '') => ({ ok: false, reason: 'BREAK NOT CAUGHT', command: ['node', '--test', 't/a.test.js', 't/gone.test.js'], cwd, at });

test('an old failed entry whose command names a deleted test file does not block after a newer pass on today\'s code', () => {
  const top = folder({ 'src/a.js': 'export const a = 1;\n', 't/a.test.js': T1 });
  const r = oldEntries(top, { entries: { failed: failed(OLD_AT), now: pass(top, NEW_AT) } }, TODAY).get('failed');
  assert.equal(r.released, true, JSON.stringify(r));
  assert.match(r.why, /no longer in the tree/);
});

test('a failed entry newer than the pass still blocks, though its command names a deleted test file', () => {
  const top = folder({ 'src/a.js': 'export const a = 1;\n', 't/a.test.js': T1 });
  const r = oldEntries(top, { entries: { now: pass(top, NEW_AT), failed: failed(LATER_AT) } }, TODAY).get('failed');
  assert.equal(r.released, false, JSON.stringify(r));
});

test('an old failed entry whose test files all exist still blocks after another command passed (owner case 2 kept)', () => {
  const top = folder({ 'src/a.js': 'export const a = 1;\n', 't/a.test.js': T1, 't/gone.test.js': T1 });
  const r = oldEntries(top, { entries: { failed: failed(OLD_AT), now: pass(top, NEW_AT) } }, TODAY).get('failed');
  assert.equal(r.released, false, JSON.stringify(r));
});

test('a failed entry naming A and a deleted B is not released by a newer pass that runs only C; a newer pass of A releases it', () => {
  const top = folder({ 'src/a.js': 'export const a = 1;\n', 't/a.test.js': T1, 't/c.test.js': T1 });
  const onlyC = oldEntries(top, { entries: { failed: failed(OLD_AT), now: pass(top, NEW_AT, 't/c.test.js') } }, TODAY).get('failed');
  assert.equal(onlyC.released, false, JSON.stringify(onlyC));
  const withA = oldEntries(top, { entries: { failed: failed(OLD_AT), c: pass(top, NEW_AT, 't/c.test.js'), a: pass(top, LATER_AT) } }, TODAY).get('failed');
  assert.equal(withA.released, true, JSON.stringify(withA));
});

test('a newer pass of A run in another folder does not release the failed entry naming A and a deleted B', () => {
  const top = folder({ 'src/a.js': 'export const a = 1;\n', 't/a.test.js': T1 });
  const r = oldEntries(top, { entries: { failed: failed(OLD_AT), now: { ...pass(top, NEW_AT), cwd: 'web' } } }, TODAY).get('failed');
  assert.equal(r.released, false, JSON.stringify(r));
});

test('a newer pass of A that adds a non-file word (it ran less) does not release the failed entry', () => {
  const top = folder({ 'src/a.js': 'export const a = 1;\n', 't/a.test.js': T1 });
  const narrowed = { ...pass(top, NEW_AT), command: ['node', '--test', '--test-name-pattern', 'C1', 't/a.test.js'] };
  const r = oldEntries(top, { entries: { failed: failed(OLD_AT), now: narrowed } }, TODAY).get('failed');
  assert.equal(r.released, false, JSON.stringify(r));
});

test('with no passing entry on today\'s code, the old failed entry naming a deleted file still blocks', () => {
  const top = folder({ 'src/a.js': 'export const a = 1;\n', 't/a.test.js': T1 });
  const r = oldEntries(top, { entries: { failed: failed(OLD_AT), now: { ...pass(top, NEW_AT), code: 'b'.repeat(40) } } }, TODAY).get('failed');
  assert.equal(r.released, false, JSON.stringify(r));
});
