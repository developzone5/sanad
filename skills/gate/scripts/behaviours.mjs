#!/usr/bin/env node
// behaviours.mjs — the plan's behaviour list, read only for its form, never for its meaning.
//
// 2026-12-15 (owner, 1.5.0 item 43): "Code and tests are written one after the other by one worker. Rule: when the approved
// plan lists the behaviours as plain lines (each line: given, when, then), two workers start together from that same list:
// one writes the product code, one writes the tests, in separate files. They meet at the first test run; a mismatch is
// settled against the plan line, not against either worker's reading. When the plan has no such list, or a behaviour line is
// unclear, the task takes today's path with one worker. No guessing whether a plan "is clear enough": the list is there with
// all three parts on every line, or it is not."
//
// The planner writes <notes>/behaviours.md, plain lines only:
//   # Behaviours
//   B1. given <the state before> when <the act> then <what must be true after>
//   B2. given … when … then …
// A line starts `B<n>. ` (a number used once), then the three literal words `given `, ` when `, ` then `, in that order and
// in lower case, each followed by a part that is not empty. A heading line (`#`) and an empty line are skipped. Any other
// line, a line that misses a part, a number used twice, or no line at all makes the list "not there": the task then takes
// the one-worker path. Nothing else is read: the tool never judges whether a part is clear enough (simple and safe: a line
// it cannot read plainly is refused, never taken as a behaviour).
//
//   node behaviours.mjs check --notes <dir>
//       Exit 0 and "BEHAVIOURS: <n> line(s) … two workers" when every line has its three parts; exit 1 and
//       "BEHAVIOURS: one worker — <why>" otherwise. 2: usage error.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `behaviours.mjs — the plan's behaviour list, read only for its form, never for its meaning.
Usage: node behaviours.mjs check --notes <dir>
Exit 0: every line has its three parts (two workers). 1: one worker, and why. 2: usage error.
Example: node {script} check --notes /work/notes/shop-142`);

export const BEHAVIOURS_FILE = 'behaviours.md';
// The one form of a behaviour line: B<n>. given <…> when <…> then <…>. The parts are taken lazily, so a part may hold
// any words; only the presence of the three literal words in order, each with a part after it, is checked.
const LINE = /^B(\d+)\. given (.*?) when (.*?) then (.*)$/;
const START = /^B(\d+)\.(?:\s|$)/;
export const FORM = 'B1. given <the state before> when <the act> then <what must be true after>';

/**
 * The list as the planner wrote it: { exists, ok, lines: [{ n, given, when, then }], problems: [text], why }.
 * `ok` is true only when the file is there, holds at least one behaviour line and every other line is a heading or empty,
 * and each behaviour line has all three parts, none empty. `why` is the one reason for the one-worker path ('' when ok).
 */
export function readBehaviours(notesDir) {
  const file = path.join(String(notesDir || ''), BEHAVIOURS_FILE).replace(/\\/g, '/');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch {
    return { file, exists: false, ok: false, lines: [], problems: [], why: `the plan has no behaviour list (${file}, one line per behaviour: ${FORM})` };
  }
  const rows = text.replace(/^﻿/, '').split(/\r?\n/);
  const lines = [], problems = [], seen = new Set();
  rows.forEach((raw, i) => {
    const row = raw.trim();
    if (!row || row.startsWith('#')) return;
    const at = `line ${i + 1}`;
    const start = START.exec(row);
    if (!start) { problems.push(`${at} is not a behaviour line (${FORM}): ${row.slice(0, 80)}`); return; }
    const n = Number(start[1]);
    const m = LINE.exec(row);
    const name = `B${n}`;
    if (!m) {
      const missing = ['given', 'when', 'then'].filter((w) => !new RegExp(`(?:^|\\s)${w}(?:\\s|$)`).test(row));
      problems.push(`${name} (${at}) does not have the three parts in order (given, when, then)${missing.length ? `: no "${missing.join('", "')}"` : ''}`);
      return;
    }
    const parts = { given: m[2].trim(), when: m[3].trim(), then: m[4].trim() };
    const empty = Object.entries(parts).filter(([, v]) => !v).map(([k]) => k);
    if (empty.length) { problems.push(`${name} (${at}) has an empty part: ${empty.join(', ')}`); return; }
    if (seen.has(n)) { problems.push(`${name} (${at}) uses a number already used`); return; }
    seen.add(n);
    lines.push({ n, ...parts });
  });
  if (!problems.length && !lines.length) problems.push(`the list has no behaviour line (${FORM})`);
  const ok = problems.length === 0;
  return { file, exists: true, ok, lines, problems, why: ok ? '' : `the behaviour list is incomplete: ${problems[0]}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}` };
}

/** The printed lines of `check`, and whether the two-worker path is open. */
export function checkLines(notesDir) {
  const r = readBehaviours(notesDir);
  if (!r.ok) return { ok: false, out: [`BEHAVIOURS: one worker — ${r.why}`, ...r.problems.slice(1).map((p) => `BEHAVIOURS PROBLEM: ${p}`)] };
  return { ok: true, out: [`BEHAVIOURS: ${r.lines.length} line(s), each with given, when and then — two workers start together from this list`, ...r.lines.map((l) => `  B${l.n}. given ${l.given} when ${l.when} then ${l.then}`)] };
}

if (isMain(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const i = rest.indexOf('--notes');
  const notes = i >= 0 && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--') ? rest[i + 1] : undefined;
  if (cmd !== 'check' || !notes) { process.stderr.write('usage: node behaviours.mjs check --notes <dir>\n'); process.exitCode = 2; }
  else {
    const r = checkLines(notes);
    process.stdout.write(r.out.join('\n') + '\n');
    process.exitCode = r.ok ? 0 : 1;
  }
}
