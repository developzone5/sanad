// parts.test.mjs — the parts of the test run (parts.mjs): every test file of the repository is in exactly one part, a file
// in no part or in two parts fails the check, and the files a part's folder holds are the ones `node --test` would run.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARTS, problems, testFiles, suiteOf, SUITES, MACOS_GROUPS, MACOS_JOBS, macosProblems } from './parts.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, '..', '..');
const TOOL = path.join(here, 'parts.mjs');

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
/** A made-up repository with the given files (path → text). */
function repo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-'));
  made.push(dir);
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}
const tool = (...args) => {
  const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};

test('this repository: every test file of both suites is in exactly one part, and the matrix names every part', () => {
  assert.deepEqual(problems(REPO), []);
  const r = tool('matrix', REPO);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^PARTS: every test file is in exactly one part \(\d+ files, \d+ parts\)$/m);
  const line = r.out.split('\n').find((l) => l.startsWith('matrix='));
  assert.deepEqual(JSON.parse(line.slice('matrix='.length)), { part: PARTS.map((p) => p.name) });
  const count = PARTS.reduce((n, p) => n + (p.files ? p.files.length : testFiles(path.join(REPO, p.folder)).length), 0);
  const all = testFiles(path.join(REPO, 'hooks/tests')).length + testFiles(path.join(REPO, 'skills/gate/tests')).length;
  assert.equal(count, all, 'each test file once: the parts hold as many files as the two suites');
});

// 2026-12-11 (owner): macOS runs 3 jobs in all, validate inside the first; a job waiting for a Mac is not cancelled at 15 min.
test('macOS: every part in exactly one of at most 3 groups, the matrix line names them, and the workflow uses it', () => {
  assert.equal(MACOS_JOBS, 3);
  assert.deepEqual(macosProblems(), []);
  assert.ok(MACOS_GROUPS.length <= MACOS_JOBS);
  assert.deepEqual(MACOS_GROUPS.flat().sort(), PARTS.map((p) => p.name).sort(), 'each part once');
  const r = tool('matrix', REPO);
  const line = r.out.split('\n').find((l) => l.startsWith('macos='));
  assert.deepEqual(JSON.parse(line.slice('macos='.length)), { group: MACOS_GROUPS.map((g) => g.join('+')) });
  // The workflow: no part or validate job on macOS; one macOS job per group, the first also validating; macOS waits up
  // to 30 minutes, Windows and Linux keep 15.
  const yml = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'tests.yml'), 'utf8').replace(/\r\n/g, '\n');
  const jobs = yml.split(/\n(?=  [\w-]+:\n)/);
  const job = (name) => jobs.find((j) => j.startsWith(`  ${name}:\n`) || j.includes(`\n  ${name}:\n`)) || '';
  assert.match(job('tests'), /os: \[windows-latest, ubuntu-latest\]/);
  assert.match(job('tests-macos'), /runs-on: macos-latest/);
  assert.match(job('tests-macos'), /group: \$\{\{ fromJSON\(needs\.parts\.outputs\.macos\)\.group \}\}/);
  assert.match(job('parts'), /macos: \$\{\{ steps\.parts\.outputs\.macos \}\}/);
  assert.match(job('validate'), /os: \[windows-latest, ubuntu-latest\]/);
  assert.match(job('validate'), /timeout-minutes: 15\n/);
  assert.match(job('tests'), /timeout-minutes: 15\n/);
  assert.match(job('tests-macos'), /timeout-minutes: 30\n/);
  for (const step of ['claude plugin validate .', "scripts/setup.mjs') --check", 'node --test']) {
    assert.ok(job('validate').includes(step), 'validate: ' + step);
    const block = job('tests-macos').split(/\n {6}- /).find((s) => s.includes(step)) || '';
    assert.ok(block, 'tests-macos: ' + step);
    assert.match(block, /\n {8}if: strategy\.job-index == 0\n/, 'only in the first group: ' + step);
  }
});

test('macOS groups: a part in no group, in two, an unknown name, an empty group and too many groups fail', () => {
  const parts = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
  assert.deepEqual(macosProblems(parts, [['a'], ['b', 'c']]), []);
  assert.deepEqual(macosProblems(parts, [['a'], ['b']]), ['part c: in no macOS group — add it to one group in MACOS_GROUPS']);
  assert.deepEqual(macosProblems(parts, [['a', 'b'], ['b', 'c']]), ['part b: in 2 macOS groups']);
  assert.deepEqual(macosProblems(parts, [['a', 'b', 'c', 'x']]), ['macOS group part x: no such part']);
  assert.deepEqual(macosProblems(parts, [['a', 'b', 'c'], []]), ['macOS group 2 has no part']);
  assert.deepEqual(macosProblems(parts, [['a'], ['b'], ['c']], 2), ['macOS: 3 groups, more than 2 jobs']);
  assert.deepEqual(macosProblems([{ name: 'a+b' }], [['a+b']]), ['part a+b: a "+" in the name — it joins the parts of a macOS group']);
});

