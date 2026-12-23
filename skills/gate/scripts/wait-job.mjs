#!/usr/bin/env node
// wait-job.mjs — waits in the foreground for a background job of this session (2026-12-09, owner, sanad-last-5 item 1).
//
// The owner's words: "The builder never ends its turn while it waits for a background job of its own task." The stop
// gate (hooks/stop-gate.js, SG-WAIT) refuses such a stop and names this command with the job's output file, the file the
// host writes a background command's output to (…/tasks/<task id>.output). The host ends that file with the line
// `[exited with code N]` when the job ends.
//
//   node wait-job.mjs "<output file>" [--max-seconds N]
//
// It looks at the file every 2 s. When the job has ended it prints `JOB ENDED: <task id> exit <N> — full output: <file>`
// and the file's last 40 lines (the file holds everything), and exits 0 (the job's own exit is in that line). When the
// job still runs after N seconds (540 by default, under the shell tool's 10-minute limit) it prints `JOB STILL RUNS:
// <task id> after <N> s — run this command again` and exits 3. A file that does not exist: `JOB UNKNOWN: …`, exit 2.
// --max-seconds 0 looks once. It decides nothing: the stop gate reads its JOB ENDED line as the job's end.
//
// 2026-12-15 (owner, 1.5.0 item 41): "whenever the session waits on a background job for more than one minute, one status
// line says what it waits for, since when, and how long that job took last time. It updates in place, not as new lines.
// A job that passes twice its last time is named as "slow" with the one command to look at it. Nothing is stopped by
// this rule." On the command line each call waits at most one minute, so the session sees the line each minute:
//   node wait-job.mjs "<output file>" [--job <name>] [--repo <folder>] [--started] [--max-seconds N]
// Once the session has waited a minute, a call that ends with the job still running prints first
//   WAITING: <name> (job <id>) since <hh:mm> UTC, <m> min so far; last time it took <m> min   (or: no earlier run of this job)
// and, when the job has run twice its last time,
//   SLOW: <name> (job <id>) has run <m> min, twice its last <m> min — look at it with: tail -n 40 <output file>
// then its JOB STILL RUNS line. The session shows the WAITING line as its one progress line and replaces it each minute;
// the job's one status file (wait-status.mjs) is overwritten the same way. --job names the kind of job (suite, round, …)
// whose last time is kept per repository (--repo, else this folder); --started, run once right after the job starts,
// notes its start and looks once. Nothing here stops or kills a job. Times come from saved records (wait-status.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { shortSummary, SHORT_LINES } from './run-summary.mjs';   // 1.6.4 item 1: a short summary of a long output
import { STATUS_AFTER_MS, CONTINUE_MS, JOB_NAME, jobKey, statusFile, readStatus, writeStatus, lastRun, saveRun, repoKeyOf, waitingLine, slowLine } from './wait-status.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `wait-job.mjs — waits in the foreground for a background job of this session, and says when it ended.
Usage: node wait-job.mjs "<output file>" [--job <name: a-z, 0-9, ->] [--repo <folder>] [--started] [--max-seconds N]
  It looks at the file every 2 s, at most N seconds (540 by default; 0 looks once); --started notes the job's start and looks once.
  --job names the kind of job (suite, round) whose last time is kept per repository (--repo, else this folder).
