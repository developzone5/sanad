// PR 2 items 1 and 10 (D1): on this PC a proof (red-proof.mjs, --warm included) and a check run through evidence.mjs
// are heavy jobs, one at a time: each waits while the other holds this PC, with or without a second PC.
import './safe-env.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runCommand } from '../scripts/evidence.mjs';
// A namespace import: on code without these exports each test fails by its first assertion, never by a load error.
import * as lock from '../scripts/test-machine-lock.mjs';
const { THIS_PC, HELD_ENV } = lock;
const exported = () => {
  assert.equal(typeof lock.THIS_PC, 'string', 'THIS_PC is exported');
  assert.equal(typeof lock.HELD_ENV, 'string', 'HELD_ENV is exported');
};

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const LOCK = pathToFileURL(path.join(scripts, 'test-machine-lock.mjs')).href;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-proof-heavy-'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'check-locks');
const emptyConfig = path.join(root, 'gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
const gitEnv = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
const repos = [];
after(() => {
  for (const repo of repos) execFileSync(process.execPath, [path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--drop-copies'], { env: { ...process.env, ...gitEnv }, stdio: 'ignore' });
  fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  repos.push(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...gitEnv } }).trim();
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'app.test.mjs'), "import test from 'node:test';\ntest('app', () => {});\n");
  git('add', '-A'); git('commit', '-qm', 'base');
  return repo;
}

// A child process that holds THIS_PC alone on `side` until it is stopped.
async function holder(side) {
  const script = path.join(root, `holder-${side}-${process.hrtime.bigint()}.mjs`);
  fs.writeFileSync(script, `import { holdTestMachine } from ${JSON.stringify(LOCK)};
const free = await holdTestMachine(${JSON.stringify(THIS_PC)}, ${JSON.stringify(side)}, 'other heavy', { alone: true, waitMs: 2000, stepMs: 50, say: () => {} });
console.log(free ? 'HELD' : 'NONE'); setInterval(() => {}, 1000);
`);
  const env = { ...process.env };
  delete env[HELD_ENV];
  const child = spawn(process.execPath, [script], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const first = await new Promise((resolve) => { let out = ''; child.stdout.on('data', (d) => { out += d; if (/\n/.test(out)) resolve(out.trim()); }); child.on('exit', () => resolve(out.trim())); });
  assert.equal(first, 'HELD');
  return () => new Promise((resolve) => { if (child.exitCode !== null) return resolve(); child.on('exit', resolve); child.kill(); });
}

const until = async (cond, ms = 20000) => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 50)); } return true; };

test('red-proof --warm waits while a test run holds this PC (one PC, no second PC), then warms', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  exported();
  const repo = fixture();
  const stop = await holder('check');
  let out = '', code = null;
  const proof = spawn(process.execPath, [path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--warm', '--parallel', '1', '--', process.execPath, '--test'], { cwd: repo, env: { ...process.env, ...gitEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  proof.stdout.on('data', (d) => { out += d; });
  proof.stderr.on('data', (d) => { out += d; });
  const exited = new Promise((resolve) => proof.on('exit', (c) => { code = c; resolve(); }));
  try {
    assert.ok(await until(() => /on this PC to end: one heavy job at a time/.test(out) || code !== null), out);
    assert.match(out, /waiting for the other heavy run \(pid \d+\) on this PC to end: one heavy job at a time/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(code, null, `the proof ended beside the test run:\n${out}`);
    assert.doesNotMatch(out, /warming/, 'the proof touched its copies beside the test run');
  } finally { await stop(); }
  await exited;
  assert.equal(code, 0, out);
  assert.match(out, /WARM ✓/);
});

test('an evidence check waits while a proof holds this PC; the command it runs inherits the hold', async () => {
  exported();
  const repo = fixture();
  const stop = await holder('proof');
  let settled = false;
  const running = runCommand({ executable: process.execPath, args: ['-e', `console.log(process.env.${HELD_ENV} || 'none')`], cwd: repo, outputRoot: path.join(root, 'checks') });
  running.then(() => { settled = true; }, () => { settled = true; });
  try {
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(settled, false, 'the check ran beside the proof on this PC');
  } finally { await stop(); }
  const result = await running;
  assert.equal(result.status, 'passed');
  assert.equal(fs.readFileSync(result.stdout, 'utf8').trim(), `${THIS_PC}/${process.pid}`, 'the check\'s command does not carry the hold to its own children');
  assert.equal(process.env[HELD_ENV], undefined, 'the hold stayed after the check ended');
});
