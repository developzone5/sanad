// 2026-12-15 (owner, 1.5.0 item 30): "Nothing in Sanad guarantees or shows that independent workers run together. Rule: in
// every stage whose workers do not depend on each other (experts, reviewers, note checkers, proofs), all of them start at
// the same time. The task report shows, per stage, how many workers ran, whether they ran together, and the stage's wall
// time. A stage that ran one after another is named in one line with its reason."
// Owner's clarification: reviewers, experts and note checkers always start together (not heavy on this PC); proofs run
// together only inside the core limit, so on one PC proofs one after another under the heavy-job lock are named with that
// reason, not as a fault.
// Every timer, notes folder, session log and proof record here is a fake one in a fresh temp folder; the state folder is a
// temp one too, so the real ~/.claude folder is never read. The minutes come from fixed timestamps (data).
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
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-stage-workers-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
let n = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, `${name}-${++n}-`));
const T = (hhmm) => `2026-12-15T${hhmm}:00.000Z`;

// A task from 10:00 to 11:30; its notes folder names its repository (a fresh name per case, so no other case's proof
// record matches it).
function task({ secondPc = false } = {}) {
  const timer = fresh('timer');
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [`${T('10:00')}\tstep\tplan`, `${T('10:10')}\tstep\tcode`, `${T('11:30')}\tstep\tend`].join('\n') + '\n');
  const notes = fresh('notes');
  const repo = path.join(root, `repo${n}x`);
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer + '\n');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo, startedAt: T('10:00') }) + '\n');
  if (secondPc) fs.writeFileSync(path.join(notes, 'second-pc.json'), JSON.stringify({ version: 1, startedAt: T('10:00'), words: 'run the proofs on the second PC' }) + '\n');
  return { notes, repo };
}
// A red-proof run record of the repository (run-record.mjs keepRunRecord's shape).
let proofs = 0;
function proof(repo, from, to, placed = '') {
  const dir = path.join(process.env.SANAD_STATE_DIR, 'proof', 'runs');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${Date.parse(T(from))}-${++proofs}.json`), JSON.stringify({ v: 1, argv: ['--repo', repo, '--then-green'], cwd: repo, startedAt: T(from), endedAt: T(to), exit: 0, green: 'passed', ...(placed ? { placed } : {}) }) + '\n');
}
const launch = (time, id, input) => JSON.stringify({ type: 'assistant', timestamp: T(time), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input }] } });
const result = (time, id, toolUseResult = { status: 'completed', agentId: 'ag-' + id }) => JSON.stringify({ type: 'user', timestamp: T(time), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'report' }] }, toolUseResult });
const notice = (time, inner) => JSON.stringify({ type: 'attachment', timestamp: T(time), attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: `<task-notification>\n${inner}\n<status>completed</status>\n<summary>Agent finished</summary>\n</task-notification>` } });
const edit = (time) => JSON.stringify({ type: 'assistant', timestamp: T(time), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'ed-' + time, name: 'Edit', input: { file_path: '/x/a.mjs', old_string: 'a', new_string: 'b' } }] } });
const expert = (seat) => ({ subagent_type: 'sanad:braintrust-expert', prompt: `Seat: ${seat}. Read the pack.` });
const reviewer = { subagent_type: 'sanad:independent-reviewer', prompt: 'You are the independent reviewer — FRESH EYES. Read the brief.' };
const noteCheck = { subagent_type: 'sanad:note-checker', prompt: 'Seat: Note check. Read the brief.' };

// Experts together; reviewers one after another; note checkers together in the background; an edit; a re-check alone.
// Not counted: a worker launch (no marker) and an expert launched before the task.
function sessionLog() {
  const file = path.join(fresh('projects'), 'session.jsonl');
  fs.writeFileSync(file, [
    launch('09:00', 'old', expert('Skeptic')), result('09:05', 'old'),
    launch('10:01', 'e1', expert('Skeptic')), launch('10:01', 'e2', expert('Architect')),
    result('10:05', 'e1'), result('10:06', 'e2'),
    launch('10:12', 'w1', { subagent_type: 'sanad:sonnet-worker', prompt: 'Run the test file.' }), result('10:40', 'w1'),
    launch('10:20', 'r1', reviewer), result('10:25', 'r1'),
    launch('10:26', 'r2', reviewer), result('10:30', 'r2'),
    launch('10:31', 'n1', noteCheck), launch('10:31', 'n2', noteCheck),
    result('10:31', 'n1', { status: 'async_launched', agentId: 'agent-n1' }), result('10:31', 'n2', { status: 'async_launched', agentId: 'agent-n2' }),
    notice('10:40', '<task-id>agent-n1</task-id>'), notice('10:42', '<task-id>other</task-id>\n<tool-use-id>n2</tool-use-id>'),
    edit('10:45'),
    launch('10:50', 'r3', reviewer), result('10:55', 'r3'),
  ].join('\n') + '\n');
  return file;
}
const workerRows = (text) => text.split('\n').filter((l) => /^TASK REPORT: (?:stage workers|ran in sequence) — /.test(l));

test('[1.5.0 item 30] the marker of each stage is a certain one; other launches are not counted', () => {
  assert.equal(typeof m.workerStage, 'function', 'workerStage is exported');
  assert.equal(m.workerStage(reviewer), 'reviewers');
  assert.equal(m.workerStage(noteCheck), 'note checkers');
  assert.equal(m.workerStage(expert('Skeptic')), 'experts');
  assert.equal(m.workerStage({ subagent_type: 'braintrust-expert-sonnet', prompt: 'Seat: Database.' }), 'experts', 'the bare type counts too');
  assert.equal(m.workerStage({ subagent_type: 'sanad:sonnet-worker', prompt: 'Run it.' }), '');
  assert.equal(m.workerStage({ subagent_type: 'sanad:routing-boss', prompt: 'Judge the panel.' }), '', 'the boss is no panel worker');
  assert.equal(m.workerStage({ subagent_type: 'sanad:second-look', prompt: 'Seat: Second look.' }), '');
});

test('[1.5.0 item 30] the report shows per stage the workers, together or not and the wall time, and names a stage that ran in sequence', () => {
  const { notes, repo } = task();
  proof(repo, '11:00', '11:05');
  proof(repo, '11:06', '11:10');
  proof(repo, '09:00', '09:05');   // before the task: not counted
  const text = m.taskReport(notes, { transcript: sessionLog() });
  assert.deepEqual(workerRows(text), [
    'TASK REPORT: stage workers — experts: 2 workers, together, 5.0 min wall',
    'TASK REPORT: stage workers — reviewers round 1: 2 workers, one after another, 10 min wall',
    'TASK REPORT: stage workers — note checkers: 2 workers, together, 11 min wall',
    'TASK REPORT: stage workers — reviewers round 2: 1 worker, alone, 5.0 min wall',
    'TASK REPORT: stage workers — proofs: 2 workers, one after another, 10 min wall',
    'TASK REPORT: ran in sequence — reviewers round 1: started one after another',
    'TASK REPORT: ran in sequence — proofs: the heavy-job lock: one at a time on this PC',
  ], text);
  // A stage that ran together gets no such line.
  assert.doesNotMatch(text, /^TASK REPORT: ran in sequence — (?:experts|note checkers)/m, text);
  // The earlier lines of the report stay first.
  assert.match(text.split('\n')[0], /^TASK REPORT: time — /, text);
});

test('[1.5.0 item 30] proofs together get no sequence line; with the second PC asked for, proofs one after another are not the lock', () => {
  const one = task();
  proof(one.repo, '11:00', '11:05');
  proof(one.repo, '11:01', '11:04');
  const together = m.taskReport(one.notes, { transcript: '' });
  assert.match(together, /^TASK REPORT: stage workers — proofs: 2 workers, together, 5\.0 min wall$/m, together);
  assert.doesNotMatch(together, /^TASK REPORT: ran in sequence/m, together);
  const two = task({ secondPc: true });
  proof(two.repo, '11:00', '11:05');
  proof(two.repo, '11:06', '11:10');
  const apart = m.taskReport(two.notes, { transcript: '' });
  assert.match(apart, /^TASK REPORT: ran in sequence — proofs: started one after another$/m, apart);
});

// 2026-12-16 (PR 114 family 41, Codex P7): a bot session sends its proofs to the second PC by the owner's standing
// setting, with no second-pc.json in the task's notes. Each run record's own `placed` (written by the tool that ran it)
// says where it went: proofs one after another that the records place on the second PC are not "one at a time on this
// PC"; proofs the records place on this PC are, even when the second PC was asked for.
test('[family 41] proofs one after another: the run records\' own place decides whether the reason is this PC\'s lock', () => {
  const bot = task();
  proof(bot.repo, '11:00', '11:05', 'pc2 — pc2 is not busy (CPU 30%)');
  proof(bot.repo, '11:06', '11:10', 'pc2 — pc2 is not busy (CPU 20%)');
  const there = m.taskReport(bot.notes, { transcript: '' });
  assert.match(there, /^TASK REPORT: stage workers — proofs: 2 workers, one after another, 10 min wall$/m, there);
  assert.doesNotMatch(there, /one at a time on this PC/, there);
  assert.match(there, /^TASK REPORT: ran in sequence — proofs: started one after another$/m, there);
  assert.match(there, /^TASK REPORT: where runs went — 1 × proof on pc2 — pc2 is not busy \(CPU 30%\); 1 × proof on pc2 — /m, there);
  // One of the two ran here: not every proof waited for this PC's lock.
  const mixed = task();
  proof(mixed.repo, '11:00', '11:05', 'this PC — pc2 does not answer; this PC has room');
  proof(mixed.repo, '11:06', '11:10', 'pc2 — pc2 is not busy (CPU 20%)');
  assert.match(m.taskReport(mixed.notes, { transcript: '' }), /^TASK REPORT: ran in sequence — proofs: started one after another$/m);
  // The second PC was asked for, but both records place the proofs on this PC: they took this PC's lock.
  const here = task({ secondPc: true });
  proof(here.repo, '11:00', '11:05', 'this PC — pc2 does not answer; this PC has room');
  proof(here.repo, '11:06', '11:10', 'this PC — pc2 is busy (CPU 95%); this PC has room');
  assert.match(m.taskReport(here.notes, { transcript: '' }), /^TASK REPORT: ran in sequence — proofs: the heavy-job lock: one at a time on this PC$/m);
});

test('[1.5.0 item 30] the together rule: every worker started before the first finished; a worker with no result is named', () => {
  assert.equal(typeof m.roundFacts, 'function', 'roundFacts is exported');
  const at = (hhmm) => Date.parse(T(hhmm));
  assert.equal(m.roundFacts([{ at: at('10:00'), end: at('10:05') }, { at: at('10:04'), end: at('10:09') }]).together, true);
  assert.equal(m.roundFacts([{ at: at('10:00'), end: at('10:05') }, { at: at('10:05'), end: at('10:09') }]).together, false, 'started as the first finished');
  assert.deepEqual(m.roundFacts([{ at: at('10:00'), end: NaN }, { at: at('10:01'), end: at('10:09') }]), { count: 2, together: true, from: at('10:00'), to: at('10:09'), open: 1 });
  // Rounds split at an edit between two starts only.
  const rounds = m.stageRounds([{ at: at('10:00') }, { at: at('10:02') }, { at: at('10:10') }], [at('10:05')]);
  assert.deepEqual(rounds.map((r) => r.length), [2, 1]);
  // A log with a launch and no result yet.
  const file = path.join(fresh('projects'), 'open.jsonl');
  fs.writeFileSync(file, [launch('10:20', 'r1', reviewer), launch('10:20', 'r2', reviewer), result('10:30', 'r1')].join('\n') + '\n');
  const { notes } = task();
  const text = m.taskReport(notes, { transcript: file });
  assert.match(text, /^TASK REPORT: stage workers — reviewers: 2 workers, together, 10 min wall \(1 without a result\)$/m, text);
});

test('[1.5.0 item 30] no counted worker: no worker line; the timer command prints the lines', () => {
  const { notes, repo } = task();
  const quiet = m.taskReport(notes, { transcript: '' });
  assert.deepEqual(workerRows(quiet), [], quiet);
  proof(repo, '11:00', '11:05');
  proof(repo, '11:06', '11:10');
  const r = spawnSync(process.execPath, [script, 'task-report', notes, '--transcript', sessionLog()], { encoding: 'utf8', windowsHide: true, env: { ...process.env } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^TASK REPORT: stage workers — experts: 2 workers, together, 5\.0 min wall$/m, r.stdout);
  assert.match(r.stdout, /^TASK REPORT: ran in sequence — proofs: the heavy-job lock: one at a time on this PC$/m, r.stdout);
});
