import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 2026-12-17 (Codex review PR 113, round 4; owner: "a guard never accepts what main refuses"): three places where the
// scanner or the stop gate let through what main held. (1) A poll of a background check that still runs (TaskOutput timed
// out or not ready, or its task still runs) is no result, whatever its partial output shows: it stays pending and
// tracked, so a later pass of the same command cannot clear it while the first run still runs. (2) A background launch
// after a real failure keeps that failure in mind: a run that then never started does not quiet the stop gate. (3) The
// "no task code yet" silence (1.5.0 item 20) holds only before the first passing check, and a git move whose folder the
// words cannot tell (a substitution, an escaped space in Bash) is a doubt. Every repository and session log is in this
// test's own temp folder.
const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-r4-guards-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work';
const work = root + '/work', state = root + '/state';
for (const d of [logs, work + '/src', state]) fs.mkdirSync(d, { recursive: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = state;
const scan = require(path.join(hooks, 'lib', 'transcript-scan.js'));
const evidence = path.resolve(hooks, '..', 'skills', 'gate', 'scripts', 'evidence.mjs').replace(/\\/g, '/');

const gitIn = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@e.x', ...a], { windowsHide: true, encoding: 'utf8' });
const git = (...a) => gitIn(work, ...a);
execFileSync('git', ['init', '-q', '-b', 'main', work], { windowsHide: true });
fs.writeFileSync(work + '/src/App.ts', 'export const a = 1;\n');
git('add', '-A'); git('commit', '-q', '-m', 'base');
git('switch', '-q', '-c', 'task');
fs.writeFileSync(work + '/src/App.ts', 'export const a = 2;\n');
git('commit', '-q', '-am', 'the task branch');
git('update-ref', 'refs/remotes/origin/main', 'main'); git('update-ref', 'refs/remotes/origin/task', 'task');
git('switch', '-q', 'main');
// A clone of the work repository (clean, at origin/main) with a branch `side` whose commit no remote has.
const clone = (name) => {
  const dir = root + '/' + name;
  execFileSync('git', ['clone', '-q', work, dir], { windowsHide: true });
  gitIn(dir, 'switch', '-q', '-c', 'side');
  fs.writeFileSync(dir + '/src/App.ts', 'export const a = 9;\n');
  gitIn(dir, 'commit', '-q', '-am', 'a side commit');
  gitIn(dir, 'switch', '-q', 'main');
  return dir;
};

const env = { ...process.env, SANAD_STATE_DIR: state, CLAUDE_CONFIG_DIR: root + '/.claude' };
for (const k of Object.keys(env)) if (k === 'SANAD_STOP_NOTES' || k.startsWith('ORCA_')) delete env[k];

let n = 0;
// ago: seconds before now. The git judge compares file times with a run's start; a run logged 5 s back is surely older.
const at = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const typed = (text) => [{ type: 'user', cwd: work, timestamp: at(10), message: { role: 'user', content: text } }];
const said = (text) => [{ type: 'assistant', cwd: work, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } }];
const call = (name, input, text, { is_error = false, result, ago = 0 } = {}) => {
  const id = 'c' + ++n, when = at(ago);
  return [{ type: 'assistant', cwd: work, timestamp: when, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: work, timestamp: when, ...(result ? { toolUseResult: result } : {}), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error }] } }];
};
const edit = () => call('Edit', { file_path: work + '/src/App.ts' }, 'File updated.');
const launch = (task, command) => call('Bash', { command, run_in_background: true },
  `Command running in background with ID: ${task}. Output is being written to: ${root}/${task}.output.`, { result: { backgroundTaskId: task } });
const scanOf = (entries) => {
  const file = path.join(root, 'scan-' + ++n + '.jsonl');
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  return scan.scanTranscript(file);
};

function timer(sid) {
  const dir = path.join(state, 'timers', sid);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'timer.tsv'), `${at(60)}\tstep\tstart: the user's request\n`);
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
const PASS = 'ℹ tests 3\nℹ pass 3\nℹ fail 0';

test('[r4 finding 1, transcript-scan 1119/1340] a poll of a check that still runs stays pending whatever its partial output shows; a later pass does not clear it', () => {
  const partial = '  not ok 1 - the reset link\n# fail 1';
  for (const result of [{ retrieval_status: 'timeout', task: { id: 'bt1', status: 'running' } }, { retrieval_status: 'not_ready' }, { retrieval_status: 'success', task: { id: 'bt1', status: 'running' } }]) {
    const r = scanOf([edit(), launch('bt1', 'npm test'), call('TaskOutput', { task_id: 'bt1', block: true }, partial, { result }), call('Bash', { command: 'npm test' }, PASS)]);
    assert.notEqual(r.lastPendingVerify, -1, 'the first run still runs, so the push guard still waits for it: ' + JSON.stringify(result));
  }
  // Control: a poll of a task that ended with that output is a failed check, as before.
  const ended = scanOf([edit(), launch('bt2', 'npm test'), call('TaskOutput', { task_id: 'bt2' }, partial, { result: { retrieval_status: 'success', task: { id: 'bt2', status: 'failed', exitCode: 1 } } })]);
  assert.notEqual(ended.lastFailedVerify, -1, 'a finished failed run counts');
  assert.equal(ended.lastPendingVerify, -1, 'and runs no longer');
});

