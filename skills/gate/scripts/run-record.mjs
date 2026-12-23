// run-record.mjs — one small record per red-proof run that asks for a green run (--then-green), for the
// stop hook.
//
// 2026-11-15: a proof run in the background with its output sent to a file (`… > proof-run.out 2>&1; echo
// "exit $?" >> proof-run.out`) showed the stop hook none of its lines, so its passing green run never counted
// as a test run after the last edit: the stop asked for one three times in one task. Such a run now leaves
// <state>/proof/runs/<start ms>-<pid>.json when it ends, however it ends: its arguments, its folder, its start
// and end times, its exit code, what its own lines say about green, and the tree (the working tree as git
// would commit it) at its start and, after a passing green run, at its end. The hook reads it only for a run
// whose result shows no line of the proof's own (hooks/lib/transcript-scan.js, "Red-proof runs"). It is no
// evidence receipt: the push guard still needs evidence.mjs. Records older than 7 days go when one is written.
import fs from 'node:fs';
import path from 'node:path';
import { proofDir } from './proof-record.mjs';

export function runRecordDir() { return path.join(proofDir(), 'runs'); }

// The proof stopped for a reason that is not the code under test: what it said about green does not count.
const STOPPED = /RED-PROOF: (?:SETUP|ENVIRONMENT|TIMEOUT|REMOTE-DOWN|RESTORE FAILED|failed —)/;
// What a run's own lines and exit code say about its green run: 'passed', 'failed', or 'none' (it did not
// run, or the proof stopped for another reason). Only exit 0 (proved) or 1 (NOT RED, a break not caught) can
// follow a passing green run.
// 2026-12-22 (Codex third read of 1.6.5): a round (red-proof.mjs --round) says of all its proofs, in its own last line, that
// each passed by its receipt, so each one's green run did.
export function greenOf(lines, code) {
  const text = lines.join('\n');
  if (/^\s*GREEN ✗/m.test(text)) return 'failed';
  if (code === 0 && /^RED-PROOF: ROUND ✓/.test(lines[lines.length - 1] || '')) return 'passed';
  return /^\s*GREEN ✓/m.test(text) && !STOPPED.test(text) && (code === 0 || code === 1) ? 'passed' : 'none';
}

// Called once, at the start of a run; the record is written when the process exits. said: the run's own
// lines, filled as it goes; tree(): the working tree's id now; startTree: that id at the start when the
// caller has it already (its --log line); partial: a --changed-since run, which ran only some breaks (2026-11-16).
// `placed` (family 54): where the run went and why (place-run.mjs), read when the run ends; kept when given.
export function keepRunRecord({ argv, said, tree, startTree = '', keepDays = 7, partial = false, placed = () => '' }) {
  const started = new Date();
  const treeStart = startTree || tree();
  process.on('exit', (code) => {
    try {
      const green = greenOf(said, code);
      const record = { v: 1, argv: argv.map(String), cwd: process.cwd(), startedAt: started.toISOString(), endedAt: new Date().toISOString(),
        exit: code, green, treeStart, treeEnd: green === 'passed' ? tree() : '', verdict: [...said].reverse().find((l) => /^RED-PROOF: /.test(l)) || '',
        ...(partial ? { partial: true } : {}) };
      const where = String(placed() || '');
      if (where) record.placed = where;
      const dir = runRecordDir();
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${started.getTime()}-${process.pid}.json`), JSON.stringify(record, null, 2) + '\n');
      const old = Date.now() - keepDays * 24 * 3600 * 1000;
      for (const name of fs.readdirSync(dir)) {
        const m = /^(\d+)-\d+\.json$/.exec(name);
        if (m && Number(m[1]) < old) fs.rmSync(path.join(dir, name), { force: true });
      }
    } catch { /* the proof's own result stands; the stop hook then finds no record and asks for a check */ }
  });
}

// ---- The round job's own record, and runs whose record lines the session does not show (2026-12-07, owner, bench 10
// problem 9) ----
//
// `sanad.mjs round` ran in the background with its output sent to a file (`… > round-4.log 2>&1; echo "round exit $?"`),
// and a whole pre-review run was typed with a filter after it (`… | grep -E "✓|✗" | cut -c1-140`): the session showed
// neither the receipt nor the record line, so the gate and "ready" asked for three more runs. Now:
// - each `sanad.mjs round` run leaves <state>/proof/rounds/<start ms>-<pid>.json when it ends: its arguments, its
//   repository, its start and end times, its exit code, the tree at its start and its end, and the record lines it
//   printed as they are (run-steps.mjs prints a CHECK_COMPLETED or SANAD-RECORD line unindented only after it checked
//   it on disk). The record counts only for a round call the session shows, launched before the record began and
//   ended after it was written, of this repository, on this tree from start to end.
// - a whole pre-review run the session shows with its output filtered counts when pre-review's own record of a passed
//   whole run on this tree was written while that call ran (between its launch and its result).
// A run that never happened has no call in the session; a failed run writes no pre-review record; a run on another
// tree has another tree in its record. Each is still not counted.
export function roundRecordDir() { return path.join(proofDir(), 'rounds'); }
export const HELD_LINE = /^(?:CHECK_COMPLETED |SANAD-RECORD )/;
const SLACK_MS = 1000;

/** Called once at the start of a round; returns finish(code, held) that writes the record. tree(): the work tree's id now. */
export function startRoundRecord({ argv, top, tree, keepDays = 7 }) {
  const started = new Date();
  let treeStart = '';
  try { treeStart = tree() || ''; } catch { treeStart = ''; }
  return (code, held) => {
    try {
      let treeEnd = '';
      try { treeEnd = tree() || ''; } catch { treeEnd = ''; }
      const record = { v: 1, kind: 'round', argv: argv.map(String), top: String(top || ''), startedAt: started.toISOString(), endedAt: new Date().toISOString(),
        exit: code, treeStart, treeEnd, lines: (held || []).map(String).filter((l) => HELD_LINE.test(l)) };
      const dir = roundRecordDir();
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${started.getTime()}-${process.pid}.json`), JSON.stringify(record, null, 2) + '\n');
      const old = Date.now() - keepDays * 24 * 3600 * 1000;
      for (const name of fs.readdirSync(dir)) {
        const m = /^(\d+)-\d+\.json$/.exec(name);
        if (m && Number(m[1]) < old) fs.rmSync(path.join(dir, name), { force: true });
      }
    } catch { /* the round's own result stands; the gate then finds no record and asks for a run it can see */ }
  };
}

