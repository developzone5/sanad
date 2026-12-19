#!/usr/bin/env node
// before-now.mjs — at "ready for your try", the chat shows by itself what the change achieved, in the owner's language.
//
// 2026-12-15 (owner, 1.5.0 item 42): "Sanad does not tell the owner what it achieved. The owner had to ask for an
// explanation of his own PR. Rule: at "ready for your try", the chat shows by itself, in the owner's language: a
// two-column table "before / now", one row per behaviour that changed, plain words, no code; then the one or two files
// worth reading, with one line why; then anything outside the repo the deploy needs, or "nothing". For a split task the
// table is kept per PR and shown again in the handover and the final report."
//
// The builder writes <notes>/before-now.md in the owner's language, in this fixed shape and nothing else:
//   | <before, in his words> | <now, in his words> |          the table's head: exactly two columns
//   |---|---|
//   | <how it behaved before> | <how it behaves now> |       one row per behaviour that changed, both cells filled
//   (blank line)
//   Files worth reading: <optional heading the chat shows, in his language>
//   - <file, relative to the repository> — <one line why>     one or two lines; each file exists in the repository
//   (blank line)
//   Outside the repo for deploy: <optional heading the chat shows, in his language>
//   - <what the deploy needs outside the repository, and who does it>
//                                                              at least one line; with nothing to do, one line that says
//                                                              "nothing" in his language (the plan's WHAT THIS CHANGE RESTS ON
//                                                              lines and rests-on.md are where the builder looks)
// The tool checks the shape only (simple and safe): it never guesses a row from the diff or from text, and never reads
// what a line means. A line it cannot read plainly is refused, never taken as written. No backtick anywhere: plain words.
//
//   node before-now.mjs show --repo <repo> --notes <dir>
//       Checks the shape and prints the summary between two marks, for the session to show as it is, without being asked.
//       On a split task (<notes>/split.json, split.mjs) the summary is saved for the current PR in
//       <notes>/before-now-prs.json, so the handover (split.mjs --handover) and the final report (run-steps.mjs end)
//       show every PR's table. Exit 0: printed. 1: refused, each problem on its own line, or the change is not ready: its
//       open points are printed in place of the summary (open-points.mjs). 2: usage error.
//   node before-now.mjs all --notes <dir>
//       Prints every saved PR's summary (a split task); exit 0.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';

export const BEFORE_NOW_FILE = 'before-now.md';
export const PER_PR_FILE = 'before-now-prs.json';
export const FILES_LABEL = 'Files worth reading:';
export const OUTSIDE_LABEL = 'Outside the repo for deploy:';
export const MARK_START = '----- before / now: show from here, as it is -----';
export const MARK_END = '----- before / now: to here -----';
const slash = (p) => String(p).replace(/\\/g, '/');
const SEPARATOR_CELL = /^:?-+:?$/;
const FILE_SEP = ' — ';

/** The cells of a table row `| a | b |`, or null when the line is not one plain row (an escaped pipe is refused). */
function cellsOf(line) {
  const t = line.trim();
  if (!t.startsWith('|') || !t.endsWith('|') || t.length < 2 || t.includes('\\|')) return null;
  return t.slice(1, -1).split('|').map((s) => s.trim());
}

