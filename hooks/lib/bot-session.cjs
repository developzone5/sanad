'use strict';
// bot-session.cjs — was this Claude Code session started by a bot? (2026-12-10, owner, sanad-last-6 item 2)
//
// The stop hook's messages ("Code files were edited this session but no build/test has run...") reached Orca bot chats
// and Slack review sessions, and the background-job stop rule (SG-WAIT) could keep such a session from replying. A
// session a bot started (an Orca bot chat, a Slack reply, a PR review worker a bot started) gets a quiet stop hook.
//
// The fact: what the launcher put in this process's environment when it started the session.
//  - A bot run: Orca starts every bot run with ORCA_BOT_TOOLS_TOKEN (Orca's own words: "A bot run's key to Orca's bot tool
//    relay"; a session that is no bot run gets ORCA_MCP_TOKEN instead). A Slack reply is a bot run.
//  - A worker: Orca starts a dispatched worker with its own ORCA_TERMINAL_HANDLE (`structworker_<id>`, minted for that
//    launch) and ORCA_AGENT_SESSION_ID. Its first dispatch in Orca's orchestration.db (dispatch_contexts, the row with that
//    handle and that session) is the dispatch it was launched for; a later assignment to the same session never changes
//    the answer (review note 2). It is a bot's when both of Orca's stores say so: its origin_ref is `bot-item:...` AND
//    bot-work.sqlite's bot_work holds its id (review note 3: one store alone is not believed). A worker a bot's worker
//    started is followed up through creator_dispatch_id. An owner session (a terminal or a chat Orca did not dispatch) has
//    no worker handle, so no record can make it a worker.
//
// Why a normal session cannot fake it: a hook is a child of the Claude Code process and gets that process's environment,
// fixed when the launcher started it. `export X=...` in the session's shell changes only that shell, never its parent. The
// one way a session can add a variable to the hook's environment is the `env` block of a settings file, so a name that a
// settings file holds, in any case (Windows ignores case in variable names; review note 1), is not believed: user, user
// local, project and project local at every folder up from the session's folder, and the managed file. What stays open: a
// session that writes Orca's own databases by hand, in both stores, for a worker handle Orca launched it with. That is no
// setting a session has; the push guard, which is the barrier for what leaves the machine, still holds there.
//
// Time (review notes 4 and 5): the check runs in a child process with a 3 s limit (botSessionBounded), only when one of the
// launch variables exists; past the limit, or on any doubt (no variable, an empty one, a database or table missing, Node
// without node:sqlite, any error), it is no bot session and the stop hook runs in full, as before.
const fs = require('fs');
const os = require('os');
const path = require('path');

const BOT_RUN = 'ORCA_BOT_TOOLS_TOKEN', SESSION = 'ORCA_AGENT_SESSION_ID', HANDLE = 'ORCA_TERMINAL_HANDLE', DATA = 'ORCA_USER_DATA_PATH';
const NAMES = [BOT_RUN, SESSION, HANDLE, DATA];
const WORKER = /^structworker_[A-Za-z0-9-]+$/;
const MAX_DEPTH = 8;        // Orca nests workers 4 deep by default; a loop in the records ends here
const LIMIT_MS = 3000;      // the stop hook has 20 s in all

