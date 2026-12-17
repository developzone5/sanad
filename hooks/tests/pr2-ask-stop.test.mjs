import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-12 (owner, PR 2 item 5): "Never end a turn with a step left to do. Accept the owner's short reply. No question in
// the middle of a task: questions come at the plan stop only." Inside a Sanad task, a stop whose last line asks the user a
// question is refused once (SG-ASK) unless it is the plan stop or an exception the owner kept (decision D5): a one-way
// door, a push or PR approval, the browser check, a blocker with no safe default (and the end list asked at the end).
// The plan stop: the plan's own message, or a task whose timer shows no code edit yet. Real stop-gate.js in a child
// process; a temp folder shaped like a session (its log under .claude/projects), SANAD_STATE_DIR in a temp folder.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr2-ask-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work';
const tasks = root + '/tasks', state = root + '/state';
for (const d of [logs, tasks, state]) fs.mkdirSync(d, { recursive: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, SANAD_STATE_DIR: state };
delete env.SANAD_STOP_NOTES;
for (const k of Object.keys(env)) if (/^ORCA_/.test(k)) delete env[k];

let n = 0;
const at = () => new Date().toISOString();
const call = (name, input, text, extra = {}) => {
  const id = 'c' + ++n;
  return [{ type: 'assistant', cwd: root, timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: root, timestamp: at(), toolUseResult: extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }];
};
const typed = (text) => [{ type: 'user', cwd: root, timestamp: at(), message: { role: 'user', content: text } }];
const launch = (task, command, description) => call('Bash', { command, description, run_in_background: true },
  `Command running in background with ID: ${task}. Output is being written to: ${tasks}/${task}.output. You will be notified when it completes — do not poll that file or sleep while waiting.`,
  { backgroundTaskId: task });

// A Sanad task (Sanad's Step 0 wrote its timer). `stages`: the steps the hooks marked since (lib/timer-idle.cjs autoStage).
function sanadTask(sid, stages) {
  const dir = state + '/timers/' + sid;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/timer.tsv', [`${at()}\tstep\tstart: the user's request — work`, ...stages.map((s) => `${at()}\tstep\t${s}`)].join('\n') + '\n');
  fs.writeFileSync(state + '/sanad-timer-active-' + sid, dir);
}
function stop(last, { stages = ['places', 'code'], task = true, sid = 's' + ++n, active = false, entries = [typed('Add the export button.')] } = {}) {
  if (task) sanadTask(sid, stages);
  const file = logs + '/' + sid + '.jsonl';
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const out = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env, cwd: root, input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: root, stop_hook_active: active, last_assistant_message: last }) });
  return JSON.parse(out.stdout || '{}');
}

test('a question in the middle of a task is refused once: take the safe default, record it for the end list, go on', () => {
  const sid = 'mid' + ++n;
  const o = stop('The export now writes CSV.\n\nShould the file name carry the date too?', { sid });
  assert.equal(o.decision, 'block', JSON.stringify(o));
  assert.match(o.reason, /\(SG-ASK\)$/);
  assert.ok(o.reason.includes('Take the safe default') && o.reason.includes('decide --kind mine') && o.reason.includes(' next'), o.reason);
  // The same text again passes: the author judged it one of the exceptions.
  assert.deepEqual(stop('The export now writes CSV.\n\nShould the file name carry the date too?', { sid, active: true }), {});
});

test('an Arabic question mark in the middle of a task is a question too', () => {
  assert.equal(stop('أضفت زر التصدير.\n\nهل أضيف التاريخ إلى اسم الملف؟').decision, 'block');
});

test('the plan stop: a question before the first code edit passes, and the plan message passes after one', () => {
  assert.deepEqual(stop('Which engine for this task?', { stages: [] }), {});
  assert.deepEqual(stop('Two places read the same rule.\n\nShall I fix both in one PR?', { stages: ['places', 'second look', 'proof', 'tests'] }), {},
    'a warm proof copy or a build while the owner reads the plan is no code edit');
  assert.deepEqual(stop('LANE: I recommend "go"\n▸ size: medium — two sides · places: 4\n\nGo?', { stages: ['places'] }), {});
  // Review of PR 2 (F4): after the first code edit the plan counts again only when its size line shows a size change.
  assert.deepEqual(stop('▸ size: small → medium — the change grew to two sides · places: 5\n\nGo?'), {});
  // The same question once the code has started (a stage that resumed counts too) is no plan stop.
  assert.equal(stop('Two places read the same rule.\n\nShall I fix both in one PR?', { stages: ['places', 'code', 'resumed: code'] }).decision, 'block');
});

test('the exceptions the owner kept still stop for the owner in the middle of a task', () => {
  assert.equal(stop('The export is done. Shall I also sort the rows?').decision, 'block', 'a plain question is no exception');
  for (const text of [
    'What I changed: the export.\nWhere it goes: Pushing feat/export → PR base staging. Approve?',
    'Open http://localhost:5173/reports as admin@example.test and check the list. Does it look right?',
    'The old table is no longer read. Drop it now, or keep it one more release?',
    '🔴 Blocker: the API needs a key that is not in this repository, and there is no safe default. Which key should the test use?',
    'END LIST:\n1. [N3] The page title wording · Recommended: keep it. Do you agree?',
  ]) assert.deepEqual(stop(text), {}, text);
});

test('a session that is no Sanad task is never refused for a question; the same question inside a task is', () => {
  assert.deepEqual(stop('Should the file name carry the date too?', { task: false }), {});
  assert.equal(stop('Should the file name carry the date too?').decision, 'block');
});

test('a final text that asks nothing is not touched by this rule; the same text ending with a question is', () => {
  assert.deepEqual(stop('The export now writes CSV, and its tests pass.'), {});
  assert.equal(stop('The export now writes CSV, and its tests pass. Ready for the next part?').decision, 'block');
});

test('the sixth refused question in a row passes, so the rule never locks a session', () => {
  const sid = 'run' + ++n;
  for (let i = 1; i <= 5; i++) assert.equal(stop(`Question number ${i}, shall I go on?`, { sid, active: i > 1 }).decision, 'block', 'stop ' + i);
  assert.deepEqual(stop('Question number 6, shall I go on?', { sid, active: true }), {});
});

test('a running job: a question in the middle of the task no longer passes the wait rule; the plan message does', () => {
  const job = launch('bwalk' + ++n, `node --test x.test.mjs > ${root}/walk.txt 2>&1`, 'Run the walks');
  const mid = stop('Shall I rename the helper too?', { entries: [typed('Add it.'), job] });
  assert.equal(mid.decision, 'block', JSON.stringify(mid));
  assert.match(mid.reason, /\(SG-WAIT\)$/);
  // The plan's own message, while the warm copies and the build run in the background (item 9), with no question mark.
  assert.deepEqual(stop('LANE: I recommend "go quick"\n▸ size: small — one place\n\nAnswer go or go quick.', { stages: ['places', 'proof'], entries: [typed('Add it.'), job] }), {});
});
