import './safe-env.mjs';
// 2026-12-20 (owner, 1.6.4 items 2 and 3), from the TUW-273 trial: "copy to pc2 failed and tests ran on old code", "page
// tests ran after server tests instead of beside them", "build on the main PC".
// Item 2: "If the copy fails or differs, stop that run and say so in one line. A result from another tree never counts."
// Item 3: "Independent groups (server tests, page tests, types and lint) run at the same time on pc2. When pc2 is
// reachable, no build, package install or test runs on the main PC."
// These tests pin: a busy second PC that answers takes each run at once (two runs started together both go there, with no
// wait); pre-review runs a check here only when the second PC does not answer; a copy that failed or differs stops the
// check with one line; a folder there with no packages never sends the check here. No real host, ssh or load is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as place from '../scripts/place-run.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r164-side-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const dir = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const gitIn = (repo, ...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const fakeClock = () => { const c = { t: 0, slept: 0 }; c.now = () => c.t; c.sleep = async (ms) => { c.t += ms; c.slept++; }; return c; };

test('[1.6.4 item 3] the server tests and the page tests started together both go to the busy second PC at once, none here', async () => {
  const clock = fakeClock();
  const here = () => assert.fail('this PC is not asked while the second PC answers');
  // The second PC is busy with the server tests (95%) when the page tests are placed.
  const [server, page] = await Promise.all([
    place.placeRun({ host: 'pc2', say: () => {}, clock, there: () => ({ answered: true, cpu: 60 }), here }),
    place.placeRun({ host: 'pc2', say: () => {}, clock, there: () => ({ answered: true, cpu: 95 }), here }),
  ]);
  assert.deepEqual([server.where, page.where], ['there', 'there']);
  assert.equal(clock.slept, 0, 'no run waited for the other');
  // A check with no command for this PC (onlyThere) goes there too, busy or not.
  const only = await place.placeRun({ host: 'pc2', say: () => {}, clock, onlyThere: true, there: () => ({ answered: true, cpu: 99 }) });
  assert.equal(only.where, 'there');
  // Only a second PC that does not answer sends the run here (when this PC has room).
  const down = await place.placeRun({ host: 'pc2', say: () => {}, clock, there: () => ({ answered: false, cpu: null }), here: () => '' });
  assert.deepEqual([down.where, down.line], ['here', 'this PC — pc2 does not answer; this PC has room']);
});

// A repository with one build (sanad.build), changed against `base`, for pre-review (as r4-runs.test.mjs builds it).
function buildRepo() {
  const repo = dir('pr-repo');
  gitIn(repo, 'init', '-q'); gitIn(repo, 'config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(repo, 'a')); fs.writeFileSync(path.join(repo, 'a', 'a.cs'), 'class A {}\n');
  gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-qm', 'base'); gitIn(repo, 'branch', 'base');
  fs.writeFileSync(path.join(repo, 'a', 'a.cs'), 'class A { }\n');
  gitIn(repo, 'config', '--add', 'sanad.build', 'a|dotnet build A.sln');
  return repo;
}
const hold = () => ({ limit: { mode: 'one', cores: 4, total: 8 }, held: 'set', why: '', workers: 0, memory: { low: false } });
const remote = { host: 'pc2', repo: '/r/app', node: 'node' };

test('[1.6.4 item 2] pre-review: a copy that failed or differs stops the build with one line; it never runs here or on old code', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  for (const text of ['FAILED: fetch the bundle on pc2', 'FAILED: pc2:C:/r/app-sanad-x has tree 1111, expected 2222', 'REMOTE-BUSY: a check of another task runs in that folder']) {
    const ran = [];
    const run = (c) => (c.notRun ? Promise.resolve({ ...c, code: 1, out: c.notRun, ms: 0 }) : (ran.push(c.name), Promise.resolve({ ...c, code: 0, out: '', ms: 1 })));
    const r = await preReview({ repo: buildRepo(), base: 'base', node: process.execPath, remote, noCache: true, run, hold,
      sync: () => ({ ok: false, text }), waitHere: async () => assert.fail('no wait for room here: nothing moves here') });
    // Sanad's own light checks of the notes (test asserts, commits, size, one job) are no build and run here as always.
    assert.deepEqual(ran.filter((x) => /^build\b/.test(x)), [], `${text}: the build ran neither there nor here: ${ran.join(', ')}`);
    assert.match(r.text, /build a \(on pc2\) — NOT RUN/, text);
    assert.ok(r.text.includes(`not run: the copy to pc2 failed or differs, so this check did not start there or here (${text})`), r.text);
    assert.doesNotMatch(r.text, /HERE: /, `${text}: no check ran here`);
  }
});

