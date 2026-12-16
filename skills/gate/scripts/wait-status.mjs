// wait-status.mjs — the one status line of a foreground wait on a background job, and the saved time of each job's
// last run.
//
// 2026-12-15 (owner, 1.5.0 item 41): "The owner cannot tell waiting from stuck. Rule: whenever the session waits on a
// background job for more than one minute, one status line says what it waits for, since when, and how long that job
// took last time. It updates in place, not as new lines. A job that passes twice its last time is named as "slow" with
// the one command to look at it. Nothing is stopped by this rule."
//
// wait-job.mjs uses this. Every time comes from a saved record, never from a job's text:
//   - since when: the full suite's own record (suite-wait.json, startedAt), else the start the session noted right after
//     it started the job (`wait-job.mjs <output file> --job <name> --started`), else the first time the session looked
//     at the job;
//   - how long it took last time: <state>/job-times/<repository key>.json, one entry per job name (suite, round, …),
//     written when wait-job sees a job of that name end with exit 0 and both its start and its end are known (the
//     suite's doneAt, else the time the host last wrote the job's output file). A run that failed is not kept: it may
//     have stopped early, so its time is not the job's time. No entry: "no earlier run of this job".
//   - the one status line: <state>/job-wait/<hash of the output file>.json, one small file per job, overwritten by each
//     wait call (its `line` and `slow` are the newest), so the line is replaced, never added to.
// Nothing here stops, kills or holds a job: it reads files and writes these two records. A record never fails a wait.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const STATUS_AFTER_MS = 60000;      // the line shows once the session has waited one minute
export const CONTINUE_MS = 15000;          // a wait call that starts this soon after the last one goes on the same wait
export const STATUS_KIND = 'sanad-job-wait';
export const TIMES_KIND = 'sanad-job-times';
export const JOB_NAME = /^[a-z][a-z0-9-]{0,39}$/;
const KEEP_MS = 7 * 24 * 3600 * 1000;      // a status file of a job nobody looked at for a week is removed

const stateDir = () => process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
const fwd = (p) => String(p).replace(/\\/g, '/');
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

/** The output file as one key: its real path, forward slashes; Windows folders ignore case. */
export function jobKey(outputFile) {
  let f = path.resolve(String(outputFile));
  try { f = fs.realpathSync.native(f); } catch { /* keep */ }
  f = fwd(f);
  return process.platform === 'win32' ? f.toLowerCase() : f;
}

const readJson = (file, kind) => {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    return r && typeof r === 'object' && !Array.isArray(r) && r.kind === kind ? r : null;
  } catch { return null; }
};
function writeJson(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(value, null, 1) + '\n');
    fs.renameSync(temp, file);
    return true;
  } catch { try { fs.unlinkSync(temp); } catch { /* gone */ } return false; }
}

/** The one status file of a job (its output file names it). */
export const statusFile = (outputFile) => path.join(stateDir(), 'job-wait', `${hash(jobKey(outputFile))}.json`);
export const readStatus = (file) => readJson(file, STATUS_KIND);
/** Overwrites the job's status file (the line is replaced, never added to); old files of other jobs go. */
export function writeStatus(file, status, now = Date.now()) {
  const ok = writeJson(file, { ...status, kind: STATUS_KIND });
  try {
    const dir = path.dirname(file);
    for (const name of fs.readdirSync(dir)) {
      const other = path.join(dir, name);
      if (other !== file && name.endsWith('.json') && now - fs.statSync(other).mtimeMs > KEEP_MS) fs.unlinkSync(other);
    }
  } catch { /* another wait cleans up */ }
  return ok;
}

/** The saved times of one repository's jobs. */
export const timesFile = (key) => path.join(stateDir(), 'job-times', `${key}.json`);
/** The last finished run of `job` in the repository (`{ ms, startedAt, endedAt, exit, id }`), or null. */
export function lastRun(key, job) {
  if (!key || !job) return null;
  const r = readJson(timesFile(key), TIMES_KIND);
  const e = r && r.jobs && typeof r.jobs === 'object' ? r.jobs[job] : null;
  return e && Number.isFinite(e.ms) && e.ms > 0 ? e : null;
}
/**
 * Saves the run as the job's last run in the repository.
 * 2026-12-16 (Codex review PR 113, family 15, C23): a wait call that read an older job's end after a newer one had been
 * saved overwrote the newer time. The saved run is the one with the later endedAt: a run whose end is not later than the
 * saved one's, or whose end cannot be read, is not kept (false). A saved entry with no readable end is replaced.
 * 2026-12-16 (family 15, round 2, C99): two saves at once both read the same entry, and the older could write last. The
 * read, the compare and the write hold <file>.lock (a folder); one that cannot have it in 3 s writes nothing (false). A
 * lock this save did not make is never removed (as wait-job.mjs's record lock).
 */
export function saveRun(key, job, run) {
  if (!key || !job || !(run && Number.isFinite(run.ms) && run.ms > 0)) return false;
  const ended = Date.parse(run.endedAt);
  if (!Number.isFinite(ended)) return false;
  const file = timesFile(key), lock = `${file}.lock`, until = Date.now() + 3000;
  for (;;) {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.mkdirSync(lock); break; } catch (e) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(e.code) || Date.now() > until) return false;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    const r = readJson(file, TIMES_KIND) || { kind: TIMES_KIND, jobs: {} };
    const jobs = r.jobs && typeof r.jobs === 'object' && !Array.isArray(r.jobs) ? r.jobs : {};
    const saved = jobs[job] && typeof jobs[job] === 'object' ? Date.parse(jobs[job].endedAt) : NaN;
    if (Number.isFinite(saved) && saved >= ended) return false;
    return writeJson(file, { ...r, kind: TIMES_KIND, jobs: { ...jobs, [job]: run } });
  } finally { try { fs.rmdirSync(lock); } catch { /* gone */ } }
}

/** The repository's key (one per clone, project.mjs), or '' when the folder is not a git repository. */
export async function repoKeyOf(repo) {
  if (!repo) return '';
  try { const { repoKey } = await import('./project.mjs'); return repoKey(repo).key; } catch { return ''; }
}

/** A length of time in plain words: seconds under one minute, else whole minutes. */
export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
}
/** Time gone so far, in plain words: whole minutes gone (1 min 38 s is "1 min"). */
export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min`;
}
const clock = (ms) => `${new Date(ms).toISOString().slice(11, 16)} UTC`;

/** The one command that shows the job's state: the last 40 lines of its output, in Bash form (also on Windows). */
export function lookCommand(outputFile) {
  const f = fwd(outputFile);
  return `tail -n 40 ${/^[\w@%+=:,./-]+$/.test(f) ? f : `'${f.replace(/'/g, `'\\''`)}'`}`;
}

/** The status line: what it waits for, since when, how long so far, and how long the job took last time. */
export function waitingLine({ label, since, now, last }) {
  return `WAITING: ${label} since ${clock(since)}, ${elapsed(now - since)} so far; ${last ? `last time it took ${duration(last.ms)}` : 'no earlier run of this job'}`;
}
/** The slow line once the job has run twice its last time, or ''. It names the job and the one command to look at it. */
export function slowLine({ label, since, now, last, file }) {
  if (!last || !(last.ms > 0) || now - since < 2 * last.ms) return '';
  return `SLOW: ${label} has run ${elapsed(now - since)}, twice its last ${duration(last.ms)} — look at it with: ${lookCommand(file)}`;
}
