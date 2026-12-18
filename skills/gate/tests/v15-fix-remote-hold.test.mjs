import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 17 — remote hold; B3 B4 B5, and B13's remote-sync.sh part). Rule: the hold is one
// ssh command on the second PC, run under a mkdir lock: it reads the time and writes only when the file is missing or holds
// an earlier valid time, then prints one result word; anything else (an ssh failure, a lock still busy after a short wait,
// a time it cannot read, a failed write) refuses the run and writes nothing. remote-sync.sh passes
// SANAD_SERVICES_HOLD_MINUTES when given; without a length the hold line never claims to cover the run.
// The second PC is the fake ssh of v15-fix-remote-fixture.mjs. Its hold command is Windows PowerShell (the second PC is a
// Windows machine), so the tests that run that command for real run on Windows only; elsewhere CI proves the bash side
// with the fake's fixed answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setup, startedThenStopped, WINDOWS } from './v15-fix-remote-fixture.mjs';

const onWindows = { skip: !WINDOWS && 'the hold command is Windows PowerShell, run on the second PC (Windows)' };
const started = (calls) => calls.filter((c) => /^ssh (DB-UP|docker start )/.test(c));
const LATER = '2099-01-01T00:00:00Z', EARLIER = '2000-01-01T00:00:00Z';

test('[B3] another hold is being written there (its lock is held): after a short wait the preflight stops, writes nothing and starts nothing', onWindows, () => {
  const s = setup();
  try {
    s.container('db', 'exited 0 -');
    fs.writeFileSync(s.holdFile, `${EARLIER}\r\n`);
    fs.mkdirSync(path.join(s.home, '.claude', 'docker-hold.lock'));
    const r = s.bash('remote-preflight.sh', ['--db']);
    assert.notEqual(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /^READY /m, r.out);
    assert.match(r.out, /^FAILED: the hold on pc2 was not written — another hold was being written there/m, r.out);
    assert.equal(fs.readFileSync(s.holdFile, 'utf8'), `${EARLIER}\r\n`, 'the hold file is untouched');
    assert.deepEqual(started(s.calls()), [], 'nothing was started');
  } finally { s.done(); }
});

test('[B3] the hold is one command on the second PC: an earlier time is replaced, a later one kept, and the lock is left free', onWindows, () => {
  const s = setup();
  try {
    s.container('db', 'running 0 healthy');
    fs.writeFileSync(s.holdFile, `${EARLIER}\r\n`);
    const r = s.bash('remote-preflight.sh', ['--db', '--hold', '30']);
    assert.equal(r.code, 0, r.out);
    const until = /\(held until (\S+)\)$/m.exec(r.out)?.[1];
    assert.ok(until && until > EARLIER, r.out);
    assert.equal(fs.readFileSync(s.holdFile, 'utf8').trim(), until, 'the earlier hold was replaced by this one');
    // 2026-12-16 round 2 (family 17): each hold is one command (read, compare, write under the lock); a run writes it twice,
    // before anything starts and again right before READY.
    const holds = s.calls().filter((c) => /docker-hold|^ssh powershell /.test(c));
    assert.ok(holds.length === 2 && holds.every((c) => /^ssh powershell -NoProfile -NonInteractive -EncodedCommand \S+$/.test(c)), 'each hold is one ssh command: ' + holds.join(' | '));
    assert.ok(!fs.existsSync(path.join(s.home, '.claude', 'docker-hold.lock')), 'the lock is removed');

    fs.writeFileSync(s.holdFile, `${LATER}\r\n`);
    const kept = s.bash('remote-preflight.sh', ['--db', '--hold', '30']);
    assert.equal(kept.code, 0, kept.out);
    assert.match(kept.out, new RegExp(`\\(held until ${LATER}\\)$`, 'm'), kept.out);
    assert.equal(fs.readFileSync(s.holdFile, 'utf8'), `${LATER}\r\n`, 'a later hold is kept as it was');
  } finally { s.done(); }
});

test('[B4] the ssh command of the hold fails while a longer hold is there: the run is refused, the longer hold is not cut short', () => {
  const s = setup();
  try {
    s.container('db', 'exited 0 -');
    fs.writeFileSync(s.holdFile, `${LATER}\r\n`);
    fs.writeFileSync(path.join(s.bin, 'hold-ssh-fails'), '');
    const r = s.bash('remote-preflight.sh', ['--db']);
    assert.notEqual(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /^READY /m, r.out);
    assert.match(r.out, /^FAILED: the hold on pc2 was not written — ssh ended with exit 255; nothing was started$/m, r.out);
    assert.equal(fs.readFileSync(s.holdFile, 'utf8'), `${LATER}\r\n`);
    assert.deepEqual(started(s.calls()), []);
  } finally { s.done(); }
});

