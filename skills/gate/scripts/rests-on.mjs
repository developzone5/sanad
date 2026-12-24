#!/usr/bin/env node
// rests-on.mjs — the plan's section "What this change rests on", checked before any code.
//
// 2026-12-15 (owner, 1.5.0 item 38): "Before any code, the plan has a section 'What this change rests on'. One line for
// each thing the change depends on and does not itself create … Each line is marked 'checked', with the real sample or
// file it was checked on, or 'not checked', with what breaks if it is wrong. … No code is written on a 'not checked' line
// that the whole change rests on: check it first or ask. … Do not write code that guesses these lines from free text. The
// section is written by the planner as plain lines; the tool only checks that the section exists, that every line has one
// of the two marks, and that no 'rests on it' line is 'not checked' when coding starts."
//
// The planner writes <notes>/rests-on.md, plain lines only:
//   # What this change rests on
//   - [rests on it] <what the change depends on> | checked: <the real sample or file it was checked on>
//   - <what the change depends on> | not checked: <what breaks if it is wrong>
// One `- ` line per thing; `[rests on it]` marks a line the whole change rests on. The mark is the text after the one
// ` | `: `checked: ` or `not checked: `, then at least MIN_WORDS characters. Nothing else is read from a line: the tool
// never guesses what a line means (simple and safe: a line it cannot read plainly is refused, never taken as checked).
//
//   node rests-on.mjs check --notes <dir> [--plan]
//       Exit 0 when the section is there and every line has one of the two marks; without --plan (when coding starts) also
//       no `[rests on it]` line may be `not checked`. --plan (the plan stop): a `[rests on it]` line that is not checked is
//       named, for the owner to see, and is no refusal yet. Exit 1: refused, each reason on its own line. 2: usage error.
//   node rests-on.mjs design-change --notes <dir> --what "<the change of design>" --line <n|none>
//       Records a change of design made after coding began, and the section's line that would have caught it (none: the
//       section missed it). The task report prints each one (sanad-timer.mjs taskReport).
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `rests-on.mjs — the plan's section "What this change rests on", checked before any code.
Usage: node rests-on.mjs check --notes <dir> [--plan]
            every line has one of the two marks; --plan (the plan stop) names a line not checked yet instead of refusing it
       node rests-on.mjs design-change --notes <dir> --what "<the change of design>" --line <n|none>
            records a change of design made after coding began, and the section's line that would have caught it
Exit 0: done. 1: refused, each reason on its own line. 2: usage error.
Example: node {script} check --notes /work/notes/shop-142 --plan`);

export const RESTS_ON_FILE = 'rests-on.md';
export const DESIGN_CHANGES_FILE = 'design-changes.json';
export const HEADING = '# What this change rests on';
export const LOAD = '[rests on it]';
export const MIN_WORDS = 8;
const MARK = /^(checked|not checked): (.+)$/;

/**
 * The section as the planner wrote it: { exists, lines: [{ n, what, load, mark, on }], errors: [text], blocking: [line] }.
 * `blocking`: the `[rests on it]` lines that are `not checked`. Nothing is guessed: a line that is not plainly one of the
 * two shapes is an error.
 */
