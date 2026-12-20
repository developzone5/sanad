// Round 4 (Codex review PR 113, item 40: an old failing test is rerun alone on the base commit). Three findings:
//   1. old-failures:108 — any installed packages (node_modules) stopped the check, so a Node project never got it. Now the
//      base copy borrows this tree's packages by a link (the dependency files are unchanged); the owner's side is the line
//      he sees: OLD FAILURE for a test that fails on the base too, FROM THIS CHANGE for one that passes there with the
//      packages, and his node_modules untouched afterwards.
//   2. old-failures:73 — an option's value was dropped (`--import ./setup.mjs`), so the run alone ran another command.
//   3. old-failures:128 — the run alone here must see the tree the suite ended on.
// Temp folders only: a home, a state folder, a lock folder, a temp folder and a git config of this test's own.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-old-failure-r4-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
for (const d of ['home', 'state', 'locks', 'tmp']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[sanad]\n\tcores = 1\n');
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^SANAD_|^NODE_TEST_CONTEXT$|^GIT_/i.test(k)) delete env[k];
// The child's own temp folder: the base copy is made there, so the test sees what is left after the run.
Object.assign(env, { HOME: `${root}/home`, USERPROFILE: `${root}/home`, GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1',
  SANAD_STATE_DIR: `${root}/state`, SANAD_CHECK_LOCK_DIR: `${root}/locks`, TEMP: `${root}/tmp`, TMP: `${root}/tmp`, TMPDIR: `${root}/tmp` });
process.env.SANAD_STATE_DIR = `${root}/state`;
const notesDir = await import('../scripts/notes-dir.mjs');
const oldTool = await import('../scripts/old-failures.mjs');

const git = (repo, ...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

// A Node project: lib and its test use an installed package `dep` (node_modules, ignored); an old date test fails already.
const LIB = "import { one } from 'dep';\nexport const add = (a, b) => a + b * one;\n";
const LIB_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './lib.mjs';\ntest('adds', () => { assert.equal(globalThis.READY ?? 1, 1); assert.equal(add(1, 2), 3); });\n";
const OLD_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { one } from 'dep';\ntest('the promo ends this year', () => { assert.equal(new Date('2020-01-01').getUTCFullYear() * one, new Date().getUTCFullYear()); });\n";
function project(name, { change, args, modules = true }) {
  const repo = `${root}/${name}`;
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  write(`${repo}/.gitignore`, 'node_modules/\n');
  // With no packages, `one` is a constant of the file itself.
  const own = (text) => (modules ? text : text.replace("import { one } from 'dep';\n", 'const one = 1;\n'));
  write(`${repo}/lib.mjs`, own(LIB));
  write(`${repo}/lib.test.mjs`, LIB_TEST);
  write(`${repo}/old.test.mjs`, own(OLD_TEST));
  write(`${repo}/setup.mjs`, 'globalThis.READY = 1;\n');
  git(repo, 'add', '.gitignore', 'lib.mjs', 'lib.test.mjs', 'old.test.mjs', 'setup.mjs');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'branch', 'base');
  if (modules) {
    write(`${repo}/node_modules/dep/package.json`, '{ "name": "dep", "type": "module", "main": "index.js" }\n');
    write(`${repo}/node_modules/dep/index.js`, 'export const one = 1;\n');
  }
  change(repo);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'the change');
  const notes = `${root}/notes-${name}`;
  const spec = `${notes}/evidence/auto-suite.json`;
  write(spec, JSON.stringify({ executable: process.execPath, args, cwd: repo, outputRoot: `${notes}/evidence`, timeoutMs: 120000, base: 'base' }, null, 1));
  notesDir.writeTask(notes, { repo, base: 'base', sides: [], suite: `node ${args.join(' ')}` });
  notesDir.setTaskDir(repo, notes);
  const r = spawnSync(process.execPath, [path.join(scripts, 'evidence.mjs'), '--spec', spec], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const line = out.split(/\r?\n/).find((l) => l.startsWith('CHECK_COMPLETED '));
  return { repo, notes, code: r.status, out, receipt: line ? JSON.parse(line.slice('CHECK_COMPLETED '.length)) : null };
}
// The args of the k-th run alone here, from its receipt (metadata.json).
function aloneArgs(notes, k) {
  const dir = `${notes}/evidence/old-failures/here-${k}`;
  const run = fs.readdirSync(dir).find((d) => d.startsWith('check-'));
  return JSON.parse(fs.readFileSync(`${dir}/${run}/metadata.json`, 'utf8')).args;
}

