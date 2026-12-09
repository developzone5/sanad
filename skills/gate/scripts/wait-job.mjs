#!/usr/bin/env node
// wait-job.mjs — waits in the foreground for a background job of this session (2026-12-09, owner, sanad-last-5 item 1).
//
// The owner's words: "The builder never ends its turn while it waits for a background job of its own task." The stop
// gate (hooks/stop-gate.js, SG-WAIT) refuses such a stop and names this command with the job's output file, the file the
// host writes a background command's output to (…/tasks/<task id>.output). The host ends that file with the line
// `[exited with code N]` when the job ends.
//
//   node wait-job.mjs "<output file>" [--max-seconds N]
//
// It looks at the file every 2 s. When the job has ended it prints `JOB ENDED: <task id> exit <N> — full output: <file>`
// and the file's last 40 lines (the file holds everything), and exits 0 (the job's own exit is in that line). When the
// job still runs after N seconds (540 by default, under the shell tool's 10-minute limit) it prints `JOB STILL RUNS:
// <task id> after <N> s — run this command again` and exits 3. A file that does not exist: `JOB UNKNOWN: …`, exit 2.
// --max-seconds 0 looks once. It decides nothing: the stop gate reads its JOB ENDED line as the job's end.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';

const END = /\[exited with code (-?\d+)\]\s*$/;
const TAIL_LINES = 40;

export function jobState(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { state: 'unknown' }; }
  const m = END.exec(text);
  return m ? { state: 'ended', exit: Number(m[1]), text } : { state: 'running', text };
}

export async function waitJob(file, maxSeconds = 540, { stepMs = 2000, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const id = path.basename(String(file)).replace(/\.output$/i, '');
  const until = now() + maxSeconds * 1000;
  for (;;) {
    const s = jobState(file);
    if (s.state === 'unknown') return { code: 2, lines: [`JOB UNKNOWN: ${file} does not exist; name the job's output file (…/tasks/<task id>.output)`] };
    if (s.state === 'ended') {
      const tail = s.text.replace(/\s+$/, '').split(/\r?\n/).slice(-TAIL_LINES);
      return { code: 0, lines: [`JOB ENDED: ${id} exit ${s.exit} — full output: ${file}`, ...tail] };
    }
    if (now() >= until) return { code: 3, lines: [`JOB STILL RUNS: ${id} after ${maxSeconds} s — run this command again`] };
    await sleep(stepMs);
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--max-seconds');
  const max = at === -1 ? 540 : Number(args[at + 1]);
  const file = args.find((a, i) => !a.startsWith('--') && !(at !== -1 && i === at + 1));
  if (!file || !Number.isFinite(max) || max < 0) {
    console.log('usage: node wait-job.mjs "<output file>" [--max-seconds N]');
    process.exit(2);
  }
  const r = await waitJob(file, max);
  console.log(r.lines.join('\n'));
  process.exit(r.code);
}
