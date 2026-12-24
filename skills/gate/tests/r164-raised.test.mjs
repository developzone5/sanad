import './safe-env.mjs';
// 2026-12-20 (owner, 1.6.4 item 8): "pc2 speed. Start each pc2 job with its whole process tree at above-normal priority.
// Measured on pc2: 26.7 s at normal, 19.3 s raised; raising only the first process did not help. Touch no other process."
// These tests pin: a run on a Windows second PC goes through raised-run.mjs there (the line encoded, the tool in the clone's
// .git folder, which remote-sync.sh fills with exactly the tool and what it imports); the proof sends --above-normal to its
// copy there; and on Windows the job box with SANAD_JOB_PRIORITY=abovenormal raises the command and a process the command
// starts (a grandchild of the box), while a process outside the box keeps its priority. Without the value nothing changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const remoteDir = path.join(here, '..', '..', '..', 'scripts', 'remote');
// Loaded inside the tests, so on code without the tool each test fails on its own assertion.
const tool = async () => { try { return await import(pathToFileURL(path.join(scripts, 'raised-run.mjs')).href); } catch (e) { assert.fail('raised-run.mjs: ' + e.message); } };
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r164-raised-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const mine = [];
test.after(async () => {
  for (const c of mine) if (c.exitCode === null) { try { c.kill(); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 300));
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* a helper still ends within 30 s */ }
});

test('[1.6.4 item 8] a line for a Windows second PC goes to the raise tool in the clone, encoded; anything else is unchanged', async () => {
  const t = await tool();
  const line = 'set "PATH=C:\\n;%PATH%" && cd /d C:\\r\\App-sanad-x-1a2b3c\\web && npm test -- --run "a b"';
  const raised = t.raisedLine(line, { node: 'C:/tools/node/node.exe', project: 'C:/r/App' });
  // 2026-12-22 (review of 1.6.5): the line first checks that the tool there is this Sanad's own file (checkedStart), then starts it.
  const m = /^"C:\\tools\\node\\node\.exe" -e "[^"]+" "C:\\r\\App\\\.git\\sanad-run" raised-run\.mjs,[\w.,-]+ [0-9a-f]{64} raised-run\.mjs "[^"]+" ([A-Za-z0-9+/=]+)$/.exec(raised);
  assert.ok(m, raised);
  assert.equal(t.lineOf(m[1]), line, 'the line there is the line as written');
  assert.equal(t.raisedLine(line, { node: 'node', project: '/srv/app' }), line, 'a POSIX clone: unchanged');
  assert.equal(t.raisedLine(line, { node: 'node', project: 'C:/r/A%B%' }), line, 'a path with a sign cmd.exe reads: unchanged');
  assert.equal(t.raisedLine('x'.repeat(7000), { node: 'node', project: 'C:/r/App' }), 'x'.repeat(7000), 'too long for cmd.exe once encoded: unchanged');
  assert.equal(t.lineOf('not base64!'), '');
});

