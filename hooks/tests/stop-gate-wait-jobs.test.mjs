import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-09 (owner, sanad-last-5 item 1): "The builder never ends its turn while it waits for a background job of its own
// task." A session wrote "Waiting for the walks before reinstalling" and "The background check is running; I'll report its
// result", ended its turn, and stayed stopped until the owner typed. Inside a Sanad task, such a stop is refused with one
// line that names the job and the command that waits for it in the foreground (SG-WAIT). A stop that asks the user a real
// question is still allowed, and a session that is no Sanad task (an Orca bot chat, a Slack reply) is never refused.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.homedir(), 'sanad-waitjobs-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work';         // a real session's place: the timer and this rule act only there
const tasks = root + '/tasks', state = root + '/state';
for (const d of [logs, tasks, state]) fs.mkdirSync(d, { recursive: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, SANAD_STATE_DIR: state };
delete env.SANAD_STOP_NOTES;

let n = 0;
const at = () => new Date().toISOString();
const call = (name, input, text, extra = {}) => {
  const id = 'c' + ++n;
  return [{ type: 'assistant', cwd: root, timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: root, timestamp: at(), toolUseResult: extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }];
};
// A shell command launched in the background, as the host records it.
const launch = (task, command, description) => call('Bash', { command, description, run_in_background: true },
  `Command running in background with ID: ${task}. Output is being written to: ${tasks}/${task}.output. You will be notified when it completes — do not poll that file or sleep while waiting.`,
  { backgroundTaskId: task });
const notice = (task, summary) => [{ type: 'user', cwd: root, timestamp: at(), message: { role: 'user', content:
  `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>t</tool-use-id>\n<output-file>${tasks}/${task}.output</output-file>\n<status>completed</status>\n<summary>Background command "${summary}" completed (exit code 0)</summary>\n</task-notification>` } }];
const bash = (command, text) => call('Bash', { command }, text);
const say = (text) => [{ type: 'assistant', cwd: root, timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } }];

// A Sanad task is open in a session when the timer Sanad's Step 0 started is active (lib/timer-idle.cjs taskOpen). A timer
// the hooks started by themselves at a code edit ('auto') is no Sanad task.
function sanadTask(sid, start = "start: the user's request — sanad") {
  const dir = state + '/timers/' + sid;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/timer.tsv', `${at()}\tstep\t${start}\n`);
  fs.writeFileSync(state + '/sanad-timer-active-' + sid, dir);
}
function stop(entries, last, { task = true, sid = 's' + ++n, active = false, start } = {}) {
  if (task) sanadTask(sid, start);
  const file = logs + '/' + sid + '.jsonl';
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const out = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env, cwd: root, input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: root, stop_hook_active: active, last_assistant_message: last }) });
  return JSON.parse(out.stdout || '{}');
}
const WALKS = `cd ${root} && node --test skills/gate/tests/real-walk.test.mjs > ${root}/walk5.txt 2>&1; echo "exit $?"`;

test('the 2026-12-09 stop "Waiting for the walks before reinstalling" is refused: it names the job and the foreground wait', () => {
  const o = stop([launch('bwalk1', WALKS, 'Run both walk files on the final code')], 'I also checked the rest. Waiting for the walks before reinstalling.');
  assert.equal(o.decision, 'block', JSON.stringify(o));
  assert.ok(o.reason.includes('"Run both walk files on the final code" (bwalk1)'), o.reason);
  assert.ok(o.reason.includes('wait-job.mjs "' + tasks + '/bwalk1.output"'), o.reason);
  assert.match(o.reason, /\(SG-WAIT\)$/);
  assert.equal(o.reason.split('\n').length, 2, 'the note for the builder, then one line');
});

// 2026-12-17 (owner, a general rule of Sanad): never wait in the foreground while another part of the task is ready.
test('[owner rule] a refused stop on a running job sends the session to the next ready part first, and to the wait only when none is ready', () => {
  const o = stop([launch('bwalk9', WALKS, 'Run the walks')], 'Waiting for the walks.');
  assert.equal(o.decision, 'block', JSON.stringify(o));
  assert.match(o.reason, /do not end the turn to wait for it: if another part of the task is ready to move, start it now and leave this job in the background; only when none is ready, run `node [^`]+bwalk9\.output"` in the foreground/);
});

