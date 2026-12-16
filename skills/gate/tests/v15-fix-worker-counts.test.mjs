import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 12, items C2-C8 and CS1; family 17 item B13, the pre-review part): a worker
// count is handed only where it is certain. workerArgs edits only an argv whose first word is the runner itself (jest,
// vitest, a dotnet verb, node with --test as its first option) and reads nothing after `--`; round 2: a count the command
// names is never edited (its own count, not limited), and a core hold that failed means the run does not start. Every
// other shape is left as it is, with one honest line. The held and memory lines promise no count. pre-review's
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

// 2026-12-16 (owner audit of items 33 and 34, against e36e49f): an own count in a plain number is lowered to N when above
// it; at or under N it is kept; any other form, or two count words, is left as it is, with one line.
test('[33/34] jest, vitest and pytest: an own count in a plain number above N is lowered to N; any other form is left, with one line', () => {
  const lowered = (argv, next, line) => { const p = w(argv); assert.deepEqual(p.argv, next, p.line); assert.match(p.line, line); };
  lowered(['jest', '--maxWorkers=16', 'src'], ['jest', '--maxWorkers=4', 'src'], /^CORES: jest runs with --maxWorkers=4 \(its own --maxWorkers=16, lowered to the worker count\)$/);
  lowered(['jest', '--maxWorkers', '16'], ['jest', '--maxWorkers', '4'], /its own --maxWorkers 16, lowered/);
  lowered(['vitest', 'run', '--maxWorkers=12'], ['vitest', 'run', '--maxWorkers=4'], /^CORES: vitest runs with --maxWorkers=4/);
  lowered(['pytest', '-n', '16'], ['pytest', '-n', '4'], /^CORES: pytest runs with -n 4 \(its own -n 16/);
  lowered(['pytest', '-n16'], ['pytest', '-n4'], /-n4/);
  lowered(['python', '-m', 'pytest', '--numprocesses=16'], ['python', '-m', 'pytest', '--numprocesses=4'], /--numprocesses=4/);
  // At or under N: kept, and the line says so.
  assert.equal(same(['jest', '--maxWorkers=2']).line, 'CORES: jest keeps its own worker count (--maxWorkers=2): not above 4');
  assert.match(same(['pytest', '-n', '4']).line, /^CORES: pytest keeps its own worker count \(-n 4\): not above 4$/);
  // Any other form, or two count words: left as it is, with one line.
  for (const argv of [['jest', '-w', '16', 'src'], ['jest', '--maxWorkers=50%'], ['jest', '--maxWorkers=2', '--maxWorkers=16'], ['jest', '--maxWorkers=8', '--runInBand'],
    ['jest', '--maxWorkers'], ['jest', '--maxWorkers=0'], ['pytest', '-n', 'auto'], ['pytest', '-n=8'], ['vitest', '--poolOptions.threads.maxThreads=16']])
    assert.match(same(argv).line, /its command names its own worker count \(.+\), so Sanad adds none and that count is not limited; the core hold only$/, argv.join(' '));
  // Under the memory floor the hold hands 1: the own plain counts become 1.
  assert.deepEqual(w(['jest', '--maxWorkers=8'], 1).argv, ['jest', '--maxWorkers=1']);
  assert.deepEqual(w(['pytest', '-n', '8'], 1).argv, ['pytest', '-n', '1']);
  assert.deepEqual(w(['npx', 'jest'], 1).argv, ['npx', 'jest', '--maxWorkers=1']);
});

test('[33/34] npx jest, npx vitest and the jest and vitest scripts in node_modules get the count; other shapes are left', () => {
  assert.deepEqual(w(['npx', 'jest', 'src']).argv, ['npx', 'jest', 'src', '--maxWorkers=4']);
  assert.deepEqual(w(['npx', 'vitest', 'run', '--maxWorkers=8']).argv, ['npx', 'vitest', 'run', '--maxWorkers=4']);
  assert.deepEqual(w(['node', 'node_modules/.bin/jest', '--maxWorkers', '8', 'x']).argv, ['node', 'node_modules/.bin/jest', '--maxWorkers', '4', 'x']);
  assert.deepEqual(w(['node', 'node_modules\\jest\\bin\\jest.js']).argv, ['node', 'node_modules\\jest\\bin\\jest.js', '--maxWorkers=4']);
  assert.deepEqual(w(['node', 'C:/app/node_modules/jest-cli/bin/jest.js', 'a']).argv, ['node', 'C:/app/node_modules/jest-cli/bin/jest.js', 'a', '--maxWorkers=4']);
  assert.deepEqual(w(['node', 'node_modules/vitest/vitest.mjs', 'run']).argv, ['node', 'node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=4']);
  assert.match(w(['npx', 'jest']).line, /^CORES: jest runs with --maxWorkers=4 \(the worker count\)$/);
  same(['node', '--import', 'tsx', '--test', 'a.test.ts']);
  same(['node', 'C:/nodejs/node_modules/npm/bin/npx-cli.js', 'jest', 'src']);
  same(['node', '--inspect', 'node_modules/.bin/jest']);
  same(['npx', '--yes', 'jest']);
  same(['npx', './tools/jest']);
  same(['node', 'scripts/jest.js']);
  same(['bash', '-c', 'npx jest --maxWorkers=50%']);
  same(['C:/Program Files/Git/bin/bash.exe', '-c', 'dotnet build']);
  same(['npm', 'test']);
  same(['dotnet', '--nologo', 'build']);
});

test('[CS1] nothing after `--` is read: pytest -- -new_test.py gets no -n; jest adds its count before the --', () => {
  same(['pytest', '--', '-new_test.py']);
  assert.match(same(['pytest', '--', '-new_test.py']).line, /names no -n/);
  assert.deepEqual(w(['jest', 'a', '--', '--maxWorkers=16']).argv, ['jest', 'a', '--maxWorkers=4', '--', '--maxWorkers=16']);
  assert.deepEqual(w(['dotnet', 'test', 'X.csproj', '--', '-m:16']).argv, ['dotnet', 'test', '-maxcpucount:4', 'X.csproj', '--', '-m:16']);
  // pytest with no -n: no edit, and no promise of one process (an addopts -n would still start workers).
  assert.doesNotMatch(same(['pytest', 'tests']).line, /one process|no second worker/);
});

const settings = (over = {}) => (key) => ({ 'sanad.cores': '', 'sanad.memoryFloor': '', ...over })[key] ?? '';

test('[C4] a core hold that failed hands the core number as the worker count, never 0 with no limit', () => {
  const run = () => ({ status: 1, stdout: '', stderr: "taskset: failed to set pid 4242's affinity: Invalid argument" });
  const h = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'linux', env: {}, run, freeMb: 16000, priority: { getPriority: () => 0, setPriority: () => {} } });
  assert.deepEqual([h.held, h.workers], ['cannot', 8]);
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

// 2026-12-16 (Codex review PR 113, family 12, round 2): a command that names its own worker count, in any spelling Sanad
// knows (0 and Node's underscore spelling included, anywhere before `--`), is never edited: its own count is used and the
// line says it is not limited. A core hold that could not be set means the heavy run does not start.
const own = (argv, word) => {
  const p = same(argv);
  assert.match(p.line, new RegExp(`its command names its own worker count \\(${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\), so Sanad adds none and that count is not limited`), p.line);
};
// Codex re-check (family 12): a hold that failed hands 1, and `--test-concurrency=8` must not keep eight.
test('[R2 C6] node --test: a plain --test-concurrency above N is lowered; 0 or one before --test are left, said', () => {
  own(['node', '--test', '--test-concurrency=0', 'a.test.mjs'], '--test-concurrency=0');
  own(['node', '--test-concurrency=2', '--test', 'a.test.mjs'], '--test-concurrency=2');
  assert.deepEqual(w(['node', '--test', 'a.test.mjs', '--test-concurrency=16']).argv, ['node', '--test', 'a.test.mjs', '--test-concurrency=4']);
  assert.deepEqual(w(['node', '--test', '--test-concurrency', '16']).argv, ['node', '--test', '--test-concurrency', '4']);
  assert.deepEqual(w(['node', '--test', '--test-concurrency=8', 'a.test.mjs'], 1).argv, ['node', '--test', '--test-concurrency=1', 'a.test.mjs']);
  assert.match(same(['node', '--test', '--test-concurrency=2']).line, /keeps its own worker count \(--test-concurrency=2\): not above 4/);
  // No count named: the count is added, as before.
  assert.deepEqual(w(['node', '--test', 'a.test.mjs']).argv, ['node', '--test', '--test-concurrency=4', 'a.test.mjs']);
});

test('[R2 C5] a count in any form but the plain numeric one is kept as it is, never rewritten; dotnet -m:N is lowered', () => {
  own(['jest', '--max_workers=16'], '--max_workers=16');
  own(['jest', '-w16'], '-w16');
  own(['jest', '--runInBand'], '--runInBand');
  own(['vitest', '--poolOptions.threads.maxThreads=16'], '--poolOptions.threads.maxThreads=16');
  own(['pytest', '-nauto'], '-nauto');
  own(['dotnet', 'build', '-m'], '-m');
  own(['dotnet', 'build', '-maxcpucount'], '-maxcpucount');
  assert.deepEqual(w(['dotnet', 'build', '/m:16']).argv, ['dotnet', 'build', '/m:4']);
  assert.deepEqual(w(['dotnet', 'test', '-maxCpuCount:16']).argv, ['dotnet', 'test', '-maxCpuCount:4']);
  assert.match(same(['dotnet', 'build', '-m:2']).line, /keeps its own worker count \(-m:2\): not above 4/);
  // Codex re-check (family 12): a file name with the switch's letters in it is no count of the command's own.
  assert.deepEqual(w(['dotnet', 'build', 'MaxCpuCount.sln']).argv, ['dotnet', 'build', '-maxcpucount:4', 'MaxCpuCount.sln']);
  // No count named: added for jest, vitest and dotnet; pytest gets none (a -n needs pytest-xdist).
  assert.deepEqual(w(['jest', 'src']).argv, ['jest', 'src', '--maxWorkers=4']);
  assert.deepEqual(w(['vitest', 'run']).argv, ['vitest', 'run', '--maxWorkers=4']);
  assert.deepEqual(w(['dotnet', 'build', 'A.sln']).argv, ['dotnet', 'build', '-maxcpucount:4', 'A.sln']);
  same(['pytest', 'tests']);
});

// Codex check fcores (cores.mjs:157, :144): Node takes its options with `_` as well as `-`, so `--test_concurrency=8` is
// the same plain count and is lowered like `--test-concurrency=8` (a hold that failed with one worker kept eight). A file
// path that starts with `/` (`/MaxCpuCount.sln`, `/m/app.sln` on Linux and macOS) is no MSBuild switch: the count is added.
test('[fcores] the underscore spelling of --test-concurrency is lowered; a path that looks like /m or /maxcpucount is no count', () => {
  assert.deepEqual(w(['node', '--test', '--test_concurrency=8', 'a.test.mjs'], 1).argv, ['node', '--test', '--test_concurrency=1', 'a.test.mjs']);
  assert.deepEqual(w(['node', '--test', '--test_concurrency', '8'], 1).argv, ['node', '--test', '--test_concurrency', '1']);
  assert.deepEqual(w(['dotnet', 'build', '/MaxCpuCount.sln']).argv, ['dotnet', 'build', '-maxcpucount:4', '/MaxCpuCount.sln']);
  assert.deepEqual(w(['dotnet', 'build', '/m/app.sln']).argv, ['dotnet', 'build', '-maxcpucount:4', '/m/app.sln']);
  assert.deepEqual(w(['dotnet', 'test', '-m.sln']).argv, ['dotnet', 'test', '-maxcpucount:4', '-m.sln']);
  // The switches themselves are still the command's own count.
  own(['dotnet', 'build', '/m'], '/m');
  own(['dotnet', 'build', '-maxCpuCount'], '-maxCpuCount');
  assert.deepEqual(w(['dotnet', 'build', '/maxcpucount:16']).argv, ['dotnet', 'build', '/maxcpucount:4']);
});

// 2026-12-16 (owner, round 2): "A normal user on Windows, macOS or Linux must never need a setting to run tests or
// builds." A core limit that cannot be set never refuses: background priority and the worker count instead, one line.
test('[R2 C4] a core hold that could not be set never refuses: background priority and the worker count, one line', () => {
  const run = () => ({ status: 1, stdout: '', stderr: "taskset: failed to set pid 4242's affinity: Invalid argument" });
  const lowered = [];
  const priority = { getPriority: () => 0, setPriority: (pid, n) => lowered.push([pid, n]) };
  const h = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'linux', env: {}, run, freeMb: 16000, priority });
  assert.deepEqual([h.held, h.nice, h.workers, lowered], ['cannot', 10, 8, [[4242, 10]]]);
  const line = cores.heldLine(h, 'the proof');
  assert.match(line, /^CORES: the proof runs with no core limit — taskset could not set it \(exit 1: [^\n]*\); instead it runs at background priority \(nice 10\) and SANAD_CORES=8 \(of 16 cores\) is set/, line);
  assert.equal(line.split('\n').length, 1, 'one line');
  assert.doesNotMatch(line, /did not start/);
  assert.deepEqual(cores.workerArgs(['node', '--test', 'a.test.mjs'], h.workers, { platform: 'linux', nodeOk: true, held: h.held }).argv, ['node', '--test', '--test-concurrency=8', 'a.test.mjs']);
  // No hold command on this system, and the priority cannot be lowered either: the worker count still, said so.
  const bsd = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'freebsd', env: {}, run, freeMb: 16000, priority: { getPriority: () => 0, setPriority: () => { throw new Error('EPERM'); } } });
  assert.deepEqual([bsd.held, bsd.nice, bsd.workers], ['cannot', undefined, 8]);
  assert.match(cores.heldLine(bsd, 'this check'), /^CORES: this check runs with no core limit — this system \(freebsd\) has no core limit Sanad can set; instead SANAD_CORES=8 \(of 16 cores\) is set/);
});

