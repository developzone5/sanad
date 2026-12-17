import './safe-env.mjs';
// 2026-12-16 (Codex review PR 114, family 48): a finding is dismissed once, only by a check stage that ran and finished on
// the record's own commit (its entry in the stage record, written by review-reply.mjs stage start|end --kind check), and only
// at a file and line that exist in that commit (git cat-file blob <commit>:<file>, the line in 1..its line count; the
// path may hold spaces). Items: R17, R18, R19 (and RS1). The test's own git repository and temp folders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as findings from '../scripts/pr-findings.mjs';
import * as reply from '../scripts/review-reply.mjs';
import { tempRoot, cleanRoots, makeRepo, codeText } from './v16-fixture.mjs';
import { openPlan, ran } from './v16-fix-plan-record.mjs';

test.after(cleanRoots);
const MIN = 60000;
const r = makeRepo('dismiss', { 'src/guard.js': codeText(20, 'guard'), 'src/Order Entry.cs': 'class A {}\nclass B {}\n' });
const B = r.write({ 'src/guard.js': codeText(20, 'g') }, 'guard: new names');
let n = 0;

/** A review of B: the record the plan opens, a reviewer and the check stages named, and one P1 finding F1. */
function review(checks = [['check F1', 'done']]) {
  const notes = path.join(tempRoot('v16-dismiss'), `notes-${++n}`);
  const rec = openPlan(notes, B);
  ran(reply, notes, 'claude review', 'reviewer', 0, 3 * MIN);
  for (const [name, status] of checks) ran(reply, notes, name, 'check', 3 * MIN, 4 * MIN, status);
  findings.main(['add', '--file', rec.file, '--severity', 'P1', '--where', 'src/guard.js:14', '--text', 'The guard lets a guest in.', '--verified', 'session', '--session', 'check F1', '--by', 'claude:P1']);
  const dismiss = (...a) => findings.main(['dismiss', '--file', rec.file, '--id', 'F1', '--repo', r.repo, '--why', 'line 14 returns 404 first', ...a]);
  return { notes, rec, dismiss, verdict: () => findings.verdictOf(findings.readFindings(rec.file)) };
}

test('R17: only a check stage that ran and finished on this commit dismisses a finding', () => {
  const w = review([['check F1', 'done'], ['check F2', 'failed'], ['claude', 'done']]);
  for (const session of ['check-does-not-exist', 'check F2', 'claude review']) {
    assert.throws(() => w.dismiss('--session', session, '--at', 'src/guard.js:14'), /REFUSED: ".*" is no finished check stage of this review's commit/, session);
  }
  // A reviewer named in --by never dismisses its own finding, even with a check stage of that name.
  assert.throws(() => w.dismiss('--session', 'claude', '--at', 'src/guard.js:14'), /REFUSED: "claude" reported this finding/);
  // A check stage of an earlier record of the same folder (the plan opened a fresh one since) never counts.
  openPlan(w.notes, B);
  assert.throws(() => w.dismiss('--session', 'check F1', '--at', 'src/guard.js:14'), /no finished check stage/);
  assert.equal(w.verdict().dismissed.length, 0);
  // A findings file of another commit beside this record: not the record, nothing to dismiss.
  const other = path.join(w.notes, `findings-${r.first}.json`);
  fs.copyFileSync(w.rec.file, other);
  assert.throws(() => findings.main(['dismiss', '--file', other, '--id', 'F1', '--repo', r.repo, '--session', 'check F1', '--at', 'src/guard.js:14', '--why', 'w']), /is not a review record the plan opened for a commit/);
});

test('R18, RS1: the file and line must exist in the reviewed commit', () => {
  const w = review();
  for (const at of ['src/guard.js:0', 'src/guard.js:21', 'src/guard.js:3-2', 'src/guard.js:19-21', 'src/nothere.js:3', 'src:1', 'src/guard.js', 'somewhere']) {
    assert.throws(() => w.dismiss('--session', 'check F1', '--at', at), /REFUSED: a dismissal names a file and line that exist in the reviewed commit/, at);
  }
  assert.throws(() => findings.main(['dismiss', '--file', w.rec.file, '--id', 'F1', '--session', 'check F1', '--at', 'src/guard.js:14', '--why', 'w']), /--repo <the review worktree>/, 'no --repo: not sure');
  assert.equal(w.verdict().dismissed.length, 0, 'every refusal recorded nothing');
  assert.match(w.dismiss('--session', 'check F1', '--at', 'src/Order Entry.cs:2'), /^RECORDED: F1 dismissed by the checking session "check F1" at src\/Order Entry\.cs:2/);
  const v = w.verdict();
  assert.deepEqual([v.verdict, v.dismissed.length], ['MERGE', 1]);
});

test('R19: a finding is dismissed once; a second dismissal is refused and the first stays', () => {
  const w = review([['check F1', 'done'], ['check again', 'done']]);
  w.dismiss('--session', 'check F1', '--at', 'src/guard.js:14');
  assert.throws(() => w.dismiss('--session', 'check again', '--at', 'src/guard.js:20'), /REFUSED: F1 was already dismissed by "check F1" at src\/guard\.js:14; a finding is dismissed once/);
  const d = findings.readFindings(w.rec.file).findings[0].dismissed;
  assert.deepEqual([d.session, d.at, d.why], ['check F1', 'src/guard.js:14', 'line 14 returns 404 first']);
});

test('48: a findings file no plan opened has nothing to dismiss', () => {
  const file = path.join(tempRoot('v16-dismiss-loose'), 'findings.json');
  findings.main(['add', '--file', file, '--severity', 'P1', '--where', 'src/guard.js:14', '--text', 'x', '--verified', 'code-only', '--by', 'claude:P1']);
  assert.throws(() => findings.main(['dismiss', '--file', file, '--id', 'F1', '--repo', r.repo, '--session', 'check F1', '--at', 'src/guard.js:14', '--why', 'w']), /is not a review record the plan opened for a commit/);
  assert.equal(fs.existsSync(file), true);
});

// ---- Round 3 (Codex check f114find, family 48). ----
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'pr-findings.mjs');
/** pr-findings.mjs as a child process; resolves { code, out }. */
const cli = (argv) => new Promise((resolve) => {
  const c = spawn(process.execPath, [script, ...argv], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { out += d; });
  c.on('close', (code) => resolve({ code, out: out.trim() }));
});
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('f114find 48: a saved dismissal counts only with its finished check stage in the record of now', () => {
  const w = review();
  w.dismiss('--session', 'check F1', '--at', 'src/guard.js:14');
  assert.equal(w.verdict().verdict, 'MERGE');
  // The same commit is planned again: its findings are kept, but the new record has no check stage.
  openPlan(w.notes, B);
  ran(reply, w.notes, 'claude review', 'reviewer', 0, 3 * MIN);
  const v = w.verdict();
  assert.deepEqual([v.verdict, v.blockers.length, v.dismissed.length], ['DO NOT MERGE', 1, 0]);
  assert.match(findings.report(findings.readFindings(w.rec.file)), /dismissal by "check F1" does not count now: no finished check stage of that name in this record/);
});

