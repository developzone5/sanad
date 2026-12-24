/*
 * transcript-scan.js — shared transcript + shell-command analysis for the hooks.
 *
 * Used by stop-gate.js (Stop) and policy-guard.js (PreToolUse: push gate).
 *
 * Everything here is deterministic and fail-open: a torn transcript line, an
 * unreadable file, or an odd command shape degrades toward "nothing found",
 * never toward a throw that could brick a hook.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { invalidVerificationTarget, nativeVerificationTarget, verificationTarget } = require('./verification-target.cjs');
// The hooks' process, when there is one (a test sandbox may have none).
const proc = typeof process === 'object' && process ? process : null;

// ---------------------------------------------------------------------------
// What counts as code
// ---------------------------------------------------------------------------

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

// 2026-11-18: WHAT is code is one rule shared with the push guard (lib/code-paths.cjs): every file but plain
// prose. The old list of extensions, and the exemption of any folder named specs, memory or .claude, let an
// edit of index.html, nginx.conf or data/seed.json pass unseen after the review.
const { isProsePath, isCodePath: isCodeFile, collapseDots, inTempWorkTree, TEMP_DIR, POSIX_TEMP, stripQuotes } = require('./code-paths.cjs');
// Paths that never oblige a verify, for isContentPath (the note check's wider rule): Claude's and Codex's own
// config, memory, scratch, specs, vendored/VCS-internal trees, device files. The temp folder
// (the session scratchpad lives in it) is named literally or by its variable.
const EXEMPT =/((^|[/\\])\.claude([/\\]|$)|(^|[/\\])\.codex([/\\]|$)|[/\\]memory[/\\]|[/\\]specs[/\\]|[/\\]node_modules[/\\]|[/\\]\.git[/\\]|^\$\{?(?:TEMP|TMP|TMPDIR)\}?[/\\]|^\$env:(?:TEMP|TMP)[/\\]|^%(?:TEMP|TMP)%[/\\]|^\/dev\/|^\/proc\/)/i;
// The temp folder is exempt only outside a git work tree (see code-paths.cjs). On Windows /tmp and /var/folders are
// Git Bash spellings and stay exempt, as before; on Linux and macOS they are the temp folder (TEMP_DIR).
const exempt = (p) => EXEMPT.test(p) || ((!proc || proc.platform === 'win32') && POSIX_TEMP.test(p));

// A relative name written by a shell command lands in the folder that command is
// in (its `cd`, else the tool's folder). Judge it there: `cd <scratchpad> && sed -i
// … find.sql` writes the scratchpad, not the project (2026-11-08). Unknown folder or
// an unexpanded variable: the name is judged as written (conservative).
function inFolder(p, base) {
  const s = stripQuotes(p);
  if (!base || !s || /^(?:[A-Za-z]:[\\/]|[\\/~$%<])/.test(s)) return s;
  return String(base).replace(/[\\/]+$/, '') + '/' + s;
}

// The file rule is code-paths.cjs's (the same one the push guard uses).
const isCodePath = isCodeFile;
// A name read out of a shell command's words (not a file the Edit tool names): the words of a command are
// many things (`s/a/b/`, a folder, a branch), so such a name counts only when it looks like a file: an
// extension, or a well-known extensionless build file (2026-11-18).
const BUILD_NAMES = /(?:^|[/\\])(?:Makefile|GNUmakefile|Dockerfile[^/\\]*|Jenkinsfile|Procfile|Gemfile|Rakefile|Vagrantfile|Brewfile|Podfile|Fastfile|BUILD|WORKSPACE)$/i;
function isCodeToken(p) {
  const s = stripQuotes(p).replace(/[),;]+$/, '');
  return isCodeFile(s) && (/\.[A-Za-z0-9_-]+$/.test(s.replace(/\\/g, '/').split('/').pop()) || BUILD_NAMES.test(s));
}

// ---------------------------------------------------------------------------
// Shell command shape
// ---------------------------------------------------------------------------

// One command grammar for every hook: segment splitting and tokenizing live in
// shell-command.cjs (quote- and heredoc-aware); re-exported here unchanged.
const shellCommand = require('./shell-command.cjs');
const { parseCommand, shellPath } = shellCommand;
// The same command is split and tokenized many times while it is judged; a whole session has tens of
// thousands of commands (2026-11-12: the first read of a 449 MB session spent seconds here). Each
// caller gets its own copy, so the remembered answer cannot be changed.
function remembered(fn) {
  const seen = new Map();
  return (s) => {
    const key = String(s == null ? '' : s);
    let v = seen.get(key);
    if (!v) { v = fn(key); if (seen.size >= 4000) seen.clear(); seen.set(key, v); }
    return v.slice();
  };
}
const splitSegments = remembered(shellCommand.splitSegments);
const tokenize = remembered(shellCommand.tokenize);

// A verify command: build, test, lint or typecheck. Starting a server or an
// arbitrary helper script is not verification. Matched at the START (after env-var
// prefixes / benign wrappers), never as a free substring — so `git commit -m
// "fix go test"` or `echo run pytest` never spoof a verify.
// 2026-11-20: a name must be a whole word (END): `vitest-ish`, `pytest-foo`, `make tests`, `docker buildx` were
// credited as verification, with or without an `X=` prefix before them.
const END = '(?![\\w-])';
const VERIFY_BODY =
  'dotnet\\s+(build|test|publish)' + END + '|' +
  '(npm|pnpm|yarn|bun)\\s+(test' + END + '|build' + END + '|run\\s+(build|test|typecheck|check|lint)(?:[\\s:]|$))|' +
  'npx\\s+(vitest|jest|playwright\\s+test|tsc|mocha|eslint)' + END + '|' +
  'deno\\s+(test|check)' + END + '|node\\s+--(check|test)\\b|' +
  'pytest' + END + '|python3?\\s+-m\\s+(pytest|unittest)' + END + '|' +
  'go\\s+(test|build|vet)' + END + '|cargo\\s+(test|build|check|clippy)' + END + '|' +
  'mvn' + END + '|gradlew?' + END + '|make\\s+(test|check|build)' + END + '|' +
  'mix\\s+(test|compile)' + END + '|swift\\s+(test|build)' + END + '|flutter\\s+(test|build)' + END + '|' +
  'docker\\s+(compose\\s+)?build' + END + '|' +
  'vitest' + END + '|jest' + END + '|phpunit' + END + '|rspec' + END + '|tsc' + END;
const VERIFY_ANCHORED = new RegExp('^(?:' + VERIFY_BODY + ')', 'i');

function verificationWords(seg) {
  const s = String(seg).trim()
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*/, '') // VAR=val prefixes
    .replace(/^(?:sudo|time|env|command|timeout\s+\d+[smh]?)\s+/, '');      // benign wrappers
  const tokens = tokenize(s);
  if (!tokens.length) return [];
  // A bare assignment (`N="C:/…/tuw238"`) runs nothing: keep it as written. Read as a
  // program it showed as `tuw238`, and `T=C:/tools/vitest` passed as a test run (2026-11-09).
  if (tokens.length === 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) return tokens;
  const target = nativeVerificationTarget(tokens[0], tokens.slice(1));
  return [target.executable, ...target.args];
}

function verificationCommand(seg) { return verificationWords(seg).join(' '); }

// `ssh [options] host <command>`: the command it runs on the other machine, or ''
// when there is none (-N, a tunnel). A test run on a second machine is a test run:
// its own output is still judged by the same failure markers (2026-11-05).
const SSH_VALUE_OPTS = new Set(['-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-P', '-p', '-Q', '-R', '-S', '-W', '-w']);
function remoteCommand(words) {
  let i = 1;
  for (; i < words.length; i++) {
    const w = words[i];
    if (w === '--') { i++; break; }
    if (!w.startsWith('-') || w === '-') break;
    if (SSH_VALUE_OPTS.has(w)) { i++; continue; }
    if (/^-[46AaCfGgKkMNnqsTtVvXxYy]+$/.test(w)) { if (w.includes('N')) return ''; continue; }
    // -oKey=value, -p22 and similar joined forms carry their value.
  }
  return words.slice(i + 1).join(' ').trim();
}
function isSsh(words) { return /^ssh(?:\.exe)?$/i.test(String(words[0] || '').split(/[\\/]/).pop()); }

function segmentIsVerify(seg) {
  const words = verificationWords(seg);
  if (isSsh(words)) {
    const inner = remoteCommand(words);
    return !!inner && splitSegments(inner).some(segmentIsVerify);
  }
  const command = words.join(' ');
  if (/(?:^|\s)(?:--list-tests|--collect-only|--collectonly|--passWithNoTests|--help|--version)(?:\s|=|$)/i.test(command)) return false;
  // A listing or a clean runs no test and builds nothing: `dotnet test -t` / `--list-tests`, `vitest list`,
  // `jest --listTests`, `playwright test --list`, `tsc --build --clean`, `npm test --if-present` (2026-11-18). Vitest's and
  // jest's own `-t` is a name filter and still runs tests; only dotnet's `-t` lists.
  if (/(?:^|\s)(?:--list|--listTests|--clean|--if-present)(?:\s|=|$)/i.test(command) ||
      /^(?:npx\s+)?vitest\s+list\b/i.test(command) || (/^dotnet\s+test\b/i.test(command) && /(?:^|\s)-t(?:\s|$)/.test(command))) return false;
  // A fixer rewrites the code it checks: it is an edit, not a passing check (2026-11-12, audit H14).
  if (/(?:^|\s)--fix(?:\s|=|$)/i.test(command)) return false;
  // TypeScript inventory/help commands can exit 0 without checking any source.
  if (/^(?:npx\s+)?tsc\b/i.test(command) && /(?:^|\s)(?:--listFilesOnly|--showConfig|--help|--version|-h|-v)(?:\s|=|$)/i.test(command)) return false;
  // A red-proof run that ends with green on the fixed tree runs the tests on the code as it is: a test run
  // (2026-11-11, LRK-842: a proved tree left the stop asking for tests on every turn of a paused task). Its
  // other modes (warm, drop copies, restore, show the remote command, check the break plan: 2026-11-19) and a
  // run without --then-green test no fixed tree.
  // A note's red run (note-check.mjs --red, 2026-12-07) runs red-proof with --then-green: the same test run.
  // Only the whole call (a note and its test named); a call without --test is refused before any test runs.
  if (/^node(?:\.exe)?\s+\S*note-check\.mjs"?\s(?:.*\s)?--red\s/i.test(command)) return /(?:^|\s)--test\s/.test(command);
  if (/^node(?:\.exe)?\s+\S*red-proof\.mjs(?:\s|$)/i.test(command)) {
    const own = command.split(/\s--\s/)[0];
    return /(?:^|\s)--then-green(?:\s|$)/.test(own) && !/(?:^|\s)--(?:warm|drop-copies|restore|show-remote|check-plan)(?:\s|$)/.test(own);
  }
  return VERIFY_ANCHORED.test(command);
}

// 2026-12-22 (1.6.5): red-proof.mjs and note-check.mjs answer `--help` as their first word: exit 0 and nothing ran
// (help.mjs asksHelp). segmentIsVerify leaves out a command that shows it, but not one that hides it (`H=--help; node
// …/red-proof.mjs $H … > /dev/null` read as a passed proof). True when a run of these tools may be such a call: its first
// word is no plain `--option`, or a variable or a substitution is in the script's own word. Then exit 0 alone is no pass:
// its GREEN line or its own run record must say it ran.
// 2026-12-22 (a real `--round` pass was lost): a script path in double quotes stays one word whatever its variable holds
// (`node "$CLAUDE_PLUGIN_ROOT/…/red-proof.mjs" --round …`), so a plain option written after it is the first word: no help.
// 2026-12-22 (Codex third read of 1.6.5): the first word is read as it was typed, never through a variable: a name set on
// this PC (`h=--repo`) hid another machine's own `h=--help`. Only the script's path may come from a known name. seg: the
// segment as typed; filled: the same with the names its own shell fills in (fillShellNames).
const QUOTED_TOOL = /^(?:[A-Za-z_]\w*=\S*\s+|timeout\s+\S+\s+)*node(?:\.exe)?\s+"(?:[^"`$]|\$(?!\())*\.mjs"\s+--/i;
function maybeHelp(seg, filled = seg) {
  const words = verificationWords(seg);
  if (isSsh(words)) {
    const far = splitSegments(remoteCommand(words)), there = fillShellNames(splitSegments(remoteCommand(verificationWords(filled))), 'Bash');
    return far.length !== there.length ? far.some((s) => maybeHelp(s)) : far.some((s, i) => maybeHelp(s, there[i]));
  }
  if (!/(?:^|[\\/])(?:red-proof|note-check)\.mjs$/i.test(words[1] || '')) return false;
  const full = verificationWords(filled);
  return (/[$`]/.test(full[1] || '') && !QUOTED_TOOL.test(String(seg).trim())) || [words[2], full[2]].some((w) => !/^--[a-z][a-z-]*$/.test(w || '') || w === '--help');
}
// 2026-12-22 (Codex second read of 1.6.5): how many red-proof runs a command holds, here and over ssh. One proof's line
// never answers for another, so more than one passes only by their own run records (proofsResult).
function proofCount(segs) {
  return segs.reduce((n, seg) => {
    const words = verificationWords(seg);
    if (isSsh(words)) return n + proofCount(splitSegments(remoteCommand(words)));
    return n + (segmentIsVerify(seg) && /^red-/.test(checkRunner(seg)) ? 1 : 0);
  }, 0);
}

function hasVerify(cmd) { return splitSegments(cmd).some(segmentIsVerify); }

// The list operator after each segment ('' after the last), with the same boundaries as
// splitSegments in shell-command.cjs. When the two ever disagree (the shared grammar changed),
// the caller gets null and treats every check as one whose exit code it cannot see.
function segmentOps(cmd) {
  cmd = String(cmd || '');
  const out = [];
  let cur = '', q = null, i = 0;
  const cut = (op) => {
    const text = cur.trim();
    cur = '';
    if (text) out.push({ text, op });
    else if (out.length && out[out.length - 1].op === '&&') out[out.length - 1].op = op;
  };
  while (i < cmd.length) {
    const ch = cmd[i];
    if (q) {
      cur += ch;
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < cmd.length) { cur += cmd[i + 1]; i++; }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; i++; continue; }
    if (ch === '<' && cmd[i + 1] === '<' && cmd[i + 2] !== '<') {
      const m = /^<<-?\s*(["']?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(cmd.slice(i));
      if (m) {
        const eol = cmd.indexOf('\n', i);
        if (eol === -1) { cur += cmd.slice(i); i = cmd.length; continue; }
        cur += cmd.slice(i, eol);
        let j = eol + 1, end = cmd.length;
        while (j < cmd.length) {
          let nl = cmd.indexOf('\n', j);
          if (nl === -1) nl = cmd.length;
          if (cmd.slice(j, nl).replace(/^\t+/, '').trim() === m[2]) { end = nl; break; }
          j = nl + 1;
        }
        i = end;
        continue;
      }
    }
    if (cmd.startsWith('&&', i) || cmd.startsWith('||', i)) { cut(cmd.slice(i, i + 2)); i += 2; continue; }
    if (ch === ';' || ch === '\n' || ch === '|') { cut(ch); i++; continue; }
    if (ch === '&' && cmd[i - 1] !== '>' && cmd[i + 1] !== '>') { cut('&'); i++; continue; }
    cur += ch;
    i++;
  }
  cut('');
  const plain = splitSegments(cmd);
  return plain.length === out.length && plain.every((s, n) => s === out[n].text) ? out : null;
}

// A check's exit code reaches the tool only when it ends its pipeline and nothing after it but `&&`
// follows: `| tail`, `; echo`, `|| true`, `&` or a later `;` command replace it (2026-11-12, audit H4:
// `… vitest run > log; sed … | grep … | head -8` with eight failures exited 0 and read as a pass).
const HIDING_OPS = new Set([';', '\n', '||', '&']);
function exitHidden(ops, i) {
  if (ops[i].op === '|') return true;
  for (let j = i; j < ops.length - 1; j++) if (HIDING_OPS.has(ops[j].op)) return true;
  return false;
}

// 2026-12-22 (Codex second read of 1.6.5): for each step (segmentOps), whether it runs only when a step before it failed: the
// step after `||`, those joined to it by `&&` or a pipe, and a `{ …; }` or `( … )` group opened there. `true || npm test`
// ended with exit code 0, and no test ran.
// 2026-12-22 (Codex third read of 1.6.5): byExit: the same, for a caller that judges by the exit code. The shell reads
// `true || echo skipped && pytest` as `(true || echo skipped) && pytest`: pytest gives the exit code, so a step after `&&`
// is no longer one that may be skipped in silence. With a bracket anywhere since the `||` it still is: no group is guessed.
function afterOr(cmd, ops, byExit = false) {
  const andLine = /&&[^\S\n]*\n/.test(cmd);   // segmentOps names the newline of a line that ends in `&&`
  let or = false, group = false, bracket = false;
  return ops.map(({ text }, i) => {
    const before = i ? ops[i - 1].op : '';
    if (!or) bracket = false;
    if (before === '||') or = true;
    else if (byExit && before === '&&' && !bracket) or = false;
    else if (!group && (before === ';' || before === '&' || (before === '\n' && !andLine))) or = false;
    if (or && /^[({]/.test(text)) group = true;
    if (/[(){}]/.test(blankQuoted(text))) bracket = true;
    const here = or;
    if (/^\}|\)$/.test(text)) group = false;
    return here;
  });
}

// 2026-12-23 (last read of 1.6.5): `test -f package.json || exit 0 && npm test` ended with exit code 0 and no test ran. True
// when a step may end the shell with exit code 0: `exit`, `return` or `exec <program>` where a command stands, also inside
// `{ … }`, an `if`, or the text of `trap` and `eval`. Only a plain `exit 1` (any number from 1 to 255) is certain to show.
const ENDS_BADLY = /^(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-5])[)};]*$/;
function mayEndWell(seg) {
  const s = String(seg).trim();
  if (/^[({!\s]*(?:trap|eval|iex|Invoke-Expression)\s/i.test(s)) return /\b(?:exit|return|exec)\b/i.test(s);
  if (/::Exit\s*\(|SetShouldExit/i.test(s)) return true;
  const words = tokenize(s);
  return words.some((w, i) => {
    const word = w.replace(/^[({!]+/, ''), before = words[i - 1] || '', next = words[i + 1] || '';
    if (word === w && i && !/[({);!]$|^(?:then|else|elif|do|if|while|until|time|command|builtin)$|^[A-Za-z_]\w*=/i.test(before)) return false;
    if (/^exec$/i.test(word)) return !!next && !/^\d*[<>&]/.test(next);
    return /^(?:exit|return|logout)[)};]*$/i.test(word) && !ENDS_BADLY.test(next);
  });
}

// Which runner a check is, for its own pass marker.
function checkRunner(seg) {
  const c = verificationCommand(seg);
  // 2026-12-22: a round (--round) runs several proofs, so one proof's GREEN line is no answer for it: only its own last line.
  if (/^node(?:\.exe)?\s+\S*red-proof\.mjs(?:\s|$)/i.test(c)) return /\s--round(?:\s|$)/.test(c.split(/\s--\s/)[0]) ? 'red-round' : 'red-proof';
  if (/^dotnet\s+test\b/i.test(c)) return 'dotnet-test';
  if (/^dotnet\s+(?:build|publish)\b/i.test(c)) return 'dotnet-build';
  if (/^node\s+--test\b/i.test(c)) return 'node-test';
  if (/^(?:npx\s+)?vitest\b/i.test(c)) return 'vitest';
  if (/^(?:npx\s+)?jest\b/i.test(c)) return 'jest';
  if (/^(?:npm|pnpm|yarn|bun)\s+(?:test\b|run\s+test)/i.test(c)) return 'js-test';
  return 'unknown';
}

// The command's exit code is a display step's (`| head`, `; echo done`, `|| true`), so a non-zero code
// says nothing about the check. Any other last step (a `git stash pop`) failing is a real failure.
const SHOW_STEP = /^(?:echo|printf|true|:|Write-Host|Write-Output|exit\s+0)(?:\s|$)/i;
function exitIsDisplay(cmd) {
  const segs = splitSegments(cmd);
  const last = segs[segs.length - 1] || '';
  const words = verificationWords(last);
  if (isSsh(words)) return exitIsDisplay(remoteCommand(words));
  return isDisplaySegment(last) || SHOW_STEP.test(String(last).trim());
}

// The checks in a command whose exit code is hidden: { runners, realExit }, or null when every check's
// exit code is visible. runners: the hidden checks only (a visible one is proved by the exit code).
// realExit: the command's own exit code is a real step's, not a display tail's. A remote command over
// ssh is judged the same way inside.
// 2026-12-22 (Codex second read of 1.6.5): a check after `||` is hidden too: the exit code may be the step's before it
// (afterOr). seen: the checks whose exit code is visible; their pass lines stand in the same output. The same check typed
// again right after itself (once filtered for its errors, once for its totals) is one check: one pass line speaks for both.
// 2026-12-23 (last read of 1.6.5): and a check behind a step that may end the shell well (mayEndWell).
function hiddenCheckRunners(cmd) {
  const plain = splitSegments(cmd);
  const ops = segmentOps(cmd);
  const or = ops ? afterOr(cmd, ops, true) : [];
  const filled = fillShellNames(plain, 'Bash'), end = plain.findIndex((s, i) => mayEndWell(s) || mayEndWell(filled[i]));
  const runners = [], seen = [];
  let last = '';
  plain.forEach((seg, i) => {
    if (!segmentIsVerify(seg)) { if (!isDisplaySegment(seg)) last = ''; return; }
    const hidden = !ops || or[i] || (end !== -1 && end < i) || exitHidden(ops, i);
    const words = verificationWords(seg), again = verificationIdentity(seg) === last;
    last = verificationIdentity(seg);
    if (again && runners.length) return;
    if (isSsh(words)) {
      const inner = remoteCommand(words), all = splitSegments(inner).filter(segmentIsVerify).map(checkRunner);
      const nested = hidden ? null : hiddenCheckRunners(inner);
      if (hidden) runners.push(...all);
      else if (nested) { runners.push(...nested.runners); seen.push(...nested.seen); } else seen.push(...all);
    } else (hidden ? runners : seen).push(checkRunner(seg));
  });
  return runners.length ? { runners, seen, realExit: !exitIsDisplay(cmd) } : null;
}

// Display-only consumers after a pipe (grep, head, tail, tee, Select-String …)
// change what is shown, not what was verified: they are not part of a check's
// identity, so a rerun with a different tail clears the same failure (2026-10-12;
// before, `… | head -5` and `… | head -20` were two different failed checks and
// cost whole extra suite runs). Setup/cleanup segments (git stash …) stay in the
// identity: a failed compound command is still retried as a whole.
const DISPLAY_RE = /^(?:grep|egrep|fgrep|rg|head|tail|tee|cat|sort|uniq|wc|cut|tr|less|more|column|findstr|awk|sed\s+-n|Select-String|Select-Object|Out-String|Out-File|Out-Null|Out-Host|Tee-Object|Format-Table|Format-List|ForEach-Object|Where-Object|Measure-Object|sls|select|%|\?)(?:\s|$)/i;
function isDisplaySegment(seg) {
  const s = String(seg).trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*/, '');
  return DISPLAY_RE.test(s);
}
function identitySegments(segs) {
  const kept = segs.filter((s) => !isDisplaySegment(s));
  return kept.length ? kept : segs;
}
// Stream redirections (`2>&1`, `> out.txt`, `2>/dev/null`) do not change the check either.
function stripRedirects(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^\d*>&(?:\d+|-)$/.test(w)) continue;                 // 2>&1, >&2
    if (/^(?:&>|\d*>>?|<)$/.test(w)) { i++; continue; }       // > file, 2> file, >> file, < file
    if (/^(?:&>|\d*>>?)\S+$/.test(w) && !/^\d+$/.test(w)) continue; // 2>/dev/null, >out.txt
    out.push(w);
  }
  return out;
}

// Preserve environment overrides in retry identity; they may choose a different
// provider/configuration even when the executable and test arguments are equal.
function verificationIdentity(seg) {
  const environment = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*/.exec(String(seg).trim())[0];
  return environment + stripRedirects(verificationWords(seg)).join(' ');
}

// A real-provider run: the affected flow exercised against MySQL or the live API
// (a query inside the db container, a mysql client, an HTTP request to a local
// port, the project's smoke script, or applying a migration). Required after
// the last edit when the outgoing diff adds ExecuteUpdate/ExecuteDelete, raw SQL
// or a migration — InMemory tests cannot prove that code (missed-bugs 2026-09-15).
const PROVIDER_RE = new RegExp(
  '^(' +
  'docker\\s+(compose\\s+)?exec\\s+[^\\n]*\\b(mysql|mariadb|psql|db)\\b|' +
  'mysql(sh)?\\s+-[uhp]|' +
  'curl(\\.exe)?\\s+[^\\n]*(localhost|127\\.0\\.0\\.1|host\\.docker\\.internal)(:\\d{2,5})?/|' +
  'Invoke-(RestMethod|WebRequest)\\s+[^\\n]*(localhost|127\\.0\\.0\\.1)|' +
  '(node|bash|sh|pwsh|powershell|python3?)\\s+\\S*smoke\\S*|' +
  'dotnet\\s+ef\\s+database\\s+update' +
  ')', 'i');

// A connectivity probe proves the database or API is up, not that the changed
// query or write works: `SELECT 1`, `SELECT VERSION()`, `SHOW TABLES`, a health
// or swagger endpoint. The affected query/request must run instead.
const TRIVIAL_SQL = /^(?:select\s+(?:\d+|'[^']*'|version\(\)|now\(\)|database\(\)|user\(\)|current_(?:date|time|timestamp)(?:\(\))?|@@[\w.]+)(?:\s+as\s+\w+)?|show\s+(?:databases|schemas|tables|status|processlist|variables\b.*)|status)$/i;
const TRIVIAL_URL = /^https?:\/\/[^/]+\/(?:health|healthz|ready|readiness|live|liveness|ping|swagger)(?:[/?#].*)?$/i;

function trivialProviderProbe(seg) {
  const sql = /\s-e\s*(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(String(seg));
  if (sql) {
    const statements = (sql[1] ?? sql[2] ?? sql[3] ?? '').split(';').map((s) => s.trim()).filter(Boolean);
    if (statements.length && statements.every((s) => TRIVIAL_SQL.test(s))) return true;
  }
  return verificationWords(seg).some((w) => TRIVIAL_URL.test(w));
}

function segmentIsProvider(seg) {
  const command = verificationCommand(seg);
  if (!PROVIDER_RE.test(command)) return false;
  if (trivialProviderProbe(seg)) return false;
  // Plain curl treats HTTP failures as process success. Expected rejections
  // belong in a smoke script that asserts the status and exits on mismatch.
  const words = verificationWords(seg);
  if (/^curl$/i.test(words[0])) {
    // Require the failure option first, so a header/data argument named --fail
    // cannot masquerade as an option. Config files and later transfers can
    // override that option or replace the exit status; use an asserted smoke
    // script for those shapes instead.
    if (!/^(?:--fail(?:-with-body)?|-[sSfL]*f[sSfL]*)$/.test(words[1] || '')) return false;
    const valueOptions = new Set(['-H', '--header', '-d', '--data', '--data-raw', '--data-binary', '--data-urlencode', '--json', '-X', '--request', '-o', '--output', '-w', '--write-out', '-m', '--max-time', '--connect-timeout', '-u', '--user', '-b', '--cookie', '-c', '--cookie-jar', '-A', '--user-agent', '-e', '--referer']);
    const flags = new Set(['--silent', '--show-error', '--location', '--head', '--include', '--show-headers', '--globoff', '--fail', '--fail-with-body']);
    const urls = [];
    for (let i = 2; i < words.length; i++) {
      const word = words[i];
      if (valueOptions.has(word)) { if (++i >= words.length) return false; continue; }
      if (flags.has(word) || /^-[sSfLIig]+$/.test(word)) continue;
      if (word === '--url') { if (++i >= words.length) return false; urls.push(words[i]); continue; }
      // Unsupported option forms are neutral, never guessed. Use an asserted
      // smoke script for compound transfers, config files and advanced options.
      if (word.startsWith('-')) return false;
      urls.push(word);
    }
    return urls.length === 1 && /^https?:\/\/(?:localhost|127\.0\.0\.1|host\.docker\.internal)(?::\d{1,5})?(?:\/|$)/i.test(urls[0]) && !/[{}\[\]]/.test(urls[0]);
  }
  return !words.some((word, index) => /^-sk[a-z]*(?::|=|$)/i.test(word) ||
    (/^-(?:errora[a-z]*|ea)(?::|=|$)/i.test(word) && !/^Stop$/i.test(word.includes(':') ? word.slice(word.indexOf(':') + 1) : words[index + 1] || '')));
}

// Shell writes to code files. Returns the code paths a segment writes (or a
// sentinel like '<patch>' when the write has no named path). Over-approximates
// on purpose: a segment that carries a write indicator counts every code path
// it names.
const WRITE_TOOL = /(^|[\s(])(sed\s+(-[a-zA-Z]*i|--in-place)|tee(\s+-a)?\s|Set-Content|Out-File|Add-Content|WriteAllText|WriteAllLines|AppendAllText|cp\s|mv\s|copy\s|move\s|Copy-Item|Move-Item|csharpier\s+format|perl\s+-[a-zA-Z]*i|Rename-Item|rni\s|ren\s|rename\s|sc\s|ac\s)/i;
// 2026-11-18: `git clean -f` deletes untracked files (dry run -n or --dry-run does not).
// A script run by its file name (`node scripts/codemod.mjs`, `python rename_all.py`) is not judged: what it writes
// cannot be known from the command. Only an interpreter whose own text calls a write counts (see interpreterWrites).
const PATHLESS_WRITE = /(^|[\s(])(git\s+apply|patch\s|git(?:\.exe)?\s+clean\s+(?=[^;&|\n]*-[a-zA-Z]*f)(?![^;&|\n]*(?:-[a-zA-Z]*n\b|--dry-run))|dotnet\s+ef\s+migrations\s+add|npm\s+(install|i|uninstall|remove|add|rm)\b|pnpm\s+(add|remove|install)\b|yarn\s+(add|remove)\b|dotnet\s+(add|remove)\s+(package|reference)|pip-compile\b|uv\s+pip\s+compile\b|uv\s+(?:add|remove|lock)\b|poetry\s+(?:add|remove|lock|update)\b)/i;   // 2026-11-18 (round 3): the Python tools rewrite the manifest too
// Git operations that replace working-tree content change the code as surely as
// an edit: evidence collected before them no longer describes the source.
const GIT_CONTENT_CHANGE = /(^|[\s(;&|"'])git(?:\.exe)?(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|(?:\\.|\S)+))*\s+(?:merge|pull|rebase|cherry-pick|revert|reset|switch|checkout|restore|am|stash(?!\s+(?:list|show)(?=\s|$)))(?=[\s"']|$)/i;
// A text tool only reads or prints its words: `sed -i 's/… then PC 2 git pull + install …/…/' notes.md` runs
// no git (2026-11-17: three stops were blocked for it as "a git merge/reset/switch/stash", in the session's
// own folder). Judged by the program that runs, as deletes are. Every other program keeps the wide rule
// (`bash -c "git pull"` is a change), and so does text that can run a command: `$(…)`, a backtick, `<(…)`,
// and GNU sed's own `e` command (`1e git pull`) or `e` flag (`s/x/git pull /e`).
const TEXT_PROGRAM = /^(?:sed|grep|egrep|fgrep|rg|echo|printf)$/;
// A bracket that starts a word also runs its inside (PowerShell `echo (git stash pop)`, `@(…)`).
const RUNS_INSIDE = /\$\(|`|[<>]\(/;
const RUNS_BRACKET = /(?:^|[\s=,;])@?\(/;   // outside quotes only: a message may hold a (note)
const SED_RUNS = /(?:^|[\s'";{}0-9$\/])e\s+git\b|[\/#|,@:!][a-zA-Z0-9]*e[a-zA-Z0-9]*['"](?:\s|$)/;
// Any other program is judged by the git outside its quotes and outside a trailing comment (2026-11-17:
// `git commit -m "… git switch …"`, `Write-Host "run git pull"`, `# then git pull later` are no git run),
// unless it runs the text it is given: a shell, an interpreter, a shell keyword, `xargs`.
const RUNNER_PROGRAM = /^(?:sh|bash|zsh|dash|ksh|fish|pwsh|powershell|cmd|eval|exec|xargs|ssh|source|iex|invoke-expression|start-process|wsl|node|nodejs|python\d*|py|perl|ruby|php|deno|bun|if|while|until|for|then|do|else|elif|!|\{)$/;
// A shell that reads the command from its input: `echo git stash pop | bash`.
const STDIN_SHELL = /^(?:sh|bash|zsh|dash|ksh|fish|pwsh|powershell)$/;
function readsStdin(seg) {
  const { program, args } = programArgs(seg);
  if (/^(?:iex|invoke-expression)$/.test(program)) return true;
  return STDIN_SHELL.test(program) && args.every((a) => /^(?:-s|-|-command|-noprofile|-nologo|-noninteractive)$/i.test(a));
}
// The command text without the bodies of its heredocs (the terminator line stays).
function withoutHeredocBodies(s) {
  let out = '', i = 0;
  while (i < s.length) {
    const m = /<<-?\s*(["']?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(s.slice(i));
    if (!m) { out += s.slice(i); break; }
    const at = i + m.index + m[0].length;
    const eol = s.indexOf('\n', at);
    if (eol === -1) { out += s.slice(i); break; }
    out += s.slice(i, eol + 1);
    let j = eol + 1, end = s.length;
    while (j < s.length) {
      let nl = s.indexOf('\n', j);
      if (nl === -1) nl = s.length;
      if (s.slice(j, nl).replace(/^\t+/, '').trim() === m[2]) { end = j; break; }
      j = nl + 1;
    }
    i = end;
  }
  return out;
}
// wide: the next segment runs this one's output as commands.
function gitContentChange(seg, wide) {
  if (!GIT_CONTENT_CHANGE.test(seg)) return false;
  const { program, args } = programArgs(seg);
  // 2026-11-18 (finding 8): a commit, tag or note with its message in a heredoc (`-m "$(cat <<'EOF' … git pull … EOF)"`)
  // runs no git of the message's words. Judged by the text outside quotes and outside the heredoc body; a command
  // substitution inside the quotes still counts (`-m "$(git pull)"`).
  if (program === 'git' && !wide && /^(?:commit|tag|notes)$/.test(gitSubcommand(args).sub)) {
    const bare = withoutHeredocBodies(seg);
    const inner = [...bare.matchAll(/\$\(([^)]*)\)|`([^`]*)`/g)].map((m) => m[1] || m[2]).join('\n');
    return GIT_CONTENT_CHANGE.test(blankQuoted(bare).replace(/\s#.*$/, '')) || GIT_CONTENT_CHANGE.test(inner);
  }
  const runs = !!wide || RUNS_INSIDE.test(seg) || RUNS_BRACKET.test(blankQuoted(seg));
  if (TEXT_PROGRAM.test(program)) return runs || (program === 'sed' && SED_RUNS.test(seg));
  if (RUNNER_PROGRAM.test(program) || runs) return true;
  return GIT_CONTENT_CHANGE.test(blankQuoted(seg).replace(/\s#.*$/, ''));
}
const REDIRECT =/(^|[^0-9&>])>{1,2}\s*("[^"]+"|'[^']+'|[^\s;&|]+)/g;
const COPY_PROGRAM = /^(?:cp|copy|copy-item|cpi)$/i;

// A copy writes only its destination; its sources are read. A directory
// destination (no file extension) receives each source under its own name.
// Returns null when the shape is unclear, so the caller stays conservative.
function copyWrites(tokens) {
  let dest, destIndex = -1;
  const sources = [];
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (/^(?:-destination|-t|--target-directory)$/i.test(t)) { dest = tokens[++i]; destIndex = i; continue; }
    if (/^--target-directory=/i.test(t)) { dest = t.slice(t.indexOf('=') + 1); destIndex = i; continue; }
    if (/^-(?:path|literalpath)$/i.test(t)) { if (tokens[i + 1] !== undefined) sources.push(tokens[++i]); continue; }
    if (/^\d*>/.test(t)) { if (/^\d*>{1,2}$/.test(t)) i++; continue; }   // 2026-11-18: a redirection word is no source or destination
    if (t.startsWith('-')) continue;
    sources.push(t);
  }
  if (destIndex === -1) dest = sources.pop();
  if (dest === undefined || !sources.length) return null;
  const target = stripQuotes(dest).replace(/[\\/]+$/, '');
  if (/\.[A-Za-z0-9]+$/.test(target.split(/[\\/]/).pop())) return [target];
  return sources.map(s => target + '/' + stripQuotes(s).split(/[\\/]/).pop());
}

// A plain move to a fetched remote ref (`git checkout --detach FETCH_HEAD`, `git switch
// --detach origin/staging`): it shows upstream code and writes none of its own. Any other
// option (-b, -f, --, a pathspec, git -c, GIT_* variables) is an ordinary git change.
const REMOTE_REF = /^(?:FETCH_HEAD|(?:refs\/remotes\/)?(?:origin|upstream)\/\S+|refs\/remotes\/\S+)$/;
function remoteCheckout(seg) {
  const words = tokenize(String(seg).trim());
  if (!/^git(?:\.exe)?$/i.test(String(words[0] || '').split(/[\\/]/).pop())) return false;
  let i = 1;
  while (words[i] === '-C') i += 2;
  const sub = String(words[i] || '').toLowerCase();
  if (sub !== 'checkout' && sub !== 'switch') return false;
  const refs = [];
  for (const w of stripRedirects(words.slice(i + 1))) {
    if (/^(?:-q|--quiet|--detach|--progress|--no-progress)$/.test(w) || (sub === 'switch' && w === '-d')) continue;
    if (w.startsWith('-')) return false;
    refs.push(w);
  }
  return refs.length === 1 && REMOTE_REF.test(refs[0]);
}

// A switch, pull, merge, reset or checkout run as plain git (at most one `-C <dir>` before it) may only
// bring in upstream code. The stop gate decides it later from the folder: clean, with HEAD's tree equal to
// a remote branch tip's tree (2026-11-14: `git switch -q main && git pull -q` in a clean clone asked for a
// build). git -c, --git-dir, --work-tree or a GIT_* variable can move the change elsewhere: no sync then.
// Returns { dir } (the -C folder, or '') or null.
const SYNC_SUBCOMMANDS = new Set(['switch', 'pull', 'merge', 'reset', 'checkout']);
function gitSync(seg) {
  const words = tokenize(String(seg).trim());
  if (!/^git(?:\.exe)?$/i.test(String(words[0] || '').split(/[\\/]/).pop())) return null;
  let i = 1, dir = '';
  if (words[i] === '-C') { dir = String(words[i + 1] || ''); i += 2; if (!dir) return null; }
  return SYNC_SUBCOMMANDS.has(String(words[i] || '')) ? { dir } : null;
}
// The folder a git move changes (2026-12-16, Codex check f1c: the stop gate reads it there): each `-C <dir>` git is given,
// joined to the one before as git does, else the command's folder `base`; '' (not known) when git is not the program the
// segment runs (`bash -c "…"`) or --git-dir, --work-tree or core.worktree can move it. A `-c` is a setting, never a folder.
// Round 4 (findings 4, 5; Codex 6): '' too when a substitution (`$(`, a backquote, `<(`, `>(`, in PowerShell any unquoted
// `(`) can run git elsewhere, or when in Bash an unquoted backslash changes the words (`A\ Repo`); a PowerShell backslash
// is a path separator. shell: the tool's name.
function gitMoveDir(seg, base, gitBash, shell) {
  const plain = blankQuoted(String(seg));
  if (/\$\(|`|[<>]\(/.test(String(seg)) || (shell === 'Bash' && plain.includes('\\')) || (shell === 'PowerShell' && plain.includes('('))) return '';
  const { program, args: words } = programArgs(seg);
  if (program !== 'git') return '';
  let dir = base;
  for (let i = 0; i < words.length; i++) {
    const w = String(words[i]);
    if (/^--(?:git-dir|work-tree)(?:=|$)/.test(w)) return '';
    if (w === '-C') dir = joinFolder(words[++i] || '', dir, gitBash);
    else if (w === '-c' || w === '--config-env') { if (/^core\.worktree=/i.test(String(words[++i] || ''))) return ''; }
    else if (/^--(?:namespace|exec-path|super-prefix|attr-source)$/.test(w)) i++;
    else if (!w.startsWith('-')) break;
  }
  return dir;
}
// The folder a relative name lands in, from a known absolute folder; '' when it cannot be known
// (no base, ~, a variable, `cd -` or an option). Git Bash on Windows spells C:/ as /c/ (2026-11-14).
function joinFolder(p, base, gitBash) {
  let s = stripQuotes(p);
  if (gitBash) s = s.replace(/^\/([A-Za-z])(?=\/|$)/, '$1:');
  if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(s)) return s;
  if (!base || !s || /^[~$%<-]/.test(s)) return '';
  return String(base).replace(/[\\/]+$/, '') + '/' + s;
}

// 2026-11-18 (stop gate promise, finding 4): a rewrite done through an interpreter. Only an interpreter whose own
// text (a `-e` / `-c` one-liner, or a heredoc body) calls a write on a path that is code counts, as '<generated>':
// reading and reporting one-liners run all the time and are never an edit. A script run by its file name cannot
// be known from the command and is left. A path built at run time (a variable) is not read either.
const INTERPRETER = /^(?:node|nodejs|python\d*|py|perl|ruby|pwsh|powershell)$/;
const SCRIPT_WRITE = /\b(?:writeFileSync|appendFileSync|renameSync|rmSync|unlinkSync|copyFileSync|cpSync|writeFile|appendFile|unlink)\s*\(|\.(?:write_text|write_bytes)\s*\(|\bopen\s*\([^)]*['"][wax]\+?b?['"]|\bos\.(?:rename|remove|unlink)\s*\(|\bshutil\.(?:move|copy\w*|rmtree)\s*\(|Set-Content|Out-File|Add-Content|Remove-Item|Rename-Item|Move-Item/i;
// 2026-11-18 (false edits, rule 6): the target of each write call is read. A string literal that is no code path is
// no edit; a target that is a variable or an expression is unknown and counts ('<unknown>'), except when the
// command runs in a temp folder (see commandFolder) and no absolute code path appears in its text.
const LIT_ARG = /^\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`([^`$\\]*)`)\s*$/;
const litOf = (a) => { const m = LIT_ARG.exec(String(a)); return m ? (m[1] ?? m[2] ?? m[3]) : null; };
// The first `max` top-level arguments of the call whose '(' is at text[open].
function callArgs(text, open, max) {
  const args = []; let depth = 0, q = null, cur = '';
  for (let i = open + 1; i < text.length; i++) {
    const ch = text[i];
    if (q) { cur += ch; if (ch === '\\') { cur += text[++i] || ''; } else if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    if (ch === ')' || ch === ']' || ch === '}') { if (depth === 0) { args.push(cur); return args; } depth--; }
    if (ch === ',' && depth === 0) { args.push(cur); cur = ''; if (args.length >= max) return args; continue; }
    cur += ch;
  }
  args.push(cur);
  return args;
}
const JS_WRITE = /\b(writeFileSync|appendFileSync|renameSync|rmSync|unlinkSync|copyFileSync|cpSync|writeFile|appendFile|unlink)\s*\(/g;
const PY_WRITE = /\b(?:os\.(?:rename|remove|unlink)|shutil\.(?:move|copy\w*|rmtree))\s*\(/g;
const PS_WRITE = /\b(?:Set-Content|Out-File|Add-Content|Remove-Item|Rename-Item|Move-Item)\b/gi;
function writeCalls(text) {
  const calls = [];   // each: a literal target, or null when it is not a string literal
  const add = (a) => calls.push(a === undefined ? null : a);   // the raw text of the target; resolved by interpreterWrites
  for (const m of text.matchAll(JS_WRITE)) {
    const a = callArgs(text, m.index + m[0].length - 1, 2);
    if (/^(?:renameSync|copyFileSync|cpSync)$/.test(m[1])) { if (m[1] === 'renameSync') add(a[0]); add(a[1]); } else add(a[0]);
  }
  for (const m of text.matchAll(/\bopen\s*\(/g)) {
    const a = callArgs(text, m.index + m[0].length - 1, 3);
    const mode = a.length > 1 ? litOf(a[1].replace(/^\s*mode\s*=/, '')) : null;   // (the mode, not the target)
    if (mode !== null && /[wax]/.test(mode) && /^[rwax+bt]+$/.test(mode)) add(a[0]);
  }
  for (const m of text.matchAll(PY_WRITE)) for (const x of callArgs(text, m.index + m[0].length - 1, 2)) add(x);
  for (const m of text.matchAll(/\.(?:write_text|write_bytes)\s*\(/g)) {
    const r = /Path\(\s*('[^']*'|"[^"]*")\s*\)\s*$/.exec(text.slice(0, m.index));
    calls.push(r ? r[1] : null);
  }
  for (const m of text.matchAll(PS_WRITE)) {
    const rest = text.slice(m.index + m[0].length).split(/[|;\n]|&&|\|\|/)[0];
    const w = tokenize(rest);
    let target;
    const n = w.findIndex((x) => /^-(?:path|filepath|literalpath|destination)$/i.test(x));
    if (n !== -1) target = w[n + 1]; else target = pathArgs(w)[0];
    calls.push(target !== undefined && !/[$`(]/.test(target) ? JSON.stringify(target) : null);
  }
  return calls;
}
// The temp folder (and only when no git work tree lives there) is never the project.
function tempFolder(base) {
  if (!base) return false;
  const b = stripQuotes(base).replace(/\\/g, '/').replace(/\/+$/, '');
  return (TEMP_DIR.test(b) || /^\/(?:private\/)?tmp(?:\/|$)/.test(b)) && !isCodeFile(b + '/zz');
}
// A code name, also with a glob in it (`scripts/remote/*.sh` is a code target: isCodePath rejects the star itself).
function codeTarget(p, base) {
  const s = inFolder(p, base);
  return isCodeToken(s) || (/[*?]/.test(s) && isCodeToken(s.replace(/[*?]+/g, 'x')));
}
// The folder a command works in: the first `cd <dir>` of the command line when it is in the temp folder
// ('' for none). The segments' variables are already expanded. Returns { base, from } (from: the segment index).
function commandFolder(segs) {
  for (let i = 0; i < segs.length; i++) {
    const { program, args } = programArgs(segs[i]);
    if (!/^(?:cd|pushd|set-location|sl|chdir)$/.test(program)) continue;
    const d = args.find((a) => !/^-/.test(a));
    if (d === undefined) return { base: undefined, from: i };
    const dir = stripQuotes(d).replace(/\\/g, '/').replace(/^\/([A-Za-z])(?=\/|$)/, '$1:');
    return { base: tempFolder(dir) ? dir : undefined, from: i };
  }
  return { base: undefined, from: -1 };
}
function interpreterWrites(seg, base) {
  const { program } = programArgs(seg);
  if (!INTERPRETER.test(program) || !SCRIPT_WRITE.test(seg)) return [];
  const text = String(seg).replace(/\\(["'])/g, '$1');
  const calls = writeCalls(text);
  const out = [];
  if (!calls.length) {   // a write the call reader does not know: any string that is a code name
    for (const re of [/'([^'\r\n]*)'/g, /"([^"\r\n]*)"/g, /`([^`\r\n]*)`/g]) {
      for (const m of text.matchAll(re)) {
        const lit = m[1];
        // The tail of a path built at run time (`process.env.TEMP + '/x.json'`) is not a place in the project.
        if (/^[/\\]/.test(lit) && /\+$/.test(text.slice(0, m.index).trimEnd())) continue;
        if (/^[^\s'"`()=;|&<>]+$/.test(lit) && isCodeToken(inFolder(lit, base))) out.push(lit);
      }
    }
    return out;
  }
  // `process.argv[N]` / `sys.argv[N]` is the N-th word after the one-liner's text (`node -e "<text>" a b`).
  const words = tokenize(seg);
  const flag = words.findIndex((w) => /^(?:-e|-c|-p|--eval|-command)$/i.test(w));
  const extras = flag === -1 ? [] : words.slice(flag + 2);
  let unknown = false;
  for (let c of calls) {
    let lit = c === null ? null : litOf(c);
    // The tail of a path built at run time (`process.env.TEMP + '/x.json'`, `dir + "/a.ts"`) is not a place in the project.
    if (c !== null && /^\s*[^'"`\s+][^'"`+]*\+\s*(?:'[\\/][^']*'|"[\\/][^"]*"|`[\\/][^`$]*`)\s*$/.test(c)) continue;
    if (lit === null && c !== null) {
      // a variable set once from the arguments or a literal (`const p = process.argv[1]`, `p = "a.ts"`)
      const alias = /^\s*([A-Za-z_]\w*)\s*$/.exec(c);
      const defs = alias ? [...text.matchAll(new RegExp('(?:\\b(?:const|let|var)\\s+|^|[;\\n]\\s*)' + alias[1] + '\\s*=\\s*([^;\\n,]+)', 'g'))].map((d) => d[1].trim()) : [];
      if (defs.length === 1) c = defs[0];
      lit = litOf(c);
    }
    if (lit === null && c !== null) {
      const v =/^\s*(?:process|sys)\.argv\[(\d+)\]\s*$/.exec(c);
      const w = v ? extras[Number(v[1]) - 1] : undefined;
      if (w !== undefined && !/[$`]/.test(w)) lit = w;
    }
    if (lit === null) unknown = true;
    else if (codeTarget(lit, base)) out.push(lit);
  }
  if (unknown) {
    const temp = tempFolder(base);
    // In a temp folder a target that is a variable lands there; only an absolute code path in the text could leave it.
    const leaves = temp && [...text.matchAll(/(['"`])((?:[A-Za-z]:[\\/]|\/|~)[^'"`\r\n]*)\1/g)].some((m) => codeTarget(m[2], undefined));
    if (!temp || leaves) out.push('<unknown>');
  }
  return out;
}
// splitSegments drops a heredoc's body, so an interpreter fed by one (`python - <<'EOF' … open('src/App.ts','w') … EOF`)
// is read from the whole command: the index of the segment that starts such a heredoc, or -1.
const HEREDOC_START = /<<-?\s*["']?[A-Za-z_]/;
function heredocWriteSegment(segs, cmd, base) {
  const s = String(cmd || '');
  if (!HEREDOC_START.test(s)) return -1;
  const re = /^([^\n]*?)<<-?\s*(["']?)([A-Za-z_][A-Za-z0-9_]*)\2[^\n]*\n/gm;
  let m, writes = false;
  while ((m = re.exec(s)) !== null) {
    const start = re.lastIndex;
    let j = start, end = s.length;
    while (j < s.length) {
      let nl = s.indexOf('\n', j);
      if (nl === -1) nl = s.length;
      if (s.slice(j, nl).replace(/^\t+/, '').trim() === m[3]) { end = j; break; }
      j = nl + 1;
    }
    if (interpreterWrites(m[1].split(/&&|\|\||;|\|/).pop() + ' ' + s.slice(start, end), base).length) writes = true;
    re.lastIndex = Math.max(re.lastIndex, end);
  }
  return writes ? segs.findIndex((x) => INTERPRETER.test(programArgs(x).program) && HEREDOC_START.test(x)) : -1;
}
// A download written onto a file: `curl -o <file>`, `wget -O <file>`, `-OutFile <file>`.
function downloadWrites(seg, base) {
  const { program, args } = programArgs(seg);
  if (!/^(?:curl|wget|invoke-webrequest|iwr)$/.test(program)) return [];
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    let v = null;
    if (program === 'curl' && (a === '--output' || /^-[a-zA-Z]*o$/.test(a))) v = args[++i];                 // -o f, -sSo f
    else if (program === 'curl' && /^-[a-zA-Z]*o[^-\s]+$/.test(a)) v = a.replace(/^-[a-zA-Z]*?o/, '');       // -of
    else if (program === 'wget' && (a === '-O' || a === '--output-document')) v = args[++i];
    else if (/^(?:invoke-webrequest|iwr)$/.test(program) && /^-outfile$/i.test(a)) v = args[++i];
    else if (/^--(?:output|output-document)=/i.test(a)) v = a.slice(a.indexOf('=') + 1);
    // 2026-11-18 (false edits): a download counts only when it is saved as a source file (a .json, .zip or page
    // saved for a look is data); folder and relative name are judged in the command's folder.
    if (v && SOURCE_END.test(stripQuotes(v)) && codeTarget(v, base)) out.push(stripQuotes(v));
  }
  return out;
}
const SOURCE_END = /\.(?:cs|ts|tsx|js|jsx|mjs|cjs|py|go|rb|php|java|kt|rs|swift|sh|ps1|sql|css|scss)$/i;

// base: the folder the segment runs in, for relative names (see inFolder).
// afterCheck: the segment before this one is a build/test run, so a display step here (`| tee build.log`,
// `| tail`) only shows that run's output and writes no code (2026-11-18: a log is a file, and files are code now).
const REPORT_FILE = /\.(?:txt|log|diff|patch)$/i;
function isReporter(seg) {
  const { program, args } = programArgs(seg);
  if (program === 'ls') return true;
  if (program === 'git') return /^(?:diff|log|show|status)$/.test(gitSubcommand(args).sub);
  if (program === 'gh') return String(args[0]).toLowerCase() === 'pr' && /^(?:view|diff)$/i.test(String(args[1]));
  return false;
}
// afterReader: the segment before this one is a read-only reporter (see isReporter).
// msys: the segment ran in Git Bash, so a /c/ script path is the plugin's own (re-check 2, note 10).
function segmentEditPaths(seg, base, wide, afterCheck, afterReader, msys = false) {
  const out = [];
  let m;
  // A command sent over ssh runs on another machine: its git checkout or file writes change nothing
  // here (2026-11-08: a checkout on the remote test machine blocked two stops here). Only a local
  // redirection of its output can write a file here.
  if (/^(?:ssh|scp)(?:\.exe)?$/i.test(String(tokenize(seg)[0] || '').split(/[\\/]/).pop())) {
    const unquoted = seg.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
    REDIRECT.lastIndex = 0;
    while ((m = REDIRECT.exec(unquoted)) !== null) if (isCodeToken(inFolder(m[2], base))) out.push(stripQuotes(m[2]));
    return [...new Set(out)];
  }
  if (afterCheck && isDisplaySegment(seg)) return [];   // callers pass afterCheck for a build/test run or an evidence run
  // The output of a build or test run sent to a file is the run's report, not code it wrote.
  const checkRun = segmentIsVerify(seg) || isEvidenceCommand(seg, msys);
  // 2026-11-18 (round 3): the targets come from redirectTargets, which blanks quoted text first (`=>`, `->` and `>` in
  // a script, a query or a commit message are no redirection). A read-only reporter (git diff/log/show/status,
  // gh pr view/diff, ls) saved to a .txt/.log/.diff/.patch file writes a report, not code; so does `| tee <that>` after one.
  const reporter = isReporter(seg), teeAfterReader = !!afterReader && programArgs(seg).program === 'tee';
  const isReport = (t) => (reporter || teeAfterReader) && REPORT_FILE.test(stripQuotes(t));
  if (!checkRun) for (const t of redirectTargets(seg)) if (!isReport(t) && codeTarget(t, base)) out.push(stripQuotes(t));
  // 2026-11-18 (false edits): the write words are looked for outside quotes (a "copy" in a --set text is no cp),
  // except in a nested shell (`bash -c "cp a b"`).
  const shellWords = /^(?:bash|sh|zsh|dash|pwsh|powershell|cmd)$/.test(programArgs(seg).program);
  if (WRITE_TOOL.test(shellWords ? seg : blankQuoted(seg))) {
    const tokens = tokenize(seg);
    const program = String(tokens[0] || '').split(/[\\/]/).pop().replace(/\.exe$/i, '');
    let written = COPY_PROGRAM.test(program) ? copyWrites(tokens) : null;
    // `docker cp <container>:<file> <dest>` reads a file out of a container: only a local destination is written.
    if (/^(?:docker|podman)$/i.test(program) && /^cp$/i.test(tokens[1] || '')) {
      const rest = tokens.slice(2).filter((t) => !t.startsWith('-'));
      const dest = rest.length > 1 ? rest[rest.length - 1] : null;
      written = dest && !/^[^\s\\/:]{2,}:/.test(dest) ? [dest] : [];
    }
    for (const t of written || tokens) if (!isReport(t) && codeTarget(t, base)) out.push(stripQuotes(t));
  }
  for (const t of deletedPaths(seg)) if (codeTarget(t, base)) out.push(stripQuotes(t));
  out.push(...downloadWrites(seg, base));
  if (interpreterWrites(seg, base).length) out.push('<generated>');
  if (PATHLESS_WRITE.test(seg) || formatterWrites(seg)) out.push('<generated>');
  if (gitContentChange(seg, wide)) out.push(remoteCheckout(seg) ? '<git-remote>' : '<git>');
  return [...new Set(out)];
}

// 2026-11-18 (audit 3 repair): a content change, for the note check's refutation: any change that can alter what a
// checker read after its launch. Wider than isCodePath: every file but prose (.md) and the places that are never
// the project (EXEMPT, the temp folder); a git move, git apply and patch; a shell write to a named non-code file.
// A formatter run (<generated>) is left out, as in noteEditSeq.
function isContentPath(p) {
  p = stripQuotes(p).replace(/[),;]+$/, '');
  // 2026-11-18 (scoped staleness): prose (.md) counts too, with its path: a refutation that cites README.md:1 is
  // cancelled when README.md changes. A change cancels a refutation by its path (see changeCancels), so a prose edit
  // of another file still cancels nothing.
  if (!p) return false;
  p = collapseDots(p.replace(/\\/g, '/')).replace(/^.*(?:^|\/)\.claude\/worktrees\/[^/]+\//i, '');
  if (exempt(p)) return false;
  return !TEMP_DIR.test(p) || inTempWorkTree(p);
}
const WIDE_WRITE = /(^|[\s(])(?:sed\s+(?:-[a-zA-Z]*i|--in-place)|Set-Content|WriteAllText|WriteAllLines|cp\s|mv\s|copy\s|move\s|Copy-Item|Move-Item)/i;
// 2026-11-18 (scoped staleness): returns the paths the segment writes; '' is a change with no known path (git apply,
// patch); [] is no change.
function contentChange(seg, base) {
  const s = String(seg);
  if (/^(?:ssh|scp)(?:\.exe)?$/i.test(String(tokenize(s)[0] || '').split(/[\\/]/).pop())) return [];
  // 2026-11-18 (repair 6): patch and git apply count only as the program of the segment, and a git apply that only
  // checks (--check, --stat, --numstat, --summary) changes no file; the word "patch" in a curl method or a grep is no patch.
  const head = programArgs(s.replace(/^\s*\(\s*/, ''));
  if (head.program === 'patch') return [''];
  if (head.program === 'git') {
    const g = gitSubcommand(head.args);
    if (g.sub === 'apply' && !g.rest.some((a) => /^--(?:check|stat|numstat|summary)$/.test(a))) return [''];
  }
  const hasExt = (t) => /\.[A-Za-z0-9]{1,10}["']*$/.test(String(t)) && isContentPath(inFolder(t, base));
  // 2026-11-18 (repair 3): a shell write or delete of any file, prose too (>, >>, tee, Add-Content, Out-File, rm, git rm,
  // del, Remove-Item), by the same reader check-lock-guard uses; a heredoc body is text, not a command.
  const wrote = segmentWritePaths(withoutHeredocBodies(s)).filter(hasExt);
  if (!WIDE_WRITE.test(s)) return wrote;
  const tokens = tokenize(s);
  const program = String(tokens[0] || '').split(/[\\/]/).pop().replace(/\.exe$/i, '');
  const copied = COPY_PROGRAM.test(program) ? copyWrites(tokens) : null;
  return [...new Set([...wrote, ...(copied || tokens.slice(1)).filter(hasExt).map((t) => stripQuotes(String(t)))])];
}
// 2026-11-18 (repair 6): a git command that moves no file content: a new branch from where it stands, a soft or mixed
// reset, a restore of the index only. It cancels no refutation (the note check only). Every other git form stays a move.
// 2026-12-08 (owner, last fix part 2, B1; test 11 problem 9): the squash the tools print (pre-review.mjs: `git reset --soft
// $(git merge-base <base> HEAD)`) changes no file, yet its `$(` made it an unknown change: every refutation went stale and
// a second note check ran (139 s). A `$(git merge-base …)` or `$(git rev-parse …)` names only a commit: read as one.
const COMMIT_SUBST = /\$\(\s*git(?:\.exe)?\s+(?:merge-base|rev-parse)(?:\s+[^\s()$`;&|<>]+)+\s*\)/g;
function gitMovesNoContent(seg) {
  const s = String(seg).replace(COMMIT_SUBST, 'COMMIT');
  if (/\$\(|`|[<>]\(/.test(s)) return false;
  const { program, args } = programArgs(s.replace(/^\s*\(\s*/, ''));
  if (program !== 'git') return false;
  const { sub, rest } = gitSubcommand(args);
  // Review by Codex (2026-12-08): a substitution may print more than one word (`$(git rev-parse --abbrev-ref HEAD main)`),
  // which turns `checkout -b <name>` into `checkout -b <name> main`. Only a reset, soft or mixed, touches no file whatever
  // words it gets, so only a reset takes a substitution.
  if (s !== String(seg) && sub !== 'reset') return false;
  const flags = rest.filter((a) => a.startsWith('-')), plain = rest.filter((a) => !a.startsWith('-'));
  if (sub === 'checkout') return flags.length === 1 && /^-[bB]$/.test(flags[0]) && plain.length === 1;
  if (sub === 'switch') return flags.length === 1 && /^-[cC]$/.test(flags[0]) && plain.length === 1;
  if (sub === 'reset') return !flags.some((a) => /^--(?:hard|merge|keep)$/.test(a));
  if (sub === 'restore') return flags.some((a) => /^(?:--staged|-S)$/.test(a)) && !flags.some((a) => /^(?:--worktree|-W)$/.test(a) || /^-[A-Za-z]*W/.test(a));
  return false;
}

// A deleted code file changes the code like an edit; a formatter or fixer rewrites the files it is
// given (2026-11-12, audit H14: neither counted, and `eslint --fix` even passed as a check). Judged
// by the program that runs, never by text inside quotes.
const DELETE_PROGRAM = /^(?:rm|rmdir|rd|del|erase|ri|remove-item|rimraf|unlink)$/;
// PowerShell options whose value is not a path.
const VALUE_OPTION = /^-(?:value|encoding|itemtype|filter|include|exclude|inputobject|delimiter|stream|width|erroraction|ea|warningaction|wa)$/i;
function programArgs(seg) {
  const s = String(seg).trim()
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)*/, '')
    .replace(/^(?:sudo|time|env|command|nohup|timeout\s+\d+[smh]?)\s+/, '').replace(/^&\s+/, '');
  const words = tokenize(s);
  return { program: String(words[0] || '').split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase(), args: words.slice(1) };
}
function pathArgs(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (VALUE_OPTION.test(args[i])) { i++; continue; }
    if (!args[i].startsWith('-')) out.push(args[i]);
  }
  return out;
}
function gitSubcommand(args) {
  let i = 0;
  while (i < args.length && /^-[Cc]$/.test(args[i])) i += 2;
  return { sub: String(args[i] || '').toLowerCase(), rest: args.slice(i + 1) };
}
function deletedPaths(seg) {
  const { program, args } = programArgs(seg);
  if (DELETE_PROGRAM.test(program)) return pathArgs(args);
  if (program === 'git') {
    const { sub, rest } = gitSubcommand(args);
    if (sub === 'rm' && !rest.includes('--cached')) return pathArgs(rest);   // --cached keeps the file
  }
  return [];
}
function formatterWrites(seg) {
  const words = verificationWords(seg);
  if (!words.length) return false;
  const { executable: name, args } = verificationTarget(words[0], words.slice(1));
  const has = (re) => args.some((a) => re.test(a));
  if (has(/^--(?:help|version)$/)) return false;
  if (name === 'dotnet') {
    const sub = String(args[0] || '').toLowerCase();
    if (sub === 'format') return !has(/^--verify-no-changes$/);
    if (sub === 'csharpier') return !/^check$/i.test(args[1] || '') && !has(/^--check$/);
    return false;
  }
  if (name === 'csharpier') return !/^check$/i.test(args[0] || '') && !has(/^--check$/);
  if (name === 'prettier') return has(/^(?:--write|-w)$/);
  if (name === 'eslint') return has(/^--fix$/);
  // `npx <tool> --fix|--write`, `npm run lint -- --fix`.
  return /^(?:npx|npm|pnpm|yarn|bun)$/.test(String(words[0]).toLowerCase()) && has(/^--(?:fix|write)$/);
}

// Every file a shell segment writes or deletes, code or not, for check-lock-guard: any change to a
// file git tracks or would add voids a running source-bound check (2026-11-12, audit H14: only code
// paths were refused, so a note or a spec written during a suite lost the whole run). Paths as written.
const NULL_TARGET = /^(?:\/dev\/(?:null|stdout|stderr|tty)|nul:?|\$null|con:?)$/i;
const MOVE_PROGRAM = /^(?:mv|move|move-item|mi|ren|rename|rename-item|rni)$/;
const TOUCH_PROGRAM = /^(?:touch|new-item|ni)$/;
const CONTENT_PROGRAM = /^(?:set-content|sc|add-content|ac|out-file|clear-content|clc)$/;
// Same length as the text, quoted characters blanked: an operator inside quotes is no redirection.
function blankQuoted(s) {
  let out = '', q = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    // 2026-11-18: a backslash escapes the next character (`\"` inside a double-quoted string, `\"` outside quotes).
    if (ch === '\\' && q !== "'" && i + 1 < s.length) { out += q ? '__' : ch + s[i + 1]; i++; continue; }
    if (q) { out += ch === q ? ch : '_'; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") q = ch;
    out += ch;
  }
  return out;
}
function redirectTargets(seg) {
  const s = String(seg), b = blankQuoted(s), out = [];
  for (let i = 0; i < b.length; i++) {
    if (b[i] !== '>') continue;
    if (b[i + 1] === '>') i++;
    if (b[i + 1] === '&') continue;                       // 2>&1, >&2
    let j = i + 1;
    while (j < b.length && /\s/.test(b[j])) j++;
    let k = j;
    let target;
    if (b[j] === '"' || b[j] === "'") { k = b.indexOf(b[j], j + 1); k = k === -1 ? b.length : k + 1; target = stripQuotes(s.slice(j, k)); }
    else {
      while (k < b.length && !/[\s;&|<>()]/.test(b[k])) k++;
      // 2026-12-12 (Codex re-check PR 109 N14): a quoted part inside the word (`hooks/'a b'.js`) loses its quotes.
      target = stripQuotes(s.slice(j, k).replace(/'([^']*)'|"([^"]*)"/g, (m, a, d) => (a === undefined ? d : a)));
    }
    if (target && !NULL_TARGET.test(target)) out.push(target);
    i = Math.max(i, k - 1);
  }
  return out;
}
function segmentWritePaths(seg) {
  const out = redirectTargets(seg);
  const { program, args } = programArgs(seg);
  const tokens = [program, ...args];
  if (DELETE_PROGRAM.test(program) || MOVE_PROGRAM.test(program) || program === 'tee' || program === 'tee-object') out.push(...pathArgs(args));
  else if (TOUCH_PROGRAM.test(program)) { if (!args.some((a, i) => /^-itemtype$/i.test(args[i - 1] || '') && /^directory$/i.test(a))) out.push(...pathArgs(args)); }
  else if (COPY_PROGRAM.test(program)) out.push(...(copyWrites(tokens) || pathArgs(args)));
  else if (program === 'sed' && args.some((a) => /^(?:-[a-zA-Z]*i|--in-place)/.test(a))) {
    // The script is the first plain argument unless -e/-f name it.
    const named = args.some((a) => /^(?:-e|-f|--expression|--file)(?:=|$)/.test(a));
    const files = [];
    for (let i = 0; i < args.length; i++) {
      if (/^(?:-e|-f|--expression|--file)$/.test(args[i])) { i++; continue; }
      if (!args[i].startsWith('-')) files.push(args[i]);
    }
    out.push(...(named ? files : files.slice(1)));
  } else if (CONTENT_PROGRAM.test(program)) {
    const named = args.findIndex((a) => /^-(?:path|literalpath|filepath)$/i.test(a));
    const first = pathArgs(args)[0];
    if (named !== -1 && args[named + 1] !== undefined) out.push(args[named + 1]);
    else if (first !== undefined) out.push(first);
  } else if (program === 'git') {
    const { sub, rest } = gitSubcommand(args);
    if ((sub === 'rm' && !rest.includes('--cached')) || sub === 'mv') out.push(...pathArgs(rest));
  }
  for (const m of String(seg).matchAll(/(?:WriteAll(?:Text|Lines|Bytes)|AppendAll(?:Text|Lines))\(\s*(["'])([^"']+)\1/gi)) out.push(m[2]);
  return [...new Set(out.map(stripQuotes).filter(Boolean))];
}
const GIT_CHANGE = /^<git(?:-remote)?>$/;

// Resolve simple variables assigned earlier in the same command (`W=C:/tmp/x; cp a
// "$W/b.js"`, or PowerShell `$W = "..."`), so a path is judged by its real location.
// Unknown variables stay literal and still count as possible code paths.
// 2026-12-22 (Codex third read of 1.6.5): tool: the shell's name. PowerShell ignores the case of a name (`$N`, then `$n`, is
// one variable). quotes: text in single quotes and an escaped `$` stay as typed, as the shell leaves them.
function expandVariables(segs, tool = '', quotes = false) {
  const vars = new Map(), powershell = tool === 'PowerShell';
  const value = (m, name) => { const k = powershell ? String(name).toLowerCase() : name; return name && vars.has(k) ? vars.get(k) : m; };
  const fill = (s) => s.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, value);
  const parts = powershell ? /'[^']*'|"(?:`[^]|[^"`])*"|`[^]|[^'"`]+/g : /'[^']*'|"(?:\\[^]|[^"\\])*"|\\[^]|[^'"\\]+/g;
  const inside = powershell ? /`[^]|\$\{?([A-Za-z_]\w*)\}?/g : /\\[^]|\$\{?([A-Za-z_]\w*)\}?/g;
  const escape = powershell ? '`' : '\\';
  const expand = (s) => !quotes ? fill(s) : s.replace(parts, (p) => p[0] === "'" || p[0] === escape ? p : p[0] === '"' ? p.replace(inside, value) : fill(p));
  return segs.map(seg => {
    const a = /^\s*(?:export\s+)?\$?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*("[^"]*"|'[^']*'|[^\s;&|]+)\s*$/.exec(String(seg));
    if (a) { vars.set(powershell ? a[1].toLowerCase() : a[1], stripQuotes(expand(a[2]))); return String(seg); }
    return expand(String(seg));
  });
}
const fillShellNames = (segs, tool) => expandVariables(segs, tool, true);

// Every git content change is '<git>' here: a move to a remote ref still changes the
// working tree (check-lock-guard refuses it while a check runs on that tree).
function shellEditPaths(cmd) {
  const out = [];
  const segs = expandVariables(splitSegments(cmd));
  // 2026-11-18 (false edits): a name is judged in the folder the command moved into, when that is a temp folder.
  const folder = commandFolder(segs);
  if (heredocWriteSegment(segs, cmd, folder.base) !== -1) out.push('<generated>');
  for (let i = 0; i < segs.length; i++) out.push(...segmentEditPaths(segs[i], i > folder.from ? folder.base : undefined, i + 1 < segs.length && readsStdin(segs[i + 1]), i > 0 && (segmentIsVerify(segs[i - 1]) || isEvidenceCommand(segs[i - 1])), i > 0 && isReporter(segs[i - 1])).map((p) => GIT_CHANGE.test(p) ? '<git>' : p));
  return [...new Set(out)];
}

// check-lock-guard: every file a shell command writes or deletes, resolved in the folder its segment
// runs in (a `cd` earlier in the command, else the tool's folder). opts: { cwd, tool, home, tmp }.
// A path that cannot be resolved literally (a variable) is left out, as before; a glob names the files it matches.
function shellWriteTargets(cmd, opts = {}) {
  return writeTargets(cmd, opts, segmentWritePaths);
}
// 2026-12-12 (PR 1 review): the files a command's redirections (`>`, `>>`) write, and nothing its program does itself.
// policy-guard reads this for git, gh and tool runners, whose own writes (git mv, a formatter) keep their old answers.
function shellRedirectTargets(cmd, opts = {}) {
  return writeTargets(cmd, opts, (seg) => [...new Set(redirectTargets(seg).map(stripQuotes).filter(Boolean))]);
}
function writeTargets(cmd, opts, pathsOf) {
  const records = parseCommand(cmd, opts);
  // 2026-12-12 (Codex re-check PR 109 N14): in Bash a glob character inside quotes or after a backslash is itself
  // (`'hooks/welcom[e].js'` names that file only); it is masked here so no step below reads it as a pattern.
  const texts = expandVariables(records.map((r) => opts.tool === 'Bash' ? maskQuotedGlobs(r.text) : r.text), opts.tool);
  const out = [];
  records.forEach((rec, i) => {
    for (const p of pathsOf(texts[i])) {
      // 2026-12-12 (Codex re-check PR 109 N13): one name that cannot be judged never drops the others.
      try {
        const cwd = rec.cwd == null ? opts.cwd : rec.cwd;
        const resolved = shellPath(p, cwd, opts);
        if (resolved) out.push({ path: unmaskGlobs(resolved), shown: unmaskGlobs(p) });
        // 2026-12-12 (Codex review PR 109 F20): a glob (`sed -i … src/*.js`) was dropped, so the files the shell
        // rewrote through it were never checked. It names the files it matches on disk now.
        else out.push(...globTargets(p, cwd, opts));
      } catch (e) { /* this name alone is left out */ }
    }
  });
  return out;
}

// A quoted or backslash-escaped glob character, as a private-use character that no pattern step reads (unmaskGlobs
// turns it back). Bash rules: single and double quotes both keep * ? [ ] literal.
const GLOB_MASK = { '*': String.fromCharCode(0xE000), '?': String.fromCharCode(0xE001), '[': String.fromCharCode(0xE002), ']': String.fromCharCode(0xE003) };
const GLOB_MASKED = new RegExp('[' + String.fromCharCode(0xE000) + '-' + String.fromCharCode(0xE003) + ']', 'g');
function maskQuotedGlobs(s) {
  s = String(s == null ? '' : s);
  let out = '', q = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === q) { q = null; out += ch; }
      else if (q === '"' && ch === '\\' && i + 1 < s.length) { out += ch + (GLOB_MASK[s[i + 1]] || s[i + 1]); i++; }
      else out += GLOB_MASK[ch] || ch;
      continue;
    }
    if (ch === '"' || ch === "'") { q = ch; out += ch; continue; }
    if (ch === '\\' && GLOB_MASK[s[i + 1]]) { out += GLOB_MASK[s[i + 1]]; i++; continue; }
    out += ch;
  }
  return out;
}
function unmaskGlobs(s) { return String(s).replace(GLOB_MASKED, (c) => '*?[]'[c.charCodeAt(0) - 0xE000]); }

// The existing files a shell glob (*, ?, [..]) matches, as { path, shown }, read from the disk (no shell runs); at most
// GLOB_CAP. A pattern with anything else shellPath cannot resolve (a variable, braces, a remote path) names nothing.
// Like Bash, a name that starts with a dot matches only a pattern part that starts with a dot.
const GLOB_CAP = 100;
function globTargets(p, cwd, opts = {}) {
  p = String(p == null ? '' : p);
  if (opts.remote || !/[*?[]/.test(p) || /[$%`{},]|::/.test(p)) return [];
  const win = opts.platform ? opts.platform === 'win32' : !!proc && proc.platform === 'win32';
  const parts = p.split(win || opts.tool !== 'Bash' ? /[\\/]/ : /\//);
  const first = parts.findIndex((s) => /[*?[]/.test(s));
  const lead = first === 0 ? '.' : parts.slice(0, first).join('/') || '/';
  let base = shellPath(lead, cwd, opts);
  if (!base) return [];
  base = unmaskGlobs(base);                         // a quoted glob character (maskQuotedGlobs) is itself
  const glob = (s) => {
    let re = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const close = ch === '[' ? s.indexOf(']', i + 2) : -1;
      if (ch === '*') re += '[^/\\\\]*';
      else if (ch === '?') re += '[^/\\\\]';
      else if (close !== -1) {
        const body = unmaskGlobs(s.slice(i + 1, close));
        re += '[' + (/^[!^]/.test(body) ? '^' + body.slice(1) : body).replace(/[\\\]]/g, '\\$&') + ']';
        i = close;
      } else re += unmaskGlobs(ch).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    // 2026-12-12 (Codex re-check PR 109 N13): a range out of order (`[z-a]`) threw and dropped every target of the
    // command. As in Bash, such a pattern matches no name.
    try { return new RegExp('^' + re + '$', win ? 'i' : ''); } catch (e) { return null; }
  };
  const under = (a, b) => !a ? b : a.endsWith('/') ? a + b : a + '/' + b;
  let found = [{ abs: base, shown: first === 0 ? '' : unmaskGlobs(lead) }];
  for (let k = first; k < parts.length && found.length; k++) {
    const seg = parts[k];
    if (seg === '') continue;
    const next = [];
    for (const f of found) {
      if (!/[*?[]/.test(seg)) { next.push({ abs: path.join(f.abs, unmaskGlobs(seg)), shown: under(f.shown, unmaskGlobs(seg)) }); continue; }
      let names;
      try { names = fs.readdirSync(f.abs); } catch (e) { continue; }
      const re = glob(seg);
      if (!re) continue;
      for (const n of names.sort()) {
        if (n.startsWith('.') && !seg.startsWith('.')) continue;
        if (re.test(n)) next.push({ abs: path.join(f.abs, n), shown: under(f.shown, n) });
        if (next.length >= GLOB_CAP) break;
      }
      if (next.length >= GLOB_CAP) break;
    }
    found = next;
  }
  const exists = (f) => { try { fs.statSync(f); return true; } catch (e) { return false; } };
  const hits = found.filter((f) => exists(f.abs)).slice(0, GLOB_CAP).map((f) => ({ path: f.abs, shown: f.shown }));
  if (hits.length) return hits;
  // Bash passes a pattern that matches nothing on as written: a real name with brackets (`app/[id]/page.tsx`).
  const literal = path.join(base, ...parts.slice(first).filter(Boolean).map(unmaskGlobs));
  return exists(literal) ? [{ path: literal, shown: unmaskGlobs(p) }] : [];
}

// ---------------------------------------------------------------------------
// Did a verify command PASS? Judged from its recorded result.
// ---------------------------------------------------------------------------

const FAIL_MARKERS = [
  /^Exit code [1-9]\d*/m,
  /Build FAILED/i,
  /\b[1-9]\d* Error\(s\)/,
  /\berror (CS|MSB|TS|NU|NETSDK)\d{3,5}\b/,
  /\bFailed!\s/,                        // dotnet test summary on failure
  /Test Run Failed/i,
  /\b[1-9]\d* failed\b/i,               // pytest / vitest / jest tallies
  /npm ERR!|npm error\b|ELIFECYCLE/,
  /error during build/i,
  /✖\s+\d+\s+problems?\s*\([1-9]\d*\s+errors?\b/, // warnings are not errors
  /Traceback \(most recent call last\)/,
  /FAILED \(failures=/,
  /(?:BUILD|TEST|TSC|ESLINT|LINT|TYPECHECK|SETUP|CLEANUP)_EXIT=(?:[1-9]|-\d)/,
  /The build failed\./i,
  // red-proof.mjs proved nothing. Its exit code is lost behind a pipe (`… | tail`), so its own verdict counts.
  /RED-PROOF: (?:NOT PROVED|NOT RED|SETUP|TIMEOUT|REMOTE-DOWN|ENVIRONMENT)\b/,
  /RED-PROOF: (?:RED CHECK|ROUND) ✗/,   // 2026-12-22: a failed red check or round behind a tail passed by its GREEN line
  /^\s*GREEN ✗/m,
  // One failed test, as each runner lists it: a display tail can keep these lines and cut the summary
  // (2026-11-12, audit H4). vitest/jest ` FAIL  file > case` and `× case`; dotnet `Failed Name [12 ms]`
  // and xUnit `[FAIL]`; node:test `✖ case` (not eslint's `✖ N problems`, whose warnings are no failure),
  // its `ℹ fail N` summary and TAP `not ok` (not a TODO/SKIP one).
  /^\s*FAIL\s+\S/m,
  /^\s*× \S/m,
  /^\s*Failed [\w.`+<>,-]+(?:\([^)\n]*\))? \[/m,
  /\[FAIL\]/,
  /^\s*✖ (?!\d+ problems?\b)\S/m,
  /^\s*ℹ fail [1-9]/m,
  // Round 4: indented too, as evidence.mjs's summary of a TAP run shows them (and a nested subtest's line).
  /^\s*# fail [1-9]/m,
  /^\s*not ok \d+(?![^\n]*#\s*(?:TODO|SKIP)\b)/m,
  // MSBuild's own error line for any analyzer or generator code (`x.cs(23,5): error RMG012: …`): a build
  // with one passed behind `| grep … | head` in a real session (2026-11-12).
  /\): error [A-Z]{2,}\d{2,}\s*:/,
];
// The tool's own exit-code line: no proof either way when something after the check hides its code.
const EXIT_LINE = FAIL_MARKERS[0];

// What each runner prints only when all of its tests passed. Behind a display tail the summary is the
// only proof left (2026-11-12, audit H4); a runner with no marker here gets no credit there.
const PASS_MARKERS = {
  vitest: [/^\s*Tests\s+\d+ passed\b/m],
  jest: [/^Tests:\s+(?:\d+ (?:skipped|todo), )*\d+ passed, \d+ total/m],
  'node-test': [/^\s*ℹ fail 0\s*$/m, /^# fail 0\s*$/m],
  'dotnet-test': [/\bPassed!\s/, /\bFailed:\s+0\b/, /^\s*Test Run Successful\./m],
  'dotnet-build': [/\bBuild succeeded\b/, /^\s*0 Error\(s\)/m],
  'red-proof': [/^\s*GREEN ✓/m],
  'red-round': [/^RED-PROOF: ROUND ✓/m],
};
PASS_MARKERS['js-test'] = [...PASS_MARKERS.vitest, ...PASS_MARKERS.jest, ...PASS_MARKERS['node-test']];
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

function resultText(block, entry) {
  let s = '';
  if (block) {
    if (typeof block.content === 'string') s += block.content;
    else if (Array.isArray(block.content)) {
      for (const c of block.content) if (c && typeof c.text === 'string') s += c.text + '\n';
    }
  }
  const t = entry && entry.toolUseResult;
  if (t && typeof t === 'object') {
    if (typeof t.stdout === 'string') s += '\n' + t.stdout;
    if (typeof t.stderr === 'string') s += '\n' + t.stderr;
    if (typeof t.task?.output === 'string') s += '\n' + t.task.output;
  }
  return s;
}

// 2026-11-18 (stop gate promise, finding 6): failure-SHAPED words in the output of a run that passed: a log line
// "3 failed rows listed", a passing test named "... 2 failed checks ...". The runner's own exit code (0, visible)
// and its own pass line outrank such words; the strong markers (Build FAILED, Failed!, an exit-code line, npm ERR!,
// a test listed as failed) always count. Hidden exit codes keep every marker (see hiddenVerificationResult).
const LOOSE_FAIL = new Set(FAIL_MARKERS.filter((re) => [/\b[1-9]\d* failed\b/i, /\[FAIL\]/, /\berror (CS|MSB|TS|NU|NETSDK)\d{3,5}\b/, /\): error [A-Z]{2,}\d{2,}\s*:/].some((x) => x.source === re.source)));
const RUNNER_PASS_LINES = [].concat(...Object.values(PASS_MARKERS));
function verifyFailed(text, isError, exitZero) {
  if (isError) return true;
  const t = String(text || '').replace(ANSI, '');
  const loose = exitZero === true && RUNNER_PASS_LINES.some((re) => re.test(t));
  return FAIL_MARKERS.some((re) => !(loose && LOOSE_FAIL.has(re)) && re.test(t));
}

// 2026-11-18 (finding 2): a run that tested nothing earns no credit: a mistyped filter ("No test matches the given
// testcase filter"), go's "[no tests to run]", jest's "No tests found", vitest's "No test files found", pytest's
// "no tests ran", a total of 0. Not when the same output also shows tests that passed (several test projects).
const NO_TEST_RAN = /\bNo tests? (?:matches|found|files? found|is available|to run|ran)\b|\[no tests to run\]|\bcollected 0 items\b|\bTotal(?: tests)?:\s+0\b|^\s*(?:ℹ |# )tests 0\s*$|\bTests:\s+0 total\b|^\s*Tests\s+no tests\b|\bPassed:\s+0,\s+Skipped:\s+\d+,\s+Total:\s+0\b/im;
const SOME_TEST_PASSED = /\bPassed:\s+[1-9]|\bTests\s+(?:\d+ \w+ \| )?[1-9]\d* passed|\bTests:.*\b[1-9]\d* passed|^\s*(?:ℹ |# )pass [1-9]|^\s*\d+ passed\b|\b[1-9]\d* passed\b/im;
function noTestRan(text) {
  const t = String(text || '').replace(ANSI, '');
  return NO_TEST_RAN.test(t) && !SOME_TEST_PASSED.test(t);
}

function userRejected(block, entry) {
  if (entry && entry.toolDenialKind) return true;
  const t = block && typeof block.content === 'string' ? block.content : '';
  return /doesn't want to proceed|user rejected|was rejected/i.test(t);
}

// ---------------------------------------------------------------------------
// Transcript loading. The whole session counts, read line by line, never as one
// string (2026-11-12, audit H17: above 80 MB only the last 16 MB was read, so an
// older reviewer run, check, failure or edit vanished; one session is 426 MB).
// What the scan learned is kept in a small cache per transcript (see below), so
// a later hook call reads only the bytes appended since.
// ---------------------------------------------------------------------------

// Each complete ('\n'-ended) line of the bytes [start, end) of an open file, to onLine. Returns the
// offset after the last complete line, and the bytes after it (a last line still being written, or a
// file that does not end with a newline) for the caller to judge.
const READ_CHUNK = 8 * 1024 * 1024;
// The host's copies of API requests are most of a long transcript's bytes and never events (see
// feedLine): such a line is passed over before it is even decoded. So are its backups of edited files
// (`file-history-snapshot` / `-delta`: no message, never an event; 2026-11-12: 256 of a 450 MB session).
const REQUEST_COPY = Buffer.from('{"type":"api-request');
const HISTORY_COPY = Buffer.from('{"type":"file-history-');
// onChunk(done), when given, runs after each chunk, when every line before done has been judged.
function readLines(fd, start, end, onLine, onChunk) {
  const buf = Buffer.allocUnsafe(Math.max(1, Math.min(READ_CHUNK, end - start)));
  let pos = start, done = start, pieces = [];
  while (pos < end) {
    const n = fs.readSync(fd, buf, 0, Math.min(buf.length, end - pos), pos);
    if (!(n > 0)) break;
    const data = buf.subarray(0, n);
    let from = 0, nl;
    while ((nl = data.indexOf(10, from)) !== -1) {
      const bytes = pieces.length ? Buffer.concat([...pieces, data.subarray(from, nl)]) : data.subarray(from, nl);
      pieces = [];
      from = nl + 1;
      done = pos + from;
      if (bytes.length >= REQUEST_COPY.length && bytes.compare(REQUEST_COPY, 0, REQUEST_COPY.length, 0, REQUEST_COPY.length) === 0) continue;
      if (bytes.length >= HISTORY_COPY.length && bytes.compare(HISTORY_COPY, 0, HISTORY_COPY.length, 0, HISTORY_COPY.length) === 0) continue;
      onLine(bytes.toString('utf8'), done);
    }
    if (from < n) pieces.push(Buffer.from(data.subarray(from)));   // the buffer is reused: keep a copy
    pos += n;
    if (onChunk) onChunk(done);
  }
  return { done, tail: pieces.length ? Buffer.concat(pieces).toString('utf8') : '' };
}

function readBytes(fd, start, length) {
  const buf = Buffer.alloc(Math.max(0, length));
  const n = length > 0 ? fs.readSync(fd, buf, 0, length, start) : 0;
  return buf.subarray(0, n);
}

// ---------------------------------------------------------------------------
// Scan: last qualifying code edit, last PASSING verify, last FAILED verify, and
// last gate verdict line — all as sequence numbers in true block order.
//
// Edits and verifies are credited when their RESULT arrives (a tool use the
// user rejected, or an Edit that errored, changed nothing). A shell command
// that both edits and verifies is ordered by segment: `sed -i … && dotnet
// build` verifies AFTER its edit; `dotnet build; sed -i …` does not.
// ---------------------------------------------------------------------------

// A line can matter only if it holds one of these. Plain substring searches: one regex alternation
// over long result lines cost seconds on a 449 MB session (2026-11-12).
// The last four (2026-11-12): a reviewer's hand-back, a NOTE outcome line, and a push command handed over
// in a code block (see "Reviewer notes" below). A report's RECOMMEND line is in a tool result: it passes already.
const MAYBE_PARTS = ['"tool_use"', '"tool_result"', 'GATE:', 'REVIEW:', 'CHECK RETIRED:', 'PROBE EXPECTED:', '"commandMode":"task-notification"', '<task-notification>',
  'Subagent hand-back', 'NOTE ', 'git push', 'gh pr create'];
const maybeLine = (l) => MAYBE_PARTS.some((part) => l.includes(part));
// A message the user may have typed: a user entry, or a prompt the host queued while the assistant worked.
const maybeHuman = (l) => l.includes('"type":"user"') || l.includes('"commandMode":"prompt"');
const GATE_RE = /^GATE:\s*(PASS|FAIL)\b/gm;
const REVIEW_RE = /^REVIEW:\s*(PASS|FAIL)\b/gm;
// An explicit, auditable retirement of a completed failed check that cannot
// legitimately pass (a typo, an obsolete target). It clears that failure only
// after the named replacement check passes later; see gate command-evidence.md.
// The Sanad Step 3.5 reviewer prompt starts with this marker; only such an agent
// run, launched after the last change and completed, backs a REVIEW verdict.
const REVIEWER_PROMPT = /^\s*You are the independent reviewer\b/i;
// The expert seats (2026-11-16): launched without that marker, a run of one is an expert run. Its report gives
// only its questions for the user as notes, and it never counts as a reviewer run.
const EXPERT_AGENTS = new Set(['braintrust-expert', 'braintrust-expert-sonnet', 'routing-boss', 'second-look', 'note-checker']);
// 2026-12-10 (owner, plugin PR): a plugin agent's type is `sanad:<name>`; the bare name still counts (older sessions).
const agentName = (type) => String(type || '').replace(/^sanad:/, '');
// The seat of a run (2026-11-17, review score): several reviewers run per task and nobody measured which
// one earns its time. Each note keeps the seat that wrote it (res.reviewNoteSeats, same index as the note),
// so skills/gate/scripts/review-score.mjs can count, per seat, the notes that led to a change.
// A re-check is read first: real re-check prompts also say "FRESH EYES re-check after a fix round" or
// "re-check (whole-diff pass on the changed lines only)", and one said it only in its Agent description.
function reviewerSeat(prompt, description) {
  if (/re-check/i.test(prompt) || /re-check/i.test(description)) return 're-check';
  if (prompt.includes('FRESH EYES')) return 'fresh eyes';
  if (/risk files pass/i.test(prompt)) return 'risk files';
  if (/whole-diff pass/i.test(prompt)) return 'whole diff';
  return 'reviewer';
}
// An expert's prompt starts `Seat: <name>`: the name up to the first comma or full stop, in lower case. A
// bracket, a long dash or a colon ends it too ("Seat: Skeptic (workflow audit)." is the skeptic), so one
// seat keeps one name across tasks. A boss, or a prompt that names no seat, is 'expert'.
const SEAT_NAME = /^\s*Seat:[ \t]*([^,.(:—–\n]{1,60})/i;
function expertSeat(prompt) {
  const m = SEAT_NAME.exec(prompt);
  const name = m ? m[1].replace(/\s+/g, ' ').trim().toLowerCase() : '';
  return name ? 'expert: ' + name : 'expert';
}
// A report read from a file (the other engine's review) has no agent run: this is its seat.
const FILE_SEAT = 'file report';
const RETIRE_RE = /^CHECK RETIRED:\s*(\{.*\})\s*$/gm;
// A review probe: a test written to FAIL because it proves someone else's bug
// (e.g. a PR under review). Declared after its red run, it quiets the STOP hook
// only — the push guard still counts it as a failure, so nothing ships red.
const PROBE_RE = /^PROBE EXPECTED:\s*(\{.*\})\s*$/gm;
function commandIdentity(text) { return identitySegments(splitSegments(String(text || ''))).map(verificationIdentity).join(' ; ').trim().replace(/\s+/g, ' '); }
// 2026-12-11 (owner, PR 1 item 5): the identity of a check for the stop gate: the folder it ran in (its leading `cd`
// joined to the tool's folder, else the tool's folder) and its command words without that `cd`. `cd /r && npm test`
// and `npm test` run in /r are the same check; a later pass of it means the failure is no failed check at the stop.
// The push guard keeps the whole-command identity (verifyKey): a bundle is still the whole bundle there and here.
// '' when the folder cannot be known (no folder, a variable, `cd -`): no other run is the same check then.
function checkFolder(dir) {
  let s = String(dir || '').replace(/\\/g, '/');
  if (!/^(?:[A-Za-z]:\/|\/)/.test(s)) return '';
  s = path.posix.normalize(s).replace(/(?<=.)\/+$/, '');
  return proc && proc.platform === 'win32' ? s.toLowerCase() : s;
}
// 2026-12-16 (Codex review PR 113, family 1, round 2; owner: "trust only receipts"): item 36's setup-step list, which read
// a shell command's words to leave a setup step out of the check (here and for the push), is gone: such a command keeps
// main's identity. A setup step alone is still no check (VERIFY_BODY names none, as on main).
function checkIdOf(cwd, segs, gitBash) {
  const kept = identitySegments(segs);
  let dir = String(cwd || ''), at = 0;
  for (; at < kept.length; at++) {
    const cd = /^\s*(?:cd|Set-Location|pushd)\s+(?:\/d\s+)?("[^"]+"|'[^']+'|[^\s;&|]+)\s*$/i.exec(String(kept[at]));
    if (!cd) break;
    dir = joinFolder(cd[1], dir, gitBash);
    if (!dir) return '';
  }
  const folder = checkFolder(dir);
  const words = kept.slice(at).map(verificationIdentity).join(' ; ').trim().replace(/\s+/g, ' ');
  return folder && words ? folder + '\n' + words : '';
}
// The same for an evidence.mjs receipt: its own folder and its [executable, ...args].
function receiptCheckId(record) {
  const folder = checkFolder(record && record.cwd);
  const words = record && Array.isArray(record.args) ? [record.executable, ...record.args].map(String).join(' ').trim().replace(/\s+/g, ' ') : '';
  return folder && words ? folder + '\n' + words : '';
}
// A command named in a CHECK RETIRED / PROBE EXPECTED line: its identity, or the text
// exactly as written. The stop message shows a check's identity without its quotes, so
// that shown text, read again as a command, splits a quoted `a && b` or `s/x;y/` into
// other segments and never matched (2026-11-09). The shown text itself is compared as is.
function namedCommand(text) {
  return [commandIdentity(text), String(text || '').trim().replace(/\s+/g, ' ')].filter(Boolean);
}

// A result whose fields say its task still runs (TaskOutput timed out or not ready, or the task's own status); see settle.
const pollRunning = (t) => /^(timeout|not_ready)$/.test(t.retrieval_status || '') || /^(running|pending|queued)$/.test(t.task?.status || '');
function verificationResult(block, entry) {
  const t = entry.toolUseResult || {};
  const text = resultText(block, entry);
  const exit = t.task?.exitCode ?? t.exitCode ?? t.exit_code;
  const exitSeen = exit !== undefined && exit !== null;
  if (verifyFailed(text, block.is_error === true, !exitSeen || Number(exit) === 0) || t.interrupted === true ||
      (exitSeen && Number(exit) !== 0) ||
      /^(failed|killed|cancelled|canceled)$/.test(t.task?.status || '')) return 'failed';
  if (stillRunning(t, text)) return 'pending';
  // A run that tested nothing proves nothing: no credit, no failure (finding 2, 2026-11-18).
  if (noTestRan(text)) return 'none';
  return 'passed';
}
function stillRunning(t, text) {
  return !!(t.backgroundTaskId || t.background_task_id || pollRunning(t) ||
    /running in background|running in the background|command still running/i.test(text));
}

// A check whose exit code was hidden (see hiddenCheckRunners): a failure line fails it, every check's
// own pass marker passes it, anything else proves nothing ('none': no credit, no failure). A non-zero
// exit still fails it when the last step is a real one (a setup or cleanup step failed).
function hiddenVerificationResult(block, entry, hidden) {
  const t = entry.toolUseResult || {};
  const text = resultText(block, entry).replace(ANSI, '');
  const exit = t.task?.exitCode ?? t.exitCode ?? t.exit_code;
  const nonZero = block.is_error === true || (exit !== undefined && exit !== null && Number(exit) !== 0) || t.task?.status === 'failed' || EXIT_LINE.test(text);
  if (FAIL_MARKERS.some((re) => re !== EXIT_LINE && re.test(text)) || t.interrupted === true ||
      /^(killed|cancelled|canceled)$/.test(t.task?.status || '') || (hidden.realExit && nonZero)) return 'failed';
  if (stillRunning(t, text)) return 'pending';
  if (noTestRan(text)) return 'none';
  // 2026-12-22 (Codex second read of 1.6.5): as many pass lines as the command has checks that print such a line; one line
  // passed two runs of a test tool, also when the other one's lines were cut. The host may give the same output twice: each
  // copy is counted alone.
  const runners = hidden.runners || [], all = [...runners, ...(hidden.seen || [])];
  const copies = [resultText(block, null), t.stdout, t.task?.output].map((s) => String(s || '').replace(ANSI, ''));
  const lines = (re) => Math.max(...copies.map((s) => (s.match(new RegExp(re.source, re.flags + 'g')) || []).length));
  // 2026-12-22 (Codex third read of 1.6.5): one Vitest line and one Jest line are no pass of two npm checks, on purpose: one
  // npm script may run both tools and print both lines, and the other check may have failed or never run behind its filter.
  // Joined by `&&` with nothing after them, the exit code tells, and both count.
  return runners.length && runners.every((r) => {
    const own = PASS_MARKERS[r] || [], needed = all.filter((x) => (PASS_MARKERS[x] || []).some((re) => own.includes(re))).length;
    return own.length > 0 && Math.max(...own.map(lines)) >= needed;
  }) ? 'passed' : 'none';
}

// ---------------------------------------------------------------------------
// Red-proof runs (2026-11-15). red-proof.mjs --then-green first runs the changed tests on the tree as it is.
// When that green run passed, the tests ran green after the launch, whatever the proof said next: NOT RED or
// a break not caught is the proof's own failure, still a failed check for the push guard, but no missing test
// run for the stop gate. A proof run in the background with its output sent to a file (`… > proof-run.out
// 2>&1; echo "exit $?" >> proof-run.out`) shows no line of its own here, so its green run never counted: the
// stop asked for a check three times in one task. red-proof writes one record per --then-green run when it
// ends (skills/gate/scripts/run-record.mjs: <state>/proof/runs/<start ms>-<pid>.json). When the result shows
// no line of the proof's own, that record decides, if it is this run's: the same arguments, started after
// the launch and ended before the result, and its tree the same at its start and its end. A proof never
// makes an evidence receipt: the push guard still needs evidence.mjs.
// ---------------------------------------------------------------------------
const GREEN_PASSED = /^\s*GREEN ✓|^RED-PROOF: ROUND ✓/m;
const GREEN_FAILED = /^\s*GREEN ✗/m;
const ROUND_FAILED = /^RED-PROOF: ROUND ✗/m;   // which of its proofs failed, and how, may be cut from the output
// The proof stopped for a reason that is not the code: nothing it said about green counts.
const PROOF_STOPPED = /RED-PROOF: (?:SETUP|ENVIRONMENT|TIMEOUT|REMOTE-DOWN|RESTORE FAILED|failed —)/;
// The host's times and the proof's own clock are the same machine's; a little room for rounding.
const RUN_SLACK_MS = 2000;
// What a proof's own lines say about its green run: true (passed), false, or null (no line about it).
function greenInText(text) {
  if (GREEN_FAILED.test(text) || PROOF_STOPPED.test(text) || ROUND_FAILED.test(text)) return false;
  return GREEN_PASSED.test(text) ? true : null;
}
// A proof's arguments in one comparable form. A word the shell changes in another way than the ones below (`~`, a variable
// set outside the command) does not match: no record, so no credit, as before.
// 2026-12-22 (Codex second read of 1.6.5): /c/ is C:/ only for words typed in Git Bash on Windows (gitBash), which hands the
// tool C:/. PowerShell's /c/shop is the folder C:\c\shop, and a record's own argv is never changed.
// 2026-12-21 (Codex review of 1.6.5, A3), and since 2026-12-22 for a single proof too: a run record keeps red-proof's own
// argv, which is the typed words on every system, so case is kept (a path on Linux or macOS names another file in another
// case). Only on Windows: a backslash is a folder separator, and a drive letter's case does not matter.
function proofWords(words, gitBash) {
  const win = !!proc && proc.platform === 'win32';
  return words.map((w) => {
    const s = gitBash ? String(w).replace(/^\/([A-Za-z])(?=\/|$)/, '$1:') : String(w);
    return win ? s.replace(/\\/g, '/').replace(/^[a-z](?=:(?:\/|$))/, (d) => d.toUpperCase()) : s;
  });
}
// 2026-12-21 (owner, 1.6.5 item 6): "a proof record PROVED on this exact tree, or a red check passed on it, counts as the
// passing run of that side's changed tests". One background command ran the page proof and then the server proof (each
// `node $G/red-proof.mjs … 2>&1 | grep …`); both records say PROVED with green on one unchanged tree, yet a note's fixed
// line was refused twice for lack of a passing run: a proof counted only as the single check of its command. Now a command
// whose checks are ALL red-proof runs (nothing else that tests: a vitest or an ssh beside them keeps the old rule) gives
// each proof's own arguments (`each`); proofsResult reads each one's own record. No `args`, so no single-proof path can
// take it for one proof. `shown` is false: the result holds more than one proof's lines.
// 2026-12-21 (Codex review of 1.6.5, A3): `each` keeps the words as typed (proofWords), and `dirs` the folder each proof
// ran in (the tool's folder and the `cd` steps before it; '' when it cannot be followed), so a record of the same words
// run in another work tree is never this command's (see proofsResult).
// 2026-12-22 (Codex second read of 1.6.5): the folder is '' too for a proof that is no plain step (sureSteps). `repos`: the
// folder each proof's own --repo names, '' when it is not written once and plainly. A single proof has its folder too
// (`dir`): the record of the same words run in another folder at the same time passed it.
function proofLaunch(segs, expanded, at, blk, cwd) {
  const checks = segs.map((s, i) => i).filter((i) => segmentIsVerify(segs[i]));
  if (!checks.length || !checks.every((i) => /^red-/.test(checkRunner(segs[i])))) return null;
  const gitBash = blk.name === 'Bash' && !!proc && proc.platform === 'win32';
  const steps = sureSteps(String(blk.input.command || ''), blk.name, cwd, (seg, i) => checks.includes(i));
  const dirs = checks.map((i) => (steps[i] && steps[i].sure ? steps[i].dir : ''));
  const repoOf = (words, dir) => {
    const own = words.includes('--') ? words.slice(0, words.indexOf('--')) : words, n = own.indexOf('--repo');
    return n !== -1 && n === own.lastIndexOf('--repo') ? joinFolder(own[n + 1] || '', dir, gitBash) : '';
  };
  if (checks.length > 1) {
    const typed = checks.map((i) => stripRedirects(verificationWords(expanded[i])).slice(2));
    const repos = typed.map((words, k) => (dirs[k] ? repoOf(words, dirs[k]) : ''));
    return { each: typed.map((words) => proofWords(words, gitBash)), dirs, repos, at: String(at || ''), shown: false };
  }
  const help = maybeHelp(segs[checks[0]], fillShellNames(segs, blk.name)[checks[0]]) ? { maybeHelp: true } : {};
  // shown: the result holds the proof's own lines and nothing else. The proof ends the command, only a `cd`
  // stands before it, and its output goes to no file (2026-11-19; see proofRefusedShown).
  const last = checks[0] === segs.length - 1 && segs.slice(0, checks[0]).every((s) => leadingSegment(s));
  const toFile = tokenize(segs[checks[0]]).some((w) => !/^\d*>&(?:\d+|-)$/.test(w) && /^(?:&>|\d*>>?|<)/.test(w));
  const words = stripRedirects(verificationWords(expanded[checks[0]])).slice(2), dir = steps[checks[0]].folder;
  return { ...help, args: proofWords(words, gitBash), dir, repos: [repoOf(words, dir)], at: String(at || ''), shown: last && !toFile };
}

// A usage refusal of red-proof (2026-11-19). A mistyped option ended the proof in two seconds with exit 2
// and ran nothing. The scan read that as a failed check, so the push guard asked for a CHECK RETIRED line.
// Such a run is no result now: no credit, no failure, as a run that tested nothing already is. red-proof
// prints this exact line last, and only for a usage refusal. A refusal that judged the break plan (a break
// that matches twice, an unproven break) does not print it and stays a failed check.
const PROOF_REFUSED = 'RED-PROOF: REFUSED — nothing ran';
// The proof's own exit code is 2 and nothing else in the result says failed. Never when a later step hides
// the code (rec.hidden): then only the run record can say it.
function proofExitTwo(rec, t, text) {
  if (rec.hidden) return false;
  const exit = t.task?.exitCode ?? t.exitCode ?? t.exit_code ?? (/^Exit code (-?\d+)/m.exec(text) || [])[1];
  if (exit === undefined || exit === null || Number(exit) !== 2) return false;
  return !FAIL_MARKERS.some((re) => re !== EXIT_LINE && re.test(text)) && !/RED-PROOF: PROVED\b/.test(text);
}
// The result itself shows the refusal: exit 2, and its last line is exactly the refusal line.
function proofRefusedShown(rec, t, text) {
  if (!rec.proof.shown || !proofExitTwo(rec, t, text)) return false;
  const rows = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter(Boolean);
  return rows.length > 0 && rows[rows.length - 1] === PROOF_REFUSED;
}
// The run's own record says the same: exit 2, the refusal line as its last RED-PROOF line, no green run.
function proofRefusedRecord(run) {
  return run.exit === 2 && run.verdict === PROOF_REFUSED && run.green === 'none';
}

// This run's record, or null: one record only, of the same arguments, that started after the launch and
// ended before the result came (doneAt). No times, no state folder, or two such records: null.
// 2026-12-21 (Codex review of 1.6.5, A3), and since 2026-12-22 for a single proof too: the record's own folder (run.cwd) must
// be `dir`, the folder that proof ran in; a record of another folder is not looked at. A folder that is not known ('') finds
// a record of any folder, and the caller gives it no credit: only its failure counts.
function proofRunRecord(st, proof, doneAt) {
  const from = Date.parse(proof.at || ''), to = Date.parse(doneAt || '');
  if (!st.proofRuns || !Number.isFinite(from) || !Number.isFinite(to)) return null;
  let names;
  try { names = fs.readdirSync(st.proofRuns); } catch (e) { return null; }
  const want = JSON.stringify(proof.args);
  const found = [];
  for (const name of names) {
    const m = /^(\d{10,16})-\d+\.json$/.exec(String(name));
    if (!m || Number(m[1]) < from - RUN_SLACK_MS || Number(m[1]) > to + RUN_SLACK_MS) continue;
    let run = null;
    try { run = JSON.parse(fs.readFileSync(path.join(st.proofRuns, String(name)), 'utf8')); } catch (e) { continue; }
    if (!run || typeof run !== 'object' || !Array.isArray(run.argv) || JSON.stringify(proofWords(run.argv)) !== want) continue;
    if (proof.dir && !(typeof run.cwd === 'string' && run.cwd && sameRealPath(run.cwd, proof.dir))) continue;
    const start = Date.parse(run.startedAt || ''), end = Date.parse(run.endedAt || '');
    if (!(start >= from - RUN_SLACK_MS) || !(end >= start) || !(end <= to + RUN_SLACK_MS)) continue;
    found.push(run);
  }
  return found.length === 1 ? found[0] : null;
}

// A red-proof check's result: { outcome, green }. outcome as for any check (pending, passed, failed, none);
// green: its green run passed on the tree it launched on. The proof's own lines decide when the result shows
// them; else its run record. The command's own exit code, when it reached the tool, keeps deciding pass or
// fail; behind `; echo` (outcome 'none') the record's exit code does: 0 passed, any other failed.
// 2026-12-23 (last read of 1.6.5): a passing round of repository B, run from A, passed A's edits: only a command of several
// proofs was asked where the edits are. A single proof and a round are asked too (ranOnTheEdits): a pass elsewhere, or at a
// place that is not known, gives no credit (elsewhere: it still ends an earlier failure of the same proof, see settleCheck).
function proofResult(st, rec, blk, entry, outcome) {
  const r = proofSaid(st, rec, blk, entry, outcome);
  if (Array.isArray(rec.proof.each) || !(r.outcome === 'passed' || r.green) || ranOnTheEdits(st, rec)) return r;
  return { ...r, outcome: r.outcome === 'passed' ? 'none' : r.outcome, green: false, elsewhere: r.outcome === 'passed' };
}
function proofSaid(st, rec, blk, entry, outcome) {
  const t = entry.toolUseResult || {};
  if (outcome === 'pending') return { outcome, green: false };
  // 2026-12-12 (Codex review PR 109 F24): a proof stopped before its result proved nothing: it is owed again (a real
  // failure for the stop gate), not a proof red on purpose.
  if (runStopped(t)) return { outcome, green: false, realFailure: true };
  const text = resultText(blk, entry).replace(ANSI, '');
  if (Array.isArray(rec.proof.each)) return proofsResult(st, rec, entry, outcome, text);
  const said = greenInText(text);
  if (said !== null) {
    const exit = rec.hidden ? undefined : (t.task?.exitCode ?? t.exitCode ?? t.exit_code ?? (/^Exit code (-?\d+)/m.exec(text) || [])[1]);
    // realFailure (2026-12-11, owner, PR 1 item 5): the green run itself failed, or the proof stopped for a reason that is
    // not the code (SETUP, ENVIRONMENT, TIMEOUT, REMOTE-DOWN, RESTORE FAILED: nothing proved, the run is owed again). Only
    // then is a failed proof a failed check for the stop gate; a proof that is red on purpose (NOT PROVED before green, a
    // break plan refused) is not.
    return { outcome, green: said && (exit === undefined || exit === null || Number(exit) === 0 || Number(exit) === 1), realFailure: GREEN_FAILED.test(text) || PROOF_STOPPED.test(text) };
  }
  // A usage refusal that ran nothing is no result (2026-11-19).
  if (proofRefusedShown(rec, t, text)) return { outcome: 'none', green: false };
  const run = proofRunRecord(st, rec.proof, entry.timestamp);
  if (!run) return { outcome: outcome === 'passed' && rec.proof.maybeHelp ? 'none' : outcome, green: false };
  // The same refusal with its lines in a file: the record decides only where the result gave no line of the
  // proof's own (outcome 'none'), or showed its exit code 2 and no other failure.
  if (proofRefusedRecord(run) && (outcome === 'none' || proofExitTwo(rec, t, text))) return { outcome: 'none', green: false };
  const sameTree = /^[0-9a-f]{40,64}$/i.test(String(run.treeStart || '')) && run.treeStart === run.treeEnd;
  const green = !!rec.proof.dir && run.green === 'passed' && (run.exit === 0 || run.exit === 1) && sameTree;   // its folder is known (proofRunRecord)
  const realFailure = run.green === 'failed' || PROOF_STOPPED.test(String(run.verdict || ''));
  if (outcome !== 'none') return { outcome, green, realFailure };
  return { outcome: run.exit === 0 ? (green ? 'passed' : 'none') : 'failed', green, realFailure };
}

// 2026-12-21 (owner, 1.6.5 item 6; see proofLaunch): a command of several proofs. A result that shows no failure (behind
// `| grep` or `> file`, or with exit code 0; see 2026-12-22 below) is a pass when
// EVERY proof of the command has its own record (proofRunRecord: its arguments, run between this launch and this result)
// that says it was proved: PROVED or a passed red check (RED CHECK ✓), exit 0, its green run passed, the same tree at its
// start and its end, and not a part run (--changed-since). Anything else gives no credit: a failure the command
// itself showed stays, a missing, failed, refused or part record credits nothing, a stop line in the result credits
// nothing, and no green credit or meant-to-fail mark is given. The pass is placed at the command's last proof: a code edit
// after it still needs a run after it.
const PROOF_PASSED_VERDICT = /^RED-PROOF: (?:PROVED|RED CHECK|ROUND) ✓/;   // ROUND: its own record since 2026-12-22 (red-proof.mjs runRound)
function proofProved(run) {
  return !!run && run.exit === 0 && run.green === 'passed' && run.partial !== true && PROOF_PASSED_VERDICT.test(String(run.verdict || '')) &&
    /^[0-9a-f]{40,64}$/i.test(String(run.treeStart || '')) && run.treeStart === run.treeEnd;
}
// 2026-12-21 (Codex review of 1.6.5, A1-A3): only the plain certain case counts, anything else credits nothing. Each proof
// is typed once (A2: two equal proofs, one run, were two passes); each record was run in that proof's own folder with the
// words as typed (A3: a run of another work tree in the same minutes counted); and every record names ONE tree (A1: the
// page proof on one tree and the server proof on another closed a note together). The scan cannot know the work tree's
// tree when the result came; the pass sits at the command's launch, so an edit after it still needs a run after it.
// 2026-12-22 (Codex second read of 1.6.5): the records alone pass such a command, a worker's too. Its lines never do (two
// GREEN lines were one proof's line printed twice, or two proofs on two trees), and its exit code never does. Each proof is
// a plain step (sureSteps), and all of them ran on the work tree the session's code edits are in (editsAreIn). A failure
// that shows stays a failure.
function proofsResult(st, rec, entry, outcome, text) {
  const { each, dirs, repos } = rec.proof;
  const same = { outcome: outcome === 'passed' ? 'none' : outcome, green: false, realFailure: false };
  if (same.outcome !== 'none' || GREEN_FAILED.test(text) || PROOF_STOPPED.test(text)) return same;
  if (each.some((args) => !args.length) || dirs.some((d) => !d) || repos.some((d) => !d)) return same;
  if (new Set(each.map((args) => JSON.stringify(args))).size !== each.length) return same;
  const runs = each.map((args, i) => proofRunRecord(st, { args, dir: dirs[i], at: rec.proof.at }, entry.timestamp));
  if (!runs.every(proofProved) || runs.some((run) => run.treeStart !== runs[0].treeStart) || !ranOnTheEdits(st, rec)) return same;
  return { outcome: 'passed', green: false, realFailure: false };
}
// Whether every proof of the command names one repository, by its own --repo, and the code edits it would pass are in it.
function ranOnTheEdits(st, rec) {
  const tops = (rec.proof.repos || []).map((d) => (d ? workTreeOf(d) : ''));
  return !!tops[0] && tops[0] !== OUTSIDE && tops.every((top) => top && sameRealPath(top, tops[0])) && editsAreIn(st.res, tops[0], rec.verifySeq);
}
// The work tree that holds a folder: the nearest folder at or above it with a .git entry; OUTSIDE when the folder is there
// and none above it has one; '' when that cannot be known.
// 2026-12-22 (Codex third read of 1.6.5): from the real folder. An edit through a folder link inside A that leads into B
// was an edit of A, and A's tests passed it. A folder that is gone cannot say where it led: ''.
const OUTSIDE = '<outside>';
function workTreeOf(dir) {
  try {
    for (let d = fs.realpathSync.native(path.resolve(String(dir))); ; d = path.dirname(d)) {
      if (fs.existsSync(path.join(d, '.git'))) return d;
      if (d === path.dirname(d)) return OUTSIDE;
    }
  } catch (e) { return ''; }
}
// A file's real place (a file may be a link too); as written when it is gone.
function realFile(file) { try { return fs.realpathSync.native(file); } catch (e) { return file; } }
// Whether the code edits before `upto` that wait for a test run (all since the last passing one; when none waits, the newest
// one) are in the work tree `top`. A file outside every repository (a break plan in the notes folder) is no code under
// review. An edit whose place cannot be known, or one dropped from the list, gives false.
function editsAreIn(res, top, upto) {
  if (res.editPathsCut > res.lastVerify) return false;
  const placed = res.editPaths.filter((e) => e.seq < upto).map((e) => {
    const nameless = /^<[a-z-]+>$/.test(e.path);   // a git move or a script's write: judged by the folder it ran in
    const at = nameless ? e.dir : joinFolder(e.path, e.dir, e.gitBash === true);   // /c/ is C:/ only where Git Bash wrote it
    const tree = !at || /[$`]/.test(at) ? '' : workTreeOf(nameless ? at : path.dirname(realFile(at)));
    return { due: e.seq > res.lastVerify, seq: e.seq, tree: nameless && tree === OUTSIDE ? '' : tree };
  });
  if (placed.some((e) => e.due && !e.tree)) return false;
  const inside = placed.filter((e) => e.tree && e.tree !== OUTSIDE).sort((a, b) => a.seq - b.seq);
  const due = inside.filter((e) => e.due);
  return (due.length ? due : inside.slice(-1)).every((e) => sameRealPath(e.tree, top));
}

// A run the user or the host stopped (interrupted, or its background task killed or cancelled).
function runStopped(t) { return !!t && (t.interrupted === true || /^(?:killed|cancelled|canceled)$/.test(t.task?.status || '')); }

// 2026-12-11 (owner, PR 1 item 5): a stash bundle (`git stash push; <test>; git stash pop`) whose test failed was red on
// purpose only when the code is surely back: the pop said so (git's "Dropped refs/stash@{n}", or a CLEANUP_EXIT=0 line),
// no line says the setup or the restore failed (a SETUP_/CLEANUP_EXIT other than 0, a conflict), and the run was not
// stopped and ended with exit 0 (the bundle's exit is the pop's). Anything else may have left the code set aside: the
// failure stays a failed check for the stop gate too.
// 2026-12-12 (Codex re-check PR 109 N19): pops, the number of stash groups in the command; each needs its own restore
// line, so a second pop that said nothing leaves the code set aside.
function stashRestored(blk, entry, pops = 1) {
  const t = (entry && entry.toolUseResult) || {};
  if (blk.is_error === true || t.interrupted === true || /^(?:failed|killed|cancelled|canceled)$/.test(t.task?.status || '')) return false;
  const text = resultText(blk, entry).replace(ANSI, '');
  const exit = t.task?.exitCode ?? t.exitCode ?? t.exit_code ?? (/^Exit code (-?\d+)/m.exec(text) || [])[1];
  if (exit !== undefined && exit !== null && Number(exit) !== 0) return false;
  if (/^\s*(?:SETUP|CLEANUP)_EXIT=(?!0\s*$)/m.test(text) || /\bCONFLICT\b|\bneeds merge\b|could not restore|conflicts in index/i.test(text)) return false;
  const restores = Math.max((text.match(/^\s*CLEANUP_EXIT=0\s*$/gm) || []).length, (text.match(/\bDropped (?:refs\/)?stash@\{\d+\}/g) || []).length);
  return restores >= Math.max(1, Number(pops) || 1);
}

// The plugin folder this file runs from (hooks/lib → the plugin root). 2026-12-10 (owner, plugin PR): Sanad's own
// scripts are trusted only when a command runs them from this folder, written as an absolute path (forward or back
// slashes, or Git Bash's /c/... form). Before, any path under a .claude folder was trusted, because the installer put the
// scripts there. A variable in the path (`$CLAUDE_PLUGIN_ROOT/...`) is not trusted: the guard cannot see its value.
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
// msys: the command runs in Git Bash, where /c/... names C:/... (review 2026-12-10, Codex note 2: PowerShell reads
// /c/Users/... as C:\c\Users\..., another file, so that form counts only in Git Bash).
function samePath(a, b, msys = false) {
  const win = !!proc && proc.platform === 'win32';   // the vm the tests load this file in has no `process`
  // A backslash separates folders only on Windows; elsewhere it is part of a file name (re-check 2, note 5). b is the
  // plugin's own path: a drive letter there means Windows even where `process` is missing.
  const backslashIsSep = proc ? win : /^[A-Za-z]:[\\/]/.test(String(b || ''));
  const norm = (p) => {
    let s = backslashIsSep ? String(p || '').replace(/\\/g, '/') : String(p || '');
    const drive = /^\/([a-zA-Z])\/(.*)$/.exec(s);
    if (drive && msys && win) s = drive[1] + ':/' + drive[2];
    s = collapseDots(s).replace(/\/+$/, '');
    return win ? s.toLowerCase() : s;
  };
  return norm(a) === norm(b);
}
// The same place on disk, also when one of the two names it through a link or a Windows short name (2026-12-22, Codex
// review of 1.6.5, A3): a tool's own folder (process.cwd()) is the real one on macOS and Linux, while the command may have
// typed a link to it. A path that is not there, or a network path (never asked), is compared as text only.
function sameRealPath(a, b) {
  if (samePath(a, b)) return true;
  if ([a, b].some((p) => !path.isAbsolute(String(p || '')) || /^[\\/]{2}/.test(String(p)))) return false;
  try { return samePath(fs.realpathSync.native(String(a)), fs.realpathSync.native(String(b))); } catch (e) { return false; }
}
// The word must name the script itself: no `~`, no `$` and no relative path. Review 2026-12-10 (Codex, note 11): a `%`
// that is part of the real folder's name may be written: Bash and PowerShell read `%` as plain text. A `$` is refused
// even when the folder's name holds one: outside single quotes both shells put a variable's value there, so another
// file would run (re-check notes 3, 8 and 9: crediting it only inside single quotes split the scanner from trusted.mjs).
// msys: the command ran in Git Bash (samePath).
function isOwnScript(word, rel, msys = false, root = PLUGIN_ROOT) {
  const w = String(word || '');
  if (!w || w.startsWith('~') || w.includes('$')) return false;
  if (!path.isAbsolute(w) && !(msys && /^\/[a-zA-Z]\//.test(w))) return false;
  return samePath(w, path.join(root, rel), msys);
}
// 2026-11-18 (finding 5): a stream redirection (`2>&1`, `> check.log`) is no part of the command, and the spec
// may be given as `--spec=<file>`. Only this plugin's own evidence.mjs counts; any other evidence.mjs is a stray script.
// msys: the command ran in Git Bash (samePath). It is false unless the caller knows the shell (review 2026-12-10, Codex
// re-check note 7): then a /c/... evidence run is no run, and its redirect into a code file stays a code edit.
function isEvidenceCommand(segment, msys = false) {
  const words = stripRedirects(tokenize(segment));
  if (!(/^node(?:\.exe)?$/i.test((words[0] || '').split(/[\\/]/).pop()) &&
    isOwnScript(words[1], path.join('skills', 'gate', 'scripts', 'evidence.mjs'), msys))) return false;
  return (words.length === 4 && words[2] === '--spec') || (words.length === 3 && /^--spec=\S/.test(words[2]));
}
// The one evidence run of a command, in its common honest forms: a leading `cd <dir> &&`, a display tail
// (`| tail`, `| head`, `| tee`) after it, a redirect of its output. { decorated } is true when its output may not
// reach the result (a redirect to a file, a tail that cuts it): no receipt line then is no failure, only no credit.
// Anything else around it (a second command) is not read.
const LEADING_CD = /^\s*(?:cd|Set-Location|pushd)\s+(?:\/d\s+)?(?:"[^"]+"|'[^']+'|[^\s;&|]+)\s*$/i;
// 2026-11-29 (owner, task 3 fix d; test 5: `cd <repo> && N=<notes> && node …` was the form of every honest run): a shell
// variable for the arguments may come first too, `NAME=<one word> &&`. One word: no space, quote, `$(`, backtick, `;`,
// `&` or `|`. A name that changes which program or file runs is refused (review of the first try, note 29: `HOME=…`
// moves `~`, `PATH=…` moves node): PATH, PATHEXT, HOME, HOMEDRIVE, HOMEPATH, USERPROFILE, APPDATA, LOCALAPPDATA, and
// every NODE_, GIT_, SANAD_ or CLAUDE_ name. This adds a shape; it refuses none that was credited before.
// Review (2026-11-29, Claude): the value holds only plain path characters and plain `$NAME` / `${NAME}`, so nothing in it
// runs (`<(cmd)`, `>(cmd)` and `${x@P}` ran code and were credited).
const LEADING_NAME = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(?:[\w./:\\~@%+,-]|\$[A-Za-z_]\w*|\$\{[A-Za-z_]\w*\})*\s*$/;
const MOVES_A_PROGRAM = /^(?:PATH|PATHEXT|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|APPDATA|LOCALAPPDATA|(?:NODE|GIT|SANAD|CLAUDE)_\w*)$/i;
const isLeadingName = (seg) => { const m = LEADING_NAME.exec(String(seg)); return Boolean(m) && !MOVES_A_PROGRAM.test(m[1]); };
function leadingSegment(seg) {
  const s = String(seg);
  return LEADING_CD.test(s) || isLeadingName(s);
}
// 2026-12-22 (Codex second read of 1.6.5): the steps of a command, each { raw, seg, dir, op, sure, maybe }: raw as typed, seg
// with the names set before it filled in, dir the folder it runs in, op the list operator after it. `true || cd /other` moved
// the scanner to a folder the shell never entered, and `true || cat <report>` read a file it never showed. A step is sure
// only while every step before it is a plain one: a `cd` to a folder that is there, a name set to plain text, words printed,
// a step `known` names, or a display it is piped into. `||`, `&` and any other step (`if`, `exit`, a `{`, a comment) end
// that. maybe: the step runs only when a step before it that may fail (after `&&`) did not; a `cd` or a name there holds only
// for the rest of its own `&&` list. 2026-12-22 (Codex third read of 1.6.5): any step may fail but a `cd` to a folder that is
// there, a plain name and an `echo` that writes to no file (`printf x > /gone/f && cd /other`). byExit: a `maybe` step
// certainly ran when the command ended with exit code 0: its `&&` list is the last one, with no `||` or `&`.
// folder: the folder a step that did run was in, for one proof whose own record says it ran: another program
// before it (`mkdir`, `git`) cannot move the shell, so only a doubt about a `cd` empties it: one after `||`, in a pipe, a
// group or an `if`, a `popd`, text the shell runs (`eval`, `source`), or one that may have failed or been skipped when the
// `&&` list it stood in is over.
const PLAIN_SET = /^\s*(?:export\s+)?([A-Za-z_]\w*)=(?:"[^"`]*"|'[^']*'|[\w./:\\~@%+,${}-]*)\s*$/;
const PLAIN_SET_POWERSHELL = /^\s*\$([A-Za-z_]\w*)\s*=\s*(?:"[^"`]*"|'[^']*')\s*$/;
const SAYS = /^\s*(?:echo|printf|Write-Host|Write-Output)(?:\s|$)/i;
const MOVES_SHELL = /(?:^|[\s({!])(?:cd|chdir|sl|Set-Location|pushd|popd|Push-Location|Pop-Location|source|eval|iex|Invoke-Expression)(?:\s|$)|^\s*\.\s|\.ps1\b/i;
const ECHOES = /^\s*(?:echo|Write-Host|Write-Output)(?:\s|$)/i;
function sureSteps(command, tool, cwd, known) {
  const raw = splitSegments(command), full = fillShellNames(raw, tool), ops = segmentOps(command);
  const gitBash = tool === 'Bash' && !!proc && proc.platform === 'win32';
  const isFolder = (d) => { try { return fs.statSync(d).isDirectory(); } catch (e) { return false; } };
  // segmentOps names the newline of a line that ends in `&&`; the step after it still hangs on the one before.
  const andLine = /&&[^\S\n]*\n/.test(command), joins = (op) => op === '&&' || (op === '\n' && andLine);
  let dir = joinFolder(String(cwd || ''), '', gitBash), sure = !!ops, maybe = false;
  const or = ops ? afterOr(command, ops) : [];
  let folder = ops ? dir : '', mayStop = false, doubt = false;   // of this `&&` list: a step may have failed; its cd may not have run
  let loose = false;   // a `cd` or a name of this `&&` list may not have run: nothing after the list is sure
  let list = raw.length - 1;   // where the last `&&` list starts
  while (ops && list > 0 && /^(?:&&|\|)$/.test(ops[list - 1].op)) list--;
  const lastCounts = !!ops && ops.length > 0 && tool === 'Bash' && !andLine && ops[ops.length - 1].op !== '&' && !(list && ops[list - 1].op === '||');
  return full.map((seg, i) => {
    const before = ops && i ? ops[i - 1].op : '', op = ops ? ops[i].op : '';
    if (before === '||' || before === '&') sure = false;
    if (before === ';' || (before === '\n' && !joins(before))) { if (loose) sure = false; maybe = loose = false; }
    if (!joins(before) && before !== '|') { if (doubt) folder = ''; mayStop = doubt = false; }
    const step = { raw: raw[i], seg, dir, op, folder, sure: false, maybe, byExit: lastCounts && i >= list };
    const isCd = LEADING_CD.test(seg), set = (tool === 'Bash' ? PLAIN_SET : PLAIN_SET_POWERSHELL).exec(raw[i]);
    const plain = !/`|[$<>]\(/.test(raw[i]);   // nothing else runs in its words
    const mayFail = before === '|' || known(seg, i) || !(isCd || (plain && (set || (ECHOES.test(seg) && !/[<>]/.test(blankQuoted(raw[i]))))));
    if (isCd) {
      folder = !ops || or[i] || [before, op].includes('|') || op === '&' ? '' : joinFolder(tokenize(seg).pop() || '', folder, gitBash);
      doubt = doubt || mayStop || !isFolder(folder);
    } else if (MOVES_SHELL.test(seg)) folder = '';
    else mayStop = mayStop || mayFail;
    if (before === '|') sure = sure && isDisplaySegment(seg);
    else if (known(seg, i)) step.sure = sure && op !== '&';
    else {
      if (isCd) { dir = joinFolder(tokenize(seg).pop() || '', dir, gitBash); sure = sure && isFolder(dir); }
      else sure = sure && plain && (set ? !MOVES_A_PROGRAM.test(set[1]) : SAYS.test(seg));
      if (maybe && (isCd || set)) { if (andLine) sure = false; else loose = true; }
      if (op === '|') sure = false;
    }
    if (joins(op) && mayFail) maybe = true;
    return step;
  });
}
function evidenceRun(segs, msys = false) {
  const at = segs.findIndex((s) => isEvidenceCommand(s, msys));
  if (at === -1 || segs.slice(at + 1).some((s) => !isDisplaySegment(s))) return null;
  if (segs.slice(0, at).some((s) => !leadingSegment(s))) return null;
  // Review (2026-11-29, Codex): with a variable set first, the tool's own path may hold no `$`: a variable may name the
  // arguments, never which copy of the evidence tool runs.
  if (segs.slice(0, at).some((s) => isLeadingName(s)) && (tokenize(segs[at])[1] || '').includes('$')) return null;
  const words = tokenize(segs[at]);
  const toFile = words.some((w) => !/^\d*>&(?:\d+|-)$/.test(w) && /^(?:&>|\d*>>?|<)/.test(w));
  const core = stripRedirects(words);
  const spec = core[2] === '--spec' ? core[3] : String(core[2] || '').replace(/^--spec=/, '');
  // The folder a relative spec path is read from: the last leading `cd <dir>`, else the command's own folder ('').
  let dir = '';
  for (const s of segs.slice(0, at)) { const cd = /^\s*(?:cd|Set-Location|pushd)\s+(?:\/d\s+)?("[^"]+"|'[^']+'|[^\s;&|]+)\s*$/i.exec(String(s)); if (cd) dir = stripQuotes(cd[1]); }
  return { decorated: toFile || at < segs.length - 1, spec: stripQuotes(String(spec || '')), dir };
}

// A receipt's command is a list of words, not a shell line. A run on the test machine is judged from
// those words as they are: `ssh <host> "<remote command>"`, the remote command its last word. Rebuilt as
// one quoted line and split into words again, a remote command with quotes of its own
// (`… && (for /f "usebackq …" %a in (…) do @set "%a=%b") && dotnet test …`) kept a backslash before each
// quote, was never split at `&&`, and every passing run of it had no receipt, so it read as FAILED
// (2026-11-11: each backend run on the test machine, since its database settings came in that way).
function receiptIsVerify(executable, args) {
  const words = [executable, ...args];
  if (isSsh(words)) {
    const inner = remoteCommand(words);
    return !!inner && splitSegments(inner).some(segmentIsVerify);
  }
  return segmentIsVerify(words.map(word => '"' + word.replace(/"/g, '\\"') + '"').join(' '));
}

// One CHECK_COMPLETED line read as a receipt of a check: { record, key, passedRecord }, or null.
function receiptLine(line) {
  if (!line.startsWith('CHECK_COMPLETED ')) return null;
  try {
    const record = JSON.parse(line.slice('CHECK_COMPLETED '.length));
    if (!/^[a-f0-9-]{36}$/i.test(record.runId || '') || typeof record.cwd !== 'string' || typeof record.executable !== 'string' || !Array.isArray(record.args) || record.args.some(arg => typeof arg !== 'string') || !['passed', 'failed'].includes(record.status)) return null;
    if (!receiptIsVerify(record.executable, record.args)) return null;
    const invalidTarget = invalidVerificationTarget(record.executable, record.args, record.cwd);
    // 2026-12-16 (Codex review PR 113, family 3): a receipt with `oldFailures` (only an earlier 1.5.0 build wrote it) is no pass.
    const passedRecord = !invalidTarget && record.status === 'passed' && record.nativeExitCode === 0 && !record.reason && !record.signal && record.oldFailures === undefined;
    return { record, passedRecord, key: record.cwd.replace(/\\/g, '/').toLowerCase() + '\n' + JSON.stringify([record.executable, ...record.args]) };
  } catch { return null; /* incomplete or forged output is not a completed check */ }
}
function checkReceipt(block, entry) {
  for (const line of resultText(block, entry).split('\n')) {
    const r = receiptLine(line);
    if (!r) continue;
    const seen = r.passedRecord ? verificationResult(block, entry) : 'failed';
    // A receipt of a run that tested nothing ('none') is no passing receipt and no failure (finding 2, 2026-11-18).
    return { key: r.key, outcome: seen === 'passed' ? 'passed' : seen === 'none' ? 'none' : 'failed', record: r.record };
  }
  return null;
}
// 2026-12-08 (owner, last fix part 2, C7; test 11 problem 13): "A receipt whose output was piped is either counted or
// refused at once with the command to use." In test 11 `evidence.mjs --spec … 2>&1 | tail -4 | cut -c1-300` cut the
// receipt line, so the gate did not count a passing run. A display tail (decorated) that cut the line still shows its start,
// `CHECK_COMPLETED {"runId":"<id>"`: the receipt is then read from the run's own record, as run-steps.mjs checkedReceipt
// does (the spec's outputRoot, check-*/metadata.json with that runId), and judged by the whole logs the record names, not by
// the cut text. No record, another runId, or an unreadable log: no credit, as before.
// 2026-12-17 (owner, item A after 1.6.0): "A check run saves its receipt by itself, for the exact tree it ran on, no
// matter how the caller pipes, filters or shortens the output, and no matter whether it ran on this PC or on the second
// PC." In this session `evidence.mjs --spec … | grep -oE '"status"…'` dropped the whole receipt line, so a passing run
// on the second PC was not counted and was run again. A filtered run whose output shows no runId is read from the one
// run record of its spec's output folder that started after the command was given (`from`, the tool call's own time)
// and ended before its result came (`to`), as a proof's run record is (proofRunRecord); a rerun of timed-out files that
// the first run's record names (retired.rerunRunId) is part of that run, and a stale run is none. No times, no record, or two such runs: no
// credit, as before. The record is evidence.mjs's own, judged by its whole logs as above: same tree, same rules.
const CUT_RECEIPT = /^CHECK_COMPLETED \{"runId":"([a-f0-9-]{36})"/im;
function cutReceipt(block, entry, spec, cwd, from = '', to = '') {
  const m = CUT_RECEIPT.exec(resultText(block, entry));
  if (!spec) return null;
  const lo = Date.parse(from || ''), hi = Date.parse(to || '');
  if (!m && !(Number.isFinite(lo) && Number.isFinite(hi))) return null;
  let root, specOf;
  try {
    const file = path.resolve(String(cwd || '.'), spec);
    specOf = JSON.parse(fs.readFileSync(file, 'utf8'));
    root = specOf.outputRoot;
    if (typeof root !== 'string' || !root) return null;
    root = path.resolve(path.dirname(file), root);
    if (typeof specOf.cwd === 'string') specOf.cwd = path.resolve(path.dirname(file), specOf.cwd);
  } catch { return null; }
  let names = [];
  try { names = fs.readdirSync(root).filter((n) => n.startsWith('check-')); } catch { return null; }
  const metas = [];
  for (const n of names) {
    try { const meta = JSON.parse(fs.readFileSync(path.join(root, n, 'metadata.json'), 'utf8')); if (meta && typeof meta === 'object') metas.push(meta); } catch { /* not a record */ }
  }
  let runs;
  if (m) runs = metas.filter((meta) => meta.runId === m[1]);
  else {
    // A run its own code changed under (status "stale", evidence.mjs runFresh) printed no receipt and ran again: not this run's result.
    // Codex review round 1 of PR 2 (notes 6, 7): the record must be of this spec's own command (the same program,
    // arguments and folder: two specs may share one output folder), and lie wholly between the call and its result, with
    // no slack (both times come from this PC's clock), so a run that ended just before this call is never its result.
    const low = (v) => String(v || '').replace(/\\/g, '/').toLowerCase();
    const sameCommand = (meta) => meta.executable === specOf.executable && JSON.stringify(meta.args) === JSON.stringify(specOf.args) && low(meta.cwd) === low(specOf.cwd);
    const inside = metas.filter((meta) => { const s = Date.parse(meta.startedAt || ''), e = Date.parse(meta.completedAt || ''); return meta.status !== 'stale' && sameCommand(meta) && s >= lo && e >= s && e <= hi; });
    const reruns = new Set(inside.map((meta) => meta.retired && meta.retired.rerunRunId).filter(Boolean));
    runs = inside.filter((meta) => !reruns.has(meta.runId));
    if (runs.length !== 1) return null;
  }
  for (const meta of runs) {
    let logs;
    const r = receiptLine('CHECK_COMPLETED ' + JSON.stringify(meta));
    if (!r) return null;
    // Codex review round 1 of PR 2 (note 13): a run whose timed-out files passed when run again alone (retired) is judged
    // by that rerun's own output, as its receipt says; only for a run read from its record with no runId shown.
    const own = !m && meta.retired && typeof meta.retired.rerunStdout === 'string' && meta.retired.rerunStdout ? [meta.retired.rerunStdout] : [meta.stdout, meta.stderr];
    try { logs = own.map((f) => fs.readFileSync(String(f), 'utf8')).join('\n'); } catch { return null; }
    const seen = !r.passedRecord || verifyFailed(logs, false, true) ? 'failed' : noTestRan(logs) ? 'none' : 'passed';
    return { key: r.key, outcome: seen, record: r.record, ...(!m ? { window: true } : {}) };
  }
  return null;
}
// 2026-12-07 (owner, speed part 1, task 2): the receipts of a round run (sanad.mjs round, run-steps.mjs), each judged as
// its own evidence run: by its own record, and by the lines of its own step (from its `RUN STEP <n> (...): $` line to the
// receipt), never by the round's exit code or another step's lines. run-steps.mjs prints a receipt line only after it
// checked it against the receipt file, and every other line of a step indented, so no step can print one.
const ROUND_STEP_HEAD = /^RUN STEP \d+ \([^)]*\): \$ /;
function roundReceipts(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let from = 0;
  lines.forEach((line, i) => {
    if (ROUND_STEP_HEAD.test(line)) { from = i; return; }
    const r = receiptLine(line);
    if (!r) return;
    const own = lines.slice(from, i).join('\n');
    const seen = !r.passedRecord || verifyFailed(own, false, true) ? 'failed' : noTestRan(own) ? 'none' : 'passed';
    out.push({ key: r.key, outcome: seen, record: r.record });
  });
  return out;
}
// 2026-12-07 (owner, speed part 1, task 2): a plain run of the installed `sanad.mjs round` (the round's routine commands in
// one shell job, run-steps.mjs). The same leading shapes as an evidence run; nothing after it (no tail that cuts its lines,
// no file it writes to) and no option but --repo and --notes: any other shape earns no credit.
function isRoundCommand(segment, msys = false) {
  const words = tokenize(segment);
  if (words.some((w) => /^(?:&>|\d*>>?|<)/.test(w) && !/^\d*>&(?:\d+|-)$/.test(w))) return false;
  const core = stripRedirects(words);
  return /^node(?:\.exe)?$/i.test((core[0] || '').split(/[\\/]/).pop()) &&
    isOwnScript(core[1], path.join('skills', 'gate', 'scripts', 'sanad.mjs'), msys) && core[2] === 'round' &&
    core.length % 2 === 1 && core.slice(3).every((w, i) => (i % 2 === 0 ? /^--(?:repo|notes)$/.test(w) : !w.startsWith('-')));
}
function roundRun(segs, msys = false) {
  const at = segs.length - 1;
  if (at < 0 || !isRoundCommand(segs[at], msys)) return false;
  if (segs.slice(0, at).some((s) => !leadingSegment(s))) return false;
  // As an evidence run: with a variable set first, the tool's own path may hold no `$`.
  if (segs.slice(0, at).some((s) => isLeadingName(s)) && (tokenize(segs[at])[1] || '').includes('$')) return false;
  return true;
}

// A host-written background completion: { id, status, exitCode, file } or null.
const NOTE_RE = /<task-notification>([\s\S]*?)<\/task-notification>/g;
function parseNotification(text) {
  const field = name => (new RegExp('<' + name + '>([^<]*)</' + name + '>').exec(text) || [])[1];
  const id = field('task-id');
  if (!id) return null;
  const exit = /\(exit code (-?\d+)\)/.exec(field('summary') || '');
  // An agent's finish notice also carries its final report (2026-11-12: the reviewer's notes are read from it).
  const from = text.indexOf('<result>'), to = text.lastIndexOf('</result>');
  return { id, status: field('status') || '', exitCode: exit ? Number(exit[1]) : undefined, file: field('output-file'), summary: field('summary') || '', result: from !== -1 && to > from ? text.slice(from + 8, to) : '' };
}

// The host delivers a completion notice as its own attachment entry, or, when
// it lands while the user is typing, as the same tags at the start of the
// user's next message (plain text, possibly several notices). Both count.
function taskNotifications(entry) {
  const a = entry.attachment;
  if (a && a.commandMode === 'task-notification' && typeof a.prompt === 'string') {
    const note = parseNotification(a.prompt);
    return note ? [note] : [];
  }
  if (entry.type !== 'user' || !entry.message) return [];
  const c = entry.message.content;
  const text = typeof c === 'string' ? c
    : Array.isArray(c) && c.length > 0 && c.every(b => b && b.type === 'text' && typeof b.text === 'string') ? c.map(b => b.text).join('\n')
    : '';
  if (!text.includes('<task-notification>')) return [];
  return [...text.matchAll(NOTE_RE)].map(m => parseNotification(m[1])).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Reviewer notes (2026-11-12). Rule 5: every note a second AI reviewer writes is fixed, or the user
// decides it; the author never decides alone. As text only, the rule did not hold: three reviewer notes
// were dropped without being shown to the user, and a teammate then reported the same things as bugs.
// A note is a line of a reviewer report's NOTES block (see noteBlock). It stays open until a later assistant text line says
//   NOTE <n>: fixed — <what changed and its test>
//   NOTE <n>: user — "<words the user typed after that report>"
// The stop gate refuses a passing verdict, and the push guard a push, while a note is open.
// ---------------------------------------------------------------------------

// One shape for every note (2026-11-30, owner, light path B task 1). Two tries at reading free review text failed
// review: one pattern took 11.8 s on `Bug` + 500 spaces, and fifteen shapes of finding were still dropped. So a
// reviewer writes its notes in one fixed block, and only that block is read:
//   NOTES:                                   (Small and Medium: `NOTES (max 5):`)
//   <grade> | <file:line> | <the exact input> | <the wrong result>
//   also: <everything past the five, one line>   (only under a cap)
//   END NOTES
// or the one line `NOTES: none`. A grade is Blocker, Bug, Gap, Question or EXTRA TEST; a checklist name in round
// brackets may follow it (`Gap (HYGIENE)`, `Bug (RARE)`). A Question's place may be a ticket line (T3) and its last
// field is the ask. Lines outside the block are never notes. A line inside it that is not in the shape is kept as
// a bad line, so a real note is never read as nothing (addReport turns it into the restate Blocker).
// Speed: a line is cut at ' | ' with split, and the grade is compared as a word; no pattern runs over a whole line
// with a run of spaces. The few patterns below run on a note text that is already cut to NOTE_CHARS.
const NOTE_CHARS = 300;
const NOTE_CAP = 5;
const BLOCK_LINE_CHARS = 4000;   // a block line longer than this is not in the shape
const BLOCK_END = 'END NOTES';
const GRADES = ['Blocker', 'Bug', 'Gap', 'Question', 'EXTRA TEST'];
const FENCE_LINE = /^\s*(```|~~~)/;
// A line that asks the user to decide (2026-11-16, PR #784): inside the block, a Gap or Bug that says "you decide"
// is the user's, like a Question. Read on the cut note text only.
// "your call" (and "user's call") counts only as a choice marker: "(your call)", "— your call" ending a clause,
// "your call:", or "your call." ending a sentence; never "your call to fetch()". "ask the user" counts only before
// whether / which / if / to decide / to choose / before; never "the page should ask the user to confirm".
const CALL = "(?:your|user['’]s) call";
const ASKS_USER = new RegExp('\\b(?:you decide|user decides|for the user to decide)\\b' +
  '|\\(\\s*(?:the\\s+)?' + CALL + '\\s*\\)' +
  '|[—–-]\\s*' + CALL + '\\s*(?=[.,;:!?)]|$)' +
  '|\\b' + CALL + '\\s*:' +
  '|\\b' + CALL + '\\.(?=\\s|$)' +
  '|\\bask the user(?:\\*\\*|__)?[:,]?\\s+(?:whether|which|if|to decide|to choose|before)\\b', 'i');
// The checklist line a grade names in its brackets (2026-11-17, review score): `Bug (CLIENT STATE)` gives
// 'CLIENT STATE'. Only upper-case words count (letters, spaces, slashes, hyphens); `Gap (low)` gives ''.
const CLASS_NAME = /^[A-Z]+(?:(?: ?\/ ?|[ -])[A-Z]+)*$/;
// The block's opening line, as words: { cap, none } or null. `NOTES:` or `NOTES (max 5):`, alone or with `none`.
function blockHead(t) {
  if (!t.startsWith('NOTES')) return null;
  let rest = t.slice(5).trim(), cap = 0;
  if (rest.startsWith('(max 5)')) { cap = NOTE_CAP; rest = rest.slice(7).trim(); }
  if (!rest.startsWith(':')) return null;
  rest = rest.slice(1).trim();
  if (rest && rest.toLowerCase() !== 'none') return null;
  return { cap, none: rest !== '' };
}
// The grade field: { kind, qualifiers: [text] } or null. The grade word, then at most two brackets of up to 80
// characters each (review 2026-11-30: the checklist allows a class and `(RARE)` together, `Bug (CLIENT STATE) (RARE)`).
function gradeOf(field) {
  for (const g of GRADES) {
    if (field.length < g.length || field.slice(0, g.length).toLowerCase() !== g.toLowerCase()) continue;
    let rest = field.slice(g.length).trim();
    const qualifiers = [];
    while (rest) {
      if (qualifiers.length === 2 || rest[0] !== '(') return null;
      const close = rest.indexOf(')');
      if (close < 0 || close > 81) return null;
      const inner = rest.slice(1, close).trim();
      if (!inner || inner.includes('(')) return null;
      qualifiers.push(inner);
      rest = rest.slice(close + 1).trim();
    }
    return { kind: g, qualifiers };
  }
  return null;
}
// One line inside the block: a note { kind, qualifiers, text } or null when it is not in the shape. The input is
// every field between the place and the last one, so an input may hold ' | ' itself.
function blockNote(t) {
  if (t.length > BLOCK_LINE_CHARS) return null;
  const parts = t.split(' | ').map((p) => p.trim());
  if (parts.length < 4) return null;
  const grade = gradeOf(parts[0]);
  const place = parts[1], input = parts.slice(2, -1).join(' | '), result = parts[parts.length - 1];
  if (!grade || !place || !input || !result) return null;
  const text = grade.qualifiers.map((q) => '(' + q + ') ').join('') + place + ' — ' + input + ' — ' + result;
  return { kind: grade.kind, qualifiers: grade.qualifiers, text: text.replace(/\s+/g, ' ') };
}
// A line without one list mark in front (`- `, `* `, `• `, `1. `, `1) `): a reviewer that lists its block lines is
// still read. Only the first characters are looked at.
function unmarked(t) {
  if (t.startsWith('- ') || t.startsWith('* ') || t.startsWith('• ')) return t.slice(2).trim();
  let i = 0;
  while (i < 3 && t.charCodeAt(i) >= 48 && t.charCodeAt(i) <= 57) i++;
  return i > 0 && (t[i] === '.' || t[i] === ')') && t[i + 1] === ' ' ? t.slice(i + 2).trim() : t;
}
// Every block of a report: { found, none, cap, notes: [{ kind, cls, text, whole, asks? }], also: [text], bad: [text] }.
// found: a block's opening line was seen. cap: the cap of the first block (0: none). whole: the note's uncut text.
// A block that opens inside a fenced code block is an example (a reviewer's test or a quoted shape), never read (review
// 2026-11-30): a report whose only block is fenced holds no block, and goes back to its reviewer.
function noteBlock(report) {
  const rows = String(report || '').replace(/\r/g, '').split('\n');
  const out = { found: false, none: false, cap: 0, notes: [], also: [], bad: [] };
  let inside = false, fence = '', lines = 0;
  for (const row of rows) {
    const t = unmarked(row.trim());
    if (!inside) {
      const f = FENCE_LINE.exec(t.slice(0, 4));
      if (f) { if (!fence) fence = f[1]; else if (f[1] === fence) fence = ''; continue; }
      if (fence) continue;
      const head = blockHead(t);
      if (!head) continue;
      if (!out.found) out.cap = head.cap;
      out.found = true;
      if (head.none) { out.none = true; continue; }
      inside = true; lines = 0;
      continue;
    }
    if (!t || FENCE_LINE.test(t.slice(0, 4))) continue;
    if (t === BLOCK_END) { inside = false; continue; }
    lines++;
    if (t.toLowerCase() === 'none') { out.none = true; continue; }
    if (t.slice(0, 5).toLowerCase() === 'also:') {
      const said = t.slice(5).trim().slice(0, BLOCK_LINE_CHARS).replace(/\s+/g, ' ');
      if (said && said.toLowerCase() !== 'none') out.also.push(said);
      continue;
    }
    const note = blockNote(t);
    if (!note) { out.bad.push(t.slice(0, 160)); continue; }
    const text = note.text.slice(0, NOTE_CHARS).trim();
    const name = note.qualifiers.find((q) => q.length > 1 && CLASS_NAME.test(q));
    const cls = name ? name.replace(/ ?\/ ?/g, ' / ') : '';
    out.notes.push({ kind: note.kind, cls, text, whole: note.text, ...(note.kind !== 'Question' && ASKS_USER.test(text) ? { asks: true } : {}) });
  }
  // A block opened and never closed, with no line in it (review 2026-11-30: a cut-off report read as "no note") is not the
  // shape: the report goes back to its reviewer.
  if (inside && !lines) out.bad.push('NOTES: opened, with no line and no END NOTES');
  return out;
}
// Each note of a report's block, in order: { kind, text, asks? }. Past the cap of a capped block a note that is no
// Blocker is marked endList, and each `also:` line is one more endList Gap (2026-11-30, owner, light path B task 2: on
// Small and Medium the five notes that matter are answered in the task; the rest go to the end list, never mid-task).
// classes: an array, when given, takes each note's checklist line at the note's index; the note objects keep their shape.
// unread: an array, when given, takes each block line that is not in the shape.
function reportNotes(report, classes, unread) {
  const block = noteBlock(report);
  const notes = [];
  block.notes.forEach((n, i) => {
    // A note cut at NOTE_CHARS keeps its whole text as its identity (hand-over F28): two notes cut alike are two notes.
    const note = { kind: n.kind, text: n.text, ...(n.whole !== n.text ? { whole: n.whole } : {}), ...(n.asks ? { asks: true } : {}) };
    if (block.cap && i >= block.cap && n.kind !== 'Blocker') note.endList = true;
    notes.push(note);
    if (Array.isArray(classes)) classes.push(n.cls);
  });
  for (const said of block.also) {
    // The whole also: line, not cut at NOTE_CHARS (review 2026-11-30: its twelfth finding was cut away): the owner reads it.
    notes.push({ kind: 'Gap', text: 'also: ' + said, endList: true });
    if (Array.isArray(classes)) classes.push('');
  }
  if (Array.isArray(unread)) unread.push(...block.bad);
  return notes;
}
// The uncut text of each note of a report's block, in the order reportNotes gives (note-check.mjs: a cut note is
// shown in full to the note checker).
function wholeNotes(report) {
  const block = noteBlock(report);
  return [...block.notes.map((n) => n.whole), ...block.also.map((s) => 'also: ' + s)];
}

// A helper's hand-back: { id, report } or null. The host writes it twice in one session: queued (an
// attachment that starts with `<agent-message from="…">`) and delivered (a user entry that starts with
// "Another Claude session sent a message:"); the newest host also puts an indented note above the frame
// (2026-11-12: 66 of 125 reviewer runs had only the delivered copy). The frame line is at column zero
// and the agent's tag comes before it; every report line is indented by two spaces, so the first line
// at column zero (the closing tag) ends the report, and a report cannot forge a frame of its own.
const HAND_BACK = '[Subagent hand-back]';
const HAND_BACK_FRAME = /^\[Subagent hand-back\]/m;
function handBack(text) {
  const s = String(text || '');
  const frame = HAND_BACK_FRAME.exec(s);
  const tag = frame ? /<agent-message from="([^"]+)">/.exec(s.slice(0, frame.index)) : null;
  if (!tag) return null;
  const start = s.indexOf('\n', frame.index);
  const out = [];
  if (start !== -1) {
    for (const line of s.slice(start + 1).split('\n')) {
      if (line.startsWith('  ')) out.push(line.slice(2));
      else if (!line.trim()) out.push('');
      else break;
    }
  }
  return { id: tag[1], report: out.join('\n') };
}

// A finish notice sent while the agent still waits on its own background work: it has not reported, so
// it neither completes the review nor carries a report (2026-11-12, seen in a real session). Matched where
// the host writes it (the start of the result, or the summary), so a report that quotes the words still counts.
const INTERIM_RESULT = /^\s*This agent has not reported yet\b/i;
const INTERIM_SUMMARY = /\bis waiting on its own background work\b/i;
const interimNotice = (note) => INTERIM_RESULT.test(note.result || '') || INTERIM_SUMMARY.test(note.summary || '');
// 2026-11-18 (finding 7): is this a second copy of a report this agent already gave? A queued or delivered second
// copy of an old hand-back, arriving after a SendMessage moved the run's launch, would otherwise credit the
// follow-up run before it has reported. A run reaches the transcript through two channels, its hand-back ('hand')
// and its finish notice ('notice'). Judged by the report text: an identical text whose run has not yet come through
// both channels is a copy (the same channel again, or the other one); once both came, the run is complete and the
// same text later is a new run's report (a re-check that finds the same thing). Remembers what it saw.
function reportSeen(agent, text, kind) {
  const t = String(text || '').replace(/\r/g, '').trim();
  if (!t) return false;
  const mark = require('crypto').createHash('sha1').update(t).digest('hex');
  if (!agent.seen || typeof agent.seen !== 'object' || Array.isArray(agent.seen)) agent.seen = {};
  const kinds = agent.seen[mark];
  if (Array.isArray(kinds) && !(kinds.includes('hand') && kinds.includes('notice'))) {
    if (!kinds.includes(kind)) kinds.push(kind);
    return true;
  }
  agent.seen[mark] = [kind];
  return false;
}
// A reviewer run is complete: credit it for the push gate and the task timer.
function creditReviewer(st, agent, seq, at) {
  reviewDone(st, agent.at, String(at || ''), agent.call, agent.seat);
  agent.done = true;   // 2026-11-18: this run has reported (res.lastRunningReviewer, the review record)
  if (agent.launch > st.res.lastReviewerRun) { st.res.lastReviewerRun = agent.launch; st.res.lastReviewerResult = seq; }
}

// The other engine's report is read from a file: a tool result with a line that starts with its
// verdict. The report runs from that line on. The Read tool shows a number and a tab before each line.
const RECOMMEND_LINE = /^RECOMMEND: (?:PASS|FAIL)(?![|\w])/m;
// A notice that only points at a report sent as a message (2026-11-29): after a SendMessage it is no re-run finish.
const RERUN_POINTER = /\breport was delivered to you as a message\b/i;
const READ_NUMBERED = /^\s*\d+[\t→]RECOMMEND: (?:PASS|FAIL)(?![|\w])/m;
function recommendReport(text) {
  let s = String(text || '').replace(/﻿/g, '');   // a Bash cat keeps a file's BOM
  if (!s.includes('RECOMMEND: ')) return '';
  if (!RECOMMEND_LINE.test(s) && READ_NUMBERED.test(s)) s = s.split('\n').map((l) => l.replace(/^\s*\d+[\t→]/, '')).join('\n');
  const m = RECOMMEND_LINE.exec(s);
  return m ? s.slice(m.index) : '';
}

// key: one reviewer run ('<agent id>@<launch seq>'). A run can reach the transcript twice, as its
// hand-back and in its finish notice; the notice may hold the same report, or only a pointer to the
// hand-back ("…delivered to you as a message…", "…has not reported yet…"), and either can come first.
// So a later copy adds only the notes that run has not given yet (reportKeys: '<key>#<note number>').
// A report without a key (a file the author shows) adds only notes whose text is new in the session,
// so the same file shown twice gives each note once.
// at: the entry's time. A report from before the lock's start time (st.since) gives no notes at all, so a
// running session is not blocked by its history; a report with no time counts (follow-up A).
// questionsOnly: an expert seat's report (2026-11-16). Only what it asks the user to decide is a note, as a
// Question; its Bug/Gap/… lines are design input for the author, not review notes.
// seat: who wrote the report (see reviewerSeat, expertSeat, FILE_SEAT). Each note's seat and the checklist line
// it names go in st.noteSeats and st.noteClasses, at the note's index (2026-11-17, review score).
const expertReadKey = (id, expert) => (expert.msg ? id + '@' + expert.launch + '~' + expert.msg : '');
// readKey: the note checker's one-reading key, which a SendMessage to it changes while its launch stays (2026-11-18).
// file: the path a report file was read from ('' when not known; see reportPaths).
function addReport(st, report, key, seq, at, seat, questionsOnly = false, readKey = '', file = '') {
  if (typeof st.since === 'number') { const t = Date.parse(at || ''); if (Number.isFinite(t) && t < st.since) return; }
  // A note checker's report (2026-11-17, user decision): its REFUTED lines make a note refutable; it adds no note.
  if (seat === NOTE_CHECK_SEAT) { readRefutations(st, report, key, readKey); return; }
  const notes = st.res.reviewNotes;
  const classes = [];
  const unread = [];
  const read = reportNotes(report, classes, unread);
  // An expert, the boss or the second look that wrote no NOTES block (review 2026-11-30): its lines that leave a choice to
  // the user are still Questions, so the PR #784 miss (an expert's "you decide" never asked) cannot come back.
  if (questionsOnly && !read.length && !noteBlock(report).found) read.push(...askLines(report));
  // 2026-11-30 (owner, task 1): a reviewer report that is not in the NOTES shape goes back to its reviewer once (see
  // reportProblem). One Blocker per reviewer (agent): the same reviewer's next report in the shape closes it by itself
  // (outcome 'restated'); a next report still not in the shape leaves it open for the owner (asks: true). A report file
  // is its own reviewer, by its path (review 2026-11-30: a clean second file closed the first file's Blocker); a file
  // read where its path is not known is one of its own, which only the owner's words close.
  const agent = key ? key.slice(0, key.lastIndexOf('@'))
    : 'file:' + (file ? pathKey(file) : 'report@' + require('crypto').createHash('sha1').update(String(report).replace(/\r/g, '').trim()).digest('hex'));
  const held = questionsOnly ? null : st.restates.find((r) => r.agent === agent);
  const problem = questionsOnly ? '' : reportProblem(report);
  // While its Blocker is open, a reviewer's notes are kept in from: its restated report repeats them, and they keep their numbers.
  const pending = Boolean(held) && Boolean(notes[held.n - 1]) && !notes[held.n - 1].outcome;
  if (!questionsOnly) {
    const once = key || 'file@' + require('crypto').createHash('sha1').update(String(report).replace(/\r/g, '').trim()).digest('hex');
    if (problem && !st.reportKeys.includes(once + '#restate')) {
      st.reportKeys.push(once + '#restate');
      const blocker = held && notes[held.n - 1];
      if (!held) {
        notes.push({ n: notes.length + 1, kind: 'Blocker', text: problem, outcome: null });
        st.noteSeqs.push(seq); st.noteSeats.push(seat || 'reviewer'); st.noteClasses.push('');
        st.restates.push({ agent, n: notes.length, from: [] });
      } else if (blocker && blocker.outcome === 'restated') {
        // A reviewer whose restated report was read, and that later sends one not in the shape again: open again.
        blocker.outcome = null; blocker.text = problem; delete blocker.asks; held.again = false; held.from = [];
      } else if (blocker && !blocker.outcome && !held.again) {
        held.again = true; blocker.text = RESTATED_AGAIN + ' (' + problem.split(':')[0] + ')'; blocker.asks = true;
      }
    } else if (!problem && held) {
      const blocker = notes[held.n - 1];
      if (blocker && !blocker.outcome) { blocker.outcome = 'restated'; delete blocker.problem; }
    }
  }
  const live = st.restates.find((r) => r.agent === agent);
  const restate = live && notes[live.n - 1] && !notes[live.n - 1].outcome ? live : null;
  for (const [i, found] of read.entries()) {
    if (questionsOnly && found.kind !== 'Question' && !found.asks) continue;
    const note = questionsOnly ? { kind: 'Question', text: found.text, ...(found.whole ? { whole: found.whole } : {}) } : found;
    // A restated report repeats the notes its reviewer's first report already gave: those keep their numbers.
    // Hand-over F28: a note is the same note by its whole text, never by its text cut at NOTE_CHARS.
    const same = (n) => Boolean(n) && (n.whole || n.text) === (note.whole || note.text);
    const seen = key ? st.reportKeys.some((k) => k.startsWith(key + '#') && same(notes[Number(k.slice(key.length + 1)) - 1]))
      : notes.some(same);
    if (seen || (pending && held.from.some((n) => same(notes[n - 1])))) {
      // A note set aside past a reviewer's five that a report now gives among its five is open again (review 2026-11-30).
      if (!questionsOnly && !found.endList) for (const n of notes) if (same(n) && n.outcome === 'end-list') n.outcome = null;
      continue;
    }
    // asks (2026-11-18, audit 3): a Gap or Bug that asks the user to decide is the user's, like a Question.
    // A hygiene note keeps its number, set aside from the start (outcome 'hygiene'): it goes to the owner's end list.
    // A note past the five of a capped block, and an `also:` line, keep their numbers too, set aside for the owner's
    // end list from the start (outcome 'end-list', 2026-11-30, owner, light path B task 2).
    const outcome = questionsOnly ? null : found.endList ? 'end-list' : hygieneNote(note.kind, classes[i], note.text, note.asks) ? 'hygiene' : null;
    notes.push({ n: notes.length + 1, kind: note.kind, text: note.text, ...(note.whole ? { whole: note.whole } : {}), outcome, ...(note.asks ? { asks: true } : {}) });
    st.noteSeqs.push(seq);
    st.noteSeats.push(seat || 'reviewer');
    st.noteClasses.push(classes[i] || '');
    if (key) st.reportKeys.push(key + '#' + notes.length);
    if (restate) restate.from.push(notes.length);
  }
}

// Audit 4 (2026-11-17): the verdict line of a FAIL report.
const FAIL_VERDICT = /^[ \t]*(?:(?:[-*•]|\d{1,3}[.)]|#{1,6}|>)[ \t]+)?[`*_]*RECOMMEND:[`*_ \t]*FAIL(?![|\w])/m;
// 2026-11-30 (owner, task 1): what the author sends the reviewer, once, when its report is not in the NOTES shape.
const RESTATE_ASK = 'send the reviewer this, once: "Restate your notes in one block: the line NOTES:, then one line per note <grade> | <file:line> | <the exact input> | <the wrong result>, then the line END NOTES; or the one line NOTES: none."';
const RESTATED_AGAIN = 'the reviewer restated once and its report is still not in the NOTES shape: the owner decides it (end list)';
// Why a reviewer report is not in the shape, as the Blocker's text, or '' when it is: no NOTES block; a block line
// that is not in the shape; a FAIL verdict over a block with no Blocker, Bug or Gap (audit 4, 2026-11-17: a FAIL never
// becomes an empty pass). A verdict line inside a fenced code block (a reviewer's test) is an example (2026-11-22).
function reportProblem(report) {
  const block = noteBlock(report);
  if (!block.found) return 'the report holds no NOTES block: ' + RESTATE_ASK;
  if (block.bad.length) return 'the report\'s NOTES block holds ' + block.bad.length + ' line(s) not in the shape, the first: "' + block.bad[0] + '": ' + RESTATE_ASK;
  const failed = FAIL_VERDICT.test(String(report || '').replace(/\r/g, '').replace(FENCED, ''));
  if (failed && !block.notes.some((n) => /^(?:Blocker|Bug|Gap)$/.test(n.kind))) return 'the reviewer said FAIL but its NOTES block holds no Blocker, Bug or Gap: ' + RESTATE_ASK;
  return '';
}
// The report file a tool call reads, or '': the Read tool's .md or .txt file, or the last .md or .txt word of a shell
// command that shows a file (cat, type, Get-Content). Only the newest REPORT_PATHS_KEPT calls are kept.
const REPORT_PATHS_KEPT = 50;
const SHOW_FILE = /^\s*(?:cat|type|Get-Content|gc|head|tail|more|less)\b/i;
function reportPathOf(blk) {
  const input = blk.input || {};
  if (blk.name === 'Read' && typeof input.file_path === 'string' && /\.(?:md|txt)$/i.test(input.file_path)) return input.file_path;
  if (!SHELL_TOOLS.has(blk.name)) return '';
  const command = String(input.command || '').slice(0, 2000);
  for (const part of command.split(/&&|;|\|/).reverse()) {
    if (!SHOW_FILE.test(part)) continue;
    const words = part.trim().split(/\s+/).map((w) => w.replace(/^["']|["']$/g, ''));
    const file = words.reverse().find((w) => /\.(?:md|txt)$/i.test(w));
    if (file) return file;
  }
  return '';
}
// The lines of a report with no NOTES block that leave a choice to the user, as Questions (an expert seat's report only):
// each line outside a fenced code block, cut to NOTE_CHARS before the pattern runs.
function askLines(report) {
  const out = [];
  let fence = '';
  for (const row of String(report || '').replace(/\r/g, '').split('\n')) {
    const f = FENCE_LINE.exec(row.slice(0, 8));
    if (f) { if (!fence) fence = f[1]; else if (f[1] === fence) fence = ''; continue; }
    const text = row.trim().slice(0, NOTE_CHARS).replace(/\s+/g, ' ');
    if (!fence && text && ASKS_USER.test(text)) out.push({ kind: 'Question', text: unmarked(text) });
  }
  return out;
}
// The note checker (2026-11-17, user decision): an independent run whose prompt starts "Seat: Note check" may refute
// a note; the author alone never can. Its `REFUTED <n> — <evidence>` lines make note n refutable (st.refutable:
// { n, evidence }) when the note exists, is open, was written before that run started and is no Blocker.
const NOTE_CHECK_PROMPT = /^\s*Seat:[ \t]*Note check\b/i;
const NOTE_CHECK_SEAT = 'expert: note check';
// Only the guards' own numbers count: a K number belongs to one note-check brief, not to a NOTE number.
// The shapes of note-check.mjs are read: lead-in marks, a colon after REFUTED, backticks around the number.
const REFUTED_RE = /^[ \t]*(?:(?:[-*•]|\d{1,3}[.)]|#{1,6}|>)[ \t]+)?[`*_ \t]*REFUTED:?[ \t]+(?:NOTE[ \t]+)?[`*_]*(\d{1,4})[`*_]*[ \t]*(?:[—–:]|-)[ \t]*[`*_]*[ \t]*(\S.*)$/gim;
const FILE_LINE = /\w\.\w+[`*_"']*:\d+/;
// A CONFIRMED or UNSURE line for a note, in the same shapes (a separator after the number, so "CONFIRMED 3 files" is prose).
// Repair (2026-11-17): as wide as note-check.mjs's own reader (marks after the verdict word, no separator needed after
// the number, "K1", "1 and 2"); a prose line such as "CONFIRMED 1 file holds it" then only withdraws a refutation,
// which is the safe side. m[1]: the numbers of the line.
const NOT_REFUTED_RE = /^[ \t]*(?:(?:[-*•]|\d{1,3}[.)]|#{1,6}|>)[ \t]+)?[`*_ \t]*(?:CONFIRMED|UNSURE)[`*_]*[ \t]*:?[ \t]*[`*_]*(?:NOTE[ \t]+|K[ \t]*)?[`*_]*(\d{1,4}(?:(?:[ \t]*,[ \t]*|[ \t]+(?:and|&)[ \t]+)(?:K[ \t]*)?\d{1,4})*)(?!\d)/gim;
// 2026-11-18 (audit 3, user decision): a note kind the checker never refutes. A Blocker and a Question go to the user;
// the checker gives its view, the user's words close them.
// A note that asks the user to decide (a Gap or Bug line with "you decide", asks: true) is the user's too.
// 2026-12-07 (owner, test 10 problem 10): a Blocker the note check refuted closes with its refuted line; only a Question
// (or a note that asks the user) still waits for the user's words.
const NEVER_REFUTED = /^Question$/;
const neverRefuted = (note) => NEVER_REFUTED.test(note.kind) || note.asks === true;
// One verdict of the checker run launched at `launch` for note n. refuted: the evidence of a valid REFUTED line, or
// null for a verdict that is not a refutation (CONFIRMED, UNSURE, an invalid REFUTED); confirmed: a CONFIRMED line.
// Verdicts apply in the order the checkers were LAUNCHED, not the order their results arrive: a result of an older
// launch changes nothing for a note once a newer launch gave a verdict for it (st.verdictLaunch: { n, launch }).
// A refutation holds for the newest launch only; a newer CONFIRMED reopens a note closed as refuted, while a note
// closed by the user's words or as fixed stays closed.
// 2026-11-18 (scoped staleness): answers are ordered by (launch, then the order the answers completed). reading is that
// order: the number of the answer reading (the count of keys in st.reportKeys when it was read, which only grows). A later
// answer of the SAME checker (a follow-up to it) beats its earlier one: REFUTED, then a CONFIRMED of the follow-up reopens.
function giveVerdict(st, n, launch, reading, refuted, confirmed) {
  const note = st.res.reviewNotes[n - 1];
  if (!note || !(st.noteSeqs[n - 1] < launch)) return;
  const known = st.verdictLaunch.find((v) => v.n === n);
  if (known && known.launch > launch) return;
  if (known) known.launch = launch; else st.verdictLaunch.push({ n, launch });
  const at = st.refutable.findIndex((r) => r.n === n);
  const held = at === -1 ? null : st.refutable[at];
  if (refuted !== null) {
    if (note.outcome || neverRefuted(note)) return;
    if (held && held.reading === reading) return;   // the same answer named it twice: the first line stands
    if (at !== -1) st.refutable.splice(at, 1);
    st.refutable.push({ n, evidence: refuted.slice(0, NOTE_CHARS), launch, reading });
    return;
  }
  if (!held) return;
  if (!note.outcome) { st.refutable.splice(at, 1); return; }
  if (confirmed && note.outcome === 'refuted' && held.reading !== reading) {
    st.refutable.splice(at, 1);
    note.outcome = null; delete note.evidence; delete note.problem;
  }
}
function readRefutations(st, report, key, readKey = '') {
  const launch = key ? Number(String(key).slice(String(key).lastIndexOf('@') + 1)) : NaN;
  if (!Number.isFinite(launch)) return;
  const raw = String(report || '').replace(/\r/g, '');
  // A refutation is read fence-free (code blocks blanked, same places); a CONFIRMED or UNSURE line is read in a code block
  // too, as it only withdraws or reopens (2026-11-18, audit 3 repair: note-check.mjs reads it there as well).
  const text = raw.replace(FENCED, (b) => b.replace(/[^\n]/g, ' '));
  readSameLines(st, text, launch);
  // The checker's last verdict for a note wins (2026-11-17): the verdict lines of both kinds, in the order written.
  const verdicts = [...[...text.matchAll(REFUTED_RE)].map((m) => ({ at: m.index, m })), ...[...raw.matchAll(NOT_REFUTED_RE)].map((m) => ({ at: m.index, m, other: true }))]
    .sort((a, b) => a.at - b.at);
  // One reading per checker run: a second copy of the run (hand-back and finish notice) must not re-arm a refutation
  // that a later run withdrew. A SendMessage to the checker gives a reading of its own (readKey), never a new launch.
  if (verdicts.length) {
    // 2026-11-18 (repair 5): the reading is keyed by the answer's own text, not by a SendMessage number: another text from the
    // same checker is a later reading (a follow-up sent by id or by name, or none seen); the same text is a copy.
    const ncKey = key + '#nc~' + require('crypto').createHash('sha1').update(raw.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);
    if (st.reportKeys.includes(ncKey)) return;
    st.reportKeys.push(ncKey);
  }
  const reading = st.reportKeys.length;   // the order the answers were read in (see giveVerdict)
  for (const { m, other } of verdicts) {
    if (other) {
      // CONFIRMED or UNSURE: an open note is no longer refutable. A CONFIRMED of a newer launch also reopens a note
      // closed as refuted (2026-11-18); a note closed by the user's words or as fixed stays closed.
      const confirmed = /^[^A-Za-z]*CONFIRMED/i.test(m[0]);
      for (const num of m[1].match(/\d+/g)) giveVerdict(st, Number(num), launch, reading, null, confirmed);
      continue;
    }
    // A REFUTED line without a file and line, or too short, is no refutation: for the newest launch it withdraws one.
    const evidence = m[2].replace(/[`*_\s]+$/, '').trim();
    giveVerdict(st, Number(m[1]), launch, reading, evidence.length < 12 || !FILE_LINE.test(evidence) ? null : evidence, false);
  }
}

// What the user typed, compared without case and with spaces collapsed (curly quotes made straight).
function userText(s) {
  return String(s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
}
// The words of a message the user typed, or null. This host marks the user's own turns with
// origin.kind "human" (queued while the assistant worked: humanTurn). Tool results, hook messages,
// system reminders, notices and a helper's hand-back are not the user. An older host writes no origin:
// then a message the host or a tool wrote starts with a tag or a fixed phrase.
const HOST_BLOCKS = /<(task-notification|system-reminder)>[\s\S]*?<\/\1>/g;
function humanWords(entry) {
  const a = entry.attachment;
  if (a && typeof a === 'object') {
    if (a.type !== 'queued_command' || a.commandMode !== 'prompt' || a.isMeta || typeof a.prompt !== 'string') return null;
    const human = a.origin && typeof a.origin === 'object' ? a.origin.kind === 'human' : a.humanTurn === true;
    return human && !a.prompt.startsWith('<agent-message') ? a.prompt.replace(HOST_BLOCKS, '').trim() || null : null;
  }
  if (entry.type !== 'user' || !entry.message || entry.message.role !== 'user' || entry.isMeta || entry.isCompactSummary || entry.isVisibleInTranscriptOnly) return null;
  const c = entry.message.content;
  const text = typeof c === 'string' ? c
    : Array.isArray(c) && c.length && c.every((b) => b && (b.type === 'text' || b.type === 'image')) ? c.filter((b) => b.type === 'text').map((b) => String(b.text || '')).join('\n')
    : null;
  if (text === null) return null;
  const own = text.replace(HOST_BLOCKS, '').trim();
  if (entry.origin && typeof entry.origin === 'object') return entry.origin.kind === 'human' && own ? own : null;
  return own && !/^(?:<|\[Request interrupted|Stop hook feedback|Caveat:)/.test(own) && !HAND_BACK_FRAME.test(own) ? own : null;
}

// The user's words are kept, at most about 60 000 characters (the newest), so the saved scan state stays small.
// 2026-12-08 (owner, last fix part 2, B3; test 11 problem 3): "My words typed at the plan stop or in the middle of a task
// are accepted …, and a Question they already answer is not asked again." N9 (a Question) had to be asked again in the end
// list, because only words typed while a note was open were kept. Words are now kept when no note is open too; a Question
// (or a note that asks the user) may be closed by words typed before its report (applyOutcome). Every other note still
// needs words typed after its report.
const USER_WORDS_CHARS = 60000;
function pruneUserWords(st) {
  let total = 0;
  for (let i = st.userWords.length - 1; i >= 0; i--) {
    total += st.userWords[i].text.length;
    if (total > USER_WORDS_CHARS) { st.userWords = st.userWords.slice(i + 1); break; }
  }
}
function keepUserWords(st, seq, words) {
  st.userWords.push({ seq, text: userText(words).slice(0, USER_WORDS_CHARS) });
  pruneUserWords(st);
}
// A carried decision (2026-11-19, the owner's yes; off unless he sets `git config sanad.carryDecision true`).
// An answer the owner gave in the AskUserQuestion dialog is kept with its call id (st.decisions), also when
// no note is open. It may close a LATER note only when all of these hold: the independent note checker wrote
// `SAME <n> = <k>`, note k was closed by that dialog answer, the quoted words are in that answer, no file
// either note names changed since the answer, and note n is no Blocker and names no security or ticket-line
// matter. The author never links two notes: only the checker's line does.
const DECISIONS_KEPT = 40;
const DECISION_CHARS = 2000;
function keepDecision(st, id, seq, words) {
  st.decisions.push({ id: String(id), seq, text: userText(words).slice(0, DECISION_CHARS) });
  if (st.decisions.length > DECISIONS_KEPT) st.decisions.splice(0, st.decisions.length - DECISIONS_KEPT);
}
// The checker's line, read outside code blocks: `SAME 7 = 3`, `SAME: NOTE 7 = NOTE 3`, with list or bold marks.
const SAME_RE = /^[ \t]*(?:(?:[-*•]|\d{1,3}[.)]|#{1,6}|>)[ \t]+)?[`*_]*SAME[`*_]*[ \t]*:?[ \t]*(?:NOTE[ \t]+)?[`*_]*(\d{1,4})[`*_]*[ \t]*=[ \t]*(?:NOTE[ \t]+)?[`*_]*(\d{1,4})[`*_]*(?![\d.,]*\d)/gm;
// Each SAME line of the checker run launched at `launch`: both notes exist and were written before that run
// started. The newest launch's line for a note stands (st.sameAs: { n, k, launch }).
function readSameLines(st, text, launch) {
  for (const m of text.matchAll(SAME_RE)) {
    const n = Number(m[1]), k = Number(m[2]);
    if (n === k || !st.res.reviewNotes[n - 1] || !st.res.reviewNotes[k - 1]) continue;
    if (!(st.noteSeqs[n - 1] < launch) || !(st.noteSeqs[k - 1] < launch)) continue;
    const at = st.sameAs.findIndex((x) => x.n === n);
    if (at !== -1 && st.sameAs[at].launch > launch) continue;
    if (at !== -1) st.sameAs.splice(at, 1);
    st.sameAs.push({ n, k, launch });
  }
}
// A note the owner's earlier answer never closes: it reopens a round, whatever was decided before.
const NEVER_CARRIED = /\b(?:secur\w+|auth\w*|access|permission\w*|roles?|tenant\w*|secret\w*|token\w*|password\w*|injection|idor|xss|csrf|ticket|data[ \t]+loss|saved[ \t]+data)\b|\b[TC]\d+\b/i;
// A tag (T3, C2) names a ticket line or a check, in brackets, grouped ([C1, C2]) or bare: the same limit as the word ticket.
const neverCarried = (note) => note.kind === 'Blocker' || NEVER_CARRIED.test(String(note.text || ''));
// A hygiene note (2026-11-25, owner): a Gap the reviewer marks HYGIENE (`Gap (HYGIENE) — …`: copied code, naming,
// structure) holds neither the stop nor the push and is not fixed in the loop; it goes to the owner's end list.
// A Blocker and a Bug never, whatever mark they carry; nor a Gap that names security, access, a tenant, a token,
// saved data or a ticket line (the same words an owner's earlier answer never carries), nor one that asks the owner.
// Review fix (2026-11-25): a word list alone missed "unauthorized", "credentials", "SQL". So a hygiene note must also
// have the hygiene shape the checklist asks for: a `fix cost:` part and no wrong result (`→` / `->`), and the list
// of words that keep a note open is wider here than NEVER_CARRIED. A note text of NOTE_CHARS may have been cut, and
// the cut part may name a risk: it stays open. The fix-cost part also keeps an older `Gap (HYGIENE)` tag (written
// before this rule, with no cost) an open note on a rescan. Any doubt keeps the note open.
const HYGIENE_NEVER = /\w*auth\w*|\b(?:credential\w*|keys?|jwt|expir\w*|forg\w+|sql|pii|privilege\w*|log[ \t-]?ins?|sessions?|cookies?|owners?|leak\w*|releas\w*|expos\w+|bypass\w*|unsafe|vulnerab\w*|crash\w*|lost|loses?|wrong|misses|skips?)\b/i;
function hygieneNote(kind, cls, text, asks) {
  const s = String(text || '');
  return kind === 'Gap' && cls === 'HYGIENE' && asks !== true && s.length < NOTE_CHARS && /\bfix cost\s*:/i.test(s) && !/→|->/.test(s) &&
    !NEVER_CARRIED.test(s) && !HYGIENE_NEVER.test(s);
}
// The owner's switch, read only when every other condition of a carried decision holds (a rare line).
const carrySwitches = new Map();
function carrySwitch(cwd) {
  const dir = String(cwd || '');
  if (!dir) return false;
  if (!carrySwitches.has(dir)) {
    let on = false;
    try {
      on = require('child_process').execFileSync('git', ['config', '--get', 'sanad.carryDecision'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, windowsHide: true }).trim().toLowerCase() === 'true';
    } catch (e) { on = false; }
    carrySwitches.set(dir, on);
  }
  return carrySwitches.get(dir);
}
// The note k whose dialog answer may close note n with the quoted words, or 0.
function carriedFrom(notes, n, note, quote, c) {
  const link = (c.same || []).find((x) => x.n === n);
  if (!link || !(link.launch < c.seq) || neverCarried(note)) return 0;
  const first = notes[link.k - 1];
  // The limit holds for the earlier note too: its answer is never reused for a limited matter.
  if (!first || neverCarried(first)) return 0;
  const by = first && first.outcome === 'user' ? (c.closedBy || []).find((b) => b.n === link.k) : null;
  const said = by ? (c.decisions || []).find((d) => d.id === by.id) : null;
  if (!said || !said.text.includes(quote)) return 0;
  const changed = (c.changes || []).some((e) => { const ch = typeof e === 'number' ? { seq: e, path: '' } : e; return ch.seq > said.seq && ch.seq < c.seq && (changeCancels(ch, note, '') || changeCancels(ch, first, '')); });
  if (changed) return 0;
  return typeof c.carry === 'function' && c.carry() === true ? link.k : 0;
}
function humanTurn(st, words, at = '') {
  const seq = ++st.seq;
  st.res.turnClaim = false;
  keepUserWords(st, seq, words);
  // 2026-12-11 (owner, PR 1 item 2): the owner's switch, as a backup of the prompt hook (sanad-switch.js): the stop gate
  // sees it even when that hook missed it. Only here, from a message the owner typed: never a tool result, a hook or
  // host message, a helper's hand-back or an AskUserQuestion answer (those never reach humanTurn). The newest wins.
  const kind = offWords(words);
  if (kind) st.res.sanadOff = { seq, kind, at: String(at || '') };
}
// The owner's switch words (lib/sanad-off.cjs matchOff), read lazily; any error: no switch.
let offLib = null;
function offWords(words) {
  try {
    if (!offLib) offLib = require(path.join(__dirname, 'sanad-off.cjs'));
    return offLib.matchOff(words) || null;
  } catch (e) { return null; }
}
// The lines the workflow asks Sanad's builder to write (2026-12-11, owner, PR 1 item 1): a verdict, a note answer, a
// retired check, a declared probe, each at the start of a line outside code blocks. A session with none of them, no
// code write, no check run and no reviewer is no code task: the stop gate says nothing there.
const WORKFLOW_LINE = /^[ \t]*(?:[-*•][ \t]+)?(?:\*\*|`)?(?:(?:GATE|REVIEW):[ \t]*(?:PASS|FAIL)\b|NOTE[ \t]+\d{1,4}[ \t]*:|CHECK RETIRED:|PROBE EXPECTED:)/m;
function workflowLines(text) {
  return typeof text === 'string' && WORKFLOW_LINE.test(text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ''));
}

// The user's answers in an AskUserQuestion result (2026-11-16: `NOTE 38: user — "Leave it for now
// (Recommended)"` stayed open, as the dialog's answer was not the user's words). The host writes
//   Your questions have been answered: "<question>"="<answer>", "<question>"="<answer>". You can now continue…
// (an older host: `User has answered your questions: …`), and this host also keeps toolUseResult.answers. An
// "Other" answer the user typed comes the same way. Only the answers count: the question is the assistant's text.
// questions: the call's own question texts; an answer is read only after its own question's `"<question>"="`.
const ASK_ANSWERED = /^\s*(?:Your questions have been answered|User has answered your questions?)\s*:\s*/i;
const ASK_PAIR = /"([^"\n]*)"="([\s\S]*?)"(?=\s*,\s*"|\s*\.\s+\S|\s*\.?\s*$)/g;
function askAnswers(blk, entry, questions) {
  const text = resultText(blk, null);
  const head = ASK_ANSWERED.exec(text);
  if (!head) return [];
  const t = entry.toolUseResult;
  if (t && typeof t === 'object' && t.answers && typeof t.answers === 'object' && !Array.isArray(t.answers)) {
    return Object.values(t.answers).filter((a) => typeof a === 'string' && a.trim());
  }
  const s = text.slice(head[0].length);
  // No question texts kept (a call without them): the pairs as written; a question holds no quote here.
  if (!questions.length) return [...s.matchAll(ASK_PAIR)].map((m) => m[2]).filter((a) => a.trim());
  const starts = [];
  let from = 0;
  for (const q of questions) {
    const at = s.indexOf('"' + q + '"="', from);
    if (at === -1) { starts.push(null); continue; }
    starts.push({ at, body: at + q.length + 4 });
    from = at + q.length + 4;
  }
  const out = [];
  starts.forEach((p, i) => {
    // An answer whose next question was not found has no known end: it could hold that question's text.
    if (!p || (i + 1 < starts.length && !starts[i + 1])) return;
    const next = starts[i + 1];
    let a = s.slice(p.body, next ? next.at : s.length);
    a = next ? a.replace(/"\s*,\s*$/, '') : a.slice(0, Math.max(0, a.lastIndexOf('"')));
    if (a.trim()) out.push(a);
  });
  return out;
}

// An outcome line in an assistant text (code blocks already removed): optional list marker, bold or
// backtick, then `NOTE <n>: fixed|user —`.
// 2026-12-08 (owner, last fix part 2, B2; test 11 problem 10): `fixed, no behavior change —` is a fixed line too (a refactor
// the re-check confirmed); it is judged by the same rule as any fixed line (a code change and a passing test after the note).
const OUTCOME_RE = /^[ \t]*(?:[-*•][ \t]+)?(?:\*\*|`)?NOTE[ \t]+(\d{1,4})[ \t]*:[ \t]*(fixed|user|refuted|Fixed|User|Refuted|FIXED|USER|REFUTED)\b(?:,[ \t]*no behavior change)?(?:\*\*)?[ \t]*[—–-][ \t]*(.*)$/gm;
const FENCED = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
// Each outcome line of a text (code blocks removed) on notes; seqs: each note's report seq; words: the
// user's words kept for open notes. A note already closed stays as it is, so applying twice changes nothing.
function applyOutcomes(notes, seqs, words, plain, ctx) {
  if (!notes.length || !/NOTE[ \t]+\d/.test(plain)) return false;
  for (const m of plain.matchAll(OUTCOME_RE)) applyOutcome(notes, seqs, words, Number(m[1]), m[2], m[3], ctx);
  return true;
}
// The notes still open once the final text's own outcome lines count: the host hands the stop gate that
// text before the transcript may hold it (2026-11-12, follow-up C). The scan result is not changed.
function openNotesAfter(r, text) {
  const notes = (r && Array.isArray(r.reviewNotes) ? r.reviewNotes : []).map((n) => ({ ...n }));
  applyOutcomes(notes, (r && r.reviewNoteSeqs) || [], (r && r.reviewUserWords) || [], String(text || '').replace(FENCED, ''),
    { seq: Infinity, edits: (r && r.reviewEditSeqs) || [], scripts: (r && r.reviewScriptWrites) || [], changes: (r && r.reviewChangeSeqs) || [], passes: (r && r.reviewPassSeqs) || [], refutable: (r && r.reviewRefutable) || [],
      same: (r && r.reviewSame) || [], decisions: (r && r.reviewDecisions) || [], closedBy: [...((r && r.reviewClosedBy) || [])], carry: () => carrySwitch(r && r.reviewCwd) });
  return notes.filter((n) => !n.outcome);
}
// The final text holds only note answers the guards accept (2026-11-25, owner): each line that is not blank is one
// outcome line, of a note of this session that is closed once the text counts. Such a text has no tool call, so
// it ends the turn; the stop gate sends the author on with the next step (stop-gate.js, SG-GO-ON). What counts
// as an answer is openNotesAfter's own rule: a line it does not accept leaves its note open, and the text is no
// such text. A text with any other line (a question, a code block, a verdict) is no such text either.
const OUTCOME_ONE = new RegExp(OUTCOME_RE.source);
function noteAnswersOnly(r, text) {
  const rows = String(text || '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (!rows.length) return false;
  const notes = r && Array.isArray(r.reviewNotes) ? r.reviewNotes : [];
  const named = [];
  for (const row of rows) {
    const m = OUTCOME_ONE.exec(row);
    if (!m) return false;
    named.push(Number(m[1]));
  }
  const open = new Set(openNotesAfter(r, text).map((n) => n.n));
  return named.every((n) => notes.some((x) => x.n === n) && !open.has(n));
}
// The final text holds only lines the workflow asks to send alone (2026-11-29, owner, final 1 task 2; bench 5 problem
// 20: a CHECK RETIRED line alone ended the turn and the owner waited 3.7 minutes). Each line that is not blank is an
// accepted note answer (as noteAnswersOnly), a verdict line (`REVIEW:` or `GATE:` with PASS or FAIL), a CHECK RETIRED
// line with its JSON, or one plain sentence right before a verdict line (the sentence the owner reads before it). A
// question, a code block, a push command or any other line makes it no such text. Gives null, or the kinds found:
// { notes, verdicts: [{ word: 'REVIEW' | 'GATE', pass }], retired, ask, onlyAsk }.
const VERDICT_ALONE = /^(REVIEW|GATE):[ \t]*(PASS|FAIL)\b[^\n]*$/;
const RETIRED_ALONE = /^CHECK RETIRED:[ \t]*(\{.*\})[ \t]*$/;
// Review round 1 (2026-11-29): a line with a question mark, or a line that asks the owner to decide, makes it no such
// text (the builder waits for the owner); a note answer's own line is exempt, since it may quote the owner's words.
// 2026-12-07 (owner, speed part 2 task 2; test 9 problem 9): an open note that is the owner's to close (a Question, or a
// note that asks the owner) no longer makes it no such text: the owner was asked nothing, and such a note goes to the
// end list. The kinds then hold ask: true, and the way on ends with the end list.
// A question mark that ends a question: before a space, the end, or a closing mark. Not the ? of a URL or a query
// ("/search?q=demo"), review round 1.
const ASKS_MARK = /\?(?=$|[\s"'`)\]*_.,;:!?])/;
function linesAloneOnly(r, text) {
  const rows = String(text || '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (!rows.length || rows.some((l) => !OUTCOME_ONE.test(l) && (ASKS_MARK.test(l) || ASKS_USER.test(l)))) return null;
  const open = openNotesAfter(r, text), mine = (n) => n.kind === 'Question' || n.asks;
  // onlyAsk (review round 1): every open note is the owner's, so a FAIL has no cause the builder can fix.
  const kinds = { notes: false, verdicts: [], retired: false, ask: open.some(mine), onlyAsk: open.length > 0 && open.every(mine) };
  const named = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const note = OUTCOME_ONE.exec(row);
    if (note) { kinds.notes = true; named.push(Number(note[1])); continue; }
    const verdict = VERDICT_ALONE.exec(row.trim());
    if (verdict) { kinds.verdicts.push({ word: verdict[1], pass: verdict[2] === 'PASS' }); continue; }
    const retired = RETIRED_ALONE.exec(row.trim());
    if (retired) {
      try { const j = JSON.parse(retired[1]); if (!j || typeof j !== 'object' || Array.isArray(j)) return null; } catch (e) { return null; }
      kinds.retired = true; continue;
    }
    const next = rows[i + 1];
    const sentence = row.trim().length <= 300 && !/[?`]/.test(row) && !PUSH_COMMAND.test(row) && !FENCE_LINE.test(row);
    if (sentence && next !== undefined && VERDICT_ALONE.test(next.trim())) continue;
    return null;
  }
  if (!kinds.notes && !kinds.verdicts.length && !kinds.retired) return null;
  if (named.length) {
    const notes = r && Array.isArray(r.reviewNotes) ? r.reviewNotes : [];
    const open = new Set(openNotesAfter(r, text).map((n) => n.n));
    if (!named.every((n) => notes.some((x) => x.n === n) && !open.has(n))) return null;
  }
  return kinds;
}
const FIXED_NEEDS_CHANGE ='a fixed line needs a code change and a passing test after the note; a note that needs no change, or a text-only fix (a doc, a locale or a config file), is refuted by the note check or closed by the words the user typed';
// Whether a script write { dir, from, to, names } changed a code file: a file of the repository that holds `dir` (tracked,
// or new and not ignored) that is a code path, whose file name the script's own text holds (names), and whose time on
// disk lies between the script's launch and its result (2 s either way). The answer is kept on the write once known; no
// folder, no times, a git error or the 5 s budget spent: false (the
// note stays open, as before: never a pass by error).
const SCRIPT_SLACK_MS = 2000, SCRIPT_BUDGET_MS = 5000;
function scriptChangedCode(w) {
  if (typeof w.changed === 'boolean') return w.changed;
  const from = Date.parse(w.from || ''), to = Date.parse(w.to || '');
  const dir = String(w.dir || '');
  if (!Number.isFinite(from) || !Number.isFinite(to) || !dir || !/^(?:[A-Za-z]:[\\/]|\/)/.test(dir)) return false;
  const until = Date.now() + SCRIPT_BUDGET_MS;
  const git = (args, cwd) => { try { return require('child_process').execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.max(500, until - Date.now()), windowsHide: true, maxBuffer: 64 * 1024 * 1024 }); } catch (e) { return null; } };
  const folder = process.platform === 'win32' ? dir.replace(/^\/([A-Za-z])(?=\/|$)/, '$1:') : dir;
  const top = (git(['rev-parse', '--show-toplevel'], folder) || '').trim();
  if (!top) return false;
  const listed = git(['--no-optional-locks', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], top);
  if (listed === null) return false;
  const named = new Set(Array.isArray(w.names) ? w.names : []);
  for (const name of new Set(listed.split('\0'))) {
    if (Date.now() > until) return false;
    if (!name || !isCodePath('repo/' + name) || !named.has(path.posix.basename(name).toLowerCase())) continue;
    let ms;
    try { ms = fs.statSync(path.join(top, name)).mtimeMs; } catch (e) { continue; }
    if (ms >= from - SCRIPT_SLACK_MS && ms <= to + SCRIPT_SLACK_MS) { w.changed = true; return true; }
  }
  w.changed = false;
  return false;
}
const REFUTE_NEEDS_CHECK = 'only a note the note check refuted can be closed as refuted (a Question: never)';
const REFUTE_QUESTION = 'a Question is closed only by the words the user typed: the note check gives its view to the user, it never closes a Question (nor a note that asks the user to decide)';
const REFUTE_STALE = 'the code or a test changed after the note check started: run the note check again, and refute only on its newest answer';
function applyOutcome(notes, seqs, words, n, kind, rest, ctx) {
  const note = notes[n - 1];
  if (!note || note.outcome) return;
  const said = String(rest).replace(/[`*\s]+$/, '').trim();
  const c = ctx || { seq: Infinity, edits: [], changes: [], passes: [], refutable: [] };
  if (kind.toLowerCase() === 'fixed') {
    // `<what changed and its test>` is the format example, not an answer.
    if (!(said.length >= 12 && !/^<[^>]*>$/.test(said))) { note.problem = 'a fixed line must say what changed and its test (12 characters or more)'; return; }
    // Audit 3 (2026-11-17): a claim alone closes nothing. After the note's report and before this line there must be a
    // code or test edit, and a passing check launched after that edit.
    const after = seqs[n - 1];
    const edit = c.edits.find((e) => e > after && e < c.seq);
    // 2026-12-09 (owner, sanad-last-4 item 3; test 12 problem 3): two fixes written by a Python script fed a heredoc were
    // refused twice, because such a write names no file and so is no author edit. Now git is asked: a script write after
    // the note, with a passing check after it, counts as the fix edit when a code file of its folder's repository changed
    // on disk while that script ran (scriptChangedCode). Which wins: this rule wins over "a write with no file name is no
    // author edit" for a fixed line only; a formatter run, a git move and a script that changed no code file still count
    // as nothing, and a text-only fix still needs the note check or the user's words.
    const runs = (c.scripts || []).filter((w) => w && w.seq > after && w.seq < c.seq && c.passes.some((p) => p > w.seq && p < c.seq));
    if ((edit === undefined || !c.passes.some((p) => p > edit && p < c.seq)) && !runs.some((w) => scriptChangedCode(w))) {
      note.problem = FIXED_NEEDS_CHANGE + (runs.length ? `; git shows no code file changed while the ${runs.length} script run(s) after the note ran` : '');
      return;
    }
    note.outcome = 'fixed'; delete note.problem;
    return;
  }
  if (kind.toLowerCase() === 'refuted') {
    // Only an independent note checker may refute, never a Question (2026-11-18). A Blocker it refuted closes too (owner,
    // 2026-12-07, test 10 problem 10: refuted Blockers still went to the owner).
    if (note.kind === 'Question' || note.asks === true) { note.problem = REFUTE_QUESTION; return; }
    const hit = c.refutable.find((r) => r.n === n);
    if (!hit) { note.problem = REFUTE_NEEDS_CHECK; return; }
    // 2026-11-18: the check holds only for the code it looked at: a code or test edit after its launch cancels it.
    // Any content change counts (a git move, git apply, a locale file), not only a code or test edit (audit 3 repair).
    // 2026-11-18 (scoped staleness): only a change of a file the note or the evidence names, or one with no known path.
    // 2026-12-07 (task 1): and of such a file, only a change that touches a line the note or the evidence names (changesCancel).
    if (changesCancel(c.changes || [], hit.launch, c.seq, note, hit.evidence)) { note.problem = REFUTE_STALE; return; }
    note.outcome = 'refuted'; note.evidence = hit.evidence; delete note.problem;
    return;
  }
  const q = /["“]([^"“”]*)["”]/.exec(said);
  const quote = q ? userText(q[1]) : '';
  if (quote.length < 8) { note.problem = 'a user line needs the user\'s exact words in quotes (8 characters or more)'; return; }
  const after = seqs[n - 1];
  // B3 (2026-12-08): a Question, or a note that asks the user, is the user's own call: words they typed before its report
  // answer it too, so it is not asked again. Any other note needs words typed after its report.
  const owners = note.kind === 'Question' || note.asks === true;
  const typed = words.find((w) => (owners || w.seq > after) && w.seq < c.seq && w.text.includes(quote));
  if (typed) {
    note.outcome = 'user'; delete note.problem;
    // Closed by a dialog answer: its call id is kept, so the note checker may tie a later note to it.
    const answer = (c.decisions || []).find((d) => d.seq === typed.seq && d.text.includes(quote));
    if (answer && Array.isArray(c.closedBy) && !c.closedBy.some((b) => b.n === n)) c.closedBy.push({ n, id: answer.id });
    return;
  }
  const from = carriedFrom(notes, n, note, quote, c);
  if (from) { note.outcome = 'user'; note.carried = from; delete note.problem; }
  else note.problem = 'the quoted words are not in a message the user typed after this report';
}

// The final text claims the review passed: a line that starts with `REVIEW: PASS` or `GATE: PASS`
// (code blocks included: shown to the user, it still reads as a pass), or a code block with a command
// that runs `git push` or `gh pr create` (the user pushes by hand when the author hands one over).
// 2026-11-18: the push command counts wherever it stands in the text: a code block, inline backticks, quotes or
// plain words ("Run `git push origin HEAD:x`" was not seen before). The command may follow a backtick or quote.
const CLAIM_LINE = /^[ \t]*(?:REVIEW|GATE):[ \t]*PASS\b/m;
// 2026-11-18 (round 3): the command may follow any character but a word, dot or dash (bold, curly quotes, a path,
// a prompt `C:\repo>`), and git options may stand between git and push (`git --no-pager push`).
const PUSH_COMMAND = /(?<![A-Za-z0-9.-])git(?:\.exe)?["']?(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--?[A-Za-z][\w-]*(?:=\S+)?))*\s+push\b|(?<![A-Za-z0-9.-])gh(?:\.exe)?["']?\s+pr\s+create\b/;
function claimsReview(text) {
  const s = String(text || '');
  return CLAIM_LINE.test(s) || PUSH_COMMAND.test(s);
}

// The open notes as the stop gate and the push guard show them; at most 40 lines of notes.
const SHOWN_NOTES = 40;
function openNotesMessage(open) {
  const list = Array.isArray(open) ? open : [];
  if (!list.length) return '';
  const rows = list.slice(0, SHOWN_NOTES).map((n) => 'NOTE ' + n.n + ' (' + n.kind + '): ' + String(n.text).slice(0, 140) + (n.problem ? ' — still open: ' + n.problem : ''));
  if (list.length > SHOWN_NOTES) rows.push('… and ' + (list.length - SHOWN_NOTES) + ' more open notes, up to NOTE ' + list[list.length - 1].n + '.');
  const k = list[0].n;
  // The NOTE lines go in a message with no tool call (2026-11-16): text in a message that also runs a tool
  // may never reach the transcript, so its outcome lines never counted.
  return 'Reviewer notes without an outcome (rule 5: every reviewer note is fixed, or the user decides it):\n' + rows.join('\n') + '\n' +
    'To ask the user about a note, stop with the question and no verdict line or push command.\n' +
    'Answer each one in your next message, on its own line: `NOTE ' + k + ': fixed — <what changed and its test>` (only after a code change and a passing test that follow the note), `NOTE ' + k + ': refuted — <the note check\'s evidence>` (only a note the note check refuted, never a Question) or `NOTE ' + k + ': user — "<the user\'s exact words>"`. ' +
    'The NOTE lines go in a message with no tool call (text in a message that also runs a tool may never reach the record). A note is never closed by the author\'s own judgement. (SG-NOTES)';
}

// The reducer state of one scan: plain data only (Maps and Sets become arrays in the cache), so a
// later call continues where the last one stopped (2026-11-12, audit H17).
function newScanState() {
  return {
    res: { lastEdit: -1, lastEditPath: '', lastNonGitEdit: -1, lastNonRemoteEdit: -1, remoteCheckouts: [], lastNonSyncEdit: -1, lastNonSyncEditPath: '', syncMoves: [], lastGitRepo: '', passedTrees: [], passingReceipts: [], lastVerify: -1, lastVerifyResult: -1, lastFailedVerify: -1, lastFailedVerifyStop: -1, lastProbeFailure: -1, lastGreenProof: -1, lastPendingVerify: -1, lastPendingVerifyStop: -1, lastCancelledVerify: -1, lastCancelledVerifyCommand: '', lastGate: -1, lastGateVerdict: '', lastGateAt: '', lastReview: -1, lastReviewVerdict: '', completedCheck: null, lastBoundCheck: -1, lastProviderRun: -1, lastProviderResult: -1, lastFailedProvider: -1, lastPendingProvider: -1, lastReviewerRun: -1, lastReviewerResult: -1, lastReviewText: '', lastRangeDiff: -1, lastRangeDiffProof: -1, lastRangeDiffNew: [], lastRangeDiffOld: [], lastRangeDiffChanged: -1, lastRunningReviewer: -1,
      // Reviewer notes: { n, kind, text, outcome: null | 'fixed' | 'user', problem? }; the open ones are set by
      // finishScan. turnClaim: an assistant text since the user's last message has a REVIEW/GATE: PASS line or a
      // handed-over push (the stop gate's answer when the host does not send the last message).
      // reviewerLaunched: this session launched an independent reviewer (a report in a tool result counts only then).
      reviewNotes: [], openReviewNotes: [], turnClaim: false, reviewerLaunched: false,
      // The stop gate's git judge (2026-12-08, install scope part 3): the session's first and newest entry times, when the
      // last passing run started, when its result came and the folder it ran in, the launch of the first command or agent
      // after that result, the folder of the last edit, and the paths written with their folders (newest write once;
      // editPathsCut: the newest one dropped from the list, -1 for none). See keepEditPath.
      sessionStartAt: '', lastEntryAt: '', lastVerifyStartAt: '', lastVerifyAt: '', lastVerifyDir: '', callAfterVerifyAt: '', lastEditDir: '', editPaths: [], editPathsCut: -1,
      // The stop gate's wait rule (2026-12-09, sanad-last-5 item 1): this session's background jobs still running or
      // ended with their result unread: { id, desc, command, file, ended }. See noteJobCall.
      openJobs: [],
      // 2026-12-11 (owner, PR 1 item 1): the stop gate stays quiet in a session that is no code task. ownCodeWrite: the
      // newest write of a real code file by this session or its helpers (a git move or a generated write has no file name
      // and is none). lastWorkflowLine: the newest workflow line this session wrote (GATE:, REVIEW:, NOTE n:, CHECK RETIRED:,
      // PROBE EXPECTED:; see workflowLines).
      ownCodeWrite: -1, lastWorkflowLine: -1,
      // 2026-12-11 (owner, PR 1 item 2): the owner's newest typed "do not use Sanad" / "use Sanad again" words, as
      // { seq, kind, at } (kind: lib/sanad-off.cjs matchOff), or null. Only a message the owner typed (humanWords).
      sanadOff: null },
    seq: 0,
    pending: new Map(), // tool_use_id -> { editSeq, editPath, verifySeq }
    background: new Map(), // task id -> originating command (not its polling command)
    finishedUncollected: new Set(), // background task ids whose finish notice carried no exit code
    verificationStates: new Map(), // retries clear only the same command's failure
    providerStates: new Map(),
    reviewerCalls: new Map(),  // Agent tool_use id -> launch seq (reviewer prompt)
    reviewerAgents: new Map(), // agent id -> { launch, at, seat } (latest run, incl. SendMessage follow-ups)
    // Expert seats (2026-11-16): their reports give Question notes only, and never a reviewer run.
    expertCalls: new Map(),    // Agent tool_use id -> launch seq (braintrust-expert(-sonnet) or routing-boss)
    expertAgents: new Map(),   // agent id -> { launch, seat } (latest run, incl. SendMessage follow-ups)
    seatCalls: new Map(),      // Agent tool_use id of a reviewer or expert launch -> its seat (2026-11-17; see reviewerSeat)
    askCalls: new Map(),       // AskUserQuestion tool_use id -> its question texts (its answers are the user's words)
    reportPaths: new Map(),    // tool_use id of a call that shows a .md or .txt file -> its path (see reportPathOf; 2026-11-30)
    // For the task timer: each finished reviewer run, { launchAt, doneAt } (the entries' own times). A review
    // runs beside the other stages, so the timer lists it apart (2026-11-11: the report showed no review time).
    reviewerAt: new Map(),     // Agent tool_use id -> the launch entry's time
    reviews: [],
    // Every helper agent still working: launched in the background and not yet reported done. While one
    // launched after the last change works, the stop waits for it instead of asking for a check (2026-11-06).
    helperCalls: new Map(),    // tool_use id -> seq
    helpersRunning: new Map(), // agent id -> launch seq
    helperEditAt: new Map(),   // agent id -> seq of its newest code edit (see creditHelperEdit)
    retirements: [], // CHECK RETIRED lines: { seq, failed: [names], replacement: [names] }
    probes: [],      // PROBE EXPECTED lines: { seq, command: [names] }
    passes: [],      // passing verifications: { seq, command, checkId? }
    stopCalls: new Map(),      // TaskStop tool_use id -> background task id
    remoteCheckouts: [],       // moves to a fetched remote ref: { seq, repo }
    syncMoves: [],             // those moves and the git syncs (see gitSync): { seq, repo, remote } (2026-11-14)
    helperEdits: [],           // helper agents' edits not yet placed in time: { t, file, pos, edit }
    helperPending: new Map(),  // '<helper file>\n<tool_use id>' -> a helper's edit awaiting its result
    editSeqs: [],              // seq of every code or test edit (audit 3: a fixed line needs one after its note)
    scriptWrites: [],          // interpreters fed a heredoc that write: { seq, dir, from, to, changed? } (scriptChangedCode)
    changeSeqs: [],            // every content change: { seq, path } (path '' = unknown; see creditContent; 2026-11-18)
    refutable: [],             // notes a note checker refuted: { n, evidence, launch, reading }
    verdictLaunch: [],         // the newest checker launch that gave a verdict for a note: { n, launch } (see giveVerdict)
    noteSeqs: [],            // the seq of the report each reviewer note came in (same order as res.reviewNotes)
    noteSeats: [],             // the seat that wrote each note (same order; 2026-11-17, review score)
    noteClasses: [],           // the checklist line each note names, or an empty string (same order; see noteBlock)
    restates: [],              // a reviewer sent back to restate its report: { agent, n (its Blocker), from: [n], again? } (see addReport)
    reportKeys: [],            // each note a reviewer run gave: '<agent id>@<launch seq>#<note number>' (see addReport)
    userWords: [],             // what the user typed while a note was open: { seq, text } (see pruneUserWords)
    decisions: [],             // the owner's dialog answers: { id (the AskUserQuestion call), seq, text } (see keepDecision)
    sameAs: [],                // the note checker's SAME lines: { n, k, launch } (see readSameLines)
    closedBy: [],              // notes closed by a dialog answer: { n, id } (see applyOutcome)
    cwd: '',                   // the session's folder, from its newest entry (the owner's switch is read there)
    // This session's background jobs (2026-12-09, sanad-last-5 item 1; see noteJobCall).
    jobCalls: new Map(),       // tool_use id of a shell command launched in the background -> { command, reports, desc, seq, at }
    jobs: new Map(),           // task id -> { id, command, desc, file, targets, reports, seq, at, endSeq }
    jobReads: new Map(),       // tool_use id of a foreground call that names a job or shows its report -> [{ id, byExit, proof }]
    helperLaunches: new Map(), // '<helper file>\n<tool_use id>' of a worker's check -> the seq of its launch (see creditHelperEdit)
  };
}
const STATE_MAPS = ['pending', 'background', 'verificationStates', 'providerStates', 'reviewerCalls', 'reviewerAgents', 'reviewerAt', 'helperCalls', 'helpersRunning', 'helperEditAt', 'stopCalls', 'helperPending', 'expertCalls', 'expertAgents', 'askCalls', 'seatCalls', 'reportPaths', 'jobCalls', 'jobs', 'jobReads', 'helperLaunches'];
const STATE_LISTS = ['reviews', 'retirements', 'probes', 'passes', 'remoteCheckouts', 'syncMoves', 'helperEdits', 'noteSeqs', 'editSeqs', 'scriptWrites', 'changeSeqs', 'refutable', 'verdictLaunch', 'noteSeats', 'noteClasses', 'restates', 'reportKeys', 'userWords', 'decisions', 'sameAs', 'closedBy'];
function saveState(st) {
  const o = { ...st, finishedUncollected: [...st.finishedUncollected] };
  for (const k of STATE_MAPS) o[k] = [...st[k]];
  delete o.since;   // the start time belongs to the cache record, which is used only with the same one
  delete o.proofRuns;   // set by each scan (see scanOpen)
  return o;
}
// A cached state of any other shape is ignored (the scan starts from zero).
function restoreState(o) {
  const st = newScanState();
  if (!o || typeof o !== 'object' || !o.res || typeof o.res !== 'object' || typeof o.seq !== 'number' || !Array.isArray(o.finishedUncollected)) return null;
  for (const k of STATE_MAPS) {
    if (!Array.isArray(o[k]) || !o[k].every((e) => Array.isArray(e) && e.length === 2)) return null;
    st[k] = new Map(o[k]);
  }
  for (const k of STATE_LISTS) { if (!Array.isArray(o[k])) return null; st[k] = o[k]; }
  for (const [k, v] of Object.entries(st.res)) if (typeof o.res[k] !== typeof v || Array.isArray(o.res[k]) !== Array.isArray(v)) return null;
  st.finishedUncollected = new Set(o.finishedUncollected);
  if (typeof o.cwd !== 'string') return null;
  st.res = o.res; st.seq = o.seq; st.cwd = o.cwd;
  return st;
}

// The edit (and check) facts of an Edit-like or shell tool use, the same for the session and its helpers
// (editsOnly: a helper's, whose checks never count; only whether it verifies is kept, for the error rule).
function fillToolRecord(rec, blk, entry, seq, editsOnly = false) {
  if (EDIT_TOOLS.has(blk.name)) {
    const p = String(blk.input.file_path || blk.input.notebook_path || '');
    if (isCodePath(p)) { rec.editSeq = seq; rec.editPath = p; rec.nonGitEditSeq = seq; rec.noteEditSeq = seq; rec.nonRemoteEditSeq = seq; rec.nonSyncEditSeq = seq; rec.nonSyncEditPath = p; rec.edits = [{ seq, path: p, dir: '' }]; }
    if (isContentPath(p)) noteContentChange(rec, seq, p);   // 2026-11-18: any file counts for the note check, with its path
    return;
  }
  const segs = splitSegments(String(blk.input.command || ''));
  // A failed compound command must be retried as a whole; a success in
  // another directory or only its last test cannot erase that failure.
  // Display tails and redirections are not part of the identity (see identitySegments).
  if (!editsOnly) {
    rec.verifyKey = String(blk.input.cwd || blk.input.workdir || entry.cwd || '') + '\n' + identitySegments(segs).map(verificationIdentity).join(' ; ');
    rec.command = commandIdentity(blk.input.command);
    // 2026-12-11 (owner, PR 1 item 5): the same check in another spelling (a leading `cd`), for the stop gate only.
    rec.checkId = checkIdOf(String(blk.input.cwd || blk.input.workdir || entry.cwd || ''), segs, blk.name === 'Bash' && !!proc && proc.platform === 'win32');
    // A note's red run (note-check.mjs --red) is a red-proof run too: it is meant to fail until its green run fails.
    if (segs.some((s) => /^node(?:\.exe)?\s+\S*note-check\.mjs"?\s(?:.*\s)?--red\s/i.test(verificationCommand(s)))) rec.noteRed = true;
    const inGitBash = blk.name === 'Bash';   // only Git Bash reads /c/... as C:/... (samePath)
    const evidenceCall = evidenceRun(segs, inGitBash);
    if (evidenceCall) { rec.evidence = true; rec.verifySeq = seq + 0.001; if (evidenceCall.decorated) { rec.evidenceDecorated = true; rec.evidenceSpec = evidenceCall.spec; rec.evidenceDir = evidenceCall.dir || String(blk.input.cwd || blk.input.workdir || entry.cwd || ''); } }
    else if (roundRun(segs, inGitBash)) { rec.evidence = true; rec.round = true; rec.verifySeq = seq + 0.001; }
  }
  const expanded = expandVariables(segs, blk.name);
  // A red-proof bundle (`git stash push; <test>; git stash pop`) restores
  // the code it set aside, so its stash steps are not a net change; its
  // own failure accounting (setup/cleanup markers) still applies.
  const stashSave = (s) => /\bgit(?:\.exe)?\s+stash(?:\s+(?:push|save))?(?:\s|$)/i.test(s) && !/\bstash\s+(?:pop|apply|list|show)\b/i.test(s);
  const stashBack = (s) => /\bgit(?:\.exe)?\s+stash\s+(?:pop|apply)\b/i.test(s);
  const stashBundle = segs.some(stashSave) && segs.some(stashBack);
  // 2026-12-11 (owner, PR 1 item 5): a check inside such a bundle runs on the code set aside, so it is meant to fail:
  // its failure is no failed check for the stop gate when the code was surely put back (stashRestored); the push guard
  // still counts it.
  // 2026-12-12 (Codex review PR 109 F23): only when every check of the command ran between a stash and the pop after it
  // (`git stash push; git stash pop; dotnet test` tests the code as it is: its failure is real).
  // 2026-12-12 (Codex re-check PR 109 N19): each stash is matched with the first pop after it (the last open stash first),
  // and each check must run inside one such group: two `push; test; pop` groups in one command are two bundles, not a
  // bundle and a stray check. The restore count (stashPops) must be met by the output (stashRestored).
  if (!editsOnly && stashBundle) {
    const groups = [], open = [];
    segs.forEach((s, i) => { if (stashSave(s)) open.push(i); else if (stashBack(s) && open.length) groups.push([open.pop(), i]); });
    const checks = segs.map((s, i) => (segmentIsVerify(s) ? i : -1)).filter((i) => i !== -1);
    if (groups.length && checks.length && checks.every((i) => groups.some(([a, b]) => i > a && i < b))) { rec.stashBundle = true; rec.stashPops = groups.length; }
  }
  // The folder a git change lands in: its `-C <dir>`, else the last `cd <dir>`
  // before it in the same command, else the tool's own working directory.
  let cdDir = String(blk.input.cwd || blk.input.workdir || entry.cwd || '');
  // For the remote-tip check (2026-11-14): the same folder with a relative `cd` joined to the one before,
  // since the stop gate's git runs in the hook's folder, not the shell's; '' once it cannot be followed
  // (popd, `cd` alone). A GIT_* variable set in the command can point git elsewhere: no sync in it then.
  const gitBash = blk.name === 'Bash' && !!proc && proc.platform === 'win32';
  let syncDir = joinFolder(cdDir, '', gitBash);
  // 2026-12-22 (Codex second read of 1.6.5): nor after a `cd` that runs only when a step before it failed (afterOr).
  const stepOps = segmentOps(String(blk.input.command || '')), skipped = stepOps ? afterOr(String(blk.input.command || ''), stepOps) : [];
  const heredocAt = heredocWriteSegment(segs, String(blk.input.command || ''), cdDir);   // an interpreter fed a heredoc that writes (2026-11-18)
  const gitEnv = segs.some((s) => /(?:^|[\s;&|(])(?:export\s+|set\s+|\$env:)?GIT_[A-Za-z_]+\s*=/i.test(String(s)));
  for (let i = 0; i < segs.length; i++) {
    const frac = seq + (i + 1) / 1000;
    const cd = /^\s*(?:cd|Set-Location|pushd)\s+(?:\/d\s+)?("[^"]+"|'[^']+'|[^\s;&|]+)\s*$/i.exec(String(expanded[i]));
    if (cd) { cdDir = stripQuotes(cd[1]); syncDir = skipped[i] ? '' : joinFolder(cd[1], syncDir, gitBash); }
    else if (/^\s*\(?\s*(?:cd|chdir|sl|Set-Location|pushd|popd|Push-Location|Pop-Location)(?:\s|$)/i.test(String(expanded[i]))) syncDir = '';
    if (segmentIsVerify(segs[i])) { rec.verifySeq = frac; rec.verifyDir = syncDir; }   // verifyDir: the stop gate's git judge (2026-12-08)
    if (!editsOnly && segs.length === 1 && segmentIsProvider(segs[i])) rec.providerSeq = frac;
    if (!editsOnly && segs.length === 1 && /^git(?:\.exe)?\s+range-diff\s/i.test(String(segs[i]).trim())) {
      rec.rangeDiffSeq = frac;
      // 2026-11-17 (audit H1): only a bare run can be read as proof; a redirect, a substitution or a one-sided filter hides the new/changed commits.
      rec.rangeDiffReadable = rangeDiffCommandReadable(String(segs[i]));
    }
    const paths = [...segmentEditPaths(expanded[i], cdDir, i + 1 < expanded.length && readsStdin(expanded[i + 1]), i > 0 && (segmentIsVerify(segs[i - 1]) || isEvidenceCommand(segs[i - 1], blk.name === 'Bash')), i > 0 && isReporter(segs[i - 1]), blk.name === 'Bash'), ...(i === heredocAt ? ['<generated>'] : [])].filter((p) => !(stashBundle && p === '<git>' && /\bstash\b/i.test(segs[i])));
    // 2026-12-09 (owner, sanad-last-4 item 3): an interpreter fed a heredoc that writes is kept with its folder, so a fixed
    // line can ask git (scriptChangedCode) whether it changed a code file; by itself it is still no author edit.
    // Review by Codex (2026-12-09, note 4): with the file names the script holds (at most 200), so a code file that
    // something else changed meanwhile (a watcher, a code generator) never counts for it.
    if (i === heredocAt && !editsOnly) rec.scriptWrite = { seq: frac, dir: syncDir || joinFolder(cdDir, '', gitBash), names: [...new Set((String(blk.input.command || '').match(/[\w.@+-]+\.[A-Za-z][\w]{0,9}\b/g) || []).map((x) => x.toLowerCase()))].slice(0, 200) };
    // 2026-11-18 (audit 3 repair; scoped staleness): each change keeps its path; a git move has none ('').
    const noMove = gitMovesNoContent(expanded[i]);   // 2026-11-18 (repair 6): a git form that moves no file content
    for (const p of paths) if (p !== '<generated>' && !(noMove && GIT_CHANGE.test(p))) noteContentChange(rec, frac, GIT_CHANGE.test(p) ? '' : p);
    for (const p of contentChange(expanded[i], cdDir)) noteContentChange(rec, frac, p);
    if (paths.length) {
      // For the stop gate's git judge (2026-12-08): each path with the folder the command was in ('' when it cannot be
      // followed); a git change with its -C folder.
      const moveDir = gitEnv ? '' : gitMoveDir(expanded[i], syncDir, gitBash, blk.name);
      const dashC = /\bgit(?:\.exe)?\s+-C\s+("[^"]+"|'[^']+'|\S+)/i.exec(String(expanded[i]));
      // Round 4 (Codex 7): a doubt widens, never drops: main's folder (its -C, else the command's) is kept beside it.
      const mainDir = moveDir ? '' : dashC ? joinFolder(dashC[1], syncDir, gitBash) : syncDir;
      for (const p of paths) {
        // gitBash (2026-12-22): this /c/… path names C:/… (editsAreIn); the same text from PowerShell or the Edit tool does not.
        rec.edits.push({ seq: frac, path: p, dir: GIT_CHANGE.test(p) ? moveDir : syncDir, ...(gitBash && /^\/[A-Za-z]\//.test(stripQuotes(p)) ? { gitBash } : {}) });
        if (GIT_CHANGE.test(p) && mainDir) rec.edits.push({ seq: frac, path: p, dir: mainDir });
      }
      rec.editSeq = frac; rec.editPath = paths[0];
      if (paths.some((p) => !GIT_CHANGE.test(p))) rec.nonGitEditSeq = frac; if (paths.some((p) => !GIT_CHANGE.test(p) && p !== '<generated>')) rec.noteEditSeq = frac; // a git move or a formatter run is no author edit
      if (paths.some((p) => p !== '<git-remote>')) rec.nonRemoteEditSeq = frac;
      if (paths.some((p) => GIT_CHANGE.test(p))) {
        const repo = dashC ? stripQuotes(dashC[1]) : cdDir;
        if (GIT_CHANGE.test(paths[0])) rec.gitRepo = repo;
        if (paths.includes('<git-remote>')) rec.remotes.push({ seq: frac, repo });
      }
      // A git sync (or fetched-ref move) the stop gate may judge by its folder's state (2026-11-14); every
      // other path of the segment is a change of its own. The marker stays '<git>', so the push guard is unchanged.
      const sync = !gitEnv && paths.some((p) => GIT_CHANGE.test(p)) ? gitSync(expanded[i]) : null;
      const synced = (p) => !!sync && GIT_CHANGE.test(p);
      // Its path too (2026-11-17): when the syncs after it are credited, the stop gate names this edit, not them.
      if (paths.some((p) => !synced(p))) { rec.nonSyncEditSeq = frac; rec.nonSyncEditPath = paths.find((p) => !synced(p)); }
      if (sync) rec.syncs.push({ seq: frac, repo: sync.dir ? joinFolder(sync.dir, syncDir, gitBash) : syncDir, remote: paths.includes('<git-remote>') });
    }
  }
  // A check whose exit code a later part of the command hides is judged by its output alone (H4).
  if (!editsOnly && rec.verifySeq !== -1 && !rec.evidence) {
    const hidden = hiddenCheckRunners(String(blk.input.command || ''));
    if (hidden) rec.hidden = hidden;
    // A red-proof run, the only check of its command, or several with no other check (1.6.5 item 6): their arguments
    // and launch time find their run records.
    const proof = proofLaunch(segs, expanded, entry.timestamp, blk, String(blk.input.cwd || blk.input.workdir || entry.cwd || ''));
    if (proof) rec.proof = proof;
    // 2026-12-22 (Codex second read of 1.6.5): a proof this record holds none for (over ssh, a note's red run, beside another
    // check). maybeHelp: a check that may be a help call, on another machine too. severalProofs: one proof's line would pass
    // the other, and no run record can tell here.
    else {
      const filled = fillShellNames(segs, blk.name);
      if (segs.some((s, i) => segmentIsVerify(s) && maybeHelp(s, filled[i]))) rec.maybeHelp = true;
      if ((hidden && proofCount(segs) > 1) || (rec.maybeHelp && Math.max(proofCount(segs), segs.filter(segmentIsVerify).length) > 1)) rec.severalProofs = true;
    }
  }
}
// edits: every path written, with its folder (see keepEditPath); at: the launch entry's time; verifyDir: the folder a
// check ran in (see settleCheck).
const emptyRecord = (background) => ({ editSeq: -1, editPath: '', nonGitEditSeq: -1, noteEditSeq: -1, contentChangeSeq: -1, contentChanges: [], nonRemoteEditSeq: -1, remotes: [], nonSyncEditSeq: -1, nonSyncEditPath: '', syncs: [], verifySeq: -1, verifyKey: '', evidence: false, providerSeq: -1, rangeDiffSeq: -1, gitRepo: '', edits: [], at: '', verifyDir: '', background });

// Each finished run is its own entry, even when two share a launch time (2026-11-20): id = the tool-use id of
// the launch, seat = who it was. An entry saved by an older scan has no id: it stays valid, and the first run
// with the same launch time fills in its id and seat instead of adding a second entry.
function reviewDone(st, launchAt, doneAt, id, seat) {
  if (!launchAt || !doneAt) return;
  if (!id) {
    if (!st.reviews.some((r) => r.launchAt === launchAt)) st.reviews.push({ launchAt, doneAt });
    return;
  }
  if (st.reviews.some((r) => r.id === id)) return;
  const old = st.reviews.find((r) => r.launchAt === launchAt && !r.id);
  if (old) { old.id = id; old.seat = seat || 'reviewer'; return; }
  st.reviews.push({ launchAt, doneAt, id, seat: seat || 'reviewer' });
}

// The tool ids a line's tool_result blocks answer (as the host writes them: compact JSON, so quotes
// inside a result's text are escaped and never match).
const RESULT_ID = /"tool_use_id":"([^"\\]+)"/g;
function answersAny(l, maps) {
  let found = false;
  for (const m of l.matchAll(RESULT_ID)) { found = true; if (maps.some((map) => map.has(m[1]))) return true; }
  return !found;   // no id read: judge the whole line
}

// The stop gate's git judge (2026-12-08): the time of the session's first entry and of its newest one, from every line (a
// command's result that no call waits for is not parsed, so its own time field is read: the last one, near the line's end).
const TIME_FIELD = '"timestamp":"';
function noteTime(res, l) {
  const at = l.lastIndexOf(TIME_FIELD);
  if (at === -1) return;
  const from = at + TIME_FIELD.length, t = l.slice(from, l.indexOf('"', from));
  const ms = /^\d{4}-\d\d-\d\dT/.test(t) ? Date.parse(t) : NaN;
  if (!Number.isFinite(ms)) return;
  if (!res.sessionStartAt) res.sessionStartAt = t;
  if (!res.lastEntryAt || ms > Date.parse(res.lastEntryAt)) res.lastEntryAt = t;
}

// One line of the session's own transcript.
function feedLine(st, l) {
  // The host also writes a copy of each API request (`api-request-blob`): old tool calls,
  // results and verdicts again, out of order. Copies are not events (2026-11-09: copied
  // launches stayed "pending" and refused a PR; a copied old pass could follow a newer edit).
  if (l.startsWith('{"type":"api-request')) return;
  noteTime(st.res, l);
  if (!maybeLine(l) && !maybeHuman(l)) return;
  // A result no recorded call waits for changes nothing (most of a long session: Read, Grep and the
  // like), so it is not parsed (2026-11-12: the first read of a 449 MB session). One with a reviewer
  // report's RECOMMEND line still counts: its notes need an outcome.
  // 2026-12-09 (sanad-last-5 item 1): a result a job launch or a job read waits for counts (see noteJobCall).
  if (l.includes('"type":"tool_result"') && !answersAny(l, [st.pending, st.helperCalls, st.reviewerCalls, st.stopCalls, st.expertCalls, st.askCalls, st.jobCalls, st.jobReads]) && !l.includes('RECOMMEND: ')) return;
  let entry = null;
  try { entry = JSON.parse(l); } catch (e) { return; }
  if (!entry || /^api-request/.test(String(entry.type || ''))) return;
  placeHelperEdits(st, entry.timestamp);
  if (typeof entry.cwd === 'string' && entry.cwd) st.cwd = entry.cwd;
  const res = st.res;
  // The user's own words: a later `NOTE n: user — "…"` line must quote them (2026-11-12).
  const words = humanWords(entry);
  if (words !== null) humanTurn(st, words, entry.timestamp);
  // A reviewer's final report handed back by the host, queued or delivered (see handBack). It is also
  // the run's finish: an agent that hands back has reported (2026-11-12, follow-up E).
  const a = entry.attachment && typeof entry.attachment === 'object' ? entry.attachment : null;
  const c = entry.message && entry.message.content;
  const handedText = a && typeof a.prompt === 'string' ? a.prompt
    : entry.type === 'user' ? (typeof c === 'string' ? c : Array.isArray(c) && c.length && c.every((b) => b && b.type === 'text') ? c.map((b) => String(b.text || '')).join('\n') : '') : '';
  const handed = handedText.includes(HAND_BACK) ? handBack(handedText) : null;
  if (handed) {
    const agent = st.reviewerAgents.get(handed.id);
    const expert = st.expertAgents.get(handed.id);
    if (agent) {
      // 2026-11-18 (finding 7): a second copy of a report this agent already gave credits no follow-up run.
      if (reportSeen(agent, handed.report, 'hand')) return;
      const seq = ++st.seq;
      addReport(st, handed.report, handed.id + '@' + agent.launch, seq, entry.timestamp, agent.seat);
      creditReviewer(st, agent, seq, entry.timestamp);
    } else if (expert) {
      // An expert seat's hand-back: its questions for the user only, and no reviewer credit (2026-11-16).
      addReport(st, handed.report, handed.id + '@' + expert.launch, ++st.seq, entry.timestamp, expert.seat || 'expert', true, expertReadKey(handed.id, expert));
    }
    return;
  }
  const notes = taskNotifications(entry);
  if (notes.length > 0) {
    for (const note of notes) {
      // This host reports a finished background command as a task-notification
      // attachment instead of a TaskOutput result. The command's saved output
      // file is its collected result; a completion without an exit code stays pending.
      st.seq++;
      // A job of this session ended: its result is still unread until a later call reads it (see noteJobCall).
      const job = st.jobs.get(note.id);
      if (job && job.endSeq === -1 && !/^(?:running|pending|in_progress)$/i.test(String(note.status || ''))) { job.endSeq = st.seq; job.endAt = String(entry.timestamp || ''); job.stopped = !/^(?:completed|failed)$/i.test(String(note.status || '')); }
      if (st.background.has(note.id) && (note.status !== 'completed' || note.exitCode !== undefined)) {
        let output = '';
        try { output = note.file ? fs.readFileSync(note.file, 'utf8') : ''; } catch (e) { output = ''; }
        settle(st, { ...st.background.get(note.id), editSeq: -1, taskId: note.id },
          { type: 'tool_result', content: output, is_error: false },
          { toolUseResult: { task: { id: note.id, status: note.status, exitCode: note.exitCode } }, timestamp: entry.timestamp });
      } else if (st.background.has(note.id)) st.finishedUncollected.add(note.id);
      if (st.helpersRunning.has(note.id) && /^(?:completed|failed|killed|cancelled|canceled|stopped)$/.test(note.status)) st.helpersRunning.delete(note.id);
      // An independent reviewer agent finished: credit the run it completed. A notice sent while it still
      // waits on its own background work is no finish (2026-11-12, follow-up E: such a run counted as a
      // completed review before its report existed); its hand-back or a later notice finishes it.
      const agent = st.reviewerAgents.get(note.id);
      // Review (2026-11-29, Codex): after a SendMessage, a notice that only points at a report "delivered to you as a
      // message" can be the first run's late notice: it is not the re-run's finish (the re-run's own hand-back is). A notice
      // with no result, as older hosts write it, still finishes the re-run, as before.
      const rerunReport = !agent || !agent.rerun || !RERUN_POINTER.test(String(note.result || ''));
      const finished = !!agent && note.status === 'completed' && !interimNotice(note) && rerunReport && !(note.result && reportSeen(agent, note.result, 'notice'));
      // Its finish notice can carry its report too (see addReport: each note counts once per run). A notice that only
      // points at the hand-back ("…delivered to you as a message…") and holds no NOTES block is no report (2026-11-30:
      // read as one, it gave the restate Blocker for a report the hand-back gives whole).
      const pointerOnly = RERUN_POINTER.test(String(note.result || '')) && !noteBlock(note.result).found;
      if (finished && note.result && !pointerOnly) addReport(st, note.result, note.id + '@' + agent.launch, st.seq, entry.timestamp, agent.seat);
      if (finished) creditReviewer(st, agent, st.seq, entry.timestamp);
      // An expert seat's finish notice can carry its report too: its questions only, never a reviewer run.
      const expert = st.expertAgents.get(note.id);
      if (expert && note.status === 'completed' && !interimNotice(note) && note.result) addReport(st, note.result, note.id + '@' + expert.launch, st.seq, entry.timestamp, expert.seat || 'expert', true, expertReadKey(note.id, expert));
    }
    // A bundled notice shares the entry with the user's own words; nothing else there is scanned.
    return;
  }
  const msg = entry.message;
  const content = msg && Array.isArray(msg.content) ? msg.content : (Array.isArray(entry.content) ? entry.content : null);
  if (!content) return;

  for (const blk of content) {
    const seq = ++st.seq;
    if (!blk || typeof blk !== 'object') continue;

    if (blk.type === 'text' && typeof blk.text === 'string' && msg && msg.role === 'assistant') {
      const plain = blk.text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, '');
      const g = [...plain.matchAll(GATE_RE)].pop();
      if (g) { res.lastGate = seq + (g.index + 1) / (plain.length + 1); res.lastGateVerdict = g[1]; res.lastGateAt = String(entry.timestamp || ''); }
      const rv = [...plain.matchAll(REVIEW_RE)].pop();
      if (rv) {
        res.lastReview = seq + (rv.index + 1) / (plain.length + 1); res.lastReviewVerdict = rv[1];
        res.lastReviewText = plain.slice(rv.index).split('\n')[0];
      }
      for (const m of plain.matchAll(RETIRE_RE)) {
        try {
          const r = JSON.parse(m[1]);
          if ([r.failed, r.replacement, r.reason].every((v) => typeof v === 'string' && v.trim())) {
            st.retirements.push({ seq: seq + (m.index + 1) / (plain.length + 1), failed: namedCommand(r.failed), replacement: namedCommand(r.replacement) });
          }
        } catch (e) { /* a malformed retirement retires nothing */ }
      }
      for (const m of plain.matchAll(PROBE_RE)) {
        try {
          const p = JSON.parse(m[1]);
          if ([p.command, p.reason].every((v) => typeof v === 'string' && v.trim())) {
            st.probes.push({ seq: seq + (m.index + 1) / (plain.length + 1), command: namedCommand(p.command) });
          }
        } catch (e) { /* a malformed probe declaration covers nothing */ }
      }
      // A workflow line of this session (2026-12-11, owner, PR 1 item 1): the stop gate is no longer quiet.
      if (workflowLines(blk.text)) res.lastWorkflowLine = seq;
      // Reviewer notes (2026-11-12): what this turn claims, and each note's outcome line.
      if (claimsReview(blk.text)) res.turnClaim = true;
      if (applyOutcomes(res.reviewNotes, st.noteSeqs, st.userWords, plain, { seq, edits: st.editSeqs, scripts: st.scriptWrites, changes: st.changeSeqs, passes: st.passes.map((p) => p.seq), refutable: st.refutable, same: st.sameAs, decisions: st.decisions, closedBy: st.closedBy, carry: () => carrySwitch(st.cwd) })) pruneUserWords(st);
      continue;
    }

    // A reviewer report in a tool result: the other engine's report read from a file (2026-11-12). Only in
    // a session that launched an independent reviewer: an old report file or a test fixture read during
    // other work is no review (follow-up D).
    // An expert seat's own result is never read as such a report (2026-11-16: it gives its questions only).
    if (blk.type === 'tool_result' && res.reviewerLaunched && !(blk.tool_use_id && (st.reviewerCalls.has(blk.tool_use_id) || st.expertCalls.has(blk.tool_use_id))) && l.includes('RECOMMEND: ')) {
      const report = recommendReport(resultText(blk, null));
      if (report) addReport(st, report, '', seq, entry.timestamp, FILE_SEAT, false, '', st.reportPaths.get(blk.tool_use_id) || '');
    }

    if (blk.type === 'tool_use' && blk.input && typeof blk.input === 'object') {
      const rec = emptyRecord(blk.input.run_in_background === true);
      rec.at = String(entry.timestamp || '');
      // The first command or agent launched after the last passing run's result (see settleCheck): before it, nothing
      // of this session could change a file unseen (the stop gate's git judge).
      if (!st.res.callAfterVerifyAt && (SHELL_TOOLS.has(blk.name) || blk.name === 'Agent' || blk.name === 'Task')) st.res.callAfterVerifyAt = rec.at;
      // The path a report file may be read from (review 2026-11-30: a report file's resend request is keyed by its path).
      const readPath = reportPathOf(blk);
      if (readPath) { st.reportPaths.set(blk.id, readPath); if (st.reportPaths.size > REPORT_PATHS_KEPT) st.reportPaths.delete(st.reportPaths.keys().next().value); }
      if (EDIT_TOOLS.has(blk.name) || SHELL_TOOLS.has(blk.name)) {
        fillToolRecord(rec, blk, entry, seq);
      } else if ((blk.name === 'TaskStop' || blk.name === 'KillShell') && st.background.has(String(blk.input.task_id || blk.input.shell_id || ''))) {
        st.stopCalls.set(blk.id, String(blk.input.task_id || blk.input.shell_id));   // judged when its result arrives
      } else if (blk.name === 'Agent' && REVIEWER_PROMPT.test(String(blk.input.prompt || ''))) {
        st.reviewerCalls.set(blk.id, seq);                  // agent id arrives with the result
        st.reviewerAt.set(blk.id, String(entry.timestamp || ''));
        st.seatCalls.set(blk.id, reviewerSeat(String(blk.input.prompt || ''), String(blk.input.description || '')));
        res.reviewerLaunched = true;
      } else if (blk.name === 'Agent' && (EXPERT_AGENTS.has(agentName(blk.input.subagent_type)) || NOTE_CHECK_PROMPT.test(String(blk.input.prompt || '')))) {
        st.expertCalls.set(blk.id, seq);                    // an expert seat (2026-11-16): never a reviewer run
        st.seatCalls.set(blk.id, NOTE_CHECK_PROMPT.test(String(blk.input.prompt || '')) ? NOTE_CHECK_SEAT : expertSeat(String(blk.input.prompt || '')));
      } else if (blk.name === 'SendMessage' && st.reviewerAgents.has(String(blk.input.to || ''))) {
        st.reviewerAgents.get(String(blk.input.to)).launch = seq;   // a follow-up review run
        st.reviewerAgents.get(String(blk.input.to)).done = false;
        st.reviewerAgents.get(String(blk.input.to)).at = String(entry.timestamp || '');
        // 2026-11-29 (owner, task 3 fix b; review notes 8 and 22): a follow-up is a run of its own, with this message's id,
        // so its finished report is one more run and never a copy of the first run (both share the agent's id).
        st.reviewerAgents.get(String(blk.input.to)).call = blk.id;
        st.reviewerAgents.get(String(blk.input.to)).rerun = true;
      } else if (blk.name === 'SendMessage' && st.expertAgents.has(String(blk.input.to || ''))) {
        // A follow-up expert run: a new report. The note checker keeps its first launch (the launch order and the edit rule
        // use it); the message number only keys its next reading (2026-11-18, audit 3 repair).
        const expert = st.expertAgents.get(String(blk.input.to));
        if (expert.seat === NOTE_CHECK_SEAT) expert.msg = seq; else expert.launch = seq;
      } else if (blk.name === 'AskUserQuestion') {
        const questions = Array.isArray(blk.input.questions) ? blk.input.questions : [];
        st.askCalls.set(blk.id, questions.map((q) => String((q && q.question) || '')).filter(Boolean));
      } else if (blk.name === 'TaskOutput' && st.background.has(blk.input.task_id)) {
        Object.assign(rec, st.background.get(blk.input.task_id), { editSeq: -1, taskId: blk.input.task_id, poll: true });
      }
      if (blk.name === 'Agent') st.helperCalls.set(blk.id, seq);
      noteJobCall(st, blk, seq, entry);
      if (rec.editSeq !== -1 || rec.contentChangeSeq !== -1 || rec.verifySeq !== -1 || rec.providerSeq !== -1 || rec.rangeDiffSeq !== -1) st.pending.set(blk.id, rec);
      continue;
    }

    if (blk.type === 'tool_result') settleJobCall(st, blk, entry);

    if (blk.type === 'tool_result' && blk.tool_use_id && st.helperCalls.has(blk.tool_use_id)) {
      const launch = st.helperCalls.get(blk.tool_use_id);
      st.helperCalls.delete(blk.tool_use_id);
      const t = entry.toolUseResult || {};
      const id = String(t.agentId || (/agentId:\s*([A-Za-z0-9_-]+)/.exec(resultText(blk, entry)) || [])[1] || '');
      if (id && blk.is_error !== true && t.status !== 'completed') st.helpersRunning.set(id, launch);
    }

    // An expert seat launched (2026-11-16): its agent id, for its hand-back and finish notice. One that answers
    // at once returns its report here. Only its questions count; it is never a reviewer run.
    if (blk.type === 'tool_result' && blk.tool_use_id && st.expertCalls.has(blk.tool_use_id)) {
      const launch = st.expertCalls.get(blk.tool_use_id);
      st.expertCalls.delete(blk.tool_use_id);
      const seat = st.seatCalls.get(blk.tool_use_id) || 'expert';
      st.seatCalls.delete(blk.tool_use_id);
      const t = entry.toolUseResult || {};
      const id = String(t.agentId || (/agentId:\s*([A-Za-z0-9_-]+)/.exec(resultText(blk, entry)) || [])[1] || '');
      if (id && blk.is_error !== true) st.expertAgents.set(id, { launch, seat });
      if (id && t.status === 'completed' && blk.is_error !== true) addReport(st, resultText(blk, null), id + '@' + launch, seq, entry.timestamp, seat, true);
      continue;
    }

    // The user's answers in the AskUserQuestion dialog are the user's own words (2026-11-16). The turn goes
    // on, so this is no new user turn: a pass claimed earlier in the turn still counts.
    if (blk.type === 'tool_result' && blk.tool_use_id && st.askCalls.has(blk.tool_use_id)) {
      const questions = st.askCalls.get(blk.tool_use_id);
      st.askCalls.delete(blk.tool_use_id);
      if (blk.is_error !== true && !userRejected(blk, entry)) for (const answer of askAnswers(blk, entry, questions)) { keepUserWords(st, seq, answer); keepDecision(st, blk.tool_use_id, seq, answer); }
      continue;
    }

    if (blk.type === 'tool_result' && blk.tool_use_id && st.reviewerCalls.has(blk.tool_use_id)) {
      const launch = st.reviewerCalls.get(blk.tool_use_id);
      st.reviewerCalls.delete(blk.tool_use_id);
      const seat = st.seatCalls.get(blk.tool_use_id) || 'reviewer';
      st.seatCalls.delete(blk.tool_use_id);
      const t = entry.toolUseResult || {};
      const id = String(t.agentId || (/agentId:\s*([A-Za-z0-9_-]+)/.exec(resultText(blk, entry)) || [])[1] || '');
      const at = st.reviewerAt.get(blk.tool_use_id) || '';
      st.reviewerAt.delete(blk.tool_use_id);
      if (id && blk.is_error !== true) {
        // 2026-11-29 (owner, task 3 fix b): the launch's own id. A tool result has no `id`, only `tool_use_id`: with `blk.id`
        // every run that finished by a hand-back or a task notice lost its id and its seat, so "ready" saw no
        // first-round run (test 5: "review" NOT DONE after four finished rounds).
        const agent = { launch, at, seat, call: blk.tool_use_id, done: t.status === 'completed' };
        if (agent.done) { reportSeen(agent, resultText(blk, null), 'hand'); reportSeen(agent, resultText(blk, null), 'notice'); }
        st.reviewerAgents.set(id, agent);
      }
      if (id && t.status === 'completed') reviewDone(st, at, String(entry.timestamp || ''), blk.tool_use_id, seat);
      // A synchronous reviewer returns its finished report in this result: its notes count (2026-11-12).
      if (id && t.status === 'completed' && blk.is_error !== true) addReport(st, resultText(blk, null), id + '@' + launch, seq, entry.timestamp, seat);
      if (id && t.status === 'completed' && launch > res.lastReviewerRun) { res.lastReviewerRun = launch; res.lastReviewerResult = seq; }
      continue;
    }

    if (blk.type === 'tool_result' && blk.tool_use_id && st.stopCalls.has(blk.tool_use_id)) {
      const id = st.stopCalls.get(blk.tool_use_id);
      st.stopCalls.delete(blk.tool_use_id);
      const said = String((entry.toolUseResult || {}).message || '') + '\n' + resultText(blk, entry);
      if (blk.is_error !== true && !userRejected(blk, entry) && st.background.has(id) &&
          /\bsuccessfully\s+(?:stopped|killed|terminated|cancell?ed)\b/i.test(said)) cancel(st, id);
      continue;
    }

    if (blk.type === 'tool_result' && blk.tool_use_id && st.pending.has(blk.tool_use_id)) {
      const rec = st.pending.get(blk.tool_use_id);
      st.pending.delete(blk.tool_use_id);
      settle(st, rec, blk, entry);
    }
  }
}

// A background check stopped with TaskStop never reports back: it is cancelled, neither a
// pass nor still running (2026-11-09: two stopped checks stayed "pending" for good and refused
// a PR). Only a later pass of the same command clears it here; the push guard also accepts a
// later passing evidence receipt of the outgoing tree (lastCancelledVerify).
function cancel(st, id) {
  const rec = st.background.get(id);
  st.background.delete(id); st.finishedUncollected.delete(id);
  const state = st.verificationStates.get(rec.verifyKey);
  // Round 4 (Codex 2): a run stopped after a poll showed it failing is a failed check, as main counted that poll.
  if (rec.verifySeq !== -1 && state && state.outcome === 'pending' && state.seq === rec.verifySeq) st.verificationStates.set(rec.verifyKey, { ...state, outcome: state.sawFailure ? 'failed' : 'cancelled' });
  const provider = st.providerStates.get(rec.verifyKey);
  if (rec.providerSeq !== -1 && provider && provider.outcome === 'pending' && provider.seq === rec.providerSeq) st.providerStates.set(rec.verifyKey, { ...provider, outcome: 'cancelled' });
}

// This session's background jobs (2026-12-09, owner, sanad-last-5 item 1). A builder ended its turn with "Waiting for the
// walks before reinstalling" and "The background check is running; I'll report its result", and stayed stopped until the
// owner typed. The stop gate refuses such a stop inside a Sanad task (stop-gate.js, SG-WAIT); this keeps what it needs:
// a shell command launched in the background, once its launch result names its task id (and its output file).
// A job is open while it runs, and after its finish notice until a later foreground call reads it: a call that names its
// id, its output file or a file its command wrote to, or one that shows its tool's own report (jobReports). A foreground call that shows the end itself closes a running job
// too: the host's `[exited with code N]` line or wait-job.mjs's `JOB ENDED` line from its output file, or a stop.
// A job is never closed by a guess: no notice keeps it open.
// 2026-12-10 (owner, plugin PR, Part 2): the install's background check and its answer lines went with the installer.
// Review 2026-12-09 (Codex, note 11): the cap is far above the jobs a task runs at once, and a closed job leaves the map,
// so the cap never drops a job still open in practice.
const JOBS_KEPT = 200;
// A command that serves or follows and never ends by itself (execution.md: a development service runs in the background
// with its PID kept): a dev server, a watcher, a port link, a log follower. It is no job to wait for.
const SERVICE_RE = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve|preview|watch)\b|\bvite(?:\.js)?["']?(?!\s+build)(?:\s|$)|\bdotnet\s+(?:watch|run)\b|\b(?:ng|next|nuxt|astro)\s+(?:serve|dev|start)\b|\bhttp-server\b|\bhttp\.server\b|\btail\s+-[a-zA-Z]*[fF]|\bdocker\s+compose\s+(?:logs\s+-f|up(?![^;&|]*\s-d\b))|\bssh\b[^;&|]*\s-[a-zA-Z]*[NL]\b|\bremote-web\.sh["']?\s+start\b/;
const JOB_END_RE = /\[exited with code -?\d+\]|^JOB ENDED\b|\bsuccessfully\s+(?:stopped|killed|terminated|cancell?ed)\b/im;
const jobKey = (s) => String(s || '').replace(/\\\\?/g, '/').toLowerCase();
// Reading a file a job writes its output to reads the job's result. A variable the command sets itself (`H=C:/notes; … > $H/install.log`) is filled in.
function withOwnVariables(command) {
  const c = String(command || ''), vars = new Map();
  for (const m of c.matchAll(/(?:^|[\s;&])([A-Za-z_]\w*)=("[^"]*"|'[^']*'|[^\s;&|]+)/g)) vars.set(m[1], m[2].replace(/^["']|["']$/g, ''));
  return vars.size ? c.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (all, name) => (vars.has(name) ? vars.get(name) : all)) : c;
}
// The files a command writes its output to: `> file`, `>> file`, `| tee file`, and `-o file` / `--output file`.
function jobTargets(command) {
  const out = [], c = withOwnVariables(command);
  for (const m of c.matchAll(/(?:\d?>>?|\btee(?:\s+-a)?|\s-o|\s--output(?:-file)?=?)\s*("[^"]+"|'[^']+'|[^\s;&|<>()]+)/g)) {
    const t = m[1].replace(/^["']|["']$/g, '');
    if (t && !/^&|^\/dev\/null$|^nul$/i.test(t) && /[./\\]/.test(t)) out.push(t);
  }
  return out;
}
// 2026-12-22 (owner, 1.6.5): "The stop gate says 'a background job ended and its result is unread' when the result was read
// from the file the tool itself writes ... Reading the report file of a known Sanad tool counts as reading that job. An
// ended job whose output is really unread still holds the stop." The report files of a job, [] for anything but the plain
// certain case: the command's last step is this plugin's own script (isOwnScript), only a `cd` or a name comes before it,
// nothing comes after it, every option is written out (no variable, no substitution), and the path is absolute.
//   promises.mjs run --notes <dir>   <dir>/promise-breaker.md and its receipt <dir>/promise-breaker-receipt.json
//   red-proof.mjs --log <file>       <file>: every line the proof said, its verdict too
// No report of its own at a place the command names, so none here: pre-review.mjs (a failed check's log has a new name each
// time), evidence.mjs (its run folder is named in its output), note-check.mjs --red and red-proof.mjs --round (their
// verdict is only in their output, not in the logs beside it).
function jobReports(command, tool) {
  const segs = splitSegments(String(command || ''));
  const last = segs.length - 1;
  if (last < 0 || segs.slice(0, last).some((s) => !leadingSegment(s))) return [];
  const words = stripRedirects(tokenize(segs[last]));
  if (!/^node(?:\.exe)?$/i.test((words[0] || '').split(/[\\/]/).pop())) return [];
  const own = (name) => isOwnScript(words[1], path.join('skills', 'gate', 'scripts', name), tool === 'Bash');
  const certain = (list) => list.every((w) => !/[$`]/.test(w));
  if (own('promises.mjs')) {
    const opts = words.slice(3), given = new Map();
    if (words[2] !== 'run' || opts.length % 2 || !certain(opts)) return [];
    for (let i = 0; i < opts.length; i += 2) {
      if (!/^--(?:notes|repo|base|engine)$/.test(opts[i]) || given.has(opts[i]) || !opts[i + 1] || opts[i + 1].startsWith('-')) return [];
      given.set(opts[i], opts[i + 1]);
    }
    const dir = literalPath(given.get('--notes'), tool);
    return dir && given.has('--repo') && given.has('--base') ? ['promise-breaker.md', 'promise-breaker-receipt.json'].map((f) => dir.replace(/[\\/]+$/, '') + '/' + f) : [];
  }
  if (own('red-proof.mjs')) {
    const dash = words.indexOf('--'), opts = words.slice(2, dash);
    if (dash === -1 || !certain(opts) || opts.filter((w) => w === '--log').length !== 1 ||
        opts.some((w) => /^(?:-h|--(?:help|round|check-plan|plan|warm|restore|drop-copies))$/.test(w))) return [];
    const log = literalPath(opts[opts.indexOf('--log') + 1], tool);
    return log ? [log] : [];
  }
  return [];
}
// An absolute path of this PC the shell passes on as it is written, else ''. A network path is never one.
function literalPath(word, tool) {
  const win = !!proc && proc.platform === 'win32';
  let s = String(word || '');
  if (!s || /[$`*?{}[\]~"'<>|]/.test(s) || (tool === 'Bash' && s.includes('\\'))) return '';
  if (win && tool === 'Bash') s = s.replace(/^\/([A-Za-z])(?=\/)/, '$1:');
  return (win ? /^[A-Za-z]:[\\/]/ : /^\/(?!\/)/).test(s) ? s : '';
}
// 2026-12-23 (last read of 1.6.5): `cat first.txt && head -n 0 <report>` showed nothing of the report, and its job counted as
// read. mayShowNothing: a count of a show step that is no plain number above zero (`-n 0`, `-0`, `-Tail:0`, `$N`).
// showsReport: the result holds a line of the report; its short lines (`{`, `---`) stand in any file.
function mayShowNothing(words) {
  return words.slice(1).some((w) => /^(?:[-+]|\d[\da-z]*$|\$\w+$|\$\{\w+\}$|\$?\()/i.test(w) &&
    !/^(?:[-+]?[1-9]\d*|-[nc]\+?[1-9]\d*|-[a-z]+|--[a-z-]*|--(?:lines|bytes)=\+?[1-9]\d*)$/i.test(w));
}
function showsReport(file, text) {
  let lines;
  try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean); } catch (e) { return false; }
  const long = lines.filter((l) => l.length >= 12);
  return (long.length ? long : lines).some((l) => text.includes(l));
}
// The files a foreground call shows: the Read tool's file, or each file a shell command shows (SHOW_FILE) on its output,
// a relative name in the folder the command moved to. A file it only names, or sends to another file, is not shown.
// 2026-12-22 (Codex second read of 1.6.5): only a step that surely ran (sureSteps), with nothing piped after it. A name the
// command sets has the value it had at that step (`N=/old; cat "$N/…"; N=/new` reads /old), and none in single quotes.
// Each { file, byExit }: byExit, shown only if the command ends with exit code 0 (2026-12-22: `cat <report> && cat <report 2>`
// left the second one unread).
function filesShown(blk, entry) {
  if (blk.name === 'Read') return typeof blk.input.file_path === 'string' ? [{ file: blk.input.file_path, byExit: false }] : [];
  if (!SHELL_TOOLS.has(blk.name)) return [];
  const gitBash = blk.name === 'Bash' && !!proc && proc.platform === 'win32';
  const shows = blk.name === 'Bash' ? /^\s*(?:cat|head|tail|more|less)\s/ : SHOW_FILE;
  const out = [];
  for (const { raw, seg, dir, op, sure, maybe, byExit } of sureSteps(String(blk.input.command || ''), blk.name, blk.input.cwd || blk.input.workdir || (entry && entry.cwd), (s) => shows.test(s))) {
    const words = tokenize(seg);
    if (!sure || (maybe && !byExit) || op === '|' || /'[^']*\$[^']*'/.test(raw) || words.some((w) => /^[&*1]?>/.test(w)) || mayShowNothing(words)) continue;
    for (const w of stripRedirects(words).slice(1)) { const file = w.startsWith('-') ? '' : joinFolder(w, dir, gitBash); if (file) out.push({ file, byExit: maybe }); }
  }
  return out;
}
// The job wrote this report: the file's last change lies between the job's launch and its end ('file'), and no other job that
// ran beside it writes the same file (addJob). A run its tool refused leaves an earlier run's report in place, and says why
// only in its output, which is then still unread; so does a run that was stopped ('' for both).
// 2026-12-22 (Codex third read of 1.6.5): 'text': the file changed after the job ended, or is gone, so its time says nothing
// about the read: a second promise check in one turn made the first one's report, read long before, count as unread. Then
// the words that were read decide (textIsOf), unless a later run of the same report had started before the read (replaced).
function reportProof(job, file) {
  const from = Date.parse(job.at || ''), to = Date.parse(job.endAt || '');
  if (job.stopped || job.shared || !Number.isFinite(from) || !Number.isFinite(to)) return '';
  let ms = Infinity;
  try { ms = fs.statSync(file).mtimeMs; } catch (e) { /* gone: as changed later */ }
  return ms < from ? '' : ms <= to ? 'file' : job.replaced ? '' : 'text';
}
// Whether a report's words, as the call showed them, are of this job's own run: every mark in them fits it, and there is one.
// A proof's log and a promise receipt say when they were written; a promise report names the tree it read, and the job's own
// output (its last line: no refusal) names the same one.
function textIsOf(job, text) {
  const from = Date.parse(job.at || ''), to = Date.parse(job.endAt || '');
  const times = [...text.matchAll(/RED-PROOF-LOG: tree [^\n]*? at (\S+)|"at": "([^"\n]+)"/g)].map((m) => Date.parse(m[1] || m[2]));
  const trees = [...text.matchAll(/PROMISES TREE: ([0-9a-f]{40,64})\b/g)].map((m) => m[1]);
  let own = '';
  if (trees.length) { try { own = (/^PROMISE BREAKER: (?:held|broken) on tree ([0-9a-f]{40,64}) \(exit 0\)/m.exec(fs.readFileSync(job.file, 'utf8')) || [])[1] || ''; } catch (e) { /* its output is gone */ } }
  return times.length + trees.length > 0 && times.every((t) => t >= from && t <= to) && trees.every((t) => t === own);
}
// The command ended with exit code 0. The host may give another code as no error, with its meaning beside it.
function endedZero(blk, t) {
  const exit = t.exitCode ?? t.exit_code;
  return blk.is_error !== true && t.interrupted !== true && !t.returnCodeInterpretation && !(t.backgroundTaskId || t.background_task_id) && (exit === undefined || exit === null || Number(exit) === 0);
}
// Two names of one report, also before the file is there (its folder is then compared).
function sameReport(a, b) {
  return sameRealPath(a, b) || (path.basename(a) === path.basename(b) && sameRealPath(path.dirname(a), path.dirname(b)));
}
function addJob(st, job) {
  st.jobs.delete(job.id);
  // 2026-12-22 (Codex second read of 1.6.5): two promise checks on one notes folder at once; reading the second one's report
  // cleared both. The file cannot say whose it is, so each such job is read by its own output only.
  for (const other of st.jobs.values()) {
    const beside = other.endSeq === -1 || !(Date.parse(job.at || '') > Date.parse(other.endAt || ''));
    if (!job.reports.some((a) => (other.reports || []).some((b) => sameReport(a, b)))) continue;
    if (beside) { other.shared = true; job.shared = true; } else other.replaced = true;
  }
  st.jobs.set(job.id, job);
  while (st.jobs.size > JOBS_KEPT) st.jobs.delete(st.jobs.keys().next().value);
}
// 2026-12-22 (Codex second read of 1.6.5): a command without its steps that read nothing for certain: one that runs only when
// a step before it failed (`true || cat <job output>`), one that only prints words or sets a name (withOwnVariables fills the
// name in where it is used), one that may show no line (`head -n 0`, 2026-12-23), and a comment. The rest is kept as typed.
function withoutSkipped(command) {
  const ops = segmentOps(command);
  if (!ops) return command;
  const or = afterOr(command, ops), idle = (s) => s.startsWith('#') || (SHOW_FILE.test(s) && mayShowNothing(tokenize(s))) || ((SAYS.test(s) || PLAIN_SET.test(s)) && !/`|[$<]\(/.test(s));
  return ops.reduce((c, { text }, i) => (or[i] || idle(text) ? c.replace(text, () => ' ') : c), command);
}
// A tool call: a background launch is kept until its result names the task; a foreground call that names an open job is
// kept until its result says whether it read it.
function noteJobCall(st, blk, seq, entry) {
  const command = SHELL_TOOLS.has(blk.name) ? String(blk.input.command || '') : '';
  if (SHELL_TOOLS.has(blk.name) && blk.input.run_in_background === true) {
    if (SERVICE_RE.test(command)) return;   // a server, a link or a log follower is meant to keep running: no job
    st.jobCalls.set(blk.id, { command: String(blk.input.command || ''), reports: jobReports(command, blk.name), desc: String(blk.input.description || ''), seq, at: String(entry.timestamp || '') });
    return;
  }
  if (!st.jobs.size || blk.input.run_in_background === true) return;
  let text = '';
  // A shell call that names a file through a variable it sets itself (`H=C:/notes; cat $H/review.md`) names that file.
  if (SHELL_TOOLS.has(blk.name)) text = [command, withOwnVariables(command)].map((c) => jobKey(withoutSkipped(c))).join('\n');
  else try { text = jobKey(JSON.stringify(blk.input)); } catch (e) { return; }
  // A tool's own report (jobReports) is read only by a call that shows that very file, after the job ended and wrote it.
  // Each read { id, byExit, proof }: what its result must still show (settleJobCall).
  let shown = null;
  const reads = [], mine = command ? jobReports(command, blk.name) : [];
  for (const j of st.jobs.values()) {
    // A run of the same tool in the foreground writes the report again: what is read from now on is that run's.
    if (mine.some((a) => (j.reports || []).some((b) => sameReport(a, b)))) j.replaced = true;
    if ([j.id, j.file, ...(j.targets || [])].some((k) => k && text.includes(jobKey(k)))) reads.push({ id: j.id, byExit: false, proof: 'name' });
    else if (j.endSeq !== -1) {
      for (const f of j.reports || []) for (const x of (shown = shown || filesShown(blk, entry))) {
        const proof = sameRealPath(x.file, f) ? reportProof(j, f) : '';
        if (proof) reads.push({ id: j.id, byExit: x.byExit, proof, file: f });
      }
    }
  }
  if (reads.length) st.jobReads.set(blk.id, reads);
}
function settleJobCall(st, blk, entry) {
  const id = blk.tool_use_id;
  const text = resultText(blk, entry);
  const rejected = userRejected(blk, entry);
  if (id && st.jobCalls.has(id)) {
    const launch = st.jobCalls.get(id);
    st.jobCalls.delete(id);
    const t = entry.toolUseResult || {};
    const task = String(t.backgroundTaskId || t.background_task_id || (/running in (?:the )?background with ID:\s*([A-Za-z0-9_-]+)/i.exec(text) || [])[1] || '');
    if (task && !rejected) {
      const file = String((/Output is being written to:\s*(.+?\.output)\b/i.exec(text) || [])[1] || '').trim();
      addJob(st, { id: task, command: launch.command, desc: launch.desc, file, targets: jobTargets(launch.command), reports: launch.reports || [], seq: launch.seq, at: launch.at, endSeq: -1 });
    }
  } else if (id && st.jobReads.has(id)) {
    const reads = st.jobReads.get(id);
    st.jobReads.delete(id);
    // Review notes 7 and 8: a TaskOutput result that says the task ended ends it too; a read that failed (the waiter could
    // not open the file, an error result) reads nothing, so the job stays open.
    const t = entry.toolUseResult || {};
    const ended = JOB_END_RE.test(text) || /^(?:completed|failed|killed|cancelled|canceled|stopped)$/i.test(String((t.task && t.task.status) || t.status || ''));
    const failed = blk.is_error === true || /^JOB UNKNOWN\b/m.test(text);
    if (!rejected && !failed) for (const r of reads) {
      const job = st.jobs.get(r.id);
      if (job && (job.endSeq !== -1 || ended) && (!r.byExit || endedZero(blk, t)) && (r.proof !== 'text' || textIsOf(job, text)) && (r.proof !== 'file' || showsReport(r.file, text))) st.jobs.delete(r.id);
    }
  }
}

function creditEdit(st, rec) {
  const res = st.res;
  if (typeof rec.noteEditSeq === 'number' && rec.noteEditSeq !== -1) st.editSeqs.push(rec.noteEditSeq); // audit 3 (2026-11-17): the author's own edit, not a git move or a formatter run
  const written = Array.isArray(rec.edits) && rec.edits.length ? rec.edits : [{ seq: rec.editSeq, path: rec.editPath, dir: '' }];
  if (rec.editSeq > res.lastEdit) {
    res.lastEdit = rec.editSeq; res.lastEditPath = rec.editPath; res.lastGitRepo = GIT_CHANGE.test(rec.editPath) ? rec.gitRepo || '' : '';
    res.lastEditDir = String((written.find((e) => e.path === rec.editPath) || {}).dir || '');
  }
  for (const e of written) keepEditPath(res, e);
  // 2026-12-11 (owner, PR 1 item 1): a write of a real code file (a helper's too: creditHelperWrites comes here). A git
  // move ('<git>', '<git-remote>') or a generated write ('<generated>') names no file and is none.
  for (const e of written) {
    const p = String((e && e.path) || ''), seq = Number(e && e.seq);
    if (p && !/^<[a-z-]+>$/.test(p) && Number.isFinite(seq) && seq > res.ownCodeWrite) res.ownCodeWrite = seq;
  }
  // The last edit that was not a git merge/switch/pull: the same-tree memo falls back to it.
  if ((rec.nonGitEditSeq ?? -1) > res.lastNonGitEdit) res.lastNonGitEdit = rec.nonGitEditSeq;
  // The last change that was not a move to a fetched remote ref, and those moves themselves.
  if ((rec.nonRemoteEditSeq ?? -1) > res.lastNonRemoteEdit) res.lastNonRemoteEdit = rec.nonRemoteEditSeq;
  for (const c of rec.remotes || []) st.remoteCheckouts.push(c);
  // The last change that was not a git sync, and the syncs (2026-11-14). A record without the field counts whole.
  // Syncs before a later change are never judged again: dropped, so the cached state stays small.
  // Its path is kept (2026-11-17), so the stop gate can name the edit that is owed once the syncs after it are credited.
  const nonSync = rec.nonSyncEditSeq ?? rec.editSeq;
  if (nonSync > res.lastNonSyncEdit) { res.lastNonSyncEdit = nonSync; res.lastNonSyncEditPath = rec.nonSyncEditPath || rec.editPath || ''; st.syncMoves = st.syncMoves.filter((c) => c.seq > nonSync); }
  for (const c of rec.syncs || []) st.syncMoves.push(c);
}

// The stop gate's git judge (2026-12-08, install scope part 3): the paths this session wrote, with the folder of the
// command, so it can tell a file outside every repository (a handoff script, notes) from a real edit, and knows the
// repositories the task wrote in. Each path once, at its newest write. At most EDIT_PATHS_KEPT, the newest: the place
// of the newest one dropped is kept in editPathsCut, and the judge decides nothing when it is after the last passing run.
const EDIT_PATHS_KEPT = 60;
function keepEditPath(res, e) {
  const p = String((e && e.path) || ''), dir = String((e && e.dir) || ''), seq = Number(e && e.seq), gitBash = !!e && e.gitBash === true;
  const same = (x) => x.path === p && x.dir === dir && (x.gitBash === true) === gitBash;
  if (!p || !Number.isFinite(seq) || res.editPaths.some((x) => same(x) && x.seq >= seq)) return;
  res.editPaths = res.editPaths.filter((x) => !same(x));
  res.editPaths.push({ seq, path: p, dir, ...(gitBash ? { gitBash } : {}) });
  while (res.editPaths.length > EDIT_PATHS_KEPT) res.editPathsCut = Math.max(res.editPathsCut, res.editPaths.shift().seq);
}

// A content change at seq (2026-11-18, audit 3 repair): it ends every refutation of a check launched before it. A note
// already closed as refuted by such a check opens again, whether the author wrote the line before or after the change;
// an open note keeps its refutable entry, and the line is refused when written (applyOutcome).
// 2026-11-18 (scoped staleness): the change keeps its path ('' = unknown: a git move, git apply, patch). It cancels the
// refutation of note n only when its path is unknown or is a file the note's text or the refutation's evidence names
// (changeCancels); a change of any other file cancels nothing, so the check can run while plainly right notes are fixed.
function noteContentChange(rec, seq, path) {
  rec.contentChangeSeq = seq;
  if (!Array.isArray(rec.contentChanges)) rec.contentChanges = [];
  rec.contentChanges.push({ seq, path: String(path || '') });
}
// 2026-11-18 (repair 1, 2): no drive prefix ("C:") and no leading "/", "./" or "../", so "C:\repos\x\src\Policy.cs", "/src/Policy.cs"
// and "..\src\Policy.cs" are compared as folder names.
const pathKey = (p) => stripQuotes(String(p || '')).replace(/\\/g, '/').replace(/[),;]+$/, '').replace(/:\d+(?::\d+)?$/, '').toLowerCase().replace(/^[a-z]:(?=\/)/, '').replace(/^(?:\.{0,2}\/)+/, '');
// The file names a text cites: a word with an extension, as "Upload.cs:9", "src/App.cs", "README.md:1", "ar.json", "C:\a\b.cs:4",
// "app/[id]/page.tsx", "src/My Upload.cs". The name class holds [ ] ( ) + and a space; a match with spaces is also read word by word.
const CITED_FILE = /(?:[A-Za-z]:)?[\w@.\-\/\\\[\]()+ ]+\.[A-Za-z]\w{0,9}(?![\w])/g;
function citedFiles(...texts) {
  const out = new Set();
  const add = (x) => { const k = pathKey(x).replace(/\.+$/, ''); if (k && /\.[a-z]\w{0,9}$/.test(k)) out.add(k); };
  for (const t of texts) for (const m of String(t || '').matchAll(CITED_FILE)) { add(m[0]); for (const w of m[0].split(/\s+/)) add(w); }
  return [...out];
}
const baseName = (k) => k.slice(k.lastIndexOf('/') + 1);
// The changed path against a cited name: slashes made uniform, no case, one is the end of the other at a folder
// border; failing that, the bare file name is the same (a diff prefix "b/", a folder the checker wrote another way).
function pathMatches(changed, named) {
  const c = pathKey(changed), n = pathKey(named);
  if (!c || !n) return false;
  return c === n || c.endsWith('/' + n) || n.endsWith('/' + c) || baseName(c) === baseName(n);
}
function changeCancels(change, note, evidence) {
  const path = change && typeof change === 'object' ? change.path : '';
  if (!path) return true;   // no known path: any file may have changed
  return citedFiles(note && note.text, evidence).some((n) => pathMatches(path, n));
}
// 2026-12-07 (owner, speed part 2 task 1; test 9 problem 6): "a fix made while the note check runs does not void its answer
// for a note the fix did not touch". A file the note or the evidence cites WITH line numbers is touched only when a changed
// line lies within LINE_MARGIN lines of a cited line. The lines are those of the code the checker read: each change after
// the launch moves them by the lines it added or removed above them. Only an Edit or Write whose result carries its line
// changes (the host's structuredPatch) is read by line; a shell write, a git move, a helper's edit, a new file or a file
// cited with no line still cancels by its path alone, as before. note-check.mjs --record keeps the same rule.
const LINE_MARGIN = 3;
// The lines a citation names, read right after the file name ends at `end`: ":12", ":12-20", and the bare ":30" or ":66-69"
// that follow it (", :66-69", " and :70"). null: no line, the whole file counts.
function citedRangesAt(text, end) {
  let rest = String(text).slice(end);
  const lead = /^[`*_"']*/.exec(rest);
  rest = rest.slice(lead ? lead[0].length : 0);
  const one = /^:(\d+)(?:[ \t]*[-–][ \t]*(\d+))?/;
  const next = /^[`*_"']*[ \t]*(?:,|;|and|&)?[ \t]*(?:at[ \t]+)?:(\d+)(?:[ \t]*[-–][ \t]*(\d+))?/;
  const ranges = [];
  let m = one.exec(rest);
  while (m) {
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    ranges.push([Math.min(a, b), Math.max(a, b)]);
    rest = rest.slice(m[0].length);
    m = next.exec(rest);
  }
  return ranges.length ? ranges : null;
}
// Each citation of the texts: { keys (the spellings citedFiles reads), ranges | null }.
// A bare ":66-69" further on ("setProfilePicture at :66-69") is a line of the last file named before it.
const BARE_LINES = /(?:^|[\s(,;])(?:at[ \t]+)?:(\d+)(?:[ \t]*[-–][ \t]*(\d+))?(?![\w:])/g;
function citedPlaces(...texts) {
  const out = [];
  for (const t of texts) {
    const text = String(t || '');
    const here = [];
    for (const m of text.matchAll(CITED_FILE)) {
      const keys = new Set();
      const add = (x) => { const k = pathKey(x).replace(/\.+$/, ''); if (k && /\.[a-z]\w{0,9}$/.test(k)) keys.add(k); };
      add(m[0]); for (const w of m[0].split(/\s+/)) add(w);
      if (keys.size) here.push({ keys: [...keys], ranges: citedRangesAt(text, m.index + m[0].length), end: m.index + m[0].length });
    }
    for (const b of text.matchAll(BARE_LINES)) {
      const owner = here.filter((c) => c.end <= b.index + 1).pop();
      if (!owner || !owner.ranges) continue;   // no file before it, or a file cited with no line: the whole file counts already
      const a = Number(b[1]), z = b[2] ? Number(b[2]) : a;
      if (!owner.ranges.some(([lo, hi]) => lo === Math.min(a, z) && hi === Math.max(a, z))) owner.ranges.push([Math.min(a, z), Math.max(a, z)]);
    }
    out.push(...here.map(({ keys, ranges }) => ({ keys, ranges })));
  }
  return out;
}
// A run [from, to, delta] (lines of the file before the change; to = from - 1: lines added before line from) touches a range.
const runTouches = (run, range) => run[0] <= range[1] + LINE_MARGIN && Math.max(run[1], run[0] - 1) >= range[0] - LINE_MARGIN;
// How far a line moves: the lines added or removed by the runs wholly above it.
const shiftAt = (runs, line) => runs.reduce((sum, run) => (Math.max(run[1], run[0] - 1) < line && run[0] <= line ? sum + run[2] : sum), 0);
// The runs of an Edit or Write result: from its structuredPatch hunks (' ' kept, '-' removed, '+' added). null: not read.
const MAX_RUNS = 200;
function patchRuns(toolUseResult) {
  const patch = toolUseResult && Array.isArray(toolUseResult.structuredPatch) ? toolUseResult.structuredPatch : null;
  if (!patch || !patch.length || toolUseResult.type === 'create') return null;
  const runs = [];
  for (const h of patch) {
    if (!h || !Number.isInteger(h.oldStart) || !Array.isArray(h.lines)) return null;
    let old = h.oldStart, run = null;
    const close = () => { if (run) { runs.push([run.from, run.to, run.added - run.removed]); run = null; } };
    for (const l of h.lines) {
      const c = String(l)[0];
      if (c === '-') { if (!run) run = { from: old, to: old - 1, added: 0, removed: 0 }; run.to = old; run.removed++; old++; }
      else if (c === '+') { if (!run) run = { from: old, to: old - 1, added: 0, removed: 0 }; run.added++; }
      else if (c === '\\') continue;
      else { close(); old++; }
    }
    close();
    if (runs.length > MAX_RUNS) return null;
  }
  return runs;
}
// Whether the changes after `launch` and before `upto` cancel a refutation of the note with this evidence.
// Review round 1: a note or evidence near NOTE_CHARS may have been cut; a citation past the cut is not seen, so no line counts.
function changesCancel(changes, launch, upto, note, evidence) {
  const cut = [note && note.text, evidence].some((t) => String(t || '').length >= NOTE_CHARS - 10);
  const places = citedPlaces(note && note.text, evidence).map((c) => ({ keys: c.keys, ranges: !cut && c.ranges ? c.ranges.map((r) => r.slice()) : null }));
  const after = changes.map((e) => (typeof e === 'number' ? { seq: e, path: '' } : e)).filter((ch) => ch && ch.seq > launch && ch.seq < upto).sort((a, b) => a.seq - b.seq);
  for (const ch of after) {
    if (!ch.path) return true;   // no known path: any file may have changed
    for (const c of places) {
      if (!c.keys.some((k) => pathMatches(ch.path, k))) continue;
      if (!c.ranges || !Array.isArray(ch.runs)) return true;
      if (ch.runs.some((run) => c.ranges.some((range) => runTouches(run, range)))) return true;
      // Review round 1: the checker may have read the file before or after this change, so its line numbers may be of
      // either: a range widens by the lines added or removed above it, both ways.
      c.ranges = c.ranges.map(([lo, hi]) => [lo - Math.abs(shiftAt(ch.runs, lo)), hi + Math.abs(shiftAt(ch.runs, hi))]);
    }
  }
  return false;
}
function creditContent(st, seq, path = '', runs = null) {
  st.changeSeqs.push({ seq, path: String(path || ''), ...(Array.isArray(runs) ? { runs } : {}) });
  for (const r of st.refutable) {
    const note = st.res.reviewNotes[r.n - 1];
    if (note && note.outcome === 'refuted' && r.launch < seq && changesCancel(st.changeSeqs, r.launch, Infinity, note, r.evidence)) { note.outcome = null; delete note.evidence; note.problem = REFUTE_STALE; }
  }
}

// The marks of the pair lines of a git range-diff output: "=" equal, "!" changed, "<" only old, ">" only new.
function rangeDiffPairs(text) { return rangeDiffSeries(text).marks; }

// The pairs of a range-diff output with their hashes. A "!" pair whose body shows no changed patch line
// (only the commit message, a "(cherry picked from …)" trailer or a context line changed) counts as equal:
// the added and removed lines are the same, so the reviewed patch is the pushed patch (audit 2026-11-17, F4).
function rangeDiffSeries(text) {
  const out = { marks: [], oldHashes: [], newHashes: [] };
  let bang = null;                      // the open "!" pair: { patchChanged, inMessage }
  const close = () => { if (bang) { out.marks[bang.index] = bang.patchChanged ? '!' : '='; bang = null; } };
  for (const line of String(text || '').replace(ANSI, '').split(/\r?\n/)) {
    const m = /^\s{0,2}(?:\d+|-):\s+([0-9a-f]+|-+)\s+([=!<>])\s+(?:\d+|-):\s+([0-9a-f]+|-+)(?:\s|$)/i.exec(line);
    if (m) {
      close();
      out.marks.push(m[2]);
      out.oldHashes.push(/^-/.test(m[1]) ? '' : m[1]); out.newHashes.push(/^-/.test(m[3]) ? '' : m[3]);
      if (m[2] === '!') bang = { index: out.marks.length - 1, patchChanged: false, inMessage: false };
      continue;
    }
    if (!bang) continue;
    const body = /^ {4}(.*)$/.exec(line);
    if (!body) continue;
    const t = body[1];
    if (/^[ +-]\s*## Commit message ##/.test(t)) { bang.inMessage = true; continue; }
    if (/^[ +-]\s*## .* ##\s*$/.test(t)) { bang.inMessage = false; if (/^[+-]/.test(t)) bang.patchChanged = true; continue; }
    if (bang.inMessage) continue;
    // Outside the message, an outer "+"/"-" with an inner "+"/"-" is a changed added/removed line; an inner space or "@" is context or a hunk header only.
    if (/^[+-][+-]/.test(t)) bang.patchChanged = true;
  }
  close();
  return out;
}

// Only a bare run can be read as proof (audit 2026-11-17, F1/F2/F5): no substitution, no one-sided filter, no path limiter
// (git drops every commit that misses the path), and exactly two ranges or three commits. A redirect of stderr (2>&1) hides nothing.
function rangeDiffCommandReadable(seg) {
  const cmd = seg.replace(/(?:^|\s)\d?>&\d(?=\s|$)/g, ' ').trim();
  if (/[<>`]|\$\(/.test(cmd) || /--(?:left|right)-only/i.test(cmd) || /(?:^|\s)--(?:\s|$)/.test(cmd)) return false;
  const words = cmd.replace(/^git(?:\.exe)?\s+range-diff\s+/i, '').split(/\s+/).filter((w) => w && !/^-/.test(w));
  const ranges = words.filter((w) => w.includes('..')).length;
  return (words.length === 2 && ranges === 2) || (words.length === 1 && ranges === 1) || (words.length === 3 && ranges === 0);
}

// Credit a collected result: a tool_result, or a background task's completion.
function settle(st, rec, blk, entry) {
  const res = st.res;
  if (userRejected(blk, entry)) return;              // nothing ran
  const isErr = blk.is_error === true;
  const doneAt = String((entry && entry.timestamp) || '');   // when the result came (see settleCheck)
  let outcome = rec.hidden ? hiddenVerificationResult(blk, entry, rec.hidden) : verificationResult(blk, entry);
  // 2026-12-17 (Codex review PR 113, round 4, finding 1): a result of a task that still runs (its fields say so, or a TaskOutput
  // poll's text does) is no result: the run stays pending and tracked. A failure it showed is kept (sawFailure, see cancel).
  const polling = pollRunning(entry.toolUseResult || {}) || (rec.poll === true && /command still running/i.test(resultText(blk, entry)));
  const sawFailure = polling && outcome === 'failed';
  if (polling) outcome = 'pending';
  // A red-proof run: its green run decides the stop gate's credit; its record stands in for output sent to a file.
  let green = false, realFailure = false, elsewhere = false;
  if (rec.proof && rec.verifySeq !== -1) ({ outcome, green, realFailure, elsewhere } = proofResult(st, rec, blk, entry, outcome));
  // A note's red run prints the proof's own lines (2026-12-11, owner, PR 1 item 5): it failed for real only when its green
  // run failed or the proof stopped (see proofResult).
  else if (rec.noteRed && rec.verifySeq !== -1) { const said = resultText(blk, entry).replace(ANSI, ''); realFailure = GREEN_FAILED.test(said) || PROOF_STOPPED.test(said) || runStopped(entry.toolUseResult); /* F24 above */ }
  // A check that may have been a help call, here or over ssh, passes only when its GREEN line shows; several proofs whose
  // exit code is hidden never pass by one line (see fillToolRecord).
  if (outcome === 'passed' && (rec.severalProofs || (rec.maybeHelp && greenInText(resultText(blk, entry).replace(ANSI, '')) !== true))) outcome = 'none';
  // A stash bundle's red run is meant to fail only when the code was surely put back (see stashRestored).
  const restored = !!rec.stashBundle && rec.verifySeq !== -1 && stashRestored(blk, entry, rec.stashPops);
  // The host names the task in the result's fields or only in its text ("…running in background with ID: b1a2…");
  // without the id, the finish notice can never be matched and the run stays "running" (2026-11-06).
  const taskId = entry.toolUseResult?.backgroundTaskId || entry.toolUseResult?.background_task_id || rec.taskId ||
    (/running in (?:the )?background with ID:\s*([A-Za-z0-9_-]+)/i.exec(resultText(blk, entry)) || [])[1];
  if (outcome === 'pending' && taskId) st.background.set(taskId, rec.poll ? { ...rec, poll: false } : rec);
  else if (taskId) st.background.delete(taskId);
  // An Edit/Write that errored changed nothing; a shell segment that
  // wrote a file usually did, even if a later segment failed.
  if (rec.editSeq !== -1 && !(isErr && rec.verifySeq === -1)) creditEdit(st, rec);
  // 2026-12-09 (owner, sanad-last-4 item 3): a script write, once its result is in (a background one at its finish notice),
  // with its launch and result times for scriptChangedCode.
  if (rec.scriptWrite && !(outcome === 'pending' && taskId) && !userRejected(blk, entry)) st.scriptWrites.push({ ...rec.scriptWrite, from: String(rec.at || ''), to: doneAt });
  if ((rec.contentChangeSeq ?? -1) !== -1 && !(isErr && rec.verifySeq === -1)) {
    // Each change with its own seq and path (2026-11-18, scoped staleness); a record without the list is one unknown path.
    // 2026-12-07 (task 1): an Edit or Write of one file keeps the lines it changed (patchRuns), so a refutation that cites
    // other lines of that file stands (changesCancel).
    const done = entry && entry.toolUseResult;
    const runs = done && typeof done.filePath === 'string' && Array.isArray(rec.contentChanges) && rec.contentChanges.length === 1 && pathKey(done.filePath) === pathKey(rec.contentChanges[0].path) ? patchRuns(done) : null;
    if (Array.isArray(rec.contentChanges) && rec.contentChanges.length) for (const c of rec.contentChanges) creditContent(st, c.seq, c.path, runs);
    else creditContent(st, rec.contentChangeSeq, '');
  }
  if (rec.round && rec.verifySeq !== -1) {
    // A round run (2026-12-07, speed part 1): each receipt it holds settles as its own evidence run, in its order; the
    // round's exit code and its other steps' lines decide nothing. Still running: the finish notice settles it. A round
    // that printed no receipt earns no credit and is no failure.
    if (outcome === 'pending') {
      const launch = st.verificationStates.get(rec.verifyKey);
      if (!launch || rec.verifySeq >= launch.seq) st.verificationStates.set(rec.verifyKey, { seq: rec.verifySeq, outcome: 'pending', command: rec.command });
    } else {
      const launch = st.verificationStates.get(rec.verifyKey);
      if (launch?.outcome === 'pending' && launch.seq === rec.verifySeq) st.verificationStates.delete(rec.verifyKey);
      const said = resultText(blk, entry);
      roundReceipts(said).forEach((receipt, i) => settleCheck(st, { ...rec, verifySeq: rec.verifySeq + (i + 1) / 1e6 }, receipt, receipt.outcome, false, doneAt));
      // Review (2026-12-07, Codex note 4): a round that stopped at a failed step (a proof, a check, a test run that printed
      // no receipt) is a failed run of the round itself, as that tool's own plain run was; it holds until a later round
      // of the same command ends without a stop. A step's own lines are indented, so no step can print this line.
      const previous = st.verificationStates.get(rec.verifyKey);
      if (/^ROUND STOPPED\b/m.test(said)) settleCheck(st, { ...rec, verifySeq: rec.verifySeq + 0.0009 }, null, 'failed', false);
      else if (previous && previous.outcome === 'failed' && previous.seq < rec.verifySeq) st.verificationStates.delete(rec.verifyKey);
    }
  } else if (rec.verifySeq !== -1) {
    // Review by Codex (2026-12-08): a display tail can keep the whole receipt line and drop every test line, so the shown
    // text cannot tell a run that tested nothing. A decorated run is judged by its record's whole logs first (cutReceipt
    // reads a whole line too); the shown text only when the record cannot be read.
    const receipt = !rec.evidence ? null : rec.evidenceDecorated ? cutReceipt(blk, entry, rec.evidenceSpec, rec.evidenceDir, outcome === 'pending' ? '' : rec.at, doneAt) || checkReceipt(blk, entry) : checkReceipt(blk, entry);
    // A decorated run (output sent to a file, cut by a tail) may show no receipt line: no credit, not a failure.
    // 2026-12-15 (owner, 1.5.0 item 37): a run on the second PC that evidence.mjs never started because a service of the
    // task could not start (its one line "REMOTE SERVICES: … the run was not started", and no receipt: nothing ran) is no
    // failed run: no credit, no failure. A run that did start always has its receipt, which decides as before.
    // 2026-12-15 (owner, 1.5.0 item 46): "a result from an older commit is never waited for and never counted". A suite run
    // whose code kept changing under it (evidence.mjs, stale-run.mjs) ends with "STALE RUN: …; no result is counted" and no
    // receipt: no credit and no failed run, the same way. A run with a receipt is judged by it, as before.
    // 2026-12-16 (Codex review PR 113, family 1, A7): such a run is a failed run for the push, as on main (no receipt, so
    // nothing proves it did not run); the line quiets only the stop gate (notStarted on the state, see finishScan).
    // Round 4 (Codex 4): a run that printed a CHECK_ line of evidence.mjs's own started, whatever else it said.
    const said = resultText(blk, entry);
    const notStarted = rec.evidence && !rec.evidenceDecorated && !receipt && outcome !== 'pending' && /^(?:REMOTE SERVICES: .*; the run was not started|STALE RUN: .*; no result is counted)$/m.test(said) && !/\bCHECK_(?:COMPLETED|FAILED)\b/.test(said);
    const checkOutcome = rec.evidence && outcome !== 'pending' ? receipt?.outcome || (rec.evidenceDecorated ? 'none' : 'failed') : outcome;
    if (receipt && checkOutcome !== 'pending') {
      const launch = st.verificationStates.get(rec.verifyKey);
      if (launch?.outcome === 'pending' && launch.seq === rec.verifySeq) st.verificationStates.delete(rec.verifyKey);
    }
    settleCheck(st, rec, receipt, checkOutcome, green, doneAt, { realFailure, restored, notStarted, sawFailure, elsewhere });
  }
  if (rec.rangeDiffSeq !== -1 && outcome === 'passed') {
    res.lastRangeDiff = Math.max(res.lastRangeDiff, rec.rangeDiffSeq);
    // 2026-11-17 (audit H1): range-diff exits 0 when the series differ, so its OUTPUT decides: at least one pair line and every pair line equal.
    const series = rangeDiffSeries(resultText(blk, entry));
    const pairs = series.marks;
    // A range compared with itself proves nothing: the old side must differ from the new side (audit F1, case 4).
    const same = series.oldHashes.length > 0 && series.oldHashes.every((h, k) => h === series.newHashes[k]);
    if (rec.rangeDiffReadable && pairs.length > 0 && pairs.every((m) => m === '=') && !same) {
      if (rec.rangeDiffSeq > res.lastRangeDiffProof) { res.lastRangeDiffProof = rec.rangeDiffSeq; res.lastRangeDiffNew = series.newHashes; res.lastRangeDiffOld = series.oldHashes; /* 2026-11-18: the old side, for the review record */ }
    }
    else if (rec.rangeDiffReadable && pairs.some((m) => m !== '=')) res.lastRangeDiffChanged = Math.max(res.lastRangeDiffChanged, rec.rangeDiffSeq);
  }
  if (rec.providerSeq !== -1) {
    const previous = st.providerStates.get(rec.verifyKey);
    if (!previous || rec.providerSeq >= previous.seq) st.providerStates.set(rec.verifyKey, { seq: rec.providerSeq, outcome });
    if (outcome === 'passed') {
      res.lastProviderRun = Math.max(res.lastProviderRun, rec.providerSeq);
      res.lastProviderResult = st.seq;
    }
  }
}

// One check's outcome, with its receipt when it has one: the stop gate's state of its key, and for a pass the trees and
// receipts the push guard reads (2026-12-07: shared by an evidence run and each receipt of a round run).
// doneAt: the time its result came (a tool result, a finish notice, a worker's result).
// how: realFailure, a proof whose green run failed or that stopped (see proofResult; a proof's other failures are red on
// purpose); restored, a stash bundle that surely put the code back (see stashRestored).
function settleCheck(st, rec, receipt, checkOutcome, green, doneAt = '', how = {}) {
  const res = st.res;
  const key = receipt?.key || rec.verifyKey;
  // 2026-12-11 (owner, PR 1 item 5): what the stop gate needs to tell a run meant to fail and the same check passing
  // later (see finishScan): the check's own identity, and whether it is a proof or ran inside a stash bundle.
  const checkId = receipt ? receiptCheckId(receipt.record) : String(rec.checkId || '');
  // 2026-12-21 (1.6.5 item 6): a command of several proofs (rec.proof.each) gets no meant-to-fail mark: it had none before.
  const meant = checkOutcome === 'failed' ? { ...(((rec.proof && !rec.proof.each) || rec.noteRed) && !receipt ? { proof: true, realFailure: !!(how && how.realFailure) } : {}), ...(rec.stashBundle && how && how.restored ? { bundle: true } : {}) } : {};
  {
    if (checkOutcome === 'none') {
      // A hidden exit code and no marker either way proves nothing; its own launch is no longer running (H4).
      const launch = st.verificationStates.get(key);
      if (launch && ((launch.outcome === 'pending' && launch.seq === rec.verifySeq) || (how.elsewhere === true && rec.verifySeq >= launch.seq))) st.verificationStates.delete(key);
    } else {
      const previous = st.verificationStates.get(key);
      // 2026-12-16 (Codex review PR 113, family 1): the state is main's (a newer run of the key replaces it). A run that never
      // started (notStarted, A7) is a failure for the push and none for the stop gate, unless it follows a real failure of
      // the same key: then the stop gate keeps counting. Round 4 (finding 2): a launch still running after that failure keeps
      // it in mind (failedBefore), so a run that then never started stays counted, as main counted it.
      // Codex 3: a real failure of an older launch while a newer one runs marks the newer one the same way.
      const failedBefore = !!previous && ((previous.outcome === 'failed' && previous.notStarted !== true) || previous.failedBefore === true);
      const quiet = how && how.notStarted === true && checkOutcome === 'failed' && !failedBefore;
      if (previous && previous.outcome === 'pending' && rec.verifySeq < previous.seq && checkOutcome === 'failed' && !quiet && how.notStarted !== true) previous.failedBefore = true;
      // sawFailure: a failure a poll of this still-running launch showed (see settle and cancel).
      const saw = checkOutcome === 'pending' && (how.sawFailure === true || (!!previous && previous.sawFailure === true && previous.seq === rec.verifySeq));
      // green: a failed proof whose green run passed (see finishScan).
      if (!previous || rec.verifySeq >= previous.seq) st.verificationStates.set(key, { seq: rec.verifySeq, outcome: checkOutcome, command: rec.command, ...(green && checkOutcome === 'failed' ? { green: true } : {}), ...(checkId ? { checkId } : {}), ...(quiet ? { notStarted: true } : {}), ...(checkOutcome === 'pending' && failedBefore ? { failedBefore: true } : {}), ...(saw ? { sawFailure: true } : {}), ...meant });
      if (checkOutcome === 'passed') st.passes.push({ seq: rec.verifySeq, command: rec.command, ...(checkId ? { checkId } : {}) });
      if (checkOutcome === 'passed') {
        if (receipt && rec.verifySeq > res.lastBoundCheck) { res.completedCheck = receipt.record; res.lastBoundCheck = rec.verifySeq; }
        // Every tree a passing receipt verified: the same tree is the same code wherever it is checked out.
        const tree = receipt && receipt.record && receipt.record.source && String(receipt.record.source.treeAfter || '');
        if (tree && /^[0-9a-f]{40,64}$/i.test(tree) && !res.passedTrees.includes(tree)) res.passedTrees.push(tree);
        // Every passing receipt, for the push guard: a receipt of the outgoing repository and tree counts
        // even when a later receipt covered another tree or folder (2026-11-12, audit H8/H15).
        if (receipt) {
          const source = receipt.record.source || {};
          const slash = (v) => typeof v === 'string' ? v.replace(/\\/g, '/') : '';
          // Item A (Codex review round 1 of PR 2, note 9): a pass read from the run's own record, with no receipt line in the
          // output, is marked `window`: the gate's tools that pair each pass with a receipt line the session shows skip it.
          res.passingReceipts.push({ toplevel: slash(source.toplevel), treeBefore: String(source.treeBefore || ''), treeAfter: String(source.treeAfter || ''), cwd: slash(receipt.record.cwd), seq: rec.verifySeq, ...(receipt.window ? { window: true } : {}) });
        }
        if (rec.verifySeq > res.lastVerify) {
          res.lastVerify = rec.verifySeq;
          // The stop gate's git judge (2026-12-08): when this run started, when its result came, the folder it ran in; no
          // call after it yet.
          res.lastVerifyStartAt = String(rec.at || ''); res.lastVerifyAt = String(doneAt || ''); res.lastVerifyDir = String(rec.verifyDir || ''); res.callAfterVerifyAt = '';
        }
        res.lastVerifyResult = st.seq;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Helper agents. Their transcripts sit next to the session's, in
// <transcript without .jsonl>/subagents/agent-*.jsonl. A helper's code edit changes the code the
// session ships, so it counts as an edit at its own time (2026-11-12, audit H10: a sonnet-worker's
// edits were never edits). Only edits: a helper's verdict lines, receipts and check results are not
// this session's evidence.
// ---------------------------------------------------------------------------

function helperFolder(transcriptPath) { return String(transcriptPath).replace(/\.jsonl$/i, '') + '/subagents'; }

// 2026-11-30 (owner, part D task 1; test 6: the main session waited 38.8 of 64.8 minutes on its own check runs): the
// task's worker (sonnet-worker) runs the routine checks while the main session goes on. A worker's own plain
// evidence.mjs run counts as the session's, by the session's rules: its receipt, its tree, its place in time. Only a
// worker's: a reviewer runs tests to show a bug (red on purpose), so no other helper's check counts. The host names a
// helper's type in agent-<id>.meta.json beside its log.
const WORKER_AGENTS = new Set(['sonnet-worker']);
function helperIsWorker(folder, name) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(folder, name.replace(/\.jsonl$/i, '.meta.json')), 'utf8'));
    return !!meta && WORKER_AGENTS.has(agentName(meta.agentType));
  } catch (e) { return false; }
}
function workerHelperFiles(transcriptPath) {
  const folder = helperFolder(transcriptPath);
  let names;
  try { names = fs.readdirSync(folder).filter((n) => /^agent-[^\\/]+\.jsonl$/i.test(n)).sort(); } catch (e) { return []; }
  return names.filter((n) => helperIsWorker(folder, n)).map((n) => folder + '/' + n);
}
// The check part of a worker's shell call, or null: a plain evidence run, or a command whose checks are all red-proof runs
// (review, 2026-11-30: the worker runs the printed proof, and the stop gate must see it), in the foreground.
function helperCheck(blk, entry) {
  if (!SHELL_TOOLS.has(blk.name) || blk.input.run_in_background === true) return null;
  const rec = emptyRecord(false);
  fillToolRecord(rec, blk, entry, 0, false);
  if (!rec.evidence && !rec.proof) return null;
  // 2026-12-22 (Codex second read of 1.6.5): a worker's command of several proofs is judged as the session's own: a failure
  // it shows counts (left out before, a worker's `GREEN ✗` was lost), and only each proof's own record passes it (proofsResult).
  // checkId (2026-12-11, owner, PR 1 item 5): a worker's pass clears the same check's earlier failure for the stop gate.
  // 1.6.2 (Codex review round 1 of PR 2, note 12): a filtered run keeps its spec and folder, so it is read from its own record.
  return { place: rec.verifySeq, verifyKey: rec.verifyKey, command: rec.command, evidence: !!rec.evidence, evidenceDecorated: !!rec.evidenceDecorated, proof: rec.proof || null, hidden: rec.hidden || null, checkId: rec.checkId || '',
    ...(rec.evidenceDecorated ? { evidenceSpec: rec.evidenceSpec || '', evidenceDir: rec.evidenceDir || '' } : {}) };
}

const HELPER_TOOL = /"name":"(?:Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell)"/;
function feedHelperLine(st, file, l, pos, worker = false) {
  if (l.startsWith('{"type":"api-request')) return;
  // Only an Edit-like or shell call, or the result of one that edits, can matter here.
  const call = l.includes('"tool_use"') && HELPER_TOOL.test(l);
  const ids = l.includes('"tool_result"') ? [...l.matchAll(RESULT_ID)].map((m) => m[1]) : null;
  if (!call && !(ids && (!ids.length || ids.some((id) => st.helperPending.has(file + '\n' + id))))) return;
  let entry = null;
  try { entry = JSON.parse(l); } catch (e) { return; }
  if (!entry || /^api-request/.test(String(entry.type || '')) || !entry.message || !Array.isArray(entry.message.content)) return;
  for (const blk of entry.message.content) {
    if (!blk || typeof blk !== 'object') continue;
    if (blk.type === 'tool_use' && blk.input && typeof blk.input === 'object' && (EDIT_TOOLS.has(blk.name) || SHELL_TOOLS.has(blk.name))) {
      const rec = emptyRecord(false);
      fillToolRecord(rec, blk, entry, 0, true);
      const check = worker ? helperCheck(blk, entry) : null;
      if (rec.editSeq !== -1 || rec.contentChangeSeq !== -1 || check) {
        st.helperPending.set(file + '\n' + blk.id, { ...(check ? { check, writeAt: Math.max(rec.editSeq, rec.contentChangeSeq) } : {}), editPath: rec.editPath, nonGit: rec.nonGitEditSeq !== -1, noteEdit: rec.noteEditSeq !== -1, content: rec.contentChangeSeq !== -1, contentPaths: rec.contentChanges.map((c) => c.path), nonRemote: rec.nonRemoteEditSeq !== -1,
          gitRepo: rec.gitRepo, remotes: rec.remotes.map((r) => r.repo), verifies: rec.verifySeq !== -1, at: String(entry.timestamp || ''),
          nonSync: rec.nonSyncEditSeq !== -1, nonSyncPath: rec.nonSyncEditPath, syncs: rec.syncs.map((c) => ({ repo: c.repo, remote: c.remote })),
          edits: rec.edits.map(({ seq, ...e }) => e) });
        // A check's launch takes its own place in time, as the session's own check does (2026-12-22, see creditHelperEdit).
        const t = check ? Date.parse(entry.timestamp || '') : NaN;
        if (Number.isFinite(t)) queueHelperItem(st, { t, file, pos, launch: file + '\n' + blk.id });
      }
    } else if (blk.type === 'tool_result' && blk.tool_use_id && st.helperPending.has(file + '\n' + blk.tool_use_id)) {
      const key = file + '\n' + blk.tool_use_id;
      const edit = st.helperPending.get(key);
      st.helperPending.delete(key);
      // The same rule as the session's own edits (settle): a rejected or failed edit changed nothing.
      if (userRejected(blk, entry) || (blk.is_error === true && !edit.verifies && !edit.check)) continue;
      const t = Date.parse(entry.timestamp || edit.at || '');
      if (!Number.isFinite(t)) continue;
      // A worker's check keeps what settle reads of its result: the text, the error flag, the exit code (2026-11-30).
      if (edit.check) {
        const u = entry.toolUseResult || {};
        edit.check.result = { text: resultText(blk, entry), isError: blk.is_error === true, exit: u.task?.exitCode ?? u.exitCode ?? u.exit_code ?? null, interrupted: u.interrupted === true,
          background: !!(u.backgroundTaskId || u.background_task_id), at: String(entry.timestamp || '') };
      }
      queueHelperItem(st, { t, file, pos, edit, key });
    }
  }
}
// Kept in time order (then file, then place in the file), so every read order gives the same queue.
function queueHelperItem(st, item) {
  const before = (a, b) => a.t - b.t || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.pos - b.pos;
  let lo = 0, hi = st.helperEdits.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (before(st.helperEdits[mid], item) <= 0) lo = mid + 1; else hi = mid; }
  st.helperEdits.splice(lo, 0, item);
}

// Helper edits made before this session entry's time take their place before it. Read order does not
// matter: the same edits land at the same place however the files grew.
function placeHelperEdits(st, timestamp) {
  if (!st.helperEdits.length) return;
  const t = Date.parse(timestamp || '');
  if (!Number.isFinite(t)) return;
  while (st.helperEdits.length && st.helperEdits[0].t < t) creditHelperEdit(st, st.helperEdits.shift());
}
// 2026-12-22 (Codex third read of 1.6.5): a worker's check stands at its launch, as the session's own does. It stood where its
// result came, so a pass that began before an edit counted for the edited code. A launch with no time has the first place: its
// pass counts for no edit. What the same command wrote (`prettier --write a.ts && npm test`) keeps its order to the check when
// nothing else happened while it ran; else the write stands at the result, for another run may have ended before it.
function creditHelperEdit(st, { edit, file, launch, key }) {
  if (launch) { st.helperLaunches.set(launch, ++st.seq); return; }
  const from = st.helperLaunches.get(key) ?? 0;
  st.helperLaunches.delete(key);
  const wrote = from && from === st.seq && edit.writeAt > 0 ? from + edit.writeAt : 0;
  creditHelperWrites(st, edit, wrote);
  // 2026-12-12 (Codex review PR 109 F25): the helper's newest code edit, by its agent id (its file is agent-<id>.jsonl):
  // a helper still running that edited after the last pass keeps the stop waiting (finishScan, lastRunningHelper).
  const id = /^agent-(.+)\.jsonl$/i.exec(String(file || ''));
  if (id && edit.editPath) st.helperEditAt.set(id[1], wrote || st.seq);
  if (edit.check && edit.check.result) creditHelperCheck(st, edit.check, edit.at, from);
}
// A worker's evidence run, settled as the session's own run at its place in time (2026-11-30). A run still going in
// the background is not judged here. at: its launch time; from: its launch's place.
function creditHelperCheck(st, check, at, from) {
  const r = check.result;
  if (r.background) return;
  st.seq++;
  const rec = { ...emptyRecord(false), at: String(at || ''), verifySeq: from + check.place, verifyKey: check.verifyKey, command: check.command, evidence: check.evidence !== false, evidenceDecorated: !!check.evidenceDecorated,
    ...(check.proof ? { proof: check.proof } : {}), ...(check.hidden ? { hidden: check.hidden } : {}), ...(check.checkId ? { checkId: check.checkId } : {}),
    ...(check.evidenceSpec ? { evidenceSpec: check.evidenceSpec, evidenceDir: check.evidenceDir || '' } : {}) };
  const toolUseResult = { ...(r.exit !== null && r.exit !== undefined ? { exitCode: r.exit } : {}), ...(r.interrupted ? { interrupted: true } : {}) };
  settle(st, rec, { type: 'tool_result', content: r.text, is_error: r.isError }, { timestamp: r.at, toolUseResult });
}
function creditHelperWrites(st, edit, at = 0) {
  if (!edit.editPath && !edit.content && edit.check) return;   // a check only: no write to credit
  const s = at || ++st.seq;
  if (edit.content === undefined ? edit.nonGit : edit.content) {   // an edit kept before this field counts as before
    const paths = Array.isArray(edit.contentPaths) && edit.contentPaths.length ? edit.contentPaths : [''];
    for (const p of new Set(paths)) creditContent(st, s, p);
  }
  if (!edit.editPath) return;   // a content change with no code path (a locale file) is no code edit
  creditEdit(st, { editSeq: s, editPath: edit.editPath, nonGitEditSeq: edit.nonGit ? s : -1, noteEditSeq: (edit.noteEdit === undefined ? edit.nonGit : edit.noteEdit) ? s : -1, nonRemoteEditSeq: edit.nonRemote ? s : -1,
    remotes: edit.remotes.map((repo) => ({ seq: s, repo })), gitRepo: edit.gitRepo,
    // An edit kept without these fields (2026-11-14) is a change of its own, never a sync.
    nonSyncEditSeq: edit.nonSync === false ? -1 : s, nonSyncEditPath: edit.nonSyncPath || '', syncs: Array.isArray(edit.syncs) ? edit.syncs.map((c) => ({ seq: s, repo: c.repo, remote: c.remote })) : [],
    edits: Array.isArray(edit.edits) ? edit.edits.map((e) => ({ ...e, seq: s })) : [] });
}

// ---------------------------------------------------------------------------
// The scan cache: one small file per transcript under <state>/scan-cache/, holding the byte offset
// already read, the scan state at that offset, and the same for each helper file. It is used only
// when it is surely the same file and the same code: the transcript is not shorter than the offset,
// its first and last 4 KB before the offset are unchanged, and the version and the scanner's own
// files are the same. Anything else, or a cache that does not parse, starts from zero. Writes go
// through a temp file and a rename, so a reader sees a whole file; two hooks at once: last wins.
// ---------------------------------------------------------------------------

// 2: the saved state gained the owner's dialog answers, the SAME lines and the session folder (2026-11-19).
const SCAN_CACHE_VERSION = 2;
const MARK_BYTES = 4096;
const CHECKPOINT_MS = 2000;
function fileMark(fd, offset) {
  const crypto = require('crypto');
  const head = readBytes(fd, 0, Math.min(MARK_BYTES, offset));
  const edge = readBytes(fd, Math.max(0, offset - MARK_BYTES), Math.min(MARK_BYTES, offset));
  return crypto.createHash('sha1').update(head).update('|').update(edge).digest('hex');
}
// A change to the scanner or the command grammar it uses makes cached decisions stale. With no
// file to stamp (a test sandbox), nothing is cached.
function codeStamp() {
  if (typeof __filename !== 'string' || typeof __dirname !== 'string') return '';
  try {
    return [__filename, path.join(__dirname, 'shell-command.cjs'), path.join(__dirname, 'verification-target.cjs')]
      .map((f) => { const s = fs.statSync(f); return s.size + ':' + s.mtimeMs; }).join('|');
  } catch (e) { return ''; }
}
// The hooks' state folder: the scan cache, the notes lock's start time, the stop gate's block counter.
function stateFolder() {
  return (proc && proc.env && proc.env.SANAD_STATE_DIR) || path.join(require('os').homedir(), '.claude', 'state');
}
// The user's own state folder is written for real sessions only (a transcript under .claude/projects);
// anything else (a test's transcript) only where SANAD_STATE_DIR points.
// 2026-11-20: an Orca session keeps its transcript under <orca>/claude-profiles/<id>/home/projects/..., not under
// .claude/projects, so the stop gate had no memory there and blocked the same failure on every stop (6 blocks in
// one session). The real path of the transcript must lie INSIDE one trusted root: ~/.claude/projects, the projects
// folder of CLAUDE_CONFIG_DIR, or <APPDATA>/orca/claude-profiles/<id>/home/projects. A folder of the same names
// anywhere else (a test fixture, a temp folder) is not a session and writes no user state. The roots are one rule in
// session-root.cjs, shared with the task timer (2026-11-22).
function stateAllowed(transcriptPath) {
  if (proc && proc.env && proc.env.SANAD_STATE_DIR) return true;
  return require('./session-root.cjs').inSessionRoot(transcriptPath, (proc && proc.env) || {});
}
function cacheFolder() { return path.join(stateFolder(), 'scan-cache'); }

// The notes lock's start time (2026-11-12, follow-up A): reports that arrived before it give no notes, so
// a session already running when the lock came is not blocked by its history (one had 232 old notes).
// The time is kept in <state>/review-notes-since; the first scan without it writes the current time. A
// file that cannot be read or holds no time means no start time: every report counts (the lock stays shut).
const SINCE_FILE = 'review-notes-since';
function readSince(file) { const t = String(fs.readFileSync(file, 'utf8')).trim(); return Number.isFinite(Date.parse(t)) ? t : ''; }
function notesSince() {
  const file = path.join(stateFolder(), SINCE_FILE);
  try { return readSince(file); } catch (e) { if (!e || e.code !== 'ENOENT') return ''; }
  try {
    const now = new Date().toISOString();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, now + '\n', { flag: 'wx' });
    return now;
  } catch (e) {
    try { return readSince(file); } catch (e2) { return ''; }   // another hook wrote it first, or it cannot be written
  }
}
// since: part of the cache's validity, so a cached state never mixes two start times.
function cachedScan(file, transcript, fd, size, stamp, since) {
  let c;
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
  if (!c || c.v !== SCAN_CACHE_VERSION || c.code !== stamp || c.since !== since || typeof c.path !== 'string' || c.path.toLowerCase() !== transcript.toLowerCase() ||
      !Number.isInteger(c.offset) || c.offset < 0 || c.offset > size || !c.helpers || typeof c.helpers !== 'object' || Array.isArray(c.helpers)) return null;
  for (const h of Object.values(c.helpers)) if (!h || !Number.isInteger(h.offset) || h.offset < 0 || typeof h.mark !== 'string') return null;
  if (c.offset > 0 && fileMark(fd, c.offset) !== c.mark) return null;
  const st = restoreState(c.state);
  return st ? { st, offset: c.offset, helpers: c.helpers } : null;
}
function writeCache(file, data) {
  const tmp = file + '.' + (proc ? proc.pid : 0) + '-' + Math.random().toString(36).slice(2) + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (e2) { /* nothing left to clean */ }
  }
}
// Old sessions' caches go after two weeks; checked when a new cache file is first written.
function pruneCache(folder) {
  try {
    const old = Date.now() - 14 * 24 * 3600 * 1000;
    for (const name of fs.readdirSync(folder)) {
      const f = path.join(folder, name);
      try { if (/\.(?:json|tmp)$/.test(name) && fs.statSync(f).mtimeMs < old) fs.rmSync(f, { force: true }); } catch (e) { /* in use or gone */ }
    }
  } catch (e) { /* no folder yet */ }
}

// Read the new complete lines of each helper file into the state. known: { name: { offset, mark } },
// updated in place. Returns null when a helper file shrank or was rewritten (its earlier edits are
// already in the state, so the caller starts over), else { changed, tails } (unfinished last lines).
function readHelpers(st, transcriptPath, known) {
  const folder = helperFolder(transcriptPath);
  let names;
  try { names = fs.readdirSync(folder).filter((n) => /^agent-[^\\/]+\.jsonl$/i.test(n)).sort(); } catch (e) { names = []; }
  let changed = false;
  const tails = [];
  for (const name of names) {
    let fd;
    try { fd = fs.openSync(folder + '/' + name, 'r'); } catch (e) { continue; }
    try {
      const size = fs.fstatSync(fd).size;
      const seen = known[name] || { offset: 0, mark: '' };
      if (size < seen.offset) return null;
      if (size === seen.offset) continue;
      if (seen.offset > 0 && fileMark(fd, seen.offset) !== seen.mark) return null;
      const worker = helperIsWorker(folder, name);
      const { done, tail } = readLines(fd, seen.offset, size, (line, end) => feedHelperLine(st, name, line, end, worker));
      if (done !== seen.offset) { known[name] = { offset: done, mark: fileMark(fd, done) }; changed = true; }
      if (tail) tails.push({ name, tail, pos: size, worker });
    } finally { fs.closeSync(fd); }
  }
  return { changed, tails };
}

function scanTranscript(transcriptPath) {
  let fd;
  try { fd = fs.openSync(transcriptPath, 'r'); } catch (e) { return newScanState().res; }
  try { return scanOpen(String(transcriptPath), fd); } finally { try { fs.closeSync(fd); } catch (e) { /* already closed */ } }
}

function scanOpen(transcriptPath, fd) {
  const size = fs.fstatSync(fd).size;
  const stamp = codeStamp();
  const transcript = path.resolve(transcriptPath).replace(/\\/g, '/');
  // The user's own state folder holds caches of real sessions only; anything else (a test's transcript)
  // is cached only where SANAD_STATE_DIR points.
  const allowed = stateAllowed(transcript);
  const cacheable = !!stamp && allowed;
  // The notes lock's start time; a transcript that may not use the state folder has none (every report counts).
  const since = allowed ? notesSince() : '';
  const sinceMs = since ? Date.parse(since) : null;
  const file = cacheable ? path.join(cacheFolder(), require('crypto').createHash('sha1').update(transcript.toLowerCase()).digest('hex') + '.json') : '';
  const cached = file ? cachedScan(file, transcript, fd, size, stamp, since) : null;
  let st = cached ? cached.st : newScanState();
  st.since = sinceMs;
  // red-proof's run records (see "Red-proof runs"): read from the same state folder, under the same rule.
  const proofRuns = allowed ? path.join(stateFolder(), 'proof', 'runs') : '';
  st.proofRuns = proofRuns;
  let offset = cached ? cached.offset : 0;
  let helpers = cached ? cached.helpers : {};
  if (file && !cached) pruneCache(path.dirname(file));
  // A long first read saves its progress every few seconds: if the host stops the hook at its timeout,
  // the next call continues from there instead of starting over each time (2026-11-12).
  let saved = cached ? offset : -1, savedAt = Date.now();
  const save = (at) => {
    writeCache(file, { v: SCAN_CACHE_VERSION, code: stamp, since, path: transcript, offset: at, mark: at > 0 ? fileMark(fd, at) : '', helpers, state: saveState(st) });
    saved = at; savedAt = Date.now();
  };
  const checkpoint = (at) => { if (file && Date.now() - savedAt > CHECKPOINT_MS) save(at); };
  let read = readHelpers(st, transcriptPath, helpers);
  if (!read) {
    st = newScanState(); st.since = sinceMs; st.proofRuns = proofRuns; offset = 0; helpers = {};
    read = readHelpers(st, transcriptPath, helpers) || { changed: true, tails: [] };
    read.changed = true;
  }
  if (read.changed) { saved = -1; checkpoint(offset); }
  const { done, tail } = readLines(fd, offset, size, (line) => feedLine(st, line), checkpoint);
  if (file && done !== saved) save(done);
  // Lines not finished yet (or a file without a final newline) count now and are read again next time.
  if (tail) feedLine(st, tail);
  for (const h of read.tails) feedHelperLine(st, h.name, h.tail, h.pos, h.worker);
  return finishScan(st);
}

// The verdicts from a state. Runs on a state that is not saved again.
function finishScan(st) {
  // Helper edits later than every session entry read so far happened last.
  while (st.helperEdits.length) creditHelperEdit(st, st.helperEdits.shift());
  const res = st.res;
  const { verificationStates, providerStates, retirements, probes, passes, background, pending, helpersRunning, finishedUncollected, remoteCheckouts, reviews } = st;
  // The same failed check is retired only by its named replacement passing AFTER the line.
  // 2026-11-20: a replacement named by a CHECK RETIRED line that then failed itself is still the same check. A later
  // CHECK RETIRED line for the original check, with another replacement that passes, retires it too (before, that
  // second failure stayed open and the stop was blocked on it after the proof had passed). Only when the first line
  // named that replacement BEFORE it ran (r0.seq < at): a failure named as a replacement only afterwards is not covered.
  // F2: the link from a retirement to its replacement ends when the replacement has passed once, and at any code edit
  // after the line: a replacement that fails for real after a new edit is a new failure, not the retired check.
  // Round 2, R2 (2026-11-20): only a CODE edit ends the link (the same isCodePath rule as "Code files were edited"); a docs edit
  // (README.md, *.md) did, and an honest retirement was refused after a README change. A change with no known path still counts.
  const editAts = [...st.editSeqs, ...st.changeSeqs.filter((c) => !c.path || isCodePath(c.path)).map((c) => c.seq)];
  const linked = (r0, command, at) => !editAts.some((e) => e > r0.seq && e < at) && !passes.some((p) => p.command === command && p.seq > r0.seq && p.seq < at);
  const namesFailed = (r, command, at) => r.failed.includes(command) ||
    retirements.some((r0) => r0.seq < at && r0.replacement.includes(command) && r0.failed.some((f) => r.failed.includes(f)) && linked(r0, command, at));
  const retired = (state) => retirements.some((r) => namesFailed(r, state.command, state.seq) && r.seq > state.seq &&
    passes.some((p) => r.replacement.includes(p.command) && p.seq > r.seq));
  const probed = (state) => probes.some((p) => p.command.includes(state.command) && p.seq > state.seq);
  // 2026-12-11 (owner, PR 1 item 5): a run meant to fail is no failed check for the stop gate: a proof (red-proof, a
  // note's red run) whose green run did not fail, and a check inside a stash bundle (it ran on the code set aside). Nor is
  // a failure when the same check (the same folder and command words, see checkIdOf) passed after it. The push guard
  // still counts each of them (lastFailedVerify, by the whole command).
  const meantToFail = (state) => (state.proof === true && state.realFailure !== true) || state.bundle === true;
  const passedLater = (state) => !!state.checkId && passes.some((p) => p.checkId === state.checkId && p.seq > state.seq);
  // 2026-12-16 (Codex review PR 113, family 1, round 2; owner: "trust only receipts"): the push field is main's rule
  // exactly: a failure counts until main's own key runs again. Item 36's answers by another spelling quiet the stop gate only.
  // 2026-12-24 (owner, 1.6.8 item 4): every open check of each state by name, for the push guard's words only: it named the
  // newest, so the next failed one was found at the next try. The last… fields below still decide.
  res.failedVerifies = []; res.pendingVerifies = []; res.cancelledVerifies = [];
  for (const state of verificationStates.values()) {
    const { seq, outcome } = state, open = { seq, command: String(state.command || '') };
    if (outcome === 'pending') res.pendingVerifies.push(open);
    if (outcome === 'cancelled' && !passes.some((p) => p.command === state.command && p.seq > seq)) res.cancelledVerifies.push(open);
    if (outcome === 'failed' && !retired(state)) {
      res.failedVerifies.push(open);
      res.lastFailedVerify = Math.max(res.lastFailedVerify, seq);   // push guard: every failure counts
      if (probed(state)) res.lastProbeFailure = Math.max(res.lastProbeFailure, seq);
      // A proof that failed after its green run passed (NOT RED, a break not caught): the tests ran green, so
      // the stop gate counts a test run; the push guard still counts the failure (2026-11-15).
      else if (state.green === true) res.lastGreenProof = Math.max(res.lastGreenProof, seq);
      // A run that never started (family 1, A7): no failed check for the stop gate, as the PR meant (item 37/46).
      else if (meantToFail(state) || passedLater(state) || state.notStarted === true) { /* no failed check for the stop gate (item 5 above) */ }
      else if (seq > res.lastFailedVerifyStop) { res.lastFailedVerifyStop = seq; res.lastFailedVerifyStopCommand = state.command; }
    }
    if (outcome === 'pending') res.lastPendingVerify = Math.max(res.lastPendingVerify, seq);
    if (outcome === 'cancelled' && seq > res.lastCancelledVerify && !passes.some((p) => p.command === state.command && p.seq > seq)) {
      res.lastCancelledVerify = seq; res.lastCancelledVerifyCommand = state.command;
    }
  }
  for (const { seq, outcome } of providerStates.values()) {
    if (outcome === 'failed') res.lastFailedProvider = Math.max(res.lastFailedProvider, seq);
    // A stopped provider run proves nothing: it stays owed until a later provider run passes.
    if (outcome === 'pending' || (outcome === 'cancelled' && res.lastProviderRun <= seq)) res.lastPendingProvider = Math.max(res.lastPendingProvider, seq);
  }
  // Moves to a fetched remote ref after every other change: the gates check their folders are clean.
  res.remoteCheckouts = remoteCheckouts.filter((c) => c.seq > res.lastNonRemoteEdit);
  // Git syncs after every other change: the stop gate checks each folder is clean at a remote tip (2026-11-14).
  res.syncMoves = st.syncMoves.filter((c) => c.seq > res.lastNonSyncEdit);
  // At a stop, only a background command still known to be running holds it (see below); a launch
  // that was never matched to its finish does not (2026-11-06).
  res.lastPendingVerifyStop = -1;
  for (const rec of [...background.values(), ...pending.values()]) {
    res.lastPendingVerify = Math.max(res.lastPendingVerify, rec.verifySeq);
    if (rec.verifySeq !== -1) res.pendingVerifies.push({ seq: rec.verifySeq, command: String(rec.command || '') });
    res.lastPendingProvider = Math.max(res.lastPendingProvider, rec.providerSeq);
  }
  // At a stop the turn is over: a foreground command with no recorded result has
  // finished and its result was lost (the host sometimes drops one). Only a
  // background command can still be running (2026-11-05: lost results held the
  // stop at "still running" for hours). The push guard keeps the strict count.
  // 2026-12-12 (Codex review PR 109 F25): a running helper counts from its newest code edit when that is later than its
  // launch: launched before a pass, it may still edit after it.
  res.lastRunningHelper = helpersRunning.size ? Math.max(...[...helpersRunning].map(([id, launch]) => Math.max(launch, st.helperEditAt.get(id) ?? -1))) : -1;
  // 2026-11-18: the newest reviewer launch that has not reported (a launch with no result yet counts too);
  // the review record is written only when none runs after the last change.
  res.lastRunningReviewer = Math.max(-1, ...[...st.reviewerAgents.values()].filter((a) => a && a.done !== true).map((a) => a.launch), ...st.reviewerCalls.values());
  res.reviews = reviews;
  // For the task timer: a background check with a finish notice still to come, or a helper, works on at
  // this stop, whatever the stop verdict is (2026-11-11: a stop after a later passing check counted ten
  // minutes of a full suite on the test machine as waiting).
  res.workRunning = helpersRunning.size > 0 || [...background].some(([id, rec]) => rec.verifySeq !== -1 && !finishedUncollected.has(id));
  const holdStop = (rec) => { if (rec.verifySeq > res.lastPendingVerifyStop) { res.lastPendingVerifyStop = rec.verifySeq; res.lastPendingVerifyStopCommand = rec.command || ''; } };
  // A held run that no finish notice can bring back (its notice came without an exit code, or the
  // launch has no task id) is "stuck": the stop gate blocks on it instead of waiting (2026-11-07).
  res.lastStuckVerifyStop = -1;
  const stuck = (rec) => { if (rec.verifySeq > res.lastStuckVerifyStop) { res.lastStuckVerifyStop = rec.verifySeq; res.lastStuckVerifyStopCommand = rec.command || ''; } };
  for (const [id, rec] of background) { holdStop(rec); if (finishedUncollected.has(id)) stuck(rec); }
  for (const rec of pending.values()) if (rec.background) { holdStop(rec); stuck(rec); }
  // This session's background jobs still running or ended unread, oldest first (see noteJobCall).
  res.openJobs = [...st.jobs.values()].map((j) => ({ id: j.id, desc: j.desc, command: String(j.command || '').slice(0, 400), file: j.file, ended: j.endSeq !== -1 }));
  // Reviewer notes with no outcome yet: the stop gate and the push guard refuse while any is open (2026-11-12).
  // The report seqs and the user's kept words let the stop gate apply the final text's outcome lines too.
  res.openReviewNotes = res.reviewNotes.filter((n) => !n.outcome);
  res.reviewNoteSeqs = st.noteSeqs;
  res.reviewEditSeqs = st.editSeqs;
  res.reviewScriptWrites = st.scriptWrites;
  res.reviewChangeSeqs = st.changeSeqs;
  res.reviewPassSeqs = st.passes.map((p) => p.seq);
  res.reviewRefutable = st.refutable;
  // Notes closed by the note check, with its evidence, for the ship brief (2026-11-17).
  res.refutedNotes = res.reviewNotes.filter((n) => n.outcome === 'refuted').map((n) => ({ n: n.n, kind: n.kind, text: n.text, evidence: n.evidence || '' }));
  res.reviewUserWords = st.userWords;
  // Carried decisions (2026-11-19): what the final text's outcome lines need, and each note closed that way,
  // with the note whose answer closed it, for the ship brief.
  res.reviewSame = st.sameAs;
  res.reviewDecisions = st.decisions;
  res.reviewClosedBy = st.closedBy;
  res.reviewCwd = st.cwd;
  res.carriedNotes = res.reviewNotes.filter((n) => n.outcome === 'user' && n.carried).map((n) => ({ n: n.n, kind: n.kind, text: n.text, from: n.carried }));
  // Each note's seat and the checklist line it names, same index as reviewNotes (2026-11-17, review score).
  res.reviewNoteSeats = st.noteSeats;
  res.reviewNoteClasses = st.noteClasses;
  return res;
}

module.exports = {
  EDIT_TOOLS, SHELL_TOOLS,
  isCodePath, isProsePath, splitSegments, tokenize, segmentIsVerify, hasVerify, segmentIsProvider,
  segmentEditPaths, shellEditPaths, shellWriteTargets, shellRedirectTargets, verifyFailed, resultText,
  scanTranscript, workerHelperFiles,
  verificationCommand,
  humanWords, reportNotes, noteBlock, wholeNotes, reportProblem, claimsReview, openNotesMessage, openNotesAfter, stateFolder, stateAllowed,
  hygieneNote, noteAnswersOnly, linesAloneOnly,
  // The one shape rule of a tool run (2026-11-29, owner, task 3 fix d): trusted.mjs reads it, so "ready" and the gate
  // count the same shapes the scanner credits.
  isDisplaySegment, leadingSegment,
  // 2026-12-07 (owner, speed part 1, task 2): the round run and a background run's finish notice, read the same way there.
  roundRun, taskNotifications,
  // 2026-12-11 (owner, PR 1 item 1): the stop gate reads the final text's workflow lines the same way.
  workflowLines,
};