// Codex, 2026-12-18: the push guard and SG-PENDING sent a lost or stopped check to a foreground rerun with no exception.
test('[owner rule] no guard message sends a check to the foreground without the background for when another part is ready', () => {
  let found = 0;
  for (const file of ['policy-guard.js', 'stop-gate.js']) {
    for (const line of fs.readFileSync(path.join(hooks, file), 'utf8').split(/\r?\n/)) {
      if (/^\s*\/\//.test(line)) continue;
      for (const m of line.matchAll(/in the foreground/g)) {
        found++;
        assert.match(line.slice(Math.max(0, m.index - 260), m.index + 120), /another part of the task is ready/, file + ': ' + line.trim().slice(0, 200));
      }
    }
  }
  assert.ok(found >= 4, 'the messages are found: ' + found);
});

test('a job that ended is refused until its result is read', () => {
  const ran = [launch('bwalk2', WALKS, 'Run the walks'), notice('bwalk2', 'Run the walks')];
  const o = stop(ran, 'The walks ended.');
  assert.equal(o.decision, 'block', JSON.stringify(o));
  assert.ok(o.reason.includes('"Run the walks" (bwalk2)') && o.reason.includes('bwalk2.output'), o.reason);
  assert.deepEqual(stop([...ran, bash(`grep -E "^ℹ (pass|fail)" ${root}/walk5.txt`, 'ℹ pass 11\nℹ fail 0')], 'Walks: 11 of 11 passed.'), {});
  assert.deepEqual(stop([...ran, bash(`cat "${tasks}/bwalk2.output"`, 'exit 0\n\n[exited with code 0]')], 'Walks done.'), {});
});

test('reading the log a job wrote through a variable of its own command reads its result', () => {
  const ran = [launch('bbuild2', `H=${root}/notes; node build.mjs release-d > $H/build-d.log 2>&1; echo "exit $?"`, 'Build the release'), notice('bbuild2', 'Build the release')];
  assert.equal(stop(ran, 'Built.').decision, 'block');
  assert.deepEqual(stop([...ran, bash(`grep -E "^(BUILT|FAIL)" ${root}/notes/build-d.log`, 'BUILT release-d')], 'Built.'), {});
});

test('the 2026-12-09 review run: a report written with -o and read through the same variable is read', () => {
  const ran = [launch('bcodex1', `H=${root}/notes; codex exec -s read-only -o $H/review-codex.md "Read the brief"`, 'Run the other engine'), notice('bcodex1', 'Run the other engine')];
  assert.equal(stop(ran, 'The other engine is done.').decision, 'block');
  assert.deepEqual(stop([...ran, bash(`H=${root}/notes; cat $H/review-codex.md`, 'RECOMMEND: PASS')], 'The other engine found nothing.'), {});
});

test('review note 2: a job that ended while the user was asked stays unread after the reply, until the printed wait reads it', () => {
  const typed = [{ type: 'user', cwd: root, timestamp: at(), message: { role: 'user', content: 'one PR' } }];
  const ended = [launch('bold1', WALKS, 'Run the walks'), notice('bold1', 'Run the walks'), typed];
  const o = stop(ended, 'One PR, then. Building it.');
  assert.equal(o.decision, 'block', JSON.stringify(o));
  const wait = (/run `([^`]+)`/.exec(o.reason) || [])[1];
  assert.ok(wait && wait.includes('bold1.output'), o.reason);
  assert.deepEqual(stop([...ended, bash(wait, `JOB ENDED: bold1 exit 0 — full output: ${tasks}/bold1.output\nexit 0\n\n[exited with code 0]`)], 'Building it.'), {});
});

test('review note 4: a timer the hooks started by themselves (an Orca bot wrote a file in a work tree) is no Sanad task', () => {
  assert.deepEqual(stop([launch('bbot2', 'node build-preview.mjs > preview.log 2>&1', 'Build the preview')], 'Posted the reply.', { start: 'start (auto): first code edit — bot' }), {});
});

test('review notes 7 and 8: a TaskOutput result that says the task ended reads it; a wait that could not open the file reads nothing', () => {
  const ran = launch('bto1', WALKS, 'Run the walks');
  assert.deepEqual(stop([ran, call('TaskOutput', { task_id: 'bto1' }, 'ℹ pass 11\nℹ fail 0', { task: { id: 'bto1', status: 'completed' } })], 'Walks passed.'), {});
  const ended = [launch('bto2', WALKS, 'Run the walks'), notice('bto2', 'Run the walks')];
  const unknown = bash(`node C:/x/wait-job.mjs "${tasks}/bto2.output"`, `JOB UNKNOWN: ${tasks}/bto2.output does not exist; name the job's output file`);
  assert.equal(stop([...ended, unknown], 'Done.').decision, 'block');
});

