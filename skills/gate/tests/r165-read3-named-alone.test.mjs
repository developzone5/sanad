import './safe-env.mjs';
// 2026-12-22 (third read of 1.6.5): a break runs only the tests its mustFail names. A named test that needs what an earlier
// test of its file prepares fails when it runs alone, with the break or without it, and that failure was counted as a caught
// break. The same selection must first pass on the unchanged code; else the break runs the full command. And a narrowed run
// that ends as anything but "caught" (an error that reads as an invalid break too) is judged by the full command.
// The real node runs the tests; each proof has its own repository and state folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const redProof = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-alone-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
function envOf() {
  const tmp = fresh('tmp');
  return Object.fromEntries(Object.entries({ ...process.env, SANAD_STATE_DIR: fresh('state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'), TMPDIR: tmp, TMP: tmp, TEMP: tmp })
    .filter(([k]) => !/^NODE_(?:TEST_CONTEXT|OPTIONS|V8_COVERAGE)$/.test(k)));
}

// The app, a test file with `lines`, and the breaks. Each test may note that it ran and on which app: note('<name>').
function proofOf(lines, breaks, extra = []) {
  const env = envOf(), repo = fresh('repo'), log = path.join(fresh('log'), 'seen.txt');
  fs.writeFileSync(log, '');
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  fs.writeFileSync(path.join(repo, 'app.mjs'), 'export const ok = true;\nexport const size = 1;\n');
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.memoryFloor', '0');
  // 2026-12-23: with no number set, a Mac runs at most half its cores side by side: 1 on GitHub's 3-core Mac, so one copy ran all.
  git('config', 'sanad.cores', '4');
  git('add', '--all'); git('commit', '-qm', 'base'); git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.test.mjs'), ["import { test } from 'node:test';", "import assert from 'node:assert/strict';", "import fs from 'node:fs';", "import { ok, size } from './app.mjs';",
    "const note = (name) => fs.appendFileSync(process.env.SEEN, name + (ok && size === 1 ? ' fixed' : ' broken') + '\\n');", ...lines, ''].join('\n'));
  git('add', '--all'); git('commit', '-qm', 'tests');
  const list = path.join(fresh('breaks'), 'breaks.json');
  fs.writeFileSync(list, JSON.stringify(breaks));
  const r = spawnSync(process.execPath, [redProof, '--repo', repo, '--local', '--base', 'main', '--breaks', list, '--then-green', ...extra, '--', process.execPath, '--test', 'app.test.mjs'],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env: { ...env, SEEN: log } });
  return { out: r.stdout + r.stderr, status: r.status, seen: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
}
const notOk = (mustFail) => ({ name: 'not ok', file: 'app.mjs', find: 'ok = true', put: 'ok = false', mustFail: [mustFail] });
const bigger = (mustFail) => ({ name: 'bigger', file: 'app.mjs', find: 'size = 1', put: 'size = 2', mustFail: [mustFail] });

// The named test checks only what the first test prepared: no break of the app can make it fail.
const PREPARED = ['let ready = false;', "test('prepares the state', () => { ready = true; });", "test('uses the state', () => { note('uses'); assert.equal(ready, true); });"];
for (const [where, extra] of [['in a copy', ['--parallel', '2']], ['in the work folder', ['--parallel', '1']]]) {
  test(`a named test that fails alone for want of an earlier test's preparation catches no break (${where})`, () => {
    const r = proofOf(PREPARED, [notOk('uses the state')], extra);
    assert.match(r.out, /BREAK ✗ not ok: still pass/, r.out);
    assert.doesNotMatch(r.out, /RED-PROOF: PROVED ✓/, r.out);
    assert.notEqual(r.status, 0, r.out);
  });
}

test('the same with a real rule in it: the full command judges the break, and it is caught', () => {
  const r = proofOf(['let ready = false;', "test('prepares the state', () => { ready = true; });", "test('uses the state', () => { note('uses'); assert.equal(ready && ok, true); });"], [notOk('uses the state')], ['--parallel', '2']);
  assert.match(r.out, /BREAK ✓ not ok: all 1 named test\(s\) fail/, r.out);
  assert.match(r.out, /RED-PROOF: the named tests alone, with no break: 0 of 1 selection\(s\) pass; the breaks of the other\(s\) run the full command/, r.out);
  assert.match(r.out, /RED-PROOF: PROVED ✓/, r.out);
});

