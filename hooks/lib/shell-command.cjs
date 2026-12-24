/*
 * shell-command.cjs — the one command grammar shared by the guard hooks
 * (policy-guard, precommit-guard, csharpier-guard) and transcript-scan.
 *
 * Pure: requires only path and ./verification-target.cjs; no filesystem reads,
 * no child processes (a guard may pass its own git alias resolver). Commands
 * handed to another program — `bash -c`, `ssh host "…"`, a heredoc fed to a
 * shell, `wsl -- …` — are parsed too; records from another machine carry
 * `remote`. Detection is over-inclusive (tripwire); resolution is
 * conservative: a directory change, git retarget or wrapper outside the closed
 * grammar below yields `cwd: null` / `certain: false`, and each guard decides
 * what an uncertain target means for it (its ON_UNKNOWN policy).
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

const path = require('path');
const { nativeVerificationTarget } = require('./verification-target.cjs');

// ---------------------------------------------------------------------------
// Segments and tokens
// ---------------------------------------------------------------------------

// Split a command line into parts on && || ; | & and newlines — but only
// OUTSIDE quotes. A heredoc body is cut out of the line (a heredoc that writes a
// script containing "dotnet build" must not read as a verify, and its ';'s are
// text) and kept on the part whose `<<WORD` named it, with the separator that
// ended each part, so the walk can tell which program reads it.
// 2026-11-12: the rest of the `<<WORD` line is split like any other line (a
// `| bash` or `&& git push` after the marker used to vanish into the heredoc),
// and the escape character follows the shell: a backslash before a quote is an
// escape only in Bash; PowerShell's escape is the backtick. With no tool given
// the old Bash rule stays, for callers that do not pass one.
// 2026-12-22 (guards only, `joins`): a line that goes on after an escaped line break is cut there, with that break as the
// part's separator; joinLines decides what to do with it. A comment never goes on, whatever its last character is.
function splitParts(cmd, tool, joins = false) {
  cmd = String(cmd || '');
  const parts = [];
  const pending = [];                       // heredocs named on this line; their bodies follow it
  const backslash = tool !== 'PowerShell';
  const backtick = tool === 'PowerShell';
  let comment = false;
  let cur = { text: '', heredocs: [], sep: '' };
  let q = null;
  let i = 0;
  const cut = (sep, width) => { cur.sep = sep; parts.push(cur); cur = { text: '', heredocs: [], sep: '' }; i += width; };
  while (i < cmd.length) {
    const ch = cmd[i];
    if (q) {
      cur.text += ch;
      if (ch === q) q = null;
      else if (q === '"' && i + 1 < cmd.length && ((backslash && ch === '\\') || (backtick && ch === '`'))) { cur.text += cmd[i + 1]; i++; }
      i++;
      continue;
    }
    if (joins) {
      if (ch === '\n') comment = false;
      else if (ch === '#' && startsWord(cmd[i - 1])) comment = true;
      const goesOn = comment || pending.length ? '' : escapedBreak(cmd, i, backtick);
      if (goesOn) { cut(goesOn, goesOn.length); continue; }
    }
    if (backtick && !comment && ch === '`' && i + 1 < cmd.length) { cur.text += ch + cmd[i + 1]; i += 2; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur.text += ch; i++; continue; }
    if (cmd.startsWith('<<<', i)) { cur.text += '<<<'; i += 3; continue; }      // here-string: its word stays on the line
    // Heredoc: <<EOF / <<-EOF / <<'EOF' / <<"EOF" / <<\EOF — the body starts after this line.
    if (cmd.startsWith('<<', i)) {
      const m = /^<<-?\s*\\?(["']?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(cmd.slice(i));
      if (m) { pending.push({ part: cur, term: m[2] }); cur.text += m[0]; i += m[0].length; continue; }
    }
    if (ch === '\n' && pending.length) {
      i = readHeredocs(cmd, i + 1, pending.splice(0));
      cut('\n', 1);
      continue;
    }
    if (cmd.startsWith('&&', i) || cmd.startsWith('||', i)) { cut(cmd.slice(i, i + 2), 2); continue; }
    if (ch === ';' || ch === '\n' || ch === '|') { cut(ch, 1); continue; }
    if (ch === '&' && cmd[i - 1] !== '>' && cmd[i + 1] !== '>') { cut('&', 1); continue; }
    cur.text += ch;
    i++;
  }
  parts.push(cur);
  return parts;
}

// Whether a `#` after this character starts a comment (a new word starts there, or the text does).
function startsWord(before) { return before === undefined || /[\s;&|()<>`{}]/.test(before); }

// The escaped line break that stands at i, or '': `\` + newline in Bash (an odd number of backslashes; `\` + CR LF is no
// such break there), a backtick + newline or CR LF in PowerShell.
function escapedBreak(cmd, i, powershell) {
  if (cmd[i] !== (powershell ? '`' : '\\')) return '';
  if (powershell) return cmd[i + 1] === '\n' ? '`\n' : cmd.startsWith('\r\n', i + 1) ? '`\r\n' : '';
  if (cmd[i + 1] !== '\n') return '';
  let from = i;
  while (from > 0 && cmd[from - 1] === '\\') from--;
  return (i - from) % 2 === 0 ? '\\\n' : '';
}

// 2026-12-22: `git -C other \` with `log -3` on the next line was refused, since the line break was read as git's
// subcommand. The lines of a git command are put together while its subcommand is still to come, and for the subcommands
// whose files the commit guard reads. Every other command keeps the parts it always had.
function joinLines(parts, tool) {
  const out = [];
  let known = null;                                 // what gitGoesOn said of the last part, once more text cannot change it
  for (const p of parts) {
    const last = out[out.length - 1], gap = last ? /^(?:\\|`)\r?\n$/.exec(last.sep) : null;
    if (!gap) { out.push(p); known = null; continue; }
    const goes = known || gitGoesOn(last.text, tool), together = goes !== 'no';
    known = goes === 'open' ? null : goes;
    if (!together && gap[0] !== '`\n') { last.text += gap[0].slice(0, -1); last.sep = '\n'; out.push(p); known = null; continue; }
    last.text += (together ? (tool === 'PowerShell' ? ' ' : '') : gap[0]) + p.text;
    last.heredocs.push(...p.heredocs);
    last.sep = p.sep;
  }
  return out;
}
// 'yes', 'no', or 'open' while git's subcommand is still to come.
function gitGoesOn(text, tool) {
  const t = tokenize(unwrapSegment(text).text, tool);
  if (!t.length || programName(t[0], t.slice(1)).program.toLowerCase() !== 'git') return 'no';
  let i = 1;
  while (i < t.length && t[i].startsWith('-') && t[i] !== '--') i += /^-[Cc]$/.test(t[i]) || GIT_VALUE_OPTS.test(t[i]) ? 2 : 1;
  return i >= t.length ? 'open' : /^(?:commit|add|stage)$/i.test(t[i]) ? 'yes' : 'no';
}

// Read the bodies of the heredocs named on one line, in order, starting at j.
// Returns the index of the newline that ends the last terminator line.
function readHeredocs(cmd, j, list) {
  let stop = cmd.length;
  for (const h of list) {
    const lines = [];
    let found = false;
    while (j < cmd.length) {
      let nl = cmd.indexOf('\n', j);
      if (nl === -1) nl = cmd.length;
      const line = cmd.slice(j, nl);
      j = nl + 1;
      if (line.replace(/^\t+/, '').trim() === h.term) { found = true; stop = nl; break; }
      lines.push(line);
    }
    h.part.heredocs.push(lines.join('\n'));
    if (!found) return cmd.length;
  }
  return stop;
}

function splitSegments(cmd, tool) {
  return splitParts(cmd, tool).map((p) => p.text.trim()).filter(Boolean);
}

// Tokenize one segment the way a shell forms words: quoted runs join the
// surrounding text (`--title="a b"`, `alias.x="!git push"` are one word) and
// the quotes are removed. Inside double quotes a backslash pair is kept
// verbatim by default (Windows paths stay intact). 2026-11-12: with a tool the
// shell's own rule applies — Bash turns \" \\ \$ \` into the plain character
// (so `bash -c "… \"a b\" && git push"` hands the inner shell real quotes);
// PowerShell keeps every backslash and escapes with the backtick instead.
function tokenize(seg, tool) {
  const s = String(seg == null ? '' : seg);
  const out = [];
  let cur = '', started = false, q = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === q) q = null;
      else if (q === '"' && ch === '\\' && i + 1 < s.length && tool !== 'PowerShell') {
        const next = s[i + 1];
        if (tool === 'Bash' && /["\\$`]/.test(next)) cur += next;
        else if (!(tool === 'Bash' && next === '\n')) cur += ch + next;   // Bash: backslash-newline joins lines
        i++;
      }
      else if (q === '"' && ch === '`' && tool === 'PowerShell' && i + 1 < s.length) { cur += ch + s[i + 1]; i++; }
      else cur += ch;
      continue;
    }
    if (tool === 'PowerShell' && ch === '`' && i + 1 < s.length) { cur += ch + s[i + 1]; i++; started = true; continue; }
    if (ch === '"' || ch === "'") { q = ch; started = true; continue; }
    if (/\s/.test(ch)) { if (started) { out.push(cur); cur = ''; started = false; } continue; }
    cur += ch; started = true;
  }
  if (started) out.push(cur);
  return out;
}

// Strip env-var prefixes and benign wrappers so the real program is at col 0.
function normalize(seg) {
  return String(seg).trim()
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*/, '')
    .replace(/^(?:sudo|time|env|command|timeout\s+\d+[smh]?)\s+/, '')
    .replace(/^&\s+/, '');                          // PowerShell call operator
}

// `git`, `"C:\…\git.exe"`, `npm.cmd`, `node …/npm-cli.js` → one program name.
function programName(first, rest = []) {
  const target = nativeVerificationTarget(first, rest);
  return { program: target.executable.replace(/\.ps1$/i, ''), args: target.args };
}

// ---------------------------------------------------------------------------
// Paths: resolve a literal the way the target shell would, or return null
// ---------------------------------------------------------------------------

