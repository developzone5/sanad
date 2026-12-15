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
// record, <notes>/suite-wait.json, and prints `SUITE WAIT: <that file>` in its job's output (a round prints it as
// `  | SUITE WAIT: …`). Its shape:
//   { kind: 'sanad-suite-wait', spec: '<spec file>', startedAt, heldAt, doneAt, ok, exit, waitedFrom, waits: [{ from, to }] }
// times are ISO strings or null: startedAt when the suite run started (it may still wait for this PC's heavy-job lock),
// heldAt when it held this PC, doneAt when its result came; ok true/false and exit its exit code once done (null before).
// Each time the session waits on a job in the foreground (this command) and that job's output names the record, the wait
// is added to `waits` (from: when this command started, to: when it returned) and waitedFrom keeps the first one.
// suiteWaitedMs(record) is how long the session waited on the suite: the part of those waits inside [startedAt, doneAt].
// A new suite run starts a new record. A file that is not such a record is never written.
export const SUITE_WAIT_KIND = 'sanad-suite-wait';
export const SUITE_WAIT_NAME = 'suite-wait.json';
const MAX_WAITS = 200;
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * The wait record of a spec, or '' when the spec is not the task's full suite: only the plain case, the spec file Sanad
 * writes (auto-suite.json) or asks for (suite.json) in its own outputRoot folder, a folder named `evidence`, so the record
 * goes in the notes folder above it. Anything else: ''.
 */
export function suiteWaitFile(specArg, spec) {
  try {
    const base = path.basename(String(specArg || '')).toLowerCase();
    if (base !== 'auto-suite.json' && base !== 'suite.json') return '';
    const root = spec && typeof spec.outputRoot === 'string' ? spec.outputRoot : '';
    if (!root || !path.isAbsolute(root)) return '';
    const dir = path.resolve(root);
    if (path.basename(dir).toLowerCase() !== 'evidence' || !samePath(path.dirname(path.resolve(String(specArg))), dir)) return '';
    return path.join(path.dirname(dir), SUITE_WAIT_NAME);
  } catch { return ''; }
}

/** The wait record in `file`, or null when it is not one. */
export function readWaitRecord(file) {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    return r && typeof r === 'object' && !Array.isArray(r) && r.kind === SUITE_WAIT_KIND ? r : null;
  } catch { return null; }
}

/** Writes the whole record (a temporary name, then a rename). Never throws: a record never fails a check. */
export function writeWaitRecord(file, record) {
  const temp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(temp, JSON.stringify(record, null, 1) + '\n'); fs.renameSync(temp, file); return true; }
  catch { try { fs.unlinkSync(temp); } catch { /* gone */ } return false; }
}

/** Changes a record that is there (change(record) gives the new one); a file that is not a record is left as it is. */
export function updateWaitRecord(file, change) {
  const r = readWaitRecord(file);
  if (!r) return false;
  let next;
  try { next = change(r); } catch { return false; }
  return next && next.kind === SUITE_WAIT_KIND ? writeWaitRecord(file, next) : false;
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

// The record a job's output names (its last `SUITE WAIT: <file>` line), when it is a record; else ''.
const SUITE_LINE = /^(?:\s*\|\s)?SUITE WAIT: (.+?)\s*$/gm;
function suiteIn(text) {
  const all = [...String(text || '').matchAll(SUITE_LINE)];
  const file = all.length ? all[all.length - 1][1] : '';
  return file && path.basename(file) === SUITE_WAIT_NAME && readWaitRecord(file) ? file : '';
}
// Adds this command's wait to the record.
function addWait(file, from, to) {
  updateWaitRecord(file, (r) => ({ ...r, waitedFrom: r.waitedFrom || from, waits: [...(Array.isArray(r.waits) ? r.waits : []), { from, to }].slice(-MAX_WAITS) }));
}

// 2026-12-15 (owner, 1.5.0 item 41): the job's one status record for this wait call. `running` gives the WAITING (and
// SLOW) lines once the session has waited a minute and overwrites the job's status file; `ended` saves the job's time as
// its kind's last time (exit 0, start and end known). Every time is read from a record: the suite's own record, the start
// the session noted (--started), the first look, the output file's last write.
async function openStatus(file, { job, repo, started, began }) {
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
  const view = (text) => {
    const suiteFile = suiteIn(text);
    const suite = suiteFile ? readWaitRecord(suiteFile) : null;
    const name = st.job || (suite ? 'suite' : '');
    const fromSuite = name === 'suite' && suite ? Date.parse(suite.startedAt) : NaN;
    const start = Number.isFinite(fromSuite) ? fromSuite : Date.parse(st.startedAt);   // a known start, or NaN
    return { name, suite, start, since: Number.isFinite(start) ? start : Date.parse(st.seenAt), label: name ? `${name} (job ${st.id})` : `job ${st.id}` };
  };
  return {
    running(text, t) {
      const lines = [];
      if (!started && t - Date.parse(st.waitingFrom) >= STATUS_AFTER_MS) {
        const v = view(text);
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
      const v = view(s.text);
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
  const keep = status && jobState(file).state !== 'unknown' ? await openStatus(file, { job, repo, started, began }) : null;
  // 2026-12-15 (owner, 1.5.0 item 31): this wait, on the suite record the job's output names (at its end, so the suite's
  // own end is written first when the job ended).
  const record = (text) => { const suite = suiteIn(text); if (suite) addWait(suite, new Date(began).toISOString(), new Date(now()).toISOString()); };
  // 2026-12-15 (owner, 1.5.0 item 46): "a result from an older commit is never waited for and never counted". While the
  // suite still runs, this call reads the code the suite's run covers, at its start and every 15 s (stale-run.mjs
  // staleLook): other code asks that run to stop and start again on the new code (the run stops its own command), and
  // one STALE RUN line says so; this wait goes on with the new run. It kills no process itself.
  const staleLines = [];
  let lookedAt = -Infinity;
  const look = async (text) => {
    if (now() - lookedAt < STALE_LOOK_MS) return;
    lookedAt = now();
    const suite = suiteIn(text);
    if (!suite) return;
    try {
      const { staleLook } = await import('./stale-run.mjs');
      const { sourceTree } = await import('./evidence.mjs');
      const line = staleLook(suite, sourceTree);
      if (line) staleLines.push(line);
    } catch { /* a look never fails a wait */ }
  };
  for (;;) {
    const s = jobState(file);
    if (s.state === 'unknown') return { code: 2, lines: [`JOB UNKNOWN: ${file} does not exist; name the job's output file (…/tasks/<task id>.output)`] };
    if (s.state === 'ended') {
      record(s.text);
      if (keep) keep.ended(s);
      const tail = s.text.replace(/\s+$/, '').split(/\r?\n/).slice(-TAIL_LINES);
      return { code: 0, lines: [...staleLines, `JOB ENDED: ${id} exit ${s.exit} — full output: ${file}`, ...tail] };
    }
    await look(s.text);
    if (now() >= until) {
      record(s.text);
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
