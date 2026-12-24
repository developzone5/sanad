// win-command.mjs — how Sanad starts the developer's own test or build command (a program and its arguments, no shell).
//
// 2026-12-12 (owner, PR 110: the npm spawn bug on Windows): red-proof started `npm test` with spawn('npm', [...],
// { shell: false }). On Windows npm, npx, pnpm and yarn are .cmd files; Node starts only .exe and .com files without a
// shell (a bare name ends ENOENT, a .cmd or .bat name EINVAL), so the proof printed "could not run — spawn npm ENOENT".
// On Windows, a command that Node itself would not find as an .exe or .com, and that is a .cmd or .bat file on the
// way Node looks (the run's folder, then PATH, with PATHEXT), runs as `cmd.exe /d /s /c "<line>"`: each word escaped for
// cmd.exe so a space, & | < > ^ % and " stay whole and literal, with Node's own quoting off (windowsVerbatimArguments).
// An .exe or .com, a command that is found nowhere (it still ends as Node's own spawn error), and every other platform
// start exactly as before: the same program, the same arguments, no shell.
// This file imports only Node's own modules and help.mjs (which imports only is-main.mjs): red-proof.mjs copies its imports
// to the test machine (proofScripts), and remote-sync.sh copies them to the second PC with raised-run.mjs (raisedTools).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `win-command.mjs — how Sanad starts the developer's own test or build command: a program and its arguments, no shell.
Usage: node win-command.mjs -- <program> [args...]
  On Windows a .cmd or .bat program runs through cmd.exe with each word escaped; elsewhere the program starts as it is.
Exit: the program's own code; 127 when it could not start.
Example: node {script} -- npm.cmd test`);

// A word cmd.exe, a batch file's own arguments and the program's C runtime all read as it is: nothing to quote or escape
// (= is left out: a batch file splits its arguments at it).
const PLAIN = /^[\w@+:./\\-]+$/;
// The characters cmd.exe gives a meaning to (cross-spawn's list, qntm.org/cmd): each gets a caret.
const META = /[()\][%!^"`<>&|;, *?]/g;
const BATCH = /\.(?:cmd|bat)$/i;

