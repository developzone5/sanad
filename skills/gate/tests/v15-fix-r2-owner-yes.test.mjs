import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 28, round 2): the owner's yes, made narrower. An approval counts only when the
// newest saved question (ask-yn, Sanad's receipt) was saved for exactly this action and target (--for), strictly after
// his message before and strictly before his reply, with no other question or dialog between; his reply is his whole
// message, exactly one plain yes (trimmed, A-Z folded, one end mark allowed again by item 29 — "Go.", "Yes.", "تم،" —,
// no quote), equal to the words given; it is his last
// readable message, and no log line after it is unreadable. Anything else is NOT SURE and nothing is done.
// Every folder and log is a fresh temp one; no real session is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-owner-yes-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const empty = fs.mkdtempSync(path.join(root, 'none-'));
const env = { ...process.env, SANAD_PROJECTS_DIR: empty, SANAD_CODEX_DIR: empty };
delete env.CLAUDE_CODE_SESSION_ID;
const cwd = fs.mkdtempSync(path.join(root, 'cwd-'));
const node = (file, args) => spawnSync(process.execPath, [path.join(scripts, file), ...args], { cwd, encoding: 'utf8', windowsHide: true, env });

let base = Date.now() + 2000;
const at = (n) => new Date(base + n * 1000).toISOString();
const say = (text, n) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: at(n) });
const userSays = (text, n, when = at(n)) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: when, origin: { kind: 'human' }, userType: 'external', promptId: 'p' + n });
const call = (id, name, input, n) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, timestamp: at(n) });
const toolResult = (id, content, n) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: false }] }, timestamp: at(n) });
let made = 0;
const session = (entries, tail = '') => { const f = path.join(root, `session-${++made}.jsonl`); fs.writeFileSync(f, entries.map((e) => JSON.stringify(e) + '\n').join('') + tail); return f; };
const saved = (q, forWhat) => {
  const d = fs.mkdtempSync(path.join(root, 'notes-'));
  const r = node('notes.mjs', ['ask-yn', '--question', q, ...(forWhat ? ['--for', forWhat] : []), '--notes', d]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  base = Date.now() + 2000;
  return d;
};
const decisionsOf = (d) => { try { return JSON.parse(fs.readFileSync(path.join(d, 'decisions.json'), 'utf8')).decisions; } catch { return []; } };
const LINES = '# Lines\n\nT1. Fix the title\nT2. Show it once\nT3. Keep the menu\n';
const linesOf = (d) => fs.readFileSync(path.join(d, 'lines.md'), 'utf8');
const PUSH_Q = 'Pushing feature/one → PR base staging. Approve?';
const BRIEF = 'What changed: one route.\nRisk: low.\n' + PUSH_Q;
const push = (d, words, log) => node('notes.mjs', ['decide', '--kind', 'push-now', '--words', words, '--notes', d, '--transcript', log]);

test('[r2 28] lines.mjs --drop --words "\\"approved\\"" (a reply in quotes), after his "not approved", drops nothing', () => {
  const d = saved('Drop T2, the background line?', 'drop-line T2');
  fs.writeFileSync(path.join(d, 'lines.md'), LINES);
  const log = session([say('Drop T2, the background line?', 1), userSays('not approved', 2)]);
  const r = node('lines.mjs', ['--drop', 'T2', '--words', '"approved"', '--notes', d, '--transcript', log]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /NOT SURE/);
  assert.equal(linesOf(d), LINES);
});

test('[r2 28] a yes to "Drop T2?" drops T2 only, never T3', () => {
  const d = saved('Drop T2, the background line?', 'drop-line T2');
  fs.writeFileSync(path.join(d, 'lines.md'), LINES);
  const log = session([say('T2 is background only.\nDrop T2, the background line?', 1), userSays('yes', 2)]);
  const other = node('lines.mjs', ['--drop', 'T3', '--words', 'yes', '--notes', d, '--transcript', log]);
  assert.equal(other.status, 2, other.stdout + other.stderr);
  assert.equal(linesOf(d), LINES, 'T3 is not dropped by a yes for T2');
  const own = node('lines.mjs', ['--drop', 'T2', '--words', 'yes', '--notes', d, '--transcript', log]);
  assert.equal(own.status, 0, own.stdout + own.stderr);
  assert.match(linesOf(d), /^T2\. \[dropped by the user: "yes"\] Show it once$/m);
});

test('[r2 28] quoted approval words never count: decide push-now and decide design refuse "approved" in quotes', () => {
  const d = saved(PUSH_Q, 'push-now');
  const log = session([say(BRIEF, 1), userSays('not approved', 2)]);
  const r = push(d, '"approved"', log);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(decisionsOf(d), []);
  // A design decision: "approved" in quotes is still a reply, not longer words found inside "not approved".
  const design = saved('Take the small design?', 'design');
  const quoted = node('notes.mjs', ['decide', '--kind', 'design', '--words', '"approved"', '--notes', design, '--transcript', session([say('Take the small design?', 1), userSays('not approved', 2)])]);
  assert.equal(quoted.status, 1, quoted.stdout + quoted.stderr);
  assert.deepEqual(decisionsOf(design), []);
});

test('[r2 28] a question dialog between the saved question and his yes: not sure', () => {
  const d = saved('Run tests?', 'push-now');
  const log = session([say('Run tests?', 1), call('q1', 'AskUserQuestion', { questions: [{ question: 'Show logs?', options: [{ label: 'yes' }] }] }, 2), toolResult('q1', 'User has answered your questions: "Show logs?"="yes"', 3), userSays('yes', 4)]);
  const r = push(d, 'yes', log);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(decisionsOf(d), []);
});

test('[r2 28] an unreadable log line after his yes (a cut message): not sure', () => {
  const d = saved(PUSH_Q, 'push-now');
  const log = session([say(BRIEF, 1), userSays('yes', 2)], '{"type":"user","message":{"role":"user","content":"no, wa\n');
  const r = push(d, 'yes', log);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(decisionsOf(d), []);
});

test('[r2 28] a reply at the same millisecond as the saved question is not later: not sure', () => {
  const d = saved(PUSH_Q, 'push-now');
  const savedAt = JSON.parse(fs.readFileSync(path.join(d, 'yes-no.json'), 'utf8')).asked[0].at;
  const log = session([{ ...say(BRIEF, 0), timestamp: savedAt }, userSays('yes', 0, savedAt)]);
  const r = push(d, 'yes', log);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(decisionsOf(d), []);
});

// 2026-12-16 (owner, 1.5.0 item 29, restored): a yes with its end mark ("Yes.", "Go.", "تم،") counts again; a quoted yes, or
// words that are not his whole message, stay not sure.
test('[r2 28, item 29] his yes with an end mark answers the saved question; a quoted yes or other words are not sure', () => {
  for (const said of ['Yes.', 'Go.', 'تم،']) {
    const d = saved(PUSH_Q, 'push-now');
    const r = push(d, said, session([say(BRIEF, 1), userSays(said, 2)]));
    assert.equal(r.status, 0, said + ': ' + r.stdout + r.stderr);
    assert.equal(decisionsOf(d)[0].question, PUSH_Q, said);
  }
  for (const [said, words] of [['"yes"', '"yes"'], ['Yes.', 'yes']]) {
    const d = saved(PUSH_Q, 'push-now');
    const r = push(d, words, session([say(BRIEF, 1), userSays(said, 2)]));
    assert.equal(r.status, 1, said + ': ' + r.stdout + r.stderr);
    assert.deepEqual(decisionsOf(d), [], said);
  }
});

test('[r2 28] the plain case: the push question saved for push-now, then his "Yes" alone, is the decision, with the question', () => {
  const d = saved(PUSH_Q, 'push-now');
  // His message before the question was typed before it was saved.
  const before = new Date(Date.parse(JSON.parse(fs.readFileSync(path.join(d, 'yes-no.json'), 'utf8')).asked[0].at) - 60000).toISOString();
  const r = push(d, 'Yes', session([userSays('ship it when ready', 0, before), say(BRIEF, 1), userSays('Yes', 2)]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(decisionsOf(d)[0].question, PUSH_Q);
  // A question saved before his message before (an old receipt) is not this question: not sure.
  const old = saved(PUSH_Q, 'push-now');
  assert.equal(push(old, 'yes', session([userSays('ship it when ready', 0), say(BRIEF, 1), userSays('yes', 2)])).status, 1);
  // The same yes for another action (a question saved for drop-line T2) is no push approval.
  const other = saved('Drop T2?', 'drop-line T2');
  assert.equal(push(other, 'yes', session([say('Drop T2?', 1), userSays('yes', 2)])).status, 1);
});

// Item 29 (e36e49f): his short whole reply ("ok") answers Sanad's push question. The step that prints the question saves
// it (shipSteps gives it; verdict --gate saves it for push-now), and the same question saved twice is still one question.
test('[r2 28, item 29] the printed push question is the receipt: shipSteps names it, and "ok" answers it once saved, even twice', async () => {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true });
  git('init', '-q', '-b', 'feature/one'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); git('add', 'a.txt'); git('commit', '-q', '-m', 'a');
  const { shipSteps } = await import('../scripts/notes.mjs');
  assert.equal(shipSteps({ repo, base: 'origin/staging', notes: fs.mkdtempSync(path.join(root, 'notes-')) }).question, PUSH_Q);
  const d = saved(PUSH_Q, 'push-now');
  const again = node('notes.mjs', ['ask-yn', '--question', PUSH_Q, '--for', 'push-now', '--notes', d]);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  base = Date.now() + 2000;
  const before = new Date(Date.parse(JSON.parse(fs.readFileSync(path.join(d, 'yes-no.json'), 'utf8')).asked[0].at) - 60000).toISOString();
  const r = push(d, 'ok', session([userSays('ship it', 0, before), say(BRIEF, 1), userSays('ok', 2)]));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(decisionsOf(d)[0].question, PUSH_Q);
});
