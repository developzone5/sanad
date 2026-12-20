#!/usr/bin/env node
/*
 * stop-gate.js — Stop hook.
 * Enforces the CLAUDE.md Definition-of-Done mechanically: if code files were
 * edited this session and no PASSING build/test ran AFTER the last edit, block
 * the stop once and tell Claude to run the gate. On the re-stop
 * (stop_hook_active) it only warns — never loops. Pure-chat turns stay silent.
 *
 * What counts (see lib/transcript-scan.js):
 *  - an edit: Edit/Write/MultiEdit/NotebookEdit on a code file, OR a shell
 *    command that writes one (sed -i, > file.cs, tee, Set-Content, cp/mv,
 *    git apply, dotnet ef migrations add, package add/remove …). Auto mode
 *    edits through the shell, so shell writes must count or the gate is blind.
 *  - a verify: a completed build/test/typecheck command whose recorded result did
 *    NOT fail (non-zero exit, "Build FAILED", "error CS…", "Failed!", "N
 *    failed", npm ERR!, …). A failing build is not verification. A red-proof
 *    --then-green run counts by its green run, also when its output went to a
 *    file: then its run record decides (2026-11-15).
 *  - an open reviewer note (2026-11-12): a final text that says REVIEW/GATE: PASS
 *    or hands over a push command blocks, even in a chat-only turn, until each
 *    note is fixed or the user decided it (see transcript-scan.js "Reviewer notes").
 *    With the host's final text this holds on repeated stops too (5 in a row at most).
 *
 *  - a claim lock (2026-11-18): a final text that claims a pass or hands over a push command is blocked while the
 *    code is unverified, failed or pending, also on a second stop and while a background check runs (5 in a row at
 *    most; see claimBlock). A text that claims nothing keeps the old exits. 2026-12-11 (owner, PR 1 item 5): not while
 *    a helper still runs, and not after a declared probe: a run meant to fail is no failed check.
 *  - quiet (2026-12-11, owner, PR 1 items 1 and 2): a session that is no code task, and a session where the owner
 *    typed "do not use Sanad", get no output at all (see noCodeTask and switchedOff).
 *
 *  - one block per unverified change (2026-11-19): the gate remembers the change it blocked. A later stop with
 *    the same unverified change only warns (the claim lock still holds a pass claim or a push command). A new
 *    edit or a new failure blocks once again. No memory (it cannot be read or written): block as before.
 *  - a block reason of this file ends with its rule id in round brackets: (SG-UNVERIFIED), (SG-FAILED),
 *    (SG-PENDING), (SG-CLAIM), (SG-GO-ON), (SG-WAIT), (SG-ASK), (SG-READY). The guard report counts blocks by these ids. The open-notes list ends with its id
 *    (SG-NOTES); review-notes.test.mjs pins the end of that text. It is known by its first words, and when it
 *    joins another block it comes after that block's id.
 *
 * Deterministic, no LLM. Fail-OPEN: any error → allow silently.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

const fs = require('fs');
const path = require('path');

// A stop that goes through starts the task timer's idle wait (lib/timer-idle.cjs); a blocked stop does not.
// A GATE: PASS after the last code edit ends the task timer first (lib/timer-idle.cjs autoEnd, 2026-11-11).
var lastScan = null, stopBusy = false; // stopBusy: a check or helper of this work still runs (not idle time)
var claimHeld = false; // this stop was held by the claim lock (see claimBlock)
// Open reviewer notes (2026-11-12, rule 5): notesBlock turns this stop into a block (joined to any other
// block reason); notesWarn is only a warning (the runaway guard, or an older host's repeated stop).
var notesBlock = '', notesWarn = '';
var goOnBlock = ''; // set below, after the scan: only lines sent alone (note answers, verdicts, CHECK RETIRED) in the final text
var goOnText = ''; // that final text, marked as held in out() only when this rule holds the stop
function markIdle() {
  // A stop the claim lock did not hold ends its 5-in-a-row count.
  if (!claimHeld) { try { notesBlockCount(() => 0, '#claim'); } catch (e) { /* no count to clear */ } }
  try { if (lastScan) require('./lib/timer-idle.cjs').sideReviews(input, lastScan); } catch (e) { /* the timer never blocks a stop */ }
  try { if (lastScan) require('./lib/timer-idle.cjs').autoEnd(input, lastScan); } catch (e) { /* the timer never blocks a stop */ }
  // Busy: a check or helper of the work still runs, whichever verdict this stop gets (lastScan.workRunning).
  try { require('./lib/timer-idle.cjs').idle(input, undefined, { busy: stopBusy || !!(lastScan && lastScan.workRunning) }); } catch (e) { /* the timer never blocks a stop */ }
}
function out(obj) {
  if (notesBlock) obj = obj && obj.decision === 'block' ? { ...obj, reason: obj.reason + '\n\n' + notesBlock } : { decision: 'block', reason: notesBlock };
  else if (notesWarn && !(obj && obj.decision === 'block')) obj = { ...(obj || {}), systemMessage: (obj && obj.systemMessage ? obj.systemMessage + '\n' : '') + notesWarn };
  // Only lines sent alone in the final text: the stop is held once with the next step (see goOnBlock below). The text
  // is marked as held only here, when no other rule blocks this stop (review round 1, 2026-11-29: a text another rule
  // held was marked, and the same text after the fix was let through).
  if (goOnBlock && !(obj && obj.decision === 'block') && goOnHeldNow()) obj = { decision: 'block', reason: goOnBlock + (obj && obj.systemMessage ? '\n\n' + obj.systemMessage : '') };
  if (!obj || obj.decision !== 'block') markIdle();
  // 2026-12-02 (owner, test 7 problems 1 and 10): a quiet screen. The host shows `systemMessage` to the user and the
  // reason to the builder. A plain "verified" or "still running" note asks nobody for a decision, so it is not sent; a
  // stop that passes unverified (its text has the stop sign) still is. The tests read the notes by the switch.
  if (obj && obj.decision === 'block') obj = { ...obj, reason: String(obj.reason || '').replace(/ (?=\(SG-(?:UNVERIFIED|PENDING|CLAIM)\))/, FOR_BUILDER).replace(/(?<=a failing run is not verification\.) /, FOR_BUILDER) };
  else if (obj && typeof obj.systemMessage === 'string' && !obj.systemMessage.includes('⛔') && !(process.env && process.env.SANAD_STOP_NOTES === '1')) obj = {};
  if (obj && obj.decision === 'block' && !obj.reason.includes(FOR_BUILDER.trim())) obj.reason = FOR_BUILDER.trim() + '\n' + obj.reason;
  process.stdout.write(JSON.stringify(obj)); process.exit(0);
}
const FOR_BUILDER = ' This text is for you, not for the user: they already have your last message, so do not send it again and do not tell them about this check. ';
function allow() { if (notesBlock || notesWarn || goOnBlock) out({}); markIdle(); process.exit(0); }

function readStdin() {
  try {
    let s = fs.readFileSync(0, 'utf8');
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    return s;
  } catch (e) { return ''; }
}

let input = {};
try { input = JSON.parse(readStdin().trim() || '{}'); } catch (e) { allow(); }

// Gate only the main-agent Stop event.
if (input.hook_event_name && input.hook_event_name !== 'Stop') allow();

// A session a bot started stays quiet (2026-12-10, owner, sanad-last-6 item 2). The gate's messages reached Orca bot chats
// and Slack review sessions, and SG-WAIT could keep such a session from replying. In a session an Orca bot started (a bot
// chat, a Slack reply, a PR review worker a bot started; lib/bot-session.cjs names the launch fact) this hook refuses no stop and prints nothing: no output, no timer, no record but the review record (F4 below). Which wins: this
// rule comes before every rule of this file (SG-UNVERIFIED, SG-FAILED, SG-PENDING, SG-CLAIM, SG-NOTES, SG-GO-ON, SG-WAIT
// and every note), also inside a Sanad task. Every other session keeps all of them, Sanad task or not. The push guard
// (policy-guard.js) is another hook and still holds everywhere, and a PR review worker still follows full-pr-review.md.
// Any doubt: no bot session, and the gate runs in full.
// 2026-12-12 (Codex review PR 111 F4): quiet is about messages only. The review record the push guard reads is still kept
// first: a FAIL or an open note withdraws an earlier approval, and an accepted REVIEW: PASS is recorded, by the same rule
// as below (review-store.cjs atStop). Since R5 a launch variable a settings file sets makes any session a bot session, so
// an approval left standing here would reach the push guard. Any error writes nothing and the stop stays quiet.
function keepReviewRecordQuietly() {
  try {
    const t = input.transcript_path || '';
    if (!t || !fs.existsSync(t)) return;
    const scanned = require(path.join(__dirname, 'lib', 'transcript-scan.js')).scanTranscript(t);
    if (!scanned) return;
    const last = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : null;
    require(path.join(__dirname, 'lib', 'review-store.cjs')).atStop(t, scanned, last, input.cwd || process.cwd(), input.session_id);
  } catch (e) { /* the record is an extra */ }
}
try { if (require('./lib/bot-session.cjs').botSessionBounded(input.cwd || process.cwd()).bot) { keepReviewRecordQuietly(); process.exit(0); } } catch (e) { /* the gate runs in full */ }

const transcriptPath = input.transcript_path || '';
if (!transcriptPath || !fs.existsSync(transcriptPath)) allow();

let scan;
try { scan = require(path.join(__dirname, 'lib', 'transcript-scan.js')); } catch (e) { allow(); }

let r;
try { r = scan.scanTranscript(transcriptPath); } catch (e) { allow(); }
if (!r) allow();

// 2026-12-11 (owner, PR 1 item 2): "do not use Sanad" (this session) and "do not use Sanad in this project", typed by the
// owner. Sanad steps aside: this hook refuses no stop and prints nothing, like the bot rule above (no output, no timer, no
// record), before every rule of this file. The push guard (policy-guard.js) is another hook and stays on. The owner's
// newest typed words in this session decide first (the scan reads them only from a message the owner typed, a backup of
// the prompt hook sanad-switch.js); with none, the record that hook wrote (lib/sanad-off.cjs). Any doubt: the gate runs.
// Review (PR 1): a project's switch is shared by every session of the project, so for the project words the record
// decides (another session may have turned the project back on since); this session's own words decide for itself.
function switchedOff() {
  const kind = r.sanadOff && r.sanadOff.kind;
  if (kind === 'session') return true;
  if (kind === 'on-session') return false;
  return require('./lib/sanad-off.cjs').isOff({ session_id: input.session_id, cwd: input.cwd || process.cwd() }).off === true;
}
try { if (switchedOff()) process.exit(0); } catch (e) { /* the gate runs in full */ }

