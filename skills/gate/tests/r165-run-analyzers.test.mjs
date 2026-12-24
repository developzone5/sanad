import './safe-env.mjs';
// 2026-12-21 (owner, 1.6.5 item 11): "only for break runs and the old-code run". Measured on a .NET repository: break
// runs built with the MSBuild property RunAnalyzers=false were 26-35% faster (about 51 s to 34 s a run) and the same
// tests failed. A copy must build with one analyzer setting, or the next build recompiles every project that depends
// on the change (about 67 s). So the first copy (the compile check's copy, where green runs) keeps the analyzers for
// every build in it; every other copy builds without them. A value the env file or the machine sets is kept.
// The fake dotnet is a copy of node named dotnet; `dotnet test` runs this repository's test.js, which writes down the
// copy it ran in and the RunAnalyzers value it got.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// A namespace import, so on the code before this change each test fails by its assertion.
import * as proofScript from '../scripts/red-proof.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const redProof = path.join(here, '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-analyzers-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

test('[1.6.5 item 11] copyRunEnv: a break or old-code run builds without analyzers, green keeps them, a set value stays', () => {
  const { copyRunEnv } = proofScript;
  const dotnet = ['dotnet', 'test', 'App.Tests.csproj'];
  assert.equal(copyRunEnv(dotnet, {}, 'linux', { red: true }).RunAnalyzers, 'false', 'a break or old-code run builds without analyzers');
  assert.equal(copyRunEnv(dotnet, {}, 'linux', { red: true }).IncludeSourceRevisionInInformationalVersion, 'false', 'the commit id stays out as before');
  assert.equal('RunAnalyzers' in copyRunEnv(dotnet, {}, 'linux'), false, 'green and the compile check keep the analyzers');
  assert.equal(copyRunEnv(dotnet, { RunAnalyzers: 'true' }, 'linux', { red: true }).RunAnalyzers, 'true', 'the env file or the machine decides it');
  const win = copyRunEnv(dotnet, { runanalyzers: 'true' }, 'win32', { red: true });
  assert.equal(win.runanalyzers, 'true');
  assert.equal('RunAnalyzers' in win, false, 'a Windows variable name is the same in any case');
  const page = { A: '1' };
  assert.equal(copyRunEnv(['npx', 'vitest', 'run'], page, 'linux', { red: true }), page, 'only dotnet runs');
});

// A copy of node named dotnet, so the proof takes the command for a dotnet one.
function fakeDotnet() {
  const file = path.join(fresh('bin'), process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
  fs.copyFileSync(process.execPath, file);
  if (process.platform !== 'win32') fs.chmodSync(file, 0o755);
  return file;
}
// `dotnet test` runs ./test.js with node: --list-tests is the compile check; otherwise a dotnet result, failing on the
// old app.txt. Every run appends {copy, list, analyzers} to the file R165_RUNS names.
const TEST_JS = [
  "const fs = require('fs');",
  "const list = process.argv.includes('--list-tests');",
  "fs.appendFileSync(process.env.R165_RUNS, JSON.stringify({ copy: process.cwd(), list, analyzers: process.env.RunAnalyzers ?? null }) + '\\n');",
  "if (list) { console.log('The following Tests are available:'); console.log('    App.Tests.T.Saves'); process.exit(0); }",
  "if (fs.readFileSync('app.txt', 'utf8').trim() === 'fixed') {",
  "  console.log('Passed!  - Failed:     0, Passed:     1, Skipped:     0, Total:     1, Duration: 1 ms - App.Tests.dll (net8.0)');",
  '  process.exit(0);',
  '}',
  "console.log('  Failed App.Tests.T.Saves [1 ms]');",
  "console.log('  Error Message:');",
  "console.log('   Assert.Equal() Failure: Values differ');",
  "console.log('Failed!  - Failed:     1, Passed:     0, Skipped:     0, Total:     1, Duration: 1 ms - App.Tests.dll (net8.0)');",
  'process.exit(1);',
  '',
].join('\n');

test('[1.6.5 item 11] in a proof, the old-code run builds without analyzers in its own copy; the first copy keeps them for every build', () => {
  const tmp = fresh('tmp');
  const runs = path.join(fresh('runs'), 'runs.jsonl');
  const env = Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'),
    TMPDIR: tmp, TMP: tmp, TEMP: tmp, R165_RUNS: runs }).filter(([k]) => k !== 'NODE_TEST_CONTEXT' && k.toLowerCase() !== 'runanalyzers'));
  const repo = fresh('repo');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(repo, 'app.txt'), 'old\n');
  fs.writeFileSync(path.join(repo, 'test.js'), TEST_JS);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.memoryFloor', '0');
  // 2026-12-23: with no number set, a Mac runs at most half its cores side by side: 1 on GitHub's 3-core Mac, so one copy ran both.
  git('config', 'sanad.cores', '4');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'fixed\n');
  git('add', '--all'); git('commit', '-qm', 'fix');
  const r = spawnSync(process.execPath, [redProof, '--repo', repo, '--local', '--old', 'main', '--files', 'app.txt', '--then-green', '--red-check',
    '--parallel', '2', '--', fakeDotnet(), 'test'], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env });
  const said = r.stdout + r.stderr;
  assert.ok(fs.existsSync(runs), said);
  const seen = fs.readFileSync(runs, 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l));
  const tests = seen.filter(s => !s.list);
  assert.equal(tests.length, 2, `green and the old-code run each ran once\n${said}`);
  const copies = [...new Set(seen.map(s => s.copy))];
  assert.equal(copies.length, 2, `two copies side by side\n${said}`);
  // Green ran in the first copy, with the analyzers; the old-code run in the other copy, without them.
  const greenCopy = seen.find(s => s.list).copy;
  const greenRun = tests.find(s => s.copy === greenCopy), oldRun = tests.find(s => s.copy !== greenCopy);
  assert.ok(greenRun && oldRun, `one test run in each copy\n${JSON.stringify(seen)}\n${said}`);
  assert.equal(greenRun.analyzers, null, 'green keeps the analyzers');
  assert.equal(oldRun.analyzers, 'false', 'the old-code run builds without analyzers');
  // One setting for every build in a copy (its compile check or cold build, and its runs): no recompile flip.
  for (const c of copies) assert.equal(new Set(seen.filter(s => s.copy === c).map(s => s.analyzers)).size, 1, `one analyzer setting in ${c}\n${JSON.stringify(seen)}`);
  assert.match(r.stdout, /RED ✓/, said);
});
