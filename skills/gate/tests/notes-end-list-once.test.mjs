// 2026-12-07 (owner, bench 10 problem 10 and "Stops for the owner" item 3): one end list.
// (a) A Blocker the note check refuted is no longer refused for being a Blocker; a Question still needs the owner.
// (b) A note past the five found after the end list was asked opens no new owner stop: it is written on the end list's
//     record as an added line, and the owner's earlier answer ("all as recommended") does not cover it.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { addDecision } from '../scripts/notes-dir.mjs';
import { noteKey } from '../scripts/notes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'notes.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'notes-end-list-once-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const isolated = () => {
  const cwd = fs.mkdtempSync(path.join(root, 'cwd-'));
  const projects = fs.mkdtempSync(path.join(root, 'projects-'));
  return (cmd) => spawnSync(process.execPath, [script, ...cmd], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_PROJECTS_DIR: projects } });
};
const report = (name, lines) => { const file = path.join(root, name); fs.writeFileSync(file, ['RECOMMEND: FAIL', '', 'NOTES (max 5):', ...lines, 'END NOTES', ''].join('\n')); return file; };
// 2026-12-16 (Codex review PR 113, family 29): a decision covers a note only by its number and its identity (noteKey), so
// each decision below is saved with the note's key (keys), as decide saves it. Family 30: the end list is recorded as
// asked only by an ask that printed ready OWNER LINES, so the first ask has the plain lines of its question (by identity).
const keyOf = (run, reports, n) => {
  const r = run(['list', '--json', '--reports', reports]);
  assert.equal(r.status, 0, r.stderr);
  const note = JSON.parse(r.stdout).notes.find((x) => x.n === n);
  assert.ok(note, `note ${n} is in the list`);
  return noteKey(note);
};
const PLAIN = { happens: 'One case is not handled yet', who: 'The users of that page', recommend: 'Leave it for a separate PR', why: 'it does not change what is saved', risk: 'none', yes: 'it goes to a later PR', no: 'I change it in this PR' };
const plainFor = (notes, n, key) => fs.writeFileSync(path.join(notes, 'plain-findings.json'), JSON.stringify({ ['N' + n]: { note: key, ...PLAIN } }));

test('(a) a refuted answer for a Blocker is not refused for being a Blocker; a Question still goes to the owner', () => {
  const file = report('review-a.md', ['Blocker | src/a.ts:1 | input 1 | result 1', 'Question | src/b.ts:2 | input 2 | result 2']);
  const r = isolated()(['answer', '--refuted', 'N1,N2', '--reports', file]);
  assert.equal(r.status, 1);
  // With no session log no note check can be shown, so nothing is refuted here; the reason is that, not the kind.
  assert.match(r.stderr, /^STILL OPEN: NOTE 1 — only a note the note check refuted can be closed as refuted/m);
  assert.doesNotMatch(r.stderr, /NOTE 1 — a Blocker/);
  assert.match(r.stderr, /^STILL OPEN: NOTE 2 — a Question \(or a note that asks the owner\) is never closed as refuted: the owner decides it$/m);
});

