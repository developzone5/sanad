import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-08 (owner, last fix part 2, B1 and B2; test 11 problems 9 and 10).
// B1: "An answer to a note stays when a later fix did not touch the lines the note names." In test 11 the squash the tools
// print (`git reset --soft $(git merge-base …)` then `git commit`) made N5's refutation stale: a second note check, 139 s.
// B2: a refactor closes as `NOTE <n>: fixed, no behavior change — …`; the guards read it as a fixed line, by the same rule.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realRequire = createRequire(import.meta.url);
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'last2-notes-hooks-')));
const stateDir = path.join(root, 'state');
process.env.SANAD_STATE_DIR = stateDir;
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const scan = realRequire(path.join(hooks, 'lib', 'transcript-scan.js'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const repo = 'C:/repos/example';
const at = (n) => new Date(Date.UTC(2026, 11, 8, 6, 0, 0) + n * 1000).toISOString();
const msg = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), ...rest });
const call = (id, name, input, n) => msg('assistant', [{ type: 'tool_use', id, name, input }], n);
const result = (id, content, n, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], n, toolUseResult ? { toolUseResult } : {});
const say = (text, n) => msg('assistant', [{ type: 'text', text }], n);
const FRAME = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:';
const handBack = (id, report, n) => ({ type: 'attachment', timestamp: at(n), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
  origin: { kind: 'peer', from: id, senderTaskId: id, name: 'x' },
  prompt: '<agent-message from="' + id + '">\n' + FRAME + '\n' + report.split('\n').map((l) => '  ' + l).join('\n') + '\n</agent-message>' } });
const run = (id, n, input, report) => [call(id + '-call', 'Agent', { description: 'x', run_in_background: true, ...input }, n),
  result(id + '-call', 'Async agent launched successfully.', n, { isAsync: true, status: 'async_launched', agentId: id }), handBack(id, report, n + 1)];
