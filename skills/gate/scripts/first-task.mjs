#!/usr/bin/env node
// first-task.mjs — whether this is the developer's first task with Sanad.
//
// 2026-12-12 (owner, PR 3 item 5, D7): "First task = no <state>/first-task.json; it is written when `sanad.mjs end` prints
// END DONE." While the file is missing, `sanad.mjs next` adds one EXPLAIN line per due step (steps.mjs EXPLAIN). The file
// lives in Sanad's state folder (SANAD_STATE_DIR, else ~/.claude/state), never inside a project repository.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const stateOf = (env) => path.resolve((env && env.SANAD_STATE_DIR) || path.join(os.homedir(), '.claude', 'state'));

/** The marker file: <state>/first-task.json. */
export function firstTaskFile(env = process.env) {
  return path.join(stateOf(env), 'first-task.json');
}

/** True while no task has ended with END DONE on this machine (the marker is missing). */
export function isFirstTask(env = process.env) {
  return !fs.existsSync(firstTaskFile(env));
}

/**
 * Writes the marker once (the first END DONE). Returns true when it wrote it now, false when it was there already.
 * A marker that cannot be written throws: the caller says so in one line and never stops the task for it.
 */
export function markFirstTaskDone(env = process.env, now = new Date()) {
  const file = firstTaskFile(env);
  if (fs.existsSync(file)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ firstTaskDone: now.toISOString() }) + '\n');
  return true;
}
