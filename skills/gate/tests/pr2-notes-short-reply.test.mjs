// 2026-12-12 (owner, PR 2 FAST PATH item 5, D5): "Accept the owner's short reply" and "No question in the middle of a
// task". A reply of any length counts (one word as "go", "yes", "ok", "keep"): short words count only as the owner's
// whole newest message, so "go" inside "do not go" never counts. The one-job size check asks nothing mid-task: the work
// goes on as one job by default and the question waits for the end list. An end-list item waits with its safe default.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// A namespace import: on code without ownerTyped the test that needs it fails by its first assertion, not a load error.
import * as notesLib from '../scripts/notes.mjs';
const { judgeAnswers } = notesLib;
function ownerTyped(...args) {
  assert.equal(typeof notesLib.ownerTyped, 'function', 'notes.mjs exports ownerTyped');
  return notesLib.ownerTyped(...args);
}
import { keep, keptWords, verdict } from '../scripts/one-job.mjs';
// A namespace import: on code without oneJobView the test that needs it fails by its first assertion, not a load error.
import * as preReview from '../scripts/pre-review.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const notesScript = path.join(here, '..', 'scripts', 'notes.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-notes-short-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects') };
delete env.CLAUDE_CODE_SESSION_ID;
let n = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++n) + '-'));

// A session log whose owner messages are the given texts, oldest first (the shape the scanner reads as typed by a human).
const at = (i) => new Date(Date.UTC(2026, 11, 12, 9, 0, 0) + i * 1000).toISOString();
function sessionLog(messages) {
  const file = path.join(fresh('log'), 'session.jsonl');
  fs.writeFileSync(file, messages.map((text, i) => JSON.stringify({ type: 'user', message: { role: 'user', content: text }, timestamp: at(i), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }) + '\n').join(''));
  return file;
}
const run = (cwd, args) => spawnSync(process.execPath, [notesScript, ...args], { cwd, encoding: 'utf8', windowsHide: true, env });

// 2026-12-12 (Codex review PR 110 F7, PR text D5): "an open reviewer note still needs 8 characters" on every path; the
// report-files path closed it with "ok". Short words still answer an end-list note (the next test).
test('D5: a one-word owner reply does not close an open note (report files): the 8-character floor holds', () => {
  const list = [{ n: 1, kind: 'Gap', text: 'Gap — a.js:2 — no test for 0', state: 'open' }];
  Object.assign(list, { source: 'reports', checked: false, scan: null });
  for (const words of ['go', 'yes', 'ok']) {
    const r = judgeAnswers(list, { user: [1], words });
    assert.equal(r.refused.length, 1, words);
    assert.deepEqual(r.lines, [], words);
  }
  // Still no empty answer.
  assert.equal(judgeAnswers(list, { user: [1], words: '   ' }).refused.length, 1);
});

test('D5: a one-word owner answer to an end-list note is accepted when the owner typed it', () => {
  const list = [{ n: 6, kind: 'Gap', text: 'Gap — b.js:3 — a padded role', state: 'end-list' }];
  Object.assign(list, { source: 'session', checked: true, scan: {} });
  const r = judgeAnswers(list, { user: [6], words: 'yes', ownerSaid: () => true });
  assert.deepEqual(r.refused, []);
  assert.deepEqual(r.lines.map((l) => l.line), ['NOTE 6: user — "yes"']);
});

test('D5: short words count only as the owner\'s whole newest message; longer words as before', () => {
  assert.equal(ownerTyped('yes', { transcript: sessionLog(['plan it', 'yes']) }), true);
  assert.equal(ownerTyped('Yes.', { transcript: sessionLog(['plan it', 'yes']) }), true, 'the end mark and case aside');
  assert.equal(ownerTyped('yes', { transcript: sessionLog(['yes', 'wait, not yet']) }), false, 'an older "yes" does not count');
  assert.equal(ownerTyped('go', { transcript: sessionLog(['do not go']) }), false, 'never part of a message');
  assert.equal(ownerTyped('keep it as one job', { transcript: sessionLog(['ok. keep it as one job, thanks']) }), true);
});

