#!/usr/bin/env node
/*
 * precommit-guard.js — PreToolUse(Bash|PowerShell) hook.
 * Blocks a `git commit` / `git push` that carries hardcoded secrets,
 * AI attribution, or a credential file. Deterministic, no LLM.
 *
 * Fail contract (ON_UNKNOWN):
 *   - Not a git commit/push → allow instantly.
 *   - Commit whose repository cannot be resolved, or whose scan cannot finish
 *     → ASK: a commit is local and recoverable, and every push is scanned again.
 *   - Push whose repository/remote cannot be resolved or read, or whose scan
 *     hits the time/size bound → DENY: a push is the one irreversible act.
 *   - Confirmed secret, credential file or attribution → DENY.
 *   - Commit that gives a real value to a password, secret or key in a config file
 *     (lib/config-secrets.cjs, 1.6.5) → ASK: file, line and key, never the value.
 * The whole hook finishes within DEADLINE_MS, well below its settings timeout:
 * a timed-out hook does not block the tool call.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

// Registered in settings.json for both the Bash and PowerShell tools — both
// deliver the command line as tool_input.command, so one code path covers both.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// 2026-11-14: tests/guard-gaps.test.mjs runs a copy with only the next line raised to
// 5 min, so a slow test machine cannot turn a verdict into 'ask'; keep the line in this form.
const DEADLINE_MS = 10000;
const DEADLINE = Date.now() + DEADLINE_MS;
const MAX_SCAN_BYTES = 32 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Hook plumbing
// ---------------------------------------------------------------------------

function allow() { process.exit(0); }

function emit(decision, reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: decision,
      permissionDecisionReason: reason,
    },
  }));
  process.exit(0);
}
function deny(reason) { emit('deny', reason); }

function readStdin() {
  try {
    let s = fs.readFileSync(0, 'utf8');
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1); // strip a UTF-8 BOM if present
    return s;
  } catch (e) { return ''; }
}

// Git runs WITHOUT a shell (no quoting or metacharacter surprises), in the
// resolved repository, with an inherited GIT_* environment removed so nothing
// but the resolved directory decides which repository is read. Returns
// { ok, out } or { ok: false, why, partial, bounded }; never throws.
const GIT_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
GIT_ENV.GIT_OPTIONAL_LOCKS = '0';
GIT_ENV.GIT_TERMINAL_PROMPT = '0';
GIT_ENV.GCM_INTERACTIVE = 'never';
GIT_ENV.GIT_SSH_COMMAND = process.env.GIT_SSH_COMMAND || 'ssh -oBatchMode=yes';

function git(args, cwd, { input, maxBytes = 8 * 1024 * 1024, okStatus = [0] } = {}) {
  const remaining = DEADLINE - Date.now();
  if (remaining <= 0) return { ok: false, why: 'the ' + DEADLINE_MS / 1000 + ' s scan limit was reached', bounded: true, partial: '' };
  const r = spawnSync('git', args, {
    cwd, input, env: GIT_ENV, encoding: 'utf8', windowsHide: true,
    timeout: remaining, maxBuffer: maxBytes, stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (r.error) {
    const code = r.error.code;
    if (code === 'ENOBUFS') return { ok: false, why: 'the output passed the ' + Math.round(maxBytes / 1048576) + ' MiB scan limit', bounded: true, partial: r.stdout || '' };
    if (code === 'ETIMEDOUT') return { ok: false, why: 'the ' + DEADLINE_MS / 1000 + ' s scan limit was reached', bounded: true, partial: r.stdout || '' };
    return { ok: false, why: 'git could not run (' + code + ')', partial: '' };
  }
  if (!okStatus.includes(r.status)) {
    const first = String(r.stderr || '').trim().split(/\r?\n/)[0] || 'git exited with status ' + r.status;
    return { ok: false, why: first.slice(0, 200), notRepo: /not a git repository/i.test(String(r.stderr || '')), partial: '' };
  }
  return { ok: true, out: r.stdout || '', status: r.status };
}

// ---------------------------------------------------------------------------
// Parse the tool call and self-gate
// ---------------------------------------------------------------------------

let data = {};
try { data = JSON.parse((readStdin().replace(/^﻿/, '').trim()) || '{}'); } catch (e) { allow(); }
let cmd = (data.tool_input && data.tool_input.command) || '';
if (typeof cmd !== 'string') cmd = String(cmd);
const cwd = data.cwd || process.cwd();

let shell = null, lists = null;
try { shell = require(path.join(__dirname, 'lib', 'shell-command.cjs')); lists = require(path.join(__dirname, 'lib', 'secret-patterns.cjs')); } catch (e) { shell = null; }
if (!shell) {
  if (/\bgit(?:\.exe|\.cmd|\.bat)?["']?\s[^\n]*\b(?:commit|push)\b/i.test(cmd))
    deny('Blocked: precommit-guard could not load hooks/lib/shell-command.cjs or hooks/lib/secret-patterns.cjs, so this commit/push cannot be scanned for secrets. Restore the library, then retry.');
  allow();
}

// 2026-11-12: a saved alias (`git pub` = `push origin staging`) is expanded before
// judging; the lookup runs in the command's folder, inside the scan deadline.
function resolveAlias(word, dir) {
  const r = git(['config', '--get', 'alias.' + word], dir, { okStatus: [0, 1] });
  return r.ok ? r.out.trim() : '';
}
// 2026-12-08 (owner, last fix part 2, C8; test 11 problem 14): two commits waited 125 s and 175 s on a permission
// window. The builder wrote `R=<repo>; ... cd $R && git commit`, the folder `$R` could not be resolved, and this guard
// asked. A Bash variable set once, as its own statement at the top level, to a plain path (no quote, no space, no
// `$`), is put in place before the command is read, so the scan runs in the real folder. Anything else (set twice,
// set inside ( ) or { }, a value with a `$` or a quote, PowerShell) is left as it was: the guard still asks.
function plainVariables(text) {
  if (data.tool_name !== 'Bash') return text;
  const found = new Map(), twice = new Set();
  let depth = 0, quote = '', start = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = ''; else if (c === '\\' && quote === '"') i++; continue; }
    if (c === "'" || c === '"') { quote = c; start = false; continue; }
    if (c === '\\') { i++; start = false; continue; }
    if (c === '(' || c === '{') { depth++; start = true; continue; }
    if (c === ')' || c === '}') { depth--; start = false; continue; }
    if (c === ';' || c === '\n' || c === '&' || c === '|') { start = true; continue; }
    if (/\s/.test(c)) continue;
    if (start) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(text.slice(i));
      if (m) {
        const name = m[1];
        const value = /^[A-Za-z0-9_\/.:~+@%,-]*/.exec(text.slice(i + m[0].length))[0];
        const after = text[i + m[0].length + value.length];
        // Its own statement: a ; && || or the end follows. `NAME=v cmd` only sets it for that one command.
        const own = after === undefined || after === ';' || after === '\n' || after === '&' || after === '|';
        if (found.has(name) || twice.has(name)) { twice.add(name); found.delete(name); }
        else if (depth === 0 && own && value && !/^~/.test(value)) found.set(name, { value, from: i + m[0].length + value.length });
        else twice.add(name);
        i += m[0].length + value.length - 1;
        start = false;
        continue;
      }
    }
    start = false;
  }
  // Only a use after the assignment takes its value; a use before it is left as it was. Latest assignment first, so
  // the positions of the earlier ones do not move.
  let out = text;
  if (found.size > 50) return text;                     // each one is a pass over the whole text; the folder then stays unknown
  for (const [name, { value, from }] of [...found].sort((a, b) => b[1].from - a[1].from)) out = useValue(out, from, name, value);
  return out;
}
// Puts `value` in place of each use of $NAME / ${NAME} after `from` that bash would expand: never inside single quotes
// ('$R' is the folder named $R) and never after a backslash (\$R). Review (Codex, 2026-12-08): `R=docs; cd '$R'` read as docs.
function useValue(text, from, name, value) {
  const use = new RegExp('^\\$(?:\\{' + name + '\\}|' + name + '(?![A-Za-z0-9_]))');
  let out = text.slice(0, from), q = '';
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (q === "'") { out += c; if (c === "'") q = ''; continue; }
    if (c === '\\') { out += c + (text[i + 1] === undefined ? '' : text[i + 1]); i++; continue; }
    if (c === "'" && q !== '"') { q = "'"; out += c; continue; }
    if (c === '"') { q = q === '"' ? '' : '"'; out += c; continue; }
    const m = c === '$' ? use.exec(text.slice(i)) : null;
    if (m) { out += value; i += m[0].length - 1; continue; }
    out += c;
  }
  return out;
}
const PARSE = { cwd, tool: data.tool_name === 'Bash' ? 'Bash' : 'PowerShell', home: os.homedir(), tmp: os.tmpdir(), resolveAlias, until: shell.readBy(DEADLINE - Date.now()) };   // what is left, on the library's clock
// 2026-12-22 (review of 1.6.5): a command too long to read in time went through unseen, since the host stops a slow hook.
// The reading watches the clock now; past it a push is refused and a commit asks, by the words in the text.
function tooLong(e) {
  const hits = shell.tripwire(cmd), words = shell.guardedWords(cmd), why = ' (' + String(e && e.message || e).slice(0, 120) + ')';
  if (hits.has('push') || words.has('push')) deny('Blocked: this command may push, and it could not be read' + why + ', so nothing was scanned for secrets. Run `git push` as its own command from the repository directory.');
  // 2026-12-23: a git command in it may be an alias of a commit (`git ci`), so any one asks when it was not read to its end.
  if ((hits.has('commit') || words.has('commit') || (e && e.late && shell.namesGit(cmd))) && !sanadOff()) emit('ask', 'precommit-guard: this command may commit, and it could not be read' + why + ', so nothing was scanned for secrets. Run `git commit` as its own command, or confirm you know the staged changes hold no secrets.');
  allow();
}
function read(how) { try { return how(); } catch (e) { return tooLong(e); } }
const typed = plainVariables(cmd);
const records = read(() => shell.parseCommand(typed, { ...PARSE, guard: true }));
const publishes = (r) => r.git && (r.git.sub === 'commit' || r.git.sub === 'push');
const actions = records.filter(publishes);
// 2026-12-22 (review of 1.6.5): the hidden commands of 1.6.5 may add a refusal, never take one away. The command is also
// read without them, as before 1.6.5: a commit or a push that this reading places elsewhere is judged there too, and what
// it could not read keeps its answer (hiddenOnly below).
const plainRecords = read(() => shell.parseCommand(typed, PARSE));
const sameAction = (a, b) => a.git.sub === b.git.sub && a.git.cwd === b.git.cwd && a.git.certain === b.git.certain && a.remote === b.remote && a.git.args.join('\0') === b.git.args.join('\0');
const plainActions = plainRecords.filter(publishes);
const hiddenOnly = !plainActions.length;
const alsoPlain = plainActions.filter((b) => !actions.some((a) => sameAction(a, b)));
// The exact reading: without comments, and with what runs inside `$( … )`, backticks and a PowerShell ( … ). Only a commit
// or push the readings above do not hold is judged from it.
const exactRecords = read(() => shell.exactCommand(typed, PARSE, records));
// The parts that run before this one: those earlier in its own reading, and those inside it (`git commit -m "$(git add x)"`).
function ranBefore(list, action) {
  const at = list.indexOf(action);
  let end = at + 1;
  while (end < list.length && list[end].inner) end++;
  return [...list.slice(0, at), ...list.slice(at + 1, end)];
}
// A commit they do hold is read again when only this reading knows the `git add` before it: `x=$(git add f); git commit`.
const alsoExact = exactRecords.filter((r) => publishes(r) && ((!r.seen && !actions.some((a) => sameAction(a, r)))
  || (r.git.sub === 'commit' && ranBefore(exactRecords, r).some((b) => !b.seen && b.git && /^(?:add|stage)$/.test(b.git.sub)))));

