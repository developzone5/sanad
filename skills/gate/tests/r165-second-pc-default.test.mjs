import './safe-env.mjs';
// 2026-12-22 (owner, 1.6.5): "The second PC must be used automatically for heavy work in every repository, including this one.
// ... When the second PC is set up and reachable, and the repository has no clone there, Sanad creates it once: a new
// folder, filled through a git bundle, then sanad.remoteRepo is set in this repository's local git config. ... The owner's own
// session without a task also uses it ... Bot sessions and unknown sessions keep today's rules. Copy no login, token,
// credential or env file. Write the machine's address nowhere. ... If the setup fails or the PC is off, run here and say why in
// one line. The owner can still turn it off with his own words. No test may touch the real second PC."
//
// No real machine can be reached: the host's name ends in .invalid (no such name exists), git reads only the test's own
// config, the state folder is the test's, and the PATH of the setup holds a stand-in ssh and scp that run the command lines
// in a local folder with cmd.exe, as the second PC does. Those end-to-end tests run on Windows; the rules everywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const top = path.join(here, '..', '..', '..');
const remote = path.join(top, 'scripts', 'remote');
const WINDOWS = process.platform === 'win32';
const HOST = 'second-pc-test.invalid';
const ADDRESS = 'second-pc-address.invalid';
for (const k of ['ORCA_BOT_TOOLS_TOKEN', 'ORCA_AGENT_SESSION_ID', 'ORCA_TERMINAL_HANDLE', 'ORCA_USER_DATA_PATH', 'SANAD_TEST_SECOND_PC']) delete process.env[k];
process.env.CLAUDE_CODE_SESSION_ID = '';
// A tool this version does not have yet answers nothing, so a test fails on its own line, not on an import.
const load = async (name) => { try { return await import(pathToFileURL(path.join(remote, name)).href); } catch { return {}; } };
const pc = await load('second-pc.mjs'), setup = await load('second-pc-setup.mjs'), runs = await load('second-pc-run.mjs'), folder = await load('task-folder.mjs');
const call = (lib, name, ...args) => (typeof lib[name] === 'function' ? lib[name](...args) : undefined);

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-second-pc-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const projects = path.join(root, 'projects');
process.env.SANAD_PROJECTS_DIR = projects;
process.env.SANAD_CODEX_DIR = path.join(root, 'codex');
let n = 0;
const write = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
/** A repository with one commit, the second PC saved, no task. */
function repository({ files = { 'app.js': 'export const a = 1;\n' }, clone = '', host = HOST, name = 'repo' } = {}) {
  const repo = path.join(root, 'case-' + (++n), name);
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'work'); git('config', 'core.autocrlf', 'false');
  write(repo, files);
  git('add', '-A'); git('commit', '-qm', 'base');
  git('config', 'sanad.remoteHost', host);
  if (clone) git('config', 'sanad.remoteRepo', clone);
  return { repo, git };
}
const config = (w, key) => { try { return w.git('config', '--local', '--get', key); } catch { return ''; } };

// ---- the rule ----

test('[1.6.5 O] the owner\'s own session with no task uses the second PC; a bot\'s, an unknown one and a broken task record keep the old answer', () => {
  const w = repository({ clone: 'C:/r/App' });
  const on = pc.secondPc(w.repo);
  assert.deepEqual([on.on, on.by, on.project], [true, 'default', 'C:/r/App']);
  assert.equal(pc.taskThere(w.repo)?.folder, on.folder, 'the tools bind their runs to its folder there');
  assert.equal(pc.secondPc(w.repo, { env: { ...process.env, ORCA_BOT_TOOLS_TOKEN: 'x' } }).why, 'no-task', 'a bot session');
  assert.equal(pc.secondPc(w.repo, { env: { ...process.env, ORCA_AGENT_SESSION_ID: 's', ORCA_TERMINAL_HANDLE: 'structworker_1', ORCA_USER_DATA_PATH: path.join(root, 'no-such-data') } }).on, false, 'a session that may be a bot\'s');
  // A task record that cannot be read is not "no task".
  const b = repository({ clone: 'C:/r/App' });
  const { notes } = askSecondPc(b.repo, { state: process.env.SANAD_STATE_DIR, notes: path.join(root, 'notes-broken'), asked: false });
  fs.writeFileSync(path.join(notes, 'task.json'), '{ broken');
  assert.deepEqual([pc.secondPc(b.repo).on, pc.secondPc(b.repo).why], [false, 'no-task']);
  assert.equal(pc.secondPc(repository().repo).why, 'no-clone', 'with no clone there: the setup\'s case, not "no task"');
});

