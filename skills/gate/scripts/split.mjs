#!/usr/bin/env node
// split.mjs — a task split into several PRs: which PR is the current one, as a saved fact, and the handover file.
//
// 2026-12-15 (owner, 1.5.0 item 8): "'This task has N PRs, PR k is the current one' becomes a saved fact. Checks,
// ticket-line mapping, places and reviews work on the current PR only. The tool sets aside the lines of later PRs and
// restores them."
//   <notes>/split.json = { "prs": N, "current": K, "lines": { "T1": 1, "T3": 2, … }, "starts": { "1": "<ISO>", … }, "at": "<ISO>" }
//   ("starts" is read by sanad-timer.mjs for the time per PR: its shape stays as it is.)
//   node split.mjs --notes <dir> --prs N --current K --lines "1=T1,T2;2=T3,T4"
//       The first time: the map of every ticket line to its PR. Each ticket line that the user did not drop is in exactly
//       one PR, each PR 1..N has a line, and a line the user dropped stays out; otherwise nothing is written and the
//       missing, doubled or unknown lines are named.
//   node split.mjs --notes <dir> --current K       later: the saved map, PR K now the current one
//   node split.mjs --notes <dir> --restore         every set-aside mark taken off; split.json keeps the map and the starts
//   node split.mjs --notes <dir>                   prints the saved fact
// Set aside, in place, each line keeping its number (check-ticket-lines.mjs reads the mark):
//   lines.md:  `T3. [set aside: PR 2 of 2] <the line>`   (a line the user dropped is never touched)
//   check.md:  `- [set aside: PR 2 of 2] [T3] <the line>` — a check line whose [T<n>] sources all belong to other PRs. A
//              check line with no [T<n>] source ([change], [design], [rule: …]) stays: it holds for every PR. A set-aside
//              check line is no check line of this PR, but it keeps its place and its C number (check-ticket-lines.mjs
//              checkRows marks it aside), so every other line keeps its number too.
//   places.md: not changed. A place names its check line (C<n>), never a ticket line, and places.mjs rewrites its own
//              marks on every refresh, so the tool cannot tell a place of another PR plainly. One line says so.
// Changing the current PR records starts[K] = now when PR K has no start yet.
// Prints `SPLIT: this task has N PRs, PR k is the current one` and the set-aside lines.
//
// 2026-12-15 (owner, 1.5.0 item 9): "On pause or stop of a split task, the tool writes one handover file. It holds what
// is done, what is open and not proven, the design for the PRs still to come, the end list, the owner's rules for this
// task, and every local test change with how to undo it."
//   node split.mjs --handover --notes <dir> --repo <repo> [--design <file>]
//       2026-12-16 (Codex review PR 113, family 26): the first section no longer says "Done": the tool proves no line, so
//       it says only what it knows ("PR k — earlier PR, not checked here", "a test quotes it — not proven here").
//       Writes <notes>/handover.md, six sections: Earlier PRs and quoted lines (the lines of earlier PRs, not checked here,
//       and the current PR's lines a test quotes, not proven here),
//       Open and not proven (the current PR's lines no test quotes), Design for the PRs still to come (their lines, then
//       --design, else <notes>/design.md, else "none saved"), End list (notes-dir.mjs readEndList), Owner's rules for this
//       task (notes-dir.mjs readDecisions: the decisions with the owner's words, not kind mine), Local test changes (git
//       status of the test files, each with how to undo it). run-steps.mjs `end` writes it on a split task.
//       2026-12-15 (owner, 1.5.0 item 42): a seventh section, Before and now, per PR (before-now.mjs prTableLines).
// Exit 0: written or printed. 2: usage error or a refused map (nothing written).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { readLines, droppedOf, cover, testFiles, checkRows, TEST_FILE } from './check-ticket-lines.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `split.mjs — a task split into several PRs: which PR is the current one, as a saved fact, and the handover file.
Usage: node split.mjs --notes <dir> --prs N --current K --lines "1=T1,T2;2=T3,T4"   the first time: every ticket line's PR
       node split.mjs --notes <dir> --current K       later: the saved map, PR K now the current one
       node split.mjs --notes <dir> --restore         every set-aside mark taken off; split.json keeps the map and the starts
       node split.mjs --notes <dir>                   prints the saved fact
       node split.mjs --handover --notes <dir> --repo <repo> [--design <file>]   writes <notes>/handover.md
