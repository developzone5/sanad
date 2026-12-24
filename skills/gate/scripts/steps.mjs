#!/usr/bin/env node
// steps.mjs — the one table of the loop's steps: id, the loop.md step it belongs to, the sizes that have
// it, its done test and its commands.
//
// 2026-11-19: SKILL.md, loop.md and execution.md gave three orders for the same steps, and the path lists
// of a task were typed three times a round. This table is the order sanad.mjs prints. It holds no rule
// sentence: the rules stay in loop.md.
//
// Every done test here reads a `facts` object that sanad.mjs fills from saved files and records. No done
// test reads a flag, and nothing in this file touches the disk or starts a process, so the table can be
// tested as plain data.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ticketIdsIn } from './check-commits.mjs';
import { readLinked, linkedLines } from './linked-tickets.mjs';
import { repoKey, recordFile } from './project.mjs';
import { roleModel } from './models.mjs';
import { declineList, MARKER_RULE } from './browser-check.mjs';
import { ciLineOf } from './suite-choice.mjs';
import { AFTER_REPORT } from './database-seat.mjs';

export const LANES = ['text', 'small', 'medium', 'big'];
// 2026-12-12 (owner, PR 2 item 6): "Budgets are shown, never enforced." The stop round (sanad.stopRound, DEFAULT_STOP_ROUND,
// stopRound, stopFor) is gone: review rounds go on until every note is closed, and no round count sends a note to the end
// list. The round count is shown (sanad.mjs next: "round <n>").
export const GATE_DIR = path.dirname(fileURLToPath(import.meta.url)).replace(/\\/g, '/');
const CHECKLIST = path.resolve(GATE_DIR, '..', '..', 'sanad', 'reference', 'review-checklist.md').replace(/\\/g, '/');
// The test machine scripts of this plugin (2026-12-10, plugin PR): found from this file's own place, never the home folder.
export const REMOTE_DIR = path.resolve(GATE_DIR, '..', '..', '..', 'scripts', 'remote').replace(/\\/g, '/');

/** One shell word for Git Bash: a space, a dollar sign, a backtick or Arabic letters stay as they are. */
export function q(value) {
  const s = String(value);
  return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
const p = (value) => q(String(value).replace(/\\/g, '/'));
const tool = (c, name) => `node ${p(`${c.gate || GATE_DIR}/${name}`)}`;
const note = (c, name) => p(`${c.notes}/${name}`);
// The helper that edits and runs chores for the task engine (engines.md, "Mechanical worker").
// 2026-12-12 (owner, PR 3 item 2, D4): on a Claude task whose account lacks Sonnet, the worker runs on the next family of
// its fallback order (models.mjs roleModel): the line gains ", model <alias>," (the Agent tool's model; the agent type keeps
// its effort). An unknown account keeps the pinned family, as before; no family of the order in the account keeps the line
// as it was (the launch then names what is missing).
// 2026-12-12 (Codex re-check, PR 111 N2): a Codex task's worker took its role file's pinned model, past the daily model
// choice. Its line now names the command that picks it (models.mjs role worker --engine codex: the newest Sol in the
// account list, and one CODEX MODEL line); the step text stays plain data, so no Codex list is read here.
const worker = (c) => {
  if (c.engine === 'codex') return `sanad-worker, on the model that ${tool(c, 'models.mjs')} role worker --engine codex prints,`;
  const pick = roleModel('worker', { engine: 'claude', env: process.env });
  return pick.fallback && pick.model ? `sanad:sonnet-worker, model ${pick.model},` : 'sanad:sonnet-worker';
};
const ALL = LANES;
const CODE = ['small', 'medium', 'big'];

// 2026-11-30 (owner, light path A task 1): the path fits the size. A text, small or medium change has one full review
// round: after it a fix gets the short check (the push guard still needs a reviewer run after the last change). The
// review brief (review-brief.mjs) reads this list; no step here stops on it.
export const ONE_ROUND = ['tiny', 'text', 'small', 'medium'];

/**
 * Whether the path has the break plan (breaks.json and the break proof): Big always; Medium only when the change
 * carries a risk signal (`f.riskSignals`: the size check's medium or big signals but "both sides"; null when it could
 * not be read, which counts as a risk); text and Small never. Without it the proof is one run: the new tests fail on
 * the old code and pass on the new (red-proof.mjs --old --then-green --strict-tests, no breaks).
 */
export function breakPlan(f) {
  if (f.lane === 'big') return true;
  if (f.lane !== 'medium') return false;
  return f.riskSignals == null || f.riskSignals.length > 0;
}

// "go quick" (owner, light path A task 1): at the plan stop the owner may answer "go quick". The path then keeps the
// places search, the code and the tests with their proof, and has no review: these steps leave it.
export const QUICK_SKIP = ['second-look', 'database-seat', 'review', 'notes', 'fix-round', 'last-round', 'verdict'];

// A note on a ticket line: its [Tn] tag, or the words that name one.
const TICKET_LINE = /\[T\d+\]|\bticket line\b|\bT\d+\b(?=[\s:,.)])/i;
// askOwner, the notes a stop round sent to the end list, is gone (2026-12-12, owner, PR 2 item 6; review F15): review
// rounds go on until every note is closed, so no note goes to the end list because of a round count.

/**
 * The open notes that wait for the owner's words, asked once at the end in one list (2026-11-29, owner, task 1): a
 * Question and a note that asks the owner. Every other open note is fixed inside the ticket; "fix now" is never a question.
 * 2026-12-12 (owner, PR 2 item 6): no budget and no round count adds a note here.
 */
export function waitsForOwner(f) {
  // Review (2026-11-29, both reviewers): a Blocker, a Bug or a ticket line not met never waits for the owner, even when it
  // asks a question: it is fixed (task 2, "never sent to the end list").
  return (f.notes.open || []).filter((n) => n && !reopensRound(n) && (/^question$/i.test(String(n.kind || '')) || n.asks));
}

/**
 * Why the proof is not offered yet, or '' (2026-11-23, owner: one proof per round). The proof comes after every code
 * change of the round: the builder's own read is recorded for this commit, and (`notes`) no note of the round that the
 * builder can fix is open. A Question and a note that asks the owner wait for the owner, not for a fix, so they hold
 * nothing.
 * 2026-12-12 (owner, PR 2 item 1, D1: "All checks start together right after the first commit"): the checks before the
 * proof no longer hold it. The proof starts beside them and beside the reviews; a check that fails is fixed in a commit
 * of its own, and that commit gets its own proof and re-check.
 */
export function proofHold(f, { notes = true } = {}) {
  // Uncommitted work is not in the builder's read of the commit (re-check 4, 2026-11-23: edits after a pin got the proof).
  if (f.git.clean === false) return 'there is uncommitted work: commit it, then record the builder\'s own read (sanad.mjs self-read)';
  if (f.git.head && f.selfRead !== f.git.head) return "the builder's own read is not recorded for this commit (sanad.mjs self-read)";
  // After a review whose notes this session cannot read, a Blocker there is not known to be fixed (re-check 4: a note in
  // a report file only opened the proof). `sanad.mjs status` reads them from the session log.
  if (notes && f.pins.length && !f.notes.known) return "the review's notes could not be read here: fix and answer them first (sanad.mjs status reads them)";
  if (notes && f.pins.length && f.notes.known) {
    const owner = new Set(waitsForOwner(f).map((n) => n.n));
    // 2026-12-08 (review by Codex): a note fixed with no behavior change closes only after the re-check (notes.mjs
    // --no-behavior), so a note that answer recorded as waiting for the re-check holds nothing here.
    const fixable = f.notes.open.filter((n) => n && !owner.has(n.n) && !waitsForRecheck(f, n));
    if (fixable.length) return `${fixable.length} note(s) still to fix and answer (notes.mjs answer): ${fixable.slice(0, 8).map((n) => 'NOTE ' + n.n).join(', ')}`;
  }
  return '';
}
/**
 * A note a no-behavior answer left waiting for the re-check (facts.notes.recheckWait, by its text, else its number), while
 * that re-check has not reported on HEAD; once it has, the note is due again: the same answer then closes it.
 */
const recheckReported = (f) => Boolean(f.pinAtHead && f.lastPin && f.lastPin.kind === 'recheck' && f.reviewReported);
export const waitsForRecheck = (f, n) => Boolean(f && f.notes && Array.isArray(f.notes.recheckWait) && !recheckReported(f)
  && f.notes.recheckWait.some((w) => (w.text ? w.text === n.text : w.n === n.n)));

/** A note on a ticket line the change does not meet: it counts as a Bug at any round, never an end-list item. */
export const ticketLineNote = (n) => Boolean(n && (n.ticketLine || TICKET_LINE.test(String(n.text || ''))));
/**
 * A note that still opens a fix past the stop round (2026-11-29, owner, task 2): a Blocker or a Bug, and a note that a
 * ticket line is not met (it counts as a Bug). Every other new note goes to the end list. A security hole is graded
 * Blocker or Bug by the reviewer; a security word in a Gap no longer opens a fix by itself.
 */
export function reopensRound(n) {
  if (!n) return false;
  // 2026-12-08 (owner, last fix part 2, B4; test 11 problem 11): "A Question never holds the proof or the re-check." N9, a
  // Question whose text began "T1 — …" (the reviewer names the ticket line each note is about), read as a ticket line not
  // met, so it was a note to fix: it held the proof and the re-check, and the end list was asked mid-loop.
  if (/^question$/i.test(String(n.kind || ''))) return false;
  return /^(?:blocker|bug)$/i.test(String(n.kind || '')) || ticketLineNote(n);
}

/**
 * 2026-12-19 (owner, 1.6.3 item 2): "while reviews and fixes are still possible, run only the tests of the changed code. The
 * full suites and the final proofs start once, after the last review round passes and no fix is pending, on the final commit.
 * If a fix comes after that, only the affected parts rerun." (TUW-271: about 28 minutes of full suites and server proofs
 * were stopped, run again, or ran on old code.)
 * The last review has passed: the review of this very commit reported, no note a fix could close is open, and the promise
 * check holds on it (f.promiseWhy, '' when it does). A note that waits for the owner's words is no fix. "go quick" has no
 * review, so nothing is waited for.
 * Which rule wins: this one over "all checks start together right after the first commit" (D1, 2026-12-12), over the fix
 * round's partial break proof (D4) and over the early page suite (item 23). What still starts together beside the reviews:
 * the checks before the proof, the tests of the changed code, and the check that the new tests fail on the old code (on a
 * path without the break plan that check is the whole proof: one run of the changed tests, as before).
 * 2026-12-20 (Codex attack on PR 117): as "ready" asks it (open-points.mjs): not while the other engine still reads a large
 * fix (f.otherRead false), or a finished report that fails the change has notes this session has not read (f.unread).
 */
export function reviewPassed(f) {
  if (f.quick) return true;
  if (!f.pinAtHead || !f.reviewReported || !f.notes || !f.notes.known || f.promiseWhy) return false;
  if (f.otherRead === false || (Array.isArray(f.unread) && f.unread.length)) return false;
  const owner = new Set(waitsForOwner(f).map((n) => n.n));
  return !f.notes.open.some((n) => n && !owner.has(n.n));
}
/**
 * Why the whole proof and the full suite may not start yet, in a few plain words; '' when they may.
 *
 * 2026-12-22 (owner, 1.6.5 addition): "The long proof cannot start early by hand." red-proof.mjs says it when it refuses a
 * --breaks run (early-proof.mjs).
 * 2026-12-22 (owner, 1.6.5 addition U): "Do not make the final checks wait for each other ... It allows it from the moment the
 * last re-check starts, on the same commit." The last re-check has started for certain only when a re-check is pinned on this
 * very commit, the work tree is clean, every reviewer each round before it owed has reported (f.roundsIn), their notes are
 * read (f.earlierUnread) and none that a fix could close is open. A first review that ended with nothing to fix has no
 * re-check, so it must have passed, as before. The promise check may still run beside them (f.promiseRuns); one that broke on
 * this commit brings a fix. Anything not known is a no.
 * 2026-12-22 (third read of 1.6.5): a passed review answered before these questions, so a proof started by hand ran on
 * uncommitted edits, and beside an earlier reviewer that still read. They are asked whether or not the last review has
 * passed; only "go quick", which has no review, waits for nothing.
 * Which rule wins: this one over "the full suites and the final proofs start once, after the last review round passes"
 * (1.6.3 item 2). "ready" is unchanged: it still asks for every one of them, passed, on the final code.
 */
export function reviewWait(f) {
  if (f.quick) return '';
  if (!(f.pins || []).length) return 'no review has read this change yet';
  if (!f.pinAtHead) return 'the last review read another commit than this one';
  if (!f.git || f.git.clean !== true) return 'there is uncommitted work, so the last review does not read this code';
  if (f.lastPin && f.lastPin.kind === 'recheck') {
    if (f.roundsIn !== true) return 'a round before this re-check still has a reviewer with no finished report (wait for it, or launch that reviewer again)';
    if (!f.notes || !f.notes.known) return "the reviews' notes could not be read here";
    if ((f.earlierUnread || []).length || (f.unread || []).length) return 'a finished review report fails the change and its notes are not read yet';
    if (openToFix(f)) return 'a review note is still open and may need a fix';
    return !f.promiseWhy || f.promiseRuns === true ? '' : 'the promise check did not hold on this commit, or its promises cannot be read';
  }
  if (reviewPassed(f)) return '';
  if (!f.reviewReported) return 'the first review has not reported yet';
  if (!f.notes || !f.notes.known) return "the last review's notes could not be read here";
  if (f.promiseWhy) return 'the promise check has not passed on this commit';
  if (f.otherRead === false) return 'the other engine still reads the last fix';
  if (Array.isArray(f.unread) && f.unread.length) return 'a finished review report fails the change and its notes are not read yet';
  return 'a note of the last review is still open';
}
/** A note a fix could close is open: not one that waits for the owner's words, nor for the re-check that reads now. */
function openToFix(f) {
  const owner = new Set(waitsForOwner(f).map((n) => n.n));
  return f.notes.open.some((n) => n && !owner.has(n.n) && !waitsForRecheck(f, n));
}
/** The whole proof and the full suite may start on this commit (reviewWait names why not). */
export const finalsMayStart = (f) => reviewWait(f) === '';
export const FINALS_WAIT = 'the whole proof and the full suite wait for the last review: they run once, on the final commit, together, from the moment its last re-check starts (with nothing to fix: once the first review has passed); until then only the tests of the changed code run';
const finalsWait = (f) => ({ text: `${FINALS_WAIT}. Now: ${reviewWait(f)}${f.promiseWhy && f.pinAtHead && f.reviewReported ? ` (${f.promiseWhy})` : ''}`, plain: true });
// 2026-12-22 (owner, 1.6.5 addition U): "The re-check, the full proof and any full suite owed locally start together."
export const FINALS_TOGETHER = 'the whole proof and the suite start together, beside the re-check when one reads this commit: the round starts both and gives each its part of the cores, never more than one heavy job may use; typed by hand, one waits for the other';
// 2026-12-20 (Codex attack on PR 117): a side whose own test command is the suite's (sanad.mjs fillSpecs gives both one
// spec) ran the whole suite before the last review, as "the tests of the changed code", and twice more as its red check.
// Until the long runs may start (finalsMayStart) such a side waits, with one line that says how to name a narrower command.
// The second read: a side whose command adds only options that pick no test (f.suite.wholeSides) is the whole suite too.
// The live try: so is one that may be it, while no suite command is named.
const isSuite = (f, i) => Boolean(f.suite) && (Boolean(f.suite.run) && (f.suite.focusedRuns || [])[i] === f.suite.run || (f.suite.wholeSides || [])[i] === true);
const wholeSide = (f, i) => !finalsMayStart(f) && isSuite(f, i);
const UNREAD = (f) => (f.unread || []).map((said) => `the report ${said}`);
// The second PC is on for this task and has its clone of this repository (second-pc.mjs, read by sanad.mjs readFacts).
const usesSecondPc = (f) => Boolean(f && f.secondPc && f.secondPc.on && f.secondPc.folder);
const narrowSides = (c, f) => sidesOf(c).filter((s, i) => !wholeSide(f, i));
const wholeWaits = (c, f) => sidesOf(c).filter((s, i) => wholeSide(f, i)).map((s) => `the tests and the proof of ${s.name || 'tests'} wait for the last review: ${f.suite.mark ? `its test command is the whole suite (${s.test}). To run them now, name` : `no suite command is named, so its test command (${s.test}) may be the whole suite. To run them now, name the suite: ${tool(c, 'sanad.mjs')} start --repo ${p(c.repo)} --notes ${p(c.notes)} --suite "<the full suite command>" — and when they are the same, name`} the command of the changed test files: ${tool(c, 'sanad.mjs')} start --repo ${p(c.repo)} --notes ${p(c.notes)} --side ${s.name || '<name>'} -- <test command for the changed test files>`);
const wholeWaitLines = (c, f) => wholeWaits(c, f).map((text) => ({ text, plain: true }));
// The red check of each side: the new tests on the old code and on the fix, no break (red-proof.mjs --red-check).
const redLines = (c, f) => narrowSides(c, f).map((s) => ({ text: redLine(c, s) }));

