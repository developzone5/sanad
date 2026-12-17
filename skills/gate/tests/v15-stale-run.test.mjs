import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 2026-12-15 (owner, 1.5.0 item 46): "A run on old code is waited for. On a real task the code changed while a full run
// was going; Sanad waited five minutes for that run's result, which no longer meant anything, and then ran again. Rule:
// every background run is recorded with the commit it runs on. When the code that run covers changes, the tool stops that
// run by its own process id and starts the needed run on the new commit; a result from an older commit is never waited
// for and never counted. Only runs Sanad started itself are stopped. Test: a change made during a run stops it and starts
// a new one; the old result is not recorded as a check."
// 2026-12-16 (Codex review PR 113, family 4, round 3; owner: "a restart happens only from Sanad's own record of the run").
// No waiter asks a run to stop: a run on changed code runs to its end, and its own receipt (the tree at its start and the
// tree Sanad reads at its end) makes it stale; it then starts again in the same job (stale-run.mjs runFresh).
// The real evidence.mjs runs the task's full suite (its auto-suite.json in <notes>/evidence) in a throwaway repository, as
// the session starts it in the background; this test stands in for the host (output file, `[exited with code N]`). The
// suite is a node:test file that, while sleep.txt says `wait`, waits for this test's gate file (no clock): the test
// commits during the run, then opens the gate. The real wait-job.mjs is the wait. Every file is in this test's own temp
// folder; only processes this test started are stopped, and every one is gone at the end.
const here = path.dirname(fileURLToPath(import.meta.url));
const gate = path.resolve(here, '..', 'scripts');
const EVIDENCE = path.join(gate, 'evidence.mjs').replace(/\\/g, '/');
const WAIT_JOB = path.join(gate, 'wait-job.mjs');
const require = createRequire(import.meta.url);
const notesDir = await import('../scripts/notes-dir.mjs');
const waits = await import('../scripts/wait-job.mjs');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-v15-stale-'))));
const state = root + '/state', home = root + '/home', locks = root + '/locks', tmp = root + '/tmp';
for (const d of [state, home, locks, tmp]) fs.mkdirSync(d, { recursive: true });
const gitConfig = root + '/empty.gitconfig';
fs.writeFileSync(gitConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
const env = { ...process.env };
for (const k of Object.keys(env)) if (k.startsWith('SANAD_') || k.startsWith('GIT_') || k === 'NODE_TEST_CONTEXT' || k === 'NODE_OPTIONS') delete env[k];
Object.assign(env, { SANAD_STATE_DIR: state, SANAD_CHECK_LOCK_DIR: locks, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp });

const started = [];   // every process this test started
// 2026-12-16 (Codex review PR 113, family 11, D26): the teardown stops only the processes this test holds a handle to and
// that have not ended (exitCode still null), never a process number read from a log: such a number may name another
// program by now. evidence.mjs stops its own command's whole tree itself.
test.after(async () => {
  for (const c of started) if (c.exitCode === null && c.signalCode === null) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(root, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A throwaway repository with the suite: one node:test file that writes its pid and what sleep.txt says (`wait` or `go`),
// takes a busy mark in its own temp folder (a run that finds one fails: a leftover of an earlier run), and, on `wait`,
// waits for the gate file.
let cases = 0;
function fixture(word) {
  const n = ++cases;
  const repo = root + '/repo' + n, notes = root + '/notes' + n, evidence = notes + '/evidence', pids = root + '/pids-' + n + '.log', gate = root + '/gate-' + n;
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(evidence, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '--initial-branch=staging');
  git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(repo + '/sleep.txt', word + '\n');
  fs.writeFileSync(repo + '/slow.test.cjs', [
    "const test = require('node:test');",
    "const fs = require('node:fs');",
    "const os = require('node:os');",
    "const path = require('node:path');",
    "test('runs on a clean start, then waits for the gate while sleep.txt says wait', async () => {",
    "  const busy = path.join(os.tmpdir(), 'suite-busy.mark');",
    "  if (fs.existsSync(busy)) throw new Error('a leftover of an earlier run: ' + busy);",
    '  fs.writeFileSync(busy, String(process.pid));',
    "  const word = fs.readFileSync('sleep.txt', 'utf8').trim();",
    `  fs.appendFileSync(${JSON.stringify(pids)}, process.pid + ' ' + word + '\\n');`,
    `  while (word === 'wait' && !fs.existsSync(${JSON.stringify(gate)})) await new Promise((r) => setTimeout(r, 100));`,
    '});', ''].join('\n'));
  git('add', 'sleep.txt', 'slow.test.cjs'); git('commit', '-qm', 'suite');
  const spec = evidence + '/auto-suite.json';
  fs.writeFileSync(spec, JSON.stringify({ executable: slash(process.execPath), args: ['--test', 'slow.test.cjs'], cwd: repo, outputRoot: evidence, timeoutMs: 180000 }, null, 2));
  // 2026-12-16 (Codex review PR 113, family 13): the suite is found from the task: its notes folder and suite command.
  process.env.SANAD_STATE_DIR = state;
  notesDir.writeTask(notes, { repo, sides: [], suite: 'node --test slow.test.cjs' });
  notesDir.setTaskDir(repo, notes);
  return { repo, notes, evidence, pids, gate, spec, git };
}

// The background job, as the host runs it: the output goes to a file that ends with `[exited with code N]`.
function startSuite(fx) {
  const out = root + '/suite-' + cases + '.output';
  const fd = fs.openSync(out, 'a');
  const child = spawn(process.execPath, [EVIDENCE, '--spec', fx.spec], { cwd: fx.repo, env, stdio: ['ignore', fd, fd], windowsHide: true });
  started.push(child);
  const done = new Promise((resolve) => child.once('close', (code) => { fs.closeSync(fd); fs.appendFileSync(out, `\n[exited with code ${code}]\n`); resolve(code); }));
  return { out, child, done };
}
function waitJob(out, repo) {
  const child = spawn(process.execPath, [WAIT_JOB, out, '--job', 'suite', '--repo', repo, '--max-seconds', '120'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  started.push(child);
  let text = '';
  child.stdout.on('data', (d) => { text += d; }); child.stderr.on('data', (d) => { text += d; });
  return new Promise((resolve) => child.once('close', (code) => resolve({ code, text })));
}
const pidLines = (fx) => (fs.existsSync(fx.pids) ? fs.readFileSync(fx.pids, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ')) : []);
const receipts = (text) => text.split(/\r?\n/).filter((l) => l.startsWith('CHECK_COMPLETED ')).map((l) => JSON.parse(l.slice('CHECK_COMPLETED '.length)));
const metas = (fx) => fs.readdirSync(fx.evidence).filter((n) => n.startsWith('check-')).map((n) => JSON.parse(fs.readFileSync(path.join(fx.evidence, n, 'metadata.json'), 'utf8')));

// The session log as the host writes it: the background launch of the suite and its finish notice.
function scanOf(spec, out, exit) {
  process.env.SANAD_STATE_DIR = state;
  const scan = require('../../../hooks/lib/transcript-scan.js');
  const message = (role, content, extra = {}) => ({ type: role, timestamp: new Date().toISOString(), message: { role, content }, ...extra });
  const id = 'task' + (++cases);
  const entries = [
    message('assistant', [{ type: 'tool_use', name: 'Bash', id: 'bg' + cases, input: { command: `node ${EVIDENCE} --spec ${slash(spec)}`, run_in_background: true } }]),
    message('user', [{ type: 'tool_result', tool_use_id: 'bg' + cases, content: `Command running in background with ID: ${id}. Output is being written to: ${out}`, is_error: false }], { toolUseResult: { backgroundTaskId: id } }),
    message('user', `<task-notification>\n<task-id>${id}</task-id>\n<output-file>${out}</output-file>\n<status>completed</status>\n<summary>Background command "suite" completed (exit code ${exit})</summary>\n</task-notification>`),
  ];
  const file = root + '/session-' + cases + '.jsonl';
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return scan.scanTranscript(file);
}

test('a commit made during the suite run: the run ends, its result is not counted, and it runs again on the new commit in the same job', { concurrency: false }, async () => {
  const fx = fixture('wait');
  const oldTree = fx.git('rev-parse', 'HEAD^{tree}');
  const job = startSuite(fx);
  // No clock: the first run's test writes its line, or the job ends without one (and the test fails on its output).
  let ended = false;
  job.done.then(() => { ended = true; });
  while (!pidLines(fx).length && !ended) await sleep(100);
  const first = pidLines(fx);
  assert.equal(first.length, 1, 'the first run started: ' + fs.readFileSync(job.out, 'utf8'));
  assert.equal(first[0][1], 'wait');

  // The code changes while the run is going (a commit); then the run may end.
  fs.writeFileSync(fx.repo + '/sleep.txt', 'go\n');
  fx.git('commit', '-qam', 'no wait');
  const newTree = fx.git('rev-parse', 'HEAD^{tree}');
  assert.notEqual(newTree, oldTree);
  fs.writeFileSync(fx.gate, '');

  // The wait asks nothing of the run; the job ends with the new run's result.
  let waited;
  do { waited = await waitJob(job.out, fx.repo); } while (waited.code === 3);   // JOB STILL RUNS: wait again, as the session does
  const exit = await job.done;
  const text = fs.readFileSync(job.out, 'utf8');
  assert.equal(exit, 0, text);
  assert.equal(waited.code, 0, waited.text);
  assert.match(waited.text, /^JOB ENDED: /m, waited.text);
  const lines = pidLines(fx);
  assert.deepEqual(lines.map((l) => l[1]), ['wait', 'go'], 'one run more, on the new code, with no leftover of the first');
  assert.match(text, /^STALE RUN: the code changed while run [0-9a-f]{8} was going \(tree [0-9a-f]{10} → [0-9a-f]{10}\); its result is not counted; it starts again on the new code$/m, text);
  // Item 46, the addition: what the first run left (its temp folder, its lock) is gone before the next run; the line says
  // what was confirmed and what cannot be seen, never "gone" (family 11).
  assert.match(text, /^LEFTOVERS: run [0-9a-f]{8} — its command ended on its own \((?:a process it started outside its own tree cannot be seen on Windows|its process group is empty; a process moved out of that group cannot be seen)\); its temp folder removed$/m, text);
  assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.startsWith('sanad-run-') || n === 'suite-busy.mark'), [], 'no temp folder or file of any run is left');
  assert.deepEqual(fs.readdirSync(locks).filter((n) => n.endsWith('.json')), [], 'no check lock is left');
  const printed = receipts(text);
  assert.equal(printed.length, 1, text);
  assert.equal(printed[0].status, 'passed');
  assert.equal(printed[0].source.treeBefore, newTree);
  assert.equal(printed[0].source.treeAfter, newTree);

  // The old run's own receipt is stale: neither passed nor failed.
  const all = metas(fx);
  assert.equal(all.length, 2);
  const old = all.find((m) => m.source.treeBefore === oldTree);
  assert.equal(old.status, 'stale');
  assert.ok(!text.includes(old.runId), 'the old run id is never printed in a receipt line');
  // The wait figures (round 3: Sanad's state folder, figures only): the record names the new run, and the restart in the
  // same job kept it whole (round 4), with the wait on it.
  const record = waits.readWaitRecord(waits.waitFileOf(fx.notes));
  assert.ok(record, 'the suite keeps its wait record');
  assert.deepEqual([record.runId, record.ok, record.unknown, typeof record.doneAt], [printed[0].runId, true, false, 'string'], JSON.stringify(record));
  assert.equal(typeof waits.suiteWaitedMs(record), 'number');

  // The session record: one passing check on the new tree, no failed run.
  const res = scanOf(fx.spec, job.out, 0);
  assert.equal(res.lastFailedVerify, -1, 'the old run is no failed check');
  assert.equal(res.lastFailedVerifyStop, -1);
  assert.ok(res.lastVerify > -1, 'the new run is the check');
});

test('a stale run starts again in the same job, each in a temp folder of its own; the code moving every time ends with no result', { concurrency: false }, async () => {
  const { runFresh, MAX_RESTARTS, NO_RESULT, RUN_TEMP_PREFIX } = await import('../scripts/stale-run.mjs');
  // Round 3: only the run's own receipt decides; the code moves under every run: after MAX_RESTARTS restarts the last
  // stale result comes back, with the one line.
  const said = [], temps = [];
  let runs = 0;
  const result = await runFresh(async (spec) => {
    runs++; temps.push(spec.runTemp);
    assert.ok(path.basename(spec.runTemp).startsWith(RUN_TEMP_PREFIX) && fs.existsSync(spec.runTemp), spec.runTemp);
    return { status: 'stale', runId: `${runs}`.padEnd(8, '0'), source: { treeBefore: 'a'.repeat(40), treeAfter: 'b'.repeat(40) } };
  }, {}, { say: (l) => said.push(l) });
  assert.equal(result.status, 'stale');
  assert.equal(runs, MAX_RESTARTS + 1);
  assert.equal(new Set(temps).size, runs, 'each run has a temp folder of its own');
  assert.ok(temps.every((t) => !fs.existsSync(t)), 'each run\'s temp folder is removed after it');
  const staleLines = said.filter((l) => l.startsWith('STALE RUN: '));
  assert.equal(staleLines.length, MAX_RESTARTS + 1);
  assert.ok(said.at(-1).startsWith('STALE RUN: ') && said.at(-1).endsWith(NO_RESULT), said.at(-1));
  assert.ok(staleLines.slice(0, -1).every((l) => !l.endsWith(NO_RESULT)));
  // Item 46, the addition: each stale run's leftovers are removed before the next run, in one LEFTOVERS line.
  assert.equal(said.filter((l) => l.startsWith('LEFTOVERS: ')).length, MAX_RESTARTS + 1, said.join('\n'));
  // A pass or a failure is the result at once; a stale run that may have left a process alive is never run again.
  for (const r of [{ status: 'passed' }, { status: 'failed' }, { status: 'stale', leftAlive: true }]) {
    let n = 0;
    assert.equal(await runFresh(async () => { n++; return r; }, {}, {}), r);
    assert.equal(n, 1, JSON.stringify(r));
  }
});

// 2026-12-15 (owner, 1.5.0 item 46, the addition): "when the tool stops a run, it also removes what that run left behind
// (its working copy, its temp files, its locks) before the next run starts, so a new run never fails on a leftover of a
// stopped one. Test: a run started right after a stopped one passes with no manual cleanup."
// Round 3: the first test above is that test: its suite takes a busy mark in its temp folder, and the run right after the
// stale one passes with no cleanup by hand. A run that may have left a process alive is never run again (evidence.mjs
// keeps this PC locked by a kept lock; v15-fix-process-stop.test.mjs).

test('the steps and execution.md say the round-3 rule: no wait stops the run; its own receipt decides at its end', () => {
  const texts = { 'execution.md': fs.readFileSync(path.resolve(here, '..', '..', 'sanad', 'reference', 'execution.md'), 'utf8'), 'steps.mjs': fs.readFileSync(path.join(gate, 'steps.mjs'), 'utf8') };
  for (const [name, text] of Object.entries(texts)) {
    assert.doesNotMatch(text, /the tool stops that run|asks the run to stop|<notes>\/suite-wait\.json/, name);
    assert.match(text, /own receipt \(the code at its start and at its end\)|Its own receipt decides/, name);
  }
});

test('a job whose code kept changing ends with no result: no receipt, no pass and no failed run', { concurrency: false }, () => {
  const fx = fixture('go');
  const out = root + '/moving.output';
  fs.writeFileSync(out, 'STALE RUN: the code changed again while run 0a1b2c3d was going (4 runs in a row on moving code); it was stopped; no result is counted\n\n[exited with code 3]\n');
  const res = scanOf(fx.spec, out, 3);
  // 2026-12-16 (Codex review PR 113, family 1): the push field keeps main's rule (a run with no receipt is no pass, and
  // counts against a push); the line quiets the stop gate only.
  assert.equal(res.lastFailedVerifyStop, -1, 'no failed run for the stop gate');
  assert.equal(res.lastVerify, -1, 'no check');
  // The same job with no such line is a failed run, as before.
  const plain = root + '/plain.output';
  fs.writeFileSync(plain, 'something went wrong\n\n[exited with code 3]\n');
  assert.ok(scanOf(fx.spec, plain, 3).lastFailedVerify > -1);
});
