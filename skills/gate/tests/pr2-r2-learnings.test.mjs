// 2026-12-12 (Codex re-check of PR 110, N14): the learnings store never writes inside a checkout. The state folder, the
// folder that holds the store and the store file are each checked on their own, by real path: a store file inside the
// repository linked to a valid store outside it is refused, and nothing is made beside the link. Every repository and
// folder here is a fake one in a temp folder. The store file links need file symbolic links, which Windows gives only
// with a right most accounts lack, so those tests are skipped there.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as learn from '../scripts/learnings.mjs';
import { repoKey } from '../scripts/project.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r2-learn-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
let n = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++n) + '-'));
function repoWith() {
  const repo = fresh('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.mjs'), 'export const a = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  return repo;
}
// A valid store outside every repository.
function outsideStore() {
  const file = path.join(fresh('outside'), 'store.json');
  const text = JSON.stringify({ version: 1, next: 1, entries: [] }, null, 2) + '\n';
  fs.writeFileSync(file, text);
  return { file, text };
}
const withState = (state, work) => {
  const before = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = state;
  try { return work(); } finally { if (before === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = before; }
};
const noFileLinks = process.platform === 'win32' && 'a file symbolic link needs a right most Windows accounts lack';

test('[r2 110 N14] a store file inside the repository linked to a valid store outside is refused; nothing is made beside it', { skip: noFileLinks }, () => {
  assert.equal(typeof learn.addLearning, 'function');
  const repo = repoWith();
  const outside = outsideStore();
  const state = path.join(repo, '.state');
  withState(state, () => {
    const store = learn.storeFile(repoKey(repo).key);
    fs.mkdirSync(path.dirname(store), { recursive: true });
    fs.symlinkSync(outside.file, store, 'file');
    assert.throws(() => learn.addLearning({ repo, file: 'src/a.mjs', text: 'a is one' }), /inside the repository/);
    assert.deepEqual(fs.readdirSync(path.dirname(store)), [path.basename(store)], 'no lock or temp file inside the repository');
    assert.ok(fs.lstatSync(store).isSymbolicLink(), 'the link is not replaced');
    assert.equal(fs.readFileSync(outside.file, 'utf8'), outside.text, 'the store outside is unchanged');
    assert.throws(() => learn.dropLearning({ repo, id: 'L1' }), /inside the repository/);
  });
  // Control: a plain state folder outside the repository still saves the lesson.
  withState(fresh('state'), () => {
    assert.equal(learn.addLearning({ repo, file: 'src/a.mjs', text: 'a is one' }).again, false);
    assert.deepEqual(learn.listLearnings({ repo }).entries.map((e) => [e.file, e.state]), [['src/a.mjs', 'ok']]);
  });
});

test('[r2 110 N14] an outside state folder whose learnings folder links into the repository is refused, though the store file links back outside', { skip: noFileLinks }, () => {
  const repo = repoWith();
  fs.mkdirSync(path.join(repo, 'docs'));
  const outside = outsideStore();
  const state = fresh('state');
  fs.symlinkSync(path.join(repo, 'docs'), path.join(state, 'learnings'), process.platform === 'win32' ? 'junction' : 'dir');
  withState(state, () => {
    const store = learn.storeFile(repoKey(repo).key);
    fs.symlinkSync(outside.file, store, 'file');
    assert.throws(() => learn.addLearning({ repo, file: 'src/a.mjs', text: 'a is one' }), /inside the repository/);
    assert.deepEqual(fs.readdirSync(path.join(repo, 'docs')), [path.basename(store)], 'no lock or temp file in docs/');
    assert.ok(fs.lstatSync(store).isSymbolicLink(), 'the link is not replaced');
    assert.equal(fs.readFileSync(outside.file, 'utf8'), outside.text, 'the store outside is unchanged');
  });
});
