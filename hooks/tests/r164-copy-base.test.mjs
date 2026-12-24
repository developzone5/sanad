import '../../skills/gate/tests/safe-env.mjs';
// 2026-12-20 (owner, 1.6.4 item 2): "Copy must be proven. Before any run on pc2, check that pc2 holds exactly the local tree
// (same tree id), including a base commit pc2 does not have yet (send what is missing). If the copy fails or differs, stop
// that run and say so in one line."
// remote-sync.sh sent only the commits after the base (a bundle from the base on); a second PC without that base could not
// fetch it, the copy failed, and the run went on in the old folder there. These tests pin: the sync asks the second PC for
// the base; when it lacks it, the bundle carries the whole history (no commit it needs is missing), one BASE line says so;
// when it has it, the bundle stays small. The fake second PC is a stand-in ssh and scp in the test's own temp folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { askSecondPc } from '../../skills/gate/tests/second-pc-fixture.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'remote', 'remote-sync.sh');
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

// The fake second PC: it has the base commit only while bin/has-base exists; the copy keeps the bundle it was sent.
const FAKE_SSH = `#!/usr/bin/env bash
d="$(dirname "$0")"
cmd="\${@: -1}"
echo "$cmd" >> "$d/ssh-calls"
case "$cmd" in
  "echo ok") echo ok ;;
  *"sanad-task-folder.mjs"*" prepare "*) echo "TREE $(cat "$d/tree")" ;;
  *"sanad-task-folder.mjs"*" remove "*) : ;;
  *"cat-file -t "*) if [ -f "$d/has-base" ]; then echo commit; else echo "fatal: Not a valid object name" >&2; exit 128; fi ;;
  *"fetch -q origin"*) : ;;
  *"sanad-run.bundle"*) : ;;
  *) exit 1 ;;
esac
`;
const FAKE_SCP = `#!/usr/bin/env bash
d="$(dirname "$0")"
for a in "$@"; do case "$a" in *run.bundle) cp "$a" "$d/sent.bundle" ;; esac; done
exit 0
`;

function setup({ early = {} } = {}) { // early: files of a commit before the base, gone again in the base
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r164-copy-')));
  const bin = path.join(root, 'bin'), repo = path.join(root, 'repo'), state = path.join(root, 'state'), empty = path.join(root, 'empty');
  for (const d of [bin, repo, state, empty]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(bin, 'ssh'), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'scp'), FAKE_SCP, { mode: 0o755 });
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state, SANAD_CHECK_LOCK_DIR: path.join(state, 'check-locks'), SANAD_SYNC_RETRY_SECONDS: '0' };
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, env, encoding: 'utf8', windowsHide: true }).trim();
  git(repo, 'init', '-q'); git(repo, 'config', 'user.name', 'Fixture'); git(repo, 'config', 'user.email', 'fixture@example.invalid');
  git(repo, 'config', 'sanad.remoteHost', 'pc2'); git(repo, 'config', 'sanad.remoteRepo', 'C:/repos/App');
  // The base on the integration branch (origin/staging), then the task's own commit on top of it.
  for (const [name, body] of Object.entries(early)) {
    fs.writeFileSync(path.join(repo, name), body);
    git(repo, 'add', '-f', name); git(repo, 'commit', '-qm', 'early'); git(repo, 'rm', '-q', name);
  }
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', 'a.txt'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'update-ref', 'refs/remotes/origin/staging', 'HEAD');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', 'b.txt'); git(repo, 'commit', '-qm', 'task');
  askSecondPc(repo, { state });
  fs.writeFileSync(path.join(bin, 'tree'), git(repo, 'rev-parse', 'HEAD^{tree}') + '\n');
  git(empty, 'init', '-q');
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = [bin, BASH.tools, process.env.PATH].filter(Boolean).join(path.delimiter);
  const run = () => new Promise((resolve) => {
    const child = spawn(BASH.exe, [script], { cwd: repo, env, windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
  // Whether a git repository with none of these commits (a second PC without the base) can take the bundle that was sent.
  const takenByEmpty = () => {
    try { execFileSync('git', ['bundle', 'verify', path.join(bin, 'sent.bundle')], { cwd: empty, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); return true; }
    catch { return false; }
  };
  const base = git(repo, 'rev-parse', 'HEAD~1');
  return { root, bin, run, takenByEmpty, base, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('[1.6.4 item 2] a second PC without the base commit gets the whole history it needs, with one BASE line', async () => {
  const s = setup();
  try {
    const r = await s.run();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`^BASE: pc2 does not have the base commit ${s.base.slice(0, 12)}; the copy sends the whole history it needs$`, 'm'), r.out);
    assert.match(r.out, /^SYNCED pc2:/m, r.out);
    assert.equal(s.takenByEmpty(), true, 'the bundle sent needs no commit the second PC lacks');
  } finally { s.done(); }
});

test('[1.6.4 item 2] a second PC that has the base gets only the commits after it, as before', async () => {
  const s = setup();
  try {
    fs.writeFileSync(path.join(s.bin, 'has-base'), '');
    const r = await s.run();
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /^BASE: /m, r.out);
    assert.equal(s.takenByEmpty(), false, 'the bundle starts after the base, which the second PC has');
    assert.ok(fs.readFileSync(path.join(s.bin, 'ssh-calls'), 'utf8').includes(`git cat-file -t ${s.base}`), 'the base was asked for there');
  } finally { s.done(); }
});

test('[1.6.5] a secret in the part that origin holds: it goes to no second PC that lacks the base, and one that has it gets the new commits as before', async () => {
  const s = setup({ early: { '.env': 'A=made-up\n' } });
  try {
    const sent = path.join(s.bin, 'sent.bundle'), none = await s.run();
    assert.equal(fs.existsSync(sent), false, 'nothing was sent: ' + none.out);
    assert.equal(none.code, 3, none.out);
    assert.match(none.out, /^NO-REMOTE: the whole history would go to pc2, and it is not sent: \.env is a credential or env file.*; run on this PC\.$/m);
    assert.doesNotMatch(none.out, /^SYNCED /m);
    fs.writeFileSync(path.join(s.bin, 'has-base'), '');
    const r = await s.run();
    assert.equal(r.code, 0, r.out);
    assert.equal(s.takenByEmpty(), false, 'control: only the commits after the base');
  } finally { s.done(); }
});
