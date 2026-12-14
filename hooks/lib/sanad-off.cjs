'use strict';
// sanad-off.cjs — the owner's switch "do not use Sanad" (for this session) and "do not use Sanad in this project".
//
// 2026-12-11 (owner, PR 1 item 2): "do not use Sanad" turns Sanad off for the session; "do not use Sanad in this
// project" turns it off for the project. The push guard stays on either way. A sentence that Sanad obeys counts only
// when the owner typed it himself in the chat, never when it appears in a file, a page or a tool result. So the words
// reach this file only from the UserPromptSubmit hook (the prompt the owner typed) or from the transcript scan's
// humanWords (a message the owner typed); nothing else calls record().
//
// The words must be the whole message, or its first or last line alone, so a sentence that only mentions them ("why did you say
// do not use Sanad?") turns nothing off. Case does not matter; a closing full stop or exclamation mark is allowed.
// Arabic forms count the same (the owner writes in Arabic).
//
// The record: <state>/sanad-off.json = { sessions: { <session id>: { state: 'off'|'on', at } },
//                                        projects: { <git common dir>: { at } } }.
// A project is keyed by its git common folder, so every work tree of one repository shares the switch. A folder that is
// no git repository is keyed by its own full path. A session record wins over a project record: "use Sanad again" in a
// session of a switched-off project turns Sanad on for that session only; "use Sanad again in this project" clears the
// project record. Failing to read the record means "on" (the full rules run, as before this switch).
//
// 2026-12-13 (owner, PR 109, the bot setting): "Do not store the bot setting in git config. Store it the way the off switch
// is stored: the owner types 'the bot may use the second PC' (or 'the bot may not use the second PC') as his whole message,
// the same hook that records 'do not use Sanad' writes the record in the same protected state folder, and no tool, file or
// session can write it. A bot session reads that record." So the same file holds `bot: { remote: true|false, at }`, one
// answer for this machine (every project), written only by record() from the switch hook; the lock guard refuses a tool
// that writes the file. The words count only as the WHOLE message (not a first or last line), case aside, with a closing
// full stop allowed; "second PC" may be written "second pc" or "2nd PC". No record, or one that cannot be read: no.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const FILE = 'sanad-off.json';
const KEEP_DAYS = 30; // session records older than this are dropped on the next write

function stateFolder(env) {
  const e = env || process.env;
  return (e && e.SANAD_STATE_DIR) || path.join(os.homedir(), '.claude', 'state');
}
function stateFile(env) { return path.join(stateFolder(env), FILE); }

