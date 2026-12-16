import './safe-env.mjs';
// 2026-12-16 (Codex review PR 114, family 47): a finding's severity is the most severe any reviewer gave it (its --by
// pairs), never recorded lower, and never read lower from a saved record. A flag given twice is refused, so no reviewer is
// lost to a second --by. A P0 to P2 finding that names no reviewer gives no MERGE. Items: Q24, R15, R16.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as findings from '../scripts/pr-findings.mjs';
import { tempRoot, cleanRoots } from './v16-fixture.mjs';

test.after(cleanRoots);
const root = tempRoot('v16-floor');
let n = 0;
const fresh = () => path.join(root, `findings-${++n}.json`);
const add = (file, ...a) => findings.main(['add', '--file', file, ...a]);
/** A findings file with these findings saved in it. */
const record = (list) => { const f = fresh(); fs.writeFileSync(f, JSON.stringify({ findings: list, skipped: [] })); return f; };

test('Q24: one reviewer\'s P1 is never recorded lower, nor as a release question', () => {
  const file = fresh();
  assert.throws(() => add(file, '--severity', 'P2', '--where', 'src/a.js:3', '--text', 'The owner check is skipped.', '--verified', 'session', '--session', 'check F1', '--by', 'claude:P1'),
    /REFUSED: a reviewer gave this finding severity P1 \(claude P1\): the main session never records it below severity P1/);
  assert.throws(() => add(file, '--severity', 'release', '--where', 'src/a.js:3', '--text', 'Is it needed?', '--fact', 'x', '--searched', 'docs/', '--by', 'codex:P2'),
    /never records it below severity P2, and a confirmed bug is never a release question/);
  assert.equal(fs.existsSync(file), false, 'nothing recorded');
  assert.equal(findings.floorOf(findings.parseBy('claude:P0,codex:P2')), 'P0');
  assert.equal(findings.floorOf(findings.parseBy('claude:P2,codex:P1')), 'P1');
  assert.match(add(file, '--severity', 'P1', '--where', 'src/a.js:3', '--text', 'The owner check is skipped.', '--verified', 'session', '--session', 'check F1', '--by', 'claude:P1'), /^RECORDED: F1 · severity P1/);
});

test('R15: a flag given twice is refused, so a second --by never hides the first', () => {
  const file = fresh();
  assert.throws(() => add(file, '--severity', 'P2', '--where', 'src/a.js:3', '--text', 't', '--verified', 'code-only', '--by', 'claude:P1', '--by', 'codex:P1'), /REFUSED: --by is given twice/);
  assert.throws(() => add(file, '--severity', 'P1', '--severity', 'P2', '--where', 'src/a.js:3', '--text', 't', '--verified', 'code-only', '--by', 'claude:P2'), /REFUSED: --severity is given twice/);
  assert.equal(fs.existsSync(file), false, 'nothing recorded');
});

test('R16: a saved finding counts at the most severe severity its reviewers gave', () => {
  const file = record([{ severity: 'P2', where: 'src/a.js:3', text: 'The owner check is skipped.', verified: 'session', session: 'check F1', by: [{ by: 'claude', severity: 'P1' }, { by: 'codex', severity: 'P1' }] }]);
  const v = findings.verdictOf(findings.readFindings(file));
  assert.deepEqual([v.verdict, v.blockers.length, v.blockers[0].severity], ['DO NOT MERGE', 1, 'P1']);
  assert.match(findings.report(findings.readFindings(file)), /^F1 · severity P1 · src\/a\.js:3/m);
});

test('47: a P0 to P2 finding that names no reviewer gives no MERGE', () => {
  const file = record([{ severity: 'P2', where: 'src/a.js:3', text: 'A nit.', verified: 'code-only' }]);
  const v = findings.verdictOf(findings.readFindings(file));
  assert.equal(v.verdict, 'NOT COMPLETE');
  assert.deepEqual(v.unsure, ['F1 names no reviewer that reported it (--by)']);
  const named = record([{ severity: 'P2', where: 'src/a.js:3', text: 'A nit.', verified: 'code-only', by: [{ by: 'claude', severity: 'P2' }] }]);
  assert.equal(findings.verdictOf(findings.readFindings(named)).verdict, 'MERGE');
});
