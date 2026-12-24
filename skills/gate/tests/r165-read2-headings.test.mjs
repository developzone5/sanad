import './safe-env.mjs';
// 2026-12-22 (second read of 1.6.5): "`Encrypt Backups` followed directly by `- Retain copies for 30 days.` loses the
// encryption requirement", and an indented `LIB-12: false` was left out as the ticket's title. A line is left out as a heading
// only when its words name a part of a ticket; every other short line stays a line to prove. The tickets are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ticketParts, leftOutKinds } from '../scripts/lines.mjs';

/** The lines of a ticket that are left out, with their kind. */
const leftOut = (...rows) => {
  const parts = ticketParts(rows.join('\n')), kinds = leftOutKinds(parts);
  return parts.map((p, i) => [p.text, kinds[i]]).filter(([, kind]) => kind);
};
const under = (line, ...next) => leftOut('The shelf page is slow.', '', line, ...next);
const ITEM = '- Retain copies for 30 days.';

test('a short line that is a requirement stays, whatever act it names', () => {
  for (const line of [
    'Encrypt Backups', 'Mask Card Numbers', 'Rotate Keys', 'Archive Late Books', 'Throttle Sign Ins', 'Cache Shelf Photos', 'Dark Mode', 'Late Fees',
    'Encrypt Notes', 'Archive Rules', 'Mask Details', 'Encrypt Backups and Notes', 'Goals and Late Fees', 'Rules of the Shelf Encrypt', 'Reader Backups', 'Summary of Fees', 'Reader Details',
    'التشفير الكامل', 'التنبيه الفوري', 'الأرشفة اليومية', 'الأهداف والتشفير', 'التفاصيل المشفرة',
  ]) {
    assert.deepEqual(under(line, ITEM), [], line);
    assert.deepEqual(under(line, 'Copies are kept for 30 days.'), [], line);
  }
});

test('a short line that names a part of a ticket is still left out', () => {
  for (const line of [
    'Main Idea', 'The Goal', 'Goals and Scope', 'Business Rules', 'Current Flow', 'Technical Notes', 'User Journey', 'Purpose of the Change', 'SUMMARY',
    'الأهداف', 'القواعد العامة', 'الفكرة الرئيسية والأهداف',
  ]) assert.deepEqual(under(line, ITEM), [[line, 'heading']], line);
});

test('a short line that stays still ends the section above it, so the lines under it stay too', () => {
  assert.deepEqual(leftOut('Background', 'The school asked in May.', '', 'Encrypt Backups', 'Each copy is stored on the disk.'),
    [['Background', 'heading'], ['The school asked in May.', 'background']]);
});

test('an indented line with a heading\'s mark or name is code: it stays, and so do the lines under it', () => {
  for (const line of ['    # 5 rows per page', '\t# 5 rows per page', '    **Rows**', '    # Background', '    Background:']) {
    assert.deepEqual(leftOut('The shelf page is slow.', '', line, 'Each page holds five rows.'), [], line);
  }
  // Up to three spaces are no code in a ticket's text: the heading is read as before.
  assert.deepEqual(leftOut('The shelf page is slow.', '', '   # Rows', 'Each page holds five rows.'), [['Rows', 'heading']]);
});

test('an indented line is code, never the ticket\'s title', () => {
  for (const pad of ['    ', '\t']) assert.deepEqual(leftOut(`${pad}LIB-12: false`, '', '- The shelf opens in one second.'), []);
  assert.deepEqual(leftOut('LIB-12: Late books on the shelf card', '', '- The shelf opens in one second.'), [['LIB-12: Late books on the shelf card', 'heading']]);
});
