import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-11-30 (owner, light path B task 1): a note has one shape. A reviewer writes its notes in one fixed block,
// one note per line (grade | file:line | the exact input | the wrong result), and the reader reads only that block.
// A report that does not hold the block goes back to its reviewer once, to restate it. The reader never hangs on
// any line: final 1 measured 11.8 s for `Bug` + 500 spaces + `x` in the free-text reader it replaces.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realRequire = createRequire(import.meta.url);
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'note-block-')));
const stateDir = path.join(root, 'state');
process.env.SANAD_STATE_DIR = stateDir;
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const scan = realRequire(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const block = (...rows) => ['RECOMMEND: FAIL', '', 'NOTES:', ...rows, 'END NOTES', '', 'NOT VERIFIED: none'].join('\n');
const read = (report) => scan.reportNotes(report).map((n) => `${n.kind}: ${n.text}`);
// The best of three runs, in ms: one slow run of the machine is no hang.
const fastest = (fn) => Math.min(...[0, 1, 2].map(() => { const t = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - t) / 1e6; }));

test('the block is read: one note per line, the grade first, the place, the input and the wrong result', () => {
  const report = block(
    'Blocker | src/HomeworkAccess.cs:40 | a teacher of school 2 opens /files/7 of school 1 | the file is sent (200)',
    'Bug (CLIENT STATE) | src/role-label.ts:12 | a saved role [7] | crash: toLowerCase is not a function',
    'Gap | src/users-export.ts:9 | no test for a blank role | the export cell may be blank',
    'Question | T3 | "the label shows on every screen" | does the Excel export count as a screen?',
    'EXTRA TEST | src/Topbar.tsx:30 | two fast language clicks | the last click must win');
  assert.deepEqual(read(report), [
    'Blocker: src/HomeworkAccess.cs:40 — a teacher of school 2 opens /files/7 of school 1 — the file is sent (200)',
    'Bug: (CLIENT STATE) src/role-label.ts:12 — a saved role [7] — crash: toLowerCase is not a function',
    'Gap: src/users-export.ts:9 — no test for a blank role — the export cell may be blank',
    'Question: T3 — "the label shows on every screen" — does the Excel export count as a screen?',
    'EXTRA TEST: src/Topbar.tsx:30 — two fast language clicks — the last click must win',
  ]);
  const classes = [];
  scan.reportNotes(report, classes);
  assert.deepEqual(classes, ['', 'CLIENT STATE', '', '', '']);
});

test('an input may hold " | " itself, and a list mark before a line is read too', () => {
  assert.deepEqual(read(block('- Bug | a.ts:3 | the filter `a | b` with b empty | every row is shown')), ['Bug: a.ts:3 — the filter `a | b` with b empty — every row is shown']);
  assert.deepEqual(read(block('1. Gap | b.ts:9 | 51 rows | page 2 is empty')), ['Gap: b.ts:9 — 51 rows — page 2 is empty']);
});

test('`NOTES: none` gives no note; a Gap or Bug that leaves the choice to the user asks the user', () => {
  assert.deepEqual(read('RECOMMEND: PASS\n\nNOTES: none\n'), []);
  assert.deepEqual(scan.reportNotes(block('Gap | a.ts:1 | the old rows | keep or drop them? you decide')).map((n) => !!n.asks), [true]);
  assert.deepEqual(scan.reportNotes(block('Gap | a.ts:1 | your call to fetch() | it is not awaited')).map((n) => !!n.asks), [false]);
});

// The shapes final 1 found dropped or wrongly read by the free-text reader. Outside the block none of them is a note.
test('lines outside the block are never notes, whatever their shape', () => {
  const outside = [
    'Bug — save.ts:8 — a blank title → saved as blank', '[P1] Bug: the save drops page 2', 'Bugs: save.ts:8 drops page 2',
    'a) Bug — the save drops page 2', '– Bug — the save drops page 2', '## Bugs found (2)', '## Gaps: 2', '## Blocker:',
    'Question: Open issue?', 'Bug: 1 + 1 = 1', 'Gap — no 403', 'Blocker check: none of the changes touch auth.',
    'Bug 3 — fixed: the label now trims', 'EXTRA TEST:', '  none.', 'You decide: keep the old label?', 'NOT VERIFIED: the Arabic screen',
    'COVERAGE:', '- C1 ✓ role-label.test.ts', 'REVIEW: PASS',
  ].join('\n');
  assert.deepEqual(read(outside + '\n\nNOTES: none\n'), []);
});

test('a line inside the block that is not in the shape is kept as unread, never dropped', () => {
  const unread = [];
  const notes = scan.reportNotes(block('Bug — save.ts:8 — a blank title → saved as blank', 'Gap | b.ts:9 | 51 rows', 'Bug | a.ts:3 | x | y'), [], unread);
  assert.deepEqual(notes.map((n) => n.kind), ['Bug']);
  assert.deepEqual(unread, ['Bug — save.ts:8 — a blank title → saved as blank', 'Gap | b.ts:9 | 51 rows']);
});

