#!/usr/bin/env node
// history-yes.mjs — the owner's yes or no to a secret in the history of a repository that would go to the second PC.
//
// 2026-12-22 (owner, 1.6.5): "When Sanad will not set up a repository on the second PC because its history holds something like a
// secret, it shows the file names (never a value) and asks me once. My plain typed yes allows it for that repository and is saved.
// No answer means the work runs here, as you built it. A bot session can never give that yes. An untracked or ignored secrets
// file is still never sent, whatever I answer."
//   sanad.mjs start | next   prints the step (historyStep) while the history is the only reason the repository is not sent
//   sanad.mjs history-ask    saves the question (notes.mjs ask-yn) and prints what to say to the owner, with the whole list; a list
//                            that cannot be shown whole and safely is not asked about, and the work runs on this PC
//   sanad.mjs history-yes    saves his answer. notes.mjs yesNoAnswer alone says what a yes is, as for a push: FOR names a push, so
//                            a yes with more words and the short Arabic ones do not count.
// The answer stands for the repository in Sanad's state folder (send-check.mjs answersFile), with his words, the time and the list
// he saw: file name and git object, and the session he typed it in. send-check.mjs reads it at every check and asks here (confirm)
// whether that session's log still holds that very reply to that very question with every name of the list, and is his own. The
// question names the list by a code made of the repository and the whole list, so neither can be changed later. A log that is gone
// gives no yes: he is asked once more.
//
//   node history-yes.mjs confirm <shared git folder>    the saved answers on stdin; prints the places of the yes answers that hold
//
// This file is never copied to the second PC.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { MESSAGE, answersFile, commonDir, historyFinds, madeClone, openFinds, ownQuestion, placeKey, readJson, writeJson } from './send-check.mjs';