const REVIEWER = { subagent_type: 'independent-reviewer', prompt: 'You are the independent reviewer (read-only). Review the diff.' };
const CHECKER = { subagent_type: 'note-checker', prompt: 'Seat: Note check, before any fix. Read-only.' };
const GAP = 'RECOMMEND: FAIL\n\nNOTES:\nGap | src/Topbar.tsx:197 | a saved role of 7 | toLowerCase throws\nEND NOTES';
const EV = 'src/auth-store.ts:57 login() is the only writer, and the server sends strings, so a role of 7 cannot be saved';
const REF = 'NOTE 1: refuted — ' + EV;
let k = 0;
const shell = (command, content, n) => { k++; return [call('s' + k, 'Bash', { command }, n), result('s' + k, content, n)]; };
const edit = (n) => { k++; return [call('e' + k, 'Edit', { file_path: repo + '/src/Topbar.tsx' }, n), result('e' + k, 'File updated.', n)]; };
const pass = (n) => shell('dotnet test', 'Passed!  - Failed:     0, Passed:     3', n);
const scanOf = (entries) => {
  const f = path.join(root, 't' + (++k) + '.jsonl');
  fs.writeFileSync(f, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(f);
};
const outcomes = (r) => r.reviewNotes.map((x) => x.outcome);
const checked = () => [...run('rv1', 1, REVIEWER, GAP), ...run('nc1', 4, CHECKER, 'REFUTED 1 — ' + EV)];
const SQUASH = 'cd C:/repos/example && git reset -q --soft $(git merge-base c33e1cbe13f HEAD) && git commit -q -F notes/commit-msg.txt';

test('B1: the squash the tools print (reset --soft to $(git merge-base …), then commit) keeps a refutation', () => {
  assert.deepEqual(outcomes(scanOf([...checked(), ...shell(SQUASH, '', 7), say(REF, 9)])), ['refuted'], 'refuted after the squash');
  assert.deepEqual(outcomes(scanOf([...checked(), say(REF, 7), ...shell(SQUASH, '', 9)])), ['refuted'], 'refuted, then the squash');
  assert.deepEqual(outcomes(scanOf([...checked(), ...shell('git reset --soft $(git rev-parse HEAD~2)', '', 7), say(REF, 9)])), ['refuted'], 'rev-parse names a commit too');
});

test('B1: a reset that moves files, or a substitution that is not a commit name, still cancels', () => {
  assert.deepEqual(outcomes(scanOf([...checked(), ...shell('git reset --hard $(git merge-base main HEAD)', '', 7), say(REF, 9)])), [null], 'reset --hard moves files');
  assert.deepEqual(outcomes(scanOf([...checked(), ...shell('git reset --soft $(cat base.txt)', '', 7), say(REF, 9)])), [null], 'an unknown substitution');
  assert.deepEqual(outcomes(scanOf([...checked(), ...shell('git checkout $(git merge-base main HEAD) -- src/Topbar.tsx', '', 7), say(REF, 9)])), [null], 'checkout of files');
  // Review by Codex (2026-12-08): a substitution can print two words; `checkout -b <name> main` moves files.
  assert.deepEqual(outcomes(scanOf([...checked(), ...shell('git checkout -b $(git rev-parse --abbrev-ref HEAD main)', '', 7), say(REF, 9)])), [null], 'checkout -b with a substitution');
});

// B3 (test 11 problem 3): "a Question they already answer is not asked again." N9 asked whether the Settings badges ship in
// this change; the owner had said so at the plan stop, before the report, and still had to answer again in the end list.
const QUESTION = 'RECOMMEND: PASS\n\nNOTES:\nQuestion | src/SettingsPage.tsx:40 | the Settings badges | do they ship in this change or a separate PR\nEND NOTES';
const PLAN_WORDS = 'The Settings badges and the export are fixed in this task with their tests, not left for the end list.';
const owner = (text, n) => msg('user', text, n);
test('B3: a Question is closed by the owner\'s words typed before its report; any other note still needs words after it', () => {
  const LINE = 'NOTE 1: user — "fixed in this task with their tests, not left for the end list"';
  assert.deepEqual(outcomes(scanOf([owner(PLAN_WORDS, 0), ...run('rv1', 1, REVIEWER, QUESTION), say(LINE, 4)])), ['user'], 'plan-stop words close the Question');
  const r = scanOf([owner(PLAN_WORDS, 0), ...run('rv1', 1, REVIEWER, QUESTION)]);
  assert.deepEqual(scan.openNotesAfter(r, LINE), [], 'the stop gate and the push guard read it the same way');
  const gap = scanOf([owner(PLAN_WORDS, 0), ...run('rv1', 1, REVIEWER, GAP), say(LINE, 4)]);
  assert.deepEqual(outcomes(gap), [null], 'a Gap needs words typed after its report');
  assert.match(gap.reviewNotes[0].problem, /not in a message the user typed after this report/);
  const never = scanOf([owner(PLAN_WORDS, 0), ...run('rv1', 1, REVIEWER, QUESTION), say('NOTE 1: user — "the badges ship in a separate PR later"', 4)]);
  assert.deepEqual(outcomes(never), [null], 'words the owner never typed still do not count');
});

test('B2: `fixed, no behavior change —` is a fixed line, judged by the fixed rule', () => {
  const rep = run('rv1', 1, REVIEWER, GAP);
  const LINE = 'NOTE 1: fixed, no behavior change — translateRole now calls roleLabel; the old copy is deleted';
  assert.deepEqual(outcomes(scanOf([...rep, ...edit(4), ...pass(5), say(LINE, 6)])), ['fixed'], 'an edit and a passing check after the note');
  const none = scanOf([...rep, say(LINE, 6)]);
  assert.deepEqual(outcomes(none), [null], 'no change after the note: still open');
  assert.match(none.reviewNotes[0].problem, /needs a code change and a passing test after the note/);
  const r = scanOf([...rep, ...edit(4), ...pass(5)]);
  assert.deepEqual(scan.openNotesAfter(r, LINE), [], 'the stop gate and the push guard read it through openNotesAfter');
  assert.deepEqual(scan.openNotesAfter(r, 'NOTE 1: fixed, some other words — translateRole now calls roleLabel').map((x) => x.n), [1], 'only the exact added words');
});
