import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-12 (Codex review of PR 110, findings F10, F11, F12) on the ask rule (SG-ASK) of stop-gate.js.
// F10: each question sentence is judged on its own; one allowed question does not let an unrelated one through.
// F11: Arabic publishing words (رفع / دفع الفرع، طلب الدمج، فتح PR) and English "opening the PR" / "open a PR" are a
// push or PR approval. F12: plural forms of the one-way-door words (branches, databases, …) count.
// Real stop-gate.js in a child process; a temp folder shaped like a session, SANAD_STATE_DIR in a temp folder.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr2-codex-ask-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work';
const state = root + '/state';
for (const d of [logs, state]) fs.mkdirSync(d, { recursive: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, SANAD_STATE_DIR: state };
delete env.SANAD_STOP_NOTES;
for (const k of Object.keys(env)) if (/^ORCA_/.test(k)) delete env[k];

let n = 0;
// The task's marks are written one minute ago; the owner's message two minutes ago (so he did not interrupt).
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const typed = (text, when = ago(120000)) => [{ type: 'user', cwd: root, timestamp: when, message: { role: 'user', content: text } }];

// A Sanad task past its first code edit.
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

test('[codex 110 F10] an allowed question does not let an unrelated question through, on one line or the next', () => {
  for (const text of [
    'Shall I push the branch? Should I rename the helper too?',
    'Should I rename the helper too? Shall I push the branch?',
    'Shall I push the branch?\nShould I rename the helper too?',
    'May I drop the old table? Should the export sort by name?',
    'هل أحذف الفرع القديم؟ هل أرتب الصفوف حسب التاريخ؟',
  ]) assert.ok(blocked(stop(text)), text);
  // Every question an exception: the stop waits for the owner, as before.
  for (const text of [
    'Shall I push the branch? Or open the PR as a draft first?',
    'Shall I push the branch?\nMay I drop the old table after it?',
  ]) assert.deepEqual(stop(text), {}, text);
});

test('[codex 110 F11] Arabic push words and English "opening the PR" / "open a PR" are a push or PR approval', () => {
  for (const text of [
    'هل أرفع الفرع إلى GitHub؟',
    'هل ارفع الفرع الآن؟',
    'الإصلاح جاهز. هل أرفعه إلى GitHub؟',
    'هل أدفع التغييرات إلى الفرع؟',
    'هل أفتح طلب الدمج الآن؟',
    'هل أفتح PR الآن؟',
    'Do you approve opening the PR?',
    'Shall I open a PR for it?',
    'May I create the pull request now?',
  ]) assert.deepEqual(stop(text), {}, text);
  // The same verbs without a branch, a push or a PR are no approval: "raise the log level", "the payment flow".
  for (const text of [
    'هل أرفع مستوى التسجيل؟',
    'هل أغير مسار الدفع؟',
    'Should I open the file in a new tab?',
  ]) assert.ok(blocked(stop(text)), text);
});

test('[codex 110 F12] the plural forms of the one-way-door words stop for the owner', () => {
  for (const text of [
    'May I delete both branches?',
    'Shall I delete the two test databases?',
    'Shall I run the backfill against the shared databases?',
    'Shall I run the fix on the live databases?',
    'Do you approve the deletion of the old records?',
    'هل أشغلها على قواعد البيانات المشتركة؟',
  ]) assert.deepEqual(stop(text), {}, text);
  // A plural with no one-way door is still a mid-task question.
  assert.ok(blocked(stop('Should the export list both branches by name?')));
});
