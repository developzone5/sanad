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
// 2026-12-19 (owner, 1.6.3 items 3 and 5): the first line is the size with its one-line reason (size.json, size-recheck.mjs);
// after the six sections comes every line of the ticket with how it is covered (ticketCover). Both are the tool's own.
//   node plan-stop.mjs show --notes <dir>
//       Exit 0: the short plan is printed and <notes>/plan-full.md written. Exit 1: refused, each reason on its own line.
//       2: usage error.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { notCheckedLine, checkLines as promisesCheck, PROMISES_FILE } from './promises.mjs';
import { checkLines as restsOnCheck, readRestsOn, RESTS_ON_FILE as RESTS_FILE } from './rests-on.mjs';
import { PLAN_HEADINGS } from './steps.mjs';
import { readLines, backgroundOf, bindSetAside, droppedOf, checkRows, splitOf, normalize } from './check-ticket-lines.mjs';
import { ticketLines, ticketParts, leftOutKinds } from './lines.mjs';
import { planSizeLine } from './size-recheck.mjs';

export const SHORT_FILE = 'plan-short.md';
export const PLAN_FILE = 'plan.md';
export const FULL_FILE = 'plan-full.md';
export const SECTIONS = Object.freeze(['WHAT I WILL DO', 'WHAT CAN STOP IT', 'WHAT BREAKS ON DEPLOY', 'NOT CHECKED', 'ADDED BY ME (NEEDS YOUR YES)', 'MY RECOMMENDATIONS']);
export const PER_SECTION = 2;
export const MAX_CHARS = 140;
export const NOTHING = 'nothing';
export const REPLY_LINE = 'Reply yes to all, or name the section to change';
export const PLAN_QUESTION = 'Go with this plan?';
const LINES_FILE = 'lines.md', CHECK_FILE = 'check.md';
// The size line from the saved record: the split PR's own (size-pr<k>.json; PR 1's may still be size.json, made before the
// split, as sanad.mjs readFacts reads it), else size.json. '' when none is saved. `once`: the one read of a file.
// 2026-12-20 (Codex attack on PR 117): on a split task a record counts as sanad.mjs readFacts counts it (ofThisPr): its own
// PR, the branch checked out now, and its commit in HEAD's history; any other record shows no size, so the plan is refused.
export function planSize(once, split) {
  const read = (name) => { try { const r = JSON.parse(once(name) || ''); return r && typeof r === 'object' ? r : null; } catch { return null; } };
  const pr = split ? split.current : null;
  if (!pr) return planSizeLine(read('size.json'));
  const first = pr === 1 ? read('size.json') : null;
  const rec = read(`size-pr${pr}.json`) || (first && !('pr' in first) ? { ...first, pr: 1 } : null);
  const git = (...a) => { try { return execFileSync('git', a, { cwd: String(read('task.json').repo), encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  const mine = rec && rec.pr === pr && rec.branch && rec.branch === git('branch', '--show-current') && /^[0-9a-f]{40,64}$/.test(String(rec.head)) && git('merge-base', '--is-ancestor', rec.head, 'HEAD') !== null;
  return mine ? planSizeLine(rec) : '';
}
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

// 2026-12-19 (owner, 1.6.3 item 5): "the plan lists every requirement line of the ticket, each with how it will be covered,
// so I can see from the plan alone that nothing is missed. In the TUW-271 trial the plan left out the Arabic word-by-count
// rule, though the code had it." The lines are the ticket's own (lines.md), the cover is each line's check line (check.md),
// both as written: the planner types nothing here, so no line can be left out. A line with no check line refuses the plan.
// Which rule wins: this list is whole, so it wins over "at most two lines per section" and over the no-file-names rule
// (the ticket's words are the owner's own), for this section only; a long cover is cut in the chat and whole in the file.
export const TICKET_HEADING = 'EVERY LINE OF THE TICKET, AND HOW IT IS COVERED';
export const COVER_CHARS = 140;
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const cutAt = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const SOURCES = /^(?:\[[^\]]+\]\s*)+/;
// The tags Sanad itself writes before a check line's result: its ticket lines, and the split's mark. Any other bracket
// ("[1,2,3] after sorting") is part of the result.
const OWN_TAGS = /^(?:\[(?:[^\]]*\bT\d+\b[^\]]*|set aside[^\]]*)\]\s*)+/i;

