import './safe-env.mjs';
// 2026-12-16 (PR 114, owner decision 3, through the hand-over): "a review service with relative paths on the second PC is
// brought back". The reviewed commit goes into one new folder of its own on the second PC (git archive of that commit;
// the tool never deletes it), docker compose runs there with --project-directory, and a receipt (JSON) names the commit
// and the folder. When the folder cannot be made, the services run on this PC and one line says so. Also (hand-over
// open item 5): a record written by the first version (version 1) is read safely by down, so the containers it names are
// not left for the owner. Docker and ssh are v16-fix-fake-docker.mjs; nothing real is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempRoot, cleanRoots, makeRepo, gitEnv } from './v16-fixture.mjs';
import { fakeDocker, COMPOSE } from './v16-fix-fake-docker.mjs';
import { servicesUp, servicesDown, recordFile } from '../scripts/review-services.mjs';

test.after(cleanRoots);
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'review-services.mjs');

const setup = () => {
  const r = makeRepo('svc-folder', { 'deploy/docker-compose.yml': COMPOSE, 'deploy/compose.labels': 'team=review\n' });
  return { ...r, notes: path.join(tempRoot('svc-folder-notes'), 'notes'), file: 'deploy/docker-compose.yml' };
};
const second = { where: 'second-pc', host: 'pc2' };
const receipts = (notes) => fs.readdirSync(notes).filter((f) => f.startsWith('review-services-folder-')).map((f) => JSON.parse(fs.readFileSync(path.join(notes, f), 'utf8')));

test('decision 3: the reviewed commit goes into a new folder on the second PC; compose runs there; a receipt names both', () => {
  const s = setup();
  const d = fakeDocker();
  const ask = () => ({ on: true, host: 'pc2' });
  const r = servicesUp({ notes: s.notes, id: 'pr-1', repo: s.repo, file: s.file, at: s.first, place: second, ask, run: d.run });
  assert.equal(r.ok, true, r.line);
  const rec = JSON.parse(fs.readFileSync(recordFile(s.notes, 'pr-1'), 'utf8'));
  assert.equal(d.folders.size, 1, 'one new folder');
  const [folder, got] = [...d.folders][0];
  assert.equal(folder, rec.project, 'named after this run alone');
  assert.match(got.archive, /POSTGRES_PASSWORD: example/, 'the commit\'s files are in it');
  assert.match(got.archive, /team=review/, 'with the files beside the compose file');
  const mk = d.calls.find((c) => c.argv[0] === 'ssh' && /^mkdir /.test(c.argv.at(-1)));
  assert.equal(mk.argv.at(-2), 'pc2');
  const c = d.calls.find((x) => x.words[0] === 'compose');
  assert.equal(c.argv[0], 'ssh');
  assert.equal(c.words[c.words.indexOf('--project-directory') + 1], `${folder}/deploy`, 'relative paths are read in the new folder');
  assert.deepEqual([rec.commit, rec.folder], [s.first, folder]);
  const [receipt] = receipts(s.notes);
  assert.deepEqual([receipt.commit, receipt.folder, receipt.host, receipt.state], [s.first, folder, 'pc2', 'ready']);
  assert.equal(servicesDown({ notes: s.notes, id: 'pr-1', repo: s.repo, ask, run: d.run }).ok, true);
  assert.ok(!d.calls.some((x) => /\b(rmdir|rd|del|rm -r)\b/.test(x.argv.join(' '))), 'the folder is never deleted by the tool');
  assert.equal(receipts(s.notes).length, 1, 'the receipt stays');
});

test('decision 3: a folder that cannot be made runs the services on this PC, and one line says so', () => {
  for (const opt of [{ tarStatus: 2 }, { mkdirStatus: 1 }]) {
    const s = setup();
    const d = fakeDocker(opt);
    const r = servicesUp({ notes: s.notes, id: 'pr-2', repo: s.repo, file: s.file, place: second, ask: () => ({ on: true, host: 'pc2' }), run: d.run });
    assert.equal(r.ok, true, r.line);
    assert.match(r.line, /^SERVICES: the reviewed commit could not be put in a folder on the second PC \(.+\); the services run on this PC instead\n/m);
    assert.match(r.line, /up on this PC as /);
    const c = d.calls.find((x) => x.words[0] === 'compose');
    assert.equal(c.argv[0], 'docker', 'on this PC');
    assert.equal(JSON.parse(fs.readFileSync(recordFile(s.notes, 'pr-2'), 'utf8')).place, 'this-pc');
    assert.equal(receipts(s.notes)[0].state, 'failed');
  }
});

/** A record as the first version (b35114a) wrote it: review-services-<id>.json, project sanad-review-<id>. */
const v1 = (s, id, rec) => {
  fs.mkdirSync(s.notes, { recursive: true });
  const file = path.join(s.notes, `review-services-${id}.json`);
  fs.writeFileSync(file, JSON.stringify({ version: 1, project: `sanad-review-${id}`, place: 'this-pc', host: '', file: '/r/docker-compose.yml', services: ['db'], containers: [], volumes: [], networks: [], at: '2026-12-15T10:00:00.000Z', ...rec }));
  return file;
};

