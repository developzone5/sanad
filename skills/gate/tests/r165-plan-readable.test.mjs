import './safe-env.mjs';
// 2026-12-21 (owner, 1.6.5 item 10): "A readable plan. plan-stop.mjs show: a blank line before each section heading, before
// the ticket block and before the reply line; every line under a heading starts with "- "; a ticket row with right-to-left
// letters prints the ticket text on its own line and its cover on the next line, indented. Same headings, order and limits."
// The fixture has the shape of a real task's notes (plan.md, plan-short.md, ticket.md, lines.md, check.md), with an invented
// ticket whose lines mix English and Arabic words. Everything is written under this test's own temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SECTIONS, TICKET_HEADING, REPLY_LINE, PLAN_QUESTION, PER_SECTION } from '../scripts/plan-stop.mjs';
import { PLAN_HEADINGS } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..', 'scripts', 'plan-stop.mjs');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-plan-readable-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const TICKET = [
  'LIB-12 — Student | كتبي – Show overdue books count on shelf cards',
  '',
  'Steps',
  '1. The student signs in.',
  '2. The student opens كتبي from the side menu.',
  '',
  'Requirements',
  '- The زر الحجز button is hidden from the shelf card.',
  '- The whole shelf card opens the shelf page.',
  '- The word on the tag follows the count: 1 → كتاب; 2 → كتابان; 3 to 10 → كتب.',
  '',
].join('\n');
const LINES = [
  '# Lines (the ticket, verbatim, 2026-12-21)',
  '',
  'T1. LIB-12 — Student | كتبي – Show overdue books count on shelf cards',
  'T2. Steps',
  'T3. 1. The student signs in.',
  'T4. 2. The student opens كتبي from the side menu.',
  'T5. [left out on its own: heading] Requirements',
  'T6. The زر الحجز button is hidden from the shelf card.',
  'T7. The whole shelf card opens the shelf page.',
  'T8. The word on the tag follows the count: 1 → كتاب; 2 → كتابان; 3 to 10 → كتب.',
  '',
].join('\n');
const CHECK = [
  '# Check lines (LIB-12)',
  '',
  '- [T4] A signed-in Student gets the shelf data with the overdue count on each of their own shelf cards.',
  '- [T6] The shelf card has no زر الحجز button.',
  '- [T7] Clicking the card opens the shelf page; the renew button keeps its own action.',
  '- [T8] The Arabic word follows the count: 1 كتاب, 2 كتابان, 3 and 10 كتب.',
  '',
].join('\n');
const PLAN = [
  '# Plan — LIB-12',
  '',
  ...PLAN_HEADINGS.flatMap((h) => [`## ${h}`, h === 'TASK' ? 'Owner: "Do this ticket."' : `${h.toLowerCase()}: one plain line for this change`, '']),
  'T1: background, no check',
  'T2: background, no check',
  'T3: background, no check',
  '',
].join('\n');
const SHORT = [
  '## WHAT I WILL DO',
  '- Each shelf card shows how many books are overdue.',
  '- The hold button goes; a click anywhere on the card opens the shelf.',
  '## WHAT CAN STOP IT',
  '## WHAT BREAKS ON DEPLOY',
  '- Nothing: no database change, and undo is a plain revert.',
  '## NOT CHECKED',
  '- The design board did not open, so the tag follows the student page badge.',
  '## ADDED BY ME (NEEDS YOUR YES)',
  '- The overdue rule moves to one place the librarian list also uses.',
  '- Tests that a visitor gets 401 and a parent gets 403 on this data.',
  '- The guided tour step text changes, since the hold button is gone.',
  '## MY RECOMMENDATIONS',
  '- Should "opens the shelf page" mean the current shelf window? I recommend yes.',
  '',
].join('\n');

function notesDir(name) {
  const d = path.join(root, name);
  fs.mkdirSync(d, { recursive: true });
  const put = (file, text) => fs.writeFileSync(path.join(d, file), text);
  put('size.json', JSON.stringify({ saved: 'medium', why: 'server and page code in one change' }));
  put('ticket.md', TICKET);
  put('lines.md', LINES);
  put('check.md', CHECK);
  put('plan.md', PLAN);
  put('plan-short.md', SHORT);
  put('rests-on.md', '# What this change rests on\n- [rests on it] The overdue date is stored in UTC on each loan | checked: the loans table of the test database\n');
  put('promises.md', '# What this change promises\n- The count is a plain number only, no book id leaves the server | test: the contract test on the shelf card fields\n');
  return d;
}
const show = (notes) => spawnSync(process.execPath, [tool, 'show', '--notes', notes], { encoding: 'utf8', windowsHide: true, timeout: 60000 });

