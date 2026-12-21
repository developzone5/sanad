#!/usr/bin/env node
// welcome.js — UserPromptSubmit hook: the Sanad welcome, once per machine, with the developer's first message.
//
// 2026-12-11 (owner, any machine): a developer who installs Sanad sees what it does, how to start, who reviews on this
// machine and how to give a Jira ticket, in the language of their first message. The hook gives the model the facts it
// can see (version, Codex, a second PC, an Atlassian MCP entry); the model writes the welcome and then answers.
//   - Only when the host started it from this plugin (CLAUDE_PLUGIN_ROOT is this folder, CLAUDE_PLUGIN_DATA is set, the
//     event is UserPromptSubmit), as session-start.js setupLines() checks; never in a non-interactive run
//     (CLAUDE_CODE_ENTRYPOINT sdk-*: `claude -p` sets sdk-cli; an interactive session sets cli, or remote in a cloud
//     session, and both get the welcome).
//   - 2026-12-11 (owner, PR 1 item 2): never while the owner's switch is off ("do not use Sanad", for the session or the
//     project; lib/sanad-off.cjs), nor on the very prompt that types it (the switch hook runs beside this one).
//   - Once per machine, in two steps (review 2026-12-11, Codex: a session closed before its reply must not use up the
//     welcome). On the prompt, <plugin data>/welcome-pending.json is claimed with the session id before anything is
//     printed; two first messages at the same moment: only the run that creates it prints. On the Stop event of that
//     same session (the reply was given), welcome.json is written and the pending file removed. A pending file of
//     another session older than PENDING_MS is taken over (that session ended before its reply); a younger one means
//     another session is showing the welcome now. When welcome.json exists, nothing is printed.
//   - Fail open: any error prints nothing and exits 0.
//   - 2026-12-12 (owner, PR 3 items 1 and 4): Codex is optional (the second reviewer is a fresh Claude without it), and
//     the welcome carries the reply language rule.
// Test seams: SANAD_SETUP_HOME (the user's home, as scripts/setup.mjs), PATH (the Codex lookup), GIT_CONFIG_GLOBAL (git's
// own: the second PC setting).
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MARKER = 'welcome.json';
const PENDING = 'welcome-pending.json';
const PENDING_MS = 10 * 60 * 1000;

function readInput() {
  try {
    let s = fs.readFileSync(0, 'utf8');
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    return JSON.parse(s.trim() || '{}');
  } catch { return {}; }
}

/** Started by the host, from this plugin, for a prompt (or the end of a reply) of an interactive session. */
function startedByHost(input, env) {
  const root = env.CLAUDE_PLUGIN_ROOT;
  if (!root || !env.CLAUDE_PLUGIN_DATA || path.resolve(root) !== ROOT) return false;
  if (!input || (input.hook_event_name !== 'UserPromptSubmit' && input.hook_event_name !== 'Stop')) return false;
  return !String(env.CLAUDE_CODE_ENTRYPOINT || '').startsWith('sdk');
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** The pending claim may be taken: none, or another session's that is older than PENDING_MS. False while a session is
 *  showing the welcome now. `judged`: the claim's text as this run read it (a test passes an earlier read). */
function pendingFree(file, session, now, judged) {
  let raw = judged;
  if (raw === undefined) {
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT'; }
  }
  let p = null;
  try { p = JSON.parse(raw); } catch { /* a broken claim is an old one */ }
  const at = p ? Date.parse(p.at) : NaN;
  if (p && (p.session === session || (Number.isFinite(at) && now - at < PENDING_MS && now >= at))) return false;
  // Of the runs that judged this same old claim, only the one that creates its take-over mark goes on (re-check
  // 2026-12-11, Codex: a run that read the old claim must never remove the new claim another run put in its place).
  const mark = `${file}.takeover-${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}`;
  try { fs.closeSync(fs.openSync(mark, 'wx')); } catch { return false; }
  try {
    if (fs.readFileSync(file, 'utf8') !== raw) return false;
    fs.unlinkSync(file);
  } catch { /* already gone */ }
  return true;
}

/** The take-over marks, removed once the welcome is done. */
function dropMarks(dir) {
  try {
    for (const n of fs.readdirSync(dir)) if (n.startsWith(`${PENDING}.takeover-`)) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* gone */ } }
  } catch { /* no folder */ }
}

/** Creates the marker whole (temp file, then link or rename). False when another run created it first. */
function claimMarker(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, body);
  try {
    // A hard link fails when the name exists, so only one of two runs at the same moment wins.
    fs.linkSync(tmp, file);
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    fs.renameSync(tmp, file);   // a file system without hard links: a plain atomic rename
    return true;
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* renamed, or already gone */ }
  }
}

function pluginVersion() {
  try { return String(JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version || ''); } catch { return ''; }
}

/** An executable named `name` on PATH (with PATHEXT on Windows). The file is found, never run. */
function onPath(name, env) {
  const win = process.platform === 'win32';
  const exts = win ? String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const raw of String(env.PATH || '').split(path.delimiter)) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try {
        if (!fs.statSync(file).isFile()) continue;
        if (!win) fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch { /* not here */ }
    }
  }
  return null;
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** One line of a setting, without control characters, cut to `limit`. */
function shown(v, limit) {
  const s = String(v).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  return s.length > limit ? s.slice(0, limit) + '...' : s;
}

function remoteHost() {
  try {
    const out = execFileSync('git', ['config', '--global', '--get', 'sanad.remoteHost'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true });
    return shown(out.split(/\r?\n/)[0], 60);
  } catch { return ''; }
}

