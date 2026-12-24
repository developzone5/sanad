import './safe-env.mjs';
// 2026-12-22 (owner, 1.6.5 addition): "Fewer connections per run on the second PC. Measured on the trial: 38 s from launch
// to result for a page test run of 9.6 s. … (a) remote-sync.sh first asks, in one connection, whether the task folder there
// already holds exactly this tree, clean, with the current run tools; when it does, it prints SYNCED at once and sends
// nothing; (b) the other steps of a sync share connections wherever one step does not need the answer of another; (c)
// evidence.mjs reads the tree before, runs, and reads the tree after in as few connections as possible. Every check stays …
// A lost connection is never a pass. Count the connections in a test with a stand-in ssh."
// The second PC here is a stand-in ssh and scp that write down each connection (calls.log). In the `canned` tests (every
// system) they play the machine's answers, whole or broken; in the `real` tests (Windows, as the second PC is) each line runs
// through cmd.exe in a clone in this test's temp folder, so the quoting, the tools there and git are the real ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runCommand, hereFallback } from '../scripts/evidence.mjs';
import { taskOf } from '../../../scripts/remote/task-folder.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
const realOnly = { skip: !WIN && 'the second PC runs Windows: its lines run through cmd.exe' };
const HOST = 'other-pc';
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-few-'))));
process.env.SANAD_CHECK_LOCK_DIR = `${root}/locks`;
process.env.SANAD_STATE_DIR = `${root}/state`;
process.env.SANAD_SYNC_RETRY_SECONDS = '0';
process.env.R165_CALLS = `${root}/calls.log`;
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });

