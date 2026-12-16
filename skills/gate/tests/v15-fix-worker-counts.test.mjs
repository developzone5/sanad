import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 12, items C2-C8 and CS1; family 17 item B13, the pre-review part): a worker
// count is handed only where it is certain. workerArgs edits only an argv whose first word is the runner itself (jest,
// vitest, pytest with -n, a dotnet verb, node with --test as its first option), reads nothing after `--`, and clamps a
// count the command names to N; every other shape is left as it is, with one honest line. A core hold that failed hands
// the core number as the worker count (never 0 with no limit). The held and memory lines promise no count. pre-review's
// builds get the count through the same rule, and its sync to the second PC passes the run's upper limit in minutes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as cores from '../scripts/cores.mjs';

const roots = [];
const tmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); roots.push(d); return d; };
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

// The owner's own git settings (a sanad.build, a sanad.cores) never reach these fixtures.
const globalCfg = path.join(tmp('wc-git-global-'), 'gitconfig');
fs.writeFileSync(globalCfg, '');
process.env.GIT_CONFIG_GLOBAL = globalCfg;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const w = (argv, n = 4, o = {}) => cores.workerArgs(argv, n, { platform: 'linux', nodeOk: true, ...o });
const same = (argv, n = 4, o = {}) => { const p = w(argv, n, o); assert.deepEqual([p.argv, p.flag], [argv, ''], `${argv.join(' ')} is left as it is: ${p.line}`); return p; };

test('[C5] jest and vitest: a count the command names above N is clamped to N; one at or under N is kept', () => {
  assert.deepEqual(w(['jest', '--maxWorkers=16']).argv, ['jest', '--maxWorkers=4']);
  assert.deepEqual(w(['jest', '-w', '16', 'src']).argv, ['jest', '-w', '4', 'src']);
  assert.deepEqual(w(['jest', '--maxWorkers', '16']).argv, ['jest', '--maxWorkers', '4']);
  assert.deepEqual(w(['jest', '--maxWorkers=50%']).argv, ['jest', '--maxWorkers=4'], 'a share of the cores is not a certain count: N');
  assert.deepEqual(w(['vitest', 'run', '--maxWorkers=12']).argv, ['vitest', 'run', '--maxWorkers=4']);
  assert.equal(w(['jest', '--maxWorkers=2']).line, 'CORES: jest keeps the worker count its command names (--maxWorkers=2)');
  same(['jest', '--runInBand']);
  // A count word in a shape Sanad does not read for certain: no edit, one honest line.
  const odd = same(['jest', '-w16']);
  assert.match(odd.line, /^CORES: jest takes no worker count Sanad knows/);
  same(['vitest', '--poolOptions.threads.maxThreads=16']);
  same(['jest', '--maxWorkers=2', '--maxWorkers=16']);
});

test('[C6] node --test: any --test-concurrency is clamped to N, never kept above it', () => {
  assert.deepEqual(w(['node', '--test', '--test-concurrency=16', 'a.test.mjs']).argv, ['node', '--test', '--test-concurrency=4', 'a.test.mjs']);
  assert.equal(w(['node', '--test', '--test-concurrency=2', 'a.test.mjs']).flag, '');
  assert.deepEqual(w(['node', '--test', 'a.test.mjs']).argv, ['node', '--test', '--test-concurrency=4', 'a.test.mjs']);
  // A --test-concurrency after the first file is not read as certain: no edit.
  same(['node', '--test', 'a.test.mjs', '--test-concurrency=16']);
});

test('[C7, C8, C3] only an argv whose first word is the runner is edited: node <script>, npx, npx-cli.js, bash -c, an option before --test', () => {
  same(['node', '--import', 'tsx', '--test', 'a.test.ts']);
  same(['node', 'C:/nodejs/node_modules/npm/bin/npx-cli.js', 'jest', 'src']);
  same(['npx', 'jest', 'src']);
  same(['npx', 'vitest', 'run']);
  same(['node', 'node_modules/jest/bin/jest.js']);
  same(['node', 'node_modules/vitest/vitest.mjs', 'run']);
  same(['bash', '-c', 'npx jest --maxWorkers=50%']);
  same(['C:/Program Files/Git/bin/bash.exe', '-c', 'dotnet build']);
  same(['npm', 'test']);
  same(['dotnet', '--nologo', 'build']);
  assert.match(w(['npx', 'jest']).line, /^CORES: npx takes no worker count Sanad knows; the core hold only$/);
});

