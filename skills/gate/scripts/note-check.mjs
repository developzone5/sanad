#!/usr/bin/env node
// note-check.mjs — each review note is checked against the code before the author acts on it.
//
// 2026-11-17: a reviewer note that is wrong costs a full fix round: the code, its proof, a second review. Nobody
// tried to disprove a note before the author built its fix. Here one read-only agent opens the code each note
// names and answers CONFIRMED, REFUTED or UNSURE, with the file and line. Rule 5 still holds: the author never
// closes a note alone. A refuted note is not closed here: it goes to the user with the evidence, on the end list
// (2026-12-12, D5: never asked in the middle of the task), and no fix is built for it meanwhile.
//
// 2026-11-17 (an independent check of this script, each case run on a real input): an answer written for an
// older brief was recorded against the brief on disk, by K number alone, so a note the agent never opened came
// out REFUTED with another note's evidence; a note longer than the hooks' cut reached the agent without the file
// it names; REFUTED was accepted on twelve dots; an empty or UTF-16 report read as a clean one. So every brief
// carries an id the answer must repeat, a new brief removes the last check's files, a cut note is given in
// full, REFUTED needs a file and line, and a report that cannot be read is refused by name.
//
//   node note-check.mjs --brief --notes <dir> --reports <file1,file2,...> [--repo <path>]
//       Reads each reviewer report and takes its notes with the hooks' own parser (reportNotes in
//       hooks/lib/transcript-scan.js: the lines of the report's NOTES block, 2026-11-30), so the notes here are the
//       notes the hooks read. A note with
//       the same text in two reports is listed once. Writes <notes>/note-check-brief.md: the brief's id (a short
//       hash of the repo and the note lines), the repo when given, fixed instructions, the line the answer must
//       start with (`BRIEF <id>`), then `K<n> · <kind> · from <report file name> · <note text>` per note. The
//       hooks' parser cuts a long note (at 300 characters today): such a note gets a second, indented line with
//       its whole text from the report. Prints the one launch line for the Agent tool (note-checker, a
//       read-only seat; never a reviewer prompt, which the hooks would count as a finished review); its prompt
//       names the brief only. Then a THEN line with the --record command; a path with a space is in quotes.
//       A new brief starts a new check: the last one's note-check-report.md and note-check.md are removed, and
//       a REMOVED line names them. No note in any report: prints `NOTE CHECK: no note to check`, writes no brief
//       and removes the old one. A report that is empty or not plain text (it holds a NUL character: UTF-16
//       saved without its byte order mark) is refused, never read as a clean report. An empty --repo is refused.
//       A file name with a comma cannot be listed.
//   node note-check.mjs --record <report file> --notes <dir>
//       Reads the agent's answer: the line `BRIEF <id>`, then one line per note: `CONFIRMED K<n> — <evidence>`,
//       `REFUTED K<n> — <evidence>` or `UNSURE K<n> — <what could not be checked>`. An answer without the id
//       line, or with the id of another brief, is refused: its K numbers are not these notes. List marks, bold,
//       backticks, "K 3" and a - or : separator are read too; the last line for a note wins; the instruction
//       quoted back, with its placeholders, is no answer. Writes <notes>/note-check.md: `K<n> · <verdict> ·
//       <kind> · <note text> — <evidence>` per note of the brief. A note with no answer is `UNSURE (no verdict)`.
//       REFUTED counts only with a file and line in its evidence (`src/a.ts:12`) and 12 characters of it or
//       more; otherwise the note is `UNSURE (refuted without evidence)`: no note is set aside on a bare word.
//       Prints the totals, then `FOR THE END LIST: K<n> · <note text> — refuted: <evidence>` per
//       refuted note (2026-12-12, D5: nothing is asked in the middle of the task), then
//       one line that says K numbers are not the hooks' NOTE numbers. A report with no verdict line for a note
//       of the brief is refused: the check did not run.
//       2026-11-18 (scoped staleness): --brief also writes <notes>/note-check-files.json (path -> short hash of every
//       file of the repository, not in the brief text) and numbers its run in <notes>/note-check-generation.json and
//       a `Generation: <N>` line of the brief (the answer may write `BRIEF <id> g<N>`). --record no longer refuses
//       the answer when some code changed: a REFUTED note stands only when every file its line and its evidence name
//       is unchanged since the brief (a file new, gone or unreadable counts as changed); otherwise it is `UNSURE (the
//       code it cites changed: check again)`, a `CHANGED SINCE THE BRIEF:` line names it, and it gets no author line.
//       An answer for an older generation than the newest recorded (or than the brief on disk) is refused.
//   node note-check.mjs --red N8 --test "<the title of the note's test>" [--test ...] --notes <dir> [--side <name>] [--local]
//       2026-12-07 (owner, speed part 2 tasks 1 and 3; test 9 problems 6 and 8): the red run of a note's test, through
//       the proof tool and never by hand. After the note's test and fix are written, it runs red-proof.mjs with --old
//       <the newest review pin's commit: the code the reviewer read> --files <the files changed since it, tests left out>
//       --then-green, in red-proof's own copies: the work folder is never touched, so nothing is stashed or reverted.
//       The test command and folder are the task's (task.json; --side names one of several, else each side is tried).
//       Its own test named (--test, its whole title, with or without its groups): the run counts only when
//       a named test is among the tests the proof tool counted red on the reviewed code (review round 1: another note's test,
//       or a build that does not compile, proves nothing for this note). RED and GREEN: the note is saved in
//       <notes>/note-red.json for that review round, and --brief leaves it out. Not red: an earlier run of the note on that
//       pin is removed, and the note stays in the note check. Exit 0 red and green, 1 not, 2 usage. The log is <notes>/note-red-N<n>.log
//       (<notes>/note-red-N<n>-pr<k>.log on PR k of a split task).
//   node note-check.mjs --red N8 --test "<its test>" --red N9 --test "<its test>" [--test ...] ... --notes <dir> [--local]
//       2026-12-22 (owner, 1.6.5): several notes in one call, "one old-code run and one green run per side". Each --test
//       belongs to the --red before it. Each note is judged alone by the rules above, and has its own record and log.
//       --red N8@<side> runs that note's test on that side only (--side is for one note). With no side named, a side runs
//       only for the notes no earlier side proved. A call that cannot be read (a --test before the first --red, a note with
//       no title, a note given twice, an unknown side) is refused before any run. Exit 0 only when every note is proved.
//       One note or several: when the review pin or a file of the work tree changes while it runs, no note is credited.
// Exit 0: written, or no note to check. 2: usage error, a missing or unreadable file, the hooks' parser cannot
// be loaded, an answer for another brief, a report with no verdict.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain, runMain } from './is-main.mjs';
import { roleModel, taskEngine, codexLaunch, ROLES } from './models.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `note-check.mjs — each review note is checked against the code, by a read-only agent, before the author acts on it.
Usage: node note-check.mjs --brief --notes <dir> --reports <file1,file2,...> [--repo <path>]   writes the brief, prints the agent's launch line
       node note-check.mjs --record <report file> --notes <dir>   reads the agent's answer (BRIEF <id>, then one verdict per note)
       node note-check.mjs --red N8 --test "<the title of the note's test>" [--test ...] --notes <dir> [--side <name>] [--local]
            the red run of one note's test through red-proof.mjs on the reviewed code; exit 0 red and green, 1 not
       node note-check.mjs --red N8 --test "<its test>" --red N9@<side> --test "<its test>" --notes <dir> [--local]
            the same for several notes in one run per side: each --test belongs to the --red before it; exit 0 when all are proved
Exit 0: written, or no note to check. 2: usage error, a missing or unreadable file, an answer for another brief.
Example: node {script} --brief --notes /work/notes/shop-142 --reports /work/notes/shop-142/review-a.md,/work/notes/shop-142/review-b.md --repo /work/shop`);

// 2026-11-18 (audit 3): the brief id binds the code state, with the same code-tree fingerprint the proof record uses
// (proof-record.mjs: the working tree as git sees it, prose left out). Loaded once and not copied. An install that
// lacks the module still loads this script (the hooks' parser is checked first, with its own message); a brief
// that needs the fingerprint then says what is missing.
let proof = null, proofError = '';
try { proof = await import('./proof-record.mjs'); } catch (error) { proofError = String(error && error.message).split('\n')[0]; }
// 2026-12-16 (Codex review PR 113, family 24): the split's one reader (split.mjs readSplit), for newestPin. split.mjs has no
// top-level await and loads nothing that loads this file, so this wait always ends. Missing: newestPin says so by name.
let splitTool = null, splitError = '';
try { splitTool = await import('./split.mjs'); } catch (error) { splitError = String(error && error.message).split('\n')[0]; }

const here = path.dirname(fileURLToPath(import.meta.url));
const MIN_EVIDENCE = 12;
// REFUTED sets a note aside, so its evidence must point into the code: a file name and its line ("src/a.ts:12";
// bold or backticks may close the name before the colon). Twelve dots or "it is not true." point nowhere.
const FILE_LINE = /\w\.\w+[`*_"']*:\d+/;
// One line of the answer is read up to here: the verdict pattern backtracks, and a line of 40 000 spaces took
// 7.7 s. No answer line of an agent is this long.
const MAX_ROW = 2000;
export const BRIEF = 'note-check-brief.md';
export const LIST = 'note-check.md';
export const REPORT = 'note-check-report.md';
// 2026-11-18 (scoped staleness), both in the notes folder and neither in the brief text: FILES holds the fingerprint of
// every file of the repository at --brief (path -> short hash), which --record reads to see which cited file changed;
// GENERATION holds the counter of the --brief runs and the newest generation recorded.
export const FILES = 'note-check-files.json';
export const GENERATION = 'note-check-generation.json';
// 2026-11-18: why a REFUTED answer was set aside when nothing shows the cited files unchanged.
export const UNBOUND_LABEL = 'UNSURE (the code is not bound to a repository: run --brief again with --repo <the git repository>)';
export const NO_FILE_LABEL = 'UNSURE (no file it cites is in the repository: nothing shows the cited code unchanged)';
// 2026-11-18 (repair 3): a cited file with a line is outside the repository, or the repository does not track it and no
// fingerprint of it exists: its code is not shown unchanged.
export const UNSHOWN_FILE_LABEL = 'UNSURE (a file it cites is not tracked by this repository or lies outside it: nothing shows that code unchanged)';
export const CHANGED_LABEL ='UNSURE (the code it cites changed: check again)';
// The hooks' note parser, from this scripts folder. One parser: a second one here would drift from the hooks,
// and a note the hooks count would be missing from the check (or the other way round).
export const PARSER = '../../../hooks/lib/transcript-scan.js';
export const INSTRUCTIONS = "Before any fix. Each K line below is one note from a code review. Try to DISPROVE each note from the code: open the file and line the note names, and what calls it, and look for what makes the claim false (a guard, a caller that never sends that input, a test that already covers it). Answer with the BRIEF line given below first, then one line per note, and nothing else: 'CONFIRMED K<n> — <file:line and the input that shows it>', 'REFUTED K<n> — <file:line that makes the claim false>' or 'UNSURE K<n> — <what could not be checked>'. A note you cannot disprove with a file and line is CONFIRMED or UNSURE, never REFUTED. Read-only; do not edit.";
// The line that names the brief an answer was written for. K numbers start at 1 in every brief, so the number
// alone does not say which note an answer line is about.
// 2026-11-18 (scoped staleness): a brief also carries its generation, so an answer saved for an older run of the same
// notes over the same code (the same id) is told apart: `BRIEF <id> g<N>`. An answer that drops the g part is read as
// the answer of the brief on disk.
export const idLine = (id, generation = 0) => 'BRIEF ' + id + (generation ? ' g' + generation : '');
// A checking seat, never a review: a prompt that starts "You are the independent reviewer" is counted by the
// stop and push hooks as a finished review, so this check could have stood in for the review of the fix.
export const PROMPT_START = 'Seat: Note check, before any fix.';
// A K brief: its answer is "REFUTED K1", and the guards read that as NOTE 1, which is another note. So this prompt
// is not the note check seat to them: a K answer never makes a NOTE number refutable.
// 2026-11-19: K numbers are only for a call with no session log of these notes. With the log of these notes the
// brief always uses the guards' NOTE numbers (see writeBrief).
export const PROMPT_START_K = 'Check each K note, before any fix.';
// 2026-11-19: the old text said "ask the user about them together". With the guards' numbers that is stale since the
// note check may refute (2026-11-17): a refuted note is closed by its own refuted line, and only a Question goes to
// the user (a refuted Blocker too until 2026-12-07). With K numbers the guards do not take the check as a refutation, so the user is still
// asked: now, when the answer arrives, not later with other questions.
export const REFUTED_RULE = "Refuted notes are not fixed: a note the note check refuted is closed by its own line `NOTE <n>: refuted — <this evidence>`, a Blocker too (never a Question or a note that asks the user: the user's words close those, rule 5). The ship brief lists every refuted note.";
// 2026-12-12 (PR 2 item 5, D5: "no question in the middle of a task"): with K numbers a refuted note is no longer asked
// now. The safe default is no fix; the author records it with this evidence as the builder's decision and goes on, and
// the end list carries it, where the user's words close it (rule 5).
export const REFUTED_RULE_K = 'Refuted notes are not fixed and not asked now: record each one with this evidence as your decision (notes.mjs decide --kind mine --words "K<n> refuted: no fix" --why "<the evidence>") and go on; it goes on the end list, where the user\'s words close it (rule 5).';
const refutedRule = (rows) => (rows.length && rows.every((r) => r.guard) ? REFUTED_RULE : REFUTED_RULE_K);
// The mark of a --record line for the user (a Question, a refuted note): it waits for the end list, never asked mid-task (D5).
export const END_LIST_MARK = 'FOR THE END LIST: ';
// The hooks number notes their own way (see collectNotes): an author who writes "NOTE 2: …" for K2 names another note.
export const K_RULE = 'K numbers belong to this brief, not to NOTE numbers: close each note under its own NOTE <n>, found by its text.';

class UsageError extends Error {}
const usage = (message) => new UsageError(message);
const slash = (p) => String(p).replace(/\\/g, '/');
// A path in a printed command: in quotes when it holds a space, or the command does not run as printed (as evidence.mjs).
const quote = (p) => (/\s/.test(p) ? `"${p}"` : p);
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

