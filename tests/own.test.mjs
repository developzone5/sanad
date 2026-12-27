// The project's own commands: tried once, kept for one part, and containers that nobody else shares.
import { describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commit, lateAfter, newRepo, PROJECT, root, run, says, sh, temp, write } from './help.mjs';
import { partsOf, refusal } from '../scripts/own.mjs';
import { openPoints, stateDir } from '../scripts/lib.mjs';

/** A test tool of an unknown kind: it names each test file as Go does, and fails when the code beside it holds the word bug. */
const TOOL = `import fs from 'node:fs';
const code = fs.readFileSync(process.argv[2], 'utf8');
for (const file of process.argv.slice(3)) console.log(\`--- \${code.includes('guard') ? 'PASS' : 'FAIL'}: \${file} (0.00s)\`);
process.exit(code.includes('guard') ? 0 : 1);
`;
const CI = '.github/workflows/ci.yml';
/** A part in Python, which check knows, and which this project tests another way. */
const API = {
  ...PROJECT,
  'tool.mjs': TOOL,
  [CI]: 'steps:\n  - uses: checkout@v1\n  - run: cd api && test it\n',
  'api/requirements.txt': 'mypy\n',
  'api/app.py': 'def app():\n    guard = 1\n    return 1\n',
  'api/tests/test_app.py': 'import app\ndef test_app(): pass\n',
  'api/tests/test_other.py': 'import other\ndef test_other(): pass\n',
};
const TESTS = 'node ../tool.mjs app.py {files}';
const changeApi = (dir, n = 2) => commit(dir, 'api/app.py', API['api/app.py'].replace('return 1', 'return ' + n));
const check = (dir, args = [], env = {}) => run('scripts/check.mjs', args, { cwd: dir, env });
const give = (dir, folder, ...options) => check(dir, ['--commands', folder, ...options]);