test('[R2 C4] macOS with no setting: background priority and the worker count, never a refusal', () => {
  const lowered = [];
  const h = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'darwin', env: {}, freeMb: 16000, run: () => ({ status: 1 }), priority: { getPriority: () => 0, setPriority: (pid, n) => lowered.push([pid, n]) } });
  assert.deepEqual([h.held, h.nice, h.workers, lowered], ['background', 10, 8, [[4242, 10]]]);
  assert.match(cores.heldLine(h, 'the round'), /^CORES: the round runs at background priority \(nice 10\); macOS has no core hold, so SANAD_CORES=8/);
  assert.deepEqual(cores.workerArgs(['jest', 'src'], h.workers, { platform: 'darwin', held: h.held }).argv, ['jest', 'src', '--maxWorkers=8']);
  // Even when the priority cannot be lowered: the worker count still, and the run goes on.
  const stuck = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'darwin', env: {}, freeMb: 16000, priority: { getPriority: () => 0, setPriority: () => { throw new Error('EPERM'); } } });
  assert.deepEqual([stuck.held, stuck.workers], ['cannot', 8]);
  assert.doesNotMatch(cores.heldLine(stuck, 'the round'), /did not start/);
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
  // A hold that hands a count: here under the memory floor (round 2: a hold that could not be set runs nothing).
  const hold = () => ({ limit: { mode: 'one', cores: 4, total: 8 }, held: 'set', why: '', workers: 4, memory: { low: true, freeMb: 100, floorMb: 2048, set: false } });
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
  assert.ok(printed.some((l) => /^ {2}CORES: build b is a shell line: it takes no worker count Sanad knows; (?:the core hold|background priority) only$/.test(l)), printed.join('\n'));
  // No count to hand (a Windows or Linux hold that was set): the build runs as written, with no CORES line of its own.
  ran.length = 0; printed.length = 0;
  await preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, run, hold: () => ({ limit: { mode: 'one', cores: 4, total: 8 }, held: 'set', why: '', workers: 0, memory: { low: false } }), print: (l) => printed.push(l) });
  assert.equal(ran.find((c) => c.name === 'build a').cmd, 'dotnet build A.sln');
  assert.ok(!printed.some((l) => /CORES: (?:dotnet|build)/.test(l)), printed.join('\n'));
});