// A side's proof line. On a path without the break plan
// (`breaks` false) it is the one-run proof: the old code red and the fix green, every new test red on the old code.
// With the break plan, --strict-tests too (2026-11-30, light path C, test 6 problem 12): a new test that fails neither
// on the old code nor under a caught break fails the proof that first runs it, by name, with its fix (a break whose
// mustFail names it); before, the proof passed and only the later pre-review found it. One side only (review,
// 2026-11-30): with a page and a server side each proof runs one folder's tests, and the other side's new tests would fail it.
function proofLine(c, side, breaks = true) {
  const strict = sidesOf(c).length === 1 ? ' --strict-tests' : '';
  return redProof(c, side, breaks ? ` --breaks ${note(c, 'breaks.json')} --then-green${strict}` : ' --then-green --strict-tests');
}
const redLine = (c, side) => redProof(c, side, ' --then-green --red-check');
function redProof(c, side, plan) {
  const files = side.fixFiles && side.fixFiles.length ? side.fixFiles.join(',') : 'FIX-FILES';
  const cwd = side.cwd ? ` --cwd ${p(side.cwd)}` : '';
  return `${tool(c, 'red-proof.mjs')} --repo ${p(c.repo)}${checkBase(c)} --old ${q(c.base)} --files ${q(files)}${plan} --log ${note(c, `proof-${side.name}.log`)}${cwd} -- ${side.test}`;
}
// The proof step's done test: an entry that ended PROVED on today's code, and on a path with the break plan one that ran breaks.
const proofDone = (f) => f.proof.done && (!breakPlan(f) || f.proof.withBreaks !== false);
// 2026-12-09 (the Big walk of the follow-up to PR #100): the proof passed on this code, yet an older proof entry still
// blocks it, and the break plan has not changed since that pass (sanad.mjs proof.oldStuck). The same proof gives the same
// answer, so it is not printed again: the reason is, with the command that adds a break. On the break plan the old code
// never counts, so a test the fix round added needs a break of its own that catches it. Only on the break plan: a path
// without one keeps its proof line as before.
const oldStuck = (f) => Boolean(f.proof && f.proof.oldStuck && !f.proof.done && breakPlan(f));
const oldBlockLines = (c, f) => [
  { text: `the proof passed on this code, but an older proof entry still blocks it: ${(f.proof.oldBlocking || []).map((b) => b.why).join('; ')}. The same proof gives the same answer. Each test named there needs a break of its own that catches it (on the break plan the old code never counts): add one for each, then the proof runs again`, plain: true },
  { text: `${tool(c, 'breaks.mjs')} add --breaks ${note(c, 'breaks.json')} --repo ${p(c.repo)} --file FILE --line N --put-file REPLACEMENT-FILE --must-fail TITLE` },
];
// The break plan's two lines (the breaks step, and a fix round where the plan became due after the review).
const breakLines = (c) => [
  { text: `${tool(c, 'breaks.mjs')} seed --breaks ${note(c, 'breaks.json')} --repo ${p(c.repo)} --base ${q(c.base)}` },
  { text: `${tool(c, 'breaks.mjs')} add --breaks ${note(c, 'breaks.json')} --repo ${p(c.repo)} --file FILE --line N --put-file REPLACEMENT-FILE --must-fail WORDS` },
];
// Review of light path A (2026-12-01, hole 4): the break plan is due and was never made (a risk signal after the review).
const lateBreaks = (f) => breakPlan(f) && !(f.has && f.has.breaks) && !lightLane(f);
// 2026-12-12 (owner, PR 2 item 4, D4: "After a fix, rerun only what the fix affects"). 2026-12-19 (1.6.3 item 2): a fix
// round runs no break at all now: the whole proof comes once, from the last re-check on (finalsMayStart). When a fix comes after
// that, the whole proof keeps each break the fix cannot affect (red-proof.mjs carriedOver), so only the affected ones run;
// the proof record "ready" reads is a whole proof's, as before.
// The commit the review before this one read: where the report of what a fix can affect starts.
const sinceReview = (f) => { const prev = f.pinAtHead ? (f.pins || [])[(f.pins || []).length - 2] : f.lastPin; return prev ? prev.ref || prev.commit || '' : ''; };
// 2026-12-15 (owner, 1.5.0 item 39: "after a change, rerun only what the change can affect: the proofs whose rule or code
// it touches, the tests of the touched files, the type check … The report shows what was rerun and what was skipped, with
// the reason"): the report of a round after a review, before its last round. rerun-scope.mjs decides "can affect" (same
// file or a direct importer; anything it is not sure about runs again) and prints one RERUN line and one SKIPPED line per
// reason for the proof's breaks and the test files, the type check (always) and the FINAL line: the whole proof and the
// full suite run once, on the final commit, from its last re-check on (finalsMayStart), before ready. '' when no review read an earlier commit.
const scopeLine = (c, f) => {
  const since = sinceReview(f);
  if (!since) return '';
  const proof = noProofStep(f) ? 'none' : !breakPlan(f) ? 'one-run' : finalsMayStart(f) ? 'now' : 'later';
  return `${tool(c, 'rerun-scope.mjs')} --repo ${p(c.repo)} --since ${q(since)} --proof ${proof}`;
};
const SCOPE_WHY = 'what this change can affect runs again, and nothing else: one RERUN line and one SKIPPED line per reason; the type check always runs again; the whole proof and the full suite run once, on the final commit, from the moment its last re-check starts';
// The owner's tests-only path: the switch is on and the change is tests only. It has no breaks and no proof step.
const lightLane = (f) => Boolean(f.testsOnly && f.switches && f.switches.testsOnlyLane);
const sidesOf =(c) => (c.sides && c.sides.length ? c.sides : [{ name: 'tests', cwd: '', test: 'TEST-COMMAND', fixFiles: [] }]);
// A side that holds pages (2026-11-25, the browser check): named like a page side, or tested by a page test runner.
// 2026-12-12 (Codex review PR 111 F17): or a side whose fix files hold a page file (a Razor view, a component, a page's
// markup or style), whatever its name and test runner: `--side server --fix-files Views/Home/Index.cshtml -- dotnet test`
// changes a page too.
const PAGE_FILE = /\.(?:cshtml|razor|aspx|ascx|master|html?|vue|svelte|[jt]sx|css|scss|sass|less)$/i;
const pageTestSide = (c) => (c.sides || []).some((s) => s && (/\b(?:page|pages|web|front(?:end)?|ui|client)\b/i.test(String(s.name || '')) || /\b(?:vitest|jest|playwright|cypress)\b/i.test(String(s.test || ''))));
export const pageSide = (c) => pageTestSide(c) || (c.sides || []).some((s) => s && Array.isArray(s.fixFiles) && s.fixFiles.some((f) => PAGE_FILE.test(String(f || ''))));
const listFlags = (c) => `--lines ${note(c, 'lines.md')} --check ${note(c, 'check.md')} --places ${note(c, 'places.md')} --siblings ${note(c, 'siblings.md')}`;
// --notes too (attack, 2026-11-23): only with it does --before-proof read the folder's break list and the task's test
// command, so the break plan check runs (or fails when no command is named).
// 2026-12-02 (test 7, problem 3): each printed check names the task's base, the one `next` and `ready` judge it by. With none
// the tool took origin/staging, and a task on another base ran every check on the wrong change.
const checkBase = (c) => (c.checkBase || c.base ? ` --base ${q(c.checkBase || c.base)}` : '');
const preReview = (c, extra = '') => `${tool(c, 'pre-review.mjs')}${extra} --repo ${p(c.repo)}${checkBase(c)} --was ${q(c.size || 'SIZE')} ${listFlags(c)} --notes ${p(c.notes)}`;
// A text-path change that adds or changes a test file has the proof steps too (f.textProof). The brief tool
// rejects a --proof-log file that is not there: the text path and the tests-only lane have no proof log.
const noProofStep = (f) => lightLane(f) || (f.lane === 'text' && !f.textProof);
// 2026-11-20 (timed task: a page proof and a server proof made two logs, the printed command named one): every proof
// log of the notes folder (proof*.log) that exists, one quoted --proof-log each (a folder name may hold a comma).
// Fix round: with no log on disk the option is left out, never a name of a file that is not there.
const proofLogs = (f) => (Array.isArray(f.proofLogs) ? f.proofLogs : []).map((l) => ' --proof-log ' + p(l)).join('');
const brief = (c, f, extra) => `${tool(c, 'review-brief.mjs')} ${extra} --repo ${p(c.repo)}${checkBase(c)} --out ${note(c, 'brief.md')} --ticket ${note(c, 'ticket.md')} --lines ${note(c, 'lines.md')} --check ${note(c, 'check.md')} --places ${note(c, 'places.md')}${(c.lane === 'text' && !f.textProof) || lightLane(f) ? '' : proofLogs(f)} --engine ${q(c.engine || 'claude')} --size ${q(c.size || 'SIZE')}`;
// 2026-11-25 (owner): the suite step says where its receipt goes, so the suite runs once (test 4: it ran twice).
// Review of light path A (2026-12-01, hole 2): with the suite left to CI, the gate reads the focused tests' receipt (a
// side's own test command through the evidence helper, on this tree); that run is the push guard's evidence check too.
// 2026-12-13 (owner, CI answer): the one CI line of the task (sanad.mjs suiteInCi: which, and why) heads the suite step.
// 2026-12-13 (Codex re-check r4, PR 110 F5): a text-only lane runs no suite at all: it says so, with no CI line and no
// "left to CI" (with "no" saved it said both). sanad.mjs ready and the PR text use the same words.
export const TEXT_NO_SUITE = 'none needed (text only): a text-only change runs no suite';
const textLane = (f) => f.lane === 'text' || f.lane === 'tiny';
// 2026-12-15 (owner, 1.5.0 item 41): "whenever the session waits on a background job for more than one minute, one status
// line says what it waits for, since when, and how long that job took last time. It updates in place, not as new lines. A
// job that passes twice its last time is named as "slow" with the one command to look at it. Nothing is stopped by this
// rule." The step that starts a job the session will wait on names the wait command and the line it prints.
// 2026-12-17 (owner, a general rule): "Sanad never waits in the foreground for a CI run, a remote check or a review while
// another part of the task is ready to move; the wait goes to the background and the next ready part starts at once."
// Printed with the wait command, with the parts of a split task, and with the CI wait after the push.
export const NO_FOREGROUND_WAIT = 'never wait in the foreground for a CI run, a remote check or a review while another part of the task is ready to move: the wait goes to the background and the next ready part starts at once';
export const waitStatusText = (c, job, mark) => {
  const wait = `${tool(c, 'wait-job.mjs')} "<its output file>" --job ${job} --repo ${p(c.repo)}`;
  return `waiting on it: ${mark ? `right after you start it, note its start once: ${wait} --started; then ` : ''}each time you wait, run ${wait} (Bash timeout 600000; run it again while it says the job still runs); ${NO_FOREGROUND_WAIT}. Past one minute of waiting each call prints one WAITING line (what it waits for, since when, how long it took last time), and a SLOW line with the one command to look at it once it has run twice its last time: show the WAITING line as your one progress line and update it in place each minute, never as a new line. Nothing is stopped by it`;
};
const ciLine = (f) => (!textLane(f) && f.suite.ciAnswer && f.suite.ciAnswer.line ? [{ text: ciLineOf(f.suite.ciAnswer.line, chosenRuns(f) || f.suite.none), plain: true }] : []);
// 2026-12-16 (Codex review PR 113, family 3): the old-failure credit is gone. A failing suite stays failed, as on main.
export const OLD_FAILURE_STEP = () => 'if the suite fails: it stays failed and blocks, whichever test fails; fix it, then run it again';
// 2026-12-17 (owner, D3 of the task after 1.6.0): "twice in this run the session tried to edit a file with a shell command
// and the policy guard refused it. The guard is right; the wasted try is the fault. Make the first try right: state the
// Edit-tool-only rule in the build step's own text that `next` prints, so no shell edit is attempted. No new check, no wait
// added." Printed by the build step and by each fix round.
export const EDIT_TOOL_ONLY = 'change a tracked file only with the Edit tool (a new file: the Write tool), never with a shell command (sed, node -e, a > or >> redirect, a heredoc, tee): the guard refuses a shell write, and the refused try is time lost';
export const PARTS_WHY = `only when the plan has more than one part (a PR, or a piece of one): give each part the files it touches, from the places list; show its ▸ parts line to the owner as it is and ask nothing; start each part of "running now" at once, each in its own git work tree (the START PART line), and a waiting part only once the part it waits for has its commit: after each part's commit run it again with --done "<the parts with a commit, the newest last>"; ${NO_FOREGROUND_WAIT}`;
const suiteLines =(c, f) => (f.suite.ci
  ? [...ciLine(f), { text: textLane(f) ? TEXT_NO_SUITE : `left to CI: ${f.suite.ci}`, plain: true },
    ...(f.suite.focused ? [] : wholeWaits(c, f).length ? wholeWaitLines(c, f) : [{ text: `the focused tests, once, through the evidence helper, on this tree: ${f.suite.focusedRun || `first name the test command: ${tool(c, 'sanad.mjs')} start --repo ${p(c.repo)} --notes ${p(c.notes)} --side <name> -- <test command>`}`, plain: true },
      { text: `its receipt goes in ${note(c, 'evidence')} (the spec's outputRoot)`, plain: true }])]
  // 2026-12-19 (owner, 1.6.3 item 2), 2026-12-22 (addition U): not before the last re-check has started (finalsMayStart).
  : !finalsMayStart(f) ? [...ciLine(f), finalsWait(f)]
  // No test of the suite reads this change: only the side's own tests are still due.
  : f.suite.none ? [...ciLine(f), { text: f.suite.choice, plain: true }, { text: 'say that choice to the owner in one line', plain: true },
    ...(f.suite.focused ? [] : (f.suite.focusedRuns && f.suite.focusedRuns.length ? f.suite.focusedRuns : f.suite.focusedRun ? [f.suite.focusedRun] : []).map((text) => ({ text })))]
  : [...ciLine(f),
    // 2026-12-19 (owner, 1.6.3 item 4): which tests of the suite run, and why, in one line (suite-choice.mjs).
    ...(f.suite.choice ? [{ text: f.suite.choice, plain: true }, { text: 'say that choice to the owner in one line', plain: true }] : []),
    // 2026-12-15 (owner, 1.5.0 item 31): the suite runs in the background while the session goes on with work that is not
    // heavy; on one PC it takes this PC's heavy-job lock and core limit (evidence.mjs), so it never runs beside another
    // heavy job. It still runs before ready, and a failed run still blocks.
    { text: `${chosenRuns(f) ? 'the chosen tests of the suite' : 'the full suite'}, once, through the evidence helper, on this tree: ${f.git.tree ? f.git.tree.slice(0, 10) : 'commit first'} — start it in the background (run_in_background) and go on with work that is not heavy; it holds this PC's heavy-job lock and core limit, so no proof or test run starts beside it but the proof the round started with it; wait for it (wait-job.mjs) only when the next step needs its result`, plain: true },
    // 2026-12-15 (owner, 1.5.0 item 46); 2026-12-16 (Codex review PR 113, family 4, round 3): a run on code that changed is
    // found by its own receipt at its end and run again by the tool (stale-run.mjs).
    { text: 'if the code it covers changes while it runs, the run goes on to its end; its own receipt (the code at its start and at its end) keeps its result from counting, and the tool runs it again on the new code in the same job (STALE RUN); keep waiting on the same job', plain: true },
    { text: waitStatusText(c, 'suite', false), plain: true },
    // 2026-12-15 (owner, 1.5.0 item 40): an old failing test never stops the work; the tool, not the builder, checks it.
    { text: OLD_FAILURE_STEP(c), plain: true },
    f.suite.mark
      ? { text: chosenRuns(f) ? `each receipt goes in ${note(c, 'evidence')} (the spec's outputRoot)` : `its receipt goes in ${note(c, 'evidence')} (the spec's outputRoot), with the command the task names: ${f.suite.mark}`, plain: true }
      : { text: `first name the suite command: ${tool(c, 'sanad.mjs')} start --repo ${p(c.repo)} --notes ${p(c.notes)} --suite "<the full suite command>"; its receipt goes in ${note(c, 'evidence')}`, plain: true },
    // 2026-11-30 (part D review): the exact evidence command as a command line, so the worker's brief carries it.
    ...(f.suite.mark ? suiteRuns(f).map((text) => ({ text })) : [])]);
// The suite's commands due now: the chosen ones (sanad.mjs fillSpecs, f.suite.runs), else the whole suite's.
const chosenRuns = (f) => Boolean(f.suite.mark && Array.isArray(f.suite.runs) && f.suite.runs.length);
const suiteRuns = (f) => (f.suite.none ? [] : chosenRuns(f) ? f.suite.runs : f.suite.run ? [f.suite.run] : []);