// 2026-12-23 (fourth read of 1.6.5: another copy may lack what the named tests need): the breaks that name the same tests
// shared one such run for the whole proof; now they share one in each place where they run, and it is two runs in a row, as
// the first may leave behind what makes the next one fail (r165-read4-proof.test.mjs).
test('breaks that name the same tests share one try of them on the unchanged code in each copy, and stay narrowed', () => {
  const three = [notOk('the rule holds'), bigger('the rule holds'), { ...notOk('the rule holds'), name: 'no ok', put: 'ok = null' }];
  // Two breaks in the work folder; one in each of two copies; three in two copies, so one copy runs two of them.
  for (const [breaks, copies, alone] of [[three.slice(0, 2), 1, 1], [three.slice(0, 2), 2, 2], [three, 2, 2]]) {
    const r = proofOf(["test('the rule holds', () => { note('rule'); assert.equal(ok && size === 1, true); });", "test('an unrelated one', () => note('unrelated'));"], breaks, ['--parallel', String(copies)]);
    assert.ok(r.out.includes(`RED-PROOF: PROVED ✓ — ${breaks.length} break(s) caught, green on the fix`), r.out);
    assert.ok(r.out.includes(`the named tests alone, with no break: ${alone} of ${alone} selection(s) pass\n`), r.out);
    const count = (line) => r.seen.filter((l) => l === line).length;
    assert.deepEqual([count('rule fixed'), count('rule broken'), count('unrelated fixed'), count('unrelated broken')], [1 + 2 * alone, breaks.length, 1, 0], `${r.seen}\n${r.out}`);
  }
});

test('a narrowed run that reads as an invalid break is judged by the full command, once', () => {
  // Alone and with the break, the named test meets a name only the first test defines (a ReferenceError).
  const r = proofOf(["test('sets the limit', () => { globalThis.limit = 1; });", "test('keeps the limit', () => { note('keeps'); assert.equal(ok ? 1 : limit + 1, 1); });"], [notOk('keeps the limit')], ['--parallel', '2']);
  assert.match(r.out, /the named tests alone, with no break: 1 of 1 selection\(s\) pass/, r.out);
  assert.doesNotMatch(r.out, /BREAK INVALID/, r.out);
  assert.match(r.out, /BREAK ✓ not ok: all 1 named test\(s\) fail/, r.out);
  assert.equal(r.seen.filter((l) => l === 'keeps broken').length, 2, `the narrowed run and one full run: ${r.seen}\n${r.out}`);
  assert.match(r.out, /RED-PROOF: PROVED ✓/, r.out);
});

