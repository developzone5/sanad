import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

// 2026-12-10 (owner, sanad-last-6 item 2): "Sanad's stop hook stays quiet in a bot session." Its messages ("Code files
// were edited this session but no build/test has run...") reached Orca bot chats and Slack review sessions, and the
// background-job stop rule (SG-WAIT) could keep such a session from replying. In a session a bot started, the stop hook
// refuses no stop and prints nothing. The session is known by what its launcher put in its environment (lib/bot-session.cjs):
// ORCA_BOT_TOOLS_TOKEN for a bot run, or ORCA_AGENT_SESSION_ID whose dispatch Orca's records give to a bot. Every other
// session keeps today's stop hook in full.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.homedir(), 'sanad-botquiet-'))).replace(/\\/g, '/');
const logs = root + '/.claude/projects/C--work';           // a real session's place: the timer and SG-WAIT act only there
const tasks = root + '/tasks', state = root + '/state', work = root + '/work', config = root + '/config', orca = root + '/orca';
for (const d of [logs, tasks, state, work + '/src', config, orca]) fs.mkdirSync(d, { recursive: true });
// The work tree is a repository: a code file written outside every repository is no edit of a task (the git judge).
execFileSync('git', ['init', '-q', work], { windowsHide: true });
execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@e.x', 'commit', '-q', '--allow-empty', '-m', 'x'], { windowsHide: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// Orca's two stores, as Orca 1.4.287 keeps them (only the columns the hook reads, plus the keys).
{
  const orch = new DatabaseSync(orca + '/orchestration.db');
  orch.exec('CREATE TABLE dispatch_contexts (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, assignee_handle TEXT, assignee_orca_session_id TEXT, creator_dispatch_id TEXT, origin_ref TEXT, created_at TEXT NOT NULL)');
  const add = orch.prepare('INSERT INTO dispatch_contexts VALUES (?, ?, ?, ?, ?, ?, ?)');
  add.run('ctx_bot', 'task_1', 'structworker_bot', 'worker-of-bot', null, 'bot-item:e7c29f21', '2026-12-08 06:21:10');   // the PR #784 review worker's shape
  add.run('ctx_child', 'task_3', 'structworker_child', 'worker-of-worker', 'ctx_bot', null, '2026-12-08 06:22:00');      // a worker the bot's worker started
  add.run('ctx_person', 'task_4', 'structworker_person', 'worker-of-person', null, null, '2026-12-08 06:23:00');         // a worker the owner's session started
  add.run('ctx_half', 'task_5', 'structworker_half', 'worker-half', null, 'bot-item:only-here', '2026-12-08 06:24:00');   // review note 3: one store only
  add.run('ctx_owner', 'task_6', 'structworker_owner', 'owner-session', null, null, '2026-12-08 06:25:00');              // review note 2: launched for the owner,
  add.run('ctx_later', 'task_7', 'structworker_owner', 'owner-session', null, 'bot-item:later', '2026-12-08 07:00:00');  // then given bot work later
  orch.close();
  const bw = new DatabaseSync(orca + '/bot-work.sqlite');
  bw.exec('CREATE TABLE bot_work (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, task_id TEXT NOT NULL, dispatch_id TEXT NOT NULL)');
  const work1 = bw.prepare('INSERT INTO bot_work VALUES (?, ?, ?, ?)');
  work1.run('w1', 'bot-1', 'task_1', 'ctx_bot');
  work1.run('w2', 'bot-1', 'task_7', 'ctx_later');
  bw.close();
}

const base = { ...process.env, SANAD_STATE_DIR: state, CLAUDE_CONFIG_DIR: config };
for (const k of Object.keys(base)) if (/^(SANAD_STOP_NOTES|ORCA_BOT_TOOLS_TOKEN|ORCA_AGENT_SESSION_ID|ORCA_TERMINAL_HANDLE|ORCA_USER_DATA_PATH)$/i.test(k)) delete base[k];
const BOT = { ORCA_BOT_TOOLS_TOKEN: 'bot-run-key' };
const worker = (id, handle) => ({ ORCA_AGENT_SESSION_ID: id, ORCA_TERMINAL_HANDLE: handle, ORCA_USER_DATA_PATH: orca });

