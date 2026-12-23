import './safe-env.mjs';
// 2026-12-22 (owner, 1.6.5): "Read headings by shape, not only by name: the first line when it starts with the ticket's own ID
// is the title; a short line alone (at most 40 characters, no end mark, a blank line or the start of the text before it)
// directly followed by a list or a paragraph is a heading, in English and Arabic. Keep every protection there is now."
// In a real task only the named heading was marked; the title and two other headings asked for a check line, and the plan was
// refused. Each test holds one line that must be left out now, beside the lines that must stay: a heading left out by
// mistake is a requirement nobody proves. The tickets are invented; everything is written under this test's own temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ticketParts, leftOutKinds } from '../scripts/lines.mjs';
import { ticketCover } from '../scripts/plan-stop.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'lines.mjs');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-ticket-headings-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

/** The texts of a ticket that are left out as headings, as lines.md marks them. */
const headings = (...rows) => {
  const parts = ticketParts(rows.join('\n')), kinds = leftOutKinds(parts);
  return parts.filter((p, i) => kinds[i] === 'heading').map((p) => p.text);
};
/** Whether `line`, in the place of a heading (a blank line before it, a list right after it), is left out as one. */
const asHeading = (line) => headings('The shelf page is slow.', '', line, '- The shelf opens in one second.').includes(line);

const TICKET = [
  'LIB-12 — Reader | كتبي – Put a late books count on shelf cards',
  '',
  'Steps',
  '1. The reader signs in.',
  '2. The reader opens كتبي from the top bar.',
  '',
  'Main Idea',
  'Every shelf card tells how many books are late, so the reader brings back the oldest ones before the others.',
  '',
  'Requirements',
  '- The زر الحجز button is hidden from the shelf card.',
  '- The word on the tag follows the count: 1 → كتاب; 2 → كتابان.',
  '',
].join('\n');

