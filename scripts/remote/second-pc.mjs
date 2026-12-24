#!/usr/bin/env node
// second-pc.mjs — Sanad uses the second PC only when the owner asks for it, and only for that task.
//
// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
// for that task. Its name and address stay saved in the settings. Without that sentence all work runs on this PC, even
// when the settings name a second PC." The settings stay where they were (git config sanad.remoteHost, sanad.remoteRepo,
// sanad.remoteAddress, sanad.remoteNode). What changed is when they count: only while this task's notes folder holds
// second-pc.json, written by `sanad.mjs remote --words "<the owner's words>"` after two checks:
//   - the words ask for the second PC (second PC, other PC, PC 2, the saved host's name, remote machine, test machine)
//     and hold no "not", "don't", "without", "never", "no", "avoid", "skip", "instead of" or Arabic "no", and are no question;
//   - the words are whole sentences of one message the owner typed (notes.mjs ownerSaid, the session log's typed messages,
//     never a tool result, a file or a page), typed in the message that started this task or later; a log (Claude or
//     Codex) that cannot show when they were typed saves nothing.
// The record holds the task's start time (task.json startedAt): a record of an earlier task in the same folder counts for
// nothing. One exception, for a session no owner types in: in a bot session, when the owner has typed "the bot may use the
// second PC", the second PC is on without the record (botRemote below). Every remote decision reads secondPc()
// (evidence.mjs, pre-review.mjs, red-proof.mjs, sanad.mjs, browser-check.mjs, the shell scripts through
// `node second-pc.mjs host <top>`).
//
// This file is never copied to the second PC. The files that are (task-folder.mjs, cores.mjs, test-machine-lock.mjs and the
// proof's scripts) never import it statically: they load it lazily, or take the host as a parameter.
//
//   node second-pc.mjs host <work folder>   prints the host and exits 0, or prints a NO-REMOTE line and exits 3
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { nameOf, taskFolder, UNSAFE } from './task-folder.mjs';
import { cloneThere, fileThere, notSent, sessionKind } from './second-pc-setup.mjs';
import { UNREAD, madeClone, placeKey, whyChangedNames, whyOwnCommits } from './send-check.mjs';
import { taskDirOf, readTask } from '../../skills/gate/scripts/notes-dir.mjs';

export const RECORD = 'second-pc.json';
export const VERSION = 1;
export const NOT_ASKED = 'NO-REMOTE: the owner did not ask for the second PC in this task; run on this PC.';
export const NO_SETTING = 'NO-REMOTE: no sanad.remoteHost is set; run on this PC.';
// 2026-12-20 (owner, 1.6.4 item 6): "pc2 by default. When pc2 is set up and reachable, heavy work goes there automatically,
// with no typed sentence. If it is unreachable, run here and say so in one line. The owner can still say "not on pc2" for a
// task. Change the second-PC guard only for this; every other rule that counts only the owner's typed words stays."
// Which rule wins: this one over PR 1 item 3 ("only when I type in plain English that I want it", 2026-12-11) for a normal
// session with a task. A bot session keeps its own rule exactly as before (1.6.0 item 7: only the owner's standing setting).
// "not on pc2" is still read only from the owner's own typed words (recordAsk below, the same two checks as an ask), and it
// is saved as an off record (`off: true`) for this task only. Reachability is not read here: remote-sync.sh and
// remote-preflight.sh answer REMOTE-DOWN, and the work then runs here with one line (unchanged).
export const OWNER_OFF = 'NO-REMOTE: the owner said not to use the second PC in this task; run on this PC.';
export const NO_TASK = 'NO-REMOTE: no Sanad task for this work folder (sanad.mjs start); run on this PC.';
// 2026-12-20 (Codex attack on PR 118): the default is for the plain certain case only. The second PC stays off when this
// task's record is there but cannot be read (it may be the owner's "not on pc2"), when Orca's records cannot say whether a
// bot started this worker, and when no sanad.remoteRepo names the clone there (pc2 is not set up for this repository).
export const BAD_RECORD = `NO-REMOTE: this task's ${RECORD} cannot be read, and it may say not to use the second PC; run on this PC, and ask the owner again.`;
export const UNKNOWN_SESSION = 'NO-REMOTE: whether a bot started this session cannot be read, so the second PC is not used by default; run on this PC.';
export const NO_CLONE = 'NO-REMOTE: no sanad.remoteRepo names this repository\'s clone on the second PC; run on this PC.';
// 2026-12-15 (owner, 1.5.0 item 24): "The snapshot sent to the second PC uses a throwaway identity. Add a test that this
// identity can never appear in a commit of the owner's branch." remote-sync.sh makes the snapshot commit (git commit-tree)
// with this identity, set only for that one command (its snap_name / snap_email hold the same literal), and
// hooks/precommit-guard.js refuses a commit or a push that carries it (its SNAPSHOT_IDENTITY holds the same literal).
// hooks/tests/v15-snapshot-identity.test.mjs checks that the three agree.
export const SNAPSHOT_IDENTITY = Object.freeze({ name: 'sanad-snapshot', email: 'sanad-snapshot@invalid' });

