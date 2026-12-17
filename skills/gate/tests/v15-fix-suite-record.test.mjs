import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 2026-12-16 (Codex review PR 113, family 13: suite record, items C15, C16, D5, D8, D9; C17-C19 closed by the same rule).
// The rule: the suite is found from the task, not from file names or printed text: a run is the task's full suite when its
// command and folder are the task's suite command (sanad.mjs ranSuite), whatever its spec file is called. The waiter
// reads the task's own record through the task, never from a `SUITE WAIT:` line any job printed. Only the evidence run
// that holds this PC writes the record, after it holds, each write checked against its own run id; the record is written
// only after the run was accepted. Round 3 (owner): the record is in Sanad's state folder (wait-job.mjs waitFileOf),
// never in a notes folder; it holds figures only (nothing passes, fails or restarts by it); any doubt makes its figure
// "not known". Every file is in this test's own temp folder; the state folder (task pointers, locks, records) is
// safe-env.mjs's.
delete process.env.SANAD_MACHINE_HELD;
const here = path.dirname(fileURLToPath(import.meta.url));
const EVIDENCE = path.resolve(here, '..', 'scripts', 'evidence.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-suite-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const gitConfig = path.join(root, 'gitconfig');
fs.writeFileSync(gitConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const notesDir = await import('../scripts/notes-dir.mjs');
const waits = await import('../scripts/wait-job.mjs');

// A repository with a passing node:test file, and a task whose suite is `node --test ok.test.cjs`; notes outside it.
function task(name, { notesInside = false, suite = 'node --test ok.test.cjs' } = {}) {
  const base = path.join(root, name), repo = path.join(base, 'repo');
  const notes = notesInside ? path.join(repo, 'tasknotes') : path.join(base, 'notes');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(notes, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'ok.test.cjs'), "require('node:test')('ok', () => {});\n");
  fs.writeFileSync(path.join(repo, 'other.test.cjs'), "require('node:test')('other', () => {});\n");
  git('add', '.'); git('commit', '-qm', 'one');
  notesDir.writeTask(notes, { repo, sides: [], suite });
  notesDir.setTaskDir(repo, notes);
  return { base, repo, notes };
}
function spec(file, args, cwd, outputRoot) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ executable: process.execPath, args, cwd, outputRoot }, null, 1) + '\n');
  return file;
}
// 2026-12-16 (round 2, H-tests): without NODE_TEST_CONTEXT, so the suite's own `node --test` really runs its tests.
const childEnv = () => { const e = { ...process.env }; delete e.NODE_TEST_CONTEXT; return e; };
const run = (file, cwd) => spawnSync(process.execPath, [EVIDENCE, '--spec', file], { cwd, encoding: 'utf8', windowsHide: true, env: childEnv(), timeout: 120000 });
const receipt = (out) => { const l = out.split(/\r?\n/).find((x) => x.startsWith('CHECK_COMPLETED ')); return l ? JSON.parse(l.slice('CHECK_COMPLETED '.length)) : null; };

const stateDir = () => fs.realpathSync.native(process.env.SANAD_STATE_DIR);
const recordOf = (t) => waits.waitFileOf(t.notes);

test('C15, D8: the task\'s suite keeps its record in Sanad\'s state folder whatever its spec file is called', () => {
  const t = task('named');
  const evidence = path.join(t.notes, 'evidence');
  const r = run(spec(path.join(evidence, 'auto-tests-server.json'), ['--test', 'ok.test.cjs'], t.repo, evidence), t.repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.realpathSync.native(path.dirname(path.dirname(recordOf(t)))), stateDir(), recordOf(t));
  assert.equal(fs.existsSync(path.join(t.notes, 'suite-wait.json')), false, 'nothing in the notes folder');
  const rec = waits.readWaitRecord(recordOf(t));
  assert.ok(rec, 'the record of the task\'s suite is in the state folder: ' + r.stdout);
  assert.equal(rec.unknown, false);
  assert.equal(rec.ok, true);
  assert.equal(rec.runId, receipt(r.stdout).runId, 'the record names the run that wrote it');
  assert.ok(rec.heldAt && rec.doneAt);
  // Node 22 prints TAP when its output is not a terminal, the spec reporter otherwise.
  assert.match(fs.readFileSync(receipt(r.stdout).stdout, 'utf8'), /^(?:ℹ|#) pass 1\s*$/m, 'the suite really ran its test');
});

test('C15: a spec called auto-suite.json whose command is not the task\'s suite keeps no record', () => {
  const t = task('notsuite');
  const evidence = path.join(t.notes, 'evidence');
  const r = run(spec(path.join(evidence, 'auto-suite.json'), ['--test', 'other.test.cjs'], t.repo, evidence), t.repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(recordOf(t)), false, 'another command is not the suite');
});

test('D5: a spec the check refuses writes no record, and none is ever written inside a work tree', () => {
  const t = task('inside', { notesInside: true });
  const evidence = path.join(t.repo, 'notes', 'evidence');
  const r = run(spec(path.join(evidence, 'auto-suite.json'), ['--test', 'ok.test.cjs'], t.repo, evidence), t.repo);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /CHECK_FAILED Evidence output must be outside the source repository/);
  assert.equal(fs.existsSync(recordOf(t)), false, 'nothing written for a refused spec');
  // The task's own notes folder inside the work tree: the run is accepted, its record is in the state folder only.
  const outside = path.join(t.base, 'evidence');
  const ok = run(spec(path.join(t.base, 'specs', 'suite.json'), ['--test', 'ok.test.cjs'], t.repo, outside), t.repo);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.ok(waits.readWaitRecord(recordOf(t)), 'the record, in the state folder');
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: t.repo, encoding: 'utf8', windowsHide: true });
  assert.doesNotMatch(status, /suite-wait/);
});