Exit 0: written or printed. 2: usage error or a refused map (nothing written).
Example: node {script} --notes /work/notes/shop-142 --prs 2 --current 1 --lines "1=T1,T2;2=T3"`);

export const SPLIT_FILE = 'split.json';
export const HANDOVER_FILE = 'handover.md';
const MARK = /^\[set aside: PR \d+ of \d+\]\s*/i;
const markOf = (pr, prs) => `[set aside: PR ${pr} of ${prs}]`;
const slash = (p) => String(p).replace(/\\/g, '/');
const quote = (p) => `'${slash(p).replace(/'/g, `'\\''`)}'`;
const usage = (message) => Object.assign(new Error(message), { usage: true });
const readOr = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

/**
 * The saved split record as written, restored or not; null only when there is no split.json.
 * 2026-12-16 (Codex review PR 113, family 23): read strictly. A file that exists but cannot be read, is not JSON, or has the
 * wrong shape throws an error naming the file: prs a whole number of 2 or more, current one of 1..prs, every value of
 * `lines` a whole number in 1..prs under a key T<n>, and (unless restored) every line of lines.md the user did not drop in
 * the map. It is never read as "no split".
 */
export function readSplitRecord(notes) {
  const file = slash(path.join(notes, SPLIT_FILE));
  const again = 'write the map again with --prs, --current and --lines';
  let text;
  try { text = fs.readFileSync(path.join(notes, SPLIT_FILE), 'utf8'); } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw usage(`${file} cannot be read (${error && error.code || error}): fix or move it`);
  }
  let rec;
  try { rec = JSON.parse(text); } catch { throw usage(`${file} is not JSON: ${again}`); }
  const plain = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
  if (!plain(rec) || !Number.isInteger(rec.prs) || rec.prs < 2 || !Number.isInteger(rec.current) || rec.current < 1 || rec.current > rec.prs || !plain(rec.lines)) {
    throw usage(`${file} holds no map (prs of 2 or more, current one of 1..prs, lines): ${again}`);
  }
  const bad = Object.entries(rec.lines).filter(([t, pr]) => !/^T[1-9]\d*$/.test(t) || !Number.isInteger(pr) || pr < 1 || pr > rec.prs).map(([t, pr]) => `${t}=${JSON.stringify(pr)}`);
  if (bad.length) throw usage(`${file} maps a line to no PR of 1..${rec.prs}: ${bad.join(', ')}; ${again}`);
  // 2026-12-16 (Codex recheck PR 113, family 23, round 2): every PR has a ticket line, and `restored` counts only as the
  // boolean true (any other value: the split is live and checked).
  const empty = Array.from({ length: rec.prs }, (_, i) => i + 1).filter((k) => !Object.values(rec.lines).includes(k));
  if (empty.length) throw usage(`${file} gives no ticket line to ${empty.map((k) => `PR ${k}`).join(', ')}: ${again}`);
  const split = { ...rec, restored: rec.restored === true, starts: plain(rec.starts) ? rec.starts : {} };
  if (split.restored) return split;
  const linesText = readOr(path.join(notes, 'lines.md'));
  if (linesText === null) throw usage(`${file} cannot be checked: no lines.md beside it to check its map against`);
  // Round 3 (Codex fflow split.mjs:81): a line that is not in lines.md is refused by name, so it never gives a PR work.
  const rows = ticketOf(linesText).length;
  const unknown = Object.keys(rec.lines).filter((t) => Number(t.slice(1)) > rows);
  if (unknown.length) throw usage(`${file} maps ${unknown.join(', ')}, a line that is not in lines.md (it has T1..T${rows}): ${again}`);
  const missing = ticketOf(linesText).filter((r) => !r.dropped && rec.lines[`T${r.n}`] === undefined).map((r) => `T${r.n}`);
  if (missing.length) throw usage(`${file} puts no PR on ${missing.join(', ')} (a line the user did not drop): ${again}`);
  return split;
}

