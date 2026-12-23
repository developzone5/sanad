import './safe-env.mjs';
// 2026-12-21 (owner, 1.6.5 item 2): "A proof never overloads the machine that runs it." From a trial: the server proof ran
// 8 copies side by side on the test machine, each test command with no worker count (red-proof handed one only on this PC,
// and only when the core hold asked for it); 4 runs timed out, and 4 at a time passed.
// (a) on the machine that runs the copies (a plan on the test machine, or this PC), each run side by side gets
//     floor(its cores / width) workers, at least 1, through workerArgs; no core hold is set on the test machine.
// (b) a run that did not finish while others ran beside it runs again at half the width before any verdict; only a
//     time-out at width 1 is TIMEOUT.
// (c) the width that finished clean is saved per repository and command in Sanad's state folder and starts the next
//     proof; a typed --parallel wins.
// Fake test commands only (node --test on a tiny file), each test's own state folder; no second PC, no ssh.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// A namespace import: on the code before this change the new names are missing, and each test fails by its assertion.
import * as cores from '../scripts/cores.mjs';

const machineCores = () => cores.machineCores();
const workersPerRun = (c, w) => (typeof cores.workersPerRun === 'function' ? cores.workersPerRun(c, w) : Math.max(1, Math.floor(c / w)));

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-width-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

// Not inside a test run (holdToLimit holds nothing for a tool another test started); copies and state in this test's folders.
function envOf(extra = {}) {
  const tmp = fresh('tmp');
  return Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'),
    TMPDIR: tmp, TMP: tmp, TEMP: tmp, ...extra }).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
}

// A test that never ends once another copy's run of it was beside it, and passes or fails on app.cjs when it runs alone.
// 2026-12-23 (this file failed on a loaded machine, on the old code too): each run left a file with its process id and looked
// for a live one after 4 seconds. A stopped run left its file, Windows gave its id to another process, and a run alone waited
// for ever; and two runs that started more than 4 seconds apart never saw each other. Now each run holds a connection to the
// test that started the proof (pairRun), which ends with its process, and that test says when it may go on.
const PAIR_TEST = [
  "const test = require('node:test');",
  "const assert = require('node:assert');",
  "test('is two', async () => {",
  '  const port = Number(process.env.R165_BESIDE);',
  '  if (port) {',
  "    const line = require('node:net').connect(port, '127.0.0.1');",
  '    await new Promise((go, fail) => {',
  "      line.once('data', go); line.once('error', fail);",
  "      line.once('close', () => fail(new Error('the test that started this proof is gone')));",
  '    });',
  '    line.destroy();',
  '  }',
  "  assert.strictEqual(require('../app.cjs'), 2);",
  '});',
  '',
].join('\n');

function repoOf(env) {
  const repo = fresh('repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  // Never under the memory floor here: that rule (one worker) is another test's.
  git('config', 'sanad.memoryFloor', '0');
  // 2026-12-23: with no number set, a Mac runs at most half its cores side by side: 1 on GitHub's 3-core Mac, so no run was beside another.
  git('config', 'sanad.cores', '4');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), PAIR_TEST);
  git('add', '--all'); git('commit', '-qm', 'fix');
  return { repo, git };
}
const BREAKS = [
  { name: 'three', file: 'app.cjs', find: 'module.exports = 2;', put: 'module.exports = 3;', mustFail: ['is two'] },
  { name: 'four', file: 'app.cjs', find: 'module.exports = 2;', put: 'module.exports = 4;', mustFail: ['is two'] },
];
const run = (args, env, cwd) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', windowsHide: true, timeout: 400000, env });
const said = (r) => r.stdout + r.stderr;
// A proof whose runs are PAIR_TEST. A run goes on when it was alone for 4 seconds and no neighbour is still to come: green
// runs alone, a pass runs 1 at a time, or its last run is left (the proof's own lines say so). Two runs that were beside each
// other, whatever those lines say, never end: only the proof's limit stops them. `forEver`: no run ever goes on.
async function pairRun(args, env, cwd, { forEver = false } = {}) {
  const open = new Set();
  let width = 1, left = 0, green = false, rest = '', stdout = '', stderr = '';
  const look = () => {
    if (open.size > 1) for (const s of open) s.met = true;
    for (const s of open) {
      const free = !forEver && !s.met && (green || width === 1 || left <= 1);
      if (!free) { clearTimeout(s.timer); s.timer = null; } else s.timer ??= setTimeout(() => s.write('go'), 4000);
    }
  };
  const server = net.createServer((s) => {
    s.on('error', () => { /* its process was stopped */ });
    s.on('close', () => { open.delete(s); clearTimeout(s.timer); });
    open.add(s); look();
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const child = spawn(process.execPath, [script, ...args], { cwd, windowsHide: true, timeout: 400000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, R165_BESIDE: String(server.address().port) } });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
    child.stdout.setEncoding('utf8').on('data', (d) => {
      stdout += d;
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const pass = /^RED-PROOF: (\d+) run\(s\), (\d+) at a time, each in its own copy(; green first)?/.exec(line);
        if (pass) { left = Number(pass[1]); width = Number(pass[2]); green = Boolean(pass[3]); }
        if (/^ {2}ran /.test(line)) { left--; if (line.startsWith('  ran green:')) green = false; }
      }
      look();
    });
    const [status] = await once(child, 'close');
    return { stdout, stderr, status };
  } finally {
    for (const s of open) s.destroy();
    server.close();
  }
}