test('[r4 item 40, old-failures:108] a Node project with installed packages gets the check: old and new failures are told apart, its packages are left as they were', () => {
  const s = project('node-project', { args: ['--test', 'lib.test.mjs', 'old.test.mjs'], change: (repo) => write(`${repo}/lib.mjs`, LIB.replace('a + b', 'a - b')) });
  assert.equal(s.receipt.status, 'failed', s.out);
  assert.notEqual(s.code, 0);
  assert.match(s.out, /^OLD FAILURE: old\.test\.mjs — fails alone here \(receipt [\w-]+\) and alone on the base commit [0-9a-f]{7} \(receipt [\w-]+\): old failure, not from this change; the suite stays failed$/m, s.out);
  // It passes alone on the base only with the packages: the base copy borrowed them.
  assert.match(s.out, /^FROM THIS CHANGE: lib\.test\.mjs — fails alone here \(receipt [\w-]+\) and passes alone on the base commit [0-9a-f]{7} \(receipt [\w-]+\)$/m, s.out);
  assert.deepEqual(oldTool.oldFailuresOf(s.notes), ['old.test.mjs']);
  // The owner's packages are as they were, and no base copy (or a link in it) is left behind.
  assert.equal(fs.readFileSync(`${s.repo}/node_modules/dep/index.js`, 'utf8'), 'export const one = 1;\n');
  assert.deepEqual(fs.readdirSync(`${root}/tmp`).filter((d) => d.startsWith('sanad-base-')), []);
  assert.equal(git(s.repo, 'status', '--porcelain'), '');
});

test('[r4 item 40, old-failures:73] node --test: an option of node\'s value list keeps its value, any other option is a flag', () => {
  const s = project('import-value', { modules: false, args: ['--test', '--import', './setup.mjs', 'lib.test.mjs', 'old.test.mjs'], change: (repo) => fs.appendFileSync(`${repo}/lib.mjs`, '// sums\n') });
  assert.equal(s.receipt.status, 'failed', s.out);
  assert.match(s.out, /^OLD FAILURE: old\.test\.mjs — fails alone here /m, s.out);
  assert.deepEqual(aloneArgs(s.notes, 1), ['--test', '--import', './setup.mjs', 'old.test.mjs'], s.out);
  // A flag right before the test files: the files are dropped, the flag stays, and the file runs alone.
  const f = project('flag', { modules: false, args: ['--test', '--no-warnings', 'lib.test.mjs', 'old.test.mjs'], change: (repo) => fs.appendFileSync(`${repo}/lib.mjs`, '// sums\n') });
  assert.match(f.out, /^OLD FAILURE: old\.test\.mjs — fails alone here /m, f.out);
  assert.deepEqual(aloneArgs(f.notes, 1), ['--test', '--no-warnings', 'old.test.mjs'], f.out);
});

// A pytest task whose suite printed one failing file (tests/test_a.py); the run is a fake that records its args and says
// which tree it saw (`hereTree`; the suite ended on tree-a). `args` may be a function of the repository; `base` and
// `change` are more files of the base commit and of the change; `after(repo)` runs once the change is committed.
let pyN = 0;
const PY_LOG = ['============================= test session starts ==============================', 'collected 1 item', '',
  '=========================== short test summary info ============================', 'FAILED tests/test_a.py::test_old - assert 1 == 2',
  '========================= 1 failed in 0.12s =========================='].join('\n') + '\n';
async function pytestTask(args, hereTree = 'tree-a', { executable = 'pytest', base = {}, change = {}, after } = {}) {
  const repo = `${root}/py-${++pyN}`;
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  write(`${repo}/tests/test_a.py`, 'def test_old():\n    assert 1 == 2\n');
  for (const [f, t] of Object.entries({ 'lib.py': 'x = 1\n', ...base })) write(`${repo}/${f}`, t);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'branch', 'base');
  for (const [f, t] of Object.entries({ 'lib.py': 'x = 2\n', ...change })) write(`${repo}/${f}`, t);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'the change');
  if (after) after(repo);
  if (typeof args === 'function') args = args(repo);
  const notes = `${root}/notes-py-${pyN}`;
  write(`${notes}/task.json`, JSON.stringify({ repo, base: 'base', sides: [] }));
  const log = `${notes}/evidence/check-1/stdout.log`;
  write(log, PY_LOG);
  const receipt = { status: 'failed', nativeExitCode: 1, runId: 'suite', stdout: log, stderr: log, source: { toplevel: repo, treeBefore: 'tree-a', treeAfter: 'tree-a' } };
  const calls = [];
  const run = async (o) => { calls.push(o.args); const t = slash(o.cwd).startsWith(repo) ? hereTree : 'tree-base'; return { runId: `r${calls.length}`, status: 'failed', nativeExitCode: 1, stdout: log, source: { treeBefore: t, treeAfter: t } }; };   // 2026-12-20 (PR 118): its log, as a real run has: the failing titles are compared
  const r = await oldTool.checkOldFailures({ receipt, spec: { executable, args, cwd: repo }, notesDir: notes, run });
  return { out: r.lines.join('\n'), calls, notes, repo };
}
const NO_WAY = /^OLD FAILURES NOT CHECKED: tests\/test_a\.py — the suite command has no certain way to run one file alone/m;

