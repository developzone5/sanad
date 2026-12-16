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
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { STATUS_AFTER_MS, CONTINUE_MS, JOB_NAME, jobKey, statusFile, readStatus, writeStatus, lastRun, saveRun, repoKeyOf, waitingLine, slowLine } from './wait-status.mjs';

const END = /\[exited with code (-?\d+)\]\s*$/;
const TAIL_LINES = 40;
const STALE_LOOK_MS = 15000;   // 2026-12-15 (owner, 1.5.0 item 46): how often a wait reads the suite's code again (stale-run.mjs LOOK_MS)

export function jobState(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { state: 'unknown' }; }
  const m = END.exec(text);
  return m ? { state: 'ended', exit: Number(m[1]), text } : { state: 'running', text };
}

// 2026-12-15 (owner, 1.5.0 item 31): "The full test suite ran five times on this PR and nobody knows how long the session
// waited for it. Rule: the full suite runs in the background ... while the session goes on with the next step ... The task
// report shows how long the session waited on it." The task's full suite (evidence.mjs with the suite's spec) keeps one
// record, <notes>/suite-wait.json, and prints `SUITE WAIT: <that file>` in its job's output once it wrote it (a line for
// the reader only: no tool reads it, 2026-12-16 below). Its shape:
//   { kind: 'sanad-suite-wait', job, runId, spec: '<spec file>', startedAt, heldAt, doneAt, ok, exit, waitedFrom,
//     waits: [{ from, to }], restarts, stale, run, restart }
// times are ISO strings or null: startedAt when the suite run started (it may still wait for this PC's heavy-job lock),
// heldAt when it held this PC, doneAt when its result came; ok true/false and exit its exit code once done (null before).
// Each time the session waits on the suite in the foreground (this command, --job suite) the wait is added to `waits`
// (from: when this command started, to: when it returned) and waitedFrom keeps the first one.
// suiteWaitedMs(record) is how long the session waited on the suite: the part of those waits inside [startedAt, doneAt].
// A new suite run starts a new record. A file that is not such a record is never written.
export const SUITE_WAIT_KIND = 'sanad-suite-wait';
export const SUITE_WAIT_NAME = 'suite-wait.json';
const MAX_WAITS = 200;

// 2026-12-16 (Codex review PR 113, family 13: C15-C19, D5, D8, D9). The record was found from the spec file's name
// (auto-suite.json or suite.json) and, by the waiter, from a `SUITE WAIT: <file>` line any job printed: the suite Sanad
// writes as auto-tests-<side>.json (one spec for both) kept none, a round's chained step printed its line only at its end,
// a printed path could name any file, a refused spec still wrote a record beside it (inside the repository), and a
// second suite rewrote the record before it held this PC. The rule now: the suite is found from the task. A run is the
// task's full suite when its command and folder are the task's suite command (sanad.mjs ranSuite, as the gate reads its
// receipt), whatever its spec file is called; its record is <notes>/suite-wait.json of the task (notes-dir.mjs taskDirOf),
// never at a path inside a work tree. Only the evidence run that holds this PC writes it (suiteRecorder), once the check
// accepted its spec, and each later write only while the record names that run (runId). The waiter reads the same file
// through the task (--repo), never a printed line. Anything not sure: no record, and nothing is written.

/** `git rev-parse --show-toplevel` of `dir`, or '' (not in a work tree, or git cannot tell). */
function workTreeOf(dir) {
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k) || /^GIT_CONFIG_(?:GLOBAL|NOSYSTEM)$/i.test(k)));
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return ''; }
}

/** The task's record file for the work tree `repo`: <notes>/suite-wait.json, or '' (no task, or its notes folder is not sure). */
export async function taskRecordFile(repo) {
  try {
    if (!repo || !fs.existsSync(repo)) return '';
    const { taskDirOf } = await import('./notes-dir.mjs');
    const notes = taskDirOf(repo);
    if (!notes || !path.isAbsolute(notes) || !fs.statSync(notes).isDirectory()) return '';
    if (workTreeOf(notes)) return '';   // never inside a work tree (D5)
    return path.join(notes, SUITE_WAIT_NAME);
  } catch { return ''; }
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
    const top = workTreeOf(cwd);
    if (!top) return '';
    const file = await taskRecordFile(top);
    if (!file) return '';
    const { readTask } = await import('./notes-dir.mjs');
    const task = readTask(path.dirname(file));
    if (!task) return '';
    let mark = '';
    try { mark = execFileSync('git', ['config', '--local', '--get', 'sanad.suite'], { cwd: top, encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { mark = ''; }
    mark = mark || (typeof task.suite === 'string' ? task.suite : '');
    if (!mark) return '';
    // Loaded here only: sanad.mjs imports evidence.mjs, which imports this file.
    const { ranSuite } = await import('./sanad.mjs');
    return ranSuite({ executable, args, cwd: fs.realpathSync.native(cwd) }, mark, top, task) ? file : '';
  } catch { return ''; }
}

/** The wait record in `file`, or null when it is not one. */
export function readWaitRecord(file) {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    return r && typeof r === 'object' && !Array.isArray(r) && r.kind === SUITE_WAIT_KIND ? r : null;
  } catch { return null; }
}

// 2026-12-16 (Codex review PR 113, family 13, C17): the run and the waiter both read, change and write the record; with no
// lock one could write over the other's change (the run's end lost under a wait). Each change holds <file>.lock (a
// folder) for its read and write. A lock not freed in 10 s is a dead writer's and is taken over; one that cannot be had
// in 3 s writes nothing (a record never fails a check).
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function underLock(file, act) {
  const lock = `${file}.lock`;
  const end = Date.now() + 3000;
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(e.code)) return false;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.rmSync(lock, { recursive: true, force: true }); continue; } } catch { /* gone: try again */ }
      if (Date.now() > end) return false;
      pause(20);
    }
  }
  try { return act(); } finally { try { fs.rmdirSync(lock); } catch { /* taken over */ } }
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

