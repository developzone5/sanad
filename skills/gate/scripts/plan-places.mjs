#!/usr/bin/env node
// plan-places.mjs — the places the plan fixes and the places with the same fault it leaves, and what was added after the go.
//
// 2026-12-08 (owner, last fix part 2, A2): "The plan names each place it will fix, and each place with the same fault it
// will not fix, with the reason. Nothing is added after my "go" without asking me. A place with the ticket's own fault is
// part of the ticket, never "outside"."
//   node plan-places.mjs --show --notes <dir>
//       Prints the plan's place block from <notes>/places.md and <notes>/siblings.md, once every place is closed:
//       `WILL FIX: P<n> <name> <file:line> → C<k>` per place closed with a check line, and
//       `SAME FAULT, NOT FIXED: P<n> <name> — <the keep: reason>` per keep: place. A none: place is not listed. A place a
//       sibling line of the second look points at (S<k> → P<n>: the same fault, found outside the search) says
//       "(second look S<k>)" after its spot. An S line with no outcome yet keeps the block back, as an open place does.
//   node plan-places.mjs --save --notes <dir>
//       Saves that block as <notes>/plan-places.json, with a hash of each check line: the plan the owner says go to.
//   node plan-places.mjs --check --notes <dir>
//       After the go: one `DECIDE, DO NOT ASK: P<n> <name> was not in the plan you said go to` line per place added since
//       the save, with the safe default and the command that records it as the builder's decision. Exit 1 while one is
//       not recorded, 0 when none.
// 2026-12-12 (PR 2 item 5, D5: "no question in the middle of a task; questions come at the plan stop only"): a place added
// after the go is no longer asked. The safe default is taken and recorded (notes.mjs decide --kind mine) for the end list
// and the PR text: a place the plan left with keep: goes back to keep:, as the plan the owner said go to; a new place with
// the ticket's own fault keeps its fix (left unfixed it would be a Blocker of the ticket). Owner's words that name the
// place (an older record, kind outside) still answer it.
// An addition is a place newly closed with a NEW check line (one the saved plan did not hold), or a place the plan left
// with keep: that is fixed now (C<n> or auto:). A caller place that a commit of the planned fix opens (places.mjs
// --add-changed) and that is closed none:, auto: or with a check line the plan already held is no addition (C4).
// An addition is answered once a decision names it: the builder's recorded default or the owner's words, whose question
// or words hold `P<n>`.
// Exit 2: usage error.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parsePlaces, openReason as placeOpen, FILE_PART } from './places.mjs';
import { checkRowsOf } from './check-ticket-lines.mjs';
import { parseSiblings } from './siblings.mjs';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `plan-places.mjs — the places the plan fixes and the places with the same fault it leaves, and what was added after the go.
Usage: node plan-places.mjs --show --notes <dir>    the plan's place block, once every place is closed
       node plan-places.mjs --save --notes <dir>    saves that block: the plan the owner says go to
       node plan-places.mjs --check --notes <dir>   after the go: each place added since the save, with its safe default
Exit 0: done (--check: nothing left to record). 1: an addition not recorded yet. 2: usage error.
Example: node {script} --show --notes /work/notes/shop-142`);