const slug = (p) => path.resolve(p).replace(/[^A-Za-z0-9]/g, '-');
const typed = (text, at) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: new Date(at).toISOString(), origin: { kind: 'human' } });
const said = (text, at) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, timestamp: new Date(at).toISOString() });
function sessionLog(repo, id, rows) {
  const dir = path.join(projects, slug(repo));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, id + '.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
async function inSession(id, run) {
  process.env.CLAUDE_CODE_SESSION_ID = id;
  try { return await run(); } finally { process.env.CLAUDE_CODE_SESSION_ID = ''; }
}

test('[1.6.5 O] "not on the second PC" typed in a session with no task turns it off for that session, also for its later task; only the owner\'s own words count', async () => {
  const w = repository({ clone: 'C:/r/App' });
  const words = 'Not on the second PC.', at = Date.now() - 60000;
  await inSession('model-said', async () => {
    sessionLog(w.repo, 'model-said', [typed('Fix the page.', at), said(words, at + 1000)]);
    const r = await pc.recordAsk(w.repo, { words });
    assert.deepEqual([r.ok, r.code], [false, 2], r.line);
    assert.equal(pc.secondPc(w.repo).on, true, 'the model\'s own text turns nothing off');
  });
  await inSession('owner-said', async () => {
    sessionLog(w.repo, 'owner-said', [typed(words, at)]);
    const r = await pc.recordAsk(w.repo, { words });
    assert.equal(r.line, `MODE: one PC — the owner said not on ${HOST} for this session; everything runs here`);
    const off = pc.secondPc(w.repo);
    assert.deepEqual([off.on, off.why], [false, 'session-off']);
    assert.match(pc.noRemoteLine(off), /^NO-REMOTE: the owner said not to use it in this session; run on this PC\.$/);
    // Any later repository of the session too, and a task with no words of its own; a task's own ask wins.
    const later = repository({ clone: 'C:/r/Other' });
    const { notes } = askSecondPc(later.repo, { state: process.env.SANAD_STATE_DIR, notes: path.join(root, 'notes-later'), asked: false });
    assert.equal(pc.secondPc(later.repo).why, 'session-off');
    askSecondPc(later.repo, { state: process.env.SANAD_STATE_DIR, notes });
    assert.equal(pc.secondPc(later.repo).on, true);
  });
  await inSession('another', async () => assert.equal(pc.secondPc(w.repo).on, true, 'another session is not turned off'));
  await inSession('owner-said', async () => {
    const ask = 'Use the second PC again.';
    sessionLog(w.repo, 'owner-said', [typed(words, at), typed(ask, at + 5000)]);
    const r = await pc.recordAsk(w.repo, { words: ask });
    assert.equal(r.ok, true, r.line);
    assert.equal(pc.secondPc(w.repo).on, true, 'his newer words turn it on again');
  });
});

test('[1.6.5 O] the words of a bot\'s session with no task are still refused', async () => {
  const w = repository({ clone: 'C:/r/App' });
  const r = await pc.recordAsk(w.repo, { words: 'Not on the second PC.', env: { ...process.env, ORCA_BOT_TOOLS_TOKEN: 'x' } });
  assert.equal(r.ok, false);
  const s = pc.secondPc(w.repo, { env: { ...process.env, ORCA_BOT_TOOLS_TOKEN: 'x' } });
  assert.deepEqual([s.on, s.why], [false, 'no-task']);
  assert.equal(pc.secondPc(w.repo).by, 'default', 'and nothing was saved for the owner\'s session');
});

// ---- what is never sent ----

test('[1.6.5 O] a repository with a credential or env file, submodules, LFS files, a cut history or packages with no lock file is not sent, and the reason is named', () => {
  const why = (w, o) => call(setup, 'notSent', w.repo, o);
  assert.equal(why(repository()), '');
  assert.equal(why(repository({ files: { 'a.js': '1\n', '.gitignore': '.env\n', '.env.example': 'A=\n' } })), '');
  assert.match(why(repository({ files: { 'a.js': '1\n', 'api/.env.local': 'A=1\n' } })), /^api\/\.env\.local is a credential or env file/);
  assert.match(why(repository({ files: { 'keys/id_rsa': 'x\n' } })), /^keys\/id_rsa is a credential/);
  const untracked = repository();
  write(untracked.repo, { 'site.pfx': 'x' });
  assert.match(why(untracked), /^site\.pfx is a credential/, 'a new file git does not ignore would go with a sync');
  const ignored = repository({ files: { 'a.js': '1\n', '.gitignore': '.env\n' } });
  write(ignored.repo, { '.env': 'SECRET=1\n' });
  assert.equal(why(ignored), '', 'an ignored one is never in a commit, so it never goes');
  const past = repository({ files: { 'a.js': '1\n', '.env': 'A=1\n' } });
  past.git('rm', '-q', '.env'); past.git('commit', '-qm', 'gone');
  assert.match(why(past), /^\.env is a credential or env file in the history/);
  // 2026-12-22 (second read of 1.6.5): no caller may leave a part of the history out any more; what passed is kept by the check
  // itself (r165-read2-what-is-sent.test.mjs).
  assert.match(why(past, { since: past.git('rev-parse', 'HEAD') }), /^\.env is a credential or env file in the history/);
  const sub = repository();
  sub.git('update-index', '--add', '--cacheinfo', `160000,${sub.git('rev-parse', 'HEAD')},lib`);
  assert.equal(why(sub), 'it has submodules');
  assert.equal(why(repository({ files: { '.gitattributes': '*.bin filter=lfs\n', 'a.bin': 'x' } })), 'it keeps files in Git LFS');
  const full = repository(); full.git('commit', '--allow-empty', '-qm', 'two');
  const cut = path.join(root, 'cut');
  execFileSync('git', ['clone', '-q', '--depth', '1', pathToFileURL(full.repo).href, cut], { windowsHide: true, stdio: 'ignore' });
  assert.match(call(setup, 'notSent', cut), /a shallow clone/);
  const empty = path.join(root, 'empty'); fs.mkdirSync(empty);
  execFileSync('git', ['init', '-q'], { cwd: empty, windowsHide: true });
  assert.match(call(setup, 'notSent', empty), /could not be read for certain/);
  const packages = JSON.stringify({ dependencies: { left: '1.0.0' } });
  assert.match(why(repository({ files: { 'package.json': packages } })), /^package\.json names packages and no lock file covers it/);
  for (const lock of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']) assert.equal(why(repository({ files: { 'package.json': packages, [lock]: '{}' } })), '', lock);
  assert.match(why(repository({ files: { 'requirements.txt': 'flask\n' } })), /^the packages of requirements\.txt have no install/);
});

// 2026-12-22 (second read of 1.6.5): the guard and the check of what is sent held two copies of the patterns, compared here. They
// stand in one file now, which both load, and neither holds a copy.
test('[1.6.5 O] the list of credential files is the commit guard\'s own', () => {
  const text = (...file) => fs.readFileSync(path.join(top, ...file), 'utf8'), copy = /\\\.env\(\\\.\|\$\)|keystore/;
  assert.match(text('hooks', 'lib', 'secret-patterns.cjs'), copy, 'control: the patterns are there');
  for (const file of [['hooks', 'precommit-guard.js'], ['scripts', 'remote', 'send-check.mjs']]) {
    assert.match(text(...file), /secret-patterns\.cjs/, file.at(-1));
    assert.doesNotMatch(text(...file), copy, file.at(-1));
  }
});

// 2026-12-22 (second read of 1.6.5): a new credential file went to a clone the owner made by hand. His rule stands for the
// files git tracked there before; a new one keeps the work here with every clone. A clone Sanad made has an id in its setting.
test('[1.6.5 O] a clone Sanad made is left alone the moment a credential file appears; a clone the owner made keeps its rule for the files it tracks', () => {
  const own = repository({ clone: 'C:/r/App', files: { 'a.js': '1\n', 'prod.p12': 'x' } });
  assert.equal(pc.secondPc(own.repo).on, true, 'the owner\'s own clone, a tracked file');
  write(own.repo, { 'new.p12': 'x' });
  assert.deepEqual([pc.secondPc(own.repo).on, pc.secondPc(own.repo).why], [false, 'not-sent'], 'a new one');
  const w = repository({ clone: 'C:/r/App' });
  w.git('config', 'sanad.remoteMade', `C:/r/App|${'a'.repeat(32)}`);
  assert.equal(pc.secondPc(w.repo).on, true, 'control');
  write(w.repo, { 'prod.p12': 'x' });
  const off = pc.secondPc(w.repo);
  assert.deepEqual([off.on, off.why], [false, 'not-sent']);
  assert.match(pc.noRemoteLine(off), /^NO-REMOTE: .*prod\.p12 is a credential or env file .*; run on this PC\.$/);
});

test('[1.6.5 O] each lock file has one install command that never changes it; an unsure one has none', () => {
  const how = (lock, o) => call(folder, 'sureInstall', lock, o)?.line;
  assert.equal(how('web/pnpm-lock.yaml', { beside: ['package.json', 'pnpm-lock.yaml'] }), 'pnpm install --frozen-lockfile');
  assert.equal(how('yarn.lock', { text: '# yarn lockfile v1\n' }), 'yarn install --frozen-lockfile --non-interactive');
  assert.equal(how('yarn.lock', { text: '__metadata:\n  version: 8\n' }), 'yarn install --immutable');
  assert.equal(how('src/packages.lock.json', { beside: ['App.csproj', 'packages.lock.json'] }), 'dotnet restore --locked-mode');
  assert.equal(how('src/packages.lock.json', { beside: ['packages.lock.json'] }), undefined, 'no project file beside it');
  assert.equal(how('src/packages.lock.json', { beside: ['A.csproj', 'B.csproj', 'packages.lock.json'] }), undefined, 'two project files');
  assert.equal(how('yarn.lock', { beside: ['package-lock.json', 'yarn.lock'] }), undefined, 'npm\'s own folder');
});

// ---- one evidence check of a session with no task ----

test('[1.6.5 O] a check\'s command goes there only when every word means the same there', () => {
  const w = repository({ files: { 'test/a.test.mjs': '1\n', '.gitignore': '.env\nout/\n' } });
  write(w.repo, { '.env': 'A=1\n', 'out/built.js': '1\n' });
  const words = (executable, args = [], cwd = w.repo, more = {}) => call(runs, 'wordsThere', { executable, args, ...more }, w.repo, cwd);
  // 2026-12-22 (third review of 1.6.5): a whole path keeps its `./` there; without it `--require` reads a package's name.
  assert.deepEqual(words(process.execPath, ['--test', path.join(w.repo, 'test', 'a.test.mjs')])?.words, ['node', '--test', './test/a.test.mjs']);
  assert.deepEqual(words('dotnet', ['test', '--filter', 'Name=A'])?.words, ['dotnet', 'test', '--filter', 'Name=A']);
  assert.deepEqual(words(process.execPath, [path.join(root, 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'test'])?.words, ['npm', 'test']);
  assert.match(words('powershell', ['x.ps1'])?.why, /no runner/);
  assert.match(words('node', ['--env-file=.env', 'a.js'])?.why, /^\.env is only on this PC/);
  assert.match(words('node', ['out/built.js'])?.why, /^out\/built\.js is only on this PC/);
  // A drive letter makes a word a path by itself; without one (Linux, macOS) it is a path only when the file is there.
  if (WINDOWS) assert.match(words('node', [path.join(root, 'elsewhere.js')])?.why, /only on this PC/);
  write(root, { 'elsewhere.js': '1\n' });
  assert.match(words('node', [path.join(root, 'elsewhere.js')])?.why, /only on this PC/);
  assert.match(words('node', ['a.js'], w.repo, { secrets: ['x'] })?.why, /secret/);
});

test('[1.6.5 O] with no task a plain check is placed on the second PC with its code sent first; a copy that fails stops it, a PC that is off runs it here, and a task\'s check is as before', async () => {
  const w = repository({ clone: 'C:/r/App' });
  const spec = { executable: process.execPath, args: ['--test', 'a.test.mjs'], cwd: w.repo, outputRoot: path.join(root, 'out') };
  const there = { ...pc.secondPc(w.repo), on: true, by: 'default', host: HOST, folder: 'C:/r/App-tasks/x' };
  const place = async (s) => ({ spec: s, placed: /ssh(?:\.exe)?$/i.test(s.executable) ? 'the second PC' : 'this PC', fellBack: false });
  const go = async (sync, more = {}) => {
    const lines = [], sent = [];
    const got = await call(runs, 'placeFirst', { ...spec, ...more.spec }, { say: (l) => lines.push(l), place, ready: async () => more.pc || there, send: async (t) => { sent.push(t); return sync; } });
    return { got, lines, sent };
  };
  const ok = await go({ code: 0, out: `SYNCED ${HOST}:C:/r/App-tasks/x abc tree def\n` });
  assert.match(String(ok.got?.spec.executable), /ssh(?:\.exe)?$/i, 'it goes there');
  assert.match(ok.got.spec.args.at(-1), /^cd \/d C:\\r\\App-tasks\\x && node --test a\.test\.mjs$/);
  assert.equal(ok.got.spec.outputRoot, spec.outputRoot, 'its record is written where it was asked for');
  assert.deepEqual([ok.got.spec.here.executable, ok.got.spec.here.args, ok.got.spec.here.cwd], [spec.executable, spec.args, spec.cwd]);
  assert.equal(ok.sent.length, 1);
  for (const line of [`REMOTE-DOWN: ${HOST} does not answer`, 'NO-REMOTE: off', 'REMOTE-BUSY: a check runs there']) {
    const r = await go({ code: 4, out: line + '\n' });
    assert.deepEqual([r.got.spec.executable, r.got.stop, r.got.fellBack], [spec.executable, undefined, true], line);
    assert.equal(r.lines.filter((l) => l.startsWith('SECOND PC:')).length, 1, line);
  }
  const failed = await go({ code: 1, out: `FAILED: ${HOST} has tree 1, expected 2\n` });
  assert.match(failed.got.stop, /has tree 1, expected 2/, 'never on other code');
  const off = await go(null, { pc: { on: false, host: HOST, why: 'session-off' } });
  assert.deepEqual([off.got.spec.executable, off.sent.length], [spec.executable, 0]);
  askSecondPc(w.repo, { state: process.env.SANAD_STATE_DIR, notes: path.join(root, 'notes-placed'), asked: false });
  const task = await go({ code: 0, out: 'SYNCED x\n' });
  assert.deepEqual([task.got.spec.executable, task.sent.length], [spec.executable, 0]);
});

test('[1.6.5 O] a run that failed there runs here again only for a thing that is certainly missing there', async () => {
  const w = repository({ files: { 'a.js': '1\n', '.gitignore': '.env\n' } });
  write(w.repo, { '.env': 'SHOP_DB_URL=x\n' });
  const at = (name) => path.join(root, `${name}-${++n}.log`);
  // 2026-12-22 (review of 1.6.5): the file is looked for in the folder there, and the command kept for this PC must be the
  // line's own, so the fixture names that folder, a line for it, and a second PC that says the file is not there.
  const folderThere = 'C:/r/App-tasks/x';
  const missing = (log, { asks = () => ({ code: 0, out: 'NOT-THERE\r\n' }), listens = async () => false, result = {}, dir = w.repo } = {}) => {
    const stdout = at('out'), stderr = at('err');
    fs.writeFileSync(stdout, log); fs.writeFileSync(stderr, '');
    return call(runs, 'missingThere', { executable: 'ssh', args: [HOST, `cd /d ${folderThere.replace(/\//g, '\\')} && node a.js`], cwd: dir, here: { executable: 'node', args: ['a.js'], cwd: dir } },
      { status: 'failed', nativeExitCode: 1, reason: '', remote: { host: HOST, repo: folderThere }, stdout, stderr, ...result }, { asks, listens });
  };
  assert.equal(await missing('Error: SHOP_DB_URL is not set\n'), `.env is not on ${HOST} (an env file is never copied)`);
  assert.equal(await missing('AssertionError: 1 !== 2\n'), '', 'a test that fails stays failed');
  assert.equal(await missing('Error: SHOP_DB_URL is not set\n', { result: { reason: 'The tree changed.' } }), '', 'a run on other code');
  assert.equal(await missing('Error: SHOP_DB_URL is not set\n', { result: { nativeExitCode: 255 } }), '', 'a lost connection');
  const plain = repository().repo;
  assert.equal(await missing('Error: SHOP_DB_URL is not set\n', { dir: plain }), '', 'no env file here either');
  const refused = 'connect ECONNREFUSED 127.0.0.1:5432\n', table = (port) => () => ({ code: 0, out: `  TCP    0.0.0.0:${port}    0.0.0.0:0    LISTENING    4\r\n` });
  const up = async () => true;
  assert.match(await missing(refused, { dir: plain, asks: table(135), listens: up }), /^the service on port 5432 answers on this PC and is not running on /);
  assert.equal(await missing(refused, { dir: plain, asks: table(5432), listens: up }), '', 'it runs there');
  assert.equal(await missing(refused, { dir: plain, asks: table(135) }), '', 'it does not run here either');
  assert.equal(await missing(refused, { dir: plain, asks: () => ({ code: null, out: '' }), listens: up }), '', 'not certain');
  const word = "'psql' is not recognized as an internal or external command\n";
  assert.match(await missing(word, { dir: plain, asks: () => ({ code: 1, out: '' }) }), /^psql is not installed on /);
  assert.equal(await missing(word, { dir: plain, asks: () => ({ code: 0, out: 'C:\\psql.exe' }) }), '');
});

test('[1.6.5 O] inside a test run, and for a repository in a temp folder, no machine is asked and no folder is made', async () => {
  const w = repository();
  const lines = [];
  const got = await call(pc, 'readySecondPc', w.repo, { say: (l) => lines.push(l) });
  assert.deepEqual([got?.on, got?.why, lines], [false, 'no-clone', []]);
  const r = call(setup, 'runSetup', w.repo, { env: { ...process.env, SANAD_TEST_SECOND_PC: 'a-real-name' } });
  assert.deepEqual([r.ok, r.why], [false, 'inside a test run'], 'only a name that cannot exist is let through');
});

// ---- end to end, with the stand-in second PC (Windows: its command lines are cmd.exe's) ----

const FAKE = `import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const d = path.dirname(process.argv[2]), tool = process.argv[3], args = process.argv.slice(4), has = (f) => fs.existsSync(path.join(d, f));
fs.appendFileSync(path.join(d, 'calls'), JSON.stringify([tool, ...args]) + '\\n');
if (has('down') || (has('name-down') && !args.some((a) => a.startsWith('HostName=')))) { console.error('ssh: connect to ${ADDRESS}: timed out'); process.exit(255); }
const home = fs.readFileSync(path.join(d, 'home'), 'utf8');
if (tool === 'ssh') {
  const line = args.at(-1), env = { ...process.env, USERPROFILE: home };
  const r = spawnSync('cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], { cwd: home, env, windowsVerbatimArguments: true, windowsHide: true, stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
if (has('no-copy')) process.exit(1);
const words = args.filter((a, i) => a !== '-q' && a !== '-r' && a !== '-o' && args[i - 1] !== '-o'), to = words.pop().replace(/^[^:]*:/, '');
for (const f of words) fs.cpSync(f, fs.existsSync(to) && fs.statSync(to).isDirectory() ? path.join(to, path.basename(f)) : to, { recursive: args.includes('-r') });
`;
function secondPc() {
  const dir = path.join(root, 'pc-' + (++n)), bin = path.join(dir, 'bin'), home = path.join(dir, 'home of tester');
  for (const d of [bin, home]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(bin, 'fake.mjs'), FAKE);
  fs.writeFileSync(path.join(bin, 'home'), home);
  for (const tool of ['ssh', 'scp']) {
    fs.writeFileSync(path.join(bin, tool + '.cmd'), `@"${process.execPath}" "%~dp0fake.mjs" "%~f0" ${tool} %*\r\n`);
    // Git Bash (remote-sync.sh) starts this one: its own paths become Windows paths, every other word stays as it is.
    fs.writeFileSync(path.join(bin, tool), `#!/usr/bin/env bash\nd=$(cygpath -m "$(dirname "$0")"); w=()\nfor a in "$@"; do case "$a" in /*) w+=("$(cygpath -m "$a")") ;; *) w+=("$a") ;; esac; done\nMSYS2_ARG_CONV_EXCL='*' exec "${process.execPath.replace(/\\/g, '/')}" "$d/fake.mjs" "$d/${tool}" ${tool} "\${w[@]}"\n`, { mode: 0o755 });
  }
  const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), gitRoot = path.resolve(exec, '..', '..', '..');
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const windows = process.env.SystemRoot || 'C:\\Windows';
  const basic = [path.dirname(process.execPath), path.join(gitRoot, 'cmd'), path.join(windows, 'System32'), windows];
  const state = path.join(dir, 'state');
  const env = { ...base, SANAD_TEST_SECOND_PC: HOST, SANAD_STATE_DIR: state, SANAD_SYNC_RETRY_SECONDS: '0' };
  // The setup's PATH holds no other ssh at all (Windows' own is in a folder of its own that is left out).
  const forNode = { ...env, PATH: [bin, ...basic].join(path.delimiter) };
  const forBash = { ...env, PATH: [bin, path.join(gitRoot, 'usr', 'bin'), ...basic].join(path.delimiter) };
  const start = (exe, args, o) => new Promise((resolve) => {
    const child = spawn(exe, args, { windowsHide: true, ...o });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err, all: out + err }));
  });
  const clones = path.join(home, 'sanad-clones');
  return {
    home, state, flag: (f, on = true) => (on ? fs.writeFileSync(path.join(bin, f), '') : fs.rmSync(path.join(bin, f), { force: true })),
    // Every folder there but a sync's own work folder: that one is a git work tree of the clone, so its .git is a file.
    folders: () => (fs.existsSync(clones) ? fs.readdirSync(clones).filter((f) => !fs.statSync(path.join(clones, f, '.git'), { throwIfNoEntry: false })?.isFile()) : []),
    calls: () => (fs.existsSync(path.join(bin, 'calls')) ? fs.readFileSync(path.join(bin, 'calls'), 'utf8').trim().split('\n') : []),
    host: (repo) => start(process.execPath, [path.join(remote, 'second-pc.mjs'), 'host', repo], { env: forNode, cwd: repo }),
    setup: (repo) => start(process.execPath, [path.join(remote, 'second-pc-setup.mjs'), 'run', repo], { env: forNode, cwd: repo }),
    sync: (repo) => start(path.join(gitRoot, 'usr', 'bin', 'bash.exe'), [path.join(remote, 'remote-sync.sh')], { env: forBash, cwd: repo }),
  };
}
const there = (dir, ...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
const everyText = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.readFileSync(path.join(f.parentPath || f.path, f.name), 'latin1')).join('\n');
const windowsOnly = { skip: !WINDOWS && 'the stand-in second PC runs cmd.exe lines', timeout: 300000 };

