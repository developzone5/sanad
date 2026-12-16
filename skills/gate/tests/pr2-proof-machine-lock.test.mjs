// PR 2 items 1 and 10 (D1): one heavy job at a time on this PC. THIS_PC is held `alone`: a run waits for a run of
// either side; a process the holder started goes on at once; two holds in one process share it. The remote host keeps
// its two sides as before.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
// A namespace import: on code without these exports each test fails by its first assertion, never by a load error.
import * as lock from '../scripts/test-machine-lock.mjs';
const { holdTestMachine, lockDir, THIS_PC, HELD_ENV } = lock;
const exported = () => {
  assert.equal(typeof lock.THIS_PC, 'string', 'THIS_PC is exported');
  assert.equal(typeof lock.HELD_ENV, 'string', 'HELD_ENV is exported');
};

const LOCK = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'test-machine-lock.mjs')).href;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-proof-lock-'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// A child process that holds THIS_PC alone on `side`, prints HELD (or GOT/NONE when `once`), and keeps it until killed.
function holder(side, { env = {}, once = false } = {}) {
  const script = path.join(root, `holder-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(script, `import { holdTestMachine } from ${JSON.stringify(LOCK)};
const free = await holdTestMachine(${JSON.stringify(THIS_PC)}, ${JSON.stringify(side)}, 'holder', { alone: true, waitMs: 400, stepMs: 50, say: () => {} });
${once ? "console.log(free ? 'GOT' : 'NONE'); if (free) free(); process.exit(0);" : "console.log(free ? 'HELD' : 'NONE'); setInterval(() => {}, 1000);"}
`);
  const child = spawn(process.execPath, [script], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const first = new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => { out += d; if (/\n/.test(out)) resolve(out.trim()); });
    child.on('exit', () => resolve(out.trim()));
    child.on('error', reject);
  });
  const stop = () => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.on('exit', resolve); child.kill(); });
  return { child, first, stop };
}

test('a hold of this PC alone waits for a run of its own side; a two-sided hold does not', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  exported();
  const other = holder('check');
  try {
    assert.equal(await other.first, 'HELD');
    const lines = [];
    const alone = await holdTestMachine(THIS_PC, 'check', 'second check', { alone: true, waitMs: 400, stepMs: 50, say: (l) => lines.push(l) });
    assert.equal(alone, null, 'a second check ran beside the first on this PC');
    assert.match(lines.join('\n'), /waiting for the holder run \(pid \d+\) on this PC to end: one heavy job at a time/);
    assert.match(lines.join('\n'), /still busy with holder/);
    // The remote host's rule (alone false): runs of one side still share the machine.
    const shared = await holdTestMachine(THIS_PC, 'check', 'remote-style check', { waitMs: 400, stepMs: 50, say: () => {} });
    assert.equal(typeof shared, 'function');
    shared();
  } finally { await other.stop(); }
});

test('a proof waits for a check on this PC, and goes on once the check ends', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  exported();
  const check = holder('check');
  assert.equal(await check.first, 'HELD');
  let settled = false;
  const waiting = holdTestMachine(THIS_PC, 'proof', 'proof', { alone: true, waitMs: 20000, stepMs: 50, say: () => {} });
  waiting.then(() => { settled = true; });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(settled, false, 'the proof went on beside the check');
  await check.stop();
  const free = await waiting;
  assert.equal(typeof free, 'function', 'the proof did not go on once the check ended');
  free();
});

test('a process the holder started goes on at once; a named holder without a live lock file does not count', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  exported();
  const free = await holdTestMachine(THIS_PC, 'proof', 'parent proof', { alone: true, waitMs: 400, stepMs: 50, say: () => {} });
  assert.equal(typeof free, 'function');
  try {
    assert.equal(process.env[HELD_ENV], `${THIS_PC}/${process.pid}`);
    const child = holder('check', { once: true });
    assert.equal(await child.first, 'GOT', 'the holder\'s own child waited for its parent');
    await child.stop();
  } finally { free(); }
  assert.equal(process.env[HELD_ENV], undefined, 'the holder mark stayed after the release');
  // A live process that holds nothing, named as the holder: the child must wait like any other run.
  const busy = holder('proof');
  try {
    assert.equal(await busy.first, 'HELD');
    const forged = holder('check', { once: true, env: { [HELD_ENV]: `${THIS_PC}/${process.pid}` } });
    assert.equal(await forged.first, 'NONE', 'a run went beside the holder on the word of an environment variable');
    await forged.stop();
  } finally { await busy.stop(); }
});

// 2026-12-12 (Codex review PR 2 F13): two holds of one process no longer share this PC: the second waits in the process's
// queue until the first is freed (pre-review started two local builds together and they ran side by side). No caller
// nests a hold inside its own hold: red-proof, evidence and builds hand the lock to child processes (HELD_ENV).
test('two holds in one process take this PC in turn: the second waits for the first release', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  exported();
  const opts = { alone: true, waitMs: 5000, stepMs: 50, say: () => {} };
  const a = await holdTestMachine(THIS_PC, 'check', 'first', opts);
  assert.equal(typeof a, 'function');
  let bGot = false;
  const bPromise = holdTestMachine(THIS_PC, 'check', 'second', opts).then((f) => { bGot = true; return f; });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(bGot, false, 'the second hold of the same process went on beside the first');
  a(); a();   // a release acts once
  const b = await bPromise;
  assert.equal(typeof b, 'function', 'the second hold never got this PC after the first release');
  b();
  // Freed: another process now gets it at once.
  const next = holder('proof', { once: true });
  assert.equal(await next.first, 'GOT');
  await next.stop();
});
