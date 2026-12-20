// trusted.mjs — the records "ready" (sanad.mjs) and the gate's verdict (notes.mjs) may say yes on.
//
// 2026-11-28 (owner, batch b task 1): "ready" and the gate's verdict say yes only on records the guards already trust:
// the evidence.mjs receipt of the exact tree, the proof record, the review record and the scanner's reading. Never on a
// file in the notes folder, and never on the builder's words. A notes-folder value may still make an answer stricter
// (a larger size, one more side), never looser.
//
// What each reader here trusts:
// - sessionRuns: the shell calls of the session log and their output, read with the scanner's own reader (resultText).
// - seenReceipts: the CHECK_COMPLETED lines evidence.mjs printed in those calls; a passing one counts only when the
//   scanner's own reading (scan.passingReceipts) holds a passing receipt of the same tree and folder.
// - seenRecord: a record a tool keeps in the state folder counts only when the session shows the run that wrote it, on
//   this exact tree: a call that ran the tool and printed `SANAD-RECORD <kind> tree=<tree>`. A call whose command text
//   holds the words SANAD-RECORD (an echo) is no such run.
//   2026-12-12 (owner, PR 3 item 7, R3): the line's id (the record's own hash) only stood against a forged line, and no
//   guard reads it; it is gone. A record of this tree still counts only for this tree. An older line that still carries
//   an id is read the same way, its id ignored.
//   2026-12-12 (Codex re-check of PR 111, F21; decided without the owner, who asked for the open item to be fixed): with
//   the id gone, a line printed by a run on the same tree with other list files (another session, or an older run of
//   this one) counted for the record saved now. The id is back, and it is compared again: it is the hash of the saved
//   record's own fields (kind, tree, HEAD, base, list files, result, build setting), so a line counts only for the record
//   whose checked inputs it names. A line with no id, or with another id, counts for nothing: that run is run again.
// - reviewRecord: the hooks' review record (hooks/lib/review-store.cjs), written when an accepted REVIEW: PASS ended a
//   turn: a record of this repository whose HEAD and tree are HEAD's.
// - firstRound: for each seat of the size, a finished run of that seat in the scanner's runs. A re-check has the seat
//   're-check' and never fills a first-round seat. The other engine's seat has no run the scanner can see (owner,
//   2026-11-28: "Claude seats only"): it keeps today's rule, a report file of the other engine, newer than the first
//   first-round run of this task. 2026-12-12 (owner, PR 3 item 1, D2): on a Claude task with no Codex on the machine
//   that file is the second reviewer's (second-review.md); sanad.mjs otherReports hands in its time.
//
// Every reader fails closed: a missing or unreadable record is "not seen", with the reason.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const SCANNER = '../../../hooks/lib/transcript-scan.js';
const REVIEW_STORE = '../../../hooks/lib/review-store.cjs';

export const RECORD_WORD = 'SANAD-RECORD';
// F21 (2026-12-12): the id is required again; a line without one matches nothing.
const RECORD_LINE = /^SANAD-RECORD ([a-z][a-z-]*) tree=([0-9a-f]{40,64}) id=([0-9a-f]{64})\s*$/gm;
/** The saved record's own hash: its fields in a fixed order, so the writer's object and the reader's give the same id. */
export function recordId(record) {
  const r = record && typeof record === 'object' ? record : {};
  // 2026-12-13 (Codex re-check r2, PR 111 F1): the notes folder the run was given (pre-review-cache.mjs rememberFullRun), so a
  // record line names that folder: the line of a run for another folder never counts for this one.
  const fields = [r.kind, r.tree, r.head, r.base, r.inputs, r.ok, r.builds, r.notes].map((v) => (v === undefined ? null : v));
  return crypto.createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}
