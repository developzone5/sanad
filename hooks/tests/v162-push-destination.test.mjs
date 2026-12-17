import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-17 (owner, item 3 after 1.6.0: close PR 113's "known, safe side" items that cost no wait, run or question).
// 113-1 "Commit guard: the destination is read by its fetch address; a separate push address is read the same way main's
// secret scan reads it." 113-2 "Commit guard: a `-c remote.pushDefault=…` inside the push command is not seen." The
// commit guard's push checks (snapshot identity, secret scan) take "already published" from what the push's real
// destination holds: the remote's push address, and the destination the command's own `-c` settings choose.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v162-push-dest-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = path.join(root, 'state');
fs.mkdirSync(state);
const fakeHome = path.join(root, 'home');
fs.mkdirSync(fakeHome);
fs.writeFileSync(path.join(fakeHome, '.gitconfig'), '[safe]\n\tdirectory = *\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n');
const homeEnv = { HOME: fakeHome, USERPROFILE: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config'), GIT_CONFIG_NOSYSTEM: '1' };
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const gitIn = (cwd, args, env = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...baseEnv, ...homeEnv, ...env } }).trim();
const ID = { name: 'sanad-snapshot', email: 'sanad-snapshot@invalid' };
const snapEnv = { GIT_AUTHOR_NAME: ID.name, GIT_AUTHOR_EMAIL: ID.email, GIT_COMMITTER_NAME: ID.name, GIT_COMMITTER_EMAIL: ID.email };

function guard(command, cwd, env = {}) {
  const input = JSON.stringify({ session_id: 'v162-push-dest', cwd, tool_name: 'Bash', hook_event_name: 'PreToolUse', tool_input: { command } });
  const r = spawnSync(process.execPath, [path.join(hooks, 'precommit-guard.js')], { input, encoding: 'utf8', windowsHide: true, env: { ...baseEnv, ...homeEnv, SANAD_STATE_DIR: state, ...env } });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: 'allow', reason: '' };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}

let n = 0;
// A repository whose HEAD is a commit made as the snapshot identity. `published` already holds it; `fresh` holds only the
// base. Neither is a remote-tracking ref: the guard reads each destination itself.
function setup() {
  const dir = path.join(root, 'repo' + (++n));
  fs.mkdirSync(dir);
  gitIn(dir, ['init', '-q']);
  gitIn(dir, ['config', 'user.email', 'owner@example.com']);
  gitIn(dir, ['config', 'user.name', 'owner']);
  gitIn(dir, ['commit', '-q', '--allow-empty', '-m', 'base']);
  const published = path.join(root, 'published' + n + '.git'), fresh = path.join(root, 'fresh' + n + '.git');
  for (const bare of [published, fresh]) { gitIn(root, ['init', '-q', '--bare', bare]); gitIn(dir, ['push', '-q', bare, 'HEAD:refs/heads/main']); }
  gitIn(dir, ['commit', '-q', '--allow-empty', '-m', 'sanad remote run (uncommitted work)'], snapEnv);
  gitIn(dir, ['push', '-q', published, 'HEAD:refs/heads/old']);
  return { dir, published, fresh };
}

test('[113-1] a remote whose push address is another repository: what that address holds is read, not the fetch address', () => {
  const { dir, published, fresh } = setup();
  gitIn(dir, ['remote', 'add', 'origin', published]);
  gitIn(dir, ['remote', 'set-url', '--push', 'origin', fresh]);
  const d = guard('git push origin HEAD:refs/heads/fix', dir);
  assert.equal(d.decision, 'deny', 'the push publishes the snapshot commit to its push address, which does not hold it: ' + d.decision + ' ' + d.reason);
  assert.match(d.reason, /a commit this push would publish carries the throwaway identity/);
  // Never looser than main: a fetch address without the commit still refuses, whatever the push address holds.
  const other = setup();
  gitIn(other.dir, ['remote', 'add', 'origin', other.fresh]);
  gitIn(other.dir, ['remote', 'set-url', '--push', 'origin', other.published]);
  assert.equal(guard('git push origin HEAD:refs/heads/fix', other.dir).decision, 'deny');
  // Both addresses hold the snapshot history: a later normal commit is not refused.
  const both = setup();
  gitIn(both.dir, ['remote', 'add', 'origin', both.published]);
  gitIn(both.dir, ['remote', 'set-url', '--push', 'origin', both.published]);
  gitIn(both.dir, ['commit', '-q', '--allow-empty', '-m', 'fix: new work']);
  const ok = guard('git push origin HEAD:refs/heads/fix', both.dir);
  assert.equal(ok.decision, 'allow', ok.reason);
});

test('[113-2] `-c remote.pushDefault=…` inside the push command: the remote it names is read', () => {
  const { dir, published, fresh } = setup();
  gitIn(dir, ['remote', 'add', 'origin', published]);
  gitIn(dir, ['remote', 'add', 'other', fresh]);
  const d = guard('git -c remote.pushDefault=other push', dir);
  assert.equal(d.decision, 'deny', 'the push goes to `other`, which does not hold the snapshot commit: ' + d.decision + ' ' + d.reason);
  assert.match(d.reason, /a commit this push would publish carries the throwaway identity/);
});

