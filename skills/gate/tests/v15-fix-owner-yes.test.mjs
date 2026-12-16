import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 28: G1, G5, G7, G8, G9, G10): the owner's yes/no words. An approval (push-now,
// drop-line, one-job --keep, size --down, a short note answer) counts only when it is read from the session log, the
// owner's newest typed message is, whole, one plain yes word, the assistant message just before it has Sanad's saved
// ask-yn question as its exact last line, the question was saved before the reply, no assistant or dialog turn came
// after it, and the decision keeps that saved question (never --question). With no session log the owner's words close
// no note and save no decision (NOT SURE). Every folder and log is a fresh temp one; no real session is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as notesModule from '../scripts/notes.mjs';
const m = new Proxy(notesModule, { get: (t, k) => { assert.ok(typeof k !== 'string' || k in t, `notes.mjs exports ${String(k)}`); return t[k]; } });

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-owner-yes-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const empty = fs.mkdtempSync(path.join(root, 'none-'));
process.env.SANAD_PROJECTS_DIR = empty;
process.env.SANAD_CODEX_DIR = empty;
const env = { ...process.env };
const cwd = fs.mkdtempSync(path.join(root, 'cwd-'));
const node = (file, args) => spawnSync(process.execPath, [path.join(scripts, file), ...args], { cwd, encoding: 'utf8', windowsHide: true, env });
const notesRun = (args) => node('notes.mjs', args);

// Times after the question is saved (now), so the order is the real one.
let base = Date.now() + 2000;
const at = (n) => new Date(base + n * 1000).toISOString();
const say = (text, n) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at(n) });
const userSays = (text, n) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(n), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + n });
const call = (id, name, input, n) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, timestamp: at(n) });
const toolResult = (id, content, n) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: false }] }, timestamp: at(n) });
let made = 0;
const session = (entries) => { const f = path.join(root, `session-${++made}.jsonl`); fs.writeFileSync(f, entries.map((e) => JSON.stringify(e) + '\n').join('')); return f; };