/** The record line a tool prints for its record `record` of `tree`. */
export const recordLine = (kind, tree, record) => `${RECORD_WORD} ${kind} tree=${tree} id=${recordId(record)}`;
/** Whether one line is the record line of `kind` on `tree` for the saved record `record` (its id compared). */
export function isRecordLine(line, kind, tree, record) {
  if (!tree || !record) return false;
  const id = recordId(record);
  return [...String(line || '').trim().matchAll(RECORD_LINE)].some((m) => m[1] === kind && m[2] === tree && m[3] === id);
}
/** The distinct record lines of `kind` on `tree` for the saved record `record` that the given lines hold, trimmed: [line]. */
export function recordLinesOf(lines, kind, tree, record) {
  return [...new Set((Array.isArray(lines) ? lines : []).map((l) => String(l || '').trim()).filter((l) => isRecordLine(l, kind, tree, record)))];
}

function loadScanner() {
  try { const s = require(path.resolve(here, SCANNER)); return s && typeof s.resultText === 'function' ? s : null; } catch { return null; }
}
const SHELL = new Set(['Bash', 'PowerShell', 'shell', 'exec_command']);

/** The shell calls of one session log with their output: [{ id, command, output, at }]. An unreadable log gives []. */
// 2026-11-30 (owner, part D task 1): the task's worker runs the routine checks; its own runs count as the session's, read
// from its log beside the session's (the scanner's workerHelperFiles: only a sonnet-worker, never a reviewer). All runs
// are kept in time order, so a later failure of the same check still outranks an earlier pass.
export function sessionRuns(file, scan = loadScanner()) {
  if (!file || !scan) return [];
  const workers = typeof scan.workerHelperFiles === 'function' ? scan.workerHelperFiles(file) : [];
  const all = [file, ...workers].flatMap((f, i) => logRuns(f, scan).map((r, k) => ({ ...r, key: [i ? 1 : 0, Date.parse(r.at) || 0, i, k] })));
  all.sort((a, b) => a.key[1] - b.key[1] || a.key[0] - b.key[0] || a.key[2] - b.key[2] || a.key[3] - b.key[3]);
  return all.map(({ key, ...r }) => r);
}
// 2026-12-07 (owner, speed part 1, task 2): a shell call run in the background ends in its finish notice; its output is the
// notice's output file, read as the scanner reads it (transcript-scan.js taskNotifications), and the run counts at the
// notice's time. A notice with no exit code, or for a call this log did not start, adds nothing.
// Review (2026-12-07, Codex notes 3 and 7): a notice counts only for the output file its launch named (when the launch
// named one), and a background run collected through TaskOutput counts as the scanner counts it: a completed task.
const BACKGROUND_ID = /running in (?:the )?background with ID:\s*([A-Za-z0-9_-]+)/i;
// The host's sentence goes on after the path ("….output. You will be notified …"), and the path may hold a space.
const OUTPUT_FILE = /Output is being written to:\s*(.+?\.output\b|\S+)/;
const samePath = (a, b) => path.resolve(String(a || '')).replace(/\\/g, '/').toLowerCase() === path.resolve(String(b || '')).replace(/\\/g, '/').toLowerCase();
function logRuns(file, scan) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const calls = new Map();
  const background = new Map();
  const collects = new Map();
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    let notes = [];
    try { notes = typeof scan.taskNotifications === 'function' ? scan.taskNotifications(entry) : []; } catch { notes = []; }
    for (const note of notes) {
      const call = background.get(note.id);
      if (!call || !note.file || (note.status === 'completed' && note.exitCode === undefined)) continue;
      if (call.file && !samePath(call.file, note.file)) continue;
      background.delete(note.id);
      // 2026-12-09 (owner, sanad-last-4 item 1; test 12 problem 5): the output files of test 12's background rounds are gone
      // (removed by the host), and a call whose file could not be read was dropped, so its own round record (run-record.mjs)
      // could never count. A notice whose file is gone is kept as a run with no output: it shows only that the call ran and
      // when it ended, and no receipt or record line can come from it.
      let output = '';
      try { output = fs.readFileSync(note.file, 'utf8'); } catch { output = ''; }
      out.push({ id: call.id, command: call.command, tool: call.tool, output, at: String(entry.timestamp || call.at) });
    }
    const content = entry && entry.message && Array.isArray(entry.message.content) ? entry.message.content : [];
    for (const blk of content) {
      if (!blk || typeof blk !== 'object') continue;
      if (blk.type === 'tool_use' && SHELL.has(blk.name) && blk.input && typeof blk.input.command === 'string') calls.set(blk.id, { command: blk.input.command, tool: blk.name, at: String(entry.timestamp || '') });
      else if (blk.type === 'tool_use' && blk.name === 'TaskOutput' && blk.input && background.has(String(blk.input.task_id))) collects.set(blk.id, String(blk.input.task_id));
      else if (blk.type === 'tool_result' && collects.has(blk.tool_use_id)) {
        const task = collects.get(blk.tool_use_id);
        collects.delete(blk.tool_use_id);
        const state = (entry.toolUseResult && entry.toolUseResult.task) || {};
        if (blk.is_error === true || state.status !== 'completed' || !background.has(task)) continue;
        const call = background.get(task);
        background.delete(task);
        let output = '';
        try { output = String(scan.resultText(blk, entry) || ''); } catch { output = ''; }
        out.push({ id: call.id, command: call.command, tool: call.tool, output, at: String(entry.timestamp || call.at) });
      }
      else if (blk.type === 'tool_result' && calls.has(blk.tool_use_id)) {
        const call = calls.get(blk.tool_use_id);
        let output = '';
        try { output = String(scan.resultText(blk, entry) || ''); } catch { output = ''; }
        // Review (2026-11-30): a run that ended in an error is kept when it printed an evidence receipt: its own
        // status says it failed, and a later failure of the same check must outrank an earlier pass. Any other
        // error result stays out, as before.
        if (blk.is_error === true && !/^CHECK_COMPLETED /m.test(output)) continue;
        const u = entry.toolUseResult || {};
        const task = u.backgroundTaskId || u.background_task_id || (BACKGROUND_ID.exec(output) || [])[1];
        if (task && blk.is_error !== true) { background.set(String(task), { id: blk.tool_use_id, command: call.command, tool: call.tool, at: String(entry.timestamp || call.at), file: (OUTPUT_FILE.exec(output) || [])[1] || '' }); continue; }
        out.push({ id: blk.tool_use_id, command: call.command, tool: call.tool, output, at: String(entry.timestamp || call.at) });
      }
    }
  }
  return out;
}