test('[113-2] `-c remote.<name>.pushurl=…` and a branch push remote inside the command are read too', () => {
  const { dir, published, fresh } = setup();
  gitIn(dir, ['remote', 'add', 'origin', published]);
  const branch = gitIn(dir, ['symbolic-ref', '--short', 'HEAD']);
  const viaUrl = guard(`git -c remote.origin.pushurl=${fresh.replace(/\\/g, '/')} push origin HEAD:refs/heads/fix`, dir);
  assert.equal(viaUrl.decision, 'deny', viaUrl.decision + ' ' + viaUrl.reason);
  gitIn(dir, ['remote', 'add', 'other', fresh]);
  const viaBranch = guard(`git -c branch.${branch}.pushRemote=other push`, dir);
  assert.equal(viaBranch.decision, 'deny', viaBranch.decision + ' ' + viaBranch.reason);
});

// ---- Codex review round 1 of PR 2 (notes 1, 2, 3, 11) ----

test('[codex r1-1] a remote set only by `-c` inside the push command: its push address is not known, so the push is refused', () => {
  const { dir, published, fresh } = setup();
  const d = guard(`git -c remote.tmp.url=${published.replace(/\\/g, '/')} -c remote.tmp.pushurl=${fresh.replace(/\\/g, '/')} push tmp HEAD:refs/heads/fix`, dir);
  assert.equal(d.decision, 'deny', d.reason);
  assert.match(d.reason, /could not read what `tmp` already has/);
});

test('[codex r1-2] a push address that git would rewrite again when read is not read as another address: refused', () => {
  const { dir, published, fresh } = setup();
  const slashOf = (p) => p.replace(/\\/g, '/');
  gitIn(dir, ['remote', 'add', 'origin', published]);
  gitIn(dir, ['remote', 'set-url', '--push', 'origin', 'pin:x']);
  // The push goes to `fresh` (insteadOf, applied once); reading `fresh` applies insteadOf again and would read `published`.
  gitIn(dir, ['config', `url.${slashOf(fresh)}.insteadOf`, 'pin:x']);
  gitIn(dir, ['config', `url.${slashOf(published)}.insteadOf`, slashOf(fresh)]);
  const d = guard('git push origin HEAD:refs/heads/fix', dir);
  assert.equal(d.decision, 'deny', d.reason);
});

test('[codex r1-3] a branch\'s push remote is read by the branch name as typed (Fix and fix are two branches)', () => {
  const { dir, published, fresh } = setup();
  gitIn(dir, ['remote', 'add', 'origin', published]);
  gitIn(dir, ['remote', 'add', 'other', fresh]);
  gitIn(dir, ['checkout', '-q', '-b', 'Fix']);
  gitIn(dir, ['config', 'branch.Fix.pushRemote', 'other']);
  gitIn(dir, ['config', 'branch.fix.pushRemote', 'origin']);
  const d = guard('git push', dir);
  assert.equal(d.decision, 'deny', 'the push of Fix goes to `other`, which does not hold the snapshot commit: ' + d.reason);
});

test('[codex r2] a push address that differs from the fetch address only by a space is another repository, and is read', () => {
  const { dir, published, fresh } = setup();
  fs.cpSync(published, path.join(dir, 'p.git'), { recursive: true });
  fs.cpSync(fresh, path.join(dir, ' p.git'), { recursive: true });
  gitIn(dir, ['remote', 'add', 'origin', 'p.git']);
  gitIn(dir, ['remote', 'set-url', '--push', 'origin', ' p.git']);
  const d = guard('git push origin HEAD:refs/heads/fix', dir);
  assert.equal(d.decision, 'deny', d.reason);
});

test('[codex r1-11] a push address equal to the fetch address is read once, as on main', () => {
  const { dir, published } = setup();
  gitIn(dir, ['remote', 'add', 'origin', published]);
  gitIn(dir, ['remote', 'set-url', '--push', 'origin', published]);
  gitIn(dir, ['commit', '-q', '--allow-empty', '-m', 'fix: new work']);
  const home = path.join(root, 'trace-home-' + (++n));
  fs.mkdirSync(home);
  const trace = path.join(home, 'trace.txt').replace(/\\/g, '/');
  fs.writeFileSync(path.join(home, '.gitconfig'), fs.readFileSync(path.join(fakeHome, '.gitconfig'), 'utf8') + `[trace2]\n\tnormalTarget = ${trace}\n`);
  const ok = guard('git push origin HEAD:refs/heads/fix', dir, { HOME: home, USERPROFILE: home });
  assert.equal(ok.decision, 'allow', ok.reason);
  const reads = fs.readFileSync(trace, 'utf8').split(/\r?\n/).filter((l) => /\bstart\b.*\bls-remote\b.*--heads/.test(l));
  assert.equal(reads.length, 1, reads.join('\n'));
});
