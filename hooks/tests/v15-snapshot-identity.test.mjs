// 2026-12-15 (owner, 1.5.0 item 24): "The snapshot sent to the second PC uses a throwaway identity. Add a test that this
// identity can never appear in a commit of the owner's branch."
// - scripts/remote/remote-sync.sh makes the snapshot commit (git commit-tree) as SNAPSHOT_IDENTITY, set for that one command;
// - hooks/precommit-guard.js refuses a commit made as that identity, and a push that would publish a commit carrying it;
// - a normal commit and push are judged as before.
// Every case runs the real files on temporary repositories and a temporary home; no network, no real ssh (a stand-in
// ssh and scp on PATH answer for the second PC), and the user's real git config is never read or written.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from '../../skills/gate/tests/second-pc-fixture.mjs';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(hooks, '..');
const SYNC = path.join(ROOT, 'scripts', 'remote', 'remote-sync.sh');
const secondPc = await import(pathToFileURL(path.join(ROOT, 'scripts', 'remote', 'second-pc.mjs')).href);
const ID = secondPc.SNAPSHOT_IDENTITY || { name: 'sanad-snapshot', email: 'sanad-snapshot@invalid' };

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-snapshot-id-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = path.join(root, 'state');
fs.mkdirSync(state);

// The commit guard copy with a long scan budget (as pr1-attribution-setting.test.mjs), so a busy machine cannot turn a
// verdict into "ask".
const copy = path.join(root, 'hooks');
fs.cpSync(path.join(hooks, 'lib'), path.join(copy, 'lib'), { recursive: true });
fs.writeFileSync(path.join(copy, 'precommit-guard.js'),
  fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8').replace(/^const DEADLINE_MS = \d+;/m, 'const DEADLINE_MS = 300000;'));

// A home of its own: git reads the global config from $HOME (and %USERPROFILE% on Windows), never the user's real one.
const fakeHome = path.join(root, 'home');
fs.mkdirSync(fakeHome);
fs.writeFileSync(path.join(fakeHome, '.gitconfig'), '[safe]\n\tdirectory = *\n[core]\n\tautocrlf = false\n');
const homeEnv = { HOME: fakeHome, USERPROFILE: fakeHome, XDG_CONFIG_HOME: path.join(fakeHome, '.config'), GIT_CONFIG_NOSYSTEM: '1' };
// No identity variable of the machine running the tests may decide a case.
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const gitIn = (cwd, args, env = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...baseEnv, ...homeEnv, ...env } }).trim();
const snapEnv = { GIT_AUTHOR_NAME: ID.name, GIT_AUTHOR_EMAIL: ID.email, GIT_COMMITTER_NAME: ID.name, GIT_COMMITTER_EMAIL: ID.email };

let n = 0;
function repo() {
  const dir = path.join(root, 'repo' + (++n));
  fs.mkdirSync(dir);
  gitIn(dir, ['init', '-q']);
  gitIn(dir, ['config', 'user.email', 'owner@example.com']);
  gitIn(dir, ['config', 'user.name', 'owner']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
  gitIn(dir, ['add', 'a.txt']);
  return dir;
}

function commitGuard(command, cwd, env = {}, tool = 'Bash') {
  const input = JSON.stringify({ session_id: 'v15-snapshot-session', cwd, tool_name: tool, hook_event_name: 'PreToolUse', tool_input: { command } });
  const r = spawnSync(process.execPath, [path.join(copy, 'precommit-guard.js')], { input, encoding: 'utf8', windowsHide: true, env: { ...baseEnv, ...homeEnv, SANAD_STATE_DIR: state, ...env } });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: 'allow', reason: '' };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}

// ---- one identity, in three places ------------------------------------------------------------------------------------

