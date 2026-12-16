// test-machine-lock.mjs — a proof and a test run never use the test machine at the same time (2026-11-22, owner).
//
// A re-run of a small task ran the proof (8 copies) and the full suite on the test machine together: three suite tests
// timed out and two breaks were not seen. The proof also syncs the clone there, so a check that runs beside it ends on
// other code. red-proof.mjs takes the 'proof' side before it syncs, and evidence.mjs takes the 'check' side before it
// reads the clone: a side waits while the other side holds the machine. Runs of one side may share it (the server's
// and the page's proofs, as before).
//
// Each run writes <state>/test-machine/<host>/<side>-<pid>.json ({ pid, side, tool, at }) BEFORE it looks at the other
// side, so two runs that start together never both go on. The file is written whole (a temporary name, then a rename),
// so a reader never sees half of it. When both runs see each other, the later one (by time, then pid) takes its file
// back and waits; the earlier one keeps its file and goes on once the other side's files are gone. A file whose process
// has ended is removed by the next run that reads it; a file that cannot be read is removed only when it is old.
// A run that has waited `waitMs` stops (null): it never runs beside the other side (attack, 2026-11-22).
//
// 2026-12-11 (owner, PR 1 item 10): "the process that holds a lock touches the lock file every few seconds; a lock not
// touched for 15 seconds is dead. One way on all three systems." A run touches its own file every 3 s from the moment it is
// written, while it waits too (hooks/lib/heartbeat.cjs); a reader counts a file whose process id is taken AND that was
// touched in the last 15 s, so an id handed to a later process no longer keeps a dead run's file. This file is copied to
// the test machine with the proof, where the hooks are not beside it: the helper is loaded inside the functions, and
// without it the id check alone decides, as before.
//
// 2026-12-12 (owner, PR 2 items 1 and 10: "All checks start together"; "One heavy job at a time"; decision D1): on this
// PC too, with or without a second PC, a heavy job (the suite and other test runs through evidence.mjs, every red-proof
// run and its builds, --warm included) holds THIS_PC `alone`: it waits while ANY other run holds it, of either side, so
// two proofs no longer share it either. The reviewers are not heavy here and never take it. A process started by a run
// that holds THIS_PC (a test that runs red-proof, a suite run through evidence) goes on at once: the holder's own child
// never waits for its parent (SANAD_MACHINE_HELD names the holder; its file must still be alive). The remote test
// machine (any other host) keeps its two sides exactly as before.
//
// 2026-12-12 (PR 2 review, F1: "synchronous copy work blocks the heartbeat"): the heartbeat runs in a worker thread, so a
// main thread blocked by git or copy work still touches the file (checked: a holder whose main thread was blocked 21 s
// kept its lock). The owner's rule of PR 1 item 10 stays: a file not touched for 15 s is dead. As a second touch beside the
// worker, a run touches its own files between long synchronous steps (touchHeld: red-proof.mjs before each git step of a
// copy), so a lost worker does not end a live hold either.
//
// 2026-12-12 (PR 2 review, F2): `node test-machine-lock.mjs run -- <command>` holds this PC alone, runs the command, frees
// it and exits with the command's code: the build the plan stop starts in the background goes through the lock (the
// build tool builds incrementally; nothing here cleans).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SIDES = ['proof', 'check'];
const STALE_MS = 60 * 1000;
// This PC's own lock, in the same folder as the remote hosts'. A host name never starts with a dot, so no remote host
// can share it.
export const THIS_PC = '.this-pc';
// The holder a process inherits from the run that started it: `<host key>/<pid>`.
export const HELD_ENV = 'SANAD_MACHINE_HELD';
// 2026-12-12 (Codex review PR 110 F13): two builds of different folders started together by one process (pre-review)
// shared one hold and ran at the same time. One heavy job at a time holds inside a process too: an `alone` hold of a
// host waits in this queue (by host key: the promise that ends with the last hold before it) until the hold before it is
// freed, then takes the host itself.
const ownQueue = new Map();
const stateDir = () => process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
const hostKey = (host) => String(host || 'default').replace(/^.*@/, '').toLowerCase().replace(/[^a-z0-9_.-]/g, '_');
export const lockDir = (host) => path.join(stateDir(), 'test-machine', hostKey(host));
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
let heartbeat;   // undefined: not loaded yet; null: not beside this file
const beatTool = () => {
  if (heartbeat === undefined) { try { heartbeat = createRequire(import.meta.url)('../../../hooks/lib/heartbeat.cjs'); } catch { heartbeat = null; } }
  return heartbeat;
};
const alive = (file, pid) => { const hb = beatTool(); return pidAlive(pid) && (!hb || hb.alive(file, pid)); };
// The lock files this process holds or waits with now (touchHeld).
const ownFiles = new Set();
/** Touches every lock file this process holds now. Call it between long synchronous steps. Never throws. */
export function touchHeld() {
  const now = new Date();
  for (const file of ownFiles) { try { fs.utimesSync(file, now, now); } catch { /* gone: released */ } }
}
// 2026-12-16 (Codex review PR 113, family 11, round 3; owner: "a kept lock must clear itself ... It records the process
// ids it could not confirm stopped, and each later heavy start checks them: when none of them is alive any more, Sanad
// releases the kept lock itself, in place, and says so in one line. While one is alive, the job waits as for any other
// holder"). A run that may have left a process alive (evidence.mjs) writes kept-<pid>-<time>.json: { pids, groups }
// (groups: process group ids, macOS and Linux). Every wait for the host (holders) counts it as a holder of both sides,
// also a wait that began before it was written, and removes it once no pid and no group in it is alive.
/** Is a process of `left` ({ pids, groups }) still there? An id now taken by another process counts as alive. */
export const leftAlive = (left) => (left.pids || []).some(pidAlive) || (left.groups || []).some((g) => { try { process.kill(-g, 0); return true; } catch (e) { return e.code === 'EPERM'; } });
/** Writes a kept lock file for `host` naming `left`: its path, or '' when it cannot be written. */
export function keepLocked(host, left) {
  const file = path.join(lockDir(host), `kept-${process.pid}-${Date.now()}.json`);
  try { fs.mkdirSync(lockDir(host), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ pids: left.pids || [], groups: left.groups || [], reason: String(left.reason || ''), at: new Date().toISOString() }), { flag: 'wx' }); return file; } catch { return ''; }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const before = (a, b) => a.at < b.at || (a.at === b.at && a.pid < b.pid);

