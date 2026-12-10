// 2026-11-28 (owner, batch c task 1, the text part only; the note reader is not changed in this branch). In the first
// reviewer run the Claude independent reviewer started each note with a status emoji, following the owner's chat
// rules, and the note reader read none of those 36 notes. Promise: every reviewer agent file, the Codex reviewer roles,
// the report shape and the review briefs give the note shape the note reader reads.
// 2026-11-30 (owner, light path B task 1): a note has one shape now: every one of these files gives the NOTES block line
// `<grade> | <file:line> | <the exact input> | <the wrong result>` between `NOTES:` and `END NOTES`.
// 2026-12-10 (plugin PR, Part 4): only the shape the note reader reads is checked here (its block lines and the note
// line); the prose around it (only the block is read, the chat rules do not apply) is no longer compared word for word.
// Every file is the plugin's own, found from this test's place.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const codexRoles = ['sanad-reviewer.toml', 'sanad-risk-reviewer.toml'].map((n) => path.join(root, 'codex', 'agents', n));
const NOTE_LINE = '<grade> | <file:line> | <the exact input> | <the wrong result>';

test('the reviewer files, the report shape and the review briefs give the one NOTES block shape', async () => {
  const files = [
    path.join(root, 'agents', 'independent-reviewer.md'), path.join(root, 'agents', 'routine-reviewer.md'),
    path.join(root, 'agents', 'recheck-reviewer.md'), ...codexRoles,
    path.join(root, 'skills', 'sanad', 'reference', 'review-checklist.md'),
  ];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes(NOTE_LINE), file);
    assert.match(text, /`NOTES:`[^.]*`END NOTES`/, file);
  }
  const { NOTE_BLOCK } = await import(pathToFileURL(path.join(root, 'skills', 'gate', 'scripts', 'review-brief.mjs')).href);
  for (const token of ['`NOTES:`', '`' + NOTE_LINE + '`', '`END NOTES`', '`NOTES: none`']) assert.ok(NOTE_BLOCK.includes(token), token);
});
