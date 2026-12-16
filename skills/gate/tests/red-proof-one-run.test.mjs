// 2026-11-30 (owner, light path A task 2): "the proof fits the risk". On a path without the break plan the proof is one
// run: the new tests fail on the old code and pass on the new. That run keeps a proof entry, written only when every
// new test failed on the old code. A run that stops in setup before any test ran leaves no entry that blocks "ready";
// one that stops in setup after a test ran still does.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readRecord, codeFingerprint } from '../scripts/proof-record.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'red-proof-one-run-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.GIT_CONFIG_GLOBAL = emptyConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const it = (title) => `  it('${title}', () => {\n    expect(1).toBe(1);\n  });\n`;
let n = 0;
// A repository on a task branch: app.cjs holds the fix (2; the base holds 1), app.test.cjs two new tests. The runner
// (check.cjs) reads mode.txt, so every run here is the same command and writes the same proof entry.
function fixture() {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), `describe('app', () => {\n${it('older test')}});\n`);
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    'const fs = require("fs"); const mode = fs.existsSync("mode.txt") ? fs.readFileSync("mode.txt", "utf8").trim() : "both";',
    'const nl = String.fromCharCode(10);',
    'if (mode === "nomodule") { console.log("Error: Cannot find module \'./missing.cjs\'"); process.exit(1); }',
    'if (mode === "typeerror") { console.log(" FAIL  app.test.cjs > app > keeps the total" + nl + "TypeError: Cannot read properties of undefined (reading \'x\')"); process.exit(1); }',
    'if (require("./app.cjs") !== 2) {',
    '  const out = [" FAIL  app.test.cjs > app > keeps the total", "AssertionError: expected 1 to be 2"];',
    '  if (mode === "both") out.push(" FAIL  app.test.cjs > app > shows the label", "AssertionError: expected 1 to be 2");',
    '  console.log(out.join(nl)); process.exit(1);',
    '}',
    'process.exit(0);', ''].join('\n'));
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), `describe('app', () => {\n${it('older test')}${it('keeps the total')}${it('shows the label')}});\n`);
  git('add', 'app.cjs', 'app.test.cjs'); git('commit', '-qm', 'fix');
  const mode = (m) => fs.writeFileSync(path.join(repo, 'mode.txt'), m + '\n');
  const proof = () => spawnSync(process.execPath, [script, '--repo', repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--', process.execPath, 'check.cjs'],
    { encoding: 'utf8', windowsHide: true, timeout: 120000, env: process.env });
  const entries = () => Object.values(readRecord(repo)?.entries || {});
  return { repo, mode, proof, entries };
}

test('[A2.1] the one-run proof writes a proof entry when every new test fails on the old code and passes on the fix', () => {
  const f = fixture();
  f.mode('both');
  const r = f.proof();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST ✓ keeps the total: old code RED/);
  assert.match(r.stdout, /TEST ✓ shows the label: old code RED/);
  assert.match(r.stdout, /^RED-PROOF: PROVED ✓ — one run \(no break plan\): every new test failed on the old code, and the fix is green; files restored\.$/m);
  const [e] = f.entries();
  assert.equal(f.entries().length, 1);
  assert.equal(e.ok, true);
  assert.equal(e.breaks, 0);
  assert.equal(e.oneRun, true);
  assert.equal(e.code, codeFingerprint(f.repo), 'the entry is for the code as it is');
  assert.deepEqual(e.caught['app.test.cjs'].map((t) => [t.title, t.by]), [['keeps the total', 'old code'], ['shows the label', 'old code']]);
});

test('[A2.2] a new test that does not fail on the old code cannot fail: the one-run proof is not proved and its entry is not ok', () => {
  const f = fixture();
  f.mode('one');   // only "keeps the total" fails on the old code
  const r = f.proof();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ shows the label: it did not fail on the old code, so it cannot fail/);
  assert.match(r.stdout, /RED-PROOF: NOT PROVED ✗/);
  assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED/);
  const [e] = f.entries();
  assert.equal(e.ok, false, 'the entry blocks "ready"');
});

