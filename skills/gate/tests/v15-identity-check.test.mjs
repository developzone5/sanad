// 2026-12-15 (owner, 1.5.0 item 23): "Check the git identity at the start of the task and ask then. Never set it without the
// owner." `sanad.mjs start` reads user.name and user.email as git resolves them in the repository. Missing: one IDENTITY line
// for the plan stop and <notes>/identity.json, which `next` reads until the identity is set. Set: the identity line. Either
// way the repository's own git config is the same after start as before it.
// Each test has its own temp repository, notes and state folder, and an empty global git config (GIT_CONFIG_GLOBAL), so
// the machine's own identity is never read and never touched. The only identity set is the fixture's, in its own repo.
import './safe-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'sanad.mjs');

function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-identity-')));
  const repo = path.join(root, 'repo'), notes = path.join(root, 'notes'), state = path.join(root, 'state');
  fs.mkdirSync(repo);
  const globalConfig = path.join(root, 'empty-gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_ACCOUNT_MODELS: 'fable,opus,sonnet' };
  for (const k of ['CLAUDE_CODE_SESSION_ID', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete env[k];
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'staging');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git('add', 'a.txt');
  // The commit names its identity for this one command only, so the repository keeps none of its own.
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'one');
  git('checkout', '-q', '-b', 'feat');
  const local = () => git('config', '--list', '--local');
  const start = () => {
    const r = spawnSync(process.execPath, [script, 'start', '--repo', repo, '--notes', notes], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };
  const done = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, repo, notes, env, git, local, start, done };
}
const identityLines = (out) => out.split(/\r?\n/).filter((l) => l.startsWith('IDENTITY:'));

test('[item 23] no git identity: start prints the one IDENTITY line that asks the owner, records it for next, and sets nothing', async () => {
  const f = fixture();
  try {
    const before = f.local();
    const r = f.start();
    assert.equal(r.code, 0, r.out);
    const lines = identityLines(r.out);
    assert.equal(lines.length, 1, 'one IDENTITY line: ' + r.out);
    assert.match(lines[0], /^IDENTITY: no git user\.name\/user\.email is set for this repository — ask the owner to set it now /);
    assert.match(lines[0], /git config user\.name "<name>"/);
    assert.match(lines[0], /git config user\.email "<email>"/);
    assert.match(lines[0], /Sanad never sets it$/);
    // The fact is kept in the notes folder for `next`.
    const rec = JSON.parse(fs.readFileSync(path.join(f.notes, 'identity.json'), 'utf8'));
    assert.equal(rec.set, false);
    assert.deepEqual(rec.missing, ['user.name', 'user.email']);
    // The repository's config is exactly as before: nothing was set.
    assert.equal(f.local(), before, 'git config --list --local is unchanged after start');
    // `git config --get-regexp` with no match exits 1: no user.* key anywhere git reads.
    const any = spawnSync('git', ['config', '--get-regexp', '^user\\.'], { cwd: f.repo, env: f.env, encoding: 'utf8', windowsHide: true });
    assert.equal(any.status, 1, 'no user.* key was set: ' + any.stdout);
  } finally { f.done(); }
});

test('[item 23] next shows the IDENTITY line until the identity is set, then no more', async () => {
  const f = fixture();
  try {
    const sanad = await import(pathToFileURL(script).href);
    assert.equal(typeof sanad.identityNextLine, 'function', 'sanad.mjs gives next the IDENTITY line (identityNextLine)');
    const r = f.start();
    assert.equal(r.code, 0, r.out);
    const keep = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM };
    process.env.GIT_CONFIG_GLOBAL = f.env.GIT_CONFIG_GLOBAL; process.env.GIT_CONFIG_NOSYSTEM = '1';
    try {
      assert.match(sanad.identityNextLine(f.repo, f.notes), /^IDENTITY: no git user\.name\/user\.email is set for this repository/);
      // Only the e-mail missing: the line names that one alone.
      f.git('config', 'user.name', 'Fixture Owner');
      assert.match(sanad.identityNextLine(f.repo, f.notes), /^IDENTITY: no git user\.email is set for this repository — ask the owner to set it now \(`git config user\.email "<email>"`\); Sanad never sets it$/);
      // The owner set it (here, the fixture in its own repository): the line is gone.
      f.git('config', 'user.email', 'owner@example.invalid');
      assert.equal(sanad.identityNextLine(f.repo, f.notes), '');
    } finally {
      if (keep.global === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = keep.global;
      if (keep.system === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = keep.system;
    }
  } finally { f.done(); }
});

test('[item 23] an identity set in the repository: start prints it once, records it as set, and changes no config', () => {
  const f = fixture();
  try {
    f.git('config', 'user.name', 'Fixture Owner');
    f.git('config', 'user.email', 'owner@example.invalid');
    const before = f.local();
    const r = f.start();
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(identityLines(r.out), ['IDENTITY: Fixture Owner <owner@example.invalid>']);
    const rec = JSON.parse(fs.readFileSync(path.join(f.notes, 'identity.json'), 'utf8'));
    assert.equal(rec.set, true);
    assert.deepEqual(rec.missing, []);
    assert.equal(f.local(), before, 'git config --list --local is unchanged after start');
  } finally { f.done(); }
});
