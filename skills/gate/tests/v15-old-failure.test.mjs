// 2026-12-15 (owner, 1.5.0 item 40): "An old failing test stops the work. Two old time-dependent tests failed in the full
// suite and Sanad spent minutes proving they were not ours. Rule: the baseline run at the start of the task is kept. A
// failure in a test the change does not touch is rerun once on the base commit by the tool, in the background: if it fails
// there too it goes to the end list as "old failure, not from this change" with one line, and never blocks. If it passes on
// the base, it is ours and blocks. No guessing from the test's name or text." Tests he asked for: "one walk per item that
// shows the rule in the printed steps; for 40 an old failure does not block and a new one does".
// The walk: the printed suite step says the rule; then the task's full suite (a node --test suite with an old date test that
// fails on the base commit too) runs through the real evidence helper, as the printed step says, on a throwaway repository:
//   - only the old failure fails: the tool runs it once on the base commit, the receipt counts as passed, the push guard's
//     own reading of the printed output sees no failure, the gate counts no failed test, and the end list names it;
//   - a second suite run reads the kept base results and runs nothing on the base again;
//   - a new failure (a test that passes on the base) blocks, beside the old one;
//   - a failing test whose test file this change changed blocks with no base run, whatever its name.
// Temp folders only: a home, a state folder, a lock folder and a git config of this test's own; nothing reaches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { due, render } from '../scripts/steps.mjs';
// Namespace import: on code without this file each test fails by its own assertion, never by a load error of the whole file.
const oldTool = await import('../scripts/old-failures.mjs').catch(() => ({}));

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const pages = path.join(here, '..', '..', 'sanad');
const { verifyFailed } = createRequire(import.meta.url)('../../../hooks/lib/transcript-scan.js');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-old-failure-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
for (const d of ['home', 'state', 'locks']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[sanad]\n\tcores = 1\n');
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^SANAD_|^NODE_TEST_CONTEXT$|^GIT_/i.test(k)) delete env[k];
Object.assign(env, { HOME: `${root}/home`, USERPROFILE: `${root}/home`, GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1',
  SANAD_STATE_DIR: `${root}/state`, SANAD_CHECK_LOCK_DIR: `${root}/locks` });
// 2026-12-16 (Codex review PR 113, family 13): the task pointer this process writes goes in the children's state folder.
process.env.SANAD_STATE_DIR = `${root}/state`;
const notesDir = await import('../scripts/notes-dir.mjs');

const git = (repo, ...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

// The base commit: a small library with its test, and an old date test that fails on the base already (time-dependent).
const LIB = 'export const add = (a, b) => a + b;\n';
const LIB_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './lib.mjs';\ntest('adds two numbers', () => { assert.equal(add(1, 2), 3); });\n";
const OLD_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('the promo ends this year', () => { assert.equal(new Date('2020-01-01').getUTCFullYear(), new Date().getUTCFullYear()); });\n";
function repoWith(name, change) {
  const repo = `${root}/${name}`;
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  write(`${repo}/lib.mjs`, LIB);
  write(`${repo}/lib.test.mjs`, LIB_TEST);
  write(`${repo}/old.test.mjs`, OLD_TEST);
  git(repo, 'add', 'lib.mjs', 'lib.test.mjs', 'old.test.mjs');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'branch', 'base');
  change(repo);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'the change');
  // The task's notes folder and its suite spec, as sanad.mjs writes it (<notes>/evidence/auto-suite.json), base included.
  const notes = `${root}/notes-${name}`;
  const spec = `${notes}/evidence/auto-suite.json`;
  write(spec, JSON.stringify({ executable: process.execPath, args: ['--test', 'lib.test.mjs', 'old.test.mjs'], cwd: repo, outputRoot: `${notes}/evidence`, timeoutMs: 120000, base: 'base' }, null, 1));
  // 2026-12-16 (Codex review PR 113, families 3 and 13): the base is read only from the task (task.json), and a run is the
  // task's full suite only when its command is the task's suite command; the task and its pointer go in this test's state.
  notesDir.writeTask(notes, { repo, base: 'base', sides: [], suite: 'node --test lib.test.mjs old.test.mjs' });
  notesDir.setTaskDir(repo, notes);
  return { repo, notes, spec };
}
// The printed evidence command, run as the step prints it.
function suite({ repo, spec }) {
  const r = spawnSync(process.execPath, [path.join(scripts, 'evidence.mjs'), '--spec', spec], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const line = out.split(/\r?\n/).find((l) => l.startsWith('CHECK_COMPLETED '));
  return { code: r.status, out, receipt: line ? JSON.parse(line.slice('CHECK_COMPLETED '.length)) : null };
}
const baseline = (notes) => JSON.parse(fs.readFileSync(`${notes}/baseline.json`, 'utf8'));
// 2026-12-16 (Codex review PR 113, family 3): the kept base results are keyed by the failure line, not the test's name; a
// test's one entry is found by its id.
const keptTest = (kept, id) => { const all = Object.values(kept.tests).filter((t) => t.id === id); assert.equal(all.length, 1, JSON.stringify(kept.tests)); return all[0]; };

function facts(over = {}) {
  const base = {
    lane: 'medium', size: 'medium', testsOnly: false, last: false, round: 0, stop: 3, base: 'origin/staging',
    switches: { stopRound: '', testsOnlyLane: false, designChoice: false, reviewEarly: false, remoteHost: '' },
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true },
    open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false,
    proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] },
    checks: { code: undefined, all: undefined, beforeProof: true },
    suite: { done: false, receipt: null, ci: '', mark: 'full' },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h2',
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? { ...base[k], ...v } : v;
  return base;
}