// 2026-12-17 (113-4a, owner item 3 after 1.6.0: PR 113's "known, safe side"): pytest's `--` now gets its rerun, the words
// after it read as files and folders; the last cases below assert that (main ran nothing alone there).
test('[r4 item 40, old-failures:73; 113-4a] pytest: -v before a folder is a flag, -k keeps its value, `--` ends the options', async () => {
  // pytest gets the file first: an option with an optional value (--debug) cannot take it.
  for (const [args, alone] of [
    [['-v', 'tests/'], ['tests/test_a.py', '-v']],
    [['-k', 'old', 'tests/'], ['tests/test_a.py', '-k', 'old']],
    [['--tb', 'short', '-x', 'tests/', '--maxfail=2'], ['tests/test_a.py', '--tb', 'short', '-x', '--maxfail=2']],
  ]) {
    const s = await pytestTask(args);
    assert.match(s.out, /^OLD FAILURE: tests\/test_a\.py /m, s.out);
    assert.deepEqual(s.calls, [alone, alone], args.join(' '));
  }
  const dash = await pytestTask(['--', 'tests/']);
  assert.match(dash.out, /^OLD FAILURE: tests\/test_a\.py /m, dash.out);
  assert.deepEqual(dash.calls, [['tests/test_a.py'], ['tests/test_a.py']]);
  const flagged = await pytestTask(['-x', '--', 'tests/']);
  assert.deepEqual(flagged.calls, [['tests/test_a.py', '-x'], ['tests/test_a.py', '-x']], flagged.out);
  // A word after `--` that names no file or folder keeps the shape unclear: no rerun, as before.
  const missing = await pytestTask(['--', 'no-such-folder/']);
  assert.match(missing.out, NO_WAY, missing.out);
  assert.equal(missing.calls.length, 0);
});

// Round 4, Codex on the diff: each case below gave a false OLD FAILURE, or let a base run reach this tree.
test('[r4 codex 4, 6] a value naming this tree absolutely (--basetemp, --require) runs nothing alone: the base run would clear or load this tree', async () => {
  for (const args of [(repo) => ['--basetemp', `${repo}/.tmp`, 'tests/'], (repo) => [`--basetemp=${repo}/.tmp`, 'tests/']]) {
    const s = await pytestTask(args);
    assert.match(s.out, NO_WAY, s.out);
    assert.equal(s.calls.length, 0);
  }
  const n = await pytestTask((repo) => ['--test', '--require', `${repo}/setup.cjs`, 'tests/'], 'tree-a', { executable: 'node', base: { 'setup.cjs': '' } });
  assert.match(n.out, NO_WAY, n.out);
  assert.equal(n.calls.length, 0);
});

test('[r4 codex 5] a value naming a file this change added or changed runs nothing alone: the base copy has another one', async () => {
  for (const change of [{ 'setup.mjs': 'globalThis.READY = 1;\n' }, { 'conf.ini': '[pytest]\n' }]) {
    const name = Object.keys(change)[0];
    const s = await pytestTask(name === 'setup.mjs' ? ['--test', '--import', './setup.mjs', 'tests/'] : ['-c', 'conf.ini', 'tests/'], 'tree-a', { executable: name === 'setup.mjs' ? 'node' : 'pytest', change });
    assert.match(s.out, NO_WAY, s.out);
    assert.equal(s.calls.length, 0);
  }
  // Unchanged since the base: it runs alone as before.
  const same = await pytestTask(['-c', 'conf.ini', 'tests/'], 'tree-a', { base: { 'conf.ini': '[pytest]\n' } });
  assert.deepEqual(same.calls[0], ['tests/test_a.py', '-c', 'conf.ini']);
});

test('[r4 codex 7] node reads --test_name_pattern as --test-name-pattern: its value stays with it', async () => {
  const s = await pytestTask(['--test', '--test_name_pattern', 'auth', 'tests/'], 'tree-a', { executable: 'node', base: { 'auth/x.txt': '' } });
  assert.deepEqual(s.calls[0], ['--test', '--test_name_pattern', 'auth', 'tests/test_a.py'], s.out);
});

