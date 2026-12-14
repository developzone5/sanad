// 2026-12-12 (Codex re-check of PR 110, F9 and N18): a note of short columns only still needs the owner's short answer
// after it; an empty or broken task-report record left by a stopped run never hides the report. Every log and folder
// here is a fake one in a temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as notesLib from '../scripts/notes.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r2-notes-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
let made = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++made) + '-'));

// Session log rows in the shapes the scanner reads (as pr2-codex-notes.test.mjs writes them).
const at = (n) => new Date(Date.UTC(2026, 11, 12, 9, 0, 0) + n * 1000).toISOString();
const say = (text, n) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at(n) });
const userSays = (text, n) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(n), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + n });
const session = (entries) => {
  const file = path.join(fresh('log'), 'session.jsonl');
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e) + '\n').join(''));
  return file;
};

test('[codex 110 F9] a note of short columns only ("Gap | a.js:6 | null input | crashes"): an earlier "yes" does not answer it', () => {
  assert.equal(typeof notesLib.ownerTyped, 'function');
  // The note as the list holds it (the scanner joins the columns with " — "); the report row as the reviewer wrote it.
  const note = 'Gap — a.js:6 — null input — crashes';
  for (const report of ['NOTES (max 5):\nGap | a.js:6 | null input | crashes\nEND NOTES', 'NOTES: ' + note]) {
    const before = session([userSays('yes', 1), say(report, 2)]);
    assert.equal(notesLib.ownerTyped('yes', { transcript: before }, [note]), false, `typed before the note (${report.split('\n')[1] || report})`);
    // Control: the same answer typed after the note counts.
    const after = session([say(report, 1), userSays('yes', 2)]);
    assert.equal(notesLib.ownerTyped('yes', { transcript: after }, [note]), true, 'typed after the note');
  }
});

// A timer of one hour that the notes folder points to (as pr2-codex-notes.test.mjs builds it).
function task() {
  const T = (hhmm) => `2026-12-12T${hhmm}:00.000Z`;
  const timer = fresh('timer');
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [`${T('10:00')}\tstep\tplan`, `${T('10:30')}\tstep\treview`, `${T('11:00')}\tstep\tend`].join('\n') + '\n');
  const notes = fresh('notes');
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer + '\n');
  return notes;
}

test('[r2 110 N18] an empty or broken task-report.json left by a stopped run does not hide the report; a saved one still does', async () => {
  assert.equal(typeof notesLib.runVerdict, 'function');
  const report = path.join(fresh('reports'), 'review.md');
  fs.writeFileSync(report, ['RECOMMEND: PASS', '', 'NOTES (max 5):', 'END NOTES', ''].join('\n'));
  const cwd = fresh('cwd');
  const records = async () => ({ top: cwd, base: 'origin/staging', tests: { ok: true, command: 'npm test' }, lines: { ok: true }, review: { ok: true, quick: 'go quick', quickBy: 'setting' }, proof: { ok: true } });
  const keep = { dir: process.cwd(), projects: process.env.SANAD_PROJECTS_DIR };
  process.chdir(cwd);
  process.env.SANAD_PROJECTS_DIR = fresh('projects');
  const gate = async (notes) => {
    let text = '';
    const code = await notesLib.runVerdict({ command: 'verdict', gate: true, notes, goals: '1', reports: report, gateRecords: records, ready: async () => 0 }, (s) => { text += s; });
    return { code, text };
  };
  try {
    for (const left of ['', '{', '{}', '{"printedAt":"not a time"}']) {
      const notes = task();
      const record = path.join(notes, 'task-report.json');
      fs.writeFileSync(record, left);
      const first = await gate(notes);
      assert.equal(first.code, 0, first.text);
      assert.equal(first.text.match(/^TASK REPORT: time — /gm)?.length, 1, `record ${JSON.stringify(left)}: the report is printed\n${first.text}`);
      assert.doesNotMatch(first.text, /printed once already/, first.text);
      const saved = JSON.parse(fs.readFileSync(record, 'utf8'));
      assert.ok(!Number.isNaN(Date.parse(saved.printedAt)), 'a valid record is saved now');
      assert.deepEqual(fs.readdirSync(notes).filter((f) => f.endsWith('.tmp')), [], 'no temp file is left');
      // Control: a saved record holds the report back on the next run.
      const second = await gate(notes);
      assert.equal(second.code, 0, second.text);
      assert.doesNotMatch(second.text, /^TASK REPORT: time — /m, second.text);
      assert.match(second.text, /^TASK REPORT: printed once already for this task \(.+\): not printed again$/m);
    }
  } finally {
    process.chdir(keep.dir);
    if (keep.projects === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = keep.projects;
  }
});
