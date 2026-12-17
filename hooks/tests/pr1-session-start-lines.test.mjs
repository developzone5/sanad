import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-11 (owner, PR 1): two session-start lines.
//  - The owner switch `sanad.attribution`: the value `allow` lets AI attribution lines through, so session start names it
//    like every other switch that is on; any other value keeps today's rule and prints no switch line.
//  - With no integration branch on origin, Claude asks the developer once and saves the typed answer with
//    skills/gate/scripts/integration.mjs save, so the next session knows it.
// Real git repositories, the real session-start.js in a child process, a private global git config and state folder.
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(hooks, '..').replace(/\\/g, '/');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr1-start-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(root + '/global.gitconfig', '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: root + '/global.gitconfig', GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: root + '/state' };
for (const k of Object.keys(env)) if (/^GIT_CONFIG(?:_COUNT$|_KEY_|_VALUE_|_PARAMETERS$)/.test(k) || k === 'CLAUDE_PLUGIN_ROOT' || k === 'CLAUDE_PLUGIN_DATA') delete env[k];

let cases = 0;
function setup() {
  const repo = root + '/repo' + ++cases;
  fs.mkdirSync(repo, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '--initial-branch=main');
  const start = () => {
    const r = spawnSync(process.execPath, [path.join(hooks, 'session-start.js')], { input: JSON.stringify({ cwd: repo }), env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    return String(r.stdout || '').split(/\r?\n/);
  };
  return { repo, git, start };
}

test('sanad.attribution = allow is named as an owner switch; another value is not', () => {
  const { git, start } = setup();
  git('config', 'sanad.attribution', 'allow');
  const line = start().find((l) => l.startsWith('Owner switch on: sanad.attribution'));
  assert.ok(line, 'the switch line is there');
  assert.match(line, /^Owner switch on: sanad\.attribution = allow \(this repository\) — AI attribution lines are allowed in commits and PRs/);
  git('config', 'sanad.attribution', 'deny');
  assert.equal(start().some((l) => l.startsWith('Owner switch on: sanad.attribution')), false, 'any other value keeps the rule and names no switch');
});

test('with no integration branch, the branch line says to ask once and save the typed answer', () => {
  const { repo, start } = setup();
  const line = start().find((l) => l.startsWith('Branch: '));
  assert.ok(line, 'the branch line is there');
  assert.ok(line.includes('ask the developer once which branch is the PR base, then save the typed answer: '), line);
  const cmd = line.slice(line.indexOf('node '));
  assert.equal(cmd, `node ${ROOT}/skills/gate/scripts/integration.mjs save --repo "${repo}" --branch <the branch the developer typed>`);
});
