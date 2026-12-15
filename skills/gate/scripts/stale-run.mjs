// stale-run.mjs — a background suite run on code that has changed since it started is stopped and run again on the new
// code; its old result is never waited for and never counted.
//
// 2026-12-15 (owner, 1.5.0 item 46): "A run on old code is waited for. On a real task the code changed while a full run
// was going; Sanad waited five minutes for that run's result, which no longer meant anything, and then ran again. Rule:
// every background run is recorded with the commit it runs on. When the code that run covers changes, the tool stops that
// run by its own process id and starts the needed run on the new commit; a result from an older commit is never waited
// for and never counted. Only runs Sanad started itself are stopped."
//
// The background run is the task's full suite (item 31): `evidence.mjs --spec <notes>/evidence/auto-suite.json`, started
// by the session in the background, with its wait record <notes>/suite-wait.json (wait-job.mjs). How it works:
//   - the record: once the run has bound its code and started its command, evidence.mjs writes `run` into the wait
//     record: { runId (the receipt's own id), pid (evidence.mjs), child (the command it started), toplevel, commit (HEAD),
//     tree (the code the run covers: tracked and untracked files, not ignored ones; the receipt's treeBefore), at };
//   - the waiter: each wait-job.mjs call on that job (and every 15 s inside one) reads the folder's code now. The plain
//     certain case: the tree is the run's tree, nothing to do. Anything else (another tree, or a tree that cannot be
//     read: not sure is changed) writes `restart: { runId, tree, at }` into the record and prints one STALE RUN line. The
//     waiter stops nothing itself and kills no process;
//   - the run: evidence.mjs looks at its record every second while its command runs. A restart that names its own runId
//     makes it read the code itself; a tree other than its own (or none) stops its command by the process id it holds
//     (the child it spawned, so only a run Sanad started itself is ever stopped: evidence.mjs's own stopTree, `taskkill
//     /PID <pid> /T /F` on Windows; on macOS and Linux the processes under that child first, stopUnder), and the same
//     tree clears the request. A change that only its own last look finds
//     (the code changed near the end) counts the same;
//   - such a run's receipt (check-*/metadata.json) is written with status "stale": no reader takes it as passed or
//     failed, and no CHECK_COMPLETED line is printed for it. The run then starts again on the code as it is now, in the
//     same job, so the waiter's next call already waits on the new run, and the job's one receipt is the new run's;
//   - after MAX_RESTARTS restarts the code is still moving: the job ends with "STALE RUN: …; no result is counted", no
//     receipt and exit 3 (hooks/lib/transcript-scan.js: no credit and no failed run, as a run that never started).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { readWaitRecord, updateWaitRecord } from './wait-job.mjs';

export const STALE_KIND = 'stale';
export const MAX_RESTARTS = 3;
export const POLL_MS = 1000;           // how often a running suite reads its record for a stop request
export const LOOK_MS = 15000;          // how often a wait call reads the code again
export const NO_RESULT = '; no result is counted';
export const STALE_REASON = 'Stale: the code changed while the command was running; it was stopped and runs again on the new code.';
// evidence.mjs's own reason when its last look finds other code than its first one.
export const SOURCE_CHANGED = 'Verified source changed while the command was running.';