/** The live split of a notes folder: null when there is no split.json or its lines are restored; throws when it is bad. */
export function readSplit(notes) {
  const split = readSplitRecord(notes);
  return split && !split.restored ? split : null;
}

/** "1=T1,T2;2=T3" → { T1: 1, T2: 1, T3: 2 } and the doubled lines. Anything else in the text is refused. */
export function parseMap(text) {
  const lines = {}, twice = [];
  const parts = String(text || '').split(';').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw usage('--lines needs the map, e.g. --lines "1=T1,T2;2=T3,T4"');
  for (const part of parts) {
    const m = /^(\d+)\s*=\s*(T\d+(?:\s*,\s*T\d+)*)$/i.exec(part);
    if (!m) throw usage(`--lines: "${part}" is not "<PR>=T<n>,T<m>" (e.g. --lines "1=T1,T2;2=T3,T4")`);
    for (const t of m[2].split(',').map((s) => 'T' + Number(s.trim().slice(1)))) {
      if (lines[t] !== undefined) twice.push(t);
      else lines[t] = Number(m[1]);
    }
  }
  return { lines, twice };
}

// The ticket lines of a lines file: [{ n, dropped (by the user), aside }].
function ticketOf(linesText) {
  return readLines(linesText).map((l, i) => {
    const d = droppedOf(l);
    return { n: i + 1, text: d ? d.text : l.replace(/^T\d+:\s*/i, ''), dropped: Boolean(d && !d.setAside) };
  });
}

/** The problems of a map against the lines file ([] when it holds). */
export function mapProblems({ prs, current, lines, twice = [] }, linesText) {
  const out = [];
  if (!Number.isInteger(prs) || prs < 2) out.push('--prs: a split task has 2 PRs or more');
  if (!Number.isInteger(current) || current < 1 || current > prs) out.push(`--current: PR ${current} is not one of PR 1..${prs}`);
  const rows = ticketOf(linesText);
  const byN = new Map(rows.map((r) => [`T${r.n}`, r]));
  const unknown = Object.keys(lines).filter((t) => !byN.has(t));
  const dropped = Object.keys(lines).filter((t) => byN.has(t) && byN.get(t).dropped);
  const missing = rows.filter((r) => !r.dropped && lines[`T${r.n}`] === undefined).map((r) => `T${r.n}`);
  const outside = Object.entries(lines).filter(([, pr]) => pr < 1 || pr > prs).map(([t, pr]) => `${t} (PR ${pr})`);
  if (missing.length) out.push(`missing from the map: ${missing.join(', ')} — every ticket line the user did not drop is in exactly one PR`);
  if (twice.length) out.push(`in the map twice: ${[...new Set(twice)].join(', ')} — a ticket line is in exactly one PR`);
  if (unknown.length) out.push(`not in lines.md: ${unknown.join(', ')} (it has T1..T${rows.length})`);
  if (dropped.length) out.push(`dropped by the user, or left out on its own: ${dropped.join(', ')} — leave such a line out of the map`);
  if (outside.length) out.push(`a PR that is not one of PR 1..${prs}: ${outside.join(', ')}`);
  if (Number.isInteger(prs) && prs >= 2) {
    const empty = Array.from({ length: prs }, (_, i) => i + 1).filter((k) => !Object.values(lines).includes(k));
    if (empty.length) out.push(`no ticket line in ${empty.map((k) => 'PR ' + k).join(', ')}: a PR whose lines are all set aside has nothing to prove`);
  }
  return out;
}

