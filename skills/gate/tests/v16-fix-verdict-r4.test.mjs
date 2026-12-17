import './safe-env.mjs';
// Round 4 (verified Codex findings on PR 114, pr-findings.mjs and review-reply.mjs): the short reply keeps plain words
// (only a path, a file name or a line number is cut); the reply and the standalone verdict read the plan, the stage
// record and the findings twice and give no verdict when any changed between; --by names each reviewer stage once, one
// to one, and a finding that misses a reviewer stage gives NOT COMPLETE; a check that is another finding's checking
// session, or that bears a reporting reviewer's name, never dismisses; a dismissal is tied to its check stage's id.
// Temp folders and the test's own git repository only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as findings from '../scripts/pr-findings.mjs';
import * as reply from '../scripts/review-reply.mjs';
import { tempRoot, cleanRoots, makeRepo, codeText } from './v16-fixture.mjs';
import { openPlan, ran } from './v16-fix-plan-record.mjs';

test.after(cleanRoots);
const MIN = 60000;
const B = 'b'.repeat(40);
let n = 0;
const notesDir = () => path.join(tempRoot('v16-verdict-r4'), `notes-${++n}`);
const add = (file, ...a) => findings.main(['add', '--file', file, ...a]);
const verdict = (file) => findings.verdictOf(findings.readFindings(file));

test('r4 1: plain words stay; only a path, a file name or a line number is cut', () => {
  for (const text of ['Guests can DELETE any order', 'Profile edits delete every account', 'The endpoint returns 500 for a guest']) {
    assert.equal(reply.plainWords(text), text, text);
  }
  for (const text of ['Fails at line 42', 'See lines 3 to 5', 'Fails at :12', 'The Dockerfile ships it', 'Check CODEOWNERS first']) {
    assert.equal(reply.plainWords(text), 'see the details', text);
  }
});

/** Calls `fn` once, right after the first read of `file`; returns the restore function. */
function afterFirstRead(file, fn) {
  const real = fs.readFileSync;
  let fired = false;
  fs.readFileSync = function (f, ...rest) {
    const out = real.call(this, f, ...rest);
    if (!fired && path.resolve(String(f)) === path.resolve(file)) { fired = true; fn(); }
    return out;
  };
  return () => { fs.readFileSync = real; assert.ok(fired, `${file} was read`); };
}

test('r4 2: a new plan of the same commit while the reply reads gives no verdict', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'none', reviewers: 1 });
  const restore = afterFirstRead(path.join(notes, 'review-plan.json'), () => {
    openPlan(notes, B, { tests: 'none', reviewers: 2, level: 'medium' });
    ran(reply, notes, 'claude', 'reviewer', 0, 3 * MIN);
  });
  let out;
  try { out = reply.main(['reply', '--notes', notes, '--findings', rec.file]); } finally { restore(); }
  assert.equal(out.code, 1, out.out);
  assert.doesNotMatch(out.out, /Verdict: MERGE/);
});

test('r4 2: a finding recorded and its reviewer ended while the standalone verdict reads gives no MERGE', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'none' });
  const said = reply.stageStart(notes, 'claude', 'reviewer', 0);
  const id = / id ([0-9a-f]+)\b/.exec(said)[1];
  const restore = afterFirstRead(rec.file, () => {
    add(rec.file, '--severity', 'P2', '--where', 'src/a.js:2', '--text', 'A nit.', '--verified', 'code-only', '--by', 'claude:P2');
    reply.stageEnd(notes, id, 'done', 3 * MIN);
  });
  let out;
  try { out = findings.main(['verdict', '--file', rec.file]); } finally { restore(); }
  assert.doesNotMatch(out, /VERDICT FROM FINDINGS: MERGE/);
});

