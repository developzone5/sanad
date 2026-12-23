import './safe-env.mjs';
// 2026-12-22 (owner, 1.6.5 item T): "put all breaks into one build, each behind a switch, build once, then run each break
// from the ready build with its number in an environment variable." The first tests need no dotnet: what may go into the one
// build, and that everything else runs as before. The others build one tiny solution with the SDK of this PC and are skipped
// where there is none. That solution fetches no package: its test project is a small runner that prints what vstest prints.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyBreak, proofScripts } from '../scripts/red-proof.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
// On the code before this change there is no such file: each test then fails by the assertion in need().
const one = await import('../scripts/one-build.mjs').catch(() => ({}));
const need = (name) => { assert.equal(typeof one[name], 'function', `one-build.mjs has ${name}`); return one[name]; };

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-one-build-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
let n = 0;
const fresh = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const put = (dir, files) => { for (const [f, text] of Object.entries(files)) { const to = path.join(dir, f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, text); } return dir; };

test('[1.6.5 T] only a plain `dotnet test` is built once; its ready runs get --no-build', () => {
  const notPlain = need('notPlain');
  for (const c of [['dotnet', 'test'], ['dotnet', 'test', 'App.sln', '-c', 'Release', '--filter', 'A|B'], ['dotnet', 'test', 'App.Tests', '--', 'RunConfiguration.X=-f']]) assert.equal(notPlain(c), '', c.join(' '));
  for (const c of [['dotnet', 'run'], ['dotnet', 'test', '--no-build'], ['dotnet', 'test', '-f', 'net8.0'], ['dotnet', 'test', '--framework=net8.0'], ['dotnet', 'test', '-o', 'out'],
    ['dotnet', 'test', '--list-tests'], ['dotnet', 'test', 'bin/App.Tests.dll'], ['dotnet', 'test', '-p:TargetFramework=net8.0']]) assert.notEqual(notPlain(c), '', c.join(' '));
  assert.deepEqual(need('onReadyBuild')(['dotnet', 'test', 'App.Tests', '--', 'x=1']), ['dotnet', 'test', '--no-build', 'App.Tests', '--', 'x=1']);
});

// 2026-12-22 (green passed A and B, the one build A and C, and both said "2 passed"): the names count, not the totals.
const dllIn = (slot, name = 'App.Tests') => `C:\\t\\red-proof-copies\\abc\\${slot}\\${name}\\bin\\${name}.dll`;
const trx = (rows, total = rows.length) => `<?xml version="1.0"?><TestRun><Results>${rows.map(([c, name, outcome], i) => `<UnitTestResult executionId="e${i}" testId="${c}${i}" testName="${name}" duration="00:00:0${i}" outcome="${outcome}"><Output/></UnitTestResult>`).join('')}</Results><TestDefinitions>${rows.map(([c, name, , dll = dllIn(0)], i) => `<UnitTest name="${name}" storage="a > b" id="${c}${i}"><Execution id="e${i}" /><TestMethod codeBase="${dll}" className="${c}" name="${name}" /></UnitTest>`).join('')}</TestDefinitions><ResultSummary outcome="Completed"><Counters total="${total}" executed="${total}" /></ResultSummary></TestRun>`;
const ran = (...files) => need('testsRan')(put(fresh('trx'), Object.fromEntries(files.map((x, i) => [`green_${i}.trx`, x]))));
test('[1.6.5 T] two runs count as the same only when the same tests ended the same way, by name', () => {
  const A = ['T', 'A', 'Passed'], B = ['T', 'B', 'Passed'];
  assert.ok(ran(trx([A, B])).includes('T A Passed'));
  assert.equal(ran(trx([A, B])), ran(trx([B, A])), 'the order does not count');
  assert.equal(ran(trx([A]), trx([B])), ran(trx([B]), trx([A])));
  assert.notEqual(ran(trx([A, B])), ran(trx([A, ['T', 'C', 'Passed']])), 'another test');
  assert.notEqual(ran(trx([A, B])), ran(trx([A, ['U', 'B', 'Passed']])), 'another class');
  assert.notEqual(ran(trx([A, B])), ran(trx([A, ['T', 'B', 'NotExecuted']])), 'another outcome');
  assert.equal(ran(trx([A, B], 3)), '', 'a test the report counts and does not name');
  assert.equal(ran(trx([['T', '', 'Passed']])), ''); assert.equal(ran(), '', 'no report');
});

// 2026-12-23 (green ran Total of A.Tests, the one build Total of B.Tests: both passed, and a failure in B was then A's).
test('[1.6.5 T] the same test name in another test assembly is another test, and an assembly that is not certain names none', () => {
  const total = (dll) => trx([['Shop.PriceTests', 'Total', 'Passed', dll]]);
  assert.notEqual(ran(total(dllIn(0, 'A.Tests'))), ran(total(dllIn(0, 'B.Tests'))), 'another assembly');
  assert.notEqual(ran(total(dllIn(0))), ran(total(dllIn(0).replace('\\bin\\', '\\other\\'))), 'the same file name in another folder');
  assert.ok(ran(total(dllIn(0))));
  assert.equal(ran(total(dllIn(0))), ran(total(dllIn(3))), 'the same assembly in another copy');
  assert.equal(ran(total(dllIn(0))), ran(total(dllIn(0).replaceAll('\\', '/'))));
  assert.equal(ran(total('')), '', 'no assembly');
  assert.equal(ran(total('C:\\else\\App.Tests.dll')), '', 'an assembly from outside the copies');
});

test('[1.6.5 T] the error lines of a marked build name the breaks at fault', () => {
  const got = need('faults')('C:\\c\\A.cs(300012,5): error CS0029: no [C:\\c\\A.csproj]\nC:\\c\\A.cs(1200007,1): error CS0103: no\nC:\\c\\B.cs(44,2): error CS1061: no\nA.cs(500001,1): warning CS0168: x');
  assert.deepEqual([...got.ids], [3, 12]);
  assert.match(got.other, /B\.cs\(44,2\): error CS1061/);
});