test('[R2 C4] pre-review: a core hold that could not be set still runs its checks, and the held line says what was applied', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  const repo = buildRepo([['a', 'dotnet build A.sln']]);
  const ran = [];
  const run = (c) => { ran.push(c.name); return Promise.resolve({ ...c, code: 0, out: '', ms: 1 }); };
  const h = { limit: { mode: 'one', cores: 4, total: 8 }, held: 'cannot', why: 'taskset could not set it (exit 1: Invalid argument)', nice: 10, workers: 4, memory: { low: false } };
  const printed = [];
  await preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, run, hold: () => h, print: (l) => printed.push(l) });
  assert.ok(ran.includes('build a'), ran.join(', '));
  assert.ok(printed.some((l) => /^ {2}CORES: pre-review runs with no core limit — taskset could not set it .*; instead it runs at background priority \(nice 10\)/.test(l)), printed.join('\n'));
  assert.ok(!printed.some((l) => /did not start|build a — NOT RUN|core limit of this PC could not be set/.test(l)), printed.join('\n'));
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
    // Family 54 chooses the PC first from measured load (placeRun): the stand-in places the run there, so the test never
    // reads this PC's real load, never calls ssh and never waits for a free slot.
    const place = async () => ({ where: 'there', why: 'pc2 is not busy (a stand-in)', line: 'pc2 — pc2 is not busy (a stand-in)' });
    await pr.preReview({ repo, base: 'base', node: process.execPath, remote: { host: 'pc2', repo: '/r/app', node: 'node' }, noCache: true, run, place, hold: () => ({ limit: { mode: 'one', cores: 4, total: 8 }, held: 'set', why: '', workers: 0 }) });
  } finally {
    if (was.dir === undefined) delete process.env.SANAD_REMOTE_DIR; else process.env.SANAD_REMOTE_DIR = was.dir;
    if (was.out === undefined) delete process.env.SANAD_WC_HOLD_OUT; else process.env.SANAD_WC_HOLD_OUT = was.out;
  }
  const minutes = fs.readFileSync(out, 'utf8');
  assert.match(minutes, /^\d+$/, `the sync was given no length: ${minutes}`);
  assert.equal(Number(minutes), pr.SERVICES_HOLD_MINUTES);
  assert.ok(Number(minutes) * 60000 >= pr.SYNC_LIMIT_MS + pr.REMOTE_CHECK_MS, 'the hold covers the sync and one check there');
});

