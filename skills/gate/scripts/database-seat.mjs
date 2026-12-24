// database-seat.mjs — the Database optimizer seat of a Medium task that changes a query shape, before its first code.
//
// 2026-12-22 (owner, 1.6.5 addition): "The database seat is a real step. loop.md Step 2 says a Medium task with a changed
// query shape gets one Database optimizer seat before code, but steps.mjs never prints it, so it can be skipped silently …
// Once the size is saved with the query signal, sanad.mjs next prints its launch line beside the steps that are left before
// the plan, and code waits for its saved report. Small gets none; Big keeps its panel."
//
// sanad.mjs (readFacts) calls databaseSeat; the step is in steps.mjs (database-seat). The seat is the panel's own expert
// (braintrust, experts/database.md), started alone with one launch line, as the second look is. Its answer is saved whole as
// <notes>/database-seat.md. It counts only when it is this plan's: its PLAN LINES line holds the hash of every ticket line
// that is live today (siblings.mjs sourcesOf, the rule the second look's record uses: a dropped line is no change, a new or
// reworded one is), and it answers every field its launch line asks for, so an empty or half saved answer is none.
//
// 2026-12-22 (second read of 1.6.5, three holes): (1) a file with the printed hashes and an empty "DB SWEEP:" let the code
// start: every field of FIELDS now needs an answer, whatever it says. (2) A changed query plan reused the old report: the
// PLAN LINES line now also holds the plan's own id (planId: the design, the planned files and names, the split PR). The
// fixes of the report's own findings go under AFTER_REPORT in design.md, which the id leaves out, so they ask no new read.
// (3) A size record that is damaged no longer drops the seat: it waits for the size step.
//
// 2026-12-22 (third read of 1.6.5, two holes): (1) an empty "DB SWEEP:" with "## Sources" under it counted as answered: a
// field now counts only by the words on its own line or directly under it, any heading ends it, and DB SWEEP must say its
// ruling in words. (2) Changed places reused the old report: the plan's id now holds the places list too (placeKeys).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sourcesOf } from './siblings.mjs';
import { ROLES, codexLaunch, roleModel, taskEngine } from './models.mjs';

export const SEAT_REPORT = 'database-seat.md';
export const QUERY_SIGNAL = 'query'; // size-check.mjs: "database query shape"
const GUIDE = fileURLToPath(new URL('../../braintrust/experts/database.md', import.meta.url));
const slash = (p) => String(p).replace(/\\/g, '/');
const read = (file) => { try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; } };
const PLAN_LINES = /^[\s>*_`#-]*PLAN LINES[*_`]*\s*:(.*)$/im;

/** The hashes of the ticket lines that are live today; null when lines.md (or its split) cannot be read. */
function planLines(notes) {
  try { const s = sourcesOf(read(path.join(notes, 'lines.md')), '', notes); return s && s.live.length ? s.live.map((l) => l.hash) : null; } catch { return null; }
}

/** The heading of design.md under which the fixes of the report's findings are written. */
export const AFTER_REPORT = '## After the database report';
/** The fields the launch line asks for, and the only thing the saved answer is checked for. */
export const FIELDS = Object.freeze(['POSITION', 'RECOMMENDATIONS', 'RISK', 'TRAPS', 'DISSENT', 'CONFIDENCE', 'DB SWEEP']);
// A field's label at the start of its line, with or without markdown around it; its answer is on that line or under it.
const LABEL = new RegExp(`^[\\s>*_\`#\\d.)-]*(${[...FIELDS, 'PLAN LINES', 'END NOTES', 'NOTES'].join('|')})[*_\`]*\\s*(?:\\([^)]*\\)\\s*)?(?::|—|$)(.*)$`, 'i');

const words = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
/** The places of places.md in the order of their numbers, each by what it names (name, file, function): its line numbers,
 *  mark and outcome are left out, since the search refreshes them and closing a place is no change of the plan. */
const placeKeys = (notes) => read(path.join(notes, 'places.md')).split(/\r?\n/)
  .map((l) => /^\s*P(\d+)(?:\s*\((?:new|gone|changed)\))?\s*·\s*(.*)$/.exec(l)).filter(Boolean)
  .map((m) => [Number(m[1]), m[2].replace(/\s*(?:·\s*lines\b|→).*$/, '').trim()]).sort((a, b) => a[0] - b[0]);
