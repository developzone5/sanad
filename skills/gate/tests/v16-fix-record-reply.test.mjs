import './safe-env.mjs';
// 2026-12-16 (Codex review PR 114, family 46, pr-findings.mjs and review-reply.mjs part): a review record is tied to the
// commit the plan opened it for (review-plan.json `at`, review-stages.json `at`, findings-<at>.json). MERGE needs the
// plan, the stage record and the findings record of that one commit, each reviewer the plan names by its own name, and
// the tests the plan names (none when CI passed on the commit or no test reaches the change). A missing findings file or
// one no plan opened never gives MERGE. Stage writes keep every field of the record and never lose another writer's
// stage. Items: Q23, Q25, R20, R22, R23, R24, R25, R26. Temp folders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as findings from '../scripts/pr-findings.mjs';
import * as reply from '../scripts/review-reply.mjs';
import { tempRoot, cleanRoots } from './v16-fixture.mjs';
import { openPlan } from './v16-fix-plan-record.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const replyFile = path.join(here, '..', 'scripts', 'review-reply.mjs');
test.after(cleanRoots);
const MIN = 60000;
const A = 'a'.repeat(40), B = 'b'.repeat(40);
let n = 0;
const notesDir = () => path.join(tempRoot('v16-record-reply'), `notes-${++n}`);
const run = (notes, list) => {
  for (const [name, kind, from, to, status = 'done'] of list) { reply.stageStart(notes, name, kind, from * MIN); reply.stageEnd(notes, name, status, to * MIN); }
};
const first = (notes, file) => reply.main(['reply', '--notes', notes, '--findings', file]).out.split('\n')[0];
const P2 = ['--severity', 'P2', '--where', 'src/a.js:2', '--text', 'A nit.', '--verified', 'code-only', '--by', 'claude:P2'];

test('Q25, R22: a clean review finishes on the empty record the plan opened', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B);
  run(notes, [['reviewer', 'reviewer', 0, 3], ['touched tests', 'tests', 0, 1]]);
  const out = reply.main(['reply', '--notes', notes, '--findings', rec.file]);
  assert.equal(out.code, 0, out.out);
  assert.equal(out.out.split('\n')[0], 'Verdict: MERGE (small review: a short change).');
});

test('R20: a findings file that does not exist, or one no plan opened, never gives MERGE', () => {
  const dir = tempRoot('v16-record-r20');
  const said = findings.main(['verdict', '--file', path.join(dir, 'findings-none.json')]);
  assert.match(said, /^VERDICT FROM FINDINGS: NOT COMPLETE — .*not sure: the findings record was not opened by the review plan for a commit/, said);
  const loose = path.join(dir, `findings-${B}.json`);
  findings.main(['add', '--file', loose, ...P2]);
  assert.match(findings.main(['verdict', '--file', loose]), /^VERDICT FROM FINDINGS: NOT COMPLETE/);
  // The same finding in the plan's record: MERGE.
  const notes = notesDir();
  const rec = openPlan(notes, B);
  findings.main(['add', '--file', rec.file, ...P2]);
  assert.match(findings.main(['verdict', '--file', rec.file]), /^VERDICT FROM FINDINGS: MERGE — 0 open blocker/);
});

test('Q23, R23: a new plan in the same notes folder: the earlier commit\'s stages and findings never count', () => {
  const notes = notesDir();
  const old = openPlan(notes, A);
  run(notes, [['reviewer', 'reviewer', 0, 3], ['touched tests', 'tests', 0, 1]]);
  assert.equal(reply.main(['reply', '--notes', notes, '--findings', old.file]).code, 0, 'the old commit was finished');
  const now = openPlan(notes, B);
  assert.equal(first(notes, now.file), 'Review not finished: the reviewer stage did not finish (0 of 1 reviewers).');
  run(notes, [['reviewer', 'reviewer', 5, 8], ['touched tests', 'tests', 5, 6]]);
  assert.equal(first(notes, old.file), 'Review not finished: the findings record is not the one the plan opened for its commit.');
  assert.equal(reply.main(['reply', '--notes', notes, '--findings', now.file]).code, 0);
  // A plan of another commit than the stage record's: nothing counts.
  const p = JSON.parse(fs.readFileSync(path.join(notes, 'review-plan.json'), 'utf8'));
  fs.writeFileSync(path.join(notes, 'review-plan.json'), JSON.stringify({ ...p, at: A }));
  assert.equal(first(notes, now.file), 'Review not finished: the stage record is not the one the plan opened for its commit.');
});

