import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildBrief, buildFreshBrief, buildRecheckBrief, NOTE_CAP_TEXT } from '../scripts/review-brief.mjs';

// 2026-11-30 (owner, light path B task 2): the five notes that matter. The Small and Medium briefs ask for the capped
// block (`NOTES (max 5):`, five notes ordered by what a user would see, the rest on one `also:` line); the Big brief
// does not. notes.mjs shows the notes past the five in the owner's end list and asks them once, at the end.
const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'notes.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'note-cap-tools-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const args = (size) => ({ repo: 'C:/r', branch: 'b', base: 'origin/staging', mergeBase: 'a'.repeat(40), ticket: 't', ticketLines: ['x y z'], checks: ['[T1] x'], outside: { other: [], touched: [] }, facts: { stack: '', size: '', callers: '' }, size });

test('the Small and Medium briefs ask for at most five notes and one also: line; the Big brief has no cap', () => {
  for (const size of ['small', 'medium']) {
    for (const brief of [buildBrief(args(size)), buildFreshBrief(args(size))]) {
      assert.ok(brief.includes(NOTE_CAP_TEXT), size);
      assert.match(brief, /open the block with `NOTES \(max 5\):`/);
      assert.match(brief, /the five a user would see first, in that order/);
      assert.match(brief, /one line `also: <each other finding/);
    }
  }
  for (const brief of [buildBrief(args('big')), buildFreshBrief(args('big'))]) assert.ok(!brief.includes('NOTES (max 5):'), 'big');
});

test('the re-check brief takes the cap from the size saved in the notes folder', () => {
  const brief = (size) => {
    const dir = fs.mkdtempSync(path.join(root, 'notes-'));
    fs.writeFileSync(path.join(dir, 'size.txt'), size + '\n');
    return buildRecheckBrief({ repo: 'C:/r', branch: 'b', from: 'a'.repeat(40), to: 'b'.repeat(40), round: 2, notesDir: dir });
  };
  assert.ok(brief('medium').includes(NOTE_CAP_TEXT));
  assert.ok(!brief('big').includes('NOTES (max 5):'));
});

const isolated = () => {
  const cwd = fs.mkdtempSync(path.join(root, 'cwd-'));
  const projects = fs.mkdtempSync(path.join(root, 'projects-'));
  return (cmd) => spawnSync(process.execPath, [script, ...cmd], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_PROJECTS_DIR: projects } });
};
const capped = ['RECOMMEND: FAIL', '', 'NOTES (max 5):',
  ...Array.from({ length: 6 }, (_, i) => `Gap | src/a${i + 1}.ts:${i + 1} | input ${i + 1} | result ${i + 1}`),
  'also: a padded role in the Excel export', 'END NOTES', ''].join('\n');

test('notes.mjs list shows the notes past the five in the owner\'s end list, never as open notes', () => {
  const file = path.join(root, 'review-capped.md');
  fs.writeFileSync(file, capped);
  const run = isolated();
  const r = run(['list', '--reports', file]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^NOTES: 5 open of 7 · /m);
  assert.match(r.stdout, /^FOR THE OWNER'S END LIST — 2 note\(s\) past the reviewer's five: they hold no stop and no push/m);
  assert.match(r.stdout, /^ {2}N6 · Gap · src\/a6\.ts:6 — input 6 — result 6$/m);
  assert.match(r.stdout, /^ {2}N7 · Gap · also: a padded role in the Excel export$/m);
  const open = JSON.parse(run(['list', '--open', '--json', '--reports', file]).stdout);
  assert.deepEqual(open.notes.map((n) => n.n), [1, 2, 3, 4, 5]);
});

test('notes.mjs ask puts the notes past the five to the owner once, at the end, with a recommended answer', () => {
  const file = path.join(root, 'review-capped-ask.md');
  fs.writeFileSync(file, capped);
  const r = isolated()(['ask', '--reports', file]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\d+\. \[N6\] \(past the five\) src\/a6\.ts:6 — input 6 — result 6 · Recommended: leave it for a separate PR \(fix now only on your word\)$/m);
  assert.match(r.stdout, /^\d+\. \[N7\] \(past the five\) also: a padded role in the Excel export · Recommended: /m);
});