// A report saved from PowerShell 5.1 can be UTF-16 or start with a byte order mark: both read as plain text,
// or no note and no verdict would be found in it. The same reading as siblings.mjs; copied, not imported,
// because that module loads the whole proof chain, which this small tool does not need.
export function readText(file) {
  const buf = fs.readFileSync(file);
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  const text = buf.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// A report this script cannot read is not a clean report: an empty file, or UTF-16 saved without its byte order
// mark (every second character a NUL), gave "no note to check" with exit 0. Refused, with the file's name.
export function readReport(file) {
  const text = readText(file);
  if (!text.trim()) throw usage(`${file} is empty: save the report there again`);
  if (text.includes('\0')) throw usage(`${file} is not plain text (it holds a NUL character: UTF-16 saved without its byte order mark?): save it again as UTF-8`);
  return text;
}

// The hooks' scanner module. An install without hooks has none: a usage error that names the file.
export function loadScan(file = PARSER) {
  const where = slash(path.resolve(here, file));
  let scan;
  try { scan = createRequire(import.meta.url)(file); }
  catch (error) { throw usage(`the hooks' note parser cannot be loaded: ${where} (${String(error && error.message).split('\n')[0]}). This check reads notes the way the hooks do: install the hooks folder next to the skills folder.`); }
  if (!scan || typeof scan.reportNotes !== 'function') throw usage(`the hooks' note parser has no reportNotes: ${where}. Install the hooks of the same release as this script.`);
  return scan;
}
// reportNotes of the hooks.
export function loadReportNotes(file = PARSER) { return loadScan(file).reportNotes; }

// The session transcript whose open notes carry the guards' own numbers: the file given, else the newest .jsonl
// of the repo's project folder (the slug is the absolute repo path with every non-alphanumeric character replaced
// by "-"; SANAD_PROJECTS_DIR replaces <home>/.claude/projects). '' when none is found: the K numbering then stands.
export function transcriptCandidates(repo) {
  const root = process.env.SANAD_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
  const slug = (p) => path.resolve(p).replace(/[^A-Za-z0-9]/g, '-');
  const folder = path.join(root, slug(repo));
  const siblings = siblingFolders(repo, root, slug, folder);
  // 2026-11-19: when the host names this session (CLAUDE_CODE_SESSION_ID) and its log is there, it is the only
  // candidate: the newest file can be another session on the same repository, with other numbers.
  // 2026-11-20: the log is looked for in the task's folder AND in every sibling work tree's folder.
  const own = String(process.env.CLAUDE_CODE_SESSION_ID || '').replace(/[^\w.-]/g, '');
  if (own) {
    for (const dir of [folder, ...siblings]) {
      const file = path.join(dir, own + '.jsonl');
      if (isFile(file)) return [file];
    }
  }
  let names = null;
  try { names = fs.readdirSync(folder).filter((n) => /\.jsonl$/i.test(n)); } catch { names = null; }
  const first = names ? newestFirst(names.map((n) => path.join(folder, n))) : [];
  return [...first, ...siblingTranscripts(repo, siblings)];
}
const newestFirst = (files) => files.map((file) => { let at = 0; try { at = fs.statSync(file).mtimeMs; } catch { /* gone */ } return { file, at }; }).sort((a, b) => b.at - a.at).map((x) => x.file);
// 2026-11-20: sessions often run in one work tree while the task's code is in another work tree of the same repository.
// The project folders of the other work trees. Any git failure gives none.
function siblingFolders(repo, root, slug, ownFolder) {
  let listing;
  try { listing = execFileSync('git', ['-C', path.resolve(repo), 'worktree', 'list', '--porcelain'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }); } catch { return []; }
  const seen = new Set([ownFolder.toLowerCase()]);
  const out = [];
  for (const line of listing.split(/\r?\n/)) {
    if (!line.startsWith('worktree ')) continue;
    const dir = path.join(root, slug(line.slice('worktree '.length).trim()));
    if (seen.has(dir.toLowerCase())) continue;
    seen.add(dir.toLowerCase());
    out.push(dir);
  }
  return out;
}
// The logs of the other work trees are added after the repository's own logs, newest first, and only those that
// mention the task's repository path (any other log is another task's session).
function siblingTranscripts(repo, folders) {
  const found = [];
  const needles = pathNeedles(repo);
  for (const dir of folders) {
    let names;
    try { names = fs.readdirSync(dir).filter((n) => /\.jsonl$/i.test(n)); } catch { continue; }
    for (const n of names) found.push(path.join(dir, n));
  }
  return newestFirst(found).filter((file) => fileMentions(file, needles));
}
// The repository path in the three spellings a log can hold it, lower case, as latin1 text (one byte per character).
function pathNeedles(repo) {
  const p = path.resolve(repo).replace(/[\\/]+$/, '');
  const fwd = p.replace(/\\/g, '/');
  const back = p.replace(/\//g, '\\');
  return [...new Set([fwd, back, back.replace(/\\/g, '\\\\')])].map((x) => Buffer.from(x, 'utf8').toString('latin1').toLowerCase());
}
// A path mention counts only when the next character is not a letter, digit, "-", "_" or "." (a quote, a slash,
// a backslash, a space or the end). So ".../Larkspur" does not match ".../Larkspur-other". Bytes above 127 count as letters.
const PATH_CONTINUES = { test: (c) => /[a-z0-9_.-]/.test(c) || c.charCodeAt(0) > 127 };
function mentionIn(text, needles, atEnd) {
  for (const x of needles) {
    for (let i = text.indexOf(x); i !== -1; i = text.indexOf(x, i + 1)) {
      const end = i + x.length;
      if (end >= text.length) { if (atEnd) return { hit: true }; return { hit: false, from: i }; }
      if (!PATH_CONTINUES.test(text[end])) return { hit: true };
    }
  }
  return { hit: false };
}
// True at the first chunk that holds one of the needles. 1 MB chunks, overlapped so a hit across a cut is found
// (a hit at the very end of a chunk waits for the next character).
function fileMentions(file, needles) {
  const CHUNK = 1024 * 1024, keep = Math.max(...needles.map((x) => x.length));
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(CHUNK);
    let tail = '';
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, null);
      const atEnd = n <= 0;
      const text = tail + (atEnd ? '' : buf.toString('latin1', 0, n).toLowerCase());
      if (mentionIn(text, needles, atEnd).hit) return true;
      if (atEnd) return false;
      tail = text.slice(-keep);
    }
  } catch { return false; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ } }
}
// 2026-11-20: the Codex CLI keeps its sessions in <codex home>/sessions/<year>/<month>/<day>/rollout-<time>-<id>.jsonl
// (SANAD_CODEX_DIR replaces <home>/.codex). Line shapes seen on this PC:
//   first line   { type: 'session_meta', payload: { cwd, source, ... } }   source is a string for a user session, an object for a helper agent's
//   newer files  { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text }] } } }
//   older files  { type: 'event_msg', payload: { type: 'user_message', message: '<text>' } }
// Only those two line kinds are the owner's own typed messages. A response_item with role 'user' is not: it also holds
// the injected instructions. Helper agents' sessions are skipped: their "user" is the parent agent.
const sameFolder = (a, b) => String(a).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === String(b).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
function codexFiles(dir) {
  const out = [];
  const list = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
  for (const y of list(dir).filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse())
    for (const m of list(path.join(dir, y)).filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse())
      for (const d of list(path.join(dir, y, m)).filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse())
        for (const f of list(path.join(dir, y, m, d)).filter((e) => e.isFile() && /\.jsonl$/i.test(e.name)).map((e) => e.name).sort().reverse()) out.push(path.join(dir, y, m, d, f));
  return out;
}
// The working folder and the kind of the session, from the first line only (cheap: the first chunk of the file).
function codexMeta(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16384);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, n).toString('utf8');
    const cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(head);
    const helper = /"source":\{/.test(head);
    return cwd ? { cwd: JSON.parse('"' + cwd[1] + '"'), helper } : null;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ } }
}
const MAX_CODEX_FILES = 300;
// The newest Codex session of this repository: its file, or ''.
export function codexSession(repo) {
  const dir = path.join(process.env.SANAD_CODEX_DIR || path.join(os.homedir(), '.codex'), 'sessions');
  for (const file of codexFiles(dir).slice(0, MAX_CODEX_FILES)) {
    const meta = codexMeta(file);
    if (meta && !meta.helper && sameFolder(meta.cwd, path.resolve(repo))) return file;
  }
  return '';
}
// The owner's typed messages of that session, in order. [] when there is none.
export function codexUserMessages(repo) {
  const file = codexSession(repo);
  if (!file) return [];
  const out = [];
  let rows; try { rows = fs.readFileSync(file, 'utf8').split('\n'); } catch { return []; }
  for (const row of rows) {
    if (!row.trim()) continue;
    let o; try { o = JSON.parse(row); } catch { continue; }
    const p = o && o.type === 'event_msg' && o.payload;
    if (!p) continue;
    if (p.type === 'user_message' && typeof p.message === 'string') out.push(p.message);
    else if (p.type === 'item_completed' && p.item && p.item.type === 'UserMessage' && Array.isArray(p.item.content)) {
      const text = p.item.content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
      if (text) out.push(text);
    }
  }
  return out;
}

export function findTranscript({ transcript, repo }) {
  if (transcript !== undefined) {
    if (!isFile(transcript)) throw usage('no such transcript: ' + transcript);
    return transcript;
  }
  return repo === undefined ? '' : transcriptCandidates(repo)[0] || '';
}

// A session found by --repo is used only when it is the session of these reports: every note of the reports is
// one of its notes (open or closed). The newest file of a project folder can be another session, and its numbers
// are not the numbers the guards of the author's session use (2026-11-17, second check). The 20 newest are looked at.
const MAX_SESSIONS = 20;
export function sessionHolds(file, scan, reportList) {
  if (!reportList.length || typeof scan.scanTranscript !== 'function') return false;
  const seen = new Set(((scan.scanTranscript(file) || {}).reviewNotes || []).map((n) => oneLine(n.text)));
  return reportList.every((k) => seen.has(oneLine(k.text)));
}

// The notes the hooks count as open in a transcript, with their own NOTE numbers: { n, kind, text, guard: true }.
export function guardNotes(transcript, scan) {
  if (typeof scan.scanTranscript !== 'function') throw usage("the hooks' scanner has no scanTranscript: install the hooks of the same release as this script.");
  const res = scan.scanTranscript(transcript) || {};
  return (res.openReviewNotes || []).map((n) => ({ n: n.n, kind: n.kind, text: oneLine(n.text), guard: true, ...(n.asks ? { asks: true } : {}) }));
}

// The notes of the reports, in order: { n, kind, from, text }, plus { cut, whole } for a note the hooks cut (cut: the
// length shown; whole: its uncut text from the hooks' own wholeNotes, '' when not given). A note whose text is already
// on the list (the same finding in two reports) is not listed again, so the agent checks it once. The hooks number
// notes their own way: the same finding from two reviewer runs is two NOTE numbers there, and NOTE numbers go on from
// round to round while K starts at 1 in every brief. So a K number is never a NOTE number (K_RULE says it to the author).
// 2026-11-30 (owner, light path B task 1): a note is one line of the report's NOTES block, so its whole text is that
// line, read by the hooks (wholeNotes); the old search for the lines of a cut note is gone.
export function collectNotes(files, reportNotes, wholeNotes = null) {
  const list = [];
  for (const file of files) {
    const report = readReport(file);
    const wholes = typeof wholeNotes === 'function' ? wholeNotes(report) : [];
    for (const [index, found] of reportNotes(report).entries()) {
      if (list.some((k) => k.text === found.text)) continue;
      const note = { n: list.length + 1, kind: found.kind, from: path.basename(file), text: found.text, ...(found.asks ? { asks: true } : {}) };
      const whole = oneLine(wholes[index] || '');
      if (whole && whole !== oneLine(found.text)) Object.assign(note, { cut: found.text.length, whole });
      list.push(note);
    }
  }
  return list;
}

export const tag = (k) => (k.guard ? 'NOTE ' : 'K') + k.n;

