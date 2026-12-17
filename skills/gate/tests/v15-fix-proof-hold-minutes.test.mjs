import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 17, red-proof part: B13): a proof sent to the second PC passes its own upper
// limit in minutes to the sync as SANAD_SERVICES_HOLD_MINUTES (the sync's limit and the longest wait for the result), so
// the second PC holds its services exactly as long as this proof may run, not remote-sync.sh's default of 120 minutes.
// A stand-in remote-sync.sh writes what it was given and fails: no ssh, no second PC, nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';
import * as rp from '../scripts/red-proof.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-proof-hold-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = path.join(root, 'state');
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));

function setup() {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const base = { ...process.env, SANAD_STATE_DIR: state, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' };
  delete base.SANAD_SERVICES_HOLD_MINUTES;
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: base }).trim();
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'check.cjs'), 'process.exit(0);\n');
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), "describe('app', () => {\n  it('is two', () => {});\n});\n");
  git('add', '--all'); git('commit', '-qm', 'fix');
  for (const [k, v] of [['sanad.remoteHost', 'pc-test'], ['sanad.remoteRepo', 'C:/r/repo']]) git('config', k, v);
  askSecondPc(repo, { state });
  const dir = path.join(root, 'remote');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(root, 'hold.txt');
  fs.writeFileSync(path.join(dir, 'remote-sync.sh'), '#!/usr/bin/env bash\nprintf \'%s\' "${SANAD_SERVICES_HOLD_MINUTES:-unset}" > "$HOLD_OUT"\necho "FAILED: a stand-in"\nexit 1\n');
  const env = { ...base, SANAD_REMOTE_DIR: dir, HOLD_OUT: out };
  const run = (args) => spawnSync(process.execPath, [script, '--repo', repo, ...args, '--', process.execPath, 'check.cjs'], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 120000, env });
  return { run, held: () => fs.readFileSync(out, 'utf8') };
}

test('[B13] the sync to the second PC is given the proof\'s own upper limit in minutes', () => {
  const f = setup();
  const r = f.run(['--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--timeout-min', '3']);
  assert.match(r.stdout, /the test machine was not synced — FAILED: a stand-in/, r.stdout + r.stderr);
  const minutes = f.held();
  assert.match(minutes, /^\d+$/, `the sync was given no length: ${minutes}`);
  // Two runs (the old code, green), 3 minutes each: the wait is 3 × (2 + 2) + 10 = 22 minutes, and the sync's 20 before.
  assert.equal(Number(minutes), rp.SYNC_LIMIT_MS / 60000 + 22);
  assert.equal(Number(minutes), rp.remoteHoldMinutes(3, 2));
  // A longer run limit holds longer.
  f.run(['--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--timeout-min', '30']);
  assert.equal(Number(f.held()), rp.remoteHoldMinutes(30, 2));
});
