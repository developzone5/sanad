import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

// 2026-12-16 (Codex review PR 113, family 11: process stop vs lock, items C9, C10, C11, D10, D11). The rule: a process is
// never stopped by a remembered process number, only through a handle that still owns it (the run's own ChildProcess
// before 'close'; on macOS and Linux its own detached process group; on Windows taskkill /T /F of the child while its
// handle is open). This PC's heavy-job lock lasts as long as any process of the run may be alive: a process that inherits
// a hold still writes its own live lock file; a timeout stops the whole tree; a stopped run some of whose processes may
// still be alive gets no replacement and the job ends with no result. Every process here is this test's own, stopped by
// its own handle; a process the checked command starts ends by itself within 20 s whatever happens.
delete process.env.SANAD_MACHINE_HELD;
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-stop-')));
const mine = [];
test.after(async () => {
  for (const c of mine) if (c.exitCode === null && c.signalCode === null) { try { c.kill(); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 200));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
const gitConfig = path.join(root, 'gitconfig');
fs.writeFileSync(gitConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const lock = await import('../scripts/test-machine-lock.mjs');
const stale = await import('../scripts/stale-run.mjs');
const evidence = await import('../scripts/evidence.mjs');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleeper = () => { const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true }); mine.push(c); return c; };

test('C9: a process that inherits this PC\'s hold writes its own live lock file while it holds, and hands its own mark on', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const parent = sleeper();
  const dir = lock.lockDir(lock.THIS_PC);
  fs.mkdirSync(dir, { recursive: true });
  const parentFile = path.join(dir, `check-${parent.pid}.json`);
  fs.writeFileSync(parentFile, JSON.stringify({ pid: parent.pid, side: 'check', tool: 'parent round', at: Date.now() }));
  const parentMark = `${lock.THIS_PC}/${parent.pid}`;
  process.env[lock.HELD_ENV] = parentMark;
  try {
    const free = await lock.holdTestMachine(lock.THIS_PC, 'proof', 'child proof', { alone: true, waitMs: 2000, stepMs: 50, say: () => {} });
    assert.equal(typeof free, 'function', 'the child goes on at once under its parent\'s hold');
    const own = path.join(dir, `proof-${process.pid}.json`);
    assert.ok(fs.existsSync(own), 'the child holds its own lock file, so the hold outlives its parent while it runs');
    assert.equal(process.env[lock.HELD_ENV], `${lock.THIS_PC}/${process.pid}`, 'its own children inherit its own hold');
    free();
    assert.ok(!fs.existsSync(own), 'released: its file is gone');
    assert.equal(process.env[lock.HELD_ENV], parentMark, 'released: the parent\'s mark is back');
  } finally { delete process.env[lock.HELD_ENV]; fs.rmSync(parentFile, { force: true }); parent.kill(); }
});

test('D10: removing a stopped run\'s leftovers never stops a process by a remembered process number', async () => {
  const other = sleeper();
  await new Promise((r) => setTimeout(r, 200));
  const left = await stale.removeLeftovers({ stopped: { runId: 'r1', child: other.pid, under: [other.pid] }, temp: '' });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(other.exitCode, null, 'a process named only by its number was stopped');
  assert.ok(alive(other.pid));
  assert.ok(left && typeof left === 'object');
  other.kill();
});

test('D11: a run some of whose processes may still be alive gets no replacement', async () => {
  let runs = 0;
  // 2026-12-16 (round 2): evidence.mjs makes such a run failed (never stale); one that says stale all the same is not run again.
  const result = await stale.runFresh(async () => { runs++; return { status: 'stale', runId: 'r1', leftAlive: true, source: { treeAfter: 'b'.repeat(40) } }; },
    {}, { say: () => {} });
  assert.equal(runs, 1, 'no new run starts beside processes that may still be alive');
  assert.equal(result.leftAlive, true);
});

