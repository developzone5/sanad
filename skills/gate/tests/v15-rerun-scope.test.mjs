// 2026-12-15 (owner, 1.5.0 item 39): "A small late change reruns everything. On a real task two small changes after the
// review each reran the whole break-it proof (20 rules), the new tests, the full suite and the type check. Rule: after a
// change, rerun only what the change can affect: the proofs whose rule or code it touches, the tests of the touched files,
// the type check. The full suite and the full proof run once more at the end, on the final commit, before "ready". The
// tool decides "can affect" by the plain certain case only: same file or a direct importer; anything it is not sure about
// is rerun. The report shows what was rerun and what was skipped, with the reason."
// Test he asked for: "one walk per item that shows the rule in the printed steps; for 39 a late one-file change reruns
// only its proofs and tests and the final full run still happens".
//   1. "can affect" (rerun-scope.mjs affects / red-proof.mjs keptSince): same file and a direct importer run again, a file
//      two levels away does not, and everything the tool is not sure about runs again, each with its reason.
//   2. The walk: a throwaway repository, a review, then a late change to one file. The printed fix round names the report
//      command; run as printed, it reruns the two proofs and the two test files the change can affect and skips the others
//      with the reason; the re-check round runs the partial proof and only the touched tests; the break proof itself runs
//      only those breaks; the last round still runs the whole proof, every test and the suite.
// Temp folders only: a home, a state folder, a temp folder and an empty git config of this test's own.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts').replace(/\\/g, '/');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-rerun-scope-'))));
for (const d of ['home', 'tmp', 'state']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^SANAD_|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$|^(?:TMPDIR|TEMP|TMP)$/i.test(k)) delete env[k];
Object.assign(env, {
  HOME: `${root}/home`, USERPROFILE: `${root}/home`, TMPDIR: `${root}/tmp`, TEMP: `${root}/tmp`, TMP: `${root}/tmp`,
  GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: `${root}/state`,
});
process.env.SANAD_STATE_DIR = `${root}/state`;
const repo = `${root}/shop`, notes = `${root}/notes`;
test.after(() => {
  spawnSync(process.execPath, [`${scripts}/red-proof.mjs`, '--repo', repo, '--drop-copies'], { env, windowsHide: true });
  fs.rmSync(root, { recursive: true, force: true });
});

