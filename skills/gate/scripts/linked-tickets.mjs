#!/usr/bin/env node
// linked-tickets.mjs — the tickets a task's ticket links to, and a clash with one of them, said at the plan stop.
//
// 2026-12-12 (owner, PR 2 item 7): "A clash with a linked ticket is raised at the plan stop." Before, a linked ticket that
// changed the same place or the same behaviour was found only by a reviewer, after the code. The plan step (steps.mjs,
// the size step) now prints one block:
//   LINKED TICKETS: none
// or
//   LINKED TICKETS: ABC-900, ABC-901 (this task: ABC-825)
//     CLASH: ABC-900 names dueLabel, place P1 of this task (src/due.mjs) — say it in the plan, before the go
//     CLASH: ABC-900 names "No date", as ticket line T1 does — say it in the plan, before the go
//     ABC-901: no clash in what is known of it; save its own text as <notes>/linked/ABC-901.md to check it
//
// A linked ticket is every ticket ID (check-commits.mjs ticketIdsIn) in the task's ticket text or its lines file that is
// not the task's own. The task's own ID: the first ticket ID of the ticket text's first line that is no link line, else the
// first ID on a later line that is no link line. A link line starts with an explicit prefix: Related:, Relates to:,
// Blocks:, Blocked by:, Duplicates:, Parent:, Linked:, Depends on: or مرتبط:. Everyday words in a title never make one.
// What is known of a linked ticket: the lines of the ticket text and the lines file that name it, and its own text when
// the builder saved it as <notes>/linked/<ID>.md (read from a connector, never typed from memory).
// A clash: that text names a place of this task (a name or a file of places.md, or a searched name) — the same place —
// or a quoted text or a code name that one of this task's own ticket lines holds — the same behaviour.
// It prints and decides nothing; no guard reads it.
//
// Usage: node linked-tickets.mjs --notes <dir>     prints the block; exit 0 (2: usage error)
import fs from 'node:fs';
import path from 'node:path';
import { ticketIdsIn, ticketTextOf } from './check-commits.mjs';
import { parsePlaces } from './places.mjs';
import { droppedOf, bindSetAside, splitOfLines } from './check-ticket-lines.mjs';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `linked-tickets.mjs — the tickets a task's ticket links to, and a clash with one of them, said at the plan stop.
Usage: node linked-tickets.mjs --notes <dir>
It prints the block and decides nothing. Exit 0: printed. 2: usage error.
Example: node {script} --notes /work/notes/shop-142`);