test('[A2.4] a setup stop before any test ran leaves no entry, and puts an older entry back as it was', () => {
  const f = fixture();
  f.mode('nomodule');
  let r = f.proof();
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /RED-PROOF: SETUP — no test ran before this stop, so it leaves no proof entry behind/);
  assert.deepEqual(f.entries(), [], 'no entry with no older one');
  // An older passing entry of the same proof stays as it was.
  f.mode('both');
  assert.equal(f.proof().status, 0);
  const before = f.entries();
  assert.equal(before[0].ok, true);
  f.mode('nomodule');
  r = f.proof();
  assert.equal(r.status, 3, r.stdout);
  assert.deepEqual(f.entries(), before);
});

test('[A2.5] a setup stop after a test ran still marks the entry not ok', () => {
  const f = fixture();
  f.mode('typeerror');
  const r = f.proof();
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /SETUP ✗ — 1 failed for a setup reason/);
  assert.doesNotMatch(r.stdout, /no test ran before this stop/);
  const [e] = f.entries();
  assert.equal(e.ok, false);
});

test('[A2.1] an --old run without --strict-tests keeps no proof entry, as before', () => {
  const f = fixture();
  f.mode('both');
  const r = spawnSync(process.execPath, [script, '--repo', f.repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--', process.execPath, 'check.cjs'],
    { encoding: 'utf8', windowsHide: true, timeout: 120000, env: process.env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /one run \(no break plan\)/);
  assert.deepEqual(f.entries(), []);
});

// ---- Review of light path A (2026-12-01): task 2's holes, each with a test that fails before its fix ----
import * as proofTool from '../scripts/red-proof.mjs';
import * as recordTool from '../scripts/proof-record.mjs';
// The task commit with more files, or other text in a file, amended in.
function amend(f, files) {
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(f.repo, name)), { recursive: true }); fs.writeFileSync(path.join(f.repo, name), text); }
  execFileSync('git', ['add', '--all', '--', ...Object.keys(files)], { cwd: f.repo, windowsHide: true });
  execFileSync('git', ['commit', '-q', '--amend', '-m', 'fix'], { cwd: f.repo, windowsHide: true });
}

test('[H2.1] the one-run PROVED line is set before the test machine\'s path can say it (no line used before it is set)', () => {
  assert.equal(typeof proofTool.ONE_RUN_PROVED, 'string', 'a module-level line, as runRemote says it before main reaches its own lines');
  assert.match(proofTool.ONE_RUN_PROVED, /^RED-PROOF: PROVED ✓ — one run \(no break plan\)/);
  const src = fs.readFileSync(script, 'utf8');
  assert.equal((src.match(/\bconst ONE_RUN_PROVED\b/g) || []).length, 1, 'declared once');
  assert.match(src, /^export const ONE_RUN_PROVED = /m, 'at module level');
});

test('[H2.2] two sides: the page proof answers only for the new tests it runs, not the server side\'s C# tests', () => {
  const f = fixture();
  amend(f, { 'Api.Tests/TotalTests.cs': 'public class TotalTests {\n  [Fact]\n  public void KeepsTheTotal() { Assert.Equal(2, 2); }\n}\n' });
  f.mode('both');
  const r = f.proof();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /KeepsTheTotal/);
  assert.match(r.stdout, /RED-PROOF: PROVED ✓ — one run/);
});