// The three steps that failed most in test 4, before the checks (2026-11-25): the places list refreshed for the changed
// code, one commit, and each test tagged with its check line and quoting its ticket line.
// The text lane and the tests-only lane keep no places list, so they get no refresh line.
const refreshLine = (c) => `${tool(c, 'places.mjs')} --refresh ${note(c, 'places.md')} --repo ${p(c.repo)} --add-changed --base ${q(c.base)}`;
const prepLines = (c, f) => {
  const places = !((f.lane || c.lane) === 'text' || lightLane(f));
  return [
    ...(places ? [{ text: `before the checks: 1) the places of the changed code: ${refreshLine(c)}, then close each open place`, plain: true }] : []),
    { text: `${places ? '2)' : 'before the checks: 1)'} one commit on the base: the git add line that ${tool(c, 'stage.mjs')} --repo ${p(c.repo)} prints (every file named; never git add -u, -A or .), then git -C ${p(c.repo)} commit -m MESSAGE (each fix: git -C ${p(c.repo)} commit --amend --no-edit). Keep the folder written out: a variable or a cd opens a question on the user's screen`, plain: true },
    { text: `${places ? '3)' : '2)'} each new test has its [Cn] tag in its title and quotes its ticket line word for word in a comment above it (the ticket-quote check reads the exact words)`, plain: true },
  ];
};

// 2026-11-29 (owner, task 4): small printed steps for the faults that made test 5's checks fail.
// Item 8: a package folder of a new work tree with no installed packages, or one that lacks a package of its lock.
// A command line holds only the command, so it pastes whole into a shell; its note is the plain line after it.
const withNote = (command, why) => [command, { text: why, plain: true }];
/** The install lines of a list of { dir, command }, as the steps print them and as a round runs them (run-steps.mjs). */
export const installText = (i) => `cd ${p(i.dir)} && ${i.command}`;
const installLines = (f) =>(Array.isArray(f.installs) ? f.installs : []).flatMap((i) => withNote({ text: installText(i) }, 'packages are missing in this work tree: install them before the first check'));
// 2026-12-12 (owner, PR 2 item 3, D3: "Break runs use one warm built copy and run in parallel"): the proof's kept copies are
// brought to the tree and built once, at the start, on one PC too (before, only with a second PC). With the second PC, its
// server sides as before; on one PC, every named side (red-proof.mjs --warm builds a copy only for a command it can
// compile-check, and leaves the others ready, unbuilt). A copy stays per worker where the build tool hashes its folder
// (MSBuild): "one copy" is read as built once and reused.
const warmSides = (c, f) => (c.sides || []).filter((s) => s && s.test && (!(f.switches && f.switches.remoteHost) || s.server));
const warmLine = (c, s) => ({ text: `${tool(c, 'red-proof.mjs')} --repo ${p(c.repo)} --warm${s.cwd ? ` --cwd ${p(s.cwd)}` : ''} -- ${s.test}`, background: true });
// 2026-12-13 (Codex re-check r2, PR 110 F9): a side's test command run directly in Git Bash, whose program is a .bat or
// .cmd (gradlew.bat, mvnw.cmd in the repository), ended 127: bash does not look in the folder. On Windows (c.platform: a
// test gives its own) it starts through the Windows helper (win-command.mjs, `node win-command.mjs -- <words>`); every
// other command and platform as before.
const firstWord = (s) => (Array.isArray(s.testCommand) && s.testCommand.length ? String(s.testCommand[0]) : (/^\s*(?:'([^']*)'|"([^"]*)"|(\S+))/.exec(String(s.test || '')) || []).slice(1).find((w) => w !== undefined) || '');
const directTest = (c, s) => ((c.platform || process.platform) === 'win32' && /\.(?:cmd|bat)$/i.test(firstWord(s)) ? `${tool(c, 'win-command.mjs')} -- ${s.test}` : s.test);
// The repository's build command as the project record (project.mjs) saved it, or ''.
function buildCommand(c) {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(repoKey(c.repo).key), 'utf8'));
    return r && r.commands && typeof r.commands.build === 'string' ? r.commands.build.trim() : '';
  } catch { return ''; }
}
// 2026-12-12 (owner, PR 2 item 9, D9: "Prepare tests and build while the owner reads the plan"): the plan step names the
// jobs to start in the background in the message that shows the plan: warm the proof's copies, build, write the test
// brief. Nothing waits on them; a build is incremental (never a clean rebuild).
const planBackground = (c, f) => {
  const build = buildCommand(c);
  const warm = warmSides(c, f);
  return [
    { text: 'while the owner reads the plan, start these in the background, in the message that shows it; nothing waits on them:', plain: true },
    // Review F15: the start step already warmed the second PC's sides; the plan names them once, on one PC.
    ...(warm.length && f.switches && f.switches.remoteHost ? [{ text: 'the proof\'s copies on the second PC: warmed by the start step\'s background line', plain: true }]
      : warm.length ? warm.map((s) => warmLine(c, s)) : [{ text: `the proof's copies are warmed once a side's test command is named (${tool(c, 'sanad.mjs')} start --side <name> -- <test command>), then: ${tool(c, 'red-proof.mjs')} --repo ${p(c.repo)} --warm -- <test command>`, plain: true }]),
    // Review F2 (2026-12-12): the build is a heavy job: it holds this PC alone through the lock's own command (one quoted
    // word, run by bash), so it never runs beside a proof or a test run. The build tool's own incremental build, no clean.
    // 2026-12-20 (1.6.4 item 3): with the second PC in use, no build starts on this PC; the checks build there.
    usesSecondPc(f) ? { text: 'the build runs on the second PC with the checks; none starts on this PC', plain: true } : build ? { text: `cd ${p(c.repo)} && ${tool(c, 'test-machine-lock.mjs')} run -- ${q(build)}`, background: true } : { text: 'no build command is saved for this repository (project.mjs detect finds one); the proof\'s copies build themselves', plain: true },
    { text: `write the test brief now, for the ${worker(c)} that writes the tests at the go: from ${note(c, 'lines.md')} and ${note(c, 'check.md')}, with the rules of the tests-fix step; save it as ${note(c, 'test-brief.md')}`, plain: true },
  ];
};
// 2026-12-12 (owner, PR 3 item 6, D8): a page change with no browser accounts record, never asked (browser-check.mjs
// browserState: record false, asked not true), asks once, at the plan stop: the app's address and one test account per
// role. A decline is saved too (`accounts --none`), so it is asked once only. A password is never asked in the chat: the
// record names an environment variable that holds it, or a local test password.
// 2026-12-13 (owner, rules 3 and 4): the same question asks for the signed-in marker (a text shown only once signed in:
// the only proof of a sign-in), and a decline is saved only when the owner's whole message is one of the fixed declines.
const browserDeclined = (f) => Boolean(f && f.browser && f.browser.record === false && f.browser.asked === true);
const browserAsk = (c, f) => (pageSide(c) && f && f.browser && f.browser.record === false && f.browser.asked !== true ? [
  // 2026-12-13 (Codex re-check r2, PR 111 F3): the question names the marker rule the check uses (MARKER_RULE).
  { text: `BROWSER ACCOUNTS: the change touches a page and no browser accounts are saved for this repository. Ask once, in the plan: the app's address, and one test account per role (its user name, and the name of an environment variable that holds its password, or a local test password); never a real password in the chat. In the same question: a text the app shows only once signed in (the signed-in marker; without it no sign-in is proven): ${MARKER_RULE}`, plain: true },
  ...withNote({ text: `${tool(c, 'browser-check.mjs')} accounts --repo ${p(c.repo)} --url <address> --role "<Role>=<user name>" --password-env <VARIABLE> --signed-in-text "<text shown only once signed in>"` }, 'save the answer with it: one --role per role; --password <test password> in place of --password-env for a local test password; --signed-in "<CSS selector>" in place of --signed-in-text for an element; it saves under the state folder, never in the repository'),
  ...withNote({ text: `${tool(c, 'browser-check.mjs')} accounts --repo ${p(c.repo)} --none --words "<the owner's whole message>"` }, `only when the owner's whole message is one of the fixed declines (${declineList()}): it is saved, so the plan does not ask again, and the browser check is then "not done"; any other words change nothing`),
] : []);
// 2026-12-12 (owner, PR 2 item 7, D7: "A clash with a linked ticket is raised at the plan stop"): the plan step names every
// ticket the task's ticket links to, and a clash when one names a place or a behaviour of this task (linked-tickets.mjs).
const linkedPlanLines = (c) => linkedLines(readLinked(c.notes), c.notes).map((t) => ({ text: t, plain: true }));

// Item 2: a task with no ticket ID is marked before the commit check asks for one.
// 2026-12-11 (owner, PR 1 item 8): f.ticket.required is the commit check's own rule (check-commits.mjs ticketRule, read
// by sanad.mjs readFacts). Ticket text with no ID asks for no ID, so the mark is printed only when
// `git config sanad.ticketRequired true` asks for an ID on every task.
const noTicketLines = (c, f) => (f.ticket && f.ticket.required && !f.ticket.marked && f.ticket.hasId === false
  ? withNote({ text: `${tool(c, 'lines.mjs')} --no-ticket --repo ${p(c.repo)}` }, 'the ticket text holds no ticket ID, and git config sanad.ticketRequired is true: mark the task now, or the commit check asks for one') : []);
// Item 22: the proof's test command is named before the first pre-review (its break plan check needs it).
const sideLines = (c) => (c.sides && c.sides.length ? [] : [
  { text: `${tool(c, 'sanad.mjs')} start --repo ${p(c.repo)} --notes ${p(c.notes)} --side <name> --fix-files <the files of the fix, a,b> [--cwd <the side's folder, full path or inside the repo>] -- <test command for the changed test files>` },
  { text: 'name the proof\'s test command first: the break plan check of the first pre-review needs it', plain: true }]);
// Item 23 (a page suite ran once before the review) is gone: 1.6.3 item 2 wins, no full suite runs before the last review
// has passed (reviewPassed). The suite command is still named in time: the suite step asks for it when none is set.

// 2026-12-08 (owner, last fix part 2, A2): the plan's place block, once places.md is closed. Its names come from the
// files (f.plan.block, read by plan-places.mjs), never typed here. The save command keeps what the owner says go to.
const planLines = (c, f) => (f && f.plan && f.plan.closed && f.plan.block.length ? [
  ...f.plan.block.map((l) => ({ text: '  ' + l, plain: true })),
  ...withNote({ text: `${tool(c, 'plan-places.mjs')} --save --notes ${p(c.notes)}` }, 'run it when you show the plan: it saves these places, so a place added after the go gets its safe default and is recorded, never added silently'),
] : []);
// 2026-12-13 (owner, CI answer): "at the first plan stop Sanad asks the owner once, "Does this repository's CI run the full
// test suite on every pull request? yes or no", and saves it per repository and machine (git config sanad.suiteInCi)."
// The plan carries the task's CI line, and the question, word for word, only while no answer is saved; the owner's reply
// is saved by `sanad.mjs ci-answer` from the owner's own typed words, never typed by the builder into git config.
const ciPlanLines = (c, f) => {
  const a = f && f.suite && f.suite.ciAnswer;
  if (!a || !a.line) return [];
  return [{ text: a.line, plain: true }, ...(a.ask ? [
    // 2026-12-13 (PR 110 F1, safe by default): the question is a message of its own, holding nothing else; a reply to a
    // message that also asks for the go is not saved (notes.mjs ownerAnswered).
    { text: `ASK the owner once, after the plan's go, as a message of its own that holds only these words: ${a.ask}`, plain: true },
    { text: `${tool(c, 'sanad.mjs')} ci-answer --repo ${p(c.repo)} --notes ${p(c.notes)} --words "<the owner's whole reply, as typed>"` },
  ] : [])];
};
// After the go (the size is saved): each place added since the saved plan, with its safe default and the command that
// records it (PR 2 item 5, D5: never asked mid-task).
const planAsks = (f) => (f && f.plan && f.has && f.has.size && Array.isArray(f.plan.asks) ? f.plan.asks : []);

// True when the ticket text file exists and holds no ticket ID (a word like ABC-123): the task has no ticket.
const noTicketText = (file) => {
  try { return ticketIdsIn(fs.readFileSync(file, 'utf8')).length === 0; } catch { return false; }
};

// 2026-12-15 (owner, 1.5.0 items 1, 5, 7, 38): the plan's fixed shape, in this order. Item 1: what the owner did not ask
// for is listed apart, each line with what breaks without it, built only on his yes, and shown before the experts start.
// Item 5: his task in his words, per PR what it does and which part of the task it serves, then one question. Item 7: a
// design choice is asked here, with no estimate in human hours. Item 38: what the change needs outside the repository.
export const PLAN_SHAPE = Object.freeze([
  'PLAN SHAPE (fixed, in this order; plain words, every term explained in a few words; in the owner\'s language):',
  '1. TASK: the owner\'s task in his own words, quoted as he wrote it, never retold',
  '2. per PR, two lines: "PR k — does: <one line>" and "PR k — serves: <which part of the task, in his words>"; a task of one PR has one pair',
  // 2026-12-15 (owner, 1.5.0 item 47): "A test that puts work on the team is an addition." Tests and checks are on this
  // list too; one that makes later changes by others fail unless they update a list, a snapshot or a count carries one
  // ASKS OF THE TEAM line. Nothing reads or guesses which tests are pinned: the builder names it, the owner says yes.
  '3. ADDED BY ME: each change the owner did not ask for, one line each with what breaks if it is left out (or: none). A line is built only after his yes to it. The owner sees this list before any expert starts: on a Big task, put it to him before /braintrust runs; an expert\'s or reviewer\'s own idea beyond the task never joins it, it goes to the end list. Tests and checks count too: a test or check that makes a future change by other people fail unless they update a list, a snapshot or a count (a pinned list of every route, say) is always on this list, with one line "ASKS OF THE TEAM: <what every later change by others must update, or the suite fails>"; a test that covers new code by reading the code itself needs no such line',
  '4. WHAT THIS CHANGE RESTS ON: one line for each thing the change depends on and does not itself create: what a real outside system sends, stores or accepts (another service, an identity provider, a database, a queue, a file format, a browser); what the existing code or data really does today, where the design relies on it; what must happen outside the repository for the change to work (a setting or secret, a server or database step, another team\'s change), with who does it; what the owner said or implied about how the team works (how they deploy, who reviews, what they will not do). Each line is "checked", with the real sample or file it was checked on, or "not checked", with what breaks if it is wrong. Before proposing anything new outside the repository, say what already exists that could serve. No code is written on a "not checked" line that the whole change rests on: check it first, or ask in this plan',
  // 2026-12-15 (owner, 1.5.0 item 48): an outside reviewer found a password in the final error text after the retries ran
  // out; the last failure of the retried job was never tried, and the secret still travelled in the job's data.
  '5. WHAT THIS CHANGE PROMISES: each promise as a plain line ("X never appears in Y", "only Z may do W"), each with at least one test. For a value that must stay hidden or a rule that must always hold, list every path the value or the request travels: memory, queue or job data, logs, error reports, responses, and each failure path to its end (first failure, each retry, retries run out, timeout, crash); a path with no test is named "not tested" at the plan stop. The preferred design is the one where the value does not travel at all. One reviewer, the promise breaker, gets only the final code and these promises, runs beside the other reviewers, and a broken promise blocks "ready"',
  '6. a design choice, when there is one, is asked here, never later: each design in lines of code, new tables, new settings and what it risks; no estimate in human hours in any question',
  // 2026-12-15 (owner, items 5 and 6, addition): the plan stop asks through MY RECOMMENDATIONS, each with its answer.
  '7. QUESTIONS: each one with the answer I recommend, saying what happens on yes and what happens on no, so the owner can reply "yes to all"',
]);
// 2026-12-16 (Codex review PR 113, family 22): plan.md holds each item of the shape above under its own heading, written
// "## <HEADING>" with text under it (for an item with nothing, one line that says so). plan-stop.mjs refuses a plan.md
// that lacks one; it reads only that each heading is there once with text under it, never what the text means.
export const PLAN_HEADINGS = Object.freeze(['TASK', 'PR PLAN', 'ADDED BY ME', 'WHAT THIS CHANGE RESTS ON', 'WHAT THIS CHANGE PROMISES', 'DESIGN CHOICE', 'QUESTIONS']);

// 2026-12-15 (owner, 1.5.0 items 5 and 6, an addition after a real plan stop of about 45 lines that he could not read):
// the chat shows only the short plan in fixed sections; the shape above is the full plan file. plan-stop.mjs checks the
// short plan's form and prints it; it never reads what a line means.
const planChatLines = (c) => [
  { text: `the shape above is the FULL plan: write it in ${note(c, 'plan.md')}, each of its seven items under its own heading, in this order: ${PLAN_HEADINGS.map((h) => `"## ${h}"`).join(', ')}, each with text under it (for an item with nothing, one line that says so). The chat shows only the SHORT plan: write ${note(c, 'plan-short.md')} with these six headings, each as "## <HEADING>", in this order: WHAT I WILL DO, WHAT CAN STOP IT, WHAT BREAKS ON DEPLOY, NOT CHECKED, ADDED BY ME (NEEDS YOUR YES), MY RECOMMENDATIONS; under each one or two short "- " lines in the owner's language (none when there is nothing), each recommendation a question with the answer I recommend; no file names, line numbers, short codes or tool names in them`, plain: true },
];
// 2026-12-16 (Codex review PR 113, family 22): the plan stop is printed after the rests-on and promises checks (--plan), and
// plan-stop.mjs runs both itself on the files as they are now: it prints nothing while one of them does not pass.
const planStopLines = (c) => withNote({ text: `${tool(c, 'plan-stop.mjs')} show --notes ${p(c.notes)}` }, 'send exactly the lines it prints and nothing else, under the LANE line when the size command printed one: the size with its one-line reason first, each section with at most two lines, then every requirement line of the ticket with how it will be covered (it makes both itself; a ticket line with no check refuses the plan), "nothing" for an empty one, the reply line, the full plan file\'s path, then the plan question "Go with this plan?", which it saves for the plan, so his short yes answers it; it writes that file with the rest. It refuses, and names what is missing, while plan.md lacks a heading or the rests-on or promises check above does not pass');