// 2026-12-11 (owner, PR 1 item 2): "do not use Sanad" (this session or this project, lib/sanad-off.cjs) skips the commit
// scan; every push is still scanned. A switch that cannot be read is "on": the scan runs.
var _off;                                               // var: tooLong above may ask before this line runs
function sanadOff() {
  if (_off === undefined) {
    try { _off = !!require(path.join(__dirname, 'lib', 'sanad-off.cjs')).isOff({ session_id: data.session_id, cwd, env: process.env }).off; }
    catch (e) { _off = false; }
  }
  return _off;
}

const UNREAD_COMMIT = 'precommit-guard: this command may commit, but its shape cannot be scanned for secrets. Run `git commit` as its own command, or confirm you know the staged changes hold no secrets.';
// 2026-12-22 (review of 1.6.5): a part that cannot be read for certain (a program nobody can name, a command too deep) and
// holds the word push is refused; with the word commit it asks.
const unreadable = exactRecords.filter((r) => (r.unreadable || []).some((w) => w === 'push' || w === 'commit'));
const maySend = unreadable.find((r) => !r.remote && r.unreadable.includes('push'));
if (maySend) deny('Blocked: this command may push, but a part of it cannot be read for certain (' + maySend.text.replace(/\s+/g, ' ').slice(0, 60) + '), so nothing was scanned for secrets. Run `git push` as its own command from the repository directory.');
let unreadCommit = unreadable.length > 0;
if (hiddenOnly) {
  const hits = shell.tripwire(cmd);
  const unread = (hits.has('commit') || hits.has('push')) && shell.opaque(cmd);
  if (!unread && !unreadCommit && !actions.length && !alsoExact.length) allow();  // no git word, or only text (an echo, a PR body): nothing is committed or pushed
  if (unread && hits.has('push')) deny('Blocked: this command may push, but its shape (substitution or wrapper) cannot be scanned for secrets. Run `git push` as its own command from the repository directory.');
  unreadCommit = unreadCommit || unread;
}
if (!actions.length && !alsoPlain.length && !alsoExact.length) {
  if (sanadOff()) allow();
  // 2026-12-22 (owner, 1.6.5): "a false stop on read-only commands": `for c in $(git log …); do echo "commit …: $c"; done`.
  // Bash only; with the word push anywhere nothing changes. A reader that cannot load or fails leaves the ask.
  if (data.tool_name === 'Bash' && !/push/i.test(cmd)) {
    let reads = false;
    try { reads = require(path.join(__dirname, 'lib', 'read-only-command.cjs')).readOnlyCommand(cmd); } catch (e) { reads = false; }
    if (reads) allow();
  }
  emit('ask', UNREAD_COMMIT);
}

