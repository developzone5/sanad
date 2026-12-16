import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 3: old-failure credit, items D1-D4, F16-F25, F28). The owner's rule: a failing
// test of the task's full suite counts as old (excused) ONLY in the plain certain case; every other case keeps the suite
// failed with the NOT CHECKED wording. Each test below is one item: a run the old code credited as "old", which must now
// stay failed. The base run is a fake (`run`), writing the runner's own lines into its output folder; the repository is a
// throwaway git repository of this test (safe-env strips every GIT_* of the parent, a git config of its own).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkOldFailures, readFailures } from '../scripts/old-failures.mjs';
import { testCount } from '../scripts/run-summary.mjs';

const slash = (p) => String(p).replace(/\\/g, '/');
// evidence.mjs's taskFiles, as it reads git (the merge base of HEAD with the named base, the files changed since and the
// untracked ones), and no narrowing of the base run's command: this file tests old-failures.mjs alone.
function taskFiles(top, named) {
  try {
    const base = git(top, 'merge-base', 'HEAD', named);
    const list = (...a) => git(top, ...a).split('\0').filter(Boolean);
    return { base, changed: [...list('diff', '--name-only', '--no-renames', '-z', base, '--'), ...list('ls-files', '--others', '--exclude-standard', '-z')], tracked: list('ls-files', '-z') };
  } catch { return null; }
}
const rerunArgs = () => null;
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-oldfail-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = `${root}/gitconfig`;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const git = (repo, ...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

// pytest's own lines: the session rule, the short summary, the closing totals.
const py = (fails, summary, extra = []) => ['============================= test session starts ==============================', 'collected 3 items', '', ...extra,
  '=========================== short test summary info ============================', ...fails, `========================= ${summary} in 0.12s ==========================`].join('\n') + '\n';
const OLD = py(['FAILED tests/test_a.py::test_old - assert 1 == 2'], '1 failed, 2 passed');
// dotnet test's own lines for one failing test of a project; `at` is the folder the run printed.
const dotnet = (at, target) => ['  Failed Shop.Tests.CalcTests.Adds [12 ms]', '  Error Message:', '   Assert.Equal() Failure', '  Stack Trace:',
  `     at Shop.Tests.CalcTests.Adds() in ${slash(at)}/Shop.Tests/CalcTests.cs:line 12`, '',
  `Failed!  - Failed:     1, Passed:     1, Skipped:     0, Total:     2, Duration: 1 s - Shop.Tests.dll (${target})`].join('\n') + '\n';
const vitest = (project) => [` FAIL  |${project}| src/a.test.ts > math > adds`, 'AssertionError: expected 1 to be 2', ' Test Files  1 failed (1)', '      Tests  1 failed | 1 passed (2)'].join('\n') + '\n';

const BASE_FILES = { 'lib.py': 'x = 1\n', 'tests/test_a.py': 'def test_old():\n    assert 1 == 2\n', 'Shop.Tests/CalcTests.cs': '// tests\n', 'src/a.test.ts': '// tests\n', '.gitignore': 'node_modules/\n' };
let n = 0;
/**
 * A task: a repository with a base commit (branch `base`) and the change on main, its notes folder (task.json with `taskBase`
 * when given), the failed suite receipt with the head's log, and a fake base run that prints `base` (a string, or a function
 * of the folder it ran in) and exits `baseExit`.
 */
async function scenario({ change = { 'lib.py': 'x = 2\n' }, taskBase = 'base', spec = {}, exit = 1, head = OLD, base = OLD, baseExit = 1, before } = {}) {
  const id = ++n;
  const repo = `${root}/r${id}`;
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  for (const [f, t] of Object.entries(BASE_FILES)) write(`${repo}/${f}`, t);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'branch', 'base');
  for (const [f, t] of Object.entries(change)) write(`${repo}/${f}`, t);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'the change');
  const notes = `${root}/notes${id}`;
  fs.mkdirSync(`${notes}/evidence`, { recursive: true });
  if (taskBase !== null) write(`${notes}/task.json`, JSON.stringify({ repo, base: taskBase, sides: [] }));
  const tree = git(repo, 'rev-parse', 'HEAD^{tree}'), baseTree = git(repo, 'rev-parse', 'base^{tree}');
  let runs = 0;
  const run = async (o) => {
    runs++;
    fs.mkdirSync(o.outputRoot, { recursive: true });
    const stdout = path.join(o.outputRoot, 'stdout.log'), stderr = path.join(o.outputRoot, 'stderr.log');
    fs.writeFileSync(stdout, typeof base === 'function' ? base(o.cwd) : base);
    fs.writeFileSync(stderr, '');
    return { runId: `base-run-${id}-${runs}`, stdout, stderr, nativeExitCode: baseExit, source: { treeBefore: baseTree, treeAfter: baseTree } };
  };
  if (before) before({ repo, notes, id });
  const check = async (k = 1) => {
    const runDir = `${notes}/evidence/check-${k}`;
    fs.mkdirSync(runDir, { recursive: true });
    write(`${runDir}/stdout.log`, typeof head === 'function' ? head(repo) : head);
    write(`${runDir}/stderr.log`, '');
    const receipt = { status: 'failed', nativeExitCode: exit, runId: `check-${k}`, cwd: repo, stdout: `${runDir}/stdout.log`, stderr: `${runDir}/stderr.log`, runDir,
      source: { toplevel: repo, treeBefore: tree, treeAfter: tree } };
    const r = await checkOldFailures({ receipt, spec: { executable: 'pytest', args: [], cwd: repo, base: 'base', ...spec }, notesDir: notes, tools: { runCommand: run, taskFiles, rerunArgs }, run, note: () => {} });
    return { r, runDir, out: r ? r.lines.join('\n') : '' };
  };
  const first = await check(1);
  return { ...first, repo, notes, runs: () => runs, again: check };
}
const stays = (s, word = /OLD FAILURES NOT CHECKED|NOT CHECKED ON THE BASE|FROM THIS CHANGE/) => {
  assert.ok(s.r, 'a failed suite gets an answer');
  assert.equal(s.r.receipt.status, 'failed', s.out);
  assert.equal(s.r.receipt.oldFailures, undefined, s.out);
  assert.match(s.out, word);
};