// ---- the stand-ins ----
const MACHINE = `const fs = require('node:fs'), { spawnSync } = require('node:child_process');
const line = process.argv[process.argv.length - 1], how = process.env.R165_PC || 'real', tree = process.env.R165_TREE || '';
const log = (what) => fs.appendFileSync(process.env.R165_CALLS, JSON.stringify(what) + '\\n');
log({ ssh: line });
if (how === 'down') process.exit(255);
if (how === 'real') {
  const r = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], { stdio: 'inherit', windowsVerbatimArguments: true, windowsHide: true });
  process.exit(r.status === null ? 1 : r.status);
}
const out = (text) => fs.writeSync(1, text);
const pack = (v) => Buffer.from(JSON.stringify(v)).toString('base64');
const ask = (word) => JSON.parse(Buffer.from(word, 'base64').toString('utf8'));
if (line.includes('bound-run.mjs')) {
  if (how === 'no-tool') { out('SANAD-NO-BOUND-RUN\\r\\n'); process.exit(0); }
  if (how === 'silent-255') process.exit(255);
  let held = '', req = null;
  const say = (name, v) => out(req.nonce + ' ' + name + ' ' + pack(v) + '\\n');
  process.stdin.on('data', (d) => {
    held += d;
    for (let at; (at = held.indexOf('\\n')) >= 0;) {
      const l = held.slice(0, at); held = held.slice(at + 1);
      if (!req) {
        req = ask(l);
        out('a login banner\\n');
        say('BEFORE', how === 'unread' ? { error: 'ENOENT' } : how === 'other-tree' ? { tree: 'f'.repeat(40), dirty: '' } : how === 'dirty' ? { tree, dirty: 'M\\tapp.js' } : how === 'no-bash' ? { tree, dirty: '', bash: 'NO GIT BASH: no Git for Windows' } : { tree, dirty: '' });
      } else if (l === req.nonce + ' GO') {
        log({ ran: Buffer.from(req.line).toString() });
        const code = how === 'exit-3' || how === 'code-hidden' ? 3 : 0;
        out('the check says ok');
        if (how === 'lost-in-run') process.exit(255);
        if (how === 'cut-end') process.exit(0);
        if (how === 'cut-word') { out(req.nonce + ' END ' + pack({ code: 0 }).slice(0, 3)); process.exit(0); }
        if (how === 'late-text') { say('END', { code: 0 }); out('still writing\\n'); say('AFTER', { tree, dirty: '' }); process.exit(0); }
        say('END', { code });
        if (how === 'cut-after') process.exit(0);
        if (how === 'lost-after-end') process.exit(255);
        if (how === 'twice') say('END', { code });
        say('AFTER', how === 'moved' ? { tree: 'e'.repeat(40), dirty: '' } : how === 'changed' ? { tree, dirty: 'M\\tapp.js' } : how === 'after-unread' ? { error: 'x' } : { tree, dirty: '' });
        process.exit(how === 'code-hidden' ? 0 : code);
      }
    }
  });
  process.stdin.on('end', () => process.exit(3));
} else if (line.includes('--input-type=module')) {
  const req = ask(line.split(' ').pop()), c = 'c'.repeat(40);
  const answer = { same: 'same ' + c + ' - - tools', other: 'other - fetched ' + (req.base || '-') + ' tools', 'old-tools': 'other - fetched ' + (req.base || '-') + ' -' }[how.replace(/^bundle-fails-/, '')];
  if (how === 'foreign') out('LOOK 000000 same ' + c + ' - - tools END\\n');
  else if (how === 'cut-look') out('LOOK ' + req.nonce + ' same ' + c + ' -');
  else if (answer) out('Welcome\\r\\nLOOK ' + req.nonce + ' ' + answer + ' END\\r\\n');
  else process.exit(1);
} else if (/^if exist /.test(line) || /^if not exist /.test(line)) { process.exit(0); }
else if (line === 'echo ok') out('ok\\n');
else {
  if (line.includes('fetch -q -f')) {
    const first = process.env.R165_CALLS + '.bundle';
    if (how.startsWith('bundle-fails-') && !fs.existsSync(first)) { fs.writeFileSync(first, ''); process.exit(1); }
    if (line.includes('SANAD-FETCHED')) out('SANAD-FETCHED \\r\\n');
  }
  if (line.includes('cat-file -t')) out('commit\\n');
  else if (line.includes(' prepare ')) out('TREE ' + tree + '\\n');
  else if (line.includes('git rev-parse HEAD^^{tree}')) out(tree + '\\n');
  else if (line.includes('the-check')) { log({ ran: line }); out('the check says ok'); }
}
`;
const SCP = `const fs = require('node:fs'), path = require('node:path');
const words = process.argv.slice(2), files = [];
for (let i = 0; i < words.length; i++) { if (words[i] === '-o') i++; else if (!/^-/.test(words[i])) files.push(words[i]); }
const to = files.pop().replace(/^[^:]+:/, '');
const sent = [];
const walk = (f) => { if (fs.statSync(f).isDirectory()) for (const n of fs.readdirSync(f)) walk(f + '/' + n); else sent.push(f); };
files.forEach(walk);
fs.appendFileSync(process.env.R165_CALLS, JSON.stringify({ scp: sent.map((f) => f.split(path.sep).join('/').split('/').slice(files.includes(f) ? -1 : -2).join('/')), to }) + '\\n');
if ((process.env.R165_PC || 'real') === 'real') for (const f of files) fs.cpSync(f, to.endsWith('/') ? to + path.basename(f) : to, { recursive: true });
`;
const bin = `${root}/bin`;
fs.mkdirSync(bin);
fs.writeFileSync(`${bin}/ssh.cjs`, MACHINE);
fs.writeFileSync(`${bin}/scp.cjs`, SCP);
for (const name of ['ssh', 'scp']) fs.writeFileSync(`${bin}/${name}`, `#!/usr/bin/env bash\nexec "${slash(process.execPath)}" "${bin}/${name}.cjs" "$@"\n`, { mode: 0o755 });
// For evidence.mjs, which starts the program itself: Node under the name ssh, with the stand-in as its first word.
const ssh = `${root}/${WIN ? 'ssh.exe' : 'ssh'}`;
fs.copyFileSync(process.execPath, ssh);
if (!WIN) fs.chmodSync(ssh, 0o755);

