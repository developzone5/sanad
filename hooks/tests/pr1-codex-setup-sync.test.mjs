// 2026-12-12 (Codex review PR 109, F10, F28, F29): setup's stale Windows task removal and remote-sync.sh's lock.
// No test here reads, registers, changes or deletes a real scheduled task: the setup cases give setup.mjs's pure
// functions scripted task definitions and setup records only. The sync case runs the real remote-sync.sh through bash
// with a fake ssh and scp, in its own temp folders (SANAD_STATE_DIR, GIT_CONFIG_GLOBAL), as remote-sync.test.mjs does.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from '../../skills/gate/tests/second-pc-fixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SETUP = path.join(ROOT, 'scripts', 'setup.mjs');
const setup = await import(pathToFileURL(SETUP).href);

// ---- F10: a task is stale only when its action runs Sanad's idle-stop.ps1 --------------------------------------------

const IDLE = { name: 'Sanad Docker Idle Stop', ifApp: false, ifConfig: true };
const OLD_IDLE = 'C:\\old\\scripts\\docker\\idle-stop.ps1';
const task = ({ description = '', actions }) => `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>${description}</Description></RegistrationInfo>
  <Actions Context="Author">${actions.map(([command, args]) => `
    <Exec>
      <Command>${command}</Command>${args === undefined ? '' : `
      <Arguments>${args}</Arguments>`}
    </Exec>`).join('')}
  </Actions>
</Task>`;
const sanadAction = (script) => ['conhost.exe', `--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File &quot;${script}&quot;`];

test('[codex 109 F10] a task that runs another script, whose description only names idle-stop.ps1, is never removed', () => {
  const xml = task({ description: `Replaces ${OLD_IDLE}`, actions: [['C:\\Tools\\custom.ps1']] });
  const lookup = (name) => (name === IDLE.name ? xml : null);
  assert.deepEqual(setup.staleTasks({ names: [IDLE], app: false, config: false, lookup }), [], 'the user\'s task stays');
  // The same with the user's script run through powershell -File, and with the mention in another field.
  const viaFile = task({ description: OLD_IDLE, actions: [['powershell.exe', '-NoProfile -File &quot;C:\\Tools\\custom.ps1&quot;']] });
  assert.deepEqual(setup.staleTasks({ names: [IDLE], app: false, config: false, lookup: () => viaFile }), []);
  // A task with Sanad's action and an action of the user's own is the user's too.
  const mixed = task({ actions: [sanadAction(OLD_IDLE), ['C:\\Tools\\backup.exe', '/all']] });
  assert.deepEqual(setup.staleTasks({ names: [IDLE], app: false, config: false, lookup: () => mixed }), []);
  // Sanad's own action, as register-tasks.ps1 makes it: still stale.
  const own = task({ description: 'Sanad', actions: [sanadAction(OLD_IDLE)] });
  assert.deepEqual(setup.staleTasks({ names: [IDLE], app: false, config: false, lookup: () => own }), [IDLE.name]);
});

// ---- N1 (re-check): a task is stale only when PowerShell itself runs Sanad's idle-stop.ps1 -----------------------------
// Pure decision only: staleTasks() gets scripted task definitions; no real task is read, registered, changed or deleted.

test('[recheck 109 N1] a task whose program is not PowerShell is never removed, even with -File naming idle-stop.ps1', () => {
  const stale = (actions) => setup.staleTasks({ names: [IDLE], app: false, config: false, lookup: (n) => (n === IDLE.name ? task({ actions }) : null) });
  // The re-check's input: another program given Sanad's script as its -File argument.
  assert.deepEqual(stale([['C:\\Tools\\backup.exe', '-File &quot;C:/old/scripts/docker/idle-stop.ps1&quot;']]), [], 'backup.exe: the user\'s task stays');
  assert.deepEqual(stale([['&quot;C:\\Tools\\backup.exe&quot;', `-File ${OLD_IDLE}`]]), [], 'a quoted other program stays');
  // conhost.exe starting another program, a .ps1 given as the program itself, PowerShell running a command: kept.
  assert.deepEqual(stale([['conhost.exe', `--headless C:\\Tools\\backup.exe -File &quot;${OLD_IDLE}&quot;`]]), [], 'conhost starting backup.exe stays');
  assert.deepEqual(stale([[OLD_IDLE]]), [], 'a .ps1 as the program (no PowerShell named) stays');
  assert.deepEqual(stale([['powershell.exe', `-Command &quot;Copy-Item x y&quot; -File &quot;${OLD_IDLE}&quot;`]]), [], 'a -Command before -File runs no script file');
  // PowerShell (Windows PowerShell or pwsh, by name or full path, directly or under conhost) running Sanad's script: stale.
  for (const action of [
    sanadAction(OLD_IDLE),
    ['powershell.exe', `-NoProfile -ExecutionPolicy Bypass -File &quot;${OLD_IDLE}&quot;`],
    ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', `-File &quot;${OLD_IDLE}&quot;`],
    ['&quot;C:\\Program Files\\PowerShell\\7\\pwsh.exe&quot;', `-NoProfile -File ${OLD_IDLE}`],
    ['conhost.exe', `--headless pwsh.exe -File &quot;${OLD_IDLE}&quot;`],
  ]) assert.deepEqual(stale([action]), [IDLE.name], `${action.join(' ')}: Sanad's own task is removed`);
  // PowerShell running another script stays.
  assert.deepEqual(stale([['powershell.exe', '-File &quot;C:\\Tools\\idle-stop.ps1.bak&quot;']]), []);
});