// The live runs of `side` on this host other than this process, and every kept lock still held; files of ended
// processes are removed. Round 3: a folder that cannot be listed is one holder (wait), never "no holder".
function holders(dir, side, say = () => {}) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return e.code === 'ENOENT' ? [] : [{ pid: 0, side, tool: `a run this lock folder cannot list (${dir})`, at: 0 }]; }
  const out = [];
  for (const name of names) {
    const file = path.join(dir, name);
    if (/^kept-.*\.json$/.test(name)) {
      let kept = null;
      try { kept = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { kept = null; }
      if (kept && Array.isArray(kept.pids) && Array.isArray(kept.groups) && !leftAlive(kept)) {
        try { fs.unlinkSync(file); say(`TEST MACHINE: kept lock ${file.replace(/\\/g, '/')} released — none of its processes (${[...kept.pids, ...kept.groups.map((g) => `group ${g}`)].join(', ')}) is alive any more`); } catch { /* gone */ }
        continue;
      }
      out.push({ pid: 0, side, tool: `processes of an earlier run not confirmed stopped (${file.replace(/\\/g, '/')})`, at: 0 });
      continue;
    }
    if (!name.startsWith(side + '-') || !name.endsWith('.json')) continue;
    let held = null;
    try { held = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { held = null; }
    if (held && held.pid === process.pid) continue;
    if (!held || !Number.isInteger(held.pid) || !Number.isFinite(held.at)) {
      // Not readable: a file being replaced, or a broken one. Only an old one is removed.
      let age = 0;
      try { age = Date.now() - fs.statSync(file).mtimeMs; } catch { continue; }
      if (age > STALE_MS) { try { fs.unlinkSync(file); } catch { /* gone */ } continue; }
      out.push({ pid: 0, side, tool: 'a run whose lock is being written', at: 0 });
      continue;
    }
    if (!alive(file, held.pid)) { try { fs.unlinkSync(file); } catch { /* gone */ } continue; }
    out.push(held);
  }
  return out;
}

// Writes the whole file under a temporary name, then renames it into place. A rename that a reader holds up (Windows:
// EPERM, EBUSY) is tried again; one that keeps failing throws, and the caller stops: a run never goes on unlocked
// (re-check, 2026-11-22).
async function writeWhole(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value));
  for (let i = 0; ; i++) {
    try { fs.renameSync(temp, file); return; } catch (e) {
      if (i >= 20) { try { fs.unlinkSync(temp); } catch { /* gone */ } throw e; }
      await sleep(100);
    }
  }
}

