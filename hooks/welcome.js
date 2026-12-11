#!/usr/bin/env node
// welcome.js — UserPromptSubmit hook: the Sanad welcome, once per machine, with the developer's first message.
//
// 2026-12-11 (owner, any machine): a developer who installs Sanad sees what it does, how to start, who reviews on this
// machine and how to give a Jira ticket, in the language of their first message. The hook gives the model the facts it
// can see (version, Codex, a second PC, an Atlassian MCP entry); the model writes the welcome and then answers.
//   - Only when the host started it from this plugin (CLAUDE_PLUGIN_ROOT is this folder, CLAUDE_PLUGIN_DATA is set, the
//     event is UserPromptSubmit), as session-start.js setupLines() checks; never in a non-interactive run
//     (CLAUDE_CODE_ENTRYPOINT sdk-*: `claude -p` sets sdk-cli, an interactive session cli).
//   - Once per machine: <plugin data>/welcome.json is claimed before anything is printed; when it exists, nothing is
//     printed. Two first messages at the same moment: only the run that creates the file prints.
//   - Fail open: any error prints nothing and exits 0.
// Test seams: SANAD_SETUP_HOME (the user's home, as scripts/setup.mjs), PATH (the Codex lookup), GIT_CONFIG_GLOBAL (git's
// own: the second PC setting).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MARKER = 'welcome.json';

function readInput() {
  try {
    let s = fs.readFileSync(0, 'utf8');
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    return JSON.parse(s.trim() || '{}');
  } catch { return {}; }
}

/** Started by the host, from this plugin, for a prompt of an interactive session. */
function startedByHost(input, env) {
  const root = env.CLAUDE_PLUGIN_ROOT;
  if (!root || !env.CLAUDE_PLUGIN_DATA || path.resolve(root) !== ROOT) return false;
  if (!input || input.hook_event_name !== 'UserPromptSubmit') return false;
  return !String(env.CLAUDE_CODE_ENTRYPOINT || '').startsWith('sdk');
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
  if (codex) reviewers.push('Codex as the second engine on big tasks');
  if (pc2) reviewers.push(`a second PC (${pc2})`);
  const mcp = atlassianMcp(home);
  const hint = mcp === true ? 'Hint: ~/.claude.json lists an Atlassian MCP server, so its tools are likely in your list.'
    : mcp === false ? 'Hint: ~/.claude.json lists no Atlassian MCP server; a claude.ai connector may still give you Jira tools.'
      : '';
  return [
    'Sanad welcome: this is the developer\'s first message on this machine since Sanad was installed. It comes once only.',
    'Before you answer this message, show the developer the Sanad welcome below. Write it in the language of the developer\'s message. Keep it short: plain short lines, no table. Then answer the message as usual.',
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
    `4. Who reviews on this machine: ${reviewers.join(', ')}.${codex ? '' : ' Codex was not found (it is optional).'}`,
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

function main() {
  const input = readInput();
  const env = process.env;
  if (!startedByHost(input, env)) return;
  const marker = path.join(env.CLAUDE_PLUGIN_DATA, MARKER);
  if (fs.existsSync(marker)) return;
  const home = env.SANAD_SETUP_HOME || os.homedir();
  const text = welcomeText(env, home);
  // The marker comes first: a failed write means no welcome, never a welcome on every message.
  if (!claimMarker(marker, JSON.stringify({ shownAt: new Date().toISOString(), version: pluginVersion() }) + '\n')) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } }));
}

if (require.main === module) {
  try { main(); } catch { /* fail open: no welcome */ }
  process.exitCode = 0;
}
module.exports = { startedByHost, claimMarker, onPath, welcomeText };
