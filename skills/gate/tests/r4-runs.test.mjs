import './safe-env.mjs';
// Round 4 (Codex review PR 113, items 39 and 54, wait records of item 31): where each heavy run goes and what the reports
// read from its records. Every repository, state, lock and notes folder is this test's own temp folder (safe-env.mjs);
// the second PC is a stand-in (no real ssh), and this PC's load is a stand-in under the test runner (place-run.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as place from '../scripts/place-run.mjs';
import * as scope from '../scripts/rerun-scope.mjs';
import * as waits from '../scripts/wait-job.mjs';
import * as notesDir from '../scripts/notes-dir.mjs';
import { runCommand, placeSpec } from '../scripts/evidence.mjs';
import { loopStretches, placedLine } from '../scripts/sanad-timer.mjs';
import { taskOf } from '../../../scripts/remote/task-folder.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';

const EVIDENCE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'evidence.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r4-runs-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const dir = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const gitIn = (repo, ...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// A fake clock for the waits (place-run.mjs `clock`): a sleep moves it on at once and is counted, so no test here measures
// real time; the waits keep their own limit (90 min), reached on this clock.
const fakeClock = () => { const c = { t: 0, slept: 0 }; c.now = () => c.t; c.sleep = async (ms) => { c.t += ms; c.slept++; }; return c; };
const LIMIT = 90 * 60 * 1000;
const noTestRun = () => { const e = { ...process.env }; delete e.NODE_TEST_CONTEXT; delete e.NODE_V8_COVERAGE; return e; };

// ---- Item 54: where a heavy run goes ----

test('[54 f3] a Windows load command whose CIM answer is empty prints nothing (not 0): an unread load is never "idle"', { skip: process.platform !== 'win32' && 'the CIM line runs on Windows only' }, () => {
  const cim = /-Command "(.+)"$/.exec(place.LOAD_LINE.windows)[1];
  const empty = cim.replace('Get-CimInstance Win32_Processor', '@()');
  assert.notEqual(empty, cim, 'the line reads Win32_Processor');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', empty], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(place.loadOf(r.stdout, true), null, `an empty CIM answer is not read: it printed ${JSON.stringify(r.stdout)}`);
  const one = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cim.replace('Get-CimInstance Win32_Processor', '[pscustomobject]@{LoadPercentage=37}')], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(place.loadOf(one.stdout, true), 37, 'a real answer is still read');
});

test('[54 f4] both PCs full past the wait limit: the run stops with one line; it never runs on this busy PC', async () => {
  const said = [];
  let roomHere = 0;
  const clock = fakeClock();
  // 1.6.4 item 3: a second PC that answers takes the run, busy or not; the wait and the stop are for one that does not answer.
  const p = await place.placeRun({ host: 'pc2', say: (l) => said.push(l), clock,
    there: () => ({ answered: false, cpu: null }), here: () => { roomHere++; return 'this PC is busy (CPU 85%)'; } });
  assert.equal(p.where, 'none', `a run placed on a busy PC: ${JSON.stringify(p)}`);
  assert.ok(roomHere > 1 && clock.t > LIMIT, 'it kept looking for a free slot until the limit');
  assert.equal(said.filter((l) => /^WAITING: /.test(l)).length, 1, 'one wait line: ' + said.join('\n'));
  assert.equal(said.length, 2, said.join('\n'));
  assert.equal(said[1], 'STOPPED: pc2 does not answer, and this PC is busy (CPU 85%), still after 90 min; this run stops and does not run on a busy PC. Run it again when one is free.');
  assert.match(p.line, /^nowhere — /);
  // A normal run is not held up: a second PC that answers (busy or not), or room here, answers at once, with no wait line.
  const quick = [], fast = fakeClock();
  assert.equal((await place.placeRun({ host: 'pc2', say: (l) => quick.push(l), clock: fast, there: () => ({ answered: true, cpu: 95 }), here: () => '' })).where, 'there');
  assert.equal((await place.placeRun({ host: 'pc2', say: (l) => quick.push(l), clock: fast, there: () => ({ answered: false, cpu: null }), here: () => '' })).where, 'here');
  assert.equal((await place.placeRun({ host: 'pc2', say: (l) => quick.push(l), clock: fast, there: () => ({ answered: true, cpu: 10 }), here: () => 'x' })).where, 'there');
  assert.deepEqual([quick, fast.slept], [[], 0]);
});

