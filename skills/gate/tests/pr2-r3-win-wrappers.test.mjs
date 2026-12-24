// 2026-12-13 (Codex re-check r2, PR 110 F9, F10, F11): the developer's own commands on Windows.
// F9: project detection saves repository wrappers (`gradlew.bat build -x test`, `mvnw.cmd -B package -DskipTests`). The
// build the plan stop starts (`test-machine-lock.mjs run -- '<line>'`) and the printed direct test step (`cd <folder> &&
// <test command>`) went to Git Bash, which does not look in the folder: exit 127. They now start through the Windows
// helper (win-command.mjs). F10: a command line handed to cmd.exe lost its literal signs (^ dropped, "%OS%" expanded):
// detect (project.mjs), a named build (pre-review.mjs) and the proof's line for a Windows test machine (red-proof.mjs).
// F11: a relative PATH entry (node_modules\.bin) was read from Sanad's own folder, not the child's.
// The choice of program and words is unit-tested on every platform; the real starts run only on Windows.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const load = async (name) => { try { return await import(pathToFileURL(path.join(scripts, name)).href); } catch { return {}; } };
const wc = await load('win-command.mjs');
const lock = await load('test-machine-lock.mjs');
const steps = await load('steps.mjs');
const project = await load('project.mjs');
const pre = await load('pre-review.mjs');

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r3-win-wrappers-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'locks');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.SANAD_MACHINE_HELD;

