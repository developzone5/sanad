'use strict';
// heartbeat.cjs — is the process that holds a lock still working? One way on Windows, macOS and Linux.
//
// 2026-12-11 (owner, PR 1 item 10): "replace the process start-time lookup (PowerShell, /proc, ps) with a heartbeat.
// The process that holds a lock touches the lock file every few seconds; a lock not touched for 15 seconds is dead. One
// way on all three systems." The old check (process-start.cjs) asked the system when the process with the lock's id had
// started: PowerShell on Windows (2-3 s, more than 6 s under load), /proc on Linux, ps on macOS. Now the holder touches
// its lock file every BEAT_MS from a worker thread, so a main thread that waits on a long execFileSync (a git call, an
// ssh copy) still beats. A reader counts the lock alive only while the file was touched in the last DEAD_MS and, when
// the lock names a process id, that id is still taken (an id that is free now is dead at once, as before).
const fs = require('fs');

const BEAT_MS = 3000;
const DEAD_MS = 15000;

// The worker: touch the file every `ms`; stop when the file is gone.
const WORKER = `
const { workerData } = require('worker_threads');
const fs = require('fs');
const t = setInterval(() => {
  try { const now = new Date(); fs.utimesSync(workerData.file, now, now); }
  catch (e) { if (e && e.code === 'ENOENT') clearInterval(t); }
}, workerData.ms);
`;

/** Touch `file` now and every `ms` from a worker thread until stop() or the file is removed. Never throws. */
function beat(file, ms = BEAT_MS) {
  try { const now = new Date(); fs.utimesSync(file, now, now); } catch (e) { /* the writer just made it; a reader treats a missing file as no lock */ }
  let worker = null, timer = null;
  try {
    const { Worker } = require('worker_threads');
    worker = new Worker(WORKER, { eval: true, workerData: { file: String(file), ms } });
    worker.on('error', () => { /* a lost beat makes the lock stale; it never stops the holder */ });
    worker.unref();
  } catch (e) {
    // No worker threads: beat from this thread (a long synchronous wait can then miss beats).
    timer = setInterval(() => { try { const now = new Date(); fs.utimesSync(file, now, now); } catch (e2) { if (e2 && e2.code === 'ENOENT') clearInterval(timer); } }, ms);
    if (timer.unref) timer.unref();
  }
  return {
    stop() {
      try { if (worker) worker.terminate(); } catch (e) { /* already gone */ }
      if (timer) clearInterval(timer);
      worker = null; timer = null;
    },
  };
}

/** Is the process id taken now? EPERM means it is taken by a process this user cannot signal. */
function pidTaken(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true; // no id to judge: the file's age decides
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}

/** true while `file` was touched in the last DEAD_MS and (when given) `pid` is still taken. */
function alive(file, pid, now = Date.now()) {
  if (pid !== undefined && pid !== null && !pidTaken(pid)) return false;
  let st;
  // 2026-12-20 (Codex, second read of PR 117): only a file that is not there is a dead lock. One that cannot be read at this
  // moment (EBUSY, EPERM) says nothing: the lock stays held, and the next look asks again.
  try { st = fs.statSync(file); } catch (e) { return !(e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')); }
  return st.mtimeMs >= now - DEAD_MS;
}

module.exports = { BEAT_MS, DEAD_MS, beat, alive, pidTaken };

// node heartbeat.cjs fresh <file> [pid]  → exit 0 alive; exit 1 and the word DEAD when dead (for remote-sync.sh)
// 2026-12-20 (owner, 1.6.3): the word is the answer. Exit 1 alone is also how Node ends on an error of its own, and a
// script that read it as "dead" took the lock of a sync that was still working.
if (require.main === module) {
  const [cmd, file, pid] = process.argv.slice(2);
  if (cmd !== 'fresh' || !file) { process.stderr.write('usage: node heartbeat.cjs fresh <file> [pid]\n'); process.exit(2); }
  if (!alive(file, pid === undefined ? undefined : Number(pid))) { process.exitCode = 1; process.stdout.write('DEAD\n'); }
}