// 2026-12-16 (Codex review PR 113, family 23): the before-proof checks read split.json, so a split that is written, changed
// or deleted after their pass matches no saved pass.
test('[family 23] split.json is one of the before-proof files: a changed or deleted split runs the checks again', async () => {
  const { BEFORE_PROOF_FILES, notesInputs } = await import('../scripts/pre-review-cache.mjs');
  assert.ok(BEFORE_PROOF_FILES.includes('split.json'));
  const notes = tmp('wc-split-');
  const id = () => notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(notes, n)));
  const none = id();
  fs.writeFileSync(path.join(notes, 'split.json'), '{"prs":[{"lines":["L1"]}]}');
  const one = id();
  fs.writeFileSync(path.join(notes, 'split.json'), '{"prs":[{"lines":["L2"]}]}');
  const two = id();
  fs.rmSync(path.join(notes, 'split.json'));
  assert.equal(new Set([none, one, two]).size, 3, 'written, then changed: each a new id');
  assert.equal(id(), none, 'deleted: back to the id of no split');
});

// Codex check fcores (pre-review-cache.mjs:175): a split.json that is there but empty (or unreadable) matched the id of no
// split, so the before-proof pass made without a split still counted.
test('[fcores] an empty split.json is never the id of no split', async () => {
  const { BEFORE_PROOF_FILES, notesInputs } = await import('../scripts/pre-review-cache.mjs');
  const notes = tmp('wc-split-empty-');
  const id = () => notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(notes, n)));
  const none = id();
  fs.writeFileSync(path.join(notes, 'split.json'), '');
  assert.notEqual(id(), none, 'a zero-byte split.json is a split that is there');
  fs.rmSync(path.join(notes, 'split.json'));
  assert.equal(id(), none);
});

