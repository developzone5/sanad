// v15-fix-remote-fixture.mjs — the second PC for v15-fix-remote-services.test.mjs and v15-fix-remote-hold.test.mjs (not a
// test file itself).
//
// 2026-12-16 (Codex review PR 113, families 16 and 17). The second PC is a fake `ssh` first on PATH in the test's own temp
// folder: it writes every command it gets to calls.log and plays the machine from files beside it. Containers: state-<name>
// ("<status> <restarts> <health>"; no file = missing), stuck-<name> (a start leaves it as it is). An inspection that asks
// for {{.Name}} gets "/<name> " first (inspect-name: another name, as when docker matched an ID prefix); inspect-rc: the
// exit code of every inspection. The hold command (Windows
// PowerShell, encoded) runs for real on this PC on Windows, with USERPROFILE set to the test's own home folder; elsewhere,
// or when hold-answer exists, the fake prints hold-answer instead. The old two-step hold (type / echo) is played on the
// same home file, so a test can run against the code before the fix. Nothing reaches a real host, docker or the network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withoutGit } from './safe-env.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const remoteDir = path.resolve(here, '..', '..', '..', 'scripts', 'remote');
export const WINDOWS = process.platform === 'win32';

// Git's own bash and its tools (`bash` on PATH can be the WSL launcher on Windows).
function gitBash() {
  if (!WINDOWS) return { exe: 'bash', tools: '' };
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true, env: withoutGit() }).trim();
    const tools = path.resolve(exec, '..', '..', '..', 'usr', 'bin');
    if (fs.existsSync(path.join(tools, 'bash.exe'))) return { exe: path.join(tools, 'bash.exe'), tools };
  } catch { /* no git on PATH: fall back to PATH */ }
  return { exe: 'bash', tools: '' };
}
export const BASH = gitBash();

const FAKE_SSH = `#!/usr/bin/env bash
d="$(dirname "$0")"
cmd="\${@: -1}"
printf 'ssh %s\\n' "$cmd" >> "$d/calls.log"
hold="$d/../home/.claude/docker-hold.txt"
up() { [ -f "$d/on-up" ] && bash "$d/on-up"; [ -f "$d/stuck-$1" ] || echo 'running 0 healthy' > "$d/state-$1"; }
case "$cmd" in
  "echo ok") [ -f "$d/down" ] && exit 255; echo ok ;;
  *"docker info"*) echo 27.1.0 ;;
  "powershell "*)
    [ -f "$d/hold-ssh-fails" ] && exit 255
    if [ -f "$d/hold-answer" ]; then cat "$d/hold-answer"; exit 0; fi
    USERPROFILE="$(cat "$d/home.txt")" $cmd 2>/dev/null ;;
  "type "*docker-hold.txt) [ -f "$d/hold-ssh-fails" ] && exit 255; [ -f "$hold" ] && cat "$hold" ;;
  "echo "*docker-hold.txt)
    [ -f "$d/hold-ssh-fails" ] && exit 255
    printf '%s\\r\\n' "$(printf '%s' "$cmd" | sed 's/^echo \\([^>]*\\)>.*$/\\1/')" > "$hold" ;;
  *"docker inspect"*)
    n="\${cmd##* }"
    [ -f "$d/state-$n" ] || exit 1
    case "$cmd" in *'{{.Name}}'*) if [ -f "$d/inspect-name" ]; then printf '%s ' "$(cat "$d/inspect-name")"; else printf '/%s ' "$n"; fi ;; esac
    cat "$d/state-$n"
    if [ -f "$d/inspect-rc" ]; then exit "$(cat "$d/inspect-rc")"; fi ;;
  "docker start "*) up "\${cmd#docker start }" ;;
  DB-UP) up "$(cat "$d/db-name" 2>/dev/null || echo db)" ;;
  APP-UP) up "$(cat "$d/app-name" 2>/dev/null || echo app)" ;;
  HEAL-*) : ;;
  *"docker logs"*) echo 'last line' ;;
  *) exit 1 ;;
esac
`;

// 2026-12-22 (third review of 1.6.5): a sync in a test run needs a stand-in scp too. It writes its call down and copies nothing.
const FAKE_SCP = `#!/usr/bin/env bash
printf 'scp %s\\n' "$*" >> "$(dirname "$0")/calls.log"
exit 1
`;