const flat = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
const gitGet = (top, key, env) => {
  try { return execFileSync('git', ['config', '--get', key], { cwd: top, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
};
// The record as saved: null when there is none; { bad: true } when it is there and cannot be read (cut short, locked).
const readRecord = (file) => {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? null : { bad: true }; }
  try { const r = JSON.parse(text); return r && typeof r === 'object' && typeof r.startedAt === 'string' ? r : { bad: true }; } catch { return { bad: true }; }
};

/**
 * The owner's "not on the second PC" goes with a task that is written new because its task.json was damaged or gone (sanad.mjs
 * start): his saved words get the new start time. 2026-12-22 (review of 1.6.5): the new start time made them another task's, and
 * the repository was copied there. Only his "not on" goes on; an ask is typed again.
 */
export function keepOff(notes, startedAt) {
  const file = path.join(notes, RECORD), rec = readRecord(file);
  if (!rec || rec.bad || rec.off !== true || rec.startedAt === startedAt) return;
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ ...rec, startedAt }, null, 2) + '\n');
  fs.renameSync(temp, file);
}

/** The notes folder of the task in this work folder: `notes` when given, else the task pointer's; '' when none. */
function notesOf(top, notes) {
  if (notes) return path.resolve(notes);
  try { return taskDirOf(top) || ''; } catch { return ''; }
}
/** The task's start time (task.json startedAt), or '' when no task can be read. */
function startOf(notes) {
  let task = null;
  try { task = readTask(notes); } catch { task = null; }
  return task && typeof task.startedAt === 'string' ? task.startedAt : '';
}

// 2026-12-13 (owner, PR 109): "a reviewer-bot session has no owner who types, so today's rule would stop the bot from ever
// using the second PC. Add one setting the owner sets once (git config --global sanad.botRemote true): in a bot session
// with that setting, the second PC is used without typed words. In every other session the rule stays exactly as it is."
// 2026-12-13 (owner, PR 109, the design changed): "Do not store the bot setting in git config. Store it the way the off
// switch is stored: the owner types 'the bot may use the second PC' (or 'the bot may not use the second PC') as his whole
// message, the same hook that records 'do not use Sanad' writes the record in the same protected state folder, and no
// tool, file or session can write it. A bot session reads that record." The record is lib/sanad-off.cjs's (botRemoteOn),
// written only by the switch hook from the typed prompt; the lock guard refuses a tool that writes it. Its folder
// (SANAD_STATE_DIR) counts only when no Claude settings file sets that variable in its `env` block: that block is the one
// way a session reaches the environment of Sanad's scripts (lib/bot-session.cjs keeps the list of files). Whether this is
// a bot session is lib/bot-session.cjs botSessionBounded: the launcher's own variables, never a session's words; any doubt
// is no bot session.
const req = createRequire(import.meta.url);
const botLib = () => req('../../hooks/lib/bot-session.cjs');
const settingsMoveState = (lib, top, env) => lib.settingsFiles(top, env).some((f) => {
  let s = null;
  try { const t = fs.readFileSync(f, 'utf8'); s = JSON.parse(t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t); } catch { s = null; }
  return Boolean(s && s.env && typeof s.env === 'object' && Object.keys(s.env).some((k) => k.toLowerCase() === 'sanad_state_dir'));
});
/** True when this session is a bot's and the owner typed "the bot may use the second PC". Never throws. */
export function botRemote(top, env = process.env) {
  try {
    // A session whose launch variables cannot make a bot session (lib/bot-session.cjs mayBeBot: no bot run's key, and no
    // worker's id, handle and data folder) is answered at once, with no file read and no child process: a normal session,
    // an ordinary Orca terminal included, pays nothing for this rule (2026-12-13, Codex re-check F4).
    const lib = botLib();
    if (!lib.mayBeBot(env)) return false;
    if (!req('../../hooks/lib/sanad-off.cjs').botRemoteOn(env)) return false;
    if (settingsMoveState(lib, top, env)) return false;
    return lib.botSessionBounded(top, env).bot === true;
  } catch { return false; }
}