// 2026-12-16 (Codex recheck PR 113, family 22, round 2): `text` is the file as one caller read it once (plan-stop.mjs), so
// its checks and its plan use that same read; null: it could not be read. Not given: the file is read here.
export function readRestsOn(notesDir, { text: given } = {}) {
  const file = path.join(notesDir, RESTS_ON_FILE);
  let text = given;
  try { if (text === undefined) text = fs.readFileSync(file, 'utf8'); if (typeof text !== 'string') throw new Error('not read'); } catch { return { exists: false, lines: [], errors: [`the plan has no section "What this change rests on": write ${file.replace(/\\/g, '/')} (first line "${HEADING}", then one "- " line per thing the change depends on)`], blocking: [] }; }
  const rows = text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trimEnd());
  const errors = [], lines = [];
  // 2026-12-21 (owner, 1.6.5 item 13): "a tool that refuses names every problem of that run in one answer, each with the
  // exact line or value it wants". The heading refusal quotes the line that stands there; a first line that is a "- " line
  // (no heading at all) is read as a line of the section too; a line too short in both parts is named for both.
  const first = rows.findIndex((l) => l.trim() !== '');
  const headed = first >= 0 && rows[first] === HEADING;
  if (!headed) errors.push(`its first line must be "${HEADING}" (${first < 0 ? 'the file is empty' : `line ${first + 1} is "${rows[first].slice(0, 80)}"`})`);
  const skip = headed || (first >= 0 && rows[first].trim().startsWith('#')) ? first : -1;
  let n = 0;
  rows.forEach((raw, i) => {
    if (i === skip || raw.trim() === '') return;
    if (!raw.startsWith('- ')) { errors.push(`line ${i + 1} is not a "- " line of the section: ${raw.slice(0, 80)}`); return; }
    n += 1;
    const body = raw.slice(2);
    const parts = body.split(' | ');
    // 2026-12-21 (Codex review of 1.6.5, C9): the line's own faults are all named: a wrong " | " count or a wrong opening mark
    // no longer hides the other side's. A side that cannot be read plainly skips only its own length check.
    const split = parts.length === 2;
    if (!split) errors.push(`L${n} needs one " | " before its mark ("checked: …" or "not checked: …") (line ${i + 1} has ${parts.length - 1}): ${body.slice(0, 80)}`);
    let what = parts[0].trim();
    // 2026-12-16 (Codex review PR 113, family 33): a text that starts with "[" is read only when it starts with the mark
    // exactly as written and one space, then words. Any other bracket start (a tab, another case, an unknown mark, no
    // space) is refused as not plain: it is never read as a line the change does not rest on.
    const load = what.startsWith(LOAD + ' ') && /^\S/.test(what.slice(LOAD.length + 1)) && !what.slice(LOAD.length + 1).startsWith('[');
    const badStart = what.startsWith('[') && !load;
    if (badStart) errors.push(`L${n} starts with "[" but not with the mark "${LOAD}" exactly as written and one space: ${what.slice(0, 80)}`);
    if (load) what = what.slice(LOAD.length + 1);
    // With several " | ", where the first part ends is not certain, so its length is not read.
    const short = !badStart && parts.length <= 2 && what.length < MIN_WORDS;
    if (short) errors.push(`L${n} does not say what the change depends on (at least ${MIN_WORDS} characters; it has ${what.length})`);
    if (!split) return;
    const m = MARK.exec(parts[1].trim());
    if (!m) {
      errors.push(`L${n} has no mark: after " | " write "checked: <the real sample or file>" or "not checked: <what breaks if it is wrong>" (it has "${parts[1].trim().slice(0, 30)}")`);
      // Under a wrong mark ("looked: db") the words after it are counted, so evidence too short is named now too.
      const on = parts[1].trim().replace(/^[A-Za-z ]+:\s*/, '');
      if (on.length < MIN_WORDS) errors.push(`L${n} needs words after its mark: the real sample or file, or what breaks if it is wrong (at least ${MIN_WORDS} characters; it has ${on.length})`);
      return;
    }
    const thin = m[2].trim().length < MIN_WORDS;
    if (thin) errors.push(`L${n} "${m[1]}" needs ${m[1] === 'checked' ? 'the real sample or file it was checked on' : 'what breaks if it is wrong'} (at least ${MIN_WORDS} characters; it has ${m[2].trim().length})`);
    if (badStart || short || thin) return;
    lines.push({ n, what, load, mark: m[1], on: m[2].trim() });
  });
  if (!errors.length && !lines.length) errors.push('the section has no line: write one "- " line for each thing the change depends on and does not itself create');
  return { exists: true, lines, errors, blocking: lines.filter((l) => l.load && l.mark === 'not checked') };
}

/** The state `sanad.mjs next` reads: ok when coding may start (no error, no blocking line). */
export function restsOnState(notesDir) {
  const r = readRestsOn(notesDir);
  return { ...r, ok: r.errors.length === 0 && r.blocking.length === 0 };
}

const lineText = (l) => `L${l.n}${l.load ? ' [rests on it]' : ''} ${l.what} | ${l.mark}: ${l.on}`;

/** The printed lines of `check`, and whether it passes. */
export function checkLines(notesDir, { plan = false, text } = {}) {
  const r = readRestsOn(notesDir, { text });
  const out = [];
  if (r.errors.length) {
    out.push(`RESTS ON: refused — ${r.errors.length} problem${r.errors.length === 1 ? '' : 's'}; no code until the section reads plainly`);
    for (const e of r.errors) out.push(`RESTS ON PROBLEM: ${e}`);
    return { ok: false, out };
  }
  const checked = r.lines.filter((l) => l.mark === 'checked').length;
  out.push(`RESTS ON: ${r.lines.length} line${r.lines.length === 1 ? '' : 's'}, ${checked} checked, ${r.lines.length - checked} not checked; ${r.lines.filter((l) => l.load).length} the whole change rests on`);
  for (const l of r.lines) out.push(`  ${lineText(l)}`);
  if (!r.blocking.length) return { ok: true, out };
  for (const l of r.blocking) out.push(`RESTS ON NOT CHECKED: L${l.n} — the whole change rests on it and it is not checked: check it on a real sample or file first, or ask the owner, before any code`);
  if (plan) { out.push('RESTS ON: the owner sees these lines at the plan stop; coding starts only once each is checked or the owner answered'); return { ok: true, out }; }
  return { ok: false, out };
}

