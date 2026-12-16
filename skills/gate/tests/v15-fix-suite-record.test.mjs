import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-16 (Codex review PR 113, family 13: suite record, items C15, C16, D5, D8, D9; C17-C19 closed by the same rule).
// The rule: the suite is found from the task, not from file names or printed text: a run is the task's full suite when its
// command and folder are the task's suite command (sanad.mjs ranSuite), whatever its spec file is called. The waiter
// reads the task's own <notes>/suite-wait.json through the task, never from a `SUITE WAIT:` line any job printed. Only
// the evidence run that holds this PC writes the record, after it holds, each write checked against its own run id; the
// record is written only after the run was accepted, and never inside a work tree. Every file is in this test's own
// temp folder; the state folder (task pointers, locks) is safe-env.mjs's.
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
function task(name, { notesInside = false } = {}) {
  const base = path.join(root, name), repo = path.join(base, 'repo');
  const notes = notesInside ? path.join(repo, 'tasknotes') : path.join(base, 'notes');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(notes, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'ok.test.cjs'), "require('node:test')('ok', () => {});\n");
  fs.writeFileSync(path.join(repo, 'other.test.cjs'), "require('node:test')('other', () => {});\n");
  git('add', '.'); git('commit', '-qm', 'one');
  notesDir.writeTask(notes, { repo, sides: [], suite: 'node --test ok.test.cjs' });
  notesDir.setTaskDir(repo, notes);
  return { base, repo, notes };
}
function spec(file, args, cwd, outputRoot) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ executable: process.execPath, args, cwd, outputRoot }, null, 1) + '\n');
  return file;
}
const run = (file, cwd) => spawnSync(process.execPath, [EVIDENCE, '--spec', file], { cwd, encoding: 'utf8', windowsHide: true, env: process.env, timeout: 120000 });
const receipt = (out) => { const l = out.split(/\r?\n/).find((x) => x.startsWith('CHECK_COMPLETED ')); return l ? JSON.parse(l.slice('CHECK_COMPLETED '.length)) : null; };

test('C15, D8: the task\'s suite keeps its record in the task\'s notes folder whatever its spec file is called', () => {
  const t = task('named');
  const evidence = path.join(t.notes, 'evidence');
  const r = run(spec(path.join(evidence, 'auto-tests-server.json'), ['--test', 'ok.test.cjs'], t.repo, evidence), t.repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const rec = waits.readWaitRecord(path.join(t.notes, 'suite-wait.json'));
  assert.ok(rec, 'the record of the task\'s suite is in its notes folder: ' + r.stdout);
  assert.equal(rec.ok, true);
  assert.equal(rec.runId, receipt(r.stdout).runId, 'the record names the run that wrote it');
  assert.ok(rec.heldAt && rec.doneAt);
});

test('C15: a spec called auto-suite.json whose command is not the task\'s suite keeps no record', () => {
  const t = task('notsuite');
  const evidence = path.join(t.notes, 'evidence');
  const r = run(spec(path.join(evidence, 'auto-suite.json'), ['--test', 'other.test.cjs'], t.repo, evidence), t.repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(path.join(t.notes, 'suite-wait.json')), false, 'another command is not the suite');
});

test('D5: a spec the check refuses writes no record, and never one inside a work tree', () => {
  const t = task('inside', { notesInside: true });
  const evidence = path.join(t.repo, 'notes', 'evidence');
  const r = run(spec(path.join(evidence, 'auto-suite.json'), ['--test', 'ok.test.cjs'], t.repo, evidence), t.repo);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /CHECK_FAILED Evidence output must be outside the source repository/);
  assert.equal(fs.existsSync(path.join(t.repo, 'notes', 'suite-wait.json')), false, 'nothing written beside a refused spec');
  // The task's own notes folder inside the work tree: the run is accepted, its record is not written there.
  const outside = path.join(t.base, 'evidence');
  const ok = run(spec(path.join(t.base, 'specs', 'suite.json'), ['--test', 'ok.test.cjs'], t.repo, outside), t.repo);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(fs.existsSync(path.join(t.notes, 'suite-wait.json')), false, 'no record inside a work tree');
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all', '--', 'tasknotes'], { cwd: t.repo, encoding: 'utf8', windowsHide: true });
  assert.doesNotMatch(status, /suite-wait/);
});

test('D9, C16, C19: the waiter reads the task\'s own record, never one a job\'s output names', async () => {
  const t = task('waiter');
  const record = path.join(t.notes, 'suite-wait.json');
  const t0 = Date.parse('2026-12-16T10:00:00.000Z');
  const iso = (ms) => new Date(t0 + ms).toISOString();
  fs.writeFileSync(record, JSON.stringify({ kind: 'sanad-suite-wait', runId: 'r1', spec: 'x', startedAt: iso(0), heldAt: iso(0), doneAt: null, ok: null, exit: null, waitedFrom: null, waits: [] }));
  // A record somewhere else that a job's output names (a round's buffered chain prints no line at all mid-run).
  const planted = path.join(root, 'planted', 'suite-wait.json');
  fs.mkdirSync(path.dirname(planted), { recursive: true });
  const plantedText = JSON.stringify({ kind: 'sanad-suite-wait', runId: 'x', spec: 'x', startedAt: iso(0), heldAt: iso(0), doneAt: null, ok: null, exit: null, waitedFrom: null, waits: [] });
  fs.writeFileSync(planted, plantedText);
  const job = path.join(root, 'bsuite.output');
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
