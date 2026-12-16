// 2026-12-11 (owner, PR 1 item 7): AI attribution in commits and PRs is a setting. The default stays: refused.
// `git config sanad.attribution allow` (in the repository or --global) lets it through the commit guard; every secret
// scan stays. setup.mjs leaves the user's attribution settings alone when the global setting is `allow`. Claude writing
// any sanad.* key is still asked. Every case runs the real files on temporary repositories and a temporary home; the
// user's real git config and ~/.claude are never read or written.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(hooks, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-attribution-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = path.join(root, 'state');
fs.mkdirSync(state);

// The commit guard copy with a long scan budget (as last2-commit-guard-vars.test.mjs), so a busy machine cannot turn a
// verdict into "ask".
const copy = path.join(root, 'hooks');
fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
fs.writeFileSync(path.join(copy, 'precommit-guard.js'),
  fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));

// The markers are built at run time, so this file itself never holds what the commit guard refuses.
const COAUTHOR = 'Co-Authored' + '-By: Cla' + 'ude <noreply@' + 'anthropic.com>';
const fakeKey = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';

// A home of its own: git reads the global config from $HOME (and %USERPROFILE% on Windows), never the user's real one.
const fakeHome = path.join(root, 'home');
fs.mkdirSync(fakeHome);
const homeEnv = { HOME: fakeHome, USERPROFILE: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config'), GIT_CONFIG_NOSYSTEM: '1' };
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...homeEnv } }).trim();

let n = 0;
function repo(text = 'hello\n') {
  const dir = path.join(root, 'repo' + (++n));
  fs.mkdirSync(dir);
  gitIn(dir, 'init', '-q');
  gitIn(dir, 'config', 'user.email', 'walk@example.com');
  gitIn(dir, 'config', 'user.name', 'walk');
  fs.writeFileSync(path.join(dir, 'a.txt'), text);
  gitIn(dir, 'add', 'a.txt');
  return dir;
}

function decide(hookFile, command, cwd, env = {}) {
  const input = JSON.stringify({ session_id: 'pr1-attribution-session', cwd, tool_name: 'Bash', hook_event_name: 'PreToolUse', tool_input: { command } });
  const r = spawnSync(process.execPath, [hookFile], { input, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...homeEnv, SANAD_STATE_DIR: state, ...env } });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: 'allow', reason: '' };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}
const commitGuard = (command, cwd, env) => decide(path.join(copy, 'precommit-guard.js'), command, cwd, env);
const policyGuard = (command, cwd, env) => decide(path.join(hooks, 'policy-guard.js'), command, cwd, env);
const commitWith = (message) => `git commit -q -m "fix: a thing" -m "${message}"`;

// ---- the commit guard ------------------------------------------------------------------------------------------------

test('[item 7] a Claude co-author trailer is refused by default and by any other value, and goes through with `git config sanad.attribution allow`', () => {
  const dir = repo();
  const d = commitGuard(commitWith(COAUTHOR), dir);
  assert.equal(d.decision, 'deny', d.reason);
  assert.match(d.reason, /AI attribution detected/);
  gitIn(dir, 'config', 'sanad.attribution', 'deny');
  assert.equal(commitGuard(commitWith(COAUTHOR), dir).decision, 'deny', 'any other value keeps the refusal');
  gitIn(dir, 'config', 'sanad.attribution', 'allow');
  const allowed = commitGuard(commitWith(COAUTHOR), dir);
  assert.equal(allowed.decision, 'allow', allowed.reason);
});

test('[item 7] the global setting counts too', () => {
  const dir = repo();
  const globalFile = path.join(fakeHome, '.gitconfig');
  fs.writeFileSync(globalFile, '[sanad]\n\tattribution = allow\n');
  try {
    const d = commitGuard(commitWith(COAUTHOR), dir);
    assert.equal(d.decision, 'allow', d.reason);
  } finally { fs.rmSync(globalFile, { force: true }); }
  assert.equal(commitGuard(commitWith(COAUTHOR), dir).decision, 'deny', 'without the setting it is refused again');
});

test('[item 7] the setting lets only attribution through: a secret is still refused', () => {
  const dir = repo(`key = ${fakeKey}\n`);
  gitIn(dir, 'config', 'sanad.attribution', 'allow');
  const d = commitGuard(commitWith(COAUTHOR), dir);
  assert.equal(d.decision, 'deny', d.reason);
  assert.doesNotMatch(d.reason, /AI attribution/);
});

// ---- who sets it -----------------------------------------------------------------------------------------------------

