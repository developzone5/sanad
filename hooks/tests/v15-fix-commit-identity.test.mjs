import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-16 (Codex review PR 113, family 19, rounds 1-2): reading the command for the identity could not be made certain
// in either direction, so the commit guard does not read the command for it. It refuses a commit only when git itself
// (`git var`, in the commit's folder, with the hook's environment) names the snapshot identity; every other commit is
// judged as before. The certain net is the push check: it reads the author and committer of every commit object the push
// would publish, so a snapshot commit made by any route never leaves. Every repository and home is in this test's temp folder.
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
function commitGuard(command, cwd, env = {}, tool = 'Bash') {
  const input = JSON.stringify({ session_id: 'v15-fix-commit-id', cwd, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } });
  const r = spawnSync(process.execPath, [path.join(copy, 'precommit-guard.js')], { input, encoding: 'utf8', windowsHide: true, env: { ...baseEnv, ...homeEnv, SANAD_STATE_DIR: state, ...env } });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: 'allow', reason: '' };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}
const refused = (d, name) => { assert.equal(d.decision, 'deny', name + ': ' + d.decision + ' ' + d.reason); assert.match(d.reason, /throwaway identity of the second-PC snapshot/, name); };

const allowed = (d, name) => assert.equal(d.decision, 'allow', name + ': ' + d.reason);

test('[19] the command is never read for the identity: normal commits are allowed (round-2 findings)', () => {
  const r = repo();
  fs.mkdirSync(path.join(r.dir, 'src'));
  fs.writeFileSync(path.join(r.dir, 'src', 'email.ts'), 'export const send = 1;\n');
  for (const command of ['git commit -q -m "fix: a thing"', 'git commit -q -m"fix: cache key"', 'git add src/email.ts && git commit -q -m "fix: send mail"',
    `git commit -q -m "docs: explain the ${ID.name} identity"`, 'git commit -q --author="Someone Else <else@example.com>" -m x',
    'git -c user.name=Owner -c user.email=owner@example.com commit -q -m example', 'git commit -q --amend --no-edit']) {
    allowed(commitGuard(command, r.dir), command);
  }
  // Completing an ordinary merge after a conflict.
  gitIn(r.dir, ['commit', '-q', '-m', 'main change']);
  gitIn(r.dir, ['switch', '-q', '-c', 'side', r.normal]);
  fs.writeFileSync(path.join(r.dir, 'a.txt'), 'side text\n');
  gitIn(r.dir, ['commit', '-q', '-am', 'side change']);
  gitIn(r.dir, ['switch', '-q', '-']);
  const merge = spawnSync('git', ['merge', 'side'], { cwd: r.dir, encoding: 'utf8', windowsHide: true, env: { ...baseEnv, ...homeEnv } });
  assert.notEqual(merge.status, 0, 'the merge stops on a conflict');
  fs.writeFileSync(path.join(r.dir, 'a.txt'), 'resolved\n');
  gitIn(r.dir, ['add', 'a.txt']);
  allowed(commitGuard('git commit --no-edit', r.dir), 'completing a merge');
});

