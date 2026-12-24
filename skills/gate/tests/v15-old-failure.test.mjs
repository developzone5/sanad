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
// 2026-12-16 (Codex review PR 113, family 3, round 2; owner: "trust only a receipt that Sanad's own tool writes"): only the
// runner's printed lines name a failing test, so no failure is credited as old any more. The same walks now show that a
// failing suite stays failed in each case, with one OLD FAILURES NOT CHECKED line, nothing run on the base commit, no base
// result kept, and the push guard reading the run as failed.
// Round 3 (hand-over item 40, the feature back on receipts): the suite still stays failed in each case, and each untouched
// failing test file runs alone here and on the base commit: failed on both is an OLD FAILURE told on the end list, passed on
// the base is FROM THIS CHANGE, a changed test file is not checked.
// Temp folders only: a home, a state folder, a lock folder and a git config of this test's own; nothing reaches the network.
import './safe-env.mjs';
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
// A failed suite in every walk: the receipt and its file say failed, and no base result of an earlier rule is kept.
function staysFailed(task, r) {
  assert.notEqual(r.code, 0, r.out);
  assert.equal(r.receipt.status, 'failed', r.out);
  assert.notEqual(r.receipt.nativeExitCode, 0);
  assert.equal(r.receipt.oldFailures, undefined);
  assert.equal(verifyFailed(r.out, false, true), true, 'the push guard reads the run as failed');
  const meta = JSON.parse(fs.readFileSync(path.join(path.dirname(r.receipt.stdout), 'metadata.json'), 'utf8'));
  assert.equal(meta.status, 'failed');
  assert.equal(fs.existsSync(`${task.notes}/baseline.json`), false, 'no base result is kept');
}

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

test('[item 40 r2] the printed suite step says the rule: a failing suite stays failed and blocks', () => {
  const pin = { round: 1, kind: 'recheck', commit: 'h2', ref: 'refs/sanad/review/t/1' };
  // 2026-12-23 (1.6.5): the rounds before this re-check are in, as sanad.mjs reads it (roundsIn).
  const f = facts({ pins: [pin], lastPin: pin, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: true }, checks: { beforeProof: true, full: false } });
  const c = { repo: `${root}/shop`, notes: `${root}/notes`, base: 'origin/staging', engine: 'claude', size: 'medium', lane: 'medium', sides: [] };
  const printed = render(due(f), c, f).join('\n');
  assert.match(printed, /the full suite, once, through the evidence helper/);
  // 2026-12-16 (round 2): no old failure is credited; the step says a failing suite stays failed.
  assert.match(printed, /if the suite fails: it stays failed and blocks/);
  assert.doesNotMatch(printed, /once on the base commit|OLD FAILURE:|baseline\.json/);
});

// Round 3 (hand-over item 40, the feature back on receipts): the end list as notes.mjs ask prints it.
function endList(task) {
  write(`${task.notes}/session.jsonl`, '');
  const ask = spawnSync(process.execPath, [path.join(scripts, 'notes.mjs'), 'ask', '--notes', task.notes, '--transcript', `${task.notes}/session.jsonl`], { cwd: task.repo, env, encoding: 'utf8', windowsHide: true });
  return `${ask.stdout}${ask.stderr}`;
}

test('[item 40 r3] an old failure (it fails alone on the base commit too) is told on the end list; the suite stays failed, run after run', () => {
  const task = repoWith('old-only', (repo) => write(`${repo}/lib.mjs`, `// sums\n${LIB}`));
  const first = suite(task);
  staysFailed(task, first);
  assert.match(first.out, /^OLD FAILURE: old\.test\.mjs — fails alone here \(receipt [\w-]+\) and alone on the base commit [0-9a-f]{7} \(receipt [\w-]+\): old failure, not from this change; the suite stays failed$/m, first.out);
  assert.match(endList(task), /END LIST \(told, not asked\): old failure, not from this change: old\.test\.mjs/);
  return import('../scripts/run-summary.mjs').then(({ testCount }) => {
    const r = suite(task);
    staysFailed(task, r);
    // The gate counts it as a failed test.
    const count = testCount(r.receipt);
    assert.equal(count.failed, 1);
    assert.equal(count.old, undefined);
    // A new commit: the end list no longer names what the run on the older commit found.
    git(task.repo, 'commit', '-q', '--allow-empty', '-m', 'later');
    assert.doesNotMatch(endList(task), /old failure, not from this change/);
  });
});