export const SAVED = 'plan-places.json';
const here = path.dirname(fileURLToPath(import.meta.url)).replace(/\\/g, '/');
// The decide kind that records the owner's words on a scope addition. notes.mjs has no `scope` kind today
// (KINDS: note, design, drop-line, one-job, outside, push-now, mine); `outside` is the kind for words on work beyond the plan.
export const SCOPE_KIND = 'outside';
// The kind the builder records its own safe default with (D5): notes.mjs MINE.
export const DEFAULT_KIND = 'mine';
// The mark of a line for a place added after the go (sanad.mjs reads it to hold "every note answered" until it is recorded).
export const ADDED_MARK = 'DECIDE, DO NOT ASK: ';
const slash = (p) => String(p).replace(/\\/g, '/');
// One shell word for Git Bash, as steps.mjs q (2026-12-09, owner: "every path in a printed command is quoted").
const word = (p) => { const v = slash(p); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`; };
const CHECKS = /^(C\d+(?:\s*,\s*C\d+)*)(?![\w])/i;
const AUTO = /^auto:/i;
const KEEP = /^keep:\s*(.*)$/i;
const hash = (t) => crypto.createHash('sha256').update(String(t).replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 10);
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

// The check numbers of a place closed with check lines: [2, 3] for `→ C2, C3`; [] for any other outcome.
export const checksOf = (p) => { const m = CHECKS.exec(String(p.outcome || '').trim()); return m ? m[1].split(',').map((s) => Number(s.trim().slice(1))) : []; };
const firstLine = (p) => { const m = /\d+/.exec(String(p.lines || '')); return m ? Number(m[0]) : 0; };
const spot = (p) => `${p.file}${firstLine(p) ? ':' + firstLine(p) : ''}`;
const live = (list) => list.places.filter((p) => p.mark !== 'gone');

// The second look's sibling lines that point at places: { <place number>: 'S<k>' }. A sibling line is closed with the
// place that carries it (`S1 · src/card.mjs:1 · card — … → P3`, siblings.mjs openReason); that place holds the fix or the
// keep: reason, so the plan names the place and marks it as the second look's sibling.
const siblingOf = (rows = []) => {
  const by = {};
  for (const r of rows) {
    const m = /^(P\d+(?:\s*,\s*P\d+)*)(?![\w])/i.exec(String(r.outcome || '').trim());
    if (m) for (const x of m[1].split(',')) { const n = Number(x.trim().slice(1)); if (!by[n]) by[n] = 'S' + r.n; }
  }
  return by;
};

/**
 * The plan's place sets: { willFix, notFixed }, each place with its name and file from the list. `rows`: the second look's
 * S rows (siblings.md); a place an S line points at carries `sibling: 'S<k>'`.
 */
export function planSets(list, rows = []) {
  const willFix = [], notFixed = [];
  const sib = siblingOf(rows);
  for (const p of live(list)) {
    const cs = checksOf(p), keep = KEEP.exec(String(p.outcome || '').trim());
    const base = { n: p.n, name: p.name, file: p.file, line: firstLine(p), fn: p.fn || FILE_PART, ...(sib[p.n] ? { sibling: sib[p.n] } : {}) };
    if (cs.length) willFix.push({ ...base, checks: cs });
    else if (keep) notFixed.push({ ...base, reason: keep[1].trim() });
  }
  return { willFix, notFixed };
}

/** The lines the builder copies into the plan. */
export function planBlock(list, rows = []) {
  const { willFix, notFixed } = planSets(list, rows);
  const second = (p) => (p.sibling ? ` (second look ${p.sibling})` : '');
  return [
    'PLACES IN THE PLAN (copy these lines into the plan, as they are):',
    ...(willFix.length ? willFix.map((p) => `WILL FIX: P${p.n} ${p.name} ${p.file}${p.line ? ':' + p.line : ''}${second(p)} → ${p.checks.map((k) => 'C' + k).join(', ')}`) : ['WILL FIX: none']),
    ...(notFixed.length ? notFixed.map((p) => `SAME FAULT, NOT FIXED: P${p.n} ${p.name}${second(p)} — ${p.reason}`) : ['SAME FAULT, NOT FIXED: none']),
  ];
}

// The places list of the notes folder, or null; `open` counts the live places with no closed outcome.
// 2026-12-16 (Codex review PR 113, family 25): the check lines by their fixed numbers, with the saved split (checkRowsOf). A line set aside for
// another PR of a split task keeps its number, closes no place (places.mjs openReason) and is no new line of this PR; its
// words are hashed without the set-aside mark, so marking or restoring a line never makes it "new" after the go.
function placesOf(notes) {
  const text = read(path.join(notes, 'places.md'));
  const list = text === null ? null : parsePlaces(text);
  if (!list) return null;
  const checkText = read(path.join(notes, 'check.md'));
  const checks = checkText === null ? [] : checkRowsOf(path.join(notes, 'check.md'));
  const aside = new Set(checks.filter((c) => c.aside).map((c) => c.n));
  const openPlaces = live(list).filter((p) => placeOpen(p, checkText === null ? undefined : checks.length, undefined, aside));
  // The second look's S lines (siblings.md); an S line with no outcome yet keeps the plan open, as an open place does.
  const sib = read(path.join(notes, 'siblings.md'));
  const rows = sib === null ? [] : (parseSiblings(sib).rows || []);
  const openRows = rows.filter((r) => !String(r.outcome || '').trim());
  // 2026-12-21 (owner, 1.6.5 item 13): "a tool that refuses names every problem of that run in one answer": each open place
  // and each open S line by its number, not only how many there are.
  return { list, checks, open: openPlaces.length + openRows.length, openIds: [...openPlaces.map((p) => `P${p.n}`), ...openRows.map((r) => `S${r.n}`)], rows };
}

// 2026-12-21 (Codex review of 1.6.5, C10): each open number with the tool that closes it: a P place of places.md with
// places.mjs --close, an S line of siblings.md with siblings.mjs --close (places.mjs refuses an S number).
export function openText(got) {
  const ps = got.openIds.filter((id) => id.startsWith('P')), ss = got.openIds.filter((id) => id.startsWith('S'));
  return [
    ...(ps.length ? [`${ps.length} place(s) of places.md are still open: close each one first (places.mjs --close): ${ps.join(', ')}`] : []),
    ...(ss.length ? [`${ss.length} line(s) of the second look in siblings.md are still open: close each one first (siblings.mjs --close): ${ss.join(', ')}`] : []),
  ].join('; ');
}

/** Saves the plan the owner says go to. Throws when places.md is missing or still has an open place. */
export function savePlan(notes, now = new Date()) {
  const got = placesOf(notes);
  if (!got) throw new Error(`no places list in ${slash(notes)}: make it with places.mjs first`);
  if (got.open) throw new Error(openText(got));
  const sets = planSets(got.list, got.rows);
  const saved = { savedAt: now.toISOString(), checks: got.checks.map((c) => hash(c.text)), ...sets };
  fs.writeFileSync(path.join(notes, SAVED), JSON.stringify(saved, null, 2) + '\n');
  return saved;
}

export function readSaved(notes) {
  const text = read(path.join(notes, SAVED));
  if (text === null) return null;
  try { const s = JSON.parse(text); return s && Array.isArray(s.willFix) && Array.isArray(s.notFixed) ? s : null; } catch { return null; }
}

const samePlace = (a, b) => a.n === b.n || (a.name === b.name && slash(a.file).toLowerCase() === slash(b.file).toLowerCase() && (a.fn || FILE_PART) === (b.fn || FILE_PART));

/**
 * The places added after the go: [{ p, why }]. `saved`: the saved plan; `list`: the places list now; `checks`: the check
 * lines now (checkRows rows, or plain strings). A check line is new when its number is past the saved ones or its words
 * changed since the save.
 * 2026-12-16 (Codex review PR 113, family 25): a C number set aside for another PR of a split task is no check line of this
 * PR: a place named only by such numbers is not fixed in this PR, and is asked nothing here.
 */
export function additions(saved, list, checks) {
  const out = [];
  const rows = (checks || []).map((c, i) => (typeof c === 'string' ? { n: i + 1, text: c, aside: false } : c));
  const aside = new Set(rows.filter((c) => c.aside).map((c) => c.n));
  const isNew = (k) => k > saved.checks.length || hash((rows[k - 1] || { text: '' }).text) !== saved.checks[k - 1];
  for (const p of live(list)) {
    const o = String(p.outcome || '').trim(), cs = checksOf(p).filter((k) => !aside.has(k));
    const fixed = cs.length > 0 || AUTO.test(o);
    if (!fixed) continue;
    if (saved.notFixed.some((x) => samePlace(x, p))) { out.push({ p, why: 'the plan left it with keep:, and it is fixed now', kept: true }); continue; }
    if (saved.willFix.some((x) => samePlace(x, p))) continue;
    const fresh = cs.filter(isNew);
    if (fresh.length) out.push({ p, why: `closed with ${fresh.map((k) => 'C' + k).join(', ')}, a check line the plan did not hold` });
  }
  return out;
}

// The decisions that name a place: `P<n>` in the question or the words.
function decided(notes) {
  const text = read(path.join(notes, 'decisions.json'));
  if (text === null) return [];
  try { const d = JSON.parse(text); return Array.isArray(d.decisions) ? d.decisions : []; } catch { return []; }
}
const answered = (decisions, p) => decisions.some((d) => new RegExp(`\\bP${p.n}\\b`).test(`${d.question || ''} ${d.words || ''}`));

/**
 * The facts `sanad.mjs next` passes to the steps (facts.plan): { closed, block, saved, asks }. `block` is the plan's
 * place block once places.md is closed ([] before); `asks` the DECIDE, DO NOT ASK lines after the save (the
 * safe default and the record command; nothing is asked mid-task, D5). Never throws.
 */
export function planFacts(notes, { gate = here } = {}) {
  const none = { closed: false, block: [], saved: false, asks: [] };
  if (!notes) return none;
  let got;
  try { got = placesOf(notes); } catch { return none; }
  if (!got) return none;
  const closed = got.open === 0;
  const saved = readSaved(notes);
  const decisions = saved ? decided(notes) : [];
  // D5 (2026-12-12): the safe default and the command that records it; the owner is not asked in the middle of the task.
  const asks = saved ? additions(saved, got.list, got.checks).filter((a) => !answered(decisions, a.p)).flatMap(({ p, why, kept }) => {
    const choice = kept ? `P${p.n} ${p.name} added after the go: put back to keep:, as the plan said` : `P${p.n} ${p.name} added after the go: fixed, it has the ticket's own fault`;
    return [
      `${ADDED_MARK}P${p.n} ${p.name} was not in the plan you said go to (${spot(p)}; ${why})`,
      kept
        ? `  safe default: follow the plan the owner said go to: undo this fix and close P${p.n} with its keep: reason again`
        : `  safe default: keep the fix (the place has the ticket's own fault; left unfixed it would be a Blocker)`,
      `  then record it for the end list: node ${word(`${slash(gate)}/notes.mjs`)} decide --kind ${DEFAULT_KIND} --words "${choice}" --why "<why>" --notes ${word(notes)}`,
    ];
  }) : [];
  return { closed, block: closed ? planBlock(got.list, got.rows) : [], saved: Boolean(saved), asks };
}

