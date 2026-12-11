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
export function holdToLimit({ cwd = process.cwd(), env = process.env, here = false, host = '', pid = process.pid, get, total, run = spawnSync, platform = process.platform, usable = usableCores } = {}) {
  const limit = coreLimit({ cwd, env, here, host, ...(get ? { get } : {}), ...(total ? { total } : {}) });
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
