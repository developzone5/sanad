import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (owner, 1.6.5 addition U): "Do not make the final checks wait for each other. ... the full proof [is refused]
// before and during the first review round. It allows it from the moment the last re-check starts, on the same commit. The
// re-check, the full proof and any full suite owed locally start together, on the second PC when it is available, within its
// core limit. ... 'ready' still needs all of them passed on the final tree."
// The rule is read from the steps with facts of this test's own, and once from the real tools in child processes: temp
// repositories, notes, homes and state folders only. The runs side by side are real ones that leave their times in a log.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as steps from '../scripts/steps.mjs';
import * as cores from '../scripts/cores.mjs';
import * as evidence from '../scripts/evidence.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-together-')));
const slash = (p) => String(p).replace(/\\/g, '/');
const url = (name) => JSON.stringify(pathToFileURL(path.join(scripts, name)).href);
const drops = [];
test.after(async () => {
  await Promise.all(drops.map((drop) => drop()));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const exec = (args, opts) => new Promise((done) => {
  const child = spawn(process.execPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 240000, ...opts });
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
  child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
  child.on('error', (e) => done({ code: null, out, err: err + e.message }));
  child.on('close', (code) => done({ code, out, err }));
});
/** The environment of a session on this PC: a home, a state folder and no mark of the test runner. */
function ownEnv(dir, more = {}) {
  const home = path.join(dir, 'home'), state = path.join(dir, 'state');
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(state, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, SANAD_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: '', ...more };
  for (const k of ['SANAD_PROJECTS_DIR', 'SANAD_CODEX_DIR', 'NODE_TEST_CONTEXT', 'NODE_V8_COVERAGE', 'SANAD_MACHINE_HELD', 'SANAD_BESIDE', 'SANAD_CORES']) delete env[k];
  return env;
}
function gitRepo(dir, env) {
  fs.mkdirSync(dir, { recursive: true });
  const git = (...a) => { const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, env }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  return git;
}

// ---- the rule, from facts -------------------------------------------------------------------------------------------

const FIRST = { round: 1, kind: 'full', commit: 'h1' }, RECHECK = { round: 2, kind: 'recheck', commit: 'h2' };
const SUITE = 'node /g/evidence.mjs --spec /n/evidence/auto-suite.json', SIDE = 'node /g/evidence.mjs --spec /n/evidence/auto-tests-server.json';
const FIXED = { n: 1, kind: 'Bug', text: 'x', state: 'fixed' };
/** The re-check of the last fix reads this commit now, and every round before it is in. */
function facts(over = {}) {
  const base = {
    lane: 'big', size: 'big', testsOnly: false, round: 2, stop: 1, base: 'origin/dev', installs: [], switches: {}, quick: null,
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true }, open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [FIRST, RECHECK], lastPin: RECHECK, pinAtHead: true, reviewReported: false, otherRead: null, unread: [],
    roundsIn: true, earlierUnread: [], promiseWhy: 'no report for this commit yet', promiseRuns: true,
    proof: { done: false, early: false, redCheck: true, breaks: 0, entries: 0, progress: [], logs: [] }, checks: { beforeProof: true },
    suite: { done: false, receipt: null, ci: '', mark: 'dotnet test', run: SUITE, runs: [], focused: true, focusedRun: SIDE, focusedRuns: [SIDE] },
    notes: { known: true, all: [FIXED], open: [] }, decisions: [], pushed: false, selfRead: 'h2', restsOn: { ok: true }, promises: { ok: true },
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? { ...base[k], ...v } : v;
  return base;
}
const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'c33e1cb', engine: 'claude', size: 'big', lane: 'big', sides: [{ name: 'server', cwd: '/r', test: 'dotnet test', fixFiles: ['a.cs'] }] };
const ran = (f) => steps.roundPlan(ctx, f).lines.map((l) => l.step);
const shown = (f) => steps.render(steps.due(f), ctx, f).join('\n');