const log = () => { try { return fs.readFileSync(process.env.R165_CALLS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const fresh = (how, tree = '') => { for (const f of ['', '.bundle']) fs.rmSync(process.env.R165_CALLS + f, { force: true }); process.env.R165_PC = how; process.env.R165_TREE = tree; };
const connections = () => log().filter((c) => c.ssh || c.scp);
const ran = () => log().filter((c) => c.ran).length;

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
let n = 0;
/** A repository with a base on origin/staging and one commit after it. `real`: its clone "there", in a folder with a space and brackets. */
function task({ real = false, files = {} } = {}) {
  const at = `${root}/t${++n}`, repo = `${at}/repo`, project = real ? `${at}/the pc (2)/App` : 'C:/r/App';
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q'); git(repo, 'config', 'core.autocrlf', 'false');
  for (const [name, text] of Object.entries({ 'app.js': 'export const value = 1;\n', ...files })) write(`${repo}/${name}`, text);
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  if (real) {
    git(at, 'clone', '-q', '--bare', repo, `${at}/origin.git`);
    git(`${at}/origin.git`, 'branch', '-f', 'staging', git(repo, 'rev-parse', 'HEAD'));
    git(at, '-c', 'core.autocrlf=false', 'clone', '-q', `${at}/origin.git`, project); git(project, 'config', 'core.autocrlf', 'false');
  }
  git(repo, 'update-ref', 'refs/remotes/origin/staging', 'HEAD');
  write(`${repo}/new.js`, 'export const more = 2;\n'); git(repo, 'add', 'new.js'); git(repo, 'commit', '-qm', 'task');
  for (const [k, v] of [['sanad.remoteHost', HOST], ['sanad.remoteRepo', project], ['sanad.remoteNode', slash(process.execPath)]]) git(repo, 'config', k, v);
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR });
  return { repo, project, there: taskOf(repo).folder, tree: git(repo, 'rev-parse', 'HEAD^{tree}') };
}

function gitBash() {
  if (!WIN) return { exe: 'bash', tools: '' };
  const tools = path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '..', '..', '..', 'usr', 'bin');
  return { exe: path.join(tools, 'bash.exe'), tools };
}
const BASH = gitBash();
const SYNC = path.join(here, '..', '..', '..', 'scripts', 'remote', 'remote-sync.sh');
function sync(repo, ...args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k];
  env.PATH = [bin, BASH.tools, path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter);
  return new Promise((resolve) => {
    const child = spawn(BASH.exe, [SYNC, ...args], { cwd: repo, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
}
const check = (t, command, more = {}) => runCommand({ executable: ssh, args: [`${bin}/ssh.cjs`, HOST, `cd /d "${t.there}" && ${command}`], cwd: t.repo, outputRoot: `${root}/out`, ...more });
const logOf = (r) => fs.readFileSync(path.join(r.runDir, 'stdout.log'), 'utf8');

// ---- the sync, canned ----
test('[1.6.5 fewer connections] a task folder that already holds this code: one connection, SYNCED, nothing sent', async () => {
  const t = task();
  fresh('same', t.tree);
  const r = await sync(t.repo);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`^SYNCED ${HOST}:${t.there} c{40} tree ${t.tree}$`, 'm'));
  assert.match(r.out, /^Run there only through the evidence helper /m);
  assert.equal(connections().length, 1, JSON.stringify(connections()));
});

test('[1.6.5 fewer connections] a full sync shares its connections: the look, one copy, the fetch with the folder; the tools go only when they changed', async () => {
  const t = task();
  fresh('other', t.tree);
  let r = await sync(t.repo);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`^SYNCED ${HOST}:${t.there} [0-9a-f]{40} tree ${t.tree}$`, 'm'));
  let c = connections();
  assert.equal(c.length, 3, JSON.stringify(c));
  assert.deepEqual(c[1].scp, ['sanad-run.bundle']);
  assert.match(c[2].ssh, /fetch -q -f \.git\/sanad-run\.bundle .* prepare /);

  fresh('old-tools', t.tree);
  r = await sync(t.repo);
  assert.equal(r.code, 0, r.out);
  c = connections();
  assert.equal(c.length, 3, JSON.stringify(c));
  assert.equal(c[1].to, `${t.project}/.git/`);
  const { raisedTools } = await import(pathToFileURL(path.join(here, '..', 'scripts', 'raised-run.mjs')).href);
  assert.deepEqual([...c[1].scp].sort(), ['sanad-run.bundle', 'sanad-task-folder.mjs', ...raisedTools(), 'bound-run.mjs'].map((f) => (/^sanad/.test(f) ? f : `sanad-run/${f}`)).sort());

  // The app's own clone (--project): the look, its changed files, the copy, the fetch with the checkout.
  fresh('other', t.tree);
  r = await sync(t.repo, '--project');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`^SYNCED ${HOST}:${t.project} `, 'm'));
  assert.equal(connections().length, 4, JSON.stringify(connections()));
});

