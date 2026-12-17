// 2026-12-11 (owner, PR 1 item 10): "replace the process start-time lookup (PowerShell, /proc, ps) with a heartbeat. The
// process that holds a lock touches the lock file every few seconds; a lock not touched for 15 seconds is dead. One way on
// all three systems."
// These tests pin it for the two locks of the gate: the test machine lock (test-machine-lock.mjs) and the check lock of
// the evidence helper (evidence.mjs). A holder's file is touched while it holds; a file of a live process id that nobody
// touched for 20 s is taken over; one touched just now is waited for. Every lock goes to this test's own temp folders.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const lockUrl = pathToFileURL(path.join(scripts, 'test-machine-lock.mjs')).href;
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-heartbeat-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'check-locks');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const { holdTestMachine, lockDir } = await import(lockUrl);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ageOf = (file) => Date.now() - fs.statSync(file).mtimeMs;
const backDate = (file, ms) => { const t = new Date(Date.now() - ms); fs.utimesSync(file, t, t); };
// A process id that is taken for the whole test and is not this process (the runner that started this file).
const LIVE = process.ppid;

// A run of another process that holds `side` on `host`, with this test's state folder; it prints HELD and its lock files.
const holdIn = (host, side) => `const { holdTestMachine, lockDir } = await import(${JSON.stringify(lockUrl)});
  const fs = await import('node:fs');
  const release = await holdTestMachine(${JSON.stringify(host)}, ${JSON.stringify(side)}, 'other', { stepMs: 100, say: (l) => console.log(l) });
  console.log('HELD ' + JSON.stringify(fs.readdirSync(lockDir(${JSON.stringify(host)})).sort()));
  release();`;

test('test machine: the file of a live process id that nobody touched for 20 s is taken over; one touched just now is waited for', async () => {
  const dir = lockDir('pc-stale');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `proof-${LIVE}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: LIVE, side: 'proof', tool: 'red-proof', at: 1 }));
  backDate(file, 20000);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', holdIn('pc-stale', 'check')], { encoding: 'utf8', windowsHide: true, env: { ...process.env }, timeout: 60000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^HELD \["check-\d+\.json"\]$/m, 'the stale proof file was removed and the check went on: ' + r.stdout);
  assert.doesNotMatch(r.stdout, /waiting for/);
  assert.equal(fs.existsSync(file), false);
  // The same live process id with a file touched just now: waited for, and the run goes on once it is gone.
  await waitedFor();
});

async function waitedFor() {
  const dir = lockDir('pc-fresh');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `proof-${LIVE}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: LIVE, side: 'proof', tool: 'red-proof', at: 1 }));
  const child = spawn(process.execPath, ['--input-type=module', '-e', holdIn('pc-fresh', 'check')], { env: { ...process.env }, windowsHide: true, timeout: 60000 });
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const ended = new Promise((resolve) => child.on('close', resolve));
  try {
    await pause(4000);
    assert.doesNotMatch(out, /HELD/, 'it did not go on beside a live holder: ' + out);
    assert.match(out, /^TEST MACHINE: waiting for the red-proof run \(pid \d+\) on pc-fresh to end/m);
    assert.equal(fs.existsSync(file), true, 'the live holder\'s file was kept');
    fs.utimesSync(file, new Date(), new Date());
    fs.rmSync(file);
    assert.equal(await ended, 0, out);
    assert.match(out, /^HELD \["check-\d+\.json"\]$/m);
  } finally { child.kill(); }
}

test('test machine: the run that holds touches its own file every few seconds, while it holds', async () => {
  const release = await holdTestMachine('pc-own', 'proof', 'red-proof', { stepMs: 100, say: () => {} });
  try {
    const file = path.join(lockDir('pc-own'), `proof-${process.pid}.json`);
    assert.ok(fs.existsSync(file));
    backDate(file, 20000);
    await pause(4500);
    assert.ok(ageOf(file) < 15000, `touched again within the beat: ${Math.round(ageOf(file))} ms old`);
  } finally { release(); }
  assert.deepEqual(fs.readdirSync(lockDir('pc-own')), []);
});

test('evidence: the check lock is touched every few seconds while its command runs, and goes when it ends', async () => {
  const { runCommand } = await import(pathToFileURL(path.join(scripts, 'evidence.mjs')).href);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git('add', 'a.txt'); git('commit', '-qm', 'one');
  const locks = process.env.SANAD_CHECK_LOCK_DIR;
  // The command back-dates its own lock by 20 s, waits 4.5 s, then prints how old the lock is.
  const probe = `const fs = require('node:fs'), path = require('node:path'); const dir = process.argv[1];
    const file = path.join(dir, fs.readdirSync(dir).find((n) => n.endsWith('.json')));
    const t = new Date(Date.now() - 20000); fs.utimesSync(file, t, t);
    setTimeout(() => console.log(JSON.stringify({ age: Date.now() - fs.statSync(file).mtimeMs, lock: JSON.parse(fs.readFileSync(file, 'utf8')) })), 4500);`;
  const result = await runCommand({ executable: process.execPath, args: ['-e', probe, locks], cwd: repo, outputRoot: path.join(root, 'out') });
  assert.equal(result.status, 'passed', result.reason);
  const seen = JSON.parse(fs.readFileSync(result.stdout, 'utf8'));
  assert.ok(seen.age < 15000, `the lock was touched again while the command ran: ${Math.round(seen.age)} ms old`);
  assert.equal(seen.lock.pid, process.pid);
  assert.equal(seen.lock.pidStartedAt, undefined, 'no process start time in the lock');
  assert.deepEqual(fs.readdirSync(locks), [], 'the lock goes when the run ends');
});
