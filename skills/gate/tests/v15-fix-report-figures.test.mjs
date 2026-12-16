import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 15, items C20-C23): a figure of the task report is printed only from a source tied
// to this task (its own suite record, the rises inside one session log, Sanad's own reviewer launch lines, the later end of
// a job); anything else is "not read", never a merged, partial or older figure.
// Every timer, notes folder, session log and record here is a fake one in a fresh temp folder; the state folder is the
// temp one of safe-env.mjs, so the real ~/.claude folder is never read. Minutes come from fixed timestamps (data).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as m from '../scripts/sanad-timer.mjs';
import { saveRun, lastRun } from '../scripts/wait-status.mjs';
import { buildLaunch, buildRecheckLaunch } from '../scripts/review-brief.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-report-figures-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, `${name}-${++n}-`));
const T = (hhmm) => `2026-12-15T${hhmm}:00.000Z`;

// A task from 10:00 to 11:30 (plan, code, end) with its notes folder.
function task() {
  const timer = fresh('timer');
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [`${T('10:00')}\tstep\tplan`, `${T('10:10')}\tstep\tcode`, `${T('11:30')}\tstep\tend`].join('\n') + '\n');
  const notes = fresh('notes');
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer + '\n');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo: path.join(root, `repo${n}x`), startedAt: T('10:00') }) + '\n');
  return { notes, timer };
}
const suiteLine = (text) => text.split('\n').filter((l) => l.startsWith('TASK REPORT: suite wait'));

test('C20: the task report shows the suite wait from the task\'s own suite-wait.json, and "not read" for any other record', () => {
  const { notes, timer } = task();
  // The suite ran 10:40 to 11:00; the session waited 10:35-10:45 (5 min inside) and 10:55-11:05 (5 min inside).
  const record = { kind: 'sanad-suite-wait', spec: 'x', startedAt: T('10:40'), heldAt: T('10:40'), doneAt: T('11:00'), ok: true, exit: 0, waitedFrom: T('10:35'),
    waits: [{ from: T('10:35'), to: T('10:45') }, { from: T('10:55'), to: T('11:05') }] };
  fs.writeFileSync(path.join(notes, 'suite-wait.json'), JSON.stringify(record));
  assert.deepEqual(suiteLine(m.taskReport(notes, { transcript: '' })), ['TASK REPORT: suite wait — the session waited 10 min on the background suite']);
  // A suite still running: the wait so far, and it says so.
  fs.writeFileSync(path.join(notes, 'suite-wait.json'), JSON.stringify({ ...record, doneAt: null, ok: null, exit: null, waits: [{ from: T('10:41'), to: T('10:44') }] }));
  assert.deepEqual(suiteLine(m.taskReport(notes, { transcript: '' })), ['TASK REPORT: suite wait — the session waited 3.0 min on the background suite so far (the suite has not ended)']);
  // A record of a run from before this task started is an older figure: not read.
  fs.writeFileSync(path.join(notes, 'suite-wait.json'), JSON.stringify({ ...record, startedAt: T('09:00'), doneAt: T('09:20'), waits: [{ from: T('09:00'), to: T('09:20') }] }));
  assert.deepEqual(suiteLine(m.taskReport(notes, { transcript: '' })), ['TASK REPORT: suite wait — not read: the suite record in this task\'s notes folder is from before the task started']);
  // A file that is not a suite record, or cannot be read: not read, never 0.
  for (const body of ['{"kind":"other"}', '{broken', JSON.stringify({ ...record, startedAt: 'soon' })]) {
    fs.writeFileSync(path.join(notes, 'suite-wait.json'), body);
    assert.deepEqual(suiteLine(m.taskReport(notes, { transcript: '' })), ['TASK REPORT: suite wait — not read: the suite record in this task\'s notes folder cannot be read'], body);
  }
  // The timer folder alone names no notes folder: no suite record is tied to it, so no figure.
  assert.deepEqual(suiteLine(m.taskReport(timer, { transcript: '' })), []);
  // No suite ran in this task: no line.
  assert.deepEqual(suiteLine(m.taskReport(task().notes, { transcript: '' })), []);
});