// Git Bash maps /c/… to C:\… and /tmp to the Windows temp directory; Node's
// path.resolve would turn /c/Users into C:\c\Users. Anything this closed set
// cannot translate literally (variables, globs, arrays, providers, UNC paths,
// drive-relative paths, other MSYS mounts) is unresolved: null.
// 2026-12-11: those are Windows rules. On Linux and macOS (opts.platform, default
// this machine) a path that starts with / is a real absolute path in both shells,
// /tmp is the real /tmp, there are no drive letters, and PowerShell reads \ as /.
function shellPath(p, cwd, opts = {}) {
  p = String(p == null ? '' : p);
  if (opts.remote) return null;                     // 2026-11-12: a path on another machine names nothing here
  if (!p ||/[$%`*?[\]{},]|::/.test(p) || /^(?:\\\\|\/\/)/.test(p)) return null;
  if (/^[A-Za-z]{2,}:/.test(p) || /^[A-Za-z]:(?![\\/])/.test(p)) return null;
  if (!onWindows(opts)) return posixShellPath(p, cwd, opts);
  const win = path.win32;                           // the same function as path on a Windows machine
  if (p === '~' || /^~[\\/]/.test(p)) return opts.home ? win.resolve(opts.home, p.slice(2) || '.') : null;
  if (p.startsWith('~')) return null;
  if (opts.tool === 'Bash') {
    const drive = /^\/([A-Za-z])(?:\/(.*))?$/.exec(p);
    if (drive) return win.resolve(drive[1].toUpperCase() + ':\\', drive[2] || '.');
    if (/^\/tmp(?:\/|$)/.test(p)) return opts.tmp ? win.resolve(opts.tmp, p.slice(5) || '.') : null;
    if (p.startsWith('/')) return null;
  } else if (/^[\\/]/.test(p)) {
    return null;                                    // PowerShell: rooted on the current drive
  }
  if (/^[A-Za-z]:[\\/]/.test(p)) return win.resolve(p);
  if (cwd == null) return null;
  return win.resolve(cwd, p);
}

// This machine is Windows when its path module is the Windows one (no `process` needed: tests load this file in a sandbox).
const HOST_WINDOWS = path === path.win32;
function onWindows(opts) { return opts.platform ? opts.platform === 'win32' : HOST_WINDOWS; }

// Linux and macOS: Bash keeps a backslash as a plain character of the name.
function posixShellPath(p, cwd, opts) {
  const posix = path.posix;
  if (opts.tool !== 'Bash') p = p.replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(p)) return null;            // a drive letter names nothing on this machine
  if (p === '~' || p.startsWith('~/')) return opts.home ? posix.resolve(opts.home, p.slice(2) || '.') : null;
  if (p.startsWith('~')) return null;
  if (p.startsWith('/')) return posix.resolve(p);
  if (cwd == null) return null;
  return posix.resolve(cwd, p);
}

// ---------------------------------------------------------------------------
// Blocks, wrappers and nested shells
// ---------------------------------------------------------------------------

const PAREN = '\\((?:[^()]|\\([^()]*\\))*\\)';
const BLOCK_OPEN = [
  new RegExp('^(?:if|elseif|while|until|switch|foreach|for)\\s*' + PAREN + '\\s*\\{\\s*', 'i'),
  /^(?:else|try|finally|do)\s*\{\s*/i,
  /^catch\s*(?:\[[^\]]*\]\s*)?\{\s*/i,
  /^[&.]?\s*\{\s*/,
  /^\$?\(\s*/,
  /^(?:then|else|do)\s+/i,                         // bash: if …; then git push; fi
];

// 2026-11-12: a program behind a run-it-for-me wrapper was invisible to both
// guards (`timeout -k 5 600 git push` read as program "timeout"). Each pattern
// eats the wrapper and its own options, so the real program is at column 0.
const WRAPPERS = [
  /^(?:nohup|builtin|winpty(?:\s+-X\S+)*)\s+/i,
  /^time(?:\s+-p)?\s+/i,
  /^command(?:\s+-p)?\s+(?!-[vV]\b)/i,                         // `command -v x` only looks x up
  /^exec(?:\s+(?:-a\s+\S+|-[cl]+))*\s+/i,
  /^timeout(?:\s+(?:-[ks]\s*\S+|--(?:kill-after|signal)(?:=|\s+)\S+|--preserve-status|--foreground|--verbose|-v))*\s+[\d.]+[smhd]?\s+/i,
  /^nice(?:\s+(?:-n\s*-?\d+|-\d+|--adjustment=-?\d+))?\s+/i,
  /^stdbuf(?:\s+(?:-[ioe]\s*\S+|--(?:input|output|error)=\S+))+\s+/i,
  // (One way to read each option: a row of `-u` had as many ways as pairs in it, and took for ever.)
  /^sudo(?:\s+(?:-[ugChprtTU]\s+\S+|--[a-z-]+=\S+|-(?![ugChprtTU]\s)[A-Za-z]+|--[a-z-]+(?![a-z=-])))*\s+/i,
];

function unwrapSegment(raw) {
  let s = String(raw).trim();
  const env = {};
  let opened = 0, closed = 0, opaque = '', chdir = false;
  for (let pass = 0; pass < 32; pass++) {
    const before = s;
    for (const re of BLOCK_OPEN) {
      const m = re.exec(s);
      if (m) { s = s.slice(m[0].length); opened++; }
    }
    // The closing brackets at the end. (Read from the end: as one regular expression, a long row of them or of spaces took
    // as many steps as its length squared.)
    const end = s.trimEnd().length;
    let from = end;
    while (from > 0 && (s[from - 1] === '}' || s[from - 1] === ')')) from--;
    if (from < end) { closed += end - from; s = s.slice(0, from).trimEnd(); }
    let m;
    if ((m = /^([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s"']*)(?:\s+|$)/.exec(s))) {
      env[m[1].toUpperCase()] = m[2].replace(/^["']|["']$/g, '');
      s = s.slice(m[0].length);
    } else if ((m = /^env(?:\s+|$)/i.exec(s))) {
      // env's own options: -i/-0/-v and -u NAME change nothing about the program;
      // -C DIR moves the directory; -S splits one string into the command.
      s = s.slice(m[0].length);
      for (;;) {
        let o = /^(?:-[i0v]+|-|--ignore-environment|--null|--debug)(?:\s+|$)/.exec(s) || /^(?:-u\s*|--unset[=\s]\s*)\S+(?:\s+|$)/.exec(s);
        if (!o && (o = /^(?:-C\s*|--chdir[=\s]\s*)\S+(?:\s+|$)/.exec(s))) chdir = true;
        if (o) { s = s.slice(o[0].length); continue; }
        if ((o = /^(?:-S|--split-string)(?:=|\s+)/.exec(s))) {
          s = s.slice(o[0].length).trim();
          const one = /^(["'])(.*)\1$/s.exec(s);
          if (one) s = one[2];
        } else if (/^-/.test(s)) opaque = 'env options';
        break;
      }
    } else if (WRAPPERS.some((re) => (m = re.exec(s)))) {
      s = s.slice(m[0].length);
    } else if ((m = /^&\s*(?=["'A-Za-z0-9_.\\/$:-])/.exec(s))) {
      s = s.slice(m[0].length);                     // PowerShell call operator
    }
    s = s.trim();
    if (s === before) break;
  }
  return { text: s, env, opened, closed, opaque, chdir };
}

const SHELLS = /^(?:bash|sh|zsh|dash|ksh)$/;
const OPAQUE_TEXT = /\$\(|`|\b(?:eval|Invoke-Command|Start-Process|Start-Job)\b|-EncodedCommand\b/i;
const GIT_ENV = /^(?:GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_NAMESPACE|GIT_COMMON_DIR|GIT_OBJECT_DIRECTORY|GIT_ALTERNATE_OBJECT_DIRECTORIES|GIT_CONFIG.*|GIT_CEILING_DIRECTORIES|GIT_DISCOVERY_ACROSS_FILESYSTEM)$/;
const GIT_ENV_ASSIGN = /\$env:GIT_[A-Z_]+\s*=|^(?:export|set|setx)\s+GIT_[A-Z_]+=|\benv:GIT_[A-Z_]+\b/i;
const XARGS_VALUE = new Set(['-n', '-L', '-I', '-d', '-P', '-s', '-a', '-E', '--max-args', '--max-lines', '--replace', '--delimiter', '--max-procs', '--arg-file', '--eof']);

function quoteToken(t) { return /[\s"']/.test(t) ? '"' + String(t).replace(/"/g, '\\"') + '"' : t; }

// 2026-11-12: here-document markers and here-strings are input, not words of the
// command: `<<EOF`, `<< EOF`, `<<<word`, `<<< word`. Returns the other words and
// the here-string texts (which, like a heredoc body, become the program's input).
function inputWords(tokens) {
  const rest = [], strings = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '<<<') { if (tokens[i + 1] !== undefined) strings.push(tokens[++i]); continue; }
    if (t.startsWith('<<<')) { strings.push(t.slice(3)); continue; }
    if (/^<<-?$/.test(t)) { i++; continue; }
    if (/^<<-?\\?[A-Za-z_][A-Za-z0-9_]*$/.test(t)) continue;
    rest.push(t);
  }
  return { rest, strings };
}

// ssh [options] host [command…]: the options that take a value, alone or ending a cluster.
const SSH_VALUE = /^-[46AaCfGgKkMNnqsTtVvXxYy]*[BbcDEeFIiJLlmOoPpQRSWw]$/;
function sshRemote(tokens) {
  let i = 1;
  while (i < tokens.length && tokens[i].startsWith('-')) {
    if (tokens[i] === '--') { i++; break; }
    i += SSH_VALUE.test(tokens[i]) ? 2 : 1;
  }
  return i < tokens.length ? { host: tokens[i], words: tokens.slice(i + 1) } : null;
}

// The remote shell is unknown: Sanad's machines run Windows (cmd: `cd /d C:\…`),
// other hosts a POSIX shell. Windows paths read with the no-backslash-escape grammar.
function remoteTool(inner) { return /(?:^|[\s;&|(])cd\s+\/d\s|\b[A-Za-z]:\\/i.test(inner) ? 'PowerShell' : 'Bash'; }

// A shell started without -c runs the commands it reads on stdin, unless it was
// given a script file to run (then the input is that script's data).
function shellReadsInput(tokens) {
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '-s') return true;
    if (/^[-+][oO]$|^--(?:rcfile|init-file)$/.test(t)) { i++; continue; }
    if (/^[-+]/.test(t) || /^\d*[<>]/.test(t)) continue;
    return false;
  }
  return true;
}

// The inner command of a nested shell/wrapper, or null when there is none.
// `input` is what the program reads on stdin (heredoc, here-string or pipe).
// Result: { inner, tool, remote?, cwd?: null when the directory is unknown,
// consumed?: true when `inner` IS the input (the child gets no further input) }.
function nestedCommand(program, tokens, text, input) {
  if (SHELLS.test(program)) {
    const i = tokens.findIndex((t, n) => n > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(t));
    if (i > 0) return tokens[i + 1] !== undefined ? { inner: tokens[i + 1], tool: 'Bash' } : null;
    return input && shellReadsInput(tokens) ? { inner: input, tool: 'Bash', consumed: true } : null;
  }
  if (program === 'ssh') {
    // 2026-11-12: the command ssh runs on the other machine was never parsed.
    const r = sshRemote(tokens);
    if (!r) return null;
    const inner = r.words.join(' ');                  // ssh joins its words with spaces, as the remote shell sees them
    if (inner.trim()) return { inner, tool: remoteTool(inner), remote: r.host, cwd: null };
    return input ? { inner: input, tool: remoteTool(input), remote: r.host, cwd: null, consumed: true } : null;
  }
  if (program === 'wsl') {
    let i = 1, cd = false;
    for (; i < tokens.length; i++) {
      const t = tokens[i];
      if (/^(?:-d|--distribution|-u|--user|--shell-type)$/i.test(t)) { i++; continue; }
      if (/^--cd$/i.test(t)) { cd = true; i++; continue; }
      if (/^--system$/i.test(t)) continue;
      if (/^(?:-e|--exec|--)$/.test(t)) { i++; break; }
      if (t.startsWith('-')) return null;             // --install, --shutdown, -l …: no command
      break;
    }
    const words = tokens.slice(i);
    if (words.length) return { inner: words.map(quoteToken).join(' '), tool: 'Bash', ...(cd ? { cwd: null } : {}) };
    return input ? { inner: input, tool: 'Bash', consumed: true, ...(cd ? { cwd: null } : {}) } : null;
  }
  if (program === 'cmd') {
    const m = /^\S+(?:\s+\/(?![ck]\b)[^\s]+)*\s+\/[ck]\s+/i.exec(text);
    if (!m) return input ? { inner: input, tool: 'PowerShell', consumed: true } : null;
    let inner = text.slice(m[0].length).trim();
    if (/^".*"$/.test(inner)) inner = inner.slice(1, -1);
    return { inner, tool: 'PowerShell' };
  }
  if (program === 'powershell' || program === 'pwsh') {
    const i = tokens.findIndex((t, n) => n > 0 && /^-(?:c|co|com|comm|comma|comman|command)$/i.test(t));
    const inner = i > 0 ? tokens.slice(i + 1).join(' ') : '';
    if (inner && inner !== '-') return { inner, tool: 'PowerShell' };
    // `-Command -`, or no command and no script file: the commands come from stdin.
    const file = tokens.findIndex((t, n) => n > 0 && /^-(?:f|fi|fil|file)$/i.test(t));
    const fromInput = i > 0 || file < 0 || tokens[file + 1] === '-';
    return input && fromInput ? { inner: input, tool: 'PowerShell', consumed: true } : null;
  }
  if (program === 'iex' || program === 'invoke-expression') {
    const rest = tokens.slice(1).filter((t) => !/^-command$/i.test(t));
    return rest.length ? { inner: rest.join(' '), tool: 'PowerShell' } : null;
  }
  if (program === 'eval') {
    return tokens.length > 1 ? { inner: tokens.slice(1).join(' '), tool: 'Bash' } : null;
  }
  if (program === 'xargs') {
    let i = 1;
    while (i < tokens.length && tokens[i].startsWith('-')) { if (XARGS_VALUE.has(tokens[i])) i++; i++; }
    return i < tokens.length ? { inner: tokens.slice(i).map(quoteToken).join(' '), tool: null, keepState: true } : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// git and gh invocations
// ---------------------------------------------------------------------------

const GIT_VALUE_OPTS = /^--(?:git-dir|work-tree|namespace|super-prefix|config-env|attr-source)$/;
const GIT_RETARGET = /^--(?:git-dir|work-tree|namespace)(?:=|$)/;
// Git's own commands. Git never lets an alias replace one of them, so only a
// word outside this set can be an alias (and is looked up, once).
const GIT_COMMANDS = new Set(('add am annotate apply archive bisect blame branch bugreport bundle cat-file check-attr check-ignore ' +
  'check-mailmap check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit commit-graph commit-tree ' +
  'config count-objects credential describe diagnose diff diff-files diff-index diff-tree difftool fast-export fast-import fetch fetch-pack ' +
  'filter-branch for-each-ref for-each-repo format-patch fsck gc get-tar-commit-id grep gui hash-object help hook index-pack init instaweb ' +
  'interpret-trailers log ls-files ls-remote ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-tree ' +
  'mergetool mktag mktree multi-pack-index mv name-rev notes pack-objects pack-refs prune prune-packed pull push range-diff read-tree ' +
  'rebase reflog remote repack replace request-pull rerere reset restore rev-list rev-parse revert rm send-email shortlog show show-branch ' +
  'show-index show-ref sparse-checkout stash status stripspace submodule switch symbolic-ref tag unpack-file unpack-objects update-index ' +
  'update-ref update-server-info var verify-commit verify-pack verify-tag version whatchanged worktree write-tree lfs').split(' '));

function gitInvocation(tokens, rec, state, opts) {
  let dir = rec.cwd, why = '', retarget = false;
  let near = opts.guard && rec.near ? rec.near : [];
  const config = {};
  // Each `-c` value as typed (a branch name in a key keeps its case), for a guard that asks git with the same settings.
  const configArgs = [];
  let i = 1;
  while (i < tokens.length && tokens[i].startsWith('-')) {
    const t = tokens[i];
    if (t === '--') { i++; break; }
    if (t === '-C') {
      const value = tokens[i + 1];
      near = near.map((d) => (value === undefined ? null : shellPath(value, d, opts))).filter(Boolean);
      dir = value === undefined ? null : shellPath(value, dir, opts);
      if (dir === null && !why) why = 'git -C target is not a literal path';
      i += 2; continue;
    }
    if (t === '-c') {
      const kv = String(tokens[i + 1] || '');
      const eq = kv.indexOf('=');
      config[(eq < 0 ? kv : kv.slice(0, eq)).toLowerCase()] = eq < 0 ? 'true' : kv.slice(eq + 1);
      configArgs.push(kv);
      i += 2; continue;
    }
    if (GIT_RETARGET.test(t)) { retarget = true; why = why || 'git ' + t.split('=')[0] + ' retargets the repository'; }
    if (GIT_VALUE_OPTS.test(t)) { i += 2; continue; }
    i++;
  }
  let args = tokens.slice(i);
  let sub = String(args.shift() || '').toLowerCase();
  let shell = '';
  // Git ignores an alias that would shadow one of its own commands.
  const own = GIT_COMMANDS.has(sub) || !!(opts.guard && pushForm(sub, args));
  let alias = own ? undefined : config['alias.' + sub];
  let source = 'git -c alias';
  // 2026-11-12: a saved alias (`git config alias.pf "push --force"`, then `git pf`)
  // hid the push from both guards. The guard passes a resolver (it may run git);
  // this file stays free of processes. Looked up once, in the command's folder.
  // For the guards an alias used in a folder nobody knows is looked up where the command starts (a user's own alias is
  // the same everywhere): the push it hides is then refused, since its folder is not known.
  const lookIn = dir || (opts.guard && !opts.remote ? opts.start : null);
  if (alias === undefined && sub && lookIn && !own && typeof opts.resolveAlias === 'function' && /^[A-Za-z0-9][\w.-]*$/.test(sub)) {
    const saved = opts.resolveAlias(sub, lookIn);
    if (saved) { alias = String(saved); source = 'the git alias `' + sub + '`'; }
  }
  if (alias !== undefined) {
    if (alias.startsWith('!')) {
      // A shell alias runs its text (plus the arguments) in a shell at the repository
      // top level: the walk parses it as a nested command whose folder is unknown.
      why = why || source + ' runs a shell command'; retarget = true;
      shell = alias.slice(1) + (args.length ? ' ' + args.map(quoteToken).join(' ') : '');
      sub = '!'; args = [];
    } else {
      const expanded = tokenize(alias);
      sub = String(expanded.shift() || '').toLowerCase();
      args = [...expanded, ...args];
    }
  }
  if (Object.keys(config).some((k) => /^(?:core\.(?:worktree|bare|hookspath)|include\.path|includeif\..*)$/.test(k))) {
    retarget = true; why = why || 'git -c changes repository/hook configuration';
  }
  if (Object.keys(rec.env).some((k) => GIT_ENV.test(k)) || state.gitTaint) {
    retarget = true; why = why || 'a GIT_* environment variable retargets git';
  }
  if (dir === null && !why) why = 'working directory could not be resolved';
  const git = { sub, args, cwd: dir, certain: dir !== null && !retarget, why, config, configArgs, shell };
  if (!opts.guard) return git;
  // 1.6.5: `git send-pack` / `git subtree push` are judged as the push they are; one that cannot be judged is not certain.
  const push = pushForm(sub, args);
  if (push) Object.assign(git, { sub: 'push', args: push.args }, push.why ? { certain: false, why: push.why } : {});
  git.unread = unreadSub(git.sub, opts);
  git.near = dir === null ? near : [];
  return git;
}

// gh accepts inherited flags (-R/--repo) before the command and the subcommand.
function ghInvocation(tokens) {
  let repo = null, command = '', sub = '';
  const rest = [];
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '-R' || t === '--repo') { repo = tokens[++i] || ''; continue; }
    if (/^--repo=/.test(t)) { repo = t.slice(7); continue; }
    if (/^-R./.test(t)) { repo = t.slice(2); continue; }
    if (!command && !t.startsWith('-')) { command = t.toLowerCase(); continue; }
    // `gh api` has no subcommand: its endpoint and flags stay in order.
    if (command && command !== 'api' && !sub && !t.startsWith('-')) { sub = t.toLowerCase(); continue; }
    rest.push(t);
  }
  return { command, sub, args: rest, repo };
}

// ---------------------------------------------------------------------------
// Hidden commands: read only for the two guards (parseCommand's `guard: true`)
// ---------------------------------------------------------------------------
// 2026-12-22 (owner, 1.6.5): "These reach a push unchecked: git send-pack, git subtree push, find ... -exec git push,
// Start-Process git with push in its arguments, and git whose subcommand is a variable the same command sets to push.
// Judge them as a push, or refuse them when they cannot be read." The other readers of this file (the transcript
// scanner, the C# guard, the check lock) do not pass `guard` and get exactly the records they got before.

// The plumbing forms of a push, as the `git push` they are: { args, why } (why: it cannot be judged), or null.
const REDIRECT_ALONE = /^(?:(?:\d*|\*)>>?|&>>?|\d*<)$/;
const REDIRECT_JOINED = /^(?:(?:\d*|\*)>>?|&>>?|\d*<)[^<\s]|^\d*>&\d+$/;
// How many words the redirect that stands here takes: `> file` 2, `2>$null` 1, no redirect 0.
function redirectWords(word) { return REDIRECT_ALONE.test(word) ? 2 : REDIRECT_JOINED.test(word) ? 1 : 0; }
function withoutRedirects(words) {
  const out = [];
  for (let i = 0; i < words.length;) {
    const n = redirectWords(words[i]);
    if (!n) out.push(words[i]);
    i += n || 1;
  }
  return out;
}
function pushForm(sub, rawArgs) {
  if (!/^(?:send-pack|http-push|subtree)$/.test(sub)) return null;
  const args = withoutRedirects(rawArgs);
  const dry = args.some((a) => /^(?:--dry-run|-n)$/.test(a)) && !args.includes('--no-dry-run');
  if (sub === 'http-push') return { args, why: dry ? '' : '`git http-push` cannot be checked' };
  if (sub === 'send-pack') {
    // With no ref named it sends every branch both sides have; `--stdin` names them somewhere else.
    const plain = args.filter((a) => !a.startsWith('-'));
    const named = plain.length > 1 && !args.some((a) => /^--(?:stdin|remote)(?:=|$)/.test(a));
    return { args, why: named || dry ? '' : '`git send-pack` does not name the refs it sends' };
  }
  // git subtree push --prefix=<dir> <repository> [+][<local ref>:]<branch>: always lands on refs/heads/<branch>.
  const plain = [];
  for (let i = 0; i < args.length; i++) {
    if (/^(?:-P|--prefix|-m|--message|--annotate|-b|--branch|--onto)$/.test(args[i])) { i++; continue; }
    if (!args[i].startsWith('-')) plain.push(args[i]);
  }
  if (String(plain[0]).toLowerCase() !== 'push') return null;
  if (plain.length !== 3) return { args: plain.slice(1), why: '`git subtree push` does not name one repository and one branch' };
  const ref = plain[2].replace(/^\+/, ''), colon = ref.indexOf(':');
  return { args: [plain[1], (plain[2].startsWith('+') ? '+' : '') + (colon > 0 ? ref.slice(0, colon) : 'HEAD') + ':refs/heads/' + ref.slice(colon + 1)], why: '' };
}

// The values this command itself gives its variables: NAME (upper case) -> array of texts. Over-inclusive on purpose:
// every value anywhere in the command counts, whichever comes last. A value that is no plain text stays in the list as
// typed (`$(cat f)`), so a word that uses it cannot be read; a name with no entry cannot be read either.
const UNREADABLE = '$(?)';
// 2026-12-22 (review of 1.6.5): the guarded words of a text that was not read as commands: deeper than the limits below, or
// run by a program nobody can name. Over-inclusive: quotes and escapes are taken out, and a word counts wherever it stands
// beside its program's name, or beside a variable or a substitution that may be that program. Each test is one pass.
const A_WORD = (words) => new RegExp('(?<![\\w-])(?:' + words + ')(?![\\w.-])', 'i');
const GUARDED = [
  ['push', A_WORD('push|send-pack|http-push'), A_WORD('git(?:\\.exe)?|docker|nuget')],
  ['commit', A_WORD('commit'), A_WORD('git(?:\\.exe)?')],
  ['merge', A_WORD('merge'), A_WORD('gh(?:\\.exe)?')],
  ['release', A_WORD('releases?'), A_WORD('gh(?:\\.exe)?')],
  ['pull request', A_WORD('create|new|ready|pulls'), A_WORD('gh(?:\\.exe)?'), true],
  ['publish', A_WORD('(?:un)?publish'), A_WORD('npm|pnpm|yarn|bun|dotnet|nuget')],
  ['destroy', A_WORD('rm|rmdir|rd|del|erase|ri|remove-item|rimraf|dropdb|pkill|killall|taskkill|stop-process'), null],
  ['destroy', A_WORD('delete|destroy|drop|prune|--hard'), A_WORD('git(?:\\.exe)?|kubectl|terraform|docker|docker-compose|dotnet')],
  ['destroy', A_WORD('clean'), A_WORD('git(?:\\.exe)?'), true],
  ['destroy', A_WORD('down'), A_WORD('-v|--volumes'), true],
];
const withoutQuotes = (text) => String(text).replace(/["'\\^]|`(?![$(])/g, '');
// Whether a text names git or gh at all: also `git.exe`, `"git"`, `g\it` and C:\Program Files\Git\cmd\git.exe.
const GIT_OR_GH = A_WORD('(?:git|gh)(?:\\.exe)?');
function namesGit(text) { return GIT_OR_GH.test(withoutQuotes(text)) || GIT_OR_GH.test(withoutQuotes(String(text).replace(/\\/g, '/'))); }
function guardedWords(text) {
  const plain = withoutQuotes(text), unknown = /[$`]/.test(plain);
  return new Set(GUARDED.filter(([, word, beside, always]) => word.test(plain) && (!beside || (unknown && !always) || beside.test(plain))).map(([name]) => name));
}
// A PowerShell cast: [void], [string[]], [Collections.Generic.List[int]]. One way to read each, so a long row of them
// takes no time.
const CAST = '\\[[\\w.]+(?:\\[[\\w., ]*\\])?\\]\\s*';
const PS_SETS = new RegExp('^(?:' + CAST + ')*\\$(?:(?:script|global|local|private|env):)?(\\w+)\\s*([-+*/%?]*=)(?!=)\\s*([\\s\\S]*)$', 'i');
// Adds the values to `vars`, the one list of the whole command. What cannot be read stands behind UNREADABLE as it is typed,
// so a word in it is still seen.
// inBody: the text opens a body (`switch ($x) { 1 { $a = …`), which may run or not. A value the command gave nowhere else is
// then not certain, so it cannot be read either. 2026-12-23 (last read of 1.6.5): a name that had a value kept only that one,
// so in `S=status; run() { S=push; git $S origin main; }; run` the push was read as `git status`. The body's value counts too.
function readVariables(parts, vars, tool, inBody = false) {
  const onlyHere = new Set();
  const add = (name, value) => {
    const k = String(name).toUpperCase();
    if (!vars.has(k)) { vars.set(k, []); if (inBody) onlyHere.add(k); }
    vars.get(k).push(onlyHere.has(k) && !String(value).startsWith(UNREADABLE) ? UNREADABLE + ' ' + value : String(value));
  };
  const list = (text) => tokenize(text, tool).join(' ').replace(/,/g, ' ').trim();
  const unread = (typed) => UNREADABLE + ' ' + typed;
  for (const part of parts) {
    const raw = part.text.trim();
    if (!raw) continue;
    const array = /^(?:(?:export|declare|local|readonly|typeset)\s+(?:-\w+\s+)*)?([A-Za-z_]\w*)(\+?)=\(([^()]*)(\)?)/.exec(raw);
    if (array) { add(array[1], array[2] || !array[4] ? unread(raw.slice(raw.indexOf('(') + 1)) : list(array[3])); continue; }
    const loop = /\bforeach\s*\(\s*\$(\w+)\s+in\s+([^)]*)\)/i.exec(raw);
    if (loop) for (const v of loop[2].split(',')) add(loop[1], /[$(@]/.test(v) ? unread(v) : list(v));
    const u = unwrapSegment(raw);
    for (const [name, value] of Object.entries(u.env)) add(name, value);
    const ps = PS_SETS.exec(u.text);
    if (ps) {
      const open = /^@\(/.test(ps[3]), body = ps[3].replace(/^@\(/, '');
      add(ps[1], ps[2] !== '=' || (open && !/\)/.test(raw)) || /[$`(){}|]/.test(body) ? unread(body) : list(body));
      continue;
    }
    const words = tokenize(u.text, tool);
    const first = String(words[0] || '').toLowerCase();
    const set = /^([A-Za-z_]\w*)(\+?)=([\s\S]*)$/;
    const assign = (w) => { const m = set.exec(w); if (m) add(m[1], m[2] ? unread(m[3]) : m[3]); };
    if (set.test(words[0] || '')) assign(words[0]);
    else if (/^(?:export|declare|local|readonly|typeset)$/.test(first)) words.slice(1).forEach(assign);
    else if (/^(?:for|select)$/.test(first) && words[2] === 'in') words.slice(3).forEach((v) => add(words[1], v));
    else if (/^(?:read|mapfile|readarray|getopts|let|set|set-variable|sv|new-variable|nv)$/.test(first)) {
      for (const w of words.slice(1)) { const m = /^([A-Za-z_]\w*)(?:[-+*/]?=|$)/.exec(w); if (m) add(m[1], UNREADABLE); }
    } else if (first === 'printf' && words[1] === '-v' && words[2]) add(words[2], unread(words.slice(3).join(' ')));
  }
  return vars;
}

// The texts a word with variables in it can stand for, or null when it holds none or one that cannot be read.
const VARIABLE = /\$\{([A-Za-z_]\w*)(?:\[[@*]\])?\}|\$(?:env:)?([A-Za-z_]\w*)/i;
function wordValues(word, vars) {
  word = String(word);
  if (/^@[A-Za-z_]\w*$/.test(word)) word = '$' + word.slice(1);          // PowerShell splatting
  const m = VARIABLE.exec(word);
  const values = m && vars && vars.get((m[1] || m[2]).toUpperCase());
  if (!values || values.length > 32) return null;
  return [...new Set(values)].map((v) => word.slice(0, m.index) + v + word.slice(m.index + m[0].length));
}

// The command lines this one can stand for: a variable that is the program, or git's subcommand, is put in place when
// the same command gives it a value. What cannot be read stays as typed (gitInvocation marks it `unread`).
function readableForms(tokens, vars) {
  const queue = [[...tokens]], out = [];
  for (let turn = 0; queue.length; turn++) {
    const t = queue.shift();
    let at = -1;
    if (/^\$(?:\{\w+(?:\[[@*]\])?\}|\w+)$/.test(t[0]) && !/^[-+*/%?]*=/.test(t[1] || '')) at = 0;   // `"${cmd[@]}"` too
    else if (programName(t[0], t.slice(1)).program.toLowerCase() === 'git') {
      let i = 1;
      while (i < t.length) {
        if (REDIRECT_ALONE.test(t[i])) t.splice(i, 2);
        else if (REDIRECT_JOINED.test(t[i])) t.splice(i, 1);
        else if (/^-[Cc]$/.test(t[i]) || GIT_VALUE_OPTS.test(t[i])) i += 2;
        else if (t[i] === '--') { i++; break; }
        else if (t[i].startsWith('-')) i++;
        else break;
      }
      if (i < t.length) at = i;
    }
    const values = at < 0 || turn >= 64 ? null : wordValues(t[at], vars);
    if (!values) { out.push(t); continue; }
    for (const v of values) {
      const whole = at === 0 && /^(?:git|gh)$/i.test(programName(v).program);   // C:\Program Files\Git\cmd\git.exe
      queue.push([...t.slice(0, at), ...(whole ? [v] : tokenize(v)), ...t.slice(at + 1)]);
    }
  }
  return out.filter((t) => t.length);
}

// A git subcommand that is not a plain word: why it may be a push nobody checked, or ''.
function unreadSub(sub, opts) {
  if (!sub || sub === '!' || sub.startsWith('#') || /^[a-z0-9][\w.-]*$/.test(sub)) return '';
  // A function's or script's own arguments come from this command's text: no push is possible when it names none.
  if (/^(?:\$(?:[@*\d]|\{[@*\d]\}|args)|@args)$/.test(sub) && !/push|send-pack/i.test(String(opts.whole || '').replace(/["'\\`]/g, ''))) return '';
  return sub.slice(0, 40);
}

// 2026-12-22 (review of 1.6.5): the body of a function or a script block was walked in this command's own state, so
// `deploy() { cd ../plain; true; }; git commit …` scanned ../plain. A body is now taken out whole and walked on its own:
//   a function      does not run here: the folder stays. Used later, it may have moved it: the folder is not known then.
//   a job           (Start-Job, Invoke-Command on another computer) runs elsewhere: its folder is not known, ours stays.
//   any other block may run here, once, often or never: a folder change in it leaves the folder unknown.
// Inside a body a folder change makes the folder unknown until the body ends.
const FUNCTION = /^(?:(?:function\s+)?([^\s(){}'"$`;&|<>=]+)\s*\(\s*\)\s*[{(]|function\s+([^\s(){}'"$`;&|<>=]+)\s*\{)/i;
const PS_FUNCTION = /^(?:function|filter|workflow|configuration)\s+(?:(?:script|global|local|private):)?([\w:-]+)/i;
const JOB = /^(?:start-job|sajb|start-threadjob)$/;
const INVOKE = /^(?:invoke-command|icm)$/;
const INVOKE_AWAY = /\s-(?:cn|comp\w*|sess\w*|hostn\w*|vm\w*|containerid|connectionuri|sshc\w*)[\s:]/i;

const TAKES_BLOCK = /^(?:foreach-object|foreach|%|start-job|sajb|start-threadjob|invoke-command|icm)$/;

// The body that opens in this part: { at (its `{` in the part's text), head (the text before it), name, away, lost }, or null.
// 2026-12-22 (review of 1.6.5): `ssh pc "Get-Item x | ForEach-Object { … }"` is read with the Bash rules, since the other
// machine's shell is not known, and its block was not opened: a push in it passed. There a block opens as in PowerShell.
function openedBlock(rec, text, tool) {
  const base = text.indexOf(rec.text), fn = FUNCTION.exec(rec.text);
  const open = fn ? fn[0].length - 1 : tool === 'PowerShell' || rec.remote || TAKES_BLOCK.test(rec.program) ? firstBlock(rec.text) : -1;
  if (base < 0 || open < 0) return null;
  const head = rec.text.slice(0, open), ps = tool === 'PowerShell' && PS_FUNCTION.exec(head);
  const held = heldCommand(head), words = held ? tokenize(held, tool) : [];
  const program = held ? programName(words[0] || '', words.slice(1)).program.toLowerCase() : rec.program;
  const job = JOB.test(program);
  return { at: base + open, head, name: fn ? fn[1] || fn[2] : ps ? ps[1] : '', away: job || (INVOKE.test(program) && INVOKE_AWAY.test(head)), lost: job || INVOKE.test(program) };
}
// PowerShell: the first `{` outside quotes that is no `${name}` and no `@{ … }` table.
function firstBlock(s) {
  let q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '`' && q !== "'") i++;
    else if (q) { if (c === q) q = ''; }
    else if (c === '"' || c === "'") q = c;
    else if (c === '#' && startsWord(s[i - 1])) return -1;
    else if (c === '{' && !/[$@]/.test(s[i - 1] || '')) return i;
  }
  return -1;
}
// Where the body that opens at parts[index].text[from] ends: { part, at }, or null when that is not certain (then every
// part that follows counts as the body). In Bash a `}` ends one only where a command starts (`echo }` prints it).
function blockEnd(parts, index, from, tool) {
  const ps = tool === 'PowerShell';
  if (parts[index].text[from] !== '{') return null;               // f() ( … ): a `)` ends a case pattern too
  let depth = 0, comment = false;
  for (let p = index; p < parts.length; p++) {
    tick();
    const s = parts[p].text;
    let q = '', opened = 0, start = p !== index;
    for (let i = p === index ? from : 0; i < s.length; i++) {
      const c = s[i];
      if (comment) { if (/["'`]/.test(c)) return null; if (c === '\n') comment = false; continue; }
      if (q) {
        if (c === q) {
          // "$( … " … ": a quote inside a substitution inside a quote is not followed.
          if (c === '"') { const inner = s.slice(opened, i); if (/\$\(/.test(inner) && (inner.match(/\(/g) || []).length !== (inner.match(/\)/g) || []).length) return null; }
          q = '';
        } else if (q === '"' && c === (ps ? '`' : '\\')) i++;
        continue;
      }
      if (/\s/.test(c)) continue;
      if (c === '"' || c === "'") { if (ps && s[i - 1] === '@') return null; q = c; opened = i; start = false; continue; }
      if (c === '#' && startsWord(s[i - 1])) { if (s[i - 1] === '<') return null; comment = true; continue; }
      if (c === (ps ? '`' : '\\')) { i++; start = false; continue; }
      if (c === '{') {
        const word = !ps && depth ? /^\{[^\s{}'"`\\]*\}/.exec(s.slice(i, i + 200)) : null;   // ${x}, {a,b}, find's {}
        if (word) { i += word[0].length - 1; start = false; continue; }
        depth++; start = true;
        continue;
      }
      if (c === '}' && (ps || start)) { if (--depth === 0) return { part: p, at: i }; continue; }
      const word = start ? /^(?:fi|done|esac)(?=\s)/.exec(s.slice(i, i + 5)) : null;
      if (word) i += word[0].length - 1; else start = false;
    }
    if (q) return null;
    if (parts[p].sep === '\n') comment = false;
  }
  return null;
}

// PowerShell: the command whose output a part keeps or drops (`$out = git …`, `[void](git …)`), or ''.
const HELD = new RegExp('^(?:' + CAST + ')*(?:\\$[^\\s=,]+(?:\\s*,\\s*\\$[^\\s=,]+)*\\s*(?:[-+*/%]|\\?\\?)?=(?![=~])\\s*)?(?:' + CAST + ')*@?');
function heldCommand(text) {
  const m = HELD.exec(text), rest = m ? text.slice(m[0].length) : '';
  return m && m[0] && /^(?:[A-Za-z&(]|\.\s|\$\()/.test(rest) ? rest : '';
}

// PowerShell: what stands right behind a body's `param( … )`, or ''.
function afterParam(text) {
  const m = /^(?:\[[^\]]*\]\s*)*param\s*\(/i.exec(text);
  let q = '', depth = 1;
  for (let i = m ? m[0].length : text.length; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return text.slice(i + 1).trim();
  }
  return '';
}

// The command inside a hand-off that only the guards read, or null. `here`: it runs in this shell, or in a child of it
// that starts in the same folder.
const START = /^(?:start-process|saps|start)$/;
const READ_PROGRAM = /^(?:git|gh|bash|sh|zsh|cmd|powershell|pwsh|wsl|taskkill|pkill|killall)$/i;
// Programs that run the command named after their own options, and are not on (or not in the form of) the WRAPPERS list.
const RUNNERS = /^(?:setsid|ionice|chrt|taskset|flock|unbuffer|doas|caffeinate|nohup|nice|time|timeout|stdbuf|sudo|env|command|exec)$/;
function handedOver(rec, tokens, input, tool, block) {
  const program = rec.program;
  if (tool === 'PowerShell') {
    const held = heldCommand(block ? block.head : rec.text);
    if (held) return { inner: held, tool: null, here: true };
    // 2026-12-22 (review of 1.6.5): a command right behind `param(…)` or `return`, and a text piped to iex.
    const goesOn = block ? '' : afterParam(rec.text) || (/^(?:return|throw|exit)\s+(?=\S)/i.test(rec.text) ? rec.text.replace(/^\S+\s+/, '') : '');
    if (goesOn) return { inner: goesOn, tool: null, here: true };
    if (/^(?:iex|invoke-expression)$/.test(program) && tokens.length === 1 && input) return { inner: input, tool: 'PowerShell', here: true, consumed: true };
  } else if (/^(?:if|elif|while|until|!)$/.test(program)) {
    const inner = rec.text.replace(/^\S+\s*/, '');
    return inner ? { inner, tool: null, here: true } : null;
  }
  if (RUNNERS.test(program)) {
    const known = tokens.findIndex((w, i) => i > 0 && READ_PROGRAM.test(programName(w).program));
    return known > 0 ? { inner: tokens.slice(known).map(quoteToken).join(' '), tool: null, here: true } : null;
  }
  if (program === 'find' || /^-\w/.test(program)) {                        // `\;` ends a part: the next one goes on with the expression
    const inner = [];
    let elsewhere = false;
    for (let i = 0; i < tokens.length; i++) {
      if (!/^-(?:exec|execdir|ok|okdir)$/.test(tokens[i])) continue;
      if (/dir$/.test(tokens[i])) elsewhere = true;
      const words = [];
      while (++i < tokens.length && !/^(?:\\?;|\\|\\?\+)$/.test(tokens[i])) words.push(tokens[i]);
      if (words.length) inner.push(words.map(quoteToken).join(' '));
    }
    return inner.length ? { inner: inner.join('\n'), tool: 'Bash', ...(elsewhere ? { cwd: null } : {}) } : null;
  }
  // Git Bash writes cmd's switches with two slashes: `cmd //c "git push"`, `cmd //c "taskkill //IM node.exe"`.
  if (program === 'cmd' && /\s\/\/[ck]\s/i.test(rec.text)) return nestedCommand('cmd', tokens, rec.text.replace(/(\s["']?)\/\/(?=[a-z]+(?:\s|$))/gi, '$1/'), input);
  if (START.test(program)) {
    let file = null;
    const words = [];
    // `-Name:value` is `-Name value`.
    const given = tokens.flatMap((t) => { const m = /^(-[a-z]+):([\s\S]+)$/i.exec(t); return m ? [m[1], m[2]] : [t]; });
    for (let i = 1; i < given.length; i++) {
      const p = /^-([a-z]+)$/i.exec(given[i]);
      const is = (name) => !!p && p[1].length > 1 && name.startsWith(p[1].toLowerCase());
      if (is('filepath')) { file = given[++i]; continue; }
      if (['workingdirectory', 'credential', 'redirectstandardinput', 'redirectstandardoutput', 'redirectstandarderror', 'windowstyle', 'verb', 'environment'].some(is)) { i++; continue; }
      if (['argumentlist', 'args', 'wait', 'nonewwindow', 'passthru', 'loaduserprofile', 'usenewenvironment', 'whatif', 'confirm'].some(is)) continue;
      words.push(...given[i].replace(/`"/g, '"').replace(/^@?\(/, '').replace(/\)$/, '').split(',').map((w) => w.trim()).filter(Boolean));
    }
    if (file) words.unshift(file);
    // cmd's `start "title" /wait git …`: the program is the first word that is one the guards read.
    const known = words.findIndex((w) => READ_PROGRAM.test(programName(w).program));
    const run = known > 0 ? words.slice(known) : words;
    // Its folder is never taken as known: -WorkingDirectory, `/D`, or a splat (`@opts`) can name another one.
    return run.length ? { inner: run.join(' '), tool: null, cwd: null } : null;
  }
  if (program === 'xargs') {
    let i = 1, placed = false;
    while (i < tokens.length && tokens[i].startsWith('-')) {
      if (/^(?:-[IiJ]|--replace)/.test(tokens[i])) placed = true;
      if (XARGS_VALUE.has(tokens[i])) i++;
      i++;
    }
    // xargs adds the words it reads to the command: `echo push | xargs git` is a push. Words nobody can read stay unread.
    if (placed || i >= tokens.length || programName(tokens[i]).program.toLowerCase() !== 'git') return null;
    return { inner: [...tokens.slice(i), ...(input ? tokenize(input, 'Bash') : ['$stdin'])].map(quoteToken).join(' '), tool: null, keepState: true };
  }
  if (rec.git) {
    const a = rec.git.args.map(String), at = (word) => a.findIndex((x) => x.toLowerCase() === word);
    if (rec.git.sub === 'submodule' && at('foreach') >= 0) return { inner: a.slice(at('foreach') + 1).filter((x) => !/^(?:--recursive|-q|--quiet)$/.test(x)).join(' '), tool: 'Bash', cwd: null };
    // The command runs in the repository git itself was sent to (`git -C other rebase --exec …`), not in this folder.
    const cwd = rec.git.certain ? rec.git.cwd : null;
    if (rec.git.sub === 'bisect' && at('run') === 0) return { inner: a.slice(1).map(quoteToken).join(' '), tool: 'Bash', cwd };
    if (rec.git.sub === 'rebase') {
      const run = a.flatMap((x, i) => (/^(?:-[a-z]*x|--exec)$/.test(x) ? [a[i + 1] || ''] : /^--exec=/.test(x) ? [x.slice(7)] : /^-x./.test(x) ? [x.slice(2)] : []));
      if (run.length) return { inner: run.join('\n'), tool: 'Bash', cwd };
    }
  }
  return null;
}

// Each part's whole pipeline as typed (what feeds it and what follows it), by the part's place in `parts`.
function pipelines(parts) {
  const out = [];
  let from = 0;
  parts.forEach((p, i) => {
    const goesOn = p.sep === '|' || (!p.text.trim() && p.sep === '\n' && i > from);
    if (goesOn && i < parts.length - 1) return;
    const line = parts.slice(from, i + 1).map((x) => x.text.trim()).filter(Boolean).join(' | ');
    for (let k = from, before = ''; k <= i; k++) { out[k] = { line, before }; before += (k > from ? ' | ' : '') + parts[k].text.trim(); }
    from = i + 1;
  });
  return out;
}

// ---- the exact reading (guards only) ----
//
// 2026-12-22 (review of 1.6.5): "# don't stop" hid the push on the next line from both guards, since the apostrophe in the
// comment opened a quote, and a command inside `$( … )`, backticks or a PowerShell `( … )` was no command of its own. The
// first reading (splitParts) stays as it is, for every caller. The guards read the command once more here, and
// exactCommand's records only ever add an answer: what this reading misses, or takes for a comment, the first still says.

const PLAIN_LIST = /^(?:[^;&|\n\r#(){}`'"]|'[^'\n]*'|"[^"$`\n]*")*$/;   // a PowerShell ( … ) with no command that ends in it
const HEREDOC = /<<-?[ \t]*(?:\\?([A-Za-z_][\w.-]*)|(["'])([^"'\n]+)\2)/y;
const SHELL_WORD = /[A-Za-z_][\w-]*/y;
const STARTS_AGAIN = /^(?:then|else|elif|do|if|while|until|time)$/;     // Bash: a command follows these words
const BASH_COMMENT = /[\s;&|()<>]/, PS_COMMENT = /[\s;&|()<>{},=\[\]"'+*%!]/;
const isDouble = (c, ps) => c === '"' || (ps && /[\u201C-\u201E]/.test(c || ''));
const isSingle = (c, ps) => c === "'" || (ps && /[\u2018-\u201B]/.test(c || ''));

// The parts of a command, without its comments: { text, typed, heredocs, sep, subs }. In `text` each command inside
// `$( … )`, `<( … )`, backticks or a PowerShell ( … ) stands as a `(?)`, and `subs` holds what is typed in it. One pass;
// what is still open at the end counts as closed there.
function exactParts(s, tool) {
  s = String(s || '');
  const ps = tool === 'PowerShell', n = s.length, parts = [];
  const part = () => ({ text: '', typed: '', heredocs: [], sep: '', subs: [] });
  const code = (sub) => ({ kind: 'code', sub, depth: 0, cases: [], pending: [], start: true });
  const stack = [code(false)];
  let cur = part(), held = null, i = 0, tries = 0, noArith = -1;
  const emit = (t) => { if (!held) cur.text += t; };
  const take = (w, t) => { const seen = s.slice(i, i + w); emit(t === undefined ? seen : t); cur.typed += seen; i += w; };
  const cut = (sep, w) => { cur.sep = sep; parts.push(cur); cur = part(); i += w; };
  const open = (w) => { const sign = s.slice(i, i + w); take(w, ''); if (!held) held = { level: stack.length, from: i, sign }; stack.push(code(true)); };
  const close = () => {
    if (held && stack.length <= held.level) {
      const inner = s.slice(held.from, i), sign = held.sign, plain = ps && sign !== '$(' && PLAIN_LIST.test(inner);
      if (inner.trim()) cur.subs.push(inner);
      held = null;
      emit(plain ? sign + inner + ')' : (ps ? sign : '$(') + '?)');
    }
    take(1, '');
  };
  // `$(( … ))` and `(( … ))`: numbers, where `#` and `<<` mean something else. Enough is kept to read it again as a command.
  const arith = (w) => { stack.push({ kind: 'arith', depth: 0, at: i, text: cur.text, typed: cur.typed, subs: cur.subs.length }); take(w); };
  // `…`: up to the next backtick with no backslash before it; the inner command loses those backslashes.
  const ticks = (inDouble) => {
    let k = i + 1;
    while (k < n && s[k] !== '`') k += s[k] === '\\' ? 2 : 1;
    if (!held) cur.subs.push(s.slice(i + 1, k).replace(inDouble ? /\\([`\\$"])/g : /\\([`\\$])/g, '$1'));
    take(Math.min(k + 1, n) - i, '$(?)');
  };
  // The bodies of the heredocs named on this line. A body whose word is not quoted runs the substitutions in it.
  const heredocs = (f) => {
    for (const h of f.pending.splice(0)) {
      const lines = [];
      while (i < n) {
        const nl = s.indexOf('\n', i), end = nl < 0 ? n : nl, line = s.slice(i, end), bare = line.replace(/^\t+/, '').trimEnd();
        if (f.sub && bare.startsWith(h.word + ')')) { take(line.indexOf(h.word) + h.word.length); break; }
        if (f.sub) take(end + 1 - i); else i = end + 1;
        if (bare === h.word) break;
        lines.push(line);
      }
      if (f.sub) continue;                                                // read when the inner command is
      cur.heredocs.push(lines.join('\n'));
      if (!h.quoted) for (const p of exactParts('"' + lines.join('\n').replace(/"/g, '') + '"', 'Bash')) cur.subs.push(...p.subs);
    }
  };
  for (let turn = 1; i < n; turn++) {
    if (!(turn & 1023)) tick();
    const f = stack[stack.length - 1], c = s[i], isCode = f.kind === 'code', inDouble = f.kind === 'double' || !!f.inDouble;
    // The substitutions, which a double quote, `${ … }` and `$(( … ))` share with plain code.
    if (c === '$' && s[i + 1] === '(') {
      if (!ps && s[i + 2] === '(' && noArith !== i && tries < 64) arith(3); else open(2);
      if (isCode) f.start = false;
      continue;
    }
    if (!ps && c === '$' && s[i + 1] === '{') { stack.push({ kind: 'param', inDouble }); take(2); if (isCode) f.start = false; continue; }
    if (!ps && c === '`') { ticks(inDouble); if (isCode) f.start = false; continue; }
    if (f.kind === 'double') {
      if (f.here ? c === '\n' && isDouble(s[i + 1], ps) && s[i + 2] === '@' : isDouble(c, ps)) { stack.pop(); take(f.here ? 3 : 1, '"'); }
      else if (c === (ps ? '`' : '\\') && i + 1 < n) take(2);
      else take(1, f.here && c === '"' ? '' : c);
      continue;
    }
    if (f.kind === 'param') {
      if (c === '}') { stack.pop(); take(1); }
      else if (c === '\\' && i + 1 < n) take(2);
      else if (c === '"') { stack.push({ kind: 'double' }); take(1); }
      else if (c === "'" && !f.inDouble) { const e = s.indexOf("'", i + 1); take((e < 0 ? n : e + 1) - i); }
      else take(1);
      continue;
    }
    if (f.kind === 'arith') {
      if (c === ')' && !f.depth) {
        stack.pop();
        if (s[i + 1] === ')') { take(2); continue; }
        // `$((cmd) …)` is a command after all: read it again as one.
        tries++; noArith = f.at; i = f.at; cur.typed = f.typed; cur.text = f.text; cur.subs.length = f.subs;
        continue;
      }
      if (c === '(') f.depth++; else if (c === ')') f.depth--;
      if (c === '"') { stack.push({ kind: 'double' }); take(1); } else take(c === '\\' && i + 1 < n ? 2 : 1);
      continue;
    }
    // ---- code ----
    const before = s[i - 1], base = !f.sub;
    if (c === '\n') {
      f.start = true;
      if (f.pending.length) { if (base) i++; else take(1); heredocs(f); if (base) cut('\n', 0); }
      else if (base) cut('\n', 1);
      else take(1);
      continue;
    }
    if (ps && c === '`' && i + 1 < n) {
      const w = s[i + 1] === '\n' ? 2 : s.startsWith('\r\n', i + 1) ? 3 : 0;
      if (w) take(w, ' '); else { take(2); f.start = false; }
      continue;
    }
    if (!ps && c === '\\') { if (s[i + 1] === '\n') take(2, ''); else { take(Math.min(2, n - i)); f.start = false; } continue; }
    if (ps && c === '<' && s[i + 1] === '#' && (before === undefined || PS_COMMENT.test(before))) {
      const e = s.indexOf('#>', i + 2);
      i = e < 0 ? n : e + 2;
      emit(' ');
      continue;
    }
    if (c === '#' && (before === undefined || (ps ? PS_COMMENT : BASH_COMMENT).test(before))) {
      const e = s.indexOf('\n', i), end = e < 0 ? n : e;
      // A `#` right behind a sign or a quote may be part of a word: what runs inside that line is then read too.
      if (ps && before !== undefined && !/[\s;&|(){}]/.test(before) && !held) cur.subs.push(s.slice(i + 1, end));
      i = end;
      continue;
    }
    if (ps && c === '@' && (isDouble(s[i + 1], ps) || isSingle(s[i + 1], ps)) && /^[ \t]*\r?\n/.test(s.slice(i + 2, i + 80))) {
      f.start = false;
      if (isDouble(s[i + 1], ps)) { stack.push({ kind: 'double', here: true }); take(2, '"'); continue; }
      let e = i + 1;
      do e = s.indexOf('\n', e + 1); while (e >= 0 && !(isSingle(s[e + 1], ps) && s[e + 2] === '@'));
      take((e < 0 ? n : e + 3) - i, "'" + s.slice(i + 2, e < 0 ? n : e).replace(/'/g, '') + "'");
      continue;
    }
    if (isSingle(c, ps)) {
      let e = i + 1;
      while (e < n && !isSingle(s[e], ps)) e++;
      take(Math.min(e + 1, n) - i, "'" + s.slice(i + 1, e) + "'");
      f.start = false;
      continue;
    }
    if (!ps && c === '$' && s[i + 1] === "'") {                             // $'it\'s': the only single quote with escapes
      let e = i + 2;
      while (e < n && s[e] !== "'") e += s[e] === '\\' ? 2 : 1;
      take(Math.min(e + 1, n) - i, '$(?)');
      f.start = false;
      continue;
    }
    if (isDouble(c, ps)) { stack.push({ kind: 'double' }); take(1, '"'); f.start = false; continue; }
    if ((ps ? c === '@' : c === '<' || c === '>') && s[i + 1] === '(') { open(2); f.start = false; continue; }
    if (c === '(') {
      if (ps) { open(1); f.start = false; } else if (f.start && s[i + 1] === '(' && noArith !== i && tries < 64) { arith(2); f.start = false; } else { f.depth++; f.start = true; take(1); }
      continue;
    }
    if (c === ')') {
      const pattern = f.cases[f.cases.length - 1];                          // `case x in a) git …`, `(a) git …`
      if (f.depth && f.depth !== pattern) f.depth--; else if (pattern === undefined || f.depth !== pattern) { if (f.sub) { stack.pop(); close(); } else take(1); continue; }
      if (f.depth !== pattern) { f.start = false; take(1); continue; }
      f.start = true;
      if (base) cut(';', 1); else take(1);
      continue;
    }
    if (!ps && c === '<' && s[i + 1] === '<') {
      HEREDOC.lastIndex = i;
      const m = s[i + 2] === '<' ? null : HEREDOC.exec(s);
      if (m) f.pending.push({ word: m[1] || m[3], quoted: !m[1] || m[0].includes('\\') });
      take(m ? m[0].length : s[i + 2] === '<' ? 3 : 2);
      continue;
    }
    const two = s.slice(i, i + 2), one = c === ';' || c === '|' || (c === '&' && before !== '>' && s[i + 1] !== '>' && !(ps && f.start));
    const sep = two === '&&' || two === '||' ? two : one ? c : '';
    if (sep) { f.start = true; if (base) cut(sep, sep.length); else take(sep.length); continue; }
    if (!ps && f.start && /[A-Za-z_]/.test(c)) {
      SHELL_WORD.lastIndex = i;
      const word = SHELL_WORD.exec(s)[0], alone = /[\s;&|()<>]/.test(s[i + word.length] || ' ');
      if (alone && word === 'case') f.cases.push(f.depth);
      if (alone && word === 'esac') f.cases.pop();
      f.start = alone && STARTS_AGAIN.test(word);
      take(word.length);
      continue;
    }
    if (c === '{') f.start = true; else if (!/[\s!]/.test(c)) f.start = false;
    take(1);
  }
  if (held) { const sign = held.sign; cur.subs.push(s.slice(held.from)); held = null; emit((ps ? sign : '$(') + '?)'); }
  parts.push(cur);
  return parts;
}

// How far the guards follow a command: hand-offs (`bash -c`, ssh, …), bodies (functions, script blocks) and substitutions,
// each counted on its own. 2026-12-22 (review of 1.6.5): one counter of 4 held the first two together and dropped what stood
// deeper, so a push four blocks deep passed. Past a limit nothing is dropped: the guarded words in it count as unreadable.
const HANDOFFS = 8, BODIES = 64, INSIDE = 8;

// The guards' clock (`until`, a time in ms). The host stops a slow hook and then runs the command, so a reading that takes
// too long ends in an error here, and the guard answers by the words the command holds.
// 2026-12-23: one clock owns that time, this file's: a guard takes its `until` from readBy(ms) and compares through
// inTime(until). `late` marks the error of a command too long to read, whose text was then not read to its end.
let clock = 0;
const tooLong = (why) => Object.assign(new Error(why), { late: true });
function readBy(ms) { return Date.now() + ms; }
function inTime(until) { if (until && Date.now() > until) throw tooLong('it is too long to read in time'); }
function tick() { inTime(clock); }

// A command inside a substitution: it starts in this folder. In PowerShell it runs in this session, so a folder change in
// it leaves the folder unknown; in Bash it runs in a child. Deeper than INSIDE it is not read: with a guarded word it
// counts as a git command nobody can read.
function walkInside(inner, state, opts, out, depth) {
  const deep = (opts.deep || 0) + 1, ps = opts.tool === 'PowerShell', from = out.length;
  if (deep > INSIDE && !/git|\bgh\b|push|commit/i.test(inner) && !guardedWords(inner).size) return;
  const child = childOf(state, { stack: [...state.stack], body: true });
  walk(deep > INSIDE ? 'git $(?)' : inner, child, { ...opts, deep, fed: '' }, out, depth);
  for (let k = from; k < out.length; k++) out[k].inner = true;
  if (ps && child.moved) loseFolder(state, child);
  if (ps && child.gitTaint) state.gitTaint = true;
}
// What these run can change this folder, and nothing here can read a file or a value: the folder is not known after them.
const RUNS_TEXT = /^(?:eval|iex|invoke-expression)$/, RUNS_FILE = /^(?:source|\.)$/;
// 2026-12-22 (review of 1.6.5): but the files everybody loads to set up a tool do not change the folder. Only these, by
// their usual path: a venv's activate, conda's, and nvm.sh. Any other file still leaves the folder unknown, and so does one
// of these when the command names it anywhere else (it may have written it), a test for it aside.
const FOLDERS = '(?:[\\w.~$:-]+[\\\\/]|\\$\\{\\w+\\}[\\\\/]|[\\\\/])*';
const ACTIVATION = new RegExp('^' + FOLDERS + '(?:\\.?(?:venv|env|virtualenv)|(?:mini|ana)conda3?|mini(?:forge|mamba)3?|mambaforge)[\\\\/](?:bin[\\\\/]activate|scripts[\\\\/]activate(?:\\.ps1)?)$', 'i');
const NVM = /^(?:~|\$HOME|\$\{HOME\})[\\/]\.nvm[\\/]nvm\.sh$|^(?:\$NVM_DIR|\$\{NVM_DIR\})[\\/]nvm\.sh$/;
const NVM_HOME = /^(?:~|\$HOME|\$\{HOME\})[\\/]\.nvm$/;
function activates(file, opts, vars) {
  if (!ACTIVATION.test(file) && !(NVM.test(file) && (vars.get('NVM_DIR') || []).every((v) => NVM_HOME.test(v)))) return false;
  const rest = opts.whole.replace(/\[{1,2}\s+(?:-[a-z]\s+)?["']?[^\s"'\]]+["']?\s+\]{1,2}|\btest\s+-[a-z]\s+\S+/g, ' ');
  return rest.split(file.replace(/^.*?([^\\/]+[\\/][^\\/]+)$/, '$1')).length <= 2;
}

// ---- a program nobody can name (the exact reading) ----
//
// 2026-12-22 (review of 1.6.5): `"$GIT" push`, a function that runs `"$@"`, `… | iex`. Where the program is only known when
// the command runs, a git or gh word after it is read as the command, and otherwise a guarded word behind it is unreadable.
// `?)` or `?` is what is left of a substitution without quotes, and `&` alone starts a PowerShell `( … )`.
const NO_NAME = (program) => /\$|\?\)|^[?&]$|`/.test(program);
const GIVEN = /^(?:\$(?:[@*1-9]|\{[@*1-9][^}]*\}|args(?:\[\d+\])?)|@args)$/i;   // a function's own arguments
const PRINTS = /^(?:echo|printf|write-output|write-host|test|\[|\[\[|shift|local|return|exit)$/;
const NAMED = /^(?:git|gh|bash|sh|zsh|cmd|powershell|pwsh)$/i;
// The two words that say what the command does, options and git's own `-C dir` left out.
function firstWords(args) {
  const words = [];
  for (let i = 0; i < args.length && words.length < 2; i++) { if (/^-[Cc]$/.test(args[i])) i++; else if (!args[i].startsWith('-')) words.push(args[i].toLowerCase()); }
  return words;
}
// `typed`: the words behind the program as typed, for a program whose value cannot be read (its text stands before them).
function unnamedWords(rec, part, vars, typed) {
  if (rec.program === '&') return guardedWords(rec.raw);
  const found = new Set(), all = [];
  for (const a of (rec.program === UNREADABLE ? typed : rec.args).map(String)) { const v = all.length < 8 && wordValues(a, vars); if (v) all.push(...v.flatMap((x) => tokenize(x))); else all.push(a); }
  const [one = '', two = ''] = firstWords(all);
  if (/^(?:push|send-pack|http-push)$/.test(one)) found.add('push');
  if (one === 'commit') found.add('commit');
  if (one === 'pr' && two === 'merge') found.add('merge');
  if (/^releases?$/.test(one) && two) found.add('release');
  if (/^(?:un)?publish$/.test(one)) found.add('publish');
  if (/^(?:delete|destroy|prune)$/.test(one) || (one === 'reset' && all.includes('--hard')) || (/^(?:system|volume|namespace)$/.test(one) && /^(?:prune|rm)$/.test(two))) found.add('destroy');
  all.forEach((a, i) => { if (/^(?:-[a-z]*c|\/c|-command)$/i.test(a) && /\s/.test(all[i + 1] || '')) for (const w of guardedWords(all[i + 1])) found.add(w); });
  // The program is what a substitution prints: its own text is all there is to go by.
  if (rec.program.includes('?')) for (const w of guardedWords((part.subs || []).join('\n'))) found.add(w);
  return found;
}
// The words behind such a program that are a command of their own: from git, gh or a shell on.
function namedWithin(tokens) {
  const at = tokens.findIndex((w, i) => i > 0 && NAMED.test(programName(w).program));
  return at > 0 ? { inner: tokens.slice(at).map(quoteToken).join(' '), tool: null, here: true } : null;
}
// A call of this command's own function that runs what it is given: `run git push origin main`.
function calledWith(tokens) {
  let from = 1;
  while (from < tokens.length && /^(?:-.*|[\d.]+[smh]?)$/.test(tokens[from])) from++;
  if (from >= tokens.length) return null;
  const rest = (k) => tokens.slice(k).map(quoteToken).join(' ');
  const git = PRINTS.test(programName(tokens[from]).program.toLowerCase()) ? -1 : tokens.findIndex((w, i) => i > from && NAMED.test(programName(w).program));
  return { inner: rest(from) + (git > 0 ? '\n' + rest(git) : ''), tool: null, here: true };
}

// ---------------------------------------------------------------------------
// Whole-command walk
// ---------------------------------------------------------------------------

const DIR_CHANGE = /^(?:cd|chdir|sl|set-location|pushd|push-location|popd|pop-location)$/;

// `near`: the folders this command stood in, or may stand in, since the last one that is certain (the last one last). Used
// only while `cwd` is null: a guard then judges a write or a commit against each of them.
function remember(state, ...dirs) {
  for (const d of dirs) if (d) state.near = [...state.near.filter((x) => x !== d), d].slice(-6);
}
function childOf(state, extra) {
  return { cwd: state.cwd, near: state.near, stack: [], blocks: [], gitTaint: state.gitTaint, functions: state.functions, body: false, moved: false, ...extra };
}

function changeDirectory(program, tokens, state, opts) {
  remember(state, state.cwd);
  if (program === 'popd' || program === 'pop-location') {
    state.cwd = state.stack.length ? state.stack.pop() : null;
    return;
  }
  const targets = [];
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (/^-(?:path|literalpath)$/i.test(t)) { targets.push(tokens[++i]); continue; }
    if (/^-(?:stackname)$/i.test(t)) { i++; continue; }
    if (/^-(?:passthru|[LPe@])$/i.test(t) || t === '--') continue;
    targets.push(t);
  }
  const next = targets.length === 1 && targets[0] !== '-' ? shellPath(targets[0], state.cwd, opts) : null;
  if (program === 'pushd' || program === 'push-location') state.stack.push(state.cwd);
  if (next) state.near = [];
  else if (state.cwd === null && targets.length === 1) remember(state, ...state.near.map((d) => shellPath(targets[0], d, opts)));
  state.cwd = next;
}

// ---- the bodies of functions and script blocks (guards only, see openedBlock) ----

// from: the child whose folder change is the reason.
function loseFolder(state, from = null) {
  remember(state, state.cwd, ...(from ? [...from.near, from.cwd] : []));
  state.cwd = null; state.moved = true;
}

// Walks the body that opens in parts[index] in a state of its own and takes it out of `parts` (and `lines`), so the walk
// goes on with what stands after it. True when a pipe goes on right behind the body.
function walkBody(block, parts, lines, index, state, opts, out, depth) {
  const end = blockEnd(parts, index, block.at, opts.tool), last = end ? end.part : parts.length - 1;
  // (The substitutions of the first part are read already, with the part the body opens in.)
  const body = parts.slice(index, last + 1).map((p, k) => ({ ...p, typed: undefined, subs: k ? p.subs : undefined, text: p.text.slice(k ? 0 : block.at + 1, end && index + k === last ? end.at : undefined) }));
  const rest = end ? [{ text: parts[last].text.slice(end.at + 1), heredocs: [], sep: parts[last].sep }] : [];
  const pipes = !!end && !rest[0].text.trim() && rest[0].sep === '|';
  if (pipes) rest[0].feeds = true;
  if (end) body[body.length - 1].sep = '';
  parts.splice(index + 1, last - index, ...rest);
  lines.splice(index + 1, last - index, ...rest.map(() => lines[last]));
  const child = childOf(state, { body: true });
  if (block.lost) loseFolder(child);
  child.moved = false;
  const from = out.length;
  walkParts(body, child, { ...opts, bodies: (opts.bodies || 0) + 1 }, out, depth, '', body.slice(0, 1));
  if (child.gitTaint) state.gitTaint = true;
  if (block.name) {
    const all = state.functions, key = block.name.toLowerCase(), records = out.slice(from);
    if (!all.names.has(key)) {
      const one = { used: new RegExp('(?<![\\w-])' + block.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])', 'i'), list: [], runs: false };
      const word = (/[\w-]+/.exec(key) || [''])[0];
      all.names.set(key, one);
      if (all.byWord.has(word)) all.byWord.get(word).push(one); else all.byWord.set(word, [one]);
    }
    const one = all.names.get(key);
    one.list.push({ cwd: state.cwd, records, done: new Set() });
    // It runs what it is given: `"$@"`, `sudo "$@"`, `& $args`, or a parameter of its own as the program.
    if (records.some((r) => r.unnamed || (RUNNERS.test(r.program) && r.tokens.some((t) => GIVEN.test(t))))) one.runs = true;
    if (child.moved) all.moving = true;
  } else if (child.moved && !block.away) loseFolder(state, child);
  return pipes;
}

// A part that names a function of this command may run it: what the function does then happens in the folder of this
// part, and when any function changes the folder, the folder after it is not known. Text for git, gh or a print is no use.
function functionsUsed(raw, rec, state) {
  const all = state.functions;
  if (!all.names.size || ((rec.git || rec.gh || /^(?:echo|printf|write-output|write-host)$/.test(rec.program)) && !/[`(]/.test(raw))) return;
  // Looked up by the words of the part: one search per function and part took 37 s for 100,000 characters of functions.
  for (const word of new Set(['', ...(raw.toLowerCase().match(/[\w-]+/g) || [])])) for (const one of all.byWord.get(word) || []) {
    if (!one.used.test(raw)) continue;
    if (all.moving) loseFolder(state);
    for (const f of one.list) {
      tick();
      if ((f.cwd === state.cwd && !all.moving) || f.done.has(state.cwd)) continue;
      f.done.add(state.cwd);
      const here = state.cwd ? [state.cwd] : state.near;
      for (const r of f.records) {
        if (r.remote) continue;
        const near = [...new Set([...here, ...(r.near || []), r.cwd].filter(Boolean))].slice(-6);
        // (git -C elsewhere: its folder does not follow this part's.)
        const own = r.git && (r.git.cwd !== r.cwd || (r.cwd === null && !r.git.near.length));
        if (r.git) Object.assign(r.git, { near: own ? [...r.git.near, r.git.cwd].filter(Boolean) : near, cwd: null, certain: false, why: r.git.why || 'it stands in a function that is used from another folder' });
        Object.assign(r, { near, cwd: null, certain: false });
      }
    }
  }
}

// What a part sends down a pipe to the next one: its heredoc/here-string body,
// the words echo/printf print, or (cat/tee with no file) the input it read.
function pipedText(rec, here, input, opts) {
  if (here) return here;
  // PowerShell: a text on its own is what the pipe carries, as in `'git push origin main' | iex` (the guards only).
  if (opts.guard && opts.tool === 'PowerShell' && rec.tokens.length === 1 && /^["'$]/.test(rec.text)) return (wordValues(rec.tokens[0], rec.vars) || [rec.tokens[0]]).join('\n');
  if (/^(?:echo|printf)$/.test(rec.program)) {
    const words = [...rec.args];
    while (words.length && /^-[neE]+$/.test(words[0])) words.shift();
    return words.join(' ');
  }
  if (/^(?:cat|tee)$/.test(rec.program) && !rec.args.some((a) => !String(a).startsWith('-'))) return input;
  return '';
}

// Records carry `remote` (the ssh host, '' when the command runs on this machine)
// and `stdin` (heredoc, here-string or piped text the program reads, when known).
function walk(text, state, opts, out, depth, stdin = '') {
  walkParts(opts.exact ? exactParts(text, opts.tool) : opts.guard ? joinLines(splitParts(text, opts.tool, true), opts.tool) : splitParts(text, opts.tool), state, opts, out, depth, stdin);
}
// `unread`: the parts whose variables are not read yet (of a body only its first one: the others were read with the
// command it stands in).
function walkParts(parts, state, opts, out, depth, stdin, unread = parts) {
  let piped = '';
  let producers = [];   // the parts before this one in the same pipeline, as { program, args, raw }
  const vars = opts.guard ? readVariables(unread, opts.vars, opts.tool, unread !== parts) : null;
  const lines = opts.guard ? pipelines(parts) : [];
  // Read by going over it; the levels above are not copied for each body.
  const own = opts.guard ? [...new Set(lines.map((l) => l.line))] : [];
  const level = opts.guard ? { *[Symbol.iterator]() { yield* opts.level; yield* own; } } : [];
  for (const [index, part] of parts.entries()) {
    tick();
    const raw = part.text.trim();
    const fromPipe = piped;
    const before = producers;
    piped = '';
    producers = [];
    // 2026-12-12 (re-check of PR 109, N11): a pipe at the end of a line continues the pipeline on the next line
    // (`echo x |` newline `npx prettier > a.js`): the empty part between them keeps what the pipe carries.
    // 2026-12-22 (review of 1.6.5): the same for what is left of a part behind a body: `npx prettier a.js | ForEach-Object
    // { $_ } | Out-File a.js` was refused as text typed by hand, since the body cut the pipe.
    if (!raw && (part.sep === '\n' || part.feeds)) { piped = fromPipe; producers = before; continue; }
    if (!raw) continue;
    const u = unwrapSegment(raw);
    for (let n = 0; n < u.opened; n++) state.blocks.push(state.cwd);
    const typed = tokenize(u.text, opts.tool);
    if (GIT_ENV_ASSIGN.test(u.text)) state.gitTaint = true;
    const fedBy = (line) => (opts.fed && line ? opts.fed + ' | ' + line : opts.fed || line);
    const inside = !opts.guard ? opts : { ...opts, vars, level, fed: fedBy(lines[index].before) };
    let block = null, first = null;
    const late = [];                                    // what runs inside this part comes right after it in the list
    if (opts.exact) for (const inner of part.subs || []) walkInside(inner, state, inside, late, depth);
    // PowerShell runs a variable as a program only behind `&` or `.`: `if ($msg)` runs nothing.
    const calls = opts.tool !== 'PowerShell' || /(?:^|[{(;]\s*)[&.]\s*["']?[$(]/.test(raw);
    const forms = opts.guard && !(opts.exact && /^\$/.test(typed[0] || '') && !calls);
    // One record as typed; for the guards one for each command line it can stand for (readableForms).
    for (const tokens of !typed.length ? [] : forms ? readableForms(typed, vars) : [typed]) {
      const { program, args } = programName(tokens[0], tokens.slice(1));
      const words = inputWords(tokens);
      const here = [...part.heredocs, ...words.strings].join('\n');
      const input = here || fromPipe || stdin;
      const cwd = u.chdir ? null : state.cwd;
      const rec = {
        raw, text: u.text, tokens, env: u.env, program: program.toLowerCase(), args,
        cwd, certain: cwd !== null, nested: depth > 0, remote: opts.remote || '',
        opaque: u.opaque || (OPAQUE_TEXT.test(u.text) ? 'unparsed substitution or wrapper' : ''),
      };
      if (input) rec.stdin = input;
      // 2026-12-12 (re-check of PR 109, N9): input typed into the command itself (a heredoc or a here-string), as
      // opposed to a pipe from another program.
      if (here) rec.here = true;
      // 2026-12-12 (owner, PR 1 live try): what feeds this part through a pipe, so policy-guard can tell a tool's
      // output (`npx gen | Out-File x`) from text typed by hand (`'x' | Set-Content x`).
      if (before.length) rec.pipeFrom = before;
      // For the guards: the whole pipeline this part stands in (with what feeds a hand-off), every pipeline of the
      // command so far, and the values the command gives its variables.
      if (opts.guard) Object.assign(rec, { pipeline: fedBy(lines[index].line), level, vars, nested: depth > 0 || !!opts.bodies });
      if (opts.guard && cwd === null) rec.near = u.chdir || opts.remote ? [] : state.near;
      if (opts.exact) rec.typed = (part.typed === undefined ? part.text : part.typed).trim();
      if (rec.program === 'git') rec.git = gitInvocation(tokens, rec, state, opts);
      else if (rec.program === 'gh') rec.gh = ghInvocation(tokens);
      out.push(rec);
      if (DIR_CHANGE.test(rec.program)) {
        changeDirectory(rec.program, tokens, state, opts);
        if (state.body && state.cwd !== cwd) loseFolder(state);
      }
      if (part.sep === '|') {
        if (clock && before.length > 400) throw tooLong('its pipe is too long to read');
        piped = pipedText(rec, here, input, opts);
        producers = [...before, { program: rec.program, args: rec.args, raw: rec.raw, stdin: !!rec.stdin, here: !!here, ...(opts.exact ? { subs: part.subs || [] } : {}) }];
      }
      let nested = null;
      if (opts.guard || depth < 4) {
        if (opts.guard && !first) { first = rec; block = openedBlock(rec, part.text, opts.tool); }
        nested = (opts.guard && handedOver(rec, words.rest, input, opts.tool, block)) || nestedCommand(rec.program, words.rest, u.text, input);
        if (!nested && rec.git && rec.git.shell) nested = { inner: rec.git.shell, tool: 'Bash', cwd: null };
      }
      const runsText = opts.exact && RUNS_TEXT.test(rec.program);
      if (runsText && nested) nested.here = true;
      // What cannot be read for certain: the guarded words in it stand on the record, and the guards refuse or ask.
      const unreadable = [];
      if (opts.exact) {
        if (calls && NO_NAME(rec.program)) {
          rec.unnamed = true;
          unreadable.push(...unnamedWords(rec, part, vars, typed.slice(1)));
          nested = nested || namedWithin(words.rest);
        }
        const own = state.functions.names.get(rec.program);
        if (own && own.runs) nested = nested || calledWith(words.rest);
        const fed = runsText ? words.rest.length === 1 && (!input || /^\s*["']?(?:[$`]|\(\?\))/.test(input)) : SHELLS.test(rec.program) && !input && shellReadsInput(words.rest);
        if (fed && before.length) unreadable.push(...guardedWords([lines[index].before, ...before.flatMap((b) => b.subs || [])].join('\n')));
      }
      if (nested && opts.guard && depth >= HANDOFFS) { unreadable.push(...guardedWords(nested.inner)); nested = null; }
      if (nested) {
        if (nested.keepState) walk(nested.inner, state, inside, out, depth + 1);
        else {
          const away = nested.remote || opts.remote;
          const child = nested.cwd !== null ? childOf(state, { cwd: nested.cwd || state.cwd, stack: [...state.stack], body: !!nested.here })
            : childOf(state, { cwd: null, gitTaint: !nested.remote && state.gitTaint });
          if (nested.cwd === null) { if (away) child.near = []; else remember(child, state.cwd); }
          walk(nested.inner, child, { ...inside, tool: nested.tool || opts.tool, remote: away || '' }, out, depth + 1,
            nested.consumed ? '' : input);
          if (nested.here && child.moved) loseFolder(state, child);
          if (nested.here && child.gitTaint) state.gitTaint = true;
        }
      }
      if (block && (opts.bodies || 0) >= BODIES) { unreadable.push(...guardedWords(part.text)); block = null; }
      if (unreadable.length) rec.unreadable = [...new Set(unreadable)];
      const loads = RUNS_FILE.test(tokens[0]) && !activates(tokens[1] || '', opts, vars || new Map());
      if (opts.exact && (loads || (runsText && (!nested || /[$`(]/.test(nested.inner))))) loseFolder(state);
    }
    for (const rec of late) out.push(rec);
    if (block && walkBody(block, parts, lines, index, state, inside, out, depth)) {
      piped = '';
      producers = [...before, { program: first.program, args: first.args, raw: first.raw, stdin: !!first.stdin, here: !!first.here }];
    }
    if (opts.guard && first && !(block && block.name)) functionsUsed(raw, first, state);
    // Leaving a block in which the directory changed: bash subshells restore it,
    // PowerShell blocks keep it. Do not guess which — the cwd becomes unknown.
    // (A body that opened here has taken its closing brace with it.)
    for (let n = 0; n < (block ? 0 : u.closed); n++) {
      if (!state.blocks.length) break;
      const was = state.blocks.pop();
      if (was !== state.cwd) { remember(state, state.cwd, was); state.cwd = null; }
    }
  }
}

// parseCommand(cmd, { cwd, tool: 'Bash'|'PowerShell', home, tmp, platform?, resolveAlias? }) → segment records:
// { raw, text, tokens, env, program, args, cwd|null, certain, nested, remote, stdin?, here?, pipeFrom?, opaque,
//   git?: { sub, args, cwd|null, certain, why, config, configArgs, shell }, gh?: { command, sub, args, repo } }
// platform: whose path rules apply, 'win32' or another process.platform value (default: this machine's).
// resolveAlias(word, dir) → the saved `alias.<word>` text or '' (the caller may run git).
// guard: true (policy-guard and precommit-guard, 1.6.5) also reads hidden commands (above): git gets `unread` (a
// subcommand that cannot be read), and each record gets `pipeline`, `level` and `vars`, a record with no known folder
// `near`, and one that holds what could not be read `unreadable` (the names of guardedWords).
// until: a time in ms; a reading that is not done by then ends in an error.
function parseCommand(cmd, o = {}) {
  const was = clock;
  clock = o.until || 0;
  try { return readCommand(cmd, o); } finally { clock = was; }
}
function readCommand(cmd, o) {
  const opts = { tool: o.tool === 'Bash' ? 'Bash' : 'PowerShell', home: o.home || '', tmp: o.tmp || '', remote: '',
    platform: o.platform || '', resolveAlias: typeof o.resolveAlias === 'function' ? o.resolveAlias : null,
    guard: o.guard === true, exact: o.guard === true && o.exact === true, whole: String(cmd || ''), vars: new Map(), level: [], fed: '', start: null };
  const host = onWindows(opts) ? path.win32 : path.posix;
  const state = { cwd: o.cwd ? host.resolve(String(o.cwd)) : null, near: [], stack: [], blocks: [], gitTaint: false, functions: { names: new Map(), byWord: new Map(), moving: false } };
  opts.start = state.cwd;
  const out = [];
  walk(String(cmd || ''), state, opts, out, 0);
  return out;
}

/**
 * The exact reading of a command, for the two guards: every record of it, in order; `seen` marks one that `first` (the
 * records of parseCommand with `guard`) holds too, so it is judged already. `inner`: it runs inside the part before it.
 * 2026-12-22: it runs on every command. It left early when the text had no `#`, backtick or bracket, so an apostrophe in a
 * PowerShell @'…'@, in \' or in $'…', and a command split over two lines, hid a push from the first reading and from this.
 */
function exactCommand(cmd, o, first) {
  const known = new Map();
  for (const r of first) { if (!known.has(r.raw)) known.set(r.raw, []); known.get(r.raw).push(r); }
  // A commit is the same only with as many words: a quote inside `"$( … )"` can hide a file name from the first reading.
  const same = (a, b) => a.program === b.program && a.cwd === b.cwd && a.remote === b.remote && !a.git === !b.git
    && (!a.git || (a.git.sub === b.git.sub && a.git.cwd === b.git.cwd && a.git.certain === b.git.certain && (!/^(?:commit|add|stage)$/.test(a.git.sub) || a.tokens.length === b.tokens.length)));
  const out = parseCommand(cmd, { ...o, guard: true, exact: true });
  for (const rec of out) rec.seen = (known.get(rec.typed) || []).some((r) => same(r, rec));
  return out;
}

// Over-inclusive text detector: which guarded actions might this command
// perform? A hit with no parsed invocation is only text (an echo, a PR body)
// when the command has nothing opaque; otherwise the guard's ON_UNKNOWN applies.
function tripwire(cmd) {
  const t = String(cmd || '');
  const hits = new Set();
  // The word stands after its program on the same line. (Two searches a line: as one regular expression a long line with
  // the program in it many times took as many steps as its length squared.)
  const then = (program, word) => {
    for (let m; (m = program.exec(t));) {
      const from = program.lastIndex, nl = t.indexOf('\n', from), end = nl < 0 ? t.length : nl;
      if (word.test(t.slice(from - 1, end))) return true;
      program.lastIndex = Math.max(from, end - 12);           // a program right before the line break counts for the next line
    }
    return false;
  };
  const git = () => /\bgit(?:\.exe|\.cmd|\.bat)?["']?\s/gi, gh = () => /\bgh(?:\.exe)?["']?\s/gi;
  if (then(git(), /\bcommit\b/i)) hits.add('commit');
  if (then(git(), /\bpush\b/i)) hits.add('push');
  if (then(gh(), /\bmerges?\b/i)) hits.add('gh-merge');
  if (then(gh(), /\breleases?\b/i)) hits.add('gh-release');
  if (then(/\b(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe|\.ps1)?["']?\s/gi, /\b(?:un)?publish\b/i) || then(/\bnuget\b/gi, /\bpush\b/i)) hits.add('publish');
  if (/(?:^|[\s;&|({"'])(?:rm|rmdir|rd|del|erase|ri|Remove-Item|rimraf)(?:\.exe)?["']?\s/i.test(t)) hits.add('delete');
  return hits;
}

function opaque(cmd) { return OPAQUE_TEXT.test(String(cmd || '')); }

module.exports = { splitSegments, tokenize, normalize, programName, shellPath, parseCommand, exactCommand, readBy, inTime, guardedWords, namesGit, tripwire, opaque, wordValues, redirectWords, withoutRedirects };
