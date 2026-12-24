// 2026-11-12: a check that runs over ssh inside the test machine's one shared clone must be bound to the
// code that clone holds. Before, the receipt was bound to the local folder only: when another task put
// its code on the test machine (before or during the run), the run still "passed" for this folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runCommand, remoteTarget } from '../scripts/evidence.mjs';
import { taskOf } from '../../../scripts/remote/task-folder.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-evidence-remote-'));
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'locks');
// 2026-12-11 (owner, PR 1 item 3): the test machine counts only when the owner asked for it in the task; each fixture
// with a host records that ask in its own task, under this test's own state folder.
process.env.SANAD_STATE_DIR = path.join(root, 'state');
// Best effort: Windows may hold the copied program for a moment after its last run.
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const emptyIgnore = path.join(root, 'empty-ignore');
fs.writeFileSync(emptyIgnore, '');
// A program named "ssh" that we can run: Node itself under that name. It gets `-e <script>` first, then the
// host and the remote command as the real ssh would.
const ssh = path.join(root, process.platform === 'win32' ? 'ssh.exe' : 'ssh');
fs.copyFileSync(process.execPath, ssh);
if (process.platform !== 'win32') fs.chmodSync(ssh, 0o755);
const REMOTE = 'C:/Users/Tester/source/repos/App';

