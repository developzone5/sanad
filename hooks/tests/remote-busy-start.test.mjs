// remote-busy.mjs: a check lock counts only while its holder still beats it.
// 2026-11-14: the id alone was asked here, so an id handed to a later process kept a stale lock "alive"
// and a sync was refused with a false REMOTE-BUSY.
// 2026-12-11 (owner, PR 1 item 10): the holder touches its lock every 3 s (hooks/lib/heartbeat.cjs); a lock
// not touched for 15 s is dead, on every system. No lookup of when a process started any more.
import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'remote', 'remote-busy.mjs');
const REMOTE = 'C:/repos/App';
const iso = (ms) => new Date(ms).toISOString();
// A process id no system hands out (above Linux's pid_max limit, macOS's 99999 and any Windows id in use).
const NO_PROCESS = 2147483644;

function setup(scriptPath = script) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-busy-start-'));
  const state = path.join(root, 'state'), mine = path.join(root, 'mine'), other = path.join(root, 'other');
  for (const d of [state, mine, other]) fs.mkdirSync(d);
  const ask = () => { const r = spawnSync(process.execPath, [scriptPath, mine, 'pc2', REMOTE], { encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, SANAD_STATE_DIR: state, SANAD_CHECK_LOCK_DIR: '' } }); if (r.error) throw r.error; return r.stdout.trim(); };
  // `ageMs`: how long ago the holder last touched the lock (0: just now).
  const lock = ({ ageMs = 0, ...over } = {}) => {
    const dir = path.join(state, 'check-locks');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'run-1.json');
    fs.writeFileSync(file, JSON.stringify({ toplevel: other, pid: process.pid, startedAt: iso(Date.now()),
      expiresAt: iso(Date.now() + 600000), command: 'ssh.exe -o BatchMode=yes pc2 cd /d C:\\repos\\App\\Server && dotnet test', ...over }));
    if (ageMs) { const then = new Date(Date.now() - ageMs); fs.utimesSync(file, then, then); }
  };
  return { root, ask, lock };
}
const BUSY = /^a check of .*other is running in pc2:C:\/repos\/App/;

test('a live id, but the lock was not touched for 20 s: the holder is dead and the clone is free', () => {
  const { root, ask, lock } = setup();
  try {
    lock({ ageMs: 20000 });
    assert.equal(ask(), '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a live id and a lock touched just now: the check is still running and is named', () => {
  const { root, ask, lock } = setup();
  try {
    lock();
    assert.match(ask(), BUSY);
    lock({ ageMs: 5000 });
    assert.match(ask(), BUSY, 'one or two missed beats still count as alive');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a fresh lock whose id is gone holds nothing', () => {
  const { root, ask, lock } = setup();
  try {
    lock({ pid: NO_PROCESS });
    assert.equal(ask(), '');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an old lock that still names a start time is judged by its beat alone', () => {
  const { root, ask, lock } = setup();
  try {
    lock({ pidStartedAt: iso(Date.now() - 3600000) });
    assert.match(ask(), BUSY, 'a fresh file holds the clone; the start time no longer decides');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// Without its helper (an install that missed hooks/lib), the script keeps the id check alone and still
// answers: a sync is never let through over a check that may still run.
test('without the helper: the id check alone, never a crash', () => {
  const copyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-busy-copy-'));
  const copy = path.join(copyRoot, 'scripts', 'remote', 'remote-busy.mjs');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(script, copy);
  const { root, ask, lock } = setup(copy);
  try {
    lock({ ageMs: 20000 });
    assert.match(ask(), BUSY);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(copyRoot, { recursive: true, force: true });
  }
});
