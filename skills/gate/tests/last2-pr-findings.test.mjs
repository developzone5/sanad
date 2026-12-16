// 2026-12-08 (owner, last fix part 2, C11): "the tools enforce part 1's D2 … A P1 cannot be recorded without one of the
// four verification values. A P1 with no separate checking session of its own is recorded as 'code only'. The review
// report prints the verification value next to each finding, and the steps that did not run." These tests run the real
// command on a real findings file.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const gate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'last2-pr-findings-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const fresh = () => path.join(dir, `findings-${++n}.json`);
const run = (...a) => {
  const r = spawnSync(process.execPath, [path.join(gate, 'pr-findings.mjs'), ...a], { encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};

test('[C11] a severity P1 finding without one of the four verification values is refused, and nothing is written', () => {
  const file = fresh();
  const r = run('add', '--file', file, '--severity', 'P1', '--where', 'src/a.ts:12', '--text', 'a null role crashes the bar');
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /^REFUSED: a severity P1 finding needs how it was verified: --verified session\|test\|repro\|code-only$/m);
  assert.equal(fs.existsSync(file), false);
  const bad = run('add', '--file', file, '--severity', 'P1', '--where', 'src/a.ts:12', '--text', 'x', '--verified', 'looked');
  assert.equal(bad.code, 2, bad.out);
  assert.equal(fs.existsSync(file), false);
});

test('[C11] the severity is only read from --severity: a bare P1 (a place number in the other tools) is refused', () => {
  const r = run('add', 'P1', '--file', fresh(), '--where', 'src/a.ts:1', '--text', 'x', '--verified', 'code-only');
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /^REFUSED: a bare word \(P1\) is not read: give the severity as --severity P0\|P1\|P2$/m);
});

test('[C11] a P1 with no checking session of its own is "code only": none named, or one session shared by two P1', () => {
  const file = fresh();
  assert.equal(run('add', '--file', file, '--severity', 'P1', '--where', 'src/a.ts:12', '--text', 'first bug', '--verified', 'test', '--how', 'a.test.ts fails: expected "No date"').code, 0);
  const shared1 = run('add', '--file', file, '--severity', 'P1', '--where', 'src/b.ts:3', '--text', 'second bug', '--verified', 'session', '--session', 'check-all');
  assert.equal(shared1.out.trim(), 'RECORDED: F2 · severity P1 · verified: separate session');
  const shared2 = run('add', '--file', file, '--severity', 'P1', '--where', 'src/c.ts:9', '--text', 'third bug', '--verified', 'session', '--session', 'check-all');
  assert.equal(shared2.out.trim(), 'RECORDED: F3 · severity P1 · verified: code only — the session "check-all" also checked another P0 or P1 finding; each needs its own');
  assert.equal(run('add', '--file', file, '--severity', 'P1', '--where', 'src/d.ts:4', '--text', 'fourth bug', '--verified', 'session', '--session', 'check-d').code, 0);
  assert.equal(run('add', '--file', file, '--severity', 'P2', '--where', 'src/e.ts:5', '--text', 'a minor one', '--verified', 'code-only').code, 0);
  assert.equal(run('skip', '--file', file, '--step', 'the full suite', '--why', 'the test machine did not answer').code, 0);
  const r = run('report', '--file', file);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.trim(), [
    'PR FINDINGS: 5',
    'F1 · severity P1 · src/a.ts:12 · verified: code only — a.test.ts fails: expected "No date"',
    '   first bug',
    'F2 · severity P1 · src/b.ts:3 · verified: code only',
    '   second bug',
    'F3 · severity P1 · src/c.ts:9 · verified: code only',
    '   third bug',
    'F4 · severity P1 · src/d.ts:4 · verified: separate session (check-d)',
    '   fourth bug',
    'F5 · severity P2 · src/e.ts:5 · verified: code only',
    '   a minor one',
    'STEPS NOT RUN: 4',
    '   - the checking session of F1 (severity P1): no checking session of its own was named (typed: failing test)',
    '   - the checking session of F2 (severity P1): the session "check-all" also checked another P0 or P1 finding; each needs its own',
    '   - the checking session of F3 (severity P1): the session "check-all" also checked another P0 or P1 finding; each needs its own',
    '   - the full suite: the test machine did not answer',
    // 2026-12-09 (owner, release questions): the report always ends with this section and its count.
    'BEFORE PRODUCTION RELEASE: none',
  ].join('\n'));
});

// Review by Codex (2026-12-08): one session for a P1 and a P2 is not the P1's own session.
test('[C11] a P1 whose session also checked a P2 is "code only"', () => {
  const file = fresh();
  assert.equal(run('add', '--file', file, '--severity', 'P1', '--where', 'src/a.ts:12', '--text', 'a bug', '--verified', 'session', '--session', 'check-1').code, 0);
  assert.equal(run('add', '--file', file, '--severity', 'P2', '--where', 'src/b.ts:3', '--text', 'a minor one', '--verified', 'session', '--session', 'check-1').code, 0);
  const r = run('report', '--file', file);
  assert.match(r.out, /^F1 · severity P1 · src\/a\.ts:12 · verified: code only$/m, r.out);
  assert.match(r.out, /^ {3}- the checking session of F1 \(severity P1\): the session "check-1" also checked a P2 finding; each P0 or P1 needs a session of its own$/m, r.out);
});

// Part 1's end list (2026-12-08): a code-only P1 that names a session printed an empty reason.
test('[C11] a P1 typed code-only that names a session says why, and does not count as that session\'s', () => {
  const file = fresh();
  assert.equal(run('add', '--file', file, '--severity', 'P1', '--where', 'src/a.ts:12', '--text', 'a bug', '--verified', 'code-only', '--session', 'check-1').code, 0);
  assert.equal(run('add', '--file', file, '--severity', 'P1', '--where', 'src/b.ts:3', '--text', 'another bug', '--verified', 'session', '--session', 'check-1').code, 0);
  const r = run('report', '--file', file);
  assert.match(r.out, /^ {3}- the checking session of F1 \(severity P1\): no checking session ran \(typed: code only\)$/m, r.out);
  assert.doesNotMatch(r.out, /: $/m, 'no empty reason');
  assert.match(r.out, /^F2 · severity P1 · src\/b\.ts:3 · verified: separate session \(check-1\)$/m, r.out);
});

test('[C11] every step ran: the report says STEPS NOT RUN: none', () => {
  const file = fresh();
  assert.equal(run('add', '--file', file, '--severity', 'P0', '--where', 'src/a.ts:1', '--text', 'any user deletes any file', '--verified', 'repro', '--session', 'check-1', '--how', 'DELETE /files/9 as a student: 204').code, 0);
  const r = run('report', '--file', file);
  assert.equal(r.out.trim(), 'PR FINDINGS: 1\nF1 · severity P0 · src/a.ts:1 · verified: repro steps run — DELETE /files/9 as a student: 204\n   any user deletes any file\nSTEPS NOT RUN: none\nBEFORE PRODUCTION RELEASE: none');
});