const QUESTION = 'Pushing feature/one → PR base staging. Approve?';
const BRIEF = 'What changed: one route.\nRisk: low.\n' + QUESTION;
// 2026-12-16 (Codex review PR 113, family 28, round 2): a push decision takes only a question saved for it (--for push-now).
const saved = (q = QUESTION, forWhat = '') => {
  const d = fs.mkdtempSync(path.join(root, 'notes-'));
  const r = notesRun(['ask-yn', '--question', q, ...(forWhat ? ['--for', forWhat] : []), '--notes', d]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  base = Date.now() + 2000;
  return d;
};
const decisionsOf = (d) => { try { return JSON.parse(fs.readFileSync(path.join(d, 'decisions.json'), 'utf8')).decisions; } catch { return []; } };

test('[G5] a plain "no" to the saved question is no approval: the short-reply check and lines.mjs --drop refuse it', () => {
  const d = saved('Drop T2, the background line?');
  const log = session([say('T2 is background only.\nDrop T2, the background line?', 1), userSays('no', 2)]);
  assert.notEqual(m.shortWordsRefusal('no', { notes: d, transcript: log }), '', 'a "no" never lets a drop, a keep or a size-down go ahead');
  fs.writeFileSync(path.join(d, 'lines.md'), '# Lines\n\nT1. Fix the title\nT2. Show it once\n');
  const r = node('lines.mjs', ['--drop', 'T2', '--words', 'no', '--notes', d, '--transcript', log]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.doesNotMatch(fs.readFileSync(path.join(d, 'lines.md'), 'utf8'), /dropped/);
  // A plain yes, in the same place, is the approval.
  const yes = session([say('T2 is background only.\nDrop T2, the background line?', 1), userSays('yes', 2)]);
  assert.equal(m.shortWordsRefusal('yes', { notes: d, transcript: yes }), '');
});

test('[G5] decide records no approval from a plain "no"', () => {
  const d = saved();
  const r = notesRun(['decide', '--kind', 'push-now', '--words', 'no', '--notes', d, '--transcript', session([say(BRIEF, 1), userSays('no', 2)])]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(decisionsOf(d), []);
});

test('[G9] "approved" counts only as his whole newest message: "not approved" is no yes, in the short-reply check and in decide', () => {
  const d = saved();
  const log = session([say(BRIEF, 1), userSays('not approved', 2)]);
  assert.notEqual(m.shortWordsRefusal('approved', { notes: d, transcript: log }), '');
  const r = notesRun(['decide', '--kind', 'push-now', '--words', 'approved', '--notes', d, '--transcript', log]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(decisionsOf(d), []);
  // His whole "approved", right after the saved question, is a yes.
  const d2 = saved(QUESTION, 'push-now');
  const ok = notesRun(['decide', '--kind', 'push-now', '--words', 'approved', '--notes', d2, '--transcript', session([say(BRIEF, 1), userSays('approved', 2)])]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(decisionsOf(d2)[0].question, QUESTION);
});

test('[G8] the saved question must be the exact last line of the message before his reply, never only its end', () => {
  const d = saved();
  const log = session([say('What changed: one route.\nAnd one more thing, tell me now: ' + QUESTION, 1), userSays('yes', 2)]);
  const r = notesRun(['yes-no', '--words', 'yes', '--notes', d, '--transcript', log]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^YES\/NO: not recorded — /m);
  assert.equal(m.readYesNo(d).answers.length, 0);
});

test('[G7] a question saved after his reply does not bind it', () => {
  const log = session([
    { ...say(BRIEF, 0), timestamp: new Date(Date.now() - 60000).toISOString() },
    { ...userSays('yes', 0), timestamp: new Date(Date.now() - 59000).toISOString() },
  ]);
  const d = saved();
  const r = notesRun(['yes-no', '--words', 'yes', '--notes', d, '--transcript', log]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(m.readYesNo(d).answers.length, 0);
});

test('[G7] an assistant message or a dialog after his reply: not sure, nothing recorded', () => {
  const later = {
    'Sanad wrote again after the reply': [say(BRIEF, 1), userSays('yes', 2), say('Also: shall I delete the old branch?', 3)],
    'a dialog after the reply': [say(BRIEF, 1), userSays('yes', 2), call('q1', 'AskUserQuestion', { questions: [{ question: 'Really push?', options: [{ label: 'no' }] }] }, 3), toolResult('q1', 'User has answered your questions: "Really push?"="no"', 4)],
  };
  for (const [name, entries] of Object.entries(later)) {
    const d = saved();
    const r = notesRun(['yes-no', '--words', 'yes', '--notes', d, '--transcript', session(entries)]);
    assert.equal(r.status, 1, name + ': ' + r.stdout + r.stderr);
    assert.equal(m.readYesNo(d).answers.length, 0, name);
  }
  // The plain case still holds: the tool call that records it is no message to the owner.
  const d = saved();
  const ok = notesRun(['yes-no', '--words', 'yes', '--notes', d, '--transcript', session([say(BRIEF, 1), userSays('yes', 2), call('b1', 'Bash', { command: 'node notes.mjs yes-no' }, 3)])]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

test('[G10] the decision keeps the saved question, never the --question flag', () => {
  const d = saved(QUESTION, 'push-now');
  const r = notesRun(['decide', '--kind', 'push-now', '--words', 'yes', '--question', 'Push to main now?', '--notes', d, '--transcript', session([say(BRIEF, 1), userSays('yes', 2)])]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(decisionsOf(d)[0].question, QUESTION);
});

test('[G1] with no session log the owner\'s words close no note and save no scope decision: NOT SURE, the note stays open', () => {
  const report = path.join(root, 'codex-review.md');
  fs.writeFileSync(report, ['RECOMMEND: FAIL', '', 'NOTES:', 'Gap | src/a.ts:1 | input 1 | result 1', 'Bug | src/b.ts:2 | input 2 | result 2', 'END NOTES', ''].join('\n'));
  const ans = notesRun(['answer', '--user', 'N2', '--words', 'leave the two roles case', '--reports', report]);
  assert.equal(ans.status, 1, ans.stdout + ans.stderr);
  assert.doesNotMatch(ans.stdout, /^NOTE 2:/m);
  assert.match(ans.stderr, /^STILL OPEN: NOTE 2 — NOT SURE/m);
  const d = fs.mkdtempSync(path.join(root, 'notes-'));
  const scope = notesRun(['scope', '--for', 'N1,N2', '--words', 'anything about roles is not this PR', '--notes', d, '--reports', report]);
  assert.equal(scope.status, 1, scope.stdout + scope.stderr);
  assert.doesNotMatch(scope.stdout, /^NOTE \d+:/m);
  assert.deepEqual(decisionsOf(d), []);
});