test('[1.6.5 item 2a] the workers each run gets: its machine\'s cores over the width, at least 1', () => {
  assert.equal(typeof cores.workersPerRun, 'function', 'cores.mjs gives the worker count of one run side by side');
  assert.equal(cores.workersPerRun(16, 8), 2);
  assert.equal(cores.workersPerRun(16, 4), 4);
  assert.equal(cores.workersPerRun(4, 8), 1, 'at least 1');
  assert.equal(cores.workersPerRun(7, 2), 3, 'rounded down');
  // The test machine has no core hold of its own: the line of a command that takes no count says so.
  assert.equal(cores.workerArgs(['npm', 'test'], 2, { held: 'none' }).line, 'CORES: npm takes no worker count Sanad knows; no core hold on the machine that runs it');
});

test('[1.6.5 item 2a] on the test machine (a plan) each side-by-side run gets floor(its cores / width) workers', () => {
  const env = envOf();
  const { repo, git } = repoOf(env);
  const planFile = path.join(fresh('plan'), 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify({ commit: git('rev-parse', 'HEAD'), green: true, breaks: BREAKS, testFiles: ['src/a.test.cjs'] }));
  const r = run(['--repo', repo, '--local', '--plan', planFile, '--parallel', '2', '--', process.execPath, '--test', 'src/a.test.cjs'], env, repo);
  const want = workersPerRun(machineCores(), 2);
  assert.match(r.stdout, new RegExp(`CORES: node --test runs with --test-concurrency=${want} \\(the worker count\\)`), said(r));
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/, said(r));
  assert.equal(r.status, 0, said(r));
});

test('[1.6.5 item 2b] a run that timed out beside another runs again at half the width; only then is the proof judged', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const env = envOf();
  const { repo, git } = repoOf(env);
  const planFile = path.join(fresh('plan'), 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify({ commit: git('rev-parse', 'HEAD'), green: true, breaks: BREAKS, testFiles: ['src/a.test.cjs'],
    old: [{ file: 'app.cjs', content64: Buffer.from('module.exports = 1;\n').toString('base64') }] }));
  // 2026-12-23: 30 seconds a run, it was 15: a run alone ends after about 6, and on a loaded machine after up to 25.
  const r = await pairRun(['--repo', repo, '--local', '--plan', planFile, '--parallel', '2', '--timeout-min', '0.5', '--', process.execPath, '--test', 'src/a.test.cjs'], env, repo);
  assert.match(r.stdout, /stopped at the time limit/, said(r));
  // The old-code run and a break started together; the third may meet a stopped run's last moments too.
  assert.match(r.stdout, /RED-PROOF: [23] run\(s\) did not finish while others ran beside them; running them again, 1 at a time, before any verdict/, said(r));
  assert.doesNotMatch(r.stdout, /TIMEOUT ✗/, said(r));
  assert.match(r.stdout, /RED-PROOF: PROVED ✓ — red on the old code, 2 break\(s\) caught, green on the fix/, said(r));
  // The test machine says the width that finished clean, for the PC that asked to save.
  assert.match(r.stdout, /^RED-PROOF-WIDTH: 1$/m, said(r));
  assert.equal(r.status, 0, said(r));
});