// ---- Which shell call is a plain run of one of our tools (2026-11-28, owner, batch b task 1, hole 1) ----
//
// 2026-12-12 (owner, PR 3 item 7, R3): the count of record lines from calls that ran other commands too (callShape,
// shapeLine: "counted only, nothing refused") stood only against a forged line, and nothing read it but a printed note:
// it is gone. The shape rule below stays for one job: isRoundRun, the one form of `sanad.mjs round` the push guard credits.
// The plain shapes:
//   [cd <one folder> &&] [NAME=<one word> && ...] node <the installed tool> <arguments> [2>&1] [| <display> ...]
// - `cd <one folder> &&` (also `cd /d`, Set-Location, pushd) and `NAME=<one word> &&` (a shell variable for the
//   arguments; never a name that moves a program, as HOME or PATH) may come first, any number of times. `NAME=value
//   node …` (a variable handed to the tool) is refused.
// - 2026-11-29 (owner, task 3 fix d): one shape rule with the scanner, today's widest rule plus NAME=<word>. After the
//   tool, the display tails the scanner credits. A record line a display tail cut off is not in the output, so its run
//   is not seen, as the scanner does; the refusal names the plain command to run.
// - The program is node; the tool's path, after `~` and the cd folder are applied, must be the installed tool itself
//   (this folder's file, by its real path). A copy of the tool in another folder never counts. A path made of a variable
//   is refused.
// - After it only `2>&1` and the display tails. `;`, `||`, a lone `&`, `>`, `<`, `$(…)`, a backtick, a comment or a
//   second line is not plain. Inside double quotes `$(…)` and backticks run: not plain.
const OP_BAD = 'bad';
function shellTokens(text) {
  const out = [];
  let cur = '', has = false, i = 0;
  const push = () => { if (has) out.push({ t: 'word', v: cur }); cur = ''; has = false; };
  while (i < text.length) {
    const c = text[i];
    if (c === "'") { const end = text.indexOf("'", i + 1); if (end < 0) return null; cur += text.slice(i + 1, end); has = true; i = end + 1; continue; }
    if (c === '"') {
      let j = i + 1, v = '';
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === '\\' && j + 1 < text.length) { v += text[++j]; continue; }
        if (text[j] === '`' || (text[j] === '$' && text[j + 1] === '(')) return null;
        v += text[j];
      }
      if (j >= text.length) return null;
      cur += v; has = true; i = j + 1; continue;
    }
    if (c === '\n' || c === '\r' || c === '`' || c === ';' || c === '<') return null;
    if (c === '$' && text[i + 1] === '(') return null;
    if (c === '#' && !has) return null;
    if (c === ' ' || c === '\t') { push(); i++; continue; }
    if (c === '&' && text[i + 1] === '&') { push(); out.push({ t: 'op', v: '&&' }); i += 2; continue; }
    if (c === '|' && text[i + 1] === '|') return null;
    if (c === '|') { push(); out.push({ t: 'op', v: '|' }); i++; continue; }
    if (!has && text.startsWith('2>&1', i) && /[\s|]|$/.test(text[i + 4] || '')) { out.push({ t: 'op', v: '2>&1' }); i += 4; continue; }
    if (c === '&' || c === '>') return null;
    if (c === '\\' && i + 1 < text.length) { cur += text[i + 1]; has = true; i += 2; continue; }
    cur += c; has = true; i++;
  }
  push();
  return out;
}
const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\/([a-zA-Z])\//, '$1:/').replace(/\/+$/, '');
const realOf = (p) => { let r = p; try { r = fs.realpathSync.native(p); } catch { /* as written */ } return norm(path.resolve(r)).toLowerCase(); };
const homeDir = () => process.env.HOME || process.env.USERPROFILE || '';
/** Whether `command` is a real run of the installed `toolFile` (in `installedDir`) in one of the accepted shapes. */
// msys: the call ran in Git Bash, the only shell that reads /c/... as C:/... (2026-12-10, review of the plugin PR, Codex
// re-check note 6: the same rule as transcript-scan.js, which credits that form only for the Bash tool). A run read from a
// session log knows its tool (sessionRuns: run.tool); a caller with a bare command keeps the Git Bash reading.
const msysOf = (run) => !run || run.tool === undefined || run.tool === 'Bash';
const MSYS_DRIVE = /^\/[A-Za-z]\//;
export function isToolRun(command, toolFile, { installedDir = here, msys = true } = {}) {
  const tokens = shellTokens(String(command || '').trim());
  if (!tokens || !tokens.length) return false;
  const parts = [[]];
  for (const tk of tokens) { if (tk.t === 'op' && tk.v === '&&') parts.push([]); else parts[parts.length - 1].push(tk); }
  const scan = loadScanner();
  let cwd = process.cwd();
  for (const p of parts.slice(0, -1)) {
    // 2026-11-29 (owner, task 3 fix d): the scanner's leading folder forms too (`cd /d X`, Set-Location, pushd).
    const words = p.every((x) => x.t === 'word') ? p.map((x) => x.v) : null;
    const dir = words && /^(?:cd|set-location|pushd)$/i.test(words[0] || '') ? (words.length === 2 ? words[1] : words.length === 3 && /^\/d$/i.test(words[1]) ? words[2] : null) : null;
    if (typeof dir === 'string' && !dir.includes('$') && (msys || !MSYS_DRIVE.test(dir))) {
      cwd = path.resolve(cwd, norm(dir.replace(/^~(?=\/|$)/, homeDir())));
      continue;
    }
    // A variable for the arguments, by the scanner's own rule (it refuses a name that moves a program, as HOME or PATH).
    if (p.length === 1 && p[0].t === 'word' && /^[A-Za-z_][A-Za-z0-9_]*=[^=]*$/.test(p[0].v) && !p[0].v.includes('$(')
      && (!scan || typeof scan.leadingSegment !== 'function' || scan.leadingSegment(p[0].v))) continue;
    return false;
  }
  const last = parts[parts.length - 1];
  const pipe = last.findIndex((x) => x.t === 'op' && x.v === '|');
  const core = pipe < 0 ? last : last.slice(0, pipe);
  if (pipe >= 0) {
    // 2026-11-29 (owner, task 3 fix d): after the tool, the display tails the scanner credits (tail, head, grep, tee, …),
    // one or more; the scanner's own rule decides (transcript-scan.js isDisplaySegment). Without it, `| tail -<n>` or
    // `| head -<n>` only.
    const tails = [];
    let cur = [];
    for (const tk of last.slice(pipe + 1)) { if (tk.t === 'op' && tk.v === '|') { tails.push(cur); cur = []; } else cur.push(tk); }
    tails.push(cur);
    const display = (seg) => seg.length > 0 && seg.every((x) => x.t === 'word') && (scan && typeof scan.isDisplaySegment === 'function'
      ? scan.isDisplaySegment(seg.map((x) => x.v).join(' '))
      : seg.length === 2 && /^(?:tail|head)$/.test(seg[0].v) && /^-\d+$/.test(seg[1].v));
    if (!tails.every(display)) return false;
  }
  const words = core[core.length - 1] && core[core.length - 1].t === 'op' && core[core.length - 1].v === '2>&1' ? core.slice(0, -1) : core;
  if (words.length < 2 || words.some((x) => x.t !== 'word')) return false;
  const program = words[0].v;
  if (program.includes('$') || !/^node(?:\.exe)?$/i.test(norm(program).split('/').pop())) return false;
  const tool = words[1].v;
  if (tool.includes('$') || norm(tool).split('/').pop() !== toolFile) return false;
  // Only the tool's own path (and a cd before it) is read as a folder; an argument such as `--notes /a/n` is not (re-check 2,
  // note 11).
  if (!msys && MSYS_DRIVE.test(tool)) return false;
  const at = path.resolve(cwd, norm(tool.replace(/^~(?=\/|$)/, homeDir())));
  return realOf(at) === realOf(path.join(installedDir, toolFile));
}

