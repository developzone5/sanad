// 2026-12-20 (owner, 1.6.4 item 7): "Known failures. Per repo, keep in Sanad's own state folder (never in the repo) the
// tests that fail on the base commit. A failure on that list is reported once as already failing before the change, with
// no comparison rounds. The list is refreshed when the base changes." (TUW-273: an old test that fails at random was
// compared again.)
// These tests pin, through the real evidence helper on throwaway repositories: the first failed suite compares the
// untouched failing file alone here and on the base and saves it on the repository's list in the state folder; the next
// failed suite reports it from the list with no run alone; a new base compares again and replaces the list; a suite on the
// test machine reports a listed file from the list; the list is never kept inside the repository.
// Temp folders only: a home, a state folder, a lock folder and a git config of this test's own.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// Namespace import: on the old code each test fails by its own assertion, never by a load error of the whole file.
const oldTool = await import('../scripts/old-failures.mjs').catch(() => ({}));

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r164-known-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
for (const d of ['home', 'state', 'locks']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[sanad]\n\tcores = 1\n');
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^SANAD_|^NODE_TEST_CONTEXT$|^GIT_/i.test(k)) delete env[k];
Object.assign(env, { HOME: `${root}/home`, USERPROFILE: `${root}/home`, GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1',
  SANAD_STATE_DIR: `${root}/state`, SANAD_CHECK_LOCK_DIR: `${root}/locks` });
process.env.SANAD_STATE_DIR = `${root}/state`;
process.env.GIT_CONFIG_GLOBAL = `${root}/gitconfig`;
const notesDir = await import('../scripts/notes-dir.mjs');

const git = (repo, ...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const LIB = 'export const add = (a, b) => a + b;\n';
const LIB_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './lib.mjs';\ntest('adds two numbers', () => { assert.equal(add(1, 2), 3); });\n";
const OLD_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('the promo ends this year', () => { assert.equal(new Date('2020-01-01').getUTCFullYear(), new Date().getUTCFullYear()); });\n";

function repoWith(name) {
  const repo = `${root}/${name}`;
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  write(`${repo}/lib.mjs`, LIB);
  write(`${repo}/lib.test.mjs`, LIB_TEST);
  write(`${repo}/old.test.mjs`, OLD_TEST);
  git(repo, 'add', 'lib.mjs', 'lib.test.mjs', 'old.test.mjs');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'branch', 'base');
  write(`${repo}/lib.mjs`, `// sums\n${LIB}`);
  git(repo, 'add', 'lib.mjs');
  git(repo, 'commit', '-q', '-m', 'the change');
  const notes = `${root}/notes-${name}`;
  const spec = `${notes}/evidence/auto-suite.json`;
  write(spec, JSON.stringify({ executable: process.execPath, args: ['--test', 'lib.test.mjs', 'old.test.mjs'], cwd: repo, outputRoot: `${notes}/evidence`, timeoutMs: 120000, base: 'base' }, null, 1));
  notesDir.writeTask(notes, { repo, base: 'base', sides: [], suite: 'node --test lib.test.mjs old.test.mjs' });
  notesDir.setTaskDir(repo, notes);
  return { repo, notes, spec };
}
function suite({ repo, spec }) {
  const r = spawnSync(process.execPath, [path.join(scripts, 'evidence.mjs'), '--spec', spec], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const line = out.split(/\r?\n/).find((l) => l.startsWith('CHECK_COMPLETED '));
  return { code: r.status, out, receipt: line ? JSON.parse(line.slice('CHECK_COMPLETED '.length)) : null };
}
const knownFiles = () => (fs.existsSync(`${root}/state/known-failures`) ? fs.readdirSync(`${root}/state/known-failures`).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(`${root}/state/known-failures/${f}`, 'utf8'))) : []);
const KNOWN = /^OLD FAILURE: old\.test\.mjs — on this repository's list of tests that already fail on the base commit [0-9a-f]{7} \(Sanad's own state folder, from an earlier run alone there\): old failure, not from this change; not compared again; the suite stays failed$/m;

test('[1.6.4 item 7] a failure on the repository\'s list is reported once from the list, with no run alone here or on the base', () => {
  assert.equal(typeof oldTool.knownStore, 'function', 'old-failures.mjs exports knownStore');
  const task = repoWith('listed');
  const first = suite(task);
  assert.equal(first.receipt.status, 'failed', first.out);
  assert.match(first.out, /^OLD FAILURE: old\.test\.mjs — fails alone here \(receipt [\w-]+\) and alone on the base commit /m, first.out);
  const base = git(task.repo, 'rev-parse', 'base');
  const saved = knownFiles().find((r) => r.base === base);
  assert.deepEqual(saved && saved.files, ['old.test.mjs'], JSON.stringify(knownFiles()));
  assert.equal(git(task.repo, 'status', '--porcelain', '--ignored'), '', 'nothing is written inside the repository');
  const runs = () => fs.readdirSync(`${task.notes}/evidence/old-failures`).length;
  const before = runs();
  const second = suite(task);
  assert.equal(second.receipt.status, 'failed', 'the suite stays failed and blocks as before');
  assert.match(second.out, KNOWN, second.out);
  assert.equal(second.out.match(/^OLD FAILURE: old\.test\.mjs/gm).length, 1, 'reported once');
  assert.doesNotMatch(second.out, /fails alone here/);
  assert.equal(runs(), before, 'no run alone here or on the base');
});

