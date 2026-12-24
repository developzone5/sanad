import './safe-env.mjs';
// 2026-12-22 (third read of 1.6.5): every run of a proof tests the code the proof started on, and what it saves is what ran.
// - A file edited while a copy was made, and put back before that run ended, was not seen: the result of the edited code was
//   saved, and proved, for the code of the start.
// - A proof in the work folder (--parallel 1) did not look for an edit at all.
// - A --log inside the repository that git does not ignore was seen as a change of the code after the first run.
// - After a run that ran again alone, a width that never ran side by side was saved.
// Fake test commands only, each test's own state folder; no second PC, no ssh.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-one-code-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const slash = (p) => p.replace(/\\/g, '/');

function envOf(extra = {}, config = []) {
  const tmp = fresh('tmp'), gitConfig = path.join(fresh('config'), 'gitconfig');
  fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ...config, ''].join('\n'));
  return Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: fresh('state'), SANAD_PROJECTS_DIR: fresh('projects'), CLAUDE_CODE_SESSION_ID: '',
    GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp, ...extra }).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));
}
const LOOSE = 'module.exports = { strict: false };\n', STRICT = 'module.exports = { strict: true };\n';
// The fake test command: 2 passes, 3 fails, 4 fails only when dep.cjs is strict. `more` runs first and may use value and dep.
const checkOf = (more = '') => `
const fs = require('node:fs'), path = require('node:path');
const value = require(path.resolve('app.cjs')), dep = require(path.resolve('dep.cjs'));
const verdict = () => {
  if (value === 3 || (value === 4 && dep.strict)) { console.log(' FAIL  src/a.test.cjs > app > is two' + String.fromCharCode(10) + 'AssertionError: expected ' + value + ' to be 2'); process.exit(1); }
  console.log('Tests  1 passed (1)');
};
${more || 'verdict();'}
`;
// dep.cjs is an uncommitted change of the work folder, so every copy gets it from there.
function repoOf(env, check) {
  const repo = fresh('repo');
  fs.mkdirSync(path.join(repo, 'src'));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'dep.cjs'), 'module.exports = {};\n');
  fs.writeFileSync(path.join(repo, 'check.cjs'), check);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'out/\n');
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.memoryFloor', '0');
  // 2026-12-23: with no number set, a Mac runs at most half its cores side by side: 1 on GitHub's 3-core Mac, so nothing ran beside.
  git('config', 'sanad.cores', '4');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), "describe('app', () => {\n  it('is two', () => {});\n});\n");
  git('add', '--all'); git('commit', '-qm', 'fix');
  fs.writeFileSync(path.join(repo, 'dep.cjs'), LOOSE);
  return { repo, git };
}
const brk = (value) => ({ name: `put ${value}`, file: 'app.cjs', find: 'module.exports = 2;', put: `module.exports = ${value};`, mustFail: ['is two'] });
const jsonOf = (o) => { const f = path.join(fresh('json'), 'list.json'); fs.writeFileSync(f, JSON.stringify(o)); return f; };
const run = (args, env, cwd) => spawnSync(process.execPath, [script, '--repo', cwd, '--local', ...args, '--', process.execPath, 'check.cjs'], { cwd, encoding: 'utf8', windowsHide: true, timeout: 240000, env });
const said = (r) => r.stdout + r.stderr;
// Every break result and passing run the proofs of this env saved.
function savedResults(env) {
  const found = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.json')) { try { found.push(JSON.parse(fs.readFileSync(p, 'utf8'))); } catch { /* not a record */ } } } };
  walk(env.SANAD_STATE_DIR);
  const records = found.filter((r) => r && r.entries);
  return { breaks: records.flatMap((r) => Object.values(r.perBreak || {}).flatMap((k) => Object.values(k))), ok: records.flatMap((r) => Object.values(r.entries)).filter((e) => e.ok === true) };
}
const MOVED = /^RED-PROOF: NOT PROVED ✗ — a file changed while the proof ran, so its runs did not all test the same code\. No result of this run is kept; run the proof again\.$/m;

test('an edit that a copy took and that was put back before the run ended: nothing is proved and nothing is saved', () => {
  // A git hook edits dep.cjs while the second copy is made (its checkout comes before the uncommitted files are copied in);
  // the run of 4 puts it back at once, and the run of 3 waits for that, so no run ends while the folder shows the edit.
  const hooks = fresh('hooks'), marks = fresh('marks');
  fs.writeFileSync(path.join(hooks, 'post-checkout'), ['#!/bin/sh', '[ -n "$R165_MARKS" ] || exit 0', 'n=$(cat "$R165_MARKS/count" 2>/dev/null || echo 0)', 'n=$((n+1))', 'echo $n > "$R165_MARKS/count"',
    `if [ $n = 2 ]; then echo 'module.exports = { strict: true };' > "$R165_DEP"; : > "$R165_MARKS/edited"; fi`, 'exit 0', ''].join('\n'), { mode: 0o755 });
  const env = envOf({}, ['[core]', `\thooksPath = ${slash(hooks)}`]);
  const { repo } = repoOf(env, checkOf(`
if (value === 4) { fs.writeFileSync(process.env.R165_DEP, ${JSON.stringify(LOOSE)}); fs.writeFileSync(path.join(process.env.R165_MARKS, 'back'), ''); }
const wait = setInterval(() => { if (value !== 3 || fs.existsSync(path.join(process.env.R165_MARKS, 'back'))) { clearInterval(wait); verdict(); } }, 50);`));
  Object.assign(env, { R165_MARKS: slash(marks), R165_DEP: slash(path.join(repo, 'dep.cjs')) });
  const r = run(['--base', 'main', '--breaks', jsonOf([brk(4), brk(3)]), '--then-green', '--parallel', '2'], env, repo);
  assert.ok(fs.existsSync(path.join(marks, 'edited')), `the edit happened: ${said(r)}`);
  assert.doesNotMatch(r.stdout, /BREAK ✓ put 4|RED-PROOF: PROVED ✓/, said(r));
  assert.match(r.stdout, MOVED, said(r));
  assert.equal(r.status, 2, said(r));
  assert.deepEqual(savedResults(env), { breaks: [], ok: [] }, 'no result of any run is kept');
});