// The lines file with the marks of `split` (null: every mark off). The numbering is checked as lines.mjs dropLine does.
export function markLines(linesText, split) {
  const rows = String(linesText).split('\n');
  const at = rows.map((row, i) => ({ row: row.replace(/\r$/, ''), i })).filter(({ row }) => row.trim() && !row.trim().startsWith('#'));
  if (at.length !== readLines(linesText).length) throw usage('lines.md cannot be read line by line: write it again with lines.mjs --from');
  at.forEach(({ row, i }, k) => {
    const n = k + 1;
    const m = new RegExp(`^(\\s*T${n}[.:]\\s+)(.*)$`, 'i').exec(row);
    if (!m) throw usage(`line ${n} of lines.md does not start with "T${n}.": the file is not numbered in order, write it again with lines.mjs --from`);
    const rest = m[2].replace(MARK, '');
    if (/^\[dropped by the user: /i.test(rest)) return;
    const pr = split ? split.lines[`T${n}`] : undefined;
    const marked = split && pr !== undefined && pr !== split.current ? `${m[1]}${markOf(pr, split.prs)} ${rest}` : `${m[1]}${rest}`;
    rows[i] = marked + (rows[i].endsWith('\r') ? '\r' : '');
  });
  return rows.join('\n');
}

// The check file with the marks of `split` (null: every mark off). A line's own T sources decide; a line with none stays.
export function markChecks(checkText, split) {
  const rows = String(checkText).split('\n');
  let aside = 0;
  rows.forEach((raw, i) => {
    const row = raw.replace(/\r$/, '');
    if (!row.trim() || row.trim().startsWith('#')) return;
    const m = /^(\s*(?:(?:[-*•]|\d+[.)])\s+)?(?:C\d+\.\s+)?)(.*)$/.exec(row);
    const rest = m[2].replace(MARK, '');
    const lead = /^(?:\[[^\]]+\]\s*)+/.exec(rest);
    const ts = lead ? [...lead[0].matchAll(/\[([^\]]+)\]/g)].flatMap((x) => x[1].split(',')).map((s) => s.trim()).filter((s) => /^T\d+$/i.test(s)).map((s) => 'T' + Number(s.slice(1))) : [];
    const prs = split ? ts.map((t) => split.lines[t]).filter((pr) => pr !== undefined) : [];
    const away = split && prs.length && !prs.includes(split.current);
    if (away) aside++;
    rows[i] = (away ? `${m[1]}${markOf(prs[0], split.prs)} ${rest}` : `${m[1]}${rest}`) + (raw.endsWith('\r') ? '\r' : '');
  });
  return { text: rows.join('\n'), aside };
}

/** The lines split.mjs prints for a split: the fact and the set-aside lines. */
// 2026-12-16 (Codex review PR 113, family 25 follow-up): check lines keep their C numbers (check-ticket-lines.mjs checkRows);
// checkLive is the list of this PR's numbers, never a count from C1.
export function statusLines(split, { checkAside = null, checkLive = null } = {}) {
  if (!split) return ['SPLIT: none — this task is one PR'];
  if (split.restored) return [`SPLIT: this task has ${split.prs} PRs; every set-aside line is restored (${split.restoredAt || 'time not saved'})`];
  const away = Object.entries(split.lines).filter(([, pr]) => pr !== split.current).sort((a, b) => Number(a[0].slice(1)) - Number(b[0].slice(1)));
  const out = [`SPLIT: this task has ${split.prs} PRs, PR ${split.current} is the current one`];
  const mine = Object.entries(split.lines).filter(([, pr]) => pr === split.current).map(([t]) => t).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  out.push(`  THIS PR: ${mine.join(', ')}`);
  if (away.length) out.push(`  SET ASIDE: ${away.map(([t, pr]) => `${t} (PR ${pr})`).join(', ')}`);
  if (checkAside !== null) out.push(`  CHECK LINES: ${checkAside} set aside in check.md, each keeping its number; this PR's check lines are ${(checkLive || []).length ? checkLive.map((n) => `C${n}`).join(', ') : 'none'} (every line keeps its C number; tag its tests with these numbers)`);
  out.push('  PLACES: places.md is not changed by the tool: close a place that only another PR changes as "none: set aside for a later part of this split task", and open it again when that part is current');
  return out;
}

const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');

/**
 * Saves the split and sets the lines aside. { notes, prs, current, map (the --lines text), restore, now }.
 * Returns { split, lines (printed) }. Nothing is written when a check fails.
 */