// 2026-12-11 (owner, PR 1 item 1): "In a session that changes no code (a question, reading, writing a text) the guards and
// gates say nothing and block nothing." Such a session ends here with no output, no timer mark and no record, as above:
// no code write of its own or of a helper (a git move or a generated write counts as a change, so a git-only session keeps
// every rule below), no check run (passed, failed or still running), no reviewer, no reviewer note, no workflow line
// (GATE:, REVIEW:, NOTE n:, CHECK RETIRED:, PROBE EXPECTED:) in the transcript or the final text, and no Sanad task open.
// A prose file (.md and the like) is no code (lib/code-paths.cjs). Any doubt: the gate runs in full.
function noCodeTask() {
  if (r.lastEdit !== -1 || (r.ownCodeWrite ?? -1) !== -1) return false;
  if (r.lastVerify !== -1 || r.lastFailedVerify !== -1 || r.lastPendingVerify !== -1) return false;
  if (r.reviewerLaunched || r.lastReviewerRun !== -1 || (r.lastRunningReviewer ?? -1) !== -1 || (Array.isArray(r.reviewNotes) && r.reviewNotes.length)) return false;
  if ((r.lastWorkflowLine ?? -1) !== -1) return false;
  if (typeof input.last_assistant_message === 'string' && scan.workflowLines(input.last_assistant_message)) return false;
  return !require('./lib/timer-idle.cjs').taskOpen(input);
}
try { if (noCodeTask()) process.exit(0); } catch (e) { /* the gate runs in full */ }
lastScan = r;

// Rule 5 as a lock (2026-11-12): the author dropped three reviewer notes without showing them to the
// user. While a reviewer note has no outcome, a final text that says `REVIEW: PASS` / `GATE: PASS`, or
// hands over a push command in a code block, is blocked with the open notes. Other stops are untouched;
// with no reviewer report in the session there are no notes. Any error: no lock.
//  - The host sends the final text (last_assistant_message). Its own `NOTE n: …` lines count at once:
//    the transcript may not hold it yet (follow-up C). The lock then holds on every such stop, also a
//    repeated one, so the author cannot get past it by saying PASS twice (follow-up B); the way out is to
//    answer the notes, or to stop with no verdict or push command (a question to the user only where the ask rule,
//    SG-ASK below, allows one).
//  - Runaway guard: after 5 such blocks in a row in one session the 6th only warns and the count starts
//    again; any stop that passes this check clears the count. A count that cannot be kept (no state
//    folder for this transcript) falls back to the older rule below.
//  - Without the final text (an older host), this turn's own verdict lines decide: block once, then warn.
// Why the limit stays at 5 (2026-11-18): a push command now counts anywhere in the final text, even in plain words
// or a quote, so a false alarm is possible (a text that only talks about `git push`). A stop hook that can never
// end would lock the session on such a false alarm, so the 6th stop in a row only warns and the count restarts.
const NOTES_BLOCKS_FILE = 'review-notes-blocks.json', NOTES_BLOCKS_MAX = 5;
// update(count) gives the new count; returns the count read, or null when it cannot be kept.
// suffix: another count in the same file, for the same session (the claim lock below uses '#claim').
function notesBlockCount(update, suffix = '') {
  try {
    if (!scan.stateAllowed(transcriptPath)) return null;
    const file = path.join(scan.stateFolder(), NOTES_BLOCKS_FILE);
    const key = String(input.session_id || transcriptPath).toLowerCase() + suffix;
    let counts = {};
    try { counts = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { counts = {}; }
    if (!counts || typeof counts !== 'object' || Array.isArray(counts)) counts = {};
    const count = Number.isInteger(counts[key]) && counts[key] > 0 ? counts[key] : 0;
    const next = update(count);
    if (next !== count) {
      if (next > 0) counts[key] = next; else delete counts[key];
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(counts));
    }
    return count;
  } catch (e) { return null; }
}
try {
  const last = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : null;
  const open = last !== null ? scan.openNotesAfter(r, last) : (Array.isArray(r.openReviewNotes) ? r.openReviewNotes : []);
  const said = open.length > 0 && (last !== null ? scan.claimsReview(last) : r.turnClaim === true);
  if (said) {
    const list = scan.openNotesMessage(open);
    let hold = !input.stop_hook_active;
    if (last !== null) {
      const count = notesBlockCount((n) => (n >= NOTES_BLOCKS_MAX ? 0 : n + 1));
      if (count !== null) hold = count < NOTES_BLOCKS_MAX;
    }
    if (hold) notesBlock = list; else notesWarn = '⛔ ' + list;
  } else {
    notesBlockCount(() => 0);
  }
} catch (e) { notesBlock = ''; notesWarn = ''; }

// Go on after note answers (2026-11-25, owner; test 4 stopped three times). The NOTE lines go in a message with no
// tool call, so that message ends the turn and the author waited for "go on". When the final text holds only note
// answers the guards accept (transcript-scan.js noteAnswersOnly), a step is still due: the review re-check, the
// verdict, the gate or the ship brief. This stop is then held once, with the way on. The gate does not run
// sanad.mjs itself (14 s a run, the hook has 20 s): the author runs it and does the step it prints. One time per
// stop: the gate keeps the text it held (a hash, key '#goon' in the count file of the notes lock) and never holds
// the same text twice. It does not read stop_hook_active: that stays true for the rest of a turn after any block
// (an SG-NOTES or SG-UNVERIFIED block before the answers), which would switch this rule off (review fix 2026-11-25).
// With no state folder it falls back to stop_hook_active. A stop another rule blocks keeps that block alone.
// Any error: no hold.
function goOnFirstTime(text) {
  const hash = require('crypto').createHash('sha1').update(String(text).replace(/\r/g, '').trim()).digest('hex');
  let first = !input.stop_hook_active;
  notesBlockCount((n) => { first = n !== goOnMark(hash); return goOnMark(hash); }, '#goon');
  return first;
}
// Called from out(), outside the guarded block above: any error there means no hold (the gate fails open).
function goOnHeldNow() { try { return goOnFirstTime(goOnText); } catch (e) { return false; } }
// The count file keeps whole numbers: the text's hash as one (its first 12 hex digits), never 0.
function goOnMark(hash) { return parseInt(hash.slice(0, 12), 16) || 1; }
// 2026-11-29 (owner, final 1 task 2; bench 5 problem 20): the same for every line the workflow asks to send alone: a
// verdict line (`REVIEW:` / `GATE:`, with one plain sentence before it at most) and a CHECK RETIRED line, alone or
// with note answers (transcript-scan.js linesAloneOnly). The way on names the step each line leaves due.
// The work tree of the task: the one the last edit landed in, else the one the last check ran on, else the session's
// folder. A task's work tree is often not the folder the session started in (2026-12-02, test 7 problem 10).
// 2026-12-07 (owner, speed part 2 task 2): a note the owner closes (a Question, or a note that asks the owner) is still
// open; it never stops the builder (the owner was asked nothing yet): it goes in the end list, asked once at the end.
const END_LIST_STEP = 'A Question or a note that asks the user is still open: it waits for the end list, so do the due steps first, then ask it in that one message (notes.mjs ask prints it).';
// Asked once per stop (review 2026-12-08, Codex: each call ran git with its own 4 s wait, and the git judge adds calls).
let taskFolderKnown = null;
function taskFolder() { return taskFolderKnown === null ? (taskFolderKnown = findTaskFolder()) : taskFolderKnown; }
function findTaskFolder() {
  let dir = '';
  try { dir = require('./lib/review-store.cjs').reviewedDir(r, input.cwd || process.cwd()); } catch (e) { dir = ''; }
  const seen = r.completedCheck && r.completedCheck.source && r.completedCheck.source.toplevel;
  if (!dir && seen && fs.existsSync(String(seen))) dir = String(seen);
  if (dir) { try { dir = require('child_process').execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000, windowsHide: true }).trim() || dir; } catch (e) { /* the folder itself */ } }
  return String(dir || input.cwd || r.reviewCwd || '').replace(/\\/g, '/');
}
try {
  const last = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : null;
  const kinds = last !== null && typeof scan.linesAloneOnly === 'function' ? scan.linesAloneOnly(r, last) : null;
  if (kinds) {
    goOnText = last;
    const next = path.join(__dirname, '..', 'skills', 'gate', 'scripts', 'sanad.mjs').replace(/\\/g, '/');
    const repo = taskFolder();
    const nextCommand = '`node ' + next + ' next' + (repo ? ' --repo "' + repo + '"' : '') + '`';
    if (!kinds.verdicts.length && !kinds.retired) {
      goOnBlock = 'Your last message held only note answers, and the task is not done: do not wait for the user. ' +
        'Run ' + nextCommand + ' and do the step it prints (the re-check after a fix, the verdict, the gate or the ship brief). ' +
        (kinds.ask ? END_LIST_STEP + ' ' : '') + 'If it prints that nothing is due, send the ship brief. (SG-GO-ON)';
    } else {
      const steps = [];
      if (kinds.retired) steps.push('run the rerun command your CHECK RETIRED line names, exactly as written, now; it must pass');
      // Review round 1: a FAIL whose only open notes are the owner's has no cause to fix: the end list is the step.
      if (kinds.verdicts.some((v) => !v.pass)) steps.push(kinds.onlyAsk ? 'a FAIL verdict that only notes the user decides keep open: do not say it again; send the end list now (notes.mjs ask prints it)' : 'a FAIL verdict: fix its cause, check the fix, then say the verdict again');
      if (kinds.verdicts.some((v) => v.pass && v.word === 'REVIEW') || kinds.notes) steps.push('run ' + nextCommand + ' and do the step it prints (the gate, or the ship brief)');
      if (kinds.verdicts.some((v) => v.pass && v.word === 'GATE')) steps.push('after GATE: PASS, send the ship brief');
      if (kinds.ask && !(kinds.onlyAsk && kinds.verdicts.some((v) => !v.pass))) steps.push(END_LIST_STEP.replace(/\.$/, '').replace(/^A/, 'a'));
      goOnBlock = 'Your last message held only lines sent alone (a note answer, a verdict or a CHECK RETIRED line), and the task is not done: do not wait for the user. ' +
        'Next: ' + steps.join('; then ') + '. (SG-GO-ON)';
    }
  }
} catch (e) { goOnBlock = ''; }

