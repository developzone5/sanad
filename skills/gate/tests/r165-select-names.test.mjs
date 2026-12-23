// 2026-12-21 (owner, 1.6.5 item 8): "a table test named in mustFail by its template title or by a row's real title gets the
// same answer ...; one shared pattern." proof-select.mjs (which tests a break runs) and proof-record.mjs namedBy read a part
// as plain words of the title: a row's real title named no test there, while the proof's own reading (test-names.mjs) named
// the table test. Every reader now takes test-names.mjs; a table test still runs the full command (its rows are made at run
// time), and helper-tests.mjs reads a filled-in title by the same pattern.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { selectCommand } from '../scripts/proof-select.mjs';
import { namedBy } from '../scripts/proof-record.mjs';

const table = { file: 'web/src/count.test.ts', titles: ['[C10] count %i picks %s'], skipped: false };
const plain = { file: 'web/src/other.test.ts', titles: ['[C11] the card shows the count'], skipped: false };
const cmd = ['vitest', 'run'];

test('[item 8] a row\'s real title names the table test in proof-select, as in the proof (full command: rows are made at run time)', () => {
  const r = selectCommand(cmd, ['count 11 picks tasksMany'], [table, plain], { cwd: 'web' });
  assert.equal(r.narrowed, false);
  assert.match(r.why, /has placeholders, filled in at run time/, r.why);
  assert.doesNotMatch(r.why, /names no declared test/);
});

test('[item 8] the template title and a row title give the same answer through namedBy', () => {
  assert.equal(namedBy(['count %i picks %s'], table), true, 'the template title as written');
  assert.equal(namedBy(['count 11 picks tasksMany'], table), true, 'a row\'s real title');
  assert.equal(namedBy(['nothing like it'], table), false);
  assert.equal(namedBy(['the card shows'], plain), true, 'plain words of a plain title, as before');
});
