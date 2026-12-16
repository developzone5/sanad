import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, families 29 and 30, round 2). Family 29: a note's identity is its FULL text and its
// report; a saved report answer closes only the note number it was given for; the end list compares identities, never
// texts. Family 30: ask prints the questions first and records the end list only after the print succeeded.
// Every folder is a fresh temp one; no real session log is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'notes.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-note-identity-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const projects = fs.mkdtempSync(path.join(root, 'projects-'));
process.env.SANAD_PROJECTS_DIR = projects;
process.env.SANAD_CODEX_DIR = projects;
const notesLib = await import('../scripts/notes.mjs');
const cwd = fs.mkdtempSync(path.join(root, 'cwd-'));
const run = (args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env } });
let made = 0;
const report = (lines) => { const file = path.join(root, `review-${++made}.md`); fs.writeFileSync(file, ['RECOMMEND: FAIL', '', 'NOTES (max 5):', ...lines, 'END NOTES', ''].join('\n')); return file; };
const listOf = (args) => { const r = run(['list', '--json', ...args]); assert.equal(r.status, 0, r.stdout + r.stderr); return JSON.parse(r.stdout).notes; };
const PLAIN = { happens: 'One case is not handled yet', who: 'The users of that page', recommend: 'Leave it for a separate PR', why: 'it does not change what is saved', risk: 'none', yes: 'it goes to a later PR', no: 'I change it in this PR' };
const endList = (d) => JSON.parse(fs.readFileSync(path.join(d, 'end-list.json'), 'utf8'));

test('[r2 29] two notes cut alike at 300 characters are two identities', () => {
  const start = 'Bug | src/a.ts:1 | ' + 'a long input that is the same at the start '.repeat(9);
  const file = report([start + 'and then the FIRST case | result 1', start + 'and then the SECOND case | result 2']);
  const [one, two] = listOf(['--reports', file]);
  assert.equal(one.text, two.text, 'the listed texts are cut alike');
  assert.notEqual(notesLib.noteKey(one), notesLib.noteKey(two));
});

test('[r2 29] a saved report answer closes only the note number it was given for', () => {
  const d = fs.mkdtempSync(path.join(root, 'notes-'));
  const file = report(['Bug | src/a.ts:1 | an empty name | it fails', 'Bug | src/a.ts:1 | an empty name | it fails']);
  const r = run(['answer', '--fixed', 'N1', '--what', 'an empty name returns early, with its test', '--reports', file, '--notes', d]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [one, two] = listOf(['--reports', file, '--notes', d]);
  assert.equal(one.state, 'fixed');
  assert.equal(two.state, 'open', 'N2, the same text, is still open');
});

test('[r2 29] the end list writes and asks by identity: the same words in another report are a new added line', () => {
  const d = fs.mkdtempSync(path.join(root, 'notes-'));
  const first = report(['Gap | src/a.ts:1 | input 1 | result 1', 'also: a padded role in the Excel export']);
  const keyOf = (reports, n) => notesLib.noteKey(listOf(['--reports', reports]).find((x) => x.n === n));
  fs.writeFileSync(path.join(d, 'plain-findings.json'), JSON.stringify({ N2: { note: keyOf(first, 2), ...PLAIN } }));
  let r = run(['ask', '--notes', d, '--reports', first]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(endList(d).asked[0].notes[0].key, keyOf(first, 2), 'the asked note is saved with its identity');
  // A later report holds the same words as the asked N2: another note, so it is added, not read as asked.
  const late = report(['Gap | src/c.ts:3 | input 3 | result 3', 'also: a padded role in the Excel export']);
  r = run(['ask', '--notes', d, '--reports', `${first},${late}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^END LIST ADDED: \[N4\]/m);
  // A third report with the same words again: one more identity, one more added line (never merged by text).
  const third = report(['Gap | src/e.ts:5 | input 5 | result 5', 'also: a padded role in the Excel export']);
  run(['ask', '--notes', d, '--reports', `${first},${late},${third}`]);
  assert.deepEqual(endList(d).added.map((a) => a.n), [4, 6]);
});

test('[r2 30] ask records nothing when its print fails', async () => {
  const d = fs.mkdtempSync(path.join(root, 'notes-'));
  const file = report(['Gap | src/a.ts:1 | input 1 | result 1', 'also: a padded role in the Excel export']);
  const key = notesLib.noteKey(listOf(['--reports', file]).find((x) => x.n === 2));
  fs.writeFileSync(path.join(d, 'plain-findings.json'), JSON.stringify({ N2: { note: key, ...PLAIN } }));
  const code = await notesLib.main(['ask', '--notes', d, '--reports', file], () => { throw new Error('the output is closed'); }, () => {});
  assert.notEqual(code, 0);
  assert.equal(fs.existsSync(path.join(d, 'end-list.json')), false, 'no end list is recorded for questions never printed');
  // The same ask with a working print records it.
  let printed = '';
  assert.equal(await notesLib.main(['ask', '--notes', d, '--reports', file], (s) => { printed += s; }, () => {}), 0);
  assert.match(printed, /^OWNER LINES:/m);
  assert.equal(endList(d).asked.length, 1);
});
