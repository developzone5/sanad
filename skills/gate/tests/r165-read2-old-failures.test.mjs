// 2026-12-22 (owner, 1.6.5 item 3; review of 1.6.5 and its second read). Two leaks of the comparison with the base commit:
//   - the program of a suite written with a doubled slash (C:/R//task/bin/node.exe, the folder C:/R/task for Windows) ran the
//     task's own code in the run on the base commit;
//   - Jest reads a file name as a pattern, so the run of saves.test.js alone ran web/saves.test.js too, and that file's
//     failure hid the answer about saves.test.js.
// Every run is a stand-in that only answers; no ssh program is started. Temp folders only.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const taskTool = path.resolve(scripts, '..', '..', '..', 'scripts', 'remote', 'task-folder.mjs');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-old-'))));
for (const d of ['state', 'locks']) fs.mkdirSync(`${root}/${d}`);
process.env.SANAD_STATE_DIR = `${root}/state`;
process.env.SANAD_CHECK_LOCK_DIR = `${root}/locks`;
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = Read Test\n\temail = read@example.invalid\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = `${root}/gitconfig`;
process.env.GIT_CONFIG_NOSYSTEM = '1';
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const tool = (name) => import(pathToFileURL(path.join(scripts, name)).href);
// Every git command names its throwaway repository by its full temp path (-C), never by the folder it happens to run in.
const git = (repo, ...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let n = 0;
/** A repository whose change edits lib.js, with a task on the branch `base`; `files`: the test files of both commits. */
async function task(files, config = {}) {
  const repo = `${root}/t${++n}`, notes = `${root}/notes-${n}`;
  const write = (f, text) => { fs.mkdirSync(path.dirname(`${repo}/${f}`), { recursive: true }); fs.writeFileSync(`${repo}/${f}`, text); };
  fs.mkdirSync(repo); git(repo, 'init', '-q');
  for (const f of ['lib.js', ...files]) write(f, '1;\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'branch', 'base');
  write('lib.js', '2;\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'the change');
  for (const [k, v] of Object.entries(config)) git(repo, 'config', k, v);
  (await tool('notes-dir.mjs')).writeTask(notes, { repo, base: 'base', sides: [] });
  return { repo, notes, tree: git(repo, 'rev-parse', 'HEAD^{tree}') };
}
let logs = 0;
/** A receipt of a run of the task's code that printed `text`: failed when `failed`, else passed. */
const receiptOf = (t, text, failed) => {
  const stdout = `${root}/log-${++logs}.log`;
  fs.writeFileSync(stdout, text);
  return { status: failed ? 'failed' : 'passed', nativeExitCode: failed ? 1 : 0, signal: null, reason: null, runId: `run-${logs}`, stdout, stderr: '', source: { toplevel: t.repo, treeBefore: t.tree, treeAfter: t.tree } };
};
const check = async (t, suite, spec, run) => (await (await tool('old-failures.mjs')).checkOldFailures({ receipt: receiptOf(t, suite, true), notesDir: t.notes, spec, run })).lines.join('\n');

const NODE_LOG = ['✖ saves (1ms)', 'ℹ tests 1', '', '✖ failing tests:', '', 'test at a.test.mjs:3:1', '✖ saves (1ms)', '  AssertionError [ERR_ASSERTION]: no', ''].join('\n');
/** The number of runs a suite on the test machine starts for its failing file, and its lines; `program(folder)`: its first word. */
async function there(program) {
  const t = await task(['a.test.mjs'], { 'sanad.remoteHost': 'pc2', 'sanad.remoteRepo': 'C:/R/App' });
  askSecondPc(t.repo, { state: process.env.SANAD_STATE_DIR, notes: t.notes });
  const { folder } = (await import(pathToFileURL(taskTool).href)).taskOf(t.repo);
  let ran = 0;
  const spec = { executable: `${root}/no-such-folder/ssh`, args: ['pc2', `cd /d ${folder} && ${program(folder)} --test a.test.mjs`], cwd: t.repo };
  const text = await check(t, NODE_LOG, spec, async () => { ran++; return receiptOf(t, '', false); });
  return { ran, text };
}

test('a program in the task\'s folder there is refused, however its path is written', async () => {
  const doubled = (f) => f.replace('C:/R/', 'C:/R//');
  for (const [why, program] of [
    ['a doubled slash', (f) => `${doubled(f)}/bin/node.exe`],
    ['three slashes after the drive', (f) => `${f.replace('C:/', 'C:///')}/bin/node.exe`],
    ['doubled backslashes', (f) => `${doubled(f).replace(/\//g, '\\')}\\bin\\node.exe`],
    ['another case', (f) => `${doubled(f).toUpperCase()}/bin/node.exe`],
    ['a dot at the end of the folder, which Windows drops', (f) => `${f}./bin/node.exe`],
    ['a space there, which Windows drops', (f) => `"${f} /bin/node.exe"`],
  ]) {
    const { ran, text } = await there(program);
    assert.equal(ran, 0, `${why}: ${text}`);
    assert.match(text, /^OLD FAILURES NOT CHECKED: a\.test\.mjs — the suite command has no certain way to run one file alone/m, `${why}: ${text}`);
  }
});

test('a program in another folder there still runs, with a space or a doubled slash in its path (control)', async () => {
  for (const program of ['node', 'C:/node20/node.exe', '"C:/Program Files/nodejs/node.exe"', '"C:/Program Files//nodejs/node.exe"']) {
    const { ran, text } = await there(() => program);
    assert.equal(ran, 1, `${program}: ${text}`);
    assert.match(text, /it passes alone on pc2/, `${program}: ${text}`);
  }
});

test('on this PC a path of this tree with a doubled slash, glued to its option, runs nothing', async () => {
  const t = await task(['tests/test_a.py', 'conf.ini']);
  let ran = 0;
  const at = t.repo.lastIndexOf('/');
  const text = await check(t, 'FAILED tests/test_a.py::test_old - assert 1 == 2\n===== 1 failed in 0.02s =====\n',
    { executable: 'pytest', args: [`-c${t.repo.slice(0, at)}/${t.repo.slice(at)}/conf.ini`, 'tests/'], cwd: t.repo }, async () => { ran++; return null; });
  assert.equal(ran, 0, text);
  assert.match(text, /no certain way to run one file alone/);
});

test('on this PC a program that is a file of the repository runs nothing; one the repository ignores still runs', async () => {
  const suite = 'FAILED tests/test_a.py::test_old - assert 1 == 2\n===== 1 failed in 0.02s =====\n';
  // 2026-12-22 (third read of 1.6.5): an unchanged relative one stands in each copy, so it runs (r165-read3-old-failures.test.mjs).
  for (const [program, runs] of [[(r) => `${r}/bin/pytest`, 0], [(r) => `${r.replace(/\/([^/]+)$/, '//$1')}/bin/pytest`, 0], [() => './bin/pytest', 1], [(r) => `${r}/.venv/bin/pytest`, 1], [() => 'pytest', 1]]) {
    const t = await task(['tests/test_a.py', 'bin/pytest']);
    fs.appendFileSync(`${t.repo}/.git/info/exclude`, '/.venv/\n');
    fs.mkdirSync(`${t.repo}/.venv/bin`, { recursive: true });
    fs.writeFileSync(`${t.repo}/.venv/bin/pytest`, '');
    let ran = 0;
    const text = await check(t, suite, { executable: program(t.repo), args: ['tests/'], cwd: t.repo }, async () => { ran++; return receiptOf(t, '', false); });
    assert.equal(ran, runs, `${program(t.repo)}: ${text}`);
    assert.match(text, runs ? /it passes alone here/ : /^OLD FAILURES NOT CHECKED: the suite's program is a file of this repository/m, text);
  }
});

const JEST = (files) => files.map((f) => `FAIL ${f}\n  ● saves\n\n    expect(1).toBe(2)\n`).join('\n') + `\nTests:       ${files.length} failed, ${files.length} total\n`;
/** A suite of `args` that failed in saves.test.js, on a base where only web/saves.test.js fails. The stand-in picks files as Jest does. */
async function jest(args, suite = ['saves.test.js']) {
  const all = ['saves.test.js', 'web/saves.test.js'], ran = [];
  const t = await task(all);
  const text = await check(t, JEST(suite), { executable: 'jest', args, cwd: t.repo }, async (s) => {
    const named = s.args.filter((a) => !a.startsWith('-')), exact = s.args.includes('--runTestsByPath');
    const picked = all.filter((f) => named.some((w) => (exact ? f === w : new RegExp(w).test(f))));
    const fails = picked.filter((f) => (slash(s.cwd).startsWith(t.repo) ? 'saves.test.js' : 'web/saves.test.js') === f);
    ran.push({ args: s.args, picked });
    return receiptOf(t, JEST(fails), fails.length > 0);
  });
  return { text, ran };
}

test('Jest runs the one file alone, not every file whose name holds its name', async () => {
  for (const args of [[], ['--ci'], ['--runTestsByPath', 'saves.test.js', 'web/saves.test.js']]) {
    const { text, ran } = await jest(args);
    assert.deepEqual(ran.map((r) => r.picked), [['saves.test.js'], ['saves.test.js']], `${args.join(' ')}: ${text}`);
    assert.match(text, /^FROM THIS CHANGE: saves\.test\.js — fails alone here /m, text);
  }
});

test('a Jest command with "--" has no certain way to take the exact path', async () => {
  const { text, ran } = await jest(['--ci', '--', 'saves.test.js']);
  assert.equal(ran.length, 0, text);
  assert.match(text, /^OLD FAILURES NOT CHECKED: saves\.test\.js — the suite command has no certain way to run one file alone/m, text);
});
