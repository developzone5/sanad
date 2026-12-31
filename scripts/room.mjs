// room.mjs: how full the two PCs are, and which one takes the next check or prove. The second PC is the first choice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { alive, attempt, readJson, sleep, win, writeJson } from './lib.mjs';

/** Free memory in GB, and the share of the processor in use. Measured with one check of a server part in containers. `spare` stays free. A job is `fresh` for so many ms. */
export const LIMITS = { fullThere: 4, busyThere: 0.85, freeHere: 8, busyHere: 0.5, spare: 1, fresh: 90_000 };

const freeMemory = () => os.freemem() / 2 ** 30;
/** The same on the second PC while a job waits there. The tests invent the number. */
export const freeThere = () => JSON.parse(process.env.SANAD_ROOM ?? '{}').there?.free ?? freeMemory();
/** The share of the processor in use, over half a second. */
async function load() {
  const times = () => os.cpus().map((cpu) => [cpu.times.idle, Object.values(cpu.times).reduce((a, b) => a + b)]),
    before = times();
  await sleep(500);
  const [idle, all] = times().reduce((sum, now, i) => sum.map((n, k) => n + now[k] - before[i][k]), [0, 0]);
  return all ? 1 - idle / all : 0;
}
/** The jobs on the second PC now, of every project. `home` is the folder of one of them. */
export function jobsThere(home) {
  const list = (folder) => attempt(() => fs.readdirSync(folder), []),
    all = path.dirname(home),
    homes = list(all).map((name) => path.join(all, name)),
    jobs = homes.flatMap((folder) => list(folder + '/runs').map((name) => readJson(`${folder}/runs/${name}`)));
  return jobs.filter((job) => job && alive(job.pid));
}
/** Asked on the second PC. One check alone may use the whole processor, so its load counts only beside a job of another task. */
export async function roomThere(home, owner) {
  const others = jobsThere(home).some((job) => job.owner !== owner);
  return { free: freeMemory(), load: others ? await load() : 0 };
}
/** Why a job waits for memory, or ''. It never waits when no other job is at work: nothing would change then. */
export const tooFull = (free, need, others) =>
  others && free < need + LIMITS.spare
    ? `${gb(Math.max(0, free))} there, and this kind of job took ${need.toFixed(1)} GB last time. It starts when another job ends`
    : '';
/**
 * Measures what a job takes while it runs, for the next one of its kind. Beside other jobs nobody can say whose memory it is, so such a
 * number is kept only when there is none yet. Gives the end of it.
 */
export function measure(file, kind, isAlone) {
  const before = freeThere();
  let least = before,
    mixed = !isAlone();
  const timer = setInterval(() => {
    least = Math.min(least, freeThere());
    mixed ||= !isAlone();
  }, 2000);
  return () => {
    clearInterval(timer);
    const needs = readJson(file) ?? {},
      took = before - least;
    if (/^run/.test(kind) && took < 0.5) return; // a small command waits for nobody, so nothing is kept about it
    if (!mixed || !(kind in needs)) writeJson(file, { ...needs, [kind]: took });
  };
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