// One variable of a Windows environment, by name in any case (Path or PATH).
function envValue(env, name) {
  const key = Object.keys(env || {}).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/**
 * The file Windows would start for `name` from `cwd` with `env`, or '' when none: first what Node itself finds (an exact
 * name that has an extension, then name.com, then name.exe, folder by folder), then a .bat or .cmd by PATHEXT's order.
 * A name with a folder in it is looked for there only, as Node does. `exists` is the file test (a test gives its own).
 */
export function findWindowsCommand(name, { env = process.env, cwd = process.cwd(), exists = isFile } = {}) {
  const word = String(name || '');
  if (!word) return '';
  const w = path.win32;
  // 2026-12-13 (Codex re-check r2, PR 110 F11): a relative PATH entry (node_modules\.bin) was read from Sanad's own folder,
  // so a child in another folder ended `spawn npm ENOENT` where Windows itself found the file. It is read from the child's
  // folder (`cwd`), as cmd.exe and Node's own lookup read it.
  const dirs = /[\\/]/.test(word) ? [w.dirname(w.resolve(cwd, word))] : [cwd, ...String(envValue(env, 'PATH') || '').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean).map((d) => w.resolve(cwd, d))];
  const base = /[\\/]/.test(word) ? w.basename(word) : word;
  const hasExt = Boolean(w.extname(base));
  for (const dir of dirs) {
    if (hasExt && exists(w.join(dir, base))) return w.join(dir, base);
    for (const ext of ['.com', '.exe']) if (exists(w.join(dir, base + ext))) return w.join(dir, base + ext);
  }
  const exts = String(envValue(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toLowerCase()).filter((e) => BATCH.test(e));
  for (const dir of dirs) for (const ext of exts) if (exists(w.join(dir, base + ext))) return w.join(dir, base + ext);
  return '';
}

/**
 * One argument for `cmd.exe /d /s /c` that runs a .cmd or .bat: quoted for the C runtime (a " and the backslashes
 * before it escaped), then every cmd.exe sign escaped twice, once for the /c line and once for the batch file's own
 * `%*` (cross-spawn's way for a .cmd shim). A plain word stays as it is.
 */
export function cmdArgument(arg) {
  const text = String(arg);
  if (PLAIN.test(text)) return text;
  let quoted = text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1');
  quoted = `"${quoted}"`;
  return quoted.replace(META, '^$&').replace(META, '^$&');
}

/**
 * How to start `argv` (program, then arguments) with no shell: { file, args, verbatim }. Off Windows, or for a program
 * that is not a .cmd or .bat there, `file` and `args` are argv as given and verbatim is false. `resolve` finds the file
 * (a test gives its own); `platform` and `env` are the machine's.
 */
export function commandFor(argv, { platform = process.platform, env = process.env, cwd = process.cwd(), resolve = findWindowsCommand } = {}) {
  const list = (Array.isArray(argv) ? argv : []).map(String);
  const plain = { file: list[0], args: list.slice(1), verbatim: false };
  if (platform !== 'win32' || !list.length) return plain;
  const found = resolve(list[0], { env, cwd });
  if (!found || !BATCH.test(found)) return plain;
  // The file found above, by its full path (cmd.exe then looks for nothing); a path with a space or a sign in quotes.
  const program = PLAIN.test(found) ? found : `"${found}"`;
  const line = [program, ...list.slice(1).map(cmdArgument)].join(' ');
  return { file: envValue(env, 'COMSPEC') || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}

/** spawn(argv[0], argv.slice(1), options) with no shell, through cmd.exe for a .cmd or .bat on Windows (commandFor). */
export function spawnCommand(argv, options = {}) {
  const { file, args, verbatim } = commandFor(argv, { env: options.env || process.env, cwd: options.cwd || process.cwd() });
  return spawn(file, args, { ...options, shell: false, ...(verbatim ? { windowsVerbatimArguments: true } : {}) });
}

// 2026-12-13 (Codex re-check r2, PR 110 F10): a command line Sanad handed to cmd.exe (shell: true) lost its literal signs:
// `--testNamePattern=^orders` arrived as `--testNamePattern=orders`, and "%OS%" as Windows_NT. A line with no shell
// operator (no & | < > outside double quotes) is now cut into the words its program would read (the C runtime's rules)
// and started with no shell; `cd <folder> &&` before it only sets the folder. A line with any other operator, a line
// break, an open quote or a cmd.exe command (F12 below) keeps cmd.exe, as before.

// 2026-12-13 (Codex re-check r2, PR 110 F4): one \" (`"say \"hi\""`) sent the whole line to cmd.exe, so the ^ and "%OS%"
// of its other words changed again. The two readers are now kept apart: cmd.exe's own (every " opens or closes its quotes,
// a backslash means nothing to it) decides whether the line holds an operator, and the C runtime's (2n backslashes and a "
// are n backslashes and a quote mark that opens or closes; 2n+1 are n backslashes and a literal ") cuts the words.

// 2026-12-13 (Codex re-check r2, PR 110 F7): `^orders "12\" monitor" "%OS%"` has an odd count of " for cmd.exe, so the
// whole line went to cmd.exe as written: ^ dropped, "%OS%" expanded. A " cmd.exe leaves open at the end hides no operator
// (everything after it is quoted for cmd.exe), so such a line is now cut into its words too.
// 2026-12-13 (Codex re-check r2, PR 110 F8): inside a quoted part, "" is a literal " for today's C runtime and not for
// older ones (`"say ""hi"""`: say "hi" or say hi). Such a line, like an open quote, is not cut: it goes to cmd.exe as
// written, as before, and lineStop says when cmd.exe would change a word of it (a ^ or a %).

/**
 * How a line with no line break reads: { shell: true } when cmd.exe reads an operator in it (or a line break), { unsure:
 * true } when its words are not certain (an open quote, "" inside quotes, & | < > outside the C runtime's quotes), else
 * { words }.
 */
function readLine(text) {
  const s = String(text ?? '');
  if (/[\r\n]/.test(s)) return { shell: true };
  let cmdQuoted = false;
  for (const ch of s) {
    if (ch === '"') cmdQuoted = !cmdQuoted;
    else if (!cmdQuoted && /[&|<>]/.test(ch)) return { shell: true };
  }
  const out = [];
  let cur = '', has = false, quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') {
      let n = 0;
      while (s[i + n] === '\\') n++;
      if (s[i + n] === '"') {
        cur += '\\'.repeat(Math.floor(n / 2)); has = true;
        // An odd count escapes the quote mark: it is part of the word. An even one leaves it to open or close.
        if (n % 2) { cur += '"'; i += n; } else i += n - 1;
        continue;
      }
      cur += '\\'.repeat(n); has = true; i += n - 1;
      continue;
    }
    if (ch === '"') {
      if (quoted && s[i + 1] === '"') return { unsure: true };
      quoted = !quoted; has = true; continue;
    }
    if (!quoted && /[&|<>]/.test(ch)) return { unsure: true };
    if (!quoted && (ch === ' ' || ch === '\t')) { if (has) out.push(cur); cur = ''; has = false; continue; }
    cur += ch; has = true;
  }
  if (quoted) return { unsure: true };
  if (has) out.push(cur);
  return { words: out };
}