// The rule that decides today (unchanged in this PR): a call that names the tool and does not itself hold the record words.
const runsTool = (command, toolFile) => new RegExp(`(?:^|[\\s"'/\\\\])${toolFile.replace(/[.]/g, '\\.')}(?=["'\\s]|$)`).test(command) && !command.includes(RECORD_WORD) && !command.includes('CHECK_COMPLETED');

/** Whether `command` is a plain run of the installed `sanad.mjs round`, in the one shape the scanner credits (transcript-scan.js
 *  roundRun): its receipt lines and its whole pre-review record line count as those tools' own runs (2026-12-07, owner,
 *  speed part 1, task 2). run-steps.mjs prints such a line only after it checked it on disk. */
export function isRoundRun(command, { installedDir = here, msys = true } = {}) {
  const scan = loadScanner();
  const c = String(command || '');
  if (!scan || typeof scan.roundRun !== 'function' || c.includes(RECORD_WORD) || c.includes('CHECK_COMPLETED')) return false;
  try { if (!scan.roundRun(scan.splitSegments(c), msys)) return false; } catch { return false; }
  return isToolRun(c, 'sanad.mjs', { installedDir, msys });
}
/** Why a `sanad.mjs round` call is not the one form the push guard credits (isRoundRun), in words: '' when it is, and ''
 *  when the scanner cannot be loaded here (then nothing can be judged, so nothing is refused). 2026-12-09 (owner,
 *  sanad-last-4 item 1; test 12 problem 5): the round refuses any other form at once (sanad.mjs roundWithRecord). */