test('[CS1] nothing after `--` is read: pytest -- -new_test.py gets no -n; jest adds its count before the --', () => {
  same(['pytest', '--', '-new_test.py']);
  same(['pytest', '-new_test.py'], 4);
  assert.deepEqual(w(['jest', 'a', '--', '--maxWorkers=16']).argv, ['jest', 'a', '--maxWorkers=4', '--', '--maxWorkers=16']);
  assert.deepEqual(w(['dotnet', 'test', 'X.csproj', '--', '-m:16']).argv, ['dotnet', 'test', '-maxcpucount:4', 'X.csproj', '--', '-m:16']);
  // pytest: -n in its plain forms is clamped.
  assert.deepEqual(w(['pytest', '-n', '16']).argv, ['pytest', '-n', '4']);
  assert.deepEqual(w(['pytest', '-nauto']).argv, ['pytest', '-n4']);
  assert.equal(w(['pytest', '-n', '2']).flag, '');
  // pytest with no -n: no edit, and no promise of one process (an addopts -n would still start workers).
  assert.doesNotMatch(same(['pytest', 'tests']).line, /one process|no second worker/);
  // dotnet: a bare -m (every core) is clamped; a count at or under N is kept.
  assert.deepEqual(w(['dotnet', 'build', '-m']).argv, ['dotnet', 'build', '-maxcpucount:4']);
  assert.deepEqual(w(['dotnet', 'build', '/m:16']).argv, ['dotnet', 'build', '-maxcpucount:4']);
  assert.equal(w(['dotnet', 'build', '-m:2']).flag, '');
});

const settings = (over = {}) => (key) => ({ 'sanad.cores': '', 'sanad.memoryFloor': '', ...over })[key] ?? '';

test('[C4] a core hold that failed hands the core number as the worker count, never 0 with no limit', () => {
  const run = () => ({ status: 1, stdout: '', stderr: "taskset: failed to set pid 4242's affinity: Invalid argument" });
  const h = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'linux', env: {}, run, freeMb: 16000 });
  assert.equal(h.held, 'cannot');
  assert.equal(h.workers, 8, 'the hold failed: the count is handed instead');
  assert.match(cores.heldLine(h, 'the proof'), /^CORES: the proof runs with no core limit — taskset could not set it/);
  const none = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'freebsd', env: {}, run, freeMb: 16000 });
  assert.deepEqual([none.held, none.workers], ['cannot', 8]);
  // The runner line never names a hold that is not there.
  assert.match(cores.workerArgs(['npm', 'test'], 8, { platform: 'linux', held: 'cannot' }).line, /no core hold/);
  assert.doesNotMatch(cores.workerArgs(['npm', 'test'], 8, { platform: 'linux', held: 'cannot' }).line, /the core hold only/);
});

test('[C2] the held and memory lines promise no worker count that is not handed', () => {
  const mac = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'darwin', env: {}, priority: { getPriority: () => 0, setPriority: () => {} }, freeMb: 16000 });
  assert.doesNotMatch(cores.heldLine(mac, 'pre-review'), /each test runner or build Sanad starts gets it/);
  assert.match(cores.heldLine(mac, 'pre-review'), /only to a test runner or build whose own CORES line says so/);
  const low = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'win32', env: {}, run: () => ({ status: 0 }), freeMb: 100 });
  const line = cores.memoryLine(low.memory, 'pre-review');
  assert.doesNotMatch(line, /starts no second worker|hands its test runners and builds one worker/);
  assert.match(line, /only to the test runners and builds whose own CORES line says so/);
});

const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
function buildRepo(builds) {
  const repo = tmp('wc-pr-');
  gitIn(repo, 'init', '-q'); gitIn(repo, 'config', 'core.autocrlf', 'false');
  for (const [folder] of builds) { fs.mkdirSync(path.join(repo, folder), { recursive: true }); fs.writeFileSync(path.join(repo, folder, 'a.cs'), 'class A {}\n'); }
  gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-qm', 'base'); gitIn(repo, 'branch', 'base');
  for (const [folder, command] of builds) { fs.writeFileSync(path.join(repo, folder, 'a.cs'), 'class A { }\n'); gitIn(repo, 'config', '--add', 'sanad.build', `${folder}|${command}`); }
  return repo;
}

