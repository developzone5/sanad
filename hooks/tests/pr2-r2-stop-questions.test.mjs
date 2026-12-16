import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-12 (Codex re-check of PR 110: F10, N12, N13) on the ask rule (SG-ASK) of stop-gate.js.
// F10: a workflow mark (the ship brief's `→ PR base`) covers its own bare "Approve?" only, not a second question on its line.
// N12: the Arabic PR words need a whole PR: "Preview" is no PR. N13: "deleted records" is no one-way door.
// Each refused question is refused once: the same text again passes. Real stop-gate.js in a child process; a temp folder
// shaped like a session, SANAD_STATE_DIR in a temp folder.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr2-r2-ask-'))).replace(/\\/g, '/');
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
const typed = (text) => [{ type: 'user', cwd: root, timestamp: ago(120000), message: { role: 'user', content: text } }];

// A Sanad task past its first code edit.
function sanadTask(sid) {
  const dir = state + '/timers/' + sid;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/timer.tsv', [`${ago(90000)}\tstep\tstart: the user's request — work`, `${ago(60000)}\tstep\tplaces`, `${ago(60000)}\tstep\tcode`].join('\n') + '\n');
  fs.writeFileSync(state + '/sanad-timer-active-' + sid, dir);
}
function stop(last, { sid = 's' + ++n, active = false } = {}) {
  sanadTask(sid);
  const file = logs + '/' + sid + '.jsonl';
  fs.writeFileSync(file, typed('Add the export button.').map((e) => JSON.stringify(e) + '\n').join(''));
  const out = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env, cwd: root, input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: root, stop_hook_active: active, last_assistant_message: last }) });
  return JSON.parse(out.stdout || '{}');
}
const blocked = (o) => o.decision === 'block' && /\(SG-ASK\)$/.test(o.reason);
// Refused once, then the same text passes (the author judged it an exception).
function refusedOnce(text) {
  const sid = 'once' + ++n;
  assert.ok(blocked(stop(text, { sid })), 'refused: ' + text);
  assert.deepEqual(stop(text, { sid, active: true }), {}, 'the same text again passes: ' + text);
}

test('[codex 110 F10] the ship brief\'s mark covers its own "Approve?" only: a second question on the line is refused once', () => {
  refusedOnce('Pushing fix → PR base dev. Approve? Rename the helper?');
  refusedOnce('Where it goes: Pushing feat/export → PR base staging. Approve? Should the export also sort by name?');
  refusedOnce('🔴 Blocker: the API needs a key. Which key should the test use? Should I also rename the helper?');
  // The brief alone, or a second question that is itself an exception, still stops for the owner.
  for (const text of [
    'Pushing fix → PR base dev. Approve?',
    'Where it goes: Pushing feat/export → PR base staging. Approve?',
    'Pushing fix → PR base dev. Approve? Or open the PR as a draft first?',
    '🔴 Blocker: the API needs a key that is not in this repository. Which key should the test use?',
    'Open http://localhost:5173/reports as admin@example.test and check the list. Does it look right?',
  ]) assert.deepEqual(stop(text), {}, text);
});

test('[r2 110 N12] "Preview" in an Arabic question is no PR: the question is refused once; a whole PR still stops for the owner', () => {
  refusedOnce('هل أفتح Preview تلقائياً؟');
  refusedOnce('هل أفتح preview الصفحة الآن؟');
  for (const text of ['هل أفتح PR الآن؟', 'هل أفتح الـPR الآن؟', 'هل أنشئ PRs للفرعين؟']) assert.deepEqual(stop(text), {}, text);
});

test('[r2 110 N13] "Should the list show deleted records?" is no one-way door: refused once; deleting records still stops for the owner', () => {
  refusedOnce('Should the list show deleted records?');
  refusedOnce('The page is done. Should deleted rows be greyed out?');
  for (const text of ['Shall I delete the old records?', 'Do you approve the deletion of the old records?', 'May I delete both branches?']) assert.deepEqual(stop(text), {}, text);
});
