import './safe-env.mjs';
// 2026-12-20 (owner, 1.6.4 item 5): "Short ticket list. Headings, story, problem and background lines are left out on their
// own, with no yes needed. The plan shows only lines that need work; lines covered the same way share one line. The full
// list stays in plan-full.md."
// These tests pin: lines.mjs marks heading, story, problem and background lines in lines.md, asking nothing; such a line
// needs no check line; the printed plan shows only the lines that need work, one line for lines covered the same way and
// one line that counts the rest; plan-full.md keeps every line with its cover.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as tickets from '../scripts/check-ticket-lines.mjs';
import { PLAN_HEADINGS } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r164-short-ticket-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const node = (tool, ...args) => spawnSync(process.execPath, [path.join(scripts, tool), ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000 });

// A ticket shaped like TUW-273: a story, a problem, background, then the lines that need work.
const TICKET = [
  '## Story',
  'As a teacher, I want to see only my own exams.',
  '',
  '## Problem',
  'Teachers see every exam of the school today.',
  '',
  '## Background',
  'The school asked for this in May.',
  '',
  '## Acceptance criteria',
  '- The exam list shows each teacher\'s own exams.',
  '- A former teacher no longer sees the exams.',
  '- A count of 3 to 10 takes the plural word in Arabic.',
  '',
].join('\n');

test('[1.6.4 item 5] lines.mjs leaves headings, story, problem and background lines out on its own, with no question', () => {
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  const from = path.join(notes, 'ticket-in.md');
  fs.writeFileSync(from, TICKET);
  const out = path.join(notes, 'lines.md');
  const r = node('lines.mjs', '--from', from, '--out', out);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const rows = fs.readFileSync(out, 'utf8').split('\n').filter((l) => /^T\d+\./.test(l));
  assert.deepEqual(rows, [
    'T1. [left out on its own: heading] Story',
    'T2. [left out on its own: story] As a teacher, I want to see only my own exams.',
    'T3. [left out on its own: heading] Problem',
    'T4. [left out on its own: problem] Teachers see every exam of the school today.',
    'T5. [left out on its own: heading] Background',
    'T6. [left out on its own: background] The school asked for this in May.',
    'T7. [left out on its own: heading] Acceptance criteria',
    'T8. The exam list shows each teacher\'s own exams.',
    'T9. A former teacher no longer sees the exams.',
    'T10. A count of 3 to 10 takes the plural word in Arabic.',
  ]);
  assert.match(r.stdout, /^LEFT OUT ON THEIR OWN: T1 \(heading\), T2 \(story\), T3 \(heading\), T4 \(problem\), T5 \(heading\), T6 \(background\), T7 \(heading\) — /m);
  assert.doesNotMatch(r.stdout.split('\n').find((l) => l.startsWith('LEFT OUT')), /--go|\byes\b/i, 'no yes is asked for a left-out line');
  // A ticket of such lines only keeps every line: nothing would be left to prove.
  fs.writeFileSync(from, '## Background\nThe school asked for this in May.\n');
  const only = node('lines.mjs', '--from', from, '--out', out);
  assert.equal(only.status, 0, only.stdout + only.stderr);
  assert.doesNotMatch(fs.readFileSync(out, 'utf8'), /left out on its own/);
});

test('[1.6.4 item 5] a left-out line needs no check line and is read as no live line', () => {
  assert.ok(tickets.LEFT_OUT instanceof RegExp, 'check-ticket-lines.mjs exports LEFT_OUT');
  const d = tickets.droppedOf('T2. [left out on its own: story] As a teacher, I want to see only my own exams.');
  assert.ok(d, 'droppedOf reads a left-out line');
  assert.equal(d.leftOut, 'story');
  assert.equal(d.text, 'As a teacher, I want to see only my own exams.');
  assert.equal(tickets.droppedOf('T2. [left out on its own: anything] words'), null, 'only the four kinds count');
  assert.equal(tickets.droppedOf('T2. As a teacher, I want it.'), null);
});

test('[1.6.4 item 5] the printed plan shows only lines that need work, one line for lines covered the same way; plan-full.md keeps all', () => {
  const notes = fs.mkdtempSync(path.join(root, 'plan-'));
  const w = (name, text) => fs.writeFileSync(path.join(notes, name), text);
  w('size.json', JSON.stringify({ saved: 'medium', why: 'database query shape' }));
  w('lines.md', [
    'T1. [left out on its own: story] As a teacher, I want to see only my own exams.',
    'T2. The exam list shows each teacher\'s own exams',
    'T3. A former teacher no longer sees the exams',
    'T4. A count of 3 to 10 takes the plural word in Arabic',
    'T5. [dropped by the user: "not this sprint"] The list can be printed',
    'T6. The school asked for this in May',
    '',
  ].join('\n'));
  w('plan.md', PLAN_HEADINGS.map((h) => `## ${h}\n${h.toLowerCase()} in plain words\n`).join('\n') + '\nT6: background, no check\n');
  w('plan-short.md', '## WHAT I WILL DO\n- show each teacher only the exams of their own classes\n## WHAT CAN STOP IT\n## WHAT BREAKS ON DEPLOY\n## NOT CHECKED\n## ADDED BY ME (NEEDS YOUR YES)\n## MY RECOMMENDATIONS\n');
  w('rests-on.md', '# What this change rests on\n- [rests on it] the exam keeps the teacher who made it | checked: the exam table on the test server\n');
  w('promises.md', '# What this change promises\n- a former teacher sees no exam | test: the exam list test\n');
  w('check.md', '- [T2,T3] the list holds only the exams of a current teacher\n- [T4] the count 3 shows the plural word\n');
  const r = node('plan-stop.mjs', 'show', '--notes', notes);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  const at = lines.indexOf('EVERY LINE OF THE TICKET, AND HOW IT IS COVERED');
  assert.ok(at > 0, r.stdout);
  assert.deepEqual(lines.slice(at + 1, at + 4), [
    'T2, T3. The exam list shows each teacher\'s own exams (+1 more line covered the same way) → the list holds only the exams of a current teacher',
    'T4. A count of 3 to 10 takes the plural word in Arabic → the count 3 shows the plural word',
    '(3 lines need no work here and are not shown: T1, T5, T6; every line is in plan-full.md)',
  ]);
  assert.doesNotMatch(r.stdout, /As a teacher|can be printed|asked for this in May/);
  const full = fs.readFileSync(path.join(notes, 'plan-full.md'), 'utf8');
  for (const want of [/- T1\. As a teacher, I want to see only my own exams\.\n {2}- left out on its own: story, nothing to prove/, /- T3\. A former teacher no longer sees the exams\n {2}- the list holds only the exams of a current teacher/, /- T5\. The list can be printed\n {2}- left out, in your words: "not this sprint"/, /- T6\. The school asked for this in May\n/]) assert.match(full, want);
});
