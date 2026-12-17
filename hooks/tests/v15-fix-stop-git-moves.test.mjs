import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-16 (Codex review PR 113, family 18, round 2; owner: "simplify how, never reduce what"): the stop gate's "no task
// code yet" silence (1.5.0 item 20) is judged by the result, not by the git command's words: before the first code
// change, the hook's folder and every folder a git move changed are clean of code and at a remote branch tip. A move to
// code no remote has (a local commit, a merge, a cherry-pick), or uncommitted code, gets the whole gate as on main. Every
// repository and session log is in this test's own temp folder.
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-v15-fix-gitmoves-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work';
const work = root + '/work', state = root + '/state';
for (const d of [logs, work + '/src', state]) fs.mkdirSync(d, { recursive: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const git = (...a) => execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@e.x', ...a], { windowsHide: true, encoding: 'utf8' });
execFileSync('git', ['init', '-q', '-b', 'main', work], { windowsHide: true });
fs.writeFileSync(work + '/src/App.ts', 'export const a = 1;\n');
git('add', '-A'); git('commit', '-q', '-m', 'base');
git('switch', '-q', '-c', 'task');
fs.writeFileSync(work + '/src/App.ts', 'export const a = 2;\n');
git('commit', '-q', '-am', 'the task branch');
// main and task are on the remote; local has a commit no remote has.
git('update-ref', 'refs/remotes/origin/main', 'main'); git('update-ref', 'refs/remotes/origin/task', 'task');
git('switch', '-q', '-c', 'local', 'main');
fs.writeFileSync(work + '/src/App.ts', 'export const a = 3;\n');
git('commit', '-q', '-am', 'a local commit');
git('switch', '-q', 'main');

const env = { ...process.env, SANAD_STATE_DIR: state, CLAUDE_CONFIG_DIR: root + '/.claude' };
for (const k of Object.keys(env)) if (k === 'SANAD_STOP_NOTES' || k.startsWith('ORCA_')) delete env[k];

let n = 0;
const at = () => new Date().toISOString();
// The request was typed 5 s before the moves: the git judge reads file times from the session's start, and a file git
// wrote within the kernel's coarse clock step of a start taken the same millisecond could read as older (a flaky silence).
const typed = (text) => [{ type: 'user', cwd: work, timestamp: new Date(Date.now() - 5000).toISOString(), message: { role: 'user', content: text } }];
const said = (text) => [{ type: 'assistant', cwd: work, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } }];
const call = (name, input, text, is_error = false) => {
  const id = 'c' + ++n, when = at();
  return [{ type: 'assistant', cwd: work, timestamp: when, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: work, timestamp: when, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error }] } }];
};
// A git move run for real, logged in the words given (the result decides, not the words).
const switchTo = (branch, command = `git switch ${branch}`) => { git('switch', '-q', branch); return call('Bash', { command }, `Switched to branch '${branch}'`); };
const move = (command) => call('Bash', { command: `cd ${work} && ${command}` }, 'done');

function timer(sid) {
  const dir = path.join(state, 'timers', sid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'timer.tsv'), `${new Date(Date.now() - 60000).toISOString()}\tstep\tstart: the user's request\n`);
  fs.writeFileSync(path.join(state, 'sanad-timer-active-' + sid), dir);
}
// notes: SANAD_STOP_NOTES=1 shows the quiet notes too, so a stop the gate judged prints something and a silent stop nothing.
function stop(entries, last, notes = false) {
  const sid = 'g' + ++n;
  timer(sid);
  const file = path.join(logs, sid + '.jsonl');
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const r = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env: notes ? { ...env, SANAD_STOP_NOTES: '1' } : env, cwd: work,
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: work, stop_hook_active: false, last_assistant_message: last }) });
  assert.equal(r.status, 0, r.stderr);
  return { stdout: r.stdout, out: JSON.parse(r.stdout || '{}') };
}
const plan = 'The plan: one PR. Shall I start?';

