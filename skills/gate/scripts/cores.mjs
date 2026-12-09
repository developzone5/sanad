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
// Which wins (remote-host.md "One PC is the default"): with sanad.remoteHost set and answering, the other-PC rules win
// and nothing changes here. When it does not answer, the address question of the install (ASK, exit 6) comes first; the
// limit applies once the owner chose to run here (SANAD_SUITES=here), or when a task's run falls back to this PC
// (REMOTE-DOWN: "the work runs here, and one line says so"). sanad.suitesNode names Node on the other PC only: it never
// meets this limit.
//
//   node cores.mjs mode [--repo <dir>] [--here]            prints the one MODE line
//   node cores.mjs apply [--repo <dir>] [--here] [--pid N]  holds process N (default: the caller) to the limit
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';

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
 * `here`: this run is on this PC because the other PC did not answer (the owner's choice to run here).
 */
export function coreLimit({ cwd = process.cwd(), env = process.env, here = false, get = gitGet, total = machineCores() } = {}) {
  const host = get('sanad.remoteHost', cwd);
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
export function holdToLimit({ cwd = process.cwd(), env = process.env, here = false, pid = process.pid, get, total, run = spawnSync, platform = process.platform, usable = usableCores } = {}) {
  const limit = coreLimit({ cwd, env, here, ...(get ? { get } : {}), ...(total ? { total } : {}) });
  if (limit.mode !== 'one') return { limit, held: 'none', why: '' };
  // A tool that another test started (node --test marks its runs and their children): the suite itself is held by the
  // install's background check as a whole, and CI and the other PC keep their own speed. The tests of this rule clear it.
  if (env.NODE_TEST_CONTEXT) return { limit, held: 'none', why: 'inside a test run' };
  env.SANAD_CORES = String(limit.cores);
  if (limit.cores >= limit.total) return { limit, held: 'already', why: '' };
  if (pid === process.pid && usable() <= limit.cores) return { limit, held: 'already', why: '' };
  const c = holdCommand(pid, limit.cores, platform);
  if (!c) return { limit, held: 'cannot', why: `this system (${platform}) has no core limit Sanad can set` };
  const r = run(c.cmd, c.args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 });
  if (r && !r.error && r.status === 0) return { limit, held: 'set', why: '' };
  return { limit, held: 'cannot', why: `${c.cmd} could not set it (${r && r.error ? r.error.message : `exit ${r ? r.status : '?'}: ${String(r?.stderr || '').trim().split(/\r?\n/)[0] || 'no output'}`})` };
}

/** The line a heavy run prints once it is held: '' when nothing changes. */
export function heldLine(h, what) {
  if (h.held === 'none') return '';
  if (h.held === 'cannot') return `CORES: ${what} runs with no core limit — ${h.why}`;
  return `CORES: ${what} uses at most ${h.limit.cores} of ${h.limit.total} cores (one PC)`;
}

function parse(argv) {
  const o = { here: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--here') o.here = true;
    else if (a === '--repo' || a === '--pid' || a === '--what') { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); o[a.slice(2)] = argv[++i]; }
    else if (!o.cmd) o.cmd = a;
    else throw new Error(`unknown argument ${a}`);
  }
  return o;
}

if (isMain(import.meta.url)) {
  try {
    const o = parse(process.argv.slice(2));
    const cwd = o.repo || process.cwd();
    if (o.cmd === 'mode') process.stdout.write(modeLine(coreLimit({ cwd, here: o.here })) + '\n');
    else if (o.cmd === 'apply') {
      if (o.pid !== undefined && !/^\d+$/.test(o.pid)) throw new Error('--pid takes a process number');
      // Review by Codex (2026-12-09, note 13): a copy of this run's own settings, so the owner's SANAD_SUITES=here (the
      // other PC did not answer) holds the install too, as the MODE line it printed says.
      const h = holdToLimit({ cwd, here: o.here, pid: o.pid === undefined ? process.ppid : Number(o.pid), env: { ...process.env } });
      const line = heldLine(h, o.what || 'this run');
      if (line) process.stdout.write(line + '\n');
    } else throw new Error('usage: cores.mjs mode|apply [--repo <dir>] [--here] [--pid N] [--what <name>]');
  } catch (e) { process.stderr.write(`cores.mjs: ${e.message}\n`); process.exitCode = 2; }
}