// ---------- 2026-12-20: findings of the Codex attack on PR 118, each red on the code before its fix ----------
test('[PR 118 attack] a check that itself ends with 255 stays a failure while the second PC answers', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  for (const [answers, here] of [[true, false], [false, true]]) {
    const ran = [];
    const run = (c) => { ran.push(`${c.name}${c.cmd === 'ssh' ? ' (there)' : ' (here)'}`); return Promise.resolve({ ...c, code: c.cmd === 'ssh' ? 255 : 0, out: '', ms: 1 }); };
    const r = await preReview({ repo: buildRepo(), base: 'base', node: process.execPath, remote, noCache: true, run, hold, waitHere: async () => '', answers: () => answers, sync: () => ({ ok: true, placed: 'pc2' }) });
    assert.equal(ran.includes('build a (here)'), here, ran.join(', '));
    if (answers) assert.match(r.text, /the check ended with 255, and the second PC answers/);
  }
});

test('[PR 118 attack] pre-review --no-cache also refuses a copy of other code', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  const ran = [];
  const run = (c) => (c.notRun ? Promise.resolve({ ...c, code: 1, out: c.notRun, ms: 0 }) : (ran.push(c.name), Promise.resolve({ ...c, code: 0, out: '', ms: 1 })));
  const r = await preReview({ repo: buildRepo(), base: 'base', node: process.execPath, remote, noCache: true, run, hold, waitHere: async () => '', sync: () => ({ ok: true, placed: 'pc2', tree: '1'.repeat(40) }) });
  assert.deepEqual(ran.filter((x) => /^build\b/.test(x)), [], 'the build never ran on the other tree');
  assert.match(r.text, /the code changed after pre-review began/);
});

test('[PR 118 attack] a pass on code that changed there meanwhile does not count', async () => {
  const m = await import('../scripts/pre-review.mjs');
  assert.equal(typeof m.treeHeld, 'function', 'pre-review.mjs reads the tree there after a check');
  const check = { tree: 'a'.repeat(40) }, pass = { code: 0, out: 'ok' };
  assert.equal(m.treeHeld(check, pass, 'a'.repeat(40)), pass);
  for (const held of ['b'.repeat(40), '']) { const r = m.treeHeld(check, pass, held); assert.equal(r.code, 1); assert.match(r.out, /^NOT COUNTED: /); }
});

test('[PR 118 attack] a round goes on when the copy finds the second PC down, and stops for any other failed copy', async () => {
  const steps = await import('../scripts/run-steps.mjs');
  assert.equal(typeof steps.secondPcDown, 'function', 'run-steps.mjs reads a copy that found no second PC');
  const sync = 'bash C:/p/scripts/remote/remote-sync.sh';
  assert.match(steps.secondPcDown(sync, 4, ['REMOTE-DOWN: pc2 does not answer']), /^HERE: the second PC does not answer/);
  assert.equal(steps.secondPcDown(sync, 1, ['FAILED: fetch the bundle on pc2']), '');
  assert.equal(steps.secondPcDown('node x.mjs', 4, ['REMOTE-DOWN: x']), '');
});

test('[PR 118 attack] a check that changes the code\'s own files there does not count as passed', async () => {
  const m = await import('../scripts/pre-review.mjs');
  const tree = 'a'.repeat(40), pass = { code: 0, out: 'ok' };
  assert.equal(typeof m.treeHeld, 'function', 'pre-review.mjs reads the tree there after a check');
  const r = m.treeHeld({ tree }, pass, tree, ['web/src/a.ts']);
  assert.equal(r.code, 1);
  assert.match(r.out, /^NOT COUNTED: this check changed files of the code in the folder there \(web\/src\/a\.ts\)/);
});