// Sanad's own launch lines, as review-brief.mjs prints them in launch.md (Codex and claude -p seats).
function launchLines() {
  const dir = fresh('review').replace(/\\/g, '/');
  const codexHome = fresh('codex-home');
  const env = { ...process.env, PATH: '', SANAD_CODEX_HOME: codexHome };
  const texts = [
    buildLaunch({ brief: `${dir}/brief.md`, fresh: `${dir}/fresh.md`, repo: dir, branch: 'b', size: 'big', engine: 'codex', codexHome, env }),
    buildRecheckLaunch({ brief: `${dir}/recheck.md`, repo: dir, round: 2, engine: 'codex', codexHome, env, bigFix: true }),
  ];
  const blocks = texts.flatMap((t) => [...t.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((x) => x[1]));
  return blocks.filter((b) => /"You are the independent reviewer/.test(b));
}
const bash = (time, id, command) => JSON.stringify({ type: 'assistant', timestamp: T(time), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: true } }] } });
const started = (time, id) => JSON.stringify({ type: 'user', timestamp: T(time), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Command running in background with ID: bg-' + id }] }, toolUseResult: { stdout: '', stderr: '', backgroundTaskId: 'bg-' + id } });
const notice = (time, id) => JSON.stringify({ type: 'attachment', timestamp: T(time), attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: `<task-notification>\n<task-id>bg-${id}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n</task-notification>` } });

test('C21: a reviewer launched by Sanad\'s own Bash launch line counts, ends at its finish notice; free text never counts', () => {
  const lines = launchLines();
  assert.ok(lines.length >= 4, 'review-brief prints Codex and claude -p reviewer launch lines:\n' + lines.join('\n---\n'));
  for (const l of lines) assert.equal(m.reviewerBashLaunch(l), true, l);
  const [codex, claude] = [lines.find((l) => /codex exec/.test(l)), lines.find((l) => /claude -p/.test(l))];
  assert.ok(codex && claude, 'both kinds of launch line');
  // Free text that names the marker: never a launch.
  for (const text of [
    'echo "You are the independent reviewer"',
    `grep -n "You are the independent reviewer" launch.md`,
    `${codex}; rm -rf build`,
    `${claude} && echo done`,
    `cat <<'EOF'\n${codex}\nEOF`,
    codex.replace('codex exec -s read-only', 'codex exec -s danger-full-access'),
    claude.replace('"You are the independent reviewer', '"Please review'),
  ]) assert.equal(m.reviewerBashLaunch(text), false, text);
  assert.equal(m.reviewerBashLaunch(undefined), false);

  const { notes } = task();
  const file = path.join(fresh('projects'), 'session.jsonl');
  fs.writeFileSync(file, [
    bash('10:20', 'b1', codex), started('10:20', 'b1'),
    bash('10:21', 'b2', claude), started('10:21', 'b2'),
    bash('10:22', 'b3', 'echo "You are the independent reviewer"'), started('10:22', 'b3'),
    notice('10:30', 'b1'), notice('10:35', 'b2'), notice('10:40', 'b3'),
  ].join('\n') + '\n');
  const { launches } = m.workerLaunches([file]);
  assert.deepEqual(launches.map((l) => [l.id, l.stage, new Date(l.at).toISOString(), new Date(l.end).toISOString()]),
    [['b1', 'reviewers', T('10:20'), T('10:30')], ['b2', 'reviewers', T('10:21'), T('10:35')]]);
  const text = m.taskReport(notes, { transcript: file });
  assert.match(text, /^TASK REPORT: stage workers — reviewers: 2 workers, together, 15 min wall$/m, text);
});

const reply = (time, id, context) => JSON.stringify({ type: 'assistant', timestamp: T(time), requestId: 'q-' + id, message: { id, role: 'assistant', usage: { input_tokens: context, output_tokens: 1 } } });

test('C22: context growth is the rises inside each session log, never a difference between two logs', () => {
  const { notes } = task();
  const dir = fresh('projects');
  // This task's session: plan 1,000 -> code 3,000 (code adds 2,000). A second session of the repository (another work tree)
  // with a small context of its own, in the code stage: 500 then 800 (adds 300). Diffing across the two logs would read
  // 3,000 -> 500 -> 800 and 1,000 -> ... as rises and drops between sessions.
  const a = path.join(dir, 'a.jsonl'), b = path.join(dir, 'b.jsonl');
  fs.writeFileSync(a, [reply('09:55', 'a0', 1000), reply('10:20', 'a1', 3000), reply('10:50', 'a2', 3000)].join('\n') + '\n');
  fs.writeFileSync(b, [reply('10:30', 'b1', 500), reply('10:40', 'b2', 800), reply('11:00', 'b3', 50000)].join('\n') + '\n');
  const text = m.taskReport(notes, { transcripts: [a, b] });
  // Per log: a adds 2,000 in code; b's first reply has no reply before it in b (500), then +300, then +49,200.
  assert.match(text, /^TASK REPORT: context by stage \(tokens the stage added to the session's context\) — code 52,000 · plan not read · largest context 50,000$/m, text);
  // A resumed session copies replies into its new log: a copied reply counts once.
  const c = path.join(dir, 'c.jsonl');
  fs.writeFileSync(c, [reply('09:55', 'a0', 1000), reply('10:20', 'a1', 3000), reply('11:10', 'c1', 4000)].join('\n') + '\n');
  const resumed = m.taskReport(notes, { transcripts: [a, c] });
  assert.match(resumed, /^TASK REPORT: context by stage \(tokens the stage added to the session's context\) — code 3,000 · plan not read · largest context 4,000$/m, resumed);
});

test('C23: saveRun keeps the job time with the later end; a run with no readable end is not kept', () => {
  const key = 'repo-' + (++n);
  const run = (ms, endedAt, id) => ({ ms, startedAt: new Date(Date.parse(endedAt) - ms).toISOString(), endedAt, exit: 0, id });
  assert.equal(saveRun(key, 'suite', run(300000, T('11:00'), 'new')), true);
  // A wait call that sees an older run end later (an old job's output read after a newer one) does not overwrite it.
  assert.equal(saveRun(key, 'suite', run(60000, T('10:00'), 'old')), false);
  assert.equal(lastRun(key, 'suite').id, 'new');
  assert.equal(saveRun(key, 'suite', run(120000, T('11:00'), 'same-end')), false, 'the same end: the saved one stays');
  assert.equal(saveRun(key, 'suite', { ms: 1000, startedAt: T('12:00'), endedAt: 'later', exit: 0, id: 'x' }), false);
  assert.equal(saveRun(key, 'suite', { ms: 1000, exit: 0, id: 'y' }), false);
  assert.equal(lastRun(key, 'suite').id, 'new');
  assert.equal(saveRun(key, 'suite', run(240000, T('12:00'), 'newer')), true);
  assert.equal(lastRun(key, 'suite').id, 'newer');
  // Another job of the repository is kept apart.
  assert.equal(saveRun(key, 'round', run(1000, T('09:00'), 'r')), true);
  assert.equal(lastRun(key, 'suite').id, 'newer');
});
