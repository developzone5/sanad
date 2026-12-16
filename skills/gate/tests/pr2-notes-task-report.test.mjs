// 2026-12-12 (owner, PR 2 FAST PATH item 13, D13): one TASK REPORT per task — the wall time by stage the timer already
// tracks, and the account usage summed from the session log (message.usage: input, output, cache write, cache read).
// The gate (`notes.mjs verdict --gate`) prints it. Every log here is a fake one in a temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// A namespace import (red-proof setup fix): on the code before PR 2 the module loads, and each test that needs a new
// export fails on its first assertion that the export exists, never on a load error.
import * as timer from '../scripts/sanad-timer.mjs';
const has = (name) => assert.equal(typeof timer[name], 'function', `${name} is exported`);
const sessionUsage = (...a) => { has('sessionUsage'); return timer.sessionUsage(...a); };
const taskReport = (...a) => { has('taskReport'); return timer.taskReport(...a); };

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-task-report-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
let n = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++n) + '-'));

const T = (hhmm) => `2026-12-12T${hhmm}:00.000Z`;
const reply = (time, id, req, usage) => JSON.stringify({ type: 'assistant', timestamp: T(time), requestId: req, message: { id, role: 'assistant', content: [{ type: 'text', text: 'x' }], usage } });
// A timer of one hour: plan 10 min, code 20, a wait of 10, review 20, then the end mark. A notes folder points to it.
function task(size) {
  const timer = fresh('timer');
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [
    `${T('10:00')}\tstep\tplan`, `${T('10:10')}\tstep\tcode`, `${T('10:30')}\twait\tthe owner`, `${T('10:40')}\tstep\treview`, `${T('11:00')}\tstep\tend`,
  ].join('\n') + '\n');
  const notes = fresh('notes');
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer + '\n');
  if (size) fs.writeFileSync(path.join(notes, 'size.txt'), size + '\n');
  return notes;
}
// The session log: a reply before the task and one after it (not counted), a reply written twice as it streamed (counted
// once, its last row), an unreadable row, and one helper log beside it.
function transcript() {
  const dir = fresh('projects');
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, [
    reply('09:00', 'm0', 'q0', { input_tokens: 1000, output_tokens: 1000 }),
    reply('10:05', 'm1', 'q1', { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 40 }),
    reply('10:06', 'm1', 'q1', { input_tokens: 10, output_tokens: 25, cache_creation_input_tokens: 30, cache_read_input_tokens: 40 }),
    '{"usage": broken',
    reply('10:20', 'm2', 'q2', { input_tokens: 5, output_tokens: 5 }),
    reply('12:00', 'm3', 'q3', { input_tokens: 999, output_tokens: 999 }),
  ].join('\n') + '\n');
  const helpers = path.join(dir, 'session', 'subagents');
  fs.mkdirSync(helpers, { recursive: true });
  fs.writeFileSync(path.join(helpers, 'agent-a.jsonl'), reply('10:15', 'h1', 'qh', { input_tokens: 100, output_tokens: 3, cache_read_input_tokens: 7 }) + '\n');
  return file;
}

test('D13: sessionUsage sums message.usage once per reply, inside the task\'s time, with the helper logs', () => {
  const file = transcript();
  assert.deepEqual(sessionUsage(file, { from: Date.parse(T('10:00')), to: Date.parse(T('11:00')) }),
    { input: 115, output: 33, cacheWrite: 30, cacheRead: 47, replies: 3, logs: 2 });
  assert.equal(sessionUsage(file).input, 10 + 5 + 100 + 1000 + 999, 'no window: every reply');
  assert.equal(sessionUsage(path.join(root, 'missing.jsonl')), null);
});

test('D13: taskReport gives the wall time by stage, the aim for the size (never a limit) and the usage line', () => {
  const lines = taskReport(task('medium'), { transcript: transcript() }).split('\n');
  // 2026-12-15 (owner, 1.5.0 items 10 and 25): the owner's wait is shown apart from Sanad's work, and a third line
  // gives the context each stage added.
  assert.equal(lines.length, 3, lines.join('\n'));
  assert.match(lines[0], /^TASK REPORT: time — 60 min wall \(Sanad working 50, waiting for the owner 10\) · by stage \(min\): /);
  for (const part of ['code 20', 'review 20', 'plan 10']) assert.ok(lines[0].includes(part), part + ' in ' + lines[0]);
  assert.match(lines[2], /^TASK REPORT: context by stage /);
  assert.match(lines[0], / · aim for a medium task: 25 to 30 min of work \(shown, never a limit\)$/);
  assert.equal(lines[1], 'TASK REPORT: usage — input 115 · output 33 · cache write 30 · cache read 47 tokens (3 replies, from the session log and 1 helper log)');
});

test('D13: no marks and no session log: the report says so, it never fails', () => {
  const text = taskReport(fresh('empty'), { transcript: '' });
  assert.equal(text, 'TASK REPORT: time — no timer marks for this task\nTASK REPORT: usage — no session log found, so the tokens are not counted');
});