test('[H2.3] a new "nothing happens" check in a new test: the one-run proof runs it and proves it; the checks count it as proven', () => {
  const f = fixture();
  const nothing = `  it('keeps the total', () => {\n    const spy = vi.fn();\n    expect(spy).not.toHaveBeenCalled();\n  });\n`;
  amend(f, { 'app.test.cjs': `describe('app', () => {\n${it('older test')}${nothing}${it('shows the label')}});\n` });
  f.mode('both');
  const r = f.proof();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /UNPROVEN ✗/);
  assert.match(r.stdout, /RED-PROOF: PROVED ✓ — one run/);
  const proven = recordTool.provenTests(f.repo).get('app.test.cjs') || [];
  assert.ok(proven.some((t) => t.title === 'keeps the total'), 'pre-review reads the one-run entry: ' + JSON.stringify(proven));
});

test('[H2.4] red by build: a new test that uses a name the old code lacks counts as red on the old code', () => {
  assert.equal(typeof proofTool.usesNames, 'function');
  const text = `describe('calc', () => {\n  it('adds a total', () => {\n    expect(calc.Total(1)).toBe(1);\n  });\n  it('keeps the label', () => {\n    expect(label()).toBe('x');\n  });\n});\n`;
  const at = (line) => ({ file: 'calc.test.js', line, titles: ['calc', 'x'] });
  assert.equal(proofTool.usesNames(text, 'calc.test.js', at(2), ['Total']), true);
  assert.equal(proofTool.usesNames(text, 'calc.test.js', at(5), ['Total']), false, 'the other test never ran on the old code');
  assert.equal(proofTool.usesNames(text, 'calc.test.js', at(2), ['Tot']), false, 'whole names only');
});

test('[H2.5] a vitest file that fails to load before any test ran is a run where no test ran', () => {
  const output = ' FAIL  src/a.test.ts [ src/a.test.ts ]\nError: Failed to resolve import "./missing" from "src/a.test.ts". Does the file exist?\n\n Test Files  1 failed (1)\n      Tests  no tests\n';
  const why = proofTool.failureReasons(output);
  assert.equal(proofTool.noTestRan({ output, code: 1, why }), true, JSON.stringify(why));
  // A test that failed is still a test that ran.
  const ran = ' FAIL  src/a.test.ts > app > adds\nAssertionError: expected 1 to be 2\n';
  assert.equal(proofTool.noTestRan({ output: ran, code: 1, why: proofTool.failureReasons(ran) }), false);
});

test('[H2.6] a wider one-run proof on today\'s code releases the older entry whose tests it covers', () => {
  const f = fixture();
  f.mode('both');
  assert.equal(f.proof().status, 0);
  const [now] = f.entries();
  // An older passing entry of another command, on older code, naming one of the same tests.
  recordTool.writeEntry(f.repo, 'older', { ok: true, base: 'main', command: now.command, cwd: now.cwd, breaks: 0, old: true, green: true, oneRun: true,
    files: { 'app.test.cjs': now.files['app.test.cjs'] }, targets: {}, caught: { 'app.test.cjs': [now.caught['app.test.cjs'][0]] }, code: 'f'.repeat(40), at: '2026-01-01T00:00:00.000Z' });
  const rec = recordTool.readRecord(f.repo);
  rec.entries.older.at = '2026-01-01T00:00:00.000Z';
  const old = recordTool.oldEntries(f.repo, rec).get('older');
  assert.equal(old && old.released, true, JSON.stringify(old));
});

test('[H2.7] an older test of another suite with the same title never proves a new test', () => {
  const fresh = { file: 'src/a.test.ts', line: 5, titles: ['suite A', 'adds'] };
  assert.equal(proofTool.redOldMatches([fresh], ['src/a.test.ts > suite B > adds']).length, 0);
  assert.equal(proofTool.redOldMatches([fresh], ['src/a.test.ts > suite A > adds']).length, 1);
  // 2026-12-16 (Codex review PR 113, family 7, F6): a test inside a suite is credited only by a name with its exact suite
  // path; a bare title is not sure (it may be another test with that title), so it gives no credit.
  assert.equal(proofTool.redOldMatches([fresh], ['adds']).length, 0, 'a bare title does not credit a test inside a suite');
  const cs = { file: 'Api.Tests/T.cs', line: 3, titles: ['Adds'] };
  assert.equal(proofTool.redOldMatches([cs], ['Api.Tests.T.Adds']).length, 1, 'a C# name with its class still fits');
});

