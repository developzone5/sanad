import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (third read of 1.6.5; owner, 1.6.5 addition U: the final checks start together "within its core limit"): runs
// that may not share a PC take turns, and one round of a task runs at a time on one commit. Real processes on temp folders
// of this test's own; what ran beside what is read from the times each run logs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-turns-')));
const slash = (p) => String(p).replace(/\\/g, '/');
const url = (name) => JSON.stringify(pathToFileURL(path.join(scripts, name)).href);
const drops = [];
test.after(async () => {
  await Promise.all(drops.map((drop) => drop()));
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const start = (args, opts) => {
  const child = spawn(process.execPath, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], timeout: 240000, ...opts });
  let out = '';
  const asked = [], look = (over) => { for (const a of asked) if (over || a.re.test(out)) a.done(); };
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d) => { out += d; look(false); });
  const ended = new Promise((done) => { child.on('error', (e) => { out += e.message; }); child.on('close', (code) => { look(true); done({ code, out }); }); });
  return { child, ended, said: (re) => new Promise((done) => { asked.push({ re, done }); look(child.exitCode !== null); }) };
};
function place(name, more = {}) {
  const dir = path.join(root, name), log = path.join(dir, 'log.txt'), env = { ...process.env, SANAD_STATE_DIR: path.join(dir, 'state'), RUN_TIMES: log, ...more };
  fs.mkdirSync(env.SANAD_STATE_DIR, { recursive: true });
  for (const k of ['NODE_TEST_CONTEXT', 'NODE_V8_COVERAGE', 'SANAD_MACHINE_HELD', 'SANAD_BESIDE', 'SANAD_CORES']) delete env[k];
  const logged = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, env, logged };
}
function repoIn(dir, env, files) {
  const repo = path.join(dir, 'shop');
  for (const [file, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); }
  const git = (...a) => { const r = spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, env }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('add', ...Object.keys(files)); git('commit', '-q', '-m', 'base');
  return { repo, git };
}
const over = (a, b) => a.from < b.to && b.from < a.to;

