import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';
import { readRecord } from '../scripts/proof-record.mjs';

// 2026-11-15 (role-sync task), two proof time losses:
// 1. One break kept a lock held, so its run waited the full 15 minutes while its peers had each finished in about
//    4. A red run still going at twice the slowest finished red run (never under a fifth of the limit) is stuck now.
const script = process.env.RED_PROOF_TEST_SCRIPT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'red-proof-stuck-db-'));
const repos = [];
test.after(() => {
  for (const repo of repos) spawnSync(process.execPath, [script, '--repo', repo, '--drop-copies'], { windowsHide: true, env: env() });
  fs.rmSync(root, { recursive: true, force: true });
});
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
const state = fs.mkdtempSync(path.join(root, 'state-'));
function env(extra = {}) { return { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, ...extra }; }
const run = (args, extra = {}) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, timeout: 240000, env: env(extra) });

let n = 0;
// Three rules, one test each. Breaking r1 or r2 fails its test at once; breaking r3 hangs, with a child process.
function fixture() {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(repo);
  repos.push(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, env: env() }).trim();
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  for (const r of ['r1', 'r2', 'r3']) fs.writeFileSync(path.join(repo, r + '.cjs'), 'module.exports = { on: true };\n');
  git('add', '.'); git('commit', '-qm', 'rules');
  const pidFile = path.join(root, `hang${n}.pid`);
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src/a.test.cjs'), "describe('rules', () => {\n  it('rule one holds', () => {});\n  it('rule two holds', () => {});\n  it('rule three holds', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    'const fails = [];',
    'if (!require("./r1.cjs").on) fails.push(" FAIL  src/a.test.cjs > rules > rule one holds", "AssertionError: expected false to be true");',
    'if (!require("./r2.cjs").on) fails.push(" FAIL  src/a.test.cjs > rules > rule two holds", "AssertionError: expected false to be true");',
    'if (!require("./r3.cjs").on) {',
    '  const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
    `  require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
    '  setInterval(() => {}, 1000);',
    '} else if (fails.length) { console.log(fails.join(String.fromCharCode(10))); process.exit(1); }', ''].join('\n'));
  const breaks = path.join(root, `breaks${n}.json`);
  fs.writeFileSync(breaks, JSON.stringify(['one', 'two', 'three'].map((w, i) => ({ name: `rule ${w} off`, file: `r${i + 1}.cjs`, find: 'on: true', put: 'on: false', mustFail: [`rule ${w} holds`] }))));
  return { repo, git, breaks, pidFile };
}
function gone(pid) {
  for (let i = 0; i < 30; i++) {
    try { process.kill(pid, 0); } catch { return true; }
    execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 100)']);
  }
  return false;
}

test('a red run still going at twice the slowest finished red run is stopped as stuck, long before the time limit', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const { repo, breaks, pidFile } = fixture();
  const rule = fs.readFileSync(path.join(repo, 'r3.cjs'));
  // Limit 60 s: its fifth (12 s) is the floor while the two other breaks finish in under 6 s (on a busy machine
  // they take longer, and the stuck point moves up with them).
  // 2026-12-23 (owner, 1.6.5 item 2 (b)): others ran beside it, so it runs once more, alone, before any verdict. Alone there is
  // nothing to compare it with: only the time limit ends it there, and that is the TIMEOUT.
  const r = run(['--repo', repo, '--base', 'HEAD', '--breaks', breaks, '--then-green', '--parallel', '4', '--timeout-min', '1', '--', process.execPath, 'check.cjs']);
  assert.equal(r.status, 5, r.stdout + r.stderr);
  const at = /ran break rule three off: stopped as stuck \(twice the slowest finished run: (\d+) s\) \((\d+) s\)/.exec(r.stdout);
  assert.ok(at, r.stdout);
  assert.ok(Number(at[1]) >= 12 && Number(at[1]) < 60, 'never under the floor, always under the limit: ' + at[1]);
  const took = Number(at[2]) * 1000;
  assert.ok(took < 55000, `stopped as stuck, before the 60 s limit: TIME LIMIT: ${took} ms > 55000 ms`);
  assert.match(r.stdout, /RED-PROOF: 1 run\(s\) did not finish while others ran beside them; running it again, 1 at a time, before any verdict/);
  assert.match(r.stdout, /RED-PROOF: TIMEOUT ✗ — break rule three off ran past 1 min; it and every process it started were stopped/);
  assert.match(r.stdout, /BREAK ✓ rule one off/);
  assert.match(r.stdout, /BREAK ✓ rule two off/);
  assert.match(r.stdout, /RED-PROOF: NOT PROVED ✗ — 1 run\(s\) did not finish within 1 min, so nothing is proved/);
  assert.ok(gone(Number(fs.readFileSync(pidFile, 'utf8'))), 'the process the stuck run started is stopped too');
  assert.deepEqual(fs.readFileSync(path.join(repo, 'r3.cjs')), rule, 'files restored');
});

test('without two finished red runs there is no stuck stop: only the time limit stops a hang', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const { repo, breaks } = fixture();
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'rule three off', file: 'r3.cjs', find: 'on: true', put: 'on: false', mustFail: ['rule three holds'] },
    { name: 'rule one off', file: 'r1.cjs', find: 'on: true', put: 'on: false', mustFail: ['rule one holds'] }]));
  const r = run(['--repo', repo, '--base', 'HEAD', '--breaks', breaks, '--then-green', '--parallel', '3', '--timeout-min', '0.15', '--', process.execPath, 'check.cjs']);
  assert.equal(r.status, 5, r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: TIMEOUT ✗ — break rule three off ran past 0\.15 min/);
  assert.doesNotMatch(r.stdout, /stuck/);
});

// A home folder with stand-in remote scripts: the preflight and the sync each note their call, then answer.
// 2026-12-10 (plugin PR): red-proof.mjs runs the plugin's own scripts; SANAD_REMOTE_DIR (atHome) names the stand-ins.
function fakeHome(preflight, sync = 'echo "FAILED: stand-in sync, the test stops here"\nexit 1') {
  const home = fs.mkdtempSync(path.join(root, 'home-'));
  const dir = path.join(home, 'remote');
  fs.mkdirSync(dir, { recursive: true });
  const calls = path.join(home, 'calls.txt');
  const note = (name) => `echo "${name} $*" >> '${calls.replace(/\\/g, '/')}'`;
  fs.writeFileSync(path.join(dir, 'remote-preflight.sh'), `#!/usr/bin/env bash\n${note('preflight')}\n${preflight}\n`);
  fs.writeFileSync(path.join(dir, 'remote-sync.sh'), `#!/usr/bin/env bash\n${note('sync')}\n${sync}\n`);
  return { home, calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split(/\r?\n/).map((l) => l.trim()) : []) };
}
function remoteFixture() {
  const f = fixture();
  for (const [k, v] of [['sanad.remoteHost', 'pc-test'], ['sanad.remoteRepo', 'C:/r/repo'], ['sanad.remoteDbContainer', 'eq-mysql']]) f.git('config', k, v);
  // 2026-12-11 (owner, PR 1 item 3): the proof goes to the test machine only when the owner asked for it in the task.
  askSecondPc(f.repo, { state, merged: true });
  return f;
}
const dotnet = ['--', 'dotnet', 'test', 'A.Tests/A.Tests.csproj'];
// The test machine's PATH over ssh (2026-11-15: release 6 failed there): the WSL launcher in System32 is the first
// `bash`. The scripts must still run, through Git's own bash. Windows names the variable Path or PATH.
function wslFirst() {
  if (process.platform !== 'win32') return {};
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return { [key]: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') + path.delimiter + process.env[key] };
}
const atHome = (home) => ({ HOME: home, USERPROFILE: home, SANAD_REMOTE_DIR: path.join(home, 'remote'), ...wslFirst() });

// 2026-11-20: skipped tests passed before Docker was ready. Run the real worker with a fake runner and fake SSH.
// 2026-12-16 (Codex review PR 113 round 2, families 16/17): the check holds what it starts for the proof's own minutes
// (--hold); its exit code alone says ready. A green run while the database still starts counts only by dotnet test's own
// TRX report (every report: executed = passed = total), never by its printed lines; else the proof waits for the database
// and runs green again. A proof whose check does not end with exit 0 is ENVIRONMENT ✗ (exit 6), also after a trusted green.
const transport = path.join(root, 'fake-transport.mjs');
fs.writeFileSync(transport, `
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
const spawn = cp.spawn, spawnSync = cp.spawnSync;
const scenario = process.env.PROOF_SCENARIO;
const events = process.env.PROOF_EVENTS;
const note = line => fs.appendFileSync(events, line + '\\n');
const isPreflight = (args) => args.some(a => a.includes('remote-preflight.sh'));
let db, plan, log;
const fake = () => Object.assign(new EventEmitter(), {
  stdout: new PassThrough(), stderr: new PassThrough(), kill() {}, done: false,
  finish(status, text) { if (this.done) return; this.done = true; this.stdout.end(text + '\\n'); this.stderr.end(); this.emit('exit', status); this.emit('close', status); }
});
// The check's exit: 0 ready; 6 not ready. Its printed line is never read (it says READY even when it fails).
const dbEnd = (status) => { if (!db || db.done) return; note(status === 0 ? 'database ready' : 'database down'); db.finish(status, 'READY pc-test db eq-mysql healthy'); };
const DOWN = ['only-skipped-down'];
const trx = (args, counters) => {
  const at = args.indexOf('--results-directory');
  if (at < 0 || !counters) return;
  fs.writeFileSync(path.join(args[at + 1], 'green_net8.0.trx'), '<TestRun><ResultSummary outcome="Completed"><Counters ' + counters + ' failed="0" /></ResultSummary></TestRun>');
};
cp.spawnSync = (file, args, opts) => {
  if (args.some(a => a.includes('remote-sync.sh'))) {
    note('sync');
    const id = ref => spawnSync('git', ['rev-parse', ref], { ...opts, encoding: 'utf8' }).stdout.trim();
    const where = process.env.PROOF_SYNC_FOLDER ? ':' + process.env.PROOF_SYNC_FOLDER : '';
    return { status: 0, stdout: 'SYNCED pc-test' + where + ' ' + id('HEAD') + ' tree ' + id('HEAD^{tree}') };
  }
  if (file === 'scp' && args[args.length - 2].includes('/proof-')) return { status: 0 };
  if (file === 'scp') {
    const name = args.find(arg => /^plan-.*\\.json$/.test(arg));
    plan = path.join(opts.cwd, name);
    log = path.join(opts.cwd, name.replace(/^plan-/, 'proof-').replace(/\\.json$/, '.log'));
  }
  if (file === 'ssh' || file === 'scp') return { status: 0 };
  return spawnSync(file, args, opts);
};
// 2026-12-17 (CI on PR 115): on Windows a run starts in its job box (win-job.mjs), which starts the command it was given
// (SANAD_JOB_FILE, found as Node finds it, and SANAD_JOB_ARGS). This stands in for that command, so it reads it there.
const { lineWords } = await import(pathToFileURL(path.join(path.dirname(process.env.PROOF_SCRIPT), 'win-command.mjs')).href);
const boxed = (opts) => opts && opts.env && opts.env.SANAD_JOB_FILE;
cp.spawn = (file, args, opts) => {
  const asked = [file, args, opts];
  if (boxed(opts)) {
    file = path.basename(opts.env.SANAD_JOB_FILE).replace(/\\.exe$/i, ''); args = lineWords(opts.env.SANAD_JOB_ARGS);
    opts = { ...opts, env: Object.fromEntries(Object.entries(opts.env).filter(([name]) => !/^SANAD_JOB_/.test(name))) };
  }
  if (isPreflight(args)) { note('preflight ' + args.slice(args.findIndex(a => a.includes('remote-preflight.sh')) + 1).join(' ')); db = fake(); return db; }
  if (file === 'dotnet') {
    const test = fake();
    setImmediate(() => {
      if (args.includes('--list-tests')) { note('compile'); test.finish(0, 'The following Tests are available:'); return; }
      const on = index => fs.readFileSync(path.join(opts.cwd, 'r' + index + '.cjs'), 'utf8').includes('true');
      if (!on(1) || !on(2)) {
        note(on(1) ? 'old' : 'break');
        if (scenario === 'break-survives' || scenario === 'ready-skip-new-survives') { test.finish(0, 'Passed! - Passed: 1, Skipped: 0, Total: 1'); return; }
        const reason = scenario === 'break-db-down' ? 'MySqlException: Unable to connect to any of the specified MySQL hosts' : 'AssertionError: expected true';
        test.finish(1, ' FAIL  src/a.test.cjs > rules > rule one holds\\n' + reason);
        return;
      }
      const readyNow = fs.readFileSync(events, 'utf8').includes('database ready');
      note(readyNow ? 'green ready' : 'green pending');
      if (scenario === 'code-failure') { test.finish(1, ' FAIL  src/a.test.cjs > rules > rule one holds\\nAssertionError: expected true'); return; }
      // 2026-12-21 (third Codex read of PR 118): a green run that names the tests it passed, this command's own only.
      // 2026-12-21 (last Codex read): a skipped test of this command whose name holds another side's test title.
      if (scenario === 'ready-skip-other') { test.finish(0, '  Skipped Checks_that_rule one holds_in_db [1 ms]\\nok 1 - Keeps_the_draft\\nPassed! - Failed: 0, Passed: 1, Skipped: 1, Total: 2'); return; }
      if (scenario === 'ready-named') { test.finish(0, 'ok 1 - Keeps_the_draft\\nPassed! - Failed: 0, Passed: 1, Skipped: 0, Total: 1'); return; }
      // 2026-12-21 (last Codex read of PR 118): this command skips its own new test (how.ownTest); the .cjs tests are another side's.
      if (scenario === 'ready-skip-new' || scenario === 'ready-skip-new-survives') { test.finish(0,'  Skipped Keeps_the_draft [1 ms]\\nPassed! - Failed: 0, Passed: 2, Skipped: 1, Total: 3'); return; }
      // Every green prints "Skipped: 0": only the TRX report it wrote may count.
      if (!readyNow) {
        if (scenario.startsWith('zero-skips')) trx(args, 'total="1" executed="1" passed="1"');
        if (scenario.startsWith('only-skipped') || scenario === 'printed-zero') trx(args, 'total="2" executed="1" passed="1"');
      }
      test.finish(0, 'Passed! - Failed: 0, Passed: 1, Skipped: 0, Total: 1');
    });
    return test;
  }
  if (file !== 'ssh') return spawn(...asked);
  note(process.env.PROOF_SYNC_FOLDER ? 'remote ' + args[args.length - 1] : 'remote');
  if (scenario.startsWith('ready')) dbEnd(0);
  if (DOWN.includes(scenario)) dbEnd(6);
  const session = spawn(process.execPath, [process.env.PROOF_SCRIPT, '--repo', process.env.PROOF_REPO, '--local',
    '--plan', plan, '--parallel', process.env.PROOF_PARALLEL, '--log', log, '--', 'dotnet', 'test', 'A.Tests/A.Tests.csproj'], opts);
  let stdout = '';
  session.stdout.on('data', chunk => {
    stdout += chunk;
    if (!stdout.includes('RED-PROOF-DB-WAIT:')) return;
    stdout = '';
    setImmediate(() => dbEnd(0));
  });
  // Nobody asked: the check ends when the session does (late-down: it failed its hold after a trusted green).
  session.on('close', () => dbEnd(scenario === 'zero-skips-late-down' ? 6 : 0));
  // Round 3 (Codex fred red-proof:2635): the green run's skip receipt is lost on the way.
  if (scenario === 'ready-no-greenskip') {
    const out = new PassThrough();
    let rest = '';
    const pass = (l) => { if (!l.startsWith('RED-PROOF-GREENSKIP:')) out.write(l + '\\n'); };
    session.stdout.on('data', (d) => { const parts = (rest + d).split('\\n'); rest = parts.pop(); parts.forEach(pass); });
    session.stdout.on('end', () => { if (rest) pass(rest); out.end(); });
    session.stdout = out;
  }
  return session;
};
syncBuiltinESMExports();
`);
// 2026-12-22 (third review of 1.6.5): the transport above answers for ssh and scp, but a proof in a test run now also asks which
// programs it would start: two empty stand-ins come first on PATH, never this PC's own.
const standInFirst = (() => {
  const bin = path.join(root, 'stand-in-bin'), key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  fs.mkdirSync(bin);
  for (const name of ['ssh', 'scp']) fs.writeFileSync(path.join(bin, name + (process.platform === 'win32' ? '.exe' : '')), '', { mode: 0o755 });
  return { [key]: bin + path.delimiter + process.env[key] };
})();
// `how`: { breaks: false } runs the proof with no break plan; { newTests: true } takes the base before the tests commit,
// so the three tests are new; `more` adds options.
function fakeProof(scenario, parallel = 2, green = true, extra = {}, how = {}) {
  const { repo, git, breaks } = remoteFixture();
  fs.writeFileSync(breaks, JSON.stringify(JSON.parse(fs.readFileSync(breaks, 'utf8')).slice(0, 1)));
  const before = git('rev-parse', 'HEAD');
  // how.ownTest: a new test this dotnet command runs; the fixture's own (.cjs) are another side's.
  if (how.ownTest) { fs.mkdirSync(path.join(repo, 'A.Tests'), { recursive: true }); fs.writeFileSync(path.join(repo, 'A.Tests', 'BTests.cs'), 'namespace A;\npublic class BTests\n{\n    [Fact]\n    public void Keeps_the_draft()\n    {\n        Assert.True(true);\n    }\n}\n'); }
  git('add', '.'); git('commit', '-qm', 'tests');
  fs.writeFileSync(path.join(repo, 'r2.cjs'), 'module.exports = { on: false };\n');
  git('add', 'r2.cjs'); git('commit', '-qm', 'buggy old code');
  const old = git('rev-parse', 'HEAD');
  git('revert', '--no-edit', old);
  // how.dirty: a file the sync does not send, so the tree here is not the tree the sync names.
  if (how.dirty) fs.writeFileSync(path.join(repo, 'not-sent.txt'), 'edit\n');
  const log = path.join(root, scenario + '.log');
  const events = path.join(root, path.basename(repo) + '.events');
  fs.writeFileSync(events, '');
  const result = run(['--repo', repo, '--base', how.newTests ? before : 'HEAD', '--old', old, '--files', 'r2.cjs', ...(how.breaks === false ? [] : ['--breaks', breaks]),
    ...(green ? ['--then-green'] : []), ...(how.more || []), '--log', log, ...dotnet], {
    // 2026-12-22 (1.6.5): a test's load reading never starts the real ssh, so the stand-in PC says here that it is idle.
    NODE_OPTIONS: '--import=' + pathToFileURL(transport).href, SANAD_TEST_LOAD_THERE: '0',
    PROOF_SCENARIO: scenario, PROOF_SCRIPT: script, PROOF_REPO: repo, PROOF_EVENTS: events, PROOF_PARALLEL: String(parallel), ...standInFirst, ...extra,
  });
  return { ...result, repo, log: fs.readFileSync(log, 'utf8'), events: fs.readFileSync(events, 'utf8').trim().split('\n').filter(Boolean) };
}
// The proof record the tool wrote: under this file's state folder (env()), not this process's own.
// Round 3: read through it, as readRecord alone read another folder and found nothing.
function recordOf(repo) {
  const own = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = state;
  try { return readRecord(repo); } finally { process.env.SANAD_STATE_DIR = own; }
}
const lastLineOf = (r) => r.stdout.trim().split(/\r?\n/).filter((l) => /^RED-PROOF: /.test(l)).pop() || '';

test('green proves while the database still starts, by its TRX report alone; the check holds for the proof\'s own minutes', () => {
  for (const parallel of [2, 1]) {
    const r = fakeProof('zero-skips', parallel);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.events[0], /^preflight --db --hold [1-9]\d*$/, r.events.join(', '));
    assert.ok(r.events.indexOf('compile') < r.events.indexOf('green pending'), r.events.join(', '));
    assert.equal(r.events.includes('green ready'), false, 'green ran once, before the database was ready');
    assert.deepEqual(r.events.filter(e => e === 'old' || e === 'break').sort(), ['break', 'old']);
    assert.ok(r.events.indexOf('database ready') > r.events.indexOf('break'), 'the proof did not wait for the database');
    assert.match(lastLineOf(r), /^RED-PROOF: PROVED ✓/);
  }
});

