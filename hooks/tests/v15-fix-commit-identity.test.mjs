import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-16 (Codex review PR 113, family 19: A9, A10). The commit guard refuses a commit that could carry the second-PC
// snapshot's throwaway identity: (a) a word of the command is that name or email; (b) the commit reuses another commit's
// authorship (-C, -c, --reuse-message, --reedit-message, --amend) and that commit's author is the identity or cannot be
// read; (c) git itself, run with the hook's environment, names the identity as author or committer (git var). A normal
// commit is allowed as before. Every repository and home is in this test's own temp folder.
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-commit-id-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = path.join(root, 'state');
fs.mkdirSync(state);
const copy = path.join(root, 'hooks');
fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
fs.writeFileSync(path.join(copy, 'precommit-guard.js'),
  fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));
const fakeHome = path.join(root, 'home');
fs.mkdirSync(fakeHome);
fs.writeFileSync(path.join(fakeHome, '.gitconfig'), '[safe]\n\tdirectory = *\n[core]\n\tautocrlf = false\n');
const homeEnv = { HOME: fakeHome, USERPROFILE: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config'), GIT_CONFIG_NOSYSTEM: '1' };
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const gitIn = (cwd, args, env = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...baseEnv, ...homeEnv, ...env } }).trim();
const ID = { name: 'sanad-snapshot', email: 'sanad-snapshot@invalid' };
const snapEnv = { GIT_AUTHOR_NAME: ID.name, GIT_AUTHOR_EMAIL: ID.email, GIT_COMMITTER_NAME: ID.name, GIT_COMMITTER_EMAIL: ID.email };

let n = 0;
// A repository with one normal commit, a snapshot commit beside it (not on the branch), and a staged change.
function repo({ snapshotHead = false } = {}) {
  const dir = path.join(root, 'repo' + (++n));
  fs.mkdirSync(dir);
  gitIn(dir, ['init', '-q']);
  gitIn(dir, ['config', 'user.email', 'owner@example.com']);
  gitIn(dir, ['config', 'user.name', 'owner']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
  gitIn(dir, ['add', 'a.txt']);
  gitIn(dir, ['commit', '-q', '-m', 'base'], snapshotHead ? snapEnv : {});
  const normal = gitIn(dir, ['rev-parse', 'HEAD']);
  const snap = gitIn(dir, ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'snapshot'], snapEnv);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello again\n');
  gitIn(dir, ['add', 'a.txt']);
  return { dir, normal, snap };
}
function commitGuard(command, cwd, env = {}) {
  const input = JSON.stringify({ session_id: 'v15-fix-commit-id', cwd, tool_name: 'Bash', hook_event_name: 'PreToolUse', tool_input: { command } });
  const r = spawnSync(process.execPath, [path.join(copy, 'precommit-guard.js')], { input, encoding: 'utf8', windowsHide: true, env: { ...baseEnv, ...homeEnv, SANAD_STATE_DIR: state, ...env } });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: 'allow', reason: '' };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}
const refused = (d, name) => { assert.equal(d.decision, 'deny', name + ': ' + d.decision + ' ' + d.reason); assert.match(d.reason, /throwaway identity of the second-PC snapshot/, name); };

test('[A9] a commit that reuses the snapshot commit\'s authorship is refused; reusing a normal commit is not', () => {
  const r = repo();
  for (const command of [`git commit -q -C ${r.snap}`, `git commit -q -c ${r.snap}`, `git commit -q --reuse-message=${r.snap}`, `git commit -q --reuse-message ${r.snap}`,
    `git commit -q --reedit-message=${r.snap}`, `git commit -q -C${r.snap}`, `git commit -q -aC ${r.snap}`, `git commit -q --reuse=${r.snap}`]) {
    refused(commitGuard(command, r.dir), command);
  }
  for (const command of [`git commit -q -C ${r.normal}`, `git commit -q --reuse-message=${r.normal}`, 'git commit -q --amend --no-edit', 'git commit -q -m "fix: -C is a flag"']) {
    assert.equal(commitGuard(command, r.dir).decision, 'allow', command);
  }
  // A commit that cannot be read is refused (nothing proves its author).
  refused(commitGuard('git commit -q -C 0123456789abcdef0123456789abcdef01234567', r.dir), 'an unknown commit');
  // --amend keeps HEAD's author: refused when HEAD is the snapshot identity's.
  const s = repo({ snapshotHead: true });
  refused(commitGuard('git commit -q --amend --no-edit', s.dir), '--amend of a snapshot HEAD');
});

test('[A10] a command word that is the identity is refused (git config set, any other form)', () => {
  const r = repo();
  refused(commitGuard(`git config set user.name ${ID.name} && git commit -q -m "fix: a thing"`, r.dir), 'git config set');
  refused(commitGuard(`git config set user.email ${ID.email} && git commit -q -m "fix: a thing"`, r.dir), 'git config set email');
  // The message naming the identity inside a sentence is still allowed (AS1/AS2 stay as they are).
  assert.equal(commitGuard(`git commit -q -m "docs: explain the ${ID.name} identity (${ID.email})"`, r.dir).decision, 'allow');
  assert.equal(commitGuard('git commit -q -m "fix: a thing"', r.dir).decision, 'allow');
});

test('[19 c] an identity git itself would use (config passed in the environment) is refused', () => {
  const r = repo();
  refused(commitGuard('git commit -q -m "fix: a thing"', r.dir, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: ID.name }), 'GIT_CONFIG_COUNT');
  const include = path.join(root, 'snap.gitconfig');
  fs.writeFileSync(include, `[user]\n\temail = ${ID.email}\n`);
  gitIn(r.dir, ['config', 'include.path', include]);
  refused(commitGuard('git commit -q -m "fix: a thing"', r.dir), 'an included config file');
});
