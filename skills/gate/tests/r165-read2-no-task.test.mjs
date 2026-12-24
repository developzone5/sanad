import './safe-env.mjs';
// 2026-12-22 (review of 1.6.5): the owner's own session with no task uses the second PC too. Two parts of it asked for a task:
//   - a .NET proof with a saved database container started that database for a task, so without one it failed beside a
//     healthy database: it runs on this PC now, and one line says why;
//   - a suite that failed there was known as the suite only from a task, so its old failures were never looked at.
// No machine is asked: the scripts of the second PC, and `ssh` itself, are this test's own stand-ins.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepare, taskOf } from '../../../scripts/remote/task-folder.mjs';
import { RUN_THERE, askSecondPc } from './second-pc-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), scripts = path.join(here, '..', 'scripts');
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-no-task-'))));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
// The owner's own session, as the launcher's variables say it.
for (const k of ['ORCA_BOT_TOOLS_TOKEN', 'ORCA_AGENT_SESSION_ID', 'ORCA_TERMINAL_HANDLE', 'ORCA_USER_DATA_PATH', 'SANAD_TEST_SECOND_PC']) delete process.env[k];
Object.assign(process.env, { CLAUDE_CODE_SESSION_ID: '', SANAD_PROJECTS_DIR: `${root}/projects`, SANAD_CODEX_DIR: `${root}/codex`, SANAD_STATE_DIR: `${root}/state`, SANAD_CHECK_LOCK_DIR: `${root}/locks` });
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(`${dir}/${f}`), { recursive: true }); fs.writeFileSync(`${dir}/${f}`, text); } };
const run = (args, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, args, { env: { ...process.env, NODE_TEST_CONTEXT: 'child-v8', ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve({ code, out }));
});
let n = 0;
function repository(files, project) {
  const repo = `${root}/repo${++n}`;
  fs.mkdirSync(repo);
  git(repo, 'init', '-q'); git(repo, 'config', 'core.autocrlf', 'false');
  write(repo, files); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
  git(repo, 'update-ref', 'refs/remotes/origin/staging', 'HEAD');
  git(repo, 'config', 'sanad.remoteHost', 'pc2'); git(repo, 'config', 'sanad.remoteRepo', project);
  return repo;
}

test('[review of 1.6.5] a .NET proof with a database container runs on this PC when the session has no task, and says why; with a task it goes there', async () => {
  const calls = `${root}/calls.txt`, remote = `${root}/remote`;
  const note = (name) => `#!/usr/bin/env bash\necho "${name}" >> '${calls}'\n`;
  write(remote, { 'remote-preflight.sh': note('preflight') + 'echo "FAILED: not recorded"\nexit 1\n', 'remote-sync.sh': note('sync') + 'echo "FAILED: the stand-in stops here"\nexit 1\n' });
  const repo = repository({ 'A/A.cs': 'class A {}\n', 'A.Tests/A.Tests.csproj': '<Project/>\n' }, 'C:/r/App');
  git(repo, 'config', 'sanad.remoteDbContainer', 'shop-db');
  // `dotnet` is a program of this test: the proof here must not need the real one.
  write(`${root}/bin`, { 'dotnet.cmd': '@exit /b 0\r\n', dotnet: '#!/bin/sh\nexit 0\n' });
  fs.chmodSync(`${root}/bin/dotnet`, 0o755);
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const proof = () => run([path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--base', 'HEAD', '--old', 'HEAD', '--files', 'A/A.cs', '--timeout-min', '5', '--', 'dotnet', 'test', 'A.Tests/A.Tests.csproj'],
    { SANAD_REMOTE_DIR: remote, SANAD_TEST_LOAD_HERE: '0', SANAD_TEST_LOAD_THERE: '5', [key]: `${root}/bin${path.delimiter}${process.env[key]}` });
  const said = () => { try { return fs.readFileSync(calls, 'utf8'); } catch { return ''; } };
  const alone = await proof();
  assert.match(alone.out, /^RED-PROOF: PLACED: this PC — no task, so the database there cannot be started for this proof$/m, alone.out);
  assert.equal(said(), '', 'nothing was asked of the second PC');
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR, notes: `${root}/notes-proof`, merged: true });
  const task = await proof();
  assert.doesNotMatch(task.out, /no task, so the database/, task.out);
  assert.match(said(), /sync/, 'with a task the proof goes there, as before: ' + task.out);
});