// 2026-12-16 (Codex review PR 113, family 11, rounds 2 and 3). After the command has exited nothing is sent to its pid or
// group again; any member still there, an output pipe still held, or a stop not confirmed makes the run FAILED and leaves
// a kept lock file naming the command's pid and (macOS, Linux) its group, written before the receipt. Round 3 (owner): the
// kept lock clears itself: every wait for the PC, also one that began before it was written, counts it as a holder while
// one of its processes is alive, and releases it with one line once none is. A lock folder that cannot be listed is a
// holder too. An inherited hold writes its own lock file first, then checks its parent still holds (else the normal way);
// every inherited hold of one process is decided in one chain (one file, one counter).
const keptFiles = () => { try { return fs.readdirSync(lock.lockDir(lock.THIS_PC)).filter((n) => n.startsWith('kept-')); } catch { return []; } };
const dropKept = () => { for (const n of keptFiles()) fs.rmSync(path.join(lock.lockDir(lock.THIS_PC), n), { force: true }); };
const keptFor = (pids) => { fs.mkdirSync(lock.lockDir(lock.THIS_PC), { recursive: true }); const f = path.join(lock.lockDir(lock.THIS_PC), `kept-1-${Date.now()}.json`); fs.writeFileSync(f, JSON.stringify({ pids, groups: [], reason: 'test' })); return f; };
// WAIT is no clock: a hold that must wait gives null however slow the PC is, and one that must start finds the PC free at
// its first look.
const WAIT = 1500, STEP = 100;
// A command that ends after 0.3 s while a helper outside its group and tree keeps its output open for 12 s. The 2 s limit
// the tests below give it is no clock either: the command ends first, or the limit stops it first; either way the helper
// keeps its output open, so the run FAILS with a kept lock.
const holdsOutput = `require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 12000)'], { stdio: 'inherit', detached: true, cwd: require('os').tmpdir() }); setTimeout(() => process.exit(0), 300);`;

// 2026-12-17 (owner, item 1 after 1.6.0): on Windows the run's job box (win-job.mjs) ends the helper with the command, so
// nothing is left to lock there; v161-win-job.test.mjs proves that side.
const BOXED = process.platform === 'win32' && 'Windows: the run\'s job box ends the helper with the command, so nothing is left to lock (v161-win-job)';
test('round 3: a run whose output stays held after it ended: FAILED, a kept lock names its processes, and the next job releases it once none is alive', { skip: BOXED }, async () => {
  dropKept();
  const dir = repo('r3-kept');
  const said = [], limit = 2000;
  try {
    const r = await evidence.runCommand({ executable: process.execPath, args: ['-e', holdsOutput], cwd: dir, outputRoot: path.join(root, 'r3-kept-out'), timeoutMs: limit, note: (l) => said.push(l) });
    assert.equal(r.status, 'failed', JSON.stringify({ status: r.status, reason: r.reason }));
    assert.equal(r.leftAlive, true);
    const kept = keptFiles();
    assert.equal(kept.length, 1, 'a kept lock file of this PC');
    assert.ok(said.some((l) => l.startsWith('LOCK KEPT: ') && l.includes(kept[0]) && !/delete/.test(l)), said.join('\n'));
    // The only process it could name (the command) has ended: the next job releases the lock itself and goes on.
    const told = [];
    const free = await lock.holdTestMachine(lock.THIS_PC, 'check', 'next job', { alone: true, waitMs: WAIT, stepMs: STEP, say: (l) => told.push(l) });
    assert.equal(typeof free, 'function', told.join('\n'));
    free();
    assert.ok(told.some((l) => /^TEST MACHINE: kept lock .* released — none of its processes .* is alive any more$/.test(l)), told.join('\n'));
    assert.deepEqual(keptFiles(), []);
  } finally { dropKept(); }
});

test('round 3: a kept lock whose process is alive makes the next job wait, and releases itself once that process has ended', async () => {
  dropKept();
  const other = sleeper();
  keptFor([other.pid]);
  try {
    assert.equal(await lock.holdTestMachine(lock.THIS_PC, 'check', 'next job', { alone: true, waitMs: WAIT, stepMs: STEP, say: () => {} }), null, 'it waits while the process lives');
    assert.equal(keptFiles().length, 1, 'never removed while its process lives');
    other.kill();
    await new Promise((r) => other.once('exit', r));
    const free = await lock.holdTestMachine(lock.THIS_PC, 'check', 'next job', { alone: true, waitMs: WAIT, stepMs: STEP, say: () => {} });
    assert.equal(typeof free, 'function', 'released by Sanad itself: no owner step');
    free();
    assert.deepEqual(keptFiles(), []);
  } finally { other.kill(); dropKept(); }
});

test('round 3: a job already waiting counts a kept lock written during its wait', async () => {
  dropKept();
  const first = liveParent('first job');
  const other = sleeper();
  try {
    const waiting = lock.holdTestMachine(lock.THIS_PC, 'check', 'waiting job', { alone: true, waitMs: WAIT * 3, stepMs: STEP, say: () => {} });
    await new Promise((r) => setTimeout(r, 300));
    keptFor([other.pid]);              // the first job leaves a kept lock, then frees its own hold
    fs.rmSync(first.file, { force: true });
    assert.equal(await waiting, null, 'the waiting job never starts beside the kept lock\'s live process');
  } finally { first.parent.kill(); other.kill(); dropKept(); }
});