test('D9, C16, C19: the waiter reads the task\'s own record, never one a job\'s output names', async () => {
  const t = task('waiter');
  const record = recordOf(t);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  const t0 = Date.parse('2026-12-16T10:00:00.000Z');
  const iso = (ms) => new Date(t0 + ms).toISOString();
  const job = path.join(root, 'bsuite.output');
  fs.writeFileSync(job, 'started\n');
  // Round 4: the record names the job that wrote it by its output file (out).
  fs.writeFileSync(record, JSON.stringify({ kind: 'sanad-suite-wait', runId: 'r1', out: idOf(job), spec: 'x', startedAt: iso(0), heldAt: iso(0), doneAt: null, ok: null, exit: null, waitedFrom: null, waits: [] }));
  // A record somewhere else that a job's output names (a round's buffered chain prints no line at all mid-run).
  const planted = path.join(root, 'planted', 'suite-wait.json');
  fs.mkdirSync(path.dirname(planted), { recursive: true });
  const plantedText = JSON.stringify({ kind: 'sanad-suite-wait', runId: 'x', spec: 'x', startedAt: iso(0), heldAt: iso(0), doneAt: null, ok: null, exit: null, waitedFrom: null, waits: [] });
  fs.writeFileSync(planted, plantedText);
  fs.writeFileSync(job, `SUITE WAIT: ${planted.replace(/\\/g, '/')}\nRUN STEP 3 (suite): $ node evidence.mjs --spec x\n`);
  const clock = [20000, 20000, 50000];
  const r = await waits.waitJob(job, 0, { job: 'suite', repo: t.repo, now: () => t0 + (clock.length > 1 ? clock.shift() : clock[0]) });
  assert.equal(r.code, 3);
  assert.equal(fs.readFileSync(planted, 'utf8'), plantedText, 'a record a job\'s output names is never written');
  const rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.deepEqual(rec.waits, [{ from: iso(20000), to: iso(50000) }], 'the wait on the suite goes into the task\'s own record');
});