test('a skip in the TRX report, or no report, waits for the database and runs green again; "Skipped: 0" printed is not read', () => {
  for (const scenario of ['only-skipped', 'no-report']) {
    const r = fakeProof(scenario);
    assert.equal(r.status, 0, scenario + ': ' + r.stdout + r.stderr);
    assert.deepEqual(r.events.filter(e => /^(green|database)/.test(e)), ['green pending', 'database ready', 'green ready'], scenario);
    assert.ok(r.events.indexOf('green ready') < Math.min(r.events.indexOf('old'), r.events.indexOf('break')), scenario);
    assert.match(r.stdout, /RED-PROOF: PROVED ✓/);
  }
});

test('a database that stays down while green is not trusted: ENVIRONMENT ✗, no red run', () => {
  const r = fakeProof('only-skipped-down');
  assert.equal(r.status, 6, r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: ENVIRONMENT ✗ — the database on the test machine was not ready \(its check ended with exit 6\)/);
  assert.doesNotMatch(r.stdout, /RED-PROOF-DB-/);
  assert.match(r.log, /RED-PROOF: ENVIRONMENT ✗/);
  assert.ok(!r.events.includes('old') && !r.events.includes('break'));
});

test('a check that fails after a trusted green still makes the proof ENVIRONMENT ✗: nothing is proved or recorded', () => {
  const r = fakeProof('zero-skips-late-down');
  assert.equal(r.status, 6, r.stdout + r.stderr);
  assert.match(lastLineOf(r), /^RED-PROOF: ENVIRONMENT ✗ — the database on the test machine was not ready/);
  // Round 3 (hand-over F7, red-proof): the test machine's own early "PROVED ✓" line is never shown before the late
  // ENVIRONMENT ✗, in the output or in the log.
  assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED ✓/);
  assert.doesNotMatch(r.log, /RED-PROOF: PROVED ✓/);
  assert.equal(Object.values(recordOf(r.repo)?.entries || {}).some((e) => e.ok === true), false, 'no passing proof entry');
});

