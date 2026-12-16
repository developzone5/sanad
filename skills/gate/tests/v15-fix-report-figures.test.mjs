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
import { saveRun, lastRun, timesFile } from '../scripts/wait-status.mjs';
import { waitFileOf } from '../scripts/wait-job.mjs';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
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
// Round 2: the record is made once this PC is held, so every figure says a wait before that is not in it.
const NOT_BEFORE = '; waits before this PC was held are not counted';
// 2026-12-16 (Codex review PR 113, family 13, round 3): the task's record is in Sanad's state folder (wait-job.mjs
// waitFileOf), the temp one of safe-env.mjs here, never in the notes folder.
const recordOf = (notes) => { const f = waitFileOf(notes); fs.mkdirSync(path.dirname(f), { recursive: true }); return f; };

test('C20: the task report shows the suite wait from the task\'s own suite-wait.json, and "not read" for any other record', () => {
  const { notes, timer } = task();
  // The suite ran 10:40 to 11:00; the session waited 10:35-10:45 (5 min inside) and 10:55-11:05 (5 min inside).
  const record = { kind: 'sanad-suite-wait', job: 'suite', runId: 'r1', spec: 'x', startedAt: T('10:40'), heldAt: T('10:40'), doneAt: T('11:00'), ok: true, exit: 0, waitedFrom: T('10:35'),
    waits: [{ from: T('10:35'), to: T('10:45') }, { from: T('10:55'), to: T('11:05') }] };
  fs.writeFileSync(recordOf(notes),JSON.stringify(record));
  assert.deepEqual(suiteLine(m.taskReport(notes, { transcript: '' })), ['TASK REPORT: suite wait — the session waited 10 min on the background suite' + NOT_BEFORE]);
  // A suite still running: the wait so far, and it says so.
  fs.writeFileSync(recordOf(notes),JSON.stringify({ ...record, doneAt: null, ok: null, exit: null, waits: [{ from: T('10:41'), to: T('10:44') }] }));
  assert.deepEqual(suiteLine(m.taskReport(notes, { transcript: '' })), ['TASK REPORT: suite wait — the session waited 3.0 min on the background suite so far (the suite has not ended)' + NOT_BEFORE]);
  // A record of a run from before this task started is an older figure: not read.
  fs.writeFileSync(recordOf(notes),JSON.stringify({ ...record, startedAt: T('09:00'), doneAt: T('09:20'), waits: [{ from: T('09:00'), to: T('09:20') }] }));
  assert.deepEqual(suiteLine(m.taskReport(notes, { transcript: '' })), ['TASK REPORT: suite wait — not read: the suite record of this task is from before the task started']);
  // A file that is not a suite record, cannot be read, or holds anything but numbers where numbers belong: not known,
  // never 0 or a partial total (round 2: a wait that is a string, a time that is no time).
  for (const body of ['{"kind":"other"}', '{broken', JSON.stringify({ ...record, startedAt: 'soon' }), JSON.stringify({ ...record, doneAt: 'later' }),
    JSON.stringify({ ...record, waits: [...record.waits, 'a minute'] }), JSON.stringify({ ...record, waits: [{ from: T('10:41'), to: 5 }] }),
    JSON.stringify({ ...record, waits: [{ from: T('10:50'), to: T('10:41') }] }), JSON.stringify({ ...record, waits: 'none' }),
    // Codex re-check (family 15): a time that is no ISO time ("1" parses as a year), a suite that ends before it starts,
    // a record wait-job did not make (no job or no runId).
    JSON.stringify({ ...record, waits: [{ from: '1', to: T('10:45') }] }), JSON.stringify({ ...record, startedAt: T('10:15'), doneAt: T('10:10') }),
    JSON.stringify({ ...record, runId: undefined }), JSON.stringify({ ...record, job: '' })]) {
    fs.writeFileSync(recordOf(notes),body);
    assert.deepEqual(suiteLine(m.taskReport(notes, { transcript: '' })), ['TASK REPORT: suite wait — not known: the suite record of this task is not a whole, valid record'], body);
  }
  // Codex re-check (family 15): a wait outside the task's time (it ends 11:30) is not counted: 11:20-11:40 gives 10 min.
  fs.writeFileSync(recordOf(notes),JSON.stringify({ ...record, doneAt: T('12:00'), waits: [{ from: T('11:20'), to: T('11:40') }, { from: T('11:45'), to: T('11:55') }] }));
  assert.deepEqual(suiteLine(m.taskReport(notes, { transcript: '' })), ['TASK REPORT: suite wait — the session waited 10 min on the background suite' + NOT_BEFORE]);
  // The timer folder alone names no notes folder: no suite record is tied to it, so no figure.
  assert.deepEqual(suiteLine(m.taskReport(timer, { transcript: '' })), []);
  // No suite ran in this task: no line.
  assert.deepEqual(suiteLine(m.taskReport(task().notes, { transcript: '' })), []);
  // Round 3: a record in the notes folder is none of Sanad's (no line); a record in doubt, or only its doubt mark (its
  // first write failed), is "not known".
  const other = task().notes;
  fs.writeFileSync(path.join(other, 'suite-wait.json'), JSON.stringify(record));
  assert.deepEqual(suiteLine(m.taskReport(other, { transcript: '' })), []);
  fs.writeFileSync(recordOf(other) + '.unknown', '');
  assert.match(suiteLine(m.taskReport(other, { transcript: '' }))[0], /^TASK REPORT: suite wait — not known/);
  fs.writeFileSync(recordOf(notes), JSON.stringify({ ...record, unknown: true }));
  assert.match(suiteLine(m.taskReport(notes, { transcript: '' }))[0], /^TASK REPORT: suite wait — not known/);
});