test('the record is written only by a run that holds this PC, and each later write only for its own run id', () => {
  assert.equal(typeof waits.suiteRecorder, 'function');
  const file = path.join(root, 'rec', 'suite-wait.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const a = waits.suiteRecorder({ spec: 'a.json' });
  a.use(file);
  assert.equal(a.onAccepted({ runId: 'r-a', held: false }), false, 'not holding this PC: nothing written');
  assert.equal(fs.existsSync(file), false);
  a.onHeld();
  assert.equal(a.onAccepted({ runId: 'r-a', held: true }), true);
  assert.equal(waits.readWaitRecord(file).runId, 'r-a');
  const b = waits.suiteRecorder({ spec: 'b.json' });
  b.use(file);
  b.onHeld();
  assert.equal(b.onAccepted({ runId: 'r-b', held: true }), true, 'a later run that holds this PC starts a new record');
  assert.equal(a.done({ ok: true, exit: 0 }), false, 'the first run\'s end does not write over the record of another run');
  const now = waits.readWaitRecord(file);
  assert.deepEqual([now.runId, now.doneAt], ['r-b', null]);
  assert.equal(b.done({ ok: false, exit: 1 }), true);
  assert.deepEqual([waits.readWaitRecord(file).ok, waits.readWaitRecord(file).exit], [false, 1]);
});

// 2026-12-16 (Codex review PR 113, family 13, round 2). The narrower rule: every git read for the record runs with GIT_*
// removed, and the task found must be this work tree's own; a git failure or a `.git` above the notes folder means no
// record; a suite saved as words matches word for word; the record is found after this PC is held; a lock folder the
// writer did not make is never removed; a waiter writes only into the record of the run it waited on; a run whose record
// could not be written is a plain run (not watched for changed code).
const runOf = (repo, file = 'ok.test.cjs') => ({ executable: process.execPath, args: ['--test', file], cwd: repo });

test('round 2: inherited GIT_DIR and GIT_WORK_TREE of another task never name the record', async () => {
  const a = task('gitdir-a', { suite: 'node --test other.test.cjs' });
  const b = task('gitdir-b');
  execFileSync('git', ['config', 'sanad.suite', 'node --test ok.test.cjs'], { cwd: b.repo, windowsHide: true });
  process.env.GIT_DIR = path.join(b.repo, '.git'); process.env.GIT_WORK_TREE = b.repo;
  try {
    assert.equal(await waits.suiteRecordFile(runOf(a.repo)), '', 'A runs ok.test.cjs, which is B\'s suite, not A\'s');
    assert.equal(await waits.taskRecordFile(a.repo), recordOf(a), 'the waiter finds A\'s own record, never B\'s');
  } finally { delete process.env.GIT_DIR; delete process.env.GIT_WORK_TREE; }
  assert.equal(await waits.suiteRecordFile(runOf(b.repo)), recordOf(b), 'B\'s own run is B\'s suite');
});

test('round 3: a task whose saved repository is another folder names no record (real paths, never a lowercased compare)', async () => {
  const t = task('other-repo');
  const twin = path.join(t.base, 'Repo-Twin');
  fs.mkdirSync(twin);
  // The saved task keeps the same lowercased identity (`top`, as /work/App and /work/app share it on Linux) but names
  // another real folder; notes-dir.mjs writeTask refuses such a rewrite, so the file is laid down as such a task holds it.
  const file = path.join(t.notes, 'task.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), repo: twin }, null, 2) + '\n');
  assert.equal(await waits.taskRecordFile(t.repo), '');
  assert.equal(await waits.suiteRecordFile(runOf(t.repo)), '');
});

test('round 2: a suite saved as words is the run\'s command word for word', async () => {
  const t = task('words', { suite: [process.execPath, '--test', 'ok.test.cjs'] });
  assert.equal(await waits.suiteRecordFile(runOf(t.repo)), recordOf(t));
  assert.equal(await waits.suiteRecordFile(runOf(t.repo, 'other.test.cjs')), '');
});

// 2026-12-16 (Codex review PR 113, family 13, wait-job.mjs:121): a suite saved as words is read as the gate reads it
// (sanad.mjs ranSuite): `node` is the node that runs it, and Windows runs `npm test` as node …/npm/bin/npm-cli.js test.
test('round 4: a suite saved as words counts its program by name, and npm as Windows runs it', async () => {
  const t = task('words-name', { suite: ['node', '--test', 'ok.test.cjs'] });
  assert.equal(await waits.suiteRecordFile(runOf(t.repo)), recordOf(t), 'node by its name is the node that ran it');
  assert.equal(await waits.suiteRecordFile(runOf(t.repo, 'other.test.cjs')), '');
  const n = task('words-npm', { suite: ['npm', 'test'] });
  const cli = path.join(n.base, 'node', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  assert.equal(await waits.suiteRecordFile({ executable: process.execPath, args: [cli, 'test'], cwd: n.repo }), recordOf(n), 'npm test as Windows runs it');
  assert.equal(await waits.suiteRecordFile({ executable: process.execPath, args: [cli, 'run', 'lint'], cwd: n.repo }), '');
});

test('round 2: a lock folder the writer did not make is never removed, however old; the write fails', () => {
  const file = path.join(root, 'old-lock', 'suite-wait.json');
  fs.mkdirSync(file + '.lock', { recursive: true });
  fs.writeFileSync(path.join(file + '.lock', 'keep.txt'), 'not ours');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(file + '.lock', old, old);
  assert.equal(waits.writeWaitRecord(file, { kind: 'sanad-suite-wait', runId: 'r1' }), false);
  assert.equal(fs.readFileSync(path.join(file + '.lock', 'keep.txt'), 'utf8'), 'not ours');
  assert.equal(fs.existsSync(file), false);
});

test('round 2: a waiter writes its wait only into the record of the run it waited on; round 3: the figure is then not known', async () => {
  const t = task('waiter-run');
  const record = recordOf(t);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  const rec = (runId) => ({ kind: 'sanad-suite-wait', runId, spec: 'x', startedAt: new Date(0).toISOString(), heldAt: null, doneAt: null, ok: null, exit: null, waitedFrom: null, waits: [] });
  fs.writeFileSync(record, JSON.stringify(rec('r1')));
  const job = path.join(root, 'waiter-run.output');
  fs.writeFileSync(job, 'running\n');
  let t0 = Date.now();
  // While this call waits, another suite run replaces the record.
  const r = await waits.waitJob(job, 2, { job: 'suite', repo: t.repo, now: () => t0, sleep: async () => { fs.writeFileSync(record, JSON.stringify(rec('r2'))); t0 += 5000; } });
  assert.equal(r.code, 3);
  const now = waits.readWaitRecord(record);
  assert.deepEqual(now.waits, [], 'no wait written into the other run\'s record');
  assert.equal(now.unknown, true);
  assert.equal(waits.suiteWaitedMs(now), null, 'not known, never 0');
});

test('round 3: a record whose write fails, or whose end names another run, reads "not known"', () => {
  const file = path.join(root, 'doubt', 'suite-wait.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const a = waits.suiteRecorder({ spec: 'a.json' });
  a.use(file); a.onHeld();
  fs.mkdirSync(file + '.lock');   // another writer holds the record
  try { assert.equal(a.onAccepted({ runId: 'r-a', held: true }), false); } finally { fs.rmdirSync(file + '.lock'); }
  assert.equal(waits.readWaitRecord(file), null);
  assert.ok(fs.existsSync(file + '.unknown'), 'the failed write left the doubt mark');
  // The next run's own record clears the mark; its end is written for its own run only.
  const b = waits.suiteRecorder({ spec: 'b.json' });
  b.use(file); b.onHeld();
  assert.equal(b.onAccepted({ runId: 'r-b', held: true }), true);
  assert.equal(waits.readWaitRecord(file).unknown, false);
  assert.equal(waits.suiteWaitedMs(waits.readWaitRecord(file)), 0);
  const c = waits.suiteRecorder({ spec: 'c.json' });
  c.use(file); c.onHeld();
  assert.equal(c.onAccepted({ runId: 'r-c', held: true }), true);
  assert.equal(waits.readWaitRecord(file).unknown, true, 'a run that starts while the last one had not ended: not known');
  assert.equal(b.done({ ok: true, exit: 0 }), false);
  assert.equal(waits.suiteWaitedMs(waits.readWaitRecord(file)), null);
});

// 2026-12-16 (Codex review PR 113, family 13, evidence.mjs:1078, wait-job.mjs:301 and :232). One evidence job may run
// more than once (a run on changed code starts again in the same job), and the record says which job wrote it: `out`, the
// identity of the job's output file (wait-job.mjs jobOut). A run whose own record could not be written never writes its
// end into the run before it; a waiter adds its wait only to the record of the job it waits on, across a restart.
const outFile = (name) => { const f = path.join(root, name); fs.writeFileSync(f, 'running\n'); return f; };
const idOf = (f) => { const s = fs.statSync(f, { bigint: true }); return `${s.dev}:${s.ino}`; };

test('round 4: a restart whose record cannot be written never writes its end into the run before it', () => {
  const file = path.join(root, 'restart-fail', 'suite-wait.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const a = waits.suiteRecorder({ spec: 'a.json', out: 'job-a' });
  a.use(file); a.onHeld();
  assert.equal(a.onAccepted({ runId: 'r1', held: true }), true);
  fs.mkdirSync(file + '.lock');   // another writer holds the record while the restart starts
  try { assert.equal(a.onAccepted({ runId: 'r2', held: true }), false); } finally { fs.rmdirSync(file + '.lock'); }
  assert.equal(a.done({ ok: true, exit: 0 }), false, 'the restart\'s end is not written into the stale run\'s record');
  const rec = waits.readWaitRecord(file);
  assert.deepEqual([rec.runId, rec.ok, rec.doneAt, rec.unknown], ['r1', null, null, true]);
});

test('round 4: a waiter adds its wait only to its own job\'s record, and a restart in that job keeps the wait', async () => {
  const t = task('job-out');
  const record = recordOf(t);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  const jobA = outFile('job-a.output'), jobB = outFile('job-b.output');
  const t0 = Date.now();
  // Suite B's job wrote the record before the waiter on job A started: A's wait is never B's.
  const b = waits.suiteRecorder({ spec: 'b.json', out: idOf(jobB) });
  b.use(record); b.onHeld(); b.onAccepted({ runId: 'b1', held: true });
  let clock = t0;
  await waits.waitJob(jobA, 0, { job: 'suite', repo: t.repo, now: () => (clock += 1000) });
  let rec = waits.readWaitRecord(record);
  assert.deepEqual([rec.runId, rec.waits, rec.unknown], ['b1', [], true], 'B is not charged for the wait on A');
  // Job A's own run, then its restart on changed code while the session waits on job A: the wait stays, and is known.
  const a = waits.suiteRecorder({ spec: 'a.json', out: idOf(jobA) });
  b.done({ ok: true, exit: 0 });
  a.use(record); a.onHeld(); a.onAccepted({ runId: 'a1', held: true });
  clock = Date.parse(waits.readWaitRecord(record).startedAt) + 1000;
  const r = await waits.waitJob(jobA, 2, { job: 'suite', repo: t.repo, now: () => clock, sleep: async () => { a.onAccepted({ runId: 'a2', held: true }); clock += 5000; } });
  assert.equal(r.code, 3);
  rec = waits.readWaitRecord(record);
  assert.deepEqual([rec.runId, rec.waits.length, rec.unknown], ['a2', 1, false], JSON.stringify(rec));
  assert.ok(waits.suiteWaitedMs(rec) >= 5000, 'the wait across the restart is counted: ' + waits.suiteWaitedMs(rec));
});

test('round 4: a round\'s step, whose output is piped, is told its job\'s output file (SANAD_JOB_OUT)', () => {
  const job = path.join(root, 'round-job.output');
  const steps = path.resolve(here, '..', 'scripts', 'run-steps.mjs');
  const code = `import(${JSON.stringify(pathToFileURL(steps).href)}).then((m) => m.runShell('printf %s "$SANAD_JOB_OUT" > job-out.txt', process.argv[1]))`;
  const fd = fs.openSync(job, 'w');
  try { spawnSync(process.execPath, ['-e', code, root], { stdio: ['ignore', fd, 'ignore'], env: childEnv(), windowsHide: true, timeout: 60000 }); } finally { fs.closeSync(fd); }
  assert.equal(fs.readFileSync(path.join(root, 'job-out.txt'), 'utf8'), idOf(job));
});

test('round 2: the record is found after this PC is held, with the run\'s command, before the run is accepted', async () => {
  const t = task('held-first');
  const { runCommand } = await import('../scripts/evidence.mjs');
  const order = [];
  await runCommand({ ...runOf(t.repo), outputRoot: path.join(t.base, 'out'), note: () => {},
    onHeld: async (run) => { await new Promise((r) => setTimeout(r, 200)); order.push(['held', run && run.args]); },
    onAccepted: () => { order.push(['accepted']); return false; } });
  assert.deepEqual(order, [['held', ['--test', 'ok.test.cjs']], ['accepted']]);
});

test('round 3: a suite whose record cannot be written is still the suite: changed code restarts it, and its wait figure is not known', () => {
  const t = task('busy-record', { suite: 'node --test changes.test.cjs' });
  // The first run adds a file, so the tree Sanad reads at its end differs; the next run finds it there and changes nothing.
  fs.writeFileSync(path.join(t.repo, 'changes.test.cjs'), "require('node:test')('changes the code once', () => { if (!require('fs').existsSync('made.txt')) require('fs').writeFileSync('made.txt', 'x'); });\n");
  execFileSync('git', ['add', 'changes.test.cjs'], { cwd: t.repo, windowsHide: true });
  execFileSync('git', ['commit', '-qm', 'two'], { cwd: t.repo, windowsHide: true });
  const record = recordOf(t);
  fs.mkdirSync(record + '.lock', { recursive: true });   // another writer holds the record
  try {
    const evidence = path.join(t.notes, 'evidence');
    const r = run(spec(path.join(evidence, 'suite.json'), ['--test', 'changes.test.cjs'], t.repo, evidence), t.repo);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^STALE RUN: the code changed while run [0-9a-f]{8} was going/m);
    assert.doesNotMatch(r.stdout, /^SUITE WAIT:/m);
    assert.equal(receipt(r.stdout).status, 'passed');
    assert.ok(fs.existsSync(record + '.unknown'), 'its figure is marked not known');
  } finally { fs.rmdirSync(record + '.lock'); }
});
