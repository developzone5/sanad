import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

// 2026-12-17 (owner, item 1 after 1.6.0): "Windows: when a run ends or is stopped, every process the run started is gone,
// and nothing Sanad did not start is touched. Stop by process id only, never by name." Each run path starts its command in
// a Windows job box (win-job.mjs): a process the command left behind, also one whose parent had already ended, is gone when
// the run returns; a process outside the run is never touched. On macOS and Linux the process-group rules stay as they were.
const WIN = process.platform === 'win32';
const skip = !WIN && 'Windows job box: macOS and Linux keep their process-group rules (v15-fix-process-stop)';
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v161-win-job-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'check-locks');
const gitConfig = path.join(root, 'gitconfig');
fs.writeFileSync(gitConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.SANAD_MACHINE_HELD;
const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');

// Every process a test starts ends by itself within 30 s, whatever happens; the test's own sleepers are stopped by their
// handle, and a helper is never stopped by its saved process id (Codex PR 1 r1 F3: Windows may give that id to another
// program once the helper has ended). A helper runs in the temp folder, so it never holds this test's folder.
const mine = [];
test.after(async () => {
  for (const c of mine) if (c.exitCode === null) { try { c.kill(); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 300));
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* a helper of the old code still runs: it ends within 30 s */ }
});
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const gone = async (pid) => { for (let i = 0; i < 30 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100)); return !alive(pid); };
const sleeper = () => { const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true }); mine.push(c); return c; };
const readPid = (file) => Number(fs.readFileSync(file, 'utf8'));
function repo(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir, windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  return dir;
}
// A helper process, detached from the command (its own console and process group), that lives 30 s and writes its pid.
const HELPER = "setTimeout(() => {}, 30000);";
const spawnHelper = (pidFile) => `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(HELPER)}], { detached: true, stdio: 'ignore', windowsHide: true, cwd: require('os').tmpdir() }); require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); c.unref();`;
// The command leaves the helper behind and ends at once (exit 0).
const leaves = (pidFile) => spawnHelper(pidFile);
// The command starts a middle process that starts the helper and ends; the command itself then hangs. The helper's parent
// is gone, so `taskkill /T` on the command cannot reach it.
const orphansAndHangs = (pidFile) => `require('child_process').spawnSync(process.execPath, ['-e', ${JSON.stringify(spawnHelper(pidFile))}], { stdio: 'ignore', windowsHide: true }); setTimeout(() => {}, 60000);`;

test('evidence: a helper the checked command leaves behind is gone when the check returns; a process outside the run lives on', { skip }, async () => {
  const evidence = await import(pathToFileURL(path.join(scripts, 'evidence.mjs')).href);
  const outside = sleeper();
  const pidFile = path.join(root, 'ev-left.pid');
  const r = await evidence.runCommand({ executable: process.execPath, args: ['-e', leaves(pidFile)], cwd: repo('ev-left'), outputRoot: path.join(root, 'ev-left-out'), timeoutMs: 60000, note: () => {} });
  assert.equal(r.nativeExitCode, 0, JSON.stringify(r.reason));
  const helper = readPid(pidFile);
  assert.equal(await gone(helper), true, 'the helper the command left behind still runs after the check');
  assert.equal(r.status, 'passed', JSON.stringify(r.reason));
  assert.equal(alive(outside.pid), true, 'a process Sanad did not start was touched');
});

test('evidence: a timeout ends a helper whose parent had already ended (taskkill /T cannot reach it)', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' || skip }, async () => {
  const evidence = await import(pathToFileURL(path.join(scripts, 'evidence.mjs')).href);
  const outside = sleeper();
  const pidFile = path.join(root, 'ev-orphan.pid');
  const r = await evidence.runCommand({ executable: process.execPath, args: ['-e', orphansAndHangs(pidFile)], cwd: repo('ev-orphan'), outputRoot: path.join(root, 'ev-orphan-out'), timeoutMs: 4000, note: () => {} });
  assert.equal(r.reason, 'Timed out');
  const helper = readPid(pidFile);
  assert.equal(await gone(helper), true, 'the orphaned helper still runs after the stop');
  assert.equal(alive(outside.pid), true, 'a process Sanad did not start was touched');
});

