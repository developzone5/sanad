// 2026-12-11 (owner, PR 1 items 3 and 10), the shell scripts of the second PC.
// Item 3: "Sanad uses the second PC only when I type in plain English that I want it, and only for that task. Without that
// sentence all work runs on this PC, even when the settings name a second PC." remote-sync.sh, remote-preflight.sh,
// remote-web.sh start and orca-launch.sh ask second-pc.mjs first: not asked, they print the NO-REMOTE line and exit 3
// before any ssh, scp, orca or curl call.
// Item 10: "the process that holds a lock touches the lock file every few seconds; a lock not touched for 15 seconds is
// dead." remote-sync.sh's lock of a live process that has not touched it for 20 s is taken over; a lock touched just now
// is waited for.
// The ssh, scp, orca and curl here are fakes that write down each call; nothing reaches a real host.
import '../../skills/gate/tests/safe-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { askSecondPc } from '../../skills/gate/tests/second-pc-fixture.mjs';

const remote = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'remote');
// 1.6.4 item 6: with a task the second PC is on by default; the owner's "not on pc2" for this task turns it off.
const NOT_ASKED = 'NO-REMOTE: the owner said not to use the second PC in this task; run on this PC.';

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

// Each fake writes its name and arguments to bin/calls.log. ssh answers "echo ok" only; every other call fails.
const FAKE = (name) => `#!/usr/bin/env bash\necho "${name} $*" >> "$(dirname "$0")/calls.log"\n${name === 'ssh' ? 'case "${@: -1}" in "echo ok") echo ok; exit 0 ;; esac\n' : ''}exit 1\n`;

function setup() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-second-pc-scripts-')));
  const bin = path.join(root, 'bin'), repo = path.join(root, 'repo'), state = path.join(root, 'state');
  for (const d of [bin, repo, state]) fs.mkdirSync(d);
  for (const name of ['ssh', 'scp', 'orca', 'curl']) fs.writeFileSync(path.join(bin, name), FAKE(name), { mode: 0o755 });
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_SYNC_RETRY_SECONDS: '0' };
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  for (const [k, v] of [['sanad.remoteHost', 'pc2'], ['sanad.remoteRepo', 'C:/repos/App'], ['sanad.remoteWebUp', 'START-WEB'], ['sanad.remoteWebPorts', '39433'], ['sanad.remoteDbUp', 'DB-UP'], ['sanad.remoteDbContainer', 'db']]) git('config', k, v);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git('add', 'a.txt'); git('commit', '-qm', 'one');
  // The task, with the owner's "not on pc2" (1.6.4 item 6: a task alone now uses the second PC by default).
  askSecondPc(repo, { state, asked: false, off: true });
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = [bin, BASH.tools, path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter);
  const run = (script, ...args) => {
    const r = spawnSync(BASH.exe, [path.join(remote, script), ...args], { cwd: repo, env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), said: r.stdout || '' };
  };
  const calls = () => { try { return fs.readFileSync(path.join(bin, 'calls.log'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const ask = () => askSecondPc(repo, { state });
  const done = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, repo, state, env, run, calls, ask, done };
}

test('not asked for in this task: sync, preflight, the web start and an agent launch say NO-REMOTE (exit 3) and call nothing there; once asked, the sync and the launch go on there', () => {
  const s = setup();
  try {
    for (const [script, ...args] of [['remote-sync.sh'], ['remote-sync.sh', '--project'], ['remote-preflight.sh'], ['remote-preflight.sh', '--db'], ['remote-web.sh', 'start'], ['orca-launch.sh', '--role', 'review', 'env', 'C:/w', 'C:/b.md']]) {
      const r = s.run(script, ...args);
      const name = [script, ...args].join(' ');
      assert.equal(r.code, 3, name + ': ' + r.out);
      // 2026-12-23: what the script itself says. Git's bash on GitHub's Windows wrote a warning of its own after it ("could not find /tmp").
      assert.equal(r.said.trim().split(/\r?\n/).pop(), NOT_ASKED, name + ': ' + r.out);
      assert.deepEqual(s.calls(), [], name + ': no ssh, scp, orca or curl call');
    }
    // Asked for in this task (same folder, same saved host): the sync and the agent launch go on to the second PC.
    s.ask();
    const launch = s.run('orca-launch.sh', '--role', 'review', 'env', 'C:/w', 'C:/b.md');
    assert.doesNotMatch(launch.out, /NO-REMOTE/, launch.out);
    assert.ok(s.calls().some((c) => c.startsWith('ssh ')), 'the launch reached ssh: ' + s.calls().join(' | '));
    const sync = s.run('remote-sync.sh');
    assert.doesNotMatch(sync.out, /NO-REMOTE/, sync.out);
    assert.ok(s.calls().some((c) => / pc2 echo ok$/.test(c)), 'the sync asked pc2: ' + s.calls().join(' | '));
  } finally { s.done(); }
});

// A process that stays alive until it is stopped: its id is taken, in bash's own numbering (Git Bash on Windows too).
function liveBash() {
  const child = spawn(BASH.exe, ['-c', 'echo $$; while :; do sleep 1; done'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const pid = new Promise((resolve) => { let out = ''; child.stdout.on('data', (d) => { out += d; if (out.includes('\n')) resolve(out.trim()); }); });
  return { pid, stop: () => child.kill() };
}
function syncAsync(s) {
  const child = spawn(BASH.exe, [path.join(remote, 'remote-sync.sh')], { cwd: s.repo, env: s.env, windowsHide: true });
  let out = '', code;
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const ended = new Promise((resolve) => child.on('close', (c) => { code = c; resolve(); }));
  return { ended, out: () => out, code: () => code, kill: () => child.kill() };
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('the sync lock of a live process that has not touched it for 20 s is taken over; one touched just now is waited for', async () => {
  const s = setup();
  const holder = liveBash();
  const lock = path.join(s.state, 'remote-sync.lock');
  try {
    s.ask();
    const pid = await holder.pid;
    // Stale: the holder's id is taken, but the lock was last touched 20 s ago.
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), pid + '\n');
    const old = new Date(Date.now() - 20000);
    fs.utimesSync(path.join(lock, 'pid'), old, old);
    const stale = s.run('remote-sync.sh');
    assert.notEqual(stale.code, null, 'the sync ended');
    assert.doesNotMatch(stale.out, /another sync from this machine/);
    assert.ok(s.calls().some((c) => / pc2 echo ok$/.test(c)), 'it went on past the lock: ' + stale.out);
    assert.equal(fs.existsSync(lock), false, 'the sync took the lock and let it go');

    // Fresh: the same live id, the lock touched just now. The sync waits for it.
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), pid + '\n');
    // The sync asks whether pc2 answers ("echo ok") before it takes the lock; the work there comes after the lock.
    const work = () => s.calls().filter((c) => !/ echo ok$/.test(c));
    const before = work().length;
    const sync = syncAsync(s);
    try {
      await pause(4000);
      assert.equal(sync.code(), undefined, 'still waiting: ' + sync.out());
      assert.equal(fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim(), pid, 'the lock was not taken over');
      assert.equal(work().length, before, 'nothing ran there while it waited');
      fs.rmSync(lock, { recursive: true, force: true });
      await sync.ended;
      assert.doesNotMatch(sync.out(), /another sync from this machine/);
      assert.ok(work().length > before, 'it went on once the lock was gone: ' + sync.out());
    } finally { sync.kill(); }
  } finally { holder.stop(); s.done(); }
});