// The stand-in second PC of the suite: `cd /d <folder> && <a node command, or the look at the tree>`, run for real in this
// test's own folder.
const PC2 = `const fs = require('node:fs'), cp = require('node:child_process'), line = process.argv.at(-1), R = process.env.R165_PC2;
const map = (s) => s.replace(/[A-Za-z]:[\\\\/]R(?=[\\\\/])/g, R).replace(/\\\\/g, '/'), m = /^cd \\/d ("[^"]+"|\\S+) && ([\\s\\S]*)$/.exec(line);
if (!m) process.exit(1);
const dir = map(m[1].replace(/"/g, '')), rest = m[2], env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
if (rest.startsWith('git rev-parse HEAD^^{tree}')) { const g = (...a) => cp.execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }); process.stdout.write(g('rev-parse', 'HEAD^{tree}') + g('diff', 'HEAD', '--name-status', '--no-renames')); process.exit(0); }
const words = (rest.match(/"[^"]*"|\\S+/g) || []).map((w) => map(w.replace(/"/g, ''))), args = words.slice(1);
if (words[0] !== 'node' && !/task-folder\\.mjs$/.test(args[0] || '')) process.exit(1);
${RUN_THERE}
runThere(process.execPath, args, { cwd: dir, env });`;

test('[review of 1.6.5] a suite that failed there in a session with no task has its old failures compared, and stays failed', async () => {
  const ssh = `${root}/${process.platform === 'win32' ? 'ssh.exe' : 'ssh'}`;
  fs.copyFileSync(process.execPath, ssh);
  if (process.platform !== 'win32') fs.chmodSync(ssh, 0o755);
  const head = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
  const project = 'C:/R/App', local = (p) => p.replace(/^C:\/R/, `${root}/pc2`);
  const repo = repository({ 'lib.mjs': 'export const add = (a, b) => a + b;\n', 'lib.test.mjs': `${head}import { add } from './lib.mjs';\ntest('adds two numbers', () => { assert.equal(add(1, 2), 3); });\n`,
    'old.test.mjs': `${head}test('the promo ends', () => { assert.equal(1, 2); });\n` }, project);
  write(repo, { 'lib.mjs': 'export const add = (a, b) => a - b;\n' }); git(repo, 'commit', '-qam', 'the change');
  const t = taskOf(repo);
  assert.ok(t && t.folder, 'the session with no task has its folder there');
  fs.mkdirSync(`${root}/pc2`);
  git(root, '-c', 'core.autocrlf=false', 'clone', '-q', repo, local(project));
  fs.copyFileSync(path.join(here, '..', '..', '..', 'scripts', 'remote', 'task-folder.mjs'), `${local(project)}/.git/sanad-task-folder.mjs`);
  assert.equal(prepare({ project: local(project), folder: local(t.folder), name: t.name, commit: git(repo, 'rev-parse', 'HEAD'), owner: repo, machine: 'here' }, () => {}), 0);
  const suite = async (out) => {
    write(root, { 'spec.json': JSON.stringify({ executable: ssh, args: ['-e', PC2, 'pc2', `cd /d ${t.folder} && node --test lib.test.mjs old.test.mjs`], cwd: repo, outputRoot: `${root}/${out}`, timeoutMs: 120000 }) });
    return run([path.join(scripts, 'evidence.mjs'), '--spec', `${root}/spec.json`], { R165_PC2: `${root}/pc2`, SANAD_TEST_LOAD_HERE: '0', SANAD_TEST_LOAD_THERE: '5' });
  };
  const plain = await suite('out-plain');
  assert.notEqual(plain.code, 0, plain.out);
  assert.doesNotMatch(plain.out, /^OLD FAILURE/m, 'a command the repository does not name as its suite is no suite');
  git(repo, 'config', '--local', 'sanad.suite', 'node --test lib.test.mjs old.test.mjs');
  const r = await suite('out-suite');
  assert.match(r.out, /^OLD FAILURE: old\.test\.mjs — fails alone on pc2 .* and alone on the base commit [0-9a-f]{7} on pc2 .*; the suite stays failed$/m, r.out);
  assert.match(r.out, /^FROM THIS CHANGE: lib\.test\.mjs — fails alone on pc2/m, r.out);
  assert.notEqual(r.code, 0);
  assert.equal(JSON.parse(/^CHECK_COMPLETED (.*)$/m.exec(r.out)[1]).status, 'failed');
});
