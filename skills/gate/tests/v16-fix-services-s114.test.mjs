import './safe-env.mjs';
// 2026-12-16 (Codex check s114 of PR 114, families 40, 50, 51 and 52). The rules: a docker call on this PC goes only to
// this PC's own docker; an id is this run's only when docker itself lists it under this run's exact label; a step that
// cannot list its ids keeps its record and never claims a removal; a start still running keeps its record; a record
// names where its services run and nothing else is touched; the compose file is read plainly or not at all; the reviewed
// commit is the one git names in the reviewed worktree. Docker is v16-fix-fake-docker.mjs; no docker or ssh is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempRoot, cleanRoots, makeRepo, gitEnv } from './v16-fixture.mjs';
import { fakeDocker, COMPOSE } from './v16-fix-fake-docker.mjs';
import { pickServices, servicesUp, servicesDown, recordFile, defaultRun } from '../scripts/review-services.mjs';

test.after(cleanRoots);

const setup = (files = { 'docker-compose.yml': COMPOSE }) => {
  const r = makeRepo('s114', files);
  return { ...r, notes: path.join(tempRoot('s114-notes'), 'notes'), file: 'docker-compose.yml' };
};
const up = (s, d, id, extra = {}) => servicesUp({ notes: s.notes, id, repo: s.repo, file: s.file, run: d.run, ...extra });
const down = (s, d, id, extra = {}) => servicesDown({ notes: s.notes, id, repo: s.repo, run: d.run, ...extra });
const readRec = (s, id) => JSON.parse(fs.readFileSync(recordFile(s.notes, id), 'utf8'));
const second = { where: 'second-pc', host: 'pc2' };
const hostOf = (c) => (c.argv[0] === 'ssh' ? c.argv.at(-2) : 'here');
const composeCall = (d) => d.calls.find((c) => c.words[0] === 'compose');

