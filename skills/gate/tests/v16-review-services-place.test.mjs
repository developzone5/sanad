// 2026-12-15 (owner, 1.6.0 items 5 and 6): the services a review's tests need, started for that review only and removed
// by id; and where the review's heavy work runs. Docker and ssh are never started: the runner is the test's own, and it
// records every command it is asked to run.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempRoot, cleanRoots, makeRepo } from './v16-fixture.mjs';
import { fakeDocker } from './v16-fix-fake-docker.mjs';
import { composeServices, pickServices, projectName, servicesUp, servicesDown, recordFile } from '../scripts/review-services.mjs';
import { reviewPlace, runAtPlace } from '../scripts/review-place.mjs';

test.after(cleanRoots);

const COMPOSE = [
  'services:',
  '  db:',
  '    image: postgres:16-alpine',
  '    environment:',
  '      POSTGRES_PASSWORD: example',
  '  cache:',
  '    image: docker.io/library/redis:7',
  '  mail:',
  '    image: axllent/mailpit',
  '  app:',
  '    build: .',
  '    depends_on:',
  '      - db',
  'volumes:',
  '  data: {}',
  '',
].join('\n');

// 2026-12-16 (Codex review of PR 114, families 50-52): docker is v16-fix-fake-docker.mjs (ids in docker's own shape, by
// label), and the compose file is a committed file of a repository of the test's own, read from the commit.
function compose(text = COMPOSE) {
  const r = makeRepo('v16-services', { 'docker-compose.yml': text });
  return { repo: r.repo, file: 'docker-compose.yml', notes: path.join(tempRoot('v16-services-notes'), 'notes') };
}
const argvs = (d) => d.calls.map((c) => c.argv);

test('item 5: the database, cache and mail services are read from the compose file, the plain case only', () => {
  assert.deepEqual(composeServices(COMPOSE).services.map((s) => s.name), ['db', 'cache', 'mail', 'app']);
  assert.deepEqual(pickServices(COMPOSE).services, ['db', 'cache', 'mail'], 'the app itself is not started');
  assert.deepEqual(pickServices(COMPOSE, ['db']).services, ['db'], 'the review may name them');
  assert.match(pickServices(COMPOSE, ['nosuch']).why, /no service named nosuch/);
  for (const [text, why] of [
    ['services:\n\tdb:\n\t\timage: postgres\n', /tabs/],
    ['x: &base\n  image: postgres\nservices:\n  db: *base\n', /anchors/],
    ['include:\n  - other.yml\n', /anchors, include or extends/],
    ['version: "3"\n', /no top-level services block/],
  ]) assert.match(pickServices(text).why, why);
  assert.equal(projectName('PR 42 / abc'), 'sanad-review-pr-42-abc');
  assert.notEqual(projectName('pr-42-a'), projectName('pr-42-b'), 'each review has its own name');
});

test('item 5: up starts them under this review\'s name, checks they are up, and down removes exactly their ids', () => {
  const { repo, file, notes } = compose();
  const d = fakeDocker();
  const up = servicesUp({ notes, id: 'pr-42-a1b2', repo, file, run: d.run });
  assert.equal(up.ok, true, up.line);
  assert.match(up.line, /^SERVICES: db, cache, mail up on this PC as sanad-review-pr-42-a1b2-[0-9a-f]{8} /);
  const rec = JSON.parse(fs.readFileSync(recordFile(notes, 'pr-42-a1b2'), 'utf8'));
  // 2026-12-16 (Codex check s114): every docker call on this PC names this PC's own endpoint (-H), read once at the start.
  const local = d.calls.filter((c) => c.words[0] !== 'context');
  assert.ok(local.every((c) => c.argv[0] === 'docker' && c.endpoint === 'unix:///var/run/docker.sock'));
  // Round 4 (Codex check): the project directory is a clean export of the reviewed commit (<tmp>/tree), not the worktree.
  const dir = local[0].words[6];
  assert.deepEqual(local[0].words, ['compose', '-p', rec.project, '-f', '-', '--project-directory', dir, 'up', '-d', '--wait', 'db', 'cache', 'mail']);
  assert.ok(path.basename(dir) === 'tree' && /^sanad-review-export-/.test(path.basename(path.dirname(dir))) && path.resolve(dir) !== path.resolve(repo), dir);
  const ids = d.containers.map((c) => c.id);
  assert.equal(ids.length, 3);
  assert.ok(local.some((c) => c.words[0] === 'inspect' && ids.every((x) => c.words.includes(x))), 'checked before the run');
  assert.deepEqual([rec.containers, rec.volumes, rec.networks], [ids, d.volumes.map((v) => v.id), d.networks.map((n) => n.id)]);
  d.calls.length = 0;
  const down = servicesDown({ notes, id: 'pr-42-a1b2', repo, run: d.run });
  assert.equal(down.ok, true, down.line);
  // Containers and networks by id; volumes (named, no id) by docker itself under this run's exact label, only when every
  // volume listed under it is recorded (a volume made again under the same name with another label is never removed).
  assert.deepEqual(d.calls.map((c) => c.words).filter((w) => /^(rm|volume prune|volume rm|network rm)$/.test(w.slice(0, w[0] === 'rm' ? 1 : 2).join(' '))), [['rm', '-f', '-v', ...ids], ['volume', 'prune', '-f', '--filter', 'all=true', '--filter', `label=com.docker.compose.project=${rec.project}`], ['network', 'rm', ...rec.networks]], 'never by name or another project');
  assert.deepEqual([d.containers, d.volumes, d.networks], [[], [], []]);
  assert.equal(fs.existsSync(recordFile(notes, 'pr-42-a1b2')), false);
  assert.match(servicesDown({ notes, id: 'pr-42-a1b2', repo, run: d.run }).line, /this review started none/);
});

