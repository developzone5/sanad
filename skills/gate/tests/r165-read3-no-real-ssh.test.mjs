import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (third review of 1.6.5): "No test may touch the real second PC." A test repository whose host's name can never exist
// (.invalid) was let through to the real ssh, and the next try went to a saved address, which can be a real one. In a test run only
// an ssh and an scp inside the temp folder are started, and only a made-up address counts. The "real" ssh here is a copy of Node in
// a folder outside the child's own temp folder: it reaches no machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-no-real-ssh-')));
const state = path.join(root, 'state');
process.env.SANAD_STATE_DIR = state;
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const remoteDir = path.resolve(scripts, '..', '..', '..', 'scripts', 'remote');
const { realSshInTest } = await import('../scripts/test-ssh.mjs');
const { savedAddresses, syncedVia } = await import('../scripts/saved-address.mjs');
const { taskOf } = await import('../../../scripts/remote/task-folder.mjs');
const HOST = 'second-pc-test.invalid';
const windowsOnly = { skip: process.platform !== 'win32' && 'elsewhere every folder a test may write to counts as the temp folder' };

let n = 0;
function repository() {
  const repo = path.join(root, `repo-${++n}`);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); } };
  fs.mkdirSync(repo);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  write({ 'app.cjs': 'module.exports = 1;\n', 'check.cjs': 'process.exit(0);\n', 'compose.yml': 'services:\n  db:\n    image: postgres:16-alpine\n', 'web/package.json': '{"name":"web","devDependencies":{"eslint":"^9.0.0"}}\n', 'web/a.js': 'export const a = 1;\n' });
  git('add', '-A'); git('commit', '-qm', 'base'); git('checkout', '-q', '-b', 'task');
  write({ 'app.cjs': 'module.exports = 2;\n', 'web/a.js': 'export const a = 2;\n' });
  git('commit', '-qam', 'change');
  git('config', 'sanad.remoteHost', HOST); git('config', 'sanad.remoteRepo', 'C:/r/App');
  return { repo, git };
}

test('[1.6.5 read 3] a host whose name cannot exist does not let the real ssh through; a file copy needs its own stand-in', () => {
  assert.equal(realSshInTest({ ssh: '/usr/bin/ssh', host: HOST }), true, 'the real program, whatever the host');
  const own = path.join(root, 'own'), ssh = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
  fs.mkdirSync(own);
  fs.writeFileSync(path.join(own, ssh), '', { mode: 0o755 });
  assert.equal(realSshInTest({ ssh: path.join(own, ssh), host: 'a-real-name' }), false, 'control: a stand-in in the temp folder is asked');
});

test('[1.6.5 read 3] in a test run only an address that no machine can have is ever used', () => {
  const { repo, git } = repository();
  for (const a of ['10.1.2.3', 'pc.lan', '192.0.2.7', 'second-pc-address.invalid', '192.0.2.7.example.com']) git('config', '--add', 'sanad.remoteAddress', a);
  assert.deepEqual(savedAddresses(repo), ['192.0.2.7', 'second-pc-address.invalid']);
  assert.deepEqual([syncedVia('VIA saved-address-1', repo), syncedVia('VIA saved-address-3', repo)], ['', '192.0.2.7'], 'the place in the list stays the one the sync counted');
});