test('[item 40] the printed suite step says the rule: the tool runs an untouched failing test on the base; old does not block, ours does', () => {
  const pin = { round: 1, kind: 'recheck', commit: 'h2', ref: 'refs/sanad/review/t/1' };
  const f = facts({ pins: [pin], lastPin: pin, pinAtHead: true, reviewReported: true, proof: { done: true }, checks: { beforeProof: true, full: false } });
  const c = { repo: `${root}/shop`, notes: `${root}/notes`, base: 'origin/staging', engine: 'claude', size: 'medium', lane: 'medium', sides: [] };
  const printed = render(due(f), c, f).join('\n');
  assert.match(printed, /the full suite, once, through the evidence helper/);
  assert.match(printed, /if the suite fails: the tool itself runs each failing test whose test file this change does not touch once on the base commit, in the same background run, and keeps the base results in \S*baseline\.json for the task/);
  assert.match(printed, /OLD FAILURE: it fails there too — old failure, not from this change: it goes on the end list and does not block/);
  assert.match(printed, /FROM THIS CHANGE: its test file is changed, or it passes on the base — it is ours and blocks/);
});

test('[item 40] an old failure does not block: it fails on the base commit too, the receipt passes, the end list names it, and the kept base result is reused', () => {
  const task = repoWith('old-only', (repo) => write(`${repo}/lib.mjs`, `// sums\n${LIB}`));
  const first = suite(task);
  assert.equal(first.code, 0, first.out);
  assert.equal(first.receipt.status, 'passed', first.out);
  assert.equal(first.receipt.nativeExitCode, 0);
  const id = 'old.test.mjs > the promo ends this year';
  assert.deepEqual(first.receipt.oldFailures.tests, [id]);
  assert.equal(first.receipt.oldFailures.base, git(task.repo, 'rev-parse', 'base'));
  assert.notEqual(first.receipt.oldFailures.firstExitCode, 0);
  assert.match(first.out, /^BASE RUN: 1 failing test\(s\) in test files this change does not touch run once on the base commit [0-9a-f]{12}$/m);
  assert.match(first.out, new RegExp(`^OLD FAILURE: ${id} — old failure, not from this change: it fails on the base commit [0-9a-f]{12} too; it goes on the end list and does not block$`, 'm'));
  // The push guard reads the printed output of the run: nothing in it reads as a failure, so it sees an ordinary passing record.
  assert.equal(verifyFailed(first.out, false, true), false, first.out);
  // The receipt file the readers use says the same; the base run's logs are kept beside it.
  const meta = JSON.parse(fs.readFileSync(path.join(path.dirname(first.receipt.stdout), 'metadata.json'), 'utf8'));
  assert.equal(meta.status, 'passed');
  assert.deepEqual(meta.oldFailures.tests, [id]);
  assert.ok(meta.oldFailures.baseRuns.length === 1 && fs.existsSync(meta.oldFailures.baseRuns[0].stdout), 'the base run log is kept');
  // The gate counts it apart, never as a failed test.
  return import('../scripts/run-summary.mjs').then(async ({ testCount }) => {
    const count = testCount(first.receipt);
    assert.equal(count.failed, 0);
    assert.equal(count.old, 1);
    assert.equal(count.passed, 1);
    // The kept baseline: the base commit and the test's result there.
    const kept = baseline(task.notes);
    assert.equal(kept.base, first.receipt.oldFailures.base);
    assert.equal(keptTest(kept, id).onBase, 'failed');
    // The end list names it in one line, told and not asked.
    // A session log of its own, with no review note in it: only the old failure is on the list.
    write(`${task.notes}/session.jsonl`, '');
    const ask = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'ask', '--notes', task.notes, '--transcript', `${task.notes}/session.jsonl`], { cwd: task.repo, env, encoding: 'utf8', windowsHide: true });
    assert.match(`${ask.stdout}${ask.stderr}`, new RegExp(`^END LIST \\(told, not asked\\): old failure, not from this change: ${id}$`, 'm'), `${ask.stdout}${ask.stderr}`);
    // A second run on the same base reads the kept result: no base run again, and it still passes.
    const again = suite(task);
    assert.equal(again.code, 0, again.out);
    assert.equal(again.receipt.status, 'passed');
    assert.doesNotMatch(again.out, /^BASE RUN:/m);
    assert.match(again.out, /^OLD FAILURE: old\.test\.mjs > the promo ends this year — /m);
  });
});