export function saveSplit({ notes, prs, current, map, restore = false, now = new Date() }) {
  const linesFile = path.join(notes, 'lines.md'), checkFile = path.join(notes, 'check.md'), splitFile = path.join(notes, SPLIT_FILE);
  const linesText = readOr(linesFile);
  if (linesText === null) throw usage(`no lines.md in ${slash(notes)}: make it with lines.mjs --from <ticket text> --out <notes>/lines.md`);
  const checkText = readOr(checkFile);
  // A bad split.json stops every use of it, except a new map given in full (--lines), which replaces it.
  let saved;
  try { saved = readSplitRecord(notes); } catch (error) { if (map === undefined || restore) throw error; saved = null; }
  const at = now.toISOString();
  if (restore) {
    if (!saved) throw usage(`no ${SPLIT_FILE} in ${slash(notes)}: nothing to restore`);
    const linesOut = markLines(linesText, null);
    const checks = checkText === null ? null : markChecks(checkText, null);
    const split = { ...saved, at, restored: true, restoredAt: at };
    fs.writeFileSync(linesFile, linesOut);
    if (checks) fs.writeFileSync(checkFile, checks.text);
    writeJson(splitFile, split);
    return { split, lines: statusLines(split) };
  }
  let lines, twice = [];
  if (map !== undefined) ({ lines, twice } = parseMap(map));
  else if (saved) lines = saved.lines;
  else throw usage(`no ${SPLIT_FILE} in ${slash(notes)} yet: give the map the first time: --prs N --current K --lines "1=T1,T2;2=T3,T4"`);
  const total = prs !== undefined ? prs : saved ? saved.prs : undefined;
  if (total === undefined) throw usage('--prs N is needed with the first map');
  if (current === undefined) throw usage('--current K is needed');
  const problems = mapProblems({ prs: total, current, lines, twice }, linesText);
  if (problems.length) throw usage(`the split is not saved, nothing changed:\n  ${problems.join('\n  ')}`);
  const starts = { ...(saved ? saved.starts : {}) };
  if (!starts[String(current)]) starts[String(current)] = at;
  const split = { prs: total, current, lines, starts, at };
  const linesOut = markLines(linesText, split);
  const checks = checkText === null ? null : markChecks(checkText, split);
  fs.writeFileSync(linesFile, linesOut);
  if (checks) fs.writeFileSync(checkFile, checks.text);
  writeJson(splitFile, split);
  // The check lines of this PR by their fixed numbers, as every tool reads them (checkRows keeps a set-aside line in place).
  return { split, lines: statusLines(split, checks ? { checkAside: checks.aside, checkLive: checkRows(checks.text, split).filter((r) => !r.aside).map((r) => r.n) } : {}) };
}

/**
 * The review brief's block (review-brief.mjs): [] when the task is not split or its lines are restored. `current`: the PR
 * the caller's pin was chosen under (2026-12-17, Codex review PR 113, round 4: the brief names the same PR as the pin);
 * not given, the split's own current PR.
 */
export function splitBriefLines(notes, current) {
  // 2026-12-16 (Codex review PR 113, family 23): a split.json that cannot be read throws here too, never "not split".
  const split = readSplit(notes);
  if (!split) return [];
  const pr = Number.isInteger(current) && current >= 1 && current <= split.prs ? current : split.current;
  // Codex round 4 (split.mjs:258): a line the owner dropped after the split is no line to review.
  const rows = ticketOf(readOr(path.join(notes, 'lines.md')) || '');
  const mine = Object.entries(split.lines).filter(([t, k]) => k === pr && !(rows[Number(t.slice(1)) - 1] || {}).dropped).map(([t]) => t).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  return ['## Split task', '', `SPLIT: this task has ${split.prs} PRs; this is PR ${pr}. Review only these ticket lines: ${mine.join(', ')}; lines of other PRs are set aside, not findings.`, ''];
}

function git(repo, args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
}