// ---------------------------------------------------------------------------
// What each action introduces
// ---------------------------------------------------------------------------

// `--raw` lines name every file (binary ones too): ":old new sha sha STATUS\tpath[\tpath2]".
function rawEntry(line) {
  const tab = line.indexOf('\t');
  if (tab < 0) return null;
  const status = line.slice(0, tab).trim().split(/\s+/).pop() || '';
  const paths = line.slice(tab + 1).split('\t').map((p) => p.replace(/^"(.*)"$/, '$1'));
  return { status, paths };
}

// Added lines, file entries and commit messages from `git diff`/`git log -p --raw --cc`
// output. A combined (merge) diff line counts as added only when it is new
// against EVERY parent ('+' in all N parent columns).
function parsePatch(text) {
  const added = [], entries = [], messages = [];
  let commits = 0;
  for (const chunk of String(text).split('\0C')) {
    if (!chunk) continue;
    let body = chunk;
    const end = chunk.indexOf('\0E');
    if (end >= 0) { commits++; messages.push(chunk.slice(chunk.indexOf('\n') + 1, end)); body = chunk.slice(end + 2); }
    let parents = 1, inHunk = false;
    for (const line of body.split('\n')) {
      if (line.startsWith(':')) { const e = rawEntry(line); if (e) entries.push(e); inHunk = false; continue; }
      if (line.startsWith('diff --')) { inHunk = false; continue; }
      const hunk = /^(@{2,}) /.exec(line);
      if (hunk) { parents = hunk[1].length - 1; inHunk = true; continue; }
      if (inHunk && line.length >= parents && line.slice(0, parents) === '+'.repeat(parents)) added.push(line.slice(parents));
    }
  }
  return { added: added.join('\n'), entries, messages: messages.join('\n'), commits };
}

// The new line numbers of each file in one plain `git diff` output: Map file -> Set (1.6.5, for the config secrets).
function addedLines(text) {
  const out = new Map();
  let file = '', at = 0, inHunk = false;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('diff --')) { inHunk = false; file = ''; continue; }
    const hunk = /^@@ -\S+ \+(\d+)/.exec(line);
    if (hunk) { at = Number(hunk[1]); inHunk = true; continue; }
    if (!inHunk) { const m = /^\+\+\+ "?b\/(.*?)"?\t?\r?$/.exec(line); if (m) file = m[1]; continue; }
    if (line.startsWith('+') && file) { if (!out.has(file)) out.set(file, new Set()); out.get(file).add(at++); }
  }
  return out;
}

const DIFF_ARGS = ['--no-ext-diff', '--no-textconv', '--no-color', '--unified=0', '--raw', '-M', '--src-prefix=a/', '--dst-prefix=b/'];