test('f114find 48: one check stage dismisses one finding only', () => {
  const w = review([['check F1', 'done'], ['check F2', 'done']]);
  findings.main(['add', '--file', w.rec.file, '--severity', 'P1', '--where', 'src/guard.js:3', '--text', 'The guard skips the role.', '--verified', 'session', '--session', 'check F2', '--by', 'claude:P1']);
  w.dismiss('--session', 'check F1', '--at', 'src/guard.js:14');
  assert.throws(() => findings.main(['dismiss', '--file', w.rec.file, '--id', 'F2', '--repo', r.repo, '--session', 'check F1', '--at', 'src/guard.js:3', '--why', 'w']),
    /REFUSED: the checking session "check F1" already dismissed F1; each finding needs a check of its own/);
  // A record that holds two dismissals by one session (written by hand) counts neither.
  const data = JSON.parse(fs.readFileSync(w.rec.file, 'utf8'));
  data.findings[1].dismissed = { ...data.findings[0].dismissed, at: 'src/guard.js:3' };
  fs.writeFileSync(w.rec.file, JSON.stringify(data));
  const v = w.verdict();
  assert.deepEqual([v.verdict, v.blockers.length, v.dismissed.length], ['DO NOT MERGE', 2, 0]);
});

test('f114find 48: two dismissals at once: one is recorded, the other is refused, and the first stays', async () => {
  const w = review([['check F1', 'done'], ['check again', 'done']]);
  const lock = `${w.rec.file}.lock`;
  fs.writeFileSync(lock, '');
  const both = [
    cli(['dismiss', '--file', w.rec.file, '--id', 'F1', '--repo', r.repo, '--session', 'check F1', '--at', 'src/guard.js:14', '--why', 'first']),
    cli(['dismiss', '--file', w.rec.file, '--id', 'F1', '--repo', r.repo, '--session', 'check again', '--at', 'src/guard.js:20', '--why', 'second']),
  ];
  await pause(600);
  fs.rmSync(lock, { force: true });
  const got = await Promise.all(both);
  assert.deepEqual(got.map((g) => g.code).sort(), [0, 2], JSON.stringify(got));
  const won = got.find((g) => g.code === 0).out;
  const d = findings.readFindings(w.rec.file).findings[0].dismissed;
  assert.ok(won.includes(`"${d.session}"`), `${won} / ${d.session}`);
  assert.match(got.find((g) => g.code === 2).out, /already dismissed/);
});

test('f114find 48: a dismissal never saves over a blocker recorded while it ran', async () => {
  const w = review();
  const lock = `${w.rec.file}.lock`;
  fs.writeFileSync(lock, '');
  // Another writer, holding the lock, reads the record and records a P0 while the dismissal waits.
  const data = JSON.parse(fs.readFileSync(w.rec.file, 'utf8'));
  const child = cli(['dismiss', '--file', w.rec.file, '--id', 'F1', '--repo', r.repo, '--session', 'check F1', '--at', 'src/guard.js:14', '--why', 'line 14 returns 404 first']);
  await pause(600);
  data.findings.push({ severity: 'P0', where: 'src/guard.js:2', text: 'Anyone deletes an order.', verified: 'session', session: 'check P0', by: [{ by: 'claude', severity: 'P0' }] });
  fs.writeFileSync(w.rec.file, JSON.stringify(data));
  fs.rmSync(lock, { force: true });
  const got = await child;
  assert.equal(got.code, 0, got.out);
  const saved = findings.readFindings(w.rec.file).findings;
  assert.deepEqual(saved.map((f) => [f.severity, Boolean(f.dismissed)]), [['P1', true], ['P0', false]]);
});