test('[item 40 r3] a new failure beside an old one: it passes alone on the base commit, so it is from this change; the suite stays failed', () => {
  const task = repoWith('new-failure', (repo) => write(`${repo}/lib.mjs`, 'export const add = (a, b) => a - b;\n'));
  const r = suite(task);
  staysFailed(task, r);
  assert.match(r.out, /^FROM THIS CHANGE: lib\.test\.mjs — fails alone here \(receipt [\w-]+\) and passes alone on the base commit [0-9a-f]{7} \(receipt [\w-]+\)$/m, r.out);
  assert.match(r.out, /^OLD FAILURE: old\.test\.mjs /m);
  const list = endList(task);
  assert.match(list, /old failure, not from this change: old\.test\.mjs/);
  assert.doesNotMatch(list, /old failure, not from this change: lib\.test\.mjs/);
});

test('[item 40 r3] a failing test whose test file this change changed: nothing runs on the base; the suite stays failed', () => {
  const task = repoWith('touched', (repo) => write(`${repo}/old.test.mjs`, `// an old test\n${OLD_TEST}`));
  const r = suite(task);
  staysFailed(task, r);
  assert.match(r.out, /^OLD FAILURES NOT CHECKED: the runner names no failing test file of this repository that this change leaves as it was; the suite stays failed$/m, r.out);
  assert.doesNotMatch(r.out, /^(?:OLD FAILURE|FROM THIS CHANGE):/m);
  assert.doesNotMatch(endList(task), /old failure, not from this change/);
});

test('[item 40 r3] a failed receipt that names no repository: nothing runs, and the receipt comes back as it was', async () => {
  assert.equal(oldTool.readFailures, undefined, 'no reader of printed failure lines is exported');
  const receipt = { status: 'failed', nativeExitCode: 1, runId: 'r', stdout: `${root}/none.log`, stderr: `${root}/none.log` };
  let ran = 0;
  const r = await oldTool.checkOldFailures({ receipt, spec: { executable: 'pytest', args: [] }, notesDir: `${root}/no-notes`, tools: { runCommand: () => { ran++; } }, run: () => { ran++; } });
  assert.equal(r.receipt, receipt);
  assert.equal(ran, 0);
  assert.equal(await oldTool.checkOldFailures({ receipt: { ...receipt, status: 'passed', nativeExitCode: 0 }, spec: { executable: 'pytest' }, notesDir: root }), null);
});

test('[item 40 r3] the pages say a failing suite stays failed, and the old-failure lines come from runs alone here and on the base', () => {
  // The loop page keeps a pointer; the detail is in its rare cases (the loop page stays under its size).
  assert.match(fs.readFileSync(path.join(pages, 'reference', 'loop.md'), 'utf8'), /A failing suite stays failed, also for a test that already failed on the base: no old failure is credited \(rare cases, Old failures\)\./);
  const loop = fs.readFileSync(path.join(pages, 'reference', 'loop-rare-cases.md'), 'utf8');
  const execution = fs.readFileSync(path.join(pages, 'reference', 'execution.md'), 'utf8');
  for (const page of [loop, execution]) {
    assert.match(page, /stays failed/);
    for (const mark of ['OLD FAILURE:', 'FROM THIS CHANGE:', 'OLD FAILURES NOT CHECKED:']) assert.ok(page.includes(mark), mark);
    assert.match(page, /alone,? here and on (?:a copy of )?the base/);
    assert.doesNotMatch(page, /baseline\.json/);
  }
});
