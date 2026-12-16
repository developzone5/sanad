import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 10, round 2): a test never touches the owner's real state. safe-env.mjs, the
// first import of every test file, ALWAYS (not only when unset) points the check-lock and state folders at fresh temp
// folders, removes every GIT_* variable, and gives git a fresh global config of its own (no system config): a test
// identity, no signing, an empty hooks folder, and no transport but local files (no network), with lazy fetching off.
// Here a child process imports it under a poisoned environment, as a runner or a git hook could leave it: the real
// repository, index, global config (a live hook, signing on), state and lock folders are all decoys in this test's own
// temp folder, and none of them may be used or changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const SAFE = pathToFileURL(fileURLToPath(new URL('./safe-env.mjs', import.meta.url))).href;
const slash = (p) => p.replace(/\\/g, '/');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-safe-env-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// The owner's "real" repository: one commit, a staged index.
const decoy = path.join(root, 'decoy');
fs.mkdirSync(decoy);
git(decoy, 'init', '-q');
fs.writeFileSync(path.join(decoy, 'keep.txt'), 'owner\n');
git(decoy, 'add', 'keep.txt');
const noHooks = path.join(root, 'no-hooks');
fs.mkdirSync(noHooks);
git(decoy, '-c', 'user.name=o', '-c', 'user.email=o@example.invalid', '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${slash(noHooks)}`, 'commit', '-q', '-m', 'owner');
const decoyIndex = path.join(decoy, '.git', 'index');
const indexBefore = fs.readFileSync(decoyIndex);
const headBefore = git(decoy, 'rev-parse', 'HEAD');

// The owner's "real" global config: a hooks folder with a live pre-commit hook, signing on, the owner's identity.
const hooksDir = path.join(root, 'owner-hooks');
fs.mkdirSync(hooksDir);
const marker = path.join(root, 'owner-hook-ran');
fs.writeFileSync(path.join(hooksDir, 'pre-commit'), `#!/bin/sh\necho ran > "${slash(marker)}"\n`, { mode: 0o755 });
const ownerConfig = path.join(root, 'owner.gitconfig');
fs.writeFileSync(ownerConfig, `[user]\n\tname = Owner Real\n\temail = owner@example.invalid\n[core]\n\thooksPath = "${slash(hooksDir)}"\n[commit]\n\tgpgsign = true\n`);
const ownerState = path.join(root, 'owner-state'), ownerLocks = path.join(root, 'owner-state', 'check-locks');
// Round 3: the owner's home and XDG folder hold the same config, for a child that drops every GIT_* (as evidence.mjs does).
const ownerHome = path.join(root, 'owner-home'), ownerXdg = path.join(root, 'owner-xdg');
fs.mkdirSync(path.join(ownerXdg, 'git'), { recursive: true });
fs.mkdirSync(ownerHome);
fs.copyFileSync(ownerConfig, path.join(ownerHome, '.gitconfig'));
fs.copyFileSync(ownerConfig, path.join(ownerXdg, 'git', 'config'));

const CHILD = `import ${JSON.stringify(SAFE)};
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const [repo, bare] = process.argv.slice(2);
const g = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, timeout: 30000 }); return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() }; };
const out = { state: process.env.SANAD_STATE_DIR, locks: process.env.SANAD_CHECK_LOCK_DIR, global: process.env.GIT_CONFIG_GLOBAL,
  gitVars: Object.keys(process.env).filter((k) => /^GIT_/i.test(k)).sort() };
fs.mkdirSync(repo);
out.init = g(repo, 'init', '-q');
fs.writeFileSync(path.join(repo, 'a.txt'), 'a\\n');
out.add = g(repo, 'add', 'a.txt');
out.commit = g(repo, 'commit', '-q', '-m', 'fixture');
out.name = g(repo, 'config', 'user.name').out;
out.sign = g(repo, 'config', '--type=bool', 'commit.gpgsign').out;
out.bare = g(path.dirname(bare), 'init', '-q', '--bare', bare);
out.push = g(repo, 'push', '-q', bare, 'HEAD:refs/heads/fixture');
out.https = g(repo, 'ls-remote', 'https://127.0.0.1:9/none.git');
out.ssh = g(repo, 'ls-remote', 'ssh://127.0.0.1:9/none.git');
// A child that drops every GIT_* variable (evidence.mjs's git): it still gets the test identity, no hook, no signing.
const noGit = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const dropped = repo + '-dropped';
fs.mkdirSync(dropped);
spawnSync('git', ['init', '-q'], { cwd: dropped, env: noGit, windowsHide: true });
fs.writeFileSync(path.join(dropped, 'b.txt'), 'b\\n');
spawnSync('git', ['add', 'b.txt'], { cwd: dropped, env: noGit, windowsHide: true });
const dc = spawnSync('git', ['commit', '-q', '-m', 'dropped'], { cwd: dropped, env: noGit, encoding: 'utf8', windowsHide: true, timeout: 30000 });
out.droppedCommit = { ok: dc.status === 0, err: String(dc.stderr || '').trim() };
out.droppedName = String(spawnSync('git', ['config', 'user.name'], { cwd: dropped, env: noGit, encoding: 'utf8', windowsHide: true }).stdout || '').trim();
out.seams = ['SANAD_CODEX_BIN', 'SANAD_CODEX_HOME', 'SANAD_CLAUDE_BIN', 'CODEX_HOME'].filter((k) => k in process.env);
out.globalAbsolute = path.isAbsolute(process.env.GIT_CONFIG_GLOBAL || '');
console.log(JSON.stringify(out));
`;
const childFile = path.join(root, 'child.mjs');
fs.writeFileSync(childFile, CHILD);

// Git's messages in English whatever the machine's language (LC_ALL/LANGUAGE C), so the refusal text can be read.
function runChild(extra = {}, cwd = root) {
  const env = { ...process.env, GIT_DIR: path.join(decoy, '.git'), GIT_WORK_TREE: decoy, GIT_INDEX_FILE: decoyIndex,
    GIT_CONFIG_GLOBAL: ownerConfig, GIT_CONFIG_NOSYSTEM: '0', SANAD_STATE_DIR: ownerState, SANAD_CHECK_LOCK_DIR: ownerLocks,
    HOME: ownerHome, XDG_CONFIG_HOME: ownerXdg, SANAD_CODEX_BIN: path.join(root, 'owner-codex.exe'), SANAD_CODEX_HOME: path.join(root, 'owner-codex'),
    CODEX_HOME: path.join(root, 'owner-codex'), SANAD_CLAUDE_BIN: path.join(root, 'owner-claude.exe'), LC_ALL: 'C', LANGUAGE: 'C', ...extra };
  const id = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const repo = path.join(root, 'fixture-' + id), bare = path.join(root, 'remote-' + id + '.git');
  const r = spawnSync(process.execPath, [childFile, repo, bare], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
}

test('family 10: the lock and state folders are always fresh temp folders, even when the runner named real ones', () => {
  const out = runChild();
  assert.notEqual(out.state, ownerState, 'SANAD_STATE_DIR is not the folder the runner named');
  assert.notEqual(out.locks, ownerLocks, 'SANAD_CHECK_LOCK_DIR is not the folder the runner named');
  for (const dir of [out.state, out.locks]) assert.ok(slash(dir).startsWith(slash(fs.realpathSync(os.tmpdir()))) || slash(dir).startsWith(slash(os.tmpdir())), dir);
  assert.equal(fs.existsSync(ownerState), false, 'nothing was written into the named state folder');
});

test('family 10: no GIT_* of the runner survives; git gets its own global config and no system config', () => {
  const out = runChild();
  assert.deepEqual(out.gitVars, ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_NO_LAZY_FETCH']);
  assert.notEqual(slash(out.global), slash(ownerConfig), 'the owner\'s global config is not read');
});

test('family 10: a fixture commit stays in its own repository, runs no owner hook, signs nothing, has the test identity', () => {
  const out = runChild();
  assert.ok(out.init.ok && out.add.ok, JSON.stringify(out));
  assert.ok(out.commit.ok, 'the fixture commit works without the owner\'s config: ' + out.commit.err);
  assert.equal(fs.existsSync(marker), false, 'the owner\'s pre-commit hook did not run');
  assert.equal(out.name, 'Sanad Test');
  assert.equal(out.sign, 'false');
  assert.equal(git(decoy, 'rev-parse', 'HEAD'), headBefore, 'the real repository has no new commit');
  assert.deepEqual(fs.readFileSync(decoyIndex), indexBefore, 'the real index is unchanged');
});

test('family 10: git reaches no network; a local bare remote still works', () => {
  const out = runChild();
  assert.ok(out.bare.ok && out.push.ok, 'a push to a bare repository in the temp folder works: ' + out.push.err);
  assert.equal(out.https.ok, false);
  assert.match(out.https.err, /transport 'https' not allowed/);
  assert.equal(out.ssh.ok, false);
  assert.match(out.ssh.err, /transport 'ssh' not allowed/);
});

test('family 10 (round 3): a child that drops every GIT_* still reads only the test config, never the owner\'s home or XDG one', () => {
  const out = runChild();
  assert.ok(out.droppedCommit.ok, 'the commit of a child without GIT_* works (no signing): ' + out.droppedCommit.err);
  assert.equal(out.droppedName, 'Sanad Test');
  assert.equal(fs.existsSync(marker), false, 'the owner\'s pre-commit hook did not run');
});

test('family 10 (round 3): the runner\'s Codex and Claude program seams are gone', () => {
  assert.deepEqual(runChild().seams, []);
});

test('family 10 (round 3): a relative TEMP still gives an absolute git config, so a child in another folder keeps the limits', () => {
  fs.mkdirSync(path.join(root, 'rel-tmp'), { recursive: true });
  const out = runChild({ TEMP: 'rel-tmp', TMP: 'rel-tmp', TMPDIR: 'rel-tmp' }, root);
  assert.equal(out.globalAbsolute, true);
  assert.match(out.https.err, /transport 'https' not allowed/);
});
