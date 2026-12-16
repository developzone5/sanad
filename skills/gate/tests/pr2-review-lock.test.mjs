// PR 2 review, F1 and F2 (2026-12-12).
// F1: a run touches its own lock files between long synchronous steps (touchHeld), beside its worker-thread heartbeat.
// F2: pre-review's build and the build the plan stop starts in the background ran without this PC's lock. Now a build in
// pre-review holds this PC alone while it runs, and `node test-machine-lock.mjs run -- <command>` runs a command under it.
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
// Namespace imports: on code without an export a test fails by an assertion, never by a load error.
import * as lock from '../scripts/test-machine-lock.mjs';
import * as pre from '../scripts/pre-review.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const LOCK_FILE = path.join(scripts, 'test-machine-lock.mjs');
const LOCK = pathToFileURL(LOCK_FILE).href;
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-review-lock-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'check-locks');
after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanEnv = () => { const env = { ...process.env }; delete env[lock.HELD_ENV || 'SANAD_MACHINE_HELD']; return env; };
const lockFiles = () => { try { return fs.readdirSync(lock.lockDir(lock.THIS_PC)).filter((n) => n.endsWith('.json')); } catch { return []; } };

// A child process that holds THIS_PC alone on `side`, prints HELD, and keeps it until it is stopped.
async function holder(side) {
  const script = path.join(root, `holder-${side}-${process.hrtime.bigint()}.mjs`);
  fs.writeFileSync(script, `import { holdTestMachine, THIS_PC } from ${JSON.stringify(LOCK)};
const free = await holdTestMachine(THIS_PC, ${JSON.stringify(side)}, 'other heavy', { alone: true, waitMs: 2000, stepMs: 50, say: () => {} });
console.log(free ? 'HELD' : 'NONE'); setInterval(() => {}, 1000);
`);
  const child = spawn(process.execPath, [script], { env: cleanEnv(), stdio: ['ignore', 'pipe', 'inherit'] });
  const first = await new Promise((resolve) => { let out = ''; child.stdout.on('data', (d) => { out += d; if (/\n/.test(out)) resolve(out.trim()); }); child.on('exit', () => resolve(out.trim())); });
  assert.equal(first, 'HELD');
  let ended = 0;
  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) { ended = ended || Date.now(); return resolve(); }
    child.on('exit', () => { ended = Date.now(); resolve(); });
    child.kill();
  });
  return { child, stop, ended: () => ended };
}

test('F1: touchHeld touches the lock files this process holds', async () => {
  assert.equal(typeof lock.touchHeld, 'function', 'touchHeld is exported');
  const free = await lock.holdTestMachine(lock.THIS_PC, 'proof', 'toucher', { alone: true, say: () => {} });
  assert.equal(typeof free, 'function');
  try {
    const file = path.join(lock.lockDir(lock.THIS_PC), `proof-${process.pid}.json`);
    const then = new Date(Date.now() - 60000);
    fs.utimesSync(file, then, then);
    lock.touchHeld();
    assert.ok(Date.now() - fs.statSync(file).mtimeMs < 5000, 'the held file was not touched');
  } finally { free(); }
  lock.touchHeld();   // nothing held: nothing to touch, no error
  assert.deepEqual(lockFiles(), []);
});