test('(b) a note past the five found after the end list was asked is added to the end list\'s record, not asked again', () => {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const first = report('review-b1.md', ['Gap | src/a.ts:1 | input 1 | result 1', 'also: a padded role in the Excel export']);
  const run = isolated();
  plainFor(notes, 2, keyOf(run, first, 2));
  // The end list is asked once: N2 is past the five.
  let r = run(['ask', '--notes', notes, '--reports', first]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^1\. \[N2\] \(past the five\) also: a padded role in the Excel export · Recommended: /m);
  assert.match(r.stdout, /^OWNER LINES: send the owner these lines/m);
  const record = JSON.parse(fs.readFileSync(path.join(notes, 'end-list.json'), 'utf8'));
  // 2026-12-16 (Codex review PR 113, family 29, round 2): the asked note is saved with its identity (key).
  assert.deepEqual(record.asked[0].notes, [{ n: 2, key: keyOf(run, first, 2), text: 'also: a padded role in the Excel export' }]);
  assert.deepEqual(record.added, []);
  // The owner answered the end list: "all as recommended" for N2.
  addDecision(notes, { kind: 'note', words: 'all as recommended', source: 'session', notes: ['N2'], keys: [keyOf(run, first, 2)] });
  // A later re-check finds one more note past the five (N4).
  const late = report('review-b2.md', ['Gap | src/c.ts:3 | input 3 | result 3', 'also: one guard line no test can catch']);
  r = run(['ask', '--notes', notes, '--reports', `${first},${late}`]);
  assert.equal(r.status, 0, r.stderr);
  // No new owner stop: N4 is no ASK NOW question.
  assert.doesNotMatch(r.stdout, /^\d+\. \[N4\]/m);
  assert.match(r.stdout, /^DECIDED \(not asked again\): N2 · D1 · "all as recommended"$/m);
  // It is an added line of the end list's record, and the earlier answer does not cover it.
  assert.match(r.stdout, /^END LIST ADDED: \[N4\] \(past the five, found after the end list was asked\) also: one guard line no test can catch · Recommended: .*the owner's earlier answer does not cover it/m);
  assert.doesNotMatch(r.stdout, /DECIDED[^\n]*N4/);
  const after = JSON.parse(fs.readFileSync(path.join(notes, 'end-list.json'), 'utf8'));
  assert.equal(after.added.length, 1);
  assert.equal(after.added[0].n, 4);
  assert.equal(after.added[0].text, 'also: one guard line no test can catch');
  // Asked again, the added line is written once.
  run(['ask', '--notes', notes, '--reports', `${first},${late}`]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(notes, 'end-list.json'), 'utf8')).added.length, 1);
  // Once the owner's words name N4 itself, it is decided, not added.
  addDecision(notes, { kind: 'note', words: 'as recommended for the guard line', source: 'session', notes: ['N4'], keys: [keyOf(run, `${first},${late}`, 4)] });
  r = run(['ask', '--notes', notes, '--reports', `${first},${late}`]);
  assert.doesNotMatch(r.stdout, /END LIST ADDED/);
  assert.match(r.stdout, /^DECIDED \(not asked again\): N4 · D2 · /m);
});

