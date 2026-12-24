import './safe-env.mjs';
// 2026-12-22 (third read of 1.6.5): "`LIB-12: Encrypt Backups`, a blank line, `User Feedback`, then a user story leaves only
// `User Feedback` to prove." The title is left out only when another line certainly asks for something; a line that may be a
// heading itself is no such line. The tickets are invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ticketParts, leftOutKinds } from '../scripts/lines.mjs';

/** The lines of a ticket that stay to be proved. */
const toProve = (...rows) => {
  const parts = ticketParts(rows.join('\n')), kinds = leftOutKinds(parts);
  return parts.filter((p, i) => !kinds[i]).map((p) => p.text);
};
const TITLE = 'LIB-12: Encrypt Backups', STORY = 'As a user, I want secure storage.';

test('the title stays when the only other line to prove may be a heading', () => {
  assert.deepEqual(toProve(TITLE, '', 'User Feedback', STORY), [TITLE, 'User Feedback']);
  // The same line with a blank line under it, with a small letter, a colon, a number or a label, in a table, and in Arabic.
  for (const line of ['User Feedback', 'User feedback', 'User Feedback:', '1. User Feedback', 'Priority: High', '| User | Feedback |', 'آراء القراء']) {
    assert.ok(toProve(TITLE, '', line, '', STORY).includes(TITLE), line);
  }
});

test('the title is still left out beside a line that certainly asks for something', () => {
  for (const rows of [['The shelf opens in one second.'], ['- Dark Mode'], ['Teachers only'], ['Requirements', 'Dark Mode'], ['Expected: one card'],
    ['User Feedback', '- Dark Mode'], ['Every backup file on the shelf server is encrypted']]) {
    assert.ok(!toProve(TITLE, '', ...rows).includes(TITLE), rows.join(' / '));
  }
});

test('with no title, a user story beside such a line only is what the ticket asks for', () => {
  assert.deepEqual(toProve('User Feedback', STORY), ['User Feedback', STORY]);
  assert.deepEqual(toProve(STORY, '', '- The shelf opens in one second.'), ['The shelf opens in one second.']);
});
