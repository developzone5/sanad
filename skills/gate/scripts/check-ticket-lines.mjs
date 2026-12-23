#!/usr/bin/env node
// check-ticket-lines.mjs — every verbatim ticket line has a test that quotes it.
//
// Sanad's rule (loop.md "Ticket words → tests"): every requirement line of the ticket is copied
// verbatim into Done means, each with the test that proves it. Seen 2026-11-05: the line
// "selecting it again clears it" was lost when the ticket was summarized, and QA found the bug.
// This check makes the link mechanical: the test that proves a line quotes it, in its name or in
// a comment just above it.
//
// Usage: node check-ticket-lines.mjs --lines <file> --repo <path> [--base <ref>]
//   <file>   one ticket line per line, copied verbatim from the ticket. Blank lines and lines that
//            start with # are skipped; a leading list marker (-, *, •, 1.) is dropped; "T1. text"
//            reads as "T1: text".
//   --repo   the repository whose test files are searched (tracked and untracked, not ignored).
//   --base   optional: only a test file changed or new since <base>...HEAD (or in the work tree) covers
//            a line; a line quoted only in an unchanged test fails and names it.
// A line is covered when a test file quotes it — the whole line, or each of its sentences — in a
// test name or in a comment that ends at most 12 lines above a test declaration. Quotes, case,
// comment markers and line breaks do not matter.
// 2026-11-19: a ticket line the user dropped stays in the lines file at its own number (lines.mjs --drop writes
// `T3. [dropped by the user: "<the user's words>"] <the line>`), so no other line gets a new number. The report
// shows it as dropped, with the words, and asks no test for it.
// Exit 0: every line is covered. 1: a line has no test. 2: usage error.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
// Used inside functions only (split.mjs imports this module too).
import { readSplit } from './split.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `check-ticket-lines.mjs — every verbatim ticket line has a test that quotes it (in its name, or a comment just above it).
Usage: node check-ticket-lines.mjs --lines <file> --repo <path> [--base <ref>]
  --lines  one ticket line per line, copied verbatim from the ticket (the task's lines.md)
  --base   only a test file changed or new since <base>...HEAD (or in the work tree) covers a line
Exit 0: every line is covered. 1: a line has no test. 2: usage error.
Example: node {script} --lines /work/notes/shop-142/lines.md --repo /work/shop --base origin/develop`);

// One check line per text line: blanks and # lines dropped, list marks and the C<n>. label removed.
// 2026-12-15 (owner, 1.5.0 item 8): a check line split.mjs set aside for another PR of a split task
// (`- [set aside: PR 2 of 2] [T3] …`) is no check line of this PR.
// 2026-12-16 (Codex review PR 113, family 25): check line numbers never change. A set-aside line keeps its place and its
// C number (it stays in this list, with its mark); a tool skips it by that number (checkRows: aside), never renumbers
// the rest. Left out, it moved every later line up one, so a test's [C3] and a place's C3 named another line in PR 2.
export function checkLines(text) {
  return String(text).split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => l.replace(/^(?:[-*•]|\d+[.)])\s+/, '').replace(/^C\d+\.\s+/, ''));
}
/** Every check line with its fixed number: [{ n (its C number), text (without the set-aside marks), aside }]. */
// 2026-12-16 (Codex review PR 113, family 23, round 2): `split` is the saved split (split.mjs readSplit) of the check file's
// notes folder. A line is aside only when that split holds it (asideHeld); with no split given (undefined or null) no mark
// counts, so a mark typed by hand, or left after split.json is gone, never takes a line's tag or evidence away.
export function checkRows(text, split) {
  return checkLines(text).map((l, i) => ({ n: i + 1, text: l.replace(SET_ASIDE_CHECK_MARKS, ''), aside: asideHeld(l, split) }));
}
// The tags Sanad itself writes before a check line's result: its ticket lines, and the split's mark. Any other bracket
// ("[1,2,3] after sorting") is part of the result.
const OWN_TAGS = /^(?:\[(?:[^\]]*\bT\d+\b[^\]]*|set aside[^\]]*)\]\s*)+/i;
/** Each ticket line's check lines, by its number: Map n → [the result each check line names]. (plan-stop.mjs, lines.mjs) */
export function checksByLine(text, split) {
  const by = new Map();
  for (const r of checkRows(text || '', split)) {
    const lead = /^(?:\[[^\]]+\]\s*)+/.exec(r.text);
    if (!lead) continue;
    const how = r.text.replace(OWN_TAGS, '').replace(/\s+/g, ' ').trim();
    for (const t of lead[0].matchAll(/\[([^\]]+)\]/g)) for (const s of t[1].split(',')) {
      const m = /^T(\d+)$/i.exec(s.trim());
      if (m && how) by.set(Number(m[1]), [...(by.get(Number(m[1])) || []), how]);
    }
  }
  return by;
}
/** checkRows of a check file, with the saved split of its own folder (readSplit; its throw is not caught). */
export function checkRowsOf(checkFile) {
  return checkRows(fs.readFileSync(checkFile, 'utf8'), splitOf(path.dirname(path.resolve(String(checkFile)))));
}
// The saved split of a notes folder (readSplit). Round 3 (Codex fflow split.mjs:81): readSplit refuses a map entry for a
// line lines.md does not have, so no entry of a deleted line is left to set anything aside.
export const splitOf = (notes) => readSplit(notes);
// The one plain case of a set-aside check line: exactly one mark `[set aside: PR k of N]` (no other anywhere on the line),
// a live split of N PRs, k not the current PR, and at least one [T<n>] source, every one held for a PR other than the
// current one, k among them. Anything else is a normal line.
function asideHeld(line, split) {
  const m = /^\[set aside: PR (\d+) of (\d+)\]\s*(.*)$/i.exec(String(line));
  if (!m || !split || split.restored || !split.lines || typeof split.lines !== 'object') return false;
  const k = Number(m[1]), rest = m[3];
  if (/\[set aside:/i.test(rest) || Number(m[2]) !== split.prs || k === split.current) return false;
  const lead = /^(?:\[[^\]]+\]\s*)+/.exec(rest);
  const prs = (lead ? [...lead[0].matchAll(/\[([^\]]+)\]/g)].flatMap((x) => x[1].split(',')).map((s) => s.trim()).filter((s) => /^T\d+$/i.test(s)) : [])
    .map((t) => split.lines[`T${Number(t.slice(1))}`]);
  return prs.length > 0 && prs.every((p) => Number.isInteger(p) && p !== split.current) && prs.includes(k);
}

export const TEST_FILE = /(?:[._](?:test|spec)\.[cm]?[jt]sx?$|Tests?\.cs$|(?:^|\/)[\w-]*\.Tests?\/.+\.cs$|(?:^|\/)tests?\/.+\.(?:[cm]?[jt]sx?|cs|py|go)$|_test\.(?:go|py)$|(?:^|\/)test_[^/]*\.py$)/i;
export const TEST_DECL = /(?:^|[^\w.])(?:it|test|describe)(?:\.\w+)*\s*\(|\[(?:Fact|Theory)\b|\bdef test_|\bfunc Test|@Test\b/;
// A test that never runs: a quote above it proves nothing (2026-11-12, audit C10).
const SKIPPED_DECL = /(?:^|[^\w.])(?:it|test|describe)\.(?:skip|todo)\b|(?:^|[^\w.])x(?:it|describe|test)\s*\(|\[(?:Fact|Theory)\s*\([^\]]*\bSkip\s*=/;
const COMMENT_MARK = /^\s*(?:\/\/+|\/\*+|\*+\/?|#+|<!--)\s?/;
const WINDOW = 12;

export function normalize(text) {
  return String(text).toLowerCase().replace(/[«»“”"'‘’`]/g, '').replace(/\s+/g, ' ').trim();
}