test('[H2.8] a new test skipped on the fixed tree is not proven, whatever the exit code', () => {
  const f = fixture();
  // Both new tests fail on the old code; on the fix the runner skips "shows the label" at run time (a skip inside the test)
  // and exits 0.
  const check = fs.readFileSync(path.join(f.repo, 'check.cjs'), 'utf8')
    .replace('if (mode === "both") out.push(', 'if (mode === "both" || mode === "skipgreen") out.push(')
    .replace(/process\.exit\(0\);\n$/, 'if (mode === "skipgreen") console.log(" ↓ app.test.cjs > app > shows the label [skipped]");\nprocess.exit(0);\n');
  amend(f, { 'check.cjs': check });
  f.mode('skipgreen');
  const r = f.proof();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ shows the label: it is skipped on the fixed tree, so it did not pass there/);
  assert.doesNotMatch(r.stdout, /RED-PROOF: PROVED/);
});

// ---- Review round 2 (the other engine on the fix diff, 2026-12-01): each finding with a test that fails before its fix ----

test('[R2.1] same title in two suites, as the file is parsed: the old suite\'s failure never proves the new suite\'s test', () => {
  const base = `describe('suite B', () => {\n  it('adds', () => { expect(1).toBe(2); });\n});\n`;
  const now = `describe('suite A', () => {\n  it('adds', () => { expect(1).toBe(1); });\n});\n` + base;
  const fresh = proofTool.markNewTests(now, base, 'src/a.test.ts').filter((t) => t.isNew);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].line, 2, 'the new test is the one in suite A');
  assert.equal(proofTool.redOldMatches(fresh, ['src/a.test.ts > suite B > adds']).length, 0);
  assert.equal(proofTool.redOldMatches(fresh, ['src/a.test.ts > suite A > adds']).length, 1);
});

test('[R2.2] red by build: a name in a test\'s title or a string is no use of it', () => {
  const text = `describe('calc', () => {\n  it('adds a Total', () => {\n    expect(1).toBe(1);\n  });\n});\n`;
  assert.equal(proofTool.usesNames(text, 'calc.test.js', { file: 'calc.test.js', line: 2, titles: ['adds a Total'] }, ['Total']), false);
});

test('[R2.3] skip lines: a runner\'s own skip mark, never a word in a passing test\'s title; the test machine sends them', () => {
  const out = ' ✓ app > shows skipped rows 3ms\n ↓ app > shows the label\n   Skipped Api.Tests.T.Adds [1 ms]\n ok 3 - later # SKIP\n';
  assert.deepEqual(proofTool.skipLinesOf(out), [' ↓ app > shows the label', '   Skipped Api.Tests.T.Adds [1 ms]', ' ok 3 - later # SKIP']);
  const line = proofTool.greenSkipLine(['↓ a']);
  assert.deepEqual(proofTool.readGreenSkipLine(line), ['↓ a']);
});

test('[R2.4] a new test added skipped is named NOT PROVEN, never hidden behind "every new test passed"', () => {
  const f = fixture();
  amend(f, { 'app.test.cjs': `describe('app', () => {\n${it('older test')}${it('keeps the total')}${it('shows the label')}  it.skip('later', () => {\n    expect(1).toBe(2);\n  });\n});\n` });
  f.mode('both');
  const r = f.proof();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /TEST NOT PROVEN ✗ later: this change adds it skipped, so it never runs and cannot fail/);
});

test('[R2.5] red by build on the test machine: a C# test is sent with its class, and the plan keeps the class', () => {
  const t = { file: 'Api.Tests/T.cs', line: 3, titles: ['Adds'] };
  Object.defineProperty(t, 'klass', { value: 'TotalTests', enumerable: false });
  assert.equal(proofTool.buildRedName(t), 'TotalTests.Adds');
  assert.equal(JSON.parse(JSON.stringify(proofTool.planBuildTests([t])))[0].klass, 'TotalTests');
  assert.equal(proofTool.buildRedName({ titles: ['adds'] }), 'adds');
});