test('the held run (`test-machine-lock.mjs run --`): a helper the command leaves behind is gone when it returns', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' || skip }, async () => {
  const lock = await import(pathToFileURL(path.join(scripts, 'test-machine-lock.mjs')).href);
  const outside = sleeper();
  const pidFile = path.join(root, 'held-left.pid');
  const code = await lock.runHeld([process.execPath, '-e', leaves(pidFile)], { stdio: 'ignore', say: () => {}, waitMs: 20000, stepMs: 100 });
  assert.equal(code, 0);
  assert.equal(await gone(readPid(pidFile)), true, 'the helper the command left behind still runs after the held run');
  assert.equal(alive(outside.pid), true, 'a process Sanad did not start was touched');
});

test('pre-review checks: a helper a check leaves behind is gone when the checks return, with and without a shell', { skip }, async () => {
  const pre = await import(pathToFileURL(path.join(scripts, 'pre-review.mjs')).href);
  const outside = sleeper();
  const plain = path.join(root, 'pre-plain.pid'), line = path.join(root, 'pre-line.pid');
  fs.writeFileSync(path.join(root, 'leave.cjs'), leaves(line));
  const cwd = repo('pre');
  const r = await pre.runChecks([
    { name: 'plain', cmd: process.execPath, args: ['-e', leaves(plain)], cwd },
    { name: 'line', cmd: `"${process.execPath}" "${path.join(root, 'leave.cjs')}" && echo done`, shell: true, cwd },
  ]);
  assert.deepEqual(r.map((x) => x.code), [0, 0], JSON.stringify(r.map((x) => x.out)));
  assert.equal(await gone(readPid(plain)), true, 'the helper of the check with no shell still runs');
  assert.equal(await gone(readPid(line)), true, 'the helper of the shell check still runs');
  assert.equal(alive(outside.pid), true, 'a process Sanad did not start was touched');
});

test('project detect: a helper a tried command leaves behind is gone when detection returns', { skip }, async () => {
  const project = await import(pathToFileURL(path.join(scripts, 'project.mjs')).href);
  const dir = repo('project');
  const pidFile = path.join(root, 'project-left.pid');
  fs.writeFileSync(path.join(dir, 'leave.js'), leaves(pidFile));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { 'test:ok': 'node leave.js', 'build:ok': 'node -e 0' } }));
  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'name: ci\non: [push]\njobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Works\n        run: npm run test:ok\n      - name: Build\n        run: npm run build:ok\n');
  execFileSync('git', ['add', '-A'], { cwd: dir, windowsHide: true });
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: dir, windowsHide: true });
  const outside = sleeper();
  assert.equal(await project.main(['detect', '--repo', dir], () => {}), 0);
  assert.equal(await gone(readPid(pidFile)), true, 'the helper the tried command left behind still runs');
  assert.equal(alive(outside.pid), true, 'a process Sanad did not start was touched');
});

test('red-proof: a helper the proof\'s test run leaves behind is gone when the proof returns', { skip }, async () => {
  const dir = path.join(root, 'proof');
  fs.mkdirSync(dir);
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'calc.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'calc.test.js'), "require('node:test')('calc', () => { require('node:assert').equal(require('./calc.js'), 2); });\n");
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(dir, 'calc.js'), 'module.exports = 2;\n');
  git('add', '--all'); git('commit', '-qm', 'fix');
  const pidFile = path.join(root, 'proof-left.pid');
  const runner = path.join(root, 'proof-runner.cjs');
  // The test command: leaves a helper behind, then runs the real test file.
  fs.writeFileSync(runner, `${leaves(pidFile)}\nconst r = require('child_process').spawnSync(process.execPath, ['--test', 'calc.test.js'], { stdio: 'inherit' });\nprocess.exit(r.status);\n`);
  const outside = sleeper();
  const r = spawnSync(process.execPath, [path.join(scripts, 'red-proof.mjs'), '--repo', dir, '--old', 'main', '--files', 'calc.js', '--local', '--', process.execPath, runner],
    { encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, SANAD_SUITES: 'here' } });
  assert.ok(fs.existsSync(pidFile), r.stdout + r.stderr);
  assert.equal(await gone(readPid(pidFile)), true, 'the helper the test run left behind still runs: ' + r.stdout + r.stderr);
  assert.equal(alive(outside.pid), true, 'a process Sanad did not start was touched');
});

