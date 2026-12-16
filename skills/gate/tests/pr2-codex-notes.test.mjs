// 2026-12-12 (Codex review PR 110, findings F6, F7, F8, F9, F24): the owner's short words and the task report.
// D5: a short reply ("go", "yes", "ok", "keep") counts only as the owner's whole NEWEST reply, typed after the note it
// answers; an open reviewer note still needs 8 characters on every path; an unreadable session log is a refusal; the
// TASK REPORT is printed once per task, after a gate that passed. Every log and folder here is a fake one in a temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as notesLib from '../scripts/notes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const notesScript = path.join(here, '..', 'scripts', 'notes.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-codex-notes-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects') };
delete env.CLAUDE_CODE_SESSION_ID;
let made = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++made) + '-'));
const run = (cwd, args) => spawnSync(process.execPath, [notesScript, ...args], { cwd, encoding: 'utf8', windowsHide: true, env });

// Session log rows in the shapes the scanner reads (as notes.test.mjs writes them).
const at = (n) => new Date(Date.UTC(2026, 11, 12, 9, 0, 0) + n * 1000).toISOString();
const msg = (role, content, n, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(n), ...rest });
const call = (id, name, input, n) => msg('assistant', [{ type: 'tool_use', id, name, input }], n);
const result = (id, content, n) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], n);
const say = (text, n) => msg('assistant', [{ type: 'text', text }], n);
const userSays = (text, n) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(n), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + n });
const askCall = (id, question, n) => call(id, 'AskUserQuestion', { questions: [{ question, header: 'Size', options: [{ label: 'yes', description: 'y' }, { label: 'no', description: 'n' }], multiSelect: false }] }, n);
const session = (entries) => {
  const file = path.join(fresh('log'), 'session.jsonl');
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return file;
};

test('[codex 110 F6] an older dialog "yes" does not count when the newest typed message says "wait, not yet"', () => {
  const dialog = [userSays('make it smaller?', 1), askCall('q1', 'Size it down?', 2), result('q1', 'User has answered your questions: "Size it down?"="yes". You can now continue.', 3)];
  // Control: the dialog answer is the newest reply, so it counts.
  assert.equal(notesLib.ownerTyped('yes', { transcript: session(dialog) }), true, 'the newest reply, a dialog answer');
  // The finding: a newer typed message refuses; the earlier dialog answer does not override it.
  assert.equal(notesLib.ownerTyped('yes', { transcript: session([...dialog, userSays('wait, not yet', 4)]) }), false);
  // A size reduction with those words is refused (shortWordsRefusal reads the same rule).
  assert.match(notesLib.shortWordsRefusal('yes', { transcript: session([...dialog, userSays('wait, not yet', 4)]) }), /is under 8 characters/);
});

test('[codex 110 F7] an open reviewer note in report files is not closed by "ok": 8 characters on every path', () => {
  const cwd = fresh('cwd');
  const report = path.join(fresh('reports'), 'review.md');
  fs.writeFileSync(report, ['RECOMMEND: FAIL', '', 'NOTES (max 5):', 'Bug | src/a.ts:2 | an empty title is saved | the row has no title', 'END NOTES', ''].join('\n'));
  const short = run(cwd, ['answer', '--reports', report, '--user', 'N1', '--words', 'ok']);
  assert.equal(short.status, 1, short.stdout + short.stderr);
  assert.doesNotMatch(short.stdout, /NOTE 1: user/);
  assert.match(short.stderr, /^STILL OPEN: NOTE 1 — a one-word reply cannot close an open reviewer note/m);
  // 2026-12-16 (Codex review PR 113, family 28, G1): with report files and no session log the owner's words cannot be
  // checked, so a sentence closes no note on this path either: NOT SURE, the note stays open (was: the sentence closed it).
  const long = run(cwd, ['answer', '--reports', report, '--user', 'N1', '--words', 'leave the empty title as it is']);
  assert.equal(long.status, 1, long.stdout + long.stderr);
  assert.doesNotMatch(long.stdout, /NOTE 1: user/);
  assert.match(long.stderr, /^STILL OPEN: NOTE 1 — NOT SURE — no session log shows that the owner typed these words/m);
});

