// 2026-12-22 (owner, 1.6.5 item R): "Plain Arabic yes answers are not understood ... Accept these as a plain yes, only as the
// whole newest message, and only right after Sanad's own saved question, as today. Never for a push, publish, merge, release,
// ship or deploy question: there the list stays exactly as it is now. Do not add loose words such as طيب. A reply with more
// words, or with لكن, بس, انتظر or لا, stays 'not sure'."
//  1. each listed word is a yes to a saved question (yes-no, the plan's go with lines.mjs --go, a design choice);
//  2. none of them is a yes to a question that may ask for a push, publish, merge, release, ship or deploy, in English or
//     Arabic, also beside something else, and none is saved as a push order; نعم still is one there;
//  3. a question ("ايه؟"), a loose word, more words, or another spelling stays "not sure";
//  4. the word counts only as his whole newest message, right after the saved question;
//  5. lines.mjs and notes.mjs hold the same list, and the list a push takes is unchanged.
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
import * as linesLib from '../scripts/lines.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-arabic-yes-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const empty = fs.mkdtempSync(path.join(root, 'none-'));
const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: empty, SANAD_CODEX_DIR: empty };
delete env.CLAUDE_CODE_SESSION_ID;
const node = (file, args) => spawnSync(process.execPath, [path.join(scripts, file), ...args], { cwd: root, encoding: 'utf8', windowsHide: true, env });

const WORDS = ['اوك', 'أوك', 'اوكي', 'ايه', 'إيه', 'ايوا', 'أيوه', 'يس', 'نعم ابدا', 'نعم كمل', 'تمام ابدا', 'موافق ابدا'];
const PLAN_Q = 'Go with this plan?';
const BASE = Date.parse('2026-12-22T08:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const say = (text, ms) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: iso(ms) });
const typed = (text, ms) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: iso(ms), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + ms });
/** A notes folder with `question` saved for `forWhat`, and a session where he answers it with `reply`; `later` come after. */
function asked(reply, { question = PLAN_Q, forWhat = 'plan', last = question, later = [], save = true } = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'notes-')), log = path.join(dir, 'session.jsonl');
  if (save) fs.writeFileSync(path.join(dir, 'yes-no.json'), JSON.stringify({ version: 1, asked: [{ question, ...(forWhat ? { for: forWhat } : {}), at: iso(BASE) }], answers: [] }));
  fs.writeFileSync(log, [typed('Fix the page.', BASE - 60000), say('The brief.\n' + last, BASE + 1000), typed(reply, BASE + 2000), ...later].map((e) => JSON.stringify(e) + '\n').join(''));
  return { dir, log };
}
/** What Sanad reads in `reply` to that question: 'yes', 'no', or '' with the reason. */
function read(reply, o = {}) {
  const { dir, log } = asked(reply, o);
  const r = notes.yesNoAnswer(o.words ?? reply, { notes: dir, transcript: log }, notes.ANY_FOR);
  return { answer: r.ok ? r.answer : '', why: r.why || '' };
}