test('round 3: a failed receipt write after the run still leaves the kept lock (it is written first)', { skip: BOXED }, async () => {
  dropKept();
  const dir = repo('r3-meta');
  const out = path.join(root, 'r3-meta-out');
  fs.mkdirSync(out, { recursive: true });
  // The command also turns its own receipt file into a folder, so the last receipt write fails.
  const breakReceipt = `const fs = require('fs'), p = require('path'), o = ${JSON.stringify(out)}; const m = p.join(o, fs.readdirSync(o).find((n) => n.startsWith('check-')), 'metadata.json'); fs.rmSync(m); fs.mkdirSync(m); `;
  const limit = 2000;
  try {
    await assert.rejects(evidence.runCommand({ executable: process.execPath, args: ['-e', breakReceipt + holdsOutput], cwd: dir, outputRoot: out, timeoutMs: limit, note: () => {} }));
    assert.equal(keptFiles().length, 1, 'the kept lock is there although the receipt could not be written');
  } finally { dropKept(); }
});

// A file or folder this process cannot read or write, made in this process (a folder's mode binds no root user, and
// Windows has none): `fs.<name>` throws EACCES for each path `hit` names until the returned function puts it back.
function refuse(name, hit) {
  const real = fs[name];
  fs[name] = function (p, ...rest) {
    if (hit(String(p))) { const e = new Error(`EACCES: permission denied, ${name} '${p}'`); e.code = 'EACCES'; throw e; }
    return real.call(this, p, ...rest);
  };
  return () => { fs[name] = real; };
}
test('round 3: a lock folder that cannot be listed is a holder: the job waits, never runs as if free', async () => {
  const dir = lock.lockDir(lock.THIS_PC);
  fs.mkdirSync(dir, { recursive: true });
  const back = refuse('readdirSync', (p) => path.resolve(p) === path.resolve(dir));
  let free = null;
  try { free = await lock.holdTestMachine(lock.THIS_PC, 'check', 'next job', { alone: true, waitMs: WAIT, stepMs: STEP, say: () => {} }); }
  finally { back(); if (free) free(); }
  assert.equal(free, null);
});

