// 2026-12-12 (owner, PR 110: the npm spawn bug on Windows): red-proof started `npm test` with spawn('npm', …, { shell:
// false }). On Windows npm, npx, pnpm and yarn are .cmd files that start only through cmd.exe, so the proof printed
// "could not run — spawn npm ENOENT", and its not-ok proof entry kept the task not ready for ever. Now the developer's
// command starts through one helper (win-command.mjs: a .cmd or .bat through cmd.exe /d /s /c with each argument escaped;
// an .exe and every other platform as before), and a command that cannot start is a setup stop that leaves no entry.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readRecord } from '../scripts/proof-record.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const script = path.join(scripts, 'red-proof.mjs');
// The helper, if it exists (the old code has none: the tests then fail by assertion).
let wc = {};
try { wc = await import(pathToFileURL(path.join(scripts, 'win-command.mjs')).href); } catch { wc = {}; }

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r2-win-command-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
process.env.SANAD_STATE_DIR ||= path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR ||= path.join(root, 'locks');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const winEnv = { Path: 'C:\\tools;C:\\Windows\\System32', PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\system32\\cmd.exe' };

test('[r2 110 npm] a .cmd on Windows runs through cmd.exe /d /s /c, an argument with a space and one with & each kept whole', () => {
  assert.equal(typeof wc.commandFor, 'function', 'win-command.mjs exports commandFor');
  const r = wc.commandFor(['npm', 'test', 'a b', 'x&y'], { platform: 'win32', env: winEnv, cwd: 'C:\\repo', resolve: () => 'C:\\tools\\npm.cmd' });
  assert.equal(r.file, 'C:\\Windows\\system32\\cmd.exe');
  assert.equal(r.verbatim, true, 'Node must not quote the line again');
  assert.deepEqual(r.args, ['/d', '/s', '/c', '"C:\\tools\\npm.cmd test ^^^"a^^^ b^^^" ^^^"x^^^&y^^^""']);
});

test('[r2 110 npm] every cmd.exe sign in an argument is escaped (| < > ^ % " stay literal); a plain word stays as it is', () => {
  assert.equal(typeof wc.cmdArgument, 'function', 'win-command.mjs exports cmdArgument');
  assert.equal(wc.cmdArgument('test'), 'test');
  assert.equal(wc.cmdArgument('src/a.test.js'), 'src/a.test.js');
  assert.equal(wc.cmdArgument('p|q'), '^^^"p^^^|q^^^"');
  assert.equal(wc.cmdArgument('<in>'), '^^^"^^^<in^^^>^^^"');
  assert.equal(wc.cmdArgument('c^d'), '^^^"c^^^^d^^^"', 'a caret survives both reads');
  assert.equal(wc.cmdArgument('50%'), '^^^"50^^^%^^^"');
  assert.equal(wc.cmdArgument('say "hi"'), '^^^"say^^^ \\^^^"hi\\^^^"^^^"', 'an inner quote is escaped for the C runtime too');
  assert.equal(wc.cmdArgument('--reporter=dot'), '^^^"--reporter=dot^^^"', 'a batch file splits at =, so it is quoted');
  assert.equal(wc.cmdArgument(''), '^^^"^^^"', 'an empty argument stays one');
});

test('[r2 110 npm] an .exe on Windows, and any command off Windows, start as before: same program, same arguments, no cmd.exe', () => {
  assert.equal(typeof wc.commandFor, 'function', 'win-command.mjs exports commandFor');
  const exe = wc.commandFor(['dotnet', 'test', 'a b'], { platform: 'win32', env: winEnv, cwd: 'C:\\repo', resolve: () => 'C:\\Program Files\\dotnet\\dotnet.exe' });
  assert.deepEqual(exe, { file: 'dotnet', args: ['test', 'a b'], verbatim: false });
  const missing = wc.commandFor(['no-such-tool', 'x'], { platform: 'win32', env: winEnv, cwd: 'C:\\repo', resolve: () => '' });
  assert.deepEqual(missing, { file: 'no-such-tool', args: ['x'], verbatim: false }, 'not found anywhere: Node\'s own error, as before');
  let asked = 0;
  const off = wc.commandFor(['npm', 'test', 'x&y'], { platform: 'linux', env: winEnv, cwd: '/repo', resolve: () => { asked++; return '/tools/npm.cmd'; } });
  assert.deepEqual(off, { file: 'npm', args: ['test', 'x&y'], verbatim: false });
  assert.equal(asked, 0, 'off Windows nothing is looked up');
  assert.deepEqual(wc.commandFor(['npm', 'test'], { platform: 'darwin', env: {}, cwd: '/repo' }), { file: 'npm', args: ['test'], verbatim: false });
});

test('[r2 110 npm] the lookup finds what Windows starts: an .exe first anywhere on PATH, else a .cmd or .bat by PATHEXT, the run\'s folder first', () => {
  assert.equal(typeof wc.findWindowsCommand, 'function', 'win-command.mjs exports findWindowsCommand');
  const files = new Set(['C:\\tools\\npm.cmd', 'C:\\tools\\npm', 'C:\\Windows\\System32\\where.exe', 'C:\\tools\\dotnet.cmd', 'C:\\Windows\\System32\\dotnet.exe', 'C:\\repo\\mvnw.cmd', 'C:\\repo\\gradlew.bat']);
  const exists = (p) => files.has(p);
  const find = (name) => wc.findWindowsCommand(name, { env: winEnv, cwd: 'C:\\repo', exists });
  assert.equal(find('npm'), 'C:\\tools\\npm.cmd', 'the extension-less npm script beside it is not what Windows starts');
  assert.equal(find('dotnet'), 'C:\\Windows\\System32\\dotnet.exe', 'an .exe Node finds wins, even after a .cmd in an earlier folder');
  assert.equal(find('mvnw.cmd'), 'C:\\repo\\mvnw.cmd');
  assert.equal(find('.\\gradlew.bat'), 'C:\\repo\\gradlew.bat');
  assert.equal(find('gradlew'), 'C:\\repo\\gradlew.bat');
  assert.equal(find('no-such-tool'), '');
  const wrapped = wc.commandFor(['mvnw.cmd', 'test'], { platform: 'win32', env: winEnv, cwd: 'C:\\repo', resolve: (n, o) => wc.findWindowsCommand(n, { ...o, exists }) });
  assert.equal(wrapped.verbatim, true, 'Node refuses a .cmd without a shell (EINVAL); it runs through cmd.exe');
  assert.deepEqual(wrapped.args, ['/d', '/s', '/c', '"C:\\repo\\mvnw.cmd test"']);
});

// A repository on a task branch, as red-proof-one-run.test.mjs: app.cjs holds the fix, app.test.cjs two new tests, and
// check.cjs is the runner.
let n = 0;
function fixture() {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  const it = (title) => `  it('${title}', () => {\n    expect(1).toBe(1);\n  });\n`;
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), `describe('app', () => {\n${it('older test')}});\n`);
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    'const nl = String.fromCharCode(10);',
    'if (require("./app.cjs") !== 2) {',
    '  console.log([" FAIL  app.test.cjs > app > keeps the total", "AssertionError: expected 1 to be 2", " FAIL  app.test.cjs > app > shows the label", "AssertionError: expected 1 to be 2"].join(nl)); process.exit(1);',
    '}',
    'process.exit(0);', ''].join('\n'));
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), `describe('app', () => {\n${it('older test')}${it('keeps the total')}${it('shows the label')}});\n`);
  git('add', 'app.cjs', 'app.test.cjs'); git('commit', '-qm', 'fix');
  const proof = (command, env = process.env) => spawnSync(process.execPath, [script, '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--', ...command],
    { encoding: 'utf8', windowsHide: true, timeout: 120000, env });
  const entries = () => Object.values(readRecord(repo)?.entries || {});
  return { repo, proof, entries };
}

