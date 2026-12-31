// The second PC, with a stand-in for ssh.
import { describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { commit, LATE_TEST, lateAfter, newRepo, PROJECT, root, run, says, sh, temp, write } from './help.mjs';
import { appFile, dataFile, openedFile, openPoints, readJson, stateDir, topOf, treeOf, writeJson } from '../scripts/lib.mjs';
import { needsOf } from '../scripts/remote.mjs';
import { claim, fullHere, fullThere, LIMITS } from '../scripts/room.mjs';

const FILES = { ...PROJECT, '.gitignore': '.env\nbin/\n', 'tests/late.test.js': PROJECT['tests/late.test.js'] + "test('no deadline', () => assert.equal(late(null), false));\n" };
let count = 0;
/** A project here, the empty home folder of "the second PC", and the environment that leads there. `work` is Sanad's folder in it. */
function twoPcs(more = {}) {
  const dir = newRepo({ files: { ...FILES, ...more } }), home = path.join(temp, 'second' + ++count);
  fs.mkdirSync(home);
  sh(dir, 'config', 'sanad.remoteHost', 'second');
  lateAfter(dir, 9);
  const env = { SANAD_SSH: JSON.stringify([process.execPath, path.join(root, 'tests', 'ssh.mjs')]), FAKE_HOME: home }, work = path.join(home, 'sanad-2', path.basename(stateDir(dir))).replaceAll('\\', '/');
  return { dir, home, work, env, tool: (name, args = [], extra = {}) => run(`scripts/${name}.mjs`, args, { cwd: dir, env: { ...env, ...extra } }) };
}
/** A docker that only writes down what it is told. Gives those lines. */
function fakeDocker(home, env) {
  // Not `echo >> file` on Windows: it loses its line without a word while something else has the file open.
  write(home, 'bin/log.mjs', `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(home + '/docker.log')}, process.argv.slice(2).join(' ') + '\\n');`);
  write(home, 'bin/docker.cmd', `@"${process.execPath}" "${home}\\bin\\log.mjs" %*\r\n@if %1==wait ping -n 600 127.0.0.1 >nul\r\n`); write(home, 'bin/docker', `#!/bin/sh\necho "$@" >> '${home}/docker.log'\n[ "$1" != wait ] || sleep 600\n`); fs.chmodSync(home + '/bin/docker', 0o755);
  env.PATH = path.join(home, 'bin') + path.delimiter + process.env.PATH; env.SANAD_DOCKER = '["node","-e","0"]'; // it runs
  return () => fs.readFileSync(home + '/docker.log', 'utf8').trim().split(/\s*\n/);
}
const answers = (port) => new Promise((done) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); done(true); }).on('error', () => done(false)); });
const until = async (what, seconds = 300) => { for (let i = 0; i < seconds * 5; i++) { if (await what()) return true; await new Promise((go) => setTimeout(go, 200)); } return false; };