// Codex check fcores (pre-review-cache.mjs:121): an argument path over 1,000 characters was no file of the key, so the
// split.json saved beside a long notes path changed no key and the cached coverage stayed.
test('[fcores] a check whose file path is over 1,000 characters still keys that file and the split beside it', async () => {
  const { checkKey } = await import('../scripts/pre-review-cache.mjs');
  let dir = tmp('wc-long-');
  // Over 1,000 characters, under macOS's 1,024 (PATH_MAX): the folder is 994 long, so lines.md and split.json fit.
  while (dir.length < 880) dir = path.join(dir, 'a-long-folder-name-'.repeat(5));
  dir = path.join(dir, 'b'.repeat(994 - dir.length - 1));
  fs.mkdirSync(dir, { recursive: true });
  const lines = path.join(dir, 'lines.md');
  fs.writeFileSync(lines, 'T1. One line.\n');
  assert.ok(lines.length > 1000, String(lines.length));
  const check = { name: 'ticket lines', cmd: process.execPath, args: ['check-ticket-lines.mjs', '--lines', lines], cwd: tmp('wc-long-cwd-') };
  const ident = { head: 'h', tree: 't', base: 'b', node: 'v22' };
  const before = checkKey(check, ident);
  fs.writeFileSync(path.join(dir, 'split.json'), '{"prs":2,"current":1,"lines":{"T1":1}}');
  assert.notEqual(checkKey(check, ident), before, 'a split saved beside the long path is another key');
});