test('item 5: a service that is not up fails the step and everything started is removed by id', () => {
  const { repo, file, notes } = compose();
  const d = fakeDocker({ health: 'unhealthy' });
  const up = servicesUp({ notes, id: 'pr-7', repo, file, run: d.run });
  assert.equal(up.ok, false);
  assert.match(up.line, /not up on this PC — 3 container\(s\) are not up \(running unhealthy; running unhealthy; running unhealthy\); the started containers, volumes and networks were removed by id/);
  assert.deepEqual([d.containers, d.volumes, d.networks], [[], [], []]);
  const failed = fakeDocker({ upStatus: 1 });
  const stale = failed.add(failed.containers, failed.next(), 'sanad-review-pr-8', 'db');
  const r = servicesUp({ notes, id: 'pr-8', repo, file, run: failed.run });
  assert.equal(r.ok, false);
  assert.match(r.line, /docker compose up ended 1: pull failed/);
  assert.deepEqual(failed.containers.map((c) => c.id), [stale], 'nothing of this run was there; nothing else is touched');
});

test('item 5: a compose file this reader is not sure of starts nothing', () => {
  const { repo, file, notes } = compose('services:\n\tdb:\n\t\timage: postgres\n');
  const d = fakeDocker();
  const up = servicesUp({ notes, id: 'pr-9', repo, file, run: d.run });
  assert.equal(up.ok, true);
  assert.match(up.line, /^SERVICES: none — not sure — the compose file is indented with tabs; no service is started$/);
  assert.equal(d.calls.length, 0);
});

test('item 6: with the second PC in use, every docker command goes there and none runs on this PC', () => {
  const { repo, file, notes } = compose();
  const d = fakeDocker();
  const place = { where: 'second-pc', host: 'pc2' };
  const ask = () => ({ on: true, host: 'pc2' });
  const up = servicesUp({ notes, id: 'pr-5', repo, file, place, ask, run: d.run });
  assert.equal(up.ok, true, up.line);
  assert.match(up.line, /up on the second PC \(pc2\) as /);
  assert.ok(d.calls.length > 3);
  for (const c of argvs(d)) {
    assert.equal(c[0], 'ssh', c.join(' '));
    assert.equal(c[c.length - 2], 'pc2');
    assert.match(c.at(-1), /^(?:docker |mkdir )/);
  }
  // Owner decision 3: the reviewed commit first goes into a new folder of this run there; compose runs from that folder.
  assert.match(argvs(d)[0].at(-1), /^mkdir (sanad-review-pr-5-[0-9a-f]{8}) && tar -x -f - -C \1$/);
  const c = d.calls.find((x) => x.words[0] === 'compose');
  assert.match(c.argv.at(-1), /^docker compose -p (sanad-review-pr-5-[0-9a-f]{8}) -f - --project-directory \1 up -d --wait db cache mail$/);
  assert.equal(c.input, COMPOSE, 'the committed compose file goes on its input');
  d.calls.length = 0;
  assert.equal(servicesDown({ notes, id: 'pr-5', repo, ask, run: d.run }).ok, true);
  assert.ok(argvs(d).every((c) => c[0] === 'ssh'), 'removed there too, by id');
  assert.equal(servicesUp({ notes, id: 'pr-6', repo, file, place, ask: () => ({ on: false, host: 'pc2' }), run: d.run }).ok, false, 'the check says no: nothing starts here instead');
});

test('item 6: the second PC from the start when it is allowed and answers; this PC, inside its limits, when not', async () => {
  const allowed = { on: true, host: 'pc2', by: 'bot-setting', project: 'C:/r/App' };
  const there = reviewPlace({ pc: allowed, probe: () => true });
  assert.equal(there.where, 'second-pc');
  assert.match(there.line, /^PLACE: second PC \(pc2\) — allowed by the owner's standing setting for bot sessions; it answered\. .*no container and no heavy run starts on this PC$/);
  let ran = 0;
  const said = [];
  assert.equal(await runAtPlace(there, ['npm', 'test'], { say: (l) => said.push(l), env: {}, runHeld: async () => { ran++; return 0; } }), 4);
  assert.equal(ran, 0, 'no heavy run on this PC while the second PC is in use');
  assert.match(said[0], /^PLACE: refused on this PC/);

  const down = reviewPlace({ pc: allowed, probe: () => false });
  assert.equal(down.where, 'this-pc');
  assert.match(down.line, /^PLACE: this PC — the second PC \(pc2\) did not answer; heavy runs use at most \d+ of \d+ cores and wait for the heavy-job lock \(one at a time\)$/);
  const env = {};
  let got = null;
  assert.equal(await runAtPlace(down, ['npm', 'test'], { say: () => {}, env, runHeld: async (words, o) => { got = { words, tool: o.tool }; return 0; } }), 0);
  assert.deepEqual(got, { words: ['npm', 'test'], tool: 'review' }, 'through the heavy-job lock and the core limit (runHeld)');
  assert.equal(env.SANAD_SUITES, 'here', 'the one-PC core limit applies, whatever the settings name');

  assert.match(reviewPlace({ pc: { on: false, host: '', why: 'no-setting' } }).line, /^PLACE: this PC — no second PC is set; /);
  assert.match(reviewPlace({ pc: { on: false, host: 'pc2', why: 'not-asked' } }).line, /^PLACE: this PC — the second PC \(pc2\) is not allowed for this review/);
  let probed = 0;
  reviewPlace({ pc: { on: false, host: 'pc2', why: 'not-asked' }, probe: () => { probed++; return true; } });
  assert.equal(probed, 0, 'a second PC that is not allowed is not even asked');
});
