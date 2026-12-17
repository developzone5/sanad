#!/usr/bin/env node
// plan-stop.mjs — the short plan the owner reads in the chat at the plan stop, and the full plan in one file.
//
// 2026-12-15 (owner, 1.5.0 items 5 and 6, an addition from a real task): the plan stop was about 45 lines with file names,
// line numbers and nine "rests on" lines; the owner said it was long, felt complex, and he could not tell what was asked of
// him. His rule, as he changed it the same day: "show it as fixed sections with plain headings, in this order: WHAT I WILL
// DO, WHAT CAN STOP IT, WHAT BREAKS ON DEPLOY, NOT CHECKED, ADDED BY ME (NEEDS YOUR YES), MY RECOMMENDATIONS. One or two
// short lines under each; a section with nothing says 'nothing'. Then 'Reply yes to all, or name the section to change',
// then the path of the full plan file. No file names or line numbers in the sections." The full detail goes to the plan
// file. Test: a plan with many findings prints the short form in the chat and writes the rest to the file.
//
// The planner writes two plain files in the task's notes folder:
//   plan.md        — the whole plan, in the fixed shape the size step prints (steps.mjs PLAN_SHAPE): the detail.
//   plan-short.md  — the six headings above, each on its own line as "## <HEADING>", in that order, each followed by its
//                    "- " lines (none for a section with nothing). WHAT I WILL DO needs at least one line.
// `show` checks plan-short.md only for its form: the six headings in order, "- " lines under them, each line short and
// plain (no file name, path, line number, short code like C3, command option or code mark). A line it cannot read plainly
// is refused and named, never rewritten (simple and safe: the tool never guesses what a line means). It prints at most
// two lines per section (a section with more says how many more are in the full plan), then the reply line, then the full
// plan file's path, and writes that file: plan.md, then every line of plan-short.md, then rests-on.md, promises.md and
// behaviours.md when they are there.
//
// 2026-12-16 (Codex review PR 113, family 22): `show` prints only when, on the files as they are now, plan.md holds every
// heading of the plan's shape (steps.mjs PLAN_HEADINGS) with text under it, and rests-on.mjs and promises.mjs check --plan
// pass (run here, in this process); otherwise it refuses and names what is missing.
//   node plan-stop.mjs show --notes <dir>
//       Exit 0: the short plan is printed and <notes>/plan-full.md written. Exit 1: refused, each reason on its own line.
//       2: usage error.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { notCheckedLine, checkLines as promisesCheck, PROMISES_FILE } from './promises.mjs';
import { checkLines as restsOnCheck, readRestsOn, RESTS_ON_FILE as RESTS_FILE } from './rests-on.mjs';
import { PLAN_HEADINGS } from './steps.mjs';

export const SHORT_FILE = 'plan-short.md';
export const PLAN_FILE = 'plan.md';
export const FULL_FILE = 'plan-full.md';
export const SECTIONS = Object.freeze(['WHAT I WILL DO', 'WHAT CAN STOP IT', 'WHAT BREAKS ON DEPLOY', 'NOT CHECKED', 'ADDED BY ME (NEEDS YOUR YES)', 'MY RECOMMENDATIONS']);
export const PER_SECTION = 2;
export const MAX_CHARS = 140;
export const NOTHING = 'nothing';
export const REPLY_LINE = 'Reply yes to all, or name the section to change';
export const PLAN_QUESTION = 'Go with this plan?';
const EXTRA_FILES = ['rests-on.md', 'promises.md', 'behaviours.md'];
// 2026-12-15 (owner, 1.5.0 item 48): "A path with no test is named 'not tested' at the plan stop." The tool adds one line
// of its own under NOT CHECKED, from promises.md's fixed path names only (promises.mjs notCheckedLine), before the
// planner's lines and not counted in their two; the full plan file carries the whole path list.