// A work folder whose second PC the owner asked for (second-pc-fixture.mjs), and the ssh line bound to its folder there.
function remoteRepo() {
  const repo = dir('remote-repo');
  gitIn(repo, 'init', '-q'); gitIn(repo, 'config', 'core.autocrlf', 'false');
  gitIn(repo, 'config', 'sanad.remoteHost', 'pc2'); gitIn(repo, 'config', 'sanad.remoteRepo', 'C:/Users/Tester/source/repos/App');
  fs.writeFileSync(path.join(repo, 'app.js'), 'export const a = 1;\n');
  gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-qm', 'a');
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR });
  const win = taskOf(repo).folder.replace(/\//g, '\\');
  return { repo, args: ['-o', 'BatchMode=yes', 'pc2', `cd /d ${win}\\Server && dotnet test`] };
}

test('[54 f5, 1.6.4 item 3] an ssh check that names no command for this PC still reads the second PC\'s load, and goes there busy or not', async () => {
  const { repo, args } = remoteRepo();
  const input = { executable: 'ssh', args, cwd: repo, outputRoot: dir('out') };
  const loads = [95];
  let asked = 0, only = false;
  const waited = fakeClock();
  const chosen = await placeSpec(input, { place: (o) => { asked++; only = o.onlyThere; return place.placeRun({ ...o, clock: waited, there: () => ({ answered: true, cpu: loads.shift() }) }); } });
  assert.equal(asked, 1, 'the second PC\'s load was not read');
  assert.equal(only, true, 'this PC has no room for a check with no command here');
  // 1.6.4 item 3: a busy second PC that answers takes the run beside its others, with no wait.
  assert.deepEqual([loads, waited.slept], [[], 0], 'no wait for a busy second PC that answers');
  assert.equal(chosen.fellBack, false);
  assert.equal(chosen.spec, input);
  assert.equal(chosen.placed, 'pc2 — pc2 is busy (CPU 95%), and it answers, so the run goes there beside the others; nothing heavy runs on this PC while it answers');
  // A second PC that does not answer: no wait; the run goes there and fails with its own line at once, as before.
  const none = fakeClock();
  const down = await placeSpec(input, { place: (o) => place.placeRun({ ...o, clock: none, there: () => ({ answered: false, cpu: null }) }) });
  assert.deepEqual([down.placed, down.stop, down.fellBack], ['pc2 — pc2 does not answer; the check names no command for this PC', undefined, false]);
  assert.equal(none.slept, 0, 'no wait for a PC that does not answer');
});

