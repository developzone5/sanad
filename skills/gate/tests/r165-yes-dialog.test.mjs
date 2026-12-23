// 2026-12-21 (owner, 1.6.5 item 7): "The owner's typed yes reaches the plan. ... a dialog answered before the question was
// saved never blocks the tie. Unchanged: only the owner's own typed whole message counts, and push, publish, merge, release
// and ship still need a plain yes."
//  1. a question dialog opened and answered before Sanad saved its plan question: "Yes to all." ties to the plan, and
//     lines.mjs --go drops the background line the plan leaves out;
//  2. a dialog between the saved question and the reply, or one whose answer the log does not show, still blocks;
//  3. with the earlier dialog: words that are not his whole newest typed message, and a yes with more words to a push,
//     publish, merge, release or ship question, stay refused.
// Every folder is a fresh temp folder; the child sees an empty projects and Codex folder, so no real session is read.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-yes-dialog-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const empty = fs.mkdtempSync(path.join(root, 'none-'));
const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: empty, SANAD_CODEX_DIR: empty };
delete env.CLAUDE_CODE_SESSION_ID;
const node = (file, args) => spawnSync(process.execPath, [path.join(scripts, file), ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env });

const iso = (ms) => new Date(ms).toISOString();
const say = (text, ms) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: iso(ms) });
const userSays = (text, ms) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: iso(ms), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + ms });
const dialog = (id, ms) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: 'Which engine?', options: [{ label: 'Claude' }, { label: 'Codex' }] }] } }] }, timestamp: iso(ms) });
const answer = (id, ms) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'User has answered your questions: "Which engine?"="Claude"', is_error: false }] }, timestamp: iso(ms) });
let made = 0;
const session = (entries) => { const f = path.join(root, `session-${++made}.jsonl`); fs.writeFileSync(f, entries.map((e) => JSON.stringify(e) + '\n').join('')); return f; };
const PLAN_Q = 'Go with this plan?';
const PLAN = 'The plan.\nT2: background, no check\nReply yes to all, or name the section to change\n' + PLAN_Q;
/** A notes folder with the question saved now; `savedAt` is the time ask-yn wrote. */
function saved(question = PLAN_Q, forWhat = 'plan') {
  const d = fs.mkdtempSync(path.join(root, 'notes-'));
  const r = node('notes.mjs', ['ask-yn', '--question', question, '--for', forWhat, '--notes', d]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const savedAt = Date.parse(JSON.parse(fs.readFileSync(path.join(d, 'yes-no.json'), 'utf8')).asked.pop().at);
  return { d, savedAt };
}
/** The session as it was: his first message, a dialog opened and answered, Sanad's saved question, then his reply. */
const trial = (savedAt, reply, extra = []) => session([
  userSays('Fix the classes page as the ticket says.', savedAt - 60000),
  dialog('q1', savedAt - 50000), answer('q1', savedAt - 45000),
  ...extra,
  say(PLAN, savedAt + 1000), userSays(reply, savedAt + 2000),
]);

test('[item 7] a dialog answered before the plan question was saved does not block "Yes to all." to the plan', () => {
  const { d, savedAt } = saved();
  const log = trial(savedAt, 'Yes to all.');
  const r = node('notes.mjs', ['yes-no', '--words', 'Yes to all.', '--notes', d, '--transcript', log]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^YES\/NO: yes — the owner's answer to "Go with this plan\?"/m);
});

test('[item 7] lines.mjs --go "Yes to all." then drops the line the plan leaves out', () => {
  const { d, savedAt } = saved();
  const file = path.join(d, 'lines.md');
  fs.writeFileSync(file, 'T1. The card opens the section\nT2. The teachers asked for it in May\n');
  fs.writeFileSync(path.join(d, 'plan.md'), 'T2: background, no check\n');
  const log = trial(savedAt, 'Yes to all.');
  const r = node('lines.mjs', ['--drop', 'T2', '--go', 'Yes to all.', '--out', file, '--transcript', log]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(fs.readFileSync(file, 'utf8'), /^T2\. \[dropped by the user: "background, no check; the owner's go on the plan: Yes to all\."\]/m);
});

test('[item 7] a dialog after the question was saved, or one with no answer in the log, still blocks', () => {
  {
    const { d, savedAt } = saved();
    const log = session([userSays('Fix it.', savedAt - 60000), say(PLAN, savedAt + 1000), dialog('q2', savedAt + 1500), answer('q2', savedAt + 1700), userSays('Yes to all.', savedAt + 2000)]);
    const r = node('notes.mjs', ['yes-no', '--words', 'Yes to all.', '--notes', d, '--transcript', log]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
  }
  {
    // Opened before the save, its answer after the save: not left aside.
    const { d, savedAt } = saved();
    const log = session([userSays('Fix it.', savedAt - 60000), dialog('q3', savedAt - 50000), answer('q3', savedAt + 500), say(PLAN, savedAt + 1000), userSays('Yes to all.', savedAt + 2000)]);
    const r = node('notes.mjs', ['yes-no', '--words', 'Yes to all.', '--notes', d, '--transcript', log]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /a question dialog came/);
  }
  {
    // A dialog whose answer the log never shows.
    const { d, savedAt } = saved();
    const log = session([userSays('Fix it.', savedAt - 60000), dialog('q4', savedAt - 50000), say(PLAN, savedAt + 1000), userSays('Yes to all.', savedAt + 2000)]);
    const r = node('notes.mjs', ['yes-no', '--words', 'Yes to all.', '--notes', d, '--transcript', log]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /a question dialog came/);
  }
});

test('[item 7] unchanged with the earlier dialog: only his whole newest typed message counts', () => {
  const { d, savedAt } = saved();
  const log = trial(savedAt, 'Yes to all. And add the dark mode.');
  const r = node('notes.mjs', ['yes-no', '--words', 'Yes to all.', '--notes', d, '--transcript', log]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /not, exactly, the owner's whole newest typed message/);
});

test('[item 7] unchanged with the earlier dialog: push, publish, merge, release and ship keep the plain yes', () => {
  for (const tag of ['push-now', 'publish', 'merge', 'release', 'ship']) {
    const q = 'Shall I go on?';
    const { d, savedAt } = saved(q, tag);
    const log = session([userSays('Fix it.', savedAt - 60000), dialog('q5', savedAt - 50000), answer('q5', savedAt - 45000), say('Brief.\n' + q, savedAt + 1000), userSays('Yes to all.', savedAt + 2000)]);
    const r = node('notes.mjs', ['yes-no', '--words', 'Yes to all.', '--notes', d, '--transcript', log]);
    assert.equal(r.status, 1, `${tag}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /no plain yes to a push, publish, merge or release question/, tag);
    const dec = node('notes.mjs', ['decide', '--kind', 'push-now', '--words', 'Yes to all.', '--notes', d, '--transcript', log]);
    assert.equal(dec.status, 1, `${tag}: ${dec.stdout}${dec.stderr}`);
  }
  // The plain yes to a push question still counts after an earlier answered dialog (the tie is fixed, not loosened).
  const { d, savedAt } = saved('Pushing feature/one → PR base staging. Approve?', 'push-now');
  const log = session([userSays('Fix it.', savedAt - 60000), dialog('q6', savedAt - 50000), answer('q6', savedAt - 45000), say('Brief.\nPushing feature/one → PR base staging. Approve?', savedAt + 1000), userSays('yes', savedAt + 2000)]);
  const ok = node('notes.mjs', ['yes-no', '--words', 'yes', '--notes', d, '--transcript', log]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});