test('[1.6.4 item 7] a new base commit compares again and replaces the list', () => {
  const task = repoWith('rebased');
  suite(task);
  const old = git(task.repo, 'rev-parse', 'base');
  git(task.repo, 'branch', '-f', 'base', 'HEAD');
  write(`${task.repo}/lib.mjs`, `// sums two numbers\n${LIB}`);
  git(task.repo, 'add', 'lib.mjs');
  git(task.repo, 'commit', '-q', '-m', 'one more change');
  const r = suite(task);
  assert.match(r.out, /^OLD FAILURE: old\.test\.mjs — fails alone here \(receipt [\w-]+\) and alone on the base commit /m, r.out);
  assert.doesNotMatch(r.out, KNOWN);
  const fresh = git(task.repo, 'rev-parse', 'base');
  const mine = knownFiles().filter((rec) => rec.base === fresh || rec.base === old);
  assert.equal(mine.length, 1, 'one list per repository');
  assert.equal(mine[0].base, fresh);
});

test('[1.6.4 item 7] a suite on the test machine reports a listed file from the list, and runs nothing', async () => {
  assert.equal(typeof oldTool.knownStore, 'function', 'old-failures.mjs exports knownStore');
  const task = repoWith('remote');
  const first = suite(task);
  let ran = 0;
  const r = await oldTool.checkOldFailures({ receipt: first.receipt, spec: { executable: 'ssh', args: ['pc2', 'node --test'], remote: true }, notesDir: task.notes, run: () => { ran++; return null; } });
  assert.equal(ran, 0);
  assert.equal(r.receipt, first.receipt);
  assert.match(r.lines.join('\n'), KNOWN);
  // 1.6.5 item 3: the test machine now compares there; with every failing file on the list, nothing else is reported.
  assert.doesNotMatch(r.lines.join('\n'), /NOT CHECKED/);
});

// ---------- 2026-12-20: findings of the Codex attack on PR 118, each red on the code before its fix ----------
test('[PR 118 attack] a new failure inside a listed file is never called old', () => {
  const task = repoWith('fresh');
  // A second test of the listed file reads the changed library: it passes on the base and fails after the next change.
  write(`${task.repo}/old.test.mjs`, OLD_TEST + "import { add } from './lib.mjs';\ntest('adds in the old file', () => { assert.equal(add(1, 2), 3); });\n");
  git(task.repo, 'add', 'old.test.mjs'); git(task.repo, 'commit', '-q', '-m', 'two tests');
  git(task.repo, 'branch', '-f', 'base', 'HEAD');
  write(`${task.repo}/lib.mjs`, `// the sum\n${LIB}`);
  git(task.repo, 'add', 'lib.mjs'); git(task.repo, 'commit', '-q', '-m', 'a comment');
  assert.match(suite(task).out, /^OLD FAILURE: old\.test\.mjs — fails alone here/m);
  write(`${task.repo}/lib.mjs`, 'export const add = (a, b) => a - b;\n');
  git(task.repo, 'add', 'lib.mjs'); git(task.repo, 'commit', '-q', '-m', 'a real bug');
  const r = suite(task);
  assert.doesNotMatch(r.out, /^OLD FAILURE: old\.test\.mjs/m, r.out);
  assert.match(r.out, /^OLD FAILURES NOT CHECKED: old\.test\.mjs — it fails on the base commit [0-9a-f]{7} too, but "adds in the old file" fails here and not there/m, r.out);
});

test('[PR 118 attack] a list another work folder saved meanwhile is kept, not overwritten', async () => {
  const task = repoWith('meanwhile');
  const base = git(task.repo, 'rev-parse', 'base');
  const store = await oldTool.knownStore(task.repo);
  const first = suite(task);
  fs.rmSync(store.file, { force: true });
  // The other folder's save lands while this folder's comparison runs: written just before its first run alone.
  let saved = false;
  const { runCommand } = await import('../scripts/evidence.mjs');
  delete process.env.NODE_TEST_CONTEXT;   // the runs alone start node --test themselves; inside a test run it would run nothing
  await oldTool.checkOldFailures({ receipt: first.receipt, spec: JSON.parse(fs.readFileSync(task.spec, 'utf8')), notesDir: task.notes,
    run: (...a) => { if (!saved) { saved = true; write(store.file, JSON.stringify({ kind: 'sanad-known-failures', base, files: ['lib.test.mjs'], tests: { 'lib.test.mjs': ['adds two numbers'] } })); } return runCommand(...a); } });
  assert.ok(saved, 'the comparison ran');
  assert.deepEqual((await oldTool.knownStore(task.repo)).files, ['lib.test.mjs', 'old.test.mjs']);
});

test('[1.6.4 item 7] the list is never kept inside the repository', async () => {
  assert.equal(typeof oldTool.knownStore, 'function', 'old-failures.mjs exports knownStore');
  const task = repoWith('inside');
  const was = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = `${task.repo}/.sanad-state`;
  try { assert.equal(await oldTool.knownStore(task.repo), null); } finally { process.env.SANAD_STATE_DIR = was; }
  const store = await oldTool.knownStore(task.repo);
  assert.ok(store && !slash(store.file).startsWith(`${task.repo}/`), JSON.stringify(store));
  assert.ok(slash(store.file).startsWith(`${root}/state/known-failures/`), store.file);
});