test('[U] at the last re-check next prints the re-check, the whole proof and the suite together, and the round starts both', () => {
  const f = facts(), out = shown(f);
  assert.match(out, /red-proof\.mjs [^\n]*--breaks /, out);
  assert.ok(out.includes(SUITE), out);
  assert.match(out, /the re-check reads this commit now/);
  assert.match(out, /the whole proof and the suite start together/);
  assert.doesNotMatch(out, /the full suite runs after the proof|wait for the last review/);
  assert.deepEqual(ran(f).filter((s) => s === 'proof' || s === 'suite'), ['proof', 'suite']);
  // The suite is left to CI: no suite line; the proof still starts now.
  assert.deepEqual(ran(facts({ suite: { ci: 'the job "tests"' } })).filter((s) => s === 'proof' || s === 'suite'), ['proof']);
  // Every other thing not certain keeps both waiting, and the line says why.
  const waits = [
    ['a first-round reviewer has no report', { roundsIn: false }, /a round before this re-check still has a reviewer with no finished report/],
    ['the round facts are not known', { roundsIn: undefined }, /a round before this re-check still has a reviewer/],
    ['a note a fix could close is open', { notes: { open: [{ n: 2, kind: 'Bug', text: 'y' }] } }, /a review note is still open and may need a fix/],
    ['the notes cannot be read', { notes: { known: false } }, /the reviews' notes could not be read here/],
    ['a failing report nobody read', { earlierUnread: ['review-fresh.md fails the change'] }, /its notes are not read yet/],
    ['uncommitted work', { git: { clean: false } }, /there is uncommitted work/],
    ['the promise check broke on this commit', { promiseRuns: false }, /the promise check did not hold on this commit/],
    ['the re-check read another commit', { pinAtHead: false }, /the last review read another commit than this one/],
    ['the first round still reads', { pins: [{ ...FIRST, commit: 'h2' }], lastPin: { ...FIRST, commit: 'h2' }, round: 1 }, /the first review has not reported yet/],
    ['no review yet', { pins: [], lastPin: null, pinAtHead: false, round: 0 }, /no review has read this change yet/],
  ];
  for (const [name, over, why] of waits) {
    const g = facts(over);
    assert.match(steps.reviewWait(g), why, name);
    assert.deepEqual(ran(g).filter((s) => s === 'proof' || s === 'suite'), [], name);
    assert.doesNotMatch(shown(g), /red-proof\.mjs [^\n]*--breaks /, name);
  }
  // With nothing to fix there is no re-check: today's rule holds, the first review passed.
  const clean = { pins: [{ ...FIRST, commit: 'h2' }], lastPin: { ...FIRST, commit: 'h2' }, round: 1, notes: { all: [] } };
  assert.notEqual(steps.reviewWait(facts({ ...clean, reviewReported: true })), '', 'its promise check has not passed');
  assert.equal(steps.reviewWait(facts({ ...clean, reviewReported: true, promiseWhy: '' })), '');
});

// ---- the core split -------------------------------------------------------------------------------------------------

test('[U] the proof and the suite split the cores of one heavy job, and a command with no certain worker count takes no part', () => {
  assert.equal(typeof cores.shareCores, 'function', 'the core split is there');
  for (let all = 1; all <= 33; all++) for (let k = 1; k <= 4; k++) {
    const s = cores.shareCores(all, k);
    if (all < k + 1) { assert.equal(s, null, `${all} cores, ${k} proofs`); continue; }
    assert.ok(s.proof >= 1 && s.suite >= 1 && s.proof * k + s.suite === all, `${all} cores, ${k} proofs: ${JSON.stringify(s)}`);
  }
  assert.deepEqual(cores.shareCores(8), { proof: 4, suite: 4 });
  assert.deepEqual(cores.readBesideLine(cores.besideLine({ proof: 4, suite: 5 }, 9)), { suite: 5, why: '' });
  assert.deepEqual(cores.readBesideLine(cores.besideNoLine('no memory')), { suite: 0, why: 'no memory' });
  assert.equal(cores.readBesideLine('RED-PROOF: PROVED ✓'), null);
  const count = (executable, args) => { const c = evidence.besideCount({ executable, args }, 3); return c && [c.args, c.flag]; };
  const ssh = (line) => { const c = count('ssh', ['host', line]); return c && c[0][1]; };
  assert.deepEqual(count(process.execPath, ['--test', 'a.test.mjs']), [['--test', '--test-concurrency=3', 'a.test.mjs'], '--test-concurrency=3']);
  assert.deepEqual(count('dotnet', ['test', '--no-build']), [['test', '-maxcpucount:3', '--no-build'], '-maxcpucount:3']);
  assert.deepEqual(count('dotnet', ['test', '-m:2']), [['test', '-m:2'], ''], 'its own lower count is kept');
  assert.deepEqual(count('dotnet', ['test', '-m:9']), [['test', '-m:3'], '-m:3'], 'its own higher count is lowered');
  for (const [exe, args] of [['npm', ['test']], ['node', ['run-all.mjs']], ['bash', ['-c', 'dotnet test']]]) assert.equal(count(exe, args), null, `${exe} ${args.join(' ')}`);
  assert.equal(ssh('cd /d C:\\w && dotnet test "My App.sln" 2>&1'), 'cd /d C:\\w && dotnet test -maxcpucount:3 "My App.sln" 2>&1');
  assert.equal(ssh('cd /w && npx vitest run --maxWorkers=8'), 'cd /w && npx vitest run --maxWorkers=3');
  for (const line of ['cd /w && node --test', 'cd /w && dotnet test | tee log', "cd /w && dotnet test 'My App.sln'", 'cd /w && npm test']) assert.equal(ssh(line), null, line);
});

// ---- the lock -------------------------------------------------------------------------------------------------------

test('[U] only the proof and the suite of one round share this PC: every other heavy job still waits for both', async () => {
  const dir = path.join(root, 'lock'), log = path.join(dir, 'log.txt'), env = ownEnv(dir);
  const holder = path.join(dir, 'holder.mjs');
  fs.writeFileSync(holder, `import fs from 'node:fs';
const { holdTestMachine, THIS_PC } = await import(${url('test-machine-lock.mjs')});
const [name, side, ms] = process.argv.slice(2);
const free = await holdTestMachine(THIS_PC, side, name, { alone: true, stepMs: 100, say: () => {} });
const from = Date.now(); await new Promise((r) => setTimeout(r, Number(ms)));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ name, from, to: Date.now(), left: process.env.SANAD_BESIDE ?? null }) + '\\n');
free();`);
  const start = (name, side, id, ms = 2500) => exec([holder, name, side, String(ms)], { env: id ? { ...env, SANAD_BESIDE: `${id}:2` } : env });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const all = [start('before', 'check', '')];
  await wait(700);
  all.push(start('proof', 'proof', 'pair-one-1'), start('suite', 'check', 'pair-one-1'));
  await wait(700);
  all.push(start('second suite', 'check', 'pair-one-1', 300), start('other pair', 'proof', 'pair-two-2', 300), start('after', 'proof', '', 300));
  for (const r of await Promise.all(all)) assert.equal(r.code, 0, r.err);
  const jobs = Object.fromEntries(fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((j) => [j.name, j]));
  assert.equal(Object.keys(jobs).length, 6);
  const over = (a, b) => jobs[a].from < jobs[b].to && jobs[b].from < jobs[a].to;
  assert.ok(over('proof', 'suite'), `the pair runs side by side: ${JSON.stringify(jobs)}`);
  const names = Object.keys(jobs), together = [];
  for (const a of names) for (const b of names) if (a < b && over(a, b)) together.push(`${a} + ${b}`);
  assert.deepEqual(together.filter((x) => x !== 'proof + suite' && x !== 'proof + second suite'), [], 'nothing else runs beside another');
  assert.ok(!over('suite', 'second suite'), 'one suite at a time, in the pair too');
  for (const j of Object.values(jobs)) assert.equal(j.left, null, 'the pair is never handed on to what a run starts');
});

// ---- the round, with real runs --------------------------------------------------------------------------------------

const SECONDS = 4;
/** A repository whose tests each take SECONDS and log their time, and a round of one proof and one suite over it. */
function walk(name, { suite = ['--test', 'test/suite-a.test.mjs', 'test/suite-b.test.mjs'], fixed = true } = {}) {
  const dir = path.join(root, name), repo = path.join(dir, 'shop'), notes = path.join(dir, 'notes'), log = path.join(dir, 'times.txt');
  const env = ownEnv(dir, { RUN_TIMES: log }), git = gitRepo(repo, env);
  fs.mkdirSync(path.join(repo, 'src')); fs.mkdirSync(path.join(repo, 'test')); fs.mkdirSync(path.join(notes, 'evidence'), { recursive: true });
  git('config', 'sanad.cores', '4'); git('config', 'sanad.memoryFloor', '0');
  const timed = (kind, check, title = `${kind} label`) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\nimport { label } from '../src/label.mjs';\ntest('${title}', async () => {\n  const from = Date.now(); await new Promise((r) => setTimeout(r, ${SECONDS * 1000}));\n  fs.appendFileSync(process.env.RUN_TIMES, JSON.stringify({ kind: '${kind}', from, to: Date.now() }) + '\\n');\n  ${check}\n});\n`;
  const put = (file, text) => fs.writeFileSync(path.join(repo, file), text);
  put('src/label.mjs', 'export const label = () => "old";\n');
  put('test/proof.test.mjs', timed('proof', 'assert.ok(label());'));
  for (const s of ['a', 'b']) put(`test/suite-${s}.test.mjs`, timed('suite', 'assert.ok(label());'));
  put('run-suite.mjs', "import { spawnSync } from 'node:child_process';\nprocess.exitCode = spawnSync(process.execPath, ['--test', 'test/suite-a.test.mjs'], { stdio: 'inherit' }).status;\n");
  git('add', 'src', 'test', 'run-suite.mjs'); git('commit', '-q', '-m', 'base'); git('switch', '-qc', 'fix');
  put('src/label.mjs', `export const label = () => "${fixed ? 'new' : 'wrong'}";\n`);
  put('test/proof.test.mjs', timed('proof', "assert.equal(label(), 'new');", 'the label is new'));
  git('add', 'src', 'test'); git('commit', '-q', '-m', 'fix: label');
  const spec = path.join(notes, 'evidence', 'auto-suite.json');
  fs.writeFileSync(spec, JSON.stringify({ executable: process.execPath, args: suite, cwd: repo, outputRoot: path.join(notes, 'evidence'), timeoutMs: 120000 }));
  const q = (s) => `'${slash(s)}'`;
  const lines = [
    { step: 'proof', chain: 'proof', text: `node ${q(path.join(scripts, 'red-proof.mjs'))} --repo ${q(repo)} --base main --old main --files src/label.mjs --strict-tests --then-green --parallel 2 -- node --test test/proof.test.mjs` },
    { step: 'suite', chain: 'suite', text: `node ${q(path.join(scripts, 'evidence.mjs'))} --spec ${q(spec)}` },
  ];
  const driver = path.join(dir, 'round.mjs');
  fs.writeFileSync(driver, `const { runCommand } = await import(${url('run-steps.mjs')});
const f = { top: ${JSON.stringify(slash(repo))}, base: 'main', pins: [], notesDir: ${JSON.stringify(slash(notes))} };
const sanad = { readFacts: () => f, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => ({ gate: ${JSON.stringify(slash(scripts))}, repo: f.top, notes: f.notesDir }), followFixFiles: () => [] };
const lines = ${JSON.stringify(lines)};
const began = Date.now();
process.exitCode = await runCommand('round', { repo: f.top, notes: f.notesDir, sanad, roundPlan: () => ({ lines, pause: '', waits: [] }) });
console.log('WALL ' + Math.round((Date.now() - began) / 1000));`);
  drops.push(() => exec([path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--drop-copies'], { env, cwd: dir }));
  return {
    run: async () => {
      const r = await exec([driver], { env, cwd: dir });
      const jobs = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
      const of = (kind) => jobs.filter((j) => j.kind === kind);
      const receipts = fs.readdirSync(path.join(notes, 'evidence')).filter((n) => n.startsWith('check-')).map((n) => JSON.parse(fs.readFileSync(path.join(notes, 'evidence', n, 'metadata.json'), 'utf8')));
      const most = Math.max(0, ...jobs.map((j) => jobs.filter((x) => x.from <= j.from && j.from < x.to).length));
      return { ...r, proof: of('proof'), suite: of('suite'), most, receipts, wall: Number(/^WALL (\d+)$/m.exec(r.out)?.[1]), beside: of('suite').some((s) => of('proof').some((p) => s.from < p.to && p.from < s.to)) };
    },
  };
}

test('[U] the round runs the proof and the suite side by side, each on its part of the cores', { skip: os.cpus().length < 2 && 'one core only' }, async (t) => {
  const r = await walk('beside').run();
  const limit = Math.min(4, os.cpus().length), share = { proof: Math.floor(limit / 2), suite: limit - Math.floor(limit / 2) };
  assert.equal(r.code, 0, r.out + r.err);
  t.diagnostic(`proof and suite of ${SECONDS} s tests: ${r.wall} s in all`);
  assert.ok(r.beside, `the suite started while the proof still ran (${r.wall} s in all)\n${r.out}`);
  assert.ok(r.out.includes(`RED-PROOF: BESIDE: this proof takes ${share.proof} of ${limit} cores; the suite may start now with ${share.suite}`), r.out);
  assert.match(r.out, new RegExp(`^ROUND BESIDE: step 2 \\(suite\\) beside the proof now, one after another, with ${share.suite} worker\\(s\\)`, 'm'));
  assert.match(r.out, /RED-PROOF: PROVED ✓/);
  assert.ok(r.most <= limit, `never more test files at once than one heavy job may run: ${r.most}`);
  assert.equal(r.receipts.length, 1);
  assert.equal(r.receipts[0].status, 'passed');
  assert.deepEqual(r.receipts[0].workerCount, { workers: share.suite, runner: 'node --test', flag: `--test-concurrency=${share.suite}` });
  assert.match(r.out, /^CHECK_COMPLETED /m, 'its receipt line is printed as before');
});

test('[U] a suite whose command takes no worker count takes its turn after the proof, and one line says why', async () => {
  const r = await walk('turns', { suite: ['run-suite.mjs'] }).run();
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.out.split('\n').filter((l) => /^ROUND TURNS: /.test(l)).join('\n'), 'ROUND TURNS: step 2 (suite) after the proof, not beside it — its test command takes no worker count Sanad knows');
  assert.equal(r.beside, false);
  assert.ok(r.suite.length === 1 && r.proof.every((p) => p.to <= r.suite[0].from), 'the suite ran after the proof');
});

test('[U] a suite that takes its turn is not started after a proof that failed', async () => {
  const r = await walk('failed', { suite: ['run-suite.mjs'], fixed: false }).run();
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /^ROUND TURNS: step 2 \(suite\) not started: the proof did not pass/m);
  assert.match(r.out, /^ROUND STOPPED at step 1 \(proof\)/m);
  assert.deepEqual([r.suite.length, r.receipts.length], [0, 0]);
});

// The pair is over when the suite ends: comparing its old failures is heavy work of its own (it runs each failing test file
// alone here and on a copy of the base commit), so it waits for the proof as every other job. The proof here is a holder of
// the real lock that lets go only when the check says it waits, or has ended: the order in the log is the answer, no time.
test('[U] a failed suite of the pair has its old failures compared only once the proof of that pair has let go', async () => {
  const dir = path.join(root, 'compared'), repo = path.join(dir, 'shop'), notes = path.join(dir, 'notes'), log = path.join(dir, 'log.txt');
  const env = ownEnv(dir, { RUN_LOG: log }), git = gitRepo(repo, env);
  fs.mkdirSync(path.join(repo, 'src')); fs.mkdirSync(path.join(repo, 'test'));
  git('config', 'sanad.cores', '4'); git('config', 'sanad.memoryFloor', '0');
  const put = (file, text) => fs.writeFileSync(path.join(repo, file), text);
  put('src/label.mjs', 'export const label = () => "old";\n');
  put('test/old.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\ntest('fails on the base commit too', () => { fs.appendFileSync(process.env.RUN_LOG, 'run\\n'); assert.equal(1, 2); });\n");
  git('add', 'src', 'test'); git('commit', '-q', '-m', 'base'); git('switch', '-qc', 'fix');
  put('src/label.mjs', 'export const label = () => "new";\n');
  git('add', 'src'); git('commit', '-q', '-m', 'fix: label');
  // The task and its suite, as `start` saves them: only the task's own suite has its failures compared.
  const setup = path.join(dir, 'setup.mjs'), spec = path.join(dir, 'suite.json'), holder = path.join(dir, 'proof.mjs');
  fs.writeFileSync(setup, `const { writeTask, setTaskDir } = await import(${url('notes-dir.mjs')});
writeTask(${JSON.stringify(slash(notes))}, { repo: ${JSON.stringify(slash(repo))}, base: 'main', sides: [], suite: 'node --test test/old.test.mjs' });
setTaskDir(${JSON.stringify(slash(repo))}, ${JSON.stringify(slash(notes))});`);
  const made = await exec([setup], { env, cwd: dir });
  assert.equal(made.code, 0, made.err);
  fs.writeFileSync(spec, JSON.stringify({ executable: process.execPath, args: ['--test', 'test/old.test.mjs'], cwd: repo, outputRoot: path.join(notes, 'evidence'), timeoutMs: 120000 }));
  fs.writeFileSync(holder, `import fs from 'node:fs';
const { holdTestMachine, THIS_PC } = await import(${url('test-machine-lock.mjs')});
const free = await holdTestMachine(THIS_PC, 'proof', 'red-proof', { alone: true });
process.stdin.on('end', () => { fs.appendFileSync(process.env.RUN_LOG, 'the proof lets go\\n'); free(); }).resume();
process.stdout.write('HELD\\n');`);
  const start = (args, n) => spawn(process.execPath, args, { cwd: repo, env: { ...env, SANAD_BESIDE: `pair-compared-1:${n}` }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const ended = (child) => new Promise((done) => child.on('close', done));
  const proof = start([holder], 1), proofEnded = ended(proof);
  proof.stderr.resume();
  await new Promise((held) => { proof.stdout.once('data', held); proof.once('close', held); });
  const check = start([path.join(scripts, 'evidence.mjs'), '--spec', spec], 2);
  let out = '';
  for (const stream of [check.stdout, check.stderr]) stream.setEncoding('utf8').on('data', (d) => { out += d; if (/TEST MACHINE: waiting for the red-proof run/.test(out)) proof.stdin.end(); });
  const code = await ended(check);
  proof.stdin.end();
  assert.equal(await proofEnded, 0);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['run', 'the proof lets go', 'run', 'run'],
    `the suite runs beside the proof; its test file alone, here and on the base commit, only after it\n${out}`);
  assert.match(out, /^BESIDE: this check runs beside the whole proof of the same round/m);
  assert.match(out, /^OLD FAILURE: test\/old\.test\.mjs — /m, out);
  assert.notEqual(code, 0, 'the suite stays failed');
});

// ---- the real tools on one task -------------------------------------------------------------------------------------

const PROMISES = '# What this change promises\n- an order with no date shows No date | test: due.test.mjs, no date\n';

test('[U] the whole proof is refused before and during the first round, allowed beside the last re-check of this commit, and owed again after a change', async () => {
  const dir = path.join(root, 'task'), repo = path.join(dir, 'my shop'), notes = path.join(dir, 'notes'), mark = path.join(dir, 'ran.txt');
  const env = ownEnv(dir, { RUN_MARK: mark }), git = gitRepo(repo, env);
  fs.writeFileSync(path.join(env.SANAD_STATE_DIR, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
  fs.mkdirSync(path.join(repo, 'src')); fs.mkdirSync(path.join(repo, 'test')); fs.mkdirSync(notes);
  const put = (file, text) => fs.writeFileSync(path.join(repo, file), text);
  const testFile = (more) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\nimport { dueLabel } from '../src/due.mjs';\nfs.appendFileSync(process.env.RUN_MARK, 'ran\\n');\ntest('a date is shown', () => { assert.equal(dueLabel('1 May'), 'Due 1 May'); });\n${more}`;
  put('src/due.mjs', 'export const dueLabel = (d) => (d ? `Due ${d}` : "");\n');
  put('test/due.test.mjs', testFile(''));
  put('test/other.test.mjs', "import test from 'node:test';\ntest('another', () => {});\n");
  git('add', 'src', 'test'); git('commit', '-q', '-m', 'base'); git('switch', '-qc', 'fix');
  put('src/due.mjs', 'export const dueLabel = (d) => (d ? `Due ${d}` : "No date");\n');
  put('test/due.test.mjs', testFile("test('an empty date shows No date', () => { assert.equal(dueLabel(''), 'No date'); });\n"));
  git('add', 'src', 'test'); git('commit', '-q', '-m', 'fix: no date');
  const breaks = path.join(notes, 'breaks.json'), TEST = ['node', '--test', 'test/due.test.mjs'];
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'no words', file: 'src/due.mjs', find: '"No date"', put: '"Nothing"', mustFail: ['an empty date shows No date'] }]));
  const run = (name, ...args) => exec([path.join(scripts, name), ...args], { env, cwd: dir });
  const at = ['--repo', repo, '--notes', notes];
  const proof = () => run('red-proof.mjs', '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'src/due.mjs', '--breaks', breaks, '--then-green', '--strict-tests', '--', ...TEST);
  const ran = () => { try { return fs.readFileSync(mark, 'utf8').split('\n').length - 1; } catch { return 0; } };
  drops.push(() => run('red-proof.mjs', '--repo', repo, '--drop-copies'));
  const begun = await run('sanad.mjs', 'start', ...at, '--base', 'main', '--engine', 'claude', '--suite', 'node --test test/due.test.mjs test/other.test.mjs', '--side', 'tests', '--fix-files', 'src/due.mjs', '--', ...TEST);
  assert.equal(begun.code, 0, begun.out + begun.err);
  fs.writeFileSync(path.join(notes, 'promises.md'), PROMISES);
  fs.writeFileSync(path.join(notes, 'size.txt'), 'big\n');

  const T = Date.now() - 600000, iso = (s) => new Date(T + s * 1000).toISOString();
  const pin = (ref, kind, round, s) => ({ commit: git('rev-parse', ref), tree: git('rev-parse', `${ref}^{tree}`), kind, round, seats: [kind === 'full' ? 'fresh eyes' : 'whole diff'], at: iso(s) });
  const pins = (...list) => fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: list }));
  const folder = path.join(env.HOME, '.claude', 'projects', fs.realpathSync.native(repo).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  // This task's session: each review started at `s`; `report` null while it still reads.
  const session = (...reviews) => {
    const rows = [{ type: 'user', timestamp: iso(1), message: { role: 'user', content: 'Show "No date" for an order with no date.' }, origin: { kind: 'human' }, userType: 'external' }];
    reviews.forEach(({ s, recheck = false, report = null }, i) => {
      const id = `a${i + 1}`, type = recheck ? 'sanad:recheck-reviewer' : 'sanad:independent-reviewer';
      const prompt = recheck ? `You are the independent reviewer — RE-CHECK of the last fix, whole diff. Read ${slash(notes)}/recheck.md` : `You are the independent reviewer — FRESH EYES (read-only). Read ${slash(notes)}/brief-fresh.md`;
      rows.push({ type: 'assistant', timestamp: iso(s), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { subagent_type: type, description: 'review', prompt } }] } });
      if (report !== null) rows.push({ type: 'user', timestamp: iso(s + 5), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `RECOMMEND: ${report ? 'FAIL' : 'PASS'}\n\nNOTES:\n${report || 'none'}\nEND NOTES\n\nNOT VERIFIED: none` }] }, toolUseResult: { status: 'completed', agentId: id, agentType: type } });
    });
    fs.writeFileSync(path.join(folder, '21111111-2222-4333-8444-555555555555.jsonl'), rows.map((o) => JSON.stringify({ sessionId: 's', cwd: repo, ...o })).join('\n') + '\n');
  };
  const reasons = [];   // [name, the line, what it must say]: read at the end, so what runs and what does not is judged first
  const refused = async (name, why) => {
    const before = ran(), r = await proof();
    assert.equal(r.code, 2, `${name}\n${r.out}${r.err}`);
    assert.match(r.out, /^RED-PROOF: NOT STARTED — /, name);
    reasons.push([name, r.out.split('\n')[0], why]);
    assert.equal(ran(), before, `${name}: the test command never started`);
  };
  const next = async () => { const r = await run('sanad.mjs', 'next', ...at); assert.equal(r.code, 0, r.err); return r.out; };
  const WHOLE = /red-proof\.mjs\S* .*--breaks /;

  await refused('before any review', /no review has read this change yet/);
  pins(pin('HEAD', 'full', 1, 10)); session({ s: 12 });
  await refused('during the first round', /the first review has not reported yet/);
  // The fix of the first round, and the re-check pinned on it.
  put('src/due.mjs', '// the label of an order\nexport const dueLabel = (d) => (d ? `Due ${d}` : "No date");\n');
  git('add', 'src'); git('commit', '-q', '-m', 'fix: say what the label is');
  await refused('a fix commit with no re-check yet', /the last review read another commit than this one/);
  const first = pin('HEAD~1', 'full', 1, 10), recheck = pin('HEAD', 'recheck', 2, 60);
  pins(first, recheck);
  session({ s: 12 }, { s: 62, recheck: true });
  await refused('a first-round reviewer never reported', /a round before this re-check still has a reviewer with no finished report/);
  session({ s: 12, report: 'Bug | src/due.mjs:1 | dueLabel("  ") | it shows "Due" and not "No date"' }, { s: 62, recheck: true });
  await refused('a note of the first round is open', /a review note is still open and may need a fix|its notes are not read yet/);
  session({ s: 12, report: '' }, { s: 62, recheck: true });
  put('src/due.mjs', `${fs.readFileSync(path.join(repo, 'src', 'due.mjs'), 'utf8')}// more\n`);
  await refused('uncommitted work', /there is uncommitted work/);
  git('checkout', '-q', '--', 'src/due.mjs');
  const receipt = path.join(notes, 'promise-breaker-receipt.json');
  const promise = (state) => fs.writeFileSync(receipt, JSON.stringify({ tree: recheck.tree, sha: crypto.createHash('sha256').update(PROMISES).digest('hex'), at: new Date().toISOString(), exit: 0, state, breaks: [] }));
  promise('broken');
  await refused('the promise check broke on this commit', /the promise check did not hold on this commit/);
  fs.rmSync(receipt);

  // The last re-check reads this commit and the promise check still runs: all start now.
  assert.equal((await run('sanad.mjs', 'self-read', ...at, '--found', 'none')).code, 0);
  const now = await next();
  assert.match(now, WHOLE, now);
  assert.match(now, /the re-check reads this commit now/);
  assert.match(now, /auto-suite\.json/);
  const proved = await proof();
  assert.equal(proved.code, 0, proved.out + proved.err);
  assert.match(proved.out, /^RED-PROOF: PROVED ✓/m);

  // The proof alone is not ready: the re-check, the promise check and the suite are still named.
  const points = async () => { const r = await run('open-points.mjs', 'show', ...at); return r.out + r.err; };
  const missing = async () => { const r = await run('sanad.mjs', 'ready', ...at); return [r.code === 0, ...[...r.out.matchAll(/^READY NOT DONE — ([^:]+):/gm)].map((m) => m[1]).filter((id) => ['review', 'proof', 'suite'].includes(id))]; };
  const early = await points();
  assert.match(early, /^NOT READY:/m, early);
  assert.match(early, /the last review has not finished/); assert.match(early, /the promise check has no result on the final code/);
  assert.deepEqual(await missing(), [false, 'review', 'suite']);
  // The re-check and the promises passed; the suite is still missing, so it is not ready.
  session({ s: 12, report: '' }, { s: 62, recheck: true, report: '' }); promise('held');
  assert.doesNotMatch(await points(), /the last review has not finished|the promise check has no result/);
  const late = await missing();
  assert.deepEqual([late[0], late.includes('suite'), late.includes('proof')], [false, true, false], late.join(', '));
  // A change after that: another tree, so nothing of it counts and the proof waits for the next re-check.
  put('src/due.mjs', 'export const dueLabel = (d) => (d ? `Due: ${d}` : "No date");\n');
  put('test/due.test.mjs', testFile("test('an empty date shows No date', () => { assert.equal(dueLabel(''), 'No date'); });\n").replace("'Due 1 May'", "'Due: 1 May'"));
  git('add', 'src', 'test'); git('commit', '-q', '-m', 'fix: a colon');
  await refused('a change after the re-check', /the last review read another commit than this one/);
  assert.doesNotMatch(await next(), WHOLE);
  assert.deepEqual(await missing(), [false, 'review', 'proof', 'suite'], 'nothing from the older tree counts');
  pins(first, recheck, pin('HEAD', 'recheck', 3, 120));
  session({ s: 12, report: '' }, { s: 62, recheck: true, report: '' }, { s: 122, recheck: true });
  assert.equal((await run('sanad.mjs', 'self-read', ...at, '--found', 'none')).code, 0);
  assert.match(await next(), WHOLE, 'the whole proof is due again on the new commit');
  for (const [name, line, why] of reasons) assert.match(line, why, name);
});
