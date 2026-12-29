// check, review and prove: only what matters.
import { describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LATE, commit, guard, LATE_TEST, lateAfter, newRepo, passed, PROJECT, run, said, says, sh, temp, write } from './help.mjs';
import { planFor } from '../scripts/check.mjs';
import { failuresOf, resultOf } from '../scripts/results.mjs';
import { stamp, timePart } from '../scripts/time.mjs';
import { checkFile, dirty, gateFile, openedFile, openPoints, readJson, reviewFile, runToLog, stateDir, treeOf, unreadChange, writeJson } from '../scripts/lib.mjs';

const NODE = {
  ...PROJECT,
  'other.js': 'export const other = 1;\n',
  'tests/other.test.js': "import test from 'node:test';\ntest('other', () => { throw new Error('must not run'); });\n",
};
const check = (dir, ...args) => run('scripts/check.mjs', args, { cwd: dir });
const checked = (dir, code, wanted, ...args) => says(check(dir, ...args), wanted, code);
const jobs = (dir, ...changed) => { const plan = planFor(dir, changed); return { cmds: plan.lanes.flat().map((j) => j.cmd.replace(/["']/g, '').replaceAll('\\', '/')), tests: [...plan.tests].sort(), plan }; };

describe('tools', { concurrency: 6 }, () => {
test('check runs only the tests of the change, and counts for the committed tree only', async () => {
  const dir = newRepo({ files: NODE });
  write(dir, 'late.js', NODE['late.js'].replace('10', '9'));
  await checked(dir, 0, /check: passed[^]*1 test\(s\) ran[^]*does NOT count[^]*late\.js/);
  assert.equal(openPoints(dir)[0].what, 'no check of exactly this code');
  lateAfter(dir, 9);
  assert.doesNotMatch(await checked(dir, 0, /passed/), /NOT count/);
  assert.ok(!openPoints(dir).some((p) => p.id === 'check'));
});
test('a skipped test that covers the change is no pass, whatever the tool prints', async () => {
  const dir = newRepo({ files: NODE });
  commit(dir, 'tests/late.test.js', NODE['tests/late.test.js'].replace("late', ()", "late', { skip: 'no database' }, ()"));
  await checked(dir, 1, /skipped:\n {4}the 11th is late # SKIP no database/);
  for (const [text, ran, skipped] of [
    [' ✓ a.test.ts > works 2ms\n ↓ a.test.ts > waits\n\n Test Files  1 passed (1)\n      Tests  1 passed | 1 skipped (2)\n', 1, ['a.test.ts > waits']],
    ['  √ works (2 ms)\n  ○ skipped waits\n\nTest Suites: 1 passed, 1 total\nTests:       1 failed, 1 skipped, 2 passed, 4 total\n', 3, ['waits']],
    ['[xUnit.net 00:00:00.26]     A.B.Waits [SKIP]\r\n[xUnit.net 00:00:00.26]       no database\r\n  Passed A.B.Works [2 ms]\r\n  Skipped A.B.Waits [1 ms]\r\n\r\nTotal tests: 2\r\n     Passed: 1\r\n    Skipped: 1\r\n', 1, ['A.B.Waits (no database)']],
    ['Passed!  - Failed:     0, Passed:     3, Skipped:     1, Total:     4, Duration: 9 ms - x.dll\n', 3, ['1 of `t`']],
    ['.s\nSKIPPED [1] tests/test_a.py:4: no database\n2 passed, 1 skipped in 0.02s\n', 2, ['tests/test_a.py:4: no database']],
    ['Tests 3 passed\nall fine, 5 logins failed in 2.0s of text\n', 3, []],
    ['Ran 3 tests in 0.001s\n\nOK (skipped=1)\n', 3, ['1 of `t`']],
    ['No test matches the given testcase filter in App.Tests.dll\n', 0, []],
  ]) {
    const got = resultOf({ text, code: 0, cmd: 't' });
    assert.deepEqual([got.ran, got.skipped], [ran, skipped], text);
  }
  assert.equal(resultOf({ text: 'Tests:       1 failed, 2 passed, 3 total\n', code: 0, cmd: 't' }).code, 1, 'a failed test fails, whatever the exit code says');
});
test('a tool that starts and runs no test is no pass, also next to one that ran', async () => {
  const dir = newRepo({ files: { ...NODE, '.gitignore': 'node_modules\n', 'b/package.json': '{}', 'b/new.js': 'x', 'b/new.test.js': "import './new.js'", 'b/tsconfig.json': '{}' } });
  for (const [name, body] of [['jest', 'echo Tests:       0 total'], ['tsc', 'exit 0']]) { write(dir, `b/node_modules/.bin/${name}.cmd`, `@${body}\r\n`); write(dir, `b/node_modules/.bin/${name}`, `#!/bin/sh\n${body}\n`); fs.chmodSync(path.join(dir, `b/node_modules/.bin/${name}`), 0o755); }
  lateAfter(dir, 9); commit(dir, 'b/new.js', 'y');
  await checked(dir, 1, /check: FAILED[^]*test b\/ was started and no test ran in it/);
  const config = newRepo({ files: { 'package.json': '{"scripts":{"build":"node -e \\"process.exit(4)\\""}}' } }); commit(config, 'package.json', '{"scripts":{"build":"node -e \\"process.exit(5)\\""}}');
  await checked(config, 1, /check: FAILED[^]*build failed/); // a changed package file is built too
});
test('no test covers the change: a failure for server logic, only a line for texts and pages', async () => {
  const server = newRepo({ files: NODE }); commit(server, 'fresh.js', 'export const x = 1;\n');
  await checked(server, 1, /no test covers this change of logic in fresh\.js/); sh(server, 'config', 'diff.noprefix', 'true'); sh(server, 'config', 'color.diff', 'always'); await checked(server, 1, /change of logic in fresh\.js/);
  const text = newRepo({ files: { ...NODE, 'lines.js': "export const hello = 'Good day';\n" } }); commit(text, 'lines.js', "// greets\nexport const hello = 'Welcome';\n");
  await checked(text, 0, /For the hand-over: no test covers this change/);
  const page = newRepo({ files: { 'package.json': '{"dependencies":{"react":"19"}}', '.gitignore': 'node_modules\n' } }); write(page, 'node_modules/x', ''); commit(page, 'src/box.ts', 'export const width = 4;\n');
  await checked(page, 0, /For the hand-over/);
  const prose = newRepo({ files: NODE }); commit(prose, 'notes.md', 'hello\n');
  await checked(prose, 0, /passed/);
});
test('the output of other languages: how many tests ran, how many failed, and silence is no test', () => {
  for (const [text, ran, code] of [
    ['=== RUN   TestLate\n--- PASS: TestLate (0.00s)\n--- FAIL: TestEarly (0.00s)\nFAIL\n', 2, 1],
    ['running 5 tests\ntest late ... ok\n\ntest result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; finished in 0.00s\n', 5, 0],
    ['[INFO] Tests run: 5, Failures: 0, Errors: 0, Skipped: 1\n', 4, 0],
    ['[ERROR] Tests run: 5, Failures: 1, Errors: 0, Skipped: 0\n', 5, 1],
    ['OK (5 tests, 10 assertions)\n', 5, 0],
    ['Tests: 5, Assertions: 10, Failures: 1.\n', 5, 1],
    ['5 examples, 1 failure\n', 5, 1],
    ['  5 passing (10ms)\n  1 failing\n', 6, 1],
    ['Executed 5 tests, with 0 failures (0 unexpected) in 0.1 seconds\n', 5, 0],
    ['Found 2 test files\nBUILD SUCCESSFUL in 2s\n', 0, 0],
    ['', 0, 0],
  ]) {
    const got = resultOf({ text, code: 0, cmd: 't' });
    assert.deepEqual([got.ran, got.code], [ran, code], text);
  }
});
test('.NET: the projects that reach the change, the test classes that name it, and the format check', () => {
  const lib = '<Project><ItemGroup><PackageReference Include="x" /></ItemGroup></Project>', suite = (ref) => `<Project><PackageReference Include="Microsoft.NET.Test.Sdk" /><ProjectReference Include="${ref}" /></Project>`;
  const dir = newRepo({ files: { 'src/App/App.csproj': lib, 'src/App/Late.cs': 'public class LateRule {}', 'src/App/OrdersController.cs': 'class OrdersController {}', 'src/Web/Web.csproj': '<ProjectReference Include="..\\App\\App.csproj" />',
    'tests/App.Tests/App.Tests.csproj': suite('..\\..\\src\\Web\\Web.csproj'), 'tests/App.Tests/LateTests.cs': 'class LateTests { [Fact] void A() { new LateRule(); } }', 'tests/App.Tests/OrderApiTests.cs': 'class OrderApiTests { [Fact] void A() { Get("/api/orders"); } }',
    'tests/App.Tests/OtherTests.cs': 'class OtherTests { [MySqlFact(1)] void B() {} }', 'tests/Far.Tests/Far.Tests.csproj': suite('..\\..\\src\\Far\\Far.csproj'), 'tests/Far.Tests/FarTests.cs': 'class FarTests { [Fact] void A() { new LateRule(); } }',
    '.config/dotnet-tools.json': '{"tools":{"csharpier":{"version":"1.0.1"}}}' } });
  const r = jobs(dir, 'src/App/Late.cs');
  assert.deepEqual(r.tests, ['tests/App.Tests/LateTests.cs']);
  assert.equal(r.cmds[0], 'dotnet csharpier check src/App/Late.cs');
  assert.ok(r.cmds.some((c) => c.startsWith('dotnet build tests/App.Tests/App.Tests.csproj')) && !r.cmds.some((c) => c.includes('Far.Tests')));
  assert.ok(r.cmds.some((c) => /^dotnet test .*--no-build.*--filter FullyQualifiedName~LateTests --logger/.test(c)));
  assert.deepEqual(jobs(dir, 'src/App/OrdersController.cs').tests, ['tests/App.Tests/OrderApiTests.cs']);
  assert.deepEqual(jobs(dir, 'tests/App.Tests/OtherTests.cs').tests, ['tests/App.Tests/OtherTests.cs']);
  const net = r.cmds.filter((c) => /^dotnet (?:build|test)/.test(c));
  assert.ok(net.length === 2 && net.every((c) => c.includes(' -c Release ') && !c.includes('--artifacts-path')), 'in each project\'s own bin, at the normal depth, and the app that runs from Debug is not locked');
  write(dir, 'tests/App.Tests/Clock.cs', 'class Clock {}'); write(dir, 'tests/App.Tests/OtherTests.cs', 'class OtherTests { [Fact] void B() { new Clock(); } }'); sh(dir, 'add', '.');
  assert.deepEqual(jobs(dir, 'tests/App.Tests/Clock.cs').tests, ['tests/App.Tests/OtherTests.cs'], 'a changed helper of the tests runs the tests that use it');
});
test('a second check runs only what changed since the last passed one, and still judges the whole branch', async () => {
  const dir = newRepo({ files: { ...NODE, 'tests/data.test.js': "import test from 'node:test';\nimport '../data.js';\ntest('saves', () => process.env.DATABASE_URL);\n", 'data.js': 'export const q = 1;\n' } });
  commit(dir, 'data.js', 'export const q = (db) => db.$queryRaw`x`;\n');
  await checked(dir, 0, /check: passed.* 1 test\(s\) ran/);
  lateAfter(dir, 20);
  await checked(dir, 1, /check: FAILED.* 1 changed file\(s\) since the last passed check.* 1 test\(s\) ran[^]*test failed[^]*the 11th is late/);
  assert.match(openPoints(dir)[0].what, /the check did not pass/);
  lateAfter(dir, 9);
  await checked(dir, 0, /check: passed.* 1 test\(s\) ran/); // the saved data changed on this branch, and its test ran before
  commit(dir, 'tests/new.test.js', "import test from 'node:test';\ntest('new', () => {});\n");
  await checked(dir, 0, /check: passed.* 1 changed file\(s\) since the last passed check, 3 on the branch, 1 test\(s\) ran/);
  commit(dir, 'fresh.js', 'export const x = 1;\n');
  await checked(dir, 0, /check: passed.* 0 test\(s\) ran/); // the branch has tests
  const late = fs.readFileSync(path.join(dir, 'late.js'), 'utf8'); commit(dir, 'late.js', '// why the 10th\n\n' + late);
  await checked(dir, 0, /check: passed.* 1 changed file\(s\).* 0 test\(s\) ran/); // only a comment
  sh(dir, 'commit', '-q', '--amend', '--allow-empty', '-m', 'the same code'); sh(dir, 'reset', '-q', '--soft', 'main'); sh(dir, 'commit', '-qm', 'one commit');
  assert.ok(!openPoints(dir).some((p) => p.id === 'check'), 'one commit instead of many is the same code');
});
test('a change that very many tests name runs the nearest first, the rest is for CI', () => {
  const files = { 'package.json': '{"scripts":{"test":"node --test"}}', 'src/box.js': 'x', 'src/box.test.js': "import './box.js'" };
  for (let i = 0; i < 70; i++) files[`src/page${i}.test.js`] = "import './box.js'";
  const { tests, plan } = jobs(newRepo({ files }), 'src/box.js');
  assert.deepEqual(tests, ['src/box.test.js']); assert.equal(plan.left.length, 70);
  const all = planFor(plan.top, ['src/box.js'], { why: (f) => (/page[1-9]\./.test(f) ? '' : 'nobody') }), runs = all.lanes.at(-1).map((j) => j.files);
  assert.deepEqual([all.left.length, all.rest.length, runs[0]], [9, 61, ['src/box.test.js']]); assert.ok(runs.length === 2 && runs[1].length === 61, 'in the same lane, after the nearest');
  const cs = { 'App/App.csproj': '<Project />', 'App/Late.cs': 'class LateRule {}', 'T/T.csproj': '<Project>xunit<ProjectReference Include="../App/App.csproj" /></Project>', 'T/LateRuleTests.cs': 'class LateRuleTests { [Fact] LateRule x; }' };
  for (let i = 0; i < 70; i++) cs[`T/Page${i}Tests.cs`] = `class Page${i}Tests { [Fact] LateRule x; }`;
  const net = jobs(newRepo({ files: cs }), 'App/Late.cs');
  assert.match(net.cmds.at(-1), /--filter FullyQualifiedName~LateRuleTests --logger/); assert.equal(net.plan.left.length, 70);
  // Windows takes about 8,000 characters.
  const many = jobs(newRepo({ files: { ...Object.fromEntries(Object.entries(cs).filter(([name]) => !/Page/.test(name))), 'T/LateRuleTests.cs': Array.from({ length: 300 }, (_, i) => `class LateRuleNumber${i}Tests { [Fact] LateRule x; }`).join('\n') } }), 'App/Late.cs').cmds.filter((c) => /^dotnet test/.test(c));
  assert.ok(many.length > 1 && many.every((c) => c.length < 6500), String(many.map((c) => c.length))); assert.equal(many.join().match(/~LateRuleNumber\d+Tests/g).length, 300);
});
test('files that run alone never make a command that is too long for Windows', () => {
  const names = Array.from({ length: 150 }, (_, i) => `src/${'long/'.repeat(9)}page${i}.test.js`), dir = newRepo({ files: { 'package.json': PROJECT['package.json'], ...Object.fromEntries(names.map((f) => [f, 'x'])) } }), runs = planFor(dir, names, { alone: true }).lanes.flat().filter((j) => j.kind === 'test');
  assert.ok(runs.length > 1 && runs.every((j) => j.cmd.length < 7000)); assert.deepEqual(runs.flatMap((j) => j.files).sort(), names.toSorted());
});
test('Node and Python: the project\'s own tools, on the changed files', () => {
  const dir = newRepo({ files: { 'web/package.json': '{"scripts":{"typecheck":"tsc","test":"vitest"},"devDependencies":{"vitest":"1","eslint":"9"}}', 'web/src/late.ts': 'x', 'web/src/list.ts': "import { late } from './late'", 'web/src/late.test.ts': "import './late'", 'web/src/list.test.ts': "import '@/list'", 'web/src/far.test.ts': "import './far'; // a late word",
    'web/e2e/late.spec.ts': 'x', 'pnpm-lock.yaml': '', 'api/pyproject.toml': '[tool.ruff]\n[tool.mypy]\n', 'api/late.py': 'x', 'api/tests/test_late.py': 'from late import x', 'api/tests/test_far.py': 'import far' } });
  assert.match(jobs(dir, 'web/src/late.ts').plan.missing[0], /packages of web\/ are not installed/);
  for (const b of ['vitest', 'eslint']) for (const end of ['', '.cmd']) write(dir, `web/node_modules/.bin/${b}${end}`, '');
  const web = jobs(dir, 'web/src/late.ts', 'web/e2e/late.spec.ts');
  assert.match(web.cmds.join('\n'), /eslint(\.cmd)? src\/late\.ts\npnpm run typecheck\n.*vitest(\.cmd)? run --reporter=verbose src\/late\.test\.ts src\/list\.test\.ts$/);
  assert.deepEqual(web.tests, ['web/src/late.test.ts', 'web/src/list.test.ts']); assert.deepEqual(web.plan.later, ['web/e2e/late.spec.ts']);
  const api = jobs(dir, 'api/late.py');
  assert.match(api.cmds.join('\n'), /-m ruff check late\.py\n.*-m mypy late\.py\n.*-m pytest -q -rfEs tests\/test_late\.py$/);
});
test('a change of saved data needs a real database', async () => {
  const dir = newRepo({ files: NODE });
  commit(dir, 'late.js', NODE['late.js'] + 'export const q = (db) => db.$queryRaw`x`;\n');
  await says(check(dir), /no test against a real database ran/);
});
test('a failed check names the failed tests, ten at most, and the setting that a skipped one needs', async () => {
  const dir = newRepo({ files: NODE }), red = Array.from({ length: 12 }, (_, i) => `test('case ${i + 1} instead of failing', () => assert.equal(late(11), 'no ${i + 1}'));\n`).join('');
  commit(dir, 'tests/late.test.js', `${LATE_TEST}test('it passes instead of failing', () => {});\n${red}test('on the database', { skip: !process.env.LATE_TEST_DB }, () => {});\n`);
  const out = await checked(dir, 1, /check: FAILED[^]*1 test\(s\) that cover the change were skipped:\n {4}on the database # SKIP\n {8}needs LATE_TEST_DB\. .* tests\(/);
  assert.match(out, / {4}case 1 instead of failing\n {8}expected 'no 1', received true\n[^]* {4}case 10 instead of failing\n {8}expected 'no 10', received true\n {4}and 2 more\n/); assert.doesNotMatch(out, /it passes|case 11/);
});
test('the failed tests in the output of each tool: the name, the file, and the first line of expected and received', () => {
  for (const [text, ...wanted] of [
    [' ✓ a.test.ts > fine 1ms\n × a.test.ts > late > the 11th 5ms\n\n⎯⎯ Failed Tests 1 ⎯⎯\n\n FAIL  a.test.ts > late > the 11th\nAssertionError: expected 3 to be 4 // Object.is equality\n\n- Expected\n+ Received\n\n- 4\n+ 3\n\n ❯ a.test.ts:5:10\n', 'a.test.ts > late > the 11th', 'a.test.ts', 'expected 4, received 3'],
    ['FAIL web/a.test.js\n  ● late › the 11th\n\n    expect(received).toBe(expected) // Object.is equality\n\n    Expected: 4\n    Received: 3\n', 'late › the 11th', 'web/a.test.js', 'expected 4, received 3'],
    ['  Passed A.Works [2 ms]\r\n  Failed A.LateTests.The11th(day: 11) [< 1 ms]\r\n  Error Message:\r\n   Assert.Equal() Failure: Values differ\r\nExpected: 4\r\nActual:   3\r\n  Stack Trace:\r\n     at A\r\n', 'A.LateTests.The11th(day: 11)', '', 'expected 4, received 3'],
    ['  Failed Late [1 s]\n  Error Message:\n   System.Exception : no table\n', 'Late', '', 'System.Exception : no table'],
    ['E       assert 3 == 4\n=== short test summary info ===\nFAILED tests/test_a.py::test_late - assert 3 == 4\n1 failed in 0.02s\n', 'tests/test_a.py > test_late', 'tests/test_a.py', 'assert 3 == 4'],
    ['--- FAIL: TestLate (0.00s)\n    late_test.go:9: got 3, want 4\nFAIL\n', 'TestLate', '', 'late_test.go:9: got 3, want 4'],
    ["---- late::the_11th stdout ----\nthread 'late' panicked at src/a.rs:5:9:\nassertion `left == right` failed\n  left: 3\n right: 4\n", 'late::the_11th', '', 'expected 4, received 3'],
  ]) assert.deepEqual(failuresOf(text).map((f) => [f.name, f.file, f.why]), [wanted], text);
});
test('a check that failed keeps what passed: the next one runs what failed and what changed since', async () => {
  const log = path.join(temp, 'ran'), ok = log + '-ok', count = (name) => `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(log)}, '${name} ');\n${LATE_TEST}`, ran = () => { const names = fs.readFileSync(log, 'utf8').trim().split(' ').sort(); fs.rmSync(log); return names; };
  const files = { 'b/tests/old.test.js': count('old') + "test('the 12th is late', () => assert.equal(late(12), 'yes'));\n", 'a/tests/late.test.js': count('a') + "test('late', () => {});\n" };
  for (const part of ['a', 'b']) for (const name of ['package.json', 'late.js']) files[`${part}/${name}`] = PROJECT[name];
  const dir = newRepo({ files }); commit(dir, 'b/tests/new.test.js', count('new') + `test('it is ready', () => assert.ok(fs.existsSync(${JSON.stringify(ok)})));\n`); for (const part of ['a', 'b']) commit(dir, part + '/late.js', LATE.replace('10', '9'));
  await checked(dir, 1, /it is ready[^]*1 test\(s\) are red before this change too[^\n]*: the 12th is late/); assert.deepEqual(ran(), ['a', 'new', 'old', 'old', 'old'], 'beside the others, alone, and on the code before');
  fs.writeFileSync(ok, ''); await checked(dir, 0, /check: passed.* 0 changed file\(s\) since the last check, where 1 test file\(s\) failed.* 1 test\(s\) ran[^]*red before this change too[^\n]*: the 12th is late/); assert.deepEqual(ran(), ['new']);
  commit(dir, 'b/tests/new.test.js', count('new') + "test('it is ready', () => assert.ok(0));\n"); commit(dir, 'a/tests/more.test.js', count('more')); await checked(dir, 1, /it is ready/); fs.rmSync(log);
  commit(dir, 'a/free.js', 'export const x = 1;\n'); await checked(dir, 1, /check: FAILED.* 1 changed file\(s\) since the last check, where 1 test[^]*it is ready/); assert.deepEqual(ran(), ['new']);
  commit(dir, 'a/tests/more.test.js', count('more') + "test('later', { skip: true }, () => {});\n"); await checked(dir, 1, /were skipped/); assert.ok(!readJson(checkFile(dir, treeOf(dir))).red);
});
test('a new picture that no code names is no change: a helper left it there', () => {
  const dir = newRepo({ files: { 'page.js': "show('logo.png');\n", 'old.png': 'a' } }); for (const name of ['try 1.png', 'logo.png', 'old.png', 'late.txt']) write(dir, name, 'b');
  assert.deepEqual(dirty(dir), [' M old.png', '?? late.txt', '?? logo.png']);
});
test('a test that hits its time limit runs once more, alone', async () => {
  const mark = path.join(temp, 'slow-list'), slow = (always) => `import fs from 'node:fs';\n${LATE_TEST}test('the list', { timeout: 1000 }, async () => { const first = !fs.existsSync(${JSON.stringify(mark)}); fs.writeFileSync(${JSON.stringify(mark)}, ''); if (first || ${always}) await new Promise((go) => setTimeout(go, 2500)); assert.ok(late(11)); });\n`;
  const dir = newRepo({ files: NODE }); write(dir, 'tests/slow.test.js', slow(false)); sh(dir, 'add', '.'); lateAfter(dir, 9);
  await checked(dir, 0, /check: passed[^]*1 test\(s\) failed beside the others and passed alone: the list/);
  commit(dir, 'tests/slow.test.js', slow(true)); await checked(dir, 1, /check: FAILED[^]*the list\n[^\n]*timed out/);
  // A red test in a file that the branch did not change gets the same second try, for whatever reason it fell.
  const seen = path.join(temp, 'dialog'), other = newRepo({ files: { ...NODE, 'tests/late.test.js': `import fs from 'node:fs';\n${LATE_TEST}test('the dialog', () => { const first = !fs.existsSync(${JSON.stringify(seen)}); fs.writeFileSync(${JSON.stringify(seen)}, ''); assert.ok(!first && late(12), 'no dialog'); });\n` } });
  lateAfter(other, 9); await checked(other, 0, /check: passed[^]*1 test\(s\) failed beside the others and passed alone: the dialog/); lateAfter(other, 20); await checked(other, 1, /the dialog/);
});
test('a test that was red in the same way before blocks nothing', async () => {
  const old = LATE_TEST + "test('the 12th is late', () => assert.equal(late(12), 'yes'));\n", dir = newRepo({ files: { ...NODE, 'tests/old.test.js': old } }), result = () => openPoints(dir).some((p) => p.id === 'check');
  lateAfter(dir, 9);
  await checked(dir, 0, /check: passed[^]*For the hand-over: 1 test\(s\) are red before this change too, in the same way on \w{8}: the 12th is late/); assert.equal(result(), false); assert.equal(sh(dir, 'worktree', 'list').split('\n').length, 1);
  lateAfter(dir, 11); const both = await checked(dir, 1, /check: FAILED[^]*test failed[^\n]*\n {4}[^\n]*the 11th is late\n[^]*1 test\(s\) are red before this change too[^\n]*: the 12th is late/); assert.equal(both.match(/the 12th is late/g).length, 1, both);
  commit(dir, 'late.js', NODE['late.js'].replace('return d > 10', "return 'no'"));
  await checked(dir, 1, /check: FAILED[^]*the 12th is late\n {8}expected 'yes', received 'no'/); assert.equal(result(), true, 'red in another way is a fault of this change');
  // A test may read what git ignores, so the copy of the base has it too: else it would be red there with the same words.
  const reads = "import fs from 'node:fs';\ntest('with its settings', () => assert.equal(fs.existsSync('.env.test') && fs.existsSync('data/x') && late(11), true));\n", ignores = newRepo({ files: { ...NODE, 'tests/old.test.js': old + reads, '.gitignore': '.env.test\nnode_modules/\ndata/\nLogs/\ngen/\n' } });
  for (const name of ['node_modules/x/index.js', 'Logs/a.js', 'data/x', 'gen/a.js', '.env.test']) write(ignores, name, 'A=1'); lateAfter(ignores, 9);
  await checked(ignores, 0, /1 test\(s\) are red before this change too[^\n]*: the 12th is late/); lateAfter(ignores, 11); await checked(ignores, 1, / {4}[^\n]*with its settings\n[^]*1 test\(s\) are red before this change too[^\n]*: the 12th is late/);
  assert.ok(fs.existsSync(path.join(ignores, 'data/x')), 'only its link goes'); write(ignores, 'data/a.js', '1'); await checked(ignores, 1, /the 12th is late[^]*nobody can say: it uses data\/, which git ignores/);
  const none = newRepo({ files: { ...PROJECT, 'tests/late.test.js': old } }); lateAfter(none, 9);
  await checked(none, 1, /no test that covers the change passed/);
  const lost = newRepo({ files: { ...NODE, 'tests/old.test.js': LATE_TEST + "test('the list', () => { late(1); throw new Error('connect ECONNREFUSED'); });\n" } }); lateAfter(lost, 9);
  await checked(lost, 1, /the list\n {8}'?connect ECONNREFUSED/);
});
test('a command that prints nothing is stopped with its children, one that prints goes on', async () => {
  const child = path.join(temp, 'child.txt'), script = path.join(temp, 'hang.mjs');
  fs.writeFileSync(script, `import { spawn } from 'node:child_process';\nconst c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);\nimport('node:fs').then((fs) => fs.writeFileSync(${JSON.stringify(child)}, String(c.pid)));\nsetInterval(() => {}, 1000);\n`);
  const silent = await runToLog(`node "${script}"`, { cwd: temp, log: path.join(temp, 'silent.log'), quiet: 0.03 });
  assert.ok(silent.hung && silent.code !== 0); assert.match(silent.text, /stopped, it printed nothing/);
  const gone = () => { try { process.kill(Number(fs.readFileSync(child, 'utf8')), 0); return false; } catch { return true; } };
  for (const end = Date.now() + 5000; !gone() && Date.now() < end; ) await new Promise((go) => setTimeout(go, 50));
  assert.ok(gone(), 'its child is gone too');
  const busy = await runToLog('node -e "let n = 0; const t = setInterval(() => { console.log(n); if (++n > 8) clearInterval(t); }, 400)"', { cwd: temp, log: path.join(temp, 'busy.log'), quiet: 0.03 });
  assert.ok(!busy.hung && busy.code === 0);
});

let count = 0;
const file = (text) => { const f = path.join(temp, `text${++count}.md`); fs.writeFileSync(f, text); return f; };
/** A plan in its form, in both languages. The words are short; the signs say what each line is. */
const EXAMPLES = '| E1 | 9 | 0 |\n| E2 | 10 | 1 |\n', codeOf = (why, more = '') => `   \`a.js:1\`\n   \`\`\`js\n   one // ${why}\n${more}   \`\`\`\n`;
const PLAN = `
## 1. The problem
[TICKET-7](https://example.com/TICKET-7)
| Side | back-end: the rule. The page stays |

The reader extends a loan on day 11, and the page lets it through.
**Same cause elsewhere:** the list of the teacher, in this task.

| Day 11 | The page | Saved |
|---|---|---|
| Extend | ✘ \`new\` (too late) | A · ✘ B |
| After it | ✔ refused | A |

✘ The server compares with the wrong day.

## 2. The way of the request in the code
1. **The page** sends day 11.
${codeOf('it asks')}2. ✘ **The service** compares 11 with 12.

${codeOf('The fault: the days meet')}3. **The database** keeps a new date.

## 3. The solution
**Why it went wrong:** wrong day.
**How it is solved:** right day.

\`a.js:1\`
\`\`\`js
- one // it was day 12
+ if (day > 10) { // day 11 is after 10, so it is late
\`\`\`
| | |
|---|---|
| Why not in the page? | One place |
| Price | none |
| What stays | the text |

### Technical decisions
| What we use | Instead of | Why | The rule |
|---|---|---|---|
| one rule | two rules | they differ later | one rule, one place |

## 4. Your decision
### Q1 Is day 10 still allowed?
- ★ Yes, the ticket says so.
- ✔ The reader gets a new date on day 10.
- ✘ The reader sees a refusal on day 10.
- § nothing says it

## 5. Apply it yourself
1. **Compare with the 10th** under the line that is there.
${codeOf('the old day', '   + two // the 10th\n')}   ✔ a refusal

## 6. What to remember
1. One rule.
2. One place.
3. One test.

## 7. What Sanad checks
### Examples
| | Case | Result |
|---|---|---|
${EXAMPLES}`;
const PLAN_AR = `
## 1. المشكلة
No link: طلب في المحادثة
| الجهة | فرونت اند وباك اند: الصفحة والقاعدة |

القارئ يمدد الإعارة في يوم 11، والصفحة تقبل ذلك.
**نفس السبب في مكان ثاني:** لا يوجد، وبحثنا في كل الصفحات.

| يوم 11 | الصفحة |
|---|---|
| القارئ يضغط تمديد | ✘ موعد جديد |
| بعد الحل | ✔ رفض |

✘ المقارنة بيوم خاطئ.

## 2. رحلة الطلب في الكود
1. ✘ **الخادم** يقارن اليوم بالعدد 12.
${codeOf('الخطأ: يقارن بيوم 12')}2. **قاعدة البيانات** تحفظ الموعد.

## 3. الحل
**ليش صار:** المقارنة بيوم خاطئ.
**كيف انحل:** باليوم الصحيح.

\`a.js:1\`
\`\`\`js
+ if (day > 10) { // يوم 11 بعد يوم 10، فهو متأخر
\`\`\`
| ليش مو هناك؟ | مكان واحد |
|---|---|
| ثمن الحل | لا شيء |
| ما الذي يبقى؟ | نص الصفحة |

لا قرار: سطر واحد يتغير

## 5. طبّقها بنفسك
1. **قارن بيوم 10** تحت السطر الموجود.
${codeOf('اليوم القديم', '   + two // يوم 10\n')}   ✔ رفض الطلب

## 6. الخلاصة
1. قاعدة.
2. مكان.
3. اختبار.

## 7. فحص سند
### التجارب
| | الحالة | النتيجة |
|---|---|---|
${EXAMPLES}`;
const planOf = (text, plan = PLAN) => file(text + '\n' + plan);
const pageIn = (dir) => fs.readFileSync(path.join(stateDir(dir), 'review-fix_a', 'plan.html'), 'utf8').replace(fs.readFileSync(new URL('../look.html', import.meta.url), 'utf8'), ''), keptPage = async (text, dir = newRepo()) => { await says(review(dir, 'plan', file(text)), /Kept: /, 0); return pageIn(dir); };
const review = (dir, ...args) => run('scripts/review.mjs', args, { cwd: dir });
const briefOf = (r) => fs.readFileSync(/Read the brief (\S+)/.exec(r.out)[1], 'utf8');
/** One command of review, and what it must say. */
const reviewed = (dir, wanted, ...args) => says(review(dir, ...args), wanted);
/** The line without which the report on reviewer two's job is sent back. */
const CHECKED = 'Check | who is late | late.js:3 | nobody\n';
/** A Small task that was read once, without a fault: one reviewer has both jobs. */
const readOnce = async (dir) => {
  await review(dir, 'plan', planOf('x')); const r = await review(dir, 'brief', '--small'); await reviewed(dir, /names nothing that decides/, 'add', 'one', file('No faults')); await review(dir, 'add', 'one', file(CHECKED + 'No faults'));
  assert.doesNotMatch(r.out, /reviewer-two/); assert.match(briefOf(r), /only reviewer[^]*What breaks it\?/);
};
const open = (dir) => openPoints(dir).filter((p) => !['check', 'done', 'one'].includes(p.id)).map((p) => p.what);
test('the plan is also one page: safe, whole without the internet, and right for Arabic words', async () => {
  const dir = newRepo(); write(temp, 'shot (1).png', 'picture');
  await reviewed(dir, /not in the page: https:\/\/example\.com\/x\.png[^]*Kept: /, 'plan', planOf(`# Late & <b>
A deadline (موعد 5) is **ours**.
1. Page
2. Service \`a|<i>\`
   - deeper

| what | why |
|---|:-:|
| \`a|b\` | c \\| d |
| عمود | x |
| \`src/pages/loans/late/Page.tsx:7\` | \`src/a.ts\` |

[TICKET-7](https://example.com/TICKET-7) \`src/pages/loans/late/Page.tsx\`
![Before and after](shot (1).png)
![far](https://example.com/x.png) [bad](javascript:x) 2 * 3!
\`\`\`
# <script>
\`\`\``));
  const html = pageIn(dir).replaceAll(' dir="ltr"', '');
  for (const part of ['<h1>Late &#38; &#60;b&#62;</h1>', '(<bdi>موعد 5</bdi>) is <strong>ours</strong>', '<ol start="1"><li>Page</li><li>Service <code>a|&#60;i&#62;</code><ul><li>deeper</li></ul></li></ol>','<td><code>a|b</code></td><td>c | d</td>',
    '<td dir="rtl">', `src="data:image/png;base64,${Buffer.from('picture').toString('base64')}"`, '[bad](javascript:x) 2 * 3!</p>', '# &#60;script&#62;', 'light dark',
    '<td><code>Page.tsx:7</code><br><small>src/pages/loans/late/</small></td><td><code>src/a.ts</code></td>', '<a href="https://example.com/TICKET-7">TICKET-7</a> <code>src/pages/loans/late/Page.tsx</code>', '<label><input type="checkbox"><img ']) assert.ok(html.includes(part), part + '\n' + html);
  assert.doesNotMatch(html, /<script|src="(?!data:)|href="(?!https:)|url\((?!data:)|{font:/);
  assert.match(html, /body \{[^}]*overflow-wrap: break-word/, 'a word breaks only when it fits on no line');
});
test('an Arabic page goes from right to left, and its code, JSON and numbers stay as they are', async () => {
  const html = await keptPage(`# تمديد الإعارة
2. نقطة الاتصال (endpoint): \`POST /api/loans\`
   - **جديد:** \`Rule.ts\`
   - \`Page.tsx\`

| القيمة | API النتيجة |
|---|---|
| 14 | مقبول |

\`\`\`json
// الطلب كما يصل
{ "names": ["علي", "سعد"] }
\`\`\`
` + PLAN_AR);
  for (const part of ['<html dir="rtl">', '<li dir="rtl">نقطة الاتصال (<bdi dir="ltr">endpoint</bdi>): <code>POST /api/loans</code><ul>', '<li><code>Page.tsx</code></li>', '<td>14</td>',
    '<pre dir="ltr">// <bdi>الطلب كما يصل</bdi>\n{ &#34;names&#34;: [&#34;<bdi>علي</bdi>&#34;, &#34;<bdi>سعد</bdi>&#34;] }</pre>']) assert.ok(html.includes(part), part + '\n' + html);
});
test('review tech keeps only decisions, each whole and short, and files that exist', async () => {
  const dir = newRepo({ files: { 'api/Late.cs': 'x', 'web/Loans.tsx': 'x' }, commit: true }), side = (name, f) => `## ${name}\n\n| القرار | نستخدم | بدل | ليش |\n|---|---|---|---|\n| القراءة | MySQL مباشرة | Redis | تتغير كل دقيقة |\n\n| | |\n|---|---|\n| \`${f}\` | يحسب اليوم |\n\n`;
  const plan = `# خطة تقنية \`TICKET-7\`\n\n\`GET /api/loans\`\n\n| الفرونت يرسل | الباك يرجّع |\n|---|---|\n| \`day\` | \`late\` |\n\n${side('باك اند', 'Late.cs')}${side('فرونت اند', 'Loans.tsx')}`;
  await reviewed(dir, /^# خطة تقنية[^]*## باك اند[^]*Nothing is invented/, 'tech');
  const html = fs.readFileSync(new URL(/file:\S+tech\.html/.exec(await says(review(dir, 'tech', file(plan)), /^Kept: /, 0))[0]), 'utf8');
  assert.match(html, /<title>خطة تقنية TICKET-7<\/title>[^]*<h2><span class="side back">باك اند<\/span><\/h2>[^]*<b class="good"[^>]*>[^\n]*MySQL[^\n]*<b[^>]*>Redis/);
  for (const [from, to, wanted] of [['`Late.cs`', '`Lost.cs`', /باك اند: the project has no Lost\.cs/], ['`GET /api/loans`', 'a request', /no request between them/], ['Redis', '', /its decisions[^\n]*Not so: القراءة/], ['Redis', 'x'.repeat(41), /its decisions/], ['اليوم', 'http://localhost:3000', /local address/]]) { assert.ok(plan.includes(from), from); await says(review(dir, 'tech', file(plan.replace(from, to))), wanted, 2); }
  await says(review(dir, 'tech', file(plan.replace('`Late.cs` | ', '`Lost.cs` | جديد: '))), /^Kept/, 0);
});
test('review plan names all that the form lacks', async () => {
  const less = [['| Side | back', '| Sid | back'], ['**Same cause', '**Cause'], ['[TICKET-7](https://example.com/TICKET-7)', 'TICKET-7'], ['| ✔ refused', '| refused'], ['2. ✘ **The', '2. **The'], ['1. **The page** sends', '1. The page sends'], ['\n✘ The server compares with', '\nThe server compares with'], [' // day 11 is after 10, so it is late', ' // x'],
    ['| Price | none |\n', ''], ['- ✔ The reader gets a new date on day 10.\n', ''], ['- § nothing says it\n', '- § \n'], ['   ✔ a', '   a'], ['3. One test.\n', ''], ['   one // the', '   two // the'], ['- one //', '- six //']];
  const text = less.reduce((plan, [from, to]) => { assert.ok(plan.includes(from), from); return plan.replace(from, to); }, PLAN), dir = newRepo(), out = await says(review(dir, 'plan', file(text)), /the plan is not kept:/, 2);
  for (const part of ['1 lacks the link', '1 lacks the row | Side', '1 lacks the line **Same cause elsewhere:**', '1 lacks the small example', '1 lacks the cause', '2 lacks at stop 1 its **name**', '2 lacks its form', '1 line(s) of code end without an explanation', 'a.js:1 does not have this code, copy it as it is: two', 'is: six',
    '3 lacks the table of answers', '4 lacks below "Q1 Is day 10 still allowed?" the line ✔, §', '5 lacks its form', '6 lacks its form']) assert.ok(out.includes(part), part + '\n' + out);
  assert.equal(out.trim().split('\n').length, 15, out); assert.ok(!fs.existsSync(gateFile(dir)));
  await says(review(dir, 'plan', file('# Late\n' + EXAMPLES)), /not kept:\n- it has no part 1, 2, 3, 5, 6, 7\.[^\n]*\n$/, 2);
  await says(review(dir, 'plan', file(PLAN_AR.replace('// يوم 11 بعد يوم 10، فهو متأخر', '// day 11 is late'))), /without an explanation[^\n]*First: \+ if \(day > 10\)/, 2); await says(review(dir, 'plan', file(PLAN_AR.replace('يوم 11 بعد', 'day بعد'))), /sentences: day\./, 2);
  await reviewed(dir, /Kept/, 'plan', planOf('x', PLAN.replaceAll('`a.js:1', '`api: b.cs:1')));
});
test('a reader reads the first plan once, and what it misses goes into the plan', async () => {
  const dir = newRepo({ files: NODE, commit: true }), plan = PLAN + '\n', read = (...more) => review(dir, 'read', file([...'1234567'].map((n) => n + ' | an answer').concat(more).join('\n')));
  const first = await reviewed(dir, /hears nothing of it yet, no question either: first Start the helper sanad:reader[^]*show$/m, 'plan', file(plan)); assert.doesNotMatch(first + (await reviewed(dir, /no reader/, 'show')), /file:/);
  await says(review(dir, 'read', file('1 | yes\n2 |')), /question 2, 3, 4, 5, 6, 7 has no answer/, 2);
  await says(read('4 | missing: why was it 12?', 'word | cache | part 1'), /Kept/, 0);
  assert.doesNotMatch(await reviewed(dir, /could not answer all[^]*- 4 \| missing: why was it 12\?\n- word \| cache/, 'show'), /file:/);
  await says(review(dir, 'plan', file(plan)), /nothing changed, and the reader could not answer: 4/, 2);
  await reviewed(dir, /Its page: file:\S+plan\.html\nNow end[^\n]*as soon as/, 'plan', file(plan + 'It was 12 by mistake.')); writeJson(openedFile(dir), { tree: treeOf(dir), links: ['L'] }); await reviewed(dir, /first\*\*: L, the login/, 'show'); const { planned } = readJson(gateFile(dir));
  await reviewed(dir, /Its page: file:\S+\n$/, 'plan', file(plan + 'As they said.')); assert.equal(readJson(gateFile(dir)).planned, planned);
});
test('a result that only a programmer reads is sent back, and the form has Arabic words', async () => {
  const dir = newRepo(), rows = (...results) => PLAN_AR.replace(EXAMPLES, results.map((r, i) => `| E${i + 1} | البريد null | ${r} |\n`).join(''));
  await says(review(dir, 'plan', file('# التأخر\n' + rows('200 وnull', '`200` and `null`', 'None', '[]', 'النموذج فارغ (200، null)', '115.00', '0', 'OK'))), /not kept:\n- E1, E2, E3, E4: the result says only what the code answers\.[^\n]*\n$/, 2);
  const split = '\nيصل مع Part 2، والملف `Part 2.md`.\n\n| الجزء | ماذا |\n|---|---|\n| Part 1 | الجدول |\n\n```json\n{ "a": "Part 3" }\n```\n\n## 7. ';
  const page = (plan) => keptPage(plan, dir), ar = await page('# التأخر\n' + rows('النموذج فارغ').replace('\n## 7. ', split));
  for (const part of ['<p dir="rtl">بلا رابط: طلب في المحادثة</p>', 'يصل مع الجزء 2، والملف <code>Part 2.md</code>', '<td dir="rtl">الجزء 1</td>', 'Part 3']) assert.ok(ar.includes(part), part + '\n' + ar);
  assert.doesNotMatch(ar, /No link/); assert.equal(readJson(gateFile(dir)).parts, 1, 'the plan itself keeps the words of the form');
  assert.match(await page('# Late\n' + PLAN.replace(/\[TICKET-7.*/, 'No link: a chat on Part 1')), /No link: a chat on Part 1/);
});
test('a Latin word or a date turns nothing around it in an Arabic line', async () => {
  const lines = ['يرى {QA-02} مرتين: آخر الصفحة 1 وأول 2.', 'لغة {C#} مع {.NET 8}، و({30s}) هنا', 'في {2026-12-27} صار {90%} والفرق {-5} من 8.5', 'نسخة {API (v2)} من **{Release 5}** في [{A B}](https://x.com) الآن فقط']; // { } stands alone
  const text = [...lines, '| أ | ب |\n|---|---|\n| x | QA-02 في 2 |', '## 5. طبّقها'].join('\n\n').replace(/[{}]/g, ''), page = (await keptPage('# التأخر\n' + PLAN_AR.replace('## 5. طبّقها', text))).replace(/<bdi dir="ltr">(.*?)<\/bdi>/g, '{$1}');
  for (const part of [...lines.slice(0, 3), 'من <strong>{Release 5}</strong> في <a href="https://x.com">{A B}</a>', '{API (v2)}', '<td>{QA-02} في 2</td>']) assert.ok(page.includes(part), part + '\n' + page);
});
test('the page and its parts', async () => {
  const [en, ar] = await Promise.all([keptPage('# Late\n' + PLAN), keptPage('# التأخر\n' + PLAN_AR)]), [open, ...folded] = en.split('<details'); assert.equal(folded.length, 1);
  for (const part of ['<section class="p1"><h2 dir="ltr">1. The problem</h2><p class="lead" dir="ltr">', '<td><b class="bad"><code>new</code></b><i>(too late)</i></td><td><b dir="ltr">A</b><b class="bad" dir="ltr">B</b></td>', '<td><b class="good" dir="ltr">refused</b></td>', '<strong>The cause:</strong> The server',
    '<li class="bad"><h3 dir="ltr">The service</h3><p dir="ltr">compares 11 with 12.</p><div class="lines"><header dir="ltr"><code>a.js:1</code></header><div class="bad"><span dir="ltr">The fault: the days meet</span><code dir="ltr">one</code></div></div></li>', '<div class="bad"><span dir="ltr">it was day 12<', '<div class="good"><span dir="ltr">day 11 is after 10, so it is late</span><code dir="ltr"><i class="k">if</i> <i class="b0">(</i>day &#62; <i class="n">10</i><i class="b0">)</i> <i class="b0">{</i></code>',
    '<section class="ask"><h2 dir="ltr">4.', '<strong>My advice:</strong> Yes', '<strong>If yes:</strong> The', '<strong>If no:</strong> The', '<strong>Where it is said:</strong> nothing', '<div class="good"><span dir="ltr">the 10th</span>', '<strong>You should see:</strong> a refusal', 'class="p6"']) assert.ok(open.includes(part), part + '\n' + open);
  assert.doesNotMatch(open, /[★✔§✘]/); assert.ok(folded[0].startsWith(' class="check"><summary><h2 dir="ltr">What Sanad checks</h2><span>Examples: 2. You can skip this.</span></summary>'), folded[0]); assert.ok(folded[0].includes('<tr class="try "><td>E1</td>'), folded[0]);
  const q = '\n## 4. قرارك\n### Q1 هل يوم 10 مسموح؟\n- **★ نعم** قول المهمة.\n✔ إن قلت نعم: موعد جديد.\n- ✘ رفض.\n- § `docs/rules.md:4`\n\n## 5. ', asked = await keptPage('# التأخر\n' + PLAN_AR.replace('No link: طلب في المحادثة', '[LIB-7 Extend a loan](https://example.com/LIB-7)').replace('فرونت اند وباك اند: الصفحة والقاعدة', 'فرونت اند: الصفحة. باك اند: القاعدة').replace('\n## 5. ', q));
  for (const part of ['<bdi>فرونت اند</bdi></b> الصفحة.', '<b class="side back"><bdi>باك اند</bdi></b> القاعدة</p><section', '<strong>السبب:</strong>', '<strong>رأيي:</strong> نعم قول المهمة', '<li class="yes" dir="rtl"><strong>إذا نعم:</strong> موعد', 'إذا لا:<', '<code>docs/rules.md:4</code>', '<p><bdi><a href="https://example.com/LIB-7">LIB-7 Extend a loan</a></bdi></p>', '<span>التجارب: 2. تقدر تتخطاها.</span>']) assert.ok(asked.includes(part), part + '\n' + asked);
  assert.ok(ar.includes('<span dir="rtl">يوم 11 بعد يوم 10، فهو متأخر</span><code dir="ltr"><i'), ar);
  assert.match(en, /<\/h1><p>.*TICKET-7<\/a><\/bdi><\/p><p dir="ltr"><b class="side back">Back-end<\/b> the rule\. The page stays<\/p><section/); assert.match(ar, /<\/h1><p dir="rtl"><b class="side front"><bdi>فرونت اند<\/bdi><\/b><b class="side back"><bdi>باك اند<\/bdi><\/b> الصفحة والقاعدة<\/p><section/);
  assert.doesNotMatch(en + ar, /<script|onclick/);
});
test('review: two readers, every note answered, and the second read closes them', async () => {
  const dir = newRepo({ files: NODE });
  lateAfter(dir, 9);
  await reviewed(dir, /keep the plan first/, 'brief');
  await says(review(dir, 'plan', file('## 1. Open http://localhost:3000')), /not kept:\n- it holds a local address[^]*no number\. Begin each row[^]*E1[^]*no part 2, 3, 5, 6, 7\./, 2);
  const kept = await review(dir, 'plan', planOf('Late after the 10th'), file('TICKET-7, word for word')); assert.equal(kept.code, 0, kept.out);
  assert.doesNotMatch(pageIn(dir), /word for word/, 'the page does not repeat the ticket');
  let r = await review(dir, 'brief');
  assert.match(r.out, /sanad:reviewer-one[^]*sanad:reviewer-two/);
  assert.match(briefOf(r), /Commit \w{40}[^]*The tests come in a later commit[^]*That they are not here yet is no note[^]*TICKET-7[^]*return d > 9/);
  assert.deepEqual(open(dir), ['no report yet from reviewer one and reviewer two']);
  assert.equal((await review(dir, 'add', 'one', file('I like it.'))).code, 2, 'no report without a fault line or "No faults"');
  await reviewed(dir, /reviewer one names no file it opened/, 'add', 'one', file('No faults'));
  const faults = '- `Bug | late.js:3 | the 10th | late`\n- Small | late.js:1 | null | false\nOutside | other.js:1 | x | an old fault';
  await says(review(dir, 'add', 'two', file(faults)), /reviewer two names nothing that decides \(`Check \|[^]*The whole report is needed again/, 2);
  assert.deepEqual(open(dir), ['no report yet from reviewer two'], 'nothing of it is taken');
  r = await review(dir, 'add', 'two', file(`- \`${CHECKED.trim()}\`\n- Check | the last day | missing | the 10th\n${faults}`));
  assert.match(r.out, /reviewer two: 2 new note\(s\)[^]*do not fix it, tell the developer:\n- Outside \| other\.js:1/i);
  assert.deepEqual(open(dir), ['note 1 is open: Bug | late.js:3 | the 10th | late'], 'a Small or Outside note never blocks');
  await reviewed(dir, /answer first: note 1/, 'brief', '--again');
  commit(dir, 'late.js', NODE['late.js']); commit(dir, 'tests/new.test.js', LATE_TEST);
  await review(dir, 'answer', '1', 'fixed'); await review(dir, 'answer', '2', 'refused', 'late.js:2 null means no deadline');
  assert.ok(open(dir).includes('the code changed after the last read'));
  r = await review(dir, 'brief', '--again');
  assert.match(briefOf(r), /second and last read[^]*refused: late\.js:2 null means no deadline[^]*All tests of this branch: `git diff \w+ \w+ -- tests\/new\.test\.js`[^]*TICKET-7, word for word[^]*return d > 10/);
  await reviewed(dir, /says nothing about note 2/, 'add', 'again', file('Closed 1'));
  assert.doesNotMatch((await review(dir, 'add', 'again', file('`Read | late.js`\nClosed 1\nOpen 2 | the page shows null'))).out, /names no file/);
  assert.deepEqual(open(dir), []); await says(check(dir), /Only the hand-over is left/, 0);
  sh(dir, 'reset', '-q', '--soft', 'main'); sh(dir, 'commit', '-q', '--allow-empty', '-m', 'one commit');
  assert.deepEqual(open(dir), [], 'one commit instead of three is the same code, so the read still counts');
  await reviewed(dir, /no third round/, 'brief', '--again');
  // On GitHub a colleague asks for a change, and others changed the shared branch: one read of what is new, and no more.
  sh(dir, 'push', '-q', 'origin', 'fix/a'); sh(dir, 'switch', '-q', 'main'); commit(dir, 'other.js', 'export const other = 2;\n'); sh(dir, 'push', '-q', 'origin', 'main'); sh(dir, 'switch', '-q', 'fix/a'); sh(dir, 'merge', '-q', '--no-edit', 'main'); commit(dir, 'late.js', NODE['late.js'] + '// as asked\n');
  r = await review(dir, 'brief', '--again'); assert.match(briefOf(r), /only this change is new[^]*\+\/\/ as asked/); assert.doesNotMatch(briefOf(r).split('## The change')[1], /other = 2/);
  await review(dir, 'add', 'again', file('Read | late.js\nNo faults')); assert.equal(unreadChange(dir), ''); await reviewed(dir, /no third round/, 'brief', '--again');
  await reviewed(dir, /The examples are new/, 'plan', planOf('The 10th', PLAN.replace('| E1 |', '| E3 | x | late |\n| E1 |')));
  assert.match(open(dir)[0], /the task grew/); lateAfter(dir, 12); r = await review(dir, 'brief'); assert.match(briefOf(r), /The task grew[^]*\n-[^\n]*> 10[^]*\n\+[^\n]*> 12/);
});
test('a new first read of a branch leaves no brief and no report of the earlier one, and keeps the plan and files that are not ours', async () => {
  const dir = newRepo({ files: NODE, commit: true }); await review(dir, 'plan', planOf('The 10th'), file('TICKET-7')); await review(dir, 'brief');
  const folder = path.join(stateDir(dir), 'review-fix_a'), all = () => fs.readdirSync(folder).sort();
  write(folder, 'mine.md', 'x'); await review(dir, 'add', 'two', file('No faults')); // sent back, so the read is not begun
  assert.deepEqual(all(), ['brief-one.md', 'brief-two.md', 'gate.json', 'mine.md', 'plan.html', 'plan.md', 'report-two.md', 'ticket.md']);
  await review(dir, 'brief', '--small');
  assert.deepEqual(all(), ['brief-one.md', 'gate.json', 'mine.md', 'plan.html', 'plan.md', 'ticket.md']);
});
test('a refusal needs the file and the line that prove it, and a question of a reviewer is shown and stops nothing', async () => {
  const dir = newRepo({ files: NODE, commit: true }); await review(dir, 'plan', planOf('x')); await review(dir, 'brief', '--small');
  const { out } = await review(dir, 'add', 'one', file(CHECKED + 'Read | late.js\nBug | late.js:3 | the 10th | late\n- `Ask | late.js:3 | Does the other app send UTC? | a day too late`'));
  assert.match(out, /1 new note[^]*Questions for the developer\. They stop nothing:\n- Ask \| late\.js:3 \| Does the other app send UTC\?/); assert.doesNotMatch(out, /Do not fix it/);
  assert.deepEqual(open(dir), ['note 1 is open: Bug | late.js:3 | the 10th | late']);
  for (const why of ['', 'it works anyway', 'late.js says so', 'it works at localhost:3000', 'gone.js:3 says so', 'too-late.js:3 says so'])
    await says(review(dir, 'answer', '1', 'refused', why), /the proof is missing: name the line[^]*<file>:<line>/, 2);
  assert.doesNotMatch((await review(dir, 'show')).out, /answered/);
  for (const why of ['the rule (late.js:3) says after the 10th', 'plan.md:1 allows it', 'ticket.md:2 asks for it']) await says(review(dir, 'answer', '1', 'refused', why), /note 1: refused: .*The second read decides/, 0);
});
test('a Small task has one reviewer; a Bug of the second read blocks until it is fixed, and the question then names the fix that nobody read', async () => {
  const dir = newRepo({ files: NODE, commit: true }); await readOnce(dir);
  commit(dir, 'tests/late.test.js', NODE['tests/late.test.js'] + '\n');
  await review(dir, 'brief', '--again'); await review(dir, 'add', 'again', file('Bug | late.js:3 | the 10th | not late\nSmall | late.js:1 | a | b'));
  assert.deepEqual(open(dir), ['note 1 is open: Bug | late.js:3 | the 10th | not late']);
  await review(dir, 'answer', '1', 'fixed');
  assert.equal(open(dir).length, 1, 'the word "fixed" without a change is no fix');
  commit(dir, 'late.js', NODE['late.js'].replace('>', '>='));
  assert.deepEqual(open(dir), []);
  assert.equal(openPoints(dir)[0].id, 'check', 'the check runs again');
  const other = newRepo({ files: NODE, commit: true });
  await readOnce(other); await review(other, 'brief', '--again'); await review(other, 'add', 'again', file('No faults'));
  assert.deepEqual(open(other), []); assert.equal(unreadChange(other), '');
  lateAfter(other, 9);
  assert.deepEqual(open(other), [], 'no words are needed for a change after the second read');
  assert.equal(unreadChange(other), 'Changed after the second read, and nobody read it: late.js.');
});
test('each brief names the guides and, for each new or much changed file, the files to compare it with', async () => {
  // "proof": the tests
  const under = (folder, names) => names.split(' ').map((name) => folder + name), app = (n) => under('b/app/', n), proof = (n) => under('b/proof/', n);
  const names = ['CONTRIBUTING.md', 'web/AGENTS.md', ...app('AGENTS.md loans/loans.service.js loans/loans.route.js users/users.service.js lib/helpers.js loans/late.js'),
    ...proof('api/loans.test.js api/users.test.js web/page.test.js web/menu.test.js fixtures/db.js setup.js api/walrus.js web/walrus.js jobs/walrus.js api/twice.js web/twice.js'),
    ...[...'123456789'].map((n) => `b/proof/jobs/${n}.test.js`), ...['x', 'y', 'z'].flatMap((d) => under(`far/${d}/`, '1 2 3 4 5 6 7 8 9 10 11'))];
  const dir = newRepo({ files: { ...Object.fromEntries(names.map((name) => [name, 'one\n'])), 'b/proof/api/books/walrus.js': '' } });
  for (const name of [...app('fines/fines.service.js loans/loans.route.js fines/guide.md'), ...proof('api/fines.test.js api/books/books.test.js'), 'far/new']) write(dir, name, 'new\n');
  write(dir, 'b/app/loans/late.js', 'new\n'.repeat(40));
  sh(dir, 'add', '.'); sh(dir, 'commit', '-qm', 'fines'); await review(dir, 'plan', planOf('x'));
  const part = /## How this project does it: `git show \w+:<file>`\n\n([^]*?)\n\n/.exec(briefOf(await review(dir, 'brief')))[1].split('\n');
  assert.equal(part.pop().split(', ').length, 10);
  const line = (a, b) => `- ${a.join(', ')}: like ${b.join(', ')}`;
  assert.deepEqual(part, ['- Guides: CONTRIBUTING.md, b/app/AGENTS.md',
    line(app('fines/fines.service.js'), app('loans/loans.service.js users/users.service.js lib/helpers.js')),
    line(app('loans/late.js'), app('loans/loans.route.js loans/loans.service.js lib/helpers.js')),
    line(proof('api/books/books.test.js api/fines.test.js'), proof('api/loans.test.js api/users.test.js api/walrus.js setup.js fixtures/db.js'))]);
});
test('a pull request that exists: both briefs hold its ticket and its commit, and the branch and the files here stay as they were', async () => {
  const dir = newRepo({ files: NODE });
  lateAfter(dir, 9); const head = sh(dir, 'rev-parse', 'HEAD');
  sh(dir, 'push', '-q', 'origin', 'HEAD:refs/pull/7/head'); sh(dir, 'switch', '-q', '-C', 'fix/a', 'main');
  write(temp, 'gh.mjs', `import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const real = child.spawnSync, stdout = JSON.stringify({ title: 'TICKET-7', body: 'The words of the author', baseRefName: process.env.PR_BASE, headRefOid: '${head}' });
child.spawnSync = (name, ...more) => (name === 'gh' ? { status: 0, stdout } : real(name, ...more));
syncBuiltinESMExports();`);
  const env = { PR_BASE: 'main', NODE_OPTIONS: '--import=' + pathToFileURL(path.join(temp, 'gh.mjs')) };
  const briefs = async (wanted, ...ticket) => {
    const { out } = await run('scripts/review.mjs', ['brief', '--pr', '7', ...ticket], { cwd: dir, env }), found = [...out.matchAll(/Read the brief (\S+)/g)];
    assert.equal(found.length, 2, out);
    for (const [, name] of found) for (const part of ['Commit ' + head, 'The words of the author', 'return d > 9', ...wanted]) assert.ok(fs.readFileSync(name, 'utf8').includes(part), part);
    return fs.readFileSync(found[0][1], 'utf8');
  };
  write(dir, 'late.js', 'mine\n'); write(dir, 'new.txt', 'mine\n');
  const mine = () => [sh(dir, 'branch', '-v'), sh(dir, 'status', '--porcelain'), sh(dir, 'diff')], before = mine();
  await briefs(['The 10th is late', `git show ${head}:<file>`, `git grep <text> ${head}`], file('The 10th is late'));
  assert.deepEqual(mine(), before);
  await review(dir, 'add', 'one', file('No faults'), '--pr', '7');
  const kept = () => fs.readdirSync(path.join(stateDir(dir), 'review-pr-7')).sort();
  assert.deepEqual(kept(), ['brief-one.md', 'brief-two.md', 'report-one.md', 'ticket.md']);
  assert.doesNotMatch(await briefs(['## No ticket', 'so nothing is approved', 'Its text is a claim', '## How this project does it']), /moved on/);
  assert.deepEqual(kept(), ['brief-one.md', 'brief-two.md'], 'a new first read leaves no report and no ticket of the earlier one');
  env.PR_BASE = 'feature'; sh(dir, 'push', '-q', 'origin', 'main:feature');
  const other = newRepo({ files: NODE }); sh(other, 'remote', 'set-url', 'origin', sh(dir, 'remote', 'get-url', 'origin'));
  sh(other, 'fetch', '-q', 'origin'); sh(other, 'switch', '-q', '-C', 'main', 'origin/main'); commit(other, 'newer.js', "import './late.js';\n"); sh(other, 'push', '-q', 'origin', 'main');
  const text = await briefs(['`origin/main` is 1 commit(s) ahead']), tree = /git show (\w+):<file>` and/.exec(text)[1];
  assert.doesNotMatch(text, /origin\/feature/); assert.deepEqual(mine(), before);
  assert.match(sh(dir, 'show', tree + ':late.js'), /d > 9/); assert.match(sh(dir, 'show', tree + ':newer.js'), /late\.js/);
  const comments = file('The null check: done, late.js:2'), page = (wanted, code) => says(review(dir, 'done', '--pr', '7', comments), wanted, code);
  await review(dir, 'add', 'one', file('Bug | late.js:3 | the 10th | late\nSmall | late.js:1 | a | b'), '--pr', '7');
  await page(/both reports come first/, 2);
  await review(dir, 'add', 'two', file(CHECKED + 'Bug | late.js:2 | null | false\nAsk | late.js:3 | UTC? | a day too late'), '--pr', '7');
  assert.doesNotMatch(await reviewed(dir, /Nobody reads this one again/, 'answer', '1', 'refused', 'late.js:3 is what\nthe ticket asks', '--pr', '7'), /second read/);
  const html = fs.readFileSync(new URL(/file:\S+/.exec(await page(/^Do not merge yet: note 3\n1 small note\(s\).* file:/, 0))[0]), 'utf8').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  for (const part of ['1 refused: late.js:3 is what the ticket asks Bug late.js:3 the 10th late', '2 stands Small late.js:1 a b', '3 stands Bug late.js:2 null false', 'Ask late.js:3 UTC? a day too late', 'The null check: done, late.js:2', 'Check who is late late.js:3 nobody']) assert.ok(html.includes(part), part + '\n' + html);
  await review(dir, 'answer', '3', 'refused', 'late.js:2 x', '--pr', '7'); await page(/^Merge\n1 small/, 0);
});
test('the gate at the end names all that is missing at once; a whole part passes, stands above the plan, and only then the push is free', async () => {
  const dir = newRepo({ files: NODE, commit: true }), push = async (kind, wanted, talk = []) => { const r = await guard('git push -u origin fix/a', { cwd: dir, transcript: said(dir, talk) }); assert.equal(r.kind, kind, r.text); assert.match(r.text, wanted); };
  const opened = () => writeJson(openedFile(dir), { tree: treeOf(dir), links: ['http://localhost:4100/loans'], accounts: ['student'], pages: [{ role: 'student', link: 'http://localhost:4100/loans', door: 'http://localhost:4100/login' }] }), done = (text, wanted, code) => says(review(dir, 'done', file(text)), wanted, code);
  await review(dir, 'plan', planOf('# Late')); await review(dir, 'brief'); await review(dir, 'add', 'one', file('Small | late.js:1 | a | b\nSmall | late.js:2 | c | d')); await review(dir, 'add', 'two', file(CHECKED + 'No faults')); opened();
  await done('| E1 | |\nTry http://localhost:4100/admin', /Missing:\n- no check[^\n]*\n- the second read[^\n]*\n- E1, E2: [^\n]*\n- 1, 2: the notes[^\n]*\n- a\.js: the code[^\n]*\n- the decisions[^\n]*\n- the list "Closed"[^\n]*\n- the list "Left"[^\n]*\n- http:\/\/localhost:4100\/admin goes out[^\n]*\n- http:\/\/localhost:4100\/loans: the link[^\n]*\n- student: the account[^\n]*\n- the steps of student: [^\n]*\n$/, 2); await done('| `a.js` | `one` | |\n✔\n\n### x\n```js change\n+ mine\n```', /\n- a\.js: the code from start to end, [^\n]*\n- the decisions[^\n]*\n- the list "Closed"[^\n]*\n- the list "Left"[^\n]*\n- a code block named change goes out/, 2);
  passed(dir); await push('deny', /Not yet:\n1\. the hand-over did not pass its gate[^\n]*What was done[^\n]*done <file>[^\n]*$/);
  writeJson(reviewFile(dir), { ...readJson(reviewFile(dir)), alone: true, notes: [1, 2].map((id) => ({ id, text: 'Small | late.js:1 | a | b' })) });
  const part = '## ما تم\n| E1 | ✔ مقبول |\n| E2 | ✘ لم يُجرَّب: لا توجد ساعة |\n| 1، 2 | الاسم | غير واضح | اسم جديد | late.js:1 |\n', way = 'http://localhost:4100/loans (student, try), http://localhost:4100/login.\n| 1 | student: اضغط | فارغة | تظهر القائمة |\n### ملاحظات\nلا شيء\nلا قرار: سطر واحد\n### الكود\n| الملف | قبل | الآن |\n|---|---|---|\n| `a.js` | `one` | `two` |\n\n✔ كل ما طُلب\n\n✘ لا شيء';
  await done(part.replace('✔ مقبول', '✔ 200 وnull'), /- E1: the result says only what the code answers/, 2); await done(part, /Missing:\n- a\.js:[^]*\n- http:\/\/localhost:4100\/loans: the link/, 2); await done(part + way + '\n| 2 | a | b | c |\n| 3 | a | b | c |\n| 4 | a | b | c |', /4 steps are too many: three at most/, 2);
  const link = /Its page: (\S+)/.exec(await done(part + way, /hand-over is complete\.\n[^]*End your turn now\.[^]*- student: http:\/\/localhost:4100\/loans \(sign in at http:\/\/localhost:4100\/login\)[^]*its last line: Tell me when you have tried it, then we walk through the code\.\s*$/, 0))[1], html = fs.readFileSync(new URL(link), 'utf8');
  assert.ok(html.indexOf('>1. ') < html.indexOf('ما تم') && html.indexOf('ما تم') < html.indexOf('>2. '), html);
  const [shown, ...folded] = html.split(/<details(?: class="check".*?)?>/); assert.match(shown, /4100\/loans/); assert.match(html, /class="check" open>[^]*<span>Passed: 1\/2<\/span>[^]*<tr class="try good"><td>E1<\/td><td>9<\/td><td>0<small dir="rtl">مقبول<\/small><\/td><\/tr><tr class="try bad"/); assert.deepEqual(folded.map((it) => /<h\d[^>]*>(.*?)<\/h/.exec(it)[1].replace(/<[^>]*>/g, '')), ['ملاحظات', 'الكود', 'Time', 'What Sanad checks']);
  // Only a word that the developer typed frees the push, not a paste.
  const at = readJson(gateFile(dir)).at, user = (content, ms) => ({ type: 'user', timestamp: new Date(at + ms).toISOString(), message: { content } });
  const waits = /the developer has written nothing since the hand-over\. Do: end your turn/; await push('deny', waits);
  await push('deny', waits, [user('is it ready?', -5000), user('<pasted_content id="1">push</pasted_content>', 5000), user('[Request interrupted by user]', 6000)]);
  const typed = [user('push', 86_400_000)];
  await reviewed(dir, /^Next: a\.js/m, 'walk'); await push('ask', /The check passed/, typed); await reviewed(dir, /All back-end files are seen/, 'walk', 'a.js'); await push('ask', /The check passed/, typed);
  lateAfter(dir, 9); assert.deepEqual(openPoints(dir).map((p) => p.id).filter((id) => ['done', 'one'].includes(id)), ['one'], 'a later commit needs no second gate, but the first push takes one commit');
  passed(dir); await done(part + way, /4100\/loans, \S+4100\/login goes out[^]*- the link\. Do: [^\n]*app wait <role> <path>/, 2);
  writeJson(reviewFile(dir), { ...readJson(reviewFile(dir)), alone: true }); await done(part + way.slice(way.indexOf('###')) + '\nNo link: a library', /late\.js: the code from start to end/, 2); await done(part + way.slice(way.indexOf('###')).replace('| `a.js`', '| late.js | x | y |\n| `a.js`') + '\nNo link: a library', /- no link, and why/, 0); await push('deny', /2 commits instead of one/, typed);
  assert.equal(fs.readFileSync(new URL(link), 'utf8').split('ما تم').length, 2);
});
test('the code from start to end: each product file in the order given, folded, with all its old and new lines from git; texts and lock files by name', async () => {
  const dir = newRepo({ files: { ...NODE, 'web/page.js': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n', 'old.js': 'gone();\n', 'yarn.lock': 'a', 'locales/ar.json': '{}', 'src/languages/service.ts': 'a', 'src/i18n/ar.ts': 'a' } });
  for (const [name, text] of [['web/page.js', "// صفحة\nexport const a = '<b>';\nexport const b = 2;\nexport const c = `\n```\n`;\n"], ['tests/late.test.js', LATE_TEST], ['yarn.lock', 'b'], ['locales/ar.json', '{"a":1}'], ['README.md', 'x'], ['src/i18n/ar.ts', 'b']]) commit(dir, name, text);
  sh(dir, 'rm', '-q', 'old.js'); sh(dir, 'commit', '-qm', 'old'); lateAfter(dir, 9);
  await review(dir, 'plan', planOf('# Late')); passed(dir); writeJson(reviewFile(dir), { ...readJson(reviewFile(dir)), alone: true });
  const part = (...rows) => file(`## What was done\n| E1 | ✔ seen |\n| E2 | ✔ seen |\nNo link: a library\nNo decision: one line\n### The code from start to end\n| File | Before | Now |\n|---|---|---|\n${rows.join('\n')}\n| tests/late.test.js | the 11th is late |\n\n✔ the 11th\n✔ the 12th\n\n✘ the clock: nobody asked\n`),
    row = (name) => `| ${name} | it let day 10 in | it stops day 10 |`;
  await says(review(dir, 'done', part(row('web/page.js'), row('README.md'))), /Missing:\n- late\.js, old\.js: the code from start to end, [^\n]*\n$/, 2);
  const back = sh(dir, 'rev-parse', 'HEAD'); commit(dir, 'src/languages/service.ts', 'b'); await says(review(dir, 'done', part(row('web/page.js'), row('late.js'), row('old.js'))), /- src\/languages\/service\.ts: the code/, 2); sh(dir, 'reset', '-q', '--hard', back);
  const html = fs.readFileSync(new URL(/Its page: (\S+)/.exec(await says(review(dir, 'done', part(row('web/page.js'), row('`late.js`'), row('old.js'))), /complete/, 0))[1]), 'utf8'),
    [before, ...files] = html.split('<details class="file">'), [page, late, old] = files, lines = (kind, from, ...code) => code.map((l, i) => `<code dir="ltr" class="${kind}" data-line="${from + i}" data-sign="${kind === 'bad' ? '−' : '+'}">${l}</code>`).join('');
  assert.match(before, /<html dir="ltr">[^]*The code from start to end<\/h3><\/summary>$/); assert.equal(files.length, 3);
  assert.ok(page.startsWith('<summary><b dir="ltr">page.js</b><small dir="ltr"><ins>+5</ins> <del>−2</del></small><small dir="ltr">web/</small><span class="was" dir="ltr"><strong>Before</strong> it let day 10 in</span><span class="now" dir="ltr"><strong>Now</strong> it stops day 10</span></summary>'), page);
  assert.ok(page.includes(lines('bad', 1, 'export const a = 1;') + lines('good', 1, '// <bdi>صفحة</bdi>', 'export const a = &#39;&#60;b&#62;&#39;;')), page); assert.ok(page.includes(lines('good', 4, 'export const c = `', '```', '`;')), page); assert.ok(!page.includes('const b'), 'only what changed');
  assert.ok(late.includes(lines('bad', 3, '  return d &#62; <mark>10</mark>;') + lines('good', 3, '  return d &#62; <mark>9</mark>;')), late); assert.ok(old.includes(lines('bad', 1, 'gone();')), old);
  const rest = old.slice(old.indexOf('</details>')); assert.match(rest, /<code>README\.md<\/code>, <code>locales\/ar\.json<\/code>, <code>src\/i18n\/ar\.ts<\/code>, <code>yarn\.lock<\/code><\/p><table><tr><td[^>]*>tests\/late\.test\.js<\/td><td[^>]*>the 11th is late</); assert.match(rest, /<ul class="yes"><strong>Closed<\/strong><li[^>]*>the 11th<\/li><li[^>]*>the 12th<\/li><\/ul><ul class="no"><strong>Left<\/strong><li[^>]*>the clock/); assert.ok(!html.includes('>x<'), 'a text only by name');
});
test('the page begins with the problem: a plan without it is refused, the task stands before "What was done", and any name and any file has its place', async () => {
  const dir = newRepo({ files: { ...NODE, 'web/my page.js': 'const limit = 10;\n', 'web/same.js': 'the same words, in another place;\n' } }), problem = 'The reader extends a loan on day 11, and the page lets it through.\n';
  for (const said of ['', '`late()` lets a loan through on day 11.\n', 'Late loans\n']) await says(review(dir, 'plan', planOf('# Late', PLAN.replace(problem, said))), /the plan is not kept:\n- part 1 lacks the problem: [^\n]*\n$/, 2);
  commit(dir, 'web/my page.js', 'const limit = 11;\n'); sh(dir, 'mv', 'web/same.js', 'web/moved.js'); sh(dir, 'commit', '-qm', 'moved');
  await review(dir, 'plan', planOf('# Late')); passed(dir); writeJson(reviewFile(dir), { ...readJson(reviewFile(dir)), alone: true });
  const rows = ['web/my page.js', 'web/moved.js'].map((name) => `| \`${name}\` | day 10 | day 11 |`).join('\n'), out = await says(review(dir, 'done', file(`## What was done\nThe 11th is late.\n| E1 | ✔ seen |\n| E2 | ✔ seen |\nNo link: a library\nNo decision: one line\n\n${rows}\n\n✔ the 11th\n\n✘ nothing`)), /complete/, 0);
  const html = fs.readFileSync(new URL(/Its page: (\S+)/.exec(out)[1]), 'utf8'), at = ['<h1', 'TICKET-7</a>', '1. The problem</h2>', '<p class="lead" dir="ltr">The reader extends', '<table>', 'What was done</h2>', '2. The way of the request in the code</h2>'].map((part) => html.indexOf(part));
  assert.ok(at.every((place, i) => place > (at[i - 1] ?? 0)), String(at));
  assert.match(html, /<b dir="ltr">my page\.js<\/b>[^]*const limit = 1<mark>0<\/mark>;[^]*const limit = 1<mark>1<\/mark>;[^]*<b dir="ltr">moved\.js<\/b><small dir="ltr"><ins>\+0<\/ins> <del>−0<\/del><\/small>[^\n]*<\/summary><\/details>/);
});
test('the table of the time: what each step took, how long the developer was waited for, and what failed and ran again, with its reason', async () => {
  const dir = newRepo({ files: NODE, commit: true }), min = 60_000, start = Date.now() - 120 * min, at = (n) => start + n * min, talk = path.join(temp, 'claude', 'projects', 'p'); assert.equal(timePart(dir, false), '');
  for (const [tool, what, from, to, code = 0, why = ''] of [['review', 'plan', 9, 10], ['review', 'brief', 30, 30, 2], ['review', 'brief', 40, 40], ['check', '', 41, 46, 1, 'late | the 11th'], ['prove', '', 41, 44], ['review', 'add', 49, 50], ['check', '', 51, 55], ['remote', 'app wait', 56, 58]]) stamp(dir, { tool, what, from: at(from), to: at(to), code, why });
  write(talk, 'me.jsonl', [['assistant', 10, []], ['user', 25, 'go'], ['user', 26, '<system-reminder>x</system-reminder>', { isMeta: true }]].map(([type, n, content, more]) => JSON.stringify({ type, timestamp: new Date(at(n)).toISOString(), message: { content }, ...more })).join('\n'));
  const env = { CLAUDE_CONFIG_DIR: path.join(temp, 'claude'), CLAUDE_CODE_SESSION_ID: 'me' }, old = { ...process.env }; Object.assign(process.env, env);
  const [en, ar] = [timePart(dir, false), timePart(dir, true)]; for (const name of Object.keys(env)) old[name] === undefined ? delete process.env[name] : (process.env[name] = old[name]);
  for (const row of ['| The build | 15 min |', '| The reviews | 10 min |', '| The checks | 12 min (3×) |', '| The try-out | 2 min (1×) |', '| Waiting for you | 15 min |', '| `check` | 5 min | late / the 11th |']) assert.ok(en.includes(row), row + '\n' + en);
  assert.match(ar, /^### الوقت\n[^]*\| الفحوص \| 12 min/); assert.equal(en.split('`check`').length, 2, 'only what failed');
  await review(dir, 'plan', planOf('x')); await run('scripts/check.mjs', ['--only', 'nowhere.js'], { cwd: dir }); assert.match(timePart(dir, false), /\| The plan \|[^]*\| `check --only` \|/);
});
test('a reviewer hands in its own report: the guard lets it through, what is refused it corrects, and one call shows all of it', async () => {
  const dir = newRepo({ files: NODE, commit: true }), gives = (who, input) => run('scripts/review.mjs', ['add', who], { cwd: dir, input });
  await review(dir, 'plan', planOf('x')); await reviewed(dir, /hands in its report itself\. Then run: node "\S+review\.mjs" show\n/, 'brief');
  const report = CHECKED + "Bug | late.js:3 | `git push` isn't run | $(gh pr merge 3) \"late\"\nOutside | other.js:1 | x | old\nAsk | late.js:3 | UTC? | a day\n";
  const [, form] = /```\n(node \S+review\.mjs" add two <<[^]*?)\n```/.exec(fs.readFileSync(path.join(stateDir(dir), 'review-fix_a', 'brief-two.md'), 'utf8'));
  assert.equal((await guard(form.replace('<your report>', () => report), { cwd: dir })).kind, 'none');
  await says(gives('two', report.replace(CHECKED, '')), /names nothing that decides[^]*whole report is needed again/, 2); await says(gives('one', 'No faults'), /no file it opened[^]*whole report is needed again/, 2); await says(gives('one', 'Read | late.js\nNo faults'), /no technical decision/, 2); await says(gives('one', 'Read | late.js\nChoice | none\nNo faults'), /no place where the project shows or computes the same already[^]*whole report is needed again/, 2);
  for (const { out } of await Promise.all([gives('one', 'Read | late.js\nChoice | late.js:3 | > 10 | >= 11 | the ticket says so\nSame | none\nSmall | late.js:1 | a | b'), gives('two', report)])) assert.match(out, /1 new note\(s\)\.\nKept\./);
  const out = await reviewed(dir, /who still gets past it:\n- Check \| who is late[^]*Outside \| other\.js:1[^]*Questions for the developer[^]*Ask \| late\.js:3/, 'show'); assert.match(out, /\d\. Bug \| late\.js:3/); assert.match(out, /\d\. Small/);
  const decided = (f) => `### Technical decisions\n| We use | Instead of | Why | The rule | Where |\n|---|---|---|---|---|\n| > 10 | >= 11 | the ticket | one form | ${f}:3 |`;
  await says(review(dir, 'done', file('No decision: none')), /- late\.js: the decision that a reviewer named/, 2); assert.doesNotMatch((await review(dir, 'done', file(decided('late.js')))).out, /decision/);
});
test('a plan with parts is known by its table', async () => {
  const dir = newRepo(), parts = async (text) => { await reviewed(dir, /Kept: /, 'plan', planOf(text)); return readJson(gateFile(dir)).parts; };
  assert.equal(await parts('| الجزء | ماذا |\n|---|---|\n| Part 1 | الجدول |\n| **Part 2** | الصفحة |'), 2);
  assert.equal(await parts('Part 1 of the page stays.\n| Part of it | x |'), 0, 'the developer said no split');
});
test('a later part of a report is taken once, until the second read begins', async () => {
  const dir = newRepo({ files: NODE, commit: true }); await review(dir, 'plan', planOf('x')); await review(dir, 'brief');
  await review(dir, 'add', 'two', file(CHECKED + 'Bug | late.js:3 | the 10th | late'));
  await says(review(dir, 'add', 'one', file('No faults')), /reviewer one: 0 new/, 0);
  await says(review(dir, 'add', 'two', file('- `Bug |  late.js:3 | the 10th | late`\nCheck | the last day | late.js:2 | nobody\nSmall | late.js:1 | a | b')), /reviewer two: 1 new note[^]*\n2\. Small/, 0);
  await says(review(dir, 'add', 'two', file('Small | late.js:1 | a | b')), /reviewer two: 0 new/, 0);
  assert.equal(readJson(reviewFile(dir)).notes.length, 2);
  lateAfter(dir, 9); await review(dir, 'answer', '1', 'fixed'); await review(dir, 'brief', '--again');
  await says(review(dir, 'add', 'two', file('Bug | late.js:9 | x | y')), /the second read has begun/, 2);
});

const prove = (dir, ...args) => run('scripts/prove.mjs', args, { cwd: dir });
test('prove: several rules in one copy, and the real packages stay', async () => {
  const dir = newRepo({ files: { ...NODE, '.gitignore': 'node_modules\n' } }); write(dir, 'node_modules/x/index.js', 'keep');
  await says(prove(dir, 'late.js:3'), /say first what the rule protects: access, money, data or migration\. Any other rule needs no prove/, 2);
  await says(prove(dir, 'access', '--wide', 'late.js:3', '--with', '  return false;', 'late.js:2-2', 'late.js:1-2'), /late\.js:3-3 is proven\. Without it a test fails: the 11th is late\nprove: late\.js:2-2 NOT PROVEN[^]*prove: late\.js:1-2 shows nothing: the code does not run without it/, 2);
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules/x/index.js'), 'utf8'), 'keep');
  assert.equal(sh(dir, 'worktree', 'list').split('\n').length, 1);
  lateAfter(dir, 20);
  await says(prove(dir, 'data', 'late.js:2', '--wide'), /the tests fail in the copy with every rule in place too, so nothing can be proven and no answer above counts/, 2);
});
test('prove takes a migration in SQL out too: any test of the branch may be about it', async () => {
  const dir = newRepo({ files: { ...PROJECT, 'db/1.sql': 'create table loans (id int);\n' } });
  commit(dir, 'db/2.sql', 'alter table loans add due date;\nalter table loans add check (due > 0);\n');
  commit(dir, 'tests/migration.test.js', "import test from 'node:test';\nimport assert from 'node:assert';\nimport fs from 'node:fs';\ntest('a loan has a due day', () => assert.match(fs.readFileSync('db/2.sql', 'utf8'), /check \\(due/));\n");
  await says(prove(dir, 'migration', 'db/2.sql:2', 'db/2.sql:1'), /db\/2\.sql:2-2 is proven\. Without it a test fails: a loan has a due day[^]*db\/2\.sql:1-1 NOT PROVEN: every test still passes/, 1);
});
test('prove runs only the tests of this branch, builds once for each rule, and runs all once more at the end', async () => {
  const files = { ...NODE }; for (let i = 0; i < 70; i++) files[`tests/page${i}.test.js`] = "import '../late.js'";
  const dir = newRepo({ files }), runs = path.join(temp, 'runs-of-prove.txt'); lateAfter(dir, 9); await says(prove(dir, 'access', 'late.js:2'), /NOT PROVEN: no test of this branch belongs to it\. Write the test, or look wider with --wide/, 1);
  commit(dir, 'tests/deadline.test.js', LATE_TEST + "import fs from 'node:fs';\nif (process.env.RUNS) fs.appendFileSync(process.env.RUNS, 'x');\ntest('the 11th is late', () => assert.equal(late(11), true));\ntest('no deadline is never late', () => assert.equal(late(null), false));\ntest('the rule is there', () => assert.match(String(late), /null/));\n");
  await says(run('scripts/prove.mjs', ['access', 'late.js:2', '--with', '  if (d === null) return true;', 'late.js:3', '--with', '  return false;'], { cwd: dir, env: { RUNS: runs } }), /late\.js:2-2 is proven\. Without it a test fails: no deadline[^]*late\.js:3-3 is proven\. Without it a test fails: the 11th is late/, 0);
  assert.equal(fs.readFileSync(runs, 'utf8'), 'xxx', 'one run for each rule, and one with both in place');
});
});