/**
 * Waits until no run of the other side holds the test machine `host`, then holds it for `side` ('proof' or 'check').
 * Returns a release function (it also runs when the process exits), or null when the wait passed `waitMs`: the caller
 * then stops and says so, and never runs beside the other side.
 * `alone` (THIS_PC, PR 2): it also waits for every other run of its own side, so one run holds the host at a time.
 */
export async function holdTestMachine(host, side, tool, { waitMs = 90 * 60 * 1000, stepMs = 2000, say = (l) => process.stderr.write(l + '\n'), alone = false } = {}) {
  if (!SIDES.includes(side)) throw new Error(`test-machine-lock: unknown side ${side}`);
  const options = { waitMs, stepMs, say, alone };
  if (!alone) return take(host, side, tool, options);
  const key = hostKey(host);
  // Round 3: a hold inherited from its parent skips the wait for that parent, never the wait for a kept lock ('kept' names
  // no side, so only kept locks count here).
  for (const end = Date.now() + waitMs; holders(lockDir(host), 'kept', say).length; await sleep(stepMs)) {
    if (Date.now() > end) { say(`TEST MACHINE: processes of an earlier run were still not confirmed stopped after ${Math.round(waitMs / 60000)} min; this run stops and does not run beside them.`); return null; }
  }
  // Held by the run that started this process: its child goes on at once, but holds the host with its own live lock file
  // (inherited below), so the hold lasts while the child runs, also when its parent ends first.
  const got = await (inheritChain = inheritChain.then(() => inherited(host, side, tool, say), () => inherited(host, side, tool, say)));
  if (got !== NORMAL) return got;
  // F13: wait for every earlier hold of this process on this host to be freed (one heavy job at a time, here too).
  const started = Date.now();
  const prev = ownQueue.get(key) || Promise.resolve();
  let done;
  const turn = new Promise((resolve) => { done = resolve; });
  const tail = prev.then(() => turn);
  ownQueue.set(key, tail);
  // The queue is emptied only once every hold in it has ended (a hold that stopped waiting leaves its place at once,
  // but the holds before it still count).
  tail.then(() => { if (ownQueue.get(key) === tail) ownQueue.delete(key); });
  const leave = () => done();
  // The wait in the queue counts in waitMs too: a hold before it that is never freed stops this one in time.
  let timer = null;
  const first = await Promise.race([
    prev.then(() => true),
    new Promise((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, waitMs)); }),
  ]);
  clearTimeout(timer);
  const left = waitMs - (Date.now() - started);
  if (!first || left < 0) {
    leave();
    say(`TEST MACHINE: still busy with another heavy job of this run after ${Math.round(waitMs / 60000)} min; this run stops and does not run beside it. Run it again when that job ends.`);
    return null;
  }
  const free = await take(host, side, tool, { ...options, waitMs: left });
  if (!free) { leave(); return null; }
  // Every process this run starts from now on inherits the holder (spawn copies process.env).
  const mark = `${key}/${process.pid}`;
  process.env[HELD_ENV] = mark;
  return releaseOnce(() => { if (process.env[HELD_ENV] === mark) delete process.env[HELD_ENV]; free(); leave(); });
}

