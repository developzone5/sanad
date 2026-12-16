import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 16 — remote services; B1 B2 B6 B7 B8 B9 B10 B11 B12). Rule: a run goes on only
// after a certain answer.
//   (a) Before a run, remote-services.sh starts only a container whose exact name this task recorded, and only when it is
//       plainly stopped (exited, created); never a Heal, never an Up on a running, starting, unhealthy, restarting or
//       missing container, or on a name other than the recorded one: each of those refuses the run with one line.
//   (b) No record (the task started nothing), or a valid record and remote-preflight.sh exit 0 with READY: the run goes on.
//       Anything else (the record cannot be read or is of another version, preflight exit 3/4/other) refuses it (exit 12).
//   (c) remote-preflight.sh reads the task once at its start, records each service the moment it is up as one file per
//       label, only while the task pointer still names that task; a failed save, no task or a changed task: no READY.
// The second PC is the fake ssh of v15-fix-remote-fixture.mjs; nothing reaches a real host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setup, startedThenStopped } from './v15-fix-remote-fixture.mjs';

const svcLines = (out) => out.split('\n').filter((l) => l.startsWith('REMOTE SERVICES:'));
const acted = (calls) => calls.filter((c) => /^ssh (DB-UP|APP-UP|HEAL-|docker start )/.test(c));

test('[B1] a recorded database that is running but unhealthy or still starting: the run is refused with one line, and no Up, start or Heal runs', () => {
  for (const row of ['running 0 unhealthy', 'running 0 starting', 'restarting 3 -']) {
    const s = setup();
    try {
      startedThenStopped(s);
      s.container('db', row);
      const r = s.bash('remote-services.sh', ['--hold', '30']);
      assert.equal(r.code, 12, r.out);
      const lines = svcLines(r.out);
      assert.equal(lines.length, 1, r.out);
      assert.match(lines[0], /^REMOTE SERVICES: db .*; the run was not started$/, r.out);
      assert.match(lines[0], new RegExp(row.split(' ')[0]), 'the line names the state: ' + lines[0]);
      assert.deepEqual(acted(s.calls()), [], 'nothing was started or healed: ' + s.calls().join(' | '));
    } finally { s.done(); }
  }
});

test('[B1] a task-mode sync whose recorded app is starting: the sync stops (exit 12) and never runs the app\'s Up or Heal on the shared app', () => {
  const s = setup({ app: true });
  try {
    startedThenStopped(s, ['db', 'app']);
    s.container('db', 'running 0 healthy');
    s.container('app', 'running 0 starting');
    const r = s.bash('remote-sync.sh');
    assert.equal(r.code, 12, r.out);
    assert.doesNotMatch(r.out, /^SYNCED /m);
    assert.deepEqual(acted(s.calls()), [], 'nothing was started or healed: ' + s.calls().join(' | '));
    assert.ok(!s.calls().some((c) => /git fetch|^scp /.test(c)), 'nothing was sent');
  } finally { s.done(); }
});

test('[B1] a recorded container that is missing there: refused, nothing started', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    s.container('db', null);
    const r = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(r.code, 12, r.out);
    assert.match(svcLines(r.out).join('\n'), /^REMOTE SERVICES: db .*missing.*; the run was not started$/, r.out);
    assert.deepEqual(acted(s.calls()), [], s.calls().join(' | '));
  } finally { s.done(); }
});

test('[B2] the git config now names another container than the one this task started: refused, and the other one is never started', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    s.git('config', 'sanad.remoteDbContainer', 'db-b');
    fs.writeFileSync(path.join(s.bin, 'db-name'), 'db-b');
    const r = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(r.code, 12, r.out);
    const lines = svcLines(r.out);
    assert.equal(lines.length, 1, r.out);
    assert.match(lines[0], /\bdb\b.*db-b.*; the run was not started$/, r.out);
    assert.deepEqual(acted(s.calls()), [], 'db-b (and db) untouched: ' + s.calls().join(' | '));
  } finally { s.done(); }
});

test('[B2] a plainly stopped recorded container is started by its recorded name alone (docker start), never by the Up or Heal command', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    const r = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(acted(s.calls()), ['ssh docker start db'], s.calls().join(' | '));
    assert.ok(svcLines(r.out).includes('REMOTE SERVICES: db was exited; started before the run'), r.out);
    assert.match(r.out, /^REMOTE SERVICES: up — pc2 docker 27\.1\.0 db db healthy \(held until /m, r.out);

    // One that does not come up after its start: refused; its Heal is never run.
    s.container('db', 'created 0 -');
    fs.writeFileSync(path.join(s.bin, 'stuck-db'), '');
    s.forget();
    const stuck = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(stuck.code, 12, stuck.out);
    assert.deepEqual(svcLines(stuck.out), ['REMOTE SERVICES: db could not start — it is created after 5s; the run was not started'], stuck.out);
    assert.ok(!s.calls().some((c) => /HEAL/.test(c)), 'no Heal: ' + s.calls().join(' | '));
  } finally { s.done(); }
});

test('[B8 B7] a record that is there but cannot be read, or is of another version: list exits 3 and the run is refused (exit 12)', () => {
  for (const spoil of [() => '{ not json', (text) => text.replace(/"version": 1/, '"version": 99')]) {
    const s = setup();
    try {
      startedThenStopped(s);
      const recs = s.records();
      assert.ok(Object.keys(recs).length, 'the first preflight wrote a record');
      for (const [rel, text] of Object.entries(recs)) fs.writeFileSync(path.join(s.notes, rel), spoil(text));
      const list = s.node('list', s.repo);
      assert.equal(list.code, 3, 'list: ' + JSON.stringify(list));
      const r = s.bash('remote-services.sh', ['--hold', '30']);
      assert.equal(r.code, 12, r.out);
      assert.match(svcLines(r.out).join('\n'), /could not be checked — .*; the run was not started$/, r.out);
      assert.deepEqual(s.calls(), [], 'the second PC was not asked at all');
    } finally { s.done(); }
  }
});