/** A repository with a task that asked for the second PC, and the fake second PC. */
export function setup({ app = false } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-remote-')));
  const bin = path.join(root, 'bin'), repo = path.join(root, 'repo'), state = path.join(root, 'state'), home = path.join(root, 'home');
  for (const d of [bin, repo, state, path.join(home, '.claude')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(bin, 'ssh'), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'scp'), FAKE_SCP, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'home.txt'), home);
  if (!WINDOWS) fs.writeFileSync(path.join(bin, 'hold-answer'), 'KEPT 2099-01-01T00:00:00Z\n');
  fs.writeFileSync(path.join(root, 'gitconfig'), '');
  const base = withoutGit();
  for (const k of Object.keys(base)) if (k.toUpperCase() === 'PATH') delete base[k];
  const env = {
    ...base, SANAD_STATE_DIR: state, SANAD_CHECK_LOCK_DIR: path.join(state, 'check-locks'), GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1', PREFLIGHT_WAIT_SECONDS: '5', PREFLIGHT_STEP_SECONDS: '0', PREFLIGHT_HOLD_WAIT_SECONDS: '1',
    SANAD_SYNC_RETRY_SECONDS: '0',
    PATH: [bin, BASH.tools, path.dirname(process.execPath), process.env.PATH || process.env.Path].filter(Boolean).join(path.delimiter),
  };
  delete env.SANAD_SERVICES_HOLD_MINUTES;
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  const config = [['sanad.remoteHost', 'pc2'], ['sanad.remoteRepo', 'C:/repos/App'], ['sanad.remoteDbUp', 'DB-UP'], ['sanad.remoteDbContainer', 'db'], ['sanad.remoteDbHeal', 'HEAL-DB']];
  if (app) config.push(['sanad.remoteAppUp', 'APP-UP'], ['sanad.remoteAppContainer', 'app'], ['sanad.remoteAppHeal', 'HEAL-APP']);
  for (const [k, v] of config) git('config', k, v);
  fs.writeFileSync(path.join(repo, 'app.js'), 'export const value = 1;\n');
  git('add', 'app.js'); git('commit', '-qm', 'one');
  const { notes } = askSecondPc(repo, { state });
  const container = (name, row) => (row === null ? fs.rmSync(path.join(bin, `state-${name}`), { force: true }) : fs.writeFileSync(path.join(bin, `state-${name}`), row + '\n'));
  const calls = () => { try { return fs.readFileSync(path.join(bin, 'calls.log'), 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; } };
  const forget = () => fs.rmSync(path.join(bin, 'calls.log'), { force: true });
  const bash = (script, args = [], more = {}) => {
    const r = spawnSync(BASH.exe, [path.join(remoteDir, script), ...args], { cwd: repo, env: { ...env, ...more }, encoding: 'utf8', windowsHide: true, timeout: 90000 });
    return { code: r.status, out: ((r.stdout || '') + (r.stderr || '')).replace(/\r/g, '') };
  };
  const node = (...args) => {
    const r = spawnSync(process.execPath, [path.join(remoteDir, 'remote-services.mjs'), ...args], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: (r.stdout || '').replace(/\r/g, ''), err: (r.stderr || '').replace(/\r/g, '') };
  };
  const holdFile = path.join(home, '.claude', 'docker-hold.txt');
  // Every record file this task's notes folder holds (whatever its layout), by its path under the notes folder.
  const records = () => {
    const out = {};
    const walk = (dir, rel) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (!r.startsWith('remote-services')) continue;
        if (e.isDirectory()) walk(path.join(dir, e.name), r); else out[r] = fs.readFileSync(path.join(dir, e.name), 'utf8');
      }
    };
    walk(notes, '');
    return out;
  };
  const done = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, bin, repo, state, home, notes, env, git, container, calls, forget, bash, node, holdFile, records, done };
}

/** The task brings its services up once (remote-preflight.sh --db [--app]), which records them; then they are stopped. */
export function startedThenStopped(s, labels = ['db']) {
  for (const l of labels) s.container(l, 'running 0 healthy');
  const pre = s.bash('remote-preflight.sh', labels.map((l) => `--${l}`));
  if (pre.code !== 0 || !/^READY pc2 docker 27\.1\.0 /m.test(pre.out)) throw new Error('the first preflight failed: ' + pre.out);
  for (const l of labels) s.container(l, 'exited 0 -');
  s.forget();
  return pre;
}
