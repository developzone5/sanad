import './safe-env.mjs';
// 2026-12-16 (Codex review of PR 114, family 51: service start, items R12-R14). The rule: only services whose image name
// is exactly a known database, cache or mail image (or that the review names); never a service that mounts or reads
// anything from the host; every picked service must report up, or the start fails and is removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tempRoot, cleanRoots, makeRepo } from './v16-fixture.mjs';
import { fakeDocker, COMPOSE } from './v16-fix-fake-docker.mjs';
import { pickServices, servicesUp } from '../scripts/review-services.mjs';

test.after(cleanRoots);

const svc = (name, ...lines) => [`  ${name}:`, ...lines.map((l) => `    ${l}`)];
const file = (...blocks) => ['services:', ...blocks.flat(), ''].join('\n');

test('R14: an image whose name only starts like a known one is never picked', () => {
  const text = file(svc('ui', 'image: mongo-express:1'), svc('exporter', 'image: oliver006/redis-exporter'), svc('cache', 'image: bitnami/redis:7'), svc('db', 'image: postgres:16'));
  assert.deepEqual(pickServices(text).services, ['cache', 'db']);
});

test('R13: a picked service that mounts anything from the host starts nothing', () => {
  for (const [key, item] of [['volumes:', '- ./pgdata:/var/lib/postgresql/data'], ['volumes:', '- /srv/pg:/var/lib/postgresql/data'], ['volumes:', '- type: bind'], ['volumes: ["./x:/y"]', ''], ['volumes_from:', '- container:owner-db'], ['configs:', '- cfg'], ['secrets:', '- pw']]) {
    const text = file(svc('db', 'image: postgres:16', key, ...(item ? [`  ${item}`] : [])), svc('cache', 'image: redis:7'));
    const p = pickServices(text);
    assert.deepEqual(p.services, [], `${key} ${item}`);
    assert.match(p.why, /not sure — db may mount from the host.*no service is started/, key);
    assert.deepEqual(pickServices(text, ['db']).services, [], `${key}: a named service too`);
  }
  // A key this reader cannot read plainly at a service's key level is not sure either.
  assert.deepEqual(pickServices(file(svc('db', 'image: postgres:16', '"volumes": ["./x:/y"]'))).services, []);
  // A service with no host mount still starts; services not picked are not looked at.
  assert.deepEqual(pickServices(file(svc('db', 'image: postgres:16'), svc('app', 'image: example/app', 'volumes:', '  - ./src:/src'))).services, ['db']);
});

test('R13: a named volume of this project still starts (as #114 did); an external or fixed-name one does not', () => {
  const db = svc('db', 'image: postgres:16', 'volumes:', '  - pgdata:/var/lib/postgresql/data');
  assert.deepEqual(pickServices([...file(db).split('\n'), 'volumes:', '  pgdata:', ''].join('\n')).services, ['db']);
  assert.deepEqual(pickServices([...file(db).split('\n'), 'volumes:', '  pgdata: {}', ''].join('\n')).services, ['db']);
  for (const under of ['external: true', 'name: owner-pgdata', 'driver_opts:']) {
    assert.deepEqual(pickServices([...file(db).split('\n'), 'volumes:', '  pgdata:', `    ${under}`, ''].join('\n')).services, [], under);
  }
  assert.deepEqual(pickServices(file(db)).services, [], 'a volume the file does not declare');
});

test('R13: what a picked service depends on starts with it (as #114 did) and is checked the same way', () => {
  const r = makeRepo('svc-start', { 'docker-compose.yml': file(svc('db', 'image: postgres:16', 'depends_on:', '  - seed'), svc('seed', 'image: example/seed'), svc('app', 'image: example/app')) });
  const d = fakeDocker();
  const up = servicesUp({ notes: path.join(tempRoot('svc-start-notes'), 'notes'), id: 'pr-1', repo: r.repo, file: 'docker-compose.yml', run: d.run });
  assert.equal(up.ok, true, up.line);
  assert.deepEqual(d.calls.find((c) => c.words[0] === 'compose').words.slice(-2), ['db', 'seed'], 'listed, and checked up');
  const mapForm = file(svc('db', 'image: postgres:16', 'depends_on:', '  seed:', '    condition: service_started'), svc('seed', 'image: example/seed'));
  assert.deepEqual(pickServices(mapForm).services, ['db', 'seed']);
  const hostDep = file(svc('db', 'image: postgres:16', 'depends_on:', '  - files'), svc('files', 'image: example/files', 'volumes:', '  - ./data:/data'));
  assert.deepEqual(pickServices(hostDep).services, [], 'a dependency with a bind mount stops the start');
  // Round 4 (finding 6b): an inline list of plain names starts, as #114 did; one that is not plain is not sure.
  assert.deepEqual(pickServices(file(svc('db', 'image: postgres:16', 'depends_on: [seed]'), svc('seed', 'image: x'))).services, ['db', 'seed'], 'an inline list of plain names');
  assert.deepEqual(pickServices(file(svc('db', 'image: postgres:16', 'depends_on: {seed: {condition: service_started}}'), svc('seed', 'image: x'))).services, [], 'not plain: not sure');
});

test('R12: every picked service must have its own container up, or the start fails and is removed', () => {
  const r = makeRepo('svc-start', { 'docker-compose.yml': COMPOSE });
  const d = fakeDocker({ skip: ['cache'] });
  const up = servicesUp({ notes: path.join(tempRoot('svc-start-notes'), 'notes'), id: 'pr-2', repo: r.repo, file: path.join(r.repo, 'docker-compose.yml'), run: d.run });
  assert.equal(up.ok, false, up.line);
  assert.match(up.line, /cache/);
  assert.equal(d.containers.length, 0, 'what was started is removed');
});