// A link line: one that starts with an explicit link prefix. Review F6 (2026-12-12): before, any everyday word on a line
// ("see", "split", "parent", "caused", "blocked", "links" …) made it a link line, so a title such as
// "ABC-825 see the date split by parent ABC-900" lost the task's own ID. Only these prefixes, at the line start, count now.
const LINK = /^\s*(?:[-*]\s*)?(?:related|relates to|blocks|blocked by|duplicates|parent|linked|depends on|مرتبط)\s*[:：]/i;
// A ticket line of the lines file: "T1. text" (lines.mjs renderLines), "T1: text", or "- [T1] text" (a check line).
// 2026-12-12 (Codex review PR 110 F17): lines.mjs writes "T1. text", which this did not read, so a clash with a
// ticket line was never found. A line the owner dropped is no requirement of this task and is left out.
const TICKET_LINE = /^\s*(?:-\s*)?(?:\[T(\d+)\]|T(\d+)[.:])\s*(.*)$/;
// A quoted text of 3 characters or more: "…", '…', “…”, `…`.
const QUOTED = /"([^"\n]{3,})"|“([^”\n]{3,})”|`([^`\n]{3,})`|(?:^|[\s(])'([^'\n]{3,})'(?=[\s).,;:!?]|$)/g;
// A code name: camelCase, snake_case, a dotted name (user.roles) or a call (save()).
const CODE = /\b(?:[a-z]+[A-Z][A-Za-z0-9]*|[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+|[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+|[A-Za-z_][A-Za-z0-9_]*\(\))/g;

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = (text) => String(text || '').split(/\r?\n/);
const MAX_LINE = 10000;
const hasWord = (text, word) => new RegExp(`(?<![A-Za-z0-9_.])${esc(word)}(?![A-Za-z0-9_])`).test(text);

/** The quoted texts and code names a text holds, each once. */
export function termsOf(text) {
  const out = new Set();
  for (const m of String(text || '').matchAll(QUOTED)) out.add('"' + (m[1] || m[2] || m[3] || m[4]).trim() + '"');
  // "e.g" and "i.e" are words, not code: a dotted name needs two letters or more in each part.
  for (const m of String(text || '').matchAll(CODE)) if (!m[0].includes('.') || m[0].replace(/\(\)$/, '').split('.').every((s) => s.length > 1)) out.add(m[0]);
  return [...out];
}

/** Whether a line is a link line: it starts with an explicit link prefix (Related:, Blocks:, Depends on:, مرتبط: …). */
export const isLinkLine = (line) => LINK.test(String(line || ''));

/**
 * The task's own ticket ID, as a list of one: the first ticket ID of the first line that is no link line, else the first
 * ID on any later line that is no link line. Every other ID is a linked ticket.
 */
export function ownIds(ticketText) {
  for (const l of words(ticketText).filter((x) => x.trim() && !isLinkLine(x))) { const ids = ticketIdsIn(l); if (ids.length) return [ids[0]]; }
  return [];
}

/**
 * The linked tickets and their clashes, from the texts alone: { own, linked: [{ id, saved, clashes: [{ what, why }] }] }.
 * `places`: parsePlaces of places.md (or null). `saved`: Map(id → the linked ticket's own saved text).
 */
export function linkedTickets({ ticketText = '', linesText = '', places = null, saved = new Map(), split } = {}) {
  const own = ownIds(ticketText);
  const all = ticketIdsIn(`${ticketText}\n${linesText}`).filter((id) => !own.includes(id));
  // 2026-12-16 (Codex review PR 113, F30): `split` (readSplit of the notes folder; null: none) binds a `[set aside: PR k of
  // N]` mark: it leaves a line out only when the split maps that very line T<n> to PR k, k is not the current PR and N is
  // its PR count (check-ticket-lines.mjs bindSetAside); any other mark is a live line, whose clash is said. No `split`:
  // the marks as written, as before. bindSetAside reads a line's number from its place, so the line is put at place n
  // (a number past MAX_LINE is no line of a lines file: its mark is not trusted).
  const bound = (t) => {
    if (split === undefined || !droppedOf(t.text) || !droppedOf(t.text).setAside) return t;
    if (!(t.n >= 1 && t.n <= MAX_LINE)) return { n: t.n, text: droppedOf(t.text).text };
    const row = Array(t.n).fill('');
    row[t.n - 1] = t.text;
    const b = bindSetAside(row, split)[t.n - 1];
    return { n: t.n, text: b === t.text ? t.text : b.replace(/^T\d+:\s*/, '') };
  };
  const ticketLines = words(linesText).map((l) => TICKET_LINE.exec(l)).filter(Boolean).map((m) => bound({ n: Number(m[1] || m[2]), text: m[3] })).filter((t) => !droppedOf(t.text));
  const placeRows = places && Array.isArray(places.places) ? places.places : [];
  const searched = places && Array.isArray(places.names) ? places.names : [];
  const linked = all.map((id) => {
    const mention = (l) => hasWord(l, id);
    const known = [...words(ticketText), ...words(linesText)].filter(mention).map((l) => l.split(id).join(' ')).join('\n');
    const own = saved.get(id) || '';
    const text = `${known}\n${own}`;
    const clashes = [];
    const seen = new Set();
    const clash = (what, why) => { if (!seen.has(what)) { seen.add(what); clashes.push({ what, why }); } };
    for (const p of placeRows) {
      const name = String(p.name || '').replace(/^data:/, '');
      const file = String(p.file || '');
      if (name && hasWord(text, name)) clash(name, `place P${p.n} of this task (${file})`);
      else if (file && (hasWord(text, file) || hasWord(text, path.posix.basename(file)))) clash(path.posix.basename(file), `the file of place P${p.n} of this task (${file})`);
    }
    for (const n of searched) { const name = n.replace(/^data:/, ''); if (name && hasWord(text, name)) clash(name, 'a name this task searched for its places'); }
    // The same behaviour: a quoted text or a code name of one of this task's own ticket lines (a line that names this
    // linked ticket is its text, not the task's).
    const textTerms = new Set(termsOf(text).map((t) => t.toLowerCase()));
    for (const t of ticketLines.filter((x) => !mention(x.text))) {
      for (const term of termsOf(t.text)) if (textTerms.has(term.toLowerCase())) clash(term, `as ticket line T${t.n} does`);
    }
    return { id, saved: Boolean(own), clashes };
  });
  return { own, linked };
}

/** The block the plan step prints. `notes`: the folder named in the hint for a linked ticket's own text. */
export function linkedLines(result, notes = 'NOTES') {
  const r = result || { own: [], linked: [] };
  if (!r.linked.length) return ['LINKED TICKETS: none'];
  const dir = String(notes).replace(/\\/g, '/');
  const out = [`LINKED TICKETS: ${r.linked.map((l) => l.id).join(', ')}${r.own.length ? ` (this task: ${r.own.join(', ')})` : ''}`];
  for (const l of r.linked) {
    if (l.clashes.length) for (const c of l.clashes) out.push(`  CLASH: ${l.id} names ${c.what}, ${c.why} — say it in the plan, before the go`);
    else out.push(`  ${l.id}: no clash in what is known of it${l.saved ? '' : `; save its own text as ${dir}/linked/${l.id}.md to check it`}`);
  }
  return out;
}

/** Reads the task's files: the ticket text (as check-commits.mjs ticketTextOf), lines.md, places.md, linked/<ID>.md. */
export function readLinked(notes) {
  if (!notes) return { own: [], linked: [] };
  const at = (name) => path.join(notes, name);
  const ticketText = ticketTextOf(notes).text;
  const linesText = read(at('lines.md'));
  let places = null;
  try { places = parsePlaces(read(at('places.md'))); } catch { places = null; }
  const saved = new Map();
  for (const id of ticketIdsIn(`${ticketText}\n${linesText}`)) { const t = read(path.join(notes, 'linked', `${id}.md`)); if (t.trim()) saved.set(id, t); }
  // F30 (2026-12-16): the saved split binds the set-aside marks. A split.json that cannot be read binds none: every marked
  // line is live and its clash is said (this block decides nothing; the ready step refuses a bad split.json by name).
  let split = null;
  try { split = splitOfLines(at('lines.md')); } catch { split = null; }
  return linkedTickets({ ticketText, linesText, places, saved, split });
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--notes');
  if (at < 0 || !argv[at + 1]) { process.stderr.write('Usage: node linked-tickets.mjs --notes <dir>\n'); process.exitCode = 2; }
  else process.stdout.write(linkedLines(readLinked(path.resolve(argv[at + 1])), path.resolve(argv[at + 1])).join('\n') + '\n');
}