// Codex check fcores (pre-review-cache.mjs:122): the key was taken before the check ran; a split.json saved while it ran
// (and removed later) let the pass be kept under the key of no split. A key that changed while the check ran keeps nothing.
test('[fcores] a split.json saved while a check runs keeps no pass under the key the run started with', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  const repo = buildRepo([['a', 'dotnet build A.sln']]);
  const notes = tmp('wc-key-moved-');
  const lines = path.join(notes, 'lines.md');
  fs.writeFileSync(lines, 'T1. One line.\n');
  const ran = [];
  let during = () => {};
  const run = (c) => { ran.push(c.name); if (c.name === 'ticket lines') during(); return Promise.resolve({ ...c, code: 0, out: '', ms: 1 }); };
  const hold = () => ({ limit: { mode: 'one', cores: 4, total: 8 }, held: 'set', why: '', workers: 0, memory: { low: false } });
  const once = () => preReview({ repo, base: 'base', node: process.execPath, remote: null, lines, run, hold, print: () => {} });
  during = () => fs.writeFileSync(path.join(notes, 'split.json'), '{"prs":2,"current":1,"lines":{"T1":1}}');
  await once();
  assert.ok(ran.includes('ticket lines'), ran.join(', '));
  fs.rmSync(path.join(notes, 'split.json'));
  during = () => {};
  ran.length = 0;
  await once();
  assert.ok(ran.includes('ticket lines'), `the pass of the run the split moved under was kept: ${ran.join(', ')}`);
  // As before, a key that held still keeps its pass: the next run reads it.
  ran.length = 0;
  await once();
  assert.ok(!ran.includes('ticket lines'), ran.join(', '));
});