function main() {
  const argv = process.argv.slice(2);
  const mode = ['--show', '--save', '--check'].filter((m) => argv.includes(m));
  const at = argv.indexOf('--notes');
  const notes = at >= 0 ? argv[at + 1] : '';
  if (mode.length !== 1 || !notes) {
    process.stderr.write('Usage: node plan-places.mjs --show|--save|--check --notes <dir>\n');
    return 2;
  }
  const dir = path.resolve(notes);
  if (mode[0] === '--save') {
    try {
      const s = savePlan(dir);
      process.stdout.write(`PLAN SAVED: ${s.willFix.length} place(s) to fix, ${s.notFixed.length} with the same fault not fixed — ${slash(path.join(dir, SAVED))}\n`);
      return 0;
    } catch (e) { process.stderr.write('PLAN PLACES: ' + e.message + '\n'); return 2; }
  }
  const f = planFacts(dir);
  if (mode[0] === '--show') {
    if (!f.closed) {
      // 1.6.5 item 13: which one of the two, and each open place by its number.
      let got = null;
      try { got = placesOf(dir); } catch { got = null; }
      process.stderr.write(`PLAN PLACES: ${got ? openText(got) : 'places.md is missing or cannot be read'}\n`);
      return 2;
    }
    process.stdout.write(f.block.join('\n') + '\n');
    return 0;
  }
  if (!f.saved) { process.stderr.write(`PLAN PLACES: no ${SAVED} in ${slash(dir)}: save the plan first (--save)\n`); return 2; }
  process.stdout.write(f.asks.length ? f.asks.join('\n') + '\n' : 'PLAN PLACES: nothing added after the go\n');
  return f.asks.length ? 1 : 0;
}

if (isMain(import.meta.url)) process.exitCode = main();