/** Every round record on disk, oldest first. An unreadable one is left out. */
export function readRoundRecords() {
  let names = [];
  try { names = fs.readdirSync(roundRecordDir()).filter((n) => /^\d+-\d+\.json$/.test(n)); } catch { return []; }
  const out = [];
  for (const n of names.sort((a, b) => Number(a.split('-')[0]) - Number(b.split('-')[0]))) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(roundRecordDir(), n), 'utf8'));
      if (r && r.kind === 'round' && Array.isArray(r.lines) && Array.isArray(r.argv)) out.push(r);
    } catch { /* unreadable: not counted */ }
  }
  return out;
}

/** The launch time (ms) of each tool call of a session log: Map { tool-use id → ms }. An unreadable log gives an empty map. */
export function launchTimes(file) {
  const out = new Map();
  if (!file) return out;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    if (!line.includes('"tool_use"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const at = Date.parse(entry && entry.timestamp);
    if (!Number.isFinite(at)) continue;
    for (const blk of (entry.message && Array.isArray(entry.message.content) ? entry.message.content : [])) if (blk && blk.type === 'tool_use' && blk.id) out.set(blk.id, at);
  }
  return out;
}

const realLow = (p) => { let r = path.resolve(String(p || '')); try { r = fs.realpathSync.native(r); } catch { /* as written */ } return r.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(); };
const toDrive = (p) => String(p).replace(/\\/g, '/').replace(/^\/([a-zA-Z])\//, '$1:/');
// A literal --repo of the call (no variable in it) must name this repository; a variable cannot be read here, so the
// record's own repository decides.
function repoFits(command, top) {
  const m = /--repo[ =](?:"([^"]+)"|'([^']+)'|(\S+))/.exec(command);
  const v = m && (m[1] || m[2] || m[3]);
  if (!v || v.includes('$') || v.includes('%')) return true;
  return realLow(toDrive(v)) === realLow(top);
}
const FORGED = (c) => c.includes('SANAD-RECORD') || c.includes('CHECK_COMPLETED');
// Review by Codex (2026-12-09, note 2): a quoted "round", or one with its redirect right after it (round>out.txt), is a
// round call too, so the round finds it and refuses it with the one form to use.
const isRoundCall = (c) => /(?:^|[\s"'/\\])sanad\.mjs['"]?\s+(?:"round"|'round'|round)(?=\s|$|;|&|\||>|<)/.test(c) && !FORGED(c);
const isWholePreReview = (c) => /(?:^|[\s"'/\\])pre-review\.mjs(?=["'\s]|$)/.test(c) && !FORGED(c) && /\s--notes[ =]/.test(c) && !/\s--(?:before-proof|part)\b/.test(c);
const launchOf = (r, launches) => (Number.isFinite(Date.parse(r.launchAt)) ? Date.parse(r.launchAt) : launches instanceof Map ? launches.get(r.id) : undefined);

// 2026-12-09 (owner, sanad-last-4 item 1; test 12 problem 5): the builder sent every round's output to a scratch file and
// showed a grep of it. The push guard reads a receipt only in the call's own output, so the gate never counted the last
// round's suite and pre-review, and both ran a second time. The round now finds its own call in the session log before it
// runs anything (the host writes a call to the log before it runs it) and refuses any form the push guard does not credit,
// at once, with the form to use. Which wins: this refusal wins over the round record of bench 10 problem 9 for a call the
// session log shows; the record still counts a round no log of this PC shows (another PC, a Codex host) and a background
// round whose output file the host removed (sessionRuns keeps it).
const SHELL_CALLS = new Set(['Bash', 'PowerShell', 'shell', 'exec_command']);
const OWN_CALL_MS = 15 * 60 * 1000;
/** The newest unfinished `sanad.mjs round` call of `top` in the session log `file`, launched within the last 15 minutes:
 *  { id, command, at } or null. Unfinished: no result yet, or a background launch with no finish notice yet. */
export function ownRoundCall(file, top, { now = Date.now() } = {}) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const calls = new Map(), bg = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const content = entry && entry.message ? entry.message.content : null;
    const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n') : '');
    const notice = textOf(content) + (entry && entry.attachment && typeof entry.attachment.prompt === 'string' ? entry.attachment.prompt : '');
    for (const m of notice.matchAll(/<task-id>([A-Za-z0-9_-]+)<\/task-id>/g)) { const id = bg.get(m[1]); if (id) calls.delete(id); }
    if (!Array.isArray(content)) continue;
    for (const blk of content) {
      if (!blk || typeof blk !== 'object') continue;
      if (blk.type === 'tool_use' && SHELL_CALLS.has(blk.name) && blk.input && typeof blk.input.command === 'string') {
        const command = blk.input.command;
        if (isRoundCall(command) && repoFits(command, top)) calls.set(blk.id, { id: blk.id, command, at: Date.parse(entry.timestamp) });
      } else if (blk.type === 'tool_result' && calls.has(blk.tool_use_id)) {
        const out = textOf(blk.content);
        const task = (entry.toolUseResult && (entry.toolUseResult.backgroundTaskId || entry.toolUseResult.background_task_id)) || (/running in (?:the )?background with ID:\s*([A-Za-z0-9_-]+)/i.exec(out) || [])[1];
        if (task && blk.is_error !== true) bg.set(String(task), blk.tool_use_id);
        else calls.delete(blk.tool_use_id);
      }
    }
  }
  const open = [...calls.values()].filter((c) => Number.isFinite(c.at) && c.at <= now + SLACK_MS && now - c.at <= OWN_CALL_MS);
  return open.sort((a, b) => a.at - b.at).pop() || null;
}

/** The round records the session shows a call for: [{ run, record }]. runs: the session's shell calls (trusted.mjs
 *  sessionRuns; a test may give launchAt on a run); launches: launchTimes of the log. Only records of `top` whose tree
 *  was `tree` from start to end, written between the call's launch and its result. */
export function seenRounds(runs, { top, tree, launches, records = readRoundRecords() }) {
  if (!top || !tree) return [];
  const out = [];
  for (const r of Array.isArray(runs) ? runs : []) {
    const command = String(r.command || '');
    if (!isRoundCall(command) || !repoFits(command, top)) continue;
    const from = launchOf(r, launches), to = Date.parse(r.at);
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    for (const rec of records) {
      const a = Date.parse(rec.startedAt), b = Date.parse(rec.endedAt);
      if (!(a >= from - SLACK_MS && b <= to + SLACK_MS && a <= b)) continue;
      if (realLow(rec.top) !== realLow(top) || rec.treeStart !== tree || rec.treeEnd !== tree || rec.argv[0] !== 'round') continue;
      if (!out.some((x) => x.record === rec)) out.push({ run: r, record: rec });
    }
  }
  return out;
}

/** Whether a seen round record holds the line `line` (the pre-review record line of this tree). With `runs` (the session's
 *  shell calls) the latest result wins: a whole pre-review call of `top` the session shows failing, that ended after the
 *  newest round holding the line began, takes the round's pass back. Its output names no tree, so any such call counts
 *  (fails closed). */
export function roundHolds(seen, line, { runs = null, top = '' } = {}) {
  if (!line) return false;
  const holding = seen.filter((x) => x.record.lines.some((l) => l.trim() === line));
  if (!holding.length) return false;
  if (!Array.isArray(runs)) return true;
  const start = Math.max(...holding.map((x) => Date.parse(x.record.startedAt)));
  return !runs.some((r) => {
    const command = String(r && r.command || '');
    return isWholePreReview(command) && repoFits(command, top) && preReviewFailed(r.output) && !(Date.parse(r.at) < start);
  });
}
// A whole pre-review run's own words for a failure: a failed check's line, or a summary with fewer checks passed than ran.
function preReviewFailed(output) {
  const text = String(output || '');
  if (/^ {2}✗ /m.test(text)) return true;
  return [...text.matchAll(/^PRE-REVIEW: (\d+) of (\d+) checks passed/gm)].some((m) => Number(m[1]) < Number(m[2]));
}

// 2026-12-16 (Codex review PR 113, family 1, f1c): a receipt with `oldFailures` is no pass here either (as transcript-scan.js receiptLine).
const receiptPassed = (r) => r.status === 'passed' && r.nativeExitCode === 0 && !r.reason && !r.signal && r.oldFailures === undefined;
/** The passing receipts the seen round records hold for this tree: [receipt], newest round first. A receipt of the same
 *  command and folder that failed in the same or a later seen round takes the pass back. */
export function roundReceipts(seen, tree) {
  const all = [];
  for (const x of seen) {
    for (const l of x.record.lines) {
      if (!l.startsWith('CHECK_COMPLETED ')) continue;
      let rec;
      try { rec = JSON.parse(l.slice('CHECK_COMPLETED '.length)); } catch { continue; }
      if (!rec || typeof rec !== 'object') continue;
      const src = rec.source || {};
      const passed = receiptPassed(rec) && Boolean(tree) && src.treeBefore === tree && src.treeAfter === tree;
      all.push({ rec, passed, start: Date.parse(x.record.startedAt), end: Date.parse(x.record.endedAt) || 0, what: JSON.stringify([rec.executable, ...(Array.isArray(rec.args) ? rec.args : []), String(rec.cwd || '').replace(/\\/g, '/').toLowerCase()]) });
    }
  }
  return all.filter((x) => x.passed && !all.some((y) => !y.passed && y.what === x.what && y.end >= x.end))
    .sort((p, q) => q.end - p.end).map((x) => { ROUND_START.set(x.rec, x.start); return x.rec; });
}
// When the round that holds each receipt roundReceipts returns began (ms), for roundReceiptWhy's "latest result wins".
const ROUND_START = new WeakMap();

/** Whether the scanner read a passing receipt of this tree in this receipt's folder (scan.passingReceipts): the push
 *  guard's own condition, so the gate never says yes on a receipt the push guard cannot see a pass for. */
export function scannerPassed(passing, rec) {
  const low = (v) => String(v || '').replace(/\\/g, '/').toLowerCase();
  const src = (rec && rec.source) || {};
  // 1.6.2 (Codex review round 1 of PR 2, note 9): a pass read from a run's own record (`window`) stands for no shown receipt.
  return (Array.isArray(passing) ? passing : []).some((p) => p && !p.window && p.treeAfter && p.treeAfter === p.treeBefore && p.treeAfter === src.treeAfter && low(p.cwd) === low(rec.cwd));
}

/** Why a passing receipt `rec` from roundReceipts does not count: '' when it counts. Review (2026-12-07, Blocker): any
 *  scanner pass of the tree in the folder counted, of any command, and a later failure of the same command run directly
 *  did not take the round's pass back. Now, over every receipt line the session shows (passing or failed, in any call:
 *  a line it shows can only make this stricter):
 *  - the scanner's passes of this tree in that folder must outnumber the session's passing receipts of other commands
 *    there (one pass never stands for two, as trusted.mjs seenReceipts); the scanner's records name no command;
 *  - the latest result wins: the newest receipt of the same command in that folder on this tree that the session shows,
 *    ended after the round began, must not have failed.
 *  same(r): whether receipt r ran the same command (the caller's ranCommand or ranTests); an equal command line always does. */
export function roundReceiptWhy(rec, { passing, runs, same = null }) {
  const low = (v) => String(v || '').replace(/\\/g, '/').toLowerCase();
  const src = (rec && rec.source) || {};
  const tree = String(src.treeAfter || ''), folder = low(rec && rec.cwd);
  const words = (r) => JSON.stringify([r.executable, ...(Array.isArray(r.args) ? r.args : [])]);
  const sameCmd = (r) => words(r) === words(rec) || (typeof same === 'function' && Boolean(same(r)));
  const shown = [];
  (Array.isArray(runs) ? runs : []).forEach((r, order) => {
    String((r && r.output) || '').split('\n').forEach((line, k) => {
      if (!line.startsWith('CHECK_COMPLETED ')) return;
      let x;
      try { x = JSON.parse(line.slice('CHECK_COMPLETED '.length)); } catch { return; }
      if (!x || typeof x !== 'object' || low(x.cwd) !== folder) return;
      const s = x.source || {};
      if (s.treeBefore !== tree && s.treeAfter !== tree) return;
      shown.push({ x, at: Date.parse(r.at), order, k, both: s.treeBefore === tree && s.treeAfter === tree, passed: receiptPassed(x) });
    });
  });
  const scanner = (Array.isArray(passing) ? passing : []).filter((p) => p && !p.window && p.treeAfter && p.treeAfter === p.treeBefore && p.treeAfter === tree && low(p.cwd) === folder).length;
  if (!scanner) return 'the scanner read no pass of this tree in that folder, and the push guard needs one: run the round with nothing after it — no "> file", no filter — or run the evidence command alone';
  const others = new Set(shown.filter((y) => y.passed && y.both && !sameCmd(y.x)).map((y) => y.x.runId || `${y.order}:${y.k}`));
  if (others.size >= scanner) return `the scanner's pass${scanner > 1 ? 'es' : ''} of this tree in that folder ${scanner > 1 ? 'are' : 'is'} another command's: run the round with nothing after it — no "> file", no filter — or run the evidence command alone`;
  const start = ROUND_START.has(rec) ? ROUND_START.get(rec) : NaN;
  const latest = shown.filter((y) => sameCmd(y.x) && !(y.at < start))
    .sort((p, q) => (Number.isFinite(p.at) ? p.at : Infinity) - (Number.isFinite(q.at) ? q.at : Infinity) || p.order - q.order || p.k - q.k).pop();
  if (latest && !latest.passed) return 'the session shows a later run of the same command on this tree that failed (the latest result wins): fix it, then run it again';
  return '';
}

/** The time (ms) pre-review wrote its saved whole-run record `record` (pre-review-cache.mjs readFullRun, which leaves the
 *  time out), read from the saved file with the same fields next to `cacheFile`; NaN when none is found. */
export function fullRunTime(record, cacheFile) {
  if (!record || !cacheFile) return NaN;
  const dir = path.join(path.dirname(cacheFile), 'pre-review-full');
  const fields = (r) => JSON.stringify([r.kind, r.tree, r.head, r.base, r.inputs, r.ok, r.builds, typeof r.notes === 'string' ? r.notes : '']);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return NaN; }
  for (const n of names) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (r && fields(r) === fields(record)) return Date.parse(r.at);
    } catch { /* unreadable: not this one */ }
  }
  return NaN;
}

/** Whether the session shows a whole pre-review call (its output filtered, cut or sent to a file) during which pre-review
 *  wrote its record of a passed whole run at `at` (ms, fullRunTime). The caller checks that the record fits this tree. */
export function filteredRunSeen(runs, { top, at, launches }) {
  if (!Number.isFinite(at)) return false;
  return (Array.isArray(runs) ? runs : []).some((r) => {
    const command = String(r.command || '');
    if (!isWholePreReview(command) || !repoFits(command, top)) return false;
    const from = launchOf(r, launches), to = Date.parse(r.at);
    return Number.isFinite(from) && Number.isFinite(to) && at >= from - SLACK_MS && at <= to + SLACK_MS;
  });
}