// The settings files whose `env` block reaches a hook, from the session's folder.
function settingsFiles(cwd, env) {
  const files = [];
  const home = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  files.push(path.join(home, 'settings.json'), path.join(home, 'settings.local.json'));
  try {
    for (let d = path.resolve(cwd || process.cwd()), i = 0; i < 64; i++) {
      files.push(path.join(d, '.claude', 'settings.json'), path.join(d, '.claude', 'settings.local.json'));
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  } catch (e) { /* the user's files still count */ }
  if (process.platform === 'win32') files.push(path.join(env.ProgramData || 'C:\\ProgramData', 'ClaudeCode', 'managed-settings.json'));
  else if (process.platform === 'darwin') files.push('/Library/Application Support/ClaudeCode/managed-settings.json');
  else files.push('/etc/claude-code/managed-settings.json');
  return files;
}

// True when a settings file names one of the variables, in any case (a raw text match: a file that does not parse counts).
function namedInSettings(names, cwd, env) {
  const lower = names.map((n) => n.toLowerCase());
  for (const f of settingsFiles(cwd, env)) {
    let text;
    try { text = fs.readFileSync(f, 'utf8').toLowerCase(); } catch (e) { continue; }
    if (lower.some((n) => text.includes(n))) return true;
  }
  return false;
}

function openDb(file) {
  if (!fs.existsSync(file)) return null;
  const warn = process.emitWarning;
  process.emitWarning = () => {};   // an experimental-module note would print on stderr
  try {
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(file, { readOnly: true });
  } finally { process.emitWarning = warn; }
}

// The worker a bot started, by Orca's records: the dispatch it was launched for, or the dispatch of a worker above it,
// was a bot's in both of Orca's stores.
function botWorker(sessionId, handle, dataDir) {
  const orch = openDb(path.join(dataDir, 'orchestration.db'));
  if (!orch) return false;
  let work = null;
  try {
    work = openDb(path.join(dataDir, 'bot-work.sqlite'));
    if (!work) return false;
    const inBotWork = work.prepare('SELECT 1 AS hit FROM bot_work WHERE dispatch_id = ? LIMIT 1');
    const byId = orch.prepare('SELECT id, origin_ref, creator_dispatch_id FROM dispatch_contexts WHERE id = ?');
    let row = orch.prepare('SELECT id, origin_ref, creator_dispatch_id FROM dispatch_contexts WHERE assignee_handle = ? AND assignee_orca_session_id = ? ORDER BY created_at, rowid LIMIT 1').get(handle, sessionId);
    for (let depth = 0; row && depth < MAX_DEPTH; depth++) {
      if (/^bot-item:/.test(String(row.origin_ref || '')) && inBotWork.get(String(row.id))) return true;
      row = row.creator_dispatch_id ? byId.get(String(row.creator_dispatch_id)) : null;
    }
    return false;
  } finally {
    try { orch.close(); } catch (e) { /* closed */ }
    try { if (work) work.close(); } catch (e) { /* closed */ }
  }
}

/** { bot: true, why } when a bot started this session, else { bot: false }. Never throws. No time limit of its own. */
function botSession(cwd, env = process.env) {
  try {
    const token = String(env[BOT_RUN] || '').trim();
    const session = String(env[SESSION] || '').trim();
    const handle = String(env[HANDLE] || '').trim();
    if (!token && !session) return { bot: false };
    if (namedInSettings(NAMES, cwd, env)) return { bot: false };
    if (token) return { bot: true, why: 'bot run' };
    const data = String(env[DATA] || '').trim();
    if (WORKER.test(handle) && data && path.isAbsolute(data) && botWorker(session, handle, data)) return { bot: true, why: 'worker a bot started' };
    return { bot: false };
  } catch (e) { return { bot: false }; }
}

/** botSession in a child process with a 3 s limit; only spawned when a launch variable exists. Never throws. */
function botSessionBounded(cwd, env = process.env) {
  try {
    if (!String(env[BOT_RUN] || '').trim() && !String(env[SESSION] || '').trim()) return { bot: false };
    const out = require('child_process').spawnSync(process.execPath, [__filename, String(cwd || process.cwd())],
      { encoding: 'utf8', env, timeout: LIMIT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    if (out.status !== 0 || out.error) return { bot: false };
    const r = JSON.parse(String(out.stdout || '').trim() || '{}');
    return r && r.bot === true ? { bot: true, why: String(r.why || '') } : { bot: false };
  } catch (e) { return { bot: false }; }
}

module.exports = { botSession, botSessionBounded, NAMES };

if (require.main === module) process.stdout.write(JSON.stringify(botSession(process.argv[2])));
