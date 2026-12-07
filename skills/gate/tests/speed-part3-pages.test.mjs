// 2026-12-07 (owner, speed part 3 tasks 3, 4 and 5): what a project task reads, and the two review-checklist lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const skills = path.join(here, '..', '..');
const read = (...p) => fs.readFileSync(path.join(skills, ...p), 'utf8');

test('[task 3] the rules for changing Sanad itself live in their own page; SKILL.md, which every task loads, only points to it', () => {
  const entry = read('sanad', 'SKILL.md');
  assert.equal(entry.includes('Workflow changes have three kinds'), false, 'SKILL.md still holds the kinds paragraph');
  assert.equal(entry.includes('workflow-install.sh'), false, 'SKILL.md still holds the install steps');
  assert.match(entry, /\[workflow-changes\.md\]\(reference\/workflow-changes\.md\)/);
  const page = read('sanad', 'reference', 'workflow-changes.md');
  for (const part of ['Workflow changes have three kinds', 'Kind 1, text only', 'Kind 3, a hook or a tool that decides pass or stop', 'SANAD_REVIEW=<its report file>']) assert.ok(page.includes(part), part);
});

test('[task 3] the last two steps: loop.md runs one command and loads neither the gate nor the ship skill', () => {
  const loop = read('sanad', 'reference', 'loop.md');
  const step = (n) => (new RegExp(`## Step ${n} [^\n]*\n\n([^\n]*)`).exec(loop) || [])[1] || '';
  assert.match(step(5), /node <gate>\/notes\.mjs verdict --gate --notes <notes>`: the gate and ready in one/);
  assert.match(step(5), /load neither `\/gate` nor `\/ship`/);
  assert.doesNotMatch(step(4), /Run `\/gate`|--tests|--build|--attack|--security|--ran/);
  assert.match(step(4), /type no result/);
  assert.ok(Buffer.byteLength(loop) < 14000, `loop.md is ${Buffer.byteLength(loop)} bytes`);
  for (const file of [['gate', 'SKILL.md'], ['ship', 'SKILL.md'], ['sanad', 'reference', 'loop-rare-cases.md']]) assert.doesNotMatch(read(...file), /pass: <real result>/, file.join('/'));
});

test('[task 4] loop.md: the ticket\'s own fault in a place is fixed in this task; only keep: leaves it, shown in the plan; a tagged test closes a touched place', () => {
  const loop = read('sanad', 'reference', 'loop.md');
  const item = (/7\. \*\*Close every place\.\*\*[^\n]*/.exec(loop) || [''])[0];
  assert.match(item, /`→ keep: <what fixing it breaks>`/);
  assert.match(item, /fixed here with its test, never in a separate PR; only `keep:` leaves it, its `KEEP` line in the plan/);
  assert.match(item, /tagged `\[P<n>\]` closes by itself/);
  assert.doesNotMatch(loop, /a known limit, a separate PR, an `OUTSIDE PR` line/, 'the end list no longer offers a separate PR');
});

test('[task 5] the review checklist: a new text gets its own key; a visible change the ticket did not ask for is named in the plan first', () => {
  const list = read('sanad', 'reference', 'review-checklist.md');
  const line = (name) => list.split('\n').find((l) => l.startsWith(`- \`${name}:\``)) || '';
  assert.match(line('TEXT KEYS'), /each new text has its own key\. It never borrows a key whose meaning is something else, such as a table column title used as the "no role" word/);
  assert.match(line('UNASKED CHANGE'), /each change a user can see that the ticket did not ask for .* is named in the plan the user read before code/);
  assert.match(line('UNASKED CHANGE'), /One found only in the diff is a `Question` note\./);
  const loop = read('sanad', 'reference', 'loop.md');
  assert.match(loop, /every visible change the ticket did not ask for in it/, 'the plan names it');
});
