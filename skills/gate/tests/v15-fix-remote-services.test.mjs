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
import { pathToFileURL } from 'node:url';
import { setup, startedThenStopped, remoteDir } from './v15-fix-remote-fixture.mjs';

const svcLines = (out) => out.split('\n').filter((l) => l.startsWith('REMOTE SERVICES:'));
// A value as one single-quoted shell word: nothing in it is ever run.
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const acted = (calls) => calls.filter((c) => /^ssh (DB-UP|APP-UP|HEAL-|docker start )/.test(c));

// Round 4: "starting" is waited for first (taken at once only under red-proof's SANAD_DB_WATCHED=1:
// v15-fix-r4-started-waits.test.mjs); one still starting after the wait is refused here.
test('[B1] a recorded database that is running but unhealthy or still starting after the wait: the run is refused with one line, and no Up, start or Heal runs', () => {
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

test('[B1] a task-mode sync whose recorded app is still starting after the wait: the sync stops (exit 12) and never runs the app\'s Up or Heal on the shared app', () => {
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
    assert.match(down.out, /^REMOTE SERVICES: .*could not be checked — REMOTE-DOWN: .*; the run was not started$/m, down.out);
    fs.rmSync(path.join(s.bin, 'down'));
    // 1.6.4 item 6: a task with no record uses the second PC by default; the owner's "not on pc2" turns it off.
    const rec = JSON.parse(fs.readFileSync(path.join(s.notes, 'second-pc.json'), 'utf8'));
    fs.writeFileSync(path.join(s.notes, 'second-pc.json'), JSON.stringify({ ...rec, words: 'Not on the second PC for this task.', off: true }));
    const off = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(off.code, 12, off.out);
    assert.match(off.out, /^REMOTE SERVICES: .*could not be checked — NO-REMOTE: .*; the run was not started$/m, off.out);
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
  // 2026-12-16 round 2: every path goes into the command single-quoted (sq), so a temp folder holding $(...), a quote or a
  // backtick is a plain name, never a command.
  const changes = {
    gone: (s) => `rm -f ${sq(path.join(s.state, 'sanad-task').replace(/\\/g, '/'))}/*.json`,
    changed: (s) => `node -e ${sq("const f=process.argv[1];const t=JSON.parse(require('fs').readFileSync(f,'utf8'));t.startedAt=new Date().toISOString();require('fs').writeFileSync(f,JSON.stringify(t))")} ${sq(path.join(s.notes, 'task.json').replace(/\\/g, '/'))}`,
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

// 2026-12-16 round 2 (Codex recheck of PR 113, family 16 made simpler). Rule: --started takes no names; remote-preflight.sh
// reads this task's records itself, and a record counts only when it names the host it was made on, a start time equal to
// the task's and a plain container name. One complete inspection of exactly that container decides; only exited or
// created is started. The decision is an exit code: remote-services.sh reads no printed text. Anything else refuses.

test('[r2 preflight:141] --started takes no names from its caller: a name is a wrong option, and with no record nothing is started', () => {
  const s = setup();
  try {
    s.container('db', 'exited 0 -');
    const named = s.bash('remote-preflight.sh', ['--started', 'db:db', '--hold', '30']);
    assert.notEqual(named.code, 0, named.out);
    assert.doesNotMatch(named.out, /^READY |^REMOTE SERVICES: up/m, named.out);
    assert.deepEqual(acted(s.calls()), [], 'nothing started: ' + s.calls().join(' | '));
    const bare = s.bash('remote-preflight.sh', ['--started', '--hold', '30']);
    assert.notEqual(bare.code, 0, bare.out);
    assert.match(bare.out, /^REMOTE SERVICES: .*; the run was not started$/m, bare.out);
    assert.deepEqual(acted(s.calls()), [], 'nothing started: ' + s.calls().join(' | '));
  } finally { s.done(); }
});

test('[r2 preflight:288-292] only a complete inspection of exactly the recorded container counts: another container (ID prefix), a failed ssh or a short answer refuses and starts nothing', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const cases = {
    'another container answers': (s) => fs.writeFileSync(path.join(s.bin, 'inspect-name'), '/other'),
    'ssh ends with 255': (s) => { s.container('db', 'running 0 healthy'); fs.writeFileSync(path.join(s.bin, 'inspect-rc'), '255'); },
    'only the status': (s) => s.container('db', 'exited'),
  };
  for (const [what, make] of Object.entries(cases)) {
    const s = setup();
    try {
      startedThenStopped(s);
      make(s);
      const r = s.bash('remote-services.sh', ['--hold', '30']);
      assert.equal(r.code, 12, `${what}: ${r.out}`);
      const lines = svcLines(r.out);
      assert.equal(lines.length, 1, `${what}: ${r.out}`);
      assert.match(lines[0], /^REMOTE SERVICES: db .*; the run was not started$/, `${what}: ${r.out}`);
      assert.deepEqual(acted(s.calls()), [], `${what}: nothing started: ` + s.calls().join(' | '));
    } finally { s.done(); }
  }
});

test('[r2 services.mjs:91] a record whose start time is empty is not sure: list exits 3 and the run is refused', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    const file = path.join(s.notes, 'remote-services', 'db.json');
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...rec, startedAt: '' }, null, 2) + '\n');
    const list = s.node('list', s.repo);
    assert.equal(list.code, 3, JSON.stringify(list));
    const r = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(r.code, 12, r.out);
    assert.match(r.out, /^REMOTE SERVICES: .*could not be checked — .*; the run was not started$/m, r.out);
    assert.deepEqual(s.calls(), [], 'the second PC was not asked');
  } finally { s.done(); }
});

