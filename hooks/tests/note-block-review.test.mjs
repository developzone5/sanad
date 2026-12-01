import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-11-30 (light path B, the one review round): the honest-path holes both reviewers found in tasks 1 and 2, each
// with a test that fails on the code they read.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realRequire = createRequire(import.meta.url);
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'note-block-review-')));
const stateDir = path.join(root, 'state');
process.env.SANAD_STATE_DIR = stateDir;
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const scan = realRequire(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const block = (...rows) => ['RECOMMEND: FAIL', '', 'NOTES:', ...rows, 'END NOTES', ''].join('\n');
const capped = (...rows) => ['RECOMMEND: FAIL', '', 'NOTES (max 5):', ...rows, 'END NOTES', ''].join('\n');
const read = (report) => scan.reportNotes(report).map((n) => `${n.kind}: ${n.text}`);
const at = (n) => new Date(Date.UTC(2026, 10, 30, 6, 0, 0) + n * 1000).toISOString();
const msg = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), ...rest });
const call = (id, name, input, n) => msg('assistant', [{ type: 'tool_use', id, name, input }], n);
const result = (id, content, n, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], n, toolUseResult ? { toolUseResult } : {});
const shell = (id, command, content, n) => [call(id, 'Bash', { command }, n), result(id, content, n)];
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. The report follows:';
const handBack = (id, report, n) => ({ type: 'attachment', timestamp: at(n), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
  origin: { kind: 'peer', from: id, senderTaskId: id, name: 'independent-reviewer' },
  prompt: '<agent-message from="' + id + '">\n' + FRAME + '\n' + report.split('\n').map((l) => '  ' + l).join('\n') + '\n</agent-message>' } });
