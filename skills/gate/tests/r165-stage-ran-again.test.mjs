// 2026-12-22 (owner, 1.6.5 item S): "A review stage that failed or stopped once blocks the verdict for good, even after it
// ran again and finished." Only the newest run of a stage (same name key, same kind) counts now; every protection is
// checked both ways: what must still give no verdict, and the finished run that then gives one. Temp folders only.
import './safe-env.mjs';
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

const replyFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'review-reply.mjs');
test.after(cleanRoots);
const MIN = 60000;
const R = makeRepo('ran-again', { 'src/a.js': 'export const a = 1;\n' });
const A = R.first, B = R.write({ 'src/a.js': 'export const a = 2;\n' }, 'a: two');

let n = 0;
/** A plan's empty record of commit B, with reviewer A done. */
function review({ reviewers = 2, tests = 'none' } = {}) {
  const notes = path.join(tempRoot('r165-ran-again'), `notes-${++n}`);
  const { file } = openPlan(notes, B, { level: 'medium', reviewers, tests });
  run(notes, 'reviewer A', 'reviewer', 1, 4);
  return { notes, file };
}
const run = (notes, name, kind, from, to, status = 'done') => ran(reply, notes, name, kind, from * MIN, to * MIN, status);
const start = (notes, name, kind, at) => / id ([0-9a-f]{12})\b/.exec(reply.stageStart(notes, name, kind, at * MIN))[1];
const stagesFile = (notes) => path.join(notes, findings.STAGES_FILE);
const bytes = (notes) => fs.readFileSync(stagesFile(notes), 'utf8');
/** Writes the stages of the record as given: an odd or old record no command of today makes. */
const setStages = (notes, list) => fs.writeFileSync(stagesFile(notes), JSON.stringify({ version: 1, at: B, stages: list }));
const entry = (name, kind, from, to, status, id = `${++n}`.padStart(12, 'a')) => ({ id, name, kind, start: from * MIN, end: to * MIN, status });
const ask = ({ notes, file }) => {
  const r = reply.main(['reply', '--notes', notes, '--findings', file]);
  return { code: r.code, first: r.out.split('\n')[0], report: fs.readFileSync(path.join(notes, reply.REPORT_FILE), 'utf8') };
};
const noVerdict = (r, why) => {
  const got = ask(r);
  assert.equal(got.first, `Review not finished: ${why}.`);
  assert.equal(got.code, 1);
  assert.doesNotMatch(got.report, /^Verdict:/m);
};
const merges = (r, why = '') => {
  const got = ask(r);
  assert.equal(got.first, 'Verdict: MERGE (medium review: a short change).', why);
  assert.equal(got.code, 0);
  return got.report;
};

test('[item S] a reviewer that stopped, then ran again and ended done, gives the verdict; the report lists both runs', () => {
  const r = review();
  run(r.notes, 'reviewer B', 'reviewer', 1, 3, 'stopped');
  noVerdict(r, 'the stage "reviewer B" was stopped');
  run(r.notes, 'reviewer B', 'reviewer', 5, 9);
  const times = merges(r).split('\n').filter((l) => l.startsWith('TIME:'));
  assert.deepEqual(times, ['TIME: reviewer A (reviewer) 3:00, done', 'TIME: reviewer B (reviewer) 2:00, stopped, ran again', 'TIME: reviewer B (reviewer) 4:00, done']);
  assert.match(findings.main(['verdict', '--file', r.file]), /^VERDICT FROM FINDINGS: MERGE/, 'the findings command says the same');
});

test('[item S] every kind of stage runs again, after a failure too, whatever the spaces and case of its name', () => {
  for (const kind of reply.KINDS) {
    const r = review({ reviewers: 1 });
    run(r.notes, 'Second  Look', kind, 1, 2, 'failed');
    run(r.notes, 'second look', kind, 2, 3, 'stopped');
    noVerdict(r, 'the stage "second look" was stopped');
    run(r.notes, ' second look', kind, 3, 4);
    assert.equal(merges(r, kind).match(/, ran again$/gm).length, 2, kind);
  }
});