// A repository with one build (sanad.build), changed against `base`, for pre-review.
function buildRepo() {
  const repo = dir('pr-repo');
  gitIn(repo, 'init', '-q'); gitIn(repo, 'config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(repo, 'a')); fs.writeFileSync(path.join(repo, 'a', 'a.cs'), 'class A {}\n');
  gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-qm', 'base'); gitIn(repo, 'branch', 'base');
  fs.writeFileSync(path.join(repo, 'a', 'a.cs'), 'class A { }\n');
  gitIn(repo, 'config', '--add', 'sanad.build', 'a|dotnet build A.sln');
  return repo;
}
const runTimeOf = async (repo) => {
  const { runTimesDir } = await import('../scripts/pre-review-cache.mjs');
  return fs.readdirSync(runTimesDir()).map((f) => JSON.parse(fs.readFileSync(path.join(runTimesDir(), f), 'utf8'))).filter((r) => r.top === repo);
};
const hold = () => ({ limit: { mode: 'one', cores: 4, total: 8 }, held: 'set', why: '', workers: 0, memory: { low: false } });

test('[54 f6] pre-review records where it ran: this PC with no second PC, and this PC (with why) when the sync failed', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  const ran = [];
  // As runOne: a check marked not run fails with its reason and starts nothing.
  const run = (c) => (c.notRun ? Promise.resolve({ ...c, code: 1, out: c.notRun, ms: 0 }) : (ran.push(c.name), Promise.resolve({ ...c, code: 0, out: '', ms: 1 })));
  const solo = buildRepo();
  await preReview({ repo: solo, base: 'base', node: process.execPath, remote: null, noCache: true, run, hold });
  assert.deepEqual((await runTimeOf(solo)).map((r) => r.placed), ['this PC — no second PC for this task']);
  // The second PC was chosen, but its sync failed: the checks ran here, and the record says so.
  const fake = dir('remote-scripts');
  fs.writeFileSync(path.join(fake, 'remote-sync.sh'), 'echo "REMOTE-DOWN: a stand-in"\nexit 4\n');
  const was = process.env.SANAD_REMOTE_DIR;
  process.env.SANAD_REMOTE_DIR = fake;
  const placed = async () => ({ where: 'there', why: 'pc2 is not busy (a stand-in)', line: 'pc2 — pc2 is not busy (a stand-in)' });
  const stopAll = async () => ({ where: 'none', why: 'pc2 is busy (CPU 99%), and this PC is busy (CPU 90%), still after 90 min', line: 'nowhere — pc2 is busy (CPU 99%), and this PC is busy (CPU 90%), still after 90 min' });
  const remote = { host: 'pc2', repo: '/r/app', node: 'node' };
  try {
    const down = buildRepo();
    ran.length = 0;
    await preReview({ repo: down, base: 'base', node: process.execPath, remote, noCache: true, run, place: placed, hold });
    assert.ok(ran.includes('build a'), 'the build ran here: ' + ran.join(', '));
    assert.deepEqual((await runTimeOf(down)).map((r) => r.placed), ['this PC — pc2 could not be used (REMOTE-DOWN: a stand-in)']);
    // [54 f4] Neither PC had room until the limit: the build that could run here does not run here either.
    const full = buildRepo();
    ran.length = 0;
    const r = await preReview({ repo: full, base: 'base', node: process.execPath, remote, noCache: true, run, place: stopAll, hold });
    assert.ok(!ran.some((name) => /^build a/.test(name)), 'the heavy build ran on a busy PC: ' + ran.join(', '));
    assert.equal(r.ok, false);
    assert.match(r.text, /still after 90 min/);
  } finally { if (was === undefined) delete process.env.SANAD_REMOTE_DIR; else process.env.SANAD_REMOTE_DIR = was; }
});

test('[54 f7] the report line counts only this task\'s runs (its own time window), each run once', () => {
  const timer = path.join(dir('timer'), '2026-12-16T1000-shop');
  fs.mkdirSync(timer);
  const notes = dir('notes');
  const rounds = path.join(process.env.SANAD_STATE_DIR, 'proof', 'rounds');
  fs.mkdirSync(rounds, { recursive: true });
  const receipt = (id, at, placed) => ({ runId: id, startedAt: `2026-12-16T${at}:00Z`, completedAt: `2026-12-16T${at}:30Z`, placed });
  const a = receipt('run-a', '10:05', 'pc2 — pc2 is not busy (CPU 30%)'), b = receipt('run-b', '10:20', 'this PC — pc2 is busy (CPU 95%); this PC has room');
  // The round printed both receipts; the notes folder keeps the same two runs' own receipts.
  fs.writeFileSync(path.join(rounds, 'r1.json'), JSON.stringify({ kind: 'round', top: '/w/shop', startedAt: '2026-12-16T10:04:00Z', endedAt: '2026-12-16T10:25:00Z', lines: [a, b].map((x) => 'CHECK_COMPLETED ' + JSON.stringify(x)) }));
  for (const x of [a, b]) { const d = path.join(notes, 'evidence', `check-${x.runId}`); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'metadata.json'), JSON.stringify(x)); }
  // A pre-review run of an earlier task on the same repository, two days before (records are kept 7 days).
  const runs = path.join(process.env.SANAD_STATE_DIR, 'pre-review-runs');
  fs.mkdirSync(runs, { recursive: true });
  fs.writeFileSync(path.join(runs, '1-1.json'), JSON.stringify({ v: 1, top: '/w/shop', startedAt: '2026-12-14T09:00:00Z', endedAt: '2026-12-14T09:05:00Z', ok: true, placed: 'this PC — no second PC for this task' }));
  const stretches = loopStretches(timer, { notes });
  const from = Date.parse('2026-12-16T10:00:00Z'), to = Date.parse('2026-12-16T11:00:00Z');
  assert.equal(placedLine(stretches, { from, to }),
    'TASK REPORT: where runs went — 1 × tests on pc2 — pc2 is not busy (CPU 30%); 1 × tests on this PC — pc2 is busy (CPU 95%); this PC has room');
  assert.equal(placedLine([], { from, to }), '');
});

