import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-15 (owner, 1.5.0 item 20): "The stop gate stays silent until the task has a code change. Yesterday it printed
// 'code changed after the last passing build/test' before any code and at the plan stop." A branch switch at the task's
// start rewrote the files; git saw them changed. In an open Sanad task a session whose only changes are git moves stops
// silently; the first code write, a failed run, a pass claim or no Sanad task keeps the whole gate.
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-no-task-code-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work';
const work = root + '/work', state = root + '/state';
for (const d of [logs, work + '/src', state]) fs.mkdirSync(d, { recursive: true });
const git = (...a) => execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@e.x', ...a], { windowsHide: true, encoding: 'utf8' });
execFileSync('git', ['init', '-q', '-b', 'main', work], { windowsHide: true });
fs.writeFileSync(work + '/src/App.ts', 'export const a = 1;\n');
git('add', '-A'); git('commit', '-q', '-m', 'base');
git('switch', '-q', '-c', 'task');
fs.writeFileSync(work + '/src/App.ts', 'export const a = 2;\n');
git('commit', '-q', '-am', 'the task branch');
// 2026-12-16 (Codex review PR 113, family 18): both branches are on the remote; the silence holds at a remote branch tip.
git('update-ref', 'refs/remotes/origin/main', 'main'); git('update-ref', 'refs/remotes/origin/task', 'task');
// local: a commit no remote has (at a remote tip main's own sync memo lets a stop after a failed run through, as on main).
git('switch', '-q', '-c', 'local');
fs.writeFileSync(work + '/src/App.ts', 'export const a = 0;\n');
git('commit', '-q', '-am', 'a local commit');
git('switch', '-q', 'main');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const env = { ...process.env, SANAD_STATE_DIR: state, CLAUDE_CONFIG_DIR: root + '/.claude' };
for (const k of Object.keys(env)) if (k === 'SANAD_STOP_NOTES' || k.startsWith('ORCA_')) delete env[k];

let n = 0;
const at = () => new Date().toISOString();
const typed = (text) => [{ type: 'user', cwd: work, timestamp: at(), message: { role: 'user', content: text } }];
const said = (text) => [{ type: 'assistant', cwd: work, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } }];
const call = (name, input, text, is_error = false) => {
  const id = 'c' + ++n, when = at();
  return [{ type: 'assistant', cwd: work, timestamp: when, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: work, timestamp: when, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error }] } }];
};
// The branch switch at the task's start: run for real, so git sees the file rewritten after the session began.
const switchTo = (branch) => { git('switch', '-q', branch); return call('Bash', { command: `cd ${work} && git switch ${branch}` }, `Switched to branch '${branch}'`); };
const editFile = (rel) => { fs.writeFileSync(work + '/' + rel, 'export const a = ' + ++n + ';\n'); return call('Edit', { file_path: work + '/' + rel }, 'updated'); };
const failed = () => call('Bash', { command: `cd ${work} && npm test` }, '# tests 4\n# pass 3\n# fail 1\nnpm ERR! Test failed', true);

function timer(sid, sanad) {
  const dir = path.join(state, 'timers', sid);
  fs.mkdirSync(dir, { recursive: true });
  const first = sanad ? "start: the user's request" : 'start (auto): first code edit — work';
  fs.writeFileSync(path.join(dir, 'timer.tsv'), `${new Date(Date.now() - 60000).toISOString()}\tstep\t${first}\n`);
  fs.writeFileSync(path.join(state, 'sanad-timer-active-' + sid), dir);
}
// notes: SANAD_STOP_NOTES=1 shows the quiet notes too, so a stop the gate judged prints one and a silent stop prints none.
function stop(entries, last, { sanad = true, notes = false } = {}) {
  const sid = 'g' + ++n;
  timer(sid, sanad);
  const file = path.join(logs, sid + '.jsonl');
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const r = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env: notes ? { ...env, SANAD_STOP_NOTES: '1' } : env, cwd: work,
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: work, stop_hook_active: false, last_assistant_message: last }) });
  assert.equal(r.status, 0, r.stderr);
  return { stdout: r.stdout, out: JSON.parse(r.stdout || '{}') };
}
const plan = 'The plan: one PR. Shall I start?';

test('[1.5.0 20] at the plan stop of a Sanad task, a branch switch alone is no code change: the stop is silent; a code edit, a failed run, a claim or no task keep the gate', () => {
  const quiet = stop([typed('Add the reset link.'), switchTo('task'), said(plan)], plan);
  assert.equal(quiet.out.decision, undefined, quiet.stdout);
  assert.doesNotMatch(quiet.stdout, /code changed after the last passing build\/test|SG-UNVERIFIED/);
  // Silent: not even a quiet note (with the notes shown).
  assert.equal(stop([typed('Add the reset link.'), switchTo('main'), said(plan)], plan, { notes: true }).stdout, '');
  // Twice in a row: still silent (no "already blocked once" warning).
  const again = stop([typed('Add the reset link.'), switchTo('main'), said(plan), switchTo('task'), said(plan)], plan);
  assert.doesNotMatch(again.stdout, /code changed after the last passing build\/test|SG-UNVERIFIED/);
  // Controls: the first code edit, a failed run, a pass claim or no Sanad task keep the whole gate.
  const code = stop([typed('Add the reset link.'), switchTo('main'), editFile('src/App.ts'), said('Changed it.')], 'Changed it.');
  assert.equal(code.out.decision, 'block', code.stdout);
  assert.match(code.out.reason, /\(SG-UNVERIFIED\)$/);
  git('checkout', '-q', '--', '.');
  const red = stop([typed('Add the reset link.'), switchTo('local'), failed(), said(plan)], plan);
  assert.equal(red.out.decision, 'block', red.stdout);
  assert.match(red.out.reason, /SG-FAILED/);
  const claim = 'REVIEW: PASS — all notes answered';
  const claimed = stop([typed('Add the reset link.'), switchTo('main'), said(claim)], claim);
  assert.equal(claimed.out.decision, 'block', claimed.stdout);
  // Outside a Sanad task the gate still judges a git-only session (here git's judge finds no change and says so).
  const outside = stop([typed('Switch to the task branch.'), switchTo('local'), said('Switched.')], 'Switched.', { sanad: false, notes: true });
  assert.notEqual(outside.stdout, '', 'outside a Sanad task a git-only session keeps the gate');
});