test('the proof\'s copy to the second PC carries the job box, and the box keeps the exit code and the output', { skip }, async () => {
  const { proofScripts } = await import(pathToFileURL(path.join(scripts, 'red-proof.mjs')).href);
  assert.ok(proofScripts(scripts).includes('win-job.mjs'), 'win-job.mjs is not sent with the proof');
  const { spawnInJob } = await import(pathToFileURL(path.join(scripts, 'win-job.mjs')).href);
  const c = spawnInJob([process.execPath, '-e', "process.stdout.write('out'); process.stderr.write('err'); process.exit(7)"], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((r) => c.on('close', r));
  assert.deepEqual([code, out, err], [7, 'out', 'err']);
  const none = spawnInJob(['sanad-no-such-program-x'], { stdio: 'ignore' });
  const error = await new Promise((r) => { none.on('error', (e) => r(e.code)); none.on('close', () => r('closed')); });
  assert.equal(error, 'ENOENT', 'a program that cannot be found still gives its own ENOENT');
});

// Codex PR 1 review, round 1 (2026-12-17).
const job = () => import(pathToFileURL(path.join(scripts, 'win-job.mjs')).href);
const closeOf = (c) => new Promise((r) => { c.on('error', (e) => r({ error: e.code })); c.on('close', (code) => r({ code })); });

test('[Codex PR 1 r1 F1, r2] the box starts no command once the Sanad process that asked for it has ended', { skip }, async () => {
  const marker = path.join(root, 'f1-ran.txt');
  const outside = sleeper();
  // A Sanad process that asks for a boxed run and ends at once, before the box (about 0.3 s of PowerShell) looks at it.
  const asker = `import(${JSON.stringify(pathToFileURL(path.join(scripts, 'win-job.mjs')).href)}).then(({ spawnInJob }) => { const c = spawnInJob([process.execPath, '-e', ${JSON.stringify(`require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`)}], { stdio: 'ignore', detached: true }); c.unref(); process.exit(0); });`;
  spawnSync(process.execPath, ['-e', asker], { stdio: 'ignore', windowsHide: true });
  await new Promise((r) => setTimeout(r, 4000));
  assert.equal(fs.existsSync(marker), false, 'the command ran although the Sanad process that asked for it had ended');
  assert.equal(alive(outside.pid), true, 'a process Sanad did not start was touched');
});

// Round 2: the box starts the command itself, as Node would; what the command gets is what a start with no box gives it.
const report = "process.stdout.write(JSON.stringify({ argv: process.argv.slice(1), env: Object.entries(process.env).sort(([a], [b]) => a < b ? -1 : 1) }))";
async function sameStart(argv, options = {}) {
  const { spawnInJob } = await job();
  const { spawnCommand } = await import(pathToFileURL(path.join(scripts, 'win-command.mjs')).href);
  // A start Node refuses at once (ENAMETOOLONG) throws; one that fails later gives an error event.
  const read = (start) => new Promise((r) => {
    let c, out = '';
    try { c = start(); } catch (e) { r({ error: e.code }); return; }
    c.stdout.on('data', (d) => { out += d; }); c.on('error', (e) => r({ error: e.code })); c.on('close', (code) => r({ code, out }));
  });
  const plain = await read(() => spawnCommand(argv, { ...options, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }));
  const boxed = await read(() => spawnInJob(argv, { ...options, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }));
  return { plain, boxed };
}

test('[Codex PR 1 r2] the command gets the same words and environment as with no box (NODE_OPTIONS in two cases too)', { skip }, async () => {
  const env = { ...process.env, NODE_OPTIONS: '--no-deprecation', node_options: '--no-warnings', SANAD_R2_SAMPLE: 'é 😀 "q" \\x\\' };
  const words = ['', 'two words', 'a"b', 'end\\', 'mid\\dle', '😀'.repeat(3), 'x\\"y'];
  const { plain, boxed } = await sameStart([process.execPath, '-e', report, ...words], { env });
  assert.equal(plain.code, 0, JSON.stringify(plain));
  assert.deepEqual(boxed, plain);
});

test('[Codex PR 1 r2] a long word with emoji arrives whole, and a line Windows refuses gives the same error as with no box', { skip }, async () => {
  const long = 'é😀"\\ '.repeat(2500);   // 15,000 UTF-16 units, every sign libuv escapes
  const fits = await sameStart([process.execPath, '-e', report, long]);
  assert.equal(fits.plain.code, 0, JSON.stringify(fits.plain).slice(0, 300));
  assert.deepEqual(fits.boxed, fits.plain);
  const over = await sameStart([process.execPath, '-e', report, ' ' + '😀'.repeat(16500)]);   // 33,001 units
  assert.ok(over.plain.error, JSON.stringify(over.plain).slice(0, 300));
  assert.deepEqual(over.boxed, over.plain);
});

test('[Codex PR 1 r2] a shell line runs in the box when the child has no PATH and no ComSpec is set', { skip }, async () => {
  const { spawnLineInJob } = await job();
  const pidFile = path.join(root, 'r2-shell-left.pid');
  const leave = path.join(root, 'r2-leave.cjs');
  fs.writeFileSync(leave, leaves(pidFile));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:path|comspec)$/i.test(k)));
  const saved = Object.keys(process.env).filter((k) => /^comspec$/i.test(k)).map((k) => [k, process.env[k]]);
  for (const [k] of saved) delete process.env[k];
  try {
    const r = await closeOf(spawnLineInJob(`"${process.execPath}" "${leave}"`, { stdio: 'ignore', env }));
    assert.equal(r.code, 0, JSON.stringify(r));
  } finally { for (const [k, v] of saved) process.env[k] = v; }
  assert.equal(await gone(readPid(pidFile)), true, 'the helper of the shell line still runs: it ran outside the box');
});

