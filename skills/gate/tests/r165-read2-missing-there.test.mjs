import './safe-env.mjs';
// 2026-12-22 (review of 1.6.5): which command goes to the second PC, and when may a run on this PC take the place of one that
// failed there?
//   - a whole path to a file named `--version` became the option `--version`, and passed;
//   - the word `process.env` in a failed assertion was read as the missing file `.env`, and nobody looked there;
//   - the command a spec keeps for this PC (`here`) was run in place of the check without being the same command, and a run
//     here on code that had changed since counted for the code that failed there.
// The second PC is a stand-in: Node under the name `ssh`, whose first word is this test's own script. No machine is asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { placeSpec } from '../scripts/evidence.mjs';
import { specFor } from '../scripts/specs.mjs';
import { missingThere, wordsThere } from '../../../scripts/remote/second-pc-run.mjs';
import { taskOf } from '../../../scripts/remote/task-folder.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';

const HOST = 'pc2', WINDOWS = process.platform === 'win32';
const evidence = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'evidence.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-missing-')));
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'locks');
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const ssh = path.join(root, WINDOWS ? 'ssh.exe' : 'ssh');
fs.copyFileSync(process.execPath, ssh);
if (!WINDOWS) fs.chmodSync(ssh, 0o755);
let n = 0;

function repository(files) {
  const repo = path.join(root, `repo${++n}`);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (more) => { for (const [f, text] of Object.entries(more)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); } };
  fs.mkdirSync(repo);
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  write(files); git('add', '-A'); git('commit', '-qm', 'base');
  return { repo, git, write };
}

// ---- the words of the command ----

test('[review of 1.6.5] a whole path to a file never becomes an option or a command there; every other path is short as before', () => {
  const { repo } = repository({ '--version': '1\n', '@list': '1\n', check: '1\n', 'test/a.test.mjs': '1\n', 'web/x.js': '1\n' });
  const words = (args, cwd = repo) => wordsThere({ executable: 'node', args }, repo, cwd).words;
  assert.deepEqual(words([path.join(repo, '--version')]), ['node', './--version']);
  assert.deepEqual(words([path.join(repo, '@list')]), ['node', './@list']);
  assert.deepEqual(words([path.join(repo, 'check')]), ['node', './check']);
  assert.deepEqual(words([`--import=${path.join(repo, 'check')}`]), ['node', '--import=./check']);
  // 2026-12-22 (third review of 1.6.5): every such path keeps its `./`: without it `--require` reads a package's name.
  assert.deepEqual(words(['--test', path.join(repo, 'test', 'a.test.mjs'), repo]), ['node', '--test', './test/a.test.mjs', '.']);
  assert.deepEqual(words([path.join(repo, 'check')], path.join(repo, 'web')), ['node', '../check']);
  assert.deepEqual(words(['--version']), ['node', '--version'], 'a word that is no whole path stays as it is');
});

// ---- what is certainly missing there ----

const ENV = 'SHOP_DB_URL=x\n';
const THERE = 'C:/r/App-sanad-x';
/** What missingThere says to a failed run's output. `file`: what the second PC answers about the env file. */
async function asked(log, { file = 'NOT-THERE\r\n', here, spec: more = {}, remote = { host: HOST, repo: THERE } } = {}) {
  const w = repository({ 'a.js': '1\n', '.gitignore': '.env\n' });
  w.write({ '.env': ENV });
  const stdout = path.join(root, `out${++n}.log`), stderr = path.join(root, `err${n}.log`), said = [], lines = [];
  fs.writeFileSync(stdout, log); fs.writeFileSync(stderr, '');
  const spec = { ...specFor({ words: ['node', 'a.js'], cwd: w.repo, top: w.repo, outputRoot: root, machine: { host: HOST, repo: THERE } }), ...(here ? { here } : {}), ...more };
  const answer = await missingThere(spec, { status: 'failed', nativeExitCode: 1, reason: null, remote, stdout, stderr },
    { asks: (s, line) => { lines.push(line); return { code: 0, out: file }; }, listens: async () => false, say: (l) => said.push(l) });
  return { answer, said, lines };
}
const NOT_SET = 'Error: SHOP_DB_URL is not set\n';

