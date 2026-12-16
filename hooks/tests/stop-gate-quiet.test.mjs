import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-02 (owner, test 7 problems 1 and 10): a quiet screen. The plan question was sent twice because the stop gate
// held it, the gate's "verified" notes went to the user, and the next step named the folder the session started in.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.homedir(), 'sanad-quiet-'))).replace(/\\/g, '/');
const session = root + '/session', task = root + '/task';
for (const d of [session, task + '/src', root + '/state']) fs.mkdirSync(d, { recursive: true });
for (const d of [session, task]) {
  execFileSync('git', ['init', '-q', d], { windowsHide: true });
  execFileSync('git', ['-C', d, '-c', 'user.name=t', '-c', 'user.email=t@e.x', 'commit', '-q', '--allow-empty', '-m', 'x'], { windowsHide: true });
}
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, SANAD_STATE_DIR: root + '/state' };
delete env.SANAD_STOP_NOTES;

let n = 0;
const call = (name, input, text, is_error = false) => {
  const id = 'c' + ++n, at = new Date().toISOString();
  return [{ type: 'assistant', cwd: session, timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: session, timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error }] } }];
};
const edit = () => { fs.writeFileSync(task + '/src/App.ts', String(++n)); return call('Edit', { file_path: task + '/src/App.ts' }, 'updated'); };
const build = () => call('Bash', { command: `cd ${task} && dotnet test` }, 'Passed!  - Failed:     0, Passed:     4, Skipped:     0, Total:     4');
function stop(entries, last, active = false) {
  const file = root + '/log' + ++n + '.jsonl';
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const out = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env, cwd: session, input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's' + n, transcript_path: file, cwd: session, stop_hook_active: active, last_assistant_message: last }) });
  return JSON.parse(out.stdout || '{}');
}

test('a stop after a passing check says nothing on the user\'s screen', () => {
  assert.deepEqual(stop([edit(), build()], 'Done: the list shows the role in Arabic.'), {});
});

test('a held stop names the task\'s work tree and tells the builder not to send the message again', () => {
  const o = stop([edit()], 'The plan waits for your go.');
  assert.equal(o.decision, 'block');
  assert.match(o.reason, /last edit: App\.ts, in /);
  assert.ok(o.reason.includes(task), o.reason);
  assert.match(o.reason, /for you, not for the user[^.]*do not send it again/);
  assert.match(o.reason, /\(SG-UNVERIFIED\)$/);
});

test('a stop that passes unverified still warns the user', () => {
  assert.match(String(stop([edit()], 'Stopped here.', true).systemMessage), /^⛔ Gate NOT verified/);
});

test('the next step after a line sent alone names the task\'s work tree, not the session folder', () => {
  const o = stop([edit(), build()], 'GATE: PASS — all done\nREVIEW: PASS — no open note');
  assert.equal(o.decision, 'block', JSON.stringify(o));
  assert.ok(o.reason.includes(`--repo "${task}"`), o.reason);
  assert.match(o.reason, /for you, not for the user[^.]*do not send it again/, 'review: this held stop says it too');
  assert.ok(!o.reason.includes(session), o.reason);
});