// 2026-11-19 (groups): the file and line a note names ("src/save.ts:12"), '' when it names none. Day 2 had 27 notes
// about 13 problems: notes that name the same place are shown as one group, and each keeps its own number and text.
export const PLACE = /((?:[A-Za-z]:)?[\w@.\-\/\\]+\.[A-Za-z]\w{0,9})[`*_"']*:(\d+)/;
export function placeOf(text) {
  const m = PLACE.exec(String(text || ''));
  return m ? slash(m[1]).replace(/^(?:\.\/)+/, '') + ':' + m[2] : '';
}
// The groups of a list of notes ({ n, text }): two or more notes with the same place (no case), numbered G1.. by
// their first note: [{ id, place, notes: [n] }]. A group hides nothing: it only names note numbers.
export function placeGroups(notes) {
  const byPlace = new Map();
  for (const k of notes) {
    const place = placeOf(k.text);
    if (!place) continue;
    const key = place.toLowerCase();
    if (!byPlace.has(key)) byPlace.set(key, { place, notes: [] });
    byPlace.get(key).notes.push(k.n);
  }
  return [...byPlace.values()].filter((g) => g.notes.length > 1).map((g, i) => ({ id: 'G' + (i + 1), place: g.place, notes: g.notes }));
}
export const GROUP_RULE = 'Notes that name the same file and line are one group. They can be one finding or different ones: read every text, and answer one line per note number. You may split a group: two notes of it can get different verdicts.';
export const groupLine = (g, guard) => `${g.id} · ${g.place} · ${g.notes.map((n) => (guard ? 'NOTE ' : 'K') + n).join(', ')}`;
// asks (2026-11-18): a Gap or Bug line that asks the user to decide is marked on its line, so --record treats it as a Question.
export const ASKS_MARK = ' (asks the user)';
const kindText = (k) => k.kind + (k.asks && !/^Question$/i.test(k.kind) ? ASKS_MARK : '');   // a Question needs no mark
export const briefLine = (k) => (k.guard ? `NOTE ${k.n} · ${kindText(k)} · ${k.text}` : `K${k.n} · ${kindText(k)} · from ${k.from} · ${k.text}`);
// Under the K line of a cut note. Indented, so it is no K line: the K line keeps the text the hooks show.
export const wholeLine = (k) => (k.whole
  ? `    ${tag(k)} in full (the ${k.guard ? 'line above' : 'K line'} is cut at ${k.cut} characters): ${k.whole}`
  : `    ${tag(k)} is cut at ${k.cut} characters, and its other lines were not found in ${k.from || 'its report'}: answer UNSURE when the part shown is not enough to check.`);
const noteLines = (k) => (k.cut ? [briefLine(k), wholeLine(k)] : [briefLine(k)]);

// A brief's id: a short hash of its repo, its code state and its note lines (line ends and spaces at a line's end do
// not count). The same notes for the same repo and code give the same id; other notes, another order, another repo
// or other code give another. code: the code-tree fingerprint, '' when the folder is no git repository.
export function briefId(repo, lines, code = '') {
  const body = [repo ? slash(repo) : '', ...(code ? ['code ' + code] : []), ...lines.map((l) => String(l).trimEnd()).filter(Boolean)].join('\n');
  return crypto.createHash('sha256').update(body).digest('hex').slice(0, 8);
}

// The code state of the folder the check is about (the repo given, else the current folder): { top, code }. Both ''
// when the folder is no git repository: there is no code state to bind then. Throws when it cannot be read.
export function codeState(dir) {
  if (!proof) throw usage(`the code fingerprint cannot be loaded (${proofError}). This check binds its brief to the code with proof-record.mjs: install the gate scripts of the same release.`);
  const top = proof.toplevelOf(dir);
  if (!top) return { top: '', code: '' };
  const code = proof.codeFingerprint(top);
  if (!code) throw usage(`the code state of ${slash(top)} cannot be read (git failed): fix the repository, then run --brief again`);
  return { top: slash(top), code };
}
// 2026-11-18 (scoped staleness): the files of a repository as git sees them (tracked, and untracked but not ignored),
// each with a short hash of its bytes: { 'src/a.cs': '1a2b3c4d5e6f', ... }. A file that cannot be read gets '' (changed
// against any other state). Throws a usage error when git cannot list the files.
const HASH_CAP = 64 * 1024 * 1024;   // a file larger than this is judged by its size
export function listRepoFiles(top) {
  let out;
  try { out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 }); }
  catch { throw usage(`the files of ${slash(top)} cannot be listed (git failed): fix the repository, then run --brief again`); }
  return [...new Set(out.split('\0').filter(Boolean))];
}
export function hashRepoFile(top, rel) {
  try {
    const file = path.join(top, rel);
    const size = fs.statSync(file).size;
    if (size > HASH_CAP) return 'big:' + size;
    return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 12);
  } catch { return ''; }
}
export function fileFingerprint(top) {
  const files = {};
  for (const rel of listRepoFiles(top)) files[rel] = hashRepoFile(top, rel);
  return files;
}
// The file names a text cites: a word with an extension, "Upload.cs:9", "src/App.cs", "README.md:1", "ar.json". The same
// reading as the hooks' citedFiles (hooks/lib/transcript-scan.js), with whether a line number follows.
// 2026-11-18 (repair 1, 2): a drive prefix ("C:\repos\x\src\Policy.cs:4"), [ ] ( ) + and a space are part of a name, and a leading
// "/", "./" or "../" and the drive are dropped before names are compared; a match with spaces is also read word by word.
// 2026-11-18 (repair 3): letters beyond ASCII are part of a name ("Política.cs"); a word is also read without a leading ( [ @ +.
const CITED_FILE = /((?:[A-Za-z]:)?[\p{L}\p{N}_@.\-\/\\\[\]()+ ]+\.\p{L}[\p{L}\p{N}_]{0,9})(?![\p{L}\p{N}_])(:\d+)?/gu;
// A name with no extension and a line ("Dockerfile:2"): read only when a file of the repository has that name.
const NO_EXT_FILE = /([\p{L}\p{N}_@.\-\/\\]+):(\d+)/gu;
const EXT_END = /\.\p{L}[\p{L}\p{N}_]{0,9}$/u;
const rawOf = (p) => String(p || '').replace(/\\/g, '/').replace(/[),;]+$/, '').replace(/^[A-Za-z]:(?=\/)/, '').replace(/^(?:\.{0,2}\/)+/, '').replace(/\.+$/, '');
const keyOf = (p) => rawOf(p).toLowerCase();
const baseOf = (k) => k.slice(k.lastIndexOf('/') + 1);
const isFileOnDisk = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
// The cited files of the notes' texts that changed since the fingerprint `saved` was made, as their names. A name that
// matches files (the end of the path, no case) counts changed when any of them is new (not in the fingerprint), gone or
// unreadable, or has other bytes. A name that matches no file of the repository, then or now, is no file of it (a bare
// word with a dot such as "e.g", a path outside it) and counts for nothing.
export function citedChanged(top, saved, texts) { return citedState(top, saved, texts).changed; }
// 2026-11-18: also whether any cited name is a file of the repository (found): a text that names none shows nothing unchanged.
// 2026-11-18 (repair 3): a citation (one match, with its word spellings) that carries a line number and matches no listed file
// is `unresolved`: nothing shows that file unchanged (git ignores it, it is in a nested repository, it lies outside the repository).
// A file that exists under the root but is not listed is judged by its modified time against `since` (when the brief was made);
// without `since` it is unresolved. The bare-name fallback is not used for such a path, nor for an absolute path outside the root.
export function citedState(top, saved, texts, since) {
  const cites = [];
  const prefix = keyOf(top) + '/';
  for (const t of texts) for (const m of String(t || '').matchAll(CITED_FILE)) {
    const ranges = citedRanges(String(t || ''), m.index + m[0].length, m[2], m.index + m[0].length);
    const spellings = [];
    for (const w of new Set([m[1], ...m[1].split(/\s+/).flatMap((x) => [x, x.replace(/^[(\[@+]+/, '')])])) {
      let raw = rawOf(w);
      let k = raw.toLowerCase();
      if (!EXT_END.test(k)) continue;
      const abs = /^(?:[A-Za-z]:[\\/]|[\\/])/.test(w);
      const inRoot = k.startsWith(prefix);
      if (inRoot) { raw = raw.slice(prefix.length); k = k.slice(prefix.length); }
      if (!k) continue;
      spellings.push({ k, raw, outside: abs && !inRoot && !isFileOnDisk(path.join(top, raw)) });
    }
    if (spellings.length) cites.push({ spellings, lined: !!m[2], rels: null, ranges });
  }
  const noExt = [];
  for (const t of texts) for (const m of String(t || '').matchAll(NO_EXT_FILE)) {
    const k = keyOf(m[1]);
    if (k && !baseOf(k).includes('.')) noExt.push(k.startsWith(prefix) ? k.slice(prefix.length) : k);
  }
  if (!cites.length && !noExt.length) return { changed: [], found: false, unresolved: false, changedCites: [] };
  const now = listRepoFiles(top);
  const rels = [...new Set([...Object.keys(saved), ...now])];
  const nowSet = new Set(now);
  const changed = [], changedCites = [];
  let found = false, unresolved = false;
  const fresh = (hits) => !hits.some((rel) => !(rel in saved) || !nowSet.has(rel) || !saved[rel] || hashRepoFile(top, rel) !== saved[rel]);
  for (const name of new Set(noExt)) {
    const hits = rels.filter((rel) => { const k = rel.toLowerCase(); return !baseOf(k).includes('.') && (k === name || k.endsWith('/' + name)); });
    if (!hits.length) continue;   // "line:4" and the like: no file of that name
    found = true;
    if (!fresh(hits)) { changed.push(name); changedCites.push({ name, rels: [], ranges: null }); }
  }
  for (const c of cites) {
    let hits = [...new Set(c.spellings.flatMap((s) => rels.filter((rel) => { const k = rel.toLowerCase(); return k === s.k || k.endsWith('/' + s.k); })))];
    const name = c.spellings[c.spellings.length - 1].k;
    if (!hits.length) {
      // The file is not listed. One that exists under the root (git ignores it, a nested repository) or an absolute path
      // outside it is no match for a same-named listed file: it is judged by itself or counts as not shown.
      let barred = false, shown = false, moved = false;
      for (const s of c.spellings) {
        if (s.outside) { barred = true; continue; }
        const file = path.join(top, s.raw);
        if (!isFileOnDisk(file)) continue;
        barred = true;
        if (since === undefined || since === null) continue;
        shown = true;
        try { if (fs.statSync(file).mtimeMs > since) moved = true; } catch { moved = true; }
      }
      if (barred) {
        if (shown) { found = true; if (moved) { changed.push(name); changedCites.push({ name, rels: [], ranges: null }); } }
        else if (c.lined) unresolved = true;
        continue;
      }
      // 2026-11-18 (repair 2): the full name matched no file (a diff prefix, a folder written another way): the bare file name is read too.
      hits = [...new Set(c.spellings.flatMap((s) => rels.filter((rel) => baseOf(rel.toLowerCase()) === baseOf(s.k))))];
      if (!hits.length) { if (c.lined) unresolved = true; continue; }   // no file of this repository: nothing is shown for it
    }
    found = true;
    if (!fresh(hits)) { changed.push(name); changedCites.push({ name, rels: hits, ranges: c.ranges }); }
  }
  return { changed, found, unresolved, changedCites };
}

// 2026-12-07 (owner, speed part 2 task 1; test 9 problem 6): "a fix made while the note check runs does not void its
// answer for a note the fix did not touch". A changed file that the note or the evidence cites with line numbers voids the
// answer only when a changed line lies within LINE_MARGIN lines of a cited line; a file cited with no line, a file whose
// earlier content is not kept, or one that is gone still voids it, as before. The lines are those of the code at --brief.
export const LINE_MARGIN = 3;
const BARE_LINES = /(?:^|[\s(,;])(?:at[ \t]+)?:(\d+)(?:[ \t]*[-–][ \t]*(\d+))?(?![\w:])/g;
// Where the next file name starts (a word with an extension), so a bare line after it is that file's.
const CITED_FILE_START = /[\p{L}\p{N}_@\-\/\\]+\.\p{L}[\p{L}\p{N}_]{0,9}(?![\p{L}\p{N}_])/u;
// The lines a citation names, read from the text right after the file name: ":12", ":12-20", and the bare ":30" or
// ":66-69" that follow it (", :66-69", " and :70"). null: no line, the whole file counts.
export function citedRanges(text, at, first, end = at) {
  if (!first) return null;
  const ranges = [];
  // A bare ":66-69" further on ("setProfilePicture at :66-69"), before the next file name, is a line of this file too.
  const tail = text.slice(end);
  const stop = tail.search(CITED_FILE_START);
  for (const b of (stop === -1 ? tail : tail.slice(0, stop)).matchAll(BARE_LINES)) {
    const a = Number(b[1]), z = b[2] ? Number(b[2]) : a;
    ranges.push([Math.min(a, z), Math.max(a, z)]);
  }
  let rest = text.slice(at - first.length);
  const one = /^:(\d+)(?:[ \t]*[-–][ \t]*(\d+))?/;
  const next = /^[ \t]*(?:,|;|and|&)?[ \t]*(?:at[ \t]+)?:(\d+)(?:[ \t]*[-–][ \t]*(\d+))?/;
  let m = one.exec(rest);
  while (m) {
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    ranges.push([Math.min(a, b), Math.max(a, b)]);
    rest = rest.slice(m[0].length);
    m = next.exec(rest);
  }
  return ranges.length ? ranges : null;
}
// The changed runs between two texts: [[from, to, delta]] in the lines of the first (to = from - 1: lines added before
// line from). By git diff --no-index -U0; null when git cannot compare them.
export function changedRuns(before, afterFile) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'note-check-lines-'));
  try {
    const old = path.join(dir, 'before');
    fs.writeFileSync(old, before);
    const r = spawnSync('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '-U0', '--', old, afterFile], { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0 && r.status !== 1) return null;
    const runs = [];
    for (const m of String(r.stdout || '').matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)) {
      const a = Number(m[1]), b = m[2] === undefined ? 1 : Number(m[2]), d = m[3] === undefined ? 1 : Number(m[3]);
      runs.push(b === 0 ? [a + 1, a, d] : [a, a + b - 1, d - b]);
    }
    return runs;
  } catch { return null; } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* a temp folder */ } }
}
// Whether a run of changes touches a cited range: a changed line within LINE_MARGIN of it, or lines added inside that reach.
export const runTouches = (run, [lo, hi]) => run[0] <= hi + LINE_MARGIN && Math.max(run[1], run[0] - 1) >= lo - LINE_MARGIN;
// Review round 1: the checker may have read the file after lines were added or removed above a cited line, so its line
// numbers may be of any state between --brief and now. A range widens by every line added or removed above it.
export const widened = (runs, [lo, hi]) => { const s = runs.filter((r) => Math.max(r[1], r[0] - 1) < lo).reduce((a, r) => a + Math.abs(r[2]), 0); return [lo - s, hi + s]; };
// A note or evidence this long may have been cut (the guards keep 300 characters): a citation after the cut is not seen,
// so the whole file counts (review round 1).
export const CUT_CHARS = 290;
// The content of a file at --brief: its kept blob (a file that differed from HEAD then), else HEAD's at --brief. null: not kept.
function briefContent(top, side, rel) {
  const blob = side && side.blobs && typeof side.blobs === 'object' ? side.blobs[rel] : undefined;
  const spec = blob ? blob : side && side.head && !(side.blobs && rel in side.blobs) ? side.head + ':' + rel : '';
  if (!spec || blob === '') return null;
  const r = spawnSync('git', ['cat-file', blob ? 'blob' : '-p', spec], { cwd: top, windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}
// Every changed citation is cited with lines, and no changed line touches them: the answer stands.
export function untouched(top, side, changedCites) {
  return changedCites.length > 0 && changedCites.every((c) => c.ranges && c.rels.length && c.rels.every((rel) => {
    const before = briefContent(top, side, rel);
    const now = path.join(top, rel);
    if (before === null || !isFileOnDisk(now)) return false;
    // A cited line past the end of the code at --brief names no line of it (a typo, another version): the whole file counts.
    const text = String(before);
    const count = text.split(/\r?\n/).length - (/\n$/.test(text) ? 1 : 0);
    if (c.ranges.some(([lo]) => lo > count)) return false;
    const runs = changedRuns(before, now);
    return runs !== null && !runs.some((run) => c.ranges.some((range) => runTouches(run, widened(runs, range))));
  }));
}
// At --brief: HEAD, and a blob in the object store of every listed file that differs from HEAD (git hash-object -w), so
// --record can read the code the checker read. Any failure keeps none: the whole-file rule then applies.
export function briefBlobs(top) {
  try {
    const head = execFileSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const out = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
    const dirty = out.split('\0').filter(Boolean).map((row) => row.slice(3)).filter((rel) => { try { const st = fs.statSync(path.join(top, rel)); return st.isFile() && st.size <= HASH_CAP; } catch { return false; } });
    const blobs = {};
    if (dirty.length) {
      const ids = execFileSync('git', ['hash-object', '-w', '--stdin-paths'], { cwd: top, input: dirty.join('\n') + '\n', encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).trim().split(/\r?\n/);
      dirty.forEach((rel, i) => { blobs[rel] = /^[0-9a-f]{40,64}$/.test(ids[i] || '') ? ids[i] : ''; });
    }
    // A file deleted since HEAD: no content to keep, and HEAD's is not what the checker read.
    for (const row of out.split('\0').filter(Boolean)) if (/D/.test(row.slice(0, 2))) blobs[row.slice(3)] = '';
    return { head: /^[0-9a-f]{40,64}$/.test(head) ? head : '', blobs };
  } catch { return { head: '', blobs: {} }; }
}

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

// ---- 2026-12-07 (owner, speed part 2 tasks 1 and 3): the red run of a note's test ----
export const RED = 'note-red.json';
// The one command the builder runs for a note's red run: one plain node call with literal paths, no cd, no && and no
// $( ): it opens no permission window, and the tool never stashes or reverts the fix.
// The test title is the one word the builder fills in per note (the title of the test written for the note).
// 2026-12-22 (owner, 1.6.5): "the printed step names all open notes with fixes in one command": n is one number or a list.
export const redCommand = (notes, n) => `node ${quote(slash(path.join(here, 'note-check.mjs')))} ${[n].flat().map((x) => `--red N${x} --test "<the title of its test>"`).join(' ')} --notes ${quote(slash(notes))}`;
export const RED_HINT = 'after its test and fix are written, with the title of that test; the proof tool runs the reviewed code in its own copy, so never stash or revert the fix by hand';
const RED_HINT_ALL = 'one run for all of them, after the test and the fix of each are written: each --test is the title of the test of the note before it; leave out a note that is not fixed yet; the proof tool runs the reviewed code in its own copy, so never stash or revert a fix by hand';
// The printed red run of these notes, one line and one command. owed: say that they have no red run yet.
export function redStep(notes, numbers, { owed = false } = {}) {
  const task = readJson(path.join(notes, 'task.json'));
  const names = (task && Array.isArray(task.sides) ? task.sides : []).filter((x) => x && Array.isArray(x.testCommand) && x.testCommand.length).map((x) => x.name);
  const sides = numbers.length > 1 && names.length > 1 ? `; a note whose test belongs to one side: --red N${numbers[0]}@<side> (${names.join(', ')})` : '';
  const [who, has, hint] = numbers.length > 1 ? [`NOTES ${numbers.join(', ')}`, 'have', RED_HINT_ALL] : [`NOTE ${numbers[0]}`, 'has', RED_HINT];
  return `RED RUN — ${who}${owed ? ` ${has} no red run on the reviewed code` : ''} (${hint}${sides}): ${redCommand(notes, numbers)}\n`;
}
// The notes answered as fixed since the pin `pin` (newestPin) that still have no red run on it, with `fixed` added: notes
// are often answered one by one, and each answer printed its own command. Kept in OWED for that pin and PR only. It is read
// for the printed step alone: it credits and holds nothing.
export const OWED = 'note-red-owed.json';
export function owedRed(notes, pin, fixed) {
  const file = path.join(notes, OWED), had = readJson(file);
  const same = had && had.round === roundOf(pin) && had.pr === pin.splitPr && Array.isArray(had.notes) ? had.notes.filter(Number.isInteger) : [];
  const red = redNotes(notes, pin, pin.splitPr);
  const owed = [...new Set([...same, ...fixed])].filter((n) => !red.has(n)).sort((a, b) => a - b);
  try { fs.writeFileSync(file, JSON.stringify({ pin: pin.commit, round: roundOf(pin), pr: pin.splitPr, notes: owed }) + '\n'); } catch { /* the step then names this answer's notes only */ }
  return owed;
}
// The newest review pin of the notes folder (review-pin.json, notes-dir.mjs): the code the reviewer read. null: none saved.
// 2026-12-16 (Codex review PR 113, family 24): on a split task only the current PR's pins count (pin field `pr`; a pin with
// no `pr` is PR 1's), so PR K's red run never takes an earlier PR's reviewed code. The rule is review-brief.mjs pinsOf and
// splitPrOf, kept here in the same words: review-brief.mjs loads red-proof.mjs, which loads this file, so loading it here
// would make a cycle (red-proof-nothing.test.mjs). No split: every pin counts. A bad split.json throws (readSplit), never
// read as "every pin". 2026-12-17 (Codex review PR 113, round 4): the pin carries `splitPr`, the PR it was chosen under
// (0: no split), from the same read of the split: a caller takes the PR from it, never from a second read.
export function newestPin(notes) {
  if (!allPins(notes).length) return null;
  if (!splitTool || typeof splitTool.readSplit !== 'function') throw usage(`the review pins of ${slash(notes)} cannot be read per PR (split.mjs: ${splitError || 'no readSplit'}): install the gate scripts of the same release`);
  return newestPinOf(notes, runPr(notes));
}
function allPins(notes) {
  const data = readJson(path.join(notes, 'review-pin.json'));
  return data && Array.isArray(data.pins) ? data.pins.filter((x) => x && typeof x.commit === 'string' && /^[0-9a-f]{40,64}$/.test(x.commit)) : [];
}
// The newest pin of split PR `current` (0: the task is not split), whatever PR the split names now.
function newestPinOf(notes, current) {
  const mine = pinsUnder(notes, current);
  return mine.length ? { ...mine[mine.length - 1], splitPr: current } : null;
}
const pinsUnder = (notes, current) => allPins(notes).filter((p) => !current || (Number.isInteger(p.pr) ? p.pr : 1) === current);
// 2026-12-22 (second read of 1.6.5): a new review round can stand on the same commit, and its N1 is another note. So a red
// run belongs to one round, by what its pin entry says of it; a brief made again keeps all of these (notes-dir.mjs addPin).
const roundOf = (pin) => ['round', 'kind', 'commit', 'tree', 'at'].map((key) => String(pin[key] ?? '')).join(' ');
// 2026-12-16 (Codex review PR 113, family 24, round 2): a red run records the split PR it ran under (`pr`, an integer; none
// when the task is not split), and only a run of the current PR counts: PR 2's N1 at the commit PR 1 proved its own N1 at
// is another note. A run with no `pr` counts only when the task is not split. A bad split.json throws (readSplit).
function runPr(notes) { const s = splitTool && splitTool.readSplit(notes); return s && Number.isInteger(s.current) ? s.current : 0; }
const ranUnder = (r, pr) => (r.pr === undefined ? 0 : Number.isInteger(r.pr) ? r.pr : -1) === pr;
// The notes whose red run passed on the reviewed code of `pin` (its pin entry, or a commit: the newest round on it), from
// note-red.json. `pr`: the PR the pin was chosen under (newestPin's splitPr); not given, the split is read here.
export function redNotes(notes, pin, pr = runPr(notes)) {
  const entry = typeof pin === 'string' ? pinsUnder(notes, pr).filter((p) => p.commit === pin).pop() : pin, out = new Map();
  if (entry) for (const r of redRuns(notes)) if (ofRound(r, notes, entry, pr)) for (const n of r.notes) if (Number.isInteger(n)) out.set(n, r);
  return out;
}
const redRuns = (notes) => { const data = readJson(path.join(notes, RED)); return data && Array.isArray(data.runs) ? data.runs : []; };
// True when a run of note-red.json is for certain one of the round `pin` of PR `pr`. A run saved before runs named their round
// is so only when that round is the one round on its commit and the run was saved after it began. 2026-12-22 (third read of
// 1.6.5): its time was not read, so in a restored notes folder an earlier round's run answered the note of this round.
function ofRound(r, notes, pin, pr) {
  if (!r || r.pin !== pin.commit || !ranUnder(r, pr) || !Array.isArray(r.notes)) return false;
  if (r.round !== undefined) return r.round === roundOf(pin);
  return pinsUnder(notes, pr).filter((p) => p.commit === pin.commit).length === 1 && Date.parse(String(r.at)) > Date.parse(String(pin.at));
}
const gitOut = (top, args) => execFileSync('git', args, { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
// The runs of note-red.json without the runs of the notes `numbers` in the round `pin` of PR `pr`. 2026-12-22 (third read of
// 1.6.5): another round's runs stay: a proof of an earlier round that ended late removed the newer round's result.
const otherRuns = (notes, numbers, pin, pr) => redRuns(notes).filter((x) => !(ofRound(x, notes, pin, pr) && x.notes.some((n) => numbers.includes(n))));
// 2026-12-22 (owner, 1.6.5): the work tree as it differs from the reviewed commit: every tracked file that differs and every
// untracked one, each with its mode and a hash of all its bytes. Two equal maps are the same files, so a commit or a `git
// add` of the same bytes meanwhile is no change. The notes folder is left out when it lies in the repository: the run writes
// its logs there. 2026-12-22 (second read of 1.6.5): a changed permission was not seen, and a file over 64 MiB was judged by
// its size. The mode is git's (`git diff --raw`: on Windows the one in the index) and the file's own; `unread`: the files
// whose content cannot be told, so no change of them would be seen.
function workState(top, commit, notes) {
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const list = (args) => gitOut(top, args).split('\0').filter(Boolean);
  const raw = list(['diff', '--raw', '-z', '--no-renames', commit, '--']);   // ":<old mode> <new mode> <id> <id> <letter>", then the path
  const modes = new Map();
  for (let i = 0; i + 1 < raw.length; i += 2) modes.set(raw[i + 1], raw[i].split(' ')[1]);
  const changed = [...modes.keys()];
  const below = slash(path.relative(real(top), real(notes)));
  const own = (f) => Boolean(below) && f.startsWith(below + '/');
  const files = [...new Set([...changed, ...list(['ls-files', '-z', '--others', '--exclude-standard'])])].filter((f) => !own(f));
  const hashes = new Map(files.map((f) => [f, fileIdentity(path.join(top, f), modes.get(f))]));
  return { changed, hashes, unread: files.filter((f) => !hashes.get(f)) };
}
// One path of the work tree: "<git's mode> <x: it may run> <what it holds>", or '' when that cannot be told. mode: git's own
// for a tracked file; for an untracked one the mode `git add` would give it.
function fileIdentity(file, mode) {
  let st;
  try { st = fs.lstatSync(file); } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'gone' : ''; }
  const runs = st.isFile() && st.mode & 0o111 ? 'x' : '-';
  const as = (kind, held) => [mode || kind, runs, held].join(' ');
  try {
    if (st.isSymbolicLink()) { let target = ''; try { if (fs.statSync(file).isFile()) target = wholeHash(file); } catch { /* it points at nothing */ } return as('120000', `${fs.readlinkSync(file)} ${target}`); }
    if (st.isFile()) return as(runs === 'x' ? '100755' : '100644', wholeHash(file));
    if (!st.isDirectory()) return '';
    // 2026-12-22 (third read of 1.6.5): a tracked file replaced by a folder: git says the file is gone (mode 000000) and lists
    // the folder's files by themselves. It was read as a repository of its own with unsaved work, so the run never started.
    if (/^0+$/.test(mode || '')) return 'gone';
    // A repository of its own: git keeps its commit here, no file of it. A submodule with unsaved work holds more than that.
    let head = '';
    try { head = gitOut(file, ['rev-parse', '--verify', '-q', 'HEAD']).trim(); } catch { /* no commit yet */ }
    return mode && (!head || gitOut(file, ['status', '--porcelain'])) ? '' : as('160000', head);
  } catch { return ''; }
}
// The hash of a whole file, read in pieces: a file of any size.
function wholeHash(file) {
  const hash = crypto.createHash('sha256'), piece = Buffer.allocUnsafe(1024 * 1024), fd = fs.openSync(file, 'r');
  try { for (let n; (n = fs.readSync(fd, piece, 0, piece.length, null)) > 0;) hash.update(piece.subarray(0, n)); } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
// What changed since `before` (workState) and `pin` were read, in words; '' when nothing did. Only the pins of the PR the
// run started under count: the task moving to another PR meanwhile changes neither the reviewed code nor the fix.
function movedSince(top, notes, pin, before) {
  try {
    const now = newestPinOf(notes, pin.splitPr);
    if (!now || roundOf(now) !== roundOf(pin)) return 'the review pin';
    const { hashes } = workState(top, pin.commit, notes);
    const names = [...new Set([...before.keys(), ...hashes.keys()])].filter((f) => before.get(f) !== hashes.get(f));
    return firstNames(names);
  } catch { return 'something (git cannot read the work tree now)'; }
}
const firstNames = (names) => names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more file(s)` : '');
// 2026-12-07 (test 10 problem 4): the proof tool prints a failing test as `  <mark>  <name> — <reason>`, and a name may
// hold " — " itself (em dash, quotes, brackets, Arabic: any character). The name is read whole: everything before the
// last " — " of the line. A reason holding " — " leaves part of it in the name: a longer name still holds the title.
const testName = (rest) => { const at = rest.lastIndexOf(' — '); return (at < 0 ? rest : rest.slice(0, at)).trim(); };
// Review of task 4: a requested title matches a failure line only at title boundaries: it starts the line's text or
// follows " > ", and it ends the text or is followed by " — ". A word inside another test's reason (`expected Save — to
// equal Save!`) is no match; a title with " — " inside still is. The name shown is the text up to the title's end.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const titleIn = (rest, title) => {
  const m = new RegExp(`(?:^| > )${escapeRe(String(title).trim())}(?= — |$)`).exec(rest);
  return m ? rest.slice(0, m.index + m[0].length).trim() : null;
};
// 2026-12-22 (third read of 1.6.5): the runner writes a test as "<file> > <group> > <title>", and a title may hold " > " itself:
// "saves" was credited by the failure of the test titled "guest > saves". So a name proves a note only when the title given
// for the note is for certain that test's whole title, with or without its groups: 'yes', 'no', or 'unclear' (proves nothing).
// Read from the test files as they are now: the tests written there as text give the groups and the title apart. For a title
// made while the test runs, 'unclear' when a title in its file could end like this one, or when another note of this run names
// the same failure by a longer title. The whole name, with its groups, is always one test, unless two tests print it.
// 2026-12-23 (last read of 1.6.5): two test files of one file name in two folders both fitted the name the runner printed, so a
// failure in one credited a note whose test stands in the other. A name counts only when one test file is for certain its file
// (a full path has the longest one that ends it), and a name printed with no file only when one test file holds such a test.
const NAME_SEP = ' > ';
async function titleClaims(top, cwd, names, asks, changedTests) {
  const { declaredTests, suitesOf } = await import('./proof-record.mjs');
  const { TEST_FILE } = await import('./check-ticket-lines.mjs');
  const all = gitOut(top, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter((f) => TEST_FILE.test(f));
  const texts = new Map(), wanted = asks.flatMap((a) => a.tests);
  const textOf = (f) => { if (!texts.has(f)) { let text = ''; try { text = fs.readFileSync(path.join(top, f), 'utf8'); } catch { /* gone */ } texts.set(f, text); } return texts.get(f); };
  const facts = new Map(names.map((name) => {
    const at = name.indexOf(NAME_SEP), head = at > 0 && TEST_FILE.test(slash(name.slice(0, at))) ? slash(name.slice(0, at)) : '', rest = head ? name.slice(at + NAME_SEP.length) : name;
    const exact = head && slash(path.relative(top, path.resolve(cwd, head)));
    const fits = all.includes(exact) ? [exact] : head ? all.filter((f) => head.endsWith('/' + f) || f.endsWith('/' + head)) : [];
    const same = /^(?:[A-Za-z]:)?\//.test(head) ? fits.sort((a, b) => b.length - a.length).slice(0, 1) : fits;
    const files = same.length ? same : changedTests;
    const pathsIn = (list) => list.flatMap((f) => declaredTests(textOf(f), f).map((t) => [...(Array.isArray(t.suites) ? t.suites : suitesOf(textOf(f), f, t.line)), ...t.titles]).filter((p) => p.join(NAME_SEP) === rest));
    // Word by word: a quote in a title may be written with a backslash in its file.
    const paths = pathsIn(files), title = rest.split(NAME_SEP).pop().match(/[\p{L}\p{N}]+/gu) || [];
    // With no file printed, an older test file may hold the test that failed (a C# name has its class in it).
    const elsewhere = () => !same.length && pathsIn(all.filter((f) => !files.includes(f) && !/\.cs$/i.test(f) && title.every((word) => textOf(f).includes(word)))).length > 0;
    return [name, { rest, whole: new Set([name, rest, ...(head ? [head, ...same].map((f) => f + NAME_SEP + rest) : [])]), files, twins: same.length > 1 || paths.length > 1 || elsewhere(), paths }];
  }));
  return (name, w) => {
    const f = facts.get(name), whole = f.whole.has(w);
    if (!whole && !name.endsWith(NAME_SEP + w)) return 'no';
    if (f.twins) return 'unclear';
    if (whole) return 'yes';
    if (f.paths.length) return f.paths.every((p) => p.some((_, i) => p.slice(i).join(NAME_SEP) === w)) ? 'yes' : 'unclear';
    return f.files.some((x) => longerTitle(textOf(x), w)) || wanted.some((x) => x.endsWith(NAME_SEP + w) && (f.whole.has(x) || name.endsWith(NAME_SEP + x))) ? 'unclear' : 'yes';
  };
}
// True when a string of `text` holds " > " and what stands after it, up to its end or its first value (${…}, %s), opens `w`.
const longerTitle = (text, w) => [...text.replace(/\\(.)/g, '$1').matchAll(/ > (?=([^\r\n]*))/g)].some(([, after]) => { const end = after.search(/\$\{|[%'"`]/); return end >= 0 && w.startsWith(after.slice(0, end)); });
const FAIL_MARKS = '(?:✓ assert|✗ setup|✗ env|\\? missing|\\? other)';
const markedLines = (out, mark) => [...String(out).matchAll(new RegExp(`^\\s+${mark}\\s+(.+?)\\r?$`, 'gm'))].map((m) => m[1]);
// The failure lines of tests failing by an assertion on the reviewed code (the only failures that prove a note).
export const assertNames = (out) => markedLines(out, '✓ assert');
// Every failure line the proof tool prints there, by an assertion or not (setup, env, missing, other).
export const failureNames = (out) => markedLines(out, FAIL_MARKS);
// Review of task 4: the proof tool prints at most a fixed number of the old code's failing tests (showWhy) and gives
// their total on its RED ✓ line ("A of W failing test(s)"). { total, shown } when that list is cut short, else null.
export function cutFailures(out) {
  const lines = String(out).split(/\r?\n/);
  const at = lines.findIndex((l) => /^RED-PROOF: RED ✓ — .*\(exit [^;]*; \d+ of \d+ failing test\(s\)/.test(l));
  if (at < 0) return null;
  const total = Number(/; \d+ of (\d+) failing test\(s\)/.exec(lines[at])[1]);
  const marked = new RegExp(`^\\s+${FAIL_MARKS}\\s`);
  let shown = 0;
  for (let i = at - 1; i >= 0 && marked.test(lines[i]); i--) shown++;
  return total > shown ? { total, shown } : null;
}
// The refusal when the note's test passes on the reviewed code: its first line is the one thing to do.
export const notRedAction = (n) => `NOTE ${n}: NOT RED — its test passes on the reviewed code; make the test fail there: assert the exact result the fix changes (or fold the case into a test that fails on the reviewed code), then run --red again.`;
// 2026-12-22 (owner, 1.6.5): "The red run of review notes repeats the same work for every note": the pin, the fix files and
// the tree are the same for every note of a fix, and each call ran the side's tests twice. So one call takes several notes
// (asks: [{ n, tests: [titles], side? }]) and each side runs once, for the notes no earlier side proved. Every note is still
// judged alone, by its own titles, and nothing is saved before the last run ended on the same pin and the same files.
export async function redRun({ notes, asks: asked, local = false, say = (t) => process.stdout.write(t) }) {
  // task.json read here (the shape notes-dir.mjs writes), not through notes-dir.mjs: red-proof loads this file, and the
  // proof's file list stays the same.
  const task = readJson(path.join(notes, 'task.json'));
  if (!task) throw usage(`no task.json in ${slash(notes)}: the red run takes the task's test command from it (sanad.mjs start writes it)`);
  if (typeof task.repo !== 'string' || !task.repo || !Array.isArray(task.sides)) throw usage(`${slash(path.join(notes, 'task.json'))} names no repository or has no sides list: run sanad.mjs start again`);
  const sides = task.sides.filter((x) => x && Array.isArray(x.testCommand) && x.testCommand.length);
  // No side named: each side with a test command is tried in turn (review round 1: the printed command names no side).
  const asks = asked.map((a) => ({ ...a, sides: a.side === undefined ? sides : sides.filter((x) => x.name === a.side), own: [], why: 'no test failed on the reviewed code', passed: false }));
  for (const a of asks) if (!a.sides.length) throw usage(a.side === undefined ? 'the task has no side with a test command (task.json)' : `no side ${a.side} with a test command in the task (${sides.map((x) => x.name).join(', ') || 'none'})`);
  const pin = newestPin(notes);
  if (!pin || !pin.commit) throw usage(`no review pin in ${slash(notes)}: the code the reviewer read is not known, so no red run is possible; the note stays in the note check`);
  const top = task.repo;
  let changed, before, unread;
  try { ({ changed, hashes: before, unread } = workState(top, pin.commit, notes)); }
  catch { throw usage(`git cannot compare ${slash(top)} with the reviewed commit ${pin.commit.slice(0, 12)}: fix the repository, then run again`); }
  if (unread.length) throw usage(`${firstNames(unread)} cannot be read in full, so a change of it during the red run would not be seen and no note could be credited: close the program that holds it, save a submodule's own work in the submodule, or let git ignore the file, then run again`);
  // Loaded here, not at the top: an install of this script alone still briefs and records.
  const { TEST_FILE } = await import('./check-ticket-lines.mjs');
  const files = changed.filter((f) => !TEST_FILE.test(f));
  if (!files.length) throw usage(`no file but tests changed since the reviewed commit ${pin.commit.slice(0, 12)}: write the fix first; a test alone proves no fix`);
  // 2026-12-16 (Codex recheck PR 113, family 24, round 2): the PR is read once, before the proof: a switch to another PR
  // while it runs never credits that PR, and each PR keeps its own log. Round 4: the PR the pin was chosen under.
  const pr = pin.splitPr;
  const file = path.join(notes, RED);
  const manySides = new Set(asks.flatMap((a) => a.sides)).size > 1;
  // 2026-12-22 (third read of 1.6.5): the tree this run is for, by the proof tool's own id of it. A proof that ran on other code
  // which was put back before the files were read again credited the notes of this code.
  const { treeId } = await import('./proof-record.mjs');
  const tree = treeId(top);
  if (!/^[0-9a-f]{40,64}$/.test(tree)) throw usage(`git cannot give one id of the code in ${slash(top)}, so it is not known which code the red run would judge: let git ignore a file or folder that "git add" refuses, then run again`);
  let moved = '', temps = [];
  for (const side of sides) {
    const due = asks.filter((a) => !a.own.length && a.sides.includes(side));
    if (!due.length) continue;
    // 2026-12-22 (second read of 1.6.5): the run's log and receipt stand outside the repository until it ends: a log growing in
    // a notes folder inside it was a file changed while the proof ran, so no note of such a task could be proved.
    // The notes folder is written once, after the last side: a file saved there between two sides is another tree too.
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'note-red-')), log = path.join(temp, 'run.log'), result = path.join(temp, 'result.json');
    temps.push(temp);
    const args = [path.join(here, 'red-proof.mjs'), '--repo', top, '--old', pin.commit, '--files', files.join(','), '--then-green', '--log', log, '--result', result,
      ...(side.cwd ? ['--cwd', side.cwd] : []), ...(local ? ['--local'] : []), '--', ...side.testCommand];
    say(`RED RUN: ${noteWords(due)}${manySides ? ` (side ${side.name})` : ''} — the reviewed code ${pin.commit.slice(0, 12)} with ${files.length} fix file(s) put back, in the proof tool's own copies (the work folder is not touched)\n`);
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
    const receipt = readJson(result);
    const out = String(r.stdout || '') + String(r.stderr || '');
    say(out.split(/\r?\n/).filter((l) => /^(?:RED-PROOF|\s+GREEN|\s+✓ assert|\s+✗)/.test(l)).join('\n') + '\n');
    const red = /^RED-PROOF: RED ✓/m.test(out), green = /^\s*GREEN ✓/m.test(out);
    const printed = assertNames(out), failed = printed.map(testName);
    const cut = cutFailures(out), setup = /^RED-PROOF: SETUP ✗/m.test(out);
    // 2026-12-22 (second read of 1.6.5): a printed line names no test for certain ("saves" was read in the line of "saves —
    // guest"), and the proof tool prints failures it does not count (a name printed twice). So a note is credited only by the
    // names of the tool's own receipt, each whole: it holds only failures the tool shows, so a cut list credits nothing it hides.
    const counted = (receipt && Array.isArray(receipt.asserts) ? receipt.asserts : []).map(String);
    const sameTree = Boolean(receipt) && receipt.tree === tree && receipt.end === tree;
    const claims = await titleClaims(top, side.cwd || top, counted, due, [...before.keys()].filter((f) => TEST_FILE.test(f)));
    // The one run is read once per note, by that note's own titles only.
    for (const a of due) {
      const own = counted.filter((name) => a.tests.some((w) => claims(name, w) === 'yes'));
      const unclear = own.length ? [] : counted.filter((name) => a.tests.some((w) => claims(name, w) === 'unclear'));
      if (r.status === 0 && receipt && receipt.passed === true && sameTree && red && green && own.length) a.own = own;
      const named = failureNames(out).some((t) => a.tests.some((w) => titleIn(t, w)));
      const uncounted = !own.length && printed.some((l) => a.tests.some((w) => titleIn(l, w)) && !counted.some((name) => l === name || l.startsWith(name + ' — ')));
      // The proof tool stops the whole proof at one setup failure (a type error, a missing module), also of another note's test.
      const why = !red && setup ? 'the proof tool stopped at a setup failure of the test(s) marked ✗ setup above, so no test is judged: correct them first' : !red || !failed.length ? 'no test failed on the reviewed code'
        : unclear.length ? `${a.tests.map((w) => JSON.stringify(w)).join(' or ')} is not for certain the test that failed (${unclear.join('; ')}): it can be the end of a longer title, or two tests or two test files have that name. Give --test the whole name with its groups, and each test (and its file, when the runner prints only the file's name) a name of its own`
        : uncounted ? `the proof tool does not count the failure of ${a.tests.map((w) => JSON.stringify(w)).join(' or ')} on the reviewed code (two tests with one name, or a second failure beside the assertion): give the test a name of its own that fails by its assertion only`
          : !own.length ? `no test named ${a.tests.map((w) => JSON.stringify(w)).join(' or ')} failed on the reviewed code (failed: ${failed.join('; ')}${cut ? `; the proof names only ${cut.shown} of ${cut.total} failing tests` : ''})` : 'the tests do not pass on the code now';
      // 2026-12-07 (test 10 problem 7): the named test ran and passed on the reviewed code (the proof says the tests pass
      // there, or other tests failed and the named one is on no failure line): the refusal opens with the one thing to do.
      // Review of task 4: a cut failure list (more failing tests than lines shown) never says the test passed.
      const passed = !own.length && (/^RED-PROOF: NOT RED ✗ — the tests pass on /m.test(out) || (red && !cut && !named));
      // 2026-12-22 (second read of 1.6.5): a side that could not tell whether the note's test passed there is not answered by
      // another side where that test does not stand: it stays not known, with its reason and log, until a side names the test.
      a.passed = passed && !a.unsure;
      if (!a.unsure || named || own.length) { a.why = why; a.log = log; }
      a.unsure ||= !passed && !a.own.length;
    }
    moved = movedSince(top, notes, pin, before) || (receipt && receipt.tree && !sameTree ? 'the code' : '');
    if (moved) break;
  }
  const numbers = asks.map((a) => a.n);
  // 2026-12-22 (third read of 1.6.5): the record is read, changed and written under one lock, and a run whose round is over by
  // then writes no log of a note: two proofs at once lost one's result, and an old round's log replaced the new round's.
  const { withLock } = await import('./notes-dir.mjs');
  let proved = [];
  try {
    withLock(file, 12000, () => {
      // 2026-12-23 (last read of 1.6.5): the files are read again here too, not the pin alone: a fix changed while this run
      // waited for another writer was credited by the proof of the code before.
      moved = movedSince(top, notes, pin, before) || moved;
      if (!moved) {
        proved = asks.filter((a) => a.own.length);
        // Each note keeps its own log, as when it ran alone; one that cannot be copied is named by the log of the run.
        for (const a of asks) if (a.log) {
          const kept = path.join(notes, `note-red-N${a.n}${pr ? `-pr${pr}` : ''}.log`);
          try { fs.copyFileSync(a.log, kept); a.log = kept; } catch { temps = temps.filter((t) => path.dirname(a.log) !== t || !fs.existsSync(a.log)); }
        }
      }
      // A run that is not red undoes an earlier red run of its note in this round (review round 1: a changed fix).
      if (proved.length || fs.existsSync(file)) {
        const at = new Date().toISOString();
        fs.writeFileSync(file, JSON.stringify({ version: 1, runs: [...otherRuns(notes, numbers, pin, pr), ...proved.map((a) => ({ notes: [a.n], pin: pin.commit, round: roundOf(pin), files, tests: a.own, log: slash(a.log), at, ...(pr ? { pr } : {}) }))] }, null, 2) + '\n');
      }
    });
  } catch (error) { throw usage(`${slash(file)} cannot be written, so nothing is credited: ${error.message}`); }
  finally { for (const t of temps) try { fs.rmSync(t, { recursive: true, force: true }); } catch { /* the system's temp folder */ } }
  if (moved) {
    say(`NOT COUNTED: ${noteWords(asks)} — ${moved} changed while the red run was going, so its result does not stand for the code as it is now; nothing is credited. Run this same command again.\n`);
    return 1;
  }
  for (const a of asks) {
    if (a.own.length) { say(`CONFIRMED BY A TEST: NOTE ${a.n} — its test (${a.own.join('; ')}) failed on the reviewed code and the tests pass now; --brief leaves it out of the note check. Close it with its fixed line.\n`); continue; }
    if (a.passed) say(notRedAction(a.n) + '\n');
    say(`NOT RED: NOTE ${a.n} — ${a.why} (log: ${slash(a.log)}); the note stays in the note check\n`);
  }
  if (proved.length === asks.length) return 0;
  // The guards clear a failed check only when the same command passes, so the whole command is the one to run again.
  if (asks.length > 1) say(`NEXT: correct the tests of ${noteWords(asks.filter((a) => !a.own.length))}, then run this same command again: it proves all ${asks.length} notes in one run.\n`);
  return 1;
}
const noteWords = (asks) => (asks.length > 1 ? `NOTES ${asks.map((a) => a.n).join(', ')}` : `NOTE ${asks[0].n}`);
// { issued: the number of the last --brief run, recorded: the newest generation recorded }.
export function readGenerations(notes) {
  const s = readJson(path.join(notes, GENERATION)) || {};
  return { issued: Number.isInteger(s.issued) && s.issued > 0 ? s.issued : 0, recorded: Number.isInteger(s.recorded) && s.recorded > 0 ? s.recorded : 0 };
}
function writeGenerations(notes, state) {
  try { fs.writeFileSync(path.join(notes, GENERATION), JSON.stringify(state) + '\n'); }
  catch (error) { throw usage(`${path.join(notes, GENERATION)} cannot be written (${error.code}): the check cannot number its runs`); }
}

// A Question, or a note that asks the user to decide (asks, 2026-11-18): never refuted, the user's words close it.
export const isQuestion = (k) => /^Question$/i.test(k.kind) || k.asks === true;
// A Question is for the user: the checker still looks at the code and says what it shows and what it recommends.
export const QUESTION_RULE = 'For a Question line: you cannot refute it, the user decides it. Whatever your verdict, say what the code shows (file:line) and give your recommended answer on the same line.';
export const QUESTION_LIST_RULE = "A Question is never closed here or by the author: the user's words close it; the checker's view is advice.";

// The same instructions for the guards' numbers: the lines are "NOTE <n> · ..." and the answer names "<n>".
export const GUARD_INSTRUCTIONS = INSTRUCTIONS.replace('Each K line below', 'Each NOTE line below').replace(/K<n>/g, '<n>');
export const GUARD_RULE = "These numbers are the guards' own NOTE numbers: the author closes each note under the same number.";

// 2026-11-18 (audit 3 repair): a brief with no code state says so, in the file, on the screen and again at --record. The current
// folder is never taken as the code (it can be another repository: the change in the reviewed one was then never seen).
export const NOT_BOUND = 'CODE: NOT BOUND — no --repo, or it is no git repository: this check is not tied to any code, so a code change after the agent read the code is not seen here. Run --brief again with --repo <the git repository> to bind it.';
export function buildBrief({ repo, notes, transcript, code, generation = 0 }) {
  const guard = notes.length > 0 && notes.every((k) => k.guard);
  const lines = notes.flatMap(noteLines);
  const id = briefId(repo, lines, code && code.code);
  // The groups stand above the notes: the id is made of the note lines only, so a group line never changes it.
  const groups = placeGroups(notes);
  return [
    '# Note check — before any fix', '',
    `Brief id: ${id}`,
    ...(generation ? [`Generation: ${generation}`] : []),
    ...(repo ? [`Repo: ${slash(repo)}`] : []),
    ...(code && code.code ? [`Code: ${code.code}`, `Code root: ${code.top}`] : [NOT_BOUND]),
    ...(guard && transcript ? [`Numbering: the guards' NOTE numbers, from ${path.basename(transcript)}`] : []), '',
    '## What to do', '',
    guard ? GUARD_INSTRUCTIONS : INSTRUCTIONS, '',
    ...(notes.some(isQuestion) ? [QUESTION_RULE, ''] : []),
    `First line of your answer: ${idLine(id, generation)}`,
    'It names the brief you read: an answer without it, or with another id, is not recorded.',
    ...(generation ? [`Write the run number after the id, as ${idLine(id, generation)}: an answer for an older run of this check is not recorded.`] : []), '',
    ...(repo ? ['A file a note names is relative to the repo above.', ''] : []),
    ...(groups.length ? ['## Groups', '', GROUP_RULE, ...groups.map((g) => groupLine(g, guard)), ''] : []),
    '## Notes', '',
    ...lines, '',
  ].join('\n');
}

// What a brief on disk says of itself: { written (its "Brief id:" line), made (the id its repo, code and note lines
// give), code and root (its "Code:" and "Code root:" lines, '' when it has none) }.
// They differ when the note lines were changed after the brief was written, or when it has no id line.
export function briefIds(text) {
  const rows = String(text).split(/\r?\n/).map((l) => l.trimEnd());
  const notes = rows.indexOf('## Notes');
  const find = (pattern) => rows.slice(0, Math.max(notes, 0)).map((l) => pattern.exec(l)).filter(Boolean).map((m) => m[1])[0] || '';
  const code = find(/^Code: ([0-9a-f]{40,64})$/);
  return { generation: Number(find(/^Generation: (\d{1,9})$/)) || 0, written: find(/^Brief id: ([0-9a-f]{8})$/), made: notes < 0 ? '' : briefId(find(/^Repo: (.+)$/), rows.slice(notes + 1), code), code, root: find(/^Code root: (.+)$/), unbound: !code && find(/^(CODE: NOT BOUND) /) !== '' };
}

// 2026-12-12 (owner, PR 3 item 2, D4): when Opus is not in the account the note check runs on its fallback family, and the
// line names it for the Agent tool's model (`, model <alias>`); the agent type keeps its effort. No hook reads this line.
// 2026-12-13 (Codex re-check r2, PR 111 F3): a Codex task (its engine read from the brief's notes folder) gets the Codex
// launch of the role's expert (sanad-expert) on the newest model of its tier at xhigh, with one CODEX MODEL line, never a
// Claude Agent line.
export function launchLine(brief, guard = true, { env = process.env, engine = taskEngine(path.dirname(String(brief))) } = {}) {
  const start = guard ? PROMPT_START : PROMPT_START_K;
  const rest = `Read and follow only the brief at ${slash(brief)}. ` +
    'Do not open any other file in that folder. Read-only: no builds, no tests, no edits. Your final message is only the BRIEF line the brief gives, then the CONFIRMED, REFUTED and UNSURE lines, one per note.';
  if (engine === 'codex') return codexLaunch(ROLES.noteCheck.codex, start, rest, { env });
  const m = roleModel('noteCheck', { env });
  return `LAUNCH: Agent sanad:note-checker${m.fallback && m.model ? `, model ${m.model}` : ''} · prompt: ${start} ${rest}`;
}

// 2026-11-30 (light path C, test 6 problem 10): a new brief deleted the last check's answer and list, and the builder
// needed them. They are moved aside into <notes>/note-check-last/ (the one before is replaced): out of the names
// --record and the brief read, so the last round's verdicts are never given again, but kept to read. true when moved.
export const LAST_DIR = 'note-check-last';
function keepOld(notes, name) {
  const from = path.join(notes, name);
  if (!isFile(from)) return false;
  const dir = path.join(notes, LAST_DIR);
  try { fs.mkdirSync(dir, { recursive: true }); fs.rmSync(path.join(dir, name), { force: true }); fs.renameSync(from, path.join(dir, name)); return true; }
  catch (error) { throw usage(`the old ${from} cannot be moved aside (${error.code}): close it and run --brief again`); }
}

// 2026-11-30 (light path C, test 6 problem 10): with no --transcript the brief looked only in the repo's own project
// folders, and the session that ran this task (opened in another folder) was not found: K numbers, and the brief ran
// twice. The newest session logs of every project folder that name this notes folder are looked at too (at most
// MAX_BY_NOTES, changed in the last two days); each must still hold every note of the reports (sessionHolds).
const MAX_BY_NOTES = 12;
export function transcriptsByNotes(notes) {
  const root = process.env.SANAD_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
  const since = Date.now() - 2 * 24 * 3600 * 1000;
  const files = [];
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(root, d.name)); } catch { return []; }
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /\.jsonl$/i.test(n)); } catch { continue; }
    for (const n of names) { try { const at = fs.statSync(path.join(dir, n)).mtimeMs; if (at >= since) files.push({ file: path.join(dir, n), at }); } catch { /* gone */ } }
  }
  const abs = path.resolve(notes);
  const forms = [...new Set([abs, abs.replace(/\\/g, '/'), JSON.stringify(abs).slice(1, -1), abs.replace(/\\/g, '/').toLowerCase()])].filter(Boolean);
  const out = [];
  for (const { file } of files.sort((a, b) => b.at - a.at).slice(0, MAX_BY_NOTES)) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const low = text.toLowerCase();
    if (forms.some((f) => text.includes(f) || low.includes(f.toLowerCase()))) out.push(file);
  }
  return out;
}