/** The test files that differ from HEAD in `repo`: [{ file, kind: 'tracked'|'new', undo }]. */
export function localTestChanges(repo) {
  const parts = git(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p || p.length < 4) continue;
    const x = p[0], y = p[1], file = p.slice(3);
    // A rename (R) or copy (C) is followed by its old path.
    const old = x === 'R' || x === 'C' ? parts[++i] : '';
    if (!TEST_FILE.test(file) && !(old && TEST_FILE.test(old))) continue;
    if (x === '?' || x === 'A' || x === 'R' || x === 'C') out.push({ file, kind: 'new', undo: `new file: delete ${quote(file)} to undo${x === '?' ? '' : ` (and unstage it: git rm --cached -- ${quote(file)})`}` });
    else out.push({ file, kind: 'tracked', undo: x === ' ' ? `git restore --source=HEAD -- ${quote(file)}` : `git restore --source=HEAD --staged --worktree -- ${quote(file)}` });
    if (old && x === 'R') out.push({ file: old, kind: 'tracked', undo: `git restore --source=HEAD --staged --worktree -- ${quote(old)}` });
  }
  return out;
}

const byNumber = (a, b) => Number(a.slice(1)) - Number(b.slice(1));

/** Writes <notes>/handover.md. { notes, repo, design (a file), now }. Returns { file, text, counts }. */
export async function writeHandover({ notes, repo, design = '', now = new Date() }) {
  const split = readSplit(notes);
  if (!split) throw usage(`no live split in ${slash(notes)} (no ${SPLIT_FILE}, or its lines are restored): the handover is for a split task`);
  const linesText = readOr(path.join(notes, 'lines.md'));
  if (linesText === null) throw usage(`no lines.md in ${slash(notes)}`);
  const all = readLines(linesText);
  const textOf = (t) => { const l = all[Number(t.slice(1)) - 1] || ''; const d = droppedOf(l); return d ? d.text : l.replace(/^T\d+:\s*/i, ''); };
  // 2026-12-17 (Codex review PR 113, round 4, family 26): a line the owner dropped after the split stays in the map; it is
  // listed only as dropped by him, never as open or later work.
  const dropOf = (t) => { const d = droppedOf(all[Number(t.slice(1)) - 1] || ''); return d && !d.setAside ? d : null; };
  const dropped = Object.keys(split.lines).sort(byNumber).filter(dropOf);
  const ts = Object.keys(split.lines).sort(byNumber).filter((t) => !dropOf(t));
  const earlier = ts.filter((t) => split.lines[t] < split.current);
  const mine = ts.filter((t) => split.lines[t] === split.current);
  const later = ts.filter((t) => split.lines[t] > split.current);
  // Which lines of this PR a test quotes, as check-ticket-lines.mjs judges it (cover) over the repository's test files.
  const hits = new Map();
  let testsRead = '';
  try {
    const files = testFiles(path.resolve(repo));
    for (const t of mine) hits.set(t, cover(`${t}: ${textOf(t)}`, files));
  } catch (error) { testsRead = String(error && error.message || error).split(/\r?\n/)[0]; }
  const hitOf = (t) => hits.get(t) || null;
  const quoted = mine.filter((t) => hitOf(t)), open = mine.filter((t) => !hitOf(t));
  // 2026-12-16 (Codex review PR 113, family 26): the handover never writes "Done" from its own reading. A test that quotes
  // a line may fail or never run, and an earlier PR may never have been built: each line says only what the tool knows.
  const known = [
    ...earlier.map((t) => `- ${t}. ${textOf(t)} — PR ${split.lines[t]} — earlier PR, not checked here`),
    ...quoted.map((t) => `- ${t}. ${textOf(t)} — PR ${split.current} — a test quotes it — not proven here (${hitOf(t).map((h) => `${slash(h.file)}:${h.line}`).join(', ')})`),
    ...dropped.map((t) => `- ${t}. ${textOf(t)} — ${dropOf(t).leftOut ? `left out on its own: ${dropOf(t).leftOut}` : `dropped by the user: "${dropOf(t).words}"`}`),
  ];
  const openRows = testsRead ? mine.map((t) => `- ${t}. ${textOf(t)} — not checked: the tests could not be read (${testsRead})`)
    : open.map((t) => `- ${t}. ${textOf(t)} — PR ${split.current}, no test quotes it yet`);
  const designFile = design ? path.resolve(design) : path.join(notes, 'design.md');
  const designText = readOr(designFile);
  const comingPrs = [...new Set(later.map((t) => split.lines[t]))].sort((a, b) => a - b);
  const coming = comingPrs.length ? comingPrs.map((k) => `- PR ${k}: ${later.filter((t) => split.lines[t] === k).map((t) => `${t}. ${textOf(t)}`).join(' · ')}`)
    : [`- no PR is left after PR ${split.current}`];
  const designRows = designText !== null && designText.trim() ? ['', `From ${slash(designFile)}:`, '', ...designText.trim().split(/\r?\n/).map((l) => '    ' + l)]
    : ['', `Design: none saved (${design ? `no such file or no words in ${slash(designFile)}` : `no ${slash(designFile)} and no --design file`})`];
  // The end list and the owner's decisions, read from the leaf notes-dir.mjs (the same records notes.mjs reads).
  // 2026-12-16 (Codex review PR 113, the red-proof cycle): no import of notes.mjs here. red-proof.mjs reaches this file
  // (check-ticket-lines.mjs), and notes.mjs reaches sanad.mjs, review-brief.mjs and red-proof.mjs back.
  let endRows, store = null;
  try {
    store = await import('./notes-dir.mjs');
    const record = store.readEndList(notes);
    const items = [...record.asked.flatMap((a) => a.notes.map((x) => ({ n: x && x.n, text: String((x && x.text) || '') }))), ...record.added.map((a) => ({ n: a.n, text: a.text }))].filter((x) => x.text.trim());
    endRows = items.length ? items.map((x) => `- ${x.n !== undefined && x.n !== null ? `[N${x.n}] ` : ''}${x.text}`) : ['- none: no end list was asked in this task'];
  } catch (error) { endRows = [`- not read: ${String(error && error.message || error).split(/\r?\n/)[0]}`]; }
  // 2026-12-16 (Codex recheck PR 113, family 26, round 2): the owner's rules are read only from the fields addDecision
  // writes (id, kind, words, question). A record that cannot be read, or a decision of any other shape, stops the handover
  // with one line naming the file: a rule of the owner is never dropped silently.
  const decisionsFile = slash(path.join(notes, 'decisions.json'));
  if (!store) throw usage(`the handover stops: ${decisionsFile} cannot be read (notes-dir.mjs did not load)`);
  const decisions = store.readDecisions(notes);
  const shaped = (d) => Boolean(d) && typeof d === 'object' && !Array.isArray(d) && typeof d.id === 'string' && typeof d.kind === 'string' && d.kind.trim() !== '' && typeof d.words === 'string' && d.words.trim() !== '' && (d.question === undefined || typeof d.question === 'string');
  // Round 3: blank words are refused too (addDecision never writes them), so no decision drops out of the list.
  if (!decisions.every(shaped)) throw usage(`the handover stops: ${decisionsFile} holds a decision of an unknown shape (each needs id, kind and words as text): fix or move it, then run this again`);
  const rules = decisions.filter((d) => d.kind !== 'mine');
  const ruleRows = rules.length ? rules.map((d) => `- ${d.id ? d.id + ' ' : ''}(${d.kind}): "${d.words.replace(/\s+/g, ' ').trim()}"${(d.question || '').trim() ? ` — asked: ${d.question.replace(/\s+/g, ' ').trim()}` : ''}`) : ['- none recorded: no decision with the owner\'s words in this task'];
  let changeRows;
  try {
    const changes = localTestChanges(path.resolve(repo));
    changeRows = changes.length ? changes.map((c) => `- ${quote(c.file)} — ${c.kind === 'new' ? c.undo : `changed: to undo: ${c.undo}`}`) : ['- none: no test file differs from HEAD'];
  } catch (error) { changeRows = [`- not read: ${String(error && error.message || error).split(/\r?\n/)[0]}`]; }
  // 2026-12-15 (owner, 1.5.0 item 42): "For a split task the table is kept per PR and shown again in the handover and the
  // final report." Each PR's before / now summary as before-now.mjs show saved it, PR 1 to the current one.
  let tableRows;
  try { tableRows = (await import('./before-now-prs.mjs')).prTableLines(notes, { upTo: split.current }); }
  catch (error) { tableRows = [`- not read: ${String(error && error.message || error).split(/\r?\n/)[0]}`]; }
  const text = [
    `# Handover — split task, PR ${split.current} of ${split.prs} (${now.toISOString()})`, '',
    `Repo: ${slash(path.resolve(repo))}`, `Notes: ${slash(notes)}`, '',
    '## Earlier PRs and quoted lines (nothing here is proven done)', '', ...(known.length ? known : ['- none: no earlier PR, and no test quotes a line of this PR']), '',
    '## Open and not proven', '', ...(openRows.length ? openRows : [`- none: every line of PR ${split.current} has a test that quotes it`]), '',
    '## Design for the PRs still to come', '', ...coming, ...designRows, '',
    '## End list', '', ...endRows, '',
    "## Owner's rules for this task", '', ...ruleRows, '',
    '## Local test changes', '', ...changeRows, '',
    '## Before and now, per PR', '', ...tableRows, '',
  ].join('\n');
  const file = path.join(notes, HANDOVER_FILE);
  fs.writeFileSync(file, text);
  // `done` is no count: nothing is judged done here (run-steps.mjs prints counts.done as it is). `line`: the one line to print.
  const counts = { done: 'not judged here', earlier: earlier.length, quoted: testsRead ? 0 : quoted.length, open: testsRead ? mine.length : open.length, coming: later.length };
  return { file, text, counts, line: `HANDOVER: ${slash(file)} · earlier PRs' lines ${counts.earlier} (not checked here), quoted by a test ${counts.quoted} (not proven here), open and not proven ${counts.open}, lines of later PRs ${counts.coming}` };
}

