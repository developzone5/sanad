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
const suiteCover = need(choice, 'suiteCover', 'suite-choice.mjs'), suiteState = need(sanadTool, 'suiteState', 'sanad.mjs');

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
    for (const [f, text] of Object.entries(files)) { if (text === null) git('rm', '-q', f); else { fs.mkdirSync(path.dirname(path.join(top, f)), { recursive: true }); fs.writeFileSync(path.join(top, f), text); git('add', f); } }
    git('commit', '-qm', 'change');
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
    ['a changed file whose code no test names', { 'src/Shop/Report.cs': 'namespace Shop;\npublic class Report\n{\n    public int Rows() => 0;\n}\n' }, DOTNET, /^no test was found that covers the changed code$/],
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

test('[1.6.3 4] the chosen tests\' receipts cover the suite: the cover, the gate step and the ready check accept them', () => {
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
  const receipt = { runId: 'chosen-1', status: 'passed', executable: 'dotnet', args: narrow.slice(1), cwd: s.top, source: { treeBefore: tree, treeAfter: tree }, startedAt: new Date().toISOString() };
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