test('[item 40] a new failure blocks: it passes on the base commit, so it is ours, while the old one beside it is named old', () => {
  const task = repoWith('new-failure', (repo) => write(`${repo}/lib.mjs`, 'export const add = (a, b) => a - b;\n'));
  const r = suite(task);
  assert.notEqual(r.code, 0, r.out);
  assert.equal(r.receipt.status, 'failed');
  assert.equal(r.receipt.oldFailures, undefined);
  assert.match(r.out, /^FROM THIS CHANGE: lib\.test\.mjs > adds two numbers — it passes on the base commit [0-9a-f]{12}, so it comes from this change$/m);
  assert.match(r.out, /^OLD FAILURE: old\.test\.mjs > the promo ends this year — /m);
  assert.match(r.out, /the suite stays failed/);
  // The push guard reads this run as failed: its receipt says failed, with the run's own exit code.
  assert.notEqual(r.receipt.nativeExitCode, 0);
  const meta = JSON.parse(fs.readFileSync(path.join(path.dirname(r.receipt.stdout), 'metadata.json'), 'utf8'));
  assert.equal(meta.status, 'failed');
  const kept = baseline(task.notes);
  assert.equal(keptTest(kept, 'lib.test.mjs > adds two numbers').onBase, 'not-failed');
  assert.equal(kept.last.passed, false);
});

test('[item 40] a failing test whose test file this change changed is ours and blocks, with no base run, whatever its name says', () => {
  const task = repoWith('touched', (repo) => write(`${repo}/old.test.mjs`, `// an old test\n${OLD_TEST}`));
  const r = suite(task);
  assert.notEqual(r.code, 0, r.out);
  assert.equal(r.receipt.status, 'failed');
  assert.match(r.out, /^FROM THIS CHANGE: old\.test\.mjs > the promo ends this year — its test file old\.test\.mjs is changed by this change$/m);
  assert.doesNotMatch(r.out, /^BASE RUN:/m);
});

