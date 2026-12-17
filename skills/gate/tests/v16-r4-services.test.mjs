import './safe-env.mjs';
// 2026-12-17 (round 4, verified Codex findings on review-services.mjs). The rules: a picked service that reaches the
// host (privileged, the docker socket, host namespaces, host devices, another container's network) starts nothing; a
// line YAML breaks where this reader does not starts nothing; a file a service reads from outside its folder starts
// nothing; the compose path is plain; this PC's docker is this PC's own; a listing docker gives that is not certainly
// this run's is "not sure" and keeps the record; a record another start now holds is never removed or rewritten; a
// review plan names a full commit id. And the compose shapes #114 (34264b7) started still start. Docker is
// v16-fix-fake-docker.mjs; no docker or ssh is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempRoot, cleanRoots, makeRepo } from './v16-fixture.mjs';
import { fakeDocker, COMPOSE } from './v16-fix-fake-docker.mjs';
import { pickServices, servicesUp, servicesDown, recordFile } from '../scripts/review-services.mjs';

test.after(cleanRoots);

const svc = (name, ...lines) => [`  ${name}:`, ...lines.map((l) => `    ${l}`)];
const file = (...blocks) => ['services:', ...blocks.flat(), ''].join('\n');
const setup = (files = { 'docker-compose.yml': COMPOSE }, compose = 'docker-compose.yml') => {
  const r = makeRepo('r4', files);
  return { ...r, notes: path.join(tempRoot('r4-notes'), 'notes'), file: compose };
};
const up = (s, d, id, extra = {}) => servicesUp({ notes: s.notes, id, repo: s.repo, file: s.file, run: d.run, ...extra });
const down = (s, d, id, extra = {}) => servicesDown({ notes: s.notes, id, repo: s.repo, run: d.run, ...extra });
const composeCall = (d) => d.calls.find((c) => c.words[0] === 'compose');
// Each shape is read by pickServices (what servicesUp starts from); one shape of each finding also goes through
// servicesUp with the fake docker (a repository per call is slow).
const UP = /^(?:privileged: true|volumes:\s+- \/var\/run\/docker\.sock|external network|"\\r"|env_file: \.\.\/\.\.|build: \.\.\/\.\.$)/;
const startsNothing = (text, msg, named = []) => {
  const p = pickServices(text, named);
  assert.deepEqual(p.services, [], msg);
  assert.match(p.why, /not sure|no service is started/, msg);
  if (!UP.test(msg)) return;
  const s = setup({ 'docker-compose.yml': text });
  const d = fakeDocker();
  const r = up(s, d, 'pr-x', { services: named });
  assert.equal(composeCall(d), undefined, `${msg}: compose never runs (${r.line})`);
};
const starts = (files, want, msg, extra = {}) => {
  const s = setup(files);
  const d = fakeDocker();
  const r = up(s, d, 'pr-y', extra);
  assert.equal(r.ok, true, `${msg}: ${r.line}`);
  const c = composeCall(d);
  assert.ok(c, `${msg}: compose runs`);
  assert.deepEqual(c.words.slice(c.words.indexOf('--wait') + 1), want, msg);
  assert.match(r.line, new RegExp(`SERVICES: ${want.join(', ')} up on this PC`), msg);
  assert.equal(d.containers.length, want.length, `${msg}: each service has its container`);
  return { s, d, r };
};