test('[A8, round 2] a git move that leaves the folder clean at a remote branch tip stays silent, whatever its words; one to a local commit does not', () => {
  for (const command of ['git switch task', `cd ${work} && git switch task`, `git -C ${work} checkout task`, 'git -c core.quotepath=off switch -q task', `cd ${root} && cd work && git checkout task`]) {
    git('switch', '-q', 'main');
    const r = stop([typed('Add the reset link.'), switchTo('task', command), call('Bash', { command: 'git status' }, 'On branch task'), said(plan)], plan, true);
    assert.equal(r.stdout, '', command);
  }
  git('switch', '-q', 'main');
  const local = stop([typed('Add the reset link.'), switchTo('local'), said(plan)], plan, true);
  assert.notEqual(local.stdout, '', 'a branch with a commit no remote has is judged by the whole gate');
  git('switch', '-q', 'main');
});

test('[A8] a move in another folder that is not clean at a remote tip gets the whole gate (stop-gate.js 614)', () => {
  const other = root + '/other';
  execFileSync('git', ['init', '-q', '-b', 'main', other], { windowsHide: true });
  fs.mkdirSync(other + '/src', { recursive: true });
  fs.writeFileSync(other + '/src/B.ts', 'export const b = 1;\n');   // dirty code in the other repository
  const there = (command) => { const id = 'c' + ++n, when = at();
    return [{ type: 'assistant', cwd: other, timestamp: when, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } },
      { type: 'user', cwd: other, timestamp: when, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done', is_error: false }] } }]; };
  const r = stop([typed('Add the reset link.'), there('git switch task'), switchTo('task'), said(plan)], plan, true);
  assert.notEqual(r.stdout, '', 'the first switch ran in a dirty repository that is not the hook\'s folder');
  git('switch', '-q', 'main');
});

test('[A8] a merge, reset or cherry-pick that brought in code no remote has, and left the folder clean, gets the whole gate', () => {
  const base = git('rev-parse', 'main').trim();
  const real = (args, command) => { git(...args); return move(command); };
  const cases = [
    ['git merge --ff-only local', () => real(['merge', '-q', '--ff-only', 'local'], 'git merge --ff-only local')],
    ['git reset --hard local', () => real(['reset', '-q', '--hard', 'local'], 'git reset --hard local')],
    ['git cherry-pick local', () => real(['cherry-pick', 'local'], 'git cherry-pick local')],
  ];
  for (const [name, run] of cases) {
    git('switch', '-q', 'main'); git('reset', '-q', '--hard', base);
    const entries = [typed('Add the reset link.'), run(), said(plan)];
    assert.equal(git('status', '--porcelain').trim(), '', name + ': the folder is clean');
    const r = stop(entries, plan);
    assert.equal(r.out.decision, 'block', name + ': ' + r.stdout);
  }
  // The same merge to a remote branch tip (a pull, in effect) brings in only upstream code: silent.
  git('switch', '-q', 'main'); git('reset', '-q', '--hard', base);
  const synced = stop([typed('Add the reset link.'), real(['merge', '-q', '--ff-only', 'task'], 'git merge --ff-only task'), said(plan)], plan, true);
  assert.equal(synced.stdout, '', 'a merge to a remote tip');
  git('switch', '-q', 'main'); git('reset', '-q', '--hard', base);
});

test('[A8] a plain branch switch with uncommitted code in the folder at the stop gets the whole gate', () => {
  git('switch', '-q', 'main');
  fs.writeFileSync(work + '/src/New.ts', 'export const b = 1;\n');
  try {
    const r = stop([typed('Add the reset link.'), switchTo('task'), said(plan)], plan);
    assert.equal(r.out.decision, 'block', r.stdout);
  } finally { fs.rmSync(work + '/src/New.ts', { force: true }); }
  // A prose file left there is no code: still silent.
  fs.writeFileSync(work + '/NOTES.md', 'notes\n');
  try {
    const r = stop([typed('Add the reset link.'), switchTo('main'), said(plan)], plan);
    assert.equal(r.out.decision, undefined, r.stdout);
  } finally { fs.rmSync(work + '/NOTES.md', { force: true }); }
});

// Codex check f1c (family 18), on the round-2 word rule: a git move whose words the scanner does not read as one (an
// option before the subcommand, a backslash in the program name, a failed command) left the folder at local code and the
// stop silent. Judged by the result now: the hook's folder is not at a remote tip, so the whole gate runs.
test('[f1c transcript-scan 2968/391] a merge in words the scanner does not read, in the hook\'s folder, gets the whole gate', () => {
  const base = git('rev-parse', 'main').trim();
  for (const [command, is_error] of [['git --no-pager merge --ff-only local', false], ['git merge --ff-only local && false', true], ['g\\it merge --ff-only local', false]]) {
    git('switch', '-q', 'main'); git('reset', '-q', '--hard', base);
    const entries = [typed('Add the reset link.'), switchTo('main')];
    git('merge', '-q', '--ff-only', 'local');
    entries.push(call('Bash', { command }, 'Fast-forward', is_error), said(plan));
    const r = stop(entries, plan);
    assert.equal(r.out.decision, 'block', command + ': ' + r.stdout);
  }
  git('switch', '-q', 'main'); git('reset', '-q', '--hard', base);
});

// A clone of the work repository: clean, its main at origin/main.
const clone = (name) => { const dir = root + '/' + name; execFileSync('git', ['clone', '-q', work, dir], { windowsHide: true }); return dir; };

test('[f1c, other folders] a git move the scanner did read, in another folder, that left local code there gets the whole gate', () => {
  const other = clone('other-pick');
  const inOther = (...a) => execFileSync('git', ['-C', other, '-c', 'user.name=t', '-c', 'user.email=t@e.x', ...a], { windowsHide: true, encoding: 'utf8' });
  inOther('switch', '-q', '-c', 'side');
  fs.writeFileSync(other + '/src/App.ts', 'export const a = 9;\n');
  inOther('commit', '-q', '-am', 'a side commit');
  inOther('switch', '-q', 'main');
  inOther('cherry-pick', 'side');
  assert.equal(inOther('status', '--porcelain').trim(), '', 'the other folder is clean');
  // Its folder named by -C (two of them join, as git does), or not knowable from the words (a wrapper shell): a doubt.
  for (const command of [`git -C ${other} cherry-pick side`, `git -C ${root} -C other-pick cherry-pick side`, `bash -c "cd ${other} && git cherry-pick side"`]) {
    git('switch', '-q', 'main');
    const r = stop([typed('Add the reset link.'), switchTo('task'), call('Bash', { command }, 'done'), said(plan)], plan);
    assert.equal(r.out.decision, 'block', command + ': ' + r.stdout);
  }
  git('switch', '-q', 'main');
});

test('[f1c stop-gate 613] a move logged with a relative working folder is a doubt: never read against the hook\'s folder', () => {
  const dirty = clone('dirty-rel');
  fs.writeFileSync(dirty + '/src/Dirty.ts', 'export const d = 1;\n');
  git('switch', '-q', 'main');
  const id = 'c' + ++n, when = at();
  const entries = [typed('Add the reset link.'),
    [{ type: 'assistant', cwd: dirty, timestamp: when, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'git switch task', workdir: '.' } }] } },
      { type: 'user', cwd: dirty, timestamp: when, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done', is_error: false }] } }],
    said(plan)];
  const r = stop(entries, plan);
  assert.equal(r.out.decision, 'block', r.stdout);
});

test('[f1c stop-gate 613, Windows] a folder without its drive letter is a doubt', { skip: process.platform !== 'win32' && 'a folder without a drive letter exists on Windows only' }, () => {
  const clean = clone('clean-nodrive');
  git('switch', '-q', 'main');
  const noDrive = clean.replace(/^[A-Za-z]:/, '');
  const r = stop([typed('Add the reset link.'), call('PowerShell', { command: `cd ${noDrive}; git switch main` }, 'done'), said(plan)], plan);
  assert.equal(r.out.decision, 'block', r.stdout);
});