test('[B7] the task pointer cannot be read: list fails, and the run is refused', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    const dir = path.join(s.state, 'sanad-task');
    for (const f of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, f), '{ broken');
    assert.equal(s.node('list', s.repo).code, 3);
    const r = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(r.code, 12, r.out);
    assert.match(r.out, /^REMOTE SERVICES: .*could not be checked — .*; the run was not started$/m, r.out);
  } finally { s.done(); }
});

test('[B6] preflight says REMOTE-DOWN (4) or NO-REMOTE (3) for a task that started a service: the run is refused, not let through', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    fs.writeFileSync(path.join(s.bin, 'down'), '');
    const down = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(down.code, 12, down.out);
    assert.match(down.out, /^REMOTE SERVICES: db could not be checked — REMOTE-DOWN: .*; the run was not started$/m, down.out);
    fs.rmSync(path.join(s.bin, 'down'));
    fs.rmSync(path.join(s.notes, 'second-pc.json'));
    const off = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(off.code, 12, off.out);
    assert.match(off.out, /^REMOTE SERVICES: db could not be checked — NO-REMOTE: .*; the run was not started$/m, off.out);
  } finally { s.done(); }
});

test('[B6] no record (the task started nothing there): the run goes on with no line and no call to the second PC', () => {
  const s = setup();
  try {
    const list = s.node('list', s.repo);
    assert.deepEqual([list.code, list.out], [0, ''], JSON.stringify(list));
    const r = s.bash('remote-services.sh', ['--hold', '30']);
    assert.deepEqual([r.code, r.out], [0, ''], r.out);
    assert.deepEqual(s.calls(), []);
  } finally { s.done(); }
});

test('[B9 B12] the task pointer goes away, or the task changes, while preflight brings the database up: no READY, "not recorded", exit non-zero', () => {
  const changes = {
    gone: (s) => `rm -f "${path.join(s.state, 'sanad-task').replace(/\\/g, '/')}"/*.json`,
    changed: (s) => `node -e "const f=process.argv[1];const t=JSON.parse(require('fs').readFileSync(f,'utf8'));t.startedAt=new Date().toISOString();require('fs').writeFileSync(f,JSON.stringify(t))" "${path.join(s.notes, 'task.json').replace(/\\/g, '/')}"`,
  };
  for (const [what, script] of Object.entries(changes)) {
    const s = setup();
    try {
      s.container('db', 'exited 0 -');
      fs.writeFileSync(path.join(s.bin, 'on-up'), script(s) + '\n');
      const r = s.bash('remote-preflight.sh', ['--db']);
      assert.notEqual(r.code, 0, `${what}: ${r.out}`);
      assert.doesNotMatch(r.out, /^READY /m, `${what}: ${r.out}`);
      assert.match(r.out, /not recorded/, `${what}: ${r.out}`);
    } finally { s.done(); }
  }
});

test('[B9] the record cannot be saved: no READY, "not recorded", exit non-zero', () => {
  const s = setup();
  try {
    // A folder where the old one-file record goes, and a file where the per-service folder goes: no layout can be written.
    fs.mkdirSync(path.join(s.notes, 'remote-services.json'));
    fs.writeFileSync(path.join(s.notes, 'remote-services'), 'not a folder');
    s.container('db', 'running 0 healthy');
    const r = s.bash('remote-preflight.sh', ['--db']);
    assert.notEqual(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /^READY /m, r.out);
    assert.match(r.out, /not recorded/, r.out);
  } finally { s.done(); }
});

test('[B10] the database comes up and then the app does not: the database is recorded all the same', () => {
  const s = setup({ app: true });
  try {
    s.container('db', 'running 0 healthy');
    s.container('app', 'exited 0 -');
    fs.writeFileSync(path.join(s.bin, 'stuck-app'), '');
    const r = s.bash('remote-preflight.sh', ['--db', '--app']);
    assert.equal(r.code, 8, r.out);
    const list = s.node('list', s.repo);
    assert.deepEqual([list.code, list.out.trim()], [0, 'db'], 'the database this task brought up is recorded: ' + JSON.stringify(list));
  } finally { s.done(); }
});

test('[B11] two services are two record files: recording the app never rewrites the database\'s record', () => {
  const s = setup({ app: true });
  try {
    s.container('db', 'running 0 healthy');
    s.container('app', 'running 0 healthy');
    assert.equal(s.bash('remote-preflight.sh', ['--db']).code, 0);
    const before = s.records();
    assert.equal(Object.keys(before).length, 1, JSON.stringify(before));
    assert.equal(s.bash('remote-preflight.sh', ['--app']).code, 0);
    const after = s.records();
    for (const [rel, text] of Object.entries(before)) assert.equal(after[rel], text, `${rel} was rewritten by the app's record`);
    assert.equal(Object.keys(after).length, 2, JSON.stringify(after));
    const names = s.node('names', s.repo);
    assert.deepEqual([names.code, names.out.trim().split('\n')], [0, ['db db', 'app app']], JSON.stringify(names));
  } finally { s.done(); }
});
