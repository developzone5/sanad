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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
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

/** The one line said when the free memory is under the floor: one worker for each runner that takes a count. */
// 2026-12-16 (Codex review PR 113, family 12, C2): the line promised "no second worker" for every command, also for one
// whose count Sanad cannot hand (npm test, a shell line). It names now only what is handed (workerArgs' own lines).
export function memoryLine(memory, what) {
  return `MEMORY: ${memory.freeMb} MB free, under the floor of ${memory.floorMb} MB (${memory.set ? 'sanad.memoryFloor' : 'git config --global sanad.memoryFloor <MB> sets another floor'}): ${what} hands one worker only to the test runners and builds whose own CORES line says so; any other command picks its own worker count`;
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
 * was added. node --test: --test-concurrency=N; jest and vitest (also `npx jest`, `node node_modules/.bin/jest`):
 * --maxWorkers=N; pytest: none added (a -n needs pytest-xdist); dotnet build|test|publish|pack|msbuild: -maxcpucount:N.
 * An own jest, vitest or pytest count in a plain number is lowered to N; any other own count is left (below).
 * `held`: the hold's state (holdToLimit's `held`); 'cannot' makes the line say no core hold is there.
 */
// 2026-12-16 (Codex review PR 113, family 12, C3, C5-C8, CS1): a count is handed only where it is certain. Only an argv
// whose first word is the runner itself is edited (jest, vitest, pytest or python -m pytest, a dotnet verb, node with
// --test as its first option); nothing after `--` is read; a count the command names is clamped to N, never kept above it
// (a share such as 50% is not a certain count: N). Every other shape (a bash -c line, npm, npx, npx-cli.js, node
// <script>, an option before the runner, a count word in a form not read here) is left as it is, with one line.
// 2026-12-16 (Codex review PR 113, family 12, round 2): the clamp read the count word and changed it, and missed spellings
// (`--test-concurrency=0`, Node's `--test_concurrency=8`, a count after a file name), so the line promised a count the
// command did not use. The rule now: a command that names a worker count of its own, in any spelling below, anywhere
// before `--`, is never edited; its own count is used and the line says it is not limited. Only a runner as the first
// word that names no count gets one added.
// 2026-12-16 (owner audit of PR 113 items 33 and 34, against e36e49f): jest and vitest get the count also as `npx jest`,
// `npx vitest` and `node <their script in node_modules>`. One own count word in a plain numeric form (`--maxWorkers=8`,
// `--maxWorkers 8`, pytest's `-n 8`, `-n8`, `--numprocesses=8`) is lowered to N when above it (1 under the memory floor);
// any other form, or two count words, is left as it is, with one line.
const JS_SCRIPT = /(?:^|\/)node_modules\/(?:\.bin\/(jest|vitest)|jest(?:-cli)?\/bin\/(jest)(?:\.js)?|vitest\/(vitest)\.mjs)$/i;
// Codex re-check (family 12): node's `--test-concurrency=8` (or `--test_concurrency=8`: Node takes `_` for `-`) and
// dotnet's `-m:8` / `-maxcpucount:8` are plain counts too. A dotnet count is a whole switch: `/m/app.sln` is a path.
const PLAIN_COUNT = {
  jest: /^(--maxWorkers(?==|$))(=?)([1-9]\d*)?$/,
  pytest: /^(-n(?=\d|$)|--numprocesses(?==|$))(=?)([1-9]\d*)?$/,
  node: /^(--test[-_]concurrency(?==|$))(=?)([1-9]\d*)?$/,
  dotnet: /^([-/](?:m|maxcpucount))(:)([1-9]\d*)$/i,
};
const OWN_COUNT = {
  node: /^--test[-_]concurrency(?:=|$)/i,
  jest: /^(?:--?max[-_]?workers|--?run[-_]?in[-_]?band)|^-(?!-)[a-z]*[iw]/i,
  vitest: /^--(?:no[-_]?)?(?:(?:max|min)[-_]?(?:workers|threads|forks)|pool[-_]?options|file[-_]?parallelism|threads|single[-_]?(?:thread|fork))/i,
  pytest: /^(?:-n|--num)/,
  dotnet: /^(?:--?|\/)(?:m|max[-_]?cpu[-_]?count)(?::|$)/i,
};
export function workerArgs(argv, workers, { platform = process.platform, nodeOk, held } = {}) {
  const list = (Array.isArray(argv) ? argv : []).map(String);
  const n = Math.max(1, Math.floor(Number(workers) || 1));
  // 2026-12-21 (owner, 1.6.5 item 2): 'none' — the test machine runs the copies with no core hold of its own ("no affinity
  // is set on the test machine"), so a command that takes no count is limited by nothing there.
  const only = held === 'cannot' ? 'no core hold either (it could not be set)' : held === 'none' ? 'no core hold on the machine that runs it' : platform === 'darwin' ? 'background priority only' : 'the core hold only';
  const program = programWord(list[0]);
  const none = (runner, why = '') => ({ argv: list, runner, flag: '', line: `CORES: ${runner} takes no worker count Sanad knows${why}; ${only}` });
  const added = (runner, next, flag) => ({ argv: next, runner, flag, line: `CORES: ${runner} runs with ${flag} (the worker count)` });
  const dash = list.indexOf('--');
  const end = dash < 0 ? list.length : dash;
  // The command's own count word (list[1, end)), or ''.
  const ownWord = (re) => list.slice(1, end).find((a) => re.test(a)) || '';
  const own = (runner, word) => ({ argv: list, runner, flag: '', line: `CORES: ${runner}: its command names its own worker count (${word}), so Sanad adds none and that count is not limited; ${only}` });
  const atEnd = (word) => [...list.slice(0, end), word, ...list.slice(end)];
  // The command's own count from word `from` on: null when it names none; else kept, lowered to n, or left with one line.
  const ownCount = (runner, from, kind = runner) => {
    const plain = PLAIN_COUNT[kind === 'vitest' ? 'jest' : kind];
    const words = list.slice(from, end).map((a, i) => [a, from + i]).filter(([a]) => OWN_COUNT[kind].test(a));
    if (!words.length) return null;
    const [[word, at]] = words;
    const m = words.length === 1 ? plain.exec(word) : null;
    const apart = Boolean(m) && !m[2] && m[3] === undefined;   // the number is the next word
    const value = !m ? NaN : apart ? (at + 1 < end && /^[1-9]\d*$/.test(list[at + 1]) ? Number(list[at + 1]) : NaN) : Number(m[3]);
    if (!(value > 0)) return own(runner, words.map(([w]) => w).join(' '));
    const shown = apart ? `${word} ${value}` : word;
    if (value <= n) return { argv: list, runner, flag: '', kept: true, line: `CORES: ${runner} keeps its own worker count (${shown}): not above ${n}` };
    const flag = apart ? `${m[1]} ${n}` : `${m[1]}${m[2]}${n}`;
    const next = [...list];
    if (apart) next[at + 1] = String(n); else next[at] = flag;
    return { argv: next, runner, flag, line: `CORES: ${runner} runs with ${flag} (its own ${shown}, lowered to the worker count)` };
  };
  const script = program === 'node' ? JS_SCRIPT.exec(String(list[1] || '').replace(/\\/g, '/')) : null;
  const js = program === 'jest' || program === 'vitest' ? program
    : program === 'npx' && (list[1] === 'jest' || list[1] === 'vitest') ? list[1]
      : script ? (script[1] || script[2] || script[3]).toLowerCase() : '';
  if (js) return ownCount(js, js === program ? 1 : 2) || added(js, atEnd(`--maxWorkers=${n}`), `--maxWorkers=${n}`);
  if (program === 'node') {
    const counted = list[1] === '--test' ? ownCount('node --test', 2, 'node') : null;
    if (counted) return counted;
    const word = ownWord(OWN_COUNT.node);
    if (word) return own('node', word);
    // node --test, with --test its first option; any other node command is left as it is.
    if (list[1] !== '--test') {
      const at = list.findIndex((a, i) => i > 0 && !a.startsWith('-'));
      return none(at === 1 ? `node ${programWord(list[1])}` : 'node', at === 1 ? '' : list.includes('--test') ? ' (--test is not its first option)' : '');
    }
    if (!(nodeOk === undefined ? nodeTakesConcurrency(list[0]) : nodeOk)) return none('node --test', ' (this Node has no --test-concurrency)');
    return added('node --test', [...list.slice(0, 2), `--test-concurrency=${n}`, ...list.slice(2)], `--test-concurrency=${n}`);
  }
  if (program === 'pytest' || (/^(?:python[\d.]*|py)$/.test(program) && list[1] === '-m' && list[2] === 'pytest')) {
    // pytest gets no count of its own: a -n needs pytest-xdist. One it names in a plain number is lowered to n.
    return ownCount('pytest', program === 'pytest' ? 1 : 3) || none('pytest', ' (its command names no -n)');
  }
  if (program === 'dotnet') {
    const verb = String(list[1] || '').toLowerCase();
    if (!['build', 'test', 'publish', 'pack', 'msbuild'].includes(verb)) return none(verb ? `dotnet ${verb}` : 'dotnet');
    const runner = `dotnet ${verb}`;
    const counted = ownCount(runner, 2, 'dotnet');
    if (counted) return counted;
    // After the verb, so words after a `--` (run settings) are never touched.
    return added(runner, [...list.slice(0, 2), `-maxcpucount:${n}`, ...list.slice(2)], `-maxcpucount:${n}`);
  }
  return none(program || 'the command');
}