test('[1.6.5 read 3] no tool starts the real ssh or scp in a test run: the load, the setup, the copy, a check, a proof, a review', windowsOnly, () => {
  const real = path.join(root, 'real'), temp = path.join(root, 'child-temp'), own = path.join(temp, 'bin'), dir = path.join(root, 'stand-in-scripts'), ran = path.join(real, 'ran');
  for (const d of [real, temp, own, dir]) fs.mkdirSync(d);
  for (const name of ['ssh.exe', 'scp.exe']) fs.copyFileSync(process.execPath, path.join(real, name));
  fs.writeFileSync(path.join(own, 'ssh'), '#!/usr/bin/env bash\necho ok\n', { mode: 0o755 });
  // The sync says the copy is there, as a test's stand-in does.
  fs.writeFileSync(path.join(dir, 'remote-sync.sh'), `#!/usr/bin/env bash\necho "SYNCED ${HOST} $(git rev-parse HEAD) tree $(git rev-parse HEAD^{tree})"\n`);
  const { repo } = repository();
  askSecondPc(repo, { state });
  const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), gitRoot = path.resolve(exec, '..', '..', '..');
  const tools = path.join(gitRoot, 'usr', 'bin'), system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  // No folder of the PATH holds this PC's own ssh before the copies above.
  Object.assign(env, { TEMP: temp, TMP: temp, LOCALAPPDATA: temp, NODE_TEST_CONTEXT: 'child', SANAD_STATE_DIR: state, SANAD_TEST_LOAD_HERE: '0', PATH: [real, path.join(gitRoot, 'cmd'), path.dirname(process.execPath), system].join(path.delimiter) });
  const run = (args, more = {}) => { const r = spawnSync(process.execPath, args, { cwd: repo, env: { ...env, ...more }, encoding: 'utf8', windowsHide: true }); return `${r.stdout}${r.stderr}`; };
  const url = (f) => JSON.stringify(pathToFileURL(f).href);
  const ask = (code) => run(['--input-type=module', '-e', code]);

  const load = ask(`const { loadThere } = await import(${url(path.join(scripts, 'place-run.mjs'))}); console.log(JSON.stringify(loadThere(['-o', 'BatchMode=yes', '${HOST}'], { windows: true })));`);
  assert.match(load, /^\{"answered":false,"cpu":null,"inTest":true\}$/m, load);

  // The copy: its ssh is a stand-in, its scp is not.
  const copy = spawnSync(path.join(tools, 'bash.exe'), [path.join(remoteDir, 'remote-sync.sh')], { cwd: repo, env: { ...env, PATH: [own, real, tools, env.PATH].join(path.delimiter) }, encoding: 'utf8', windowsHide: true });
  assert.match(copy.stdout, /^NO-REMOTE: a test run never reaches the real second PC/m, copy.stdout + copy.stderr);
  assert.equal(copy.status, 3);

  // A check whose spec names the ssh program itself.
  const folder = taskOf(repo).folder.replace(/\//g, '\\'), spec = path.join(root, 'spec.json');
  fs.writeFileSync(spec, JSON.stringify({ executable: path.join(real, 'ssh.exe'), args: ['-e', `require('node:fs').appendFileSync(${JSON.stringify(ran)}, 'x')`, HOST, `cd /d ${folder} && node check.cjs`], cwd: repo, outputRoot: path.join(root, 'out'), timeoutMs: 120000 }));
  const check = run([path.join(scripts, 'evidence.mjs'), '--spec', spec], { SANAD_TEST_LOAD_THERE: '0' });
  assert.equal(fs.existsSync(ran), false, check);
  assert.match(check, /Cannot read the code on the test machine \(second-pc-test\.invalid\) before the check\./, check);

  const proof = run([path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--', 'node', 'check.cjs'], { SANAD_REMOTE_DIR: dir });
  assert.match(proof, /^RED-PROOF: SETUP ✗ — a test run never reaches the real second PC/m, proof);

  const review = ask(`const { preReview } = await import(${url(path.join(scripts, 'pre-review.mjs'))}); const r = await preReview({ repo: ${JSON.stringify(repo)}, base: 'main', node: process.execPath, remote: { host: '${HOST}', repo: 'C:/r/App-x', node: 'node' }, noCache: true, part: 'code', sync: () => ({ ok: true }) }); console.log(r.text);`);
  assert.match(review, /✗ lint web .*NOT RUN\n\s+not run on second-pc-test\.invalid: a test run never reaches the real second PC/, review);

  const services = ask(`const { servicesUp } = await import(${url(path.join(scripts, 'review-services.mjs'))}); console.log(servicesUp({ notes: ${JSON.stringify(path.join(root, 'notes'))}, id: 'pr-1', repo: ${JSON.stringify(repo)}, file: 'compose.yml', place: { where: 'second-pc' }, ask: () => ({ on: true, host: '${HOST}' }) }).line);`);
  assert.match(services, /the second-PC check does not allow the second PC now; nothing was sent there/, services);
});
