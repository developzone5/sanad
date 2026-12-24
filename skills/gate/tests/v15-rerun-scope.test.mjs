// 2026-12-15 (owner, 1.5.0 item 39): "A small late change reruns everything. On a real task two small changes after the
// review each reran the whole break-it proof (20 rules), the new tests, the full suite and the type check. Rule: after a
// change, rerun only what the change can affect: the proofs whose rule or code it touches, the tests of the touched files,
// the type check. The full suite and the full proof run once more at the end, on the final commit, before "ready". The
// tool decides "can affect" by the plain certain case only: same file or a direct importer; anything it is not sure about
// is rerun. The report shows what was rerun and what was skipped, with the reason."
// Test he asked for: "one walk per item that shows the rule in the printed steps; for 39 a late one-file change reruns
// only its proofs and tests and the final full run still happens".
//   1. "can affect" (rerun-scope.mjs affects / red-proof.mjs keptSince), from the load record of a passing Node run since
//      round 4 of the Codex review (family 32: reading source cannot be made certain): the break of a changed file, or of
//      a file a recorded test loaded with a changed file, runs again; the others are skipped with the reason; no record,
//      or a whole change the tool is not sure about, reruns every break.
//   2. The walk: a throwaway repository, a recorded test run, a review, then a late change to one file. The printed fix
//      round names the report command; run as printed, it reruns the proofs and the test files that loaded the changed
//      file and skips the others with the reason; the re-check round runs the partial proof; the break proof itself runs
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

// 2026-12-16 (Codex review PR 113, family 32, round 4): no source is read: a break runs again when its own file changed,
// when a recorded test loaded its file and a changed file, or when the change is not sure.
const RECORD = { tests: { 'test/price.test.ts': ['test/price.test.ts', 'src/price.ts'], 'test/cart.test.ts': ['test/cart.test.ts', 'src/cart.ts'] }, shared: [] };
test('[39] can affect: the break of the changed file runs again; the others are skipped, with the reason', async () => {
  const { affects, scopeItems, report, SKIP_WHY } = await scopeTool();
  const opts = { textOf: () => { throw new Error('no source is read'); }, record: RECORD };
  const changed = ['src/price.ts'];
  assert.deepEqual(affects('src/price.ts', changed, opts), { rerun: true, why: 'src/price.ts changed' });
  assert.deepEqual(affects('src/cart.ts', changed, opts), { rerun: false, why: SKIP_WHY });
  const lines = report('proofs', scopeItems(['price', 'cart'].map((n) => ({ name: `B-${n}`, file: `src/${n}.ts` })), changed, opts));
  assert.deepEqual(lines, ['RERUN: proofs B-price (src/price.ts changed)', `SKIPPED: proofs B-cart — ${SKIP_WHY}`]);
});

test('[39] a whole change the tool is not sure about reruns every break, with the reason', async () => {
  const { affects, scopeItems, wholeReason } = await scopeTool();
  const opts = { record: RECORD };
  const changed = ['src/price.ts'];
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
  // A page changed: a load record does not show who reads it, so every break runs; no record, the same.
  assert.match(affects('src/price.ts', ['docs/notes.md'], opts).why, /^not sure: docs\/notes\.md is not JS or TS/);
  assert.match(affects('src/cart.ts', changed, {}).why, /^not sure: no load record/);
  // Windows compares paths without case; elsewhere case counts.
  assert.equal(affects('SRC/Price.TS', changed, { ...opts, platform: 'win32' }).rerun, true);
  // Round 4 (r4 f2): on Linux `SRC/Price.TS` is another file, one no recorded test loaded: not sure, so it reruns.
  assert.deepEqual(affects('SRC/Price.TS', changed, { ...opts, platform: 'linux' }), { rerun: true, why: 'not sure: SRC/Price.TS was loaded by no recorded test file' });
});

