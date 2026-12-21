import './safe-env.mjs';
// Family 54 (owner, 2026-12-16): where a heavy run goes, chosen by the tool itself on every run from measured load.
// The second PC is a fake `ssh` (first on PATH, and named by its path) in the test's own temp folder; it prints the load
// set in load.txt, or ends 255 (no answer) while a file `down` is there. This PC's lock state, free memory and CPU are
// stand-ins too. Nothing reaches a real host, real ssh or a real scheduled task. Temp folders get unique names and stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const { placeRun, busyHere, loadOf, LOAD_LINE, BUSY_HERE } = await import('../scripts/place-run.mjs');
const { lockDir, THIS_PC } = await import('../scripts/test-machine-lock.mjs');
const WINDOWS = process.platform === 'win32';
const tmp = (name) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `v15-fix-place-${name}-`)));

// The fake second PC: bin/ssh(.cmd) prints bin/load.txt, or ends 255 while bin/down exists.
function secondPc(load) {
  const bin = tmp('bin');
  const ssh = path.join(bin, WINDOWS ? 'ssh.cmd' : 'ssh');
  fs.writeFileSync(ssh, WINDOWS
    ? '@echo off\r\nif exist "%~dp0down" exit /b 255\r\ntype "%~dp0load.txt"\r\n'
    : '#!/bin/sh\nd=$(dirname "$0")\n[ -e "$d/down" ] && exit 255\ncat "$d/load.txt"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'load.txt'), load);
  process.env.PATH = bin + path.delimiter + process.env.PATH;
  return { bin, ssh, down: () => fs.writeFileSync(path.join(bin, 'down'), '') };
}
// The Windows answer on Windows (CIM: one percent), the Linux one elsewhere (load average and cores).
const load = (pct) => (WINDOWS ? `${pct}\r\n` : `${(pct / 100 * 4).toFixed(2)} 0.50 0.40 1/300 1234\n4\n`);
const ask = (fake, more = {}) => placeRun({ host: 'pc2', sshArgs: ['-o', 'BatchMode=yes', 'pc2'], windows: WINDOWS, ssh: fake.ssh, cwd: tmp('cwd'), say: () => {}, ...more });
const roomHere = () => '';

test('loadOf: the Linux answer (/proc/loadavg, then the cores) is the 1-minute load over the cores, in percent', () => {
  assert.equal(loadOf('6.40 5.10 4.00 3/812 99812\n8\n', false), 80);
  assert.equal(loadOf('0.52 0.58 0.59 1/389 12345\n8\n', false), 7);
  assert.equal(loadOf('0.52 0.58 0.59 1/389 12345\n', false), null, 'no core count: not read');
  assert.equal(loadOf('cat: /proc/loadavg: No such file\n8\n', false), null);
});

test('loadOf: the macOS answer (sysctl vm.loadavg, then the cores) is read the same way', () => {
  assert.equal(loadOf('{ 1.20 1.45 1.67 }\n4\n', false), 30);
  assert.equal(loadOf('{ 3.80 2.00 1.00 }\n4\n', false), 95);
  assert.equal(loadOf('{ 1.20 1.45 1.67 }\n0\n', false), null, 'zero cores: not read');
  assert.equal(loadOf('{ 1.20 1.45 1.67 }\n4\nmore\n', false), null, 'not exactly the plain answer: not read');
  assert.match(LOAD_LINE.posix, /sysctl -n vm\.loadavg/);
});

test('loadOf: the Windows answer is one whole percent; anything else is not read', () => {
  assert.equal(loadOf('37\r\n', true), 37);
  assert.equal(loadOf('\r\n', true), null);
  assert.equal(loadOf('n/a\r\n', true), null);
});

test('no second PC for this task: this PC, with no question and no ssh', async () => {
  let asked = 0;
  const p = await placeRun({ host: '', there: () => { asked++; return { answered: true, cpu: 0 }; }, here: () => { asked++; return ''; } });
  assert.deepEqual({ where: p.where, line: p.line }, { where: 'here', line: 'this PC — no second PC for this task' });
  assert.equal(asked, 0);
});

test('second PC at 30%: the run goes there', async () => {
  const p = await ask(secondPc(load(30)), { here: () => assert.fail('this PC is not asked when the second PC has room') });
  assert.equal(p.where, 'there');
  assert.equal(p.line, 'pc2 — pc2 is not busy (CPU 30%)');
});

// 2026-12-20 (owner, 1.6.4 item 3): "When pc2 is reachable, no build, package install or test runs on the main PC." A busy
// second PC that answers takes the run beside its other runs; only one that does not answer sends work here. The four
// tests below are changed to that rule (before: a busy second PC sent the run here, or waited).
test('[1.6.4 item 3] second PC at 95%, or at exactly 80%, that answers: the run goes there, never to this PC', async () => {
  const p = await ask(secondPc(load(95)), { here: () => assert.fail('this PC is not asked while the second PC answers'), stepMs: 60000 });
  assert.equal(p.where, 'there');
  assert.equal(p.line, 'pc2 — pc2 is busy (CPU 95%), and it answers, so the run goes there beside the others; nothing heavy runs on this PC while it answers');
  assert.equal((await ask(secondPc(load(80)), { here: roomHere })).where, 'there', '80% is busy, and it answers');
});

test('second PC does not answer (ssh ends 255): this PC at once', async () => {
  const fake = secondPc(load(10));
  fake.down();
  const p = await ask(fake, { here: roomHere });
  assert.equal(p.line, 'this PC — pc2 does not answer; this PC has room');
});

test('second PC answers but its load cannot be read: it counts as not busy, and the reason says it was not read', async () => {
  const p = await ask(secondPc('n/a\n'), { here: () => assert.fail('not asked') });
  assert.equal(p.where, 'there');
  assert.equal(p.why, 'pc2 answers but its load could not be read, so it counts as not busy');
});

test('[1.6.4 item 3] no answer there and this PC busy: the run waits, the wait line names either PC, and the answer names the slot that freed', async () => {
  const fake = secondPc(load(95));
  fake.down();
  const said = [];
  let calls = 0;
  const p = await ask(fake, { say: (l) => said.push(l), stepMs: 20, here: () => (++calls < 3 ? 'this PC is busy (CPU 85%)' : '') });
  assert.deepEqual(said, ['WAITING: pc2 does not answer, and this PC is busy (CPU 85%); the run takes the first free slot on either PC (pc2 or this PC)']);
  assert.equal(p.where, 'here');
  assert.match(p.line, /^this PC — pc2 does not answer; this PC has room; the first free slot, after \d+ s of waiting$/);
  // The second PC answers again first: the run goes there, busy or not.
  const said2 = [];
  let n = 0;
  const q = await placeRun({ host: 'pc2', say: (l) => said2.push(l), stepMs: 20, there: () => (++n < 3 ? { answered: false, cpu: null } : { answered: true, cpu: 90 }), here: () => 'this PC is busy (CPU 85%)' });
  assert.equal(said2.length, 1);
  assert.equal(q.where, 'there');
  assert.match(q.line, /^pc2 — pc2 is busy \(CPU 90%\), and it answers, so the run goes there beside the others/);
});

test('[1.6.4 item 3] this PC at 85% with the second PC not answering: waits; this PC at 40%: runs here', async () => {
  const cwd = tmp('room');
  const cpus = [85, 40];
  const said = [];
  const fake = secondPc(load(95));
  fake.down();
  const p = await ask(fake, { say: (l) => said.push(l), stepMs: 20, here: (o) => busyHere({ ...o, freeMb: 999999, cpu: () => cpus.shift() }) });
  assert.match(said[0], /and this PC is busy \(CPU 85%\);/);
  assert.equal(p.where, 'here');
  assert.equal(busyHere({ cwd, freeMb: 999999, cpu: () => 40 }), '');
  assert.equal(busyHere({ cwd, freeMb: 999999, cpu: () => BUSY_HERE }), `this PC is busy (CPU ${BUSY_HERE}%)`);
});

test('[1.6.4 item 3] this PC whose load cannot be read, with the second PC not answering: waits, and the line says this PC\'s load could not be read', async () => {
  const said = [];
  const cpus = [null, 10];
  const fake = secondPc(load(95));
  fake.down();
  const p = await ask(fake, { say: (l) => said.push(l), stepMs: 20, here: (o) => busyHere({ ...o, freeMb: 999999, cpu: () => cpus.shift() }) });
  assert.equal(said[0], 'WAITING: pc2 does not answer, and this PC\'s load could not be read, so it counts as busy; the run takes the first free slot on either PC (pc2 or this PC)');
  assert.equal(p.where, 'here');
});

test('this PC under the free-memory floor, or held by another heavy run, has no room', async () => {
  const cwd = tmp('mem');
  assert.match(busyHere({ cwd, freeMb: 100, cpu: () => 1 }), /^this PC has 100 MB free, under the \d+ MB floor$/);
  // Another run holds this PC: a live process the test started, with its lock file just written.
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
  try {
    fs.mkdirSync(lockDir(THIS_PC), { recursive: true });
    fs.writeFileSync(path.join(lockDir(THIS_PC), `check-${child.pid}.json`), JSON.stringify({ pid: child.pid, side: 'check', tool: 'evidence', at: Date.now() }));
    assert.equal(busyHere({ cwd, freeMb: 999999, cpu: () => 1 }), `this PC is held by evidence (pid ${child.pid})`);
  } finally { child.kill(); fs.unlinkSync(path.join(lockDir(THIS_PC), `check-${child.pid}.json`)); }
});

test('the report: one line of where the runs went and why, read from the runs\' own records only', async () => {
  const { loopStretches, placedLine } = await import('../scripts/sanad-timer.mjs');
  const notes = tmp('notes');
  const put = (name, rec) => { fs.mkdirSync(path.join(notes, 'evidence', name), { recursive: true }); fs.writeFileSync(path.join(notes, 'evidence', name, 'metadata.json'), JSON.stringify(rec)); };
  put('check-a', { startedAt: '2026-12-16T10:00:00Z', completedAt: '2026-12-16T10:05:00Z', placed: 'pc2 — pc2 is not busy (CPU 30%)' });
  put('check-b', { startedAt: '2026-12-16T10:06:00Z', completedAt: '2026-12-16T10:07:00Z', placed: 'this PC — pc2 is busy (CPU 95%); this PC has room' });
  put('check-c', { startedAt: '2026-12-16T10:08:00Z', completedAt: '2026-12-16T10:09:00Z', placed: 'pc2 — pc2 is not busy (CPU 30%)' });
  put('check-d', { startedAt: '2026-12-16T10:10:00Z', completedAt: '2026-12-16T10:11:00Z' });
  assert.equal(placedLine(loopStretches(tmp('timer'), { notes })),
    'TASK REPORT: where runs went — 2 × tests on pc2 — pc2 is not busy (CPU 30%); 1 × tests on this PC — pc2 is busy (CPU 95%); this PC has room');
  assert.equal(placedLine([]), '');
});

test('the run\'s own receipt keeps the placement line (evidence.mjs), and a check with no second PC says so', async () => {
  const { runCommand, placeSpec } = await import('../scripts/evidence.mjs');
  const repo = tmp('repo'), out = tmp('out');
  const git = (...a) => execFileSync('git', a, { cwd: repo, windowsHide: true, stdio: 'ignore' });
  git('init', '-q'); fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); git('add', '-A'); git('commit', '-qm', 'a');
  const spec = { executable: process.execPath, args: ['-e', '0'], cwd: repo, outputRoot: out };
  const chosen = await placeSpec(spec);
  assert.equal(chosen.placed, 'this PC — no second PC for this task');
  const r = await runCommand({ ...spec, placed: chosen.placed, note: () => {} });
  assert.equal(r.status, 'passed');
  const rec = JSON.parse(fs.readFileSync(path.join(r.runDir, 'metadata.json'), 'utf8'));
  assert.equal(rec.placed, 'this PC — no second PC for this task');
});

// Step (4): the run time of the checks before review (pre-review-cache.mjs rememberRunTime) keeps the line too.
test('the run time of the checks before review keeps the placement line', async () => {
  const state = tmp('state');
  const { rememberRunTime, runTimesDir } = await import('../scripts/pre-review-cache.mjs');
  const saved = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = state;
  try {
    rememberRunTime('/repo', new Date(Date.now() - 60000), true, new Date(), 'this PC — pc2 does not answer; this PC has room');
    const [t] = fs.readdirSync(runTimesDir()).map((n) => JSON.parse(fs.readFileSync(path.join(runTimesDir(), n), 'utf8')));
    assert.equal(t.placed, 'this PC — pc2 does not answer; this PC has room');
  } finally { process.env.SANAD_STATE_DIR = saved; }
});
