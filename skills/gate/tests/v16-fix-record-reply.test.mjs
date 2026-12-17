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
import { tempRoot, cleanRoots, makeRepo } from './v16-fixture.mjs';
import { openPlan, ran, passedRun } from './v16-fix-plan-record.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const replyFile = path.join(here, '..', 'scripts', 'review-reply.mjs');
test.after(cleanRoots);
const MIN = 60000;
// Round 4 (finding 3): real commits, so a tests stage's passed evidence receipt can name their trees.
const R = makeRepo('record-reply', { 'src/a.js': 'export const a = 1;\n' });
const A = R.first, B = R.write({ 'src/a.js': 'export const a = 2;\n' }, 'a: two');
let n = 0;
const notesDir = () => path.join(tempRoot('v16-record-reply'), `notes-${++n}`);
/** A stage; a finished tests stage ran its tests through evidence.mjs, on the commit of the plan of now. */
const stage = (notes, name, kind, from, to, status = 'done') => {
  ran(reply, notes, name, kind, from, to, status);
  if (kind === 'tests' && status === 'done') passedRun(notes, R.repo, JSON.parse(fs.readFileSync(path.join(notes, 'review-plan.json'), 'utf8')).at);
};
const run = (notes, list) => {
  for (const [name, kind, from, to, status = 'done'] of list) stage(notes, name, kind, from * MIN, to * MIN, status);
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
  // The same finding in the plan's record, its planned stages finished (round 3): MERGE.
  const notes = notesDir();
  const rec = openPlan(notes, B);
  run(notes, [['claude', 'reviewer', 0, 3], ['touched tests', 'tests', 0, 1]]);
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
  const rec = openPlan(notes, B, { level: 'medium', reviewers: 2, tests: 'none' });
  run(notes, [['claude review', 'reviewer', 0, 3], ['claude review', 'reviewer', 3, 6]]);
  assert.equal(first(notes, rec.file), 'Review not finished: the reviewer stage did not finish (1 of 2 reviewers).');
  run(notes, [['codex review', 'reviewer', 0, 4]]);
  assert.equal(reply.main(['reply', '--notes', notes, '--findings', rec.file]).code, 0);
});

// Round 3 (Codex check f114find, family 46): a CI-green plan still runs the CI-skipped tests that cover the change.
test('R25: the tests the plan names must run; only a plan no test reaches needs no tests stage', () => {
  for (const mode of ['some', 'all', 'today', 'ci', undefined]) {
    const notes = notesDir();
    const rec = openPlan(notes, B, { tests: mode });
    run(notes, [['reviewer', 'reviewer', 0, 3]]);
    assert.equal(first(notes, rec.file), 'Review not finished: the tests stage the plan names did not run.', String(mode));
  }
  for (const mode of ['none']) {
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
  // Round 3: each ends by the id its start printed (kept in the record).
  const ids = Object.fromEntries(findings.readRecord(notes).stages.map((s) => [s.name, s.id]));
  assert.deepEqual(await Promise.all(names.map((name) => cli(['stage', 'end', '--notes', notes, '--id', ids[name]]))), names.map(() => '0'));
  const got = findings.readRecord(notes);
  assert.equal(got.at, B);
  assert.deepEqual(got.stages.filter((s) => names.includes(s.name)).map((s) => [s.name, s.status]).sort(), names.map((s) => [s, 'done']));
  assert.equal(fs.existsSync(path.join(notes, `${findings.STAGES_FILE}.lock`)), false, 'the lock is gone');
});

// ---- Round 3 (Codex check f114find and f114level, family 46): MERGE only on Sanad's own records of one commit. ----
const ranAt = (notes, name, kind, from, to, status) => stage(notes, name, kind, from * MIN, to * MIN, status);
const verdictLine = (file) => findings.main(['verdict', '--file', file]).split('\n')[0];

test('f114find 46: a malformed findings record never counts as a clean review', () => {
  for (const [why, text] of [
    ['an empty object', '{}'],
    ['findings stored as an object', JSON.stringify({ findings: { F1: { severity: 'P1', where: 'src/a.js:1', text: 'x', verified: 'session', session: 'check F1', by: [{ by: 'claude', severity: 'P1' }] } }, skipped: [] })],
    ['a finding with no severity', JSON.stringify({ findings: [{ where: 'src/a.js:1', text: 'x' }], skipped: [] })],
    ['not JSON', '{"findings": ['],
  ]) {
    const notes = notesDir();
    const rec = openPlan(notes, B, { tests: 'none' });
    fs.writeFileSync(rec.file, text);
    ranAt(notes, 'claude', 'reviewer', 0, 3);
    assert.equal(first(notes, rec.file), 'Review not finished: the findings record is not well formed.', why);
    assert.match(verdictLine(rec.file), /^VERDICT FROM FINDINGS: NOT COMPLETE/, why);
    assert.throws(() => findings.main(['add', '--file', rec.file, ...P2]), /REFUSED: .*is not well formed/, why);
    assert.equal(fs.readFileSync(rec.file, 'utf8'), text, `${why}: nothing is written over it`);
  }
});

test('f114find 46: the standalone verdict gives no MERGE before the planned stages finish', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'none' });
  assert.equal(verdictLine(rec.file), 'VERDICT FROM FINDINGS: NOT COMPLETE — 0 open blocker(s), 0 closed by another PR of the series, 0 dismissed by a checking session, 0 release question(s); not sure: the reviewer stage did not finish (0 of 1 reviewers)');
  ranAt(notes, 'claude', 'reviewer', 0, 3);
  assert.match(verdictLine(rec.file), /^VERDICT FROM FINDINGS: MERGE — 0 open blocker/);
});

