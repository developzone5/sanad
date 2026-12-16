import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// 2026-12-16 (Codex review PR 113, family 18, A8): the stop gate's "no task code yet" silence (1.5.0 item 20) holds only
// when every git move of the session is a plain branch switch (`git switch <branch>` / `git checkout <branch>`) and the
// folder is clean of code at the stop. A stash pop or apply, a merge, a reset, a restore, a cherry-pick, an am, a rebase or
// a revert, or uncommitted code, gets the whole gate as on main. Every repository and session log is in this test's own
// temp folder.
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
git('switch', '-q', 'main');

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
const switchTo = (branch) => { git('switch', '-q', branch); return call('Bash', { command: `cd ${work} && git switch ${branch}` }, `Switched to branch '${branch}'`); };
// A git move as the session ran it (the folder is set up by the test itself; the command text is what the scan reads).
const move = (command) => call('Bash', { command: `cd ${work} && ${command}` }, 'done');

function timer(sid) {
  const dir = path.join(state, 'timers', sid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'timer.tsv'), `${new Date(Date.now() - 60000).toISOString()}\tstep\tstart: the user's request\n`);
  fs.writeFileSync(path.join(state, 'sanad-timer-active-' + sid), dir);
}
function stop(entries, last) {
  const sid = 'g' + ++n;
  timer(sid);
  const file = path.join(logs, sid + '.jsonl');
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const r = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env, cwd: work,
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: work, stop_hook_active: false, last_assistant_message: last }) });
  assert.equal(r.status, 0, r.stderr);
  return { stdout: r.stdout, out: JSON.parse(r.stdout || '{}') };
}
const plan = 'The plan: one PR. Shall I start?';

test('[A8] a plain branch switch with a clean folder stays silent; checkout of a branch too', () => {
  const quiet = stop([typed('Add the reset link.'), switchTo('task'), said(plan)], plan);
  assert.equal(quiet.out.decision, undefined, quiet.stdout);
  git('checkout', '-q', 'main');
  const checkout = stop([typed('Add the reset link.'), call('Bash', { command: `cd ${work} && git checkout main` }, "Switched to branch 'main'"), said(plan)], plan);
  assert.equal(checkout.out.decision, undefined, checkout.stdout);
});

test('[A8] the session record names every git move that is not a plain branch switch', () => {
  const scan = createRequire(import.meta.url)(path.join(hooks, 'lib', 'transcript-scan.js'));
  const scanOf = (entries) => { const file = path.join(logs, 'scan-' + ++n + '.jsonl'); fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join('')); return scan.scanTranscript(file); };
  for (const command of ['git switch task', 'git checkout main', 'git switch -q task']) {
    assert.equal(scanOf([typed('x'), move(command)]).lastOtherGitMove, -1, command);
  }
  for (const command of ['git stash pop', 'git stash apply', 'git merge task', 'git reset --hard HEAD', 'git restore src/App.ts', 'git cherry-pick task',
    'git am x.patch', 'git rebase main', 'git revert --no-edit HEAD', 'git pull', 'git checkout -- src/App.ts', 'git checkout .', 'git switch -c other main',
    'git checkout task -- src/App.ts', 'git -C ' + work + ' switch task']) {
    assert.notEqual(scanOf([typed('x'), move(command)]).lastOtherGitMove, -1, command);
    assert.notEqual(scanOf([typed('x'), move('git switch task'), move(command), move('git switch main')]).lastOtherGitMove, -1, command + ' between two switches');
  }
});

test('[A8] a merge, reset, cherry-pick or revert that rewrote code and left the folder clean gets the whole gate', () => {
  const base = git('rev-parse', 'main').trim();
  const real = (args, command) => { git(...args); return move(command); };
  const cases = [
    ['git merge --ff-only task', () => real(['merge', '-q', '--ff-only', 'task'], 'git merge --ff-only task')],
    ['git reset --hard task', () => real(['reset', '-q', '--hard', 'task'], 'git reset --hard task')],
    ['git cherry-pick task', () => real(['cherry-pick', 'task'], 'git cherry-pick task')],
  ];
  for (const [name, run] of cases) {
    git('switch', '-q', 'main'); git('reset', '-q', '--hard', base);
    const entries = [typed('Add the reset link.'), run(), said(plan)];
    assert.equal(git('status', '--porcelain').trim(), '', name + ': the folder is clean');
    const r = stop(entries, plan);
    assert.equal(r.out.decision, 'block', name + ': ' + r.stdout);
  }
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