test('r4 4: one --by entry per reviewer stage; a finding that misses a reviewer stage gives NOT COMPLETE', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'none', reviewers: 2 });
  ran(reply, notes, 'claude review', 'reviewer', 0, 3 * MIN);
  ran(reply, notes, 'codex review', 'reviewer', 0, 3 * MIN);
  const base = ['--where', 'src/a.js:3', '--text', 'The owner check is skipped.', '--verified', 'session', '--session', 'check F1'];
  assert.throws(() => add(rec.file, ...base, '--severity', 'P2', '--by', 'review:P2'), /REFUSED: --by .*review.* names more than one reviewer stage/);
  assert.throws(() => add(rec.file, ...base, '--severity', 'P2', '--by', 'claude:P2,claude review:none,codex:none'), /REFUSED/);
  assert.equal(findings.readFindings(rec.file).findings.length, 0, 'nothing recorded');

  // A finding recorded after Codex alone; Claude's stage comes later.
  const late = notesDir();
  const r2 = openPlan(late, B, { tests: 'none', reviewers: 2 });
  ran(reply, late, 'codex', 'reviewer', 0, 3 * MIN);
  add(r2.file, ...base, '--severity', 'P2', '--by', 'codex:P2');
  ran(reply, late, 'claude', 'reviewer', 0, 4 * MIN);
  const v = verdict(r2.file);
  assert.equal(v.verdict, 'NOT COMPLETE');
  assert.match(v.unsure.join('; '), /F1 --by misses the reviewer stage "claude"/);
  // The same finding added again with Claude's severity: one finding, raised to P1.
  assert.match(add(r2.file, ...base, '--severity', 'P1', '--by', 'claude:P1'), /^RECORDED: F1 · reviewers added: claude \(severity P1\)/);
  const after = findings.readFindings(r2.file).findings;
  assert.deepEqual([after.length, after[0].severity, after[0].by.length], [1, 'P1', 2]);
  assert.equal(verdict(r2.file).verdict, 'DO NOT MERGE');
  // A saved reviewer's severity is never changed by a second add.
  assert.throws(() => add(r2.file, ...base, '--severity', 'P1', '--by', 'codex:none,claude:P1'), /REFUSED: codex is already recorded for F1 with severity P2/);
});

const r = makeRepo('verdict-r4', { 'src/guard.js': codeText(20, 'guard') });
const C = r.write({ 'src/guard.js': codeText(20, 'g') }, 'guard: new names');
const dismiss = (file, id, session, at = 'src/guard.js:14') => findings.main(['dismiss', '--file', file, '--id', id, '--repo', r.repo, '--session', session, '--at', at, '--why', 'line 14 returns 404 first']);

test('r4 5: the check that confirmed one finding never dismisses another; a reviewer\'s own check never dismisses', () => {
  const notes = notesDir();
  const rec = openPlan(notes, C);
  ran(reply, notes, 'claude', 'reviewer', 0, 3 * MIN);
  for (const name of ['check F1', 'check F2', 'claude second look']) ran(reply, notes, name, 'check', 3 * MIN, 4 * MIN);
  add(rec.file, '--severity', 'P1', '--where', 'src/guard.js:14', '--text', 'A guest gets in.', '--verified', 'session', '--session', 'check F1', '--by', 'claude:P1');
  add(rec.file, '--severity', 'P1', '--where', 'src/guard.js:3', '--text', 'The role is skipped.', '--verified', 'session', '--session', 'check F2', '--by', 'claude:P1');
  assert.throws(() => dismiss(rec.file, 'F2', 'check F1', 'src/guard.js:3'), /REFUSED: "check F1" is the checking session of F1/);
  assert.throws(() => dismiss(rec.file, 'F1', 'claude second look'), /REFUSED: "claude second look" reported this finding/);
  assert.equal(verdict(rec.file).dismissed.length, 0, 'nothing dismissed');
  // A dismissal made before another finding named that check as its own session stops counting.
  ran(reply, notes, 'check X', 'check', 4 * MIN, 5 * MIN);
  dismiss(rec.file, 'F2', 'check X', 'src/guard.js:3');
  assert.equal(verdict(rec.file).dismissed.length, 1);
  add(rec.file, '--severity', 'P2', '--where', 'src/guard.js:5', '--text', 'A nit.', '--verified', 'session', '--session', 'check X', '--by', 'claude:P2');
  assert.equal(verdict(rec.file).dismissed.length, 0);
});

test('r4 6: a dismissal counts only with its own check stage, never a later stage of the same name', () => {
  const notes = notesDir();
  const rec = openPlan(notes, C);
  ran(reply, notes, 'claude', 'reviewer', 0, 3 * MIN);
  ran(reply, notes, 'check F1', 'check', 3 * MIN, 4 * MIN);
  add(rec.file, '--severity', 'P1', '--where', 'src/guard.js:14', '--text', 'A guest gets in.', '--verified', 'session', '--session', 'look F1', '--by', 'claude:P1');
  dismiss(rec.file, 'F1', 'check F1');
  assert.equal(verdict(rec.file).dismissed.length, 1);
  // A new plan of the same commit; a new "check F1" ran and confirmed F1 (it dismissed nothing).
  openPlan(notes, C);
  ran(reply, notes, 'claude', 'reviewer', 0, 3 * MIN);
  ran(reply, notes, 'check F1', 'check', 3 * MIN, 4 * MIN);
  const v = verdict(rec.file);
  assert.deepEqual([v.verdict, v.dismissed.length], ['DO NOT MERGE', 0]);
  // The mark that no longer counts does not block a dismissal by a check of the new record.
  ran(reply, notes, 'check again', 'check', 4 * MIN, 5 * MIN);
  assert.match(dismiss(rec.file, 'F1', 'check again'), /^RECORDED: F1 dismissed/);
  assert.equal(verdict(rec.file).dismissed.length, 1);
});