test('f114find 46: a reviewer of an earlier plan never ends the new plan\'s stage of the same name', () => {
  const notes = notesDir();
  openPlan(notes, A);
  const cli = (...a) => reply.main(['stage', ...a, '--notes', notes], 0);
  const onA = cli('start', '--name', 'claude', '--kind', 'reviewer').out;
  openPlan(notes, B);
  cli('start', '--name', 'claude', '--kind', 'reviewer');
  // A's completion arrives: by name it would end B's stage; by A's id there is no such stage in B's record.
  assert.throws(() => cli('end', '--name', 'claude'), /stage end takes --id/);
  const idA = (/ id ([0-9a-f]+)\b/.exec(onA) || [])[1];
  assert.ok(idA, onA);
  assert.throws(() => cli('end', '--id', idA), /no running stage with id/);
  assert.deepEqual(findings.readRecord(notes).stages.map((s) => [s.name, s.status]), [['claude', 'running']]);
});

test('f114find 46: one reviewer named with other spaces or case counts once', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { level: 'medium', reviewers: 2, tests: 'none' });
  for (const name of ['claude', 'claude ', ' Claude', 'claude​', 'claude ']) ranAt(notes, name, 'reviewer', 0, 3);
  assert.equal(first(notes, rec.file), 'Review not finished: the reviewer stage did not finish (1 of 2 reviewers).');
});

test('f114find 46: a step that did not run (tests skipped because the database failed) gives no MERGE', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'all' });
  ranAt(notes, 'claude', 'reviewer', 0, 3);
  ranAt(notes, 'unit tests', 'tests', 0, 2);
  findings.main(['skip', '--file', rec.file, '--step', 'integration tests', '--why', 'the database failed']);
  assert.equal(first(notes, rec.file), 'Review not finished: the findings are not sure: a step of the review did not run.');
  assert.match(verdictLine(rec.file), /^VERDICT FROM FINDINGS: NOT COMPLETE/);
});

test('f114find 46, f114level 46: CI green still needs the tests stage (the CI-skipped tests that cover the change)', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'ci' });
  ranAt(notes, 'claude', 'reviewer', 0, 3);
  assert.equal(first(notes, rec.file), 'Review not finished: the tests stage the plan names did not run.');
  ranAt(notes, 'ci-skipped tests', 'tests', 3, 4);
  assert.equal(reply.main(['reply', '--notes', notes, '--findings', rec.file]).code, 0);
});

