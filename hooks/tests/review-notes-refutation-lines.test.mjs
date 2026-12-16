import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-07 (owner, speed part 2 task 1; test 9 problem 6): "A fix made while the note check runs does not void its
// answer for a note the fix did not touch." In test 9 the author fixed plainly right notes while the check ran; every
// refutation whose files the fix edited was voided and the check ran again (122 s). The promise: an Edit of a file the
// note or the evidence cites WITH a line keeps the refutation unless a changed line lies within 3 lines of a cited line
// (the cited lines move with the lines added or removed above them); every other rule of the scoped staleness stays.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realRequire = createRequire(import.meta.url);
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'review-notes-lines-')));
const stateDir = path.join(root, 'state');
process.env.SANAD_STATE_DIR = stateDir;
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const scan = realRequire(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const repo = 'C:/repos/example';
const at = (n) => new Date(Date.UTC(2026, 11, 7, 6, 0, 0) + n * 1000).toISOString();
const msg = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), ...rest });
const call = (id, name, input, n) => msg('assistant', [{ type: 'tool_use', id, name, input }], n);
const result = (id, content, n, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], n, toolUseResult ? { toolUseResult } : {});
const say = (text, n) => msg('assistant', [{ type: 'text', text }], n);
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:';
const handBack = (id, report, n) => ({ type: 'attachment', timestamp: at(n), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
  origin: { kind: 'peer', from: id, senderTaskId: id, name: 'x' },
  prompt: '<agent-message from="' + id + '">\n' + FRAME + '\n' + report.split('\n').map((l) => '  ' + l).join('\n') + '\n</agent-message>' } });
const launch = (id, n, input) => [call(id + '-call', 'Agent', { description: 'x', run_in_background: true, ...input }, n),
  result(id + '-call', 'Async agent launched successfully.', n, { isAsync: true, status: 'async_launched', agentId: id })];
const run = (id, n, input, report) => [...launch(id, n, input), handBack(id, report, n + 1)];
const REVIEWER = { subagent_type: 'independent-reviewer', prompt: 'You are the independent reviewer (read-only). Review the diff.' };
const CHECKER = { subagent_type: 'note-checker', prompt: 'Seat: Note check, before any fix. Read-only.' };
// Test 9's N5 in small: the note names Topbar.tsx:197; the evidence names auth-store.ts:57 and :66-69.
const GAP = 'RECOMMEND: FAIL\n\nNOTES:\nGap | src/Topbar.tsx:197 | a saved role of 7 | toLowerCase throws\nEND NOTES';
const EV = 'src/auth-store.ts:57 login() is the only writer, and setProfilePicture at :66-69 copies the user; the server sends strings';
const REFUTED = 'REFUTED 1 — ' + EV;
const REF = 'NOTE 1: refuted — ' + EV;
const gap = () => run('rv1', 1, REVIEWER, GAP);
let k = 0;
// An Edit as the host records it: the result carries structuredPatch hunks ([' ' kept, '-' removed, '+' added] lines).
function edit(n, file, oldStart, removed, added, context = 1) {
  k++;
  const lines = [...Array(context).fill(' kept'), ...Array(removed).fill('-old'), ...Array(added).fill('+new'), ...Array(context).fill(' kept')];
  const hunk = { oldStart: oldStart - context, oldLines: removed + 2 * context, newStart: oldStart - context, newLines: added + 2 * context, lines };
  return [call('e' + k, 'Edit', { file_path: repo + '/' + file, old_string: 'old', new_string: 'new' }, n),
    result('e' + k, 'The file has been updated.', n, { filePath: repo + '/' + file, structuredPatch: [hunk], originalFile: '', userModified: false })];
}
const bare = (n, file) => { k++; return [call('e' + k, 'Edit', { file_path: repo + '/' + file }, n), result('e' + k, 'File updated.', n)]; };
const outcomes = (entries) => {
  const f = path.join(root, 't' + (++k) + '.jsonl');
  fs.writeFileSync(f, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f).reviewNotes.map((x) => x.outcome);
};
const checked = () => [...gap(), ...run('nc1', 4, CHECKER, REFUTED)];

test('a fix of another note in a cited file, far from every cited line, keeps the refutation (before and after the line)', () => {
  assert.deepEqual(outcomes([...checked(), ...edit(7, 'src/Topbar.tsx', 40, 1, 1), say(REF, 9)]), ['refuted'], 'the note\'s file, 157 lines away');
  assert.deepEqual(outcomes([...checked(), ...edit(7, 'src/auth-store.ts', 20, 2, 5), say(REF, 9)]), ['refuted'], 'the evidence\'s file, far above');
  assert.deepEqual(outcomes([...checked(), say(REF, 7), ...edit(9, 'src/auth-store.ts', 100, 1, 1)]), ['refuted'], 'closed first, then a far edit');
});