test('the parts: the hook suite in two, the gate suite in parts, the .NET build and the walks in parts of their own', () => {
  // 2026-12-23 (owner, 1.6.5): the hook suite took up to 12.4 of the 15 minutes on Windows. Only the part named `hooks` gets TypeScript.
  assert.deepEqual(PARTS.filter((p) => suiteOf(p) === 'hooks').map((p) => p.name), ['hooks', 'hooks-2']);
  assert.ok(PARTS.find((p) => p.name === 'hooks').files.includes('native-runners.test.mjs'));
  assert.deepEqual(PARTS.find((p) => p.name === 'one-build').files, ['r165-one-build.test.mjs']);
  // 2026-12-15 (owner, 1.5.0: "walk tests: a medium task, and a task split into two PRs"): the two new walks join the part.
  // 2026-12-23: the walks are three parts, so no job comes near the 15-minute budget on Windows.
  assert.deepEqual(PARTS.find((p) => p.name === 'walk').files.sort(), ['light-path-walk.test.mjs', 'real-walk.test.mjs', 'v15-walk-medium.test.mjs']);
  assert.deepEqual(PARTS.find((p) => p.name === 'walk-2').files, ['pr2-walk.test.mjs']);
  assert.deepEqual(PARTS.find((p) => p.name === 'walk-3').files.sort(), ['pr2-walk-again.test.mjs', 'v15-walk-split.test.mjs']);
  assert.ok(PARTS.filter((p) => /^gate-\d+$/.test(p.name)).length >= 4, 'the gate suite is cut in several parts');
  assert.deepEqual([...new Set(PARTS.map(suiteOf))].sort(), ['gate', 'hooks']);
});

const two = (files) => [
  { name: 'all-a', folder: 'a' },
  { name: 'b-1', folder: 'b', files: files[0] },
  { name: 'b-2', folder: 'b', files: files[1] },
];

test('a test file in no part fails the check and is named', () => {
  const dir = repo({ 'a/one.test.mjs': '', 'b/x.test.mjs': '', 'b/y.test.mjs': '', 'b/new.test.mjs': '', 'b/helper.mjs': '' });
  assert.deepEqual(problems(dir, two([['x.test.mjs'], ['y.test.mjs']]), []),
    ['b/new.test.mjs: in no part — add it to one part in .github/scripts/parts.mjs']);
});

test('a suite folder left out of every part: each of its test files is in no part', () => {
  const dir = repo({ 'a/one.test.mjs': '', 'b/x.test.mjs': '', 'b/y.test.mjs': '', 'h/hook.test.mjs': '' });
  assert.deepEqual(problems(dir, two([['x.test.mjs'], ['y.test.mjs']]), ['a', 'b', 'h']),
    ['h/hook.test.mjs: in no part — add it to one part in .github/scripts/parts.mjs']);
  assert.deepEqual(SUITES, ['hooks/tests', 'skills/gate/tests']);
  const noHooks = PARTS.filter((p) => suiteOf(p) !== 'hooks');
  const bad = problems(REPO, noHooks);
  assert.equal(bad.length, testFiles(path.join(REPO, 'hooks/tests')).length, bad.join('\n'));
  assert.ok(bad.every((b) => /^hooks\/tests\/\S+: in no part/.test(b)), bad.join('\n'));
});

test('a test file in two parts fails the check and names both parts', () => {
  const dir = repo({ 'a/one.test.mjs': '', 'b/x.test.mjs': '', 'b/y.test.mjs': '' });
  assert.deepEqual(problems(dir, two([['x.test.mjs', 'y.test.mjs'], ['y.test.mjs']]), []), ['b/y.test.mjs: in 2 parts (b-1, b-2)']);
  const whole = [{ name: 'all-b', folder: 'b' }, { name: 'b-1', folder: 'b', files: ['x.test.mjs'] }];
  assert.deepEqual(problems(dir, [{ name: 'all-a', folder: 'a' }, ...whole], []), ['b/x.test.mjs: in 2 parts (all-b, b-1)']);
});

test('a test file name with a glob character fails the check: node would read it as a pattern', () => {
  const dir = repo({ 'b/case1.test.mjs': '', 'b/case[12].test.mjs': '' });
  assert.deepEqual(problems(dir, [{ name: 'b-1', folder: 'b', files: ['case1.test.mjs'] }, { name: 'b-2', folder: 'b', files: ['case[12].test.mjs'] }], []),
    ['b/case[12].test.mjs: a glob character in the name — node --test reads it as a pattern; rename the file']);
});