const launch = (id, n, input = { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.', run_in_background: true }) => [
  call(id + '-call', 'Agent', input, n),
  result(id + '-call', 'Async agent launched successfully.', n, { isAsync: true, status: 'async_launched', agentId: id }),
];
let k = 0;
const scanOf = (entries) => {
  const p = path.join(root, `s${++k}.jsonl`);
  fs.writeFileSync(p, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(p);
};
const FREE = 'RECOMMEND: FAIL\n\n- Bug — save.ts:8 — a blank title → saved as blank';
const state = (r) => r.reviewNotes.map((n) => `${n.n} ${n.kind} ${n.outcome}`);

test('a report file in the shape closes only its own file\'s resend request, never another file\'s', () => {
  const r = scanOf([...launch('r1', 1), handBack('r1', 'RECOMMEND: PASS\n\nNOTES: none', 2),
    ...shell('c1', 'cat C:/n/codex-risk.md', FREE, 3),
    ...shell('c2', 'cat C:/n/codex-whole.md', block('Gap | src/b.ts:9 | 51 rows | page 2 is empty'), 4)]);
  assert.deepEqual(state(r), ['1 Blocker null', '2 Gap null']);
  const again = scanOf([...launch('r1', 1), handBack('r1', 'RECOMMEND: PASS\n\nNOTES: none', 2),
    ...shell('c1', 'cat C:/n/codex-risk.md', FREE, 3),
    ...shell('c3', 'cat "C:/n/codex-risk.md"', block('Bug | save.ts:8 | a blank title | saved as blank'), 5)]);
  assert.deepEqual(state(again), ['1 Blocker restated', '2 Bug null']);
  const viaRead = scanOf([...launch('r1', 1), handBack('r1', 'RECOMMEND: PASS\n\nNOTES: none', 2),
    call('rd1', 'Read', { file_path: 'C:/n/codex-review.md' }, 3), result('rd1', FREE, 3),
    call('rd2', 'Read', { file_path: 'C:/n/codex-review.md' }, 4), result('rd2', block('Bug | save.ts:8 | a blank title | saved as blank'), 4)]);
  assert.deepEqual(state(viaRead), ['1 Blocker restated', '2 Bug null']);
});

test('an expert or the boss that writes "you decide" outside a NOTES block still asks the user', () => {
  const r = scanOf([...launch('ex1', 1, { subagent_type: 'braintrust-expert', description: 'Architect', prompt: 'Seat: Architect. Read-only.', run_in_background: true }),
    handBack('ex1', 'POSITION: keep the queue.\n- Ship it as is? you decide.\n```\nyou decide: an example inside a fence\n```', 2)]);
  assert.deepEqual(r.openReviewNotes.map((n) => `${n.kind}: ${n.text}`), ['Question: Ship it as is? you decide.']);
});

test('a note set aside past one report\'s five is open again when a report gives it among its five', () => {
  const six = Array.from({ length: 5 }, (_, i) => `Gap | src/a${i}.ts:${i} | input ${i} | result ${i}`);
  const late = 'Bug | src/role.ts:12 | a saved role [7] | crash';
  const r = scanOf([...launch('r1', 1), handBack('r1', 'RECOMMEND: PASS\n\nNOTES: none', 2),
    ...shell('c1', 'cat C:/n/codex-risk.md', capped(...six, late), 3),
    ...shell('c2', 'cat C:/n/codex-whole.md', capped(late), 4)]);
  const bug = r.reviewNotes.find((n) => n.kind === 'Bug');
  assert.equal(bug.outcome, null);
  assert.ok(r.openReviewNotes.some((n) => n.n === bug.n));
});

test('the also: line is kept whole for the owner, not cut at 300 characters', () => {
  const twelve = Array.from({ length: 12 }, (_, i) => `finding ${i + 1}: the export pads the role in column ${i + 1} of the sheet`).join('; ');
  const notes = scan.reportNotes(capped('Gap | a.ts:1 | x | y', 'also: ' + twelve));
  assert.equal(notes[1].text, 'also: ' + twelve);
  assert.match(notes[1].text, /finding 12:/);
});

test('a NOTES block inside a fenced code block is an example, never notes', () => {
  const sample = ['', 'Test for Bug a.ts:3:', '```text', 'NOTES:', 'Bug | z.ts:1 | sample | sample', 'END NOTES', '```'].join('\n');
  assert.deepEqual(read(block('Gap | b.ts:9 | 51 rows | page 2 is empty') + sample), ['Gap: b.ts:9 — 51 rows — page 2 is empty']);
  const onlyFenced = ['RECOMMEND: FAIL', '```', 'NOTES:', 'Gap | b.ts:9 | 51 rows | page 2 is empty', 'END NOTES', '```'].join('\n');
  assert.deepEqual(read(onlyFenced), []);
  assert.match(scan.reportProblem(onlyFenced), /^the report holds no NOTES block/);
});

test('a grade with two brackets is read: the class first, (RARE) kept in the text', () => {
  const classes = [], unread = [];
  const notes = scan.reportNotes(block('Bug (CLIENT STATE) (RARE) | a.ts:3 | a stale tab | old role shown', 'Gap (HYGIENE) (RARE) | b.ts:1 | copied helper | fix cost: one line'), classes, unread);
  assert.deepEqual(unread, []);
  assert.deepEqual(notes.map((n) => `${n.kind}: ${n.text}`), ['Bug: (CLIENT STATE) (RARE) a.ts:3 — a stale tab — old role shown', 'Gap: (HYGIENE) (RARE) b.ts:1 — copied helper — fix cost: one line']);
  assert.deepEqual(classes, ['CLIENT STATE', 'HYGIENE']);
  const three = [];
  scan.reportNotes(block('Bug (A) (B) (C) | a.ts:3 | x | y'), [], three);
  assert.equal(three.length, 1, 'three brackets are not the shape');
});

test('a NOTES: line with nothing after it and no END NOTES goes back to the reviewer', () => {
  assert.match(scan.reportProblem('RECOMMEND: PASS\n\nNOTES:\n'), /NOTES block holds 1 line\(s\) not in the shape, the first: "NOTES: opened, with no line and no END NOTES"/);
  assert.equal(scan.reportProblem('RECOMMEND: PASS\n\nNOTES:\nEND NOTES\n'), '', 'an empty closed block is a clean report');
  assert.equal(scan.reportProblem('RECOMMEND: FAIL\n\nNOTES:\nBug | a.ts:3 | x | y\n'), '', 'a block with a note and no END NOTES is still read');
});