test('[1.6.5 10] the printed plan has a blank line before each heading, the ticket block and the reply line, and a "- " before every line under a heading', () => {
  const notes = notesDir('readable');
  const r = show(notes);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.replace(/\r\n/g, '\n').trimEnd().split('\n');
  assert.match(lines[0], /^▸ size: medium — /);
  assert.deepEqual(lines.slice(1), [
    '',
    'WHAT I WILL DO',
    '- Each shelf card shows how many books are overdue.',
    '- The hold button goes; a click anywhere on the card opens the shelf.',
    '',
    'WHAT CAN STOP IT',
    '- nothing',
    '',
    'WHAT BREAKS ON DEPLOY',
    '- Nothing: no database change, and undo is a plain revert.',
    '',
    'NOT CHECKED',
    '- The design board did not open, so the tag follows the student page badge.',
    '',
    'ADDED BY ME (NEEDS YOUR YES)',
    '- The overdue rule moves to one place the librarian list also uses.',
    '- Tests that a visitor gets 401 and a parent gets 403 on this data. (+1 more in the full plan)',
    '',
    'MY RECOMMENDATIONS',
    '- Should "opens the shelf page" mean the current shelf window? I recommend yes.',
    '',
    TICKET_HEADING,
    '- T4. 2. The student opens كتبي from the side menu.',
    '  → A signed-in Student gets the shelf data with the overdue count on each of their own shelf cards.',
    '- T6. The زر الحجز button is hidden from the shelf card.',
    '  → The shelf card has no زر الحجز button.',
    '- T7. The whole shelf card opens the shelf page. → Clicking the card opens the shelf page; the renew button keeps its own action.',
    '- T8. The word on the tag follows the count: 1 → كتاب; 2 → كتابان; 3 to 10 → كتب.',
    '  → The Arabic word follows the count: 1 كتاب, 2 كتابان, 3 and 10 كتب.',
    '- 4 lines need no work here and are not shown: T1, T2, T3, T5; your yes leaves out T1, T2, T3; every line is in plan-full.md',
    '',
    REPLY_LINE,
    path.resolve(notes, 'plan-full.md'),
    PLAN_QUESTION,
  ]);
});

test('[1.6.5 10] same headings, same order and same limits: every heading once, in order, each with a blank line before it and at most two "- " lines', () => {
  const notes = notesDir('limits');
  const r = show(notes);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.replace(/\r\n/g, '\n').trimEnd().split('\n');
  const heads = lines.filter((l) => SECTIONS.includes(l) || l === TICKET_HEADING);
  assert.deepEqual(heads, [...SECTIONS, TICKET_HEADING], 'the same headings in the same order');
  for (const h of heads) assert.equal(lines[lines.indexOf(h) - 1], '', `a blank line before ${h}`);
  assert.equal(lines[lines.indexOf(REPLY_LINE) - 1], '', 'a blank line before the reply line');
  for (const h of SECTIONS) {
    const at = lines.indexOf(h);
    const under = lines.slice(at + 1, lines.indexOf('', at + 1));
    assert.ok(under.length >= 1 && under.length <= PER_SECTION, `${h}: ${under.join(' / ')}`);
    for (const l of under) assert.match(l, /^- \S/, `${h}: every line starts with "- ": ${l}`);
  }
  // Under the ticket heading each row starts with "- "; only the cover of a right-to-left row is the indented line after it.
  const block = lines.slice(lines.indexOf(TICKET_HEADING) + 1, lines.indexOf('', lines.indexOf(TICKET_HEADING) + 1));
  block.forEach((l, i) => {
    if (l.startsWith('  → ')) assert.match(block[i - 1], /[\u0590-\u08FF]/, `an indented cover follows a right-to-left row: ${block[i - 1]}`);
    else assert.match(l, /^- \S/, l);
  });
  // A right-to-left row holds no cover on the line of its text: the two never share a line.
  for (const l of block.filter((x) => /[\u0590-\u08FF]/.test(x) && x.startsWith('- T'))) assert.equal(block[block.indexOf(l) + 1].startsWith('  → '), true, l);
});