/**
 * Every ticket line with its cover: { rows: [{ n, text, cover: [..] }], errors }. `lines` and `check` are the texts of
 * lines.md and check.md (null: not there), `split` the saved split, `textOnly` a text-only change (it has no check lines),
 * `plan` the text of plan.md: a ticket sentence with nothing to prove is named there as "T<n>: background, no check"
 * (lines.mjs, 2026-11-25), and shows here as left out by the owner's yes; it is never left out in silence.
 * 2026-12-20 (Codex attack on PR 117): the lines are numbered in order or the plan is refused (a lost T2 gave T3 the check
 * of T2); a check line that still holds only the ticket's own words (lines.mjs seedCheck) says nothing of how it is proved,
 * so it is no cover; a line of another PR shows its check line too.
 */
export function ticketCover({ lines, check, split = null, textOnly = false, plan = '', ticket: source = null }) {
  if (lines === null || lines === undefined) return { rows: [], errors: ['the ticket\'s lines are missing (lines.md): the plan cannot show that every line is covered; run the start step first'] };
  // The second read (2026-12-20): the numbers are read before the split's marks are bound (a bound line is renamed by its
  // place), and the count is held against `source`, the ticket's own text (ticket.md), so a line lost at the end shows too.
  const written = readLines(lines), ticket = bindSetAside(written, split);
  if (!ticket.length) return { rows: [], errors: ['the ticket\'s lines file (lines.md) holds no line'] };
  const again = 'Write it again from the whole ticket, so no line is lost and none takes the check of another';
  const bad = written.findIndex((line, i) => { const m = /^T(\d+)\s*[:.]/i.exec(line); return m && Number(m[1]) !== i + 1; });
  if (bad >= 0) return { rows: [], errors: [`the ticket's lines file (lines.md) is not numbered in order: its line ${bad + 1} is ${/^T\d+/i.exec(written[bad])[0]}. ${again}`] };
  const from = source ? ticketLines(source) : [], whole = from.length;
  if (written.length < whole) return { rows: [], errors: [`the ticket has ${whole} lines and lines.md holds only ${written.length}. ${again}`] };
  // 2026-12-20 (Codex review of PR 118): a ticket changed after lines.md was written kept the old line's "left out" mark, with
  // the same count. Each line Sanad left out must still hold the ticket's words of that place.
  // The second read: the same words as a list item now need work, so the kind is read again too; only a \ that renderLines put
  // before a mark is taken off (a network path starts with two of its own).
  const kinds = source ? leftOutKinds(ticketParts(source)) : [];
  const moved = from.findIndex((t, i) => { const d = droppedOf(written[i]); return d && d.leftOut && (!kinds[i] || normalize(d.text.replace(/^\\(?=\[)/, '')) !== normalize(t)); });
  if (moved >= 0) return { rows: [], errors: [`the ticket's line ${moved + 1} is now "${cutAt(oneLine(from[moved]), 80)}", and lines.md left out another text there. ${again}`] };
  const by = new Map();
  for (const r of checkRows(check || '', split)) {
    const lead = SOURCES.exec(r.text);
    if (!lead) continue;
    const how = oneLine(r.text.replace(OWN_TAGS, ''));
    for (const t of lead[0].matchAll(/\[([^\]]+)\]/g)) for (const s of t[1].split(',')) {
      const m = /^T(\d+)$/i.exec(s.trim());
      if (m && how) by.set(Number(m[1]), [...(by.get(Number(m[1])) || []), how]);
    }
  }
  const rows = [], errors = [];
  const background = backgroundOf(plan);
  ticket.forEach((line, i) => {
    const n = i + 1, gone = droppedOf(line);
    const text = oneLine(gone ? gone.text : line.replace(/^T\d+\s*[:.]\s*/i, ''));
    const all = by.get(n) || [], said = [text, text.replace(SOURCES, '')].map(normalize), own = all.filter((how) => !said.includes(normalize(how)));
    const other = gone && gone.setAside ? `in PR ${gone.setAside.pr} of ${gone.setAside.prs}` : '';
    const cover = other ? (own.length ? own.map((how) => `${other}: ${how}`) : [`${other}; its check line is not written yet`])
      : gone && gone.leftOut ? [`left out on its own: ${gone.leftOut}, nothing to prove`]
      : gone ? [`left out, in your words: "${oneLine(gone.words)}"`]
        : own.length ? own : background.has(n) ? ['background, nothing to prove: your yes leaves it out'] : textOnly ? ['read on the final text (a text-only change has no test)'] : [];
    if (!cover.length) errors.push(`T${n} of the ticket has no cover: "${cutAt(text, 80)}"${all.length ? ' (its check line only repeats the ticket\'s words)' : ''}. Add its check line "- [T${n}] <the result that proves it>" to check.md, or, for a sentence with nothing to prove, the line "T${n}: background, no check" to ${PLAN_FILE}`);
    // 1.6.4 item 5: whether the line needs work in this PR (not left out, dropped, set aside or background). A line with its
    // own check needs work, whatever plan.md calls it (Codex attack on PR 118).
    rows.push({ n, text, cover, work: !gone && (own.length > 0 || !background.has(n)), byYes: !gone && !own.length && background.has(n) });
  });
  return { rows, errors };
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
  // 2026-12-19 (owner, 1.6.3 items 3 and 5): the size with its one-line reason, and every ticket line with its cover.
  let split = null;
  try { split = splitOf(notesDir); } catch (e) { errors.push(`the split of the task cannot be read: ${String(e && e.message || e).split(/\r?\n/)[0]}`); }
  const sizeLine = planSize(once, split);
  if (!sizeLine) errors.push('the size is not saved, so the plan cannot show it: run the size command first (sanad.mjs size --files PLANNED-FILES --names NAMES)');
  const ticket = ticketCover({ lines: once(LINES_FILE), check: once(CHECK_FILE), split, textOnly: sizeLine.startsWith('▸ size: text only'), plan: plan || '', ticket: once('ticket.md') });
  errors.push(...ticket.errors);
  if (errors.length) return { ok: false, errors, chat: [], full: '' };
  const full = path.join(notesDir, FULL_FILE);
  const chat = [sizeLine];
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
  // 2026-12-20 (owner, 1.6.4 item 5): "The plan shows only lines that need work; lines covered the same way share one line.
  // The full list stays in plan-full.md." Lines left out, dropped, set aside or marked background are not shown (one line
  // counts them); lines proved by the very same check lines share one line. Which rule wins: this one over 1.6.3 item 5's
  // "every line of the ticket in the chat" (and its "same as T<n>" rows); plan-full.md still holds every line and cover.
  const groups = new Map();
  for (const r of ticket.rows.filter((x) => x.work)) {
    const key = r.cover.join('\n');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const hidden = ticket.rows.filter((x) => !x.work), byYes = hidden.filter((x) => x.byYes);
  chat.push(TICKET_HEADING, ...[...groups.values()].map((g) => {
    const [r] = g, cover = `${cutAt(r.cover[0], COVER_CHARS)}${r.cover.length > 1 ? ` (+${r.cover.length - 1} more in the full plan)` : ''}`;
    return g.length === 1 ? `T${r.n}. ${r.text} → ${cover}` : `${g.map((x) => `T${x.n}`).join(', ')}. ${cutAt(r.text, 80)} (+${g.length - 1} more line${g.length === 2 ? '' : 's'} covered the same way) → ${cover}`;
  }));
  if (hidden.length) chat.push(`(${hidden.length} line${hidden.length === 1 ? '' : 's'} need${hidden.length === 1 ? 's' : ''} no work here and ${hidden.length === 1 ? 'is' : 'are'} not shown: ${hidden.map((x) => `T${x.n}`).join(', ')}${byYes.length ? `; your yes leaves out ${byYes.map((x) => `T${x.n}`).join(', ')}` : ''}; every line is in ${FULL_FILE})`);
  chat.push(REPLY_LINE, path.resolve(full));
  const parts = [plan.trimEnd(), '', sizeLine, '', `## ${TICKET_HEADING}`, ...ticket.rows.flatMap((r) => [`- T${r.n}. ${r.text}`, ...r.cover.map((x) => `  - ${x}`)]), '', '# The short plan, every line', ''];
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