test('[1.6.5 fewer connections] the bundle fetch that fails in the shared connection is tried once more, with its RETRY line', async () => {
  const t = task();
  fresh('bundle-fails-other', t.tree);
  const r = await sync(t.repo);
  assert.equal(r.code, 0, r.out);
  assert.equal((r.out.match(new RegExp(`^RETRY: fetch the bundle on ${HOST}$`, 'gm')) || []).length, 1, r.out);
  assert.equal(connections().length, 5, 'the look, the copy, the failed one, the fetch again, the folder: ' + JSON.stringify(connections()));
});

test('[1.6.5 fewer connections] a look whose answer is cut, or another look\'s, is no answer: the full sync runs as before', async () => {
  const t = task();
  for (const how of ['cut-look', 'foreign', 'nothing']) {
    fresh(how, t.tree);
    const r = await sync(t.repo);
    assert.equal(r.code, 0, how + ': ' + r.out);
    assert.match(r.out, new RegExp(`^SYNCED ${HOST}:${t.there} [0-9a-f]{40} tree `, 'm'));
    assert.doesNotMatch(r.out, / c{40} tree /, how);
    const c = connections();
    assert.equal(c.filter((x) => x.ssh && x.ssh.includes('--input-type=module')).length, 1, how + ': asked once');
    assert.equal(c.filter((x) => x.scp).length, 3, how + ': the bundle and the tools were sent');
    assert.equal(c.filter((x) => / prepare /.test(x.ssh || '')).length, 1, how);
  }
});

test('[1.6.5 fewer connections] a machine that does not answer is asked once and REMOTE-DOWN comes; another sync of this PC is waited for, with no quick answer', async () => {
  const t = task();
  fresh('down');
  const down = await sync(t.repo);
  assert.equal(down.code, 4, down.out);
  assert.match(down.out, /^REMOTE-DOWN: /m);
  assert.equal(connections().length, 1);
  assert.match(connections()[0].ssh, /--input-type=module/, 'the look is the first connection');

  // A lock of a sync that is gone: taken over, as before, and the full sync runs.
  const lock = `${process.env.SANAD_STATE_DIR}/remote-sync.lock`;
  fs.mkdirSync(lock, { recursive: true }); fs.writeFileSync(`${lock}/pid`, '999999\n');
  fresh('same', t.tree);
  const r = await sync(t.repo);
  assert.equal(r.code, 0, r.out);
  assert.equal(connections().filter((x) => (x.ssh || '').includes('--input-type=module')).length, 0, 'no look while another sync may work there');
  assert.equal(connections().filter((x) => / prepare /.test(x.ssh || '')).length, 1);
  assert.equal(fs.existsSync(lock), false);
});

// ---- the run, canned ----
test('[1.6.5 fewer connections] a check runs in one connection: both trees in the receipt, the log holds the command\'s own output only', async () => {
  const t = task();
  fresh('ok', t.tree);
  const r = await check(t, 'node the-check.js');
  assert.equal(r.status, 'passed', r.reason);
  assert.equal(connections().length, 1, JSON.stringify(connections()));
  assert.equal(ran(), 1);
  assert.deepEqual(r.remote, { host: HOST, repo: t.there, treeBefore: t.tree, treeAfter: t.tree, pinnedNodeFirst: true, raised: true });
  assert.equal(r.nativeExitCode, 0);
  assert.equal(logOf(r), 'a login banner\nthe check says ok');
  assert.match(log().find((c) => c.ran).ran, /^set "PATH=.*;%PATH%" && cd \/d ".*" && node the-check\.js$/);

  fresh('exit-3', t.tree);
  const failed = await check(t, 'node the-check.js');
  assert.deepEqual([failed.status, failed.nativeExitCode, failed.reason, failed.remote.treeAfter], ['failed', 3, null, t.tree]);
  assert.equal(connections().length, 1);
});