Exit 0: the job ended (its own exit is in the line). 2: no such file, or a usage error. 3: the job still runs: run this again.
Example: node {script} "/work/notes/shop-142/suite.out" --job suite --repo /work/shop`);

const END = /\[exited with code (-?\d+)\]\s*$/;

export function jobState(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { state: 'unknown' }; }
  const m = END.exec(text);
  return m ? { state: 'ended', exit: Number(m[1]), text } : { state: 'running', text };
}

// 2026-12-15 (owner, 1.5.0 item 31): "The full test suite ran five times on this PR and nobody knows how long the session
// waited for it. Rule: the full suite runs in the background ... while the session goes on with the next step ... The task
// report shows how long the session waited on it." The task's full suite (evidence.mjs with the suite's spec) keeps one
// record, in Sanad's state folder (waitFileOf: one file per task notes folder, never inside a repository; round 3). Its
// shape: { kind: 'sanad-suite-wait', runId, spec: '<spec file>', startedAt, heldAt, doneAt, ok, exit, waitedFrom,
//   waits: [{ from, to }], unknown }
// times are ISO strings or null: startedAt when the suite run started (it may still wait for this PC's heavy-job lock),
// heldAt when it held this PC, doneAt when its result came; ok true/false and exit its exit code once done (null before).
// Each time the session waits on the suite in the foreground (this command, --job suite) the wait is added to `waits`
// (from: when this command started, to: when it returned) and waitedFrom keeps the first one.
// suiteWaitedMs(record) is how long the session waited on the suite: the part of those waits inside [startedAt, doneAt].
// A new suite run starts a new record. A file that is not such a record is never written.
// 2026-12-16 (Codex review PR 113, family 13, round 3; owner: "wait figures are written only to Sanad's state folder; in
// any doubt they read 'not known'"). The record is figures only: nothing passes, fails or restarts by it. Any doubt (a
// write that failed, a wait that saw another run's record, a run that started while the last one had not ended) marks it
// `unknown` (doubt(): the `<file>.unknown` file, which only the next run's new record clears), and suiteWaitedMs is null.
export const SUITE_WAIT_KIND = 'sanad-suite-wait';
const MAX_WAITS = 200;

// 2026-12-16 (Codex review PR 113, family 13: C15-C19, D5, D8, D9). The record was found from the spec file's name
// (auto-suite.json or suite.json) and, by the waiter, from a `SUITE WAIT: <file>` line any job printed: the suite Sanad
// writes as auto-tests-<side>.json (one spec for both) kept none, a round's chained step printed its line only at its end,
// a printed path could name any file, a refused spec still wrote a record beside it (inside the repository), and a
// second suite rewrote the record before it held this PC. The rule now: the suite is found from the task. A run is the
// task's full suite when its command and folder are the task's suite command (sanad.mjs ranSuite, as the gate reads its
// receipt), whatever its spec file is called. Only the evidence run that holds this PC writes the record (suiteRecorder),
// once the check accepted its spec, and each later write only while the record names that run (runId). The waiter finds
// the same file through the task (--repo), never a printed line. Anything not sure: no record, and nothing is written.

// Round 2: every git read for the record runs with every GIT_* setting removed; a git failure is no answer (no record).
const gitRead = (cwd, args) => spawnSync('git', args, { cwd, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))), encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] });
/** `git rev-parse --show-toplevel` of `dir`, or '' (not in a work tree, or git cannot tell). */
function workTreeOf(dir) {
  const r = gitRead(dir, ['rev-parse', '--show-toplevel']);
  return r.status === 0 && !r.error ? String(r.stdout || '').trim() : '';
}

/** The record file of the task whose notes folder is `notes`: one file in Sanad's state folder, never in the notes folder. */
export function waitFileOf(notes) {
  const state = process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
  return path.join(state, 'suite-wait', crypto.createHash('sha1').update(fs.realpathSync.native(notes)).digest('hex').slice(0, 16) + '.json');
}
// This work tree's own task: { notes, task, top }, or null. Round 3: its repository is this very folder (real paths, any
// case kept), so an inherited GIT_DIR or a folder that differs only in case never names another task's record.
// Round 4: notes-dir.mjs asks git for the top level with this process's own settings, so an inherited GIT_DIR named the
// other task's pointer; its two reads (synchronous) run with every GIT_* setting set aside, then put back.
async function taskOfTree(repo) {
  const top = repo && fs.existsSync(repo) ? workTreeOf(repo) : '';
  if (!top) return null;
  const { taskDirOf, readTask } = await import('./notes-dir.mjs');
  const kept = Object.entries(process.env).filter(([k]) => /^GIT_/i.test(k));
  for (const [k] of kept) delete process.env[k];
  let notes = '', task = null;
  try { notes = taskDirOf(top); task = notes ? readTask(notes) : null; } finally { for (const [k, v] of kept) process.env[k] = v; }
  return task && fs.realpathSync.native(task.repo) === fs.realpathSync.native(top) ? { notes, task, top } : null;
}

/** The task's record file for the work tree `repo`, or '' (no task, or not sure). */
export async function taskRecordFile(repo) {
  try { const t = await taskOfTree(repo); return t ? waitFileOf(t.notes) : ''; } catch { return ''; }
}

/**
 * The record file of a run ({ executable, args, cwd }) when it is the task's full suite: its command and folder are the
 * task's suite command (git config --local sanad.suite, else task.json's suite, as sanad.mjs readFacts reads it) by
 * sanad.mjs ranSuite. '' for any other run, an ssh run, or when anything is not sure.
 */
export async function suiteRecordFile(run) {
  try {
    const { executable, args = [], cwd } = run || {};
    if (typeof executable !== 'string' || !executable || !Array.isArray(args) || typeof cwd !== 'string' || !path.isAbsolute(cwd)) return '';
    if (/^ssh(?:\.exe)?$/i.test(path.basename(executable))) return '';
    const t = await taskOfTree(cwd);
    if (!t) return '';
    const { task, top } = t, file = waitFileOf(t.notes);
    const local = gitRead(top, ['config', '--local', '--get', 'sanad.suite']);   // exit 1: not set
    if (local.error || (local.status !== 0 && local.status !== 1)) return '';
    // Round 4: a suite saved as words (`suite: ["npm", "test"]`) is read by ranSuite too, as the gate reads it, so the run
    // Windows makes of it (node …/npm-cli.js test) and `node` named by its name count.
    const mark = String(local.stdout || '').trim() || (typeof task.suite === 'string' || Array.isArray(task.suite) ? task.suite : '');
    if (!mark || !mark.length) return '';
    // Loaded here only: sanad.mjs imports evidence.mjs, which imports this file.
    const { ranSuite } = await import('./sanad.mjs');
    return ranSuite({ executable, args, cwd: fs.realpathSync.native(cwd) }, mark, top, task) ? file : '';
  } catch { return ''; }
}

/**
 * 2026-12-22 (review of 1.6.5): the owner's own session with no task runs its suite on the second PC too, and its old failures
 * were never looked at: only a task named the suite. True when this work tree has certainly no task and the run ({ executable,
 * args, cwd }) is the suite the repository itself names (git config --local sanad.suite), told as for a task.
 */
export async function sessionSuite(run) {
  try {
    const { executable, args = [], cwd } = run || {};
    if (typeof executable !== 'string' || !executable || !Array.isArray(args) || typeof cwd !== 'string' || !path.isAbsolute(cwd) || /^ssh(?:\.exe)?$/i.test(path.basename(executable))) return false;
    const top = workTreeOf(cwd);
    if (!top || (await import('./notes-dir.mjs')).taskDirOf(top)) return false;
    const local = gitRead(top, ['config', '--local', '--get', 'sanad.suite']), mark = String(local.stdout || '').trim();
    if (local.error || local.status !== 0 || !mark) return false;
    const { ranSuite } = await import('./sanad.mjs');
    return ranSuite({ executable, args, cwd: fs.realpathSync.native(cwd) }, mark, top, null) === true;
  } catch { return false; }
}

/** The wait record in `file`, or null when it is not one. */
export function readWaitRecord(file) {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    return r && typeof r === 'object' && !Array.isArray(r) && r.kind === SUITE_WAIT_KIND ? { ...r, unknown: Boolean(r.unknown) || fs.existsSync(`${file}.unknown`) } : null;
  } catch { return null; }
}
// Marks the record's figures "not known" (round 3). A marker that cannot be written either leaves nothing more to say.
const doubt = (file) => { try { if (file) fs.writeFileSync(`${file}.unknown`, ''); } catch { /* nothing more to say */ } };

// 2026-12-16 (Codex review PR 113, family 13, C17): the run and the waiter both read, change and write the record; with no
// lock one could write over the other's change (the run's end lost under a wait). Each change holds <file>.lock (a
// folder) for its read and write; one that cannot be had in 3 s writes nothing (a record never fails a check). Round 2:
// a lock folder this writer did not make is never broken or deleted, however old (no record until the owner deletes it).
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function underLock(file, act) {
  if (!file) return false;
  const lock = `${file}.lock`;
  const end = Date.now() + 3000;
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch { return false; }
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(e.code)) return false;
      if (Date.now() > end) return false;
      pause(20);
    }
  }
  try { return act(); } finally { try { fs.rmdirSync(lock); } catch { /* left as it is */ } }
}

function writeWhole(file, record) {
  const temp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(temp, JSON.stringify(record, null, 1) + '\n'); fs.renameSync(temp, file); return true; }
  catch { try { fs.unlinkSync(temp); } catch { /* gone */ } return false; }
}

/** Writes the whole record (a temporary name, then a rename). Never throws: a record never fails a check. */
export function writeWaitRecord(file, record) {
  return underLock(file, () => writeWhole(file, record)) === true;
}

/**
 * Changes a record that is there (change(record) gives the new one, or null to write nothing); a file that is not a record
 * is left as it is.
 */
export function updateWaitRecord(file, change) {
  return underLock(file, () => {
    const r = readWaitRecord(file);
    if (!r) return false;
    let next;
    try { next = change(r); } catch { return false; }
    return next && next.kind === SUITE_WAIT_KIND ? writeWhole(file, next) : false;
  }) === true;
}

// Round 4 (Codex review PR 113, family 13, wait-job.mjs:301 and :232): the record names the job that wrote it, `out`: the
// device and file number of the job's output file (a background job's output is a file; a round's steps are piped, so
// run-steps.mjs hands its own as SANAD_JOB_OUT). '' (a pipe, a terminal, not sure): no wait is ever added, not known.
const fileId = (st) => (st && st.isFile() ? `${st.dev}:${st.ino}` : '');
export function jobOut() {
  try { return fileId(fs.fstatSync(1, { bigint: true })) || String(process.env.SANAD_JOB_OUT || ''); } catch { return String(process.env.SANAD_JOB_OUT || ''); }
}
const outOf = (file) => { try { return fileId(fs.statSync(file, { bigint: true })); } catch { return ''; } };

/**
 * The record of one evidence job (evidence.mjs CLI): { use(file), onHeld(), onAccepted({ runId, held }), done(fields) }.
 * use: the record file of the run about to start (suiteRecordFile; '' for none). onHeld: this PC is held (the time is kept
 * here, not written). onAccepted: the check accepted the run and started it; only a run that holds this PC (`held`)
 * writes, a new record of its own (a record whose last run had not ended starts "not known"; a restart in this same job
 * keeps the waits so far). done: the end, written only while the record names this run (a run whose own record could not
 * be written has none). Each returns whether it wrote; a write that fails marks the record "not known".
 */
export function suiteRecorder({ spec = '', out = jobOut() } = {}) {
  const startedAt = new Date().toISOString();
  let file = '', heldAt = null, runId = null;
  return {
    get file() { return file; },
    use(f) { file = typeof f === 'string' ? f : ''; },
    onHeld() { heldAt = heldAt || new Date().toISOString(); },
    onAccepted({ runId: id, held } = {}) {
      if (!file || !held || typeof id !== 'string' || !id) return false;
      const wrote = underLock(file, () => {
        const prev = readWaitRecord(file);
        const again = Boolean(prev && runId && out && prev.runId === runId && prev.out === out);   // this job's restart
        if (!writeWhole(file, { kind: SUITE_WAIT_KIND, job: 'suite', runId: id, out, spec: String(spec).replace(/\\/g, '/'), startedAt, heldAt: heldAt || new Date().toISOString(),
          doneAt: null, ok: null, exit: null, waitedFrom: again ? prev.waitedFrom : null, waits: again ? prev.waits : [], unknown: again ? prev.unknown : Boolean(prev && !prev.doneAt) })) return false;
        try { fs.rmSync(`${file}.unknown`, { force: true }); } catch { return false; }
        return true;
      }) === true;
      runId = wrote ? id : null;
      if (!wrote) doubt(file);
      return wrote;
    },
    done(fields = {}) {
      if (!file || !runId) return false;
      const wrote = updateWaitRecord(file, (r) => (r.runId === runId ? { ...r, ...fields, doneAt: new Date().toISOString() } : null));
      if (!wrote) doubt(file);
      return wrote;
    },
  };
}

/** How long, in ms, the session waited on the suite in the foreground (the waits inside [startedAt, doneAt]); null: not known. */
export function suiteWaitedMs(record) {
  if (!record || record.kind !== SUITE_WAIT_KIND) return 0;
  if (record.unknown) return null;
  const start = Date.parse(record.startedAt);
  const end = record.doneAt ? Date.parse(record.doneAt) : Infinity;
  if (!Number.isFinite(start)) return 0;
  const spans = (Array.isArray(record.waits) ? record.waits : [])
    .map((w) => [Math.max(start, Date.parse(w && w.from)), Math.min(end, Date.parse(w && w.to))])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a)
    .sort((x, y) => x[0] - y[0]);
  let total = 0, at = -Infinity;
  for (const [a, b] of spans) { const from = Math.max(a, at); if (b > from) total += b - from; at = Math.max(at, b); }
  return total;
}

// Adds this command's wait to the record, only while it names the job this call waits on (`out`, round 4: by its output
// file, so a restart in that job keeps it). Round 3: anything else (another job's record, a failed write, no job known)
// while a record is there marks it "not known".
function addWait(file, out, from, to) {
  const ok = Boolean(out) && updateWaitRecord(file, (r) => (r.out === out ? { ...r, waitedFrom: r.waitedFrom || from, waits: [...(Array.isArray(r.waits) ? r.waits : []), { from, to }].slice(-MAX_WAITS) } : null));
  if (!ok && readWaitRecord(file)) doubt(file);
}

// 2026-12-15 (owner, 1.5.0 item 41): the job's one status record for this wait call. `running` gives the WAITING (and
// SLOW) lines once the session has waited a minute and overwrites the job's status file; `ended` saves the job's time as
// its kind's last time (exit 0, start and end known). Every time is read from a record: the suite's own record, the start
// the session noted (--started), the first look, the output file's last write.
// 2026-12-16 (Codex review PR 113, family 13): the suite's own record is the task's (`suiteFile`, taskRecordFile), used
// only for a job named suite (--job suite, as the suite step prints it); no printed line names it.
async function openStatus(file, { job, repo, started, began, suiteFile = '' }) {
  const key = await repoKeyOf(repo);
  const sfile = statusFile(file);
  const prev = readStatus(sfile);
  const iso = (ms) => new Date(ms).toISOString();
  const goesOn = Boolean(prev && !started && prev.waitingFrom && prev.lastLookAt && began - Date.parse(prev.lastLookAt) <= CONTINUE_MS);
  const st = {
    file: jobKey(file), id: path.basename(String(file)).replace(/\.output$/i, ''),
    job: job || (prev && prev.job) || '',
    startedAt: (prev && prev.startedAt) || (started ? iso(began) : null),
    seenAt: (prev && prev.seenAt) || iso(began),
    waitingFrom: started ? (prev && prev.waitingFrom) || null : goesOn ? prev.waitingFrom : iso(began),
    lastLookAt: started ? (prev && prev.lastLookAt) || null : iso(began),
    line: '', slow: '', ended: false, recorded: Boolean(prev && prev.recorded),
  };
  const view = () => {
    const name = st.job;
    const suite = name === 'suite' && suiteFile ? readWaitRecord(suiteFile) : null;
    // Round 4 (r4 f8): the suite's record counts, for the live line and the saved time, only when it names this job (`out`,
    // the rule addWait uses); another job's record is `foreign`, and this job's own figures are used.
    const foreign = Boolean(suite && !(suite.out && suite.out === outOf(file)));
    const fromSuite = suite && !foreign ? Date.parse(suite.startedAt) : NaN;
    const start = Number.isFinite(fromSuite) ? fromSuite : Date.parse(st.startedAt);   // a known start, or NaN
    return { name, suite, foreign, start, since: Number.isFinite(start) ? start : Date.parse(st.seenAt), label: name ? `${name} (job ${st.id})` : `job ${st.id}` };
  };
  return {
    running(text, t) {
      const lines = [];
      if (!started && t - Date.parse(st.waitingFrom) >= STATUS_AFTER_MS) {
        const v = view();
        const args = { label: v.label, since: v.since, now: t, last: lastRun(key, v.name), file };
        st.line = waitingLine(args);
        st.slow = slowLine(args);
        lines.push(st.line, ...(st.slow ? [st.slow] : []));
      }
      if (!started) st.lastLookAt = iso(t);
      writeStatus(sfile, st, t);
      return lines;
    },
    ended(s) {
      const v = view();
      st.ended = true;
      if (!st.recorded && !v.foreign && key && v.name && s.exit === 0 && Number.isFinite(v.start)) {
        let end = v.name === 'suite' && v.suite && v.suite.doneAt ? Date.parse(v.suite.doneAt) : NaN;
        if (!Number.isFinite(end)) { try { end = fs.statSync(file).mtimeMs; } catch { end = NaN; } }
        if (Number.isFinite(end) && end > v.start) st.recorded = saveRun(key, v.name, { ms: Math.round(end - v.start), startedAt: iso(v.start), endedAt: iso(end), exit: 0, id: st.id });
      }
      writeStatus(sfile, st, began);
    },
  };
}

export async function waitJob(file, maxSeconds = 540, { stepMs = 2000, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), status = false, job = '', repo = '', started = false, everyMs = STATUS_AFTER_MS } = {}) {
  const id = path.basename(String(file)).replace(/\.output$/i, '');
  const began = now();
  // 2026-12-15 (owner, 1.5.0 item 41): with the status line (the command line), one call waits at most one minute, so the
  // line is new each minute; --started only notes the start and looks once.
  const until = began + (status ? Math.min(maxSeconds * 1000, started ? 0 : everyMs) : maxSeconds * 1000);
  // 2026-12-16 (Codex review PR 113, family 13): the suite's record is the task's own (--repo), never a printed path.
  const suiteFile = repo ? await taskRecordFile(repo) : '';
  const keep = status && jobState(file).state !== 'unknown' ? await openStatus(file, { job, repo, started, began, suiteFile }) : null;
  // 2026-12-15 (owner, 1.5.0 item 31): this wait, on the suite's record (at its end, so the suite's own end is written
  // first when the job ended). 2026-12-16: only a job named suite; any other job's wait is not the suite's.
  const record = () => { if (job === 'suite' && suiteFile) addWait(suiteFile, outOf(file), new Date(began).toISOString(), new Date(now()).toISOString()); };
  // 2026-12-16 (round 3): a wait reads no code and asks no run to stop; a suite run on changed code finds it itself at its
  // end (its own receipt: the tree at its start and the tree it reads at its end) and runs again (stale-run.mjs).
  for (;;) {
    const s = jobState(file);
    if (s.state === 'unknown') return { code: 2, lines: [`JOB UNKNOWN: ${file} does not exist; name the job's output file (…/tasks/<task id>.output)`] };
    if (s.state === 'ended') {
      record();
      if (keep) keep.ended(s);
      // 2026-12-20 (owner, 1.6.4 item 1): "only a short summary comes back (counts, first failures, log path)". A short output
      // is shown as it is; a longer one gives its totals, its first failing lines and a count of the rest, never a 40-line
      // tail. Which rule wins: this one over the 40-line tail (1.5.0) for an output longer than SHORT_LINES lines.
      const all = s.text.replace(/\s+$/, '').split(/\r?\n/);
      const shown = all.length <= SHORT_LINES ? all : shortSummary(s.text, { failed: s.exit !== 0 });
      return { code: 0, lines: [`JOB ENDED: ${id} exit ${s.exit} — full output: ${file}`, ...shown] };
    }
    if (now() >= until) {
      record();
      const shown = keep ? keep.running(s.text, now()) : [];
      return { code: 3, lines: [...shown, `JOB STILL RUNS: ${id} after ${status ? Math.round((until - began) / 1000) : maxSeconds} s — run this command again`] };
    }
    await sleep(stepMs);
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const valueOf = (flag) => { const i = args.indexOf(flag); return i === -1 ? null : args[i + 1] === undefined ? '' : args[i + 1]; };
  const flags = ['--max-seconds', '--job', '--repo'];
  const values = new Set(flags.map((f) => args.indexOf(f)).filter((i) => i !== -1).map((i) => i + 1));
  const maxText = valueOf('--max-seconds');
  const max = maxText === null ? 540 : maxText === '' ? NaN : Number(maxText);
  const job = valueOf('--job') ?? '';
  const repo = valueOf('--repo') ?? process.cwd();
  const file = args.find((a, i) => !a.startsWith('--') && !values.has(i));
  if (!file || !Number.isFinite(max) || max < 0 || (job && !JOB_NAME.test(job)) || (valueOf('--job') === '') || !repo) {
    console.log('usage: node wait-job.mjs "<output file>" [--job <name: a-z, 0-9, ->] [--repo <folder>] [--started] [--max-seconds N]');
    process.exitCode = 2;
  } else {
    // 2026-12-15 (owner, 1.5.0 item 41): the command line keeps the job's status line and its last time.
    // 2026-12-15 (owner, 1.5.0 item 46): not a top-level await, so this module has finished loading when a wait reads the
    // suite's code through evidence.mjs (which imports this module): a top-level await here would never settle.
    waitJob(file, max, { status: true, job, repo, started: args.includes('--started') }).then((r) => {
      console.log(r.lines.join('\n'));
      process.exitCode = r.code;
    });
  }
}