// ---- Item 39: rerun only what a change can affect ----

// A shop: price.test.cjs loads price.cjs at its top; lazy.test.cjs loads label.cjs only inside its test `lazy label`;
// label.test.cjs loads label.cjs at its top. Committed, so the tree is HEAD's.
function shop() {
  const repo = dir('shop');
  const files = {
    'package.json': '{ "name": "shop" }\n',
    'src/price.cjs': 'module.exports = { price: 1 };\n',
    'src/label.cjs': 'module.exports = { label: "a" };\n',
    'test/price.test.cjs': "const test = require('node:test');\nconst { price } = require('../src/price.cjs');\ntest('price holds', () => { if (price !== 1) throw new Error('off'); });\n",
    'test/lazy.test.cjs': "const test = require('node:test');\ntest('lazy label', () => { if (require('../src/label.cjs').label !== 'a') throw new Error('off'); });\ntest('plain', () => {});\n",
    'test/label.test.cjs': "const test = require('node:test');\nconst { label } = require('../src/label.cjs');\ntest('label holds', () => { if (label !== 'a') throw new Error('off'); });\n",
  };
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); }
  gitIn(repo, 'init', '-q'); gitIn(repo, 'config', 'core.autocrlf', 'false');
  gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-qm', 'shop');
  return repo;
}
const TESTS = ['test/price.test.cjs', 'test/lazy.test.cjs', 'test/label.test.cjs'];

test('[39 f1] a passing run that picks tests by name keeps no load record (its skipped tests loaded nothing); an unfiltered one does', async () => {
  const repo = shop();
  const was = { cov: process.env.NODE_V8_COVERAGE, ctx: process.env.NODE_TEST_CONTEXT };
  delete process.env.NODE_V8_COVERAGE; delete process.env.NODE_TEST_CONTEXT;
  try {
    const notes = [];
    const picked = await runCommand({ executable: process.execPath, args: ['--test', '--test-name-pattern=plain|holds', ...TESTS], cwd: repo, outputRoot: dir('out'), note: (l) => notes.push(l) });
    assert.equal(picked.status, 'passed', JSON.stringify(picked));
    assert.equal(scope.loadsAt(repo, 'HEAD'), null, 'a record from a run that skipped `lazy label` misses its load of label.cjs: ' + notes.join('\n'));
    const printed = [];
    const code = await scope.main(['--record', '--repo', repo, '--', process.execPath, '--test', '--test-name-pattern', 'plain|holds', ...TESTS], (l) => printed.push(l));
    assert.equal(code, 0);
    assert.match(printed.join('\n'), /^LOAD RECORD: not saved — the run picks tests \(--test-name-pattern\)/m);
    assert.equal(scope.loadsAt(repo, 'HEAD'), null);
    const full = await runCommand({ executable: process.execPath, args: ['--test', ...TESTS], cwd: repo, outputRoot: dir('out'), note: () => {} });
    assert.equal(full.status, 'passed');
    assert.ok(scope.loadsAt(repo, 'HEAD').tests['test/lazy.test.cjs'].includes('src/label.cjs'), 'the unfiltered run saw the lazy load');
  } finally {
    if (was.cov !== undefined) process.env.NODE_V8_COVERAGE = was.cov;
    if (was.ctx !== undefined) process.env.NODE_TEST_CONTEXT = was.ctx;
  }
});

test('[39 f2] a break whose own file no recorded test loaded is not sure: that break reruns, the others keep their answer', () => {
  const record = { tests: { 'test/price.test.cjs': ['test/price.test.cjs', 'src/price.cjs'], 'test/label.test.cjs': ['test/label.test.cjs', 'src/label.cjs'] }, shared: [] };
  const lost = scope.affects('src/stock.cjs', ['src/price.cjs'], { record });
  assert.equal(lost.rerun, true, `a break in a file no recorded test loaded was skipped: ${JSON.stringify(lost)}`);
  assert.equal(lost.why, 'not sure: src/stock.cjs was loaded by no recorded test file');
  assert.deepEqual(scope.affects('src/label.cjs', ['src/price.cjs'], { record }), { rerun: false, why: scope.SKIP_WHY });
  assert.deepEqual(scope.affects('src/price.cjs', ['src/price.cjs'], { record }), { rerun: true, why: 'src/price.cjs changed' });
  const items = scope.scopeItems([{ file: 'src/stock.cjs' }, { file: 'src/label.cjs' }], ['src/price.cjs'], { record });
  assert.deepEqual(items.map((a) => a.rerun), [true, false], 'only the doubtful break reruns');
});