test('[1.5.0 24] the throwaway identity is one literal: second-pc.mjs, remote-sync.sh and the commit guard agree, and it is plainly fake', () => {
  assert.deepEqual({ ...secondPc.SNAPSHOT_IDENTITY }, { name: 'sanad-snapshot', email: 'sanad-snapshot@invalid' });
  const sh = fs.readFileSync(SYNC, 'utf8');
  assert.equal(/^\s*snap_name="([^"]*)"/m.exec(sh)?.[1], ID.name, 'remote-sync.sh snap_name');
  assert.equal(/snap_email="([^"]*)"/m.exec(sh)?.[1], ID.email, 'remote-sync.sh snap_email');
  const guard = fs.readFileSync(path.join(hooks, 'precommit-guard.js'), 'utf8');
  const m = /const SNAPSHOT_IDENTITY = \{ name: '([^']*)', email: '([^']*)' \};/.exec(guard);
  assert.ok(m, 'precommit-guard.js holds SNAPSHOT_IDENTITY');
  assert.deepEqual({ name: m[1], email: m[2] }, { ...ID });
  assert.match(ID.email, /@invalid$/, 'the .invalid domain can never receive mail');
  // The commit-tree call sets all four identity variables for that one command, from the literal above, and the script
  // never writes the identity into git config.
  const line = sh.split('\n').find((l) => /commit-tree/.test(l) && !/^\s*#/.test(l));
  assert.ok(line, 'remote-sync.sh calls git commit-tree');
  for (const v of ['GIT_AUTHOR_NAME="$snap_name"', 'GIT_AUTHOR_EMAIL="$snap_email"', 'GIT_COMMITTER_NAME="$snap_name"', 'GIT_COMMITTER_EMAIL="$snap_email"']) {
    assert.ok(line.includes(`${v} `), `the commit-tree call sets ${v}`);
  }
  assert.doesNotMatch(sh.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n'), /git[^\n]*config[^\n]*(?:user|author|committer)\.(?:name|email)/);
});

// ---- the snapshot itself, made for real ------------------------------------------------------------------------------

// Git's own bash on Windows (as remote-sync.test.mjs: `bash` on PATH can be the WSL launcher).
function gitBash() {
  if (process.platform !== 'win32') return { exe: 'bash', tools: '' };
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
    const tools = path.resolve(exec, '..', '..', '..', 'usr', 'bin');
    if (fs.existsSync(path.join(tools, 'bash.exe'))) return { exe: path.join(tools, 'bash.exe'), tools };
  } catch { /* no git on PATH: fall back to PATH */ }
  return { exe: 'bash', tools: '' };
}
// A stand-in second PC: it answers, keeps the commit it was asked to check out, and reports that commit's tree from the
// local repository (SNAP_REPO), as the real clone would after the fetch.
const FAKE_SSH = `#!/usr/bin/env bash
d="$(dirname "$0")"
cmd="\${@: -1}"
case "$cmd" in
  "echo ok") echo ok ;;
  *"status --porcelain"*) : ;;
  *"fetch -q origin"*) : ;;
  *"sanad-run.bundle"*) : ;;
  *"checkout -q --detach "*) printf '%s\\n' "\${cmd##*--detach }" > "$d/commit" ;;
  *"rev-parse HEAD"*) git -C "$SNAP_REPO" rev-parse "$(cat "$d/commit")^{tree}" ;;
  *) exit 1 ;;
esac
`;
const FAKE_SCP = '#!/usr/bin/env bash\nexit 0\n';

