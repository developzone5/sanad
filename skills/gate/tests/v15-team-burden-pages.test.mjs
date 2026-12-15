// 2026-12-15 (owner, 1.5.0 item 47): "Rule: item 1 ("Added by me", built only after the owner's yes) covers tests and
// checks too. A test that makes a future change by other people fail unless they update a list, a snapshot or a count is
// always shown to the owner before it is built, with one line on what it will ask of the team. A test that covers new code
// by reading the code itself needs no such line. Test: ... a page test that the plan and the review checklist say the rule."
// The plan's fixed shape and the test worker's brief are read from the real steps table (steps.mjs), the review checklist
// and the loop from their pages. Nothing is written outside this test's reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as steps from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const plugin = path.resolve(here, '..', '..', '..');
const page = (...p) => fs.readFileSync(path.join(plugin, ...p), 'utf8').replace(/\r\n/g, '\n');
const C = { repo: '/work/repo', notes: '/notes', gate: '/gate' };
const RULE = /test or check that makes a future change by other people fail unless they update a list, a snapshot or a count/;

test('[1.5.0 47] the plan\'s ADDED BY ME line covers tests and checks: one that makes others update a list, a snapshot or a count is always on it, with its ASKS OF THE TEAM line; a test reading the new code needs none', () => {
  const shape = steps.PLAN_SHAPE || [];
  const added = shape.filter((l) => /^3\. ADDED BY ME: /.test(l));
  assert.equal(added.length, 1, shape.join('\n'));
  assert.match(added[0], /A line is built only after his yes to it\./);
  assert.match(added[0], /Tests and checks count too: /);
  assert.match(added[0], RULE);
  assert.match(added[0], /is always on this list, with one line "ASKS OF THE TEAM: <what every later change by others must update, or the suite fails>"/);
  assert.match(added[0], /a test that covers new code by reading the code itself needs no such line/);
});

test('[1.5.0 47] the test worker\'s brief writes no such test unless the plan\'s ADDED BY ME line got the owner\'s yes', () => {
  const step = steps.STEPS.find((s) => s.id === 'tests-fix');
  assert.ok(step, 'the tests-fix step');
  const brief = step.lines(C, {}).map((l) => l.text).find((t) => /a \S+ writes the tests/.test(t)) || '';
  assert.match(brief, /\(7\) no test or check that makes a future change by other people fail unless they update a list, a snapshot or a count \(a pinned list of every route, say\), unless the plan's ADDED BY ME list named it with its ASKS OF THE TEAM line and the owner said yes to it; a test that covers new code by reading the code itself is fine/, brief);
});

test('[1.5.0 47] the review checklist\'s "Every change" lines make such a test with no approved plan line a finding', () => {
  const checklist = page('skills', 'sanad', 'reference', 'review-checklist.md');
  const every = (checklist.split('## Every change')[1] || '').split('\n## ')[0];
  const line = every.split('\n').find((l) => l.startsWith('- `TEAM BURDEN:`')) || '';
  assert.match(line, RULE, every);
  assert.match(line, /is named in the plan's `ADDED BY ME` list with its `ASKS OF THE TEAM` line, approved before code; quote that plan line\./);
  assert.match(line, /One with no such approved line is a `Question` note naming what it will ask of the team; the user decides\./);
  assert.match(line, /A test that covers new code by reading the code itself is not one\.$/);
});

test('[1.5.0 47] the loop\'s plan text says it in one short clause beside ADDED BY ME', () => {
  assert.match(page('skills', 'sanad', 'reference', 'loop.md'), /Its fixed shape \(rare cases, Plan shape, also for linked tickets\): .*`ADDED BY ME:`/);
  const loop = page('skills', 'sanad', 'reference', 'loop-rare-cases.md');
  assert.match(loop, /`ADDED BY ME:` each change he did not ask for, with what breaks if it is left out, built only on his yes and shown before any expert starts \(a test that makes others update a list, snapshot or count too, with what it asks of the team\);/);
});
