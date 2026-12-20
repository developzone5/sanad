import './safe-env.mjs';
// 2026-12-20 (owner, 1.6.4 item 1): "Small outputs. Test, build and remote-run output goes to a log file; only a short
// summary comes back (counts, first failures, log path). A big task must not fill the context again and again."
// These tests pin: the summary of a long failed run shows the totals, the first five failing lines, a count of the rest
// and the log's path; a failed check of pre-review with a long output writes it whole to a log and shows a short view;
// a background job that ended shows a short summary, never a 40-line tail; a short output is shown as it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r164-small-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const summary = async () => import(pathToFileURL(path.join(scripts, 'run-summary.mjs')).href);

// A Vitest run of 300 lines with 12 failing tests.
const vitest = () => [
  ...Array.from({ length: 250 }, (_, i) => ` ✓ src/ok${i}.test.ts > works ${i}`),
  ...Array.from({ length: 12 }, (_, i) => ` FAIL  src/bad${i}.test.ts > breaks ${i}`),
  ...Array.from({ length: 30 }, (_, i) => `   at frame ${i}`),
  ' Test Files  12 failed | 250 passed (262)',
  '      Tests  12 failed | 250 passed (262)',
].join('\n');

test('[1.6.4 item 1] the summary of a long failed run: totals, the first five failing lines, a count of the rest, the log path', async () => {
  const { shortSummary, summaryLines, FIRST_FAILS } = await summary();
  assert.equal(FIRST_FAILS, 5);
  const lines = shortSummary(vitest(), { log: '/logs/run.log' });
  assert.deepEqual(lines, [
    'Test Files  12 failed | 250 passed (262)', 'Tests  12 failed | 250 passed (262)',
    'FAIL  src/bad0.test.ts > breaks 0', 'FAIL  src/bad1.test.ts > breaks 1', 'FAIL  src/bad2.test.ts > breaks 2',
    'FAIL  src/bad3.test.ts > breaks 3', 'FAIL  src/bad4.test.ts > breaks 4',
    '… 7 more failing lines in the log', 'full output: /logs/run.log',
  ]);
  // evidence.mjs's summary of a failed receipt: the same first five, then the count.
  const out = path.join(root, 'stdout.log');
  fs.writeFileSync(out, vitest());
  const shown = summaryLines({ status: 'failed', stdout: out, stderr: path.join(root, 'none.log') });
  assert.equal(shown.filter((l) => /FAIL {2}src\/bad/.test(l)).length, 5, shown.join('\n'));
  assert.ok(shown.includes('  … 7 more failing lines in the full output'), shown.join('\n'));
  assert.ok(shown.length <= 10, `${shown.length} lines: ${shown.join('\n')}`);
  // A build with its own error lines and no test totals: the first error lines, never nothing.
  const build = [...Array.from({ length: 80 }, (_, i) => `  Compiling ${i}`), 'a.cs(3,9): error CS1002: ; expected', 'Build FAILED.'].join('\n');
  const b = shortSummary(build, { log: '/logs/b.log' });
  assert.deepEqual(b, ['a.cs(3,9): error CS1002: ; expected', 'Build FAILED.', 'full output: /logs/b.log']);
});