test('[family 3] the plain certain case still counts an old failure as old, with both base logs beside the receipt', async () => {
  const s = await scenario();
  assert.equal(s.r.receipt.status, 'passed', s.out);
  assert.deepEqual(s.r.receipt.oldFailures.tests, ['tests/test_a.py::test_old']);
  assert.equal(s.r.receipt.oldFailures.baseRuns.length, 1);
  for (const f of [s.r.receipt.oldFailures.baseRuns[0].stdout, s.r.receipt.oldFailures.baseRuns[0].stderr]) {
    assert.ok(fs.existsSync(f) && slash(path.dirname(f)) === s.runDir, `base log kept in the run folder: ${f}`);
  }
});

test('[D1] a run that stops at the first failure (-x, "stopping after") is not read for certain', async () => {
  const stopped = py(['FAILED tests/test_a.py::test_old - assert 1 == 2'], '1 failed, 2 passed', ['!!!!!!!!!!!!!!!!!!!! stopping after 1 failures !!!!!!!!!!!!!!!!!!!!']);
  assert.equal(readFailures(stopped, { cwd: `${root}/r1`, top: `${root}/r1` }).certain, false);
  stays(await scenario({ spec: { args: ['-x'] }, head: stopped, base: stopped }), /OLD FAILURES NOT CHECKED/);
  stays(await scenario({ spec: { args: ['-x'] } }), /OLD FAILURES NOT CHECKED/);
});

test('[D2] a suite that exits 2 (interrupted, a collection error) is not checked', async () => {
  const cut = py(['FAILED tests/test_a.py::test_old - assert 1 == 2'], '1 failed, 1 passed', ['!!!!!!!!!!!!!!!!!!!! KeyboardInterrupt !!!!!!!!!!!!!!!!!!!!']);
  stays(await scenario({ exit: 2, head: cut, base: cut, baseExit: 2 }), /OLD FAILURES NOT CHECKED/);
  stays(await scenario({ exit: 2 }), /OLD FAILURES NOT CHECKED/);
});

test('[D3] the base comes from task.json only, and must be a commit strictly before HEAD', async () => {
  const s = await scenario({ taskBase: null, spec: { base: 'base' } });
  stays(s, /OLD FAILURES NOT CHECKED/);
  assert.equal(s.runs(), 0, 'no base run');
  stays(await scenario({ taskBase: 'main', spec: { base: 'main' } }), /OLD FAILURES NOT CHECKED/);
});

test('[D4][F20] a log with the marks of two runners is not read for certain', () => {
  const top = `${root}/marks`;
  for (const f of ['src/b.test.js', 'tests/test_a.py']) write(`${top}/${f}`, '');
  const at = { cwd: top, top };
  const jestAndNode = ['FAIL src/b.test.js', '  ● grp › works', 'Test Suites: 1 failed, 1 total', 'Tests:       1 failed, 1 total', 'TAP version 13', '# tests 5', '# fail 3'].join('\n');
  assert.equal(readFailures(jestAndNode, at).certain, false, 'a node run that quotes Jest lines is not a Jest run');
  const jestAndDotnet = ['FAIL src/b.test.js', '  ● grp › works', 'Test Suites: 1 failed, 1 total', 'Tests:       1 failed, 1 total', 'Failed!  - Failed:     2, Passed:     1, Skipped:     0, Total:     3, Duration: 1 s'].join('\n');
  assert.equal(readFailures(jestAndDotnet, at).certain, false, 'a dotnet failure beside the Jest run is not dropped');
});