test('[item S] a later run that fails or still runs gives no verdict, also after a done one; its done run does', () => {
  const r = review();
  run(r.notes, 'reviewer B', 'reviewer', 1, 2, 'failed');
  run(r.notes, 'reviewer B', 'reviewer', 2, 3, 'failed');
  noVerdict(r, 'the stage "reviewer B" failed');
  const id = start(r.notes, 'reviewer B', 'reviewer', 3);
  noVerdict(r, 'the stage "reviewer B" did not end');
  reply.stageEnd(r.notes, id, 'done', 4 * MIN);
  merges(r);
  run(r.notes, 'reviewer B', 'reviewer', 5, 6, 'failed');
  noVerdict(r, 'the stage "reviewer B" failed');
  assert.doesNotMatch(ask(r).report, /ran again/, 'no run is replaced by a failed one');
  run(r.notes, 'reviewer B', 'reviewer', 7, 8);
  merges(r);
});

test('[item S] a run under another name or another kind never replaces it; one of its own name and kind does', () => {
  const r = review();
  run(r.notes, 'reviewer B', 'reviewer', 1, 2, 'stopped');
  run(r.notes, 'reviewer C', 'reviewer', 2, 3);
  run(r.notes, 'reviewer B again', 'reviewer', 2, 3);
  for (const kind of reply.KINDS.filter((k) => k !== 'reviewer')) run(r.notes, 'reviewer B', kind, 3, 4);
  noVerdict(r, 'the stage "reviewer B" was stopped');
  run(r.notes, 'reviewer B', 'reviewer', 5, 6);
  merges(r);
});

test('[item S] the newest run is the last one started in the record, whatever the times say (a clock that went back)', () => {
  const r = review({ reviewers: 1 });
  const a = entry('reviewer A', 'reviewer', 1, 4, 'done');
  setStages(r.notes, [a, entry('reviewer B', 'reviewer', 1, 2, 'done'), entry('reviewer B', 'reviewer', 0.2, 0.5, 'failed')]);
  noVerdict(r, 'the stage "reviewer B" failed');
  setStages(r.notes, [a, entry('reviewer B', 'reviewer', 8, 9, 'failed'), entry('reviewer B', 'reviewer', 1, 2, 'done')]);
  merges(r);
});

test('[item S] an earlier run still open beside a later done one gives no verdict until it is closed by its id', () => {
  const r = review();
  const old = entry('reviewer B', 'reviewer', 1, 0, 'running');
  setStages(r.notes, [entry('reviewer A', 'reviewer', 1, 4, 'done'), old, entry('reviewer B', 'reviewer', 2, 5, 'done')]);
  noVerdict(r, 'the stage "reviewer B" did not end');
  reply.main(['stage', 'end', '--notes', r.notes, '--id', old.id, '--status', 'stopped'], 6 * MIN);
  merges(r);
});

test('[item S] a stage left running by a dead session: its id is printed, it closes as stopped, never as done, and runs again', () => {
  const r = review();
  const id = start(r.notes, 'reviewer B', 'reviewer', 1);
  const line = `RUNNING: reviewer B (reviewer) — id ${id}; only when its session is gone, close it: review-reply.mjs stage end --notes <notes> --id ${id} --status stopped; then run the stage again`;
  assert.ok(reply.main(['times', '--notes', r.notes]).out.split('\n').includes(line), 'times prints it');
  assert.ok(ask(r).report.split('\n').includes(line), 'the report prints it');
  assert.throws(() => reply.stageStart(r.notes, 'reviewer B', 'reviewer', 2 * MIN), new RegExp(`already running — id ${id}; .*--id ${id} --status stopped`));
  reply.main(['stage', 'end', '--notes', r.notes, '--id', id, '--status', 'stopped'], 3 * MIN);
  noVerdict(r, 'the stage "reviewer B" was stopped');
  // The session was alive after all: its own end comes too late, and nothing turns the closed run into a done one.
  const before = bytes(r.notes);
  assert.throws(() => reply.stageEnd(r.notes, id, 'done', 4 * MIN), /no running stage with id/);
  assert.equal(bytes(r.notes), before);
  assert.doesNotMatch(reply.main(['times', '--notes', r.notes]).out, /RUNNING:/);
  run(r.notes, 'reviewer B', 'reviewer', 5, 6);
  merges(r);
});