test('D13: the timer command prints the report for a notes folder and a named session log', () => {
  const r = spawnSync(process.execPath, [path.join(scripts, 'sanad-timer.mjs'), 'task-report', task('big'), '--transcript', transcript()], { encoding: 'utf8', windowsHide: true, env: { ...process.env } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^TASK REPORT: time — 60 min wall .* aim for a big task: 45 to 55 min of work/m);
  assert.match(r.stdout, /^TASK REPORT: usage — input 115 · /m);
});

test('D13: notes.mjs verdict --gate prints the task report', async () => {
  const { runVerdict } = await import('../scripts/notes.mjs');
  const notes = task('small');
  const report = path.join(fresh('reports'), 'review.md');
  fs.writeFileSync(report, ['RECOMMEND: PASS', '', 'NOTES (max 5):', 'END NOTES', ''].join('\n'));
  const cwd = fresh('cwd');
  const before = { dir: process.cwd(), projects: process.env.SANAD_PROJECTS_DIR };
  process.chdir(cwd);
  process.env.SANAD_PROJECTS_DIR = fresh('none');
  try {
    // 2026-12-12 (Codex review PR 110 F24): the report follows a gate that passed only, so every record the gate reads
    // passes here (a quick-lane review), as in pr2-codex-notes.test.mjs.
    const passing = async () => ({ top: cwd, base: 'origin/staging', tests: { ok: true, command: 'npm test' }, lines: { ok: true }, review: { ok: true, quick: 'go quick', quickBy: 'setting' }, proof: { ok: true } });
    let text = '';
    await runVerdict({ command: 'verdict', gate: true, notes, goals: '1', reports: report, gateRecords: passing, ready: async () => 0 }, (s) => { text += s; });
    assert.match(text, /^TASK REPORT: time — 60 min wall \(Sanad working 50, waiting for the owner 10\) .*aim for a small task: about 15 min of work \(shown, never a limit\)$/m);
    assert.match(text, /^TASK REPORT: usage — /m);
    // Without --notes (the gate line alone) there is no ready check and no task to keep the once-record in: no report
    // (Codex review PR 110 F24; `sanad.mjs end` always passes --notes).
    text = '';
    await runVerdict({ command: 'verdict', gate: true, goals: '1', reports: report, gateRecords: passing, ready: async () => 0 }, (s) => { text += s; });
    assert.doesNotMatch(text, /^TASK REPORT:/m);
  } finally {
    process.chdir(before.dir);
    if (before.projects === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = before.projects;
  }
});

// Review F10 (2026-12-12): a task that spans two sessions (a resume) was counted from one log. Every session log of the
// repository's project folder with a reply inside the task's time is summed now, a reply copied into both counts once,
// a log of another time counts nothing, and the line names how many logs were read and counted.
test('[F10] the report sums every session log of the repository with replies inside the task\'s time, and names the count', async () => {
  has('logsUsage');
  has('projectLogs');
  const projects = fresh('projects');
  const repo = fresh('repo');
  const folder = path.join(projects, path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  // The first session: two replies in the task's time. The resumed session: the copied m1, and one new reply. A third
  // session of another day: not counted.
  fs.writeFileSync(path.join(folder, 'first.jsonl'), [reply('10:05', 'm1', 'q1', { input_tokens: 10, output_tokens: 1 }), reply('10:20', 'm2', 'q2', { input_tokens: 20, output_tokens: 2 })].join('\n') + '\n');
  fs.writeFileSync(path.join(folder, 'resumed.jsonl'), [reply('10:05', 'm1', 'q1', { input_tokens: 10, output_tokens: 1 }), reply('10:45', 'm9', 'q9', { input_tokens: 300, output_tokens: 3 })].join('\n') + '\n');
  fs.writeFileSync(path.join(folder, 'other.jsonl'), JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T10:00:00.000Z', requestId: 'x', message: { id: 'mx', usage: { input_tokens: 5000, output_tokens: 5000 } } }) + '\n');
  const notes = task('small');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo }) + '\n');
  const keep = process.env.SANAD_PROJECTS_DIR;
  process.env.SANAD_PROJECTS_DIR = projects;
  try {
    const logs = await timer.projectLogs(repo);
    assert.equal(logs.length, 3, logs.join('\n'));
    const text = timer.taskReport(notes, { transcripts: logs });
    assert.match(text, /^TASK REPORT: usage — input 330 · output 6 · cache write 0 · cache read 0 tokens \(3 replies · 2 of 3 session logs read had replies inside the task's time\)$/m, text);
    // The timer command reads them too, from the notes folder's task.json.
    const r = spawnSync(process.execPath, [path.join(scripts, 'sanad-timer.mjs'), 'task-report', notes], { encoding: 'utf8', windowsHide: true, env: { ...process.env } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^TASK REPORT: usage — input 330 · .*2 of 3 session logs read/m);
  } finally {
    if (keep === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = keep;
  }
});