test('[item R] each of his Arabic words is a plain yes to the saved question', () => {
  for (const w of WORDS) {
    assert.equal(read(w).answer, 'yes', w);
    assert.equal(read(`  ${w}. `).answer, 'yes', `${w} with an end mark`);
    assert.equal(linesLib.goApproves(w), true, `lines.mjs --go ${w}`);
  }
  const { dir, log } = asked('ايوا');
  const r = node('notes.mjs', ['yes-no', '--words', 'ايوا', '--notes', dir, '--transcript', log]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^YES\/NO: yes — the owner's answer to "Go with this plan\?"/m);
});

test('[item R] such a yes to the plan drops the line the plan leaves out, and picks its design', () => {
  const { dir, log } = asked('نعم ابدا');
  const file = path.join(dir, 'lines.md');
  fs.writeFileSync(file, 'T1. The card opens the section\nT2. The teachers asked for it in May\n');
  const drop = node('lines.mjs', ['--drop', 'T2', '--go', 'نعم ابدا', '--out', file, '--transcript', log]);
  assert.equal(drop.status, 0, drop.stdout + drop.stderr);
  assert.match(fs.readFileSync(file, 'utf8'), /^T2\. \[dropped by the user: /m);
  const design = node('notes.mjs', ['decide', '--kind', 'design', '--words', 'نعم ابدا', '--notes', dir, '--transcript', log]);
  assert.equal(design.status, 0, design.stdout + design.stderr);
  assert.match(design.stdout, /^DECIDED: /m);
});

const PUSH_QUESTIONS = [
  'Push it now?', 'Fix it and push?', 'Publish the package?', 'Merge it?', 'Turn on automerge?', 'Release it?', 'Ship it?', 'Deploy to the server?', 'Open the PR?',
  'أدفع التغيير الآن؟', 'أصلحه وأدفعه؟', 'أرفع الفرع؟', 'أنشر الحزمة؟', 'أَنْشُر الحزمة؟', 'أدمج الفرع؟', 'أصلحه ثم أدمجه؟', 'هل أبدأ الإصدار؟', 'هل أبدأ الاصدار؟', 'أطلق النسخة؟', 'أشحن النسخة؟', 'أنقله إلى الإنتاج؟',
];
test('[item R] none of the words is a yes to a push, publish, merge, release, ship or deploy question, whatever it was saved for', () => {
  const refusal = /is no plain yes to a push, publish, merge, release, ship or deploy question: those take only yes, go, go ahead, approve, approved, ok, okay, نعم, موافق, تم, تمام, اعتمد$/;
  for (const question of PUSH_QUESTIONS) for (const forWhat of ['', 'plan']) {
    const r = read('اوك', { question, forWhat });
    assert.equal(r.answer, '', `${question} (${forWhat})`);
    assert.match(r.why, refusal, question);
    assert.equal(read('نعم', { question, forWhat }).answer, 'yes', `the list of today still answers: ${question}`);
  }
  for (const w of WORDS) assert.match(read(w, { question: 'Shall I go on?', forWhat: 'push-now' }).why, refusal, w);
});

test('[item R] none of the words is saved as a push order', () => {
  for (const w of WORDS) {
    const { dir, log } = asked(w, { question: 'Push it now?', forWhat: 'push-now' });
    const r = node('notes.mjs', ['decide', '--kind', 'push-now', '--words', w, '--notes', dir, '--transcript', log]);
    assert.equal(r.status, 1, `${w}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /no plain yes to a push/, w);
    assert.equal(fs.existsSync(path.join(dir, 'decisions.json')), false, w);
  }
});

test('[item R] a question that only looks like a push one takes the words', () => {
  for (const question of ['Use an emergency contact field?', 'Show the relationship here?', 'Keep the product name?', 'أغير لون الزر؟']) assert.equal(read('اوك', { question }).answer, 'yes', question);
});

test('[item R] a question mark, a loose word, more words or another spelling stays not sure', () => {
  assert.equal(read('ايه').answer, 'yes', 'the word alone counts');
  for (const w of ['ايه؟', 'ايه ؟', 'ايه?', 'إيه؟!', 'طيب', 'ماشي', 'اوك لكن غير اللون', 'اوك بس انتظر', 'اوك، لا', 'لا اوك', 'انتظر', 'نعم ابدا بس بدون T2', 'نعم ابدا لكن انتظر', 'ايوا كمل', 'اوك اوك', 'أوكي', 'ابدا', 'كمل', '"اوك"']) {
    assert.notEqual(read(w).answer, 'yes', w);
    assert.equal(linesLib.goApproves(w), false, `lines.mjs --go ${w}`);
  }
});

test('[item R] a word counts only as his whole newest message, right after the saved question', () => {
  assert.equal(read('اوكي').answer, 'yes');
  assert.match(read('اوكي', { save: false }).why, /no yes\/no question of Sanad is saved/);
  assert.match(read('اوكي', { last: 'Anything else?' }).why, /is not the saved question/);
  assert.match(read('اوكي، وغير اللون', { words: 'اوكي' }).why, /not, exactly, the owner's whole newest typed message/);
  assert.match(read('اوكي', { later: [typed('لا، انتظر', BASE + 3000)] }).why, /not, exactly, the owner's whole newest typed message/);
});

test('[item R] a two-word yes given to no saved question keeps no split task as one job', () => {
  const { dir, log } = asked('تمام ابدا', { save: false });
  assert.match(notes.shortWordsRefusal('تمام ابدا', { notes: dir, transcript: log, for: 'one-job' }), /NOT SURE: no yes\/no question of Sanad is saved/);
});

test('[item R] lines.mjs and notes.mjs hold the same words, and the list a push takes is as it was', () => {
  assert.deepEqual([...(notes.YES_ARABIC || [])], WORDS);
  assert.deepEqual([...(linesLib.GO_ARABIC || [])], WORDS);
  const today = ['yes', 'go', 'go ahead', 'approve', 'approved', 'ok', 'okay', 'نعم', 'موافق', 'تم', 'تمام', 'اعتمد'];
  assert.deepEqual([...notes.YES_ANSWERS], today);
  assert.deepEqual([...linesLib.GO_APPROVALS], today);
});
