#!/usr/bin/env node
// sanad.mjs — prints what is due for the task, from the records of the current tree. It only prints.
//
//   node sanad.mjs start --repo <repo> --notes <dir> [--base <ref>] [--engine claude|codex] [--ticket <file>]
//                        [--suite <words of the full-suite command>] [--suite-ci <CI job>]
//                        [--side <name> [--cwd <dir>] [--server] [--fix-files <a,b>] -- <test command>]
//   node sanad.mjs next    [--repo <repo>] [--notes <dir>] [--last]   the steps due now, with whole commands
//   node sanad.mjs status  [--repo <repo>] [--notes <dir>]            real numbers only
//   node sanad.mjs ready   [--repo <repo>] [--notes <dir>]            the required list, done or not, for this tree
//   node sanad.mjs owed    [--repo <repo>] [--notes <dir>]            what a push-now decision left open
//   node sanad.mjs pr-body [--repo <repo>] [--notes <dir>] [--out <file>]   the evidence block for the PR text
//   node sanad.mjs start ... --names <a,b> [--data <x>]   also runs the lines, the places search, the check lines, the second-look brief
//   node sanad.mjs round   [--repo <repo>] [--notes <dir>]            runs the round's routine commands (run-steps.mjs)
//   node sanad.mjs end     [--repo <repo>] [--notes <dir>]            runs pr-body and ready (its PR text item checks the text), then EXPLAIN THE TASK
//   node sanad.mjs clean   [--task] [--repo <repo>] [--keep <dir>]    removes merged Sanad worktrees (worktree-clean.mjs)
//   node sanad.mjs remote  [--repo <repo>] [--notes <dir>] --words "<the owner's words>"   the second PC for this task only
//                          when the owner typed that he wants it (second-pc.mjs)
//   node sanad.mjs ci-answer --repo <repo> [--notes <dir>] --words "<the owner's whole reply>"   saves the owner's yes or no to
//                          "Does this repository's CI run the full test suite on every pull request?" (sanad.suiteInCi)
//
// 2026-11-19: the notes folder was picked by hand, the path lists were typed three times a round, three
// files gave three step orders, the owner heard "10 minutes" when 28 were left, a suite ran four times,
// and a push went out with the proof at 7 of 48. So one command prints the steps with every path filled.
//
// Rules of this file:
// - A step is done only by facts read from saved files and records (the lists' own open lines, the proof
//   record, the review pins, the evidence receipts). A done mark typed into task.json is never read.
// - It starts no process but git, and runs no check: every printed command is typed by the author, so
//   the guards see it in the session log as today. Three commands are the exception (2026-12-07, owner, speed part 1):
//   `start --names`, `round` and `end` run the printed steps in order through run-steps.mjs, which prints only the
//   record lines it checked on disk; the guards credit a plain run of `sanad.mjs round` as the evidence runs it holds.
// - A missing or broken record file reads as "not done". No command here stops on one.
// - `next` reads no file of the repository (2026-12-13, owner: no CI file is read either); with more than 200 untracked
//   files it says so and reads no proof record for that tree.
import cp from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain, runMain } from './is-main.mjs';
import { parseSiblings, jobOpenReason, openSiblingNames } from './siblings.mjs';
import { databaseSeat } from './database-seat.mjs';
import { requestStart, report as timerReport, workMinutes, sessionTimer, timerOf, bindTimer } from './sanad-timer.mjs';
import { readRecord, codeFingerprint, recordKey, redChecked, oldEntries } from './proof-record.mjs';
import { foreignLine as foreignText } from './change-set.mjs';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { ticketIdsIn, ticketRule, ticketTextOf } from './check-commits.mjs';
import { beforeProofPassed, notesInputs, BEFORE_PROOF_FILES, readFullRun, fullRunFits, fullRunNotesFit, notesKey, cacheFile, workTree } from './pre-review-cache.mjs';
import { sessionRuns, seenReceipts, seenFailures, programOf, seenRecord, reviewRecord, firstRound, taskStartSeen, launchPrompts, launchRole, recordLinesOf, recordLine, RECORD_WORD } from './trusted.mjs';
import { codexHere, modelsFile, taskWriter } from './models.mjs';
import { isFirstTask } from './first-task.mjs';
import { startRoundRecord, HELD_LINE, ownRoundCall, launchTimes, seenRounds, roundHolds, roundReceipts, roundReceiptWhy, fullRunTime, filteredRunSeen } from './run-record.mjs';
import { due, render, switchLines, breakPlan, pathFor, pageSide, GATE_DIR, REMOTE_DIR, q, TEXT_NO_SUITE, PLAN_HEADINGS } from './steps.mjs';
import { readProject, projectLines } from './project.mjs';
import { factsAtStart } from './project-facts.mjs';
import { planFacts, ADDED_MARK } from './plan-places.mjs';
import { narrowRun } from './helper-tests.mjs';
import { affectedTests, NODE_TEST } from './rerun-scope.mjs';
import { browserState } from './browser-check.mjs';
import { specFor, writeSpec } from './specs.mjs';
import { ranCommand, ranTests, remoteWords } from './test-runs.mjs';
import { remoteCommand } from './evidence.mjs';
import { holdToLimit, heldLine, coreLimit, modeLine } from './cores.mjs';
import { integrationOf } from './integration.mjs';
import { restsOnState, RESTS_ON_FILE, HEADING as RESTS_ON_HEADING } from './rests-on.mjs';
import { promisesState, breakerWhy, brokenRun, acceptedBreaks, carriedLimits, PROMISES_FILE, HEADING as PROMISES_HEADING } from './promises.mjs';
import { SECTIONS as SHORT_SECTIONS, SHORT_FILE, PLAN_FILE as FULL_PLAN_FILE } from './plan-stop.mjs';
import { BEFORE_NOW_FILE, FILES_LABEL, OUTSIDE_LABEL, TABLE_HEAD, TABLE_RULE } from './before-now.mjs';
import { readBehaviours } from './behaviours.mjs';
import { readSplit } from './split.mjs';
import { recheckSize, signalReason, planSizeLine } from './size-recheck.mjs';
import { suiteCover, choiceLine, ciLineOf } from './suite-choice.mjs';
import { ranNone, testCount } from './run-summary.mjs';
import { faultLine, remoteTool } from './remote-tools.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `sanad.mjs — prints what is due for the task, from the records of the current tree; start --names, round and end run the printed steps.
Usage: node sanad.mjs start --repo <repo> --notes <dir> [--base <ref>] [--engine claude|codex] [--ticket <file>] [--suite <words>] [--suite-ci <job>]
            [--names <a,b> [--data <owner.field>]] [--side <name> [--cwd <dir>] [--server] [--fix-files <a,b>] -- <test command>]
       node sanad.mjs next|status|ready|owed|pr-body [--repo <repo>] [--notes <dir>] [--last] [--out <file>]
       node sanad.mjs round|end [--repo <repo>] [--notes <dir>]
       node sanad.mjs size [--repo <repo>] [--notes <dir>] --files <planned files> [--names <names>]
       node sanad.mjs self-read [--repo <repo>] [--notes <dir>] --found <what you found and fixed, or none>
       node sanad.mjs quick|remote [--repo <repo>] [--notes <dir>] --words "<the owner's words>"
       node sanad.mjs history-ask|history-yes [--repo <repo>] [--notes <dir>] [--words "<the owner's whole reply>"]
       node sanad.mjs ci-answer --repo <repo> [--notes <dir>] --words "<the owner's whole reply: yes or no>"
       node sanad.mjs clean [--task] [--repo <repo>] [--keep <worktree>]
       node sanad.mjs push-check [--repo <repo>] [--base <integration branch>] [--remote <name>] [--session-log <file.jsonl>]
It only prints; run each command it prints alone, as printed.
Example: node {script} next --repo /work/shop --notes /work/notes/shop-142`);

// The task's own folder on the test machine (2026-12-06, task-folder.mjs); a copy without the remote tools writes local specs.
// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
// for that task. Its name and address stay saved in the settings. Without that sentence all work runs on this PC, even when
// the settings name a second PC." Every remote decision here reads second-pc.mjs: secondPc (is it on for this task, and
// its folder there) and recordAsk (`sanad.mjs remote --words`). A copy without the remote tools has no second PC.
let secondPcOf = (top) => ({ on: false, host: '', why: 'no-tools' });
let remoteTools = null, secretIn = () => '';
// 2026-12-22: only a copy without the remote tools is silent; any other error of theirs is one line, once (remote-tools.mjs).
let faultSaid = '';
const sayFault = (e) => { const line = faultLine(e); if (line !== faultSaid) process.stderr.write(line + '\n'); faultSaid = line; };
try {
  const tools = await remoteTool('second-pc.mjs');
  if (tools) {
    ({ secretIn } = await import(new URL('../../../scripts/remote/secret-words.mjs', import.meta.url)));
    remoteTools = tools;
    secondPcOf = (top, notes) => { try { return tools.secondPc(top, { notes }); } catch (e) { sayFault(e); throw e; } };
  }
} catch (e) { sayFault(e); }

export const EVIDENCE_OPEN = (tree) => `<!-- sanad-evidence tree=${tree} -->`;
export const EVIDENCE_CLOSE = '<!-- /sanad-evidence -->';
export const EVIDENCE_MARK = /<!-- sanad-evidence tree=([0-9a-f]*) -->/;
const FOREIGN_LIMIT = 200;
// The time budget of each size, in work minutes (2026-11-30, owner, light path A task 3): the targets on the timed
// small ticket. `git config sanad.budgetSmall|budgetMedium|budgetBig <minutes>` sets one; a text change uses Small's.
// 2026-12-12 (owner, PR 2 item 6): "Budgets are shown, never enforced." The budget and the minutes used are printed
// (ready, pr-body, and next once past it); nothing stops at it, and no note goes to the end list because of it.
export const BUDGET_DEFAULTS = { small: 20, medium: 40, big: 75 };
/** The budget of a lane: { size, minutes, from }. `sw` holds the sanad.* settings, keys in lower case. */
export function budgetOf(lane, sw = {}) {
  const size = lane === 'medium' || lane === 'big' ? lane : 'small';
  const key = 'budget' + size[0].toUpperCase() + size.slice(1);
  const set = Number(String(sw[key.toLowerCase()] ?? '').trim());
  return Number.isFinite(set) && set > 0 ? { size, minutes: set, from: `git config sanad.${key}` } : { size, minutes: BUDGET_DEFAULTS[size], from: 'default' };
}
// The file of the notes folder that names the task's timer folder (written by start).
export const TIMER_FILE = 'timer-dir.txt';
/** The task's timer folder: the folder start saved, the notes folder when it holds timer.tsv, else this session's timer when it is this repository's. */
// 2026-12-21 (Codex review of 1.6.5, C2): the saved timer comes first. A stray timer.tsv in the notes folder (an older run's
// `end --notes`) hid it, and the budget line showed that file's minutes. The same order as sanad-timer.mjs reads a folder.
// 2026-12-22 (review of 1.6.5): read by sanad-timer.mjs timerOf itself, so a timer of another task is not read here either.
export function taskTimer(notes, top) {
  const own = notes ? timerOf(notes).dir : '';
  if (own && fs.existsSync(path.join(own, 'timer.tsv'))) return own;
  const active = sessionTimer();
  const name = path.basename(String(top || '')).replace(/[^A-Za-z0-9_.-]/g, '_');
  return active && name && path.basename(active).endsWith('-' + name) ? active : '';
}
// The suite left to CI with no CI job named (2026-11-30, owner, light path A task 1).
// 2026-12-12 (owner, PR 2 item 2): "The full suite runs on the project's own GitHub CI for every task size; it runs locally
// once only when the project's CI lacks it." So every size leaves it to CI when the owner said the repo's CI runs it
// (suiteInCi); a text change keeps no suite run at all, CI or not, as before.
export const SMALL_CI = "the PR's CI checks (the full suite runs on the repo's CI, not on the test machine)";
// The sizes whose full suite may be left to CI (lane names and the size check's names).
export const CI_SIZES = ['tiny', 'text', 'small', 'medium', 'big'];
const TEXT_SIZES = ['tiny', 'text'];
// 2026-12-13 (Codex re-check r4, PR 110 F5): what ready, the PR text and the steps say of a text-only change's suite
// (steps.mjs TEXT_NO_SUITE, one text for all three).
export { TEXT_NO_SUITE };
/**
 * Whether the full suite of a change of this size is left to CI: a text change always (it runs no suite), a code change
 * when the owner said yes (`cover`: suiteInCi). An unknown size is never left to CI. ready, pr-body and the steps read
 * this one rule.
 */
export function leftToCi(size, cover) {
  if (!CI_SIZES.includes(String(size || ''))) return false;
  return TEXT_SIZES.includes(size) || Boolean(cover && cover.all);
}
// 2026-12-12 (owner, PR 2 item 8): "Delete the old slow path and the old sanad.* switches it used." sanad.stopRound,
// sanad.lateCheckLines and sanad.outsideList are read by nothing any more: one still set changes nothing and blocks
// nothing. Session start names each one once, with what took its place; its RETIRED_KEYS list (hooks/session-start.js) is
// the one source (review F15: the unused copy here is gone).
// 2026-12-13 (owner, CI answer, PR 110): "PR 110, the CI reader: delete it completely. No workflow file is read or parsed.
// Instead one saved answer per repository: at the first plan stop Sanad asks the owner once, "Does this repository's CI
// run the full test suite on every pull request? yes or no", and saves it per repository and machine (git config
// sanad.suiteInCi). yes: the full suite is left to CI. no, or no answer yet: the suite runs here once. One line in the task
// says which and why." The workflow reader of earlier rounds (C6 2026-12-08 to CI rule r5) is gone with its tests.
export const SUITE_IN_CI = 'sanad.suiteInCi';
export const CI_QUESTION = "Does this repository's CI run the full test suite on every pull request? yes or no";
/**
 * The owner's answer for this repository: { all, answer, line, ask }. `all`: the suite is left to CI (exactly "yes");
 * `answer`: 'yes', 'no', '' (not asked yet) or 'other'; `line`: the one CI line of the task; `ask`: the question, only
 * when no answer is saved. Read only from the repository's own config file with no include followed (--local
 * --no-includes): no file of the repository, no include and no global setting can set it.
 */
export function suiteInCi(top) {
  const v = git(top, ['config', '--local', '--no-includes', '--get', SUITE_IN_CI]);
  const said = v === null ? '' : v;
  const key = `git config ${SUITE_IN_CI}`;
  if (said === 'yes') return { all: true, answer: 'yes', line: `CI: the full suite is left to CI — the owner said yes (${key})` };
  if (said === 'no') return { all: false, answer: 'no', line: `CI: the full suite runs here once — the owner said no (${key})` };
  if (!said) return { all: false, answer: '', ask: CI_QUESTION, line: `CI: the full suite runs here once — not asked yet (${key} is not set)` };
  return { all: false, answer: 'other', line: `CI: the full suite runs here once — ${key} holds "${said.replace(/\s+/g, ' ').slice(0, 40)}", not yes or no` };
}
/** 2026-12-20 (the live try of 1.6.3): what the final check says of chosen tests whose passing run only its saved record shows. */
export const SAVED_NOT_SEEN = 'the chosen tests passed and their run is saved, but the session does not show its end yet (a background job shows it only after the call that waited for it ended): run this command again in a new call; only when it stays so, run their own spec once more (auto-suite-*.json in the evidence folder), never the whole suite';
/** One folder, written either way (slashes, a trailing slash, and on Windows the letter case). */
// 2026-12-01 (CI on main, the Windows runner): a receipt keeps the folder's real path (C:/Users/runneradmin/...) and a
// task the short spelling of the same folder (C:/Users/RUNNER~1/...); a link or junction is another such pair. The real
// folders are compared; a folder that does not exist is compared by its written path, as before.
const realFolder = (x) => { const r = path.resolve(String(x || '.')); try { return fs.realpathSync.native(r); } catch { return r; } };
export const sameFolder = (a, b) => { const n = (x) => realFolder(x).replace(/\\/g, '/').replace(/\/+$/, ''); return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b); };
export const QUICK_RECORD = 'quick.json';
// 2026-12-16 (Codex recheck PR 113, family 24, round 2): on a split task a record lives in its PR's own file (size-pr2.json).
const prFile = (name, pr) => (Number.isInteger(pr) && pr > 0 ? name.replace(/\.json$/, `-pr${pr}.json`) : name);
// 2026-12-09 (owner): "At the plan stop of a Small or Medium task, Sanad says which lane it recommends and why, in the
// plan's first line: "go quick" when the task has no risk signal, "go" (the full lane) when it has one. I still answer with
// one word. A new setting, sanad.quickUpTo, with values none (default), small, medium: a task of that size or smaller with
// no risk signal takes the quick lane by itself, and the plan line says so. A task with a risk signal, and every Big task,
// always take the full lane, whatever the setting. With the default none, nothing changes but the recommendation line."
// A risk signal: a signal riskOf counts (every medium or big signal of the size check but both sides alone), a size up (a
// fact the size check missed), or a size check with no answer. Which rule wins: loop-rare-cases.md "The user's switches".
export const QUICK_UP_TO = ['none', 'small', 'medium'];
/** The owner's sanad.quickUpTo: { value } (none when not set), with `bad` when it holds another word (read as none). */
export function quickUpToOf(top, get = (k) => git(top, ['config', '--get', k])) {
  const v = String(get('sanad.quickUpTo') || '').trim().toLowerCase();
  return !v ? { value: 'none' } : QUICK_UP_TO.includes(v) ? { value: v } : { value: 'none', bad: v };
}
/**
 * The lane of a task at the plan stop: { lane: 'quick'|'full'|'', auto, line }. `auto`: the setting takes the quick lane by
 * itself. `line`: the LANE line, the plan's first line ('' where nothing is said: a Big task, or a tiny one, with no setting).
 */
export function laneAdvice({ size, risk = [], up = null, upTo = { value: 'none' } } = {}) {
  const set = QUICK_UP_TO.includes(upTo && upTo.value) ? upTo.value : 'none', at = SIZE_ORDER.indexOf(size);
  const bad = upTo && upTo.bad ? ` (sanad.quickUpTo = ${upTo.bad} is not none, small or medium: read as none)` : '';
  const S = sizeTool?.SIGNALS || {};
  const why = risk == null ? ['the size check gave no answer'] : [...risk.map((k) => S[k]?.label || k), ...(up && up.fact ? [`the fact the size check missed: ${up.fact}`] : [])];
  const planStop = size === 'small' || size === 'medium';
  if (size === 'big') return { lane: 'full', auto: false, why: 'a big task', line: set !== 'none' || bad ? `LANE: the full lane — a big task always keeps the review, whatever sanad.quickUpTo says${bad}` : '' };
  if (at < 0) return { lane: '', auto: false, why: '', line: '' };
  if (why.length) return { lane: 'full', auto: false, why: `risk signal: ${why.join('; ')}`, line: planStop || set !== 'none' ? `LANE: I recommend "go" (the full lane) — risk signal: ${why.join('; ')}; the review stays, whatever sanad.quickUpTo says${bad}` : '' };
  if (set !== 'none' && at <= SIZE_ORDER.indexOf(set)) return { lane: 'quick', auto: true, line: `LANE: the quick lane, taken by your setting sanad.quickUpTo = ${set} — a ${size} task with no risk signal: no reviewer reads it, and the reports start NOT REVIEWED; "go" goes on` };
  return { lane: 'quick', auto: false, line: planStop ? `LANE: I recommend "go quick" — a ${size} task with no risk signal; "go" keeps the full lane with the review${set !== 'none' ? ` (sanad.quickUpTo = ${set} covers smaller tasks only)` : ''}${bad}` : '' };
}
/** Who chose the quick lane, for the reports' NOT REVIEWED line. */
export const quickWho = (q) => (q && q.by === 'setting' ? `the owner's setting ${q.words} took the quick lane` : `the owner said "${String(q && q.words).replace(/\s+/g, ' ')}"`);
// The size check's signals that make the break plan due on Medium: every medium or big signal but "both sides" (code on the
// page and the server alone names no rule at risk). Null when the size check gave no answer.
export function riskOf(judged) {
  if (!judged || typeof judged !== 'object' || !judged.signals || typeof judged.signals !== 'object') return null;
  const S = sizeTool?.SIGNALS || {};
  return Object.keys(judged.signals).filter((k) => k !== 'bothSides' && S[k] && S[k].size !== 'small' && S[k].size !== 'tiny');
}
// 2026-12-21 (Codex review of 1.6.5, findings 4 and 6): what the plan's size record says of its big LOOK lines (`look`, a risk
// in the body of a named function, not sized), as risk names. They keep the review as a sized risk does (no quick lane by the
// setting) and owe the risk-files seat on a Small or Medium task. A record that does not say counts as a risk, in words:
// size-check.mjs recordLook. [] when there is no such line, or no plan was saved.
const LOOK_UNKNOWN = 'the saved plan does not say which risks its functions hold (run the size step again, with --names)';
export function savedLook(rec) {
  if (typeof sizeTool?.recordLook !== 'function') return [LOOK_UNKNOWN];
  const saved = sizeTool.recordLook(rec);
  return saved.known ? Object.keys(saved.look) : [LOOK_UNKNOWN];
}
/** The risks the saved plan was sized with (saveSize writes `risk` only when there are some); one of another shape is a risk. */
const plannedRisk = (rec) => (rec.risk === undefined ? [] : Array.isArray(rec.risk) && rec.risk.every((k) => typeof k === 'string') ? rec.risk : [LOOK_UNKNOWN]);
/** riskOf with the plan's big LOOK lines added; null stays null (no answer). */
const withLook = (risk, rec) => (risk == null ? null : [...new Set([...risk, ...savedLook(rec)])]);

// The only process this file starts. cp.execFileSync is read at call time, so a test can swap it.
function git(repo, args) {
  try { return cp.execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).replace(/\r?\n$/, ''); }
  catch { return null; }
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const listOf = (j, key) => (Array.isArray(j) ? j : Array.isArray(j?.[key]) ? j[key] : []).filter((x) => x && typeof x === 'object');
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const stateDir = () => process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
// The shared stores of the notes folder (notes-dir.mjs). Used when it is installed; never needed to read.
const notesDir = await import('./notes-dir.mjs').catch(() => null);
// The size tool, to judge the change as it is now (the tests-only lane).
const sizeTool = await import('./size-check.mjs').catch(() => null);
// The notes with the guards' own numbers (notes.mjs reads the session log with the scanner's reader).
// Loaded only when the notes are read (after the first review, and for status, ready, owed and pr-body):
// `next` before the review loads neither.
let notesTool = null, noteCheck = null;
export async function loadNotesTools() {
  notesTool ||= await import('./notes.mjs').catch(() => null);
  noteCheck ||= await import('./note-check.mjs').catch(() => null);
}

// The completed reviewer runs of a scan: [{ launchAt, doneAt }]. Not known gives null.
const reviewsOf = (scan) => (scan && Array.isArray(scan.reviews) ? scan.reviews.filter((r) => r && r.launchAt && r.doneAt) : null);

// A review of a pinned commit counts only when a reviewer run that started after the pin was saved has reported.
// No list of runs, or a pin with no saved time: not shown, so not counted.
// A round of several reviewer seats needs a finished report for each seat: one later report is not the round.
// 2026-11-20: reviewers launched together share one launch time, so a run is told apart by its own launch id,
// never by its time. A seat of the other engine leaves a report file in the notes folder and no scanned run:
// the file counts when it is newer than the pin (`reports`: the times of such files, in ms). When the runs
// carry neither an id nor a seat, the seats of the round cannot be matched: one finished run after the pin is
// the round (the rule the push guard has always used), and `matched` is false so `ready` says so.
// A run launched before the pin is never tied to the round.
const OTHER_SEAT = /\b(?:other|codex|claude)\b/;
const runId = (r) => String(r.id || r.launchId || r.agentId || r.callId || '').trim();
export function reviewProgress(pin, reviews, reports = [], reportFiles = []) {
  const seats = Array.isArray(pin && pin.seats) ? pin.seats.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean) : [];
  const need = Math.max(1, new Set(seats).size);
  const from = Date.parse(pin && pin.at);
  if (!Number.isFinite(from)) return { need, have: 0, matched: true };
  // 2026-11-25 (owner): a medium round is the task's own fresh eyes and one review by the other engine. Each seat
  // counts only its own engine: two runs of the task's engine never fill both seats. The other engine is a report
  // file of the other prefix (`reports`); with no session scan, the task's own seat is a file of its own prefix
  // (`reportFiles` holds both prefixes, so its own files are the ones `reports` does not hold).
  const unique = [...new Set(seats)];
  if (unique.length === 2 && unique.includes('fresh eyes') && unique.includes('other engine')) {
    const newer = (list) => (Array.isArray(list) ? list : []).filter((t) => Number.isFinite(t) && t > from).length;
    const other = newer(reports) > 0 ? 1 : 0;
    const own = Array.isArray(reviews)
      ? (reviews.some((r) => Date.parse(r.launchAt) >= from && Number.isFinite(Date.parse(r.doneAt))) ? 1 : 0)
      : (newer(reportFiles) - newer(reports) > 0 ? 1 : 0);
    return { need: 2, have: own + other, matched: true, ...(Array.isArray(reviews) ? {} : { fromFiles: newer(reportFiles) > 0 }) };
  }
  if (!Array.isArray(reviews)) {
    // 2026-11-20: no session scan, so no run is known. A seat is reported when its report file is newer than the pin.
    // 2026-12-20 (second Codex read of PR 117): one more file of its own engine never stands for the other engine's report.
    const newer = (list) => (Array.isArray(list) ? list : []).filter((t) => Number.isFinite(t) && t > from).length;
    const filed = newer(reportFiles), others = unique.filter((s) => OTHER_SEAT.test(s)).length;
    const other = Math.min(others, newer(reports));
    return { need, have: other + Math.min(need - others, filed - (others ? newer(reports) : 0)), matched: true, fromFiles: filed > 0 };
  }
  const after = reviews.filter((r) => Date.parse(r.launchAt) >= from && Number.isFinite(Date.parse(r.doneAt)));
  const mine = unique.filter((s) => !OTHER_SEAT.test(s)), wantsOther = mine.length < unique.length;
  const filed = wantsOther && (Array.isArray(reports) ? reports : []).some((t) => Number.isFinite(t) && t > from);
  if (!after.length) return { need, have: filed ? 1 : 0, matched: true };
  // 2026-12-20 (Codex attack on PR 117): the other engine's seat is filled by its report alone, never by one more run of this
  // task's engine; in a full round each own seat needs a run of its own name, as "ready" asks (trusted.mjs firstRound).
  // `role`: what the launch text says it was launched for (withRoles); a re-check's two reviewers share one seat name.
  const named = new Set(after.map((r) => String(r.role || r.seat || '').trim().toLowerCase()));
  const told = pin.kind === 'full' ? !named.has('') && !named.has('re-check') : mine.length > 1 && after.every((r) => r.role);
  if (told && mine.length) return { need, have: mine.filter((s) => named.has(s)).length + (filed ? 1 : 0), matched: true };
  if (after.every((r) => runId(r))) return { need, have: Math.min(wantsOther ? mine.length : need, new Set(after.map(runId)).size) + (filed ? 1 : 0), matched: true };
  if (after.every((r) => typeof r.seat === 'string' && r.seat.trim())) {
    const named = new Set(after.map((r) => r.seat.trim().toLowerCase()));
    return { need, have: Math.min(need, named.size + (filed && ![...named].some((s) => OTHER_SEAT.test(s)) ? 1 : 0)), matched: true };
  }
  return { need, have: need, matched: need <= 1 };
}
/** The runs with the role their launch text names. Read only when a pin of several seats has as many finished runs as own
 *  seats and their names do not fill them (the scanner reads a name in the notes folder's path too). */
export function withRoles(pin, reviews, transcript) {
  const mine = (pin && Array.isArray(pin.seats) ? pin.seats : []).map((s) => String(s).trim().toLowerCase()).filter((s) => !OTHER_SEAT.test(s));
  const after = mine.length > 1 && Array.isArray(reviews) ? reviews.filter((r) => Date.parse(r.launchAt) >= Date.parse(pin.at) && Number.isFinite(Date.parse(r.doneAt))) : [];
  if (after.length < 2 || mine.every((s) => after.some((r) => String(r.seat || '').trim().toLowerCase() === s))) return reviews;
  const prompts = launchPrompts(transcript);
  return reviews.map((r) => { const { role } = launchRole(prompts.get(r.id)); return role ? { ...r, role } : r; });
}
export function reviewReported(pin, reviews, reports, reportFiles) {
  const { need, have } = reviewProgress(pin, reviews, reports, reportFiles);
  return have >= need;
}

/**
 * The reviewer runs of the round of pins[index], among the rounds from the last full one on: each launch belongs to one round
 * only. It is the round it was launched in, before the next pin; but a run started as a first-round reviewer (every re-check
 * Sanad prints says "re-check") reads the whole change, so it never stands for a later round. Launched late it fills its own
 * seat of the full round, unless a later round has a seat of that name: then it is not certain, and it counts for none.
 * 2026-12-23 (last read of 1.6.5): the late reviewer of the first round also counted for the fix round it was launched in, so
 * the final checks started though nobody had read that fix.
 * The role is read from the launch text when the log holds it: the scanner names a run by its whole text, folder names too.
 */
export function runsOfRound(pins, index, reviews, transcript = '') {
  const from = pins.map((p) => p && p.kind).lastIndexOf('full');
  if (!Array.isArray(reviews) || from < 0 || index < from) return reviews;
  const rounds = pins.slice(from), starts = rounds.map((p) => Date.parse(p && p.at));
  const owed = pinSeats(rounds[0]), later = new Set(rounds.slice(1).flatMap(pinSeats));
  let prompts = null;
  const roundOf = (r) => {
    const at = starts.reduce((last, start, i) => (Date.parse(r.launchAt) >= start ? i : last), -1);
    if (at <= 0) return at;
    prompts ||= launchPrompts(transcript);
    const said = launchRole(prompts.get(r.id)), seat = said.role ? (said.recheck ? 're-check' : said.role) : low(r.seat);
    return !owed.includes(seat) ? at : later.has(seat) || OTHER_SEAT.test(seat) ? -1 : 0;
  };
  return reviews.filter((r) => roundOf(r) === index - from);
}
const low = (s) => String(s || '').trim().toLowerCase();
const pinSeats = (p) => (Array.isArray(p?.seats) ? p.seats.map(low).filter(Boolean) : []);