// ---- F29: a removal that failed is tried again, also when the registration succeeded in the same run -------------------

test('[codex 109 F29] after a run whose registration succeeded and whose stale-task removal failed, the stale check comes again', () => {
  assert.equal(typeof setup.staleCheckDue, 'function', 'setup.mjs exports staleCheckDue');
  const root = 'C:/Users/dev/.claude/plugins/cache/sanad/sanad/1.1.0';
  // What run() writes then: tasksRoot is this folder (registered), staleRoot is not (a removal failed).
  assert.equal(setup.staleCheckDue({ tasksRoot: root, staleRoot: '/old/sanad' }, root), true, 'removal failed: tried again');
  assert.equal(setup.staleCheckDue({ tasksRoot: root }, root), true, 'never checked for this folder: checked');
  assert.equal(setup.staleCheckDue({ tasksRoot: root, staleRoot: root }, root), false, 'every removal done: not again');
  assert.equal(setup.staleCheckDue({ tasksRoot: '/old/sanad', staleRoot: root }, root), false);
  assert.equal(setup.staleCheckDue({}, root), true);
  assert.equal(setup.staleCheckDue(undefined, root), true);
  // The task step decides with this function alone (no tasksRoot condition beside it).
  assert.match(fs.readFileSync(SETUP, 'utf8'), /\n {2}if \(staleCheckDue\(manifest, slashRoot\(\)\)\) \{\r?\n/);
});

// ---- F28: only the lock's owner refreshes or removes it ----------------------------------------------------------------

const SYNC = path.join(ROOT, 'scripts', 'remote', 'remote-sync.sh');
// Git's own bash and its tools, as remote-sync.test.mjs finds them (`bash` on PATH can be the WSL launcher).
function gitBash() {
  if (process.platform !== 'win32') return { exe: 'bash', tools: '' };
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
    const tools = path.resolve(exec, '..', '..', '..', 'usr', 'bin');
    if (fs.existsSync(path.join(tools, 'bash.exe'))) return { exe: path.join(tools, 'bash.exe'), tools };
  } catch { /* no git on PATH */ }
  return { exe: 'bash', tools: '' };
}
const BASH = gitBash();
const OTHER_HOLDER = '424242';
// The fake test machine. At the fetch of the bundle (1.6.8: origin is not fetched in every sync) it plays sync B: the lock of this sync (A) is taken over as dead, B's
// id written, the file's time set far back (so a touch by A shows), and A is held 4 s, past one beat of A's loop.
const FAKE_SSH = `#!/usr/bin/env bash
d="$(dirname "$0")"
cmd="\${@: -1}"
lock="$SANAD_STATE_DIR/remote-sync.lock"
case "$cmd" in
  "echo ok") echo ok ;;
  *"sanad-task-folder.mjs"*" prepare "*) echo "TREE $(cat "$d/tree")" ;;
  *"sanad-task-folder.mjs"*" remove "*) : ;;
  *"sanad-run.bundle"*)
    rm -rf "$lock"; mkdir "$lock"; echo ${OTHER_HOLDER} > "$lock/pid"; touch -t 200001010000 "$lock/pid"
    sleep 4 ;;
  *) exit 1 ;;
esac
`;
const FAKE_SCP = '#!/usr/bin/env bash\nexit 0\n';