/** The words a Windows program reads from `text` (the C runtime's rules), or null when they are not certain (readLine). */
export function lineWords(text) {
  return readLine(text).words || null;
}

// One leading `cd [/d] <folder> &&` of a line: [, /d, folder, the rest].
const CD_PART = /^cd\s+(\/d\s+)?("[^"&|<>]*"|[^\s"&|<>]+)\s*&&\s*([\s\S]*)$/i;

/**
 * On Windows, a shell line with no operator as { argv, cwd }: its leading `cd <folder> &&` parts give the folder (from
 * `cwd`), the rest its words (lineWords). null off Windows, and for a line cmd.exe must still read (an operator; a cd to
 * another drive without /d, which cmd.exe does not follow).
 */
export function lineCommand(line, { platform = process.platform, cwd = process.cwd() } = {}) {
  if (platform !== 'win32') return null;
  let rest = String(line ?? '').trim();
  let at = cwd;
  for (;;) {
    const m = CD_PART.exec(rest);
    if (!m) break;
    const dir = m[2].replace(/^"(.*)"$/, '$1');
    if (!m[1] && /^[A-Za-z]:/.test(dir) && dir[0].toLowerCase() !== path.win32.resolve(at)[0].toLowerCase()) return null;
    at = path.win32.resolve(at, dir);
    rest = m[3].trim();
  }
  const argv = lineWords(rest);
  return argv && argv.length && !cmdBuiltin(argv[0]) ? { argv, cwd: at } : null;
}

// 2026-12-13 (Codex re-check r2, PR 110 F12): a build line `call node --version` started `call` as a program: spawn call
// ENOENT. A command cmd.exe runs itself (call, echo, set, if, for, cd, ...) has no file to start, so such a line keeps
// cmd.exe, as before. `echo.` and `echo:` are echo too.
const CMD_BUILTINS = new Set(['assoc', 'break', 'call', 'cd', 'chdir', 'cls', 'color', 'copy', 'date', 'del', 'dir', 'echo', 'endlocal', 'erase', 'exit',
  'for', 'ftype', 'goto', 'if', 'md', 'mkdir', 'mklink', 'move', 'path', 'pause', 'popd', 'prompt', 'pushd', 'rd', 'rem', 'ren', 'rename', 'rmdir', 'set',
  'setlocal', 'shift', 'start', 'time', 'title', 'type', 'ver', 'verify', 'vol']);
