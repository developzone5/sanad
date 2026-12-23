// second-pc-fixture.mjs — for tests of the remote path (not a test file itself).
//
// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
// for that task." A saved sanad.remoteHost alone now runs everything on this PC (scripts/remote/second-pc.mjs). A test of
// the remote path writes what `sanad.mjs remote --words` writes after the owner's words were checked: a task for the work
// folder (task.json and the task pointer in the state folder) and that task's second-pc.json. Everything goes into the
// test's own temp folders: `state` is the SANAD_STATE_DIR the code under test reads (pass the returned `env` to a child
// process). There is no environment switch that turns the second PC on: only this record does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const notesDir = await import(pathToFileURL(path.join(scripts, 'notes-dir.mjs')).href);

export const OWNER_WORDS = 'Use the second PC for this task.';
// 2026-12-20 (owner, 1.6.4 item 6): the second PC is on by default for a task in a normal session. `asked: false` writes the
// task alone, which is now on by default; `off: true` writes the owner's "not on pc2" for this task (an off record), which
// is how a test of a normal session keeps everything on this PC.
export const OFF_WORDS = 'Not on the second PC for this task.';

/**
 * Source text for a stand-in second PC that keeps its "C:/R" in the folder R165_PC2 (written with "/"): runThere(program,
 * args, options) runs it, prints its output with that folder named "C:/R" again, and ends with its exit code. The real
 * machine names its own folders, and Node 22 writes each test file by its full path when its output is a pipe (TAP).
 */
export const RUN_THERE = String.raw`const runThere = (exe, args, options) => {
  const r = require('node:child_process').spawnSync(exe, args, { ...options, stdio: ['inherit', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  // The longest separator first: TAP writes each \ of a Windows path twice.
  const asThere = (text) => ['\\\\', '\\', '/'].reduce((t, s) => t.split(process.env.R165_PC2.split('/').join(s)).join('C:' + s + 'R'), text || '');
  require('node:fs').writeFileSync(1, asThere(r.stdout)); require('node:fs').writeFileSync(2, asThere(r.stderr));
  process.exit(r.status === null ? 1 : r.status);
};`;

/**
 * Marks the second PC as asked for in a task of the work folder `repo`.
 * `state`: the state folder (default: a new temp folder); `notes`: the task's notes folder (default: a new temp folder);
 * `asked`: false writes the task alone (the owner did not ask); `startedAt`: the record's task start (default: the task's).
 * `merged`: true for a test that starts a whole proof (--breaks). 2026-12-22 (owner, 1.6.5 addition C): such a proof runs
 * nothing before the task's last review passed, so the task here is one whose reviewed commit (HEAD now) is in its base.
 * Returns { state, notes, env } — env holds SANAD_STATE_DIR for a child process.
 */
export function askSecondPc(repo, { state, notes, asked = true, off = false, merged = false, words = off ? OFF_WORDS : OWNER_WORDS, startedAt } = {}) {
  state = state || fs.mkdtempSync(path.join(os.tmpdir(), 'second-pc-state-'));
  fs.mkdirSync(state, { recursive: true });
  // Beside the state folder, so a test that removes its own temp root removes the notes too.
  notes = notes || fs.mkdtempSync(path.join(path.dirname(path.resolve(state)), 'second-pc-notes-'));
  fs.mkdirSync(notes, { recursive: true });
  const keep = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = state;
  try {
    const task = notesDir.readTask(notes) || notesDir.writeTask(notes, { repo, sides: [], startedAt: new Date(Date.now() - 60000).toISOString() });
    notesDir.setTaskDir(repo, notes);
    if (merged) {
      const id = (rev) => execFileSync('git', ['-C', repo, 'rev-parse', rev], { encoding: 'utf8', windowsHide: true }).trim();
      const commit = id('HEAD'), at = new Date().toISOString();
      notesDir.writeTask(notes, { ...task, base: commit });
      fs.writeFileSync(path.join(notes, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ commit, tree: id('HEAD^{tree}'), kind: 'full', round: 1, seats: ['fresh eyes'], at }] }) + '\n');
    }
    if (asked || off) {
      fs.writeFileSync(path.join(notes, 'second-pc.json'), JSON.stringify({ version: 1, words, ...(off ? { off: true } : {}), at: new Date().toISOString(), startedAt: startedAt || task.startedAt }, null, 2) + '\n');
    }
  } finally {
    if (keep === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = keep;
  }
  return { state, notes, env: { SANAD_STATE_DIR: state } };
}

/**
 * A new temp git repository whose second PC (`host`) the owner asked for in its task: for a script that only checks the
 * ask (orca-launch.sh). Run the script with cwd `repo` and `env` added. `asked`: false leaves the ask out.
 */
export function askedRepo({ host = 'pc2', asked = true } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'second-pc-repo-')));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q');
  git('config', 'sanad.remoteHost', host);
  // 1.6.4 item 6: "not asked" is now the owner's "not on pc2" for this task (with a task, the second PC is on by default).
  const { env } = askSecondPc(repo, { state: path.join(root, 'state'), notes: path.join(root, 'notes'), asked, off: !asked });
  return { root, repo, env };
}