// 2026-12-16 round 2 (owner: 1.5.0 needs less of the owner, never more): an earlier task's record, or the first build's
// remote-services.json, is not this task's: it never counts and never refuses, so nobody removes it by hand.
test('[r2 owner] an earlier task\'s record and an old remote-services.json are ignored: nothing to check, the run goes on, nothing to remove', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    const file = path.join(s.notes, 'remote-services', 'db.json');
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...rec, startedAt: '2001-01-01T00:00:00.000Z' }, null, 2) + '\n');
    fs.writeFileSync(path.join(s.notes, 'remote-services.json'), JSON.stringify({ version: 1, labels: ['db'], startedAt: rec.startedAt }) + '\n');
    const list = s.node('list', s.repo);
    assert.deepEqual([list.code, list.out], [0, ''], JSON.stringify(list));
    const r = s.bash('remote-services.sh', ['--hold', '30']);
    assert.deepEqual([r.code, r.out], [0, ''], r.out);
    assert.deepEqual(s.calls(), [], 'the second PC was not asked');
    assert.ok(fs.existsSync(file), 'nothing was removed');
  } finally { s.done(); }
});

test('[r2 services.mjs:122] a record names the host it was made on: once sanad.remoteHost names another PC, the run is refused and nothing is started there', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.notes, 'remote-services', 'db.json'), 'utf8')).host, 'pc2');
    s.git('config', 'sanad.remoteHost', 'pc3');
    const r = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(r.code, 12, r.out);
    assert.match(r.out, /^REMOTE SERVICES: .*; the run was not started$/m, r.out);
    assert.deepEqual(acted(s.calls()), [], 'nothing started on pc3: ' + s.calls().join(' | '));
  } finally { s.done(); }
});

test('[r2 services.mjs:118] the record folder is a link: nothing is written through it, and it is not read as a record', () => {
  const s = setup();
  try {
    const other = path.join(s.root, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'db.json'), 'precious\n');
    fs.symlinkSync(other, path.join(s.notes, 'remote-services'), 'junction');
    s.container('db', 'running 0 healthy');
    const r = s.bash('remote-preflight.sh', ['--db']);
    assert.notEqual(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /^READY /m, r.out);
    assert.match(r.out, /not recorded/, r.out);
    assert.deepEqual(fs.readdirSync(other), ['db.json'], 'nothing new in the linked folder');
    assert.equal(fs.readFileSync(path.join(other, 'db.json'), 'utf8'), 'precious\n');
    assert.equal(s.node('list', s.repo).code, 3, 'a linked record folder is not sure');
  } finally { s.done(); }
});

test('[r2 services.mjs:123] a record is written under a lock; a task that changes during the write gets the earlier file back', async () => {
  const s = setup();
  try {
    // (a) another writer holds the lock: nothing is written, no READY.
    const dir = path.join(s.notes, 'remote-services');
    fs.mkdirSync(path.join(dir, 'record.lock'), { recursive: true });
    s.container('db', 'running 0 healthy');
    const r = s.bash('remote-preflight.sh', ['--db']);
    assert.notEqual(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /^READY /m, r.out);
    assert.match(r.out, /not recorded/, r.out);
    assert.ok(!fs.existsSync(path.join(dir, 'db.json')), 'nothing written under another writer\'s lock');
    fs.rmdirSync(path.join(dir, 'record.lock'));

    // (b) the task changes right after the rename: the file that was there before is put back, and the record fails.
    fs.writeFileSync(path.join(dir, 'db.json'), 'the next task\'s record\n');
    const keep = { ...process.env };
    Object.assign(process.env, { SANAD_STATE_DIR: s.state, GIT_CONFIG_GLOBAL: s.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: '1' });
    const rename = fs.renameSync;
    try {
      const mod = await import(pathToFileURL(path.join(remoteDir, 'remote-services.mjs')).href + '?r2');
      const task = mod.taskOf(s.repo);
      let once = false;
      fs.renameSync = (a, b) => {
        rename(a, b);
        if (once) return;
        once = true;
        const tf = path.join(s.notes, 'task.json');
        const t = JSON.parse(fs.readFileSync(tf, 'utf8'));
        fs.writeFileSync(tf, JSON.stringify({ ...t, startedAt: new Date(Date.now() + 5000).toISOString() }));
      };
      assert.throws(() => mod.recordService(s.repo, task, 'pc2', 'db', 'db'), /changed/);
      assert.equal(fs.readFileSync(path.join(dir, 'db.json'), 'utf8'), 'the next task\'s record\n', 'the earlier file is back');
    } finally {
      fs.renameSync = rename;
      for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
      Object.assign(process.env, keep);
    }
  } finally { s.done(); }
});