/** true / false when <home>/.claude.json was read: does a top-level MCP server name or url hold "atlassian"; null when unread. */
function atlassianMcp(home) {
  try {
    const servers = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8').replace(/^﻿/, '')).mcpServers;
    if (!servers || typeof servers !== 'object') return false;
    return Object.entries(servers).some(([name, s]) => /atlassian/i.test(name) || /atlassian/i.test(String((s && s.url) || '')));
  } catch { return null; }
}

function welcomeText(env, home) {
  const version = pluginVersion();
  const codex = !!onPath('codex', env) && isDir(path.join(home, '.codex'));
  const pc2 = remoteHost();
  const reviewers = ['Claude reviewers (Opus and Sonnet)'];
  // 2026-12-12 (owner, PR 3 item 1): Codex is optional. Where it is installed it stays the second engine; without it the
  // second reviewer is a fresh Claude on Fable, or on Sonnet when the account has no Fable (never Opus, the writer).
  if (codex) reviewers.push('Codex as the second engine on every task');
  else reviewers.push('a second Claude reviewer as the second engine (Fable, or Sonnet when your account has no Fable)');
  // 2026-12-20 (owner, 1.6.4 item 6): the saved second PC takes heavy work by default when it answers; the owner can say
  // "not on <host>" for a task (scripts/remote/second-pc.mjs). This wins over PR 1 item 3's "used only when you ask".
  if (pc2) reviewers.push(`a second PC (${pc2}, used by default for heavy work when it answers; say "not on ${pc2}" for a task to keep it on this PC)`);
  const mcp = atlassianMcp(home);
  const hint = mcp === true ? 'Hint: ~/.claude.json lists an Atlassian MCP server, so its tools are likely in your list.'
    : mcp === false ? 'Hint: ~/.claude.json lists no Atlassian MCP server; a claude.ai connector may still give you Jira tools.'
      : '';
  return [
    'Sanad welcome: this is the developer\'s first message on this machine since Sanad was installed. It comes once only.',
    'Before you answer this message, show the developer the Sanad welcome below. Write it in the language of the developer\'s message. Keep it short: plain short lines, no table. Then answer the message as usual.',
    // 2026-12-12 (owner, PR 3 item 4): the reply language rule, as the rulebook states it.
    'Language: every reply uses the language of the developer\'s latest message. In Arabic, write simple Arabic with no English word inside an Arabic sentence; put a code name, command, file or branch alone on its own line or in a code block.',
    '',
    'The welcome:',
    `1. Sanad is on${version ? ` (version ${version})` : ''}.`,
    '2. What it does:',
    '- finds every place your request touches;',
    '- shows a short plan before any code;',
    '- proves a fix with a test that fails before and passes after;',
    '- independent reviewers check the change;',
    '- tries the changed page in a browser;',
    '- never pushes without your yes.',
    '3. How to start: write the task, or give a Jira ticket.',
    `4. Who reviews on this machine: ${reviewers.join(', ')}.${codex ? '' : ' Codex is optional: when the Codex CLI is installed, it becomes the second engine instead.'}`,
    '5. A second task at the same time: claude -w <name> (it opens a separate work folder, a git worktree).',
    '6. Jira. This hook cannot see claude.ai connectors, so decide from your own tool list:',
    '- if you have Atlassian or Jira tools (names like mcp__atlassian__*), say: give the Jira ticket key;',
    '- if you do not, say: paste the ticket text, and offer to connect Jira.',
    'If the developer asks to connect Jira, show these two steps and wait until they are done:',
    '(1) In a terminal: claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp',
    '(2) Restart Claude Code, type /mcp, choose atlassian, choose Authenticate, and sign in in the browser.',
    ...(hint ? [hint] : []),
  ].join('\n');
}

/** Sanad is off for this prompt: its own words turn it off, or the record says off and its words do not turn it on.
 *  Any error reads as on (the welcome goes out as before). */
function switchedOff(input) {
  try {
    const off = require('./lib/sanad-off.cjs');
    const kind = off.matchOff(typeof input.prompt === 'string' ? input.prompt : '');
    if (kind === 'session' || kind === 'project') return true;
    if (kind === 'on-session' || kind === 'on-project') return false;
    return off.isOff({ session_id: input.session_id, cwd: input.cwd || process.cwd() }).off === true;
  } catch { return false; }
}

function main() {
  const input = readInput();
  const env = process.env;
  if (!startedByHost(input, env)) return;
  const marker = path.join(env.CLAUDE_PLUGIN_DATA, MARKER);
  const pending = path.join(env.CLAUDE_PLUGIN_DATA, PENDING);
  if (fs.existsSync(marker)) return;
  const session = String(input.session_id || '');
  if (input.hook_event_name === 'Stop') {
    // The reply to the welcomed message was given: the welcome is done for this machine. Prints nothing.
    const p = readJson(pending);
    if (!p || !session || p.session !== session) return;
    claimMarker(marker, JSON.stringify({ shownAt: p.at, version: p.version }) + '\n');
    try { fs.unlinkSync(pending); } catch { /* gone */ }
    dropMarks(env.CLAUDE_PLUGIN_DATA);
    return;
  }
  if (switchedOff(input)) return;
  const home = env.SANAD_SETUP_HOME || os.homedir();
  const text = welcomeText(env, home);
  const now = Date.now();
  const body = JSON.stringify({ session, at: new Date(now).toISOString(), version: pluginVersion() }) + '\n';
  // The claim comes first: a failed write means no welcome, never a welcome on every message. A host that gives no
  // session id cannot match the Stop event, so the welcome is marked done at once, as before.
  if (!session) { if (!claimMarker(marker, body)) return; }
  else if (!pendingFree(pending, session, now) || !claimMarker(pending, body)) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } }));
}

if (require.main === module) {
  try { main(); } catch { /* fail open: no welcome */ }
  process.exitCode = 0;
}
module.exports = { startedByHost, claimMarker, pendingFree, onPath, welcomeText };