test('[C2] pre-review hands its builds the count through the plain-argv rule; a shell line gets the honest line', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  const repo = buildRepo([['a', 'dotnet build A.sln'], ['b', 'dotnet restore && dotnet build B.sln']]);
  const ran = [];
  const run = (c) => { ran.push(c); return Promise.resolve({ ...c, code: 0, out: '', ms: 1 }); };
  const hold = () => ({ limit: { mode: 'one', cores: 4, total: 8 }, held: 'cannot', why: 'taskset could not set it (exit 1: Invalid argument)', workers: 4, memory: { low: false } });
  const printed = [];
  await preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, run, hold, print: (l) => printed.push(l) });
  const a = ran.find((c) => c.name === 'build a'), b = ran.find((c) => c.name === 'build b');
  assert.ok(a && b, ran.map((c) => c.name).join(', '));
  if (process.platform === 'win32') {
    // On Windows a line with no shell operator starts with no shell (win-command.mjs lineCommand): a plain argv.
    assert.deepEqual([a.cmd, a.args, Boolean(a.shell)], ['dotnet', ['build', '-maxcpucount:4', 'A.sln'], false]);
    assert.ok(printed.includes('  CORES: dotnet build runs with -maxcpucount:4 (the worker count)'), printed.join('\n'));
  } else {
    // Elsewhere every named build goes to the shell as written: no edit.
    assert.equal(a.cmd, 'dotnet build A.sln');
  }
  assert.equal(b.cmd, 'dotnet restore && dotnet build B.sln', 'a shell line is never edited');
  assert.ok(printed.some((l) => /^ {2}CORES: build b is a shell line: it takes no worker count Sanad knows; no core hold either/.test(l)), printed.join('\n'));
  // No count to hand (a Windows or Linux hold that was set): the build runs as written, with no CORES line of its own.
  ran.length = 0; printed.length = 0;
  await preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, run, hold: () => ({ limit: { mode: 'one', cores: 4, total: 8 }, held: 'set', why: '', workers: 0, memory: { low: false } }), print: (l) => printed.push(l) });
  assert.equal(ran.find((c) => c.name === 'build a').cmd, 'dotnet build A.sln');
  assert.ok(!printed.some((l) => /CORES: (?:dotnet|build)/.test(l)), printed.join('\n'));
});

test('[B13] pre-review\'s sync to the second PC passes the run\'s upper limit in minutes as SANAD_SERVICES_HOLD_MINUTES', async () => {
  const pr = await import('../scripts/pre-review.mjs');
  const repo = buildRepo([['a', 'dotnet build A.sln']]);
  const fake = tmp('wc-remote-');
  const out = path.join(fake, 'hold.txt');
  fs.writeFileSync(path.join(fake, 'remote-sync.sh'), 'printf \'%s\' "${SANAD_SERVICES_HOLD_MINUTES:-unset}" > "$SANAD_WC_HOLD_OUT"\necho "REMOTE-DOWN: a stand-in"\nexit 4\n');
  const was = { dir: process.env.SANAD_REMOTE_DIR, out: process.env.SANAD_WC_HOLD_OUT };
  process.env.SANAD_REMOTE_DIR = fake; process.env.SANAD_WC_HOLD_OUT = out;
  try {
    const run = (c) => Promise.resolve({ ...c, code: 0, out: '', ms: 1 });
    await pr.preReview({ repo, base: 'base', node: process.execPath, remote: { host: 'pc2', repo: '/r/app', node: 'node' }, noCache: true, run, hold: () => ({ limit: { mode: 'one', cores: 4, total: 8 }, held: 'set', why: '', workers: 0 }) });
  } finally {
    if (was.dir === undefined) delete process.env.SANAD_REMOTE_DIR; else process.env.SANAD_REMOTE_DIR = was.dir;
    if (was.out === undefined) delete process.env.SANAD_WC_HOLD_OUT; else process.env.SANAD_WC_HOLD_OUT = was.out;
  }
  const minutes = fs.readFileSync(out, 'utf8');
  assert.match(minutes, /^\d+$/, `the sync was given no length: ${minutes}`);
  assert.equal(Number(minutes), pr.SERVICES_HOLD_MINUTES);
  assert.ok(Number(minutes) * 60000 >= pr.SYNC_LIMIT_MS + pr.REMOTE_CHECK_MS, 'the hold covers the sync and one check there');
});
