import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { askSecondPc } from '../../skills/gate/tests/second-pc-fixture.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'remote', 'remote-preflight.sh');

// Git's own bash and its tools. On Windows, `bash` on PATH can be the WSL launcher
// (C:\Windows\System32\bash.exe), which fails with no Linux installed (2026-11-09: the
// test machine, over SSH, where Git's usr\bin is not on PATH either).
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

// A fake ssh that plays the remote machine: its state lives in files next to it.
// 2026-12-16 (Codex review PR 113, family 17): the hold is one encoded PowerShell command there; the fake keeps it in
// hold.txt and answers as a machine with no hold yet: HELD and the time the command holds to (its $u).
const FAKE_SSH = `#!/usr/bin/env bash
d="$(dirname "$0")"
cmd="\${@: -1}"
echo "$*" >> "$d/calls.log"
inspect() {
  local file="$d/$1-state" row state restarts health
  row='exited 0 unhealthy'
  if [ -s "$file" ]; then
    row=$(head -1 "$file")
    if [ "$(wc -l < "$file")" -gt 1 ]; then
      tail -n +2 "$file" > "$file.next"; mv "$file.next" "$file"
    fi
  fi
  read -r state restarts health <<< "$row"
  case "$cmd" in
    *'{{.State.Status}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}'*) echo "$row" ;;
    *'{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}'*)
      if [ "$health" = '-' ]; then echo "$state"; else echo "$health"; fi ;;
    *'{{if .State.Health}}x{{end}}'*) [ "$health" = '-' ] || echo x ;;
    *) exit 1 ;;
  esac
}
case "$cmd" in
  "echo ok")
    [ -f "$d/all-down" ] && exit 255
    if [ -f "$d/name-down" ] && ! printf '%s ' "$@" | grep -q HostName=; then exit 255; fi
    echo ok ;;
  *"docker info"*) if [ -f "$d/engine-up" ]; then echo 29.9.2; else echo "error during connect" >&2; exit 1; fi ;;
  *schtasks*) touch "$d/engine-up" ;;
  "powershell "*-EncodedCommand*)
    echo "$cmd" > "$d/hold.txt"
    echo "HELD $(node -e 'const m = /\\$u = .([0-9TZ:-]+)./.exec(Buffer.from(process.argv[1], "base64").toString("utf16le")); process.stdout.write(m ? m[1] : "")' "\${cmd##* }")" ;;
  *"docker inspect"*larkspur-api) inspect app ;;
  *"docker inspect"*larkspur-mysql) inspect db ;;
  *"docker logs --tail 20 "*) echo 'last line from stdout'; echo 'last line from stderr' >&2 ;;
  *"compose up"*app)
    if [ -f "$d/app-after-up" ]; then cp "$d/app-after-up" "$d/app-state"
    elif [ ! -f "$d/app-stuck" ]; then echo 'running 0 healthy' > "$d/app-state"; fi ;;
  *"compose up"*) [ ! -f "$d/db-stuck" ] && echo 'running 0 healthy' > "$d/db-state" ;;
  'HEAL-APP "C:\\repo path"') rm -f "$d/app-stuck" ;;
  HEAL-DB) rm -f "$d/db-stuck" ;;
  HEAL-FAIL) exit 5 ;;
  HEAL-HANG) exec sleep 30 ;;
  *) exit 1 ;;
esac
`;

// A folder that links every system tool but timeout and gtimeout: the PATH of a Mac without GNU coreutils (2026-12-11,
// the macOS run: the heal ended with exit 127). macOS and Linux only; Git for Windows ships timeout.
function withoutTimeout(root) {
  const dir = path.join(root, 'no-timeout');
  fs.mkdirSync(dir);
  for (const from of ['/usr/local/bin', '/usr/bin', '/bin']) {
    let names = [];
    try { names = fs.readdirSync(from); } catch { continue; }
    for (const n of names) {
      if (n === 'timeout' || n === 'gtimeout' || fs.existsSync(path.join(dir, n))) continue;
      try { fs.symlinkSync(path.join(from, n), path.join(dir, n)); } catch { /* a name already linked */ }
    }
  }
  return dir;
}

