import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-12 (Codex review PR 110, F21, F22): the retired-setting line of session start. Its record is never written inside
// the repository when the repository root cannot be read (F21), and sessions that start together keep each other's
// entries (F22). Real git repositories, the real session-start.js in child processes, a private global config and a temp
// SANAD_STATE_DIR per case.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr2-codex-retired-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const LINE = 'Sanad setting sanad.stopRound is no longer used: review rounds now go on until every note is closed.';
let cases = 0;
function setup() {
  const dir = path.join(root, 'case' + (++cases));
  const repo = path.join(dir, 'repo'), state = path.join(dir, 'state');
  for (const d of [repo, state]) fs.mkdirSync(d, { recursive: true });
  const globalConfig = path.join(dir, 'global.gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state };
  for (const k of Object.keys(env)) if (/^GIT_CONFIG(?:$|_COUNT$|_KEY_|_VALUE_|_PARAMETERS$)/.test(k) || /^GIT_(?:DIR|WORK_TREE)$/.test(k)) delete env[k];
  // Never the plugin's own variables: with both set, session-start.js runs the setup step on the real home.
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.CLAUDE_PLUGIN_DATA;
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }).trim();
  git('init', '-q', '--initial-branch=main');
  git('config', 'sanad.stopRound', '2');
  const retired = (out) => {
    let context = String(out || '');
    if (context.startsWith('{')) { const j = JSON.parse(context); context = (j.hookSpecificOutput && j.hookSpecificOutput.additionalContext) || ''; }
    return context.split(/\r?\n/).filter((l) => l.startsWith('Sanad setting '));
  };
  const input = (sid) => JSON.stringify({ hook_event_name: 'SessionStart', session_id: sid, cwd: repo });
  const start = (sid, extraEnv = {}) => {
    const r = spawnSync(process.execPath, [path.join(hooks, 'session-start.js')], { input: input(sid), env: { ...env, ...extraEnv }, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    return { status: r.status, out: String(r.stdout || ''), retired: retired(r.stdout) };
  };
  const startAsync = (sid, extraEnv = {}) => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(hooks, 'session-start.js')], { env: { ...env, ...extraEnv }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', (status) => resolve({ status, out, retired: retired(out) }));
    child.stdin.end(input(sid));
  });
  return { repo, state, env, start, startAsync };
}

test('[codex 110 F21] the repository root cannot be read: the line is said and no record is written inside the repository', () => {
  const { repo, start } = setup();
  const inside = path.join(repo, '.sanad-state');
  // The repository-root read is out of time (the hook's own test seam for a step not run for time).
  const r = start('sess-unknown', { SANAD_STATE_DIR: inside, SANAD_SESSION_SKIP_STEPS: 'git rev-parse --show-toplevel' });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.retired, [LINE], r.out);
  assert.equal(fs.existsSync(path.join(inside, 'sanad-retired-said.json')), false, 'the record was written inside the repository');
  // The location not verified, nothing was saved: the next start of the session says it again (better twice than never).
  assert.deepEqual(start('sess-unknown', { SANAD_STATE_DIR: inside, SANAD_SESSION_SKIP_STEPS: 'git rev-parse --show-toplevel' }).retired, [LINE]);
  assert.equal(fs.existsSync(inside), false, 'a folder was made inside the repository');
});

// 2026-12-15 (owner, 1.5.0 item 32: "Print it once per plugin version"): the record is kept per plugin version, not per
// session. Sessions that start together under one version keep that version's one entry whole, so every later start of
// any of them says nothing again, and no temporary or lock file is left. (Starts that run at the very same moment may
// each say the line before the first one is saved: twice is better than never.)
test('[codex 110 F22] sessions that start together keep the version entry, so a later start of each says nothing again', async () => {
  const { state, start, startAsync } = setup();
  const ids = Array.from({ length: 10 }, (_, i) => 'together-' + i);
  const v = { SANAD_PLUGIN_VERSION: '7.7.7' };
  let said = 0;
  for (let round = 0; round < 2; round++) {
    const batch = ids.slice(round * 5, round * 5 + 5);
    const results = await Promise.all(batch.map((id) => startAsync(id, v)));
    for (const r of results) { assert.equal(r.status, 0, r.out); if (r.retired.length) { assert.deepEqual(r.retired, [LINE], r.out); said++; } }
  }
  assert.ok(said >= 1, 'the line was said at least once');
  const record = JSON.parse(fs.readFileSync(path.join(state, 'sanad-retired-said.json'), 'utf8'));
  assert.ok(record['version:7.7.7'] && record['version:7.7.7'].keys.includes('sanad.stopRound'), 'the version entry was lost: ' + JSON.stringify(record));
  for (const id of ids) assert.deepEqual(start(id, v).retired, [], 'a later start of ' + id + ' said the line again');
  assert.deepEqual(fs.readdirSync(state).filter((n) => n.endsWith('.tmp') || n.endsWith('.lock')), [], 'a temporary or lock file was left');
});