test('[item S] an id that is unknown, already ended or on two stages ends nothing and writes nothing', () => {
  const r = review();
  const twin = 'abcdefabcdef';
  const ended = entry('reviewer A', 'reviewer', 1, 4, 'done');
  setStages(r.notes, [ended, entry('reviewer B', 'reviewer', 1, 0, 'running', twin), entry('reviewer C', 'reviewer', 1, 0, 'running', twin)]);
  const before = bytes(r.notes);
  const close = (id) => () => reply.main(['stage', 'end', '--notes', r.notes, '--id', id, '--status', 'stopped'], 5 * MIN);
  assert.throws(close('0123456789ab'), /no running stage with id/);
  assert.throws(close(ended.id), /no running stage with id/);
  assert.throws(close('reviewer B'), /never a stage name/);
  assert.throws(close(twin), /is on more than one stage of this record/);
  assert.equal(bytes(r.notes), before);
  assert.doesNotMatch(reply.main(['times', '--notes', r.notes]).out, new RegExp(`--id ${twin}`), 'no line offers an id that is refused');
});

test('[item S] two runs of one reviewer are still one reviewer', () => {
  const r = review();
  run(r.notes, 'reviewer A', 'reviewer', 5, 6, 'failed');
  run(r.notes, 'reviewer A', 'reviewer', 6, 7);
  noVerdict(r, 'the reviewer stage did not finish (1 of 2 reviewers)');
  run(r.notes, 'reviewer B', 'reviewer', 7, 8);
  merges(r);
});

test('[item S] a tests stage that ran again still needs the saved passed run of this commit', () => {
  const r = review({ reviewers: 1, tests: 'some' });
  run(r.notes, 'touched tests', 'tests', 1, 2, 'failed');
  run(r.notes, 'touched tests', 'tests', 2, 3);
  noVerdict(r, 'the tests stage has no passed test run of this commit saved by the evidence helper');
  passedRun(r.notes, R.repo, A);
  noVerdict(r, 'the tests stage has no passed test run of this commit saved by the evidence helper');
  passedRun(r.notes, R.repo, B);
  merges(r);
});

test('[item S] a proof stage that ran again counts for its own finding only', () => {
  const r = review({ reviewers: 1 });
  findings.main(['add', '--file', r.file, '--severity', 'P2', '--where', 'src/a.js:1', '--text', 'The total rounds twice.', '--verified', 'test', '--how', 'test/total.test.js fails', '--by', 'reviewer A:P2']);
  run(r.notes, 'proof F2', 'proof', 4, 5, 'failed');
  run(r.notes, 'proof F2', 'proof', 5, 6);
  noVerdict(r, 'the proof stage of F1 did not run (one proof stage named for each confirmed finding, such as "proof F1")');
  run(r.notes, 'proof F1', 'proof', 6, 7, 'failed');
  noVerdict(r, 'the stage "proof F1" failed');
  run(r.notes, 'proof F1', 'proof', 7, 8);
  merges(r);
});

/** A review with one P1 finding F1, its proof stage, and one done run of its check. */
function checked() {
  const r = review({ reviewers: 1 });
  findings.main(['add', '--file', r.file, '--severity', 'P1', '--where', 'src/a.js:1', '--text', 'A guest reads orders.', '--verified', 'session', '--session', 'check F1', '--by', 'reviewer A:P1']);
  run(r.notes, 'proof F1', 'proof', 4, 5);
  run(r.notes, 'check F1', 'check', 4, 5);
  const dismiss = () => findings.main(['dismiss', '--file', r.file, '--id', 'F1', '--repo', R.repo, '--session', 'check F1', '--at', 'src/a.js:1', '--why', 'line 1 answers 404 first']);
  return { ...r, dismiss };
}

test('[item S] a dismissal by an older run of a check that ran again no longer counts; the newest run dismisses anew', () => {
  const r = checked();
  r.dismiss();
  run(r.notes, 'check F2', 'check', 5, 6);
  run(r.notes, 'check F1', 'other', 5, 6);
  merges(r, 'a run under another name or kind leaves the dismissal');
  run(r.notes, 'Check  F1', 'check', 6, 7);
  const got = ask(r);
  assert.equal(got.first, 'Verdict: DO NOT MERGE (medium review: a short change).');
  assert.match(got.report, /dismissal by "check F1" does not count now: that check ran again after it; its newest run decides/);
  assert.match(findings.main(['verdict', '--file', r.file]), /^VERDICT FROM FINDINGS: DO NOT MERGE/);
  assert.match(r.dismiss(), /^RECORDED: F1 dismissed by the checking session "check F1"/);
  merges(r);
});

