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

// 2026-12-20 (Codex attack on PR 117).
test('[1.6.3 5] a ticket list with a missing number refuses the plan: no line takes the check of another', () => {
  const got = ticketCover({ lines: 'T1. The list is sorted\nT3. The list can be exported\n', check: '- [T1] newest first\n- [T2] the Arabic plural shows\n- [T3] the file holds every row\n' });
  assert.deepEqual(got.errors, ['the ticket\'s lines file (lines.md) is not numbered in order: its line 2 is T3. Write it again from the whole ticket, so no line is lost and none takes the check of another']);
});

// 2026-12-20 (second Codex read of PR 117).
test('[1.6.3 5] a line lost at the end, or behind a split mark, refuses the plan; a tag of the ticket\'s own is no cover', () => {
  const check = '- [T1] newest first\n- [T2] the file holds every row\n- [T3] the Arabic plural shows\n';
  const lost = { lines: 'T1. The list is sorted\nT2. The list can be exported\n', check, ticket: 'The list is sorted.\nThe list can be exported.\nArabic plurals show.\n' };
  assert.deepEqual(ticketCover(lost).errors, ['the ticket has 3 lines and lines.md holds only 2. Write it again from the whole ticket, so no line is lost and none takes the check of another']);
  assert.deepEqual(ticketCover({ ...lost, ticket: 'The list is sorted.\nThe list can be exported.\n' }).errors, []);
  const split = { prs: 2, current: 1, lines: { T1: 1, T2: 1, T3: 2 } };
  assert.match(ticketCover({ lines: 'T1. The list is sorted\nT3. [set aside: PR 2 of 2] The list can be exported\n', check, split }).errors.join('\n'), /is not numbered in order: its line 2 is T3/);
  const tag = ticketCover({ lines: 'T1: [CSV] Export orders.\n', check: '- [T1] [CSV] Export orders.\n' });
  assert.match(tag.errors.join('\n'), /^T1 of the ticket has no cover: .*its check line only repeats the ticket's words/);
  // A value in brackets is the result to prove, and it is shown.
  const value = ticketCover({ lines: 'T1. [result] after sorting 3,1,2\n', check: '- [T1] [1,2,3] after sorting 3,1,2\n' });
  assert.deepEqual([value.errors, value.rows[0].cover], [[], ['[1,2,3] after sorting 3,1,2']]);
});

test('[1.6.3 5] a check line that only repeats the ticket is no cover; a background mark for that line still is', () => {
  const lines = 'T1. Support Arabic plurals.\nT2. The school asked for this in May\n', check = '- [T1] Support Arabic plurals.\n- [T2] The school asked for this in May\n';
  const got = ticketCover({ lines, check, plan: 'T2: background, no check\n' });
  assert.equal(got.errors.length, 1, got.errors.join('\n'));
  assert.match(got.errors[0], /^T1 of the ticket has no cover: "Support Arabic plurals\.?" \(its check line only repeats the ticket's words\)\. /);
  assert.deepEqual(got.rows.map((r) => r.cover), [[], ['background, nothing to prove: your yes leaves it out']]);
  // Beside a real check line, the repeated one is left out; a text-only change has no check lines to write.
  assert.deepEqual(ticketCover({ lines, check: `${check}- [T1] 3 shows the plural word\n`, plan: 'T2: background, no check\n' }).rows[0].cover, ['3 shows the plural word']);
  assert.deepEqual(ticketCover({ lines, check, textOnly: true }).errors, []);
});

test('[1.6.3 5] a line of another PR shows its check line too', () => {
  const lines = 'T1. The list is sorted\nT2. [set aside: PR 2 of 2] The list can be exported\n', split = { prs: 2, current: 1, lines: { T1: 1, T2: 2 } };
  assert.deepEqual(ticketCover({ lines, split, check: '- [T1] newest first\n- [set aside: PR 2 of 2] [T2] the file holds every row\n' }).rows[1].cover, ['in PR 2 of 2: the file holds every row']);
  assert.deepEqual(ticketCover({ lines, split, check: '- [T1] newest first\n' }).rows[1].cover, ['in PR 2 of 2; its check line is not written yet']);
});

test('[1.6.3 3] on a split task the size shown is the current PR\'s own: a record of another PR or another branch is none', () => {
  const dir = path.join(root, 'split'), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(notes, { recursive: true });
  const git = (...a) => { const r = spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  spawnSync('git', ['init', '-q', '-b', 'pr-two', repo], { windowsHide: true });
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); git('add', 'a.txt'); git('commit', '-qm', 'base');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ repo }));
  const line = (rec) => { assert.equal(typeof planStopTool.planSize, 'function', 'plan-stop.mjs exports planSize'); return planStopTool.planSize((name) => (name === 'size-pr2.json' ? JSON.stringify(rec) : name === 'task.json' ? JSON.stringify({ repo }) : null), { current: 2 }); };
  const rec = { saved: 'medium', why: 'database query shape', pr: 2, branch: 'pr-two', head: git('rev-parse', 'HEAD') };
  assert.equal(line(rec), '▸ size: medium — database query shape');
  for (const other of [{ pr: 1 }, { branch: 'pr-one' }, { head: 'a'.repeat(40) }]) assert.equal(line({ ...rec, ...other }), '', JSON.stringify(other));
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
  // With its check line, every line that needs work is shown with how it is covered; since 1.6.4 item 5 (owner,
  // 2026-12-20: "lines covered the same way share one line"), two lines with one check share one line.
  w('check.md', '- [T1,T3] the list holds only the exams of a current teacher\n- [T2] the count 3 shows the plural word\n');
  const shown = run();
  assert.equal(shown.status, 0, shown.stdout + shown.stderr);
  const lines = shown.stdout.trimEnd().split('\n');
  const at = lines.indexOf(TICKET_HEADING);
  assert.ok(at > 0, shown.stdout);
  assert.equal(lines[0], '▸ size: medium — database query shape');
  // 1.6.5 item 10: each line under a heading is a "- " line.
  assert.deepEqual(lines.slice(at + 1, at + 3), [
    '- T1, T3. The exam list shows each teacher\'s own exams (+1 more line covered the same way) → the list holds only the exams of a current teacher',
    '- T2. A count of 3 to 10 takes the plural word in Arabic → the count 3 shows the plural word',
  ]);
  const full = fs.readFileSync(path.join(notes, 'plan-full.md'), 'utf8');
  assert.match(full, /## EVERY LINE OF THE TICKET, AND HOW IT IS COVERED\n- T1\. The exam list shows each teacher's own exams\n {2}- the list holds only the exams of a current teacher\n- T2\./);
});
