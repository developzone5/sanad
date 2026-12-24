#!/usr/bin/env node
/*
 * check-lock-guard.js — PreToolUse hook (Edit, Write, MultiEdit, NotebookEdit, Bash, PowerShell).
 *
 * A source-bound evidence check (skills/gate/scripts/evidence.mjs) records the
 * repository tree before and after it runs. Any change inside that repository
 * meanwhile voids the whole run (2026-11-05: a full suite was lost twice to an
 * edit made while it ran). evidence.mjs holds a lock file while it runs; this
 * hook refuses an edit that would change a locked repository's tree: a file
 * edit to a path git does not ignore, or a shell command that writes or deletes
 * such a file there, runs a git content change (switch, merge, stash), runs a
 * formatter, or regenerates files (package add, migrations add).
 *
 * A lock whose process is gone or whose deadline has passed is stale: it is
 * removed and never blocks. So is a lock its holder has not touched for 15
 * seconds (lib/heartbeat.cjs: the holder touches it every 3 seconds).
 * No live lock → the hook exits at once. Sanad switched off by the owner
 * (lib/sanad-off.cjs) → the hook allows everything and starts no timer.
 * Deterministic, no LLM. Fail-OPEN: any error → allow.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

function allow() { process.exit(0); }
function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  }));
  process.exit(0);
}

let input = {};
try {
  let s = fs.readFileSync(0, 'utf8');
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  input = JSON.parse(s.trim() || '{}');
} catch (e) { allow(); }

// Review (PR 1): the records of the owner's typed words are written only by Sanad from those words: sanad-off.json (the
// switch hook, lib/sanad-off.cjs) and second-pc.json (`sanad.mjs remote --words`, which checks the words in the session
// log). A tool call that writes one (the Edit or Write tool, or a shell command that names it and is not a plain read)
// is refused, Sanad on or off, so text the model read can never switch Sanad off or turn the second PC on.
const OWNER_RECORD = /(?:^|[\\/\s'"`=])(sanad-off|second-pc)\.json\b/i;
// 2026-12-12 (Codex review PR 109 F11): a read-only search (grep, rg, git grep/log/show/diff, Select-String) that names a
// record reads it; it passes silently. A search option that runs a program or writes a file (rg --pre, git grep -O,
// git diff --output) is no plain read.
const PLAIN_READ = /^\s*(?:(?:cat|type|head|tail|less|more|ls|dir|stat|wc|jq|grep|egrep|fgrep|rg|findstr|get-content|gc|get-item|gi|test-path|select-string|sls)\b|git\s+(?:grep|log|show|diff|blame|ls-files|status)\b)[^>|;&\n\r`]*$/i;
const RUNS_PROGRAM = /\$\(|(?:^|\s)-O|--(?:pre|output|open-files-in-pager|ext-diff)\b/;
// An error stream sent nowhere (2>/dev/null, 2>$null, 2>nul, 2>&1) writes no file.
const QUIET_ERRORS = /\s2>\s*(?:&1|\/dev\/null|\$null|nul)(?=\s|$)/gi;
// 2026-12-12 (Codex review PR 109 F5): the switch hook trusts input.prompt because the host feeds it only the owner's
// typed prompt. A tool call that runs it (`node hooks/sanad-switch.js < prompt.json`) or calls its writer
// (`require('./hooks/lib/sanad-off.cjs').record(...)`) would hand it words the owner never typed. Such a run is refused;
// naming the files to read, diff or commit them is fine.
// 2026-12-12 (Codex re-check PR 109 N6, F5): judged by the program a segment runs and the file it runs, not by an
// interpreter word anywhere in it. An absolute or quoted interpreter path (`/usr/bin/node`, `& "C:\…\node.exe"`) runs the
// switch too; a syntax or format check (`node --check`, `npx prettier --check`, `npx eslint`) never runs it.
const SWITCH_TEXT = /sanad-switch(?:\.js)?(?![\w.-])|sanad-off(?:\.cjs)?(?![\w.-])/i;
const SWITCH_FILE = /^(?:sanad-switch(?:\.js)?|sanad-off(?:\.cjs)?)$/i;
const namesSwitch = (w) => SWITCH_FILE.test(String(w).replace(/^-[-\w]*=/, '').split(/[\\/]/).pop());
const progName = (w) => String(w).split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
const JS_RUNNERS = /^(?:node|nodejs|bun|deno|tsx|ts-node)$/;
const CODE_RUNNERS = /^(?:python[\d.]*|py|ruby|perl|php)$/;
const SHELLS = /^(?:bash|sh|zsh|dash|ksh|pwsh|powershell|cmd)$/;
const PKG_RUNNERS = /^(?:npx|bunx|pnpx)$/;
const LAUNCHERS = /^(?:xargs|start-process|saps|start|invoke-expression|iex|invoke-command|icm|parallel)$/;
const PREFIXES = /^(?:sudo|env|time|nohup|command|exec|nice)$/;
// node options whose value is the next word.
const NODE_VALUE = /^(?:-r|--require|--import|--loader|--experimental-loader|--input-type|--env-file|-C|--conditions|--test-name-pattern|--test-skip-pattern|--test-reporter|--test-reporter-destination|--test-concurrency|--test-shard|--watch-path|--title|--inspect-port|--redirect-warnings|--stack-size)$/;
// Inline code that loads the switch or its writer by name, or loads a computed name or starts a program while the
// command names one of them.
const LOADS_NAMED = /\b(?:require|import)\b\s*\(?\s*['"`][^'"`]*sanad-(?:switch|off)|\bfrom\s*['"`][^'"`]*sanad-(?:switch|off)/i;
const LOADS_COMPUTED = /\b(?:require|import)\s*\(\s*(?!['"`])/;
const LAUNCHES = /\b(?:child_process|spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|subprocess|system|Popen|Start-Process|Command)\b/;
const inlineRuns = (code, seg) => LOADS_NAMED.test(code) || (SWITCH_TEXT.test(seg) && (LOADS_COMPUTED.test(code) || LAUNCHES.test(code)));
/** Whether one segment (its words) runs the switch hook or its writer. rec: the segment's record (shell-command.cjs
 *  parseCommand: text, stdin, pipeFrom); tool: Bash or PowerShell. */