test('[39 owner side] a late change reruns only the test files that loaded it: 1 of 3 reruns, 2 are skipped with the reason', async () => {
  const repo = shop();
  const was = { cov: process.env.NODE_V8_COVERAGE, ctx: process.env.NODE_TEST_CONTEXT };
  delete process.env.NODE_V8_COVERAGE; delete process.env.NODE_TEST_CONTEXT;
  try {
    assert.equal((await runCommand({ executable: process.execPath, args: ['--test', ...TESTS], cwd: repo, outputRoot: dir('out'), note: () => {} })).status, 'passed');
  } finally {
    if (was.cov !== undefined) process.env.NODE_V8_COVERAGE = was.cov;
    if (was.ctx !== undefined) process.env.NODE_TEST_CONTEXT = was.ctx;
  }
  fs.writeFileSync(path.join(repo, 'src/price.cjs'), 'module.exports = { price: 1 }; // rounded\n');
  const printed = [];
  assert.equal(await scope.main(['--repo', repo, '--since', 'HEAD'], (l) => printed.push(l)), 0);
  assert.ok(printed.includes('RERUN: tests test/price.test.cjs (test/price.test.cjs loaded src/price.cjs)'), printed.join('\n'));
  assert.ok(printed.includes(`SKIPPED: tests test/label.test.cjs, test/lazy.test.cjs — ${scope.LOADS_SKIP}`), printed.join('\n'));
  assert.deepEqual(scope.affectedTests(repo, 'HEAD'), { tests: [{ file: 'test/price.test.cjs', names: null }], whole: [] });
  // 2026-12-20 (1.6.3 item 4): a test that can read files as text may read the changed one, and no load record shows it.
  // `reads` adds it; the tests that read nothing stay out.
  fs.writeFileSync(path.join(repo, 'src/label.cjs'), `${fs.readFileSync(path.join(repo, 'src/label.cjs'), 'utf8')}\nrequire('node:fs');\n`);
  assert.equal(scope.readsOthers(['src/label.cjs'], (f) => fs.readFileSync(path.join(repo, f), 'utf8')), true);
  assert.equal(scope.readsOthers(['src/price.cjs'], (f) => fs.readFileSync(path.join(repo, f), 'utf8')), false);
  assert.equal(scope.readsOthers(['src/gone.cjs'], (f) => fs.readFileSync(path.join(repo, f), 'utf8')), true, 'a file that cannot be read counts as one');
  gitIn(repo, 'checkout', '-q', '--', 'src/label.cjs');
  // A package may read files by itself (typescript.sys.readFile): only the ones known to read none are trusted.
  for (const [text, want] of [["require('typescript')", true], ["import x from 'some-tool/lib'", true], ["await import('tool')", true], ["import { test } from 'vitest'", false], ["import path from 'node:path';\nimport a from './a.mjs'", false]]) assert.equal(scope.readsOthers(['a'], () => text), want, text);
  const reader = path.join(repo, 'test/label.test.cjs'), was2 = fs.readFileSync(reader, 'utf8');
  fs.writeFileSync(reader, `require('node:fs');\n${was2}`);
  const got = scope.affectedTests(repo, 'HEAD', { reads: true });
  assert.ok(got.tests.some((t) => t.file === 'test/label.test.cjs'), JSON.stringify(got));
  assert.ok(!got.tests.some((t) => t.file === 'test/lazy.test.cjs'), JSON.stringify(got));
});

// ---- Item 31: the suite in the background, and its wait figures ----

// A work folder with a task whose suite is `node --test`: its one test waits for the file `go` (outside the folder).
function suiteTask() {
  const base = dir('suite'), repo = path.join(base, 'repo'), notes = path.join(base, 'notes'), go = path.join(base, 'go');
  fs.mkdirSync(repo); fs.mkdirSync(notes);
  fs.writeFileSync(path.join(repo, 'wait.test.cjs'), `const fs = require('node:fs');\nrequire('node:test')('waits for go', async () => { for (let i = 0; i < 600 && !fs.existsSync(${JSON.stringify(go)}); i++) await new Promise((r) => setTimeout(r, 50)); });\n`);
  gitIn(repo, 'init', '-q'); gitIn(repo, 'config', 'core.autocrlf', 'false'); gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-qm', 'suite');
  notesDir.writeTask(notes, { repo, sides: [], suite: 'node --test' });
  notesDir.setTaskDir(repo, notes);
  return { base, repo, notes, go };
}