const fwd = (p) => String(p).replace(/\\/g, '/');
const short = (s) => (s ? String(s).slice(0, 10) : 'unknown');
const iso = () => new Date().toISOString();
function git(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync('git', args, { cwd, env: { ...env, GIT_OPTIONAL_LOCKS: '0' }, encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}
/** The commit HEAD names in `top`, or '' (no commit yet, or no repository). */
export function commitOf(top) { try { return git(top, ['rev-parse', '--verify', '-q', 'HEAD']); } catch { return ''; } }

/**
 * The two hooks evidence.mjs's runChecked takes for a suite run (functions, so never from a JSON spec): onRun records the
 * started run in the wait record; stopWhen(runId) answers '' (go on) or why the run must stop. `treeOf(top)` reads the
 * code now (evidence.mjs sourceTree). `last` is the run last recorded.
 */
export function staleWatch(waitFile, treeOf) {
  const watch = {
    last: null,
    onRun({ runId, toplevel, tree, child }) {
      watch.last = { runId, toplevel, tree, child: Number.isInteger(child) ? child : null, commit: commitOf(toplevel) };
      updateWaitRecord(waitFile, (r) => ({ ...r, run: { runId, pid: process.pid, child: watch.last.child, toplevel: fwd(toplevel), commit: watch.last.commit, tree, at: iso() }, restart: null }));
    },
    // The run stopped for changed code: its command's process id and the ones under it, and its lock file (evidence.mjs).
    stopped: null,
    onStop(info) { if (info && watch.last && info.runId === watch.last.runId) watch.stopped = info; },
    stopWhen(runId) {
      const mine = watch.last;
      if (!mine || mine.runId !== runId) return '';
      const r = readWaitRecord(waitFile);
      if (!r || !r.restart || r.restart.runId !== runId) return '';
      let now = null;
      try { now = treeOf(mine.toplevel); } catch { now = null; }
      if (now && now === mine.tree) { updateWaitRecord(waitFile, (x) => ({ ...x, restart: null })); return ''; }
      return `tree ${short(mine.tree)} → ${short(now)}`;
    },
  };
  return watch;
}

/**
 * Stops the processes under `pid` (its children, their children, …), not `pid` itself, on macOS and Linux: `ps` lists
 * every process with its parent, read once, so only processes that descend from the command this run spawned are named.
 * Windows: nothing here (taskkill /T stops the whole tree). Never throws.
 */
export function stopUnder(pid, { platform = process.platform, list } = {}) {
  if (platform === 'win32' || !Number.isInteger(pid) || pid <= 0) return [];
  let text = '';
  try { text = list !== undefined ? String(list) : execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return []; }
  const kids = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    const [child, parent] = [Number(m[1]), Number(m[2])];
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push(child);
  }
  const under = [];
  const seen = new Set([pid]);
  for (let at = [pid]; at.length;) {
    const next = [];
    for (const p of at) for (const c of kids.get(p) || []) if (!seen.has(c)) { seen.add(c); under.push(c); next.push(c); }
    at = next;
  }
  for (const p of under.slice().reverse()) { try { process.kill(p, 'SIGTERM'); } catch { /* gone already */ } }
  return under;
}

/** Is this result a run on code that changed under it (stopped by a request, or found by its own last look)? */
export function isStale(result) {
  return Boolean(result && result.status === STALE_KIND);
}

// 2026-12-15 (owner, 1.5.0 item 46, the addition): "when the tool stops a run, it also removes what that run left behind
// (its working copy, its temp files, its locks) before the next run starts, so a new run never fails on a leftover of a
// stopped one. Test: a run started right after a stopped one passes with no manual cleanup."
// What a run of the task's full suite leaves behind, and only what this tool itself made for that run, is removed:
//   - its processes: the command it started and every process under it (named when it was stopped) are stopped for good
//     (SIGKILL on macOS and Linux, taskkill /T /F on Windows) and waited for, so no file or port is still held;
//   - its temp files: each run gets a temp folder of its own (runTemp; TMPDIR, TEMP and TMP name it), removed whole;
//   - its locks: its check lock (check-locks/<runId>.json) if it is still there; this PC's heavy-job lock is already let go
//     when runCommand returns.
// Its working copy: the suite runs in the task's own folder, never in a copy, so there is none to remove; files a stopped
// run wrote inside the repository are left alone (simple and safe: they cannot be told from the owner's own edits).
export const RUN_TEMP_PREFIX = 'sanad-run-';
const LEFT_WAIT_MS = 5000;
const aliveNow = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** A fresh temp folder for one run, in this process's temp folder; '' when none can be made (the run then uses that one). */
export function runTempDir() {
  try { return fs.mkdtempSync(path.join(os.tmpdir(), RUN_TEMP_PREFIX)); } catch { return ''; }
}

/**
 * Removes what a run left behind: { stopped: { child, under, lockFile } | null, temp }. Never throws; returns what it did,
 * { killed: [pid], left: [pid still there], temp: 'removed' | 'kept' | '', lock: 'removed' | '' }.
 */
export async function removeLeftovers({ stopped = null, temp = '', platform = process.platform, alive = aliveNow } = {}) {
  const out = { killed: [], left: [], temp: '', lock: '' };
  const pids = stopped ? [Number(stopped.child), ...(Array.isArray(stopped.under) ? stopped.under.map(Number) : [])].filter((p) => Number.isInteger(p) && p > 0 && p !== process.pid) : [];
  for (const p of pids) {
    if (!alive(p)) continue;
    out.killed.push(p);
    if (platform === 'win32') { try { spawnSync('taskkill.exe', ['/PID', String(p), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch { /* gone */ } }
    else { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
  }
  const end = Date.now() + LEFT_WAIT_MS;
  while (pids.some((p) => alive(p)) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  out.left = pids.filter((p) => alive(p));
  if (stopped && stopped.lockFile) {
    try { if (fs.existsSync(stopped.lockFile)) { fs.rmSync(stopped.lockFile, { force: true }); out.lock = 'removed'; } } catch { /* it expires on its own */ }
  }
  if (temp && path.basename(temp).startsWith(RUN_TEMP_PREFIX)) {
    try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* checked below */ }
    out.temp = fs.existsSync(temp) ? 'kept' : 'removed';
  }
  return out;
}

const leftLine = (id, left) => `LEFTOVERS: run ${id} — ${left.killed.length ? `${left.killed.length} of its processes stopped for good` : 'no process of it was left'}${left.left.length ? ` (${left.left.length} still there: ${left.left.join(', ')})` : ''}; its temp folder ${left.temp === 'kept' ? 'could not be removed whole (the next run gets a new one)' : 'removed'}; ${left.lock ? 'its lock removed' : 'no lock of it was left'}`;

/**
 * Runs the suite (`run`: runCommand) until a run ends on the code it started on. Each stale run is kept in the record
 * (`stale`, `restarts`) and said in one line; after MAX_RESTARTS restarts the last stale result comes back (the caller
 * prints the NO_RESULT line and no receipt). Without a wait record (not the task's full suite) it is one plain run.
 */
export async function runFresh(run, spec, { waitFile, treeOf, say = () => {} }) {
  if (!waitFile || typeof treeOf !== 'function') return run(spec);
  const watch = staleWatch(waitFile, treeOf);
  for (let n = 0; ; n++) {
    watch.last = null; watch.stopped = null;
    const temp = runTempDir();
    const result = await run({ ...spec, onRun: watch.onRun, stopWhen: watch.stopWhen, onStop: watch.onStop, ...(temp ? { runTemp: temp } : {}) });
    // Its own temp folder goes after every run; a stopped run's processes and lock go too, before the next run starts.
    const left = await removeLeftovers({ stopped: isStale(result) ? watch.stopped : null, temp });
    if (!isStale(result)) return result;
    say(leftLine(String(result.runId || '').slice(0, 8), left));
    const was = watch.last || {};
    const now = (result.source && result.source.treeAfter) || null;
    updateWaitRecord(waitFile, (r) => ({ ...r, run: null, restart: null, restarts: (Number(r.restarts) || 0) + 1,
      stale: [...(Array.isArray(r.stale) ? r.stale : []), { runId: result.runId, commit: was.commit || '', tree: was.tree || null, child: was.child ?? null, at: iso() }].slice(-20) }));
    const id = String(result.runId || '').slice(0, 8);
    if (n >= MAX_RESTARTS) {
      say(`STALE RUN: the code changed again while run ${id} was going (${n + 1} runs in a row on moving code); it was stopped${NO_RESULT}`);
      return result;
    }
    const top = was.toplevel || (result.source && result.source.toplevel) || '';
    say(`STALE RUN: the code changed while run ${id} was going (tree ${short(was.tree)} → ${short(now)}); its process ${was.child ?? '?'} was stopped and its result is not counted; it starts again on the new code (commit ${short(top ? commitOf(top) : '')})`);
  }
}

/**
 * The waiter's look (wait-job.mjs): for the suite record `file` of a run still going, the code of its folder now. The same
 * tree: null. Another tree, or none (not sure is changed): the restart request is written once for that run and its one
 * line comes back. `treeOf(top)` reads the code (evidence.mjs sourceTree).
 */
export function staleLook(file, treeOf) {
  const r = readWaitRecord(file);
  const run = r && !r.doneAt && r.run && typeof r.run === 'object' ? r.run : null;
  if (!run || typeof run.runId !== 'string' || typeof run.tree !== 'string' || typeof run.toplevel !== 'string' || !run.toplevel) return null;
  if (r.restart && r.restart.runId === run.runId) return null;          // asked already: the run answers it
  let now = null;
  try { if (fs.existsSync(run.toplevel)) now = treeOf(path.resolve(run.toplevel)); } catch { now = null; }
  if (now && now === run.tree) return null;
  updateWaitRecord(file, (x) => (x.run && x.run.runId === run.runId ? { ...x, restart: { runId: run.runId, tree: now, at: iso() } } : x));
  return `STALE RUN: suite run ${run.runId.slice(0, 8)} (process ${run.pid}) covers commit ${short(run.commit)}, tree ${short(run.tree)}; the code is now ${now ? `tree ${short(now)}` : 'unreadable, so taken as changed'}. It is stopped and started again on the new code by the tool; its old result is never counted. This wait goes on with the new run.`;
}
