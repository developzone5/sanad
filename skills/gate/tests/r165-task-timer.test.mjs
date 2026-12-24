import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-21 (Codex review of 1.6.5, finding C2): "After normal task startup, `end --notes N` can make the report show zero
// minutes": start saves the task's timer in N/timer-dir.txt, and a stray N/timer.tsv hid it. Here: the timer the budget line
// of ready, next and the PR text reads (sanad.mjs taskTimer). Everything is written under this test's own temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { taskTimer, TIMER_FILE } from '../scripts/sanad.mjs';
import { workMinutes } from '../scripts/sanad-timer.mjs';

const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-task-timer-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const folder = (name) => { const dir = path.join(root, name); fs.mkdirSync(dir, { recursive: true }); return dir; };
const at = (clock) => `2026-12-21T${clock}:00.000Z`;
const marks = (dir, ...rows) => fs.writeFileSync(path.join(dir, 'timer.tsv'), rows.join('\n') + '\n');
const point = (notes, to) => fs.writeFileSync(path.join(notes, TIMER_FILE), to + '\n');

test('[C2] a stray timer.tsv in the notes folder does not hide the timer start saved: the budget reads the real minutes', () => {
  const timer = folder('timer'), notes = folder('notes');
  marks(timer, `${at('10:00')}\tstep\tplan`, `${at('10:40')}\tstep\tend`);
  point(notes, timer);
  marks(notes, `${at('10:40')}\tstep\tend`);
  assert.equal(taskTimer(notes, ''), timer);
  assert.equal(workMinutes(taskTimer(notes, '')), 40);
});

test('[C2] with no saved timer to read, the marks of the notes folder itself still count', () => {
  const row = `${at('10:00')}\tstep\tplan`;
  const none = folder('no-pointer');
  marks(none, row);
  assert.equal(taskTimer(none, ''), none, 'no timer was saved');
  const gone = folder('gone-pointer');
  marks(gone, row);
  point(gone, path.join(root, 'taken-away'));
  assert.equal(taskTimer(gone, ''), gone, 'the saved timer holds no marks any more');
});