// 2026-12-22 (owner, 1.6.5 addition U): "The re-check, the full proof and any full suite owed locally start together, on the
// second PC when it is available, within its core limit." The cores one heavy job may use are split between the two sides of
// a pair, so together they never pass them. On this PC one proof runs at a time (its lock), so there are two parts; on the
// second PC the `proofs` of a round run side by side, so each takes a part and the suite the rest.
/** { proof, suite }: the cores of each proof and of the suite beside them; null when there is not a core for each. */
export function shareCores(cores, proofs = 1) {
  const all = Math.floor(Number(cores)), k = Math.max(1, Math.floor(Number(proofs) || 1));
  if (!(all >= k + 1)) return null;
  const proof = Math.floor(all / (k + 1));
  return { proof, suite: all - k * proof };
}
// The one line a proof of a pair says, once its copy of the code is in place and before its first run: the parts, or why the
// suite takes its turn after it. The round reads it (run-steps.mjs); a proof that says neither leaves the suite its turn.
export const besideLine = (share, all) => `RED-PROOF: BESIDE: this proof takes ${share.proof} of ${all} cores; the suite may start now with ${share.suite}`;
export const besideNoLine = (why) => `RED-PROOF: BESIDE: no — ${why}; the suite takes its turn after this proof`;
/** { suite: cores, why } of a line that is one of the two (suite 0: its turn), else null. */
export function readBesideLine(line) {
  const yes = /^RED-PROOF: BESIDE: this proof takes \d+ of \d+ cores; the suite may start now with ([1-9]\d{0,3})$/.exec(String(line));
  if (yes) return { suite: Number(yes[1]), why: '' };
  const no = /^RED-PROOF: BESIDE: no — (.+); the suite takes its turn after this proof$/.exec(String(line));
  return no ? { suite: 0, why: no[1] } : null;
}
/** True when `argv` runs with at most `workers` workers for certain: workerArgs handed it the count, or its own is no higher. */
export const countsFor = (argv, workers, options) => { const w = workerArgs(argv, workers, options); return Boolean(w.flag || w.kept); };