export const FOR = 'push-history-to-second-pc';
const ASKED = 'second-pc-history.json';
// The longest list one message shows, and the longest name in it. A longer one is not asked about: the work runs here.
const ROWS_MOST = 40;
const NAME_MOST = 400;
// The history was read by the setup already; one that takes longer than this is asked about at a later step.
const LIMIT_MS = 20000;
const SANAD = fileURLToPath(new URL('../../skills/gate/scripts/sanad.mjs', import.meta.url)).replace(/\\/g, '/');
const HERE = 'its work runs on this PC';
const notesTool = () => import('../../skills/gate/scripts/notes.mjs');
const gitGet = (top, key, env) => { try { return execFileSync('git', ['config', '--get', key], { cwd: top, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };

const listId = (common, finds) => crypto.createHash('sha256').update(JSON.stringify([placeKey(common), finds.map((f) => `${f.id} ${f.name}`).sort()])).digest('hex').slice(0, 12);
// 2026-12-22 (review of 1.6.5): names were cut at 300 letters and only 20 were shown, so his yes covered files he never saw. Each
// name stands whole now. A name of plain letters is shown as it is; any other one in quotes, where a sign that is not seen, moves
// the screen or joins its neighbour stands as \u{...}, so two names never look the same.
const hex = (c) => `\\u{${c.codePointAt(0).toString(16)}}`;
const NOT_SEEN = /[\p{C}\p{M}\p{Default_Ignorable_Code_Point}`;]|(?! )[\p{Z}\s]|^ | (?= )| $/gu;
const nameShown = (f) => (f.name === MESSAGE ? `the message of commit ${f.id.slice(0, 10)}` : /^[\w./@+-]+$/.test(f.name) ? f.name : `\`"${f.name.replace(/[\\"]/g, '\\$&').replace(NOT_SEEN, hex)}"\``);
/** One row for each name and kind; how many versions of the file it stands for. */
function rowsOf(finds) {
  const rows = new Map();
  for (const f of finds) { const row = `${nameShown(f)} ${f.says}`; rows.set(row, (rows.get(row) || new Set()).add(f.id)); }
  return [...rows].map(([row, ids]) => (ids.size > 1 ? `${row} (in ${ids.size} versions)` : row));
}
/** Why the whole list cannot be shown to the owner, or ''. */
function notShown(finds) {
  if (finds.some((f) => f.unread)) return 'a file in it could not be read or named';
  if (finds.some((f) => f.name.includes('\uFFFD') || nameShown(f).length > NAME_MOST)) return 'a file name in it cannot be shown safely';
  if (new Set(finds.filter((f) => f.name === MESSAGE).map(nameShown)).size !== new Set(finds.filter((f) => f.name === MESSAGE).map((f) => f.id)).size) return 'two commits in it look the same';
  const rows = rowsOf(finds).length;
  return rows > ROWS_MOST ? `it has ${rows} lines, over the ${ROWS_MOST} one message shows` : '';
}
function questionOf(id, finds) {
  const rows = rowsOf(finds);
  for (let n = rows.length; ; n--) {
    const left = rows.length - n, q = `Copy this repository to the second PC with what its history holds: ${rows.slice(0, n).join('; ')}${left ? `${n ? '; ' : ''}and ${left} more listed above` : ''} (list ${id})?`;
    if (q.length <= 400 || n === 0) return q;
  }
}
/** Whether the message that held the question names every file of the list, each on a line of its own or in the question. */
function listStood(message, question, finds) {
  const lines = String(message || '').split(/\r?\n/).map((l) => l.trim().replace(/^[-*•]\s+/, ''));
  const inQuestion = String(question).replace(/^.*? holds: /, '').split('; ');
  // 2026-12-23 (last read of 1.6.5): the name alone was looked for, so one row of a file stood for another version of it with another
  // secret. Every row of the list has to stand there whole: the name, what it holds and in how many versions.
  const shown = new Set([...lines, ...inQuestion.map((l) => l.replace(/ and \d+ more listed above \(list \w+\)\?$| \(list \w+\)\?$/, ''))]);
  return finds.length > 0 && !finds.some((f) => f.name.includes('\uFFFD') || typeof f.says !== 'string') && rowsOf(finds).every((row) => shown.has(row));
}

// 2026-12-22 (review of 1.6.5): only a session that is the owner's for certain asks and saves. A worker that another agent started
// is none, whoever started that one: what is typed in it is the agent's.
async function ownSession(top, env) {
  const { sessionKind } = await import('./second-pc-setup.mjs');
  try { return !createRequire(import.meta.url)('../../hooks/lib/bot-session.cjs').mayBeBot(env) && sessionKind(top, env) === 'owner'; } catch { return false; }
}

/**
 * { common, finds, id } when the history is the only reason this repository is not sent, and the owner may be asked; `hidden`: why
 * its list cannot be shown to him, so he is not asked; else null.
 */
async function openQuestion(top, { notes, env }) {
  const { secondPc } = await import('./second-pc.mjs'), { cloneGone, notSent, throwaway } = await import('./second-pc-setup.mjs');
  const host = gitGet(top, 'sanad.remoteHost', env);
  if (!host || !await ownSession(top, env)) return null;
  const common = commonDir(top, env), saved = gitGet(top, 'sanad.remoteRepo', env);
  // 2026-12-22 (review of 1.6.5): a saved clone that is gone there is none: the setup makes a new one, and the history stops it.
  const project = saved && cloneGone(top, host, saved, env) ? '' : saved;
  // A throwaway repository is never set up there.
  if (!project && throwaway(common, host, env)) return null;
  const pc = secondPc(top, { notes, env }), own = project && !madeClone(top, project, env);
  let finds = [];
  // 2026-12-24 (owner, 1.6.8 item 1): "the owner is asked once, by the same command and rules, in a clone he made and in a clone
  // Sanad made." What the integration branch holds keeps his own rules there, so his list is what a copy would bring new.
  if (own) finds = pc.on ? ownQuestion(top, { env, limitMs: LIMIT_MS }) : [];
  else {
    if (pc.on ? project : !['no-clone', 'not-sent'].includes(pc.why)) return null;
    if (notSent(top, { env, whole: !project, history: false })) return null;
    const head = execFileSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: top, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    finds = openFinds(top, historyFinds(top, head, { env, limitMs: LIMIT_MS }), env);
  }
  return finds.length ? { common, finds, id: listId(common, finds), hidden: notShown(finds) } : null;
}
const answersOf = (common, env) => { const a = readJson(answersFile(common, env)).answers; return Array.isArray(a) ? a.filter((x) => x && typeof x === 'object') : []; };
// Why the owner is not asked now, as one line, or ''. His no stands for the repository; a question with no answer for this task.
function closed(q, notes, env) {
  const answers = answersOf(q.common, env), asked = readJson(path.join(notes, ASKED));
  if (answers.length && answers[answers.length - 1].answer === 'no') return `SECOND PC: the owner said no to copying what this repository's history holds, so ${HERE}`;
  if (q.hidden) return `SECOND PC: this repository's history holds what looks like a secret, and its list cannot be shown whole (${q.hidden}), so the owner is not asked and ${HERE}`;
  return asked.id && !answers.some((a) => a.id === asked.id) ? `SECOND PC: the owner has not said yes to copying what this repository's history holds, so ${HERE}; he is not asked again in this task` : '';
}

/** The lines `sanad.mjs start` and `next` print: the step while the question is due, one line when it is closed, else []. */
export async function historyStep(top, { notes, env = process.env } = {}) {
  let q = null;
  try { q = await openQuestion(top, { notes, env }); } catch { return []; }   // not certain: the run's own line says why it stays here
  if (!q) return [];
  const said = closed(q, notes, env);
  if (said) return [said];
  return [`OWNER QUESTION: this repository's history holds what looks like a secret (${rowsOf(q.finds).length} found), so ${HERE}. Ask him once, in a message of its own before the plan; the work goes on here meanwhile:`,
    `  $ node "${SANAD}" history-ask --repo "${top.replace(/\\/g, '/')}" --notes "${path.resolve(notes).replace(/\\/g, '/')}"`];
}

/** Saves the question and prints it with its list. 0: asked; 1: no question is due; 2: this session may not ask. */
export async function historyAsk(top, { notes, env = process.env, print }) {
  if (!await ownSession(top, env)) { print(`HISTORY: not asked — only the owner's own session asks this; ${HERE}`); return 2; }
  let q = null;
  try { q = await openQuestion(top, { notes, env }); } catch { /* not certain */ }
  if (!q) { print('HISTORY: no question is due — the history is not the one reason this repository stays here'); return 1; }
  const said = closed(q, notes, env);
  if (said) { print(said); return 1; }
  const question = questionOf(q.id, q.finds);
  const out = [], put = (s) => out.push(s);
  if (await (await notesTool()).main(['ask-yn', '--question', question, '--for', FOR, '--notes', notes], put, put) !== 0) { print(`HISTORY: not asked — the question could not be saved: ${out.join('').trim().split('\n')[0]}`); return 1; }
  writeJson(path.join(notes, ASKED), { version: 1, id: q.id, question, at: new Date().toISOString(), finds: q.finds.map(({ id, name, says }) => ({ id, name, says })) });
  for (const l of ['SAY THIS TO THE OWNER, alone in one message, every line of the list and the last line exactly as they are (a list that is not whole takes no yes):',
    'The history of this repository holds what looks like a secret:', ...rowsOf(q.finds).map((r) => `- ${r}`),
    'Yes: Sanad copies the repository to the second PC with these, and heavy work runs there.', `No, or no answer: nothing is copied, and ${HERE}.`, question,
    `AFTER HIS REPLY: node "${SANAD}" history-yes --repo "${top.replace(/\\/g, '/')}" --notes "${path.resolve(notes).replace(/\\/g, '/')}" --words "<his whole reply>"`]) print(l);
  return 0;
}

/** Saves the owner's typed yes or no for the repository. 0: saved; 2: the words do not count. */
export async function historyAnswer(top, { notes, words, env = process.env, print }) {
  const no = (why) => { print(`HISTORY: not saved — ${why}; ${HERE}`); return 2; };
  if (!await ownSession(top, env)) return no('only the owner\'s own session can save this answer, and words that a bot passes on never count');
  const common = commonDir(top, env), asked = readJson(path.join(notes, ASKED));
  if (!whole(common, asked)) return no('no question about this repository\'s history is saved in this task (sanad.mjs history-ask)');
  const tool = await notesTool(), yn = tool.yesNoAnswer(words, { notes, repo: top }, FOR);
  if (!yn.ok) return no(yn.why);
  if (yn.question !== asked.question) return no('the saved question is another one');
  const session = ownersLog({ ...yn, upTo: yn.repliedAt }, env);
  if (!session) return no('his reply is in no session log of this PC that is certainly his own');
  if (!(yn.codex ? !env.CLAUDE_CODE_SESSION_ID && [undefined, '', session].includes(env.CODEX_THREAD_ID) : env.CLAUDE_CODE_SESSION_ID === session)) return no('the session that holds his reply is not this one');
  if (yn.answer === 'yes' && !stoodWhole(tool, { ...yn, upTo: yn.repliedAt }, asked)) return no('the message with the question did not show every line of the list, so he did not see all of it');
  const answer = { answer: yn.answer, words: yn.words, at: new Date().toISOString(), id: asked.id, question: yn.question, askedAt: yn.askedAt, repliedAt: new Date(yn.repliedAt).toISOString(), log: yn.log, ...(yn.codex ? { codex: true } : {}), session, owner: true, finds: asked.finds };
  writeJson(answersFile(common, env), { version: 1, answers: [...answersOf(common, env), answer] });
  tool.recordYesNo({ notes }, yn);
  print(yn.answer === 'yes' ? 'HISTORY: yes saved for this repository — exactly the files he was shown may go to the second PC; anything new in the history is asked about again' : `HISTORY: no saved for this repository — it is not asked again, and ${HERE}`);
  return 0;
}

// The list, its code and the question belong together, and to this repository.
const whole = (common, a) => Array.isArray(a.finds) && a.finds.length > 0 && a.finds.every((f) => f && typeof f.id === 'string' && typeof f.name === 'string') && a.id === listId(common, a.finds) && String(a.question).endsWith(`(list ${a.id})?`);
/**
 * The id of the session whose log this is, when it is one the owner types in; else ''. 2026-12-22 (review of 1.6.5): any log in the
 * hosts' folders counted, so a "yes" that an agent gave its helper was the owner's. Claude Code keeps an own session as
 * <projects>/<repository>/<its id>.jsonl, a helper's deeper and with another id in its lines; a run with no person (claude -p)
 * says "sdk" in them. Codex says it in the first line: `cli` and `vscode` are a person's; `exec` and a helper are not.
 */
function ownersLog({ log, codex, upTo }, env) {
  try {
    const home = codex ? path.join(env.SANAD_CODEX_DIR || path.join(os.homedir(), '.codex'), 'sessions') : env.SANAD_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
    const at = path.relative(real(home), real(log)), folders = at.split(path.sep);
    if (!log || !at || path.isAbsolute(at) || folders[0] === '..') return '';
    const lines = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.trim());
    if (codex) {
      const first = JSON.parse(lines[0]), p = first.type === 'session_meta' ? first.payload : {};
      return ['cli', 'vscode'].includes(p.source) && typeof p.id === 'string' ? p.id : '';
    }
    const id = path.basename(folders[1] || '', '.jsonl');
    if (folders.length !== 2 || folders[1] !== `${id}.jsonl` || !id) return '';
    const other = (r) => r.isSidechain === true || /^sdk/.test(String(r.entrypoint || '')) || (r.sessionId !== undefined && r.sessionId !== id);
    return lines.map((l) => { try { return JSON.parse(l) || {}; } catch { return {}; } }).some((r) => !(Date.parse(r.timestamp) > upTo) && other(r)) ? '' : id;
  } catch { return ''; }
}
// Whether the log shows the whole list in the message he answered.
const stoodWhole = (tool, { log, codex, upTo }, { question, finds }) => {
  const r = tool.lastReply({ ...(codex ? { codexLog: log } : { transcript: log }), upTo });
  return Boolean(r && r.newest) && listStood(r.newest.asked, question, finds);
};
/** The places in `answers` of each yes that the owner's session log still shows. */
export async function confirm(common, answers, env = process.env) {
  const tool = await notesTool(), out = [];
  answers.forEach((a, i) => {
    try {
      const upTo = Date.parse(a.repliedAt);
      // An answer with no session of the owner's in it (saved before 2026-12-22) counts for nothing: he is asked once more.
      if (a.answer !== 'yes' || !whole(common, a) || a.owner !== true || !a.session || ownersLog({ ...a, upTo }, env) !== a.session) return;
      const yn = tool.yesNoAnswer(a.words, { asked: { question: a.question, for: FOR, at: a.askedAt }, upTo, ...(a.codex ? { codexLog: a.log } : { transcript: a.log }) }, FOR);
      if (yn.ok && yn.answer === 'yes' && yn.repliedAt === upTo && stoodWhole(tool, { ...a, upTo }, a)) out.push(i);
    } catch { /* no yes */ }
  });
  return out;
}

if (process.argv[1] && placeKey(real(process.argv[1])) === placeKey(real(fileURLToPath(import.meta.url)))) {
  const [cmd, common] = process.argv.slice(2);
  if (cmd !== 'confirm' || !common) { console.error('usage: history-yes.mjs confirm <shared git folder>   (the saved answers on stdin)'); process.exitCode = 2; }
  else {
    let answers = [];
    try { answers = JSON.parse(fs.readFileSync(0, 'utf8')).answers; } catch { /* none */ }
    console.log(JSON.stringify(await confirm(common, Array.isArray(answers) ? answers : [])));
  }
}