export function roundFormWhy(command, { installedDir = here } = {}) {
  if (!loadScanner() || isRoundRun(command, { installedDir })) return '';
  const bare = String(command || '').replace(/"[^"]*"|'[^']*'/g, 'Q');
  const after = bare.slice(Math.max(0, bare.search(/sanad\.mjs/)));
  if (/&>|(?:^|[^\d&])>|\d>(?!&)/.test(after)) return 'its output is sent to a file';
  if (/\|(?!\|)/.test(after)) return 'its output goes through a filter (a pipe)';
  if (/;|&&|\|\||\n/.test(after)) return 'other commands run after it in the same call';
  return 'it is not the one form the push guard credits: node, the full path of the installed sanad.mjs, round, and only --repo and --notes (a short path after cd does not count)';
}
const ROUND_TOOLS = new Set(['evidence.mjs', 'pre-review.mjs']);
const toolOrRound = (command, toolFile, installedDir = here, msys = true) => runsTool(command, toolFile) || (ROUND_TOOLS.has(toolFile) && isRoundRun(command, { installedDir, msys }));

/** Whether the session shows the run of `toolFile` that wrote the saved record `record` of `kind`, on `tree`: a call that
 *  ran the tool and printed that record's line for this tree, with that record's id (F21). */
export function seenRecord(runs, { toolFile, kind, tree, record, installedDir = here }) {
  if (!tree || !record) return false;
  const id = recordId(record);
  return runs.some((r) => toolOrRound(r.command, toolFile, installedDir, msysOf(r)) && [...String(r.output || '').matchAll(RECORD_LINE)].some((m) => m[1] === kind && m[2] === tree && m[3] === id));
}