// Writes the brief, or nothing when no report has a note: { brief ('' when not written), notes, removed }.
// A new brief starts a new check: the last one's answer and list are moved aside (removed: their names), and the
// old brief too when no note is left, so --record can never give the last round's verdicts again.
export function writeBrief({ notes, reports, repo, transcript }) {
  if (!isDir(notes)) throw usage('no such notes folder: ' + notes);
  if (repo !== undefined && !isDir(repo)) throw usage('no such repo folder: ' + repo);
  for (const file of reports) if (!isFile(file)) throw usage('no such report: ' + file);
  // This check's own files are never a reviewer report: one named here would be removed below.
  const own = [BRIEF, REPORT, LIST].map((name) => path.resolve(notes, name).toLowerCase());
  for (const file of reports) if (own.includes(path.resolve(file).toLowerCase())) throw usage(`${file} is this check's own file, not a reviewer report`);
  const scan = loadScan();
  // The reports' notes, always read: an empty or unreadable report is refused here too, and a long note is given in full.
  const fromReports = collectNotes(reports, scan.reportNotes, scan.wholeNotes);
  let found = '', skipped = '';
  if (transcript !== undefined) found = findTranscript({ transcript });
  else if (repo !== undefined) {
    const candidates = transcriptCandidates(repo).slice(0, MAX_SESSIONS);
    found = candidates.find((c) => sessionHolds(c, scan, fromReports)) || '';
    if (!found && candidates.length) skipped = candidates[0];
  }
  // With --repo (the printed step gives it), and no log of the repo's folders holding these notes: by the notes path.
  if (transcript === undefined && repo !== undefined && !found) {
    const tried = new Set(transcriptCandidates(repo).slice(0, MAX_SESSIONS).map((c) => path.resolve(c).toLowerCase()));
    // Review (2026-11-30): only a log where these notes are still open: an earlier session of the same task, where they
    // were closed, would say nothing is left to check while this session still holds them open.
    found = transcriptsByNotes(notes).filter((c) => !tried.has(path.resolve(c).toLowerCase()))
      .find((c) => sessionHolds(c, scan, fromReports) && guardNotes(c, scan).length > 0) || '';
    if (found) skipped = '';
  }
  // The session's open notes, as the guards number them; none open (or no transcript): the reports' own K numbering.
  const all = found ? guardNotes(found, scan) : [];
  // 2026-12-07 (task 1): a note whose test failed on the reviewed code (note-check.mjs --red, on the newest pin) is confirmed:
  // it is not sent to the checker. Only with the guards' numbers: a K number is not the note the red run named.
  const pinNow = newestPin(notes);
  const red = all.length && pinNow ? redNotes(notes, pinNow, pinNow.splitPr) : new Map();
  const leftOut = all.filter((g) => red.has(g.n)).map((g) => ({ ...g, red: red.get(g.n) }));
  const open = all.filter((g) => !red.has(g.n));
  const unmatched = open.length ? fromReports.filter((r) => !open.some((g) => g.text === oneLine(r.text))) : [];
  for (const g of open) {
    const r = fromReports.find((x) => oneLine(x.text) === g.text);
    if (r && r.cut) Object.assign(g, { cut: r.cut, whole: r.whole, from: r.from });
  }
  // 2026-11-19: with the session log of these notes the brief always uses NOTE numbers. When every note of the
  // reports is a note of that session and none is open, nothing is left to check (they came back as K notes before).
  // A log that does not hold these notes is not their log: the K numbering stands, as with no log.
  const closed = found && !all.length && sessionHolds(found, scan, fromReports) ? fromReports : [];
  const list = open.length ? open : closed.length || leftOut.length ? [] : fromReports;
  const numbering = open.length ? found : '';
  const removed = [REPORT, LIST, ...(list.length ? [] : [BRIEF])].filter((name) => keepOld(notes, name));
  // Review (2026-11-30): the last brief (replaced below) and its file fingerprint go aside with them, silently.
  if (list.length) keepOld(notes, BRIEF);
  keepOld(notes, FILES);
  if (!list.length) return { brief: '', notes: list, removed, transcript: '', unmatched: closed, skipped, bound: true, leftOut };
  const brief = path.join(notes, BRIEF);
  const code = repo === undefined ? { top: '', code: '' } : codeState(repo);
  // 2026-11-18: every --brief run has its own generation, and a bound one saves the fingerprint of the repository's files.
  const state = readGenerations(notes);
  const generation = state.issued + 1;
  const at = Date.now();   // 2026-11-18 (repair 3): a file git does not list is shown unchanged by its modified time against this
  const files = code.code ? fileFingerprint(code.top) : null;
  const kept = files ? briefBlobs(code.top) : null;
  const text = buildBrief({ repo, notes: list, transcript: numbering, code, generation });
  writeGenerations(notes, { issued: generation, recorded: state.recorded });
  fs.writeFileSync(brief, text);
  if (files) fs.writeFileSync(path.join(notes, FILES), JSON.stringify({ brief: briefIds(text).written, generation, root: code.top, at, files, ...(kept || {}) }));
  return { brief, notes: list, removed, transcript: numbering, unmatched, skipped, bound: !!code.code, generation, leftOut };
}

