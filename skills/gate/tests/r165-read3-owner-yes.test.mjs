// 2026-12-22 (third read of 1.6.5, item R: "Never for a push, publish, merge, release, ship or deploy question").
//  1. "I will push the branch." and then "Approve?", saved for no action, took "Yes to all.": the message before the question was
//     read for his usual Arabic words only. It is read for every yes with more words too.
//  2. "تمام ابدا؟", a question of his, was saved as a push order: only a letter after the yes made it not sure. An approval word
//     with any other mark or spelling is no approval, and a long push order names the push itself.
// Every folder is a fresh temp folder; the child sees an empty projects and Codex folder, so no real session is read.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as notes from '../scripts/notes.mjs';
import { SECTIONS, PLAN_QUESTION, REPLY_LINE } from '../scripts/plan-stop.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-owner-yes-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const empty = fs.mkdtempSync(path.join(root, 'none-'));
const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: empty, SANAD_CODEX_DIR: empty };
delete env.CLAUDE_CODE_SESSION_ID;

const BASE = Date.parse('2026-12-22T08:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const say = (text, ms) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: iso(ms) });
const typed = (text, ms) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: iso(ms), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + ms });
/** A notes folder with `question` saved for `forWhat`, and a log: his first message, Sanad's messages `said`, his reply. */
function asked(reply, { question = 'Approve?', forWhat = '', said = [question] } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'notes-')), log = path.join(dir, 'session.jsonl');
  fs.writeFileSync(path.join(dir, 'yes-no.json'), JSON.stringify({ version: 1, asked: [{ question, ...(forWhat ? { for: forWhat } : {}), at: iso(BASE) }], answers: [] }));
  const rows = [typed('Fix the page.', BASE - 60000), ...said.map((t, i) => say(t, i === said.length - 1 ? BASE + 1000 : BASE - 30000 + i)), typed(reply, BASE + 2000)];
  fs.writeFileSync(log, rows.map((e) => JSON.stringify(e) + '\n').join(''));
  return { dir, log };
}
const read = (reply, o) => { const { dir, log } = asked(reply, o), r = notes.yesNoAnswer(reply, { notes: dir, transcript: log }, notes.ANY_FOR); return { answer: r.ok ? r.answer : '', why: r.why || '' }; };
function decide(kind, words, o) {
  const { dir, log } = asked(words, o);
  const r = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'decide', '--kind', kind, '--words', words, '--notes', dir, '--transcript', log], { cwd: root, encoding: 'utf8', windowsHide: true, env });
  return { status: r.status, saved: fs.existsSync(path.join(dir, 'decisions.json')), text: r.stdout + r.stderr };
}

const LONG_YES = ['Yes to all.', 'yes to everything', 'Yes, with one change: use blue.', 'نعم للكل', 'نعم، مع تغيير واحد: اللون أزرق'];
test('a push named in the message before the question: a yes with more words is no yes to it, the plain yes is', () => {
  for (const said of [['I will push the branch.\nApprove?'], ['I will push the branch.', 'Approve?'], ['The next step is the deploy.\nApprove?'], ['سأدفع الفرع الآن.\nApprove?']]) {
    for (const w of LONG_YES) {
      const r = read(w, { said });
      assert.equal(r.answer, '', `${said[0]}: ${w}`);
      assert.match(r.why, /message before the question speaks of a push, publish, merge, release, ship or deploy/);
    }
    for (const w of ['yes', 'Go.', 'نعم', 'تمام']) assert.equal(read(w, { said }).answer, 'yes', `${said[0]}: ${w} counts as before`);
  }
  for (const w of LONG_YES) assert.equal(read(w, { said: ['The button is blue now.\nApprove?'] }).answer, 'yes', `${w}: no push named`);
});

test('the plan still takes "Yes to all": its fixed heading, a PR number and a payment page are no push; a push it names is', () => {
  const plan = (line) => ['PLAN', ...SECTIONS.flatMap((h) => ['', h, `- ${h === 'WHAT I WILL DO' ? line : 'nothing'}`]), '', REPLY_LINE, '', PLAN_QUESTION].join('\n');
  const o = (line) => ({ question: PLAN_QUESTION, forWhat: 'plan', said: [plan(line)] });
  for (const line of ['The button turns blue.', 'T3 is in PR 2 of 2.', 'صفحة الدفع تعرض السعر.']) for (const w of LONG_YES) assert.equal(read(w, o(line)).answer, 'yes', `${line}: ${w}`);
  for (const line of ['The button turns blue, then I push it.', 'ثم إصدار نسخة جديدة.']) {
    assert.equal(read('Yes to all.', o(line)).answer, '', line);
    assert.equal(read('yes', o(line)).answer, 'yes', line);
  }
});

const NOT_PLAIN = ['تمام ابدا؟', 'تمام ابدا؟!', 'تمام أبدأ', 'نعم ابدا 👍🤔', 'نعم كمل…؟', '«تمام ابدا»', 'موافق؟؟؟؟', 'go ahead?', 'approved?', '(approve)'];
test('an approval word with another mark or spelling is no approval, of a push or of anything else', () => {
  for (const words of NOT_PLAIN) {
    for (const kind of ['push-now', 'design', 'one-job', 'drop-line', 'outside']) {
      const r = decide(kind, words);
      assert.equal(r.saved, false, `${kind}: ${words}\n${r.text}`);
      assert.equal(r.status, 1, `${kind}: ${words}\n${r.text}`);
      assert.match(r.text, /^NOT SURE: ask the owner once more/m);
    }
    const { dir, log } = asked(words);
    for (const o of [{ for: 'one-job' }, { for: 'drop-line T2', typed: true }]) assert.notEqual(notes.shortWordsRefusal(words, { ...o, notes: dir, transcript: log }), '', `${o.for}: ${words}`);
  }
});

test('a long push order names the push, asks nothing and opens with no approval word', () => {
  for (const words of ['تمام غير اللون', 'the colour is fine now', 'shall we push it now?', 'هل ندفع الفرع الآن؟', 'تمام مو الآن ندفعه', 'ok change the colour']) {
    const r = decide('push-now', words);
    assert.equal(r.saved, false, `${words}\n${r.text}`);
    assert.equal(r.status, 1, `${words}\n${r.text}`);
  }
  for (const words of ['push it to staging now', 'go ahead and push it now', 'ادفع الفرع إلى التجربة الآن', 'أنشر الحزمة الآن']) {
    const r = decide('push-now', words);
    assert.equal(r.status, 0, `${words}\n${r.text}`);
  }
});

test('his plain approvals still answer the question saved for the push and for other work', () => {
  for (const words of ['yes', 'Go.', 'go ahead', 'approved', 'تمام', 'نعم']) assert.equal(decide('push-now', words, { question: 'Push it now?', forWhat: 'push-now' }).status, 0, words);
  for (const words of ['yes', 'تمام', 'اوك', 'تمام ابدا', 'Yes to all.']) assert.equal(decide('one-job', words, { question: 'Keep it as one job?', forWhat: 'one-job' }).status, 0, words);
});