/**
 * 2026-12-15 (owner, 1.6.0 item 7): the answer to an ask in a bot session. null: this is no bot session (every rule for a
 * normal session applies). { allowed: true }: the owner's standing setting allows it and the repository names its clone
 * there. { allowed: false, why }: anything else; the session's words are never read. Never throws.
 */
export function botAsk(top, env = process.env) {
  try {
    const lib = botLib();
    if (!lib.mayBeBot(env)) return null;
    if (lib.botSessionBounded(top, env).bot !== true) return null;
  } catch { return null; }
  if (!botRemote(top, env)) return { allowed: false, why: 'that setting is off here' };
  if (!flat(gitGet(top, 'sanad.remoteRepo', env))) return { allowed: false, why: 'no sanad.remoteRepo names the clone there' };
  return { allowed: true, why: '' };
}

/**
 * Whether this task may use the second PC.
 * { on: true, host, project, name, folder, node, words, at } when the owner asked for it in this task; folder is '' when
 * no sanad.remoteRepo is set. In a bot session the owner allowed (botRemote above) the answer is
 * on with words '' and by 'bot-setting', task or no task, when the repository names its clone there (sanad.remoteRepo).
 * { on: false, host: <the saved host or ''>, why: 'no-setting'|'no-task'|'not-asked'|'owner-off'|'bad-record'|
 * 'unknown-session'|'no-clone' } else (the last three with `reason`, for the line that says where the work runs).
 */
export function secondPc(top, { notes, env = process.env } = {}) {
  const host = gitGet(top, 'sanad.remoteHost', env);
  if (!host) return { on: false, host: '', why: 'no-setting' };
  const dir = notesOf(top, notes);
  const startedAt = dir ? startOf(dir) : '';
  const rec = startedAt ? readRecord(path.join(dir, RECORD)) : null;
  if (rec && rec.bad) return { on: false, host, why: 'bad-record', reason: 'this task\'s record of it cannot be read' };
  // 2026-12-22 (review of 1.6.5): with a start time that is no time, whose record this is is not certain, so his "not on" counts.
  const same = rec && (rec.startedAt === startedAt || (rec.off === true && !Number.isFinite(Date.parse(startedAt))));
  const said = Boolean(rec && rec.version === VERSION && same && typeof rec.words === 'string' && rec.words.trim());
  // 1.6.4 item 6: the owner's "not on pc2" for this task (an off record, written only by recordAsk from his typed words).
  const ownerOff = said && rec.off === true;
  const asked = said && !ownerOff;
  if (ownerOff) return { on: false, host, why: 'owner-off' };
  // A bot session keeps its rule exactly (1.6.0 item 7): the record, or the owner's standing setting, never the default.
  const session = asked ? 'owner' : sessionKind(top, env);
  const bot = !asked && botRemote(top, env);
  // 2026-12-22 (owner, 1.6.5): the owner's own session with no task uses the second PC too. Which rule wins: this one over 1.6.4's
  // "a session with no task runs here", for a session that is the owner's for certain; a bot's or an unknown one keeps it.
  const byDefault = session === 'owner' && !asked && (Boolean(startedAt) || noTaskFor(top, notes));
  const off = { on: false, host, why: startedAt ? 'not-asked' : 'no-task' };
  if (startedAt && session === 'unknown' && !bot) return { ...off, why: 'unknown-session', reason: 'whether a bot started this session cannot be read' };
  if (!asked && !bot && !byDefault) return off;
  // His "not on the second PC" in a session with no task is that session's record (sessionRecord); a task of the session that has no
  // words of its own keeps it.
  const ofSession = byDefault ? readRecord(sessionRecord(top, env)) : null;
  if (ofSession && ofSession.bad) return { on: false, host, why: 'bad-session-record', reason: 'this session\'s record of it cannot be read' };
  if (ofSession && ofSession.off === true && ofSession.version === VERSION && ofSession.startedAt === SESSION && String(ofSession.words || '').trim()) return { on: false, host, why: 'session-off', reason: 'the owner said not to use it in this session' };
  const project = flat(gitGet(top, 'sanad.remoteRepo', env));
  if (byDefault && !project) return { ...off, why: 'no-clone', reason: 'no sanad.remoteRepo names this repository\'s clone there' };
  // 2026-12-13 (Codex re-check F1): the bot's answer is for this machine, every repository; one with no clone there
  // (sanad.remoteRepo) has nowhere to run, so a bot session runs it here (the proof would stop with "set it, or --local").
  if (bot && !project) return off;
  // A path the copy refuses for its shell sign (remote-sync.sh) keeps the work here, never a stopped run.
  if (byDefault && UNSAFE.test(flat(top))) return { on: false, host, why: 'not-sent', reason: 'this folder\'s path holds a shell sign' };
  // 2026-12-22 (owner, 1.6.5): "Copy no login, token, credential or env file." A clone Sanad made itself (sanad.remoteMade) is
  // asked about at every use: a file of that kind that came since keeps the work here. A clone the owner made keeps his rules
  // for what its origin holds; 2026-12-22: a new or changed env or credential file that git does not ignore went there too, so
  // one keeps the work here. This is the early look, for a run that is planned; readySecondPc reads the new commits too, and
  // remote-sync.sh asks about the very commit it sends.
  if (project) {
    let blocked = UNREAD;
    try { blocked = madeClone(top, project, env) ? notSent(top, { env, whole: false }) : whyChangedNames(top, { env }); } catch { /* not certain */ }
    if (blocked) return { on: false, host, why: 'not-sent', reason: `this repository is not sent there: ${blocked}` };
  }
  const name = project ? nameOf(top) : '';
  return { on: true, host, project, name, folder: project ? taskFolder(project, name) : '', node: gitGet(top, 'sanad.remoteNode', env) || 'node', words: asked ? rec.words : '', at: asked ? rec.at || '' : '', ...(bot ? { by: 'bot-setting' } : !asked ? { by: 'default' } : {}) };
}