test('r4-1: a picked service that reaches the host starts nothing (privileged, the docker socket, host namespaces, devices)', () => {
  for (const lines of [
    ['privileged: true'], ['use_api_socket: true'], ['cap_add:', '  - ALL'], ['cap_add: [SYS_ADMIN]'], ['devices:', '  - /dev/sda:/dev/sda'],
    ['pid: host'], ['ipc: host'], ['ipc: service:app'], ['uts: host'], ['security_opt:', '  - seccomp:unconfined'], ['userns_mode: host'],
    ['network_mode: host'], ['network_mode: "service:app"'], ['network_mode: container:owner-db'], ['links:', '  - app'], ['external_links:', '  - owner-db'],
    ['volumes:', '  - /var/run/docker.sock:/var/run/docker.sock'], ['volumes:', '- /var/run/docker.sock:/var/run/docker.sock'],
    ['post_start:', '  - command: id', '    privileged: true'], ['build:', '  context: .', '  privileged: true'],
  ]) {
    startsNothing(file(svc('cache', 'image: redis:7', ...lines), svc('app', 'image: example/app')), lines.join(' '));
    startsNothing(file(svc('app', 'image: example/app', ...lines), svc('cache', 'image: redis:7')), `named: ${lines.join(' ')}`, ['app']);
  }
  // The host network through a network the file declares outside the project.
  startsNothing([file(svc('cache', 'image: redis:7', 'networks:', '  - hostnet')), 'networks:', '  hostnet:', '    external: true', '    name: host', ''].join('\n'), 'external network');
  startsNothing([file(svc('cache', 'image: redis:7')), 'networks:', '  default:', '    name: host', '    external: true', ''].join('\n'), 'the default network is the host\'s');
  startsNothing([file(svc('cache', 'image: redis:7')), 'networks: {default: {name: host, external: true}}', ''].join('\n'), 'inline networks block');
  // A dependency that reaches the host stops the start too.
  startsNothing(file(svc('cache', 'image: redis:7', 'depends_on: [tool]'), svc('tool', 'image: example/tool', 'privileged: true')), 'dependency');
});

test('r4-1: the plain values of those keys still start, as #114 did', () => {
  starts({ 'docker-compose.yml': file(svc('cache', 'image: redis:7', 'privileged: false', 'network_mode: bridge', 'ipc: private')) }, ['cache'], 'plain values');
  starts({ 'docker-compose.yml': [file(svc('cache', 'image: redis:7', 'networks:', '  - backend')), 'networks:', '  backend:', ''].join('\n') }, ['cache'], 'a network of this project');
  starts({ 'docker-compose.yml': [file(svc('cache', 'image: redis:7', 'networks:', '  backend:', '    aliases: [c]')), 'networks:', '  backend:', '    driver: bridge', '    ipam:', '      config:', '        - subnet: 172.28.0.0/16', ''].join('\n') }, ['cache'], 'a bridge network with settings');
  starts({ 'docker-compose.yml': [file(svc('cache', 'image: redis:7')), 'networks: {}', ''].join('\n') }, ['cache'], 'an empty networks block');
  startsNothing([file(svc('cache', 'image: redis:7', 'networks: [lan]')), 'networks:', '  lan:', '    driver: macvlan', ''].join('\n'), 'another driver');
});

test('r4-2: a line break YAML reads and this reader does not (a bare CR, NEL, LS, PS) starts nothing', () => {
  for (const br of ['\r', ...[0x85, 0x2028, 0x2029].map((c) => String.fromCharCode(c))]) {
    startsNothing(`services:\n  cache:\n    image: redis:7\n    # note${br}    privileged: true\n`, JSON.stringify(br));
  }
  starts({ 'docker-compose.yml': 'services:\r\n  cache:\r\n    image: redis:7\r\n' }, ['cache'], 'CRLF lines still read');
});

test('r4-3: a file a picked service reads from outside its folder (.., absolute, $, a link out) starts nothing', () => {
  for (const lines of [
    ['env_file: ../../secrets.env'], ['env_file: /home/owner/.aws/credentials'], ['env_file: ${HOME}/x.env'], ['env_file:', '  - ok.env', '  - ../x.env'],
    ['env_file:', '  - path: ../x.env', '    required: false'], ['env_file: [ok.env, ../x.env]'], ['label_file: ../labels'], ['label_file: /etc/labels'],
    ['build: ../..'], ['build: /'], ['build:', '  context: ../..'], ['build:', '  context: .', '  dockerfile: ../../Dockerfile'], ['build:', '  context: .', '  ssh:', '    - default'],
    ['build:', '  context: .', '  additional_contexts:', '    up: ../..'], ['build:', '  context: .', '  secrets:', '    - pw'], ['build: {context: ../..}'],
  ]) startsNothing(file(svc('app', 'image: example/app', ...lines), svc('cache', 'image: redis:7')), lines.join(' '), ['app']);
  // A link committed in the reviewed commit that points out of the folder.
  const s = setup({ 'docker-compose.yml': file(svc('app', 'image: example/app', 'env_file: conf/app.env')) });
  const sha = execGit(s, ['hash-object', '-w', '--stdin'], '../..');
  execGit(s, ['update-index', '--add', '--cacheinfo', `120000,${sha},conf`]);
  execGit(s, ['commit', '-q', '-m', 'link']);
  const d = fakeDocker();
  const r = up(s, d, 'pr-link', { services: ['app'] });
  assert.equal(composeCall(d), undefined, r.line);
  assert.match(r.line, /none started|none —/);
  // Plain files of the folder still start.
  starts({ 'docker-compose.yml': file(svc('app', 'image: example/app', 'env_file: ./app.env', 'label_file: labels', 'build:', '  context: ./app/', '  dockerfile: Dockerfile', '  args:', '    X: "1"')), 'app.env': 'A=1\n' }, ['app'], 'plain files', { services: ['app'] });
});