describe('own commands', { concurrency: 6, timeout: 900_000 /* only ends a hang */ }, () => {
test('a language it does not know: it names the next step, tries the commands once and keeps them only when they named tests', async () => {
  const dir = newRepo({ files: { 'main.go': 'guard\n', 'main_test.go': 'main\n', 'tool.mjs': TOOL } });
  commit(dir, 'main.go', 'guard 2\n');
  await says(check(dir), /do not know how to check main\.go\. Look how this project tests it: first the CI file, then the compose file.*check --commands \. --tests "<cmd> \{files\}"\. Ask the developer only when nothing works/, 2);
  await says(give(dir, '.', '--tests', 'node -e 0 {files}'), /NOT kept[^]*names no test/, 1);
  await says(give(dir, '.', '--tests', 'no-such-tool {files}'), /NOT kept[^]*cannot start here: .*no-such-tool/, 1);
  assert.deepEqual(partsOf(dir), {});
  await says(give(dir, '.', '--tests', 'node tool.mjs main.go {files}'), /1 test\(s\) ran[^]*Kept for the whole project/, 0);
  await says(check(dir), /check: passed[^]*1 test\(s\) ran[^]*own commands for it: node tool\.mjs main\.go \{files\}/, 0);
  commit(dir, 'main.go', 'broken\n');
  await says(check(dir), /check: FAILED[^]* failed: [^\n]*\n {4}main_test\.go\n {4}whole output/, 1);
});
test('they answer for their part also when check knows the language, with the tests that belong to the change', async () => {
  const dir = newRepo({ files: { ...API, 'api/alone_test.py': 'def test_alone(): pass\n' } });
  await says(check(dir, ['--commands']), /Kept so far: nothing/, 0);
  await says(give(dir, 'api', '--tests', TESTS, '--slow', 'the browser tests'), /Kept for api\//, 0);
  assert.match(fs.readFileSync(path.join(stateDir(dir), 'try-' + path.basename(dir), 'test_api_.log'), 'utf8'), /PASS: tests\//, 'tried with a test from where most of them are');
  await says(check(dir, ['--commands']), /--quick[^]*Kept so far:\n {2}api\/: node \.\.\/tool\.mjs app\.py \{files\}/, 0);
  changeApi(dir);
  lateAfter(dir, 9);
  const out = await says(check(dir), /check: passed[^]* 2 test\(s\) ran/, 0);
  assert.match(out, /test api\//);
  assert.match(out, /For the hand-over, the project's own commands for api\/: node \.\.\/tool\.mjs app\.py \{files\}/);
  assert.match(out, /For the hand-over, left to CI: the browser tests/);
  const log = fs.readFileSync(path.join(stateDir(dir), 'run-' + path.basename(dir), 'test_api_.log'), 'utf8');
  assert.equal(log.trim(), '--- PASS: tests/test_app.py (0.00s)', 'only the test that names the change, as seen from the part');
  await says(check(dir, ['--only', 'api/tests/test_other.py']), /check: passed[^]* 1 test\(s\) ran/, 0);
  await says(run('scripts/prove.mjs', ['data', '--wide', 'api/app.py:2'], { cwd: dir }), /api\/app\.py:2-2 is proven/, 0);
  await says(run('scripts/prove.mjs', ['data', '--wide', 'api/app.py:3'], { cwd: dir }), /NOT PROVEN: every test still passes/, 1);
});
test('the CI file changed, or a command no longer starts: it says so, and the session looks again', async () => {
  const dir = newRepo({ files: API });
  await says(give(dir, 'api', '--tests', TESTS), /Kept/, 0);
  commit(dir, CI, API[CI].replace('checkout@v1', 'checkout@v2'));
  changeApi(dir);
  assert.doesNotMatch(await says(check(dir), /check: passed/, 0), /changed since/, 'a new version of a borrowed action says nothing');
  commit(dir, CI, API[CI].replace('test it', 'test it differently'));
  changeApi(dir, 3);
  await says(check(dir), /check: passed[^]*ci\.yml changed since these commands were kept[^]*check --commands api\//, 0);
  const file = path.join(stateDir(dir), 'commands.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('node ../tool.mjs', 'no-such-tool'));
  changeApi(dir, 4);
  await says(check(dir), /check: FAILED[^]*test api\/ cannot start here: .*no-such-tool[^]*These commands were kept for this part and no longer start\. Look how/, 1);
});
test('quick checks run beside the tools that check knows, count by their exit code, and are no test run', async () => {
  const both = 'import fs from "node:fs";\nconst [a, b] = ["ar", "en"].map((l) => Object.keys(JSON.parse(fs.readFileSync(`text/${l}.json`, "utf8"))).join());\nprocess.exit(a === b ? 0 : 1);\n';
  const dir = newRepo({ files: { ...PROJECT, 'texts.mjs': both, 'text/ar.json': '{"a":"1"}', 'text/en.json': '{"a":"1"}', 'docs/x.json': '{}' } });
  await says(give(dir, '.', '--quick', 'node texts.mjs'), /0 test\(s\) ran[^]*Kept/, 0);
  commit(dir, 'text/ar.json', '{"a":"1","b":"2"}');
  await says(check(dir), /check: FAILED[^]*quick \. failed: node texts\.mjs/, 1);
  assert.match(openPoints(dir)[0].what, /quick \. failed/);
  commit(dir, 'text/en.json', '{"a":"1","b":"2"}');
  await says(check(dir), /check: passed[^]*, 0 test\(s\) ran: quick \./, 0);
  lateAfter(dir, 9);
  await says(check(dir), /check: passed[^]*, 1 test\(s\) ran: .*test/, 0);
  commit(dir, 'fresh.js', 'export const x = 1;\n');
  await says(check(dir), /check: passed|no test covers/);
});
test('packages that are not installed: the message is the next step', async () => {
  const dir = newRepo({ files: { ...PROJECT, 'package.json': '{"dependencies":{"some":"1"}}' } });
  lateAfter(dir, 9);
  await says(check(dir), /packages of the project are not installed here[^]*Look how this project tests it[^]*check --commands \./, 1);
});

/** A project whose tests run only in containers, and the stand-in for Docker. */
function inContainers() {
  const files = { ...API, 'api/Dockerfile': 'FROM some\nCOPY requirements.txt entry.sh ./\nCOPY . /app\n', 'api/entry.sh': 'go\n', 'api/docker-compose.yml': 'services: {}\n' },
    dir = newRepo({ files }), folder = path.join(temp, 'docker-' + path.basename(dir));
  const config = {
    services: {
      tests: { build: { context: 'CWD', dockerfile: 'Dockerfile' }, volumes: [{ type: 'bind', source: 'CWD', target: '/app' }], depends_on: { db: { condition: 'service_started' } } },
      db: { image: 'postgres:16', container_name: 'theirs', environment: { PASSWORD: 'hidden-value' }, ports: [{ published: '5432' }], volumes: [{ type: 'volume', source: 'data', target: '/var/lib/postgresql/data' }] },
      page: { image: 'page:1' },
    },
    volumes: { data: { name: 'PROJECT_data' }, shared: { name: 'theirs', external: true } },
    networks: { default: { name: 'PROJECT_default' } },
  };
  write(folder, 'config.json', JSON.stringify(config));
  const script = path.join(root, 'tests', 'docker.mjs');
  write(folder, 'bin/docker.cmd', `@node "${script}" %*\r\n`);
  write(folder, 'bin/docker', `#!/bin/sh\nexec node '${script}' "$@"\n`);
  fs.chmodSync(path.join(folder, 'bin/docker'), 0o755);
  const env = { FAKE_DOCKER: folder, SANAD_DOCKER: JSON.stringify([process.execPath, script]), PATH: path.join(folder, 'bin') + path.delimiter + process.env.PATH };
  const log = () => { const text = fs.readFileSync(path.join(folder, 'docker.log'), 'utf8').trim().split('\n'); fs.unlinkSync(path.join(folder, 'docker.log')); return text; };
  return { dir, folder, env, log };
}
const IN_DOCKER = ['--tests', 'docker-compose run -p 80:80 tests node ../tool.mjs app.py {files}', '--quick', 'docker compose -p theirs run --rm tests node -e 0'];
test('containers: our own project name, no port, data in memory, one image for many runs, and only ours are taken down', async () => {
  const { dir, folder, env, log } = inContainers();
  await says(check(dir, ['--commands', 'api', ...IN_DOCKER], env), /tried, 2 command\(s\), 1 test\(s\) ran[^]*Kept/, 0);
  const first = log(), own = fs.readFileSync(path.join(folder, 'own.yml'), 'utf8');
  assert.equal(first.filter((l) => l.startsWith('compose build tests')).length, 1);
  assert.ok(first.includes('compose up -d db'), 'only what the tests need: ' + first.join('\n'));
  assert.ok(first.includes('compose run tests node ../tool.mjs app.py tests/test_app.py'), 'no port, and no project name of somebody else');
  assert.match(own, /"db":\n {4}ports: !reset \[\]\n {4}container_name: !reset null\n {4}restart: "no"/);
  assert.match(own, /\{"type":"tmpfs","target":"\/var\/lib\/postgresql\/data"\},\{"type":"tmpfs","target":"\/data\/of\/the\/image"\}/);
  assert.match(own, /pg_isready/);
  assert.match(own, /\{"type":"volume","source":"sanad-code","target":"\/app","volume":\{"nocopy":true,"subpath":"api"\}\}/, 'no folder of the project is mounted');
  assert.ok(first.some((l) => /^cp - sanad2-\w+-\d+-fill:\/code$/.test(l)));
  assert.equal(sh(dir, 'status', '--porcelain'), '');
  assert.match(own, /"shared": !override \{ name: sanad2-\w+-\d+_shared \}/);
  assert.doesNotMatch(own, /hidden-value|"page"/);
  const removed = first.filter((l) => /^(?:rm|volume rm|network rm|image rm)/.test(l));
  assert.ok(removed.length && removed.every((l) => /^rm -f -v sanad2-\w+-\d+$/.test(l)), removed.join('\n'));
  assert.ok(!first.some((l) => /\bdown\b|prune/.test(l)));
  assert.deepEqual(fs.readdirSync(stateDir(dir)).filter((f) => f.endsWith('.yml')), [], 'no second compose file stays behind');

  changeApi(dir);
  await says(check(dir, [], env), /check: passed[^]*1 test\(s\) ran/, 0);
  assert.ok(first.includes('compose pull -q db'));
  assert.ok(!log().some((l) => /^compose (?:build|pull)/.test(l)), 'the images are used again, and one that is there is never pulled');
  commit(dir, 'api/requirements.txt', 'mypy\nmore\n');
  changeApi(dir, 4);
  await says(check(dir, [], env), /check: passed/, 0);
  assert.ok(log().some((l) => l.startsWith('compose build')), 'new packages need a new image');
  write(folder, 'off', '');
  changeApi(dir, 3);
  await says(check(dir, [], env), /cannot start here: Docker is off on this PC\. Only the developer starts it/, 1);
});
test('prove: one set of containers for all its runs, and what a broken run leaves in the database proves nothing', async () => {
  const { dir, folder, env, log } = inContainers(), prove = (wanted) => says(run('scripts/prove.mjs', ['data', '--wide', 'api/app.py:2', 'api/app.py:3'], { cwd: dir, env }), wanted, 1);
  await says(check(dir, ['--commands', 'api', ...IN_DOCKER], env), /Kept/, 0); log();
  const both = /app\.py:2-2 is proven[^]*app\.py:3-3 NOT PROVEN: every test still passes/;
  await prove(both);
  const shared = log(), times = (what) => shared.filter((l) => what.test(l)).length;
  assert.deepEqual([times(/^compose up -d db$/), times(/^cp - /), times(/^compose run /), times(/^volume create/)], [1, 3, 3, 1], shared.join('\n'));
  assert.match(shared.slice(shared.findLastIndex((l) => l.startsWith('compose run'))).join('\n'), /^rm -f -v sanad2-/m, 'they go at the end');
  write(folder, 'left', '["nothing"]');
  await prove(both);
  assert.equal(log().filter((l) => l === 'compose up -d db').length, 5, 'the shared one was in doubt, so every run got a new one');
});
test('containers that a stopped run left behind go with the next run, those of others stay', async () => {
  const { dir, folder, env } = inContainers();
  write(folder, 'running', JSON.stringify(['theirs', 'sanad2-abc-999999', `sanad2-abc-${process.pid}`]));
  await says(check(dir, ['--commands', 'api', ...IN_DOCKER], env), /Kept/, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'running'), 'utf8')), ['theirs', `sanad2-abc-${process.pid}`]);
});
test('a command that could touch the containers of the developer is refused, also behind a script or a Makefile', () => {
  const dir = newRepo({
    files: {
      'package.json': '{"scripts":{"plain":"node --test","deep":"npm run stack","stack":"docker compose up -d"}}',
      'go.sh': 'docker exec db psql\n',
      Makefile: 'DC := docker compose\ntest: start\n\t@node --test\nstart:\n\t$(DC) up -d\nlint:\n\tnode lint.js\n',
    },
  });
  const refused = (tests) => refusal(dir, '', { tests });
  for (const cmd of ['npm run plain', 'make lint', 'docker compose run --rm api pytest', 'docker-compose -f docker-compose.yml --profile test run api pytest', 'node docker-compose.yml', 'node docker.js']) assert.equal(refused(cmd), '', cmd);
  for (const cmd of ['docker exec db psql', 'docker compose exec api pytest', 'docker compose down -v; docker compose run api pytest', 'docker run api pytest', 'npm run deep', 'make test', 'bash go.sh']) assert.notEqual(refused(cmd), '', cmd);
});
});