test('[31 owner side] the full suite runs in the background while work goes on; the report counts only the time the session waited on it', async () => {
  const t = suiteTask();
  const spec = path.join(t.base, 'suite.json');
  fs.writeFileSync(spec, JSON.stringify({ executable: process.execPath, args: ['--test'], cwd: t.repo, outputRoot: path.join(t.base, 'evidence') }));
  const job = path.join(t.base, 'bsuite.output');
  const fd = fs.openSync(job, 'w');
  const child = spawn(process.execPath, [EVIDENCE, '--spec', spec], { cwd: t.repo, env: noTestRun(), stdio: ['ignore', fd, fd], windowsHide: true });
  fs.closeSync(fd);
  const ended = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  const record = waits.waitFileOf(t.notes);
  try {
    // The suite holds this PC and runs ...
    let rec = null;
    for (let i = 0; i < 600 && !(rec && rec.heldAt); i++) { rec = waits.readWaitRecord(record); if (!(rec && rec.heldAt)) await new Promise((r) => setTimeout(r, 50)); }
    assert.ok(rec && rec.heldAt && rec.doneAt === null, `the suite is running: ${JSON.stringify(rec)}`);
    // ... while the session's work goes on: a look at the job returns at once, and other work is done.
    const look = await waits.waitJob(job, 0, { job: 'suite', repo: t.repo });
    assert.equal(look.code, 3, 'the job still runs: ' + look.lines.join('\n'));
    fs.writeFileSync(path.join(t.notes, 'work.txt'), 'done while the suite ran\n');
    assert.equal(waits.readWaitRecord(record).doneAt, null, 'the work was done before the suite ended');
  } finally { fs.writeFileSync(t.go, 'go'); }
  assert.equal(await ended, 0, fs.readFileSync(job, 'utf8'));
  fs.appendFileSync(job, '\n[exited with code 0]\n');
  const r = await waits.waitJob(job, 5, { job: 'suite', repo: t.repo });
  assert.equal(r.code, 0);
  const rec = waits.readWaitRecord(record);
  assert.equal(rec.ok, true);
  const ran = Date.parse(rec.doneAt) - Date.parse(rec.startedAt);
  assert.ok(waits.suiteWaitedMs(rec) < ran, `waited ${waits.suiteWaitedMs(rec)} ms of a ${ran} ms suite`);
});

test('[31 f8] a finished job saves its time from its own suite record only, never from another job\'s', async () => {
  const t = suiteTask();
  const record = waits.waitFileOf(t.notes);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  const { lastRun, repoKeyOf } = await import('../scripts/wait-status.mjs');
  const key = await repoKeyOf(t.repo);
  const job = path.join(t.base, 'bmine.output'), other = path.join(t.base, 'bother.output');
  fs.writeFileSync(other, 'another suite job\n');
  fs.writeFileSync(job, 'this job\n[exited with code 0]\n');
  const idOf = (f) => { const s = fs.statSync(f, { bigint: true }); return `${s.dev}:${s.ino}`; };
  const rec = (out) => JSON.stringify({ kind: waits.SUITE_WAIT_KIND, runId: 'r', out, spec: 'x', startedAt: '2026-12-16T09:00:00.000Z', heldAt: '2026-12-16T09:00:01.000Z', doneAt: '2026-12-16T09:40:00.000Z', ok: true, exit: 0, waitedFrom: null, waits: [] });
  fs.writeFileSync(record, rec(idOf(other)));
  await waits.waitJob(job, 0, { status: true, job: 'suite', repo: t.repo });
  assert.equal(lastRun(key, 'suite'), null, 'another job\'s 40 minutes were saved as this job\'s time');
  // Its own record: the time is saved, as before.
  const mine = path.join(t.base, 'bmine2.output');
  fs.writeFileSync(mine, 'this job\n[exited with code 0]\n');
  fs.writeFileSync(record, rec(idOf(mine)));
  await waits.waitJob(mine, 0, { status: true, job: 'suite', repo: t.repo });
  assert.equal(lastRun(key, 'suite').ms, 40 * 60 * 1000);
});