test('[Codex PR 1 r1 F2] a long command still runs in the box: what it leaves behind is gone', { skip }, async () => {
  const { spawnInJob } = await job();
  const pidFile = path.join(root, 'f2-left.pid');
  // 22,000 characters with 11,000 backslashes: the command line fits Windows, its JSON text is over 30,000 characters.
  const long = 'a\\'.repeat(11000) + 'a';
  const r = await closeOf(spawnInJob([process.execPath, '-e', leaves(pidFile), long], { stdio: 'ignore' }));
  assert.equal(r.code, 0, JSON.stringify(r));
  assert.equal(await gone(readPid(pidFile)), true, 'the helper of a long command still runs: it ran outside the box');
});

test('[Codex PR 1 r1 F2] the held run refuses to start on Windows when win-job.mjs is not beside it', { skip }, async () => {
  const alone = path.join(root, 'alone');
  fs.mkdirSync(alone);
  fs.copyFileSync(path.join(scripts, 'test-machine-lock.mjs'), path.join(alone, 'test-machine-lock.mjs'));
  // 2026-12-21 (1.6.5 item 12): its --help helper (and what that imports) goes with it, as proofScripts copies them.
  for (const name of ['help.mjs', 'is-main.mjs']) fs.copyFileSync(path.join(scripts, name), path.join(alone, name));
  const lock = await import(pathToFileURL(path.join(alone, 'test-machine-lock.mjs')).href);
  const marker = path.join(root, 'f2-held-ran.txt');
  const said = [];
  const code = await lock.runHeld([process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`], { stdio: 'ignore', say: (l) => said.push(l) });
  assert.equal(fs.existsSync(marker), false, 'the command ran with no job box: ' + said.join(' | '));
  assert.notEqual(code, 0);
  assert.ok(said.some((l) => /^JOB: /.test(l)), said.join('\n'));
});

test('[Codex PR 1 r1 F4] NODE_OPTIONS reaches the command, never the box\'s own launcher', { skip }, async () => {
  const { spawnInJob } = await job();
  const seen = path.join(root, 'f4-seen.txt');
  const preload = path.join(root, 'f4-preload.cjs');
  fs.writeFileSync(preload, `require('fs').appendFileSync(${JSON.stringify(seen)}, (Object.keys(process.env).some((k) => /^SANAD_JOB_/i.test(k)) ? 'launcher' : 'command') + '\\n');`);
  const r = await closeOf(spawnInJob([process.execPath, '-e', 'process.exit(7)'], { stdio: 'ignore', env: { ...process.env, NODE_OPTIONS: `--require "${preload.replace(/\\/g, '/')}"` } }));   // NODE_OPTIONS reads \ as an escape
  assert.equal(r.code, 7, JSON.stringify(r));
  assert.deepEqual(fs.readFileSync(seen, 'utf8').trim().split('\n'), ['command'], 'the preload ran inside the box\'s launcher');
});

test('[Codex PR 1 r1 F5] a .cmd with no cmd.exe to start it gives its own ENOENT, as before the box', { skip }, async () => {
  const { spawnInJob } = await job();
  const bin = path.join(root, 'f5-bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'sanad-f5-tool.cmd'), '@exit /b 0\r\n');
  // Windows names are one name in any case (Git Bash gives COMSPEC beside ComSpec): each is replaced, not doubled.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:comspec|path)$/i.test(k)));
  Object.assign(env, { PATH: `${bin};${process.env.PATH}`, ComSpec: path.join(root, 'no-such-folder', 'cmd.exe') });
  const r = await closeOf(spawnInJob(['sanad-f5-tool'], { stdio: 'ignore', env }));
  assert.deepEqual(r, { error: 'ENOENT' });
});

// 2026-12-17 (CI on PR 115): PowerShell compiled the box again for every run, about 1.5 s more per run, and the compiles
// loaded GitHub's Windows machine until timed tests failed and gate-4 ran past 15 minutes. Owner's terms: built once per PC
// into Sanad's own state folder, checked against its hash before every use, built again when its source changes, the
// PowerShell box (said in one line) when it cannot be built; never a run without the box.
const sha = (file) => require256(fs.readFileSync(file));
const require256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const said = async (fn) => {
  const lines = [], write = process.stderr.write;
  process.stderr.write = (chunk, ...rest) => { lines.push(String(chunk)); return true; };
  try { return { value: await fn(), lines: lines.join('').split('\n').filter(Boolean) }; } finally { process.stderr.write = write; }
};

test('[CI PR 115] a run starts the box built once in Sanad\'s own state folder, its hash checked, not PowerShell', { skip }, async () => {
  const { jobLaunch } = await job();
  const launch = jobLaunch({ argv: [process.execPath, '-e', '0'] }, { cwd: root });
  const folder = path.join(os.userInfo().homedir, '.claude', 'state', 'win-job');
  assert.equal(path.dirname(launch.file).toLowerCase(), folder.toLowerCase(), launch.file);
  const m = /^box-[0-9a-f]{16}-([0-9a-f]{64})\.exe$/.exec(path.basename(launch.file));
  assert.ok(m, launch.file);
  assert.equal(sha(launch.file), m[1], 'the file run is the file its name names');
  assert.deepEqual(launch.args, []);
  assert.equal(Object.keys(launch.env).some((k) => /^SANAD_JOB_KEEP$/i.test(k)), false, 'the built box changes no value of the environment, so none is put back');
});

test('[CI PR 115] a boxed run costs under 0.5 s more than a run with no box (the number is printed)', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' || skip }, async (t) => {
  const { spawnInJob } = await job();
  const { spawnCommand } = await import(pathToFileURL(path.join(scripts, 'win-command.mjs')).href);
  // Codex CI check note 7: only a run that ended well is timed (a box that fails at once would look fast).
  const time = async (start) => { const s = performance.now(); assert.deepEqual(await closeOf(start()), { code: 0 }); return performance.now() - s; };
  await time(() => spawnInJob([process.execPath, '-e', '0'], { stdio: 'ignore' }));   // a first run may build the box
  let plain = 0, boxed = 0;
  for (let i = 0; i < 5; i++) {
    plain += await time(() => spawnCommand([process.execPath, '-e', '0'], { stdio: 'ignore' }));
    boxed += await time(() => spawnInJob([process.execPath, '-e', '0'], { stdio: 'ignore' }));
  }
  t.diagnostic(`BOX COST: plain ${Math.round(plain / 5)} ms, boxed ${Math.round(boxed / 5)} ms, ${Math.round((boxed - plain) / 5)} ms more per run`);
  assert.ok((boxed - plain) / 5 < 500, `${Math.round((boxed - plain) / 5)} ms more per run`);
});

test('[CI PR 115] a built box whose file does not match its hash is never run: it is removed, said in one line, and built again', { skip }, async () => {
  const { builtBox } = await job();
  const dir = path.join(root, 'box-tamper');
  const first = builtBox({ dir });
  assert.ok(first.file, first.why);
  fs.appendFileSync(first.file, 'x');
  const other = path.join(dir, `box-0000000000000000-${'0'.repeat(64)}.exe`);
  fs.writeFileSync(other, 'not a box');   // built from another source: never read as this one
  const again = await said(() => builtBox({ dir }));
  assert.ok(again.value.file, again.value.why);
  assert.equal(sha(again.value.file), /-([0-9a-f]{64})\.exe$/.exec(again.value.file)[1]);
  assert.equal(fs.existsSync(first.file) && sha(first.file) !== /-([0-9a-f]{64})\.exe$/.exec(first.file)[1], false, 'the changed file is still there to run');
  assert.notEqual(again.value.file, other);
  assert.deepEqual(again.lines.filter((l) => /^JOB: /.test(l)).length, 1, again.lines.join('\n'));
  assert.match(again.lines[0], /does not match its hash; it is not run, it is removed, and the box is built again/);
});

test('[CI PR 115] no compiler: the run still starts in a box (PowerShell\'s), said in one line', { skip }, async () => {
  const { builtBox, jobLaunch } = await job();
  assert.match(builtBox({ dir: path.join(root, 'box-none'), csc: '' }).why, /C# compiler of Windows .* is not on this PC/);
  const pidFile = path.join(root, 'nocsc-left.pid');
  const r = await said(() => jobLaunch({ argv: [process.execPath, '-e', leaves(pidFile)] }, { cwd: root }, { box: () => ({ why: 'no compiler in this test' }) }));
  assert.match(path.basename(r.value.file), /^powershell\.exe$/i);
  assert.deepEqual(r.lines, ['JOB: the box could not be built (no compiler in this test); runs use the PowerShell box, about 1.5 s slower each']);
  const c = spawn(r.value.file, r.value.args, { env: r.value.env, cwd: root, stdio: 'ignore', windowsHide: true });
  assert.deepEqual(await closeOf(c), { code: 0 });
  assert.equal(await gone(readPid(pidFile)), true, 'the helper the command left behind still runs after the PowerShell box ended');
});

// Codex CI check note 1 (owner's term "never a run without the box"): a box that cannot be made starts nothing; before,
// the command ran unwatched. Windows cannot be made to refuse a job, nor PowerShell to fail its compile, on demand, so this
// reads the box's own text: each failure of the box ends with exit 127 before any start of the command.
test('[CI PR 115] a box that cannot be made starts nothing: one JOB line, exit 127 (read from the box\'s text)', { skip }, async () => {
  const { jobLaunch } = await job();
  const ps = jobLaunch({ argv: [process.execPath, '-e', '0'] }, { cwd: root }, { box: () => ({ why: 'PowerShell is asked for in this test' }) });
  const text = Buffer.from(ps.args[ps.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  const failed = text.slice(text.indexOf("'@ } catch {"));
  assert.match(failed, /^'@ \} catch \{\s+\[Console\]::Error\.WriteLine\("JOB: no job box for this run \(.*\); the run does not start"\)\s+exit 127\s+\}/);
  const run = text.slice(text.indexOf('public static int Run('), text.indexOf('public static int Main('));
  const refused = run.indexOf('if (why.Length > 0) { Console.Error.WriteLine("JOB: no job box for this run (" + why + "); the run does not start"); return 127; }');
  assert.ok(refused > 0 && refused < run.indexOf('Process.Start('), run);
});

test('[CI PR 115] a run that is itself inside a job box (as on GitHub\'s machine): its own box still ends what it leaves behind', { skip }, async () => {
  const { spawnInJob } = await job();
  const pidFile = path.join(root, 'nested-left.pid');
  const inner = `import(${JSON.stringify(pathToFileURL(path.join(scripts, 'win-job.mjs')).href)}).then(({ spawnInJob }) => spawnInJob([process.execPath, '-e', ${JSON.stringify(leaves(pidFile))}], { stdio: 'inherit' }).on('close', (code) => setTimeout(() => process.exit(code), 20000)))`;
  const outer = spawnInJob([process.execPath, '-e', inner], { stdio: ['ignore', 'pipe', 'pipe'] });
  mine.push(outer);
  let err = '';
  outer.stderr.on('data', (d) => { err += d; });
  for (let i = 0; i < 100 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await gone(readPid(pidFile)), true, 'the helper of the inner run still runs after the inner run ended');
  assert.equal(outer.exitCode, null, 'the outer run is still going: only the inner box ended its helper');
  assert.doesNotMatch(err, /JOB: /, err);
  outer.kill();
});

// Owner's question 5: does the box change which program a name starts? It did: Claude Code sets
// NoDefaultCurrentDirectoryInExePath, so Node (libuv 1.48 and later) does not look in the run's folder, and the box did.
// Each case runs in its own Sanad process, with and without that value, as the lookup reads that process's own value.
test('[CI PR 115, owner item 5] the box starts the program Node starts for a name, with and without NoDefaultCurrentDirectoryInExePath', { skip }, async () => {
  const here = path.join(root, 'which-here'), onPath = path.join(root, 'which-path');
  fs.mkdirSync(here); fs.mkdirSync(onPath);
  const place = (dir) => { const to = path.join(dir, 'sanad-which.exe'); try { fs.linkSync(process.execPath, to); } catch { fs.copyFileSync(process.execPath, to); } return to.toLowerCase(); };
  const local = place(here), far = place(onPath);
  const probe = path.join(root, 'which-probe.mjs');
  fs.writeFileSync(probe, `
import { spawnInJob } from ${JSON.stringify(pathToFileURL(path.join(scripts, 'win-job.mjs')).href)};
import { spawnCommand } from ${JSON.stringify(pathToFileURL(path.join(scripts, 'win-command.mjs')).href)};
const which = (start) => new Promise((done) => { let out = ''; const c = start(['sanad-which', '-e', 'process.stdout.write(process.execPath)'], { cwd: ${JSON.stringify(here)}, stdio: ['ignore', 'pipe', 'ignore'] }); c.on('error', () => done('ENOENT')); c.stdout.on('data', (d) => { out += d; }); c.on('close', () => done(out.toLowerCase())); });
process.stdout.write(JSON.stringify({ box: await which(spawnInJob), node: await which(spawnCommand) }));
`);
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:path|NoDefaultCurrentDirectoryInExePath)$/i.test(k)));
  const ask = (more) => JSON.parse(execFileSync(process.execPath, [probe], { env: { ...base, PATH: `${onPath};${process.env.PATH}`, ...more }, encoding: 'utf8', windowsHide: true }));
  const noFolder = ask({ NoDefaultCurrentDirectoryInExePath: '1' });
  assert.deepEqual(noFolder, { box: far, node: far }, 'with the value set (as Claude Code sets it), Node starts the one on PATH');
  assert.deepEqual(ask({}), { box: local, node: local }, 'with no such value, Node starts the one in the run\'s folder');
});
