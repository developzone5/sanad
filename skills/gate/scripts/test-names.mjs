// test-names.mjs — how a declared test title is read against a test's names (2026-11-25, owner: one reading, used by
// the proof and by the break plan check). Moved here from red-proof.mjs unchanged: the proof matches tests as before.
//
// 2026-12-21 (owner, 1.6.5 item 8): "One reading of a test's name ... a table test named in mustFail by its template title or
// by a row's real title gets the same answer from `breaks.mjs add`, `red-proof.mjs --check-plan` and the proof's own
// judgement, before any run; one shared pattern." In a trial the page proof ran four times in five minutes and the session
// rewrote its `it.each` tests as plain tests to get through: a mustFail part written as a row's title ("count 11 picks
// tasksMany" for the test "[C10] count %i picks %s") was "names no test" before the run, and a part written as the
// template title would have been named before the run and "not seen failing" after it. Three readers had three patterns
// (this file `%[sdifjoc#]`, proof-select.mjs `%[sdifjoc#p$%]`, red-proof caughtTests its own). Now every reader takes the
// pattern and the three readings below:
//   - partNames(part, title): a mustFail part names a test when it is words of the title as written (the template text,
//     placeholders and all), or words of a title one of its rows prints: each placeholder filled with one whole value
//     (VALUE below), the part spanning at least one of them and holding some written letter or digit of the title next to it;
//   - titleMatches(title, own): a declared title is a failing test the runner printed when its whole name is the title,
//     each placeholder filled with one whole value;
//   - rowNamed(part, title, name): the printed name is the row the part names (Codex review of 1.6.5, A6).
// THE LIMITS that stay: the rows of a table are known only at run time, so a part that names a row no table has passes the
// check before the run, and the run says it was not seen failing. A test whose title is not written as text (a variable) is
// not declared, so its failure can still be taken for a row of a table whose title fits it.

