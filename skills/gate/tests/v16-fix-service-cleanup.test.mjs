import './safe-env.mjs';
// 2026-12-16 (Codex review of PR 114, family 50: service cleanup, items R5-R9 and R11). The rule: `down` removes only
// the ids this run recorded itself (its own record, written when it started them), and only while each still carries
// this run's own label; nothing recorded, nothing touched. Docker is the test's own (v16-fix-fake-docker.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempRoot, cleanRoots, makeRepo } from './v16-fixture.mjs';
import { fakeDocker, COMPOSE } from './v16-fix-fake-docker.mjs';
import { servicesUp, servicesDown, recordFile } from '../scripts/review-services.mjs';

test.after(cleanRoots);

const setup = () => {
  const r = makeRepo('svc-cleanup', { 'docker-compose.yml': COMPOSE });
  const notes = path.join(tempRoot('svc-cleanup-notes'), 'notes');
  return { repo: r.repo, notes, file: path.join(r.repo, 'docker-compose.yml') };
};
const up = (s, d, id, extra = {}) => servicesUp({ notes: s.notes, id, repo: s.repo, file: s.file, run: d.run, ...extra });
const down = (s, d, id) => servicesDown({ notes: s.notes, id, repo: s.repo, run: d.run });
// docker's own words of each call (after `docker -H <this PC's endpoint>`); volumes go by `volume prune` under the label.
const rmCalls = (d) => d.calls.filter((c) => /^(rm|volume rm|volume prune|network rm)\b/.test(c.words.join(' ')));
// A finished start's record as review-services.mjs writes it (Codex check s114: it names its machine and its state).
const record = (s, id, rec) => {
  fs.mkdirSync(s.notes, { recursive: true });
  fs.writeFileSync(recordFile(s.notes, id), JSON.stringify({ version: 2, state: 'started', place: 'this-pc', host: 'unix:///var/run/docker.sock', services: ['db'], containers: [], volumes: [], networks: [], ...rec }));
};

test('R5: two review ids that differ never share a record, even when their plain names are the same', () => {
  const s = setup();
  assert.notEqual(recordFile(s.notes, 'PR 42 / abc'), recordFile(s.notes, 'pr-42-abc'));
  assert.notEqual(recordFile(s.notes, 'pr-42-abc'), recordFile(s.notes, 'pr-42-abd'));
  assert.equal(recordFile(s.notes, 'pr-42-abc'), recordFile(s.notes, 'pr-42-abc'), 'the same id finds its own record');
});

test('R6: a start never records what an earlier start left under the same review id, and never overwrites its record', () => {
  const s = setup();
  const d = fakeDocker();
  const old = d.add(d.containers, d.next(), 'sanad-review-pr-1', 'db');
  const first = up(s, d, 'pr-1');
  assert.equal(first.ok, true, first.line);
  const rec = JSON.parse(fs.readFileSync(recordFile(s.notes, 'pr-1'), 'utf8'));
  assert.ok(!rec.containers.includes(old), 'the earlier run\'s container is not this run\'s');
  assert.match(rec.project, /^sanad-review-pr-1-[0-9a-f]{8}$/, 'each start has its own label');
  const calls = d.calls.length;
  const second = up(s, d, 'pr-1');
  assert.equal(second.ok, false);
  assert.match(second.line, /earlier start of this review/);
  assert.equal(d.calls.length, calls, 'nothing is started or listed');
  assert.deepEqual(JSON.parse(fs.readFileSync(recordFile(s.notes, 'pr-1'), 'utf8')), rec, 'the first record is kept as it was');
});

test('R7: a record with no ids touches nothing, even when containers carry its label', () => {
  const s = setup();
  const d = fakeDocker();
  const project = 'sanad-review-pr-2-0123abcd';
  d.add(d.containers, d.next(), project, 'db');
  record(s, 'pr-2', { project });
  const r = down(s, d, 'pr-2');
  assert.deepEqual(rmCalls(d), [], 'no discovery by label, no removal');
  assert.match(r.line, /nothing removed/);
  assert.equal(d.containers.length, 1);
});

test('R8: a recorded id is removed only while it still carries this run\'s own label', () => {
  const s = setup();
  const d = fakeDocker();
  const project = 'sanad-review-pr-3-0123abcd';
  const mine = d.add(d.containers, d.next(), project, 'db');
  const owners = d.add(d.containers, d.next(), 'owner-app', 'db');
  d.add(d.containers, 'user-db', 'owner-app', 'db');
  record(s, 'pr-3', { project, containers: [mine, owners, 'user-db'] });
  const r = down(s, d, 'pr-3');
  assert.equal(r.ok, true, r.line);
  assert.deepEqual(d.removed, [mine]);
  for (const c of rmCalls(d)) for (const id of [owners, 'user-db']) assert.ok(!c.argv.join(' ').includes(id), c.argv.join(' '));
  const forged = 'sanad-review-other-0123abcd';
  record(s, 'pr-4', { project: forged, containers: [owners] });
  assert.equal(down(s, d, 'pr-4').ok, false, 'a record whose label is not this review\'s is not one this tool wrote');
  assert.ok(d.containers.some((c) => c.id === owners));
});

test('R9: words a shell prints around docker\'s answer never become ids', () => {
  const s = setup();
  const d = fakeDocker({ noise: 'db\nWelcome to pc2\n' });
  const r = up(s, d, 'pr-5');
  assert.equal(r.ok, true, r.line);
  const rec = JSON.parse(fs.readFileSync(recordFile(s.notes, 'pr-5'), 'utf8'));
  for (const id of [...rec.containers, ...rec.networks]) assert.match(id, /^[0-9a-f]{64}$/);
  for (const v of rec.volumes) assert.ok(v.startsWith(`${rec.project}_`), v);
  assert.ok(![...rec.containers, ...rec.volumes, ...rec.networks].some((x) => ['db', 'Welcome', 'to', 'pc2'].includes(x)));
});

test('R11: a kind removed once is dropped from the record; another down never removes it again', () => {
  const s = setup();
  const d = fakeDocker({ fail: ['volumes'] });
  assert.equal(up(s, d, 'pr-6', { services: ['db'] }).ok, true);
  const first = down(s, d, 'pr-6');
  assert.equal(first.ok, false);
  const rec = JSON.parse(fs.readFileSync(recordFile(s.notes, 'pr-6'), 'utf8'));
  assert.deepEqual([rec.containers, rec.networks], [[], []], 'the removed containers and networks left the record');
  assert.equal(rec.volumes.length, 1, 'the volume that is still there stays');
  d.fail.length = 0;
  d.calls.length = 0;
  const second = down(s, d, 'pr-6');
  assert.equal(second.ok, true, second.line);
  assert.deepEqual(rmCalls(d).map((c) => c.words.slice(0, 2).join(' ')), ['volume prune'], 'only the volume, once');
  assert.equal(fs.existsSync(recordFile(s.notes, 'pr-6')), false);
});