function liveParent(name) {
  const parent = sleeper();
  const dir = lock.lockDir(lock.THIS_PC);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `check-${parent.pid}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: parent.pid, side: 'check', tool: name, at: Date.now() - 60000 }));
  return { parent, file, dir, mark: `${lock.THIS_PC}/${parent.pid}` };
}

test('round 2: a parent that ends before the child\'s lock file is written: the child takes the lock the normal way and waits for the other job', async () => {
  const p = liveParent('parent round');
  const other = liveParent('other job');
  fs.rmSync(other.file, { force: true });
  const own = path.join(p.dir, `proof-${process.pid}.json`);
  const realRename = fs.renameSync;
  // While the child writes its file, the parent ends and another job takes this PC.
  fs.renameSync = function (from, to, ...rest) {
    if (to === own) { fs.rmSync(p.file, { force: true }); fs.writeFileSync(other.file, JSON.stringify({ pid: other.parent.pid, side: 'check', tool: 'other job', at: Date.now() - 30000 })); }
    return realRename.call(this, from, to, ...rest);
  };
  process.env[lock.HELD_ENV] = p.mark;
  const WAIT = 1500;
  try {
    const free = await lock.holdTestMachine(lock.THIS_PC, 'proof', 'child proof', { alone: true, waitMs: WAIT, stepMs: 100, say: () => {} });
    assert.equal(free, null, 'the child did not go on beside the other job');
  } finally {
    fs.renameSync = realRename;
    delete process.env[lock.HELD_ENV];
    for (const x of [p, other]) { fs.rmSync(x.file, { force: true }); x.parent.kill(); }
  }
});

test('round 2: two inherited holds taken at once share one file and one counter', async () => {
  const p = liveParent('parent round');
  process.env[lock.HELD_ENV] = p.mark;
  const own = path.join(p.dir, `proof-${process.pid}.json`);
  try {
    const [a, b] = await Promise.all([1, 2].map(() => lock.holdTestMachine(lock.THIS_PC, 'proof', 'child proof', { alone: true, say: () => {} })));
    assert.equal(typeof a, 'function');
    assert.equal(typeof b, 'function');
    a();
    assert.ok(fs.existsSync(own), 'the first release leaves the file of the hold still taken');
    b();
    assert.ok(!fs.existsSync(own), 'the last release removes it');
  } finally { delete process.env[lock.HELD_ENV]; fs.rmSync(p.file, { force: true }); p.parent.kill(); }
});

function repo(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  return dir;
}
// A command that starts a helper (it ignores a plain stop request and ends by itself after 20 s), writes the helper's
// process number, then either hangs (`hang`) or ends at once.
function helperCommand(pidFile, hang) {
  const helper = "process.on('SIGTERM', () => {}); setTimeout(() => {}, 20000);";
  return `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helper)}], { stdio: 'ignore' }); require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); ${hang ? 'setTimeout(() => {}, 60000);' : 'c.unref();'}`;
}
const thisPcFiles = () => { try { return fs.readdirSync(lock.lockDir(lock.THIS_PC)).filter((n) => n.endsWith(`-${process.pid}.json`)); } catch { return []; } };

test('C11, C10: a timeout stops the whole tree of the command, and this PC is freed only once it is gone', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const dir = repo('c11');
  const pidFile = path.join(root, 'c11-helper.pid');
  const r = await evidence.runCommand({ executable: process.execPath, args: ['-e', helperCommand(pidFile, true)], cwd: dir, outputRoot: path.join(root, 'c11-out'), timeoutMs: 3000, note: () => {} });
  assert.equal(r.reason, 'Timed out');
  const helper = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(helper > 0);
  assert.equal(alive(helper), false, 'the helper the command started is gone when the check returns');
  assert.deepEqual(thisPcFiles(), [], 'this PC is free once the whole tree is gone');
});

test('C10 (macOS, Linux): a process of its group still running when the command ends: never signalled, the run FAILS and this PC stays locked', { skip: process.platform === 'win32' && 'Windows: no process group; the run\'s job box ends a process left after a normal end (v161-win-job)' }, async () => {
  dropKept();
  const dir = repo('c10');
  const pidFile = path.join(root, 'c10-helper.pid');
  try {
    const r = await evidence.runCommand({ executable: process.execPath, args: ['-e', helperCommand(pidFile, false)], cwd: dir, outputRoot: path.join(root, 'c10-out'), timeoutMs: 30000, note: () => {} });
    assert.equal(r.status, 'failed', JSON.stringify(r.reason));
    assert.equal(r.nativeExitCode, 0, 'the command itself exited 0');
    const helper = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.equal(alive(helper), true, 'nothing is sent to the group after the command ended');
    assert.equal(keptFiles().length, 1, 'this PC stays locked by a kept file');
    const kept = JSON.parse(fs.readFileSync(path.join(lock.lockDir(lock.THIS_PC), keptFiles()[0]), 'utf8'));
    assert.equal(kept.groups.length, 1, 'it names the command\'s group, whose helper still lives');
    assert.equal(await lock.holdTestMachine(lock.THIS_PC, 'check', 'next job', { alone: true, waitMs: WAIT, stepMs: STEP, say: () => {} }), null, 'the next job waits while the helper lives');
    assert.deepEqual(thisPcFiles(), []);
  } finally { dropKept(); }
});

test('round 3 (macOS, Linux): a kept lock that cannot be written: the check holds this PC itself until its processes have ended', { skip: process.platform === 'win32' && 'Windows: no process group; the run\'s job box ends a process left after a normal end (v161-win-job)' }, async () => {
  dropKept();
  const dir = repo('r3-nokept');
  // A helper in the command's group that ignores a plain stop and ends by itself after 6 s; the command ends at once, and
  // no kept lock file can be written (refuse, in this process: the run's own write).
  const helper = "process.on('SIGTERM', () => {}); setTimeout(() => {}, 6000);";
  const script = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(helper)}], { stdio: 'ignore' }).unref();`;
  const said = [], began = Date.now();
  const back = refuse('writeFileSync', (p) => path.basename(p).startsWith('kept-'));
  try {
    const r = await evidence.runCommand({ executable: process.execPath, args: ['-e', script], cwd: dir, outputRoot: path.join(root, 'r3-nokept-out'), note: (l) => said.push(l) });
    assert.equal(r.status, 'failed');
    assert.ok(said.some((l) => /^LOCK KEPT: no file could be written, so this check holds this PC until they end/.test(l)), said.join('\n'));
    assert.ok(Date.now() - began >= 5000, 'it returned only once the helper had ended');
    assert.deepEqual(keptFiles(), []);
  } finally { back(); dropKept(); }
});
