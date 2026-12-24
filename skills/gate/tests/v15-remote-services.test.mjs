// 2026-12-15 (owner, 1.5.0 item 37): "The second PC's idle timer stops the task's test containers after 30 quiet minutes.
// That is fine. The fault: Sanad starts a run there without checking that the services the run needs are up. ... Rule:
// before every run on the second PC, the tool checks that the services this task started are up, starts the stopped ones,
// and holds them for the length of the run, by itself. A run never starts against a stopped service; if a service cannot
// be started, the run is not started and one line says which service and why. The idle timer itself does not change.
// Test: a run asked for while a needed service is stopped starts the service first; a service that cannot start gives the
// one-line stop and no failed-run record."
// The second PC here is a fake `ssh` on PATH that plays it from files beside it (the database's state, the hold file) and
// writes down every call; nothing reaches a real host. The owner's ask for the second PC is the fixture's record
// (second-pc-fixture.mjs) in this test's own temp task and state folders. Each run there is an ssh check through
// evidence.mjs (its program: Node under the name ssh, which writes RUN to the same call log), a sync (remote-sync.sh) or a
// proof (red-proof.mjs, which syncs first).
import './safe-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const remoteDir = path.resolve(here, '..', '..', '..', 'scripts', 'remote');
const evidenceFile = path.resolve(here, '..', 'scripts', 'evidence.mjs');
const redProofFile = path.resolve(here, '..', 'scripts', 'red-proof.mjs');

// Git's own bash and its tools (`bash` on PATH can be the WSL launcher on Windows).
function gitBash() {
  if (process.platform !== 'win32') return { exe: 'bash', tools: '' };
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
    const tools = path.resolve(exec, '..', '..', '..', 'usr', 'bin');
    if (fs.existsSync(path.join(tools, 'bash.exe'))) return { exe: path.join(tools, 'bash.exe'), tools };
  } catch { /* no git on PATH: fall back to PATH */ }
  return { exe: 'bash', tools: '' };
}
const BASH = gitBash();

// The second PC. db-state: "<status> <restarts> <health>"; db-stuck: its start command leaves it stopped.
// 2026-12-16 (Codex review PR 113, families 16 and 17): the hold is one encoded PowerShell command there (read, compare
// and write under a lock); this fake keeps the command it got (hold-cmd.txt) and answers that another task's later hold
// (2099) is kept. A stopped database this task started is started by its recorded name (docker start db), never by its Up.
// 2026-12-16 round 2 (family 16): an inspection that asks for {{.Name}} (docker inspect --type container) gets "/db " first,
// as docker prints a container's name.
const FAKE_SSH = `#!/usr/bin/env bash
d="$(dirname "$0")"
cmd="\${@: -1}"
echo "ssh $cmd" >> "$d/calls.log"
case "$cmd" in
  "echo ok") echo ok ;;
  *"docker info"*) echo 27.1.0 ;;
  *"docker inspect"*" db") case "$cmd" in *'{{.Name}}'*) printf '/db ' ;; esac; cat "$d/db-state" ;;
  "docker start db") ls -A "$SANAD_CHECK_LOCK_DIR" 2>/dev/null | wc -l | tr -d ' ' > "$d/locks-at-start"; [ -f "$d/db-stuck" ] || echo 'running 0 healthy' > "$d/db-state" ;;
  *"docker logs --tail 20 db"*) echo 'mysqld: cannot open the data folder' ;;
  "powershell "*-EncodedCommand*) printf '%s\\n' "$cmd" > "$d/hold-cmd.txt"; echo 'KEPT 2099-01-01T00:00:00Z' ;;
  *) exit 1 ;;
esac
`;
// The hold time a run asked for: the $u of the encoded PowerShell command the fake got last.
const HOLD_CALL = /^ssh powershell -NoProfile -NonInteractive -EncodedCommand /;
function askedHold(s) {
  const cmd = fs.readFileSync(path.join(s.bin, 'hold-cmd.txt'), 'utf8').trim();
  const script = Buffer.from(cmd.split(' ').pop(), 'base64').toString('utf16le');
  const m = /^\$u = '(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)'$/m.exec(script);
  assert.ok(m, 'the hold command names the time it holds to: ' + script);
  return m[1];
}
// Every other program the scripts call on the way: written down, and failing.
const FAKE = (name) => `#!/usr/bin/env bash\necho "${name} $*" >> "$(dirname "$0")/calls.log"\nexit 1\n`;

