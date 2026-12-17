import './safe-env.mjs';
// 2026-12-16 (Codex review PR 114, family 53): the short bot reply never carries a path, a number or a file name. The
// text is cut into phrases (at commas, semicolons and sentence ends); a phrase that holds one becomes "see the details"
// whole: nothing is cut out of a phrase, so nothing half-cut reaches Slack. A stage name that holds one is never named in
// the reply either. Items: R27, R28.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as reply from '../scripts/review-reply.mjs';
import { tempRoot, cleanRoots } from './v16-fixture.mjs';
import { openPlan, ran } from './v16-fix-plan-record.mjs';

test.after(cleanRoots);
const LEAK = /[\\/]|\d|\.[A-Za-z]|Dockerfile/;

test('R28: a phrase holding a path, a number or a file name becomes "see the details" whole', () => {
  assert.equal(reply.plainWords('Dockerfile:42-48 ships .env:15'), 'see the details');
  assert.equal(reply.plainWords('The Dockerfile ships the env file'), 'see the details');
  assert.equal(reply.plainWords('The handler in src/api/users.js:42 skips the owner check (see `lib/auth.ts` line 10), so any signed-in user reads another user\'s orders.'),
    'see the details, so any signed-in user reads another user\'s orders');
  // Round 4 (finding 1): a number that is no line number stays.
  assert.equal(reply.plainWords('Totals drift by 3 cents; the cart rounds twice. See auth.ts. The guest sees the admin page.'),
    'Totals drift by 3 cents; the cart rounds twice. see the details. The guest sees the admin page');
  assert.equal(reply.plainWords('The cart total is wrong.'), 'The cart total is wrong');
  assert.equal(reply.plainWords('a.js, b.js; c.js'), 'see the details');
});

test('R27: a stage name that holds a path or a line break is never named in the reply, and the reply stays five lines', () => {
  const notes = path.join(tempRoot('v16-reply-text'), 'notes');
  const rec = openPlan(notes, 'e'.repeat(40), { tests: 'ci' });
  const name = 'src/auth.js:42\n\nmore';
  ran(reply, notes, name, 'reviewer', 0, 60000, 'failed');
  const out = reply.main(['reply', '--notes', notes, '--findings', rec.file]);
  const lines = out.out.split('\n');
  assert.equal(out.code, 1);
  assert.ok(lines.length <= 5, out.out);
  assert.equal(lines[0], 'Review not finished: a stage (see the details) failed.');
  for (const l of lines) assert.doesNotMatch(l, LEAK, l);
  // The full report in the notes folder keeps the name.
  assert.ok(fs.readFileSync(path.join(notes, 'review-report.md'), 'utf8').includes('src/auth.js:42'));
});

// Round 3 (Codex check f114find, family 53).
test('f114find 53: a file name with no dot (CODEOWNERS, LICENSE, a Brewfile) is never shown in the reply', () => {
  for (const text of ['Check CODEOWNERS before release', 'The LICENSE file is missing', 'The README says otherwise', 'The Brewfile pins it', 'The CHANGELOG lies']) {
    assert.equal(reply.plainWords(text), 'see the details', text);
  }
  // Round 4 (finding 1): a capitalised word ending in "file" is no file name by itself.
  assert.equal(reply.plainWords('Profile edits delete every account'), 'Profile edits delete every account');
  assert.equal(reply.plainWords('The license check is missing'), 'The license check is missing', 'a plain word stays');
});

test('f114find 53: digits of any script, and full-width path signs, are never shown in the reply', () => {
  // Round 4 (finding 1): digits of any script are cut as a line number (":٤٢", "line ٤٢"); a count stays.
  for (const text of ['Fails at line ٤٢', 'Fails at line ४२', 'Fails in src／a', 'Fails at ：４２']) {
    assert.equal(reply.plainWords(text), 'see the details', text);
  }
  assert.equal(reply.plainWords('Returns ５００ for a guest'), 'Returns ５００ for a guest');
  const notes = path.join(tempRoot('v16-reply-digits'), 'notes');
  const rec = openPlan(notes, 'e'.repeat(40), { tests: 'none' });
  ran(reply, notes, 'stage line ٤٢', 'reviewer', 0, 60000, 'failed');
  assert.equal(reply.main(['reply', '--notes', notes, '--findings', rec.file]).out.split('\n')[0], 'Review not finished: a stage (see the details) failed.');
});
