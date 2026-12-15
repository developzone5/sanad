// 2026-12-15 (owner, 1.6.0 items 5 and 6): the services a review's tests need, started for that review only and removed
// by id; and where the review's heavy work runs. Docker and ssh are never started: the runner is the test's own, and it
// records every command it is asked to run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempRoot, cleanRoots } from './v16-fixture.mjs';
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

/** A docker that answers like the real one for one review: ids by label, every container running and healthy unless told. */
function fakeDocker({ health = 'healthy', upStatus = 0 } = {}) {
  const calls = [];
  const run = (argv) => {
    calls.push(argv);
    const words = argv[0] === 'ssh' ? argv.at(-1).split(' ') : argv;
    const w = words.join(' ');
    if (/ compose .* up /.test(` ${w} `)) return { status: upStatus, stdout: '', stderr: upStatus ? 'pull failed' : '' };
    if (/\bps -a -q/.test(w)) return { status: 0, stdout: 'c1\nc2\nc3\n', stderr: '' };
    if (/\bvolume ls -q/.test(w)) return { status: 0, stdout: 'v1\n', stderr: '' };
    if (/\bnetwork ls -q/.test(w)) return { status: 0, stdout: 'n1\n', stderr: '' };
    if (/\binspect -f/.test(w)) return { status: 0, stdout: `running healthy\nrunning ${health}\nrunning\n`, stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

function compose(text = COMPOSE) {
  const dir = tempRoot('v16-services');
  const file = path.join(dir, 'docker-compose.yml');
  fs.writeFileSync(file, text);
  return { file, notes: path.join(dir, 'notes') };
}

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
  const { file, notes } = compose();
  const d = fakeDocker();
  const up = servicesUp({ notes, id: 'pr-42-a1b2', file, run: d.run });
  assert.equal(up.ok, true, up.line);
  assert.match(up.line, /^SERVICES: db, cache, mail up on this PC as sanad-review-pr-42-a1b2 /);
  assert.deepEqual(d.calls[0], ['docker', 'compose', '-p', 'sanad-review-pr-42-a1b2', '-f', file, 'up', '-d', '--wait', 'db', 'cache', 'mail']);
  assert.ok(d.calls.some((c) => c[1] === 'inspect' && c.includes('c1') && c.includes('c3')), 'checked before the run');
  const rec = JSON.parse(fs.readFileSync(recordFile(notes, 'pr-42-a1b2'), 'utf8'));
  assert.deepEqual([rec.containers, rec.volumes, rec.networks], [['c1', 'c2', 'c3'], ['v1'], ['n1']]);
  d.calls.length = 0;
  const down = servicesDown({ notes, id: 'pr-42-a1b2', run: d.run });
  assert.equal(down.ok, true);
  assert.deepEqual(d.calls, [['docker', 'rm', '-f', '-v', 'c1', 'c2', 'c3'], ['docker', 'volume', 'rm', 'v1'], ['docker', 'network', 'rm', 'n1']], 'by id only, never by name or project');
  assert.equal(fs.existsSync(recordFile(notes, 'pr-42-a1b2')), false);
  assert.match(servicesDown({ notes, id: 'pr-42-a1b2', run: d.run }).line, /this review started none/);
});

test('item 5: a service that is not up fails the step and everything started is removed by id', () => {
  const { file, notes } = compose();
  const d = fakeDocker({ health: 'unhealthy' });
  const up = servicesUp({ notes, id: 'pr-7', file, run: d.run });
  assert.equal(up.ok, false);
  assert.match(up.line, /not up on this PC — 1 container\(s\) are not up \(running unhealthy\); the started containers, volumes and networks were removed by id/);
  assert.ok(d.calls.some((c) => c.join(' ') === 'docker rm -f -v c1 c2 c3'));
  const failed = fakeDocker({ upStatus: 1 });
  const r = servicesUp({ notes, id: 'pr-8', file, run: failed.run });
  assert.equal(r.ok, false);
  assert.match(r.line, /docker compose up ended 1: pull failed/);
  assert.ok(failed.calls.some((c) => c.join(' ') === 'docker rm -f -v c1 c2 c3'), 'a failed start still removes what it started');
});

test('item 5: a compose file this reader is not sure of starts nothing', () => {
  const { file, notes } = compose('services:\n\tdb:\n\t\timage: postgres\n');
  const d = fakeDocker();
  const up = servicesUp({ notes, id: 'pr-9', file, run: d.run });
  assert.equal(up.ok, true);
  assert.match(up.line, /^SERVICES: none — not sure — the compose file is indented with tabs; no service is started$/);
  assert.equal(d.calls.length, 0);
});

test('item 6: with the second PC in use, every docker command goes there and none runs on this PC', () => {
  const { file, notes } = compose();
  const d = fakeDocker();
  const place = { where: 'second-pc', host: 'pc2' };
  const up = servicesUp({ notes, id: 'pr-5', file, thereFile: 'C:/r/App/docker-compose.yml', place, run: d.run });
  assert.equal(up.ok, true, up.line);
  assert.match(up.line, /up on the second PC \(pc2\)/);
  assert.ok(d.calls.length > 3);
  for (const c of d.calls) {
    assert.equal(c[0], 'ssh', c.join(' '));
    assert.equal(c[c.length - 2], 'pc2');
    assert.match(c.at(-1), /^docker /);
  }
  assert.match(d.calls[0].at(-1), /^docker compose -p sanad-review-pr-5 -f C:\/r\/App\/docker-compose\.yml up -d --wait db cache mail$/);
  d.calls.length = 0;
  servicesDown({ notes, id: 'pr-5', run: d.run });
  assert.ok(d.calls.every((c) => c[0] === 'ssh'), 'removed there too, by id');
  assert.equal(servicesUp({ notes, id: 'pr-6', file, place, run: d.run }).ok, false, 'no path there: nothing starts here instead');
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
