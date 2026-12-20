import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-19 (owner, 1.6.3 item 4): "run the database tests that cover the changed code and its callers; run the whole
// suite only when the change touches shared or risky files (data access, migrations, auth, shared services) or when Sanad
// cannot tell what is affected. When unsure, run the whole suite. Say in one line which choice was made and why."
// suite-choice.mjs on a temp git repository of a small .NET shop (C# files only, no build): which tests a change picks, when
// the whole suite runs, the one line, and that the gate and the ready check accept the chosen tests' receipts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as sanadTool from '../scripts/sanad.mjs';
import { STEPS } from '../scripts/steps.mjs';

// The new exports are read through `need`, so on the old code this file still loads and each test fails by its own assertion.
const choice = await import('../scripts/suite-choice.mjs').catch(() => ({}));
const need = (m, name, where) => (...a) => { assert.equal(typeof m[name], 'function', `${where} exports ${name}`); return m[name](...a); };
const chooseSuite = need(choice, 'chooseSuite', 'suite-choice.mjs'), choiceLine = need(choice, 'choiceLine', 'suite-choice.mjs');
const namesMore = need(choice, 'namesMore', 'suite-choice.mjs'), suiteCover = need(choice, 'suiteCover', 'suite-choice.mjs'), suiteState = need(sanadTool, 'suiteState', 'sanad.mjs');

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-r163-suite-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const FILES = {
  'src/Shop/Shop.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>\n',
  'src/Shop/PriceCalc.cs': 'namespace Shop;\npublic class PriceCalc\n{\n    public int Total(int items) => items * 2;\n}\n',
  'src/Shop/Cart.cs': 'namespace Shop;\npublic class Cart\n{\n    public int Sum(PriceCalc calc) => calc.Total(3);\n}\n',
  'src/Shop/Label.cs': 'namespace Shop;\npublic class Label\n{\n    public string Text() => "label";\n}\n',
  'src/Shop/Data/OrderRepository.cs': 'namespace Shop.Data;\npublic class OrderRepository\n{\n    public int Count() => 0;\n}\n',
  'src/Shop/Migrations/Init.cs': 'namespace Shop.Migrations;\npublic class Init\n{\n    public void Up() { }\n}\n',
  'src/Shop/Auth/RoleRules.cs': 'namespace Shop.Auth;\npublic class RoleRules\n{\n    public bool Teacher() => true;\n}\n',
  'src/Shop/Shared/Clock.cs': 'namespace Shop.Shared;\npublic class Clock\n{\n    public int Now() => 0;\n}\n',
  'src/Shop/appsettings.json': '{ "Limit": 1 }\n',
  'tests/Shop.Tests/Shop.Tests.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>\n',
  'tests/Shop.Tests/PriceCalcTests.cs': 'using Shop;\nusing Xunit;\npublic class PriceCalcTests\n{\n    [Fact]\n    public void Doubles() => Assert.Equal(4, new PriceCalc().Total(2));\n}\n',
  'tests/Shop.Tests/CartTests.cs': 'using Shop;\nusing Xunit;\npublic class CartTests\n{\n    [Fact]\n    public void Sums() => Assert.Equal(6, new Cart().Sum(new PriceCalc()));\n}\n',
  'tests/Shop.Tests/LabelTests.cs': 'using Shop;\nusing Xunit;\npublic class LabelTests\n{\n    [Fact]\n    public void Says() => Assert.Equal("label", new Label().Text());\n}\n',
};
let n = 0;
function shop() {
  const top = path.join(root, `shop-${++n}`);
  for (const [f, text] of Object.entries(FILES)) { fs.mkdirSync(path.dirname(path.join(top, f)), { recursive: true }); fs.writeFileSync(path.join(top, f), text); }
  const git = (...a) => execFileSync('git', a, { cwd: top, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('add', '-A'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  // One change on top of the base: { file: new text | null (removed) }; returns the commit.
  const change = (files) => {
    for (const [f, text] of Object.entries(files)) { if (text === null) fs.rmSync(path.join(top, f)); else { fs.mkdirSync(path.dirname(path.join(top, f)), { recursive: true }); fs.writeFileSync(path.join(top, f), text); } }
    git('add', '-A'); git('commit', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  };
  return { top, base, git, change };
}
const DOTNET = ['dotnet', 'test'];
const edit = (f) => ({ [f]: FILES[f].replace(/\}\n$/, '    public int Extra() => 1;\n}\n') });

test('[1.6.3 4] a narrow change runs only the tests of the changed code and of its callers', () => {
  const s = shop();
  const to = s.change({ 'src/Shop/PriceCalc.cs': FILES['src/Shop/PriceCalc.cs'].replace('items * 2', 'items * 2 + 0') });
  const c = chooseSuite({ top: s.top, from: s.base, to, words: DOTNET });
  assert.equal(c.whole, false, c.why);
  // PriceCalcTests names the changed class; CartTests names Cart, a direct caller; LabelTests names neither.
  assert.deepEqual(c.tests, ['CartTests', 'PriceCalcTests']);
  assert.deepEqual(c.runs, [['dotnet', 'test', '--filter', 'FullyQualifiedName~CartTests|FullyQualifiedName~PriceCalcTests']]);
  assert.equal(choiceLine(c), 'TESTS CHOSEN: only the tests that cover the change — 2 test class(es) cover the changed code and its callers; no shared or risky file changed');
});

test('[1.6.3 4] data access, a migration, access rules and a shared service give the whole suite, with the reason', () => {
  for (const [file, why] of [['src/Shop/Data/OrderRepository.cs', 'data access'], ['src/Shop/Migrations/Init.cs', 'a migration'],
    ['src/Shop/Auth/RoleRules.cs', 'access rules'], ['src/Shop/Shared/Clock.cs', 'shared code']]) {
    const s = shop();
    const c = chooseSuite({ top: s.top, from: s.base, to: s.change(edit(file)), words: DOTNET });
    assert.equal(c.whole, true, file);
    assert.equal(c.why, `${file} is ${why}`);
    assert.deepEqual(c.runs, [], file);
    assert.equal(choiceLine(c), `TESTS CHOSEN: the whole suite — ${file} is ${why}`);
  }
  // A file that is risky by what it holds, whatever its name: a DbContext.
  const s = shop();
  const c = chooseSuite({ top: s.top, from: s.base, to: s.change({ 'src/Shop/Label.cs': 'namespace Shop;\npublic class Label : DbContext\n{\n    public string Text() => "label";\n}\n' }), words: DOTNET });
  assert.equal(c.whole, true);
  assert.equal(c.why, 'src/Shop/Label.cs holds data access');
});

test('[1.6.3 4] when Sanad cannot tell what is affected, the whole suite runs', () => {
  const cases = [
    ['a file that is not C# and not a page', { 'src/Shop/appsettings.json': '{ "Limit": 2 }\n' }, DOTNET, /^src\/Shop\/appsettings\.json changed, and Sanad cannot tell which tests read it$/],
    ['a removed file', { 'src/Shop/Label.cs': null }, DOTNET, /^src\/Shop\/Label\.cs was removed, so its callers can no longer be traced$/],
    ['a command that is not a plain dotnet test', edit('src/Shop/Label.cs'), ['npm', 'test'], /^the command is not a plain "dotnet test"/],
    ['a command that picks its tests already', edit('src/Shop/Label.cs'), ['dotnet', 'test', '--filter', 'Category=Fast'], /^the suite command already picks its tests$/],
    ['a changed file whose code no test names', { 'src/Shop/Report.cs': 'namespace Shop;\npublic class Report\n{\n    public int Rows() => 0;\n}\n' }, DOTNET, /^no test was found that covers src\/Shop\/Report\.cs$/],
  ];
  for (const [what, files, words, why] of cases) {
    const s = shop();
    const c = chooseSuite({ top: s.top, from: s.base, to: s.change(files), words });
    assert.equal(c.whole, true, what);
    assert.match(c.why, why, what);
    assert.match(choiceLine(c), /^TESTS CHOSEN: the whole suite — /, what);
  }
  // Two commits git cannot read: the whole suite.
  assert.equal(chooseSuite({ top: shop().top, from: 'f'.repeat(40), to: 'e'.repeat(40), words: DOTNET }).whole, true);
});

// 2026-12-20 (Codex attack on PR 117): each case gave a narrow choice that left out a test that fails, or no run at all.
const cls = (name, body, head = '') => `namespace Shop;\n${head}public class ${name}\n{\n    ${body}\n}\n`;
const unit = (name, body, mark = '[Fact]') => `using Shop;\nusing Xunit;\npublic class ${name}\n{\n    ${mark}\n    public void Runs() { ${body} }\n}\n`;

test('[1.6.3 4] callers are followed to the end: an indirect caller, and a partial class that shows the interface in another file', () => {
  const s = shop();
  // Till uses Cart, Cart uses PriceCalc: TillTests is two steps away.
  const base = s.change({
    'src/Shop/Till.cs': cls('Till', 'public int Pay(Cart cart) => cart.Sum(new());'),
    'tests/Shop.Tests/TillTests.cs': unit('TillTests', 'new Till();'),
    'src/Shop/Desk.cs': cls('Desk', 'public int Ask(PriceCalc calc) => calc.Total(1);').replace('public class', 'public partial class'),
    'src/Shop/Desk.Face.cs': cls('Desk : IDesk', '').replace('public class', 'public partial class'),
    'src/Shop/IDesk.cs': 'namespace Shop;\npublic interface IDesk { }\n',
    'tests/Shop.Tests/FaceTests.cs': unit('FaceTests', 'IDesk desk = null;'),
  });
  const c = chooseSuite({ top: s.top, from: base, to: s.change({ 'src/Shop/PriceCalc.cs': FILES['src/Shop/PriceCalc.cs'].replace('items * 2', 'items * 3') }), words: DOTNET });
  assert.equal(c.whole, false, c.why);
  assert.deepEqual(c.tests, ['CartTests', 'FaceTests', 'PriceCalcTests', 'TillTests']);
});

test('[1.6.3 4] every changed product file needs a test of its own: a covered file never hides one that no test reaches', () => {
  const s = shop();
  const c = chooseSuite({ top: s.top, from: s.base, to: s.change({ 'src/Shop/PriceCalc.cs': FILES['src/Shop/PriceCalc.cs'].replace('items * 2', 'items * 3'), 'src/Shop/Tax.cs': cls('Tax', 'public int Rate() => 5;') }), words: DOTNET });
  assert.equal(c.whole, true);
  assert.equal(c.why, 'no test was found that covers src/Shop/Tax.cs');
});

test('[1.6.3 4] a migration, a data file and a page the code or a project reads are never "prose or a page file"', () => {
  const s = shop();
  const base = s.change({ 'package.json': '{}\n', 'db/App/App.csproj': '<Project></Project>\n', 'docs/guide.md': '# Guide\n', 'docs/terms.md': '# Terms\n', 'src/Shop/Terms.cs': cls('Terms', 'public string File() => "docs/terms.md";'),
    'tests/data/rates.txt': '5\n', 'site/view.js': 'one\n' });
  for (const [file, why] of [['db/Migrations/001.sql', /^db\/Migrations\/001\.sql is a migration$/], ['tests/data/rates.txt', /^tests\/data\/rates\.txt changed, and Sanad cannot tell which tests read it$/],
    ['tests/data/sample.md', /cannot tell which tests read it$/], ['docs/terms.md', /cannot tell which tests read it$/], ['config/limits.json', /cannot tell which tests read it$/]]) {
    s.git('checkout', '-q', '--detach', base);
    const c = chooseSuite({ top: s.top, from: base, to: s.change({ [file]: 'changed\n' }), words: DOTNET });
    assert.equal(c.whole, true, file);
    assert.match(c.why, why, file);
  }
  // Real prose and a page file that nothing in C# names still run nothing of this suite.
  s.git('checkout', '-q', '--detach', base);
  const none = chooseSuite({ top: s.top, from: base, to: s.change({ 'docs/guide.md': '# New guide\n', 'site/view.js': 'two\n' }), words: DOTNET });
  assert.equal(none.whole, false, none.why);
  assert.deepEqual(none.runs, []);
});

test('[1.6.3 4] an access rule added, changed or taken away gives the whole suite; a file that only keeps its rule does not', () => {
  const s = shop();
  const label = (head, text = 'label') => cls('Label', `public string Text() => "${text}";`, head);
  const open = s.base, closed = s.change({ 'src/Shop/Label.cs': label('[Authorize(Roles = "Teacher")]\n') });
  const other = s.change({ 'src/Shop/Label.cs': label('[Authorize(Roles = "Student")]\n') }), same = s.change({ 'src/Shop/Label.cs': label('[Authorize(Roles = "Student")]\n', 'new') });
  for (const [from, to] of [[open, closed], [closed, other], [closed, open]]) {
    const c = chooseSuite({ top: s.top, from, to, words: DOTNET });
    assert.equal(c.whole, true);
    assert.equal(c.why, 'src/Shop/Label.cs changes an access rule');
  }
  const kept = chooseSuite({ top: s.top, from: other, to: same, words: DOTNET });
  assert.equal(kept.whole, false, kept.why);
  assert.deepEqual(kept.tests, ['LabelTests']);
  // A file that was data access before the change is risky too.
  const was = s.change({ 'src/Shop/Label.cs': cls('Label : DbContext', 'public string Text() => "label";') });
  assert.equal(chooseSuite({ top: s.top, from: was, to: s.change({ 'src/Shop/Label.cs': label('') }), words: DOTNET }).why, 'src/Shop/Label.cs holds data access');
});

test('[1.6.3 4] a test is seen by a qualified mark, a mark in a list, and a mark of the repository\'s own', () => {
  const s = shop();
  const base = s.change({
    'tests/Shop.Tests/DbA.cs': unit('DbA', 'new Label();', '[Xunit.Fact]'),
    'tests/Shop.Tests/DbB.cs': unit('DbB', 'new Label();', '[Trait("Kind", "Db"), Fact(Skip = null)]'),
    'tests/Shop.Tests/DbC.cs': unit('DbC', 'new Label();', '[NeedsDatabase]'),
    'tests/Shop.Tests/NeedsDatabaseAttribute.cs': 'using Xunit;\npublic sealed class NeedsDatabaseAttribute : FactAttribute { }\n',
  });
  const c = chooseSuite({ top: s.top, from: base, to: s.change({ 'src/Shop/Label.cs': FILES['src/Shop/Label.cs'].replace('"label"', '"new"') }), words: DOTNET });
  assert.equal(c.whole, false, c.why);
  assert.deepEqual(c.tests, ['DbA', 'DbB', 'DbC', 'LabelTests']);
});

// 2026-12-20 (Codex, second read of PR 117): the same family again, so each case takes the plain safe answer.
test('[1.6.3 4] an access rule moved from one action to another is a changed rule, also on several lines, in a body and on a route', () => {
  const desk = (pay, view) => cls('Desk', `${pay}\n    public int Pay() => 1;\n    ${view}\n    public int View() => 2;`);
  const list = '[Authorize(\n        Roles = "Teacher")]';
  const body = (a, b) => cls('Desk', `public int Pay()\n    {\n        ${a}\n        return 1;\n    }\n    public int View()\n    {\n        ${b}\n        return 2;\n    }`);
  const routes = (a, b) => cls('Desk', `public void Map(App app)\n    {\n        app.MapGet("/pay", Pay)\n            ${a};\n        app.MapGet("/view", View)\n            ${b};\n    }`);
  for (const [from, to] of [[desk('[Authorize]', ''), desk('', '[Authorize]')], [desk(list, ''), desk('', list)],
    [body('if (!User.IsInRole("A")) return 0;', ''), body('', 'if (!User.IsInRole("A")) return 0;')], [routes('.RequireAuthorization()', '.WithName("v")'), routes('.WithName("v")', '.RequireAuthorization()')]]) {
    const s = shop();
    const base = s.change({ 'src/Shop/Desk.cs': from, 'tests/Shop.Tests/DeskTests.cs': unit('DeskTests', 'new Desk();') });
    assert.equal(chooseSuite({ top: s.top, from: base, to: s.change({ 'src/Shop/Desk.cs': to }), words: DOTNET }).why, 'src/Shop/Desk.cs changes an access rule', to);
    // The rules stay where they are: the tests of the file are enough.
    const kept = chooseSuite({ top: s.top, from: s.git('rev-parse', 'HEAD'), to: s.change({ 'src/Shop/Desk.cs': to.replace('class Desk\n{', 'class Desk\n{\n    private int more = 3;') }), words: DOTNET });
    assert.equal(kept.whole, false, kept.why);
  }
});

test('[1.6.3 4] a test under a renamed mark or a mark on two lines is picked; one under a mark Sanad cannot read gives the whole suite', () => {
  const s = shop();
  const base = s.change({
    'tests/Shop.Tests/Marks.cs': 'global using CheckIt = Xunit.FactAttribute;\n',
    'tests/Shop.Tests/ByAlias.cs': unit('ByAlias', 'new Label();', '[CheckIt]'),
    'tests/Shop.Tests/ByLines.cs': unit('ByLines', 'new Label();', '[Xunit\n        .Fact]'),
    'tests/Shop.Tests/LabelBase.cs': 'namespace Shop;\npublic class LabelBase\n{\n    [SetUp]\n    public void Start() { new Label(); }\n}\n',
  });
  const label = { 'src/Shop/Label.cs': FILES['src/Shop/Label.cs'].replace('"label"', '"new"') };
  const c = chooseSuite({ top: s.top, from: base, to: s.change(label), words: DOTNET });
  assert.equal(c.whole, false, c.why);
  assert.deepEqual(c.tests, ['ByAlias', 'ByLines', 'LabelTests']);
  const odd = s.change({ 'tests/Shop.Tests/Odd.cs': unit('Odd', 'new Label();', '[FromThePackage]') });
  const d = chooseSuite({ top: s.top, from: odd, to: s.change({ 'src/Shop/Label.cs': FILES['src/Shop/Label.cs'] }), words: DOTNET });
  assert.equal(d.why, 'tests/Shop.Tests/Odd.cs covers the change, and Sanad cannot read which tests it holds');
});

test('[1.6.3 4] members of a changed type used everywhere without its name give the whole suite', () => {
  const users = { 'src/Shop/Store.cs': cls('Store', 'public int Ask() => Value;'), 'src/Shop/Rate.cs': cls('Rate', 'public static int Value = 1;'), 'tests/Shop.Tests/RateTests.cs': unit('RateTests', 'new Rate();') };
  for (const open of [{ 'src/Shop/Names.cs': 'global using static Shop.Rate;\n' }, { 'src/Shop/Names.cs': 'global using R = Shop.Rate;\n' },
    { 'src/Shop/Shop.csproj': '<Project>\n  <ItemGroup><Using Include="Shop.Rate" Static="true" /></ItemGroup>\n</Project>\n' }]) {
    const s = shop();
    const base = s.change({ ...users, ...open });
    const c = chooseSuite({ top: s.top, from: base, to: s.change({ 'src/Shop/Rate.cs': cls('Rate', 'public static int Value = 2;') }), words: DOTNET });
    assert.equal(c.why, 'Rate is used without its name in the whole project (a global using), so its callers cannot be traced', JSON.stringify(open));
    // A change that does not reach that type is not held by it.
    const other = chooseSuite({ top: s.top, from: s.git('rev-parse', 'HEAD'), to: s.change({ 'src/Shop/Label.cs': FILES['src/Shop/Label.cs'].replace('"label"', '"new"') }), words: DOTNET });
    assert.equal(other.whole, false, other.why);
  }
});

test('[1.6.3 4] a data file in a page folder is not a page file, at any depth', () => {
  const s = shop();
  const base = s.change({ 'client/package.json': '{}\n', 'client/data/price.txt': '1\n', 'client/src/app.ts': 'one\n', 'client/src/ar.json': '{}\n' });
  for (const file of ['client/data/price.txt', 'client/src/ar.json']) {
    s.git('checkout', '-q', '--detach', base);
    assert.equal(chooseSuite({ top: s.top, from: base, to: s.change({ [file]: 'changed\n' }), words: DOTNET }).why, `${file} changed, and Sanad cannot tell which tests read it`);
  }
  s.git('checkout', '-q', '--detach', base);
  assert.deepEqual(chooseSuite({ top: s.top, from: base, to: s.change({ 'client/src/app.ts': 'two\n' }), words: DOTNET }).runs, []);
});

test('[1.6.3 4] a test that only drives some page over HTTP is no cover of a changed controller; one that asks for its route is', () => {
  const s = shop();
  const files = { 'src/Shop/OrdersController.cs': cls('OrdersController : ControllerBase', 'public int Get() => 1;'), 'tests/Shop.Tests/HealthTests.cs': unit('HealthTests', 'CreateClient().Get("/health");') };
  const base = s.change(files), next = { 'src/Shop/OrdersController.cs': files['src/Shop/OrdersController.cs'].replace('=> 1', '=> 2') };
  assert.equal(chooseSuite({ top: s.top, from: base, to: s.change(next), words: DOTNET }).why, 'no test was found that covers src/Shop/OrdersController.cs');
  s.git('checkout', '-q', '--detach', base);
  const asked = s.change({ 'tests/Shop.Tests/ApiTests.cs': unit('ApiTests', 'CreateClient().Get("/api/orders/1");') });
  const c = chooseSuite({ top: s.top, from: asked, to: s.change(next), words: DOTNET });
  assert.equal(c.whole, false, c.why);
  assert.deepEqual(c.tests, ['ApiTests', 'HealthTests']);
  // 2026-12-20 (last Codex read): another route that only starts with the same word is not its route.
  s.git('checkout', '-q', '--detach', base);
  const near = s.change({ 'tests/Shop.Tests/OldTests.cs': unit('OldTests', 'CreateClient().Get("/orders-archive");') });
  assert.equal(chooseSuite({ top: s.top, from: near, to: s.change(next), words: DOTNET }).why, 'no test was found that covers src/Shop/OrdersController.cs');
});

// 2026-12-20 (last Codex read of PR 117).
test('[1.6.3 4] an access rule written over more than one line is read whole; a global using of a test helper hides its users', () => {
  const s = shop(), desk = (role) => `namespace Shop;\npublic class Desk\n{\n    [Authorize(\n        Roles =\n            "${role}")]\n    public int Open() => 1;\n}\n`;
  const base = s.change({ 'src/Shop/Desk.cs': desk('Admin'), 'tests/Shop.Tests/DeskTests.cs': unit('DeskTests', 'new Desk();') });
  assert.equal(chooseSuite({ top: s.top, from: base, to: s.change({ 'src/Shop/Desk.cs': desk('Guest') }), words: DOTNET }).why, 'src/Shop/Desk.cs changes an access rule');
  const h = shop(), price = (n) => cls('Price', `public static int Value = ${n};`);
  const from = h.change({ 'src/Shop/Price.cs': price(1), 'tests/Shop.Tests/PriceTests.cs': unit('PriceTests', 'new Price();'), 'tests/Shop.Tests/TestPrices.cs': cls('TestPrices', 'public static int Total() => Price.Value;'),
    'tests/Shop.Tests/Names.cs': 'global using static Shop.TestPrices;\n', 'tests/Shop.Tests/PaymentTests.cs': unit('PaymentTests', 'Assert.Equal(1, Total());') });
  assert.equal(chooseSuite({ top: h.top, from, to: h.change({ 'src/Shop/Price.cs': price(2) }), words: DOTNET }).why, 'TestPrices is used without its name in the whole project (a global using), so its callers cannot be traced');
});

test('[1.6.3 2] a break that makes a new name out of an old one names something its file does not name', () => {
  const text = 'public class Order { public int Price() => Tier1.Value; }';
  assert.equal(namesMore(text.replace('1', '2'), text), true, 'Tier1 became Tier2');
  assert.equal(namesMore(text.replace('Tier1.Value', '41'), text), false);
  assert.equal(namesMore(text.replace('Tier1.Value', 'Price()'), text), false);
  assert.equal(namesMore(text.replace('Tier1', 'سعر'), text), true);
  assert.equal(namesMore('// سعر\n' + text.replace('Tier1.Value', '1.5m'), text), false, 'a comment and a number name nothing');
});

test('[1.6.3 4] of a choice split into two runs, the run that passed is not due again', () => {
  const s = shop();
  const many = {};
  for (let i = 0; i < 160; i++) many[`tests/Shop.Tests/Many${i}.cs`] = unit(`ALongNameForATestClassNumber${i}`, 'new Label();');
  const base = s.change(many), to = s.change({ 'src/Shop/Label.cs': FILES['src/Shop/Label.cs'].replace('"label"', '"new"') });
  const runs = chooseSuite({ top: s.top, from: base, to, words: DOTNET }).runs;
  assert.equal(runs.length, 2);
  const got = suiteCover({ top: s.top, base, to, words: DOTNET, passed: (w, at) => (at === to && JSON.stringify(w) === JSON.stringify(runs[0]) ? { runId: 'first' } : null) });
  assert.equal(got.done, false);
  assert.deepEqual(got.due, [runs[1]]);
});

test('[1.6.3 4] the chosen tests\' receipts cover the suite:the cover, the gate step and the ready check accept them', () => {
  const s = shop();
  const to = s.change({ 'src/Shop/PriceCalc.cs': FILES['src/Shop/PriceCalc.cs'].replace('items * 2', 'items * 2 + 0') });
  const tree = s.git('rev-parse', `${to}^{tree}`);
  const narrow = ['dotnet', 'test', '--filter', 'FullyQualifiedName~CartTests|FullyQualifiedName~PriceCalcTests'];
  const passedOnly = (want) => (words, at) => (at === tree && JSON.stringify(words) === JSON.stringify(want) ? { runId: 'r-' + words.length } : null);
  // Nothing passed yet: the chosen run is due, and the line says which and why.
  const none = suiteCover({ top: s.top, base: s.base, to: tree, words: DOTNET, passed: () => null });
  assert.equal(none.done, false);
  assert.deepEqual(none.due, [narrow]);
  assert.match(none.line, /^TESTS CHOSEN: only the tests that cover the change/);
  // The chosen run passed on this tree: covered, with its receipt.
  const got = suiteCover({ top: s.top, base: s.base, to: tree, words: DOTNET, passed: passedOnly(narrow) });
  assert.equal(got.done, true);
  assert.deepEqual(got.receipts, [{ runId: 'r-4' }]);
  // The whole suite's own receipt always counts too.
  assert.equal(suiteCover({ top: s.top, base: s.base, to: tree, words: DOTNET, passed: passedOnly(DOTNET) }).done, true);
  // A receipt of the chosen run on another tree does not.
  assert.equal(suiteCover({ top: s.top, base: s.base, to: tree, words: DOTNET, passed: (w, at) => (at !== tree ? { runId: 'x' } : null) }).done, false);

  // The ready check's reading (sanad.mjs suiteState): a real receipt of the chosen command, on this tree, from the repo folder.
  const stdout = path.join(root, 'chosen-1.log');
  fs.writeFileSync(stdout, 'Passed!  - Failed:     0, Passed:     2, Skipped:     0, Total:     2, Duration: 1 ms - Shop.Tests.dll (net8.0)\n');
  const receipt = { runId: 'chosen-1', stdout, status: 'passed', executable: 'dotnet', args: narrow.slice(1), cwd: s.top, source: { treeBefore: tree, treeAfter: tree }, startedAt: new Date().toISOString() };
  const state = suiteState({ top: s.top, task: {}, mark: 'dotnet test', base: s.base, tree, receipts: [receipt] });
  assert.ok(state && state.done, JSON.stringify(state));
  assert.deepEqual(state.receipts.map((r) => r.runId), ['chosen-1']);
  // A receipt of another command (a test class left out) does not cover it.
  const other = { ...receipt, runId: 'other-1', args: ['test', '--filter', 'FullyQualifiedName~PriceCalcTests'] };
  assert.equal(suiteState({ top: s.top, task: {}, mark: 'dotnet test', base: s.base, tree, receipts: [other] }).done, false);

  // The gate step is done by the chosen tests' cover, as by the whole suite's receipt.
  const gate = STEPS.find((x) => x.id === 'gate');
  const facts = (suite) => ({ quick: false, pushed: false, suite: { done: false, receipt: null, ci: '', ...suite } });
  assert.equal(Boolean(gate.done(facts({ covered: true }))), true);
  assert.equal(Boolean(gate.done(facts({ covered: false }))), false);
});