// 2026-12-15 (owner, 1.5.0 item 38): the section "What this change rests on" is the planner's own plain lines in
// <notes>/rests-on.md; rests-on.mjs checks only that it is there, that every line has one of the two marks, and that no
// line the whole change rests on is "not checked" when coding starts. It never reads the lines' meaning.
const restsOnPlanLines = (c) => [
  { text: `write the section in ${note(c, 'rests-on.md')}: first line "# What this change rests on", then one line per thing: "- [rests on it] <what> | checked: <the real sample or file>" or "- <what> | not checked: <what breaks if it is wrong>" ("[rests on it]" only on a line the whole change rests on); the full plan file carries these lines, the short plan only what is not checked`, plain: true },
  ...withNote({ text: `${tool(c, 'rests-on.mjs')} check --notes ${p(c.notes)} --plan` }, 'it checks only that the section is there and that every line has one of the two marks; a line the whole change rests on that is not checked is named for the owner, and code waits for it'),
];
const restsOnCodeLines = (c, f) => {
  const r = f.restsOn || { errors: [], blocking: [] };
  return [
    { text: r.errors && r.errors.length
      ? 'STOP before any code: the section "What this change rests on" is missing or does not read plainly; write it as the plan step says'
      : `STOP before any code: ${r.blocking.map((l) => `L${l.n}`).join(', ')} — the whole change rests on ${r.blocking.length === 1 ? 'it' : 'them'} and ${r.blocking.length === 1 ? 'it is' : 'they are'} not checked. Check each on a real sample or file and mark it "checked: <that sample or file>", or ask the owner in the plan; then run the check again`, plain: true },
    { text: `${tool(c, 'rests-on.mjs')} check --notes ${p(c.notes)}` },
  ];
};
// 2026-12-15 (owner, 1.5.0 item 48): the promises are the planner's own plain lines in <notes>/promises.md; promises.mjs
// checks only their marks (a test on each promise, every path of a hidden value or an always-rule, each path tested, not
// tested, or not travelled). It never reads what a line means.
const promisesPlanLines = (c) => [
  { text: `write the promises in ${note(c, 'promises.md')}: first line "# What this change promises", then one line per promise: "- <promise> | test: <the test that proves it>"; for a value that must stay hidden write "- [hidden] …", for a rule that must always hold "- [always] …", each followed by one indented line per path: "  - path: <name> | test: <the test>", "| not tested" or "| does not travel: <why>", with every one of these names: memory, queue or job data, logs, error reports, responses, first failure, each retry, retries run out, timeout, crash. Prefer the design where the value does not travel at all`, plain: true },
  ...withNote({ text: `${tool(c, 'promises.mjs')} check --notes ${p(c.notes)} --plan` }, 'it checks only the marks; it prints the path list for the plan, and each path with no test is named at the plan stop under NOT CHECKED'),
];
const promisesCodeLines = (c) => [
  { text: 'STOP before any code: the promises are missing or do not read plainly; write them as the plan step says', plain: true },
  { text: `${tool(c, 'promises.mjs')} check --notes ${p(c.notes)}` },
];
const designChangeLines = (c) => withNote({ text: `${tool(c, 'rests-on.mjs')} design-change --notes ${p(c.notes)} --what "<the change of design>" --line <n|none>` }, 'only when the design changes after coding began: it records the change with the line of "What this change rests on" that would have caught it (none: the section missed it), and the task report names it');

// 2026-12-15 (owner, 1.5.0 item 43): "when the approved plan lists the behaviours as plain lines (each line: given, when,
// then), two workers start together from that same list … When the plan has no such list, or a behaviour line is unclear,
// the task takes today's path with one worker." The planner writes <notes>/behaviours.md; behaviours.mjs (read by sanad.mjs
// as f.behaviours) checks only that the file is there and that every line has the three literal parts, none empty. It never
// judges whether a line is clear enough.
const behaviourPlanLines = (c) => [
  { text: `write the behaviours in ${note(c, 'behaviours.md')}, one plain line each: "B1. given <the state before> when <the act> then <what must be true after>" (the three words in lower case, in that order, each with words after it); show them in the plan. With every line in that form, the code and the tests are written by two workers together; without the file, or with one line that lacks a part, by one worker`, plain: true },
  ...withNote({ text: `${tool(c, 'behaviours.mjs')} check --notes ${p(c.notes)}` }, 'it checks only the form of each line; it never judges whether a line is clear enough'),
];
const twoWorkers = (f) => Boolean(f && f.behaviours && f.behaviours.ok && Array.isArray(f.behaviours.lines) && f.behaviours.lines.length);
// The two-worker start: the code worker and the test worker start together in one message, from the same list.
const twoWorkerLines = (c, f) => [
  { text: `TWO WORKERS: the plan lists ${f.behaviours.lines.length} behaviour line(s) in ${note(c, 'behaviours.md')}, each with given, when and then: start both workers together, in one message, from that same list. The code worker (you: behaviour code is Opus's) writes only the product code; the test worker, a ${worker(c)}, writes only the tests; in separate files: no file is written by both. The test worker's brief carries the list (B1..B${f.behaviours.lines.length}), the ticket lines and the check lines, never the code. They meet at the first test run (the new tests on the new code): a test that fails there is settled against its plan line Bn, never against either worker's reading: the side that differs from the line's given, when or then changes`, plain: true },
];
const oneWorkerLine = (f) => ({ text: `ONE WORKER: ${f && f.behaviours ? f.behaviours.why || 'the behaviour list was not read' : 'the behaviour list was not read'}; today's path below`, plain: true });

// 2026-12-15 (owner, 1.5.0 item 44): "the reviewers start on the product code as soon as it compiles and its first tests pass,
// while the remaining tests and the proofs are still being written. Their findings are fixed as they arrive. Whatever changes
// after a reviewer read it goes back to that reviewer as a diff only (item 3). The final reviewer still reads the final
// commit." The first round's review is early when, on this commit, the builder's own read is recorded and a passing test
// run is recorded on this very tree (the focused tests through the evidence helper), and the proof is not done yet. The
// same review step pins it (review-brief.mjs --pin --early: the same seats, a read-only copy on every size, so the remaining
// tests are written while the reviewers read); the fix round sends what changed after their read as the re-check's diff
// only, once they reported; the last round and the push guard stay as they are.
// 2026-12-22 (second read of 1.6.5, an early review before the database report): the first review and its pin wait for the
// Database optimizer's report too (databaseSeat): once a review is pinned, nothing asks for that report any more.
const seatWaits = (f) => Boolean(f && f.dbSeat && !f.dbSeat.ok);
export const earlyStart = (f) => Boolean(f && !f.quick && !seatWaits(f) && !(f.pins && f.pins.length) && f.git && f.git.clean && f.git.ahead > 0
  && f.git.head && f.selfRead === f.git.head && f.suite && f.suite.focused && !proofDone(f));
// An early round whose reviewers have not all reported yet, while HEAD moved on: its re-check waits for them.
export const earlyReading = (f) => Boolean(f && f.lastPin && f.lastPin.early === true && !f.pinAtHead && f.reviewSeats
  && Number(f.reviewSeats.have) < Number(f.reviewSeats.need));