const keep = {};
for (const k of ['SANAD_STATE_DIR', 'SANAD_CHECK_LOCK_DIR', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'PATH', 'Path']) keep[k] = process.env[k];
test.after(() => { for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

function setup() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-remote-services-')));
  const bin = path.join(root, 'bin'), repo = path.join(root, 'repo'), state = path.join(root, 'state'), out = path.join(root, 'evidence');
  for (const d of [bin, repo, state, out]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(bin, 'ssh'), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'scp'), FAKE('scp'), { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'gitconfig'), '');
  // This process and every child read the test's own state, locks and an empty global git config.
  process.env.SANAD_STATE_DIR = state;
  process.env.SANAD_CHECK_LOCK_DIR = path.join(state, 'check-locks');
  process.env.GIT_CONFIG_GLOBAL = path.join(root, 'gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  for (const k of Object.keys(process.env)) if (k.toUpperCase() === 'PATH' && k !== 'PATH') delete process.env[k];
  process.env.PATH = [bin, BASH.tools, path.dirname(process.execPath), keep.PATH || keep.Path].filter(Boolean).join(path.delimiter);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'core.autocrlf', 'false');
  for (const [k, v] of [['sanad.remoteHost', 'pc2'], ['sanad.remoteRepo', 'C:/repos/App'], ['sanad.remoteDbUp', 'DB-UP'], ['sanad.remoteDbContainer', 'db']]) git('config', k, v);
  fs.writeFileSync(path.join(repo, 'app.js'), 'export const value = 1;\n');
  git('add', 'app.js'); git('commit', '-qm', 'one');
  const { notes } = askSecondPc(repo, { state });
  const db = (row) => fs.writeFileSync(path.join(bin, 'db-state'), row + '\n');
  const calls = () => { try { return fs.readFileSync(path.join(bin, 'calls.log'), 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; } };
  const forget = () => fs.rmSync(path.join(bin, 'calls.log'), { force: true });
  const bash = (script, ...args) => {
    const r = spawnSync(BASH.exe, [path.join(remoteDir, script), ...args], { cwd: repo, env: { ...process.env, PREFLIGHT_STEP_SECONDS: '0', SANAD_SYNC_RETRY_SECONDS: '0' }, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: ((r.stdout || '') + (r.stderr || '')).replace(/\r/g, '') };
  };
  const done = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, bin, repo, state, out, notes, git, db, calls, forget, bash, done };
}

// The task brings its database up once (the proof's `remote-preflight.sh --db`), which records it for the task. Then the
// idle timer stops it: the database is exited when the next run is asked for.
function startedThenStopped(s) {
  s.db('running 0 healthy');
  const pre = s.bash('remote-preflight.sh', '--db');
  assert.equal(pre.code, 0, pre.out);
  assert.match(pre.out, /^READY pc2 docker 27\.1\.0 db db healthy \(held until /m);
  // 2026-12-16 (Codex review PR 113, family 16): one record file per service, with its exact container name.
  const file = path.join(s.notes, 'remote-services', 'db.json');
  assert.ok(fs.existsSync(file), 'the service this task started is recorded in its notes folder: ' + pre.out);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).container, 'db', 'the record names the database');
  s.db('exited 0 -');
  s.forget();
}