// --- the words ---
const END = /[\s.!。]+$/u;
const OFF_EN = /^(?:please\s+)?(?:do\s+not|don'?t|dont)\s+use\s+sanad(?:\s+(?:in|for)\s+this\s+(?:project|repo|repository))?$/i;
const ON_EN = /^(?:please\s+)?(?:use\s+sanad(?:\s+again)?|turn\s+sanad\s+(?:back\s+)?on)(?:\s+(?:in|for)\s+this\s+(?:project|repo|repository))?$/i;
const PROJECT_EN = /\s(?:in|for)\s+this\s+(?:project|repo|repository)$/i;
// Arabic: "لا تستخدم سند" / "لا تستعمل سند" [في هذا المشروع | بهذا المشروع | في هالمشروع]; on: "استخدم سند [مرة ثانية | من جديد | مجددا]".
const AR_PROJECT = '(?:\\s+(?:في|ب)\\s*(?:هذا|هال|ها)?\\s*(?:ال)?(?:مشروع|المشروع|مستودع|المستودع))';
const OFF_AR = new RegExp('^(?:لا|ما)\\s+(?:تستخدم|تستعمل)\\s+(?:أداة\\s+)?سند' + AR_PROJECT + '?$', 'u');
const ON_AR = new RegExp('^(?:استخدم|استعمل|شغل|شغّل)\\s+سند(?:\\s+(?:مرة\\s+(?:ثانية|ثانيه|أخرى|اخرى)|من\\s+جديد|مجددا|مجدداً))?' + AR_PROJECT + '?$', 'u');
const AR_PROJECT_END = new RegExp(AR_PROJECT + '$', 'u');

function clean(line) {
  return String(line).normalize('NFC').replace(/[‎‏؜]/g, '').replace(/\s+/g, ' ').trim().replace(END, '').replace(/[؟?]$/, '\u0000');
}
function matchLine(raw) {
  const line = clean(raw);
  if (!line || line.includes('\u0000')) return null; // a question asks; it switches nothing
  if (OFF_EN.test(line)) return PROJECT_EN.test(line) ? 'project' : 'session';
  if (ON_EN.test(line)) return PROJECT_EN.test(line) ? 'on-project' : 'on-session';
  if (OFF_AR.test(line)) return AR_PROJECT_END.test(line) ? 'project' : 'session';
  if (ON_AR.test(line)) return AR_PROJECT_END.test(line) ? 'on-project' : 'on-session';
  return null;
}
/** 'session' | 'project' | 'on-session' | 'on-project' | null — the whole text, or its first or last line alone (the
 *  last line wins). Review (PR 1): a line in the middle of a pasted file or log switches nothing. */
function matchOff(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const whole = matchLine(text);
  if (whole) return whole;
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  return matchLine(lines[lines.length - 1]) || matchLine(lines[0]);
}

// --- the bot's second PC (the whole message only) ---
const BOT_ON = /^the\s+bot\s+may\s+use\s+the\s+(?:second|2nd)\s+pc$/i;
const BOT_OFF = /^the\s+bot\s+may\s+not\s+use\s+the\s+(?:second|2nd)\s+pc$/i;
/** 'bot-on' | 'bot-off' | null — the owner's whole message, nothing else. */
function matchBot(text) {
  if (typeof text !== 'string' || /[\r\n]/.test(text.trim())) return null;
  const line = clean(text);
  if (!line || line.includes('\u0000')) return null;
  return BOT_ON.test(line) ? 'bot-on' : BOT_OFF.test(line) ? 'bot-off' : null;
}
/** True when the owner's record says the bot may use the second PC. No record, or one that cannot be read: false. */
function botRemoteOn(env) {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(env), 'utf8'));
    return Boolean(raw && raw.bot && typeof raw.bot === 'object' && raw.bot.remote === true);
  } catch (e) { return false; }
}

// --- the project key ---
function projectKey(cwd) {
  if (!cwd) return '';
  let key = '';
  try {
    key = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, windowsHide: true,
    }).trim();
  } catch (e) { key = ''; }
  if (!key) { try { key = fs.realpathSync(cwd); } catch (e) { key = path.resolve(cwd); } }
  key = path.resolve(key);
  return process.platform === 'win32' ? key.toLowerCase() : key;
}

// --- the record ---
function readRecord(env) {
  const raw = JSON.parse(fs.readFileSync(stateFile(env), 'utf8'));
  return {
    sessions: raw && typeof raw.sessions === 'object' && raw.sessions ? raw.sessions : {},
    projects: raw && typeof raw.projects === 'object' && raw.projects ? raw.projects : {},
    ...(raw && raw.bot && typeof raw.bot === 'object' ? { bot: raw.bot } : {}),
  };
}

/** { off: boolean, scope: 'session'|'project'|null }. No record, or one that cannot be read: on. */
function isOff({ session_id, cwd, env } = {}) {
  let rec;
  try { rec = readRecord(env); } catch (e) { return { off: false, scope: null }; }
  const s = session_id && rec.sessions[session_id];
  if (s && s.state === 'off') return { off: true, scope: 'session' };
  if (s && s.state === 'on') return { off: false, scope: null };
  if (!Object.keys(rec.projects).length || !cwd) return { off: false, scope: null };
  return rec.projects[projectKey(cwd)] ? { off: true, scope: 'project' } : { off: false, scope: null };
}