/**
 * True when every round before the last pin is in: each pin from the last full round up to the one before the last has a
 * finished report of every seat it owed. A reviewer run counts for the round it was launched in, before the next pin.
 * 2026-12-22 (owner, 1.6.5 addition U): "Item C still refuses the full proof before and during the first review round."
 * No full round, a pin with no saved time, or seats that cannot be matched to their runs: false.
 * 2026-12-22 (third read of 1.6.5): a pin that names no seat owed one report, whatever its round had: who was owed is not
 * known, so it is not in. And a reviewer of the full round launched again after the next pin fills its own seat, as "ready"
 * counts it (trusted.mjs firstRound), unless a later round has a seat of that name: else the wait for it could never end.
 */
export function earlierRoundsIn(pins, { reviews, transcript = '', dir, engine }) {
  const from = pins.map((p) => p && p.kind).lastIndexOf('full');
  if (from < 0 || from >= pins.length - 1) return false;
  return pins.slice(from, -1).every((pin, i) => {
    if (!Number.isFinite(Date.parse(pin?.at)) || !Number.isFinite(Date.parse(pins[from + i + 1]?.at)) || !pinSeats(pin).length) return false;
    const mine = Array.isArray(reviews) ? withRoles(pin, runsOfRound(pins, from + i, reviews, transcript), transcript) : null;
    const which = pin.kind === 'full' ? { firstRoundOnly: true } : { round: Number(pin.round) || 0 };
    const { need, have, matched } = reviewProgress(pin, mine, otherReports(dir, engine, false, which), mine ? [] : otherReports(dir, engine, true, which));
    return matched === true && have >= need;
  });
}