test('the reader never hangs: a line of 10,000 spaces and other long lines are read in under 100 ms', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const spaces = ' '.repeat(10000);
  const cases = {
    'a line of 10,000 spaces outside the block': `RECOMMEND: PASS\n${spaces}\nNOTES: none`,
    'a line of 10,000 spaces inside the block': block(spaces),
    'Bug + 10,000 spaces + x, inside and outside': `Bug${spaces}x\n` + block(`Bug${spaces}x`, `Bug |${spaces}| x |${spaces}| y`),
    '10,000 | marks': block('|'.repeat(10000)),
    'a line of 1 MB': block('Bug | a.ts:1 | ' + 'x '.repeat(500000) + '| y'),
    '5,000 note lines': block(...Array.from({ length: 5000 }, (_, i) => `Gap | a${i}.ts:${i} | ${'word '.repeat(20)} | ${' '.repeat(200)}wrong`)),
    'the grade word, then 10,000 open brackets': block('Bug (' + '('.repeat(10000) + ' | a | b | c'),
  };
  for (const [name, report] of Object.entries(cases)) {
    const ms = fastest(() => scan.reportNotes(report, [], []));
    assert.ok(ms < 100, `${name}: ${ms.toFixed(1)} ms`);
  }
  assert.deepEqual(scan.reportNotes(block(spaces)), [], 'a blank line in the block is no note');
});

// ---- The restate Blocker, through the guards' own scan ----
const at = (n) => new Date(Date.UTC(2026, 10, 30, 6, 0, 0) + n * 1000).toISOString();
const msg = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), ...rest });
const call = (id, name, input, n) => msg('assistant', [{ type: 'tool_use', id, name, input }], n);
const result = (id, content, n, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], n, toolUseResult ? { toolUseResult } : {});
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. The report follows:';
const handBack = (id, report, n) => ({ type: 'attachment', timestamp: at(n), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
  origin: { kind: 'peer', from: id, senderTaskId: id, name: 'independent-reviewer' },
  prompt: '<agent-message from="' + id + '">\n' + FRAME + '\n' + report.split('\n').map((l) => '  ' + l).join('\n') + '\n</agent-message>' } });
const launch = (id, n) => [
  call(id + '-call', 'Agent', { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.', run_in_background: true }, n),
  result(id + '-call', 'Async agent launched successfully.', n, { isAsync: true, status: 'async_launched', agentId: id }),
];
const again = (id, n) => call('send' + n, 'SendMessage', { to: id, message: 'Restate your notes in one block.' }, n);
let file = 0;
const scanOf = (entries) => {
  const p = path.join(root, `s${++file}.jsonl`);
  fs.writeFileSync(p, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(p);
};
const FREE = 'RECOMMEND: FAIL\n\n- Bug — save.ts:8 — a blank title → saved as blank';

test('a report with no block gives one restate Blocker; the same reviewer restating in the shape closes it', () => {
  const first = scanOf([...launch('r1', 1), handBack('r1', FREE, 2)]);
  assert.equal(first.openReviewNotes.length, 1);
  assert.equal(first.openReviewNotes[0].kind, 'Blocker');
  assert.match(first.openReviewNotes[0].text, /no NOTES block: send the reviewer this, once: "Restate your notes in one block/);
  const fixed = scanOf([...launch('r1', 1), handBack('r1', FREE, 2), again('r1', 3), handBack('r1', block('Bug | save.ts:8 | a blank title | saved as blank'), 4)]);
  assert.deepEqual(fixed.reviewNotes.map((n) => `${n.n} ${n.kind} ${n.outcome}`), ['1 Blocker restated', '2 Bug null']);
});

test('a reviewer that restates and is still not in the shape keeps the Blocker open, for the owner', () => {
  const r = scanOf([...launch('r1', 1), handBack('r1', FREE, 2), again('r1', 3), handBack('r1', FREE + '\n- Gap — x.ts:1 — y', 4)]);
  assert.equal(r.reviewNotes.length, 1, 'one Blocker, never a second');
  assert.equal(r.openReviewNotes[0].asks, true);
  assert.match(r.openReviewNotes[0].text, /restated once and its report is still not in the NOTES shape: the owner decides it/);
});

test('a good line of a report that is partly out of shape counts once, and the restated copy keeps its number', () => {
  const half = block('Bug | a.ts:3 | x | y', 'Gap — b.ts:9 — 51 rows');
  const r = scanOf([...launch('r1', 1), handBack('r1', half, 2), again('r1', 3), handBack('r1', block('Bug | a.ts:3 | x | y', 'Gap | b.ts:9 | 51 rows | page 2 is empty'), 4)]);
  assert.deepEqual(r.reviewNotes.map((n) => `${n.n} ${n.kind} ${n.outcome}`), ['1 Blocker restated', '2 Bug null', '3 Gap null']);
});

test('a FAIL report whose block holds no Blocker, Bug or Gap is sent back too', () => {
  const r = scanOf([...launch('r1', 1), handBack('r1', 'RECOMMEND: FAIL\n\nNOTES: none\n', 2)]);
  assert.match(r.openReviewNotes[0].text, /said FAIL but its NOTES block holds no Blocker, Bug or Gap/);
  const pass = scanOf([...launch('r1', 1), handBack('r1', 'RECOMMEND: PASS\n\nNOTES: none\n', 2)]);
  assert.equal(pass.reviewNotes.length, 0);
});
