// 2026-11-22 (owner): no time limit and no time target anywhere in the task loop. The timer only measures.
// A size line, a seat's brief or a review brief that sets minutes for the work (a target, a cap, a "still
// running at N minutes" step) fails here. Timeouts that stop a hung program are not work targets and stay.
// 2026-11-30 (owner, light path A task 3): one time budget per size now exists, but only in the settings and in
// sanad.mjs (budgetOf): it stops nothing, it sends the open items but a Blocker or a Bug to the end list. The texts
// read here still set no minutes.
// 2026-12-10 (plugin PR, Part 4): the test of the pages' and prompts' words went (no tool acts on them); the budgets
// file staying gone is what a tool would read.
import './safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const skills = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('the stage budgets file is gone', () => {
  assert.equal(fs.existsSync(path.join(skills, 'gate', 'scripts', 'budgets.json')), false);
});
