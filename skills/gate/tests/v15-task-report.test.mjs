// 2026-12-15 (owner, 1.5.0 item 10): "The task report shows time per PR and for the whole task, with the owner's waiting
// time kept apart from Sanad's working time. The aims table gets a fourth size: small about 15 minutes, medium 25 to 30,
// medium in a risky area 45 to 55, big 45 to 55 per PR. Aims are reported, never enforced."
// 2026-12-15 (owner, 1.5.0 item 25): "Report the context used per stage in the task report."
// Every timer, notes folder and session log here is a fake one in a fresh temp folder; the state folder is a temp one too,
// so the real ~/.claude folder is never read. The minutes come from fixed timestamps (data), never from a measured wait.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as m from '../scripts/sanad-timer.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'sanad-timer.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-task-report-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
let n = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, `${name}-${++n}-`));
const T = (hhmm) => `2026-12-15T${hhmm}:00.000Z`;

// A timer of 80 minutes: plan 10, code 20, the owner's wait 10 (the hooks' idle mark), code 10, a pause for other work 5,
// code 5, a wait for a machine 5, review 15, then the end. Sanad working 60, waiting for the owner 10.
function task({ size = '', sizeRecord = null, split = null, ended = true } = {}) {
  const timer = fresh('timer');
  const rows = [
    `${T('10:00')}\tstep\tplan`,
    `${T('10:10')}\tstep\tcode`,
    `${T('10:30')}\twait\tidle: the session stopped (waiting for the user or helpers)`,
    `${T('10:40')}\tstep\tresumed: code`,
    `${T('10:50')}\twait\tpaused: other task (side)`,
    `${T('10:55')}\tstep\tresumed: code`,
    `${T('11:00')}\twait\tthe CI machine is busy`,
    `${T('11:05')}\tstep\treview`,
  ];
  if (ended) rows.push(`${T('11:20')}\tstep\tend`);
  fs.writeFileSync(path.join(timer, 'timer.tsv'), rows.join('\n') + '\n');
  const notes = fresh('notes');
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer + '\n');
  if (size) fs.writeFileSync(path.join(notes, 'size.txt'), size + '\n');
  if (sizeRecord) fs.writeFileSync(path.join(notes, 'size.json'), JSON.stringify(sizeRecord) + '\n');
  if (split) fs.writeFileSync(path.join(notes, 'split.json'), JSON.stringify(split) + '\n');
  return notes;
}
const reply = (time, id, usage) => JSON.stringify({ type: 'assistant', timestamp: T(time), requestId: 'q-' + id, message: { id, role: 'assistant', usage } });
// The session's context at a reply: input + cache write + cache read.
const ctx = (input, write, read) => ({ input_tokens: input, output_tokens: 7, cache_creation_input_tokens: write, cache_read_input_tokens: read });
// The main session log: a reply before the task (context 5,000), plan +1,000, code +3,000 (a reply written twice as it
// streamed counts once), a compaction in code (a drop adds nothing), code +2,000, review +500. A helper log with a large
// context beside it is not the session's context.
function sessionLog() {
  const dir = fresh('projects');
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, [
    reply('09:50', 'r0', ctx(10, 0, 4990)),
    reply('10:05', 'r1', ctx(10, 990, 5000)),
    reply('10:15', 'r2', ctx(10, 2990, 6000)),
    reply('10:16', 'r2', ctx(10, 2990, 6000)),
    reply('10:42', 'r3', ctx(2000, 0, 0)),
    reply('10:45', 'r4', ctx(10, 1990, 2000)),
    reply('11:10', 'r5', ctx(10, 490, 4000)),
  ].join('\n') + '\n');
  const helpers = path.join(dir, 'session', 'subagents');
  fs.mkdirSync(helpers, { recursive: true });
  fs.writeFileSync(path.join(helpers, 'agent-a.jsonl'), reply('10:20', 'h1', ctx(100000, 0, 0)) + '\n');
  return file;
}
const timeLine = (text) => text.split('\n').find((l) => l.startsWith('TASK REPORT: time — ')) || '';