test('[1.6.5 O] end to end: a repository with no clone gets one, whole and once; no env file and no address is written; a sync and a second work tree use it', windowsOnly, async () => {
  const p = secondPc();
  const w = repository({ name: 'my shop', files: { 'app.js': 'one\n', '.gitignore': '.env\nnode_modules/\n' } });
  write(w.repo, { '.env': 'SECRET_VALUE=1\n' });
  w.git('config', 'sanad.remoteAddress', ADDRESS);
  p.flag('name-down');
  const r = await p.host(w.repo);
  assert.deepEqual([r.code, r.out.trim()], [0, HOST], r.all);
  assert.match(r.err, /^SECOND PC: this repository gets its own folder on .* now, once/m);
  const clone = config(w, 'sanad.remoteRepo');
  assert.match(clone, /\/sanad-clones\/my-shop-[0-9a-f]{6}$/);
  assert.equal(there(clone, 'rev-parse', 'HEAD^{tree}'), w.git('rev-parse', 'HEAD^{tree}'), 'the same code there');
  assert.equal(fs.existsSync(path.join(clone, '.env')), false);
  assert.equal(there(clone, 'config', '--get', 'remote.origin.url'), '.', 'no address of the repository, so no login, is there');
  for (const text of [everyText(p.state), config(w, 'sanad.remoteRepo') + config(w, 'sanad.remoteMade'), r.all]) assert.ok(!text.includes(ADDRESS), 'the address is written nowhere');
  // Once: the next asks make no new folder.
  assert.equal((await p.host(w.repo)).code, 0);
  assert.equal(p.folders().length, 1);
  // The run's code goes there as ever, uncommitted work too, and its tree is checked.
  p.flag('name-down', false);
  fs.writeFileSync(path.join(w.repo, 'app.js'), 'two\n');
  const s = await p.sync(w.repo);
  assert.match(s.out, /^SYNCED second-pc-test\.invalid:.* tree [0-9a-f]{40}$/m, s.all);
  const second = path.join(root, 'second tree');
  w.git('worktree', 'add', '-q', '--detach', second);
  assert.equal((await p.host(second)).out.trim(), HOST);
  assert.match((await p.sync(second)).out, /^SYNCED /m);
  assert.equal(p.folders().length, 1, 'one clone for every work tree of the repository');
});