test('[item 7] Claude writing sanad.attribution is asked, with a text that names any Sanad setting', () => {
  const dir = repo();
  for (const c of ['git config sanad.attribution allow', 'git config --global sanad.attribution allow']) {
    const d = policyGuard(c, dir);
    assert.equal(d.decision, 'ask', c + ' -> ' + d.reason);
    assert.match(d.reason, /`git config sanad\.attribution` changes how Sanad's guards treat this clone \(a Sanad setting such as the integration branch, the lane or AI attribution\) — the human sets it, not Claude/);
  }
  assert.equal(policyGuard('git config --get sanad.attribution', dir).decision, 'allow', 'reading it is fine');
});

// ---- setup.mjs -------------------------------------------------------------------------------------------------------

const SETUP = path.join(ROOT, 'scripts', 'setup.mjs');
const pluginSettings = JSON.parse(fs.readFileSync(path.join(ROOT, 'settings.json'), 'utf8'));
let h = 0;
function setupHome(gitconfig) {
  const dir = path.join(root, 'setup-home-' + (++h));
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  if (gitconfig !== undefined) fs.writeFileSync(path.join(dir, '.gitconfig'), gitconfig);
  const mine = { theme: 'dark', attribution: { commit: 'Co-written with an assistant', pr: 'Made with help', sessionUrl: true } };
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify(mine, null, 2));
  return dir;
}
function runSetup(dir) {
  const env = { ...process.env, SANAD_SETUP_HOME: dir, CLAUDE_CONFIG_DIR: path.join(dir, '.claude'), CLAUDE_PLUGIN_DATA: path.join(dir, '.claude', 'plugins', 'data', 'sanad-sanad'), SANAD_SETUP_INSTALLED: '0', SANAD_SETUP_NO_TASKS: '1' };
  delete env.CLAUDE_PLUGIN_ROOT;
  const r = spawnSync(process.execPath, [SETUP], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'));
}

test('[item 7] setup: with `git config --global sanad.attribution allow` the user\'s attribution settings stay; by default, or with another value, they are set to Sanad\'s', () => {
  const s = runSetup(setupHome('[user]\n\tname = walk\n[sanad]\n\tattribution = allow\n'));
  assert.deepEqual(s.attribution, { commit: 'Co-written with an assistant', pr: 'Made with help', sessionUrl: true });
  for (const rule of pluginSettings.permissions.deny) assert.ok(s.permissions.deny.includes(rule), 'the other Sanad keys are still set: ' + rule);
  for (const text of [undefined, '[sanad]\n\tattribution = deny\n', '[sanad "x"]\n\tattribution = allow\n', '[sanad]\n\t# attribution = allow\n']) {
    const t = runSetup(setupHome(text));
    assert.deepEqual(t.attribution, pluginSettings.attribution, String(text));
    assert.equal(t.theme, 'dark');
  }
});

test('[item 7] setup: gitConfigValue reads the last value, case and quotes as git does', async () => {
  const { gitConfigValue } = await import(pathToFileURL(SETUP).href);
  assert.equal(typeof gitConfigValue, 'function', 'setup.mjs exports gitConfigValue');
  assert.equal(gitConfigValue('[sanad]\nattribution = allow\n', 'sanad', 'attribution'), 'allow');
  assert.equal(gitConfigValue('[Sanad]\n  Attribution = "allow"  # mine\n', 'sanad', 'attribution'), 'allow');
  assert.equal(gitConfigValue('[sanad]\nattribution = allow\n[sanad]\nattribution = deny\n', 'sanad', 'attribution'), 'deny', 'the last value wins');
  assert.equal(gitConfigValue('[core]\nattribution = allow\n', 'sanad', 'attribution'), '');
  assert.equal(gitConfigValue('[sanad]\r\nattribution=allow ; note\r\n', 'sanad', 'attribution'), 'allow');
  assert.equal(gitConfigValue('', 'sanad', 'attribution'), '');
  // Which files: $GIT_CONFIG_GLOBAL alone; else the XDG file, then ~/.gitconfig; a test home ignores both variables.
  const { globalGitConfigFiles } = await import(pathToFileURL(SETUP).href);
  const p = { home: path.join(root, 'h') };
  assert.deepEqual(globalGitConfigFiles({ GIT_CONFIG_GLOBAL: '/x/cfg' }, p), ['/x/cfg']);
  assert.deepEqual(globalGitConfigFiles({}, p), [path.join(p.home, '.config', 'git', 'config'), path.join(p.home, '.gitconfig')]);
  assert.deepEqual(globalGitConfigFiles({ SANAD_SETUP_HOME: p.home, GIT_CONFIG_GLOBAL: '/x/cfg', XDG_CONFIG_HOME: '/x' }, p), [path.join(p.home, '.config', 'git', 'config'), path.join(p.home, '.gitconfig')]);
});
