// 2026-12-22 (second read of 1.6.5): (1) `pr-findings.mjs verdict` said DO NOT MERGE while the check of a dismissed P1 was
// still running again: a stage that is not finished gives no verdict of any kind, and the open blockers are still listed.
// (2) A damaged stage record that held a failed reviewer's id again on a later "done" entry let the review pass.
// Temp folders only.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as findings from '../scripts/pr-findings.mjs';
import * as reply from '../scripts/review-reply.mjs';
import { tempRoot, cleanRoots, makeRepo } from './v16-fixture.mjs';
import { openPlan, ran } from './v16-fix-plan-record.mjs';

test.after(cleanRoots);
const MIN = 60000;
const R = makeRepo('read2-stages', { 'src/a.js': 'export const a = 1;\n' });
const B = R.write({ 'src/a.js': 'export const a = 2;\n' }, 'a: two');
let n = 0;

function review() {
  const notes = path.join(tempRoot('r165-read2-stages'), `notes-${++n}`);
  const { file } = openPlan(notes, B, { level: 'medium', reviewers: 1, tests: 'none' });
  run(notes, 'reviewer A', 'reviewer', 1, 4);
  return { notes, file };
}
const run = (notes, name, kind, from, to, status = 'done') => ran(reply, notes, name, kind, from * MIN, to * MIN, status);
const start = (notes, name, kind, at) => / id ([0-9a-f]{12})\b/.exec(reply.stageStart(notes, name, kind, at * MIN))[1];
const verdict = (file) => findings.main(['verdict', '--file', file]).split('\n');
const setStages = (notes, list) => fs.writeFileSync(path.join(notes, findings.STAGES_FILE), JSON.stringify({ version: 1, at: B, stages: list }));
const first = ({ notes, file }) => reply.main(['reply', '--notes', notes, '--findings', file]).out.split('\n')[0];

/** A review whose one P1 was dismissed by its check. */
function dismissed() {
  const r = review();
  findings.main(['add', '--file', r.file, '--severity', 'P1', '--where', 'src/a.js:1', '--text', 'A guest reads orders.', '--verified', 'session', '--session', 'check F1', '--by', 'reviewer A:P1']);
  run(r.notes, 'proof F1', 'proof', 4, 5);
  run(r.notes, 'check F1', 'check', 4, 5);
  findings.main(['dismiss', '--file', r.file, '--id', 'F1', '--repo', R.repo, '--session', 'check F1', '--at', 'src/a.js:1', '--why', 'line 1 answers 404 first']);
  return r;
}

test('a stage that still runs gives no verdict from the findings command, and the open blocker is listed', () => {
  const r = dismissed();
  assert.match(verdict(r.file)[0], /^VERDICT FROM FINDINGS: MERGE — 0 open blocker/);
  const id = start(r.notes, 'check F1', 'check', 6);
  const said = verdict(r.file);
  assert.match(said[0], /^VERDICT FROM FINDINGS: NOT COMPLETE — 1 open blocker\(s\).*; not sure: the stage "check F1" did not end/);
  assert.deepEqual(said.slice(1), ['OPEN BLOCKER: F1 · severity P1 · src/a.js:1 — A guest reads orders.']);
  // The check ended and did not dismiss again: now the blocker decides.
  reply.stageEnd(r.notes, id, 'done', 7 * MIN);
  assert.match(verdict(r.file)[0], /^VERDICT FROM FINDINGS: DO NOT MERGE — 1 open blocker/);
  assert.equal(verdict(r.file).length, 1);
});

test('a stage that failed or was stopped, with no later done run, gives no verdict beside an open blocker either', () => {
  for (const status of ['failed', 'stopped']) {
    const r = dismissed();
    run(r.notes, 'check F1', 'check', 6, 7, status);
    assert.match(verdict(r.file)[0], /^VERDICT FROM FINDINGS: NOT COMPLETE — 1 open blocker/, status);
    run(r.notes, 'check F1', 'check', 8, 9);
    assert.match(verdict(r.file)[0], /^VERDICT FROM FINDINGS: DO NOT MERGE — 1 open blocker/, status);
  }
});

test('a record that holds one stage id twice gives no verdict; with an id each, the later done run counts', () => {
  const r = review();
  const entry = (name, from, to, status, id) => ({ ...(id === undefined ? {} : { id }), name, kind: 'reviewer', start: from * MIN, end: to * MIN, status });
  const A = entry('reviewer A', 1, 4, 'done', 'a'.repeat(12)), id = 'b'.repeat(12);
  const merge = 'Verdict: MERGE (medium review: a short change).';
  setStages(r.notes, [A, entry('reviewer B', 1, 2, 'failed', id), entry('reviewer B', 3, 4, 'done', id)]);
  assert.equal(first(r), 'Review not finished: the stage record is damaged (two of its stages have one id); a new review plan opens a clean record.');
  assert.match(verdict(r.file)[0], /^VERDICT FROM FINDINGS: NOT COMPLETE/);
  setStages(r.notes, [A, entry('reviewer B', 1, 2, 'failed', id), entry('reviewer B', 3, 4, 'done', 'c'.repeat(12))]);
  assert.equal(first(r), merge);
  // A record from before stage ids: no id, or an empty one, on several stages is no repeat.
  for (const none of [undefined, '', null]) {
    setStages(r.notes, [entry('reviewer A', 1, 4, 'done', none), entry('reviewer B', 1, 2, 'failed', none), entry('reviewer B', 3, 4, 'done', none)]);
    assert.equal(first(r), merge, String(none));
  }
});
