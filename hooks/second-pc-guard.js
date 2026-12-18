#!/usr/bin/env node
/*
 * second-pc-guard.js — PreToolUse hook (Bash, PowerShell). A bot session that may not use the second PC reaches it by
 * no route.
 *
 * 2026-12-15 (owner, 1.6.0 item 7): "Today the second-PC guard refused the owner's permission because the bot relayed his
 * words, and the worker then ran on the second PC anyway. Both are wrong. ... when the guard refuses, the worker does not
 * use the second PC by any other route. Do not weaken the guard for any other case."
 *
 * Sanad's own steps already ask scripts/remote/second-pc.mjs secondPc() before they send work there. This hook closes the
 * other routes a session can type. It refuses only in a bot session (lib/bot-session.cjs: the launcher's own variables)
 * where the owner's standing setting does not allow the second PC (second-pc.mjs botAsk). Every other session is answered
 * at once, with no file read and no child process: nothing changes for it. The push guard (policy-guard.js) is not
 * touched. This hook stays on when Sanad is switched off, like the push checks: it guards the owner's machines, not
 * Sanad's steps.
 * 2026-12-17 (owner, round 4): "close the refused-bot route to the second PC by refusing every remote tool in a refused bot
 * session". The host a command names no longer counts there: another address, an alias or `$(git config ...)` reached the
 * same PC. In such a session every remote tool is refused, whatever host it names (remoteUse below): the ssh family (ssh,
 * scp, sftp, ssh-copy-id, ssh-keyscan, plink, pscp, ...), rsync with a remote path or -e, a git command that reaches a
 * remote (push, fetch, pull, clone, ls-remote) unless its one remote is a plain name (origin) or a local path with no
 * setting that rewrites it (-c, --config-env, a GIT_CONFIG, GIT_SSH or GIT_PROXY variable), git remote add/set-url, submodule add/update/sync, a
 * url setting, PowerShell remoting (Invoke-Command, Enter-/New-PSSession, New-CimSession, -ComputerName, Copy-Item
 * -ToSession/-FromSession), winrs, psexec, and Sanad's remote scripts (scripts/remote/). A $variable or a command
 * substitution as the target is a remote one (doubt = refuse). git to a remote by its plain name stays allowed.
 * Deterministic, no LLM. Fail-OPEN on a broken input, like the other guards: no command, no decision.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

// The rule before round 4, kept beside it so nothing it refused is allowed now: a remote tool's name anywhere in the line
// together with the saved host's name or address.
const REMOTE_TOOL = /(?:^|[^A-Za-z0-9_.-])(?:ssh|scp|sftp|rsync|plink|pscp)(?:\.exe)?(?![A-Za-z0-9_-])|ssh:\/\/|\b(?:Enter|New|Invoke)-PSSession\b|\bInvoke-Command\b/i;
const REMOTE_SCRIPTS = /scripts[\\/]+remote[\\/]+(?!second-pc\.mjs\b)[\w.-]+/i;
const SSH_FAMILY = new Set(['ssh', 'scp', 'sftp', 'ssh-copy-id', 'ssh-keyscan', 'sshpass', 'autossh', 'mosh', 'plink', 'pscp', 'psftp', 'putty',
  'winrs', 'psexec', 'psexec64', 'paexec']);
// PowerShell commands that reach another computer by a positional name too (Enter-PSSession pc2, New-CimSession pc2).
const PS_REMOTE = new Set(['invoke-command', 'icm', 'enter-pssession', 'etsn', 'new-pssession', 'nsn', 'connect-pssession', 'cnsn',
  'receive-pssession', 'rcsn', 'get-pssession', 'gsn', 'new-cimsession', 'connect-wsman', 'invoke-wsmanaction', 'get-wsmaninstance',
  'new-wsmaninstance', 'set-wsmaninstance', 'remove-wsmaninstance', 'restart-computer', 'stop-computer']);
// Text searchers never run their words: `grep ssh notes.txt` is no remote tool (rg only without --pre, which runs one).
const TEXT_ONLY = new Set(['grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls']);
// Words after which the next word is a command again (inside quoted text only the command's own name counts).
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'exec', 'command', 'nohup', 'time', 'timeout', 'nice', 'xargs', 'stdbuf', 'setsid', 'watch',
  'start', 'start-process', 'saps', 'call', 'cmd', 'wsl', 'bash', 'sh', 'zsh', 'powershell', 'pwsh', 'if', 'then', 'else', 'elif', 'do',
  'while', 'until', '!']);
// git's commands that reach a remote, with the options of each that take the next word. In a refused bot session such a
// command passes only when its one remote is a plain name (origin) or a local path, and nothing rewrites or runs it.
const GIT_FETCH = ['--depth', '--deepen', '--shallow-since', '--shallow-exclude', '--refmap', '-j', '--jobs', '--negotiation-tip',
  '--upload-pack', '-o', '--server-option', '--recurse-submodules-default', '--submodule-prefix', '--filter'];
const GIT_NET = {
  push: new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']),
  fetch: new Set(GIT_FETCH),
  pull: new Set([...GIT_FETCH, '-s', '--strategy', '-X', '--strategy-option']),
  'ls-remote': new Set(['--upload-pack', '--exec', '-o', '--server-option', '--sort']),
  clone: new Set(['-o', '--origin', '-b', '--branch', '-u', '--upload-pack', '--reference', '--reference-if-able', '--separate-git-dir',
    '--depth', '--shallow-since', '--shallow-exclude', '-c', '--config', '--template', '-j', '--jobs', '--filter', '--bundle-uri',
    '--server-option', '--ref-format', '--revision']),
};
// Options that run a program or set the remote's address: never in a refused bot session.
const GIT_RUNS = /^(?:--upload-pack|--receive-pack|--exec|-u|-c|--config)(?:=|$)/;
const GIT_GLOBAL_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);
const GIT_URL_KEY = /^(?:remote\..+\.(?:push)?url|url\..+|remote\..+\.(?:uploadpack|receivepack|proxy)|core\.(?:sshcommand|gitproxy))$/i;
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DYN_AT = /^\$[A-Za-z0-9_{(@*!?#-]/;
const SCHEME = /(?:^|=)(?:[a-z+]*ssh[a-z+]*:\/\/|sftp:\/\/|scp:\/\/|ext::)/i;
// A network path in any word, whatever the command: \\host\…, //host/…, \\?\UNC\host\…, a provider path
// (FileSystem::\\host\…), a -Root:\\host or --x=//host value, file://host/…, smb://. Local look-alikes stay local:
// \\?\C:\…, \\.\NUL, `// a comment`, and a URL's own `://`.
const NETWORK_PATH = /(?:^|::|=|^-[A-Za-z]+:)(?:(?:\\\\|\/\/)[?.][\\/]UNC[\\/][^\\/\s]|(?:\\\\|\/\/)(?![?.][\\/])[^\\/\s:]+(?:[\\/]|$))|^(?:file:\/\/(?:\/\/)?(?!\/)[^\\/\s]|smb:\/\/)/i;
/** A local path git reads as one (never `//host` or `\\host`); a drive letter only on Windows, where git reads it so. */
const localPath = (w) => /^(?:\.\.?(?:[\\/]|$)|~[\\/]|\/(?![\\/])|file:\/\/\/)/.test(w) || (process.platform === 'win32' && /^[A-Za-z]:[\\/]/.test(w));

