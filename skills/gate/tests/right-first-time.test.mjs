// 2026-12-02 (test 7, task 5): the printed steps are right the first time. Each test here is one of the owner's seven points.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'right-first-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'empty.gitconfig'), '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state') });

function repo() {
  const dir = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (n, t) => { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), t); };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  return { dir, git, write };
}
const tool = (name, args) => spawnSync(process.execPath, [path.join(scripts, name), ...args], { encoding: 'utf8', windowsHide: true });
const places = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => /^P\d/.test(l)).map((l) => l.replace(/^P\d+(?: \(\w+\))? · /, '').replace(/ →.*$/, ''));

test('packages: an optional package of another system is not missing; any other one still is', async () => {
  const { packageInstalls } = await import('../scripts/sanad.mjs');
  const web = fs.mkdtempSync(path.join(root, 'web-'));
  const lock = { packages: { '': {}, 'node_modules/vite': {}, 'node_modules/@esbuild/aix-ppc64': { optional: true } } };
  fs.writeFileSync(path.join(web, 'package-lock.json'), JSON.stringify(lock));
  fs.mkdirSync(path.join(web, 'node_modules'));
  fs.writeFileSync(path.join(web, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/vite': {} } }));
  assert.deepEqual(packageInstalls(web), [], 'a good install');
  fs.writeFileSync(path.join(web, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: {} }));
  assert.equal(packageInstalls(web).length, 1, 'vite is missing');
});

test('base: a printed check carries the base `next` judges by, also when the branch moved on', async () => {
  const { STEPS } = await import('../scripts/steps.mjs');
  const c = { gate: '/g', repo: '/r', notes: '/n', base: 'f0f0f0f', checkBase: 'c33e1cbe13f', size: 'small', lane: 'small', engine: 'claude', sides: [] };
  const step = STEPS.find((s) => s.id === 'checks-before-proof');
  const f = { lane: 'small', size: 'small', has: {}, open: {}, switches: {}, git: {}, checks: {}, pins: [], notes: {}, proof: {}, suite: {}, installs: [], proofLogs: [] };
  const lines = step.lines(c, f).map((l) => l.text).filter((t) => /pre-review\.mjs/.test(t));
  assert.ok(lines.length > 0);
  for (const l of lines) assert.match(l, /pre-review\.mjs --before-proof --repo \/r --base c33e1cbe13f /);
});

// The page component is changed inside; its word stands in a comment, a document and a style sheet.
function pageRepo() {
  const r = repo();
  r.write('web/Topbar.tsx', "import { roleWord } from './roles';\nexport default function Topbar() {\n  return <p>{roleWord('a')}</p>;\n}\n");
  r.write('web/roles.ts', 'export function roleWord(r: string) {\n  return r;\n}\n');
  r.write('web/Layout.tsx', "import Topbar from './Topbar';\nexport function Layout() {\n  // Topbar is fixed\n  return <Topbar />;\n}\n");
  r.write('web/Other.tsx', "import { roleWord as word } from './roles';\nexport function Other() {\n  return <p>{word('b')}</p>;\n}\n");
  r.write('web/store.ts', '// used by the Topbar\nexport const x = 1;\n');
  r.write('web/custom.css', '/* Topbar */\n');
  r.write('web/Server.cs', 'class S { void Run() { var roleWord = 1; } }\n');
  r.write('CLAUDE.md', 'The Topbar shows the role.\n');
  r.git('add', '-A'); r.git('commit', '-qm', 'base');
  r.write('web/Topbar.tsx', "import { roleWord } from './roles';\nexport default function Topbar() {\n  return <b>{roleWord('a')}</b>;\n}\n");
  r.write('web/roles.ts', 'export function roleWord(r: string) {\n  return r + r;\n}\n');
  return r;
}

test('places --add-changed opens the changed functions and their real callers, not every file with the word', () => {
  const r = pageRepo();
  const out = path.join(root, 'places-1.md');
  const first = tool('places.mjs', ['--repo', r.dir, '--add-changed', '--base', 'HEAD', '--out', out]);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const want = [
    'Topbar · web/Layout.tsx · Layout · lines 4', 'Topbar · web/Topbar.tsx · Topbar · lines 2',
    'roleWord · web/Other.tsx · Other · lines 3', 'roleWord · web/Topbar.tsx · Topbar · lines 3', 'roleWord · web/roles.ts · roleWord · lines 1'];
  assert.deepEqual(places(out).sort(), [...want].sort());
  // A plain refresh later keeps it so, and a new caller opens.
  r.write('web/Late.tsx', "import Topbar from './Topbar';\nexport function Late() {\n  return <Topbar />;\n}\n");
  assert.equal(tool('places.mjs', ['--refresh', out]).status, 0);
  assert.deepEqual(places(out).sort(), [...want, 'Topbar · web/Late.tsx · Late · lines 3'].sort());
  // Review (2026-12-02): the same name, changed later in another file, opens its own callers too.
  r.write('web/other-roles.ts', "export function roleWord(r: string) {\n  return r + '!';\n}\n");
  r.write('web/UsesOther.ts', "import { roleWord } from './other-roles';\nexport const y = () => {\n  return roleWord('a');\n};\n");
  assert.equal(tool('places.mjs', ['--refresh', out, '--repo', r.dir, '--add-changed', '--base', 'HEAD']).status, 0);
  assert.ok(places(out).some((p) => p.includes('web/UsesOther.ts')), places(out).join('\n'));
  // A name the author gives keeps the word search, also one the tool had added.
  assert.equal(tool('places.mjs', ['--repo', r.dir, '--names', 'Topbar', '--out', out]).status, 0);
  assert.ok(places(out).some((p) => p.startsWith('Topbar · web/store.ts')) && !places(out).some((p) => p.startsWith('roleWord · web/Server.cs')), fs.readFileSync(out, 'utf8'));
  const own = path.join(root, 'places-2.md');
  assert.equal(tool('places.mjs', ['--repo', r.dir, '--names', 'Topbar', '--add-changed', '--base', 'HEAD', '--out', own]).status, 0);
  assert.ok(places(own).some((p) => p.startsWith('Topbar · web/store.ts')), fs.readFileSync(own, 'utf8'));
});

// ---- The table test ----
function tableRepo(body) {
  const r = repo();
  r.write('src/a.ts', 'export const a = 1;\n');
  r.git('add', '-A'); r.git('commit', '-qm', 'base'); r.git('branch', 'base');
  r.write('src/a.ts', 'export const a = 2;\n');
  r.write('src/a.test.ts', body);
  const check = path.join(root, path.basename(r.dir) + '-check.md');
  fs.writeFileSync(check, '- each role\n');
  return (...more) => tool('check-test-asserts.mjs', ['--repo', r.dir, '--base', 'base', '--check', check, ...more]);
}
test('a table test that the check after the proof refuses is refused before the proof, with the way to write it', () => {
  const run = tableRepo("it.each([['a'], ['b']])('[C1] %s: shows', (r) => { expect(r).toBe('a'); });\n");
  assert.match(run().stdout, /^NO EVIDENCE: C1 /m, 'the full check refuses it');
  const before = run('--before-proof');
  assert.equal(before.status, 1, before.stdout);
  assert.match(before.stdout, /^NO EVIDENCE: C1 — src\/a\.test\.ts:1 "\[C1\] %s: shows" can get no proof: .*Write \[C1\] as one new it\('\[C1\] …'\) that loops over the rows inside it/m);
  assert.doesNotMatch(before.stdout, /Run the proof after the last edit/, 'no proof run can help');
  assert.equal(run('--before-proof', '--break-plan').status, 0, 'a break can name it');
  const plain = tableRepo("it('[C1] shows each role', () => { for (const r of ['a']) expect(r).toBe('a'); });\n")('--before-proof');
  assert.equal(plain.status, 0, plain.stdout);
});

// ---- A known slow test ----
test('timeout rerun: the slow file takes the place of the folders the check named, here and on the test machine', async () => {

  const r = repo();
  const SLOW = 'src/utils/slow.test.ts', runner = 'node_modules/vitest/vitest.mjs';
  r.write('web/' + SLOW, 'x\n'); r.write('web/src/b.ts', 'b\n'); r.write('.gitignore', 'node_modules/\n');
  r.git('add', '-A'); r.git('commit', '-qm', 'base'); r.git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  r.write('web/src/b.ts', 'c\n'); r.git('add', '-A'); r.git('commit', '-qm', 'task');
  const bad = ` ❯ ${SLOW} (12 tests | 1 failed) 5016ms\n\n Test Files  1 failed | 10 passed (11)\n      Tests  1 failed | 70 passed (71)\n`;
  const err = `\n⎯⎯⎯ Failed Tests 1 ⎯⎯⎯\n\n FAIL  ${SLOW} > exports > is slow\nError: Test timed out in 5000ms.\n ❯ ${SLOW}:3:1\n`;
  // A stand-in for vitest: the slow file alone passes; with the folders too, eleven files run.
  r.write('web/' + runner, `const a = process.argv.slice(2).join(' ');\nif (a === 'run --reporter default ${SLOW}') console.log(' Test Files  1 passed (1)\\n      Tests  12 passed (12)');\nelse { process.stdout.write(${JSON.stringify(bad)}); process.stderr.write(${JSON.stringify(err)}); process.exitCode = 1; }\n`);
  const spec = path.join(root, 'slow-suite.json'), outputRoot = fs.mkdtempSync(path.join(root, 'evidence-'));
  fs.writeFileSync(spec, JSON.stringify({ executable: process.execPath, args: [runner, 'run', 'src/components/layout', '--reporter', 'default', 'src/utils'], cwd: path.join(r.dir, 'web'), outputRoot }));
  const out = tool('evidence.mjs', ['--spec', spec]);
  assert.match(out.stdout, new RegExp(`^RETIRED: ${SLOW.replace(/\./g, '\\.')} — `, 'm'), out.stdout);
  assert.equal(out.status, 0);

  const { rerunSuggestion } = await import('../scripts/evidence.mjs');
  const o = path.join(root, 'slow.out'), e = path.join(root, 'slow.err');
  fs.writeFileSync(o, bad); fs.writeFileSync(e, err);
  const receipt = { status: 'failed', nativeExitCode: 1, signal: null, reason: null, stdout: o, stderr: e, source: { toplevel: r.dir } };
  const far = `cd /d C:\\x\\web && C:/n/node.exe ${runner} run`;
  const offered = await rerunSuggestion({ receipt, spec: { executable: 'ssh', args: ['pc2', `${far} src/components/layout src/pages/users src/utils 2>&1`], cwd: r.dir }, specArg: 'C:/n/suite.json', script: 'C:/g/evidence.mjs', timeout: '' });
  assert.deepEqual(offered.spec.args, ['pc2', `${far} ${SLOW} 2>&1`]);
});

// ---- "ready" and the gate: which runs show the new tests passed ----
const TREE = 'a'.repeat(40);
const RUNNER = 'node_modules/vitest/vitest.mjs';
const NEW = ['src/layout/Topbar.role.test.tsx', 'src/users/Users.role.test.tsx'];
let n = 0;
function receiptOf(top, args, { log = NEW, executable = 'C:/tools/node.exe', cwd = path.join(top, 'web'), ...more } = {}) {
  const stdout = path.join(root, `run-${++n}.log`);
  fs.writeFileSync(stdout, log.map((f) => ` \x1b[32m✓\x1b[39m ${f} (2 tests) 20ms\n`).join('') + ' Test Files  2 passed (2)\n');
  return { status: 'passed', executable, args, cwd, stdout, source: { treeBefore: TREE, treeAfter: TREE }, ...more };
}
test('ready: a run on the test machine and a wider run that shows the new tests count; a narrowed one never does', async () => {
  const { ranTests, ranCommand } = await import('../scripts/test-runs.mjs');
  const top = fs.mkdtempSync(path.join(root, 'top-'));
  fs.mkdirSync(path.join(top, 'web'));
  const side = { test: `node ${RUNNER} run ${NEW.join(' ')}`, cwd: path.join(top, 'web') };
  const here = (filters, o) => ranTests(receiptOf(top, [RUNNER, 'run', ...filters], o), side, top);
  const remote = { host: 'pc2', repo: 'C:/Users/M/Larkspur', treeBefore: TREE, treeAfter: TREE };
  const there = (line, o = {}) => ranTests(receiptOf(top, ['-o', 'BatchMode=yes', 'pc2', line], { executable: 'C:/Git/ssh.exe', remote, ...o }), side, top);
  const cmd = (filters) => `cd /d C:\\Users\\M\\Larkspur\\web && C:/t/node.exe ${RUNNER} run ${filters}`.trim();
  assert.equal(here(NEW), true, 'the same command');
  assert.equal(here(['src/layout', 'src/users', 'src/utils']), true, 'the folders that hold them');
  assert.equal(here([]), true, 'the whole suite');
  assert.equal(there(cmd(NEW.join(' '))), true, 'the same command on the test machine');
  assert.equal(there(cmd('src/layout src/users')), true, 'the folders, on the test machine');
  // Never: each of these may have left a new test out.
  assert.equal(here(['src/layout']), false, 'one new file is outside');
  assert.equal(here(['src/layout', 'src/users', '-t', 'C1']), false, 'a test name filter');
  assert.equal(here(['src/layout', 'src/users', '--testNamePattern=C1']), false);
  assert.equal(here([...NEW, '-t', 'C1']), false, 'a test name filter on the files themselves');
  assert.equal(here(['src/layout', 'src/users', '--exclude', '**/Users*']), false, 'an option not known here');
  assert.equal(here(['src/layout', 'src/users'], { log: [NEW[0]] }), false, 'the output does not show one new file');
  assert.equal(here(['src/layout', 'src/users'], { cwd: top }), false, 'another folder');
  assert.equal(here(['src/layout', 'src/users'], { log: [NEW[0], NEW[1] + 'x'] }), false, 'review: a longer file name that starts with the new one');
  assert.equal(there(cmd('src/layout src/users'), { remote: { ...remote, treeAfter: 'b'.repeat(40) } }), false, 'other code on the test machine');
  assert.equal(there(cmd('src/layout src/users'), { remote: undefined }), false, 'not known which code ran there');
  assert.equal(there(cmd(NEW.join(' ')).replace('Larkspur\\web', 'Other\\web')), false, 'another repository there');
  // The suite command too, on the test machine.
  const suite = receiptOf(top, ['pc2', cmd('')], { executable: 'ssh', remote });
  assert.equal(ranCommand(suite, `node ${RUNNER} run`), true);
  assert.equal(ranCommand({ ...suite, remote: undefined }, `node ${RUNNER} run`), false);
});

test('ready: dotnet and node --test runs that hold the named tests count', async () => {
  const { ranTests } = await import('../scripts/test-runs.mjs');
  const top = fs.mkdtempSync(path.join(root, 'top-'));
  const run = (args, mark, text = 'Passed!  - Failed: 0, Passed: 12, Skipped: 0') => {
    const r = receiptOf(top, args, { executable: 'dotnet', cwd: top });
    fs.writeFileSync(r.stdout, text);
    return ranTests(r, { test: mark, cwd: top }, top);
  };
  const mark = 'dotnet test Api.Tests --filter FullyQualifiedName~RoleTests';
  assert.equal(run(['test', 'Api.Tests'], mark), true, 'the whole project');
  assert.equal(run(['test', 'Api.Tests', '--filter', 'UserTests|RoleTests'], mark), true);
  assert.equal(run(['test', 'Api.Tests', '--filter', 'UserTests'], mark), false);
  assert.equal(run(['test', 'Api.Tests', '--filter', 'RoleTests&Category=Fast'], mark), false);
  assert.equal(run(['test', 'Other.Tests'], mark), false);
  assert.equal(run(['test', 'Api.Tests'], mark, 'No test matches'), false);
  const node = (args) => ranTests(receiptOf(top, args, { executable: 'node', cwd: top }), { test: 'node --test a.test.mjs', cwd: top }, top);
  assert.equal(node(['--test', 'a.test.mjs', 'b.test.mjs']), true);
  assert.equal(node(['--test', 'b.test.mjs']), false);
  assert.equal(node(['--test', '--test-name-pattern=x', 'a.test.mjs']), false);
});

test('review: an option that picks no test, and the whole npm script, do not hide a wider run', async () => {
  const { ranTests } = await import('../scripts/test-runs.mjs');
  const top = fs.mkdtempSync(path.join(root, 'wide-')), log = path.join(top, 'out.log');
  const ran = (words, test, text) => { fs.writeFileSync(log, text); return ranTests({ executable: words[0], args: words.slice(1), cwd: top, stdout: log, source: { treeAfter: TREE } }, { test, cwd: top }, top); };
  const one = 'dotnet test App.Tests --filter FullyQualifiedName~Foo', pass = 'Passed!  - Failed:     0, Passed:     9';
  assert.equal(ran(['dotnet', 'test', 'App.Tests', '--artifacts-path', 'bin/hosttest'], one, pass), true);
  assert.equal(ran(['dotnet', 'test', 'Other.Tests', '--artifacts-path', 'bin/hosttest'], one, pass), false);
  assert.equal(ran(['dotnet', 'test', 'App.Tests', '--filter', 'FullyQualifiedName~Bar'], one, pass), false);
  assert.equal(ran(['npm', 'test'], 'npm test -- src/a.test.ts', ' ✓ src/a.test.ts (3 tests) 5ms'), true);
  assert.equal(ran(['npm', 'test'], 'npm test -- src/a.test.ts', ' ✓ src/b.test.ts (3 tests) 5ms'), false);
});

test('re-check: the npx form the tool writes on Windows is a wider run too, and a file name may hold brackets and spaces', async () => {
  const { ranTests } = await import('../scripts/test-runs.mjs');
  const top = fs.mkdtempSync(path.join(root, 'cli-')), log = path.join(top, 'out.log');
  const ran = (words, test, text) => { fs.writeFileSync(log, text); return ranTests({ executable: words[0], args: words.slice(1), cwd: top, stdout: log, source: { treeAfter: TREE } }, { test, cwd: top }, top); };
  const cli = ['C:/node/node.exe', 'C:/node/node_modules/npm/bin/npx-cli.js', 'vitest', 'run'];
  assert.equal(ran(cli, 'npx vitest run src/a.test.ts', ' ✓ src/a.test.ts (3 tests) 5ms'), true);
  assert.equal(ran(cli, 'npx vitest run src/a.test.ts', ' ✓ src/a.test.tsx (3 tests) 5ms'), false);
  assert.equal(ran(['C:/node/node.exe', 'C:/node/node_modules/npm/bin/npm-cli.js', 'test'], 'npm test -- src/a.test.ts', ' ✓ src/a.test.ts (3 tests) 5ms'), true);
  for (const name of ['app/(auth)/login.test.ts', 'src/My Page.test.ts']) {
    assert.equal(ran(['npx', 'vitest', 'run'], `npx vitest run "${name}"`, ` ✓ ${name} (3 tests) 5ms`), true, name);
    assert.equal(ran(['npx', 'vitest', 'run'], `npx vitest run "${name}"`, ` ✓ ${name}x (3 tests) 5ms`), false, name);
  }
});

test('re-check: the rerun of a slow test knows the files of the npx form the tool writes on Windows', async () => {
  const { testFilters } = await import('../scripts/evidence.mjs');
  const w = ['C:/node/node.exe', 'C:/node/node_modules/npm/bin/npx-cli.js', 'vitest', 'run', 'src/a.test.ts'];
  assert.deepEqual(testFilters(w, 'vitest'), [4]);
  assert.deepEqual(testFilters(['npx', ...w.slice(2)], 'vitest'), [3]);
});
