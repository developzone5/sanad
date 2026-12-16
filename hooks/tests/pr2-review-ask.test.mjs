import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-12 (review of PR 2, findings F4 and F5) on the ask rule (SG-ASK) and the wait rule (SG-WAIT) of stop-gate.js.
// F4: the question is each sentence ending ? ؟ ？ in the last 3 non-empty lines; an exception word counts only inside that
// sentence; the plan's own message counts only while it is a plan (no code edit yet, or a size line that shows a change).
// F5: every one-way door of CLAUDE.md is named, in English and Arabic; and a question is not refused when the owner's
// newest typed message came after the task's last step and nothing was written or checked since (he interrupted).
// Real stop-gate.js in a child process; a temp folder shaped like a session, SANAD_STATE_DIR in a temp folder.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr2-review-ask-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work';
const tasks = root + '/tasks', state = root + '/state';
for (const d of [logs, tasks, state]) fs.mkdirSync(d, { recursive: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, SANAD_STATE_DIR: state };
delete env.SANAD_STOP_NOTES;
for (const k of Object.keys(env)) if (/^ORCA_/.test(k)) delete env[k];

let n = 0;
// Times: the task's marks are written one minute ago; an entry is "now" unless it says when.
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const at = () => new Date().toISOString();
const call = (name, input, text, extra = {}) => {
  const id = 'c' + ++n;
  return [{ type: 'assistant', cwd: root, timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: root, timestamp: at(), toolUseResult: extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }];
};
const typed = (text, when = ago(120000)) => [{ type: 'user', cwd: root, timestamp: when, message: { role: 'user', content: text } }];
const launch = (task, command, description) => call('Bash', { command, description, run_in_background: true },
  `Command running in background with ID: ${task}. Output is being written to: ${tasks}/${task}.output. You will be notified when it completes — do not poll that file or sleep while waiting.`,
  { backgroundTaskId: task });

function sanadTask(sid, stages) {
  const dir = state + '/timers/' + sid;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/timer.tsv', [`${ago(90000)}\tstep\tstart: the user's request — work`, ...stages.map((s) => `${ago(60000)}\tstep\t${s}`)].join('\n') + '\n');
  fs.writeFileSync(state + '/sanad-timer-active-' + sid, dir);
}
function stop(last, { stages = ['places', 'code'], sid = 's' + ++n, active = false, entries = [typed('Add the export button.')] } = {}) {
  sanadTask(sid, stages);
  const file = logs + '/' + sid + '.jsonl';
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const out = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env, cwd: root, input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: root, stop_hook_active: active, last_assistant_message: last }) });
  return JSON.parse(out.stdout || '{}');
}
const blocked = (o) => o.decision === 'block' && /\(SG-ASK\)$/.test(o.reason);

test('F4: a question on the line before the last is a question too', () => {
  assert.ok(blocked(stop('The export now writes CSV.\nShall I also sort the rows?\nThe tests pass.')));
  assert.ok(blocked(stop('هل أضيف التاريخ إلى اسم الملف؟\nالاختبارات تنجح.')), 'Arabic');
  // Further up than the last 3 non-empty lines is no question at the stop.
  assert.deepEqual(stop('Shall I also sort the rows?\nNo: the ticket asks for none.\nThe export writes CSV.\nThe tests pass.'), {});
});

test('F4: an exception word outside the question sentence does not let the question through; inside it, or a mark the workflow prints on its line, it still stops for the owner', () => {
  for (const text of [
    'I pushed nothing yet; the fix is local. Shall I rename the helper too?',
    'The browser shows the new list.\n\nShould the file name carry the date?',
    'Nothing to drop here. Should the export sort by name?',
    'The production config is untouched.\nShould the export sort by name?',
    'The end list is empty so far. Shall I go on with the sort?',
    'The check is not blocked. Shall I also add the header row?',
    'حذفت السطر القديم.\n\nهل أضيف التاريخ إلى اسم الملف؟',
  ]) assert.ok(blocked(stop(text)), text);
  // The exception inside the question sentence, or a mark the workflow prints on its line: the question stops for the owner.
  for (const text of [
    'The fix is committed. Shall I push the branch now?',
    'Where it goes: Pushing feat/export → PR base staging. Approve?',
    'Open http://localhost:5173/reports as admin@example.test and check the list. Does it look right?',
    'The old table is no longer read. Drop it now, or keep it one more release?',
    '🔴 Blocker: the API needs a key that is not in this repository. Which key should the test use?',
    'END LIST:\n1. [N3] The page title wording · Recommended: keep it.\n2. [N4] The sort order · Recommended: by date.\nDo you agree with both?',
    'هل أحذف الفرع القديم؟',
  ]) assert.deepEqual(stop(text), {}, text);
});

test('F4: a size or LANE line counts as the plan only before the first code edit, or when it shows a size change', () => {
  // A report that quotes the size line after the code started is no plan.
  assert.ok(blocked(stop('▸ size: small — one place · places: 1\nThe code is in. Shall I also rename the helper?')));
  assert.ok(blocked(stop('LANE: I recommend "go quick"\nThe export is done. Shall I also sort the rows?')));
  // The plan asked again because the size changed.
  assert.deepEqual(stop('▸ size: small → medium — it grew to two sides · places: 5\n\nGo?'), {});
  assert.deepEqual(stop('SIZE GREW: medium\n▸ size: medium — two sides · places: 5\n\nGo?'), {});
  // Before the first code edit it is the plan, as before.
  assert.deepEqual(stop('▸ size: small — one place · places: 1\n\nGo?', { stages: ['places', 'proof'] }), {});
});

test('F4: while a job runs, a quoted size line after the code started does not pass the wait rule', () => {
  const job = launch('bwalk' + ++n, `node --test x.test.mjs > ${root}/walk.txt 2>&1`, 'Run the walks');
  const o = stop('▸ size: small — one place\n\nAnswer go or go quick.', { entries: [typed('Add it.'), job] });
  assert.equal(o.decision, 'block', JSON.stringify(o));
  assert.match(o.reason, /\(SG-WAIT\)$/);
  assert.deepEqual(stop('▸ size: small — one place\n\nAnswer go or go quick.', { stages: ['places'], entries: [typed('Add it.'), job] }), {});
});

test('F5: every one-way door of CLAUDE.md stops for the owner, in English and in Arabic', () => {
  for (const text of [
    'Retries need a library. Shall I add the new package Polly?',
    'The column name is wrong. Shall I remove the last migration and add a new one?',
    'Shall I run the migration down on the test database?',
    'The local branch has a bad commit. Shall I run git reset --hard on it?',
    'The branch is behind. Shall I force-push it after the rebase?',
    'Shall I rewrite the history to drop the secret?',
    'Git has no name here. Which user.email should the commit use?',
    'The token leaked in the log. Shall I revoke it and make a new one?',
    'Shall I run the backfill against the shared database?',
    'هل أضيف حزمة جديدة للتسجيل؟',
    'هل أشغلها على قاعدة البيانات المشتركة؟',
    'هل أنفذ دفع قسري للفرع؟',
    'هل أتراجع عن الترحيل الأخير؟',
    'هل أشغله على بيئة الإنتاج؟',
  ]) assert.deepEqual(stop(text), {}, text);
  // Plain mid-task questions in Arabic still are refused.
  assert.ok(blocked(stop('أضفت زر التصدير.\n\nهل أرتب الصفوف حسب التاريخ؟')));
});

test('F5: the owner interrupted with his own question: the answer may end with a question', () => {
  const later = new Date(Date.now() - 5000).toISOString();
  const answer = 'It holds the user id and the day. Should it hold the region too?';
  assert.deepEqual(stop(answer, { entries: [typed('Add the export button.'), typed('What does the cache key hold?', later)] }), {});
  // The same answer after the task went on since his message (a code edit) is refused.
  const edit = call('Edit', { file_path: root + '/src/cache.js', old_string: 'a', new_string: 'b' }, 'The file has been updated successfully.');
  assert.ok(blocked(stop(answer, { entries: [typed('Add the export button.'), typed('What does the cache key hold?', later), edit] })));
  // A check run since his message counts as the task going on too.
  const check = call('Bash', { command: 'npm test' }, '1 passing');
  assert.ok(blocked(stop(answer, { entries: [typed('Add the export button.'), typed('What does the cache key hold?', later), check] })));
  // His message before the task's last step is no interruption.
  assert.ok(blocked(stop(answer, { entries: [typed('Add the export button.'), typed('What does the cache key hold?', ago(100000))] })));
  // A tool result or a reminder is not the owner.
  const reminder = [{ type: 'user', cwd: root, timestamp: later, isMeta: true, message: { role: 'user', content: 'What does the cache key hold?' } }];
  assert.ok(blocked(stop(answer, { entries: [typed('Add the export button.'), reminder] })));
});