// `git commit` option letters that take a value (rest of the cluster or next word).
const COMMIT_VALUE_SHORT = new Set(['m', 'F', 'C', 'c', 't']);
const COMMIT_VALUE_LONG = /^--(?:message|file|reuse-message|reedit-message|author|date|fixup|squash|trailer|template|cleanup|pathspec-from-file)$/;
// `paths`: the files it names, without the redirects of the line (`2>$null`, `> /dev/null`). A redirect still sets
// `pathspec`, as it always did: more is scanned, never less. `open`: an option that takes files it does not name here.
function commitShape(args, typed) {
  let all = false, pathspec = false, open = false;
  const paths = [];
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '--') { pathspec = i + 1 < args.length; paths.push(...plainPaths(args.slice(i + 1).map(String), typed)); break; }
    if (/^--(?:all)$/.test(a)) { all = true; continue; }
    if (/^--(?:include|only|pathspec-from-file)(?:=|$)/.test(a)) { pathspec = open = true; if (a === '--pathspec-from-file') i++; continue; }
    if (a.startsWith('--')) { if (COMMIT_VALUE_LONG.test(a)) i++; continue; }
    if (/^-[A-Za-z]/.test(a)) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if (c === 'a') all = true;
        if (c === 'i' || c === 'o') pathspec = open = true;
        if (COMMIT_VALUE_SHORT.has(c)) { if (j === a.length - 1) i++; break; }
      }
      continue;
    }
    pathspec = true;                     // a bare word after the options is a pathspec
    const redirect = QUOTED_ARROW.test(typed) ? 0 : shell.redirectWords(a);
    if (redirect) i += redirect - 1; else paths.push(a);
  }
  return { all, pathspec, paths, open };
}
// A quoted word that starts like a redirect (a file named `>x`) is no redirect; with one in the command every word is a path.
const QUOTED_ARROW = /(?:^|[\s"'])["'](?:\d*|&|\*)[<>]/;
function plainPaths(words, typed) { return QUOTED_ARROW.test(typed) ? words : shell.withoutRedirects(words); }

// 2026-12-22 (owner, 1.6.5): "In config files (appsettings*.json, other .json settings, .yml, .yaml, .env, .config), an
// added line that gives a real value to a password, secret, signing key or account key asks the owner before the commit."
// What such a line is lives in lib/config-secrets.cjs. The file is read whole, as it will be committed (a `"Key"` is a
// signing key only under its parent), and only its added lines count. Commits only: the push scan is unchanged.
// staged/work: the two diffs; untracked: new files; takes(file): whether this commit takes the file from the work tree.
// Returns { hits: ['file, line n: key'] } or { why } when a file could not be read.
function configSecrets(g, top, staged, work, untracked, takes) {
  const { configKind, secretsIn } = require(path.join(__dirname, 'lib', 'config-secrets.cjs'));
  const hits = new Set();
  // A file that would take too long is not read: the hook must answer inside its own time (the ask says why).
  const look = (file, text, added) => { if (text.length > 8 * 1024 * 1024 || Date.now() > DEADLINE) throw new Error('too large to read'); for (const s of secretsIn(file, text, added, DEADLINE)) hits.add('`' + file.replace(/[`\r\n]/g, ' ') + '`, line ' + s.line + ': `' + s.key + '`'); };
  const fromIndex = [...addedLines(staged)].filter(([f]) => configKind(f));
  if (fromIndex.length) {
    const r = snapshotGit(g, GIT_ENV, ['cat-file', '--batch'], fromIndex.map(([f]) => ':' + f).join('\n') + '\n');
    if (!r || r.status !== 0) return { why: 'git could not give the staged config files' };
    let at = 0;
    for (const [file, added] of fromIndex) {
      const nl = r.stdout.indexOf(10, at);
      const m = nl < 0 ? null : /^[0-9a-f]{40,64} blob (\d+)$/.exec(r.stdout.toString('latin1', at, nl));
      if (!m) return { why: 'the staged config file ' + file + ' could not be read' };
      look(file, r.stdout.toString('utf8', nl + 1, nl + 1 + Number(m[1])), added);
      at = nl + 1 + Number(m[1]) + 1;
    }
  }
  const fromDisk = [...[...addedLines(work)], ...untracked.map((f) => [f, null])].filter(([f]) => configKind(f) && takes(f));
  for (const [file, added] of fromDisk) {
    try { look(file, fs.readFileSync(path.join(top, file), 'utf8'), added); } catch (e) { return { why: 'the config file ' + file + ' could not be read' }; }
  }
  return { hits: [...hits] };
}
// Whether a file of the work tree goes into this commit: named by the commit (-a, a pathspec) or by a `git add` before
// it in the same command. A name that cannot be read (a pattern, a variable, git's own `:/`, `:(top)` and `:!docs`, a
// word with a redirect glued to it) counts as naming every file.
function takenBy(g, top, shape, adds) {
  const words = [...shape.paths.map((p) => [p, g.cwd])];
  let every = shape.open && !shape.paths.length;
  for (const { git: a, text } of adds) {
    const named = plainPaths(a.args.map(String), text).filter((x) => !x.startsWith('-'));
    if (!named.length || a.args.some((x) => /^--pathspec-from-file/.test(x))) every = true;
    words.push(...named.map((p) => [p, a.cwd]));
  }
  if (words.some(([p]) => /^:|[<>]/.test(p))) every = true;
  const opts = { tool: data.tool_name === 'Bash' ? 'Bash' : 'PowerShell', home: os.homedir(), tmp: os.tmpdir() };
  // git gives the repository's real folder (a long name for a short one, a link followed): the names are compared as such.
  const real = (p) => { for (let up = p, tail = ''; ;) { try { return path.join(fs.realpathSync.native(up), tail); } catch (e) { const d = path.dirname(up); if (d === up) return p; tail = path.join(path.basename(up), tail); up = d; } } };
  const places = words.map(([p, cwd]) => { const full = shell.shellPath(p, cwd, opts); return full && real(full).toLowerCase(); });
  if (places.some((p) => !p)) every = true;
  return (file) => {
    if (every) return true;
    const full = real(path.join(top, file)).toLowerCase();
    return places.some((p) => full === p || full.startsWith(p.endsWith(path.sep) ? p : p + path.sep));
  };
}

// Outside a repository `git diff` silently switches to --no-index mode, so ask
// git directly whether the resolved directory is a repository at all.
function repository(g) { return git(['rev-parse', '--show-toplevel'], g.cwd); }

// Whether an earlier `git add` stages into the repository of this commit: the same folder, another folder of it
// (`git -C src add ../key.txt`), or a folder nobody knows.
function addsTo(g, top, added) {
  if (!added.cwd || path.resolve(added.cwd).toLowerCase() === path.resolve(g.cwd).toLowerCase()) return true;
  const other = repository(added);
  return other.ok && other.out.trim().toLowerCase() === top.out.trim().toLowerCase();
}

// before: the parts of the command that run before this commit.
function commitContent(action, before) {
  const g = action.git;
  const top = repository(g);
  if (!top.ok) return top;
  const staged = git(['-c', 'core.quotePath=false', 'diff', '--cached', ...DIFF_ARGS], g.cwd);
  if (!staged.ok) return staged;
  let text = staged.out, workOut = '';
  const untracked = [];
  // Changes staged by the commit itself (-a, pathspec, -i/-o) or by a `git add`
  // earlier in the same command are not in the index yet: read the working tree.
  const shape = commitShape(g.args, action.text);
  const adds = before.filter((r) => r.git && !r.remote && /^(?:add|stage)$/.test(r.git.sub) && addsTo(g, top, r.git));
  const addedBefore = adds.length > 0;
  if (shape.all || shape.pathspec || addedBefore) {
    const work = git(['-c', 'core.quotePath=false', 'diff', ...DIFF_ARGS], g.cwd);
    if (!work.ok) return work;
    workOut = work.out;
    text += '\n' + work.out;
    if (shape.pathspec || addedBefore) {
      const status = git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], g.cwd);
      if (!status.ok) return status;
      for (const entry of status.out.split('\0')) if (entry.startsWith('?? ')) untracked.push(entry.slice(3));
    }
  }
  const parsed = parsePatch(text);
  for (const p of untracked) parsed.entries.push({ status: 'A', paths: [p] });
  // A new file is in no diff yet, so its contents would otherwise go unscanned:
  // read each untracked text file as added lines. Porcelain paths are relative
  // to the top level; a binary file is still checked by name above.
  let budget = MAX_SCAN_BYTES;
  const fresh = [];
  for (const p of untracked) {
    let body;
    try {
      const file = path.join(top.out.trim(), p);
      if (!fs.statSync(file).isFile()) continue;
      body = fs.readFileSync(file);
    } catch (e) { return { ok: false, why: 'a new file could not be read (' + p + ')' }; }
    budget -= body.length;
    if (budget < 0) return { ok: false, why: 'new files passed the ' + Math.round(MAX_SCAN_BYTES / 1048576) + ' MiB scan limit', bounded: true };
    if (!body.includes(0)) fresh.push(body.toString('utf8'));
  }
  if (fresh.length) parsed.added += '\n' + fresh.join('\n');
  const folder = top.out.trim(), named = takenBy(g, folder, shape, adds), isNew = new Set(untracked);
  // Asked only after check() found nothing to refuse, so what is refused today is still refused first.
  const config = () => {
    try { return configSecrets(g, folder, staged.out, workOut, untracked, (f) => (shape.all && !isNew.has(f)) || ((shape.pathspec || addedBefore) && named(f))); }
    catch (e) { return { why: 'the config files could not be read' }; }
  };
  return { ok: true, ...parsed, config };
}

// The destination's own refs are the only boundary a local command cannot forge
// (remote-tracking refs can be rewritten by an allowed `git fetch .`).
function pushPlan(g) {
  let remote = null, repo = null, all = false, mirror = false, tags = false, deleteMode = false;
  const refspecs = [];
  for (let i = 0; i < g.args.length; i++) {
    const t = String(g.args[i]);
    if (/^(?:-o|--push-option|--receive-pack|--exec)$/.test(t)) { i++; continue; }
    // As git: --repo is the destination only when no positional one is given.
    if (t === '--repo') { repo = g.args[++i] || repo; continue; }
    if (t.startsWith('--repo=')) { repo = t.slice(7); continue; }
    if (/^--(?:all|branches)$/.test(t)) { all = true; continue; }
    if (t === '--mirror') { mirror = true; continue; }
    if (/^--(?:tags|follow-tags)$/.test(t)) { tags = true; continue; }
    if (/^(?:--delete|-d)$/.test(t)) { deleteMode = true; continue; }
    if (/^(\d*>>?|&>>?|\d*<)$/.test(t)) { i++; continue; }            // shell redirection, not a refspec
    if (/^(\d*>>?|&>>?|\d*<)\S/.test(t) || /^\d*>&\d+$/.test(t) || t.startsWith('-')) continue;
    if (remote === null) remote = t; else refspecs.push(t);
  }
  const tips = [];
  if (mirror) tips.push('--all');
  if (all) tips.push('--branches');
  if (tags) tips.push('--tags');
  for (const spec of refspecs) {
    const r = spec.replace(/^\+/, '');
    if (deleteMode || r.startsWith(':')) continue;                     // deletions publish no content
    const src = r.includes(':') ? r.slice(0, r.indexOf(':')) : r;
    if (src) tips.push(src);
  }
  if (!refspecs.length && !all && !mirror && !tags && !deleteMode) tips.push('HEAD');
  // `:` alone pushes the matching branches: the snapshot check reads every branch (the secret scan keeps main's tips).
  return { remote: remote === null ? repo : remote, tips, matching: !deleteMode && refspecs.some((s) => /^\+?:$/.test(s)) };
}

// 2026-12-17 (owner, item 3 after 1.6.0: PR 113's "known, safe side", 113-2): the push command's own `-c` settings that
// choose where it goes (the default remote, a branch's push remote, a remote's addresses and their rewrites) are given to
// every git call that reads the destination, as the push itself gets them. No other `-c` value is passed on: the guard
// never runs a command (an ssh command, a proxy) that only the push would run.
const DEST_KEY = /^(?:remote\.pushdefault|branch\..+\.(?:pushremote|remote)|remote\..+\.(?:url|pushurl)|url\..+\.(?:insteadof|pushinsteadof))$/i;
const destArgs = (g) => (g.configArgs || []).filter((kv) => DEST_KEY.test(kv.includes('=') ? kv.slice(0, kv.indexOf('=')) : kv)).flatMap((kv) => ['-c', kv]);

function destination(g, explicit) {
  if (explicit) return { ok: true, dest: explicit };
  const branch = git(['symbolic-ref', '-q', '--short', 'HEAD'], g.cwd, { okStatus: [0, 1] });
  if (!branch.ok) return branch;
  const name = branch.out.trim();
  const config = git([...destArgs(g), 'config', '--get-regexp', '^(remote\\.pushdefault|branch\\..*\\.(pushremote|remote))$'], g.cwd, { okStatus: [0, 1] });
  if (!config.ok) return config;
  // Codex review round 1 of PR 2 (note 3): git keeps the case of a branch name in its key (`branch.Fix.pushremote`), and
  // `Fix` and `fix` are two branches: only the section and the setting name are lowercased.
  const values = {};
  const caseOf = (k) => { const a = k.indexOf('.'), b = k.lastIndexOf('.'); return a < b ? k.slice(0, a).toLowerCase() + k.slice(a, b) + k.slice(b).toLowerCase() : k.toLowerCase(); };
  for (const line of config.out.split(/\r?\n/)) {
    const sp = line.indexOf(' ');
    if (sp > 0) values[caseOf(line.slice(0, sp))] = line.slice(sp + 1).trim();
  }
  const key = (k) => values['branch.' + name + '.' + k];
  return { ok: true, dest: (name && key('pushremote')) || values['remote.pushdefault'] || (name && key('remote')) || 'origin' };
}

// The commits and tags the destination already has (git ls-remote) that this repository holds, read once per push and
// shared by the snapshot check and the scan. Only the folder itself can be "no repository": a destination's or
// cat-file's error text that says so is a failure.
const listedRefs = new Map();
function destinationRefs(g, plan) {
  if (listedRefs.has(g)) return listedRefs.get(g);
  const top = repository(g);
  const where = top.ok ? destination(g, plan.remote) : top;
  // 2026-12-17 (113-1): the push goes to the remote's push addresses (`remote get-url --push --all`: its pushurl values,
  // else its url, with pushInsteadOf applied), so what each of them already has is read too; a commit counts as already
  // there only when the destination as main reads it (its fetch address) and every push address have it: never looser
  // than main. A destination that is no saved remote (an address) is read as given.
  // Codex review round 1 of PR 2 (notes 1, 2, 11): a remote that the command's own `-c` values define is no saved remote,
  // so its push address is not known: refused, as main refused it. A push address equal to the address the destination is
  // read at is not read twice. A push address that git would rewrite again when read (a chain of insteadOf rules) is not
  // what the push reaches: refused.
  const own = destArgs(g);
  let urls = where.ok ? git([...own, 'remote', 'get-url', '--push', '--all', where.dest], g.cwd, { okStatus: [0, 2] }) : where;
  const named = (dest) => own.some((kv) => kv !== '-c' && kv.toLowerCase().startsWith('remote.' + dest.toLowerCase() + '.'));
  if (urls.ok && urls.status === 2 && named(where.dest)) urls = { ok: false, why: 'its address is set only inside the push command' };
  const fetchAt = urls.ok && urls.status === 0 ? git([...own, 'ls-remote', '--get-url', where.dest], g.cwd) : { ok: true, out: '' };
  if (!fetchAt.ok) urls = fetchAt;
  // Each address exactly as git prints it (round 2 of PR 2: a space is part of an address, so nothing is trimmed).
  const line1 = (out) => String(out || '').replace(/\r?\n$/, '');
  const targets = urls.ok && urls.status === 0 ? [...new Set(urls.out.split(/\r?\n/).filter((l) => l !== ''))].filter((t) => t !== line1(fetchAt.out)) : [];
  for (const t of urls.ok ? targets : []) {
    const read = git([...own, 'ls-remote', '--get-url', t], g.cwd);
    if (!read.ok || line1(read.out) !== t) { urls = { ok: false, why: read.ok ? 'its push address ' + t + ' would be read as ' + line1(read.out) : read.why }; break; }
  }
  const reads = urls.ok ? [where.dest, ...targets].map((t) => git([...own, 'ls-remote', '--heads', '--tags', t], g.cwd, { maxBytes: 16 * 1024 * 1024 })) : [urls];
  const listed = reads.find((r) => !r.ok) || { ok: true };
  const shaSets = listed.ok ? reads.map((r) => new Set(r.out.split(/\r?\n/).map((l) => l.split('\t')[0]).filter((s) => /^[0-9a-f]{40,64}$/.test(s)))) : [];
  const remoteShas = shaSets.length ? [...shaSets[0]].filter((s) => shaSets.every((set) => set.has(s))) : [];
  const known = listed.ok && remoteShas.length ? git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], g.cwd, { input: remoteShas.join('\n') + '\n', maxBytes: 16 * 1024 * 1024 }) : { ok: true, out: '' };
  listedRefs.set(g, !where.ok ? where : !listed.ok ? { ...listed, notRepo: false, why: 'could not read what `' + where.dest + '` already has (' + listed.why + ')' }
    : !known.ok ? { ...known, notRepo: false }
    : { ok: true, dest: where.dest, boundaries: known.out.split(/\r?\n/).filter((l) => /^[0-9a-f]{40,64} (?:commit|tag)$/.test(l)).map((l) => l.split(' ')[0]) });
  return listedRefs.get(g);
}

function pushContent(action) {
  const g = action.git;
  const plan = pushPlan(g);
  if (!plan.tips.length) return { ok: true, added: '', entries: [], messages: '', commits: 0 };
  const where = destinationRefs(g, plan);
  if (!where.ok) return where;
  const boundaries = where.boundaries;
  // 2026-12-11: git before 2.42 (Debian 12, Ubuntu 22.04, Apple's git on macOS) refuses any option on stdin, so
  // `--all`/`--branches`/`--tags` go on the command line and each boundary is `^<sha>` (the same as `--not <sha>`).
  const pseudo = plan.tips.filter((t) => t.startsWith('--'));
  const revs = [...plan.tips.filter((t) => !t.startsWith('--')), ...boundaries.map((s) => '^' + s)].join('\n') + '\n';
  const log = git(['-c', 'core.quotePath=false', 'log', ...pseudo, '--stdin', '-p', '--cc', ...DIFF_ARGS, '--format=%x00C%H%n%B%x00E'],
    g.cwd, { input: revs, maxBytes: MAX_SCAN_BYTES });
  if (!log.ok) {
    const done = (String(log.partial || '').match(/\0E/g) || []).length;
    return { ...log, why: log.why + (log.bounded ? '; scanned ' + done + ' commit(s) before stopping' : ''), dest: where.dest };
  }
  return { ok: true, ...parsePatch(log.out), dest: where.dest };
}

// ---------------------------------------------------------------------------
// Checks (patterns unchanged)
// ---------------------------------------------------------------------------

// Deny texts below deliberately avoid spelling out the matchable markers,
// so committing this hook file itself is never self-blocked.
const attribution = /Co-Authored-By:\s*Claude|Generated with \[?Claude Code|noreply@anthropic\.com/i;

// 2026-12-22: the lists live in lib/secret-patterns.cjs, read by the check of what goes to the second PC too.
const patterns = lists.SECRETS;

// Credential files (lib/secret-patterns.cjs isCredentialFile). A rename or copy carries the
// content forward, so the old name counts too; a deletion does not.
function credentialFile(entries) {
  for (const e of entries) {
    if (/^D+$/.test(e.status)) continue;
    const names = /^[RC]/.test(e.status) ? e.paths : [e.paths[e.paths.length - 1]];
    const hit = names.find((f) => f && lists.isCredentialFile(f));
    if (hit) return hit;
  }
  return '';
}

// 2026-12-11 (owner, PR 1 item 7): AI attribution is a setting. `git config sanad.attribution allow` (in the
// repository, or --global) lets it through; any other value, or none, refuses it as before. Read in the command's own
// folder; a read that fails keeps the refusal. Only the attribution checks change: every secret scan stays.
function attributionAllowed(dir) {
  const r = git(['config', '--get', 'sanad.attribution'], dir, { okStatus: [0, 1] });
  return r.ok && r.out.trim().toLowerCase() === 'allow';
}

// 2026-12-15 (owner, 1.5.0 item 24): "The snapshot sent to the second PC uses a throwaway identity. Add a test that this
// identity can never appear in a commit of the owner's branch." scripts/remote/remote-sync.sh makes the snapshot commit
// with this identity (scripts/remote/second-pc.mjs SNAPSHOT_IDENTITY holds the same literal; a test checks the three
// agree). A commit that would be authored or committed by it, and a push that would publish a commit that carries it, are
// refused here. Only this identity is refused: every other commit and push is judged exactly as before. The commit check
// follows the off switch as the other commit checks do; the push check always runs, as every push scan does.
const SNAPSHOT_IDENTITY = { name: 'sanad-snapshot', email: 'sanad-snapshot@invalid' };
// 2026-12-16 (Codex review PR 113, family 19, rounds 1-4): nothing here reads the command. Git is asked in the command's
// folder in each view of snapshotViews(), and only git's raw answer is searched for the identity's name as plain text
// (the email starts with it). Commit: `git var GIT_AUTHOR_IDENT` / `GIT_COMMITTER_IDENT`; an answer that cannot be read
// refuses nothing. Push (the certain net): `git rev-list --stdin` lists the commits of HEAD and of what the push names
// that the destination's own refs (destinationRefs, never a local remote-tracking ref) do not hold, and `git cat-file --batch`
// gives their own objects, whose headers are searched byte for byte: no mailmap, output encoding, replacement or graft
// applies. A git that fails or an answer that does not frame exactly is refused; no repository at all is left to git.
// View 1 is the hook's whole environment, as the push sees it, without what only changes how git walks or shows history
// (redirected output, replacement objects, grafts). View 2, when any GIT_* variable is inherited, drops every one of
// them: a command can drop an inherited variable (`env -u GIT_DIR`), so the folder's own repository is read too. An
// inherited GIT_DIR or GIT_COMMON_DIR can still name a third repository (`env -u GIT_COMMON_DIR`): such a push is refused.
const SNAPSHOT_SAFE = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: path.join(os.tmpdir(), 'sanad-no-grafts-' + process.pid, 'none') };
const snapshotViews = () => [
  { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(?:REDIRECT_|REPLACE_REF_BASE$|GRAFT_FILE$)/i.test(k))), ...SNAPSHOT_SAFE },
  ...(Object.keys(process.env).some((k) => /^GIT_/i.test(k)) ? [{ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))), ...SNAPSHOT_SAFE }] : []),
];
function snapshotGit(g, env, args, input = '') {
  const left = DEADLINE - Date.now();
  if (left <= 0 || !g.cwd) return null;
  const r = spawnSync('git', args, { cwd: g.cwd, env, input, windowsHide: true, timeout: left, maxBuffer: MAX_SCAN_BYTES, stdio: ['pipe', 'pipe', 'pipe'] });
  return r.error ? null : r;
}
function snapshotCommitIdent(g) {
  for (const env of snapshotViews()) for (const name of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    const r = snapshotGit(g, env, ['var', name]);
    if (r && r.status === 0 && r.stdout.toString('latin1').toLowerCase().includes(SNAPSHOT_IDENTITY.name)) return 'git var ' + name;
  }
  return '';
}
// 'found' if a listed commit's header names the identity, '' if none does, null if the answer does not frame exactly.
function snapshotHeaders(out, shas) {
  let at = 0;
  for (const sha of shas) {
    const nl = out.indexOf(10, at);
    const m = nl < 0 ? null : /^([0-9a-f]{40,64}) commit (\d+)$/.exec(out.toString('latin1', at, nl));
    const end = m ? nl + 1 + Number(m[1] === sha ? m[2] : NaN) : NaN;
    if (!(end < out.length) || out[end] !== 10) return null;
    const body = out.subarray(nl + 1, end), blank = body.indexOf('\n\n');
    if (body.toString('latin1', 0, blank < 0 ? body.length : blank).toLowerCase().includes(SNAPSHOT_IDENTITY.name)) return 'found';
    at = end + 1;
  }
  return at === out.length ? '' : null;
}
// 'found', '' (none, only deletions, or no repository), or why git could not be asked.
function snapshotPushIdent(g) {
  const plan = pushPlan(g);
  if (plan.matching) plan.tips.push('--branches');
  if (!plan.tips.length) return '';
  const seen = snapshotOutgoing(g, plan);
  if (seen === 'found' || !Object.keys(process.env).some((k) => /^GIT_(?:DIR|COMMON_DIR)$/i.test(k))) return seen;
  return 'GIT_DIR or GIT_COMMON_DIR is set for this session, so the repository this push reads is not certain; unset it and push again';
}
function snapshotOutgoing(g, plan) {
  const refs = destinationRefs(g, plan);
  // An unread destination: the secret scan refuses it with main's own message, except for `:` alone, which it does not scan.
  if (!refs.ok) return refs.notRepo || !plan.matching ? '' : refs.why;
  const why = (r) => r.stderr.toString('utf8').trim().split(/\r?\n/)[0].slice(0, 200) || 'git exited with status ' + r.status;
  // The boundaries were read without any GIT_* variable: only a view that keeps inherited ones looks them up again.
  const inherited = Object.keys(process.env).some((k) => /^GIT_/i.test(k));
  for (const [view, env] of snapshotViews().entries()) {
    let boundaries = refs.boundaries;
    if (inherited && view === 0 && boundaries.length) {
      const known = snapshotGit(g, env, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], boundaries.join('\n') + '\n');
      if (!known) return 'git could not run, or its answer passed the time or size limit';
      if (known.status !== 0) { if (/not a git repository/i.test(known.stderr.toString('utf8'))) continue; return why(known); }
      boundaries = known.stdout.toString('latin1').split('\n').filter((l) => /^[0-9a-f]{40,64} (?:commit|tag)$/.test(l)).map((l) => l.split(' ')[0]);
    }
    const named = ['HEAD', ...plan.tips.filter((t) => !t.startsWith('--')), ...boundaries.map((s) => '^' + s)].join('\n') + '\n';
    const list = snapshotGit(g, env, ['rev-list', ...plan.tips.filter((t) => t.startsWith('--')), '--stdin'], named);
    if (!list) return 'git could not run, or its answer passed the time or size limit';
    if (list.status !== 0) { if (/not a git repository/i.test(list.stderr.toString('utf8'))) continue; return why(list); }
    const shas = list.stdout.toString('latin1').split('\n').filter(Boolean);
    if (shas.some((s) => !/^[0-9a-f]{40,64}$/.test(s))) return 'git rev-list gave an answer that could not be read';
    if (!shas.length) continue;
    const objects = snapshotGit(g, env, ['cat-file', '--batch'], shas.join('\n') + '\n');
    if (!objects) return 'git could not run, or its answer passed the time or size limit';
    if (objects.status !== 0) return why(objects);
    const seen = snapshotHeaders(objects.stdout, shas);
    if (seen === null) return 'git cat-file gave an answer that could not be read';
    if (seen) return seen;
  }
  return '';
}
function snapshotDeny(where) {
  deny('Blocked: ' + where + ' carries the throwaway identity of the second-PC snapshot (' + SNAPSHOT_IDENTITY.name + ' <' + SNAPSHOT_IDENTITY.email +
    '>). That identity is only for the copy remote-sync.sh sends to the second PC and must never land on your branch. Commit with your own git identity' +
    ' (git config user.name / user.email), and rewrite any commit that carries it before pushing.');
}