const placeNumbers = (notes) => placeKeys(notes).map(([n]) => n);
/** The id of the plan the seat reads, with the first `places` places of its list; '' while design.md holds no design. */
export function planId(notes, sizeRec, places = Infinity) {
  const lines = read(path.join(notes, 'design.md')).split(/\r?\n/).map((l) => l.trimEnd()), end = lines.indexOf(AFTER_REPORT);
  const design = (end < 0 ? lines : lines.slice(0, end)).join('\n').trim();
  if (!design) return '';
  const set = (v) => [...new Set(words(v))].sort();
  const pr = Number.isInteger(sizeRec.pr) && sizeRec.pr > 1 ? sizeRec.pr : 1; // a plan made before the split is PR 1's
  return crypto.createHash('sha256').update(JSON.stringify([design, set(sizeRec.files), set(sizeRec.names), pr, placeKeys(notes).slice(0, places)])).digest('hex').slice(0, 10);
}
/** The ids a report may name. Once the code has begun, the search adds the changed code's own places at the end of the list
 *  (places.mjs --add-changed; a place keeps its number): they are no new plan, so the id of the list before them counts too.
 *  2026-12-23 (last read of 1.6.5): every shorter list counted then, so a place the author added after the report asked for no
 *  new read. Only places the list itself marks as found by the changed code (places.mjs `found`) are left out, from the end. */
function planIds(notes, sizeRec, begun) {
  const ids = [planId(notes, sizeRec)];
  if (!begun) return ids;
  const found = new Set(((/^Found by the changed code: (.*)$/m.exec(read(path.join(notes, 'places.md'))) || [, ''])[1].match(/\d+/g) || []).map(Number));
  const numbers = placeNumbers(notes);
  for (let i = numbers.length - 1; i > 0 && found.has(numbers[i]); i--) ids.push(planId(notes, sizeRec, i));
  return ids;
}