test('[1.6.5 fewer connections] an answer that is cut, repeated, late, lost, or against the exit code is never a pass', async () => {
  const t = task();
  const reasons = {};
  for (const how of ['lost-in-run', 'cut-end', 'cut-word', 'cut-after', 'lost-after-end', 'twice', 'late-text', 'after-unread', 'code-hidden']) {
    fresh(how, t.tree);
    const r = await check(t, 'node the-check.js');
    assert.equal(ran(), 1, how + ': the command started');
    assert.equal(r.status, 'failed', `${how} must not pass`);
    assert.match(String(r.reason), new RegExp(`^Cannot read the code on the test machine \\(${HOST}\\) after the check`), how);
    assert.equal(hereFallback({ here: { executable: 'node', args: [], cwd: t.repo } }, r), false, how + ': a check that started there never runs here instead');
    assert.doesNotMatch(logOf(r), /[0-9a-f]{48}/, how + ': no answer line in the log');
    reasons[how] = r.reason;
  }
  assert.match(reasons['code-hidden'], /the check ended with 3 there and the connection with 0/);
});

test('[1.6.5 fewer connections] the code there moved or changed during the run: the same reasons as before, in one connection', async () => {
  const t = task();
  fresh('moved', t.tree);
  const moved = await check(t, 'node the-check.js');
  assert.match(String(moved.reason), /changed while the command was running/);
  assert.equal(moved.remote.treeAfter, 'e'.repeat(40));
  assert.equal(connections().length, 1);
  fresh('changed', t.tree);
  const changed = await check(t, 'node the-check.js');
  assert.match(String(changed.reason), /uncommitted changes after the check: app\.js\./);
  assert.equal(changed.status, 'failed');
  assert.equal(connections().length, 1);
});