function check(verb, content, allowAttribution = false) {
  const scope = verb === 'commit' ? 'the staged changes' : 'the commits this push would publish';
  if (!allowAttribution && (attribution.test(cmd) || attribution.test(content.added))) {
    deny('Blocked: AI attribution detected (a Claude co-author trailer or a Claude Code generation footer). Remove it before ' + (verb === 'commit' ? 'committing' : 'pushing') + '.');
  }
  if (!allowAttribution && content.messages && attribution.test(content.messages)) {
    deny('Blocked: AI attribution found in a commit message this push would publish. Amend/rebase the offending commit to remove it before pushing.');
  }
  const envFile = credentialFile(content.entries);
  if (envFile) {
    deny('Blocked: a credential file is in ' + scope + ' (' + envFile + '). Add it to .gitignore and keep secrets out of git; if it holds real values, rotate them.' +
      (verb === 'push' ? ' Removing it in a later commit does not remove it from the history this push would publish.' : ''));
  }
  for (let i = 0; i < patterns.length; i++) {
    if (patterns[i][0].test(content.added)) {
      deny('Blocked: ' + patterns[i][1] + ' appears in ' + scope + '. Move it to user-secrets / a secret store and remove the literal value.' +
        (verb === 'push' ? ' It is in the outgoing history even if a later commit replaced it — rewrite that commit and rotate the value.' : ''));
    }
    // Also the command itself — catches a secret pasted into a -m commit message.
    if (patterns[i][0].test(cmd)) {
      deny('Blocked: ' + patterns[i][1] + ' appears in the git command itself (e.g. the commit message). Remove it — commit messages are permanent history.');
    }
    // And the messages of commits a push would publish — covers -F message
    // files and commits made outside this hook.
    if (content.messages && patterns[i][0].test(content.messages)) {
      deny('Blocked: ' + patterns[i][1] + ' appears in a commit message this push would publish. Rewrite the message (amend/rebase) and rotate the value — it is already in local history.');
    }
  }
}