// ---- Round 4, review of this change ----

test('[r4 G1] an ssh check main refuses before any ssh (a tracked submodule, output inside the folder) reads no load', async () => {
  const { repo, args } = remoteRepo();
  let asked = 0;
  const count = () => { asked++; return { where: 'there', why: 'x', line: 'pc2 — x' }; };
  const here = { executable: process.execPath, args: ['-e', '0'], cwd: repo };
  const inside = await placeSpec({ executable: 'ssh', args, cwd: repo, outputRoot: path.join(repo, 'out'), here }, { place: count });
  assert.equal(inside.placed, null);
  // A real tracked submodule: a repository of its own in `sub`, added to the work folder as a gitlink.
  const subRepo = path.join(repo, 'sub');
  fs.mkdirSync(subRepo);
  gitIn(subRepo, 'init', '-q'); fs.writeFileSync(path.join(subRepo, 'x.txt'), 'x\n'); gitIn(subRepo, 'add', '-A'); gitIn(subRepo, 'commit', '-qm', 'sub');
  gitIn(repo, 'add', 'sub');
  const sub = await placeSpec({ executable: 'ssh', args, cwd: repo, outputRoot: dir('out'), here }, { place: count });
  assert.equal(sub.placed, null);
  assert.equal(asked, 0, 'the second PC\'s load was read before main\'s own refusal');
  const r = await runCommand({ executable: 'ssh', args, cwd: repo, outputRoot: dir('out'), note: () => {} });
  assert.match(String(r.reason), /Submodule source cannot be bound/, 'main\'s refusal still comes');
});

test('[r4 39] a name filter written with _ or given in NODE_OPTIONS still picks tests', () => {
  assert.equal(scope.picksTests(['--test', '--test_name_pattern=plain']), '--test-name-pattern');
  assert.equal(scope.picksTests(['--test'], { NODE_OPTIONS: '--max-old-space-size=4096 --test-only' }), '--test-only');
  assert.equal(scope.picksTests(['--test', '--test-skip-pattern', 'x'], {}), '--test-skip-pattern');
  assert.equal(scope.picksTests(['--test', 'a.test.mjs'], { NODE_OPTIONS: '--max-old-space-size=4096' }), '');
});

test('[r4 39] a break whose file a child process (no test file) also loaded is not sure: that break only reruns', () => {
  const record = { tests: { 't/x.test.cjs': ['t/x.test.cjs', 'src/x.cjs'], 't/y.test.cjs': ['t/y.test.cjs', 'src/y.cjs'] }, shared: ['src/x.cjs'] };
  assert.deepEqual(scope.affects('src/x.cjs', ['src/y.cjs'], { record }), { rerun: true, why: 'not sure: src/x.cjs was also loaded by a process that ran no test file' });
  assert.deepEqual(scope.affects('src/z.cjs', ['src/y.cjs'], { record: { ...record, tests: { ...record.tests, 't/z.test.cjs': ['src/z.cjs'] } } }), { rerun: false, why: scope.SKIP_WHY });
});

test('[r4 54] the first reading after the deadline is the last: a free PC then takes the run', async () => {
  // 1.6.4 item 3: the first reading has no answer from the second PC (a busy one that answers would take the run at once).
  const reads = [{ answered: false, cpu: null }, { answered: true, cpu: 20 }];
  // One step longer than the limit: the second reading is taken after the deadline (on the fake clock).
  const clock = fakeClock();
  const p = await place.placeRun({ host: 'pc2', say: () => {}, stepMs: LIMIT + 1, clock, there: () => reads.shift(), here: () => 'this PC is busy (CPU 85%)' });
  assert.ok(clock.t > LIMIT, 'the reading came after the deadline');
  assert.equal(p.where, 'there');
  assert.match(p.line, /^pc2 — pc2 is not busy \(CPU 20%\); the first free slot/);
});