test('[PR 118 attack] pre-review reads "not on pc2" from the task of --notes, not only from the folder\'s own task', async () => {
  const { remoteOf } = await import('../scripts/pre-review.mjs');
  const { askSecondPc } = await import('./second-pc-fixture.mjs');
  const state = dir('state'), was = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = state;
  try {
    const repo = buildRepo(), notes = dir('notes'), other = dir('other-notes');
    gitIn(repo, 'config', 'sanad.remoteHost', 'pc2'); gitIn(repo, 'config', 'sanad.remoteRepo', 'C:/r/App');
    askSecondPc(repo, { state, notes: other, asked: false });
    askSecondPc(repo, { state, notes, asked: false });
    const task = JSON.parse(fs.readFileSync(path.join(other, 'task.json'), 'utf8'));
    fs.writeFileSync(path.join(other, 'second-pc.json'), JSON.stringify({ version: 1, words: 'Not on pc2.', off: true, at: new Date().toISOString(), startedAt: task.startedAt }));
    assert.equal(remoteOf(repo)?.host, 'pc2', 'the folder\'s newest task uses it');
    assert.equal(remoteOf(repo, other), null, 'the named task does not');
  } finally { if (was === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = was; }
});

test('[PR 118 attack] the load of a second PC is asked by its saved address when its name does not answer', async () => {
  assert.equal(typeof place.loadByAddress, 'function', 'place-run.mjs tries the saved addresses');
  const asked = [];
  const there = async (args) => { asked.push(args.join(' ')); return args.includes('HostName=10.0.0.7') ? { answered: true, cpu: 10 } : { answered: false, cpu: null }; };
  assert.deepEqual(await place.loadByAddress(['pc2'], {}, { addresses: ['10.0.0.6', '10.0.0.7', '10.0.0.8'], there }), { answered: true, cpu: 10, address: '10.0.0.7' });
  assert.deepEqual(asked, ['pc2', '-o HostName=10.0.0.6 pc2', '-o HostName=10.0.0.7 pc2']);
  const repo = buildRepo();
  // 2026-12-22 (third review of 1.6.5): in a test run only an address no machine can have counts, so these are such ones.
  for (const a of ['192.0.2.6', '-oProxyCommand=calc', 'pc2.invalid']) gitIn(repo, 'config', '--add', 'sanad.remoteAddress', a);
  assert.deepEqual(place.savedAddresses(repo), ['192.0.2.6', 'pc2.invalid'], 'an address that is an ssh option is never used');
});

test('[PR 118 attack] with pc2 in use no step installs, builds or tests here; a round that finds pc2 down installs then', async () => {
  const { STEPS } = await import('../scripts/steps.mjs');
  const step = (id) => STEPS.find((s) => s.id === id);
  const c = { gate: '/g', repo: '/r/app', notes: '/n', base: 'origin/staging', engine: 'claude', size: 'small', lane: 'small', platform: 'linux', sides: [{ name: 'page', cwd: '/r/app/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }] };
  const f = (secondPc) => ({ secondPc, installs: [], suite: { mark: 'full', sync: 'bash /p/remote-sync.sh', focusedRuns: ['node /g/evidence.mjs run --spec focused.json'] }, git: {}, has: {}, switches: {}, checks: {}, pins: [], notes: { all: [], open: [] }, proof: {} });
  const texts = (id, pc) => step(id).lines(c, f(pc)).map((l) => l.text);
  const there = texts('new-tests-once', { on: true, host: 'pc2', folder: 'C:/r/app-x' });
  assert.ok(there.includes('bash /p/remote-sync.sh') && there.includes('node /g/evidence.mjs run --spec focused.json'), there.join('\n'));
  assert.ok(!there.some((t) => /&& npx vitest/.test(t)), there.join('\n'));
  assert.ok(texts('new-tests-once', { on: false }).some((t) => /&& npx vitest run a\.test\.ts/.test(t)), 'on one PC as before');
  // The round: the copy finds pc2 down, so the packages missing here are installed once, then it goes on.
  const { runCommand } = await import('../scripts/run-steps.mjs');
  const repo = buildRepo(), notes = dir('notes'), tools = dir('remote'), out = [];
  fs.writeFileSync(path.join(tools, 'remote-sync.sh'), 'echo "REMOTE-DOWN: pc2 does not answer"\nexit 4\n');
  const slash = (p) => p.replace(/\\/g, '/');
  const facts = { top: repo, base: 'origin/none', pins: [], notesDir: notes, installsIfDown: [{ dir: slash(repo), command: 'echo INSTALLED-HERE' }] };
  const sync = { step: 'tests', text: `bash '${slash(path.join(tools, 'remote-sync.sh'))}'` };
  for (const lines of [[sync, { step: 'tests', text: 'echo NEXT' }], [{ ...sync, chain: 'a' }, { step: 'tests', text: 'echo NEXT', chain: 'a' }]]) {
    out.length = 0;
    const code = await runCommand('round', { repo, notes, sanad: { readFacts: () => facts, loadNotesTools: async () => {}, fillSpecs: () => {}, context: () => ({ gate: '/g', repo, notes }), followFixFiles: () => [] }, roundPlan: () => ({ lines, pause: '', waits: [] }) }, (l) => out.push(l));
    const text = out.join('\n');
    assert.equal(code, 0, text);
    assert.ok(text.indexOf('INSTALLED-HERE') > 0 && text.indexOf('INSTALLED-HERE') < text.lastIndexOf('NEXT'), text);
  }
});

test('[PR 118 attack] the package install on a Windows second PC runs through the raise tool', async () => {
  const t = await import('../../../scripts/remote/task-folder.mjs');
  assert.equal(typeof t.raisedWords, 'function', 'task-folder.mjs starts npm through the raise tool');
  const project = dir('clone'), words = ['C:/n/npm-cli.js', 'ci'], o = { platform: 'win32', node: 'C:/n/node.exe' };
  assert.deepEqual(t.raisedWords(project, words, o), words, 'no raise tool there: as it is');
  fs.mkdirSync(path.join(project, '.git', 'sanad-run'), { recursive: true });
  fs.writeFileSync(path.join(project, '.git', 'sanad-run', 'raised-run.mjs'), '');
  const [tool, line] = t.raisedWords(project, words, o);
  assert.match(tool, /raised-run\.mjs$/);
  assert.equal(Buffer.from(line, 'base64').toString('utf8'), '"C:/n/node.exe" "C:/n/npm-cli.js" "ci"');
  assert.deepEqual(t.raisedWords(project, words, { ...o, platform: 'linux' }), words);
});

test('[1.6.4 item 3] pre-review: only a second PC that does not answer sends the build here; one that answers keeps it', async () => {
  const { preReview } = await import('../scripts/pre-review.mjs');
  const ran = [];
  const run = (c) => (c.notRun ? Promise.resolve({ ...c, code: 1, out: c.notRun, ms: 0 }) : (ran.push(`${c.name}${c.cmd === 'ssh' ? ' (there)' : ' (here)'}`), Promise.resolve({ ...c, code: 0, out: '', ms: 1 })));
  await preReview({ repo: buildRepo(), base: 'base', node: process.execPath, remote, noCache: true, run, hold, waitHere: async () => '',
    sync: () => ({ ok: false, text: 'REMOTE-DOWN: pc2 does not answer by name or by any sanad.remoteAddress' }) });
  assert.deepEqual(ran.filter((x) => /^build\b/.test(x)), ['build a (here)'], 'the second PC does not answer: the build runs here');
  // The second PC answers, but its folder has no packages for the check: the check fails with its line, never here.
  ran.length = 0;
  const noPackages = (c) => (c.cmd === 'ssh' ? Promise.resolve({ ...c, code: 1, out: "Error: Cannot find module 'C:/r/app/node_modules/eslint/bin/eslint.js'", ms: 1 }) : run(c));
  const { lostThere } = await import('../scripts/pre-review.mjs');
  assert.equal(lostThere({ code: 1, out: "Cannot find module 'x/node_modules/eslint/bin/eslint.js'" }, 'lint'), 'its clone has no installed packages for this check');
  const r = await preReview({ repo: buildRepo(), base: 'base', node: process.execPath, remote, noCache: true, run: noPackages, hold, waitHere: async () => '',
    sync: () => ({ ok: true, placed: 'pc2 — pc2 is not busy (CPU 25%)' }) });
  assert.ok(!ran.some((x) => /^build\b.* \(here\)$/.test(x)), 'the build did not run here: ' + ran.join(', '));
  assert.doesNotMatch(r.text, /HERE: /);
});
