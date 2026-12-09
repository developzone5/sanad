// 2026-12-09 (owner, sanad-last-5 item 4, text only): "when a change has items that touch different files, they are built
// at the same time by helper agents, one per group of files, while the main session does the item that needs it; the other
// engine's check of an item starts as soon as that item's commit exists. Items that touch the same file stay in one hand."
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const page = () => fs.readFileSync(path.join(skills, 'sanad', 'reference', 'workflow-changes.md'), 'utf8');

test('[item 4] a Sanad change builds items of different files at the same time, one helper per group, each checked at its own commit; one file stays in one hand', () => {
  const line = page().split(/\r?\n/).find((l) => l.startsWith('- **Items built at the same time** (2026-12-09, owner):')) || '';
  assert.ok(line, 'the rule line is missing');
  assert.match(line, /when a change has items that touch different files, they are built at the same time by helper agents, one per group of files, while the main session builds the item that needs it/);
  assert.match(line, /Items that touch the same file stay in one hand: the same helper, or the main session\./);
  assert.match(line, /Each item gets its own commit, and the other engine's check of an item starts as soon as that item's commit exists, without waiting for the other items\./);
  assert.match(line, /never runs git commands that change the work tree \(no add, commit, checkout or stash\): the main session reads its diff and commits it\./);
  // Which wins: the batch rule (one PR, one install), the tests before the install, and who writes behavior code.
  assert.match(line, /Which wins: this rule decides who builds which item and when each check starts; "Workflow fixes are batched" still holds \(one PR, one merge, one install of every item together\)/);
  assert.match(line, /"Tests before the install"/);
  assert.match(line, /CLAUDE\.md "Opus writes all behavior code"/);
  // It sits beside the other rules of this page, before the tests rule, and the kinds line keeps its batch sentence.
  assert.ok(page().indexOf('- **Items built at the same time**') < page().indexOf('- **Tests before the install**'));
  assert.match(page(), /Workflow fixes are batched: every agreed fix first, then one PR, one merge, one update of the other machine\./);
});