// The top folder of the repository (git), else the folder as given.
function topOf(repo) {
  try { return path.resolve(execFileSync('git', ['-C', path.resolve(repo), 'rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 }).trim()); }
  catch { return path.resolve(repo); }
}
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
const fold = (p) => (process.platform === 'win32' ? slash(p).toLowerCase() : slash(p));

/** Why a named file is not a file of the repository ('' when it is one). Relative, no "..", inside, a regular file. */
function fileProblem(name, top) {
  const rel = slash(name);
  if (!rel || /^[A-Za-z]:/.test(rel) || rel.startsWith('/')) return 'give the file relative to the repository, not as a full path';
  if (rel.split('/').some((part) => part === '..')) return 'a file of the repository has no ".." in its path';
  const at = real(path.resolve(top, rel)), root = real(top);
  if (!at || !root) return 'no such file in the repository';
  const inside = fold(at) === fold(root) || fold(at).startsWith(fold(root).replace(/\/$/, '') + '/');
  if (!inside) return 'it lies outside the repository';
  let stat;
  try { stat = fs.statSync(at); } catch { return 'no such file in the repository'; }
  return stat.isFile() ? '' : 'it is not a file';
}

/**
 * Reads <notes>/before-now.md. Returns { exists, problems: [text], summary: [the lines to show] }.
 * `repo` is the repository the files part is checked against.
 */
export function readBeforeNow(notes, repo) {
  const file = path.join(notes, BEFORE_NOW_FILE);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch {
    return { exists: false, problems: [`no ${slash(file)}: write it in the owner's language — the table "| before | now |" (one row per behaviour that changed), then "${FILES_LABEL}" with one or two "- <file> — <why>" lines, then "${OUTSIDE_LABEL}" with its lines`], summary: [] };
  }
  const rows = text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trimEnd());
  const problems = [];
  if (/`/.test(text)) problems.push('no backtick and no code block anywhere: plain words only (a file name is written plainly too)');
  // The parts, in their fixed order: the table, then the files part, then the outside part. Blank lines only between them.
  const filesAt = rows.findIndex((l) => l.startsWith(FILES_LABEL));
  const outsideAt = rows.findIndex((l) => l.startsWith(OUTSIDE_LABEL));
  if (filesAt < 0) problems.push(`the part "${FILES_LABEL}" is missing: one or two "- <file> — <why>" lines under it`);
  if (outsideAt < 0) problems.push(`the part "${OUTSIDE_LABEL}" is missing: its lines under it, or one line that says "nothing" in the owner's language`);
  if (filesAt >= 0 && outsideAt >= 0 && outsideAt < filesAt) problems.push(`"${FILES_LABEL}" comes before "${OUTSIDE_LABEL}"`);
  if (rows.filter((l) => l.startsWith(FILES_LABEL)).length > 1 || rows.filter((l) => l.startsWith(OUTSIDE_LABEL)).length > 1) problems.push('each part is written once');
  if (problems.length && (filesAt < 0 || outsideAt < 0 || outsideAt < filesAt)) return { exists: true, problems, summary: [] };

  // The table: every non-blank line before the files part.
  const table = rows.slice(0, filesAt).filter((l) => l.trim() !== '');
  const tableAt = rows.slice(0, filesAt).map((l, i) => ({ l, i })).filter(({ l }) => l.trim() !== '');
  if (table.length < 3) problems.push('the table needs its head "| before | now |", the line "|---|---|" and at least one row');
  tableAt.forEach(({ l, i }, k) => {
    const cells = cellsOf(l);
    if (!cells) { problems.push(`line ${i + 1} is not a plain table row "| … | … |": ${l.slice(0, 80)}`); return; }
    if (cells.length !== 2) { problems.push(`line ${i + 1} has ${cells.length} columns: the table has exactly two, before and now`); return; }
    if (k === 1) { if (!cells.every((c) => SEPARATOR_CELL.test(c))) problems.push(`line ${i + 1} must be the line "|---|---|" under the head`); return; }
    if (k !== 0 && cells.every((c) => SEPARATOR_CELL.test(c))) { problems.push(`line ${i + 1} is a second "|---|---|" line: one row per behaviour, in plain words`); return; }
    if (cells.some((c) => c === '')) problems.push(`line ${i + 1}: ${k === 0 ? 'the head' : `row ${k - 1}`} has an empty column: fill both, before and now`);
  });

  const part = (from, to) => rows.slice(from + 1, to).map((l, j) => ({ l, i: from + 1 + j })).filter(({ l }) => l.trim() !== '');
  const heading = (at, label) => rows[at].slice(label.length).trim() || label;
  const top = topOf(repo);
  const files = part(filesAt, outsideAt);
  if (files.length < 1 || files.length > 2) problems.push(`"${FILES_LABEL}" has ${files.length} lines: write one or two, the files most worth reading`);
  for (const { l, i } of files) {
    if (!l.startsWith('- ')) { problems.push(`line ${i + 1} under "${FILES_LABEL}" is not a "- <file> — <why>" line`); continue; }
    const at = l.indexOf(FILE_SEP);
    if (at < 0) { problems.push(`line ${i + 1} needs "${FILE_SEP.trim()}" between the file and the one line why: - <file> — <why>`); continue; }
    const name = l.slice(2, at).trim(), why = l.slice(at + FILE_SEP.length).trim();
    if (!why) problems.push(`line ${i + 1} names no reason: one line why the file is worth reading`);
    const bad = fileProblem(name, top);
    if (bad) problems.push(`line ${i + 1}: ${name || '(no file)'} — ${bad}`);
  }
  const outside = part(outsideAt, rows.length);
  if (!outside.length) problems.push(`"${OUTSIDE_LABEL}" has no line: write what the deploy needs outside the repository, or one line that says "nothing" in the owner's language`);
  for (const { l, i } of outside) {
    if (!l.startsWith('- ') || !l.slice(2).trim()) problems.push(`line ${i + 1} under "${OUTSIDE_LABEL}" is not a "- <line>" line`);
  }
  if (problems.length) return { exists: true, problems, summary: [] };
  const summary = [...table, '', heading(filesAt, FILES_LABEL), ...files.map(({ l }) => l), '', heading(outsideAt, OUTSIDE_LABEL), ...outside.map(({ l }) => l)];
  return { exists: true, problems, summary };
}

// The saved split of the notes folder (split.mjs readSplit), or null.
// 2026-12-16 (Codex review PR 113, family 23, F36): a split counts only through readSplit: null (no split.json, or its
// lines restored) saves no per-PR summary, and a bad split.json throws (the run stops naming it), never read as no split.
async function splitOf(notes) {
  const split = (await import('./split.mjs')).readSplit(notes);
  return split && !split.restored ? split : null;
}
const readPerPr = (notes) => {
  try { const got = JSON.parse(fs.readFileSync(path.join(notes, PER_PR_FILE), 'utf8')); return got && typeof got === 'object' && !Array.isArray(got) ? got : {}; } catch { return {}; }
};

/** Saves the summary for PR `pr` of a split task. */
export function savePerPr(notes, pr, prs, summary, now = new Date()) {
  const all = readPerPr(notes);
  all[String(pr)] = { prs, at: now.toISOString(), lines: summary };
  const file = path.join(notes, PER_PR_FILE), temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(all, null, 2) + '\n');
  fs.renameSync(temp, file);
}

/** Every saved PR's summary, in PR order: [{ pr, prs, lines }]. */
export function savedPrs(notes) {
  const all = readPerPr(notes);
  return Object.keys(all).filter((k) => /^\d+$/.test(k) && all[k] && Array.isArray(all[k].lines))
    .sort((a, b) => Number(a) - Number(b)).map((k) => ({ pr: Number(k), prs: all[k].prs, lines: all[k].lines.map(String) }));
}

/**
 * The lines that show every PR's table of a split task (the handover and the final report). `upTo` (a number) lists PRs
 * 1..upTo, naming each with no saved summary. [] when nothing is saved and no PR is named.
 */
export function prTableLines(notes, { upTo = 0 } = {}) {
  const saved = savedPrs(notes);
  const byPr = new Map(saved.map((s) => [s.pr, s]));
  const prs = [...new Set([...saved.map((s) => s.pr), ...Array.from({ length: upTo }, (_, i) => i + 1)])].sort((a, b) => a - b);
  const out = [];
  for (const k of prs) {
    const s = byPr.get(k);
    if (out.length) out.push('');
    out.push(`PR ${k}:`);
    if (s) out.push(...s.lines);
    else out.push(`- not written yet: before-now.mjs show saves it at this PR's ready step`);
  }
  return out;
}

const usage = 'usage: node before-now.mjs show --repo <repo> --notes <dir>\n       node before-now.mjs all --notes <dir>\n';

async function main(argv) {
  const [cmd, ...rest] = argv;
  const val = (k) => { const i = rest.indexOf(k); return i >= 0 && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--') ? rest[i + 1] : undefined; };
  const notes = val('--notes'), repo = val('--repo');
  if (!notes || (cmd !== 'show' && cmd !== 'all') || (cmd === 'show' && !repo)) { process.stderr.write(usage); return 2; }
  const dir = path.resolve(notes);
  if (cmd === 'all') {
    const lines = prTableLines(dir);
    process.stdout.write(lines.length ? `BEFORE / NOW, every PR:\n${lines.join('\n')}\n` : 'BEFORE / NOW: no PR summary saved\n');
    return 0;
  }
  // F36: read the split first, so a bad split.json stops the run before anything is shown or saved.
  const split = await splitOf(dir);
  const r = readBeforeNow(dir, repo);
  if (r.problems.length) {
    process.stdout.write(`BEFORE / NOW: refused — ${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}; fix ${slash(path.join(dir, BEFORE_NOW_FILE))} and run this again\n`);
    for (const p of r.problems) process.stdout.write(`BEFORE / NOW PROBLEM: ${p}\n`);
    return 1;
  }
  // 2026-12-19 (owner, 1.6.3 item 1): this summary is the chat's "ready for your try", so it prints only when every review and
  // the promise check pass on the final code; else the open points print in its place (open-points.mjs).
  // A folder that holds no Sanad task (no task.json) has no review to read.
  const { notReadyLines } = await import('./open-points.mjs');
  const { lines: open, limits } = await notReadyLines({ repo, notes: dir });
  if (open.length) { process.stdout.write(`BEFORE / NOW: not shown, the change is not ready\n${open.join('\n')}\n`); return 1; }
  if (limits.length) process.stdout.write(`KNOWN LIMITS the owner accepted: say them with the summary, one line each\n${limits.map((l) => `- ${l}`).join('\n')}\n`);
  process.stdout.write('BEFORE / NOW: show the lines between the marks to the owner by yourself, as they are, in his language, before the way to try it; no question\n');
  process.stdout.write([MARK_START, ...r.summary, MARK_END].join('\n') + '\n');
  if (split) {
    savePerPr(dir, split.current, split.prs, r.summary);
    process.stdout.write(`BEFORE / NOW SAVED: PR ${split.current} of ${split.prs}; the handover and the final report show every PR's table\n`);
  }
  return 0;
}

if (isMain(import.meta.url)) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) { process.stderr.write(`BEFORE / NOW: could not run (${String(error && error.message || error).split(/\r?\n/)[0]})\n`); process.exitCode = 2; }
}