test('[r4 codex 8, 10] coverage is left out of the runs alone (thresholds fail one file that passes); pytest-cov gets --no-cov', async () => {
  const p = await pytestTask(['--tb', 'short', 'tests/', '--cov', '--cov-fail-under', '90']);
  assert.deepEqual(p.calls[0], ['tests/test_a.py', '--tb', 'short', '--no-cov'], p.out);
  const n = await pytestTask(['--test', '--experimental-test-coverage', '--test-coverage-lines', '90', '--test-shard=2/2', 'tests/'], 'tree-a', { executable: 'node' });
  assert.deepEqual(n.calls[0], ['--test', 'tests/test_a.py'], n.out);
  const v = await pytestTask(['run', '--coverage', '--coverage.thresholds.lines=90'], 'tree-a', { executable: 'vitest' });
  assert.ok(v.calls.length && v.calls[0].every((a) => !a.startsWith('--coverage')), JSON.stringify(v.calls));
});

test('[r4 codex 9] npm test runs nothing alone: its script may run the whole suite again', async () => {
  const s = await pytestTask(['test'], 'tree-a', { executable: 'npm' });
  assert.match(s.out, NO_WAY, s.out);
  assert.equal(s.calls.length, 0);
});

test('[r4 codex 3] a package in node_modules that links back into this repository (a workspace): not checked', async () => {
  const s = await pytestTask(['tests/'], 'tree-a', { base: { '.gitignore': 'node_modules/\n', 'packages/lib/index.js': 'module.exports = 1;\n' }, change: { 'packages/lib/index.js': 'module.exports = 2;\n' },
    after: (repo) => { fs.mkdirSync(`${repo}/node_modules/@org`, { recursive: true }); fs.symlinkSync(`${repo}/packages/lib`, `${repo}/node_modules/@org/lib`, 'junction'); } });
  assert.match(s.out, /^OLD FAILURES NOT CHECKED: a package in node_modules links back into this repository/m, s.out);
  assert.equal(s.calls.length, 0);
});

// Needs a tracked symbolic link in the base commit to a folder that exists only after checkout: Git for Windows checks it
// out as a file (or a file link), so only macOS and Linux (CI) run it.
test('[r4 codex 2] a link of the base commit that leads into this tree\'s packages: no link is made through it', { skip: process.platform === 'win32' && 'macOS and Linux only' }, async () => {
  // The base commit holds `web` as a link to node_modules/pkg; HEAD has a real web folder with its own packages.
  const repo2 = `${root}/py-sym`;
  fs.mkdirSync(repo2, { recursive: true });
  git(repo2, 'init', '-q');
  write(`${repo2}/.gitignore`, 'node_modules/\n');
  write(`${repo2}/tests/test_a.py`, 'def test_old():\n    assert 1 == 2\n');
  fs.symlinkSync('node_modules/pkg', `${repo2}/web`);
  git(repo2, 'add', '-A');
  git(repo2, 'commit', '-q', '-m', 'base');
  git(repo2, 'branch', 'base');
  fs.unlinkSync(`${repo2}/web`);
  write(`${repo2}/web/app.py`, 'x = 1\n');
  git(repo2, 'add', '-A');
  git(repo2, 'commit', '-q', '-m', 'the change');
  write(`${repo2}/node_modules/pkg/index.js`, '');
  write(`${repo2}/web/node_modules/x/index.js`, '');
  const notes = `${root}/notes-py-sym`;
  write(`${notes}/task.json`, JSON.stringify({ repo: repo2, base: 'base', sides: [] }));
  const log = `${notes}/evidence/check-1/stdout.log`;
  write(log, PY_LOG);
  const receipt = { status: 'failed', nativeExitCode: 1, runId: 'suite', stdout: log, stderr: log, source: { toplevel: repo2, treeBefore: 'tree-a', treeAfter: 'tree-a' } };
  const run = async (o) => ({ runId: 'r', status: 'failed', nativeExitCode: 1, source: { treeBefore: 'tree-a', treeAfter: 'tree-a' } });
  const r = await oldTool.checkOldFailures({ receipt, spec: { executable: 'pytest', args: ['tests/'], cwd: repo2 }, notesDir: notes, run });
  assert.match(r.lines.join('\n'), /^OLD FAILURES NOT CHECKED: no copy of the base commit could be made/m);
  assert.deepEqual(fs.readdirSync(`${repo2}/node_modules/pkg`), ['index.js'], 'nothing was made inside the user\'s packages');
});

test('[r4 item 40, old-failures:128] code changed after the suite: the run alone here saw another tree, so nothing is told as old', async () => {
  const { out, calls, notes } = await pytestTask([], 'tree-b');
  assert.match(out, /^OLD FAILURES NOT CHECKED: tests\/test_a\.py — the code changed after the suite ran; the suite stays failed$/m, out);
  assert.equal(calls.length, 1, 'nothing runs on the base');
  assert.deepEqual(oldTool.oldFailuresOf(notes), []);
});
