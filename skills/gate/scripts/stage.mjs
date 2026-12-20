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
//                                                        exit 2: not a git work tree.
// --only keeps the line to the files given (each must be a changed file), for a commit of part of the work.
//
// Which rule wins: this one carries out CLAUDE.md's "Stage named files, never git add ." in Sanad's own steps; the push
// guard (hooks/policy-guard.js) is unchanged and still asks on -u and refuses -A, . and --all.
//
// Author: Eng. Mohammed Almutairi - Developzone.net
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';

// One word for bash: plain when it holds only safe signs, else in single quotes (a ' inside written as '\'').
export const shellWord = (w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${String(w).replace(/'/g, `'\\''`)}'`);
const slash = (p) => String(p).replace(/\\/g, '/');

/** The changed files of the work tree (staged or not, new and not ignored, deleted), by their paths from the top, sorted. */
export function changedFiles(repo) {
  const out = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const parts = out.split('\0');
  const files = new Set();
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const code = entry.slice(0, 2), file = entry.slice(3);
    // A rename or copy is already in the index (git status shows R only for a staged one): its new path is named (a later
    // edit to it is staged too); its old path, in the next part, is already removed there and is not named.
    if (/R|C/.test(code)) { files.add(file); i++; continue; }
    if (code === '!!') continue;
    files.add(file);
  }
  return [...files].sort();
}

/** The line to run: { line, files } — or { line: '', files: [] } when nothing is to be staged. */
export function stageLine(repo, only = []) {
  let files = changedFiles(repo);
  if (only.length) {
    const want = new Set(only.map((f) => slash(path.relative(repo, path.resolve(repo, f)))));
    files = files.filter((f) => want.has(f));
  }
  if (!files.length) return { line: '', files: [] };
  return { line: `git -C ${shellWord(slash(repo))} add -- ${files.map(shellWord).join(' ')}`, files };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--repo');
  const repo = at >= 0 ? argv[at + 1] : '';
  const from = argv.indexOf('--only');
  const only = [];
  if (from >= 0) for (const a of argv.slice(from + 1)) { if (a.startsWith('--')) break; only.push(a); }
  let top = '';
  try { top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo || '.', encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { top = ''; }
  if (!repo || !top) { process.stderr.write('usage: node stage.mjs --repo <repo> [--only <file> ...] (a git work tree)\n'); process.exit(2); }
  const { line } = stageLine(top, only);
  process.stdout.write(line ? `STAGE: run this line as printed (every file named; never git add -u, -A or .):\n${line}\n` : 'STAGE: nothing to stage\n');
}
