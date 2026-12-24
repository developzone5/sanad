#!/usr/bin/env node
// notes.mjs — one list of the review notes with the guards' own numbers, and one command to answer them.
//
// 2026-11-19: the author called the scanner by hand 7 times in two days to see which notes the guards still held
// open, 27 notes were about 13 problems, and a question known at 10:47 was asked at 11:29. This tool reads the
// session log with the scanner's own reader (hooks/lib/transcript-scan.js), so its numbers are the guards' NOTE
// numbers, and it asks the scanner before it prints an answer line. It adds no filter and closes nothing itself:
// a note is closed only by the line the guards read, exactly as when the author types it.
//
//   node notes.mjs list [--open] [--json]            the notes, each with number, kind, state, seat, place and text.
//       Notes that name the same file and line form a group G<k>. Every text stays visible and every note keeps
//       its own number. --open: only the notes the guards hold open.
//   node notes.mjs answer [--fixed N19,G3 --what "<what changed and its test>"]
//                         [--user N12 (--decision D3 | --words "<the owner's exact words>")] [--refuted N7]
//       Asks the scanner with the same lines (openNotesAfter). A note that would stay open: its reason is printed,
//       nothing is printed as an answer, exit 1. Else one `NOTE <n>: …` line per note number, on stdout.
//   node notes.mjs ask                               one ASK NOW list: each open Question, each open note that asks
//       the user, each open (RARE) note with no decision; the note's mark [N12] is in the question.
//   node notes.mjs decide --kind note|design|drop-line|one-job|outside|push-now --words "<the owner's exact words>"
//                         [--for N12,N14] [--question "<what was asked>"] --notes <dir>
//       One decision record in <notes>/decisions.json (notes-dir.mjs). Kind note asks the scanner first: words the
//       owner did not type after the report are refused. No guard reads the record.
//   node notes.mjs decide --kind mine --words "<the choice>" --why "<the reason>" --notes <dir>
//       The builder's own choice after the owner's go: prints DECIDED: <choice> — <reason>. No owner words, no note.
//   node notes.mjs verdict --review|--gate           the REVIEW or GATE line with its numbers counted from the
//       scanner's notes and the lines file. With an open note it prints FAIL and names it.
//   node notes.mjs scope --for N1,N2 --words "<the owner's exact words>" <source>
//       2026-12-15 (owner, 1.5.0 item 4): one scope rule of the owner ("anything about X is not this PR") closes every
//       note the builder names, checked exactly as answer --user --words; he is not asked again for each note.
//   node notes.mjs summary <source>                  2026-12-15 (item 15): the review in plain lines (also under list).
//   node notes.mjs ask-yn --question "<the yes/no question, ending with ?>" [--for "<action target>"] --notes <dir>
//   node notes.mjs yes-no --words "<the owner's whole reply>" --notes <dir> [<source>]
//       2026-12-15 (owner, 1.5.0 item 29): Sanad saves its own yes/no question just before it asks; the owner's whole newest
//       typed reply, right after a message whose last line is that question, that is a plain yes or no of the fixed lists, is
//       a full answer: the question is recorded with the answer in <notes>/yes-no.json. Only a yes approves (family 28).
// Where the notes come from, on every command: --transcript <file.jsonl>, or --repo <path> (the session of that
// repository), or --notes <dir> alone (the repository its task.json names), or --reports <file1,file2,...> alone
// on a host with no session log (the tool numbers the notes itself, and every answer is marked "not checked
// against the session"). verdict with no flag prints the review line; --kind design-choice is --kind design.
// Exit 0: done. 1: an answer or a decision the guards would not accept, or a FAIL verdict. 2: usage error.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain, runMain } from './is-main.mjs';
import { loadScan, codexSession, findTranscript, transcriptCandidates, sessionHolds, readReport, placeOf, PLACE as NOTE_PLACE, placeGroups, LIST as CHECK_LIST, newestPin, owedRed, redStep } from './note-check.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `notes.mjs — one list of the review notes with the guards' own numbers, and one command to answer them.
Usage: node notes.mjs list [--open] [--json] <source>
       node notes.mjs answer [--fixed N19,G3 --what "<what changed and its test>"] [--user N12 (--decision D3 | --words "<the owner's exact words>")] [--refuted N7] <source>
       node notes.mjs ask <source>
       node notes.mjs decide --kind note|design|drop-line|one-job|outside|push-now --words "<the owner's exact words>" [--for N12,N14] [--question "<what was asked>"] --notes <dir>
       node notes.mjs decide --kind mine --words "<the choice>" --why "<the reason>" --notes <dir>
       node notes.mjs verdict --review|--gate <source>
       node notes.mjs scope --for N1,N2 --words "<the owner's exact words>" <source>
       node notes.mjs summary <source>
       node notes.mjs ask-yn --question "<the yes/no question, ending with ?>" [--for "<action target>"] --notes <dir>
       node notes.mjs yes-no --words "<the owner's whole reply>" --notes <dir> [<source>]
<source>: --transcript <file.jsonl>, --repo <path>, --notes <dir> alone, or --reports <file1,file2,...> on a host with no session log.
Exit 0: done. 1: an answer or a decision the guards would not accept, or a failing verdict. 2: usage error.
Example: node {script} list --open --notes /work/notes/shop-142`);

// The notes folder map (task.json, decisions.json) of the same release. An install that lacks it still lists and
// answers notes; a command that needs it then says what is missing.
let store = null, storeError = '';
try { store = await import('./notes-dir.mjs'); } catch (error) { storeError = String(error && error.message).split('\n')[0]; }
// 2026-12-16 (Codex review PR 113, family 23, G14): the split's one reader (split.mjs readSplit), for splitCurrent. Run as the
// entry script, split.mjs waits on its own main, which imports this file: an import of split.mjs here would then wait for
// itself and never end (an unsettled top-level await), so it is not loaded then (no split step is printed there).
let splitTool = null, splitError = '';
if (isMain(new URL('./split.mjs', import.meta.url).href)) splitError = 'split.mjs is the running script';
else { try { splitTool = await import('./split.mjs'); } catch (error) { splitError = String(error && error.message).split('\n')[0]; } }
// 2026-12-16 (Codex review PR 113, family 24): a review pin carries its split PR (`pr`); only the current PR's pins count.
// The rule is review-brief.mjs pinsOf and splitPrOf, kept here in the same words: review-brief.mjs loads red-proof.mjs,
// which reaches this file (check-ticket-lines.mjs → split.mjs → notes.mjs), so loading it here would make a cycle
// (red-proof-nothing.test.mjs). A pin with no `pr` is PR 1's; no split (null from readSplit): every pin counts. A bad
// split.json throws (readSplit), never read as "every pin".
function currentPins(notesDir, pins) {
  if (!splitTool || typeof splitTool.readSplit !== 'function') throw usage(`the review pins of ${slash(notesDir)} cannot be read per PR (split.mjs: ${splitError || 'no readSplit'}): install the gate scripts of the same release`);
  const split = splitTool.readSplit(notesDir);
  const current = split && !split.restored && Number.isInteger(split.current) ? split.current : 0;
  return current ? (pins || []).filter((p) => p && (Number.isInteger(p.pr) ? p.pr : 1) === current) : (pins || []);
}
// 2026-12-16 (Codex review PR 113, family 3): no failure is credited as old. Round 3 (hand-over item 40): the end list names
// each test file the task's last failed suite run found failing alone here and alone on the base commit (old-failures.mjs,
// both by the runs' own receipts), while HEAD is still the commit it ran on. The suite stays failed either way.
export const OLD_FAILURE_WORDS = 'old failure, not from this change';
export const OLD_FAILURES_FILE = 'old-failures.json';
export function oldFailuresOf(notesDir) {
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(notesDir, OLD_FAILURES_FILE), 'utf8'));
    if (rec.kind !== 'sanad-old-failures' || !Array.isArray(rec.files)) return [];
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: rec.top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return head === rec.head ? rec.files.filter((f) => typeof f === 'string') : [];
  } catch { return []; }
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const NOT_CHECKED = 'not checked against the session';
export const KINDS = ['note', 'design', 'drop-line', 'one-job', 'outside', 'push-now', 'mine'];
// 2026-11-29 (owner, task 1): after the owner's go, a choice that has the builder's pick and can be undone is no question.
// The builder saves it as kind mine with its reason. It is never the owner's word and closes no note; the PR text and
// the final report list it, so the owner can overturn it.
export const MINE = 'mine';
export const MINE_SOURCE = 'the builder (not the owner)';
// The printed steps name the design decision `design-choice` (as the git config key sanad.designChoice): the same kind.
const KIND_ALIAS = { 'design-choice': 'design' };
// 2026-12-12 (owner, PR 2 FAST PATH item 5: "Accept the owner's short reply"): an owner reply of any length counts (one
// word such as "go", "yes", "ok" or "تم"); it needs one character that is not a space. Words under this length count only
// as the owner's whole newest message (WHOLE_MESSAGE: "yes" alone, never "yes" inside "yes, but not now"); words of this
// length or more are found inside an owner message, as before. The guards' own user line (transcript-scan.js
// applyOutcome) keeps its 8-character floor: the push guard is not changed here.
export const MIN_WORDS = 8;
const MAX_SESSIONS = 20;
// The sizes whose full suite is left to the repo's CI when the CI runs every side's suite (item 2, gateRecords).
export const CI_EVERY_SIZE = ['small', 'medium', 'big'];
const RARE = /\(RARE\)/i;
// A rare note is a known limit only when its text shows no effect on access, security, saved data or a ticket line.
const RARE_EFFECT = /\b[TC]\d+\b|\b(?:tickets?|security|access|permissions?|data loss|saved data|delete[sd]?|deleting)\b/i;
export const isRare = (n) => RARE.test(String((n && n.text) || '')) && !RARE_EFFECT.test(String((n && n.text) || ''));

class UsageError extends Error {}
const usage = (message) => new UsageError(message);
const slash = (p) => String(p).replace(/\\/g, '/');
// One shell word for Git Bash, as steps.mjs q (2026-12-09, owner: "every path in a printed command is quoted"): a space,
// a dollar sign or a quote in a path stays as it is.
const quote = (p) => (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(String(p)) ? String(p) : `'${String(p).replace(/'/g, `'\\''`)}'`);
// 2026-12-15 (owner, 1.5.0 item 22: "Write every command in the form of the shell it will run in"): text in double quotes for
// Git Bash / bash: a backslash, a double quote, a $ and a backtick are escaped, so bash gives the text back as it is.
export const dq = (s) => `"${String(s).replace(/[\\"$`]/g, '\\$&')}"`;
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// The groups of a list: open notes with the same place (no case), two or more, numbered G1.. by their first note.
// The place rule and the grouping are note-check.mjs's own (placeOf, placeGroups), so the note check brief shows
// the same groups. Each note of a group gets `group`. A group hides nothing: it only names note numbers.
export { placeOf };
export function groupNotes(notes) {
  for (const n of notes) delete n.group;
  const groups = placeGroups(notes.filter((n) => n.state === 'open'));
  for (const g of groups) for (const n of notes) if (g.notes.includes(n.n)) n.group = g.id;
  return groups;
}

// The notes of report files, numbered by this tool (a host with no session log): every note of every report, in
// order, none merged. A report not in the NOTES shape gives one Blocker first, with the guards' own text (reportProblem).
function reportFileNotes(files, scan) {
  const out = [];
  for (const file of files) {
    if (!isFile(file)) throw usage('no such report: ' + file);
    const text = readReport(file);
    const classes = [];
    const read = scan.reportNotes(text, classes);
    const seat = path.basename(file);
    // 2026-12-09: the report's own content, so a saved answer holds for this report only (REPORT_ANSWERS).
    const report = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
    if (typeof scan.reportProblem !== 'function') throw usage("the hooks' scanner has no reportProblem: install the hooks of the same release as this script.");
    const problem = scan.reportProblem(text);
    if (problem) out.push({ kind: 'Blocker', text: problem, seat, report });
    // A hygiene note is set aside (state 'hygiene'), by the scanner's own rule (hygieneNote).
    for (const [i, n] of read.entries()) {
      const hygiene = typeof scan.hygieneNote === 'function' && scan.hygieneNote(n.kind, classes[i], n.text, n.asks);
      out.push({ kind: n.kind, text: n.text, whole: scan.wholeNotes(text)[i], seat, report, ...(n.asks ? { asks: true } : {}), ...(n.endList ? { endList: true } : hygiene ? { hygiene: true } : {}) });
    }
  }
  return out;
}

// 2026-12-09 (owner; speed part 1 owner list item 2, note 3 of the last re-check): a host with report files and no
// readable session log (a task run in Codex). The notes come from the finished report files of the task's notes folder,
// and an answer given there is saved in it, so a fixed Bug no longer reads as open. On a host with a session log the
// guards read the answers from the log, and nothing here is used. An answer is saved for its report file, that file's
// content and the note's text: the same text in another report, or in this file rewritten by a later round, is open.
export const REPORT_ANSWERS = 'report-answers.json';
// A finished report: its RECOMMEND line, with the marks the scanner accepts too (transcript-scan.js FAIL_VERDICT:
// `**RECOMMEND: FAIL**`, a list mark, a heading). Review by Codex (2026-12-09, note 1): a bold FAIL report was left out.
const FINISHED = /^[ \t]*(?:(?:[-*•]|\d{1,3}[.)]|#{1,6}|>)[ \t]+)?[`*_]*RECOMMEND:[`*_ \t]*(?:PASS|FAIL)(?![|\w])/m;
export function reportFilesOf(folder) {
  let names = [];
  try { names = fs.readdirSync(folder); } catch { return []; }
  // 2026-12-12 (Codex review PR 111 F3): the second reviewer's reports (second-review.md, second-bigfix-<r>.md) are the
  // other engine's reports of a Claude task with no Codex here; "ready" counts them (sanad.mjs otherPrefixes), so their
  // notes are read too.
  // 2026-12-12 (Codex re-check, PR 111 N7): of the second-*.md files only the second reviewer's own reports are read:
  // second-review.md and second-bigfix-<r>.md, as sanad.mjs reads them (otherReports, bigFixRead). Any other one (an old
  // copy such as second-review-old.md, a hand-made file) is no report of this task, and its notes never read as open.
  const secondOwn = (n) => !/^second-/i.test(n) || /^second-(?:review|bigfix-\d+)\.md$/i.test(n);
  return names.filter((n) => /\.md$/i.test(n) && (/^(?:codex|claude|second)-/i.test(n) || n === RECHECK_REPORT) && secondOwn(n))
    .map((n) => path.join(folder, n))
    .filter((f) => { try { return isFile(f) && FINISHED.test(readReport(f)); } catch { return false; } })
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs || a.localeCompare(b));
}
/**
 * 2026-12-20 (Codex attack on PR 117): the finished report files, written after `after` (ms, the last review's pin), that
 * fail the change while a note of theirs is not in `list` (this session's notes): a FAIL nobody read is no passed review.
 * Each as "<file name> <why>". The second read: a note answered "fixed" needs a code change after it, so a report on this
 * very commit that gives it again found it again; the scanner keeps one note for the same words, so this says it.
 * `again` false (2026-12-22, 1.6.5 addition U): the reports of the rounds before the last pin, whose fixed notes the pinned
 * commit fixes: only a report whose notes nobody read is named.
 */