/** The passing evidence.mjs receipts the session shows and the scanner also read as passing: [record].
 *  Review (task 1 PR): each passing receipt needs its own scanner pass: when the session shows more passing receipts of
 *  one tree and folder than the scanner read as passing there, none of them counts (one pass never stands for two). And a
 *  receipt of the same command, folder and tree that FAILED later in the session takes the pass back. */
export function seenReceipts(runs, passing, { installedDir = here } = {}) {
  // 1.6.2 (Codex review round 1 of PR 2, note 9): a pass the scanner read from a run's own record, with no receipt line
  // shown (`window`), has no line here to pair with, so it never stands for a receipt line the session shows.
  const ok = Array.isArray(passing) ? passing.filter((p) => !(p && p.window)) : [];
  const slash = (v) => String(v || '').replace(/\\/g, '/').toLowerCase();
  const all = [];
  runs.forEach((r, order) => {
    if (!toolOrRound(r.command, 'evidence.mjs', installedDir, msysOf(r))) return;
    for (const line of r.output.split('\n')) {
      if (!line.startsWith('CHECK_COMPLETED ')) continue;
      let rec;
      try { rec = JSON.parse(line.slice('CHECK_COMPLETED '.length)); } catch { continue; }
      if (!rec || typeof rec !== 'object') continue;
      const src = rec.source || {};
      const passed = rec.status === 'passed' && rec.nativeExitCode === 0 && !rec.reason && !rec.signal && rec.oldFailures === undefined;   // family 3, as transcript-scan.js receiptLine
      all.push({ rec, order, passed, place: `${slash(rec.cwd)}\0${String(src.treeAfter || '')}`, what: JSON.stringify([programOf(rec.executable), ...(Array.isArray(rec.args) ? rec.args : []), slash(rec.cwd), String(src.treeAfter || '')]) });
    }
  });
  const scannerPasses = (place) => ok.filter((p) => p && p.treeAfter && p.treeAfter === p.treeBefore && `${slash(p.cwd)}\0${p.treeAfter}` === place).length;
  const out = [];
  for (const x of all) {
    const src = x.rec.source || {};
    if (!x.passed || !src.treeBefore || src.treeBefore !== src.treeAfter) continue;
    if (!scannerPasses(x.place)) continue;
    const sameKind = new Set(all.filter((y) => y.passed && y.place === x.place).map((y) => y.rec.runId || y.order));
    if (sameKind.size > scannerPasses(x.place)) continue;
    if (all.some((y) => !y.passed && y.what === x.what && y.order >= x.order && y !== x)) continue;
    out.push(x.rec);
  }
  return out;
}