test('two proofs of one round that the second PC has too few cores for take turns there', async () => {
  const { dir, env, logged } = place('turns');
  const { repo } = repoIn(dir, env, { 'test/slow.test.mjs': "import test from 'node:test';\nimport fs from 'node:fs';\ntest('slow', async () => {\n  const from = Date.now(); await new Promise((r) => setTimeout(r, 4000));\n  fs.appendFileSync(process.env.RUN_TIMES, JSON.stringify({ who: process.env.WHO, from, to: Date.now() }) + '\\n');\n});\n" });
  const run = (who, plan) => {
    const file = path.join(dir, `${who}.json`);
    fs.writeFileSync(file, JSON.stringify({ green: true, breaks: [], ...plan }));
    return start([path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--plan', file, '--local', '--', 'node', '--test', 'test/slow.test.mjs'], { env: { ...env, WHO: who }, cwd: dir }).ended;
  };
  drops.push(() => start([path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--drop-copies'], { env, cwd: dir }).ended);
  // As the PC that asked writes it: `beside` proofs of one round, more than any PC here has cores for.
  const done = await Promise.all([run('one', { beside: 4096 }), run('two', { beside: 4096 })]);
  for (const r of done) { assert.equal(r.code, 0, r.out); assert.match(r.out, /RED-PROOF: BESIDE: .*core\(s\) cannot be split between the two/); }
  const jobs = logged();
  assert.deepEqual([...new Set(jobs.map((j) => j.who))].sort(), ['one', 'two']);
  for (const a of jobs) for (const b of jobs) if (a.who < b.who) assert.ok(!over(a, b), `the two ran at the same time: ${JSON.stringify(jobs)}`);
});

test('a proof of another task never shares the second PC with one of a pair; two of one pair, and two of none, still do', async () => {
  const { dir, env, logged } = place('pairs');
  const holder = path.join(dir, 'holder.mjs');
  fs.writeFileSync(holder, `import fs from 'node:fs';
const { holdTestMachine } = await import(${url('test-machine-lock.mjs')});
const [host, name] = process.argv.slice(2);
const free = await holdTestMachine(host, 'proof', name, { stepMs: 100, say: (l) => console.log(l) });
const from = Date.now(); console.log('HELD');
process.stdin.on('end', () => { fs.appendFileSync(process.env.RUN_TIMES, JSON.stringify({ who: name, from, to: Date.now() }) + '\\n'); free(); }).resume();`);
  const hold = (host, name, pair) => start([holder, host, name], { env: pair ? { ...env, SANAD_BESIDE: `${pair}:2` } : env });
  const settled = /HELD|TEST MACHINE: waiting/;
  const cases = [
    ['pc-a', 'pair-one-1', '', false], ['pc-b', '', 'pair-one-1', false], ['pc-c', 'pair-one-1', 'pair-two-2', false],
    ['pc-d', 'pair-one-1', 'pair-one-1', true], ['pc-e', '', '', true],
  ];
  await Promise.all(cases.map(async ([host, a, b]) => {
    const first = hold(host, `${host} first`, a);
    await first.said(/HELD/);
    const second = hold(host, `${host} second`, b);
    await second.said(settled);
    first.child.stdin.end();
    await second.said(/HELD/);
    second.child.stdin.end();
    for (const r of [await first.ended, await second.ended]) assert.equal(r.code, 0, r.out);
  }));
  const jobs = Object.fromEntries(logged().map((j) => [j.who, j]));
  for (const [host, a, b, shares] of cases) assert.equal(over(jobs[`${host} first`], jobs[`${host} second`]), shares, `${a || 'none'} and ${b || 'none'}: ${JSON.stringify([jobs[`${host} first`], jobs[`${host} second`]])}`);
});

/** A round over one step that is due until its record is there; a step runs until letGo(). `HEAD_NOW` and `CLEAN` make the
 *  commit the round is on. A round prints a step's lines only when the step ends, so a step says in a file that it began. */
function rounds(name) {
  const { dir, env, logged } = place(name), { repo } = repoIn(dir, env, { 'a.txt': 'a\n' });
  const step = path.join(dir, 'step.mjs'), record = path.join(dir, 'passed.txt'), open = path.join(dir, 'open.txt'), begun = path.join(dir, 'begun.txt'), driver = path.join(dir, 'round.mjs');
  fs.writeFileSync(begun, '');
  fs.writeFileSync(step, `import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(begun)}, 'x');
console.log('STEP RUNS held=' + (process.env.SANAD_MACHINE_HELD || 'none'));
const from = Date.now(); while (!fs.existsSync(${JSON.stringify(open)})) await new Promise((r) => setTimeout(r, 50));
fs.appendFileSync(process.env.RUN_TIMES, JSON.stringify({ who: 'step', from, to: Date.now() }) + '\\n');
if (process.env.STEP_FAILS) process.exit(1);
fs.writeFileSync(${JSON.stringify(record)}, 'passed'); process.exit(0);`);
  fs.writeFileSync(driver, `import fs from 'node:fs';
const { runCommand } = await import(${url('run-steps.mjs')});
const top = ${JSON.stringify(slash(repo))}, notes = ${JSON.stringify(slash(path.join(dir, 'notes')))};
const read = () => ({ top, base: 'main', pins: [], notesDir: notes, git: { head: process.env.HEAD_NOW || 'h1', clean: process.env.CLEAN !== 'no', ahead: 0 }, passed: fs.existsSync(${JSON.stringify(record)}) });
const sanad = { readFacts: read, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => ({ gate: ${JSON.stringify(slash(scripts))}, repo: top, notes }), followFixFiles: () => [] };
process.exitCode = await runCommand('round', { repo: top, notes, sanad, roundPlan: (c, f) => ({ lines: f.passed ? [] : [{ step: 'suite', chain: 'suite', text: ${JSON.stringify(`node '${slash(step)}'`)} }], pause: '', waits: [] }) });
console.log('LEFT held=' + (process.env.SANAD_MACHINE_HELD || 'none'));`);
  fs.mkdirSync(path.join(dir, 'notes'));
  const go = (more = {}) => start([driver], { env: { ...env, ...more }, cwd: dir });
  /** Settles once `n` steps have begun, or `round` says that it waits for the other round, or has ended. */
  const met = async (n, round) => {
    let over = false;
    round.said(/ROUND WAITS: another round/).then(() => { over = true; });
    while (!over && fs.readFileSync(begun, 'utf8').length < n) await new Promise((r) => setTimeout(r, 50));
  };
  return { go, logged, met, letGo: () => fs.writeFileSync(open, 'go') };
}

test('a round started while another round of the task runs on the same commit waits for it, and does not run its steps again', async () => {
  const { go, logged, met, letGo } = rounds('same');
  const first = go();
  await met(1, first);
  const second = go();
  await met(2, second);
  letGo();
  const done = [await first.ended, await second.ended];
  for (const r of done) assert.equal(r.code, 0, r.out);
  assert.equal(logged().length, 1, `the step ran once\n${done.map((r) => r.out).join('\n---\n')}`);
  assert.match(done[1].out, /^ROUND WAITS: another round of this task runs on this very commit/m);
  assert.doesNotMatch(done[0].out, /ROUND WAITS: another round/);
  // The hold is the round's alone: what it starts, and what comes after it, is not told that this PC is held.
  assert.match(done[0].out, /STEP RUNS held=none/); assert.match(done[0].out, /LEFT held=none/);
});

test('after a round that failed the waiting one runs what is still due; another commit or uncommitted work waits for nothing', async () => {
  const { go, logged, met, letGo } = rounds('failed');
  const first = go({ STEP_FAILS: '1' });
  await met(1, first);
  const second = go();
  await met(2, second);
  letGo();
  const a = await first.ended, b = await second.ended;
  assert.deepEqual([a.code, b.code], [1, 0], `${a.out}\n---\n${b.out}`);
  assert.equal(logged().length, 2);
  assert.ok(!over(...logged()), 'one after the other');
  for (const [name, more] of [['another commit', { HEAD_NOW: 'h2' }], ['uncommitted work', { CLEAN: 'no' }]]) {
    const o = rounds(name.replace(' ', '-')), one = o.go();
    await o.met(1, one);
    const two = o.go(more);
    await o.met(2, two);
    o.letGo();
    const ends = [await one.ended, await two.ended];
    for (const r of ends) assert.equal(r.code, 0, `${name}\n${r.out}`);
    assert.doesNotMatch(ends[1].out, /ROUND WAITS: another round/, name);
  }
});