// A repository with a remote that already holds its first commit; `made` commits as one route would.
function pushed(made) {
  const r = repo();
  const bare = path.join(root, 'remote' + n + '.git');
  gitIn(root, ['init', '-q', '--bare', bare]);
  gitIn(r.dir, ['remote', 'add', 'origin', bare]);
  gitIn(r.dir, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  made(r);
  gitIn(r.dir, ['commit', '-q', '--allow-empty', '-m', 'fix: on top']);   // the snapshot commit is not the tip
  return r;
}
const pushRefused = (r, name) => {
  const d = commitGuard('git push origin HEAD:refs/heads/fix', r.dir);
  assert.equal(d.decision, 'deny', name + ': ' + d.decision + ' ' + d.reason);
  assert.match(d.reason, /a commit this push would publish carries the throwaway identity/, name);
};

// About 70 s on a slow PC (eight repositories, a push check each): a time limit, so it runs on GitHub only.
test('[19] a commit made as the snapshot identity by any route is refused at push (the push reads the commit objects)', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const snapAuthor = `${ID.name} <${ID.email}>`;
  const routes = {
    '--author': (r) => gitIn(r.dir, ['commit', '-q', '-m', 'x', `--author=${snapAuthor}`]),
    'git -c': (r) => gitIn(r.dir, ['-c', `user.name=${ID.name}`, '-c', `user.email=${ID.email}`, 'commit', '-q', '-m', 'x']),
    'env -u': (r) => {
      // The commit drops the inherited GIT_AUTHOR_NAME and takes author.name; round 4: the guard's second view (every
      // inherited GIT_* dropped) reads the same identity, so the commit itself is refused too.
      gitIn(r.dir, ['config', 'author.name', ID.name]);
      refused(commitGuard('env -u GIT_AUTHOR_NAME git commit -q -m x', r.dir, { GIT_AUTHOR_NAME: 'owner' }), 'env -u at commit');
      gitIn(r.dir, ['commit', '-q', '-m', 'x']);
      gitIn(r.dir, ['config', '--unset', 'author.name']);
    },
    '-C of a snapshot commit': (r) => gitIn(r.dir, ['commit', '-q', '-C', r.snap]),
    '--amend of a snapshot commit': (r) => { gitIn(r.dir, ['commit', '-q', '-m', 'x'], snapEnv); gitIn(r.dir, ['commit', '-q', '--amend', '--no-edit']); },
    'cherry-pick': (r) => { gitIn(r.dir, ['commit', '-q', '-m', 'mine']); gitIn(r.dir, ['cherry-pick', '--allow-empty', '--keep-redundant-commits', r.snap]); },
    'a merged side branch': (r) => { gitIn(r.dir, ['commit', '-q', '-m', 'mine']); gitIn(r.dir, ['merge', '-q', '--no-edit', '--no-ff', r.snap]); },
  };
  for (const [name, made] of Object.entries(routes)) pushRefused(pushed(made), name);
  // git init: a new repository whose first commit is made as the identity.
  const dir = path.join(root, 'fresh');
  fs.mkdirSync(dir);
  gitIn(dir, ['init', '-q']);
  gitIn(dir, ['commit', '-q', '--allow-empty', '-m', 'first'], snapEnv);
  gitIn(dir, ['config', 'user.name', 'owner']);
  gitIn(dir, ['config', 'user.email', 'owner@example.com']);
  gitIn(dir, ['commit', '-q', '--allow-empty', '-m', 'fix: on top']);
  const bare = path.join(root, 'fresh.git');
  gitIn(root, ['init', '-q', '--bare', bare]);
  gitIn(dir, ['remote', 'add', 'origin', bare]);
  pushRefused({ dir }, 'git init');
  // The same push without such a commit is allowed.
  const clean = pushed(() => {});
  allowed(commitGuard('git push origin HEAD:refs/heads/fix', clean.dir), 'a normal push');
});

// A pushed repository whose tagged base is on the remote and whose HEAD holds a commit with the snapshot's authorship.
function taggedSnapshot() {
  const t = pushed((r) => { gitIn(r.dir, ['tag', 'v1']); gitIn(r.dir, ['commit', '-q', '-C', r.snap]); });
  gitIn(t.dir, ['push', '-q', 'origin', 'v1']);
  return t;
}

test('[19 round 3, 1] a push with no refspec scans HEAD for the identity, also with --follow-tags', () => {
  const tagged = taggedSnapshot();
  pushRefused(tagged, 'with a refspec');
  const d = commitGuard('git push --follow-tags origin', tagged.dir);
  assert.equal(d.decision, 'deny', '--follow-tags: ' + d.decision + ' ' + d.reason);
  assert.match(d.reason, /a commit this push would publish carries the throwaway identity/);
});

test('[19 round 3, 2] outside a repository, inherited GIT_DIR / GIT_WORK_TREE choose the repository the push reads', () => {
  const tagged = taggedSnapshot();
  const outside = path.join(root, 'outside-push');
  fs.mkdirSync(outside);
  const p = commitGuard('git push origin HEAD:refs/heads/fix', outside, { GIT_DIR: path.join(tagged.dir, '.git'), GIT_WORK_TREE: tagged.dir });
  assert.equal(p.decision, 'deny', 'inherited git paths at push: ' + p.decision + ' ' + p.reason);
});

// Round 4: the push reads the outgoing commits' own objects (rev-list --not --remotes, then cat-file --batch), so nothing
// git applies on output (mailmap, encoding, replacement objects, grafts, redirected output) can hide the identity.
const push = (r, env = {}, command = 'git push origin HEAD:refs/heads/fix') => commitGuard(command, r.dir, env);
const denied = (d, name) => { assert.equal(d.decision, 'deny', name + ': ' + d.decision + ' ' + d.reason); assert.match(d.reason, /a commit this push would publish carries the throwaway identity/, name); };
const snapHead = () => pushed((r) => gitIn(r.dir, ['commit', '-q', '-C', r.snap]));

test('[19 round 4, mailmap] a .mailmap does not hide the identity at push', () => {
  const r = snapHead();
  fs.writeFileSync(path.join(r.dir, '.mailmap'), `Owner <owner@example.org> <${ID.email}>\n`);
  pushRefused(r, 'mailmap');
});

test('[19 round 4, env -u] a command that drops the inherited GIT_DIR pushes the folder\'s own repository: both are read', () => {
  const clean = pushed(() => {});
  const r = snapHead();
  denied(push(r, { GIT_DIR: path.join(clean.dir, '.git') }, 'env -u GIT_DIR git push origin HEAD:refs/heads/fix'), 'env -u GIT_DIR');
});