test('[r4 Codex 1, transcript-scan 1341] a poll whose text says the command still runs stays pending whatever it shows', () => {
  const r = scanOf([edit(), launch('bt3', 'npm test'), call('TaskOutput', { task_id: 'bt3' }, 'Command still running\n  not ok 1 - the reset link'), call('Bash', { command: 'npm test' }, PASS)]);
  assert.notEqual(r.lastPendingVerify, -1, 'the first run still runs');
});

test('[r4 Codex 2, transcript-scan 1344] a failure a running poll showed, then TaskStop: still a failed check, as main kept it', () => {
  const stopped = call('TaskStop', { task_id: 'bt5' }, 'Successfully stopped task: bt5');
  const r = scanOf([edit(), launch('bt5', 'npm test'), call('TaskOutput', { task_id: 'bt5' }, 'not ok 1 - the reset link', { result: { retrieval_status: 'timeout', task: { id: 'bt5', status: 'running' } } }), stopped,
    call('Bash', { command: 'npm run build' }, 'Build succeeded.')]);
  assert.notEqual(r.lastFailedVerify, -1, 'the failure it showed is kept');
  // Control: a poll that showed no failure, then TaskStop, is a stopped check (as before).
  const quiet = scanOf([edit(), launch('bt6', 'npm test'), call('TaskOutput', { task_id: 'bt6' }, 'ℹ pass 2', { result: { retrieval_status: 'timeout', task: { id: 'bt6', status: 'running' } } }), call('TaskStop', { task_id: 'bt6' }, 'Successfully stopped task: bt6')]);
  assert.equal(quiet.lastFailedVerify, -1);
  assert.notEqual(quiet.lastCancelledVerify, -1, 'a stopped check');
});

test('[r4 Codex 3, transcript-scan 3532] two launches of one check: the first fails, the second never starts: the stop still counts the failure', () => {
  const command = `node "${evidence}" --spec "${root}/gate-check.json"`;
  const finish = (task, text) => call('TaskOutput', { task_id: task }, text, { result: { retrieval_status: 'success', task: { id: task, status: 'completed', exitCode: 1 } } });
  const r = scanOf([edit(), launch('bev3', command), launch('bev4', command), finish('bev3', 'Exit code 1\nEVIDENCE: the test command ended with exit 1'),
    finish('bev4', 'REMOTE SERVICES: db could not start — exit 1; the run was not started'), call('Bash', { command: 'npm run build' }, 'Build succeeded.')]);
  assert.notEqual(r.lastFailedVerifyStop, -1, 'the first run failed for real');
});

test('[r4 Codex 4, transcript-scan 3530] a run that printed a CHECK_ line is no run that never started', () => {
  const command = `node "${evidence}" --spec "${root}/gate-check.json"`;
  const r = scanOf([edit(), call('Bash', { command }, 'Exit code 1\nCHECK_FAILED spawn npm ENOENT\nREMOTE SERVICES: db failed; the run was not started', { is_error: true })]);
  assert.notEqual(r.lastFailedVerifyStop, -1, 'a failed check at the stop, as on main');
});

test('[r4 finding 2, transcript-scan 3522] a real failure, then a background run of the same check that never started: the stop gate still counts the failure', () => {
  const command = `node "${evidence}" --spec "${root}/gate-check.json"`;
  const realFail = call('Bash', { command }, 'Exit code 1\nEVIDENCE: the test command ended with exit 1', { is_error: true });
  const notStarted = (task) => call('TaskOutput', { task_id: task }, 'REMOTE SERVICES: db could not start — exit 1; the run was not started',
    { result: { retrieval_status: 'success', task: { id: task, status: 'completed', exitCode: 1 } } });
  const r = scanOf([edit(), realFail, launch('bev1', command), notStarted('bev1')]);
  assert.notEqual(r.lastFailedVerifyStop, -1, 'the earlier real failure is still a failed check at the stop, as on main');
  assert.notEqual(r.lastFailedVerify, -1, 'and for the push');
  // Control (1.5.0 item 37 kept): with no real failure before it, a run that never started quiets the stop gate.
  const quiet = scanOf([edit(), launch('bev2', command), notStarted('bev2')]);
  assert.equal(quiet.lastFailedVerifyStop, -1, 'a run that never started is no failed check at the stop');
  assert.notEqual(quiet.lastFailedVerify, -1, 'the push still counts it');
});