test('[1.5.0 24] the snapshot commit remote-sync.sh makes is authored and committed by the throwaway identity; the owner\'s branch, index and config are untouched', () => {
  const base = path.join(root, 'sync');
  const bin = path.join(base, 'bin'), dir = path.join(base, 'repo'), syncState = path.join(base, 'state');
  for (const d of [bin, dir, syncState]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(bin, 'ssh'), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'scp'), FAKE_SCP, { mode: 0o755 });
  const globalConfig = path.join(base, 'gitconfig');
  fs.writeFileSync(globalConfig, '[safe]\n\tdirectory = *\n');
  const env = { ...baseEnv, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: syncState, SNAP_REPO: dir };
  delete env.SANAD_SYNC_RETRY_SECONDS;
  const git = (...a) => execFileSync('git', a, { cwd: dir, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'user.name', 'Owner'); git('config', 'user.email', 'owner@example.invalid');
  git('config', 'sanad.remoteHost', 'pc2'); git('config', 'sanad.remoteRepo', 'C:/repos/App');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git('add', 'a.txt'); git('commit', '-qm', 'one');
  askSecondPc(dir, { state: syncState });
  // Uncommitted work: the snapshot needs a commit of its own.
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a changed\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'new\n');
  const headBefore = git('rev-parse', 'HEAD');
  const indexBefore = fs.readFileSync(path.join(dir, '.git', 'index'));
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
  const bash = gitBash();
  env.PATH = [bin, bash.tools, process.env.PATH || process.env.Path].filter(Boolean).join(path.delimiter);
  const r = spawnSync(bash.exe, [SYNC, '--project'], { cwd: dir, env, encoding: 'utf8', windowsHide: true });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  assert.equal(r.status, 0, out);
  const synced = /^SYNCED pc2:\S+ ([0-9a-f]{40}) tree ([0-9a-f]{40})$/m.exec(out);
  assert.ok(synced, out);
  const commit = synced[1];
  assert.notEqual(commit, headBefore, 'uncommitted work makes a snapshot commit');
  assert.equal(git('show', '-s', '--format=%an|%ae|%cn|%ce', commit), `${ID.name}|${ID.email}|${ID.name}|${ID.email}`);
  assert.equal(git('rev-parse', `${commit}^`), headBefore, 'the snapshot sits on the owner\'s HEAD');
  // Nothing of it reaches the owner's branch, refs, index or config.
  assert.equal(git('rev-parse', 'HEAD'), headBefore);
  assert.ok(indexBefore.equals(fs.readFileSync(path.join(dir, '.git', 'index'))), 'the real index is untouched');
  assert.doesNotMatch(git('log', '--all', '--format=%an %ae %cn %ce'), new RegExp(ID.email.replace('.', '\\.')));
  assert.equal(git('config', '--get', 'user.name'), 'Owner');
  assert.equal(git('config', '--get', 'user.email'), 'owner@example.invalid');
});

// ---- the commit guard refuses the identity on a commit ----------------------------------------------------------------

test('[1.5.0 24] a commit as the throwaway identity is refused, from whatever place the identity comes', () => {
  const cases = [
    { name: 'the repository config', setup: (dir) => { gitIn(dir, ['config', 'user.email', ID.email]); }, command: 'git commit -q -m "fix: a thing"' },
    { name: 'the repository user.name', setup: (dir) => { gitIn(dir, ['config', 'user.name', ID.name]); }, command: 'git commit -q -m "fix: a thing"' },
    { name: 'a variable set for the command', command: `GIT_AUTHOR_NAME=${ID.name} git commit -q -m "fix: a thing"` },
    { name: 'env with a variable', command: `env GIT_COMMITTER_EMAIL=${ID.email} git commit -q -m "fix: a thing"` },
    { name: '--author', command: `git commit -q --author="${ID.name} <${ID.email}>" -m "fix: a thing"` },
    { name: '--author=', command: `git commit -q --author=${ID.email} -m "fix: a thing"` },
    { name: 'git -c', command: `git -c user.email=${ID.email} commit -q -m "fix: a thing"` },
    { name: 'an export before it', command: `export GIT_COMMITTER_NAME=${ID.name}; git commit -q -m "fix: a thing"` },
    { name: 'a git config before it', command: `git config user.name ${ID.name} && git commit -q -m "fix: a thing"` },
    { name: 'the session environment', env: { GIT_AUTHOR_EMAIL: ID.email }, command: 'git commit -q -m "fix: a thing"' },
  ];
  for (const c of cases) {
    const dir = repo();
    if (c.setup) c.setup(dir);
    const d = commitGuard(c.command, dir, c.env || {});
    assert.equal(d.decision, 'deny', `${c.name}: ${d.decision} ${d.reason}`);
    assert.match(d.reason, /throwaway identity of the second-PC snapshot/, c.name);
  }
});