const pinFlag = (f) => (earlyStart(f) ? '--pin --early' : '--pin');
// The tests-fix step's line: how the review starts before the last test ("go quick" has no review).
const earlyReviewLines = (c, f) => (f && f.quick ? [] : [
  { text: `EARLY REVIEW: as soon as the product code compiles and its first tests pass, commit them (the product code and those tests), record your own read (sanad.mjs self-read), and run those tests once through the evidence helper, so a passing run is recorded on that tree: ${f && f.suite && f.suite.focusedRun ? f.suite.focusedRun : `first name the side's test command: ${tool(c, 'sanad.mjs')} start --repo ${p(c.repo)} --notes ${p(c.notes)} --side <name> -- <test command>`}. The review then starts on that commit (the review step prints review-brief.mjs --pin --early: the same seats, a read-only copy), while you write the remaining tests and the proofs; fix each finding as it arrives, test first; whatever changes after the reviewers read goes back to them as a diff only (the fix round's re-check); the final reviewer still reads the final commit`, plain: true },
]);
const EARLY_WAIT = (f) => `the re-check waits: the early review of round ${f.lastPin.round} has not reported yet (${f.reviewSeats.have} of ${f.reviewSeats.need}); once it has, whatever changed after its read goes back to it as a diff only, with the command this step then prints; fix each finding as it arrives, test first`;

// `unknown` marks a step that no saved record can show as done (a chat line, a list that could not be read).
// A line is { text, background?, plain? }. `background` is for the host's own background run; `plain`
// is a line to read or to do, not a command. The driver starts none of them.
export const STEPS = [
  { id: 'start', loop: 'Step 1, items 1-2', lanes: ALL,
    done: (f) => f.has.lines,
    lines: (c, f) => [
      // 2026-12-11 (owner, PR 1 item 8): --no-ticket only where the commit check would ask for an ID (f.ticket.required,
      // check-commits.mjs ticketRule); ticket text with no ID asks for none.
      { text: `${tool(c, 'lines.mjs')} --from ${p(c.ticket || `${c.notes}/ticket-text.md`)} --out ${note(c, 'lines.md')}${f.ticket && f.ticket.required && !f.ticket.marked && noTicketText(c.ticket || `${c.notes}/ticket-text.md`) ? ` --no-ticket --repo ${p(c.repo)}` : ''}` },
      // 2026-11-29 (owner, task 4 item 2): before the ticket text is saved the tool cannot tell; the step says it.
      // 2026-12-11 (PR 1 item 8): with no ticket text an ID is asked for only under sanad.ticketRequired true.
      ...(f.ticket && f.ticket.required && f.ticket.hasId === null && !f.ticket.marked ? [{ text: `a task with no ticket ID (no word like ABC-123): add --no-ticket --repo ${p(c.repo)} to that line, now; git config sanad.ticketRequired is true, so the commit check asks for an ID otherwise`, plain: true }] : []),
      ...installLines(f),
      // 2026-11-30 (part D review): the test machine script reads its settings from git config in the shell folder: it
      // starts in the task repository, so another project's host or database is never used.
      ...(f.switches.remoteHost ? [{ text: `cd ${p(c.repo)} && bash ${p(`${REMOTE_DIR}/remote-preflight.sh`)} --connect`, background: true }] : []),
      ...(f.switches.remoteHost && sidesOf(c).some((s) => s.server) ? [{ text: `cd ${p(c.repo)} && bash ${p(`${REMOTE_DIR}/remote-preflight.sh`)} --db`, background: true }] : []),
      // 2026-12-12 (owner, PR 2 item 3): the warm copies on one PC too (warmSides). Review F15: printed once — with a
      // second PC here, as before PR 2 (its server sides); on one PC by the plan step only (planBackground).
      ...(f.switches && f.switches.remoteHost ? warmSides(c, f).map((s) => warmLine(c, s)) : []),
      // 2026-11-28 (owner, batch b task 3; test 4: 6 minutes reading and planning, then 2.5 on places and the second look,
      // one after another): the places search and the second look run while the builder reads.
      // 2026-12-12 (owner, PR 2 item 8): sanad.lateCheckLines is retired: the second look never waits for check.md.
      { text: 'side by side: while you read the ticket and the code, the START command below runs the places search from the ticket\'s names; when places.md exists, launch the second look at once; the check lines and the plan wait for both answers, before any code' +
        // 2026-11-28 (owner, batch c task 4): on Small and Medium the second look judges the design too, so it needs it.
        (['small', 'medium'].includes(f.lane) ? '; on this size write design.md while the search runs: the second look gets the places list and the design together' : ''), plain: true },
    ] },
  { id: 'places', loop: 'Step 1, item 4', lanes: CODE, light: true, beside: 'start',
    done: (f) => f.has.places,
    lines: (c) => [{ text: `${tool(c, 'places.mjs')} --repo ${p(c.repo)} --names NAMES --data DATA --out ${note(c, 'places.md')}` },
      // 2026-11-25 (owner, test 4): the same value shown by another path was missed; the data search lists it.
      { text: 'DATA: the field, property or text key the change shows or writes, as <owner>.<field> (user.roles, enums.roles); leave --data out only when the change touches no data', plain: true }] },
  { id: 'check-lines', loop: 'Step 1, item 5', lanes: CODE, beside: 'second-look',
    done: (f) => f.has.check,
    lines: (c) => [{ text: `${tool(c, 'lines.mjs')} --seed-check --notes ${p(c.notes)}` }] },
  { id: 'second-look', loop: 'Step 1, item 6', lanes: CODE, light: true, beside: 'check-lines',
    // Due with the check lines (2026-12-12, PR 2 item 8: sanad.lateCheckLines, which made it wait for check.md, is retired).
    done: (f) => f.has.siblings,
    lines: (c, f) => [
      // 2026-11-28 (owner, batch c task 4): on Small and Medium the design is judged before any code. Big keeps its two
      // designers and the boss's choice; a tiny change has no design step.
      ...(['small', 'medium'].includes(f.lane) ? [{ text: `first write ${note(c, 'design.md')}: the design in three lines, then NOT: <one way you turned down> — <why, in one line>`, plain: true }] : []),
      // 2026-11-28 (owner, notes 24-25): the saved size goes to the second look, so it asks the design on Small and
      // Medium always and never on Big.
      { text: `${tool(c, 'siblings.mjs')} --brief --notes ${p(c.notes)} --repo ${p(c.repo)}${['tiny', 'small', 'medium', 'big'].includes(f.size) ? ` --size ${f.size}` : ''}` },
      { text: 'launch the LAUNCH line it prints, save the answer as siblings-report.md', plain: true },
      // --record reads only the notes folder (siblings.mjs refuses --repo with it): no shell folder is read.
      { text: `${tool(c, 'siblings.mjs')} --record ${note(c, 'siblings-report.md')} --notes ${p(c.notes)}` },
      ...(['small', 'medium'].includes(f.lane) ? [{ text: 'its D1 line judges the design: follow it, or write not: <why> after its → and show the owner that one line', plain: true }] : []),
    ] },
  { id: 'places-closed', loop: 'Step 1, item 7', lanes: CODE, light: true,
    done: (f) => f.has.places && f.open.places === 0 && f.open.siblings === 0,
    lines: (c, f) => [
      { text: `open: ${f.open.places} place(s), ${f.open.siblings} second-look line(s)`, plain: true },
      { text: `${tool(c, 'places.mjs')} --close ${note(c, 'places.md')} --set OUTCOMES` },
      // 2026-12-08 (the sibling walk): an open S line names a sibling with the ticket's fault; the exact commands that
      // put its name on the list and close the S line with the place it gets, instead of "add it with places.mjs --names".
      ...((f.siblingAdds || []).length ? [
        { text: `each open S line is a sibling with the ticket's fault: put its name on the places list, close that place with its check line (above), then close the S line with the place's number, or with none: <reason> when it is not the same fault`, plain: true },
        // 2026-12-09 (review by Codex, note 11): the names are one quoted word, so bash keeps a name such as $state.
        { text: `${tool(c, 'places.mjs')} --repo ${p(c.repo)} --names ${q([...new Set(f.siblingAdds.map((s) => s.name))].join(','))} --out ${note(c, 'places.md')}` },
        { text: `${tool(c, 'siblings.mjs')} --close ${note(c, 'siblings.md')} ${f.siblingAdds.map((s) => `--set "S${s.n}=P<n>"`).join(' ')} --places ${note(c, 'places.md')}` },
      ] : []),
    ] },
  { id: 'size', loop: 'Step 1, item 8', lanes: ALL,
    done: (f) => f.has.size,
    lines: (c, f) => [
      // 2026-11-25 (owner, run 3: the size check said Small twice, the builder wrote Medium, and the full suite ran for
      // nothing): the size check saves the size (size.txt and size.json), and every later step carries it.
      { text: `${tool(c, 'sanad.mjs')} size --repo ${p(c.repo)} --notes ${p(c.notes)} --files PLANNED-FILES --names NAMES` },
      { text: `it runs the size check on the plan and saves its size; the builder types no size. To size up, add --up <size> --fact "<the fact the size check missed>" (the owner sees that line); sizing down needs the owner's words: --down <size> --words "<the owner's words>"; a short reply counts only as his yes to the question saved first: notes.mjs ask-yn --question "<the size-down question, ending with ?>" --for size-down --notes ${p(c.notes)}`, plain: true },
      // 2026-12-09 (owner, sanad.quickUpTo): the plan's first line is the lane, as the size command prints it.
      // 2026-12-12 (Codex review PR 111 F25): the reply follows the developer's language (PR 3 item 4: Arabic is simple
      // Arabic, no English inside a sentence). Only the machine label `LANE:` and the answer words stay as printed.
      { text: 'the plan\'s first line, above the lines plan-stop.mjs prints, is the LANE line the size command printed (Small and Medium: the lane it recommends and why, or the quick lane the owner\'s sanad.quickUpTo took): keep its `LANE:` label as it is, and say the recommendation and its reason in the developer\'s language (Arabic: simple Arabic, no English inside a sentence); the owner still answers with one word: "go", or "go quick" (also "quick" alone)', plain: true },
      // 2026-11-29 (owner, task 1): one stop before code. 2026-12-08 (owner, install-scope part 2, rule 2): every change
      // beyond the ticket is named in the plan, in one list.
      // 2026-12-12 (owner, PR 2 item 5, D5: "No question in the middle of a task: questions come at the plan stop only"):
      // every question goes into the plan; after the go a choice is never asked: the safe default is taken and recorded.
      // 2026-12-15 (owner, 1.5.0 items 1, 5, 38): the plan has one fixed shape, PLAN_SHAPE, printed line by line below.
      { text: 'the size line, then the plan with the PR plan and any design choice in it: the one stop before code, and the only place for a question to the owner; wait for the go. The plan has the fixed shape below; its ADDED BY ME list is every change the owner did not ask for; after the go, nothing joins that list: a change found later is not built, it goes on the end list as an item outside the ticket. After the go no question is asked: for every choice take your pick, or the safe default when you have none (it can be undone and adds nothing a user sees beyond the ticket), record it as DECIDED: <choice> — <reason> (notes.mjs decide --kind mine), and go on; it is on the end list. The one question after the go: the CI question, when this step names it, asked right after the go. Only these stop for the owner after the go: a one-way door (CLAUDE.md "Conflicts and one-way doors"), the push and PR approval, the browser check, a blocker with no safe default, and a review note or broken promise you would leave unfixed (open-points.mjs show)', plain: true },
      ...PLAN_SHAPE.map((text) => ({ text, plain: true })),
      ...planChatLines(c),
      // 2026-12-15 (owner, 1.5.0 item 38): the section is written as plain lines in rests-on.md; the tool checks only its marks.
      ...restsOnPlanLines(c),
      // 2026-12-15 (owner, 1.5.0 item 48): the promises and their paths, plain lines the tool reads for their marks only.
      ...promisesPlanLines(c),
      // 2026-12-16 (Codex review PR 113, family 22): the plan stop after both checks above.
      ...planStopLines(c),
      // 2026-12-15 (owner, 1.5.0 item 43): the behaviour list, plain lines the tool reads for their form only.
      ...behaviourPlanLines(c),
      // 2026-12-15 (owner, 1.5.0 item 8): a task of more than one PR saves that fact at the plan stop.
      // 2026-12-16 (Codex fflow steps.mjs:573): once the split is saved, the current PR's plan stop never prints the line
      // that makes PR 1 current again: it asks for this PR's own size record.
      ...(f.splitTask && f.splitTask.pr > 0
        ? [{ text: `no size record of this PR yet: run size for this PR (PR ${f.splitTask.pr} of the split task), on its own branch; the split is saved already`, plain: true }]
        : withNote({ text: `${tool(c, 'split.mjs')} --notes ${p(c.notes)} --prs <N> --current 1 --lines "1=T1,T2;2=T3"` }, 'only when the plan has more than one PR: it saves "this task has N PRs, PR k is the current one" and sets aside the lines of the other PRs; checks, places and reviews then work on the current PR only')),
      // 2026-12-17 (owner, item C after 1.6.0): "Sanad itself splits the work into parts by the files each part touches,
      // starts every part that shares no file with a running part at once in its own work tree, and holds only the parts
      // that overlap until the part they wait for has its commit. It tells the owner in one line what runs now and what
      // waits, and asks nothing."
      ...withNote({ text: `${tool(c, 'run-parts.mjs')} --parts "1=<files of part 1>;2=<files of part 2>"` }, PARTS_WHY),
      // 2026-12-08 (owner, last fix part 2, A2; test 11 problem 1): the plan names each place it fixes and each place with
      // the same fault it leaves, from places.md (plan-places.mjs planFacts, passed by sanad.mjs as f.plan), and saves them.
      ...planLines(c, f),
      ...ciPlanLines(c, f),
      // 2026-12-12 (owner, PR 2 item 7): the linked tickets, and a clash with one, in the plan.
      ...linkedPlanLines(c),
      // 2026-12-12 (owner, PR 3 item 6, D8): the browser accounts, asked once at the plan stop.
      ...browserAsk(c, f),
      // 2026-12-12 (owner, PR 2 item 9): what starts in the background while the owner reads.
      ...planBackground(c, f),
    ] },
  { id: 'design-choice', loop: 'Step 2', lanes: ['big'], when: (f) => f.switches.designChoice,
    done: (f) => f.decisions.some((d) => d.kind === 'design' && String(d.words || '').trim()),
    lines: (c) => [
      // 2026-12-15 (owner, 1.5.0 item 7): asked at the plan stop; no estimate in human hours in any question.
      { text: 'ASK, inside the plan before the go (one stop): the two designs in six lines (lines of code, new tables, new settings); no estimate in human hours; the owner picks one; his plain yes to the plan question picks the design you recommend', plain: true },
      { text: `${tool(c, 'notes.mjs')} decide --kind design --words OWNER-WORDS --notes ${p(c.notes)} --repo ${p(c.repo)}` },
    ] },
  // 2026-12-15 (owner, 1.5.0 item 38): "No code is written on a 'not checked' line that the whole change rests on: check it
  // first or ask." The stop before the first code: the section is there, every line has a mark, and no line the whole change
  // rests on is not checked. The reviewers still get the section and treat a dependence missing from it as a finding.
  // Both are plan-stop steps: printed together, not ordered against each other.
  // 2026-12-16 (Codex review PR 113, family 22): both stops are done only by their own ok record (rests-on.mjs, promises.mjs
  // read on the files as they are now), never because a file changed or a commit exists: one untracked file passed both.
  { id: 'rests-on', loop: 'Step 1, item 8', lanes: ALL, beside: 'design-choice',
    done: (f) => Boolean(f.restsOn && f.restsOn.ok),
    lines: (c, f) => restsOnCodeLines(c, f) },
  // 2026-12-15 (owner, 1.5.0 item 48): "The plan states the change's promises as plain lines … Each promise gets at least
  // one test." The stop before the first code: promises.md is there and reads plainly. A path with no test is no stop: the
  // plan stop names it. The promise breaker reads the final code against them.
  { id: 'promises', loop: 'Step 1, item 8', lanes: ALL, beside: 'design-choice',
    done: (f) => Boolean(f.promises && f.promises.ok),
    lines: (c) => promisesCodeLines(c) },
  // 2026-12-22 (owner, 1.6.5 addition): "The database seat is a real step … Once the size is saved with the query signal,
  // sanad.mjs next prints its launch line beside the steps that are left before the plan, and code waits for its saved
  // report. Small gets none; Big keeps its panel." Its facts: database-seat.mjs (null when the task has no such seat);
  // due() prints it beside whichever step before the code is due.
  { id: 'database-seat', loop: 'Step 2', lanes: ['medium'], light: true, when: (f) => Boolean(f.dbSeat),
    done: (f) => !f.dbSeat || f.dbSeat.ok,
    lines: (c, f) => (!f.dbSeat ? [] : f.dbSeat.damaged ? [{ text: f.dbSeat.why, plain: true }] : [
      { text: `the plan changes a database query, so one Database optimizer reads it before any code: ${f.dbSeat.why}`, plain: true },
      ...(f.dbSeat.launch
        ? [{ text: 'launch this line, in the background:', plain: true }, ...f.dbSeat.launch.split('\n').map((text) => ({ text, plain: true }))]
        : [{ text: `no launch line yet; first: ${f.dbSeat.first}`, plain: true }]),
      { text: `save its whole answer as ${note(c, 'database-seat.md')}; each finding: fixed in the plan (design.md, under the line "${AFTER_REPORT}"; a change above that line is a new plan and needs a new read), or a check line that proves it. No code, and no review, before that report`, plain: true },
    ]) },
  // 2026-12-16 (Codex review PR 113, family 24): on a split task git.ahead counts only the current PR's commits (sanad.mjs readFacts).
  { id: 'tests-fix', loop: 'Step 3, items 1-2', lanes: ALL,
    done: (f) => f.git.ahead > 0 || f.git.changed,
    lines: (c, f) => [...designChangeLines(c), { text: 'write the fix of the rule in every place that shares it: each place on the list and any other with that rule or data', plain: true },
      { text: EDIT_TOOL_ONLY, plain: true },
      // 2026-12-15 (owner, 1.5.0 item 43): a full behaviour list starts two workers together; else one line says why not.
      ...(twoWorkers(f) ? twoWorkerLines(c, f) : [oneWorkerLine(f)]),
      // 2026-12-15 (owner, 1.5.0 item 44): the review starts on the first passing commit, not on the last test.
      ...earlyReviewLines(c, f),
      // 2026-11-28 (owner, batch b task 3; test 4: 5 minutes on tests before the fix): the tests are written beside the fix,
      // by the worker of the task engine.
      // 2026-12-07 (owner, test 10 problems 1, 2, 3, 5): range asserts, "nothing happens" asserts and tests of a new
      // helper file alone each made the proof refuse a sound test. The brief names the assert shapes the checks accept
      // (check-test-asserts.mjs rangeAsserts, new-lines.mjs nothingChecks) before any test is written.
      { text: (twoWorkers(f) ? 'the test worker of TWO WORKERS above writes the tests from the behaviour list and' : `side by side: a ${worker(c)} writes the tests`) + ' from the ticket lines and the check lines (with the planned breaks in words), never from the fix\'s code, while you write the fix; its brief says each test quotes its ticket line word for word in a comment above it, with the [Cn] tag in its title, and is a plain it(…) that loops over its rows, never an it.each table (the proof cannot count one). Its brief also gives the assert shapes the proof accepts, before any test is written: (1) assert the exact text or value: toBe or toEqual, and for a screen\'s text expect(el.textContent).toBe(\'<the full text>\') (toHaveTextContent(\'Save\') also matches \'Save draft\'); (2) no "nothing happens" assert (not called, null, empty, zero, never: toBeNull, not.toBeInTheDocument, not.toHaveBeenCalled, toHaveLength(0)), not even beside other asserts: the proof wants a break run for each one. Assert the exact full text that IS shown instead; extra text then fails it; (3) no range assert (toBeLessThan, toBeGreaterThan, Assert.InRange): assert the exact value; (4) test a new helper file through a real screen or public entry point that uses it, never the helper alone: a test of the helper alone proves no screen; ' +
        // 2026-12-08 (owner, last fix part 2, C10; test 11 problem 5): the switch test passed here and timed out on the slower test machine.
        '(5) a test never depends on a short wait for a first lazy import (a lazy-loaded module, language bundle or chunk): load it before the test acts (await the import in beforeAll), then assert; read and own its diff before the commit; ' +
        // 2026-12-09 (owner, sanad-last-4 item 4; test 12 problem 7): the workers wrote English-only tests and a switch test
        // that pass on the old code, and the strict proof needs every new test red there; they were merged by hand.
        // Which wins: this line wins over "a test for every ticket line and every place" in how a test is shaped; it asks
        // no fewer tests, it only puts a check of unchanged behavior inside a test that fails on the old code.
        '(6) every new test must fail on the old code (the proof runs each one there and refuses a test that passes): a check that behavior which does not change still works (the English words, a screen that stays as it was) is never a test of its own; it goes inside a test that fails on the old code, as one more assert after the assert that fails there; ' +
        // 2026-12-15 (owner, 1.5.0 item 47): a test that puts work on the team is built only on the owner's yes to its plan line.
        '(7) no test or check that makes a future change by other people fail unless they update a list, a snapshot or a count (a pinned list of every route, say), unless the plan\'s ADDED BY ME list named it with its ASKS OF THE TEAM line and the owner said yes to it; a test that covers new code by reading the code itself is fine', plain: true }] },
  { id: 'new-tests-once', loop: 'Step 3, item 2', lanes: CODE, beside: 'commit',
    done: (f) => f.git.ahead > 0 && f.git.clean,
    lines: (c, f) => [
      ...sideLines(c),
      // 2026-12-20 (1.6.4 item 3): with the second PC in use the new tests run there, through the copy and the evidence helper.
      ...(usesSecondPc(f) && f.suite.sync ? [f.suite.sync, ...(f.suite.focusedRuns || []).filter((r, i) => !wholeSide(f, i))].map((text) => ({ text }))
        : narrowSides(c, f).map((s) => ({ text: `cd ${p(s.cwd || c.repo)} && ${directTest(c, s)}` }))), ...wholeWaitLines(c, f),
      { text: 'suggestion, not measured: run the new tests once on the fixed code before the commit', plain: true },
    ] },
  { id: 'commit', loop: 'Step 3, item 3', lanes: ALL,
    done: (f) => f.git.ahead > 0 && f.git.clean,
    // 2026-12-20 (owner, 1.6.4 item 4): "Sanad's own steps stage files by name, never git add -u or -A, so Sanad never stops
    // mid-task on a guard it tripped itself." stage.mjs prints the one git add line with every changed file named.
    lines: (c, f) => [...noTicketLines(c, f), { text: `${tool(c, 'stage.mjs')} --repo ${p(c.repo)}   (run the git add line it prints, as printed: every file named, never git add -u, -A or .; then commit)`, plain: true }] },
  // 2026-11-22 (owner, PR 3 item 1): the author reads its own diff first, before the checks, the proof and the review.
  // Never skipped; the record is for the commit read, so a later commit makes the step due again.
  { id: 'self-read', loop: 'Step 3, item 3', lanes: ALL,
    done: (f) => f.git.clean && f.git.ahead > 0 && Boolean(f.selfRead) && f.selfRead === f.git.head,
    lines: (c) => [
      { text: `git -C ${p(c.repo)} diff ${q(c.base || 'BASE')}...HEAD` },
      { text: `read it as a hostile reviewer against the "Every change" lines of ${p(CHECKLIST)}; fix what you find (test first) and commit`, plain: true },
      ...withNote({ text: `${tool(c, 'sanad.mjs')} self-read --repo ${p(c.repo)} --notes ${p(c.notes)} --found FOUND` }, 'FOUND: what you found and fixed, or none'),
    ] },
  // 2026-11-23 (owner, one proof per round): every check that needs no proof runs before it, all parts, and the proof
  // waits for its pass on this very code (pre-review-cache.mjs rememberBeforeProof). Run 3 of the small task ran only
  // `--part code` here, started the proof beside it, and the test-assert, ticket-quote and places fixes the later run
  // asked for voided two proofs.
  { id: 'checks-before-proof', loop: 'Step 3, item 3', lanes: ALL, beside: 'breaks',
    done: (f) => f.checks.beforeProof === true || proofDone(f) || f.pinAtHead,
    // 2026-11-25 (owner, "the checks pass the first time"): the three steps that failed most in test 4 come first, in order.
    lines: (c, f) => [
      ...installLines(f),
      ...noTicketLines(c, f),
      ...sideLines(c),
      ...prepLines(c, f),
      { text: preReview(c, ' --before-proof') },
      // 2026-12-12 (owner, PR 2 item 1, D1): the proof and the reviews no longer wait for it; they start beside it.
      { text: 'fix what it finds in a commit of its own: the proof and the reviews start beside it and do not wait for it; the fix commit gets its own proof and re-check', plain: true },
    ] },
  { id: 'breaks', loop: 'Step 3, item 4', lanes: CODE, light: true, when: (f) => breakPlan(f),
    done: (f) => f.has.breaks,
    lines: (c) => breakLines(c) },
  { id: 'proof', loop: 'Step 3, item 5', lanes: CODE, light: true,
    done: (f) => proofDone(f),
    lines: (c, f) => {
      // One proof per round (re-check 3): after a review, an open note to fix holds the proof too, since its fix changes the code.
      const hold = proofHold(f, { notes: true });
      // D1 (2026-12-12): the checks before the proof that have not passed here run beside the proof, in the same round.
      const beside = f.checks && f.checks.beforeProof === false ? [{ text: preReview(c, ' --before-proof') }] : [];
      // 2026-12-19 (owner, 1.6.3 item 2): with a break plan, only the red check until the long runs may start; then the whole proof.
      if (!hold && breakPlan(f) && !finalsMayStart(f)) return [...beside, ...(f.proof.redCheck ? [] : redLines(c, f)), ...wholeWaitLines(c, f), finalsWait(f)];
      if (!hold) return [...beside, ...(lateBreaks(f) && f.pins.length ? breakLines(c) : []), ...(oldStuck(f) ? oldBlockLines(c, f) : narrowSides(c, f).map((s) => ({ text: proofLine(c, s, breakPlan(f)) }))), ...wholeWaitLines(c, f)];
      // The way on is printed too (re-check, 2026-11-23: at a pinned commit the checks step is over, so only this step
      // can name the command that opens the proof).
      return [{ text: `the proof waits: ${hold}`, plain: true }, ...(f.checks && f.checks.beforeProof === false ? [{ text: preReview(c, ' --before-proof') }] : [])];
    } },
  { id: 'review', loop: 'Step 3.5, items 1-3', lanes: ALL, early: true,
    done: (f) => f.pinAtHead,
    lines: (c, f) => [
      // 2026-11-25 (owner): the full checks only after the proof; before it, only --before-proof (test 4: the full run
      // before the proof failed on new tests with no proof yet, three times).
      // 2026-12-07 (owner, speed part 1, task 3): a check that already passed on this tree is not printed again.
      ...(noProofStep(f) || proofDone(f) ? (f.checks.full ? [] : [{ text: preReview(c) }]) : [...(f.checks.beforeProof ? [] : [{ text: preReview(c, ' --before-proof') }]), { text: 'the full checks run after the proof', plain: true }]),
      // 2026-12-15 (owner, 1.5.0 item 44): an early start pins with --early (pinFlag): the same round, a read-only copy.
      { text: brief(c, f, pinFlag(f)) },
      { text: `launch every line of ${note(c, 'launch.md')} in one message`, plain: true },
      // 2026-12-08 (owner, last fix part 2, C10; test 11 problem 6): a test-only edit while the Codex reviewer read.
      // 2026-12-15 (owner, 1.5.0 item 44): an early review reads its read-only copy, so the remaining tests go on meanwhile.
      earlyStart(f)
        ? { text: 'EARLY REVIEW: the reviewers read the read-only copy of this commit, so write the remaining tests and the proofs now, in the work folder, and commit them; fix each finding as it arrives, test first; once the reviewers reported, the fix round sends them what changed after their read as a diff only (the re-check); the final reviewer still reads the final commit. If the pin printed a NOTE that no copy could be made: no edit while they read, as on any round', plain: true }
        : { text: 'no edit while the reviewers read, test files included: a test-only fix waits until both reviewers return, then goes in the fix round', plain: true },
      ...(f.lane === 'small' ? [{ text: "suggestion, not measured: start the gate's focused evidence runs while the two reviewers read", plain: true }] : []),
    ] },
  { id: 'notes', loop: 'Step 3.5, item 4', lanes: ALL, unknown: (f) => !f.notes.known,
    // 2026-11-29 (owner, task 1): done when every open note waits for the owner's words; those are asked once, at the end.
    // A note a no-behavior answer left waiting for the re-check is answered too, until the re-check reports (2026-12-08).
    // 2026-12-20 (second Codex read of PR 117): a failing report whose notes are not settled is named here first.
    done: (f) => f.notes.known && !UNREAD(f).length && f.notes.open.filter((n) => !waitsForRecheck(f, n)).length === waitsForOwner(f).filter((n) => !waitsForRecheck(f, n)).length,
    lines: (c, f) => [
      ...UNREAD(f).map((text) => ({ text, plain: true })),
      { text: `${tool(c, 'notes.mjs')} list --open --repo ${p(c.repo)}` },
      // 2026-12-15 (owner, 1.5.0 item 15): after a review the chat shows, unasked, how many findings, how many distinct
      // problems, and which are fixed now and which moved: the REVIEW SUMMARY lines at the end of list, one plain line each.
      { text: 'show the owner the REVIEW SUMMARY lines that list printed, unasked, in plain words, one line each: the findings, the distinct problems, what is fixed now and what moved to the end list', plain: true },
      // 2026-12-12 (owner, PR 2 item 5, D5): no question in the middle of a task. A Question gets the safe default, recorded
      // for the end list; only a one-way door, the push and PR approval, the browser check or a blocker with no safe
      // default stops for the owner.
      { text: 'the note check on the open notes (loop-rare-cases.md), then one fix batch, test first: every note that can be fixed inside the ticket is fixed, never asked. A Question is never asked now: take your pick, or the safe default when you have none or the choice cannot be undone (build nothing that cannot be undone, and nothing a user sees that the ticket did not ask for); record it (notes.mjs decide --kind mine) and go on; the Question waits for the end list, asked once after the proof and the re-check, and holds neither of them. Only these stop for the owner now: a one-way door (CLAUDE.md "Conflicts and one-way doors"), the push and PR approval, the browser check, a blocker with no safe default, and a review note or broken promise you would leave unfixed (open-points.mjs show prints that question; it is never your choice to record)', plain: true },
      ...ownerList(f),
    ] },
  { id: 'fix-round', loop: 'Step 3.5, item 6', lanes: ALL,
    // Due when the last pinned commit is not HEAD: a fix was made after the reviewers read.
    when: (f) => f.pins.length > 0 && !f.pinAtHead,
    done: () => false,
    lines: (c, f) => {
      // 2026-11-23 (owner, one proof per round): every code change of the round comes first (each note's fix, the own
      // read, the checks before the proof); then the proof and the re-check, once.
      // 2026-12-15 (owner, 1.5.0 item 44): while the early review still reads there are no notes to wait for: the proof of
      // the remaining tests goes on (the notes hold it again once the review reported), and the re-check waits (EARLY_WAIT).
      const hold = proofHold(f, { notes: !earlyReading(f) });
      return [
        ...designChangeLines(c),
        { text: EDIT_TOOL_ONLY, plain: true },
        ...(f.git.clean ? [] : [{ text: `git -C ${p(c.repo)} status --short   (commit the fix batch first)`, plain: true }]),
        ...(f.checks.beforeProof ? [] : [{ text: preReview(c, ' --before-proof') }]),
        ...(hold ? [{ text: `the proof and the re-check wait: ${hold}`, plain: true }] : [
          // 2026-12-19 (owner, 1.6.3 item 2): a fix round runs no break: with a break plan it runs the red check again, and the
          // whole proof and the suite run once, beside the last re-check (finalsMayStart). The brief tool picks the check:
          // a re-check round, or past the stop round the short check, which is no round.
          // Review of light path A (2026-12-01, hole 4): a risk signal that came after the review makes the break plan due.
          ...(lateBreaks(f) ? [{ text: 'the break plan is not made yet: make it now; the whole proof beside the last re-check needs it', plain: true }, ...breakLines(c)] : []),
          // 2026-12-15 (owner, 1.5.0 item 39): the report of what this fix can affect, before its proof (scopeLine).
          ...(scopeLine(c, f) ? withNote({ text: scopeLine(c, f) }, SCOPE_WHY) : []),
          // Review round 2 (H1): a text change with no proof step gets no proof in its fix round either.
          ...(noProofStep(f) ? [] : breakPlan(f) ? [...(f.proof.redCheck ? [] : redLines(c, f).flatMap((l) => withNote(l, 'the new tests again: red on the old code, green on the fixed code; no break runs now'))), ...wholeWaitLines(c, f), finalsWait(f)]
            : [...narrowSides(c, f).flatMap((s) => withNote({ text: proofLine(c, s, false) }, 'the one-run proof again, on the fixed code')), ...wholeWaitLines(c, f)]),
          // 2026-12-15 (owner, 1.5.0 item 44): while the early review still reads, its re-check waits for its report; then
          // the change since its pin goes back to it as the re-check's diff only.
          earlyReading(f) ? { text: EARLY_WAIT(f), plain: true } : { text: brief(c, f, '--recheck') },
        ]),
        ...ownerList(f),
      ];
    } },
  { id: 'last-round', loop: 'Step 3.5, item 6', lanes: ALL,
    // A re-check pinned on this commit: the proof (always whole: decision I11) and the suite once, then the full checks.
    when: (f) => f.pinAtHead && f.lastPin.kind === 'recheck',
    done: (f) => (noProofStep(f) || proofDone(f)) && f.suite.done && f.checks.full === true,
    lines: (c, f) => {
      const hold = noProofStep(f) || proofDone(f) ? '' : proofHold(f, { notes: true });
      // 2026-12-22 (owner, 1.6.5 addition U): the long runs start beside the re-check, together (finalsMayStart). While it is
      // not certain that this is the last re-check: the red check and the wait, with the reason.
      if (!hold && !finalsMayStart(f) && (breakPlan(f) && !noProofStep(f) && !proofDone(f) || !f.suite.done || wholeWaits(c, f).length)) return [
        ...(f.checks && f.checks.beforeProof === false ? [{ text: preReview(c, ' --before-proof') }] : []),
        ...(breakPlan(f) && !noProofStep(f) && !proofDone(f) ? [...(lateBreaks(f) ? breakLines(c) : []), ...(f.proof.redCheck ? [] : redLines(c, f))]
          : noProofStep(f) || proofDone(f) ? [] : narrowSides(c, f).map((s) => ({ text: proofLine(c, s, false) }))),
        ...wholeWaitLines(c, f), finalsWait(f),
      ];
      const proving = !hold && !noProofStep(f) && !proofDone(f) && !lateBreaks(f) && !oldStuck(f);
      const both = proving && !f.suite.done && !f.suite.ci && !f.suite.none;
      return [
        ...(f.reviewReported ? [] : [{ text: `the re-check reads this commit now (every line of ${note(c, 'launch.md')} launched in one message); it, the promise check and the runs below do not wait for each other`, plain: true }]),
        ...(both ? [{ text: FINALS_TOGETHER, plain: true }] : []),
        ...(noProofStep(f) || proofDone(f) ? [] : hold ? [{ text: `the proof waits: ${hold}`, plain: true }, ...(f.checks && f.checks.beforeProof === false ? [{ text: preReview(c, ' --before-proof') }] : [])] : [...(f.checks && f.checks.beforeProof === false ? [{ text: preReview(c, ' --before-proof') }] : []), ...(lateBreaks(f) ? breakLines(c) : []), ...(oldStuck(f) ? oldBlockLines(c, f) : sidesOf(c).map((s) => ({ text: proofLine(c, s, breakPlan(f)) })))]),
        // 2026-12-22 (addition U): beside the proof; the suite waits only while the proof itself cannot start yet.
        ...(f.suite.done ? [] : f.suite.ci || noProofStep(f) || proofDone(f) || proving ? suiteLines(c, f) : [{ text: 'the full suite runs after the proof', plain: true }]),
        ...(noProofStep(f) || proofDone(f) ? (f.checks.full ? [] : [{ text: preReview(c) }]) : [{ text: 'the full checks run after the proof', plain: true }]),
      ];
    } },
  { id: 'verdict', loop: 'Step 3.5, item 7', lanes: ALL, unknown: () => true,
    done: (f) => f.pushed === true,
    // The full checks come first, once the proof is done (review: the last round ended with the proof and the suite and
    // never offered them, since no record shows their pass to this printer).
    lines: (c, f) => [...(f && (noProofStep(f) || proofDone(f)) && !(f.checks && f.checks.full) ? [{ text: preReview(c) }] : []), ...endListLines(c, f), { text: `${tool(c, 'notes.mjs')} verdict --review --repo ${p(c.repo)}` }] },
  // Review round 2 (H3): after "go quick" the gate is the only step that prints the full checks, so no early suite receipt
  // ends it: it stays printed (no record of its own) until the push.
  { id: 'gate', loop: 'Step 4', lanes: ALL, unknown: (f) => Boolean(f.suite.ci) || Boolean(f.quick),
    done: (f) => (!f.quick && (Boolean(f.suite.receipt) || Boolean(f.suite.covered) || Boolean(f.suite.ci && f.suite.focused))) || f.pushed === true,
    // Review of light path A (2026-12-01, hole 3): after "go quick" the review and verdict steps are gone, so the gate step
    // names the full checks itself (the gate reads their whole run).
    // 2026-12-07 (owner, speed part 3 tasks 1 and 3): the gate types no result and loads no skill file: its verdict and the
    // ready list are one command, printed in the next step, which reads every result from the records.
    // 2026-12-20 (Codex attack on PR 117): once the chosen tests, or the suite, passed on this tree, it is not printed again.
    lines: (c, f) => [...(f && f.quick ? [{ text: preReview(c) }] : []), ...(f.suite.covered || f.suite.receipt ? [{ text: `the suite's tests passed on this tree${f.suite.choice ? `: ${f.suite.choice}` : ''}`, plain: true }] : suiteLines(c, f)), { text: 'the gate and ready are one command, in the next step: it reads every result from the records (you type none) and prints the last steps', plain: true }] },
  { id: 'ready', loop: 'Step 5', lanes: ALL,
    done: (f) => f.pushed === true,
    lines: (c, f) => [
      // 2026-11-25 (owner, batch x task 2): a change to a page is opened in a real browser before the owner's check.
      // It only prints; no done test or guard reads its result.
      // 2026-12-02: the accounts record is looked for first. Without it one line and nothing to run; with it `run` starts the
      // app itself, so no app start is printed here.
      // 2026-12-11 (owner, PR 1 item 3): the second PC starts the app only when the owner asked for it in this task
      // (f.switches.remoteHost, from second-pc.mjs), not when sanad.remoteHost is only saved.
      // 2026-12-12 (owner, PR 3 item 6, D8): the run line is printed for every page change; `run` installs its tool, finds the
      // login form and says itself what it lacks. Only after the owner declined (an accounts record of none, `asked`) the
      // "not done … go on" line stands in its place.
      ...(!pageSide(c) ? [] : browserDeclined(f) ? [{ text: `${f.browser.line}: it goes in the final report; start no app for it and go on`, plain: true }] : [
        // 2026-12-17 (Codex round 4, PR 113 items 12/13): try-it-steps.json is written with the browser plan, before the
        // run, so this one run is Sanad's own try of the owner's plan too (no second browser run).
        { text: `the change touches a page: write ${note(c, 'browser-plan.json')} from the ticket (pages, roles, languages, the lines that name something visible), and ${note(c, 'try-it-steps.json')} (the try-it step below) together with it, before the run; ${f && f.config && (!(f.switches && f.switches.remoteHost) || !f.config.remotewebup) ? 'start the app first at the address of the accounts record (no test machine starts it here)' : 'the run below starts the app itself'}`, plain: true },
        ...withNote({ text: `${tool(c, 'browser-check.mjs')} run --notes ${p(c.notes)} --repo ${p(c.repo)} --steps-file ${note(c, 'try-it-steps.json')}` }, 'its table and screenshot paths go in the final report; a failed row is fixed or noted with its reason; a "not done" line goes there too, and you go on'),
      ]),
      // 2026-12-15 (owner, 1.5.0 item 42): at "ready for your try" the chat shows by itself what the change achieved, in the
      // owner's language: the before / now table, the one or two files worth reading, what the deploy needs outside the repo.
      // The builder writes it; before-now.mjs checks only its shape and, on a split task, keeps it per PR.
      // 2026-12-19 (owner, 1.6.3 item 1): "ready" is said only when every review and the promise check pass on the final code;
      // before-now.mjs and try-it.mjs print the open points in place of their own text while one fails.
      ...withNote({ text: `${tool(c, 'open-points.mjs')} show --repo ${p(c.repo)} --notes ${p(c.notes)}` }, 'READY: go on with the lines below. NOT READY: run what it names; fix each point the ticket covers; a point you would leave open is put to the owner with the list it prints (fix or accept?), and nothing you write says ready before it prints READY'),
      ...withNote({ text: `${tool(c, 'before-now.mjs')} show --repo ${p(c.repo)} --notes ${p(c.notes)}` }, `write ${note(c, 'before-now.md')} first, in the owner's language: the table "| before | now |" with one row per behaviour that changed (plain words, no code), "Files worth reading:" with one or two "- <file> — <why>" lines, "Outside the repo for deploy:" with its lines or one line that says nothing; the chat shows the printed summary by itself, as it is, before the way to try it`),
      // 2026-12-15 (owner, 1.5.0 items 11-13): before the push question, a way for the owner to try the change: the way in
      // found once per repository (the API's docs page, else the frontend, else ready requests), a plan whose last step is
      // the action a real user takes, given only after Sanad's own passing browser run of that very plan.
      ...withNote({ text: `${tool(c, 'try-it.mjs')} find --repo ${p(c.repo)}` }, 'the way in for the owner, found once per repository and saved outside it (--refresh finds again)'),
      ...withNote({ text: `${tool(c, 'try-it.mjs')} plan --repo ${p(c.repo)} --notes ${p(c.notes)} --account "<the test account: user name, never a password>" --steps-file ${note(c, 'try-it-steps.json')}` }, `write ${note(c, 'try-it-steps.json')} first: {"steps": [...], "userStep": "<the action a real user takes, printed last>", "see": "<what the owner should see>"}, with "requests": [["curl", "-s", "<address>"], ...] for the ready-requests way (one list of words each); a page is given only after your own try in a browser: on "Sanad's try is not recorded": run the line it prints (your own try), then plan again; its message goes to the owner before the push question: show the printed plan to the owner as it is, every line on its own line; only a plan shown in your own message counts; his own typed result, as his (human-provided): ${tool(c, 'try-it.mjs')} tried --repo ${p(c.repo)} --notes ${p(c.notes)} --words "<his whole reply>"; for ready requests no browser try is needed; after a code change, give the plan again before tried; a change with nothing to try: plan --nothing "<reason>" instead`),
      // 2026-11-30 (light path C, test 6 problem 13): pr-body writes <notes>/pr-body.md, so it comes before ready, which reads it.
      { text: `${tool(c, 'sanad.mjs')} pr-body --repo ${p(c.repo)}` },
      // 2026-12-12 (owner, PR 3 item 7, D9 R1): the PR text check ran twice: as its own step here and inside the gate's ready
      // item "PR text". The step is gone; the ready item names every problem of the PR text.
      ...withNote({ text: `${tool(c, 'notes.mjs')} verdict --gate --repo ${p(c.repo)} --notes ${p(c.notes)}` }, 'the gate and ready in one: the GATE line, the ready list, the browser check as yours, then the last steps (the ship brief and the push commands)'),
      // 2026-12-15 (owner, 1.5.0 item 28): every check the push needs runs before the owner is asked; the owner is asked once.
      // 2026-12-16 (Codex review PR 113, family 21): with the task's own base (the base ref, never the commit the steps print
      // for a moved base): the one-commit step counts the commits from it, and has no other base to fall back on.
      ...withNote({ text: `${tool(c, 'sanad.mjs')} push-check --repo ${p(c.repo)} --base ${q(c.checkBase || c.base || 'BASE')}` }, 'it asks the push guard itself, on the very push it prints; run every command it names yourself, then run it again, until it prints "PUSH CHECK: ready — ask the owner once"; only then the ship brief and the one question, saved first with the line below'),
      // 2026-12-15 (owner, 1.5.0 item 29): Sanad's own yes/no question is saved; his plain yes or no is a full answer.
      // 2026-12-16 (item 29, finished): saved for push-now, the action his yes approves (notes.mjs decide --kind push-now).
      ...withNote({ text: `${tool(c, 'notes.mjs')} ask-yn --question "<the push question, ending with ?>" --for push-now --notes ${p(c.notes)}` }, 'then ask it, and after his reply: notes.mjs yes-no --words "<his whole reply>" --notes <notes>; it records the question with his plain yes or no'),
      // 2026-12-12 (owner, PR 2 item 11, D11): what this task learned is saved per repository, anchored to the file it was
      // learned from; the next task's start shows it, and marks it OLD when that file changed since.
      ...withNote({ text: `${tool(c, 'learnings.mjs')} add --repo ${p(c.repo)} --file <path> --text "<lesson>"` }, 'save what this task learned about this repository: one lesson per line, with the file it was learned from; nothing learned: skip it'),
    ] },
  { id: 'after-push', loop: 'Step 5', lanes: ALL, when: (f) => f.pushed === true,
    done: () => false,
    lines: (c) => [
      ...withNote({ text: `${tool(c, 'pr-watch.mjs')} --repo ${p(c.repo)}`, background: true }, NO_FOREGROUND_WAIT),
      { text: `${tool(c, 'review-brief.mjs')} --drop-pins --notes ${p(c.notes)} --repo ${p(c.repo)}` },
      { text: `${tool(c, 'review-score.mjs')} --log` },
      { text: `${tool(c, 'guard-score.mjs')}` },
      ...withNote({ text: `${tool(c, 'sanad-timer.mjs')} report ${p(c.notes)}` }, 'its totals go in the task-metrics line'),
      { text: `${tool(c, 'sanad.mjs')} owed --repo ${p(c.repo)}` },
      // 2026-12-08 (owner, install-scope part 5): a merged task cleans up after itself (worktree-clean.mjs).
      ...withNote({ text: `${tool(c, 'sanad.mjs')} clean --task --repo ${p(c.repo)}` }, 'git says whether the branch is merged: merged, it removes this worktree and its branch; not yet, it keeps them and says why in one line'),
    ] },
];