test('a code failure after the database becomes ready stays a code failure', () => {
  const r = fakeProof('code-failure');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(r.events.filter(e => /^(green|database ready|old|break)/.test(e)), ['green pending', 'database ready', 'green ready']);
  assert.match(r.stdout, /RED-PROOF: NOT PROVED ✗ — the fixed tree fails/);
  assert.doesNotMatch(r.stdout, /RED-PROOF: ENVIRONMENT/);
});

test('a database ready before green keeps the existing judgment', () => {
  const r = fakeProof('ready-first');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.events.filter(e => e.startsWith('green')), ['green ready']);
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/);
});

test('after trusted green, code survival and database failures keep their own verdicts', () => {
  const survived = fakeProof('break-survives');
  assert.equal(survived.status, 1, survived.stdout + survived.stderr);
  assert.match(survived.stdout, /BREAK ✗ rule one off/);
  const down = fakeProof('break-db-down');
  assert.equal(down.status, 6, down.stdout + down.stderr);
  assert.match(down.stdout, /RED-PROOF: ENVIRONMENT ✗/);
  assert.doesNotMatch(down.stdout, /BREAK ✓|RED-PROOF: PROVED/);
});


test('a proof without green waits before it starts the old and break runs', () => {
  const r = fakeProof('no-green', 1, false);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.events.map(e => e.replace(/^preflight .*/, 'preflight')), ['preflight', 'sync', 'remote', 'compile', 'database ready', 'old', 'break']);
});