test('f114find 46: each confirmed finding needs its own finished proof stage', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'none' });
  ranAt(notes, 'claude', 'reviewer', 0, 3);
  findings.main(['add', '--file', rec.file, '--severity', 'P2', '--where', 'src/a.js:2', '--text', 'The total rounds twice.', '--verified', 'test', '--how', 'test/total.test.js fails', '--by', 'claude:P2']);
  assert.equal(first(notes, rec.file), 'Review not finished: the proof stage of F1 did not run (one proof stage named for each confirmed finding, such as "proof F1").');
  ranAt(notes, 'proof F1', 'proof', 3, 4, 'failed');
  // Round 4 (finding 1): a number is cut only as a line number; the stage name "proof F1" is plain.
  assert.equal(first(notes, rec.file), 'Review not finished: the stage "proof F1" failed.');
  const again = notesDir();
  const rec2 = openPlan(again, B, { tests: 'none' });
  ranAt(again, 'claude', 'reviewer', 0, 3);
  findings.main(['add', '--file', rec2.file, '--severity', 'P2', '--where', 'src/a.js:2', '--text', 'The total rounds twice.', '--verified', 'test', '--how', 'test/total.test.js fails', '--by', 'claude:P2']);
  ranAt(again, 'proof F2', 'proof', 3, 4);
  assert.match(first(again, rec2.file), /the proof stage of F1 did not run/);
  ranAt(again, 'proof F1', 'proof', 4, 5);
  assert.equal(first(again, rec2.file), 'Verdict: MERGE (small review: a short change).');
  // An unconfirmed P2 (code only) needs none.
  const nit = notesDir();
  const rec3 = openPlan(nit, B, { tests: 'none' });
  ranAt(nit, 'claude', 'reviewer', 0, 3);
  findings.main(['add', '--file', rec3.file, ...P2]);
  assert.equal(first(nit, rec3.file), 'Verdict: MERGE (small review: a short change).');
});

test('f114find 46: a blocker recorded and its reviewer ended while the reply reads is never lost', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'none' });
  const said = reply.stageStart(notes, 'claude', 'reviewer', 0);
  const id = (/ id ([0-9a-f]+)\b/.exec(said) || [])[1] || 'claude';
  const real = fs.readFileSync;
  let fired = false;
  fs.readFileSync = function (file, ...rest) {
    const out = real.call(this, file, ...rest);
    if (!fired && path.resolve(String(file)) === path.resolve(rec.file)) {
      fired = true;
      findings.main(['add', '--file', rec.file, '--severity', 'P0', '--where', 'src/a.js:2', '--text', 'Anyone can delete an order.', '--verified', 'session', '--session', 'check F1', '--by', 'claude:P0']);
      reply.stageEnd(notes, id, 'done', 3 * MIN);
    }
    return out;
  };
  let out;
  try { out = reply.main(['reply', '--notes', notes, '--findings', rec.file]); } finally { fs.readFileSync = real; }
  assert.ok(fired, 'the findings were read');
  assert.equal(out.code, 1, out.out);
  assert.doesNotMatch(out.out, /Verdict: MERGE/);
});

test('f114find 46, f114level 46: findings of another notes folder never stand in for this record\'s findings', () => {
  const blocked = notesDir();
  const rec = openPlan(blocked, B, { tests: 'none' });
  ranAt(blocked, 'claude', 'reviewer', 0, 3);
  findings.main(['add', '--file', rec.file, '--severity', 'P1', '--where', 'src/a.js:2', '--text', 'A guest reads orders.', '--verified', 'session', '--session', 'check F1', '--by', 'claude:P1']);
  const other = notesDir();
  const empty = openPlan(other, B, { tests: 'none' });
  assert.equal(first(blocked, empty.file), 'Review not finished: the findings record is not the one the plan opened for its commit.');
});