function runsSwitch(words, rec, tool, depth = 0) {
  if (depth > 4) return false;
  const seg = String(rec.text || '') + (rec.stdin ? '\n' + rec.stdin : '');
  let i = 0;
  while (i < words.length) {
    const n = progName(words[i]);
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || PREFIXES.test(n)) i++;
    else if (n === 'timeout') i += 2;
    else if (/^[{(@$]+$/.test(words[i])) i++;
    else break;
  }
  const prog = String(words[i] === undefined ? '' : words[i]).replace(/^[{(@$]+/, '');
  if (!prog) return false;
  const name = progName(prog), args = words.slice(i + 1).map(String);
  if (namesSwitch(prog)) return true;                                   // ./hooks/sanad-switch.js run directly
  // A launcher (xargs, Start-Process) that starts an interpreter while the command names the switch.
  const runner = (a) => { const n = progName(a); return JS_RUNNERS.test(n) || CODE_RUNNERS.test(n) || SHELLS.test(n) || namesSwitch(a); };
  if (LAUNCHERS.test(name)) return SWITCH_TEXT.test(seg) && args.some(runner) && !args.some((a) => /^--check$/.test(a));
  if (SHELLS.test(name)) {
    // bash -c "…", pwsh -Command "…", cmd /c "…": the inner command is judged like a typed one (the parser walks it too).
    const k = args.findIndex((a) => /^-[a-z]*c$/.test(a) || /^-c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?$/i.test(a) || /^\/[ck]$/i.test(a));
    return k !== -1 && runsCommand(args.slice(k + 1).join(' '), tool, depth + 1);
  }
  const pkg = PKG_RUNNERS.test(name) ? 0 : (/^(?:npm|pnpm|yarn)$/.test(name) && /^(?:exec|x|dlx)$/.test(args[0] || '')) ? 1 : -1;
  if (pkg !== -1) {
    // npx and the like run the program named next: `npx node <file>` runs the file, `npx prettier --check <file>` does not.
    let j = pkg;
    for (; j < args.length && args[j].startsWith('-'); j++) {
      if (args[j] === '--') { j++; break; }
      if (/^(?:-c|--call)$/.test(args[j])) return runsCommand(args[j + 1] || '', tool, depth + 1);
      if (/^(?:-p|--package)$/.test(args[j])) j++;
    }
    return runsSwitch(args.slice(j), rec, tool, depth + 1);
  }
  if (name === 'yarn' && args[0] === 'node') return runsSwitch(args, rec, tool, depth + 1);
  // Code read from a pipe: the text piped in (a heredoc, echo), or a file a program before the pipe prints
  // (`cat hooks/sanad-switch.js | node`).
  const piped = () => inlineRuns(String(rec.stdin || ''), seg) || (rec.pipeFrom || []).some((p) => SWITCH_TEXT.test(String(p.raw || '')));
  if (CODE_RUNNERS.test(name)) {
    const k = args.findIndex((a) => /^-[ceEr]$/.test(a));
    if (k !== -1) return inlineRuns(args[k + 1] || '', seg);
    return !args.some((a) => !/^(?:-|<|\d?>)/.test(a)) && inlineRuns(String(rec.stdin || ''), seg);
  }
  if (!JS_RUNNERS.test(name)) return false;
  // node: `--check`/`-c` only parses the file. bun and deno: `run <file>` runs it; another subcommand (deno check, fmt,
  // lint; bun build) does not, `test` runs every file it names, `x` is bunx.
  const checkOnly = name === 'node' && args.some((a) => /^(?:--check|-c)$/.test(a));
  let every = false, code = false, first = true, script = false;
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (a === '--test' && !script) { every = true; continue; }          // node --test runs every file it names
    // A redirection and its target; the file sent to its input (`node < hooks/sanad-switch.js`) is the code it runs.
    if (/^(?:\d?>>?|&>)$/.test(a)) { j++; continue; }
    if (/^(?:\d?>|&>)/.test(a)) continue;
    if (a === '<') { if (namesSwitch(args[++j] || '') && !checkOnly) return true; continue; }
    if (/^<(?!<)/.test(a)) { if (namesSwitch(a.slice(1)) && !checkOnly) return true; continue; }
    if (a.startsWith('<<')) continue;
    if (/^(?:-e|--eval|-p|--print)$/.test(a) || /^(?:--eval|--print)=/.test(a)) {
      if (inlineRuns(a.includes('=') ? a.slice(a.indexOf('=') + 1) : (args[++j] || ''), seg)) return true;
      code = true;
      continue;
    }
    if (/^(?:-r|--require|--import|--loader|--experimental-loader)$/.test(a)) { if (namesSwitch(args[++j] || '')) return true; continue; }
    if (/^(?:--require|--import|--loader|--experimental-loader)=/.test(a)) { if (namesSwitch(a)) return true; continue; }
    if (NODE_VALUE.test(a)) { j++; continue; }
    if (a.startsWith('-')) continue;
    if (code) return false;                                             // with inline code, the words after it are its arguments
    if (first && (name === 'bun' || name === 'deno')) {
      first = false;
      if (a === 'run') continue;
      if (a === 'test') { every = true; continue; }
      if (a === 'x') return runsSwitch(args.slice(j + 1), rec, tool, depth + 1);
      if (/^[a-z]+$/.test(a)) return false;
    }
    first = false;
    script = true;
    if (namesSwitch(a)) return !checkOnly;
    // The script itself: the words after it are its own arguments (red-proof.mjs --files hooks/sanad-switch.js …).
    if (!every && /[\\/]|\.(?:[cm]?[jt]s|[jt]sx)$/i.test(a)) return false;
  }
  // No script and no inline code: the interpreter runs what it reads on its input.
  return !script && !code && !checkOnly && piped();
}
/** Whether a command (or the inner command of `bash -c`, `$(…)`) runs the switch hook or its writer. The shared parser
 *  splits it outside quotes, walks nested shells and keeps each part's input (a heredoc, a pipe). */
function runsCommand(cmd, tool, depth = 0) {
  if (depth > 4) return false;
  let recs = null;
  try { recs = require('./lib/shell-command.cjs').parseCommand(cmd, { tool, home: os.homedir(), tmp: os.tmpdir() }); } catch (e) { /* the plain split below */ }
  if (!Array.isArray(recs)) recs = segments(cmd).map((s) => ({ text: s, tokens: (s.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^["']|["']$/g, '')) }));
  for (const rec of recs) {
    const text = String(rec.raw || rec.text || '');
    // A command substitution runs its inside (`cat $(node hooks/sanad-switch.js)`; the parser may cut its last bracket).
    const subs = [...text.matchAll(/\$\(([^()]*)(?:\)|$)|`([^`]*)`/g)].map((m) => m[1] !== undefined ? m[1] : m[2]);
    if (subs.some((s) => runsCommand(s, tool, depth + 1))) return true;
    if (runsSwitch((rec.tokens || []).map(String), rec, tool, depth)) return true;
  }
  return false;
}
/** The command's segments: newlines, `;`, `&&`, `||`, `|` and `&` each end one (2026-12-12, Codex review PR 109 F6: one
 *  read on the first line made the whole command a read, a copy over the record on the next line included). */
const segments = (cmd) => cmd.replace(QUIET_ERRORS, ' ').split(/\r?\n|\r|;|&&|\|\||\||&/).filter((s) => s.trim());
// 2026-12-22 (owner, 1.6.5: "Copy no login, token, credential or env file"): <state>/second-pc-setup keeps the commits whose whole
// history passed the check for secrets (send-check.mjs: <16 hex>-sent.json, and -finds.json beside it), and those are not read
// again before a copy. A commit written there by hand would have gone to the second PC unchecked. So no tool writes, moves or
// deletes anything in that folder: judged by the place each word of the command names, a `cd` before it included, and by the
// name where a variable or inline code hides the place. Reading and a `cd` stay free.
const SENT_NAME = /(?:^|[\\/\s'"`=(])[0-9a-f]{16}-(?:sent|finds)\.json(?![\w.-])|[\\/]state[\\/]+second-pc-setup(?![\w.-])/i;
const SENT_SAID = 'Sanad\'s folder second-pc-setup keeps which commits passed the check for secrets, so they are not read again before they go to the second PC. A commit written there by hand would be sent unchecked, so a tool never writes, moves or deletes anything there; send-check.mjs and second-pc-setup.mjs do it themselves. Reading it with cat or Get-Content is fine.';
const MOVES_IN = /^\s*(?:cd|chdir|pushd|set-location|sl|push-location)(?:\s[^>`]*)?$/i;
const onlyReads = (text) => (PLAIN_READ.test(text) || MOVES_IN.test(text)) && !RUNS_PROGRAM.test(text);
/** A path to compare: its nearest folder that exists by its real path, the rest as given; case-blind on Windows and macOS. */
function placeKey(file) {
  let dir = path.resolve(file), rest = '';
  for (;;) {
    try { dir = fs.realpathSync.native(dir); break; } catch (e) { const up = path.dirname(dir); if (up === dir) break; rest = path.join(path.basename(dir), rest); dir = up; }
  }
  const r = path.join(dir, rest).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' || process.platform === 'darwin' ? r.toLowerCase() : r;
}
const stateFolders = () => { const all = [path.join(os.homedir(), '.claude', 'state')]; try { all.push(path.dirname(require('./lib/sanad-off.cjs').stateFile(process.env))); } catch (e) { /* the default folder still counts */ } return all.map(placeKey); };
const inSentFolder = (file, states) => { const k = placeKey(file); return states.some((s) => k === s + '/second-pc-setup' || k.startsWith(s + '/second-pc-setup/')); };
// 2026-12-22 (review of 1.6.5): the folder could still be written by a path put together from pieces (`node -e`, Python, a
// variable) and by what unpacks or copies into the state folder (tar -C, rsync, unzip -d, robocopy). So the rule is turned
// around: a part that names second-pc-setup, or that is no read and names or works in the state folder itself, is refused.
// Free are a read, a printed or saved text, and a file whose own name goes on (second-pc-setup.mjs); a file beside the
// folder (<state>/other.json) is no matter of this rule.
const SENT_FOLDER = /(?<![\w.-])second-pc-setup(?![\w.-])/i;
const MORE_READS = /^\s*(?:(?:echo|printf|write-output|write-host|test|\[\[?|du|tree|file|realpath|readlink|basename|dirname|diff|cmp|sha\d+sum|md5sum|get-filehash|get-childitem|gci)(?=\s|$)|sed\s+-n\s+(["']?)[\d,$p;]+\1\s|find\s(?!.*\s-(?:exec|execdir|ok|okdir|delete|fprint\w*|fls)\b))[^>;&\n\r`]*$/i;
const GIT_TEXT = /^(?:add|commit|log|show|diff|grep|status|blame|ls-files|push|fetch|tag|branch|switch|check-ignore|rev-parse|cat-file)$/;
const TAKES_NAMES = /^(?:%|foreach-object|foreach|while|read|rm|ri|remove-item|del|rmdir|cp|copy-item|mv|move-item|rename-item|set-content|clear-content|out-file|tee)$/;
// `.claude` and `state` as pieces of one path in code, or the variable that holds the folder; m[1]: the next piece.
const STATE_PIECES = /(?:\.claude["'`]?[\s,+/\\)]+["'`]?state|\bSANAD_STATE_DIR)(?![\w.-])["'`]?[\s,+/\\]*["'`]?([\w.-]*)/gi;
// 2026-12-23 (last read of 1.6.5): the reads above that can write a file by an option. `sed -n 1p -e "w <file>"` and `tree -o
// <file>` wrote the list. sed takes no option behind its lines; tree none with o (output) or R (writes a page per folder);
// file no -C (compiles a file); less no -o, --log-file or `+` (a command of its own); find nothing that runs, deletes or
// writes. Quotes are taken out first; a variable or a `{-o,x}` may be such an option. The other reads have none that writes.
const WRITES_BY = { sed: /\s-/, tree: /\s-(?:-ou|[a-zA-Z]*[oR])/, file: /\s-(?:-co|[a-zA-Z]*C)/, less: /\s(?:-(?:-lo|[a-z]*o)|\+)/i, find: /\s-(?:exec|ok|delete|fprint|fls)/i };
function writesByOption(text) {
  const bare = text.replace(/["'\\`^]/g, '').trim(), m = /^(?:(sed)\s+-n\s+\S+|(tree|file|less|find))(?:\.exe|\.com)?(?=\s|$)/i.exec(bare);
  if (!m) return false;
  const rest = bare.slice(m[0].length).replace(/\$(?:\{HOME\}|HOME|\{env:USERPROFILE\}|env:USERPROFILE)(?!\w)/gi, '');
  return /[${]/.test(rest) || WRITES_BY[(m[1] || m[2]).toLowerCase()].test(rest);
}
/** Whether a shell command may change that folder. */
function touchesSentFolder(cmd, tool, cwd) {
  const free = (s) => (onlyReads(s) || (MORE_READS.test(s) && !RUNS_PROGRAM.test(s))) && !writesByOption(s);
  if (segments(cmd).some((s) => SENT_NAME.test(s) && !free(s))) return true;
  const states = stateFolders(), opts = { cwd, tool, home: os.homedir(), tmp: os.tmpdir() };
  if (!inSentFolder(cwd, states) && !states.includes(placeKey(cwd)) && !/second-pc|SANAD_STATE_DIR/i.test(cmd) && !states.some((s) => cmd.toLowerCase().includes(path.posix.basename(s).toLowerCase()))) return false;
  const { parseCommand, exactCommand, shellPath, wordValues, readBy, inTime } = require('./lib/shell-command.cjs');
  const isHome = (w) => w.replace(/^(?:\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$\{env:USERPROFILE\})(?=[\\/]|$)/i, () => os.homedir());
  // The older reading, and the guards' own (what runs in a substitution, a block or a variable).
  const until = readBy(6000), inState = (p) => inSentFolder(p, states) || states.includes(placeKey(p));
  for (const rec of [...parseCommand(cmd, { ...opts, until }), ...exactCommand(cmd, { ...opts, until }, [])]) {
    inTime(until);
    const text = String(rec.text || '').replace(QUIET_ERRORS, ' ').replace(/^\s*(?:(?:if|elif|while|until|then|do|else|!)\s+)+/, ''), git = rec.git && GIT_TEXT.test(rec.git.sub);
    if (!text.trim() || free(text)) continue;
    const words = (rec.tokens || []).flatMap((w) => [String(w), ...(wordValues(String(w), rec.vars) || [])]);
    const code = JS_RUNNERS.test(rec.program) || CODE_RUNNERS.test(rec.program) ? text + '\n' + (rec.stdin || '') : text;
    if (!git && !(rec.gh && /^(?:pr|issue)$/.test(rec.gh.command)) && (SENT_FOLDER.test(code) || words.some((w) => SENT_FOLDER.test(w)))) return true;
    if (code !== text && [...code.matchAll(STATE_PIECES)].some((m) => !m[1] || /^second/i.test(m[1]))) return true;
    if ((rec.pipeFrom || []).some((f) => SENT_FOLDER.test(f.raw)) && (LAUNCHERS.test(rec.program) || SHELLS.test(rec.program) || TAKES_NAMES.test(rec.program))) return true;
    if (rec.remote) continue;                           // its paths are another machine's
    for (const at of rec.cwd ? [rec.cwd] : [cwd, ...(rec.near || [])]) {
      if (inState(at)) return true;
      // `--directory=<dir>` and `-C<dir>` name a folder too. A mkdir of the state folder changes nothing in it.
      const names = new Set(words.flatMap((w) => [w, w.replace(/^--?[\w-]+=/, ''), w.replace(/^-[Cdo](?=.)/, '')]).map(isHome));
      if ([...names].some((x) => { const p = shellPath(x, at, opts); return p && (rec.program === 'mkdir' ? inSentFolder(p, states) : inState(p)); })) return true;
    }
  }
  return require('./lib/transcript-scan.js').shellWriteTargets(cmd, opts).some((t) => states.includes(placeKey(t.path)) || inSentFolder(t.path, states));
}
/** Whether `file` is the real record: the switch's record in Sanad's state folder, or any other second-pc.json but a
 *  fixture of a repository. 2026-12-12 (Codex review PR 109 F12): the file name alone refused an unrelated fixture of the
 *  same name. 2026-12-12 (CI of PR 109, the test "no guard reads these records"): the F12 fix trusted a task
 *  record the author can write (a second-pc.json written before that record counted as a fixture). A fixture is now told
 *  by git alone: the file lies in a repository's work tree and git does not ignore it. A notes folder is outside every
 *  work tree or ignored there, so its record stays protected; when git cannot answer, the file counts as the record.
 *  2026-12-13 (Codex re-check r2, PR 109 F1): `sanad.mjs start` makes that so: it refuses a notes folder in a work tree
 *  that does not ignore it (unignoredNotes), where this rule would read its record as a fixture. */
function ownerRecordFile(file) {
  const base = path.basename(file).toLowerCase();
  // The folder's real path (links resolved) and the file name; case-blind where the file system is by default.
  // 2026-12-12 (Codex re-check PR 109 N2): macOS volumes are case-insensitive by default, so SANAD-OFF.json there is the
  // record itself; only Linux keeps exact case.
  const key = (p) => {
    let r = path.resolve(p);
    try { r = path.join(fs.realpathSync.native(path.dirname(r)), path.basename(r)); } catch (e) { /* the path as given */ }
    r = r.replace(/\\/g, '/');
    return process.platform === 'win32' || process.platform === 'darwin' ? r.toLowerCase() : r;
  };
  if (base === 'sanad-off.json') {
    const homes = [path.join(os.homedir(), '.claude', 'state', 'sanad-off.json')];
    try { homes.push(require('./lib/sanad-off.cjs').stateFile(process.env)); } catch (e) { /* the default folder still counts */ }
    return homes.some((h) => key(h) === key(file));
  }
  if (base === 'second-pc.json') {
    // The nearest folder that exists (the record's folder may not be made yet).
    let dir = path.dirname(path.resolve(file));
    while (!fs.existsSync(dir)) { const up = path.dirname(dir); if (up === dir) return true; dir = up; }
    const gitIn = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    try { if (gitIn(['rev-parse', '--is-inside-work-tree']).trim() !== 'true') return true; } catch (e) { return true; }
    try { gitIn(['check-ignore', '-q', '--', path.resolve(file)]); return true; } catch (e) { return !(e && e.status === 1); }
  }
  return false;
}
// 2026-12-13 (owner, CI answer, PR 110): "a tool or a file can never set the answer" (git config sanad.suiteInCi). `git
// config` writing it is asked by the push guard (any sanad.* key); a tool writing a repository's own git config file is
// refused here, Sanad on or off: the Edit or Write tool on <git common dir>/config, or on a config.worktree of the
// repository (git rev-parse from the file's folder tells which files those are), or a shell command that is not git and
// names `.git/config` (`.git\config`, or a work tree's config.worktree there) and is not a plain read. The owner edits it
// with `git config` by hand, or through `sanad.mjs ci-answer`, which saves only the owner's own typed yes or no.
const REPO_GIT_CONFIG = /(?:^|[\\/\s'"`=])\.git[\\/]+(?:worktrees[\\/]+[^\\/\s'"`]+[\\/]+)?config(?:\.worktree)?(?![\w.-])/i;
const RUNS_GIT = /^\s*(?:[\w.:~-]*[\\/])?git(?:\.exe)?(?:\s|$)/i;
const REPO_SAID = 'A repository\'s git config holds the owner\'s Sanad settings for it (sanad.*, such as sanad.suiteInCi); a tool never writes the file. The owner sets them with git config, or answers the plan\'s CI question (sanad.mjs ci-answer saves only the owner\'s own typed yes or no). Reading it with cat or git config --get is fine.';
function repoGitConfigFile(file) {
  const base = path.basename(file).toLowerCase();
  if (base !== 'config' && base !== 'config.worktree') return false;
  const key = (p) => {
    let r = path.resolve(p);
    try { r = path.join(fs.realpathSync.native(path.dirname(r)), path.basename(r)); } catch (e) { /* the path as given */ }
    r = r.replace(/\\/g, '/');
    return process.platform === 'win32' || process.platform === 'darwin' ? r.toLowerCase() : r;
  };
  let dir = path.dirname(path.resolve(file));
  while (!fs.existsSync(dir)) { const up = path.dirname(dir); if (up === dir) return false; dir = up; }
  let common = '', own = '';
  try {
    [common, own] = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir'], { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim().split(/\r?\n/);
  } catch (e) {
    // 2026-12-13 (Codex re-check r4, PR 110 F3): git refuses a folder it does not trust (safe.directory, "dubious
    // ownership"), so the lookup failed and the Edit or Write tool could write the config. When git cannot tell, a path
    // that ends in .git/config, .git/config.worktree or .git/worktrees/<name>/config.worktree is refused by its name.
    return /\/\.git\/(?:config|config\.worktree|worktrees\/[^/]+\/config\.worktree)$/.test(key(file));
  }
  const files = [common && path.join(common, 'config'), common && path.join(common, 'config.worktree'), own && path.join(own, 'config.worktree')].filter(Boolean);
  return files.some((f) => key(f) === key(file));
}
{
  const ti = input.tool_input || {};
  const target = String(ti.file_path || ti.notebook_path || '');
  const said = (name) => `${name} is written only by Sanad from the owner's own typed words ("do not use Sanad", "use the second PC for this task"); a tool never writes it. Reading it with cat or Get-Content is fine.`;
  if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/.test(String(input.tool_name || '')) && target
    && ownerRecordFile(path.resolve(input.cwd ? String(input.cwd) : process.cwd(), target)))
    deny(said(path.basename(target)));
  if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/.test(String(input.tool_name || '')) && target
    && repoGitConfigFile(path.resolve(input.cwd ? String(input.cwd) : process.cwd(), target)))
    deny(REPO_SAID);
  const base = input.cwd ? path.resolve(String(input.cwd)) : process.cwd();
  if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/.test(String(input.tool_name || '')) && target && inSentFolder(path.resolve(base, target), stateFolders())) deny(SENT_SAID);
  if (/^(?:Bash|PowerShell)$/.test(String(input.tool_name || ''))) {
    const cmd = String(ti.command || '');
    let changes = false;
    try { changes = touchesSentFolder(cmd, String(input.tool_name), base); } catch (e) { changes = SENT_NAME.test(cmd) || SENT_FOLDER.test(cmd); }   // unsure: refused
    if (changes) deny(SENT_SAID);
    for (const seg of segments(cmd)) {
      const hit = OWNER_RECORD.exec(seg);
      if (hit && (!PLAIN_READ.test(seg) || RUNS_PROGRAM.test(seg))) deny(said(hit[1] + '.json'));
    }
    for (const seg of segments(cmd)) {
      if (REPO_GIT_CONFIG.test(seg) && !RUNS_GIT.test(seg) && (!PLAIN_READ.test(seg) || RUNS_PROGRAM.test(seg))) deny(REPO_SAID);
    }
    let runs = false;
    try { runs = runsCommand(cmd, String(input.tool_name)); } catch (e) { runs = SWITCH_TEXT.test(cmd); }   // unsure: refused, as before
    if (runs)
      deny('The switch "do not use Sanad" is saved only from the prompt the owner types; a tool never runs sanad-switch.js or sanad-off.cjs to save it. Reading or diffing those files is fine.');
  }
}

// 2026-12-11 (owner, PR 1 item 2): "do not use Sanad" (for this session or this project) turns this guard off, and the
// task timer with it. Only the push guard stays on. The switch is read from the owner's own typed words (sanad-off.cjs).
try {
  if (require('./lib/sanad-off.cjs').isOff({ session_id: input.session_id, cwd: input.cwd || process.cwd() }).off) allow();
} catch (e) { /* no switch to read: the guard runs */ }

// The first tool call after a stop ends the task timer's idle wait (lib/timer-idle.cjs).
try { require('./lib/timer-idle.cjs').resume(input); } catch (e) { /* the timer never blocks a tool call */ }
// A code edit while no task timer runs starts one (lib/timer-idle.cjs autoStart, 2026-11-11).
try { require('./lib/timer-idle.cjs').autoStart(input); } catch (e) { /* the timer never blocks a tool call */ }
// A new stage of the task (code, proof, checks, tests, review) marks itself (lib/timer-idle.cjs autoStage).
try { require('./lib/timer-idle.cjs').autoStage(input); } catch (e) { /* the timer never blocks a tool call */ }

// Same folder as checkLockDir() in evidence.mjs.
const LOCK_DIR = process.env.SANAD_CHECK_LOCK_DIR || path.join(os.homedir(), '.claude', 'state', 'check-locks');

// 2026-12-11 (owner, PR 1 item 10): "replace the process start-time lookup (PowerShell, /proc, ps) with a heartbeat. The
// process that holds a lock touches the lock file every few seconds; a lock not touched for 15 seconds is dead. One way on
// all three systems." A lock is alive while its process id is taken and its file was touched in the last 15 s
// (lib/heartbeat.cjs). The look is cheap on every system, so every lock is judged here, before any refusal. A missing
// helper keeps the id check alone.
let alive = (file, pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
try { alive = require('./lib/heartbeat.cjs').alive; } catch (e) { /* the id check alone */ }

function liveLocks() {
  let names;
  try { names = fs.readdirSync(LOCK_DIR).filter((n) => n.endsWith('.json')); } catch (e) { return []; }
  const now = Date.now();
  const out = [];
  for (const name of names) {
    const file = path.join(LOCK_DIR, name);
    let lock;
    try { lock = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { continue; } // being written: skip, never delete
    if (!lock || typeof lock.toplevel !== 'string' || !Number.isInteger(lock.pid) || !(Date.parse(lock.expiresAt) > now) || !alive(file, lock.pid)) {
      try { fs.rmSync(file, { force: true }); } catch (e) { /* the next run retries */ }
      continue;
    }
    out.push({ ...lock, file });
  }
  return out;
}

const locks = liveLocks();
if (!locks.length) allow();

const tool = String(input.tool_name || '');
const toolInput = input.tool_input || {};
const cwd = input.cwd ? path.resolve(String(input.cwd)) : process.cwd();

// Compare paths by their real location, case-blind on Windows.
function real(p) {
  let r = path.resolve(p);
  try { r = fs.realpathSync.native(r); } catch (e) {
    try { r = path.join(fs.realpathSync.native(path.dirname(r)), path.basename(r)); } catch (e2) { /* keep the resolved path */ }
  }
  r = r.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
}
function inside(p, top) { const a = real(p), t = real(top); return a === t || a.startsWith(t + '/'); }

// Ignored paths are outside the tree the check records (it stages with `git add -A`).
function ignored(top, p) {
  try {
    execFileSync('git', ['-C', top, 'check-ignore', '-q', '--', p], { stdio: 'ignore', timeout: 5000, windowsHide: true });
    return true;
  } catch (e) { return false; } // exit 1 = not ignored; an error counts as not ignored
}

const targets = [];
if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
  const p = toolInput.file_path || toolInput.notebook_path;
  if (p) targets.push({ path: path.resolve(cwd, String(p)), shown: String(p) });
} else if (tool === 'Bash' || tool === 'PowerShell') {
  let scan, shell;
  try { scan = require(path.join(__dirname, 'lib', 'transcript-scan.js')); shell = require(path.join(__dirname, 'lib', 'shell-command.cjs')); } catch (e) { allow(); }
  const command = String(toolInput.command || '');
  const opts = { tool, home: os.homedir(), tmp: os.tmpdir() };
  for (const p of scan.shellEditPaths(command)) {
    if (p === '<git>' || p === '<generated>') {
      // A git content change or generated files land in the folder each segment runs in.
      const dirs = new Set([cwd]);
      try { for (const rec of shell.parseCommand(command, { cwd, ...opts })) { const d = (rec.git && rec.git.cwd) || rec.cwd; if (d) dirs.add(d); } } catch (e) { /* the session folder still counts */ }
      for (const d of dirs) targets.push({ path: d, shown: p === '<git>' ? 'a git content change in ' + d : 'generated files in ' + d, folder: true });
      continue;
    }
    const resolved = shell.shellPath(p, cwd, opts);
    if (resolved) targets.push({ path: resolved, shown: p });
  }
  // Any other file the command writes or deletes is in the recorded tree too, unless git ignores it
  // (2026-11-12, audit H14: a note or a spec written during a suite voided the run only at its end).
  try { for (const t of scan.shellWriteTargets(command, { cwd, ...opts })) if (!targets.some((x) => x.path === t.path)) targets.push(t); } catch (e) { /* the targets above still count */ }
}

for (const target of targets) {
  for (const lock of locks) {
    if (!inside(target.path, lock.toplevel)) continue;
    if (!target.folder && ignored(lock.toplevel, target.path)) continue;
    deny('A source-bound check is running on ' + lock.toplevel + ' (started ' + lock.startedAt + ': ' + String(lock.command || '').slice(0, 120) + '). ' +
      'Changing ' + target.shown + ' now changes that tree and voids the whole run. Wait for the check to finish, then make the change; ' +
      'collect other fixes meanwhile and apply them in one batch. If no check is running (its process was killed), the lock is stale: delete ' + lock.file + '.');
  }
}
allow();
