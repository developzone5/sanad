// help.mjs — every gate tool a session runs answers --help: what it does, its usage, one real example.
//
// 2026-12-21 (owner, 1.6.5 item 12): "Every tool explains itself. … every script there that a session runs answers --help in
// at most 15 lines (what it does, its usage, one real example), exit 0, reading and writing nothing. One shared helper; one
// test walks every script." In a real task about 12 calls read a tool's source or a rule page only to find its usage.
//
// Each tool calls answerHelp(import.meta.url, <its text>) right after its imports, before any other statement of its own: the
// modules it imports only declare (no state folder, no git, no network when loaded), so a help run reads and writes nothing.
// The text comes from the tool's own header usage lines; `{script}` in it becomes the tool's own path, so the example line
// can be copied as it is.
//
// When: only when the whole argument list is `--help` alone (`red-proof.mjs --help`), or a subcommand word and `--help`
// (`sanad.mjs start --help`). A value is never read as a question: `--words "--help"` (the owner's words) and
// `decide --words --help` run the tool as always. `-h` is not taken: the hooks' scanner counts no command with `--help` in it
// as a check, but `-h` is not on that list, so `red-proof.mjs -h --then-green …` or `note-check.mjs -h --red N1 --test …`
// ending 0 here would read as a passed proof or note run.
// 2026-12-21 (Codex review of 1.6.5, C1): "`h=--help; node note-check.mjs "$h" --red N1 --test x` prints help and earns
// verification credit without testing." The scanner reads the command as typed and sees `$h`, not `--help`; help took
// `--help` first with any words after it and ended 0. Now any word after `--help` runs the tool as before, so a call that
// carries a proof's or a note run's words is never answered with help. One gap was left: words the scanner reads and the
// shell drops (`node red-proof.mjs $h # --then-green`), so the tool gets `--help` alone. Every help text therefore ends
// with HELP_ONLY, a line the scanner already reads as a run that tested nothing (transcript-scan.js NO_TEST_RAN: no credit).
//
// This file imports only Node's own modules and is-main.mjs: raised-run.mjs and win-command.mjs import it, and they are
// copied to the second PC (remote-sync.sh, raisedTools; red-proof.mjs proofScripts).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';

export const MAX_HELP_LINES = 15;   // with the last line below: a tool's own text has at most 14
export const HELP_ONLY = 'Help only: no test ran.';
const SUBCOMMAND = /^[a-z][a-z0-9-]*$/;

/** True when the arguments ask for help: exactly [`--help`], or exactly [<subcommand>, `--help`]. */
export function asksHelp(argv) {
  if (!Array.isArray(argv)) return false;
  if (argv.length === 1) return argv[0] === '--help';
  return argv.length === 2 && argv[1] === '--help' && SUBCOMMAND.test(String(argv[0]));
}

// 2026-12-21 (Codex review of 1.6.5, C15): "An installation under `/work/R&D/` produces a broken shell example. A path
// containing `$&` also corrupts the replacement." Only a space made the path quoted, and String.replace read `$&` in the
// path as "the match". A path of plain characters stays bare; any other goes in single quotes. The path goes in through a
// function, so nothing in it is read as a replacement pattern.
// 2026-12-22 (second read of 1.6.5): "An installation under `C:/Users/O'Brien/` produces an invalid PowerShell example." The
// example is copied into Git Bash or into PowerShell, and `'\''` is Bash's own. A path with an apostrophe (PowerShell reads
// the curly ones as quotes too) goes in double quotes, which both read the same, unless it holds a character that either of
// them reads inside those.
// 2026-12-22 (third read of 1.6.5): "PowerShell still rejects paths containing both an apostrophe and `$`." Such a path is
// written in parts: plain characters bare, apostrophes in double quotes, the rest in single quotes. Both shells join the
// parts into one word, as a full path starts with a plain character. hooks/lib/task-resume.cjs holds the same rule (a hook
// loads no ES module); r165-read3-two-shells.test.mjs keeps the two alike.
const PLAIN_WORD = /^[\w@%+=:.\/-]+$/;
const APOSTROPHE = /['‘’‚‛]/;
const READ_IN_DOUBLE = /[$`"“”„\\!]/;
const PARTS = /['‘’‚‛]+|[^\w@%+=:.\/'‘’‚‛-]+/g;
/** The tool's path as one shell word, the same word in Git Bash and in PowerShell. */
function shellWord(p) {
  if (PLAIN_WORD.test(p)) return p;
  if (!APOSTROPHE.test(p)) return `'${p}'`;
  return READ_IN_DOUBLE.test(p) ? p.replace(PARTS, (part) => (APOSTROPHE.test(part) ? `"${part}"` : `'${part}'`)) : `"${p}"`;
}

/** The help text as printed: `{script}` is the tool's own path (forward slashes, as one shell word); HELP_ONLY ends it. */
export function helpText(metaUrl, text) {
  const word = shellWord(fileURLToPath(metaUrl).replace(/\\/g, '/'));
  return String(text).replace(/\{script\}/g, () => word).replace(/\s+$/, '') + `\n${HELP_ONLY}\n`;
}

/**
 * Prints the tool's help and exits 0 when it is the running script and its arguments ask for help; else does nothing.
 * The arguments are looked at first, so an imported tool or a normal run costs no file lookup. The text is written
 * synchronously before the exit, so a pipe gets all of it.
 */
export function answerHelp(metaUrl, text, argv = process.argv.slice(2)) {
  if (!asksHelp(argv) || !isMain(metaUrl)) return;
  const out = Buffer.from(helpText(metaUrl, text), 'utf8');
  for (let at = 0; at < out.length;) {
    try { at += fs.writeSync(1, out, at, out.length - at); } catch (error) { if (error.code !== 'EAGAIN') throw error; }
  }
  process.exit(0);
}