function setup({ files = [], config = {}, settings = {}, noTimeout = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-'));
  const bin = path.join(root, 'bin');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(bin); fs.mkdirSync(repo);
  fs.writeFileSync(path.join(bin, 'ssh'), FAKE_SSH, { mode: 0o755 });
  for (const f of files) fs.writeFileSync(path.join(bin, f), '');
  // Only this test's settings: the real global ones (this machine has a remote) must not leak in.
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  fs.writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '');
  const gitDir = path.join(repo, '.git');
  fs.mkdirSync(path.join(gitDir, 'refs'), { recursive: true });
  fs.mkdirSync(path.join(gitDir, 'objects'));
  fs.writeFileSync(path.join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
  const entries = Object.entries(config).map(([key, value]) => `\t${key.slice('sanad.'.length)} = ${JSON.stringify(value)}\n`);
  fs.writeFileSync(path.join(gitDir, 'config'), '[sanad]\n' + entries.join(''));
  // 2026-12-11 (PR 1 item 3): the second PC is used only when the owner asked for it in this task (a temp state folder).
  const { env: asked } = askSecondPc(repo, { state: path.join(root, 'state') });
  // The fake ssh first, then Git's tools (date, grep, tr), then the rest; one PATH key only.
  const env = { ...gitEnv, ...asked, PREFLIGHT_WAIT_SECONDS: '5', PREFLIGHT_STEP_SECONDS: '0', ...settings };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = noTimeout
    ? [bin, path.dirname(process.execPath), withoutTimeout(root)].join(path.delimiter)
    : [bin, BASH.tools, process.env.PATH].filter(Boolean).join(path.delimiter);
  const run = (...args) => {
    const r = spawnSync(BASH.exe, [script, ...args], { cwd: repo, encoding: 'utf8', env, timeout: 20000 });
    return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
  };
  const calls = () => fs.readFileSync(path.join(bin, 'calls.log'), 'utf8').trim().split('\n');
  const write = (name, value) => fs.writeFileSync(path.join(bin, name), value);
  return { root, bin, run, calls, write };
}

const db = { 'sanad.remoteHost': 'pc2', 'sanad.remoteDbUp': 'cd /d C:\\repo && docker compose up -d --pull never mysql', 'sanad.remoteDbContainer': 'larkspur-mysql' };
const app = { 'sanad.remoteAppUp': 'cd /d C:\\repo && docker compose up -d --no-build --pull never app', 'sanad.remoteAppContainer': 'larkspur-api' };

// 2026-11-09 (LRK-839): the app was started at the end for the browser check, about 1.5 minutes of waiting.
test('--app starts the app beside the database, under the same hold; --app without settings refuses', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const { root, bin, run } = setup({ files: ['engine-up'], config: { ...db, ...app } });
  const r = run('--db', '--app');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /READY pc2 docker 29\.9\.2 db larkspur-mysql healthy app larkspur-api healthy \(held until /);
  const calls = fs.readFileSync(path.join(bin, 'calls.log'), 'utf8');
  // 2026-12-16 (Codex review PR 113, family 17): the hold is the one encoded PowerShell command.
  assert.ok(calls.includes('EncodedCommand') && calls.indexOf('EncodedCommand') < calls.indexOf('compose up'), 'the hold is written before anything starts');
  fs.rmSync(root, { recursive: true, force: true });

  const bare = setup({ files: ['engine-up'], config: db });
  const missing = bare.run('--app');
  assert.equal(missing.code, 1, missing.out);
  assert.match(missing.out, /--app needs git config sanad\.remoteAppUp and sanad\.remoteAppContainer/);
  fs.rmSync(bare.root, { recursive: true, force: true });
});