// 2026-11-29 (owner, task 1): the notes that wait for the owner are named while the work goes on, and asked only at the
// end, in one list (endListLines). Nothing is asked in the middle.
function ownerList(f) {
  const wait = waitsForOwner(f);
  if (!wait.length) return [];
  // 2026-12-12 (owner, PR 2 item 5, D5): no Question is asked in the middle: each gets the safe default, recorded.
  return [{ text: `FOR THE END LIST (asked once, at the end; go on with the rest): ${wait.length} note(s) that need the owner's words, for the end list, later: asked once the proof and the re-check are done. Ask none of them now: for each, the safe default is built (or nothing, when the choice cannot be undone) and recorded (notes.mjs decide --kind mine)`, plain: true },
    ...wait.map((n) => ({ text: `  NOTE ${n.n}: ${String(n.text || '').slice(0, 160)}`, plain: true }))];
}

// What the end list still waits for ('' = nothing): the proof (when the path has one), the review of the last commit (the
// re-check after a fix) and its report, and every note that can be fixed. With no facts (an older caller) nothing.
function endListWait(f) {
  if (!f || !f.git) return '';
  if (!(noProofStep(f) || proofDone(f))) return 'the proof is not done yet';
  const pins = Array.isArray(f.pins) ? f.pins : [];
  if (!pins.length) return 'the review has not read this change yet';
  if (!f.pinAtHead) return 'the re-check of the fix has not read it yet';
  if (f.reviewReported === false) return 'the re-check has not reported yet';
  if (f.notes && f.notes.known) {
    const owner = new Set(waitsForOwner(f).map((n) => n.n));
    const fixable = (f.notes.open || []).filter((n) => n && !owner.has(n.n));
    if (fixable.length) return `${fixable.length} note(s) still to fix first`;
  }
  return '';
}
const endListReady = (f) => !endListWait(f);