const git = (...a) => {
  const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const node = (args) => {
  const r = spawnSync(process.execPath, args, { cwd: repo, env, encoding: 'utf8', windowsHide: true, timeout: 180000 });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
};

// ---- 1. "can affect" ----

// The tool that decides it; its absence is a failed check, not a setup fault.
async function scopeTool() {
  try { return await import('../scripts/rerun-scope.mjs'); } catch { assert.fail('rerun-scope.mjs: the tool that decides "can affect" is not there'); }
}

test('[39] can affect: the same file and a direct importer run again; a file two levels away is skipped, with the reason', async () => {
  const { affects, scopeItems, report, SKIP_WHY } = await scopeTool();
  const texts = {
    'src/price.ts': 'export const price = 1;\n',
    'src/cart.ts': "import { price } from './price.js';\nexport const cart = price;\n",
    'src/page.ts': "import { cart } from './cart';\nexport const page = cart;\n",
    'src/other.ts': "import fs from 'node:fs';\nimport React from 'react';\nexport const other = 2;\n",
  };
  const known = (f) => f in texts;
  const opts = { textOf: (f) => { if (!(f in texts)) throw new Error('gone'); return texts[f]; }, known };
  const changed = ['src/price.ts'];
  assert.deepEqual(affects('src/price.ts', changed, opts), { rerun: true, why: 'src/price.ts changed' });
  assert.deepEqual(affects('src/cart.ts', changed, opts), { rerun: true, why: 'src/cart.ts imports src/price.ts' }, 'TS writes the .js name of a .ts file');
  assert.deepEqual(affects('src/page.ts', changed, opts), { rerun: false, why: SKIP_WHY }, 'one level only');
  assert.deepEqual(affects('src/other.ts', changed, opts), { rerun: false, why: SKIP_WHY }, 'a built-in module and a package are no file here');
  const lines = report('proofs', scopeItems(['price', 'cart', 'page', 'other'].map((n) => ({ name: `B-${n}`, file: `src/${n}.ts` })), changed, opts));
  assert.deepEqual(lines, [
    'RERUN: proofs B-price, B-cart (src/price.ts changed; src/cart.ts imports src/price.ts)',
    `SKIPPED: proofs B-page, B-other — ${SKIP_WHY}`,
  ]);
});

test('[39] anything the tool is not sure about runs again, with the reason', async () => {
  const { affects, scopeItems, wholeReason } = await scopeTool();
  const texts = {
    'src/price.ts': 'export const price = 1;\n',
    'src/dyn.ts': 'export const load = (name) => import(name);\n',
    'src/req.cjs': 'module.exports = (name) => require(`./${name}`);\n',
    'src/alias.ts': "import { price } from '@/price';\n",
    'src/hash.ts': "import { price } from '#price';\n",
    'src/bare.ts': "import { price } from 'shop-price';\n",
    'src/lost.ts': "import { gone } from './gone.js';\n",
    'src/names.ts': "const page = 'price.ts';\n",
    'Api/Price.cs': 'class Price {}\n',
  };
  const opts = { textOf: (f) => { if (!(f in texts)) throw new Error('gone'); return texts[f]; }, known: (f) => f in texts };
  const changed = ['src/price.ts'];
  assert.match(affects('src/dyn.ts', changed, opts).why, /^not sure: src\/dyn\.ts it loads a path that is not written out \(a dynamic import\)$/);
  assert.match(affects('src/req.cjs', changed, opts).why, /^not sure: .*a dynamic require/);
  assert.match(affects('src/alias.ts', changed, opts).why, /^not sure: src\/alias\.ts imports @\/price, which may be a file of this repository under another name$/);
  assert.match(affects('src/hash.ts', changed, opts).why, /^not sure: .*#price/);
  assert.equal(affects('src/bare.ts', changed, opts).rerun, false, 'with no workspace and no paths, a bare import is a package');
  assert.match(affects('src/bare.ts', changed, { ...opts, aliases: 'tsconfig.json maps import names to files' }).why, /^not sure: src\/bare\.ts imports shop-price, and tsconfig\.json maps import names to files$/);
  assert.match(affects('src/lost.ts', changed, opts).why, /^not sure: src\/lost\.ts imports \.\/gone\.js, which names no file here$/);
  assert.deepEqual(affects('src/names.ts', changed, opts), { rerun: true, why: 'src/names.ts names src/price.ts' }, 'a file that names it may read or run it');
  assert.match(affects('Api/Price.cs', changed, opts).why, /^not sure: the imports of a \.cs file are not read here$/);
  assert.match(affects('src/missing.ts', changed, opts).why, /^not sure: src\/missing\.ts cannot be read$/);
  for (const each of [affects('src/dyn.ts', changed, opts), affects('src/alias.ts', changed, opts), affects('Api/Price.cs', changed, opts)]) assert.equal(each.rerun, true);
  // The whole change: every item runs again.
  assert.match(wholeReason(['src/price.ts', 'package.json']), /^package\.json changed: a settings, lock, build or CI file changes how everything runs$/);
  assert.match(wholeReason(['Api/Api.csproj']), /settings, lock, build or CI file/);
  assert.match(wholeReason(['.github/workflows/ci.yml']), /settings, lock, build or CI file/);
  assert.match(wholeReason(['test/helpers.mjs']), /^test\/helpers\.mjs changed: a test helper can change every test$/);
  assert.match(wholeReason(['Api/Price.cs']), /^Api\/Price\.cs changed: the readers of a \.cs file are not traced here$/);
  assert.match(wholeReason(['src/gone.ts'], { exists: () => false }), /^src\/gone\.ts was deleted/);
  assert.equal(wholeReason(['src/price.ts', 'docs/notes.md', 'test/price.test.ts']), '', 'code, a page and a test file can be traced');
  const all = scopeItems([{ name: 'a', file: 'src/other.ts' }], ['src/price.ts', 'package.json'], opts);
  assert.deepEqual(all.map((a) => [a.rerun, a.why]), [[true, 'not sure: package.json changed: a settings, lock, build or CI file changes how everything runs']]);
  // A page is imported by nothing: only an item that names it runs again.
  assert.equal(affects('src/price.ts', ['docs/notes.md'], opts).rerun, false);
  assert.deepEqual(affects('src/names.ts', ['docs/price.ts.md'], { ...opts, textOf: () => "read('docs/price.ts.md')" }), { rerun: true, why: 'src/names.ts names docs/price.ts.md' });
  // Windows compares paths without case; elsewhere case counts.
  assert.equal(affects('SRC/Price.TS', changed, { ...opts, platform: 'win32' }).rerun, true);
  assert.equal(affects('SRC/Price.TS', changed, { ...opts, platform: 'linux', textOf: () => '' }).rerun, false);
});

test('[39] red-proof keptSince keeps a break whose file imports the changed file, and every break on a settings change', async () => {
  const { keptSince, sinceScope } = await import('../scripts/red-proof.mjs');
  const texts = { 'src/a.cjs': 'module.exports = 1;\n', 'src/b.cjs': "const a = require('./a.cjs');\n", 'src/c.cjs': 'module.exports = 3;\n' };
  const textOf = (f) => texts[f];
  const breaks = ['a', 'b', 'c'].map((n) => ({ name: n, file: `src/${n}.cjs`, mustFail: [`${n} holds`] }));
  assert.deepEqual(keptSince(breaks, ['src/a.cjs'], textOf, 'linux').map((b) => b.name), ['a', 'b']);
  assert.deepEqual(keptSince(breaks, ['src/a.cjs', 'package-lock.json'], textOf, 'linux').map((b) => b.name), ['a', 'b', 'c']);
  assert.match(sinceScope(breaks, ['src/b.cjs'], textOf, 'linux').find((x) => x.item.name === 'a').why, /no changed file and no direct importer of one/);
});

test('[39] a test file that loads a path not written out reads every change; it never stands in for a found reader', async () => {
  const { testsReading } = await import('../scripts/helper-tests.mjs');
  const files = {
    'src/a.mjs': 'export const a = 1;\n',
    'src/b.mjs': 'export const b = 2;\n',
    'test/a.test.mjs': "import test from 'node:test';\nimport { a } from '../src/a.mjs';\ntest('a holds', () => { a; });\n",
    'test/dyn.test.mjs': "import test from 'node:test';\ntest('loads one', async () => { const name = process.env.X; await import(name); });\n",
    'test/c.test.mjs': "import test from 'node:test';\ntest('c holds', () => {});\n",
  };
  const r = testsReading({ top: root, changed: ['src/a.mjs'], files: Object.keys(files), read: (f) => files[f] });
  assert.deepEqual(r.tests.map((t) => t.file), ['test/a.test.mjs', 'test/dyn.test.mjs']);
  assert.equal(r.tests.find((t) => t.file === 'test/dyn.test.mjs').names, null, 'the whole file runs');
  assert.deepEqual(r.whole, []);
  // src/b.mjs: no test reads it for sure, so the whole command runs (the loose test does not stand in for a reader).
  const b = testsReading({ top: root, changed: ['src/b.mjs'], files: Object.keys(files), read: (f) => files[f] });
  assert.equal(b.whole.length, 1, JSON.stringify(b));
});

// ---- 2. The walk: a late one-file change after the review ----

const RULES = ['price', 'cart', 'label', 'ship'];
function shop() {
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  write(`${repo}/src/price.cjs`, 'module.exports = { on: true };\n');
  write(`${repo}/src/cart.cjs`, "const price = require('./price.cjs');\nmodule.exports = { on: true, price };\n");
  write(`${repo}/src/label.cjs`, 'module.exports = { on: true };\n');
  write(`${repo}/src/ship.cjs`, 'module.exports = { on: true };\n');
  for (const r of RULES) write(`${repo}/test/${r}.test.cjs`, `const rule = require('../src/${r}.cjs');\ndescribe('rules', () => {\n  it('${r} holds', () => { if (!rule.on) throw new Error('off'); });\n});\n`);
  // The test command: a stand-in runner that fails the test of each rule that is off, in vitest's words.
  write(`${repo}/check.cjs`, [
    'const fs = require("node:fs"), path = require("node:path");',
    'const fails = [];',
    `for (const r of ${JSON.stringify(RULES)}) {`,
    '  if (!fs.readFileSync(path.join(__dirname, "src", r + ".cjs"), "utf8").includes("on: true")) fails.push(" FAIL  test/" + r + ".test.cjs > rules > " + r + " holds", "AssertionError: expected false to be true");',
    '}',
    'if (fails.length) { console.log(fails.join("\\n")); process.exit(1); }',
    'console.log("Tests  4 passed (4)");', ''].join('\n'));
  git('add', '-A');
  git('commit', '-qm', 'feat(shop): rules');
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(`${notes}/breaks.json`, JSON.stringify(RULES.map((r) => ({ name: `${r} off`, file: `src/${r}.cjs`, find: 'on: true', put: 'on: false', mustFail: [`${r} holds`] }))));
}

function facts(over = {}) {
  const base = {
    lane: 'big', size: 'big', testsOnly: false, last: false, round: 1, base: 'HEAD', installs: [],
    switches: { testsOnlyLane: false, designChoice: false, remoteHost: '' },
    has: { lines: true, places: false, siblings: true, check: true, size: true, breaks: true },
    open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false, reviewReported: false,
    proof: { done: false, early: false, breaks: 4, entries: 1, breaksEver: true, progress: [], logs: [] },
    checks: { beforeProof: true, full: false },
    suite: { done: false, receipt: null, ci: '', mark: 'node check.cjs', run: 'node /g/evidence.mjs --spec /n/evidence/auto-suite.json',
      focused: null, focusedRuns: ['node /g/evidence.mjs --spec WHOLE-TESTS.json'], fastRuns: ['node /g/evidence.mjs --spec FAST-TESTS.json'] },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h2',
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? { ...base[k], ...v } : v;
  return base;
}
// The step's lines: its header and its indented lines.
function block(out, id) {
  const lines = out.split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith(`STEP ${id} `));
  assert.ok(at >= 0, `STEP ${id} is printed\n${out}`);
  const rest = [];
  for (const l of lines.slice(at + 1)) { if (!l.startsWith('  ')) break; rest.push(l); }
  return rest;
}

test('[39] walk: a late one-file change reruns only its proofs and tests, with the report; the last round still runs everything', async () => {
  const { due, render, roundPlan } = await import('../scripts/steps.mjs');
  shop();
  const reviewed = git('rev-parse', 'HEAD');
  // The late change: one file, after the review read the commit.
  write(`${repo}/src/price.cjs`, 'module.exports = { on: true }; // rounded\n');
  git('commit', '-qam', 'fix(shop): round the price');
  const late = git('rev-parse', 'HEAD');
  const ctx = { gate: scripts, repo, notes, base: 'HEAD', engine: 'claude', size: 'big', lane: 'big', sides: [{ name: 'tests', cwd: '', test: 'node check.cjs', fixFiles: ['src/price.cjs'] }] };
  const full = { round: 1, kind: 'full', commit: reviewed };
  const recheck = { round: 2, kind: 'recheck', commit: late };

  // The fix round, as `sanad.mjs next` prints it: the report command, then the partial proof since the review.
  const fixFacts = facts({ pins: [full], lastPin: full });
  const fixOut = render(due(fixFacts), ctx, fixFacts).join('\n');
  const fix = block(fixOut, 'fix-round');
  const scope = fix.find((l) => /rerun-scope\.mjs/.test(l));
  assert.ok(scope, fixOut);
  assert.equal(scope, `  $ node ${scripts}/rerun-scope.mjs --repo ${repo} --since ${reviewed} --proof breaks --breaks ${notes}/breaks.json`);
  assert.match(fix[fix.indexOf(scope) + 1], /^ {2}what this change can affect runs again, and nothing else: one RERUN line and one SKIPPED line per reason[^\n]*the type check always runs again; the whole proof and the full suite run once more in the last round, on the final commit, before ready$/);
  assert.ok(fix.some((l) => new RegExp(`red-proof\\.mjs [^\\n]*--changed-since ${reviewed} `).test(l)), fixOut);

  // The report, run exactly as printed.
  const words = scope.replace(/^ {2}\$ /, '').split(' ');
  assert.equal(words[0], 'node');
  assert.ok(!scope.includes("'"), 'no quoted word in a temp path');
  const rep = node(words.slice(1));
  assert.equal(rep.code, 0, rep.out);
  assert.match(rep.out, /^RERUN SCOPE: 1 file\(s\) changed since [0-9a-f]+: src\/price\.cjs$/m);
  assert.match(rep.out, /^RERUN: proofs price off, cart off \(src\/price\.cjs changed; src\/cart\.cjs imports src\/price\.cjs\)$/m);
  assert.match(rep.out, /^SKIPPED: proofs label off, ship off — no changed file and no direct importer of one$/m);
  assert.match(rep.out, /^RERUN: tests test\/cart\.test\.cjs, test\/price\.test\.cjs \(test\/cart\.test\.cjs reads src\/cart\.cjs; test\/price\.test\.cjs reads src\/price\.cjs\)$/m);
  assert.match(rep.out, /^SKIPPED: tests test\/label\.test\.cjs, test\/ship\.test\.cjs — no changed file and no direct importer of one/m);
  assert.match(rep.out, /^RERUN: type check — always, after every change$/m);
  assert.match(rep.out, /^FINAL: the whole proof and the full suite run once more on the final commit, in the last round, before "ready"$/m);

  // The re-check round (its pin is HEAD, its report not in yet): the report, the partial proof, only the touched tests,
  // and no suite.
  const scoped = facts({ pins: [full, recheck], lastPin: recheck, pinAtHead: true, reviewReported: false });
  const plan = roundPlan(ctx, scoped).lines;
  assert.equal(plan.filter((l) => l.step === 'rerun scope').length, 1, JSON.stringify(plan));
  assert.equal(plan.find((l) => l.step === 'rerun scope').text, scope.replace(/^ {2}\$ /, ''));
  const proofs = plan.filter((l) => l.step === 'proof').map((l) => l.text);
  assert.equal(proofs.length, 1);
  assert.match(proofs[0], new RegExp(`--changed-since ${reviewed} `));
  assert.deepEqual(plan.filter((l) => l.step === 'tests').map((l) => l.text), ['node /g/evidence.mjs --spec FAST-TESTS.json'], 'only the tests of the touched files');
  assert.equal(plan.some((l) => l.step === 'suite'), false, 'no suite in a scoped round');

  // The break proof itself, since the review: the two breaks the change can affect run, the two others are skipped.
  const proof = node([`${scripts}/red-proof.mjs`, '--repo', repo, '--base', 'HEAD', '--breaks', `${notes}/breaks.json`, '--changed-since', reviewed, '--then-green', '--parallel', '2', '--', process.execPath, 'check.cjs']);
  assert.equal(proof.code, 0, proof.out);
  assert.match(proof.out, /^RERUN: proofs price off, cart off \(src\/price\.cjs changed; src\/cart\.cjs imports src\/price\.cjs\)$/m);
  assert.match(proof.out, /^SKIPPED: proofs label off, ship off — no changed file and no direct importer of one$/m);
  assert.match(proof.out, /BREAK ✓ price off/);
  assert.match(proof.out, /BREAK ✓ cart off/);
  assert.doesNotMatch(proof.out, /(?:ran break|BREAK \S) (?:label|ship) off/, 'the skipped breaks are not run');
  assert.match(proof.out, /^RED-PROOF: PARTIAL ✓ — 2 of 4 break\(s\) caught, green on the fix;/m);

  // The last round (the re-check reported, no open note): no report, the whole proof, every test, then the suite.
  const lastFacts = facts({ pins: [full, recheck], lastPin: recheck, pinAtHead: true, reviewReported: true });
  const lastPlan = roundPlan(ctx, lastFacts).lines;
  assert.equal(lastPlan.some((l) => l.step === 'rerun scope'), false);
  const whole = lastPlan.filter((l) => l.step === 'proof').map((l) => l.text);
  assert.equal(whole.length, 1);
  assert.doesNotMatch(whole[0], /--changed-since/, 'the whole proof');
  assert.deepEqual(lastPlan.filter((l) => l.step === 'tests').map((l) => l.text), ['node /g/evidence.mjs --spec WHOLE-TESTS.json'], 'every test');
  const lastOut = render(due(lastFacts), ctx, lastFacts).join('\n');
  const lastStep = block(lastOut, 'last-round');
  assert.ok(lastStep.some((l) => /red-proof\.mjs /.test(l) && !/--changed-since/.test(l)), lastOut);
  assert.ok(lastStep.some((l) => /the full suite, once, through the evidence helper/.test(l)), lastOut);
  // Once the whole proof passed on the final commit, the suite runs there too.
  const proved = facts({ pins: [full, recheck], lastPin: recheck, pinAtHead: true, reviewReported: true, proof: { done: true, withBreaks: true } });
  assert.deepEqual(roundPlan(ctx, proved).lines.filter((l) => l.step === 'suite').map((l) => l.text), ['node /g/evidence.mjs --spec /n/evidence/auto-suite.json']);
});

test('[39] the page says the rule: loop.md, the fix round', () => {
  const loop = fs.readFileSync(path.join(here, '..', '..', 'sanad', 'reference', 'loop.md'), 'utf8');
  const fixLine = loop.split(/\r?\n/).find((l) => /^6\. \*\*Fix round\.\*\*/.test(l)) || '';
  assert.match(fixLine, /only what the change can affect runs again \(`rerun-scope\.mjs`, rare cases, Rerun scope\)/i);
  assert.match(fixLine, /once more at the end, in the last round, on the final commit, before "ready"/i);
  // The detail is in the loop's rare cases (the loop page stays under its size).
  const rare = fs.readFileSync(path.join(here, '..', '..', 'sanad', 'reference', 'loop-rare-cases.md'), 'utf8');
  const fix = (/## Rerun scope \(loop\.md Step 3\.5, item 6\)\n\n([^\n]*)/.exec(rare.replace(/\r\n/g, '\n')) || [])[1] || '';
  assert.match(fix, /only what the change can affect runs again/i);
  assert.match(fix, /the same file or a direct importer/i);
  assert.match(fix, /anything it is not sure about runs again/i);
  assert.match(fix, /the type check \(always\)/i);
  assert.match(fix, /once more at the end, in the last round, on the final commit, before "ready"/i);
  assert.match(fix, /one RERUN line and one SKIPPED line per reason/);
  assert.doesNotMatch(fix, /\b20\d\d-\d\d-\d\d\b/, 'no date in the page');
});