// A ticket line's sentences, each without its final stop, so "clears it." matches "clears it".
export function sentences(line) {
  return normalize(line).split(/(?<=[.!?؟])\s+/).map(s => s.replace(/[.!?؟:;,]+$/, '').trim()).filter(s => s.split(' ').length >= 3);
}

// 2026-11-12 (audit C21): a lines file written as "T1. text" kept "T1." in the line, so a test quoting
// only the words never matched. It reads as "T1: text".
export function readLines(text) {
  return String(text).split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))
    .map(l => l.replace(/^(?:[-*•]|\d+[.)])\s+/, '').replace(/^["“«]+|["”»]+$/g, '').replace(/^(T\d+)\.\s+/i, '$1: ').trim()).filter(Boolean);
}

// 2026-11-19 (a dropped line renumbered the rest, and every check line and test quote was typed again): a dropped
// line keeps its place. `line` is one string of readLines; { words, text } when the user dropped it, else null.
export const DROPPED = /^(?:T\d+\s*[:.]\s*)?\[dropped by the user: "(.*?)"\]\s*(.*)$/i;
// 2026-12-15 (owner, 1.5.0 item 8): "This task has N PRs, PR k is the current one … The tool sets aside the lines of later
// PRs and restores them." split.mjs marks a ticket line of another PR in place, keeping its number:
// `T3. [set aside: PR 2 of 2] <the line>` (the PR it belongs to, of how many). It asks no test and no check line, like a
// dropped line, but it is no drop by the user: droppedOf gives { words: '', text, setAside: { pr, prs } } for it, and the
// report names it "set aside for PR k of N (split task)". A check line of another PR gets the same mark after its list mark.
export const SET_ASIDE = /^(?:T\d+\s*[:.]\s*)?\[set aside: PR (\d+) of (\d+)\]\s*(.*)$/i;
export const SET_ASIDE_CHECK = /^\[set aside: PR \d+ of \d+\]/i;
const SET_ASIDE_CHECK_MARKS = /^(?:\[set aside: PR \d+ of \d+\]\s*)+/i;
// 2026-12-20 (owner, 1.6.4 item 5): "Short ticket list. Headings, story, problem and background lines are left out on their
// own, with no yes needed." lines.mjs marks such a line in place when it writes lines.md, keeping its number:
// `T1. [left out on its own: heading] <the line>` (kinds: heading, story, problem, background). It asks no test and no
// check line, like a dropped line; droppedOf gives { words: '', text, leftOut: <kind> } for it, and the reports name it
// "left out on its own", never "dropped by the user". Which rule wins: this one over "a sentence that is only background
// is shown in the plan as T<n>: background, no check, and the owner's go drops it" (2026-11-25) for the four kinds; any
// other sentence with nothing to prove keeps that way.
export const LEFT_OUT = /^(?:T\d+\s*[:.]\s*)?\[left out on its own: (heading|story|problem|background)\]\s*(.*)$/i;
/** The numbers of the ticket lines plan.md names as "T<n>: background, no check" (the owner's yes to the plan drops them). */
export const backgroundOf = (plan) => new Set([...String(plan || '').matchAll(/^[\s*-]*T(\d+)\s*[:.]\s*background, no check\b/gim)].map((m) => Number(m[1])));
export const LEFT_OUT_KINDS =['heading', 'story', 'problem', 'background'];
export function droppedOf(line) {
  const m = DROPPED.exec(String(line).trim());
  if (m) return { words: m[1], text: m[2].trim() };
  const left = LEFT_OUT.exec(String(line).trim());
  if (left) return { words: '', text: left[2].trim(), leftOut: left[1].toLowerCase() };
  const s = SET_ASIDE.exec(String(line).trim());
  return s ? { words: '', text: s[3].trim(), setAside: { pr: Number(s[1]), prs: Number(s[2]) } } : null;
}
// 2026-12-16 (Codex review PR 113, family 23, F30): a `[set aside: PR k of N]` mark is honoured only when the saved split
// (readSplit, the one reader: null when absent or restored, a throw when bad) maps that very line to PR k, k is not the
// current PR and N is the split's PR count. Any other mark (no split, restored, typed by hand, stale after a move) is no
// set-aside: the line is live and asks its test. `lines`: readLines rows, T1 first. Returns the rows to judge.
export function bindSetAside(lines, split) {
  const live = split && !split.restored && split.lines && typeof split.lines === 'object' ? split : null;
  return lines.map((l, i) => {
    const s = SET_ASIDE.exec(String(l).trim());
    if (!s) return l;
    const n = i + 1, pr = Number(s[1]), prs = Number(s[2]);
    // 2026-12-16 (Codex review PR 113, family 23, round 2): a line with more than one mark is not sure: a normal line, read
    // without any of its marks (a mark left in its text would read as set aside again further on).
    const bound = Boolean(live) && !SET_ASIDE_CHECK.test(s[3].trim()) && live.lines[`T${n}`] === pr && pr !== live.current && prs === live.prs;
    return bound ? l : `T${n}: ${s[3].replace(SET_ASIDE_CHECK_MARKS, '').trim()}`;
  });
}
/** The saved split of the notes folder that holds a lines file (readSplit; its throw is not caught). */
export const splitOfLines = (linesFile) => splitOf(path.dirname(path.resolve(String(linesFile))));