// The one end list: every note that waits for the owner's words, plus the outside lines and the known limits, asked in
// one message with the recommended answer on each line; the owner answers the whole list in one message.
function endListLines(c, f) {
  const wait = f && f.notes && f.notes.known ? waitsForOwner(f) : [];
  // 2026-11-30 (light path B task 2, review): the notes past a reviewer's five (and its also: line) are set aside for the
  // end list from the start; they are closed for the guards, so only this list asks them.
  const later = f && f.notes && f.notes.known && Array.isArray(f.notes.all) ? f.notes.all.filter((n) => n && n.state === 'end-list') : [];
  // 2026-12-08 (owner, last fix part 2, B4): "The end list is asked once, after them": before the proof and the re-check
  // are done, the list is only named for later.
  if (!endListReady(f)) return [{ text: `the end list waits: ${endListWait(f)}; it is asked once, after them, never in the middle`, plain: true }];
  return [
    ...(wait.length || later.length ? [{ text: `${tool(c, 'notes.mjs')} ask --repo ${p(c.repo)} --notes ${p(c.notes)}` }] : []),
    ...(later.length ? [{ text: `${later.length} note(s) past the reviewers' five wait for this list too (notes.mjs ask names them)`, plain: true }] : []),
    // 2026-12-15 (owner, 1.5.0 items 2, 14): a reviewer's OUTSIDE PR line is never asked: it goes on the end list as one
    // line of information; each note the owner decides is shown in four plain lines (notes.mjs ask prints them).
    { text: `ASK THE END LIST, once, in one message: ${wait.length ? `the ${wait.length} note(s) above, each in the four plain lines notes.mjs ask prints, ` : ''}each known limit and each separate PR, one line each with your recommended answer; then answer each note with the owner's words (notes.mjs decide, notes.mjs answer --user; one rule of his own that covers several notes: notes.mjs scope --for N1,N2 --words "<his words>")`, plain: true },
    { text: "each reviewer's OUTSIDE PR line: one line on the end list as information, never asked: add it with backlog.mjs add at once", plain: true },
    // 2026-12-12 (owner, PR 2 item 14, D14): a reviewer's OUTSIDE PR line goes to the repository's one backlog file. Review
    // F14: only after the owner's end-list answer keeps it out of this task; the second look's own OUTSIDE PR lines are
    // added by his answer saved with notes.mjs decide --kind outside (verdict --gate only prints them).
    { text: `${tool(c, 'notes.mjs')} decide --kind outside --words "<his words>" --repo ${p(c.repo)} --notes ${p(c.notes)}` },
    ...withNote({ text: `${tool(c, 'backlog.mjs')} add --repo ${p(c.repo)} --item "<line>"` }, "at once, without asking: each reviewer's OUTSIDE PR line, one --item each, into the repository's backlog file"),
  ];
}

/** One line per owner switch that is on, with where it came from. f.switchHits is read by sanad.mjs. */
export function switchLines(f) {
  const out = [];
  for (const h of f.switchHits || []) {
    const v = String(h.value || '').trim();
    const where = `${h.scope || 'unknown scope'}; origin: ${h.origin || 'unknown'}`;
    // 2026-12-12 (owner, PR 2 item 8): a retired key is no switch; session start names it once. sanad.mjs reads only the
    // live switches into f.switchHits, so none reaches here (review F15: the filter that could never match is gone).
    if (h.key === 'ticketRequired') { if (/^false$/i.test(v)) out.push(`Owner switch on: sanad.ticketRequired = ${v} (${where}) — a commit subject needs no ticket ID`); }
    else if (/^(?:true|yes|on|1)$/i.test(v)) out.push(`Owner switch on: sanad.${h.key} = ${v} (${where})`);
  }
  return out;
}

/** The steps of one size, in order. A tests-only change on the light path has no places list and no second look. */
export function pathFor(lane, { testsOnlyLight = false, designChoice = false, textProof = false, quick = false } = {}) {
  if (!LANES.includes(lane)) throw new Error(`unknown size "${lane}": one of ${LANES.join(', ')}`);
  return STEPS.filter((s) => (s.lanes.includes(lane) || (textProof && lane === 'text' && s.id === 'proof')) && !(testsOnlyLight && s.light) && (s.id !== 'design-choice' || designChoice) && !(quick && QUICK_SKIP.includes(s.id)));
}

/**
 * The steps that are due now: the first step of the path that is not done, and the steps that may run
 * beside it. A fix after the last review is the fix round, whatever else is open.
 */
export function due(f) {
  const steps = pathFor(f.lane, { testsOnlyLight: lightLane(f), designChoice: f.switches.designChoice, textProof: Boolean(f.textProof) && !lightLane(f), quick: Boolean(f.quick) });
  const active = (s) => !s.when || s.when(f);
  const fix = steps.find((s) => s.id === 'fix-round');
  if (fix && active(fix)) {
    // 2026-11-22 (attack): a fix committed after a review is read by its author too, before the re-check.
    const read = steps.find((s) => s.id === 'self-read');
    return read && f.git.clean && !read.done(f) ? [read] : [fix];
  }
  let open = steps.filter((s) => active(s) && !s.done(f));
  const out = [];
  if (f.pins.length) {
    // The reviewers read this commit: the steps before the review are over. Only a proof that still runs
    // beside a full review is printed with the notes; after a re-check the last round prints the proof.
    const from = steps.findIndex((s) => s.id === 'notes');
    const proof = open.find((s) => s.id === 'proof');
    // 2026-12-19 (owner, 1.6.3 item 2): the break plan is written while the reviewers read, so the proof can start after them.
    const plan = open.find((s) => s.id === 'breaks');
    if (proof && plan && f.lastPin.kind !== 'recheck' && !reviewPassed(f)) out.push(plan);
    if (proof && f.lastPin.kind !== 'recheck') out.push(proof);
    open = open.filter((s) => steps.indexOf(s) >= from);
  }
  if (!open.length) return out;
  const first = open[0];
  out.push(first);
  // A step that names the first one as its partner runs beside it, and the other way round.
  for (const s of open.slice(1)) if (s.beside === first.id || first.beside === s.id) out.push(s);
  // 2026-12-22 (owner, 1.6.5 addition): the database seat starts as soon as the size asks for it, beside any step before the code.
  const seat = open.find((s) => s.id === 'database-seat');
  if (seat && !out.includes(seat) && steps.indexOf(first) < steps.indexOf(seat)) out.push(seat);
  // A step with no record of its own is printed until a later record exists, with the next step beside it.
  for (let i = open.indexOf(out[out.length - 1]); out[out.length - 1].unknown && out[out.length - 1].unknown(f) && i + 1 < open.length; i++) out.push(open[i + 1]);
  // The review starts when the passing run and the old-code run are in the proof log, while the breaks finish
  // (2026-11-22: the default; the switch sanad.reviewEarly is gone). The proof is often printed beside a step with no
  // record of its own (the cheap checks), so it need not be the first one printed.
  // 2026-11-30 (owner, part D task 1: the reviews start beside the code, not after it): on the first round the review
  // also starts with the proof itself, once the checks before the proof passed on this commit and nothing holds the
  // proof. The reviewers read the code; the proof's result is a separate record that "ready" still needs.
  // 2026-12-12 (owner, PR 2 item 1, D1: "All checks start together right after the first commit"): once the builder's own
  // read of the first commit is recorded, the checks before the proof, the proof and the review are due together; the
  // checks no longer come first. 2026-12-19 (1.6.3 item 2): with a break plan, "the proof" beside the review is its red check
  // only (reviewPassed), which needs no break plan.
  const together = !f.pins.length && f.git.clean && f.git.ahead > 0 && !proofHold(f, { notes: false });
  const startsTogether = together && out.some((s) => ['checks-before-proof', 'breaks', 'proof'].includes(s.id));
  if (startsTogether) {
    const proof = open.find((s) => s.id === 'proof');
    if (proof && !out.includes(proof) && !(breakPlan(f) && reviewPassed(f) && !(f.has && f.has.breaks))) out.push(proof);
  }
  // 2026-12-15 (owner, 1.5.0 item 44): an early start (earlyStart: the first passing test run on this commit, the own read
  // recorded) makes the review due too, before the remaining tests and the proofs exist.
  if ((startsTogether || earlyStart(f) || (out.some((s) => s.id === 'proof') && f.proof.early)) && f.git.clean) {
    const review = steps.find((s) => s.id === 'review');
    if (review && !review.done(f) && !out.includes(review)) out.push(review);
  }
  return out;
}