// 2026-12-16 (Codex review PR 113, family 28): a one-word reply is a decision only as the owner's plain yes to Sanad's own
// saved yes/no question ("Keep it as one job?"), typed right after the message that ends with it; "keep" is no yes word,
// so it is not sure now. The log's times come after the question is saved.
// 2026-12-16 (Codex review PR 113, family 28, round 2): the question is saved for the decision it asks (--for one-job).
function askedLog(notes, question, turns) {
  const saved = run(fresh('cwd'), ['ask-yn', '--question', question, '--for', 'one-job', '--notes', notes]);
  assert.equal(saved.status, 0, saved.stdout + saved.stderr);
  const base = Date.now() + 2000;
  const file = path.join(fresh('log'), 'session.jsonl');
  fs.writeFileSync(file, turns.map(([who, text], i) => JSON.stringify(who === 'sanad'
    ? { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: new Date(base + i * 1000).toISOString() }
    : { type: 'user', message: { role: 'user', content: text }, timestamp: new Date(base + i * 1000).toISOString(), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + i }) + '\n').join(''));
  return file;
}
test('D5: decide takes a one-word reply for the one-job question; words the owner did not type are refused', () => {
  const ONE_JOB_Q = 'Keep it as one job?';
  const cwd = fresh('cwd');
  const decisionsOf = (notes) => (fs.existsSync(path.join(notes, 'decisions.json')) ? JSON.parse(fs.readFileSync(path.join(notes, 'decisions.json'), 'utf8')).decisions : []);
  const yes = fresh('notes');
  const ok = run(cwd, ['decide', '--kind', 'one-job', '--words', 'yes', '--notes', yes, '--transcript', askedLog(yes, ONE_JOB_Q, [['sanad', '450 logic lines.\n' + ONE_JOB_Q], ['owner', 'yes']])]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.deepEqual(decisionsOf(yes).map((d) => [d.kind, d.words, d.question]), [['one-job', 'yes', ONE_JOB_Q]]);
  // "keep" typed right after the question is no plain yes: not sure, nothing written.
  const keepWord = fresh('notes');
  const kept = run(cwd, ['decide', '--kind', 'one-job', '--words', 'keep', '--notes', keepWord, '--transcript', askedLog(keepWord, ONE_JOB_Q, [['sanad', ONE_JOB_Q], ['owner', 'keep']])]);
  assert.equal(kept.status, 1, kept.stdout + kept.stderr);
  assert.match(kept.stderr, /^NOT SURE: ask the owner once more/m);
  assert.deepEqual(decisionsOf(keepWord), []);
  // A yes the owner then overtook with another message is refused.
  const notes = fresh('notes');
  const no = run(cwd, ['decide', '--kind', 'one-job', '--words', 'yes', '--notes', notes, '--transcript', askedLog(notes, ONE_JOB_Q, [['sanad', ONE_JOB_Q], ['owner', 'yes'], ['owner', 'no, split it']])]);
  assert.equal(no.status, 1, no.stdout + no.stderr);
  assert.match(no.stderr, /^REFUSED: these words are not in any message the owner typed/m);
  assert.deepEqual(decisionsOf(notes), []);
});

test('D5: the one-job check asks nothing mid-task: over the line it goes on as one job and the question waits for the end list', async () => {
  assert.equal(typeof preReview.oneJobView, 'function', 'oneJobView is exported');
  const r = verdict({ lines: 450, codeFiles: 12 }, '');
  assert.doesNotMatch(r.text, /Ask the user/);
  assert.match(r.text, /Not asked now \(no question in the middle of a task\): the work goes on as one job by default\./);
  assert.match(r.text, /END LIST: ask the user "Split it, or keep it as one job\?"/);
  // The checks before review read it as a pass with the safe default saved (pre-review.mjs oneJobView).
  const v = await preReview.oneJobView({ code: r.code, out: r.text }, fresh('notes'));
  assert.equal(v.code, 0);
  assert.match(v.out, /^ONE JOB DECIDED: 450 logic lines in 12 code files — /);
});

test('D5: a one-word keep is saved on the branch; no words is refused', () => {
  const repo = fresh('repo');
  execFileSync('git', ['init', '-q', '-b', 'feat'], { cwd: repo, env });
  assert.equal(keep(repo, 'ok'), 'feat');
  assert.equal(keptWords(repo), 'ok');
  assert.throws(() => keep(repo, '  '), /needs the user's own words/);
});

test('D5: an end-list question asked before the re-check is not asked now: it waits with its safe default', () => {
  const notes = fresh('notes');
  const cwd = fresh('cwd');
  const report = path.join(fresh('reports'), 'review.md');
  fs.writeFileSync(report, ['RECOMMEND: FAIL', '', 'NOTES (max 5):', 'Question | src/b.ts:2 | should a blank title be saved? | it is saved now', 'END NOTES', ''].join('\n'));
  // A full review, then a fix round whose re-check has not reported yet.
  fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ pins: [{ round: 1, kind: 'full', at: at(0) }, { round: 2, kind: 'recheck', at: at(5) }] }));
  const r = run(cwd, ['ask', '--notes', notes, '--reports', report]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^END LIST LATER: .*ask nothing now: go on with each item's safe default below/m);
  assert.match(r.stdout, /^for later: \[N\d+\] .*should a blank title be saved\? .*· Safe default until then: no change for this point until the owner answers at the end$/m);
  assert.doesNotMatch(r.stdout, /^ASK NOW/m);
});