function fixture({ host = 'pc2', remoteRepo = REMOTE } = {}) {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q'); git('config', 'user.name', 'Evidence fixture'); git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'core.autocrlf', 'false'); git('config', 'core.excludesFile', emptyIgnore);
  if (host) git('config', 'sanad.remoteHost', host);
  if (remoteRepo) git('config', 'sanad.remoteRepo', remoteRepo);
  fs.writeFileSync(path.join(repo, 'app.js'), 'export const value = 1;\n');
  git('add', 'app.js'); git('commit', '-qm', 'fixture');
  if (host) askSecondPc(repo, { state: process.env.SANAD_STATE_DIR });
  // 2026-12-06 (part 2): a run is bound to this work folder's own folder beside the clone (task-folder.mjs).
  const there = (host && remoteRepo && taskOf(repo)?.folder) || '';
  return { repo, git, there, win: there.replace(/\//g, '\\') };
}
// The fake remote command leaves a file behind, so a test can tell whether it ran at all. (No ssh options
// here: Node, standing in for ssh, would read `-o` as an option of its own.)
function remoteRun(marker, win) {
  return ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`, 'pc2',
    `cd /d ${win}\\Server && dotnet test`];
}
const localTree = async repo => (await runCommand({ executable: process.execPath, args: ['-e', '0'], cwd: repo, outputRoot: root })).source.treeBefore;

test('a run in the test machine clone is recognised; other ssh runs and repositories with no test machine are not', () => {
  const { repo, there, win } = fixture();
  assert.match(there, /^C:\/Users\/Tester\/source\/repos\/App-sanad-[\w.-]+-[0-9a-f]{6}$/);
  const target = remoteTarget(ssh, ['-o', 'BatchMode=yes', 'pc2', `cd /d ${win}\\Server && dotnet test`], repo);
  // 1.6.4 item 8: the target also names the clone (which holds the raise tool there) and the Node that runs it.
  assert.deepEqual(target, { host: 'pc2', repo: there, sshArgs: ['-o', 'BatchMode=yes', 'pc2'], project: 'C:/Users/Tester/source/repos/App', node: 'node' });
  assert.equal(remoteTarget(ssh, ['pc2', 'cd /d C:\\Users\\Tester\\source\\repos\\App\\Server && dotnet test'], repo), null, 'the shared clone is not this task\'s folder');
  assert.equal(remoteTarget(ssh, ['pc2', 'docker ps'], repo), null, 'a command outside the folder is not bound');
  assert.equal(remoteTarget(ssh, ['other-host', `cd /d ${there} && dotnet test`], repo), null, 'another machine is not the test machine');
  assert.equal(remoteTarget(process.execPath, ['pc2', `cd /d ${there} && dotnet test`], repo), null, 'only ssh reaches the test machine');
  // (A repository with no sanad.remoteHost of its own may still get one from the user's global settings,
  // so only the per-repository key is tested here.)
  assert.equal(remoteTarget(ssh, ['pc2', `cd /d ${there} && dotnet test`], fixture({ remoteRepo: '' }).repo), null, 'no clone named: nothing to bind');
});

test('the same code there before and after: the run passes and the receipt records the code on the test machine', async () => {
  const { repo, there, win } = fixture();
  const tree = await localTree(repo);
  const marker = path.join(root, 'ran-same');
  const asked = [];
  const result = await runCommand({ executable: ssh, args: remoteRun(marker, win), cwd: repo, outputRoot: root,
    remoteProbe: target => { asked.push(target); return { tree, dirty: '' }; } });
  assert.equal(result.status, 'passed', result.reason);
  assert.equal(fs.existsSync(marker), true);
  assert.equal(asked.length, 2, 'asked once before the command and once after it');
  // 1.6.4 item 8: this stand-in probe does not say the raise tool is there, so the run is not raised.
  assert.deepEqual(result.remote, { host: 'pc2', repo: there, treeBefore: tree, treeAfter: tree });
});

test('other code on the test machine before the run: the command does not run and the receipt fails', async () => {
  const { repo, there, win } = fixture();
  const marker = path.join(root, 'ran-other');
  const result = await runCommand({ executable: ssh, args: remoteRun(marker, win), cwd: repo, outputRoot: root,
    remoteProbe: () => ({ tree: 'f'.repeat(40), dirty: '' }) });
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /test machine holds other code/);
  assert.match(result.reason, /remote-sync\.sh/);
  assert.equal(fs.existsSync(marker), false, 'a run on other code is a wasted run: it must not start');
  assert.equal(fs.readdirSync(process.env.SANAD_CHECK_LOCK_DIR).length, 0, 'the lock is released');
});

test('changed files in the test machine folder before the run refuse it', async () => {
  const { repo, there, win } = fixture();
  const tree = await localTree(repo);
  const marker = path.join(root, 'ran-dirty');
  const result = await runCommand({ executable: ssh, args: remoteRun(marker, win), cwd: repo, outputRoot: root,
    remoteProbe: () => ({ tree, dirty: ' M Server/Program.cs' }) });
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /changed files/);
  assert.equal(fs.existsSync(marker), false);
});

test('another task puts its code there during the run: a zero exit cannot pass', async () => {
  const { repo, there, win } = fixture();
  const tree = await localTree(repo);
  let calls = 0;
  const result = await runCommand({ executable: ssh, args: remoteRun(path.join(root, 'ran-swapped'), win), cwd: repo, outputRoot: root,
    remoteProbe: () => ({ tree: ++calls === 1 ? tree : 'e'.repeat(40), dirty: '' }) });
  assert.equal(result.nativeExitCode, 0);
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /changed while the command was running/);
  assert.equal(result.remote.treeAfter, 'e'.repeat(40));
});

test('the test machine cannot be asked: the run is not credited', async () => {
  const { repo, there, win } = fixture();
  const marker = path.join(root, 'ran-unreachable');
  const before = await runCommand({ executable: ssh, args: remoteRun(marker, win), cwd: repo, outputRoot: root,
    remoteProbe: () => { throw new Error('ssh: connect to host pc2 port 22: Connection timed out'); } });
  assert.equal(before.status, 'failed');
  assert.match(before.reason, /Cannot read the code on the test machine/);
  assert.equal(fs.existsSync(marker), false);

  const tree = await localTree(repo);
  let calls = 0;
  const after = await runCommand({ executable: ssh, args: remoteRun(marker, win), cwd: repo, outputRoot: root,
    remoteProbe: () => { if (++calls === 2) throw new Error('lost'); return { tree, dirty: '' }; } });
  assert.equal(after.status, 'failed');
  assert.match(after.reason, /Cannot read the code on the test machine/);
});

// 2026-11-18: the ssh run outside the clone used to PASS here, bound to the local folder only; that is the finding
// "another spelling of the host skips the binding". It now fails before it starts (still not asked about the test machine).
test('a local run passes; an ssh run outside the clone is not asked about the test machine and does not pass', async () => {
  const { repo, there, win } = fixture();
  let asked = 0;
  const local = await runCommand({ executable: process.execPath, args: ['-e', '0'], cwd: repo, outputRoot: root, remoteProbe: () => { asked++; return { tree: 'x', dirty: '' }; } });
  assert.equal(local.status, 'passed');
  assert.equal(local.remote, undefined);
  const elsewhere = await runCommand({ executable: ssh, args: ['-e', '0', 'pc2', 'docker ps'], cwd: repo, outputRoot: root, remoteProbe: () => { asked++; return { tree: 'x', dirty: '' }; } });
  assert.equal(elsewhere.status, 'failed');
  assert.match(elsewhere.reason, /not bound to the test machine/);
  assert.equal(asked, 0);
});

// 2026-11-25 (owner, test 4): a suite on the test machine ran its own Node 26, not the pinned Node 20 (sanad.remoteNode).
// The pinned Node's folder goes first on the path of the remote line; no new refusal; the receipt keeps the spec's command.
test('a suite on the test machine runs with the pinned Node first on its path; the receipt keeps the command as written', async () => {
  const { repo, git, win } = fixture();
  git('config', 'sanad.remoteNode', 'C:/tools/node-v20/node.exe');
  const tree = await localTree(repo);
  const marker = path.join(root, 'ran-pinned');
  const line = `cd /d ${win}\\web && node node_modules/vitest/vitest.mjs run`;
  const args = ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(-2)))`, 'pc2', line];
  // 1.6.4 item 8: the look before the run says the raise tool is there.
  const result = await runCommand({ executable: ssh, args, cwd: repo, outputRoot: root, remoteProbe: (r, e, before) => ({ tree, dirty: '', ...(before ? { raise: true } : {}) }) });
  assert.equal(result.status, 'passed', result.reason);
  // 1.6.4 item 8: the line goes to the raise tool there (encoded), run by the pinned Node; inside it, the pinned Node's
  // folder still comes first on the path.
  const [host, sent] = JSON.parse(fs.readFileSync(marker, 'utf8'));
  assert.equal(host, 'pc2');
  // 2026-12-22 (review of 1.6.5): the line first checks that the tool there is this Sanad's own file, then starts it.
  const m = /^"C:\\tools\\node-v20\\node\.exe" -e "[^"]+" "C:\\Users\\Tester\\source\\repos\\App\\\.git\\sanad-run" raised-run\.mjs,[\w.,-]+ [0-9a-f]{64} raised-run\.mjs "[^"]+" ([A-Za-z0-9+/=]+)$/.exec(sent);
  assert.ok(m, sent);
  assert.equal(Buffer.from(m[1], 'base64').toString('utf8'), 'set "PATH=C:\\tools\\node-v20;%PATH%" && ' + line);
  assert.equal(result.args.at(-1), line, 'the receipt holds the spec\'s command');
  assert.equal(result.remote.pinnedNodeFirst, true);
  assert.equal(result.remote.raised, true);
});