// ---- Round 4, Codex check of this diff. ----
test('r4b 1: a plan changed and changed back while the reply reads gives no verdict', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'none', reviewers: 2, level: 'medium' });
  ran(reply, notes, 'claude', 'reviewer', 0, 3 * MIN);
  const planFile = path.join(notes, 'review-plan.json');
  const a = fs.readFileSync(planFile, 'utf8');
  const b = JSON.stringify({ ...JSON.parse(a), reviewers: 1, level: 'small' });
  const put = (text) => { fs.writeFileSync(`${planFile}.t`, text); fs.renameSync(`${planFile}.t`, planFile); };
  const real = fs.readFileSync;
  let reads = 0, out;
  fs.readFileSync = function (f, ...rest) {
    if (path.resolve(String(f)) !== path.resolve(planFile) || ++reads !== 2) return real.call(this, f, ...rest);
    put(b);
    const got = real.call(this, f, ...rest);
    put(a);
    return got;
  };
  try { out = reply.main(['reply', '--notes', notes, '--findings', rec.file]); } finally { fs.readFileSync = real; }
  assert.ok(reads >= 2, 'the plan was read twice');
  assert.doesNotMatch(out.out, /Verdict: MERGE/);
});

test('r4b 4: a reviewer stage name with a path is never shown by the "not sure" reply line', () => {
  const notes = notesDir();
  const rec = openPlan(notes, B, { tests: 'none', reviewers: 2, level: 'medium' });
  ran(reply, notes, 'codex', 'reviewer', 0, 3 * MIN);
  add(rec.file, '--severity', 'P2', '--where', 'src/a.js:3', '--text', 'A nit.', '--verified', 'code-only', '--by', 'codex:P2');
  ran(reply, notes, 'claude src/payments.js:47', 'reviewer', 0, 4 * MIN);
  const out = reply.main(['reply', '--notes', notes, '--findings', rec.file]);
  assert.equal(out.code, 1, out.out);
  assert.doesNotMatch(out.out, /payments|\.js|:47/);
});

test('r4b 5, 6, 7: a re-add raises a reviewer from none, never lowers one, never changes the verification, and a raise undoes a dismissal', () => {
  const notes = notesDir();
  const rec = openPlan(notes, C, { tests: 'none', reviewers: 2, level: 'medium' });
  ran(reply, notes, 'claude', 'reviewer', 0, 3 * MIN);
  ran(reply, notes, 'codex', 'reviewer', 0, 3 * MIN);
  const base = ['--where', 'src/guard.js:14', '--text', 'A guest gets in.', '--verified', 'session', '--session', 'look F1'];
  add(rec.file, ...base, '--severity', 'P2', '--by', 'codex:P2,claude:none');
  // 5: Claude reports it later at P1: the saved none is raised.
  assert.match(add(rec.file, ...base, '--severity', 'P1', '--by', 'claude:P1'), /^RECORDED: F1 · reviewers added: claude \(severity P1\)/);
  assert.deepEqual([findings.readFindings(rec.file).findings[0].severity, verdict(rec.file).verdict], ['P1', 'DO NOT MERGE']);
  assert.throws(() => add(rec.file, ...base, '--severity', 'P1', '--by', 'codex:none,claude:P1'), /REFUSED: codex is already recorded for F1 with severity P2/);
  // 6: a re-add with another verification is refused; the saved one stays.
  assert.throws(() => add(rec.file, '--where', 'src/guard.js:14', '--text', 'A guest gets in.', '--verified', 'session', '--session', 'X', '--severity', 'P1', '--by', 'claude:P1'), /REFUSED: F1 is already recorded verified/);
  assert.equal(findings.readFindings(rec.file).findings[0].session, 'look F1');
  // 7: a dismissal, then a reviewer raises the finding: the dismissal is removed, a check decides again.
  ran(reply, notes, 'check F1', 'check', 3 * MIN, 4 * MIN);
  dismiss(rec.file, 'F1', 'check F1');
  assert.equal(verdict(rec.file).verdict, 'MERGE');
  assert.match(add(rec.file, ...base, '--severity', 'P0', '--by', 'codex:P0'), /its dismissal is removed/);
  assert.deepEqual([verdict(rec.file).verdict, verdict(rec.file).dismissed.length], ['DO NOT MERGE', 0]);
});

