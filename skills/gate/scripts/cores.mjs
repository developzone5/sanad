#!/usr/bin/env node
// cores.mjs — one PC is the default, and it stays usable while Sanad runs (2026-12-09, owner).
//
// The owner's words: "When no other PC is set, or it does not answer and I chose "run on this PC", every heavy run
// Sanad starts uses at most half of this PC's cores: its own two suites, the round's checks and tests, the proof's old
// and new copies, and the install's background check. A setting sanad.cores overrides the number. A second PC stays an
// option, never a need ... with another PC set, nothing changes."
//
// How: the run's own process is held to its first N cores (Windows: its processor affinity, set through PowerShell;
// Linux: taskset). Every process it starts after that inherits the same N cores, so the test runners, builds and
// copies under it share them, whatever number of workers each one picks. A process already held to N cores or fewer
// (a step of a limited round) is left as it is, at no cost.
//
// Which wins (remote-host.md "One PC is the default"): with the second PC asked for in this task and answering, the other-PC rules win
// and nothing changes here. When it does not answer, the address question of the install (ASK, exit 6) comes first; the
// limit applies once the owner chose to run here (SANAD_SUITES=here), or when a task's run falls back to this PC
// (REMOTE-DOWN: "the work runs here, and one line says so"). sanad.suitesNode names Node on the other PC only: it never
// meets this limit.
// 2026-12-10 (plugin PR): the command line (`mode`, `apply`) went with the installer, its only caller; sanad.mjs,
// pre-review.mjs and red-proof.mjs use the functions below.
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';

/** All the logical cores of this PC (not the ones this process is held to). */
export function machineCores() {
  const n = os.cpus().length || (os.availableParallelism ? os.availableParallelism() : 0);
  return Math.max(1, n || 1);
}

/** The cores this process may use now. */
export const usableCores = () => Math.max(1, os.availableParallelism ? os.availableParallelism() : os.cpus().length || 1);

