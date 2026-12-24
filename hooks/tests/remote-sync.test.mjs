import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { askSecondPc } from '../../skills/gate/tests/second-pc-fixture.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'remote', 'remote-sync.sh');

// Git's own bash and its tools (see remote-preflight.test.mjs: `bash` on PATH can be the WSL launcher).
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

// A fake test machine. Its clone holds ONE bundle file name, as the real one does: the copy puts it
// there, the fetch reads it and deletes it. A fetch that finds no bundle fails.
// 2026-11-14: each fetch is logged with its time in bin/<kind>-calls, and the first N fetches of a kind
// fail when bin/<kind>-fails holds N (a fetch that drops once, as one did on the real test machine).
const FAKE_SSH = `#!/usr/bin/env bash
d="$(dirname "$0")"
cmd="\${@: -1}"
attempt() { date +%s >> "$d/$1-calls"; [ "$(wc -l < "$d/$1-calls")" -gt "$(cat "$d/$1-fails" 2>/dev/null || echo 0)" ]; }
[ -f "$d/down" ] && exit 255
case "$cmd" in
  "echo ok") echo ok ;;
  *"sanad-task-folder.mjs"*" prepare "*) echo "$cmd" >> "$d/prepare-calls"; cat "$d/prepare-extra" 2>/dev/null; echo "TREE $(cat "$d/tree")" ;;
  *"sanad-task-folder.mjs"*" remove "*) echo "$cmd" >> "$d/remove-calls"; echo "REMOVED C:/repos/App-sanad-gone-abc123" ;;
  *"--untracked-files=no"*) : ;;
  *"status --porcelain"*) cat "$d/status" 2>/dev/null || : ;;   # a clean folder is an empty answer, and no error
  *"cat-file -t "*) [ -f "$d/has-base" ] && echo commit ;;
  *"fetch -q origin"*) attempt origin || exit 1; touch "$d/has-base" ;;
  *"sanad-run.bundle"*) attempt bundle || exit 1; mv "$d/bundle" "$d/taken.$$" 2>/dev/null || exit 1 ;;
  *"checkout -q --detach"*) : ;;
  *"rev-parse HEAD"*) cat "$d/tree" ;;
  *) exit 1 ;;
esac
`;
// The copy waits a few seconds for a second copy: two syncs that run at the same time always meet here,
// and then only one of them finds the bundle. A sync that runs alone goes on after the wait.
const FAKE_SCP = `#!/usr/bin/env bash
d="$(dirname "$0")"
case "$*" in *task-folder.mjs*|*raised-run.mjs*) echo "$*" >> "$d/tool-copies"; exit 0 ;; esac
touch "$d/bundle" "$d/scp.$$"
# bin/hold: the copy goes on only when the other sync has looked at the lock's holder (at most 60 s).
if [ -f "$d/hold" ]; then for i in $(seq 1 300); do [ -f "$d/looks" ] && break; sleep 0.2; done; fi
for i in $(seq 1 25); do
  [ "$(ls "$d"/scp.* 2>/dev/null | wc -l)" -ge 2 ] && break
  sleep 0.2
done
`;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-sync-'));
  const bin = path.join(root, 'bin'), repo = path.join(root, 'repo'), state = path.join(root, 'state');
  for (const d of [bin, repo, state]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(bin, 'ssh'), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'scp'), FAKE_SCP, { mode: 0o755 });
  // Only this test's settings: the real global ones (this machine has a remote) must not leak in.
  // 2026-12-16 (Codex review PR 113, wave 2): the check locks are this test's own folder (checkLock below writes there),
  // named outright: a SANAD_CHECK_LOCK_DIR the runner set (pc2-test.sh, safe-env.mjs) sent the sync's reader elsewhere.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_CHECK_LOCK_DIR: path.join(state, 'check-locks') };
  delete env.SANAD_SYNC_RETRY_SECONDS; // the script's own pause unless a test sets one
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'sanad.remoteHost', 'pc2'); git('config', 'sanad.remoteRepo', 'C:/repos/App');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git('add', 'a.txt'); git('commit', '-qm', 'one');
  // 2026-12-11 (PR 1 item 3): the second PC is used only when the owner asked for it in this task.
  askSecondPc(repo, { state });
  fs.writeFileSync(path.join(bin, 'tree'), git('rev-parse', 'HEAD^{tree}') + '\n');
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = [bin, BASH.tools, process.env.PATH].filter(Boolean).join(path.delimiter);
  const run = (extra = {}, args = []) => new Promise((resolve) => {
    const child = spawn(BASH.exe, [script, ...args], { cwd: repo, env: { ...env, ...extra }, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
  return { root, state, run, git, repo };
}
// 2026-12-06 (part 2): a task's sync goes to its own folder beside the clone; --project keeps the clone (the app).
const TASK = String.raw`C:/repos/App-sanad-[\w.-]+-[0-9a-f]{6}`;
const PROJECT = ['--project'];

// The times (seconds) of the fake test machine's fetches of one kind: 'origin' or 'bundle'.
function fetchTimes(root, kind) {
  try { return fs.readFileSync(path.join(root, 'bin', kind + '-calls'), 'utf8').trim().split(/\s+/).filter(Boolean).map(Number); }
  catch { return []; }
}
const count = (text, re) => (text.match(re) || []).length;

// 2026-11-11 (LRK-843): the server's proof and the page's proof started together. Both syncs used the one
// bundle name; the first fetch deleted the bundle the second was about to fetch: "FAILED: fetch the bundle".
test('two syncs started together both finish: the second waits for the first', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const { root, state, run } = setup();
  try {
    const results = await Promise.all([run(), run()]);
    for (const r of results) {
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, new RegExp(`^SYNCED pc2:${TASK} [0-9a-f]{40} tree [0-9a-f]{40}$`, 'm'));
      assert.doesNotMatch(r.out, /RETRY/, 'a fetch that works the first time is not tried again');
    }
    assert.equal(fs.existsSync(path.join(state, 'remote-sync.lock')), false, 'the lock is gone when both are done');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-20 (owner, 1.6.3): the test above failed once on GitHub with "RETRY / FAILED: fetch the bundle" after 5.5 s:
// the copy had not waited its 5 s alone, so both syncs were inside the lock. A waiter read every exit 1 of its look at the
// holder as "the holder is dead", and 1 is also how Node ends on an error of its own. Here that look always ends so. The
// first sync is held in its copy until the second has looked, so the two meet at the lock on a machine of any speed.
test('a waiting sync whose look at the holder ends with an error never takes the lock of a sync that works', async () => {
  const { root, run } = setup();
  try {
    fs.writeFileSync(path.join(root, 'bin', 'node'), `#!/usr/bin/env bash
case "$*" in *heartbeat.cjs*) echo x >> "$(dirname "$0")/looks"; echo "Error: no memory" >&2; exit 1 ;; esac
exec "${process.execPath.replace(/\\/g, '/')}" "$@"
`, { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'bin', 'hold'), '');
    const results = await Promise.all([run(), run()]);
    for (const r of results) {
      assert.equal(r.code, 0, r.out);
      assert.doesNotMatch(r.out, /RETRY/, 'one sync at a time: each one finds its own bundle');
    }
    assert.ok(fs.existsSync(path.join(root, 'bin', 'looks')), 'the second sync did look at the holder');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// 2026-11-12: every worktree of a repository shares the ONE clone on the test machine. A sync from a
// second task changed the code under the first task's running suite (or under its browser-check app),
// and the first task still got "passed". The sync now refuses while another task holds the clone.
function checkLock(state, { toplevel, pid = process.pid, minutes = 10,
  command = 'C:/Windows/System32/OpenSSH/ssh.exe -o BatchMode=yes pc2 cd /d C:\\repos\\App\\Server && dotnet test' }) {
  const dir = path.join(state, 'check-locks');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, Math.random().toString(16).slice(2) + '.json'), JSON.stringify({ toplevel, pid,
    startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + minutes * 60000).toISOString(), command }));
}

test("a sync is refused while another task's check runs in the test machine's clone", async () => {
  const { root, state, run } = setup();
  try {
    checkLock(state, { toplevel: 'C:/work/other-task' });
    const r = await run({}, PROJECT);
    assert.equal(r.code, 11, r.out);
    assert.match(r.out, /^REMOTE-BUSY: a check of C:\/work\/other-task is running in pc2:C:\/repos\/App/m);
    assert.doesNotMatch(r.out, /SYNCED/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("this folder's own check, a check that is gone or expired, and a check outside the clone do not block a sync", async () => {
  const { root, state, run } = setup();
  try {
    checkLock(state, { toplevel: path.join(root, 'repo') });
    checkLock(state, { toplevel: 'C:/work/other-task', pid: 999999 });
    checkLock(state, { toplevel: 'C:/work/other-task', minutes: -1 });
    checkLock(state, { toplevel: 'C:/work/other-task', command: 'ssh pc2 cd /d C:\\repos\\Else && dotnet test' });
    checkLock(state, { toplevel: 'C:/work/other-task', command: 'node node_modules/vitest/vitest.mjs run' });
    // 2026-12-06: a check in another task's own folder (App-sanad-…) is not in the clone App.
    checkLock(state, { toplevel: 'C:/work/other-task', command: 'ssh pc2 cd /d C:\\repos\\App-sanad-other-abc123\\Server && dotnet test' });
    const r = await run({}, PROJECT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^SYNCED /m);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("a sync is refused while another task's browser-check app is served from the clone, not for its own app or a dead link", async () => {
  const { root, state, run } = setup();
  try {
    const owner = path.join(state, 'remote-web-pc2.owner'), link = path.join(state, 'remote-web-pc2.link');
    fs.writeFileSync(owner, 'C:/work/other-task\n');
    fs.writeFileSync(link, `1 ${process.pid} 3000 5050\n`);
    const other = await run({}, PROJECT);
    assert.equal(other.code, 11, other.out);
    assert.match(other.out, /^REMOTE-BUSY: the browser-check app of C:\/work\/other-task is served from pc2:C:\/repos\/App/m);
    // The command that stops it names the plugin's own remote-web.sh by its absolute path (2026-12-10, plugin PR).
    assert.match(other.out, /remote-web\.sh"? stop/);

    fs.writeFileSync(link, '1 999999 3000 5050\n');
    assert.equal((await run({}, PROJECT)).code, 0, 'a link that is gone holds nothing');

    fs.writeFileSync(owner, path.join(root, 'repo') + '\n');
    fs.writeFileSync(link, `1 ${process.pid} 3000 5050\n`);
    assert.equal((await run({}, PROJECT)).code, 0, 'its own app does not block its own sync');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('files on the test machine that are not in git make its clone dirty: they would be compiled into the run', async () => {
  const { root, run } = setup();
  try {
    fs.writeFileSync(path.join(root, 'bin', 'status'), '?? Server/Leftover.cs\n');
    const r = await run({}, PROJECT);
    assert.equal(r.code, 5, r.out);
    assert.match(r.out, /^REMOTE-DIRTY: /m);
    assert.match(r.out, /Leftover\.cs/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a lock left by a sync that is gone is taken over at once', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const { root, state, run } = setup();
  try {
    fs.mkdirSync(path.join(state, 'remote-sync.lock'));
    fs.writeFileSync(path.join(state, 'remote-sync.lock', 'pid'), '999999\n');
    const started = Date.now();
    const r = await run();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^SYNCED /m);
    assert.ok(Date.now() - started < 30000, 'no long wait for a process that is gone');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// 2026-11-14: a proof stopped on "FAILED: git fetch on pc2", and the same sync a minute later worked.
// Each fetch on the test machine is now tried once more after a short pause.
// 2026-12-24 (1.6.8 item 1): the clone's origin is fetched only when the base is missing there, so these repositories have one
// (`based`), and a second failure stops nothing: the copy brings what is missing (r168-sync-without-origin.test.mjs).
function based({ git, repo }) {
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  git('add', 'b.txt'); git('commit', '-qm', 'two');
  fs.writeFileSync(path.join(repo, '..', 'bin', 'tree'), git('rev-parse', 'HEAD^{tree}') + '\n');
}
test('a git fetch on the test machine that fails once is tried again after about 5 s, and the sync goes on', async () => {
  const { root, state, run, ...s } = setup();
  try {
    based(s);
    fs.writeFileSync(path.join(root, 'bin', 'origin-fails'), '1\n');
    const r = await run(); // the script's own pause
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`^SYNCED pc2:${TASK} [0-9a-f]{40} tree [0-9a-f]{40}$`, 'm'));
    assert.equal(count(r.out, /^RETRY: git fetch on pc2$/gm), 1, r.out);
    assert.doesNotMatch(r.out, /FAILED|RETRY: fetch the bundle/);
    const times = fetchTimes(root, 'origin');
    assert.equal(times.length, 2, 'one failed fetch, one retry');
    assert.ok(times[1] - times[0] >= 4, `the retry waits about 5 s (waited ${times[1] - times[0]} s)`);
    assert.equal(fetchTimes(root, 'bundle').length, 1);
    assert.equal(fs.existsSync(path.join(state, 'remote-sync.lock')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a git fetch that fails twice is no stop: the copy brings what is missing', async () => {
  const { root, state, run, ...s } = setup();
  try {
    based(s);
    fs.writeFileSync(path.join(root, 'bin', 'origin-fails'), '2\n');
    const r = await run({ SANAD_SYNC_RETRY_SECONDS: '0' });
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /FAILED/);
    assert.equal(count(r.out, /^RETRY: git fetch on pc2$/gm), 1, r.out);
    assert.match(r.out, /^BASE: pc2 does not have the base commit /m);
    assert.match(r.out, /^SYNCED /m);
    assert.equal(fetchTimes(root, 'origin').length, 2, 'tried twice, not more');
    assert.equal(fetchTimes(root, 'bundle').length, 1);
    assert.equal(fs.existsSync(path.join(state, 'remote-sync.lock')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the bundle fetch on the test machine that fails once is tried again, and the sync goes on', async () => {
  const { root, run } = setup();
  try {
    fs.writeFileSync(path.join(root, 'bin', 'bundle-fails'), '1\n');
    const r = await run({ SANAD_SYNC_RETRY_SECONDS: '0' });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`^SYNCED pc2:${TASK} [0-9a-f]{40} tree [0-9a-f]{40}$`, 'm'));
    assert.equal(count(r.out, /^RETRY: fetch the bundle on pc2$/gm), 1, r.out);
    assert.doesNotMatch(r.out, /FAILED|RETRY: git fetch/);
    assert.equal(fetchTimes(root, 'bundle').length, 2, 'one failed fetch, one retry');
    assert.equal(fetchTimes(root, 'origin').length, 0, 'nothing is missing there that its origin could bring');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a bundle fetch that fails twice stops the sync with the same FAILED line and exit 1, and drops the run ref', async () => {
  const { root, state, run, git } = setup();
  try {
    fs.writeFileSync(path.join(root, 'bin', 'bundle-fails'), '2\n');
    const r = await run({ SANAD_SYNC_RETRY_SECONDS: '0' });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /^FAILED: fetch the bundle on pc2$/m);
    assert.equal(count(r.out, /^RETRY: fetch the bundle on pc2$/gm), 1, r.out);
    assert.doesNotMatch(r.out, /SYNCED/);
    assert.equal(fetchTimes(root, 'bundle').length, 2, 'tried twice, not more');
    // 2026-12-22 (third review of 1.6.5): each run has a reference name of its own now, so every name under refs/sanad is asked for.
    assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/sanad'), '', 'the run ref is removed, as before');
    assert.equal(fs.existsSync(path.join(state, 'remote-sync.lock')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// 2026-12-06 (owner, part 2: "one folder per task on the other PC"): a task's sync no longer waits for the shared clone.
test("a task's sync goes to its own folder there: the tool is sent, the folder named for this work folder; another task's check or app in the clone, or a dirty clone, does not stop it", async () => {
  const { root, state, run, repo } = setup();
  try {
    checkLock(state, { toplevel: 'C:/work/other-task' });
    fs.writeFileSync(path.join(state, 'remote-web-pc2.owner'), 'C:/work/other-task\n');
    fs.writeFileSync(path.join(state, 'remote-web-pc2.link'), `1 ${process.pid} 3000 5050\n`);
    fs.writeFileSync(path.join(root, 'bin', 'status'), '?? Server/Leftover.cs\n');
    const r = await run();
    assert.equal(r.code, 0, r.out);
    const synced = new RegExp(`^SYNCED pc2:(${TASK}) [0-9a-f]{40} tree [0-9a-f]{40}$`, 'm').exec(r.out);
    assert.ok(synced, r.out);
    // 1.6.4 item 1: the line points at the evidence helper, so a run's output stays in its log.
    assert.match(r.out, new RegExp(`^Run there only through the evidence helper \\(its output goes to its log; a short summary comes back\\), never a bare ssh: ssh pc2 "cd /d ${synced[1]}\\\\<subfolder> && <command>"$`, 'm'));
    assert.match(fs.readFileSync(path.join(root, 'bin', 'tool-copies'), 'utf8'), /task-folder\.mjs pc2:C:\/repos\/App\/\.git\/sanad-task-folder\.mjs/);
    const call = fs.readFileSync(path.join(root, 'bin', 'prepare-calls'), 'utf8');
    assert.ok(call.includes(`--folder "${synced[1]}"`), call);
    assert.ok(call.includes(`--owner "${execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8' }).trim()}"`), call);
    assert.ok(call.includes(`--machine "${os.hostname()}"`), call);
    assert.equal(fs.existsSync(path.join(root, 'bin', 'remove-calls')), false, 'nothing to remove');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a task folder whose work folder here is gone is removed, one line each; a live one, or one made from another machine, is kept', async () => {
  const { root, run } = setup();
  try {
    const me = os.hostname();
    fs.writeFileSync(path.join(root, 'bin', 'prepare-extra'), [
      `TASK\tgone-abc123\tC:/repos/App-sanad-gone-abc123\tC:/work/sanad-no-such-folder-${process.pid}\t${me}`,
      `TASK\tlive-abc124\tC:/repos/App-sanad-live-abc124\t${root.replace(/\\/g, '/')}\t${me}`,
      `TASK\tfar-abc125\tC:/repos/App-sanad-far-abc125\tC:/work/sanad-no-such-folder-${process.pid}\tANOTHER-PC`, ''].join('\n'));
    const r = await run();
    assert.equal(r.code, 0, r.out);
    const removed = fs.readFileSync(path.join(root, 'bin', 'remove-calls'), 'utf8').trim().split(/\r?\n/);
    assert.equal(removed.length, 1, removed.join('\n'));
    assert.match(removed[0], / remove --project "C:\/repos\/App" --name gone-abc123$/);
    assert.match(r.out, new RegExp(`^TASK-FOLDER: removed pc2:C:/repos/App-sanad-gone-abc123 \\(its work folder C:/work/sanad-no-such-folder-${process.pid} is gone\\)$`, 'm'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a test machine that does not answer: REMOTE-DOWN (exit 4) says the work runs on this machine, with one line', async () => {
  const { root, run } = setup();
  try {
    fs.writeFileSync(path.join(root, 'bin', 'down'), '');
    const r = await run();
    assert.equal(r.code, 4, r.out);
    assert.match(r.out, /^REMOTE-DOWN: pc2 does not answer by name or by any sanad\.remoteAddress\. Run the work on this machine, and say so in one line\.$/m);
    assert.doesNotMatch(r.out, /Ask the user/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