test('s114-1: a docker call on this PC never follows DOCKER_HOST or a context to another machine', () => {
  const s = setup();
  const away = fakeDocker({ endpoint: 'ssh://pc2' });
  const r = up(s, away, 'pr-1');
  assert.equal(r.ok, false, r.line);
  assert.match(r.line, /not this PC's own docker/);
  assert.equal(composeCall(away), undefined, 'nothing started');
  assert.equal(fs.existsSync(recordFile(s.notes, 'pr-1')), false);
  const d = fakeDocker({ endpoint: 'unix:///run/user/1000/docker.sock' });
  assert.equal(up(s, d, 'pr-2').ok, true);
  for (const c of d.calls.filter((x) => x.words[0] !== 'context')) assert.equal(c.endpoint, 'unix:///run/user/1000/docker.sock', c.argv.join(' '));
});

test('s114-2: an id a shell prints before every listing never becomes this run\'s id, nor a removal', () => {
  const s = setup();
  let owners = '';
  const d = fakeDocker({ noise: () => `${owners}\n` });
  owners = d.add(d.containers, d.next(), 'owner-app', 'db');
  const r = up(s, d, 'pr-3');
  if (fs.existsSync(recordFile(s.notes, 'pr-3'))) {
    assert.ok(!readRec(s, 'pr-3').containers.includes(owners), 'never recorded');
    down(s, d, 'pr-3');
  }
  assert.ok(!d.removed.includes(owners), 'the owner\'s container stays');
  assert.ok(d.containers.some((c) => c.id === owners));
  assert.equal(r.ok, true, r.line);
});

test('s114-3: ids that cannot be listed after the start keep the record; nothing is claimed removed; a later down removes them', () => {
  const s = setup();
  let on = true;
  const d = fakeDocker({ onCall: (w) => { if (w[0] === 'compose') on = false; } });
  const ask = () => (on ? { on: true, host: 'pc2' } : { on: false, host: 'pc2', why: 'not-asked' });
  const r = up(s, d, 'pr-4', { place: second, ask });
  assert.equal(r.ok, false);
  assert.doesNotMatch(r.line, /were removed/);
  assert.match(r.line, /nothing was removed/);
  assert.ok(fs.existsSync(recordFile(s.notes, 'pr-4')), 'the record keeps the run');
  assert.equal(d.containers.length, 2);
  on = true;
  const gone = down(s, d, 'pr-4', { ask });
  assert.equal(gone.ok, true, gone.line);
  assert.deepEqual([d.containers, d.volumes, d.networks], [[], [], []]);
});

test('s114-4: a down while a start of the same review still runs keeps its record; a second start is refused', () => {
  const s = setup();
  let inner = null;
  const d = fakeDocker({ onCall: (w) => {
    if (w[0] !== 'compose' || inner) return;
    inner = { down: down(s, d, 'pr-5') };
    inner.up = up(s, d, 'pr-5');
  } });
  const r = up(s, d, 'pr-5');
  assert.equal(r.ok, true, r.line);
  assert.equal(inner.down.ok, false, inner.down.line);
  assert.match(inner.down.line, /still being started/);
  assert.equal(inner.up.ok, false, inner.up.line);
  assert.equal(readRec(s, 'pr-5').containers.length, 2, 'the record holds this start\'s ids');
  // A start whose process is gone left a record with no ids: nothing is touched, the record goes (R7).
  fs.mkdirSync(s.notes, { recursive: true });
  const dead = { version: 2, project: 'sanad-review-pr-6-0123abcd', place: 'this-pc', host: 'unix:///var/run/docker.sock', state: 'starting', pid: 2147483646, commit: s.first, folder: '', services: ['db'], containers: [], volumes: [], networks: [] };
  fs.writeFileSync(recordFile(s.notes, 'pr-6'), JSON.stringify(dead));
  assert.match(down(s, d, 'pr-6').line, /nothing removed — this review recorded no id/);
  assert.equal(fs.existsSync(recordFile(s.notes, 'pr-6')), false);
});

test('s114-5: a record that does not say where its services run is refused; nothing is touched', () => {
  const s = setup();
  const d = fakeDocker();
  const id = d.add(d.containers, d.next(), 'sanad-review-pr-7-0123abcd', 'db');
  fs.mkdirSync(s.notes, { recursive: true });
  fs.writeFileSync(recordFile(s.notes, 'pr-7'), JSON.stringify({ version: 2, project: 'sanad-review-pr-7-0123abcd', state: 'started', services: ['db'], containers: [id], volumes: [], networks: [] }));
  const r = down(s, d, 'pr-7');
  assert.equal(r.ok, false);
  assert.deepEqual(d.calls, []);
  assert.ok(d.containers.some((c) => c.id === id));
});

test('s114-7: a volume replaced under the same name with another label between the listing and the removal stays', () => {
  const s = setup();
  const d = fakeDocker({ onCall: (w) => {
    if (w[0] !== 'rm') return;
    const k = d.volumes.findIndex((v) => v.labels['com.docker.compose.project'].startsWith('sanad-review-pr-8-'));
    if (k < 0) return;
    const name = d.volumes[k].id;
    d.volumes.splice(k, 1);
    d.add(d.volumes, name, 'owner-app');
  } });
  assert.equal(up(s, d, 'pr-8').ok, true);
  down(s, d, 'pr-8');
  assert.equal(d.volumes.length, 1, 'the owner\'s volume is still there');
  assert.equal(d.volumes[0].labels['com.docker.compose.project'], 'owner-app');
});

test('s114-8: a down sends nothing to a machine other than the one the check answered at its start', () => {
  const s = setup();
  let host = 'pc2';
  const d = fakeDocker({ onCall: (w) => { if (w[0] === 'rm') host = 'pc3'; } });
  const ask = () => ({ on: true, host });
  assert.equal(up(s, d, 'pr-9', { place: second, ask }).ok, true);
  d.calls.length = 0;
  const r = down(s, d, 'pr-9', { ask });
  assert.equal(r.ok, false, r.line);
  assert.deepEqual([...new Set(d.calls.map(hostOf))], ['pc2'], 'never pc3');
  assert.ok(fs.existsSync(recordFile(s.notes, 'pr-9')), 'what was not removed stays recorded');
});

test('s114-9: after a partial removal the record keeps only the ids that are still there', () => {
  const s = setup();
  const d = fakeDocker();
  assert.equal(up(s, d, 'pr-10').ok, true);
  const [db, cache] = readRec(s, 'pr-10').containers;
  d.failIds.push(cache);
  const r = down(s, d, 'pr-10');
  assert.equal(r.ok, false);
  assert.ok(d.removed.includes(db));
  assert.deepEqual(readRec(s, 'pr-10').containers, [cache], 'the removed one left the record');
});

test('s114-10: a down after the second PC was changed to another machine sends nothing and keeps the record', () => {
  const s = setup();
  let host = 'pc2';
  const d = fakeDocker();
  const ask = () => ({ on: true, host });
  assert.equal(up(s, d, 'pr-11', { place: second, ask }).ok, true);
  host = 'pc3';
  d.calls.length = 0;
  const r = down(s, d, 'pr-11', { ask });
  assert.equal(r.ok, false);
  assert.match(r.line, /pc2/);
  assert.deepEqual(d.calls, []);
  assert.ok(fs.existsSync(recordFile(s.notes, 'pr-11')));
  host = 'pc2';
  assert.equal(down(s, d, 'pr-11', { ask }).ok, true);
  assert.deepEqual(d.containers, []);
});

test('s114-11, 12, 14: a later YAML document, an interpolated image or a service named like an option is not sure', () => {
  const more = 'services:\n  cache:\n    image: redis:7\n---\nservices:\n  cache:\n    volumes:\n      - /:/host\n';
  assert.deepEqual(pickServices(more).services, [], 'a second document');
  assert.match(pickServices(more).why, /not sure/);
  const env = 'services:\n  cache:\n    image: ${CACHE_IMAGE:-bitnami/redis:7}\n  app:\n    image: example/app\n';
  assert.deepEqual(pickServices(env).services, [], 'the image docker would start is not known');
  const option = 'services:\n  --quiet-pull:\n    image: redis:7\n';
  assert.deepEqual(pickServices(option).services, []);
  assert.match(pickServices(option).why, /not sure/);
});

test('s114-15: a missing service is never proven up by an id a shell prints before each listing', () => {
  const s = setup();
  let first = '';
  const d = fakeDocker({ skip: ['cache'], noise: () => (first ? `${first}\n` : '') , onCall: (w) => { if (w[0] === 'ps' && !first && d.containers.length) first = d.containers[0].id; } });
  const r = up(s, d, 'pr-12');
  assert.equal(r.ok, false, r.line);
  assert.match(r.line, /service cache has no container/);
});

test('s114-18: with no --at, a start for another commit than the review plan\'s starts nothing', () => {
  const s = setup();
  fs.mkdirSync(s.notes, { recursive: true });
  fs.writeFileSync(path.join(s.notes, 'review-plan.json'), JSON.stringify({ version: 1, at: s.first }));
  s.write({ 'docker-compose.yml': 'services:\n  other:\n    image: mysql:8\n' }, 'moved on');
  const d = fakeDocker();
  const r = up(s, d, 'pr-13');
  assert.equal(r.ok, false);
  assert.match(r.line, /review plan/);
  assert.deepEqual(d.calls, []);
  const at = up(s, d, 'pr-13', { at: s.first });
  assert.equal(at.ok, true, at.line);
  assert.equal(composeCall(d).input, COMPOSE);
});

test('s114-19: an inherited GIT_DIR never makes the compose file another repository\'s', () => {
  const s = setup();
  const other = makeRepo('s114-other', { 'docker-compose.yml': 'services:\n  other:\n    image: mysql:8\n' });
  const d = fakeDocker();
  const r = up(s, d, 'pr-14', { env: { ...gitEnv(), GIT_DIR: path.join(other.repo, '.git') } });
  assert.equal(r.ok, true, r.line);
  assert.equal(composeCall(d).input, COMPOSE);
});

test('s114-7: on a docker older than 23 (no `all` filter) the recorded volumes still go, under the exact label', () => {
  const s = setup();
  const d = fakeDocker({ oldPrune: true });
  assert.equal(up(s, d, 'pr-15').ok, true);
  const r = down(s, d, 'pr-15');
  assert.equal(r.ok, true, r.line);
  assert.deepEqual(d.volumes, []);
});

test('decision 3: the default runner hands a file to the program\'s input as it is (the commit\'s archive)', () => {
  const dir = tempRoot('s114-input');
  const file = path.join(dir, 'in.bin');
  fs.writeFileSync(file, Buffer.from([0, 255, 10, 13, 65]));
  const r = defaultRun([process.execPath, '-e', 'let n=[];process.stdin.on("data",(b)=>n.push(...b));process.stdin.on("end",()=>process.stdout.write(n.join(",")))'], { inputFile: file });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '0,255,10,13,65');
});