// 1.6.4 item 8 (CI on Windows, PR 118): a clone there without the raise tool (the probe says so, or cannot tell) runs the
// line as before, at normal priority, with one PRIORITY line; the receipt does not say raised.
test('[1.6.4 item 8] no raise tool on the test machine: the line runs as written, and one line says it runs at normal priority', async () => {
  const { repo, win } = fixture();
  const tree = await localTree(repo);
  const marker = path.join(root, 'ran-unraised');
  const line = `cd /d ${win}\\web && node -v`;
  const args = ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(-2)))`, 'pc2', line];
  const notes = [];
  const result = await runCommand({ executable: ssh, args, cwd: repo, outputRoot: root, remoteProbe: () => ({ tree, dirty: '', raise: false }), note: (l) => notes.push(l) });
  assert.equal(result.status, 'passed', result.reason);
  assert.deepEqual(JSON.parse(fs.readFileSync(marker, 'utf8')), ['pc2', line]);
  assert.equal(result.remote.raised, undefined);
  assert.ok(notes.some((l) => /^PRIORITY: normal on pc2 — its raise tool \(raised-run\.mjs\) is not there; remote-sync\.sh copies it$/.test(l)), notes.join('\n'));
});

test('[PR 118 attack] Windows there refuses the higher priority: the receipt does not say raised, and one line says so', async () => {
  const { repo, win } = fixture();
  const tree = await localTree(repo);
  const run = async (said) => {
    const notes = [];
    const args = ['-e', `process.stderr.write(${JSON.stringify(said)})`, 'pc2', `cd /d ${win}\\web && node -v`];
    const r = await runCommand({ executable: ssh, args, cwd: repo, outputRoot: root, remoteProbe: () => ({ tree, dirty: '', raise: true }), note: (l) => notes.push(l) });
    assert.equal(r.status, 'passed', r.reason);
    return [r.remote.raised, notes.filter((l) => /^PRIORITY: /.test(l))];
  };
  assert.deepEqual(await run("PRIORITY: normal - Windows refused the box's priority (5)\r\n"), [false, ["PRIORITY: normal - Windows refused the box's priority (5) on pc2"]]);
  assert.deepEqual(await run('nothing of note\n'), [true, []]);
  // The second read: the job box could not be made, so no raised run started.
  assert.deepEqual(await run('JOB: no job box for this run (5); the run does not start\n'), [false, []]);
});

test('withPinnedNode: a POSIX clone, no pinned folder, and a folder with a shell sign', async () => {
  const { withPinnedNode } = await import('../scripts/evidence.mjs');
  const remote = { host: 'box', repo: '/srv/app', sshArgs: ['box'] };
  assert.deepEqual(withPinnedNode(['box', 'cd /srv/app && npm test'], remote, '/opt/node20/bin/node'), ['box', "PATH='/opt/node20/bin':\"$PATH\"; cd /srv/app && npm test"]);
  const same = ['box', 'cd /srv/app && npm test'];
  assert.equal(withPinnedNode(same, remote, 'node'), same, 'a bare node: nothing to put first');
  const told = [];
  assert.equal(withPinnedNode(same, remote, '/opt/no%de/node', (l) => told.push(l)), same);
  assert.match(told[0], /holds a sign the shell reads/);
});

// 2026-12-16 (Codex review PR 113, family 11, evidence.mjs:495): an ssh run whose processes may still be alive after it
// ended keeps the second PC locked (a kept lock file under that machine's name), never this PC: the run there is what
// may still be going. The command ends after 0.3 s while a helper outside its tree keeps its output open for 25 s, so
// the stop cannot be confirmed whichever comes first (its end or the 2 s limit); the helper ends by itself.
// 2026-12-17 (CI on PR 115): on Windows the run's job box (win-job.mjs) ends that helper with the command, so its output
// closes and nothing may still be alive here; v161-win-job.test.mjs proves that side.
test('family 11: an ssh run that may still be alive keeps the second PC locked, not this PC', { skip: process.platform === 'win32' && 'Windows: the run\'s job box ends the helper with the command, so nothing is left to lock (v161-win-job)' }, async () => {
  const { lockDir, THIS_PC } = await import('../scripts/test-machine-lock.mjs');
  const kept = (host) => { try { return fs.readdirSync(lockDir(host)).filter((n) => n.startsWith('kept-')); } catch { return []; } };
  const { repo, win } = fixture();
  const tree = await localTree(repo);
  const holdsOutput = `require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 25000)'], { stdio: 'inherit', detached: true, cwd: require('os').tmpdir() }); setTimeout(() => process.exit(0), 300);`;
  const said = [], limit = 2000;
  try {
    const result = await runCommand({ executable: ssh, args: ['-e', holdsOutput, 'pc2', `cd /d ${win}\\Server && dotnet test`], cwd: repo, outputRoot: root,
      timeoutMs: limit, note: (l) => said.push(l), remoteProbe: () => ({ tree, dirty: '' }) });
    assert.equal(result.status, 'failed', result.reason);
    assert.equal(result.leftAlive, true);
    assert.equal(kept('pc2').length, 1, 'the second PC is kept locked');
    assert.deepEqual(kept(THIS_PC), [], 'this PC is not the one kept locked');
    assert.ok(said.some((l) => l.startsWith('LOCK KEPT: ') && l.includes(kept('pc2')[0])), said.join('\n'));
  } finally { for (const n of kept('pc2')) fs.rmSync(path.join(lockDir('pc2'), n), { force: true }); }
});
