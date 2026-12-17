import './safe-env.mjs';
// Round 4 (Codex review PR 113, reduced feature "green runs while the second PC's database starts"). red-proof.mjs starts
// `remote-preflight.sh --db` beside its sync, and its green run asks that --db run whether the database is ready while it
// runs (as on main, where the sync checked no service). The sync's remote-services.sh runs `remote-preflight.sh
// --started`, which then finds the recorded database running with health "starting" (its Up has just run). Rule:
//   - red-proof's sync (SANAD_DB_WATCHED=1, passed by red-proof only): taken at once, no wait, so green overlaps the start;
//   - every other run (evidence.mjs, bound with --task): waited for within --db's PREFLIGHT_WAIT_SECONDS, then it runs;
//   - on both: never a docker start, Up or Heal on it; unhealthy, restarting or paused refuses the run with one line.
// The second PC is the fake ssh of v15-fix-remote-fixture.mjs, wrapped here so the container's state changes on a later
// inspection; nothing reaches a real host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setup, startedThenStopped } from './v15-fix-remote-fixture.mjs';

const svcLines = (out) => out.split('\n').filter((l) => l.startsWith('REMOTE SERVICES:'));
const acted = (calls) => calls.filter((c) => /^ssh (DB-UP|APP-UP|HEAL-|docker start )/.test(c));
const WATCHED = { SANAD_DB_WATCHED: '1' };

// The recorded database is "running 0 starting"; from inspection <at> on it is <then>.
function starting(s, at = 3, then = 'running 0 healthy') {
  startedThenStopped(s);
  s.container('db', 'running 0 starting');
  fs.renameSync(path.join(s.bin, 'ssh'), path.join(s.bin, 'ssh-real'));
  fs.writeFileSync(path.join(s.bin, `then-${at}`), then + '\n');
  fs.writeFileSync(path.join(s.bin, 'ssh'), `#!/usr/bin/env bash
d="$(dirname "$0")"
case "\${@: -1}" in *'docker inspect'*'{{.Name}}'*' db')
  n=$(( $(cat "$d/polls" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$d/polls"
  [ -f "$d/then-$n" ] && cp "$d/then-$n" "$d/state-db" ;;
esac
exec bash "$d/ssh-real" "$@"
`, { mode: 0o755 });
}
const polls = (s) => Number(fs.readFileSync(path.join(s.bin, 'polls'), 'utf8').trim());
const again = (s) => { s.container('db', 'running 0 starting'); fs.rmSync(path.join(s.bin, 'polls'), { force: true }); s.forget(); };
const boundTask = (s) => ['--task', s.notes, JSON.parse(fs.readFileSync(path.join(s.notes, 'task.json'), 'utf8')).startedAt];

test('[r4 preflight:337] red-proof\'s sync (its --db run watches the database): a starting database is taken at once, green overlaps the start, nothing is started again', () => {
  const s = setup();
  try {
    starting(s);
    const sync = s.bash('remote-sync.sh', [], WATCHED);
    assert.notEqual(sync.code, 12, sync.out);
    assert.doesNotMatch(sync.out, /the run was not started/, sync.out);
    assert.match(sync.out, /^REMOTE SERVICES: up — pc2 docker 27\.1\.0 db db starting \(held until /m, sync.out);
    assert.equal(polls(s), 1, 'one inspection, no wait for its health');
    assert.deepEqual(acted(s.calls()), [], 'no docker start, Up or Heal: ' + s.calls().join(' | '));
  } finally { s.done(); }
});

test('[r4 preflight:337] a run with no --db run watching (evidence.mjs, bound to its task): it waits for the starting database, then runs; nothing is started again', () => {
  const s = setup();
  try {
    starting(s);
    const r = s.bash('remote-services.sh', ['--hold', '30', ...boundTask(s)]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^NOTE: db is running \(health starting\); waiting for it$/m, r.out);
    assert.match(r.out, /^REMOTE SERVICES: up — pc2 docker 27\.1\.0 db db healthy \(held until /m, r.out);
    assert.ok(polls(s) >= 3, 'it was waited for: ' + polls(s));
    assert.deepEqual(acted(s.calls()), [], s.calls().join(' | '));

    // A SANAD_DB_WATCHED left in the environment does not reach a run bound to its task: it still waits.
    again(s);
    const leaked = s.bash('remote-services.sh', ['--hold', '30', ...boundTask(s)], WATCHED);
    assert.equal(leaked.code, 0, leaked.out);
    assert.match(leaked.out, /db db healthy \(held until /, leaked.out);
    assert.ok(polls(s) >= 3, 'waited: ' + polls(s));

    // A sync with no watcher (pre-review) waits too.
    again(s);
    const plain = s.bash('remote-services.sh', ['--hold', '30']);
    assert.equal(plain.code, 0, plain.out);
    assert.ok(polls(s) >= 3, 'waited: ' + polls(s));
    assert.deepEqual(acted(s.calls()), [], s.calls().join(' | '));
  } finally { s.done(); }
});

test('[r4 preflight:337] a database that stops or turns unhealthy while waited for: the run is refused with one line, nothing is started', () => {
  for (const [then, word] of [['exited 0 -', 'exited'], ['running 0 unhealthy', 'unhealthy'], ['running 1 starting', 'restart count grew']]) {
    const s = setup();
    try {
      starting(s, 2, then);
      const r = s.bash('remote-services.sh', ['--hold', '30', ...boundTask(s)]);
      assert.equal(r.code, 12, `${then}: ${r.out}`);
      const lines = svcLines(r.out);
      assert.equal(lines.length, 1, `${then}: ${r.out}`);
      assert.match(lines[0], /^REMOTE SERVICES: db .*; the run was not started$/, `${then}: ${r.out}`);
      assert.ok(lines[0].includes(word), `${then}: the line names it: ${lines[0]}`);
      assert.deepEqual(acted(s.calls()), [], `${then}: nothing started or healed: ` + s.calls().join(' | '));
    } finally { s.done(); }
  }
});

test('[r4 preflight:337] unhealthy, restarting or paused is refused at once on both paths, with one line, nothing started', () => {
  for (const row of ['running 0 unhealthy', 'restarting 1 -', 'paused 0 starting']) {
    for (const [pathName, more] of [['watched', WATCHED], ['bound', {}]]) {
      const s = setup();
      try {
        startedThenStopped(s);
        s.container('db', row);
        const r = s.bash('remote-services.sh', ['--hold', '30', ...(pathName === 'bound' ? boundTask(s) : [])], more);
        assert.equal(r.code, 12, `${row} ${pathName}: ${r.out}`);
        const lines = svcLines(r.out);
        assert.equal(lines.length, 1, `${row} ${pathName}: ${r.out}`);
        assert.match(lines[0], /^REMOTE SERVICES: db .*; the run was not started$/, `${row} ${pathName}: ${r.out}`);
        assert.ok(lines[0].includes(row.split(' ')[0]), `${row} ${pathName}: the line names the state: ${lines[0]}`);
        assert.deepEqual(acted(s.calls()), [], `${row} ${pathName}: nothing started or healed: ` + s.calls().join(' | '));
      } finally { s.done(); }
    }
  }
});