// The ssh check of evidence.mjs: Node under the name ssh, so it can run; its `-e` writes RUN to the fake's call log.
function sshCheck(s) {
  const program = path.join(s.root, process.platform === 'win32' ? 'ssh.exe' : 'ssh');
  if (!fs.existsSync(program)) { fs.copyFileSync(process.execPath, program); if (process.platform !== 'win32') fs.chmodSync(program, 0o755); }
  return { program };
}
async function folderThere(repo) {
  const { taskThere } = await import(pathToFileURL(path.join(remoteDir, 'second-pc.mjs')).href);
  return taskThere(repo).folder.replace(/\//g, '\\');
}
const runArgs = (s, win) => ['-e', `require('node:fs').appendFileSync(${JSON.stringify(path.join(s.bin, 'calls.log'))}, 'RUN\\n')`, 'pc2', `cd /d ${win}\\Server && dotnet test`];

test('[item 37] a check on the second PC asked for while the task\'s database is stopped: the database is started and held first, then the check runs', async () => {
  const s = setup();
  try {
    startedThenStopped(s);
    // Another task's longer hold is on the machine (the fake answers KEPT 2099): it is kept, never shortened.
    const { runCommand } = await import(pathToFileURL(evidenceFile).href);
    const { program } = sshCheck(s);
    const win = await folderThere(s.repo);
    const tree = s.git('rev-parse', 'HEAD^{tree}');
    const said = [];
    const result = await runCommand({ executable: program, args: runArgs(s, win), cwd: s.repo, outputRoot: s.out, note: (l) => said.push(l),
      remoteProbe: () => ({ tree, dirty: '' }) });
    assert.equal(result.status, 'passed', JSON.stringify(result));
    const calls = s.calls();
    // 2026-12-16 (Codex review PR 113, families 16 and 17): started by its recorded name, and held by the one hold command.
    const up = calls.indexOf('ssh docker start db'), run = calls.indexOf('RUN');
    assert.ok(up >= 0, 'the stopped database was started: ' + calls.join(' | '));
    assert.ok(!calls.includes('ssh DB-UP'), 'never by the Up command: ' + calls.join(' | '));
    assert.ok(run > up, 'the check ran after the database was up: ' + calls.join(' | '));
    assert.ok(calls.slice(0, run).some((c) => HOLD_CALL.test(c)), 'the hold was asked for before the run: ' + calls.join(' | '));
    assert.ok(askedHold(s) < '2099-01-01T00:00:00Z', 'the run asked for a hold shorter than the one there, which the answer KEPT');
    assert.ok(said.includes('REMOTE SERVICES: db was exited; started before the run'), said.join('\n'));
    assert.ok(said.some((l) => /^REMOTE SERVICES: up — pc2 docker 27\.1\.0 db db healthy \(held until 2099-01-01T00:00:00Z\)$/.test(l)), said.join('\n'));
  } finally { s.done(); }
});

test('[item 37] the hold lasts the length of the run: the check\'s time limit plus 10 minutes, when no longer hold is there', async () => {
  const s = setup();
  try {
    startedThenStopped(s);
    fs.rmSync(path.join(s.bin, 'hold-cmd.txt'), { force: true });
    const { runCommand } = await import(pathToFileURL(evidenceFile).href);
    const { program } = sshCheck(s);
    const win = await folderThere(s.repo);
    const tree = s.git('rev-parse', 'HEAD^{tree}');
    const asked = Date.now();
    const runLength = 50 * 60000;   // the run's own limit, as a spec gives it; nothing here waits that long
    const result = await runCommand({ executable: program, args: runArgs(s, win), cwd: s.repo, outputRoot: s.out, timeoutMs: runLength,
      remoteProbe: () => ({ tree, dirty: '' }) });
    assert.equal(result.status, 'passed', JSON.stringify(result));
    // 2026-12-16 (Codex review PR 113, family 17): the time the run's one hold command asks for (its $u).
    const until = Date.parse(askedHold(s));
    assert.ok(until >= asked + 59 * 60000, `held for the run's 50 minutes plus 10: until ${new Date(until).toISOString()}`);
  } finally { s.done(); }
});

// 2026-12-16 (Codex check fev, evidence.mjs:642, family 17): the time the services take to come up is never taken from the
// source lock (the lock that refuses an edit while the check runs). The lock is taken once the services are up, just
// before the command starts, so it lasts the check's own time limit plus its minute from then.
test('[family 17] the source lock is taken after the services are up, so its time covers the whole check', async () => {
  const s = setup();
  try {
    startedThenStopped(s);
    const { runCommand } = await import(pathToFileURL(evidenceFile).href);
    const { program } = sshCheck(s);
    const win = await folderThere(s.repo);
    const tree = s.git('rev-parse', 'HEAD^{tree}');
    const seen = path.join(s.root, 'lock-seen.json');
    const look = `const fs = require('node:fs'), d = ${JSON.stringify(process.env.SANAD_CHECK_LOCK_DIR)};`
      + ` const locks = fs.readdirSync(d).map((f) => JSON.parse(fs.readFileSync(d + '/' + f, 'utf8')).expiresAt);`
      + ` fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ now: Date.now(), locks }));`;
    const limit = 5 * 60000;
    const result = await runCommand({ executable: program, args: ['-e', look, 'pc2', `cd /d ${win}\\Server && dotnet test`], cwd: s.repo, outputRoot: s.out,
      timeoutMs: limit, remoteProbe: () => ({ tree, dirty: '' }) });
    assert.equal(result.status, 'passed', JSON.stringify(result));
    assert.equal(fs.readFileSync(path.join(s.bin, 'locks-at-start'), 'utf8').trim(), '0', 'no source lock while the services come up');
    const { now, locks } = JSON.parse(fs.readFileSync(seen, 'utf8'));
    assert.equal(locks.length, 1, 'the check holds its one lock while it runs');
    assert.ok(Date.parse(locks[0]) >= now + limit + 55000, `the lock lasts the check's limit and its minute from the check's start: ${locks[0]}`);
  } finally { s.done(); }
});

test('[item 37] a database that cannot start: one REMOTE SERVICES line, the check never runs, and no receipt or failed-run record is written', async () => {
  const s = setup();
  try {
    startedThenStopped(s);
    fs.writeFileSync(path.join(s.bin, 'db-stuck'), '');
    const { program } = sshCheck(s);
    const win = await folderThere(s.repo);
    // The CLI, as Sanad runs a check.
    const spec = path.join(s.root, 'check.json');
    fs.writeFileSync(spec, JSON.stringify({ executable: program, args: runArgs(s, win), cwd: s.repo, outputRoot: s.out }));
    const r = spawnSync(process.execPath, [evidenceFile, '--spec', spec], { cwd: s.repo, env: { ...process.env, PREFLIGHT_STEP_SECONDS: '0' }, encoding: 'utf8', windowsHide: true });
    const out = ((r.stdout || '') + (r.stderr || '')).replace(/\r/g, '');
    const lines = out.split('\n').filter((l) => l.startsWith('REMOTE SERVICES:'));
    assert.deepEqual(lines, ['REMOTE SERVICES: db could not start — it is exited on two polls; the run was not started'], out);
    assert.equal(r.status, 2, out);
    assert.ok(!out.split('\n').some((l) => /^CHECK_(?:COMPLETED|FAILED) /.test(l)), 'no receipt line: ' + out);
    // 2026-12-16 (Codex review PR 113, family 16): the start of a recorded container is docker start of its name.
    assert.ok(s.calls().includes('ssh docker start db'), 'the start was tried: ' + s.calls().join(' | '));
    assert.ok(!s.calls().includes('RUN'), 'the check never ran');
    assert.deepEqual(fs.readdirSync(s.out), [], 'no receipt folder (metadata.json) in the evidence output');
    let locks = [];
    try { locks = fs.readdirSync(process.env.SANAD_CHECK_LOCK_DIR); } catch { /* never made */ }
    assert.deepEqual(locks, [], 'no check lock left');
  } finally { s.done(); }
});

test('[item 37] a sync before a run: a stopped database is started before anything is sent; one that cannot start stops the sync (exit 12) with the one line', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    // Startable: it comes up before the sync sends its copy. (1.6.8 item 1: no sync starts with a git fetch any more.)
    const ok = s.bash('remote-sync.sh');
    let calls = s.calls();
    // 2026-12-16 (Codex review PR 113, family 16): the start of a recorded container is docker start of its name.
    const up = calls.indexOf('ssh docker start db'), sent = calls.findIndex((c) => /^scp /.test(c));
    assert.ok(up >= 0 && sent > up, 'started before the sync sent anything: ' + calls.join(' | '));
    assert.match(ok.out, /^REMOTE SERVICES: db was exited; started before the run$/m, ok.out);

    // It cannot start: the sync stops before anything is sent, with no SYNCED line, so no run starts there.
    s.db('exited 0 -');
    fs.writeFileSync(path.join(s.bin, 'db-stuck'), '');
    s.forget();
    const stopped = s.bash('remote-sync.sh');
    assert.equal(stopped.code, 12, stopped.out);
    assert.deepEqual(stopped.out.split('\n').filter((l) => l.startsWith('REMOTE SERVICES:')), ['REMOTE SERVICES: db could not start — it is exited on two polls; the run was not started'], stopped.out);
    assert.doesNotMatch(stopped.out, /^SYNCED /m);
    calls = s.calls();
    assert.ok(!calls.some((c) => /git fetch|^scp /.test(c)), 'nothing was sent: ' + calls.join(' | '));
  } finally { s.done(); }
});