// 2026-12-06 (owner: "if the other PC does not answer, the work runs here as today, with one line that says so"): it
// stopped with REMOTE-DOWN (exit 4) and "ask the user"; the same proof now runs on this PC.
test('a test machine that does not answer at the sync: the proof runs on this PC, and one line says so', () => {
  const { repo, breaks } = remoteFixture();
  fs.writeFileSync(breaks, JSON.stringify(JSON.parse(fs.readFileSync(breaks, 'utf8')).slice(0, 1)));
  const message = 'echo "REMOTE-DOWN: pc-test does not answer"\nexit 4';
  const down = fakeHome(message, message);
  const d = run(['--repo', repo, '--base', 'HEAD', '--breaks', breaks, '--', process.execPath, 'check.cjs'], atHome(down.home));
  assert.equal(d.status, 0, d.stdout + d.stderr);
  assert.match(d.stdout, /^RED-PROOF: HERE — pc-test does not answer, so this proof runs on this PC$/m);
  assert.match(d.stdout, /BREAK ✓ rule one off/);
  assert.doesNotMatch(d.stdout, /RED-PROOF: on pc-test|Ask the user/);
  assert.ok(down.calls().some((l) => l.startsWith('sync')), 'the proof asked the machine first');
});

// 2026-12-06 (part 2, the installer's own end-to-end run): a new proof with a sync of before. That sync put the code in
// the clone, and the proof looked for it in the task folder: "the synced commit is not on this machine".
test('the proof runs in the folder the sync names: the clone for a sync of before, the task folder for a new one', () => {
  const old = fakeProof('ready', 1, true, { PROOF_SYNC_FOLDER: 'C:/r/repo' });
  const sent = old.events.find((e) => e.startsWith('remote '));
  assert.ok(sent, old.events.join('\n'));
  assert.match(sent, / --repo C:\/r\/repo --local /);
  assert.match(sent, / --cwd C:\/r\/repo /);
  const task = fakeProof('ready', 1, true, { PROOF_SYNC_FOLDER: 'C:/r/repo-sanad-main-abc123' });
  assert.match(task.events.find((e) => e.startsWith('remote ')), / --repo C:\/r\/repo-sanad-main-abc123 --local /);
});