// The wait and the lock file of one hold: a release function, or null.
async function take(host, side, tool, { waitMs, stepMs, say, alone }) {
  const other = SIDES.find((s) => s !== side);
  const dir = lockDir(host);
  const where = host === THIS_PC ? 'this PC' : host;
  const file = path.join(dir, `${side}-${process.pid}.json`);
  const cannot = (e) => { say(`TEST MACHINE: the lock file ${file} cannot be written (${String(e && (e.code || e.message) || e)}); this run stops and does not run unlocked.`); return null; };
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return cannot(e); }
  const started = Date.now();
  let mine = null, told = false, beat = null;
  const drop = () => { if (beat) { beat.stop(); beat = null; } ownFiles.delete(file); try { fs.unlinkSync(file); } catch { /* gone */ } mine = null; };
  for (;;) {
    if (!mine) {
      mine = { pid: process.pid, side, tool, at: Date.now() };
      try { await writeWhole(file, mine); } catch (e) { mine = null; return cannot(e); }
      ownFiles.add(file);
      // The file is touched every 3 s from now on, while this run waits and while it holds the machine.
      const hb = beatTool();
      if (hb) beat = hb.beat(file);
    }
    const busy = alone ? [...holders(dir, other, say), ...holders(dir, side, say)] : holders(dir, other, say);
    if (!busy.length) break;
    if (busy.some((h) => before(h, mine))) drop();
    const first = busy.reduce((a, b) => (before(a, b) ? a : b));
    if (Date.now() - started > waitMs) {
      drop();
      say(`TEST MACHINE: still busy with ${first.tool}${first.pid ? ` (pid ${first.pid})` : ''} after ${Math.round(waitMs / 60000)} min; this run stops and does not run beside it. Run it again when that run ends.`);
      return null;
    }
    if (!told) {
      say(`TEST MACHINE: waiting for the ${first.tool} run${first.pid ? ` (pid ${first.pid})` : ''} on ${where} to end: ${alone ? 'one heavy job at a time' : 'a proof and a test run never share it'}`);
      told = true;
    }
    await sleep(stepMs);
  }
  let released = false;
  const release = () => { if (released) return; released = true; drop(); process.removeListener('exit', release); };
  process.on('exit', release);
  return release;
}

// 2026-12-16 (Codex review PR 113, family 11, C9): a process that inherits a hold (HELD_ENV) went on with no lock file of
// its own, so when its parent ended (a round killed or crashed) the lock was gone while this process still ran its heavy
// job. It now skips only the wait: it writes its own live lock file (`<side>-<pid>.json`, touched by the heartbeat) and
// keeps it until its last inherited hold is freed, and its own children inherit its mark, not its parent's. Several holds
// of one process share the one file (counted). A file that cannot be written stops the run, as every other hold does.
// Round 2: every inherited hold of this process is decided in one promise chain (one file, one counter); a new one writes
// its own lock file first, then checks the parent still holds; when it does not, the file goes and the hold is taken the
// normal way (NORMAL).
const inheritedHolds = new Map();   // lock file → { count, beat, before (the HELD_ENV value before this process's mark) }
const NORMAL = Symbol('normal');
let inheritChain = Promise.resolve();
async function inherited(host, side, tool, say) {
  const dir = lockDir(host), file = path.join(dir, `${side}-${process.pid}.json`), key = hostKey(host);
  let h = inheritedHolds.get(file);
  if (!h) {
    if (!parentHolds(dir, key)) return NORMAL;
    try { fs.mkdirSync(dir, { recursive: true }); await writeWhole(file, { pid: process.pid, side, tool, at: Date.now() }); }
    catch (e) { say(`TEST MACHINE: the lock file ${file} cannot be written (${String(e && (e.code || e.message) || e)}); this run stops and does not run unlocked.`); return null; }
    if (!parentHolds(dir, key)) { try { fs.unlinkSync(file); } catch { /* gone */ } return NORMAL; }
    ownFiles.add(file);
    const hb = beatTool();
    h = { count: 0, beat: hb ? hb.beat(file) : null, before: process.env[HELD_ENV] };
    inheritedHolds.set(file, h);
    process.env[HELD_ENV] = `${key}/${process.pid}`;
  }
  h.count++;
  const drop = () => {
    if (--h.count > 0) return;
    inheritedHolds.delete(file);
    if (h.beat) h.beat.stop();
    ownFiles.delete(file);
    try { fs.unlinkSync(file); } catch { /* gone */ }
    if (process.env[HELD_ENV] === `${hostKey(host)}/${process.pid}`) { if (h.before === undefined) delete process.env[HELD_ENV]; else process.env[HELD_ENV] = h.before; }
  };
  const release = releaseOnce(() => { process.removeListener('exit', release); drop(); });
  process.on('exit', release);
  return release;
}

// A release that acts once, however often it is called.
function releaseOnce(act) {
  let done = false;
  return () => { if (done) return; done = true; act(); };
}

// The run that started this process holds the host (HELD_ENV), and its file there is still alive.
function parentHolds(dir, key) {
  const m = /^(.*)\/(\d+)$/.exec(String(process.env[HELD_ENV] || ''));
  if (!m || m[1] !== key) return false;
  const pid = Number(m[2]);
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  return SIDES.some((s) => {
    const file = path.join(dir, `${s}-${pid}.json`);
    let held = null;
    try { held = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return false; }
    return held && held.pid === pid && alive(file, pid);
  });
}