// On Windows the proof's sync puts Git's own tools (its real ssh.exe) first on PATH, so the fake second PC is never
// reached there; the sync's stop is proved on Windows by the sync test above, and the proof's answer to it here.
test('[item 37] a proof on the second PC whose database cannot start leaves no proof entry', { skip: process.platform === 'win32' && 'the proof\'s sync finds Git\'s real ssh.exe before the fake second PC' }, async () => {
  const s = setup();
  try {
    startedThenStopped(s);
    fs.writeFileSync(path.join(s.bin, 'db-stuck'), '');
    fs.writeFileSync(path.join(s.repo, 'app.js'), 'export const value = 2;\n');
    fs.writeFileSync(path.join(s.repo, 'a.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { value } from './app.js';\ntest('two', () => assert.equal(value, 2));\n");
    s.git('add', 'app.js', 'a.test.mjs'); s.git('commit', '-qm', 'fix');
    const r = spawnSync(process.execPath, [redProofFile, '--repo', s.repo, '--old', 'HEAD~1', '--files', 'app.js', '--then-green', '--', 'node', '--test', 'a.test.mjs'],
      { cwd: s.repo, env: { ...process.env, PREFLIGHT_STEP_SECONDS: '0', SANAD_SYNC_RETRY_SECONDS: '0' }, encoding: 'utf8', windowsHide: true });
    const out = ((r.stdout || '') + (r.stderr || '')).replace(/\r/g, '');
    assert.equal(r.status, 2, out);
    assert.match(out, /RED-PROOF: the test machine was not synced/, out);
    // 2026-12-16 (Codex review PR 113, family 16): the start of a recorded container is docker start of its name.
    assert.ok(s.calls().includes('ssh docker start db'), 'the start was tried: ' + s.calls().join(' | '));
    assert.ok(!s.calls().some((c) => /red-proof\.mjs|^scp /.test(c)), 'no proof was sent: ' + s.calls().join(' | '));
    const { readRecord } = await import(pathToFileURL(path.resolve(here, '..', 'scripts', 'proof-record.mjs')).href);
    const rec = readRecord(s.repo);
    assert.deepEqual(Object.keys((rec && rec.entries) || {}), [], 'no proof entry, failed or other: ' + JSON.stringify(rec));
  } finally { s.done(); }
});
