// 2026-12-22 (second read of 1.6.5, item R: "Never for a push, publish, merge, release, ship or deploy question ... A reply
// with more words ... stays 'not sure'").
//  1. "I will push the branch." and then "Approve?" took "اوك": only the question's own words were read. All Sanad wrote since
//     the owner's message before is read now, also when it stands in earlier lines of the log; the list of before still counts.
//  2. The plan's own heading "WHAT BREAKS ON DEPLOY" says nothing of a push: the plan still takes his usual words.
//  3. "اوك غير اللون" was saved as a push order (and as a choice, and as leave to drop a line): a longer message that opens
//     with one of the words is not sure. A sentence with no such opening is read as before.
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
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-arabic-yes-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const empty = fs.mkdtempSync(path.join(root, 'none-'));
const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: empty, SANAD_CODEX_DIR: empty };
delete env.CLAUDE_CODE_SESSION_ID;
const node = (file, args) => spawnSync(process.execPath, [path.join(scripts, file), ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env });

const BASE = Date.parse('2026-12-22T08:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const say = (text, ms) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: iso(ms) });
const typed = (text, ms) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: iso(ms), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + ms });
/** A notes folder with `question` saved for `forWhat`; Sanad's messages `said` (the last one ends with the question) and the reply. */
function asked(reply, { question = 'Approve?', forWhat = '', said = [question], first = 'Fix the page.', earlier = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'notes-')), log = path.join(dir, 'session.jsonl');
  fs.writeFileSync(path.join(dir, 'yes-no.json'), JSON.stringify({ version: 1, asked: [{ question, ...(forWhat ? { for: forWhat } : {}), at: iso(BASE) }], answers: [] }));
  const rows = [...earlier.map((t, i) => say(t, BASE - 90000 + i)), typed(first, BASE - 60000), ...said.map((t, i) => say(t, i === said.length - 1 ? BASE + 1000 : BASE - 30000 + i)), typed(reply, BASE + 2000)];
  fs.writeFileSync(log, rows.map((e) => JSON.stringify(e) + '\n').join(''));
  return { dir, log };
}
function read(reply, o = {}) {
  const { dir, log } = asked(reply, o);
  const r = notes.yesNoAnswer(reply, { notes: dir, transcript: log }, notes.ANY_FOR);
  return { answer: r.ok ? r.answer : '', why: r.why || '' };
}

test('a push named anywhere in the message before the question: his Arabic words are no yes to it, the list of before is', () => {
  for (const [what, said] of [
    ['the line above the question', ['I will push the branch.\nApprove?']],
    ['an earlier line of the log, the question alone after a tool call', ['I will push the branch.', 'Approve?']],
    ['far above', ['I will merge it into the shared branch.\n\nThe page is fixed.\n\nThe tests pass.', 'All is saved.', 'Approve?']],
    ['a deploy', ['The next step is the deploy.\nApprove?']],
    ['in Arabic', ['سأدفع الفرع الآن.\nApprove?']],
    ['in Arabic, with vowel marks', ['سوف أَنْشُر الحزمة.\nApprove?']],
  ]) {
    for (const w of ['اوك', 'ايوا', 'نعم ابدا']) {
      const r = read(w, { said });
      assert.equal(r.answer, '', `${what}: ${w}`);
      assert.match(r.why, /message before the question speaks of a push, publish, merge, release, ship or deploy/, what);
    }
    for (const w of ['نعم', 'yes', 'تمام']) assert.equal(read(w, { said }).answer, 'yes', `${what}: ${w} counts as before`);
  }
});

test('a message that names no push, and a push named before his own message, leave his words a yes', () => {
  assert.equal(read('اوك', { said: ['The button is blue now.', 'The tests pass.\nApprove?'] }).answer, 'yes');
  assert.equal(read('اوك', { earlier: ['I will push the branch.'], first: 'no, change the colour first', said: ['The colour is green now.\nApprove?'] }).answer, 'yes');
});

test('the plan takes his words: its fixed heading is no push, a line of it that names one is', () => {
  const plan = (line) => ['PLAN', ...SECTIONS.flatMap((h) => ['', h, `- ${h === 'WHAT I WILL DO' ? line : 'nothing'}`]), '', REPLY_LINE, '', PLAN_QUESTION].join('\n');
  assert.ok(SECTIONS.some((h) => notes.asksPush(h)), 'the heading names a deploy');
  const o = { question: PLAN_QUESTION, forWhat: 'plan' };
  assert.equal(read('اوك', { ...o, said: [plan('The button turns blue.')] }).answer, 'yes');
  const pushes = read('اوك', { ...o, said: [plan('The button turns blue, then I push it.')] });
  assert.equal(pushes.answer, '');
  assert.match(pushes.why, /speaks of a push/);
});

const LONGER = ['اوك غير اللون', 'أوكي غير اللون', 'ايوا، ادفعه الآن', 'ايه رأيك أن ندفعه', 'نعم ابدا بالدفع الآن', 'تمام ابدا الآن فورا', '"اوك" غير اللون'];
test('a longer message that opens with one of his words is no push order, no choice, and drops no line', () => {
  for (const words of LONGER) for (const kind of ['push-now', 'design', 'one-job', 'drop-line', 'outside']) {
    const { dir, log } = asked('x', { first: words });
    fs.appendFileSync(log, JSON.stringify(typed(words, BASE + 3000)) + '\n');
    const r = node('notes.mjs', ['decide', '--kind', kind, '--words', words, '--notes', dir, '--transcript', log]);
    assert.equal(fs.existsSync(path.join(dir, 'decisions.json')), false, `${kind}: ${words}\n${r.stdout}${r.stderr}`);
    assert.equal(r.status, 1, `${kind}: ${words}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /^NOT SURE: ask the owner once more/m);
  }
  for (const words of LONGER) {
    const { dir, log } = asked('x', { first: words });
    for (const o of [{ for: 'one-job' }, { for: 'drop-line T2', typed: true }]) assert.notEqual(notes.shortWordsRefusal(words, { ...o, notes: dir, transcript: log }), '', `${o.for}: ${words}`);
  }
});

test('a push order in a sentence of its own, and a sentence that only starts with the same letters, are read as before', () => {
  // 2026-12-22 (third read of 1.6.5): a long push order names the push itself, so the last sentence is no push order any more
  // (r165-read3-owner-yes.test.mjs); as words about other work it is read as before.
  for (const [words, kind] of [['push it to staging now', 'push-now'], ['ادفع الفرع إلى التجربة الآن', 'push-now'], ['اوكسجين الصفحة يحتاج تعديل', 'outside']]) {
    const { dir, log } = asked('x', { first: words });
    const r = node('notes.mjs', ['decide', '--kind', kind, '--words', words, '--notes', dir, '--transcript', log]);
    assert.equal(r.status, 0, `${words}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^DECIDED: /m);
  }
});