// A line that starts another part of the report: a # heading, a line that is bold as a whole or ends with a colon (no list
// item), a label in capitals, a rule. `next`: the line under it (a line of = or - makes a heading of the one above).
const HEADING = /^[\s>]*(?:#|(?:[-+*]\s+)?(\*\*|__)(?:(?!\1).)*\1:?\s*$|[A-Z][A-Z ]+:|(?!\s*[-+*]\s).*:\s*$)/;
const RULE = /^\s*(?:=+|-{2,}|\*{3,}|_{3,})\s*$/;
const endsField = (line, next = '') => HEADING.test(line) || RULE.test(line) || RULE.test(next);
// The ruling the seat gives on the database (braintrust: "✓ cleared", "→ finding"), or none, nothing or clean as its answer.
// 2026-12-23 (last read of 1.6.5): a report cut off after "DB SWEEP: ✓" counted, and so did "the finding will follow". So the
// ruling is the sign with its word, as the launch line asks; none, nothing or clean is the whole answer ("needed", "found" or
// "to report" may follow, then a mark or the end); and a line that ends with a lone sign is a report cut off.
const CUT_OFF = /[✓→][\s*_`]*$/mu, SIGNED = /(?:✓[\s*_`]*cleared|→[\s*_`]*findings?)(?![\p{L}\p{N}])/iu;
const NOTHING = /^[^\p{L}\p{N}]*(?:none|nothing|clean)(?:\s+(?:needed|found|to\s+report))?[ \t]*(?:$|\r?\n|[^\p{L}\p{N}\s])/iu;
const ANSWERED = /[\p{L}\p{N}]/u, DB_RULING = { test: (said) => !CUT_OFF.test(said) && (SIGNED.test(said) || NOTHING.test(said)) };

/** The fields of FIELDS the report leaves out or leaves empty: a field's text is what stands after its label, or directly
 *  under it (a label written as a heading or in bold may have empty lines between), up to the next label or heading. */
function unanswered(text) {
  const lines = text.split(/\r?\n/), said = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = LABEL.exec(lines[i]);
    if (!m) continue;
    const own = [m[2]];
    let at = i + 1;
    if (!/[\p{L}\p{N}]/u.test(m[2]) && /^[\s>\d.)-]*(?:#|\*\*|__)/.test(lines[i])) while (at < lines.length && !lines[at].trim()) at++;
    for (; at < lines.length && !LABEL.test(lines[at]) && !endsField(lines[at], lines[at + 1]) && (lines[at].trim() || /[\p{L}\p{N}]/u.test(own.join(''))); at++) own.push(lines[at]);
    const field = m[1].toUpperCase();
    said.set(field, `${said.get(field) || ''}${own.join('\n')}`);
  }
  return FIELDS.filter((f) => !(f === 'DB SWEEP' ? DB_RULING : ANSWERED).test(said.get(f) || ''));
}

/** Why the saved report does not count for this plan (`hashes`: planLines, `plan`: planId, `ids`: planIds); '' when it does. */
export function reportWhy(notes, hashes, plan, ids = [plan]) {
  const text = read(path.join(notes, SEAT_REPORT));
  if (!text.trim()) return 'no report is saved yet';
  if (!hashes) return 'the ticket lines (lines.md) cannot be read, so the report cannot be matched to this plan';
  if (!plan) return 'the plan (design.md) holds no design, so the report cannot be matched to it';
  const said = PLAN_LINES.exec(text);
  if (!said) return 'the saved report has no PLAN LINES line, so it is not known which plan it read';
  const seen = said[1].match(/\b[0-9a-f]{10}\b/g) || [];
  if (hashes.some((h) => !seen.includes(h))) return 'the ticket lines changed after the saved report: it read another plan';
  if (!ids.some((id) => seen.includes(id))) return `the design, the planned files, the names or the places changed after the saved report: it read another plan (a fix of its own findings goes under "${AFTER_REPORT}" in design.md and asks no new read)`;
  const empty = unanswered(text);
  if (empty.length) return `the saved report has no answer for ${empty.join(', ')}: it is not the seat's whole answer`;
  return '';
}

/** The seat's one launch line for the task's engine (a Codex launch has its CODEX MODEL line after it). */
export function seatLaunch({ notes, repo, files = [], names = [], hashes, plan, env = process.env, engine = taskEngine(notes) }) {
  const at = (n) => slash(path.join(notes, n));
  const have = (list) => list.filter((n) => fs.existsSync(path.join(notes, n))).map(at);
  const scope = have(['scope.md', 'ticket.md']);
  const start = 'Seat: Database optimizer, before code.';
  const rest = `Your role guide is ${slash(GUIDE)}: read it first. No code is written yet: judge the planned query in ${at('design.md')} against the code of ${slash(repo)}. `
    + `SCOPE is the ticket: ${[...scope, at('lines.md')].join(', ')}; the places it touches: ${at('places.md')}.`
    + `${files.length ? ` Planned files: ${files.join(', ')}.` : ''}${names.length ? ` Names: ${names.join(', ')}.` : ''} `
    + 'Read-only: no edits, no builds, no tests; a read-only probe (EXPLAIN or SELECT on a local copy that already runs) is fine. '
    + `Your final message starts with this exact line: PLAN LINES: ${hashes.join(' ')} PLAN ${plan} — then these fields, each starting its own line as "FIELD:", none left empty (write none when there is nothing): ${FIELDS.join(', ')}; DB SWEEP rules on each point in words: "✓ cleared", "→ finding" or "? unchecked", or none; at most 300 words; each finding names its file and line, or the line of the plan.`;
  if (engine === 'codex') return codexLaunch(ROLES.expert.codex, start, rest, { env });
  const m = roleModel('expert', { env });
  return `LAUNCH: Agent ${ROLES.expert.agent}${m.fallback && m.model ? `, model ${m.model}` : ''} · prompt: ${start} ${rest}`;
}

/**
 * The seat's facts for the steps: null when this task has none, else { ok, why, launch, first }: `first` is what must be done
 * before a launch line can be given ('' when it is given).
 * `sizeRec`: the saved size record. One saved by an older version (no `dbSeat`) asks for the seat only while no code has
 * begun, so a task under way is never held by a step it never saw. `damaged`: a size record is there and holds no size.
 */
export function databaseSeat({ notes, repo, lane, sizeRec, damaged = false, begun, quick, env = process.env }) {
  if (!notes || lane !== 'medium' || quick) return null;
  if (damaged || (sizeRec && sizeRec.risk !== undefined && !Array.isArray(sizeRec.risk))) return { ok: false, damaged: true, why: 'the saved size record cannot be read, so it is not known whether the plan changes a database query: run the size step again, with --names; no code and no review before it', launch: '', first: '' };
  if (!sizeRec || !Array.isArray(sizeRec.risk) || !sizeRec.risk.includes(QUERY_SIGNAL)) return null;
  if (sizeRec.dbSeat !== true && begun) return null;
  const hashes = planLines(notes), plan = planId(notes, sizeRec), why = reportWhy(notes, hashes, plan, planIds(notes, sizeRec, begun));
  if (!why) return { ok: true, why: '', launch: '', first: '' };
  const first = !hashes ? 'lines.md must hold the ticket lines' : !plan ? 'design.md must hold the design' : '';
  return { ok: false, why, first, launch: first ? '' : seatLaunch({ notes, repo, files: words(sizeRec.files), names: words(sizeRec.names), hashes, plan, env }) };
}