test('[19 round 4, grafts] an inherited graft file does not hide a snapshot parent', () => {
  const r = snapHead();
  const graft = path.join(root, 'grafts-' + n);
  fs.writeFileSync(graft, gitIn(r.dir, ['rev-parse', 'HEAD']) + '\n');
  pushRefused(r, 'without the graft file');
  denied(push(r, { GIT_GRAFT_FILE: graft }), 'GIT_GRAFT_FILE');
});

test('[19 round 4, replace] a replacement object does not hide the original commit', () => {
  const r = snapHead();
  const snap = gitIn(r.dir, ['rev-parse', 'HEAD^']);
  const clean = gitIn(r.dir, ['commit-tree', snap + '^{tree}', '-p', snap + '^', '-m', 'clean']);
  gitIn(r.dir, ['update-ref', 'refs/myreplace/' + snap, clean]);
  denied(push(r, { GIT_REPLACE_REF_BASE: 'refs/myreplace/' }), 'GIT_REPLACE_REF_BASE');
});

test('[19 round 4, encoding] an inherited output encoding does not hide the identity', () => {
  const r = snapHead();
  denied(push(r, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'i18n.logOutputEncoding', GIT_CONFIG_VALUE_0: 'UTF-16LE' }), 'logOutputEncoding');
});

test('[19 round 4, docs] a branch named like a folder: a normal push is allowed, a snapshot one refused', () => {
  const ok = pushed(() => {});
  fs.mkdirSync(path.join(ok.dir, 'docs'));
  gitIn(ok.dir, ['branch', 'docs']);
  allowed(push(ok, {}, 'git push origin docs'), 'branch docs beside docs/');
  const r = snapHead();
  fs.mkdirSync(path.join(r.dir, 'docs'));
  gitIn(r.dir, ['branch', 'docs']);
  gitIn(r.dir, ['switch', '-q', '--detach', 'HEAD~2']);
  denied(push(r, {}, 'git push origin docs'), 'snapshot branch docs');
});

test('[19 round 4, redirect] redirected git output does not make the scan look clean (Windows)', { skip: process.platform !== 'win32' && 'GIT_REDIRECT_* is read by Git for Windows only' }, () => {
  denied(push(snapHead(), { GIT_REDIRECT_STDOUT: 'off' }), 'GIT_REDIRECT_STDOUT=off');
  const r = snapHead();
  fs.mkdirSync(path.join(r.dir, 'docs'));
  gitIn(r.dir, ['branch', 'docs']);
  gitIn(r.dir, ['switch', '-q', '--detach', 'HEAD~2']);
  denied(push(r, { GIT_REDIRECT_STDERR: 'off' }, 'git push origin docs'), 'GIT_REDIRECT_STDERR=off');
});

test('[19 round 4, old history] a snapshot commit already on a remote does not refuse a normal push', () => {
  const r = snapHead();
  gitIn(r.dir, ['push', '-q', 'origin', 'HEAD:refs/heads/old']);
  gitIn(r.dir, ['fetch', '-q', 'origin']);
  gitIn(r.dir, ['commit', '-q', '--allow-empty', '-m', 'fix: new work']);
  allowed(push(r), 'old history');
});

test('[19 round 3, 3] a line separator in the name does not hide the email: found as a substring of git\'s answer', () => {
  const sep = { GIT_AUTHOR_NAME: 'First Last', GIT_AUTHOR_EMAIL: ID.email };
  const r = repo();
  refused(commitGuard('git commit -q -m x', r.dir, sep), 'line separator at commit');
  const odd = pushed((q) => gitIn(q.dir, ['commit', '-q', '-m', 'x'], sep));
  pushRefused(odd, 'line separator at push');
});

test('[finding 642] inherited GIT_DIR / GIT_WORK_TREE: the identity is read as the commit will see it', () => {
  const r = repo();
  gitIn(r.dir, ['config', 'user.name', ID.name]);
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  refused(commitGuard('git commit -q -m "fix: a thing"', outside, { GIT_DIR: path.join(r.dir, '.git'), GIT_WORK_TREE: r.dir }), 'inherited git paths');
  // Without them the folder is no repository: git itself refuses the commit, as before.
  allowed(commitGuard('git commit -q -m "fix: a thing"', outside), 'outside any repository');
});

test('[19 c] an identity git itself would use (config passed in the environment) is refused', () => {
  const r = repo();
  refused(commitGuard('git commit -q -m "fix: a thing"', r.dir, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: ID.name }), 'GIT_CONFIG_COUNT');
  refused(commitGuard('git commit -q -m "fix: a thing"', r.dir, { GIT_AUTHOR_EMAIL: ID.email }), 'the session environment');
  const include = path.join(root, 'snap.gitconfig');
  fs.writeFileSync(include, `[user]\n\temail = ${ID.email}\n`);
  gitIn(r.dir, ['config', 'include.path', include]);
  refused(commitGuard('git commit -q -m "fix: a thing"', r.dir), 'an included config file');
});