function execGit(s, args, input) {
  return execFileSync('git', args, { cwd: s.repo, env: s.env, input, encoding: 'utf8', windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }).trim();
}

test('r4-4: a compose path with a character a shell reads ($, %, quotes, spaces) starts nothing, here or on the second PC', () => {
  for (const name of ['dc-$(id).yml', 'dc-%PATH%.yml', 'dc a.yml', 'dc-`id`.yml']) {
    const s = setup({ [name]: COMPOSE }, name);
    for (const extra of [{}, { place: { where: 'second-pc', host: 'pc2' }, ask: () => ({ on: true, host: 'pc2' }) }]) {
      const d = fakeDocker();
      const r = up(s, d, `pr-${extra.place ? 2 : 1}`, extra);
      assert.equal(r.ok, false, `${name}: ${r.line}`);
      assert.deepEqual(d.calls, [], `${name}: nothing is sent`);
    }
  }
});

test('r4-5: only this PC\'s own pipe or socket is this PC\'s docker; a pipe of another machine is not', () => {
  const s = setup();
  for (const ep of ['npipe:////pc2/pipe/docker_engine', 'npipe://pc2/pipe/docker_engine', 'npipe:////10.0.0.2/pipe/docker_engine', 'tcp://127.0.0.1:2375']) {
    const d = fakeDocker({ endpoint: ep });
    const r = up(s, d, 'pr-ep');
    assert.equal(r.ok, false, ep);
    assert.match(r.line, /not this PC's own docker/, ep);
    assert.equal(composeCall(d), undefined, ep);
  }
  const d = fakeDocker({ endpoint: 'npipe:////./pipe/docker_engine' });
  assert.equal(up(s, d, 'pr-np').ok, true);
});

// The compose shapes #114 (34264b7) started: each still starts its services, and the owner sees them up.
for (const [what, text, want] of [
  ['(a) a variable in the tag only', file(svc('cache', 'image: redis:${REDIS_VERSION:-7}'), svc('app', 'image: example/app')), ['cache']],
  ['(b) an inline depends_on list of plain names', file(svc('db', 'image: postgres:16', 'depends_on: [seed, "init"]'), svc('seed', 'image: example/seed'), svc('init', 'image: example/init')), ['db', 'seed', 'init']],
  ['(c) a quoted volume entry', [file(svc('db', 'image: postgres:16', 'volumes:', '  - "pgdata:/var/lib/postgresql/data"', "  - 'logs:/logs'")), 'volumes:', '  pgdata:', '  logs:', ''].join('\n'), ['db']],
  ['(d) list items at the same indent as their key', [file(svc('db', 'image: postgres:16', 'volumes:', '- pgdata:/data', 'depends_on:', '- seed', 'environment:', '  A: 1'), svc('seed', 'image: example/seed')), 'volumes:', '  pgdata:', ''].join('\n'), ['db', 'seed']],
  ['(e) vendor images by their last path segment', file(svc('pg', 'image: bitnami/postgresql:16'), svc('mg', 'image: docker.io/bitnami/mongodb:7'), svc('ui', 'image: mongo-express:1')), ['pg', 'mg']],
]) test(`r4-6 ${what}: starts its services, as #114 did`, () => { starts({ 'docker-compose.yml': text }, want, what); });

test('r4-6: still refused, a variable in the image\'s name', () => {
  assert.deepEqual(pickServices(file(svc('cache', 'image: ${REG}/redis:7'))).services, []);
  assert.deepEqual(pickServices(file(svc('cache', 'image: redis:${T:-7}/x'))).services, []);
});

test('r4-7: a listing row that is unreadable or whose label is not exactly this run\'s is "not sure"; the record and container stay', () => {
  const s = setup();
  const d = fakeDocker();
  assert.equal(up(s, d, 'pr-7').ok, true);
  const rec = JSON.parse(fs.readFileSync(recordFile(s.notes, 'pr-7'), 'utf8'));
  // A label value that holds `,com.docker.compose.project=other` before the real one.
  const c = d.containers[0];
  c.labels = { 'a.note': 'x,com.docker.compose.project=other', ...c.labels };
  const r = down(s, d, 'pr-7');
  assert.equal(r.ok, false, r.line);
  assert.ok(fs.existsSync(recordFile(s.notes, 'pr-7')), 'the record is kept');
  assert.ok(d.containers.some((x) => x.id === c.id), 'the container is not dropped as gone');
  assert.ok(JSON.parse(fs.readFileSync(recordFile(s.notes, 'pr-7'), 'utf8')).containers.includes(c.id), 'its id stays recorded');
  assert.ok(rec.containers.includes(c.id));
  // An unreadable row.
  const s2 = setup();
  let broken = false;
  const d2 = fakeDocker({ noise: () => (broken ? '{"ID":"0000\n' : '') });
  assert.equal(up(s2, d2, 'pr-8').ok, true);
  broken = true;
  const r2 = down(s2, d2, 'pr-8');
  assert.equal(r2.ok, false, r2.line);
  assert.ok(fs.existsSync(recordFile(s2.notes, 'pr-8')));
  assert.equal(d2.containers.length, 2);
});

test('r4-8: a down never removes or rewrites a record that a newer start of the same review now holds', () => {
  for (const failIds of [false, true]) {
    const s = setup();
    let newer = null;
    const d = fakeDocker({ onCall: (w) => {
      if (w[0] !== 'rm' || newer) return;
      // Another down finished meanwhile, and a new start of this review made its own record.
      newer = 'pending';
      fs.rmSync(recordFile(s.notes, 'pr-9'));
      newer = up(s, d, 'pr-9');
    } });
    assert.equal(up(s, d, 'pr-9').ok, true);
    if (failIds) d.failIds.push(d.containers[0].id);
    down(s, d, 'pr-9');
    assert.equal(newer.ok, true, newer.line);
    assert.ok(fs.existsSync(recordFile(s.notes, 'pr-9')), `failIds=${failIds}: the newer start's record is still there`);
    assert.equal(JSON.parse(fs.readFileSync(recordFile(s.notes, 'pr-9'), 'utf8')).project, newer.record.project, `failIds=${failIds}: and still its own`);
  }
});

test('r4-9: a review plan whose commit is not a full id cannot be read; nothing starts', () => {
  const s = setup();
  fs.mkdirSync(s.notes, { recursive: true });
  fs.writeFileSync(path.join(s.notes, 'review-plan.json'), JSON.stringify({ version: 1, at: 'feature/branch' }));
  const d = fakeDocker();
  const r = up(s, d, 'pr-10');
  assert.equal(r.ok, false, r.line);
  assert.match(r.line, /review plan in the notes folder could not be read/);
  assert.deepEqual(d.calls, []);
});

// Round 4, second part (coordinator, owner rule: never reduce what #114 started): the safe shapes come back.
test('r4-B: quoted volume and network names, a bridge network with driver_opts, the harmless build keys still start', () => {
  starts({ 'docker-compose.yml': [file(svc('db', 'image: postgres:16', 'volumes:', '  - pgdata:/data', 'networks:', '  - "backend"', '  - \'front\'')), 'volumes:', '  "pgdata":', 'networks:', '  "backend":', '  \'front\': {}', ''].join('\n') }, ['db'], 'quoted names');
  starts({ 'docker-compose.yml': [file(svc('db', 'image: postgres:16', 'networks:', '  "backend":', '    aliases: [d]')), 'networks:', '  backend:', '    driver: "bridge"', '    driver_opts:', '      com.docker.network.bridge.enable_icc: "true"', ''].join('\n') }, ['db'], 'bridge driver_opts');
  starts({ 'docker-compose.yml': [file(svc('db', 'image: postgres:16', 'networks: [backend]')), 'networks:', '  backend:', '    driver_opts:', '      com.docker.network.driver.mtu: "1400"', ''].join('\n') }, ['db'], 'default driver with driver_opts');
  starts({ 'docker-compose.yml': file(svc('app', 'image: example/app', 'build:', '  context: .', '  cache_from:', '    - example/app:cache', '    - type=local,src=./.cache', '  cache_to: [type=inline]', '  extra_hosts:', '    - "db.local=127.0.0.1"', '  isolation: process', '  additional_contexts:', '    lib: ./lib', '    base: docker-image://alpine:3')) }, ['app'], 'harmless build keys', { services: ['app'] });
  for (const lines of [['cache_from:', '  - type=local,src=../cache'], ['cache_to: [type=local,dest=/tmp/c]'], ['isolation: hyperv'], ['network: host'], ['entitlements:', '  - network.host'],
    ['additional_contexts:', '  - up=../..'], ['additional_contexts:', '  x: https://example.com/x.git'], ['ssh: [default]'], ['secrets: [pw]'], ['privileged: true']]) {
    startsNothing(file(svc('app', 'image: example/app', 'build:', '  context: .', ...lines.map((l) => `  ${l}`))), `build ${lines.join(' ')}`, ['app']);
  }
  startsNothing(file(svc('app', 'image: example/app', 'build:', '  context: https://github.com/example/app.git#main')), 'a git-URL build context (OWNER CHOICE: kept refused)', ['app']);
  startsNothing([file(svc('db', 'image: postgres:16', 'networks: [lan]')), 'networks:', '  lan:', '    driver: macvlan', '    driver_opts:', '      parent: eth0', ''].join('\n'), 'macvlan driver_opts');
});

test('r4-C: no variable of the caller reaches docker compose or a container', () => {
  // The caller's environment: only what docker needs goes to docker; SECRET_X never does.
  const s = setup();
  const d = fakeDocker();
  const env = { ...process.env, SECRET_X: 'abc', COMPOSE_PROFILES: 'owner', DOCKER_CONTEXT: 'elsewhere' };
  assert.equal(up(s, d, 'pr-c1', { env }).ok, true);
  for (const c of d.calls) {
    assert.ok(c.env && typeof c.env === 'object', `${c.argv.join(' ')}: an environment of its own`);
    for (const k of ['SECRET_X', 'COMPOSE_PROFILES']) assert.equal(c.env[k], undefined, `${c.argv.join(' ')}: ${k}`);
    if (c.words[0] !== 'context') assert.equal(c.env.DOCKER_CONTEXT, undefined, `${c.words[0]}: DOCKER_CONTEXT`);
    assert.ok(!Object.values(c.env).includes('abc'), 'no value of SECRET_X');
  }
  // A committed .env or env_file that sets a compose or docker setting starts nothing.
  for (const [files, what] of [
    [{ '.env': 'COMPOSE_FILE=other.yml\n' }, '.env COMPOSE_FILE'], [{ '.env': 'export DOCKER_HOST=ssh://pc9\n' }, '.env DOCKER_HOST'],
    [{ 'db.env': 'docker_host=tcp://x:2375\n' }, 'env_file docker_host'], [{ 'db.env': 'A=${SECRET_X}\n' }, 'env_file $'], [{ '.env': 'T=$SECRET_X\n' }, '.env $'],
  ]) {
    const text = file(svc('db', 'image: postgres:16', ...(files['db.env'] ? ['env_file: db.env'] : [])));
    const t = setup({ 'docker-compose.yml': text, ...files });
    const dd = fakeDocker();
    const r = up(t, dd, 'pr-c2');
    assert.equal(composeCall(dd), undefined, `${what}: ${r.line}`);
    assert.match(r.line, /SERVICES: none/, what);
  }
  // A `$` value other than a default in the image tag starts nothing; `$$` is docker's own literal $.
  startsNothing(file(svc('db', 'image: postgres:16', 'environment:', '  - PW=${SECRET_X}')), 'a ${VAR} value');
  startsNothing(file(svc('db', 'image: postgres:16', 'command: echo $SECRET_X')), 'a bare $VAR');
  startsNothing(file(svc('db', 'image: postgres:16', 'environment:', '  PW: ${SECRET_X:-x}')), 'a default outside the image tag');
  assert.deepEqual(pickServices(file(svc('cache', 'image: redis:${T}'))).services, [], 'a tag variable with no default is not known');
  starts({ 'docker-compose.yml': file(svc('db', 'image: postgres:16', 'healthcheck:', '  test: ["CMD-SHELL", "pg_isready -U $${POSTGRES_USER}"]')) }, ['db'], '$$ is a literal $');
});

test('r4-C: the image tag variable is filled from the committed .env or its default, never from the caller', () => {
  const text = file(svc('cache', 'image: redis:${REDIS_VERSION:-7}'));
  const a = starts({ 'docker-compose.yml': text }, ['cache'], 'default');
  assert.match(composeCall(a.d).input, /image: redis:7\n/);
  const b = starts({ 'docker-compose.yml': text, '.env': 'REDIS_VERSION=6.2\n' }, ['cache'], '.env');
  assert.match(composeCall(b.d).input, /image: redis:6\.2\n/);
  const s = setup({ 'docker-compose.yml': text });
  const d = fakeDocker();
  assert.equal(up(s, d, 'pr-c3', { env: { ...process.env, REDIS_VERSION: 'leak' } }).ok, true);
  assert.doesNotMatch(composeCall(d).input, /leak|\$/);
});

test('r4-C/D: on this PC compose reads a clean export of the reviewed commit, never the worktree\'s own files', () => {
  const s = setup({ 'docker-compose.yml': file(svc('db', 'image: postgres:16', 'env_file: db.env'), svc('app', 'image: example/app', 'env_file: app.env')), 'db.env': 'A=1\n', 'app.env': 'B=1\n', '.env': 'X=1\n' });
  // The owner's own working files: an untracked .env's values, an env_file changed in place.
  fs.writeFileSync(path.join(s.repo, '.env'), 'COMPOSE_PROFILES=owner\nDOCKER_HOST=ssh://pc9\n');
  fs.writeFileSync(path.join(s.repo, 'db.env'), 'A=1\nOWNER_TOKEN=abc\n');
  const seen = {};
  const d = fakeDocker({ onCall: (w) => {
    if (w[0] !== 'compose') return;
    const dir = w[w.indexOf('--project-directory') + 1];
    for (const f of ['.env', 'db.env', 'app.env']) seen[f] = fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null;
    seen.dir = dir;
  } });
  const r = up(s, d, 'pr-c4');
  assert.equal(r.ok, true, r.line);
  assert.deepEqual([seen['.env'], seen['db.env'], seen['app.env']], ['X=1\n', 'A=1\n', 'B=1\n'], 'the commit\'s own files, every service\'s env_file');
  assert.notEqual(path.resolve(seen.dir), path.resolve(s.repo), 'not the worktree');
  assert.equal(fs.existsSync(seen.dir), false, 'the export is gone after the start');
});

// Round 4, Codex check of the first diff (coordinator: one simpler rule — what the reader cannot read with certainty is refused).
test('r4-D: a picked service holds only keys this reader checks; quoted top-level keys and include are read; every service\'s files are checked', () => {
  for (const lines of [['post_start: [{command: echo, privileged: true}]'], ['deploy:', '  resources:', '    reservations:', '      devices:', '        - capabilities: [gpu]'],
    ['sysctls:', '  - net.core.somaxconn=1024'], ['build:', '  context:', '    ../outside'], ['build:', '  context: .', '  dockerfile:', '    ../../Dockerfile'], ['networks: []']]) {
    const extra = lines[0] === 'networks: []' ? ['networks:', '  default:', '    name: host', '    external: true'] : [];
    startsNothing([file(svc('app', 'image: example/app', ...lines), svc('cache', 'image: redis:7')), ...extra, ''].join('\n'), `allow-list ${lines.join(' ')}`, ['app']);
  }
  startsNothing([file(svc('cache', 'image: redis:7')), '"networks":', '  default:', '    name: host', '    external: true', ''].join('\n'), 'a quoted networks block');
  startsNothing([file(svc('cache', 'image: redis:7')), '"include":', '  - ../other.yml', ''].join('\n'), 'a quoted include');
  startsNothing(file(svc('cache', 'image: redis:7'), svc('app', 'image: example/app', 'env_file: ../outside.env')), 'a service not started reads a file outside');
  starts({ 'docker-compose.yml': file(svc('cache', 'image: redis:7', 'container_name: rv-cache', 'hostname: cache', 'restart: unless-stopped', 'ports:', '  - "6379"', 'deploy:', '  resources:', '    limits:', '      cpus: "0.5"', '      memory: 256M', 'privileged: false', 'network_mode: bridge')) }, ['cache'], 'checked and harmless keys');
  // A plain $VAR in the tag is like ${VAR} without a default: it reads the caller's environment.
  assert.deepEqual(pickServices(file(svc('cache', 'image: redis:$REDIS_VERSION'))).services, []);
  assert.deepEqual(pickServices(file(svc('cache', 'image: redis:$REDIS_VERSION')), ['cache']).services, []);
});

test('r4-D: docker listing rows and the record: a banner glued to a row, a container not recorded, a lock held, a newer run\'s record', () => {
  // A shell banner with no newline before docker's first row: not sure, the record stays.
  const s = setup();
  let banner = false;
  const d = fakeDocker({ noise: () => (banner ? 'Welcome' : '') });
  assert.equal(up(s, d, 'pr-d1').ok, true);
  banner = true;
  const r = down(s, d, 'pr-d1');
  assert.equal(r.ok, false, r.line);
  assert.equal(d.containers.length, 2);
  assert.ok(fs.existsSync(recordFile(s.notes, 'pr-d1')));
  // A container under this run's label that the record does not hold: not sure, nothing removed.
  const s2 = setup();
  const d2 = fakeDocker();
  const u = up(s2, d2, 'pr-d2');
  d2.add(d2.containers, d2.next(), u.record.project, 'unrelated');
  const r2 = down(s2, d2, 'pr-d2');
  assert.equal(r2.ok, false, r2.line);
  assert.equal(d2.containers.length, 3, 'nothing removed');
  // A lock held by a live process: the record is neither removed nor rewritten.
  d2.containers.splice(2, 1);
  fs.writeFileSync(`${recordFile(s2.notes, 'pr-d2')}.lock`, String(process.pid));
  const r3 = down(s2, d2, 'pr-d2');
  assert.equal(r3.ok, false, r3.line);
  assert.ok(fs.existsSync(recordFile(s2.notes, 'pr-d2')));
  fs.rmSync(`${recordFile(s2.notes, 'pr-d2')}.lock`);
  assert.equal(down(s2, d2, 'pr-d2').ok, true);
  // A failed start cleans up its own run only, never a newer run's record or containers.
  const s3 = setup();
  let newer = null;
  const d3 = fakeDocker({ health: 'unhealthy', onCall: (w) => {
    if (w[0] !== 'inspect' || newer) return;
    const file = recordFile(s3.notes, 'pr-d3');
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    const project = rec.project.replace(/[0-9a-f]{8}$/, '00000000');
    newer = { project, id: d3.add(d3.containers, d3.next(), project, 'db') };
    fs.writeFileSync(file, JSON.stringify({ ...rec, project, containers: [newer.id], volumes: [], networks: [] }));
  } });
  const r4 = up(s3, d3, 'pr-d3');
  assert.equal(r4.ok, false, r4.line);
  assert.ok(d3.containers.some((c) => c.id === newer.id), 'the newer run\'s container stays');
  assert.equal(JSON.parse(fs.readFileSync(recordFile(s3.notes, 'pr-d3'), 'utf8')).project, newer.project, 'and its record');
});

test('r4-D: a review plan whose `at` is not a string of a full id cannot be read', () => {
  const s = setup();
  fs.mkdirSync(s.notes, { recursive: true });
  fs.writeFileSync(path.join(s.notes, 'review-plan.json'), JSON.stringify({ version: 1, at: [s.first] }));
  const d = fakeDocker();
  const r = up(s, d, 'pr-d4', { at: s.first });
  assert.match(r.line, /review plan in the notes folder could not be read/);
  assert.deepEqual(d.calls, []);
});

test('r4-C: a service that takes a value from the environment (a key with no value) runs on this PC, where docker gets no owner variable', () => {
  const s = setup({ 'docker-compose.yml': file(svc('db', 'image: postgres:16', 'environment:', '  - SECRET_X', '  - OTHER=1')) });
  const d = fakeDocker();
  const r = up(s, d, 'pr-c6', { place: { where: 'second-pc', host: 'pc2' }, ask: () => ({ on: true, host: 'pc2' }), env: { ...process.env, SECRET_X: 'abc' } });
  assert.equal(r.ok, true, r.line);
  assert.match(r.line, /run on this PC/);
  assert.ok(d.calls.every((c) => c.argv[0] !== 'ssh'), 'nothing goes to the second PC');
  assert.equal(composeCall(d).env.SECRET_X, undefined);
});
