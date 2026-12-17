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
// 2026-12-16 (round 2, owner: "simpler means stop understanding free text"): a failing test is named only by the runner's
// printed text, which is no receipt Sanad's own tool writes. So no failure is ever counted as old: every case below, the
// plain one included, keeps the suite failed with one OLD FAILURES NOT CHECKED line, and nothing runs on the base.
import { checkOldFailures } from '../scripts/old-failures.mjs';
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
// Round 3 (hand-over item 40): the fake run is also each test file's run alone; one in the repository exits `alone`, one in
// the base copy exits `baseExit`, and each gives a receipt's status as evidence.mjs runCommand does.
async function scenario({ change = { 'lib.py': 'x = 2\n' }, taskBase = 'base', spec = {}, exit = 1, head = OLD, base = OLD, baseExit = 1, alone = 1, before } = {}) {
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
    const code = slash(o.cwd).startsWith(repo) ? alone : baseExit;
    // Round 4 (old-failures:128): the run alone here sees the tree the suite ended on.
    const at = slash(o.cwd).startsWith(repo) ? tree : baseTree;
    return { runId: `base-run-${id}-${runs}`, status: code === 0 ? 'passed' : 'failed', stdout, stderr, nativeExitCode: code, source: { treeBefore: at, treeAfter: at } };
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
// Round 3 (hand-over item 40): the suite's receipt is never changed, whatever the runs alone find; `word`, when given, is a
// line the answer holds.
const stays = (s, word = null) => {
  assert.ok(s.r, 'a failed suite gets an answer');
  assert.equal(s.r.receipt.status, 'failed', s.out);
  assert.equal(s.r.receipt.oldFailures, undefined, s.out);
  if (word) assert.match(s.out, word);
  assert.equal(fs.existsSync(`${s.notes}/baseline.json`), false, 'no base result of an earlier rule is kept');
};

test('[item 40 r3] the plain case: the file fails alone here and on the base, by their receipts; it is told as old and the suite stays failed', async () => {
  const s = await scenario();
  stays(s, /^OLD FAILURE: tests\/test_a\.py — fails alone here \(receipt base-run-\d+-1\) and alone on the base commit [0-9a-f]{7} \(receipt base-run-\d+-2\): old failure, not from this change; the suite stays failed$/m);
  assert.equal(s.runs(), 2, 'one run alone here, one on the base');
  const { oldFailuresOf } = await import('../scripts/old-failures.mjs');
  assert.deepEqual(oldFailuresOf(s.notes), ['tests/test_a.py']);
  // It passes alone on the base: from this change, and the end list names nothing.
  const ours = await scenario({ baseExit: 0 });
  stays(ours, /^FROM THIS CHANGE: tests\/test_a\.py — fails alone here \(receipt [\w-]+\) and passes alone on the base commit [0-9a-f]{7} \(receipt [\w-]+\)$/m);
  assert.deepEqual(oldFailuresOf(ours.notes), []);
  // It passes alone here: it fails only beside other tests, and nothing runs on the base.
  const beside = await scenario({ alone: 0 });
  stays(beside, /^OLD FAILURES NOT CHECKED: tests\/test_a\.py — it passes alone here/m);
  assert.equal(beside.runs(), 1);
  // A failure in a receipt is all that counts: a run alone that exits 2 (stopped) is no plain fail.
  stays(await scenario({ baseExit: 2 }), /^OLD FAILURES NOT CHECKED: tests\/test_a\.py — its runs alone gave no plain pass or fail/m);
});

// Each round-2 finding of family 3 (D-finalrun, old-failures.mjs): a case the round-1 code still credited, or could.
const node = (title, ms) => [`✖ ${title} (${ms}ms)`, 'ℹ tests 2', 'ℹ suites 0', 'ℹ pass 1', 'ℹ fail 1', 'ℹ cancelled 0', 'ℹ skipped 0', 'ℹ todo 0', '',
  '✖ failing tests:', '', 'test at src/a.test.ts:1:1', `✖ ${title} (${ms}ms)`, '  AssertionError [ERR_ASSERTION]: boom'].join('\n') + '\n';
for (const [name, over] of [
  ['old-failures:69 a requirements/dev.txt change', { change: { 'requirements/dev.txt': 'pkg==2\n' } }],
  ['old-failures:82 a NETSDK build error with no Build FAILED line', { spec: { executable: 'dotnet', args: ['test'] }, head: (at) => `error NETSDK1004: Assets file not found\n${dotnet(at, 'net8.0')}`, base: (at) => dotnet(at, 'net8.0') }],
  ['old-failures:86 node --test --test-only', { spec: { executable: 'node', args: ['--test', '--test-only'] }, head: node('works', 1), base: node('works', 1) }],
  ['old-failures:112 delay (20ms) on the base, delay (50ms) now', { spec: { executable: 'node', args: ['--test'] }, head: node('delay (50ms)', 2), base: node('delay (20ms)', 3) }],
  ['old-failures:180 test_x[case] - [1] on the base, - [2] now', { head: py(['FAILED tests/test_a.py::test_old[case] - [2]'], '1 failed, 2 passed'), base: py(['FAILED tests/test_a.py::test_old[case] - [1]'], '1 failed, 2 passed') }],
  ['old-failures:186 assert 1 == 2 on the base, assert 0 == 12 now', { head: py(['FAILED tests/test_a.py::test_old - assert 0 == 12'], '1 failed, 2 passed') }],
  ['old-failures:208/268 dotnet targets', { spec: { executable: 'dotnet', args: ['test'] }, head: (at) => dotnet(at, 'net8.0'), base: (at) => dotnet(at, 'net8.0') }],
  ['old-failures:299 a masked parameter', { head: py(['FAILED tests/test_a.py::test_old[[REDACTED]] - assert 1 == 2'], '1 failed, 2 passed'), base: py(['FAILED tests/test_a.py::test_old[[REDACTED]] - assert 1 == 2'], '1 failed, 2 passed') }],
  ['old-failures:432 apps/web/node_modules', { before: ({ repo }) => write(`${repo}/apps/web/node_modules/dep/index.js`, '') }],
  ['old-failures:447 a Jest run', { spec: { executable: 'jest', args: [] }, head: ['FAIL src/a.test.ts', '  ● works', 'Tests:       1 failed, 1 passed, 2 total', 'Test Suites: 1 failed, 1 total'].join('\n') }],
]) {
  test(`[family 3 r2] ${name}: not credited, the suite stays failed`, async () => stays(await scenario(over)));
}

// Round 3 (hand-over item 40): what the printed lines say only points at a file; the runs alone decide, and the suite stays
// failed either way.
test('[D1] a run that stops at the first failure (-x, "stopping after") credits nothing: the suite stays failed', async () => {
  const stopped = py(['FAILED tests/test_a.py::test_old - assert 1 == 2'], '1 failed, 2 passed', ['!!!!!!!!!!!!!!!!!!!! stopping after 1 failures !!!!!!!!!!!!!!!!!!!!']);
  stays(await scenario({ spec: { args: ['-x'] }, head: stopped, base: stopped }));
  stays(await scenario({ spec: { args: ['-x'] } }));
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

test('[D4][F20] a log with the marks of two runners is not credited', async () => {
  const jestAndNode = ['FAIL src/a.test.ts', '  ● grp › works', 'Test Suites: 1 failed, 1 total', 'Tests:       1 failed, 1 total', 'TAP version 13', '# tests 5', '# fail 3'].join('\n');
  stays(await scenario({ spec: { executable: 'jest', args: [] }, head: jestAndNode, base: jestAndNode }));
});

test('[D4 r2] the gate never zeroes a failed count, whatever a receipt says about old failures (main\'s count)', () => {
  const log = `${root}/count.log`;
  write(log, 'Test Suites: 1 failed, 1 total\nTests:       1 failed, 1 passed, 2 total\n');
  const receipt = { status: 'passed', stdout: log, stderr: '', oldFailures: { tests: ['x'], counted: 1, certain: true, parents: 0 } };
  const count = testCount(receipt);
  assert.equal(count.failed, 1);
  assert.equal(count.old, undefined);
});

// 2026-12-16 (Codex review PR 113, family 3, round 3): nothing left from the credit can turn a failure into a pass.
test('[family 3 r3, run-summary:182] a saved receipt that says passed with old failures attached counts as failed, logs or not', () => {
  const gone = { status: 'passed', nativeExitCode: 0, stdout: `${root}/gone.log`, stderr: `${root}/gone.log`, oldFailures: { tests: ['x'], firstExitCode: 1 } };
  const count = testCount(gone);
  assert.ok(count && count.failed >= 1, JSON.stringify(count));
  const log = `${root}/count-r3.log`;
  write(log, 'Tests:       1 failed, 1 passed, 2 total\n');
  assert.equal(testCount({ ...gone, stdout: log, stderr: '' }).failed, 1);
});

test('[family 3 r3, old-failures:54] a kept record of an earlier passed run names no old failure on the end list', async () => {
  const { oldFailuresOf } = await import('../scripts/old-failures.mjs');
  const notes = `${root}/r3-notes`;
  write(`${notes}/baseline.json`, JSON.stringify({ kind: 'sanad-baseline', base: 'b', tests: {}, last: { passed: true, old: ['tests/test_a.py::test_old'] } }));
  assert.deepEqual(oldFailuresOf(notes), []);
});

// Round 4 (old-failures:108): the feature is back for installed packages; the base copy links them.
test('[F16 r4] a repository with installed packages is checked: the base copy links them, and they are left as they were', async () => {
  const s = await scenario({ before: ({ repo }) => write(`${repo}/node_modules/dep/index.js`, 'kept\n') });
  stays(s, /^OLD FAILURE: tests\/test_a\.py /m);
  assert.equal(s.runs(), 2, 'one run alone here, one on the base');
  assert.equal(fs.readFileSync(`${s.repo}/node_modules/dep/index.js`, 'utf8'), 'kept\n');
});

test('[F17] a change to a dependency file is not checked on the base', async () => {
  for (const change of [{ 'requirements.txt': 'pkg==2\n' }, { 'package.json': '{}\n' }, { 'Shop.Tests/Shop.Tests.csproj': '<Project/>\n' }]) {
    const s = await scenario({ change });
    stays(s, /OLD FAILURES NOT CHECKED/);
    assert.equal(s.runs(), 0, 'no base run');
  }
});

test('[F18] a base run whose reading is not certain excuses nothing', async () => {
  stays(await scenario({ base: py(['FAILED tests/test_a.py::test_old - assert 1 == 2'], '2 failed, 1 passed') }));
});

test('[F19] a base run that exited 0 excuses nothing, whatever its lines say', async () => {
  stays(await scenario({ spec: { executable: 'dotnet', args: ['test'] }, head: (at) => dotnet(at, 'net8.0'), base: (at) => dotnet(at, 'net8.0'), baseExit: 0 }));
});

test('[F21] a build or compile error in the log credits nothing', async () => {
  const built = py(['FAILED tests/test_a.py::test_old - assert 1 == 2'], '1 failed, 2 passed', ["src/app.ts(3,1): error TS2304: Cannot find name 'x'."]);
  stays(await scenario({ head: built, base: built }));
});

test('[F22] a pytest id cut at " - " credits nothing', async () => {
  const cut = py(['FAILED tests/test_a.py::test_p[a - b] - assert 0'], '1 failed, 2 passed');
  stays(await scenario({ head: cut, base: cut }));
});

test('[F23] an ERROR on the head is not excused by a FAILED on the base', async () => {
  stays(await scenario({ head: py(['ERROR tests/test_a.py::test_old - fixture boom'], '2 passed, 1 error') }));
});

test('[F24] a Vitest failure of one project is not excused by the same test of another project', async () => {
  stays(await scenario({ spec: { executable: 'vitest', args: ['run'] }, head: vitest('api'), base: vitest('web') }));
});

test('[F25] a dotnet failure of one target is not excused by the same test of another target', async () => {
  stays(await scenario({ spec: { executable: 'dotnet', args: ['test'] }, head: (at) => dotnet(at, 'net8.0'), base: (at) => dotnet(at, 'net6.0') }));
});

test('[F28] no base log is copied or reused: a kept result of an earlier rule credits nothing', async () => {
  const kept = { kind: 'sanad-baseline', base: 'x', match: 'line', tests: { k: { id: 'tests/test_a.py::test_old', onBase: 'failed' } } };
  const s = await scenario({ before: ({ notes }) => write(`${notes}/baseline.json`, JSON.stringify(kept)) });
  assert.equal(s.r.receipt.status, 'failed', s.out);
  // Round 3 (item 40): the file is run alone again here and on the base; nothing is taken from the kept record.
  assert.equal(s.runs(), 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(`${s.notes}/baseline.json`, 'utf8')), kept, 'the old record is left as it was');
});
