import './safe-env.mjs';
// 2026-12-22 (Codex review of 1.6.5): the runs again of a proof whose runs did not finish side by side.
// A5  a run again on edited code was saved, and proved, for the code the proof started on.
// A9  a remote .NET break proof without --then-green asked for the database again at each run again, and got no answer.
// A10 the run again halved the copies held, not the runs that really went side by side, and so did the worker count.
// A11 the second PC's services were held for each run once, while the wait for the result counted the runs again.
// A14 two proofs that ended together wrote one file, and one saved width was lost.
// Fake test commands only, each test's own state folder; no second PC, no ssh.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';
import * as cores from '../scripts/cores.mjs';
import * as rp from '../scripts/red-proof.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const script = path.join(scripts, 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-retry-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));

// Not inside a test run (holdToLimit holds nothing for a tool another test started); copies and state in this test's folders.
function envOf(extra = {}) {
  const tmp = fresh('tmp');
  return Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: fresh('state'), SANAD_PROJECTS_DIR: fresh('projects'), CLAUDE_CODE_SESSION_ID: '',
    GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp, ...extra }).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
}

// The fake test command. The first run of each version of app.cjs in R165_HANG (its values) never ends; every later run of
// it answers at once. R165_EDIT: that file of the working folder gets one more line while a run of a broken app goes on.
const CHECK = `
const fs = require('node:fs'), path = require('node:path');
const value = String(require(path.resolve('app.cjs')));
if (process.argv.includes('--list-tests')) { console.log('The following Tests are available:'); process.exit(0); }
const mark = path.join(process.env.R165_SHARED, 'ran-' + value);
const first = !fs.existsSync(mark);
fs.writeFileSync(mark, '');
if (first && value !== '2' && process.env.R165_EDIT) fs.appendFileSync(process.env.R165_EDIT, '// edited while the proof ran\\n');
if (first && String(process.env.R165_HANG || '').split(',').includes(value)) setInterval(() => {}, 1000);
else if (value !== '2') { console.log(' FAIL  src/a.test.cjs > app > is two' + String.fromCharCode(10) + 'AssertionError: expected ' + value + ' to be 2'); process.exit(1); }
else console.log('Tests  1 passed (1)');
`;
function repoOf(env) {
  const repo = fresh('repo');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.mkdirSync(path.join(repo, 'docs'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'dep.cjs'), 'module.exports = {};\n');
  fs.writeFileSync(path.join(repo, 'docs', 'notes.md'), 'Notes.\n');
  // check.cjs for a node command; test.js is what the stand-in dotnet (Node under that name) runs for "dotnet test".
  for (const f of ['check.cjs', 'test.js']) fs.writeFileSync(path.join(repo, f), CHECK);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  // Never under the memory floor here: that rule (one worker) is another test's.
  git('config', 'sanad.memoryFloor', '0');
  // 2026-12-23: with no number set, a Mac runs at most half its cores side by side: 1 on GitHub's 3-core Mac, so no run was beside another.
  git('config', 'sanad.cores', '4');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), "describe('app', () => {\n  it('is two', () => {});\n});\n");
  git('add', '--all'); git('commit', '-qm', 'fix');
  return { repo, git };
}
const brk = (value) => ({ name: `put ${value}`, file: 'app.cjs', find: 'module.exports = 2;', put: `module.exports = ${value};`, mustFail: ['is two'] });
const planOf = (o) => { const f = path.join(fresh('plan'), 'plan.json'); fs.writeFileSync(f, JSON.stringify(o)); return f; };
const breaksOf = (list) => { const f = path.join(fresh('breaks'), 'breaks.json'); fs.writeFileSync(f, JSON.stringify(list)); return f; };
const run = (args, env, cwd, more = {}) => spawnSync(process.execPath, [script, '--repo', cwd, ...args], { cwd, encoding: 'utf8', windowsHide: true, timeout: 400000, env, ...more });
const said = (r) => r.stdout + r.stderr;
const NODE_CHECK = ['--', process.execPath, 'check.cjs'];
// What the proofs run with this env saved: every proof record under its state folder.
function savedResults(env) {
  const found = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.json')) { try { found.push(JSON.parse(fs.readFileSync(p, 'utf8'))); } catch { /* not a record */ } } } };
  walk(env.SANAD_STATE_DIR);
  const records = found.filter((r) => r && r.entries);
  return {
    breaks: records.flatMap((r) => Object.values(r.perBreak || {}).flatMap((k) => Object.values(k))),
    greens: records.flatMap((r) => Object.values(r.runs || {}).flatMap((k) => Object.values(k))).filter((f) => f.green),
    ok: records.flatMap((r) => Object.values(r.entries)).filter((e) => e.ok === true),
  };
}
const MOVED = /^RED-PROOF: NOT PROVED ✗ — a file changed while the proof ran, so its runs did not all test the same code\. No result of this run is kept; run the proof again\.$/m;