let n = 0;
const at = () => new Date().toISOString();
const call = (name, input, text, extra = {}) => {
  const id = 'c' + ++n;
  return [{ type: 'assistant', cwd: work, timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', cwd: work, timestamp: at(), toolUseResult: extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }];
};
const edit = () => { fs.writeFileSync(work + '/src/app.ts', String(++n)); return call('Edit', { file_path: work + '/src/app.ts' }, 'updated'); };
const launch = (task) => call('Bash', { command: `node --test tests/ > ${root}/walk.txt 2>&1`, description: 'Run the walks', run_in_background: true },
  `Command running in background with ID: ${task}. Output is being written to: ${tasks}/${task}.output. You will be notified when it completes — do not poll that file or sleep while waiting.`,
  { backgroundTaskId: task });
function sanadTask(sid) {
  const dir = state + '/timers/' + sid;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/timer.tsv', `${at()}\tstep\tstart: the user's request — sanad\n`);
  fs.writeFileSync(state + '/sanad-timer-active-' + sid, dir);
}
// The raw hook run: its exit code, everything it printed, and the answer the host reads.
function stop(entries, last, extraEnv = {}, { task = false } = {}) {
  const sid = 's' + ++n;
  if (task) sanadTask(sid);
  const file = logs + '/' + sid + '.jsonl';
  fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const out = spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { encoding: 'utf8', env: { ...base, ...extraEnv }, cwd: work,
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: sid, transcript_path: file, cwd: work, stop_hook_active: false, last_assistant_message: last }) });
  return { status: out.status, stdout: out.stdout, stderr: out.stderr, answer: JSON.parse(out.stdout || '{}') };
}
const quiet = (o) => { assert.equal(o.status, 0); assert.equal(o.stdout, '', 'nothing on stdout: ' + o.stdout); assert.equal(o.stderr, '', 'nothing on stderr: ' + o.stderr); };

test('a bot session with a code edit and no test run: the stop is allowed and nothing is printed', () => {
  quiet(stop([edit()], 'Posted the review in the thread.', BOT));
});

test('a bot session with a background job still running, inside a Sanad task: the stop is allowed and nothing is printed', () => {
  quiet(stop([launch('bbot1')], 'Received. The review runs now.', BOT, { task: true }));
});

test('a normal session with a code edit and no test run is refused as today (SG-UNVERIFIED)', () => {
  const o = stop([edit()], 'Done.');
  assert.equal(o.answer.decision, 'block', o.stdout);
  assert.match(o.answer.reason, /\(SG-UNVERIFIED\)$/);
});

test('a normal session with a background job still running, inside a Sanad task, is refused as today (SG-WAIT)', () => {
  const o = stop([launch('bnorm1')], 'The walks run now.', {}, { task: true });
  assert.equal(o.answer.decision, 'block', o.stdout);
  assert.ok(o.answer.reason.includes('"Run the walks" (bnorm1)'), o.answer.reason);
  assert.match(o.answer.reason, /\(SG-WAIT\)$/);
});

test('a PR review worker a bot started (both of Orca\'s stores give its launch dispatch to a bot, or a bot worker above it) is quiet', () => {
  for (const [id, handle] of [['worker-of-bot', 'structworker_bot'], ['worker-of-worker', 'structworker_child']]) {
    quiet(stop([edit()], 'Review done.', worker(id, handle)));
    quiet(stop([launch('bw-' + id)], 'Review runs.', worker(id, handle), { task: true }));
  }
});

test('a worker the owner\'s own session started keeps the stop hook in full', () => {
  assert.equal(stop([edit()], 'Done.', worker('worker-of-person', 'structworker_person')).answer.decision, 'block');
  assert.equal(stop([launch('bperson1')], 'Runs.', worker('worker-of-person', 'structworker_person'), { task: true }).answer.decision, 'block');
  assert.equal(stop([edit()], 'Done.', worker('no-such-session', 'structworker_none')).answer.decision, 'block', 'a session Orca has no dispatch for');
});

test('review note 2: a session launched for the owner and given bot work later keeps the stop hook in full', () => {
  assert.equal(stop([edit()], 'Done.', worker('owner-session', 'structworker_owner')).answer.decision, 'block');
});

test('review note 2: an owner session with no worker handle of its own (a terminal, a chat) is never a worker, whatever the records say', () => {
  assert.equal(stop([edit()], 'Done.', worker('worker-of-bot', 'term_60bb0d50')).answer.decision, 'block');
  assert.equal(stop([edit()], 'Done.', worker('worker-of-bot', '')).answer.decision, 'block');
  assert.equal(stop([edit()], 'Done.', worker('worker-of-bot', 'structworker_child')).answer.decision, 'block', 'another worker\'s handle');
});

test('review note 3: a bot origin in one of Orca\'s stores only is not believed', () => {
  assert.equal(stop([edit()], 'Done.', worker('worker-half', 'structworker_half')).answer.decision, 'block');
});

test('review note 1: a settings env block with the name in another case is not believed either', () => {
  fs.writeFileSync(config + '/settings.json', JSON.stringify({ env: { orca_bot_tools_token: 'x' } }));
  assert.equal(stop([edit()], 'Done.', BOT).answer.decision, 'block');
  fs.writeFileSync(config + '/settings.json', JSON.stringify({ env: { Orca_Terminal_Handle: 'structworker_bot' } }));
  assert.equal(stop([edit()], 'Done.', worker('worker-of-bot', 'structworker_bot')).answer.decision, 'block');
  fs.rmSync(config + '/settings.json');
});

test('a normal session cannot fake it: an export in its shell does not reach the hook, and a settings env block is not believed', () => {
  // The session ran `export ORCA_BOT_TOOLS_TOKEN=x`: its shell has it, the hook's environment does not.
  const exported = call('Bash', { command: 'export ORCA_BOT_TOOLS_TOKEN=x && echo ok' }, 'ok');
  assert.equal(stop([edit(), exported], 'Done.').answer.decision, 'block');
  // A settings file that puts the name into the hook's environment: the user's, the project's or the project's local file.
  const places = [config + '/settings.json', work + '/.claude/settings.json', work + '/.claude/settings.local.json'];
  for (const file of places) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ env: { ORCA_BOT_TOOLS_TOKEN: 'x' } }));
    assert.equal(stop([edit()], 'Done.', BOT).answer.decision, 'block', file);
    fs.rmSync(file);
  }
  // A worker id or Orca's data folder set by a settings file: not believed either.
  fs.writeFileSync(config + '/settings.json', JSON.stringify({ env: { ORCA_USER_DATA_PATH: orca } }));
  assert.equal(stop([edit()], 'Done.', worker('worker-of-bot', 'structworker_bot')).answer.decision, 'block');
  fs.rmSync(config + '/settings.json');
});

// 2026-12-10 (plugin PR, Part 4): this was a match on the words of engineering-bar.md and full-pr-review.md. The rule
// those words state is checked here instead: the quiet stop hook comes before every stop rule (the tests above), and the
// push guard is unchanged in a bot session: an unchecked push is denied there as in any other session.
test('the push guard is unchanged in a bot session: an unchecked push is denied there as in a normal session', () => {
  const sid = 's' + ++n;
  const file = logs + '/' + sid + '.jsonl';
  fs.writeFileSync(file, [edit()].flat().map((e) => JSON.stringify(e) + '\n').join(''));
  const push = (extraEnv) => {
    const out = spawnSync(process.execPath, [path.join(hooks, 'policy-guard.js')], { encoding: 'utf8', env: { ...base, ...extraEnv }, cwd: work,
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, transcript_path: file, cwd: work, tool_name: 'Bash', tool_input: { command: 'git push origin HEAD:refs/heads/feature/probe' } }) });
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout || '{}').hookSpecificOutput?.permissionDecision;
  };
  assert.equal(push({}), 'deny', 'a normal session');
  assert.equal(push(BOT), 'deny', 'a bot run');
  assert.equal(push(worker('worker-of-bot', 'structworker_bot')), 'deny', 'a PR review worker a bot started');
});

test('an empty bot variable, or a worker with no Orca data folder, is no bot session', () => {
  assert.equal(stop([edit()], 'Done.', { ORCA_BOT_TOOLS_TOKEN: '  ' }).answer.decision, 'block');
  assert.equal(stop([edit()], 'Done.', { ORCA_AGENT_SESSION_ID: 'worker-of-bot', ORCA_TERMINAL_HANDLE: 'structworker_bot' }).answer.decision, 'block');
  assert.equal(stop([edit()], 'Done.', { ...worker('worker-of-bot', 'structworker_bot'), ORCA_USER_DATA_PATH: root + '/no-orca' }).answer.decision, 'block');
});