// The kind of a brief line, without the asks mark: { kind, asks? }.
const kindOf = (raw) => (raw.endsWith(ASKS_MARK) ? { kind: raw.slice(0, -ASKS_MARK.length), asks: true } : { kind: raw });
// The K lines of a brief, in order: { n, kind, from, text }.
export function parseBrief(text) {
  const out = [];
  for (const l of String(text).split(/\r?\n/)) {
    let m = /^K(\d+) · (.+?) · from (.+?) · (.*)$/.exec(l);
    if (m) { out.push({ n: Number(m[1]), ...kindOf(m[2]), from: m[3], text: m[4].trim() }); continue; }
    m = /^NOTE (\d+) · (.+?) · (.*)$/.exec(l);
    if (m) out.push({ n: Number(m[1]), ...kindOf(m[2]), text: m[3].trim(), guard: true });
  }
  return out;
}

// A report line without its list mark or heading mark, and without the marks (bold, backticks, quotes) that
// open it: { text, close }. The same marks are taken off the line's end when they are there. When they are not,
// they close inside the line ("**REFUTED K2** — …", "**REFUTED K2 —** …"): close names them. Marks inside the
// evidence are never touched, so a code span or a bold file name in it stays whole.
function unwrap(line) {
  const l = line.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '').replace(/^(?:#{1,6}|>)\s+/, '');
  const open = /^[`*_"]+/.exec(l);
  if (!open) return { text: l, close: '' };
  const rest = l.slice(open[0].length);
  const close = [...open[0]].reverse().join('');
  return rest.endsWith(close) ? { text: rest.slice(0, -close.length).trimEnd(), close: '' } : { text: rest, close };
}
// "<VERDICT> K<n> — <evidence>"; "K 3", "REFUTED: K2", a number in backticks, and - or : for the dash are read too.
const VERDICT = /^(CONFIRMED|REFUTED|UNSURE)([`*_]*)\s*:?\s*[`*_]*(NOTE\s+|K\s*)?(\d+)([`*_]*)\s*(?:[—–:-]+\s*)?(.*)$/i;
// The instruction quoted back: its placeholders are no evidence, and "K<n>" is no note number.
const PLACEHOLDER = /<(?:file:line[^>]*|what could not be checked)>/i;