// The claim lock (2026-11-18, stop gate promise, finding 3). The notes lock above holds a final text that claims a
// pass while a reviewer note is open. The same final text, claiming a pass (`REVIEW: PASS` / `GATE: PASS`) or handing
// over a push command, is also held while the code is unverified: failed, pending, or a helper or background check
// still running. Before, such a text passed on the second stop, while a helper ran, or after a declared probe, and the
// user pushes by hand from the command. It uses the same 5-in-a-row count as the notes lock (a second count, key
// '#claim', in the same file); any stop that is not held clears it. A final text that claims nothing keeps the old
// exits. Without the host's final text (an older host), this turn's own claim holds once, then warns. Any error: no lock.
function claimBlock(why) {
  try {
    const last = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : null;
    const claims = last !== null ? scan.claimsReview(last) : r.turnClaim === true;
    if (!claims) return;
    let hold = !input.stop_hook_active;
    if (last !== null) {
      const count = notesBlockCount((n) => (n >= NOTES_BLOCKS_MAX ? 0 : n + 1), '#claim');
      if (count !== null) hold = count < NOTES_BLOCKS_MAX;
    }
    if (!hold) return;
    claimHeld = true;
    out({
      decision: 'block',
      reason: 'The final text claims a pass (REVIEW/GATE: PASS) or hands over a push command, but ' + why + '. ' +
        'Do not claim a pass or hand over a push command yet: get the build/test to pass on the final code first, then say it. ' +
        'To report where things stand without a claim, send a text with no verdict line and no push command. (SG-CLAIM)',
    });
  } catch (e) { /* the lock is an extra; the stop goes on */ }
}

/* ---------------------------------------------------------------------------
 * Verdict — exactly one of six exits (open reviewer notes, above, turn any of them into a block):
 *   1. no code edit this session               → allow silently
 *   2. PASSING verify ran after the last edit  → allow + confirmation note
 *      (or a red-proof green run passed there, though the proof failed: allow + that note)
 *   3. a helper or a background check of this
 *      work still running, nothing failed      → allow + wait note (its finish returns here)
 *   4. unverified, already blocked once        → allow + warning (never loop)
 *   5. last verify after the edit FAILED       → block ONCE: fix, re-run
 *   6. no verify at all since the last edit    → block ONCE: run the gate
 * The git judge (2026-12-08, see judgeWrites and gitSaysChanged) moves a stop between 2 and 4–6: what was written
 * since the last passing run lies outside every repository and git shows no tracked code change → 2; a tracked code
 * file changed unseen after that run → 6, naming it.
 * ------------------------------------------------------------------------- */

// The review record (2026-11-18, audit finding 2). A normal review verdict accepted here (a completed reviewer
// run after the last change, `REVIEW: PASS` not "reused", no open note) puts the commits of HEAD on record, so
// a later "reused" verdict can rest on it. The user usually pushes by hand, so the stop is the reliable point;
// the push guard writes the same record. Writing twice changes nothing; any error writes nothing.
try {
  const store = require(path.join(__dirname, 'lib', 'review-store.cjs'));
  const last = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : null;
  // 2026-11-18 (repair round): only the folder the reviewed change lives in is recorded, only at the stop that holds the
  // verdict; a later stop adds a HEAD of the same tree and base; a FAIL or an open note withdraws (see review-store.cjs).
  store.atStop(transcriptPath, r, last, input.cwd || process.cwd(), input.session_id);
} catch (e) { /* the record is an extra; the gate goes on */ }