test('[A5] a run again on edited code: nothing is proved, nothing is saved, and the proof fails', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const env = envOf({ R165_SHARED: fresh('shared'), R165_HANG: '3,4' });
  const { repo } = repoOf(env);
  env.R165_EDIT = path.join(repo, 'dep.cjs');
  const r = run(['--local', '--base', 'main', '--breaks', breaksOf([brk(3), brk(4)]), '--then-green', '--parallel', '2', '--timeout-min', '0.2', ...NODE_CHECK], env, repo);
  assert.match(fs.readFileSync(path.join(repo, 'dep.cjs'), 'utf8'), /edited while the proof ran/, 'the edit happened');
  assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED ✓/, said(r));
  assert.match(r.stdout, MOVED, said(r));
  assert.equal(r.status, 2, said(r));
  assert.deepEqual(savedResults(env), { breaks: [], greens: [], ok: [] }, 'no result of any run is kept');
});

test('[A5] an edit during a first run, with no run again: the same, and the other run is stopped', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  // The run of 3 edits the folder and ends; the run of 4 would never end: it is stopped, long before its limit.
  const env = envOf({ R165_SHARED: fresh('shared'), R165_HANG: '4' });
  const { repo } = repoOf(env);
  env.R165_EDIT = path.join(repo, 'dep.cjs');
  const r = run(['--local', '--base', 'main', '--breaks', breaksOf([brk(3), brk(4)]), '--then-green', '--parallel', '2', '--timeout-min', '0.5', ...NODE_CHECK], env, repo);
  assert.match(r.stdout, MOVED, said(r));
  assert.doesNotMatch(r.stdout, /stopped at the time limit|running (?:it|them) again/, said(r));
  assert.equal(r.status, 2, said(r));
  assert.deepEqual(savedResults(env), { breaks: [], greens: [], ok: [] }, 'no result of any run is kept');
});

test('[A5] control: a document edited while the proof runs changes no code, so the runs again count', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const env = envOf({ R165_SHARED: fresh('shared'), R165_HANG: '3,4' });
  const { repo } = repoOf(env);
  env.R165_EDIT = path.join(repo, 'docs', 'notes.md');
  const r = run(['--local', '--base', 'main', '--breaks', breaksOf([brk(3), brk(4)]), '--then-green', '--parallel', '2', '--timeout-min', '0.2', ...NODE_CHECK], env, repo);
  assert.match(r.stdout, /running them again, 1 at a time/, said(r));
  assert.match(r.stdout, /RED-PROOF: PROVED ✓ — 2 break\(s\) caught, green on the fix/, said(r));
  assert.equal(r.status, 0, said(r));
  assert.deepEqual(savedResults(env).breaks.map((b) => b.state), ['caught', 'caught']);
});

test('[A9] a .NET break proof without green on the test machine: the database\'s one "ready" holds for the runs again', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const env = envOf({ R165_SHARED: fresh('shared'), R165_HANG: '3,4' });
  const { repo, git } = repoOf(env);
  // A stand-in dotnet: Node under that name, so "dotnet test ..." runs the fixture's test.js.
  const dotnet = path.join(fresh('bin'), process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
  if (process.platform === 'win32') { try { fs.linkSync(process.execPath, dotnet); } catch { fs.copyFileSync(process.execPath, dotnet); } } else fs.symlinkSync(process.execPath, dotnet);
  const plan = planOf({ commit: git('rev-parse', 'HEAD'), green: false, watchDb: true, breaks: [brk(3), brk(4)], testFiles: ['src/a.test.cjs'] });
  // The machine that asked answers WAIT once and closes the input, as runRemote does.
  const r = run(['--local', '--plan', plan, '--parallel', '2', '--timeout-min', '0.2', '--', dotnet, 'test', 'A.Tests/A.Tests.csproj'], env, repo, { input: 'ready\n' });
  assert.match(r.stdout, /RED-PROOF: 2 run\(s\) did not finish while others ran beside them; running them again/, said(r));
  assert.equal(r.stdout.split('RED-PROOF-DB-WAIT: ready?').length - 1, 1, `the database is asked for once: ${said(r)}`);
  assert.match(r.stdout, /RED-PROOF: PROVED ✓ — 2 break\(s\) caught/, said(r));
  assert.equal(r.status, 0, said(r));
});