test('[codex 109 F28] a sync whose lock was taken over while it paused neither touches nor removes the new holder\'s lock', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-sync-'));
  try {
    const bin = path.join(root, 'bin'), repo = path.join(root, 'repo'), state = path.join(root, 'state');
    for (const d of [bin, repo, state]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(bin, 'ssh'), FAKE_SSH, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'scp'), FAKE_SCP, { mode: 0o755 });
    const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_SYNC_RETRY_SECONDS: '0' };
    fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
    const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }).trim();
    git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'sanad.remoteHost', 'pc2'); git('config', 'sanad.remoteRepo', 'C:/repos/App');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git('add', 'a.txt'); git('commit', '-qm', 'one');
    askSecondPc(repo, { state });
    fs.writeFileSync(path.join(bin, 'tree'), git('rev-parse', 'HEAD^{tree}') + '\n');
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
    env.PATH = [bin, BASH.tools, process.env.PATH].filter(Boolean).join(path.delimiter);
    const r = await new Promise((resolve) => {
      const child = spawn(BASH.exe, [SYNC], { cwd: repo, env, windowsHide: true });
      let out = '';
      child.stdout.on('data', (b) => { out += b; }); child.stderr.on('data', (b) => { out += b; });
      child.on('close', (code) => resolve({ code, out }));
    });
    assert.match(r.out, /^SYNCED /m, r.out);
    const pid = path.join(state, 'remote-sync.lock', 'pid');
    assert.ok(fs.existsSync(pid), 'the new holder\'s lock is still there after the old holder exits\n' + r.out);
    assert.equal(fs.readFileSync(pid, 'utf8').trim(), OTHER_HOLDER, 'it still names the new holder');
    assert.ok(fs.statSync(pid).mtime.getFullYear() < 2001, `the old holder never touched it (touched ${fs.statSync(pid).mtime.toISOString()})`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---- F28 re-check: the owner check and the removal are one step ---------------------------------------------------------
// Two fake owners, A (the real remote-sync.sh) and B (made by the fake rm below), in this test's temp folders only.
// The exact pause the re-check names (after A has checked that the lock is its own, before the removal runs) is made
// certain: A's exit removes its lock with `rm`, and a fake `rm` asked to remove the lock (or a renamed copy of it) first
// lets sync B take the lock (once): B finds the lock dead, removes it, makes its own with B's id and B's mark file. Then
// the asked removal runs. A must leave B's lock.
// 2026-12-12: the fake names the real rm by its full path, found before the fake is first on PATH. It used
// `command -p -v rm`, but Bash 3.2 (macOS) ignores -p beside -v: the fake found itself and ran itself forever, and the
// macOS job ran out of time.
function realRm() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = [BASH.tools, process.env.PATH].filter(Boolean).join(path.delimiter);
  return execFileSync(BASH.exe, ['-c', 'command -v rm'], { env, encoding: 'utf8', windowsHide: true }).trim();
}
const REAL_RM = realRm();
const FAKE_RM = `#!/usr/bin/env bash
d="$(dirname "$0")"
lock="$SANAD_STATE_DIR/remote-sync.lock"
rm='${REAL_RM}'
for f in "$@"; do
  case "\${f##*/}" in remote-sync.lock|remote-sync.lock.*) ;; *) continue ;; esac
  echo "$*" >> "$d/rm.log"
  if [ -e "$d/armed" ]; then
    "$rm" -f "$d/armed"
    "$rm" -rf "$lock"; mkdir "$lock"; echo ${OTHER_HOLDER} > "$lock/pid"; : > "$lock/owner-b"; touch -t 200001010000 "$lock/pid"
  fi
done
exec "$rm" "$@"
`;
const PLAIN_SSH = FAKE_SSH.replace(/ {2}\*"sanad-run\.bundle"\*\)\n[\s\S]*?;;\n/, '  *"sanad-run.bundle"*) : ;;\n');

test('[recheck 109 F28] a sync whose lock is taken over right after its owner check leaves the new holder\'s lock in place', async () => {
  assert.notEqual(PLAIN_SSH, FAKE_SSH, 'the plain fake ssh has no takeover');
  assert.match(REAL_RM, /^\/\S*rm(\.exe)?$/, `the fake rm runs the real rm by its full path, not itself: ${REAL_RM}`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-sync-n-'));
  try {
    const bin = path.join(root, 'bin'), repo = path.join(root, 'repo'), state = path.join(root, 'state');
    for (const d of [bin, repo, state]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(bin, 'ssh'), PLAIN_SSH, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'scp'), FAKE_SCP, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'rm'), FAKE_RM, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'armed'), '');
    const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_SYNC_RETRY_SECONDS: '0' };
    fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
    const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }).trim();
    git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'sanad.remoteHost', 'pc2'); git('config', 'sanad.remoteRepo', 'C:/repos/App');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git('add', 'a.txt'); git('commit', '-qm', 'one');
    askSecondPc(repo, { state });
    fs.writeFileSync(path.join(bin, 'tree'), git('rev-parse', 'HEAD^{tree}') + '\n');
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
    env.PATH = [bin, BASH.tools, process.env.PATH].filter(Boolean).join(path.delimiter);
    const r = await new Promise((resolve) => {
      const child = spawn(BASH.exe, [SYNC], { cwd: repo, env, windowsHide: true });
      let out = '';
      child.stdout.on('data', (b) => { out += b; }); child.stderr.on('data', (b) => { out += b; });
      child.on('close', (code) => resolve({ code, out }));
    });
    assert.match(r.out, /^SYNCED /m, r.out);
    const removals = fs.existsSync(path.join(bin, 'rm.log')) ? fs.readFileSync(path.join(bin, 'rm.log'), 'utf8') : '(none)';
    assert.equal(fs.existsSync(path.join(bin, 'armed')), false, `B took the lock between A's owner check and its removal\n${r.out}\nlock removals:\n${removals}`);
    const lock = path.join(state, 'remote-sync.lock');
    assert.ok(fs.existsSync(path.join(lock, 'owner-b')), 'B\'s lock is still there after A exits\n' + r.out);
    assert.equal(fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim(), OTHER_HOLDER, 'it still names B');
    assert.ok(fs.statSync(path.join(lock, 'pid')).mtime.getFullYear() < 2001, 'A never touched it');
    assert.deepEqual(fs.readdirSync(state).filter((n) => n.startsWith('remote-sync.lock.')), [], 'no renamed copy is left behind');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
