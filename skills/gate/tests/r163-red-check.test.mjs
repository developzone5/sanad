// 2026-12-19 (owner, 1.6.3 item 2): "while reviews and fixes are still possible, run only the tests of the changed code. The
// full suites and the final proofs start once, after the last review round passes and no fix is pending, on the final
// commit. If a fix comes after that, only the affected parts rerun."
//   - red-proof.mjs --red-check: before the last review, the new tests on the old code and on the fix, no break; it writes
//     no proof entry, so it never counts as the proof, and its passing run is saved for the steps (redChecked).
//   - the whole proof after a later fix keeps each break an earlier full proof caught when the change since cannot affect it
//     (red-proof.mjs carriedOver): a Node test by the load record of that tree, a .NET test by the tests that cover the change.
// Temp repositories, a temp state folder and a session log of this test's own (SANAD_PROJECTS_DIR); a fake `dotnet` (Node
// under that name, a preload of this test's own) for the .NET case.
import './safe-env.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as record from '../scripts/proof-record.mjs';

const { readRecord, codeFingerprint } = record;
// The new export is read through this, so on the old code this file still loads and each test fails by its own assertion.
const redChecked = (...a) => { assert.equal(typeof record.redChecked, 'function', 'proof-record.mjs exports redChecked'); return record.redChecked(...a); };

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const script = path.join(scripts, 'red-proof.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r163-red-check-')));
const state = path.join(root, 'state'), projects = path.join(root, 'projects');
fs.mkdirSync(state); fs.mkdirSync(projects);
process.env.SANAD_STATE_DIR = state;
const env = (extra = {}) => {
  const e = { ...process.env, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: projects, CLAUDE_CODE_SESSION_ID: '', ...extra };
  delete e.NODE_TEST_CONTEXT;
  return e;
};
const repos = [];
const run = (args, extra = {}) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, timeout: 180000, env: env(extra) });
after(() => {
  for (const repo of repos) run(['--repo', repo, '--drop-copies']);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
let calls = 0;
// An earlier red-proof run's output in this session's log, the way the host writes it: the call, then its result.
function logRun(repo, stdout) {
  const folder = path.join(projects, path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const id = 'toolu_' + (++calls);
  fs.appendFileSync(path.join(folder, 's1.jsonl'), [
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'node red-proof.mjs --breaks b.json -- node check.cjs' } }] } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: stdout }] }, toolUseResult: { stdout, stderr: '' } }), ''].join('\n'));
}
let n = 0;
function repoOf(name) {
  const repo = path.join(root, `${name}-${++n}`);
  fs.mkdirSync(repo, { recursive: true });
  repos.push(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: env() }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  return { repo, git, write };
}

// ---- --red-check ------------------------------------------------------------------------------------------------------

// main holds the bug (1); the task fixes it (2) and adds two tests; check.cjs fails each new test whose rule is off, in
// vitest's words. `weak`: the second new test does not fail on the old code.
function redFixture({ weak = false } = {}) {
  const r = repoOf('red');
  const it = (title) => `  it('${title}', () => {});\n`;
  r.write('app.cjs', 'module.exports = 1;\n');
  r.write('app.test.cjs', `describe('app', () => {\n${it('older test')}});\n`);
  r.write('check.cjs', [
    'const nl = String.fromCharCode(10);',
    'if (require("./app.cjs") !== 2) {',
    '  const out = [" FAIL  app.test.cjs > app > keeps the total", "AssertionError: expected 1 to be 2"];',
    `  ${weak ? '' : 'out.push(" FAIL  app.test.cjs > app > shows the label", "AssertionError: expected 1 to be 2");'}`,
    '  console.log(out.join(nl)); process.exit(1);',
    '}',
    'process.exit(0);', ''].join('\n'));
  r.git('add', '-A'); r.git('commit', '-qm', 'base');
  r.git('checkout', '-q', '-b', 'task');
  r.write('app.cjs', 'module.exports = 2;\n');
  r.write('app.test.cjs', `describe('app', () => {\n${it('older test')}${it('keeps the total')}${it('shows the label')}});\n`);
  r.git('add', '-A'); r.git('commit', '-qm', 'fix');
  const check = (...extra) => run(['--repo', r.repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', ...extra, '--', process.execPath, 'check.cjs']);
  return { ...r, check };
}

test('[1.6.3 2] --red-check runs the new tests on the old code and on the fix, no break, and is never the proof', () => {
  const f = redFixture();
  const r = f.check('--red-check');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST ✓ keeps the total: old code RED/);
  assert.match(r.stdout, /TEST ✓ shows the label: old code RED/);
  assert.match(r.stdout, /^RED-PROOF: RED CHECK ✓ — the new tests fail on the old code and pass on the fix; no break ran: the whole proof runs once, on the final commit, after the last review; files restored\.$/m);
  assert.doesNotMatch(r.stdout, /PROVED|BREAK /);
  // No proof entry is written: nothing that reads the proof (ready, the push guard) counts it. Its passing run is saved,
  // so the steps print it once per code.
  const rec = readRecord(f.repo);
  assert.deepEqual(Object.keys(rec?.entries || {}), []);
  assert.equal(redChecked(rec, [process.execPath, 'check.cjs'], '', codeFingerprint(f.repo)), true);
});

test('[1.6.3 2] --red-check names a new test the old code does not fail, and leaves it to the break proof of the final commit', () => {
  const f = redFixture({ weak: true });
  const r = f.check('--red-check');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST ✓ keeps the total: old code RED/);
  assert.match(r.stdout, /TEST OPEN ◦ shows the label: no failing result of its own on the old code; the break plan needs a break whose mustFail names it/);
  assert.match(r.stdout, /^RED-PROOF: RED CHECK ✓ /m);
});