// 2026-12-22 (owner, 1.6.5): the words of a session with no task. The record is <state>/second-pc/<session>/second-pc.json:
// the host's session id, or this work folder when the host names none. Its name is the one the lock guard keeps every tool
// away from (hooks/check-lock-guard.js OWNER_RECORD); only recordAsk below writes it, from the owner's own typed words.
export const SESSION = 'session';
function sessionRecord(top, env) {
  const id = String(env.CLAUDE_CODE_SESSION_ID || '').replace(/[^\w.-]/g, '').replace(/^\.+/, '');
  let key = id && `session-${id}`;
  if (!key) { let at = path.resolve(top); try { at = fs.realpathSync.native(top); } catch { /* as given */ } key = 'folder-' + crypto.createHash('sha1').update(placeKey(at)).digest('hex').slice(0, 16); }
  return path.join(env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'), 'second-pc', key, RECORD);
}
/** True only when this work folder has no task for certain: no pointer, or a pointer to a folder that holds none any more. Anything that cannot be read is not certain. */
function noTaskFor(top, notes) {
  if (notes) return false;
  try {
    const dir = taskDirOf(top);
    return !dir || (readTask(dir) === null && !fs.existsSync(path.join(dir, RECORD)));
  } catch { return false; }
}

/**
 * 2026-12-22 (owner, 1.6.5): "Cause: second-pc.mjs answers 'no-clone' when sanad.remoteRepo is not set, and byDefault needs a
 * registered task. So a new repository, or an owner session with no task, silently stays on this PC." The answer of secondPc
 * for a heavy tool that starts now: with no clone there the repository's own is made first, once (second-pc-setup.mjs). When it
 * cannot be, the answer is off with the reason, and `say` gets the one line. Bot and unknown sessions are never set up here.
 * `file`: a file of this PC the run needs there by the same path (the proof's --test-env); not there, the run stays here.
 * `lastLine` false: the caller says where the run goes and why itself (pc.reason).
 */
export async function readySecondPc(top, { notes, env = process.env, say = () => {}, waitMs, file = '', lastLine = true } = {}) {
  let pc = secondPc(top, { notes, env });
  const stay = (why, reason) => ({ on: false, host: pc.host, why, reason });
  if (pc.why === 'no-clone' || (pc.on && pc.by !== 'bot-setting')) {
    const r = await cloneThere(top, { host: pc.host, project: pc.project || '', env, say, ...(waitMs ? { waitMs } : {}) });
    if (r.ok) pc = r.changed ? secondPc(top, { notes, env }) : pc;
    else if (!r.quiet) pc = stay('no-setup', r.why);
  }
  // 2026-12-22 (review of 1.6.5): a commit with a password that a clone the owner made does not have yet: the work runs here at once.
  if (pc.on && pc.project && !madeClone(top, pc.project, env)) {
    let blocked = UNREAD;
    try { blocked = whyOwnCommits(top, { env }); } catch { /* not certain */ }
    if (blocked) pc = stay('not-sent', `this repository is not sent there: ${blocked}`);
  }
  if (pc.on && file && fs.existsSync(file)) {
    const there = fileThere(top, { host: pc.host, file, env });
    if (!there) pc = stay('no-file', `${path.basename(file)} ${there === false ? `is not on ${pc.host}` : `could not be found on ${pc.host} for certain`} (an env file is never copied)`);
  }
  if (lastLine && ['no-setup', 'not-sent', 'session-off', 'bad-session-record', 'no-file'].includes(pc.why)) say(`SECOND PC: this runs on this PC — ${pc.reason}`);
  return pc;
}

/**
 * The task's folder on the second PC, in the shape of task-folder.mjs taskOf ({ host, project, name, folder, node }), or
 * null: the owner did not ask for the second PC in this task, or no sanad.remoteRepo is set. The callers that used taskOf.
 */
export function taskThere(top, opts) {
  const pc = secondPc(top, opts);
  return pc.on && pc.project ? { host: pc.host, project: pc.project, name: pc.name, folder: pc.folder, node: pc.node } : null;
}

/** The NO-REMOTE line for a secondPc() answer that is off. */
const OFF_LINES = { 'no-setting': NO_SETTING, 'owner-off': OWNER_OFF, 'no-task': NO_TASK, 'bad-record': BAD_RECORD, 'unknown-session': UNKNOWN_SESSION, 'no-clone': NO_CLONE };
export const noRemoteLine = (pc) => (pc && (OFF_LINES[pc.why] || (pc.reason && `NO-REMOTE: ${pc.reason}; run on this PC.`))) || NOT_ASKED;

// The words that name the second PC, and the words that turn a sentence around.
const NAMES = /\b(?:second|other|another|2nd)\s+(?:pc|computer|machine)\b|\bpc\s*-?\s*(?:2|two)\b|\bremote\s+(?:machine|pc|computer)\b|\btest\s+machine\b/;
// 2026-12-12 (Codex review PR 109 F7): "Avoid the second PC." turned it on. Every word that turns the ask down counts:
// avoid, skip, instead of, no, rather than, except, and Arabic negation (whole words, a leading و or ف and the short
// vowel marks taken off). skills/gate/scripts/integration.mjs keeps the same lists for the PR base branch.
// 2026-12-12 (Codex re-check PR 109 N17): "Use the second PC instead." was refused: "instead" alone counted as a no. Alone
// it is a yes; only "instead of <the second PC>" turns it down ("Run it here instead of the second PC."), and "Use the
// second PC instead of this PC." still asks for it.
const NEGATION = /\b(?:not|no|nor|never|without|dont|cannot|avoid(?:ing)?|skip(?:ping)?|except|rather\s+than|do\s+not|does\s+not)\b|n't\b/;
const NEGATION_AR = /^[وف]?(?:لا|لن|لم|ليس|ليست|مش|مو|ما|بدون|دون|غير|تجنب|بلاش|إلا|الا|عدا|سوى|ممنوع)$/;
const plain = (s) => String(s || '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
const hostWord = (host) => {
  const h = plain(host).replace(/^.*@/, '');
  return h ? new RegExp(`(?<![a-z0-9_.-])${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9_-])`) : null;
};
// What follows each "instead of" (past a leading "using", "running on", "the", "my", …) names the second PC.
const INSTEAD_OF = /\binstead\s+of\s+((?:(?:using|running|working|on|in|the|my|our|your|a|that)\s+)*)/g;
const insteadOfSecondPc = (w, host) => [...w.matchAll(INSTEAD_OF)].some((m) => {
  const rest = w.slice(m.index + m[0].length);
  const at = (re) => Boolean(re) && new RegExp(re.source, re.flags.replace(/[gy]/g, '') + 'y').test(rest);
  return at(NAMES) || at(hostWord(host));
});
const turnsDown = (w, host) => NEGATION.test(w) || insteadOfSecondPc(w, host) || w.replace(/[ً-ْ]/g, '').split(/[^ء-ي]+/).some((x) => NEGATION_AR.test(x));

/** '' when the words ask for the second PC; else why they do not. */
export function asksForSecondPc(words, host = '') {
  const w = plain(words);
  if (!w) return 'no words were given';
  if (/\?\s*$/.test(w)) return 'the words ask a question; they do not ask for the second PC';
  // 2026-12-13 (Codex re-check r12, PR 109 F2): "the bot may use the second PC" is the owner's answer for bot sessions
  // (lib/sanad-off.cjs matchBot), not an ask for this task: words that hold "the bot may" never turn the second PC on here.
  // 2026-12-13 (Codex re-check r13, PR 109): "run the bot tests on the second PC" is a task's ask.
  // 2026-12-13 (Codex re-check r14, PR 109): one plain rule, safe when unsure: words holding both "bot" and "may" say
  // what a bot may do ("only the reviewer bot may use the second PC") and never turn it on for this task; the owner
  // asks again in other words, and the work runs here meanwhile.
  if (/\bbots?\b/i.test(w) && /\bmay\b/i.test(w)) return 'the words say what a bot may do; they answer for bot sessions, not for this task';
  const named = NAMES.test(w) || Boolean(hostWord(host)?.test(w));
  if (!named) return `the words do not name the second PC (second PC, other PC, PC 2${host ? `, ${host}` : ''}, remote machine or test machine)`;
  if (turnsDown(w, host)) return 'the words hold "not", "don\'t", "without" or "never" (or "no", "avoid", "skip", "instead of", an Arabic "no"); they do not ask for the second PC';
  return '';
}

/** 1.6.4 item 6: true when the words name the second PC and turn it down for this task ("not on pc2"), and ask no question. */
export function turnsDownSecondPc(words, host = '') {
  const w = plain(words);
  if (!w || /\?\s*$/.test(w)) return false;
  if (/\bbots?\b/i.test(w) && /\bmay\b/i.test(w)) return false;
  // 2026-12-20 (Codex attack on PR 118): "Use pc2, not this PC." was saved as a refusal. The part of the sentence that first
  // names the second PC says yes or no to it; a no in another part is about something else.
  // A dot inside a word is part of a host's name ("build.lan"), no end of a sentence.
  const part = w.split(/[,;:!،؛]+|\.+(?=\s|$)|\s[-–—]\s|\sbut\s/).find((p) => NAMES.test(p) || Boolean(hostWord(host)?.test(p)));
  return Boolean(part) && turnsDown(part, host);
}

// The task starts with the owner's message that asked for it, typed just before `sanad.mjs start` wrote task.json. So the
// bound is that message: the newest one the owner typed before startedAt. An ask in it or in a later message counts; an
// ask only in an earlier message (an earlier task of the same session) does not.
// true: such a message holds the words as whole sentences; false: only earlier messages do; null: no session log, no time
// on the rows, or no reader (recordAsk then refuses: nothing shows the ask belongs to this task).
// `file`: tests hand in their own session log.
// 2026-12-12 (Codex review PR 109 F8): on a Codex host no Claude log exists, the check read nothing, and an earlier task's
// ask passed. With no answer from the Claude log, the newest Codex session of the repository is read (note-check.mjs
// codexSession; its typed messages are the two line kinds codexUserMessages reads, each with its own timestamp).
// 2026-12-20 (Codex attack on PR 118): 'turned-down' when, after the last message that holds the words (or later in that
// message), the owner turned the second PC down: an older "Use pc2." read again never undoes his newer "Not on pc2."
const turnedDownAfter = (typed, words, host) => {
  const last = typed.map((m) => m.hit).lastIndexOf(true), w = plain(words);
  return typed.slice(last).some((m, i) => {
    const text = plain(m.text.replace(/\n+/g, '. '));
    const rest = i === 0 ? text.slice(Math.max(0, text.lastIndexOf(w)) + w.length) : text;
    return rest.split(/(?<=[.!?؟])\s+/).some((s) => turnsDownSecondPc(s, host));
  });
};
const codexSaid = (o) => {
  const p = o && o.type === 'event_msg' && o.payload;
  if (!p) return null;
  if (p.type === 'user_message' && typeof p.message === 'string') return p.message;
  if (p.type === 'item_completed' && p.item && p.item.type === 'UserMessage' && Array.isArray(p.item.content)) {
    return p.item.content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n') || null;
  }
  return null;
};
export async function typedSince(words, repo, startedAt, file = '', host = '') {
  let scan, candidates, codexSession, wholeSentences;
  try {
    const nc = await import('../../skills/gate/scripts/note-check.mjs');
    ({ wholeSentences } = await import('../../skills/gate/scripts/notes.mjs'));
    scan = nc.loadScan(); candidates = nc.transcriptCandidates; codexSession = nc.codexSession;
  } catch { return null; }
  if (typeof scan.humanWords !== 'function' || typeof wholeSentences !== 'function') return null;
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return null;
  const given = Boolean(file);
  if (!file) { try { file = candidates(repo)[0] || ''; } catch { file = ''; } }
  const judgeLog = (log, saidOf) => {
    let rows;
    try { rows = fs.readFileSync(log, 'utf8').split('\n'); } catch { return null; }
    const typed = [];   // { at, hit } for each message the owner typed, in order
    for (const row of rows) {
      if (!row.trim()) continue;
      let entry; try { entry = JSON.parse(row); } catch { continue; }
      let said = null; try { said = saidOf(entry); } catch { said = null; }
      if (!said) continue;
      typed.push({ at: Date.parse(entry.timestamp), text: String(said), hit: wholeSentences(said, words) });
    }
    const hits = typed.filter((m) => m.hit);
    if (!hits.length || hits.some((m) => !Number.isFinite(m.at))) return null;
    let first = 0;   // the message that started the task: the newest typed before startedAt
    typed.forEach((m, i) => { if (Number.isFinite(m.at) && m.at < start) first = i; });
    const since = typed.some((m, i) => m.hit && i >= first);
    return since && turnedDownAfter(typed, words, host) ? 'turned-down' : since;
  };
  let answer = file ? judgeLog(file, (e) => scan.humanWords(e)) : null;
  if (answer === null && !given && typeof codexSession === 'function') {
    let codex = '';
    try { codex = codexSession(repo); } catch { codex = ''; }
    if (codex) answer = judgeLog(codex, codexSaid);
  }
  return answer;
}

/**
 * Saves the owner's ask for the second PC in this task's notes folder, after both checks.
 * { ok: true, host, line } or { ok: false, code, line } (code 3: no task or no setting; 2: the words do not count).
 * `transcript`: the session log to read (tests); by default the newest log of the task's repository.
 */
export async function recordAsk(top, { notes, words, env = process.env, transcript = '', now = Date.now() } = {}) {
  const text = String(words || '').replace(/\s+/g, ' ').trim();
  const host = gitGet(top, 'sanad.remoteHost', env);
  if (!host) return { ok: false, code: 3, line: 'REMOTE: not saved — no second PC is set (git config --global sanad.remoteHost <name>); the work runs on this PC' };
  const dir = notesOf(top, notes);
  const startedAt = dir ? startOf(dir) : '';
  // 2026-12-15 (owner, 1.6.0 item 7): "Today the second-PC guard refused the owner's permission because the bot relayed his
  // words, and the worker then ran on the second PC anyway. Both are wrong. Fix both: the owner's standing setting 'the bot
  // may use the second PC' is the one accepted way for a bot session, recorded by the guard as such; words that a bot, a
  // prompt file or a tool passes on stay refused, as today; and when the guard refuses, the worker does not use the second
  // PC by any other route. Do not weaken the guard for any other case." In a bot session the words are never read: the
  // owner's setting decides (botRemote), and the record says so (by 'bot-setting'). Every other session goes on below,
  // exactly as before. hooks/second-pc-guard.js keeps a refused bot session off the second PC by any other route.
  const bot = botAsk(top, env);
  if (bot) {
    if (!bot.allowed) return { ok: false, code: 2, line: `REMOTE: not saved — this is a bot session, and words that a bot, a prompt file or a tool passes on never count; only the owner's standing setting (he types "the bot may use the second PC") lets a bot session use it${bot.why ? `, and ${bot.why}` : ''}. The work runs on this PC, and no other route reaches the second PC.` };
    // 2026-12-20 (Codex review of PR 118): the owner's own "not on pc2" for this task stands; a bot's ask never replaces it.
    const had = startedAt ? readRecord(path.join(dir, RECORD)) : null;
    if (had && (had.bad || (had.startedAt === startedAt && had.off === true))) return { ok: false, code: 2, line: `REMOTE: not saved — ${had.bad ? 'this task\'s record cannot be read, and it may say not to use the second PC' : 'the owner said not to use the second PC in this task'}; a bot session does not change that. The work runs on this PC.` };
    if (startedAt) {
      const file = path.join(dir, RECORD);
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, JSON.stringify({ version: VERSION, words: '', by: 'bot-setting', at: new Date(now).toISOString(), startedAt }, null, 2) + '\n');
      fs.renameSync(temp, file);
    }
    return { ok: true, host, line: `MODE: two PCs — ${host}, allowed by the owner's standing setting for bot sessions` };
  }
  // 2026-12-22 (owner, 1.6.5): "The owner can still turn it off with his own words." In his own session with no task the same
  // words, after the same two checks, are saved for the session (sessionRecord). Any other session needs a task, as before.
  const free = !startedAt && noTaskFor(top, notes) && sessionKind(top, env) === 'owner';
  if (!startedAt && !free) return { ok: false, code: 3, line: 'REMOTE: not saved — no task for this work folder; run sanad.mjs start first' };
  const unit = free ? 'session' : 'task';
  // 1.6.4 item 6: the second PC is on by default, so the owner's words that turn it down for this task ("not on pc2") are
  // saved as an off record, after the same two checks as an ask (his own typed sentences, typed in this task).
  const off = turnsDownSecondPc(text, host);
  const content = off ? '' : asksForSecondPc(text, host);
  if (content) return { ok: false, code: 2, line: `REMOTE: not saved — ${content}. The second PC stays as it was for this ${unit}.` };
  let said = null;
  try {
    const { ownerSaid } = await import('../../skills/gate/scripts/notes.mjs');
    said = ownerSaid(text, transcript ? { transcript } : free ? { repo: top } : { notes: dir }, true);
  } catch { said = null; }
  if (said !== true) {
    return { ok: false, code: 2, line: `REMOTE: not saved — ${said === false ? 'these words are not whole sentences of a message the owner typed' : 'no session log of the owner\'s messages could be read'}; only the owner's own typed words change the second PC for a ${unit}. The second PC stays as it was for this ${unit}.` };
  }
  let task = null;
  try { task = free ? null : readTask(dir); } catch { task = null; }
  // A session has no start to compare with: any message of its log counts, and the newest words win (turned-down).
  const since = await typedSince(text, task && task.repo ? task.repo : top, free ? new Date(1).toISOString() : startedAt, transcript, host);
  if (since === 'turned-down' && !off) return { ok: false, code: 2, line: `REMOTE: not saved — after these words the owner turned the second PC down, and his newest words count. The second PC stays as it was for this ${unit}.` };
  if (since === false) return { ok: false, code: 2, line: 'REMOTE: not saved — the owner typed these words before the message that started this task; an ask counts only for its own task. The second PC stays as it was for this task.' };
  // 2026-12-12 (Codex review PR 109 F8): a check that cannot show the words belong to this task refuses, not passes.
  if (since !== true && since !== 'turned-down') return { ok: false, code: 2, line: `REMOTE: not saved — no session log with times shows the owner typed these words in this ${unit}; an ask counts only for its own ${unit}. The second PC stays as it was for this ${unit}.` };
  const file = free ? sessionRecord(top, env) : path.join(dir, RECORD);
  if (free) fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ version: VERSION, words: text, ...(off ? { off: true } : {}), at: new Date(now).toISOString(), startedAt: free ? SESSION : startedAt }, null, 2) + '\n');
  fs.renameSync(temp, file);
  return { ok: true, host, line: off ? `MODE: one PC — the owner said not on ${host} for this ${unit}; everything runs here` : `MODE: two PCs — ${host}, asked by the owner for this ${unit}` };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  const [cmd, top] = process.argv.slice(2);
  if (cmd !== 'host' || !top) { console.error('usage: second-pc.mjs host <work folder>'); process.exitCode = 2; }
  else {
    // A script asks right before it goes there: a repository with no clone there gets its own first (readySecondPc). What it
    // says meanwhile goes to stderr; stdout holds the one answer the scripts read.
    const pc = await readySecondPc(top, { say: (l) => console.error(l), lastLine: false });
    if (pc.on) console.log(pc.host);
    else { console.log(noRemoteLine(pc)); process.exitCode = 3; }
  }
}