test('[1.6.5 O] two sessions that start together make one folder', windowsOnly, async () => {
  const p = secondPc(), w = repository();
  const both = await Promise.all([p.host(w.repo), p.host(w.repo)]);
  assert.deepEqual(both.map((r) => [r.code, r.out.trim()]), [[0, HOST], [0, HOST]], both.map((r) => r.all).join('\n---\n'));
  assert.equal(p.folders().length, 1);
});

test('[1.6.5 O] a setup that breaks sets nothing and is named in one line; the next one takes a new folder and leaves the old one', windowsOnly, async () => {
  const p = secondPc(), w = repository();
  p.flag('no-copy');
  const r = await p.host(w.repo);
  assert.deepEqual([r.code, r.out.trim().split('\n').length], [3, 1], r.all);
  assert.match(r.out, /^NO-REMOTE: the setup failed: the copy to .* did not arrive .*sanad-clones\/repo-[0-9a-f]{6}\); run on this PC\.$/m);
  assert.equal(config(w, 'sanad.remoteRepo'), '', 'never set before the clone is whole');
  const [old] = p.folders();
  p.flag('no-copy', false);
  const again = await p.host(w.repo);
  assert.equal(again.code, 3, 'not tried again at once');
  assert.match(again.out, /the next try is after \d\d:\d\d UTC/);
  const now = await p.setup(w.repo);
  assert.equal(now.code, 0, now.all);
  assert.equal(p.folders().length, 2);
  assert.ok(p.folders().includes(old), 'the unfinished folder is still there');
  assert.ok(!config(w, 'sanad.remoteRepo').endsWith(old), 'and is not used');
});