// What makes a chat line not plain. Each is a plain certain shape; a line that matches one is refused, never cleaned.
const NOT_PLAIN = [
  [/[\\/`]/, 'a path or a code mark'],
  [/\b[\w-]+\.[A-Za-z][A-Za-z0-9]{0,7}\b/, 'a file name'],
  [/:\d+/, 'a line number'],
  [/\blines? \d+/i, 'a line number'],
  [/\b[A-Z]\d+\b/, 'a short code like C3 or L2'],
  [/(^|\s)--?[A-Za-z]/, 'a command option'],
];

/** Why one chat line is not short and plain, or '' when it is. */
export function notPlain(line) {
  if (line.length > MAX_CHARS) return `longer than ${MAX_CHARS} characters`;
  for (const [re, why] of NOT_PLAIN) if (re.test(line)) return why;
  return '';
}

const readFile = (file) => fs.readFileSync(file, 'utf8');

/** plan-short.md as written: { sections: [{ heading, lines }], errors }. Nothing is guessed. `read`: the file reader. */
export function readShort(notesDir, { read = readFile } = {}) {
  const file = path.join(notesDir, SHORT_FILE);
  let text;
  try { text = read(file); } catch {
    return { sections: [], errors: [`the short plan is missing: write ${file.replace(/\\/g, '/')} with the six headings, each as "## <HEADING>": ${SECTIONS.join(', ')}`] };
  }
  const errors = [];
  const sections = [];
  text.replace(/^﻿/, '').split(/\r?\n/).forEach((raw, i) => {
    const row = raw.trim();
    if (!row) return;
    if (row.startsWith('## ')) { sections.push({ heading: row.slice(3).trim(), lines: [] }); return; }
    if (!sections.length) { errors.push(`line ${i + 1} comes before the first heading: ${row.slice(0, 80)}`); return; }
    if (!row.startsWith('- ') || !row.slice(2).trim()) { errors.push(`line ${i + 1} is not a "- " line under ${sections[sections.length - 1].heading}: ${row.slice(0, 80)}`); return; }
    const line = row.slice(2).trim();
    // Round 3 (family 22): a section with nothing has no lines; the tool writes "nothing" itself, so the word is refused.
    if (line.toLowerCase().replace(/[.!]$/, '') === NOTHING) errors.push(`${sections[sections.length - 1].heading}: "- ${line}" is no line: leave a section with nothing empty, the tool says "${NOTHING}"`);
    const why = notPlain(line);
    if (why) errors.push(`${sections[sections.length - 1].heading}: "${line.slice(0, 80)}" is not short and plain (${why}); say it in plain words and keep the detail in ${PLAN_FILE}`);
    sections[sections.length - 1].lines.push(line);
  });
  const got = sections.map((s) => s.heading);
  if (got.join('\n') !== SECTIONS.join('\n')) errors.push(`the headings must be exactly these six, in this order, each as "## <HEADING>": ${SECTIONS.join(', ')} (found: ${got.join(', ') || 'none'})`);
  else if (!sections[0].lines.length) errors.push(`${SECTIONS[0]} needs at least one line`);
  return { sections, errors };
}

/**
 * 2026-12-16 (Codex review PR 113, family 22): the problems of plan.md's form ([] when it holds): every heading of the
 * plan's shape (steps.mjs PLAN_HEADINGS) once, as "## <HEADING>", with text under it. The text is never read.
 */
export function planProblems(text) {
  const rows = String(text).replace(/^﻿/, '').split(/\r?\n/);
  const heads = rows.map((l, i) => ({ i, h: /^## (.+)$/.exec(l.trim()) })).filter((x) => x.h).map((x) => ({ i: x.i, name: x.h[1].trim() }));
  const out = [];
  for (const name of PLAN_HEADINGS) {
    const at = heads.filter((x) => x.name === name);
    if (!at.length) { out.push(`"## ${name}" is missing`); continue; }
    if (at.length > 1) { out.push(`"## ${name}" is there ${at.length} times`); continue; }
    const next = heads.find((x) => x.i > at[0].i);
    if (!rows.slice(at[0].i + 1, next ? next.i : rows.length).some((l) => l.trim())) out.push(`"## ${name}" has no text under it`);
  }
  return out;
}

/**
 * The chat lines and the full plan file's text, or the reasons it is refused. `read`: the file reader (tests hand in their
 * own). 2026-12-16 (Codex recheck PR 113, family 22, round 2): each file is read ONCE; the checks and the plan text use that
 * same read, so a file that changes after the check never reaches the plan. Every "not checked" line of rests-on.md and
 * every promise path with no test shows under NOT CHECKED, in a line the tool writes itself (never "nothing").
 */
export function planStop(notesDir, { read = readFile } = {}) {
  const once = (name) => { try { return read(path.join(notesDir, name)); } catch { return null; } };
  const short = readShort(notesDir, { read });
  const errors = [...short.errors];
  const planFile = path.join(notesDir, PLAN_FILE).replace(/\\/g, '/');
  const plan = once(PLAN_FILE);
  if (plan === null) errors.push(`the full plan is missing: write ${planFile} in the plan's fixed shape`);
  // 2026-12-16 (Codex review PR 113, family 22): the full plan holds every heading with text under it, and the two plan
  // checks pass on the files as they are now (rests-on.mjs and promises.mjs check --plan, run here); else nothing prints.
  if (plan !== null) for (const why of planProblems(plan)) errors.push(`the full plan ${planFile} is not complete: ${why} (each of ${PLAN_HEADINGS.map((h) => `"## ${h}"`).join(', ')} with text under it)`);
  const restsText = once(RESTS_FILE), promisesText = once(PROMISES_FILE);
  const rests = restsOnCheck(notesDir, { plan: true, text: restsText });
  if (!rests.ok) errors.push(`rests-on check --plan does not pass: ${rests.out.filter((l) => /PROBLEM|refused/.test(l)).map((l) => l.replace(/^RESTS ON (?:PROBLEM: |: )/, '')).join('; ')}`);
  const promised = promisesCheck(notesDir, { plan: true, text: promisesText });
  if (!promised.ok) errors.push(`promises check --plan does not pass: ${promised.out.filter((l) => /PROBLEM|refused/.test(l)).map((l) => l.replace(/^PROMISES (?:PROBLEM: |: )/, '')).join('; ')}`);
  if (errors.length) return { ok: false, errors, chat: [], full: '' };
  const full = path.join(notesDir, FULL_FILE);
  const chat = [];
  const untested = notCheckedLine(notesDir, { text: promisesText });
  const unchecked = readRestsOn(notesDir, { text: restsText }).lines.filter((l) => l.mark === 'not checked');
  const load = unchecked.filter((l) => l.load).length;
  const restsLine = unchecked.length ? `${unchecked.length} thing${unchecked.length === 1 ? '' : 's'} the change depends on ${unchecked.length === 1 ? 'is' : 'are'} not checked${load ? ` (${load} of them the whole change rests on)` : ''}` : '';
  // Round 3 (family 22): the tool's own lines come first under NOT CHECKED, from the two records; the planner's lines follow
  // (a "- nothing" line is refused by readShort, so "nothing" is only ever the tool's word for an empty section).
  const toolLines = [restsLine, untested].filter(Boolean);
  const rowsOf = (s) => (s.heading === 'NOT CHECKED' ? [...toolLines, ...s.lines] : s.lines);
  for (const s of short.sections) {
    chat.push(s.heading);
    const lines = rowsOf(s);
    if (!lines.length) { chat.push(NOTHING); continue; }
    const shown = lines.slice(0, PER_SECTION);
    const more = lines.length - shown.length;
    if (more > 0) shown[shown.length - 1] += ` (+${more} more in the full plan)`;
    chat.push(...shown);
  }
  chat.push(REPLY_LINE, path.resolve(full));
  const parts = [plan.trimEnd(), '', '# The short plan, every line', ''];
  for (const s of short.sections) {
    const rows = rowsOf(s);
    parts.push(`## ${s.heading}`, ...(rows.length ? rows.map((l) => `- ${l}`) : [`- ${NOTHING}`]), '');
  }
  // rests-on.md and promises.md as the checks read them (the one read); behaviours.md is no check of this stop.
  for (const text of [restsText, promisesText, once(EXTRA_FILES[2])]) if (text !== null) parts.push(text.trimEnd(), '');
  return { ok: true, errors: [], chat, full: parts.join('\n') };
}

const USAGE = 'usage: node plan-stop.mjs show --notes <dir>\n';

if (isMain(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const i = rest.indexOf('--notes');
  const notes = i >= 0 && rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[i + 1] : '';
  if (cmd !== 'show' || !notes) { process.stderr.write(USAGE); process.exitCode = 2; }
  else {
    const r = planStop(notes);
    if (!r.ok) { process.stdout.write(r.errors.map((e) => `PLAN STOP: refused — ${e}`).join('\n') + '\n'); process.exitCode = 1; }
    else {
      fs.writeFileSync(path.join(notes, FULL_FILE), r.full);
      // 2026-12-16 (owner, 1.5.0 item 29): the plan stop is Sanad's own yes/no question. It is saved here for the plan
      // (notes.mjs ask-yn --for plan, Sanad's receipt) and printed as the last line, so his whole short reply ("ok",
      // "Go.") is a full answer. A question that cannot be saved prints nothing as asked.
      const said = [];
      const saved = await (await import('./notes.mjs')).main(['ask-yn', '--question', PLAN_QUESTION, '--for', 'plan', '--notes', notes], (s) => said.push(s), (s) => said.push(s));
      if (saved !== 0) { process.stdout.write(`PLAN STOP: refused — the plan question could not be saved: ${said.join('').trim().split(/\r?\n/)[0]}\n`); process.exitCode = 1; }
      else process.stdout.write([...r.chat, PLAN_QUESTION].join('\n') + '\n');
    }
  }
}
