import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// 2026-12-12 (review of PR 2, F13, the session-start part): a relative or in-repository SANAD_STATE_DIR made session-start
// write its record of the retired-setting lines (sanad-retired-said.json) inside the project. The state folder is now made
// absolute, and the record is not written when it is inside the session's repository; the line is still said.
// Real git repositories, the real session-start.js in a child process, a private global config.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr2-review-state-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const LINE = 'Sanad setting sanad.stopRound is no longer used: review rounds now go on until every note is closed.';
let cases = 0;
function setup() {
  const dir = path.join(root, 'case' + (++cases));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const globalConfig = path.join(dir, 'global.gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of Object.keys(env)) if (/^GIT_CONFIG(?:$|_COUNT$|_KEY_|_VALUE_|_PARAMETERS$)/.test(k) || /^GIT_(?:DIR|WORK_TREE)$/.test(k)) delete env[k];
  delete env.CLAUDE_PLUGIN_ROOT;
  delete env.CLAUDE_PLUGIN_DATA;
  delete env.SANAD_STATE_DIR;
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '--initial-branch=main');
  git('config', 'sanad.stopRound', '2');
  // state: the SANAD_STATE_DIR value as set; runIn: the folder the hook process runs in (the host runs it in the project).
  const start = ({ sid, state, runIn = repo }) => {
    const r = spawnSync(process.execPath, [path.join(hooks, 'session-start.js')], { cwd: runIn, input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: sid, cwd: repo }), env: { ...env, SANAD_STATE_DIR: state }, encoding: 'utf8', windowsHide: true });
    const out = String(r.stdout || '');
    let context = out;
    if (out.startsWith('{')) { const j = JSON.parse(out); context = (j.hookSpecificOutput && j.hookSpecificOutput.additionalContext) || ''; }
    return { status: r.status, out, retired: context.split(/\r?\n/).filter((l) => l.startsWith('Sanad setting ')) };
  };
  return { dir, repo, git, start };
}

test('a relative state folder, resolved inside the repository: the line is said and nothing is written into the project', () => {
  const { repo, git, start } = setup();
  const r = start({ sid: 'rel', state: 'sanad-state' });
  assert.equal(r.status, 0);
  assert.deepEqual(r.retired, [LINE], r.out);
  assert.ok(!fs.existsSync(path.join(repo, 'sanad-state')), 'no state folder inside the repository');
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '', 'the project is untouched');
  // With no record kept, the next start of the same session says it again (twice is better than never).
  assert.deepEqual(start({ sid: 'rel', state: 'sanad-state' }).retired, [LINE]);
});

test('an absolute state folder inside the repository is not written either', () => {
  const { repo, git, start } = setup();
  const inside = path.join(repo, 'tools', '.sanad');
  assert.deepEqual(start({ sid: 'abs', state: inside }).retired, [LINE]);
  assert.ok(!fs.existsSync(inside), 'no state folder inside the repository');
  assert.equal(git('status', '--porcelain', '--untracked-files=all'), '');
});

test('a relative state folder outside the repository is made absolute and kept: once per session, as before', () => {
  const { dir, repo, start } = setup();
  // The hook runs in the folder above the repository: "state-rel" lands beside it, not in it.
  assert.deepEqual(start({ sid: 'out', state: 'state-rel', runIn: dir }).retired, [LINE]);
  assert.ok(fs.existsSync(path.join(dir, 'state-rel', 'sanad-retired-said.json')), 'the record is kept outside the repository');
  assert.deepEqual(start({ sid: 'out', state: 'state-rel', runIn: dir }).retired, [], 'said once per session');
  assert.ok(!fs.existsSync(path.join(repo, 'state-rel')));
});