test('[1.6.5 T] another language, a file of no certain project, text that is not UTF-8 and a change of nothing get their own build', () => {
  const pickBreaks = need('pickBreaks');
  const top = put(fresh('pick'), { 'Lib/Lib.csproj': '<Project/>', 'Lib/In/A.cs': 'class A { }', 'Lib/a.json': '{}', 'Two/One.csproj': '', 'Two/Two.csproj': '', 'Two/B.cs': 'class B { }', 'None/C.cs': 'class C { }', 'Lib/D.cs': Buffer.from([0x2f, 0x2f, 0xe9]) });
  const items = ['Lib/In/A.cs', 'Lib/a.json', 'Two/B.cs', 'None/C.cs', 'Lib/D.cs', 'Lib/In/A.cs'].map((file, i) => ({ i, file, broken: (t) => (i === 5 ? null : t + ' ') }));
  const { ok, own } = pickBreaks(top, items);
  assert.deepEqual(ok.map((b) => [b.id, b.i, b.project]), [[1, 0, 'Lib/Lib.csproj']]);
  assert.deepEqual([...own.keys()], [1, 2, 3, 4, 5]);
  assert.match(own.get(1), /not in a C# file/); assert.match(own.get(2), /project/); assert.match(own.get(3), /project/); assert.match(own.get(4), /UTF-8/); assert.match(own.get(5), /changes nothing/);
});

test('[1.6.5 T] a project for several targets or for .NET Framework is not built once', () => {
  const oddProject = need('oddProject');
  const p = (x) => `<Project><PropertyGroup>${x}</PropertyGroup></Project>`;
  const top = put(fresh('odd'), { 'a.csproj': p('<TargetFramework>net8.0</TargetFramework>'), 'a10.csproj': p('<TargetFramework>net10.0</TargetFramework>'),'b.csproj': p('<TargetFrameworks>net8.0;net48</TargetFrameworks>'), 'c.csproj': p('<TargetFramework>net48</TargetFramework>'), 'd.csproj': p('<TargetFrameworkVersion>v4.7</TargetFrameworkVersion>') });
  assert.equal(oddProject(top, ['a.csproj', 'a10.csproj']), '');
  assert.match(oddProject(top, ['a.csproj', 'b.csproj']), /b\.csproj builds for several targets/);
  assert.match(oddProject(top, ['c.csproj']), /\.NET Framework/); assert.match(oddProject(top, ['d.csproj']), /\.NET Framework/);
});

test('[1.6.5 T] the C# source of the tool goes to the test machine with the scripts', () => {
  const list = proofScripts(scripts);
  assert.ok(list.includes('one-build.mjs') && list.includes('one-build.cs'), list.join(', '));
});

const cleanEnv = (more) => Object.fromEntries(Object.entries({ ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false', ...more }).filter(([k]) => k !== 'NODE_TEST_CONTEXT' && !k.startsWith('SANAD_BREAK')));
function proofRepo(files, later) {
  const repo = put(fresh('repo'), files);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('config', 'sanad.memoryFloor', '0');
  // 2026-12-23: with no number set, a Mac runs at most half its cores side by side: 1 on GitHub's 3-core Mac, so no other copy ran.
  git('config', 'sanad.cores', '4');
  git('add', '--all'); git('commit', '-qm', 'base'); git('checkout', '-q', '-b', 'task');
  put(repo, later); git('add', '--all'); git('commit', '-qm', 'tests');
  return { repo, git };
}
function prove(repo, breaks, command, env, copies = 2) {
  const plan = path.join(fresh('plan'), 'breaks.json'), log = path.join(path.dirname(plan), 'proof.log');
  fs.writeFileSync(plan, JSON.stringify(breaks));
  const r = spawnSync(process.execPath, [path.join(scripts, 'red-proof.mjs'), '--repo', repo, '--local', '--breaks', plan, '--then-green', '--parallel', String(copies), '--log', log, '--', ...command],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 900000, env });
  return { status: r.status, said: r.stdout + r.stderr };
}
// Only the proof's own lines about the one build and its verdict are shown: its compiler errors belong to the breaks inside
// it, and a proof of this very file would read them as a build that failed.
const shown = (r) => (r.said.match(/^RED-PROOF: (?:ONE BUILD|PROVED|NOT PROVED).*$|^  ran .*$/gm) || []).join('\n').replace(/(it does not build) .*/g, '$1');
const prints = (r, re) => assert.ok(re.test(r.said), `the proof prints ${re}; it printed:\n${shown(r)}`);

test('[1.6.5 T] where the tool cannot be built, every break runs with its own build and one line says why', () => {
  // A copy of node named dotnet: `dotnet test` runs test.js, and `dotnet --list-sdks` fails.
  const fake = path.join(fresh('bin'), process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
  fs.copyFileSync(process.execPath, fake);
  if (process.platform !== 'win32') fs.chmodSync(fake, 0o755);
  const tests = { One: 'return 1;', Two: 'return 2;' };
  const script = `const t = require('fs').readFileSync('Lib/A.cs', 'utf8'); if (process.argv.includes('--list-tests')) process.exit(0);
const all = Object.entries(${JSON.stringify(tests)}), bad = all.filter(([, x]) => !t.includes(x)), to = process.argv[process.argv.indexOf('--results-directory') + 1];
if (process.argv.includes('--results-directory') && !process.env.T_NOTRX) require('fs').writeFileSync(to + '/green.trx', '<Results>' + all.map(([k, x]) => '<UnitTestResult testId="' + k + '" testName="' + k + '" outcome="' + (t.includes(x) ? 'Passed' : 'Failed') + '" />').join('') + '</Results>' + all.map(([k]) => '<UnitTest id="' + k + '"><TestMethod codeBase="' + process.cwd() + '/App.dll" className="App.ATests" /></UnitTest>').join('') + '<Counters total="2" />');
for (const [name] of bad) console.log('  Failed App.ATests.' + name + ' [1 ms]\\n  Error Message:\\n   Assert.Equal() Failure: Values differ');
console.log((bad.length ? 'Failed!' : 'Passed!') + '  - Failed:     ' + bad.length + ', Passed:     ' + (2 - bad.length) + ', Skipped:     0, Total:     2, Duration: 1 ms - App.dll (net8.0)'); process.exit(bad.length ? 1 : 0);`;
  const { repo } = proofRepo({ 'test.js': script, 'Lib/Lib.csproj': '<Project/>', 'Lib/A.cs': 'class A { int B() { return 1; } int C() { return 2; } }' },
    { 'ATests.cs': 'namespace App; public class ATests { [Fact] public void One() { Assert.Equal(1, 1); } [Fact] public void Two() { Assert.Equal(1, 1); } }' });
  const tmp = fresh('tmp');
  for (const [more, why] of [[{}, /ONE BUILD: not used, each break gets its own build: `dotnet /g], [{ T_NOTRX: '1' }, /ONE BUILD: not used, each break gets its own build: the passing run did not name its tests/g]]) {
    const r = prove(repo, Object.entries(tests).map(([name, find]) => ({ name, file: 'Lib/A.cs', find, put: 'return 9;', mustFail: [name] })), [fake, 'test'], cleanEnv({ TMPDIR: tmp, TMP: tmp, TEMP: tmp, SANAD_STATE_DIR: fresh('state'), ...more }));
    assert.equal((r.said.match(why) || []).length, 1, `${why}\n${shown(r)}`);
    prints(r, /PROVED ✓ — 2 break\(s\) caught/);
  }
});

// ---- With the SDK of this PC.
const sdk = (() => { const r = spawnSync('dotnet', ['--version'], { cwd: root, encoding: 'utf8', windowsHide: true, env: cleanEnv({}) }); return r.status === 0 ? r.stdout.trim() : ''; })();
const major = Number.parseInt(sdk, 10) || 0;
const skip = major >= 8 ? false : 'no .NET SDK 8 or later on this PC';
const state = fresh('state');
const lib = (more = '') => `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${major}.0</TargetFramework><Nullable>enable</Nullable><TreatWarningsAsErrors>true</TreatWarningsAsErrors><UseAppHost>false</UseAppHost><SuppressNETCoreSdkPreviewMessage>true</SuppressNETCoreSdkPreviewMessage>${more}</PropertyGroup>`;
const sdkEnv = (more = {}) => cleanEnv({ SANAD_STATE_DIR: state, ...more });

test('[1.6.5 T] the tool is built once and checked by its hash before each use', { skip }, () => {
  const builtTool = need('builtTool');
  const at = { cwd: root, env: sdkEnv(), dir: fresh('tool') };
  const found = need('sdkIn')('dotnet', at);
  const file = builtTool('dotnet', found, at), made = fs.statSync(file).mtimeMs, good = fs.readFileSync(file);
  assert.equal(builtTool('dotnet', found, at), file);
  assert.equal(fs.statSync(file).mtimeMs, made, 'not built again');
  fs.writeFileSync(file, Buffer.concat([good, Buffer.from('x')]));
  assert.ok(fs.readFileSync(builtTool('dotnet', found, at)).equals(good), 'a changed file is never used: it is built again');
  assert.deepEqual(fs.readdirSync(at.dir), [path.basename(file)], 'nothing else is left there');
});

test('[1.6.5 T] what the tool switches, and what it leaves to a build of its own', { skip }, () => {
  const prepare = need('prepare'), switched = need('switched');
  const top = put(fresh('choice'), { 'P/P.csproj': lib() + '</Project>' });
  const type = (body, head = 'class A') => `${head}\n{\n    ${body}\n}\n`;
  // [the text, the text to find, the text to put, why it gets its own build ('' when it is switched)]
  const cases = [
    [type('int M() => 7;'), '=> 7;', '=> 8;', ''],
    [type('int M() { return 1; }'), 'return 1;', 'if (true) { return 2; }', ''],
    ['\uFEFF' + type('int M()\r\n    {\r\n        return 1;\r\n    }'), 'return 1;', 'return 2;', ''],
    // 2026-12-22: a first value is no member body.
    [type('object X = 1;'), '= 1', '= 1.5', 'not inside one member body'],
    [type('int P { get; set; } = 1;'), '= 1', '= 2', 'not inside one member body'],
    // 2026-12-22: in a build of its own every line after such a break moves.
    [type('int M() { return 1; }'), 'return 1;', '\n return 2;', 'the number of lines'],
    [type('int M() {\n var a = 1;\n return a; }'), 'var a = 1;\n return a;', 'return 2;', 'the number of lines'],
    [type('const int X = 1;'), '= 1', '= 2', 'not inside one member body'],
    [type('int[] X = { 1 };'), '1 }', '2 }', 'not inside one member body'],
    [type('[System.Obsolete("a")] int M() { return 1; }'), '"a"', '"b"', 'not inside one member body'],
    [type('int M(int a) { return a; }'), 'int a', 'long a', 'not inside one member body'],
    [type('A(int a) { } A() : this(1) { }'), 'this(1)', 'this(2)', 'not inside one member body'],
    [type('int M() { return 1; }'), 'return 1; }', 'return 1; } int N() { return 2; }', 'more than one member body'],
    [type('int M() { return 1; }'), 'return 1;', 'return (1;', 'does not parse'],
    [type('int M() {\n#pragma warning disable\n return 1; }'), 'return 1', 'return 2', 'a # line'],
    ['#if X\n#endif\n' + type('int M() { return 1; }'), 'return 1', 'return 2', '#if or #line'],
    [type('System.Collections.Generic.IEnumerable<int> M() { yield return 1; }'), 'yield return 1', 'throw new System.Exception()', 'the only yield'],
    [type('async System.Threading.Tasks.Task M() { await N(); }'), 'await N()', 'N()', 'the only await'],
    [type('async System.Threading.Tasks.Task M() { await N(); await N(); }'), '{ await N(); ', '{ ', ''],
    [type('int M() { return a; }', 'class A(int a)'), 'return a', 'return 1', 'leaves a unused'],
    [type('int _x = 3; int M() { return _x; }'), 'return _x', 'return 1', 'leaves _x unused'],
    [type('int _x = 3; int M() { return _x; } int N() { return _x; }'), 'M() { return _x', 'M() { return 1', ''],
    // 2026-12-22 (`!_f` counted as setting _f): the only assignment is gone, whatever else reads the name.
    [type('bool _f; A() { _f = true; } bool M() { return !_f; }'), '_f = true;', '', 'leaves _f unused'],
    [type('string _f; A() { _f = "a"; } string M() { return _f!; }'), '_f = "a";', '', 'leaves _f unused'],
    [type('int _f; A() { (_f, _) = (1, 2); } int M() { return _f; }'), '(_f, _) = (1, 2);', '', 'leaves _f unused'],
    [type('int _f; A() { _f = 1; } string M() { return nameof(_f) + _f; }'), ' + _f;', ';', 'leaves _f unused'],
    [type('int _f; A() { _f++; } int M() { return _f; }'), '_f++;', '', 'leaves _f unused'],
    [type('internal int F; A() { F = 1; } int M() { return F; }'), 'F = 1;', '', 'leaves F unused'],
    [type('int _f; A() { _f = 1; } void N() { _f = 2; } int M() { return _f; }'), '_f = 1;', '', ''],
  ];
  const ok = cases.map(([text, find, to], i) => { const broken = applyBreak(text, find, to); assert.notEqual(broken, null, `case ${i}`); return { id: i + 1, i, file: `P/F${i}.cs`, project: 'P/P.csproj', text, broken }; });
  const made = switched(prepare('dotnet', top, ok, { cwd: top, env: sdkEnv() }), ok);
  cases.forEach(([text, , to, why], i) => {
    const got = made.own[i + 1] || '';
    if (why) assert.ok(got.includes(why), `case ${i} (${to}): "${got}" says "${why}"`); else assert.equal(got, '', `case ${i} (${to}) is switched`);
  });
  assert.equal(made.files.filter((f) => /SanadBreak_/.test(f.file)).length, 1, 'one helper type for the project');
});

const CALC = `using System.Collections.Generic;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
namespace Lib;
[System.ComponentModel.Description("plain")]
public class Calc
{
    public const int Limit = 7;
    private readonly List<int> _seen = new();
    private readonly int[] _cells = { 4, 5 };
    private int _spare = 1;
    public static readonly object Boxed = 1;
    public List<int> Start { get; } =
        new() { 1 };
    public Calc(int first) : this(first, 2) { }
    public Calc(int first, int second)
    {
        First = first;
        _seen.Add(second);
    }
    public int First { get; }
    public int Last => _seen[^1];
    public int Add(int a, int b)
    {
        /* rule: on */
        var sum = a + b;
        return sum;
    }
    public int Twice(int a) { int Same(int x) => x * 1; return Same(a) * 2; }
    public bool Try(int a, out int got) { got = a + 1; return a > 0; }
    public IEnumerable<int> Some() { foreach (var n in new[] { 1, 2, 3 }) if (n != 2) yield return n; }
    public async Task<int> Later(int a) { await Task.Yield(); return a; }
    public async Task Note() => await Put(5);
    private Task Put(int n) { _seen.Add(n); return Task.CompletedTask; }
    public void Mark(int n) => _seen.Add(n);
    public object Kind() =>
        1;
    public string Name(int n) => n switch { 1 => "one", _ => "many" };
    public ref int Cell(int i) => ref _cells[i];
    public int this[int i] => _cells[i];
    public static Calc operator +(Calc a, Calc b) => new(a.First + b.First);
    public class Inner { public int Deep() => 3; }
    public int Child() => 8;
    public int Spare() { return _spare; }
    public int Quiet() { return 5; }
    public int Typed() { return 6; }
    public static int Line([CallerLineNumber] int line = 0) => line;
    public int Here() => Line();
    public int UpA() => Line();
    public int UpB() => Line();
    public int Quote() { return 4; }
    public int Count()=>1;
    public int Alone() { return 2; }
    public int Both() { return 2; }
}
`;
const HERE = CALC.split('\n').findIndex((l) => l.includes('Here()')) + 1;
// [the test, what it checks, the text to find, the text to put]
const ON_ONE_BUILD = [
  ['Adds', 'Eq(3, new Calc(1).Add(1, 2));', 'var sum = a + b;', 'var sum = a - b;'],
  ['AddsAgain', 'Eq(5, new Calc(1).Add(2, 3));', 'return sum;', 'return sum + 1;'],
  ['LocalFunction', 'Eq(6, new Calc(1).Twice(3));', 'x * 1', 'x * 3'],
  ['OutValue', 'new Calc(1).Try(1, out var got); Eq(2, got);', 'got = a + 1', 'got = a + 2'],
  ['Iterator', 'Eq("1,3", string.Join(",", new Calc(1).Some()));', 'if (n != 2) ', ''],
  ['AsyncBody', 'Eq(4, new Calc(1).Later(4).Result);', 'Task.Yield(); return a;', 'Task.Yield(); return a + 1;'],
  ['AsyncArrow', 'var c = new Calc(1); c.Note().Wait(); Eq(5, c.Last);', 'await Put(5)', 'await Put(6)'],
  ['VoidArrow', 'var c = new Calc(1); c.Mark(9); Eq(9, c.Last);', 'void Mark(int n) => _seen.Add(n);', 'void Mark(int n) => _seen.Add(n + 1);'],
  // A conditional expression would make both sides a double: the original 1 would then no longer be an int.
  ['KeepsItsType', 'Eq("Int32 1", new Calc(1).Kind().GetType().Name + " " + new Calc(1).Kind());', '=>\n        1;', '=>\n        1.5;'],
  ['SwitchArm', 'Eq("many", new Calc(1).Name(2));', '_ => "many"', '_ => "few"'],
  ['RefReturn', 'var c = new Calc(1); c.Cell(1) = 8; Eq(8, c[1]);', 'ref _cells[i]', 'ref _cells[0]'],
  ['Indexer', 'Eq(4, new Calc(1)[0]);', 'this[int i] => _cells[i]', 'this[int i] => _cells[1 - i]'],
  ['Operator', 'Eq(3, (new Calc(1) + new Calc(2)).First);', 'a.First + b.First', 'a.First - b.First'],
  ['NestedType', 'Eq(3, new Calc.Inner().Deep());', 'Deep() => 3', 'Deep() => 4'],
  ['Constructor', 'Eq(1, new Calc(1).First);', 'First = first;', 'First = first + 1;'],
  // A process the test starts inherits the switch.
  ['ChildProcess', 'Eq("8", Program.StartChild());', 'Child() => 8', 'Child() => 9'],
  ['NoSpace', 'Eq(1, new Calc(1).Count());', 'Count()=>1;', 'Count()=>2;'],
];
const OWN_BUILD = [
  ['StaticValue', 'Eq("Int32 1", Calc.Boxed.GetType().Name + " " + Calc.Boxed);', 'Boxed = 1;', 'Boxed = 1.5;'],
  ['StartValue', 'Eq(1, new Calc(1).Start.Count);', 'new() { 1 };', 'new();'],
  ['Constant', 'Eq(7, Calc.Limit);', 'Limit = 7', 'Limit = 8'],
  ['ConstructorCall', 'Eq(2, new Calc(1).Last);', 'this(first, 2)', 'this(first, 3)'],
  ['Attribute', 'Eq("plain", ((System.ComponentModel.DescriptionAttribute)typeof(Calc).GetCustomAttributes(false).First(a => a is System.ComponentModel.DescriptionAttribute)).Description);', '"plain"', '"odd"'],
];
// 2026-12-22: a test that reads the product's source file sees the break there too, as in a build of its own. 2026-12-23: it
// counts on the one build because another test of the same run (Adds) runs the method that holds this break.
const SOURCE = 'File.ReadAllText(Path.Combine(Path.GetDirectoryName(Program.Here())!, "..", "Lib", "Calc.cs"))';
const READS_SOURCE = ['ReadsTheSource', `Eq(true, ${SOURCE}.Contains("rule: on"));`, 'rule: on', 'rule: off'];
const OTHERS = [
  ['LineNumber', `Eq(${HERE}, new Calc(1).Here());`],
  ['Unread', 'Eq(1, new Calc(1).Spare());', 'return _spare;', 'return 1;'],
  ['NeverLooks', 'Eq(true, new Calc(1).Quiet() > 0);', 'return 5;', 'return 6;'],
  ['WrongType', 'Eq(6, new Calc(1).Typed());', 'return 6;', 'return "6";'],
  // Both pass with their break in a build of its own: the source changes with the code, and both calls move down one line.
  ['MatchesSource', `Eq(true, ${SOURCE}.Contains("Quote() { return " + new Calc(1).Quote() + "; }"));`, 'Quote() { return 4; }', 'Quote() { return 5; }'],
  ['LinesApart', 'Eq(1, new Calc(1).UpB() - new Calc(1).UpA());', 'int UpA() => Line();', 'int UpA() =>\n        Line();'],
];
// Both pass with their break in a build of its own. The child process starts without the switch: it alone runs the code of
// the first, and beside the test's own process that of the second.
const CLEAN_CHILD = [
  ['CleanChild', `Eq(true, ${SOURCE}.Contains("Alone() { return " + Program.StartChild("alone", true) + "; }"));`, 'Alone() { return 2; }', 'Alone() { return 3; }'],
  ['HalfChild', 'Eq(new Calc(1).Both().ToString(), Program.StartChild("both", true));', 'Both() { return 2; }', 'Both() { return 3; }'],
];
const RUNNER = `using System.Diagnostics;
using System.Reflection;
using System.Runtime.CompilerServices;
public class FactAttribute : Attribute { }
public static class Program
{
    public static string Here([CallerFilePath] string file = "") => file;
    public static string StartChild(string what = "child", bool clean = false)
    {
        var start = new ProcessStartInfo("dotnet") { RedirectStandardOutput = true, UseShellExecute = false };
        start.ArgumentList.Add(typeof(Program).Assembly.Location);
        start.ArgumentList.Add(what);
        if (clean) foreach (var name in start.Environment.Keys.Where(k => k.StartsWith("SANAD_")).ToList()) start.Environment.Remove(name);
        using var p = Process.Start(start)!;
        return p.StandardOutput.ReadToEnd().Trim();
    }
    public static int Main(string[] args)
    {
        if (args.Length > 0) { var c = new Lib.Calc(1); Console.WriteLine(args[0] == "alone" ? c.Alone() : args[0] == "both" ? c.Both() : c.Child()); return 0; }
        string Env(string name) => Environment.GetEnvironmentVariable(name) ?? "";
        // One note per run, named by its time: two runs side by side never write the same file.
        var made = typeof(Lib.Calc).Assembly.GetTypes().Any(t => t.Name.StartsWith("SanadBreak_"));
        if (Env("T_SEEN") != "") File.WriteAllText(Path.Combine(Env("T_SEEN"), DateTime.UtcNow.Ticks + "-" + Environment.ProcessId), Env("T_NOBUILD") + "|" + Env("SANAD_BREAK") + "|" + Env("T_LIST") + "|" + AppContext.BaseDirectory + "|" + made + "|" + Here() + "|" + new StackTrace(true).GetFrame(0)!.GetFileName() + "|" + Env("T_RESULTS"));
        if (Env("T_QUIET") != "") Environment.SetEnvironmentVariable("SANAD_BREAK_SEEN", null);
        // The two of CLEAN_CHILD run only when asked: their child makes a Calc, so with a break in the constructor no result would count.
        var all = typeof(App.CalcTests).GetMethods().Where(m => m.GetCustomAttribute<FactAttribute>() != null && (Env("T_CLEAN") != "" || !m.Name.EndsWith("Child"))).ToList();
        if (Env("T_LIST") != "") return 0;
        var words = Env("T_FILTER").Split('|', StringSplitOptions.RemoveEmptyEntries).Select(w => w[(w.IndexOf('~') + 1)..]).ToList();
        var mine = all.Where(m => words.Count == 0 || words.Any(w => ("App.CalcTests." + m.Name).EndsWith(w))).ToList();
        if (mine.Count == 0) { Console.WriteLine("No test matches the given testcase filter"); return 0; }
        var failed = 0;
        var report = "";
        var other = made && Env("T_OTHER") != "" && AppContext.BaseDirectory.Replace((char)92, '/').Contains(Env("T_OTHER"));
        void Ended(MethodInfo m, string outcome) => report += $"<UnitTestResult testId=\\"{m.Name}\\" testName=\\"App.CalcTests.{m.Name}{(other && m == mine[0] ? "Other" : "")}\\" outcome=\\"{outcome}\\" /><UnitTest id=\\"{m.Name}\\"><TestMethod codeBase=\\"{typeof(Program).Assembly.Location}\\" className=\\"App.CalcTests\\" /></UnitTest>";
        foreach (var m in mine)
        {
            try { m.Invoke(new App.CalcTests(), null); Ended(m, "Passed"); }
            catch (TargetInvocationException e) { failed++; Ended(m, "Failed"); Console.WriteLine($"  Failed App.CalcTests.{m.Name} [1 ms]\\n  Error Message:\\n   {e.InnerException!.Message}"); }
        }
        Console.WriteLine($"{(failed == 0 ? "Passed!" : "Failed!")}  - Failed:     {failed}, Passed:     {mine.Count - failed}, Skipped:     0, Total:     {mine.Count}, Duration: 1 ms - App.Tests.dll (net8.0)");
        // The report the proof reads the names from, where vstest writes it.
        if (Env("T_RESULTS") != "") File.WriteAllText(Path.Combine(Env("T_RESULTS"), "green.trx"), $"<TestRun>{report}<Counters total=\\"{mine.Count}\\" executed=\\"{mine.Count}\\" passed=\\"{mine.Count - failed}\\" /></TestRun>");
        return failed == 0 ? 0 : 1;
    }
}
`;
const TARGETS = `<Project>
  <Target Name="BuildFirst" DependsOnTargets="Build">
    <WriteLinesToFile Condition="'$(T_ODD)' != ''" File="$(OutDir)odd.txt" Overwrite="true" Lines="$(MSBuildProjectDirectory.Replace('\\', '+').Replace('/', '+'))" />
    <Copy Condition="'$(T_SOURCE)' != ''" SourceFiles="$(MSBuildThisFileDirectory)../Lib/Calc.cs" DestinationFiles="$(OutDir)calc.txt" />
  </Target>
  <Target Name="VSTest">
    <CallTarget Condition="'$(VSTestNoBuild)' != 'true'" Targets="BuildFirst" />
    <Exec Command="dotnet &quot;$(TargetPath)&quot;" StandardOutputImportance="High" IgnoreStandardErrorWarningFormat="true" EnvironmentVariables="T_NOBUILD=$(VSTestNoBuild);T_LIST=$(VSTestListTests);T_FILTER=$(VSTestTestCaseFilter);T_RESULTS=$(VSTestResultsDirectory)" />
  </Target>
</Project>
`;
const factsOf = (rows) => `using Lib;
namespace App;
public class CalcTests
{
    static void Eq<T>(T want, T got) { if (!Equals(want, got)) throw new Exception($"Assert.Equal() Failure: Values differ, expected {want}, actual {got}"); }
${rows.map(([name, code]) => `    [Fact] public void ${name}() { ${code} }`).join('\n')}
    [Fact] public void KnowsEveryType() { if (Environment.GetEnvironmentVariable("T_TYPES") == "1") Eq(false, typeof(Calc).Assembly.GetTypes().Any(t => t.Name.StartsWith("Sanad"))); }
}
`;
const breakOf = ([name, , find, to]) => ({ name, file: 'Lib/Calc.cs', find, put: to, mustFail: [name] });
let solution = null;
function tiny() {
  solution ??= proofRepo({
    'Lib/Lib.csproj': lib() + '</Project>', 'Lib/Calc.cs': CALC, '.gitignore': 'bin/\nobj/\n',
    'App.Tests/App.Tests.csproj': lib('<OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><IsTestProject>true</IsTestProject><AfterMicrosoftNETSdkTargets>$(MSBuildThisFileDirectory)run.targets</AfterMicrosoftNETSdkTargets>') + '<ItemGroup><ProjectReference Include="../Lib/Lib.csproj" /></ItemGroup></Project>',
    'App.Tests/run.targets': TARGETS, 'App.Tests/Program.cs': RUNNER,
  }, { 'App.Tests/CalcTests.cs': factsOf([...ON_ONE_BUILD, ...OWN_BUILD, READS_SOURCE, ...OTHERS, ...CLEAN_CHILD]) });
  solution.tmp ??= fresh('tmp');
  return solution;
}
const run = (rows, more = {}, copies = 2) => { const { repo, tmp } = tiny(); return prove(repo, rows.map(breakOf), ['dotnet', 'test', 'App.Tests'], sdkEnv({ TMPDIR: tmp, TMP: tmp, TEMP: tmp, ...more }), copies); };
// The runner's notes, in the order of the runs.
const notesIn = (seen) => fs.readdirSync(seen).sort().map((f) => { const [noBuild, on, list, at, made, source, debug, results] = fs.readFileSync(path.join(seen, f), 'utf8').split('|'); return { ready: noBuild === 'true', on, list, at, made: made === 'True', source, debug, results }; });

// ---- 2026-12-22 (owner, 1.6.5 item T): "Build the switched code in one copy only. Then copy its ready output ... to the other copies".
test('[1.6.5 T] with 4 copies, the switched code is built exactly once', { skip }, () => {
  const seen = fresh('seen');
  const rows = ON_ONE_BUILD.slice(0, 8);
  const r = run(rows, { T_SEEN: seen }, 4);
  const runs = notesIn(seen), ready = runs.filter((x) => x.ready);
  assert.equal(runs.filter((x) => x.made && !x.ready).length, 1, `builds of the switched code\n${shown(r)}`);
  prints(r, new RegExp(`PROVED ✓ — ${rows.length} break\\(s\\) caught, green on the fix`));
  for (const [name] of rows) prints(r, new RegExp(`ran break ${name}: exit 1 \\(\\d+ s, on the one build\\)`));
  // Each ready run used its own copy's files, and the source paths in them (the compiled one and the debug file's) name that copy.
  const copyOf = (p) => p.replaceAll('\\', '/').split('/App.Tests/')[0].toLowerCase();
  // A Mac never runs more side by side than it has cores (cores.mjs): 3 copies on GitHub's.
  const used = process.platform === 'darwin' ? Math.min(4, os.cpus().length) : 4;
  assert.equal(new Set(ready.map((x) => copyOf(x.at))).size, used, `the ready runs used all ${used} copies`);
  for (const x of ready) assert.deepEqual([copyOf(x.source), copyOf(x.debug)], [copyOf(x.at), copyOf(x.at)]);
  // 2026-12-23 (green had a fresh results folder, a break the project's own): each run has a fresh one, as green had.
  assert.deepEqual([ready.filter((x) => !x.results).length, new Set(ready.map((x) => x.results)).size], [0, ready.length], 'a fresh results folder for each ready run');
  // Afterwards no other copy keeps the switched code: its next build makes its own output.
  const lead = copyOf(runs.find((x) => x.made && !x.ready).at);
  for (const copy of new Set(ready.map((x) => copyOf(x.at)).filter((c) => c !== lead))) {
    const dll = path.join(copy, 'Lib', 'bin', 'Debug', `net${major}.0`, 'Lib.dll');
    assert.ok(!fs.existsSync(dll) || !fs.readFileSync(dll).includes('SanadBreak_'), dll);
  }
});

test('[1.6.5 T] a copy that cannot take the output for certain builds for itself', { skip }, () => {
  const seen = fresh('seen');
  const r = run(ON_ONE_BUILD.slice(8, 12), { T_SEEN: seen, T_ODD: '1' });
  prints(r, /1 build for themselves: .*odd\.txt may name the first copy's folder in a way that cannot be changed/);
  assert.equal(notesIn(seen).filter((x) => x.made && !x.ready).length, 2, shown(r));
  prints(r, /PROVED ✓ — 4 break\(s\) caught/);
});

// 2026-12-22 (two breaks left, 8 copies: 7 more builds started side by side) and (the other copies ran breaks unchecked).
test('[1.6.5 T] no more copies than breaks left are used, and a copy where another test ran with no break on gives no result', { skip }, () => {
  const seen = fresh('seen');
  const r = run(ON_ONE_BUILD.slice(4, 6), { T_SEEN: seen, T_OTHER: '/0/App.Tests' }, 4);
  const runs = notesIn(seen), slot = (x) => x.at.replaceAll('\\', '/').split('/App.Tests/')[0].split('/').pop();
  assert.equal(runs.filter((x) => x.made && !x.ready).length, 1, shown(r));
  // The proof holds 3 copies here, one per run: green and two breaks. No named test runs alone first: this proof has no --base,
  // so the tool knows no declared test, and each break runs the full command, which the run with no break on already covers.
  const ready = runs.filter((x) => x.ready).map((x) => `${slot(x)} ${x.on}`);
  assert.deepEqual([ready.filter((x) => x.startsWith('0')), ready.filter((x) => !x.startsWith('0'))], [['0 0'], ['2 0', '2 1', '2 2']], shown(r));
  prints(r, /copy 0: with no break on, it does not pass the same tests as the fixed tree \(\d+ s\), so no result from it counts/);
  prints(r, /PROVED ✓ — 2 break\(s\) caught/);
});

test('[1.6.5 T] when the output holds the product\'s source, the one build is not used', { skip }, () => {
  const r = run(ON_ONE_BUILD.slice(6, 8), { T_SOURCE: '1' });
  prints(r, /ONE BUILD: not used, each break gets its own build: its output holds C# source \(.*calc\.txt\), which a test may read/);
  prints(r, /PROVED ✓ — 2 break\(s\) caught/);
});

test('[1.6.5 T] a run in another copy that does not show its own files never counts', { skip }, () => {
  // A file an earlier run left in the first copy's output (the test before this one leaves odd.txt there) is not taken along.
  const bins = fs.readdirSync(path.join(tiny().tmp, 'red-proof-copies')).flatMap((key) => fs.readdirSync(path.join(tiny().tmp, 'red-proof-copies', key)).map((slot) => path.join(tiny().tmp, 'red-proof-copies', key, slot, 'App.Tests', 'bin', 'Debug', `net${major}.0`))).filter((d) => fs.existsSync(d));
  for (const d of bins) fs.writeFileSync(path.join(d, 'left.txt'), 'left');
  // 2026-12-23: the first copy has to show it too, so neither of the two breaks counts there.
  const r = run(ON_ONE_BUILD.slice(12, 14), { T_QUIET: '1' });
  prints(r, /[1-9]\d* file\(s\) copied to 1 other copy/);
  assert.ok(bins.some((d) => fs.existsSync(d) && !fs.existsSync(path.join(d, 'left.txt'))), 'the first copy started its build with no output');
  assert.equal((r.said.match(/ran break \w+: nothing shows that this break ran; it runs again with its own build/g) || []).length, 2, shown(r));
  assert.ok(!/ s, on the one build\)/.test(r.said), shown(r));
  prints(r, /PROVED ✓ — 2 break\(s\) caught/);
});

// 2026-12-23 (GitHub's Windows: the temp folder is C:\Users\RUNNER~1\..., the build's list says C:\Users\runneradmin\...).
test('[1.6.5 T] a build whose list names the copy by its real path is taken when the proof knows it by another name; a file outside still stops it', () => {
  const takeOutput = need('takeOutput');
  const real = fs.realpathSync.native(fresh('real')), link = path.join(fresh('link'), 'to');
  fs.symlinkSync(real, link, 'junction');
  const top = path.join(link, 'abc123abc123'), [lead, copy] = ['0', '1'].map((slot) => path.join(top, slot));
  const list = path.join(lead, 'P', 'obj', 'P.csproj.FileListAbsolute.txt'), written = path.join(real, 'abc123abc123', '0', 'P', 'bin', 'P.dll');
  put(lead, { 'P/bin/P.dll': 'code', 'P/obj/P.csproj.FileListAbsolute.txt': `${written}\n${path.join(lead, 'P', 'obj', 'P.dll')}\n` });
  put(copy, { 'P/bin/old.txt': 'old' });
  const taken = () => takeOutput(({ move }) => ({ files: move.to.length }), lead, [copy], ['P/bin']);
  const good = taken();
  assert.deepEqual([good.why.get(copy), good.files], ['', 1]);
  const outside = path.join(real, 'abc123abc123', '0', 'out', 'P.dll');
  fs.appendFileSync(list, outside + '\n');
  assert.equal(taken().why.get(copy), `the build writes files outside the bin folders (${outside})`);
});

// 2026-12-23 (the child ran the original code while the source held the break: the test failed, and the break got the credit).
test('[1.6.5 T] a break is not caught by a process that ran the original code without the switch, in the first copy either', { skip }, () => {
  // Copy 0 gives no result here, so both breaks run in the first copy.
  const r = run(CLEAN_CHILD, { T_CLEAN: '1', T_OTHER: '/0/App.Tests' });
  prints(r, /ONE BUILD: 2 of 2 break\(s\) are in one build/);
  for (const [name] of CLEAN_CHILD) prints(r, new RegExp(`BREAK ✗ ${name}: still pass`));
  assert.equal((r.said.match(/ran break \w+: a process ran the code without the switch; it runs again with its own build/g) || []).length, 2, shown(r));
  assert.equal(r.status, 1, shown(r));
});

test('[1.6.5 T] a run shows its own files only when every process of it had them from its own copy', () => {
  const ranOwnFiles = need('ranOwnFiles');
  const copy = path.join(root, 'abc123abc123', '1');
  const says = (...notes) => { const seen = fresh('notes'); fs.writeFileSync(path.join(seen, 'a.ran'), ''); notes.forEach((t, i) => fs.writeFileSync(path.join(seen, String(i)), t.join('\n'))); return ranOwnFiles(seen, copy); };
  const mine = path.join(copy, 'bin', 'Lib.dll'), other = path.join(root, 'abc123abc123', '0', 'bin', 'Lib.dll'), sdkFile = path.join(root, 'sdk', 'System.dll');
  assert.equal(says([mine, mine, sdkFile, '']), true);
  assert.equal(says(), false, 'nobody asked');
  assert.equal(says([other, other]), false, 'the switched code of another copy');
  assert.equal(says([mine, mine, other]), false, 'another file of another copy');
  assert.equal(says([mine], [other]), false, 'a second process');
  assert.equal(says([sdkFile, mine]), false, 'the switched code from outside the copies');
});

test('[1.6.5 T] the output goes to another copy as files of its own that name its own folder; anything uncertain stops it', { skip }, () => {
  const takeOutput = need('takeOutput');
  const { tool } = need('prepare')('dotnet', root, [], { cwd: root, env: sdkEnv() });
  const KEY = 'abc123abc123';
  // Two copies with one project; `more` is put into the first one's output, `change` may change anything before the move.
  const move = (more = {}, change = () => {}, names = ['3', '1']) => {
    const top = path.join(fresh('copies'), KEY), [lead, copy] = names.map((name) => path.join(top, name));
    const list = path.join(lead, 'P', 'bin', 'P.dll');
    put(lead, { 'P/bin/P.dll': 'code', 'P/obj/P.csproj.FileListAbsolute.txt': list + '\n', 'P/obj/P.csproj.nuget.g.props': 'packages', ...Object.fromEntries(Object.entries(more).map(([f, x]) => [f, typeof x === 'function' ? x(lead) : x])) });
    put(copy, { 'P/bin/old.txt': 'old', 'P/obj/P.csproj.nuget.g.props': 'packages' });
    change(lead, copy);
    const { why, files } = takeOutput(tool, lead, [copy], ['P/bin']);
    return { lead, copy, files, why: why.get(copy), bin: (f) => fs.readFileSync(path.join(copy, 'P', 'bin', f)) };
  };
  const at = (top) => path.join(top, 'P', 'A.cs');
  const old = new Date('2020-01-01T00:00:00Z');
  const good = move({ 'P/bin/a.txt': at, 'P/bin/b.json': (top) => JSON.stringify({ root: at(top) }), 'P/bin/c.dat': (top) => Buffer.from('\ufeff' + at(top), 'utf16le'), 'P/bin/sub/d.dat': (top) => Buffer.concat([Buffer.from('MZ\0'), Buffer.from(at(top), 'utf16le')]) },
    (lead) => { for (const f of ['P.dll', 'a.txt']) fs.utimesSync(path.join(lead, 'P', 'bin', f), old, old); });
  assert.equal(good.why, '');
  assert.equal(good.files, 5);
  assert.deepEqual(fs.readdirSync(path.join(good.copy, 'P', 'bin')).sort(), ['P.dll', 'a.txt', 'b.json', 'c.dat', 'sub'], 'the copy\'s own old output is gone');
  assert.equal(good.bin('a.txt').toString(), at(good.copy));
  assert.equal(JSON.parse(good.bin('b.json')).root, at(good.copy));
  assert.equal(good.bin('c.dat').toString('utf16le'), '\ufeff' + at(good.copy));
  assert.equal(good.bin(path.join('sub', 'd.dat')).subarray(3).toString('utf16le'), at(good.copy));
  for (const f of ['P.dll', 'a.txt']) assert.ok(fs.statSync(path.join(good.copy, 'P', 'bin', f)).mtimeMs > old.getTime() + 1000, `${f} has a time of its own, so no later build takes it for up to date`);
  fs.writeFileSync(path.join(good.copy, 'P', 'bin', 'P.dll'), 'changed');
  assert.equal(fs.readFileSync(path.join(good.lead, 'P', 'bin', 'P.dll'), 'utf8'), 'code', 'never a link: a write in one copy stays there');

  const stops = (why, ...args) => { const r = move(...args); assert.match(r.why, why); return r; };
  const half = stops(/odd\.txt may name/, { 'P/bin/odd.txt': (top) => encodeURIComponent(at(top)) });
  assert.ok(!fs.existsSync(path.join(half.copy, 'P', 'bin')), 'a move that stopped leaves nothing behind');
  stops(/up\.txt may name/, { 'P/bin/up.txt': (top) => at(top).toUpperCase() });
  stops(/x\.zip may name/, { 'P/bin/x.zip': Buffer.from([0x50, 0x4b, 3, 4, 0]) });
  stops(/x\.gz may name/, { 'P/bin/x.gz': Buffer.from([0x1f, 0x8b, 8, 0]) });
  // 2026-12-23: a clean mention in a file that is no program, no debug file and no text was changed all the same.
  stops(/kind\.dat may name/, { 'P/bin/kind.dat': (top) => Buffer.concat([Buffer.from([1, 0]), Buffer.from(at(top))]) });
  stops(/wide\.dat may name/, { 'P/bin/wide.dat': (top) => Buffer.from(at(top), 'utf16le') });
  stops(/bytes\.dat may name/, { 'P/bin/bytes.dat': (top) => Buffer.concat([Buffer.from([0xff, 1]), Buffer.from(at(top))]) });
  stops(/other\.txt may name/, { 'P/bin/other.txt': path.join(KEY, '2', 'A.cs') });
  stops(/holds a link/, {}, (lead) => { fs.symlinkSync(put(fresh('away'), { 'x.txt': 'x' }), path.join(lead, 'P', 'bin', 'link'), 'junction'); });
  stops(/outside the bin folders/, {}, (lead) => fs.appendFileSync(path.join(lead, 'P', 'obj', 'P.csproj.FileListAbsolute.txt'), path.join(lead, 'out', 'P.dll') + '\n'));
  stops(/no list of its files/, {}, (lead) => fs.rmSync(path.join(lead, 'P', 'obj', 'P.csproj.FileListAbsolute.txt')));
  assert.ok(fs.existsSync(path.join(stops(/packages are not those/, {}, (lead, copy) => put(copy, { 'P/obj/P.csproj.nuget.g.props': 'others' })).copy, 'P', 'bin', 'old.txt')), 'a copy that takes nothing keeps its output');
  stops(/another length/, {}, () => {}, ['3', '10']);
});

test('[1.6.5 T] every kind of member body is switched and caught on the one build; a const, an attribute, a constructor call and a first value get their own', { skip }, () => {
  const seen = fresh('seen');
  const { repo, git } = tiny();
  const r = run([...ON_ONE_BUILD, ...OWN_BUILD, READS_SOURCE], { T_SEEN: seen });
  const all = ON_ONE_BUILD.length + OWN_BUILD.length + 1;
  prints(r, new RegExp(`ONE BUILD: ${ON_ONE_BUILD.length + 1} of ${all} break\\(s\\) are in one build`));
  for (const [name] of [...ON_ONE_BUILD, READS_SOURCE]) prints(r, new RegExp(`ran break ${name}: exit 1 \\(\\d+ s, on the one build\\)`));
  for (const [name] of OWN_BUILD) { prints(r, new RegExp(`${name} \\(it is not inside one member body\\)`)); prints(r, new RegExp(`ran break ${name}: exit 1 \\(\\d+ s\\)`)); }
  prints(r, new RegExp(`PROVED ✓ — ${all} break\\(s\\) caught, green on the fix`));
  assert.equal(r.status, 0, shown(r));
  // The runner's own notes: the ready runs built nothing, each had its own number, and none ran in the work folder.
  const runs = notesIn(seen);
  const ready = runs.filter((x) => x.ready);
  // The breaks with a build of their own keep their numbers, so those are missing here.
  const numbers = [...ON_ONE_BUILD.map((_, i) => i + 1), ON_ONE_BUILD.length + OWN_BUILD.length + 1];
  assert.deepEqual(ready.map((x) => Number(x.on)).sort((a, b) => a - b), [0, 0, ...numbers], 'no break on once in each copy, then each number once');
  for (const at of new Set(ready.map((x) => x.at))) assert.equal(ready.find((x) => x.at === at).on, '0', 'the run with no break on comes first in each copy');
  assert.ok(runs.every((x) => !fs.realpathSync.native(x.at).toLowerCase().startsWith(fs.realpathSync.native(repo).toLowerCase())), 'nothing ran in the work folder');
  assert.equal(git('status', '--porcelain', '--ignored'), '', 'the work folder is as it was');
});

test('[1.6.5 T] an invalid break is still invalid, and a break no test notices is judged by its own build', { skip }, () => {
  const rows = [...ON_ONE_BUILD.slice(0, 2), ...OTHERS.slice(1)];
  const r = run(rows);
  prints(r, /WrongType \(the compiler refuses it behind its switch\)/);
  prints(r, /Unread \(it leaves _spare unused\)/);
  prints(r, /BREAK INVALID ✗ WrongType: [\s\S]*?error CS0029/);
  prints(r, /BREAK INVALID ✗ Unread: [\s\S]*?error CS0414/);
  prints(r, /ran break NeverLooks: not caught on the one build; it runs again with its own build[\s\S]*ran break NeverLooks: exit 0 \(\d+ s\)/);
  prints(r, /BREAK ✗ NeverLooks: still pass/);
  prints(r, /ran break MatchesSource: not caught on the one build[\s\S]*BREAK ✗ MatchesSource: still pass/);
  prints(r, /LinesApart \(it changes the number of lines\)[\s\S]*BREAK ✗ LinesApart: still pass/);
  for (const [name] of ON_ONE_BUILD.slice(0, 2)) prints(r, new RegExp(`BREAK ✓ ${name}: all 1 named test\\(s\\) fail`));
  assert.equal(r.status, 1, shown(r));
});

test('[1.6.5 T] when the one build does not pass green\'s tests with no break on, none of its results count', { skip }, () => {
  const r = run(ON_ONE_BUILD.slice(2, 4), { T_TYPES: '1' });
  assert.equal((r.said.match(/ONE BUILD: copy \d: with no break on, it does not pass the same tests as the fixed tree/g) || []).length, 2, shown(r));
  assert.ok(!/on the one build\)/.test(r.said), shown(r));
  prints(r, /PROVED ✓ — 2 break\(s\) caught/);
});