// The line that names the brief the agent read: "BRIEF <id>". "Brief id: <id>" and marks around it are read too.
const BRIEF_ID = /^BRIEF(?:\s+ID)?\s*[:#—–-]?\s*[`*_"]*([0-9a-f]{8})(?![0-9a-z])/i;

// The generation the agent's BRIEF lines repeat ("BRIEF 1a2b3c4d g3"), in order; a line with no g part gives none.
const BRIEF_GENERATION = /^BRIEF(?:\s+ID)?\s*[:#—–-]?\s*[`*_"]*[0-9a-f]{8}[`*_"]*[ \t]+g(\d{1,9})(?![0-9a-z])/i;
export function answerGenerations(text) {
  const out = [];
  for (const row of String(text).split(/\r?\n/)) {
    const m = BRIEF_GENERATION.exec(unwrap(row.slice(0, MAX_ROW)).text);
    if (m) out.push(Number(m[1]));
  }
  return out;
}

// Every brief id the agent's answer names, in order.
export function answerIds(text) {
  const ids = [];
  for (const row of String(text).split(/\r?\n/)) {
    const m = BRIEF_ID.exec(unwrap(row.slice(0, MAX_ROW)).text);
    if (m) ids.push(m[1].toLowerCase());
  }
  return ids;
}

// The agent's answer: Map of note number → { verdict, evidence }. The last line for a note wins.
// A brief with the guards' numbers is answered "CONFIRMED 41 — ..." ("NOTE 41" and "K41" are read too); a K brief
// needs the K, as before, so a prose line such as "CONFIRMED 3 files ..." is no verdict there.
export function parseVerdicts(text, guard = false) {
  const verdicts = new Map();
  for (const row of String(text).split(/\r?\n/)) {
    const { text: line, close } = unwrap(row.slice(0, MAX_ROW));
    const m = VERDICT.exec(line);
    if (!m || PLACEHOLDER.test(m[6]) || (!guard && !m[3])) continue;
    // The line's opening marks, closed neither after the verdict nor after the number, close after the separator.
    const closedEarly = !close || m[2].includes(close) || m[5].includes(close);
    const evidence = closedEarly || !m[6].startsWith(close) ? m[6] : m[6].slice(close.length);
    verdicts.set(Number(m[4]), { verdict: m[1].toUpperCase(), evidence: evidence.trim() });
  }
  return verdicts;
}

// One note with its answer: { n, kind, text, verdict (CONFIRMED | REFUTED | UNSURE), label, evidence }.
// REFUTED needs evidence, a file and line and 12 characters or more: without it the note is UNSURE, so it is
// never set aside on the agent's word alone ("............" and "it is not true." were both accepted).
export function judge(note, answer) {
  if (!answer) return { ...note, verdict: 'UNSURE', label: 'UNSURE (no verdict)', evidence: '' };
  const shown = answer.evidence.length >= MIN_EVIDENCE && FILE_LINE.test(answer.evidence);
  if (answer.verdict === 'REFUTED' && !shown) return { ...note, verdict: 'UNSURE', label: 'UNSURE (refuted without evidence)', evidence: answer.evidence };
  return { ...note, verdict: answer.verdict, label: answer.verdict, evidence: answer.evidence };
}

export const checkLine = (r) => `${tag(r)} · ${r.label} · ${r.kind} · ${r.text}${r.evidence ? ' — ' + r.evidence : ''}`;

export function renderCheck({ brief, report, recorded, rows }) {
  return [
    '# Note check — each review note, checked against the code before any fix', '',
    `Brief: ${slash(brief)}`,
    `Report: ${slash(report)}`,
    `Recorded: ${recorded}`, '',
    'No note is closed here (rule 5). CONFIRMED: fix it with a test. UNSURE: not proven either way; check the missing fact first (a reproducer, or the file the checker could not read), fix it only when the fact holds; a product choice is not asked now: take the safe default and record it as your decision (notes.mjs decide --kind mine) for the end list.',
    rows.length && rows.every((r) => r.guard)
      ? 'REFUTED: build no fix; the note is closed by its own refuted line with this evidence, a Blocker too (never a Question: the user decides those).'
      : 'REFUTED: build no fix and do not ask now; record it with this evidence as your decision (notes.mjs decide --kind mine) for the end list, where the user\'s words close it.',
    ...(rows.some(isQuestion) ? [QUESTION_LIST_RULE] : []),
    rows.length && rows.every((r) => r.guard) ? GUARD_RULE : K_RULE, '',
    ...rows.map(checkLine), '',
  ].join('\n');
}

export function recordCheck({ report, notes, now = new Date() }) {
  const brief = path.join(notes, BRIEF);
  // The agent's answer counts only for a brief this script wrote: its K numbers are the brief's.
  if (!isFile(brief)) throw usage(`no ${BRIEF} in ${notes}: run --brief first and launch the line it prints`);
  if (!isFile(report)) throw usage('no such report: ' + report);
  const briefText = readText(brief);
  const list = parseBrief(briefText);
  if (!list.length) throw usage(`${brief} has no K line: run --brief again`);
  // And only for the brief on disk now: K1 of an older brief is another note. The answer names the brief it
  // was written for; an answer that names none, or another one, is not recorded.
  const { generation, written, made, code, root, unbound } = briefIds(briefText);
  if (!written || written !== made) throw usage(`${brief} does not carry the id of its notes (an older release wrote it, or it was changed since): run --brief again and launch the line it prints`);
  const answer = readReport(report);
  const ids = answerIds(answer);
  if (!ids.length) throw usage(`${report} has no '${idLine(written)}' line, so it does not say which brief the agent read: its K numbers may be other notes. Nothing recorded: launch the check again from the LAUNCH line of --brief.`);
  const other = ids.find((id) => id !== written);
  if (other) throw usage(`${report} answers brief ${other}; the brief in ${notes} is ${written}: the K numbers are not the same notes. Nothing recorded: launch the check again from the newest brief.`);
  // 2026-11-18 (scoped staleness): two runs of --brief for the same notes and code share one id, so an older saved answer
  // could be recorded after a newer one. Every run has a generation: an answer for an older generation than the newest
  // recorded (or than the brief on disk) is refused.
  const recorded = readGenerations(notes).recorded;
  const said = answerGenerations(answer);
  // 2026-11-18 (repair 4): a brief with a run number needs it in the answer: an answer with no g part could be an older run's.
  if (generation && !said.length) throw usage(`${report} names the brief but not the run: write '${idLine(written, generation)}' as the first line (the g${generation} part is the run number). Nothing recorded: launch the check again from the LAUNCH line of --brief.`);
  const old = said.find((g) => g < Math.max(recorded, generation));
  if (old !== undefined) throw usage(`${report} was written for generation ${old} of this check; generation ${Math.max(recorded, generation)} ${recorded > generation ? 'is already recorded' : 'is the brief in ' + notes}: an older answer never replaces a newer one. Nothing recorded: launch the check again from the newest brief.`);
  if (generation && recorded > generation) throw usage(`the brief in ${notes} is generation ${generation}, but generation ${recorded} is already recorded: an older check never replaces a newer one. Nothing recorded: run --brief again and launch the line it prints.`);
  const guard = list.every((k) => k.guard);
  const verdicts = parseVerdicts(answer, guard);
  if (!list.some((k) => verdicts.has(k.n))) {
    throw usage(`${report} has no CONFIRMED, REFUTED or UNSURE line for ${guard ? 'any NOTE of the brief' : `K1..K${list.length}`}: the check did not run. Save the agent's final message there and record again.`);
  }
  let rows = list.map((k) => judge(k, verdicts.get(k.n)));
  // 2026-11-18 (scoped staleness): the answer counts for the files it cites, not for the whole code. A REFUTED verdict
  // stands only when every file the note's line and the evidence name is unchanged since the brief; otherwise the note
  // is UNSURE and gets no author line. Other code that changed (a plainly right note fixed meanwhile) changes nothing.
  const changedNotes = [];
  // 2026-11-18 (recheck by the other engine): a REFUTED answer is accepted only when the cited files are SHOWN unchanged.
  // Not bound (no code line, whatever else the brief says), or no cited name that is a file of the repository: nothing is shown.
  const unshown = [];
  if (!code) {
    rows = rows.map((r) => {
      if (r.verdict !== 'REFUTED') return r;
      unshown.push(tag(r));
      return { ...r, verdict: 'UNSURE', label: UNBOUND_LABEL };
    });
  } else {
    if (!proof) throw usage(`the code fingerprint cannot be loaded (${proofError}): the brief is bound to code, and this install cannot check it. Install the gate scripts of the same release.`);
    const top = proof.toplevelOf(root);
    const side = readJson(path.join(notes, FILES));
    const saved = side && side.brief === written && side.files && typeof side.files === 'object' ? side.files : null;
    rows = rows.map((r) => {
      if (r.verdict !== 'REFUTED') return r;
      let changed = !saved || !top;   // no fingerprint of that brief, or no repository now: nothing shows the files unchanged
      const since = side && Number.isFinite(side.at) ? side.at : undefined;
      if (!changed) {
        const state = citedState(top, saved, [r.text, r.evidence], since);
        // 2026-12-07 (task 1): a change that touches no line the note or the evidence names leaves the answer standing.
        const cut = [r.text, r.evidence].some((t) => String(t || '').length >= CUT_CHARS);
        changed = state.changed.length > 0 && (cut || !untouched(top, side, state.changedCites));
      }
      if (!changed) {
        // The note's own text may name a line that is gone (a typo, an old line): only the answer's citations must all be shown.
        const { found, unresolved } = citedState(top, saved, [r.evidence], since);
        if (!found || unresolved) {
          unshown.push(tag(r));
          return { ...r, verdict: 'UNSURE', label: found ? UNSHOWN_FILE_LABEL : NO_FILE_LABEL };
        }
      }
      if (!changed) return r;
      changedNotes.push(tag(r));
      return { ...r, verdict: 'UNSURE', label: CHANGED_LABEL };
    });
  }
  const out = path.join(notes, LIST);
  fs.writeFileSync(out, renderCheck({ brief, report: path.resolve(report), recorded: now.toISOString(), rows }));
  if (generation) writeGenerations(notes, { issued: Math.max(readGenerations(notes).issued, generation), recorded: Math.max(recorded, generation) });
  return { out, rows, answer, unbound, changedNotes, unshown };
}

// The guards' own reader of a note checker's answer (hooks/lib/transcript-scan.js, REFUTED_RE and readRefutations),
// copied because the hooks do not export it; a test runs every answer shape through the real scanner. Gives the
// evidence the guards would hold for note n, or '' when they would not read note n as refuted from this answer.
const GUARD_FENCED = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
// Kept word for word with the guards' REFUTED_RE and FILE_LINE: no "K" before the number (a K number belongs to a
// brief, not to the guards), and evidence that names a file and a line.
const GUARD_REFUTED = /^[ \t]*(?:(?:[-*•]|\d{1,3}[.)]|#{1,6}|>)[ \t]+)?[`*_ \t]*REFUTED:?[ \t]+(?:NOTE[ \t]+)?[`*_]*(\d{1,4})[`*_]*[ \t]*(?:[—–:]|-)[ \t]*[`*_]*[ \t]*(\S.*)$/gim;
const GUARD_FILE_LINE = /\w\.\w+[`*_"']*:\d+/;
// 2026-11-17: the checker's last verdict for a note wins in the guards: a later CONFIRMED or UNSURE line for n
// withdraws an earlier refutation (the guards' NOT_REFUTED_RE, word for word). Repair (2026-11-17): as wide as the
// script's own VERDICT reader; m[1] holds the numbers of the line ("1 and 2").
const GUARD_NOT_REFUTED = /^[ \t]*(?:(?:[-*•]|\d{1,3}[.)]|#{1,6}|>)[ \t]+)?[`*_ \t]*(?:CONFIRMED|UNSURE)[`*_]*[ \t]*:?[ \t]*[`*_]*(?:NOTE[ \t]+|K[ \t]*)?[`*_]*(\d{1,4}(?:(?:[ \t]*,[ \t]*|[ \t]+(?:and|&)[ \t]+)(?:K[ \t]*)?\d{1,4})*)(?!\d)/gim;
export function guardEvidence(answer, n) {
  const raw = String(answer || '').replace(/\r/g, '');
  // 2026-11-18: a REFUTED line is read outside code blocks only (blanked in place, so places stay the same); a CONFIRMED
  // or UNSURE line is read in one too, as it only withdraws, exactly as the guards do.
  const text = raw.replace(GUARD_FENCED, (b) => b.replace(/[^\n]/g, ' '));
  const verdicts = [...[...text.matchAll(GUARD_REFUTED)].map((m) => ({ at: m.index, m })), ...[...raw.matchAll(GUARD_NOT_REFUTED)].map((m) => ({ at: m.index, m, other: true }))]
    .sort((a, b) => a.at - b.at);
  let held = '';
  for (const { m, other } of verdicts) {
    if (other) { if (m[1].match(/\d+/g).some((x) => Number(x) === n)) held = ''; continue; }
    if (Number(m[1]) !== n) continue;
    const evidence = m[2].replace(/[`*_\s]+$/, '').trim();
    if (!held && evidence.length >= 12 && GUARD_FILE_LINE.test(evidence)) held = evidence;
  }
  return held;
}

