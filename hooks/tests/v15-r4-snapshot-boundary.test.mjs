import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-17 (Codex review PR 113, round 4): the push check for the second-PC snapshot identity.
// 1. The boundary of "already published" is the destination's own refs (git ls-remote), never a local remote-tracking
//    ref, which any local command can make. Published history is not refused when no remote-tracking ref exists.
// 2. An inherited GIT_DIR or GIT_COMMON_DIR can name a repository the check does not read: the push is refused.
// Every repository and home is in this test's temp folder.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-r4-snap-boundary-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = path.join(root, 'state');
fs.mkdirSync(state);
const copy = path.join(root, 'hooks');
fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
fs.writeFileSync(path.join(copy, 'precommit-guard.js'),
  fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));
const fakeHome = path.join(root, 'home');
fs.mkdirSync(fakeHome);
fs.writeFileSync(path.join(fakeHome, '.gitconfig'), '[safe]\n\tdirectory = *\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n');
const homeEnv = { HOME: fakeHome, USERPROFILE: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config'), GIT_CONFIG_NOSYSTEM: '1' };
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const gitIn = (cwd, args, env = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...baseEnv, ...homeEnv, ...env } }).trim();
const ID = { name: 'sanad-snapshot', email: 'sanad-snapshot@invalid' };
const snapEnv = { GIT_AUTHOR_NAME: ID.name, GIT_AUTHOR_EMAIL: ID.email, GIT_COMMITTER_NAME: ID.name, GIT_COMMITTER_EMAIL: ID.email };

function guard(command, cwd, env = {}) {
  const input = JSON.stringify({ session_id: 'v15-r4-snap-boundary', cwd, tool_name: 'Bash', hook_event_name: 'PreToolUse', tool_input: { command } });
  const r = spawnSync(process.execPath, [path.join(copy, 'precommit-guard.js')], { input, encoding: 'utf8', windowsHide: true, env: { ...baseEnv, ...homeEnv, SANAD_STATE_DIR: state, ...env } });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: 'allow', reason: '' };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}

let n = 0;
// A repository whose base is on its bare remote (branch main); with `snapshot`, HEAD is then a commit made as the identity.
function pushed({ snapshot = false } = {}) {
  const dir = path.join(root, 'repo' + (++n));
  fs.mkdirSync(dir);
  gitIn(dir, ['init', '-q']);
  gitIn(dir, ['config', 'user.email', 'owner@example.com']);
  gitIn(dir, ['config', 'user.name', 'owner']);
  gitIn(dir, ['commit', '-q', '--allow-empty', '-m', 'base']);
  const bare = path.join(root, 'remote' + n + '.git');
  gitIn(root, ['init', '-q', '--bare', bare]);
  gitIn(dir, ['remote', 'add', 'origin', bare]);
  gitIn(dir, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  if (snapshot) gitIn(dir, ['commit', '-q', '--allow-empty', '-m', 'sanad remote run (uncommitted work)'], snapEnv);
  return dir;
}
const PUSH = 'git push origin HEAD:refs/heads/fix';

test('[r4 1] a hand-made remote-tracking ref does not hide a snapshot commit: the destination\'s own refs are the boundary', () => {
  const dir = pushed({ snapshot: true });
  gitIn(dir, ['update-ref', 'refs/remotes/origin/fix', 'HEAD']);         // a local claim that the commit is published
  const d = guard(PUSH, dir);
  assert.equal(d.decision, 'deny', d.decision + ' ' + d.reason);
  assert.match(d.reason, /a commit this push would publish carries the throwaway identity/);
});

test('[r4 1] snapshot history the destination already has does not refuse a normal push, also with no remote-tracking ref', () => {
  const dir = pushed({ snapshot: true });
  gitIn(dir, ['push', '-q', 'origin', 'HEAD:refs/heads/old']);
  for (const ref of gitIn(dir, ['for-each-ref', '--format=%(refname)', 'refs/remotes']).split('\n').filter(Boolean)) gitIn(dir, ['update-ref', '-d', ref]);
  gitIn(dir, ['commit', '-q', '--allow-empty', '-m', 'fix: new work']);
  const d = guard(PUSH, dir);
  assert.equal(d.decision, 'allow', d.reason);
});

test('[r4 1] a destination that cannot be read is refused with the secret scan\'s own message; a deletion is not read', () => {
  const dir = pushed({ snapshot: true });
  gitIn(dir, ['remote', 'set-url', 'origin', path.join(root, 'no-such-remote.git')]);
  const d = guard(PUSH, dir);
  assert.equal(d.decision, 'deny', d.reason);
  assert.match(d.reason, /could not be fully scanned for secrets — could not read what `origin` already has .*Nothing was verified\. Check the remote \(git fetch\)/);
  assert.equal(guard('git push origin --delete old-branch', dir).decision, 'allow', 'a deletion publishes no commit');
});

// Codex on the round-4 diff: three pushes the check before it refused, and must still refuse.
test('[r4 1b] matching branches (`git push origin :`) are checked for the identity', () => {
  const d = guard('git push origin :', pushed({ snapshot: true }));
  assert.equal(d.decision, 'deny', d.decision + ' ' + d.reason);
  assert.match(d.reason, /a commit this push would publish carries the throwaway identity/);
});

test('[r4 1b] the positional destination wins over --repo, as in git itself', () => {
  const d = guard(PUSH + ' --repo=.', pushed({ snapshot: true }));
  assert.equal(d.decision, 'deny', d.decision + ' ' + d.reason);
  assert.match(d.reason, /a commit this push would publish carries the throwaway identity/);
});

test('[r4 1b] a destination error that names "not a git repository" is not taken for "no repository here"', () => {
  const dir = pushed({ snapshot: true });
  const bare = gitIn(dir, ['remote', 'get-url', 'origin']);
  gitIn(dir, ['remote', 'set-url', 'origin', path.join(root, 'not a git repository')]);
  gitIn(dir, ['remote', 'set-url', '--push', 'origin', bare]);
  const d = guard(PUSH, dir);
  assert.equal(d.decision, 'deny', d.decision + ' ' + d.reason);
  assert.match(d.reason, /Nothing was verified/);
});

test('[r4 2] an inherited GIT_DIR and GIT_COMMON_DIR naming two repositories: the push is refused as not checked', () => {
  const snap = pushed({ snapshot: true });
  const clean = pushed();
  const d = guard('env -u GIT_COMMON_DIR ' + PUSH, clean, { GIT_DIR: path.join(snap, '.git'), GIT_COMMON_DIR: path.join(clean, '.git') });
  assert.equal(d.decision, 'deny', d.decision + ' ' + d.reason);
  assert.match(d.reason, /could not be checked for the second-PC snapshot identity \(GIT_DIR or GIT_COMMON_DIR/);
  // Without them, the same clean push is allowed.
  assert.equal(guard(PUSH, clean).decision, 'allow');
});