test('review note 11: a job still open is not dropped behind many later jobs', () => {
  const many = [launch('bfirst', WALKS, 'Run the walks')];
  for (let i = 0; i < 25; i++) many.push(launch('bmany' + i, 'node x.mjs > x' + i + '.txt', 'Job ' + i), notice('bmany' + i, 'Job ' + i), bash(`cat "${tasks}/bmany${i}.output"`, 'ok\n[exited with code 0]'));
  const o = stop(many, 'All done.');
  assert.equal(o.decision, 'block', JSON.stringify(o));
  assert.match(o.reason, /\(bfirst\)/);
});

test('a foreground wait that shows the end closes a running job; one that ran out does not', () => {
  const ran = launch('bwalk3', WALKS, 'Run the walks');
  const wait = `node C:/Users/x/.claude/skills/gate/scripts/wait-job.mjs "${tasks}/bwalk3.output"`;
  assert.equal(stop([ran, bash(wait, 'JOB STILL RUNS: bwalk3 after 540 s — run this command again')], 'Still running.').decision, 'block');
  assert.deepEqual(stop([ran, bash(wait, `JOB ENDED: bwalk3 exit 0 — full output: ${tasks}/bwalk3.output\nexit 0\n\n[exited with code 0]`)], 'Walks passed.'), {});
});

test('a stop that asks the user a real question is still allowed while a job runs', () => {
  assert.deepEqual(stop([launch('bwalk4', WALKS, 'Run the walks')], 'The plan is below.\n\nShall I build it as two PRs or one?'), {});
});

test('a session that is no Sanad task (an Orca bot chat, a Slack reply) is never refused for its background job', () => {
  assert.deepEqual(stop([launch('bbot1', 'npm run build > build.log 2>&1', 'Build the bot page')], 'The build is running; I will post the link when it is done.', { task: false }), {});
});

test('a dev server, a port link or a log follower run in the background is no job to wait for', () => {
  for (const command of ['cd web && npm run dev -- --port 5174', 'dotnet watch --project Api', 'ssh -N -L 3001:localhost:3000 pc2', 'docker compose up api', 'tail -f app.log']) {
    assert.deepEqual(stop([launch('bsrv' + ++n, command, 'Start it')], 'Open http://localhost:5174 and check the list.'), {}, command);
  }
  assert.equal(stop([launch('bbuild1', 'cd web && npx vite build > build.log 2>&1', 'Build the page')], 'Building.').decision, 'block', 'a build ends: it is a job');
});

test('a job stopped with TaskStop, or one that never got a task id, holds nothing', () => {
  const ran = launch('bwalk5', WALKS, 'Run the walks');
  assert.deepEqual(stop([ran, call('TaskStop', { task_id: 'bwalk5' }, 'Successfully stopped task: bwalk5')], 'Stopped the walks.'), {});
  assert.deepEqual(stop([call('Bash', { command: WALKS, run_in_background: true }, 'Error: could not start', {})], 'It did not start.'), {});
});

test('the sixth refused stop in a row passes, so a job the scanner cannot see close never locks the session', () => {
  const sid = 'srun' + ++n, ran = [launch('bwalk6', WALKS, 'Run the walks')];
  for (let i = 1; i <= 5; i++) assert.equal(stop(ran, 'Waiting.', { sid, active: i > 1 }).decision, 'block', 'stop ' + i);
  assert.deepEqual(stop(ran, 'Waiting.', { sid, active: true }), {});
});