test('no database check for a page proof, a warm-up, or a repository with no database container set', () => {
  const { repo, git, breaks } = remoteFixture();
  const h = fakeHome('echo "DB-DOWN never asked"\nexit 7');
  const page = run(['--repo', repo, '--base', 'HEAD', '--breaks', breaks, '--', 'node', 'node_modules/vitest/vitest.mjs', 'run', 'a.test.ts'], atHome(h.home));
  assert.equal(page.status, 2, page.stdout + page.stderr);
  const warm = run(['--repo', repo, '--warm', ...dotnet], atHome(h.home));
  assert.equal(warm.status, 2, warm.stdout + warm.stderr);
  git('config', '--unset', 'sanad.remoteDbContainer');
  const none = run(['--repo', repo, '--base', 'HEAD', '--breaks', breaks, ...dotnet], atHome(h.home));
  assert.equal(none.status, 2, none.stdout + none.stderr);
  assert.deepEqual(h.calls(), ['sync', 'sync', 'sync'], 'each went straight to the sync');
});

// Round 4 (r4-preflight, the DB-start overlap): the sync of a proof that watches the database itself tells the preflight so
// (SANAD_DB_WATCHED=1), so a database still starting is taken at once and green overlaps its start; any other proof's sync
// does not.
test('[r4 DB watched] the sync of a proof that watches the database passes SANAD_DB_WATCHED=1; a page proof\'s does not', () => {
  const { repo, breaks } = remoteFixture();
  const h = fakeHome('exit 0', 'echo "watched=${SANAD_DB_WATCHED-unset}" >> "$(dirname "$0")/../calls.txt"\necho "FAILED: stand-in sync, the test stops here"\nexit 1');
  const db = run(['--repo', repo, '--base', 'HEAD', '--breaks', breaks, ...dotnet], atHome(h.home));
  assert.equal(db.status, 2, db.stdout + db.stderr);
  const page = run(['--repo', repo, '--base', 'HEAD', '--breaks', breaks, '--', 'node', 'node_modules/vitest/vitest.mjs', 'run', 'a.test.ts'], atHome(h.home));
  assert.equal(page.status, 2, page.stdout + page.stderr);
  const seen = h.calls().filter((l) => l.startsWith('watched='));
  assert.equal(seen.length, 2, h.calls().join('\n'));
  assert.equal(seen[0], 'watched=1');
  assert.notEqual(seen[1], 'watched=1');
});