test('[R2.6] a command that picks tests by name answers only for the new tests it picks', () => {
  const pick = proofTool.nameFilterOf(['npx', 'vitest', 'run', '-t', 'keeps the total']);
  assert.equal(pick({ titles: ['keeps the total'] }), true);
  assert.equal(pick({ titles: ['shows the label'] }), false);
  const dn = proofTool.nameFilterOf(['dotnet', 'test', '--filter', 'FullyQualifiedName~TotalTests']);
  const cs = { titles: ['Adds'] }; Object.defineProperty(cs, 'klass', { value: 'TotalTests' });
  assert.equal(dn(cs), true);
  assert.equal(proofTool.nameFilterOf(['npx', 'vitest', 'run']), null);
  // The real proof: only "keeps the total" fails on the old code, and the command picks only it.
  const f = fixture();
  f.mode('one');
  const r = spawnSync(process.execPath, [script, '--repo', f.repo, '--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--', process.execPath, 'check.cjs', '-t', 'keeps the total'],
    { encoding: 'utf8', windowsHide: true, timeout: 120000, env: process.env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /shows the label/);
});

test('[R2.7] a vitest file that throws a plain Error while it loads: no test ran, the stop leaves no entry', () => {
  const output = ' FAIL  src/a.test.ts [ src/a.test.ts ]\nError: boom\n ❯ src/a.test.ts:1:7\n\n Test Files  1 failed (1)\n      Tests  no tests\n';
  assert.equal(proofTool.noTestRan({ output, code: 1, why: proofTool.failureReasons(output) }), true);
  const f = fixture();
  const check = fs.readFileSync(path.join(f.repo, 'check.cjs'), 'utf8').replace('if (mode === "nomodule")', 'if (mode === "plainload") { console.log(" FAIL  app.test.cjs [ app.test.cjs ]" + nl + "Error: boom"); process.exit(1); }\nif (mode === "nomodule")');
  amend(f, { 'check.cjs': check });
  f.mode('plainload');
  const r = f.proof();
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /no test ran before this stop, so it leaves no proof entry behind/);
  assert.deepEqual(f.entries(), []);
});

test('[R2.8] the test file gained a test: a wider one-run proof releases the older one-run entry; its older tests were never its to prove', () => {
  const f = fixture();
  f.mode('both');
  assert.equal(f.proof().status, 0);
  const [now] = f.entries();
  recordTool.writeEntry(f.repo, 'older', { ok: true, base: 'main', command: now.command, cwd: now.cwd, breaks: 0, old: true, green: true, oneRun: true,
    files: { 'app.test.cjs': 'a'.repeat(40) }, targets: {}, caught: { 'app.test.cjs': [{ line: 6, title: 'keeps the total', ran: 'keeps the total', by: 'old code' }] }, code: 'f'.repeat(40) });
  const rec = recordTool.readRecord(f.repo);
  rec.entries.older.at = '2026-01-01T00:00:00.000Z';
  const old = recordTool.oldEntries(f.repo, rec).get('older');
  assert.equal(old && old.released, true, JSON.stringify(old));
});

test('[R2.9] the test machine\'s saved log keeps the one-run verdict said after it came back', () => {
  const body = proofTool.remoteLogBody('remote lines', ['RED-PROOF: on pc2', '  TEST ✓ adds: old code RED', proofTool.ONE_RUN_PROVED], true);
  assert.match(body, /^remote lines\n {2}TEST ✓ adds: old code RED\nRED-PROOF: PROVED ✓ — one run/);
  assert.equal(proofTool.remoteLogBody('remote lines', ['RED-PROOF: PROVED ✓ — x'], false), 'remote lines');
});