const VALUED = ['--notes', '--reports', '--repo', '--record', '--transcript', '--red', '--side', '--test'];
const OPTIONS = ['--brief', '--local', ...VALUED];
function parse(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--brief') { o.brief = true; continue; }
    if (k === '--local') { o.local = true; continue; }
    if (!VALUED.includes(k) || argv[i + 1] === undefined) throw usage('Unknown or empty option: ' + k);
    if (k === '--red') { (o.red = o.red || []).push({ mark: argv[++i].trim(), tests: [] }); continue; }
    if (k === '--test') { (o.tests = o.tests || []).push(argv[++i]); if (o.red) o.red[o.red.length - 1].tests.push(argv[i]); continue; }
    o[k.slice(2)] = argv[++i];
  }
  if ([o.brief, o.record, o.red !== undefined].filter(Boolean).length !== 1) throw usage('give one of --brief, --record <report> or --red N<n>');
  if (o.red !== undefined) {
    if (!o.notes) throw usage('--red needs --notes <dir>, the task\'s notes folder');
    if (o.reports !== undefined || o.repo !== undefined || o.transcript !== undefined) throw usage('--reports, --repo and --transcript go with --brief; --red takes the repository from task.json');
    // 2026-12-22 (owner, 1.6.5): several notes in one call. A --test belongs to the --red before it. With one note every
    // --test is that note's, wherever it stands, as before. A call that can be read in two ways is refused whole.
    const several = o.red.length > 1;
    if (several && o.tests && o.tests.length > o.red.reduce((sum, r) => sum + r.tests.length, 0)) throw usage('with several notes each --test belongs to the --red before it: write --red N1 --test "<its test>" --red N2 --test "<its test>", with no --test before the first --red');
    if (several && o.side !== undefined) throw usage('--side is for one note: with several, name the side on the note it belongs to, as --red N1@<side>');
    o.asks = o.red.map((r) => {
      const m = /^(?:NOTE\s*|N)?(\d{1,4})(?:@(.+))?$/i.exec(r.mark);
      if (!m) throw usage(`--red takes one of the guards' note numbers, as N8, not '${r.mark}'`);
      if (m[2] !== undefined && o.side !== undefined) throw usage(`name the side of NOTE ${m[1]} once: --side or N${m[1]}@<side>`);
      // A title left out makes the next option its value (--test --local): in the long form that option is no title.
      const eaten = several && r.tests.find((t) => OPTIONS.includes(t.trim()));
      if (eaten) throw usage(`the --test of NOTE ${m[1]} is '${eaten.trim()}', an option of this tool: give the title of the note's test (a test with that very title: name its group too, as "<group> > ${eaten.trim()}")`);
      const tests = (several ? r.tests : o.tests || []).map((t) => t.trim()).filter((t) => t && !/^<.*>$/.test(t));
      if (!tests.length) throw usage(`--red needs --test "<the title of the note's test>" (the whole title, with or without its groups)${several ? `: NOTE ${m[1]} has none` : ''}`);
      return { n: Number(m[1]), tests, side: m[2] === undefined ? o.side : m[2].trim() };
    });
    const twice = o.asks.find((a, i) => o.asks.some((b, j) => j < i && b.n === a.n));
    if (twice) throw usage(`NOTE ${twice.n} is given twice: put all its --test titles after one --red N${twice.n}`);
    return o;
  }
  if (o.side !== undefined || o.local || o.tests) throw usage('--side, --test and --local go with --red');
  if (!o.notes) throw usage((o.brief ? '--brief' : '--record') + ' needs --notes <dir>');
  if (o.brief && !o.reports) throw usage('--brief needs --reports <file1,file2,...>');
  if (o.record && (o.reports !== undefined || o.repo !== undefined)) throw usage('--reports and --repo go with --brief');
  if (o.record && o.transcript !== undefined) throw usage('--transcript goes with --brief');
  // An empty --repo resolved to the current folder, and the brief named that folder to the agent as the repo.
  if (o.repo === '') throw usage('--repo names no folder');
  if (o.transcript === '') throw usage('--transcript names no file');
  return o;
}