function parse(argv) {
  const o = {};
  const flags = ['--restore', '--handover'];
  const values = ['--notes', '--prs', '--current', '--lines', '--repo', '--design'];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (flags.includes(k)) { o[k.slice(2)] = true; continue; }
    if (!values.includes(k) || argv[i + 1] === undefined || String(argv[i + 1]).startsWith('--')) throw usage('Unknown or empty option: ' + k);
    o[k.slice(2)] = argv[++i];
  }
  if (!o.notes) throw usage('--notes <dir> is required');
  const int = (k) => { if (o[k] === undefined) return undefined; if (!/^\d+$/.test(String(o[k]).trim())) throw usage(`--${k} needs a whole number, not "${o[k]}"`); return Number(o[k]); };
  return { ...o, prs: int('prs'), current: int('current') };
}

async function main(argv) {
  const o = parse(argv);
  const notes = path.resolve(o.notes);
  if (o.handover) {
    if (!o.repo) throw usage('--handover needs --repo <repo>');
    const h = await writeHandover({ notes, repo: o.repo, design: o.design || '' });
    process.stdout.write(h.line + '\n');
    return;
  }
  if (o.restore && (o.prs !== undefined || o.current !== undefined || o.lines !== undefined)) throw usage('--restore takes no --prs, --current or --lines');
  if (!o.restore && o.prs === undefined && o.current === undefined && o.lines === undefined) {
    process.stdout.write(statusLines(readSplitRecord(notes)).join('\n') + '\n');
    return;
  }
  const r = saveSplit({ notes, prs: o.prs, current: o.current, map: o.lines, restore: Boolean(o.restore) });
  process.stdout.write(r.lines.join('\n') + '\n');
}

// 2026-12-16 (Codex review PR 113, family 24): no top-level await here. sanad.mjs now reads the split (readSplit), and the
// handover then loaded notes.mjs, which reaches sanad.mjs: with this entry module still in a top-level await, that import of
// split.mjs waited for itself and the process ended with exit 13.
if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write('SPLIT: ' + error.message + '\nUsage: node split.mjs --notes <dir> --prs N --current K --lines "1=T1,T2;2=T3,T4"\n' +
      '       node split.mjs --notes <dir> --current K | --restore\n' +
      '       node split.mjs --handover --notes <dir> --repo <repo> [--design <file>]\n');
    process.exitCode = 2;
  });
}