test('[1.6.5 fewer connections] a refused start: the command never starts there, one connection, an empty log', async () => {
  const t = task();
  const want = { 'other-tree': /holds other code \(tree f{12};/, dirty: /has changed files that are not part of this code/, unread: /answers, but its folder for this task cannot be read/, 'no-bash': new RegExp(`^NO GIT BASH: on ${HOST}, `), 'silent-255': /^Cannot read the code on the test machine \(.*\) before the check\.$/ };
  for (const [how, reason] of Object.entries(want)) {
    fresh(how, t.tree);
    const r = await check(t, 'node the-check.js');
    assert.equal(r.status, 'failed', how);
    assert.match(String(r.reason), reason, how);
    assert.equal(r.nativeExitCode, null, how);
    assert.equal(ran(), 0, how + ': nothing started there');
    assert.equal(connections().length, 1, how);
    assert.equal(logOf(r), '', how);
    assert.equal(hereFallback({ here: { executable: 'node', args: [], cwd: t.repo } }, r), how === 'silent-255', how);
  }
});

test('[1.6.5 fewer connections] a clone without the new tool runs as before, in connections of its own', async () => {
  const t = task();
  fresh('no-tool', t.tree);
  const r = await check(t, 'node the-check.js');
  assert.equal(r.status, 'passed', r.reason);
  const lines = connections().map((c) => c.ssh);
  assert.match(lines[0], /bound-run\.mjs/, 'the one connection was tried first');
  assert.equal(lines.filter((l) => l.includes('git rev-parse HEAD^^{tree}')).length, 2, 'the tree before and after');
  assert.equal(ran(), 1);
});

test('[1.6.5 fewer connections] the answers are taken out of the output at any split, and a made-up one is only text', async () => {
  let tool; try { tool = await import(pathToFileURL(path.join(here, '..', 'scripts', 'bound-run.mjs')).href); } catch (e) { assert.fail('bound-run.mjs: ' + e.message); }
  const nonce = 'ab'.repeat(24), pack = (v) => Buffer.from(JSON.stringify(v)).toString('base64');
  const own = `one\n${'cd'.repeat(24)} END ${pack({ code: 0 })}\nabab no newline`;
  const text = `${nonce} BEFORE ${pack({ tree: 't' })}\n${own}${nonce} END ${pack({ code: 7 })}\r\n${nonce} AFTER ${pack({ tree: 'u' })}\n`;
  for (let size = 1; size < 70; size++) {
    const a = tool.answersIn(nonce);
    let out = '';
    for (let i = 0; i < text.length; i += size) out += a.push(text.slice(i, i + size));
    out += a.end();
    assert.equal(out, own, `split at ${size}`);
    assert.deepEqual([a.broken, a.seen], [false, { BEFORE: { tree: 't' }, END: { code: 7 }, AFTER: { tree: 'u' } }], `split at ${size}`);
  }
  for (const bad of [`${nonce} END ${pack({ code: 0 })}\n`, `${nonce} BEFORE not-base64!\n`, `${nonce} BEFORE ${pack({})}`, `x ${nonce}\n`]) {
    const a = tool.answersIn(nonce); a.push(bad); a.end();
    assert.equal(a.broken, true, bad);
  }
  assert.equal(tool.boundLine({ node: 'node', project: '/srv/app' }), '', 'not a Windows clone');
  assert.equal(tool.boundLine({ node: 'node', project: 'C:/r/A%B%' }), '', 'a sign cmd.exe reads');
  assert.equal(tool.boundLine({ node: 'C:/a&b/node.exe', project: 'C:/r/App' }), '');
});

// ---- real: cmd.exe, git, the tools there ----
const CHECK = `import fs from 'node:fs'; import { spawn } from 'node:child_process';
const [how, more] = process.argv.slice(2);
process.stdout.write('check ' + how + ' ' + more + '\\n');
if (how === 'env') process.stdout.write(JSON.stringify([process.env, process.argv]) + '\\n');
if (how === 'change') fs.appendFileSync('../app.js', '// changed\\n');
if (how === 'leave') spawn(process.execPath, ['-e', "setTimeout(() => require('fs').writeFileSync('../late.js', 'x'), 1500)"], { detached: true, stdio: 'ignore' }).unref();
if (how === 'sleep') setTimeout(() => {}, 20000);
if (how === 'exit') process.exitCode = Number(more);
process.stdout.write('the end, no newline');
`;
const LOCK = JSON.stringify({ name: 'app', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'app', version: '1.0.0' } } }, null, 2) + '\n';

test('[1.6.5 fewer connections] real: the first sync, the quick answer, and every difference there that ends it', realOnly, async () => {
  const t = task({ real: true, files: { 'package.json': '{"name":"app","version":"1.0.0"}\n', 'package-lock.json': LOCK, '.gitignore': 'node_modules\n' } });
  const synced = async (count, why) => {
    fresh('real');
    const r = await sync(t.repo);
    assert.equal(r.code, 0, why + ': ' + r.out);
    const tree = /^SYNCED other-pc:.+ ([0-9a-f]{40}) tree ([0-9a-f]{40})$/m.exec(r.out);
    assert.ok(tree, r.out);
    assert.equal(git(t.there, 'rev-parse', 'HEAD'), tree[1], why + ': the commit named is the one there');
    assert.equal(git(t.there, 'rev-parse', 'HEAD^{tree}'), tree[2], why);
    assert.equal(git(t.there, 'status', '--porcelain', '--untracked-files=all'), '', why);
    assert.equal(connections().length, count, `${why}: ${JSON.stringify(connections())}\n${r.out}`);
    return tree[2];
  };
  assert.equal(await synced(3, 'the first sync'), t.tree);
  assert.equal(await synced(1, 'the same code'), t.tree);
  // Uncommitted work here is part of the code, as before.
  fs.writeFileSync(`${t.repo}/draft.js`, 'export const draft = 1;\n');
  assert.notEqual(await synced(3, 'an uncommitted new file here'), t.tree);
  assert.ok(fs.existsSync(`${t.there}/draft.js`));
  await synced(1, 'the same uncommitted code');
  // Each difference there: the full sync, and then the quick answer again.
  const tool = `${t.project}/.git/sanad-run/win-job.mjs`, marker = `${t.there}/node_modules/.sanad-lock`;
  for (const [why, change] of [
    ['a changed file', () => fs.appendFileSync(`${t.there}/app.js`, '// x\n')],
    ['a new file', () => fs.writeFileSync(`${t.there}/left.js`, 'x\n')],
    ['a run tool with other content and the same date', () => { const s = fs.statSync(tool); fs.appendFileSync(tool, '// x\n'); fs.utimesSync(tool, s.atime, s.mtime); }],
    ['the one-connection tool gone', () => fs.rmSync(`${t.project}/.git/sanad-run/bound-run.mjs`)],
    ['packages not installed', () => fs.rmSync(marker)],
    ['another commit', () => git(t.there, 'checkout', '-q', '--detach', 'HEAD~1')],
  ]) {
    change();
    await synced(3, why);
    await synced(1, why + ', then the same code');
  }
  assert.ok(fs.existsSync(marker));
});