/** Is `word`, a line's first word, a command cmd.exe runs itself (no program file)? */
export function cmdBuiltin(word) {
  const w = String(word ?? '').toLowerCase().replace(/^@+/, '');
  return CMD_BUILTINS.has(w) || /^echo[.:(]/.test(w);
}

/**
 * 2026-12-13 (Codex re-check r2, PR 110 F5): a named build sent to a Windows test machine went to its cmd.exe as written,
 * so `--testNamePattern=^orders` lost its ^ and "%OS%" became Windows_NT there. A line for cmd.exe there: its leading
 * `cd <folder> &&` parts as written, then, when the rest has no operator and is no cmd.exe command (lineWords,
 * cmdBuiltin), each of its words kept literal (cmdLineWord). Any other line goes as written, as before.
 */
export function cmdShellLine(line) {
  const text = String(line ?? '');
  let rest = text.trim(), head = '';
  for (;;) {
    const m = CD_PART.exec(rest);
    if (!m) break;
    head += rest.slice(0, rest.length - m[3].length);
    rest = m[3].trim();
  }
  const words = lineWords(rest);
  // A word cmdLineWord cannot keep literal (cmdWordUnsure) leaves the line as written; lineStop names it first.
  return words && words.length && !cmdBuiltin(words[0]) && !words.some(cmdWordUnsure) ? head + words.map(cmdLineWord).join(' ') : text;
}

/**
 * 2026-12-13 (Codex re-check r2, PR 110 F7, F8, F9; owner: "simple and safe by default"): the setup stop for a line
 * Sanad would start on Windows with a word it cannot pass literally for certain, or '' when every word goes as meant.
 * A line cmd.exe reads as written (an operator, a cmd.exe command) is as before: ''. A line whose words are not certain
 * (readLine) goes as written, so a ^ or a % in it would change: a stop. `remote`: the line goes to a Windows test
 * machine's cmd.exe word by word (cmdShellLine), where a word with " and a % or a sign cmd.exe reads is not certain
 * (cmdWordUnsure): a stop too. Off Windows: ''.
 */
export function lineStop(line, { platform = process.platform, remote = false } = {}) {
  if (platform !== 'win32') return '';
  let rest = String(line ?? '').trim();
  for (;;) {
    const m = CD_PART.exec(rest);
    if (!m) break;
    rest = m[3].trim();
  }
  const read = readLine(rest);
  if (read.shell) return '';
  if (read.unsure) {
    const word = rest.split(/\s+/).find((w) => /[\^%]/.test(w));
    return word === undefined ? '' : unsureText(word);
  }
  if (!read.words.length || cmdBuiltin(read.words[0])) return '';
  const word = remote ? read.words.find(cmdWordUnsure) : undefined;
  return word === undefined ? '' : unsureText(word);
}

/** The setup stop's words for `word`. */
export function unsureText(word) {
  return `the word \`${word}\` cannot be passed to cmd.exe literally for certain: put the command in a script file and run that file`;
}

/**
 * Is `arg` a word cmdLineWord cannot keep literal through cmd.exe for certain? Its quoted form turns each " into \",
 * and cmd.exe reads every " as a quote mark: a % (F9: `{"label":"100%"}` arrived as 100^%), a sign cmd.exe reads
 * between those quote marks, or an odd count of them (F7: the quotes of every later word flip) breaks it.
 */
export function cmdWordUnsure(arg) {
  const text = String(arg ?? '');
  if (!text.includes('"')) return false;
  if (text.includes('%')) return true;
  let open = false;
  for (const ch of cQuote(text)) {
    if (ch === '"') open = !open;
    else if (!open && /[\^&|<>()]/.test(ch)) return true;
  }
  return open;
}

/**
 * 2026-12-13 (Codex re-check r2, PR 110 F9): a saved build or test line whose program is a repository wrapper (gradlew.bat,
 * mvnw.cmd) went to Git Bash, which does not look in the folder: exit 127. On Windows, a line (lineCommand) whose program
 * names a .bat or .cmd that is found (the folder, then PATH), or a bare name found as a .bat or .cmd in the folder itself
 * (where bash never looks), gives { argv, cwd } for the Windows helper (commandFor). null for every other line: it starts
 * as before. A line with ' $ or ` keeps bash, which reads them.
 */
export function wrapperLine(line, { platform = process.platform, env = process.env, cwd = process.cwd(), resolve = findWindowsCommand } = {}) {
  if (platform !== 'win32' || /['$`]/.test(String(line ?? ''))) return null;
  const lc = lineCommand(line, { platform, cwd });
  if (!lc) return null;
  const first = lc.argv[0];
  const found = resolve(first, { env, cwd: lc.cwd });
  if (!found || !BATCH.test(found)) return null;
  const here = !/[\\/]/.test(first) && path.win32.dirname(found).toLowerCase() === path.win32.resolve(lc.cwd).toLowerCase();
  return BATCH.test(first) || here ? lc : null;
}

/**
 * One word of a line that cmd.exe reads and passes on (the test machine's shell on a Windows clone): as before (in double
 * quotes when it holds a space or a sign), and a word with % keeps it literal: each part between the % signs in quotes,
 * joined by ^% outside them, so cmd.exe expands no variable and the program joins the parts back into one word.
 */
export function cmdLineWord(arg) {
  const text = String(arg);
  if (text.includes('%')) return text.split('%').map(cQuote).join('^%');
  // 2026-12-13 (Codex re-check r2, PR 110 F5): the backslashes before a " or at the end are doubled here too, so a word
  // such as `C:\My Tests\` reaches the program whole (cmdShellLine passes such words on), and an empty word stays one ("").
  return text === '' || /[\s"&|<>^()]/.test(text) ? cQuote(text) : text;
}

/** `s` in double quotes for the C runtime: each " and the backslashes before it, and the backslashes at the end, escaped. */
function cQuote(s) {
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
}

// `node win-command.mjs -- <program> [args...]`: starts the program as spawnCommand does, in this folder, and exits with
// its code (127: it could not start). The printed direct test step of a .bat or .cmd program runs through it (steps.mjs).
function runAsScript() {
  if (!process.argv[1]) return false;
  const real = (p) => { try { return fs.realpathSync.native(path.resolve(p)); } catch { return path.resolve(p); } };
  const a = real(process.argv[1]), b = real(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
if (runAsScript()) {
  const [dash, ...rest] = process.argv.slice(2);
  if (dash !== '--' || !rest.length) { process.stderr.write('usage: node win-command.mjs -- <program> [args...]\n'); process.exit(2); }
  let child;
  try { child = spawnCommand(rest, { stdio: 'inherit', windowsHide: true }); } catch (e) { process.stderr.write(`win-command: could not start ${rest[0]} (${e.code || e.message})\n`); process.exit(127); }
  child.on('error', (e) => { process.stderr.write(`win-command: could not start ${rest[0]} (${e.code || e.message})\n`); process.exitCode = 127; });
  child.on('close', (code) => { if (process.exitCode !== 127) process.exitCode = code === null ? 1 : code; });
}
