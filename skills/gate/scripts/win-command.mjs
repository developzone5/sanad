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
// This file imports only Node's own modules: red-proof.mjs copies its imports to the test machine (proofScripts).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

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
  const dirs = /[\\/]/.test(word) ? [w.dirname(w.resolve(cwd, word))] : [cwd, ...String(envValue(env, 'PATH') || '').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean)];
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
