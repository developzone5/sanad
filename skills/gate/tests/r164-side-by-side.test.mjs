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