// The parts of a title a runner fills in for each row of a table test (vitest and jest test.each / it.each / .for):
// printf %s %d %i %f %j %o %O %c %p %# %$ (%% is a written %), an object row's $name, $name.path or an array row's $0, and
// a template-literal title's ${...}. A title that holds one is filled in at run time.
export const PLACEHOLDER = /\$\{[^}]*\}?|%[sdifjoOcp#$%]|\$[$\p{ID_Continue}][\p{ID_Continue}.]*/u;
const HOLES = new RegExp(PLACEHOLDER.source, 'gu');

/** Whether a title is filled in at run time (it holds a placeholder). */
export const hasPlaceholder = (title) => PLACEHOLDER.test(String(title));

// The written text of a title between its placeholders (n placeholders: n + 1 pieces, `lits`) and each placeholder as
// written (`holes`, n of them); %% is a written %.
function pieces(title) {
  const text = String(title), lits = [''], holes = [];
  let last = 0;
  for (const m of text.matchAll(HOLES)) {
    lits[lits.length - 1] += text.slice(last, m.index);
    if (m[0] === '%%') lits[lits.length - 1] += '%'; else { lits.push(''); holes.push(m[0]); }
    last = m.index + m[0].length;
  }
  lits[lits.length - 1] += text.slice(last);
  return { lits, holes };
}

// 2026-12-21 (Codex review of 1.6.5, A6, A7, A13: one family, the simple safe rule): a placeholder stands for one whole
// value, the same before a run (partNames) and after it (titleMatches, rowNamed). Before, the check before the run wanted
// some text in every placeholder and the judgement after it took any text, so a real row title (`case []` of `case [%s]`)
// was refused before the run; and %i took words, so a failing `case backup` stood for the table `case %i`.
// What a runner prints there, read in the sources of vitest 2.1.9 and 3.2.7 (runner formatTitle, utils format), jest-each
// (table/array.ts) and node's util.format, lower case as every name here:
//   %i     parseInt: digits, an exponent form from 1e21 up, nan; a bigint ends with n;
//   %d %f  Number or parseFloat: the same, with a fraction, a small exponent form or infinity;
//   %# %$  the row's place: digits;
//   %c     nothing;
//   any other (%s %j %o %O %p $name ${...}): any text, the empty text too.
// A placeholder with no value for it, or one the runner does not know, is printed as written: that is always allowed.
const VALUE = {
  '%i': /^(?:-?(?:\d+n?|\d(?:\.\d+)?e\+\d+)|nan)$/,
  '%d': /^-?(?:\d+n?|\d+(?:\.\d+)?(?:e[+-]\d+)?|infinity|nan)$/,
  '%#': /^\d+$/,
  '%c': /^$/,
};
VALUE['%f'] = VALUE['%d'];
VALUE['%$'] = VALUE['%#'];
const VALUE_MAX = 40; // the longest number text tried: a double prints in 25 characters; a longer bigint is not matched

// A title in steps: one per written character, one per placeholder.
function stepsOf(title) {
  const { lits, holes } = pieces(title);
  return lits.flatMap((lit, k) => [...(k ? [{ hole: holes[k - 1] }] : []), ...lit.split('').map((char) => ({ char }))]);
}
const HOLE = 1, WORD = 2; // what a walk has passed: a placeholder, a written letter or digit of the title

// Walks a title's steps along a text, every way at once, so its time grows with steps x text and never explodes (a pattern
// with one `.*` per placeholder took seconds for 7 placeholders and a 60-letter name). `starts` holds, per step, the places
// in the text where a walk begins; the result holds, per step, each place reached before it, as place * 4 + what was passed.
function walk(steps, text, starts) {
  const reached = [];
  let now = new Set();
  for (let u = 0; ; u++) {
    for (const at of starts[u] || []) now.add(at * 4);
    reached.push(now);
    if (u === steps.length) return reached;
    now = now.size ? step(steps[u], text, now) : new Set();
  }
}
function step({ char, hole }, text, now) {
  const next = new Set();
  if (char !== undefined) {
    const passed = /[\p{L}\p{N}]/u.test(char) ? WORD : 0;
    for (const s of now) if (text[s >> 2] === char) next.add((((s >> 2) + 1) * 4) | (s & 3) | passed);
    return next;
  }
  const value = VALUE[hole];
  if (!value) {
    // Any text: every place from the first one on, for each kind of walk (what it has passed).
    const first = [];
    for (const s of now) first[s & 3] = Math.min(first[s & 3] ?? Infinity, s >> 2);
    first.forEach((at, passed) => { for (let k = at; k <= text.length; k++) next.add((k * 4) | passed | HOLE); });
    return next;
  }
  for (const s of now) {
    const at = s >> 2, passed = (s & 3) | HOLE;
    if (text.startsWith(hole, at)) next.add(((at + hole.length) * 4) | passed);
    for (let end = at; end <= Math.min(text.length, at + VALUE_MAX); end++) {
      if (value.test(text.slice(at, end))) next.add((end * 4) | passed);
    }
  }
  return next;
}
const holds = (places, at) => [0, 1, 2, 3].some((passed) => places.has(at * 4 + passed));
// Where a part may start and end in a title: in written text, or at the title's own start or end. Where a row's value ends is
// not known, so a part that stops inside one names nothing.
const startsAt = (steps, u) => u === 0 || (u < steps.length && steps[u].char !== undefined);
const endsAt = (steps, u) => u === steps.length || (u > 0 && steps[u - 1].char !== undefined);
// The steps after which part `p`, begun before one of the steps `from`, may end as words of a row's title: it spans a
// placeholder and holds a written letter or digit of the title, which makes it a name.
function partEnds(steps, p, from) {
  const reached = walk(steps, p, Object.fromEntries(from.map((u) => [u, [0]])));
  return reached.flatMap((places, u) => (endsAt(steps, u) && places.has(p.length * 4 + HOLE + WORD) ? [u] : []));
}

// A declared title against a failing test's own names; a title with placeholders (`${x}`, %s, $name)
// matches one whole value in their place (VALUE).
export function titleMatches(title, own) {
  const t = String(title).toLowerCase();
  if (own.has(t)) return true;
  if (!hasPlaceholder(t)) return false;
  const { lits } = pieces(t);
  if (lits.length === 1) return own.has(lits[0]);
  const near = [...own].filter((n) => n.startsWith(lits[0]) && n.endsWith(lits[lits.length - 1]));
  if (!near.length) return false;
  const steps = stepsOf(t);
  return near.some((n) => holds(walk(steps, n, [[0]])[steps.length], n.length));
}

/** Whether mustFail part `part` names a test with title `title` (case aside): words of the title, or of one row's title. */
export function partNames(part, title) {
  const p = String(part).toLowerCase(), t = String(title).toLowerCase();
  if (!p) return false;
  if (t.includes(p)) return true;
  if (!hasPlaceholder(t)) return false;
  const { lits } = pieces(t);
  if (lits.length === 1) return lits[0].includes(p);
  const steps = stepsOf(t);
  return partEnds(steps, p, [...steps.keys()].filter((u) => startsAt(steps, u))).length > 0;
}

// 2026-12-21 (Codex review of 1.6.5, A6): whether printed test name `name` is a row of table title `title` whose own title
// holds part `part` at a place partNames reads it: the part's ends fall in the title's written text, never inside a row's
// value. Before, any row whose name held the part's letters was taken: `case 1` named the failing row `case 10`.
export function rowNamed(part, title, name) {
  const p = String(part).toLowerCase(), t = String(title).toLowerCase(), n = String(name).toLowerCase();
  if (!p || !hasPlaceholder(t) || !titleMatches(t, new Set([n]))) return false;
  const steps = stepsOf(t);
  const before = walk(steps, n, [[0]]);
  for (let at = n.indexOf(p); at >= 0; at = n.indexOf(p, at + 1)) {
    const from = [...steps.keys()].filter((u) => startsAt(steps, u) && holds(before[u], at));
    const ends = from.length ? partEnds(steps, p, from) : [];
    if (ends.length && holds(walk(steps, n, Object.fromEntries(ends.map((u) => [u, [at + p.length]])))[steps.length], n.length)) return true;
  }
  return false;
}

/** Whether a part names a test with this title only as one row's title (not as words of the title as written). */
export const namesRowOnly = (part, title) => !String(title).toLowerCase().includes(String(part).toLowerCase()) && partNames(part, title);

/** Whether any mustFail part names test `own` (a declaredTests / testSpans item); a skipped test is never named. */
export function partsName(parts, own) {
  return Boolean(own) && !own.skipped && Array.isArray(own.titles) && own.titles.some(t => (parts || []).some(p => partNames(p, t)));
}