// The wait rule (2026-12-09, owner, sanad-last-5 item 1). A builder ended its turn with "Waiting for the walks before
// reinstalling" and "The background check is running; I'll report its result", and stayed stopped until the owner typed.
// Inside a Sanad task (an active task timer Sanad routed, lib/timer-idle.cjs taskOpen), a stop is refused
// while a background job this session started still runs or has ended with its result unread (transcript-scan.js
// openJobs), with one line that names the job and the command that waits for it in the foreground, for when no other part
// of the task is ready to move (2026-12-17, owner: a wait never holds a ready part). Not refused: a session
// with no Sanad task (an Orca bot chat, a Slack reply), and a final text whose last line asks the user a question (the
// stop waits for the answer). A helper agent is no such job: no command waits for it, so its old exit stands (below).
// A session a bot started never reaches this rule (the bot rule near the top, 2026-12-10), even inside a Sanad task.
// Which wins: this rule comes before every exit below. It wins over exit 3 (a background check of the work still runs:
// allow and wait) and over SG-PENDING inside a Sanad task; outside one they stand as before. The notes lock adds its list
// to this block (out()); a final text of lines sent alone gets this block, not SG-GO-ON. The same 5-in-a-row count as
// the locks above (key '#job'): the 6th stop in a row passes, so a job the scanner cannot see close never locks a session.
// Any error: no block.
// 2026-12-12 (owner, PR 2 item 5): a question passes this rule only when the ask rule (SG-ASK, below) allows it: at the
// plan stop, or for one of its exceptions. The plan's own message passes with or without a question mark: the warm copies
// and the build run in the background while the owner reads the plan (PR 2 item 9), and nothing waits on them.
// A question ends with ?, the Arabic ؟ or the full-width ？ (Sanad replies in the developer's language).
// 2026-12-12 (review of PR 2, F4): a question on the line before the last was missed, and the exception words were looked
// for in the whole message. The question is now each sentence that ends with a question mark in the last 3 non-empty
// lines (code blocks left out); a sentence ends at . ! ? ؟ ？ 。 … followed by a space, so a URL or a file name stays whole.
const ASK_END = /[?？؟][\s*_)"'`»]*$/;
function lastLines(text) {
  return String(text || '').replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-3);
}
// The question parts of a final text: each of its last 3 lines that holds a question sentence, with those sentences.
function questionParts(text) {
  const parts = [];
  for (const line of lastLines(text)) {
    const sentences = line.split(/(?<=[.!?？؟。…][*_)"'`»]*)\s+/).map((s) => s.trim()).filter(Boolean);
    const asks = sentences.filter((s) => ASK_END.test(s));
    if (asks.length) parts.push({ line, sentences, asks });
  }
  return parts;
}
function asksUser(text) { return questionParts(text).length > 0; }
// The ask rule (2026-12-12, owner, PR 2 item 5: "Never end a turn with a step left to do. Accept the owner's short reply.
// No question in the middle of a task: questions come at the plan stop only."). Inside a Sanad task (taskOpen), a final
// text that asks the user a question (a question sentence in its last 3 lines, F4) is refused, unless it is one of these
// (decision D5):
//  - the plan stop: the plan's own message (its size line `▸ size:` or its `LANE:` line), or any stop while the task's
//    timer shows no code edit yet (lib/timer-idle.cjs autoStage marks `code` at the first edit of a code file; a warm proof
//    copy or a build run while the owner reads the plan marks `proof` or `tests`, which stay before the go);
//  - a push or PR approval (the ship brief, a push command, a PR to open), the browser check, a one-way door (CLAUDE.md
//    "Conflicts and one-way doors", an override of a rule), a blocker with no safe default, and the end list (asked once,
//    at the end; notes.mjs ask), each known by its words (ASK_ALLOWED).
// Otherwise the author takes the safe default, records it for the end list (notes.mjs decide --kind mine) and goes on.
// The timer is the one task state a hook already reads (taskOpen); the task's notes folder is never read by a guard.
// Which wins: SG-WAIT (above) comes first; a final text of lines sent alone keeps SG-GO-ON; then this
// rule, before every exit below (a verified stop included: the turn must not end mid-task). One hold per text (key '#ask'
// in the count file of the notes lock: the same text again passes, the author judged it an exception) and the same
// 5-in-a-row count as the rules above (key '#askrun'), so it never locks a session. Any error: no block.
// 2026-12-12 (review of PR 2, F4): an exception word counts only inside the question sentence itself (asksUser above), so
// "I pushed the fix. Shall I rename the helper too?" is no push approval. A few marks are forms the workflow prints, not
// words, and count on the question's own line: the ship brief's `→ PR base` (its question is a bare "Approve?"), a local
// address of the browser check, a 🔴 or `Blocker:` lead; and an end list row (`[N<n>] … · Recommended:`) or an
// `END LIST` line counts anywhere in the last 3 lines (its question sits on a line of its own). The plan's own message
// counts only while it is a plan: its size or LANE line while the timer shows no code edit yet, or a size line that shows
// a size change (the plan is asked again); a size line quoted later in a report is no plan.
// 2026-12-12 (review of PR 2, F5): the one-way doors of CLAUDE.md ("Conflicts and one-way doors" and the ground rules) are
// all named: a new dependency or package, a migration down or remove, a git reset, a force-push or a history rewrite, a
// git identity that is not set, a secret rotation, a production or shared database, each in English and Arabic. And a
// question is not refused when the owner's newest typed message came after the task's last step (the timer's last step
// mark) and no code was written and no check run since it: the owner interrupted with his own question, and the author
// answers him (ownerSpokeLast).
const PLAN_TEXT = /^[\s>*_]*(?:▸\s*size:|LANE:)/im;
const SIZE_NAME = '(?:tiny|text only|small|medium|big)';
const SIZE_CHANGE = new RegExp('^[\\s>*_]*▸\\s*size:[^\\n]*(?:' + SIZE_NAME + '\\s*(?:→|->|⇒)\\s*' + SIZE_NAME +
  '|\\bgrew\\b|\\bsized? up\\b|\\bwas ' + SIZE_NAME + '\\b)|^[\\s>*_]*SIZE GREW\\b', 'im');
const PAST_PLAN = new Set(['code', 'first code edit', 'checks before review', 'review']);
// Words, looked for only inside a question sentence.
const ASK_WORDS = [
  // A push or PR approval: a push, a PR to open or publish.
  // 2026-12-12 (Codex review PR 110 F11): "opening the PR" and the Arabic push words (رفع / دفع a branch or changes, or
  // to GitHub; فتح PR) are a push or PR approval too. A bare دفع (also "payment") or رفع ("raise") is not.
  // 2026-12-12 (Codex re-check, PR 110 N12): "هل أفتح Preview تلقائياً؟" matched the PR of Preview. In the Arabic form
  // only a whole PR or PRs counts: no letter, digit or _ right after it.
  /\bpush(?:es|ed|ing)?\b|\b(?:open(?:s|ed|ing)?|creat(?:e|es|ed|ing)|draft(?:s|ed|ing)?|ready|rais(?:e|es|ed|ing))\b[^\n?]{0,40}\b(?:PRs?|pull requests?)\b|\bpublish/i,
  /(?:رفع|دفع|نشر)\s+(?:ال)?(?:فرع|فروع|تغيير|تعديل|كود|التزام)|(?:رفع|دفع|نشر)[^\n؟?]{0,30}(?:GitHub|جيت\s?هاب|غيت\s?هاب|origin|الريموت|المستودع\s+البعيد)|طلب\s+(?:ال)?(?:دمج|سحب)|(?:فتح|إنشاء|انشاء|[أا]نشئ|رفع|نشر)\s+(?:الـ?\s?)?PRs?(?![A-Za-z0-9_])/i,
  // The browser check.
  /\bbrowser\b|\bacceptance\b/i,
  /متصفح/,
  // A one-way door, or an override of a rule (CLAUDE.md "Conflicts and one-way doors").
  // 2026-12-12 (Codex review PR 110 F12): plural forms count ("delete both branches", "the shared databases").
  // 2026-12-12 (Codex re-check, PR 110 N13): "Should the list show deleted records?" read as a one-way door. The past
  // form "deleted" describes rows already gone, so it is no approval: only delete, deletes, deleting and deletion count.
  /\b(?:drop|truncate|rotat(?:e|ion|ing)|revok(?:e|ing)|prod(?:uction)?|irreversible|one-way|volume prune|mass delete|override)\b|\bcannot be undone|\bcan['’]t be undone|\bnot recoverable|\bunrecoverable|\bdelet(?:e|es|ing|ion)\b[^\n?]{0,40}\b(?:branch(?:es)?|rows?|data|tables?|databases?|dbs?|volumes?|records?)\b/i,
  // A new dependency or package (CLAUDE.md: "No new dependencies … without asking").
  /\b(?:add|adding|install|installing|introduce|introducing|bump|upgrade)\b[^\n?]{0,40}\b(?:dependenc(?:y|ies)|packages?|librar(?:y|ies)|nuget|npm|pip|crates?|gems?)\b|\bnew (?:dependenc(?:y|ies)|packages?|librar(?:y|ies))\b/i,
  // A migration down or remove.
  /\bmigrations?\b[^\n?]{0,30}\b(?:down|remove|removed|rollback|roll back|revert)\b|\b(?:remove|revert|roll(?:ing)? back|undo)\b[^\n?]{0,30}\bmigrations?\b/i,
  // A git reset, a force-push, a history rewrite.
  /\bgit reset\b|\breset --(?:hard|soft|mixed)\b|\bforce[- ]?push(?:es|ed|ing)?\b|--force(?:-with-lease)?\b|\brebase\b|\bamend\b|\bsquash\b|\bhistory rewrite|\brewrit(?:e|ing) (?:the )?(?:git )?history/i,
  // A git identity that is not set (CLAUDE.md "Commit identity").
  /\b(?:git|commit) identity\b|\buser\.(?:name|email)\b/i,
  // A production or shared database.
  /\bshared (?:dbs?|databases?|branch(?:es)?)\b|\blive (?:dbs?|databases?|data)\b/i,
  // The same, in Arabic (F12: the plural قواعد البيانات too).
  /حذف|إسقاط|اسقاط|مسح|(?:بيئة|خادم|(?:قاعدة|قواعد)\s+بيانات)\s+(?:ال)?إنتاج|الإنتاج(?!ية)|(?:قاعدة|قواعد)\s+(?:ال)?بيانات\s+(?:ال)?مشتركة|تدوير|دفع\s+قسري|إعادة\s+كتابة\s+(?:ال)?(?:سجل|تاريخ)|إعادة\s+تعيين|(?:اعتمادي(?:ة|ات)|حزم(?:ة)?|مكتب(?:ة|ات))\s+جديدة|تثبيت\s+(?:حزمة|مكتبة)|ترحيل|التراجع\s+عن|هوية\s+(?:git|جت|الالتزام)|لا\s+يمكن\s+التراجع|لا\s+رجعة/,
  // A blocker with no safe default.
  /\bblock(?:er|ed|ing)\b|\bno safe default\b|\bcan(?:not|['’]t) (?:go on|continue|proceed|reproduce)\b/i,
  /عائق|لا\s+(?:يوجد|يوجد\s+لها)\s+(?:خيار|افتراض)\s+آمن|لا\s+أستطيع\s+(?:المتابعة|الاستمرار)/,
];
// Marks the workflow prints, looked for on the question's own line.
const ASK_LINE_MARKS = [
  /→\s*PR base\b/,                                                  // the ship brief: `Pushing <branch> → PR base <base>. Approve?`
  /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?![\w.-])/i,      // the browser check's local address
  /🔴|^[\s>*_-]*(?:blocker|عائق)\s*:/i,                             // a blocker's lead
];
// The end list, asked once at the end (notes.mjs ask), looked for in the last 3 lines.
const ASK_LIST_MARKS = [/\[N\d+\][^\n]*·\s*Recommended:/, /^[\s>*_]*END LIST\b/];
// The task timer's marks (this session's pointer: lib/timer-idle.cjs pointerName); null when none can be read.
function timerMarks() {
  try {
    const state = process.env.SANAD_STATE_DIR || path.join(require('os').homedir(), '.claude', 'state');
    const dir = fs.readFileSync(path.join(state, require('./lib/timer-idle.cjs').pointerName(input)), 'utf8').trim();
    return fs.readFileSync(path.join(dir, 'timer.tsv'), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => {
      const [at, kind, ...rest] = l.split('\t');
      return { at: new Date(at), kind, text: rest.join(' ') };
    });
  } catch (e) { return null; }
}
// True while the task's timer shows no code edit yet; any doubt reads as before the code (no block).
function beforeCode() {
  const marks = timerMarks();
  if (!marks) return true;
  return !marks.some((m) => m.kind === 'step' && PAST_PLAN.has(m.text.replace(/^resumed: /, '').trim()));
}
// The plan's own message: its size or LANE line, while no code edit is marked yet or when the size line shows a change.
function planMessage(text) { const t = String(text || ''); return PLAN_TEXT.test(t) && (SIZE_CHANGE.test(t) || beforeCode()); }
// The owner interrupted (F5): his newest typed message came after the timer's last step mark, and since that message no
// code was written and no check was run. Read from the end of the transcript (16 MB at most); any doubt: false.
const OWNER_READ_MAX = 16 * 1024 * 1024;
function ownerSpokeLast() {
  try {
    const marks = timerMarks();
    const steps = marks ? marks.filter((m) => m.kind === 'step' && !Number.isNaN(m.at.getTime())) : [];
    if (!steps.length) return false;
    const stepAt = steps[steps.length - 1].at.getTime();
    const size = fs.statSync(transcriptPath).size;
    const from = Math.max(0, size - OWNER_READ_MAX);
    const buf = Buffer.alloc(size - from);
    const fd = fs.openSync(transcriptPath, 'r');
    try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); }
    const lines = buf.toString('utf8').split(/\r?\n/);
    let work = false;
    for (let i = lines.length - 1; i >= (from > 0 ? 1 : 0); i--) {
      const l = lines[i];
      if (!l || !(l.includes('"tool_use"') || l.includes('"type":"user"') || l.includes('"commandMode":"prompt"'))) continue;
      let e; try { e = JSON.parse(l); } catch (err) { continue; }
      if (e && e.type === 'assistant') {
        const content = e.message && Array.isArray(e.message.content) ? e.message.content : [];
        for (const b of content) {
          if (!b || b.type !== 'tool_use') continue;
          if (scan.EDIT_TOOLS.has(b.name)) work = true;
          else if (scan.SHELL_TOOLS.has(b.name)) {
            const cmd = String((b.input && b.input.command) || '');
            if (scan.hasVerify(cmd) || scan.shellEditPaths(cmd).length) work = true;
          }
        }
        continue;
      }
      if (!scan.humanWords(e)) continue;
      const at = new Date(e.timestamp).getTime();
      return !work && !Number.isNaN(at) && at > stepAt;
    }
    return false;
  } catch (e) { return false; }
}
// 2026-12-12 (Codex re-check, PR 110 F10): a workflow mark covers one question only: the first question sentence at or
// after the sentence that holds the mark (the ship brief's bare "Approve?", the question after a blocker's lead or the
// browser check's address). Every other question sentence on that line needs its own exception word, so
// "Pushing fix → PR base dev. Approve? Rename the helper?" is refused once.
function partAllowed(p) {
  // The mark is found on the whole line, as before; the sentence that holds it is the last one starting at or before it.
  const hits = ASK_LINE_MARKS.map((re) => re.exec(p.line)).filter(Boolean).map((m) => m.index);
  let marked = -1;
  if (hits.length) {
    const at = Math.min(...hits);
    let from = 0;
    p.sentences.forEach((s, i) => { const start = p.line.indexOf(s, from); if (start >= 0) { from = start + s.length; if (start <= at) marked = i; } });
  }
  const covered = marked < 0 ? -1 : p.sentences.findIndex((s, i) => i >= marked && ASK_END.test(s));
  return p.sentences.every((s, i) => i === covered || !ASK_END.test(s) || ASK_WORDS.some((re) => re.test(s)));
}
function askAllowed(text) {
  const t = String(text || '');
  if (planMessage(t)) return true;
  const parts = questionParts(t);
  // 2026-12-12 (Codex review PR 110 F10): each question sentence is judged on its own, so "Shall I push the branch?
  // Should I rename the helper too?" is refused: every question needs its own exception word, or a workflow mark on its line.
  if (parts.length && parts.every(partAllowed)) return true;
  if (lastLines(t).some((l) => ASK_LIST_MARKS.some((re) => re.test(l)))) return true;
  // 2026-12-19 (owner, 1.6.3 item 1): the NOT READY list of this very code (open-points.mjs) is the owner's to answer.
  const ready = readyNow();
  if (ready && ready.state === 'open' && !claimsNowReady(t, ready.record) && require('./lib/ready-check.cjs').showsList(t, ready.record)) return true;
  return beforeCode() || ownerSpokeLast();
}
// The saved ready check of the task's work tree (lib/ready-check.cjs checkNow), read once per stop; null: not known.
let readyKnown;
function readyNow() {
  if (readyKnown === undefined) { try { readyKnown = require('./lib/ready-check.cjs').checkNow(taskFolder()); } catch (e) { readyKnown = null; } }
  return readyKnown;
}
function claimsNowReady(text, record) { try { return require('./lib/ready-check.cjs').claimsReady(text, record); } catch (e) { return false; } }
function jobWaitCommand(job) {
  const waiter = path.join(__dirname, '..', 'skills', 'gate', 'scripts', 'wait-job.mjs').replace(/\\/g, '/');
  if (job.file) return 'node ' + waiter + ' "' + String(job.file).replace(/\\/g, '/') + '"';
  return job.ended ? 'read its result' : 'TaskOutput ' + job.id;
}
try {
  const jobs = Array.isArray(r.openJobs) ? r.openJobs.filter((j) => j && j.id) : [];
  const said = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : '';
  const ask = jobs.length > 0 && (planMessage(said) || (asksUser(said) && askAllowed(said)));
  if (jobs.length && !ask && require('./lib/timer-idle.cjs').taskOpen(input)) {
    let hold = !input.stop_hook_active;
    const count = notesBlockCount((n) => (n >= NOTES_BLOCKS_MAX ? 0 : n + 1), '#job');
    if (count !== null) hold = count < NOTES_BLOCKS_MAX;
    if (hold) {
      const job = jobs.find((j) => !j.ended) || jobs[jobs.length - 1];
      const name = '"' + (job.desc || shownJob(job.command) || job.id) + '" (' + job.id + ')';
      const more = jobs.length > 1 ? ' (' + (jobs.length - 1) + ' more open: ' + jobs.filter((j) => j !== job).map((j) => j.id).join(', ') + ')' : '';
      const wait = jobWaitCommand(job);
      stopBusy = true;
      out({
        decision: 'block',
        reason: (job.ended
          ? 'A background job of this task ended and its result is unread: ' + name + more + '. The task is not done, so do not end the turn: run `' + wait + '` now, read its result, then go on.'
          : 'A background job of this task still runs: ' + name + more + '. The task is not done, so do not end the turn to wait for it: if another part of the task is ready to move, start it now and leave this job in the background; only when none is ready, run `' + wait + '` in the foreground (Bash timeout 600000; run it again while it says the job still runs), read its result, then go on.') +
          ' Stop only for a question the rules allow: at the plan stop, or for a one-way door, a push or PR approval, the browser check or a blocker with no safe default. (SG-WAIT)',
      });
    }
  } else notesBlockCount(() => 0, '#job');
} catch (e) { /* the wait rule is an extra; the stop goes on */ }

// The ask rule (SG-ASK; see ASK_ALLOWED above).
try {
  const last = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : '';
  if (!goOnBlock && asksUser(last) && require('./lib/timer-idle.cjs').taskOpen(input) && !askAllowed(last)) {
    const hash = require('crypto').createHash('sha1').update(last.replace(/\r/g, '').trim()).digest('hex');
    let first = !input.stop_hook_active;
    notesBlockCount((n) => { first = n !== goOnMark(hash); return goOnMark(hash); }, '#ask');
    let hold = first;
    if (hold) {
      const count = notesBlockCount((n) => (n >= NOTES_BLOCKS_MAX ? 0 : n + 1), '#askrun');
      if (count !== null) hold = count < NOTES_BLOCKS_MAX;
    }
    if (hold) {
      const next = path.join(__dirname, '..', 'skills', 'gate', 'scripts', 'sanad.mjs').replace(/\\/g, '/');
      const notes = path.join(__dirname, '..', 'skills', 'gate', 'scripts', 'notes.mjs').replace(/\\/g, '/');
      const repo = taskFolder(), folder = ((readyNow() || {}).notes || '<the notes folder>').replace(/\\/g, '/');
      out({
        decision: 'block',
        reason: 'Your last message ends with a question to the user in the middle of the task, and the task is not done: do not stop to ask it. ' +
          'Take the safe default, record it for the end list (`node ' + notes + ' decide --kind mine --words "<the choice>" --why "<the reason>" --notes <the notes folder>`), ' +
          'and go on with the next step (`node ' + next + ' next' + (repo ? ' --repo "' + repo + '"' : '') + '` prints it). ' +
          'Stop for the user only at the plan stop, or for a one-way door, a push or PR approval, the browser check or a blocker with no safe default: then name it in the question sentence itself. ' +
          'A review note or a broken promise you would leave unfixed is never a safe default: `node ' + openPoints() + ' show --repo "' + (repo || '<the repository>') + '" --notes "' + folder + '"` prints that question. (SG-ASK)',
      });
    }
  } else notesBlockCount(() => 0, '#askrun');
} catch (e) { /* the ask rule is an extra; the stop goes on */ }
function openPoints() { return path.join(__dirname, '..', 'skills', 'gate', 'scripts', 'open-points.mjs').replace(/\\/g, '/'); }

// The ready rule (SG-READY, 2026-12-19, owner, 1.6.3 item 1): "Sanad says 'ready' only when every reviewer and the promise
// check pass on the final code. If any still fails, it says 'not ready', lists each open point in one line, and asks me
// whether to fix or accept each." In the trial the builder typed "the change is ready" by hand while the promise check had 8
// breaks, so the tools' own refusals never ran. Inside a Sanad task, once code is written, a final text that claims ready
// (lib/ready-check.cjs claimsReady: English or Arabic, not negated) is held until the saved check of this very code says
// nothing is open (checkNow); so is one that says not ready while points are open and does not show their list.
// Which wins: SG-WAIT, SG-GO-ON and SG-ASK come first (they hold the same stop for an earlier step); then this rule, before
// every exit below (a verified stop included). It only holds a text: it lets nothing through, and the push and publish
// guards are not touched. The same 5-in-a-row count as the locks above (key '#ready'); no release for the same text, for a
// claim does not become true by saying it twice. No task, no notes folder, or any error: no block.
try {
  const last = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : '';
  const lib = require('./lib/ready-check.cjs');
  let claims = lib.claimsReady(last), denies = !claims && lib.saysNotReady(last);
  let why = '';
  if ((claims || denies) && require('./lib/timer-idle.cjs').taskOpen(input) && !beforeCode()) {
    const now = readyNow();
    // A point's own words ("Ready button disappears") in the list are no claim; the text around the list still is.
    if (claims && now && now.state === 'open' && !lib.claimsReady(last, now.record)) { claims = false; denies = true; }
    const run = now && now.notes ? '`node ' + openPoints() + ' show --repo "' + taskFolder() + '" --notes "' + now.notes.replace(/\\/g, '/') + '"`' : '';
    if (claims && now && now.state === 'stale') why = 'Your last message says the change is ready, and ' + now.why + '. Run ' + run + ' and do what it prints.';
    else if (claims && now && now.state === 'open') {
      const points = now.record.points.map((x, i) => '\n' + (i + 1) + '. ' + String(x && x.line || '').slice(0, 220)).slice(0, 20).join('');
      why = 'Your last message says the change is ready, and it is not: ' + (now.record.run && now.record.run.length ? 'something still has to run on the final code (' + now.record.run.map(String).join('; ').slice(0, 600) + ').' : now.record.points.length + ' point(s) still fail on the final code:' + points + '\n') +
        ' Fix what the ticket covers; for a point you would leave open, send the owner the NOT READY list that ' + run + ' prints (fix or accept?), and do not say ready.';
    } else if (claims && now && now.state === 'ready' && scan.openNotesAfter(r, last).length) why = 'Your last message says the change is ready, and a review note is open again since the last ready check. Run ' + run + ' and do what it prints.';
    else if (denies && now && now.state === 'open' && now.record.points.length && !(now.record.run && now.record.run.length) && !lib.showsList(last, now.record)) why = 'Your last message says not ready without the list of the open points. Send the lines ' + run + ' prints between its marks, in the owner\'s language: each point on its own numbered line, the list id, and the question fix or accept.';
  }
  if (why) {
    let hold = !input.stop_hook_active;
    const count = notesBlockCount((n) => (n >= NOTES_BLOCKS_MAX ? 0 : n + 1), '#ready');
    if (count !== null) hold = count < NOTES_BLOCKS_MAX;
    if (hold) out({ decision: 'block', reason: why + ' (SG-READY)' });
  } else notesBlockCount(() => 0, '#ready');
} catch (e) { /* the ready rule is an extra; the stop goes on */ }
function shownJob(command) { const c = String(command || '').replace(/\s+/g, ' ').trim(); return c.length > 120 ? c.slice(0, 117) + '…' : c; }

// Review (2026-12-08, Codex): a session with a passing run and no edit of its own goes on to the git judge (direction 2,
// below): a script it ran may have changed tracked code after that run. With no passing run, nothing to compare.
if (r.lastEdit === -1 && !(r.lastVerify > -1)) allow();

// 2026-12-15 (owner, 1.5.0 item 20): "The stop gate stays silent until the task has a code change." In a Sanad task, at
// the plan stop and before any code, a branch switch at the task's start rewrote files, git saw them changed, and the stop
// printed "code changed after the last passing build/test". While a Sanad task is open and every change this session made
// is a git move ('<git>', '<git-remote>': a switch, a pull, a merge), with no code file written by the session or a helper,
// no generated write, no failed or uncollected run after it and no pass claim in the final text, the stop passes silently.
// The first code write brings back every rule below. The rules above (SG-WAIT, SG-ASK, the notes lock, SG-GO-ON) still
// run, and the push guard still asks for passing evidence. Any doubt: the gate runs in full.
// 2026-12-16 (Codex review PR 113, family 18; owner: "simplify how, never reduce what"): judged by the result, not by
// the git commands' words: the hook's folder and every folder a git move changed (syncMoves) are clean of code and at a
// remote branch tip (atRemoteTip). Any doubt (no folder, a git error, the time budget spent) is the whole gate. Checked
// below, once cleanOfCode's table is set.
// 2026-12-16 (Codex check f1c, family 18): every folder of every git move the scanner kept (editPaths: a cherry-pick or a
// stash pop is no sync), and only full paths (with the drive letter on Windows): a relative or drive-less folder is a doubt.
// 2026-12-17 (Codex review PR 113, round 4, finding 3): only before any check ran (passed, failed or still running); after
// one, main's rules judge.
function noTaskCodeYet() {
  if (r.lastVerify > -1 || r.lastFailedVerify > -1 || r.lastPendingVerify > -1 || r.lastEdit === -1 || !/^<git(?:-remote)?>$/.test(String(r.lastEditPath || ''))) return false;
  if ((r.ownCodeWrite ?? -1) !== -1 || (r.lastNonGitEdit ?? -1) !== -1) return false;
  if ((r.lastFailedVerifyStop ?? r.lastFailedVerify) > r.lastEdit || (r.lastPendingVerifyStop ?? r.lastPendingVerify) > r.lastEdit) return false;
  if ((r.lastRunningHelper ?? -1) !== -1 && (r.lastRunningHelper ?? -1) > r.lastEdit) return false;
  if (claimsNow()) return false;
  if (require('./lib/timer-idle.cjs').taskOpen(input) !== true) return false;
  const deadline = Date.now() + SYNC_BUDGET_MS;
  const read = (args, dir, raw) => { const left = deadline - Date.now(); return left > 0 ? gitRead(args, dir, left, raw) : null; };
  if ((r.editPathsCut ?? 0) !== -1 || !Array.isArray(r.editPaths)) return false;
  const moved = r.editPaths.filter((e) => /^<git(?:-remote)?>$/.test(String(e && e.path)));
  const dirs = [...new Set([input.cwd, ...(Array.isArray(r.syncMoves) ? r.syncMoves : []).map((m) => m && m.repo), ...moved.map((e) => e.dir)])];
  return dirs.every((dir) => fullFolder(dir) && cleanOfCode(dir, read) && atRemoteTip(dir, read));
}
// A folder named in full: absolute, and on Windows with its drive letter (`\work` or `/work` lands on whatever drive
// the hook runs on).
function fullFolder(dir) {
  return typeof dir === 'string' && (process.platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(dir) : path.isAbsolute(dir));
}
// 2026-12-16 (Codex check f1c, family 18): the git-move memos below read a folder as main does (any folder named), except
// that on Windows a folder without its drive letter is never read.
function memoFolder(dir) {
  return typeof dir === 'string' && !!dir && (process.platform !== 'win32' || /^[A-Za-z]:[\\/]/.test(dir));
}

// Same-tree memo. A git switch/pull/merge counts as a change, but when the
// folder it changed is clean and its tree is byte-identical to a tree a passing
// source-bound evidence check verified, nothing new exists to verify. A tree id
// names the content, so the same tree in another worktree or clone is the same
// code (2026-11-05: a checkout of the tested commit in the main folder kept
// asking for a rerun). Any git error → no memo.
// raw: the output as git wrote it (a `-z` list, whose first line may start with a space).
function gitRead(args, cwd, timeout = 8000, raw = false) {
  try {
    const text = require('child_process').execFileSync('git', args, { cwd: cwd || input.cwd || process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.min(8000, timeout), windowsHide: true });
    return raw ? text : text.trim();
  } catch (e) { return null; }
}
let verifiedTree = '';
function verifiedTreeCheckedOut() {
  const trees = new Set(Array.isArray(r.passedTrees) ? r.passedTrees : []);
  const s = r.completedCheck && r.completedCheck.source;
  if (s && /^[0-9a-f]{40,64}$/i.test(String(s.treeAfter || ''))) trees.add(s.treeAfter);
  if (!trees.size) return false;
  const dir = r.lastGitRepo || input.cwd || process.cwd();
  if (gitRead(['status', '--porcelain'], dir) !== '') return false;        // null (error) or dirty: no memo
  const tree = gitRead(['rev-parse', 'HEAD^{tree}'], dir);
  if (!tree || !trees.has(tree)) return false;
  verifiedTree = tree;
  return true;
}
// Remote-ref memo. A move to a fetched remote ref (`git checkout --detach FETCH_HEAD`,
// `git switch --detach origin/staging`) after every other change, in a folder left
// clean, only shows upstream code: nothing new exists to verify (2026-11-09: reading
// the newest staging in the main folder asked for a build). Any git error → no memo.
function remoteRefsOnly() {
  const moves = Array.isArray(r.remoteCheckouts) ? r.remoteCheckouts : [];
  if (r.lastEditPath !== '<git-remote>' || !moves.length) return false;
  return [...new Set(moves.map((m) => m.repo))].every((dir) => memoFolder(dir) && gitRead(['status', '--porcelain'], dir) === '');
}
// Remote-tip memo (2026-11-14). Git syncs (switch, pull, merge, reset, checkout) after every other change,
// each folder left clean (no staged, unstaged or untracked file) with HEAD's tree equal to a remote branch
// tip's tree, only brought in upstream code: nothing of this session's own to verify (a clean
// `git switch -q main && git pull -q` asked for a build). A fetched-ref move there needs a clean folder,
// as above. A merge with local commits, a local-only branch or a dirty folder matches no tip. Any git
// error, an unknown folder or the time budget spent → no memo (the stop hook has 20 s in all).
// Clean means clean of code (2026-11-17): the folder is judged at the stop, and a prose file edited after
// the sync (README.md, which obliges no check) made it dirty, so the earlier switch read as a change. A
// changed, staged, deleted, renamed or new file counts only when it is a code file: the rule for edits,
// applied to its name inside the repository, wherever the repository is. A submodule, or a folder git
// reports whole (a repository inside it), is never prose. A line of a kind not known here → not clean.
const SYNC_BUDGET_MS = 5000;
const STATUS_FIELDS = new Map([['1', 8], ['2', 9], ['u', 10], ['?', 1]]);   // git status --porcelain=v2: the fields before the name
function cleanOfCode(dir, read) {
  const text = read(['--no-optional-locks', 'status', '--porcelain=v2', '-z', '--untracked-files=all'], dir, true);
  if (text === null) return false;
  const lines = text.split('\0');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i] || lines[i].startsWith('# ')) continue;                  // a header line (`# stash <n>` with status.showStash)
    const fields = lines[i].split(' ');
    const before = STATUS_FIELDS.get(fields[0]);
    if (!before || fields.length <= before) return false;
    if (before > 1 && fields[2] !== 'N...') return false;                  // a submodule
    const names = [fields.slice(before).join(' ')];
    if (fields[0] === '2') names.push(lines[++i] || '');                   // a rename or copy: the old name follows
    if (names.some((name) => !name || /[\\/]$/.test(name) || scan.isCodePath('repo/' + name))) return false;
  }
  return true;
}
function syncedToRemoteTips() {
  // An unexpected error keeps the old rule (the sync counts as a change), never a silent allow (2026-11-14).
  try { return syncsAtRemoteTips(); } catch (e) { return false; }
}
function syncsAtRemoteTips() {
  const moves = Array.isArray(r.syncMoves) ? r.syncMoves : [];
  if (!/^<git(?:-remote)?>$/.test(r.lastEditPath) || !moves.length) return false;
  const deadline = Date.now() + SYNC_BUDGET_MS;
  const read = (args, dir, raw) => { const left = deadline - Date.now(); return left > 0 ? gitRead(args, dir, left, raw) : null; };
  const folders = new Map();   // folder -> a move there was not to a fetched ref, so it must be at a remote tip
  for (const m of moves) {
    if (!m || !memoFolder(m.repo)) return false;
    folders.set(m.repo, folders.get(m.repo) === true || m.remote !== true);
  }
  for (const [dir, needsTip] of folders) {
    if (!cleanOfCode(dir, read)) return false;
    if (needsTip && !atRemoteTip(dir, read)) return false;
  }
  return true;
}
// HEAD's tree is the tree of a remote branch tip.
function atRemoteTip(dir, read) {
  const tree = read(['rev-parse', '--verify', '-q', 'HEAD^{tree}'], dir);
  if (!tree || !/^[0-9a-f]{40,64}$/i.test(tree)) return false;
  const tips = read(['for-each-ref', '--format=%(tree)', 'refs/remotes'], dir);
  return !!tips && tips.split(/\r?\n/).includes(tree);
}
// The "no task code yet" silence (1.5.0 item 20; family 18 above), run here: cleanOfCode's table is set from this line on.
try { if (noTaskCodeYet()) allow(); } catch (e) { /* the gate runs in full */ }
// The git judge (2026-12-08, owner, install scope part 3: "no false alerts on my screen"). The scanner counts a write of
// any code path as an edit, wherever it lands: an install script or a notes rewrite in the handoff folder held three
// stops, and a stop after the round job had run the tests on the same tree still said "code changed after the last
// passing build/test". The stop gate now asks git whether a tracked code file of the task's repository changed since
// the last passing run it can see (round receipts included):
//  1. The scanner says unverified, with no failed and no pending run since the last passing one: when every code file
//     this session wrote since that run lies outside every repository (one it wrote inside a repository is a real edit,
//     tracked or new), and no tracked code file of the task's repositories (each one the session wrote in, and the
//     task's folder) changed since that run started (the session's start when none passed), the stop is verified. A
//     write with no file name (a script fed a heredoc, a git move) is judged by the repository of the folder it ran in.
//  2. The scanner saw no edit after the last passing run (or none at all): when a tracked code file of the task's
//     repositories (the last edit's and the passing run's) changed after the run's result (and by the session's newest
//     entry), something edited it unseen (a script, a helper, an editor): the same block as an edit, naming the file.
//     Not after a git move the memos above took.
// Untracked files no write of this session names never count (another tool's output, a helper script). Any doubt (no
// time, a path or a folder that cannot be placed, a git error, the time budget spent) keeps the scanner's verdict:
// never an allow by error.
const JUDGE_BUDGET_MS = 5000, JUDGE_SLACK_MS = 2000;
const NO_NAME = /^<[a-z-]+>$/;                 // '<git>', '<git-remote>', '<generated>': a change with no file name
const OUTSIDE = '<outside>';
let judgeDeadline = 0;
function judgeRead(args, dir, raw) {
  if (!judgeDeadline) judgeDeadline = Date.now() + JUDGE_BUDGET_MS;
  const left = judgeDeadline - Date.now();
  return left > 0 ? gitRead(args, dir, left, raw) : null;
}
// A path in one spelling (forward slashes; Git Bash's /c/ as C:/; ~ as the home folder); '' when it holds a variable.
function plainPath(p) {
  let s = String(p || '').trim().replace(/^["']+|["']+$/g, '').replace(/\\/g, '/');
  if (process.platform === 'win32') s = s.replace(/^\/([A-Za-z])(?=\/|$)/, '$1:');
  if (/^~(?=\/|$)/.test(s)) s = require('os').homedir().replace(/\\/g, '/') + s.slice(1);
  return /[$%`]/.test(s) ? '' : s;
}
const absolute = (s) => /^(?:[A-Za-z]:\/|\/)/.test(s);
// The repository that holds a folder: the nearest folder at or above it with a .git entry (a work tree, a linked
// worktree, a submodule). OUTSIDE when the folder exists and none above it has one; '' when that cannot be known.
function repoAbove(dir) {
  try {
    const start = path.resolve(dir), exists = fs.existsSync(start);
    for (let d = start, i = 0; i < 64; i++) {
      if (fs.existsSync(path.join(d, '.git'))) return d.replace(/\\/g, '/');
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
    return exists ? OUTSIDE : '';
  } catch (e) { return ''; }
}
// A path the scanner credited, with the folder its command ran in: { file?, repo } (repo: a folder, OUTSIDE or ''), or
// null when it cannot be placed (a variable, a relative name with no known folder).
function placeWrite(e) {
  const dir = plainPath(e && e.dir);
  if (NO_NAME.test(String((e && e.path) || ''))) return dir && absolute(dir) ? { repo: repoAbove(dir) } : null;
  const p = plainPath(e && e.path);
  const file = !p ? '' : absolute(p) ? p : dir && absolute(dir) ? dir.replace(/\/+$/, '') + '/' + p : '';
  return file ? { file: path.resolve(file), repo: repoAbove(path.dirname(path.resolve(file))) } : null;
}
// The time a file that is gone was removed at the latest: its nearest folder's last change (removing a file changes it).
function goneAt(top, name, times) {
  const parts = name.split('/');
  for (parts.pop(); ; parts.pop()) {
    const rel = parts.join('/');
    if (times.has(rel)) return times.get(rel);
    try { const ms = fs.statSync(rel ? path.join(top, rel) : top).mtimeMs; times.set(rel, ms); return ms; } catch (e) { if (!parts.length) return undefined; }
  }
}
// The newest tracked code file of a repository changed after `after` (and not after `until`, when given), or gone since:
// { file, ms }; null for none; undefined when git, the disk or the time budget cannot tell. A sparse-checkout entry
// (not on disk by design) and a submodule (its own repository) are left out.
function trackedChange(top, after, until) {
  const text = judgeRead(['--no-optional-locks', 'ls-files', '-z', '-t'], top, true);
  if (text === null) return undefined;
  const times = new Map();
  let newest = null;
  for (const item of text.split('\0')) {
    if (!item) continue;
    if (Date.now() > judgeDeadline) return undefined;
    const name = item.slice(2);
    if (item[0] === 'S' || item[1] !== ' ' || !name || !scan.isCodePath('repo/' + name)) continue;
    let ms;
    try {
      const s = fs.statSync(path.join(top, name));
      if (s.isDirectory()) continue;
      ms = s.mtimeMs;
    } catch (e) {
      if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) return undefined;
      ms = goneAt(top, name, times);
      if (ms === undefined) return undefined;
    }
    if (ms > after && !(until !== undefined && ms > until) && (!newest || ms > newest.ms)) newest = { file: top + '/' + name, ms };
  }
  // Review (2026-12-08, Codex): a file removed from the index too (git rm, staged or committed) is no longer listed above.
  // The code files gone since HEAD and since the tree the last passing run checked here are judged by their folder's time.
  const same = (a, b) => String(a || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === String(b || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const tested = (Array.isArray(r.passingReceipts) ? r.passingReceipts : []).filter((x) => x && same(x.toplevel, top) && /^[0-9a-f]{40,64}$/i.test(String(x.treeAfter || ''))).pop();
  for (const base of ['HEAD', ...(tested ? [tested.treeAfter] : [])]) {
    const gone = judgeRead(['--no-optional-locks', 'diff', '--no-renames', '--name-only', '-z', '--diff-filter=D', base], top, true);
    if (gone === null && Date.now() >= judgeDeadline) return undefined;     // the time budget ran out: unknown
    if (gone === null) continue;   // no HEAD yet, or a tested tree git has pruned: the other base still counts
    for (const name of gone.split('\0')) {
      if (!name || !scan.isCodePath('repo/' + name) || fs.existsSync(path.join(top, name))) continue;
      const ms = goneAt(top, name, times);
      if (ms === undefined) return undefined;
      if (ms > after && !(until !== undefined && ms > until) && (!newest || ms > newest.ms)) newest = { file: top + '/' + name, ms };
    }
  }
  return newest;
}
// Direction 1: { verified, inside, changed }. verified: git and the disk show that nothing of code changed since the
// last passing run, in every repository the task wrote in and in the task's folder. inside: the newest code file this
// session wrote inside a repository since that run ({ file, repo }): a real edit, tracked or new (a new source file with
// no test run after it still alerts), the one a block names. changed: else, the tracked code file git found changed
// since that run ({ file, ms, repo }: a script that edited it). Before, the block named the newest write anywhere: an
// install script in the handoff folder. An untracked helper script outside every repository is never code edited.
function judgeWrites() {
  const verdict = { verified: false, inside: null, changed: null };
  try {
    if (!Array.isArray(r.editPaths)) return verdict;
    const repos = new Set();
    let unknown = false, newest = -Infinity;
    for (const e of r.editPaths) {
      if (!e) continue;
      const since = e.seq > r.lastVerify, w = placeWrite(e);
      // A write with no file name, run in a folder outside every repository, can land anywhere.
      if (!w || !w.repo || (!w.file && w.repo === OUTSIDE)) { if (since) unknown = true; continue; }
      if (w.repo === OUTSIDE) continue;
      repos.add(w.repo);                                   // a repository the task wrote in: git decides there
      if (since && w.file && fs.existsSync(w.file) && e.seq >= newest) { newest = e.seq; verdict.inside = { file: w.file.replace(/\\/g, '/'), repo: w.repo }; }
    }
    if (unknown || verdict.inside) return verdict;
    if ((r.lastFailedVerifyStop ?? r.lastFailedVerify) > r.lastVerify || (r.lastPendingVerifyStop ?? r.lastPendingVerify) > r.lastVerify ||
        (r.lastStuckVerifyStop ?? -1) > r.lastVerify) return verdict;
    const after = Date.parse(String((r.lastVerify > -1 ? r.lastVerifyStartAt : r.sessionStartAt) || ''));
    if (!Number.isFinite(after) || (r.editPathsCut ?? -1) > r.lastVerify) return verdict;
    const task = plainPath(taskFolder());
    if (!task || !absolute(task)) return verdict;
    const top = repoAbove(task);
    if (!top) return verdict;
    if (top !== OUTSIDE) repos.add(top);
    for (const repo of repos) {
      const found = trackedChange(repo, after);
      if (found === undefined) return verdict;
      if (found) { verdict.changed = { ...found, repo }; return verdict; }
    }
    verdict.verified = true;
    return verdict;
  } catch (e) { return { verified: false, inside: null, changed: null }; }
}
// The task's own repositories for direction 2: the one the last edit landed in, and the one the last passing run checked
// (review 2026-12-08, Codex: tests passed in A, the last named edit was in B, a script then changed A). Never the
// session's folder alone: other sessions work there too.
function taskRepos() {
  const p = String(r.lastEditPath || ''), dir = plainPath(r.lastEditDir), tops = new Set();
  let start = '';
  if (/^<git(?:-remote)?>$/.test(p)) start = plainPath(r.lastGitRepo) || dir;
  else if (NO_NAME.test(p)) start = dir;
  else if (p) { const w = placeWrite({ path: p, dir }); start = w && w.file ? path.dirname(w.file) : ''; }
  if (start && absolute(plainPath(start))) tops.add(repoAbove(start));
  const seen = plainPath(r.completedCheck && r.completedCheck.source && r.completedCheck.source.toplevel);
  if (seen && absolute(seen) && fs.existsSync(seen)) tops.add(repoAbove(seen));
  // The folder the last passing run ran in (its `cd`), and every repository this session wrote in.
  const ran = plainPath(r.lastVerifyDir);
  if (ran && absolute(ran)) tops.add(repoAbove(ran));
  for (const e of Array.isArray(r.editPaths) ? r.editPaths : []) { const w = placeWrite(e); if (w && w.repo) tops.add(w.repo); }
  return [...tops].filter((t) => t && t !== OUTSIDE);
}
// Direction 2: the tracked code file that changed unseen after the last passing run's result, or null. Only after a
// command or an agent this session launched after that result (callAfterVerifyAt): a change with none (a file whose
// time on disk is later than a log's own times, the user's editor) is no unseen edit of this session. Asked once per stop.
let gitChangeKnown;
function gitSaysChanged() { return gitChangeKnown === undefined ? (gitChangeKnown = findGitChange()) : gitChangeKnown; }
function findGitChange() {
  try {
    if (!(r.lastVerify > -1) || r.lastEdit > r.lastVerify) return null;
    const after = Math.max(Date.parse(String(r.lastVerifyAt || '')), Date.parse(String(r.callAfterVerifyAt || '')));
    const until = Date.parse(String(r.lastEntryAt || ''));
    if (!Number.isFinite(after) || !Number.isFinite(until)) return null;
    for (const top of taskRepos()) {
      const found = trackedChange(top, after, until + JUDGE_SLACK_MS);
      if (found) return { ...found, repo: top };
    }
    return null;
  } catch (e) { return null; }
}

const remoteOnly = remoteRefsOnly();
if (remoteOnly && (r.lastNonRemoteEdit ?? -1) === -1) allow();             // no code change of its own this session
const treeVerified = !remoteOnly && r.lastEditPath === '<git>' && verifiedTreeCheckedOut();
let lastEdit = remoteOnly ? r.lastNonRemoteEdit : treeVerified ? r.lastNonGitEdit : r.lastEdit;
// Checked only when it can move the last change earlier than the memos above did.
const synced = typeof r.lastNonSyncEdit === 'number' && r.lastNonSyncEdit < lastEdit && syncedToRemoteTips();
if (synced && r.lastNonSyncEdit === -1) allow();                            // no code change of its own this session
if (synced) lastEdit = r.lastNonSyncEdit;
const memo = synced ? ' The last change only synced clean folders to remote branch tips, so it needs no rerun.'
  : treeVerified ? ' The checked-out tree is identical to one a passing evidence check verified (' + verifiedTree.slice(0, 12) + '), so the git-only change needs no rerun.'
  : remoteOnly ? ' The last change only moved a clean folder to a fetched remote ref, so it needs no rerun.' : '';

// No edit of its own, and git shows no tracked code file changed after the last passing run: as before, nothing to judge.
if (r.lastEdit === -1 && !gitSaysChanged()) allow();
// A failure declared with `PROBE EXPECTED:` (a review probe that proves someone
// else's bug) does not block the stop; the push guard still counts it.
const failedAfterEdit = r.lastEdit !== -1 && (r.lastFailedVerifyStop ?? r.lastFailedVerify) > lastEdit;
// Only a background command can still be running at a stop (see transcript-scan.js).
const pendingAfterEdit = r.lastEdit !== -1 && (r.lastPendingVerifyStop ?? r.lastPendingVerify) > lastEdit;
// Direction 2 of the git judge (above): a tracked code file a command changed unseen after the last passing run.
const gitChange = !failedAfterEdit && !pendingAfterEdit && r.lastVerify > lastEdit ? gitSaysChanged() : null;
if (!failedAfterEdit && !pendingAfterEdit && lastEdit === -1 && !gitChange) {
  out({ systemMessage: 'No code change since the last passing evidence check.' + memo });
}
if (!failedAfterEdit && !pendingAfterEdit && r.lastVerify > lastEdit && !gitChange) {
  out({ systemMessage: 'A verification command completed successfully after the last code edit.' + memo + ' This is not the full Definition-of-Done: finish /gate with behavior evidence before /ship.' });
}
// A red-proof run whose green run passed on the tree after the last edit, while the proof itself failed (NOT
// RED, a break not caught): the tests ran green, so no test run is missing (2026-11-15). The push guard still
// counts the failed proof (see transcript-scan.js "Red-proof runs").
if (!failedAfterEdit && !pendingAfterEdit && (r.lastGreenProof ?? -1) > lastEdit && !gitChange) {
  out({ systemMessage: 'The tests ran green after the last code edit (a red-proof green run), but the proof itself did not hold (NOT RED, or a break not caught or invalid: see its RED-PROOF line).' + memo + ' Fix the tests and prove again: the push guard still counts the failed proof.' });
}
// 2026-12-11 (owner, PR 1 item 5): a declared probe was meant to fail, so its stop is no claim lock (SG-CLAIM) either.
if (!failedAfterEdit && !pendingAfterEdit && r.lastProbeFailure > lastEdit && !gitChange) {
  out({ systemMessage: 'Declared review probe(s) failed as expected. That is evidence about the code under review, not verification of your own change; the push guard still refuses while they fail.' });
}
// A helper agent of the current work is still working (launched after the last passing check, even
// before the change, as a Test designer is): the task goes on when it reports, so the stop waits for
// it instead of asking for a check that cannot run yet (2026-11-06). Its finish brings the next stop
// back to this gate. A helper launched before a later passing check belongs to older work.
// 2026-12-11 (owner, PR 1 item 5): "No SG-FAILED, SG-CLAIM or SG-UNVERIFIED message while a helper is still editing." The
// stop passes quietly while such a helper runs, also after a failed or uncollected run and with a pass claim: its finish
// brings the gate back with the whole rule. The wait rule (SG-WAIT, above) still comes first.
// 2026-12-12 (Codex review PR 109 F25): lastRunningHelper is a running helper's newest code edit when later than its
// launch, so a helper launched before the pass that edits after it keeps the stop waiting too.
if ((r.lastRunningHelper ?? -1) > r.lastVerify) {
  stopBusy = true;
  out({ systemMessage: 'A helper for this work is still running; the build/test check follows when its result is in.' });
}

// The check that blocks, named, so it is found at once (2026-11-06: hunting an unnamed one cost ~20 min).
function shown(command) { const c = String(command || '').replace(/\s+/g, ' ').trim(); return c ? (c.length > 160 ? c.slice(0, 157) + '…' : c) : 'unknown'; }
// The edit that is owed, named too. Once the syncs after it are credited (the remote-tip memo), the owed edit
// is an earlier one: blaming the git change there sent the author after the wrong cause (2026-11-17).
// The git judge (above) names the change a block is for: one git found after the last passing run (direction 2) with
// its own repository; else, with no memo and no git move last, the newest code file written inside a repository since
// that run, or the tracked code file git found changed since then (not a script or notes written outside every
// repository, and not the session's folder for a file written by a relative path). It is "the last edit" when this
// session wrote that file itself after the last passing run.
let judged = null;
const judge = () => judged || (judged = judgeWrites());
const named = gitChange ? null : !memo && !/^<git(?:-remote)?>$/.test(String(r.lastEditPath || '')) ? judge().inside || judge().changed : null;
const sameFile = (a, b) => String(a || '').replace(/\\/g, '/').toLowerCase() === String(b || '').replace(/\\/g, '/').toLowerCase();
const ownWrite = named && (Array.isArray(r.editPaths) ? r.editPaths : []).some((e) => { if (!(e && e.seq > r.lastVerify)) return false; const w = placeWrite(e); return !!(w && w.file && sameFile(w.file, named.file)); });
const owed = gitChange ? gitChange.file : named ? named.file : synced ? String(r.lastNonSyncEditPath || '') : lastEdit === r.lastNonSyncEdit ? String(r.lastNonSyncEditPath || r.lastEditPath || '') : r.lastEditPath;
// A file git found is not called the session's own edit unless this session wrote it: a script, or someone else, may have.
const file = gitChange ? ' (' + path.basename(owed) + ' in ' + gitChange.repo + ': git shows it changed after the last passing run)'
  : named && ownWrite ? ' (last edit: ' + path.basename(owed) + ', in ' + named.repo + ')'
  : named ? ' (' + path.basename(owed) + ' in ' + named.repo + ': git shows it changed ' + (r.lastVerify > -1 ? 'since the last passing run began' : 'in this session') + ')'
  : /^<git(?:-remote)?>$/.test(owed) ? ' (last change: a git merge/reset/switch/stash)' : owed && owed !== '<generated>' ? ' (last edit: ' + path.basename(owed) + (taskFolder() ? ', in ' + taskFolder() : '') + ')' : '';

// A live background check of the current work, and nothing failed: its finish notice brings the next
// stop back to this gate, so the stop waits instead of blocking. Blocking here only made every status
// reply during a remote suite repeat "still running" (2026-11-07). It is still not a passing result.
// A run no notice can bring back (finished without an exit code, or no task id) still blocks.
const stuckAfterEdit = (r.lastStuckVerifyStop ?? -1) > lastEdit;
if (!failedAfterEdit && pendingAfterEdit && !stuckAfterEdit) {
  claimBlock('a build/test for this work is still running in the background and has not passed yet');
  stopBusy = true;
  out({ systemMessage: 'A build/test for this work is still running in the background: `' + shown(r.lastPendingVerifyStopCommand) + '`. Not verified yet; this check runs again when it finishes.' });
}

// The exit of a stop that is not blocked again: the claim lock first, then the warning.
function warnUnverified() {
  claimBlock(failedAfterEdit ? 'the last build/test after your code edit failed' : pendingAfterEdit ? 'a verification command\'s result was never collected' : 'code changed after the last passing build/test');
  out({
    systemMessage: failedAfterEdit
      ? '⛔ Gate NOT verified: the last build/test after your code edit FAILED. Run /gate before shipping.'
      : pendingAfterEdit ? '⛔ Gate NOT verified: a verification command\'s result was never collected. Collect it or rerun the check before shipping.'
      : '⛔ Gate NOT verified: code changed after the last passing build/test. Run /gate before shipping.',
  });
}
// Direction 1 of the git judge (above): what was written since the last passing run is no code of a repository.
if (!failedAfterEdit && !pendingAfterEdit && !gitChange && judge().verified) {
  out({ systemMessage: (r.lastVerify > -1 ? 'Git shows no tracked code file changed since the last passing build/test' : 'Git shows no tracked code file changed in this session') +
    ': what was written since (notes, scripts) lies outside the repositories, so there is no code to rerun.' + memo });
}
if (input.stop_hook_active) warnUnverified();

// One block per unverified change (2026-11-19). The block below came back on every new stop while the same
// change stayed unverified: 21 identical blocks hit question turns in one day. The gate now remembers the
// change it blocked: the session, the transcript, the last edit's number and file, the state (failed, pending
// or none) and that check's number and command. The memory is kept in the count file of the notes lock, under
// a third suffix ('#once'). The same change again takes the exit above: the claim lock still holds a pass claim
// or a push command, any other text passes with the warning. A new edit, a new failed run or a new lost check
// is another change and blocks once again.
// The memory can never open the gate by mistake: a file that cannot be read or written, a broken entry, or a
// transcript with no state folder (a test transcript) gives no memory, and the gate blocks as before.
const ONCE_SUFFIX = '#once', ONCE_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
function onceKey() { return String(input.session_id || transcriptPath).toLowerCase() + ONCE_SUFFIX; }
// The unverified change as one text; any difference is another change. '' when it has no number to name it.
function unverifiedChange() {
  const state = failedAfterEdit ? 'failed' : pendingAfterEdit ? 'pending' : 'none';
  const check = failedAfterEdit ? [r.lastFailedVerifyStop ?? r.lastFailedVerify, r.lastFailedVerifyStopCommand]
    : pendingAfterEdit ? [r.lastStuckVerifyStop, r.lastStuckVerifyStopCommand] : [-1, ''];
  if (!Number.isFinite(lastEdit) || !Number.isFinite(check[0])) return '';   // a number may hold a fraction (10.001)
  // A change git found (direction 2) is the same change only at the same time on disk.
  return JSON.stringify([path.resolve(transcriptPath).toLowerCase(), lastEdit, String(owed || ''), state, check[0], String(check[1] || ''), ...(gitChange ? [gitChange.ms] : [])]);
}
// True only when this session was already blocked for exactly this change.
function blockedBefore(change) {
  try {
    if (!change || typeof scan.claimsReview !== 'function' || !scan.stateAllowed(transcriptPath)) return false;
    const kept = JSON.parse(fs.readFileSync(path.join(scan.stateFolder(), NOTES_BLOCKS_FILE), 'utf8'))[onceKey()];
    return !!kept && typeof kept === 'object' && kept.change === change;
  } catch (e) { return false; }
}
// Keeps the change this stop is blocked for. Any error keeps nothing, so the next stop blocks again.
function rememberBlock(change) {
  try {
    if (!change || !scan.stateAllowed(transcriptPath)) return;
    const stateFile = path.join(scan.stateFolder(), NOTES_BLOCKS_FILE), now = Date.now();
    let all = {};
    try { all = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch (e) { all = {}; }
    if (!all || typeof all !== 'object' || Array.isArray(all)) all = {};
    // The memory of a session that ended long ago is dropped, so the file stays small.
    for (const k of Object.keys(all)) if (k.endsWith(ONCE_SUFFIX) && !(all[k] && now - all[k].at < ONCE_KEEP_MS)) delete all[k];
    all[onceKey()] = { change, at: now };
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(all));
  } catch (e) { /* no memory: the next stop blocks again */ }
}
const change = unverifiedChange();
// A stop that claims a pass or hands over a push command never uses the memory: it takes the main block every time.
function claimsNow() {
  try {
    const text = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : null;
    return text !== null ? scan.claimsReview(text) : r.turnClaim === true;
  } catch (e) { return true; }
}
if (!claimsNow() && blockedBefore(change)) warnUnverified();
rememberBlock(change);

out({
  decision: 'block',
  reason: failedAfterEdit
    ? 'The last build/test run after your code edit FAILED' + file + ' — a failing run is not verification. ' +
      'Fix the cause, re-run the build and the relevant tests, quote their real output, then stop again. ' +
      'If it genuinely cannot pass here, say exactly what is failing and why instead of claiming success. ' +
      'The failed check: `' + shown(r.lastFailedVerifyStopCommand) + '`. ' +
      'If every failure is a timeout under machine load (not the code), rerun only the failed tests; to clear this run, send this line alone in a text-only message, with your rerun command filled in, then run that command exactly, which must pass: ' +
      // The rule id goes on its own last line here: the CHECK RETIRED line must stay alone on its line.
      'CHECK RETIRED: ' + JSON.stringify({ failed: r.lastFailedVerifyStopCommand || '<the failed command>', replacement: '<the rerun command>', reason: '<why>' }) + '\n(SG-FAILED)'
    : pendingAfterEdit ? 'A build/test finished or was launched but its result was never collected' + file + ': `' + shown(r.lastStuckVerifyStopCommand) + '`. Read its TaskOutput, or rerun it in the foreground (in the background while another part of the task is ready), fix any failure, then run /gate. Starting a background command is not a passing result. (SG-PENDING)'
    : 'Code files were edited this session' + file + ' but no build/test has run since the last edit. ' +
      'Apply the Definition-of-Done at the cheapest correct rung (CLAUDE.md "Verify fast"): run the build and the relevant tests now, quote their real output, then stop again. ' +
      'If verification is genuinely impossible here (no toolchain, needs the user), say exactly what is unverified and why instead of claiming success. (SG-UNVERIFIED)',
});
