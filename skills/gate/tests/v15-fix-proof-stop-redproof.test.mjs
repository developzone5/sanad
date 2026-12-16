import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 11, red-proof part: F13, C9): every run mode of red-proof.mjs (each run in its own
// copy, one after another, --warm, the test machine's ssh) stops every test process it started, through that process's own
// handle, when it is stopped (SIGINT, SIGTERM, Ctrl-Break), and only then exits (exit 2). A --round frees its hold of this PC
// only after its running proof has closed. Before, a proof that ran its copies side by side had no stop handler: it died at
// once and left its detached test processes running, so a --round freed this PC while those tests still ran.
// POSIX only: Windows delivers no SIGTERM a process can handle (Node's kill there ends the process at once); CI proves it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-proof-stop-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const tmp = path.join(root, 'tmp');
fs.mkdirSync(tmp);
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
const env = {
  ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'), SANAD_CODEX_DIR: path.join(root, 'codex'),
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp,
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function repoOf() {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  // Each run starts a test process of its own (it ends by itself after 30 s) and names it in a file, then waits.
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    'const fs = require("node:fs"), path = require("node:path"), { spawn } = require("node:child_process");',
    'const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });',
    'fs.writeFileSync(path.join(process.env.PID_DIR, String(c.pid)), "");',
    'setTimeout(() => process.exit(0), 30000);', ''].join('\n'));
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), "describe('app', () => {\n  it('is two', () => {});\n});\n");
  git('add', '--all'); git('commit', '-qm', 'fix');
  return repo;
}

test('[F13] a proof stopped by SIGTERM while its copies run side by side stops their test processes, then exits 2', { skip: process.platform === 'win32' && 'POSIX signals: CI proves it' }, async () => {
  const repo = repoOf();
  const pids = fs.mkdtempSync(path.join(root, 'pids-'));
  const proof = spawn(process.execPath, [script, '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--parallel', '2', '--', process.execPath, 'check.cjs'],
    { cwd: repo, env: { ...env, PID_DIR: pids }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  proof.stdout.on('data', (d) => { out += d; });
  proof.stderr.on('data', (d) => { out += d; });
  const closed = new Promise((resolve) => proof.on('close', (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 200 && !fs.readdirSync(pids).length; i++) await sleep(100);
  const started = fs.readdirSync(pids).map(Number);
  assert.ok(started.length > 0, 'a test process started: ' + out);
  proof.kill('SIGTERM');
  const end = await closed;
  assert.equal(end.code, 2, `exit ${end.code} / ${end.signal}: ${out}`);
  assert.match(out, /RED-PROOF: NOT PROVED ✗ — stopped by SIGTERM/);
  for (let i = 0; i < 20 && started.some(alive); i++) await sleep(100);
  assert.deepEqual(started.filter(alive), [], 'no test process of the proof is left running');
});