test('[1.5.0 item 10] the aims table has four rows, shown and never a limit', () => {
  assert.equal(m.AIMS.small, 'about 15');
  assert.equal(m.AIMS.medium, '25 to 30');
  assert.equal(m.AIMS['medium-risky'], '45 to 55', 'the fourth row: a medium task in a risky area');
  assert.equal(m.AIMS.big, '45 to 55');
  assert.equal(typeof m.aimText, 'function', 'aimText is exported');
  assert.equal(m.aimText('small'), 'aim for a small task: about 15 min of work (shown, never a limit)');
  assert.equal(m.aimText('medium'), 'aim for a medium task: 25 to 30 min of work (shown, never a limit)');
  assert.equal(m.aimText('medium', { risky: true }), 'aim for a medium task in a risky area: 45 to 55 min of work (shown, never a limit)');
  assert.equal(m.aimText('big'), 'aim for a big task: 45 to 55 min of work per PR (shown, never a limit)');
  assert.equal(m.aimText('small', { risky: true }), 'aim for a small task: about 15 min of work (shown, never a limit)', 'only a medium task has a risky row');
  assert.equal(m.aimText(''), '');
});

test('[1.5.0 item 10] the whole-task line keeps the owner\'s waiting apart from Sanad\'s working time', () => {
  const text = m.taskReport(task({ size: 'small' }), { transcript: '' });
  assert.equal(timeLine(text), 'TASK REPORT: time — 80 min wall (Sanad working 60, waiting for the owner 10, paused for other work 5.0, other waits 5.0) · by stage (min): code 35 · review 15 · plan 10 · aim for a small task: about 15 min of work (shown, never a limit)', text);
  assert.doesNotMatch(text, /^TASK REPORT: PR /m, 'no split.json: no line per PR');
  // The waits are named by who is waited for.
  assert.equal(m.waitKind('idle: the session stopped (waiting for the user or helpers)'), 'waiting for the owner');
  assert.equal(m.waitKind('waiting for the user'), 'waiting for the owner');
  assert.equal(m.waitKind('paused: the owner\'s side request'), 'paused for other work');
  assert.equal(m.waitKind('MySQL was stopped'), 'other waits');
  // The work minutes the budget reads stay as they were: every wait is left out.
  assert.equal(m.workMinutes(fs.readFileSync(path.join(task(), 'timer-dir.txt'), 'utf8').trim()), 60);
});

test('[1.5.0 item 10] a medium task in a risky area shows the 45 to 55 aim only from the saved size record\'s risk list', () => {
  const risky = m.taskReport(task({ size: 'medium', sizeRecord: { tool: 'medium', saved: 'medium', risk: ['query'] } }), { transcript: '' });
  assert.match(timeLine(risky), / · aim for a medium task in a risky area: 45 to 55 min of work \(shown, never a limit\)$/, risky);
  for (const sizeRecord of [null, { tool: 'medium', saved: 'medium' }, { tool: 'medium', saved: 'medium', risk: [] }, { tool: 'big', saved: 'big', risk: ['schema'] }]) {
    const plain = m.taskReport(task({ size: 'medium', sizeRecord }), { transcript: '' });
    assert.match(timeLine(plain), / · aim for a medium task: 25 to 30 min of work \(shown, never a limit\)$/, JSON.stringify(sizeRecord) + '\n' + plain);
  }
  // Big: per PR. 80 minutes of a big task is over no limit: the report is printed the same way.
  const big = m.taskReport(task({ size: 'big' }), { transcript: '' });
  assert.match(timeLine(big), / · aim for a big task: 45 to 55 min of work per PR \(shown, never a limit\)$/, big);
  assert.doesNotMatch(big, /OVER|limit reached|stopped/i, big);
});