/**
 * The record of one evidence job (evidence.mjs CLI): { use(file), onHeld(), onAccepted({ runId, held }), done(fields) }.
 * use: the record file of the run about to start (suiteRecordFile; '' for none). onHeld: this PC is held (the time is kept
 * here, not written). onAccepted: the check accepted the run and started it; only a run that holds this PC (`held`)
 * writes, a new record of its own (its restarts and waits kept when the record is this job's own from an earlier run).
 * done: the end, written only while the record names this job's last run. Each returns whether it wrote.
 */
export function suiteRecorder({ spec = '' } = {}) {
  const job = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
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
        const own = Boolean(prev && prev.job === job);
        return writeWhole(file, { kind: SUITE_WAIT_KIND, job, runId: id, spec: String(spec).replace(/\\/g, '/'), startedAt, heldAt: heldAt || new Date().toISOString(),
          doneAt: null, ok: null, exit: null, waitedFrom: own ? prev.waitedFrom || null : null, waits: own && Array.isArray(prev.waits) ? prev.waits : [],
          restarts: own ? Number(prev.restarts) || 0 : 0, stale: own && Array.isArray(prev.stale) ? prev.stale : [], run: null, restart: null });
      }) === true;
      if (wrote) runId = id;
      return wrote;
    },
    done(fields = {}) {
      if (!file || !runId) return false;
      return updateWaitRecord(file, (r) => (r.job === job && r.runId === runId ? { ...r, ...fields, doneAt: new Date().toISOString() } : null));
    },
  };
}

/** How long, in ms, the session waited on the suite in the foreground (the waits inside [startedAt, doneAt]). */
export function suiteWaitedMs(record) {
  if (!record || record.kind !== SUITE_WAIT_KIND) return 0;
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

// Adds this command's wait to the record.
function addWait(file, from, to) {
  updateWaitRecord(file, (r) => ({ ...r, waitedFrom: r.waitedFrom || from, waits: [...(Array.isArray(r.waits) ? r.waits : []), { from, to }].slice(-MAX_WAITS) }));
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
    const fromSuite = name === 'suite' && suite ? Date.parse(suite.startedAt) : NaN;
    const start = Number.isFinite(fromSuite) ? fromSuite : Date.parse(st.startedAt);   // a known start, or NaN
    return { name, suite, start, since: Number.isFinite(start) ? start : Date.parse(st.seenAt), label: name ? `${name} (job ${st.id})` : `job ${st.id}` };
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
      if (!st.recorded && key && v.name && s.exit === 0 && Number.isFinite(v.start)) {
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
  const record = () => { if (job === 'suite' && suiteFile) addWait(suiteFile, new Date(began).toISOString(), new Date(now()).toISOString()); };
  // 2026-12-15 (owner, 1.5.0 item 46): "a result from an older commit is never waited for and never counted". While the
  // suite still runs, this call reads the code the suite's run covers, at its start and every 15 s (stale-run.mjs
  // staleLook): other code asks that run to stop and start again on the new code (the run stops its own command), and
  // one STALE RUN line says so; this wait goes on with the new run. It kills no process itself.
  const staleLines = [];
  let lookedAt = -Infinity;
  // 2026-12-16 (Codex review PR 113, family 13, D9): the task's record is read whatever job this is (a round runs the suite
  // as a chained step and prints its lines only at its end); the run checks a request names its own run before it stops.
  const look = async () => {
    if (now() - lookedAt < STALE_LOOK_MS) return;
    lookedAt = now();
    if (!suiteFile) return;
    try {
      const { staleLook } = await import('./stale-run.mjs');
      const { sourceTree } = await import('./evidence.mjs');
      const line = staleLook(suiteFile, sourceTree);
      if (line) staleLines.push(line);
    } catch { /* a look never fails a wait */ }
  };
  for (;;) {
    const s = jobState(file);
    if (s.state === 'unknown') return { code: 2, lines: [`JOB UNKNOWN: ${file} does not exist; name the job's output file (…/tasks/<task id>.output)`] };
    if (s.state === 'ended') {
      record();
      if (keep) keep.ended(s);
      const tail = s.text.replace(/\s+$/, '').split(/\r?\n/).slice(-TAIL_LINES);
      return { code: 0, lines: [...staleLines, `JOB ENDED: ${id} exit ${s.exit} — full output: ${file}`, ...tail] };
    }
    await look();
    if (now() >= until) {
      record();
      const shown = keep ? keep.running(s.text, now()) : [];
      return { code: 3, lines: [...staleLines, ...shown, `JOB STILL RUNS: ${id} after ${status ? Math.round((until - began) / 1000) : maxSeconds} s — run this command again`] };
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