test('[1.6.3 2] --red-check is refused with a break plan, with --strict-tests, or without --old and --then-green; nothing runs', () => {
  const f = redFixture();
  const breaks = path.join(root, 'red-breaks.json');
  fs.writeFileSync(breaks, JSON.stringify([{ name: 'total off', file: 'app.cjs', find: '2', put: '1', mustFail: ['keeps the total'] }]));
  const refused = /^RED-PROOF: --red-check needs --old with --files and --then-green, and takes no --breaks and no --strict-tests\. Nothing ran\.$/m;
  for (const extra of [['--red-check', '--breaks', breaks], ['--red-check', '--strict-tests']]) {
    const r = f.check(...extra);
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stdout + r.stderr, refused, extra.join(' '));
  }
  const bare = run(['--repo', f.repo, '--base', 'main', '--red-check', '--', process.execPath, 'check.cjs']);
  assert.notEqual(bare.status, 0, bare.stdout);
  assert.match(bare.stdout + bare.stderr, refused);
  assert.deepEqual(Object.keys(readRecord(f.repo)?.entries || {}), []);
});

// ---- breaks carried over a later fix: Node ---------------------------------------------------------------------------

const RULES = ['price', 'cart', 'label', 'ship'];
// Four rules, one test file each; cart loads price. check.cjs fails the test of each rule that is off, in vitest's words.
function nodeShop() {
  const r = repoOf('node-shop');
  r.write('src/price.cjs', 'module.exports = { on: true };\n');
  r.write('src/cart.cjs', "const price = require('./price.cjs');\nmodule.exports = { on: true, price };\n");
  r.write('src/label.cjs', 'module.exports = { on: true };\n');
  r.write('src/ship.cjs', 'module.exports = { on: true };\n');
  r.write('check.cjs', [
    'const fs = require("node:fs"), path = require("node:path");',
    'const fails = [];',
    `for (const r of ${JSON.stringify(RULES)}) {`,
    '  if (!fs.readFileSync(path.join(__dirname, "src", r + ".cjs"), "utf8").includes("on: true")) fails.push(" FAIL  test/" + r + ".test.cjs > rules > " + r + " holds", "AssertionError: expected false to be true");',
    '}',
    'if (fails.length) { console.log(fails.join("\\n")); process.exit(1); }',
    'console.log("Tests  4 passed (4)");', ''].join('\n'));
  r.git('add', '-A'); r.git('commit', '-qm', 'rules');
  // The task adds the four tests: the caught tests of each break are tests of this change.
  r.git('checkout', '-q', '-b', 'task');
  for (const k of RULES) r.write(`test/${k}.test.cjs`, `const { describe, it } = require('node:test');\nconst rule = require('../src/${k}.cjs');\ndescribe('rules', () => {\n  it('${k} holds', () => { if (!rule.on) throw new Error('off'); });\n});\n`);
  r.git('add', '-A'); r.git('commit', '-qm', 'test: the rules');
  const breaks = path.join(root, `node-breaks-${n}.json`);
  fs.writeFileSync(breaks, JSON.stringify(RULES.map((k) => ({ name: `${k} off`, file: `src/${k}.cjs`, find: 'on: true', put: 'on: false', mustFail: [`${k} holds`] }))));
  const proof = () => run(['--repo', r.repo, '--local', '--base', 'main', '--breaks', breaks, '--then-green', '--parallel', '2', '--', process.execPath, 'check.cjs']);
  // The load record of the tree as it is now (rerun-scope.mjs --record): the files each Node test file loaded.
  const loads = () => {
    const out = spawnSync(process.execPath, [path.join(scripts, 'rerun-scope.mjs'), '--record', '--repo', r.repo, '--', process.execPath, '--test', ...RULES.map((k) => `test/${k}.test.cjs`)], { cwd: r.repo, encoding: 'utf8', windowsHide: true, env: env() });
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.match(out.stdout + out.stderr, /^LOAD RECORD: saved for tree /m);
  };
  return { ...r, proof, loads };
}