describe('the second PC', { concurrency: 6, timeout: 900_000 /* only ends a hang */ }, () => {
test('check runs there on exactly the committed code, and its result counts here', async () => {
  const { dir, work, tool } = twoPcs(); write(dir, '.env', 'KEY=1\n');
  assert.doesNotMatch(await says(tool('check'), /^check: passed[^]*2 test\(s\) ran[^]*\(on the second PC, \d+ s in all; it has room, 20\.0 GB of memory is free\)/, 0), /sanad \{|Welcome/);
  assert.ok(!openPoints(dir).some((p) => p.id === 'check'));
  assert.equal(sh(work + '/code', 'rev-parse', 'HEAD'), sh(dir, 'rev-parse', 'HEAD'));
  assert.ok(!fs.existsSync(work + '/code/.env')); assert.ok(!fs.existsSync(path.join(stateDir(dir), 'run-' + path.basename(dir))), 'nothing ran here');
  assert.deepEqual(fs.readdirSync(work).sort(), ['code', 'code.txt', 'commits.git', 'runs', 'sanad.txt', 'state', 'tools'], 'only commits went there, and no copy of what was sent stays');
  assert.match(sh(work + '/commits.git', 'for-each-ref'), /^\w+ commit\trefs\/heads\/code$/);
  write(work + '/code', 'bin/warm.txt', 'x'); write(work + '/code', 'left.js', 'x');
  lateAfter(dir, 20);
  await says(tool('check'), /1 changed file\(s\) since the last passed check[^]*the 11th is late/, 1);
  assert.match(openPoints(dir)[0].what, /the check did not pass/);
  assert.ok(fs.existsSync(work + '/code/bin/warm.txt') && !fs.existsSync(work + '/code/left.js'), 'the build stays warm, other leftovers go');
  assert.equal(fs.readdirSync(work + '/tools').length, 1, 'the tools go there once');
  assert.deepEqual(fs.readdirSync(work + '/runs').filter((f) => f.endsWith('.json')), []);
});
test('a second check there knows what the first one found', async () => {
  const { dir, work, tool } = twoPcs(Object.fromEntries(Object.entries(PROJECT).map(([name, text]) => ['a/' + name, text])));
  commit(dir, 'a/late.js', PROJECT['late.js'].replace('10', '9')); lateAfter(dir, 20);
  await says(tool('check'), /check: FAILED[^]*the 11th is late/, 1); fs.renameSync(work + '/code', work + '/old');
  await says(tool('check'), /check: FAILED.* 0 changed file\(s\) since the last check, where 1 test file\(s\) failed[^]*the 11th is late/, 1);
});
test('a check that waits there takes the newer commit, and `--only` keeps its own', async (t) => {
  const { dir, work, tool } = twoPcs(), other = work + '/runs/other.json', room = { SANAD_ROOM: JSON.stringify({ there: { free: 3, load: 0 }, here: { free: 2, load: 0 } }) };
  await tool('remote', ['run', 'node -v']); const full = () => { writeJson(work + '/state/needs.json', { check: 5 }); writeJson(other, { pid: process.pid, owner: 'C:/another/task', kind: 'check', code: work + '/code-5', commit: 'x' }); }, free = () => fs.rmSync(other, { force: true }); t.after(free);
  const waits = () => until(() => fs.readdirSync(work + '/runs').some((f) => readJson(`${work}/runs/${f}`)?.waits), 60);
  full(); const only = tool('check', ['--only', 'tests/late.test.js'], room); assert.ok(await waits()); lateAfter(dir, 20); await new Promise((go) => setTimeout(go, 5000)); free();
  assert.doesNotMatch(await says(only, /check: waits on[^\n]*\ncheck: runs there now\.\ncheck: passed/, 0), /newer commit/);
  full(); const all = tool('check', [], room); assert.ok(await waits()); lateAfter(dir, 21); await new Promise((go) => setTimeout(go, 5000)); free();
  await says(all, /waits on[^]*: a newer commit came[^]*check: FAILED/, 1);
});
test('prove runs there, beside a check, and no quote of the rule is lost on the way', async () => {
  const { tool } = twoPcs();
  const proven = tool('prove', ['access', '--wide', 'late.js:3', '--with', '  return "%PATH%" === \'a "b" ^& c\';', 'late.js:2', '--with', '/* no guard */ if (d === null) return true;']);
  await Promise.all([says(tool('check'), /on the second PC/, 0), says(proven, /late\.js:3-3 is proven[^]*the 11th is late[^]*late\.js:2-2 is proven[^]*no deadline[^]*on the second PC/, 0)]);});
test('packages are installed there once per lock file, and what they rewrite in the project is put back', async () => {
  const { dir, work, tool } = twoPcs({
    'package.json': '{"name":"app","version":"1.0.0","type":"module","scripts":{"test":"node --test","postinstall":"node own.cjs"}}', 'text.txt': 'mine\n', '.gitignore': 'node_modules/\ntimes.log\n',
    'package-lock.json': '{"name":"app","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":{"":{"name":"app","version":"1.0.0"}}}',
    'own.cjs': "const fs = require('fs');\nfs.writeFileSync('text.txt', 'theirs');\nfs.appendFileSync('times.log', 'x');\n",
  });
  await says(tool('check'), /check: passed[^]*on the second PC/);
  assert.equal(sh(work + '/code', 'status', '--porcelain'), '');
  write(work + '/code', 'text.txt', 'changed by a test');
  await says(tool('prove', ['data', '--wide', 'late.js:3', '--with', 'return false;']), /on the second PC/, 0);
  assert.equal(fs.readFileSync(work + '/code/times.log', 'utf8'), 'x'); assert.equal(fs.readFileSync(path.join(dir, 'text.txt'), 'utf8').trim(), 'mine');
});
test('no second PC: no word about it. No answer: it runs here and says so. A saved address is tried too', async () => {
  const { dir, env, tool, home } = twoPcs();
  const asleep = (wanted) => says(tool('check', [], { FAKE_SLEEPS: 'second' }), wanted, 0);
  // The stand-in never ends, so a check that ends did not wait for it.
  await asleep(/^check: runs on this PC, because the second PC does not answer\.\ncheck: passed/);
  sh(dir, 'config', 'sanad.remoteAddress', '192.0.2.7');
  await asleep(/on the second PC/);
  const log = () => fs.readFileSync(home + '/ssh.log', 'utf8'); assert.ok(log().includes('"HostName=192.0.2.7"'));
  fs.unlinkSync(home + '/ssh.log'); await says(tool('remote', ['run', 'node -v']), /on the second PC/, 0); assert.ok(!log().includes('HostName'), 'the name is tried first');
  for (const f of fs.readdirSync(stateDir(dir), { recursive: true }).map((x) => path.join(stateDir(dir), x)).filter((x) => fs.statSync(x).isFile())) assert.ok(!fs.readFileSync(f, 'utf8').includes('192.0.2.7'), 'the address is in no file: ' + f);
  sh(dir, 'config', '--unset', 'sanad.remoteHost');
  assert.doesNotMatch((await run('scripts/check.mjs', [], { cwd: dir, env })).out, /PC/);
});
test('something is missing there: it runs here as a whole and says why', async () => {
  const { dir, tool } = twoPcs({ 'tests/db.test.js': LATE_TEST + "test('db', () => assert.match(process.env.TRY_TEST_DB, /try/));\n" });
  const db = { TRY_TEST_DB: 'Server=127.0.0.1;Database=try', FAKE_UNSET: 'TRY_TEST_DB' };
  await says(tool('check', [], db), /^check: runs on this PC, because the setting TRY_TEST_DB is only set here\.\ncheck: passed/);
  await says(tool('remote', ['run', 'node -p "7 * 6"'], db), /^run: on the second PC[^]*\n42\s*$/); // a command needs no setting of the tests
  write(dir, 'late.js', 'export const late = 1;\n');
  await says(tool('check'), /^check: nothing ran\. [^\n]*Commit first[^\n]*: late\.js\n$/, 2); sh(dir, 'checkout', '--', 'late.js');
  const other = twoPcs(); write(other.work, 'mine.txt', 'x');
  await says(other.tool('check'), /^check: runs on this PC, because .* there is not the folder of this project\.\ncheck: passed/);
  assert.deepEqual(fs.readdirSync(other.work), ['mine.txt'], 'a folder that Sanad did not make stays as it is');
});
test('Python packages are installed there once per lock file, and a tool that is missing there means: here', async () => {
  const { dir, home, env, work, tool } = twoPcs({ 'api/uv.lock': 'one\n', 'api/app.py': 'x = 1\n', 'api/tests/test_app.py': 'import app\ndef test_app(): pass\n', 'tool.mjs': "console.log('--- PASS: ' + process.argv[2]);\n" });
  write(home, 'bin/uv.cmd', `@echo %*>>"${home}\\uv.log"\r\n`);
  write(home, 'bin/uv', `#!/bin/sh\necho "$@" >> '${home}/uv.log'\n`);
  fs.chmodSync(home + '/bin/uv', 0o755);
  env.PATH = path.join(home, 'bin') + path.delimiter + process.env.PATH;
  await says(tool('check', ['--commands', 'api', '--tests', 'node ../tool.mjs {files}']), /1 test\(s\) ran[^]*on the second PC[^]*Kept for api\//, 0);
  commit(dir, 'api/app.py', 'x = 2\n');
  await says(tool('check'), /check: passed[^]*own commands for api\/[^]*on the second PC/, 0);
  assert.deepEqual(fs.readFileSync(home + '/uv.log', 'utf8').trim().split(/\s*\n/), ['sync --frozen --all-extras']);
  assert.equal(sh(work + '/code', 'status', '--porcelain'), '');
  const only = path.join(home, 'only-here');
  write(only, 'here.cmd', '@echo --- PASS: here\r\n');
  write(only, 'here', '#!/bin/sh\necho "--- PASS: here"\n');
  fs.chmodSync(only + '/here', 0o755);
  write(dir, 'where.mjs', "import os from 'node:os';\nif (os.homedir() === process.env.FAKE_HOME) { console.log('sh: some-tool: command not found'); process.exit(127); }\nconsole.log('--- PASS: here');\n");
  sh(dir, 'add', 'where.mjs');
  sh(dir, 'commit', '-qm', 'where');
  await says(tool('check', ['--commands', 'api', '--tests', 'node ../where.mjs {files}']), /^check: runs on this PC, because it cannot start there: sh: some-tool: command not found\.\ncheck: tried[^]*Kept/, 0);
});
test('the choice of the PC, with invented numbers: memory decides, the processor counts beside another task', () => {
  const { fullThere: least, freeHere, busyThere, busyHere } = LIMITS;
  assert.equal(fullThere({ free: least, load: busyThere }), '');
  assert.match(fullThere({ free: least - 0.1, load: 0 }), /only \d\.\d GB of memory is free there/);
  assert.match(fullThere({ free: 20, load: busyThere + 0.01 }), /another task keeps its processor busy/);
  assert.equal(fullHere({ free: freeHere, load: busyHere }), '');
  assert.match(fullHere({ free: freeHere - 0.1, load: 0 }), /GB of memory is free here/);
  assert.match(fullHere({ free: 20, load: busyHere + 0.01 }), /its processor is busy/);
  const file = path.join(temp, 'one-at-a-time.json');
  write(temp, 'one-at-a-time.json', JSON.stringify({ pid: process.pid }));
  assert.equal(claim(file), false, 'one job at a time');
  write(temp, 'one-at-a-time.json', JSON.stringify({ pid: 999_999 }));
  assert.equal(claim(file), true, 'that one is over');
});
test('a nearly full second PC: this one takes the next check when it has clear room, else it runs there with less', async () => {
  const { dir, work, tool } = twoPcs();
  const room = (there, here) => ({ SANAD_ROOM: JSON.stringify({ there: { free: there, load: 0 }, here: { free: here, load: 0.1 } }) });
  await says(tool('check', [], room(1, 20)), /^check: runs on this PC, because the second PC is nearly full: only 1\.0 GB of memory is free there\. It takes half of the processor\.\ncheck: passed/, 0);
  assert.ok(!fs.existsSync(work + '/code'), 'nothing of the job went there');
  lateAfter(dir, 8);
  await says(tool('check', [], room(1, 2)), /check: passed[^]*\(on the second PC, \d+ s in all; with less in parallel: only 1\.0 GB of memory is free there, and this PC does not help: only 2\.0 GB of memory is free here\)/, 0);
  const other = path.join(path.dirname(stateDir(dir)), 'here.json');
  fs.writeFileSync(other, JSON.stringify({ pid: process.pid }));
  await says(tool('check', ['--only', 'tests/late.test.js'], room(1, 20)), /on the second PC[^]*one such job already runs here/, 0);
  fs.unlinkSync(other);
  await says(tool('remote', ['run', 'node -p "7 * 6"'], room(1, 20)), /^run: on the second PC[^]*42/, 0);
});
test('two tasks at once: the next one gets a work folder of its own, five at most, and comes back to it', async () => {
  const { work, tool } = twoPcs(), busy = (name) => write(work, name + '.txt', 'C:/another/task') || write(work, `runs/${name}.json`, JSON.stringify({ pid: process.pid, owner: 'C:/another/task', kind: 'run', code: work + '/' + name }));
  await tool('remote', ['run', 'node -v']); busy('code');
  await says(tool('check'), /^check: passed[^]*on the second PC/); assert.ok(fs.existsSync(work + '/code-2/late.js'));
  fs.unlinkSync(work + '/runs/code.json');
  await says(tool('remote', ['run', 'node -p "process.cwd()"']), /[\\/]code-2\s*$/); // its builds are warm there
  for (const name of ['code', 'code-2', 'code-3', 'code-4', 'code-5']) busy(name);
  await says(tool('check'), /^check: runs on this PC, because other tasks use every work folder of the second PC\.\ncheck: passed/); assert.ok(!fs.existsSync(work + '/code-3'));
});
test('a check does not wait for a prove of an older commit of its task: it takes a free work folder', async (t) => {
  const { dir, work, tool } = twoPcs(), code = work + '/code';
  await tool('remote', ['run', 'node -v']);
  const job = (kind) => writeJson(`${work}/runs/${kind}.json`, { pid: process.pid, owner: topOf(dir), commit: 'older', kind, code }); job('prove'); job('run');
  t.after(() => ['prove', 'run'].forEach((kind) => fs.rmSync(`${work}/runs/${kind}.json`, { force: true }))); // so nothing waits on after a fault
  await says(tool('check'), /^check: passed[^]*on the second PC/, 0); assert.ok(fs.existsSync(work + '/code-2/late.js'));
});
test('a check never waits for the app: it starts the database of its tests itself, in a folder of its own, also when no app runs, and takes it down', async (t) => {
  const seen = path.join(temp, 'seen.txt'), { dir, home, env, work, tool } = twoPcs({ 'tests/db.test.js': LATE_TEST + "import fs from 'node:fs';\nfs.appendFileSync(process.env.SEEN, process.env.TRY_TEST_DB + '\\n');\ntest('db', () => assert.match(process.env.TRY_TEST_DB, /^db:\\d+$/));\n" }), docker = fakeDocker(home, env), code = work + '/code'; env.SEEN = seen;
  write(stateDir(dir), 'start.mjs', "// ports: page db testdb\nexport default async ({ port, service, program, answers, sh, tests, say }) => {\n  tests({ TRY_TEST_DB: 'db:' + port.testdb });\n  const database = async (name) => answers(() => sh('docker exec ready')) && service(name, `-p 127.0.0.1:${port[name]}:5432 --tmpfs /data -e X=mysql ${name === 'testdb' ? 'postgres:17' : 'some/db:1'}`);\n  await Promise.all([database('testdb'), program('page', { needs: database('db'), run: 'node -e 0', url: 'http://127.0.0.1:' + port.page })]);\n  say('x');\n};");
  await tool('remote', ['run', 'node -v']); writeJson(work + '/runs/app.json', { pid: process.pid, owner: topOf(dir), commit: 'older', kind: 'run', app: true, code, first: true }); t.after(() => fs.rmSync(work + '/runs/app.json', { force: true }));
  const [check, prove] = await Promise.all([tool('check'), tool('prove', ['data', '--wide', 'late.js:3', '--with', '  return false;'])]);
  assert.match(check.out, /^check: passed[^]* 3 test\(s\) ran/); assert.match(prove.out, /late\.js:3-3 is proven/); assert.ok(!fs.existsSync(code + '/late.js.new') && fs.existsSync(work + '/code-2/late.js'));
  const did = docker(), made = did.filter((l) => l.startsWith('create ')); assert.ok(made.length === 2 && made.every((l) => /--name \S+-testdb-tests .*--tmpfs \/data .*postgres:17 -c fsync=off -c synchronous_commit=off -c full_page_writes=off$/.test(l)), did.join('\n')); assert.equal(did.filter((l) => /^rm -f -v \S+-testdb-tests$/.test(l)).length, 4, 'each before it starts and after its run');
  lateAfter(dir, 8); commit(dir, 'page.md', 'x\n'); fs.rmSync(work + '/runs/app.json'); await says(tool('check', ['--only', 'tests/late.test.js']), /check: passed/, 0);
  assert.equal(new Set(fs.readFileSync(seen, 'utf8').trim().split('\n')).size, 2, 'each run has its own');
});
test('a job waits for memory with one line while another one is at work, and starts anyway when it is alone or has waited long enough', async () => {
  const { dir, work, tool } = twoPcs(), room = { SANAD_ROOM: JSON.stringify({ there: { free: 3, load: 0 }, here: { free: 2, load: 0 } }) }, other = work + '/runs/other.json';
  await tool('remote', ['run', 'node -v']); writeJson(work + '/state/needs.json', { check: 5 });
  assert.doesNotMatch(await says(tool('check', [], room), /^check: passed/, 0), /waits/);
  lateAfter(dir, 8); writeJson(work + '/state/needs.json', { check: 5 }); writeJson(other, { pid: process.pid, owner: 'C:/another/task', kind: 'check', code: work + '/code-3', commit: 'x' });
  let over = false; const check = tool('check', [], room).finally(() => (over = true)); await until(() => over || fs.readdirSync(work + '/runs').some((f) => readJson(`${work}/runs/${f}`)?.waits), 30); assert.ok(!over); fs.unlinkSync(other);
  assert.equal((await says(check, /^check: waits on the second PC: 3\.0 GB of memory is free there, and this kind of job took 5\.0 GB last time\. It starts when another job ends\.\ncheck: runs there now\.\ncheck: passed/, 0)).match(/waits/g).length, 1);
  // A job that began a moment ago has not taken its memory yet, so there is less free than it seems.
  lateAfter(dir, 6); const much = { SANAD_ROOM: JSON.stringify({ there: { free: 9, load: 0 }, here: { free: 2, load: 0 } }) }; writeJson(other, { pid: process.pid, owner: 'C:/another/task', kind: 'check', code: work + '/code-3', commit: 'x', need: 5, began: Date.now() }); writeJson(work + '/state/needs.json', { check: 5 });
  const soon = tool('check', [], much); await until(() => fs.readdirSync(work + '/runs').some((f) => readJson(`${work}/runs/${f}`)?.waits), 60); fs.unlinkSync(other); await says(soon, /waits on the second PC: 4\.0 GB[^]*check: passed/, 0);
  // A command that builds takes its turn too, before anybody knows what it needs.
  writeJson(other, { pid: process.pid, owner: 'C:/another/task', kind: 'check', code: work + '/code-3', commit: 'x' }); const build = tool('remote', ['run', 'node -v && echo npm run build'], room); await until(() => fs.readdirSync(work + '/runs').some((f) => readJson(`${work}/runs/${f}`)?.waits), 60); fs.unlinkSync(other); await says(build, /waits on the second PC/, 0);
  // The other job never ends.
  lateAfter(dir, 7); writeJson(work + '/state/needs.json', { check: 5 }); writeJson(other, { pid: process.pid, owner: 'C:/another/task', kind: 'run', code: work + '/code-3', commit: 'x' });
  assert.doesNotMatch(await says(tool('check', [], { SANAD_ROOM: JSON.stringify({ there: { free: 3, load: 0, longest: -1 }, here: { free: 2, load: 0 } }) }), /check: passed/, 0), /waits/); fs.unlinkSync(other);
});
test('the next job there takes down the containers of an app whose session is over, never those of a living one, of another PC, or without our label', async () => {
  const { home, tool } = twoPcs(), here = `${os.hostname()}/${process.platform}`;
  write(home, 'running', JSON.stringify([`id1|x-db|postgres:17|999999@${here}`, `id2|X-Box|x-box|999999@${here}`, `id3|y-db|postgres:17|${process.pid}@${here}`, 'id4|z-db|postgres:17|999999@another-pc', `id6|w-db|postgres:17|999999@${os.hostname()}/other`, 'id5|mine|postgres:17|']));
  await says(tool('remote', ['run', 'node -v'], { FAKE_DOCKER: home, SANAD_DOCKER: JSON.stringify([process.execPath, path.join(root, 'tests/docker.mjs')]) }), /v\d+/, 0);
  const did = fs.readFileSync(home + '/docker.log', 'utf8'); assert.match(did, /^ps -a --filter label=sanad\.app /m); assert.deepEqual(did.match(/^(?:image )?rm .*/gm), ['rm -f -v id1 id2', 'image rm x-box']);
});
test('two jobs make their first copy at the same moment: the second one waits for that copy, and both run there', async () => {
  const { dir, work, tool } = twoPcs(), code = work + '/code', other = `${work}/runs/${process.pid}.json`, commit = sh(dir, 'rev-parse', 'HEAD');
  await tool('remote', ['run', 'node -v']); fs.rmSync(code, { recursive: true, maxRetries: 9 });
  // This test is the other job: its copy is half made.
  write(code, 'half.txt', ''); fs.writeFileSync(other, '');
  let over = false; const check = tool('check').finally(() => (over = true)), still = async () => { for (let i = 0; i < 15 && !over; i++) await new Promise((go) => setTimeout(go, 200)); return !over; };
  assert.ok(await still(), 'nobody knows yet where the other one works');
  writeJson(other, { pid: process.pid, owner: topOf(dir), commit, kind: 'prove', code, first: true });
  assert.ok(await still(), 'the copy is not ready');
  fs.rmSync(code, { recursive: true, maxRetries: 9 }); fs.unlinkSync(other);
  await says(check, /^check: passed[^]*on the second PC/, 0); assert.ok(fs.existsSync(code + '/late.js') && !fs.existsSync(work + '/code-2'));
});
test('check --only runs just these tests on the last commit, there or here, and does not count for a push', async () => {
  const { dir, tool } = twoPcs(), bug = LATE_TEST + "test('9.5 is not late', () => assert.equal(late(9.5), false));\n";
  const only = (file, ...more) => says(tool('check', ['--only', file], more[2]), ...more);
  write(dir, 'tests/bug.test.js', bug); await only('tests/bug.test.js', /commit first/);
  commit(dir, 'tests/bug.test.js', bug);
  const out = await only('tests/bug.test.js', /^check: FAILED[^]* 1 test\(s\) ran[^]*9\.5 is not late[^]*does not count for a push[^]*on the second PC/, 1); assert.doesNotMatch(out, /the 11th/);
  await only('tests/late.test.js', /this PC[^]*check: passed[^]* 2 test\(s\) ran/, 0, { FAKE_SLEEPS: 'second' });
  await only('late.js', /no test ran/, 1);
  assert.equal(openPoints(dir)[0].what, 'no check of exactly this code');
});
const SERVE = "import http from 'node:http';\nimport fs from 'node:fs';\nhttp.createServer((q, s) => s.end([process.pid, process.env.BASE, fs.readFileSync('late.js')].join(' '))).listen(process.env.PORT, '127.0.0.1');\n";
const START = `// ports: page server
export default async ({ port, service, program, tests, say }) => {
  const env = { PORT: port.server }, needs = service('db', '-p 127.0.0.1:1:1 some/db:1').then(() => (env.BASE = '/api/v1'));
  tests({ TRY_TEST_DB: 'a "quoted" value' });
  const url = (n) => 'http://127.0.0.1:' + n;
  await program('server', { files: /^api\\//, needs, run: 'node api/serve.mjs', env, url: url(port.server) });
  await program('page', { run: 'node web.mjs', env: { PORT: port.page }, url: url(port.page) });
  await service('box', '-p 127.0.0.1:2:2', { build: '--target run box', files: /^box\\//, copy: { '/try/boot.py': 'pass' }, run: 'python /try/boot.py', env: { KEY: 'hidden' } });
  say(url(port.page) + ' ' + url(port.server));
};`;
/**
 * A stand-in for playwright-core: no Chrome. Its page asks for one address, as text, and goes only where the arguments of the real
 * browser let it go.
 */
const BROWSER = `let open;
const newPage = async ({ baseURL, httpCredentials: login }) => { const hear = [], tell = (name, it) => hear.forEach(([its, f]) => its === name && f(it)); let seen, at = 'about:blank'; return { setDefaultTimeout() {}, setDefaultNavigationTimeout() {}, screenshot: async () => {}, close: async () => {}, url: () => at, on: (name, f) => hear.push([name, f]),
  send: async (to) => { const r = await fetch(new URL(to, baseURL.replace('localhost', '127.0.0.1')), { method: 'POST' }); tell('response', { url: () => to, status: () => r.status, request: () => ({ method: () => 'POST', isNavigationRequest: () => false, resourceType: () => 'fetch' }) }); if (!r.ok) throw new Error('refused'); },
  evaluate: async (f) => { globalThis.document = seen; return f(); },
  goto: async (to) => { const url = new URL(to, baseURL); tell('request', { url: () => url.href }); if (!open(url.hostname)) throw new Error('no such host'); if (url.hostname !== 'localhost') return; // it would go out, and no test does
    const r = await fetch(url.href.replace('localhost', '127.0.0.1'), { headers: login ? { authorization: 'Basic ' + btoa(login.username + ':' + login.password) } : {} });
    at = r.url.replace('127.0.0.1', 'localhost');
    seen = { contentType: r.headers.get('content-type'), body: { innerText: (await r.text()).replace(/<[^>]*>/g, ' ') } };
    tell('console', { type: () => 'error', text: () => 'heard', location: () => ({ url: url + '?key=1' }) }); if (url.pathname === '/lost') throw new Error('no such page'); return { status: () => r.status }; } }; };
export const chromium = { launch: async ({ channel, args }) => { if (process.env.NO_BROWSER || channel === 'chrome') throw new Error('not here');
  const [all, ...but] = args.find((a) => a.startsWith('--host-resolver-rules=')).split('=')[1].split(', '); open = (host) => all !== 'MAP * ^NOTFOUND' || but.includes('EXCLUDE ' + host);
  return { newPage, close: async () => {} }; } };`;
let inPlace = false;
const putBrowser = (dir) => { if (!inPlace) write(path.dirname(stateDir(dir)), 'browser/node_modules/playwright-core/index.mjs', BROWSER); inPlace = true; };
test('a link is printed only for a page that really opened, a docs page too, and the browser reaches only this PC', async (t) => {
  let refusals = 2;
  const PAGES = { '/in': 'Sign in', '/loans': 'Library Loans of today', '/admin': 'Library All loans', '/denied': 'Library You may not see this', '/hello': 'Library\nقروض اليوم\nكل الكتب', '/docs': '<h1>Loans API</h1> one two three four five six seven eight nine ten', '/empty': '<div id="app"></div>' };
  const site = http.createServer((q, s) => { s.setHeader('connection', 'close'); if (q.url === '/moved') return s.writeHead(302, { location: '/loans' }).end(); if (q.method === 'POST') return s.writeHead(refusals-- > 0 ? 403 : 200).end(); s.writeHead(!PAGES[q.url] ? 404 : q.url === '/docs' && !q.headers.authorization ? 401 : 200, { 'content-type': 'text/html' }); s.end(PAGES[q.url] ?? 'Library gone'); });
  await new Promise((go) => site.listen(0, '127.0.0.1', go)); t.after(() => site.close());
  const { port } = site.address(), login = { username: 'admin', password: 'try' };
  /** `app wait` beside an app that runs and names these ports and this docs page. */
  const wait = async (ports, docs, wanted, signIn, more = {}) => {
    const dir = newRepo(), args = more.pages ?? []; putBrowser(dir); write(stateDir(dir), 'start.mjs', '// it runs already\n'); if (signIn) write(stateDir(dir), 'signin.mjs', signIn);
    writeJson(appFile(dir), { pid: process.pid, commit: sh(dir, 'rev-parse', 'HEAD'), said: ['ports: ' + JSON.stringify(ports), ...(docs ? ['docs: ' + JSON.stringify(docs)] : [])] });
    const out = await says(run('scripts/remote.mjs', ['app', 'wait', ...args], { cwd: dir }), wanted, more.code ?? 0), kept = readJson(openedFile(dir)); assert.equal(/^Open: /m.test(out), !!kept, out);
    if (more.again) { await says(run('scripts/remote.mjs', ['app', 'wait'], { cwd: dir }), /No link: name the pages/, 0); assert.deepEqual(readJson(openedFile(dir)), kept, 'only a question whether the app is up'); }
    return kept && { ...kept, tree: kept.tree === treeOf(dir), pages: kept.pages.map((it) => Object.values(it).join(' ')) };
  };
  const link = (at) => `http://localhost:${port}${at}`, opens = (at) => new RegExp(`^Open: ${link(at)} as admin$`, 'm');
  const out = "'https://team.example.com/api'", roles = `const go = async (page) => { await page.goto('/in'); await page.goto(${out}).then(() => { throw new Error('it went out'); }, () => {}); };\nexport default { student: go, teacher: go };`, late = "export default { student: async (page) => { await page.goto('/in'); await page.send('/login'); } };";
  const student = (at, words) => ({ pages: ['student', at, words], code: 1 }), refused = (at, why) => new RegExp(`^No link: ${at} as student: ${why}`, 'm');
  assert.deepEqual(await Promise.all([
    wait({ page: port }, null, /^browser: blocked, because it is not on this PC: team\.example\.com$[^]*as student, teacher works[^]*^Open: \S+\/loans as student, after the sign-in at \S+\/in\nOpen: \S+\/admin as teacher, after[^]*\nOpen: \S+\/in$/m, roles, { pages: ['Student', '/loans', 'loans of TODAY', 'teacher', '/admin', 'All loans', '-', '/in', 'Sign in'] }),
    wait({ page: port }, null, /^Open: \S+\/loans as student/m, late, { pages: ['student', 'C:/x/Git/loans', 'Loans of today'], again: true }),
    wait({ page: port }, null, /The sign-in as student, teacher works[^]*No link: name the pages that changed: app wait <role> <path>/, roles),
    wait({ page: port }, null, /\/hello speaks another language than "Loans of today"\. Only this page says: قروض اليوم \| كل الكتب\n[^]*^Open: \S+\/hello as student/m, roles, { pages: ['student', '/hello', 'Loans of today'] }),
    wait({ page: port }, null, refused('/denied', 'the words "Loans of today" are not on it\\. It says: library you may not see this'), roles, student('/denied', 'Loans of today')),
    wait({ page: port }, null, refused('/gone', 'it answers 404[^]*in as student works'), roles, student('/gone', 'Loans')),
    wait({ page: port }, null, refused('/empty', 'the words "Loans" are not on it\\. It is empty'), roles, student('/empty', 'Loans')),
    wait({ page: port }, null, refused('/moved', 'it leads to /loans'), roles, student('/moved', 'Loans of today')),
    wait({ page: port }, null, refused('/loans', 'the words "Library" stand on a page that does not exist too, [^\n]*Only this page says: Library Loans of today'), roles, student('/loans', 'Library')),
    wait({ server: port }, { at: port + '/docs', ...login }, opens('/docs')),
    wait({ server: port }, { at: port + '/docs' }, /No link: port \d+\/docs: it answers 401\./),
    wait({ server: port }, { at: port + '/empty' }, /No link: port \d+\/empty: it shows nothing that a person can read\./),
    wait({ server: port }, null, /No link: the start file names no page and no docs page/),
  ]), [{ tree: true, links: ['/loans', '/admin', '/in'].map(link), accounts: ['student', 'teacher'], pages: [`student ${link('/loans')} ${link('/in')}`, `teacher ${link('/admin')} ${link('/in')}`, ` ${link('/in')} `] },
    { tree: true, links: [link('/loans')], accounts: ['student'], pages: [`student ${link('/loans')} ${link('/in')}`] }, null, { tree: true, links: [link('/hello')], accounts: ['student'], pages: [`student ${link('/hello')} ${link('/in')}`] }, null, null, null, null, null,
    { tree: true, links: [link('/docs')], accounts: ['admin'], pages: [`admin ${link('/docs')} `] }, null, null, null]);
});
for (const where of ['there', 'here']) test(`one start file starts the app ${where}; a new commit starts only the server again, only when its files changed, no tests`, async (t) => {
  const { dir, work, env, tool, home } = twoPcs({ 'box/main.py': '1\n', 'api/serve.mjs': SERVE, 'web.mjs': SERVE, 'tests/db.test.js': LATE_TEST + "test('db', () => assert.equal(process.env.TRY_TEST_DB, 'a \"quoted\" value'));\n" });
  if (where === 'here') sh(dir, 'config', '--unset', 'sanad.remoteHost');
  const start = path.join(stateDir(dir), 'start.mjs'), docker = fakeDocker(home, env);
  let r = await tool('remote', ['app']); assert.equal(r.code, 2); assert.ok(r.out.includes(start), r.out);
  write(path.dirname(start), 'start.mjs', "export default async ({ service, program }) => {\n  await service('db', 'some/db:1');\n  await program('server', { needs: Promise.reject(new Error('no tables')), build: 'node -e 0', run: 'node -e 0' });\n};");
  await says(tool('remote', ['app']), /^app: no tables$/m, 1); assert.match(docker().filter((it) => !it.startsWith('wait')).at(-1), /^rm -f -v \S+-db$/, 'nothing is left behind'); // a slow PC notes the wait last
  write(path.dirname(start), 'start.mjs', START);
  const app = spawn(process.execPath, [path.join(root, 'scripts/remote.mjs'), 'app'], { cwd: dir, env: { ...process.env, ...env }, windowsHide: true }); t.after(() => app.kill('SIGKILL'));
  const signIn = (at) => write(path.dirname(start), 'signin.mjs', `export default { member: (page) => page.goto('${at}') };`), waits = (...wanted) => says(tool('remote', ['app', 'wait'], wanted[2]), ...wanted);
  putBrowser(dir);
  if (where === 'there') {
    await waits(/app: it runs[^]*write .*signin\.mjs, then run this again/, 2);
    signIn('/lost'); await waits(/browser: no such page\nThe page then: .*stopped-\w+\.png\nheard port \d+\/lost\s*$/, 1);
    await waits(/no Chrome or Edge starts here\. Go on with requests only/, 0, { NO_BROWSER: '1' });
  }
  signIn('/');
  let urls;
  const now = async () => { r = await tool('remote', ['app', 'wait']); assert.equal(r.code, 0, r.out); assert.match(r.out, /The sign-in as member works\. For an example on a page: import .*browser\.mjs'\nNo link: name the pages that changed/); const at = JSON.parse(/^ports: (.*)/m.exec(r.out)[1]); urls = [at.page, at.server].map((n) => 'http://127.0.0.1:' + n); return Promise.all(urls.map(async (u) => (await fetch(u)).text())); };
  const pid = (text) => text.split(' ')[0], [page, server] = await now(); assert.match(server, /^\d+ \/api\/v1 /);
  lateAfter(dir, 8);
  let next = await now(); assert.match(next[0], /d > 8/); assert.deepEqual(next.map(pid), [page, server].map(pid), 'nothing was started again');
  commit(dir, 'api/A.Tests/a.js', ''); assert.equal(pid((await now())[1]), pid(server)); commit(dir, 'api/more.js', '1;\n');
  next = await now(); assert.equal(pid(next[0]), pid(page)); assert.notEqual(pid(next[1]), pid(server));
  await says(tool('check'), /3 test\(s\) ran/, 0);
  const box = () => docker().filter((l) => /box/.test(l) && !/^wait/.test(l)).map((l) => l.replace(/[\w.-]+-box/g, 'BOX').replace(/sanad\.app=\d+@\S+/, 'OURS')),
    once = ['rm -f -v BOX', 'image rm BOX', 'build -q -t BOX --target run -', 'create --name BOX --label OURS -e KEY -p 127.0.0.1:2:2 BOX python /try/boot.py', 'cp - BOX:/', 'start BOX'];
  assert.deepEqual(box(), once, 'built from the commit, with its files, and no value in a command');
  commit(dir, 'box/main.py', '2\n'); await now();
  assert.deepEqual(box(), [...once, ...once], 'a commit that changes its files starts it again');
  assert.equal(docker().filter((l) => /^create --name \S+-db --label \S+ -p /.test(l)).length, 1, 'the other services stay up');
  app.kill('SIGKILL');
  for (const u of urls) assert.ok(await until(async () => !(await answers(Number(u.split(':')[2])))), 'it ends with its command');
  assert.ok(await until(() => /^rm -f -v \S+-db \S+-box\nimage rm \S+-box$/.test(docker().slice(-2).join('\n'))), 'all it made goes');
  if (where === 'there') assert.match(fs.readFileSync(home + '/ssh.log', 'utf8'), /"127\.0\.0\.1:(\d+):127\.0\.0\.1:\1"/, 'only this PC can open it');
  if (where === 'there') assert.ok(await until(() => !fs.readdirSync(work + '/runs').some((f) => f.endsWith('.json'))));
});
test('what the app needs comes from its start file, never from the files that changed, and what runs in a container needs only Docker', () => {
  const needs = (command, start) => { const it = needsOf(command, start); return { net: it.net, docker: it.docker, python: it.python('api'), node: it.node('web') }; },
    none = { net: false, docker: false, python: false, node: false };
  assert.deepEqual(needs('docker compose run api python -m app'), { ...none, docker: true });
  assert.deepEqual(needs('cd api && uv run pytest'), { ...none, python: true });
  assert.deepEqual(needs('x', "service('api', '-p 1:1', { build: 'api', run: 'python main.py' }); program('page', { cwd: 'web', run: 'npx vite' })"), { ...none, docker: true, node: true });
  assert.deepEqual(needs('x', "program('api', { cwd: 'api', run: 'dotnet run' })"), { ...none, net: true });
});
test('the wait for the app follows a commit that comes meanwhile', async () => {
  const dir = newRepo(), app = { pid: process.pid, said: ['http://127.0.0.1:1'] }; writeJson(appFile(dir), { ...app, commit: 'old' });
  const waits = run('scripts/app.mjs', ['wait'], { cwd: dir }); await new Promise((go) => setTimeout(go, 1500));
  lateAfter(dir, 9); writeJson(appFile(dir), { ...app, commit: sh(dir, 'rev-parse', 'HEAD') });
  await says(waits, /^app: it runs on \w{8}\nhttp:/, 0);
});
test('Docker is needed here and is off: one line, and nothing starts it', async () => {
  const dir = newRepo(), off = { SANAD_DOCKER: '["node","-e","process.exit(1)"]' };
  write(stateDir(dir), 'start.mjs', "export default ({ service }) => service('db', 'some/db:1');");
  await says(run('scripts/remote.mjs', ['app'], { cwd: dir, env: off }), /^remote: Docker is off on this PC\. Only the developer starts it: .*ask them in one line\s*$/, 2);
});
test('the app stops by itself, with its services, when its commit is pushed, or two hours after the last commit or `app wait`', async () => {
  const { dir, env, tool, home } = twoPcs(), docker = fakeDocker(home, env), state = stateDir(dir), about = path.join(state, `app-${path.basename(dir)}.json`);
  sh(dir, 'config', '--unset', 'sanad.remoteHost');
  write(state, 'start.mjs', "export default ({ service }) => service('db', 'some/db:1');");
  const app = tool('remote', ['app']), used = (hours) => fs.utimesSync(about, new Date(), new Date(Date.now() - hours * 3_600_000)), fresh = () => Date.now() - fs.statSync(about).mtimeMs < 60_000;
  const wait = () => says(tool('remote', ['app', 'wait']), /it runs/, 0);
  await wait(); used(1.9); await wait(); assert.ok(fresh(), 'app wait begins the two hours again');
  used(1.9); lateAfter(dir, 7); assert.ok(await until(fresh), 'a commit too');
  used(2.1); await says(app, /^app: stopped by itself, two hours after .*$/m, 0); assert.match(docker().at(-1), /^rm -f -v \S+-db$/);
  const next = tool('remote', ['app']); await wait(); sh(dir, 'push', '-q', '-u', 'origin', 'HEAD'); await says(next, /^app: stops, because its commit is pushed$/m, 0); assert.match(docker().at(-1), /^rm -f -v \S+-db$/);
});
test('app fill puts data into the running app, never into the database of the tests or another one, and it comes back when the app starts again; the app ends with its session', async (t) => {
  const { dir, home, env, tool } = twoPcs(), docker = fakeDocker(home, env), fills = home + '/fills.txt', state = stateDir(dir), session = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true }); t.after(() => session.kill());
  write(home, 'exec.mjs', `import fs from 'node:fs';\nconst a = process.argv.slice(2);\nif (a[0] === 'inspect') console.log(fs.existsSync(${JSON.stringify(home + '/foreign')}) ? '' : fs.readFileSync(${JSON.stringify(home + '/docker.log')}, 'utf8').match(/sanad\\.app=\\S+/g).at(-1).slice(10));\nif (a[0] !== 'exec') process.exit(0);\nconst text = fs.readFileSync(0, 'utf8');\nif (/gone/.test(text)) { console.error('no table gone'); process.exit(1); }\nfs.appendFileSync(${JSON.stringify(fills)}, [a[2].split('-').at(-1), a.at(-1), text.replaceAll('\\n', ' ')].join('|') + '\\n');`);
  env.SANAD_DOCKER = JSON.stringify([process.execPath, home + '/exec.mjs']);
  write(state, 'start.mjs', "// ports: db testdb\nexport default async ({ port, service, tests }) => {\n  tests({ TEST_DB: 'postgres://127.0.0.1:' + port.testdb + '/x' });\n  for (const name of ['db', 'testdb']) await service(name, `-p 127.0.0.1:${port[name]}:5432 -e POSTGRES_DB=loans postgres:17`);\n  await service('server', 'some/server:1', { files: /^api\\// });\n};");
  const text = (name, sql) => (write(home, name, sql), path.join(home, name)), fill = (wanted, code, ...args) => says(tool('remote', ['app', 'fill', ...args]), wanted, code), filled = () => (fs.existsSync(fills) ? fs.readFileSync(fills, 'utf8').trim().split('\n') : []).map((l) => l.split('|')), app = (more) => tool('remote', ['app'], more);
  const rows = text('rows.sql', 'INSERT INTO loans VALUES (11);'); await fill(/none runs for this task/, 1, rows);
  const first = app({ CLAUDE_PID: String(session.pid) }); await tool('remote', ['app', 'wait']); assert.ok(await until(async () => /it runs/.test((await tool('remote', ['app', 'wait'])).out), 60));
  await fill(/app: rows\.sql is in the running app, and comes back when it starts again/, 0, rows); await fill(/users\.sql is in/, 0, 'db', text('users.sql', 'INSERT INTO users VALUES (1);'), '--always');
  assert.deepEqual(filled().map(([service, , sql]) => [service, sql]), [['db', 'INSERT INTO loans VALUES (11);'], ['db', 'INSERT INTO users VALUES (1);']]); assert.match(filled()[0][1], / psql -X -q -1 [^]* -d "\$\{POSTGRES_DB:-\$\{POSTGRES_USER:-postgres\}\}"$/);
  await fill(/testdb is the database of the tests, and they make their own data\. These take data: db/, 1, 'testdb', rows); await fill(/db refused gone\.sql: no table gone/, 1, text('gone.sql', 'gone')); await fill(/this app has no service other/, 1, 'other', rows);
  write(home, 'foreign', ''); await fill(/db is not a container of this app/, 1, rows); fs.unlinkSync(home + '/foreign');
  for (const sql of ['\\c "host=10.0.0.1"', 'select 1;\n\\! curl x', 'select 1;\\c "host=10.0.0.1"', 'select 1\\! curl x', 'select 1 \\gx | curl x', '\\echo `curl x`', "COPY loans FROM PROGRAM 'curl x';", 'SELECT * FROM dblink(1);']) await fill(/can leave this database\. Only plain data goes in/, 1, text('far.sql', sql));
  assert.equal(filled().length, 2, 'nothing of them went in'); assert.deepEqual(['project', 'branch'].map((whose) => readJson(dataFile(dir, whose)).map((it) => it.name)), [['users.sql'], ['rows.sql']]);
  // Another service starts again: the data of the one that did not stays as it is.
  const made = () => docker().filter((l) => /^create --name \S+-server /.test(l)).length; for (const code of ['1;\n', '// why\n1;\n']) { commit(dir, 'api/x.js', code); await tool('remote', ['app', 'wait']); assert.equal(made(), 2, 'a comment starts nothing again'); } assert.equal(filled().length, 2, 'no row goes in twice');
  const row = (name, n) => text(name, `INSERT INTO loans VALUES (${n});`), kept = () => ['project', 'branch'].map((whose) => readJson(dataFile(dir, whose)).map((it) => /\((\d+)/.exec(it.text)[1]));
  await fill(/nothing is filled in: other data is kept as rows\.sql, from another folder[^\n]*--instead[^\n]*another name/, 2, row('other/rows.sql', 12)); assert.equal(filled().length, 2); await fill(/rows\.sql is in/, 0, row('other/rows.sql', 12), '--instead'); assert.deepEqual(kept(), [['1'], ['12']]);
  await fill(/rows\.sql is in/, 0, rows, '--instead'); for (const [name, n] of [['بيانات.sql', 21], ['حسابات.sql', 22]]) await fill(/\.sql is in/, 0, row(name, n)); assert.deepEqual(kept(), [['1'], ['11', '21', '22']]);
  await fill(/users\.sql is in/, 0, 'db', row('users.sql', 2)); await fill(/rows\.sql is in/, 0, rows, '--always'); assert.deepEqual(kept(), [['1', '11'], ['21', '22', '2']]);
  write(state, 'start.mjs', fs.readFileSync(state + '/start.mjs', 'utf8').replace('postgres:17', 'mysql:8'));
  const before = filled().length; session.kill(); await says(first, /answered: db \d+, testdb \d+, server \d+\n[^]*app: stops, because its session is over/, 0); assert.ok(await until(() => /^rm -f -v \S+-db \S+-testdb \S+-server$/.test(docker().at(-1)), 60), 'its containers go too');
  const again = spawn(process.execPath, [path.join(root, 'scripts/remote.mjs'), 'app'], { cwd: dir, env: { ...process.env, ...env }, windowsHide: true }); t.after(() => again.kill('SIGKILL'));
  assert.ok(await until(() => filled().length === before + 4, 60)); assert.deepEqual(filled().slice(before).map((it) => it[2].trim()), [2, 11, 21, 22].map((n) => `SET autocommit=0; INSERT INTO loans VALUES (${n}); COMMIT;`)); again.kill('SIGKILL'); assert.ok(await until(() => docker().filter((l) => /^rm -f -v \S+-db \S+-testdb \S+-server$/.test(l)).length === 2, 60));
});
test('a database with keep makes its first data once, until a migration changes', async () => {
  const { dir, home, env } = twoPcs(), docker = fakeDocker(home, env), state = stateDir(dir); sh(dir, 'config', '--unset', 'sanad.remoteHost'); fs.mkdirSync(home + '/volumes');
  write(home, 'tool.mjs', `import fs from 'node:fs';\nconst a = process.argv.slice(2), at = (v) => ${JSON.stringify(home)} + '/volumes/' + v, ready = a.find((it) => it.endsWith(':/sanad-ready'))?.split(':')[0];\nfs.appendFileSync(${JSON.stringify(home + '/docker.log')}, 'tool ' + a.join(' ') + '\\n');\nif (a[0] === 'inspect') console.log(/Labels/.test(a[2]) ? fs.readFileSync(${JSON.stringify(home + '/docker.log')}, 'utf8').match(/sanad\\.app=\\S+/g).at(-1).slice(10) : 'postgres:17');\nif (a[0] === 'run' && /touch/.test(a.at(-1))) fs.writeFileSync(at(ready), '');\nif (a[1] === 'inspect' && !fs.existsSync(at(a.at(-1)))) process.exit(1);`);
  env.SANAD_DOCKER = JSON.stringify([process.execPath, home + '/tool.mjs']); const item = (name, always) => ({ service: 'db', name, place: '/x', text: 'SELECT 1;', ...(always && { always }) });
  write(state, 'start.mjs', "// ports: db\nexport default ({ port, service }) => service('db', `-p 127.0.0.1:${port.db}:5432 --tmpfs /var/lib/postgresql/data:rw postgres:17`, { keep: true });"); writeJson(dataFile(dir, 'project'), [item('all.sql')]); writeJson(dataFile(dir, 'branch'), [item('mine.sql')]);
  const start = async () => { const app = spawn(process.execPath, [path.join(root, 'scripts/remote.mjs'), 'app'], { cwd: dir, env: { ...process.env, ...env }, windowsHide: true }); let out = ''; app.stdout.on('data', (d) => { out += d; }); const ran = await until(() => /mine\.sql is filled in again[^]*app: it runs/.test(out), 60); app.stdin.end(); app.kill(); assert.ok(ran, out); assert.ok(await until(() => readJson(appFile(dir))?.ending !== false, 60)); return out; };
  assert.match(await start(), /all\.sql is filled in again\n[^]*a ready copy of db is kept, and the next start takes it\n[^]*mine\.sql/); const did = docker().join('\n');
  assert.match(did, /^create .* -v \/var\/lib\/postgresql\/data postgres:17$/m); assert.match(did, /^tool stop -t 60 \S+-db\ntool inspect .*\ntool run --rm .* cp -a \/var\/lib\/postgresql\/data\/\. /m);
  const file = state + '/start.mjs', text = fs.readFileSync(file, 'utf8'); fs.writeFileSync(file, text.replace('keep: true', '')); assert.match(await start(), /Do now, once for this project: `keep: true` in the options of db/); fs.writeFileSync(file, text);
  const again = await start(); assert.match(again, /db starts from its ready copy/); assert.doesNotMatch(again, /all\.sql|a ready copy of db is kept/);
  commit(dir, 'migrations/2.sql', 'x'); assert.match(await start(), /all\.sql is filled in again\n[^]*a ready copy of db is kept/); assert.equal(fs.readdirSync(home + '/volumes').length, 2);
});
test('run without a second PC runs here, with its environment and its exit code', async () => {
  const dir = newRepo();
  await says(run('scripts/remote.mjs', ['run', 'node -e "console.log(process.env.A); process.exit(3)"'], { cwd: dir, env: { A: 'b c' } }), /^b c\s*$/, 3);
  await says(run('scripts/remote.mjs', ['run', 'two', 'words'], { cwd: dir }), /remote\.mjs run "<command>"/);
});
});