test('[1.6.5 fewer connections] real: a check there in one connection, its exit code its own, and what it started has ended', { ...realOnly, skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' || realOnly.skip }, async () => {
  const t = task({ real: true, files: { 'sub dir/check.mjs': CHECK } });
  fresh('real');
  const s = await sync(t.repo);
  assert.equal(s.code, 0, s.out);
  const run = async (how, more, opts) => {
    fresh('real');
    const r = await runCommand({ executable: ssh, args: [`${bin}/ssh.cjs`, HOST, `cd /d "${t.there.replace(/\//g, '\\')}\\sub dir" && node check.mjs ${how} "${more}"`], cwd: t.repo, outputRoot: `${root}/out`, ...opts });
    return { ...r, connections: connections().length, log: logOf(r).replace(/\r/g, '') };
  };
  const ok = await run('ok', 'a & b (c)');
  assert.equal(ok.status, 'passed', ok.reason + '\n' + fs.readFileSync(path.join(ok.runDir, 'stderr.log'), 'utf8'));
  assert.equal(ok.connections, 1);
  assert.deepEqual([ok.remote.treeBefore, ok.remote.treeAfter, ok.remote.raised], [t.tree, t.tree, true]);
  assert.equal(ok.log, 'check ok a & b (c)\nthe end, no newline');

  const three = await run('exit', '3');
  assert.deepEqual([three.status, three.nativeExitCode, three.reason, three.connections], ['failed', 3, null, 1]);

  const env = await run('env', 'x');
  assert.equal(env.status, 'passed', env.reason);
  assert.doesNotMatch(env.log, /[0-9a-f]{48}/, 'the command never sees the word that marks the answers');

  const left = await run('leave', 'x');
  assert.equal(left.status, 'passed', left.reason);
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(fs.existsSync(`${t.there}/late.js`), false, 'a process the check left behind ended with it');

  const slow = await run('sleep', 'x', { timeoutMs: 3000 });
  assert.deepEqual([slow.status, slow.reason], ['failed', 'Timed out']);
  assert.equal(slow.remote.treeAfter, t.tree, 'the record still names the tree there after a stopped run');

  const changed = await run('change', 'x');
  assert.equal(changed.nativeExitCode, 0);
  assert.equal(changed.status, 'failed');
  assert.match(changed.reason, /uncommitted changes after the check: app\.js\./);
  assert.equal(changed.connections, 1);
  const refused = await run('ok', 'x');
  assert.equal(refused.nativeExitCode, null);
  assert.match(refused.reason, /has changed files that are not part of this code/);
  assert.equal(refused.connections, 1);

  git(t.there, 'checkout', '-q', '--', 'app.js');
  fs.rmSync(`${t.project}/.git/sanad-run/bound-run.mjs`);
  const before = await run('ok', 'x');
  assert.equal(before.status, 'passed', before.reason);
  assert.equal(before.connections, 5, 'the one connection tried, then the tree, the tool, the run and the tree, as before');
});