const gitGet = (cwd, key, env) => {
  try { return execFileSync('git', ['config', '--get', key], { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim(); } catch (e) { return ''; }
};
const word = (name) => {
  const h = String(name || '').trim().replace(/^.*@/, '');
  if (!h) return null;
  return new RegExp(`(?<![A-Za-z0-9_.-])${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`, 'i');
};

/**
 * The commands of a shell line: [[{ w, dyn }]], one array of words per command. A quoted string is also read as a command
 * line of its own (`bash -c "ssh pc2"`, `node -e "exec('ssh pc2')"`), so nothing hides in quotes. `ps`: PowerShell rules
 * (` escapes, $(...) is a subexpression); without it bash rules (\ escapes, `...` runs a command). The caller reads both.
 * `dyn`: the word holds a $variable, a command substitution or a %VARIABLE%. A redirect (`<f`, `2>/dev/null`, `2>&1`) is
 * read past: its file is no word of the command. A text searcher's quoted pattern is not read as a command.
 */
function lex(text, ps, depth = 0, out = []) {
  let seg = [], word = null, redirect = false, quoted = [];
  const nested = [];
  const endWord = () => {
    if (word) { if (/%[A-Za-z_]\w*%/.test(word.w)) word.dyn = true; if (redirect) redirect = false; else seg.push(word); }
    word = null;
  };
  const endSeg = () => {
    endWord();
    redirect = false;
    if (!seg.length || !searcher(seg)) nested.push(...quoted);
    if (seg.length) out.push({ seg, nested: depth > 0 });
    seg = []; quoted = [];
  };
  const put = (s, dyn = false) => { word = word || { w: '', dyn: false }; word.w += s; if (dyn) word.dyn = true; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += c === '"' && (text[j] === (ps ? '`' : '\\')) ? 2 : 1;
      const inner = text.slice(i + 1, Math.min(j, text.length));
      put(inner, c === '"' && (/\$[A-Za-z0-9_{(@*!?#-]/.test(inner) || (!ps && inner.includes('`'))));
      quoted.push(inner);
      i = j;
    } else if (c === (ps ? '`' : '\\')) { put(ps ? text[i + 1] || '' : c + (text[i + 1] || '')); i++; }
    else if (c === ' ' || c === '\t') endWord();
    else if (c === '<' || c === '>') {
      if (word && !redirect && /^\d*$/.test(word.w)) word = null; else endWord();
      while ('<>&'.includes(text[i + 1] || '_')) i++;
      redirect = true;
    }
    else if (!ps && c === '`') { put('`', true); endSeg(); }
    else if (';&|\n\r(){}'.includes(c)) endSeg();
    else put(c, c === '$' && DYN_AT.test(text.slice(i, i + 2)));
  }
  endSeg();
  if (depth < 4) for (const s of nested) lex(s, ps, depth + 1, out);
  return out;
}
const ASSIGN = /^(?:\$env:)?[A-Za-z_][A-Za-z0-9_]*=/i;
/** A text searcher (grep, rg without --pre, ...) as this command's program. */
function searcher(seg) {
  const head = seg.find((x) => !ASSIGN.test(x.w));
  return Boolean(head) && names(head.w).some((n) => TEXT_ONLY.has(n)) && !seg.some((x) => /^--pre(?:=|$)/.test(x.w));
}
/** The program names a word can stand for: its last path part (either slash, or with bash's \ taken off); for a variable
 *  set before a command (GIT_SSH=plink), its value's too. */
function names(w) {
  const out = new Set();
  for (const s of ASSIGN.test(w) ? [w, w.slice(w.indexOf('=') + 1)] : [w]) {
    for (const p of [s.split(/[\\/]/).pop(), s.replace(/\\/g, '').split('/').pop()]) out.add(p.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, ''));
  }
  return [...out];
}
const prefixOf = (w, full, min) => w.length >= min && full.startsWith(w);
const flag = (w) => (/^-[A-Za-z]/.test(w) ? w.slice(1).split(':')[0].toLowerCase() : '');

/** rsync's words: a remote path (a colon before the first slash, as rsync reads it; rsync://), a remote shell (-e, --rsh)
 *  or a $variable. */
function rsyncUse(ws) {
  for (const x of ws) {
    if (/^--rsh(?:=|$)/.test(x.w) || /^-(?!-)[A-Za-z0-9]*e/.test(x.w)) return 'rsync with a remote shell';
    if (x.w.startsWith('-')) continue;
    const colon = x.w.indexOf(':'), slash = x.w.search(/[\\/]/);
    if (x.dyn || /^rsync:\/\//i.test(x.w) || (colon > 0 && (slash < 0 || colon < slash))) return 'rsync to a remote path';
  }
  return '';
}
/** git's words after `git` (`env`: a GIT_CONFIG*, GIT_SSH* or GIT_PROXY* variable is set on the line). '' when the command
 *  reaches no remote, or only one by its plain name or a local path, with no setting that rewrites it. */
// `named`: each plain name the command reaches by ({ name, dirs: the -C folders before it }), for decide() to read.
function gitUse(ws, env, named = []) {
  const NET = 'git to a remote that is not a plain name';
  const urlSetting = (w) => GIT_URL_KEY.test(w.split('=')[0]);
  let i = 0, global = false;
  const dirs = [];
  for (; i < ws.length && ws[i].w.startsWith('-'); i++) {
    const w = ws[i].w;
    if (/^(?:-c|--config-env)(?:=|$)/.test(w)) { global = true; if (urlSetting(w.includes('=') && w.startsWith('--') ? w.slice(w.indexOf('=') + 1) : (ws[i + 1] || { w: '' }).w)) return NET; }
    if (w === '-C') { const d = ws[i + 1] || { w: '', dyn: true }; if (d.dyn) return NET; dirs.push(d.w); }
    if (GIT_GLOBAL_VALUE.has(w)) i++;
  }
  const sub = (ws[i] || { w: '' }).w, rest = ws.slice(i + 1);
  const plain = rest.filter((x) => !x.w.startsWith('-') || x.w === '-');
  if (sub === 'config') {
    const key = plain.findIndex((x) => urlSetting(x.w));
    const read = rest.some((x) => /^(?:--get(?:-all|-regexp|-urlmatch)?|-l|--list|--unset(?:-all)?|--show-origin|--name-only)$/.test(x.w)) || (plain[0] && /^(?:get|list|unset)$/.test(plain[0].w));
    return key >= 0 && !read && plain.length > key + 1 ? NET : '';
  }
  if (sub === 'remote') return plain[0] && /^(?:add|set-url)$/.test(plain[0].w) ? NET : '';
  if (sub === 'submodule') return plain[0] && /^(?:add|update|sync)$/.test(plain[0].w) ? NET : '';
  if (sub === 'archive') return rest.some((x) => /^--(?:remote|exec)(?:=|$)/.test(x.w)) ? NET : '';
  if (/^(?:send-pack|fetch-pack|request-pull)$/.test(sub)) return NET;
  const opts = GIT_NET[sub];
  if (!opts) return '';
  if (global || env) return NET;
  const targets = [];
  let first = true;
  for (let j = 0; j < rest.length; j++) {
    const w = rest[j].w;
    if (GIT_RUNS.test(w) && !(sub === 'push' && w === '-u')) return NET;
    if (/^--repo(?:=|$)/.test(w)) targets.push(w.includes('=') ? { w: w.slice(7), dyn: rest[j].dyn } : rest[++j] || { w: '' });
    else if (w === '--') { if (rest[j + 1] && first) targets.push(rest[j + 1]); break; }
    else if (w.startsWith('-') && w !== '-') { if (!w.includes('=') && opts.has(w)) j++; }
    else if (first || rest.some((x) => x.w === '--multiple')) { targets.push(rest[j]); first = false; }
  }
  // A clone has no saved name to use: only a local path.
  const ok = (x) => !x.dyn && (localPath(x.w) || (sub !== 'clone' && PLAIN_NAME.test(x.w)));
  if (!targets.every(ok)) return NET;
  for (const x of targets) if (!localPath(x.w)) named.push({ name: x.w, dirs });
  return '';
}
/** A flag that names another computer: in a PowerShell cmdlet (Verb-Noun) any prefix PowerShell takes; elsewhere a long one. */
const remoteFlag = (f, cmdlet) => Boolean(f) && (f === 'cn' || [['computername', 4], ['hostname', 5], ['cimsession', 4], ['connectionuri', 5]]
  .some(([full, min]) => prefixOf(f, full, cmdlet ? 2 : min)));
/** The remote tool one command runs, or ''. `nested`: the command is quoted text (a message, or a script run by bash -c,
 *  node -e, ...): there only the command's own name counts, or, after a wrapper (sudo, env, if, ...), every word. */
function commandUse(seg, nested, env, named) {
  const h = seg.findIndex((x) => !ASSIGN.test(x.w));
  if (h < 0) return '';
  // A share of another computer is that computer (net use, New-PSDrive -Root, copy, grep, ...): any word, any command.
  if (seg.some((x) => NETWORK_PATH.test(x.w))) return 'a network path';
  if (searcher(seg)) return '';
  const head = names(seg[h].w);
  const cmdlet = /^[a-z]+-[a-z]+$/i.test(seg[h].w);
  const only = nested && !head.some((n) => WRAPPERS.has(n)) ? h : -1;
  for (let i = Math.max(only, 0); i < seg.length; i++) {
    const x = seg[i], n = names(x.w), f = flag(x.w);
    if (only >= 0 && i > only) { if (cmdlet && remoteFlag(f, true)) return `-${f}`; continue; }
    const tool = n.find((v) => SSH_FAMILY.has(v) || PS_REMOTE.has(v));
    if (tool) return tool;
    if (/^\/node:/i.test(x.w)) return 'wmic /node';
    if (SCHEME.test(x.w)) return 'an ssh address';
    if (remoteFlag(f, cmdlet)) return `-${f}`;
    // Copy-Item -ToSession / -FromSession; bash's cp -t and cp -fr are no session flags (PowerShell's cp needs -To / -Fro).
    const short = n.some((v) => v === 'copy-item' || v === 'cpi') ? [1, 2] : n.some((v) => v === 'cp' || v === 'copy') ? [2, 3] : null;
    if (short && seg.slice(i + 1).some((y) => { const g = flag(y.w); return g && (prefixOf(g, 'tosession', short[0]) || prefixOf(g, 'fromsession', short[1])); })) return 'Copy-Item to or from a remote session';
    const why = n.includes('rsync') ? rsyncUse(seg.slice(i + 1)) : n.includes('git') ? gitUse(seg.slice(i + 1), env, named) : '';
    if (why) return why;
  }
  return '';
}
/** The remote tool a shell line uses, whatever host it names, or '' (read by bash's and by PowerShell's rules). `named`
 *  collects the plain names its git commands reach a remote by (gitUse). */
function remoteUse(command, named = []) {
  const text = String(command || '');
  if (REMOTE_SCRIPTS.test(text)) return 'a script of scripts/remote/';
  const env = /\bGIT_(?:CONFIG|SSH|PROXY)/i.test(text);
  for (const ps of [false, true]) for (const c of lex(text, ps)) { const why = commandUse(c.seg, c.nested, env, named); if (why) return why; }
  return '';
}

// 2026-12-17 (owner, item 3 after 1.6.0: PR 114's "known, safe side", 114-1: "a git remote given by a plain name is not
// checked to be a saved remote; it reaches a network only through an `insteadOf` the owner saved himself"). In a refused
// bot session a plain name passes only when it is a saved remote of the repository git will read, and none of its
// addresses (git remote get-url, fetch and push, with insteadOf applied) names the saved second PC. A local read, only in
// that session. A folder that does not exist runs no git at all, so nothing is read there; any other answer git cannot
// give is doubt, and doubt refuses.
function gitLines(cwd, args, env) {
  const r = require('child_process').spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
  return { status: r.error ? null : r.status, lines: String(r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean) };
}
// Codex review round 1 of PR 2 (notes 4, 5): the repository git reads the name in must be certain. After a change of
// folder in the same command (cd, pushd, Set-Location…, also inside a quoted shell line) it is not: refused. A -C folder
// that starts with `~` is not certain either (the shell expands `~/x` but keeps a quoted "~/x" as it is): refused. A -C
// folder that is not there runs nothing (main's own test keeps `git -C ../x fetch origin` allowed).
const FOLDER_CHANGE = /(?:^|[;&|({\n"'`]|\bthen\b|\bdo\b)\s*(?:cd|chdir|pushd|popd|set-location|push-location|pop-location|sl)\b/i;
function savedRemoteUse(top, named, env, text = '') {
  if (named.length && FOLDER_CHANGE.test(text)) return `git to "${named[0].name}" after a change of folder in the same command: run git from the repository, or name the folder with -C`;
  const saved = [word(gitGet(top, 'sanad.remoteHost', env)), word(gitGet(top, 'sanad.remoteAddress', env))].filter(Boolean);
  for (const { name, dirs } of named) {
    if (dirs.some((c) => c.startsWith('~'))) return `git to "${name}" in a -C folder that starts with ~: name the folder in full`;
    const dir = dirs.reduce((d, c) => path.resolve(d, c), top);
    if (!fs.existsSync(dir)) continue;
    const urls = [];
    for (const extra of [[], ['--push']]) {
      const r = gitLines(dir, ['remote', 'get-url', ...extra, '--all', name], env);
      if (r.status !== 0) return `git to "${name}", which is no saved remote here`;
      urls.push(...r.lines);
    }
    if (urls.some((u) => saved.some((re) => re.test(u)))) return `git to "${name}", a saved remote whose address is the second PC`;
  }
  return '';
}

/**
 * The decision for one command: null (allow) or the reason to refuse. `ask(top, env)`: second-pc.mjs botAsk (tests hand
 * their own). Exported for the tests; the hook below runs it on its stdin.
 */
async function decide({ command, cwd, env = process.env, ask, mayBeBot } = {}) {
  // A normal session pays nothing (lib/bot-session.cjs mayBeBot: no bot run's key, no worker's id, handle and folder).
  let lib = null;
  try { lib = require(path.join(__dirname, 'lib', 'bot-session.cjs')); } catch (e) { if (!mayBeBot) return null; }
  if (!(mayBeBot || lib.mayBeBot)(env)) return null;
  // Round 4 (Codex re-check A): no file read and no process for a command that uses no remote tool, and an Orca worker that
  // is no bot's starts no process either: lib/bot-session.cjs botSession answers in this process (the launch variables and
  // Orca's two stores, read only); only a bot session goes on to botAsk.
  const text = String(command || '');
  const named = [];
  let use = remoteUse(text, named);
  if (!use && !named.length && !REMOTE_TOOL.test(text)) return null;
  const top = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
  if (lib && !mayBeBot && !lib.botSession(top, env).bot) return null;
  if (!use && named.length) use = savedRemoteUse(top, named, env, text);
  if (!use && !REMOTE_TOOL.test(text)) return null;
  let host = null;
  if (!use) {   // the rule before round 4 (a remote tool's name with the saved host's), kept beside the new one, as it was
    host = gitGet(top, 'sanad.remoteHost', env);
    const saved = [word(host), word(gitGet(top, 'sanad.remoteAddress', env))].filter(Boolean);
    if (!saved.some((re) => re.test(text))) return null;
    use = 'a remote tool naming the second PC';
  }
  let answer;
  try {
    const botAsk = ask || (await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'remote', 'second-pc.mjs')).href)).botAsk;
    answer = botAsk(top, env);
  } catch (e) { answer = { allowed: false, why: 'the setting could not be read' }; }
  if (!answer || answer.allowed) return null;
  if (host === null) host = gitGet(top, 'sanad.remoteHost', env);
  return `SECOND-PC: refused — this bot session may not use the second PC${host ? ` (${host})` : ''}: the owner's standing setting ("the bot may use the second PC", typed by him) does not allow it (${answer.why}), and words a bot, a prompt file or a tool passes on never count. Run the work on this PC; in this session no remote tool runs (${use}), whatever host it names.`;
}

module.exports = { decide, remoteUse, REMOTE_TOOL, REMOTE_SCRIPTS };

if (require.main === module) {
  (async () => {
    let input = {};
    try {
      let s = fs.readFileSync(0, 'utf8');
      if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
      input = JSON.parse(s || '{}');
    } catch (e) { return; }
    const tool = input.tool_name;
    if (tool !== 'Bash' && tool !== 'PowerShell') return;
    const command = input.tool_input && input.tool_input.command;
    let reason = null;
    try { reason = await decide({ command, cwd: input.cwd }); } catch (e) { reason = null; }
    if (!reason) return;
    // No process.exit after the write: a pipe write could be cut off (CI of PR 112, off Windows).
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  })();
}
