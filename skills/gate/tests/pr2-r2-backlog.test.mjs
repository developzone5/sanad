// 2026-12-12 (Codex re-check of PR 110, N15, N16, N17): the backlog never makes a file in a folder inside a checkout;
// adds and closes run under one lock; an item's own words are kept whole, and a stored completion marker is told apart
// from words that end like one. Every repository and folder here is a fake one in a temp folder. The race test holds
// the lock itself and asks with no wait: no sleep, no child process. The N15 test needs a file symbolic link, which
// Windows gives only with a right most accounts lack, so it is skipped there.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as backlog from '../scripts/backlog.mjs';
import { outsideItems, decidedItems } from '../scripts/review-brief.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r2-backlog-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const baseEnv = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
delete baseEnv.CLAUDE_CODE_SESSION_ID;
let n = 0;
const fresh = (name) => fs.mkdtempSync(path.join(root, name + '-' + (++n) + '-'));
function repoWith() {
  const repo = fresh('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: baseEnv }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'a.mjs'), 'export const a = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  return repo;
}
const day = new Date('2026-12-12T10:00:00Z');

test('[r2 110 N15] an outside backlog folder linked into docs/, whose file links back outside: close and add are refused; nothing lands in docs/', { skip: process.platform === 'win32' && 'a file symbolic link needs a right most Windows accounts lack' }, () => {
  assert.equal(typeof backlog.closeInBacklog, 'function');
  const repo = repoWith();
  fs.mkdirSync(path.join(repo, 'docs'));
  const state = fresh('state');
  fs.symlinkSync(path.join(repo, 'docs'), path.join(state, 'backlog'), 'dir');
  const env = { ...baseEnv, SANAD_STATE_DIR: state };
  const file = backlog.backlogFile(repo, env);
  const outsideFile = path.join(fresh('outside'), 'backlog.md');
  const text = '# Sanad backlog\n\n- 2026-12-12 · x.js:1 — a slow export\n';
  fs.writeFileSync(outsideFile, text);
  fs.symlinkSync(outsideFile, file, 'file');
  assert.throws(() => backlog.closeInBacklog(repo, 'x.js:1 — a slow export', 'closed', env), /inside the repository/);
  assert.throws(() => backlog.addToBacklog(repo, ['y.js:2 — a missing index'], env, day), /inside the repository/);
  assert.deepEqual(fs.readdirSync(path.join(repo, 'docs')), [path.basename(file)], 'no temp or lock file in docs/');
  assert.ok(fs.lstatSync(file).isSymbolicLink(), 'the link is not replaced');
  assert.equal(fs.readFileSync(outsideFile, 'utf8'), text, 'the backlog outside is unchanged');
});

test('[r2 110 N16] add and close wait for the same lock: while another run holds it, neither writes', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  assert.equal(typeof backlog.addToBacklog, 'function');
  const env = { ...baseEnv, SANAD_STATE_DIR: fresh('state') };
  const repo = repoWith();
  backlog.addToBacklog(repo, ['first item'], env, day);
  const file = backlog.backlogFile(repo, env);
  const before = fs.readFileSync(file, 'utf8');
  // Session A holds the lock (between its read and its rename); session B adds, then closes, with no wait.
  const lock = `${file}.lock`;
  fs.writeFileSync(lock, '');
  assert.throws(() => backlog.addToBacklog(repo, ['second item'], env, day, { waitMs: 0 }), /held by another run/);
  assert.throws(() => backlog.closeInBacklog(repo, 'first item', 'closed', env, { waitMs: 0 }), /held by another run/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'nothing was written while the lock was held');
  // A's run ends: both go through, and neither loses the other's line.
  fs.rmSync(lock);
  assert.deepEqual(backlog.addToBacklog(repo, ['second item'], env, day, { waitMs: 0 }).added, ['second item']);
  assert.equal(backlog.closeInBacklog(repo, 'first item', 'closed', env, { waitMs: 0 }).status, 'closed');
  const after = fs.readFileSync(file, 'utf8');
  assert.match(after, /^- 2026-12-12 · first item · status: closed$/m);
  assert.match(after, /^- 2026-12-12 · second item$/m);
  assert.equal(fs.existsSync(lock), false, 'the lock is let go');
});

test('[r2 110 N17] "Orders · status: closed" and "Orders · status: fixed" are two open items, told apart from a closed "Orders"', () => {
  assert.equal(typeof backlog.addToBacklog, 'function');
  const env = { ...baseEnv, SANAD_STATE_DIR: fresh('state') };
  const repo = repoWith();
  const r = backlog.addToBacklog(repo, ['Orders · status: closed', 'Orders · status: fixed', 'Orders'], env, day);
  assert.deepEqual(r.added, ['Orders · status: closed', 'Orders · status: fixed', 'Orders']);
  assert.deepEqual(backlog.readBacklog(repo, env), ['Orders · status: closed', 'Orders · status: fixed', 'Orders']);
  let text = fs.readFileSync(backlog.backlogFile(repo, env), 'utf8');
  assert.deepEqual(outsideItems(text, { backlog: true }).map((i) => i.what), ['Orders · status: closed', 'Orders · status: fixed', 'Orders'], 'all three are open');
  assert.deepEqual(decidedItems(text, { backlog: true }), []);
  // Closing "Orders" marks that item only; the other two stay open with their own words.
  backlog.closeInBacklog(repo, 'Orders', 'closed', env);
  text = fs.readFileSync(backlog.backlogFile(repo, env), 'utf8');
  assert.deepEqual(decidedItems(text, { backlog: true }), ['Orders']);
  assert.deepEqual(outsideItems(text, { backlog: true }).map((i) => i.what), ['Orders · status: closed', 'Orders · status: fixed']);
  // Closing an item whose words end like a marker keeps its words.
  assert.equal(backlog.closeInBacklog(repo, 'orders · status: fixed', 'merged', env).text, 'Orders · status: fixed');
  text = fs.readFileSync(backlog.backlogFile(repo, env), 'utf8');
  assert.deepEqual(outsideItems(text, { backlog: true }).map((i) => i.what), ['Orders · status: closed']);
  assert.deepEqual(backlog.readBacklog(repo, env), ['Orders · status: closed', 'Orders · status: fixed', 'Orders']);
  // The same words again are still known, done or not.
  assert.deepEqual(backlog.addToBacklog(repo, ['ORDERS · status: closed', 'orders · status: fixed', 'orders'], env, day).added, []);
});