test('[1.6.4 item 8] remote-sync.sh sends exactly the raise tool and the files it imports to the clone there', async () => {
  const t = await tool();
  const names = t.raisedTools(scripts);
  // 2026-12-21 (1.6.5 item 12): help.mjs (and is-main.mjs) answer --help for raised-run.mjs and win-command.mjs.
  assert.deepEqual(names, ['raised-run.mjs', 'win-job.mjs', 'help.mjs', 'win-command.mjs', 'git-bash.mjs', 'is-main.mjs']);
  const sync = fs.readFileSync(path.join(remoteDir, 'remote-sync.sh'), 'utf8');
  // 2026-12-22 (1.6.5): `copy` is remote-sync.sh's own scp, and bound-run.mjs goes with the list.
  const line = sync.split('\n').find((l) => /\bcopy -q .*raised-run\.mjs/.test(l));
  assert.ok(line, 'remote-sync.sh copies raised-run.mjs');
  for (const n of [...names, 'bound-run.mjs']) assert.ok(new RegExp(`\\b${n.replace('.', '\\.')}\\b`).test(line), `${n} is copied`);
  assert.match(line, /\$run_dir\//);
  assert.match(sync, /run_dir="\$rrepo\/\.git\/sanad-run"/);
  // The files copied there never import second-pc.mjs or notes.mjs statically.
  for (const n of names) assert.doesNotMatch(fs.readFileSync(path.join(scripts, n), 'utf8'), /^\s*import\b[^;]*from\s+['"][^'"]*(?:second-pc|notes)\.mjs['"]/m, n);
});

test('[1.6.4 item 8] the proof sends --above-normal to its copy on a Windows second PC, which sets the box\'s priority value', () => {
  const proof = fs.readFileSync(path.join(scripts, 'red-proof.mjs'), 'utf8');
  // assert.ok with a short message: a failed match would print the whole tool, whose text the proof reads as a host failure.
  assert.ok(/'--local', \.\.\.\(windows \? \['--above-normal'\] : \[\]\)/.test(proof), 'red-proof.mjs sends --above-normal to its copy on a Windows second PC');
  assert.ok(/if \(opts\.includes\('--above-normal'\)\) process\.env\.SANAD_JOB_PRIORITY = 'abovenormal';/.test(proof), 'red-proof.mjs sets the box\'s priority value on --above-normal');
});

// A command run in the job box (spawnInJob) that starts a grandchild; each prints its own priority once the box had time to
// raise it (os.getPriority: -7 is above normal on Windows). A sleeper outside the box is read too. The starting priority
// is this test's own (BASE): a CI runner starts it below normal (10), a desktop at normal (0); children inherit it.
const WIN = process.platform === 'win32';
const BASE = os.getPriority();
const GRANDCHILD = "const os=require('os');const b=Number(process.argv[1]);let n=0;const t=setInterval(()=>{if(os.getPriority()!==b||++n>40){clearInterval(t);console.log('grandchild '+os.getPriority())}},50);";
const CHILD = `const {spawnSync}=require('child_process');const os=require('os');const g=spawnSync(process.execPath,['-e',${JSON.stringify(GRANDCHILD)},String(${BASE})],{encoding:'utf8'});console.log('child '+os.getPriority());process.stdout.write(g.stdout);`;
async function boxed(env) {
  const { spawnInJob } = await import(pathToFileURL(path.join(scripts, 'win-job.mjs')).href);
  const child = spawnInJob([process.execPath, '-e', CHILD], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  mine.push(child);
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const code = await new Promise((r) => child.on('close', r));
  return { code, out };
}

test('[1.6.4 item 8] Windows: the box raises the command and a process it starts to above normal; a process outside it is untouched', { skip: !WIN && 'priority classes are Windows\'; the second PC runs Windows' }, async () => {
  const outside = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true });
  mine.push(outside);
  const r = await boxed({ ...process.env, SANAD_JOB_PRIORITY: 'abovenormal' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^child -7$/m, r.out);
  assert.match(r.out, /^grandchild -7$/m, 'a process the command started is raised too: ' + r.out);
  assert.equal(os.getPriority(outside.pid), BASE, 'a process outside the box keeps its priority');
  assert.equal(os.getPriority(), BASE, 'the test itself keeps its priority');
});

// 2026-12-20 (owner, finish of 1.6.4): "check whether a Windows job priority-class limit can replace the 100 ms raising loop;
// use it if it works without admin rights". It does (measured here and on the second PC, both without admin rights): the
// class is a limit of the box itself, so a process has it from its first instruction. The loop left each new process at
// normal priority until its next look, so a run of many short programs (bash, git) was hardly raised at all.
const TREE = "const os=require('os'),{spawnSync}=require('child_process');const d=Number(process.argv[1]);console.log('level '+d+' '+os.getPriority());if(d<3){process.stdout.write(spawnSync(process.execPath,['-e',process.env.TREE,String(d+1)],{encoding:'utf8'}).stdout)}else{os.setPriority(0,0);console.log('asked for normal '+os.getPriority())}";
test('[1.6.4 item 8] Windows: every process of the tree is above normal from its first instruction, and none can leave it', { skip: !WIN && 'priority classes are Windows\'' }, async () => {
  const { spawnInJob } = await import(pathToFileURL(path.join(scripts, 'win-job.mjs')).href);
  const child = spawnInJob([process.execPath, '-e', TREE, '0'], { cwd: root, env: { ...process.env, TREE, SANAD_JOB_PRIORITY: 'abovenormal' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  mine.push(child);
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  assert.equal(await new Promise((r) => child.on('close', r)), 0, out);
  assert.deepEqual(out.trim().split(/\r?\n/), ['level 0 -7', 'level 1 -7', 'level 2 -7', 'level 3 -7', 'asked for normal -7']);
});

test('[1.6.4 item 8] Windows: without the value the box leaves every priority as it is (this PC\'s runs)', { skip: !WIN && 'priority classes are Windows\'' }, async () => {
  const env = { ...process.env };
  delete env.SANAD_JOB_PRIORITY;
  const r = await boxed(env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`^child ${BASE}$`, 'm'), r.out);
  assert.match(r.out, new RegExp(`^grandchild ${BASE}$`, 'm'), r.out);
});
