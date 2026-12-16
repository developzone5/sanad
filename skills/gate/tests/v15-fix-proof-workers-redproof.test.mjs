import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 12, red-proof part: C1, F15): when the hold hands a worker count (holdToLimit
// `workers` > 0: free memory under the floor, or macOS), every test command of the proof goes through cores.mjs workerArgs
// with it, and the side-by-side copies (--parallel, --warm) are at most that many. Before, red-proof printed the hold's line
// and dropped the count: 4 copies ran at once, each runner with its own default workers, on a PC under the memory floor.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-proof-workers-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const tmp = path.join(root, 'tmp');
fs.mkdirSync(tmp);
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
// Not inside a test run (holdToLimit holds nothing for a tool another test started), and the copies stay in this folder.
const env = Object.fromEntries(Object.entries({
  ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'), SANAD_CODEX_DIR: path.join(root, 'codex'),
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp,
}).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));

function repoOf() {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'src', 'old.test.cjs'), "const test = require('node:test');\ntest('older', () => {});\n");
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  // The free memory is always under this floor: the hold hands one worker.
  git('config', 'sanad.memoryFloor', '999999999');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), "const test = require('node:test');\nconst assert = require('node:assert');\ntest('is two', () => { assert.strictEqual(require('../app.cjs'), 2); });\n");
  git('add', '--all'); git('commit', '-qm', 'fix');
  return repo;
}

test('[C1][F15] under the memory floor every test command gets one worker, and four asked copies become one', () => {
  const repo = repoOf();
  const r = spawnSync(process.execPath, [script, '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--parallel', '4',
    '--', process.execPath, '--test', 'src/a.test.cjs'], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env });
  assert.match(r.stdout, /MEMORY: .* under the floor/, r.stdout + r.stderr);
  assert.match(r.stdout, /CORES: node --test runs with --test-concurrency=1 \(the worker count\)/, r.stdout + r.stderr);
  // Round 2 (family 12: F26, C17): still in kept copies, one at a time; the working folder is never swapped.
  assert.match(r.stdout, /run\(s\), 1 at a time, each in its own copy/, 'one copy at a time, in the kept copies');
  assert.doesNotMatch(r.stdout, /RED-PROOF: backups in /, 'no file of the working folder is swapped');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});