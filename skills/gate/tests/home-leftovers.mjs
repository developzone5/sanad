// home-leftovers.mjs — 2026-12-22 (owner, 1.6.5): two tests make their folder in the user's home, because the hooks treat a
// temp folder in another way. A run that is stopped, or a file Windows still holds, leaves that folder behind for good. So
// each of the two first removes its own leftovers older than one day: a real folder (never a link) whose name is exactly
// its own prefix and the six characters mkdtemp adds. Everything else in the home folder stays.
// 2026-12-22 (second read of 1.6.5): "An unrelated `~/sanad-walk-backup` folder older than one day gets deleted." Six
// letters are no proof of a test folder. The test now writes a mark that holds the folder's own name into each folder it
// makes, and only a folder with its own mark goes: a copy under another name, a folder kept on purpose (made without a
// mark) and every folder from before the mark stay.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RUNNER_ENV } from './safe-env.mjs';

// safe-env.mjs points HOME into the temp folder, and os.homedir() reads HOME on Linux and macOS: the runner's own home.
export const runnerHome = () => RUNNER_ENV.HOME || os.homedir();
const DAY = 24 * 60 * 60 * 1000;
const MARK = '.sanad-test-folder';
const markText = (dir) => `made by a Sanad test, removed after one day: ${path.basename(dir)}\n`;

/** Writes the mark that lets a later run remove this folder. */
export function markHomeFolder(dir) {
  fs.writeFileSync(path.join(dir, MARK), markText(dir), { flag: 'wx' });
}
/** Makes the test's folder in the home folder, marked as its own; `keep`: the owner keeps it, so it gets no mark. */
export function makeHomeFolder(prefix, { keep = false, home = os.homedir() } = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(home, prefix)));
  if (!keep) markHomeFolder(dir);
  return dir;
}
/** Removes the test's folder, its mark last: when Windows still holds a file in it, a later run knows the rest by the mark. */
export function removeHomeFolder(dir) {
  for (const name of fs.readdirSync(dir)) if (name !== MARK) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
}
// A real file with this folder's own mark; a missing or unreadable one is no mark.
const marked = (dir) => {
  const file = path.join(dir, MARK);
  try { return fs.lstatSync(file).isFile() && fs.readFileSync(file, 'utf8') === markText(dir); } catch { return false; }
};

/** Removes this prefix's marked folders older than one day from the home folder; returns the names removed. Never throws. */
export function clearHomeLeftovers(prefix, home = os.homedir()) {
  if (!/^sanad-[a-z]+-$/.test(prefix)) throw new Error(`not a test folder prefix: ${prefix}`);
  const removed = [];
  let entries = [];
  try { entries = fs.readdirSync(home, { withFileTypes: true }); } catch { return removed; }
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith(prefix) || !/^[A-Za-z0-9]{6}$/.test(e.name.slice(prefix.length))) continue;
    const dir = path.join(home, e.name);
    try {
      if (Date.now() - fs.lstatSync(dir).mtimeMs <= DAY || !marked(dir)) continue;
      removeHomeFolder(dir);
      removed.push(e.name);
    } catch { /* still held by another program: the next run tries again */ }
  }
  return removed;
}