test('item 5: a first-version record is read safely: only its own ids that docker still lists under its exact label go', () => {
  const s = setup();
  const d = fakeDocker();
  const mine = d.add(d.containers, d.next(), 'sanad-review-pr-3', 'db');
  const owners = d.add(d.containers, d.next(), 'owner-app', 'db');
  const net = d.add(d.networks, d.next(), 'sanad-review-pr-3');
  d.add(d.volumes, 'sanad-review-pr-3_data', 'sanad-review-pr-3');
  const file = v1(s, 'pr-3', { containers: [mine, owners, 'Welcome'], volumes: ['sanad-review-pr-3_data'], networks: [net] });
  const r = servicesDown({ notes: s.notes, id: 'pr-3', repo: s.repo, run: d.run });
  assert.equal(r.ok, true, r.line);
  assert.deepEqual(d.removed.sort(), [mine, net, 'sanad-review-pr-3_data'].sort());
  assert.ok(d.containers.some((c) => c.id === owners), 'an id under another label stays');
  assert.equal(fs.existsSync(file), false);
});

test('item 5: a first-version record of the second PC goes only where the check answers its host now', () => {
  const s = setup();
  const d = fakeDocker();
  const mine = d.add(d.containers, d.next(), 'sanad-review-pr-4', 'db');
  const file = v1(s, 'pr-4', { place: 'second-pc', host: 'pc2', containers: [mine] });
  assert.equal(servicesDown({ notes: s.notes, id: 'pr-4', repo: s.repo, ask: () => ({ on: false, host: 'pc2', why: 'not-asked' }), run: d.run }).ok, false);
  assert.equal(servicesDown({ notes: s.notes, id: 'pr-4', repo: s.repo, ask: () => ({ on: true, host: 'pc3' }), run: d.run }).ok, false);
  assert.deepEqual(d.calls, [], 'nothing is sent while the check refuses or names another machine');
  assert.ok(fs.existsSync(file));
  const r = servicesDown({ notes: s.notes, id: 'pr-4', repo: s.repo, ask: () => ({ on: true, host: 'pc2' }), run: d.run });
  assert.equal(r.ok, true, r.line);
  assert.deepEqual(d.removed, [mine]);
  assert.ok(d.calls.every((c) => c.argv[0] === 'ssh' && c.argv.at(-2) === 'pc2'));
});

test('item 5: a first-version record of another review, or with no ids, touches nothing', () => {
  const s = setup();
  const d = fakeDocker();
  const other = d.add(d.containers, d.next(), 'sanad-review-other', 'db');
  const file = v1(s, 'pr-5', { project: 'sanad-review-other', containers: [other] });
  assert.equal(servicesDown({ notes: s.notes, id: 'pr-5', repo: s.repo, run: d.run }).ok, false);
  assert.ok(fs.existsSync(file), 'kept for the owner');
  d.add(d.containers, d.next(), 'sanad-review-pr-6', 'db');
  v1(s, 'pr-6', {});
  const r = servicesDown({ notes: s.notes, id: 'pr-6', repo: s.repo, run: d.run });
  assert.match(r.line, /recorded no id/);
  assert.deepEqual(d.removed, []);
  assert.equal(d.containers.length, 2);
});

test('item 4 (full-pr-review.md): --file is relative to --repo and read from --at (default HEAD); down takes --repo', () => {
  // Called from another folder. A compose file with no database, cache or mail image starts nothing, so no docker runs.
  const r = makeRepo('svc-cli', { 'deploy/docker-compose.yml': 'services:\n  app:\n    image: example/app\n' });
  r.write({ 'deploy/docker-compose.yml': 'services:\n  web:\n    image: example/web\n' }, 'web');
  fs.writeFileSync(path.join(r.repo, 'deploy', 'docker-compose.yml'), 'services:\n  db:\n    image: postgres:16\n');
  const notes = path.join(tempRoot('svc-cli-notes'), 'notes');
  const elsewhere = tempRoot('svc-cli-elsewhere');
  const cli = (...a) => spawnSync(process.execPath, [script, ...a], { cwd: elsewhere, env: gitEnv(), encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const atHead = cli('up', '--notes', notes, '--id', 'pr-7', '--repo', r.repo, '--file', 'deploy/docker-compose.yml');
  assert.equal(atHead.status, 0, atHead.stderr);
  assert.match(atHead.stdout, /^SERVICES: none — no database, cache or mail image/, 'HEAD\'s file, not the working folder\'s postgres');
  const atFirst = cli('up', '--notes', notes, '--id', 'pr-7', '--repo', r.repo, '--at', r.first, '--file', 'deploy/docker-compose.yml');
  assert.equal(atFirst.status, 0, atFirst.stderr);
  assert.match(atFirst.stdout, /^SERVICES: none — /, 'the named commit\'s file');
  const missing = cli('up', '--notes', notes, '--id', 'pr-7', '--repo', r.repo, '--file', 'docker-compose.yml');
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /docker-compose\.yml could not be read from the reviewed commit \(HEAD\)/, 'relative to --repo, not to the caller\'s folder');
  const down = cli('down', '--notes', notes, '--id', 'pr-7', '--repo', r.repo);
  assert.equal(down.status, 0, down.stderr);
  assert.match(down.stdout, /^SERVICES: nothing to remove/);
});