// The numbers of the dropped lines of a lines file: positions as readLines counts them, T1 first.
// 2026-12-15 (owner, 1.5.0 item 8): set-aside lines are among them (they ask no check line either).
// 2026-12-16 (Codex review PR 113, F30): with `notes` (the notes folder) only a set-aside mark the saved split holds counts.
export function droppedLines(text, notes) {
  const rows = readLines(text);
  return (notes === undefined ? rows : bindSetAside(rows, readSplit(notes))).flatMap((l, i) => (droppedOf(l) ? [i + 1] : []));
}

// One file as a single normalized string, with each source line's start offset in it.
export function flatten(source) {
  const raw = String(source).split(/\r?\n/);
  const starts = []; let flat = '';
  for (const line of raw) {
    const text = normalize(line.replace(COMMENT_MARK, ''));
    starts.push(flat.length + (flat ? 1 : 0));
    flat += (flat ? ' ' : '') + text;
  }
  return { raw, starts, flat };
}

function lineAt(starts, offset) {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
  return lo;
}

// The 1-based line of a quote of `needle` that sits on or above a test declaration, or 0.
// 2026-11-12 (audit C21): the 12 lines are counted from the quote's LAST line; counted from its first,
// a long quote wrapped over many comment lines never reached its test.
export function findQuote(file, needle) {
  if (!needle) return 0;
  for (let at = file.flat.indexOf(needle); at !== -1; at = file.flat.indexOf(needle, at + 1)) {
    const first = lineAt(file.starts, at);
    const last = Math.min(file.raw.length - 1, lineAt(file.starts, at + needle.length - 1) + WINDOW);
    // The first test declaration at or under the quote decides: a skipped one does not count.
    for (let i = first; i <= last; i++) {
      if (SKIPPED_DECL.test(file.raw[i])) break;
      if (TEST_DECL.test(file.raw[i])) return first + 1;
    }
  }
  return 0;
}