const WIN = process.platform === 'win32';
const winEnv = { Path: 'C:\\tools;C:\\Windows\\System32', PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\system32\\cmd.exe' };
const files = new Set(['C:\\repo\\gradlew.bat', 'C:\\repo\\mvnw.cmd', 'C:\\repo\\web\\gradlew.bat', 'C:\\tools\\npm.cmd', 'C:\\Windows\\System32\\dotnet.exe']);
const resolve = (name, o) => wc.findWindowsCommand(name, { ...o, exists: (p) => files.has(p) });

// A fake wrapper (.bat or .cmd) in `dir` that writes the words it was given to the file REC_OUT names.
let n = 0;
function wrapper(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rec.cjs'), "require('fs').writeFileSync(process.env.REC_OUT, JSON.stringify(process.argv.slice(2)));\n");
  fs.writeFileSync(path.join(dir, name), `@"${process.execPath}" "%~dp0rec.cjs" %*\r\n`);
}
function recFile() {
  const file = path.join(root, `rec-${++n}.json`);
  process.env.REC_OUT = file;
  return file;
}
const words = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

test('[r3 110 F9] a saved wrapper line in one word (the plan stop\'s background build) starts through the Windows helper; other lines and platforms as before', async () => {
  assert.equal(typeof lock.launchOf, 'function', 'test-machine-lock.mjs exports launchOf');
  const at = (line, platform = 'win32', cwd = 'C:\\repo') => lock.launchOf([line], { platform, env: winEnv, cwd, resolve });
  const gradle = await at('gradlew.bat build -x test');
  assert.equal(gradle.file, 'C:\\Windows\\system32\\cmd.exe');
  assert.deepEqual(gradle.args, ['/d', '/s', '/c', '"C:\\repo\\gradlew.bat build -x test"']);
  assert.equal(gradle.verbatim, true);
  assert.equal(gradle.cwd, 'C:\\repo');
  const maven = await at('mvnw.cmd -B package -DskipTests');
  assert.deepEqual(maven.args, ['/d', '/s', '/c', '"C:\\repo\\mvnw.cmd -B package -DskipTests"']);
  // A space and an & inside double quotes stay one literal word each; `cd <folder> &&` sets the folder.
  const inWeb = await at('cd web && gradlew.bat test "a b" "x&y"');
  assert.equal(inWeb.cwd, 'C:\\repo\\web');
  assert.deepEqual(inWeb.args, ['/d', '/s', '/c', '"C:\\repo\\web\\gradlew.bat test ^^^"a^^^ b^^^" ^^^"x^^^&y^^^""']);
  // A bare name found as a .bat in the folder itself (bash never looks there) is a wrapper too.
  assert.deepEqual((await at('gradlew build')).args, ['/d', '/s', '/c', '"C:\\repo\\gradlew.bat build"']);
  // Every other line keeps bash: a program on PATH, an .exe, a ./ path, a chain, a line bash reads, and every platform but Windows.
  for (const line of ['npm run build', 'dotnet build', './gradlew build', 'gradlew.bat build && echo done', "gradlew.bat build 'a b'"]) {
    const r = await at(line);
    assert.deepEqual(r.args, ['-c', line], line);
    assert.equal(r.verbatim, false, line);
  }
  for (const platform of ['linux', 'darwin']) assert.deepEqual((await at('gradlew.bat build -x test', platform, '/repo')).args, ['-c', 'gradlew.bat build -x test'], platform);
  // A program and its arguments in several words: as before (commandFor).
  const many = await lock.launchOf(['mvnw.cmd', 'test'], { platform: 'win32', env: winEnv, cwd: 'C:\\repo', resolve });
  assert.deepEqual(many.args, ['/d', '/s', '/c', '"C:\\repo\\mvnw.cmd test"']);
});

test('[r3 110 F9] on Windows `test-machine-lock.mjs run -- \'gradlew.bat …\'` and `run -- \'mvnw.cmd …\'` start the repository wrapper: exit 0, every word literal', { skip: !WIN && 'Windows only' }, () => {
  const dir = path.join(root, 'build-repo');
  wrapper(dir, 'gradlew.bat');
  wrapper(dir, 'mvnw.cmd');
  const run = (line) => spawnSync(process.execPath, [path.join(scripts, 'test-machine-lock.mjs'), 'run', '--', line], { cwd: dir, encoding: 'utf8', windowsHide: true, env: process.env, timeout: 120000 });
  let out = recFile();
  let r = run('gradlew.bat build -x test "a b" "x&y"');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(words(out), ['build', '-x', 'test', 'a b', 'x&y']);
  out = recFile();
  r = run('mvnw.cmd -B package -DskipTests');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(words(out), ['-B', 'package', '-DskipTests']);
});

test('[r3 110 F9] the printed direct test step of a .bat or .cmd side runs through the Windows helper on Windows, and the helper runs it', () => {
  const step = steps.STEPS && steps.STEPS.find((s) => s.id === 'new-tests-once');
  assert.ok(step, 'steps.mjs has the new-tests-once step');
  const c = (platform, test, testCommand) => ({ gate: '/g', repo: '/r', notes: '/n', base: 'origin/staging', engine: 'claude', size: 'medium', lane: 'medium', platform, sides: [{ name: 'server', cwd: '', test, testCommand, fixFiles: ['a.java'] }] });
  const text = (cc) => step.lines(cc, {}).map((l) => l.text).join('\n');
  assert.match(text(c('win32', 'gradlew.bat test', ['gradlew.bat', 'test'])), /^cd \/r && node \/g\/win-command\.mjs -- gradlew\.bat test$/m);
  assert.match(text(c('win32', 'mvnw.cmd -B test', undefined)), /^cd \/r && node \/g\/win-command\.mjs -- mvnw\.cmd -B test$/m);
  assert.match(text(c('win32', 'npx vitest run a.test.ts', ['npx', 'vitest', 'run', 'a.test.ts'])), /^cd \/r && npx vitest run a\.test\.ts$/m, 'another program: as before');
  assert.match(text(c('linux', 'gradlew.bat test', ['gradlew.bat', 'test'])), /^cd \/r && gradlew\.bat test$/m, 'off Windows: as before');
  if (!WIN) return;
  const dir = path.join(root, 'test-repo');
  wrapper(dir, 'gradlew.bat');
  const out = recFile();
  const r = spawnSync(process.execPath, [path.join(scripts, 'win-command.mjs'), '--', 'gradlew.bat', 'test', 'a b', 'x&y'], { cwd: dir, encoding: 'utf8', windowsHide: true, env: process.env, timeout: 120000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(words(out), ['test', 'a b', 'x&y']);
});

test('[r3 110 F10] a shell line with no operator is cut into its literal words on Windows; cd sets the folder; an operator keeps the shell', () => {
  assert.equal(typeof wc.lineCommand, 'function', 'win-command.mjs exports lineCommand');
  const lc = (line, platform = 'win32') => wc.lineCommand(line, { platform, cwd: 'C:\\repo' });
  assert.deepEqual(lc('npm test -- --testNamePattern=^orders "%OS%"'), { argv: ['npm', 'test', '--', '--testNamePattern=^orders', '%OS%'], cwd: 'C:\\repo' });
  assert.deepEqual(lc('cd web && cd "sub dir" && pytest -k "a b" "x&y"'), { argv: ['pytest', '-k', 'a b', 'x&y'], cwd: 'C:\\repo\\web\\sub dir' });
  assert.deepEqual(lc('cd /d D:\\work && make test'), { argv: ['make', 'test'], cwd: 'D:\\work' });
  assert.deepEqual(lc('dotnet test C:\\src\\A.sln'), { argv: ['dotnet', 'test', 'C:\\src\\A.sln'], cwd: 'C:\\repo' });
  for (const line of ['npm test && npm run build', 'npm test | tee x', 'npm test > out.txt', 'npm test || true', 'cd D:\\work && make test', 'a "open', 'npm test\nnpm run build', '']) assert.equal(lc(line), null, JSON.stringify(line));
  // 2026-12-13 (Codex re-check r3, PR 110 F4): an escaped quote is read as the C runtime reads it; the words stay literal.
  assert.deepEqual(lc('a "say \\"hi\\""'), { argv: ['a', 'say "hi"'], cwd: 'C:\\repo' });
  assert.equal(lc('npm test -- --testNamePattern=^orders', 'linux'), null, 'off Windows: the shell, as before');
});

test('[r3 110 F10] on Windows project detection runs a CI test line with its ^ and "%OS%" literal', { skip: !WIN && 'Windows only' }, async () => {
  assert.equal(typeof project.detect, 'function');
  const repo = path.join(root, 'detect-repo');
  fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  fs.writeFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), ['on: push', 'jobs:', '  t:', '    steps:', '      - run: pytest --testNamePattern=^orders "%OS%" "a b"', ''].join('\n'));
  wrapper(repo, 'pytest.cmd');
  git('add', '.'); git('commit', '-qm', 'ci');
  const out = recFile();
  const r = await project.detect({ repo, timeoutMin: 2 });
  assert.equal(r.commands.test, 'pytest --testNamePattern=^orders "%OS%" "a b"', r.lines.join('\n'));
  assert.deepEqual(words(out), ['--testNamePattern=^orders', '%OS%', 'a b']);
});

test('[r3 110 F10] on Windows a named build (sanad.build) keeps its ^ and %OS% literal; a line with && still goes to the shell', { skip: !WIN && 'Windows only' }, async () => {
  assert.equal(typeof pre.runChecks, 'function');
  const dir = path.join(root, 'build-check');
  wrapper(dir, 'rec.cmd');
  let out = recFile();
  let [r] = await pre.runChecks([{ name: 'build', cmd: 'rec.cmd --x=^a "%OS%"', args: [], cwd: dir, shell: true }]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(words(out), ['--x=^a', '%OS%']);
  out = recFile();
  // By path: cmd.exe skips its own folder where NoDefaultCurrentDirectoryInExePath is set.
  [r] = await pre.runChecks([{ name: 'build', cmd: '.\\rec.cmd one && .\\rec.cmd two', args: [], cwd: dir, shell: true }]);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(words(out), ['two'], 'the chain ran both commands through the shell');
});

test('[r3 110 F10] the proof\'s line for a Windows test machine keeps a %VAR% word literal', () => {
  assert.equal(typeof wc.cmdLineWord, 'function', 'win-command.mjs exports cmdLineWord');
  assert.equal(wc.cmdLineWord('%OS%'), '""^%"OS"^%""');
  assert.equal(wc.cmdLineWord('--t=^a'), '"--t=^a"', 'as before: in quotes');
  assert.equal(wc.cmdLineWord('a.test.ts'), 'a.test.ts');
  // The line red-proof prints for the test machine (--show-remote).
  const repo = path.join(root, 'remote-repo');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  fs.writeFileSync(path.join(repo, 'rule.cjs'), 'module.exports = { blocks: true };\n');
  git('add', 'rule.cjs'); git('commit', '-qm', 'rule');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), "describe('form', () => {\n  it('saves nothing', () => {});\n});\n");
  const breaks = path.join(root, 'remote-breaks.json');
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'the rule does not block', file: 'rule.cjs', find: 'blocks: true', put: 'blocks: false', mustFail: ['saves nothing'] }]));
  git('config', 'sanad.remoteHost', 'pc-test'); git('config', 'sanad.remoteRepo', 'C:/r/repo');
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR, merged: true });
  const r = spawnSync(process.execPath, [path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--base', 'HEAD', '--breaks', breaks, '--show-remote', '--', 'node', 'x.cjs', '%OS%', '--t=^a'], { encoding: 'utf8', windowsHide: true, env: process.env, timeout: 120000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, / -- node x\.cjs ""\^%"OS"\^%"" "--t=\^a"$/m);
  if (!WIN) return;
  // What cmd.exe on a Windows test machine gives the program for that line.
  const dir = path.join(root, 'cmd-line');
  wrapper(dir, 'unused.cmd');
  const out = recFile();
  const line = `"${process.execPath}" "${path.join(dir, 'rec.cjs')}" ${['%OS%', 'a%PATH%b', '--t=^a', 'x y'].map(wc.cmdLineWord).join(' ')}`;
  const c = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, env: process.env, timeout: 120000 });
  assert.equal(c.status, 0, c.stdout + c.stderr);
  assert.deepEqual(words(out), ['%OS%', 'a%PATH%b', '--t=^a', 'x y']);
});

