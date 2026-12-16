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
// The real evidence.mjs runs the task's full suite (its auto-suite.json in <notes>/evidence) in a throwaway repository, as
// the session starts it in the background; this test stands in for the host (output file, `[exited with code N]`). The
// suite is a node:test file that sleeps as long as sleep.txt says. A commit made during the run sets 0; the real
// wait-job.mjs is the next wait. Every file is in this test's own temp folder; only processes this test started are
// stopped, and every one is gone at the end.
const here = path.dirname(fileURLToPath(import.meta.url));
const gate = path.resolve(here, '..', 'scripts');
const EVIDENCE = path.join(gate, 'evidence.mjs').replace(/\\/g, '/');
const WAIT_JOB = path.join(gate, 'wait-job.mjs');
const require = createRequire(import.meta.url);
const notesDir = await import('../scripts/notes-dir.mjs');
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
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// 2026-12-16 (Codex review PR 113, family 11, D26): the teardown stops only the processes this test holds a handle to and
// that have not ended (exitCode still null), never a process number read from a log: such a number may name another
// program by now. evidence.mjs stops its own command's whole tree itself.
test.after(async () => {
  for (const c of started) if (c.exitCode === null && c.signalCode === null) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(root, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The value once `check` gives one, or null after `ms` (the caller asserts on it).
async function until(check, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) { const v = check(); if (v) return v; if (Date.now() > end) return null; await sleep(100); }
}

// A throwaway repository with the suite: one node:test file that writes its pid and sleeps sleep.txt seconds.
let cases = 0;
function fixture(seconds) {
  const n = ++cases;
  const repo = root + '/repo' + n, notes = root + '/notes' + n, evidence = notes + '/evidence', pids = root + '/pids-' + n + '.log';
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(evidence, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '--initial-branch=staging');
  git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(repo + '/sleep.txt', String(seconds) + '\n');
  fs.writeFileSync(repo + '/slow.test.cjs', [
    "const test = require('node:test');",
    "const fs = require('node:fs');",
    "test('waits as long as sleep.txt says', async () => {",
    "  const seconds = Number(fs.readFileSync('sleep.txt', 'utf8').trim());",
    `  fs.appendFileSync(${JSON.stringify(pids)}, process.pid + ' ' + seconds + '\\n');`,
    '  await new Promise((r) => setTimeout(r, seconds * 1000));',
    '});', ''].join('\n'));
  git('add', 'sleep.txt', 'slow.test.cjs'); git('commit', '-qm', 'suite');
  const spec = evidence + '/auto-suite.json';
  fs.writeFileSync(spec, JSON.stringify({ executable: slash(process.execPath), args: ['--test', 'slow.test.cjs'], cwd: repo, outputRoot: evidence, timeoutMs: 180000 }, null, 2));
  // 2026-12-16 (Codex review PR 113, family 13): the suite is found from the task: its notes folder and suite command.
  process.env.SANAD_STATE_DIR = state;
  notesDir.writeTask(notes, { repo, sides: [], suite: 'node --test slow.test.cjs' });
  notesDir.setTaskDir(repo, notes);
  return { repo, notes, evidence, pids, spec, git };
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
const pidLines = (fx) => (fs.existsSync(fx.pids) ? fs.readFileSync(fx.pids, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ').map(Number)) : []);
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

test('a commit made during the suite run stops it, the run starts again on the new commit, and the old result is no check', { concurrency: false, skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const fx = fixture(90);
  const oldCommit = fx.git('rev-parse', 'HEAD'), oldTree = fx.git('rev-parse', 'HEAD^{tree}');
  const job = startSuite(fx);
  // The run is recorded with its commit and tree once its command runs.
  const wait = fx.notes + '/suite-wait.json';
  const run = await until(() => { try { const r = JSON.parse(fs.readFileSync(wait, 'utf8')); return r.run && r.run.tree ? r.run : null; } catch { return null; } }, 20000);
  assert.ok(run, 'the running suite is recorded with its commit and tree');
  assert.equal(run.commit, oldCommit);
  assert.equal(run.tree, oldTree);
  assert.ok(Number.isInteger(run.pid) && Number.isInteger(run.child), JSON.stringify(run));
  const first = await until(() => (pidLines(fx).length ? pidLines(fx) : null));
  assert.ok(first, 'the old run started');
  const [[oldPid, oldSeconds]] = first;
  assert.equal(oldSeconds, 90);
  assert.ok(alive(oldPid), 'the old run is going');

  // The code changes while the run is going: a commit.
  fs.writeFileSync(fx.repo + '/sleep.txt', '0\n');
  fx.git('commit', '-qam', 'no wait');
  const newCommit = fx.git('rev-parse', 'HEAD'), newTree = fx.git('rev-parse', 'HEAD^{tree}');
  assert.notEqual(newTree, oldTree);

  // The next wait: the old run is stopped, never waited for; the job ends with the new run's result.
  const began = Date.now();
  const waited = await waitJob(job.out, fx.repo);
  const exit = await job.done;
  assert.ok(Date.now() - began < 60000, `the old 90 s run was not waited for (${Date.now() - began} ms)`);
  assert.equal(waited.code, 0, waited.text);
  assert.match(waited.text, /^STALE RUN: suite run [0-9a-f]{8} \(process \d+\) covers commit [0-9a-f]{10}, tree [0-9a-f]{10}; the code is now tree [0-9a-f]{10}\./m, waited.text);
  assert.match(waited.text, /^JOB ENDED: /m, waited.text);
  assert.equal(exit, 0);
  assert.ok(await until(() => !alive(oldPid), 10000), 'the old run is gone');
  assert.ok(!alive(run.child), 'the command the old run started is gone');

  // A new run on the new commit; the job's only receipt is the new run's.
  const lines = pidLines(fx);
  assert.equal(lines.length, 2, JSON.stringify(lines));
  assert.equal(lines[1][1], 0);
  const text = fs.readFileSync(job.out, 'utf8');
  assert.match(text, /^STALE RUN: the code changed while run [0-9a-f]{8} was going \(tree [0-9a-f]{10} → [0-9a-f]{10}\); its process \d+ was stopped and its result is not counted; it starts again on the new code \(commit [0-9a-f]{10}\)$/m, text);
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
  const record = JSON.parse(fs.readFileSync(wait, 'utf8'));
  assert.equal(record.restarts, 1);
  assert.equal(record.stale[0].commit, oldCommit);
  assert.equal(record.stale[0].tree, oldTree);
  assert.equal(record.ok, true);
  assert.ok(record.doneAt);
  assert.match(text, new RegExp(`commit ${newCommit.slice(0, 10)}\\)$`, 'm'));

  // The session record: one passing check on the new tree, no failed run.
  const res = scanOf(fx.spec, job.out, 0);
  assert.equal(res.lastFailedVerify, -1, 'the old run is no failed check');
  assert.equal(res.lastFailedVerifyStop, -1);
  assert.ok(res.lastVerify > -1, 'the new run is the check');
});

test('a run stops only on a request that names its own run and code that really changed; the code moving every time ends with no result', { concurrency: false }, async () => {
  let tool = null;
  try { tool = await import('../scripts/stale-run.mjs'); } catch { tool = null; }
  assert.ok(tool, 'the stale-run rule has its tool (stale-run.mjs)');
  const { staleWatch, runFresh, MAX_RESTARTS, NO_RESULT } = tool;
  const wait = root + '/unit-suite-wait.json';
  // 2026-12-16 (Codex review PR 113, families 4 and 13): the record names the run that wrote it (runId); a request the
  // waiter wrote for this run is final, whatever the code is now.
  const write = (r) => fs.writeFileSync(wait, JSON.stringify({ kind: 'sanad-suite-wait', runId: 'run-1', startedAt: new Date().toISOString(), doneAt: null, waits: [], ...r }));
  const read = () => JSON.parse(fs.readFileSync(wait, 'utf8'));
  write({});
  const w = staleWatch(wait);
  w.onRun({ runId: 'run-1', toplevel: root, tree: 'a'.repeat(40), child: 123 });
  assert.equal(read().run.runId, 'run-1');
  assert.equal(w.stopWhen('run-1'), '', 'no request: go on');
  write({ ...read(), restart: { runId: 'run-0', tree: null } });
  assert.equal(w.stopWhen('run-1'), '', 'a request for another run: go on');
  write({ ...read(), restart: { runId: 'run-1', tree: 'b'.repeat(40) } });
  assert.match(w.stopWhen('run-1'), /^tree aaaaaaaaaa → bbbbbbbbbb$/);
  assert.equal(read().restart.runId, 'run-1', 'the request stays');
  assert.equal(w.stopWhen('run-2'), '', 'not its own run id');
  // A record of another run is never written by this one.
  write({ runId: 'other' });
  w.onRun({ runId: 'run-1', toplevel: root, tree: 'a'.repeat(40), child: 123 });
  assert.equal(read().run, undefined);
  // The code moves under every run: after MAX_RESTARTS restarts the last stale result comes back, with the one line.
  write({});
  const said = [];
  let runs = 0;
  const result = await runFresh(async (spec) => { runs++; write({ ...read(), runId: 'r' + runs }); spec.onRun({ runId: 'r' + runs, toplevel: root, tree: 't' + runs, child: null }); return { status: 'stale', runId: 'r' + runs, source: { treeAfter: 't' + (runs + 1) } }; },
    {}, { waitFile: wait, treeOf: () => 'x', say: (l) => said.push(l) });
  assert.equal(result.status, 'stale');
  assert.equal(runs, MAX_RESTARTS + 1);
  assert.equal(read().restarts, MAX_RESTARTS + 1);
  const staleLines = said.filter((l) => l.startsWith('STALE RUN: '));
  assert.equal(staleLines.length, MAX_RESTARTS + 1);
  assert.ok(said.at(-1).startsWith('STALE RUN: ') && said.at(-1).endsWith(NO_RESULT), said.at(-1));
  assert.ok(staleLines.slice(0, -1).every((l) => !l.endsWith(NO_RESULT)));
  // Item 46, the addition: each stopped run's leftovers are removed before the next run, in one LEFTOVERS line.
  assert.equal(said.filter((l) => l.startsWith('LEFTOVERS: ')).length, MAX_RESTARTS + 1, said.join('\n'));
  // Not the task's full suite (no wait record): one plain run, nothing watched.
  let plain = 0;
  await runFresh(async (spec) => { plain++; assert.equal(spec.onRun, undefined); return { status: 'stale' }; }, {}, { waitFile: '', treeOf: () => 'x' });
  assert.equal(plain, 1);
});

// 2026-12-15 (owner, 1.5.0 item 46, the addition): "when the tool stops a run, it also removes what that run left behind
// (its working copy, its temp files, its locks) before the next run starts, so a new run never fails on a leftover of a
// stopped one. Test: a run started right after a stopped one passes with no manual cleanup."
// The suite here takes a busy mark in its temp folder and starts a helper process that holds a file of this test's (it
// rewrites it every 100 ms and does not stop on a plain stop request, as a hung test server would not). A run that finds
// the mark, or the helper still holding its file, fails: the leftovers of a stopped run. Nothing is cleaned by hand.
test('a run started right after a stopped one passes with no manual cleanup: the stopped run\'s processes, temp files and lock are gone', { concurrency: false, skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const fx = fixture(90);
  const held = root + '/held-' + cases + '.txt';
  fs.writeFileSync(fx.repo + '/slow.test.cjs', [
    "const test = require('node:test');",
    "const fs = require('node:fs');",
    "const os = require('node:os');",
    "const path = require('node:path');",
    "const { spawn } = require('node:child_process');",
    "test('runs on a clean start, then waits as long as sleep.txt says', async () => {",
    "  const seconds = Number(fs.readFileSync('sleep.txt', 'utf8').trim());",
    "  const busy = path.join(os.tmpdir(), 'suite-busy.mark');",
    "  if (fs.existsSync(busy)) throw new Error('a leftover of a stopped run: ' + busy);",
    `  const held = ${JSON.stringify(held)};`,
    "  if (fs.existsSync(held)) {",
    "    const before = fs.statSync(held).mtimeMs;",
    "    await new Promise((r) => setTimeout(r, 700));",
    "    if (fs.statSync(held).mtimeMs !== before) throw new Error('a process of a stopped run still holds ' + held);",
    "  }",
    "  fs.writeFileSync(busy, String(process.pid));",
    "  if (seconds > 0) {",
    "    const helper = spawn(process.execPath, ['-e', `process.on('SIGTERM', () => {}); setInterval(() => require('fs').writeFileSync(${JSON.stringify(held)}, String(Date.now())), 100); setTimeout(() => process.exit(0), 150000);`], { stdio: 'ignore' });",
    `    fs.appendFileSync(${JSON.stringify(fx.pids)}, helper.pid + ' helper\\n');`,
    "  }",
    `  fs.appendFileSync(${JSON.stringify(fx.pids)}, process.pid + ' ' + seconds + '\\n');`,
    '  await new Promise((r) => setTimeout(r, seconds * 1000));',
    '  fs.rmSync(busy, { force: true });',
    '});', ''].join('\n'));
  fx.git('add', 'slow.test.cjs'); fx.git('commit', '-qm', 'a suite that takes a busy mark and a helper');
  const job = startSuite(fx);
  const wait = fx.notes + '/suite-wait.json';
  const run = await until(() => { try { const r = JSON.parse(fs.readFileSync(wait, 'utf8')); return r.run && r.run.tree ? r.run : null; } catch { return null; } }, 20000);
  assert.ok(run, 'the running suite is recorded');
  assert.ok(await until(() => pidLines(fx).some(([, s]) => s === 90) && fs.existsSync(held), 20000), 'the first run took its mark and started its helper');
  const helperPid = pidLines(fx)[0][0];
  const lockFile = locks + '/' + run.runId + '.json';
  assert.ok(fs.existsSync(lockFile), 'the first run holds its check lock');

  // The code changes: the run is stopped and the next one starts at once, with no cleanup by hand.
  fs.writeFileSync(fx.repo + '/sleep.txt', '0\n');
  fx.git('commit', '-qam', 'no wait');
  const waited = await waitJob(job.out, fx.repo);
  const exit = await job.done;
  const text = fs.readFileSync(job.out, 'utf8');
  assert.equal(exit, 0, text);
  assert.equal(waited.code, 0, waited.text);
  // 2026-12-16 (Codex review PR 113, family 11): the run stops its own command's whole tree, helper included, through its
  // own handle (taskkill /T /F on Windows, its process group elsewhere, where the helper that ignores the stop request is
  // ended with SIGKILL). 2026-12-16 (round 2): the line says what was reached and what cannot be seen, never "gone".
  assert.match(text, /^LEFTOVERS: run [0-9a-f]{8} — its command was stopped \((?:taskkill reached its process tree; a process outside that tree cannot be seen on Windows|its process group is empty; a process moved out of that group cannot be seen)\); its temp folder removed; no lock of it was left$/m, text);
  assert.doesNotMatch(text, /^LEFTOVERS: .*\bgone\b/m, text);
  const printed = receipts(text);
  assert.equal(printed.length, 1, text);
  assert.equal(printed[0].status, 'passed', 'the run right after the stopped one passes');
  assert.ok(!alive(helperPid), 'the stopped run\'s helper is gone');
  assert.ok(!fs.existsSync(lockFile), 'the stopped run\'s lock is gone');
  assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.startsWith('sanad-run-') || n === 'suite-busy.mark'), [], 'no temp folder or file of any run is left');
});

test('a job whose code kept changing ends with no result: no receipt, no pass and no failed run', { concurrency: false }, () => {
  const fx = fixture(0);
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
