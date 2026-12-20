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