test('a change that touches a cited line, or comes within 3 lines of it, still cancels', () => {
  assert.deepEqual(outcomes([...checked(), ...edit(7, 'src/Topbar.tsx', 197, 1, 1), say(REF, 9)]), [null], 'the note\'s own line');
  assert.deepEqual(outcomes([...checked(), ...edit(7, 'src/auth-store.ts', 60, 1, 1), say(REF, 9)]), [null], '3 lines below :57');
  assert.deepEqual(outcomes([...checked(), ...edit(7, 'src/auth-store.ts', 68, 0, 2), say(REF, 9)]), [null], 'lines added inside :66-69');
  assert.deepEqual(outcomes([...checked(), say(REF, 7), ...edit(9, 'src/auth-store.ts', 57, 1, 1)]), [null], 'closed first, then the cited line');
});

test('lines added above a cited line widen it both ways: the checker may have read the file before or after them', () => {
  // 20 lines added at line 10: the checker's :57 may be the line now at 77 (read before) or at 57 (read after: review
  // round 1). An edit at either touches it; an edit far below both still keeps the refutation.
  assert.deepEqual(outcomes([...checked(), ...edit(7, 'src/auth-store.ts', 10, 0, 20), ...edit(8, 'src/auth-store.ts', 77, 1, 1), say(REF, 9)]), [null]);
  assert.deepEqual(outcomes([...checked(), ...edit(7, 'src/auth-store.ts', 10, 0, 20), ...edit(8, 'src/auth-store.ts', 57, 1, 1), say(REF, 9)]), [null]);
  assert.deepEqual(outcomes([...checked(), ...edit(7, 'src/auth-store.ts', 10, 0, 20), ...edit(8, 'src/auth-store.ts', 150, 1, 1), say(REF, 9)]), ['refuted']);
});

test('review round 1: a note or evidence long enough to have been cut counts its files whole', () => {
  // The evidence cites :57 first and :250 after 300 characters: the scanner keeps only :57, so a far edit at 250 must cancel.
  const long = 'src/auth-store.ts:57 login() is the only writer ' + 'and it keeps the role a string '.repeat(9) + 'and at :250 the loader reads it';
  const g = () => [...gap(), ...run('nc1', 4, CHECKER, 'REFUTED 1 — ' + long)];
  assert.deepEqual(outcomes([...g(), ...edit(7, 'src/auth-store.ts', 250, 1, 1), say('NOTE 1: refuted — ' + long, 9)]), [null]);
});

test('review round 1: the red run of a note (note-check.mjs --red) is a test run, like red-proof --then-green', () => {
  assert.equal(scan.segmentIsVerify('node "C:/Users/x/.claude/skills/gate/scripts/note-check.mjs" --red N1 --test "keeps the total" --notes "C:/n"'), true);
  assert.equal(scan.segmentIsVerify('node C:/x/note-check.mjs --brief --notes C:/n --reports a.md'), false);
});

test('must not change: no line information, a file cited with no line, or an unknown path still cancels', () => {
  assert.deepEqual(outcomes([...checked(), ...bare(7, 'src/auth-store.ts'), say(REF, 9)]), [null], 'an Edit result with no lines');
  const noLine = 'REFUTED 1 — src/auth-store.ts:57 is the only writer; the server in src/Mapper.cs sends strings';
  assert.deepEqual(outcomes([...gap(), ...run('nc1', 4, CHECKER, noLine), ...edit(7, 'src/Mapper.cs', 300, 1, 1), say('NOTE 1: refuted — src/auth-store.ts:57 is the only writer; the server in src/Mapper.cs sends strings', 9)]), [null], 'a file cited with no line');
  k++;
  const git = [call('g' + k, 'Bash', { command: 'git stash' }, 7), result('g' + k, 'Saved working directory', 7)];
  assert.deepEqual(outcomes([...checked(), ...git, say(REF, 9)]), [null], 'a git move: no known path');
  assert.deepEqual(outcomes([...checked(), ...edit(7, 'src/Other.ts', 57, 1, 1), say(REF, 9)]), ['refuted'], 'a file nobody cites');
});

test('install replay: a --red call with no test named is refused before any test runs, so it is no test run', () => {
  assert.equal(scan.segmentIsVerify('node note-check.mjs --red x --notes .'), false);
});
