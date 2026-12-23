import './safe-env.mjs';
// 2026-12-22 (third review of 1.6.5): two files beside a run's own record.
//   - the run again of a suite that timed out was written to its file with the second PC's saved address in it;
//   - the suite of a session with no task was compared with the base of another task, whose task.json lay in the folder that all
//     runs share.
// No machine is asked: `ssh` is this test's own stand-in, and the address is a made-up one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { retireTimeouts } from '../scripts/evidence.mjs';
import { prepare, taskOf } from '../../../scripts/remote/task-folder.mjs';
import { RUN_THERE } from './second-pc-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), scripts = path.join(here, '..', 'scripts'), WINDOWS = process.platform === 'win32';
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-saved-'))));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
// The owner's own session, as the launcher's variables say it.
for (const k of ['ORCA_BOT_TOOLS_TOKEN', 'ORCA_AGENT_SESSION_ID', 'ORCA_TERMINAL_HANDLE', 'ORCA_USER_DATA_PATH', 'SANAD_TEST_SECOND_PC']) delete process.env[k];
Object.assign(process.env, { CLAUDE_CODE_SESSION_ID: '', SANAD_PROJECTS_DIR: `${root}/projects`, SANAD_CODEX_DIR: `${root}/codex`, SANAD_STATE_DIR: `${root}/state`, SANAD_CHECK_LOCK_DIR: `${root}/locks` });
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(`${dir}/${f}`), { recursive: true }); fs.writeFileSync(`${dir}/${f}`, text); } };
let n = 0;
function repository(files) {
  const repo = `${root}/repo${++n}`;
  fs.mkdirSync(repo);
  git(repo, 'init', '-q'); git(repo, 'config', 'core.autocrlf', 'false');
  write(repo, files); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'update-ref', 'refs/remotes/origin/staging', 'HEAD');
  return repo;
}

// ---- the file of a run again ----

const ADDRESS = 'second-pc-address.invalid', SLOW = 'src/export.test.ts';
test('[1.6.5 read 3] the file of a run again holds no saved address, and the run itself still goes by it', async () => {
  const repo = repository({ [SLOW]: 'it("x")\n', 'src/feature.ts': 'export const on = false;\n' });
  git(repo, 'config', 'sanad.remoteAddress', ADDRESS);
  write(repo, { 'src/feature.ts': 'export const on = true;\n' });
  const logs = `${root}/logs`;
  write(logs, { 'stdout.log': ` ❯ ${SLOW} (2 tests | 1 failed) 5123ms\n Test Files  1 failed | 3 passed (4)\n      Tests  1 failed | 9 passed (10)\n`,
    'stderr.log': `\n⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\n\n FAIL  ${SLOW} > export > builds the sheet\nError: Test timed out in 5000ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".\n ❯ ${SLOW}:41:3\n\n⎯⎯⎯[1/1]⎯\n` });
  const receipt = { runId: 'r1', status: 'failed', nativeExitCode: 1, reason: null, signal: null, stdout: `${logs}/stdout.log`, stderr: `${logs}/stderr.log`, source: { toplevel: repo, treeBefore: 'aaaa', treeAfter: 'aaaa' } };
  const spec = { executable: 'ssh', args: ['-o', 'BatchMode=yes', '-o', `HostName=${ADDRESS}`, 'pc2', 'cd /d C:\\r\\App-x && npx vitest run'], cwd: repo, outputRoot: root, secrets: ['my-own-word', ADDRESS] };
  const ran = [];
  const r = await retireTimeouts({ receipt, spec, specArg: `${root}/suite.json`, script: 'C:/p/evidence.mjs', run: async (s) => { ran.push(s); return { status: 'failed', nativeExitCode: 1, runId: 'r2' }; } });
  assert.ok(r, 'control: the run again was made');
  assert.ok(ran[0].args.includes(`HostName=${ADDRESS}`), 'ssh gets the real one');
  assert.ok(ran[0].secrets.includes(ADDRESS), 'and it is still masked in that run\'s logs');
  const file = fs.readFileSync(`${root}/suite-rerun-timeouts.json`, 'utf8');
  assert.ok(!file.includes(ADDRESS), file);
  assert.deepEqual([JSON.parse(file).args, JSON.parse(file).secrets], [['-o', 'BatchMode=yes', 'pc2', ran[0].args.at(-1)], ['my-own-word']], 'everything else is in it');
});

// ---- the base of a suite with no task ----