// 2026-12-16 (owner, family 54): where a heavy run goes, chosen on every run from measured load, no question, no setting.
// No second PC (the second-PC guard allows none for this task: the caller hands in host ''): this PC. A second PC comes
// first: read its CPU over ssh before each run; below 80% the run goes there. Busy or not answering: this PC, only when it
// has room (no other run holds it, free memory over the floor, its own CPU below 70%). Neither has room: wait for the
// first free slot on either, named in one WAITING line. A load that cannot be read: the second PC counts as not busy, this
// PC as busy, and the reason says so. The answer's `line` is the run's record (evidence.mjs keeps it in the receipt).
export const BUSY_THERE = 80, BUSY_HERE = 70;
const CIM = '[int](Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average';
// One short command per system: Windows prints the CPU in percent; Linux and macOS print the 1-minute load average
// (/proc/loadavg, or sysctl vm.loadavg on macOS) and the core count.
export const LOAD_LINE = { windows: `powershell -NoProfile -NonInteractive -Command "${CIM}"`, posix: 'cat /proc/loadavg 2>/dev/null || sysctl -n vm.loadavg; getconf _NPROCESSORS_ONLN' };
/** The CPU in percent from a load command's output, or null when it is not exactly that command's plain answer. */
export function loadOf(text, windows) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (windows) return lines.length === 1 && /^\d{1,3}$/.test(lines[0]) ? Number(lines[0]) : null;
  const avg = /^\{?\s*(\d+(?:\.\d+)?)\s/.exec(lines[0] || '');
  return lines.length === 2 && avg && /^[1-9]\d*$/.test(lines[1]) ? Math.round((Number(avg[1]) / Number(lines[1])) * 100) : null;
}
/** The second PC's CPU: { answered, cpu } (cpu null: not read). No answer: ssh could not start, timed out or ended 255. */
export async function loadThere(sshArgs, { windows = false, ssh = 'ssh', timeoutMs = 20000 } = {}) {
  let how = { file: ssh, args: ['-o', 'ConnectTimeout=10', ...sshArgs, windows ? LOAD_LINE.windows : LOAD_LINE.posix], verbatim: false };
  try { how = (await import('./win-command.mjs')).commandFor([how.file, ...how.args]); } catch { /* plain spawn */ }
  const r = spawnSync(how.file, how.args, { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'], ...(how.verbatim ? { windowsVerbatimArguments: true } : {}) });
  if (r.error || r.status === null || r.status === 255) return { answered: false, cpu: null };
  return { answered: true, cpu: r.status === 0 ? loadOf(r.stdout, windows) : null };
}
/** This PC's CPU in percent, or null when it cannot be read (Windows: CIM; Linux, macOS: load average over the cores). */
export function loadHereNow() {
  if (process.platform !== 'win32') return os.cpus().length ? Math.round((os.loadavg()[0] / os.cpus().length) * 100) : null;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CIM], { encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? loadOf(r.stdout, true) : null;
}
/** Why this PC has no room for a heavy run now, or '' when it has room. `cpu` and `freeMb` are the tests' stand-ins. */
export async function busyHere({ cwd = process.cwd(), cpu = loadHereNow, freeMb } = {}) {
  const dir = lockDir(THIS_PC);
  const other = parentHolds(dir, hostKey(THIS_PC)) ? null : [...holders(dir, 'proof'), ...holders(dir, 'check')][0];
  if (other) return `this PC is held by ${other.tool}${other.pid ? ` (pid ${other.pid})` : ''}`;
  try {
    const c = await import('./cores.mjs');
    const m = c.memoryCheck({ cwd, freeMb: freeMb === undefined ? c.freeMemoryMb() : freeMb });
    if (m.low) return `this PC has ${m.freeMb} MB free, under the ${m.floorMb} MB floor`;
  } catch { /* no cores.mjs here: no floor */ }
  const now = cpu();
  if (!Number.isFinite(now)) return 'this PC\'s load could not be read, so it counts as busy';
  return now >= BUSY_HERE ? `this PC is busy (CPU ${now}%)` : '';
}
/**
 * Where one heavy run goes: { where: 'there'|'here', why, line }. `host` '' (no second PC): here. `there` and `here` are
 * the tests' stand-ins for loadThere and busyHere. Waits (every `stepMs`) while neither PC has room; after `waitMs` the run
 * is handed to this PC, whose own lock then waits or refuses as before.
 */
export async function placeRun({ host = '', sshArgs = [], windows = false, ssh = 'ssh', cwd = process.cwd(), say = (l) => process.stderr.write(l + '\n'), stepMs = 15000, waitMs = 90 * 60 * 1000, there = loadThere, here = busyHere } = {}) {
  const placed = (where, why) => ({ where, why, line: `${where === 'there' ? host : 'this PC'} — ${why}` });
  if (!host) return placed('here', 'no second PC for this task');
  const started = Date.now();
  let told = false;
  for (;;) {
    const t = await there(sshArgs, { windows, ssh });
    const after = told ? `; the first free slot after ${Math.round((Date.now() - started) / 1000)} s` : '';
    if (t.answered && !(t.cpu >= BUSY_THERE)) return placed('there', (t.cpu === null ? `${host} answers but its load could not be read, so it counts as not busy` : `${host} is not busy (CPU ${t.cpu}%)`) + after);
    const why = t.answered ? `${host} is busy (CPU ${t.cpu}%)` : `${host} does not answer`;
    const busy = await here({ cwd });
    if (!busy) return placed('here', `${why}; this PC has room` + after);
    if (Date.now() - started > waitMs) return placed('here', `${why}, and ${busy}, still after ${Math.round(waitMs / 60000)} min; this PC's own lock decides`);
    if (!told) { say(`WAITING: ${why}, and ${busy}; the run takes the first free slot on either PC (${host} or this PC)`); told = true; }
    await sleep(stepMs);
  }
}

/**
 * How `run` starts `list` (the words after `--`): { file, args, verbatim, cwd, env }. Several words are a program and its
 * arguments; one word is a shell line for bash. `platform`, `env`, `cwd` and `resolve` (win-command.mjs
 * findWindowsCommand's shape) are the machine's; a test gives its own.
 * 2026-12-12 (owner, PR 110: the npm spawn bug on Windows): a program and its arguments (`run -- npm run build`) start a
 * .cmd or .bat through cmd.exe there (win-command.mjs, loaded only here as git-bash.mjs: this file is copied to the test
 * machine without its neighbours); an .exe, the bash line and every other platform start as before.
 * 2026-12-13 (Codex re-check r2, PR 110 F9): the build the plan stop starts is the saved line in one word, such as
 * `gradlew.bat build -x test` or `mvnw.cmd -B package -DskipTests`; bash does not look in the folder, so it ended 127. On
 * Windows a line whose program is such a wrapper (win-command.mjs wrapperLine) starts through the Windows helper too.
 */
export async function launchOf(list, { platform = process.platform, env = process.env, cwd = process.cwd(), resolve } = {}) {
  let wc = null;
  try { wc = await import('./win-command.mjs'); } catch { /* plain spawn */ }
  const pick = (argv, at) => {
    if (!wc) return { file: argv[0], args: argv.slice(1), verbatim: false, cwd: at, env };
    const c = wc.commandFor(argv, { platform, env, cwd: at, ...(resolve ? { resolve } : {}) });
    return { ...c, cwd: at, env };
  };
  if (list.length > 1) return pick(list, cwd);
  const wrapper = wc && wc.wrapperLine ? wc.wrapperLine(list[0], { platform, env, cwd, ...(resolve ? { resolve } : {}) }) : null;
  if (wrapper) return pick(wrapper.argv, wrapper.cwd);
  let bash = { exe: 'bash' }, bashEnv = env;
  try { const gb = await import('./git-bash.mjs'); bash = gb.gitBash(); bashEnv = gb.bashEnv(env); } catch { /* plain bash */ }
  return { file: bash.exe, args: ['-c', list[0]], verbatim: false, cwd, env: bashEnv };
}

/**
 * The command line's `run`: holds this PC alone (one heavy job at a time), runs `words`, frees this PC, and gives back the
 * command's exit code. One word runs through bash, as a shell runs a typed line (`cd x && npm run build`), but a Windows
 * wrapper line (gradlew.bat, mvnw.cmd) through the Windows helper (launchOf); several run as a
 * program and its arguments. 2: no command, or this PC stayed busy past `waitMs` (nothing ran).
 */
export async function runHeld(words, { waitMs, stepMs, say = (l) => process.stderr.write(l + '\n'), stdio = 'inherit', tool = 'build' } = {}) {
  const list = (Array.isArray(words) ? words : []).map(String);
  if (!list.length || !list[0].trim()) { say('usage: node test-machine-lock.mjs run -- <command>'); return 2; }
  const free = await holdTestMachine(THIS_PC, 'check', tool, { alone: true, say, ...(waitMs === undefined ? {} : { waitMs }), ...(stepMs === undefined ? {} : { stepMs }) });
  if (!free) { say('TEST MACHINE: this PC stayed busy with another heavy job; the command did not run. Run it again when that job ends.'); return 2; }
  try {
    // 2026-12-15 (owner, 1.5.0 items 33 and 34: "on one PC every heavy run (tests, builds, proofs, the full suite) uses at
    // most half of the cores or sanad.cores"): once this PC is held, the command is held to the same core limit as the
    // round and the proof (cores.mjs holdToLimit: Windows affinity, Linux taskset, macOS background priority), and on macOS
    // or under the memory floor its runner gets the worker count (workerArgs). A process already held (a step of a held
    // round) costs nothing. cores.mjs is copied beside this file to the test machine; without it the command runs as before.
    const held = await holdCores(say);   // first: SANAD_CORES goes into the environment launchOf copies
    const how = await launchOf(list);
    if (held && held.workers) {
      const plan = held.workerArgs([how.file, ...how.args], held.workers, { held: held.held });
      say(plan.line);
      if (plan.flag) how.args = plan.argv.slice(1);
    }
    return await new Promise((resolve) => {
      let child;
      try { child = spawn(how.file, how.args, { stdio, env: how.env, cwd: how.cwd, windowsHide: true, ...(how.verbatim ? { windowsVerbatimArguments: true } : {}) }); } catch (e) { say(`TEST MACHINE: the command could not start (${e.code || e.message})`); resolve(127); return; }
      const stop = (signal) => () => { try { child.kill(signal); } catch { /* ended */ } };
      const onInt = stop('SIGINT'), onTerm = stop('SIGTERM');
      process.on('SIGINT', onInt); process.on('SIGTERM', onTerm);
      const done = (code) => { process.removeListener('SIGINT', onInt); process.removeListener('SIGTERM', onTerm); resolve(code); };
      child.on('error', (e) => { say(`TEST MACHINE: the command could not start (${e.code || e.message})`); done(127); });
      child.on('close', (code) => done(code === null ? 1 : code));
    });
  } finally { free(); }
}

// 2026-12-15 (owner, 1.5.0 items 33 and 34): this process held to the core limit of this PC (cores.mjs), its lines said:
// { workers, workerArgs } or null (no cores.mjs here, or nothing to hand). The second PC counts only when the owner asked for
// it in this task (second-pc.mjs taskThere, not copied to the test machine: without it, this PC's limit).
async function holdCores(say) {
  let cores;
  try { cores = await import('./cores.mjs'); } catch { return null; }
  let host = '';
  try {
    const { taskThere } = await import(new URL('../../../scripts/remote/second-pc.mjs', import.meta.url));
    let top = process.cwd();
    try { top = (await import('node:child_process')).execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim() || top; } catch { /* not a repository */ }
    const task = taskThere(top);
    host = task ? task.host : '';
  } catch { host = ''; }
  try {
    const h = cores.holdToLimit({ cwd: process.cwd(), host });
    const line = cores.heldLine(h, 'this command');
    if (line) for (const l of line.split('\n')) say(l);
    return { workers: h.workers || 0, held: h.held, workerArgs: cores.workerArgs };
  } catch { return null; }
}

// This file is the script Node was asked to run (real paths, as is-main.mjs; that file is not copied beside this one).
function runAsScript() {
  if (!process.argv[1]) return false;
  const real = (p) => { try { return fs.realpathSync.native(path.resolve(p)); } catch { return path.resolve(p); } };
  const a = real(process.argv[1]), b = real(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// node test-machine-lock.mjs run -- <command>
if (runAsScript()) {
  const [cmd, dash, ...rest] = process.argv.slice(2);
  if (cmd !== 'run' || dash !== '--' || !rest.length) { process.stderr.write('usage: node test-machine-lock.mjs run -- <command>\n'); process.exit(2); }
  process.exitCode = await runHeld(rest);
}
