#!/usr/bin/env node
// stage.mjs — the one `git add` line of a commit, with every changed file named (2026-12-20, owner, 1.6.4 item 4).
//
// The owner's words: "Named files. Sanad's own steps stage files by name, never git add -u or -A, so Sanad never stops
// mid-task on a guard it tripped itself." On a big task the builder staged with `git add -u` (or -A) to save typing, the
// push guard asked or refused (CLAUDE.md "Stage named files, never git add ."), and the task stopped there. Sanad's steps now
// print this tool instead of "stage the named files": it reads `git status` and prints one line that names each file:
//   git -C <repo> add -- <file> <file> ...
// changed, new (not ignored) and deleted files alike (git add of a deleted path stages its removal). The builder runs that
// line as printed, so the guard sees named files only. It changes nothing itself; it only prints.
//
//   node stage.mjs --repo <repo> [--only <file> ...]   prints the line (exit 0), or "STAGE: nothing to stage" (exit 0);
//                                                        exit 2: not a git work tree, or --only with no file.
// --only keeps the line to the files given (each must be a changed file), for a commit of part of the work.
//
// Which rule wins: this one carries out CLAUDE.md's "Stage named files, never git add ." in Sanad's own steps; the push
// guard (hooks/policy-guard.js) is unchanged and still asks on -u and refuses -A, . and --all.
//
// Author: Eng. Mohammed Almutairi - Developzone.net
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `stage.mjs — the one git add line of a commit, with every changed file named. It only prints; it changes nothing.
Usage: node stage.mjs --repo <repo> [--only <file> ...]
  --only keeps the line to the files given (each must be a changed file), for a commit of part of the work.
Exit 0: the line, or nothing to stage. 2: not a git work tree, or --only with no file.
Example: node {script} --repo /work/shop --only src/cart.mjs test/cart.test.mjs`);

// One word for bash: plain when it holds only safe signs, else in single quotes (a ' inside written as '\'').
export const shellWord = (w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${String(w).replace(/'/g, `'\\''`)}'`);
const slash = (p) => String(p).replace(/\\/g, '/');

/** The changed files of the work tree (staged or not, new and not ignored, deleted), by their paths from the top, sorted. */
export function changedFiles(repo) {
  // No renames: a moved file is its removed path and its new path, whatever the repository's own rename setting says.
  const out = execFileSync('git', ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const files = new Set();
  for (const entry of out.split('\0')) {
    // "D " is a removal that is already staged: git no longer knows that path, so naming it would fail the whole line.
    if (!entry || entry.startsWith('!!') || entry.startsWith('D  ')) continue;
    files.add(entry.slice(3));
  }
  return [...files].sort();
}

// One path as git add reads it: the file itself, never a pattern (`a[b].js` also matches `ab.js`) and never an option
// (a file named `-A`). 2026-12-20 (Codex attack on PR 118).
const pathspec = (f) => (/[*?[\]\\]|^:/.test(f) ? `:(literal)${f}` : f.startsWith('-') ? `./${f}` : f);

/** The line to run: { line, files } — or { line: '', files: [] } when nothing is to be staged. `only` null: every file. */
export function stageLine(repo, only = null) {
  let files = changedFiles(repo);
  // 2026-12-20 (second read of PR 118): a deleted file whose name is a folder now: `git add` would stage the whole new folder,
  // so its removal is staged by name (git rm --cached, below). A submodule is a folder too, with a .git of its own.
  const isDir = (f) => { try { return fs.lstatSync(path.join(repo, f)).isDirectory() && !fs.existsSync(path.join(repo, f, '.git')); } catch { return false; } };
  if (only) {
    const want = new Set(only.map((f) => slash(path.relative(repo, path.resolve(repo, f)))));
    // Third read of PR 118: `git add -- c/new.js` also stages the removal of the deleted file `c` it replaces, and (last read)
    // `git add -- c` the removal of the deleted c/tracked.js. A changed path around a chosen one, or inside a chosen one that
    // `git add` stages (not a removal staged alone), that is not chosen too is refused: the line stages only the files named.
    const chosen = files.filter((f) => want.has(f));
    const over = files.filter((g) => !want.has(g) && chosen.some((f) => f.startsWith(g + '/') || (g.startsWith(f + '/') && !isDir(f))));
    if (over.length) return { line: '', files: [], refused: `${[...new Set(over)].join(', ')} is changed too, and staging the file named with it stages that change as well: add it to --only, or commit it first` };
    files = files.filter((f) => want.has(f));
  }
  if (!files.length) return { line: '', files: [] };
  const at = `git -C ${shellWord(slash(repo))}`, words = (l) => l.map(pathspec).map(shellWord).join(' ');
  const gone = files.filter((f) => !f.endsWith('/') && isDir(f)), rest = files.filter((f) => !gone.includes(f));
  return { line: [gone.length && `${at} rm --cached -q -- ${words(gone)}`, rest.length && `${at} add -- ${words(rest)}`].filter(Boolean).join(' && '), files };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--repo');
  const repo = at >= 0 ? argv[at + 1] : '';
  const from = argv.indexOf('--only');
  // Every word after --only is a file name (a file may be named `--draft`); only this tool's own --repo ends the list.
  const only = from < 0 ? null : [];
  if (only) for (const a of argv.slice(from + 1)) { if (a === '--repo') break; only.push(a); }
  let top = '';
  try { top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo || '.', encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { top = ''; }
  if (!repo || !top || (only && !only.length)) { process.stderr.write('usage: node stage.mjs --repo <repo> [--only <file> ...] (a git work tree)\n'); process.exit(2); }
  const { line, refused } = stageLine(top, only);
  if (refused) { process.stderr.write(`STAGE: not staged: ${refused}\n`); process.exit(2); }
  process.stdout.write(line ? `STAGE: run this line as printed (every file named; never git add -u, -A or .):\n${line}\n` : 'STAGE: nothing to stage\n');
}
