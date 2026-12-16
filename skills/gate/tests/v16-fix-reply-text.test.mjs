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
import { openPlan } from './v16-fix-plan-record.mjs';

test.after(cleanRoots);
const LEAK = /[\\/]|\d|\.[A-Za-z]|Dockerfile/;

test('R28: a phrase holding a path, a number or a file name becomes "see the details" whole', () => {
  assert.equal(reply.plainWords('Dockerfile:42-48 ships .env:15'), 'see the details');
  assert.equal(reply.plainWords('The Dockerfile ships the env file'), 'see the details');
  assert.equal(reply.plainWords('The handler in src/api/users.js:42 skips the owner check (see `lib/auth.ts` line 10), so any signed-in user reads another user\'s orders.'),
    'see the details, so any signed-in user reads another user\'s orders');
  assert.equal(reply.plainWords('Totals drift by 3 cents; the cart rounds twice. See auth.ts. The guest sees the admin page.'),
    'see the details; the cart rounds twice. see the details. The guest sees the admin page');
  assert.equal(reply.plainWords('The cart total is wrong.'), 'The cart total is wrong');
  assert.equal(reply.plainWords('a.js, b.js; c.js'), 'see the details');
});

test('R27: a stage name that holds a path or a line break is never named in the reply, and the reply stays five lines', () => {
  const notes = path.join(tempRoot('v16-reply-text'), 'notes');
  const rec = openPlan(notes, 'e'.repeat(40), { tests: 'ci' });
  const name = 'src/auth.js:42\n\nmore';
  reply.stageStart(notes, name, 'reviewer', 0);
  reply.stageEnd(notes, name, 'failed', 60000);
  const out = reply.main(['reply', '--notes', notes, '--findings', rec.file]);
  const lines = out.out.split('\n');
  assert.equal(out.code, 1);
  assert.ok(lines.length <= 5, out.out);
  assert.equal(lines[0], 'Review not finished: a stage (see the details) failed.');
  for (const l of lines) assert.doesNotMatch(l, LEAK, l);
  // The full report in the notes folder keeps the name.
  assert.ok(fs.readFileSync(path.join(notes, 'review-report.md'), 'utf8').includes('src/auth.js:42'));
});
