import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-09 (owner, sanad-last-5 item 1): the stop gate refuses a stop while a background job of the task runs, and names
// wait-job.mjs with the job's output file: it waits in the foreground and prints the job's end. No test here waits on a
// clock: --max-seconds 0 looks once.
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'wait-job.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-job-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
// 2026-12-15 (owner, 1.5.0 item 41): the command line now keeps each job's status line in the state folder, so it runs
// with this test's own state folder, home and git config, never the real ones.
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^SANAD_/.test(k)) delete env[k];
fs.writeFileSync(path.join(dir, 'gitconfig'), '');
Object.assign(env, { SANAD_STATE_DIR: path.join(dir, 'state'), HOME: dir, USERPROFILE: dir, GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env, cwd: dir });

test('an ended job: JOB ENDED with its exit and the file, then the last lines of its output', () => {
  const file = path.join(dir, 'bwalk1.output');
  fs.writeFileSync(file, Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1)).join('\n') + '\nexit 0 in 559s\n\n[exited with code 0]\n');
  const r = run(file);
  assert.equal(r.status, 0, r.stdout);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.equal(lines[0], `JOB ENDED: bwalk1 exit 0 — full output: ${file}`);
  assert.equal(lines.at(-1), '[exited with code 0]');
  assert.ok(!r.stdout.includes('line 20\n'), 'a short view: the file holds everything');
});

test('a failed job ends too, with its own exit in the line', () => {
  const file = path.join(dir, 'bfail1.output');
  fs.writeFileSync(file, 'boom\n\n[exited with code 1]\n');
  const r = run(file);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^JOB ENDED: bfail1 exit 1 — /);
});

test('a job that still runs: JOB STILL RUNS and exit 3, so the builder runs it again', () => {
  const file = path.join(dir, 'brun1.output');
  fs.writeFileSync(file, 'line 1\nline 2\n');
  const r = run(file, '--max-seconds', '0');
  assert.equal(r.status, 3);
  assert.equal(r.stdout.trim(), 'JOB STILL RUNS: brun1 after 0 s — run this command again');
});

test('a file that does not exist, or no file: exit 2 with the way to name it', () => {
  const r = run(path.join(dir, 'nope.output'));
  assert.equal(r.status, 2);
  assert.match(r.stdout, /^JOB UNKNOWN: .*nope\.output does not exist/);
  assert.equal(run().status, 2);
});
