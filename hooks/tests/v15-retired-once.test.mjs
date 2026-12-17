import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-15 (owner, 1.5.0 item 32): "The notice about retired settings lines (sanad.stopRound, sanad.lateCheckLines) prints
// at the start of every session. Print it once per plugin version." Real git repositories, the real session-start.js in a
// child process, a private global config and a temp SANAD_STATE_DIR per case (never the real ~/.claude). The plugin version
// is the test seam SANAD_PLUGIN_VERSION, or the plugin's own .claude-plugin/plugin.json when it is not set.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-v15-retired-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const LINE = {
  stopRound: 'Sanad setting sanad.stopRound is no longer used: review rounds now go on until every note is closed.',
  lateCheckLines: 'Sanad setting sanad.lateCheckLines is no longer used: the second look no longer waits for check lines.',
};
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
  delete env.SANAD_PLUGIN_VERSION;
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }).trim();
  git('init', '-q', '--initial-branch=main');
  const start = (sid, version) => {
    const r = spawnSync(process.execPath, [path.join(hooks, 'session-start.js')], { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: sid, cwd: repo }),
      env: version ? { ...env, SANAD_PLUGIN_VERSION: version } : env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    let context = String(r.stdout || '');
    if (context.startsWith('{')) { const j = JSON.parse(context); context = (j.hookSpecificOutput && j.hookSpecificOutput.additionalContext) || ''; }
    return { status: r.status, out: String(r.stdout || ''), retired: context.split(/\r?\n/).filter((l) => l.startsWith('Sanad setting ')) };
  };
  return { state, git, start };
}

test('[1.5.0 item 32] shown on the first session of a version, not on the second, shown again after the version changes', () => {
  const { state, git, start } = setup();
  git('config', 'sanad.stopRound', '2');
  git('config', 'sanad.lateCheckLines', 'true');
  const first = start('session-a', '1.5.0');
  assert.equal(first.status, 0, first.out);
  assert.deepEqual(first.retired, [LINE.stopRound, LINE.lateCheckLines], first.out);
  const second = start('session-b', '1.5.0');
  assert.equal(second.status, 0, second.out);
  assert.deepEqual(second.retired, [], 'a second session of the same version said it again: ' + second.out);
  assert.deepEqual(start('session-a', '1.5.0').retired, [], 'a resume of the first session said it again');
  const next = start('session-c', '1.6.0');
  assert.deepEqual(next.retired, [LINE.stopRound, LINE.lateCheckLines], 'a new version says it again: ' + next.out);
  assert.deepEqual(start('session-d', '1.6.0').retired, [], 'once for the new version too');
  // One version entry is kept, in Sanad's own state folder.
  const said = JSON.parse(fs.readFileSync(path.join(state, 'sanad-retired-said.json'), 'utf8'));
  assert.deepEqual(Object.keys(said).filter((k) => k.startsWith('version:')), ['version:1.6.0'], JSON.stringify(said));
});

test('[1.5.0 item 32] a key set later in the same version is said once; with no seam the plugin\'s own version is read', () => {
  const { git, start } = setup();
  git('config', 'sanad.stopRound', '2');
  assert.deepEqual(start('one').retired, [LINE.stopRound], 'the real plugin.json version');
  assert.deepEqual(start('two').retired, [], 'a second session of the installed version');
  git('config', 'sanad.lateCheckLines', 'false');
  assert.deepEqual(start('three').retired, [LINE.lateCheckLines], 'only the key not said yet for this version');
  assert.deepEqual(start('four').retired, []);
});
