// 2026-12-11 (the macOS run): `timeout` is GNU coreutils, and macOS has none. remote-preflight.sh's heal ended with
// exit 127 there; guard-helpers.sh and orca-launch.sh used it the same way. Each now falls back to gtimeout, then perl.
// These run the real scripts with a PATH that has every system tool but timeout and gtimeout, as on a Mac. ssh and
// orca are fakes. macOS and Linux only: Git for Windows ships timeout.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { askedRepo } from './second-pc-fixture.mjs';

const remote = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'remote');
const skip = process.platform === 'win32' && 'Git for Windows ships timeout';

/** A temp folder with fake ssh and orca in bin/, and a PATH of every system tool but timeout and gtimeout. */
function world(orcaLines, sshExit) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'no-timeout-')));
  const bin = path.join(root, 'bin'), tools = path.join(root, 'tools');
  fs.mkdirSync(bin); fs.mkdirSync(tools);
  for (const from of ['/usr/local/bin', '/usr/bin', '/bin']) {
    let names = [];
    try { names = fs.readdirSync(from); } catch { continue; }
    for (const n of names) {
      if (n === 'timeout' || n === 'gtimeout' || fs.existsSync(path.join(tools, n))) continue;
      try { fs.symlinkSync(path.join(from, n), path.join(tools, n)); } catch { /* a name already linked */ }
    }
  }
  const log = path.join(root, 'orca.log');
  fs.writeFileSync(path.join(bin, 'ssh'), `#!/usr/bin/env bash\nexit ${sshExit}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'orca'), ['#!/usr/bin/env bash', `echo "$*" >> "${log}"`, ...orcaLines, 'exit 0', ''].join('\n'), { mode: 0o755 });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
  env.PATH = [bin, tools].join(path.delimiter);
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
  return { root, env, calls };
}

test('guard-helpers.sh with no timeout command: a helper whose screen says REPORT WRITTEN is seen as done and closed', { skip }, () => {
  // The report is not on the remote (ssh says no): only the screen read, which runs under the limit, can say done.
  const w = world(['if [ "$1 $2" = "terminal read" ]; then echo "● REPORT WRITTEN."; fi'], 1);
  try {
    const list = path.join(w.root, 'helpers.tsv');
    fs.writeFileSync(list, 'term_a\treview\t/w\t/b/brief.md\treport.md\n');
    const r = spawnSync('bash', [path.join(remote, 'guard-helpers.sh'), 'env1', list], {
      encoding: 'utf8', env: { ...w.env, GUARD_INTERVAL_SECONDS: '1', GUARD_MAX_SECONDS: '3' }, timeout: 30000,
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /term_a reported; terminal closed/);
    assert.match(r.stdout, /every helper has reported/);
    assert.match(w.calls(), /^terminal close --environment env1 --terminal term_a$/m, 'the close ran too');
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
});

test('orca-launch.sh with no timeout command: the launch and its screen check still run', { skip }, () => {
  const args = 'args.txt';
  const w = world([
    `if [ "$1 $2" = "agent launch" ]; then printf '%s\\n' "$@" > "$(dirname "$0")/${args}"; echo "handle: term_fake"; exit 0; fi`,
    `if [ "$1 $2" = "terminal read" ]; then e=$(grep -A1 -x -- --effort "$(dirname "$0")/${args}" | tail -1); echo "b.md"; echo "Sonnet 5.5 with $e effort"; exit 0; fi`,
  ], 0);
  // 2026-12-11 (PR 1 item 3): an agent starts on the remote host only when the owner asked for the second PC in the task;
  // the script asks that of Node, so Node's own folder is on the PATH too.
  const asked = askedRepo();
  try {
    const r = spawnSync('bash', [path.join(remote, 'orca-launch.sh'), '--role', 'review', 'env', '/w', '/b.md'], { cwd: asked.repo, encoding: 'utf8', env: { ...w.env, ...asked.env, PATH: [w.env.PATH, path.dirname(process.execPath)].join(path.delimiter) }, timeout: 60000 });
    assert.match(r.stdout, /^LAUNCHED term_fake \(engine claude, review: Sonnet 5\.5 with xhigh effort\)/m, r.stdout + r.stderr);
  } finally { fs.rmSync(w.root, { recursive: true, force: true }); fs.rmSync(asked.root, { recursive: true, force: true }); }
});