test('[A10] eight copies asked, six breaks resumed, two run together and time out: they run again one at a time', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const env = envOf({ R165_SHARED: fresh('shared'), R165_HANG: '9,10' });
  const { repo } = repoOf(env);
  const old = [3, 4, 5, 6, 7, 8].map(brk);
  const args = (list) => ['--local', '--base', 'main', '--breaks', breaksOf(list), '--then-green', '--parallel', '8', '--timeout-min', '0.2', ...NODE_CHECK];
  const first = run(args(old), env, repo);
  assert.match(first.stdout, /RED-PROOF: PROVED ✓ — 6 break\(s\) caught/, said(first));
  // This session's log shows the six caught on this tree, as the host writes it (a tool call and its result).
  const folder = path.join(env.SANAD_PROJECTS_DIR, path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 's1.jsonl'), [
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'node red-proof.mjs --breaks b.json -- node check.cjs' } }] } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: first.stdout }] }, toolUseResult: { stdout: first.stdout, stderr: '' } }), ''].join('\n'));
  const r = run(args([...old, brk(9), brk(10)]), env, repo);
  assert.match(r.stdout, /^RESUMED 6 of 8 breaks/m, said(r));
  assert.match(r.stdout, /RED-PROOF: 2 run\(s\) did not finish while others ran beside them; running them again, 1 at a time, before any verdict/, said(r));
  assert.equal(r.stdout.split('before any verdict').length - 1, 1, `one pass again is enough: ${said(r)}`);
  assert.match(r.stdout, /RED-PROOF: PROVED ✓ — 8 break\(s\) caught/, said(r));
});

test('[A10] the worker count is the machine\'s cores over the runs that really go side by side, and the width said is the halved one', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const env = envOf({ R165_SHARED: fresh('shared') });
  const { repo, git } = repoOf(env);
  fs.writeFileSync(path.join(repo, 'src', 'real.test.cjs'), "const test = require('node:test');\nconst assert = require('node:assert');\nconst fs = require('node:fs');\nconst path = require('node:path');\ntest('is two', () => {\n  const value = require('../app.cjs');\n  const mark = path.join(process.env.R165_SHARED, 'ran-' + value);\n  const first = !fs.existsSync(mark);\n  fs.writeFileSync(mark, '');\n  if (first && value !== 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); // never ends, and uses no core\n  assert.strictEqual(value, 2);\n});\n");
  git('add', '--all'); git('commit', '-qm', 'a real test');
  const plan = planOf({ commit: git('rev-parse', 'HEAD'), green: true, breaks: [brk(3), brk(4)], testFiles: ['src/real.test.cjs'],
    old: [{ file: 'app.cjs', content64: Buffer.from('module.exports = 1;\n').toString('base64') }] });
  // Four runs (the old code, two breaks, green) and four copies; green runs alone, so three go side by side.
  const r = run(['--local', '--plan', plan, '--parallel', '4', '--timeout-min', '0.2', '--', process.execPath, '--test', 'src/real.test.cjs'], env, repo);
  const counts = [...r.stdout.matchAll(/CORES: node --test runs with --test-concurrency=(\d+)/g)].map((m) => Number(m[1]));
  const all = cores.machineCores();
  assert.deepEqual(counts, [...new Set([Math.max(1, Math.floor(all / 3)), all])], said(r));
  assert.match(r.stdout, /RED-PROOF: 3 run\(s\) did not finish while others ran beside them; running them again, 1 at a time/, said(r));
  assert.match(r.stdout, /^RED-PROOF-WIDTH: 1$/m, said(r));
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/, said(r));
});