test('[r4 54] pre-review: checks that move here wait for room here first, and the record says only where checks really ran', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  const ran = [];
  const remote = { host: 'pc2', repo: '/r/app', node: 'node' };
  const placed = async () => ({ where: 'there', why: 'pc2 is not busy (CPU 25%)', line: 'pc2 — pc2 is not busy (CPU 25%)' });
  // The sync fails and this PC stays full: the build does not run here, and no run is recorded where nothing ran.
  const full = buildRepo();
  let looked = 0;
  const run = (c) => (c.notRun ? Promise.resolve({ ...c, code: 1, out: c.notRun, ms: 0 }) : (ran.push(c.name), Promise.resolve({ ...c, code: 0, out: '', ms: 1 })));
  const r = await preReview({ repo: full, base: 'base', node: process.execPath, remote, noCache: true, run, hold, place: placed,
    sync: () => ({ ok: false, text: 'REMOTE-DOWN: a stand-in' }), waitHere: async () => { looked++; return 'pc2 could not be used, and this PC is busy (CPU 90%), still after 90 min'; } });
  assert.equal(looked, 1, 'this PC\'s room was not checked');
  assert.ok(!ran.some((n) => /^build a/.test(n)), ran.join(', '));
  assert.match(r.text, /build a — NOT RUN/);
  assert.deepEqual((await runTimeOf(full)).map((x) => x.placed), [undefined], 'nothing ran: no place is recorded');
  // The sync passes, the connection is lost (ssh 255), and the build passes here: the record names both.
  const lost = buildRepo();
  ran.length = 0;
  const run255 = (c) => (c.cmd === 'ssh' ? Promise.resolve({ ...c, code: 255, out: '', ms: 1 }) : run(c));
  await preReview({ repo: lost, base: 'base', node: process.execPath, remote, noCache: true, run: run255, hold, waitHere: async () => '',
    sync: () => ({ ok: true, placed: 'pc2 — pc2 is not busy (CPU 25%)' }) });
  assert.ok(ran.includes('build a'), ran.join(', '));
  assert.deepEqual((await runTimeOf(lost)).map((x) => x.placed), ['pc2 — pc2 is not busy (CPU 25%); 1 check(s) ran on this PC — pc2: the connection was lost (ssh exit 255)']);
});

test('[r4 54] with the task\'s full path known, another repository with the same folder name is not counted', () => {
  const timer = path.join(dir('timer'), '2026-12-17T1000-shop');
  fs.mkdirSync(timer);
  const notes = dir('notes');
  const repo = path.join(dir('w'), 'shop');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo }));
  const runs = path.join(process.env.SANAD_STATE_DIR, 'pre-review-runs');
  fs.mkdirSync(runs, { recursive: true });
  const at = Date.parse('2026-12-17T10:05:00Z');
  const rec = (top, ms, placed) => fs.writeFileSync(path.join(runs, `${ms}-${process.pid}.json`), JSON.stringify({ v: 1, top, startedAt: new Date(ms).toISOString(), endedAt: new Date(ms + 60000).toISOString(), ok: true, placed }));
  rec(repo, at, 'this PC — no second PC for this task');
  rec(path.join(dir('other'), 'shop'), at + 1000, 'pc2 — pc2 is not busy (CPU 10%)');
  assert.equal(placedLine(loopStretches(timer, { notes }), { from: at - 60000, to: at + 3600000 }),
    'TASK REPORT: where runs went — 1 × checks before review on this PC — no second PC for this task');
});

test('[r4 31] the live wait line uses another suite job\'s start time never', async () => {
  const t = suiteTask();
  const record = waits.waitFileOf(t.notes);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  const other = path.join(t.base, 'bother.output'), job = path.join(t.base, 'bmine.output');
  fs.writeFileSync(other, 'another suite job\n');
  fs.writeFileSync(job, 'this job runs\n');
  const t0 = Date.parse('2026-12-17T10:00:00.000Z');
  const idOf = (f) => { const s = fs.statSync(f, { bigint: true }); return `${s.dev}:${s.ino}`; };
  fs.writeFileSync(record, JSON.stringify({ kind: waits.SUITE_WAIT_KIND, runId: 'r', out: idOf(other), spec: 'x', startedAt: new Date(t0).toISOString(), heldAt: new Date(t0).toISOString(), doneAt: null, ok: null, exit: null, waitedFrom: null, waits: [] }));
  const c = { t: t0 + 61 * 60000 };
  const r = await waits.waitJob(job, 540, { status: true, job: 'suite', repo: t.repo, now: () => c.t, sleep: async (ms) => { c.t += ms; } });
  assert.match(r.lines[0], /^WAITING: suite \(job bmine\) since 11:01 UTC/, r.lines.join('\n'));
});
