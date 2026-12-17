import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-12 (owner, PR 2 item 8: "An old setting that was deleted gets one clear line naming its replacement, shown
// once, and it never blocks the work."): the old slow path's switches sanad.stopRound, sanad.lateCheckLines and
// sanad.outsideList retire. Each one still set, in any scope, gets one plain line from session start, on screen and in
// the context, once per session. Real git repositories, the real session-start.js in a child process, a private global
// config and a temp SANAD_STATE_DIR per case.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr2-retired-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const LINE = {
  stopRound: 'Sanad setting sanad.stopRound is no longer used: review rounds now go on until every note is closed.',
  lateCheckLines: 'Sanad setting sanad.lateCheckLines is no longer used: the second look no longer waits for check lines.',
  outsideList: 'Sanad setting sanad.outsideList is no longer used: items outside the ticket go to the one backlog file.',
};
let cases = 0;
function setup() {
  const dir = path.join(root, 'case' + (++cases));
  const repo = path.join(dir, 'repo'), plain = path.join(dir, 'plain'), state = path.join(dir, 'state');
  for (const d of [repo, plain, state]) fs.mkdirSync(d, { recursive: true });
  const globalConfig = path.join(dir, 'global.gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state };
  for (const k of Object.keys(env)) if (/^GIT_CONFIG(?:$|_COUNT$|_KEY_|_VALUE_|_PARAMETERS$)/.test(k) || /^GIT_(?:DIR|WORK_TREE)$/.test(k)) delete env[k];
  // Never the plugin's own variables: with both set, session-start.js runs the setup step on the real home.
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.CLAUDE_PLUGIN_DATA;
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }).trim();
  git('init', '-q', '--initial-branch=main');
  // 2026-12-15 (owner, 1.5.0 item 32): the notice is said once per plugin version; `ver` is that version (the test seam).
  const start = ({ sid = 'sess-' + cases, cwd = repo, ver = '1.0.0', extraEnv = {} } = {}) => {
    const r = spawnSync(process.execPath, [path.join(hooks, 'session-start.js')], { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: sid, cwd }), env: { ...env, SANAD_PLUGIN_VERSION: ver, ...extraEnv }, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    const out = String(r.stdout || '');
    let screen = '', context = out;
    if (out.startsWith('{')) { const j = JSON.parse(out); screen = j.systemMessage || ''; context = (j.hookSpecificOutput && j.hookSpecificOutput.additionalContext) || ''; }
    const retired = context.split(/\r?\n/).filter((l) => l.startsWith('Sanad setting '));
    return { status: r.status, out, screen, context, retired };
  };
  return { dir, repo, plain, state, env, git, start };
}

test('a retired key still set gets one plain line naming its replacement, on screen and in the context; it is no switch', () => {
  const { git, start } = setup();
  git('config', 'sanad.stopRound', '2');
  const r = start();
  assert.equal(r.status, 0);
  assert.deepEqual(r.retired, [LINE.stopRound], r.out);
  assert.ok(r.screen.includes(LINE.stopRound), 'the developer sees it: ' + r.out);
  assert.ok(!r.context.includes('Owner switch on: sanad.stopRound') && !r.context.includes('Owner switch invalid'), 'sanad.stopRound is no owner switch any more');
  assert.ok(r.context.includes('Branch: '), 'the session start still prints its git state');
});

// 2026-12-15 (owner, 1.5.0 item 32: "Print it once per plugin version"): it was once per session; now a new session of the
// same version says nothing, and a new version says it again.
test('once per plugin version: a later start of the same version says nothing again, any session; a new version says it again', () => {
  const { git, start } = setup();
  git('config', 'sanad.stopRound', '3');   // the old default is still a retired key that is set
  assert.deepEqual(start({ sid: 'one' }).retired, [LINE.stopRound]);
  const again = start({ sid: 'one' });
  assert.deepEqual(again.retired, []);
  assert.ok(!again.out.startsWith('{'), 'nothing for the screen: plain text, as before');
  assert.deepEqual(start({ sid: 'two' }).retired, [], 'a new session of the same version says nothing');
  // A key set later under the same version is said once too.
  git('config', 'sanad.outsideList', 'C:/notes/outside.md');
  assert.deepEqual(start({ sid: 'one' }).retired, [LINE.outsideList]);
  assert.deepEqual(start({ sid: 'three', ver: '1.0.1' }).retired, [LINE.stopRound, LINE.outsideList], 'a new version says it again');
});

test('every scope counts, also outside a git repository, in one fixed order', () => {
  const { git, plain, start } = setup();
  git('config', '--global', 'sanad.outsideList', 'x');
  git('config', '--global', 'sanad.lateCheckLines', 'false');
  git('config', 'sanad.stopRound', '2');
  // One version per start (item 32: the line is said once per version).
  assert.deepEqual(start({ sid: 'in-repo', ver: '1.0.1' }).retired, [LINE.stopRound, LINE.lateCheckLines, LINE.outsideList]);
  assert.deepEqual(start({ sid: 'outside', cwd: plain, ver: '1.0.2' }).retired, [LINE.lateCheckLines, LINE.outsideList], 'the global keys, read outside a repository');
  const command = start({ sid: 'cmd', cwd: plain, ver: '1.0.3', extraEnv: { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'sanad.stopRound', GIT_CONFIG_VALUE_0: '4' } });
  assert.deepEqual(command.retired, [LINE.stopRound, LINE.lateCheckLines, LINE.outsideList]);
});

test('no retired key set: no line; a state folder that cannot be written still says it and never stops the start', () => {
  const { dir, git, start } = setup();
  git('config', 'sanad.testsOnlyLane', 'true');
  const none = start();
  assert.equal(none.status, 0);
  assert.deepEqual(none.retired, []);
  assert.ok(!none.out.startsWith('{'));
  git('config', 'sanad.lateCheckLines', 'true');
  const blocked = path.join(dir, 'not-a-folder');
  fs.writeFileSync(blocked, 'a file where the state folder should be');
  const r = start({ sid: 'nowrite', extraEnv: { SANAD_STATE_DIR: blocked } });
  assert.equal(r.status, 0);
  assert.deepEqual(r.retired, [LINE.lateCheckLines]);
  assert.ok(r.context.includes('Owner switch on: sanad.testsOnlyLane'), 'the other lines are still printed');
});