test('[39] red-proof keptSince keeps the break of the changed file, and every break on a settings change', async () => {
  const { keptSince, sinceScope } = await import('../scripts/red-proof.mjs');
  const textOf = () => '';
  const breaks = ['a', 'b', 'c'].map((n) => ({ name: n, file: `src/${n}.cjs`, mustFail: [`${n} holds`] }));
  const record = { tests: Object.fromEntries(['a', 'b', 'c'].map((n) => [`test/${n}.test.cjs`, [`test/${n}.test.cjs`, `src/${n}.cjs`]])), shared: [] };
  assert.deepEqual(keptSince(breaks, ['src/a.cjs'], textOf, 'linux', { record }).map((b) => b.name), ['a']);
  assert.deepEqual(keptSince(breaks, ['src/a.cjs', 'package-lock.json'], textOf, 'linux', { record }).map((b) => b.name), ['a', 'b', 'c']);
  assert.match(sinceScope(breaks, ['src/b.cjs'], textOf, 'linux', { record }).find((x) => x.item.name === 'a').why, /its file did not change/);
  // No record: every break runs again (the safe side).
  assert.match(sinceScope(breaks, ['src/b.cjs'], textOf, 'linux').find((x) => x.item.name === 'a').why, /^not sure: no load record/);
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
  for (const r of RULES) write(`${repo}/test/${r}.test.cjs`, `const { describe, it } = require('node:test');\nconst rule = require('../src/${r}.cjs');\ndescribe('rules', () => {\n  it('${r} holds', () => { if (!rule.on) throw new Error('off'); });\n});\n`);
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
  // The passing Node test run on the reviewed code, with its load record (cart.cjs loads price.cjs).
  const rec = node([`${scripts}/rerun-scope.mjs`, '--record', '--repo', repo, '--', process.execPath, '--test', ...RULES.map((r) => `test/${r}.test.cjs`)]);
  assert.equal(rec.code, 0, rec.out);
  assert.match(rec.out, /^LOAD RECORD: saved for tree [0-9a-f]+ \(4 test file\(s\), from /m, rec.out);
  // The late change: one file, after the review read the commit.
  write(`${repo}/src/price.cjs`, 'module.exports = { on: true }; // rounded\n');
  git('commit', '-qam', 'fix(shop): round the price');
  const late = git('rev-parse', 'HEAD');
  const ctx = { gate: scripts, repo, notes, base: 'HEAD', engine: 'claude', size: 'big', lane: 'big', sides: [{ name: 'tests', cwd: '', test: 'node check.cjs', fixFiles: ['src/price.cjs'] }] };
  const full = { round: 1, kind: 'full', commit: reviewed };
  const recheck = { round: 2, kind: 'recheck', commit: late };

  // The fix round, as `sanad.mjs next` prints it: the report command, then (2026-12-19, owner, 1.6.3 item 2) the red check
  // of the new tests; it ran a partial break proof before, now no break runs until the last review passed.
  const fixFacts = facts({ pins: [full], lastPin: full });
  const fixOut = render(due(fixFacts), ctx, fixFacts).join('\n');
  const fix = block(fixOut, 'fix-round');
  const scope = fix.find((l) => /rerun-scope\.mjs/.test(l));
  assert.ok(scope, fixOut);
  assert.equal(scope, `  $ node ${scripts}/rerun-scope.mjs --repo ${repo} --since ${reviewed} --proof later`);
  assert.match(fix[fix.indexOf(scope) + 1], /^ {2}what this change can affect runs again, and nothing else: one RERUN line and one SKIPPED line per reason[^\n]*the type check always runs again; the whole proof and the full suite run once, on the final commit, from the moment its last re-check starts$/);
  assert.ok(fix.some((l) => /red-proof\.mjs [^\n]*--red-check/.test(l)), fixOut);
  assert.ok(!fix.some((l) => /red-proof\.mjs [^\n]*--breaks/.test(l)), fixOut);

  // The report, run exactly as printed.
  const words = scope.replace(/^ {2}\$ /, '').split(' ');
  assert.equal(words[0], 'node');
  assert.ok(!scope.includes("'"), 'no quoted word in a temp path');
  const printed = node(words.slice(1));
  assert.equal(printed.code, 0, printed.out);
  assert.match(printed.out, /^RERUN: proofs — none now: the whole proof runs once, on the final commit, from the moment its last re-check starts;/m);
  // 2026-12-22 (owner, 1.6.5 addition U): beside the last re-check the report says that the whole proof starts now.
  assert.match(node([...words.slice(1, -1), 'now']).out, /^RERUN: proofs — the whole proof runs now, beside the last re-check;/m);
  assert.match(printed.out, /^RERUN: tests test\/cart\.test\.cjs, test\/price\.test\.cjs /m);
  // The report of the breaks (--proof breaks), asked for by hand.
  const rep = node([...words.slice(1, -1), 'breaks', '--breaks', `${notes}/breaks.json`]);
  assert.equal(rep.code, 0, rep.out);
  assert.match(rep.out, /^RERUN SCOPE: 1 file\(s\) changed since [0-9a-f]+: src\/price\.cjs$/m);
  // 2026-12-16 (Codex review PR 113, family 32, round 4): from the load record, no source read.
  assert.match(rep.out, /^RERUN: proofs price off, cart off \(src\/price\.cjs changed; test\/cart\.test\.cjs loaded src\/cart\.cjs and src\/price\.cjs\)$/m);
  assert.match(rep.out, /^SKIPPED: proofs label off, ship off — its file did not change$/m);
  assert.match(rep.out, /^RERUN: tests test\/cart\.test\.cjs, test\/price\.test\.cjs \(test\/cart\.test\.cjs loaded src\/price\.cjs; test\/price\.test\.cjs loaded src\/price\.cjs\)$/m);
  assert.match(rep.out, /^SKIPPED: tests test\/label\.test\.cjs, test\/ship\.test\.cjs — its recorded loads hold no changed file$/m);
  assert.match(rep.out, /^RERUN: type check — always, after every change$/m);
  assert.match(rep.out, /^FINAL: the whole proof and the full suite run once, on the final commit, from the moment its last re-check starts \(with nothing to fix: once the first review has passed\), before "ready"$/m);

  // A re-check round (its pin is HEAD, its report not in yet) that is not known to be the last (no word on the rounds before
  // it, 1.6.5 addition U): the report, the red check, only the touched tests, no break and no suite.
  const scoped = facts({ pins: [full, recheck], lastPin: recheck, pinAtHead: true, reviewReported: false });
  const plan = roundPlan(ctx, scoped).lines;
  assert.equal(plan.filter((l) => l.step === 'rerun scope').length, 1, JSON.stringify(plan));
  assert.equal(plan.find((l) => l.step === 'rerun scope').text, scope.replace(/^ {2}\$ /, ''));
  assert.equal(plan.some((l) => l.step === 'proof' || /--breaks/.test(l.text)), false, JSON.stringify(plan));
  assert.equal(plan.filter((l) => l.step === 'red check').length, 1);
  assert.deepEqual(plan.filter((l) => l.step === 'tests').map((l) => l.text), ['node /g/evidence.mjs --spec FAST-TESTS.json'], 'only the tests of the touched files');
  assert.equal(plan.some((l) => l.step === 'suite'), false, 'no suite in a scoped round');

  // The break proof itself, since the review: the same breaks as the report run, the others are skipped.
  const proof = node([`${scripts}/red-proof.mjs`, '--repo', repo, '--base', 'HEAD', '--breaks', `${notes}/breaks.json`, '--changed-since', reviewed, '--then-green', '--parallel', '2', '--', process.execPath, 'check.cjs']);
  assert.equal(proof.code, 0, proof.out);
  assert.match(proof.out, /^RERUN: proofs price off, cart off \(src\/price\.cjs changed; test\/cart\.test\.cjs loaded src\/cart\.cjs and src\/price\.cjs\)$/m);
  assert.match(proof.out, /^SKIPPED: proofs label off, ship off — its file did not change$/m);
  assert.match(proof.out, /BREAK ✓ price off/);
  assert.doesNotMatch(proof.out, /(?:ran break|BREAK \S) (?:label|ship) off/, 'the skipped breaks are not run');
  assert.match(proof.out, /^RED-PROOF: PARTIAL ✓ — 2 of 4 break\(s\) caught, green on the fix;/m);

  // The last round (the re-check reported, no open note): no report, the whole proof, every test, then the suite.
  // 2026-12-22 (third read of 1.6.5): the round before it is in too (roundsIn), which a passed re-check no longer skips.
  const lastFacts = facts({ pins: [full, recheck], lastPin: recheck, pinAtHead: true, reviewReported: true, roundsIn: true });
  const lastPlan = roundPlan(ctx, lastFacts).lines;
  assert.equal(lastPlan.some((l) => l.step === 'rerun scope'), false);
  const whole = lastPlan.filter((l) => l.step === 'proof').map((l) => l.text);
  assert.equal(whole.length, 1);
  assert.doesNotMatch(whole[0], /--changed-since/, 'the whole proof');
  assert.deepEqual(lastPlan.filter((l) => l.step === 'tests').map((l) => l.text), ['node /g/evidence.mjs --spec WHOLE-TESTS.json'], 'every test');
  const lastOut = render(due(lastFacts), ctx, lastFacts).join('\n');
  const lastStep = block(lastOut, 'last-round');
  assert.ok(lastStep.some((l) => /red-proof\.mjs /.test(l) && !/--changed-since/.test(l)), lastOut);
  // 2026-12-22 (owner, 1.6.5 addition U): the suite starts with the proof, not after it.
  assert.ok(lastStep.some((l) => /auto-suite\.json/.test(l)), lastOut);
  assert.equal(lastPlan.filter((l) => l.step === 'suite').length, 1);
  // Once the whole proof passed on the final commit, the suite runs there too.
  const proved = facts({ pins: [full, recheck], lastPin: recheck, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: true, withBreaks: true } });
  assert.deepEqual(roundPlan(ctx, proved).lines.filter((l) => l.step === 'suite').map((l) => l.text), ['node /g/evidence.mjs --spec /n/evidence/auto-suite.json']);
});

