#!/usr/bin/env node
// siblings.mjs — a second look for places the places list misses, by another agent, before any code.
//
// 2026-11-14: rule 1 (places.mjs) lists every place that uses the names the AUTHOR chose. A fix for "focus does
// not move to the field with the error after a failed save" listed three chip groups; three sibling fields with
// the same defect (date pickers, a student list, a rich-text description) were found only at the final review,
// which cost a full fix round. Here another agent reads the ticket lines, the check lines and the places, and
// names the other places with the same rule or defect; each one needs an outcome before review
// (pre-review.mjs --siblings).
// 2026-11-15 (role-sync task): the agent named 7 places with other problems, outside the ticket's goal, and the
// author spent time sorting them out. A sibling now carries the ticket's own rule; any other finding is an
// `OUTSIDE PR:` line, kept apart for the user's end list, with no outcome needed.
// 2026-11-16 (PR #784, user: "we should find the best way for any task and if there is simller one we done before"):
// the places search finds code that uses the same NAMES; nobody asked how the repo already does the same KIND of
// job, so a hand-made inline call was built where the repo already had an outbox table and a worker for exactly that.
// The same agent now also names that work (`SAME JOB:` lines, or `SAME JOB: none`); each one needs `reuse` or
// `not: <reason>` before review, and a report with no same-job answer is refused.
//
// 2026-11-20 (timed medium task, twice): the second look listed three same-job designs; the author closed the best one
// (J2, one unpaged read) "not: …" and built another. Three of four reviewers then asked for J2 and the review found 3
// bugs that J2 avoids. A BEST DESIGN pick with an owner-words lock followed; 2026-11-22 (owner, after a timed test in
// which the locked pick made the fix narrower than a plain session's) it is gone. Promise now: the second look gives
// hints and never picks the design; the author designs, closes each J line `reuse` or `not: <why>`, and the reviewer
// sees each reason. When the brief carries the author's design (<notes>/design.md), the second look checks it for gaps.
//   node siblings.mjs --brief --notes <dir> --repo <repo>
//       Writes <notes>/siblings-brief.md from <notes>/lines.md (ticket lines), <notes>/check.md (check lines)
//       and <notes>/places.md (the places, from places.mjs), with fixed instructions, and prints the one launch
//       line for the Agent tool (second-look, a read-only planning seat; never a reviewer prompt, which
//       the hooks would count as a finished review). Its prompt names the brief only.
//   node siblings.mjs --record <report file> --notes <dir>
//       Reads the agent's report: its `SIBLING: <file>:<line> · <what> — <why>` lines, or `SIBLINGS: none`,
//       and its `OUTSIDE PR: <file>:<line> — <what>` lines (kept under their own heading, for the user's end list).
//       Writes <notes>/siblings.md: one line per sibling, `S<n> · <file>:<line> · <what> — <why> → `, open. A
//       SIBLING line in another shape is kept as written, never dropped. Recorded again: every S line keeps its
//       number and outcome, a sibling not on it yet gets the next number. A report with neither kind of line
//       is refused: the check did not run. Its `SAME JOB: <file>:<line> · <what> — <how>` lines become
//       `J<n> · … → ` lines under their own heading (or `SAME JOB: none`); a report with neither is refused too.
//   node siblings.mjs --check <siblings.md> [--places <places.md>]
//       Every S line needs `P<n>` (the sibling is a place now: its name added with places.mjs --names; with
//       --places, P<n> is on that list, not gone and, when the S line names a file, a place in that file: with
//       several P numbers, at least one of them) or `none: <reason>` (at least 12 characters). Every J line
//       needs `reuse` (the design follows that pattern) or `not: <reason>` (at least 12 characters), and a list
//       with no J line and no `SAME JOB: none` is open. Prints `OPEN: S<n>|J<n> · …` per open line and
//       `SIBLINGS: <k> found, <m> open` plus `SAME JOB: <j> found, <o> open`.
// 2026-11-18 (audit of the release): a P<n> closes a sibling only when it is the place of the function that holds the
// sibling's line (or carries the function name the line gives), in the file the line names: the first `<file>:<line>`
// anywhere in the line; a line with none is open until `none: <reason>`. --record reads a sibling line in any case,
// with bold marks or a number, and refuses a line that starts with SIBLING and is not one. "none" may be followed by
// more words ("SIBLINGS: none (searched …)", "SAME JOB: none - …"); "SIBLING: none" reads as "SIBLINGS: none".
// --record stores `Sources: <hash>` of the ticket lines and check lines (and refuses when they changed after the
// brief); --check with --lines <lines.md> --check-lines <check.md> fails when they differ from that hash.
// 2026-11-19 (one added check line forced a second full run, 3.5 minutes; 13 outcomes were typed through a hand-made
// script): each ticket line keeps its own short hash (`Lines:`), so the list is stale only when a ticket line that is
// not dropped today is not among the recorded ones. A dropped line, a removed line and a new order are no change.
// A check line added or edited after the second look (2026-11-20) prints `NOTE: C<n> added after the second look` and
// is given to the review brief (lateCheckLines), --brief needs no check.md, and --check reads the ticket lines alone.
// 2026-12-12 (owner, PR 2 item 8, D8): the switch that turned this off (`sanad.lateCheckLines false`) is retired and no
// longer read: the second look never waits for the check lines.
//   node siblings.mjs --close <siblings.md> --set "S1,S3=none: <reason>" --set "J2,J4=reuse" [--places <places.md>]
//       Writes many outcomes at once, by the rules of --check. One refused outcome and nothing is written (exit 1).
//       places.md beside the list is read when --places is not given.
// Exit 0: written, or no open line. 1: an open line. 2: usage error, a missing file, a report with no answer.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readLines, droppedOf, checkRows, bindSetAside, splitOfLines } from './check-ticket-lines.mjs';
import crypto from 'node:crypto';
import { parsePlaces, placeLine, declarations, readLabel } from './places.mjs';
import { isMain } from './is-main.mjs';
import { roleModel, taskEngine, codexLaunch, ROLES } from './models.mjs';
import { planLook, bigLook, planRecord, recordLook, SIGNALS } from './size-check.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `siblings.mjs — a second look for places the places list misses, by another agent, before any code.
Usage: node siblings.mjs --brief --notes <dir> --repo <repo>      writes the brief, prints the agent's launch line
       node siblings.mjs --record <report file> --notes <dir>     reads the agent's report into <notes>/siblings.md
       node siblings.mjs --check <siblings.md> [--places <places.md>] [--lines <lines.md> --check-lines <check.md>]
       node siblings.mjs --close <siblings.md> --set "S1,S3=none: <reason>" --set "J2,J4=reuse" [--places <places.md>]
Each S line needs P<n> or none: <reason>; each J line needs reuse or not: <reason> (12 characters at least).
Exit 0: written, or no open line. 1: an open line. 2: usage error, a missing file, a report with no answer.
Example: node {script} --brief --notes /work/notes/shop-142 --repo /work/shop`);

const here = path.dirname(fileURLToPath(import.meta.url));
const MIN_REASON = 12;
export const BRIEF = 'siblings-brief.md';
export const LIST = 'siblings.md';
export const REPORT = 'siblings-report.md';
export const INSTRUCTIONS = "Before any code. Read the ticket lines and the check lines first: they are the goal. Then the places, and the code at each place and around it. Name every OTHER place where the ticket's own rule or defect applies and that is not on the list: another field, another screen or role, another entry point (create, edit, publish, import, a job), an API field, an export. A place that shows the ticket's own fault (the same wrong word, value or rule) is a SIBLING even when the ticket lines name another screen: it is fixed in this task, never in a separate PR. Only a place with a different problem is no sibling: write it as 'OUTSIDE PR: <file>:<line> — <what>', and the user decides it at the end. Then, separately: how does this repo already do the same KIND of job the ticket needs? Search by what the code does, not by the names above (for example 'send a change to another system after a save' → an outbox table and the worker that sends it; 'a list with filters' → the screen that already pages and filters). Name each one as 'SAME JOB: <file>:<line> · <what> — <how it does the job>', at most three, the nearest to this job first, or write the single line 'SAME JOB: none' after searching. These are hints: the author designs the change, and you do not choose the design. When the brief carries the author's design, check it for gaps and missed places: each one is a SIBLING line. Answer only with lines 'SIBLING: <file>:<line> · <function or field> — <why it is the ticket's rule>', 'OUTSIDE PR:' lines and 'SAME JOB:' lines, or 'SIBLINGS: none' and 'SAME JOB: none', plus the one 'DESIGN:' line when the brief holds the author's design. Do not edit.";
// A planning seat, never a review (2026-11-14): a prompt that starts "You are the independent reviewer" is
// counted by the stop and push hooks as a finished review, so this check, run before any code, could have
// stood in for the real review of the code written after it.
export const PROMPT_START = 'Seat: Sibling check, before code.';
export const LOOK_HEADING = '## Risk in the code the change reads (LOOK) — questions';
export const LOOK_INTRO = 'The size check found these big risks in the body of a function the change names, not in a line it changes: they do not set the size. The size check before the review counts each one that a changed line holds.';

// The plan's LOOK lines for the brief ({ key: ['<repo path>:Function'] }): the ones the plan's size record saved (the current
// split PR's own record), and, read apart, the named functions of the places list in its files. {} when none, or when they
// cannot be read.
// 2026-12-21 (Codex review of 1.6.5, finding 9): the two were read in one search, so a caller's file whose path sizes
// access (an Auth/ folder) removed the planned function's access question; and only size.json was read on a split task.
export function lookOf({ notes, repo, list }) {
  const out = {};
  // 2026-12-21 (owner, 1.6.5 item 4, corrected): only a big signal (access, money, concurrency, files or URLs, schema) is asked.
  const join = (look) => { for (const [k, w] of Object.entries(bigLook(look))) out[k] = [...new Set([...(out[k] || []), ...w])]; };
  const search = (files, names) => { try { join(planLook({ repo, files, names })); } catch { /* not read */ } };
  let pr = 0;
  try { const s = splitOfLines(path.join(notes, 'lines.md')); pr = s && !s.restored && Number.isInteger(s.current) ? s.current : 0; } catch { pr = 0; }
  const rec = planRecord(notes, pr), saved = recordLook(rec);
  // A record that does not say (made before 1.6.5): the code is still as planned here, so its functions are read now.
  if (saved.known) join(saved.look); else search(rec.files, rec.names);
  const names = new Set(), files = new Set();
  for (const n of list.names) if (!String(n).startsWith('data:')) { names.add(n); names.add(String(n).split('.').pop()); }
  for (const p of list.places) if (p.mark !== 'gone' && p.file) files.add(slash(p.file));
  search([...files], [...names]);
  return out;
}

class UsageError extends Error {}
const usage = (message) => new UsageError(message);
const slash = (p) => String(p).replace(/\\/g, '/');
// One shell word for Git Bash, as steps.mjs q (2026-12-09, owner: "every path in a printed command is quoted").
const word = (p) => { const v = slash(p); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`; };