test('[1.6.4 item 1] pre-review: a failed check with a long output writes it to a log and shows a short view', async () => {
  const { preReview } = await import(pathToFileURL(path.join(scripts, 'pre-review.mjs')).href);
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'a'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'a', 'a.cs'), 'class A {}\n');
  git('add', '-A'); git('-c', 'user.name=F', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'base'); git('branch', 'base');
  fs.writeFileSync(path.join(repo, 'a', 'a.cs'), 'class A { }\n');
  git('config', '--add', 'sanad.build', 'a|dotnet build A.sln');
  const long = [...Array.from({ length: 200 }, (_, i) => `  restore step ${i}`), 'a.cs(1,11): error CS1513: } expected', 'Build FAILED.'].join('\n');
  const run = (c) => Promise.resolve(/^build\b/.test(c.name) ? { ...c, code: 1, out: long, ms: 5 } : { ...c, code: c.notRun ? 1 : 0, out: c.notRun || '', ms: 0 });
  const hold = () => ({ limit: { mode: 'one', cores: 4, total: 8 }, held: 'set', why: '', workers: 0, memory: { low: false } });
  const r = await preReview({ repo, base: 'base', node: process.execPath, remote: null, noCache: true, run, hold });
  const at = r.text.split('\n').findIndex((l) => /✗ build a/.test(l));
  assert.ok(at >= 0, r.text);
  const view = [];
  for (const l of r.text.split('\n').slice(at + 1)) { if (!/^ {6}/.test(l)) break; view.push(l.trim()); }
  assert.ok(view.length <= 8, `a short view, not the long output: ${view.length} lines\n${view.join('\n')}`);
  assert.ok(view.includes('a.cs(1,11): error CS1513: } expected'), view.join('\n'));
  const logLine = view.find((l) => l.startsWith('full output: '));
  assert.ok(logLine, view.join('\n'));
  const log = logLine.slice('full output: '.length);
  assert.ok(log.startsWith(path.join(process.env.SANAD_STATE_DIR, 'pre-review-logs').replace(/\\/g, '/')), log);
  assert.equal(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length, 202, 'the log holds the whole output');
});

// ---------- 2026-12-20: findings of the Codex attack on PR 118, each red on the code before its fix ----------
test('[PR 118 attack] the summary never hides a crash after passing totals, counts every failure, and names the error log', async () => {
  const { shortSummary, summaryLines } = await summary();
  const crash = [...Array.from({ length: 40 }, (_, i) => `step ${i}`), '      Tests  1 passed (1)', 'Segmentation fault (core dumped)'].join('\n');
  assert.ok(shortSummary(crash, { failed: true }).includes('Segmentation fault (core dumped)'), shortSummary(crash, { failed: true }).join('\n'));
  assert.ok(!shortSummary(crash).includes('Segmentation fault (core dumped)'), 'a run that passed keeps its totals only');
  const many = Array.from({ length: 48 }, (_, i) => ` FAIL  src/bad${i}.test.ts > breaks ${i}`).join('\n');
  assert.ok(shortSummary(many).includes('… 43 more failing lines in the log'), shortSummary(many).join('\n'));
  const out = path.join(root, 'o.log'), err = path.join(root, 'e.log');
  fs.writeFileSync(out, '      Tests  1 passed (1)\n'); fs.writeFileSync(err, 'the runner stopped early\n');
  const shown = summaryLines({ status: 'failed', stdout: out, stderr: err });
  assert.equal(shown[0], `CHECK_SUMMARY — full output: ${out} and ${err}`);
  assert.ok(shown.includes('  the runner stopped early'), shown.join('\n'));
});

test('[PR 118 attack] the first five failures are one list in the output\'s order: tests, compiler errors, nested TAP, Jest totals', async () => {
  const { shortSummary, summaryLines } = await summary();
  const mixed = ['src/a.ts(3,5): error TS2322: wrong type', ...Array.from({ length: 6 }, (_, i) => ` FAIL  src/bad${i}.test.ts > breaks ${i}`), '      Tests  6 failed (6)'].join('\n');
  const got = shortSummary(mixed, { failed: true });
  assert.deepEqual(got, ['Tests  6 failed (6)', 'src/a.ts(3,5): error TS2322: wrong type', ...Array.from({ length: 4 }, (_, i) => `FAIL  src/bad${i}.test.ts > breaks ${i}`), '… 2 more failing lines in the log']);
  // A passed test's own log line that speaks of an error never takes a real failure's place.
  const noisy = [...Array.from({ length: 6 }, (_, i) => `error: handled on purpose ${i}`), ' FAIL  src/bad.test.ts > breaks', '      Tests  1 failed (1)'].join('\n');
  assert.equal(shortSummary(noisy, { failed: true })[1], 'FAIL  src/bad.test.ts > breaks');
  assert.ok(shortSummary('Test Suites: 1 failed, 2 total\nTests:       1 failed, 4 passed, 5 total\nx').includes('Tests:       1 failed, 4 passed, 5 total'));
  assert.ok(shortSummary('ok 1 - a\n    not ok 2 - nested one\n# pass 1\n# fail 1').includes('not ok 2 - nested one'));
  const out = path.join(root, 'tsc.log'), err = path.join(root, 'tsc-e.log');
  fs.writeFileSync(out, 'src/a.ts(3,5): error TS2322: wrong type\n' + Array.from({ length: 30 }, (_, i) => `note ${i}`).join('\n')); fs.writeFileSync(err, '');
  assert.ok(summaryLines({ status: 'failed', stdout: out, stderr: err }).includes('  src/a.ts(3,5): error TS2322: wrong type'), 'a compiler error is named');
});

