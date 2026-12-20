// hooks/lib/heartbeat.cjs: a lock is alive while its holder touches it; 15 s untouched, or a free process id, is dead.
// 2026-12-11 (owner, PR 1 item 10): one way on Windows, macOS and Linux, replacing the process start-time lookup.
import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
// A plain relative require, so the red-proof tool sees which names each test takes from the new file.
const { BEAT_MS, DEAD_MS, beat, alive } = require('../lib/heartbeat.cjs');
const libFile = require.resolve('../lib/heartbeat.cjs');
// A process id no system hands out (above Linux's pid_max limit, macOS's 99999 and any Windows id in use).
const NO_PROCESS = 2147483644;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'heartbeat-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('the beat and the dead limit: every few seconds, dead after 15 s', () => {
  assert.equal(DEAD_MS, 15000);
  assert.ok(BEAT_MS > 0 && BEAT_MS * 3 <= DEAD_MS, 'at least three beats fit in the dead limit');
});

test('a file touched just now by a live process is alive; an old one is dead', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'lock.json');
    fs.writeFileSync(file, '{}');
    assert.equal(alive(file, process.pid), true);
    const old = new Date(Date.now() - DEAD_MS - 2000);
    fs.utimesSync(file, old, old);
    assert.equal(alive(file, process.pid), false, 'untouched past the limit');
    assert.equal(alive(file), false, 'no process id: the age alone decides');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a fresh file whose process id is free is dead at once', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'lock.json');
    fs.writeFileSync(file, '{}');
    assert.equal(alive(file, NO_PROCESS), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a missing file is no lock', () => {
  assert.equal(alive(path.join(os.tmpdir(), `heartbeat-none-${process.pid}`, 'lock.json'), process.pid), false);
});

test('beat() keeps an old file fresh while the main thread is blocked, and stop() ends it', async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'lock.json');
    fs.writeFileSync(file, '{}');
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(file, old, old);
    const h = beat(file, 100);
    assert.equal(alive(file, process.pid), true, 'the first touch is at once');
    fs.utimesSync(file, old, old);
    // Block this thread (as a long execFileSync would); the worker thread still beats.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
    // 2026-12-12 (Codex review PR 109 F30): checked at once, before this thread yields. A wait here first let an overdue
    // timer of the main thread touch the file, so a beat that runs on the blocked thread passed too.
    assert.equal(alive(file, process.pid), true, 'beaten while the main thread was blocked');
    h.stop();
    await sleep(150);
    fs.utimesSync(file, old, old);
    await sleep(400);
    assert.equal(alive(file, process.pid), false, 'no beat after stop()');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('beat() stops by itself when the lock file is removed, and never throws', async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'lock.json');
    fs.writeFileSync(file, '{}');
    const h = beat(file, 50);
    fs.rmSync(file);
    await sleep(200);
    assert.equal(fs.existsSync(file), false, 'a beat never makes the file again');
    h.stop();
    h.stop();
    beat(path.join(dir, 'never', 'made.json'), 50).stop();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a holder process that exits never keeps the lock alive', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'lock.json');
    fs.writeFileSync(file, '{}');
    const code = `const h=require(${JSON.stringify(libFile)}).beat(${JSON.stringify(file)},50);setTimeout(()=>{},150);`;
    const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 10000 });
    assert.equal(r.status, 0, r.stderr);
    // The beat's worker is unref'd: the process ended when its own work ended, and its id is now free or another's.
    assert.equal(alive(file, r.pid), false, 'the ended holder keeps nothing alive');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the command line: exit 0 alive, 1 dead, 2 misuse', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'lock.json');
    fs.writeFileSync(file, '{}');
    const run = (...a) => spawnSync(process.execPath, [libFile, ...a], { encoding: 'utf8' }).status;
    assert.equal(run('fresh', file, String(process.pid)), 0);
    assert.equal(run('fresh', file, String(NO_PROCESS)), 1);
    const old = new Date(Date.now() - DEAD_MS - 2000);
    fs.utimesSync(file, old, old);
    assert.equal(run('fresh', file), 1);
    assert.equal(run('nonsense'), 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// 2026-12-20 (owner, 1.6.3): exit 1 is also how Node ends on an error of its own, so a script acts on the word DEAD.
test('the command line prints DEAD for a dead lock only: alive, misuse and an error never print it', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'lock.json');
    fs.writeFileSync(file, '{}');
    const run = (args, node = []) => spawnSync(process.execPath, [...node, libFile, ...args], { encoding: 'utf8' });
    assert.equal(run(['fresh', file]).stdout, '');
    assert.equal(run(['nonsense']).stdout, '');
    const broken = path.join(dir, 'broken.cjs');
    fs.writeFileSync(broken, "throw new Error('no memory');\n");
    const failed = run(['fresh', file], ['--require', broken]);
    assert.deepEqual([failed.status, failed.stdout], [1, ''], 'an error ends with the same exit 1, without the word');
    // 2026-12-20 (Codex, second read of PR 117): a lock file that cannot be read at this moment is no dead lock; one that is gone is.
    const busy = path.join(dir, 'busy.cjs');
    fs.writeFileSync(busy, `const fs = require('fs'), real = fs.statSync;\nfs.statSync = (f, ...a) => { if (String(f).endsWith('lock.json')) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return real(f, ...a); };\n`);
    const held = run(['fresh', file], ['--require', busy]);
    assert.deepEqual([held.status, held.stdout], [0, '']);
    assert.equal(run(['fresh', path.join(dir, 'gone.json')]).stdout, 'DEAD\n');
    const old = new Date(Date.now() - DEAD_MS - 2000);
    fs.utimesSync(file, old, old);
    assert.equal(run(['fresh', file]).stdout, 'DEAD\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