// A repository whose build (sanad.build "web|node build.js") writes what it sees: the holder it inherits, and when it ran.
function buildRepo() {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (n, t) => { fs.mkdirSync(path.dirname(path.join(repo, n)), { recursive: true }); fs.writeFileSync(path.join(repo, n), t); };
  const seen = path.join(root, `build-seen-${process.hrtime.bigint()}.json`);
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  write('web/build.js', `const held = process.env.SANAD_MACHINE_HELD || '';
require('fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ held, at: Date.now() }));
console.log(held ? 'built under ' + held : 'built without this PC\\'s lock'); process.exit(held ? 0 : 1);
`);
  write('web/src/a.js', 'export const a = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('branch', 'base');
  git('config', '--add', 'sanad.build', 'web|node build.js');
  write('web/src/a.js', 'export const a = 2;\n');
  return { repo, seen };
}

test('F2: a build in pre-review runs under this PC\'s lock: the build inherits the hold, and the hold ends with it', async () => {
  const { repo, seen } = buildRepo();
  const r = await pre.preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, part: 'code' });
  assert.match(r.text, /✓ build web/, r.text);
  assert.equal(JSON.parse(fs.readFileSync(seen, 'utf8')).held, `${lock.THIS_PC}/${process.pid}`, 'the build ran without this PC\'s lock');
  assert.equal(process.env.SANAD_MACHINE_HELD, undefined, 'the hold stayed after pre-review');
  assert.deepEqual(lockFiles(), [], 'the lock file stayed after pre-review');
});

test('F2: a build in pre-review waits while a proof holds this PC, and runs once it ends', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const { repo, seen } = buildRepo();
  const proof = await holder('proof');
  const running = pre.preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, part: 'code' });
  try {
    await sleep(1500);
    assert.ok(!fs.existsSync(seen), 'the build ran beside the proof on this PC');
  } finally { await proof.stop(); }
  const r = await running;
  assert.match(r.text, /✓ build web/, r.text);
  assert.ok(JSON.parse(fs.readFileSync(seen, 'utf8')).at >= proof.ended(), 'the build started before the proof ended');
});

test('F2: test-machine-lock.mjs run -- <command> runs the command under this PC\'s lock and exits with its code', () => {
  // Several words: a program and its arguments.
  const prog = spawnSync(process.execPath, [LOCK_FILE, 'run', '--', process.execPath, '-e', 'console.log(process.env.SANAD_MACHINE_HELD || "none"); process.exit(3)'], { encoding: 'utf8', env: cleanEnv() });
  assert.equal(prog.status, 3, prog.stdout + prog.stderr);
  assert.match(prog.stdout.trim(), new RegExp(`^\\.this-pc/${prog.pid}$`), 'the command did not run under this PC\'s lock');
  // One word: a shell line, as the plan stop prints it (cd <repo> && <build>).
  const line = spawnSync(process.execPath, [LOCK_FILE, 'run', '--', 'echo "held $SANAD_MACHINE_HELD" && exit 4'], { encoding: 'utf8', env: cleanEnv() });
  assert.equal(line.status, 4, line.stdout + line.stderr);
  assert.match(line.stdout, /^held \.this-pc\/\d+$/m);
  assert.deepEqual(lockFiles(), [], 'the lock file stayed after the command');
  // No command: a usage error, nothing runs.
  const none = spawnSync(process.execPath, [LOCK_FILE, 'run', '--'], { encoding: 'utf8', env: cleanEnv() });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /usage: node test-machine-lock\.mjs run -- <command>/);
});

test('F2: test-machine-lock.mjs run waits while another heavy job holds this PC', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const proof = await holder('proof');
  let code = null, out = '';
  const run = spawn(process.execPath, [LOCK_FILE, 'run', '--', process.execPath, '-e', 'console.log("ran at " + Date.now())'], { env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  run.stdout.on('data', (d) => { out += d; });
  run.stderr.on('data', (d) => { out += d; });
  const exited = new Promise((resolve) => run.on('exit', (c) => { code = c; resolve(); }));
  try {
    await sleep(1500);
    assert.equal(code, null, `the command ran beside the proof:\n${out}`);
    assert.match(out, /waiting for the other heavy run \(pid \d+\) on this PC to end: one heavy job at a time/);
    assert.doesNotMatch(out, /ran at/);
  } finally { await proof.stop(); }
  await exited;
  assert.equal(code, 0, out);
  assert.ok(Number(/ran at (\d+)/.exec(out)[1]) >= proof.ended(), 'the command ran before the proof ended');
});