test('[PR 118 attack] a failed project check: at most five failing lines of a long output, every line of a short one', async () => {
  const { longFailure, resultLines } = await import(pathToFileURL(path.join(scripts, 'pre-review.mjs')).href);
  const text = [...Array.from({ length: 5 }, (_, i) => `src/a.ts(${i},5): error TS2322: wrong`), ...Array.from({ length: 5 }, (_, i) => ` FAIL  src/bad${i}.test.ts > breaks ${i}`), ...Array.from({ length: 60 }, (_, i) => `line ${i}`)];
  const shown = longFailure('build a', text);
  assert.equal(shown.filter((l) => /error TS|^FAIL /.test(l)).length, 5, shown.join('\n'));
  const short = ['the first line says what broke', ...Array.from({ length: 15 }, (_, i) => `detail ${i}`)];
  assert.equal(typeof resultLines, 'function', 'pre-review.mjs exports how a result is shown');
  const lines = resultLines({ name: 'lint web', code: 1, ms: 5, args: ['x'], out: short.join('\n') });
  for (const l of short) assert.ok(lines.some((x) => x.trim() === l), `${l} is shown`);
});

test('[PR 118 attack] a failed check whose log cannot be saved shows its whole output', async () => {
  const { longFailure } = await import(pathToFileURL(path.join(scripts, 'pre-review.mjs')).href);
  const was = process.env.SANAD_STATE_DIR, file = path.join(root, 'a-file');
  fs.writeFileSync(file, 'x');
  process.env.SANAD_STATE_DIR = file;   // a file stands where the folder should be: nothing can be written under it
  const text = Array.from({ length: 60 }, (_, i) => `line ${i}`);
  try { const got = longFailure('build a', text); for (const l of text) assert.ok(got.includes(l), `${l} is shown`); } finally { process.env.SANAD_STATE_DIR = was; }
});

test('[1.6.4 item 1] a background job that ended: a short summary, never a 40-line tail; a short output as it is', () => {
  const env = { ...process.env };
  const wait = (file) => spawnSync(process.execPath, [path.join(scripts, 'wait-job.mjs'), file], { encoding: 'utf8', env, cwd: root, windowsHide: true, timeout: 60000 });
  const file = path.join(root, 'suite1.output');
  fs.writeFileSync(file, vitest() + '\n\n[exited with code 1]\n');
  const r = wait(file);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.equal(lines[0], `JOB ENDED: suite1 exit 1 — full output: ${file}`);
  assert.ok(lines.length <= 10, `${lines.length} lines: ${r.stdout}`);
  assert.ok(lines.includes('FAIL  src/bad0.test.ts > breaks 0'), r.stdout);
  assert.ok(lines.includes('… 7 more failing lines in the log'), r.stdout);
  assert.ok(!lines.some((l) => /at frame/.test(l)), 'no tail of the run');
  const short = path.join(root, 'short1.output');
  fs.writeFileSync(short, 'one\ntwo\n\n[exited with code 0]\n');
  assert.deepEqual(wait(short).stdout.trim().split(/\r?\n/).slice(1), ['one', 'two', '', '[exited with code 0]']);
});
