// 2026-12-12 (owner, PR 2 FAST PATH item 13, D13): one TASK REPORT per task — the wall time by stage the timer already
// tracks, and the account usage summed from the session log (message.usage: input, output, cache write, cache read).
// The gate (`notes.mjs verdict --gate`) prints it. Every log here is a fake one in a temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sessionUsage, taskReport } from '../scripts/sanad-timer.mjs';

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
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.match(lines[0], /^TASK REPORT: time — 60 min wall \(work 50, waiting 10\) · by stage \(min\): /);
  for (const part of ['code 20', 'review 20', 'plan 10', 'waiting 10']) assert.ok(lines[0].includes(part), part + ' in ' + lines[0]);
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
    let text = '';
    await runVerdict({ command: 'verdict', gate: true, notes, goals: '1', reports: report, gateRecords: async () => ({ top: cwd }), ready: async () => 0 }, (s) => { text += s; });
    assert.match(text, /^TASK REPORT: time — 60 min wall \(work 50, waiting 10\) .*aim for a small task: about 15 min of work \(shown, never a limit\)$/m);
    assert.match(text, /^TASK REPORT: usage — /m);
    // Without --notes (the gate line alone) it is printed too.
    text = '';
    await runVerdict({ command: 'verdict', gate: true, goals: '1', reports: report, gateRecords: async () => ({}) }, (s) => { text += s; });
    assert.match(text, /^TASK REPORT: time — no timer marks for this task$/m);
  } finally {
    process.chdir(before.dir);
    if (before.projects === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = before.projects;
  }
});