test('[review of 1.6.5] an env file counts as missing only when a line says so, no assertion failed, and a look there finds no file', async () => {
  const good = await asked(NOT_SET);
  assert.equal(good.answer, `.env is not on ${HOST} (an env file is never copied)`);
  assert.deepEqual(good.lines, ['if exist "C:\\r\\App-sanad-x\\.env" (echo THERE) else (echo NOT-THERE)'], 'the file is looked for there');
  assert.equal((await asked("Error: ENOENT: no such file or directory, open '.env'\n")).answer, good.answer);
  assert.equal((await asked("  > 12 | assert.equal(process.env.SHOP_DB_URL, 'x')\n" + NOT_SET)).answer, good.answer, 'a line quoted from the source is no failed assertion');

  const failing = await asked("AssertionError [ERR_ASSERTION]: process.env.NODE_ENV must be 'test'\n");
  assert.equal(failing.answer, '', 'process.env is no file');
  for (const log of ["AssertionError: expected 'x' to be 'y'\n" + NOT_SET, NOT_SET + 'Expected: 3\nReceived: 4\n']) {
    const r = await asked(log);
    assert.equal(r.answer, '', 'a test that failed an assertion stays failed');
    assert.equal(r.said.length, 1, r.said.join('\n'));
    assert.match(r.said[0], /^SECOND PC: the failure on pc2 stays the result\. .*make it available on pc2, or say "not on pc2", and run the check again$/);
  }
  for (const file of ['THERE\r\n', '', 'NOT-THERE\r\nTHERE\r\n']) assert.equal((await asked(NOT_SET, { file })).answer, '', `the look said ${JSON.stringify(file)}`);
  assert.equal((await asked(NOT_SET, { remote: { host: HOST } })).answer, '', 'no folder there to look in');
  const named = await asked('connected with SHOP_DB_URL\nTypeError: x is not a function\n');
  assert.equal(named.answer, '', 'its name alone says nothing');
  assert.equal(named.said.length, 1);
});

test('[review of 1.6.5] a failure there is never answered by a run here of another command', async () => {
  for (const here of [{ executable: 'node', args: ['-e', '0'] }, { executable: 'node', args: ['b.js'] }, { executable: 'dotnet', args: ['a.js'] }, { executable: 'node', args: ['a.js', '--x'] }]) {
    const r = await asked(NOT_SET, { here });
    assert.equal(r.answer, '', JSON.stringify(here));
    assert.match(r.said.join('\n'), /the command this check keeps for this PC is not the same one/);
  }
});

// ---- whole runs of the evidence helper ----