test('R2 C806: a notes folder that holds timer.tsv itself is read the same way: its suite record counts', () => {
  const notes = fresh('notes-timer');
  fs.writeFileSync(path.join(notes, 'timer.tsv'), [`${T('10:00')}\tstep\tplan`, `${T('10:10')}\tstep\tcode`, `${T('11:30')}\tstep\tend`].join('\n') + '\n');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo: path.join(root, 'repo-own-timer'), startedAt: T('10:00') }) + '\n');
  // A wait the record holds from before its hold time (started 10:40, held 10:50) is read as written.
  const rec = { kind: 'sanad-suite-wait', job: 'suite', runId: 'r1', spec: 'x', startedAt: T('10:40'), heldAt: T('10:50'), doneAt: T('11:00'), ok: true, exit: 0,
    waitedFrom: T('10:41'), waits: [{ from: T('10:41'), to: T('10:42') }] };
  fs.writeFileSync(recordOf(notes),JSON.stringify(rec));
  assert.deepEqual(suiteLine(m.taskReport(notes, { transcript: '' })), ['TASK REPORT: suite wait — the session waited 1.0 min on the background suite' + NOT_BEFORE]);
  // Codex re-check (family 15): a record laid in a bare timer folder with no job or runId of wait-job's is no figure.
  const { job, runId, ...bare } = rec;
  fs.writeFileSync(recordOf(notes),JSON.stringify(bare));
  assert.match(suiteLine(m.taskReport(notes, { transcript: '' }))[0], /not known/);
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

