// check, review and prove: only what matters. Which tests are chosen, a skipped test is no pass, a result of another tree never counts.
import { describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { commit, guard, LATE_TEST, lateAfter, newRepo, passed, PROJECT, run, says, sh, temp, write } from './help.mjs';
import { notInCi, planFor, resultOf } from '../scripts/check.mjs';
import { gateFile, openedFile, openPoints, readJson, reviewFile, runToLog, stateDir, treeOf, unreadChange, writeJson } from '../scripts/lib.mjs';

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
  await checked(dir, 1, /skipped: the 11th is late # SKIP no database/);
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
  await checked(server, 1, /no test covers this change of logic in fresh\.js/);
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
    'tests/App.Tests/OtherTests.cs': 'class OtherTests { [Fact] void B() {} }', 'tests/Far.Tests/Far.Tests.csproj': suite('..\\..\\src\\Far\\Far.csproj'), 'tests/Far.Tests/FarTests.cs': 'class FarTests { [Fact] void A() { new LateRule(); } }',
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
  sh(dir, 'commit', '-q', '--amend', '--allow-empty', '-m', 'the same code'); sh(dir, 'reset', '-q', '--soft', 'main'); sh(dir, 'commit', '-qm', 'one commit');
  assert.ok(!openPoints(dir).some((p) => p.id === 'check'), 'one commit instead of many is the same code');
});
test('a change that very many tests name runs the nearest and leaves the rest to CI', () => {
  const files = { 'package.json': '{"scripts":{"test":"node --test"}}', 'src/box.js': 'x', 'src/box.test.js': "import './box.js'" };
  for (let i = 0; i < 70; i++) files[`src/page${i}.test.js`] = "import './box.js'";
  const { tests, plan } = jobs(newRepo({ files }), 'src/box.js');
  assert.deepEqual(tests, ['src/box.test.js']); assert.equal(plan.left.length, 70);
  const cs = { 'App/App.csproj': '<Project />', 'App/Late.cs': 'class LateRule {}', 'T/T.csproj': '<Project>xunit<ProjectReference Include="../App/App.csproj" /></Project>', 'T/LateRuleTests.cs': 'class LateRuleTests { [Fact] LateRule x; }' };
  for (let i = 0; i < 70; i++) cs[`T/Page${i}Tests.cs`] = `class Page${i}Tests { [Fact] LateRule x; }`;
  const net = jobs(newRepo({ files: cs }), 'App/Late.cs');
  assert.match(net.cmds.at(-1), /--filter FullyQualifiedName~LateRuleTests --logger/); assert.equal(net.plan.left.length, 70);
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
  assert.match(api.cmds.join('\n'), /-m ruff check late\.py\n.*-m mypy late\.py\n.*-m pytest -q -rs tests\/test_late\.py$/);
});
test('it names the tests that CI does not run, and a change of saved data needs a real database', async () => {
  const dir = newRepo({ files: { ...NODE, '.github/workflows/ci.yml': 'run: dotnet test --filter Category!=Slow', 'a.cs': '[Trait("Category", "Slow")]', 'b.cs': 'Environment.GetEnvironmentVariable("TEST_DB")', 'c.cs': 'x' } });
  assert.deepEqual(notInCi(planFor(dir, []), ['a.cs', 'b.cs', 'c.cs']), ['a.cs (CI leaves out Slow)', 'b.cs (CI does not set TEST_DB)']);
  commit(dir, 'late.js', NODE['late.js'] + 'export const q = (db) => db.$queryRaw`x`;\n');
  await says(check(dir), /no test against a real database ran/);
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
/** What every plan needs, without a word: its seven headings and its examples. */
const PARTS = '\n' + [1, 2, 3, 4, 5, 6, 7].map((n) => `## ${n}.\n`).join('') + '| E1 | 9 | 0 |\n| E2 | 10 | 1 |\n', planOf = (text) => file(text + PARTS);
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
  const r = await review(dir, 'plan', planOf(`# Late & <b>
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
  const link = /Kept: [^]*(file:\/\/\/\S+plan\.html)/.exec(r.out)?.[1]; assert.ok(link, r.out);
  const html = fs.readFileSync(new URL(link), 'utf8').replaceAll(' dir="ltr"', '');
  for (const part of ['<h1>Late &#38; &#60;b&#62;</h1>', '(<bdi>موعد 5</bdi>) is <strong>ours</strong>', '<ol start="1"><li>Page</li><li>Service <code>a|&#60;i&#62;</code><ul><li>deeper</li></ul></li></ol>','<td><code>a|b</code></td><td>c | d</td>',
    '<td dir="rtl">', `src="data:image/png;base64,${Buffer.from('picture').toString('base64')}"`, '[bad](javascript:x) 2 * 3!</p>', '# &#60;script&#62;', 'light dark',
    '<td><code>Page.tsx:7</code><br><small>src/pages/loans/late/</small></td><td><code>src/a.ts</code></td>', '<a href="https://example.com/TICKET-7">TICKET-7</a> <code>src/pages/loans/late/Page.tsx</code>', '<label><input type="checkbox"><img ']) assert.ok(html.includes(part), part + '\n' + html);
  assert.doesNotMatch(html, /<script|src="(?!data:)|href="(?!https:)|url\(/);
  assert.match(html, /body \{[^}]*overflow-wrap: break-word/, 'a word breaks only when it fits on no line');
  assert.match(r.out, /not in the page: https:\/\/example\.com\/x\.png/);
  assert.ok((await reviewed(dir, /plan of this branch: \S+plan\.md/, 'show')).includes(link));
});
test('an Arabic page goes from right to left, and its code, JSON and numbers stay as they are', async () => {
  const out = await reviewed(newRepo(), /Kept: /, 'plan', planOf(`# تمديد الإعارة
2. نقطة الاتصال (endpoint): \`POST /api/loans\`
   - **جديد:** \`Rule.ts\`
   - \`Page.tsx\`

| القيمة | API النتيجة |
|---|---|
| 14 | مقبول |

\`\`\`json
// الطلب كما يصل
{ "names": ["علي", "سعد"] }
\`\`\``));
  const html = fs.readFileSync(new URL(/file:\S+/.exec(out)[0]), 'utf8');
  for (const part of ['<html dir="rtl">', '<li dir="rtl"><bdi>نقطة الاتصال</bdi> (endpoint): <code>POST /api/loans</code><ul>', '<li><code>Page.tsx</code></li>', '<td>14</td>',
    '<pre dir="ltr">// <bdi>الطلب كما يصل</bdi>\n{ &#34;names&#34;: [&#34;<bdi>علي</bdi>&#34;, &#34;<bdi>سعد</bdi>&#34;] }</pre>']) assert.ok(html.includes(part), part + '\n' + html);
});
test('review: two readers, every note answered, and the second read closes them', async () => {
  const dir = newRepo({ files: NODE });
  lateAfter(dir, 9);
  await reviewed(dir, /keep the plan first/, 'brief');
  await says(review(dir, 'plan', file('## 1. Open http://localhost:3000')), /not kept:\n- it holds a local address[^]*no number\. Begin each row[^]*E1[^]*Missing: 2, 3, 4, 5, 6, 7\n/, 2);
  const kept = await review(dir, 'plan', planOf('Late after the 10th'), file('TICKET-7, word for word')); assert.equal(kept.code, 0, kept.out);
  assert.doesNotMatch(fs.readFileSync(new URL(/file:\S+/.exec(kept.out)[0]), 'utf8'), /word for word/, 'the page does not repeat the ticket');
  let r = await review(dir, 'brief');
  assert.match(r.out, /sanad:reviewer-one[^]*sanad:reviewer-two/);
  assert.match(briefOf(r), /Commit \w{40}[^]*TICKET-7[^]*return d > 9/);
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
  assert.deepEqual(open(dir), []);
  sh(dir, 'reset', '-q', '--soft', 'main'); sh(dir, 'commit', '-q', '--allow-empty', '-m', 'one commit');
  assert.deepEqual(open(dir), [], 'one commit instead of three is the same code, so the read still counts');
  await reviewed(dir, /no third round/, 'brief', '--again');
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
  // The stand-in answers inside the script, because Windows starts no script by the name gh.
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
  // On top of another pull request: the base stands still, and newer code of the shared branch uses what this one changes.
  env.PR_BASE = 'feature'; sh(dir, 'push', '-q', 'origin', 'main:feature');
  const other = newRepo({ files: NODE }); sh(other, 'remote', 'set-url', 'origin', sh(dir, 'remote', 'get-url', 'origin'));
  sh(other, 'fetch', '-q', 'origin'); sh(other, 'switch', '-q', '-C', 'main', 'origin/main'); commit(other, 'newer.js', "import './late.js';\n"); sh(other, 'push', '-q', 'origin', 'main');
  const text = await briefs(['`origin/main` is 1 commit(s) ahead']), tree = /git show (\w+):<file>` and/.exec(text)[1];
  assert.doesNotMatch(text, /origin\/feature/); assert.deepEqual(mine(), before);
  assert.match(sh(dir, 'show', tree + ':late.js'), /d > 9/); assert.match(sh(dir, 'show', tree + ':newer.js'), /late\.js/);
  // The answer is short, so the page holds all of it: also a note that nobody answered.
  const comments = file('The null check: done, late.js:2'), page = (wanted, code) => says(review(dir, 'done', '--pr', '7', comments), wanted, code);
  await review(dir, 'add', 'one', file('Bug | late.js:3 | the 10th | late\nSmall | late.js:1 | a | b'), '--pr', '7');
  await page(/both reports come first/, 2);
  await review(dir, 'add', 'two', file(CHECKED + 'Bug | late.js:2 | null | false\nAsk | late.js:3 | UTC? | a day too late'), '--pr', '7');
  assert.doesNotMatch(await reviewed(dir, /Nobody reads this one again/, 'answer', '1', 'refused', 'late.js:3 is what\nthe ticket asks', '--pr', '7'), /second read/);
  const html = fs.readFileSync(new URL(/file:\S+/.exec(await page(/^1 small note\(s\) stand\. All is on the page: file:/, 0))[0]), 'utf8').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  for (const part of ['1 refused: late.js:3 is what the ticket asks Bug late.js:3 the 10th late', '2 stands Small late.js:1 a b', '3 stands Bug late.js:2 null false', 'Ask late.js:3 UTC? a day too late', 'The null check: done, late.js:2', 'Check who is late late.js:3 nobody']) assert.ok(html.includes(part), part + '\n' + html);
});
test('the gate at the end names all that is missing at once; a whole part passes, stands above the plan, and only then the push is free', async () => {
  const dir = newRepo({ files: NODE, commit: true }), push = async (kind, wanted) => { const r = await guard('git push -u origin fix/a', { cwd: dir }); assert.equal(r.kind, kind, r.text); assert.match(r.text, wanted); };
  const opened = () => writeJson(openedFile(dir), { tree: treeOf(dir), links: ['http://localhost:4100/login'], accounts: ['student'] }), done = (text, wanted, code) => says(review(dir, 'done', file(text)), wanted, code);
  await review(dir, 'plan', planOf('# Late')); await review(dir, 'brief'); await review(dir, 'add', 'one', file('Small | late.js:1 | a | b\nSmall | late.js:2 | c | d')); await review(dir, 'add', 'two', file(CHECKED + 'No faults')); opened();
  await done('| E1 | |\nTry http://localhost:3000/x', /Missing:\n- no check[^\n]*\n- the second read[^\n]*\n- E1, E2: [^\n]*\n- 1, 2: the notes[^\n]*\n- http:\/\/localhost:3000\/x goes out[^\n]*\n- http:\/\/localhost:4100\/login: the link[^\n]*\n- student: the account[^\n]*\n- the steps: [^\n]*\n$/, 2);
  passed(dir); await push('deny', /Not yet:\n1\. the hand-over did not pass its gate[^\n]*What was done[^\n]*done <file>[^\n]*$/);
  writeJson(reviewFile(dir), { ...readJson(reviewFile(dir)), alone: true, notes: [1, 2].map((id) => ({ id, text: 'Small | late.js:1 | a | b' })) });
  const part = '## ما تم\n| E1 | مقبول |\n| E2 | لم يُجرَّب: لا توجد ساعة |\n| 1، 2 | الاسم | غير واضح | اسم جديد | late.js:1 |\n', way = 'http://localhost:4100/login (student, try)\n| 1 | اضغط | تظهر القائمة |';
  await done(part, /Missing:\n- http:\/\/localhost:4100\/login: the link/, 2);
  const link = /Its page: (\S+)/.exec(await done(part + way, /hand-over is complete\. The app: http:\/\/localhost:4100\/login\n/, 0))[1], html = fs.readFileSync(new URL(link), 'utf8');
  assert.ok(html.indexOf('<h1>Late') < html.indexOf('ما تم') && html.indexOf('ما تم') < html.indexOf('>1.<'), html);
  await push('ask', /The check passed/);
  // Other code: nothing was opened on it. The part is written again and takes the place of the first one.
  lateAfter(dir, 9); assert.deepEqual(openPoints(dir).map((p) => p.id).filter((id) => ['done', 'one'].includes(id)), ['one'], 'a later commit needs no second gate, but the first push takes one commit');
  passed(dir); await done(part + way, /4100\/login goes out[^]*- the link\. Do: [^\n]*app wait/, 2);
  writeJson(reviewFile(dir), { ...readJson(reviewFile(dir)), alone: true }); await done(part + 'No link: a library', /The app: no link/, 0);
  assert.equal(fs.readFileSync(new URL(link), 'utf8').split('ما تم').length, 2);
});
test('a branch whose plan was kept before there was a gate is not held back', async () => {
  const dir = newRepo({ files: NODE, commit: true }), folder = path.dirname(gateFile(dir));
  write(folder, 'plan.md', 'The plan as it was\n'); await reviewed(dir, /Kept: /, 'plan', file('A correction, in the old form')); passed(dir);
  assert.equal((await guard('git push -u origin fix/a', { cwd: dir })).kind, 'ask');
});
test('a reviewer hands in its own report: the guard lets it through, what is refused it corrects, and one call shows all of it', async () => {
  const dir = newRepo({ files: NODE, commit: true }), gives = (who, input) => run('scripts/review.mjs', ['add', who], { cwd: dir, input });
  await review(dir, 'plan', planOf('x')); await reviewed(dir, /hands in its report itself\. Then run: node "\S+review\.mjs" show\n/, 'brief');
  const report = CHECKED + "Bug | late.js:3 | `git push` isn't run | $(gh pr merge 3) \"late\"\nOutside | other.js:1 | x | old\nAsk | late.js:3 | UTC? | a day\n";
  const [, form] = /```\n(node \S+review\.mjs" add two <<[^]*?)\n```/.exec(fs.readFileSync(path.join(stateDir(dir), 'review-fix_a', 'brief-two.md'), 'utf8'));
  assert.equal((await guard(form.replace('<your report>', () => report), { cwd: dir })).kind, 'none');
  await says(gives('two', report.replace(CHECKED, '')), /names nothing that decides[^]*whole report is needed again/, 2); await says(gives('one', 'No faults'), /no file it opened[^]*whole report is needed again/, 2);
  // Both at the same moment: none writes over the other.
  for (const { out } of await Promise.all([gives('one', 'Read | late.js\nSmall | late.js:1 | a | b'), gives('two', report)])) assert.match(out, /1 new note\(s\)\.\nKept\./);
  const out = await reviewed(dir, /who still gets past it:\n- Check \| who is late[^]*Outside \| other\.js:1[^]*Questions for the developer[^]*Ask \| late\.js:3/, 'show'); assert.match(out, /\d\. Bug \| late\.js:3/); assert.match(out, /\d\. Small/);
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
  await says(prove(dir, 'late.js:3', '--with', '  return false;', 'late.js:2-2', 'late.js:1-2'), /late\.js:3-3 is proven\. Without it a test fails: not ok 1 - the 11th is late\nprove: late\.js:2-2 NOT PROVEN[^]*prove: late\.js:1-2 shows nothing: the code does not run without it/, 2);
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules/x/index.js'), 'utf8'), 'keep');
  assert.equal(sh(dir, 'worktree', 'list').split('\n').length, 1);
  lateAfter(dir, 20);
  await says(prove(dir, 'late.js:2'), /the tests fail in the copy before any rule is taken out/, 2);
});
test('prove runs the tests of this branch first, however many others name the file, then the wider choice', async () => {
  const files = { ...NODE }; for (let i = 0; i < 70; i++) files[`tests/page${i}.test.js`] = "import '../late.js'";
  const dir = newRepo({ files });
  commit(dir, 'tests/deadline.test.js', LATE_TEST + "test('no deadline is never late', () => assert.equal(late(null), false));\ntest('the rule is there', () => assert.match(String(late), /null/));\n");
  await says(prove(dir, 'late.js:2', '--with', '  if (d === null) return true;', 'late.js:3', '--with', '  return false;'), /late\.js:2-2 is proven\. Without it a test fails: not ok 1 - no deadline[^]*late\.js:3-3 is proven\. Without it a test fails: not ok 1 - the 11th is late/, 0);
});
});