test('[D4] the gate zeroes a failed count only for a certain old-failure result', () => {
  const log = `${root}/count.log`;
  write(log, 'Test Suites: 1 failed, 1 total\nTests:       1 failed, 1 passed, 2 total\n');
  const receipt = { status: 'passed', stdout: log, stderr: '', oldFailures: { tests: ['x'], counted: 1 } };
  assert.equal(testCount(receipt).failed, 1, 'a record with no certain mark keeps its failed count');
  assert.equal(testCount({ ...receipt, oldFailures: { tests: ['x', 'y'], counted: 1, certain: true, parents: 0 } }).failed, 1, 'counts that do not add up keep it');
  const ok = testCount({ ...receipt, oldFailures: { tests: ['x'], counted: 1, certain: true, parents: 0 } });
  assert.equal(ok.failed, 0);
  assert.equal(ok.old, 1);
});

test('[F16] a repository with installed packages is not checked: the base copy never borrows this work tree\'s node_modules', async () => {
  const s = await scenario({ before: ({ repo }) => write(`${repo}/node_modules/dep/index.js`, '') });
  stays(s, /OLD FAILURES NOT CHECKED/);
  assert.equal(s.runs(), 0, 'no base run');
});

test('[F17] a change to a dependency file is not checked on the base', async () => {
  for (const change of [{ 'requirements.txt': 'pkg==2\n' }, { 'package.json': '{}\n' }, { 'Shop.Tests/Shop.Tests.csproj': '<Project/>\n' }]) {
    const s = await scenario({ change });
    stays(s, /OLD FAILURES NOT CHECKED/);
    assert.equal(s.runs(), 0, 'no base run');
  }
});

test('[F18] a base run whose reading is not certain excuses nothing', async () => {
  stays(await scenario({ base: py(['FAILED tests/test_a.py::test_old - assert 1 == 2'], '2 failed, 1 passed') }), /NOT CHECKED ON THE BASE/);
});

test('[F19] a base run that exited 0 excuses nothing, whatever its lines say', async () => {
  stays(await scenario({ spec: { executable: 'dotnet', args: ['test'] }, head: (at) => dotnet(at, 'net8.0'), base: (at) => dotnet(at, 'net8.0'), baseExit: 0 }), /FROM THIS CHANGE/);
});

test('[F21] a build or compile error in the log is not read for certain', async () => {
  const built = py(['FAILED tests/test_a.py::test_old - assert 1 == 2'], '1 failed, 2 passed', ["src/app.ts(3,1): error TS2304: Cannot find name 'x'."]);
  assert.equal(readFailures(built, { cwd: `${root}/r1`, top: `${root}/r1` }).certain, false);
  stays(await scenario({ head: built, base: built }), /OLD FAILURES NOT CHECKED/);
});

test('[F22] a pytest id cut at " - " is not read for certain', async () => {
  const cut = py(['FAILED tests/test_a.py::test_p[a - b] - assert 0'], '1 failed, 2 passed');
  assert.equal(readFailures(cut, { cwd: `${root}/r1`, top: `${root}/r1` }).certain, false);
  stays(await scenario({ head: cut, base: cut }), /OLD FAILURES NOT CHECKED/);
});

test('[F23] an ERROR on the head is not excused by a FAILED on the base', async () => {
  stays(await scenario({ head: py(['ERROR tests/test_a.py::test_old - fixture boom'], '2 passed, 1 error') }), /FROM THIS CHANGE/);
});

test('[F24] a Vitest failure of one project is not excused by the same test of another project', async () => {
  stays(await scenario({ spec: { executable: 'vitest', args: ['run'] }, head: vitest('api'), base: vitest('web') }), /FROM THIS CHANGE/);
});

test('[F25] a dotnet failure of one target is not excused by the same test of another target', async () => {
  stays(await scenario({ spec: { executable: 'dotnet', args: ['test'] }, head: (at) => dotnet(at, 'net8.0'), base: (at) => dotnet(at, 'net6.0') }), /FROM THIS CHANGE/);
});

test('[F28] an old failure passes only when both base logs are kept beside the receipt', async () => {
  // The kept log's name is taken by a folder: the copy fails.
  stays(await scenario({ before: ({ notes, id }) => fs.mkdirSync(`${notes}/evidence/check-1/base-base-run-${id}-1-stdout.log`, { recursive: true }) }), /NOT CHECKED ON THE BASE/);
  // A later run that reuses the kept base result brings those logs beside its own receipt; when they are gone it is not checked.
  const s = await scenario();
  assert.equal(s.r.receipt.status, 'passed', s.out);
  const second = await s.again(2);
  assert.equal(second.r.receipt.status, 'passed', second.out);
  assert.equal(s.runs(), 1, 'the kept base result is reused');
  assert.ok(second.r.receipt.oldFailures.baseRuns.every((b) => slash(path.dirname(b.stdout)) === second.runDir && fs.existsSync(b.stderr)), JSON.stringify(second.r.receipt.oldFailures.baseRuns));
  for (const b of s.r.receipt.oldFailures.baseRuns) { fs.rmSync(b.stdout); fs.rmSync(b.stderr); }
  for (const b of second.r.receipt.oldFailures.baseRuns) { fs.rmSync(b.stdout); fs.rmSync(b.stderr); }
  stays(await s.again(3), /NOT CHECKED ON THE BASE/);
});
