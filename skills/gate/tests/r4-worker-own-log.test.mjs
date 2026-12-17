// Round 4 (PR 114, sanad-timer.mjs workerLines): the task report's worker lines read every session log of the repository
// (projectLogs), so another session's reviewer launches inside this task's time were counted as this task's. They come
// from this session's own log only now, as the context line does (--transcript, or the log named after
// CLAUDE_CODE_SESSION_ID); with no own log named, the launched workers are "not known" and the proofs (their own records)
// still show. Every timer, notes folder and session log here is a fake one in a fresh temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as m from '../scripts/sanad-timer.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r4-worker-own-log-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const T = (hhmm) => `2026-12-15T${hhmm}:00.000Z`;
const launch = (time, id) => JSON.stringify({ type: 'assistant', timestamp: T(time), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: 'sanad:independent-reviewer', prompt: 'You are the independent reviewer — read the brief.' } }] } });
const result = (time, id) => JSON.stringify({ type: 'user', timestamp: T(time), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'report' }] }, toolUseResult: { status: 'completed', agentId: 'ag-' + id } });
const withSession = (row, id) => JSON.stringify({ ...JSON.parse(row), sessionId: id });
const edit = (time) => JSON.stringify({ type: 'assistant', timestamp: T(time), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'ed-' + time, name: 'Edit', input: { file_path: '/x/a.mjs', old_string: 'a', new_string: 'b' } }] } });
/** A task from 10:00 to 11:30 of a fresh repository; `notes` and `repo`. */
let tasks = 0;
function task() {
  const timer = fs.mkdtempSync(path.join(root, 'timer-'));
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [`${T('10:00')}\tstep\tplan`, `${T('10:10')}\tstep\tcode`, `${T('11:30')}\tstep\tend`].join('\n') + '\n');
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const repo = path.join(root, `repo-${++tasks}`);
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer + '\n');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo, startedAt: T('10:00') }) + '\n');
  return { notes, repo };
}
const rows = (text) => text.split('\n').filter((l) => /^TASK REPORT: (?:stage workers|ran in sequence) — /.test(l));

test('round 4: the worker lines count this session\'s own launches, never another session\'s in the same repository', () => {
  const timer = fs.mkdtempSync(path.join(root, 'timer-'));
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [`${T('10:00')}\tstep\tplan`, `${T('10:10')}\tstep\tcode`, `${T('11:30')}\tstep\tend`].join('\n') + '\n');
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer + '\n');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo: path.join(root, 'repo'), startedAt: T('10:00') }) + '\n');
  const logs = fs.mkdtempSync(path.join(root, 'projects-'));
  const a = path.join(logs, 'a.jsonl'), b = path.join(logs, 'b.jsonl');
  // This session: one reviewer. Another session of the repository: two reviewers, one after another, in this task's time.
  fs.writeFileSync(a, [launch('10:20', 'a1'), result('10:25', 'a1')].join('\n') + '\n');
  fs.writeFileSync(b, [launch('10:20', 'b1'), result('10:22', 'b1'), launch('10:23', 'b2'), result('10:40', 'b2')].join('\n') + '\n');
  const OWN = ['TASK REPORT: stage workers — reviewers: 1 worker, alone, 5.0 min wall'];
  assert.deepEqual(rows(m.taskReport(notes, { transcript: a, transcripts: [a, b] })), OWN);
  const was = process.env.CLAUDE_CODE_SESSION_ID;
  try {
    // The log named after this session's id is its own.
    process.env.CLAUDE_CODE_SESSION_ID = 'a';
    assert.deepEqual(rows(m.taskReport(notes, { transcripts: [a, b] })), OWN);
    // No own log named: not known, never a count from the repository's logs.
    process.env.CLAUDE_CODE_SESSION_ID = 'not-one-of-them';
    assert.deepEqual(rows(m.taskReport(notes, { transcripts: [a, b] })), ['TASK REPORT: stage workers — experts, reviewers, note checkers: not known: this session\'s own log is not named']);
  } finally { if (was === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = was; }
});

// Codex re-check (D1): a named log whose own entries say it is another session's (their sessionId, Claude Code writes it on
// every entry) is not this session's log while this session's id is known: its launches are not counted.
test('round 4: a named log of another session is not counted while this session\'s id says otherwise', () => {
  const { notes } = task();
  const logs = fs.mkdtempSync(path.join(root, 'projects-'));
  const b = path.join(logs, 'b.jsonl');
  fs.writeFileSync(b, [launch('10:20', 'b1'), result('10:22', 'b1'), launch('10:23', 'b2'), result('10:40', 'b2')].map((r) => withSession(r, 'b')).join('\n') + '\n');
  const was = process.env.CLAUDE_CODE_SESSION_ID;
  try {
    process.env.CLAUDE_CODE_SESSION_ID = 'a';
    assert.deepEqual(rows(m.taskReport(notes, { transcript: b })), ['TASK REPORT: stage workers — experts, reviewers, note checkers: not known: the log named is another session\'s']);
    // The same log is counted in its own session.
    process.env.CLAUDE_CODE_SESSION_ID = 'b';
    assert.deepEqual(rows(m.taskReport(notes, { transcript: b })), ['TASK REPORT: stage workers — reviewers: 2 workers, one after another, 20 min wall', 'TASK REPORT: ran in sequence — reviewers: started one after another']);
  } finally { if (was === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = was; }
});

// Codex re-check (D2): with no own log named, the proofs (their own run records) still split into rounds at the edits
// between them, as before this round; two rounds are never merged into one blamed on the lock.
test('round 4: with no own log named, proofs separated by an edit stay separate rounds', () => {
  const { notes, repo } = task();
  const dir = path.join(process.env.SANAD_STATE_DIR, 'proof', 'runs');
  fs.mkdirSync(dir, { recursive: true });
  for (const [i, [from, to]] of [['11:00', '11:03'], ['11:20', '11:22']].entries()) {
    fs.writeFileSync(path.join(dir, `${Date.parse(T(from))}-r4-${i}.json`), JSON.stringify({ v: 1, argv: ['--repo', repo, '--then-green'], cwd: repo, startedAt: T(from), endedAt: T(to), exit: 0, green: 'passed' }) + '\n');
  }
  const logs = fs.mkdtempSync(path.join(root, 'projects-'));
  const c = path.join(logs, 'c.jsonl');
  fs.writeFileSync(c, edit('11:10') + '\n');
  const was = process.env.CLAUDE_CODE_SESSION_ID;
  try {
    process.env.CLAUDE_CODE_SESSION_ID = 'not-one-of-them';
    const got = rows(m.taskReport(notes, { transcripts: [c] }));
    assert.ok(got.includes('TASK REPORT: stage workers — proofs round 1: 1 worker, alone, 3.0 min wall'), got.join('\n'));
    assert.ok(got.includes('TASK REPORT: stage workers — proofs round 2: 1 worker, alone, 2.0 min wall'), got.join('\n'));
    assert.equal(got.some((l) => /ran in sequence — proofs/.test(l)), false, got.join('\n'));
  } finally { if (was === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = was; }
});