export function unreadReports(folder, after, list, { again = true } = {}) {
  // The whole words of a finding (`text` is cut at 300 characters, so two findings could share one answer).
  const key = (n) => `${n.kind}\0${oneLine(n.whole || n.text)}`;
  const scan = loadScan(), state = new Map((list || []).map((n) => [key(n), n.state]));
  const out = [];
  for (const f of reportFilesOf(folder)) {
    if (!(fs.statSync(f).mtimeMs > after) || !/RECOMMEND:[`*_ \t]*FAIL/.test(readReport(f))) continue;
    const states = reportFileNotes([f], scan).filter((n) => !n.hygiene).map((n) => state.get(key(n)));
    if (states.includes(undefined)) out.push(`${path.basename(f)} fails the change and its notes are not read in this session: read the file, then answer each note`);
    else if (again && states.includes('fixed')) out.push(`${path.basename(f)} finds again what was answered as fixed: fix it, then the re-check reads it again`);
  }
  return out;
}
// 2026-12-16 (family 29): the uncut text and its report (file hash, or "<log>#<seq>"); a saved answer, its number too.
const answerKey = (n) => `${n.seat}\0${n.report}\0${oneLine(n.whole || n.text)}`;
const answerRowKey = (n) => `${answerKey(n)}\0#${n.n}`;
// 2026-12-16 (Codex review PR 113, family 29: G2, G4): a note's number moves when the list is read again (another report,
// a new round), so anything saved for a note (a decision's notes, a plain-findings entry, a scope rule) keeps the note's
// identity beside its number: this short hash of answerKey (its seat, its report and its text). A reader uses a saved
// entry only when the identity matches the note of now; else it is missing and the owner is asked again.
export const noteKey = (n) => crypto.createHash('sha256').update(answerKey(n || {})).digest('hex').slice(0, 16);
function readReportAnswers(folder) {
  try { const j = JSON.parse(fs.readFileSync(path.join(folder, REPORT_ANSWERS), 'utf8')); return Array.isArray(j.answers) ? j.answers.filter((a) => a && typeof a.key === 'string') : []; } catch { return []; }
}
function saveReportAnswers(folder, rows) {
  const had = readReportAnswers(folder).filter((a) => !rows.some((r) => r.key === a.key));
  fs.writeFileSync(path.join(folder, REPORT_ANSWERS), JSON.stringify({ answers: [...had, ...rows] }, null, 2) + '\n');
}

// Each note with number, seat, kind, state (open | fixed | user | refuted | none | hygiene), answer and place, for this tool, the
// re-check brief and the printed steps. An array; it also carries: source ('session' | 'reports'), transcript,
// groups, checked (false with no session log) and scan (the scanner's own result, for a session).
// transcript: the session log; else repo: the newest session of that repository that holds the reports' notes
// (or, with no reports, that holds any note); else reports alone. Throws a usage error when no notes can be read.
// notes: the task's notes folder. With no transcript, repo or report it names the repository (its task.json).
export function sessionNotes({ repo, transcript, reports = [], notes } = {}) {
  const scan = loadScan();
  const files = reports.map((p) => path.resolve(p));
  let since = 0, searched = false, onlyReports = false;
  // 2026-11-29 (owner, task 4 item 16; test 5: a listing from report files renumbered every note and dropped the
  // answers already given): with report files alone, the session that holds their notes is looked up first, through
  // the task's repository (--notes) or the folder the tool runs in. Found: the notes keep the session's numbers and
  // answers, and the list holds only the notes of those reports. Not found: the files are numbered, as before.
  if (transcript === undefined && repo === undefined && files.length) {
    let task = null;
    if (notes && store) { try { task = store.readTask(path.resolve(notes)); } catch { task = null; } }
    let here = '';
    if (!task) { try { here = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { here = ''; } }
    if (task && task.repo) { repo = task.repo; const started = Date.parse(task.startedAt || ''); if (Number.isFinite(started)) since = started; }
    else if (here) repo = here;
    onlyReports = repo !== undefined;
  }
  if (transcript === undefined && repo === undefined && !files.length && notes) {
    if (!store) throw usage(`the task of ${slash(notes)} cannot be read (notes-dir.mjs: ${storeError}): give --repo <path> or --transcript <file.jsonl>`);
    const task = store.readTask(path.resolve(notes));
    if (!task) throw usage(`the notes cannot be read: ${slash(notes)} has no task.json that names the repository; give --repo <path>, --transcript <file.jsonl> or --reports <file1,file2,...>`);
    repo = task.repo;
    // A session log that was not written since the task started is another task's: it is never read for this one.
    const started = Date.parse(task.startedAt || '');
    if (Number.isFinite(started)) since = started;
  }
  // Review by Codex (2026-12-09, note 3): the printed command names --repo (sanad.mjs gives --repo and --notes). The task's
  // folder and its start are read here too; a session log written before that start is another task's. When no log was
  // written since the start and the folder holds finished report files, the reports are the notes (a Codex host); the
  // search of the logs below is as before in every other case.
  let taskFolder = '', taskSince = since;
  if (transcript === undefined && repo !== undefined && !files.length && store) {
    try { taskFolder = notes ? path.resolve(notes) : typeof store.taskDirOf === 'function' ? store.taskDirOf(path.resolve(repo)) || '' : ''; } catch { taskFolder = ''; }
    if (taskFolder && !taskSince) { try { const s = Date.parse(store.readTask(taskFolder)?.startedAt || ''); if (Number.isFinite(s)) taskSince = s; } catch { taskSince = 0; } }
  }
  let found = '', logsOfTask = 0;
  if (transcript !== undefined) found = findTranscript({ transcript });
  else if (repo !== undefined) {
    if (typeof scan.scanTranscript !== 'function') throw usage("the hooks' scanner has no scanTranscript: install the hooks of the same release as this script.");
    const candidates = transcriptCandidates(repo).slice(0, MAX_SESSIONS).filter((c) => { try { return fs.statSync(c).mtimeMs >= since; } catch { return false; } });
    logsOfTask = candidates.filter((c) => { try { return fs.statSync(c).mtimeMs >= taskSince; } catch { return false; } }).length;
    const wanted = files.length ? reportFileNotes(files, scan) : null;
    searched = true;
    if (!files.length && taskFolder && logsOfTask === 0 && reportFilesOf(taskFolder).length) candidates.length = 0;
    found = candidates.find((c) => (wanted ? sessionHolds(c, scan, wanted) : ((scan.scanTranscript(c) || {}).reviewNotes || []).length > 0)) || '';
    // A clean review writes no note. The newest session log of the task with a readable scan and zero notes is a
    // known, EMPTY list (sanad.mjs reads it the same way), so the verdict can go on to its other checks.
    if (!found && !wanted) {
      found = candidates.find((c) => { try { const r = scan.scanTranscript(c); return !!r && Array.isArray(r.reviewNotes) && r.reviewNotes.length === 0; } catch { return false; } }) || '';
    }
  }
  let list;
  if (found) {
    const r = scan.scanTranscript(found) || {};
    const seats = r.reviewNoteSeats || [];
    const ofReports = onlyReports ? new Set(reportFileNotes(files, scan).map((n) => oneLine(n.text))) : null;
    list = (r.reviewNotes || []).map((n, i) => ({
      n: n.n, seat: seats[i] || 'reviewer', report: `${slash(found)}#${(r.reviewNoteSeqs || [])[i]}`, ...(n.whole ? { whole: n.whole } : {}), kind: n.kind, state: n.outcome || 'open',
      // The scanner keeps the note check's evidence of a refuted note; the words of a fixed or user line are not kept.
      answer: n.outcome === 'refuted' ? n.evidence || '' : '',
      place: placeOf(n.text), text: oneLine(n.text), ...(n.asks ? { asks: true } : {}), ...(n.problem ? { problem: n.problem } : {}),
    })).filter((n) => !ofReports || ofReports.has(n.text));
    // searched: the log was found by search, not named: the caller shows which one was read.
    // partial (review, 2026-11-29): only the notes of the given reports are listed; a verdict never reads such a list.
    Object.assign(list, { source: 'session', transcript: found, checked: true, scan: r, searched, ...(ofReports ? { partial: true } : {}) });
  } else {
    // 2026-12-09: no session log here at all (a Codex host): the task's notes folder (--notes, or the work tree's task)
    // gives its finished report files, and the answers saved for them (REPORT_ANSWERS). A session log that exists but
    // holds no note never comes here (a known, empty list above), so a Claude host reads the log as before.
    let folder = '';
    if (notes) folder = path.resolve(notes);
    else if (repo !== undefined && store && typeof store.taskDirOf === 'function') { try { folder = store.taskDirOf(path.resolve(repo)) || ''; } catch { folder = ''; } }
    // Review by Codex (2026-12-09, note 3): "no session log" is no log of THIS task: one written before the task started
    // is another task's (the search above leaves it out), so it never hides the folder's reports.
    const own = !files.length && folder && transcript === undefined && logsOfTask === 0 ? reportFilesOf(folder) : [];
    const read = files.length ? files : own;
    if (!read.length) throw usage(repo !== undefined ? `no session log of ${slash(repo)} holds a review note: pass --transcript <file.jsonl>, or --reports <files> on a host with no session log` : 'the notes cannot be read: give --transcript <file.jsonl>, --repo <path> or --reports <file1,file2,...>');
    const saved = folder ? new Map(readReportAnswers(folder).map((a) => [a.key, a])) : new Map();
    list = reportFileNotes(read, scan).map((n, i) => {
      const a = saved.get(answerRowKey({ ...n, n: i + 1 })), was = n.endList ? 'end-list' : n.hygiene ? 'hygiene' : 'open';
      // Install check (2026-12-09): a saved answer is no message the guards read, so the note may be answered again (the
      // new answer replaces it, as before answers were saved); `was` keeps the rules of the note's own state.
      return { n: i + 1, seat: n.seat, report: n.report, ...(n.whole ? { whole: n.whole } : {}), kind: n.kind, state: a ? a.state : was, ...(a ? { saved: true, was } : {}), answer: a ? a.answer : '', place: placeOf(n.text), text: oneLine(n.text), ...(n.asks ? { asks: true } : {}) };
    });
    Object.assign(list, { source: 'reports', transcript: '', checked: false, scan: null, folder });
  }
  list.groups = groupNotes(list);
  list.notes = list;
  return list;
}

// "N19,N25,G3" (also "19", "NOTE 19") as note numbers, a group as each of its notes. An unknown mark is refused.
export function resolveTargets(spec, list) {
  const out = [];
  for (const raw of String(spec || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const g = /^G(\d+)$/i.exec(raw);
    if (g) {
      const group = list.groups.find((x) => x.id === 'G' + Number(g[1]));
      if (!group) throw usage(`no group ${raw.toUpperCase()} among the open notes: run list --open for the groups of now`);
      out.push(...group.notes);
      continue;
    }
    const m = /^(?:NOTE\s*|N)?(\d{1,4})$/i.exec(raw);
    if (!m) throw usage(`'${raw}' is no note mark: write N<number> or G<number>`);
    out.push(Number(m[1]));
  }
  return [...new Set(out)];
}

// 2026-12-07 (task 4): the way to answer a note past the reviewer's five, and why the words were refused for one.
export const PAST_FIVE_WAY = 'a note past the reviewer\'s five waits for the owner\'s end list: after the owner answers, write it with --user N<n> --words "<the owner\'s exact words>" (or --decision D<n>)';
export const PAST_FIVE_WORDS = 'a note past the reviewer\'s five is answered with the owner\'s words: these are not in any message the owner typed in this session (words under 8 characters count only as the owner\'s whole newest message)';
const isQuestion = (n) => /^Question$/i.test(n.kind) || n.asks === true;
// The owner's words as they go between the quotes of a user line: one line, and no quote mark inside (the guards
// read up to the first closing quote). With a quote mark inside, the longest part without one is used.
export function quotable(words) {
  const flat = oneLine(words);
  if (!/["“”]/.test(flat)) return flat;
  return flat.split(/["“”]/).map((s) => s.trim()).sort((a, b) => b.length - a.length)[0] || '';
}

// The answer lines for a selection, judged by the scanner: { lines: [{ n, line }], refused: [{ n, reason }] }.
// sel: { fixed: [n], what, user: [n], words, refuted: [n] }. With no session log nothing can be asked: only the
// rules that need no log are applied (a Question is never refuted, the text floors).
// 2026-12-07 (owner, bench 10 problem 10): a Blocker the note check refuted is closed by its refuted line; a Blocker the
// check did not refute still needs a fix or the owner's words. With a session log the scanner's own rule decides
// (hooks/lib/transcript-scan.js applyOutcome and giveVerdict): this tool adds no rule of its own there.
export const REFUTE_OWNER = 'a Question (or a note that asks the owner) is never closed as refuted: the owner decides it';
export const SHORT_OPEN_NOTE = `a one-word reply cannot close an open reviewer note: the push guard reads a user line only with ${MIN_WORDS} characters or more of the owner's words. Record the owner's whole message, his words as he typed them, with --words "<his whole message>"; when his whole message is shorter, the note stays open until it is fixed or he answers it in a sentence`;
// 2026-12-16 (Codex review PR 113, family 28): the two "not sure" reasons of an owner answer that is not counted.
export const NOT_SURE_NO_LOG = "NOT SURE — no session log shows that the owner typed these words (report files alone check nothing), so they close no note and save no decision: ask him in the session, then answer again";
export const NOT_SURE_REPLY = "NOT SURE — a plain yes/no word counts only as the owner's whole newest message, his plain yes to Sanad's own saved yes/no question (ask-yn), with nothing written after it: ask him once more";
export function judgeAnswers(list, sel) {
  const scan = loadScan();
  const byN = new Map(list.map((n) => [n.n, n]));
  const lines = [], refused = [];
  const refutable = (list.scan && list.scan.reviewRefutable) || [];
  const later = [];
  const add = (n, line, kind) => {
    const note = byN.get(n);
    if (!note) { refused.push({ n, reason: 'no such note in ' + (list.source === 'session' ? 'this session' : 'these reports') }); return; }
    const state = note.saved ? note.was : note.state;
    // 2026-12-07 (owner, speed part 2 task 4; test 9 problem 10): a note past the reviewer's five waits for the owner's end
    // list; once the owner answered, it is answered with the owner's words (a user line), never as fixed or refuted. The
    // words must be in a message the owner typed; with no session log to read (report files only) they are not checked.
    if (state === 'end-list') {
      if (kind !== 'user') { refused.push({ n, reason: PAST_FIVE_WAY }); return; }
      const said = quotable(sel.words || '');
      // Review round 1: typed after the note was given (its text in the session log), not words of an earlier answer.
      const typed = !said ? false : sel.ownerSaid ? sel.ownerSaid(said, note.text, n) : null;
      // 2026-12-16 (Codex review PR 113, family 28, G1): words no session log shows (no log to read) close no note.
      if (typed === true) { lines.push({ n, line }); later.push(n); return; }
      refused.push({ n, reason: typed === null ? NOT_SURE_NO_LOG : PAST_FIVE_WORDS });
      return;
    }
    if (state !== 'open') { refused.push({ n, reason: 'already closed (' + note.state + ')' }); return; }
    // 2026-12-16 (Codex review PR 113, family 28: G1, G9): the owner's words close an open note only when a session log
    // shows them (sel.ownerSaid: ownerWords). With report files alone (no session log) nothing is checked, so nothing
    // closes: NOT SURE. A plain yes/no word ("approved", quoted or not) counts only as his exact yes to the question saved
    // for this note (ask-yn --for "note N<n>").
    if (kind === 'user' && quotable(sel.words || '') && quotable(sel.words || '').length >= MIN_WORDS && (!list.checked || yesNoOf(unquoted(sel.words)))) {
      const typed = sel.ownerSaid ? sel.ownerSaid(quotable(sel.words), note.text, n) : null;
      if (typed !== true) { refused.push({ n, reason: typed === null || !list.checked ? NOT_SURE_NO_LOG : NOT_SURE_REPLY }); return; }
    }
    // Review F7 (2026-12-12): the guards read a user line on an OPEN note only with 8 characters or more of the owner's
    // words, in a session (transcript-scan.js applyOutcome; the push guard is not changed). A one-word reply ("go", "ok", "تم") is
    // accepted everywhere else, but it cannot close an open reviewer note: the refusal says so and names the way.
    // 2026-12-12 (Codex review PR 110 F7): the report-files path (a Codex host, no session log) took "ok" and closed the
    // note; the same 8-character floor holds there too, so both engines close an open note by the same rule.
    if (kind === 'user' && quotable(sel.words || '') && quotable(sel.words || '').length < MIN_WORDS) { refused.push({ n, reason: SHORT_OPEN_NOTE }); return; }
    lines.push({ n, line });
  };
  for (const n of sel.fixed || []) add(n, `NOTE ${n}: fixed${sel.noBehavior ? ', no behavior change' : ''} — ${oneLine(sel.what || '')}`, 'fixed');
  for (const n of sel.user || []) add(n, `NOTE ${n}: user — "${quotable(sel.words || '')}"`, 'user');
  for (const n of sel.refuted || []) add(n, `NOTE ${n}: refuted — ${oneLine(((refutable.find((x) => x.n === n) || {}).evidence) || "no note check refuted this note")}`, 'refuted');
  // A past-five note is closed for the guards already: its owner line is a record, judged above, not by the guards' rules.
  const judged = lines.filter((l) => !later.includes(l.n));
  if (list.source === 'session') {
    const still = scan.openNotesAfter(list.scan, judged.map((l) => l.line).join('\n'));
    for (const l of judged) {
      const open = still.find((x) => x.n === l.n);
      if (open) refused.push({ n: l.n, reason: open.problem || 'the guards did not read the line as an answer (a code block mark in the text?)' });
    }
  } else {
    for (const l of judged) {
      const note = byN.get(l.n);
      // 2026-12-07 (owner, bench 10 problem 10): a Blocker the note check refuted closes with its refuted line, as any note
      // the check refuted; a Question (or a note that asks the owner) still needs the owner's words.
      if ((sel.refuted || []).includes(l.n)) refused.push({ n: l.n, reason: isQuestion(note) ? REFUTE_OWNER : 'only a note the note check refuted can be closed as refuted, and this host has no session log that shows the note check' });
      else if ((sel.fixed || []).includes(l.n) && oneLine(sel.what || '').length < 12) refused.push({ n: l.n, reason: 'a fixed line must say what changed and its test (12 characters or more)' });
      else if ((sel.user || []).includes(l.n) && !quotable(sel.words || '')) refused.push({ n: l.n, reason: "a user line needs the user's exact words in quotes" });
    }
  }
  return { lines, refused: refused.sort((a, b) => a.n - b.n) };
}

// The decision store of the notes folder (notes-dir.mjs, loaded once at the top of this file). A missing module
// is a named error when a command needs it, never an empty list.
async function decisionStore() {
  if (!store) throw usage(`the decision store cannot be loaded (notes-dir.mjs: ${storeError}): install the gate scripts of the same release`);
  return store;
}
const asList = (d) => (Array.isArray(d) ? d : (d && (d.decisions || d.items || d.list)) || []);
const wordsOf = (d) => String((d && (d.words ?? d.ownerWords ?? d.owner ?? d.answer)) || '');
const notesOf = (d) => ((d && (d.notes ?? d.noteNumbers ?? d.for)) || []).map((x) => Number(String(x).replace(/^\D+/, ''))).filter(Number.isFinite);
export async function readDecisionList(notesDir) {
  if (!notesDir) return [];
  if (!isDir(notesDir)) throw usage('no such notes folder: ' + notesDir);
  const store = await decisionStore();
  return asList(store.readDecisions(notesDir)).map((d) => ({ id: String(d.id || ''), kind: String(d.kind || ''), words: wordsOf(d), notes: notesOf(d), noteKeys: noteKeysOf(d), raw: d }));
}
// Family 29 (2026-12-16): each saved note number with its saved identity ('' when the record has none, as an older one).
const noteKeysOf = (d) => {
  const keys = Array.isArray(d && d.keys) ? d.keys : [];
  return ((d && (d.notes ?? d.noteNumbers ?? d.for)) || []).map((x, i) => ({ n: Number(String(x).replace(/^\D+/, '')), key: typeof keys[i] === 'string' ? keys[i] : '' })).filter((p) => Number.isFinite(p.n));
};
/** True when decision d was saved for note number n with this identity; a saved number alone is no match. */
export const decisionCovers = (d, n, key) => Boolean(key) && ((d && d.noteKeys) || []).some((p) => p.n === Number(n) && p.key === key);

// The ASK NOW list: { ask: [{ n, mark, kind, text, rare, recommended }], decided: [{ n, id, words }], added: [...] }.
// asked: the texts of the notes an earlier end list asked (end-list.json). Once the end list was asked, a note past the
// five found later is no new question: it goes to `added` (2026-12-07, bench 10 "Stops for the owner" item 3).
// recorded: an end list was asked, even one with no note past the five (only a Question): a note past the five found
// after it is added too, never a second owner stop (review of owner task 8, finding 1).
export function askList(list, decisions = [], views = new Map(), asked = [], recorded = asked.length > 0, done = new Map()) {
  const ask = [], decided = [], added = [], closed = [];
  for (const n of list) {
    // 2026-12-16 (Codex review PR 113, family 29, G2): a decision covers a note only by its number AND its identity
    // (noteKey); a renumbered list never shows another note as DECIDED.
    const key = noteKey(n);
    // A note set aside for the end list (2026-11-30, task 2) is asked here once, with the owner's other questions.
    if (n.state === 'end-list') {
      const d = decisions.find((x) => decisionCovers(x, n.n, key));
      if (d) { decided.push({ n: n.n, id: d.id, words: d.words }); continue; }
      // 2026-12-09 (owner, sanad-last-4 item 5): a note whose work is done (endListDone) is no question: it is named as done.
      if (done.has(n.n)) { closed.push({ n: n.n, text: n.text, why: done.get(n.n) }); continue; }
      const row = { n: n.n, key, mark: `[N${n.n}]`, kind: n.kind, text: n.text, rare: false, later: true, recommended: views.get(n.n) || 'leave it for a separate PR (fix now only on your word)' };
      if (recorded && !asked.includes(key)) { added.push(row); continue; }
      ask.push(row);
      continue;
    }
    if (n.state !== 'open') continue;
    const rare = isRare(n);
    if (!isQuestion(n) && !rare) continue;
    const d = decisions.find((x) => decisionCovers(x, n.n, key));
    if (d) { decided.push({ n: n.n, id: d.id, words: d.words }); continue; }
    const recommended = views.get(n.n) || (rare && !isQuestion(n)
      ? 'name it in the PR text as a known limit (fix now only on your word)'
      : '<write your recommended answer here before you send this>');
    ask.push({ n: n.n, key, mark: `[N${n.n}]`, kind: n.kind, text: n.text, rare, recommended });
  }
  return { ask, decided, added, closed };
}

// The safe default of an item that waits for the end list (item 5, 2026-12-12): its recommended answer, or, with none
// written yet, no change for that point until the owner answers (nothing is done that the answer could undo).
export const NO_CHANGE_DEFAULT = 'no change for this point until the owner answers at the end';
export const safeDefault = (a) => (a && a.recommended && !/^<.*>$/.test(String(a.recommended).trim()) ? a.recommended : NO_CHANGE_DEFAULT);

// 2026-12-09 (owner, sanad-last-4 item 5; test 12 end list, item 3): the end list asked the owner about N8 (a Settings test
// that unmounts before the switch), though the fix round had already changed that test. A note set aside for the end list
// whose work is done is not asked: git shows a code line of its file changed (3 lines either way of its line) between the
// reviewed commit (the last full review pin) and the commit the newest re-check after it read (review by Codex, 2026-12-09,
// note 5: a change no re-check read, or a comment or blank line only, is no sign the work is done). It is printed as DONE
// (not asked), so the owner still sees it. A note that names no file:line, a file git cannot place, no re-check after the
// review, or no such change is asked as before. Which wins: this rule wins over "every note past the five is asked once at
// the end"; a note with the owner's decision stays DECIDED, as before.
// Returns Map(n → why). No pin, no repo or a git error: an empty map (every note is asked, as before).
const COMMENT_LINE = /^\s*(?:$|\/\/|\/\*|\*|#|<!--|--\s)/;
export function endListDone(notesDir, list, repo) {
  const done = new Map();
  if (!notesDir || !repo) return done;
  let pins = [];
  try { pins = JSON.parse(fs.readFileSync(path.join(notesDir, 'review-pin.json'), 'utf8')).pins || []; } catch { return done; }
  // 2026-12-16 (Codex review PR 113, family 24): only the current split PR's pins.
  pins = currentPins(notesDir, pins);
  const sha = (x) => x && /^[0-9a-f]{40,64}$/.test(String(x.commit || ''));
  const at = pins.map((x, i) => (sha(x) && x.kind !== 'recheck' ? i : -1)).filter((i) => i >= 0).pop();
  if (at === undefined) return done;
  const reviewed = pins[at];
  const checked = pins.slice(at + 1).filter((x) => sha(x) && x.kind === 'recheck').pop();
  if (!checked || checked.commit === reviewed.commit) return done;
  const run = (args) => { try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }); } catch { return null; } };
  for (const n of list) {
    if (n.state !== 'end-list') continue;
    const m = /^(.*):(\d+)$/.exec(placeOf(n.text));
    if (!m) continue;
    // A bare file name ("SettingsPage.test.tsx:68") is placed when exactly one tracked file of the reviewed commit has it.
    let file = m[1];
    if (!file.includes('/')) {
      const hits = (run(['ls-tree', '-r', '--name-only', reviewed.commit]) || '').split(/\r?\n/).filter((f) => f === file || f.endsWith('/' + file));
      if (hits.length !== 1) continue;
      file = hits[0];
    }
    const diff = run(['diff', '-U0', reviewed.commit, checked.commit, '--', file]);
    if (!diff) continue;
    const line = Number(m[2]);
    // Each hunk with its own lines: it counts when it lies near the note's line and changes a line that is not a comment.
    const touched = diff.split(/^(?=@@ )/m).some((hunk) => {
      const h = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(hunk);
      if (!h) return false;
      const start = Number(h[1]), count = h[2] === undefined ? 1 : Number(h[2]);
      const near = start <= line + MARGIN && (count === 0 ? start + 1 : start + count - 1) >= line - MARGIN;
      return near && hunk.split(/\r?\n/).slice(1).some((l) => /^[+-]/.test(l) && !COMMENT_LINE.test(l.slice(1)));
    });
    if (touched) done.set(n.n, `git shows a code line near ${file}:${line} changed after the review (${reviewed.commit.slice(0, 12)}), read by the re-check (${checked.commit.slice(0, 12)})`);
  }
  return done;
}
// The task's repository: --repo, else the notes folder's task.json; '' when neither names one.
function taskRepo(o, notesDir) {
  if (o && o.repo) return path.resolve(o.repo);
  if (!notesDir || !store) return '';
  try { return String(store.readTask(notesDir)?.repo || ''); } catch { return ''; }
}
const doneRow = (d) => `DONE (not asked): [N${d.n}] ${d.text} — ${d.why}; name it in the PR text as fixed`;

// 2026-12-07 (owner, bench 10 "Stops for the owner" item 3: one late note past the five, found after the last re-check,
// cost a second owner stop): the end list's record, <notes>/end-list.json. `asked`: the notes past the five an `ask` put
// to the owner (by text: a number can move with a list read from report files). `added`: each note past the five found
// after that, written once, as an added line. Such a note holds no stop and no push (as every note past the five); it
// opens no new owner stop either: the gate prints it and the ship brief names it under Not done, so the owner sees it at
// the push question. The owner's earlier answer (a decision of notes N<n>) never covers it: only words given for its own
// number do (decide --kind note --for N<n>).
// 2026-12-16 (Codex review PR 113, the red-proof cycle): the reader lives in notes-dir.mjs (a leaf module, so split.mjs can
// read the record without loading this file); with no notes-dir.mjs installed, no record can be read: the empty one.
export const END_LIST = 'end-list.json';
export function readEndList(notesDir) {
  return store && typeof store.readEndList === 'function' ? store.readEndList(notesDir) : { asked: [], added: [] };
}
const askedTexts = (record) => record.asked.flatMap((a) => a.notes.map((x) => String((x && x.key) || '')).filter(Boolean));
/** The added lines no decision covers by their own number: [{ n, text, kind, recommended, at }]. */
// Family 29 (2026-12-16): by the added line's saved identity (key); an added line saved without one is still open.
export function openAdded(record, decisions = []) {
  return record.added.filter((a) => !decisions.some((d) => decisionCovers(d, a.n, a.key)));
}
const addedRow = (a) => `END LIST ADDED: [N${a.n}] (past the five, found after the end list was asked) ${a.text} · Recommended: ${a.recommended} — no new stop: it is on the end list's record as an added line; the owner's earlier answer does not cover it: name it in the ship brief under Not done`;
// Each row of `added` not yet on the record (by key) is written on it once. True when the record changed.
function addToEndList(record, added, at) {
  const fresh = added.filter((a, i) => a.key && !record.added.some((x) => x.key === a.key) && added.findIndex((y) => y.key === a.key) === i);
  record.added.push(...fresh.map((a) => ({ n: a.n, key: a.key, kind: a.kind, text: a.text, recommended: a.recommended, at })));
  return fresh.length > 0;
}
const writeEndList = (notesDir, record) => fs.writeFileSync(path.join(notesDir, END_LIST), JSON.stringify({ version: 1, ...record }, null, 2) + '\n');
// The END LIST ADDED lines of a verdict (review of owner task 8, finding 2: a final review adds a note past the five and
// the builder runs the verdict before another ask). Once an end list was asked, each note past the five of this review
// that no decision of its own number covers and that the end list did not ask is written on the record first (once), so
// no such note is left out. No end list asked yet: only the record's own added lines, as before.
async function endListAdded(notesDir, list) {
  let record, decisions;
  try { record = readEndList(notesDir); decisions = await readDecisionList(notesDir); }
  catch { return []; /* no decision store or no notes folder: the ask command names it */ }
  if (record.asked.length) {
    const { added } = askList(list, decisions, checkerViews(notesDir, list), askedTexts(record), true, endListDone(notesDir, list, taskRepo({}, notesDir)));
    if (addToEndList(record, added, new Date().toISOString())) writeEndList(notesDir, record);
  }
  return openAdded(record, decisions).map(addedRow);
}

// The note checker's view of each note, from <notes>/note-check.md (`NOTE <n> · <label> · <kind> · <text> — <view>`).
function checkerViews(notesDir, list) {
  const views = new Map();
  if (!notesDir || !isFile(path.join(notesDir, CHECK_LIST))) return views;
  for (const row of fs.readFileSync(path.join(notesDir, CHECK_LIST), 'utf8').split(/\r?\n/)) {
    const m = /^NOTE (\d+) · (.+?) · /.exec(row);
    const note = m && list.find((n) => n.n === Number(m[1]));
    if (!note) continue;
    const at = row.indexOf(note.text + ' — ');
    if (at >= 0) views.set(note.n, `the note check says ${m[2]}: ${row.slice(at + note.text.length + 3).trim()}`);
  }
  return views;
}

// The T lines of <notes>/lines.md: how many goals the task has. A heading, story, problem or background line Sanad left out
// on its own (check-ticket-lines.mjs LEFT_OUT, 1.6.4 item 5; that file reaches this one, so its pattern is repeated here) is
// no goal.
const LEFT_OUT = /^T\d+\.\s+\[left out on its own: (?:heading|story|problem|background)\]/i;
export function goalCount(notesDir) {
  const file = notesDir && path.join(notesDir, 'lines.md');
  if (!file || !isFile(file)) return null;
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => /^T\d+\.\s/.test(l) && !LEFT_OUT.test(l)).length;
}

// The REVIEW line of loop.md Step 3.5 item 7, counted: bugs = Blocker and Bug notes, fixed = those closed as fixed.
// PASS needs no open note and no untested goal.
export function reviewLine(list, { goals, untested = 0, reviewed = true }) {
  // No finished reviewer run on record: no PASS and no FAIL, the review has not happened.
  if (!reviewed) return { pass: false, open: [], line: NO_REVIEW };
  // A resend request closed by its reviewer's restated report (state 'restated') was a report shape, never a bug.
  const bugs = list.filter((n) => n.state !== 'restated' && /^(?:Blocker|Bug)$/i.test(n.kind));
  const open = list.filter((n) => n.state === 'open');
  const tested = goals - untested;
  const pass = !open.length && untested === 0;
  const names = [...open.map((n) => 'NOTE ' + n.n), ...(untested ? [untested + ' untested goal(s)'] : [])];
  return { pass, open, line: `REVIEW: ${pass ? 'PASS' : 'FAIL'} — bugs ${bugs.length}/${bugs.filter((n) => n.state === 'fixed').length}, goals tested ${tested}/${goals}${tested === goals ? ' ✓' : ''}, untested ${untested}, open: ${names.length ? names.join(', ') : 'none'}` };
}
export const NO_REVIEW = 'REVIEW: INCOMPLETE — no reviewer report on record';
// The GATE line of the gate skill. The tool counts the review and the goals.
// 2026-11-28 (owner, batch b task 1): the gate says yes only on records the guards trust (`trusted`, read by runVerdict
// through trusted.mjs): `tests` a passing evidence receipt of this tree that the session shows and the scanner read as
// passing; `lines` a whole pre-review run that passed on this tree (the ticket lines and places), whose run the session
// shows. With no `trusted` given, nothing is trusted.
// 2026-12-07 (owner, speed part 3 task 1: "the gate asks the builder to type results that the trusted records already
// hold"): the gate judges from the records alone. The typed results (--tests, --build, --attack, --security, --ran) are
// gone: runVerdict refuses them. tests = the trusted receipt, with the counts read from its own log (run-summary.mjs
// testCount); the checks (lint, types, the build when `sanad.build` is set) = the whole pre-review run of this tree; the
// attack and security cases = the proof (every new test failed on the old code) and the review record (both reviewers
// read the security list); ran it = the proof's own run. What only a person can say, the browser check, is printed as
// a named open item after the line, never counted as done.
export const GATE_TYPED = ['tests', 'build', 'attack', 'security', 'ran'];
export function gateLine(list, { goals, untested = 0, reviewed = true, trusted = {} }) {
  if (!reviewed) return { pass: false, open: [], line: NO_REVIEW.replace('REVIEW', 'GATE') };
  const open = list.filter((n) => n.state === 'open');
  const names = [...open.map((n) => 'NOTE ' + n.n), ...(untested ? [untested + ' untested goal(s)'] : [])];
  if (open.length || untested) return { pass: false, open, line: `GATE: FAIL — review ✗, open: ${names.join(', ')}` };
  const t = trusted && typeof trusted === 'object' ? trusted : {};
  const records = [['tests', 'a passing test receipt of this tree'], ['lines', 'a whole pre-review run of this tree'], ['review', 'the review record of HEAD'], ['proof', 'a proof of this tree']].filter(([k]) => !(t[k] && t[k].ok === true));
  if (records.length) return { pass: false, open, line: `GATE: INCOMPLETE — no record: ${records.map(([k, what]) => `${what} (${(t[k] && t[k].why) || 'not read'})`).join('; ')}` };
  const c = t.tests.count;
  if (c && (c.failed > 0 || c.passed === 0)) return { pass: false, open, line: `GATE: FAIL — tests ${c.passed}/${c.total} ✗ (receipt log: ${c.failed} failed): a PASS needs at least one test and no test failing` };
  const counted = c ? `${c.passed}/${c.total} ` : '';
  // 2026-12-09 (owner, sanad.quickUpTo): a quick lane the owner's setting took says so; it is NOT REVIEWED as before.
  const reviewText = t.review.quick ? (t.review.quickBy === 'setting' ? `NOT REVIEWED (quick lane: the owner's setting ${String(t.review.quick)})` : `NOT REVIEWED (go quick: the owner said "${String(t.review.quick).replace(/\s+/g, ' ')}")`) : 'review ✓ (security list read)';
  return { pass: true, open, line: `GATE: PASS — tests ${counted}✓ (receipt: ${t.tests.command || 'seen'}${c ? '' : '; count not read from its log'}), checks ✓ (${t.lines.what || 'the whole pre-review run'}), proof ✓, ${reviewText}, goals ${goals}/${goals} ✓` };
}

/**
 * The gate's review record: the hooks' review record of HEAD (`rr`), or the quick lane's record (`facts.quick`). Review by
 * Codex (2026-12-09): a quick-lane task keeps its quick record also when a review record of HEAD passed, so the gate goes on
 * as the quick lane says and never asks for a reviewer run the quick lane has none of.
 */
export function gateReview(rr, facts) {
  const quick = facts && facts.quick ? { quick: facts.quick.words, ...(facts.quick.by ? { quickBy: facts.quick.by } : {}) } : null;
  if (rr && rr.ok) return { ok: true, ...(quick || {}) };
  return quick ? { ok: true, ...quick } : { ok: false, why: rr ? rr.why : 'no review record' };
}

// The trusted records of the gate (batch b task 1), for the repository's HEAD tree.
export async function gateRecords(o, list) {
  const t = await import('./trusted.mjs');
  const cache = await import('./pre-review-cache.mjs');
  const { execFileSync } = await import('node:child_process');
  const git = (cwd, args) => { try { return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  let repo = o.repo ? path.resolve(o.repo) : '';
  if (!repo && o.notes && store) { try { repo = String(store.readTask(path.resolve(o.notes))?.repo || ''); } catch { repo = ''; } }
  const top = repo ? git(repo, ['rev-parse', '--show-toplevel']) : null;
  const no = (why) => ({ tests: { ok: false, why }, lines: { ok: false, why }, review: { ok: false, why }, proof: { ok: false, why } });
  // 2026-11-28 (owner, task 1 hole 2): the records come only from this repository's own session log, which the tool finds
  // itself; a log or report files the caller names are never read for them.
  if (o.transcript !== undefined || o.reports !== undefined) return no('the gate reads its records only from this repository\'s own session log: run it with --repo or --notes, without --transcript and --reports');
  // Review (task 1 PR): SANAD_PROJECTS_DIR names the folder the session log is looked for in: a log the caller chose.
  if (process.env.SANAD_PROJECTS_DIR) return no('SANAD_PROJECTS_DIR is set, so the session log is one the caller chose: run the gate without it');
  if (!top) return no('no repository named (--repo or --notes)');
  const status = git(top, ['status', '--porcelain', '--untracked-files=all']);
  const tree = status === '' ? git(top, ['rev-parse', 'HEAD^{tree}']) : '';
  if (!tree) return no('uncommitted or untracked work: no record can be for this tree');
  // o.runs (tests only: the command line has no such option) stands for the session's shell calls, as sanad.mjs f.trust.runs.
  const runs = Array.isArray(o.runs) ? o.runs : t.sessionRuns(list.transcript || '');
  // 2026-11-28 (owner, task 1 hole 3): the test receipt is the suite's, chosen as "ready" chooses it: the repository's own
  // git config sanad.suite, else the task's suite (task.json).
  let suite = git(top, ['config', '--local', '--get', 'sanad.suite']) || '', from = suite ? 'git config sanad.suite' : '';
  if (!suite && o.notes && store) { try { suite = String(store.readTask(path.resolve(o.notes))?.suite || ''); from = suite ? 'task.json' : ''; } catch { suite = ''; } }
  const { ranTests } = await import('./test-runs.mjs');
  // 2026-12-07 (owner, bench 10 problem 9): a round call the session shows whose output went to a file counts by the round
  // job's own record (run-record.mjs), and its receipt only beside the scanner's own pass of this tree in that folder (the
  // push guard's condition), as "ready" reads them.
  const runRec = await import('./run-record.mjs');
  const launches = o.launches instanceof Map ? o.launches : runRec.launchTimes(list.transcript || '');
  const rounds = runRec.seenRounds(runs, { top, tree, launches });
  const passing = list.scan && list.scan.passingReceipts;
  const fromRounds = runRec.roundReceipts(rounds, tree);
  // Review (2026-12-07, Codex finding 3): as "ready" reads it, a round receipt counts only beside the scanner's pass of the
  // same command, and the latest result of that command on this tree wins, a direct run's too (run-record.mjs roundReceiptWhy).
  const roundWhyOf = (r, same) => runRec.roundReceiptWhy(r, { passing, runs, same });
  // Review (task 1 PR): the task's facts as "ready" reads them (the lane, the check lines, the proof record).
  let facts = null;
  try { facts = (await import('./sanad.mjs')).readFacts({ repo: top, notes: o.notes ? path.resolve(o.notes) : '' }); } catch { facts = null; }
  // 2026-12-13 (Codex re-check r2, PR 110 F1): the suite's receipt, run directly or by a round, is the one "ready" counts
  // (sanad.mjs ranSuite: the suite's own folder and program), never only the same words (a root suite run under web/).
  const { ranSuite } = await import('./sanad.mjs'), { ranNone } = await import('./run-summary.mjs');
  const isSuite = (r) => ranSuite(r, suite, top, facts ? facts.task : null) && !ranNone(r);
  let seen = suite ? t.seenReceipts(runs, passing).filter((r) => r.source.treeAfter === tree && isSuite(r)) : [];
  const roundSuite = suite && !seen.length ? fromRounds.filter(isSuite) : [];
  const suiteWhy = roundSuite.length ? roundWhyOf(roundSuite[0], isSuite) : '';
  if (roundSuite.length && !suiteWhy) seen = [roundSuite[0]];
  const integration = git(top, ['config', '--get', 'sanad.integration']);
  let base = integration ? 'origin/' + integration : '';
  if (!base && o.notes && store) { try { base = String(store.readTask(path.resolve(o.notes))?.base || ''); } catch { base = ''; } }
  base ||= 'origin/staging';
  const record = cache.readFullRun(top);
  const inputs = o.notes ? cache.notesInputs(cache.BEFORE_PROOF_FILES.map((n) => path.join(path.resolve(o.notes), n))) : '';
  // 2026-12-13 (Codex re-check r2, PR 111 F1): and the record names this task's notes folder by full path.
  const fits = Boolean(o.notes) && cache.fullRunFits(top, record, { tree, inputs, base, notes: path.resolve(o.notes) });
  // Review of light path A (2026-12-01, hole 2): a change that, sized now, is small or text leaves the full suite to CI;
  // its test receipt is then a passing receipt of a side's own test command (the focused tests) on this tree.
  let sizedNow = typeof o.sizedNow === 'string' ? o.sizedNow : '';
  if (!sizedNow && facts && !facts.git.foreign) { try { sizedNow = (await import('./size-check.mjs')).sizeTask({ repo: top, base: facts.base, fresh: true })?.size || ''; } catch { sizedNow = ''; } }
  // Review round 2 (H2, H5): each side's command in its own folder; a text change with no test command takes any passing
  // check of this tree (lint, a build): it has no test to run, and the push guard asks for one evidence check of the tree.
  const sanadTool = await import('./sanad.mjs');
  // 2026-12-12 (owner, PR 2 FAST PATH item 2: "The full suite runs on the project's own GitHub CI for every task size; it
  // runs locally once only when the project's CI lacks it"): small, medium and big alike leave the suite to CI when the
  // repo's CI runs it; otherwise the full suite's own receipt is asked for, as before. A text change still needs no suite.
  // The one rule is sanad.mjs leftToCi, which ready, pr-body and the steps read too (a text size always, an unknown size never).
  // 2026-12-13 (owner, CI answer): "the repo's CI runs it" is the owner's saved yes (sanad.mjs suiteInCi); no CI file is read.
  const ciSize = Boolean(facts) && sanadTool.leftToCi(sizedNow, CI_EVERY_SIZE.includes(sizedNow) ? sanadTool.suiteInCi(top) : null);
  const sidesNow = ciSize ? sanadTool.sidesOfTask(facts.task).map((x) => ({ test: x.test, cwd: path.resolve(top, String(x.cwd || '.')) })) : [];
  const focus = sidesNow.map((x) => x.test);
  // 2026-12-19 (owner, 1.6.3 item 4): not left to CI and no whole run: the tests chosen for the change, as "ready" counts
  // them (sanad.mjs seenSuiteState). With none chosen, a side's own test command must have passed here.
  const allSides = facts ? sanadTool.sidesOfTask(facts.task).map((x) => ({ test: x.test, cwd: path.resolve(top, String(x.cwd || '.')) })) : [];
  const part = facts && suite && !ciSize && !seen.length && (facts.suite.covered || facts.suite.choice)
    ? sanadTool.seenSuiteState({ top, task: facts.task, mark: suite, base: facts.base, tree, runs, passing, launches, trees: facts.suite.trees, broken: facts.suite.broken }) : null;
  // 2026-12-20 (Codex attack on PR 117): a side's run a round record holds counts here as in "ready"; and the counts of every
  // chosen run are added up below, never the first one's alone.
  const isSide = (r) => allSides.some((x) => ranTests(r, x, top));
  const sideRun = part && part.done && !part.receipts.length ? t.seenReceipts(runs, passing).find((r) => r.source.treeAfter === tree && isSide(r)) || fromRounds.find((r) => isSide(r) && !roundWhyOf(r, isSide)) : null;
  const covered = part && part.done ? part.receipts[0] || sideRun || null : null;
  const textOnly = ciSize && !sidesNow.length && ['tiny', 'text'].includes(sizedNow);
  const onTree = ciSize && !seen.length ? t.seenReceipts(runs, passing).filter((r) => r.source.treeAfter === tree) : [];
  let seenFocus = sidesNow.length ? onTree.filter((r) => sidesNow.some((x) => ranTests(r, x, top))) : textOnly ? onTree : [];
  const roundFocus = ciSize && !seen.length && !seenFocus.length ? fromRounds.filter((r) => (sidesNow.length ? sidesNow.some((x) => ranTests(r, x, top)) : textOnly)) : [];
  const focusWhy = roundFocus.length ? roundWhyOf(roundFocus[0], (x) => (sidesNow.length ? sidesNow.some((s) => ranTests(x, s, top)) : textOnly)) : '';
  if (roundFocus.length && !focusWhy) seenFocus = [roundFocus[0]];
  // A receipt only a round record holds that does not count: named with its reason, never counted.
  const whyNot = suiteWhy || focusWhy;
  const roundWhy = !seen.length && !seenFocus.length && whyNot ? ` (a round job's record holds a passing receipt of it on this tree, but ${whyNot})` : '';
  const named = !suite && !focus.length && !textOnly ? 'no suite command named: git config sanad.suite "<the full suite command>" (or start --suite)' : '';
  const asked = suite ? `\`${suite}\` (from ${from})` : textOnly ? 'any check (a text change has no test command)' : `a side's test command (${focus.map((m) => `\`${m}\``).join(', ')})`;
  const focusHint = focus.length && suite ? ` A ${sizedNow} change leaves the full suite to CI: a passing receipt of a side's test command on this tree counts too (${focus.map((m) => `\`${m}\``).join(', ')}).` : '';
  // 2026-12-07 (speed part 3 task 1): the counts come from the receipt's own log, never from the builder.
  const { testCount } = await import('./run-summary.mjs');
  const countAll = (list) => list.map(testCount).filter(Boolean).reduce((a, c) => ({ passed: (a ? a.passed : 0) + c.passed, failed: (a ? a.failed : 0) + c.failed, total: (a ? a.total : 0) + c.total }), null);
  // 2026-12-21 (owner, 1.6.5 item 6): "where a refusal names a command, print it complete when the values are known
  // (notes.mjs prints `--spec <its spec>` today)". The spec of the asked run is the one `sanad.mjs next` writes and prints
  // (sanad.mjs fillSpecs: the suite's, else each side's own tests); a command it cannot write keeps the form, as before.
  const specRun = () => {
    if (!facts || !facts.notesDir || !facts.suite) return '';
    try { sanadTool.fillSpecs(facts); } catch { return ''; }
    const lines = suite ? [facts.suite.run] : focus.length ? facts.suite.focusedRuns || [] : [];
    const ok = lines.length > 0 && lines.every((l) => typeof l === 'string' && /\bevidence\.mjs['"]? --spec \S/.test(l) && !/<[^<>]*>|write that spec first/.test(l));
    return ok ? lines.join(' ; ') : '';
  };
  const runAsked = () => specRun() || `node ${quote(slash(path.join(here, 'evidence.mjs')))} --spec <its spec>`;
  const tests = seen.length ? { ok: true, command: `${suite} (from ${from})`, count: testCount(seen[0]) }
    : covered ? { ok: true, command: `${covered === sideRun ? [covered.executable, ...covered.args].join(' ') : `${suite} (from ${from})`} — ${part.line}`, count: countAll(part.receipts.length ? part.receipts : [covered]) }
    : seenFocus.length ? { ok: true, count: textOnly ? null : testCount(seenFocus[0]), command: `${[seenFocus[0].executable, ...seenFocus[0].args].join(' ')}${textOnly ? ' (a text change: a passing check of this tree; it has no test command)' : ` (the focused tests; the full suite is left to CI: a ${sizedNow} change)`}` }
      : { ok: false, why: named || (list.transcript && facts && facts.suite.covered ? sanadTool.SAVED_NOT_SEEN + roundWhy : list.transcript ? `no passing receipt of ${asked} on this tree is seen in the session${roundWhy}: run it once, alone: ${runAsked()}${focusHint}` : 'no session log') };
  const checkLines = Boolean(facts) && (facts.lane === 'text' || facts.has.check);
  // 2026-12-07 (speed part 3, Codex review): the build counts only when the run ran with today's build setting.
  const builds = cache.buildSetting(top), sameBuilds = Boolean(record) && String(record.builds ?? '') === builds;
  // 2026-12-07 (bench 10 problem 9): the run that wrote the record is its line in a call's output, or in a round record the
  // session shows a call for, or a whole pre-review call (its output filtered) that ran when pre-review wrote the record.
  // 2026-12-12 (Codex re-check of PR 111, F21): a record line counts by its kind, tree and the saved record's id, as in
  // "ready" (trusted.mjs recordId).
  const runSeen = () => t.seenRecord(runs, { toolFile: 'pre-review.mjs', kind: 'pre-review', tree, record })
    || t.recordLinesOf(rounds.flatMap((x) => (Array.isArray(x?.record?.lines) ? x.record.lines : [])), 'pre-review', tree, record).some((line) => runRec.roundHolds(rounds, line, { runs, top }))
    // 2026-12-13 (Codex re-check r2, PR 111 F1): a filtered call counts only with no other record's line in its output and
    // with its own --notes folder holding the list files of the record (sanad.mjs filteredRunsFor), as in "ready".
    // 2026-12-13 (owner, Codex re-check r3, PR 111 F1): and only when that --notes is the full path of this task's folder.
    || runRec.filteredRunSeen(sanadTool.filteredRunsFor(runs, record, o.notes ? path.resolve(o.notes) : ''), { top, at: runRec.fullRunTime(record, cache.cacheFile()), launches });
  // 2026-12-21 (owner, 1.6.5 item 6): the pre-review run asked for, complete: this repository, its base and this task's
  // notes folder by full path (the record counts only for that folder and base).
  const preReviewRun = o.notes ? `node ${quote(slash(path.join(here, 'pre-review.mjs')))} --repo ${quote(slash(top))} --base ${quote(base)} --notes ${quote(slash(path.resolve(o.notes)))}` : '';
  const lines = checkLines && fits && sameBuilds && runSeen()
    ? { ok: true, what: `the whole pre-review run of this tree: lint, types${builds ? ', the build' : ''}, ticket lines, places` } : { ok: false, why: !o.notes ? 'give --notes <dir>' : !facts ? 'the task cannot be read' : !checkLines ? 'no check lines (check.md is missing or blank), so the whole pre-review run checked none' : !record ? 'no whole pre-review run has passed here' : !cache.fullRunNotesFit(record, path.resolve(o.notes)) ? `the last whole pre-review run that passed does not name this task's notes folder by full path: run pre-review again: ${preReviewRun}` : !fits ? 'the last whole pre-review pass was on other code, another base or other list files' : !sameBuilds ? `the build setting (git config sanad.build) is not the one the last whole pre-review run ran with: run pre-review again: ${preReviewRun}` : 'the session does not show the pre-review run that wrote it' };
  // Review (task 1 PR): the gate's review is the hooks' review record for HEAD, as for "ready", not any finished run.
  const head = git(top, ['rev-parse', 'HEAD']);
  const rr = t.reviewRecord(top, head, tree, o.reviewStore || null);
  // Review of light path A (2026-12-01, hole 3): after the owner's "go quick" no review runs; the gate says so and does
  // not ask for a review record (the push guard still asks its REVIEW: PASS, so the owner pushes such a change).
  const review = gateReview(rr, facts);
  // Review (task 1 PR): the gate reads the proof record too (the lanes that ask for no proof, as "ready" reads them).
  const noProofLane = Boolean(facts) && ((facts.lane === 'text' && !facts.textProof) || (facts.testsOnly && facts.switches.testsOnlyLane));
  const proof = facts && (noProofLane || facts.proof.done) ? { ok: true } : { ok: false, why: !facts ? 'the task cannot be read' : 'the proof record holds no PROVED entry of this tree (sanad.mjs ready names what is missing)' };
  return { tests, lines, review, proof, top, base };
}

const VALUE = ['--repo', '--transcript', '--reports', '--notes', '--fixed', '--what', '--user', '--decision', '--words', '--refuted', '--kind', '--for', '--question', '--why', '--untested', '--goals', '--tests', '--build', '--attack', '--security', '--ran'];
const FLAG = ['--open', '--json', '--review', '--gate', '--no-behavior', '--now'];
// 2026-12-15 (owner, 1.5.0 items 4, 15, 29): scope, summary, ask-yn, yes-no.
const COMMANDS = ['list', 'answer', 'ask', 'decide', 'verdict', 'scope', 'summary', 'ask-yn', 'yes-no'];
function parse(argv) {
  const o = { command: argv[0] };
  if (!COMMANDS.includes(o.command)) throw usage('give one of: ' + COMMANDS.join(', '));
  for (let i = 1; i < argv.length; i++) {
    const k = argv[i];
    if (FLAG.includes(k)) { o[k.slice(2)] = true; continue; }
    if (!VALUE.includes(k) || argv[i + 1] === undefined) throw usage('Unknown or empty option: ' + k);
    o[k.slice(2)] = argv[++i];
  }
  for (const k of ['repo', 'transcript', 'reports', 'notes']) if (o[k] === '') throw usage(`--${k} names nothing`);
  return o;
}

const USAGE = 'Usage: node notes.mjs list [--open] [--json] <source>\n' +
  '       node notes.mjs answer [--fixed N1,G2 --what "<what changed and its test>"] [--user N3 (--decision D1 --notes <dir> | --words "<the owner\'s exact words>")] [--refuted N4] <source>\n' +
  '       node notes.mjs answer --fixed N1 --no-behavior --what "<what changed>" --notes <dir> <source>   (a refactor the re-check confirmed)\n' +
  '       node notes.mjs ask [--notes <dir>] [--now] <source>   (--now: only a one-way door, asked at once; any other question waits for the end list with its safe default)\n' +
  '       node notes.mjs decide --kind ' + KINDS.join('|') + ' --words "<the owner\'s exact words>" [--for N1,N2] [--question "<text>"] --notes <dir> [<source>]\n' +
  '       node notes.mjs decide --kind mine --words "<the choice>" --why "<the reason>" --notes <dir>\n' +
  '       node notes.mjs verdict --review [--notes <dir>] [--goals <k>] [--untested <n>] <source>\n' +
  '       node notes.mjs verdict --gate --notes <dir>     (the gate and ready in one: every result read from the records)\n' +
  '       node notes.mjs scope --for N1,N2 --words "<the owner\'s exact words>" [--notes <dir>] <source>   (one scope rule of the owner closes the notes you name)\n' +
  '       node notes.mjs summary <source>   (the review in plain lines: findings, distinct problems, fixed now, moved)\n' +
  '       node notes.mjs ask-yn --question "<the yes/no question?>" [--for "<action target>"] --notes <dir>   (save your own yes/no question just before you ask it; --for: what the yes is for, e.g. "drop-line T2")\n' +
  '       node notes.mjs yes-no --words "<the owner\'s whole reply>" --notes <dir> [<source>]   (his plain yes or no to it, recorded with the question)\n' +
  '       <source>: --transcript <file.jsonl> | --repo <path> [--reports <file1,file2,...>] | --reports <file1,file2,...> | --notes <dir> alone (the repository of its task.json)\n';

const sourceOf = (o) => ({
  notes: o.notes === undefined ? undefined : path.resolve(o.notes),
  repo: o.repo === undefined ? undefined : path.resolve(o.repo),
  transcript: o.transcript === undefined ? undefined : path.resolve(o.transcript),
  reports: o.reports ? o.reports.split(',').map((s) => s.trim()).filter(Boolean) : [],
});
// The notes of a command. A session log found by search is named on stderr: a second session on the same repository
// has other numbers, and --transcript <file.jsonl> names the right one.
let warn = (s) => process.stderr.write(s);
function readNotes(o) {
  const list = sessionNotes(sourceOf(o));
  if (list.searched) warn(`SESSION: ${slash(list.transcript)} (found by search; --transcript <file.jsonl> names another)\n`);
  return list;
}
// 2026-12-15 (owner, 1.5.0 item 22): the report files went into the printed command as typed, so a Windows path kept its
// backslashes, which bash reads as escapes. Each path is written with forward slashes, as the other two.
export const sourceArgs = (o) => [o.transcript && `--transcript ${quote(slash(path.resolve(o.transcript)))}`, o.repo && `--repo ${quote(slash(path.resolve(o.repo)))}`, o.reports && `--reports ${quote(String(o.reports).split(',').map((s) => slash(s.trim())).filter(Boolean).join(','))}`].filter(Boolean).join(' ');
const headLine = (list, shown) => `NOTES: ${shown} · ` + (list.source === 'session' ? `the guards' NOTE numbers, from ${slash(list.transcript)}` : `numbered by this tool from the report files, ${NOT_CHECKED}`);
const noteRow = (n) => `N${n.n} · ${n.kind}${n.asks && !/^Question$/i.test(n.kind) ? ' (asks the user)' : ''} · ${n.state}${n.answer && n.state === 'refuted' ? ' (' + n.answer + ')' : ''} · ${n.seat} · ${n.text}${n.problem ? ' — still open: ' + n.problem : ''}`;

function runList(o, out) {
  const list = readNotes(o);
  const shown = o.open ? list.filter((n) => n.state === 'open') : [...list];
  if (o.json) {
    out(JSON.stringify({ source: list.source, transcript: list.transcript ? slash(list.transcript) : '', checked: list.checked, notes: shown.map((n) => ({ ...n })), groups: list.groups }, null, 2) + '\n');
    return 0;
  }
  const open = list.filter((n) => n.state === 'open').length;
  const rows = [headLine(list, `${open} open of ${list.length}`)];
  const done = new Set();
  for (const n of shown) {
    if (done.has(n.n)) continue;
    const group = n.group && list.groups.find((g) => g.id === n.group);
    if (!group) { rows.push(noteRow(n)); continue; }
    rows.push(`${group.id} · ${group.place} · ${group.notes.map((x) => 'N' + x).join(', ')} (one place, ${group.notes.length} notes: each text is below and each number is answered)`);
    for (const m of shown.filter((x) => x.group === group.id)) { rows.push('  ' + noteRow(m)); done.add(m.n); }
  }
  // Hygiene notes (2026-11-25, owner): they hold nothing and are not fixed in the loop; the owner reads them at the
  // end, one line each, with the fix cost the reviewer wrote. Shown with --open too: that list is the owner's.
  const hygiene = list.filter((n) => n.state === 'hygiene');
  if (hygiene.length) {
    rows.push(`FOR THE OWNER'S END LIST — ${hygiene.length} hygiene note(s): they hold no stop and no push; each is fixed only if the owner says so`);
    for (const n of hygiene) rows.push(`  N${n.n} · ${n.text}`);
  }
  // 2026-11-30 (owner, light path B task 2): on Small and Medium a reviewer gives five notes; the rest (and its `also:`
  // line) wait for the owner's end list. They hold no stop and no push, and are not answered during the task.
  const later = list.filter((n) => n.state === 'end-list');
  if (later.length) {
    rows.push(`FOR THE OWNER'S END LIST — ${later.length} note(s) past the reviewer's five: they hold no stop and no push; the owner answers them once, at the end (notes.mjs ask)`);
    for (const n of later) rows.push(`  N${n.n} · ${n.kind} · ${n.text}`);
  }
  // 2026-12-15 (owner, 1.5.0 item 15): the plain summary, under every list too.
  rows.push(...reviewSummary(list));
  out(rows.join('\n') + '\n');
  return 0;
}

// 2026-12-15 (owner, 1.5.0 item 15): "After a review, the chat shows without being asked: how many findings, how many
// distinct problems, which are fixed now and which moved, one plain line each." Counted from the notes' own states only:
// a finding is every note but a resend request closed by its restated report; notes that name the same file and line (no
// case) are one problem, a note with no place is one problem; fixed now = closed as fixed; moved = set aside for the
// owner's end list (past the reviewer's five) or as hygiene. The other states get their own line only when there are some.
export const SUMMARY_HEAD = 'REVIEW SUMMARY (show these lines to the owner after the review, without being asked):';
export function reviewSummary(list) {
  const found = (list || []).filter((n) => n && n.state !== 'restated');
  const problems = new Set(found.map((n) => (placeOf(n.text) ? 'place:' + placeOf(n.text).toLowerCase() : 'note:' + n.n)));
  const count = (...states) => found.filter((n) => states.includes(n.state)).length;
  const rows = [SUMMARY_HEAD,
    `Findings: ${found.length}`,
    `Distinct problems: ${problems.size}`,
    `Fixed now: ${count('fixed')}`,
    `Moved to the end list or later: ${count('end-list', 'hygiene')}`];
  if (count('user')) rows.push(`Closed by your own words: ${count('user')}`);
  if (count('refuted')) rows.push(`Shown not to be a problem by the independent check: ${count('refuted')}`);
  rows.push(`Still open: ${count('open')}`);
  return rows;
}
function runSummary(o, out) {
  out(reviewSummary(readNotes(o)).join('\n') + '\n');
  return 0;
}

// 2026-12-08 (owner, last fix part 2, B2; test 11 problem 10): a refactor (N1, N2, N10) has no test that fails on the
// reviewed code, so it could not close as fixed and went to the owner as done work. `answer --fixed N<n> --no-behavior`
// closes it as "fixed, no behavior change" only on what the re-check reviewer and git show, never on the builder's word:
//   1. a re-check pin (review-pin.json, kind recheck) after the reviewed pin: the fix round was re-checked;
//   2. its report, <notes>/recheck-review.md, written after that pin, says RECOMMEND: PASS and re-raises no note at the
//      note's file:line (its NOTES block names no N<n> and no such place);
//   3. git diff between the reviewed commit and the re-checked commit changes the note's lines (its file:line, 3 lines
//      either way): the change the note asked for is in the code the re-check read.
// The guards still judge the line as any fixed line: a code change and a passing test after the note.
export const RECHECK_REPORT = 'recheck-review.md';
// The notes a no-behavior answer recorded as waiting for the re-check: { notes: [{ n, text }] } in <notes>/RECHECK_WAIT.
// sanad.mjs reads it (facts.notes.recheckWait) and steps.mjs proofHold lets such a note hold nothing. It closes nothing.
export const RECHECK_WAIT = 'recheck-wait.json';
// The noBehaviorWhy reasons that only wait for the re-check (it is not pinned, reported or saved yet).
// 2026-12-09 (review by Codex, note 2): a failed re-check of an older commit too: the fix after it is read by the next one.
const RECHECK_DUE = /^(?:no re-check of the fix round is pinned yet|the re-check report is not saved|the saved re-check report is older|the re-check report is of an older commit)/;
function writeRecheckWait(notesDir, waiting) {
  const file = path.join(notesDir, RECHECK_WAIT);
  let had = [];
  try { had = JSON.parse(fs.readFileSync(file, 'utf8')).notes || []; } catch { had = []; }
  const all = [...had.filter((h) => !waiting.some((w) => w.text === h.text)), ...waiting];
  fs.writeFileSync(file, JSON.stringify({ notes: all }, null, 2) + '\n');
}
const MARGIN = 3;
// 2026-12-13 (Codex re-check r3, PR 111 F5): a place's file as one key: slashes, no leading ./, a full path inside the
// repository made relative to it, no case on Windows and macOS. Two files are the same when their keys are equal, or when
// either is a bare file name (no folder) and the other's name is that name: a bare name is ambiguous, so it still blocks.
// 2026-12-13 (Codex re-check r2, PR 111 F5, F6): each place now has a kind, so nothing is guessed. 'name': a bare file name
// (no folder, no ./): ambiguous, it matches any file of that name. 'path': a path from the repository root (`./x`, `x/y`)
// or a full path inside it: it matches only the same path, so `./models.mjs` no longer blocks skills/gate/scripts/models.mjs.
// 'end': the end of a path whose start is not known for certain (a full path outside the repository, or one the place
// pattern cut at a space, as `C:/Users/Jane Doe/repo/x.mjs:1`, read as `Doe/repo/x.mjs`): the safe way, it matches any
// path it ends or that ends it, so it keeps the note open. A full path cut at a space is first read whole (CUT_START, the
// text before the cut on its line); inside the repository it becomes a 'path'.
const CUT_START = /(?:^|[\s`'"(<[*|])((?:[A-Za-z]:)?[\/\\][^\s`'"()<>[\]*|:]*(?:[ \t]+[^\s`'"()<>[\]*|:]+)*[ \t]+)$/;
function placeKey(file, repo, before = '') {
  const raw = slash(file);
  let f = raw.replace(/^(?:\.\/)+/, '');
  let kind = raw !== f || f.includes('/') ? 'path' : 'name';
  const cut = CUT_START.exec(before);
  const full = cut ? slash(cut[1]) + f : f;
  // 2026-12-13 (Codex re-check r5, PR 111 F1): a place right after a character that is not a space or an opening mark
  // (`C:/Users/John O'Connor/repo/x.mjs:1`, read as `Connor/repo/x.mjs`) may be the end of a longer path: its start is not
  // certain, so it is an 'end' place, the safe way that keeps the note open.
  const midWord = !cut && /[^\s`"(<[*|]$/.test(before);
  if (cut || midWord || path.isAbsolute(f)) {
    kind = 'end';
    const rel = repo && path.isAbsolute(full) ? slash(path.relative(path.resolve(repo), path.resolve(full))) : '';
    if (rel && !rel.startsWith('../') && rel !== '..' && !path.isAbsolute(rel)) { f = rel; kind = 'path'; }
  }
  return { kind, key: process.platform === 'win32' || process.platform === 'darwin' ? f.toLowerCase() : f };
}
// The places a text names: [{ kind, key, line }].
const placesIn = (text, repo) => {
  const s = String(text || '');
  return [...s.matchAll(new RegExp(NOTE_PLACE.source, 'g'))].map((p) => ({ ...placeKey(p[1], repo, s.slice(s.lastIndexOf('\n', p.index - 1) + 1, p.index)), line: Number(p[2]) }));
};
function samePlace(a, b) {
  if (a.key === b.key) return true;
  if (a.kind === 'name' || b.kind === 'name') return a.key.split('/').pop() === b.key.split('/').pop();
  if (a.kind === 'end' || b.kind === 'end') return a.key.endsWith('/' + b.key) || b.key.endsWith('/' + a.key);
  return false;
}
export function noBehaviorWhy(notesDir, note, repo) {
  let data = null;
  try { data = JSON.parse(fs.readFileSync(path.join(notesDir, 'review-pin.json'), 'utf8')); } catch { data = null; }
  // 2026-12-16 (Codex review PR 113, family 24): only the current split PR's pins.
  const pins = currentPins(notesDir, data && Array.isArray(data.pins) ? data.pins.filter((x) => x && /^[0-9a-f]{40,64}$/.test(String(x.commit || ''))) : []);
  const reviewedAt = pins.map((x) => x.kind !== 'recheck').lastIndexOf(true);
  const recheck = reviewedAt < 0 ? null : pins.slice(reviewedAt + 1).filter((x) => x.kind === 'recheck').pop();
  if (!recheck) return 'no re-check of the fix round is pinned yet: run the re-check first (review-brief.mjs --recheck), then answer again';
  const file = path.join(notesDir, RECHECK_REPORT);
  if (!isFile(file)) return `the re-check report is not saved: save the re-check reviewer's report as ${slash(file)}`;
  const pinnedAt = Date.parse(recheck.at || '');
  if (Number.isFinite(pinnedAt) && fs.statSync(file).mtimeMs < pinnedAt) return 'the saved re-check report is older than the re-check pin: save the newest re-check report';
  const text = fs.readFileSync(file, 'utf8');
  // 2026-12-09 (review by Codex, note 2): the re-check failed on its commit, and the builder fixed it in a later commit
  // (HEAD moved past the re-check pin). That report does not read the fix: the note waits for the next re-check.
  const stale = () => {
    let head = '';
    if (repo) { try { head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { head = ''; } }
    return head && head !== recheck.commit ? `the re-check report is of an older commit (${recheck.commit.slice(0, 12)}), not HEAD (${head.slice(0, 12)}): the next re-check reads this fix; once it reports, answer again` : '';
  };
  if (!/^\s*RECOMMEND:\s*PASS\b/m.test(text)) return stale() || 'the re-check report does not say RECOMMEND: PASS';
  const place = placeOf(note.text);
  const m = /^(.*):(\d+)$/.exec(place);
  if (!m) return 'the note names no file:line, so git cannot show that its lines changed: answer it with the note check or the owner';
  const block = (/^\s*NOTES:([\s\S]*?)^\s*END NOTES\b/m.exec(text) || [, ''])[1];
  // 2026-12-13 (live try, PR 111): a note may name more than one place ("[C2] at a.test.js:17 repeats the assertion at
  // a.test.js:11 in [C1]"); a fix at any place the note names counts, not only at its first place.
  const places = [[m[1], Number(m[2])]];
  for (const p of String(note.text || '').matchAll(new RegExp(NOTE_PLACE.source, 'g'))) {
    const f = slash(p[1]).replace(/^(?:\.\/)+/, ''), n = Number(p[2]);
    if (!places.some(([pf, pn]) => pf === f && pn === n)) places.push([f, n]);
  }
  // 2026-12-13 (Codex re-check r2, PR 111 F5): only the first place was looked for in the re-check's notes, so a re-check
  // that raised the concern again at the note's second place still let a change there close the note. The report must
  // raise none of the places the note names.
  // 2026-12-13 (Codex re-check r3, PR 111 F5): the report was searched for "<file name>:<line>" as text, so line 110 blocked
  // line 11 and a same-named file in another folder blocked too. Both sides are now read with the one place pattern
  // (note-check.mjs PLACE, which reads `a.js:11`, **a.js:11** and [a.js:11](…) alike) and compared by path and whole line.
  const raised = placesIn(block, repo);
  const again = placesIn(note.text, repo).some((a) => raised.some((b) => b.line === a.line && samePlace(a, b)));
  if (new RegExp(`\\b(?:N|NOTE\\s*)${note.n}\\b`, 'i').test(block) || again) return stale() || `the re-check report raises NOTE ${note.n} (or its place) again`;
  const reviewed = pins[reviewedAt].commit;
  let touched = false;
  for (const [f, line] of places) {
    let diff = '';
    try { diff = execFileSync('git', ['diff', '-U0', reviewed, recheck.commit, '--', f], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }); }
    catch { return `git cannot compare ${reviewed.slice(0, 12)} and ${recheck.commit.slice(0, 12)} in ${slash(repo || '?')}`; }
    touched = [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/gm)].some((h) => {
      const start = Number(h[1]), count = h[2] === undefined ? 1 : Number(h[2]);
      const lo = start, hi = count === 0 ? start + 1 : start + count - 1;
      return lo <= line + MARGIN && hi >= line - MARGIN;
    });
    if (touched) break;
  }
  // Review by Codex (2026-12-09, note 5): the fix came after the re-checked commit (HEAD moved past its pin): the next
  // re-check reads it, so the note waits for it, as a failed re-check of an older commit does.
  return touched ? '' : stale() || `git shows no change at ${place} (${MARGIN} lines either way) between the reviewed and the re-checked commit`;
}

async function runAnswer(o, out, err) {
  if (!o.fixed && !o.user && !o.refuted) throw usage('answer needs --fixed, --user or --refuted');
  if (o.fixed && !o.what) throw usage('--fixed needs --what "<what changed and its test>"');
  if (o['no-behavior'] && (!o.fixed || !o.notes)) throw usage('--no-behavior needs --fixed N<n> --what "<what changed>" --notes <dir> (the folder of the review pins and the re-check report)');
  if (o.user && [o.decision, o.words].filter((x) => x !== undefined).length !== 1) throw usage('--user needs one of --decision D<n> or --words "<the owner\'s exact words>"');
  let words = o.words, decided = null;
  if (o.user && o.decision !== undefined) {
    if (!o.notes) throw usage('--decision needs --notes <dir>, the folder of decisions.json');
    const d = (await readDecisionList(path.resolve(o.notes))).find((x) => x.id.toLowerCase() === String(o.decision).trim().toLowerCase());
    if (!d) throw usage(`no decision ${o.decision} in ${slash(path.resolve(o.notes))}: run decide first`);
    if (d.kind === MINE) throw usage(`${d.id} is the builder's own choice, not the owner's words: it closes no note`);
    words = d.words;
    decided = d;
  }
  const list = readNotes(o);
  if (typeof o.onList === 'function') o.onList(list);
  // 2026-12-16 (Codex review PR 113, family 29, G2): a decision saved for notes answers a note only when it was saved for
  // that note's number with that note's identity (a decision for no note covers none); else NOT SURE, he is asked again.
  const notFor = decided ? resolveTargets(o.user, list).filter((n) => !decisionCovers(decided, n, noteKey(list.find((x) => x.n === n)))) : [];
  if (notFor.length) {
    err(notFor.map((n) => `STILL OPEN: NOTE ${n} — NOT SURE — ${decided.id} was not saved for this note (its number or its identity differs: the list may have changed); ask the owner again`).join('\n') + '\nNOTES: no answer written\n');
    return 1;
  }
  const sel = { fixed: o.fixed ? resolveTargets(o.fixed, list) : [], what: o.what, user: o.user ? resolveTargets(o.user, list) : [], words, refuted: o.refuted ? resolveTargets(o.refuted, list) : [], ownerSaid: (said, text, n) => ownerWords(said, o, text ? [text] : [], `note N${n}`) };
  const twice = [...sel.fixed, ...sel.user, ...sel.refuted].filter((n, i, all) => all.indexOf(n) !== i);
  if (twice.length) throw usage(`NOTE ${twice[0]} has two answers in one run: give each note one answer`);
  sel.noBehavior = Boolean(o['no-behavior']);
  const judged = judgeAnswers(list, sel);
  const refused = judged.refused;
  if (sel.noBehavior) {
    const notesDir = path.resolve(o.notes);
    let repo = o.repo ? path.resolve(o.repo) : '';
    if (!repo && store) { try { repo = String(store.readTask(notesDir)?.repo || ''); } catch { repo = ''; } }
    const waiting = [];
    for (const n of sel.fixed) {
      const note = list.find((x) => x.n === n);
      if (!note || refused.some((r) => r.n === n)) continue;
      const why = noBehaviorWhy(notesDir, note, repo);
      if (why) refused.push({ n, reason: `not closed as fixed, no behavior change: ${why}` });
      if (why && RECHECK_DUE.test(why)) waiting.push({ n, text: note.text });
    }
    refused.sort((a, b) => a.n - b.n);
    // 2026-12-08 (review by Codex): the re-check this line needs must not wait for this note. The note is recorded as
    // waiting for the re-check (RECHECK_WAIT): it holds neither the proof nor the re-check, and stays open until the
    // re-check reports and this answer is given again.
    if (waiting.length) {
      writeRecheckWait(notesDir, waiting);
      err(`WAITS FOR THE RE-CHECK: ${waiting.map((w) => 'NOTE ' + w.n).join(', ')} — the proof and the re-check go on; once the re-check reports, run this answer again\n`);
    }
  }
  // 2026-11-22 (owner): a note the guards accept as answered closes, even when another note of the same run is still
  // open (a fixed note no longer waits for a note that waits for the owner). The open ones are named, and the run
  // still ends with exit 1, so nothing is called done.
  const lines = judged.lines.filter((l) => !refused.some((r) => r.n === l.n));
  if (refused.length) err(refused.map((r) => `STILL OPEN: NOTE ${r.n} — ${r.reason}`).join('\n') + '\n');
  if (!lines.length) { err('NOTES: no answer written: no note of this run was accepted (fix the cause, then run answer again)\n'); return 1; }
  // A group is answered with one text: each of its texts is shown, so one answer never hides a second finding.
  for (const g of list.groups) {
    const hit = g.notes.filter((n) => lines.some((l) => l.n === n));
    if (hit.length > 1) err(`${g.id} · ${g.place} · one answer for ${hit.length} notes, check that it covers each text:\n` + hit.map((n) => `  N${n} · ${list.find((x) => x.n === n).text}`).join('\n') + '\n');
  }
  out(lines.map((l) => l.line).join('\n') + '\n' + (list.checked ? '' : lines.map((l) => `NOT CHECKED: NOTE ${l.n} — ${NOT_CHECKED}`).join('\n') + '\n'));
  // 2026-12-09: with no session log the answers are saved in the notes folder, for the notes of these reports only, so
  // the round and the end list read a fixed Bug as fixed (REPORT_ANSWERS). The verdict still reads such a list as
  // not reviewed (runVerdict): saving changes no pass.
  if (list.source === 'reports' && list.folder) {
    const stateOf = (n) => (sel.fixed.includes(n) ? 'fixed' : sel.user.includes(n) ? 'user' : 'refuted');
    saveReportAnswers(list.folder, lines.map((l) => { const note = list.find((x) => x.n === l.n); return note && note.report ? { key: answerRowKey(note), state: stateOf(l.n), answer: l.line, at: new Date().toISOString() } : null; }).filter(Boolean));
    err(`SAVED: ${lines.length} answer(s) in ${slash(path.join(list.folder, REPORT_ANSWERS))} (no session log here: the notes and the round read them from it)\n`);
  }
  err('SEND: these NOTE lines as one message with no tool call, unless the guards of this release read them from this run.\n');
  // 2026-12-07 (owner, speed part 2 task 3; test 9 problem 8): a fixed note with no red run on the reviewed code gets the
  // exact red run through the proof tool, never a hand-made probe (a git stash cost a 173 s permission window).
  // A no-behavior fix has no red run by its nature: the re-check and git stood in for it above.
  if (o.notes && sel.fixed.length && !sel.noBehavior) {
    const notesDir = path.resolve(o.notes);
    // 2026-12-17 (Codex review PR 113, round 4, r4-records): one read of the split: the PR the pin was chosen under.
    const pinNow = newestPin(notesDir);
    // 2026-12-22 (owner, 1.6.5): one command for every fixed note with no red run yet, those of earlier answers too.
    const owed = pinNow ? owedRed(notesDir, pinNow, sel.fixed.filter((n) => lines.some((l) => l.n === n))).filter((n) => list.some((x) => x.n === n && /^(?:open|fixed)$/.test(x.state))) : [];
    if (owed.length) err(redStep(notesDir, owed, { owed: true }));
  }
  return refused.length ? 1 : 0;
}

// 2026-12-15 (owner, 1.5.0 item 4): "A scope rule the owner states in his own words ("anything about X is not this PR")
// closes every matching note. Do not ask him again for each note." Which notes match is never guessed: the builder names
// them (--for N1,N2,G3). The words are checked exactly as answer --user --words checks them (this is that run: the owner
// typed them, after those notes appeared, with the guards' own floor), so each named note gets its own
// `NOTE <n>: user — "<words>"` line from the one set of words. A note the check refuses stays open and is named. With a
// notes folder the rule is saved once as a decision of those notes, so a later ask shows them as DECIDED, never asked.
async function runScope(o, out, err) {
  if (!o.for) throw usage('scope needs --for N1,N2[,G3]: the notes the owner\'s scope rule closes (you name them; nothing is guessed)');
  if (!oneLine(o.words || '')) throw usage('scope needs --words "<the owner\'s exact words>": his scope rule, as he typed it');
  if (o.user || o.fixed || o.refuted || o.decision !== undefined) throw usage('scope takes --for and --words only: one rule of the owner for the named notes');
  let printed = '', seen = [];
  const code = await runAnswer({ ...o, user: o.for, words: o.words, onList: (list) => { seen = list; } }, (s) => { printed += s; out(s); }, err);
  const closed = [...printed.matchAll(/^NOTE (\d+): user — /gm)].map((m) => Number(m[1]));
  if (!closed.length) return code;
  const words = quotable(o.words);
  out(`SCOPE: the owner's rule "${words}" closes ${closed.map((n) => 'NOTE ' + n).join(', ')} — he is not asked again for each note\n`);
  if (o.notes && store && isDir(path.resolve(o.notes))) {
    try {
      const made = store.addDecision(path.resolve(o.notes), { kind: 'note', question: 'scope rule of the owner', words, source: /^NOT CHECKED:/m.test(printed) ? NOT_CHECKED : 'session', notes: closed.map((n) => 'N' + n), keys: closed.map((n) => noteKey(seen.find((x) => x.n === n))) });
      out(`SAVED: ${String((made && made.id) || 'the decision')} · the scope rule, for ${closed.map((n) => 'N' + n).join(', ')}\n`);
    } catch (error) { err(`SCOPE: the rule is not saved as a decision (${String(error && error.message || error).split(/\r?\n/)[0]}); the NOTE lines above still close the notes\n`); }
  }
  return code;
}

// 2026-12-15 (owner, 1.5.0 item 29): ask-yn saves Sanad's own yes/no question just before it is asked; yes-no reads the
// owner's reply to it (yesNoAnswer) and records the two together.
function runAskYn(o, out) {
  if (!o.notes) throw usage('ask-yn needs --notes <dir>: the question is saved in <notes>/' + YES_NO_FILE);
  const notesDir = path.resolve(o.notes);
  if (!isDir(notesDir)) throw usage('no such notes folder: ' + notesDir);
  const problem = yesNoQuestionProblem(o.question);
  if (problem) throw usage(problem);
  const question = oneLine(o.question);
  const forWhat = oneLine(o.for || '');
  const record = readYesNo(notesDir);
  record.asked.push({ question, ...(forWhat ? { for: forWhat } : {}), at: new Date().toISOString() });
  writeYesNo(notesDir, record);
  out(`YES/NO QUESTION SAVED: ${question}${forWhat ? ` (for: ${forWhat})` : ''}\n`);
  out('ASK: end your message to the owner with this question, exactly as saved, as its last line; then wait for his reply.\n');
  out(`NEXT: after his reply, run: node ${quote(slash(path.join(here, 'notes.mjs')))} yes-no --words ${dq('<his whole reply>')} --notes ${quote(slash(notesDir))}\n`);
  return 0;
}
function runYesNo(o, out, err) {
  if (!o.notes) throw usage('yes-no needs --notes <dir>: the folder where ask-yn saved the question');
  if (!oneLine(o.words || '')) throw usage('yes-no needs --words "<the owner\'s whole reply>"');
  const yn = yesNoAnswer(o.words, o, ANY_FOR);
  if (!yn.ok) {
    err(`YES/NO: not recorded — ${yn.why}. Not sure: ask the owner once more, with the question as the last line of your message (ask-yn first)\n`);
    return 1;
  }
  const file = recordYesNo(o, yn);
  out(`YES/NO: ${yn.answer} — the owner's answer to "${yn.question}"${file ? ` (recorded in ${slash(file)})` : ' (not saved: the notes folder cannot be written)'}\n`);
  if (yn.change) out(`CHANGE: the owner said yes with this change; apply it before going on: ${yn.change}\n`);
  return file ? 0 : 1;
}

// What the end list waits for: 'the proof' (the task's proof record has no PROVED entry of this tree, in a lane that asks
// for one) and 'the re-check' (a note was fixed, and no re-check pin after the reviewed pin has a finished reviewer run).
// A task that cannot be read waits for nothing: the end list is asked as before.
export async function owedBeforeAsk({ notesDir, list, repo }) {
  const owed = [];
  let facts = null, top = repo ? path.resolve(repo) : '';
  if (!top) { try { top = String(store?.readTask(notesDir)?.repo || ''); } catch { top = ''; } }
  if (top) { try { facts = (await import('./sanad.mjs')).readFacts({ repo: top, notes: notesDir }); } catch { facts = null; } }
  const noProofLane = Boolean(facts) && ((facts.lane === 'text' && !facts.textProof) || (facts.testsOnly && facts.switches && facts.switches.testsOnlyLane));
  if (facts && facts.proof && !facts.proof.done && !noProofLane) owed.push('the proof');
  let pins = [];
  try { pins = JSON.parse(fs.readFileSync(path.join(notesDir, 'review-pin.json'), 'utf8')).pins || []; } catch { pins = []; }
  // 2026-12-16 (Codex review PR 113, family 24): only the current split PR's pins.
  pins = currentPins(notesDir, pins);
  const reviewedAt = pins.map((x) => x && x.kind !== 'recheck').lastIndexOf(true);
  // 2026-12-09 (note 3 of the last re-check): with report files only, a fix round (a re-check pin after the last full
  // pin) owes its re-check too, whatever the notes' states read: an answer may not be saved there.
  const fixRound = list.source === 'reports' && pins.slice(reviewedAt + 1).some((x) => x && x.kind === 'recheck');
  if (list.some((n) => n.state === 'fixed') || fixRound) {
    const recheck = pins.slice(reviewedAt + 1).filter((x) => x && x.kind === 'recheck').pop();
    const at = recheck ? Date.parse(recheck.at || '') : NaN;
    const runs = list.scan && Array.isArray(list.scan.reviews) ? list.scan.reviews : null;
    // Review by Codex (2026-12-08): with report files only (no session log), a pin is not a report. The re-check counts
    // once its saved report is newer than the pin, as noBehaviorWhy reads it.
    // 2026-12-09: on a Codex host the re-check writes its own finished report (codex-recheck-<round>.md) in the folder.
    const since = Number.isFinite(at) ? at : 0;
    const saved = () => { try { if (fs.statSync(path.join(notesDir, RECHECK_REPORT)).mtimeMs >= since) return true; } catch { /* not saved */ }
      return reportFilesOf(notesDir).some((f) => /^(?:codex|claude)-recheck-/i.test(path.basename(f)) && fs.statSync(f).mtimeMs >= since); };
    const done = recheck && (runs ? runs.some((r) => r && r.doneAt && !(Date.parse(r.launchAt || '') < at)) : saved());
    if (!done) owed.push('the re-check');
  }
  return owed;
}

async function runAsk(o, out, err = (s) => process.stderr.write(s)) {
  const list = readNotes(o);
  const notesDir = o.notes ? path.resolve(o.notes) : '';
  const record = notesDir ? readEndList(notesDir) : { asked: [], added: [] };
  const decisions = await readDecisionList(notesDir);
  const { ask, decided, added, closed } = askList(list, decisions, checkerViews(notesDir, list), askedTexts(record), record.asked.length > 0, endListDone(notesDir, list, taskRepo(o, notesDir)));
  // 2026-12-08 (owner, last fix part 2, B4; test 11 problem 11): a Question never holds the proof or the re-check. Before
  // both are done the end list is not asked: its items are printed "for later" and nothing is saved. --now asks at once
  // (a choice that cannot be undone, as the notes step says).
  // 2026-12-12 (owner, PR 2 FAST PATH item 5: "No question in the middle of a task: questions come at the plan stop
  // only"): --now is only for a one-way door (CLAUDE.md "Conflicts and one-way doors"). Every other question waits for
  // the end list; until then the work goes on with each item's safe default, printed beside it.
  const owed = ask.length && notesDir && !o.now ? await owedBeforeAsk({ notesDir, list, repo: o.repo }) : [];
  if (owed.length) {
    const rows = [`END LIST LATER: the end list is asked once, after ${owed.join(' and ')}. Do those first; ask nothing now: go on with each item's safe default below, and the owner answers at the end.`];
    ask.forEach((a) => rows.push(`for later: ${a.mark} ${a.text} · Safe default until then: ${safeDefault(a)}`));
    rows.push(`NEXT: after ${owed.join(' and ')}, run: node ${quote(slash(path.join(here, 'notes.mjs')))} ask --notes ${quote(slash(notesDir))}`);
    out(rows.join('\n') + '\n');
    return 0;
  }
  const rows = ask.length ? [`ASK NOW: ${ask.length} question(s) for the owner, in one message${list.checked ? '' : ' (' + NOT_CHECKED + ')'}`] : ['ASK NOW: nothing to ask'];
  ask.forEach((a, i) => rows.push(`${i + 1}. ${a.mark} ${a.rare ? '(rare case) ' : a.later ? '(past the five) ' : ''}${a.text} · Recommended: ${a.recommended}`));
  for (const d of decided) rows.push(`DECIDED (not asked again): N${d.n} · ${d.id} · "${d.words}"`);
  for (const d of closed) rows.push(doneRow(d));
  // 2026-12-15 (owner, 1.5.0 item 40): each old failure the suite's run found (it fails on the base commit too) is one line of
  // the end list, "old failure, not from this change: <test>", told and never asked (old-failures.mjs, <notes>/baseline.json).
  if (notesDir) for (const id of oldFailuresOf(notesDir)) rows.push(`END LIST (told, not asked): ${OLD_FAILURE_WORDS}: ${id}`);
  // 2026-12-15 (owner, 1.5.0 item 14): the owner is asked in four plain lines per finding, never in the reviewer's words.
  // Ready: the owner lines follow the rows. Not ready: the lines that say what to write go to stderr, as this tool's other
  // refusals do, and the rows above stay as they were (the machines and the records read them).
  const owner = ask.length ? ownerLines(ask, notesDir) : [];
  const notReady = owner.length > 0 && /^OWNER LINES: not ready/.test(owner[0]);
  // The end list's record: the first ask that puts any question to the owner saves it, with its notes past the five (none
  // when it holds only a Question: review of owner task 8, finding 1); a later one adds each new note past the five.
  // 2026-12-16 (Codex review PR 113, family 30, G3): only a run that printed ready OWNER LINES put the questions to the
  // owner; a not-ready run sent him nothing, so it records nothing. Round 2: printed first; a failed print records nothing.
  for (const a of added) rows.push(addedRow(a));
  if (notReady) err(owner.join('\n') + '\n');
  else rows.push(...owner);
  out(rows.join('\n') + '\n');
  if (notesDir && !notReady) {
    const at = new Date().toISOString();
    let changed = false;
    if (!record.asked.length && ask.length) { record.asked.push({ at, notes: ask.filter((a) => a.later).map((a) => ({ n: a.n, key: a.key, text: a.text })) }); changed = true; }
    if (addToEndList(record, added, at)) changed = true;
    if (changed) writeEndList(notesDir, record);
  }
  return 0;
}

// 2026-12-15 (owner, 1.5.0 item 14): "Each finding the owner must decide is shown in four plain lines: what happens; who is
// affected; Sanad's recommendation with its reason, saying plainly when it leaves a risk in place; and the answer wanted,
// yes or no, with what follows from each. Do not use the reviewer's language." The note's text and its recommended answer
// are the reviewer's words, so no tool turns them into plain words: the builder writes the plain lines of each question in
// <notes>/PLAIN_FINDINGS, {"N3": {"happens","who","recommend","why","risk","yes","no"}} (risk: the risk the recommendation
// leaves in place, or "none"). A question with no full plain entry, or one that holds a reviewer number (N15, G2, NOTE 4),
// is never shown to the owner: one PLAIN MISSING line tells the builder what to write, and the owner lines wait for all.
// The numbered rows above stay as they were, for the record and the machines; the note's mark goes on a MACHINE line.
export const PLAIN_FINDINGS = 'plain-findings.json';
export const PLAIN_FIELDS = Object.freeze(['happens', 'who', 'recommend', 'why', 'risk', 'yes', 'no']);
// 2026-12-16 (Codex review PR 113, family 29, G4): each entry names its note by identity ("note": the key ask prints, noteKey);
// an entry whose identity is not the note of now (a renumbered list) is missing, never shown for another note.
const PLAIN_SHAPE = '{"N<n>": {"note": "<key>", "happens": "<what happens, in plain words>", "who": "<who is affected>", "recommend": "<what you recommend>", "why": "<why>", "risk": "<the risk it leaves in place, or none>", "yes": "<what follows a yes>", "no": "<what follows a no>"}}';
const REVIEWER_NUMBER = /\b(?:N|G|NOTE\s*)\d+\b|\[N\d+\]/i;
export function readPlainFindings(notesDir) {
  try { const j = JSON.parse(fs.readFileSync(path.join(notesDir, PLAIN_FINDINGS), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; }
}
/** The four owner lines of one question, or { missing: '<why>' } when its plain entry cannot be shown. */
export function plainFinding(entry, noteText = '') {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { missing: 'it has no plain entry' };
  const v = {};
  const empty = [], numbered = [], copied = [];
  for (const k of PLAIN_FIELDS) {
    v[k] = typeof entry[k] === 'string' ? oneLine(entry[k]) : '';
    if (!v[k]) empty.push(k);
    else if (REVIEWER_NUMBER.test(v[k])) numbered.push(k);
    else if (noteText && oneLine(noteText).includes(v[k]) && v[k].length >= 20) copied.push(k);
  }
  const why = [empty.length && `no ${empty.join(', ')}`, numbered.length && `a reviewer number in ${numbered.join(', ')}`, copied.length && `the reviewer's own words in ${copied.join(', ')}`].filter(Boolean).join('; ');
  if (why) return { missing: why };
  const risk = /^(?:none|no risk|nothing)\.?$/i.test(v.risk) ? 'It leaves no risk in place.' : `It leaves this risk in place: ${v.risk.replace(/[.\s]+$/, '')}.`;
  return {
    lines: [
      `What happens: ${v.happens}`,
      `Who is affected: ${v.who}`,
      `My recommendation: ${v.recommend.replace(/[.\s]+$/, '')} — because ${v.why.replace(/[.\s]+$/, '')}. ${risk}`,
      `Answer: yes → ${v.yes.replace(/[.;\s]+$/, '')}; no → ${v.no.replace(/[.;\s]+$/, '')}`,
    ],
  };
}
export function ownerLines(ask, notesDir) {
  if (!notesDir) return ['OWNER LINES: not ready — give --notes <dir>: the plain lines of each question are read from <notes>/' + PLAIN_FINDINGS + '; send the owner nothing until ask prints them'];
  const plain = readPlainFindings(notesDir);
  const file = quote(slash(path.join(notesDir, PLAIN_FINDINGS)));
  const own = (a) => { const e = plain['N' + a.n]; return e && typeof e === 'object' && !Array.isArray(e) && a.key && e.note === a.key ? e : null; };
  const made = ask.map((a) => {
    const e = plain['N' + a.n];
    if (e && typeof e === 'object' && !Array.isArray(e) && !own(a)) return { a, p: { missing: `its plain entry is not for this note (its "note" is not ${a.key || 'known'}: the list may have changed)` } };
    return { a, p: plainFinding(own(a), a.text) };
  });
  const missing = made.filter((x) => x.p.missing);
  if (missing.length) {
    return [`OWNER LINES: not ready — ${missing.length} of ${ask.length} question(s) have no plain lines yet; send the owner nothing until ask prints them all (never the reviewer's words above)`,
      ...missing.map((x) => `PLAIN MISSING: ${x.a.mark} — ${x.p.missing}. Write it in ${file} as ${PLAIN_SHAPE.replace('N<n>', 'N' + x.a.n).replace('<key>', x.a.key || '<key>')}, then run ask again`)];
  }
  const rows = [`OWNER LINES: send the owner these lines, in one message, and not the numbered rows above (those are the reviewer's words, kept for the record):`];
  made.forEach((x, i) => {
    rows.push(`Question ${i + 1} of ${made.length}`, ...x.p.lines);
  });
  rows.push(`MACHINE: ${made.map((x, i) => `question ${i + 1} = ${x.a.mark}`).join(', ')}`);
  return rows;
}

// The owner's words, for every kind of decision (not only a note): the words must be inside a message the owner typed
// in the session, read with the scanner's own humanWords. Guarded: a scanner without humanWords export, or no session
// log to read, gives null (not checked) and the old behaviour stays. true = found, false = not in any owner message.
const flat = (s) => String(s).toLowerCase().replace(/[\s"'`‘’“”]+/g, ' ').trim();
// exact = WHOLE_MESSAGE (2026-12-09, sanad-last-4 item 7): the words are one owner message whole, its end mark aside.
export const WHOLE_MESSAGE = 'message';
const bare = (s) => flat(s).replace(/[\s.!]+$/, '');
const saidAs = (message, words, exact) => (exact === WHOLE_MESSAGE ? Boolean(bare(words)) && bare(message) === bare(words) : exact ? wholeSentences(message, words) : flat(message).includes(flat(words)));
// exact = true (a design choice): the words must be whole sentences of one owner message (wholeSentences), or a
// question-dialog answer's chosen option equals them. Part of a sentence ("do not use option B") does not count.
// The question-dialog answers are read by the scanner itself (hooks/lib/transcript-scan.js, askAnswers: both host
// wordings and toolUseResult.answers); it exposes them as reviewDecisions on its scan result. This tool never
// parses the dialog text.
const dialogAnswers = (file, scan) => {
  if (typeof scan.scanTranscript !== 'function') return [];
  try { return ((scan.scanTranscript(file) || {}).reviewDecisions || []).map((d) => String((d && d.text) || '')); } catch { return []; }
};
// The ids of the dialogs the owner answered, by the same reading: a cancelled, refused or failed dialog, or one with no
// answer in its result, is not among them (2026-12-21, Codex review of 1.6.5, B18).
const dialogsAnswered = (file, scan) => {
  if (typeof scan.scanTranscript !== 'function') return new Set();
  try { return new Set(((scan.scanTranscript(file) || {}).reviewDecisions || []).filter((d) => d && d.id).map((d) => String(d.id))); } catch { return new Set(); }
};
// Claude first, Codex second (2026-11-20): when no Claude session log of the repository holds the words, the typed
// messages of the newest Codex session of the repository are read (note-check.mjs, codexUserMessages). The exact rule stays.
// after (review round 1): note texts; the words count only in an owner message typed after every one of them appears in the
// log. A note whose text is not found there (no plain run of 12 characters, another log) leaves the whole log, as before.
// An owner reply of any length (item 5, see MIN_WORDS): short words only as the owner's whole newest message.
export const ownerTyped = (words, o = {}, after = []) => ownerSaid(words, o, oneLine(words).length < MIN_WORDS ? WHOLE_MESSAGE : false, after);
// Review F8 (2026-12-12): lines.mjs --drop, one-job.mjs --keep and sanad.mjs size --down took a short reply ("go", "ok")
// with no check that the owner typed it. Words under MIN_WORDS characters now count there only as the owner's whole
// newest message (ownerTyped); no session log to read is a refusal too, as the words cannot be checked. Longer words stay
// as each tool had them. Returns '' when the words count, else the reason. o: { repo, notes, transcript }.
export function shortWordsRefusal(words, o = {}) {
  const said = oneLine(words);
  // 2026-12-16 (Codex review PR 113, family 28): a reply (short words, or a yes/no word such as "approved", quoted or not)
  // is an approval only as the owner's exact plain YES to Sanad's own question saved for this action (ask-yn --for o.for,
  // e.g. lines.mjs "drop-line T2"); else NOT SURE: refused, he is asked once more. Longer words stay as each tool had them.
  if (!said) return '';
  // With `o.typed`, "Yes to all" or a yes with a change is a reply too: his yes to the question saved for this action (1.6.4).
  // Third read of PR 118: a bare "Yes to all" is a reply for every tool, not only with `o.typed`: one-job.mjs --keep takes it
  // only as the yes to the question saved for keeping one job.
  const lead = leadingYes(said);
  if (!isReplyWords(unquoted(said)) && !(lead && (o.typed || lead.change === ''))) {
    // 2026-12-20 (Codex attack on PR 118): longer words were never checked, so a ticket line could be dropped with words the
    // owner never typed. `o.typed` (lines.mjs --drop): whole sentences he typed, and never a yes that turns ("Yes, but ...").
    // Third read of PR 118: "Yes, but split it." kept one job (one-job.mjs --keep): a yes that turns approves nothing, typed or not.
    if (opensWithYes(said) && !leadingYes(said)) return `"${said}" opens with a yes and then turns or asks to wait: it approves nothing; ask the owner once more, with a question he can answer with one plain yes`;
    if (!o.typed) return '';
    if (TURNS_ANYWHERE.test(said.replace(/[‘’ʼ]/g, "'"))) return `"${said}" holds a word that turns or keeps ("but", "not", "keep"…): not sure — ask the owner once more, with a question he can answer with one plain yes`;
    if (opensWithYes(said)) return `"${said}" is a yes with more words, no plain yes: ask the owner once more, with a question he can answer with one plain yes`;
    // Whole sentences: "drop the drafts rule." out of "Please do not drop the drafts rule." says the opposite (second read).
    return ownerSaid(words, o, true) === true ? '' : `"${said}" is not in any message the owner typed in this session (or the session log cannot be read): only his own words count`;
  }
  const yn = ownerApproval(words, o, o.for ?? '');
  if (yn.ok) { recordYesNo(o, yn); return ''; }
  const what = said.length < MIN_WORDS ? `is under ${MIN_WORDS} characters` : 'is a plain yes/no word';
  return `"${said}" ${what}: short words count only when they are the owner's whole newest message, his plain yes to Sanad's own saved yes/no question (ask-yn${o.for !== undefined ? ` --for "${o.for}"` : ''}) — NOT SURE: ${yn.why}. Ask him once more, with the question as the last line of your message`;
}
export function ownerSaid(words, o = {}, exact = false, after = []) {
  let repo = o.repo;
  if (!o.transcript && repo === undefined && o.notes && store) { try { const task = store.readTask(path.resolve(o.notes)); repo = task && task.repo; } catch { /* no task */ } }
  const claude = claudeOwnerSaid(words, o, exact, repo, after);
  if (claude === true || o.transcript || repo === undefined) return claude;
  let said;
  try { said = codexTypedInOrder(repo, after); } catch { return claude; }
  if (!said.length) return claude;
  // A short word (WHOLE_MESSAGE) counts only as the newest typed message (review by Codex, 2026-12-09, note 8).
  // 2026-12-13 (Codex re-check r2, PR 110 F13): and, as in a Claude log, only a message typed after every note it answers.
  const hit = (exact === WHOLE_MESSAGE ? said.slice(-1) : said).some((m) => m.afterNotes && saidAs(m.text, words, exact));
  return hit ? true : (claude === null ? false : claude);
}
// 2026-12-13 (Codex re-check r2, PR 110 F13): the Codex fallback read the owner's messages with no place in the log, so a
// "yes" typed before a later note ("Gap | a.js:6 | null input | crashes") answered it. The owner's typed messages of the
// newest Codex session of the repository (the two line kinds note-check.mjs codexUserMessages reads), in order, each with
// afterNotes: it came after a row holding every note of `after` (needleOf: every part of the note). When the order
// cannot be told (a note with no needle, or a note no row of the log holds), no message is after the notes: refused.
function codexTypedInOrder(repo, after = []) {
  const file = codexSession(repo);
  if (!file) return [];
  const rows = fs.readFileSync(file, 'utf8').split('\n');
  const texts = after.map((t) => String(t || '').trim()).filter(Boolean);
  const needles = [...new Map(texts.map(needleOf).filter(Boolean).map((n) => [n.join('\u0000'), n])).values()];
  // 2026-12-13 (Codex re-check r2, PR 110 F3): compared as decoded text (rowText), so a finding with a tab is found.
  const one = needles.length ? rows.map(rowText) : [];
  const unknown = texts.some((t) => !needleOf(t)) || needles.some((w) => !one.some((row) => rowHolds(row, w)));
  let pending = needles;
  const out = [];
  for (const [i, row] of rows.entries()) {
    if (!row.trim()) continue;
    if (pending.length) pending = pending.filter((w) => !rowHolds(one[i], w));
    let o; try { o = JSON.parse(row); } catch { continue; }
    const p = o && o.type === 'event_msg' && o.payload;
    if (!p) continue;
    let text = '';
    if (p.type === 'user_message' && typeof p.message === 'string') text = p.message;
    else if (p.type === 'item_completed' && p.item && p.item.type === 'UserMessage' && Array.isArray(p.item.content)) text = p.item.content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
    if (text) out.push({ text, afterNotes: !unknown && !pending.length });
  }
  return out;
}
// 2026-12-08 (owner, last fix part 2, B3; test 11 problem 3): the exact rule refused the owner's plan-stop words and a
// mid-turn message 4 times: each was one sentence of a longer message. The exact rule now reads whole sentences: the words
// equal one or more whole sentences of one owner message, in order ("..." or "…" between parts skips sentences). Part of a
// sentence ("use option B" of "Do not use option B.") still does not count.
const SENTENCE_END = /(?<=[.!?])\s+/;
export function wholeSentences(message, words) {
  const sentences = String(message || '').split(SENTENCE_END).map(flat).filter(Boolean);
  const parts = String(words || '').split(/\s*(?:\.\.\.|…)\s*/).map(flat).filter(Boolean);
  if (!parts.length) return false;
  let from = 0;
  for (const part of parts) {
    let hit = -1;
    for (let i = from; i < sentences.length && hit < 0; i++) {
      let run = '';
      for (let j = i; j < sentences.length; j++) {
        run = run ? run + ' ' + sentences[j] : sentences[j];
        if (run === part) { hit = j; break; }
        if (run.length > part.length) break;
      }
    }
    if (hit < 0) return false;
    from = hit + 1;
  }
  return true;
}
// The needle of a note: the longest run of its text that a session log row holds as written (the scanner joins the
// report's columns with " — "; a quote or a backslash is escaped in the row), 12 characters or more.
// 2026-12-12 (Codex re-check, PR 110 F9): a note of short columns only ("Gap — a.js:6 — null input — crashes") had no
// run of 12 characters, so it was "not in this log" and an earlier "yes" still answered it. Such a note's needle is now
// its parts (each run of 3 characters or more, 12 or more in all), and a row holds the note when it holds every part.
// A needle is a list of parts; '' (no needle) only when the parts are too short to find the note.
// 2026-12-13 (Codex re-check r2, PR 110 F6, on the Codex and the Claude log alike): the needle was the note's longest
// run, often its place alone ("src/components/orders/OrderDetails.tsx:42"), so a search output row that named the file
// placed the note there and an earlier "yes" answered it. Every note's needle is now all its parts: its place, its input
// and its result (each run of 3 characters or more), and each grade bracket ("(CLIENT STATE)") on its own, as the block
// line writes it before the place (`Bug (CLIENT STATE) | src/a.js:6 | …`). A row holds the note only with every part;
// spaces are compared as one space (oneSpace), as the scanner keeps the note's text.
const NEEDLE_PART = /[^"\\\u0000-\u001f]+/g;
const needleOf = (text) => {
  const cols = String(text || '').split(' — ').flatMap((c) => {
    const brackets = [];
    const rest = c.trim().replace(/^(?:\([^()]{1,80}\)\s*)+/, (m) => { brackets.push(...m.match(/\([^()]*\)/g)); return ''; });
    return [...brackets, rest];
  });
  const parts = [...new Set(cols.flatMap((c) => c.match(NEEDLE_PART) || []).map((x) => x.replace(/\s+/g, ' ').trim().slice(0, 80)).filter((x) => x.length >= 3))];
  return parts.join('').length >= 12 ? parts : '';
};
const oneSpace = (row) => row.replace(/[ \t]+/g, ' ');
// 2026-12-13 (Codex re-check r2, PR 110 F3): a finding with a tab ("null<TAB>input") is kept by the scanner with one space,
// but its saved JSON row holds `null\tinput`: no row held the note, the order check was cleared, and an earlier "yes"
// answered it. A row is now compared as decoded text: its JSON strings, each run of spaces as one space (a row that is no
// JSON stays as written). The needle's parts never hold a quote, a backslash or a control character.
const rowText = (row) => {
  let entry;
  try { entry = JSON.parse(row); } catch { return oneSpace(row); }
  const out = [];
  const walk = (v) => { if (typeof v === 'string') out.push(v); else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x); };
  walk(entry);
  return out.join('\u0000').replace(/\s+/g, ' ');
};
const rowHolds = (row, needle) => needle.every((p) => row.includes(p));
function claudeOwnerSaid(words, o, exact, repo, after = []) {
  let scan;
  try { scan = loadScan(); } catch { return null; }
  if (typeof scan.humanWords !== 'function') return null;
  let file = '';
  try {
    if (o.transcript) file = findTranscript({ transcript: o.transcript });
    else if (repo !== undefined) file = transcriptCandidates(repo).slice(0, MAX_SESSIONS)[0] || '';
  } catch { return null; }
  if (!file || !isFile(file)) return null;
  const want = flat(words);
  const rows = fs.readFileSync(file, 'utf8').split('\n');
  const texts = after.map((t) => String(t || '').trim()).filter(Boolean);
  let pending = [...new Map(texts.map(needleOf).filter(Boolean).map((n) => [n.join('\u0000'), n])).values()];
  // 2026-12-13 (Codex re-check r2, PR 110 F3): rows compared as decoded text (rowText). A note whose place in this log
  // cannot be told for certain (no needle, or no row holds it) refuses the owner's answer, as the Codex log does; it
  // was read against the whole log, so a "yes" typed before the note answered it. The owner is asked once more.
  const one = pending.length ? rows.map(rowText) : [];
  if (texts.some((t) => !needleOf(t)) || pending.some((w) => !one.some((row) => rowHolds(row, w)))) return false;
  // 2026-12-12 (Codex review PR 110 F6): a short word counts only as the owner's newest reply. A question-dialog answer is a
  // reply too, in its place in the log (found by the dialog call's id, as the scanner keeps it): an older dialog "yes"
  // never outweighs a newer typed "wait, not yet".
  const dialogs = new Map();
  if (exact === WHOLE_MESSAGE && typeof scan.scanTranscript === 'function') {
    try { for (const d of (scan.scanTranscript(file) || {}).reviewDecisions || []) if (d && d.id) dialogs.set(String(d.id), [...(dialogs.get(String(d.id)) || []), String(d.text || '')]); } catch { dialogs.clear(); }
  }
  const dialogOf = (entry) => {
    const c = entry && entry.type === 'user' && entry.message && Array.isArray(entry.message.content) ? entry.message.content : [];
    const ids = c.filter((b) => b && b.type === 'tool_result' && dialogs.has(String(b.tool_use_id))).map((b) => String(b.tool_use_id));
    return ids.length ? ids.flatMap((id) => dialogs.get(id)) : null;
  };
  let any = false, newest = null;
  for (const [i, row] of rows.entries()) {
    if (!row.trim()) continue;
    if (pending.length) pending = pending.filter((w) => !rowHolds(one[i], w));
    let entry; try { entry = JSON.parse(row); } catch { continue; }
    let said = null; try { said = scan.humanWords(entry); } catch { said = null; }
    // 2026-12-12 (Codex review PR 110 F9): the newest reply keeps whether it came after every note it answers.
    if (said) newest = { texts: [said], dialog: false, afterNotes: !pending.length };
    else if (exact === WHOLE_MESSAGE) { const answers = dialogOf(entry); if (answers) newest = { texts: answers, dialog: true, afterNotes: !pending.length }; }
    if (exact === WHOLE_MESSAGE) continue;
    if (said && saidAs(said, words, exact)) { if (!pending.length) return true; any = true; }
  }
  // Review by Codex (2026-12-09, note 8): a short word counts only as the owner's newest reply, never a "go" given for an
  // earlier plan in the same session; and only when that reply came after the notes it answers (F9).
  if (exact === WHOLE_MESSAGE) {
    if (!newest || !newest.afterNotes) return false;
    return newest.texts.some((t) => (newest.dialog ? flat(t) === want : saidAs(t, words, exact)));
  }
  if (any) return false;   // typed only before the note was given
  if (exact && dialogAnswers(file, scan).some((opt) => flat(opt) === want)) return true;
  return false;
}

// 2026-12-13 (Codex re-check r4, PR 110 F1 and F2): the CI answer (sanad.mjs ci-answer) took a "yes" the owner gave to
// another question in the same dialog, and a "yes" of an older Codex session when the current Claude session said "no".
// One simple rule, used only by ci-answer: the owner's newest typed message is the words, whole (its end mark aside), and
// the last assistant text before that message is the question alone, word for word (case, spaces and a final full stop
// aside). One session decides: of the Claude log and the newest Codex session of this repository, the one written last
// (Codex re-check r5); never the other one when the first does not
// match. A dialog answer is no typed message. true = saved may go on; false = not that reply; null = no log to read.
export function ownerAnswered(words, question, repo) {
  if (repo === undefined || !bare(words) || !String(question || '')) return null;
  const r = lastReply({ repo });
  if (r === null) return null;
  const newest = r.newest;
  // The assistant message just before the reply is the question alone: a "yes" to a message that also asks for the go
  // is not certain to answer this question, so it is not saved (the owner is asked once more).
  return Boolean(newest) && bare(newest.text) === bare(words) && bare(newest.asked) === bare(question);
}
// 2026-12-15 (owner, 1.5.0 item 29): ownerAnswered's own reader, shared with the yes/no answer (yesNoAnswer), unchanged:
// the owner's newest typed message in one session log and the assistant text just before it. { newest: { text, asked } |
// null }, or null when no session log can be read. transcript: a named Claude log (the yes/no answer's --transcript);
// else the session of repo, as ownerAnswered reads it.
// 2026-12-16 (Codex check f36c, PR 113 family 36): try-it.mjs `tried` reads it too. The reply also keeps `cut` (a host tag
// in the same text as his words: humanWords drops it, so what he typed is not certain word for word), `dialogLater` (a
// question dialog came after it) and `afterSeen` (a line holding `after` came before it).
const HOST_BLOCK = /<(task-notification|system-reminder)>[\s\S]*?<\/\1>/g;
const hostInside = (entry) => {
  const a = entry.attachment, c = entry.message && entry.message.content;
  const texts = a && typeof a.prompt === 'string' ? [a.prompt] : typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => String(b.text || '')) : [];
  return texts.some((s) => s.replace(HOST_BLOCK, '').trim() && /<\/?(?:task-notification|system-reminder)>/.test(s));
};
const shownLines = (text) => new Set(String(text).split(/\r?\n/).map((l) => l.trim()));
// 2026-12-22 (owner, 1.6.5: his yes to a secret in the history is saved): a saved answer is read again in its own log. `upTo`:
// the time of that reply, and nothing after it is read; `codexLog`: the log is this Codex one. `file`: the log that was read.
export function lastReply({ transcript, repo, after = '', upTo, codexLog = '' }) {
  let file = '';
  if (codexLog) file = '';
  else if (transcript !== undefined) { try { file = findTranscript({ transcript }); } catch { return null; } }
  else {
    if (repo === undefined) return null;
    try { file = transcriptCandidates(repo).slice(0, MAX_SESSIONS)[0] || ''; } catch { file = ''; }
  }
  if (file && !isFile(file)) file = '';
  // 2026-12-13 (Codex re-check r5, PR 110 F1): the active session is the one written last: an older Claude log of the
  // repository does not hide the Codex session the owner answers in now (or the other way round). Still one session only.
  let codex = codexLog;
  if (!codexLog && transcript === undefined) { try { codex = codexSession(repo); } catch { codex = ''; } }
  const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return -1; } };
  if (file && codex && mtime(codex) > mtime(file)) file = '';
  let turns = null, answeredIds = () => new Set();
  if (file) {
    let scan;
    try { scan = loadScan(); } catch { return null; }
    if (typeof scan.humanWords !== 'function') return null;
    turns = (entry) => {
      const c = entry && entry.type === 'assistant' && entry.message && Array.isArray(entry.message.content) ? entry.message.content : null;
      // 2026-12-16 (Codex review PR 113, family 28, G7): a question dialog the assistant opens is a turn to the owner too.
      if (c) {
        const ids = c.filter((b) => b && b.type === 'tool_use' && b.name === 'AskUserQuestion').map((b) => String(b.id || ''));
        return { asked: c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n'), dialog: ids.length > 0, dialogIds: ids };
      }
      let said = null; try { said = scan.humanWords(entry); } catch { said = null; }
      // 1.6.5 item 7: the tool results of this line, so a dialog's answer is known with its time.
      const u = entry && entry.type === 'user' && entry.message && Array.isArray(entry.message.content) ? entry.message.content : [];
      return { said, cut: Boolean(said) && hostInside(entry), results: u.filter((b) => b && b.type === 'tool_result').map((b) => String(b.tool_use_id || '')) };
    };
    answeredIds = () => dialogsAnswered(file, scan);
  } else {
    file = codex;
    if (!file) return null;
    // The two kinds of owner message codexTypedInOrder reads, and the assistant's own text of the same event lines.
    const texts = (c) => (Array.isArray(c) ? c.filter((x) => x && typeof x.text === 'string').map((x) => x.text).join('\n') : '');
    turns = (o) => {
      const p = o && o.type === 'event_msg' && o.payload;
      if (!p) return {};
      if (p.type === 'agent_message' && typeof p.message === 'string') return { asked: p.message };
      if (p.type === 'item_completed' && p.item && p.item.type === 'AgentMessage') return { asked: texts(p.item.content) };
      if (p.type === 'user_message' && typeof p.message === 'string') return { said: p.message };
      if (p.type === 'item_completed' && p.item && p.item.type === 'UserMessage') return { said: texts(p.item.content) };
      return {};
    };
  }
  let rows;
  try { rows = fs.readFileSync(file, 'utf8').split('\n'); } catch { return null; }
  // 2026-12-16 (Codex review PR 113, family 28, G7): the newest reply also keeps its time (the log line's timestamp, NaN
  // when it has none) and `later`: an assistant message or a question dialog came after it. ownerAnswered reads only
  // text and asked, as before. 2026-12-16 (family 28, wave 2 and round 2): an owner message or a dialog clears `asked`; the
  // reply keeps the time of his message before (prevAt), the dialogs since it, and `unreadable`: a later line is no JSON.
  // 2026-12-21 (owner, 1.6.5 item 7): "a dialog answered before the question was saved never blocks the tie." Each dialog
  // since his message before keeps the time it was opened and the time its result came (`answered`: NaN until the log
  // shows it; the first result closes the dialog), in `dialogList`; yesNoAnswer weighs them against the question's save time.
  // 2026-12-21 (Codex review of 1.6.5, B18): a result is not yet an answer (a cancelled dialog has one too): answeredIds()
  // gives the ids of the dialogs the owner really answered.
  // 2026-12-22 (second read of 1.6.5): the reply also keeps `before`: every text of Sanad since his message before, as one
  // message is often several log lines (the text, a tool call, then the question alone).
  let asked = '', before = '', newest = null, dialogs = 0, seen = false, list = [];
  const open = new Map();
  for (const row of rows) {
    if (!row.trim()) continue;
    let entry, t; try { entry = JSON.parse(row); t = turns(entry); } catch { if (newest) newest.unreadable = true; continue; }
    const when = Date.parse(String((entry && entry.timestamp) || ''));
    for (const id of t.results || []) { const d = open.get(id); if (d) { d.answered = when; open.delete(id); } }
    if (newest && (t.asked || t.dialog)) newest.later = true;
    if (newest && t.dialog) newest.dialogLater = true;
    if (t.dialog) {
      asked = ''; dialogs++;
      for (const id of t.dialogIds || ['']) { const d = { id, opened: when, answered: NaN }; list.push(d); if (id) open.set(id, d); }
    }
    if (t.asked) { asked = t.asked; before += t.asked + '\n'; }
    if (t.said) { newest = { text: t.said, asked, before, at: when, later: false, prevAt: newest ? newest.at : -Infinity, dialogs, dialogList: list, cut: Boolean(t.cut), afterSeen: seen }; asked = before = ''; dialogs = 0; list = []; if (upTo !== undefined && !(when < upTo)) break; }
    // 2026-12-17 (Codex review PR 113, round 4, r4-tryit): only Sanad's own message text shows `after` to the owner; a tool
    // output he never saw does not. `after` given as the printed block (its lines): every line of it, spaces aside, is a
    // line of that one message (the plan's id alone, in a question, shows no plan).
    if (after && t.asked && (Array.isArray(after) ? after.length > 0 && after.every((l) => shownLines(t.asked).has(String(l).trim())) : t.asked.includes(after))) seen = true;
  }
  return { newest, answeredIds, file, codex: file === codex };
}

// 2026-12-15 (owner, 1.5.0 item 29): "when Sanad's own latest question is a yes/no question, the owner's plain yes or no is a
// full answer. The tool records the question text together with the answer. Only the owner's own typed reply counts."
// The plain certain case only, read from the structure, never from free wording:
//   1. Sanad saved its question with ask-yn just before it asked (YES_NO_FILE, the newest one counts), one line ending with ?;
//   2. the owner's newest typed message in the session log (the scanner's humanWords: no dialog answer, no tool result, no
//      file or prompt text) is, whole, one entry of YES_ANSWERS or NO_ANSWERS (case, spaces and a final . ! ، aside; a quote
//      mark is no end mark, so a quoted "yes" is no plain yes);
//   3. the assistant text right before that message has the saved question, as saved (spaces aside), as its exact last
//      line; the question was saved before the reply, and no assistant message or dialog came after it (2026-12-16,
//      Codex review PR 113, family 28: G7, G8).
// Anything else is "not sure": the caller takes its older path, which refuses exactly as before.
// YES_ANSWERS is lines.mjs GO_APPROVALS (a test keeps the two equal): lines.mjs imports this file while it runs, so this file
// does not import it back (an entry module that waits for itself never ends).
export const YES_NO_FILE = 'yes-no.json';
export const YES_ANSWERS = Object.freeze(['yes', 'go', 'go ahead', 'approve', 'approved', 'ok', 'okay', 'نعم', 'موافق', 'تم', 'تمام', 'اعتمد']);
// 2026-12-22 (owner, 1.6.5 item R): "Plain Arabic yes answers are not understood." His usual replies are a plain yes too,
// word for word as listed (no other spelling), only as his whole newest message right after Sanad's saved question, and
// "never for a push, publish, merge, release, ship or deploy question: there the list stays exactly as it is now" (asksPush,
// below). So they are a list of their own, beside YES_ANSWERS; lines.mjs GO_ARABIC is the same list (a test keeps them equal).
// "ايه؟" is a question: a question mark is no end mark (plainReply), so it is no yes.
export const YES_ARABIC = Object.freeze(['اوك', 'أوك', 'اوكي', 'ايه', 'إيه', 'ايوا', 'أيوه', 'يس', 'نعم ابدا', 'نعم كمل', 'تمام ابدا', 'موافق ابدا']);
export const NO_ANSWERS = Object.freeze(['no', 'nope', 'not now', 'not yet', 'wait', 'stop', 'لا', 'ليس الآن', 'انتظر', 'توقف']);
const plainReply = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().replace(/[\s.!،]+$/u, '').toLowerCase();
// 2026-12-20 (owner, 1.6.4 item 6): "a yes inside a sentence ("Yes to all, with one change: ...") counts as yes." A reply
// that opens with a clear yes (yes, yes to all, go, go ahead, approve, approved, نعم, موافق, اعتمد; "ok", "okay", "تم" and
// "تمام" are too loose to open a sentence) and then a , : ; . or a dash, is a yes, and what follows is the owner's change,
// kept with the answer. A rest that opens with but, wait, stop, no, not, however, except, unless, لكن, بس, انتظر, لا or
// توقف is no yes: not sure, as before. Which rule wins: this one over "exactly one plain yes ... alone" (2026-12-16, family
// 28) for every saved question but a push, publish, merge, release or ship one (PUSH_QUESTION; a deploy is a publish).
// 2026-12-20 (owner, from the live try of 1.6.4): "a "Yes to all" reply, with or without a change, also drops those lines.
// Keep the plain-yes rule only for push, publish, merge, release and ship." So "yes to all" alone is a yes too (YES_TO_ALL,
// a change of ''): the plan itself asks for it ("Reply yes to all"), and no list held it.
const YES_TO_ALL = /^(?:yes\s+to\s+(?:all|everything|both)|نعم\s+(?:للكل|للجميع|على\s+الكل)|موافق\s+(?:على\s+الكل|على\s+الجميع))[\s.!،]*$/iu;
const YES_OPEN = '(?:yes(?:\\s+to\\s+(?:all|everything|both))?|go(?:\\s+ahead)?|approve|approved|نعم(?:\\s+(?:للكل|للجميع|على\\s+الكل))?|موافق(?:\\s+(?:على\\s+الكل|على\\s+الجميع))?|اعتمد)';
const LEAD_YES = new RegExp(`^${YES_OPEN}\\s*(?:[,:;.،؛]|\\s[-–—])\\s*(.+)$`, 'iu');
// The same opening with any sign after the yes ("Yes! Keep it local."): more words than a yes, so no push order.
const YES_MORE = new RegExp(`^${YES_OPEN}\\s*[^\\p{L}\\p{N}\\s'’-].*[\\p{L}\\p{N}]`, 'iu');
// Third read of PR 118: "Yes to all but do not push." has no sign after the yes. A yes word (not "go", which opens a push
// order such as "go ahead and push it") with any more words after it is more than a yes too.
const YES_WORDS = /^(?:yes|approved?|نعم|موافق|اعتمد)(?![\p{L}\p{N}]).*[\p{L}\p{N}]/iu;
const LEAD_TURN = /^(?:but|wait|stop|no|not|nope|however|except|unless|don'?t|do not|لكن|بس|انتظر|لا|توقف|ما عدا|إلا|الا)(?![\p{L}\p{N}])/iu;
// 2026-12-20 (Codex review of PR 118): "Yes, please don't start yet." is no go: a rest that asks to wait anywhere in it is not sure.
// The second read: "Yes, please stop until I review it." passed. So stop, wait, pause, hold or until anywhere asks once more,
// also when it only names a value ("a wait time of 10 seconds"): one more question is safer than a wrong start.
const LEAD_HOLD = /(?<![\p{L}\p{N}])(?:wait|stop|pause|hold|until|not yet|not now|(?:don't|do not) (?:start|begin|go|proceed|run|build|do (?:it|that|this|any))|انتظر|توقف|ليس الآن|لا تبدأ)(?![\p{L}\p{N}])/iu;
// Third read of PR 118: "emergency" holds "merge", so merge counts only as a word of its own; push, publish, release and
// deploy count inside a word too ("republish", last read).
export const PUSH_QUESTION = /push|publish|releas|deploy|\bmerg(?:e|es|ed|ing)\b|\bship(?:s|ped|ping)?\b|نشر|أنشر|دمج|أدمج|إصدار/i;
// Last read of PR 118: "Go ahead but do not push." was saved as a push order, and "OK, but keep T2." dropped T2. A typed
// sentence for a push or for dropping a ticket line counts only with no word that turns or holds anywhere in it; else the
// owner is asked once more. "leave" and "اترك" are not on the list: "leave the drafts rule for now" is how a drop is said.
export const TURNS_ANYWHERE = /(?<![\p{L}\p{N}])(?:but|not|no|never|don'?t|do not|except|unless|wait|stop|hold|until|keep|لا|لكن|بس|انتظر|ليس|توقف|أبق|ابق)(?![\p{L}\p{N}])/iu;
// Arabic words that push, but also pay, raise and ship goods ("صفحة الدفع", the payment page): a push word only in a question
// saved for no action of its own.
const PUSH_MAYBE = /دفع|رفع|شحن/;
// 2026-12-22 (owner, 1.6.5 item R): a question that may ask for a push, publish, merge, release, ship or deploy, also beside
// something else ("Fix it and push?"), in English or Arabic, whatever action it was saved for: YES_ARABIC is no yes to it.
// Wider than PUSH_QUESTION on purpose (a PR, production, "صفحة الدفع"): at worst he is asked once more, as before. Read with
// the hamza forms, vowel marks and tatweel folded (أ إ آ are ا).
const MAY_PUSH = /push|publish|releas|deploy|(?<!\be)merg|\b(?:re)?ship(?:s|ped|ping)?\b|\bprs?\b|pull[\s-]*request|\bprod(?:uction)?\b|\bgo(?:es|ing)?\s+live\b|نشر|دمج|اصدار|اصدر|اطلاق|اطلق|دفع|رفع|شحن|انتاج|بوش|ميرج|ديبلوي|ريليز|طلب\s+سحب/i;
const foldLetters = (text) => String(text ?? '').normalize('NFKD').replace(/[\p{M}\p{Cf}ـ]/gu, '');
export const asksPush = (text) => MAY_PUSH.test(foldLetters(text));
// 2026-12-22 (second read of 1.6.5): "I will push the branch." and then "Approve?" took "اوك": only the question's own words
// were read. So all Sanad wrote since the owner's message before is read too (lastReply `before`). One line says nothing of
// this message: the heading every plan has (plan-stop.mjs SECTIONS; a test ties the two), else no plan could take the words.
const PLAN_HEADING = /^[\s#*]*WHAT BREAKS ON DEPLOY[\s:*]*$/gm;
const withoutPlanHeading = (message) => String(message ?? '').replace(PLAN_HEADING, '');
/** True when the words open with a yes of YES_ARABIC (the hamza forms folded) and are not that plain yes ("اوك غير اللون"):
 *  that is not sure, never a yes, a push order or a choice. 2026-12-22 (third read of 1.6.5): whatever follows the yes, also a
 *  mark alone: "تمام ابدا؟" was saved as a push order. */
export function opensWithArabicYes(words) {
  const said = foldLetters(words).replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}]+/u, '');
  return yesNoOf(words) === '' && YES_ARABIC.map(foldLetters).some((yes) => said.startsWith(yes) && !/^[\p{L}\p{N}]/u.test(said.slice(yes.length)));
}
// 2026-12-22 (third read of 1.6.5): a long push order says the push itself. "تمام ابدا؟", "go ahead?" and "تمام غير اللون" were
// saved as one, as any 8 typed characters were. So: no question, no approval word before more words, and a word for the push.
const OPENS_APPROVED = new RegExp(`^(?:${YES_ANSWERS.filter((w) => !/^go\b/.test(w)).join('|')})(?![\\p{L}\\p{N}])`, 'iu');
// 2026-12-23 (last read of 1.6.5): any sentence that named a push or a PR was one ("Review PR 42.", "The push button is
// blue."). So one sentence of his must be the order itself, whole: a verb that pushes, what it pushes or where to, and no
// more than "now", "please" and the like; after a comma he may go on ("push it now, the proof can finish after"). An order
// tied to something later ("if", "when", "after" …) is none. Any other wording is asked once more, with a plain yes.
const PUSHES = (() => {
  const any = (...list) => `(?:${list.join('|')})`, end = '(?![\\p{L}\\p{N}])', name = '[\\w.-]+/[\\w./-]+';
  const place = any(`(?:(?:the|our|my)\\s+)?${any('staging', 'stage', 'dev', 'develop', 'development', 'test', 'testing', 'qa', 'uat', 'integration', 'main', 'master', 'prod', 'production', 'origin', 'remote', 'upstream', 'github', 'gitlab', 'bitbucket', 'azure', 'npm', 'nuget', 'branch', 'pr', 'pull\\s+request', 'repo', 'repository')}(?:\\s+(?:branch|server|environment|repo|repository))?`,
    name, '(?:ال)?(?:تجربة|تطوير|انتاج|فرع|مستودع)');
  const more = any(`(?:to|on|into|الى|على|ل)\\s+${place}`, 'لل(?:تجربة|تطوير|انتاج|فرع|مستودع)', 'now', 'right\\s+(?:now|away)', 'straight\\s+away', 'immediately', 'today', 'please', 'already', 'again', 'anyway', 'directly', 'live', 'as\\s+(?:it\\s+)?is', 'for\\s+me', 'with\\s+(?:a|the)\\s+(?:draft\\s+)?pr',
    'الان', 'حالا', 'فورا', 'اليوم', 'مباشرة', 'رجاء', 'لو\\s+سمحت', 'من\\s+فضلك') + end;
  const small = '(?!(?:of|for|about|in|on|to|from|with|after|before|and|or|review)\\b)[\\w\'#-]+\\s+';
  const what = any(`(?:the|this|my|our|your|these|those|that|all(?:\\s+the)?)\\s+(?:${small}){0,2}(?:branch|changes?|code|commits?|fix(?:es)?|hotfix|work|feature|pr|pull\\s+request|package|release|update|version)`,
    'it', 'this', 'that', 'them', 'these', 'those', 'all(?:\\s+of\\s+it)?', 'everything', '(?:pr|pull\\s+request)\\s*#?\\d+', `(?:branch\\s+)?${name}`, 'branch\\s+[\\w.-]+') + end;
  const arabicWhat = '(?:(?:هذا|هذه)\\s+)?(?:ال)?(?:فرع|تغيير|تغييرات|تعديل|تعديلات|كود|شغل|عمل|حزمة|اصلاح|اصلاحات|نسخة|اصدار|ميزة)' + end;
  const order = any(`(?:push|publish|deploy|ship|release)${end}(?:\\s+${what})?`, `(?:open|create|make|raise|submit)\\s+(?:(?:a|the)\\s+)?(?:draft\\s+)?(?:pr|pull\\s+request)${end}`, `(?:do|make|start)\\s+the\\s+(?:push|deploy|release)${end}`,
    `(?:ادفع|انشر|ارفع|اصدر|اطلق)(?:ه|ها|هم)?${end}(?:\\s+${arabicWhat})?`, `(?:(?:سو|سوي|اعمل|نفذ)\\s+)?(?:ال)?(?:بوش|push)${end}`, `(?:سو|سوي|اعمل|نفذ)\\s+(?:ال)?(?:نشر|دفع|رفع)${end}`, `(?:افتح|انشي|اعمل|سو|سوي)\\s+(?:ال\\s*)?(?:pr|طلب\\s+(?:ال)?(?:سحب|دمج))${end}`);
  const fine = '(?:(?:that|it|all|this|everything)(?:\'?s|\\s+is)?\\s+)?(?:(?:looks|works|is)\\s+)?(?:good|fine|great|perfect|nice|right|correct|done)|it\\s+works|thanks|thank\\s+you';
  const lead = any('go\\s+ahead(?:\\s+and)?', 'go(?:\\s+and)?', 'now', 'please', 'just', 'so', 'finally', 'you\\s+(?:can|may|should|must)', 'i\\s+want\\s+you\\s+to', 'let\'?s', 'let\\s+us', 'commit(?:\\s+(?:it|this|them|everything))?\\s+and', fine, 'هيا', 'يلا', 'خلاص', 'الان', 'رجاء', 'من\\s+فضلك', 'لو\\s+سمحت') + end;
  return new RegExp(`^(?:${lead}[,،]?\\s+)*${order}(?:\\s+${more})*(?:(?:\\s+and\\s+(?:then\\s+)?|\\s+و\\s*)${order}(?:\\s+${more})*)?(?:\\s*[,،].*)?$`, 'iu');
})();
const PUSH_LATER = /(?:^|[.!;,،:]\s*|\s(?:and|و)\s*)(?:if|when|once|after|as\s+soon\s+as|later|tomorrow|only|اذا|لما|بعد|عندما|غدا|بكره|لاحقا)(?![\p{L}\p{N}])/iu;
export function ordersPush(words) {
  const said = foldLetters(words).replace(/[‘’ʼ]/g, "'").replace(/\s+/g, ' ').trim();
  if (!asksPush(said) || /[?؟]/u.test(said) || PUSH_LATER.test(said) || OPENS_APPROVED.test(said.replace(/^[^\p{L}\p{N}]+/u, ''))) return false;
  return said.split(/[.!]+(?=\s|$)|;/u).some((s) => PUSHES.test(s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')));
}
// The words are whole sentences of one message of his, their end mark aside: "push it now" out of "Do not push it now." is none.
const orderTyped = (words, o) => ['', '.', '!'].some((mark) => ownerSaid(words + mark, o, true) === true);
/** True when the words are a yes with more words after it ("Yes, but wait", "Yes, with one change: ..."), so no plain yes. */
export const opensWithYes = (words) => opensWithArabicYes(words) || [LEAD_YES, YES_TO_ALL, YES_MORE, YES_WORDS].some((re) => re.test(String(words ?? '').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim()));
/** { change } when the reply is "yes to all" ('' for no change), or opens with a clear yes and a separator and goes on with
 *  no turn-down; null otherwise. */
export function leadingYes(words) {
  const said = String(words ?? '').replace(/\s+/g, ' ').trim();
  if (YES_TO_ALL.test(said)) return { change: '' };
  const m = LEAD_YES.exec(said);
  if (!m) return null;
  // One closing mark goes; ".." and "..." are the owner's own words ("set the path to ..").
  const change = m[1].replace(/(?<![.!،])[.!،]$/u, '').trim(), read = change.replace(/[‘’ʼ]/g, "'");
  return !/[\p{L}\p{N}]/u.test(change) || LEAD_TURN.test(read) || LEAD_HOLD.test(read) ? null : { change };
}
/** 'yes' or 'no' when the whole words are one entry of the fixed lists; '' otherwise. A yes of YES_ARABIC is no yes to a push
 *  question: yesNoAnswer, which ties the words to the saved question, refuses it there. */
export function yesNoOf(words) {
  const said = plainReply(words);
  return YES_ANSWERS.includes(said) || YES_ARABIC.includes(said) ? 'yes' : NO_ANSWERS.includes(said) ? 'no' : '';
}
export function readYesNo(notesDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(notesDir, YES_NO_FILE), 'utf8'));
    return { asked: Array.isArray(j && j.asked) ? j.asked.filter((a) => a && typeof a.question === 'string') : [], answers: Array.isArray(j && j.answers) ? j.answers : [] };
  } catch { return { asked: [], answers: [] }; }
}
const writeYesNo = (notesDir, record) => fs.writeFileSync(path.join(notesDir, YES_NO_FILE), JSON.stringify({ version: 1, ...record }, null, 2) + '\n');
// A yes/no question as ask-yn saves it: one line, ending with ? (or ؟), at most 400 characters. '' when it is fine.
export function yesNoQuestionProblem(question) {
  const q = oneLine(question || '');
  if (!q) return 'ask-yn needs --question "<the yes/no question>"';
  if (q !== String(question).trim()) return 'the question is one line, as it stands at the end of your message';
  if (!/[?؟]$/u.test(q)) return 'a yes/no question ends with a question mark';
  if (q.length > 400) return 'the question is at most 400 characters: put the brief above it, the question alone on the last line';
  return '';
}
// The notes folder of a yes/no answer: --notes, else the work tree's task (notes-dir.mjs taskDirOf). '' when none.
function yesNoFolder(o) {
  if (o.notes) return path.resolve(o.notes);
  if (o.repo === undefined || !store || typeof store.taskDirOf !== 'function') return '';
  try { return store.taskDirOf(path.resolve(o.repo)) || ''; } catch { return ''; }
}
/**
 * The owner's yes or no to Sanad's own saved question: { ok: true, question, for, answer, words } or { ok: false, why }.
 * 2026-12-16 (Codex review PR 113, family 28, round 2): only the newest saved question (the receipt), saved for forWhat
 * (ask-yn --for; ANY_FOR: the plain record), the only action saved between his message before and his reply (round 4: an
 * older save for the same action is replaced), the last line before it; the
 * reply his whole newest message, exactly one list entry (A-Z folded), the words given; nothing after it. Else not sure.
 * 2026-12-22 (owner, 1.6.5): a saved answer is judged again by these same rules with `o.asked` (its saved question), the log it
 * was read in (`o.transcript` or `o.codexLog`) and `o.upTo` (its time). `log`, `codex`, `askedAt`, `repliedAt`: what that needs.
 */
export const ANY_FOR = Symbol('any action');
export function yesNoAnswer(words, o = {}, forWhat = '') {
  // 2026-12-16 (owner, 1.5.0 item 29, restored): a yes or no with its end mark ("Go.", "Yes.", "تم،") is a plain yes or
  // no again (yesNoOf); the words given must still be his whole newest typed message, exactly (below).
  // 1.6.4 item 6: a reply that opens with a clear yes and goes on with a change is a yes (leadingYes), never for a push.
  const lead = yesNoOf(words) ? null : leadingYes(words);
  const answer = yesNoOf(words) || (lead ? 'yes' : '');
  if (!answer) return { ok: false, why: `"${oneLine(words || '').slice(0, 80)}" is not exactly one plain yes or no of the fixed lists, alone (${[...YES_ANSWERS, ...YES_ARABIC].join(', ')} / ${NO_ANSWERS.join(', ')}), nor a clear yes followed by a change ("Yes to all, with one change: ...")` };
  const notesDir = yesNoFolder(o);
  const all = o.asked ? [o.asked] : notesDir ? readYesNo(notesDir).asked : [], asked = all[all.length - 1];
  if (!asked) return { ok: false, why: `no yes/no question of Sanad is saved${notesDir ? ` in ${slash(notesDir)}` : ' (no notes folder)'}: save it with ask-yn just before asking` };
  let repo = o.repo === undefined ? undefined : path.resolve(o.repo);
  if (!o.transcript && repo === undefined && notesDir && store) { try { const task = store.readTask(notesDir); repo = task && task.repo; } catch { repo = undefined; } }
  const r = lastReply({ transcript: o.transcript, repo, upTo: o.upTo, codexLog: o.codexLog });
  if (r === null) return { ok: false, why: 'no session log of the owner\'s messages can be read' };
  const savedFor = String(asked.for || '');
  if (forWhat !== ANY_FOR && savedFor !== forWhat) return { ok: false, why: `the saved question "${asked.question}" is for "${savedFor}", not for "${forWhat}" (ask-yn --for)` };
  if (lead && (PUSH_QUESTION.test(savedFor) || PUSH_QUESTION.test(String(asked.question)) || (!savedFor && PUSH_MAYBE.test(String(asked.question))))) return { ok: false, why: `a yes with more words ("${oneLine(words).slice(0, 80)}") is no plain yes to a push, publish, merge or release question: those keep the exact plain yes` };
  // 1.6.5 item R: a push, publish, merge, release, ship or deploy question keeps its own list (YES_ANSWERS).
  if (YES_ARABIC.includes(plainReply(words)) && (asksPush(savedFor) || asksPush(asked.question))) return { ok: false, why: `"${oneLine(words)}" is no plain yes to a push, publish, merge, release, ship or deploy question: those take only ${YES_ANSWERS.join(', ')}` };
  // Third read of PR 118: a reply on two lines, given on one line (lines.mjs --go), is the same words.
  if (!r.newest || oneLine(r.newest.text) !== oneLine(words)) return { ok: false, why: `"${oneLine(words)}" is not, exactly, the owner's whole newest typed message` };
  const lastLine = oneLine(String(r.newest.asked || '').split(/\r?\n/).filter((l) => l.trim()).pop() || '');
  if (lastLine !== oneLine(asked.question)) return { ok: false, why: `the last line of Sanad's message right before his reply is not the saved question "${asked.question}"` };
  // 2026-12-22 (third read of 1.6.5): "I will push the branch." and then "Approve?" took "Yes to all." the same way. For a
  // question saved for an action of its own (the plan) only the plain words for a push count: a plan may name a PR or a payment page.
  const above = withoutPlanHeading(r.newest.before);
  const namesPush = lead && savedFor ? PUSH_QUESTION.test(above) || PUSH_QUESTION.test(foldLetters(above)) : asksPush(above);
  if (namesPush && (lead || YES_ARABIC.includes(plainReply(words)))) return { ok: false, why: `Sanad's message before the question speaks of a push, publish, merge, release, ship or deploy, so "${oneLine(words).slice(0, 80)}" is no plain yes to it: there only ${YES_ANSWERS.join(', ')} count` };
  const savedAt = Date.parse(String(asked.at || '')), { prevAt, at } = r.newest;
  // 2026-12-17 (Codex review PR 113, round 4, item 29): a newer save for the same action replaces the older one (verdict
  // --gate saves its push question, then the builder saves the one he asks in the owner's language); only a question saved
  // for another action since his message before is a conflict.
  if (!(prevAt < savedAt && savedAt < at) || all.some((a) => !(Date.parse(String(a.at || '')) <= prevAt) && String(a.for || '') !== savedFor)) return { ok: false, why: `the saved question "${asked.question}" is not the one question saved after his message before and strictly before his reply` };
  // 2026-12-20 (live try of 1.6.4): `o.saidAfter` (lines.mjs --go): Sanad's own progress line after the reply ("I start now")
  // takes nothing from it: it is still the owner's newest message, right after the saved question. A dialog after it does.
  // 2026-12-21 (owner, 1.6.5 item 7): "a dialog answered before the question was saved never blocks the tie." Only a dialog
  // opened and answered strictly before the save time is left aside; a dialog after the save, one with no answer in the log,
  // or one with no time still blocks, as before. Unchanged: his whole newest typed message, the saved question as the last
  // line before it, and the plain yes for a push, publish, merge, release or ship question (above).
  // 2026-12-21 (Codex review of 1.6.5, B18): a dialog he cancelled counted as answered, so the tie passed. Answered means a
  // successful answer of his (answeredIds: the scanner's own reading), which came at or after the opening and before the save.
  const before = (d) => Number.isFinite(d.opened) && Number.isFinite(d.answered) && d.opened <= d.answered && d.answered < savedAt;
  const early = (r.newest.dialogList || []).filter(before), answered = early.length ? r.answeredIds() : new Set();
  const blocking = Array.isArray(r.newest.dialogList) ? r.newest.dialogList.length - early.filter((d) => answered.has(d.id)).length : r.newest.dialogs;
  if (blocking || (o.saidAfter ? r.newest.dialogLater : r.newest.later) || r.newest.unreadable) return { ok: false, why: 'a question dialog came after Sanad saved his question and before his reply, or Sanad wrote after it, or a later log line cannot be read' };
  return { ok: true, question: asked.question, for: savedFor, answer, words: String(words).trim(), ...(lead ? { change: lead.change } : {}), log: r.file, codex: r.codex, askedAt: asked.at, repliedAt: at };
}
// 2026-12-16 (Codex review PR 113, family 28): a reply (under MIN_WORDS characters, or a yes/no list entry as "approved")
// is an approval only as his plain YES to Sanad's own saved question (yesNoAnswer); a "no" never is.
// 2026-12-22 (third read of 1.6.5): a list entry with any other mark round it or another spelling ("تمام ابدا؟", "approved?") is
// a reply too, and as it is no plain yes it approves nothing; it was long enough to pass as a sentence of his.
export const isReplyWords = (words) => oneLine(words || '').length < MIN_WORDS || yesNoOf(foldLetters(words).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')) !== '' || yesNoOf(words) !== '';
export function ownerApproval(words, o = {}, forWhat = '') {
  const yn = yesNoAnswer(words, o, forWhat);
  if (!yn.ok) return yn;
  if (yn.answer !== 'yes') return { ok: false, why: `"${yn.words}" is a no: a no is never an approval` };
  return yn;
}
// The owner's words for a note or a decision: a reply only as his plain yes to the saved question for this action
// (ownerApproval), then typed after the notes it answers (ownerTyped). Round 2: a reply in quotes ("approved") is a reply.
const unquoted = (words) => String(words || '').replace(/["“”]/g, '');
function ownerWords(words, o, after = [], forWhat = '') {
  if (isReplyWords(unquoted(words)) && !ownerApproval(words, o, forWhat).ok) return false;
  return ownerTyped(words, o, after);
}
/** Saves an accepted yes/no answer with its question: { question, answer, words, at }. Returns the file, '' when not saved. */
export function recordYesNo(o, yn) {
  const notesDir = yesNoFolder(o);
  if (!yn || !yn.ok || !notesDir) return '';
  try {
    const record = readYesNo(notesDir);
    record.answers.push({ question: yn.question, ...(yn.for ? { for: yn.for } : {}), answer: yn.answer, words: yn.words, ...(yn.change ? { change: yn.change } : {}), at: new Date().toISOString() });
    writeYesNo(notesDir, record);
    return path.join(notesDir, YES_NO_FILE);
  } catch { return ''; }
}

async function runDecide(o, out, err) {
  o.kind = KIND_ALIAS[o.kind] || o.kind;
  if (!KINDS.includes(o.kind)) throw usage('--kind is one of: ' + KINDS.join(', '));
  if (!o.notes) throw usage('decide needs --notes <dir>, the folder of decisions.json');
  const notesDir = path.resolve(o.notes);
  if (!isDir(notesDir)) throw usage('no such notes folder: ' + notesDir);
  const words = oneLine(o.words || '');
  if (o.kind === MINE) return decideMine(o, notesDir, words, out);
  if (o.why !== undefined) throw usage('--why is for --kind mine only');
  if (!words) throw usage('decide needs --words "<the owner\'s exact words>"');
  if (o.kind === 'note' && !o.for) throw usage('--kind note needs --for N<n>[,N<n>]: the notes the words answer');
  // 2026-12-20 (Codex attack on PR 118): "Yes, with one change." was saved as a push order, though yes-no refused it.
  if (o.kind === 'push-now' && yesNoOf(words) === '' && (opensWithYes(words) || TURNS_ANYWHERE.test(words.replace(/[‘’ʼ]/g, "'")))) {
    err(`REFUSED: "${words}" is a yes with more words: a push keeps the exact plain yes\nNOT SURE: ask the owner once more, with the question as the last line of your message (ask-yn --for "push-now" first)\nNOTES: no decision written\n`);
    return 1;
  }
  if (o.kind === 'push-now' && !isReplyWords(unquoted(words)) && !ordersPush(words)) {
    err(`REFUSED: "${words}" is no plain order to push: a push takes the exact plain yes, or a sentence of his that orders the push itself\nNOT SURE: ask the owner once more, with the question as the last line of your message (ask-yn --for "push-now" first)\nNOTES: no decision written\n`);
    return 1;
  }
  // 2026-12-20 (second read of PR 118): "Yes, do not start yet." was refused by yes-no and saved here as the design choice.
  // 2026-12-22 (second read of 1.6.5): "اوك غير اللون" is not sure for every kind but a note (the guards' own rule reads those).
  if ((['design', 'one-job'].includes(o.kind) ? opensWithYes(words) && !leadingYes(words) : o.kind !== 'note' && opensWithArabicYes(words)) && yesNoOf(words) === '') {
    err(`REFUSED: "${words}" opens with a yes and then turns or asks to wait: it decides nothing\nNOT SURE: ask the owner once more, with the question as the last line of your message (ask-yn --for "${o.kind}" first)\nNOTES: no decision written\n`);
    return 1;
  }
  let checked = false, endListOnly = false;
  const list = o.for ? readNotes(o) : null, targets = list ? resolveTargets(o.for, list) : [];
  // 2026-12-16 (Codex review PR 113, family 28): a reply is a decision only as the owner's exact plain YES to the question
  // saved for it (ask-yn --for "<kind>[ N1,N2]"), quoted or not; longer words keep each kind's own check below.
  const forWhat = `${o.kind}${targets.length ? ' ' + targets.map((n) => 'N' + n).join(',') : ''}`;
  // Third read of PR 118: a bare "Yes to all" answers a question, so it counts only for the one saved for this kind; it was
  // saved for keeping one job though the question was the plan's. A yes with words of its own ("Yes, include it") keeps the
  // typed-words check below, as before.
  const reply = isReplyWords(unquoted(words)) || (leadingYes(words) || {}).change === '';
  // 2026-12-16 (owner, 1.5.0 item 29): the design choice is asked inside the plan (one stop), so his short yes to the plan's
  // question (plan-stop.mjs saves it for the plan) also picks the design the plan recommends.
  const approve = (w) => ownerApproval(String(o.words), { ...o, notes: notesDir }, w);
  const yn = !reply ? { ok: false } : forWhat === 'design' ? [approve('design'), approve('plan')].find((x) => x.ok) || approve('design') : approve(forWhat);
  if (reply && !yn.ok) {
    err(`REFUSED: these words are not in any message the owner typed in this session as his plain yes to Sanad's own saved yes/no question (${yn.why}): ${words}\nNOT SURE: ask the owner once more, with the question as the last line of your message (ask-yn --for "${forWhat}" first)\nNOTES: no decision written\n`);
    return 1;
  }
  if (o.for) {
    // A note set aside for the end list (2026-11-30, task 2) is closed already for the guards: the owner's answer to it is
    // a record only, and its words must still be in a message the owner typed.
    endListOnly = o.kind === 'note' && targets.length > 0 && targets.every((n) => (list.find((x) => x.n === n) || {}).state === 'end-list');
    if (endListOnly && ownerWords(words, { ...o, notes: notesDir }, targets.map((n) => (list.find((x) => x.n === n) || {}).text || ''), forWhat) !== true) {
      err(`REFUSED: these words are not in any message the owner typed in this session (or the session log cannot be read): ${words}\nNOTES: no decision written\n`);
      return 1;
    }
    if (endListOnly) checked = list.checked;
    if (o.kind === 'note' && !endListOnly) {
      // The guards' own rule for a user line, asked of the scanner: the words must be in a message the owner typed after the report.
      // Review round 1: a past-five note among the targets is judged with the owner's words, as answer --user does.
      const { refused } = judgeAnswers(list, { user: targets, words, ownerSaid: (said, text) => ownerWords(said, { ...o, notes: notesDir }, text ? [text] : [], forWhat) });
      if (refused.length) {
        err(refused.map((r) => `REFUSED: NOTE ${r.n} — ${r.reason}`).join('\n') + '\nNOTES: no decision written\n');
        return 1;
      }
      checked = list.checked;
    }
  }
  // 2026-12-09 (owner, sanad-last-4 item 7; test 12 problem 6): the plan stop asks for one word ("go"), and the printed
  // design step saves it, yet words under 8 characters were a usage error twice. Short words count now only as one whole
  // owner message (WHOLE_MESSAGE: "go", "go." or "Go!" alone, never "go" inside "do not go"); 8 characters or more are
  // whole sentences of one owner message, as before. 2026-12-12 (item 5): every kind takes a short reply now; the old
  // 8-character usage error of --kind one-job is gone. 2026-12-16 (family 28): a short reply counts only by ownerApproval.
  // 2026-12-15 (owner, 1.5.0 item 29): a decision that is the owner's plain yes to Sanad's own saved yes/no question is a full
  // answer, and the question is saved with it (in the decision and in yes-no.json). A note keeps the guards' own rule
  // (judgeAnswers above): the push guard reads a user line only with 8 characters of his words, and it does not change.
  // 2026-12-16 (Codex review PR 113, family 28, G10): the decision keeps the saved question, never --question.
  if (yn.ok) {
    recordYesNo({ ...o, notes: notesDir }, yn);
    if (oneLine(o.question || '') && oneLine(o.question) !== yn.question) err(`QUESTION: the saved yes/no question is kept with the decision, not --question: "${yn.question}"\n`);
    o.question = yn.question;
  }
  // A design choice needs proof: no readable session log, or no owner words in it, is a refusal. Never an author-entered choice.
  // A reply was checked above (ownerApproval); longer words are whole sentences of one owner message, as before.
  if (o.kind === 'design' && !yn.ok && ownerSaid(words, o, true) !== true) {
    err(`REFUSED: these words are not in any message the owner typed in this session (or the session log cannot be read): ${words}
NOTES: no decision written
`);
    return 1;
  }
  // A design choice was already checked above, with the exact rule: its words are validated once.
  // 2026-12-12 (Codex review PR 110 F8): an unreadable session log gave null (not checked) and the decision was saved (and
  // an outside decision wrote the backlog). Only words found in an owner message count, as for a design choice.
  // 2026-12-23 (last read of 1.6.5): a push order is a whole sentence of his, never a part of one (orderTyped).
  if (o.kind !== 'note' && o.kind !== 'design' && !yn.ok && (o.kind === 'push-now' ? orderTyped(words, o) : ownerTyped(words, o)) !== true) {
    err(`REFUSED: these words are not in any message the owner typed in this session (or the session log cannot be read): ${words}
NOTES: no decision written
`);
    return 1;
  }
  const store = await decisionStore();
  // Review by Codex (2026-12-08): the same words for two questions ("Yes, include it" for P3, then for P4) are two
  // decisions; only the same kind, words, notes and question is the same one.
  const asked = oneLine(o.question || '');
  // Family 29 (2026-12-16, G2): each note's identity is saved beside its number (keys), and compared for the same decision.
  const keys = targets.map((n) => noteKey((list || []).find((x) => x.n === n)));
  const same = (await readDecisionList(notesDir)).find((d) => d.kind === o.kind && d.words === words && d.notes.join(',') === targets.join(',') && d.noteKeys.map((p) => p.key).join(',') === keys.join(',') && oneLine(String((d.raw && d.raw.question) || '')) === asked);
  let id = same && same.id;
  if (same) out(`ALREADY DECIDED: ${id} (the same kind, words, notes and question): no second record\n`);
  else {
    const made = store.addDecision(notesDir, { kind: o.kind, question: oneLine(o.question || ''), words, source: o.kind === 'note' ? (checked ? 'session' : NOT_CHECKED) : 'typed by the author', notes: targets.map((n) => 'N' + n), ...(targets.length ? { keys } : {}) });
    id = String((made && made.id) || (typeof made === 'string' ? made : '') || ((await readDecisionList(notesDir)).pop() || {}).id || '');
    out(`DECIDED: ${id} · ${o.kind} · "${words}"${targets.length ? ' · for ' + targets.map((n) => 'N' + n).join(', ') : ''}${o.kind === 'note' && !checked ? ' · ' + NOT_CHECKED : ''}\n`);
  }
  // 2026-12-15 (owner, 1.5.0 item 22): the owner's words inside double quotes in the form of bash (dq): a $, a backtick or a
  // backslash in them is escaped, so bash runs the words as he typed them.
  const shell = dq(words);
  const script = (name) => quote(slash(path.join(here, name)));
  if (o.kind === 'note' && endListOnly) out('END LIST: the owner\'s answer is saved; these notes hold no stop and no push, so no NOTE line is sent for them\n');
  if (o.kind === 'note' && !endListOnly) out(`NEXT: node ${script('notes.mjs')} answer --user ${targets.map((n) => 'N' + n).join(',')} --decision ${id} --notes ${quote(slash(notesDir))} ${sourceArgs(o)}\n`);
  if (o.kind === 'one-job') out(`NEXT: node ${script('one-job.mjs')}${o.repo ? ' --repo ' + quote(slash(path.resolve(o.repo))) : ''} --keep ${shell}\n`);
  if (o.kind === 'drop-line') out(`NEXT: node ${script('lines.mjs')} --drop <T number> --words ${shell}\n`);
  if (o.kind !== 'note') out(`PR TEXT: Decided by the owner (${id}, ${o.kind}): "${words}"\n`);
  // Review F14: the owner's end-list answer on the outside list is the one step that adds its items to the backlog.
  if (o.kind === 'outside') {
    let repo = o.repo ? path.resolve(o.repo) : '';
    if (!repo) { try { repo = (await import('./sanad-timer.mjs')).taskRepo(notesDir); } catch { repo = ''; } }
    for (const l of await outsideToBacklog(repo, notesDir)) out(l + '\n');
  }
  return 0;
}

// The builder's own choice (kind mine): the choice and its reason; no owner words, no note numbers.
// 2026-12-07 (owner, speed part 2 task 4; test 9 problem 10): the first refusal names every problem of the call and the
// one right shape; test 9 needed two failed calls (no --why, then --for).
export const MINE_SHAPE = 'node notes.mjs decide --kind mine --words "<the choice>" --why "<the reason>" --notes <dir>';
// Why a text of the builder's own is the owner's to decide ('' when it is not): it calls something a known limit, or it
// names a promise the last promise check broke ("P2", "promise 2"). The record closes no point either way.
async function ownersLimit(notesDir, text) {
  if (/known[\s_-]*limit|(?:قيد|قيود|حد|حدود)\s+معروف/i.test(text)) return 'a known limit is the owner\'s to accept, not the builder\'s choice';
  let breaks = [];
  try {
    const { openBreaks, RECEIPT_FILE } = await import('./promises.mjs');
    breaks = openBreaks(notesDir, JSON.parse(fs.readFileSync(path.join(notesDir, RECEIPT_FILE), 'utf8')).tree);
  } catch { breaks = []; }
  const broken = new Set(breaks.map((b) => (/^PROMISE BROKEN: P(\d+)/.exec(b) || [])[1]).filter(Boolean));
  const named = [...text.matchAll(/\b(?:P|promise\s+)(\d+)\b/gi)].map((m) => m[1]).find((n) => broken.has(n));
  return named ? `promise ${named} is broken in the last promise check` : '';
}
async function decideMine(o, notesDir, words, out) {
  const why = oneLine(o.why || '');
  const problems = [];
  if (!words) problems.push('--kind mine needs --words "<the choice>"');
  if (!why) problems.push('--kind mine needs --why "<the reason>": the owner reads it to judge the choice');
  if (o.for) problems.push("--kind mine closes no note: drop --for (a note is closed by a fix, the note check or the owner's words)");
  if (problems.length) throw usage(problems.join('; ') + '. The one shape: ' + MINE_SHAPE);
  // 2026-12-19 (owner, 1.6.3 item 1): "Moving a failing point to 'known limits' needs my yes." Which rule wins: this one over
  // "take the safe default and record it", for a failing point only. Every other choice is saved as before.
  const limit = await ownersLimit(notesDir, `${words} ${why}`);
  if (limit) {
    out(`REFUSED: ${limit}. A failing point is fixed, or the owner accepts it in his own words: node ${quote(slash(path.join(here, 'open-points.mjs')))} show --repo <repo> --notes ${quote(slash(notesDir))}\nNOTES: no decision written\n`);
    return 1;
  }
  const store = await decisionStore();
  const same = (await readDecisionList(notesDir)).find((d) => d.kind === MINE && d.words === words);
  if (same) { out(`ALREADY DECIDED: ${same.id} (the same choice): no second record\n`); return 0; }
  const made = store.addDecision(notesDir, { kind: MINE, question: why, why, words, source: MINE_SOURCE, notes: [] });
  const id = String((made && made.id) || ((await readDecisionList(notesDir)).pop() || {}).id || '');
  out(`DECIDED: ${words} — ${why}\n`);
  out(`SAVED: ${id} · the builder's choice; the PR text and the final report list it, so the owner can overturn it\n`);
  return 0;
}

// The TASK REPORT lines of the task (sanad-timer.mjs taskReport): its timer through the notes folder, its tokens from the
// session log the notes were read from. A timer tool that cannot be loaded gives one line that says so, never a stop.
// Review F10 (2026-12-12): every session log of the task's repository with a reply inside the task's time is summed (a
// task that spans a resume is no longer counted from one log); with no repository known, the one log the notes came from.
// 2026-12-16 (Codex re-check PR 113, family 15): a log found by the notes search, not named, is no certain own log for
// the context line (`named`: --transcript was given).
async function taskReportLines(notesDir, transcript, repo = '', named = true) {
  try {
    const timer = await import('./sanad-timer.mjs');
    const top = repo || (notesDir && typeof timer.taskRepo === 'function' ? timer.taskRepo(notesDir) : '');
    const ownLog = named ? transcript : '';
    if (top && typeof timer.projectLogs === 'function') return timer.taskReport(notesDir, { transcript, ownLog, transcripts: await timer.projectLogs(top) });
    return timer.taskReport(notesDir, { transcript, ownLog });
  } catch (error) { return `TASK REPORT: not made (${String(error && error.message || error).split(/\r?\n/)[0]})`; }
}
// 2026-12-12 (Codex review PR 110 F24): the report was printed by every gate run, a failed one too, so `sanad.mjs end` run
// again after a fix printed it twice. It is printed once per task, after a gate that passed with READY: yes; the notes
// folder keeps the record (claimed with 'wx', so two runs at once print it once). A later passing run prints one line
// that starts with "TASK REPORT:" (end reads that line and prints no report of its own). A report that could not be
// made is printed and not recorded, so the next passing run tries again.
export const TASK_REPORT_RECORD = 'task-report.json';
// 2026-12-12 (Codex re-check, PR 110 N18): a run stopped after 'wx' made the record and before it wrote it left an empty
// file, and every later run said the report was printed. Only a saved record (JSON with a valid printedAt) suppresses the
// report now; an empty or broken one is removed and claimed again. The record is claimed whole: written to a temp file
// first, then linked to its name (a link fails when the name exists), so a run at the same time never reads it half
// written. Where a link cannot be made, the 'wx' write as before.
const savedAt = (file) => {
  try { const at = JSON.parse(fs.readFileSync(file, 'utf8')).printedAt; return typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : ''; } catch { return ''; }
};
function claimRecord(file, record) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, record);
    try { fs.linkSync(temp, file); return true; }
    catch (error) { if (error && error.code === 'EEXIST') return false; }
    try { fs.writeFileSync(file, record, { flag: 'wx' }); return true; }
    catch (error) { if (error && error.code === 'EEXIST') return false; throw error; }
  } finally { try { fs.rmSync(temp, { force: true }); } catch { /* gone */ } }
}
function reportOnce(notesDir, report) {
  if (!report || !notesDir || /^TASK REPORT: not made\b/.test(report)) return report;
  const file = path.join(notesDir, TASK_REPORT_RECORD);
  try {
    for (let tries = 0; tries < 2; tries++) {
      if (claimRecord(file, JSON.stringify({ printedAt: new Date().toISOString() }, null, 2) + '\n')) return report;
      const at = savedAt(file);
      if (at) return `TASK REPORT: printed once already for this task (${at}): not printed again`;
      fs.rmSync(file, { force: true });   // empty or broken: no report was saved as printed
    }
    return report;
  } catch { return report; }
}
// The outside-the-ticket items of the notes folder (siblings.md OUTSIDE PR lines). Review F14 (2026-12-12): the gate
// wrote them into the repository's backlog with no owner step, and the next brief read them as known. The gate now only
// prints them and the command that adds them; they are added when the owner's end-list answer keeps them out of this PR
// (decide --kind outside, outsideToBacklog). Returns the lines to print: none when there is no such item.
async function outsideOf(notesDir) {
  const { parseOutside, LIST } = await import('./siblings.mjs');
  let text = '';
  try { text = fs.readFileSync(path.join(notesDir, LIST), 'utf8'); } catch { return []; }
  return parseOutside(text);
}
async function backlogLines(repo, notesDir) {
  try {
    const items = await outsideOf(notesDir);
    if (!items.length) return [];
    // 2026-12-12 (Codex re-check, PR 110 N17): an item's own words, as backlog.mjs adds them (describe keeps a last
    // " · status: closed" of the item's text; itemText reads a stored line).
    const { describe } = await import('./backlog.mjs');
    return [`BACKLOG: ${items.length} outside-the-ticket item(s) on the end list, not written: the owner's end-list answer decides. When he keeps them out of this PR, save his words; that adds them to the repository backlog:`,
      `NEXT: node ${quote(slash(path.join(here, 'notes.mjs')))} decide --kind outside --words "<his words>" --repo ${quote(slash(repo))} --notes ${quote(slash(notesDir))}`,
      ...items.map((it) => `BACKLOG ITEM: ${describe(it)}`)];
  } catch (error) { return [`BACKLOG: not read (${String(error && error.message || error).split(/\r?\n/)[0]})`]; }
}
// decide --kind outside: the owner's end-list answer keeps the outside-the-ticket items out of this PR; they go to the
// repository's one backlog file (backlog.mjs), once each.
async function outsideToBacklog(repo, notesDir) {
  try {
    const items = await outsideOf(notesDir);
    if (!items.length) return ['BACKLOG: no outside-the-ticket item on the end list: nothing added'];
    if (!repo) return ['BACKLOG: not written — the repository is not known: give --repo <repo>'];
    const r = (await import('./backlog.mjs')).addToBacklog(repo, items);
    return [`BACKLOG: ${slash(r.file)} · ${r.added.length} outside-the-ticket item(s) added, ${r.skipped.length} already there`];
  } catch (error) { return [`BACKLOG: not written (${String(error && error.message || error).split(/\r?\n/)[0]})`]; }
}

export async function runVerdict(o, out) {
  if (o.review && o.gate) throw usage('verdict takes one of --review or --gate');
  if (!o.gate) o.review = true;   // the review line is the default: the printed steps call `verdict --notes <dir>`
  const list = readNotes(o);
  const count = (v, name) => { if (!/^\d{1,5}$/.test(String(v))) throw usage(`${name} is a whole number`); return Number(v); };
  const fromFile = goalCount(o.notes ? path.resolve(o.notes) : '');
  const goals = o.goals !== undefined ? count(o.goals, '--goals') : fromFile;
  if (goals === null) throw usage('the goals cannot be counted: give --notes <dir> with its lines.md, or --goals <k>');
  const untested = o.untested === undefined ? 0 : count(o.untested, '--untested');
  if (untested > goals) throw usage('--untested is larger than the number of goals');
  // 2026-12-07 (owner, speed part 3 task 1): the gate reads every result from the records; the builder types none.
  const typed = GATE_TYPED.filter((k) => o[k] !== undefined);
  if (typed.length) throw usage(`verdict takes no typed result (${typed.map((k) => '--' + k).join(', ')}): the gate reads the test receipt, the whole pre-review run, the proof and the review record itself. Run: node ${quote(slash(path.join(here, 'notes.mjs')))} verdict --gate --notes <dir>`);
  // A finished reviewer run on record, read as sanad.mjs reads it (reviewsOf). No scan, or no run: not reviewed.
  // Review (2026-11-29, Codex note 1): a list of some reports' notes only (`partial`) would hide the notes of the other
  // reports, so it never counts as reviewed: the verdict stays INCOMPLETE, as a list from report files always was.
  const runs = list.scan && !list.partial && Array.isArray(list.scan.reviews) ? list.scan.reviews.filter((r) => r && r.launchAt && r.doneAt) : [];
  const trusted = o.gate ? await (o.gateRecords || gateRecords)(o, list) : {};
  // Review of light path A (2026-12-01, hole 3): a "go quick" task has no reviewer run by the owner's words; its gate goes on.
  const reviewed = runs.length > 0 || Boolean(o.gate && trusted && trusted.review && trusted.review.quick);
  let v = o.review ? reviewLine(list, { goals, untested, reviewed }) : gateLine(list, { goals, untested, reviewed, trusted });
  // 2026-12-07 (speed part 3, Codex review): with --notes the gate and ready are one verdict: the ready list is read
  // first, and a GATE: PASS is never printed above a READY: no.
  const both = Boolean(o.gate && o.notes);
  const repo = both ? (trusted && trusted.top) || (o.repo ? path.resolve(o.repo) : '') : '';
  const readyLines = [];
  const readyCode = !both ? 0 : repo ? await (o.ready || readyList)({ repo, notes: path.resolve(o.notes) }, (l) => readyLines.push(l)) : 3;
  if (both && !repo) readyLines.push('READY: no — the repository cannot be read: give --repo <repo>');
  if (both && v.pass && readyCode !== 0) v = { pass: false, open: v.open, line: 'GATE: INCOMPLETE — the records passed, but the ready list says no: the READY lines below name what is missing' };
  // 2026-12-07 (bench 10, owner stop 3): a note past the five found after the end list was asked, that no owner words of
  // its own number answer: printed by the verdict (review or gate), so the ship brief names it and the owner sees it at
  // the push question. A note of this review not yet on the record is written there first (endListAdded).
  const endListRows = o.notes ? await endListAdded(path.resolve(o.notes), list) : [];
  out(v.line + '\n' + v.open.map((n) => `OPEN: NOTE ${n.n} (${n.kind}): ${n.text.slice(0, 140)}`).join('\n') + (v.open.length ? '\n' : '') + (list.checked ? '' : `NOT CHECKED: ${NOT_CHECKED}\n`));
  if (!both) { if (endListRows.length) out(endListRows.map((l) => l + '\n').join('')); return v.pass ? 0 : 1; }
  // 2026-12-07 (owner, speed part 3 tasks 1 and 3): the gate and "ready" are one command, and it prints the last two
  // steps itself, so a task loads neither the gate nor the ship skill file. The ready list is sanad.mjs ready's own.
  out(readyLines.map((l) => l + '\n').join(''));
  for (const l of endListRows) out(l + '\n');
  // 2026-12-12 (owner, PR 2 FAST PATH item 14: "One backlog file"): the end list's outside-the-ticket items (the second
  // look's OUTSIDE PR lines) go to the repository's one backlog file, once each — review F14: only on the owner's
  // end-list answer (decide --kind outside); the gate prints them and that command, and writes nothing.
  if (repo) for (const l of await backlogLines(repo, path.resolve(o.notes))) out(l + '\n');
  const ready = readyCode === 0;
  // 2026-12-12 (owner, PR 2 FAST PATH item 13): the gate prints the task's one report of time and account usage — Codex
  // review PR 110 F24: once per task, and only after the gate passed with READY: yes (reportOnce).
  if (v.pass && ready) {
    const report = reportOnce(path.resolve(o.notes), await taskReportLines(path.resolve(o.notes), list.transcript || '', repo, Boolean(o.transcript)));
    if (report) out(report + '\n');
  }
  out('OPEN (yours): the browser check — only the owner can say it; the ship brief names it as not done until the owner gives the result\n');
  if (!v.pass || !ready) {
    out(`NEXT: fix what the GATE and READY lines above name, then run this command again: node ${quote(slash(path.join(here, 'notes.mjs')))} verdict --gate --notes ${quote(slash(path.resolve(o.notes)))}\n`);
    return 1;
  }
  const steps = shipSteps({ repo, base: trusted.base, notes: path.resolve(o.notes) });
  for (const l of steps) out(l + '\n');
  // 2026-12-16 (Codex review PR 113, family 28, item 29): the push question it printed is saved here, Sanad's receipt of
  // asking it (as ask-yn --for push-now), so his short whole reply to it answers it.
  if (steps.question) { const r = readYesNo(path.resolve(o.notes)); r.asked.push({ question: steps.question, for: 'push-now', at: new Date().toISOString() }); writeYesNo(path.resolve(o.notes), r); }
  return 0;
}

// sanad.mjs ready, through its own main: the same list, the same records.
async function readyList({ repo, notes }, print) {
  // 2026-12-07 (speed part 1): this file's own functions go in, so sanad.mjs never imports this entry module again (it
  // waited for itself: exit 13 on every real run).
  const notesTools = { notes: { sessionNotes, unreadReports }, noteCheck: { transcriptCandidates, loadScan } };
  try { return await (await import('./sanad.mjs')).main(['ready', '--repo', repo, '--notes', notes], print, { notesTools }); }
  catch (error) { print(`READY: no — the ready list could not be read (${String(error && error.message || error).split(/\r?\n/)[0]})`); return 3; }
}

// The last two steps (loop.md Steps 4 and 5), printed so the builder reads no skill file for them. The rules behind them
// stay in ship/SKILL.md, read only for the rare cases these lines name.
export function shipSteps({ repo, base, notes }) {
  const git = (args) => { try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  const branch = git(['branch', '--show-current']);
  const into = String(base || 'origin/staging').replace(/^origin\//, '');
  const subject = git(['log', '-1', '--format=%s']) || '<the commit subject>';
  // 2026-12-16 (Codex review PR 113, family 21, E7): the handed push pushes the commit the gate passed, pinned by its id
  // (HEAD read once here, as a commit id), never whatever the branch points at when the owner runs it. HEAD that cannot
  // be read as a commit id, or no branch checked out: no push command is printed, and the line says why.
  const head = git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  const id = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) ? head : '';
  // The push names the repository's top folder (git -C), so it works from any folder. The remote is the branch's own
  // (branch.<name>.remote), else origin. 2026-12-17 (Codex review PR 113, round 4, item 28): the owner's block is the push
  // and the PR only; push-check sets the upstream the PR check reads when it hands its push over (sanad.mjs
  // upstreamAtHandover).
  const top = git(['rev-parse', '--show-toplevel']);
  const remote = (branch && git(['config', '--get', `branch.${branch}.remote`])) || 'origin';
  const why = !id ? 'HEAD cannot be read as a commit id' : !branch ? 'no branch is checked out' : !top ? 'the top folder of the repository cannot be read' : '';
  const push = why ? [`     (no push command: ${why} in ${slash(repo || '?')}; run the gate again on the branch to push)`]
    : [`     git -C ${quote(slash(top))} push ${quote(remote)} ${id}:refs/heads/${quote(branch)}`];
  return Object.assign([
    'NEXT — the last steps (no gate or ship skill file to read):',
    '  1. One plain sentence, then the GATE line above, alone, in a message with no tool call.',
    `  2. Before the brief: git fetch origin. If this branch's PR is merged, or \`git merge-tree --write-tree origin/${into} HEAD\` exits 1 (a conflict), read ${slash(path.resolve(here, '..', '..', 'ship', 'SKILL.md'))} "Pre-flight" and follow it.`,
    '  3. Read your own diff once as a hostile reviewer (debug left, secrets, scope creep, dead code, the missing test).',
    // 2026-12-12 (owner, PR 3 item 5, D7): the brief opens with the three EXPLAIN THE TASK lines `end` printed.
    `  4. The ship brief, under 14 lines, plain words, in the developer's language. First the three EXPLAIN THE TASK lines: what was asked or wrong · what changed and why · how it was checked (the GATE and READY lines). Then one line each: Risk · Not done (the browser check is yours; every DECIDED line of the PR text; every END LIST ADDED line above, with its recommended answer) · Where it goes: Pushing ${branch || '<branch>'} → PR base ${into}. Approve?`,
    '  5. Wait for the explicit yes; a yes to the task is not a yes to the push. Then give the owner these commands, in one block:',
    // 2026-12-15 (owner, 1.5.0 item 22): every word in the form of the bash shell the commands run in: the branch and the base
    // as one shell word each (quote), the title in bash double quotes (dq: a $ or a backtick in a subject no longer runs),
    // the PR text file with forward slashes. JSON.stringify wrote JSON, not bash.
    ...push,
    // 2026-12-09 (speed part 3 owner list, item 6): a notes folder with a space broke the printed --body-file path.
    `     gh pr create --draft --base ${quote(into)} --title ${dq(subject)} --body-file ${quote(slash(path.join(notes, 'pr-body.md')))}`,
    // 2026-12-15 (owner, 1.5.0 item 49): a split task saves the address of each PR it opens; when an earlier PR of the
    // series is open, series.mjs prints the one command that updates the block in its text, for the owner.
    ...(splitCurrent(notes)
      ? [`  6. Split task: once the PR is open, save its address (the line gh printed): node ${quote(slash(path.join(here, 'series.mjs')))} opened --notes ${quote(slash(notes))} --pr ${splitCurrent(notes)} --url <the PR's address>. When it prints a post command, give it to the owner.`]
      : []),
  ], { question: branch ? `Pushing ${branch} → PR base ${into}. Approve?` : '' });
}

// The current PR of a split task, or 0 when the task is not split.
// 2026-12-16 (Codex review PR 113, family 23, G14): read only through split.mjs readSplit, the one reader: null when there
// is no split or it was restored (no split for every reader); a split.json that is there but bad throws, and the throw is
// never swallowed (a broken split is no "not split").
function splitCurrent(notes) {
  if (!splitTool || typeof splitTool.readSplit !== 'function') throw usage(`the split of ${slash(notes)} cannot be read (split.mjs: ${splitError || 'no readSplit'}): install the gate scripts of the same release`);
  const split = splitTool.readSplit(notes);
  return split && Number.isInteger(split.current) ? split.current : 0;
}

export async function main(argv = process.argv.slice(2), out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(s)) {
  try {
    const o = parse(argv);
    warn = err;
    if (o.command === 'list') return runList(o, out);
    if (o.command === 'answer') return await runAnswer(o, out, err);
    if (o.command === 'ask') return await runAsk(o, out, err);
    if (o.command === 'decide') return await runDecide(o, out, err);
    if (o.command === 'scope') return await runScope(o, out, err);
    if (o.command === 'summary') return runSummary(o, out);
    if (o.command === 'ask-yn') return runAskYn(o, out);
    if (o.command === 'yes-no') return runYesNo(o, out, err);
    return await runVerdict(o, out);
  } catch (error) {
    // A refusal of this tool, of note-check.mjs or of the notes folder store is a usage error; anything else is a crash, with its stack.
    const named = error instanceof UsageError || /^(?:UsageError|NotesError)$/.test((error && error.constructor && error.constructor.name) || '');
    err('NOTES: ' + error.message + '\n' + (named ? USAGE : String(error.stack || '') + '\n'));
    return 2;
  }
}

if (isMain(import.meta.url)) runMain(main);