// ---------------------------------------------------------------------------
// Each commit/push in the command, in order; the first deny wins.
// ---------------------------------------------------------------------------

let pendingAsk = '';
for (const action of [...actions, ...alsoPlain, ...alsoExact]) {
  const plain = alsoPlain.includes(action), list = plain ? plainRecords : alsoExact.includes(action) ? exactRecords : records;
  const g = action.git;
  const verb = g.sub;
  // 2026-11-12: a commit/push inside `ssh host "…"` runs on another machine; nothing
  // there can be scanned from here. Ask instead of letting it through unseen.
  // Item 2: while Sanad is off, a commit is not scanned; a push always is.
  if (verb === 'commit' && sanadOff()) continue;
  // 2026-12-15 (owner, 1.5.0 item 24): a commit made here as the second-PC snapshot's throwaway identity is refused.
  if (verb === 'commit' && !action.remote) {
    const where = snapshotCommitIdent(g);
    if (where) snapshotDeny('this commit (identity from ' + where + ')');
  }
  if (action.remote) {
    check(verb, { added: '', entries: [], messages: '' });   // the command text itself is still scanned
    pendingAsk = pendingAsk || (verb === 'push'
      ? 'precommit-guard: this runs a push on another machine; the local checks cannot cover it. Confirm only if you know the outgoing commits hold no secrets.'
      : 'precommit-guard: this commit runs on another machine and cannot be scanned for secrets from here. Confirm only if you know the changes hold none.');
    continue;
  }
  if (!g.certain) {
    if (verb === 'push') deny('Blocked: this push cannot be scanned for secrets (' + g.why + '). Run plain `git push` from the repository directory, as its own command.');
    // 2026-12-22 (review of 1.6.5): a key staged where the command last stood was asked about, not refused, as nothing was
    // scanned. Each folder it may stand in is scanned first; what is found is refused, and otherwise it still asks.
    for (const dir of [...(g.near || [])].reverse()) {
      const content = commitContent({ ...action, git: { ...g, cwd: dir } }, ranBefore(list, action));
      if (content.ok) check(verb, content, attributionAllowed(dir));
    }
    pendingAsk = pendingAsk || 'precommit-guard: this commit cannot be scanned for secrets (' + g.why + '). Run plain `git commit` from the repository directory, or confirm you know the changes hold no secrets.';
    continue;
  }
  // 2026-12-15 (owner, 1.5.0 item 24): a push that would publish a commit authored or committed as the snapshot identity.
  if (verb === 'push') {
    const seen = snapshotPushIdent(g);
    if (seen === 'found') snapshotDeny('a commit this push would publish');
    if (seen) deny('Blocked: the outgoing commits could not be checked for the second-PC snapshot identity (' + seen + '). Nothing was verified.');
  }
  const content = verb === 'commit' ? commitContent(action, ranBefore(list, action)) : pushContent(action);
  if (!content.ok) {
    if (content.notRepo) continue;       // not a repository: git itself refuses the commit/push
    if (verb === 'push') {
      deny('Blocked: the outgoing commits could not be fully scanned for secrets — ' + content.why + '. Nothing was verified. ' +
        'Check the remote (git fetch' + (content.dest ? ' ' + content.dest : '') + '), push a smaller range, or review the outgoing history yourself ' +
        '(git log -p --cc --no-textconv <remote>/<branch>..HEAD) and push from your own terminal.');
    }
    pendingAsk = pendingAsk || 'precommit-guard: the staged changes could not be scanned for secrets (' + content.why + '). Confirm only if you know they hold none.';
    continue;
  }
  check(verb, content, attributionAllowed(g.cwd));
  if (content.config && !pendingAsk && !plain) {   // the config check came with 1.6.5: the older reading does not ask it
    const found = content.config();
    if (found.why) pendingAsk = 'precommit-guard: the config files in this commit could not be scanned for secrets (' + found.why + '). Confirm only if you know they hold none.';
    else if (found.hits.length) {
      pendingAsk = 'precommit-guard: this commit gives a real value to a password, secret or key in a config file: ' + found.hits.slice(0, 5).join('; ') + (found.hits.length > 5 ? '; and ' + (found.hits.length - 5) + ' more' : '') +
        '. Move the value to user-secrets or an environment variable and leave a placeholder; confirm only if the value is meant to be in git.';
    }
  }
}
if (pendingAsk) emit('ask', pendingAsk);
if (unreadCommit && !sanadOff()) emit('ask', UNREAD_COMMIT);
allow();