/** Records a change of design made after coding began, with the line that would have caught it (0: none). */
export function recordDesignChange(notesDir, { what, line }) {
  const words = String(what || '').trim();
  if (words.length < MIN_WORDS) throw new Error(`--what needs the change of design in words (at least ${MIN_WORDS} characters)`);
  const r = readRestsOn(notesDir);
  let n = 0, text = '';
  if (String(line) !== 'none') {
    n = Number(line);
    const hit = Number.isInteger(n) && n > 0 ? r.lines.find((l) => l.n === n) : null;
    if (!hit) throw new Error(`--line must be the number of a line of the section (L1…L${r.lines.length}) or none`);
    text = lineText(hit);
  }
  const file = path.join(notesDir, DESIGN_CHANGES_FILE);
  const list = readDesignChanges(notesDir);
  list.push({ at: new Date().toISOString(), what: words, line: n, lineText: text });
  // 2026-12-16 (Codex review PR 113, family 34): every write is a temp file and a rename, so a cut write never leaves half a record.
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try { fs.writeFileSync(temp, JSON.stringify(list, null, 2) + '\n'); fs.renameSync(temp, file); }
  catch (error) { try { fs.rmSync(temp, { force: true }); } catch { /* nothing left to clean */ } throw error; }
  return list.length;
}

/**
 * The saved design changes: [] when the record does not exist yet. 2026-12-16 (Codex review PR 113, family 34): a record
 * that exists but does not read as a list is refused by name and left as it is, never read as empty and written over.
 */
export function readDesignChanges(notesDir) {
  const file = path.join(notesDir, DESIGN_CHANGES_FILE);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw new Error(`${file.replace(/\\/g, '/')} cannot be read (${error && error.code || error}): it is left as it is; fix or move it, then run this again`);
  }
  let got;
  try { got = JSON.parse(text); } catch { got = undefined; }
  if (!Array.isArray(got)) throw new Error(`${file.replace(/\\/g, '/')} exists but is not a list of design changes: it is left as it is; fix or move it, then run this again`);
  // 2026-12-16 (Codex recheck PR 113, family 34, rounds 2 and 3): every entry must be exactly what recordDesignChange
  // writes: the four keys, an ISO time, the words as written, and line 0 with no line text or line n with its "Ln" text.
  // Any other entry makes the whole record unreadable, never silently dropped.
  const valid = (d) => Boolean(d) && typeof d === 'object' && !Array.isArray(d) && Object.keys(d).sort().join() === 'at,line,lineText,what'
    && typeof d.at === 'string' && Number.isFinite(Date.parse(d.at)) && typeof d.what === 'string' && d.what.length >= MIN_WORDS && d.what === d.what.trim()
    && Number.isInteger(d.line) && d.line >= 0 && typeof d.lineText === 'string' && (d.line === 0 ? d.lineText === '' : d.lineText.startsWith(`L${d.line} `));
  const bad = got.findIndex((d) => !valid(d));
  if (bad >= 0) throw new Error(`${file.replace(/\\/g, '/')} is unreadable: entry ${bad + 1} is not a design change (at, what, line, lineText); it is left as it is; fix or move it, then run this again`);
  return got;
}

/** The TASK REPORT lines of the design changes made after coding began ([] when none was recorded). */
export function designChangeLines(notesDir) {
  let list;
  try { list = readDesignChanges(notesDir); } catch (error) { return [`TASK REPORT: design changes not read — ${String(error.message || error).split(/\r?\n/)[0]}`]; }
  return list.map((d) => (d.line > 0
    ? `TASK REPORT: design change after coding began — ${d.what}; the section's line that would have caught it: ${d.lineText}`
    : `TASK REPORT: design change after coding began — ${d.what}; no line of "What this change rests on" would have caught it: the section missed this dependence`));
}

const USAGE = 'usage: node rests-on.mjs check --notes <dir> [--plan]\n'
  + '       node rests-on.mjs design-change --notes <dir> --what "<the change of design>" --line <n|none>\n';

if (isMain(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const val = (k) => { const i = rest.indexOf(k); return i >= 0 && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--') ? rest[i + 1] : undefined; };
  const notes = val('--notes');
  if (!notes || (cmd !== 'check' && cmd !== 'design-change')) { process.stderr.write(USAGE); process.exitCode = 2; }
  else if (cmd === 'check') {
    const r = checkLines(notes, { plan: rest.includes('--plan') });
    process.stdout.write(r.out.join('\n') + '\n');
    process.exitCode = r.ok ? 0 : 1;
  } else {
    try {
      const count = recordDesignChange(notes, { what: val('--what'), line: val('--line') });
      process.stdout.write(`DESIGN CHANGE: recorded (${count} in this task); the task report names the line that would have caught it\n`);
    } catch (e) { process.stderr.write(`DESIGN CHANGE: refused — ${e.message}\n${USAGE}`); process.exitCode = 2; }
  }
}