// The finish times of the reports the other engine left in the notes folder (codex-review.md, codex-whole.md,
// claude-fresh.md, ...). The folder is the one notes-dir.mjs names. An empty file is no report.
const FINISHED_REPORT = /^[ \t]*(?:[-*•>#]+[ \t]*)?[`*_]*RECOMMEND:[`*_ \t]*(?:PASS|FAIL)(?![|\w])/m;
// 2026-12-12 (owner, PR 3 item 1, D2): on a Claude task with no Codex on the machine, the other engine's seat is the second
// reviewer, a fresh `claude -p` process; its reports are second-review.md and second-bigfix-<r>.md.
// A Claude task reads both prefixes (codex-* when Codex is here, second-* when not); a Codex task reads claude-*.
export const otherPrefixes = (engine) => (engine === 'codex' ? ['claude-'] : ['codex-', 'second-']);
/** Whether the other engine's read of the fix of check `round` (<other>-bigfix-<round>.md) finished after `after` (ms). */
export function bigFixRead(dir, engine, round, after) {
  if (!dir || !Number.isInteger(Number(round))) return false;
  let folder = dir;
  try { const p = notesDir?.paths?.(dir)?.dir; if (typeof p === 'string' && p) folder = p; } catch { /* the folder as given */ }
  return otherPrefixes(engine).some((prefix) => {
    const file = path.join(folder, `${prefix}bigfix-${Number(round)}.md`);
    try {
      const st = fs.statSync(file);
      return st.isFile() && st.size > 0 && (!Number.isFinite(after) || st.mtimeMs > after) && FINISHED_REPORT.test(readText(file).replace(/^﻿/, ''));
    } catch { return false; }
  });
}
/** `round`: the re-check a report must be of; a late report of another round (codex-recheck-1-risk.md) is none of it. */
export function otherReports(dir, engine, every = false, { firstRoundOnly = false, round = 0 } = {}) {
  const out = [];
  if (!dir) return out;
  let folder = dir;
  try { const p = notesDir?.paths?.(dir)?.dir; if (typeof p === 'string' && p) folder = p; } catch { /* the folder as given */ }
  const prefixes = otherPrefixes(engine);
  // `every`: the reports of both engines (a task run natively in Codex has codex-* seats and a claude-fresh seat).
  const wanted = (n) => prefixes.some((p) => n.startsWith(p)) || (every && (n.startsWith('codex-') || n.startsWith('claude-')));
  try {
    for (const n of fs.readdirSync(folder)) {
      if (!wanted(n.toLowerCase()) || !/\.md$/i.test(n)) continue;
      // Review (task 1 PR): a re-check's report (codex-recheck-<round>….md) never fills a first-round seat.
      // Review (2026-11-29, Codex note 3): nor does the other engine's read of a large fix (codex-bigfix-<round>.md).
      if (firstRoundOnly && /re-?check|bigfix/i.test(n)) continue;
      const of = /(?:re-?check|bigfix)-(\d+)/i.exec(n);
      // 2026-12-23 (last read of 1.6.5): a report with no round in its name is the first round's (codex-review.md), so one
      // that came late never fills a seat of a fix round either.
      if (round && (!of || Number(of[1]) !== round)) continue;
      // 2026-12-12 (Codex review PR 111 F20): the second reviewer writes its first-round report under one name only
      // (review-brief.mjs: second-review.md); any other second-*.md (an old copy, a hand-made file) fills no seat.
      if (firstRoundOnly && n.toLowerCase().startsWith('second-') && n.toLowerCase() !== 'second-review.md') continue;
      const st = fs.statSync(path.join(folder, n));
      // 2026-11-28 (owner, batch c note 7): a stopped run can leave an error text or half a report; a report counts as
      // finished only when it holds its verdict line (RECOMMEND: PASS or FAIL, the first line the brief asks for).
      if (st.isFile() && st.size > 0 && FINISHED_REPORT.test(readText(path.join(folder, n)).replace(/^﻿/, ''))) out.push(st.mtimeMs);
    }
  } catch { /* none */ }
  return out;
}

// 2026-12-16 (Codex fflow sanad.mjs:1071): on a split task one report file serves every PR, so a report counts for the
// current PR only when no other PR's run may have written it. The session's own receipts decide: the launches of a shell
// command that names an other-engine report of this notes folder (its tool-use id and time), and the finish of each run
// (trusted.mjs sessionRuns, by the same id). A report at `t` counts when every launch before the PR's first pin ended by
// the pin, or ended before a launch of this PR that came before `t`. A run with no finish on record is not sure.
function reportLaunches(transcript, dir) {
  const out = [];
  let text = '';
  try { text = transcript ? fs.readFileSync(transcript, 'utf8') : ''; } catch { text = ''; }
  const want = `${path.resolve(dir).replace(/\\/g, '/').toLowerCase()}/`;
  for (const line of text.split('\n')) {
    if (!line.includes('"tool_use"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    for (const blk of (Array.isArray(entry?.message?.content) ? entry.message.content : [])) {
      const command = blk && blk.type === 'tool_use' && blk.input && typeof blk.input.command === 'string' ? blk.input.command.replace(/\\/g, '/').toLowerCase() : '';
      const named = command.split(want).slice(1).some((rest) => /^(?:codex|claude|second)-[^"'\s/]*\.md/.test(rest));
      if (named && Number.isFinite(Date.parse(entry.timestamp))) out.push({ id: blk.id, at: Date.parse(entry.timestamp) });
    }
  }
  return out;
}
function reportOfThisPr(t, since, launches, runs) {
  const ended = new Map((Array.isArray(runs) ? runs : []).map((r) => [r && r.id, Date.parse(r && r.at)]));
  const before = launches.filter((l) => l.at < since);
  if (before.some((l) => !Number.isFinite(ended.get(l.id)))) return false;
  const last = Math.max(since, ...before.map((l) => ended.get(l.id)));
  return t > since && (last <= since || launches.some((l) => l.at >= last && l.at < t));
}

// The review notes of the task's session: { known, all }. A session log with no note is a known, empty list.
// No log, or a scanner that cannot be loaded: not known, and nothing is called answered.
// 2026-11-28 (batch b task 1): also the session log read and the scanner's passing receipts, for the trusted records.
const passingOf = (scan) => (scan && Array.isArray(scan.passingReceipts) ? scan.passingReceipts : []);
// 2026-12-09 (speed part 1 owner list, item 2): the task's notes folder goes in too, so a host with no session log
// reads the notes of its report files and the answers saved for them (notes.mjs REPORT_ANSWERS) instead of waiting.
function sessionNotesOf(top, dir = '') {
  try { const list = notesTool.sessionNotes({ repo: top, ...(dir ? { notes: dir } : {}) }); return { known: true, all: [...list], reviews: reviewsOf(list.scan), transcript: list.transcript || '', passing: passingOf(list.scan) }; } catch { /* maybe a session with no note */ }
  try {
    const newest = noteCheck.transcriptCandidates(top)[0];
    const scan = newest && noteCheck.loadScan().scanTranscript(newest);
    if (scan && Array.isArray(scan.reviewNotes) && !scan.reviewNotes.length) return { known: true, all: [], reviews: reviewsOf(scan), transcript: newest, passing: passingOf(scan) };
  } catch { /* not known */ }
  return { known: false, all: [] };
}

// The work tree pointer: one notes folder per work tree, with no session id, so it works on a Codex host.
const canonical = (top) => { let t = top; try { t = fs.realpathSync.native(top); } catch { /* keep */ } return path.resolve(t).replace(/\\/g, '/').toLowerCase(); };
const pointerFile = (top) => path.join(stateDir(), 'sanad-task', crypto.createHash('sha1').update(canonical(top)).digest('hex').slice(0, 16) + '.json');
export function taskDir(top) {
  try { const d = notesDir?.taskDirOf?.(top); if (typeof d === 'string' && d) return d; } catch { /* the plain file below */ }
  const j = readJson(notesDir?.pointerPath ? notesDir.pointerPath(top) : pointerFile(top));
  return j && typeof j.notes === 'string' ? j.notes : '';
}
function setTaskDir(top, notes) {
  if (notesDir?.setTaskDir) { notesDir.setTaskDir(top, notes); return; }
  fs.mkdirSync(path.dirname(pointerFile(top)), { recursive: true });
  fs.writeFileSync(pointerFile(top), JSON.stringify({ version: 1, top: canonical(top), notes: path.resolve(notes) }, null, 2));
}

// 2026-11-20 (fix round): J lines of siblings.md that carry an outcome and are still open by the rules of
// siblings.mjs --check (a reason after not: that is too short), so `next` and `ready` do not say 0 open while
// pre-review refuses. An unreadable list adds none.
// 2026-11-22 (early review is the default): the review may start when, for the tree under review, a proof log shows
// the passing run ("ran green: exit 0") and the old-code run red ("ran old code: exit <n>", n above 0), while its
// breaks still run (red-proof.mjs writes the log line by line). A log of another tree counts for nothing; with a page
// and a server side, each side needs such a log.
export function proofStartedEarly(logs, tree, sides = 1) {
  if (!tree) return false;
  let early = 0;
  for (const l of logs) {
    const t = readText(l);
    const m = /^RED-PROOF-LOG: tree ([0-9a-f]{40,64}) /m.exec(t);
    if (!m || m[1] !== tree) continue;
    if (/^\s*ran green: exit 0\b/m.test(t) && /^\s*ran old code: exit [1-9]\d*\b/m.test(t)) early++;
  }
  return early > 0 && early >= Math.max(1, sides);
}
// 2026-11-30 (light path C review, test 6 problem 5): with two sides, each side needs its own early log: the log named
// after it, or a log of any name (proof*.log) whose first line names that side's test folder (`cwd <dir>`, red-proof.mjs),
// when no other side has the same folder. One side's logs never stand for the other side.
const LOG_CWD = /^RED-PROOF-LOG: tree [0-9a-f]{40,64}(?: dirty)? at \S+ cwd (.+)$/m;
const sameDir = (a, b) => Boolean(a && b) && path.resolve(String(a)).replace(/\\/g, '/').toLowerCase() === path.resolve(String(b)).replace(/\\/g, '/').toLowerCase();
export function sidesStartedEarly(sides, named, others, tree) {
  if (!tree || !sides.length) return false;
  return sides.every((s, i) => proofStartedEarly([named[i]], tree, 1) || (Boolean(s.cwd) && sides.filter((x) => sameDir(x.cwd, s.cwd)).length === 1
    && others.some((l) => sameDir((LOG_CWD.exec(readText(l)) || [])[1], s.cwd) && proofStartedEarly([l], tree, 1))));
}

export function refusedJobs(text) {
  try {
    const list = parseSiblings(text);
    return list.jobs.filter((r) => r.outcome.trim() && jobOpenReason(r)).length;
  } catch { return 0; }
}

// Open lines of a list file: a P<n>, S<n> or J<n> line whose outcome after the last arrow is empty.
export function openCount(text, letters) {
  const row = new RegExp(`^(?:[-*]\\s+)?[${letters}]\\d+\\b.*→`);
  return text.split(/\r?\n/).filter((l) => row.test(l) && !l.slice(l.lastIndexOf('→') + 1).trim()).length;
}

// The exact command: every word equal, the program compared by its file name (no folder, no .exe). A filtered run
// that only contains the suite words is another command.
// The suite words of the task as a list. A list stays as it is; a line is cut at spaces outside quotes, the way
// q() writes a word that holds a space, so 'spec files/all.mjs' stays one argument.
export function markWords(mark) {
  if (Array.isArray(mark)) return mark.map(String).filter(Boolean);
  // Shell-like cut: quoted parts join the word they touch, so q()'s 'user'\''s test.mjs' is one word: user's test.mjs.
  // A backslash escapes only a quote mark outside quotes; other backslashes (Windows paths) stay as written.
  const out = [];
  const text = String(mark || '').trim();
  let cur = '', has = false, quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    // 2026-12-13 (Codex re-check r2, PR 110 F12): inside double quotes \" is a quote mark of the word, as in a shell, so
    // --grep "say \"hi\"" stays `say "hi"` (it became `say \hi"`). Single quotes and other backslashes stay as written.
    // 2026-12-13 (Codex re-check r2, PR 110 F13): backslashes before a quote mark are counted, so "C:\My Tests\\" closes
    // its quote: an even count is half as many backslashes and the closing quote, an odd count adds a quote mark to the
    // word. Backslashes before any other sign stay as written.
    if (quote === '"' && c === '\\') {
      let k = 1;
      while (text[i + k] === '\\') k++;
      if (text[i + k] !== '"') { cur += text.slice(i, i + k); i += k - 1; continue; }
      cur += '\\'.repeat(Math.floor(k / 2)) + (k % 2 ? '"' : '');
      i += k % 2 ? k : k - 1;
      continue;
    }
    if (quote) { if (c === quote) quote = ''; else cur += c; continue; }
    if (c === "'" || c === '"') { quote = c; has = true; continue; }
    if (c === '\\' && (text[i + 1] === "'" || text[i + 1] === '"')) { cur += text[++i]; has = true; continue; }
    if (/\s/.test(c)) { if (has) out.push(cur); cur = ''; has = false; continue; }
    cur += c; has = true;
  }
  if (has) out.push(cur);
  return out;
}
const program = (w) => String(w).replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
export function sameCommand(words, mark) {
  const want = markWords(mark);
  // `node …/npm/bin/npx-cli.js x` is `npx x` (specs.mjs writes it so on Windows).
  const cli = (w) => (program(w[0] || '') === 'node' && /(?:^|[\\/])npm[\\/]bin[\\/](npm|npx)-cli\.js$/i.exec(w[1] || ''));
  const raw = words.map(String), by = cli(raw);
  const got = by && !cli(want) ? [by[1].toLowerCase(), ...raw.slice(2)] : raw;
  return want.length > 0 && want.length === got.length && program(want[0]) === program(got[0]) && want.slice(1).every((w, i) => w === got[i + 1]);
}

/** A program `word` run in folder `at` is the program `want` of a command run in `wantAt`: a `want` with no folder in it is
 * compared by its name alone (sameCommand); one named by a path (`./tools/check`) is that very file. Each program's path is
 * made whole first, as written, and then its folder is read by its real name, as sameFolder does (PR #112, macOS and
 * Windows CI: a repository reached through a link, as /var is /private/var on macOS, or a Windows short name such as
 * RUNNER~1, made the suite's own program not count). A path through a link counts as the file it reaches; a `..` taken
 * from a linked folder is not the same file as one taken from the real folder (Codex re-check r11). */
function samePath(word, at, want, wantAt) {
  const s = (w) => String(w || '').replace(/\\/g, '/');
  if (!s(want).includes('/')) return true;
  const key = (w) => { const x = s(w).replace(/\.(?:exe|cmd|bat)$/i, ''); return process.platform === 'win32' ? x.toLowerCase() : x; };
  const real = (folder, w) => { const f = path.resolve(String(folder), String(w)); return path.join(realFolder(path.dirname(f)), path.basename(f)); };
  return s(word).includes('/') && key(real(at, word)) === key(real(wantAt, want));
}
/**
 * The exact evidence command of the suite `mark`, for the printed steps (2026-11-29, owner, task 4 item 23): the spec
 * file in `dirs` (the task's evidence folders, one level) whose command is the suite word for word; with none, the line
 * says to write one there. It only prints; no record or check reads it.
 * 2026-12-13 (Codex re-check r2, PR 110 F7): `cwd` (the folder the command runs in, null: any): a spec counts only when
 * it runs there and, when the command names its program by a path (`./tools/check`), that very file (samePath).
 * 2026-12-13 (Codex re-check r2, PR 110 F6): a saved test-machine command (ssh) counts only when its own `cd <folder> &&`
 * is that folder on the task's clone there (`remote`: the clone's folder, second-pc.mjs; `top`: the repository here). A
 * root `cd /d C:\work\web && pytest` is the web/ part, never the root suite. Not certain (no clone known, no plain cd):
 * not reused.
 * 2026-12-20 (Codex attack on PR 118): `thereOnly` (the second PC is used in this task): a saved command for this PC is
 * not reused, so a spec kept from before never keeps a run here while the second PC answers.
 */
export function suiteRunCommand(dirs, mark, cwd = null, { top = '', remote = '', thereOnly = false } = {}) {
  const tool = `node ${q(`${GATE_DIR}/evidence.mjs`)} --spec`;
  const want = markWords(mark);
  const here = (spec, words) => cwd === null || (typeof spec.cwd === 'string' && sameFolder(spec.cwd, cwd) && samePath(words[0], spec.cwd, want[0], cwd));
  const there = (spec) => cwd === null || (Boolean(top) && Boolean(remote) && remoteAt(spec.executable, spec.args) === remoteFolder(remote, top, cwd));
  for (const dir of (Array.isArray(dirs) ? dirs : []).filter(Boolean)) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.json') && n !== 'metadata.json').sort(); } catch { continue; }
    for (const n of names) {
      const spec = readJson(path.join(dir, n));
      if (!spec || typeof spec.executable !== 'string' || !Array.isArray(spec.args)) continue;
      const local = [spec.executable, ...spec.args], remoteRun = remoteWords(spec);
      if ((!thereOnly && sameCommand(local, mark) && here(spec, local)) || (sameCommand(remoteRun, mark) && here(spec, remoteRun) && there(spec))) return `${tool} ${q(path.join(dir, n).replace(/\\/g, '/'))}`;
    }
  }
  const where = (Array.isArray(dirs) && dirs.find(Boolean)) || '<notes>/evidence';
  return `${tool} ${q(`${String(where).replace(/\\/g, '/')}/suite.json`)} (write that spec first: {"executable","args","cwd","outputRoot"} for \`${Array.isArray(mark) ? mark.join(' ') : mark}\`)`;
}
// The folder of a test-machine line: its one `cd <folder> &&` before the command (slashes forward, lower case), or null.
const slashLow = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
function remoteAt(executable, args) {
  const run = remoteCommand(executable, Array.isArray(args) ? args : []);
  const cd = run && /^\s*cd\s+(?:\/d\s+)?("[^"]+"|\S+)\s*&&\s*$/i.exec(run.before);
  return cd ? slashLow(cd[1].replace(/"/g, '')) : null;
}
// The folder `dir` (here, inside `top`) on the clone `root` there; undefined when `dir` is not inside `top`.
function remoteFolder(root, top, dir) {
  const inside = path.relative(path.resolve(top), path.resolve(dir)).replace(/\\/g, '/');
  if (inside.startsWith('..') || path.isAbsolute(inside)) return undefined;
  return slashLow(inside ? `${slashLow(root)}/${inside}` : root);
}

// The folder the suite runs in: the one that holds a file the command names, else the one with its package.json.
// { known, dirs }: `known` that folder (null when neither tells it), `dirs` the folders it may run in (the top first).
function suiteDirs(top, task, words) {
  const dirs = [...new Set([top, ...sidesOfTask(task).map((x) => path.resolve(top, String(x.cwd || '.')))])];
  const named = words.slice(1).filter((w) => /[\\/.]/.test(w) && !w.startsWith('-') && w !== '.');
  const known = dirs.find((d) => named.some((w) => fs.existsSync(path.join(d, w))))
    || (/^(?:npm|npx|pnpm|yarn)(?:\.cmd)?$/i.test(words[0] || '') && dirs.find((d) => fs.existsSync(path.join(d, 'package.json')))) || null;
  return { known, dirs };
}
function suiteFolder(f, words) { return suiteDirs(f.top, f.task, words).known || f.top; }
/**
 * 2026-12-13 (Codex re-check r2, PR 110 F4): a passing receipt of the suite `mark` (ranCommand: the same words) counts
 * only when it ran in the folder the suite runs in here (suiteFolder: a root `pytest` run under web/ is part of the suite),
 * and, when the suite names its program by a path (`./tools/check`), ran that very file (`./docs/check` is another
 * program). On the test machine the folder is the line's own `cd <folder> &&`, told by its place in the repository there,
 * and the program's path is compared as written. `top`, `task`: the repository top and the task (for suiteFolder).
 */
export function ranSuite(r, mark, top, task) {
  if (!r || !ranCommand(r, mark)) return false;
  const want = markWords(mark), dir = suiteDirs(top, task, want).known || top;
  const args = Array.isArray(r.args) ? r.args : [];
  const slashed = (w) => String(w || '').replace(/\\/g, '/');
  const hasPath = (w) => slashed(w).includes('/');
  const abs = (w) => /^(?:\/|[A-Za-z]:\/)/.test(slashed(w));
  const key = (w) => { const s = slashed(w).replace(/\.(?:exe|cmd|bat)$/i, ''); return process.platform === 'win32' ? s.toLowerCase() : s; };
  if (sameCommand([r.executable, ...args], mark)) {
    if (!r.cwd || !sameFolder(r.cwd, dir)) return false;
    return samePath(r.executable, r.cwd, want[0], dir);
  }
  const there = remoteCommand(r.executable, args);
  const root = slashed(r.remote && r.remote.repo).replace(/\/+$/, '').toLowerCase();
  const cd = there && /^\s*cd\s+(?:\/d\s+)?("[^"]+"|\S+)\s*&&\s*$/i.exec(there.before);
  if (!cd || !root) return false;
  const inside = slashed(path.relative(top, dir)).toLowerCase();
  if (slashed(cd[1].replace(/"/g, '')).replace(/\/+$/, '').toLowerCase() !== (inside ? `${root}/${inside}` : root)) return false;
  const rel = (w) => key(path.posix.normalize(slashed(w)).replace(/^(?:\.\/)+/, ''));
  return !hasPath(want[0]) || (hasPath(there.words[0]) && !abs(there.words[0]) && !abs(want[0]) && rel(there.words[0]) === rel(want[0]));
}
/**
 * The evidence specs of the task's own commands, written by the tool (2026-12-02, test 7 problem 4), so the printed run is
 * a command a worker runs as it is: each side's tests and the suite, on the test machine when the repository has one. A
 * spec the builder wrote for the same command is kept.
 */
export function fillSpecs(f) {
  if (!f.notesDir || !f.suite) return f;
  const dir = typeof f.task?.receipts === 'string' && f.task.receipts ? f.task.receipts : path.join(f.notesDir, 'evidence');
  const get = (key) => (f.config || {})[key.toLowerCase().replace(/^sanad\./, '')] || '';
  // The second PC only when the owner asked for it in this task (readFacts: f.secondPc, second-pc.mjs).
  const pc = f.secondPc || {};
  const there = pc.on && pc.host && pc.folder ? { host: pc.host, repo: pc.folder } : null;
  const run = (file) => `node ${q(`${GATE_DIR}/evidence.mjs`)} --spec ${q(file)}`;
  // 2026-12-13 (Codex re-check r2, PR 110 F4): the same words in the same folder are one run: a side's tests that are the
  // root suite word for word (`npm test` both) got two spec files, and the round ran the same command twice. The first
  // spec made for a command stands for every later one, so the round adds it once and its receipt counts for both.
  const made = new Map();
  const make = (name, mark, cwd) => {
    const words = markWords(mark);
    // 2026-12-22 (owner, 1.6.5: "Copy no login, token, credential"): a command that holds one runs on this PC only.
    const machine = secretIn(words) ? null : there;
    const at = path.resolve(String(cwd || f.top));
    const key = JSON.stringify([words, process.platform === 'win32' ? at.toLowerCase() : at]);
    if (made.has(key)) return made.get(key);
    const kept = suiteRunCommand([dir], words, cwd, { top: f.top, remote: machine ? machine.repo : '', thereOnly: Boolean(machine) });
    const line = !kept.includes('(write that spec first') && !/\/auto-[\w-]+\.json/.test(kept) ? kept
      : run(writeSpec(dir, name, specFor({ words, cwd, top: f.top, outputRoot: dir, machine, node: get('sanad.node'), base: f.base })));
    made.set(key, line);
    return line;
  };
  try {
    f.suite.focusedRuns = (f.suite.focusSides || []).map((s, i) => make(`tests-${sidesOfTask(f.task)[i]?.name || i + 1}`, s.test, s.cwd));
    if (f.suite.focusedRuns.length) f.suite.focusedRun = f.suite.focusedRuns[0];
    f.suite.fastRuns = fastRuns(f, make);
    if (f.suite.mark) f.suite.run = make('suite', f.suite.mark, suiteFolder(f, markWords(f.suite.mark)));
    // 1.6.3 item 4: the chosen tests' own commands; the spec's name holds the command's hash, as each change picks others.
    f.suite.runs = f.suite.mark ? (f.suite.chosen || []).map((w) => make(`suite-${crypto.createHash('sha256').update(JSON.stringify(w)).digest('hex').slice(0, 10)}`, w, suiteFolder(f, markWords(f.suite.mark)))) : [];
    // The test machine runs the code that was last sent there: it is sent first.
    f.suite.sync = there && (f.suite.focusedRuns.length || f.suite.run) ? `cd ${q(f.top.replace(/\\/g, '/'))} && bash ${q(`${REMOTE_DIR}/remote-sync.sh`)}` : '';
  } catch { /* the printed line says how to write the spec */ }
  return f;
}

/**
 * 2026-12-12 (owner, PR 2 item 15, D15: "A change to one helper runs only the tests that read it, not a whole slow test
 * file"): on a fix after a review (a pin that is not HEAD), each side's test command narrowed to the tests that read the
 * files the fix changed (helper-tests.mjs narrowRun). [] when no side's command can be narrowed for sure.
 * 2026-12-16 (hand-over F32, item 39): the tests come from the load record of the reviewed tree (rerun-scope.mjs
 * affectedTests: the Node test files whose recorded loads hold a changed file); no record, or a change it is not sure
 * about, narrows nothing.
 * These are the fix's fast check only: the focused tests' receipt the gate and ready count stays the side's whole
 * command (test-runs.mjs ranTests is unchanged), so a narrowed run never stands in for it, and what the push guard and
 * the gate accept stays the same.
 */
function fastRuns(f, make) {
  // 2026-12-15 (owner, 1.5.0 item 39: "after a change, rerun only what the change can affect … the tests of the touched
  // files"): also while the re-check of the fix reads it (its pin is HEAD): the change is then the one since the review
  // before (steps.mjs sinceReview), and the round runs these until the last round runs the whole command.
  const pins = Array.isArray(f.pins) ? f.pins : [];
  const from = !f.lastPin ? null : !f.pinAtHead ? f.lastPin : f.lastPin.kind === 'recheck' && pins.length >= 2 ? pins[pins.length - 2] : null;
  if (!from || !from.commit || !(f.suite.focusSides || []).length) return [];
  const changed = (git(f.top, ['diff', '--name-only', '-z', from.commit, '--']) || '').split('\0').filter(Boolean);
  if (!changed.length) return [];
  const picked = affectedTests(f.top, from.commit);
  const out = [];
  let narrowed = false;
  f.suite.focusSides.forEach((s, i) => {
    let r = narrowRun(markWords(s.test), picked.tests, { cwd: s.cwd, top: f.top, whole: picked.whole });
    // 2026-12-20 (1.6.3 item 2): a side whose command is the whole suite has not run before the last review, so no load
    // record names the tests of the fix: the task's own changed test files are its fast check (a "fixed" answer needs a
    // passing test after the fix), and the whole command still waits.
    if (!r.narrowed && (f.suite.wholeSides || [])[i]) r = narrowRun(markWords(s.test), ownTests(f), { cwd: s.cwd, top: f.top });
    const name = sidesOfTask(f.task)[i]?.name || i + 1;
    // 2026-12-12 (Codex review PR 110 F15): a side that cannot be narrowed for sure keeps its whole command in the fast
    // check, beside the sides that are narrowed; it never drops out of it.
    if (!r.narrowed) { out.push(make(`fast-${name}-whole`, s.test, s.cwd)); return; }
    narrowed = true;
    r.runs.forEach((words, k) => out.push(make(`fast-${name}-${k + 1}`, words, s.cwd)));
  });
  return narrowed ? out : [];
}

/** The Node test files the task itself added or changed and that are still there, in narrowRun's shape. */
function ownTests(f) {
  const from = git(f.top, ['merge-base', f.base, 'HEAD']);
  const changed = from ? (git(f.top, ['diff', '--name-only', '-z', from.trim(), '--']) || '').split('\0') : [];
  return changed.filter((x) => x && NODE_TEST(x) && fs.existsSync(path.join(f.top, x))).map((file) => ({ file, names: null }));
}

// The receipts evidence.mjs wrote that `ran` accepts (the suite, or a side's tests): passed, the same tree before and after.
// 2026-12-20 (second Codex read of PR 117): the newest result decides, as in the gate (trusted.mjs seenReceipts): a run that
// failed after a pass is due again. A run that was stopped is no result.
function suiteReceipt(dirs, ran, tree) {
  if (!ran || !tree) return null;
  const last = receiptsOf(dirs).find((r) => isResult(r) && r.source && r.source.treeBefore === tree && r.source.treeAfter === tree && ran(r));
  return last && last.status === 'passed' ? last : null;
}
const isResult = (r) => r.status === 'passed' || r.status === 'failed';

// Every receipt of the folders, the newest first; passedReceipts: those that passed on one unchanged tree, with no later
// failed run of the same command in the same folder on that tree.
function passedReceipts(dirs) {
  const seen = new Set();
  return receiptsOf(dirs).filter((r) => {
    if (!isResult(r) || !r.source || !r.source.treeBefore || r.source.treeBefore !== r.source.treeAfter) return false;
    const key = JSON.stringify([programOf(r.executable), r.args, r.cwd, r.source.treeAfter]), first = !seen.has(key);
    seen.add(key);
    return first && r.status === 'passed';
  });
}
function receiptsOf(dirs) {
  const out = [];
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.startsWith('check-')); } catch { continue; }
    for (const n of names) {
      const r = readJson(path.join(dir, n, 'metadata.json'));
      if (r && typeof r === 'object') out.push(r);
    }
  }
  return out.sort((a, b) => String(b.startedAt || b.endedAt || '').localeCompare(String(a.startedAt || a.endedAt || '')));
}
/**
 * 2026-12-19 (owner, 1.6.3 item 4): "run the database tests that cover the changed code and its callers; run the whole suite
 * only when the change touches shared or risky files … or when Sanad cannot tell what is affected." The suite's state on
 * `tree` for the change since the task's base: suite-choice.mjs suiteCover's answer, or null when it cannot be asked.
 * `receipts`: receipts that passed, as the caller trusts them; `more(tree, same)`: more of them for one tree (the rounds').
 * Which rule wins: this one over "the full suite runs once per task". "Left to CI" is asked first and is unchanged.
 * 2026-12-20 (Codex attack on PR 117): a chosen run counts only when its own log shows a test that passed and none that
 * failed (a filter that matches nothing also ends well), and a whole run never when its log shows that none passed. `broken`:
 * the suite's last whole run, or the last one on this very tree, failed (suiteBroken); then only a whole run that passes
 * covers it, so a narrower run never hides a failure already seen.
 */
export function suiteState({ top, task, mark, base, tree, receipts, trees = [], more = () => [], broken = false }) {
  const words = markWords(mark);
  if (!words.length || !tree) return null;
  const from = git(top, ['merge-base', base, 'HEAD']);
  if (!from) return null;
  const passed = (w, at) => {
    const whole = JSON.stringify(w) === JSON.stringify(words);
    const same = (r) => ranSuite(r, w, top, task) && (whole ? !ranNone(r) : ranSome(r));
    return receipts.find((r) => r.source.treeAfter === at && same(r)) || more(at, same)[0] || null;
  };
  if (broken && !passed(words, tree)) {
    const choice = { whole: true, why: 'its last whole run failed, so only a whole run that passes clears that', runs: [] };
    return { done: false, receipts: [], choice, due: [words], line: choiceLine(choice) };
  }
  // The trees this suite, whole or in part, passed on: only a hint of where to look; `passed` decides.
  const tail = words.slice(1).join(' ');
  const ofSuite = receipts.filter((r) => { const far = remoteWords(r); return (far.length ? far : [r.executable, ...(Array.isArray(r.args) ? r.args : [])]).slice(1).join(' ').includes(tail); });
  // A Node suite after a later fix: the tests the load record of that tree names (rerun-scope.mjs).
  const narrow = (since) => {
    const picked = affectedTests(top, since, { reads: true });
    const r = narrowRun(words, picked.tests, { cwd: suiteDirs(top, task, words).known || top, top, whole: picked.whole });
    return r.narrowed ? { whole: false, why: `${picked.tests.length} test file(s) load a file that changed`, runs: r.runs, tests: picked.tests.map((t) => t.file), files: picked.tests.map((t) => t.file), changed: 1 } : null;
  };
  try {
    return suiteCover({ top, base: from, to: tree, words, trees: [...new Set([...ofSuite.map((r) => r.source.treeAfter), ...trees])], passed, narrow });
  } catch { return null; }
}
/** suiteState by the receipts the session shows: its own calls, and the rounds' records beside the scanner's pass. */
export function seenSuiteState({ top, task, mark, base, tree, runs, passing, launches, trees = [], broken = false }) {
  const more = (at, same) => roundReceipts(seenRounds(runs, { top, tree: at, launches }), at).filter((r) => same(r) && !roundReceiptWhy(r, { passing, runs, same })).map((r) => ({ ...r, fromRound: true }));
  // A whole run that failed on this very tree blocks wherever its record was saved; a later whole run that passes clears it
  // (suiteState asks for one that the session shows, and seenReceipts drops a pass that failed again).
  const failed = seenFailures(runs).some((r) => r.source && r.source.treeAfter === tree && ranSuite(r, markWords(mark), top, task));
  return suiteState({ top, task, mark, base, tree, receipts: seenReceipts(runs, passing), trees, more, broken: broken || failed });
}
const ranSome = (r) => { const c = testCount(r); return Boolean(c && c.passed > 0 && c.failed === 0); };
/** Whether the suite's newest whole run in the receipt folders failed, on any code or on `tree` itself. */
function suiteBroken(dirs, mark, top, task, tree) {
  const words = markWords(mark);
  const whole = receiptsOf(dirs).filter((r) => isResult(r) && ranSuite(r, words, top, task));
  return [whole[0], whole.find((r) => r.source && r.source.treeAfter === tree)].some((r) => r && r.status === 'failed');
}
// The options of a test command that pick no test. A side's command that is the suite's with only these is the whole suite.
const PICKS_NONE = /^(?:--no-restore|--no-build|--nologo|--no-color|--verbose|--silent|--quiet|-q|--configuration(?:=\w+)?|-c|Release|Debug|(?:-v|--verbosity)(?:[:=]?\w+)?|quiet|minimal|normal|detailed)$/i;
const PICKS_SOME = /^(?:--filter|--grep|-g|-t|-k|--(?:testNamePattern|test-name-pattern|testPathPatterns?))(?:=|$)/;
// 2026-12-20 (the live try of 1.6.3): with no suite named (and none left to CI: `ci`), a command that picks no test of its
// own may be the whole suite, so it counts as it: `next` says how to name the suite, and then the two are told apart.
function isWholeSuite(side, mark, top, task, ci = '') {
  const suite = markWords(mark), own = markWords(side.test), picks = (words) => JSON.stringify(words.filter((w) => !PICKS_NONE.test(w)));
  if (!suite.length) return !ci && !own.some((w) => PICKS_SOME.test(w) || (TEST_FILE.test(w) && !/[*?{]/.test(w)));
  const home = suiteDirs(top, task, suite).known || top;
  if (picks(own) === picks(suite) && sameFolder(side.cwd, home)) return true;
  // `dotnet test` names its project by a file, its folder or the folder it runs in: the same project is the same run.
  const project = (words, cwd) => {
    const rest = words.filter((w) => !PICKS_NONE.test(w));
    if (programOf(rest[0]) !== 'dotnet' || rest[1] !== 'test' || rest.length > 3 || String(rest[2] || '').startsWith('-')) return '';
    const at = path.resolve(top, String(cwd || '.'), rest[2] || '.');
    return /proj$/i.test(at) ? path.dirname(at) : at;
  };
  const mine = project(own, side.cwd), whole = project(suite, home);
  return Boolean(mine && whole) && sameFolder(mine, whole);
}

// A side of the task with its test command as one shell line (task.json keeps the words).
export const sidesOfTask = (task) => (Array.isArray(task?.sides) ? task.sides : []).filter((s) => s && s.name && (Array.isArray(s.testCommand) ? s.testCommand.length : s.test))
  .map((s) => ({ ...s, test: Array.isArray(s.testCommand) ? s.testCommand.map(q).join(' ') : String(s.test) }));

/** The commit where HEAD left `base`, when `base` has moved on since; else `base` as named (a ref, or nothing known). */
export function realBase(top, base) {
  const tip = git(top, ['rev-parse', '--verify', '-q', `${base}^{commit}`]);
  const fork = tip ? git(top, ['merge-base', 'HEAD', tip]) : '';
  return tip && fork && fork !== tip ? fork : base;
}

/**
 * The package installs a new work tree still needs (2026-11-29, owner, task 4 item 8; test 5: a borrowed node_modules
 * lacked exceljs, so a type check failed and a 3-minute `npm ci` came late). For the repository root and each side's
 * folder with a package-lock.json: no node_modules, or a lock package that node_modules does not hold. [{ dir, command }].
 */
export function packageInstalls(top, sides = []) {
  const dirs = [...new Set([top, ...sides.map((s) => s && s.cwd).filter(Boolean)].map((d) => path.resolve(d)))];
  const out = [];
  for (const dir of dirs) {
    const lock = readJson(path.join(dir, 'package-lock.json'));
    if (!lock) continue;
    const installed = readJson(path.join(dir, 'node_modules', '.package-lock.json'));
    // 2026-12-02 (test 7, problem 2): an optional package of another system (@esbuild/aix-ppc64) is in the lock and never
    // installed here, so a good `npm ci` looked incomplete for good (61 packages on the Larkspur page).
    const want = Object.entries((lock && lock.packages) || {}).filter(([k, v]) => k.startsWith('node_modules/') && !(v && v.optional)).map(([k]) => k);
    const have = installed && installed.packages ? installed.packages : null;
    if (!have || want.some((k) => !(k in have))) out.push({ dir: dir.replace(/\\/g, '/'), command: 'npm ci' });
  }
  return out;
}

/** Every fact the steps and the lists read, from the notes folder, the state folder and git. `save` false: the size of the
 *  finished change is not measured again, so no size record is written (early-proof.mjs: a refused proof writes nothing). */
export function readFacts({ repo, notes, last = false, deep = false, sessionNotes = sessionNotesOf, trust = null, save = true }) {
  const head = (git(repo, ['rev-parse', '--show-toplevel', 'HEAD', 'HEAD^{tree}']) || '').split(/\r?\n/);
  const top = head[0] || path.resolve(repo);
  // 2026-12-13 (owner, Codex re-check r3, PR 111 F1): the folder as a full path, so the printed pre-review line names it so
  // (a filtered call counts only with --notes the full path of this folder: filteredRunsFor).
  const given = notes || taskDir(top);
  const dir = given ? path.resolve(given) : '';
  const at = (name) => path.join(dir || path.join(os.tmpdir(), 'sanad-no-notes'), name);
  const task = readJson(at('task.json')) || {};
  const sw = {};
  for (const l of (git(top, ['config', '--get-regexp', '^sanad\\.']) || '').split(/\r?\n/)) { const m = /^sanad\.(\S+)\s*(.*)$/i.exec(l); if (m) sw[m[1].toLowerCase()] = m[2]; }
  // The second PC counts only when the owner asked for it in this task (2026-12-11, PR 1 item 3); sw.remotehost alone is a
  // saved name, never a reason to use it.
  let secondPc = { on: false, host: sw.remotehost || '', why: 'no-tools' };
  try { secondPc = secondPcOf(top, dir || undefined); } catch { /* no second PC */ }
  // 2026-11-29 (owner, task 4 item 2): whether the ticket text holds a ticket ID (null: no text yet), and whether the
  // branch is marked as a task with no ticket, so the steps name the mark before the commit check asks for an ID.
  // 2026-12-11 (owner, PR 1 item 8): the text is read and `required` is decided by the commit check's own rule
  // (check-commits.mjs ticketTextOf / ticketRule): an ID is asked for only when the task's ticket text holds one, or
  // with `git config sanad.ticketRequired true`. So the steps never ask for --no-ticket when no ID would be asked anyway.
  const ticketText = dir ? ticketTextOf(dir).text : '';
  const branchNow = git(top, ['symbolic-ref', '--short', '-q', 'HEAD']) || '';
  const marked = Boolean(branchNow) && /^true$/i.test(git(top, ['config', '--get', `branch.${branchNow}.sanadNoTicket`]) || '');
  const ticket = { hasId: ticketText ? ticketIdsIn(ticketText).length > 0 : null, marked, required: ticketRule({ ticketRequired: sw.ticketrequired || '', noTicket: marked, notes: dir || '' }).required };
  // Where each owner switch came from: the last line git prints for a key wins.
  // 2026-12-12 (owner, PR 2 item 8): sanad.stopRound is retired: it is no switch, so no switch line names it (the
  // pattern below reads only the four live switches).
  const hits = new Map();
  for (const l of (git(top, ['config', '--show-origin', '--show-scope', '--get-regexp', '^sanad\.(ticketrequired|testsonlylane|designchoice|carrydecision)$']) || '').split(/\r?\n/)) {
    const m = /^(\S+)\t(\S+)\tsanad\.(\S+)\s*(.*)$/i.exec(l);
    if (m) hits.set(m[3].toLowerCase(), { key: m[3], scope: m[1], origin: m[2].replace(/^file:/, ''), value: m[4] });
  }
  const KEYS = { ticketrequired: 'ticketRequired', testsonlylane: 'testsOnlyLane', designchoice: 'designChoice', carrydecision: 'carryDecision' };
  const switchHits = [...hits].map(([k, h]) => ({ ...h, key: KEYS[k] || h.key }));
  const on = (v) => /^(?:true|yes|on|1)$/i.test(String(v || ''));
  // 2026-11-28 (owner, batch b task 1): the base is the repository's integration branch (git config sanad.integration);
  // task.json's base counts only when none is set there.
  const base = sw.integration ? 'origin/' + sw.integration : (typeof task.base === 'string' && task.base) || 'origin/staging';
  // 2026-11-29 (owner, task 4 item 4; test 5 swapped origin/staging for c33e1cbe13f by hand on every proof, places and breaks
  // step): the printed steps use the work tree's real base, where it left the base branch, when the branch moved on since.
  const printBase = realBase(top, base);
  // The suite command and the CI job: the repository's own setting (git config --local sanad.suite / sanad.suiteCi) when
  // one is set, task.json only when none is (owner, batch b answer 2). `from` names where it came from, for the output.
  const local = (key) => git(top, ['config', '--local', '--get', key]) || '';
  const suiteSet = local('sanad.suite'), ciSet = local('sanad.suiteCi');
  const suiteMark = suiteSet || task.suite || '', suiteFrom = suiteSet ? 'git config sanad.suite' : task.suite ? 'task.json' : '';
  const ciJob = ciSet || (typeof task.suiteCi === 'string' ? task.suiteCi : ''), ciFrom = ciSet ? 'git config sanad.suiteCi' : 'task.json';
  const status = git(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const entries = (status || '').split('\0').filter(Boolean);
  const loose = entries.filter((e) => e.startsWith('?? ')).map((e) => e.slice(3));
  const untracked = loose.length;
  const tracked = entries.filter((e) => !e.startsWith('??') && /^[ MADRCUT?!]{2} /.test(e)).length;
  const clean = status !== null && entries.length === 0;
  const ahead = Number(git(top, ['rev-list', '--count', `${base}..HEAD`]) || 0);
  const tree = clean ? head[2] || '' : '';
  const foreign = untracked > FOREIGN_LIMIT;

  // 2026-12-16 (Codex review PR 113, family 24; round 3: one rule): on a split task (split.mjs readSplit) a record (size,
  // quick, review pin) counts only when its `pr` is the integer of the current PR, its `branch` is the branch checked out
  // now (a detached HEAD has none: nothing counts), and the commit it was made on (`head`, a pin's `commit`) is HEAD or in
  // HEAD's history. Size and quick live in the PR's own file (prFile). A split.json that cannot be read counts no record
  // (splitPr 0). Not split (no split.json, or its lines restored): every record counts, as before.
  let splitPr = null, splitWhy = '';
  if (dir) { try { const s = readSplit(dir); splitPr = s ? s.current : null; } catch (error) { splitPr = 0; splitWhy = String(error && error.message || error).split(/\r?\n/)[0]; } }
  const inHead = new Map();
  const atHead = (id) => {
    if (typeof id !== 'string' || !/^[0-9a-f]{40,64}$/.test(id) || !head[1]) return false;
    if (!inHead.has(id)) inHead.set(id, id === head[1] || git(top, ['merge-base', '--is-ancestor', id, head[1]]) !== null);
    return inHead.get(id);
  };
  const ofThisPr = (rec) => splitPr === null || Boolean(splitPr > 0 && branchNow && rec && typeof rec === 'object' && rec.pr === splitPr && rec.branch === branchNow && atHead(rec.head || rec.commit));
  const pins = listOf(readJson(at('review-pin.json')), 'pins').filter(ofThisPr);
  const lastPin = pins[pins.length - 1] || null;
  const pinAtHead = Boolean(lastPin && head[1] && lastPin.commit === head[1]);
  const decisions = listOf(readJson(at('decisions.json')), 'decisions');

  // The proof: every entry ended PROVED and holds today's code id. A partial run sets neither.
  const record = foreign ? null : readRecord(top);
  const ents = Object.values(record?.entries || {}).filter(Boolean);
  const proved = ents.filter((e) => e.ok === true && e.code);
  let today = '';
  if (proved.length && !foreign) today = codeFingerprint(top);
  const sides = sidesOfTask(task);
  // A task with two or more sides needs a proved entry of each side's own test command: one side's proof is not the other's.
  const sideProved = (s) => {
    if (!Array.isArray(s.testCommand)) return false;
    const cwd = s.cwd ? path.relative(top, s.cwd).replace(/\\/g, '/') : '';
    const key = recordKey(s.testCommand, cwd);
    return Object.entries(record?.entries || {}).some(([k, e]) => e && e.ok === true && e.code === today
      && (k === key || (Array.isArray(e.command) && e.command.join('\0') === s.testCommand.join('\0') && String(e.cwd || '') === cwd)));
  };
  const missingSides = sides.length >= 2 && !foreign && today ? sides.filter((s) => !sideProved(s)).map((s) => s.name) : [];
  // 2026-11-25 (owner, old proof entries; run 3: one more proof run, test 4: two, with no code change): an entry that is
  // not ok on today's code blocks until each test it named is proved by a newer passing entry on today's code, or is no
  // longer in the tree (proof-record.mjs oldEntries). Never by its age, and never because another entry passed.
  const old = today && !foreign ? oldEntries(top, record, today) : new Map();
  const current = Object.values(record?.entries || {}).filter((e) => e && e.ok === true && e.code && e.code === today);
  // Review (2026-11-25): an ok entry with no code id (the format before 2026-11-17) proves nothing today, so it blocks too.
  const blocking = Object.entries(record?.entries || {}).filter(([k, e]) => e && !(e.ok === true && e.code && e.code === today) && !old.get(k)?.released);
  const proofDone = current.length > 0 && Boolean(today) && !blocking.length && !missingSides.length;
  const oldBlocking = blocking.map(([k, e]) => ({ command: Array.isArray(e.command) ? e.command.join(' ') : '', why: old.get(k)?.why || (old.get(k)?.files || []).filter((x) => !x.released).map((x) => `${x.file}: ${x.why}`).join('; ') || 'not proved on today\'s code' }));
  // 2026-12-09 (the Big walk): a proof that passed on today's code while an older entry still blocks it is not run again
  // until the break plan changes after that pass: the same breaks give the same answer (steps.mjs oldBlockLines).
  const lastPass = current.reduce((m, e) => Math.max(m, Date.parse(e.at || '') || 0), 0);
  let breaksAt = 0;
  try { breaksAt = dir ? fs.statSync(at('breaks.json')).mtimeMs : 0; } catch { breaksAt = 0; }
  // Review by Codex (2026-12-09, note 2): only entries of OTHER code: a proof that failed on today's code is run again
  // after its fix, as before (its retry is the next step, not a new break).
  const oldStuck = current.length > 0 && blocking.length > 0 && blocking.every(([, e]) => !(e.code && e.code === today)) && !missingSides.length && breaksAt <= lastPass;
  const named = (sides.length ? sides : [{ name: 'tests' }]).map((s) => at(`proof-${s.name}.log`));
  const progress = named.map((l) => readJson(l + '.progress.json')).filter(Boolean);
  // 2026-11-30 (light path C, test 6 problem 5): a proved run saved as proof-tests.log did not count for the side
  // "page", and the full proof ran again. With one side, every proof*.log of the notes folder counts by its own first
  // line (the tree it names). With two sides each side by its own name, or by the test folder its first line names
  // (sidesStartedEarly, review 2026-11-30).
  let others = [];
  if (dir) { try { others = fs.readdirSync(dir).filter((n) => /^proof.*\.log$/i.test(n)).sort().map((n) => at(n)).filter((l) => !named.includes(l)); } catch { others = []; } }
  const logs = [...named, ...others];
  const earlyProof = (tree) => (sides.length > 1 ? sidesStartedEarly(sides, named, others, tree) : proofStartedEarly(logs, tree, 1));

  // Review (2026-11-25): a size typed into size.txt below the size the size check saved (size.json) is no size: the larger
  // one is used, so a hand-typed `small` never sends a `big` task's suite to CI. Sizing down goes through `sanad.mjs size --down`.
  // Round 3 (fflow :762): the size check made before the split (size.json, no pr) is PR 1's when it names this branch and
  // its commit is in HEAD's history. (:763) On a split task size.txt, one file for every PR, sizes none: the PR's own
  // record's saved size does.
  let sizeAll = readJson(at(prFile(SIZE_RECORD, splitPr)));
  if (splitPr === 1 && !sizeAll) { const before = readJson(at(SIZE_RECORD)); if (before && typeof before === 'object' && !('pr' in before)) sizeAll = { ...before, pr: 1 }; }
  let sizeRec = ofThisPr(sizeAll) ? sizeAll : null;
  // 2026-12-22 (second read of 1.6.5, a damaged size record): a record that is there and holds no size cannot say which risks
  // the plan has, so the size step is due again, and a Medium task waits for it as for its database report (databaseSeat).
  const sizeDamaged = Boolean(dir) && fs.existsSync(at(prFile(SIZE_RECORD, splitPr))) && !(sizeAll && SIZE_ORDER.includes(sizeAll.saved));
  let typed = splitPr === null ? readText(at('size.txt')).trim() : '';
  // 2026-11-20: the tests-only lane is judged on the code as it is now, each time. A saved size.json label is
  // never trusted: with product code in the diff the proof is on the required list again.
  // 2026-11-20: a saved `tiny` (the text path) is judged again on the code as it is now, and so is the tests-only
  // switch. Nothing else is judged, and a tree called foreign never is, so `next` stays fast.
  let judged;
  // 2026-11-28 (review, batch b task 2): the lane decides whether the proof is on the required list, so it never reads a
  // kept size from the state folder: the change is sized now (`fresh`), as before the kept sizes.
  const judge = () => { if (judged === undefined) { try { judged = sizeTool?.sizeTask ? sizeTool.sizeTask({ repo: top, base, fresh: true }) : null; } catch { judged = null; } } return judged; };
  // 2026-12-19 (owner, 1.6.3 item 3): "After the code is written, the size check runs again; if it comes out lower, the
  // lighter review path for that size is used and Sanad says so in one line." Once per commit, before the first review of
  // this PR, on a clean commit (size-recheck.mjs: a size set by hand stays, and the change's own risks are the floor).
  if (save && dir && !pins.length && clean && ahead > 0 && !foreign) {
    const again = recheckSize({ notesDir: dir, file: prFile(SIZE_RECORD, splitPr), rec: sizeRec, typed, commit: head[1], live: judge, split: splitPr !== null });
    if (again.line) typed = splitPr === null ? again.rec.saved : '';
    sizeRec = again.rec;
  }
  const size = sizeRec && SIZE_ORDER.includes(sizeRec.saved) && SIZE_ORDER.indexOf(sizeRec.saved) > SIZE_ORDER.indexOf(typed) ? sizeRec.saved : typed;
  let testsOnly = false;
  if (on(sw.testsonlylane) && !foreign) testsOnly = judge()?.testsOnly === true;
  let lane = size === 'tiny' ? 'text' : ['small', 'medium', 'big'].includes(size) ? size : 'small';
  // A saved `tiny` keeps the text path only while the diff is still tiny: with product code in it, the full path is back.
  if (lane === 'text' && !foreign) { const now = judge(); if (now && ['small', 'medium', 'big'].includes(now.size)) lane = now.size; }
  // A text-path change that adds or changes a test file gets the breaks and proof steps (the tests-only lane has none).
  let textProof = false;
  if (lane === 'text' && !foreign && !(on(sw.testsonlylane) && testsOnly) && typeof sizeTool?.fileKind === 'function') {
    const names = [...(git(top, ['diff', '--name-only', '-z', base, '--']) || '').split('\0'), ...loose].filter(Boolean);
    textProof = names.some((n) => sizeTool.fileKind(n.replace(/\\/g, '/')) === 'test');
  }
  const receiptDirs = [typeof task.receipts === 'string' && task.receipts ? task.receipts : at('evidence')];
  // 2026-12-13 (Codex re-check r2, PR 110 F4): the suite's receipt ran in the suite's folder, its program by its path (ranSuite).
  const receipt = suiteReceipt(receiptDirs, suiteMark && ((r) => ranSuite(r, suiteMark, top, task) && !ranNone(r)), tree);
  // The time budget of the size (2026-11-30, owner, light path A task 3) and the work minutes the task's timer counted.
  // 2026-12-12 (owner, PR 2 item 6): shown, never enforced: `over` only says the minutes used passed it, for the shown lines;
  // no step, note or stop reads it.
  const budget = { ...budgetOf(lane, sw), used: null, over: false };
  budget.used = workMinutes(taskTimer(dir, top) || path.join(os.tmpdir(), 'sanad-no-timer'));
  budget.over = Number.isFinite(budget.used) && budget.used >= budget.minutes;
  // 2026-11-30 (owner, light path A task 1): a small change runs no full suite on the test machine: it is left to CI,
  // the CI job the task names or else the PR's own checks. Review (2026-12-01, hole 5): a text change too.
  // Where it is not, the suite step is due: once, through the evidence helper, on the final tree. A text change keeps no
  // suite run at all (loop.md "Text only": lint, a look at the screen, the two reviews), CI or not.
  // 2026-12-12 (owner, PR 2 item 2): every size, not only small (leftToCi).
  // 2026-12-13 (owner, CI answer): left to CI only when the owner said yes for this repository (suiteInCi); no CI file is read.
  const ciAnswer = suiteInCi(top);
  const ci = leftToCi(lane, ciAnswer) ? ciJob || SMALL_CI : '';
  // Review (2026-12-01, hole 2): with the suite left to CI the gate reads a passing receipt of a side's own test command
  // (the focused tests) on this tree, which also is the evidence check the push guard asks for.
  // Each side's command and the folder it runs in (review round 2, H2: the same command in another folder is another run).
  const focusSides = sidesOfTask(task).map((s) => ({ test: s.test, cwd: path.resolve(top, String(s.cwd || '.')) }));
  const focusTests = focusSides.map((s) => s.test);
  // Review (2026-12-07, Codex note 5): each side's own receipt, so the round reruns only the sides with none on this tree.
  const focusedEach = focusSides.map((s) => suiteReceipt(receiptDirs, (r) => ranTests(r, s, top), tree) || null);
  const focused = focusedEach.find(Boolean) || null;
  const clone = { top, remote: secondPc.on && secondPc.folder ? secondPc.folder : '' };
  const focusedRun = focusTests.length ? suiteRunCommand(receiptDirs, focusTests[0], focusSides[0].cwd, clone) : '';
  // Medium has the break plan only when the change carries a risk signal (steps.mjs breakPlan). Read from the size check
  // on the change as it is now; a check that cannot be read counts as a risk (null).
  let riskSignals = [];
  if (lane === 'medium') riskSignals = foreign ? null : riskOf(judge());
  // "go quick": the owner's words at the plan stop (sanad.mjs quick).
  // Round 3 (fflow :816): the record counts only in the exact shape its two writers give it (saveQuick: the owner's go-quick
  // words; saveSize: the setting's words) with the time it was saved; anything else keeps the review.
  const quickAll = readJson(at(prFile(QUICK_RECORD, splitPr)));
  const quickShape = (r) => Boolean(r && typeof r === 'object' && typeof r.words === 'string' && Number.isFinite(Date.parse(r.at))
    && (r.by === 'setting' ? /^sanad\.quickUpTo = (?:small|medium)$/.test(r.words) : r.by === undefined && isGoQuick(r.words)));
  const quickRec = quickShape(quickAll) && ofThisPr(quickAll) ? quickAll : null;
  let quick = quickRec ? { words: quickRec.words.trim(), at: quickRec.at, ...(quickRec.by === 'setting' ? { by: 'setting' } : {}) } : null;
  // 2026-12-09 (owner, sanad.quickUpTo): the quick lane the setting took holds only while the task still has no risk signal
  // and its size, saved or of the change as it is now, is within the setting. The owner's own "go quick" words stay as before.
  if (quick && quick.by === 'setting') {
    const now = foreign ? null : judge();
    const largest = SIZE_ORDER[Math.max(SIZE_ORDER.indexOf(size), SIZE_ORDER.indexOf(now && now.size))] || size;
    // Codex review of 1.6.5, finding 4: the plan's big LOOK lines count as risks here too, not only the changed lines'.
    // 2026-12-22 (second read of 1.6.5, a damaged size record that skipped every reviewer): the setting takes the lane only
    // from the size record saved with it. One that is missing, damaged or of another PR says nothing, so the review is back.
    // 2026-12-22 (third read, a newer plan with a query risk, and a record that held only `look`): the risks the plan was
    // sized with (plannedRisk) count too, and a record that names no size is a damaged one.
    const live = now ? riskOf(now) : null;
    if (!sizeRec || !SIZE_ORDER.includes(sizeRec.saved) || !laneAdvice({ size: largest, risk: live && withLook([...live, ...plannedRisk(sizeRec)], sizeRec), up: sizeRec.up, upTo: quickUpToOf(top) }).auto) quick = null;
  }

  // 2026-12-19 (owner, 1.6.3 item 4): which tests of the suite this change needs, asked once a review pins this commit (or
  // after "go quick"), when no whole run passed here and CI does not run it. `covered`: the chosen tests passed on this tree.
  // With none chosen (only prose or page files a server suite does not read) a side's own tests must have passed.
  const passedHere = !receipt && !ci && suiteMark && tree && !foreign && (pinAtHead || quick) ? passedReceipts(receiptDirs) : null;
  const broken = Boolean(passedHere) && suiteBroken(receiptDirs, suiteMark, top, task, tree);
  const choice = passedHere ? suiteState({ top, task, mark: suiteMark, base, tree, receipts: passedHere, broken }) : null;
  const covered = Boolean(choice && choice.done && (choice.receipts.length || focused || !focusSides.length));
  const chosen = choice && !choice.done && choice.choice && !choice.choice.whole ? choice.due : [];
  // No test of the suite is needed: never "nothing chosen, so the whole suite" (second Codex read of PR 117).
  const none = Boolean(choice && choice.done && !choice.receipts.length);
  // 2026-12-19 (owner, 1.6.3 item 2): what steps.mjs reviewPassed reads: the red check of every side on this code, and why
  // the promise check does not hold on the commit the last review read ('' when it does).
  const redToday = foreign || !sides.length || !Object.values(record?.runs || {}).some((t) => t && Object.values(t).some((x) => x && x.redCheck === true)) ? '' : today || codeFingerprint(top);
  const redCheck = Boolean(redToday) && sides.every((s) => Array.isArray(s.testCommand) && redChecked(record, s.testCommand, s.cwd ? path.relative(top, path.resolve(top, s.cwd)).replace(/\\/g, '/') : '', redToday));
  const promiseWhy = pinAtHead && dir ? breakerWhy(dir, head[2] || '', { repo: top, base, code: true }) : '';
  // 2026-12-22 (owner, 1.6.5 addition U): the check has not ended on this commit yet (its promises read plainly, no broken run).
  const promiseRuns = Boolean(promiseWhy) && promisesState(dir).ok && !brokenRun(dir, head[2] || '');

  // The notes matter from the first review on; before it the session log is not read at all.
  let read = { known: false, all: [], reviews: null, transcript: '', passing: [] };
  if (deep || pins.length) { try { const got = sessionNotes(top, dir); read ={ known: Boolean(got && got.known), all: Array.isArray(got?.all) ? got.all.filter(Boolean) : [], reviews: Array.isArray(got?.reviews) ? got.reviews : null, transcript: typeof got?.transcript === 'string' ? got.transcript : '', passing: Array.isArray(got?.passing) ? got.passing : [] }; } catch { /* not known */ } }
  const all = read.all, roled = withRoles(lastPin, runsOfRound(pins, pins.length - 1, read.reviews, read.transcript), read.transcript);
  // 2026-12-20: a finished report that fails the change counts only once its notes are read (open-points.mjs, reviewPassed).
  // With uncommitted work the notes of now are being fixed, and the reviews are not on this code anyway.
  let unread = [];
  if (read.known && pinAtHead && clean && dir && notesTool?.unreadReports) { try { unread = notesTool.unreadReports(dir, Date.parse(lastPin.at), all); } catch { unread = []; } }
  // The other engine's report files count as a seat's report when they are newer than the pin.
  const engine = task.engine || readText(at('engine.txt')).trim() || 'claude';
  // 2026-12-22 (owner, 1.6.5 addition U): whether the re-check on this commit is the last read of finished rounds (steps.mjs
  // reviewWait): every round before it is in, and no failing report of theirs is unread. Not read, or in doubt: not in.
  const isRecheck = Boolean(pinAtHead && lastPin.kind === 'recheck' && dir);
  const roundsIn = isRecheck && earlierRoundsIn(pins, { reviews: read.reviews, transcript: read.transcript, dir, engine });
  let earlierUnread = [];
  if (roundsIn && read.known) {
    const full = pins.filter((p) => p && p.kind === 'full').pop();
    try { earlierUnread = notesTool.unreadReports(dir, Date.parse(full.at), all, { again: false }); } catch { earlierUnread = ['a review report could not be read']; }
  }
  const ofRound = { round: lastPin && lastPin.kind === 'recheck' && Number(lastPin.round) || 0 };
  const reports = pins.length && dir ? otherReports(dir, engine, false, ofRound) : [];
  // No session scan (a task run natively in Codex): the seats are counted from the report files of the notes folder.
  const reportFiles = pins.length && dir && !Array.isArray(read.reviews) ? otherReports(dir, engine, true, ofRound) : [];
  const isOpen = (n) => !n.state || n.state === 'open';
  let breaks = null;
  try { breaks = JSON.parse(fs.readFileSync(at('breaks.json'), 'utf8')); } catch { /* none, or half written */ }
  const breakList = Array.isArray(breaks) ? breaks : Array.isArray(breaks?.breaks) ? breaks.breaks : [];

  let pushed = false;
  if (deep || (receipt || ci || covered) && pinAtHead) { const up = git(top, ['rev-parse', '--verify', '-q', '@{u}']); pushed = Boolean(up && head[1] && up === head[1]); }
  // 2026-12-16 (Codex review PR 113, family 24): PR K (K > 1) of a split task starts at the commit its own plan record was
  // made on (size.json `head`, written by `sanad.mjs size`); only commits after it are PR K's, and only a push of them is
  // PR K's push. PR 1 starts at the base, as before. No plan record of the current PR: nothing of it is done or pushed.
  // Round 2: git.ahead itself is the current PR's count, so no step reads another PR's commits.
  const prRec = splitPr !== null ? sizeRec : null;
  const prHead = prRec && typeof prRec.head === 'string' && /^[0-9a-f]{40,64}$/.test(prRec.head) ? prRec.head : '';
  let prAhead = ahead;
  if (splitPr !== null) {
    // Round 3 (fflow :873): a commit the integration branch already has, or the merge that brings it in, is no work of the PR.
    prAhead = !prRec ? 0 : splitPr === 1 ? ahead : prHead ? Number(git(top, ['rev-list', '--count', '--no-merges', 'HEAD', '--not', prHead, base]) || 0) : 0;
    pushed = pushed && Boolean(prRec) && (splitPr === 1 || (Boolean(prHead) && prHead !== head[1] && prAhead > 0));
  }

  return {
    top, notesDir: dir, task, lane, size, typedSize: typed, last, base, printBase, sizeRecord: sizeRec, ticket,
    // 2026-12-20 (owner, 1.6.4 item 3: "When pc2 is reachable, no build, package install or test runs on the main PC."; Codex
    // review of PR 118): with the second PC in use its task folder gets the packages (task-folder.mjs), and an install here
    // waits for a round that finds it down (installsIfDown, run-steps.mjs).
    ...(secondPc.on && secondPc.folder ? { installs: [], installsIfDown: packageInstalls(top, sidesOfTask(task)) } : { installs: packageInstalls(top, sidesOfTask(task)), installsIfDown: [] }),
    testsOnly, textProof,
    // 2026-12-12 (owner, PR 3 item 5, D7): no task has ended with END DONE on this machine yet (first-task.mjs).
    firstTask: isFirstTask(process.env),
    browser: dir && pageSide({ sides: sidesOfTask(task) }) ? browserState(top, dir, tree) : null,
    // 2026-12-12 (owner, PR 2 items 6 and 8): sanad.stopRound and sanad.lateCheckLines are retired: neither is
    // read, so one still set changes nothing. There is no round limit (review F15: the dead `stop` fact is gone): review
    // rounds go on until every note is closed, so no note goes to the end list because a round count was passed.
    switches: { testsOnlyLane: on(sw.testsonlylane), designChoice: on(sw.designchoice), remoteHost: secondPc.on ? secondPc.host : '' },
    secondPc,
    switchHits, riskSignals, quick, budget,
    has: {
      lines: fs.existsSync(at('lines.md')), places: fs.existsSync(at('places.md')), siblings: fs.existsSync(at('siblings.md')),
      check: /\S/.test(readText(at('check.md'))), size: Boolean(size) && !sizeDamaged && (splitPr === null || Boolean(prRec)),
      breaks: breakList.length > 0 && breakList.every((b) => b && String(b.find || '').length && b.put !== undefined && b.put !== ''),
    },
    open: { places: openCount(readText(at('places.md')), 'P'), siblings: openCount(readText(at('siblings.md')), 'SJ') + refusedJobs(readText(at('siblings.md')), dir) },
    siblingAdds: openSiblingNames(readText(at('siblings.md'))),
    git: { head: head[1] || '', headTree: head[2] || '', branch: branchNow, tree, clean, changed: tracked > 0 || untracked > 0, ahead: prAhead, untracked, foreign, foreignDirs: foreign ? foreignDirs(loose) : [] },
    splitTask: { pr: splitPr, why: splitWhy },
    // A short check after the last round is no round (review-brief.mjs nextCheck, 2026-11-25).
    // Review of light path A (2026-12-01, hole 8): the last check had the other engine's seat (a fix over the limit) and its
    // finished report is newer than that check; null when the last check had no such seat. Review round 2: the report of that
    // very check (its file <other engine>-bigfix-<round>.md), so a late report of an earlier fix never counts for this one.
    // 2026-12-07 (speed part 1, the clean walk): only a check after a fix; the first round's "other engine" seat is read
    // from its own report (codex-review.md), so a clean Small task never waited here for a fix report that cannot come.
    otherRead: lastPin && lastPin.kind !== 'full' && Array.isArray(lastPin.seats) && lastPin.seats.some((s) => OTHER_SEAT.test(String(s || ''))) ? bigFixRead(dir, engine, lastPin.round, Date.parse(lastPin.at)) : null,
    unread, pins, lastPin, pinAtHead, round: pins.filter((p) => p && !p.short).length, reviewReported: pinAtHead && reviewReported(lastPin, roled, reports, reportFiles), reviewSeats: reviewProgress(lastPin, roled, reports, reportFiles),
    // 2026-11-20 (timed task): every proof log of the folder (proof*.log), so the review step names them all.
    proofLogs: dir ? (() => { try { return fs.readdirSync(dir).filter((n) => /^proof.*\.log$/i.test(n)).sort().map((n) => at(n)); } catch { return []; } })() : [],
    promiseWhy, promiseRuns, roundsIn, earlierUnread,
    proof: { done: proofDone, redCheck, withBreaks: current.some((e) => Number(e.breaks) > 0), breaksEver: ents.some((e) => e.ok === true && Number(e.breaks) > 0), missingSides, entries: ents.length, oldBlocking: current.length ? oldBlocking : [], oldStuck, breaks: current.reduce((s, e) => s + (Number(e.breaks) || 0), 0), early: clean && earlyProof(head[2] || ''), progress, logs },
    // beforeProof (2026-11-23): the last whole `pre-review --before-proof` run passed on the work tree as it is now.
    checks: { code: undefined, all: undefined, beforeProof: !foreign && ahead > 0 && dir ? beforeProofPassed(top, undefined, notesInputs(BEFORE_PROOF_FILES.map((n) => at(n))), base) : false,
      // full (2026-12-07, owner, speed part 1, task 3): a whole pre-review run passed on this very tree, base and list files,
      // so no step prints it again. "ready" still asks the session to show that run (trustedFacts).
      full: Boolean(tree) && !foreign && Boolean(dir) && fullRunFits(top, readFullRun(top), { tree, inputs: notesInputs(BEFORE_PROOF_FILES.map((n) => at(n))), base, notes: dir }) },
    // run: the exact evidence command of the suite, for the printed steps (2026-11-29, task 4 item 23).
    config: sw,
    suite: { done: Boolean(receipt || ci || covered), receipt, covered, chosen, none, narrowed: Boolean(choice && choice.choice && !choice.choice.whole), broken, wholeSides: focusSides.map((s) => isWholeSuite(s, suiteMark, top, task, ci)), choice: choice ? choice.line : '', trees: choice ? [...new Set(passedHere.map((r) => r.source.treeAfter))] : [], ci, ciAnswer, ciJob, mark: suiteMark, from: suiteFrom, ciFrom, run: suiteMark ? suiteRunCommand(receiptDirs, suiteMark, suiteDirs(top, task, markWords(suiteMark)).known || top, clone) : '', focused, focusedEach: focusedEach.map(Boolean), focusTests, focusSides, focusedRun },
    // recheckWait (2026-12-08, review by Codex): the notes a no-behavior answer left waiting for the re-check (notes.mjs
    // RECHECK_WAIT); they hold neither the proof nor the re-check (steps.mjs proofHold).
    notes: { known: read.known, all, open: read.known ? all.filter(isOpen) : [], recheckWait: dir ? ((readJson(at('recheck-wait.json')) || {}).notes || []).filter((w) => w && typeof w === 'object') : [] },
    // The session as the scanner read it (batch b task 1): its log, its finished reviewer runs and its passing receipts.
    session: { transcript: read.transcript, reviews: read.reviews, passing: read.passing }, engine, trust,
    decisions, pushed,
    // 2026-12-08 (owner, last fix part 2, A2): the plan's place block and the places added after the go (plan-places.mjs).
    plan: dir ? planFacts(dir) : null,
    // 2026-12-15 (owner, 1.5.0 item 38): the section "What this change rests on" (rests-on.mjs), for the stop before code.
    restsOn: dir ? restsOnState(dir) : null,
    // 2026-12-15 (owner, 1.5.0 item 48): what the change promises (promises.mjs), plain lines read for their marks only.
    promises: dir ? promisesState(dir) : null,
    // 2026-12-22 (owner, 1.6.5 addition): the Database optimizer seat of a Medium task with a changed query, read only
    // before the first review (after it no step before the code is printed): null when the task has none.
    dbSeat: dir && !pins.length ? databaseSeat({ notes: dir, repo: top, lane, sizeRec, damaged: sizeDamaged, begun: prAhead > 0 || tracked > 0 || untracked > 0, quick: Boolean(quick) }) : null,
    // 2026-12-15 (owner, 1.5.0 item 43): the plan's behaviour list (behaviours.mjs), read for its form only: with every line
    // "B<n>. given … when … then …" the tests-fix step starts two workers; else today's one-worker path, with the reason.
    behaviours: dir ? readBehaviours(dir) : null,
    selfRead: dir ? selfReadFor(top, String((readJson(at(SELF_READ)) || {}).commit || ''), head[1] || '', head[2] || '') : '',
    // The change as sized now for the lane, when it was (review, task 1 PR): "ready" reads it, so it sizes once.
    sizedNow: judged && typeof judged === 'object' ? judged : null,
  };
}

/**
 * The facts `next` prints its steps from: after the first review the notes decide the step, so they are read too, with the
 * scanner's reader. 2026-12-22 (owner, 1.6.5 addition): early-proof.mjs asks this same reader whether the last review has
 * passed, so the proof's own refusal and `next` never disagree.
 */
export async function nextFacts(ask) {
  const f = readFacts(ask);
  if (ask.deep || ask.sessionNotes || !f.pins.length) return f;
  await loadNotesTools();
  return readFacts(ask);
}

/** The values the command builders fill in: every path of the task. */
export function context(f) {
  return { gate: GATE_DIR, lane: f.lane, repo: f.top, notes: f.notesDir, base: f.printBase || f.base, checkBase: f.base, engine: f.task.engine || readText(path.join(f.notesDir, 'engine.txt')).trim() || 'claude',
    size: f.size, textProof: Boolean(f.textProof), ticket: f.task.ticket || '', sides: sidesOfTask(f.task) };
}

// The folders that hold the untracked files, the largest first, until 200 or fewer are left (at most three),
// from the one status listing: no second git call and no file read.
function foreignDirs(names) {
  const by = new Map();
  for (const name of names) { const at = name.indexOf('/'); const d = at < 0 ? './' : name.slice(0, at + 1); by.set(d, (by.get(d) || 0) + 1); }
  const out = [];
  let left = names.length;
  for (const [d, count] of [...by].sort((a, b) => b[1] - a[1])) { if (left <= FOREIGN_LIMIT || out.length === 3) break; out.push({ dir: d, count }); left -= count; }
  return out;
}
// The one FOREIGN? text every tool prints (change-set.mjs foreignLine), then what it means here.
const foreignLine = (f) => `${foreignText(f.git.foreignDirs)}\n(no proof record was read for this tree)`;

export function nextLines(f, opts = {}) {
  if (!f.notesDir) return ['NEXT: no task here — run: node ' + q(`${GATE_DIR}/sanad.mjs`) + ' start --repo ' + q(f.top.replace(/\\/g, '/')) + ' --notes NOTES-DIR'];
  const steps = due(f);
  const out = [`NEXT — size ${f.size || 'not set (the small path until size.txt exists)'} · round ${f.round} · tree ${f.git.tree ? f.git.tree.slice(0, 10) : 'uncommitted work'}`];
  if (f.git.foreign) out.push(foreignLine(f));
  // 2026-12-15 (owner, 1.5.0 item 23): while start found no git identity and git still has none, `next` says so first.
  // `start` prints its own IDENTITY line and then these lines (opts.identity false): the line is said once there.
  if (opts.identity !== false) {
    try { const who = identityNextLine(f.top, f.notesDir); if (who) out.splice(1, 0, who); } catch { /* git unreadable: no line */ }
  }
  out.push(...switchLines(f));
  // 2026-12-12 (owner, PR 2 item 6): past the budget is shown, never a stop.
  const b = f.budget || {};
  if (b.over) out.push(`TIME: ${Math.round(b.used)} of ${b.minutes} min (${b.size}, ${b.from}) — past the budget; shown only, the work goes on`);
  // 2026-11-25 (owner, run 3): a size the size check did not save is said, with the way to save it.
  const rec = f.sizeRecord && typeof f.sizeRecord === 'object' ? f.sizeRecord : null;
  if (f.typedSize && (!rec || rec.saved !== f.typedSize)) out.push(`SIZE NOT FROM THE SIZE CHECK: size.txt says ${f.typedSize}${rec ? `, the size check saved ${rec.saved}` : ', and the size check saved none'}; save it with the size step (${q(`${GATE_DIR}/sanad.mjs`)} size --files PLANNED-FILES --names NAMES, and --up <size> --fact "<the fact it missed>" to size up)`);
  // 2026-12-19 (owner, 1.6.3 item 3): the size that went down once the code was written, until the first review is pinned.
  if (rec && rec.recheck && rec.recheck.line && !f.pins.length) out.push(`${rec.recheck.line} (say it to the owner in one line)`);
  const shown = render(steps, context(f), f);
  // 2026-12-13 (Codex re-check r4, PR 110 F4): the task's one CI line (suiteInCi) is shown once in `next`: here, when no
  // due step prints it (after the focused tests passed, no suite step is due). A text-only lane runs no suite: no CI line.
  const ciSays = !TEXT_SIZES.includes(f.lane) && f.suite && f.suite.ciAnswer ? f.suite.ciAnswer.line : '';
  // A due step may print it in the other form (ciLineOf: only the chosen tests run here), which is the same line.
  const ciNow = ciLineOf(ciSays, Boolean(f.suite && f.suite.narrowed));
  if (ciSays && !shown.some((l) => l.includes(ciSays) || l.includes(ciLineOf(ciSays, true)))) out.push(ciNow);
  if (!steps.length) out.push('NEXT: nothing is due.');
  return [...out, ...shown];
}

// 2026-11-28 (owner, batch b task 1): what "ready" says yes on, read only from records the guards trust (trusted.mjs).
// `f.trust` (tests): { runs, reviewStore, size } stand for the session's shell calls, the hooks' review record and the
// size of the change. A notes-folder value may only make an item stricter (a larger size, one more side).
const SIZE_RANK = ['tiny', 'small', 'medium', 'big'];
// 2026-12-13 (Codex re-check r2, PR 111 F1): a whole pre-review call with its output filtered counted by time alone: two
// overlapping runs on the same code with other ticket lists, and the call of one stood for the record the other wrote
// ("ready" and the gate took another run's evidence). A filtered call now counts for the saved record `record` only when:
// - its output shows no pre-review record line other than this record's own (another id, another tree, or a line with no
//   id is another run's record: that call is refused);
// - its own --notes folder (the full path of this task's notes folder, F1 below) holds now the list files the record was
//   saved under. A call whose --notes is relative, a variable, or missing gives no such evidence.
// The calls that may stand for `record` in run-record.mjs filteredRunSeen (which then checks the time): [run].
// 2026-12-13 (owner, Codex re-check r3, PR 111 F1): "test results counted for a ticket: a result counts only when its
// record names this task's own notes folder by full path. Delete the matching by folder changes inside a command." The
// folder a call ran in was read from its leading cd's, and `cd A || cd B && … --notes <relative>` was read as if both ran:
// another ticket's lists counted. A filtered call now counts only when its --notes is a full (absolute) path to this task's
// own notes folder, `notesDir` (the same folder: resolved, case per platform). A relative --notes, a variable or none
// never counts, whatever folder the call ran in. The saved record (pre-review-cache.mjs rememberFullRun) holds no notes
// folder, so the folder is the call's own --notes value.
// 2026-12-13 (Codex re-check r2, PR 111 F8): every call that named a notes folder read its list files, a status call too
// (twenty status calls, 180 file reads). Only whole pre-review calls are read now, and this task's folder once per check.
// 2026-12-13 (Codex re-check r2, PR 111 F2): the --notes read was the first of the whole shell line, so `sanad.mjs status
// --notes A && pre-review.mjs … --notes B | tail` was read as task A's run. Now only the pre-review call's own words count:
// the line names pre-review.mjs once, and its --notes is the one between that name and the next shell separator. Two
// pre-review calls in one line, or two --notes in its own words, are not certain: not counted. And the saved record must
// name this task's folder too (pre-review-cache.mjs fullRunNotesFit).
const PRE_REVIEW_WORD = /(?:^|[\s"'/\\])pre-review\.mjs(?=["'\s]|$)/g;
const filteredPreReview = (c) => /(?:^|[\s"'/\\])pre-review\.mjs(?=["'\s]|$)/.test(c) && !c.includes(RECORD_WORD) && !c.includes('CHECK_COMPLETED') && /\s--notes[ =]/.test(c) && !/\s--(?:before-proof|part)\b/.test(c);
const shellPath = (v) => (process.platform === 'win32' ? v.replace(/\\/g, '/').replace(/^\/([a-zA-Z])\//, '$1:/') : v);
const literalPath = (v) => Boolean(v) && !/[$%`]/.test(v) && !v.startsWith('~') && v !== '-';
/** The words of the one pre-review call in `command`: from its name to the next unquoted ; & | < > ( ) or line end. '' when
 *  the line names pre-review.mjs more than once, or not at all. */
function preReviewWords(command) {
  const c = String(command || '');
  const hits = [...c.matchAll(PRE_REVIEW_WORD)];
  if (hits.length !== 1) return '';
  // 2026-12-13 (Codex re-check r5, PR 111 F2): the script's own path may be quoted ("C:/Users/Jane Doe/…/pre-review.mjs"):
  // the quote state is read from the line's start, so its closing quote does not open one.
  const start = hits[0].index + hits[0][0].length;
  let quote = '', out = '';
  for (const ch of c.slice(0, start)) { if (quote) { if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'") quote = ch; }
  for (const ch of c.slice(start)) {
    if (quote) { if (ch === quote) quote = ''; out += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; out += ch; continue; }
    if (/[;&|<>()\r\n]/.test(ch)) break;
    out += ch;
  }
  return out;
}
/** The full path the one pre-review call of `command` gives as --notes, or '' (none, two, relative, or a variable). */
function ownNotesOf(command) {
  const all = [...preReviewWords(command).matchAll(/(?:^|\s)--notes[ =](?:"([^"]+)"|'([^']+)'|([^\s"']+))/g)];
  if (all.length !== 1) return '';
  const v = all[0][1] ?? all[0][2] ?? all[0][3] ?? '';
  if (!literalPath(v)) return '';
  const p = shellPath(v);
  return path.isAbsolute(p) ? path.resolve(p) : '';
}
/** The whole pre-review calls with their output filtered that may stand for `record`: no other record's line in their
 *  output, the record and the call's own --notes both the full path of this task's notes folder `notesDir`, which holds
 *  the record's list files now. */
export function filteredRunsFor(runs, record, notesDir) {
  if (!record || !record.tree || !fullRunNotesFit(record, notesDir)) return [];
  const want = recordLine('pre-review', record.tree, record);
  const own = notesKey(notesDir);
  let inputs = null;   // this task's list files' inputs, read once
  return (Array.isArray(runs) ? runs : []).filter((r) => {
    if (!filteredPreReview(String(r?.command || ''))) return false;
    const shown = String(r?.output || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith(`${RECORD_WORD} pre-review`));
    if (shown.some((l) => l !== want)) return false;
    const dir = ownNotesOf(r?.command);
    if (!dir || notesKey(dir) !== own) return false;
    if (inputs === null) inputs = notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(notesDir, n)));
    return inputs === String(record.inputs || '');
  });
}
/** The first-round seats "ready" asks for: the size's seats, plus every seat the first full pin names (never fewer). */
export function owedSeats(seats, pins) {
  const out = Array.isArray(seats) ? [...seats] : [];
  const first = (Array.isArray(pins) ? pins : []).find((p) => p && p.kind === 'full');
  if (out.length && first && Array.isArray(first.seats)) for (const s of first.seats) if (typeof s === 'string' && s && !out.includes(s)) out.push(s);
  return out;
}

export async function trustedFacts(f) {
  // One reading per command: ready, owed and status share it, so the change is sized at most once here (fix 4).
  if (f.trustedFacts) return f.trustedFacts;
  const inj = f.trust || {};
  const runs = Array.isArray(inj.runs) ? inj.runs : sessionRuns(f.session?.transcript);
  // The size: the size check's answer on the change as it is now; size.json/size.txt may only raise it.
  // 2026-11-28 (owner, task 1 hole 4): sized again here, never from a kept answer (`fresh`), once, at the gate only.
  let live = typeof inj.size === 'string' ? inj.size : '';
  // The signals of that same answer (2026-11-30, light path A): a medium change with a risk signal needs the break proof.
  let liveRisk = Object.prototype.hasOwnProperty.call(inj, 'riskSignals') ? inj.riskSignals : undefined;
  if (!live && f.sizedNow && f.sizedNow.size) { live = f.sizedNow.size; if (liveRisk === undefined) liveRisk = riskOf(f.sizedNow); }   // sized now already, for the lane
  if (!live && !f.git.foreign) { try { const r = sizeTool?.sizeTask ? sizeTool.sizeTask({ repo: f.top, base: f.base, fresh: true }) : null; live = r?.size || ''; if (liveRisk === undefined) liveRisk = riskOf(r); } catch { live = ''; } }
  if (liveRisk === undefined) liveRisk = f.riskSignals === undefined ? null : f.riskSignals;
  const typed = SIZE_RANK.includes(f.size) ? f.size : '';
  const size = !live ? '' : typed && SIZE_RANK.indexOf(typed) > SIZE_RANK.indexOf(live) ? typed : live;
  let seats = [];
  // 2026-11-28 (owner, batch c task 2): the seats depend on the task's engine too: a Codex task's Big round keeps its
  // whole-diff seat, a Claude task's has none.
  // 2026-12-21 (owner, 1.6.5 item 4): a big LOOK line adds the risk-files seat to the first round (review-brief.mjs saves it
  // in that round's pin). Every seat the first full pin names is owed here too: the list only grows, never shrinks.
  // Codex review of 1.6.5, finding 6: the saved plan owes that seat by itself, read as review-brief.mjs planRisk reads it,
  // so a pin that lost the seat cannot drop its reviewer.
  const planned = typeof sizeTool?.planRecord === 'function' ? sizeTool.planRecord(f.notesDir, f.splitTask ? f.splitTask.pr : 0) : {};
  if (size) { try { seats = (await import('./review-brief.mjs')).reviewSeats(size, f.engine, { look: savedLook(planned).length > 0 }); } catch { seats = []; } }
  seats = owedSeats(seats, f.pins);
  if (Array.isArray(inj.seats)) seats = inj.seats;   // tests: a seat list that could not be read
  const review = reviewRecord(f.top, f.git.head, f.git.headTree, inj.reviewStore || null);
  // 2026-11-28 (owner, task 1 hole 5): a seat counts only for a run launched after this task's start in this session (the
  // first `sanad.mjs start` call for this notes folder the session shows, or a linked earlier session's, once that link
  // exists), or after task.json's start time when that is later.
  let linkedLogs = [];
  try { if (typeof notesDir?.linkedSessions === 'function' && f.notesDir) linkedLogs = notesDir.linkedSessions(f.notesDir) || []; } catch { linkedLogs = []; }
  const startSeen = Array.isArray(inj.linkedLogs) ? taskStartSeen(runs, f.notesDir, { linkedLogs: inj.linkedLogs }) : taskStartSeen(runs, f.notesDir, { linkedLogs });
  const typedStart = Date.parse(f.task?.startedAt || '');
  const since = Number.isFinite(startSeen) ? Math.max(startSeen, Number.isFinite(typedStart) ? typedStart : -Infinity) : NaN;
  // Review (task 1 PR): a reviewer run counts only when its launch prompt names this task's notes folder; the other
  // engine's re-check report never fills its first-round seat.
  const prompts = inj.prompts instanceof Map ? inj.prompts : launchPrompts(f.session?.transcript);
  // 2026-12-16 (Codex recheck PR 113, family 24, round 2): on a split task a run or report counts only from the current
  // PR's own first pin on (f.pins holds only its pins); none yet: none counts. Another PR's review never fills its seats.
  const split = Boolean(f.splitTask && f.splitTask.pr !== null);
  const prSince = split ? Math.max(since, Date.parse((f.pins[0] || {}).at || '')) : since;
  let reports = f.notesDir ? otherReports(f.notesDir, f.engine, false, { firstRoundOnly: true }) : [];
  if (split && reports.length) { const launched = reportLaunches(f.session?.transcript, f.notesDir); reports = reports.filter((t) => reportOfThisPr(t, prSince, launched, runs)); }
  const round = firstRound(seats, f.session?.reviews, reports, { since: prSince, prompts, notesDir: f.notesDir });
  const tree = f.git.tree;
  // 2026-12-07 (owner, bench 10 problem 9): the round job's own record (run-record.mjs) for a round call the session shows
  // whose output went to a file; its receipt counts only beside the scanner's own pass of this tree in that folder (the
  // push guard's condition).
  const launches = inj.launches instanceof Map ? inj.launches : launchTimes(f.session?.transcript);
  const rounds = tree ? seenRounds(runs, { top: f.top, tree, launches }) : [];
  const fromRounds = roundReceipts(rounds, tree);
  // Review (2026-12-07, Blocker): the scanner's pass must not be another command's, and the latest result of the same
  // command on this tree wins, a direct run's too (run-record.mjs roundReceiptWhy). '' = it counts.
  const roundWhy = (r, same) => roundReceiptWhy(r, { passing: f.session?.passing, runs, same });
  // 2026-12-13 (Codex re-check r2, PR 110 F4): the suite's receipt ran in the suite's folder, its program by its path (ranSuite).
  const ranTheSuite = (r) => ranSuite(r, f.suite.mark, f.top, f.task) && !ranNone(r);
  let receipt = tree && f.suite.mark ? seenReceipts(runs, f.session?.passing).find((r) => r.source.treeAfter === tree && ranTheSuite(r)) || null : null;
  const roundSuite = tree && f.suite.mark && !receipt ? fromRounds.find(ranTheSuite) || null : null;
  const suiteWhy = roundSuite ? roundWhy(roundSuite, ranTheSuite) : '';
  if (roundSuite && !suiteWhy) receipt = { ...roundSuite, fromRound: true };
  // Review round 2 (H2): with the suite left to CI, the focused tests' receipt (a side's command, in its folder) on this tree.
  const sides = sidesOfTask(f.task).map((x) => ({ test: x.test, cwd: path.resolve(f.top, String(x.cwd || '.')) }));
  let focused = tree && sides.length ? seenReceipts(runs, f.session?.passing).find((r) => r.source.treeAfter === tree && sides.some((x) => ranTests(r, x, f.top))) || null : null;
  const roundFocus = tree && sides.length && !focused ? fromRounds.find((r) => sides.some((x) => ranTests(r, x, f.top))) || null : null;
  const focusWhy = roundFocus ? roundWhy(roundFocus, (r) => sides.some((x) => ranTests(roundFocus, x, f.top) && ranTests(r, x, f.top))) : '';
  if (roundFocus && !focusWhy) focused = { ...roundFocus, fromRound: true };
  // A receipt a round record holds that does not count: why, named in the "no" line ('' when none).
  const roundUnseen = (!receipt && roundSuite && suiteWhy) || (!focused && roundFocus && focusWhy) || '';
  // 2026-12-19 (owner, 1.6.3 item 4): no whole run here, but the tests chosen for the change passed, as the session shows.
  // With none chosen, a side's own tests stand in (readFacts `covered`).
  const part = !receipt && !f.suite.ci && tree && f.suite.mark && (f.suite.covered || f.suite.choice)
    ? seenSuiteState({ top: f.top, task: f.task, mark: f.suite.mark, base: f.base, tree, runs, passing: f.session?.passing, launches, trees: f.suite.trees, broken: f.suite.broken }) : null;
  const covered = part && part.done && (part.receipts.length || focused || !sides.length) ? part : null;
  const full = readFullRun(f.top);
  const listsNow = notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(f.notesDir || '.', n)));
  const fullFits = Boolean(tree) && fullRunFits(f.top, full, { tree, inputs: listsNow, base: f.base, notes: f.notesDir });
  // The run that wrote the record: its line in the session, or in a round record the session shows a call for, or a whole
  // pre-review call with its output filtered during which pre-review wrote the record (run-record.mjs).
  // 2026-12-12 (Codex re-check of PR 111, F21): a round record's line counts by its kind, tree and the saved record's id
  // (trusted.mjs recordId); a line with no id, or another record's id, counts for nothing.
  const fullSeen = fullFits && (seenRecord(runs, { toolFile: 'pre-review.mjs', kind: 'pre-review', tree, record: full })
    || recordLinesOf(rounds.flatMap((x) => (Array.isArray(x?.record?.lines) ? x.record.lines : [])), 'pre-review', tree, full).some((line) => roundHolds(rounds, line, { runs, top: f.top }))
    || filteredRunSeen(filteredRunsFor(runs, full, f.notesDir), { top: f.top, at: fullRunTime(full, cacheFile()), launches }));
  // Review (task 1 PR, hole 2): a projects folder named by SANAD_PROJECTS_DIR is a session log the caller chose.
  const override = !Array.isArray(inj.runs) && process.env.SANAD_PROJECTS_DIR ? 'SANAD_PROJECTS_DIR is set, so the session log is one the caller chose: run ready without it' : '';
  // 2026-11-30 (light path C review): every passing receipt of this tree with a timeout the tool retired, a focused check's
  // too, so the PR text names each retired test, not only one in the suite's own receipt.
  const retired = tree ? seenReceipts(runs, f.session?.passing).filter((r) => r.retired && r.source && r.source.treeAfter === tree) : [];
  f.trustedFacts = { size, live, riskSignals: liveRisk, focused, seats, review, round, startSeen, since, receipt, covered, full, fullFits, fullSeen, override, retired, roundUnseen };
  return f.trustedFacts;
}

/** The required list for the push: each item done or not done for the current tree. */
export async function readyItems(f) {
  const text = f.lane === 'text';
  const noProof = text && !f.textProof;
  const light = f.testsOnly && f.switches.testsOnlyLane;
  const items = [];
  const add = (id, done, why) => items.push({ id, done: Boolean(done), why });
  const t = await trustedFacts(f);
  const preReviewCmd = `node ${q(`${GATE_DIR}/pre-review.mjs`)} --repo ${q(f.top.replace(/\\/g, '/'))} --base ${q(f.base)} --notes ${q(String(f.notesDir || 'NOTES').replace(/\\/g, '/'))}`;
  // The review: an accepted REVIEW: PASS on the hooks' review record for HEAD, and for each seat the size asks for a
  // finished first-round run the scanner saw (a re-check never fills one).
  const startCmd = `node ${q(`${GATE_DIR}/sanad.mjs`)} start --repo ${q(f.top.replace(/\\/g, '/'))} --notes ${q(String(f.notesDir || 'NOTES').replace(/\\/g, '/'))}`;
  const seatsWhy = !t.size ? 'the size of the change cannot be judged (size-check.mjs), so the seats it needs are not known'
    : !Array.isArray(f.session?.reviews) ? 'no session scan, so no reviewer run can be seen'
      : !Number.isFinite(t.since) ? `this session shows no start of this task, so no reviewer run can be tied to it: run ${startCmd} in this session, then the first-round reviews`
        : !t.seats.length ? `the seats of a ${t.size} change cannot be read (review-brief.mjs), so none is known to be filled`
          : t.round.missing.length ? `${t.round.have} of ${t.round.need} first-round seat(s) of a ${t.size} change have a finished run launched for this task's notes folder: missing ${t.round.missing.join(', ')} (a re-check never fills a first-round seat)` : '';
  // Review of light path A (2026-12-01, hole 8): a fix over the limit is read by the other engine too; "ready" waits for its report.
  const otherWhy = f.otherRead === false ? `the other engine's read of the fix over the limit (check ${f.lastPin.round}) has no finished report in the notes folder yet: wait for it` : '';
  // 2026-12-15 (owner, 1.5.0 item 48): "A broken promise blocks 'ready'." With promises in the plan (promises.md), the
  // promise breaker's report for this very tree must hold every promise. It is no seat: the seats, the review store and the
  // push guard are as before; the review item waits, as it waits for the other engine's read of a large fix.
  // 2026-12-16 (Codex review PR 113, family 5): once code exists, a missing or unreadable promises.md holds it too.
  const promiseWhy = breakerWhy(f.notesDir, f.git.headTree, { repo: f.top, base: f.base, code: f.git.ahead > 0 || f.git.changed });
  // 2026-12-16 (Codex review PR 113, family 31, round 2): a re-check is done only when every seat of its pin reported on it
  // (reviewReported, read at HEAD): three of four early reviewers reporting after the fix is not the re-check.
  const recheckWhy = f.lastPin && f.lastPin.kind === 'recheck' && !f.reviewReported
    ? `the re-check of round ${f.lastPin.round} has ${f.reviewSeats ? `${f.reviewSeats.have} of ${f.reviewSeats.need}` : 'not every'} seat(s) reported after the fix${f.pinAtHead ? '' : ' (its pin is not HEAD)'}: wait for every one` : '';
  // 2026-12-20 (Codex, second read of PR 117): a finished report that fails the change holds this list as it holds open-points.mjs.
  const unreadWhy = (f.unread || []).join('; ');
  const reviewDone = f.git.clean && t.review.ok && t.size && t.seats.length > 0 && Array.isArray(f.session?.reviews) && Number.isFinite(t.since) && !t.round.missing.length && !otherWhy && !promiseWhy && !recheckWhy && !unreadWhy;
  // "go quick" (owner, light path A task 1): no review ran, so the list has no review and no notes item; the first line of
  // the output says the change was not reviewed.
  if (!f.quick) add('review', reviewDone, reviewDone ? `the review record holds an accepted REVIEW: PASS for HEAD, and each of the ${t.round.need} first-round seat(s) of a ${t.size} change (${t.seats.join(', ')}) has a finished run`
    : [!f.git.clean ? 'uncommitted or untracked work: no review record can be for this tree' : !t.review.ok ? t.review.why : '', seatsWhy, otherWhy, recheckWhy, promiseWhy, unreadWhy].filter(Boolean).join('; '));
  else {
    // It skips the reviews only: a failure already known on this code still holds the list.
    const { openNow } = await import('./open-points.mjs');
    const known = openNow({ ...f, git: { ...f.git, clean: true } }), all = [...known.points.map((x) => x.line), ...known.run];
    if (all.length) add('known failures', false, `${all.length} still open on this code: ${all.join('; ')}`);
  }
  // 2026-12-08 (owner, last fix part 2, A2): "Nothing is added after my go without asking me": a place added since the saved
  // plan (plan-places.mjs) with no owner's words naming it holds this item; it is not a new item, so the count stays.
  // 2026-12-12 (owner, PR 2 item 5, D5): such a place is no longer asked; it holds the item until the builder's safe
  // default is recorded for the end list (plan-places.mjs ADDED_MARK lines).
  const planAsk = f.plan && Array.isArray(f.plan.asks) ? f.plan.asks.filter((l) => l.startsWith(ADDED_MARK)) : [];
  if (!f.quick) add('notes', f.notes.known && !f.notes.open.length && !planAsk.length, !f.notes.known ? 'the notes list could not be read' : f.notes.open.length ? `${f.notes.open.length} note(s) open: ${f.notes.open.map((n) => n.n).join(', ')}`
    : planAsk.length ? `${planAsk.length} place(s) added after the go have no recorded decision: ${planAsk.map((l) => l.slice(ADDED_MARK.length)).join('; ')} (plan-places.mjs --check prints the safe default and the command that records it)` : 'every note answered');
  // On the tests-only lane (switch on and tests only) no PROVED proof entry is asked for.
  // 2026-11-30 (owner, light path A task 2): the proof fits the risk. The size sized now decides whether the break proof is
  // needed (Big; Medium with a risk signal); every other path needs the one-run proof (old code red, fix green).
  const lane = t.size === 'tiny' ? 'text' : ['small', 'medium', 'big'].includes(t.size) ? t.size : f.lane;
  const needBreaks = !t.size || breakPlan({ lane, riskSignals: t.riskSignals });
  const proofOk = f.proof.done && (!needBreaks || f.proof.withBreaks);
  if (!noProof && !light) add('proof', proofOk, proofOk ? (f.proof.withBreaks ? `${f.proof.breaks} break(s) caught on this tree` : `the one-run proof ended PROVED on this tree: every new test failed on the old code and passes on the new (a ${t.size} change${t.size === 'medium' ? ' with no risk signal' : ''}: no break plan)`)
    : f.proof.done && needBreaks ? `a ${t.size || 'size-unknown'} change${t.size === 'medium' ? ` with a risk signal (${(t.riskSignals || ['not read']).join(', ')})` : ''} needs the break proof (breaks.json); the one-run proof is not enough`
    : f.git.foreign ? 'not read: too many untracked files' : f.proof.missingSides.length ? `no proof of the side(s): ${f.proof.missingSides.join(', ')}` : f.proof.oldBlocking?.length ? `an older proof entry still blocks: ${f.proof.oldBlocking.slice(0, 2).map((o) => `\`${o.command.slice(0, 100)}\` (${o.why.slice(0, 200)})`).join('; ')}${f.proof.oldBlocking.length > 2 ? ` and ${f.proof.oldBlocking.length - 2} more` : ''}: run that proof again on this tree` : f.proof.entries ? 'the proof record is not for this tree, or a run did not end PROVED (a partial run is no proof)' : 'no proof record');
  // The suite: a passing evidence receipt of the suite command on this tree that the session shows and the scanner read as
  // passing. The output names the command it accepted and where that command came from.
  // 2026-11-28 (owner, task 1 hole 4): "left to CI" is decided by the change sized now at the gate; the typed size and
  // the lane never decide it.
  // 2026-12-08 (owner, last fix part 2, C6): and only when the repo's CI runs the suite of every side.
  // 2026-12-12 (owner, PR 2 item 2): every size (leftToCi), not only small; a size that cannot be judged is never left to CI.
  // No answer read: the safe way, the suite runs here (a missing field never leaves it to CI).
  const cover = f.suite.ciAnswer || { all: false, line: '' };
  const ci = leftToCi(t.size, cover) ? f.suite.ciJob || SMALL_CI : '';
  // 2026-12-13 (owner, CI answer): the one CI line of the task (suiteInCi: which, and why), shown once, here, on every
  // outcome of the item, also after the suite passed here (Codex re-check r2, PR 110 F5).
  // 2026-12-13 (Codex re-check r4, PR 110 F5): a text-only change runs no suite at all, so it says that, in one line,
  // with no CI line and no "left to CI" (with "no" saved it said both "left to CI" and "the full suite runs here once").
  const textOnly = TEXT_SIZES.includes(t.size);
  const narrowed = !t.receipt && Boolean(t.covered ? t.covered.choice && !t.covered.choice.whole : (f.suite.chosen || []).length);
  const ciLine = textOnly ? '' : `${cover.line ? ` — ${ciLineOf(cover.line, narrowed)}` : ''}${!ci && !CI_SIZES.includes(t.size) && (cover.all || f.suite.ciJob) ? ' (not left to CI: the size of the change cannot be judged now)' : ''}`;
  const leftTo = textOnly ? TEXT_NO_SUITE : `left to CI: ${ci}`;
  // Review round 2 (H2): left to CI, "ready" asks for what the path ran instead: the focused tests' receipt on this tree,
  // as the gate does (a change with no test command, a text change, has none to ask for).
  const focusNeeded = Boolean(ci) && !t.receipt && sidesOfTask(f.task).length > 0;
  // 2026-12-07 (bench 10 problem 9): a receipt only a round record holds is named, with why it does not count yet.
  const roundWhy = t.roundUnseen ? ` (a round job's record holds a passing receipt of it on this tree, but ${t.roundUnseen})` : '';
  // 2026-12-21 (Codex review of 1.6.5, B19; owner, 1.6.5 item 6: "where a refusal names a command, print it complete when
  // the values are known"): the ready check printed `--spec <its spec>` for a known suite, as it never filled the specs.
  // A refusal that names the run fills them here (fillSpecs, as `next` and the gate do) and names the complete command; a
  // command fillSpecs cannot write keeps the form, as before.
  const specRuns = (key, form) => {
    const whole = () => {
      const lines = [f.suite[key] || []].flat();
      return lines.length && lines.every((l) => typeof l === 'string' && /\bevidence\.mjs['"]? --spec \S/.test(l) && !/<[^<>]*>|write that spec first/.test(l)) ? lines.join(' ; ') : '';
    };
    if (!whole()) { try { fillSpecs(f); } catch { /* the form */ } }
    return whole() || form;
  };
  const itsSpec = `node ${q(`${GATE_DIR}/evidence.mjs`)} --spec <its spec>`;
  add('suite', t.receipt || (!textOnly && !ci && t.covered) || (ci && (!focusNeeded || t.focused)), (!t.receipt && !textOnly && !ci && t.covered ? coveredText(t)
    : t.receipt ? `passed on this tree: \`${f.suite.mark}\` (from ${f.suite.from}; receipt ${t.receipt.runId}, ${t.receipt.fromRound ? 'run by a round job the session shows (its record)' : 'seen passing in the session'})`
    : ci && focusNeeded && !t.focused ? `${leftTo}, but the focused tests have no passing receipt on this tree seen in the session${roundWhy}: run a side's test command once through the evidence helper (${specRuns('focusedRun', itsSpec)})`
    : ci ? `${leftTo}${f.suite.ciJob && !textOnly ? ` (named in ${f.suite.ciFrom}; the change sized now is ${t.size})` : ` (the change sized now is ${t.size})`}${t.focused ? `; the focused tests passed on this tree (receipt ${t.focused.runId})` : ''}`
      : !f.git.tree ? 'uncommitted or untracked work: no receipt can be for this tree'
        : !f.suite.mark ? 'no suite command named: set it with git config sanad.suite "<the full suite command>" (or start --suite)'
          : (f.suite.chosen || []).length ? `${f.suite.choice}; no passing receipt of them on this tree is seen in the session: run ${specRuns('runs', 'the commands the suite step prints')}`
          : f.suite.covered ? `${f.suite.choice}; ${SAVED_NOT_SEEN}${roundWhy}`
          : `no passing receipt of \`${f.suite.mark}\` (from ${f.suite.from}) on this tree is seen in the session${roundWhy}: run it once on this tree, alone: ${specRuns('run', itsSpec)}`) + ciLine);
  // The ticket lines and the places: a whole pre-review run that passed on this tree, with these list files, whose run the
  // session shows (it prints the record's line). The lines file must be there too (a notes file only ever adds a "no").
  // Review (task 1 PR): with no check lines the whole run checked none, so a code change also needs check.md.
  add('ticket lines', f.has.lines && (text || f.has.check) && t.fullSeen, !f.has.lines ? 'no lines file'
    : !text && !f.has.check ? 'no check lines (check.md is missing or blank), so the whole pre-review run checked none'
    : !t.full ? `no whole pre-review run has passed for this work tree: run ${preReviewCmd}`
      // 2026-12-13 (Codex re-check r2, PR 111 F1): one plain reason when the record names no folder, or another one.
      : !fullRunNotesFit(t.full, f.notesDir) ? `the last whole pre-review run that passed does not name this task's notes folder by full path: run ${preReviewCmd}`
      : !t.fullFits ? `the last whole pre-review run that passed was on other code, another base or other list files: run ${preReviewCmd}`
        : !t.fullSeen ? `the session does not show the pre-review run that wrote its record for this tree: run ${preReviewCmd} in this session (no record line in a call's output, no round job of this tree the session shows holds it, and no whole pre-review call ran when it was written)`
          : `a whole pre-review run passed on this tree with these lists (${text ? 'lines file kept' : light ? 'tests-only lane' : `${f.open.places} place(s) and ${f.open.siblings} second-look line(s) open`})`);
  add('one commit', f.git.ahead === 1 && f.git.clean, `${f.git.ahead} commit(s) on ${f.base}${f.git.clean ? '' : ', with uncommitted or untracked work'}`);
  // Review (task 1 PR, hole 2): under SANAD_PROJECTS_DIR the session log is the caller's choice: no item read from it is done.
  if (t.override) for (const i of items) if (['review', 'suite', 'ticket lines'].includes(i.id)) { i.done = false; i.why = `${t.override}; ${i.why}`; }
  const body = readText(path.join(f.notesDir || '.', 'pr-body.md'));
  let bodyWhy = 'no pr-body.md in the notes folder', bodyOk = false;
  // 2026-12-16 (Codex review PR 113, family 23): a split record that cannot be read holds this item, with one line naming it.
  const seriesNow = await seriesOf(f.notesDir, f.splitTask);
  if (seriesNow && seriesNow.error) bodyWhy = seriesNow.error;
  else if (body) {
    const { check, placeholders, evidenceProblems, missingOneJob } = await import('./check-pr-body.mjs');
    const { keptWords } = await import('./one-job.mjs');
    const ev = evidenceProblems(body, f, evidenceBlock(f));
    // The kept-as-one-job line was checked only by the removed step: it is checked here now (review note 1).
    const kept = f.top ? keptWords(f.top) : '';
    // 2026-12-15 (owner, 1.5.0 item 49): a split task's PR text opens with the series block of now (series.mjs). Its
    // tool-written lines are left out of the parked-words check only when the block is exactly the block of now.
    const series = seriesNow;
    const seriesBad = series && !series.opens(body) ? ['the series block at the top is missing or not the block of now (run sanad.mjs pr-body)'] : [];
    // Blank lines in its place, so the line numbers the check names stay the file's own.
    const checked = series && series.opens(body) ? body.replace(/\r\n/g, '\n').replace(series.block.join('\n'), '\n'.repeat(series.block.length - 1)) : body;
    const bad = [...(missingOneJob(body, kept) ? [`no "One job: <why this is one PR>" line, and the user kept this change as one PR ("${kept}")`] : []),
      ...seriesBad, ...check(checked).map((x) => `parked line ${x.line}`), ...placeholders(body, { blockChecked: !ev.length }).map((x) => `placeholder on line ${x.line}`), ...ev];
    // 2026-12-12 (owner, PR 3 item 7, R1): the PR text is checked here only (the check-pr-body step is gone), so this item
    // names every problem, never the first four.
    bodyOk = !bad.length; bodyWhy = bad.length ? `${bad.length} problem(s): ${bad.join('; ')}` : 'clean, the evidence block is for this tree';
  }
  add('PR text', bodyOk, bodyWhy);
  return items;
}

// 2026-12-15 (owner, 1.5.0 item 49): the series block of a split task (series.mjs), or null when the task is not split.
// Loaded only when the PR text is read or written.
// 2026-12-16 (Codex review PR 113, family 23): a split record that cannot be read (split.json, series.json: split.mjs
// readSplit and series.mjs throw, naming the file) is never "not split": { error } holds the PR text item and pr-body.
// 2026-12-16 (Codex recheck PR 113, rounds 2 and 3, fflow sanad.mjs:1239/2108): series.json is read by series.mjs readUrls,
// which says any read error but a missing file. The block is the block of the PR the task was read for (`task`, the
// facts' splitTask), never of a current PR read again later.
async function seriesOf(notesDir, task) {
  if (!notesDir || !task || task.pr === null || task.pr === undefined) return null;
  const fail = (why) => ({ error: `the split task's record cannot be read: ${String(why).split(/\r?\n/)[0]}` });
  if (task.pr === 0) return fail(task.why);
  const { seriesBlock, opensWith, withBlock } = await import('./series.mjs');
  let block;
  try { block = seriesBlock(notesDir, task.pr); } catch (error) { return fail(error && error.message || error); }
  return block ? { block, opens: (text) => opensWith(text, block), put: (text) => withBlock(text, block) } : null;
}

/** The PR text with `series` (seriesOf, read before any write) at its top. Returns the line to print, or ''. */
function writeSeries(file, series) {
  const text = readText(file);
  if (!series || !text) return '';
  if (series.opens(text)) return `PR TEXT: the series block at the top of ${file.replace(/\\/g, '/')} is the block of now`;
  fs.writeFileSync(file, series.put(text));
  return `PR TEXT: the series block of now is at the top of ${file.replace(/\\/g, '/')} (PR text of a split task)`;
}

/** What a push the owner ordered left open. A green CI run clears nothing here: only the record does. */
export async function owedItems(f) {
  const push = f.decisions.filter((d) => d.kind === 'push-now' && String(d.words || '').trim() && !/^(?:author|claude|codex|assistant|not checked)/i.test(String(d.source || '')));
  if (!push.length) return { decision: null, items: [] };
  const decision = push[push.length - 1];
  const named = Array.isArray(decision.items) ? decision.items.map(String) : null;
  const open = (await readyItems(f)).filter((i) => !i.done && (!named || named.includes(i.id)));
  return { decision, items: open };
}

// 2026-11-30 (light path C, test 6 problem 13): `ready` asks for <notes>/pr-body.md, and `pr-body` only printed the block.
// It now writes that file: a missing file gets a start (one line to fill in your words, then the block; `ready` names
// the line until it is filled); a file with a block gets the block of now in its place, every other line kept; a file
// with your text and no block is left alone, and the line says to paste the block. Returns the line to print.
export function writePrBody(file, block) {
  const text = readText(file);
  const shown = file.replace(/\\/g, '/');
  if (!text) {
    fs.writeFileSync(file, ['## What changed and why', '', '<what changed and why, in plain words>', '', '## How it was checked', '', ...block, ''].join('\n'));
    return `PR TEXT: wrote ${shown} — fill the line in <…> with your words, with the host's own edit tool (a script's write counts as a code change, and then the review result is not saved); the evidence block is in it`;
  }
  const rows = text.split(/\r?\n/);
  const from = rows.findIndex((l) => /^<!-- sanad-evidence tree=[0-9a-f]* -->$/.test(l.trimEnd()));
  const to = from < 0 ? -1 : rows.findIndex((l, i) => i > from && l.trimEnd() === EVIDENCE_CLOSE);
  if (from < 0 || to < 0) return `PR TEXT: ${shown} has your text and no evidence block: paste the block above into it`;
  fs.writeFileSync(file, [...rows.slice(0, from), ...block, ...rows.slice(to + 1)].join(text.includes('\r\n') ? '\r\n' : '\n'));
  return `PR TEXT: the evidence block in ${shown} is now the block above; your other lines are kept`;
}

// 1.6.3 item 4: the choice and the receipts of the chosen tests, for ready and the PR text.
const coveredText = (t) => `${t.covered.line}; ${t.covered.receipts.length ? `passed (receipt ${[...new Set(t.covered.receipts.map((r) => r.runId))].join(', ')})` : t.focused ? `the changed side's own tests passed on this tree (receipt ${t.focused.runId})` : 'nothing to run'}`;
/** The evidence block of the PR text: every line from a record, between two lines that name the tree. */
// The suite line of the evidence block (review, task 1 PR): only what the trusted reading shows (trustedFacts, which
// ready and pr-body read first); a receipt file in the notes folder alone never makes it "passed".
function suiteText(f) {
  const t = f.trustedFacts;
  const cover = f.suite.ciAnswer || { all: false, line: '' };   // as readyItems reads it, so the two always agree
  // 2026-12-13 (Codex re-check r4, PR 110 F4 and F5): the CI line goes on every code-size outcome (left to CI and a pass
  // included), once; a text-only change says it runs no suite, with no CI line.
  const textOnly = Boolean(t) && !t.override && TEXT_SIZES.includes(t.size);
  const why = cover.line && !textOnly ? ` — ${cover.line}` : '';
  if (t && !t.override && t.receipt) {
    // 2026-11-30 (light path C, task 2): a timeout the tool retired (evidence.mjs retireTimeouts) is named in the report.
    // Review (2026-11-30): a focused check's retired timeout on this tree is named too (t.retired: every such receipt seen).
    const all = [t.receipt, ...(Array.isArray(t.retired) ? t.retired : [])].map((x) => x && x.retired).filter(Boolean);
    const files = [...new Set(all.flatMap((r) => (Array.isArray(r.files) ? r.files : [])).filter((x) => typeof x === 'string' && x))].join(', ');
    const retiredText = files ? ` (retired by the tool: ${files} timed out in the full run and passed when run again alone)` : '';
    // 2026-12-08 (owner, last fix part 2, C6): a change whose suite CI does not run says so, never "left to CI".
    // 2026-12-12 (owner, PR 2 item 2): the same rule as ready (leftToCi), for every size.
    if (CI_SIZES.includes(t.size) && !leftToCi(t.size, cover)) return `full suite: run once here (receipt ${t.receipt.runId})${retiredText}${why}`;
    return `passed on this tree${retiredText}${why}`;
  }
  if (textOnly) return TEXT_NO_SUITE;
  if (t && !t.override && t.covered && !leftToCi(t.size, cover)) return `${coveredText(t)}${ciLineOf(why, t.covered.choice && !t.covered.choice.whole)}`;
  if (t && !t.override && CI_SIZES.includes(t.size) && !leftToCi(t.size, cover)) return `NOT RUN on this tree${why}`;
  if (t && !t.override && leftToCi(t.size, cover)) return `left to CI: ${f.suite.ciJob || SMALL_CI}${why}`;
  return 'NOT RUN on this tree';
}
/** The builder's own choices (notes.mjs decide --kind mine), one `DECIDED: <choice> — <reason>` line each. */
export function mineLines(decisions) {
  const one = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  return (Array.isArray(decisions) ? decisions : []).filter((d) => d && d.kind === 'mine' && one(d.words))
    .map((d) => `DECIDED: ${one(d.words).slice(0, 200)} — ${one(d.why || d.question).slice(0, 200)} (my choice; yours to overturn)`);
}
/** The budget and the time used (2026-11-30, owner, light path A task 3), for ready and the report: shown, never enforced. */
export const timeLine = (f) => { const b = f.budget || {}; return `time: budget ${b.minutes} min (${b.size}, ${b.from}), used ${Number.isFinite(b.used) ? `${Math.round(b.used)} min` : 'not known (no timer for this task)'}${b.over ? ' — past the budget; shown only, the work goes on' : ''}`; };
/** The line a "go quick" task's reports start with. */
export const quickLine = (f) => `NOT REVIEWED — ${quickWho(f.quick)} at the plan: no reviewer read this change`;
export function evidenceBlock(f) {
  const kinds = f.pins.map((p) => (p.short ? 'short check' : p.kind || 'full')).join(', ');
  const answered = f.notes.all.filter((n) => !f.notes.open.includes(n));
  const by = (re) => answered.filter((n) => re.test(String(n.state || ''))).length;
  const noteNumbers = (d) => (Array.isArray(d.notes) ? d.notes : []).map((x) => Number(String(x).replace(/^\D+/, ''))).filter(Number.isFinite);
  // The full text of each finding a decision covers: the reader sees what was deferred, not only an id and the answer.
  const findingText = (d) => noteNumbers(d).map((n) => f.notes.all.find((x) => x.n === n)).filter((x) => x && x.text).map((x) => ` [N${x.n}: ${String(x.text).replace(/\s+/g, ' ').trim()}]`).join('');
  const words = (kind) => f.decisions.filter((d) => d.kind === kind && String(d.words || '').trim()).map((d) => `${String(d.question || d.id || kind).slice(0, 120)} — the user said "${String(d.words).trim().slice(0, 200)}"${findingText(d)}`);
  const lines = [
    EVIDENCE_OPEN(f.git.headTree),
    ...(f.quick ? [`- ${quickLine(f)}`] : []),
    `- Lane: ${f.testsOnly && f.switches.testsOnlyLane ? 'tests-only (light path)' : 'normal'}`,
    ...switchLines(f).map((l) => `- ${l}`),
    `- Breaks caught: ${f.lane === 'text' && !f.textProof ? 'none needed (text only)' : f.testsOnly && f.switches.testsOnlyLane ? 'none needed (tests-only light path)' : f.proof.done ? (f.proof.withBreaks ? `${f.proof.breaks}, on this tree` : 'no break plan on this path: the one-run proof, on this tree') : 'NOT PROVEN on this tree'}`,
    // Review (task 1 PR): with the trusted reading at hand (ready, pr-body), the suite line says only what it shows.
    `- Suite: ${suiteText(f)}`,
    `- Review rounds: ${f.round}${kinds ? ` (${kinds})` : ''}${f.pinAtHead ? '' : ' — the last one did not read this commit'}`,
    `- Notes: ${f.notes.known ? `${by(/^fixed/i)} fixed, ${by(/^user/i)} decided by the user, ${by(/^refuted/i)} refuted, ${f.notes.open.length} open` : 'not read'}`,
    ...words('drop-line').map((w) => `- Dropped line: ${w}`),
    ...words('note').map((w) => `- Decided by the user: ${w}`),
    // 2026-11-29 (owner, task 1): every choice the builder made alone after the go, so the owner can overturn one.
    ...mineLines(f.decisions).map((l) => `- ${l}`),
    // 2026-12-19 (owner, 1.6.3 item 1): a broken promise he accepted in his own words, on this code or on an earlier commit.
    ...[...acceptedBreaks(f.notesDir, f.git.headTree), ...carriedLimits(f.notesDir, f.git.headTree)].map((d) => `- Known limit, accepted by the user${d.point.tree === f.git.headTree ? '' : ' on an earlier commit'}: ${String(d.question || d.point.text).replace(/\s+/g, ' ').slice(0, 260)} — the user said "${String(d.words).trim().slice(0, 200)}"`),
    EVIDENCE_CLOSE,
  ];
  return lines;
}

export async function statusLines(f) {
  const out = [`STATUS — size ${f.size || 'not set'} · tree ${f.git.tree ? f.git.tree.slice(0, 10) : 'uncommitted work'} · ${f.git.ahead} commit(s) on ${f.base}`];
  if (f.git.foreign) out.push(foreignLine(f));
  for (const p of f.proof.progress) {
    const k = p.done ?? p.k, n = p.total ?? p.n ?? p.of, m = p.minutesLeft ?? p.aboutMin ?? p.m;
    if (Number.isFinite(k) && Number.isFinite(n)) out.push(`proof: ${k} of ${n}${Number.isFinite(m) ? `, about ${m} min left` : ''}`);
  }
  out.push(`proof: ${f.proof.done ? `PROVED on this tree, ${f.proof.breaks} break(s) caught` : f.proof.entries ? 'not proved on this tree' : 'no record'}`);
  // 2026-12-12 (owner, PR 2 item 6): the round count is shown, never a limit.
  out.push(`rounds: ${f.round} (no round limit: review goes on until every note is closed)${f.lastPin ? ` · last pin ${String(f.lastPin.commit || '').slice(0, 10)} (${f.lastPin.kind || 'full'})${f.pinAtHead ? '' : ', not HEAD'}` : ''}`);
  const groups = new Map();
  for (const n of f.notes.open) groups.set(n.kind || 'note', (groups.get(n.kind || 'note') || 0) + 1);
  out.push(`open notes: ${f.notes.known ? (f.notes.open.length ? [...groups].map(([k, n]) => `${k} ${n}`).join(', ') : 'none') : 'not read (no notes list in the notes folder)'}`);
  let kept = 'not read';
  try { const pre = await import('./pre-review.mjs'); if (typeof pre.checkStatus === 'function') { const s = pre.checkStatus({ repo: f.top, base: f.base, notes: f.notesDir }); kept = Array.isArray(s) ? s.filter((x) => x && (x.kept || x.pass)).map((x) => x.name).join(', ') || 'none' : String(s); } } catch { /* stays not read */ }
  out.push(`kept checks: ${kept}`);
  out.push(`suite: ${f.suite.ci ? `left to CI: ${f.suite.ci}` : f.suite.receipt ? 'passed on this tree' : f.suite.covered ? `${f.suite.choice}; passed` : 'no passing receipt for this tree'}`);
  const owed = await owedItems(f);
  out.push(`owed: ${owed.decision ? (owed.items.length ? owed.items.map((i) => i.id).join(', ') : 'none') : 'none (no push-now decision)'}`);
  return out;
}

function parse(argv) {
  const o = { cmd: argv[0] || '', repo: '.', notes: '', sideCommand: [] };
  const flags = new Set(['--last', '--server']);
  const known = new Set(['--repo', '--notes', '--base', '--engine', '--ticket', '--suite', '--suite-ci', '--side', '--cwd', '--fix-files', '--out', '--receipts', '--found', '--files', '--names', '--up', '--fact', '--down', '--words', '--data', '--transcript']);
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { o.sideCommand = argv.slice(i + 1); break; }
    if (flags.has(a)) { o[a.slice(2)] = true; continue; }
    if (!known.has(a) || argv[i + 1] === undefined) throw new Error('Unknown or empty option: ' + a);
    o[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i];
  }
  return o;
}

export const USAGE = 'Usage: sanad.mjs start --repo <repo> --notes <dir> [--base <ref>] [--engine claude|codex] [--ticket <file>] [--suite <words>] [--suite-ci <job>] [--receipts <dir>] [--names <a,b> [--data <owner.field>]] [--side <name> [--cwd <dir>] [--server] [--fix-files <a,b>] -- <test command>]\n       sanad.mjs round|end [--repo <repo>] [--notes <dir>]\n       sanad.mjs next|status|ready|owed|pr-body [--repo <repo>] [--notes <dir>] [--last] [--out <file>]\n       sanad.mjs self-read [--repo <repo>] [--notes <dir>] --found <what you found and fixed, or none>\n       sanad.mjs size [--repo <repo>] [--notes <dir>] --files <planned files> [--names <names>] [--up <size> --fact "<the fact the size check missed>" | --down <size> --words "<the owner\'s words>" [--transcript <session log>]]\n       sanad.mjs quick [--repo <repo>] [--notes <dir>] --words "<the owner\'s words at the plan stop>"\n       sanad.mjs remote [--repo <repo>] [--notes <dir>] --words "<the owner\'s words that ask for the second PC>"\n       sanad.mjs history-ask [--repo <repo>] [--notes <dir>]\n       sanad.mjs history-yes [--repo <repo>] [--notes <dir>] --words "<the owner\'s whole reply>"\n      sanad.mjs ci-answer --repo <repo> [--notes <dir>] --words "<the owner\'s whole reply: yes or no>"\n       sanad.mjs clean [--task] [--repo <repo>] [--keep <worktree>]\n       sanad.mjs push-check [--repo <repo>] [--base <integration branch>] [--remote <name>] [--session-log <file.jsonl>]';
// The functions run-steps.mjs reads the task with, handed to it (an import of this entry module from inside its own
// top-level await never settles).
const SELF = { readFacts, loadNotesTools, fillSpecs, context, followFixFiles };

// 2026-11-22 (owner, PR 3 item 1): the author reads its own diff against the "Every change" lines of review-checklist.md
// and fixes what it finds before the checks, the proof and the review. The record holds the commit read, so a later
// commit with other code makes the step due again (a commit of the very same tree does not: selfReadFor below). It is
// the step printer's record only: no guard reads it.
export const SELF_READ = 'self-read.json';
/**
 * The commit the self-read record counts for: HEAD when the commit read holds HEAD's very tree, else the commit read.
 * 2026-12-08 (owner, last fix part 2, C5; test 11 problem 8): a squash of the read commits keeps the same tree, and the
 * read had to be recorded again for the new hash. The same code was read, so the record carries over; any other commit
 * (one changed line) still makes the step due again. steps.mjs compares `f.selfRead !== f.git.head` and needs no change.
 */
export function selfReadFor(top, commit, head, headTree) {
  if (!commit || !head || commit === head || !headTree) return commit;
  return git(top, ['rev-parse', '--verify', '-q', `${commit}^{tree}`]) === headTree ? head : commit;
}
function selfRead(f, found, print) {
  if (!f.notesDir) { print('SANAD: no task for this work tree — run start first'); return 3; }
  if (!f.git.clean || !(f.git.ahead > 0) || !f.git.head) { print('SELF-READ: not recorded — commit the change first: the record is for one commit, and only a clean tree has one'); return 1; }
  const said = String(found || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (said.length < 4) { print('SELF-READ: not recorded — --found needs what you found and fixed, or "none"'); return 2; }
  fs.writeFileSync(path.join(f.notesDir, SELF_READ), JSON.stringify({ commit: f.git.head, found: said, at: new Date().toISOString() }, null, 2) + '\n');
  print(`SELF-READ: recorded for commit ${f.git.head.slice(0, 10)} — ${said}`);
  return 0;
}

// 2026-11-25 (owner, run 3: the size check said Small twice, the builder wrote Medium, and the full suite ran for nothing):
// the size check saves the size, and the printed steps carry it (size.txt, which every step and review-brief.mjs read, and
// size.json, the record of what the tool said). The builder types none. To size up, the builder names the fact the tool
// missed in one line the owner sees; sizing down needs the owner's words. It is the step printer's record: no guard reads it.
export const SIZE_RECORD = 'size.json';
const SIZE_ORDER = ['tiny', 'small', 'medium', 'big'];
// 2026-12-12 (owner, PR 2 item 5): "Accept the owner's short reply." The owner's words need one non-space character ("go",
// "ok", "تم"); the fact the author writes to size up keeps its own minimum.
const MIN_FACT = 12;
/** Two saved `look` maps ({ risk: ['<path>:<Function>'] }) as one: every line of both, each once. */
const joinLook = (a, b) => {
  const out = {};
  for (const [k, lines] of [...Object.entries(a || {}), ...Object.entries(b || {})]) out[k] = [...new Set([...(out[k] || []), ...(Array.isArray(lines) ? lines : [])])];
  return out;
};
function saveSize(f, o, print) {
  if (!f.notesDir) { print('SANAD: no task for this work tree — run start first'); return 3; }
  if (typeof sizeTool?.sizeTask !== 'function') { print('SIZE: not saved — size-check.mjs could not be loaded'); return 3; }
  // 2026-12-16 (Codex review PR 113, family 24): the record carries the split PR it is made under; with a split.json that
  // cannot be read, no PR is known, so nothing is saved.
  if (f.splitTask && f.splitTask.pr === 0) { print(`SIZE: not saved — ${f.splitTask.why}`); return 2; }
  const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
  // 2026-12-22 (second read of 1.6.5, a size up that lost its risk reviewer): without --names the names saved for this plan
  // are sized again: with no name the size check reads no function, and every risk found in one was gone from the record.
  const before = typeof sizeTool.planRecord === 'function' ? sizeTool.planRecord(f.notesDir, f.splitTask ? f.splitTask.pr : 0) : {};
  const files = list(o.files), given = list(o.names);
  const names = given.length ? given : (before && Array.isArray(before.names) ? before.names : []).filter((x) => typeof x === 'string' && x.trim());
  if (!files.length) { print('SIZE: not saved — give --files <the planned files, comma-separated>: the size check sizes the plan before code'); return 2; }
  if (o.up && o.down) { print('SIZE: not saved — give --up or --down, not both'); return 2; }
  const r = sizeTool.sizeTask({ repo: f.top, files, names: names.length ? names : null });
  const tool = r.size, at = SIZE_ORDER.indexOf(tool);
  let saved = tool, up = null, down = null;
  if (o.up) {
    const fact = String(o.fact || '').replace(/\s+/g, ' ').trim();
    // 2026-12-22 (third read of 1.6.5, a printed size-up that was refused): the plan's names may now hold what made the size
    // grow, so the size check itself says the asked size or a larger one. The task still grows: that size is saved, with the fact.
    const grows = SIZE_ORDER.includes(f.size) && SIZE_ORDER.includes(o.up) && at > SIZE_ORDER.indexOf(f.size);
    if (SIZE_ORDER.indexOf(o.up) <= at && !grows) { print(`SIZE: not saved — --up needs a size above the size check's ${tool} (${SIZE_ORDER.slice(at + 1).join(', ') || 'none'})`); return 2; }
    if (fact.length < MIN_FACT) { print(`SIZE: not saved — --up needs --fact "<the fact the size check missed>" (at least ${MIN_FACT} characters), in one line the owner sees`); return 2; }
    saved = grows && at >= SIZE_ORDER.indexOf(o.up) ? tool : o.up; up = { to: saved, fact };
  }
  if (o.down) {
    const words = String(o.words || '').replace(/\s+/g, ' ').trim();
    if (SIZE_ORDER.indexOf(o.down) < 0 || SIZE_ORDER.indexOf(o.down) >= at) { print(`SIZE: not saved — --down needs a size below the size check's ${tool} (${SIZE_ORDER.slice(0, Math.max(0, at)).join(', ') || 'none'})`); return 2; }
    if (!words) { print('SIZE: not saved — sizing down needs the owner\'s words: --words "<the owner\'s words>"'); return 2; }
    // Review F8 (2026-12-12): short words count only as the owner's whole newest message in this repository's session.
    // 2026-12-16 (owner, 1.5.0 item 29): as his yes to the question saved for the size-down (ask-yn --for size-down).
    const why = notesTool && typeof notesTool.shortWordsRefusal === 'function' ? notesTool.shortWordsRefusal(words, { repo: f.top, notes: f.notesDir, transcript: o.transcript, for: 'size-down' })
      : words.length < 8 ? 'short words cannot be checked: notes.mjs could not be loaded' : '';
    if (why) { print(`SIZE: not saved — ${why}`); return 2; }
    saved = o.down; down = { to: o.down, words };
  }
  fs.writeFileSync(path.join(f.notesDir, 'size.txt'), saved + '\n');
  // 2026-12-15 (owner, 1.5.0 item 10): the risk signals are kept, so the task report shows the aim of a medium task in a
  // risky area (sanad-timer.mjs riskyArea reads `risk`).
  const risk = riskOf(r);
  // `pr`, `branch` and `head` (2026-12-16, family 24): the split PR this plan is for, the branch and the commit it was made on.
  // Round 3: the branch and the commit always, so a record made before the split stays PR 1's (readFacts).
  const pr = f.splitTask ? f.splitTask.pr : null, prOf = { ...(pr > 0 ? { pr } : {}), branch: f.git.branch, ...(f.git.head ? { head: f.git.head } : {}) };
  // `dbSeat` (2026-12-22, owner, 1.6.5 addition): this task knows the database seat (database-seat.mjs). Never added to the
  // record of a task that began its code under an older version, so that task is not held by a step it never saw.
  const earlier = f.sizeRecord, dbSeat = !earlier || earlier.dbSeat === true || !(f.git.ahead > 0 || f.git.changed);
  // `look` (Codex review of 1.6.5, findings 5 and 8): the plan's LOOK lines by repository path (`<path>:<Function>`), saved
  // now, so the first review and the ready check reuse them and never search for them again by a name the code may lose.
  // 2026-12-22 (second read of 1.6.5, the same fault): a size that grows, or is saved again with no names, keeps the LOOK
  // lines already found (the code may have renamed the function by now); a record that did not say still does not. The same
  // size with new names is a new plan: its own lines only. 2026-12-22 (third read: the same size-up run twice dropped the
  // lines again): the same files and names are the same plan, so what was found for it stays.
  const old = typeof sizeTool.recordLook === 'function' ? sizeTool.recordLook(before) : { known: false };
  const setOf = (v) => JSON.stringify([...new Set((Array.isArray(v) ? v : []).map((x) => String(x).replace(/\\/g, '/')))].sort());
  const samePlan = Boolean(before) && old.known && setOf(before.files) === setOf(files) && setOf(before.names) === setOf(names);
  const keepLook = !given.length || samePlan || SIZE_ORDER.indexOf(saved) > SIZE_ORDER.indexOf(f.size);
  const look = !keepLook ? r.lookAt : old.known ? joinLook(before && before.look, r.lookAt) : undefined;
  const rec = { tool, saved, mode: r.mode, why: signalReason(tool, r.signals), ...(up ? { up } : {}), ...(down ? { down } : {}), ...(risk && risk.length ? { risk } : {}), ...(dbSeat ? { dbSeat } : {}), files, names, look, ...prOf, at: new Date().toISOString() };
  fs.writeFileSync(path.join(f.notesDir, prFile(SIZE_RECORD, pr)), JSON.stringify(rec, null, 2) + '\n');
  if (typeof sizeTool.format === 'function') print(sizeTool.format(r));
  print(up ? `SIZE UP: ${saved === tool ? f.size : tool} → ${saved} — ${saved === tool ? 'the size check says so too now; the fact given' : 'the fact the size check missed'}: ${up.fact}`
    : down ? `SIZE DOWN: ${tool} → ${saved} — the owner's words: "${down.words}"`
      : `SIZE SAVED: ${saved} — the size check's own answer; the printed steps carry it`);
  // 2026-12-19 (owner, 1.6.3 item 3): "the size and its one-line reason appear in the plan" (plan-stop.mjs prints it first).
  print(`PLAN SIZE: ${planSizeLine({ saved, why: signalReason(tool, r.signals), up, down })} (plan-stop.mjs show puts this line first in the plan)`);
  // 2026-12-09 (owner, sanad.quickUpTo): the plan's first line, and the quick lane the setting takes by itself. The owner's
  // own "go quick" words are never replaced; a quick lane the setting took ends when the task no longer fits it.
  const upTo = quickUpToOf(f.top);
  // Codex review of 1.6.5, finding 4: a big LOOK line keeps the review, as a sized risk does (savedLook).
  const adv = laneAdvice({ size: saved, risk: withLook(riskOf(r), rec), up, upTo });
  const quickFile = path.join(f.notesDir, prFile(QUICK_RECORD, pr)), had = readJson(quickFile);
  const ownWords = had && had.by !== 'setting' && String(had.words || '').trim();
  if (adv.auto && !ownWords) fs.writeFileSync(quickFile, JSON.stringify({ words: `sanad.quickUpTo = ${upTo.value}`, by: 'setting', size: saved, ...prOf, at: new Date().toISOString() }, null, 2) + '\n');
  else if (!adv.auto && had && had.by === 'setting') {
    fs.rmSync(quickFile, { force: true });
    print(`QUICK: off — the quick lane your setting took no longer fits this ${saved} task; the full lane, with the review, is back`);
  }
  // Review by Codex (2026-12-09): with the owner's own "go quick" words saved, the plan's first line says the lane those words
  // keep, and names what would keep the full lane, so the plan never says one lane while the steps run the other.
  if (ownWords) print(`LANE: the quick lane, by your own words "${ownWords}"${adv.lane === 'full' ? ` — without them this ${saved} task would keep the full lane (${adv.why}); your words win, as before` : ''} (the plan's first line)`);
  else if (adv.line) print(`${adv.line} (the plan's first line)`);
  return 0;
}

// "go quick" (2026-11-30, owner, light path A task 1): at the plan stop the owner may answer "go quick": the places
// search, the code and the tests with their proof, and no review. The owner's words are saved; ready and the PR text
// then start with the line that the change was not reviewed. Only the step printer and ready read it; no guard does.
/** True when the owner's words are a plain "go quick": they say go quick and hold no word that turns it around. */
export function isGoQuick(words) {
  const w = String(words || '');
  // 2026-12-09 (owner: "I still answer with one word"; review by Codex): the one word "quick" alone is a go quick too.
  if (/^\s*quick\s*[.!]?\s*$/i.test(w)) return true;
  if (!/\bgo\s+quick\b/i.test(w)) return false;
  // Review round 2 (H7): words that drop the review agree with go quick ("no need for reviews", "without review", "skip
  // the review"); any other words about a review ask for one ("but keep both reviews"): no go quick.
  const rest = w.replace(/\b(?:no need (?:for|of)|no|without|skip(?:ping)?)\s+(?:the\s+|any\s+|a\s+)?reviews?\b/gi, ' ');
  if (/\breview/i.test(rest)) return false;
  return !/\b(?:no|not|never|don'?t|doesn'?t|won'?t|isn'?t|without|nor|cancel|stop)\b|n't\b/i.test(rest);
}
// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
// for that task." `remote --words` saves that ask for this task, after two checks (second-pc.mjs recordAsk): the words ask
// for the second PC with no negation, and they are whole sentences of a message the owner typed (notes.mjs ownerSaid),
// from the message that started this task on. Exit 0 saved; 2 the words do not count; 3 no task or no second PC set.
async function saveRemote(o, print) {
  if (!remoteTools) { print('REMOTE: not saved — the remote tools (scripts/remote/second-pc.mjs) are missing; the work runs on this PC'); return 3; }
  const top = git(o.repo, ['rev-parse', '--show-toplevel']) || path.resolve(o.repo);
  const r = await remoteTools.recordAsk(top, { notes: o.notes ? path.resolve(o.notes) : undefined, words: o.words });
  print(r.line);
  return r.ok ? 0 : r.code;
}
// 2026-12-22 (owner, 1.6.5): a secret in the history is asked about once (scripts/remote/history-yes.mjs): `start` and `next` print
// the step, history-ask saves and prints the question, history-yes saves the owner's typed answer.
const historyTool = async () => { try { return await remoteTool('history-yes.mjs'); } catch (e) { sayFault(e); return null; } };
async function historyLines(top, notes) {
  const tool = top && notes ? await historyTool() : null;
  try { return tool ? await tool.historyStep(top, { notes }) : []; } catch (e) { sayFault(e); return []; }
}
async function historyCommand(o, print) {
  const top = git(o.repo, ['rev-parse', '--show-toplevel']), notes = o.notes ? path.resolve(o.notes) : top ? taskDir(top) : '';
  const tool = await historyTool();
  if (!tool || !top || !notes || !fs.existsSync(notes)) { print(`HISTORY: ${tool ? 'no task for this work folder — run sanad.mjs start first' : 'the remote tools are missing; the work runs on this PC'}`); return 3; }
  return o.cmd === 'history-ask' ? tool.historyAsk(top, { notes, print }) : tool.historyAnswer(top, { notes, words: o.words, print });
}
// 2026-12-13 (owner, CI answer): the owner's yes or no to CI_QUESTION, saved per repository and machine. It counts only
// as the owner's own typed whole message (notes.mjs ownerAnswered: the owner's newest typed message in this repository's session log,
// found by the repository, never a log a tool names), and only when that message is exactly yes, no, نعم or لا (case,
// the space around it and a final period aside). Then this command itself runs `git config --local sanad.suiteInCi`.
// Exit 0 saved; 2 the words do not count (ask once more); 3 not a repository, or the setting could not be written.
const CI_WORDS = { yes: 'yes', no: 'no', 'نعم': 'yes', 'لا': 'no' };
async function saveCiAnswer(o, print) {
  const top = git(o.repo, ['rev-parse', '--show-toplevel']);
  if (!top) { print(`CI ANSWER: not saved — ${o.repo} is not a git repository`); return 3; }
  const ask = `ask the owner once more: ${CI_QUESTION}`;
  const words = String(o.words || '');
  const value = CI_WORDS[words.trim().replace(/\.$/, '').trim().toLowerCase()];
  if (!value) { print(`CI ANSWER: not saved — "${words.replace(/\s+/g, ' ').trim().slice(0, 80)}" is not yes, no, نعم or لا as a whole message; ${ask}`); return 2; }
  await loadNotesTools();
  // 2026-12-13 (Codex re-check r4, PR 110 F1 and F2): only the owner's newest typed message, right after the assistant text
  // that asked CI_QUESTION, and only in one session (notes.mjs ownerAnswered). A dialog answer, a reply to another
  // question, or another session's reply is not saved: the suite then runs here, the safe side.
  let said = null;
  try { said = notesTool && typeof notesTool.ownerAnswered === 'function' ? notesTool.ownerAnswered(words.trim(), CI_QUESTION, top) : null; } catch { said = null; }
  if (said !== true) { print(`CI ANSWER: not saved — ${said === false ? `"${words.trim()}" is not the owner's whole newest typed message right after the CI question` : 'no session log of the owner\'s messages could be read'}; only the owner's own typed reply is saved; ${ask}`); return 2; }
  if (git(top, ['config', '--local', SUITE_IN_CI, value]) === null || suiteInCi(top).answer !== value) { print(`CI ANSWER: not saved — git config --local ${SUITE_IN_CI} ${value} failed`); return 3; }
  print(`CI ANSWER: saved — ${suiteInCi(top).line}`);
  return 0;
}
function saveQuick(f, o, print) {
  if (!f.notesDir) { print('SANAD: no task for this work tree — run start first'); return 3; }
  const words = String(o.words || '').replace(/\s+/g, ' ').trim();
  // Review of light path A (2026-12-01, hole 7): "No quick pass, keep both reviews" was saved as a go quick. Only words
  // that say "go quick" and hold no "no" or "not" are a go quick; anything else keeps the review.
  if (!isGoQuick(words)) { print('QUICK: not saved — --words needs the owner\'s own words at the plan stop that say "go quick", with no "no" or "not" in them; anything else keeps the review'); return 2; }
  const pr = f.splitTask ? f.splitTask.pr : null;
  if (pr === 0) { print(`QUICK: not saved — ${f.splitTask.why}`); return 2; }
  fs.writeFileSync(path.join(f.notesDir, prFile(QUICK_RECORD, pr)), JSON.stringify({ words, ...(pr > 0 ? { pr } : {}), branch: f.git.branch, ...(f.git.head ? { head: f.git.head } : {}), at: new Date().toISOString() }, null, 2) + '\n');
  print(`QUICK: saved — "${words}": no review steps; ready and the PR text start with NOT REVIEWED`);
  return 0;
}

/** The owner's engine setting (`git config sanad.engine`, any scope): { engine } when it is claude or codex, { bad } else. */
export function engineSetting(top) {
  const v = String(git(top, ['config', '--get', 'sanad.engine']) || '').trim().toLowerCase();
  if (!v) return {};
  return v === 'claude' || v === 'codex' ? { engine: v } : { bad: v };
}

/** The background line of the model probe (D4), or '' when the saved list is 30 days old or newer (or the test seam
 *  SANAD_ACCOUNT_MODELS gives the list). A file with no probe time (written by `models.mjs drop` alone) is due. */
export const MODELS_MAX_DAYS = 30;
export function modelsProbeLine(env = process.env, now = Date.now()) {
  if (String(env.SANAD_ACCOUNT_MODELS ?? '').trim()) return '';
  const file = modelsFile({ env });
  const at = Date.parse(String((readJson(file) || {}).at || ''));
  const age = Number.isFinite(at) ? (now - at) / 86400000 : Infinity;
  if (age <= MODELS_MAX_DAYS) return '';
  const why = Number.isFinite(age) ? `is ${Math.floor(age)} days old` : fs.existsSync(file) ? 'has no probe time' : 'is missing';
  return `BACKGROUND $ node ${q(`${GATE_DIR}/models.mjs`)} probe — the account's model list (${file.replace(/\\/g, '/')}) ${why}: start this probe in the background now; nothing waits on it`;
}

/**
 * A side's folder, full path (2026-11-30, owner, part D task 3; test 6 problem 2: `--cwd larkspur-frontend` was resolved
 * against the shell folder, another work tree, and every later step printed that folder). A relative folder is read
 * from the repository top; the folder must be the top or inside it.
 */
export function sideFolder(top, cwd) {
  const dir = path.resolve(top, cwd);
  // Review (2026-11-30): a link or junction inside the repository may lead to another checkout; the real folders count.
  // 2026-12-09 (owner; CI of PR #100 on the Windows runner): the folder may be written another way than git writes the top:
  // the runner's temp folder C:\Users\RUNNER~1\... is C:/Users/runneradmin/... for git, and a folder reached through a
  // link is its target for git. Only the real folders are compared (a folder not made yet: its nearest real parent), and
  // the side's folder is kept as the top's path plus its part inside the top.
  const real = (d) => { try { return fs.realpathSync.native(d); } catch { return path.resolve(d); } };
  const realUp = (d) => { let at = path.resolve(d); const rest = []; while (!fs.existsSync(at)) { const up = path.dirname(at); if (up === at) return path.resolve(d); rest.unshift(path.basename(at)); at = up; } return path.join(real(at), ...rest); };
  const inside = (a, b) => { const rel = path.relative(a, b); return !(rel.startsWith('..') || path.isAbsolute(rel)); };
  const rt = real(top), rd = realUp(dir);
  if (!inside(rt, rd)) throw new Error(`--cwd ${cwd} is outside the repository ${top}: give the side's folder inside it`);
  return path.join(path.resolve(top), path.relative(rt, rd));
}

/**
 * The fix files of a side, each repo-relative (2026-12-08, owner, last fix part 2, C3; test 11 problem 4: `--fix-files`
 * given from the frontend folder held the proof on "name the files of the fix first", then warned "files not in
 * --files"). A path found from the repository top is kept; one found only from the side's folder is stored from the top.
 * A file the fix will create (the walk's new helper src/when.mjs) is kept too: from the top when the side is the top,
 * when it lies in the side's folder, or when its folder exists from the top; else from the side's folder when its folder
 * exists there. Only a path with no folder either way is refused at once, with both paths tried.
 */
export function fixFilesOf(top, cwd, list) {
  const slash = (x) => x.replace(/\\/g, '/');
  const inside = (base, p) => { const rel = path.relative(base, p); return !(rel.startsWith('..') || path.isAbsolute(rel)); };
  const sub = cwd && path.relative(top, path.resolve(cwd)) ? path.resolve(cwd) : '';
  const out = [];
  for (const name of String(list || '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const fromTop = path.resolve(top, name);
    const fromSide = cwd ? path.resolve(cwd, name) : '';
    // 2026-12-09 (review by Codex, note 10): a folder, not a file of the same name (a root file `config` beside web/config).
    const dirOf = (p) => { try { return fs.statSync(path.dirname(p)).isDirectory(); } catch { return false; } };
    if (inside(top, fromTop) && fs.existsSync(fromTop)) out.push(slash(path.relative(top, fromTop)));
    else if (fromSide && inside(top, fromSide) && fs.existsSync(fromSide)) out.push(slash(path.relative(top, fromSide)));
    else if (inside(top, fromTop) && (!sub || inside(sub, fromTop) || dirOf(fromTop))) out.push(slash(path.relative(top, fromTop)));
    else if (fromSide && inside(top, fromSide) && dirOf(fromSide)) out.push(slash(path.relative(top, fromSide)));
    else throw new Error(`--fix-files ${name}: no such file, and its folder is found neither from the repository top (${slash(fromTop)})${fromSide ? ` nor from the side's folder (${slash(fromSide)})` : ''}: give each fix file's path from the repository top`);
  }
  return out;
}

/**
 * 2026-12-09 (owner, sanad-last-4 item 2; test 12 problem 4): the fix round changed AppLayout.tsx and PublicLayout.tsx,
 * which were not on the fix-file list named at start; the next proof built its old-code copy with the new layouts, so the
 * test of that fix could not fail there ("TEST NOT PROVEN"), and start had to run again by hand. The list now follows the
 * task: the round adds each product file the task changes after the review (git diff of the reviewed commit, and new
 * files), that also differs from the base, to the side whose folder holds it, before any proof of that round. Only a side
 * whose list was named at start grows; a test file, a Markdown file and a deleted file are never added. Which wins: this
 * rule wins over "start --fix-files names the list" (C2 of last fix part 2) for the files a fix round changes; start
 * still sets the list, and every file it named stays on it. Returns [{ side, added: [files] }] (nothing written: []).
 */
export function followFixFiles(top, notesDir, base) {
  if (!top || !notesDir) return [];
  const file = path.join(notesDir, 'task.json');
  const task = readJson(file);
  if (!task || !Array.isArray(task.sides) || !task.sides.some((s) => s && Array.isArray(s.fixFiles) && s.fixFiles.length)) return [];
  const pins = listOf(readJson(path.join(notesDir, 'review-pin.json')), 'pins').filter((x) => x && /^[0-9a-f]{40,64}$/.test(String(x.commit || '')));
  const reviewed = pins.filter((x) => x.kind !== 'recheck').pop();
  if (!reviewed) return [];
  const names = (args) => { try { return cp.execFileSync('git', args, { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean); } catch { return null; } };
  const since = names(['diff', '--name-only', '--no-renames', '-z', reviewed.commit, '--']);
  const fromBase = base ? names(['diff', '--name-only', '--no-renames', '-z', base, '--']) : null;
  const fresh = names(['ls-files', '-z', '--others', '--exclude-standard']);
  if (!since || !fromBase || !fresh) return [];
  const differs = new Set([...fromBase, ...fresh]);
  const notesRel = path.relative(top, notesDir).replace(/\\/g, '/');
  const changed = [...new Set([...since, ...fresh])].filter((f) => differs.has(f) && !TEST_FILE.test(f) && !/\.md$/i.test(f)
    && !(notesRel && !notesRel.startsWith('..') && (f === notesRel || f.startsWith(notesRel + '/'))) && fs.existsSync(path.join(top, f)));
  const relOf = (s) => { const r = s && s.cwd ? path.relative(top, path.resolve(top, String(s.cwd))).replace(/\\/g, '/') : ''; return r === '.' ? '' : r; };
  const out = [];
  for (const f of changed) {
    const named = task.sides.filter((s) => s && Array.isArray(s.fixFiles) && s.fixFiles.length && !relOf(s).startsWith('..'));
    const owners = named.filter((s) => !relOf(s) || f.startsWith(relOf(s) + '/'));
    // Review by Codex (2026-12-09, note 3): a file outside every side's folder (shared/roles.ts beside web/) can hold the
    // fix of any side, so every side whose list was named takes it (fix files are paths from the top, fixFilesOf).
    const takers = owners.length ? [owners.sort((a, b) => relOf(b).length - relOf(a).length)[0]] : named;
    for (const side of takers) {
      if (side.fixFiles.includes(f)) continue;
      side.fixFiles.push(f);
      const row = out.find((x) => x.side === side.name) || (out.push({ side: side.name, added: [] }), out[out.length - 1]);
      row.added.push(f);
    }
  }
  if (out.length) { const temp = `${file}.${process.pid}.tmp`; fs.writeFileSync(temp, JSON.stringify(task, null, 2)); fs.renameSync(temp, file); }
  return out;
}

/**
 * Where the notes folder lies in a work tree that does not ignore it: { top, folder } (folder: its path from that top, ''
 * for the top itself), or null (outside every work tree, ignored there, or git cannot answer). 2026-12-13 (Codex re-check
 * r2, PR 109 F1): the check-lock guard (ownerRecordFile) protects every second-pc.json but a repository's own file that git
 * does not ignore, its fixture. A notes folder in such a place left the owner's ask for the second PC writable by any
 * tool, so start refuses it: the guard's rule and the notes folder agree. The same question as the guard's, asked from
 * the nearest folder that exists (the notes folder may not be made yet).
 */
export function unignoredNotes(notes) {
  const want = path.resolve(notes);
  let dir = want;
  while (!fs.existsSync(dir)) { const up = path.dirname(dir); if (up === dir) return null; dir = up; }
  if (git(dir, ['rev-parse', '--is-inside-work-tree']) !== 'true') return null;
  const below = path.relative(dir, want);
  try { cp.execFileSync('git', ['check-ignore', '-q', '--', path.join(below, 'second-pc.json')], { cwd: dir, windowsHide: true, stdio: 'ignore', timeout: 10000 }); return null; }
  catch (e) { if (!e || e.status !== 1) return null; }
  const folder = ((git(dir, ['rev-parse', '--show-prefix']) || '') + below.replace(/\\/g, '/')).replace(/\/+$/, '');
  const top = git(dir, ['rev-parse', '--show-toplevel']) || dir;
  // A linked work tree's .git is a file: its exclude file lives in the shared git folder.
  const exclude = git(top, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']) || path.join(top, '.git', 'info', 'exclude');
  return { top, folder, exclude };
}

// ---- 2026-12-15 (owner, 1.5.0 item 23): the git identity, at the start of the task ----------------------------------
// "Check the git identity at the start of the task and ask then. Never set it without the owner." CLAUDE.md: commit with
// the developer's own git identity; never change it; when none is set, stop and ask. Until now a missing identity was
// found only at the commit. `start` reads user.name and user.email as git resolves them in the repository (any scope:
// local, global, system, include), and only reads: nothing here runs `git config` with a value. Missing → one IDENTITY
// line for the plan stop, which asks the owner to set it; set → the identity, once. The fact goes to <notes>/identity.json
// so `next` can say it again until it is set (identityNextLine: it reads git again, so a set identity ends the line).
export const IDENTITY_RECORD = 'identity.json';
/** { name, email, missing: ['user.name'|'user.email', …] } as git resolves them in `top`. Reads only. */
export function identityCheck(top) {
  const name = String(git(top, ['config', '--get', 'user.name']) || '').trim();
  const email = String(git(top, ['config', '--get', 'user.email']) || '').trim();
  return { name, email, missing: [...(name ? [] : ['user.name']), ...(email ? [] : ['user.email'])] };
}
/** The IDENTITY line for an identityCheck answer. */
export function identityLine(id) {
  if (!id.missing.length) return `IDENTITY: ${id.name} <${id.email}>`;
  const how = id.missing.map((k) => `\`git config ${k} "<${k === 'user.name' ? 'name' : 'email'}>"\``).join(' and ');
  return `IDENTITY: no git ${id.missing.join('/')} is set for this repository — ask the owner to set it now (${how}); Sanad never sets it`;
}
function writeIdentityRecord(notes, id) {
  const file = path.join(notes, IDENTITY_RECORD);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ version: 1, checkedAt: new Date().toISOString(), set: !id.missing.length, missing: id.missing }, null, 2) + '\n');
  fs.renameSync(temp, file);
}
/** For `next`: the IDENTITY line while start recorded a missing identity and git still has none; '' otherwise. */
export function identityNextLine(top, notes) {
  const rec = notes ? readJson(path.join(notes, IDENTITY_RECORD)) : null;
  if (!rec || rec.set !== false) return '';
  const now = identityCheck(top);
  return now.missing.length ? identityLine(now) : '';
}

// 2026-12-21 (owner, 1.6.5 item 13): "the first `sanad.mjs start` writes empty skeletons, with the exact headings, of every
// notes file whose form a tool checks …, never over an existing file". In a real task the promises file was refused for its
// first line and fixed by hand. Each skeleton is built from its checker's own constants (plan-stop.mjs SECTIONS, steps.mjs
// PLAN_HEADINGS, promises.mjs and rests-on.mjs HEADING, before-now.mjs's two labels), so a skeleton and its check cannot
// drift. Headings only: a skeleton passes no check by itself (each check still asks for its lines), so it changes no step.
// Left out on purpose: design.md (any text there counts as the written design), behaviours.md (optional, and its check reads
// no heading), and the files the tools write themselves (lines.md, ticket.md, check.md, places.md, siblings.md, pr-body.md).
export const FORM_SKELETONS = Object.freeze([
  [FULL_PLAN_FILE, PLAN_HEADINGS.map((h) => `## ${h}\n`).join('\n')],
  [SHORT_FILE, SHORT_SECTIONS.map((h) => `## ${h}\n`).join('\n')],
  [RESTS_ON_FILE, `${RESTS_ON_HEADING}\n`],
  [PROMISES_FILE, `${PROMISES_HEADING}\n`],
  // 2026-12-21 (Codex review of 1.6.5, C12): with the table's head and the line under it (before-now.mjs TABLE_HEAD and
  // TABLE_RULE), and no behaviour row: the check still refuses it until one row is written.
  [BEFORE_NOW_FILE, `${TABLE_HEAD}\n${TABLE_RULE}\n\n${FILES_LABEL}\n\n${OUTSIDE_LABEL}\n`],
]);
/**
 * Writes each skeleton that is not in `notes` yet (never over a file that is there, even an empty one); the names written.
 * 2026-12-21 (Codex review of 1.6.5, C11): a file this very call made and could not fill (a full disk) is taken away again:
 * left empty, the next start would keep it as the planner's own.
 */
export function writeSkeletons(notes) {
  const written = [];
  for (const [name, text] of FORM_SKELETONS) {
    const file = path.join(notes, name);
    let fd;
    try { fd = fs.openSync(file, 'wx'); }
    catch (error) { if (error && error.code === 'EEXIST') continue; throw error; }
    let failed = null;
    try { fs.writeFileSync(fd, text); } catch (error) { failed = error; }
    try { fs.closeSync(fd); } catch (error) { failed ||= error; }
    if (failed) { fs.rmSync(file, { force: true }); throw failed; }
    written.push(name);
  }
  return written;
}

// 2026-12-09 (owner): "Say in one line at the start of a task or install which mode is in use" (cores.mjs).
// 2026-12-11 (owner, PR 1 item 3): two PCs only when the owner asked for the second PC in this task; a saved host alone
// is said, and the task runs on this PC.
function modeOf(top, notes, known = null) {   // known: what readySecondPc just answered
  let pc = known || { on: false, host: '' };
  if (!known) try { pc = secondPcOf(top, notes); } catch { /* no second PC */ }
  // 2026-12-20 (owner, 1.6.4 item 6): the second PC is on by default for a task; the owner's "not on pc2" turns it off.
  return pc.on ? modeLine(coreLimit({ cwd: top, host: pc.host })) + (pc.by === 'default' ? `; by default (the owner can say "not on ${pc.host}" for this task; if it does not answer, the work runs here and one line says so)` : '')
    : pc.why === 'owner-off' ? `MODE: one PC — the owner said not on ${pc.host} for this task` + '; ' + modeLine(coreLimit({ cwd: top })).replace(/^MODE: one PC — /, '')
      : pc.host ? `MODE: one PC — ${pc.host} is saved; ${pc.reason || 'the owner did not ask for it in this task'}` : modeLine(coreLimit({ cwd: top }));
}

function start(o) {
  if (!o.notes) throw new Error('start needs --notes <dir>');
  const top = git(o.repo, ['rev-parse', '--show-toplevel']);
  if (!top) throw new Error('--repo is not a git repository: ' + o.repo);
  const notes = path.resolve(o.notes);
  const open = unignoredNotes(notes);
  if (open) {
    throw new Error(`start refused — the notes folder ${notes.replace(/\\/g, '/')} is inside the work tree ${String(open.top).replace(/\\/g, '/')} and git does not ignore it there, so a tool could write the owner's records in it (second-pc.json). Use a notes folder outside the repository${open.folder ? `, or have git ignore it first (add "/${open.folder}/" to ${String(open.exclude).replace(/\\/g, '/')} or .gitignore)` : ''}`);
  }
  fs.mkdirSync(notes, { recursive: true });
  const file = path.join(notes, 'task.json');
  const old = readJson(file) || {};
  const task = { version: 1, ...old, repo: top, top: canonical(top), sides: Array.isArray(old.sides) ? old.sides : [], base: o.base || old.base || '', branch: git(top, ['rev-parse', '--abbrev-ref', 'HEAD']) || '', startedAt: old.startedAt || new Date().toISOString() };
  for (const [key, from] of [['engine', 'engine'], ['ticket', 'ticket'], ['suite', 'suite'], ['suiteCi', 'suiteCi'], ['receipts', 'receipts']]) if (o[from]) task[key] = key === 'ticket' || key === 'receipts' ? path.resolve(o[from]) : o[from];
  // 2026-12-22 (1.6.5): a damaged task.json of this very task is kept aside and written new (notes-dir.mjs writeTask,
  // onKept), as on a first start; the task's own engine.txt still says its engine, so the owner is not asked again.
  const damaged = fs.existsSync(file) && !readJson(file);
  const engineWas = damaged ? readText(path.join(notes, 'engine.txt')).trim() : '';
  if (!task.engine && ['claude', 'codex'].includes(engineWas)) task.engine = engineWas;
  // 2026-11-29 (owner, task 1): the engine comes from the owner's setting; it is asked only when none is set.
  const setting = engineSetting(top);
  if (!task.engine && setting.engine) task.engine = setting.engine;
  // 2026-12-12 (owner, PR 3 item 1, D3): with no Codex on this machine (models.mjs codexHere: `codex` on PATH and its home
  // folder) and no sanad.engine, the engine is Claude and nobody is asked: the other seat is the second reviewer (D2).
  const noCodex = !task.engine && !setting.engine && !setting.bad && !codexHere(process.env);
  if (noCodex) task.engine = 'claude';
  let sideGiven = {};   // what this start's own flags say of its side (onOwned below)
  if (o.side) {
    // 2026-12-08 (owner, last fix part 2, C2; test 11 problem 2): running start again keeps what is already written. A
    // side named again keeps its folder, its test command, its server mark and its fix files; only the flags given change.
    const was = task.sides.find((s) => s && s.name === o.side) || null;
    const testCommand = o.sideCommand.length ? o.sideCommand : (was && Array.isArray(was.testCommand) ? was.testCommand : []);
    if (!testCommand.length) throw new Error('--side needs its test command after --');
    const cwd = o.cwd ? sideFolder(top, o.cwd) : (was && was.cwd) || '';
    // C3: the test command is saved as given (its test files may not be written yet); the fix files are stored
    // repo-relative, read from the repository top or else from the side's folder.
    const fixFiles = o.fixFiles ? fixFilesOf(top, cwd, o.fixFiles) : (was && Array.isArray(was.fixFiles) ? was.fixFiles : []);
    const side = { name: o.side, cwd, testCommand, server: Boolean(o.server) || Boolean(was && was.server), fixFiles };
    task.sides = [...task.sides.filter((s) => s && s.name !== side.name), side];
    sideGiven = { ...(o.sideCommand.length ? { testCommand } : {}), ...(o.cwd ? { cwd } : {}), ...(o.server ? { server: true } : {}), ...(o.fixFiles ? { fixFiles } : {}) };
  }
  // 2026-11-30 (owner, part D task 2): every task starts from the project record (project.mjs learn, once per
  // repository); its lines are printed below. Review (2026-11-30, both reviewers): the record's sides are printed as
  // ready start lines, never copied into the task: a page-only fix needs no server proof, and a side's proof runs the
  // changed test files, not the whole suite.
  const project = readProject(top);
  // 1.6.5 item 13: the forms the checks read, with their headings, on the task's first start (a file there is kept).
  // 2026-12-21 (Codex review of 1.6.5, C11): written before task.json saves startedAt. A start whose form writes failed half
  // way is then still a first start, and the next one writes the missing forms; once startedAt is saved every form was
  // written, so a form that is missing later was taken away on purpose and stays away.
  // 2026-12-22 (review of 1.6.5: a start refused for a damaged task.json left five forms behind; of two starts at once, one
  // saved startedAt while the other's failed form was taken away, so no later start brought it back): the forms are written
  // under the lock of task.json (notes-dir.mjs writeTask, onOwned), once the folder is known to be this task's, and the
  // record there at that moment says whether this is the first start.
  let forms = [], first = true, kept = '';
  // 2026-12-22 (the same review: of two starts at once, the last one saved took the other's side, engine or ticket away):
  // what another start saved since this one read the record (`old`) stays, unless a flag of this start gives it.
  const given = new Set(['version', 'repo', 'top', 'branch', 'startedAt', 'sides', ...['base', 'engine', 'ticket', 'suite', 'suiteCi', 'receipts'].filter((k) => o[k])]);
  const onOwned = (before) => {
    const saved = before || {}, keep = {};
    first = !saved.startedAt;
    // 2026-12-22 (review of 1.6.5): a damaged or lost task.json never loses the owner's "not on the second PC"; before the save, so
    // a start that is stopped here still finds it.
    if (first && remoteTools) remoteTools.keepOff(notes, task.startedAt);
    if (first) forms = writeSkeletons(notes);
    else keep.startedAt = saved.startedAt;
    for (const key of Object.keys(saved)) if (!given.has(key) && JSON.stringify(saved[key]) !== JSON.stringify(old[key])) keep[key] = saved[key];
    // 2026-12-22 (third read of 1.6.5): of two starts of one side, the last one wrote the whole side as it had read it, and the
    // other's --server was gone. Under the lock the side saved now stays, and only what this start's flags give changes it.
    if (Array.isArray(saved.sides)) {
      const there = saved.sides.find((s) => s && s.name === o.side);
      keep.sides = [...saved.sides.filter((s) => s && s.name !== o.side), ...task.sides.filter((s) => s && s.name === o.side).map((s) => ({ ...s, ...there, ...sideGiven }))];
    }
    Object.assign(task, keep);
    return keep;
  };
  // A timer saved here that another task holds is not this one's (a copied timer-dir.txt): this start makes its own.
  const timerWas = timerOf(notes);
  if (notesDir?.writeTask) { const { top: _top, version: _version, ...mine } = task; notesDir.writeTask(notes, mine, { onKept: (name) => { kept = name; }, onOwned }); }
  else {
    onOwned(old);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(task, null, 2));
    fs.renameSync(temp, file);
  }
  if (task.engine && !fs.existsSync(path.join(notes, 'engine.txt'))) fs.writeFileSync(path.join(notes, 'engine.txt'), task.engine + '\n');
  // 2026-12-12 (Codex review PR 111 F2): the family that writes this task's code is saved now (models.mjs taskWriter,
  // <notes>/writer.json), before the background probe printed below can change the account's list: the second reviewer
  // is then chosen against the real writer for the whole task. The first save wins; one that cannot be written is tried
  // again when the plan names the second reviewer (review-brief.mjs otherSeat).
  try { taskWriter(notes); } catch { /* secondReviewer saves it at the plan */ }
  if (timerWas.other || (first && !(kept && fs.existsSync(path.join(notes, TIMER_FILE))))) {   // a damaged record: the task's own timer goes on
    const timer = requestStart(new Date(), { repo: top, notes, unlessFresh: true });
    // 2026-11-30 (light path A task 3, review): the timer folder is kept with the task, so a later session still finds it.
    if (timer && timer.dir && (timerWas.other || !fs.existsSync(path.join(notes, TIMER_FILE)))) fs.writeFileSync(path.join(notes, TIMER_FILE), timer.dir + '\n');
  }
  try { bindTimer(notes); } catch { /* the timer is a help: start goes on */ }
  setTaskDir(top, notes);   // after the timer: a timer of an older version is known to be another task's by this pointer
  // 2026-11-20 (timed task: the author named ticket-text.md, breaks-page.json, proof-page.log; later steps asked for ticket.md,
  // breaks.json, proof-tests.log, and files were copied by hand): the file names of the task folder, printed once.
  const shown = notes.replace(/\\/g, '/');
  const logs = (task.sides.length ? task.sides.map((s) => s.name) : ['tests']).map((s) => `proof-${s}.log`).join(', ');
  const engineLine = o.engine ? `ENGINE: ${o.engine} — given to start` : setting.engine ? `ENGINE: ${setting.engine} — from the owner's setting sanad.engine; not asked`
    : setting.bad ? `ENGINE: not set — sanad.engine is "${setting.bad}", not claude or codex: ask the owner "Which engine for this task?", then start again with --engine <claude|codex>`
      : noCodex ? 'ENGINE: claude — Codex is not on this machine; not asked'
        : task.engine ? `ENGINE: ${task.engine} — saved for this task` : 'ENGINE: not set — ask the owner "Which engine for this task?", then start again with --engine <claude|codex>';
  // 2026-12-12 (owner, PR 3 item 2, D4): the account's model list (models.mjs) is read again when it is missing or older
  // than 30 days; the probe asks claude once per family, so it runs in the background and nothing waits on it. The test
  // seam SANAD_ACCOUNT_MODELS stands for a known list.
  const probe = modelsProbeLine(process.env);
  const mode = modeOf(top, notes);
  // 2026-12-15 (owner, 1.5.0 item 23): "Check the git identity at the start of the task and ask then. Never set it without
  // the owner." Read only (git config, any scope); the fact is kept in the notes folder for `next` (identityNextLine).
  const identity = identityCheck(top);
  try { writeIdentityRecord(notes, identity); } catch { /* the line below still says it */ }
  // 2026-12-15 (owner, 1.5.0 item 45): the setup facts saved once per repository (project-facts.mjs, in the state folder),
  // reused when their source files did not change and learned again when they did; this task's use goes to
  // <notes>/project-facts.json for its TASK REPORT line. A fact only informs the work: no check is skipped for it.
  let facts = [];
  try { facts = factsAtStart({ top, notes }).lines; } catch (e) { facts = [`FACTS: not read (${String(e && e.message).split('\n')[0]}); the task goes on`]; }
  // 2026-12-21 (owner, 1.6.5 item 13; a real task: start was given --ticket <notes>/ticket-src.md, this line said
  // ticket-text.md, the session renamed its file to match, and the next start waited for ticket-src.md): the ticket file is
  // the one the task reads (task.json's ticket, else ticket-text.md), named as the later steps name it.
  const ticketFile = task.ticket ? (sameFolder(path.dirname(task.ticket), notes) ? path.basename(task.ticket) : String(task.ticket).replace(/\\/g, '/')) : 'ticket-text.md';
  return [`START: task notes ${shown} for ${top} (base ${task.base || 'the integration branch'})`,
    ...(kept ? [`RECORD: this task's task.json could not be read; it is kept as ${kept} and a new one is written. What it held is not carried over: name again, with start, the base (--base) and the ticket file (--ticket) when you gave them, and each side (--side <name> --fix-files <a,b> -- <test command>); every other file of the folder is as it was`] : []), engineLine, ...(probe ? [probe] : []), mode, identityLine(identity),
    `FILES in ${shown}: ${ticketFile} (the ticket's words you save${task.ticket ? '; the task reads this file, given with --ticket' : ''}) · ticket.md (made by lines.mjs) · lines.md · check.md · places.md · siblings-report.md · siblings.md · breaks.json (one file, all sides) · proof logs: ${logs} (one per side) — use these names, the later steps read them`,
    ...(forms.length ? [`FORMS in ${shown}: ${forms.join(' · ')} — written empty, with the headings their checks read; fill each under its headings and keep the headings as written`] : []),
    ...projectLines(project, GATE_DIR, { notes }), ...facts];
}

// 2026-12-07 (owner, bench 10 problem 9): the round leaves its own record when it ends (run-record.mjs startRoundRecord):
// the tree at its start and end, and the checked record lines it printed as they are, so a round whose output went to a
// file still shows the gate what it ran. `run`: the round itself (tests hand in a stand-in).
export async function roundWithRecord(o, print, run = null) {
  const top = git(o.repo || '.', ['rev-parse', '--show-toplevel']) || path.resolve(o.repo || '.');
  // 2026-12-09 (owner, sanad-last-4 item 1; test 12 problem 5): a round call the session log shows in a form the push
  // guard does not credit (its output sent to a file or a filter, other commands after it) is refused before anything
  // runs, with the one form to use, so its suite and pre-review are never run twice (run-record.mjs ownRoundCall).
  const misuse = await roundMisuse(top, o);
  if (misuse.length) { for (const l of misuse) print(l); return 2; }
  const finish = startRoundRecord({ argv: ['round', ...(o.repo ? ['--repo', o.repo] : []), ...(o.notes ? ['--notes', o.notes] : [])], top, tree: () => workTree(top) });
  const held = [];
  const say = (l) => { if (HELD_LINE.test(String(l))) held.push(String(l)); print(l); };
  // 2026-12-09 (owner: "One PC is the default and must stay usable"): the round's checks and tests run under the core
  // limit (cores.mjs), set once on the round itself; every step inherits it. With another PC set, nothing changes here
  // (a step that falls back to this PC holds itself: pre-review, red-proof).
  // 2026-12-11 (PR 1 item 3): "another PC set" means the owner asked for it in this task (second-pc.mjs).
  let pc = { on: false, host: '' };
  try { pc = secondPcOf(top, o.notes ? path.resolve(o.notes) : undefined); } catch { /* no second PC */ }
  const cores = heldLine((o.hold || holdToLimit)({ cwd: top, host: pc.on ? pc.host : '' }), 'the round');
  if (cores) print(cores);
  let code = 3;
  try { code = run ? await run(say) :await (await import('./run-steps.mjs')).runCommand('round', { repo: o.repo, notes: o.notes, sanad: SELF }, say); }
  finally { finish(code, held); }
  return code;
}

// The refusal lines of a round started in a form the push guard does not credit, or [] (no session log, no such call, or
// the plain form). o.sessionLog and o.installedDir: tests hand in their own log and installed folder.
async function roundMisuse(top, o) {
  let file = o.sessionLog || '';
  if (!file) { try { file = (await import('./note-check.mjs')).transcriptCandidates(top)[0] || ''; } catch { file = ''; } }
  const call = file ? ownRoundCall(file, top) : null;
  if (!call) return [];
  const { roundFormWhy } = await import('./trusted.mjs');
  const why = roundFormWhy(call.command, o.installedDir ? { installedDir: o.installedDir } : {});
  if (!why) return [];
  const form = `node ${q(`${o.installedDir ? String(o.installedDir).replace(/\\/g, '/') : GATE_DIR}/sanad.mjs`)} round${o.repo ? ` --repo ${q(String(o.repo).replace(/\\/g, '/'))}` : ''}${o.notes ? ` --notes ${q(String(o.notes).replace(/\\/g, '/'))}` : ''}`;
  // Review by Codex (2026-12-09, note 1): a copy the push guard never credits (a checkout, not the installed folder) would
  // print this same form again: nothing is refused then, and the round runs as before.
  if (roundFormWhy(form, o.installedDir ? { installedDir: o.installedDir } : {})) return [];
  return [`ROUND REFUSED: nothing ran — ${why}. The push guard reads a round's test receipts only in the call's own output, so the gate would not count this round's suite and checks, and they would run a second time.`,
    `ROUND FORM: start it again with nothing before or after it (as a background shell job is fine; read its output when it ends): ${form}`];
}

// ---- 2026-12-15 (owner, 1.5.0 item 28): push-check ----------------------------------------------------------------
// "Today one push took three questions. Sanad asked "push?", I said yes, then the guard blocked the push because two
// leftover review notes needed an independent check, and it asked me again. Rule: every check the push needs runs before
// the owner is asked. The owner is asked once, with everything already checked."
//   node sanad.mjs push-check [--repo <repo>] [--base <integration branch>] [--remote <name>] [--session-log <file.jsonl>]
// It runs the push guard itself (hooks/policy-guard.js, the program the host runs before every command) on the very push
// it prints, with the guard's dry-run marker: the same code decides, so the dry run and the guard can never disagree. The
// marker only keeps the guard from writing its review record and adds every check refusal to its answer (item 35: each
// check, its state and the one command that produces it). With --base, the draft PR command is judged too; before the
// push its one expected refusal (the branch is not on the remote yet) is left out, since the push makes it.
// Prints either PUSH_READY and the exact commands, or one line per missing check with its command. It changes nothing.
// Exit 0: ready. 1: not ready. 2: usage (no repository, no branch). 3: the guard could not answer.
// `guard`: tests hand in their own runner of the guard; the default runs the real one.
export const PUSH_READY = 'PUSH CHECK: ready — ask the owner once';
const POLICY_GUARD = path.resolve(GATE_DIR, '..', '..', '..', 'hooks', 'policy-guard.js');
export function askPushGuard({ command, cwd, transcriptPath, guardFile = POLICY_GUARD, timeoutMs = 60000 }) {
  const input = { hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd, transcript_path: transcriptPath || '', session_id: transcriptPath ? path.basename(transcriptPath, '.jsonl') : '', tool_input: { command }, sanad_push_check: true };
  const r = cp.spawnSync(process.execPath, [guardFile], { cwd, input: JSON.stringify(input), encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  const none = { checks: [], denied: [], asked: [] };
  if (r.error || r.status !== 0) return { decision: 'error', reason: `the push guard could not finish (${r.error ? r.error.code || r.error.message : `exit ${r.status}`})`, ...none };
  const out = String(r.stdout || '').trim();
  if (!out) return { decision: 'allow', reason: '', ...none };
  try {
    const o = JSON.parse(out), h = o.hookSpecificOutput || {}, d = o.sanad_push_check || {};
    const list = (x) => (Array.isArray(x) ? x : []);
    return { decision: h.permissionDecision === 'ask' ? 'ask' : h.permissionDecision === 'deny' ? 'deny' : 'error', reason: String(h.permissionDecisionReason || ''), checks: list(d.checks), denied: list(d.denied).map(String), asked: list(d.asked).map(String) };
  } catch { return { decision: 'error', reason: 'the push guard gave an answer that cannot be read', ...none }; }
}
// ---- 2026-12-15 (owner, 1.5.0 item 50): the handed push pushes one commit ------------------------------------------
// "When Sanad hands the owner a push command instead of pushing itself, it first makes the PR's commits one commit as
// the "one commit per PR" rule says, so the command it hands over pushes a single commit."
// push-check is where the push command is handed over, so it makes the one commit first, before it asks the guard.
// 2026-12-16 (owner, PR 113 round 3: "fold only in the plain certain case, else no fold, with one line saying why"):
//  - HEAD names the branch, at the commit pushCheck read (one git call, headNow); the branch is no production or
//    integration branch (policy-guard.js isProd/isIntegration, and the branch git config sanad.integration names);
//  - the work tree is clean;
//  - the push remote is origin, with exactly one push URL (`git remote get-url --all --push origin`);
//  - every remote answers `git ls-remote --heads`; no remote but origin has the branch; when origin has it, only the
//    commits above origin's tip are folded (that tip must be in HEAD's history), so nothing pushed is ever rewritten;
//  - else the base is the merge base with origin/<the integration branch integration.mjs resolves, as the push guard
//    does>, never a task pointer;
//  - no merge commit in the range, and the push guard already says ready on the commit (`ready`);
//  - the new commit has the old tip's exact tree, the base as its only parent and the message of the oldest commit; the
//    branch moves with `git update-ref refs/heads/<branch> <new> <old>` (a branch that moved fails it: nothing changes),
//    and the old tip is kept under refs/sanad/before-one-commit/<branch>, with the command that puts it back.
// It never pushes and never runs a git hook of the project. Returns { made, id (the new commit when made), lines }.
const PROD_BRANCH = /^(main|master|prod|production|release(\/.+)?)$/i;   // policy-guard.js PROD_BRANCH, as it is there
const INTEGRATION_BRANCH = /^(staging|develop|dev)$/i;                   // policy-guard.js INTEGRATION_BRANCH
// 2026-12-16 (owner audit, item 28): the owner's block is only the push and the PR. A push of an id sets no upstream, so
// Sanad sets it itself. 2026-12-17 (Codex review PR 113, round 4): it is set when push-check hands the push over, to the
// push's own remote (<remote>/<branch>, replacing any other upstream, e.g. the integration branch ship's checkout tracks):
// the push itself then moves that tracking ref to the pushed commit, so the PR command runs right after it, with no Sanad
// step between. No other step sets an upstream (a branch Sanad handed no push for is never touched).
function upstreamAtHandover(top, branch, remote) {
  return git(top, ['config', `branch.${branch}.remote`, remote]) !== null && git(top, ['config', `branch.${branch}.merge`, `refs/heads/${branch}`]) !== null
    ? `UPSTREAM: set — ${branch} tracks ${remote}/${branch}; the push below lands there, so the PR command runs right after it`
    : `PUSH CHECK: the upstream could not be set (git config branch.${branch}.remote and .merge): after the push, set it as the PR guard names it`;
}
/** HEAD's commit id and the branch HEAD names ('' when detached), from one git call; null when not read. */
function headNow(top) {
  const [id, ref] = (git(top, ['rev-parse', 'HEAD^{commit}', '--symbolic-full-name', 'HEAD']) || '').split(/\r?\n/);
  return /^[0-9a-f]{40,64}$/.test(id || '') ? { id, branch: /^refs\/heads\/./.test(ref || '') ? ref.slice(11) : '' } : null;
}
// 2026-12-21 (Codex review of 1.6.5, B2): only commits that are certainly this task's own are folded. A task started on
// another feature branch folded that branch's commits too, as the base here is the integration branch. So two more refusals,
// for push-check and pre-review alike; they only refuse, the base above never comes from a task pointer:
//  - the base the task saved (task.json, start --base; the task of `notes` and the one of this work tree) must leave the
//    branch at the same commit, and a task that cannot be read folds nothing;
//  - no other branch, here or on a remote, holds a commit of the range (also a task that saved no base).
function savedBaseWhy(top, notes, id, start, from) {
  try {
    for (const dir of new Set([notes, notesDir.taskDirOf(top)].filter(Boolean))) {
      const task = notesDir.readTask(dir), saved = task && typeof task.base === 'string' ? task.base.trim() : '';
      if (saved && git(top, ['merge-base', saved, id]) !== start) return `the task's saved base ${saved} (task.json) is not where this branch leaves ${from}, so the one commit's base is not certain`;
    }
    return '';
  } catch (e) { return `the task's saved base cannot be read (${String(e && e.message).split('\n')[0]}), so the one commit's base is not certain`; }
}
/** The other branches, here and on the remotes, that hold `commit`: their ref names; null when git does not answer. */
function otherBranchesWith(top, branch, commit) {
  const refs = git(top, ['for-each-ref', '--format=%(refname)', '--contains', commit, 'refs/heads', 'refs/remotes']);
  if (refs === null) return null;
  const own = new Set([`refs/heads/${branch}`, ...(git(top, ['remote']) || 'origin').split(/\r?\n/).filter(Boolean).map((r) => `refs/remotes/${r}/${branch}`)]);
  return refs.split(/\r?\n/).filter((r) => r && !own.has(r));
}
// 2026-12-21 (owner, 1.6.5 item 5): "pre-review makes the one commit itself with the function push-check uses (same tree,
// first message)". `by` names the tool that asks ('push-check' or 'pre-review'): it sets the label of every line and the
// tool to run again; every guard above stays the same for both. pre-review runs before any review, so it passes its own
// `ready` (the push guard is asked again, on the one commit, by push-check before any push).
export function makeOneCommit(top, { branch, remote = 'origin', head = '', ready = null, by = 'push-check', notes = '' } = {}) {
  const label = by === 'pre-review' ? 'PRE-REVIEW' : 'PUSH CHECK';
  const said = (why) => ({ made: false, id: '', lines: [`${label}: one commit — left as it is: ${why.replace(/push-check again/g, `${by} again`)}`] });
  const now = headNow(top);
  const id = head || (now ? now.id : '');
  if (!/^[0-9a-f]{40,64}$/.test(id) || !branch) return said('no commit on a branch to read');
  if (!now || now.branch !== branch || now.id !== id) return said(`HEAD is not ${branch} at ${id.slice(0, 10)}`);
  const tree = git(top, ['rev-parse', '--verify', '--quiet', `${id}^{tree}`]);
  if (!tree) return said('the tree of the commit cannot be read');
  const named = git(top, ['config', '--get', 'sanad.integration']) || '';
  if (PROD_BRANCH.test(branch) || INTEGRATION_BRANCH.test(branch) || (named && branch.toLowerCase() === named.toLowerCase())) return said(`${branch} is a production or integration branch: its commits are never rewritten`);
  // The base: the integration branch the push guard itself resolves (integration.mjs integrationOf: the saved branch when
  // origin has it, else the first of staging, develop, dev on origin), never a task pointer.
  const integ = integrationOf(top).branch;
  if (!integ) return said('no integration branch is saved (git config sanad.integration) or found on origin: the base of the one commit is not certain');
  const baseRef = git(top, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${integ}^{commit}`]);
  let start = baseRef ? git(top, ['merge-base', baseRef, id]) : '';
  if (!start) return said(`no merge base with origin/${integ} here`);
  let from = `the merge base with origin/${integ}`;
  const since = () => (git(top, ['rev-list', '--reverse', `${start}..${id}`]) || '').split(/\r?\n/).filter(Boolean);
  if (since().length < 2) return { made: false, id: '', lines: [] };
  const savedWhy = savedBaseWhy(top, notes, id, start, `origin/${integ}`);
  if (savedWhy) return said(savedWhy);
  if (remote !== 'origin') return said(`the push remote is ${remote}, not origin`);
  const urls = (git(top, ['remote', 'get-url', '--all', '--push', 'origin']) || '').split(/\r?\n/).filter(Boolean);
  if (urls.length !== 1) return said(`origin has ${urls.length} push URLs: the one place the push goes is not certain`);
  // 2026-12-16 (owner audit, item 50): a branch origin already has is folded only above origin's tip, so nothing already
  // pushed is rewritten and the push stays a plain fast-forward; another remote that has the branch stops the fold.
  for (const r of (git(top, ['remote']) || 'origin').split(/\r?\n/).filter(Boolean)) {
    const asked = cp.spawnSync('git', ['ls-remote', '--heads', r, branch], { cwd: top, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    if (asked.error || asked.status !== 0) return said(`${r} did not answer whether it has ${branch} (git ls-remote)`);
    const tip = (String(asked.stdout || '').split(/\r?\n/).find((l) => l.split('\t')[1] === `refs/heads/${branch}`) || '').split('\t')[0];
    if (!tip) continue;
    if (r !== 'origin') return said(`${r} already has ${branch}: its pushed commits are never rewritten`);
    if (git(top, ['merge-base', '--is-ancestor', tip, id]) === null) return said(`origin has ${branch} at ${tip.slice(0, 10)}, which is not in the history of ${id.slice(0, 10)} here: what is pushed is never rewritten`);
    // 2026-12-21 (Codex review of 1.6.5, B3): the newer of the two starting points counts. origin's tip older than the merge
    // base with the integration branch (A→B→C→D, the branch pushed at A, the integration branch at B) kept A, so B, a commit
    // of the integration branch, went into the one commit; it is the merge base then. Two points neither of which is in the
    // other's history leave the base not certain: no fold.
    if (tip !== start && git(top, ['merge-base', '--is-ancestor', tip, start]) !== null) continue;
    if (tip !== start && git(top, ['merge-base', '--is-ancestor', start, tip]) === null) return said(`origin's ${branch} (${tip.slice(0, 10)}) and ${from} (${start.slice(0, 10)}) are not one in the other's history: the base of the one commit is not certain`);
    start = tip; from = `origin's ${branch} (${tip.slice(0, 10)}, already pushed)`;
  }
  const commits = since();
  if (commits.length < 2) return { made: false, id: '', lines: [] };
  if (git(top, ['status', '--porcelain']) !== '') return said(`${commits.length} commits since ${from}, and the work tree has uncommitted or untracked work (or its state cannot be read): commit or put it aside first, then run push-check again`);
  if ((git(top, ['rev-list', '--merges', `${start}..${id}`]) ?? 'x').trim()) return said(`${commits.length} commits since ${from}, and one is a merge commit (or the range cannot be read): one plain commit in their place would drop the merge`);
  // With no merge in the range, a branch that holds any commit of it holds the oldest one.
  const others = otherBranchesWith(top, branch, commits[0]);
  if (!others) return said('git does not say which other branches hold the commits: they are not certain to be this task\'s own');
  if (others.length) return said(`${commits[0].slice(0, 10)}, the first of the ${commits.length} commits since ${from}, is also on ${others.slice(0, 3).map((r) => r.replace(/^refs\/(?:heads|remotes)\//, '')).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}: the commits are not certain to be this task's own`);
  if (typeof ready !== 'function' || ready(id) !== true) return said('the push guard does not say ready on this commit yet: run the checks below on it, then push-check again');
  const first = (git(top, ['rev-list', '--reverse', '--no-merges', `${start}..${id}`]) || '').split(/\r?\n/).filter(Boolean)[0];
  const message = first ? git(top, ['log', '-1', '--format=%B', first]) : null;
  if (!message || !message.trim()) return said('the message of the first commit cannot be read');
  const made = cp.spawnSync('git', ['commit-tree', tree, '-p', start, '-F', '-'], { cwd: top, input: message.replace(/\s+$/, '') + '\n', encoding: 'utf8', windowsHide: true });
  const one = made.status === 0 ? String(made.stdout || '').trim() : '';
  if (!/^[0-9a-f]{40,64}$/.test(one)) return said(`git could not make the one commit (${String(made.stderr || '').split(/\r?\n/)[0] || `exit ${made.status}`}); set your git identity or signing, then run push-check again`);
  if (git(top, ['rev-parse', `${one}^{tree}`]) !== tree) return said('the one commit would not have the same files');
  if ((headNow(top) || {}).branch !== branch) return said(`HEAD no longer names ${branch}: nothing is moved`);
  if (git(top, ['update-ref', `refs/sanad/before-one-commit/${branch}`, id]) === null) return said('the old tip could not be kept');
  if (git(top, ['update-ref', '-m', `sanad ${by}: one commit per PR`, `refs/heads/${branch}`, one, id]) === null) return said(`the branch moved while ${by} ran`);
  const slashTop = top.replace(/\\/g, '/');
  return { made: true, id: one, old: id, lines: [
    `${label}: one commit — made: the ${commits.length} commits since ${from} are now one commit ${one.slice(0, 10)}, with the same tree ${tree.slice(0, 10)} and the message of ${first.slice(0, 10)} ("${message.split(/\r?\n/)[0]}")${by === 'push-check' ? '; the push sends this one commit' : ''}`,
    `${label}: the old commits are kept; to put them back: git -C ${q(slashTop)} reset --soft ${id}`,
  ] };
}
// 2026-12-21 (Codex review of 1.6.5, B1): `sanad.mjs round` stopped with exit 13 before any check: the round's one commit
// (pre-review.mjs oneCommitFirst) imported this entry module from inside its own top-level await, which never settles. It
// is handed to run-steps.mjs with the other functions (SELF), so the round folds with no import of this module.
SELF.makeOneCommit = makeOneCommit;

export async function pushCheck(argv, print = (line) => process.stdout.write(line + '\n'), { guard = askPushGuard } = {}) {
  const opt = (k) => { const i = argv.lastIndexOf(k); return i >= 0 && i + 1 < argv.length ? String(argv[i + 1]) : ''; };   // the last one counts
  const top = git(path.resolve(opt('--repo') || '.'), ['rev-parse', '--show-toplevel']);
  if (!top) { print(`PUSH CHECK: no git repository at ${(opt('--repo') || '.').replace(/\\/g, '/')}`); return 2; }
  // 2026-12-16 (Codex review PR 113, family 21; round 2: one git call): HEAD is read once, as a commit id with the branch it
  // names; the guard judges a push of that id, and the handed command pushes that very id (`git push <remote>
  // <id>:refs/heads/<branch>`), never whatever the branch holds when the owner runs it.
  const start = headNow(top);
  if (!start) { print('PUSH CHECK: no commit on this branch to push'); return 2; }
  const branch = start.branch, headId = start.id;
  if (!branch) { print('PUSH CHECK: no branch is checked out: check out the feature branch first'); return 2; }
  let log = opt('--session-log');
  if (!log) { try { log = (await import('./note-check.mjs')).transcriptCandidates(top)[0] || ''; } catch { log = ''; } }
  const slashTop = top.replace(/\\/g, '/');
  const remote = opt('--remote') || 'origin';
  const pushOf = (id) => `git -C ${q(slashTop)} push ${q(remote)} ${q(`${id}:refs/heads/${branch}`)}`;
  // The task's base ref (origin/staging) names the same branch as the PR base (staging).
  const base = opt('--base').replace(new RegExp(`^(?:refs/remotes/)?${remote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), '');
  const pr = base ? `cd ${q(slashTop)} && gh pr create --draft --base ${q(base)} --title "<the PR title>" --body-file <the PR text file>` : '';
  // The guard's answer on a push of one commit id (and on the PR, with --base): the lines it leaves, and its prompts.
  const judge = (id) => {
    const answers = [{ what: 'push', a: guard({ command: pushOf(id), cwd: top, transcriptPath: log }) }];
    // The PR is judged with plain words for the title and the body: the guard reads only its flags.
    if (pr) answers.push({ what: 'pr', a: guard({ command: `cd ${q(slashTop)} && gh pr create --draft --base ${q(base)} --title t --body b`, cwd: top, transcriptPath: log }) });
    const lines = [], asks = [];
    let broken = false;
    for (const { what, a } of answers) {
      if (a.decision === 'error') { broken = true; lines.push(`PUSH CHECK: the push guard could not answer — ${a.reason}. Run: this push-check again`); continue; }
      if (a.decision === 'ask') { asks.push(...(a.asked.length ? a.asked : [a.reason])); continue; }
      if (a.decision !== 'deny') continue;
      // Before the push, the PR's only expected refusal is its missing remote branch: the push makes it.
      const checks = a.checks.filter((c) => !(what === 'pr' && c && c.kind === 'upstream'));
      // One line per command: two checks that one command produces (the gate line after a review line) are run once.
      // 2026-12-16 (Codex review PR 113, hooks builder): "Run:" only for a command the guard marks runnable as written
      // (run: true); an empty command is a next step, a command with a <…> is a form to fill in, any other is shown only.
      const seen = new Set(lines.map((l) => l.replace(/^.*?\. (?:Run|Next|Command form \(fill in each <…> first\)|Command): /, '')));
      for (const c of checks) {
        const command = String(c.command || '');
        const run = command ? `${command}${c.after ? ` (${c.after})` : ''}` : String(c.after || '');
        if (seen.has(run)) continue;
        seen.add(run);
        const label = c.run === true && command ? 'Run' : !command ? 'Next' : /<[^<>]*>/.test(command) ? 'Command form (fill in each <…> first)' : 'Command';
        lines.push(`PUSH CHECK: ${c.state} — ${c.check}. ${label}: ${run}`);
      }
      // A refusal that is no check (a refused push form, a target) is printed as the guard wrote it, first line only.
      const plain = a.denied.filter((t) => !/ Check: /.test(t) && !/^Missing: /.test(t));
      const shown = a.reason.replace(/^Blocked by policy-guard: /, '');
      if (!a.denied.includes(shown) && !/ Check: /.test(shown)) plain.push(shown);   // e.g. the guard ran out of time
      for (const t of plain) lines.push(`PUSH CHECK: refused — ${String(t).split(/\r?\n/)[0]}`);
    }
    return { lines: [...new Set(lines)], asks, broken };
  };
  // 2026-12-15 (owner, 1.5.0 item 50): the PR's commits become one commit (makeOneCommit). 2026-12-16 (family 21): only
  // after the guard already says ready on the current HEAD; after folding the guard is asked again, on the new id.
  let id = headId, verdict = judge(headId);
  const folded = makeOneCommit(top, { branch, remote, head: headId, ready: () => !verdict.lines.length && !verdict.broken });
  for (const l of folded.lines) print(l);
  if (folded.made) { id = folded.id; verdict = judge(id); }
  const push = pushOf(id);
  print(`PUSH CHECK: ${branch} at ${id.slice(0, 10)}, tree ${(git(top, ['rev-parse', `${id}^{tree}`]) || '').slice(0, 10)}; session log ${log ? log.replace(/\\/g, '/') : 'none found'}`);
  const { lines: uniq, asks, broken } = verdict;
  const end = headNow(top);
  if (!end || end.branch !== branch || end.id !== id) {
    // Codex fflow sanad.mjs:1956: a refusal changes nothing, so a branch folded here goes back to its old tip (only while it
    // still holds the one commit: update-ref with the old value).
    const back = folded.made && git(top, ['update-ref', '-m', 'sanad push-check: put back', `refs/heads/${branch}`, headId, id]) !== null;
    print(`PUSH CHECK: not ready — HEAD moved while push-check ran (now ${end ? `${end.branch || 'no branch'} at ${end.id.slice(0, 10)}` : 'not read'}): no push command is handed over${back ? `; ${branch} is back at ${headId.slice(0, 10)}` : ''}; run push-check again`);
    return 1;
  }
  if (uniq.length) {
    print(`PUSH CHECK: not ready — ${uniq.length} thing(s) left. Run each command below yourself, then run this push-check again; ask the owner nothing until it says ready.`);
    for (const l of uniq) print(l);
    return broken ? 3 : 1;
  }
  print(PUSH_READY);
  print(upstreamAtHandover(top, branch, remote));
  print(`PUSH COMMAND: ${push}`);
  if (pr) print(`PR COMMAND: ${pr}`);
  for (const t of [...new Set(asks)]) print(`PUSH CHECK: the host will also show its own permission prompt — ${t}; say so in the one question`);
  return 0;
}

export async function main(argv, print = (line) => process.stdout.write(line + '\n'), { sessionNotes, trust, notesTools } = {}) {
  // 2026-12-07 (speed part 1, the end command): notes.mjs verdict --gate runs ready through this main while notes.mjs is
  // still the entry module; importing it again here waited for itself and the process ended with exit 13. It hands its
  // own functions in instead.
  if (notesTools) { notesTool ||= notesTools.notes || null; noteCheck ||= notesTools.noteCheck || null; }
  // 2026-12-08 (owner, install-scope part 5): a merged task cleans up after itself; worktree-clean.mjs reads its own options.
  if (argv[0] === 'clean') return (await import('./worktree-clean.mjs')).main(argv.slice(1), print);
  // 2026-12-15 (owner, 1.5.0 item 28): the push check reads its own options (pushCheck, above).
  if (argv[0] === 'push-check') return pushCheck(argv.slice(1), print);
  let o;
  try { o = parse(argv); } catch (error) { process.stderr.write(`SANAD: ${error.message}\n${USAGE}\n`); return 2; }
  if (!['start', 'next', 'status', 'ready', 'owed', 'pr-body', 'self-read', 'size', 'quick', 'remote', 'history-ask', 'history-yes', 'ci-answer', 'round', 'end'].includes(o.cmd)) { process.stderr.write(USAGE + '\n'); return 2; }
  if (o.cmd === 'remote') return saveRemote(o, print);
  if (o.cmd === 'history-ask' || o.cmd === 'history-yes') return historyCommand(o, print);
  if (o.cmd === 'ci-answer') return saveCiAnswer(o, print);
  // 2026-12-07 (owner, speed part 1): the three commands that run the printed steps themselves (run-steps.mjs).
  if (o.cmd === 'round') return roundWithRecord(o, print);
  if (o.cmd === 'end') return (await import('./run-steps.mjs')).runCommand(o.cmd, { repo: o.repo, notes: o.notes, sanad: SELF }, print);
  try {
    // 2026-12-22 (owner, 1.6.5): a task's start makes the repository's clone on the second PC when it has none. It waits one
    // minute; a longer setup goes on by itself, and the runs after it go there.
    // 2026-12-22: the task is checked and saved first. The clone was asked for before that, for the task this folder named
    // until then, so a task whose owner had said "not on the second PC" still had its repository copied there.
    const startLines = async () => {
      const lines = start(o), top = git(o.repo, ['rev-parse', '--show-toplevel']), notes = path.resolve(o.notes);
      // 2026-12-23 (1.6.5): "this runs on this PC" stood right above "MODE: two PCs". The MODE line alone says where, from this answer.
      let pc = null;
      if (remoteTools) { try { pc = await remoteTools.readySecondPc(top, { notes, say: print, waitMs: 60000, lastLine: false }); } catch (e) { sayFault(e); } }
      return [...lines.map((l) => (/^MODE: /.test(l) ? modeOf(top, notes, pc) : l)), ...await historyLines(top, notes)];
    };
    if (o.cmd === 'start' && o.names) {
      for (const l of await startLines()) print(l);
      return (await import('./run-steps.mjs')).runCommand('start', { repo: o.repo, notes: o.notes, names: o.names, data: o.data, sanad: SELF }, print);
    }
    if (o.cmd === 'start') { for (const l of [...await startLines(), ...nextLines(readFacts({ repo: o.repo, notes: path.resolve(o.notes) }), { identity: false })]) print(l); return 0; }
    const ask = { repo: path.resolve(o.repo), notes: o.notes ? path.resolve(o.notes) : '', last: Boolean(o.last), deep: o.cmd !== 'next', ...(sessionNotes ? { sessionNotes } : {}), ...(trust ? { trust } : {}) };
    if (ask.deep && !sessionNotes) await loadNotesTools();
    const f = await nextFacts(ask);
    if (o.cmd === 'next') { fillSpecs(f); for (const l of [...nextLines(f), ...await historyLines(f.top, f.notesDir)]) print(l); return 0; }
    if (o.cmd === 'self-read') return selfRead(f, o.found, print);
    if (o.cmd === 'size') { if (o.down) await loadNotesTools(); return saveSize(f, o, print); }
    if (o.cmd === 'quick') return saveQuick(f, o, print);
    if (!f.notesDir) { print('SANAD: no task for this work tree — run start first'); return 3; }
    if (o.cmd === 'status') { for (const l of await statusLines(f)) print(l); return 0; }
    if (o.cmd === 'ready') {
      const items = await readyItems(f);
      if (f.quick) print(`READY ${quickLine(f)}`);
      for (const l of switchLines(f)) print(l);
      print(`READY ${timeLine(f)}`);
      print(`READY lane: ${f.testsOnly && f.switches.testsOnlyLane ? 'tests-only (light path)' : 'normal'}`);
      for (const i of items) print(`READY ${i.done ? 'done    ' : 'NOT DONE'} — ${i.id}: ${i.why}`);
      if (f.browser) print(`READY ${f.browser.line}`);   // shown, never counted (2026-12-02)
      const left = items.filter((i) => !i.done);
      print(`READY: ${left.length ? `no — ${left.length} of ${items.length} not done` : `yes — ${items.length} of ${items.length} done`} for tree ${f.git.tree ? f.git.tree.slice(0, 10) : 'with uncommitted work'}`);
      if (left.length) print(`A push the owner orders now is saved first: node ${q(`${GATE_DIR}/notes.mjs`)} decide --kind push-now --words OWNER-WORDS --notes ${q(f.notesDir.replace(/\\/g, '/'))}`);
      return left.length ? 1 : 0;
    }
    if (o.cmd === 'owed') {
      const owed = await owedItems(f);
      if (!owed.decision) { print('OWED: none (no push-now decision)'); return 0; }
      for (const i of owed.items) print(`OWED — ${i.id}: ${i.why}`);
      print(`OWED: ${owed.items.length} item(s) open after the push the user ordered ("${String(owed.decision.words).trim().slice(0, 120)}"). A green CI run clears none of them.`);
      return owed.items.length ? 1 : 0;
    }
    // 2026-12-16 (Codex recheck PR 113, family 23, round 2): a split record that cannot be read stops pr-body before it
    // writes anything (exit 1), with one line naming the file. Round 3 (fflow :2099): this one read is the block written below.
    const series = o.cmd === 'pr-body' ? await seriesOf(f.notesDir, f.splitTask) : null;
    if (series && series.error) { print(`PR TEXT: not written — ${series.error}`); return 1; }
    await trustedFacts(f);   // the evidence block's suite line comes from the trusted reading (review, task 1 PR)
    const block = evidenceBlock(f);
    if (f.quick) print(quickLine(f));
    if (o.out) fs.writeFileSync(path.resolve(o.out), block.join('\n') + '\n');
    for (const l of block) print(l);
    if (o.cmd === 'pr-body') print(`(${timeLine(f)})`);
    if (o.cmd === 'pr-body' && !o.out && f.notesDir) print(writePrBody(path.join(f.notesDir, 'pr-body.md'), block));
    if (o.cmd === 'pr-body' && !o.out && f.notesDir) { const s = writeSeries(path.join(f.notesDir, 'pr-body.md'), series); if (s) print(s); }
    if (o.cmd === 'pr-body' && f.notesDir) { const t = timerReport(f.notesDir).split('\n').pop(); if (t && !/no marks/.test(t)) print(`(timer, for the task-metrics line: ${t.trim()})`); }
    return 0;
  } catch (error) {
    // A broken record never stops the author: say it, and print nothing as done.
    print(`SANAD: could not read the task (${String(error && error.message || error).split(/\r?\n/)[0]}). Nothing is shown as done.`);
    return 3;
  }
}

export { pathFor };

if (isMain(import.meta.url)) runMain(() => main(process.argv.slice(2)));