// Review of owner task 8, finding 1: an end list that held only a Question is still the end list.
test('(c) an end list with only a Question is recorded: a later note past the five is added, not a second owner stop', () => {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const first = report('review-c1.md', ['Gap | src/a.ts:1 | input 1 | result 1', 'Question | src/q.ts:2 | input 2 | which role wins?']);
  const run = isolated();
  plainFor(notes, 2, keyOf(run, first, 2));
  let r = run(['ask', '--notes', notes, '--reports', first]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ASK NOW: 1 question\(s\)/m);
  assert.match(r.stdout, /^1\. \[N2\] src\/q\.ts:2/m);
  assert.match(r.stdout, /^OWNER LINES: send the owner these lines/m);
  addDecision(notes, { kind: 'note', words: 'the admin role wins', source: 'session', notes: ['N2'], keys: [keyOf(run, first, 2)] });
  // A later review adds the first note past the five (N4).
  const late = report('review-c2.md', ['Gap | src/c.ts:3 | input 3 | result 3', 'also: a padded role in the Excel export']);
  r = run(['ask', '--notes', notes, '--reports', `${first},${late}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ASK NOW: nothing to ask$/m);
  assert.doesNotMatch(r.stdout, /^\d+\. \[N4\]/m);
  assert.match(r.stdout, /^END LIST ADDED: \[N4\] \(past the five, found after the end list was asked\) also: a padded role in the Excel export · /m);
  // The end list's record: the first ask, with no note past the five, and N4 as its added line.
  const after = JSON.parse(fs.readFileSync(path.join(notes, 'end-list.json'), 'utf8'));
  assert.equal(after.asked.length, 1);
  assert.deepEqual(after.asked[0].notes, []);
  assert.deepEqual(after.added.map((a) => a.n), [4]);
});

// Review of owner task 8, finding 2: the verdict runs before another ask, after a final review added a note past the five.
const askedThenLate = (tag) => {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const cwd = fs.mkdtempSync(path.join(root, 'cwd-'));
  const projects = fs.mkdtempSync(path.join(root, 'projects-'));
  const run = (cmd) => spawnSync(process.execPath, [script, ...cmd], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_PROJECTS_DIR: projects } });
  const first = report(`review-${tag}1.md`, ['Gap | src/a.ts:1 | input 1 | result 1', 'also: a padded role in the Excel export']);
  plainFor(notes, 2, keyOf(run, first, 2));
  const r = run(['ask', '--notes', notes, '--reports', first]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^OWNER LINES: send the owner these lines/m);
  assert.equal(JSON.parse(fs.readFileSync(path.join(notes, 'end-list.json'), 'utf8')).asked.length, 1, 'the end list was asked');
  addDecision(notes, { kind: 'note', words: 'all as recommended', source: 'session', notes: ['N2'], keys: [keyOf(run, first, 2)] });
  const late = report(`review-${tag}2.md`, ['Gap | src/c.ts:3 | input 3 | result 3', 'also: one guard line no test can catch']);
  return { notes, cwd, projects, run, reports: `${first},${late}` };
};
const lateRow = /^END LIST ADDED: \[N4\] \(past the five, found after the end list was asked\) also: one guard line no test can catch · Recommended: .*the owner's earlier answer does not cover it/m;
const addedOf = (notes) => JSON.parse(fs.readFileSync(path.join(notes, 'end-list.json'), 'utf8')).added;

test('(d) verdict --review writes a new note past the five on the end list\'s record and prints it, once', () => {
  const { notes, run, reports } = askedThenLate('d');
  let r = run(['verdict', '--review', '--notes', notes, '--goals', '1', '--reports', reports]);
  assert.equal(r.status, 1, r.stderr);   // reports alone: no reviewer run on record
  assert.match(r.stdout, lateRow);
  assert.doesNotMatch(r.stdout, /END LIST ADDED: \[N2\]/);
  assert.deepEqual(addedOf(notes).map((a) => [a.n, a.text]), [[4, 'also: one guard line no test can catch']]);
  r = run(['verdict', '--review', '--notes', notes, '--goals', '1', '--reports', reports]);
  assert.equal(r.stdout.match(/END LIST ADDED/g).length, 1);
  assert.equal(addedOf(notes).length, 1);
});

test('(e) verdict --gate writes a new note past the five on the end list\'s record and prints it, once', async () => {
  const { notes, cwd, projects, reports } = askedThenLate('e');
  const { runVerdict } = await import('../scripts/notes.mjs');
  const before = { dir: process.cwd(), projects: process.env.SANAD_PROJECTS_DIR };
  process.chdir(cwd);
  process.env.SANAD_PROJECTS_DIR = projects;
  try {
    const gate = async () => {
      let text = '';
      const code = await runVerdict({ command: 'verdict', gate: true, notes, goals: '1', reports, gateRecords: async () => ({ top: cwd }), ready: async () => 0 }, (s) => { text += s; });
      return { code, text };
    };
    let r = await gate();
    assert.equal(r.code, 1);
    assert.match(r.text, lateRow);
    assert.deepEqual(addedOf(notes).map((a) => a.n), [4]);
    r = await gate();
    assert.equal(r.text.match(/END LIST ADDED/g).length, 1);
    assert.equal(addedOf(notes).length, 1);
  } finally {
    process.chdir(before.dir);
    if (before.projects === undefined) delete process.env.SANAD_PROJECTS_DIR; else process.env.SANAD_PROJECTS_DIR = before.projects;
  }
});