test('[1.5.0 24] beside the refused identity, a normal commit is unchanged: allowed, also when its message only names the identity; a secret is still refused as before', () => {
  const dir = repo();
  assert.equal(commitGuard(`git commit -q --author="${ID.name} <${ID.email}>" -m "fix: a thing"`, dir).decision, 'deny', 'the same commit as the identity is refused');
  assert.equal(commitGuard('git commit -q -m "fix: a thing"', dir).decision, 'allow');
  assert.equal(commitGuard(`git commit -q -m "docs: explain the ${ID.name} identity (${ID.email})"`, dir).decision, 'allow',
    'the identity is read from who commits, never from the text of the message');
  assert.equal(commitGuard(`git commit -q --author="Someone Else <else@example.com>" -m "fix: a thing"`, dir).decision, 'allow');
  const fakeKey = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';
  fs.writeFileSync(path.join(dir, 'a.txt'), `key = ${fakeKey}\n`);
  gitIn(dir, ['add', 'a.txt']);
  const d = commitGuard('git commit -q -m "fix: a thing"', dir);
  assert.equal(d.decision, 'deny');
  assert.match(d.reason, /an AWS access key id appears in the staged changes/);
});

// ---- the push guard part of the commit guard: a commit carrying it never leaves ----------------------------------------

function pushRepo() {
  const dir = repo();
  const bare = path.join(root, `remote${n}.git`);
  gitIn(root, ['init', '-q', '--bare', bare]);
  gitIn(dir, ['remote', 'add', 'origin', bare]);
  gitIn(dir, ['commit', '-q', '-m', 'feat: base']);
  gitIn(dir, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
  return dir;
}

test('[1.5.0 24] a push that would publish a commit authored or committed by the throwaway identity is refused, even below a normal commit', () => {
  for (const which of [
    { GIT_AUTHOR_NAME: ID.name, GIT_AUTHOR_EMAIL: ID.email },
    { GIT_COMMITTER_NAME: ID.name, GIT_COMMITTER_EMAIL: ID.email },
    snapEnv,
  ]) {
    const dir = pushRepo();
    fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
    gitIn(dir, ['add', 'b.txt']);
    gitIn(dir, ['commit', '-q', '-m', 'sanad remote run (uncommitted work)'], which);
    fs.writeFileSync(path.join(dir, 'c.txt'), 'c\n');
    gitIn(dir, ['add', 'c.txt']);
    gitIn(dir, ['commit', '-q', '-m', 'fix: on top']);
    const d = commitGuard('git push origin HEAD:refs/heads/fix', dir);
    assert.equal(d.decision, 'deny', JSON.stringify(which) + ' ' + d.reason);
    assert.match(d.reason, /a commit this push would publish carries the throwaway identity/);
  }
});

test('[1.5.0 24] beside the refused identity, a normal push is unchanged: allowed; a secret in a commit message it would publish is still refused by name', () => {
  const dir = pushRepo();
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  gitIn(dir, ['add', 'b.txt']);
  gitIn(dir, ['commit', '-q', '-m', 'fix: a thing', '-m', `notes on the ${ID.name} identity`]);
  const ok = commitGuard('git push origin HEAD:refs/heads/fix', dir);
  assert.equal(ok.decision, 'allow', ok.reason);
  // The same push with one more commit made as the identity is refused; the branch is then put back.
  const before = gitIn(dir, ['rev-parse', 'HEAD']);
  gitIn(dir, ['commit', '-q', '--allow-empty', '-m', 'sanad remote run (uncommitted work)'], snapEnv);
  assert.equal(commitGuard('git push origin HEAD:refs/heads/fix', dir).decision, 'deny');
  gitIn(dir, ['update-ref', 'HEAD', before]);   // the empty commit changed no file: only the branch moves back
  assert.equal(commitGuard('git push origin HEAD:refs/heads/fix', dir).decision, 'allow', 'without it the push is allowed again');
  const fakeKey = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';
  fs.writeFileSync(path.join(dir, 'c.txt'), 'c\n');
  gitIn(dir, ['add', 'c.txt']);
  gitIn(dir, ['commit', '-q', '-m', 'fix: another', '-m', `key ${fakeKey}`]);
  const d = commitGuard('git push origin HEAD:refs/heads/fix', dir);
  assert.equal(d.decision, 'deny');
  assert.match(d.reason, /an AWS access key id appears in a commit message this push would publish/);
});
