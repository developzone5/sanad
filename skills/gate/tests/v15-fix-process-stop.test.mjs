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

test('D11: a stopped run some of whose processes may still be alive gets no replacement; the job ends with no result', async () => {
  const wait = path.join(root, 'd11-suite-wait.json');
  fs.writeFileSync(wait, JSON.stringify({ kind: 'sanad-suite-wait', runId: 'r1', startedAt: new Date().toISOString(), doneAt: null, waits: [] }));
  const said = [];
  let runs = 0;
  const result = await stale.runFresh(async () => { runs++; return { status: 'stale', runId: 'r1', leftAlive: true, source: { treeAfter: 'b'.repeat(40) } }; },
    {}, { waitFile: wait, treeOf: () => 'x', say: (l) => said.push(l) });
  assert.equal(runs, 1, 'no new run starts beside processes that may still be alive');
  assert.equal(result.status, 'stale');
  assert.ok(said.some((l) => /^STALE RUN: .*may still be alive.*; no result is counted$/.test(l)), said.join('\n'));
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

test('C10 (macOS, Linux): a process of the command still running when it ends is stopped with its group before this PC is freed', { skip: process.platform === 'win32' && 'Windows: no process group; taskkill /T reaches the tree only while the command runs (CI proves this case)' }, async () => {
  const dir = repo('c10');
  const pidFile = path.join(root, 'c10-helper.pid');
  const r = await evidence.runCommand({ executable: process.execPath, args: ['-e', helperCommand(pidFile, false)], cwd: dir, outputRoot: path.join(root, 'c10-out'), timeoutMs: 30000, note: () => {} });
  assert.equal(r.status, 'passed', JSON.stringify(r.reason));
  const helper = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.equal(alive(helper), false, 'the leftover helper is gone before the check returns');
  assert.deepEqual(thisPcFiles(), []);
});