// The machine: the tree look answers for real from a second folder; `netstat` answers with no such port, and first does what
// R165_AT_LOOK says (a change of the code here while the second PC is asked); the check itself prints R165_SAYS and fails.
const MACHINE = `const fs = require('node:fs'), line = process.argv.at(-1);
if (line.includes('git rev-parse HEAD^^{tree}')) { process.stdout.write(process.env.R165_TREE + '\\n'); process.exit(0); }
if (line.startsWith('netstat')) { if (process.env.R165_AT_LOOK) fs.writeFileSync(process.env.R165_AT_LOOK, 'export const value = 2;\\n'); process.stdout.write('  TCP    0.0.0.0:135    0.0.0.0:0    LISTENING    4\\r\\n'); process.exit(0); }
if (/&& node check\\.cjs$/.test(line)) { console.log(process.env.R165_SAYS); process.exit(1); }
process.exit(1);`;
function task() {
  // Fails there (the stand-in never runs it); passes here.
  const w = repository({ 'app.js': 'export const value = 1;\n', 'check.cjs': "console.log('ran on this PC');\n" });
  w.git('config', 'sanad.remoteHost', HOST); w.git('config', 'sanad.remoteRepo', 'C:/r/App');
  askSecondPc(w.repo, { state: process.env.SANAD_STATE_DIR });
  return w;
}
function helper(w, here, env) {
  const line = `cd /d ${taskOf(w.repo).folder.replace(/\//g, '\\')} && node check.cjs`, file = path.join(root, `spec${++n}.json`);
  fs.writeFileSync(file, JSON.stringify({ executable: ssh, args: ['-e', MACHINE, HOST, line], cwd: w.repo, outputRoot: path.join(root, 'out'), timeoutMs: 120000, here }));
  const own = { ...process.env, NODE_TEST_CONTEXT: 'child-v8', SANAD_TEST_LOAD_HERE: '0', SANAD_TEST_LOAD_THERE: '5', R165_TREE: w.git('rev-parse', 'HEAD^{tree}'), ...env };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [evidence, '--spec', file], { env: own, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out, receipt: JSON.parse(/^CHECK_COMPLETED (.*)$/m.exec(out)?.[1] || 'null') }));
  });
}
const listening = () => new Promise((resolve) => { const s = net.createServer((c) => c.destroy()); s.listen(0, '127.0.0.1', () => resolve(s)); });

test('[review of 1.6.5] a run here counts only as the same check on the same code; then it takes the place of the failure there', async () => {
  const service = await listening(), says = `Error: connect ECONNREFUSED 127.0.0.1:${service.address().port}`;
  try {
    const same = (w) => ({ executable: process.execPath, args: ['check.cjs'], cwd: w.repo });
    const good = task(), ok = await helper(good, same(good), { R165_SAYS: says });
    assert.equal(ok.code, 0, ok.out);
    assert.match(ok.out, /^HERE: this check failed on the second PC and runs again on this PC — the service on port \d+ answers on this PC and is not running on pc2$/m);

    const other = task(), unlike = await helper(other, { executable: process.execPath, args: ['-e', '0'], cwd: other.repo }, { R165_SAYS: says });
    assert.equal(unlike.receipt?.status, 'failed', `another command passed for the check:\n${unlike.out}`);
    assert.notEqual(unlike.code, 0);
    assert.doesNotMatch(unlike.out, /^HERE:/m);

    const moved = task(), changed = await helper(moved, same(moved), { R165_SAYS: says, R165_AT_LOOK: path.join(moved.repo, 'app.js') });
    assert.equal(fs.readFileSync(path.join(moved.repo, 'app.js'), 'utf8'), 'export const value = 2;\n', 'the code here changed before the run here');
    assert.equal(changed.receipt?.status, 'failed', `a run on other code passed for this one:\n${changed.out}`);
    assert.equal(changed.receipt.remote?.host, HOST, 'the failure there is the result');
    assert.match(changed.out, /^SECOND PC: the code here changed after the run there/m);
  } finally { service.close(); }
});

test('[review of 1.6.5] a second PC that does not answer sends only the same check to this PC', async () => {
  const w = task(), line = `cd /d ${taskOf(w.repo).folder} && "node" check.cjs`;
  const placed = async (here) => {
    let only = null;
    const input = { executable: ssh, args: [HOST, line], cwd: w.repo, outputRoot: path.join(root, 'out'), here };
    await placeSpec(input, { place: async (o) => { only = o.onlyThere; return { where: 'there', line: 'x' }; } });
    return only;
  };
  assert.equal(await placed({ executable: process.execPath, args: ['check.cjs'], cwd: w.repo }), false, 'the same check, with other slashes and quotes');
  assert.equal(await placed({ executable: process.execPath, args: ['-e', '0'], cwd: w.repo }), true, 'another command never runs here in its place');
  const down = await helper(w, { executable: process.execPath, args: ['-e', '0'], cwd: w.repo }, { SANAD_TEST_LOAD_THERE: 'none', R165_SAYS: 'x' });
  assert.notEqual(down.receipt?.status, 'passed', down.out);
});