test('[item S] a check whose newest run failed or still runs dismisses nothing; its next done run does', () => {
  const r = checked();
  const saved = fs.readFileSync(r.file, 'utf8');
  run(r.notes, 'check F1', 'check', 5, 6, 'failed');
  assert.throws(r.dismiss, /"check F1" is no finished check stage of this review's commit/);
  const id = start(r.notes, 'check F1', 'check', 6);
  assert.throws(r.dismiss, /"check F1" is no finished check stage of this review's commit/);
  assert.equal(fs.readFileSync(r.file, 'utf8'), saved, 'nothing is recorded');
  reply.stageEnd(r.notes, id, 'done', 7 * MIN);
  r.dismiss();
  merges(r);
});

test('[item S] a done run in the record of another commit or an earlier plan replaces nothing', () => {
  const r = review();
  openPlan(r.notes, A, { level: 'medium', reviewers: 2, tests: 'none' });
  run(r.notes, 'reviewer B', 'reviewer', 1, 2);
  openPlan(r.notes, B, { level: 'medium', reviewers: 2, tests: 'none' });
  run(r.notes, 'reviewer A', 'reviewer', 1, 4);
  run(r.notes, 'reviewer B', 'reviewer', 3, 4, 'failed');
  noVerdict(r, 'the stage "reviewer B" failed');
  run(r.notes, 'reviewer B', 'reviewer', 5, 6);
  const plan = path.join(r.notes, 'review-plan.json'), saved = fs.readFileSync(plan, 'utf8');
  fs.writeFileSync(plan, saved.replace(B, A));
  noVerdict(r, 'the stage record is not the one the plan opened for its commit');
  fs.writeFileSync(plan, saved);
  merges(r);
});

test('[item S] old and odd records: a run with no id is replaced by name and kind; one with no known kind, name or status never', () => {
  const r = review({ reviewers: 1 });
  const a = entry('reviewer A', 'reviewer', 1, 4, 'done');
  const bare = (name, kind, end, status) => { const { id, ...rest } = entry(name, kind, 1, end, status); return rest; };
  for (const [name, kind] of [['x', undefined], ['x', 'typo'], [undefined, 'reviewer'], ['  ', 'reviewer']]) {
    setStages(r.notes, [a, bare(name, kind, 2, 'failed'), bare(name, kind, 3, 'done')]);
    assert.equal(ask(r).code, 1, `${name} ${kind}`);
    assert.doesNotMatch(ask(r).report, /ran again/, `${name} ${kind}`);
  }
  setStages(r.notes, [a, bare('x', 'other', 2, 'running'), bare('x', 'other', 3, 'done')]);
  assert.equal(ask(r).code, 1, 'an ended run with no status of an end');
  setStages(r.notes, [a, bare('x', 'other', 0, 'running')]);
  noVerdict(r, 'the stage "x" did not end');
  assert.match(ask(r).report, /^RUNNING: x \(other\) — it has no id of its own, so it cannot be closed; a new plan/m);
  setStages(r.notes, [a, bare('x', 'other', 2, 'failed'), bare('x', 'other', 3, 'done')]);
  merges(r);
});

test('[item S] writers at once: one new run of a stopped stage starts, and one of two ends of it is taken', async () => {
  const r = review();
  run(r.notes, 'reviewer B', 'reviewer', 1, 2, 'stopped');
  const cli = (...argv) => new Promise((resolve) => {
    const c = spawn(process.execPath, [replyFile, 'stage', ...argv, '--notes', r.notes], { windowsHide: true, stdio: 'ignore' });
    c.on('close', resolve);
  });
  const again = () => cli('start', '--name', 'reviewer B', '--kind', 'reviewer');
  assert.deepEqual((await Promise.all([again(), again(), again()])).sort(), [0, 2, 2]);
  const open = findings.readRecord(r.notes).stages.filter((s) => !s.end);
  assert.equal(open.length, 1);
  const end = (status) => cli('end', '--id', open[0].id, '--status', status);
  assert.deepEqual((await Promise.all([end('stopped'), end('stopped')])).sort(), [0, 2]);
  assert.equal(findings.readRecord(r.notes).stages.length, 3, 'no run is lost');
  noVerdict(r, 'the stage "reviewer B" was stopped');
  assert.equal(await again(), 0);
  assert.equal(await cli('end', '--id', findings.readRecord(r.notes).stages.at(-1).id), 0);
  merges(r);
});