test('[r4 finding 3, stop-gate 617] after a passing check, a git move main never took as a sync gets the whole gate; a plain sync to a remote tip stays silent', () => {
  git('switch', '-q', 'main');
  const passed = call('Bash', { command: `cd ${work} && npm test` }, PASS, { ago: 5 });
  gitIn(work, 'switch', '-q', 'task');
  const r = stop([typed('Add the reset link.'), passed, call('Bash', { command: `cd ${work} && git -c core.quotepath=off switch -q task` }, ''), said(plan)], plan);
  assert.equal(r.out.decision, 'block', 'main refused `git -c` as a sync: ' + r.stdout);
  git('switch', '-q', 'main');
  const passed2 = call('Bash', { command: `cd ${work} && npm test` }, PASS, { ago: 5 });
  git('switch', '-q', 'task');
  const plain = stop([typed('Add the reset link.'), passed2, call('Bash', { command: `cd ${work} && git switch -q task` }, ''), said(plan)], plan);
  assert.equal(plain.out.decision, undefined, 'main\'s remote-tip memo still takes a plain switch: ' + plain.stdout);
  git('switch', '-q', 'main');
});

test('[r4 finding 3b, stop-gate 607] after a FAILED check, a git move main never took as a sync gets the whole gate', () => {
  git('switch', '-q', 'main');
  const failed = call('Bash', { command: `cd ${work} && npm test` }, 'ℹ tests 3\nℹ pass 2\nℹ fail 1', { is_error: true, ago: 5 });
  git('switch', '-q', 'task');
  const r = stop([typed('Add the reset link.'), failed, call('Bash', { command: `cd ${work} && git -c core.quotepath=off switch -q task` }, ''), said(plan)], plan);
  assert.equal(r.out.decision, 'block', 'any check run ends the silence, as main judged it: ' + r.stdout);
  git('switch', '-q', 'main');
});

test('[r4 finding 4, transcript-scan 514] a git move inside a substitution is a doubt: the whole gate', () => {
  const other = clone('subst');
  git('switch', '-q', 'main');
  gitIn(other, 'switch', '-q', 'side');
  const command = `git status $(git -C ${other} switch -q side)`;
  const r = stop([typed('Add the reset link.'), call('Bash', { command }, 'On branch main'), said(plan)], plan);
  assert.equal(r.out.decision, 'block', command + ': ' + r.stdout);
});

test('[r4 Codex 6, transcript-scan 507] a git move inside a Bash process substitution or a PowerShell (…) argument is a doubt', () => {
  const other = clone('nested');
  git('switch', '-q', 'main');
  gitIn(other, 'switch', '-q', 'side');
  const bash = stop([typed('Add the reset link.'), call('Bash', { command: `git status --porcelain > >(git -C ${other} switch -q side)` }, ''), said(plan)], plan);
  assert.equal(bash.out.decision, 'block', bash.stdout);
  const ps = stop([typed('Add the reset link.'), call('PowerShell', { command: `git status (git -C ${other} switch -q side)` }, ''), said(plan)], plan);
  assert.equal(ps.out.decision, 'block', ps.stdout);
});

test('[r4 Codex 7, transcript-scan 2769] a doubtful git move still names its -C folder for the unseen-edit check after a pass', () => {
  const old = (dir) => { const t = new Date(Date.now() - 3600000); for (const f of gitIn(dir, 'ls-files').split('\n').filter(Boolean)) fs.utimesSync(dir + '/' + f, t, t); };
  const a = clone('a7'), b = clone('b7');
  old(a); old(b);
  const there = (dir, name, input, text, ago) => { const id = 'c' + ++n, when = at(ago);
    return [{ type: 'assistant', cwd: dir, timestamp: when, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
      { type: 'user', cwd: dir, timestamp: when, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: false }] } }]; };
  const entries = [typed('Add the reset link.'), there(a, 'Bash', { command: `git status $(git -C ${b} switch -q main)` }, '', 40),
    there(a, 'Edit', { file_path: a + '/src/App.ts' }, 'File updated.', 30), there(a, 'Bash', { command: `cd ${a} && npm test` }, PASS, 20),
    there(a, 'Bash', { command: 'node tools/regen.js' }, 'done', 10)];
  fs.writeFileSync(b + '/src/App.ts', 'export const a = 42;\n');   // the script changed tracked code in B, unseen
  entries.push(said('Done.'));
  const r = stop(entries, 'Done.');
  assert.equal(r.out.decision, 'block', r.stdout);
  assert.match(r.out.reason, /b7/, 'it names the file in B');
});

test('[r4 finding 5, transcript-scan 511] an escaped space in a Bash -C folder is a doubt; a PowerShell folder with backslashes still reads', () => {
  clone('A');                                    // clean, at a remote tip: what the split word would point at
  const spaced = clone('A Repo');
  gitIn(spaced, 'cherry-pick', 'side');          // a commit no remote has, the folder clean
  git('switch', '-q', 'main');
  const command = `git -C ${root}/A\\ Repo cherry-pick side`;
  const r = stop([typed('Add the reset link.'), call('Bash', { command }, 'done'), said(plan)], plan);
  assert.equal(r.out.decision, 'block', command + ': ' + r.stdout);
  if (process.platform === 'win32') {
    // Control (item 20 kept): in PowerShell a backslash is a path separator; a switch to a remote tip there stays silent.
    const ps = stop([typed('Add the reset link.'), call('PowerShell', { command: `git -C ${work.replace(/\//g, '\\')} switch -q main` }, ''), said(plan)], plan);
    assert.equal(ps.out.decision, undefined, ps.stdout);
  }
});