test('[r2 preflight:81] the task is read before the owner\'s ask is checked: a task replaced right after that check records nothing', () => {
  const s = setup();
  try {
    // node on PATH is this test's wrapper: after `second-pc.mjs host` answered, it gives the notes folder a new task (with its
    // own ask), as a new task in reused notes would.
    const real = process.execPath.replace(/\\/g, '/');
    const swap = path.join(s.bin, 'swap.cjs');
    fs.writeFileSync(swap, `const fs=require('fs'),p=require('path');const n=${JSON.stringify(s.notes)};const at=new Date(Date.now()+5000).toISOString();
for (const f of ['task.json','second-pc.json']){const x=JSON.parse(fs.readFileSync(p.join(n,f),'utf8'));x.startedAt=at;fs.writeFileSync(p.join(n,f),JSON.stringify(x));}
fs.rmSync(__filename);\n`);
    fs.writeFileSync(path.join(s.bin, 'node'), `#!/usr/bin/env bash\nd="$(dirname "$0")"\n${sq(real)} "$@"; rc=$?\ncase "$1" in *second-pc.mjs) [ "$2" = host ] && [ -f "$d/swap.cjs" ] && ${sq(real)} "$d/swap.cjs" ;; esac\nexit $rc\n`, { mode: 0o755 });
    s.container('db', 'running 0 healthy');
    const r = s.bash('remote-preflight.sh', ['--db']);
    assert.ok(!fs.existsSync(swap), 'the wrapper ran: ' + r.out);
    assert.notEqual(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /^READY /m, r.out);
    assert.match(r.out, /not recorded/, r.out);
  } finally { s.done(); }
});

test('[r2 red-proof B13] --db finds the database already running but not ready: it is waited for, never restarted by its Up or Heal', () => {
  for (const row of ['running 0 starting', 'running 0 unhealthy', 'restarting 1 -']) {
    const s = setup();
    try {
      s.container('db', row);
      const r = s.bash('remote-preflight.sh', ['--db']);
      assert.equal(r.code, 7, `${row}: ${r.out}`);
      assert.match(r.out, /^DB-DOWN: db on pc2 is /m, r.out);
      assert.deepEqual(acted(s.calls()), [], `${row}: no Up, start or Heal: ` + s.calls().join(' | '));
    } finally { s.done(); }
  }
});

test('[r2 services.sh:49 :65] the run goes on only on remote-preflight.sh --started\'s own exit 0; a broken tool in a pipeline refuses it', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    fs.writeFileSync(path.join(s.bin, 'tr'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    const r = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(r.code, 12, r.out);
    assert.match(r.out, /^REMOTE SERVICES: .*; the run was not started$/m, r.out);
    assert.deepEqual(acted(s.calls()), [], 'nothing started: ' + s.calls().join(' | '));
  } finally { s.done(); }
});

// 2026-12-16 (Codex review PR 113, family 16, round 4): evidence.mjs hands the task the run was bound to (--task <notes>
// <startedAt>, read before its wait for the machine) down to remote-preflight.sh --started, which reads that task's
// records only while the folder's pointer still names it.
test('[r4 services.sh] the run\'s own task is handed in: its stopped service is started; a task that took the folder since gets the run refused', () => {
  const s = setup();
  try {
    startedThenStopped(s);
    const bound = JSON.parse(fs.readFileSync(path.join(s.notes, 'task.json'), 'utf8')).startedAt;
    const ok = s.bash('remote-services.sh', ['--hold', '30', '--task', s.notes, bound]);
    assert.equal(ok.code, 0, ok.out);
    assert.deepEqual(acted(s.calls()), ['ssh docker start db'], s.calls().join(' | '));
    s.container('db', 'exited 0 -');
    s.forget();
    // A new task in the same notes folder (with its own ask for the second PC), after the run was bound.
    const at = new Date(Date.parse(bound) + 5000).toISOString();
    for (const f of ['task.json', 'second-pc.json']) { const file = path.join(s.notes, f); fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), startedAt: at })); }
    const r = s.bash('remote-services.sh', ['--hold', '30', '--task', s.notes, bound]);
    assert.equal(r.code, 12, r.out);
    assert.equal(svcLines(r.out).length, 1, r.out);
    assert.match(svcLines(r.out)[0], /; the run was not started$/, r.out);
    assert.deepEqual(acted(s.calls()), [], 'nothing started for the other task: ' + s.calls().join(' | '));
    // A --task with a part missing is a wrong call.
    assert.equal(s.bash('remote-services.sh', ['--hold', '30', '--task', s.notes]).code, 2);
  } finally { s.done(); }
});
