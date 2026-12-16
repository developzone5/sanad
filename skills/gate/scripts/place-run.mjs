// place-run.mjs — where one heavy run goes (2026-12-16, owner, family 54).
//
// The owner's rule: "1. No second PC: run on this PC, within the half-cores limit and the free-memory floor. 2. A second
// PC exists: it comes first. Before each heavy run, read its load. Not busy (CPU below 80%): run there. Busy or not
// answering: run on this PC, but only when this PC's own measured CPU is below 70%, and it is within the half-cores limit
// and the free-memory floor. 3. Neither PC has room: wait for the first free slot on either one, and name it in the wait
// status line. 4. The run tool makes the choice itself on every run, from measured load on both PCs. No question to the
// owner, no new setting. 5. Where load cannot be read, the second PC counts as not busy and this PC counts as busy; the
// report says so. 6. The report says in one line where each run went and why."
//
// A second PC exists only where the second-PC guard allows it for this task: the caller hands in that host, or ''. This PC
// has room when no other run holds it (test-machine-lock.mjs), its free memory is over the floor and its CPU is below 70%
// (cores.mjs; the half-cores limit is set on the run itself, as before). The answer's `line` is the run's record: the tool
// that runs keeps it in its own record, and the task report reads it from there only.
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { heldByOther, THIS_PC } from './test-machine-lock.mjs';
import { freeMemoryMb, memoryCheck } from './cores.mjs';
import { commandFor } from './win-command.mjs';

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

// A test never reads a real PC's load (round 4, family 54): under node's test runner (NODE_TEST_CONTEXT, as cores.mjs
// holdToLimit) the load is a stand-in. SANAD_TEST_LOAD_HERE is this PC's CPU (none: 0, idle). SANAD_TEST_LOAD_THERE is the
// second PC's CPU, or `none` for a PC that does not answer; none given, a folder of stand-in second-PC scripts
// (SANAD_REMOTE_DIR) stands for that PC too, idle, and a test without one asks the real ssh as before.
const standIn = (name) => (process.env.NODE_TEST_CONTEXT && process.env[name] !== undefined ? process.env[name] : undefined);

/** The second PC's CPU: { answered, cpu } (cpu null: not read). No answer: ssh could not start, timed out or ended 255. */
export function loadThere(sshArgs, { windows = false, ssh = 'ssh', timeoutMs = 20000 } = {}) {
  const fake = standIn('SANAD_TEST_LOAD_THERE');
  if (fake !== undefined) return fake === 'none' ? { answered: false, cpu: null } : { answered: true, cpu: Number(fake) };
  if (process.env.NODE_TEST_CONTEXT && process.env.SANAD_REMOTE_DIR) return { answered: true, cpu: 0 };
  const how = commandFor([ssh, '-o', 'ConnectTimeout=10', ...sshArgs, windows ? LOAD_LINE.windows : LOAD_LINE.posix]);
  const r = spawnSync(how.file, how.args, { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'], ...(how.verbatim ? { windowsVerbatimArguments: true } : {}) });
  if (r.error || r.status === null || r.status === 255) return { answered: false, cpu: null };
  return { answered: true, cpu: r.status === 0 ? loadOf(r.stdout, windows) : null };
}

/** This PC's CPU in percent, or null when it cannot be read (Windows: CIM; Linux, macOS: load average over the cores). */
export function loadHereNow() {
  if (process.env.NODE_TEST_CONTEXT) return Number(standIn('SANAD_TEST_LOAD_HERE') || 0);
  if (process.platform !== 'win32') return os.cpus().length ? Math.round((os.loadavg()[0] / os.cpus().length) * 100) : null;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CIM], { encoding: 'utf8', windowsHide: true, timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? loadOf(r.stdout, true) : null;
}

/** Why this PC has no room for a heavy run now, or '' when it has room. `cpu` and `freeMb` are the tests' stand-ins. */
export function busyHere({ cwd = process.cwd(), cpu = loadHereNow, freeMb } = {}) {
  const other = heldByOther(THIS_PC);
  if (other) return `this PC is held by ${other.tool}${other.pid ? ` (pid ${other.pid})` : ''}`;
  const m = memoryCheck({ cwd, freeMb: freeMb === undefined ? freeMemoryMb() : freeMb });
  if (m.low) return `this PC has ${m.freeMb} MB free, under the ${m.floorMb} MB floor`;
  const now = cpu();
  if (!Number.isFinite(now)) return 'this PC\'s load could not be read, so it counts as busy';
  return now >= BUSY_HERE ? `this PC is busy (CPU ${now}%)` : '';
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
    const after = told ? `; the first free slot, after ${Math.round((Date.now() - started) / 1000)} s of waiting` : '';
    if (t.answered && !(t.cpu >= BUSY_THERE)) return placed('there', (t.cpu === null ? `${host} answers but its load could not be read, so it counts as not busy` : `${host} is not busy (CPU ${t.cpu}%)`) + after);
    const why = t.answered ? `${host} is busy (CPU ${t.cpu}%)` : `${host} does not answer`;
    const busy = await here({ cwd });
    if (!busy) return placed('here', `${why}; this PC has room` + after);
    if (Date.now() - started > waitMs) return placed('here', `${why}, and ${busy}, still after ${Math.round(waitMs / 60000)} min; this PC's own lock decides`);
    if (!told) { say(`WAITING: ${why}, and ${busy}; the run takes the first free slot on either PC (${host} or this PC)`); told = true; }
    await sleep(stepMs);
  }
}
