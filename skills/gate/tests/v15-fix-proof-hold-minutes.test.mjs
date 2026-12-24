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
  askSecondPc(repo, { state, merged: true });   // merged: the test starts whole proofs (--breaks) too
  const dir = path.join(root, 'remote');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(root, 'hold.txt');
  fs.writeFileSync(path.join(dir, 'remote-sync.sh'), '#!/usr/bin/env bash\nprintf \'%s\' "${SANAD_SERVICES_HOLD_MINUTES:-unset}" > "$HOLD_OUT"\necho "FAILED: a stand-in"\nexit 1\n');
  const env = { ...base, SANAD_REMOTE_DIR: dir, HOLD_OUT: out };
  const run = (args, command = ['check.cjs']) => spawnSync(process.execPath, [script, '--repo', repo, ...args, '--', process.execPath, ...command], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 120000, env });
  return { run, held: () => fs.readFileSync(out, 'utf8') };
}

test('[B13] the sync to the second PC is given the proof\'s own upper limit in minutes', () => {
  const f = setup();
  const r = f.run(['--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--timeout-min', '3']);
  assert.match(r.stdout, /the test machine was not synced — FAILED: a stand-in/, r.stdout + r.stderr);
  const minutes = f.held();
  assert.match(minutes, /^\d+$/, `the sync was given no length: ${minutes}`);
  // Two runs (the old code, green), 3 minutes each, and the sync's 20 before. 2026-12-22 (Codex review of 1.6.5, A11): each
  // counted twice, with one more wave per halving from the default width, as the wait for the result counts them.
  const width = Math.max(2, Math.floor(os.cpus().length / 2));
  const waves = 2 * 2 + Math.ceil(Math.log2(width));
  assert.equal(Number(minutes), rp.SYNC_LIMIT_MS / 60000 + 3 * (waves + 2) + 10);
  assert.equal(Number(minutes), rp.remoteHoldMinutes(3, waves));
  // A longer run limit holds longer.
  f.run(['--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--timeout-min', '30']);
  assert.equal(Number(f.held()), rp.remoteHoldMinutes(30, waves));
  // 2026-12-23 (fourth read of 1.6.5): the named tests run alone twice in each copy their breaks run in, never more than twice
  // per break. Breaks of one named test in 2 copies: 2 more runs for one break, 4 more for three. Beside them the old code and green.
  for (const [count, alone] of [[1, 2], [3, 4]]) {
    const list = path.join(root, `breaks-${count}.json`);
    fs.writeFileSync(list, JSON.stringify([3, 4, 5].slice(0, count).map((n) => ({ name: `is ${n}`, file: 'app.cjs', find: 'module.exports = 2;', put: `module.exports = ${n};`, mustFail: ['is two'] }))));
    const sent = f.run(['--base', 'main', '--old', 'main', '--files', 'app.cjs', '--breaks', list, '--then-green', '--parallel', '2', '--timeout-min', '3'], ['--test', 'src/a.test.cjs']);
    assert.match(sent.stdout, /the test machine was not synced — FAILED: a stand-in/, sent.stdout + sent.stderr);
    assert.equal(Number(f.held()), rp.remoteHoldMinutes(3, rp.runsWithRetries(2 + count + alone, 2)), `${count} break(s)`);
  }
});