test('r4b 3: a reviewer\'s whole multiword name inside a check\'s name never dismisses its finding', () => {
  const notes = notesDir();
  const rec = openPlan(notes, C);
  ran(reply, notes, 'claude review', 'reviewer', 0, 3 * MIN);
  ran(reply, notes, 'claude review second look', 'check', 3 * MIN, 4 * MIN);
  add(rec.file, '--severity', 'P1', '--where', 'src/guard.js:14', '--text', 'A guest gets in.', '--verified', 'session', '--session', 'look F1', '--by', 'claude review:P1');
  assert.throws(() => dismiss(rec.file, 'F1', 'claude review second look'), /REFUSED: "claude review second look" reported this finding/);
});

// ---- Round 4, finding 3 (owner: "Add it."): a tests stage counts only with a passed evidence receipt of the commit. ----
const tree = (commit) => r.git('rev-parse', `${commit}^{tree}`);
let runs = 0;
// A receipt as evidence.mjs writes it: <notes>/evidence/check-<id>/metadata.json.
function receipt(notes, { of, args, status = 'passed', after = of }) {
  const dir = path.join(notes, 'evidence', `check-r4-${++runs}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify({ runId: `run-${runs}`, executable: process.execPath, args, cwd: r.repo,
    source: { toplevel: r.repo, treeBefore: tree(of), treeAfter: tree(after) }, status, nativeExitCode: status === 'passed' ? 0 : 1, reason: null }));
}
function testsReview(mode, files = []) {
  const notes = notesDir();
  const rec = openPlan(notes, C, { tests: mode });
  const planFile = path.join(notes, 'review-plan.json');
  fs.writeFileSync(planFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(planFile, 'utf8')), tests: { mode, files } }));
  ran(reply, notes, 'claude', 'reviewer', 0, 3 * MIN);
  ran(reply, notes, 'touched tests', 'tests', 0, 2 * MIN);
  const first = () => reply.main(['reply', '--notes', notes, '--findings', rec.file]).out.split('\n')[0];
  return { notes, rec, first };
}

test('r4 3: a tests stage with no passed receipt of the commit, or of another tree, or for other files, gives no verdict', () => {
  const w = testsReview('some', ['test/guard.test.js']);
  assert.equal(w.first(), 'Review not finished: the tests stage has no passed test run of this commit saved by the evidence helper.');
  receipt(w.notes, { of: r.first, args: ['--test', 'test/guard.test.js'] });
  receipt(w.notes, { of: C, args: ['--test', 'test/guard.test.js'], status: 'failed' });
  receipt(w.notes, { of: C, after: r.first, args: ['--test', 'test/guard.test.js'] });
  assert.equal(w.first(), 'Review not finished: the tests stage has no passed test run of this commit saved by the evidence helper.');
  receipt(w.notes, { of: C, args: ['--test', 'test/other.test.js'] });
  assert.equal(w.first(), 'Review not finished: a test file the plan names has no passed run of this commit saved by the evidence helper.');
  assert.equal(findings.main(['verdict', '--file', w.rec.file]).split('\n')[0].startsWith('VERDICT FROM FINDINGS: MERGE'), false);
  receipt(w.notes, { of: C, args: ['--test', 'test/guard.test.js'] });
  assert.equal(w.first(), 'Verdict: MERGE (small review: a short change).');
  assert.match(findings.main(['verdict', '--file', w.rec.file]), /^VERDICT FROM FINDINGS: MERGE/);
});

test('r4 3: with no files listed (CI green, whole suite) a passed receipt of the commit counts; new proof files beside it are fine, a changed file is not', () => {
  for (const mode of ['ci', 'today', 'all']) {
    const w = testsReview(mode);
    assert.match(w.first(), /^Review not finished: the tests stage has no passed test run/);
    receipt(w.notes, { of: C, args: ['--test'] });
    assert.equal(w.first(), 'Verdict: MERGE (small review: a short change).', mode);
  }
  const head = r.git('rev-parse', 'HEAD');
  const withProof = r.write({ 'test/proof.test.js': 'export {};\n' }, 'a proof file');
  const changed = r.write({ 'test/proof.test.js': null, 'src/guard.js': codeText(20, 'other') }, 'a changed file');
  r.git('reset', '-q', '--hard', head);
  const a = testsReview('ci');
  receipt(a.notes, { of: withProof, args: ['--test'] });
  assert.equal(a.first(), 'Verdict: MERGE (small review: a short change).');
  const b = testsReview('ci');
  receipt(b.notes, { of: changed, args: ['--test'] });
  assert.match(b.first(), /^Review not finished: the tests stage has no passed test run/);
});

test('r4b 9, 10: "line number 42" and a known file name with no extension (Brewfile) are cut', () => {
  for (const text of ['The check at line number 42 is skipped', 'The Brewfile installs the wrong tool', 'The Podfile pins it']) {
    assert.equal(reply.plainWords(text), 'see the details', text);
  }
});