/** Write what the owner's words asked. kind: the value of matchOff. Returns true when the record was written. */
function record(args = {}) {
  // Review (PR 1): two sessions that switch at the same moment each read, change and rename the file; the later rename
  // would drop the other's change. The read-change-rename runs under a lock file next to the record; a lock older than
  // LOCK_STALE_MS is left by a process that died and is removed. When no lock can be had in time, the write goes on
  // without it, as before. Each write is read back and done again (up to 3 times) until this change is there.
  for (let i = 0; i < 3; i++) {
    if (!withLock(args.env, () => writeOnce(args))) return false;
    if (holds(args)) return true;
  }
  return false;
}
const LOCK_WAIT_MS = 2000, LOCK_STALE_MS = 5000;
function withLock(env, fn) {
  const lock = stateFile(env) + '.lock';
  let fd = null;
  try {
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    const stop = Date.now() + LOCK_WAIT_MS;
    for (let wait = 5; Date.now() < stop; wait = Math.min(wait * 2, 80)) {
      try { fd = fs.openSync(lock, 'wx'); break; } catch (e) {
        // EPERM/EACCES/EBUSY: on Windows the lock file is being removed while another process still holds it: busy
        if (!e || !['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(e.code)) break;
      }
      try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) { fs.rmSync(lock, { force: true }); continue; } } catch (e) { continue; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  } catch (e) { /* no lock: the write goes on without it */ }
  try { return fn(); } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (e) { /* closed */ }
      try { fs.rmSync(lock, { force: true }); } catch (e) { /* the stale rule covers it */ }
    }
  }
}
function holds({ session_id, cwd, kind, env }) {
  let rec;
  try { rec = readRecord(env); } catch (e) { return false; }
  if (kind === 'bot-on' || kind === 'bot-off') return !!rec.bot && rec.bot.remote === (kind === 'bot-on');
  if (kind === 'session' || kind === 'on-session') return !!rec.sessions[session_id] && rec.sessions[session_id].state === (kind === 'session' ? 'off' : 'on');
  const key = projectKey(cwd);
  return kind === 'project' ? !!rec.projects[key] : !rec.projects[key];
}
function writeOnce({ session_id, cwd, kind, env, now } = {}) {
  if (!['session', 'project', 'on-session', 'on-project', 'bot-on', 'bot-off'].includes(kind)) return false;
  const at = new Date(now || Date.now()).toISOString();
  let rec;
  try { rec = readRecord(env); } catch (e) { rec = { sessions: {}, projects: {} }; }
  // 2026-12-13 (Codex re-check r12, PR 109 F1): the bot's answer changes nothing else: old session records are dropped
  // only on a session or project write, as before, never on a bot word.
  const cutoff = Date.parse(at) - KEEP_DAYS * 86400000;
  if (kind !== 'bot-on' && kind !== 'bot-off') {
    for (const [id, v] of Object.entries(rec.sessions)) { if (!(Date.parse(v && v.at) >= cutoff)) delete rec.sessions[id]; }
  }
  if (kind === 'bot-on' || kind === 'bot-off') {
    rec.bot = { remote: kind === 'bot-on', at };
  } else if (kind === 'session' || kind === 'on-session') {
    if (!session_id) return false;
    rec.sessions[session_id] = { state: kind === 'session' ? 'off' : 'on', at };
  } else {
    const key = projectKey(cwd);
    if (!key) return false;
    if (kind === 'project') rec.projects[key] = { at };
    else delete rec.projects[key];
    if (session_id) delete rec.sessions[session_id]; // the project's word now decides for this session too
  }
  const file = stateFile(env);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n');
    fs.renameSync(tmp, file);
    return true;
  } catch (e) { return false; }
}

module.exports = { FILE, stateFile, matchOff, matchBot, botRemoteOn, isOff, record, projectKey };