test('[r2 110 npm] a test command that cannot start is a setup stop: no test ran, and no proof entry keeps the task not ready', () => {
  const f = fixture();
  const r = f.proof(['sanad-r2-110-no-such-tool', 'test']);
  assert.equal(r.status, 2, 'nothing ran (as every such stop): ' + r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: SETUP ✗ — the test command could not start \(ENOENT\)/);
  assert.match(r.stdout, /RED-PROOF: SETUP — no test ran before this stop, so it leaves no proof entry behind/);
  assert.deepEqual(f.entries().filter((e) => e.ok === false), [], 'no not-ok entry is left behind');
  assert.deepEqual(f.entries(), []);
});

test('[r2 110 npm] Windows: red-proof runs a fake .cmd tool first on PATH, its arguments "a b" and "x&y" (and | % ") arriving whole', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const f = fixture();
  const bin = path.join(root, 'bin' + n);
  fs.mkdirSync(bin);
  const out = path.join(bin, 'args.jsonl');
  // The fake tool forwards its arguments with %*, as npm.cmd does, to a node script that writes them down and then runs
  // the fixture's runner.
  fs.writeFileSync(path.join(bin, 'dump.cjs'), [
    'require("fs").appendFileSync(process.env.FAKE_OUT, JSON.stringify(process.argv.slice(2)) + "\\n");',
    'require(require("path").join(process.cwd(), "check.cjs"));', ''].join('\n'));
  fs.writeFileSync(path.join(bin, 'fake-tool.cmd'), '@"%FAKE_NODE%" "%~dp0dump.cjs" %*\r\n');
  const env = { ...process.env, FAKE_OUT: out, FAKE_NODE: process.execPath };
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = bin + path.delimiter + (env[key] || '');
  const words = ['a b', 'x&y', 'p|q', '50%', 'say "hi"'];
  const r = f.proof(['fake-tool', ...words], env);
  assert.doesNotMatch(r.stdout, /could not run/, r.stdout + r.stderr);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: PROVED ✓/);
  const runs = fs.readFileSync(out, 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.ok(runs.length >= 2, 'the old-code run and the green run both started: ' + JSON.stringify(runs));
  for (const got of runs) assert.deepEqual(got, words);
});