test('the title and the headings known by their shape are left out, shown as headings, and the plan asks no cover for them', () => {
  const notes = fs.mkdtempSync(path.join(root, 'notes-')), from = path.join(notes, 'in.md'), out = path.join(notes, 'lines.md');
  fs.writeFileSync(from, TICKET);
  const r = spawnSync(process.execPath, [script, '--from', from, '--out', out], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = fs.readFileSync(out, 'utf8');
  assert.deepEqual(lines.split('\n').filter((l) => /^T\d+\./.test(l)), [
    'T1. [left out on its own: heading] LIB-12 — Reader | كتبي – Put a late books count on shelf cards',
    'T2. [left out on its own: heading] Steps',
    'T3. 1. The reader signs in.',
    'T4. 2. The reader opens كتبي from the top bar.',
    'T5. [left out on its own: heading] Main Idea',
    'T6. Every shelf card tells how many books are late, so the reader brings back the oldest ones before the others.',
    'T7. [left out on its own: heading] Requirements',
    'T8. The زر الحجز button is hidden from the shelf card.',
    'T9. The word on the tag follows the count: 1 → كتاب; 2 → كتابان.',
  ]);
  assert.match(r.stdout, /^LEFT OUT ON THEIR OWN: T1 \(heading\), T2 \(heading\), T5 \(heading\), T7 \(heading\) — /m);
  const check = '- [T3,T4] the page opens for a signed-in reader\n- [T6] a card with 3 late books shows 3\n- [T8] no hold button is on the card\n- [T9] the count 2 shows its own word\n';
  assert.deepEqual(ticketCover({ lines, check, ticket: TICKET }).errors, []);
  // With no check line for T8 the plan is still refused, and only for that line.
  const errors = ticketCover({ lines, check: check.replace(/^- \[T8\].*\n/m, ''), ticket: TICKET }).errors;
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(errors[0], /^T8 of the ticket has no cover/);
});

test('Arabic headings are read by their shape too; an Arabic line that may say what must be so stays', () => {
  assert.deepEqual(headings('LIB-12 — عدد الكتب المتأخرة', '', 'الخطوات', '1. افتح الرف.', '', 'الفكرة الرئيسية', 'تعرض كل بطاقة عدد الكتب المتأخرة.', '', 'المطلوب', '- يظهر العدد على البطاقة.'),
    ['LIB-12 — عدد الكتب المتأخرة', 'الخطوات', 'الفكرة الرئيسية', 'المطلوب']);
  assert.equal(asHeading('الأهداف والنتائج'), true);
  for (const stays of [
    'الزر مخفي', 'المعلمون فقط', 'يظهر العدد', 'تختفي البطاقة', 'احذف الزر', 'حذف الزر', 'إخفاء الزر', 'لا يظهر الزر', 'الزر لا يظهر', 'يجب الحفظ', 'ويجب الحفظ',
    'ينبغي الحفظ', 'يمكن الحذف', 'يسمح بالصفر', 'الحذف ممنوع', 'الحذف الممنوع', 'الحقول الإلزامية', 'الغاء الطلب', 'الغ الطلب', 'التقط الصورة', 'الحفظ التلقائي', 'بدون صور', 'العدد غير سالب', 'عدد الكتب', 'الجزء 2',
  ]) assert.equal(asHeading(stays), false, stays);
});

test('a short English line that may be a requirement is no heading', () => {
  for (const heading of ['Main Idea', 'Goals', 'Reader Flow', 'Rules of the Shelf', 'Notes & Details', 'USER STORIES OF READERS']) assert.equal(asHeading(heading), true, heading);
  for (const stays of [
    'Delete button hidden', 'Amount can be zero', 'Teachers only', 'main idea', 'Main idea', 'Dark mode',
    // the same kind of line with every word capitalised
    'Delete Button Hidden', 'Amount Can Be Zero', 'Teachers Only', 'No Late Fees', 'Not Editable', 'Never Empty', 'Must Save', 'Cards Without Photos',
    'Hide Old Menu', 'Card Opens Shelf', 'Button Disabled', 'Rows Sortable', 'Validate Dates', 'Name Is Unique', 'Names In Arabic', 'Three Late Books', 'Excel Export', 'Auto Save', 'Mandatory Fields', 'Refreshes Automatically',
    'DELETE BUTTON HIDDEN', 'TEACHERS ONLY', 'Export', 'Hidden',
    // an end mark, a number, a code name, another script, or too long
    'Main Idea.', 'Main Idea:', 'Main Idea?', 'Top 50 Rows', 'ShelfCard', 'shelf_card', 'Main الفكرة', 'The Main Idea of the Shelf Card of the Reader',
  ]) assert.equal(asHeading(stays), false, stays);
});

test('the shape counts only in its place: a blank line before it, a list or a full sentence right under it', () => {
  const at = (...rows) => headings('The shelf page is slow.', ...rows, '', 'The shelf opens in one second.').includes('Main Idea');
  assert.equal(at('', 'Main Idea', '- Cards load late.'), true);
  assert.equal(at('', 'Main Idea', 'Cards load late.'), true);
  assert.equal(at('', 'Main Idea', 'Cards load after the page and the reader waits for', 'the last one.'), true);
  assert.equal(at('Main Idea', '- Cards load late.'), false, 'no blank line before it');
  assert.equal(at('', 'Main Idea', '', '- Cards load late.'), false, 'a blank line after it');
  assert.equal(at('', 'Main Idea'), false, 'nothing under it');
  assert.equal(at('', '- One card.', '', '  Main Idea', '  Cards load late.'), false, 'indented: part of the list item');
  assert.equal(at('', 'Main Idea', 'Reader Name', 'Shelf Number'), false, 'a list with no marks');
  assert.equal(at('', 'Main Idea', 'of the shelf.'), false, 'one sentence over two lines');
  assert.equal(at('', 'Main Idea', '| a | b |'), false, 'a table under it');
  assert.equal(at('', '```', '', 'Main Idea', '- Cards load late.', '```'), false, 'a code line');
  assert.equal(at('', '- Main Idea', '- Cards load late.'), false, 'a list item');
  assert.equal(at('', 'The form has these fields:', '', 'Main Idea', '- at least 3 letters'), false, 'one of the things the line above leads into');
  // Such a heading ends a background section, as any heading of another name does.
  const parts = ticketParts('Background\nThe school asked in May.\n\nMain Idea\nCards load at once.\n');
  assert.deepEqual(parts.map((p) => p.kind), ['heading', 'background', 'heading', '']);
});

test('the first line is the title only with a ticket ID at its very start, and it stays when nothing else would prove it', () => {
  const titled = (first, ...rest) => headings(first, '', ...(rest.length ? rest : ['The shelf opens in one second.'])).includes(first);
  for (const title of ['LIB-12 — Hide the hold button', 'LIB-12: Hide the hold button', '[LIB-12] Hide the hold button', 'LIB-12 Hide the hold button', 'LIB-12']) assert.equal(titled(title), true, title);
  for (const stays of [
    'Hide the hold button', 'Hide the hold button (LIB-12)', 'LIB-12 hides the hold button', 'LIB-12  hides the hold button', 'UTF-8 — Names in every file', 'lib-12 — Hide the hold button',
    'LIB-12 — The hold button must be hidden', 'LIB-12 — Amount can be zero', 'LIB-12 — Readers only', 'LIB-12 — Late fees are not shown', "LIB-12 — The card doesn't open", 'LIB-12 — لا يظهر الزر', 'LIB-12 — ويجب إخفاء الزر', 'LIB-12 — Expected: one card',
  ]) assert.equal(titled(stays), false, stays);
  // A list or a named heading right under the title is as good as a blank line; other text there may belong to it.
  assert.deepEqual(headings('LIB-12 — Hide the hold button', 'Requirements', '- One card.'), ['LIB-12 — Hide the hold button', 'Requirements']);
  assert.deepEqual(headings('LIB-12 — Hide the hold button', '- One card.'), ['LIB-12 — Hide the hold button']);
  assert.deepEqual(headings('LIB-12 — Hide the hold button', 'Related: LIB-13 changes the card'), []);
  assert.deepEqual(headings('LIB-12 — Put a late books count on', 'shelf cards', '', 'The shelf opens in one second.'), []);
  // Full sentences, and an ID on a later line.
  assert.deepEqual(headings('LIB-12 — The card is slow. Hide the photo', '', 'The shelf opens in one second.'), []);
  assert.deepEqual(headings('LIB-12 The card shows no photo of the reader.', '', 'Related: LIB-13'), []);
  assert.deepEqual(headings('LIB-12 The card shows the late books.', '', 'Related: LIB-13'), []);
  assert.deepEqual(headings('The shelf opens in one second.', '', 'LIB-13 — Hide the hold button'), []);
  // The only text, or the only text beside the steps that lead to the fault.
  assert.deepEqual(headings('LIB-12 — Hide the hold button'), []);
  assert.deepEqual(headings('LIB-12 — Hide the hold button', '', 'Steps', '1. Open the shelf.', '2. Press a card.'), ['Steps']);
  assert.deepEqual(headings('LIB-12 — Hide the hold button', '', 'Steps to reproduce:', '1. Open the shelf.'), []);
});
