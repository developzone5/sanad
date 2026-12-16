// 2026-12-15 (owner, 1.5.0 items 21, 30, 31, 33 and 34): one PC is the default and stays usable.
// "with no second PC, a round of proofs and the background suite never exceed the core limit and never hold the lock two
// at a time"; macOS gets background priority and the worker count (item 33); under a free-memory floor a run starts no
// second worker (item 34). Every process here runs in its own temp folders: its own git config, state folder and check
// locks; nothing reads or writes the real ~/.claude folder, and nothing reaches the network.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
// Namespace imports: on code without these exports each test fails by its own assertion, never by a load error.
import * as cores from '../scripts/cores.mjs';
import * as waits from '../scripts/wait-job.mjs';
import * as notesDir from '../scripts/notes-dir.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const LOCK_SCRIPT = path.join(scripts, 'test-machine-lock.mjs');
const EVIDENCE = path.join(scripts, 'evidence.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-one-pc-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// 2026-12-16 (Codex review PR 113, family 13): the suite is found from the task, so the tests below write a task and its
// pointer; the pointer goes in the same temp state folder the children read (ownerEnv), never the real one.
process.env.SANAD_STATE_DIR = path.join(root, 'state');

const LIMIT = 1;   // sanad.cores = 1 in the children's own git config: the core limit every heavy run must keep
const ALL = os.cpus().length || 1;
const tasksetHere = process.platform === 'linux' && spawnSync('taskset', ['-V'], { stdio: 'ignore' }).status === 0;

// A child that runs as the owner's run does: no test-run mark, its own git config (sanad.cores = 1), state and lock folders.
function ownerEnv(name, lines = [`cores = ${LIMIT}`]) {
  const dir = path.join(root, `env-${name}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'gitconfig'), `[sanad]\n${lines.map((l) => `\t${l}\n`).join('')}`);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', HOME: dir, USERPROFILE: dir,
    SANAD_STATE_DIR: path.join(root, 'state'), SANAD_CHECK_LOCK_DIR: path.join(root, 'check-locks') };
  for (const k of Object.keys(env)) if (k === 'NODE_TEST_CONTEXT' || k === 'SANAD_CORES' || k === 'SANAD_MACHINE_HELD' || k.startsWith('SANAD_SUITES')) delete env[k];
  return env;
}

// The heavy work of one job: a line when it starts (with what it may use) and one when it ends, in the shared log.
const PROBE = path.join(root, 'probe.mjs');
fs.writeFileSync(PROBE, `import fs from 'node:fs';
import os from 'node:os';
const [log, name] = process.argv.slice(2);
const seen = () => ({ cores: process.env.SANAD_CORES ?? null, par: os.availableParallelism ? os.availableParallelism() : os.cpus().length, nice: os.getPriority() });
fs.appendFileSync(log, JSON.stringify({ name, ev: 'start', t: Date.now(), ...seen() }) + '\\n');
await new Promise((r) => setTimeout(r, 300));
fs.appendFileSync(log, JSON.stringify({ name, ev: 'end', t: Date.now() }) + '\\n');
`);
// A proof's own order (red-proof.mjs): the core hold, then this PC alone on the proof side, then its work.
const PROOF = path.join(root, 'proof-probe.mjs');
fs.writeFileSync(PROOF, `import { holdToLimit } from ${JSON.stringify(pathToFileURL(path.join(scripts, 'cores.mjs')).href)};
import { holdTestMachine, THIS_PC } from ${JSON.stringify(pathToFileURL(LOCK_SCRIPT).href)};
holdToLimit({ cwd: process.cwd() });
const free = await holdTestMachine(THIS_PC, 'proof', 'proof-probe', { alone: true, say: () => {} });
if (!free) process.exit(4);
await import(${JSON.stringify(pathToFileURL(PROBE).href)});
free();
`);

function start(args, env) {
  const child = spawn(process.execPath, args, { env, cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, out, err })));
}

// The jobs of a log: { name: { start, end, cores, par, nice } }, and every pair that ran at the same time.
function readLog(log) {
  const jobs = {};
  for (const line of fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean)) {
    const e = JSON.parse(line);
    jobs[e.name] = { ...(jobs[e.name] || {}), ...(e.ev === 'start' ? { start: e.t, cores: e.cores, par: e.par, nice: e.nice } : { end: e.t }) };
  }
  const names = Object.keys(jobs).sort();
  const together = [];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const a = jobs[names[i]], b = jobs[names[j]];
    if (a.start < b.end && b.start < a.end) together.push(`${names[i]} + ${names[j]}`);
  }
  return { jobs, together };
}
// What each job may use, against the limit: its SANAD_CORES, and where the system shows it, its cores or its priority.
function overLimit(jobs) {
  const over = [];
  for (const [name, j] of Object.entries(jobs)) {
    if (j.cores !== String(LIMIT)) over.push(`${name}: SANAD_CORES ${j.cores}`);
    if (tasksetHere && j.par > LIMIT) over.push(`${name}: ${j.par} cores usable`);
    if (process.platform === 'darwin' && ALL > LIMIT && !(j.nice >= cores.BACKGROUND_NICE)) over.push(`${name}: nice ${j.nice}`);
  }
  return over;
}

test('(a) no second PC: a round of proofs and builds started together never exceed the core limit and never hold the lock two at a time', async () => {
  const log = path.join(root, 'round-a.log');
  const env = ownerEnv('a');
  const runs = await Promise.all([
    start([PROOF, log, 'proof-server'], env),
    start([PROOF, log, 'proof-page'], env),
    start([LOCK_SCRIPT, 'run', '--', process.execPath, PROBE, log, 'build'], env),
    start([LOCK_SCRIPT, 'run', '--', process.execPath, PROBE, log, 'tests-server'], env),
    start([LOCK_SCRIPT, 'run', '--', process.execPath, PROBE, log, 'tests-page'], env),
  ]);
  assert.deepEqual(runs.map((r) => r.code), [0, 0, 0, 0, 0], runs.map((r) => r.err).join('\n'));
  const { jobs, together } = readLog(log);
  assert.deepEqual(Object.keys(jobs).sort(), ['build', 'proof-page', 'proof-server', 'tests-page', 'tests-server']);
  assert.deepEqual(together, [], 'two heavy jobs held this PC at the same time');
  assert.deepEqual(overLimit(jobs), [], 'a heavy job ran over the core limit');
  // A build or test run through the lock says its limit in one line (Windows and Linux: the cores it may use).
  if (process.platform !== 'darwin' && ALL > LIMIT) {
    assert.match(runs[2].err, new RegExp(`^CORES: this command uses at most ${LIMIT} of ${ALL} cores \\(one PC\\)$`, 'm'), runs[2].err);
  }
});

function gitRepo(name) {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: repo, env: ownerEnv('git') });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  return repo;
}
// 2026-12-16 (Codex review PR 113, family 13): a run is the task's suite when its command and folder are the task's suite
// command, not by its spec file's name; the notes folder holds a task whose suite is this spec's command (node <args>).
function suiteSpec(name, executable, args, cwd) {
  const notes = path.join(root, name);
  const evidence = path.join(notes, 'evidence');
  fs.mkdirSync(evidence, { recursive: true });
  const file = path.join(evidence, 'auto-suite.json');
  fs.writeFileSync(file, JSON.stringify({ executable, args, cwd, outputRoot: evidence }, null, 1) + '\n');
  notesDir.writeTask(notes, { repo: cwd, sides: [], suite: ['node', ...args.map((a) => `"${a}"`)].join(' ') });
  notesDir.setTaskDir(cwd, notes);
  return { file, notes };
}

test('(b) the background suite holds the same lock and core limit, never runs beside another heavy job, and keeps its wait record', async () => {
  const repo = gitRepo('repo-b');
  const log = path.join(root, 'round-b.log');
  const { file, notes } = suiteSpec('notes-b', process.execPath, [PROBE, log, 'suite'], repo);
  const env = ownerEnv('b');
  const runs = await Promise.all([
    start([EVIDENCE, '--spec', file], env),
    start([LOCK_SCRIPT, 'run', '--', process.execPath, PROBE, log, 'tests'], env),
    start([PROOF, log, 'proof'], env),
  ]);
  assert.deepEqual(runs.map((r) => r.code), [0, 0, 0], runs.map((r) => r.out + r.err).join('\n'));
  assert.match(runs[0].out, /^CHECK_COMPLETED \{.*"status":"passed"/m, runs[0].out);
  const { jobs, together } = readLog(log);
  assert.deepEqual(Object.keys(jobs).sort(), ['proof', 'suite', 'tests']);
  assert.deepEqual(together, [], 'the suite ran beside another heavy job');
  assert.deepEqual(overLimit(jobs), [], 'a heavy job ran over the core limit');
  // The wait record of the suite (item 31). 2026-12-16 (Codex review PR 113, family 13, round 3): the task's own record in
  // Sanad's state folder (wait-job.mjs waitFileOf), never in the notes folder, and no printed line names it.
  const record = waits.waitFileOf(notes);
  assert.equal(fs.existsSync(path.join(notes, 'suite-wait.json')), false);
  assert.doesNotMatch(runs[0].out, /^SUITE WAIT:/m);
  const r = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(r.kind, 'sanad-suite-wait');
  assert.deepEqual([typeof r.startedAt, typeof r.heldAt, typeof r.doneAt, r.ok, r.exit, r.waitedFrom, r.waits], ['string', 'string', 'string', true, 0, null, []]);
  assert.ok(Date.parse(r.startedAt) <= Date.parse(r.heldAt) && Date.parse(r.heldAt) <= Date.parse(r.doneAt), JSON.stringify(r));
});

test('(b) a failed background suite still fails its receipt, and its record says so', async () => {
  const repo = gitRepo('repo-b2');
  const { file, notes } = suiteSpec('notes-b2', process.execPath, ['-e', 'process.exit(3)'], repo);
  const r = await start([EVIDENCE, '--spec', file], ownerEnv('b2'));
  assert.equal(r.code, 3, r.out + r.err);
  assert.match(r.out, /^CHECK_COMPLETED \{.*"status":"failed"/m);
  assert.ok(fs.existsSync(waits.waitFileOf(notes)), 'the suite keeps its wait record in Sanad\'s state folder');
  const rec = JSON.parse(fs.readFileSync(waits.waitFileOf(notes), 'utf8'));
  assert.deepEqual([rec.ok, rec.exit, typeof rec.doneAt], [false, 3, 'string']);
});

test('(31) the task report can read how long the session waited on the suite: wait-job adds each foreground wait', async () => {
  assert.equal(typeof waits.suiteWaitedMs, 'function', 'wait-job.mjs exports suiteWaitedMs');
  // 2026-12-16 (Codex review PR 113, family 13): the record is the task's own (wait-job.mjs waitFileOf), read through the
  // task (--repo) by a wait on the suite (--job suite); no printed `SUITE WAIT:` line names it.
  const dir = path.join(root, 'wait-31');
  fs.mkdirSync(dir, { recursive: true });
  const repo = gitRepo('repo-31');
  notesDir.writeTask(dir, { repo, sides: [], suite: 'node --test' });
  notesDir.setTaskDir(repo, dir);
  // Round 3: the record is in Sanad's state folder (waitFileOf); round 4: it names its job by the job's output file (out).
  const record = waits.waitFileOf(dir);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  const t0 = Date.parse('2026-12-15T10:00:00.000Z');
  const iso = (ms) => new Date(t0 + ms).toISOString();
  // The suite's background job: its output names no record.
  const job = path.join(dir, 'bround1.output');
  fs.writeFileSync(job, `ROUND: started\n  | CORES: this check uses at most 1 of 4 cores (one PC)\n`);
  const out = ((s) => `${s.dev}:${s.ino}`)(fs.statSync(job, { bigint: true }));
  fs.writeFileSync(record, JSON.stringify({ kind: 'sanad-suite-wait', runId: 'r1', out, spec: 'x', startedAt: iso(0), heldAt: iso(1000), doneAt: null, ok: null, exit: null, waitedFrom: null, waits: [] }));
  // The session waits from 20 s to 50 s in; the job still runs.
  const clock = [20000, 20000, 50000];
  const r1 = await waits.waitJob(job, 0, { job: 'suite', repo, now: () => t0 + (clock.length > 1 ? clock.shift() : clock[0]) });
  assert.equal(r1.code, 3);
  let rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.deepEqual([rec.waitedFrom, rec.waits], [iso(20000), [{ from: iso(20000), to: iso(50000) }]]);
  // The suite ends at 70 s; the session waits again from 65 s until the job ends at 80 s: 5 s of it on the suite.
  fs.writeFileSync(record, JSON.stringify({ ...rec, doneAt: iso(70000), ok: true, exit: 0 }));
  fs.appendFileSync(job, '\n[exited with code 0]\n');
  const again = [65000, 80000];
  const r2 = await waits.waitJob(job, 0, { job: 'suite', repo, now: () => t0 + (again.length > 1 ? again.shift() : again[0]) });
  assert.equal(r2.code, 0);
  rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(rec.waits.length, 2);
  assert.equal(rec.waitedFrom, iso(20000), 'the first wait stays');
  assert.equal(waits.suiteWaitedMs(rec), 35000, '30 s while it ran, then 5 s until it ended');
  // A file that is not the task's record is never written, whatever a job's output names; a wait on another job is not a
  // wait on the suite.
  const other = path.join(dir, 'other', 'suite-wait.json');
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.writeFileSync(other, '{"kind":"something else"}');
  const job2 = path.join(dir, 'bother.output');
  fs.writeFileSync(job2, `SUITE WAIT: ${other}\n[exited with code 0]\n`);
  const kept = fs.readFileSync(record, 'utf8');
  await waits.waitJob(job2, 0, { job: 'round', repo });
  assert.equal(fs.readFileSync(record, 'utf8'), kept, 'a wait on another job is not added to the suite\'s record');
  await waits.waitJob(job2, 0, { job: 'suite', repo });
  assert.equal(fs.readFileSync(other, 'utf8'), '{"kind":"something else"}');
  // Only a run of the task's suite command, in its folder, keeps a record, whatever its spec file is called.
  assert.equal(await waits.suiteRecordFile({ executable: process.execPath, args: ['--test'], cwd: repo }), record);
  assert.equal(await waits.suiteRecordFile({ executable: process.execPath, args: ['--test', 'a.test.mjs'], cwd: repo }), '');
  assert.equal(await waits.suiteRecordFile({ executable: process.execPath, args: ['--test'], cwd: dir }), '');
});

const settings = (over = {}) => (key) => ({ 'sanad.cores': '', 'sanad.memoryFloor': '', ...over })[key] ?? '';

test('(c, item 33) macOS: background priority, SANAD_CORES, and the worker count in the runner\'s own words', () => {
  assert.equal(typeof cores.workerArgs, 'function', 'cores.mjs exports workerArgs');
  const set = [];
  const priority = { getPriority: () => 0, setPriority: (pid, n) => set.push([pid, n]) };
  const env = {};
  const h = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'darwin', env, priority, freeMb: 16000, run: () => ({ status: 1 }) });
  assert.deepEqual([h.held, h.nice, h.workers, env.SANAD_CORES, set], ['background', 10, 8, '8', [[4242, 10]]]);
  // 2026-12-16 (Codex review PR 113, family 12, C2): the line promises no count; only a runner whose own line says so got it.
  assert.equal(cores.heldLine(h, 'the round'), 'CORES: the round runs at background priority (nice 10); macOS has no core hold, so SANAD_CORES=8 (of 16 cores) is set; Sanad hands it as the worker count only to a test runner or build whose own CORES line says so');
  // A run already at background priority (a step of a held round) is never raised; the line says the same.
  const low = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'darwin', env: {}, priority: { getPriority: () => 15, setPriority: () => { throw new Error('raised'); } }, freeMb: 16000 });
  assert.deepEqual([low.held, low.nice], ['already', 15]);
  assert.match(cores.heldLine(low, 'the proof'), /^CORES: the proof runs at background priority \(nice 15\)/);
  // The runners Sanad knows get the count; one it does not know is said in one line, with the priority kept.
  const w = (argv, n = 8, o = {}) => cores.workerArgs(argv, n, { platform: 'darwin', nodeOk: true, ...o });
  assert.deepEqual(w(['node', '--test', 'a.test.mjs']).argv, ['node', '--test', '--test-concurrency=8', 'a.test.mjs']);
  assert.equal(w(['node', '--test', 'a.test.mjs']).line, 'CORES: node --test runs with --test-concurrency=8 (the worker count)');
  // 2026-12-16 (owner audit of items 33 and 34): npx jest and node <the vitest script> get the count too; the pytest line
  // promises no one process.
  assert.deepEqual(w(['jest', 'src']).argv, ['jest', 'src', '--maxWorkers=8']);
  assert.deepEqual(w(['npx', 'jest', 'src']).argv, ['npx', 'jest', 'src', '--maxWorkers=8']);
  assert.deepEqual(w(['vitest', 'run']).argv, ['vitest', 'run', '--maxWorkers=8']);
  assert.deepEqual(w(['node', 'node_modules/vitest/vitest.mjs', 'run']).argv, ['node', 'node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=8']);
  assert.deepEqual(w(['dotnet', 'test', 'App.Tests.csproj', '--', 'x=1']).argv, ['dotnet', 'test', '-maxcpucount:8', 'App.Tests.csproj', '--', 'x=1']);
  // 2026-12-16 (family 12, round 2): a count the command names is its own: never changed, and said not to be limited.
  assert.deepEqual(w(['python', '-m', 'pytest', '-n', 'auto']).argv, ['python', '-m', 'pytest', '-n', 'auto']);
  assert.equal(w(['pytest', 'tests']).line, 'CORES: pytest takes no worker count Sanad knows (its command names no -n); background priority only');
  assert.equal(w(['jest', '--maxWorkers=2']).line, 'CORES: jest keeps its own worker count (--maxWorkers=2): not above 8');
  const unknown = w(['npm', 'test']);
  assert.deepEqual([unknown.argv, unknown.flag, unknown.line], [['npm', 'test'], '', 'CORES: npm takes no worker count Sanad knows; background priority only']);
  assert.equal(w(['node', '--test', 'a.test.mjs'], 8, { nodeOk: false }).line, 'CORES: node --test takes no worker count Sanad knows (this Node has no --test-concurrency); background priority only');
});

test('(c, item 33) Windows and Linux hold their cores exactly as before: no worker count is handed above the memory floor', () => {
  const calls = [];
  const run = (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { status: 0, stdout: '', stderr: '' }; };
  const win = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'win32', env: {}, run, freeMb: 16000 });
  assert.deepEqual([win.held, win.workers, calls.pop()], ['set', 0, 'powershell.exe -NoProfile -NonInteractive -Command (Get-Process -Id 4242).ProcessorAffinity = [IntPtr][long]255']);
  assert.equal(cores.heldLine(win, 'the round'), 'CORES: the round uses at most 8 of 16 cores (one PC)');
  const lin = cores.holdToLimit({ get: settings(), total: 16, pid: 4242, platform: 'linux', env: {}, run, freeMb: 16000 });
  assert.deepEqual([lin.held, lin.workers, calls.pop()], ['set', 0, 'taskset -a -p -c 0-7 4242']);
  assert.equal(cores.heldLine(lin, 'the proof'), 'CORES: the proof uses at most 8 of 16 cores (one PC)');
  assert.equal(cores.workerArgs(['npm', 'test'], 1, { platform: 'linux' }).line, 'CORES: npm takes no worker count Sanad knows; the core hold only');
});

test('(c, item 33) on a real Mac a build through the lock runs at background priority, and node --test gets its worker count', { skip: process.platform !== 'darwin' && 'macOS only: the macOS CI job runs it' }, async () => {
  const env = ownerEnv('mac');
  const show = await start([LOCK_SCRIPT, 'run', '--', process.execPath, '-e', 'console.log(JSON.stringify({ nice: require("os").getPriority(), cores: process.env.SANAD_CORES }))'], env);
  assert.equal(show.code, 0, show.err);
  const seen = JSON.parse(show.out.trim().split(/\r?\n/).pop());
  assert.equal(seen.cores, String(LIMIT));
  if (ALL > LIMIT) {
    assert.ok(seen.nice >= cores.BACKGROUND_NICE, `nice ${seen.nice}`);
    assert.match(show.err, new RegExp(`^CORES: this command runs at background priority \\(nice ${cores.BACKGROUND_NICE}\\); macOS has no core hold, so SANAD_CORES=${LIMIT} \\(of ${ALL} cores\\) is set`, 'm'), show.err);
  }
  const unit = path.join(root, 'mac-unit.test.mjs');
  fs.writeFileSync(unit, "import test from 'node:test';\ntest('one', () => {});\n");
  const ran = await start([LOCK_SCRIPT, 'run', '--', process.execPath, '--test', unit], env);
  assert.equal(ran.code, 0, ran.out + ran.err);
  if (ALL > LIMIT) assert.match(ran.err, new RegExp(`^CORES: node --test runs with --test-concurrency=${LIMIT} \\(the worker count\\)$`, 'm'), ran.err);
  const npm = await start([LOCK_SCRIPT, 'run', '--', process.execPath, PROBE, path.join(root, 'mac.log'), 'mac'], env);
  assert.equal(npm.code, 0, npm.err);
  if (ALL > LIMIT) assert.match(npm.err, /^CORES: node probe\.mjs takes no worker count Sanad knows; background priority only$/m, npm.err);
});

test('(d, item 34) under the free-memory floor a heavy run starts no second worker and says so in one line; the floor is a setting', () => {
  assert.equal(cores.MEMORY_FLOOR_MB, 2048, 'the floor is one stated number');
  const run = () => ({ status: 0, stdout: '', stderr: '' });
  const hold = (free, over = {}, platform = 'linux') => cores.holdToLimit({ get: settings(over), total: 16, pid: 4242, platform, env: {}, run, freeMb: free, priority: { getPriority: () => 0, setPriority: () => {} } });
  const low = hold(1500);
  assert.deepEqual([low.memory.low, low.workers], [true, 1]);
  // 2026-12-16 (Codex review PR 113, family 12, C2, C8): the line promises one worker only where it is handed.
  assert.equal(cores.heldLine(low, 'the round'), 'CORES: the round uses at most 8 of 16 cores (one PC)\nMEMORY: 1500 MB free, under the floor of 2048 MB (git config --global sanad.memoryFloor <MB> sets another floor): the round hands one worker only to the test runners and builds whose own CORES line says so; any other command picks its own worker count');
  assert.deepEqual(cores.workerArgs(['jest'], low.workers, { platform: 'linux' }).argv, ['jest', '--maxWorkers=1']);
  // Above the floor: unchanged.
  const ok = hold(3000);
  assert.deepEqual([ok.memory.low, ok.workers, cores.heldLine(ok, 'the round')], [false, 0, 'CORES: the round uses at most 8 of 16 cores (one PC)']);
  // The setting moves the floor.
  assert.deepEqual([hold(1500, { 'sanad.memoryFloor': '1024' }).workers, hold(3000, { 'sanad.memoryFloor': '4096' }).workers], [0, 1]);
  assert.match(cores.heldLine(hold(3000, { 'sanad.memoryFloor': '4096' }), 'the proof'), /\nMEMORY: 3000 MB free, under the floor of 4096 MB \(sanad\.memoryFloor\): the proof hands one worker only to the test runners and builds whose own CORES line says so/);
  assert.equal(hold(100, { 'sanad.memoryFloor': '0' }).workers, 0, 'a floor of 0 is never under');
  // macOS under the floor: one worker, not the core number.
  assert.equal(hold(1500, {}, 'darwin').workers, 1);
  // The free memory a Mac shows: free, inactive and speculative pages of vm_stat, not only the free ones.
  const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                                1000.\nPages active:                            50000.\nPages inactive:                         100000.\nPages speculative:                        2000.\n';
  assert.equal(cores.freeMemoryMb({ platform: 'darwin', run: () => ({ status: 0, stdout: vm }), freemem: () => 0 }), Math.floor((103000 * 16384) / (1024 * 1024)));
  assert.equal(cores.freeMemoryMb({ platform: 'darwin', run: () => ({ status: 1, stdout: '' }), freemem: () => 512 * 1024 * 1024 }), 512, 'unread: os.freemem');
  assert.equal(cores.freeMemoryMb({ platform: 'linux', freemem: () => 3 * 1024 * 1024 * 1024 }), 3072);
});