function gitGet(key, cwd) {
  try { return execFileSync('git', ['config', '--get', key], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim(); } catch { return ''; }
}

/**
 * The limit of a heavy run on this PC: { mode: 'one'|'two', cores, total, set, host }.
 * `host`: the second PC this task uses, '' when none (the caller asks scripts/remote/second-pc.mjs).
 * `here`: this run is on this PC because the other PC did not answer (the owner's choice to run here).
 */
// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only for
// that task ... Without that sentence all work runs on this PC, even when the settings name a second PC." The host is no
// longer read here from git config sanad.remoteHost: the caller hands in the host the owner asked for in this task
// (second-pc.mjs), or '' and this PC's limit. This file is copied to the second PC, so it never imports second-pc.mjs.
export function coreLimit({ cwd = process.cwd(), env = process.env, here = false, host = '', get = gitGet, total = machineCores() } = {}) {
  host = String(host || '');
  const raw = get('sanad.cores', cwd);
  const set = /^\d+$/.test(raw) && Number(raw) > 0 ? Math.min(Number(raw), total) : 0;
  if (host && !here && env.SANAD_SUITES !== 'here') return { mode: 'two', cores: 0, total, set, host };
  return { mode: 'one', cores: set || Math.max(1, Math.floor(total / 2)), total, set, host };
}

/** The one line said at the start of a task or an install. */
export function modeLine(limit) {
  if (limit.mode === 'two') return `MODE: two PCs — heavy runs go to ${limit.host}; this PC runs as before`;
  const why = limit.set ? 'sanad.cores' : 'half of them; git config --global sanad.cores <n> sets another number';
  return `MODE: one PC — heavy runs use at most ${limit.cores} of ${limit.total} cores (${why})${limit.host ? `; ${limit.host} did not answer, so the work runs here` : ''}`;
}

// 2026-12-15 (owner, 1.5.0 item 34): "Memory is not limited on any system. Do not build a memory limiter. Before a heavy
// run starts on one PC, read the free memory; when it is under a stated floor, start no second worker for that run and
// say so in one line. The floor is one number with a setting to change it." The floor is MEMORY_FLOOR_MB, or
// `git config --global sanad.memoryFloor <MB>` (0: never). Nothing is limited: the run only hands its runners one worker.
export const MEMORY_FLOOR_MB = 2048;
const MB = 1024 * 1024;

/**
 * The free memory of this PC in MB. Windows and Linux: os.freemem() (on Linux the kernel's MemAvailable). macOS: os.freemem()
 * counts only the pages nobody uses, so a Mac with plenty of reusable cache reads as nearly full; the free, inactive and
 * speculative pages of `vm_stat` are counted there instead (2026-12-15, item 34). Anything unread: os.freemem().
 */
export function freeMemoryMb({ platform = process.platform, run = spawnSync, freemem = os.freemem } = {}) {
  const plain = () => Math.floor(Number(freemem()) / MB);
  if (platform !== 'darwin') return plain();
  try {
    const r = run('vm_stat', [], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    const text = r && r.status === 0 ? String(r.stdout || '') : '';
    const size = /page size of (\d+) bytes/.exec(text);
    const pages = (name) => { const m = new RegExp(`^Pages ${name}:\\s+(\\d+)\\.?\\s*$`, 'm').exec(text); return m ? Number(m[1]) : null; };
    const free = pages('free'), inactive = pages('inactive'), speculative = pages('speculative');
    if (!size || free === null || inactive === null) return plain();
    return Math.floor(((free + inactive + (speculative || 0)) * Number(size[1])) / MB);
  } catch { return plain(); }
}

/** The memory floor of a heavy run: { freeMb, floorMb, set, low }. `freeMb` is the free memory read now (a number). */
export function memoryCheck({ cwd = process.cwd(), get = gitGet, freeMb } = {}) {
  const raw = String(get('sanad.memoryFloor', cwd) || '').trim();
  const set = /^\d+$/.test(raw);
  const floorMb = set ? Number(raw) : MEMORY_FLOOR_MB;
  const free = Number(freeMb);
  return { freeMb: free, floorMb, set, low: Number.isFinite(free) && free < floorMb };
}

/** The one line said when the free memory is under the floor: the run starts no second worker. */
export function memoryLine(memory, what) {
  return `MEMORY: ${memory.freeMb} MB free, under the floor of ${memory.floorMb} MB (${memory.set ? 'sanad.memoryFloor' : 'git config --global sanad.memoryFloor <MB> sets another floor'}): ${what} starts no second worker — Sanad hands its test runners and builds one worker`;
}

// 2026-12-15 (owner, 1.5.0 item 33): "macOS has no core hold today, so a heavy run can take every core and the Mac becomes
// slow. Give macOS a real limit with the simplest safe means the system has: run the heavy run at background priority,
// and hand the core number (SANAD_CORES) to the test runners and builds Sanad starts as their worker count." The run's own
// process is lowered to nice BACKGROUND_NICE (os.setPriority: no other program, nothing to install); every process it
// starts inherits it. A priority is only ever lowered, never raised: a run already at that nice or lower priority is left.
export const BACKGROUND_NICE = 10;

// The test runners Sanad knows how to tell a worker count (2026-12-15, item 33), and the one line each run says. A fixed
// list; anything else, or a command whose form is not the plain one below, is left as it is and said in one line.
const programWord = (w) => String(w || '').split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
/** True when the Node that runs `executable` takes --test-concurrency (Node 20.10 or later; bare `node` is this Node). */
export function nodeTakesConcurrency(executable, version = process.versions.node, self = process.execPath) {
  const exe = String(executable || '');
  if (exe !== 'node' && exe !== 'node.exe' && exe.replace(/\\/g, '/') !== String(self).replace(/\\/g, '/')) return false;
  const [major, minor] = String(version).split('.').map(Number);
  return major > 20 || (major === 20 && minor >= 10);
}

/**
 * The command `argv` ([program, ...args]) with `workers` handed to its test runner or build as its worker count:
 * { argv, runner, flag, line }. `flag` is the words added or changed ('' when none); `argv` is unchanged when nothing
 * was added. node --test: --test-concurrency=N; jest and vitest: --maxWorkers=N; pytest: -n N only where the command
 * already runs pytest-xdist (-n); dotnet build|test|publish|pack|msbuild: -maxcpucount:N. A count the command already
 * names is kept when it is N or less.
 */
export function workerArgs(argv, workers, { platform = process.platform, nodeOk } = {}) {
  const list = (Array.isArray(argv) ? argv : []).map(String);
  const n = Math.max(1, Math.floor(Number(workers) || 1));
  const only = platform === 'darwin' ? 'background priority only' : 'the core hold only';
  const program = programWord(list[0]);
  const none = (runner, why = '') => ({ argv: list, runner, flag: '', line: `CORES: ${runner} takes no worker count Sanad knows${why}; ${only}` });
  const kept = (runner, word) => ({ argv: list, runner, flag: '', line: `CORES: ${runner} keeps the worker count its command names (${word})` });
  const added = (runner, next, flag) => ({ argv: next, runner, flag, line: `CORES: ${runner} runs with ${flag} (the worker count)` });
  const append = (runner, args, existing) => {
    const found = args.find((a) => existing.test(a));
    if (found) return kept(runner, found);
    if (args.includes('--')) return none(runner, ' (its command has "--")');
    return added(runner, [...list, `--maxWorkers=${n}`], `--maxWorkers=${n}`);
  };
  const JEST_OWN = /^(?:--maxWorkers(?:=.*)?|-w|--runInBand|-i)$/;
  const VITEST_OWN = /^(?:--maxWorkers(?:=.*)?|--poolOptions\..*|--no-file-parallelism|--fileParallelism(?:=.*)?)$/;
  const scriptRunner = (script) => {
    const s = String(script).replace(/\\/g, '/');
    if (/(?:^|\/)node_modules\/(?:jest|jest-cli)\/bin\/jest(?:\.js)?$/i.test(s)) return 'jest';
    if (/(?:^|\/)node_modules\/vitest\/vitest\.mjs$/i.test(s)) return 'vitest';
    return '';
  };
  if (program === 'node') {
    const args = list.slice(1);
    const at = args.findIndex((a) => !a.startsWith('-'));
    const flags = at < 0 ? args : args.slice(0, at);
    if (flags.includes('--test')) {
      const own = flags.find((a) => /^--test-concurrency(?:=|$)/.test(a));
      if (own) return kept('node --test', own);
      if (!(nodeOk === undefined ? nodeTakesConcurrency(list[0]) : nodeOk)) return none('node --test', ' (this Node has no --test-concurrency)');
      const i = list.indexOf('--test');
      return added('node --test', [...list.slice(0, i + 1), `--test-concurrency=${n}`, ...list.slice(i + 1)], `--test-concurrency=${n}`);
    }
    const runner = at < 0 || flags.length ? '' : scriptRunner(args[at]);
    if (runner === 'jest') return append('jest', args.slice(at + 1), JEST_OWN);
    if (runner === 'vitest') return append('vitest', args.slice(at + 1), VITEST_OWN);
    return none(at < 0 ? 'node' : `node ${programWord(args[at])}`);
  }
  if (program === 'jest') return append('jest', list.slice(1), JEST_OWN);
  if (program === 'vitest') return append('vitest', list.slice(1), VITEST_OWN);
  if (program === 'npx') {
    const at = list.findIndex((a, i) => i > 0 && !a.startsWith('-'));
    const word = at < 0 ? '' : programWord(list[at]);
    if (word === 'jest') return append('jest', list.slice(at + 1), JEST_OWN);
    if (word === 'vitest') return append('vitest', list.slice(at + 1), VITEST_OWN);
    return none(word ? `npx ${word}` : 'npx');
  }
  const pyAt = program === 'pytest' ? 1
    : /^(?:python[\d.]*|py)$/.test(program) && list[1] === '-m' && list[2] === 'pytest' ? 3 : -1;
  if (pyAt > 0) {
    // pytest-xdist only where the command already runs it (-n / --numprocesses); a plain pytest runs one process.
    for (let i = pyAt; i < list.length; i++) {
      const a = list[i];
      let value = null, set = null;
      if (a === '-n' || a === '--numprocesses') { if (i + 1 >= list.length) break; value = list[i + 1]; set = (v) => { const next = [...list]; next[i + 1] = v; return next; }; }
      else if (/^-n.+/.test(a)) { value = a.slice(2); set = (v) => { const next = [...list]; next[i] = `-n${v}`; return next; }; }
      else if (/^--numprocesses=/.test(a)) { value = a.slice('--numprocesses='.length); set = (v) => { const next = [...list]; next[i] = `--numprocesses=${v}`; return next; }; }
      else continue;
      if (/^\d+$/.test(value) && Number(value) <= n) return kept('pytest', `-n ${value}`);
      return added('pytest', set(String(n)), `-n ${n}`);
    }
    return { argv: list, runner: 'pytest', flag: '', line: 'CORES: pytest runs in one process (no -n): it starts no second worker' };
  }
  if (program === 'dotnet') {
    const verb = String(list[1] || '').toLowerCase();
    if (!['build', 'test', 'publish', 'pack', 'msbuild'].includes(verb)) return none(verb ? `dotnet ${verb}` : 'dotnet');
    const runner = `dotnet ${verb}`;
    const at = list.findIndex((a, i) => i > 1 && /^[-/](?:m|maxcpucount)(?::.*)?$/i.test(a));
    const flag = `-maxcpucount:${n}`;
    if (at >= 0) {
      const v = /:(\d+)$/.exec(list[at]);
      if (v && Number(v[1]) <= n) return kept(runner, list[at]);
      const next = [...list]; next[at] = flag;
      return added(runner, next, flag);
    }
    // After the verb, so words after a `--` (run settings) are never touched.
    return added(runner, [...list.slice(0, 2), flag, ...list.slice(2)], flag);
  }
  return none(program || 'the command');
}

/** The command that holds process `pid` to its first `cores` cores, or null where this system has none. */
export function holdCommand(pid, cores, platform = process.platform) {
  const n = Math.max(1, Math.floor(cores));
  if (platform === 'win32') {
    if (n >= 63) return null;
    const mask = ((1n << BigInt(n)) - 1n).toString();
    return { cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${Number(pid)}).ProcessorAffinity = [IntPtr][long]${mask}`] };
  }
  if (platform === 'linux') return { cmd: 'taskset', args: ['-a', '-p', '-c', `0-${n - 1}`, String(Number(pid))] };
  return null;
}

/**
 * Holds a heavy run to the limit before it starts its children. Returns { limit, held, why }:
 * held 'set' (the limit was set now), 'already' (the process uses that many cores or fewer), 'none' (another PC is
 * set and answers: nothing changes), 'cannot' (this system has no way to hold it; `why` says so).
 * Sets SANAD_CORES in `env` to the number, so the runs under it can read it.
 */
// 2026-12-15 (owner, 1.5.0 items 33 and 34): two more fields on a held run (Windows and Linux hold their cores exactly as
// before). `memory`: the floor check of item 34. `workers`: the worker count Sanad hands the runners it starts (workerArgs):
// 1 when the free memory is under the floor (every system), the core number on macOS, 0 elsewhere (no count is handed: the
// core hold does the work). macOS: `held` 'background' (the priority was lowered now) or 'already' with `nice` (it was low
// already), never a core hold. `freeMb` (a number or a function) and `priority` ({ getPriority, setPriority }) are the
// tests' stand-ins for this PC.
export function holdToLimit({ cwd = process.cwd(), env = process.env, here = false, host = '', pid = process.pid, get, total, run = spawnSync, platform = process.platform, usable = usableCores, freeMb, priority = os } = {}) {
  const limit = coreLimit({ cwd, env, here, host, ...(get ? { get } : {}), ...(total ? { total } : {}) });
  if (limit.mode !== 'one') return { limit, held: 'none', why: '' };
  // A tool that another test started (node --test marks its runs and their children): the suite itself is held by the
  // install's background check as a whole, and CI and the other PC keep their own speed. The tests of this rule clear it.
  if (env.NODE_TEST_CONTEXT) return { limit, held: 'none', why: 'inside a test run' };
  env.SANAD_CORES = String(limit.cores);
  // Item 34: the free memory, read before the run starts; under the floor, its runners get one worker.
  let free = NaN;
  try { free = typeof freeMb === 'function' ? freeMb() : freeMb !== undefined ? freeMb : freeMemoryMb({ platform, run }); } catch { free = NaN; }
  const memory = memoryCheck({ cwd, get: get || gitGet, freeMb: free });
  const workers = memory.low ? 1 : platform === 'darwin' ? limit.cores : 0;
  const out = (h) => ({ ...h, memory, workers });
  if (limit.cores >= limit.total) return out({ limit, held: 'already', why: '' });
  if (platform === 'darwin') return out(background(pid, limit, priority));
  if (pid === process.pid && usable() <= limit.cores) return out({ limit, held: 'already', why: '' });
  const c = holdCommand(pid, limit.cores, platform);
  if (!c) return out({ limit, held: 'cannot', why: `this system (${platform}) has no core limit Sanad can set` });
  const r = run(c.cmd, c.args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
  if (r && !r.error && r.status === 0) return out({ limit, held: 'set', why: '' });
  return out({ limit, held: 'cannot', why: `${c.cmd} could not set it (${r && r.error ? r.error.message : `exit ${r ? r.status : '?'}: ${String(r?.stderr || '').trim().split(/\r?\n/)[0] || 'no output'}`})` });
}

// 2026-12-15 (owner, 1.5.0 item 33): macOS — the run's process at background priority (nice BACKGROUND_NICE), never raised.
function background(pid, limit, priority) {
  let now = null;
  try { now = priority.getPriority(pid); } catch { now = null; }
  if (Number.isInteger(now) && now >= BACKGROUND_NICE) return { limit, held: 'already', nice: now, why: '' };
  try { priority.setPriority(pid, BACKGROUND_NICE); return { limit, held: 'background', nice: BACKGROUND_NICE, why: '' }; }
  // The priority could not be lowered (the process is gone, or not this user's): nothing was applied, said as before.
  catch { return { limit, held: 'cannot', why: 'this system (darwin) has no core limit Sanad can set' }; }
}

/** The line a heavy run prints once it is held: '' when nothing changes. Under the memory floor, a second line says so. */
export function heldLine(h, what) {
  if (h.held === 'none') return '';
  let line;
  if (h.held === 'cannot') line = `CORES: ${what} runs with no core limit — ${h.why}`;
  // 2026-12-15 (owner, 1.5.0 item 33): "The line "CORES: ..." must say truthfully what was applied on this system."
  else if (h.nice !== undefined) line = `CORES: ${what} runs at background priority (nice ${h.nice}); macOS has no core hold, so SANAD_CORES=${h.limit.cores} (of ${h.limit.total} cores) is set, and each test runner or build Sanad starts gets it as its worker count where it takes one (its own CORES line says)`;
  else line = `CORES: ${what} uses at most ${h.limit.cores} of ${h.limit.total} cores (one PC)`;
  // 2026-12-15 (owner, 1.5.0 item 34): "say so in one line".
  return h.memory && h.memory.low ? `${line}\n${memoryLine(h.memory, what)}` : line;
}