test('[1.6.3 2] Node: after a later fix the whole proof keeps each break the change cannot affect, by the load record, and runs the rest', () => {
  const s = nodeShop();
  s.loads();
  const first = s.proof();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /^RED-PROOF: PROVED ✓ — 4 break\(s\) caught, green on the fix/m);
  logRun(s.repo, first.stdout);
  const earlier = s.git('rev-parse', 'HEAD^{tree}');
  // A fix after the last review: the label rule's file only. No other test loads it.
  s.write('src/label.cjs', 'module.exports = { on: true }; // worded\n');
  s.git('commit', '-qam', 'fix: word the label');
  s.loads();   // the passing test run of this commit leaves its own load record
  const again = s.proof();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /^RESUMED 3 of 4 breaks from saved results; 3 of them caught on an earlier commit, and the change since cannot affect them; running the other 1/m);
  for (const k of ['price', 'cart', 'ship']) assert.match(again.stdout, new RegExp(`BREAK ✓ ${k} off: caught on an earlier commit \\(tree [0-9a-f]{10}\\), and the change since cannot affect it \\(saved result, not run again\\)`));
  assert.match(again.stdout, /BREAK ✓ label off: all 1 named test\(s\) fail/);
  assert.match(again.stdout, /^RED-PROOF: PROVED ✓ — 4 break\(s\) caught, green on the fix/m);
  assert.match(again.stdout, new RegExp(`caught on an earlier commit \\(tree ${earlier.slice(0, 10)}\\)`), 'the tree it was caught on');
  logRun(s.repo, again.stdout);
  // A fix of the price rule: cart loads price, so both run again; label (caught on the last commit) and ship stay.
  s.write('src/price.cjs', 'module.exports = { on: true }; // rounded\n');
  s.git('commit', '-qam', 'fix: round the price');
  const third = s.proof();
  assert.equal(third.status, 0, third.stdout + third.stderr);
  assert.match(third.stdout, /^RESUMED 2 of 4 breaks from saved results; 2 of them caught on an earlier commit, and the change since cannot affect them; running the other 2/m);
  assert.match(third.stdout, /BREAK ✓ price off: all 1 named test\(s\) fail/);
  assert.match(third.stdout, /BREAK ✓ cart off: all 1 named test\(s\) fail/);
});

test('[1.6.3 2] Node: with no load record of the earlier tree, or no line of the session log, every break runs again', () => {
  const s = nodeShop();
  const first = s.proof();   // no load record
  assert.equal(first.status, 0, first.stdout + first.stderr);
  logRun(s.repo, first.stdout);
  s.write('src/label.cjs', 'module.exports = { on: true }; // worded\n');
  s.git('commit', '-qam', 'fix: word the label');
  const again = s.proof();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.doesNotMatch(again.stdout, /RESUMED|caught on an earlier commit/);
  // A load record, but the session log does not show the earlier run: nothing is carried.
  const t = nodeShop();
  t.loads();
  assert.equal(t.proof().status, 0);
  t.write('src/label.cjs', 'module.exports = { on: true }; // worded\n');
  t.git('commit', '-qam', 'fix: word the label');
  assert.doesNotMatch(t.proof().stdout, /caught on an earlier commit/);
});

// ---- breaks carried over a later fix: .NET ---------------------------------------------------------------------------