test('[B5] the hold cannot be written there (a read-only file): no "held", no READY, nothing started', onWindows, () => {
  const s = setup();
  try {
    s.container('db', 'exited 0 -');
    fs.writeFileSync(s.holdFile, `${EARLIER}\r\n`);
    fs.chmodSync(s.holdFile, 0o444);
    const r = s.bash('remote-preflight.sh', ['--db']);
    fs.chmodSync(s.holdFile, 0o644);
    assert.notEqual(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /^READY |held until/m, r.out);
    assert.match(r.out, /^FAILED: the hold on pc2 was not written — it answered FAILED; nothing was started$/m, r.out);
    assert.equal(fs.readFileSync(s.holdFile, 'utf8'), `${EARLIER}\r\n`);
    assert.deepEqual(started(s.calls()), []);
  } finally { s.done(); }
});

test('[B5] the hold file holds no time it can read: nothing is written over it and the run is refused', onWindows, () => {
  const s = setup();
  try {
    s.container('db', 'exited 0 -');
    fs.writeFileSync(s.holdFile, 'until the weekend\r\n');
    const r = s.bash('remote-preflight.sh', ['--db']);
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /^FAILED: the hold on pc2 was not written — .*docker-hold\.txt there holds no time it can read; nothing was started$/m, r.out);
    assert.equal(fs.readFileSync(s.holdFile, 'utf8'), 'until the weekend\r\n');
    assert.deepEqual(started(s.calls()), []);
  } finally { s.done(); }
});

test('[B3 B5] any answer but one result word (fake answers, every system): refused', () => {
  for (const answer of ['', 'HELD', 'KEPT 2000-01-01T00:00:00Z', 'HELD 2099-01-01T00:00:00Z\nHELD 2099-01-01T00:00:00Z', 'UNREADABLE', 'whatever']) {
    const s = setup();
    try {
      s.container('db', 'exited 0 -');
      fs.writeFileSync(path.join(s.bin, 'hold-answer'), answer);
      const r = s.bash('remote-preflight.sh', ['--db']);
      assert.notEqual(r.code, 0, `${JSON.stringify(answer)}: ${r.out}`);
      assert.match(r.out, /^FAILED: the hold on pc2 was not written — /m, r.out);
      assert.deepEqual(started(s.calls()), []);
    } finally { s.done(); }
  }
});

// 2026-12-16 round 2 (Codex recheck of PR 113, family 17 made simpler). Rule: the hold time must be a real date (ParseExact
// on the second PC), the file is replaced whole (temp file, then an atomic replace), only one trailing CR is taken off the
// answer, and the hold is written again right before READY, from that moment.
const askedTimes = (s) => s.calls().filter((c) => /^ssh powershell /.test(c)).map((c) => {
  const script = Buffer.from(c.split(' ').pop(), 'base64').toString('utf16le');
  return { script, until: /^\$u = '([^']*)'$/m.exec(script)?.[1] };
});

test('[r2 preflight:181] an impossible date in the hold file is no time: nothing is written over it and the run is refused', onWindows, () => {
  const s = setup();
  try {
    s.container('db', 'exited 0 -');
    fs.writeFileSync(s.holdFile, '2099-02-30T01:01:01Z\r\n');
    const r = s.bash('remote-preflight.sh', ['--db']);
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /^FAILED: the hold on pc2 was not written — .*holds no time it can read; nothing was started$/m, r.out);
    assert.equal(fs.readFileSync(s.holdFile, 'utf8'), '2099-02-30T01:01:01Z\r\n');
    assert.deepEqual(started(s.calls()), []);
  } finally { s.done(); }
});