const USAGE = 'Usage: node note-check.mjs --brief --notes <dir> --reports <file1,file2,...> [--repo <path>] [--transcript <file.jsonl>]\n' +
  '       node note-check.mjs --record <report file> --notes <dir>\n' +
  '       node note-check.mjs --red N<n> --test "<the title of its test>" --notes <dir> [--side <name>] [--local]\n' +
  '       node note-check.mjs --red N<n>[@<side>] --test "<its test>" --red N<m>[@<side>] --test "<its test>" ... --notes <dir> [--local]\n';

// What the author may write for a refuted note that has a guard number; a Blocker too since 2026-12-07 (owner, test 10
// problem 10). Printed only when the guards' own reader takes the checker's line as a refutation of this note (2026-11-17:
// nine answer shapes this script read were not read by the guards, and the printed line was then refused).
const authorLine = (r, answer) => {
  if (!r.guard || isQuestion(r)) return '';
  const held = guardEvidence(answer, r.n);
  return held ? `THE AUTHOR MAY NOW WRITE: NOTE ${r.n}: refuted — ${held}\n`
    : `NOTE ${r.n}: the guards cannot read the checker's line as a refutation: ask the checker to restate it as a plain line \`REFUTED ${r.n} — <file:line that makes the claim false>\` (no code block, no marks inside the line) and record again.\n`;
};

async function main() {
  try {
    const o = parse(process.argv.slice(2));
    const notes = path.resolve(o.notes);
    if (o.red !== undefined) { process.exitCode = await redRun({ notes, asks: o.asks, local: !!o.local }); return; }
    // 2026-12-07 (task 1): the notes a red run confirmed, named once; they are not in the brief.
    const leftOutLines = (b) => (b.leftOut || []).map((g) => `LEFT OUT: NOTE ${g.n} — its test failed on the reviewed code (${slash(g.red.log || RED)}): confirmed; close it with its fixed line\n`).join('');
    // 2026-12-07 (task 3): the exact red run of a note fixed before or while the check runs.
    const redLine = () => `RED RUN for a note you fix now (several notes: one command, with --red and --test once for each; ${RED_HINT}): ${redCommand(notes, '<n>')}\n`;
    if (o.brief) {
      const reports = o.reports.split(',').map((s) => s.trim()).filter(Boolean).map((p) => path.resolve(p));
      if (!reports.length) throw usage('--reports names no file');
      const b = writeBrief({ notes, reports, repo: o.repo === undefined ? undefined : path.resolve(o.repo), transcript: o.transcript === undefined ? undefined : path.resolve(o.transcript) });
      const removed = b.removed.length ? `MOVED ASIDE: ${b.removed.join(', ')} into ${slash(path.join(notes, LAST_DIR))} (the last check's files, kept to read: a new --brief starts a new check)\n` : '';
      if (!b.notes.length) { process.stdout.write('NOTE CHECK: no note to check\n' + leftOutLines(b) + b.unmatched.map((u) => `NOT AN OPEN NOTE OF THE SESSION (already closed there): ${u.kind} · ${oneLine(u.text)}\n`).join('') + removed); return; }
      const report = quote(slash(path.join(notes, REPORT)));
      process.stdout.write(`NOTE CHECK BRIEF: ${slash(b.brief)} · ${b.notes.length} note(s)${b.transcript ? ` · the guards' NOTE numbers, from ${slash(b.transcript)}` : ''}\n` +
        launchLine(b.brief, b.notes.every((k) => k.guard)) + '\n' +
        (b.bound ? '' : NOT_BOUND + '\n') +
        `THEN: save the agent's final message as ${report}, then run: node ${quote(slash(path.join(here, 'note-check.mjs')))} --record ${report} --notes ${quote(slash(notes))}\n` +
        (b.skipped ? `NUMBERING: no session in ${slash(path.dirname(b.skipped))} holds these notes, so K numbers are used (pass --transcript <file.jsonl> for the guards' NOTE numbers)\n` : '') +
        b.unmatched.map((u) => `NOT AN OPEN NOTE OF THE SESSION (left out of the brief): ${u.kind} · ${oneLine(u.text)}\n`).join('') +
        leftOutLines(b) + (b.notes.every((k) => k.guard) ? redLine() : '') +
        removed);
    } else {
      const { out, rows, answer, unbound, changedNotes, unshown } = recordCheck({ report: path.resolve(o.record), notes });
      const confirmed = rows.filter((r) => r.guard && r.verdict === 'CONFIRMED' && !isQuestion(r)).map((r) => r.n);
      const count = (verdict) => rows.filter((r) => r.verdict === verdict).length;
      const refuted = rows.filter((r) => r.verdict === 'REFUTED');
      // 2026-11-18 (user decision): a Question is never refuted: the user sees it with the checker's view and its
      // recommended answer, and the user's words close it. No line for the author to write.
      // 2026-12-12 (PR 2 item 5, D5): the user sees it on the end list, never in the middle of the task (END_LIST_MARK).
      const ask = (r) => (isQuestion(r)
        ? `${END_LIST_MARK}${tag(r)} · ${r.text} — Question, the checker's view (${r.label}): ${r.evidence || 'no view given'}\n`
        : r.verdict === 'REFUTED' ? `${END_LIST_MARK}${tag(r)} · ${r.text} — refuted: ${r.evidence}\n` + authorLine(r, answer) : '');
      // On stderr, so the result lines stay as they were (2026-11-18, audit 3 repair): the answer is not tied to any code.
      if (unbound) process.stderr.write(NOT_BOUND + '\n');
      process.stdout.write(`NOTE CHECK: ${rows.length} note(s) — ${count('CONFIRMED')} confirmed, ${refuted.length} refuted, ${count('UNSURE')} unsure\n` +
        rows.map(ask).join('') +
        // 2026-11-19 (groups): each group with the verdict of every number of it. The ready answer of each refuted
        // number is its own THE AUTHOR MAY NOW WRITE line above; a split group is said to be split.
        placeGroups(rows).map((g) => {
          const of = g.notes.map((n) => rows.find((r) => r.n === n));
          const split = new Set(of.map((r) => r.verdict)).size > 1;
          return `GROUP ${g.id} · ${g.place} · ${of.map((r) => tag(r) + ' ' + r.verdict).join(', ')} — ${split ? 'split: the checker judged these texts differently' : 'one verdict'}; answer every number of the group by its own verdict\n`;
        }).join('') +
        (unshown.length ? `NOT SHOWN UNCHANGED: ${unshown.join(', ')} — nothing shows the code it cites unchanged since the brief (see the label in the list): its REFUTED does not stand; no author line\n` : '') +
        (changedNotes.length ? `CHANGED SINCE THE BRIEF: ${changedNotes.join(', ')} — the code it cites changed: check again (its REFUTED does not stand; no author line)\n` : '') +
        (refuted.some((r) => !isQuestion(r)) ? refutedRule(rows) + '\n' : '') +
        // 2026-12-07 (task 3): the confirmed notes' red run, the exact command (one for all, 1.6.5); never a hand-made probe.
        (confirmed.length ? redStep(notes, confirmed) : '') +
        (rows.length && rows.every((r) => r.guard) ? GUARD_RULE : K_RULE) + '\n' +
        `WRITTEN: ${slash(out)}\n`);
    }
  } catch (error) {
    process.stderr.write('NOTE CHECK: ' + error.message + '\n' + USAGE);
    process.exitCode = 2;
    if (!(error instanceof UsageError)) process.stderr.write(String(error.stack || '') + '\n');
  }
}

if (isMain(import.meta.url)) runMain(main);