// A fake `dotnet`: Node under that name, with a preload that acts as `dotnet test` on the C# rule files of the folder it
// runs in. A rule whose file does not hold "On = true" fails its test, in dotnet's own words; --list-tests lists them.
const fakeDotnet = (() => {
  const dir = path.join(root, 'fake-dotnet');
  fs.mkdirSync(dir);
  const exe = path.join(dir, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
  try { fs.linkSync(process.execPath, exe); } catch { fs.copyFileSync(process.execPath, exe); }
  if (process.platform !== 'win32') fs.chmodSync(exe, 0o755);
  const preload = path.join(dir, 'fake-dotnet.cjs');
  fs.writeFileSync(preload, [
    'const fs = require("node:fs"), path = require("node:path");',
    'if (/^dotnet(?:\\.exe)?$/i.test(path.basename(process.execPath))) {',
    '  const rules = ["Price", "Cart", "Label", "Ship"];',
    '  const name = (r) => "Shop.Tests." + r + "Tests." + r + "Holds";',
    '  if (process.argv.includes("--list-tests")) { fs.writeSync(1, "The following Tests are available:\\n" + rules.map((r) => "    " + r + "Holds").join("\\n") + "\\n"); process.exit(0); }',
    '  const off = rules.filter((r) => !fs.readFileSync(path.join("src", "Shop", r + ".cs"), "utf8").includes("On = true"));',
    '  const out = off.flatMap((r) => ["  Failed " + name(r) + " [1 ms]", "  Error Message:", "   Assert.True() Failure", "  Stack Trace:", "     at Shop.Tests." + r + "Tests." + r + "Holds() in /src/tests/" + r + "Tests.cs:line 6"]);',
    '  out.push((off.length ? "Failed!" : "Passed!") + "  - Failed:     " + off.length + ", Passed:     " + (rules.length - off.length) + ", Skipped:     0, Total:     " + rules.length + ", Duration: 1 ms - Shop.Tests.dll (net8.0)");',
    '  fs.writeSync(1, out.join("\\n") + "\\n");',
    '  process.exit(off.length ? 1 : 0);',
    '}', ''].join('\n'));
  return { exe, nodeOptions: `--require "${preload.replace(/\\/g, '/')}"` };
})();

function dotnetShop() {
  const r = repoOf('dotnet-shop');
  r.write('src/Shop/Shop.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>\n');
  r.write('src/Shop/Price.cs', 'namespace Shop;\npublic class Price\n{\n    public bool On = true;\n}\n');
  r.write('src/Shop/Cart.cs', 'namespace Shop;\npublic class Cart\n{\n    public bool On = true;\n    public Price Rate = new Price();\n}\n');
  r.write('src/Shop/Label.cs', 'namespace Shop;\npublic class Label\n{\n    public bool On = true;\n}\n');
  r.write('src/Shop/Ship.cs', 'namespace Shop;\npublic class Ship\n{\n    public bool On = true;\n}\n');
  r.write('tests/Shop.Tests/Shop.Tests.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>\n');
  r.git('add', '-A'); r.git('commit', '-qm', 'rules');
  // The task adds the four tests: the caught tests of each break are tests of this change.
  r.git('checkout', '-q', '-b', 'task');
  for (const k of ['Price', 'Cart', 'Label', 'Ship']) r.write(`tests/Shop.Tests/${k}Tests.cs`, `using Shop;\nusing Xunit;\nnamespace Shop.Tests;\npublic class ${k}Tests\n{\n    [Fact]\n    public void ${k}Holds() => Assert.True(new ${k}().On);\n}\n`);
  r.git('add', '-A'); r.git('commit', '-qm', 'test: the rules');
  const breaks = path.join(root, `dotnet-breaks-${n}.json`);
  fs.writeFileSync(breaks, JSON.stringify(['Price', 'Cart', 'Label', 'Ship'].map((k) => ({ name: `${k} off`, file: `src/Shop/${k}.cs`, find: 'On = true', put: 'On = false', mustFail: [`${k}Holds`] }))));
  const proof = () => run(['--repo', r.repo, '--local', '--base', 'main', '--breaks', breaks, '--then-green', '--parallel', '2', '--', fakeDotnet.exe, 'test', 'tests/Shop.Tests/Shop.Tests.csproj'], { NODE_OPTIONS: fakeDotnet.nodeOptions });
  return { ...r, proof };
}

test('[1.6.3 2] .NET: after a later fix the whole proof keeps each break no test of the change covers, and runs the rest', () => {
  const s = dotnetShop();
  const first = s.proof();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /^RED-PROOF: PROVED ✓ — 4 break\(s\) caught, green on the fix/m);
  logRun(s.repo, first.stdout);
  // A fix of the price rule: the tests that cover it are PriceTests and CartTests (Cart uses Price), so the price and cart
  // breaks run again; the label and ship breaks are kept.
  s.write('src/Shop/Price.cs', 'namespace Shop;\npublic class Price\n{\n    public bool On = true;\n    public int Round = 2;\n}\n');
  s.git('commit', '-qam', 'fix: round the price');
  const again = s.proof();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /^RESUMED 2 of 4 breaks from saved results; 2 of them caught on an earlier commit, and the change since cannot affect them; running the other 2/m);
  for (const k of ['Label', 'Ship']) assert.match(again.stdout, new RegExp(`BREAK ✓ ${k} off: caught on an earlier commit \\(tree [0-9a-f]{10}\\)`));
  for (const k of ['Price', 'Cart']) assert.doesNotMatch(again.stdout, new RegExp(`BREAK ✓ ${k} off: caught on an earlier commit`));
  assert.match(again.stdout, /^RED-PROOF: PROVED ✓ — 4 break\(s\) caught, green on the fix/m);
  logRun(s.repo, again.stdout);
  // A shared or risky file (here a data access file) makes every break run again.
  s.write('src/Shop/Data/ShopRepository.cs', 'namespace Shop.Data;\npublic class ShopRepository\n{\n    public int Count() => 0;\n}\n');
  s.git('add', '-A'); s.git('commit', '-qm', 'feat: a repository');
  assert.doesNotMatch(s.proof().stdout, /caught on an earlier commit/);
});
