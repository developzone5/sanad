import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkKey as keyFor } from '../scripts/pre-review-cache.mjs';

// 2026-11-16 (timed small test): "checks before review" took 13 of 25 working minutes. pre-review runs twice per
// fix round and each run repeated lint, types, size and the project check on code that had not changed. A check
// that passed on the exact same code, base and notes files is now read, not run.
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'pre-review.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pre-review-cache-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');

let n = 0;
// A repo with a web package (fake eslint and tsc that count their runs) and a project check that counts its runs.
function fixture({ mechanicalExit = 0 } = {}) {
  const dir = path.join(root, 'case' + (++n));
  const repo = path.join(dir, 'repo'), state = path.join(dir, 'state'), counts = path.join(dir, 'counts');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(counts);
  const env = { ...process.env, SANAD_STATE_DIR: state, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (p, t) => { fs.mkdirSync(path.dirname(path.join(repo, p)), { recursive: true }); fs.writeFileSync(path.join(repo, p), t); };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.ticketRequired', 'false');
  const counter = (name) => `require('fs').appendFileSync(${JSON.stringify(path.join(counts, name))}, 'x');`;
  write('web/package.json', '{"name":"web"}\n');
  write('web/tsconfig.app.json', '{}\n');
  write('web/.gitignore', 'node_modules/\n');
  write('web/node_modules/eslint/bin/eslint.js', counter('lint') + 'process.exit(0);\n');
  write('web/node_modules/typescript/bin/tsc', counter('types') + 'process.exit(0);\n');
  write('web/src/a.ts', 'export const a = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('branch', 'base');
  const mech = path.join(dir, 'mech.cjs');
  fs.writeFileSync(mech, counter('mechanical') + `console.log('MECHANICAL: 0 bugs'); process.exit(${mechanicalExit});\n`);
  git('config', 'sanad.mechanical', mech);
  write('web/src/a.ts', 'export const a = 2;\n');
  git('commit', '-qam', 'fix(web): two');
  const runs = (name) => { try { return fs.readFileSync(path.join(counts, name), 'utf8').length; } catch { return 0; } };
  const run = (...extra) => spawnSync(process.execPath, [script, '--repo', repo, '--base', 'base', ...extra], { encoding: 'utf8', env, windowsHide: true });
  return { repo, git, write, runs, run, dir };
}

test('a second run on the same code reads the passed checks instead of running them', () => {
  const f = fixture();
  const first = f.run();
  assert.match(first.stdout, /✓ lint web \(1 file\) \(\d+\.\d s\)/, first.stdout);
  assert.deepEqual([f.runs('lint'), f.runs('types'), f.runs('mechanical')], [1, 1, 1]);
  const second = f.run();
  assert.match(second.stdout, /✓ lint web \(1 file\) \(same code: passed at \d\d:\d\d\)/, second.stdout);
  assert.match(second.stdout, /✓ types web \(same code: passed at \d\d:\d\d\)/);
  assert.match(second.stdout, /✓ mechanical \(same code: passed at \d\d:\d\d\)\n\s+MECHANICAL: 0 bugs/, 'a kept answer still shows its lines');
  assert.deepEqual([f.runs('lint'), f.runs('types'), f.runs('mechanical')], [1, 1, 1], 'nothing ran again');
  // The checks that read state outside the code always run.
  assert.match(second.stdout, /✓ test asserts \(\d+\.\d s\)/);
  assert.match(second.stdout, /✓ one job \(\d+\.\d s\)/);
});

test('a changed file, even uncommitted or untracked, runs the checks again', () => {
  const f = fixture();
  f.run();
  f.write('web/src/a.ts', 'export const a = 3;\n');
  const edited = f.run();
  assert.match(edited.stdout, /✓ lint web \(1 file\) \(\d+\.\d s\)/, edited.stdout);
  assert.deepEqual([f.runs('lint'), f.runs('mechanical')], [2, 2]);
  f.write('web/src/new.ts', 'export const b = 1;\n');
  f.run();
  assert.equal(f.runs('mechanical'), 3, 'an untracked file is a change too');
  f.run();
  assert.equal(f.runs('mechanical'), 3, 'and the same state again is kept');
});

test('a failed check is never kept, and --no-cache runs every check', () => {
  const failing = fixture({ mechanicalExit: 1 });
  assert.equal(failing.run().status, 1);
  assert.equal(failing.run().status, 1);
  assert.equal(failing.runs('mechanical'), 2, 'a failure runs again every time');
  const f = fixture();
  f.run();
  const forced = f.run('--no-cache');
  assert.doesNotMatch(forced.stdout, /same code: passed/);
  assert.deepEqual([f.runs('lint'), f.runs('mechanical')], [2, 2]);
});

test('a changed notes file or tool means a new key: the check that reads it runs again', () => {
  const f = fixture();
  const lines = path.join(f.dir, 'lines.md'), check = path.join(f.dir, 'check.md');
  fs.writeFileSync(lines, '# Lines\n\nT1. the value is two\n');
  fs.writeFileSync(check, '- [T1] the value is two\n');
  f.run('--lines', lines, '--check', check);
  let r = f.run('--lines', lines, '--check', check);
  assert.match(r.stdout, /✓ check lines \(same code: passed at/, r.stdout);
  fs.writeFileSync(check, '- [T1] the value is two, shown once\n');
  r = f.run('--lines', lines, '--check', check);
  assert.match(r.stdout, /✓ check lines \(\d+\.\d s\)/, r.stdout);
  // The project check's own script changed: it runs again.
  fs.appendFileSync(path.join(f.dir, 'mech.cjs'), '// changed\n');
  f.run();
  // It reads no notes file, so the notes runs reused its answer: it ran first, then after its own script changed.
  assert.equal(f.runs('mechanical'), 2, 'runs: the first one, and after the script changed');
});

test('a new commit with the same files (a reworded message) runs the commit check again', () => {
  const f = fixture();
  f.run();
  f.git('commit', '-q', '--amend', '-m', 'fix(web): the value is two');
  const r = f.run();
  assert.match(r.stdout, /✓ commits \(\d+\.\d s\)/, r.stdout);
  // 2026-11-19: and only that one. The files are the same, so lint, types and the project check are read.
  assert.match(r.stdout, /✓ lint web \(1 file\) \(same code: passed at \d\d:\d\d\)/, r.stdout);
  assert.deepEqual([f.runs('lint'), f.runs('types'), f.runs('mechanical')], [1, 1, 1], 'a reworded message runs no lint or type check again');
});

// 2026-11-19: the commit (HEAD) was in every key, so committing a checked tree ran lint and types again on the
// very same files (about 30 s each on the test machine, twice per fix round).
test('check a dirty tree, commit it, check again: lint and types show the kept pass, and only the commits check runs', () => {
  const f = fixture();
  f.write('web/src/a.ts', 'export const a = 3;\n');
  const dirty = f.run();
  assert.match(dirty.stdout, /✓ lint web \(1 file\) \(\d+\.\d s\)/, dirty.stdout);
  assert.deepEqual([f.runs('lint'), f.runs('types'), f.runs('mechanical')], [1, 1, 1]);
  // One commit on the base (2026-11-25: a second commit fails the cheap commits check, and lint would not start).
  f.git('commit', '-q', '--amend', '-am', 'fix(web): three');
  const committed = f.run();
  assert.match(committed.stdout, /✓ lint web \(1 file\) \(same code: passed at \d\d:\d\d\)/, committed.stdout);
  assert.match(committed.stdout, /✓ types web \(same code: passed at \d\d:\d\d\)/);
  assert.match(committed.stdout, /✓ size \(same code: passed at \d\d:\d\d\)\n\s+SIZE: /, 'the kept size answer still shows its lines');
  assert.match(committed.stdout, /[✓✗] commits \(\d+\.\d s\)/, 'the commits check runs: its answer is about the commit');
  assert.deepEqual([f.runs('lint'), f.runs('types'), f.runs('mechanical')], [1, 1, 1], 'nothing ran again after the commit');
  // Must not change: the same commit with one more edit is other code.
  f.write('web/src/a.ts', 'export const a = 4;\n');
  f.run();
  assert.deepEqual([f.runs('lint'), f.runs('types')], [2, 2]);
});

test('a changed lock file or tool version misses the cache, though no tracked file changed', () => {
  const f = fixture();
  // The lock file and node_modules are not in git here, so the tree is the same before and after.
  f.write('web/.gitignore', 'node_modules/\npackage-lock.json\n');
  // One commit on the base (2026-11-25: a second commit fails the cheap commits check, and lint would not start).
  f.git('commit', '-q', '--amend', '-am', 'fix(web): ignore the lock file');
  f.write('web/package-lock.json', '{"lockfileVersion":3,"packages":{"node_modules/eslint":{"version":"9.0.0"}}}\n');
  f.write('web/node_modules/eslint/package.json', '{"name":"eslint","version":"9.0.0"}\n');
  f.run(); f.run();
  assert.deepEqual([f.runs('lint'), f.runs('types')], [1, 1], 'the same state twice: kept');
  f.write('web/node_modules/eslint/package.json', '{"name":"eslint","version":"9.1.0"}\n');
  const upgraded = f.run();
  assert.match(upgraded.stdout, /✓ lint web \(1 file\) \(\d+\.\d s\)/, 'another eslint version: lint runs again');
  assert.deepEqual([f.runs('lint'), f.runs('types')], [2, 1], 'the type check does not use eslint: it is kept');
  f.write('web/package-lock.json', '{"lockfileVersion":3,"packages":{"node_modules/eslint":{"version":"9.1.0"}}}\n');
  f.run();
  assert.deepEqual([f.runs('lint'), f.runs('types')], [3, 2], 'another lock file: every check of the package runs again');
  f.run();
  assert.deepEqual([f.runs('lint'), f.runs('types')], [3, 2]);
});

test('the key: the Node version is in every key; the commit is only in the key of the commits check', async () => {
  const { checkKey, NEVER } = await import('../scripts/pre-review-cache.mjs');
  const ident = { head: 'h1', tree: 't1', base: 'b1', mergeBase: 'm1', node: 'v20.20.2' };
  const lint = { name: 'lint web (1 file)', cmd: process.execPath, args: ['eslint.js', 'src/a.ts'], cwd: root };
  const commits = { name: 'commits', cmd: process.execPath, args: ['check-commits.mjs'], cwd: root };
  assert.equal(checkKey(lint, ident), checkKey(lint, { ...ident }), 'the same inputs: the same key');
  assert.notEqual(checkKey(lint, ident), checkKey(lint, { ...ident, node: 'v22.11.0' }), 'another Node version');
  assert.equal(checkKey(lint, ident), checkKey(lint, { ...ident, head: 'h2' }), 'another commit with the same tree: the same key');
  assert.notEqual(checkKey(commits, ident), checkKey(commits, { ...ident, head: 'h2' }), 'the commits check holds the commit');
  for (const part of ['tree', 'mergeBase']) assert.notEqual(checkKey(lint, ident), checkKey(lint, { ...ident, [part]: 'other' }), part + ' stays in every key');
  // 2026-12-23 (owner, 1.6.6 item 1): the tip of the base is only in the key of a check that can read it.
  assert.equal(checkKey(lint, ident), checkKey(lint, { ...ident, base: 'b2' }), 'the base moved: the same key');
  assert.notEqual(checkKey({ ...lint, name: 'mechanical' }, ident), checkKey({ ...lint, name: 'mechanical' }, { ...ident, base: 'b2' }), 'the project check is handed the base');
  assert.notEqual(checkKey(lint, { ...ident, mergeBase: '' }), checkKey(lint, { ...ident, mergeBase: '', base: 'b2' }), 'no merge base: the tip stands for it');
  // Must not change: the checks that read state outside these inputs are never kept, and a failed check is not kept.
  assert.deepEqual([...NEVER].sort(), ['one job', 'places', 'siblings', 'test asserts']);
  for (const name of NEVER) assert.equal(checkKey({ ...lint, name }, ident), '');
  assert.equal(checkKey({ ...lint, notRun: 'no node_modules' }, ident), '');
});

test('a kept size answer that starts with a line break and is over 20,000 characters stays whole JSON', async () => {
  const dir = fs.mkdtempSync(path.join(root, 'keep-'));
  const old = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = dir;
  try {
    const { remember, lookup } = await import('../scripts/pre-review-cache.mjs');
    const out = '\n' + JSON.stringify({ files: 'x'.repeat(30000) });
    remember([{ key: 'k-big-json', name: 'size', code: 0, out, ms: 1 }]);
    const got = lookup('k-big-json');
    assert.ok(got, 'the answer was kept');
    assert.equal(got.out, out, 'kept whole, not cut to the last 20,000 characters');
    assert.doesNotThrow(() => JSON.parse(got.out));
  } finally {
    if (old === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = old;
  }
});

// 2026-12-07 (owner, speed part 1, task 3): "A fix round runs only the checks its change can affect." A lint, types or
// format check keeps its pass when only the other stack's folder changed; the build and the other checks never do.
test('task 3: a fix in the server keeps the page lint pass, and a fix in the page keeps the server format pass', async () => {
  const { checkKey } = await import('../scripts/pre-review-cache.mjs');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-key-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e.x', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), t); };
  put('web/package.json', '{}'); put('web/a.ts', 'export const a = 1;\n');
  put('Api/Api.sln', ''); put('Api/Api.Web/Api.Web.csproj', '<Project />'); put('Api/Api.Web/A.cs', 'class A {}\n');
  put('README.md', 'x\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  const ident = () => ({ head: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}'), base: 'b0', node: 'v20' });
  const lint = { name: 'lint page', cmd: 'npx', args: ['eslint'], cwd: repo, stack: 'js' };
  const format = { name: 'format server', cmd: 'dotnet', args: ['format'], cwd: repo, stack: 'dotnet' };
  const build = { name: 'build server', cmd: 'dotnet', args: ['build'], cwd: repo };
  const before = ident();
  put('Api/Api.Web/A.cs', 'class A { int b; }\n'); git('commit', '-qam', 'server fix');
  const server = ident();
  assert.equal(checkKey(lint, server), checkKey(lint, before), 'a server fix keeps the page lint pass');
  assert.notEqual(checkKey(format, server), checkKey(format, before), 'the server format runs again');
  assert.notEqual(checkKey(build, server), checkKey(build, before), 'the build always holds the whole tree');
  put('web/a.ts', 'export const a = 2;\n'); git('commit', '-qam', 'page fix');
  const page = ident();
  assert.equal(checkKey(format, page), checkKey(format, server), 'a page fix keeps the server format pass');
  assert.notEqual(checkKey(lint, page), checkKey(lint, server), 'the page lint runs again');
  put('README.md', 'y\n'); git('commit', '-qam', 'shared file');
  const shared = ident();
  assert.notEqual(checkKey(lint, shared), checkKey(lint, page), 'a root file stays in every key');
  assert.notEqual(checkKey(format, shared), checkKey(format, page));
  // Review (2026-12-07, Codex note 1): a web tsconfig may read a JSON file in the server folder; such a file stays in
  // the page check's key, so a change to it runs the page check again.
  put('Api/compiler-options.json', '{ "strict": true }\n'); git('add', '-A'); git('commit', '-qm', 'shared json in the server folder');
  const json = ident();
  assert.notEqual(checkKey(lint, json), checkKey(lint, shared), 'a JSON file in the server folder stays in the page key');
  fs.rmSync(repo, { recursive: true, force: true });
});

// 2026-12-23 (owner, 1.6.6 item 1): "A teammate's merge must not repeat passed checks." The tip of the base branch was in
// every key and both run records, so one merge into the base ran every check again on the same code.
test('a merge into the base branch runs no passed check again but the project check, which is handed the base', () => {
  const f = fixture();
  f.write('web/package.json', '{"name":"web","scripts":{"build":"echo built"}}\n');
  f.git('config', 'sanad.build', 'web|npm run build');
  f.git('add', '-A'); f.git('commit', '-q', '--amend', '--no-edit');
  const counts = () => [f.runs('lint'), f.runs('types'), f.runs('mechanical')];
  const first = f.run();
  assert.deepEqual(counts(), [1, 1, 1], first.stdout);
  assert.match(first.stdout, /✓ build web \(\d+\.\d s\)/, first.stdout);
  // A teammate's work lands on the base: its tip moves, the merge base does not.
  const work = f.git('symbolic-ref', '--short', 'HEAD'), from = f.git('merge-base', 'base', 'HEAD');
  f.git('checkout', '-q', 'base'); f.write('other.txt', 'a teammate\n'); f.git('add', '-A'); f.git('commit', '-qm', 'feat: other'); f.git('checkout', '-q', work);
  assert.equal(f.git('merge-base', 'base', 'HEAD'), from);
  const after = f.run();
  assert.deepEqual(counts(), [1, 1, 2], after.stdout);
  for (const name of ['build web', 'commits', 'size']) assert.ok(after.stdout.includes(`✓ ${name} (same code: passed at`), `${name}\n${after.stdout}`);
  // The branch takes the base in: another merge base and other code, so every check runs again.
  f.git('merge', '-q', '--no-edit', 'base');
  f.git('reset', '-q', '--soft', 'base'); f.git('commit', '-qm', 'fix(web): two');
  const merged = f.run();
  assert.deepEqual(counts(), [2, 2, 3], merged.stdout);
  assert.match(merged.stdout, /✓ build web \(\d+\.\d s\)/, merged.stdout);
});

// A small repository for the keys and the records. ident(): what a run on the files as they are now shares.
function small(files) {
  const repo = fs.mkdtempSync(path.join(root, 'small-'));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e.x', '-c', 'core.autocrlf=false', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), t); };
  git('init', '-q', '-b', 'main');
  for (const [f, t] of Object.entries(files)) put(f, t);
  const ident = () => { git('add', '-A'); return { head: 'h0', tree: git('write-tree'), base: 'b0', mergeBase: 'm0', node: 'v20' }; };
  // The files as given while `work` runs, then as they were.
  const during = (more, work) => {
    for (const [f, t] of Object.entries(more)) put(f, t);
    try { return work(); } finally { for (const f of Object.keys(more)) { if (f in files) put(f, files[f]); else fs.rmSync(path.join(repo, f), { force: true }); } }
  };
  return { repo, git, put, ident, during };
}

test('a saved whole run and a before-proof pass still count after the base moved, but not when a check can read its tip', async () => {
  const old = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = fs.mkdtempSync(path.join(root, 'records-'));
  try {
    const c = await import('../scripts/pre-review-cache.mjs');
    const s = small({ 'package.json': '{"scripts":{"build":"vite build"}}\n' });
    s.git('add', '-A'); s.git('commit', '-qm', 'base'); s.git('branch', 'base');
    s.put('a.txt', '2\n'); s.git('add', '-A'); s.git('commit', '-qm', 'work');
    const notes = path.join(root, 'task-notes'), work = s.git('rev-parse', 'HEAD'), tree = c.workTree(s.repo);
    const save = () => { c.rememberFullRun(s.repo, { tree, head: work, base: 'base', inputs: 'in', notes }); c.rememberBeforeProof(s.repo, tree, true, 'in', work, s.git('rev-parse', 'base')); };
    const fits = () => [c.fullRunFits(s.repo, c.readFullRun(s.repo), { tree, inputs: 'in', base: 'base', notes }), c.beforeProofPassed(s.repo, tree, 'in', 'base')];
    let n = 0;
    const baseMoves = () => { const id = s.git('commit-tree', '-p', 'base', '-m', `teammate ${++n}`, 'base^{tree}'); s.git('update-ref', 'refs/heads/base', id); };
    save(); assert.deepEqual(fits(), [true, true]);
    baseMoves(); assert.deepEqual(fits(), [true, true], 'the same code and the same merge base');
    s.git('config', 'sanad.build', '.|npm run build');
    assert.deepEqual(fits(), [true, true], 'a build that asks git nothing');
    s.git('config', 'sanad.build', '.|npx turbo run build --filter=[main]');
    save(); assert.deepEqual(fits(), [true, true]);
    baseMoves(); assert.deepEqual(fits(), [false, false], 'a build that reads the base: the tip counts');
    s.git('config', 'sanad.build', '.|npm run build'); s.git('config', 'sanad.mechanical', 'check.mjs');
    save(); assert.deepEqual(fits(), [true, true]);
    baseMoves(); assert.deepEqual(fits(), [false, false], 'the project check is handed the base: the tip counts');
    s.git('config', '--unset', 'sanad.mechanical');
    save(); assert.deepEqual(fits(), [true, true]);
    s.git('update-ref', 'refs/heads/base', work);
    assert.deepEqual(fits(), [false, false], 'the base took this branch in: another merge base');
  } finally { if (old === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = old; }
});

// 2026-12-23 (owner, 1.6.6 item 2): "A build runs again only for its own side", and "the whole tree when a project file of
// that side can reach the other side, and in any doubt".
const WEB = '<Project Sdk="Microsoft.NET.Sdk.Web">\n  <PropertyGroup>\n    <TargetFramework>net8.0</TargetFramework>\n    <DockerfileContext>..\\..</DockerfileContext>\n  </PropertyGroup>\n  <ItemGroup>\n    <InternalsVisibleTo Include="$(AssemblyName).Tests" />\n    <PackageReference Include="Serilog" Version="4.0.0" />\n    <ProjectReference Include="..\\Core\\Core.csproj" />\n  </ItemGroup>\n</Project>\n';
const CORE = '\uFEFF<Project Sdk="Microsoft.NET.Sdk"><!-- npm run build in ../web --><PropertyGroup /></Project>\n';
const SLN = 'Microsoft Visual Studio Solution File, Format Version 12.00\r\nProject("{9A19103F-16F7-4668-BE54-9A1E7A4F7556}") = "Web", "Web\\Web.csproj", "{1}"\r\nEndProject\r\nProject("{2150E333-8FDC-42A3-9474-1A3956D46DE8}") = "items", "items", "{2}"\r\nEndProject\r\n';
const server = (more = {}) => small({ 'Api/Api.sln': SLN, 'Api/Web/Web.csproj': WEB, 'Api/Web/A.cs': 'class A {}\n', 'Api/Web/wwwroot/a.js': '1\n', 'Api/Core/Core.csproj': CORE,
  'Directory.Build.props': '<Project>\n  <PropertyGroup><Nullable>enable</Nullable></PropertyGroup>\n</Project>\n', 'web/a.ts': '1\n', 'web/a.json': '1\n', ...more });
// Whether an edit of `file` gives the build another key: the build runs again.
let edits = 0;
function runsAgain(s, file, command = 'dotnet build Api.sln -c Release', folder = 'Api') {
  const check = { name: `build ${folder}`, cmd: command, args: [], cwd: path.join(s.repo, folder), build: { folder, command } };
  const was = keyFor(check, s.ident());
  s.put(file, file.endsWith('.props') ? `<Project><!-- ${++edits} --></Project>\n` : `// ${++edits}\n`);
  return keyFor(check, s.ident()) !== was;
}

test('a page edit keeps the server build pass; a server file, a project\'s own page file and a shared file do not', () => {
  const s = server({ 'Lib/Lib.csproj': CORE, 'Lib/wwwroot/b.js': '1\n', '.gitignore': '*.user\npages/\nbin/\nappsettings.Local.json\n' });
  for (const command of ['dotnet build Api.sln -c Release', 'dotnet restore && dotnet build --no-restore', 'dotnet build Web/Web.csproj']) assert.equal(runsAgain(s, 'web/a.ts', command), false, command);
  assert.equal(runsAgain(s, 'web/a.ts', 'dotnet build Api/Api.sln', '.'), false, 'the same build named from the top');
  for (const file of ['Api/Web/A.cs', 'Api/Web/wwwroot/a.js', 'Lib/wwwroot/b.js', 'web/a.json', 'Directory.Build.props']) assert.equal(runsAgain(s, file), true, file);
  // Files git does not hold: build output, a local setting and a plain editor file are no doubt.
  s.put('Api/Web/bin/a.js', '1\n'); s.put('Api/Web/appsettings.Local.json', '{}\n');
  const user = 'Api/Web/Web.csproj.user';
  s.put(user, '<?xml version="1.0" encoding="utf-8"?>\n<Project ToolsVersion="Current" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">\n  <PropertyGroup><ActiveDebugProfile>https</ActiveDebugProfile></PropertyGroup>\n</Project>\n');
  assert.equal(runsAgain(s, 'web/a.ts'), false, 'local files');
  s.during({ [user]: '<Project><ItemGroup><Content Include="..\\..\\web\\a.ts" /></ItemGroup></Project>\n' }, () => assert.equal(runsAgain(s, 'web/a.ts'), true, 'an editor file that reaches the page'));
  s.during({ 'Api/Web/pages/index.html': '1\n' }, () => assert.equal(runsAgain(s, 'web/a.ts'), true, 'what a page build wrote into the server, kept out of git'));
  // The page build always holds the whole tree: its config is a program.
  assert.equal(runsAgain(s, 'Api/Web/A.cs', 'npm run build', 'web'), true);
});

test('the server build keeps the whole tree when a project file can reach the page, and in any doubt', () => {
  const s = server({ '.gitignore': 'Directory.Build.targets\n' });
  const inWeb = (text) => ({ 'Api/Web/Web.csproj': WEB.replace('</Project>', text + '\n</Project>') });
  s.during(inWeb('<ItemGroup><Content Include="data\\**" /></ItemGroup>'), () => assert.equal(runsAgain(s, 'web/a.ts'), false, 'the plain case is narrowed'));
  const doubt = {
    'a page build in a target': inWeb('<Target Name="Page" BeforeTargets="Build"><Exec Command="make page" /></Target>'),
    'a target between two groups': inWeb('<PropertyGroup Condition="1 > 0" /><Target Name="P"><Exec Command="make page" /></Target><PropertyGroup></PropertyGroup>'),
    'a text that hides a target': inWeb('<PropertyGroup><A><![CDATA[<!--]]></A></PropertyGroup><Target Name="P" /><PropertyGroup><A><![CDATA[-->]]></A></PropertyGroup>'),
    'a build event': inWeb('<PropertyGroup><PreBuildEvent>make page</PreBuildEvent></PropertyGroup>'),
    'a linked file': inWeb('<ItemGroup><Content Include="..\\..\\web\\a.ts" Link="a.ts" /></ItemGroup>'),
    'an embedded file by the solution folder': inWeb('<ItemGroup><EmbeddedResource Include="$(SolutionDir)web\\a.ts" /></ItemGroup>'),
    'an embedded file by a property': inWeb('<ItemGroup><EmbeddedResource Include="$(Page)\\a.ts" /></ItemGroup>'),
    'a path that starts with a variable': inWeb('<PropertyGroup><ApplicationIcon>$(WORKSPACE)/web/a.ico</ApplicationIcon></PropertyGroup>'),
    'a full path': inWeb('<ItemGroup><Content Include="C:\\work\\web\\a.ts" /></ItemGroup>'),
    'an escaped path': inWeb('<ItemGroup><Content Include="%2e%2e\\%2e%2e\\web\\a.ts" /></ItemGroup>'),
    'a shared JSON': inWeb('<ItemGroup><Content Include="..\\..\\web\\a.json" /></ItemGroup>'),
    'a page tool\'s package': inWeb('<ItemGroup><PackageReference Include="Tailwind.MSBuild" Version="1.0.0" /></ItemGroup>'),
    'a publish profile': inWeb('<PropertyGroup><PublishProfile>Prod</PublishProfile></PropertyGroup>'),
    'a page project': inWeb('<ItemGroup><ProjectReference Include="page.esproj" /></ItemGroup>'),
    'an import': inWeb('<Import Project="page.targets" />'),
    'another SDK': { 'Api/Web/Web.csproj': WEB.replace('Microsoft.NET.Sdk.Web', 'My.Sdk') },
    'the shared props': { 'Directory.Build.props': '<Project><ItemGroup><Content Include="../../web/**" /></ItemGroup></Project>\n' },
    'a page project in the solution': { 'Api/Api.sln': SLN + 'Project("{54A90642-561A-4BB1-A94E-469ADEE60C69}") = "web", "..\\web\\web.esproj", "{3}"\r\nEndProject\r\n' },
    'a picture in a resource file': { 'Api/Web/R.resx': '<root><data name="a" type="ResXFileRef"><value>..\\..\\web\\a.png</value></data></root>\n' },
    'a resource file in another encoding': { 'Api/Web/R.resx': Buffer.from('<root>..\\..\\web\\a.png</root>', 'utf16le') },
    'an answer file': { 'Api/Directory.Build.rsp': '-p:A=1\n' },
    'a project at the top': { 'Top.csproj': CORE },
    'a build file kept out of git': { 'Api/Directory.Build.targets': '<Project />\n' },
    'a page build that writes into the server': { 'web/vite.config.ts': "export default { build: { outDir: '../Api/Web/pages' } };\n" },
    'the same, as path parts': { 'web/vite.config.ts': "export default { build: { outDir: path.resolve(__dirname, '..', 'Api', 'Web', 'pages') } };\n" },
    'the same, from a config at the top': { 'vite.config.js': "export default { build: { outDir: 'Api/Web/pages' } };\n" },
    'a page build that writes into wwwroot': { 'web/package.json': '{"scripts":{"build":"vite build --outDir ../srv/wwwroot"}}\n' },
  };
  for (const [name, files] of Object.entries(doubt)) s.during(files, () => assert.equal(runsAgain(s, 'web/a.ts'), true, name));
  for (const command of ['dotnet build ../Api/Api.sln', 'dotnet build -p:PageDir=web', 'dotnet build Web', 'dotnet build Page.esproj', 'cd Web && dotnet build', 'dotnet build; make page', 'make']) assert.equal(runsAgain(s, 'web/a.ts', command), true, command);
  if (process.platform !== 'win32') {
    fs.symlinkSync('../../web', path.join(s.repo, 'Api/Web/page'));
    assert.equal(runsAgain(s, 'web/a.ts'), true, 'a symlink');
    fs.rmSync(path.join(s.repo, 'Api/Web/page'));
  }
  assert.equal(runsAgain(s, 'web/a.ts'), false, 'the plain case again, with every doubt gone');
});

// A build may ask git for the base in more ways than a search can list (review of this change: `git -C x diff main`,
// execFileSync('git', ['show', 'main:v.txt'])), so only a build that certainly asks git nothing is free of the tip.
test('a build keeps the tip of the base in its key unless it is certain that it asks git nothing', () => {
  const scripts = { build: 'tsc -b && vite build', prepare: 'husky', all: 'npm run build', odd: 'node pick.mjs', ci: 'vite build', postci: 'node pick.mjs', turbo: 'turbo run build --filter=[main]' };
  const s = server({ 'web/package.json': JSON.stringify({ scripts }), 'web/vite.config.ts': 'export default {};\n', 'README.md': 'git diff origin/main\n', 'web/.yarn/releases/yarn.cjs': "require('child_process');\n" });
  const moved = (command, folder = 'web') => { const c = { name: 'build ' + folder, cmd: command, args: [], cwd: path.join(s.repo, folder), build: { folder, command } }, i = s.ident(); return keyFor(c, i) !== keyFor(c, { ...i, base: 'b1' }); };
  for (const command of ['npm run build', 'npm ci && npm run build', 'yarn && yarn build', 'pnpm run all', 'npx vite build']) assert.equal(moved(command), false, command);
  for (const command of ['npm run odd', 'npm run ci', 'npm run turbo', 'npm run none', 'npx turbo run build --filter=[main]', 'nx affected -t build', 'bash ../build.sh', 'make', 'node build.mjs', 'npm run build; make', 'npm run build -w x']) assert.equal(moved(command), true, command);
  s.during({ 'web/package.json': JSON.stringify({ scripts: { ...scripts, prepare: 'node pick.mjs' } }) }, () => assert.equal(moved('npm ci && npm run build'), true, 'a script the install runs'));
  s.during({ 'web/vite.config.ts': "import { execFileSync } from 'node:child_process';\nexecFileSync('git', ['show', 'main:v.txt']);\n" }, () => assert.equal(moved('npm run build'), true, 'a config that starts a program'));
  s.during({ 'package.json': '{"scripts":{"prepare":"node pick.mjs"}}\n' }, () => { assert.equal(moved('npm ci && npm run build'), true, 'an install script of another package'); assert.equal(moved('npm run build'), false, 'no install, no such script'); });
  // Lint runs its config: one that starts a program may ask git for the base.
  const lint = { name: 'lint web (1 file)', cmd: 'npx', args: ['eslint'], cwd: s.repo, stack: 'js' }, lintMoved = () => { const i = s.ident(); return keyFor(lint, i) !== keyFor(lint, { ...i, base: 'b1' }); };
  s.during({ 'web/eslint.config.js': 'export default [];\n' }, () => assert.equal(lintMoved(), false, 'a plain lint config'));
  s.during({ 'web/eslint.config.js': "import { execSync } from 'child_process';\n" }, () => assert.equal(lintMoved(), true, 'a lint config that starts a program'));
  assert.equal(moved('dotnet build Api.sln', 'Api'), false, 'a plain server build');
  s.during({ 'Directory.Build.targets': '<Project><Target Name="V"><Exec Command="git show main:v.txt" /></Target></Project>\n' }, () => assert.equal(moved('dotnet build Api.sln', 'Api'), true, 'a target'));
  s.during({ 'Directory.Build.props': '<Project><ItemGroup><PackageReference Include="GitVersion.MsBuild" Version="6.0.0" /></ItemGroup></Project>\n' }, () => assert.equal(moved('dotnet build Api.sln', 'Api'), true, 'a version read from the branches'));
});

test('a check that runs in a subfolder keys the shared files outside it too', () => {
  const s = small({ 'tsconfig.base.json': '{}\n', 'web/a.ts': '1\n', 'web/tool.cs': '1\n', 'Api/A.cs': '1\n' });
  const types = { name: 'types web', cmd: 'npx', args: ['tsc'], cwd: path.join(s.repo, 'web'), stack: 'js' };
  const before = keyFor(types, s.ident());
  s.put('Api/A.cs', '2\n');
  assert.equal(keyFor(types, s.ident()), before, 'a server file is no input of the type check');
  s.put('tsconfig.base.json', '{ "a": 1 }\n');
  assert.notEqual(keyFor(types, s.ident()), before, 'the shared config the page extends');
});