test('a listed file that is no test file, an empty part, a missing folder and a name used twice fail the check', () => {
  const dir = repo({ 'a/one.test.mjs': '', 'b/x.test.mjs': '', 'b/helper.mjs': '' });
  assert.deepEqual(problems(dir, two([['x.test.mjs', 'gone.test.mjs', 'helper.mjs'], []]), []), [
    'b/gone.test.mjs: in part b-1, but no such test file',
    'b/helper.mjs: in part b-1, but no such test file',
    'part b-2 has no file',
  ]);
  assert.deepEqual(problems(dir, [{ name: 'p', folder: 'a' }, { name: 'p', folder: 'c' }], []),
    ['part p is named twice', 'c: the folder does not exist']);
});

test('the check fails the run: exit 1 with each problem, and no matrix line', () => {
  const dir = repo({ 'hooks/tests/h.test.mjs': '', 'skills/gate/tests/stray.test.mjs': '' });
  const r = tool('matrix', dir);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /^PARTS: skills\/gate\/tests\/stray\.test\.mjs: in no part — add it to one part in \.github\/scripts\/parts\.mjs$/m);
  assert.match(r.out, /^PARTS: FAILED — \d+ problem\(s\)$/m);
  assert.doesNotMatch(r.out, /^matrix=/m);
  assert.equal(tool('list').code, 2);
});

// 2026-12-14 (PR #112, Linux CI): on Linux and macOS a write to a pipe finishes later, and process.exit() dropped the end of
// a long problem list, so the test above failed there. Here stdout writes later on every system, as a pipe does on Linux.
test('[r17 109] a long failed check prints every line when stdout writes later, as a pipe on Linux does', () => {
  const late = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'parts-late-')), 'late-stdout.cjs');
  made.push(path.dirname(late));
  fs.writeFileSync(late, 'const w = process.stdout.write.bind(process.stdout);\n'
    + 'process.stdout.write = (chunk, enc, cb) => { setImmediate(() => w(chunk, enc, cb)); return true; };\n');
  const later = (...args) => spawnSync(process.execPath, ['--require', late, TOOL, ...args], { encoding: 'utf8' });
  // Positive control: a passing check prints its lines and exits 0.
  let r = later('check', REPO);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^PARTS: every test file is in exactly one part \(\d+ files, \d+ parts\)$/m);
  // The finding: a failed check with a problem for every listed file still prints them all, the last line too.
  const dir = repo({ 'hooks/tests/h.test.mjs': '', 'skills/gate/tests/stray.test.mjs': '' });
  r = later('matrix', dir);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.at(-1), `PARTS: FAILED — ${lines.length - 1} problem(s)`);
  assert.equal(lines.length - 1, problems(dir).length + macosProblems().length);
  assert.ok(lines.includes('PARTS: skills/gate/tests/stray.test.mjs: in no part — add it to one part in .github/scripts/parts.mjs'));
  assert.doesNotMatch(r.stdout, /^matrix=/m);
  // A wrong command still exits 2.
  assert.equal(later('list').status, 2);
});

test('the files a folder holds are exactly the ones `node --test` runs there with no file named', () => {
  const cjs = (n) => `require('node:fs').appendFileSync(process.env.PARTS_LOG, ${JSON.stringify(n)} + '\\n');\n`;
  const esm = (n) => `import fs from 'node:fs';\nfs.appendFileSync(process.env.PARTS_LOG, ${JSON.stringify(n)} + '\\n');\n`;
  // "test-.mjs" and "_test.cjs": a star of the pattern that matches nothing (Codex note 1); ".test.mjs" starts with a dot.
  const names = ['a.test.mjs', 'b-test.js', 'c_test.cjs', 'test-d.mjs', 'test.js', 'test/e.mjs', 'sub/f.test.js', 'g.test.ts',
    'test-.mjs', '_test.cjs', '.test.mjs', 'helper.mjs', 'h.spec.js', 'testing.mjs', 'node_modules/x.test.mjs'];
  const dir = repo(Object.fromEntries(names.map((n) => [n, /\.m[jt]s$/.test(n) ? esm(n) : cjs(n)])));
  const log = path.join(dir, '..', path.basename(dir) + '.log');
  made.push(log);
  const env = { ...process.env, PARTS_LOG: log };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const ran = fs.readFileSync(log, 'utf8').trim().split('\n').sort();
  assert.deepEqual(testFiles(dir).sort(), ran);
  assert.deepEqual(ran, ['_test.cjs', 'a.test.mjs', 'b-test.js', 'c_test.cjs', 'g.test.ts', 'sub/f.test.js', 'test-.mjs', 'test-d.mjs', 'test.js', 'test/e.mjs']);
});