test('R23: no stage is recorded where no plan opened a record of a commit', () => {
  const notes = notesDir();
  fs.mkdirSync(notes, { recursive: true });
  assert.throws(() => reply.stageStart(notes, 'reviewer', 'reviewer', 0), /no review record is open in .*review-level\.mjs plan --notes opens it/);
  fs.writeFileSync(path.join(notes, findings.STAGES_FILE), JSON.stringify({ version: 1, stages: [] }));
  assert.throws(() => reply.stageStart(notes, 'reviewer', 'reviewer', 0), /no review record is open/);
});

test('R24: two runs of one reviewer are one reviewer', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { level: 'medium', reviewers: 2, tests: 'ci' });
  run(notes, [['claude review', 'reviewer', 0, 3], ['claude review', 'reviewer', 3, 6]]);
  assert.equal(first(notes, rec.file), 'Review not finished: the reviewer stage did not finish (1 of 2 reviewers).');
  run(notes, [['codex review', 'reviewer', 0, 4]]);
  assert.equal(reply.main(['reply', '--notes', notes, '--findings', rec.file]).code, 0);
});

test('R25: the tests the plan names must run; a CI-green or no-test plan needs no tests stage', () => {
  for (const mode of ['some', 'all', 'today', undefined]) {
    const notes = notesDir();
    const rec = openPlan(notes, B, { tests: mode });
    run(notes, [['reviewer', 'reviewer', 0, 3]]);
    assert.equal(first(notes, rec.file), 'Review not finished: the tests stage the plan names did not run.', String(mode));
  }
  for (const mode of ['ci', 'none']) {
    const notes = notesDir();
    const rec = openPlan(notes, B, { tests: mode });
    run(notes, [['reviewer', 'reviewer', 0, 3]]);
    assert.equal(reply.main(['reply', '--notes', notes, '--findings', rec.file]).code, 0, mode);
  }
});

test('R26: a stage write keeps the record\'s commit; six writers at once all keep their stages', async () => {
  const notes = notesDir();
  openPlan(notes, B);
  reply.stageStart(notes, 'reviewer', 'reviewer', 0);
  const rec = JSON.parse(fs.readFileSync(path.join(notes, findings.STAGES_FILE), 'utf8'));
  assert.deepEqual([rec.version, rec.at, rec.stages.length], [1, B, 1]);
  const names = ['s a', 's b', 's c', 's d', 's e', 's f'];
  const cli = (argv) => new Promise((resolve) => {
    const c = spawn(process.execPath, [replyFile, ...argv], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => resolve(`${code} ${err.trim()}`.trim()));
  });
  assert.deepEqual(await Promise.all(names.map((name) => cli(['stage', 'start', '--notes', notes, '--name', name, '--kind', 'other']))), names.map(() => '0'));
  assert.deepEqual(await Promise.all(names.map((name) => cli(['stage', 'end', '--notes', notes, '--name', name]))), names.map(() => '0'));
  const got = findings.readRecord(notes);
  assert.equal(got.at, B);
  assert.deepEqual(got.stages.filter((s) => names.includes(s.name)).map((s) => [s.name, s.status]).sort(), names.map((s) => [s, 'done']));
  assert.equal(fs.existsSync(path.join(notes, `${findings.STAGES_FILE}.lock`)), false, 'the lock is gone');
});