test('[A10] fewer runs than the width asked say nothing about that width: none is said to save', () => {
  const env = envOf({ R165_SHARED: fresh('shared') });
  const { repo, git } = repoOf(env);
  const plan = planOf({ commit: git('rev-parse', 'HEAD'), green: true, breaks: [brk(3), brk(4)], testFiles: ['src/a.test.cjs'] });
  const few = run(['--local', '--plan', plan, '--parallel', '8', ...NODE_CHECK], env, repo);
  assert.match(few.stdout, /RED-PROOF: PROVED ✓/, said(few));
  assert.doesNotMatch(few.stdout, /^RED-PROOF-WIDTH:/m, said(few));
  const full = run(['--local', '--plan', plan, '--parallel', '2', ...NODE_CHECK], env, repo);
  assert.match(full.stdout, /^RED-PROOF-WIDTH: 2$/m, said(full));
});

test('[A11] the second PC\'s services are held as long as the proof may wait there, its runs again counted', () => {
  const env = envOf();
  const { repo, git } = repoOf(env);
  for (const [k, v] of [['sanad.remoteHost', 'pc-test'], ['sanad.remoteRepo', 'C:/r/repo']]) git('config', k, v);
  askSecondPc(repo, { state: env.SANAD_STATE_DIR, merged: true });
  const dir = fresh('remote'), out = path.join(dir, 'hold.txt');
  // A stand-in sync that writes the minutes it was given and fails: nothing is sent.
  fs.writeFileSync(path.join(dir, 'remote-sync.sh'), '#!/usr/bin/env bash\nprintf \'%s\' "${SANAD_SERVICES_HOLD_MINUTES:-unset}" > "$HOLD_OUT"\necho "FAILED: a stand-in"\nexit 1\n');
  const r = run(['--base', 'main', '--breaks', breaksOf([brk(3), brk(4), brk(5)]), '--then-green', '--parallel', '4', '--timeout-min', '3', ...NODE_CHECK],
    // Marked as inside a test run, so the placement reads no real PC's load (place-run.mjs): the stand-in machine answers.
    { ...env, NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT || 'child', SANAD_REMOTE_DIR: dir, HOLD_OUT: out }, repo);
  assert.match(r.stdout, /the test machine was not synced — FAILED: a stand-in/, said(r));
  // Three breaks and green: the wait for the result counts each twice, and one wave per halving of 4 (two).
  const wait = rp.remoteWaitMinutes(3, 2 * 4 + rp.retryPasses(4));
  assert.equal(Number(fs.readFileSync(out, 'utf8')), rp.SYNC_LIMIT_MS / 60000 + wait, 'the sync\'s limit and the whole wait');
});

test('[A14] proofs that end together, each of its own command: every width is kept', async () => {
  const env = envOf();
  const { repo } = repoOf(env);
  const EACH = 40, WRITERS = 3;
  // The writers start together: each says it is ready, and all wait for one sign.
  const signs = fresh('signs'), go = path.join(signs, 'go');
  const code = `const { saveWidth, widthKey } = await import(${JSON.stringify(pathToFileURL(path.join(scripts, 'cores.mjs')).href)});
    const fs = await import('node:fs');
    await saveWidth(${JSON.stringify(repo)}, widthKey('here', '', ['warm-up', process.argv[1]]), 1);
    fs.writeFileSync(${JSON.stringify(signs + path.sep + 'ready-')} + process.argv[1], '');
    while (!fs.existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 5));
    for (let i = 0; i < ${EACH}; i++) await saveWidth(${JSON.stringify(repo)}, widthKey('here', '', ['writer', process.argv[1], String(i)]), i + 1);`;
  const ended = Array.from({ length: WRITERS }, (_, w) => new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code, String(w)], { cwd: repo, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (status) => resolve({ status, err }));
  }));
  for (let i = 0; i < 1200 && fs.readdirSync(signs).length < WRITERS; i++) await new Promise((r) => setTimeout(r, 50));
  fs.writeFileSync(go, '');
  for (const r of await Promise.all(ended)) assert.equal(r.status, 0, r.err);
  const keep = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = env.SANAD_STATE_DIR;
  try {
    const lost = [];
    for (let w = 0; w < WRITERS; w++) for (let i = 0; i < EACH; i++) {
      if (await cores.savedWidth(repo, cores.widthKey('here', '', ['writer', String(w), String(i)])) !== i + 1) lost.push(`${w}/${i}`);
    }
    assert.deepEqual(lost, [], `${lost.length} of ${EACH * WRITERS} saved widths were lost`);
  } finally { if (keep === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = keep; }
});