function toplevel(dir) {
  try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
}

// A report saved from PowerShell 5.1 can be UTF-16 or start with a byte order mark (2026-11-14): both read as
// plain text, or no SIBLING line would be found in it.
export function readText(file) {
  const buf = fs.readFileSync(file);
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  const text = buf.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// One source file of the notes folder, or a usage error that names the step that makes it.
function source(notes, name, makes) {
  const file = path.join(notes, name);
  if (!fs.existsSync(file)) throw usage(`no ${name} in ${notes}: ${makes}`);
  return readText(file);
}

// The ticket lines by position: { n, text, dropped }. `text` is the line without its number and without the
// dropped mark, so a drop changes no line's words.
// 2026-12-15 (owner, 1.5.0 item 8): a line split.mjs set aside for another PR of a split task is no part of this PR's goal
// either (`dropped` true), and `setAside` ({ pr, prs }) tells it from a drop by the user.
// 2026-12-16 (Codex review PR 113, F30): with `notes` (the notes folder of the lines file) a set-aside mark counts only when
// the saved split holds it (check-ticket-lines.mjs bindSetAside); any other mark is a live line. A bad split.json throws,
// never read as "no split". No `notes`: the marks as written, as before.
export function ticketRows(linesText, notes) {
  const rows = readLines(linesText);
  return (notes === undefined ? rows : bindSetAside(rows, splitOfLines(path.join(notes, 'lines.md')))).map((l, i) => {
    const d = droppedOf(l);
    return { n: i + 1, text: d ? d.text : l.replace(/^T\d+:\s*/i, ''), dropped: Boolean(d), leftOut: (d && d.leftOut) || '', setAside: d && d.setAside ? d.setAside : null };
  });
}

// `ticket`: the lines as strings (T1 first), or { n, text } rows that keep their own number.
// `aside` (2026-12-15, owner, 1.5.0 item 8): [{ n, pr, prs }], the lines set aside for other PRs of a split task.
// `leftOut` (2026-12-20, 1.6.4 item 5): the numbers of the heading, story, problem and background lines Sanad left out itself.
// `look` (2026-12-21, owner, 1.6.5 item 4): the plan's LOOK lines ({ key: ['<repo path>:Function'] }, lookOf).
export function buildBrief({ repo, ticket, checks, list, dropped = [], design = '', aside = [], leftOut = [], look = {} }) {
  const order = (p) => list.names.indexOf(p.name) * 1e6 + p.n;
  const live = list.places.filter((p) => p.mark !== 'gone').sort((a, b) => order(a) - order(b));
  const looks = Object.entries(bigLook(look));
  return [
    '# Sibling check — before code', '',
    `Repo: ${slash(repo)}`,
    `Names the author searched (whole words): ${list.names.join(', ')}`, '',
    '## What to do', '',
    INSTRUCTIONS, '',
    // 2026-11-25 (owner, test 4): the Settings badges and the view-as strip showed the same role value by another path,
    // and the review found them two rounds later. One direct question, asked every time.
    '## Where else is this value read or shown?', '',
    `Answer it directly: where else is the value this change touches${list.names.some((x) => x.startsWith('data:')) ? ` (${list.names.filter((x) => x.startsWith('data:')).map((x) => x.slice(5)).join(', ')})` : ''} read or shown, by another path than the names above: another screen, a badge, a strip, a list, an export, a second word list for the same value? Each such place not on the list is a SIBLING line.`, '',
    // 2026-12-21 (owner, 1.6.5 item 4): "The LOOK lines go into the second look's brief as questions." A risk found only in
    // the body of a function the change names does not size the plan; the second look asks whether the change reaches it.
    ...(looks.length ? [LOOK_HEADING, '', LOOK_INTRO, '',
      ...looks.map(([k, w]) => `- LOOK: ${SIGNALS[k].label} in ${w.join(', ')} — does this ticket need to change that part, or does its rule reach it? If yes, write a SIBLING line for that place.`), ''] : []),
    '`<file>` is relative to the repo above.', '',
    '## Ticket lines', '',
    ...ticket.map((t, i) => (typeof t === 'string' ? `- T${i + 1}. ${t}` : `- T${t.n}. ${t.text}`)),
    ...(dropped.length ? [`(${dropped.map((n) => 'T' + n).join(', ')} dropped by the user: no part of the goal)`] : []),
    ...(leftOut.length ? [`(${leftOut.map((n) => 'T' + n).join(', ')} left out on their own: a heading, story, problem or background line, not the user's decision; say so when one of them asks for work)`] : []),
    ...(aside.length ? [`(${aside.map((a) => `T${a.n} (PR ${a.pr} of ${a.prs})`).join(', ')} set aside for other PRs of this split task: no part of this PR's goal)`] : []), '',
    '## Check lines', '',
    // 2026-12-16 (Codex review PR 113, family 25): `checks` as strings (C1 first) or { n, text } rows that keep their own
    // number; a line set aside for another PR is not passed, and the others keep their numbers.
    ...(checks.length ? checks.map((c, i) => (typeof c === 'string' ? `- C${i + 1}. ${c}` : `- C${c.n}. ${c.text}`)) : ['- none yet: the check lines are written after this look']), '',
    '## Places already on the list (places.mjs)', '',
    ...(live.length ? live.map((p) => '- ' + placeLine(p)) : ['- none: no product file uses these names']), '',
    // 2026-11-22: the author's own design, when written, is what the second look checks for gaps; it never picks one.
    // Indented as a block, so a "- T1." or "- C1." line of the design is never read back as a ticket or check line.
    // 2026-11-28 (owner, batch c task 4): the second look judges it before any code, in one DESIGN line.
    ...(String(design).trim() ? [DESIGN_SECTION, '',
      'Judge this design against the ticket lines and the places, before any code, in one line: `DESIGN: agree — <why>`, or, when the project already does the same kind of job in a better way, `DESIGN: better — <file>:<line> · <that way> — <why it is better here>`. Check it for gaps and missed places too. Your answer always holds this DESIGN line: an answer without it is refused.', '',
      ...String(design).trim().split(/\r?\n/).map((l) => '    ' + l), ''] : []),
  ].join('\n');
}

// 2026-12-12 (owner, PR 3 item 2, D4): when Opus is not in the account the second look runs on its fallback family, and the
// line names it for the Agent tool's model (`, model <alias>`); the agent type keeps its effort. No hook reads this line.
// 2026-12-13 (Codex re-check r2, PR 111 F3): a Codex task (its engine read from the brief's notes folder) gets the Codex
// launch of the role's expert (sanad-expert) on the newest model of its tier at xhigh, with one CODEX MODEL line, never a
// Claude Agent line.
export const CODEX_SHAPE = 'As the second look (a prompt that starts "Seat: Sibling check"), follow the role\'s rules, but not its report contract: no POSITION, RECOMMENDATIONS or other braintrust report fields and no word count; answer only in the second-look lines above, as the brief asks.';
export function launchLine(brief, { env = process.env, engine = taskEngine(path.dirname(String(brief))) } = {}) {
  const rest = `Read and follow only the brief at ${slash(brief)}. ` +
    'Do not open any other file in that folder. Read-only: no builds, no tests, no edits. Your final message is only the SIBLING, OUTSIDE PR and SAME JOB lines (or SIBLINGS: none and SAME JOB: none), and the DESIGN line when the brief holds the author\'s design.';
  // 2026-12-13 (Codex re-check r2, PR 111 F6): the Codex role (sanad-expert) asks for the braintrust report (POSITION,
  // RECOMMENDATIONS, …), which parseReport refuses, so its second look came back unreadable. As the note check has its own
  // line in that role, the second look gets its exception here: the role's other rules hold, its report shape does not.
  if (engine === 'codex') return codexLaunch(ROLES.secondLook.codex, PROMPT_START, `${rest} ${CODEX_SHAPE}`, { env });
  const m = roleModel('secondLook', { env });
  return `LAUNCH: Agent sanad:second-look${m.fallback && m.model ? `, model ${m.model}` : ''} · prompt: ${PROMPT_START} ${rest}`;
}

// 2026-11-28 (owner, batch c notes 24 and 25): the design judgement is asked on Small and Medium, always, and never on
// Big (Big keeps its two designers and the boss). The size is the one given (--size), else the one the size check saved
// in the notes folder (the larger of size.json and size.txt, as sanad.mjs reads them); '' when none is known yet.
const SIZE_ORDER = ['tiny', 'small', 'medium', 'big'];
export function taskSize(notes, given = '') {
  const g = String(given || '').trim().toLowerCase();
  if (SIZE_ORDER.includes(g)) return g;
  // 2026-12-16 (Codex recheck PR 113, family 24, round 2): on a split task only PR k's own record (size-pr<k>.json, pr k)
  // counts; missing, unreadable, of another PR or a bad split: '' (no size known, the safe side).
  let saved = '', typed = '', pr = 0;
  try { const s = splitOfLines(path.join(notes, 'lines.md')); pr = s && !s.restored && Number.isInteger(s.current) ? s.current : 0; } catch { return ''; }
  // Round 2 recheck: a saved size that is not text is no size; on a split task size.txt (one file for every PR) is not read.
  try { const rec = JSON.parse(readText(path.join(notes, pr ? `size-pr${pr}.json` : 'size.json'))); saved = (!pr || rec.pr === pr) && typeof rec.saved === 'string' ? rec.saved.trim().toLowerCase() : ''; } catch { /* none */ }
  if (pr) return SIZE_ORDER.includes(saved) ? saved : '';
  try { typed = readText(path.join(notes, 'size.txt')).trim().split(/\s+/)[0].toLowerCase(); } catch { /* none */ }
  const known = [saved, typed].filter((s) => SIZE_ORDER.includes(s));
  return known.sort((a, b) => SIZE_ORDER.indexOf(b) - SIZE_ORDER.indexOf(a))[0] || '';
}
// 2026-12-07 (bench 10, problem 1: on a Small task the builder made breaks.json, then pre-review asked for a break per
// "nothing happens" check, ~8 minutes lost): a Small or text task has no break plan (steps.mjs breakPlan). The size is
// the one the notes folder saved (taskSize above); no saved size keeps today's behavior. Medium and Big are never refused
// here: Medium's break plan hangs on a risk signal the size check reads, which pre-review and the proof judge. Here, not in
// breaks.mjs, so pre-review reads it without loading a print-only tool.
export const NO_BREAK_SIZES = ['tiny', 'small'];
export const SMALL_ADVICE = 'a Small task has no break plan. Prove each new test with one run: red-proof.mjs --old <base> --files <fix files> --strict-tests --then-green (no --breaks); assert the exact text that is shown in place of each "nothing happens" check.';
/** True when `folder` (the break list's folder, the notes folder) saved a size that has no break plan. */
export function noBreakPlan(folder) {
  try { return NO_BREAK_SIZES.includes(taskSize(folder)); } catch { return false; }
}
// true: asked and required; false: never asked; null: the size is not known (the design is asked when design.md exists).
export const designAsked = (size) => (size === 'small' || size === 'medium' ? true : size === 'big' || size === 'tiny' ? false : null);
// The brief's design section heading: --record reads it to know the DESIGN line is required.
export const DESIGN_SECTION = "## The author's design (design.md) — judge it before any code";

export function writeBrief({ notes, repo, size = '' }) {
  const top = toplevel(repo);
  if (!top) throw usage('not inside a git repository: ' + repo);
  // lines.md is numbered "T1. text"; readLines turns that into "T1: text", and the number is written here again.
  const ticket = ticketRows(source(notes, 'lines.md', 'make it with lines.mjs --from <ticket text> --out <notes>/lines.md'), notes);
  if (!ticket.length) throw usage(`lines.md in ${notes} has no ticket line`);
  const live = ticket.filter((t) => !t.dropped);
  if (!live.length) throw usage(`every ticket line of lines.md in ${notes} is dropped: there is no rule to search for`);
  // The second look starts right after the places list, before the check lines exist (PR 2 item 8: no switch waits).
  const early = !fs.existsSync(path.join(notes, 'check.md'));
  // 2026-12-16 (Codex review PR 113, family 25): the check lines by their fixed numbers; a line set aside for another PR is
  // no check line of this PR and is not given to the second look.
  const rows = early ? [] : checkRows(source(notes, 'check.md', 'write the check lines with lines.mjs --seed-check'), splitOfLines(path.join(notes, 'lines.md')));
  const checks = rows.filter((c) => !c.aside), checkAside = rows.filter((c) => c.aside).map((c) => c.n);
  if (!checks.length && !early) throw usage(rows.length ? `every check line of check.md in ${notes} is set aside for another PR: this PR has no check line` : `check.md in ${notes} has no check line`);
  const list = parsePlaces(source(notes, 'places.md', 'make it with places.mjs --repo <repo> --names <names> --out <notes>/places.md'));
  if (!list) throw usage(`places.md in ${notes} is not a places list (no Repo: and Names: header): make it with places.mjs`);
  const brief = path.join(notes, BRIEF);
  // 2026-12-15 (owner, 1.5.0 item 8): the user's drops and the lines set aside for other PRs are named apart.
  const dropped = ticket.filter((t) => t.dropped && !t.setAside && !t.leftOut).map((t) => t.n);
  const leftOut = ticket.filter((t) => t.leftOut).map((t) => t.n);
  const aside = ticket.filter((t) => t.setAside).map((t) => ({ n: t.n, ...t.setAside }));
  const designFile = path.join(notes, 'design.md');
  const sized = taskSize(notes, size);
  const asked = designAsked(sized);
  const written = fs.existsSync(designFile) ? readText(designFile) : '';
  if (asked === true && !String(written).trim()) throw usage(`a ${sized} task's second look judges the design: write ${slash(designFile)} first (the design in three lines, then NOT: <one way you turned down> — <why>) and run --brief again`);
  const design = asked === false ? '' : written;
  const look = lookOf({ notes, repo: top, list });
  fs.writeFileSync(brief, buildBrief({ repo: top, ticket: live, checks, list, dropped, design, aside, leftOut, look }));
  return { brief, ticket, checks, checkAside, dropped, aside, design: Boolean(String(design).trim()), size: sized, asked, places: list.places.filter((p) => p.mark !== 'gone').length, look };
}

// A report line without list marks, quotes or bold: "- `SIBLING: …`" and "**SIBLINGS: none**" read plainly.
// 2026-11-18 (repair round): a heading mark ("### SIBLING: …", "#### 2. SIBLING: …"), a table bar ("| SIBLING: … |"), a
// bracket ("[SIBLING] …", "(SIBLING) …"), an arrow ("➜ SIBLING: …") and strike marks ("~~SIBLING~~: …") before or
// after the line are no part of it: the line was dropped with no word. They are stripped here.
const LEAD = /^(?:[#|>➜➔→»~*•[(]+|-\s|\d+[.)]\s+)\s*/;
const bare = (line) => {
  let s = line.trim();
  for (let k = 0; k < 4; k++) { const n = s.replace(LEAD, ''); if (n === s) break; s = n; }
  return s.replace(/^[`*_>"\s]+|[`*_"|\s]+$/g, '').replace(/^(SIBLINGS?:)[*_]+\s*/, '$1 ').trim();
};
// 2026-11-18 (audit): an honest answer with a few words after "none" ("SIBLINGS: none (searched the three other date
// fields)", "SAME JOB: none - no outbox does this") was refused or became an open line "none - …". "none" may be
// followed by a space, a comma, a bracket, a dash or a full stop; "none.ts:3" is a file, "nonexistent" is a word.
// "SIBLING: none" reads as "SIBLINGS: none".
const AFTER_NONE = '(?=$|[\\s,;(—–-]|\\.(?:\\s|$))';
const NONE = new RegExp('^SIBLINGS?\\s*:\\s*none' + AFTER_NONE, 'i');
const OUTSIDE = /^OUTSIDE PR:\s*(.*)$/i;
const JOB_NONE = new RegExp('^SAME JOB\\s*:\\s*none' + AFTER_NONE, 'i');
// 2026-11-18 (audit): a sibling line in any case, with bold marks or a number ("**SIBLING**: …", "Sibling: …",
// "SIBLING 4: …"). A line that starts with that word and is not one is a usage error, never skipped.
const SIBLING_LINE = /^SIBLINGS?(?:\s*\d+)?\s*[*_`~]*\s*:[*_`~]*\s*(.*)$/i;
// "[SIBLING] <file>:<line> · …" and "(SIBLING) …": the closing bracket stands where the colon would.
const SIBLING_BRACKETED = /^SIBLINGS?\s*[\])]\s*:?\s*(.*)$/i;
const SIBLING_WORD = /^SIBLINGS?\b/i;
const JOB = /^SAME JOB:\s*(.*)$/i;
// 2026-11-28 (owner, batch c task 4; run 3: the root-cause question came after two rounds of patches): on Small and
// Medium the builder writes the design before any code (design.md: the design in three lines, then one way turned
// down), and the second look judges it in one line: `DESIGN: agree — <why>` or `DESIGN: better — <file>:<line> ·
// <the way this project already does this kind of job> — <why>`. The line is kept as D1 in siblings.md; the builder
// answers it `follow` or `not: <why>`, and shows that line to the owner. No guard and no check reads it.
const DESIGN = /^DESIGN\s*:\s*(.*)$/i;
export const DESIGN_HEADING = "## The second look's view of the design — write `follow` or `not: <why>` after →, and show that line to the owner";
export const designLine = (r) => `D${r.n} · ${r.body} → ${r.outcome}`;
// 2026-11-22 (owner): the second look gives hints, never the design. A BEST DESIGN line of an older report or list
// (bold or code marks around it too) is passed over.
const BEST_LINE = /^[*_`]*BEST DESIGN\b/i;
// "<file>:<line> · <function or field> — <why>"; a line range (12-20) counts as a line.
const SHAPED = /^(.+?):(\d+(?:[-–]\d+)?) · (.+?) — (.+)$/;
// A report line's body: the agent's own arrows become "->" (the first → on a list line starts its outcome), and
// the instruction quoted back, with its placeholders, is no line at all.
const body = (s) => { const b = s.replace(/→/g, '->').trim(); return b && !/<file>/.test(b) ? b : ''; };
const shape = (b) => { const s = SHAPED.exec(b); return s ? `${s[1].trim()}:${s[2]} · ${s[3].trim()} — ${s[4].trim()}` : b; };

// The agent's answer: { siblings, none, outside, jobs, jobNone } (the text of each S, OUTSIDE PR and SAME JOB line),
// or null when it has no sibling answer of any kind.
export function parseReport(text) {
  const siblings = [], outside = [], jobs = [], design = [];
  let none = false, jobNone = false, best = null;
  for (const row of String(text).split(/\r?\n/)) {
    const l = bare(row);
    if (BEST_LINE.test(l)) continue;
    const d = DESIGN.exec(l);
    if (d) { const b = body(d[1]); if (b && !design.includes(b)) design.push(b); continue; }
    if (NONE.test(l)) { none = true; continue; }
    if (JOB_NONE.test(l)) { jobNone = true; continue; }
    const o = OUTSIDE.exec(l);
    if (o) { const b = body(o[1]); if (b && !outside.includes(b)) outside.push(b); continue; }
    const j = JOB.exec(l);
    if (j) { const b = body(j[1]); if (b && !jobs.includes(shape(b))) jobs.push(shape(b)); continue; }
    const m = SIBLING_LINE.exec(l) || SIBLING_BRACKETED.exec(l);
    if (!m || !m[1].trim()) {
      // A line that holds the word SIBLING and a <file>:<line> but starts with other words ("Possible SIBLING: …",
      // "Second sibling: …") is refused, never dropped (2026-11-18).
      if (SIBLING_WORD.test(l) || (/\bSIBLINGS?\b/i.test(l) && siblingSpot(l))) throw usage(`a report line starts with SIBLING but is not "SIBLING: <file>:<line> · <what> — <why>" (nor "SIBLINGS: none"): "${l.slice(0, 100)}". Rewrite it in that shape and record again.`);
      continue;
    }
    const b = body(m[1]);
    if (b && !siblings.includes(shape(b))) siblings.push(shape(b));
  }
  return siblings.length || none || outside.length ? { siblings, none: !siblings.length, outside, jobs, jobNone: jobNone && !jobs.length, best, design } : null;
}

// "S3 · <text> → <outcome>" and "J2 · <text> → <outcome>"; a line whose arrow was deleted reads with no outcome
// (open), never dropped.
export function parseSiblings(text) {
  const rows = [], jobs = [], design = [];
  let none = false, jobNone = false, sources = '', holds = {}, outsideHolds = {}, lineHashes = null, checkHashes = null, best = null, recorded = '';
  const hashes = (s) => s.split(/\s+/).filter((h) => /^[0-9a-f]+$/.test(h));
  for (const line of String(text).split(/\r?\n/)) {
    const hold = /^Holds: (\{.*\})\s*$/.exec(line);
    if (hold) { try { holds = JSON.parse(hold[1]); } catch { /* an unreadable line holds nothing */ } continue; }
    const oHold = /^Outside holds: (\{.*\})\s*$/.exec(line);
    if (oHold) { try { outsideHolds = JSON.parse(oHold[1]); } catch { /* an unreadable line holds nothing */ } continue; }
    const src = /^Sources: ([0-9a-f]+)\s*$/.exec(line);
    if (src) { sources = src[1]; continue; }
    // One short hash per ticket line and per check line the second look read; null on a list of an earlier release.
    const lh = /^Lines: (.*)$/.exec(line);
    if (lh) { if (!lineHashes) lineHashes = hashes(lh[1]); continue; }
    const ch = /^Checks: (.*)$/.exec(line);
    if (ch) { if (!checkHashes) checkHashes = hashes(ch[1]); continue; }
    if (NONE.test(line.trim())) { none = true; continue; }
    if (JOB_NONE.test(line.trim())) { jobNone = true; continue; }
    const rec = /^Recorded: (.*)$/.exec(line);
    if (rec) { recorded = rec[1].trim(); continue; }
    if (BEST_LINE.test(line.trim())) continue;
    const m = /^([SJD])(\d+) · (.*)$/.exec(line);
    if (!m) continue;
    const arrow = m[3].indexOf('→');
    (m[1] === 'S' ? rows : m[1] === 'J' ? jobs : design).push({ n: Number(m[2]), body: (arrow < 0 ? m[3] : m[3].slice(0, arrow)).trim(), outcome: arrow < 0 ? '' : m[3].slice(arrow + 1).trim() });
  }
  for (const r of rows) if (holds && typeof holds[r.n] === 'string') r.holds = holds[r.n];
  return { rows, none, jobs, jobNone: jobNone && !jobs.length, sources, lineHashes, checkHashes, best, recorded, design, outsideHolds: outsideHolds && typeof outsideHolds === 'object' ? outsideHolds : {} };
}

// One line's short hash: its words, with runs of spaces as one space.
export const lineHash = (text) => crypto.createHash('sha256').update(String(text).replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 10);

// The check lines of `checkText` the second look never read: added or edited after it. [{ n, text }], C1 first.
// `list`: the text of siblings.md, or the list as parseSiblings reads it. A list of an earlier release (no
// `Checks:` line) has none: any change makes that list stale as a whole.
// 2026-12-16 (Codex review PR 113, family 25): a check line set aside for another PR keeps its number and is never one of
// them; a line's words are read without the set-aside mark, so marking or restoring it changes nothing here.
// Round 2: `split`, the saved split of the notes folder (readSplit); none: no line is set aside.
export function lateCheckLines(list, checkText, split) {
  const l = typeof list === 'string' ? parseSiblings(list) : list;
  if (!l || !l.checkHashes) return [];
  return checkRows(checkText, split).filter((c) => !c.aside).map((c) => ({ n: c.n, text: c.text })).filter((c) => !l.checkHashes.includes(lineHash(c.text)));
}

// 2026-11-18 (audit): the list stayed valid after the ticket lines and the check lines changed, so a line added
// later was never searched for siblings or same-job work. --record stores a hash of the two sources (the ticket
// lines and the check lines as the brief reads them, so spacing and header text do not count); --check fails when
// a --lines / --check-lines given now hash differently. null when a source cannot be read.
// 2026-11-19: `live` is each ticket line that is not dropped, with its own hash, and `checkHashes` one hash per
// check line. `hash` stays the one hash of the release before (a dropped line counts with its own words there, so a
// drop does not change it).
// 2026-12-16 (Codex review PR 113, family 25 and F30): `notes` (the notes folder of the lines file) binds the ticket lines'
// set-aside marks to the saved split (ticketRows); a bad split.json throws here, never read as "no split". The check lines
// keep their numbers and are read without the set-aside mark; `checkAside` holds the numbers set aside for another PR.
export function sourcesOf(linesText, checkText = '', notes) {
  const split = notes === undefined ? null : splitOfLines(path.join(notes, 'lines.md'));
  try {
    const rows = ticketRows(linesText, notes);
    const ticket = rows.map((r) => r.text);
    const checkList = checkRows(checkText, split);
    const checks = checkList.map((c) => c.text);
    return {
      ticket, checks, hash: crypto.createHash('sha256').update(JSON.stringify({ ticket, checks })).digest('hex').slice(0, 12),
      live: rows.filter((r) => !r.dropped).map((r) => ({ n: r.n, text: r.text, hash: lineHash(r.text) })),
      checkHashes: checks.map(lineHash),
      checkAside: checkList.filter((c) => c.aside).map((c) => c.n),
    };
  } catch { return null; }
}

export const siblingLine = (r) => `S${r.n} · ${r.body} → ${r.outcome}`;
export const jobLine = (r) => `J${r.n} · ${r.body} → ${r.outcome}`;
export const OUTSIDE_HEADING = "## Outside the ticket — for the user's end list (no outcome here)";
export const JOB_HEADING = '## Same kind of job done before — write `reuse` (the design follows it) or `not: <why>` after each →';

// The OUTSIDE PR lines already in a siblings list, in order.
export function parseOutside(text) {
  return String(text).split(/\r?\n/).map((l) => /^- OUTSIDE PR:\s*(.*)$/.exec(l)).filter(Boolean).map((m) => m[1].trim());
}

export function renderSiblings({ brief, report, recorded, rows, outside = [], jobs = [], jobNone = false, sources = '', lineHashes = null, checkHashes = null, design = [], outsideHolds = {} }) {
  return [
    '# Siblings — places with the same rule or defect that the places list missed', '',
    `Brief: ${slash(brief)}`,
    `Report: ${slash(report)}`,
    `Recorded: ${recorded}`,
    ...(sources ? [`Sources: ${sources}`] : []),
    ...(lineHashes ? [`Lines: ${lineHashes.join(' ') || 'none'}`] : []),
    ...(checkHashes ? [`Checks: ${checkHashes.join(' ') || 'none'}`] : []),
    // 2026-11-18 (repair round): the function that held each sibling's line when it was recorded, before the code moved it.
    ...(rows.some((r) => r.holds) ? [`Holds: ${JSON.stringify(Object.fromEntries(rows.filter((r) => r.holds).map((r) => [r.n, r.holds])))}`] : []),
    // 2026-12-07 (speed part 3, Codex review): the function that held each OUTSIDE line when it was recorded.
    ...(Object.keys(outsideHolds).length ? [`Outside holds: ${JSON.stringify(outsideHolds)}`] : []), '',
    "Write the outcome after each →: `P<n>` (add the sibling's name with places.mjs --names; n is the place it gets in the sibling's own file) or `none: <why it is not the same rule>`.",
    'siblings.mjs --record keeps every outcome when it records again; pre-review.mjs --siblings checks this file.', '',
    ...(rows.length ? rows.map(siblingLine) : ['SIBLINGS: none']), '',
    ...(jobs.length || jobNone ? [JOB_HEADING, '', ...(jobs.length ? jobs.map(jobLine) : ['SAME JOB: none']), ''] : []),
    ...(design.length ? [DESIGN_HEADING, '', ...design.map(designLine), ''] : []),
    ...(outside.length ? [OUTSIDE_HEADING, '', ...outside.map((o) => '- OUTSIDE PR: ' + o), ''] : []),
  ].join('\n');
}

export function recordSiblings({ report, notes, now = new Date() }) {
  const brief = path.join(notes, BRIEF);
  // The agent's answer counts only for a brief this script wrote: a "SIBLINGS: none" typed with no brief is no check.
  if (!fs.existsSync(brief)) throw usage(`no ${BRIEF} in ${notes}: run --brief first and launch the line it prints`);
  if (!fs.existsSync(report)) throw usage('no such report: ' + report);
  const found = parseReport(readText(report));
  if (!found) throw usage(`${report} has no SIBLING line, no OUTSIDE PR line and no "SIBLINGS: none" line: the check did not run. Save the agent's final message there and record again.`);
  const out = path.join(notes, LIST);
  const oldText = fs.existsSync(out) ? readText(out) : '';
  const old = parseSiblings(oldText);
  // 2026-11-28 (owner, batch c note 24): a brief that asked to judge the design needs the DESIGN line in the answer.
  if (readText(brief).split(/\r?\n/).includes(DESIGN_SECTION) && !(found.design || []).length) {
    throw usage(`${report} has no DESIGN line, and the brief asked the second look to judge the design: launch the brief's line again, save its answer there and record again.`);
  }
  if (!found.jobs.length && !found.jobNone && !old.jobs.length && !old.jobNone) {
    throw usage(`${report} has no SAME JOB line and no "SAME JOB: none" line: the same-job search did not run. Launch the brief's line again (it asks how the repo already does this kind of job), save its answer there and record again.`);
  }
  // 2026-11-18 (audit): the brief was written for the ticket lines and check lines of that time. When the notes
  // folder holds them and they are not the ones in the brief any more, the report answers an older question.
  // The function that holds each new sibling's line is read now, before the code: line numbers move with the fix.
  let repoOf = '', placesList = null;
  try { const pl = parsePlaces(readText(path.join(notes, 'places.md'))); repoOf = pl ? pl.repo : ''; placesList = pl || null; } catch { /* no places list: no stored function */ }
  // 2026-11-19: a ticket line counts by its own words. The report is refused when a ticket line that is not dropped
  // today was not in the brief (new, or a word changed); a dropped or removed line and a new order are no change.
  // A check line written after the brief is no reason to refuse (2026-11-20; PR 2 item 8: no switch turns this off).
  let sources = '', lineHashes = null, checkHashes = null;
  const linesFile = path.join(notes, 'lines.md'), checkFile = path.join(notes, 'check.md');
  if (fs.existsSync(linesFile)) {
    const now = sourcesOf(readText(linesFile), fs.existsSync(checkFile) ? readText(checkFile) : '', notes);
    if (now) {
      const briefText = readText(brief);
      const inBrief = (letter) => String(briefText).split(/\r?\n/).map((l) => new RegExp(`^- ${letter}\\d+\\. (.*)$`).exec(l)).filter(Boolean).map((m) => m[1]);
      const seenT = inBrief('T'), seenC = inBrief('C');
      if (now.live.some((l) => !seenT.includes(l.text))) {
        throw usage(`the ticket lines or check lines changed after the brief was written: run --brief again, launch its line, save the new answer as ${slash(path.join(notes, REPORT))} and record that.`);
      }
      // What is stored is what the brief carried: the lines the agent read, not the files of a later minute.
      sources = now.hash; lineHashes = seenT.map(lineHash); checkHashes = seenC.map(lineHash);
    }
  }
  const rows = old.rows;
  let next = rows.reduce((n, r) => Math.max(n, r.n), 0) + 1;
  for (const b of found.siblings) {
    if (rows.some((r) => r.body === b)) continue;
    const spot = siblingSpot(b), at = spot && repoOf ? functionAt(repoOf, spot.file, spot.line) : null;
    rows.push({ n: next++, body: b, outcome: '', ...(at ? { holds: at } : {}) });
  }
  const jobs = old.jobs;
  let nextJob = jobs.reduce((n, r) => Math.max(n, r.n), 0) + 1;
  for (const b of found.jobs) if (!jobs.some((r) => r.body === b)) jobs.push({ n: nextJob++, body: b, outcome: '' });
  const jobNone = !jobs.length && (found.jobNone || old.jobNone);
  // 2026-12-08 (owner, A2): an OUTSIDE PR line on a place with the ticket's own fault is refused; nothing is written.
  const fault = outsideTicketFault(found.outside, { places: placesList, rows, holds: old.outsideHolds });
  if (fault.length) throw usage(fault.map((x) => `OUTSIDE PR: ${x.spot} — ${TICKET_FAULT} (${x.why}). Write it as a SIBLING line in ${slash(report)} and record again; if it is another fault in the same place, start its why with "other fault —".`).join('\n'));
  const outside = parseOutside(oldText);
  const outsideHolds = { ...(old.outsideHolds || {}) };
  for (const b of found.outside) {
    if (!outside.includes(b)) outside.push(b);
    const spot = siblingSpot(b), at = spot && repoOf && !outsideHolds[b] ? functionAt(repoOf, spot.file, spot.line) : null;
    if (at) outsideHolds[b] = at;
  }
  // Batch c task 4: the second look's view of the design keeps its number and the builder's answer when recorded again.
  const design = old.design;
  let nextDesign = design.reduce((n, r) => Math.max(n, r.n), 0) + 1;
  for (const b of found.design || []) if (!design.some((r) => r.body === b)) design.push({ n: nextDesign++, body: b, outcome: '' });
  const text = renderSiblings({ brief, report: path.resolve(report), recorded: now.toISOString(), rows, outside, jobs, jobNone, sources: sources || old.sources, lineHashes: lineHashes || old.lineHashes, checkHashes: checkHashes || old.checkHashes, design, outsideHolds });
  fs.writeFileSync(out, oldText.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text);
  return { out, rows, outside, jobs, jobNone, design };
}

// Why a J line is still open ('' = closed): `reuse` (the design follows that pattern) or `not: <reason>`.
// 2026-11-22 (owner): a hint is advice. The author closes any J line "not: <why>" without the owner's words; the
// reason goes to the reviewer with the hint.
export function jobOpenReason(row) {
  const o = row.outcome.trim();
  if (!o) return 'no outcome';
  if (/^reuse\b/i.test(o)) return '';
  const not = /^not:\s*(.*)$/i.exec(o);
  if (not) return not[1].trim().length >= MIN_REASON ? '' : `the reason after not: needs at least ${MIN_REASON} characters`;
  return 'write reuse or not: <why this pattern does not fit>';
}

// 2026-11-17 (audit, "a sibling can close against an unrelated place"): any P number that was on the list
// closed an S line, so a number copied from another line closed a sibling in PublishNow.cs with a place in
// Schedule.cs, and the sibling's own file was never searched. A place closes a sibling in its own file only.

// The file an S line names: a leading "<file>:<line>" (the shape --record writes is "<file>:<line> · …", but a
// line kept as written may continue with ":<col>", " - ", backticks or a leading "/"); '' when the line starts
// with no file. The file has an extension or a folder, and no space.
// 2026-11-18 (audit): a line that does not start with its file ("DatePicker (src/components/DatePicker.tsx:1) — …")
// had no file and any place closed it. The first `<path>:<line>` anywhere in the line is its file now; a line with
// none is open when it has a P<n> outcome.
const SPOT = /(?:^|[\s`'"(\[])(\/*)([^\s`'"()\[\]]*[./][^\s`'"()\[\]]*?):(\d+)(?!\w)/;
export const siblingSpot = (body) => {
  const m = SPOT.exec(String(body).trim());
  if (!m) return null;
  // 2026-12-11: on Linux and macOS a whole path starts with "/"; it is kept when that file is there, so the line names
  // the repository's file. A leading "/" before a repository-relative name is dropped, as before (and always on Windows).
  const file = m[2].trim();
  const whole = m[1] && process.platform !== 'win32' && fs.existsSync('/' + file) ? '/' : '';
  return { file: whole + file, line: Number(m[3]) };
};
export const siblingFile = (body) => { const s = siblingSpot(body); return s ? s.file : ''; };

// The function part of "<file>:<line> · <function or field> — <why>", as a place of the list names it: no "()".
const functionPart = (body) => { const m = /^.+?:\d+(?:[-–]\d+)? · (.+?) — /.exec(String(body).trim()); return m ? m[1].trim().replace(/\(\)$/, '') : ''; };
// 2026-12-08 (the sibling walk): the open S lines with the name each gives, so the places step prints the exact command
// that adds the sibling's name to the list ([{ n, name }]; a line with no name is left out).
export function openSiblingNames(text) {
  try { return parseSiblings(text).rows.filter((r) => !r.outcome).map((r) => ({ n: r.n, name: functionPart(r.body) })).filter((r) => /^[\w$.]+$/.test(r.name)); }
  catch { return []; }
}

// The place label of the declaration that holds `line` of `file` (the list's repo), as places.mjs names it; null when
// the file cannot be read there.
function functionAt(repo, file, line) {
  if (!repo) return null;
  let lines;
  try { lines = fs.readFileSync(path.resolve(repo, file), 'utf8').split(/\r?\n/); } catch { return null; }
  if (line < 1 || line > lines.length) return null;
  const rows = declarations(slash(file), [line], lines);
  return rows.length ? rows[0].fn : null;
}

// A function as a place label: "Type.name(int a)" → { scope, bare, sig }; words after the name are dropped
// ("PublishNow method" is PublishNow); null when no name can be read.
function asLabel(text) {
  const m = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(?:\(([^)]*)\))?/.exec(String(text).trim());
  if (!m) return null;
  const parts = m[1].split('.');
  return { bare: parts[parts.length - 1], scope: parts.length > 1 ? parts[parts.length - 2] : '', sig: m[2] === undefined || /\(line \d+\)/.test(String(text)) && m[2] === '' ? undefined : m[2].trim() };
}
function sameFunction(a, b) {
  const la = readLabel(a) || asLabel(a), lb = readLabel(b) || asLabel(b);
  if (!la || !lb) return String(a) === String(b);
  if (String(a).trim() === '(file)' || String(b).trim() === '(file)') return String(a).trim() === String(b).trim();
  return la.bare === lb.bare && (!la.scope || !lb.scope || la.scope === lb.scope) && (la.sig === undefined || lb.sig === undefined || la.sig === lb.sig);
}

// One folder can have two names (Windows' short RUNNER~1 spelling of a temp folder, a junction): its real path.
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };

// A file as the places list names it: relative to the list's repo, forward slashes, no "./". Letter case is
// ignored where the file system ignores it (Windows).
export function listPath(file, repo, { ignoreCase = process.platform === 'win32' } = {}) {
  let f = slash(String(file).trim());
  if (repo && path.isAbsolute(f)) {
    const rel = slash(path.relative(real(repo), real(f)));
    if (rel && rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel)) f = rel;
  }
  f = path.posix.normalize(f);
  return ignoreCase ? f.toLowerCase() : f;
}

// Why an S line is still open ('' = closed). `places`: the parsed places list, when --places is given.
// `ignoreCase`: see listPath.
export function openReason(row, places, { ignoreCase } = {}) {
  const o = row.outcome.trim();
  if (!o) return 'no outcome';
  const none = /^none:\s*(.*)$/i.exec(o);
  if (none) return none[1].trim().length >= MIN_REASON ? '' : `the reason after none: needs at least ${MIN_REASON} characters`;
  const ps = /^(P\d+(?:\s*,\s*P\d+)*)(?![\w])/i.exec(o);
  if (!ps) return 'write P<n> or none: <reason>';
  const nums = ps[1].split(',').map((s) => Number(s.trim().slice(1)));
  const names = (list) => list.map((n) => 'P' + n).join(', ') + (list.length === 1 ? ' is' : ' are');
  const zero = nums.filter((n) => n < 1);
  if (zero.length) return `${names(zero)} not a place (places start at P1)`;
  if (!places) return '';
  const missing = nums.filter((n) => !places.places.some((p) => p.n === n));
  if (missing.length) return `${names(missing)} not on the places list: add the sibling's name with places.mjs --names`;
  // 2026-12-02 (test 7, problem 6): a place that left the list (the fix moved or removed its use) keeps its file and
  // function there, marked (gone), so it still answers the sibling it was given for: judged as any place below.
  const spot = siblingSpot(row.body);
  if (!spot) return 'no file named: start the line with <file>:<line>, or write none: <reason>';
  const file = spot.file;
  const at = (f) => listPath(f, places.repo, { ignoreCase });
  const found = nums.map((n) => places.places.find((p) => p.n === n));
  const same = found.filter((p) => at(p.file) === at(file));
  if (!same.length) return `${names(nums)} in ${[...new Set(found.map((p) => p.file))].join(', ')}, not in ${slash(file)}: add the sibling's own name with places.mjs --names, or write none: <reason>`;
  // 2026-11-18 (audit): a place of ANOTHER function of that file closed it too (a sibling in PublishNow, closed with the
  // place of Schedule; PublishNow was never searched). The place must be the one of the function that holds the
  // sibling's line, or carry the function name the line gives.
  // 2026-11-18 (repair round): the line number was written before the code, and the fix moves it (four lines added
  // inside Schedule put line 10 inside Schedule, and the place of Schedule closed the sibling in PublishNow). The
  // function stored when the sibling was recorded (row.holds) is the one that counts; today's line is read only
  // for a list with none. A function is the same by its name, and by its type and parameter list only when both
  // name them ("Service.PublishNow", "PublishNow(Homework h)" and "PublishNow method" are the label PublishNow).
  const want = row.holds || functionAt(places.repo, file, spot.line), part = functionPart(row.body);
  if (same.some((p) => (want && sameFunction(p.fn, want)) || (part && sameFunction(p.fn, part)))) return '';
  const mine = want !== null ? want : part || `the function at line ${spot.line}`;
  const theirs = [...new Set(same.map((p) => p.fn || '(file)'))].join(', ');
  return `${names(nums)} ${nums.length === 1 ? 'a place' : 'places'} of ${theirs}, not of ${mine} (${slash(file)}:${spot.line}): add the sibling's own name with places.mjs --names, or write none: <reason>`;
}

// `jobs` undefined: a caller that only checks S lines (siblings --record); a list read from a file always has it.
// 2026-11-19: `now` is sourcesOf of the lines file and the check file of today (`now.checksRead`: a check file was
// read). The list is stale when a ticket line that is not dropped today is not among the recorded ones. The check
// lines: any change makes it stale, as since 2026-11-18; with `late` (what --check always passes since PR 2) a check line the second
// look never read is a NOTE line and no reason to run again. A list of the release before has one hash for all.
export function checkSiblings({ rows, jobs, jobNone, sources, lineHashes, checkHashes, outside = [], outsideHolds = {} }, { places, sources: current, now, late = false } = {}) {
  const open = rows.map((r) => ({ r, why: openReason(r, places) })).filter((x) => x.why);
  const lines = open.map(({ r, why }) => `OPEN: S${r.n} · ${r.body.split(' — ')[0]}${why === 'no outcome' ? '' : ' — ' + why}`);
  const outsideOpen = places ? outsideIntoPlaces(outside, places, outsideHolds) : [];
  for (const x of outsideOpen) lines.push(`OPEN: OUTSIDE ${x.spot} — the second look found a fault in P${x.p.n} (${x.p.fn}), a place on the list closed as none:. If it is the ticket's fault, fix it in this task with its test (C<n>) or write keep: <what fixing it breaks>; if it is another fault, start that place's reason with "none: other fault —"`);
  // 2026-12-08 (owner, A2): an OUTSIDE line on a place with the ticket's own fault is open until it leaves the list.
  const faultOpen = outsideTicketFault(outside, { places, rows, holds: outsideHolds });
  for (const x of faultOpen) lines.push(`OPEN: OUTSIDE ${x.spot} — ${TICKET_FAULT} (${x.why}); take the line out of the OUTSIDE list of siblings.md`);
  // 2026-11-18 (audit): recorded for other ticket lines or check lines than the ones given now.
  let stale = Boolean(sources && current && sources !== current), what = '';
  const added = [];
  if (now && lineHashes) {
    const fresh = now.live.filter((l) => !lineHashes.includes(l.hash));
    // 2026-12-16 (Codex review PR 113, family 25): a check line set aside for another PR (now.checkAside) keeps its number
    // and is never a line the second look has to read: only this PR's lines are compared.
    const away = new Set(now.checkAside || []);
    const mine = now.checks.map((text, i) => ({ n: i + 1, text, hash: now.checkHashes[i] })).filter((c) => !away.has(c.n));
    const unread = now.checksRead && checkHashes ? mine.filter((c) => !checkHashes.includes(c.hash)).map(({ n, text }) => ({ n, text })) : [];
    if (fresh.length) { stale = true; what = `${fresh.map((l) => 'T' + l.n).join(', ')} ${fresh.length === 1 ? 'is' : 'are'} new or changed`; }
    else if (late) added.push(...unread);
    else if (now.checksRead && checkHashes && (checkHashes.length !== mine.length || checkHashes.some((h, i) => h !== mine[i].hash))) {
      stale = true; what = 'the check lines changed' + (unread.length ? `: ${unread.map((c) => 'C' + c.n).join(', ')}` : '');
    }
  } else if (now && sources) stale = sources !== now.hash;
  if (stale) lines.push('OPEN: SIBLINGS — ticket lines changed: run --brief again, launch its line, and record the new report (the siblings and the same-job search were made for the earlier lines)' + (what ? ' — ' + what : ''));
  lines.push(`SIBLINGS: ${rows.length} found, ${open.length + (stale ? 1 : 0)} open`);
  let jobsOpen = [], searchMissing = false;
  if (jobs) {
    jobsOpen = jobs.map((r) => ({ r, why: jobOpenReason(r) })).filter((x) => x.why);
    searchMissing = !jobs.length && !jobNone;
    for (const { r, why } of jobsOpen) lines.push(`OPEN: J${r.n} · ${r.body.split(' — ')[0]}${why === 'no outcome' ? '' : ' — ' + why}`);
    if (searchMissing) lines.push('OPEN: SAME JOB — the same-job search is missing: record a report from the current brief (SAME JOB lines or SAME JOB: none)');
    lines.push(`SAME JOB: ${jobs.length} found, ${jobsOpen.length + (searchMissing ? 1 : 0)} open`);
  }
  // The second look never searched siblings for these; the review brief gives them to the reviewer (lateCheckLines).
  for (const c of added) lines.push(`NOTE: C${c.n} added after the second look`);
  return { ok: !open.length && !jobsOpen.length && !searchMissing && !stale && !outsideOpen.length && !faultOpen.length, open, jobsOpen, outsideOpen, faultOpen, count: rows.length, stale, late: added, text: lines.join('\n') };
}

// 2026-12-07 (owner, speed part 3 task 4: in test 9 the second look wrote the view-as strip's English "Applicant" as an
// OUTSIDE PR line, the places list had closed that strip as none:, and the fault went to a separate PR). An OUTSIDE PR
// line that points into a live place of the list (the function that holds its line, or one of the place's own lines)
// whose outcome is a plain none: is open: the place is fixed here (C<n>, or the tool's auto:), kept with keep: <what
// fixing it breaks>, or its reason says it is another fault (`none: other fault — …`). [{ spot, p }].
const OTHER_FAULT = /^none:\s*other fault\b/i;
export function outsideIntoPlaces(outside, places, holds = {}) {
  const found = [];
  for (const body of outside || []) {
    const spot = siblingSpot(body);
    if (!spot) continue;
    const at = (f) => listPath(f, places.repo);
    // The function that held the line when it was recorded counts, and the one that holds it now: lines move with edits.
    const fns = [holds && holds[body], functionAt(places.repo, spot.file, spot.line)].filter(Boolean);
    const hit = places.places.filter((p) => p.mark !== 'gone' && at(p.file) === at(spot.file)
      && ([...String(p.lines).matchAll(/\d+/g)].some((m) => Number(m[0]) === spot.line) || (p.fn !== '(file)' && fns.some((fn) => sameFunction(p.fn, fn)))));
    for (const p of hit) {
      const o = String(p.outcome || '').trim();
      if (/^none:/i.test(o) && !OTHER_FAULT.test(o)) found.push({ spot: `${slash(spot.file)}:${spot.line}`, p });
    }
  }
  return found;
}

// 2026-12-08 (owner, last fix part 2, A2: "A place with the ticket's own fault is part of the ticket, never outside"; test
// 11: 3 OUTSIDE lines pointed at places of the list): an OUTSIDE PR line is refused when it names a place with the
// ticket's own fault: a live place of the list closed with a check line, auto: or keep: (found as outsideIntoPlaces finds
// it), or the file and line of an S line (the second look's own sibling) that is not closed none:. [{ spot, why }].
export const TICKET_FAULT = "this place has the ticket's own fault: it is part of the ticket — fix it (→ C<n>) or keep it with a reason (→ keep: …), never OUTSIDE";
const FIXED_OR_KEPT = /^(?:C\d+(?:\s*,\s*C\d+)*(?![\w])|auto:|keep:)/i;
const OUTSIDE_OTHER_FAULT = /^\S.*?:\d+(?:[-–]\d+)?\s+—\s+other fault\s*—/i;
export function outsideTicketFault(outside, { places, rows = [], holds = {} } = {}) {
  const found = [];
  for (const body of outside || []) {
    const spot = siblingSpot(body);
    if (!spot) continue;
    // Review by Codex (2026-12-08): one function can hold the ticket's fault and another one. An OUTSIDE line whose why
    // starts "other fault —" names that other one, as a `none: other fault —` place does: it stays outside.
    if (OUTSIDE_OTHER_FAULT.test(body)) continue;
    const where = `${slash(spot.file)}:${spot.line}`;
    const at = (f) => listPath(f, places ? places.repo : '');
    const sib = rows.find((r) => { const s = siblingSpot(r.body); return s && s.line === spot.line && at(s.file) === at(spot.file) && !/^none:/i.test(String(r.outcome || '').trim()); });
    if (sib) { found.push({ spot: where, why: `S${sib.n} names the same line as a sibling` }); continue; }
    if (!places) continue;
    const fns = [holds && holds[body], functionAt(places.repo, spot.file, spot.line)].filter(Boolean);
    const hit = places.places.find((p) => p.mark !== 'gone' && at(p.file) === at(spot.file) && FIXED_OR_KEPT.test(String(p.outcome || '').trim())
      && ([...String(p.lines).matchAll(/\d+/g)].some((m) => Number(m[0]) === spot.line) || (p.fn !== '(file)' && fns.some((fn) => sameFunction(p.fn, fn)))));
    if (hit) found.push({ spot: where, why: `P${hit.n} (${hit.fn}) is closed ${String(hit.outcome).trim().split(/\s/)[0]}` });
  }
  return found;
}

// 2026-11-19 (13 outcomes went through a hand-made script): many outcomes at once. `sets`: [{ which: 'S1,S3',
// outcome }]. Each outcome is judged as --check judges it (openReason, jobOpenReason); one refused outcome and
// nothing is written. Returns { written: ['S1', …], refused: ['S1 — <why>', …] }. Only the named lines change.
export function closeSiblings(file, sets, { places } = {}) {
  if (!fs.existsSync(file)) throw usage('no such siblings list: ' + file);
  const text = readText(file);
  const list = parseSiblings(text);
  const want = new Map();
  for (const { which, outcome } of sets) {
    if (!outcome) throw usage(`--set "${which}=" has no outcome`);
    if (outcome.includes('→')) throw usage('an outcome holds no → of its own: ' + outcome);
    for (const id of String(which).split(',').map((s) => s.trim().toUpperCase())) {
      if (!/^[SJ]\d+$/.test(id)) throw usage(`--set names S and J lines by number ("S1,S3=none: <reason>", "J2=reuse"), not "${id}"`);
      const key = id[0] + Number(id.slice(1));
      const row = (id[0] === 'S' ? list.rows : list.jobs).find((r) => r.n === Number(id.slice(1)));
      if (!row) throw usage(`${key} is not on the list ${slash(file)}`);
      if (want.has(key)) throw usage(`${key} is set twice`);
      want.set(key, { row, outcome });
    }
  }
  const refused = [];
  for (const [key, { row, outcome }] of want) {
    const why = key[0] === 'S' ? openReason({ ...row, outcome }, places) : jobOpenReason({ ...row, outcome });
    if (why) refused.push(`${key} — ${why}`);
  }
  if (refused.length) return { written: [], refused };
  const out = text.split('\n').map((raw) => {
    const cr = raw.endsWith('\r') ? '\r' : '', line = cr ? raw.slice(0, -1) : raw;
    const m = /^([SJ])(\d+) · (.*)$/.exec(line);
    const set = m && want.get(m[1] + Number(m[2]));
    if (!set) return raw;
    const arrow = m[3].indexOf('→');
    return `${m[1]}${m[2]} · ${(arrow < 0 ? m[3] : m[3].slice(0, arrow)).trim()} → ${set.outcome}${cr}`;
  });
  fs.writeFileSync(file, out.join('\n'));
  return { written: [...want.keys()], refused: [] };
}

export function readSiblings(file) {
  if (!fs.existsSync(file)) throw usage('no such siblings list: ' + file);
  const text = readText(file);
  const list = parseSiblings(text);
  if (!list.rows.length && !list.none) throw usage(`${file} has no S line and no "SIBLINGS: none" line: record the agent's report with --record first`);
  list.outside = parseOutside(text);
  return list;
}

function parse(argv) {
  const o = { set: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--brief') { o.brief = true; continue; }
    if (!['--notes', '--repo', '--record', '--check', '--places', '--lines', '--check-lines', '--close', '--set', '--size'].includes(k) || argv[i + 1] === undefined) throw usage('Unknown or empty option: ' + k);
    if (k === '--set') {
      const v = argv[++i], eq = v.indexOf('=');
      if (eq < 1) throw usage('--set needs "<S or J numbers>=<outcome>", e.g. --set "S1,S3=none: another screen\'s own rule" --set "J2=reuse"');
      o.set.push({ which: v.slice(0, eq), outcome: v.slice(eq + 1).trim() });
      continue;
    }
    o[k.slice(2)] = argv[++i];
  }
  if ([o.brief, o.record, o.check, o.close].filter(Boolean).length !== 1) throw usage('give one of --brief, --record <report>, --check <siblings.md> or --close <siblings.md>');
  if (o.brief && (!o.notes || !o.repo)) throw usage('--brief needs --notes <dir> and --repo <repo>');
  if (o.size !== undefined && (!o.brief || !SIZE_ORDER.includes(String(o.size).toLowerCase()))) throw usage('--size goes with --brief and is one of tiny, small, medium, big');
  if (o.record && !o.notes) throw usage('--record needs --notes <dir>');
  if (o.close && !o.set.length) throw usage('--close needs at least one --set "<S or J numbers>=<outcome>"');
  if (o.set.length && !o.close) throw usage('--set goes with --close');
  if (o.repo && !o.brief && !o.check) throw usage('--repo goes with --brief or --check');
  if (o.places && !o.check && !o.close) throw usage('--places goes with --check or --close');
  if ((o.lines || o['check-lines']) && !o.check) throw usage('--lines and --check-lines go with --check');
  // 2026-11-19: --lines may come alone; the check file beside it is still read (see main).
  if (o['check-lines'] && !o.lines) throw usage('--check-lines goes with --lines');
  return o;
}

const USAGE = 'Usage: node siblings.mjs --brief --notes <dir> --repo <repo>\n' +
  '       node siblings.mjs --record <report file> --notes <dir>\n' +
  '       node siblings.mjs --check <siblings.md> [--places <places.md>] [--lines <lines.md> [--check-lines <check.md>]] [--repo <repo>]\n' +
  '       node siblings.mjs --close <siblings.md> --set "S1,S3=<P<n> | none: <reason>>" --set "J2=<reuse | not: <reason>>" [--places <places.md>]\n';

// The places list a --check or --close reads, or undefined. A usage error when the file is no places list.
function placesOf(file) {
  if (!file) return undefined;
  if (!fs.existsSync(file)) throw usage('no such places list: ' + file);
  const places = parsePlaces(readText(file));
  if (!places) throw usage(`${file} is not a places list (no Repo: and Names: header)`);
  return places;
}

function main() {
  try {
    const o = parse(process.argv.slice(2));
    if (o.brief) {
      const notes = path.resolve(o.notes);
      const b = writeBrief({ notes, repo: path.resolve(o.repo), size: o.size || '' });
      process.stdout.write(`SIBLINGS BRIEF: ${b.brief} · T1..T${b.ticket.length}${b.dropped.length ? ` (${b.dropped.map((n) => 'T' + n).join(', ')} dropped)` : ''}${b.aside && b.aside.length ? ` (${b.aside.map((a) => 'T' + a.n).join(', ')} set aside for other PRs)` : ''} · ${b.checks.length ? `C1..C${b.checks.length + b.checkAside.length}${b.checkAside.length ? ` (${b.checkAside.map((n) => 'C' + n).join(', ')} set aside for other PRs)` : ''}` : 'no check line yet'} · ${b.places} place(s)${b.design ? ' · your design (design.md)' : ''}${Object.keys(b.look || {}).length ? ` · ${Object.keys(b.look).length} LOOK question(s)` : ''}\n` +
        (b.design || b.asked === false ? '' : `NOTE: no design.md: on a small or medium task, write the design in three lines and one way you turned down (NOT: <way> — <why>) as ${slash(path.join(notes, 'design.md'))} and run --brief again, so the second look judges it before any code\n`) +
        launchLine(b.brief) + '\n' +
        `THEN: save the agent's final message as ${slash(path.join(notes, REPORT))}, then run: node ${word(path.join(here, 'siblings.mjs'))} --record ${word(path.join(notes, REPORT))} --notes ${word(notes)}\n`);
    } else if (o.record) {
      const { out, rows, outside, jobs, jobNone, design } = recordSiblings({ report: path.resolve(o.record), notes: path.resolve(o.notes) });
      const r = checkSiblings({ rows });
      process.stdout.write(rows.map((row) => '  ' + siblingLine(row).trimEnd() + '\n').join('') +
        `SIBLINGS: ${r.count} found, ${r.open.length} open — written to ${out}${r.count ? '; write P<n> or none: <reason> after each →' : ''}\n` +
        jobs.map((row) => '  ' + jobLine(row).trimEnd() + '\n').join('') +
        (jobs.length ? `SAME JOB: ${jobs.length} found — hints for the design: write reuse or not: <why> after each (the reviewer sees the reason) →\n` : jobNone ? 'SAME JOB: none — the agent found no earlier work of the same kind\n' : '') +
        design.map((row) => '  ' + designLine(row).trimEnd() + '\n').join('') +
        (design.length ? `DESIGN: the second look judged your design — write follow or not: <why> after → in ${out}, and show the owner that line\n` : '') +
        (outside.length ? `OUTSIDE PR: ${outside.length} line(s) outside the ticket, kept apart — not this task's work; they go to the user's end list (loop.md Step 3.5, item 5)\n` : ''));
    } else if (o.close) {
      const file = path.resolve(o.close);
      // The places list beside the siblings list is read when none is named, so a P number is always judged.
      const beside = path.join(path.dirname(file), 'places.md');
      const places = placesOf(o.places || (fs.existsSync(beside) ? beside : ''));
      const done = closeSiblings(file, o.set, { places });
      if (done.refused.length) {
        process.stdout.write(done.refused.map((l) => 'REFUSED: ' + l + '\n').join('') + 'SIBLINGS: nothing written — correct the refused outcome(s) and run --close again\n');
        process.exitCode = 1;
        return;
      }
      const list = readSiblings(file);
      const r = checkSiblings(list, { places });
      process.stdout.write([...list.rows.map((row) => ({ id: 'S' + row.n, line: siblingLine(row) })), ...list.jobs.map((row) => ({ id: 'J' + row.n, line: jobLine(row) }))]
        .filter((x) => done.written.includes(x.id)).map((x) => '  ' + x.line.trimEnd() + '\n').join('') +
        `CLOSED: ${done.written.length} line(s) written to ${slash(file)}\n` + r.text + '\n');
    } else {
      const places = placesOf(o.places);
      let now = null;
      if (o.lines) {
        for (const f of [o.lines, o['check-lines']]) if (f && !fs.existsSync(f)) throw usage('no such file: ' + f);
        // The check file beside the lines file is read even when the caller names the ticket lines alone: the
        // rule for check lines lives here, not in the caller.
        const beside = path.join(path.dirname(path.resolve(o.lines)), 'check.md');
        const checkFile = o['check-lines'] || (fs.existsSync(beside) ? beside : '');
        // The set-aside marks count as the saved split of the lines file's folder holds them (F30).
        now = sourcesOf(readText(o.lines), checkFile ? readText(checkFile) : '', path.dirname(path.resolve(o.lines)));
        if (now) now.checksRead = Boolean(checkFile);
      }
      // A check line added after the second look is a NOTE line, never stale (PR 2 item 8: the switch is retired).
      const list = readSiblings(path.resolve(o.check));
      const r = checkSiblings(list, { places, now, late: true });
      process.stdout.write(r.text + '\n');
      process.exitCode = r.ok ? 0 : 1;
    }
  } catch (error) {
    process.stderr.write('SIBLINGS: ' + error.message + '\n' + USAGE);
    process.exitCode = 2;
    if (!(error instanceof UsageError)) process.stderr.write(String(error.stack || '') + '\n');
  }
}

if (isMain(import.meta.url)) main();