export function cover(line, files) {
  // The line as written ("T6: The options …"), or without its number (a test quoting only the text, 2026-11-09).
  const wholes = [...new Set([line, String(line).replace(/^\s*T\d+\s*[:.]\s*/i, '')])].map(l => normalize(l).replace(/[.!?؟:;,]+$/, ''));
  for (const whole of wholes) {
    for (const f of files) { const at = findQuote(f, whole); if (at) return [{ file: f.name, line: at, changed: f.changed }]; }
  }
  const parts = sentences(line);
  if (parts.length < 2) return null;
  const hits = [];
  for (const part of parts) {
    const hit = files.map(f => ({ f, at: findQuote(f, part) })).find(h => h.at);
    if (!hit) return null;
    hits.push({ file: hit.f.name, line: hit.at, changed: hit.f.changed });
  }
  return hits;
}

function git(repo, args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
}

export function testFiles(repo, base) {
  const names = git(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(n => n && TEST_FILE.test(n));
  let changed = null;
  if (base) {
    changed = new Set([...git(repo, ['diff', '--name-only', '-z', base + '...HEAD']).split('\0'), ...git(repo, ['diff', '--name-only', '-z', 'HEAD']).split('\0'),
      ...git(repo, ['ls-files', '-z', '--others', '--exclude-standard']).split('\0')].filter(Boolean));
  }
  const out = [];
  for (const name of [...new Set(names)]) {
    let text;
    try { text = fs.readFileSync(path.join(repo, name), 'utf8'); } catch { continue; } // deleted in the work tree
    out.push({ name, changed: changed ? changed.has(name) : null, ...flatten(text) });
  }
  // Changed files first, so a line quoted in both is credited to the PR's own test.
  return out.sort((a, b) => Number(b.changed === true) - Number(a.changed === true));
}

// 2026-11-12 (audit C11): with a base, only a test file the branch changed or added covers a line. An
// old test of an earlier ticket that happens to quote it proves nothing about this change: the line
// fails and names that test, so the author writes the new test or shows why the old one is enough.
export function report(lines, files) {
  const withBase = files.some(f => f.changed !== null);
  const fresh = withBase ? files.filter(f => f.changed) : files;
  const rows = lines.map((line, i) => {
    const dropped = droppedOf(line);
    if (dropped) return { n: i + 1, line, dropped, hits: null, older: null };
    const hits = cover(line, fresh);
    return { n: i + 1, line, hits, older: !hits && withBase ? cover(line, files) : null };
  });
  const live = rows.filter(r => !r.dropped);
  const covered = live.filter(r => r.hits).length;
  // 2026-12-15 (owner, 1.5.0 item 8): a set-aside line is counted and named apart, never as dropped by the user.
  const aside = rows.filter(r => r.dropped && r.dropped.setAside);
  // 1.6.4 item 5: a heading, story, problem or background line left out on its own is counted apart from the owner's drops.
  const leftOut = rows.filter(r => r.dropped && r.dropped.leftOut);
  const gone = rows.length - live.length - aside.length - leftOut.length;
  const out = [`TICKET LINES: ${covered} of ${live.length} covered${gone ? ` · ${gone} dropped by the user` : ''}${leftOut.length ? ` · ${leftOut.length} left out on their own (headings, story, problem, background)` : ''}${aside.length ? ` · ${aside.length} set aside for other PRs (split task)` : ''}`];
  for (const r of rows) {
    if (r.dropped && r.dropped.setAside) { out.push(`  – T${r.n} set aside for PR ${r.dropped.setAside.pr} of ${r.dropped.setAside.prs} (split task)`); continue; }
    if (r.dropped && r.dropped.leftOut) { out.push(`  – T${r.n} left out on its own: ${r.dropped.leftOut}`); continue; }
    // A dropped line asks no test, and a test that still quotes it is no failure.
    if (r.dropped) { out.push(`  – T${r.n} dropped by the user: "${r.dropped.words}"`); continue; }
    const shown = r.line.length > 110 ? r.line.slice(0, 107) + '…' : r.line;
    if (!r.hits && r.older) {
      const where = r.older.filter(h => !h.changed).map(h => `${h.file}:${h.line}`).join(', ');
      out.push(`  ✗ L${r.n} "${shown}" — quoted only in an older test (unchanged): ${where}`);
      continue;
    }
    if (!r.hits) { out.push(`  ✗ L${r.n} "${shown}" — no test quotes it (in its name or a comment above it)`); continue; }
    const where = r.hits.map(h => `${h.file}:${h.line}${h.changed ? ' (changed)' : ''}`).join(', ');
    out.push(`  ✓ L${r.n} "${shown}" → ${where}`);
  }
  // 2026-12-15 (owner, 1.5.0 item 8): `dropped` keeps the user's drops only; `setAside` the lines of other PRs; `rows`
  // every line with its hits (split.mjs --handover reads which lines of the current PR a test quotes).
  return { text: out.join('\n'), missing: live.length - covered, dropped: rows.filter(r => r.dropped && !r.dropped.setAside).map(r => r.n), setAside: aside.map(r => r.n), rows };
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!['--lines', '--repo', '--base'].includes(k) || argv[i + 1] === undefined) throw new Error('Unknown or empty option: ' + k);
    o[k.slice(2)] = argv[++i];
  }
  if (!o.lines || !o.repo) throw new Error('--lines and --repo are required.');
  return o;
}