// ---- Round 3 (Codex review PR 113, "check fred", family 7 and 8): the test machine's receipts ----
const resultOf = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

test('[fred family 8, red-proof:2681] an ordinary proof on the test machine (old code and green, no break plan) passes its round receipt', () => {
  const result = path.join(root, 'ordinary-result.json');
  const r = fakeProof('ready-ordinary', 2, true, {}, { breaks: false, more: ['--result', result] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: RED ✓/);
  assert.equal(resultOf(result)?.passed, true, JSON.stringify(resultOf(result)));
});

// Round 4 (Codex, red-proof:2855): the tree here is not the one the sync sent (proof.why): the ordinary proof keeps no
// passing receipt, whatever the test machine printed.
test('[r4 F9, red-proof:2855] an ordinary proof whose tree here is not the tree the sync sent does not pass its round receipt', () => {
  const result = path.join(root, 'ordinary-mismatch-result.json');
  const r = fakeProof('ready-ordinary-mismatch', 2, true, {}, { breaks: false, dirty: true, more: ['--result', result] });
  // 2026-12-20 (1.6.4 item 2): such a proof stops before anything runs there.
  assert.match(r.stdout, /the copy on \S+ is not this code/, r.stdout + r.stderr);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.notEqual(resultOf(result)?.passed, true, JSON.stringify(resultOf(result)));
  // Round 4 (Codex, red-proof:2883): its run record keeps no passing green for the tree here (the tree it tested is another).
  const runs = path.join(state, 'proof', 'runs');
  const rec = fs.readdirSync(runs).map((f) => JSON.parse(fs.readFileSync(path.join(runs, f), 'utf8'))).find((x) => x.argv.includes(result));
  assert.ok(rec, 'the run record of this proof');
  assert.equal(rec.green === 'passed' && rec.treeStart === rec.treeEnd, false, JSON.stringify(rec));
});

// Round 4 (Codex, red-proof:2741): the green fact saved as the test machine's green line came keeps the new tests that green
// skipped, also when the proof then fails (a break survives): a later old-code run of this run id cannot credit them.
test('[r4c 2741] a failed remote proof keeps the skip list on the green fact it saved early', () => {
  // 2026-12-21 (last Codex read of PR 118): the skipped test is this dotnet command's own (ownTest); another side's is not judged.
  const r = fakeProof('ready-skip-new-survives', 2, true, {}, { newTests: true, ownTest: true });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const facts = Object.values(recordOf(r.repo)?.runs || {}).flatMap((trees) => Object.values(trees)).filter((e) => e.green === true);
  assert.equal(facts.length, 1, JSON.stringify(recordOf(r.repo)?.runs));
  assert.ok((facts[0].notGreen || []).some((t) => t.file === 'A.Tests/BTests.cs'), JSON.stringify(facts[0]));
  assert.ok(!(facts[0].notGreen || []).some((t) => t.file === 'src/a.test.cjs'), JSON.stringify(facts[0]));
});

// Round 4 (Codex, red-proof:2921): the one-run proof on the test machine (--old --then-green --strict-tests, no break plan)
// read the command's own new tests before they were set (a ReferenceError): every such proof crashed.
test('[r4 F1, red-proof:2921] a one-run proof on the test machine reaches its verdict, no crash', () => {
  const r = fakeProof('ready-one-run', 2, true, {}, { breaks: false, newTests: true, more: ['--strict-tests'] });
  assert.doesNotMatch(r.stderr, /ReferenceError|before initialization/, r.stderr);
  assert.match(r.stdout, /^RED-PROOF: NOT PROVED ✗ — the one-run proof needs every new test red on the old code/m, r.stdout + r.stderr);
  assert.equal(r.status, 1, r.stdout + r.stderr);
});

test('[fred family 7, red-proof:2637] a strict proof refused for a new test skipped on green keeps no green fact and no caught break', () => {
  // 2026-12-21 (last Codex read of PR 118): the skipped test is this dotnet command's own (ownTest).
  const r = fakeProof('ready-skip-new', 2, true, {}, { newTests: true, ownTest: true, more: ['--strict-tests'] });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ Keeps_the_draft: it is skipped on the fixed tree/);
  assert.doesNotMatch(r.stdout, /TEST NOT PROVEN ✗ rule one holds/, 'another side\'s test is not this command\'s');
  const rec = recordOf(r.repo) || {};
  assert.ok(Object.keys(rec.entries || {}).length, 'the record of this proof is read');
  assert.deepEqual(Object.values(rec.runs || {}).flatMap((trees) => Object.values(trees)).filter((e) => e.green === true), [], JSON.stringify(rec.runs));
  assert.deepEqual(Object.values(rec.perBreak || {}).flatMap((b) => Object.values(b)), [], JSON.stringify(rec.perBreak));
});