test('[codex 110 F8] decide --kind outside with an unreadable session log is refused and writes no decision', () => {
  const cwd = fresh('cwd');
  const notes = fresh('notes');
  // 2026-12-16 (Codex review PR 113, family 28): "yes" counts only as the owner's plain yes to Sanad's saved yes/no
  // question, read from the session log; the question is saved here, so the refusal is the unreadable log: NOT SURE.
  const asked = run(cwd, ['ask-yn', '--question', 'Put the slow export on the backlog?', '--notes', notes]);
  assert.equal(asked.status, 0, asked.stdout + asked.stderr);
  const r = run(cwd, ['decide', '--kind', 'outside', '--words', 'yes', '--notes', notes, '--transcript', path.join(root, 'missing.jsonl')]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^REFUSED: these words are not in any message the owner typed in this session as his plain yes to Sanad's own saved yes\/no question \(no session log of the owner's messages can be read\): yes$/m);
  assert.match(r.stderr, /^NOT SURE: ask the owner once more/m);
  assert.equal(notesLib.readYesNo(notes).answers.length, 0, 'no answer recorded');
  assert.doesNotMatch(r.stdout, /^DECIDED:/m);
  assert.doesNotMatch(r.stdout, /^BACKLOG:/m);
  assert.equal(fs.existsSync(path.join(notes, 'decisions.json')), false, 'no decision record');
});

test('[codex 110 F9] a short answer typed before the note appeared does not answer it', () => {
  const note = 'Gap — src/b.ts:3 — a padded role name is saved as it is';
  const before = session([userSays('yes', 1), say('NOTES: ' + note, 2)]);
  assert.equal(notesLib.ownerTyped('yes', { transcript: before }, [note]), false, 'typed before the note');
  // Control: the same answer typed after the note counts.
  const after = session([say('NOTES: ' + note, 1), userSays('yes', 2)]);
  assert.equal(notesLib.ownerTyped('yes', { transcript: after }, [note]), true, 'typed after the note');
});

// A timer of one hour that the notes folder points to (as pr2-notes-task-report.test.mjs builds it).
function task() {
  const T = (hhmm) => `2026-12-12T${hhmm}:00.000Z`;
  const timer = fresh('timer');
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [`${T('10:00')}\tstep\tplan`, `${T('10:30')}\tstep\treview`, `${T('11:00')}\tstep\tend`].join('\n') + '\n');
  const notes = fresh('notes');
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer + '\n');
  return notes;
}

test('[codex 110 F24] the TASK REPORT is printed once per task, only after a gate that passed, across separate runs', async () => {
  const notes = task();
  const report = path.join(fresh('reports'), 'review.md');
  fs.writeFileSync(report, ['RECOMMEND: PASS', '', 'NOTES (max 5):', 'END NOTES', ''].join('\n'));
  const cwd = fresh('cwd');
  // Every record the gate reads is passing (a quick-lane review); only the ready list differs between the runs.
  const records = async () => ({ top: cwd, base: 'origin/staging', tests: { ok: true, command: 'npm test' }, lines: { ok: true }, review: { ok: true, quick: 'go quick', quickBy: 'setting' }, proof: { ok: true } });
  const keep = { dir: process.cwd(), projects: process.env.SANAD_PROJECTS_DIR };
  process.chdir(cwd);
  process.env.SANAD_PROJECTS_DIR = fresh('projects');
  const gate = async (readyCode) => {
    let text = '';
    const code = await notesLib.runVerdict({ command: 'verdict', gate: true, notes, goals: '1', reports: report, gateRecords: records,
      ready: async (_, print) => { if (readyCode) print('READY: no — a check is missing'); return readyCode; } }, (s) => { text += s; });
    return { code, text };
  };
  try {
    // 1. Incomplete evidence: the gate fails, and no report is printed.
    const first = await gate(1);
    assert.equal(first.code, 1, first.text);
    assert.doesNotMatch(first.text, /TASK REPORT:/, first.text);
    // 2. The missing check is done: the gate passes and prints the report once.
    const second = await gate(0);
    assert.equal(second.code, 0, second.text);
    assert.equal(second.text.match(/^TASK REPORT: time — /gm)?.length, 1, second.text);
    assert.ok(fs.existsSync(path.join(notes, 'task-report.json')), 'the record is in the notes folder');
    // 3. A later run of end (a separate process in real use): no second report; one line says it was printed (end reads it).
    const third = await gate(0);
    assert.equal(third.code, 0, third.text);
    assert.doesNotMatch(third.text, /^TASK REPORT: (?:time|usage) — /m, third.text);
    assert.match(third.text, /^TASK REPORT: printed once already for this task \(.+\): not printed again$/m);
  } finally {
    process.chdir(keep.dir);
    if (keep.projects === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = keep.projects;
  }
});