test('a proof in the work folder stops too when a file changes while it runs', () => {
  const env = envOf();
  const { repo } = repoOf(env, checkOf("if (value === 3) fs.writeFileSync(process.env.R165_DEP, " + JSON.stringify(STRICT) + ");\nverdict();"));
  env.R165_DEP = path.join(repo, 'dep.cjs');
  const r = run(['--base', 'main', '--breaks', jsonOf([brk(3), brk(4)]), '--then-green', '--parallel', '1'], env, repo);
  assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED ✓/, said(r));
  assert.match(r.stdout, MOVED, said(r));
  assert.deepEqual(savedResults(env), { breaks: [], ok: [] }, 'no result of any run is kept');
  assert.equal(fs.readFileSync(path.join(repo, 'app.cjs'), 'utf8'), 'module.exports = 2;\n', 'the broken file is put back');
});

test('control: the same proofs with no edit are proved, with the uncommitted file in every copy', () => {
  for (const parallel of ['1', '2']) {
    const env = envOf();
    const { repo } = repoOf(env, checkOf());
    fs.writeFileSync(path.join(repo, 'dep.cjs'), STRICT);
    const r = run(['--base', 'main', '--breaks', jsonOf([brk(3), brk(4)]), '--then-green', '--parallel', parallel], env, repo);
    assert.match(r.stdout, /RED-PROOF: PROVED ✓ — 2 break\(s\) caught, green on the fix/, said(r));
    assert.deepEqual(savedResults(env).breaks.map((b) => b.state), ['caught', 'caught']);
  }
});

test('a --log in the repository that git does not ignore is refused before anything runs, and is not written', () => {
  const env = envOf();
  const { repo } = repoOf(env, checkOf());
  const breaks = jsonOf([brk(3)]);
  for (const log of ['proof.txt', path.join('src', 'proof.log')]) {
    const at = path.join(repo, log);
    const r = run(['--base', 'main', '--breaks', breaks, '--then-green', '--parallel', '2', '--log', at], env, repo);
    assert.match(r.stdout, /^RED-PROOF: --log .* is inside the repository and git does not ignore it/m, said(r));
    assert.match(r.stdout, /^RED-PROOF: REFUSED — nothing ran$/m, said(r));
    assert.equal(r.status, 2, said(r));
    assert.equal(fs.existsSync(at), false, 'no log is left in the work folder');
  }
});

test('control: a --log in an ignored place, in .git, in a document or outside the repository goes on', () => {
  const env = envOf();
  const { repo } = repoOf(env, checkOf());
  fs.mkdirSync(path.join(repo, 'out')); fs.mkdirSync(path.join(repo, 'docs'));
  const breaks = jsonOf([brk(3)]);
  for (const at of [path.join(repo, 'out', 'proof.log'), path.join(repo, '.git', 'proof.log'), path.join(repo, 'docs', 'proof.md'), path.join(fresh('logs'), 'proof.log')]) {
    const r = run(['--base', 'main', '--breaks', breaks, '--then-green', '--parallel', '2', '--fresh', '--log', at], env, repo);
    assert.match(r.stdout, /RED-PROOF: PROVED ✓ — 1 break\(s\) caught, green on the fix/, `${at}\n${said(r)}`);
    assert.match(fs.readFileSync(at, 'utf8'), /RED-PROOF: PROVED ✓/, at);
  }
});

test('four run together, one does not finish and runs again alone: no width is said to save', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const marks = fresh('marks');
  const env = envOf({ R165_MARKS: marks });
  const { repo, git } = repoOf(env, checkOf(`
const mark = path.join(process.env.R165_MARKS, 'ran-' + value), first = !fs.existsSync(mark);
fs.writeFileSync(mark, '');
if (value === 13 && first) setInterval(() => {}, 1000);
else if (value > 9) { console.log(' FAIL  src/a.test.cjs > app > is two' + String.fromCharCode(10) + 'AssertionError: expected ' + value + ' to be 2'); process.exit(1); }
else verdict();`));
  const plan = jsonOf({ commit: git('rev-parse', 'HEAD'), green: true, breaks: [10, 11, 12, 13].map(brk), testFiles: ['src/a.test.cjs'] });
  const r = run(['--plan', plan, '--parallel', '4', '--timeout-min', '0.2'], env, repo);
  assert.match(r.stdout, /RED-PROOF: 1 run\(s\) did not finish while others ran beside them; running it again, 2 at a time/, said(r));
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/, said(r));
  assert.doesNotMatch(r.stdout, /^RED-PROOF-WIDTH:/m, said(r));
});
