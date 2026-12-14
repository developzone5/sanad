// 2026-12-12 (owner, PR 3 item 4): Sanad replies in the developer's language. Arabic replies are simple Arabic, with no
// English word inside an Arabic sentence. The rulebook every session and helper gets (sanad-context.js's parts of
// CLAUDE.md) and the plain output style hold that rule, and no longer say "Simple English".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const context = require('../sanad-context.js');

test('[D6] the rulebook parts hold the language rule, within the part limit, and no "Simple English"', () => {
  const parts = context.parts(root);
  const all = parts.join('\n');
  assert.match(all, /Reply in the language of the developer's latest message/);
  assert.match(all, /Arabic: simple Arabic, no English word inside an Arabic sentence/);
  assert.match(all, /a code name, command, file or branch goes alone on its own line or in a code block/);
  assert.match(all, /Machine lines keep their English label/);
  assert.doesNotMatch(all, /Simple English/);
  for (const p of parts) assert.ok(p.length <= context.PART_LIMIT, `a part is ${p.length} characters`);
});

test('[D6] the plain output style follows the developer\'s language, never "simple English"', () => {
  const style = fs.readFileSync(path.join(root, 'output-styles', 'plain-short.md'), 'utf8');
  assert.match(style, /Reply in the language of the developer's latest message/);
  assert.match(style, /Arabic: simple Arabic, no English word inside an Arabic sentence/);
  assert.doesNotMatch(style, /simple English|English as a second language/i);
});

test('[D6] the loop\'s reporting contract names the developer\'s language', () => {
  const skill = fs.readFileSync(path.join(root, 'skills', 'sanad', 'SKILL.md'), 'utf8');
  assert.match(skill, /\*\*The developer's language\.\*\* Reply in the language of the developer's latest message/);
});