// xUnit makes a new object for each test and promises no order, so its tests need no run alone first: with one .NET build and
// about 18 selections, those runs would cost about 2 minutes. `dotnet` here is a copy of node: `dotnet test` runs test.js.
const dotnet = path.join(root, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
function dotnetProof(testFile, more = {}) {
  if (!fs.existsSync(dotnet)) { fs.copyFileSync(process.execPath, dotnet); if (process.platform !== 'win32') fs.chmodSync(dotnet, 0o755); }
  const env = envOf(), repo = fresh('dotnet'), log = path.join(fresh('log'), 'seen.txt');
  const put = (files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); } };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  fs.writeFileSync(log, '');
  put({ 'Lib/Lib.csproj': '<Project/>', 'Lib/A.cs': 'class A { int B() { return 1; } }\n', 'test.js': `const fs = require('node:fs');
if (process.argv.includes('--list-tests')) process.exit(0);
const good = fs.readFileSync('Lib/A.cs', 'utf8').includes('return 1;');
fs.appendFileSync(process.env.SEEN, (process.argv.includes('--filter') ? 'named' : 'all') + (good ? ' fixed' : ' broken') + '\\n');
if (!good) console.log('  Failed App.ATests.One [1 ms]\\n  Error Message:\\n   Assert.Equal() Failure: Values differ');
console.log((good ? 'Passed!' : 'Failed!') + '  - Failed:     ' + (good ? 0 : 1) + ', Passed:     ' + (good ? 1 : 0) + ', Skipped:     0, Total:     1, Duration: 1 ms - App.dll (net8.0)');
process.exit(good ? 0 : 1);\n` });
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.memoryFloor', '0');
  git('add', '--all'); git('commit', '-qm', 'base'); git('checkout', '-q', '-b', 'task');
  put({ 'Tests/ATests.cs': testFile, ...more });
  git('add', '--all'); git('commit', '-qm', 'tests');
  const list = path.join(fresh('breaks'), 'breaks.json');
  fs.writeFileSync(list, JSON.stringify([{ name: 'B is 9', file: 'Lib/A.cs', find: 'return 1;', put: 'return 9;', mustFail: ['One'] }]));
  const r = spawnSync(process.execPath, [redProof, '--repo', repo, '--local', '--base', 'main', '--breaks', list, '--then-green', '--parallel', '2', '--', dotnet, 'test'],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 240000, env: { ...env, SEEN: log } });
  const out = r.stdout + r.stderr, seen = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  assert.match(out, /RED-PROOF: PROVED ✓ — 1 break\(s\) caught, green on the fix/, out);
  assert.ok(seen.includes('named broken') && !seen.includes('all broken'), `the break ran its named test only: ${seen}\n${out}`);
  return { out, alone: seen.filter((l) => l === 'named fixed').length };
}
const ATESTS = (using, attribute) => `${using}\nnamespace App;\npublic class ATests {\n  [${attribute}]\n  public void One() { Assert.Equal(1, new A().B()); }\n}\n`;

test('xUnit tests need no run alone first: their break is narrowed and no run is added', () => {
  for (const attribute of ['Fact', 'Theory', 'SkippableFact(DisplayName = "One")']) {
    const r = dotnetProof(ATESTS('using Xunit;', attribute));
    assert.equal(r.alone, 0, `${attribute}: ${r.out}`);
    assert.doesNotMatch(r.out, /the named tests alone, with no break/, r.out);
  }
});

test('an orderer in the repository, an NUnit test and a file not certain to be xUnit keep the run alone', () => {
  const cases = {
    'an orderer named in another file': [ATESTS('using Xunit;', 'Fact'), { 'Tests/Order.cs': 'using Xunit;\n[assembly: TestCaseOrderer("App.ByName", "App")]\n' }],
    'a collection orderer in a build file': [ATESTS('using Xunit;', 'Fact'), { 'Directory.Build.props': '<Project><ItemGroup><AssemblyAttribute Include="Xunit.TestCollectionOrdererAttribute" /></ItemGroup></Project>\n' }],
    'an NUnit theory': [ATESTS('using NUnit.Framework;', 'Theory'), {}],
    'xUnit named in a comment only': [ATESTS('// was: using Xunit;\nusing NUnit.Framework;', 'Theory'), {}],
    'both frameworks in one file': [ATESTS('using Xunit;\nusing NUnit.Framework;', 'Theory'), {}],
    'no using of either': [ATESTS('', 'Fact'), {}],
  };
  for (const [what, [file, more]] of Object.entries(cases)) {
    const r = dotnetProof(file, more);
    assert.equal(r.alone, 2, `${what}: ${r.out}`);   // 2026-12-23: two in a row, it was one
    assert.match(r.out, /the named tests alone, with no break: 1 of 1 selection\(s\) pass$/m, `${what}: ${r.out}`);
  }
});

test('control: a break that is invalid in the full command too stays invalid', () => {
  const r = proofOf(["test('the rule holds', () => { assert.equal(ok, true); });"], [{ ...notOk('the rule holds'), put: 'ok = notDefinedAnywhere' }], ['--parallel', '2']);
  assert.match(r.out, /BREAK INVALID ✗ not ok/, r.out);
  assert.notEqual(r.status, 0, r.out);
});