// 2026-12-11 (the macOS run): macOS date has no -d, and the hold came out empty: "(held until )".
test('macOS date (no -d, takes -v): the hold still has its time', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const { root, bin, run, write } = setup({ files: ['engine-up'], config: db });
  write('db-state', 'running 0 healthy\n');
  // A date like macOS's: refuses -d, and for -v+<n>M prints a fixed time; it logs what it was asked.
  write('date', '#!/usr/bin/env bash\necho "$*" >> "$(dirname "$0")/date.log"\n' +
    'for a in "$@"; do case "$a" in -d) echo "date: illegal option -- d" >&2; exit 1 ;; esac; done\n' +
    'case "$*" in *-v+*M*) echo 2026-12-11T18:30:00Z ;; *) exit 1 ;; esac\n');
  fs.chmodSync(path.join(bin, 'date'), 0o755);
  const r = run('--db', '--hold', '90');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /READY pc2 docker 29\.9\.2 db larkspur-mysql healthy \(held until 2026-12-11T18:30:00Z\)/);
  assert.match(fs.readFileSync(path.join(bin, 'date.log'), 'utf8'), /-v\+90M/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('name down, address answers, engine closed, database stopped: all fixed, then READY with a hold', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  // 2026-12-22 (third review of 1.6.5): the saved addresses of this file are made-up ones no machine can have (RFC 5737).
  const { root, bin, run } = setup({ files: ['name-down'], config: { ...db, 'sanad.remoteAddress': '192.0.2.46' } });
  const r = run('--db', '--hold', '90');
  assert.equal(r.code, 0, r.out);
  // 2026-12-22 (owner, 1.6.5: "Write the machine's address nowhere"): the line names no address any more.
  assert.match(r.out, /answered at a saved address/);
  assert.ok(!r.out.includes('192.0.2.46'), r.out);
  assert.match(r.out, /opening it/);
  assert.match(r.out, /READY pc2 docker 29\.9\.2 db larkspur-mysql healthy \(held until \d{4}-\d\d-\d\dT/);
  // 2026-12-16 (Codex review PR 113, family 17): the hold is the one encoded PowerShell command.
  assert.match(fs.readFileSync(path.join(bin, 'hold.txt'), 'utf8'), /^powershell -NoProfile -NonInteractive -EncodedCommand /);
  const calls = fs.readFileSync(path.join(bin, 'calls.log'), 'utf8');
  assert.ok(calls.includes('EncodedCommand') && calls.indexOf('EncodedCommand') < calls.indexOf('compose up'), 'the hold is written before the database starts');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a healthy database and a running engine are left alone', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const { root, bin, run } = setup({ files: ['engine-up'], config: db });
  fs.writeFileSync(path.join(bin, 'db-state'), 'running 0 healthy\n');
  const r = run('--db');
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /NOTE/);
  const calls = fs.readFileSync(path.join(bin, 'calls.log'), 'utf8');
  assert.doesNotMatch(calls, /schtasks|compose up/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('no machine answers: REMOTE-DOWN, and nothing runs there', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const { root, run } = setup({ files: ['all-down'], config: { ...db, 'sanad.remoteAddress': '192.0.2.9' } });
  const r = run('--db');
  assert.equal(r.code, 4, r.out);
  assert.match(r.out, /REMOTE-DOWN: pc2 does not answer/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('without --db only the engine is checked; --db without settings refuses', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const { root, run } = setup({ files: ['engine-up'], config: { 'sanad.remoteHost': 'pc2' } });
  const plain = run();
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.out, /^READY pc2 docker 29\.9\.2$/m);
  const missing = run('--db');
  assert.equal(missing.code, 1, missing.out);
  assert.match(missing.out, /needs git config sanad\.remoteDbUp/);
  assert.equal(run('--hold', 'soon').code, 1);
  fs.rmSync(root, { recursive: true, force: true });
});

test('no remote set: NO-REMOTE', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const { root, run } = setup();
  const r = run();
  assert.equal(r.code, 3, r.out);
  assert.match(r.out, /NO-REMOTE/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('--connect only checks SSH and keeps the address fallback', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const t = setup({ files: ['name-down'], config: { ...db, 'sanad.remoteAddress': '192.0.2.46' } });
  try {
    const r = t.run('--connect');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^READY pc2 ssh$/m);
    // 2026-12-22 (owner, 1.6.5: "Write the machine's address nowhere"): the line names no address any more.
    assert.match(r.out, /answered at a saved address/);
    assert.ok(!r.out.includes('192.0.2.46'), r.out);
    assert.equal(t.calls().length, 2);
    assert.ok(t.calls().every(line => line.endsWith('pc2 echo ok')));
    assert.equal(t.run('--connect', '--db').code, 1);
    assert.equal(t.calls().length, 2);
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test('two exited polls end the wait and show both streams from Docker logs', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const t = setup({ files: ['engine-up', 'app-stuck'], config: { ...db, ...app }, settings: { PREFLIGHT_WAIT_SECONDS: '60' } });
  try {
    const r = t.run('--app');
    assert.equal(r.code, 8, r.out);
    assert.match(r.out, /^APP-DOWN: larkspur-api on pc2 is exited/m);
    assert.match(r.out, /last line from stdout\n +last line from stderr/);
    assert.equal(t.calls().filter(line => line.includes('docker inspect')).length, 3);
    assert.equal(t.calls().filter(line => line.includes('compose up')).length, 1);
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test('a growing restart count ends the wait even if the last poll says running', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const t = setup({ files: ['engine-up'], config: { ...db, ...app }, settings: { PREFLIGHT_WAIT_SECONDS: '60' } });
  try {
    t.write('app-after-up', 'restarting 0 starting\nrunning 1 starting\nrunning 1 healthy\n');
    const r = t.run('--app');
    assert.equal(r.code, 8, r.out);
    assert.match(r.out, /restart count grew from 0 to 1/);
    assert.equal(t.calls().filter(line => line.includes('docker inspect')).length, 3);
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test('starting health is waited for, and a container without a health check can be ready', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const t = setup({ files: ['engine-up'], config: { ...db, ...app } });
  try {
    t.write('app-after-up', 'running 0 starting\nrunning 0 starting\nrunning 0 healthy\n');
    t.write('db-state', 'running 0 -\n');
    const r = t.run('--db', '--app');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^READY pc2 docker 29\.9\.2 db larkspur-mysql running app larkspur-api healthy/m);
    assert.equal(t.calls().filter(line => line.includes('compose up')).length, 1);
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test('starting health still has a time limit', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const t = setup({ files: ['engine-up'], config: { ...db, ...app }, settings: { PREFLIGHT_WAIT_SECONDS: '2' } });
  try {
    t.write('app-after-up', 'running 0 starting\n');
    const r = t.run('--app');
    assert.equal(r.code, 8, r.out);
    assert.match(r.out, /^APP-DOWN: larkspur-api on pc2 is running \(health starting\) after 2s/m);
    assert.ok(t.calls().filter(line => line.includes('docker inspect')).length > 2);
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test('the app heal runs with its quotes and spaces, then the app starts once more', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const heal = 'HEAL-APP "C:\\repo path"';
  const t = setup({ files: ['engine-up', 'app-stuck'], config: { ...db, ...app, 'sanad.remoteAppHeal': heal } });
  try {
    const r = t.run('--app');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^NOTE: running sanad\.remoteAppHeal once for larkspur-api on pc2$/m);
    assert.match(r.out, /^READY pc2 docker 29\.9\.2 app larkspur-api healthy/m);
    assert.deepEqual(t.calls().filter(line => /compose up|HEAL-APP/.test(line)).map(line => line.split(' pc2 ')[1]),
      [app['sanad.remoteAppUp'], heal, app['sanad.remoteAppUp']]);
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

test('the database uses its own heal key and retry', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const t = setup({ files: ['engine-up', 'db-stuck'], config: { ...db, 'sanad.remoteDbHeal': 'HEAL-DB', 'sanad.remoteAppHeal': 'HEAL-FAIL' } });
  try {
    const r = t.run('--db');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^NOTE: running sanad\.remoteDbHeal once for larkspur-mysql on pc2$/m);
    assert.match(r.out, /^READY pc2 docker 29\.9\.2 db larkspur-mysql healthy/m);
    assert.equal(t.calls().filter(line => line.endsWith('HEAL-DB')).length, 1);
    assert.equal(t.calls().filter(line => line.includes('compose up')).length, 2);
  } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
});

for (const [heal, message, noTimeout] of [['HEAL-FAIL', /heal failed \(exit 5\)/, false], ['HEAL-HANG', /heal timed out after 1s/, false],
  ['HEAL-FAIL', /heal failed \(exit 5\)/, true], ['HEAL-HANG', /heal timed out after 1s/, true]]) {
  const where = noTimeout ? ' (no timeout command, as on macOS)' : '';
  test(`${heal} ends with APP-DOWN and no retry${where}`, { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, (tc) => {
    if (noTimeout && process.platform === 'win32') return tc.skip('Git for Windows ships timeout');
    const t = setup({ noTimeout, files: ['engine-up', 'app-stuck'], config: { ...db, ...app, 'sanad.remoteAppHeal': heal }, settings: { PREFLIGHT_HEAL_SECONDS: '1' } });
    try {
      const r = t.run('--app');
      assert.equal(r.code, 8, r.out);
      assert.match(r.out, /^APP-DOWN: /m);
      assert.match(r.out, message);
      assert.match(r.out, /last line from stderr/);
      assert.equal(t.calls().filter(line => line.endsWith(heal)).length, 1);
      assert.equal(t.calls().filter(line => line.includes('compose up')).length, 1);
    } finally { fs.rmSync(t.root, { recursive: true, force: true }); }
  });
}
