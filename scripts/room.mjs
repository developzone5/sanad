// room.mjs: how full the two PCs are, and which one takes the next check or prove. The second PC is the first choice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { alive, attempt, readJson, sleep, win } from './lib.mjs';

/** Free memory in GB, and the share of the processor in use. Measured with one check of a server part in containers. */
export const LIMITS = { fullThere: 4, busyThere: 0.85, freeHere: 8, busyHere: 0.5 };

const freeMemory = () => os.freemem() / 2 ** 30;
/** The share of the processor in use, over half a second. */
async function load() {
  const times = () => os.cpus().map((cpu) => [cpu.times.idle, Object.values(cpu.times).reduce((a, b) => a + b)]),
    before = times();
  await sleep(500);
  const [idle, all] = times().reduce((sum, now, i) => sum.map((n, k) => n + now[k] - before[i][k]), [0, 0]);
  return all ? 1 - idle / all : 0;
}
/** Asked on the second PC. One check alone may use the whole processor, so its load counts only beside a job of another task. */
export async function roomThere(home, owner) {
  const list = (folder) => attempt(() => fs.readdirSync(folder), []),
    all = path.dirname(home),
    homes = list(all).map((name) => path.join(all, name)),
    jobs = homes.flatMap((folder) => list(folder + '/runs').map((name) => readJson(`${folder}/runs/${name}`)));
  const others = jobs.some((job) => job && job.owner !== owner && alive(job.pid));
  return { free: freeMemory(), load: others ? await load() : 0 };
}
export const roomHere = async () => ({ free: freeMemory(), load: await load() });

const gb = (n) => n.toFixed(1) + ' GB of memory is free';
/** Why the second PC is nearly full, or ''. */
export const fullThere = ({ free, load }) =>
  free < LIMITS.fullThere ? `only ${gb(free)} there` : load > LIMITS.busyThere ? 'another task keeps its processor busy' : '';
/** Why this PC should not take the job, or ''. */
export const fullHere = ({ free, load }) =>
  free < LIMITS.freeHere ? `only ${gb(free)} here` : load > LIMITS.busyHere ? 'its processor is busy' : '';

/** This PC helps with one job at a time. False: another one runs. */
export function claim(file) {
  const other = readJson(file);
  if (other && !alive(other.pid)) fs.rmSync(file, { force: true });
  const mine = attempt(() => (fs.writeFileSync(file, JSON.stringify({ pid: process.pid }), { flag: 'wx' }), true), false);
  if (mine) process.on('exit', () => fs.rmSync(file, { force: true }));
  return mine;
}

/** Leaves the first half of the processor to the others. All that this program starts takes it over. */
export function useHalf() {
  const all = os.cpus().length,
    half = Math.max(1, Math.floor(all / 2)),
    mask = ((1n << BigInt(half)) - 1n) << BigInt(all - half);
  if (win)
    spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${process.pid}).ProcessorAffinity = ${mask}`], {
      windowsHide: true,
    });
  else spawnSync('taskset', ['-cp', `${all - half}-${all - 1}`, String(process.pid)]);
}
