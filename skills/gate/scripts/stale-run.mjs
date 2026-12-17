// stale-run.mjs — a background suite run on code that has changed since it started is stopped and run again on the new
// code; its old result is never waited for and never counted.
//
// 2026-12-15 (owner, 1.5.0 item 46): "A run on old code is waited for. On a real task the code changed while a full run
// was going; Sanad waited five minutes for that run's result, which no longer meant anything, and then ran again. Rule:
// every background run is recorded with the commit it runs on. When the code that run covers changes, the tool stops that
// run by its own process id and starts the needed run on the new commit; a result from an older commit is never waited
// for and never counted. Only runs Sanad started itself are stopped."
//
// 2026-12-16 (Codex review PR 113, family 4, round 3; owner: "a restart happens only from Sanad's own record of the run:
// its run id, the tree at start, and a tree read by Sanad at the end. In any doubt the run counts as failed, never
// passed"). The background run is the task's full suite (item 31). evidence.mjs alone decides, from the run's own receipt:
//   - stale: the suite's command ended on its own with exit 0 (no timeout, cancel, log bound or start error), every process
//     of it is taken as ended, and Sanad read the tree at its start and again at its end, and they differ;
//   - anything else is the plain result: a failure stays failed, and a tree that could not be read at the end fails;
//   - a stale receipt (check-*/metadata.json, status "stale") is never passed or failed and gets no CHECK_COMPLETED line;
//     the run starts again on the code as it is now, in the same job, with one STALE RUN line;
//   - after MAX_RESTARTS restarts the code is still moving: the job ends with "STALE RUN: …; no result is counted", no
//     receipt and exit 3 (hooks/lib/transcript-scan.js: no credit and no failed run, as a run that never started).
// No waiter asks a run to stop, and no record decides anything (round 3): a run on changed code runs to its end.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const STALE_KIND = 'stale';
export const MAX_RESTARTS = 3;
export const NO_RESULT = '; no result is counted';
// evidence.mjs's own reason when its last look finds other code than its first one.
export const SOURCE_CHANGED = 'Verified source changed while the command was running.';

const short = (s) => (s ? String(s).slice(0, 10) : 'unknown');

/** Is this result a run on code that changed under it (its own receipt: the trees at its start and end differ)? */
export function isStale(result) {
  return Boolean(result && result.status === STALE_KIND);
}

// 2026-12-15 (owner, 1.5.0 item 46, the addition): "when the tool stops a run, it also removes what that run left behind
// (its working copy, its temp files, its locks) before the next run starts, so a new run never fails on a leftover of a
// stopped one. Test: a run started right after a stopped one passes with no manual cleanup."
// What a run of the task's full suite leaves behind, and only what this tool itself made for that run, is removed:
//   - its processes: a stale run is one whose processes evidence.mjs took as ended; one that may have left a process
//     alive is never stale (it fails and keeps the PC locked by a kept lock); nothing here stops a process;
//   - its temp files: each run gets a temp folder of its own (runTemp; TMPDIR, TEMP and TMP name it), removed whole;
//   - its locks: evidence.mjs removes its check lock itself before it returns.
// Its working copy: the suite runs in the task's own folder, never in a copy, so there is none to remove; files a run
// wrote inside the repository are left alone (simple and safe: they cannot be told from the owner's own edits).
export const RUN_TEMP_PREFIX = 'sanad-run-';

/** A fresh temp folder for one run, in this process's temp folder; '' when none can be made (the run then uses that one). */
export function runTempDir() {
  try { return fs.mkdtempSync(path.join(os.tmpdir(), RUN_TEMP_PREFIX)); } catch { return ''; }
}

/** Removes the run's own temp folder: { temp: 'removed' | 'kept' | '' }. Never throws and never stops a process. */
export async function removeLeftovers({ temp = '' } = {}) {
  const out = { temp: '' };
  if (temp && path.basename(temp).startsWith(RUN_TEMP_PREFIX)) {
    try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* checked below */ }
    out.temp = fs.existsSync(temp) ? 'kept' : 'removed';
  }
  return out;
}

// What was confirmed and what cannot be seen; never "gone" (family 11). Windows (2026-12-17, owner, item 1 after 1.6.0): the
// run's job box (win-job.mjs) ended every process the run started when its command ended.
const leftLine = (id, left) => `LEFTOVERS: run ${id} — its command ended on its own (${process.platform === 'win32' ? 'its job box ended every process it started' : 'its process group is empty; a process moved out of that group cannot be seen'}); its temp folder ${left.temp === 'kept' ? 'could not be removed whole (the next run gets a new one)' : 'removed'}`;

/**
 * Runs `run` (runCommand) until a run is not stale, each run with a temp folder of its own (runTemp). Each stale run is
 * said in one line; after MAX_RESTARTS restarts the last stale result comes back (the caller prints no receipt).
 */
export async function runFresh(run, spec, { say = () => {} } = {}) {
  for (let n = 0; ; n++) {
    const temp = runTempDir();
    const result = await run({ ...spec, ...(temp ? { runTemp: temp } : {}) });
    const left = await removeLeftovers({ temp });   // its own temp folder goes after every run
    if (!isStale(result) || result.leftAlive) return result;
    const id = String(result.runId || '').slice(0, 8), src = result.source || {};
    say(leftLine(id, left));
    if (n >= MAX_RESTARTS) {
      say(`STALE RUN: the code changed again while run ${id} was going (${n + 1} runs in a row on moving code)${NO_RESULT}`);
      return result;
    }
    say(`STALE RUN: the code changed while run ${id} was going (tree ${short(src.treeBefore)} → ${short(src.treeAfter)}); its result is not counted; it starts again on the new code`);
  }
}