// 2026-12-07 (owner, speed part 1, tasks 1 and 2; test 9: 12 worker launches, each 15 to 30 s to start for a command of a
// few seconds): the routine commands of a round run in one shell job, `sanad.mjs round` (run-steps.mjs), that the main
// session starts itself in the background. No worker agent runs them; a worker only writes the tests.
// roundPlan gives the next batch of that job, from the records of the tree as it is now. The job runs a batch, reads the
// records again, and asks for the next batch, until a step fails, the plan pauses or nothing more is due:
//  1. the missing packages, then the places of the changed code (a check of seconds that stops the round on an open place);
//  2. while the builder reads its own diff, or fixes the notes: the checks before the proof (they need no proof);
//  3. once the builder's own read of this commit is recorded and no review reads it yet: the review brief (pin), then a
//     PAUSE: the main session launches the reviews and starts the round again in the same message;
//  4. then, all together (2026-12-12, owner, PR 2 item 1, D1: "All checks start together right after the first commit"):
//     the checks before the proof, the proof of each side (2026-12-19, 1.6.3 item 2: with a break plan only its red check
//     until the long runs may start, finalsMayStart) and the focused tests through the evidence helper, beside the
//     reviews. Heavy jobs (a proof, a test run, the suite) still take this PC's lock one at a time (test-machine-lock.mjs);
//     2026-12-22 (owner, 1.6.5 addition U): from the last re-check on, the whole proof and the suite (when the repo's CI does
//     not run it) are in one batch, and the round pairs them (run-steps.mjs pairOf);
//  5. once the proof is done: the full checks once (Task 3: a whole run that already passed on this tree is not run again).
// { lines: [{ step, text, chain? }], pause, waits }. Lines with no chain run first, in order; then every chain starts at
// once, each running its own lines in order (run-steps.mjs).
export function roundPlan(c, f) {
  const lines = [], waits = [], says = [];
  // 2026-12-22 (third read of 1.6.5): one command that is a side's tests and the suite runs once, as the suite: named "tests",
  // it was no partner of the proof (run-steps.mjs pairOf), so the two ran one after the other.
  const add = (step, text, chain = '') => {
    const had = text && lines.find((l) => l.text === text);
    if (had && had.chain && step === 'suite') had.step = step;
    else if (text && !had) lines.push(chain ? { step, text, chain } : { step, text });
  };
  for (const l of installLines(f)) if (!l.plain) add('packages', l.text);
  if (!(f.git.ahead > 0 && f.git.clean) || f.git.foreign) {
    if (!lines.length) waits.push(f.git.foreign ? 'too many untracked files: the round reads no record of this tree' : 'commit the change first: the round runs on one clean commit');
    return { lines, pause: '', waits };
  }
  const text = f.lane === 'text';
  if (!text && !lightLane(f) && !(c.sides && c.sides.length)) return { lines, pause: '', waits: ['name the proof\'s test command first (sanad.mjs start --side): no check can run without it'] };
  const proof = noProofStep(f) || proofDone(f);
  const before = f.checks.beforeProof !== true && !(proof && f.pinAtHead);
  // 2026-12-09 (owner, sanad-last-4 item 6; test 12 problem 2): the refresh also checks, so a place a commit opened and
  // nothing closed stops the round here, listed in seconds, before the pre-review run starts (it failed twice on them,
  // after about 100 s each). Which wins: this stop comes before pre-review's own places check; that check still runs
  // in pre-review, unchanged.
  if (before && !text && !lightLane(f) && f.has.places) add('places', `${refreshLine(c)} --check ${note(c, 'places.md')}${f.has.check ? ` --check-lines ${note(c, 'check.md')}` : ''}`);
  const beforeLine = before ? preReview(c, ' --before-proof') : '';
  // 2026-12-20 (second read of PR 118): packages are missing here and the second PC is in use: the copy step goes first, as it
  // alone finds that PC down and installs here (run-steps.mjs), also when no test is due; lint and types need the packages.
  if (beforeLine && f.installsIfDown && f.installsIfDown.length && f.suite.sync) add('tests', f.suite.sync);
  // Each side whose tests have no passing receipt on this tree (review, 2026-12-07: a page receipt must not skip the
  // server's tests). Without the per-side facts, as before: all of them, unless one passed. The test machine's sync runs
  // first, alone, so no run there starts on the clone before it is synced.
  // `held`: a side whose command is the whole suite waits for the last review (wholeSide).
  const tests = (chain = '', held = false) => {
    const each = Array.isArray(f.suite.focusedEach) ? f.suite.focusedEach : null;
    const due = (f.suite.focusedRuns || []).filter((r, i) => !(held && wholeSide(f, i)) && (each ? !each[i] : !f.suite.focused));
    if (!due.length) return;
    if (f.suite.sync) add('tests', f.suite.sync);
    // 2026-12-12 (Codex review PR 110 F14): the due test commands shared one chain, so a failing first command dropped
    // the second though ROUND TOGETHER named it started. Each independent command gets its own chain; the lock of this PC
    // (evidence.mjs) still runs them one at a time.
    due.forEach((r, i) => add('tests', r, chain && i ? `${chain} ${i + 1}` : chain));
  };
  // The fix's fast runs (sanad.mjs fastRuns keeps a side it cannot narrow whole), without the whole suite before its time.
  const fastOf = () => (Array.isArray(f.suite.fastRuns) ? f.suite.fastRuns : []).filter((r) => !(f.suite.focusedRuns || []).some((x, i) => x === r && wholeSide(f, i)));
  // The builder's own read of this commit, and every note of the round fixed: before the review and the proof. On a fix
  // commit whose notes are still open, the tests run: a `fixed` answer needs a passing test after the fix. The checks
  // before the proof run meanwhile.
  // 2026-12-15 (owner, 1.5.0 item 44): while an early review still reads, no note holds the proof (fix-round, above).
  const hold = proof ? '' : proofHold(f, { notes: !earlyReading(f) });
  if (hold) {
    if (beforeLine) add('checks before the proof', beforeLine);
    // 2026-12-12 (owner, PR 2 item 15, D15): the fix's own check runs only the tests that read the files it changed
    // (sanad.mjs fastRuns), when they can be named for sure; else each side's whole command, as before. The whole command
    // still runs once on the final tree for the gate's receipt.
    if (f.pins.length && !f.pinAtHead && f.selfRead === f.git.head && f.notes.open.length) {
      // 2026-12-20 (second Codex read of PR 117): never a side whose command is the whole suite; the line says how to name a
      // narrower one (wholeWaits).
      const fast = fastOf();
      const each = Array.isArray(f.suite.focusedEach) ? f.suite.focusedEach : null;
      const anyDue = (f.suite.focusedRuns || []).some((r, i) => (each ? !each[i] : !f.suite.focused));
      if (!fast.length || !anyDue) { tests('', true); if (anyDue) waits.push(...wholeWaits(c, f)); }
      // 2026-12-15 (owner, 1.5.0 item 39): the report of what the fix can affect comes first (scopeLine).
      else { add('rerun scope', scopeLine(c, f)); if (f.suite.sync) add('tests', f.suite.sync); for (const r of fast) add('tests', r); }
    }
    return { lines, pause: '', waits: [`the round waits: ${hold}`, ...waits] };
  }
  // Open notes on this very commit, after its review reported: a fix comes first, so nothing more runs on it.
  // 2026-12-08 (B4, review by Codex): a note that waits for the owner's end list is no fix: it holds nothing here, or a
  // Question returned before the proof would wait for the end list, which waits for the proof.
  const owner = new Set(waitsForOwner(f).map((n) => n.n));
  const open = f.notes.open.some((n) => !owner.has(n.n));
  if (open && f.pinAtHead && f.reviewReported) return { lines, pause: '', waits: ['the open notes are answered first'] };
  if (!f.quick && UNREAD(f).length && f.pinAtHead && f.reviewReported) return { lines, pause: '', waits: UNREAD(f).map((text) => `the round waits: ${text}`) };
  const unnamed = !proof && sidesOf(c).some((s) => !(s.fixFiles && s.fixFiles.length));
  if (unnamed) waits.push('the proof waits: name the files of the fix first (sanad.mjs start --side <name> --fix-files <a,b> -- <test command>)');
  // The review of this commit: the first round's brief, or after a fix the re-check's. It pins the commit; the round
  // stops so the main session launches the reviewers, and in the same message starts the round again, which then starts
  // the checks, the proof and the tests together, beside the reviews. "go quick" has no review.
  // 2026-12-15 (owner, 1.5.0 item 44): while an early review still reads, its re-check waits for its report; the round goes
  // on with the proof and the tests of the remaining work meanwhile.
  if (!f.quick && !f.pinAtHead && f.git.head && earlyReading(f)) waits.push(`the round waits: ${EARLY_WAIT(f)}`);
  else if (!f.quick && !f.pinAtHead && f.git.head && seatWaits(f)) {
    if (beforeLine) add('checks before the proof', beforeLine);
    return { lines, pause: '', waits: [`the round waits: the first review comes after the database report (${f.dbSeat.why}); next prints that step`, ...waits] };
  } else if (!f.quick && !f.pinAtHead && f.git.head) {
    add('review', brief(c, f, f.pins.length ? '--recheck' : pinFlag(f)));
    return { lines, pause: `launch every line of ${note(c, 'launch.md')} in one message, and in that same message start this round again in the background: ${tool(c, 'sanad.mjs')} round --repo ${p(c.repo)} --notes ${p(c.notes)}`, waits };
  }
  // The last round: the re-check of the fix reported with no open note (2026-12-09, review by Codex, note 1: a note that
  // waits for the owner's end list is not open here either).
  const last = f.pinAtHead && f.lastPin && f.lastPin.kind === 'recheck' && f.reviewReported && f.notes.known && !open;
  // 2026-12-15 (owner, 1.5.0 item 39: "after a change, rerun only what the change can affect … The full suite and the
  // full proof run once more at the end, on the final commit, before ready"): while the re-check of a fix reads it (a
  // round after a review that is not the last), the round prints what the fix can affect (scopeLine) and runs
  // only the tests of the touched files (sanad.mjs fastRuns, when they can be named for sure); the last round
  // runs the whole proof, every side's whole test command and the suite, once, on the final commit.
  // 2026-12-19 (owner, 1.6.3 item 2): with a break plan, every round before the long runs may start (finalsMayStart) runs
  // the red check in the proof's place, never a break. 2026-12-22 (addition U): they may from the last re-check on, so the
  // round beside that re-check is this last round already: every side's whole command, not only the fix's own tests.
  const finals = finalsMayStart(f);
  const scoped = f.pins.length > 0 && !last;
  if (scoped) add('rerun scope', scopeLine(c, f));
  // From here every line starts together, each in its own chain (D1).
  if (beforeLine) add('checks before the proof', beforeLine, 'checks');
  if (!proof) {
    if (unnamed) { /* said above */ }
    else if (breakPlan(f) && !finals) {
      if (!f.proof.redCheck) for (const s of narrowSides(c, f)) add('red check', redLine(c, s), `proof ${s.name || 'tests'}`);
    } else if (breakPlan(f) && !(f.has && f.has.breaks)) waits.push('the proof waits: the break plan is due first (breaks.json)');
    else if (oldStuck(f)) waits.push('the round waits: the proof passed on this code, but an older proof entry still blocks it; next names the test that needs a break of its own');
    else {
      // The whole proof (the proof record "ready" reads stays the same, decision I11). A note that waits for the owner's end
      // list is not open here either (2026-12-09, note 1): the end list waits for this proof.
      for (const s of narrowSides(c, f)) add('proof', proofLine(c, s, breakPlan(f)), `proof ${s.name || 'tests'}`);
    }
  }
  // The new tests through the evidence helper, on this tree: the stop gate's check, and the gate's on Small. In a scoped
  // round (item 39, above) only the tests of the touched files, when they can be named for sure; the last round runs
  // every side's whole command.
  const fast = fastOf();
  const each = Array.isArray(f.suite.focusedEach) ? f.suite.focusedEach : null;
  const testsDue = (f.suite.focusedRuns || []).some((r, i) => (each ? !each[i] : !f.suite.focused));
  if (scoped && !finals && fast.length && testsDue) {
    if (f.suite.sync) add('tests', f.suite.sync);
    fast.forEach((r, i) => add('tests', r, i ? `tests ${i + 1}` : 'tests'));
  } else {
    tests('tests', true);
    // A side's command that is the suite's is the suite's run too: which tests run, and why, is said when it starts.
    if (!f.suite.done && f.suite.choice && !chosenRuns(f) && !f.suite.none && (f.suite.focusedRuns || []).some((r, i) => isSuite(f, i) && lines.some((l) => l.text === r))) says.push(f.suite.choice);
  }
  // The suite, once, on the final tree (left to the repo's CI where it runs it), and only the tests the change needs
  // (suite.runs, 1.6.3 item 4). 2026-12-22 (owner, 1.6.5 addition U: "The full suites also started only after the proof ended
  // and took about 10 min more"): with the whole proof, not after it. While that proof cannot start yet (its files, its break
  // plan or a break it lacks are still to be named), the suite waits with it. "go quick" has no review, so no commit is
  // pinned (2026-12-22, third read of 1.6.5: its suite was never started by the round); finalsMayStart asks for the pin elsewhere.
  const suite = suiteRuns(f).filter((r) => !/\(write that spec first/.test(r));
  if (!f.suite.done && !f.suite.ci && suite.length && (proof || lines.some((l) => l.step === 'proof')) && finals) {
    if (f.suite.sync) add('suite', f.suite.sync);
    suite.forEach((r, i) => add('suite', r, i ? `suite ${i + 1}` : 'suite'));
    if (f.suite.choice && !says.includes(f.suite.choice)) says.push(f.suite.choice);   // printed when the round starts it (run-steps.mjs): which tests, and why
  }
  // The full checks read the proof's result, so they come once the proof is done (the round reads the records again after
  // each batch, so a proof of this batch brings them in the next).
  // Third read of PR 118: the full checks need the packages too, so the copy step comes first there as well (it installs here
  // when the second PC is down); a line with no chain runs before every chain.
  if (proof && !beforeLine && !waits.length && !(f.checks && f.checks.full)) {
    if (f.installsIfDown && f.installsIfDown.length && f.suite.sync) add('tests', f.suite.sync);
    add('full checks', preReview(c), 'full checks');
  }
  waits.push(...wholeWaits(c, f));
  return { lines, pause: '', waits, says };
}

// 2026-12-12 (owner, PR 3 item 5, D7): on the developer's first task (no <state>/first-task.json, first-task.mjs), `next`
// adds one EXPLAIN line per due step: what the step does and why, in plain words. The model says it in the developer's
// language. A fixed table: one line per step id, no rule sentence (the rules stay in loop.md).
export const EXPLAIN = {
  'start': 'Sanad turns the ticket into a short list of lines to meet, so nothing in it is forgotten.',
  'places': 'Sanad searches the code for every place that does the same job, so the fix reaches all of them.',
  'check-lines': 'Each ticket line gets a check line: the test that will prove it.',
  'second-look': 'A second AI reads the plan and the places list, to catch a place or a design risk that was missed.',
  'places-closed': 'Every place found is given an outcome (fixed, or why not), so none is left open.',
  'size': 'Sanad sizes the change and shows the plan; this is the one stop for your questions before any code.',
  'design-choice': 'Two designs are shown side by side; you pick one before any code is written.',
  'rests-on': 'Sanad lists what the change counts on outside itself, and checks each one before any code is written.',
  'promises': 'Sanad writes down what the change promises, with a test for each, and every path a hidden value travels.',
  'database-seat': 'A database expert reads the planned query before any code, so a slow or wrong query is caught in the plan.',
  'tests-fix': 'The fix is written, and tests are written beside it from the ticket, not from the fix.',
  'new-tests-once': 'The new tests run once on the fixed code before the commit.',
  'commit': 'The change becomes one commit, so every later check reads the same code.',
  'self-read': 'The author reads the whole diff once as a hostile reviewer and fixes what it finds.',
  'checks-before-proof': 'The checks that need no proof run on the commit: the places list, the ticket quotes and the shape of the tests.',
  'breaks': 'Small planned breaks of the code are written, to show the tests catch real faults.',
  'proof': 'The new tests run on the old code (they must fail) and on the new code (they must pass); the long proof starts with the last review.',
  'review': 'A second AI reviews the change on its own; its notes must be fixed or answered.',
  'notes': 'Each review note is fixed with a test, or answered with a reason.',
  'fix-round': 'After a fix, the changed part is proved again and the reviewer checks the fix.',
  'last-round': 'This is the final code, so the long runs start now, once, beside the last review: the whole proof and the test suite, then the full checks.',
  'verdict': 'The review verdict is read from the records: pass only when every note is closed.',
  'gate': 'The gate reads every result from the records; nothing is typed by hand.',
  'ready': 'The PR text is written and the ready list is checked; then you approve the push.',
  'after-push': 'After the push: the PR is watched, the task\'s numbers are saved and the work tree is cleaned when merged.',
};
const explainLine = (id) => `EXPLAIN: ${EXPLAIN[id] || 'this step moves the task on.'} (first task: say it in one plain sentence, in the developer's language)`;

/** The printed form of the due steps. */
export function render(steps, c, f) {
  const out = [];
  for (const s of steps) {
    out.push(`STEP ${s.id} — loop.md ${s.loop}`);
    if (f && f.firstTask === true) out.push(`  ${explainLine(s.id)}`);
    for (const l of s.lines(c, f)) {
      out.push(l.plain ? `  ${l.text}` : `  ${l.background ? 'BACKGROUND ' : ''}$ ${l.text}`);
    }
  }
  // 2026-12-07 (owner, speed part 1): one shell job runs the round's routine commands; no worker agent runs them.
  const round = c && c.notes && f && f.git ? roundPlan(c, f) : { lines: [], waits: [] };
  for (const w of round.waits || []) if (/name the files of the fix|the round waits/.test(w) || (/ wait for the last review: /.test(w) && !out.includes(`  ${w}`))) out.push(`WAITS: ${w}`);
  // 2026-12-08 (owner, last fix part 2, A2): nothing is added after the go without asking the owner.
  out.push(...planAsks(f));
  // 2026-12-07 (owner, speed part 1, task 1): the start's routine commands (the lines, the places search, the check lines,
  // the second look's brief) are one command too; it stops at the first failure and says what it waits for.
  const startIds = new Set(['start', 'places', 'check-lines', 'second-look']);
  // 2026-12-21 (Codex review of 1.6.5, C5): the ticket file named here is the one the lines step reads (task.json's ticket,
  // else ticket-text.md), as start's FILES line names it; this line named ticket-text.md whatever --ticket was.
  if (c && c.notes && steps.some((s) => startIds.has(s.id)) && !(f.has && f.has.siblings)) {
    out.push(`START: one command runs the lines, the places search, the check lines and the second look's brief, in order: ${tool(c, 'sanad.mjs')} start --repo ${p(c.repo)} --notes ${p(c.notes)} --names NAMES --data DATA (leave --data out only when the change touches no data). Save the ticket's words in ${c.ticket ? p(c.ticket) : note(c, 'ticket-text.md')} first${['small', 'medium'].includes(f.lane) ? `, and write ${note(c, 'design.md')} while it runs` : ''}; it says what it waits for, and a second run skips what is done`);
  }
  // The end's commands (the PR text, then the gate with ready) are one command: it stops at the first failure.
  // 2026-12-12 (PR 3 item 7, R1): the PR text is checked once, by ready's "PR text" item, which names every problem.
  if (c && c.notes && steps.some((s) => s.id === 'ready') && !round.lines.length) {
    out.push(`END: one command writes the PR text and runs the gate with ready, in order: ${tool(c, 'sanad.mjs')} end --repo ${p(c.repo)} --notes ${p(c.notes)}; when ready's PR text item names lines to fill, fill them in ${note(c, 'pr-body.md')} with your words and run it again`);
  }
  if (round.lines.length) out.push(`ROUND: ${round.lines.length} routine command(s) are due; never type them one by one and never hand them to a worker: start ${tool(c, 'sanad.mjs')} round --repo ${p(c.repo)} --notes ${p(c.notes)} ${c.engine === 'codex' ? 'once' : 'once, as a background shell job (run_in_background)'}; it runs the first ones in order, pauses once for the reviews, then starts the checks and the tests of the changed code together (the whole proof and the full suite, side by side, only from the last re-check on), and stops when a step fails. Start it exactly as written here, with nothing before or after it (no cd, no "> file", no filter: the push guard reads its receipts only in its own output, and the round refuses any other form)${c.engine === 'codex' ? '' : `; ${waitStatusText(c, 'round', true)}`}`);
  return out;
}