test('[39] the page says the rule: loop.md, the fix round', () => {
  const loop = fs.readFileSync(path.join(here, '..', '..', 'sanad', 'reference', 'loop.md'), 'utf8');
  const fixLine = loop.split(/\r?\n/).find((l) => /^6\. \*\*Fix round\.\*\*/.test(l)) || '';
  // 2026-12-16 (round 4): no guess from imports: the load record of a passing Node run says what a change can affect.
  assert.match(fixLine, /only what it can affect runs again \(`rerun-scope\.mjs`, rare cases, Rerun scope\)/i);
  assert.doesNotMatch(fixLine, /every test file run again/i);
  // 2026-12-19 (owner, 1.6.3 item 2), 2026-12-22 (1.6.5 addition U): the long runs run once, beside the last re-check.
  assert.match(fixLine, /run once, beside the last re-check, on the final commit, before "ready"/i);
  // The detail is in the loop's rare cases (the loop page stays under its size).
  const rare = fs.readFileSync(path.join(here, '..', '..', 'sanad', 'reference', 'loop-rare-cases.md'), 'utf8');
  const fix = (/## Rerun scope \(loop\.md Step 3\.5, item 6\)\n\n([^\n]*)/.exec(rare.replace(/\r\n/g, '\n')) || [])[1] || '';
  assert.match(fix, /the load record of a passing Node test run on the tree the change starts from/i);
  assert.match(fix, /a break whose file changed, or whose file a recorded test loaded with a changed file/i);
  assert.match(fix, /each Node test file that changed or whose recorded loads hold a changed file/i);
  assert.match(fix, /no record, or a change it is not sure about[^.]*, runs everything again/i);
  assert.match(fix, /test files of other runners always run again, and the type check always runs/i);
  assert.doesNotMatch(fix, /direct importer|every test file runs again, and/i);
  assert.match(fix, /run once, on the final commit, from the moment its last re-check starts, before "ready"/i);
  assert.match(fix, /one RERUN line and one SKIPPED line per reason/);
  assert.doesNotMatch(fix, /\b20\d\d-\d\d-\d\d\b/, 'no date in the page');
});
