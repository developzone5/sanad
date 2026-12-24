'use strict';
// task-resume.cjs — after a compact or a resume, one short block that puts a running Sanad task back on its rails.
//
// 2026-12-21 (owner, 1.6.5 item 1): "on SessionStart (compact, resume), when this work tree has an active Sanad task
// (notes-dir.mjs taskDirOf), add one short context block: repo, notes folder, size, and 'run sanad.mjs next now and follow
// it; start no proof, suite or review by hand; a tool's usage comes from --help, never from its source'. Nothing when no
// task is active." A trial: the context ran out twice, and for about 47 minutes after the first compact no `sanad.mjs next`
// ran; a whole break proof was started by hand and waited on before any review.
//
// session-start.js runs on every SessionStart (hooks.json gives it no matcher; the host names the cause in `source`:
// startup, resume, clear, compact, fork). Only `compact` and `resume` get the block. The task is found by notes-dir.mjs
// taskDirOf itself (a child process: that file is an ES module and this hook is not), so a pointer that names another
// work tree's task, a broken pointer or a notes folder with no task.json gives no block. Any error, or no time left: no
// block. The block only tells; it lets nothing through and no guard reads it.
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPTS = path.join(ROOT, 'skills', 'gate', 'scripts');
const SOURCES = new Set(['compact', 'resume']);
const SIZES = ['tiny', 'small', 'medium', 'big'];

const slash = (p) => String(p).replace(/\\/g, '/');
// One full path as one shell word, the same in Bash and in PowerShell.
// 2026-12-22 (third read of 1.6.5): a path with an apostrophe was escaped Bash's way, and PowerShell could not read the
// command. The rule is help.mjs shellWord's (the reason for each form is there); `,` and `~` stay bare here as before.
const APOSTROPHE = /['‘’‚‛]/;
function q(value) {
  const s = slash(value);
  if (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(s)) return s;
  if (!APOSTROPHE.test(s)) return `'${s}'`;
  return /[$`"“”„!]/.test(s) ? s.replace(/['‘’‚‛]+|[^\w@%+=:.\/'‘’‚‛-]+/g, (part) => (APOSTROPHE.test(part) ? `"${part}"` : `'${part}'`)) : `"${s}"`;
}

// The child: taskDirOf of the folder, then the task it holds (readTask), then its size. Prints {repo, notes, size} or nothing.
// 2026-12-21 (Codex review of 1.6.5, C3): "A task record with tree A's `top` and tree B's `repo` prints a command targeting
// B with A's notes." taskDirOf checks the record's `top`; the block printed its `repo`. The block now comes only when the
// task's own repository, by its real git top, is this work tree's git top; the two are compared by their real paths,
// letter case kept (only Windows folds it), so two trees whose names differ only in case on Linux are never one task.
// C4: "A Tiny task resumes with 'not set yet'. A Small second PR can resume as Big using the first PR's record." The size
// is read by Sanad's own read-only readers: on a split task the current PR's record as the plan stop reads it (plan-stop.mjs
// planSize: its PR, the branch checked out now, its commit in HEAD's history), else siblings.mjs taskSize (the larger of
// size.json and size.txt, tiny included). A split that cannot be read, or a record of another PR, gives no size.
const FIND = `
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const [scripts, dir] = process.argv.slice(1);
const load = (name) => import(pathToFileURL(path.join(scripts, name)).href);
const { taskDirOf, readTask } = await load('notes-dir.mjs');
const notes = taskDirOf(dir);
const task = notes ? readTask(notes) : null;
const top = (at) => {
  const t = execFileSync('git', ['-C', at, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  const real = fs.realpathSync.native(t).split(path.sep).join('/');
  return process.platform === 'win32' ? real.toLowerCase() : real;
};
if (task && top(task.repo) === top(dir)) {
  let size = '';
  try {
    const { readSplit } = await load('split.mjs');
    const split = readSplit(notes);
    if (split) {
      const { planSize } = await load('plan-stop.mjs');
      const once = (name) => { try { return fs.readFileSync(path.join(notes, name), 'utf8'); } catch { return ''; } };
      const m = /^▸ size: (text only|small|medium|big) — /.exec(planSize(once, split));
      size = m ? (m[1] === 'text only' ? 'tiny' : m[1]) : '';
    } else size = (await load('siblings.mjs')).taskSize(notes);
  } catch { size = ''; }
  process.stdout.write(JSON.stringify({ repo: task.repo, notes, size }));
}
`;

/** The task of the work tree at `cwd`: { repo, notes, size }, or null (no task, another tree's task, an error, no time). */
function findTask(cwd, timeout) {
  if (!(timeout > 0)) return null;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', FIND, SCRIPTS, cwd], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout, windowsHide: true });
  if (r.error || r.status !== 0) return null;
  try {
    const t = JSON.parse(String(r.stdout || '').trim() || 'null');
    if (!(t && typeof t.repo === 'string' && t.repo && typeof t.notes === 'string' && t.notes)) return null;
    return { repo: t.repo, notes: t.notes, size: SIZES.includes(t.size) ? t.size : '' };
  } catch { return null; }
}

/** The lines of the block for this SessionStart input, or [] when none is due. */
function resumeLines(input, cwd, timeout) {
  const source = String((input && input.source) || '');
  if (!input || input.hook_event_name !== 'SessionStart' || !SOURCES.has(source)) return [];
  const task = findTask(cwd, timeout);
  if (!task) return [];
  const size = task.size;
  const next = `node ${q(path.join(SCRIPTS, 'sanad.mjs'))} next --repo ${q(task.repo)} --notes ${q(task.notes)}`;
  return [
    `Sanad task in progress (after a ${source}):`,
    `- repo: ${slash(task.repo)}`,
    `- notes folder: ${slash(task.notes)}`,
    `- size: ${size || 'not set yet'}`,
    `Run ${next} now and follow it; start no proof, suite or review by hand; a tool's usage comes from --help, never from its source.`,
  ];
}

module.exports = { resumeLines, findTask, SOURCES };