/** A program's name without its folder and Windows ending: `dotnet` and `C:\\x\\dotnet.exe` are one program. */
export const programOf = (w) => String(w || '').replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
/** The failed runs the session shows, in order, wherever their records were saved (seenReceipts: those that passed). */
export function seenFailures(runs, { installedDir = here } = {}) {
  return (Array.isArray(runs) ? runs : []).filter((r) => toolOrRound(r.command, 'evidence.mjs', installedDir, msysOf(r))).flatMap((r) => r.output.split('\n')
    .filter((l) => l.startsWith('CHECK_COMPLETED ')).map((l) => { try { return JSON.parse(l.slice('CHECK_COMPLETED '.length)); } catch { return null; } })
    .filter((rec) => rec && typeof rec === 'object' && rec.status === 'failed'));
}

/** The reviewer launches of a session log: Map { tool-use id → prompt text }. An unreadable log gives an empty map. */
export function launchPrompts(file) {
  const out = new Map();
  if (!file) return out;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    if (!line.includes('"tool_use"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    for (const blk of (entry && entry.message && Array.isArray(entry.message.content) ? entry.message.content : [])) {
      if (blk && blk.type === 'tool_use' && (blk.name === 'Agent' || blk.name === 'Task') && blk.input && typeof blk.input.prompt === 'string') out.set(blk.id, blk.input.prompt);
    }
  }
  return out;
}
/**
 * 2026-12-20 (second Codex read of PR 117): the role a reviewer was launched for, from the first sentence of its launch text
 * as review-brief.mjs writes it: { role, recheck }. The scanner's seat reads the whole text, where a folder named "re-check"
 * counts, and gives every re-check one name. `role` '' when the sentence names none.
 */