// 2026-12-16 (family 15, round 2, C607): a reviewer run by a Bash command (Codex, claude -p) is never counted: whether it
// ran is in the host's free text only (a failed `cd` returns an error the same way). Only an Agent launch counts.
test('R2 C607: no Bash command counts as a reviewer, not even Sanad\'s own launch line, finished or failed', () => {
  const lines = launchLines();
  assert.ok(lines.length >= 4, 'review-brief prints Codex and claude -p reviewer launch lines:\n' + lines.join('\n---\n'));
  assert.equal(m.reviewerBashLaunch, undefined, 'the Bash launch reader is gone');
  const [codex, claude] = [lines.find((l) => /codex exec/.test(l)), lines.find((l) => /claude -p/.test(l))];
  const { notes } = task();
  const file = path.join(fresh('projects'), 'session.jsonl');
  const failed = JSON.stringify({ type: 'user', timestamp: T('10:22'), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b3', is_error: true, content: 'Exit code 1\ncd: no such directory' }] }, toolUseResult: { stdout: '', stderr: 'cd: no such directory' } });
  fs.writeFileSync(file, [
    bash('10:20', 'b1', codex), started('10:20', 'b1'),
    bash('10:21', 'b2', claude), started('10:21', 'b2'),
    bash('10:22', 'b3', codex), failed,
    notice('10:30', 'b1'), notice('10:35', 'b2'),
  ].join('\n') + '\n');
  assert.deepEqual(m.workerLaunches([file]).launches, []);
  assert.doesNotMatch(m.taskReport(notes, { transcript: file }), /stage workers — reviewers/);
});

const reply = (time, id, context) => JSON.stringify({ type: 'assistant', timestamp: T(time), requestId: 'q-' + id, message: { id, role: 'assistant', usage: { input_tokens: context, output_tokens: 1 } } });
const CONTEXT = 'TASK REPORT: context by stage (tokens the stage added to the session\'s context) — ';

// 2026-12-16 (family 15, round 2, C482, C501): context growth is read from this session's own log only (--transcript, or
// the log named after CLAUDE_CODE_SESSION_ID), in its own line order; another session's log is never read for it.
test('R2 C482, C501: context growth comes from this session\'s own log only, in its own order', () => {
  const { notes } = task();
  const dir = fresh('projects');
  const a = path.join(dir, 'a.jsonl'), b = path.join(dir, 'b.jsonl');
  fs.writeFileSync(a, [reply('09:55', 'a0', 1000), reply('10:20', 'a1', 3000), reply('10:50', 'a2', 3000)].join('\n') + '\n');
  // Another task's session in the same repository, with replies inside this task's coding stage.
  fs.writeFileSync(b, [reply('10:30', 'b1', 500), reply('10:40', 'b2', 800), reply('11:00', 'b3', 50000)].join('\n') + '\n');
  const ctx = (text) => text.split('\n').find((l) => l.startsWith('TASK REPORT: context by stage'));
  assert.equal(ctx(m.taskReport(notes, { transcript: a, transcripts: [a, b] })), `${CONTEXT}code 2,000 · plan not read · largest context 3,000`);
  // No own log named: not known, never a figure from the repository's logs.
  const was = process.env.CLAUDE_CODE_SESSION_ID;
  try {
    process.env.CLAUDE_CODE_SESSION_ID = 'not-one-of-them';
    assert.equal(ctx(m.taskReport(notes, { transcripts: [a, b] })), 'TASK REPORT: context by stage — not known: this session\'s own log is not named');
    // The log named after this session's id is its own.
    process.env.CLAUDE_CODE_SESSION_ID = 'a';
    assert.equal(ctx(m.taskReport(notes, { transcripts: [a, b] })), `${CONTEXT}code 2,000 · plan not read · largest context 3,000`);
  } finally { if (was === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = was; }
  // A resumed session's log starts with a copied reply: its order is the log's own, whatever another log holds.
  const c = path.join(dir, 'c.jsonl');
  fs.writeFileSync(c, [reply('10:15', 'a1', 3000), reply('10:20', 'c1', 3500), reply('11:10', 'c2', 4000)].join('\n') + '\n');
  const own = ctx(m.taskReport(notes, { transcript: c, transcripts: [a, c] }));
  assert.equal(own, `${CONTEXT}code 4,000 · plan not read · largest context 4,000`);
  assert.equal(ctx(m.taskReport(notes, { transcript: c, transcripts: [c, a] })), own, 'the same whatever order the logs are listed in');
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

// 2026-12-16 (family 15, round 2, C99): the read, the compare and the write of a save hold one lock; a save that cannot
// have it writes nothing, and of saves made at once the one with the latest end stays.
test('R2 C99: a save while another writer holds the lock writes nothing; saves made at once keep the latest end', async () => {
  const key = 'repo-lock-' + (++n);
  const run = (ms, endedAt, id) => ({ ms, startedAt: new Date(Date.parse(endedAt) - ms).toISOString(), endedAt, exit: 0, id });
  assert.equal(saveRun(key, 'suite', run(1000, T('10:00'), 'first')), true);
  const lock = timesFile(key) + '.lock';
  fs.mkdirSync(lock);
  assert.equal(saveRun(key, 'suite', run(1000, T('11:00'), 'while-locked')), false);
  assert.equal(lastRun(key, 'suite').id, 'first', 'nothing written under another writer\'s lock');
  assert.ok(fs.existsSync(lock), 'a lock this save did not make is never removed');
  fs.rmdirSync(lock);
  // Four processes save at once, each a run that ends at another minute: the latest end stays.
  const mod = pathToFileURL(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', 'scripts', 'wait-status.mjs')).href;
  const kids = [11, 14, 12, 13].map((h) => new Promise((resolve) => {
    const code = `const { saveRun } = await import(${JSON.stringify(mod)}); for (let i = 0; i < 20; i++) saveRun(${JSON.stringify(key)}, 'suite', { ms: 1000, startedAt: '2026-12-15T${h}:00:00.000Z', endedAt: '2026-12-15T${h}:' + String(i).padStart(2, '0') + ':00.000Z', exit: 0, id: 'h${h}-' + i });`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore', windowsHide: true });
    child.on('close', resolve);
  }));
  await Promise.all(kids);
  assert.equal(lastRun(key, 'suite').id, 'h14-19');
});

// 2026-12-16 (Codex review PR 113, family 24): on a split task the size record is the current PR's size-pr<k>.json; a
// missing or unreadable one, or a split that cannot be read, keeps the risky mark on.
test('[family 24] riskyArea reads the current PR\'s size record on a split task; none or a bad one keeps the mark on', () => {
  const notes = fresh('risky');
  const risky = JSON.stringify({ saved: 'medium', risk: ['auth'] }), plain = JSON.stringify({ saved: 'medium', risk: [] });
  fs.writeFileSync(path.join(notes, 'size.json'), plain);
  assert.equal(m.riskyArea(notes), false, 'no split: size.json');
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. One line.\nT2. [set aside: PR 2 of 2] A later line.\n');
  fs.writeFileSync(path.join(notes, 'split.json'), JSON.stringify({ prs: 2, current: 2, lines: { T1: 1, T2: 2 } }));
  assert.equal(m.riskyArea(notes), true, 'split, no size-pr2.json: the safe side');
  fs.writeFileSync(path.join(notes, 'size-pr2.json'), '{"saved": "medi');
  assert.equal(m.riskyArea(notes), true, 'split, an unreadable size-pr2.json: the safe side');
  const pr = (body, k) => JSON.stringify({ ...JSON.parse(body), pr: k, branch: 'b' });
  fs.writeFileSync(path.join(notes, 'size-pr2.json'), pr(plain, 2));
  fs.writeFileSync(path.join(notes, 'size.json'), risky);
  assert.equal(m.riskyArea(notes), false, 'split: size-pr2.json, never size.json');
  fs.writeFileSync(path.join(notes, 'size-pr2.json'), pr(risky, 2));
  assert.equal(m.riskyArea(notes), true);
  // Codex re-check (family 23): PR 2's file that names another PR is not PR 2's record: the safe side.
  fs.writeFileSync(path.join(notes, 'size-pr2.json'), pr(plain, 1));
  assert.equal(m.riskyArea(notes), true, 'a record of PR 1 in PR 2\'s file');
  fs.writeFileSync(path.join(notes, 'size-pr2.json'), pr(plain, 2));
  fs.writeFileSync(path.join(notes, 'split.json'), '{"prs": 2');
  assert.equal(m.riskyArea(notes), true, 'a split.json that cannot be read: the safe side');
});

// Codex re-check (family 23): the aim's size on a split task is the current PR's own, not size.txt (the last PR sized).
test('[family 23] the report\'s size on a split task is the current PR\'s; size.txt of the last PR sized is not read', () => {
  const { notes } = task();
  const aim = (text) => (/aim for [^·]*/.exec(text.split('\n')[0]) || [''])[0].trim();
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. One line.\nT2. [set aside: PR 2 of 2] A later line.\n');
  fs.writeFileSync(path.join(notes, 'split.json'), JSON.stringify({ prs: 2, current: 1, lines: { T1: 1, T2: 2 } }));
  fs.writeFileSync(path.join(notes, 'size.txt'), 'small\n');   // PR 2 was sized last
  fs.writeFileSync(path.join(notes, 'size-pr1.json'), JSON.stringify({ saved: 'medium', risk: ['auth'], pr: 1, branch: 'b' }));
  assert.equal(aim(m.taskReport(notes, { transcript: '' })), 'aim for a medium task in a risky area: 45 to 55 min of work (shown, never a limit)');
  fs.rmSync(path.join(notes, 'size-pr1.json'));
  assert.equal(aim(m.taskReport(notes, { transcript: '' })), '', 'no record of this PR: no size and no aim, never size.txt');
});

// Codex check fcores (sanad-timer.mjs:763): with no session id, the gate's notes search picked the newest log of the
// repository (here another task's session) and the report read this session's context growth from it. A log the search
// found is no own log (notes.mjs passes ownLog ''): not known. A log named with --transcript is the session's own.
test('[fcores] notes.mjs verdict --gate: a log found by the notes search gives no context line; a named one does', async () => {
  const { runVerdict } = await import('../scripts/notes.mjs');
  const repo = fresh('repo');
  const projects = fresh('projects');
  const folder = path.join(projects, path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const other = path.join(folder, 'other-task.jsonl');
  fs.writeFileSync(other, [reply('10:20', 'o1', 3000), reply('10:50', 'o2', 9000)].join('\n') + '\n');
  const was = { dir: process.cwd(), projects: process.env.SANAD_PROJECTS_DIR, codex: process.env.SANAD_CODEX_DIR, id: process.env.CLAUDE_CODE_SESSION_ID };
  process.chdir(fresh('cwd'));
  Object.assign(process.env, { SANAD_PROJECTS_DIR: projects, SANAD_CODEX_DIR: fresh('codex') });
  delete process.env.CLAUDE_CODE_SESSION_ID;
  const passing = async () => ({ top: repo, base: 'origin/staging', tests: { ok: true, command: 'npm test' }, lines: { ok: true }, review: { ok: true, quick: 'go quick', quickBy: 'setting' }, proof: { ok: true } });
  const gate = async (more) => { let text = ''; await runVerdict({ command: 'verdict', gate: true, notes: task().notes, goals: '1', repo, gateRecords: passing, ready: async () => 0, ...more }, (s) => { text += s; }); return text; };
  try {
    const found = await gate({});
    assert.match(found, /^TASK REPORT: time — /m, found);
    assert.match(found, /^TASK REPORT: context by stage — not known: this session's own log is not named$/m, found);
    const named = await gate({ transcript: other });
    assert.match(named, new RegExp(`^${CONTEXT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'), named);
  } finally {
    process.chdir(was.dir);
    for (const [k, v] of [['SANAD_PROJECTS_DIR', was.projects], ['SANAD_CODEX_DIR', was.codex], ['CLAUDE_CODE_SESSION_ID', was.id]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