test('[r2 preflight:184] the hold file is replaced whole: written to a temp file and moved over it, never rewritten in place', () => {
  const s = setup();
  try {
    s.container('db', 'running 0 healthy');
    fs.writeFileSync(path.join(s.bin, 'hold-answer'), `KEPT ${LATER}\n`);
    assert.equal(s.bash('remote-preflight.sh', ['--db']).code, 0);
    const [{ script }] = askedTimes(s);
    assert.doesNotMatch(script, /WriteAllText\(\s*\$f\b|Set-Content|Out-File/, 'the hold file itself is never opened for writing: ' + script);
    assert.match(script, /\[System\.IO\.File\]::Replace\(\$t, \$f/, script);
    assert.match(script, /ParseExact\(/, script);
  } finally { s.done(); }
});

test('[r2 preflight:201] only one trailing carriage return is taken off the answer: any other one refuses', () => {
  for (const [answer, ok] of [[`KEPT ${LATER}\r\n`, true], [`K\rEPT ${LATER}`, false], [`KEPT ${LATER}\r\r\n`, false], [`\rKEPT ${LATER}`, false]]) {
    const s = setup();
    try {
      s.container('db', 'running 0 healthy');
      fs.writeFileSync(path.join(s.bin, 'hold-answer'), answer);
      const r = s.bash('remote-preflight.sh', ['--db']);
      if (ok) assert.equal(r.code, 0, `${JSON.stringify(answer)}: ${r.out}`);
      else {
        assert.notEqual(r.code, 0, `${JSON.stringify(answer)}: ${r.out}`);
        assert.match(r.out, /^FAILED: the hold on pc2 was not written — /m, r.out);
      }
    } finally { s.done(); }
  }
});

test('[r2 preflight:217] READY never comes after the hold ended: the hold is written again right before READY, from that moment', () => {
  const s = setup();
  try {
    s.container('db', 'exited 0 -');
    // 2026-12-18 (owner): measured from the moment the service was up, written down by this same run, never from a later
    // Date.now(): on a busy PC the script's own last steps took more than the 2 seconds allowed.
    const upFile = path.join(s.bin, 'up-at').replace(/\\/g, '/');
    fs.writeFileSync(path.join(s.bin, 'on-up'), `sleep 4\ndate +%s > "${upFile}"\n`);
    const r = s.bash('remote-preflight.sh', ['--db', '--hold', '1']);
    assert.equal(r.code, 0, r.out);
    const up = Number(fs.readFileSync(upFile, 'utf8')) * 1000;
    const last = askedTimes(s).pop();
    assert.ok(last && last.until, r.out);
    assert.ok(up > 0 && Date.parse(last.until) >= up + 60000, `the last hold asked for (${last.until}) runs a minute from the service being up (${new Date(up).toISOString()})`);
  } finally { s.done(); }
});

// 2026-12-16 round 2 (owner: 1.5.0 needs less of the owner, never more): a hold lock whose time has passed and whose holder
// is gone clears itself: the next hold takes it over in place (no folder is deleted by hand). A live one still waits.
test('[r2 owner] a stale hold lock (its time passed, its holder gone, or no owner for over a minute) is taken over; a live one is not', onWindows, () => {
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  const cases = [
    ['time passed, holder gone', `2000-01-01T00:00:00Z ${gone}`, false, true],
    ['no owner written for two minutes', null, true, true],
    ['time passed, holder alive', `2000-01-01T00:00:00Z ${process.pid}`, false, false],
    ['time not passed', `2099-01-01T00:00:00Z ${gone}`, false, false],
  ];
  for (const [what, owner, old, taken] of cases) {
    const s = setup();
    try {
      s.container('db', 'running 0 healthy');
      const lock = path.join(s.home, '.claude', 'docker-hold.lock');
      fs.mkdirSync(lock);
      if (owner !== null) fs.writeFileSync(path.join(lock, 'owner'), owner);
      if (old) { const t = new Date(Date.now() - 120000); fs.utimesSync(lock, t, t); }
      const r = s.bash('remote-preflight.sh', ['--db']);
      if (taken) {
        assert.equal(r.code, 0, `${what}: ${r.out}`);
        assert.ok(!fs.existsSync(lock), `${what}: the lock is free afterwards`);
        assert.match(fs.readFileSync(s.holdFile, 'utf8'), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\r\n$/, what);
      } else {
        assert.notEqual(r.code, 0, `${what}: ${r.out}`);
        assert.match(r.out, /another hold was being written there/, `${what}: ${r.out}`);
        assert.ok(fs.existsSync(lock), `${what}: a live lock is left alone`);
      }
    } finally { s.done(); }
  }
});

test('[B13] a sync with no run length given: its hold line never claims to cover the run; with SANAD_SERVICES_HOLD_MINUTES it holds that long', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    const plain = s.bash('remote-sync.sh');
    const up = plain.out.split('\n').find((l) => l.startsWith('REMOTE SERVICES: up'));
    assert.ok(up, plain.out);
    assert.match(plain.out, /^REMOTE SERVICES: .*the run's length was not given/m, plain.out);

    if (WINDOWS) {
      s.container('db', 'exited 0 -');
      fs.rmSync(s.holdFile, { force: true });
      const asked = Date.now();
      const given = s.bash('remote-sync.sh', [], { SANAD_SERVICES_HOLD_MINUTES: '50' });
      const line = given.out.split('\n').find((l) => l.startsWith('REMOTE SERVICES: up'));
      assert.ok(line && !/not given/.test(line), given.out);
      const until = Date.parse(fs.readFileSync(s.holdFile, 'utf8').trim());
      assert.ok(until >= asked + 49 * 60000 && until <= asked + 52 * 60000, `held for 50 minutes: ${new Date(until).toISOString()}`);
    }
  } finally { s.done(); }
});