// 2026-12-20 (Codex review of PR 118): the second PC is the default now, and there a strict proof passed with a new test
// that never failed on the old code and that no break names; the same proof here said NOT PROVEN.
test('[PR 118 attack] a strict proof on the test machine is refused for a new test that nothing proved', () => {
  const r = fakeProof('ready', 2, true, {}, { newTests: true, ownTest: true, more: ['--strict-tests'] });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ Keeps_the_draft: it has no failing test result on the old code and no caught break names it/);
  // The second read: another side's new test is not this command's to prove, and the saved log ends in the refusal.
  assert.doesNotMatch(r.stdout, /TEST NOT PROVEN ✗ rule two holds/);
  assert.doesNotMatch(r.log, /^RED-PROOF: PROVED/m);
  assert.match(r.log, /^RED-PROOF: NOT PROVED ✗/m);
  assert.doesNotMatch(r.stdout, /TEST NOT PROVEN ✗ rule one holds/, 'its break was caught');
  assert.match(lastLineOf(r), /^RED-PROOF: NOT PROVED ✗/);
  assert.equal(Object.values(recordOf(r.repo)?.entries || {}).some((e) => e.ok === true), false);
});

// 2026-12-21 (third Codex read of PR 118): the green run named only this command's tests, and another side's new test was
// held as "not run there", so the proof stopped before it judged its own tests.
test('[PR 118 third read] a green run on the test machine that names only its own tests holds back no other side\'s test', () => {
  const r = fakeProof('ready-named', 2, true, {}, { newTests: true, ownTest: true, more: ['--strict-tests'] });
  assert.doesNotMatch(r.stdout, /TEST NOT PROVEN ✗ rule (?:one|two) holds/, r.stdout);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ Keeps_the_draft: it has no failing test result on the old code/, r.stdout + r.stderr);
});

test('[PR 118 last read] a skipped test of this command whose name holds another side\'s test title holds that test back nowhere', () => {
  const r = fakeProof('ready-skip-other', 2, true, {}, { newTests: true, ownTest: true, more: ['--strict-tests'] });
  assert.doesNotMatch(r.stdout, /TEST NOT PROVEN ✗ rule one holds/, r.stdout);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ Keeps_the_draft: it has no failing test result on the old code/, r.stdout + r.stderr);
});

test('[fred family 7, red-proof:2635] no skip receipt from the test machine\'s green: no new test counts as green there', () => {
  // 2026-12-21 (third Codex read of PR 118): a lost receipt says nothing of another side's test (the fixture's .cjs tests,
  // which this dotnet command never runs), so the test is this command's own one (ownTest).
  const r = fakeProof('ready-no-greenskip', 2, true, {}, { newTests: true, ownTest: true, more: ['--strict-tests'] });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ Keeps_the_draft: the test machine sent no receipt of its green run's skipped tests/);
  assert.match(lastLineOf(r), /^RED-PROOF: NOT PROVED ✗/);
});
