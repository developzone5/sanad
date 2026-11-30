import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-11-30 (owner, light path B task 2): the five notes that matter. On Small and Medium a reviewer gives its five
// most important notes, ordered by what a user would see; anything else goes on one `also:` line to the end list and is
// not answered mid-task. Big has no cap. Test 6 had 28 notes on 59 changed lines. The cap is read from the block's own
// opening line, `NOTES (max 5):`, which only the Small and Medium briefs print. A Blocker is never moved.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realRequire = createRequire(import.meta.url);
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'note-cap-')));
const stateDir = path.join(root, 'state');
process.env.SANAD_STATE_DIR = stateDir;
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const scan = realRequire(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const gaps = (k) => Array.from({ length: k }, (_, i) => `Gap | src/a${i + 1}.ts:${i + 1} | input ${i + 1} | result ${i + 1}`);
const block = (head, rows) => ['RECOMMEND: FAIL', '', head, ...rows, 'END NOTES', ''].join('\n');
const marks = (report) => scan.reportNotes(report).map((n) => `${n.kind}${n.endList ? ' later' : ''}`);

test('Small/Medium: seven notes under NOTES (max 5): give five for now and two for the end list', () => {
  assert.deepEqual(marks(block('NOTES (max 5):', gaps(7))), ['Gap', 'Gap', 'Gap', 'Gap', 'Gap', 'Gap later', 'Gap later']);
});

test('the also: line is one more note, for the end list', () => {
  const notes = scan.reportNotes(block('NOTES (max 5):', [...gaps(2), 'also: a blank role shows blank; an invisible mark in a name']));
  assert.deepEqual(notes.map((n) => `${n.kind}${n.endList ? ' later' : ''}: ${n.text}`).slice(2), ['Gap later: also: a blank role shows blank; an invisible mark in a name']);
});

test('Big: nine notes under NOTES: are all for now', () => {
  assert.deepEqual(marks(block('NOTES:', gaps(9))), Array(9).fill('Gap'));
});

test('a Blocker in place seven stays a note for now', () => {
  const rows = [...gaps(6), 'Blocker | src/Access.cs:40 | a teacher of school 2 | reads the file of school 1'];
  assert.deepEqual(marks(block('NOTES (max 5):', rows)), ['Gap', 'Gap', 'Gap', 'Gap', 'Gap', 'Gap later', 'Blocker']);
});

// Through the guards' own scan: the end-list notes keep their numbers, hold no stop, and are not open.
const at = (n) => new Date(Date.UTC(2026, 10, 30, 6, 0, 0) + n * 1000).toISOString();
const msg = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), ...rest });
const call = (id, name, input, n) => msg('assistant', [{ type: 'tool_use', id, name, input }], n);
const result = (id, content, n, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], n, toolUseResult ? { toolUseResult } : {});
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. The report follows:';
const handBack = (id, report, n) => ({ type: 'attachment', timestamp: at(n), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
  origin: { kind: 'peer', from: id, senderTaskId: id, name: 'independent-reviewer' },
  prompt: '<agent-message from="' + id + '">\n' + FRAME + '\n' + report.split('\n').map((l) => '  ' + l).join('\n') + '\n</agent-message>' } });
const run = (id, report, n) => [
  call(id + '-call', 'Agent', { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.', run_in_background: true }, n),
  result(id + '-call', 'Async agent launched successfully.', n, { isAsync: true, status: 'async_launched', agentId: id }),
  handBack(id, report, n + 1),
];
const scanOf = (entries) => {
  const p = path.join(root, `s${Math.random().toString(36).slice(2)}.jsonl`);
  fs.writeFileSync(p, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(p);
};

test('the guards keep every number, hold only the five open, and set the rest aside for the end list', () => {
  const r = scanOf(run('r1', block('NOTES (max 5):', [...gaps(7), 'also: the Excel export pads a role']), 1));
  assert.deepEqual(r.reviewNotes.map((n) => `${n.n} ${n.outcome}`), ['1 null', '2 null', '3 null', '4 null', '5 null', '6 end-list', '7 end-list', '8 end-list']);
  assert.deepEqual(r.openReviewNotes.map((n) => n.n), [1, 2, 3, 4, 5]);
});