test('[r3 110 F11] a relative PATH entry (node_modules\\.bin) is read from the child\'s folder, not Sanad\'s', () => {
  assert.equal(typeof wc.findWindowsCommand, 'function');
  const have = new Set(['C:\\work\\app\\node_modules\\.bin\\jest.cmd']);
  const env = { Path: 'node_modules\\.bin;C:\\tools', PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  assert.equal(wc.findWindowsCommand('jest', { env, cwd: 'C:\\work\\app', exists: (p) => have.has(p) }), 'C:\\work\\app\\node_modules\\.bin\\jest.cmd');
  assert.equal(wc.findWindowsCommand('jest', { env, cwd: 'C:\\work\\other', exists: (p) => have.has(p) }), '', 'another folder has no such file');
  if (!WIN) return;
  const app = path.join(root, 'f11-app');
  wrapper(path.join(app, 'node_modules', '.bin'), 'sanad-f11-tool.cmd');
  const out = recFile();
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const childEnv = { ...process.env, [pathKey]: `node_modules\\.bin;${process.env[pathKey]}` };
  return new Promise((done, fail) => {
    const child = wc.spawnCommand(['sanad-f11-tool', 'a b', 'x&y'], { cwd: app, env: childEnv, windowsHide: true, stdio: 'ignore' });
    child.on('error', (e) => fail(e));
    child.on('close', (code) => {
      try { assert.equal(code, 0); assert.deepEqual(words(out), ['a b', 'x&y']); done(); } catch (e) { fail(e); }
    });
  });
});