test('[item 40] the failing tests are named only in the plain certain case, from the runner\'s own lines', () => {
  assert.equal(typeof oldTool.readFailures, 'function', 'old-failures.mjs names the failing tests (readFailures)');
  const { readFailures } = oldTool;
  const top = `${root}/names`;
  // The C# file has a folder of its own: on Windows and macOS "Tests" and "tests" are one folder, named as first made.
  for (const f of ['src/a.test.ts', 'tests/test_a.py', 'src/b.test.js', 'Shop.Tests/CalcTests.cs']) write(`${top}/${f}`, '');
  const at = { cwd: top, top };
  // Vitest: the Failed Tests section, and its totals.
  const vitest = readFailures([' FAIL  src/a.test.ts > math > adds', 'AssertionError: expected 1 to be 2', ' Test Files  1 failed (1)', '      Tests  1 failed | 3 passed (4)'].join('\n'), at);
  assert.equal(vitest.certain, true, vitest.why);
  assert.deepEqual(vitest.tests.map((t) => t.id), ['src/a.test.ts > math > adds']);
  // Jest: the FAIL head and each ● block, counted once (the summary repeats them).
  const jestOut = ['FAIL src/b.test.js (1.2 s)', '  ● grp › works', '', '    expect(received).toBe(expected)', 'Summary of all failing tests', 'FAIL src/b.test.js', '  ● grp › works', 'Test Suites: 1 failed, 1 passed, 2 total', 'Tests:       1 failed, 2 passed, 3 total'].join('\n');
  const jest = readFailures(jestOut, at);
  assert.equal(jest.certain, true, jest.why);
  assert.deepEqual(jest.tests.map((t) => t.id), ['src/b.test.js > grp › works']);
  // pytest: the short summary and the closing totals.
  const py = readFailures(['==== test session starts ====', '==== short test summary info ====', 'FAILED tests/test_a.py::TestA::test_x[1] - assert 1 == 2', '==== 1 failed, 4 passed in 0.12s ===='].join('\n'), at);
  assert.equal(py.certain, true, py.why);
  assert.deepEqual(py.tests.map((t) => t.id), ['tests/test_a.py::TestA::test_x[1]']);
  // dotnet: the test's own stack frame names its file; the totals line says one failed.
  const dn = readFailures(['  Failed Shop.Tests.CalcTests.Adds [12 ms]', '  Error Message:', '   Assert.Equal() Failure', '  Stack Trace:', `     at Shop.Tests.CalcTests.Adds() in ${top}/Shop.Tests/CalcTests.cs:line 12`, 'Failed!  - Failed:     1, Passed:     9, Skipped:     0, Total:    10, Duration: 1 s'].join('\n'), at);
  assert.equal(dn.certain, true, dn.why);
  assert.deepEqual(dn.tests.map((t) => [t.id, t.file]), [['Shop.Tests.CalcTests.Adds', 'Shop.Tests/CalcTests.cs']]);
  // Not certain: totals that do not add up (a failure the tool did not name), a machine failure, a file outside the repository.
  assert.equal(readFailures([' FAIL  src/a.test.ts > math > adds', '      Tests  2 failed | 3 passed (5)'].join('\n'), at).certain, false);
  assert.equal(readFailures([' FAIL  src/a.test.ts > math > adds', 'Error: connect ECONNREFUSED 127.0.0.1:5432', '      Tests  1 failed (1)'].join('\n'), at).certain, false);
  assert.equal(readFailures([' FAIL  ../elsewhere/a.test.ts > math > adds', '      Tests  1 failed (1)'].join('\n'), at).certain, false);
  // A dotnet test with no frame of its own names no file: not certain.
  assert.equal(readFailures(['  Failed Shop.Tests.CalcTests.Adds [12 ms]', 'Failed!  - Failed:     1, Passed:     9, Skipped:     0, Total:    10, Duration: 1 s'].join('\n'), at).certain, false);
});

test('[item 40] the pages say the rule', () => {
  // The loop page keeps a pointer; the detail is in its rare cases (the loop page stays under its size).
  assert.match(fs.readFileSync(path.join(pages, 'reference', 'loop.md'), 'utf8'), /runs once on the base commit: old failure → one end-list line; passing there → ours, blocks \(rare cases, Old failures\)\./);
  const loop = fs.readFileSync(path.join(pages, 'reference', 'loop-rare-cases.md'), 'utf8');
  const execution = fs.readFileSync(path.join(pages, 'reference', 'execution.md'), 'utf8');
  for (const page of [loop, execution]) {
    assert.match(page, /test file the change does not touch/);
    assert.match(page, /once on the base commit/);
    assert.match(page, /old failure, not from this change/);
  }
  assert.match(loop, /passes on the base, it is ours and blocks/);
  assert.match(execution, /baseline\.json/);
});