if (isMain(import.meta.url)) {
  try {
    const o = args(process.argv.slice(2));
    // 2026-12-16 (Codex review PR 113, F30): a set-aside mark counts only as the saved split of the lines file's folder holds it.
    const lines = bindSetAside(readLines(fs.readFileSync(o.lines, 'utf8')), splitOfLines(o.lines));
    if (!lines.length) throw new Error('The lines file holds no ticket line.');
    // 2026-12-15 (owner, 1.5.0 item 8): a PR of a split task whose every line is set aside is a mistake, not a done PR.
    if (lines.every(l => droppedOf(l)) && lines.some(l => droppedOf(l).setAside)) throw new Error('Every ticket line is dropped or set aside for another PR: the current PR of this split task has no line to prove. Fix the map: node split.mjs --notes <dir> --current <k>, or --restore.');
    if (lines.every(l => droppedOf(l))) throw new Error('Every ticket line is dropped or left out: the task has no line left to prove.');
    const { text, missing } = report(lines, testFiles(path.resolve(o.repo), o.base));
    process.stdout.write(text + '\n');
    process.exitCode = missing ? 1 : 0;
  } catch (error) {
    process.stderr.write('TICKET LINES: ' + error.message + '\nUsage: node check-ticket-lines.mjs --lines <file> --repo <path> [--base <ref>]\n');
    process.exitCode = 2;
  }
}