// The stand-in second PC of the suite (as in r165-read2-no-task): `cd /d <folder> && <a node command, or the look at the tree>`,
// run for real in this test's own folder.
const PC2 = `const fs = require('node:fs'), cp = require('node:child_process'), line = process.argv.at(-1), R = process.env.R165_PC2;
const map = (s) => s.replace(/[A-Za-z]:[\\\\/]R(?=[\\\\/])/g, R).replace(/\\\\/g, '/'), m = /^cd \\/d ("[^"]+"|\\S+) && ([\\s\\S]*)$/.exec(line);
if (!m) process.exit(1);
const dir = map(m[1].replace(/"/g, '')), rest = m[2], env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
if (rest.startsWith('git rev-parse HEAD^^{tree}')) { const g = (...a) => cp.execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }); process.stdout.write(g('rev-parse', 'HEAD^{tree}') + g('diff', 'HEAD', '--name-status', '--no-renames')); process.exit(0); }
const words = (rest.match(/"[^"]*"|\\S+/g) || []).map((w) => map(w.replace(/"/g, ''))), args = words.slice(1);
if (words[0] !== 'node' && !/task-folder\\.mjs$/.test(args[0] || '')) process.exit(1);
${RUN_THERE}
runThere(process.execPath, args, { cwd: dir, env });`;

test('[1.6.5 read 3] the suite of a session with no task is compared with that session\'s own base, whatever task.json lies in the shared folder', async () => {
  const ssh = `${root}/${WINDOWS ? 'ssh.exe' : 'ssh'}`;
  fs.copyFileSync(process.execPath, ssh);
  if (!WINDOWS) fs.chmodSync(ssh, 0o755);
  const head = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
  const project = 'C:/R/App', local = (p) => p.replace(/^C:\/R/, `${root}/pc2`);
  const repo = repository({ 'lib.mjs': 'export const add = (a, b) => a + b;\n', 'lib.test.mjs': `${head}import { add } from './lib.mjs';\ntest('adds two numbers', () => { assert.equal(add(1, 2), 3); });\n`,
    'old.test.mjs': `${head}test('the promo ends', () => { assert.equal(1, 2); });\n` });
  git(repo, 'config', 'sanad.remoteHost', 'pc2'); git(repo, 'config', 'sanad.remoteRepo', project);
  git(repo, 'config', 'sanad.suite', 'node --test lib.test.mjs old.test.mjs');
  const base = git(repo, 'rev-parse', '--short=7', 'HEAD');
  write(repo, { 'lib.mjs': 'export const add = (a, b) => a - b;\n' }); git(repo, 'commit', '-qam', 'the change');
  // The other task's base holds this session's change already.
  git(repo, 'branch', 'another-task');
  write(repo, { 'other.txt': 'x\n' }); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'more');
  const t = taskOf(repo);
  fs.mkdirSync(`${root}/pc2`);
  git(root, '-c', 'core.autocrlf=false', 'clone', '-q', repo, local(project));
  fs.copyFileSync(path.join(here, '..', '..', '..', 'scripts', 'remote', 'task-folder.mjs'), `${local(project)}/.git/sanad-task-folder.mjs`);
  assert.equal(prepare({ project: local(project), folder: local(t.folder), name: t.name, commit: git(repo, 'rev-parse', 'HEAD'), owner: repo, machine: 'here' }, () => {}), 0);
  const shared = `${root}/out-shared`, theirs = JSON.stringify({ base: 'another-task' });
  write(shared, { 'task.json': theirs, 'old-failures.json': 'theirs\n' });
  write(root, { 'spec.json': JSON.stringify({ executable: ssh, args: ['-e', PC2, 'pc2', `cd /d ${t.folder} && node --test lib.test.mjs old.test.mjs`], cwd: repo, outputRoot: shared, timeoutMs: 120000 }) });
  const out = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(scripts, 'evidence.mjs'), '--spec', `${root}/spec.json`], { env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8', R165_PC2: `${root}/pc2`, SANAD_TEST_LOAD_HERE: '0', SANAD_TEST_LOAD_THERE: '5' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (d) => { text += d; }); child.stderr.on('data', (d) => { text += d; });
    child.on('close', () => resolve(text));
  });
  assert.match(out, new RegExp(`^OLD FAILURE: old\\.test\\.mjs — .* the base commit ${base} on pc2 `, 'm'), out);
  assert.match(out, /^FROM THIS CHANGE: lib\.test\.mjs — /m, out);
  assert.deepEqual([fs.readFileSync(`${shared}/task.json`, 'utf8'), fs.readFileSync(`${shared}/old-failures.json`, 'utf8'), fs.existsSync(`${shared}/evidence`)], [theirs, 'theirs\n', false], 'the other task\'s files are as they were');
});