test('[1.6.5 O] a second PC that is off: the work runs here with one line, and the setup comes with the next run once it answers', windowsOnly, async () => {
  const p = secondPc(), w = repository();
  p.flag('down');
  const r = await p.host(w.repo);
  assert.equal(r.code, 3, r.all);
  assert.equal(r.out.trim(), `NO-REMOTE: ${HOST} does not answer; run on this PC.`);
  p.flag('down', false);
  assert.equal((await p.host(w.repo)).out.trim(), HOST);
});

test('[1.6.5 O] a repository that may not be sent makes no connection; a bot\'s session sets nothing up', windowsOnly, async () => {
  const p = secondPc(), w = repository({ files: { 'a.js': '1\n', '.env': 'A=1\n' } });
  const r = await p.host(w.repo);
  assert.equal(r.code, 3, r.all);
  assert.match(r.out, /^NO-REMOTE: this repository is not sent to .*: \.env is a credential or env file .*; run on this PC\.$/m);
  const b = repository();
  process.env.ORCA_BOT_TOOLS_TOKEN = 'x';
  let bot; try { bot = await secondPc().host(b.repo); } finally { delete process.env.ORCA_BOT_TOOLS_TOKEN; }
  assert.equal(bot.code, 3);
  assert.equal(config(b, 'sanad.remoteRepo'), '');
  assert.deepEqual([p.calls(), p.folders()], [[], []]);
});

test('[1.6.5 O] a saved clone that is gone there is replaced by a new one; one that is there is kept', windowsOnly, async () => {
  const p = secondPc();
  const kept = path.join(p.home, 'mine').replace(/\\/g, '/');
  fs.mkdirSync(path.join(kept, '.git'), { recursive: true });
  const w = repository({ clone: kept });
  assert.equal((await p.host(w.repo)).code, 0);
  assert.deepEqual([config(w, 'sanad.remoteRepo'), p.folders().length], [kept, 0]);
  const g = repository({ clone: path.join(p.home, 'old').replace(/\\/g, '/') });
  const r = await p.host(g.repo);
  assert.equal(r.code, 0, r.all);
  assert.match(config(g, 'sanad.remoteRepo'), /\/sanad-clones\/repo-[0-9a-f]{6}$/);
});