// 2026-12-21 (owner, 1.6.5 item 2): "A proof never overloads the machine that runs it ... on the machine that really runs
// the copies, each side-by-side run gets workers = floor(its cores / width), at least 1, through the existing workerArgs."
// The trial's server proof ran 8 copies side by side on the test machine with no worker count at all (red-proof handed one
// only on this PC, and only when the hold asked for it): 4 runs timed out, and 4 at a time passed.
/** The worker count of each of `width` runs side by side on a machine with `cores` cores: floor(cores / width), at least 1. */
export function workersPerRun(cores, width) {
  const c = Math.max(1, Math.floor(Number(cores) || 1));
  const w = Math.max(1, Math.floor(Number(width) || 1));
  return Math.max(1, Math.floor(c / w));
}

// 2026-12-21 (owner, 1.6.5 item 2 (c)): "the width that finished clean is saved per repository and command in Sanad's state
// folder and starts the next proof; a typed --parallel wins." One folder per repository (project.mjs repoKey, the same for
// every worktree of one clone, as old-failures.mjs keeps its known failures) and one file per machine, folder and command:
// <state>/proof-width/<repository key>/<hash of the width key>.json { kind, key, width, at }. Only red-proof writes it, on
// the PC that started the proof; a state folder inside the repository is never written (backlog.mjs stateInside). The test
// machine never reads or writes it: it gets the width in its plan and says the clean width back (red-proof WIDTH line).
// project.mjs and backlog.mjs are loaded only here and only when called: this file is copied to the test machine alone.
// 2026-12-22 (Codex review of 1.6.5, A14): one file held every command of a repository, so two proofs that ended together
// (one here, one on the second PC) each read it, and the last rename dropped the other's width. Each command now has its
// own file, written whole by a rename: nothing is shared, so there is no lock a stopped process could leave held.
export const WIDTH_DIR = 'proof-width';
export const WIDTH_KIND = 'sanad-proof-width';
const stateRoot = () => path.resolve(process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'));
/** The key of one proof's width: the machine that runs its copies ('here' or the second PC's name), its folder, its command. */
export const widthKey = (where, cwd, command) => JSON.stringify([String(where || 'here'), String(cwd || ''), (Array.isArray(command) ? command : []).map(String)]);
async function widthFile(top, key) {
  const { stateInside } = await import('./backlog.mjs');
  if (stateInside(top)) return null;
  const { repoKey } = await import('./project.mjs');
  return path.join(stateRoot(), WIDTH_DIR, repoKey(top).key, `${crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 32)}.json`);
}
/** The saved width of this proof (a whole number from 1), or 0 when none is saved or it cannot be read. */
export async function savedWidth(top, key) {
  try {
    const file = await widthFile(top, key);
    const w = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    return w && w.kind === WIDTH_KIND && w.key === key && Number.isInteger(w.width) && w.width >= 1 ? w.width : 0;
  } catch { return 0; }
}
/** Saves the width this proof finished clean with. True when it was written. */
export async function saveWidth(top, key, width) {
  const n = Math.floor(Number(width));
  if (!(n >= 1)) return false;
  try {
    const file = await widthFile(top, key);
    if (!file) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ kind: WIDTH_KIND, key, width: n, at: new Date().toISOString() }, null, 2) + '\n');
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, file); return true; } catch (e) {
        // Windows: a reader that has the file open makes the rename fail for a moment.
        if (i >= 20) { fs.rmSync(tmp, { force: true }); throw e; }
        await new Promise((r) => setTimeout(r, 15));
      }
    }
  } catch { return false; }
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
  // 2026-12-16 (Codex review PR 113, family 12, round 2, C4; owner: "a normal user must never need a setting to run tests
  // or builds"): a hold that could not be set ('cannot': taskset refused a cpuset such as 4-7, no hold command on this
  // system) never refuses the run. It falls back to the macOS means: background priority and the core number as the
  // worker count (only where workerArgs hands it for certain). heldLine says the limit was not set and what was applied.
  const out = (h) => ({ ...h, memory, workers: memory.low ? 1 : platform === 'darwin' || h.held === 'cannot' ? limit.cores : 0 });
  const fallback = (why) => ({ limit, held: 'cannot', why, nice: background(pid, limit, priority).nice });
  if (limit.cores >= limit.total) return out({ limit, held: 'already', why: '' });
  if (platform === 'darwin') return out(background(pid, limit, priority));
  if (pid === process.pid && usable() <= limit.cores) return out({ limit, held: 'already', why: '' });
  const c = holdCommand(pid, limit.cores, platform);
  if (!c) return out(fallback(`this system (${platform}) has no core limit Sanad can set`));
  const r = run(c.cmd, c.args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
  if (r && !r.error && r.status === 0) return out({ limit, held: 'set', why: '' });
  return out(fallback(`${c.cmd} could not set it (${r && r.error ? r.error.message : `exit ${r ? r.status : '?'}: ${String(r?.stderr || '').trim().split(/\r?\n/)[0] || 'no output'}`})`));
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
  // 2026-12-16 (round 2, family 12): a hold not set says so, and what was applied instead; the run goes on.
  const count = `SANAD_CORES=${h.limit.cores} (of ${h.limit.total} cores) is set; Sanad hands it as the worker count only to a test runner or build whose own CORES line says so`;
  if (h.held === 'cannot') line = `CORES: ${what} runs with no core limit — ${h.why}; instead ${h.nice !== undefined ? `it runs at background priority (nice ${h.nice}) and ` : ''}${count}`;
  // 2026-12-15 (owner, 1.5.0 item 33): "The line "CORES: ..." must say truthfully what was applied on this system."
  // 2026-12-16 (Codex review PR 113, family 12, C2): no count is promised; only a runner whose own line says so got it.
  else if (h.nice !== undefined) line = `CORES: ${what} runs at background priority (nice ${h.nice}); macOS has no core hold, so ${count}`;
  else line = `CORES: ${what} uses at most ${h.limit.cores} of ${h.limit.total} cores (one PC)`;
  // 2026-12-15 (owner, 1.5.0 item 34): "say so in one line".
  return h.memory && h.memory.low ? `${line}\n${memoryLine(h.memory, what)}` : line;
}