export function launchRole(prompt) {
  const said = (/^\s*You are the independent reviewer\b([^.]*)/i.exec(String(prompt || '')) || [, ''])[1];
  const role = /\bother engine\b|\bsecond reviewer\b/i.test(said) ? 'other engine' : /\brisk files pass\b/i.test(said) ? 'risk files'
    : /\bwhole-diff pass\b/i.test(said) ? 'whole diff' : /\bfresh eyes\b/i.test(said) ? 'fresh eyes' : '';
  return { role, recheck: /\bre-check\b/i.test(said) };
}
/** Whether a reviewer's launch prompt names a file or folder inside this task's notes folder. */
export function promptNamesTask(prompt, notesDir) {
  if (!prompt || !notesDir) return false;
  const want = norm(path.resolve(notesDir)).toLowerCase();
  const text = String(prompt).replace(/\\/g, '/').toLowerCase();
  const at = text.indexOf(want);
  return at >= 0 && /^(?:[/"'\s`)]|$)/.test(text.slice(at + want.length, at + want.length + 1));
}

// ---- When this task began in the session (2026-11-28, owner, batch b task 1, hole 5) ----
// A first-round seat counts only for a reviewer run launched after this task's start: the first `sanad.mjs start` call
// for this notes folder that the session shows (its output names the folder: "START: task notes <folder> for …"), or
// task.json's start time when that is later (a notes file can only make it stricter). A task that goes on in a new
// session runs that start again in it (the "no" line names the command). Owner: a start call in a LINKED earlier session
// of the same notes folder counts too, once that link exists: `linkedLogs` are those sessions' logs (notes-dir.mjs
// linkedSessions, when a release has it).
const sameDir = (a, b) => realOf(String(a || '')) === realOf(String(b || ''));
/** The time (ms) of the first start call for `notesDir` in `runs` or in the linked logs; NaN when none is seen. */
export function taskStartSeen(runs, notesDir, { linkedLogs = [], scan } = {}) {
  if (!notesDir) return NaN;
  const all = [...(Array.isArray(runs) ? runs : [])];
  for (const log of Array.isArray(linkedLogs) ? linkedLogs : []) all.push(...sessionRuns(log, scan || loadScanner()));
  let first = NaN;
  for (const r of all) {
    if (!runsTool(r.command, 'sanad.mjs')) continue;
    const m = /^START: task notes (.+?) for /m.exec(r.output || '');
    if (!m || !sameDir(m[1], notesDir)) continue;
    const t = Date.parse(r.at);
    if (Number.isFinite(t) && !(t >= first)) first = t;
  }
  return first;
}

/** The hooks' review record of HEAD: { ok, why }. */
export function reviewRecord(top, head, tree, store = null) {
  let s = store;
  if (!s) { try { s = require(path.resolve(here, REVIEW_STORE)); } catch { s = null; } }
  if (!s || typeof s.load !== 'function' || typeof s.identity !== 'function') return { ok: false, why: 'the hooks\' review record cannot be read (hooks/lib/review-store.cjs)' };
  let repo = '', list = [];
  try { repo = s.identity(top); list = s.load(); } catch { return { ok: false, why: 'the review record cannot be read' }; }
  if (!repo || !head || !tree) return { ok: false, why: 'no commit to look up' };
  const low = (v) => String(v || '').toLowerCase();
  const hit = list.some((x) => x && x.repo === repo && low(x.head) === low(head) && low(x.tree) === low(tree));
  return hit ? { ok: true, why: '' } : { ok: false, why: `no accepted REVIEW: PASS is on the review record for HEAD ${String(head).slice(0, 10)}: write the REVIEW line (notes.mjs verdict --review) in a message of its own; the stop gate saves the record when that message ends` };
}

/** For each seat the size asks for, a finished first-round run: { need, have, missing }. `since` (ms): only runs launched
 *  at or after it count (hole 5); NaN or missing counts none. Without the option every run counts (the older callers). */
export function firstRound(seats, reviews, otherReportTimes = [], opts = {}) {
  const want = [...new Set((Array.isArray(seats) ? seats : []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean))];
  const bound = 'since' in opts ? Number(opts.since) : -Infinity;
  // Review (task 1 PR): with `prompts` (launch id → prompt) and `notesDir`, a run counts only when its launch prompt names
  // this task's notes folder (its brief lives there): a later task's reviewer in the same session is not this task's.
  const ours = (r) => !(opts.prompts instanceof Map) || (r.id && promptNamesTask(opts.prompts.get(r.id), opts.notesDir));
  const runs = (Array.isArray(reviews) ? reviews : []).filter((r) => r && r.launchAt && Number.isFinite(Date.parse(r.doneAt)) && Date.parse(r.launchAt) >= bound && ours(r));
  const firstAt = Math.min(...runs.filter((r) => String(r.seat || '') !== 're-check').map((r) => Date.parse(r.launchAt)).filter(Number.isFinite));
  const missing = [];
  for (const seat of want) {
    if (seat === 'other engine') {
      const filed = Number.isFinite(firstAt) && (Array.isArray(otherReportTimes) ? otherReportTimes : []).some((t) => Number.isFinite(t) && t > firstAt);
      if (!filed) missing.push(seat);
      continue;
    }
    if (!runs.some((r) => String(r.seat || '').toLowerCase() === seat)) missing.push(seat);
  }
  return { need: want.length, have: want.length - missing.length, missing };
}