test('[1.6.5 item 2b] a run that times out alone (width 1) is TIMEOUT, with no run again', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const env = envOf();
  const { repo, git } = repoOf(env);
  const planFile = path.join(fresh('plan'), 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify({ commit: git('rev-parse', 'HEAD'), green: false, breaks: [BREAKS[0]], testFiles: ['src/a.test.cjs'] }));
  // Each run waits for ever, alone too.
  const r = await pairRun(['--repo', repo, '--local', '--plan', planFile, '--parallel', '2', '--timeout-min', '0.15', '--', process.execPath, '--test', 'src/a.test.cjs'], env, repo, { forEver: true });
  assert.doesNotMatch(r.stdout, /running (?:it|them) again/, said(r));
  assert.match(r.stdout, /RED-PROOF: TIMEOUT ✗ — break three ran past 0\.15 min/, said(r));
  assert.doesNotMatch(r.stdout, /^RED-PROOF-WIDTH:/m, 'a proof with a time-out saves no width');
  assert.notEqual(r.status, 0, said(r));
});

test('[1.6.5 item 2c] the width that finished clean on this PC starts the next proof of the command; a typed --parallel wins', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const state = fresh('state');
  const env = envOf({ SANAD_STATE_DIR: state });
  const { repo } = repoOf(env);
  const breaksFile = path.join(fresh('breaks'), 'breaks.json');
  fs.writeFileSync(breaksFile, JSON.stringify(BREAKS));
  const cmd = ['--', process.execPath, '--test', 'src/a.test.cjs'];
  const args = (extra) => ['--repo', repo, '--local', '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--breaks', breaksFile, '--then-green', '--timeout-min', '0.5', ...extra, ...cmd];
  const first = await pairRun(args(['--parallel', '2']), env, repo);
  assert.match(first.stdout, /running them again, 1 at a time, before any verdict/, said(first));
  assert.match(first.stdout, /RED-PROOF: PROVED ✓/, said(first));
  // Typed: the owner's width is not saved for the next proof.
  const prev = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = state;
  try {
    const { savedWidth, saveWidth, widthKey } = cores;
    const key = widthKey('here', '', [process.execPath, '--test', 'src/a.test.cjs']);
    assert.equal(await savedWidth(repo, key), 0, 'a typed --parallel saves nothing');
    // Without --parallel the proof starts at its default width, narrows to 1, and saves 1.
    const second = await pairRun(args([]), env, repo);
    assert.match(second.stdout, /RED-PROOF: PROVED ✓/, said(second));
    assert.equal(await savedWidth(repo, key), 1, said(second));
    // The next proof starts at the saved width: one at a time, still in its own copies, no run again.
    const third = await pairRun(args([]), env, repo);
    assert.match(third.stdout, /RED-PROOF: WIDTH: 1 run\(s\) side by side, the width the last proof of this command finished clean with on this PC/, said(third));
    assert.match(third.stdout, /run\(s\), 1 at a time, each in its own copy/, said(third));
    assert.doesNotMatch(third.stdout, /running (?:it|them) again/, said(third));
    assert.match(third.stdout, /RED-PROOF: PROVED ✓/, said(third));
    // A typed --parallel wins over the saved width.
    const typed = await pairRun(args(['--parallel', '2']), env, repo);
    assert.doesNotMatch(typed.stdout, /RED-PROOF: WIDTH:/, said(typed));
    assert.match(typed.stdout, /run\(s\), 2 at a time, each in its own copy/, said(typed));
    // The store itself: per repository and command, and nothing for another command.
    assert.equal(await saveWidth(repo, widthKey('here', '', ['other']), 3), true);
    assert.equal(await savedWidth(repo, widthKey('here', '', ['other'])), 3);
    assert.equal(await savedWidth(repo, widthKey('pc-b', '', ['other'])), 0, 'another machine has its own width');
  } finally {
    if (prev === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = prev;
  }
});