test('[1.5.0 item 10] a task split into PRs gets one line per PR, each with the owner\'s waiting apart; the whole line keeps the total', () => {
  const split = { prs: 2, current: 2, lines: { T1: 1, T2: 2 }, starts: { 1: T('10:00'), 2: T('10:45') } };
  const lines = m.taskReport(task({ size: 'big', split }), { transcript: '' }).split('\n');
  assert.match(lines[0], /^TASK REPORT: time — 80 min wall \(Sanad working 60, waiting for the owner 10, /, lines.join('\n'));
  assert.equal(lines[1], 'TASK REPORT: PR 1 of 2 — 45 min wall (Sanad working 35, waiting for the owner 10)', lines.join('\n'));
  assert.equal(lines[2], 'TASK REPORT: PR 2 of 2 — 35 min wall (Sanad working 25, waiting for the owner 0.0, paused for other work 5.0, other waits 5.0)', lines.join('\n'));
  // A task not ended yet: the last PR runs until now, and says so.
  const open = m.taskReport(task({ split, ended: false }), { transcript: '', now: new Date(T('11:30')) });
  assert.match(open, /^TASK REPORT: PR 2 of 2 — 45 min wall \(Sanad working 35, waiting for the owner 0\.0, paused for other work 5\.0, other waits 5\.0\) so far$/m, open);
  // A split.json with no start time read: one line says the time per PR is not shown.
  const none = m.taskReport(task({ split: { prs: 3, current: 1, lines: {} } }), { transcript: '' });
  assert.match(none, /^TASK REPORT: PRs — the task is split into 3 PRs; no PR start time is saved, so the time per PR is not shown$/m, none);
});

test('[1.5.0 item 25] the report shows the context each stage added, from the main session log only', () => {
  const text = m.taskReport(task({ size: 'medium' }), { transcript: sessionLog() });
  assert.match(text, /^TASK REPORT: usage — /m, text);
  assert.match(text, /^TASK REPORT: context by stage \(tokens the stage added to the session's context\) — code 5,000 · review 500 · plan 1,000 · largest context 9,000$/m, text);
  // The same with the repository's session logs (the transcripts list) beside this session's own log: the context is read
  // from the own log only (2026-12-16, family 15, round 2), another log never adds to it.
  const other = path.join(fresh('projects'), 'other.jsonl');
  fs.writeFileSync(other, JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T10:00:00.000Z', requestId: 'x', message: { id: 'mx', usage: ctx(90000, 0, 0) } }) + '\n');
  const log = sessionLog();
  const many = m.taskReport(task(), { transcript: log, transcripts: [log, other] });
  assert.match(many, /^TASK REPORT: context by stage \(tokens the stage added to the session's context\) — code 5,000 · review 500 · plan 1,000 · largest context 9,000$/m, many);
});

test('[1.5.0 item 25] a stage with no reply in its time is "not read", never 0; no log says so', () => {
  const timer = fresh('timer');
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [`${T('10:00')}\tstep\tplan`, `${T('10:10')}\tstep\tcode`, `${T('10:40')}\tstep\tend`].join('\n') + '\n');
  const file = path.join(fresh('projects'), 'session.jsonl');
  fs.writeFileSync(file, reply('10:20', 'c1', ctx(10, 1500, 0)) + '\n');
  const text = m.taskReport(timer, { transcript: file });
  assert.match(text, /^TASK REPORT: context by stage \(tokens the stage added to the session's context\) — code 1,510 · plan not read · largest context 1,510$/m, text);
  const noLog = m.taskReport(timer, { transcript: '' });
  assert.match(noLog, /^TASK REPORT: context by stage — not read: no session log found$/m, noLog);
  assert.doesNotMatch(noLog, /plan 0\b|code 0\b/, noLog);
});

test('[1.5.0 items 10 and 25] the timer command prints the PR lines and the context line', () => {
  const split = { prs: 2, current: 2, lines: { T1: 1, T2: 2 }, starts: { 1: T('10:00'), 2: T('10:45') } };
  // Codex re-check (family 23): on a split task the size is the current PR's own record (size-pr2.json), never size.txt;
  // the split is a whole map (every PR a ticket line of lines.md), as split.mjs reads it.
  const notes = task({ size: 'small', split });
  fs.writeFileSync(path.join(notes, 'lines.md'), '# Lines\n\nT1. Fix the title\nT2. Show it once\n');
  fs.writeFileSync(path.join(notes, 'size-pr2.json'), JSON.stringify({ pr: 2, saved: 'big' }) + '\n');
  const r = spawnSync(process.execPath, [script, 'task-report', notes, '--transcript', sessionLog()], { encoding: 'utf8', windowsHide: true, env: { ...process.env } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^TASK REPORT: time — 80 min wall \(Sanad working 60, waiting for the owner 10, .* aim for a big task: 45 to 55 min of work per PR/m, r.stdout);
  assert.match(r.stdout, /^TASK REPORT: PR 1 of 2 — 45 min wall \(Sanad working 35, waiting for the owner 10\)$/m, r.stdout);
  assert.match(r.stdout, /^TASK REPORT: context by stage .* code 5,000 /m, r.stdout);
});
