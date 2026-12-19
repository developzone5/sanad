import './safe-env.mjs';
// 2026-12-19 (owner, 1.6.3 item 5): "the plan lists every requirement line of the ticket, each with how it will be covered,
// so I can see from the plan alone that nothing is missed. In the TUW-271 trial the plan left out the Arabic word-by-count
// rule, though the code had it."
// plan-stop.mjs ticketCover by itself, then the real `plan-stop.mjs show` on temp notes folders.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as planStopTool from '../scripts/plan-stop.mjs';
import { PLAN_HEADINGS } from '../scripts/steps.mjs';

// The new exports are read through these, so on the old code this file still loads and each test fails by its own assertion.
const ticketCover = (...a) => { assert.equal(typeof planStopTool.ticketCover, 'function', 'plan-stop.mjs exports ticketCover'); return planStopTool.ticketCover(...a); };
const TICKET_HEADING = 'EVERY LINE OF THE TICKET, AND HOW IT IS COVERED';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..', 'scripts', 'plan-stop.mjs');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r163-ticket-cover-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// The trial's ticket, cut to three lines: the count rule of the Arabic word is the one the plan left out.
const LINES = 'T1. The exam list shows each teacher\'s own exams\nT2. A count of 3 to 10 takes the plural word in Arabic\nT3. A former teacher no longer sees the exams\n';

test('[1.6.3 5] a ticket line with no check line refuses the plan, by its number and its words', () => {
  const got = ticketCover({ lines: LINES, check: '- [T1] the list holds only the teacher\'s own exams\n- [T3] a former teacher gets an empty list\n' });
  assert.deepEqual(got.errors, ['T2 of the ticket has no cover: "A count of 3 to 10 takes the plural word in Arabic". Add its check line "- [T2] <the result that proves it>" to check.md, or, for a sentence with nothing to prove, the line "T2: background, no check" to plan.md']);
  assert.deepEqual(got.rows.map((r) => [r.n, r.cover.length]), [[1, 1], [2, 0], [3, 1]]);
});

test('[1.6.3 5] every line is listed with its cover: a check line, a line the owner dropped, background, one check for two lines', () => {
  const lines = `${LINES}T4. [dropped by the user: "not this sprint"] The list can be printed\nT5. The school asked for this in May\n`;
  const check = '- [T1,T3] the list holds only the exams of a current teacher\n- [T2] the count 3 shows the plural word\n- [T2] the count 11 shows the singular word\n';
  const got = ticketCover({ lines, check, plan: '## TASK\nT5: background, no check\n' });
  assert.deepEqual(got.errors, []);
  assert.deepEqual(got.rows.map((r) => [r.n, r.text, r.cover]), [
    [1, 'The exam list shows each teacher\'s own exams', ['the list holds only the exams of a current teacher']],
    [2, 'A count of 3 to 10 takes the plural word in Arabic', ['the count 3 shows the plural word', 'the count 11 shows the singular word']],
    [3, 'A former teacher no longer sees the exams', ['the list holds only the exams of a current teacher']],
    [4, 'The list can be printed', ['left out, in your words: "not this sprint"']],
    [5, 'The school asked for this in May', ['background, nothing to prove: your yes leaves it out']],
  ]);
  // No lines file: refused, never an empty list.
  assert.match(ticketCover({ lines: null, check: '' }).errors[0], /^the ticket's lines are missing \(lines\.md\)/);
});

test('[1.6.3 5] the printed plan shows every ticket line with its cover, and refuses one with none', () => {
  const notes = path.join(root, 'notes');
  fs.mkdirSync(notes, { recursive: true });
  const w = (name, text) => fs.writeFileSync(path.join(notes, name), text);
  w('size.json', JSON.stringify({ saved: 'medium', why: 'database query shape' }));
  w('lines.md', LINES);
  w('plan.md', PLAN_HEADINGS.map((h) => `## ${h}\n${h.toLowerCase()} in plain words\n`).join('\n'));
  w('plan-short.md', '## WHAT I WILL DO\n- show each teacher only the exams of their own classes\n## WHAT CAN STOP IT\n## WHAT BREAKS ON DEPLOY\n## NOT CHECKED\n## ADDED BY ME (NEEDS YOUR YES)\n## MY RECOMMENDATIONS\n');
  w('rests-on.md', '# What this change rests on\n- [rests on it] the exam keeps the teacher who made it | checked: the exam table on the test server\n');
  w('promises.md', '# What this change promises\n- a former teacher sees no exam | test: the exam list test\n');
  const run = () => spawnSync(process.execPath, [tool, 'show', '--notes', notes], { encoding: 'utf8', windowsHide: true });
  // T2 has no check line: the plan is refused, names the line, and prints nothing for the owner.
  w('check.md', '- [T1] the list holds only the teacher\'s own exams\n- [T3] a former teacher gets an empty list\n');
  const refused = run();
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.stdout + refused.stderr, /T2 of the ticket has no cover: "A count of 3 to 10 takes the plural word in Arabic"/);
  assert.doesNotMatch(refused.stdout, /Go with this plan\?/);
  // With its check line, every line is shown, each with how it is covered; two lines with one check name the first.
  w('check.md', '- [T1,T3] the list holds only the exams of a current teacher\n- [T2] the count 3 shows the plural word\n');
  const shown = run();
  assert.equal(shown.status, 0, shown.stdout + shown.stderr);
  const lines = shown.stdout.trimEnd().split('\n');
  const at = lines.indexOf(TICKET_HEADING);
  assert.ok(at > 0, shown.stdout);
  assert.equal(lines[0], '▸ size: medium — database query shape');
  assert.deepEqual(lines.slice(at + 1, at + 4), [
    'T1. The exam list shows each teacher\'s own exams → the list holds only the exams of a current teacher',
    'T2. A count of 3 to 10 takes the plural word in Arabic → the count 3 shows the plural word',
    'T3. A former teacher no longer sees the exams → same as T1',
  ]);
  const full = fs.readFileSync(path.join(notes, 'plan-full.md'), 'utf8');
  assert.match(full, /## EVERY LINE OF THE TICKET, AND HOW IT IS COVERED\n- T1\. The exam list shows each teacher's own exams\n {2}- the list holds only the exams of a current teacher\n- T2\./);
});
