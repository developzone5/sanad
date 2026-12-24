#!/usr/bin/env node
// review-brief.mjs — the task's briefs, from a fixed template, so nothing is copied by hand.
//
//   <out>          the framed brief: the Test designer and the whole-diff reviewer read it (changed
//                  files, ticket, numbered Check lines, callers, the places list, known items, the proof
//                  run's result, the rules).
//   <out>-fresh.md the unframed brief for the fresh-eyes reviewers (Claude and Codex): the ticket,
//                  the pinned diff and the changed files (new untracked ones marked), the places list, the
//                  known items and the rules, and no other author text (no Check lines, no callers, no
//                  proof result). 2026-11-12 (user: the workflow must not depend on a list of old bugs):
//                  the missed-bug classes left this brief; --missed is accepted and ignored.
//   launch.md      the exact launch lines for the designer and the reviewers, next to <out>: four
//                  reviewers on a big change (or a size not known): the Claude fresh eyes, the risk files
//                  with their trace list, the whole diff and the Codex fresh eyes (the risk files 2026-11-15);
//                  on a tiny or small change only the Claude fresh eyes (2026-11-11); on a medium change the
//                  task's fresh eyes and the other engine's fresh eyes, together (2026-11-25, owner). A medium
//                  change keeps the full brief, and its own fresh eyes gets the checklist sentence.
//                  2026-11-17 (audit S4): on a big change the Test designer runs before code and its cases
//                  become the tests, so its line is left out once its report is saved in the notes folder (or
//                  with --designer-done); launched again after the proof, it repeated the planning.
//
// 2026-11-07: a brief copied by hand from the last round lacked the newest rule; the designer got
// other lines than the reviewers; launch prompts drifted between rounds; the diff named a moving
// branch; and the "unframed" review read the author's framing. The standing rules are kept to
// three: anything else a reviewer used to be told is now a script check (pre-review).
//
// 2026-11-08 (user: "check lines should come from the tickets"; "extra ... mention in the end"): every
// line of the ticket (steps, expected, actual, the linked ticket's rows) is numbered T1..Tn, and each
// Check line names where it comes from: [T2], [change] (what the change itself touches) or [rule: x]
// (a project rule, such as both languages). A ticket line no Check line covers, or a Check line with
// no source, stops the brief. Cases outside the ticket are not Check lines: reviewers and the Test
// designer list them as EXTRA TEST lines for the user to decide at the end.
//
// 2026-11-12: rule 1 ("before code, list every place that uses the rule or data you change, by search") was
// text and was skipped: a date rule was fixed on the "schedule" path and missed on the "publish now" path. A
// change the size check does not measure tiny (text only) gets no brief until its places list (places.mjs)
// exists and every place on it has an outcome; the list is searched again here first.
//
// Usage: node review-brief.mjs --out <brief.md> --ticket <file> --lines <file> --check <file>
//          [--repo <path>] [--base <ref>] [--outside <file>] [--places <file>] [--size <size>] [--proof-log <file>]
//          [--designer-done] [--engine claude|codex]
//   --engine     the task's engine (2026-11-18, default claude): launch.md names it in its first lines and plans
//                the task's own reviewers on it (a Codex task: codex exec launches; Claude is then the other engine)
//   --ticket    the ticket and QA text, verbatim
//   --lines      every requirement line of the ticket, one per line (the check-ticket-lines file)
//   --check      what must hold, one line each, each starting with its source tag; numbered C1..Cn
//                here, and each needs a test tagged [Cn]
//   --outside    the project's outside list (default: the repository's backlog file, backlog.mjs; 2026-12-12:
//                `git config sanad.outsideList` is no longer read)
//   --places     the places list from places.mjs; required unless the measured size is tiny
//   --missed     accepted and ignored (2026-11-12)
//   --size       the routed size (tiny, small, medium or big); the larger of it and the size check's
//                answer is used, and tiny or small adds the focused budget and the one-review launch;
//                2026-11-18: kept in the notes folder as size.txt, read back by a run without --size, never lowered
//   --proof-log  a red-proof.mjs --log file; give it once per proof (server, page), or a comma list of them; the result lines of
//                each go into the framed brief, with a note when the code changed after that proof ran
//   --designer-done  (no value) the Test designer already ran before code, and its report is not saved in the
//                notes folder (the folder of --out) as test-designer.md, test-designer-report.md or test-design.md
// Run it before the Test designer starts, and again after the proof run, before the reviewers:
// the second run adds the callers and the proof. Exit 0: written. 2: usage error.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readLines, TEST_FILE, checkLines, checkRows, checkRowsOf, splitOf } from './check-ticket-lines.mjs';
import { treeId } from './red-proof.mjs';
import { refreshPlaces, checkPlaces, placeLine } from './places.mjs';
// The size check still runs as a child process (sizeFacts: a timeout ends it); its sizes, signal labels and
// text form come from the module itself, which places.mjs loads anyway.
import { SIZES, SIGNALS, format, sizeTask, functionSpan, fileKind, planRecord, recordLook } from './size-check.mjs';
import { recheckSize } from './size-recheck.mjs';
import { databaseSeat, SEAT_REPORT } from './database-seat.mjs';
import { isMain } from './is-main.mjs';
// 2026-11-19: a pinned round. The one change set, the saved rounds and decisions, and the Big round's copy.
import crypto from 'node:crypto';
import { changeSet, foreignLine } from './change-set.mjs';
import { paths as notePaths, readPins, addPin, readDecisions } from './notes-dir.mjs';
import { makeCopy, dropCopies } from './review-copy.mjs';
import { lateCheckLines, parseSiblings } from './siblings.mjs';
import { ONE_ROUND } from './steps.mjs';
import { backlogFile, backlogStatus, itemText as backlogItemText } from './backlog.mjs';
// Read as a whole, so an export a later release adds (droppedLines) is used when it is there.
import * as ticketLinesTool from './check-ticket-lines.mjs';
// 2026-12-12 (owner, PR 3 items 1 and 2): each role's model in the account's models, and the second reviewer.
import { roleModel, secondReviewer, codexHere, codexRoleId, codexPick } from './models.mjs';
import { launchBlock } from './promises.mjs';
import { seriesBlock } from './series.mjs';
import { readSplit, splitBriefLines } from './split.mjs';
// Read as a whole (PR 3 item 3): guidesFor names the expert guides of the stack; a stack.mjs without it gives none.
import * as stackTool from './stack.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `review-brief.mjs — the task's briefs, from a fixed template, so nothing is copied by hand.
Usage: node review-brief.mjs (--notes <dir> | --out <brief.md> --ticket <file> --lines <file> --check <file>) [--repo <path>] [--base <ref>]
            [--outside <file>] [--places <file>] [--size <size>] [--proof-log <file>] [--designer-done] [--engine claude|codex]
            [--pin [--early] [--no-frozen] | --recheck | --drop-pins]
  Run it before the Test designer starts, and again after the proof run, before the reviewers (it adds the callers and the proof).
  --pin makes the review one of a named commit; --recheck is made from that commit to the new one. --proof-log: once per proof log.
Exit 0: written. 2: usage error.
Example: node {script} --notes /work/notes/shop-142 --repo /work/shop --pin`);

const here = path.dirname(fileURLToPath(import.meta.url));
// The braintrust pages of this plugin (role guides, playbooks), from this file's own place (2026-12-10, plugin PR).
const BRAINTRUST = path.resolve(here, '..', '..', 'braintrust').replace(/\\/g, '/');
// A child `claude -p` reviewer loads this same plugin folder (review 2026-12-10, Codex note 14): from a --plugin-dir
// branch folder, or on a machine without the installed plugin, sanad:independent-reviewer is not known otherwise.
const PLUGIN = path.resolve(here, '..', '..', '..').replace(/\\/g, '/');
// 2026-12-12 (PR 3 item 2, D4): a role whose family is not in the account runs on its fallback family. An Agent line
// gains `, model <alias>` (the Agent tool's model; the agent type keeps its effort), a `claude -p` line `--model <alias>`
// (the CLI reference: --model takes a model alias such as sonnet or opus). The pinned family adds nothing, so a plan on an
// account with every family reads as before.
const fallbackOf = (role, env) => { const m = roleModel(role, { env }); return m.fallback && m.model ? m.model : ''; };
const agentModel = (role, env) => { const m = fallbackOf(role, env); return m ? `, model ${m}` : ''; };
const cliModel = (role, env) => { const m = fallbackOf(role, env); return m ? ` --model ${m}` : ''; };
const CLAUDE_REVIEWER = (env = process.env) => `claude -p --plugin-dir "${shq(PLUGIN)}" --agent sanad:independent-reviewer${cliModel('risk', env)} --permission-mode plan`;
// D2: the second reviewer, a fresh `claude -p` process of its own agent (Sonnet; never Opus, which writes the code).
const SECOND_REVIEWER = (agent) => `claude -p --plugin-dir "${shq(PLUGIN)}" --agent ${agent} --permission-mode plan`;
// One shell word for Git Bash, as steps.mjs q (2026-12-09, owner: "every path in a printed command is quoted").
const word = (p) => { const v = String(p).replace(/\\/g, '/'); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`; };
// 2026-12-16 (Codex review PR 113, family 31): the sentence every recheck and every second reviewer carries.
export const EVERY_CALLER = 'search once for every other caller of each changed function and read it';

// Each Check line's sources: "[T1, T3]", "[change]", "[rule: both languages]", "[design]" or a mix, at its start —
// in one bracket or several ("[T1] [T2] …", 2026-11-09: only the first bracket was read, so steps needed a line each).
// [design] (2026-11-16, PR #784): the author's own design choice ("remove only what this edit removed"). Written as
// a plain goal, five reviewers checked the code against it and none asked whether it was the best design; a
// teammate then found a better one. Both briefs list these lines for the reviewers to attack.
export function checkSources(line) {
  const lead = /^(?:\[[^\]]+\]\s*)+/.exec(String(line).trim());
  if (!lead) return null;
  const parts = [...lead[0].matchAll(/\[([^\]]+)\]/g)].flatMap(m => m[1].split(',')).map(p => p.trim()).filter(Boolean);
  return parts.every(p => /^T\d+$/i.test(p) || /^(?:change|design)$/i.test(p) || /^rule:\s*\S/i.test(p)) ? parts : null;
}
export const isDesignLine = (line) => (checkSources(line) || []).some(p => /^design$/i.test(p));

// Problems that stop the brief: a ticket line with no Check line, a Check line with no source, or a
// source that names a ticket line that does not exist.
// `dropped` (2026-11-19): the numbers of the ticket lines the owner dropped (droppedLines of check-ticket-lines.mjs).
// A dropped line needs no Check line; the brief lists it under "Dropped by the owner".
// 2026-12-16 (Codex review PR 113, family 25, round 2): `checks` are checkRows texts (marks taken off); `aside` the C numbers
// the saved split holds for another PR (checkRows with the split). Such a line keeps its number C<i+1> and is skipped here:
// neither a problem of this PR nor a cover of a live ticket line. A mark the split does not hold counts for nothing.
export function coverageProblems(ticketLines, checks, dropped = [], aside = new Set()) {
  const problems = [];
  const covered = new Set(dropped.map(d => Number(String(d).replace(/^T/i, ''))).filter(Number.isInteger));
  checks.forEach((c, i) => {
    if (aside.has(i + 1)) return;
    const sources = checkSources(c);
    if (!sources) { problems.push(`C${i + 1} names no source ([T1], [change], [rule: ...] or [design]): ${c}`); return; }
    for (const s of sources) {
      const n = /^T(\d+)$/i.exec(s);
      if (!n) continue;
      if (Number(n[1]) < 1 || Number(n[1]) > ticketLines.length) problems.push(`C${i + 1} names ${s}, but the ticket has T1..T${ticketLines.length}`);
      else covered.add(Number(n[1]));
    }
  });
  ticketLines.forEach((t, i) => { if (!covered.has(i + 1)) problems.push(`T${i + 1} has no Check line: ${t}`); });
  return problems;
}

function git(cwd, args) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
}

// The outside list: "- date · what happens · where · status", one bullet line each. Each line is kept whole,
// less a leading date part (2026-11-12, audit C9: items were read by position, so a line with two parts lost
// its place, and a line joining five items lost its first one, which sat in the date part).
const bulletText = l => {
  const parts = l.replace(/^\s*[-*]\s+/, '').split(' · ');
  return (/^\d{4}-\d{2}-\d{2}$/.test(parts[0].trim()) ? parts.slice(1) : parts).join(' · ').trim();
};
const bullets = text => String(text).split(/\r?\n/).filter(l => /^\s*[-*]\s+/.test(l));
// Done items: a CLOSED, FIXED or MERGED status word (upper case: "the exam is closed" in an item's text is
// no status), or "fixed in PR" / "merged in #12" in any case (2026-11-12: "FIXED in PR #765" stayed listed).
const DECIDED = /\bCLOSED\b/;
const isDone = l => /\b(?:CLOSED|FIXED|MERGED)\b/.test(l) || /\b(?:fixed|merged) in (?:PR\b|#\d)/i.test(l);

// 2026-12-12 (Codex review PR 110 F25): in the repository's backlog file (backlog.mjs) a word of the item's text ("Wrong
// total for CLOSED orders") made an open item decided. With `backlog`, only the status part backlog.mjs writes
// (" · status: closed|fixed|merged", backlogStatus) marks a line done, and only "closed" decided. An owner's own --outside
// list keeps the status words above.
const doneOf = (backlog) => (backlog ? l => Boolean(backlogStatus(l)) : isDone);
const decidedOf = (backlog) => (backlog ? l => backlogStatus(l) === 'closed' : l => DECIDED.test(l));
const textOf = (backlog) => (backlog ? backlogItemText : bulletText);

// The open items of a project's outside list (`backlog`: the repository's backlog file).
export function outsideItems(text, { backlog = false } = {}) {
  return bullets(text).filter(l => !doneOf(backlog)(l)).map(l => ({ what: textOf(backlog)(l), where: '' })).filter(i => i.what);
}

// The questions the user already decided (CLOSED lines), so no reviewer asks them again (2026-11-07:
// a reviewer re-asked a QA question the user had closed the day before; the brief had dropped it).
export function decidedItems(text, { backlog = false } = {}) {
  return bullets(text).filter(decidedOf(backlog)).map(textOf(backlog)).filter(Boolean);
}

// Items that name a file this change touches, anywhere in their text: its path, its base name, or, for a
// file named like a class or a kebab-case module (AttemptService.cs, exam-form-schema.ts), that name without
// the extension, as C# items name the class ("AttemptService.CreateAsync"). A longer name that only ends the
// same (HomeworkForm.tsx for Form.tsx) is another file. This change may alter or worsen these items.
export function splitOutside(items, changedFiles) {
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = new Set();
  for (const f of changedFiles.map(n => String(n).replace(/\\/g, '/')).filter(Boolean)) {
    names.add(f); names.add(path.posix.basename(f));
    const stem = path.posix.basename(f).replace(/\.[^.]+$/, '');
    if (stem.length >= 6 && /[a-z][A-Z]|[-_]/.test(stem)) names.add(stem);
  }
  const res = [...names].map(n => new RegExp(`(?<![\\w-])${esc(n)}(?![\\w-])`));
  const touched = [], other = [];
  for (const item of items) (res.some(re => re.test(`${item.what} ${item.where || ''}`)) ? touched : other).push(item);
  return { touched, other };
}

// checkLines lives in check-ticket-lines.mjs (no import cycle with siblings.mjs); kept here under the same name.
export { checkLines };

// The size check's lines that the brief carries: stack, size and callers. A crash or a timeout is `failed`
// (its first error line), so the brief says SIZE CHECK FAILED (2026-11-12: it said "Callers: none yet").
// 2026-11-15: it runs with --json, and `signals` keeps each signal's files for the risk-files line of
// launch.md (that reviewer's prompt was typed by hand); the text lines are the check's own format() of the
// same answer. Output that is not its JSON is read as text, with no signals (null).
// `extra` (2026-11-19): more options for the size check, such as the range of a re-check (--from <commit> --at <commit>).
export function sizeFacts(repo, base, { script = path.join(here, 'size-check.mjs'), timeout = 60000, extra = [] } = {}) {
  let out = '', failed = '';
  try { out = execFileSync(process.execPath, [script, '--repo', repo, ...(extra.includes('--from') ? [] : ['--base', base]), '--json', ...extra], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout }); }
  catch (e) {
    out = String(e.stdout || '');
    const errLines = String(e.stderr || e.message || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    failed = e.code === 'ETIMEDOUT' ? `timed out after ${Math.round(timeout / 1000)} s`
      : (errLines.find(l => /^(?:SIZE: |\w*Error\b)/.test(l)) || errLines[0] || 'exit ' + e.status).replace(/^SIZE:\s*/, '');
  }
  let text = out, signals = null, rows = [];
  try { const r = JSON.parse(out); text = format(r); signals = signalFiles(r); rows = Array.isArray(r.allCallers) ? r.allCallers : []; } catch { /* not its JSON: read as text */ }
  const line = re => (text.split(/\r?\n/).find(l => re.test(l)) || '').trim();
  const size = line(/^SIZE/);
  if (!failed && !size) failed = 'no SIZE line in its output';
  return { stack: line(/^Stack:/), size, callers: line(/^\s*callers:/).replace(/^callers:\s*/, ''), failed, signals, rows };
}

// 2026-11-22 (owner): the second look gives hints, never the design. The reviewer sees each hint and the author's
// answer, so a hint closed "not: <why>" is judged: is the reason right, or is the hint the better way?
export function hintsBlock(siblingsText) {
  const list = parseSiblings(siblingsText);
  const rows = [...list.jobs.map((r) => ({ id: 'J' + r.n, ...r })), ...list.rows.map((r) => ({ id: 'S' + r.n, ...r }))];
  if (!rows.length) return [];
  return ["## The second look's hints and the author's answers — judge each answer, a `not:` reason above all", '',
    ...rows.map((r) => `- ${r.id} · ${r.body} → ${r.outcome || '(no answer yet)'}`), ''];
}

// 2026-11-22 (owner): the brief carries the code under review — the diff, the whole text of every changed
// function and the whole text of each calling function — so a reviewer starts reading, not searching. Every text
// is read at the pinned commit (the working tree when there is no pin yet). It is a copy for reading: the
// reviewer still searches the repository for the places it does not show. Each function is copied whole and every
// caller location of the size check is read; one total line cap keeps a huge change readable, and its cut line
// says so. A diff that cannot be read is said, never shown as no change.
const CODE_LINES_TOTAL = 20000;
function fileAt(repo, ref, file) {
  try {
    return ref ? execFileSync('git', ['show', `${ref}:${file}`], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
      : fs.readFileSync(path.join(repo, file), 'utf8');
  } catch { return null; }
}
// The new-side line ranges (1-based, inclusive) of each file a `--unified=0` diff changes.
export function changedRanges(diffText) {
  const out = new Map();
  let file = null;
  for (const l of String(diffText).split(/\r?\n/)) {
    const f = /^\+\+\+ (?:b\/)?(.+)$/.exec(l);
    if (f) { file = f[1] === '/dev/null' ? null : f[1].trim(); if (file && !out.has(file)) out.set(file, []); continue; }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h && file) { const s = Number(h[1]), n = h[2] === undefined ? 1 : Number(h[2]); out.get(file).push([s, s + Math.max(n, 1) - 1]); }
  }
  return out;
}
const fence = (text) => { let f = '```'; while (text.includes(f)) f += '`'; return f; };
export function codeBlock({ repo, mergeBase, pin = '', rows = [] }) {
  const range = pin ? [mergeBase, pin] : [mergeBase];
  let failed = '';
  const run = (args) => { try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { failed = failed || String(e.code || e.message || e).split(/\r?\n/)[0]; return ''; } };
  const diff = run(['diff', ...range]);
  // Before the commit, a new file git does not track yet is part of the change too.
  const untracked = pin ? [] : run(['ls-files', '--others', '--exclude-standard']).split(/\r?\n/).filter(Boolean).filter((f) => fileKind(f) === 'code');
  const head = ['## Code under review — a copy for reading; the commit counts', ''];
  if (failed && !diff.trim()) return [...head, `- The diff could not be read here (${failed}): read it yourself with \`git diff ${range.join(' ')}\`.`, ''];
  if (!diff.trim() && !untracked.length) return [];
  const ref = pin || '';
  const at = pin ? `commit ${pin.slice(0, 12)}` : 'the working tree';
  const out = [...head,
    `- Every text below is read at ${at}. Search the repository yourself for the places this copy does not show.`, '',
    ...(diff.trim() ? ['### Diff', '', fence(diff) + 'diff', diff.replace(/\s+$/, ''), fence(diff), ''] : [])];
  let used = 0, cut = false;
  const shown = new Set();
  const cache = new Map();
  const linesOf = (file) => { if (!cache.has(file)) { const t = fileAt(repo, ref, file); cache.set(file, t == null ? null : t.split(/\r?\n/)); } return cache.get(file); };
  const block = (title, file, span, lines) => {
    const key = `${file}:${span.start}`;
    if (shown.has(key)) return [];
    shown.add(key);
    if (used >= CODE_LINES_TOTAL) { cut = true; return []; }
    const body = lines.slice(span.start, span.end + 1).join('\n');
    used += span.end - span.start + 1;
    return [`#### ${title}`, '', fence(body), body, fence(body), ''];
  };
  const changed = [];
  for (const file of untracked) {
    const lines = linesOf(file);
    if (lines) changed.push(...block(`${file} (new, not in git yet: the whole file)`, file, { start: 0, end: lines.length - 1 }, lines));
  }
  for (const [file, ranges] of changedRanges(run(['diff', '--unified=0', ...range]))) {
    if (fileKind(file) !== 'code') continue;
    const lines = linesOf(file);
    if (!lines) continue;
    for (const [s, e] of ranges) {
      for (let i = s - 1; i <= Math.min(e - 1, lines.length - 1); i++) {
        const span = functionSpan(lines, i);
        if (!span) continue;
        changed.push(...block(`${file} · ${span.name} (lines ${span.start + 1}-${span.end + 1})`, file, span, lines));
        i = Math.max(i, span.end);
      }
    }
  }
  if (changed.length) out.push('### Changed functions — the whole text', '', ...changed);
  const callerText = [];
  for (const row of rows) {
    if (!row) continue;
    // `places` holds every caller line with its repository path; an older size check gave only `where` (the first six,
    // a caller in the function's own file named by its base name).
    const full = Array.isArray(row.places);
    for (const w of full ? row.places : Array.isArray(row.where) ? row.where : []) {
      const m = /^(.+):(\d+)$/.exec(String(w));
      if (!m) continue;
      const file = !full && !m[1].includes('/') && path.posix.basename(String(row.file || '')) === m[1] ? row.file : m[1];
      const lines = linesOf(file);
      if (!lines) continue;
      const span = functionSpan(lines, Number(m[2]) - 1);
      if (!span) continue;
      callerText.push(...block(`${file} · ${span.name} (line ${m[2]} uses ${row.name})`, file, span, lines));
    }
  }
  if (callerText.length) out.push('### Callers of the changed functions — the whole calling function', '', ...callerText);
  if (cut) out.push(`(the copy stops at ${CODE_LINES_TOTAL} lines: read the rest in the repository)`, '');
  return out;
}

// Each signal's files, as the size check's JSON names them: base names, at most three per signal; for a function
// with many callers (evidence "name ×count") the file that defines it; none for the 400-line split.
export function signalFiles(r) {
  const files = {};
  for (const [key, where] of Object.entries(r.signals)) {
    // 2026-11-17: matched on the function name (the text before " ×", after an optional "<basename>:" prefix), so
    // "name ×?" (count unknown) and plan mode's "base:name ×n" still name the defining file; same-named ones all list.
    const names = new Set(key === 'callersMany' ? where.map(w => String(w).replace(/ ×[^ ]*$/, '')) : []);
    files[key] = key === 'callersMany' ? r.callers.filter(c => names.has(c.name) || [...names].some(n => n.endsWith(`:${c.name}`))).map(c => c.file)
      : key === 'split' ? [] : where.map(String);
  }
  return files;
}

// The size the size check measured ('' when it failed or printed none).
export function measuredSize(facts) {
  const m = /^SIZE:\s*(\w+)|^SIZE GREW:\s*\w+\s*→\s*(\w+)/.exec((facts && facts.size) || '') || [];
  return SIZES.includes(m[1] || m[2]) ? (m[1] || m[2]) : '';
}

// The size the briefs and launch.md use: the larger of the routed size (--size) and the measured one, so a
// change routed small that measures big gets the full round (2026-11-12, audit C8a: --size beat the measure).
export function chooseSize(facts, routed) {
  const measured = measuredSize(facts);
  const asked = SIZES.includes(routed) ? routed : '';
  const size = asked && measured ? SIZES[Math.max(SIZES.indexOf(asked), SIZES.indexOf(measured))] : asked || measured;
  return { size, note: asked && measured && asked !== measured ? `size: routed ${asked}, measured ${measured} → using ${size}` : '' };
}

// 2026-11-30 (owner, light path B task 1): a note has one shape. Only the NOTES block is read
// (hooks/lib/transcript-scan.js noteBlock); a report without it goes back to its reviewer once. The block stands once,
// here; the review brief and the re-check brief both use it. A checklist name in brackets after the grade lets a note
// be counted by kind across tasks (review-score.mjs).
export const NOTE_BLOCK = 'Write every note in one block, one note per line: the line `NOTES:`, then each note as `<grade> | <file:line> | <the exact input> | <the wrong result>`, then the line `END NOTES`; with no note, the one line `NOTES: none`. The grade is Blocker, Bug, Gap, Question or EXTRA TEST; when a note falls under a line of the review checklist, its name goes in round brackets after the grade, as the checklist names it (CALLERS, CLIENT STATE, DATABASE, FAILURES / LOCALES, USERS FOUND BY SEARCH, …): `Bug (CLIENT STATE) | …`. A Question: `Question | <file:line or the ticket line T<n>> | "<the quoted line that leaves it open>" | <the ask>`. An extra test: `EXTRA TEST | <file:line> | <the case> | <why it matters>`. Only this block is read: a note anywhere else is never seen, and a block line in another shape sends the report back to you. The owner\'s chat rules (plain words, status emoji) do not apply to this report';
// 2026-11-22 (owner, PR 3 item 3): a Bug or a Blocker brings the test that shows it, fenced so the scanner never reads
// its lines as notes or a verdict. The reviewer stays read-only; the author adds the test and runs it.
export const TEST_IN_NOTE = 'Where a test can show a Bug or a Blocker, put that test\'s code after the `END NOTES` line, under `Test for <grade> <file:line>:`, always inside a fenced code block (```); you run no test: the author adds it and runs it on the reviewed code.';
// 2026-11-30 (owner, light path B task 2; test 6: 28 notes on 59 changed lines): on a Small or Medium task (and a tiny
// one) a reviewer gives its five most important notes; the rest go on one `also:` line to the owner's end list. The
// guards read the cap from the block's own opening line (transcript-scan.js noteBlock). Big has no cap.
export const NOTE_CAP_TEXT = 'This task is Small or Medium: open the block with `NOTES (max 5):`, not `NOTES:`, and give at most five notes: the five a user would see first, in that order. Everything else goes on one line `also: <each other finding, short, separated by ;>`, the last line before `END NOTES`; it goes to the owner\'s end list and is not answered during the task. A Blocker always gets its own line, also past five.';
export const noteCap = (size) => (/^(?:tiny|small|medium)$/.test(String(size || '')) ? ' ' + NOTE_CAP_TEXT : '');
const ROLE = 'You are a code reviewer. Read-only: no builds, no tests, no edits. Report: `RECOMMEND: PASS|FAIL` first, then the NOTES block, most severe first. ' + NOTE_BLOCK + '. ' + TEST_IN_NOTE + ' Then `OUTSIDE PR:` lines, if any. Last, one line `ONE JOB: yes|no`: does this PR do more than one thing? A yes is also a `Question` note that names the jobs (user rule 2026-11-15).';
// The standing rules. A new rule replaces one of these or becomes a script check. The last two (2026-11-16, PR #784:
// a teammate found 6 real issues after 5 reviewers passed the PR): the author's design was never attacked, and weak
// spots passed because "the old code does it too".
// 2026-11-17 (audit, review brief): the test rule's last sentence. Fresh eyes never see the Check lines, and a
// ticket seldom names every access, concurrency or rollback rule, so a missing test for a rule the change itself
// adds was only an EXTRA TEST line. It is a Gap now; EXTRA TEST is for every other case.
// 2026-12-08 (owner, install-scope part 2, rule 1): an old fault the ticket does not ask to fix is no note; it is an
// OUTSIDE PR line marked outside the ticket, for a separate PR (review-checklist.md, Report item 5).
// 2026-12-08 (owner, last fix part 1, rule A1; test 11: the Excel export had the ticket's own fault and was left out
// until the owner asked): a found place with the fault the ticket fixes is part of the ticket. This wins over every
// outside or separate-PR line, the known-problems list included, and the reviewer never asks whether such a place ships.
const RULES = [
  '- A `Question` is only for what the ticket lines above leave open: quote the line that leaves it open. A question those lines already answer (an "Expected" line, a rule row) is not listed; check the change against that answer instead. A better design is a different `Question`: see the design rule below.',
  '- A test weakness on a Check line is reported as a concrete break: the change to the product code (file, what changes) that the tests would let through, and the test that should then fail. A case that no Check line covers and the ticket does not name is an `EXTRA TEST` note (the case and why it matters): the user decides it. But a missing test for a correctness or security rule that this change adds, widens or newly exposes (access, tenant, a concurrent or repeated request, a rollback, a failure path) is a `Gap` note, whatever the ticket says; `EXTRA TEST` is for every other case.',
  '- A defect on a path the change neither touches, exposes nor makes reachable goes under `OUTSIDE PR:`. A problem outside the ticket that is already listed is not reported, unless this change alters or worsens it; then it is a finding. A fault the code before this change already has (the same wrong result for the same input) and that the ticket does not ask to fix is no note: write it as `OUTSIDE PR: outside the ticket — <file:line> — <what>`; the author puts it on the end list as a separate PR and writes no code for it. The ticket\'s own fault, and a bug this change made (it copies, widens or newly reaches an old fault), stay notes and are fixed in this task. A place the places search found that has the fault this ticket fixes is part of the ticket: left unfixed, and not kept by a `keep:` line the user approved in the plan, it is a `Blocker` note (the ticket is not done, and a Blocker keeps its own line past any note cap), never an `OUTSIDE PR:` line, and never a `Question` whether it ships in this change. Outside the ticket means a different fault only; this rule wins over every other outside or separate-PR line, a known problem listed in this brief included.',
  '- Attack the design, not only the code: is this the best way to do the job, and does the repo already do the same kind of job another way (a queue table and its worker, a shared helper, an existing screen)? A better way is a `Question` finding that names it, with file:line. A `[design]` Check line is the author\'s choice, never a goal: a change that only matches it has not passed.',
  '- "The old code does it too" or "the other calls do the same" is never a pass. When the change relies on, copies or widens a weak spot (a token never cleared, an error kept as text, a missing retry), it is a `Gap` or `Bug` finding that names the weak spot; the user decides it.',
];
// ---- 2026-12-15 (owner, 1.5.0 item 2): the scope as text, in every reviewer brief ----
// 2026-12-15 (owner, 1.5.0 item 2): "The experts, the final reviewer, every reviewer and the recheck reviewer get the scope as
// text: the owner's own words for this task or this PR. An idea or finding outside it goes to the end list through the tool,
// as one line. It is never built, never fixed now, and never asked to the owner as a question." The plain rule of where the
// words come from (SCOPE_SOURCE): <notes>/scope.md when the builder saved the owner's own words for this PR there, else the
// ticket text (ticket.md, the --ticket file). The line label stays `OUTSIDE PR:`, the one shape the end list, the second look
// and the reviewer test already read.
export const SCOPE_FILE = 'scope.md';
export const SCOPE_HEAD = "SCOPE (the owner's own words for this task/PR):";
export const SCOPE_SOURCE = "The scope is the owner's own words: `<notes>/scope.md` when the builder saved his words for this PR there, else the ticket text (`ticket.md`).";
export const OUTSIDE_RULE = 'A finding or idea outside this scope: write one line `OUTSIDE PR: <line>` — it goes to the end list through the tool; it is not a finding to fix now and not a question to the owner.';
// The short check after the last round raises nothing the fix did not cause (SHORT_SCOPE); it keeps that rule.
export const OUTSIDE_SHORT = 'This short check raises nothing outside this scope, not even an `OUTSIDE PR:` line: its own rule above stands.';
// 2026-12-15 (owner, 1.5.0 item 2): { words, from: 'scope' | 'ticket' }, or null when neither holds a word.
export function readScope(notesDir, ticketText = '', pr = 0) {
  let words = '';
  try { words = notesDir ? fs.readFileSync(path.join(notesDir, SCOPE_FILE), 'utf8').trim() : ''; } catch { words = ''; }
  // 2026-12-15 (owner, 1.5.0 item 38): the plan's section "What this change rests on" travels with the scope, so every
  // brief that carries the scope (both first briefs, the second reviewer's, every re-check) carries the section too.
  // null: no notes folder to read it from; '' : the section was never written.
  let restsOn = null;
  if (notesDir) { try { restsOn = fs.readFileSync(path.join(notesDir, 'rests-on.md'), 'utf8').trim(); } catch { restsOn = ''; } }
  // 2026-12-15 (owner, 1.5.0 item 49): "The reviewer reads the block." A split task's series block travels with the scope.
  // Only a split task's scope has the key, so every other scope keeps its shape.
  // 2026-12-16 (Codex review PR 113, family 23): seriesBlock reads the split through readSplit; null (no split, or a
  // restored one) is no block, and a bad split.json throws here, so the brief is refused by name, never written as "not split".
  // Round 4: `pr`, the PR of the main run's one read of the split (0: read it here).
  const series = notesDir ? seriesBlock(notesDir, pr || undefined) : null;
  const more = series ? { series } : {};
  if (words) return { words, from: 'scope', restsOn, ...more };
  const ticket = String(ticketText || '').trim();
  return ticket ? { words: ticket, from: 'ticket', restsOn, ...more } : null;
}
// 2026-12-15 (owner, 1.5.0 item 49): "A finding that the block assigns to another PR of the series is checked against
// that PR's real diff … The reviewer never takes the block's word without the diff."
// 2026-12-16 (Codex review PR 113, family 27; owner update): a sibling PR never closes a finding by its diff text or the
// block's word. The reviewer rechecks the finding on the combined code (both PRs applied) itself, and the note stays.
export const SERIES_RULE = 'A finding that this block assigns to another PR of the series stays a note at its severity unless a recheck on the combined code (this PR and that PR applied together) shows the fault gone; never take the block\'s word or that PR\'s diff text for it. Do that recheck yourself, never ask the owner to run it: run `node ' + path.join(here, 'series.mjs').replace(/\\/g, '/') + ' closes --repo <repo> --pr <this PR\'s address> --by <that PR\'s number> --where <file:line>`. While that PR is open, its `BLOCKER STAYS` line names the combined code as a git tree: read the finding\'s code there (`git show <tree>:<path>`), then run the same command again with `--combined <tree> --result gone|still --how "<what you read>"`. Only a `CLOSED BY` answer lets you add the line `SERIES: <file:line> closed by PR #<n>; merge together or in order` and its `MERGE ORDER:` line; keep the finding as its note at its severity beside them, and such a finding does not make the verdict "do not merge" by itself. Any other answer (that PR is not open, the combined code cannot be made, no recheck, or the fault still there) keeps the finding a note at its severity, with that line quoted.';
export function seriesBriefBlock(series) {
  if (!Array.isArray(series) || !series.length) return [];
  return ['## This PR is one PR of a split task — the series block at the top of its PR text', '', ...series, '', SERIES_RULE, ''];
}
// 2026-12-15 (owner, 1.5.0 item 38): "Reviewers and the final reviewer get the section and treat a dependence that is
// missing from it as a finding." The section as the planner wrote it, never rewritten by the tool.
export function restsOnBlock(restsOn) {
  if (restsOn === null || restsOn === undefined) return [];
  const rule = 'A dependence of this change that is missing from the section is a finding (`RESTS ON:` in the review checklist): a `Gap` naming it and what breaks if it is wrong. A line marked [rests on it] that is still "not checked" is a `Blocker`.';
  if (!String(restsOn).trim()) return ['## What this change rests on', '', 'The plan has no section "What this change rests on" (no rests-on.md in the notes folder): name each thing the change depends on and does not itself create as a `Gap` note (`RESTS ON:`).', ''];
  return ['## What this change rests on — the plan\'s section, as the planner wrote it', '', String(restsOn).trim(), '', rule, ''];
}
// 2026-12-15 (owner, 1.5.0 item 2): the block every brief carries; `short` gives the short check's own outside line.
export function scopeBlock(scope, { short = false } = {}) {
  if (!scope || !String(scope.words || '').trim()) return [];
  return ["## Scope — the owner's own words", '', SCOPE_HEAD, '', String(scope.words).trim(), '',
    scope.from === 'scope' ? "(saved in the notes folder as scope.md: the owner's own words for this PR)" : '(the ticket text: no scope.md was saved for this PR)', '',
    short ? OUTSIDE_SHORT : OUTSIDE_RULE, '', ...restsOnBlock(scope.restsOn), ...seriesBriefBlock(scope.series)];
}
// ---- end of item 2's block ----

// The author's design choices (Check lines tagged [design]), for both briefs: claims to attack, not goals.
function designBlock(checks = []) {
  const lines = checks.map((c, i) => ({ c, i })).filter(({ c }) => isDesignLine(c));
  return lines.length ? ["## Author's design choices — attack these: is there a better way, or one the repo already uses?", '',
    ...lines.map(({ c, i }) => `- C${i + 1}. ${c}`), ''] : [];
}

// 2026-11-19: with `pin` (review-brief --pin) the review is of one commit, named in full, and the diff is between
// two exact commits. Reviewers read while the author works, and a brief that said "the working tree" was a
// different change for each reviewer. `copy` is the Big round's read-only folder of that commit (review-copy.mjs).
// With no pin the line is today's: the run before code has no commit yet.
function diffLine({ repo, branch, base, mergeBase, pin = '', copy = '' }) {
  if (pin) {
    return `Repo: ${copy || repo}, branch ${branch}. Review commit ${pin} against ${mergeBase.slice(0, 12)} (where it left ${base}): \`git diff ${mergeBase} ${pin}\`. Only this commit is under review. `
      + (copy ? 'This folder is a read-only copy of that commit: read the files here.' : `When a file in the folder differs from the commit, the commit counts: \`git show ${pin}:<path>\`.`);
  }
  return `Repo: ${repo}, branch ${branch}. Review the working tree against ${mergeBase.slice(0, 12)} (where it left ${base}): \`git diff ${mergeBase}\` (uncommitted work included).`;
}
// Every changed file, untracked ones marked: reviewers start before the commit, and `git diff` never shows
// a file not yet added to git (2026-11-12, audit C1: a new component or test was never reviewed).
const NEW_FILE = '(new, not in git yet: read the whole file — `git diff` does not show it)';
function changedBlock(changed) {
  if (!changed) return [];
  return ['## Changed files', '', ...(changed.length ? changed.map(f => `- ${f.name}${f.untracked ? ' ' + NEW_FILE : ''}`) : ['- none yet']), ''];
}
// Items in the files this change touches come first, under a heading that asks for a check against the
// change (2026-11-12, audit C9: they sat beside "do not report again").
// 2026-11-19: "Decided by the user" read only the CLOSED lines of the outside list, so a thing the owner decided in
// this task came back in the next round. `decisions` are this task's own (decisions.json, decisionLines). A reviewer
// may still say once, with new evidence, that a decision is unsafe: a decision closes a question, not a danger.
const DECISION_UNSAFE = 'You may say once, with new evidence, that a decision is unsafe: name the evidence (file:line, the input and the wrong result).';
function decidedBlock({ decided = [], decisions = [] }) {
  const all = [...decided, ...decisions];
  return all.length ? ['## Decided by the user — do not ask again', '', ...all.map(d => '- ' + d), ...(decisions.length ? ['', DECISION_UNSAFE] : []), ''] : [];
}
// Review F14 (2026-12-12): an item of the repository's backlog file was written there by the tools, and some with no owner
// step, then read here as "known, do not report again": a reviewer was told to stay silent on it. The backlog's items are
// now listed as open and not decided in this task, so a reviewer still raises one it finds. An owner's own --outside list
// keeps its old heading.
export const BACKLOG_HEAD = '## Problems outside the ticket — in the repository backlog: open, not decided in this task. Report one you find again, and say it is in the backlog';
const KNOWN_HEAD = '## Problems outside the ticket — known, do not report again';
function known({ touched, other, decided = [], decisions = [], backlog = false }) {
  const fmt = o => `- ${o.what}${o.where ? ` (${o.where})` : ''}`;
  return [
    ...(touched.length ? ['## Problems outside the ticket in the files this change touches — CHECK each one against the change: report it if this change alters or worsens it', '', ...touched.map(fmt), ''] : []),
    backlog ? BACKLOG_HEAD : KNOWN_HEAD, '', ...(other.length ? other.map(fmt) : ['- none']), '',
    ...decidedBlock({ decided, decisions }),
  ];
}
// One line per decision of this task: its id, what was asked, and the owner's own words. The builder's own choices
// (kind mine, 2026-11-29) are no owner decision: they are left out here, so a reviewer may still question them.
export function decisionLines(decisions = []) {
  const one = s => String(s || '').replace(/\s+/g, ' ').trim();
  return decisions.filter(d => d && one(d.words) && d.kind !== 'mine').map(d => `${d.id || 'D?'} (${one(d.kind) || 'decision'})${one(d.question) ? ': ' + one(d.question) : ''} — the user: "${one(d.words)}"${Array.isArray(d.notes) && d.notes.length ? ` [${d.notes.join(', ')}]` : ''}`);
}
const focusedBlock = ['## Focused brief (small change)', '',
  'Trace the changed hunks, each caller and each Check line; do not re-derive the whole screen or file. About 15 tool calls; stop once every line is traced.'];
const isFocused = (facts, size) => /^(?:tiny|small)$/.test(chooseSize(facts, size).size);
const callersLine = facts => facts.failed ? `SIZE CHECK FAILED: ${facts.failed}` : `Callers: ${facts.callers || 'none yet (no change yet)'}`;
const tidy = lines => lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n') + '\n';

// The lines of each proof log that the brief carries. 2026-11-12: two proofs (server and page) give two
// logs and only one reached the reviewers; a stopped proof (ENVIRONMENT, TIMEOUT, BREAK INVALID) was
// filtered out; and nothing said which code a log was for. red-proof.mjs writes the tree it proves as
// the log's first line ("RED-PROOF-LOG: tree <id> at <time>"): when the code under review is another
// tree, the brief says so beside that proof.
// 2026-11-16: a partial proof (--changed-since) shows its PARTIAL lines, so it is never read as a full proof.
const PROOF_LINE = /^(?:RED-PROOF: (?:RED|NOT|PROVED|PARTIAL|SETUP|ENVIRONMENT|TIMEOUT|REMOTE)|\s*(?:BREAK|GREEN) )/;
export function proofLines(logs, currentTree = '') {
  const out = [];
  for (const { name, text } of logs) {
    const rows = String(text).split(/\r?\n/);
    const stamp = /^RED-PROOF-LOG: tree (\S+)(?: dirty)? at (\S+)/.exec(rows[0] || '');
    const kept = rows.filter(l => PROOF_LINE.test(l)).map(l => l.trim());
    if (logs.length > 1 || stamp) out.push(`${name}${stamp ? ` — ran ${stamp[2]} on tree ${stamp[1].slice(0, 12)}` : ''}:`);
    if (stamp && currentTree && stamp[1] !== currentTree) out.push(`NOTE: the code under review is tree ${currentTree.slice(0, 12)}; it changed after this proof ran. Check that the proof still covers it, or ask for a new run.`);
    out.push(...(kept.length ? kept : ['(no result line in this log: the proof did not finish)']));
  }
  return out;
}

// The places list (places.mjs) in both briefs, with the two lines that make a reviewer check it, not trust
// it (2026-11-12: a fix reached the "schedule" path and not the "publish now" path).
const PLACES_RULES = [
  'For each `none:` line, read that place and check the reason; a place that needs the change and has none is a Bug.',
  'Search yourself for a place this list misses; a missing place is a Bug.',
];
function placesBlock(list) {
  if (!list) return [];
  const order = p => list.names.indexOf(p.name) * 1e6 + p.n;
  return ['## Places that use what this change touches', '', ...PLACES_RULES, '',
    `Names searched (whole words): ${list.names.join(', ')}`, '',
    ...[...list.places].sort((a, b) => order(a) - order(b)).map(p => '- ' + placeLine(p)),
    ...list.names.map(n => `- Tests that mention ${n}: ${((list.tests && list.tests.get(n)) || []).join(', ') || 'none'}`), ''];
}

// Why the brief is refused for its places ('' = not refused). A change measured tiny (text only) needs no
// list; any other change needs one, searched again now, with no open place.
export function placesRefusal({ measured, list, file, checkCount, repo, aside }) {
  if (measured === 'tiny') return '';
  if (!list) {
    const cmd = `node ${word(path.join(here, 'places.mjs'))} --repo ${word(repo)} --names <names> --out <notes>/places.md`;
    return `no --places: ${measured ? `a ${measured} change` : 'a change of unknown size (the size check failed)'} needs the list of every place that uses what it changes: ${cmd}`;
  }
  const { open } = checkPlaces(list, { checkCount, aside });
  if (!open.length) return '';
  const named = open.map(({ p, why }) => `P${p.n}${why === 'no outcome' ? '' : ' — ' + why}`).join(', ');
  return `places: ${open.length} open place(s) in ${file} (${named}): write C<n> or none: <reason> after each →, then run this again`;
}

const LEFT_OUT_LINE = /^(?:T\d+\s*[:.]\s*)?\[left out on its own: /i;
// The ticket lines the owner dropped (2026-11-19), for both the cover check and the brief: [{ n, text }].
// 2026-12-20 (Codex review of PR 118): a line Sanad left out on its own (1.6.4 item 5) is named apart: it is no decision of the
// owner, and the reviewer says so when one of them asks for work.
function droppedBlock(dropped = []) {
  const aside = (d) => /^(?:T\d+\s*[:.]\s*)?\[set aside: /i.test(d.text);   // a line another PR of the split carries (second read)
  const own = dropped.filter((d) => LEFT_OUT_LINE.test(d.text)), owner = dropped.filter((d) => !LEFT_OUT_LINE.test(d.text) && !aside(d));
  const block = (title, list) => (list.length ? [title, '', ...list.map(d => `- T${d.n}. ${d.text}`), ''] : []);
  return [...block('## Dropped by the owner — not part of this change, no Check line and no test', owner),
    ...block('## In another PR of this task — not part of this PR, and not dropped', dropped.filter(aside)),
    ...block('## Left out by Sanad on its own (heading, story, problem, background) — not the owner\'s decision: report one that asks for work', own)];
}
// 2026-11-19: on the tests-only light path the brief does not ask for a proof log. One line says why.
export const LIGHT_LANE_LINE = 'Tests-only light path: it has no breaks, so there is no proof log.';
// True when `git config sanad.testsOnlyLane` is true AND the size check says the change is tests only, judged now.
export function onLightLane(repo, base) {
  try {
    if (git(repo, ['config', '--get', 'sanad.testsOnlyLane']).toLowerCase() !== 'true') return false;
    return sizeTask({ repo, base }).testsOnly === true;
  } catch { return false; }
}

// 2026-12-15 (owner, 1.5.0 item 2): `scope` (readScope) adds the scope block after the ticket.
// 2026-12-16 (Codex review PR 113, family 25, round 2): `aside`, the C numbers the saved split holds for another PR: listed
// apart, asked no test and no tag.
export function buildBrief({ repo, branch, base, mergeBase, ticket, ticketLines = [], checks, aside = new Set(), outside, facts, size, proof = [], changed, places = null, pin = '', copy = '', dropped = [], lightLane = false, code = [], hints = [], scope = null }) {
  const gone = new Set(dropped.map(d => d.n));
  const mine = checks.map((c, i) => ({ c, n: i + 1 })).filter(({ n }) => !aside.has(n));
  return tidy([
    ROLE + noteCap(chooseSize(facts, size).size), '', diffLine({ repo, branch, base, mergeBase, pin, copy }), '',
    facts.stack || 'Stack: unknown', facts.size || '', callersLine(facts), '',
    ...changedBlock(changed),
    '## Ticket (verbatim)', '', ticket.trim(), '',
    ...scopeBlock(scope),
    ...(ticketLines.length ? ['## Ticket lines — every one has a Check line', '', ...ticketLines.map((t, i) => ({ t, i })).filter(({ i }) => !gone.has(i + 1)).map(({ t, i }) => `- T${i + 1}. ${t}`), ''] : []),
    ...droppedBlock(dropped),
    '## Check — each line names its source ([Tn] a ticket line, [change], [rule: ...], [design] the author\'s choice); its tests carry the tag [Cn]', '',
    ...mine.map(({ c, n }) => `- C${n}. ${c}`), '',
    ...[...aside].sort((a, b) => a - b).map((n) => `- C${n} set aside for another PR (split task): no test and no [C${n}] tag in this PR`), ...(aside.size ? [''] : []),
    ...designBlock(checks.map((c, i) => (aside.has(i + 1) ? '' : c))),
    ...hints,
    ...placesBlock(places),
    ...known(outside),
    ...(proof.length ? ['## Proof run (red-proof.mjs)', '', ...proof.map(p => '    ' + p), ''] : lightLane ? ['## Proof run (red-proof.mjs)', '', LIGHT_LANE_LINE, ''] : []),
    '## Rules', '', ...RULES, '',
    ...(isFocused(facts, size) ? focusedBlock : []),
    ...code,
  ]);
}

// `checks`: only its [design] lines reach fresh eyes, under "attack these" (an author claim, never a goal).
// `lateChecks` (2026-11-19): the check lines added after the second look (lateCheckLines of siblings.mjs). The fresh
// brief shows only their rule text, with no source tag: no sibling search ever read them.
// 2026-12-15 (owner, 1.5.0 item 2): `scope` (readScope) adds the scope block after the ticket.
export function buildFreshBrief({ repo, branch, base, mergeBase, ticket, outside, facts, size, changed, places = null, checks = [], pin = '', copy = '', dropped = [], lateChecks = [], code = [], hints = [], scope = null }) {
  const freshKnown = knownFresh(outside);
  // 2026-11-19: on a change with one review (not big) the risk reviewer's after-save question is one more rule here.
  const oneReview = /^(?:tiny|small|medium)$/.test(chooseSize(facts, size).size);
  const afterSave = oneReview && facts.signals && facts.signals.afterSave ? ['- ' + TRACE.afterSave] : [];
  return tidy([
    ROLE.replace('You are a code reviewer.', 'You are a code reviewer with fresh eyes: judge the change only against the ticket and the code.') + noteCap(chooseSize(facts, size).size), '',
    diffLine({ repo, branch, base, mergeBase, pin, copy }), '', facts.stack || 'Stack: unknown', callersLine(facts), '',
    ...changedBlock(changed),
    '## Ticket (verbatim)', '', ticket.trim(), '',
    ...scopeBlock(scope),
    ...droppedBlock(dropped),
    ...designBlock(checks),
    ...hints,
    ...placesBlock(places),
    ...(lateChecks.length ? ['## Rules added after the sibling search — search the repo for siblings of each one yourself', '', ...lateChecks.map(c => '- ' + String(c.text ?? c).replace(/^(?:\[[^\]]+\]\s*)+/, '')), ''] : []),
    ...freshKnown.before,
    '## Rules', '', ...RULES, ...afterSave, '',
    ...(isFocused(facts, size) ? [...focusedBlock.map(l => l.replace(', each caller and each Check line', ' and every place that uses the changed code')), ''] : []),
    ...freshKnown.after,
    ...code,
  ]);
}
// 2026-12-12 (owner, PR 3 item 1, D2): the second reviewer's brief (<out>-second.md) holds only the ticket, the full diff
// (the pinned commit against the base) and the report shape. No places, Check lines, design, hints, known items or notes
// folder path: the second reviewer judges the change from the ticket and the code alone. `from`/`to`: the two commits of
// the diff; with no `to`, the working tree (uncommitted work and new files not in git yet included).
// 2026-12-16 (Codex review PR 113, family 31, round 2): every second reviewer brief says to search every caller.
export const SECOND_ROLE = 'You are the second reviewer. Read-only: no builds, no tests, no edits. Find the bug, then try to break the work. Report: `RECOMMEND: PASS|FAIL` first, then the NOTES block, most severe first. ' + NOTE_BLOCK + '. ' + TEST_IN_NOTE + ` Before you pass the change, ${EVERY_CALLER}.`;
export function secondDiff({ repo, from, to = '' }) {
  let failed = '';
  const run = (args) => { try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { failed = failed || String(e.code || e.message || e).split(/\r?\n/)[0]; return ''; } };
  const diff = run(['diff', ...(to ? [from, to] : [from])]);
  const untracked = to ? [] : run(['ls-files', '--others', '--exclude-standard']).split(/\r?\n/).filter(Boolean)
    .map((name) => ({ name, text: fileAt(repo, '', name) })).filter((f) => f.text != null);
  return { diff, failed, untracked, range: to ? `${from} ${to}` : from };
}
// 2026-12-15 (owner, 1.5.0 item 2): `scope` (readScope) adds the scope block after the ticket.
export function buildSecondBrief({ repo, branch, ticket, diff, size = '', scope = null }) {
  const d = diff || { diff: '', failed: '', untracked: [], range: '' };
  return tidy([
    SECOND_ROLE + noteCap(size), '',
    `Repo: ${repo}, branch ${branch}. The change is \`git diff ${d.range}\`, shown whole below. Read any file of the repository you need to follow it.`, '',
    '## Ticket (verbatim)', '', String(ticket || '').trim(), '',
    ...scopeBlock(scope),
    '## Diff', '',
    ...(d.diff.trim() ? [fence(d.diff) + 'diff', d.diff.replace(/\s+$/, ''), fence(d.diff), '']
      : d.failed ? [`The diff could not be read here (${d.failed}): read it yourself with \`git diff ${d.range}\`.`, ''] : ['- no change in git yet', '']),
    ...d.untracked.flatMap((f) => [`### ${f.name} (new, not in git yet: the whole file)`, '', fence(f.text), f.text.replace(/\s+$/, ''), fence(f.text), '']),
  ]);
}

// 2026-11-19: the known items of the fresh brief. An item in a touched file is an earlier diagnosis of the same
// code: read first, it steered the reviewer, so it comes last, to be checked after the findings are written. The
// other items are a count and the list's path (29 lines once), when the path is known. The framed brief keeps both lists.
function knownFresh({ touched = [], other = [], decided = [], decisions = [], file = '', backlog = false }) {
  const fmt = o => `- ${o.what}${o.where ? ` (${o.where})` : ''}`;
  return {
    before: [backlog ? BACKLOG_HEAD : KNOWN_HEAD, '',
      ...(!other.length ? ['- none'] : file ? [`- ${other.length} item(s), listed in ${file}. Open it only to see whether a finding of yours is already there.`] : other.map(fmt)), '',
      ...decidedBlock({ decided, decisions })],
    after: touched.length ? ['## After you wrote your findings, check these — known problems outside the ticket in the files this change touches: report one if this change alters or worsens it', '', ...touched.map(fmt), ''] : [],
  };
}

// A tiny or small change gets ONE review, the Claude fresh eyes (user rule 2026-11-11: "yes skip codex on
// small fixes"; LRK-842, a one-method fix, was heading to ~25 minutes, half of it three reviews). pre-review
// checks each Check line's test mechanically, the job the small whole-diff pass had. 2026-11-12 (user-approved
// sizes: Small and Medium get one fresh-eyes review, only Big the full round): a medium change gets the same
// one review, with the full brief and the checklist sentence the whole-diff pass carried.
// 2026-11-25 (owner): a medium change also gets the other engine's fresh eyes, launched together with the task's own
// fresh eyes. Big keeps the full round.
// 2026-11-28 (owner, batch c task 2; the first reviewer run: the Codex fresh eyes caught 24 faults in 2.3 minutes, the
// Claude fresh eyes 12 in 1.6): a tiny or small change gets both engines too, launched together, as Medium does. The
// Claude whole-diff seat (routine-reviewer) leaves the Big round: it caught 13 faults and none that no other seat
// caught. A Codex task keeps its own whole-diff seat (sanad-reviewer, 2 faults no other seat caught).
const WHOLE_DIFF_FULL = 'Fill the coverage checklist lines that apply (CLIENT STATE, NEW BLOCKS, FAILURES / LOCALES, USERS FOUND BY SEARCH, TESTS CAN FAIL).';
const TWO_REVIEWS = {
  tiny: '(A tiny or small change: fresh eyes and the other engine, launched together; owner decision 2026-11-28.)',
  small: '(A tiny or small change: fresh eyes and the other engine, launched together; owner decision 2026-11-28.)',
  medium: '(A medium change: fresh eyes with the full brief and the other engine, launched together; owner decision 2026-11-25.)',
};
const LOOK_SEAT = '(The risk files seat joins this first round: the plan had LOOK lines, risks in the body of a named function that the size did not count, or a size record that does not say; owner decision 2026-12-21.)';
// The routine-reviewer seat's whole-diff prompt, kept for its other users (the reviewer test, reviewer-test.mjs): no
// task round launches it now.
export const wholeDiffPrompt = (brief) => `You are the independent reviewer — whole-diff pass. Read and follow the brief at ${brief}, including its Rules section. Do not open any other file in that folder. ${WHOLE_DIFF_FULL} ${SEAT_QUESTION.whole} Read-only: no builds, no tests, no edits.`;
// The seats of a full round, by size and the task's engine: what --pin saves and what launch.md holds.
// `look` (2026-12-21, owner, 1.6.5 item 4, corrected: "a big LOOK signal adds the risk-files seat to the first review on
// Small as well as on Medium"): the plan's big LOOK lines (planRisk below), given for a first round only.
export const LOOK_SIZES = new Set(['small', 'medium']);
export function reviewSeats(size, engine = 'claude', { look = null } = {}) {
  if (TWO_REVIEWS[size]) return LOOK_SIZES.has(size) && look ? ['fresh eyes', 'risk files', 'other engine'] : ['fresh eyes', 'other engine'];
  return engine === 'codex' ? ['fresh eyes', 'risk files', 'whole diff', 'other engine'] : ['fresh eyes', 'risk files', 'other engine'];
}

// The risk-files reviewer's trace list (2026-11-15: loop.md and CLAUDE.md give a Big change a risk reviewer on the
// risk files with a trace list, and launch.md had no such line, so its prompt was typed by hand). One fixed
// question per risk signal the size check names, in this order, then CLOSING. The client-state lens (the
// whole-diff checklist covers it) and the 400-line split (it names no risk) have none.
const TRACE = {
  access: 'Can a caller without the right role, school/tenant or ownership read or change data through any changed path? Trace anonymous, wrong role, and a signed-in user who does not own the row.',
  accessUi: 'Does the server refuse every action this screen hides or disables for a role, when the request is sent directly, without the screen?',
  files: 'Can a caller-supplied key, path, id or URL reach a stored object or URL it does not own (every spelling the code normalizes: encoded, relative, absolute, doubled prefixes, dot segments)?',
  filesUi: 'Does the server check every file name, type, size, key or URL the page sends, so a hand-made request cannot pass what the page would block?',
  schema: 'Does the schema change apply to a database that already has rows, including rows that break the new rule (nulls, duplicates, too-long values), and apply again safely after it stopped part-way?',
  query: 'Does the changed query return only the rows this caller may see, with no duplicates and a stable order across pages, and keep the same number of database calls as the rows grow?',
  concurrency: 'What happens when the same request runs twice at once, or is retried after a timeout? Trace two callers on the same row: the result must be one correct write, never a lost or a double one.',
  concurrencyUi: 'What happens with two tabs open, a timer that fires after the page closed or the user signed out, or an answer that arrives after the user moved on?',
  money: 'Can an amount be negative, zero, rounded wrong, in another currency, or counted twice on a retry? Trace each amount from the input to the stored value.',
  moneyUi: 'Does the server compute and check every amount this page shows or sends, so an amount changed in the browser changes nothing that is stored or paid?',
  contract: 'Does every reader and sender of the changed request or response shape (the other half of the app, an older client, stored data) still use each field with the same name, type, empty value and meaning?',
  serverEntry: 'Does every new server entry point check who the caller is and what they may do before it reads or writes, as the entry points beside it do?',
  bothSides: 'Do the page and the server apply the same rule to the same cases? Trace one input the page allows and the server refuses, and one the other way round.',
  dependency: 'Is the new or changed package the one intended (name, version, publisher), free of known High or Critical advisories, and is every use of its changed API updated?',
  callersMany: 'For each caller of the changed function, is the result it relies on unchanged, for empty, missing and failing inputs too? Name every caller whose result changes.',
  infra: 'Does the app still start with the new or changed setting missing, empty or wrong, and is each startup step safe to run again after a crash?',
  // 2026-11-19: a change that saves and then calls another system (the size check's afterSave signal).
  afterSave: 'The change saves and then calls another system. For each result of that call (sent; refused; failed; no answer before the timeout, so the result is unknown; an answer that arrives late; cancelled after the save), what is saved here and what does the other system hold? Name each result that leaves the two sides different, and what repairs it.',
};
// 2026-11-19: on a Big round each seat has its own question, so four reviewers do not all read for the same thing.
// Fresh eyes stays free, and the other engine stays fresh eyes.
export const SEAT_QUESTION = {
  risk: 'Your own question: follow the order of the steps across the database and every other system the change calls. What is saved, sent or shown at each step, and what state is left when a step fails or runs twice?',
  whole: 'Your own question: is every outcome the ticket promises reached by the code, and is every decision the brief leaves open named?',
};
const CLOSING = 'Does a refused or failed request leave any row half-written, or leak an internal value (a key, a signature, whether an object exists)?';

// The risk files: each file the size check names for a signal on the trace list, as its repo path from the
// changed files, with the labels of the signals that name it. The check names base names; one that two changed
// files share names both, and one that no changed file has stays as it is.
export function riskFiles(signals, changed = []) {
  const files = new Map();
  for (const key of Object.keys(TRACE)) {
    for (const n of (signals && signals[key]) || []) {
      const exact = changed.filter(f => f.name === n);
      const hits = exact.length ? exact : changed.filter(f => path.posix.basename(f.name) === n);
      for (const f of hits.length ? hits : [{ name: n }]) {
        if (!files.has(f.name)) files.set(f.name, { name: f.name, untracked: !!f.untracked, labels: [] });
        const labels = files.get(f.name).labels;
        // A signal the size check does not name yet keeps its key as its label.
        const label = (SIGNALS[key] && SIGNALS[key].label) || key;
        if (!labels.includes(label)) labels.push(label);
      }
    }
  }
  return [...files.values()];
}

// The risk-files launch line of a big change. With no file named (the size check failed, or the size was set
// above what it measured), every changed file that is not a test is in scope, and every question is asked.
// 2026-11-18 (audit finding 6): the list itself (files and trace questions) is one function, so the Claude agent line
// and the Codex command line of a task ask the same questions.
// `look` (1.6.5 item 4): the plan's LOOK lines (planRisk); their files and questions join the size check's own.
function riskBody({ facts, changed = [], look = null }) {
  const own = facts && facts.signals;
  const signals = own && look ? Object.fromEntries([...new Set([...Object.keys(own), ...Object.keys(look.signals)])].map(k => [k, [...new Set([...(own[k] || []), ...(look.signals[k] || [])])]])) : own;
  const listed = riskFiles(signals, changed);
  const named = Object.keys(TRACE).filter(k => signals && signals[k]);
  const files = listed.length ? listed : changed.filter(f => !TEST_FILE.test(f.name)).map(f => ({ ...f, labels: [] }));
  const why = !signals ? 'the size check gave no signals' : 'the size check named no risk file';
  return [
    listed.length ? 'Risk files (the size check names at most three per signal: another changed file on the same boundary is in scope too):'
      : `Risk files (${why}: every changed file that is not a test):`,
    ...(files.length ? files.map(f => `- ${f.name}${f.labels.length ? ' — ' + f.labels.join('; ') : ''}${f.untracked ? ' ' + NEW_FILE : ''}`) : ["- none yet: the files in the brief's Changed files section"]),
    named.length ? 'Trace list:' : `Trace list (${why}: answer each question that applies; n/a for the rest):`,
    ...[...(named.length ? named : Object.keys(TRACE)).map(k => TRACE[k]), CLOSING].map((q, i) => `${i + 1}. ${q}`),
    ...(look ? [look.line] : []),
  ];
}
function riskLaunch({ brief, facts, changed = [], env = process.env, look = null }) {
  return [
    `## Risk files (Claude) — Agent sanad:independent-reviewer${agentModel('risk', env)}, run_in_background`, '',
    `You are the independent reviewer — risk files pass (Pass A). Read and follow the brief at ${brief}, including its Rules section. Do not open any other file in that folder. Review the risk files below with their callers and writers: answer each trace question for each file by following real inputs through the changed code. ${SEAT_QUESTION.risk} Read-only: no builds, no tests, no edits.`,
    ...riskBody({ facts, changed, look }), '',
  ];
}

// 2026-12-21 (owner, 1.6.5 item 4, corrected): "A big LOOK signal adds the risk-files seat to the first review on Small as
// well as on Medium." { signals: { key: [repo path] }, line } for the risk seat, or null (no plan record, or no big LOOK
// line; a page LOOK line of the 2026-11-30 rule adds no seat).
// 2026-12-21 (Codex review of 1.6.5, findings 5 and 8): the LOOK lines are the ones `sanad.mjs size` saved in the plan's
// record (planRecord), each `<repo path>:<Function>`, as found before code. They were found again here from the planned
// names, so a renamed function lost its risk seat, and a base name shared by two planned files gave the reviewer the wrong
// one. A record that does not say (made before 1.6.5, or damaged) adds the seat with no file named: never fewer reviewers.
// `repo` is kept for the callers; nothing is read from it now.
export function planRisk(notesDir, repo, pr = 0) {
  const { known, look } = recordLook(planRecord(notesDir, pr));
  if (!known) return { signals: {}, line: 'LOOK at the plan: its saved size record does not say which big risks (access, money, concurrency, files or URLs, schema) the bodies of the planned functions hold. Read each changed function whole, and its callers, for them.' };
  const keys = Object.keys(look);
  if (!keys.length) return null;
  // A LOOK hit is `<repo path>:<function>`: its file is the path before the last colon.
  const fileOf = (w) => String(w).replace(/\\/g, '/').replace(/:[^:]*$/, '');
  const signals = Object.fromEntries(keys.map(k => [k, [...new Set(look[k].map(fileOf))]]));
  const line = 'LOOK at the plan (not sized: found in the body of a named function, not in a changed line): ' + keys.map(k => `${SIGNALS[k].label} (${look[k].join(', ')})`).join('; ') + '. Check whether the change reaches it.';
  return { signals, line };
}

// The Test designer's area: every changed file, code first, then the changed tests (2026-11-15: the line held an
// "author fills" placeholder).
function areaLine(changed = []) {
  const code = changed.filter(f => !TEST_FILE.test(f.name)).map(f => f.name), tests = changed.filter(f => TEST_FILE.test(f.name)).map(f => f.name);
  if (!changed.length) return "Area: no changed file yet: the places on the brief's places list.";
  return `Area: ${[code.length ? 'the changed files ' + code.join(', ') : '', tests.length ? 'the changed tests ' + tests.join(', ') : ''].filter(Boolean).join('; ')}.`;
}

// 2026-11-17 (audit S4): on a Big task the Test designer runs before code, and its SETUP / CASES / BREAKS became
// the tests. launch.md listed it again after the proof, and "launch every line" ran the planning twice. Its saved
// report in the notes folder, under any of these names, takes its launch line out. An empty file is no report.
const DESIGNER_REPORTS = ['test-designer.md', 'test-designer-report.md', 'test-design.md'];
// A report older than `notBefore` (ms; the newest of the lines and check files) is from before a requirement changed:
// the designer must run again then, so it does not count.
export function designerReport(notesDir, notBefore = 0) {
  return DESIGNER_REPORTS.find(n => {
    try {
      const f = path.join(notesDir, n);
      return fs.readFileSync(f, 'utf8').trim() !== '' && fs.statSync(f).mtimeMs >= notBefore;
    } catch { return false; }
  }) || '';
}
// Under the designer's line while no report is saved: the same launch.md is written before code and after the proof.
const DESIGNER_AGAIN = `(Launch it before code. After that, launch it only for a requirement that changed after the plan: its cases are already the tests. Save its report in this folder as ${DESIGNER_REPORTS[0]}, or pass --designer-done, and this line is left out.)`;

// `size`: the size used (chooseSize); big or an unknown size gets the full round. `facts` (sizeFacts) gives the
// risk files their signals; `changed` (the changed files, as the briefs list them) gives their repo paths and
// the Test designer's area. `designerDone` (2026-11-17): the designer's saved report (its file name) or
// '--designer-done'; a big launch then holds no designer line, and one line says why.
// 2026-11-18 (audit finding 6): the plan follows the engine chosen for the task (engines.md). A Codex task's own
// reviewers are Codex launches (codex exec, read-only, xhigh, the sanad-* roles) and, on a Big task, Claude is the one
// other engine; a Claude task is the plan above, with its engine line.
export const ENGINES = ['claude', 'codex'];
// Text inside a double-quoted shell argument: a file name from the repo cannot end the quote or run a command.
const shq = s => String(s).replace(/[\\"$`]/g, '\\$&');
// 2026-11-18: a joined path (Windows joins with a backslash) escapes a backslash only before a character bash reads inside
// quotes, so a plain path keeps its text and a folder starting with $ or a backtick still runs as the path it names.
const shqPath = s => String(s).replace(/\\(?=[\\"$`])|["$`]/g, m => '\\' + m);
// Fresh eyes is the risk reviewer again (loop-rare-cases.md; the Claude seat is independent-reviewer), not the
// whole-diff role, whose file tells it to follow the whole-diff scope and the author's Done means (2026-11-18, finding 2).
const CODEX_ROLE = { designer: 'sanad-practical-expert', fresh: 'sanad-risk-reviewer', risk: 'sanad-risk-reviewer', whole: 'sanad-reviewer' };
const roleSentence = role => `Your Codex role is ${role}: read ~/.codex/agents/${role}.toml first and follow it.`;
// 2026-11-19: every Codex launch runs on the model its role is set to. The model is read from the role's own settings
// file when the plan is written (<codex home>/agents/<role>.toml, its first `model = "..."` line); no model name stands
// in this script. A missing file or line gives '' and never throws.
// 2026-12-12 (PR 3): the reading itself lives in models.mjs (codexRoleId), one place for every caller.
export function codexRoleModel(role, { codexHome } = {}) {
  return codexRoleId(role, { codexHome });
}
// The launch flag for a role, and the one plain line a plan carries under the seat when the role has no model setting.
// 2026-12-12 (PR 3 item 2, D4): a role's model that is not in the account's Codex models gives no -m either (Codex's own
// default model), with one line that says so.
// 2026-12-12 (owner): "Codex roles must use the newest model the account has, not a pinned one." -m is the newest model
// of the role's tier in the account's list (models.mjs codexPick), else the pinned one, else none; every seat carries the
// one CODEX MODEL line that names the model used and why.
// 2026-12-12 (Codex re-check, PR 111 N12): a launch on Codex's default model carried a second explanation line under the
// CODEX MODEL line. Each launch now has exactly one model line: the CODEX MODEL line names the model (or default) and why.
function codexModel(role, codexHome, env = process.env) {
  const got = codexPick(role, { codexHome, env });
  return { flag: got.model ? ` -m "${shq(got.model)}"` : '', note: [got.line, ''] };
}
function codexRun({ repo, out, log, prompt, role, codexHome, env = process.env }) {
  const { flag, note } = codexModel(role, codexHome, env);
  return ['```bash', `cd "${shq(repo)}" && codex exec -s read-only -c model_reasoning_effort="xhigh" -C "${shq(repo)}" -o "${shq(out)}"${flag} "${shq(prompt)}" < /dev/null > "${shq(log)}" 2>&1`, '```', '', ...note];
}
// 2026-12-12 (owner, PR 3 item 3, D5): the Test designer is told the exact playbooks of the stack (stack.mjs guidesFor),
// never "the stack's playbooks". `guides`: { playbooks, line } from guidesFor, or null when it could not be read. A
// playbook given by name is a file of this plugin's playbooks folder.
export function playbookSentence(guides) {
  if (!guides) return 'No playbook was chosen: the stack could not be read here. Design the tests from the brief and the code.';
  const books = (Array.isArray(guides.playbooks) ? guides.playbooks : []).map((p) => String(p).replace(/\\/g, '/'))
    .map((p) => (path.isAbsolute(p) || /^[A-Za-z]:\//.test(p) || p.includes('/') ? p : `${BRAINTRUST}/playbooks/${p}`));
  if (!books.length) return `No playbook fits this stack${guides.line ? ` (${String(guides.line).replace(/\s+/g, ' ').trim()})` : ''}: design the tests from the brief and the code.`;
  return `Use the [TEST] lines of these playbooks: ${books.join(', ')}.`;
}
// The guides of the repository's stack, or null (stack.mjs has no guidesFor yet, or the stack cannot be read).
export function stackGuides(repo) {
  try { return typeof stackTool.guidesFor === 'function' ? stackTool.guidesFor(stackTool.readStack(repo)) : null; } catch { return null; }
}

function buildCodexLaunch({ brief, fresh, repo, branch, size, sizeNote, facts, changed, designerDone, codexHome, env = process.env, guides = null, base = '', workRepo = '', look = null }) {
  const two = TWO_REVIEWS[size];
  const lookRisk = LOOK_SIZES.has(size) && look ? look : null;
  const dir = path.posix.dirname(String(brief).replace(/\\/g, '/'));
  // The designer's report is saved under the name designerReport() accepts, so its line leaves after it ran (finding 5).
  const run = (name, prompt) => codexRun({ repo, out: `${dir}/${name === 'designer' ? DESIGNER_REPORTS[0] : `codex-${name}.md`}`, log: `${dir}/codex-${name}.log`, prompt, role: CODEX_ROLE[name], codexHome, env });
  const tail = 'Read-only: no builds, no tests, no edits. Your final message is the report in the shape the brief gives.';
  const codexRisk = (look) => ['## Risk files (Codex) — Bash, run_in_background', '',
    ...run('risk', [`You are the independent reviewer — risk files pass (Pass A). Read and follow the brief at ${brief}, including its Rules section. Do not open any other file in that folder. ${roleSentence(CODEX_ROLE.risk)} Review the risk files below with their callers and writers: answer each trace question for each file by following real inputs through the changed code. ${SEAT_QUESTION.risk} ${tail}`, ...riskBody({ facts, changed, look })].join('\n'))];
  // The other engine: the Claude fresh eyes. The Agent tool is Claude Code's; a Codex host runs a shell line (finding 4).
  // `claude -p` prints the report on stdout; plan mode keeps it read-only, and the independent-reviewer agent file bars
  // Write and Edit.
  const claudeFresh = [
    '## Fresh eyes (Claude) — Bash, run_in_background (claude -p)', '',
    '```bash', `cd "${shq(repo)}" && ${CLAUDE_REVIEWER(env)} "${shq(`You are the independent reviewer — FRESH EYES whole-PR review. Read and follow only the brief at ${fresh}, including its Rules section. Do not open any other file in that folder. Read-only: no builds, no tests, no edits. Your final message is the report in the shape the brief gives.`)}" < /dev/null > "${shq(`${dir}/claude-fresh.md`)}" 2> "${shq(`${dir}/claude-fresh.log`)}"`, '```', '',
  ];
  return [
    '# Launch lines (copy as they are)', '',
    'Engine: Codex — the reviewers below are Codex launches (codex exec, read-only, xhigh); Claude is the one other engine.', '',
    ...(sizeNote ? [sizeNote, ''] : []),
    ...(two ? [] : designerDone ? [`Test designer: already ran before code (${designerDone})`, ''] : ['## Test designer — Bash, run_in_background (Codex sanad-practical-expert)', '',
      ...run('designer', `Seat: Test designer. ${roleSentence(CODEX_ROLE.designer)} Read your role guide too: ${BRAINTRUST}/experts/test-designer.md. ${playbookSentence(guides)} Read-only. The task's brief: ${brief} — read its Ticket, Check and Rules sections. Code: ${repo}, branch ${branch}. ${areaLine(changed)} Deliver per your guide.`),
      DESIGNER_AGAIN, '']),
    '## Fresh eyes (Codex) — Bash, run_in_background', '',
    ...run('fresh', `You are the independent reviewer — FRESH EYES whole-PR review. Read and follow only the brief at ${fresh}, including its Rules section. Do not open any other file in that folder. ${roleSentence(CODEX_ROLE.fresh)} ${size === 'medium' ? WHOLE_DIFF_FULL + ' ' : ''}${tail}`),
    ...(two ? [...(lookRisk ? codexRisk(lookRisk) : []), ...claudeFresh, two, ...(lookRisk ? [LOOK_SEAT] : []), ''] : [
      ...codexRisk(null),
      '## Whole diff (Codex) — Bash, run_in_background', '',
      ...run('whole', `You are the independent reviewer — whole-diff pass. Read and follow the brief at ${brief}, including its Rules section. Do not open any other file in that folder. ${roleSentence(CODEX_ROLE.whole)} ${WHOLE_DIFF_FULL} ${SEAT_QUESTION.whole} ${tail}`),
      ...claudeFresh,
    ]),
    ...promiseLaunch({ repo: workRepo || repo, notes: dir, base, engine: 'codex', env }),
  ].join('\n');
}

// 2026-12-12 (owner, PR 3 item 1, D1/D2): the other engine of a Claude task. Codex when it is on this machine (`codex` on
// PATH and the Codex home there), as today; else the second reviewer (secondReviewer of models.mjs: { agent, model } or
// { blocker }). The plan's seat name stays `other engine`, so the review store and the push guard see nothing new.
// 2026-12-12 (Codex review PR 111 F2): `notes`, the task's notes folder, keeps the family that writes this task's code
// (models.mjs taskWriter), so a later probe cannot hand the review to that writer.
export const otherSeat = (env = process.env, notes = '') => (codexHere(env) ? 'codex' : secondReviewer({ env, ...(notes ? { notes } : {}) }));
// The second reviewer's own brief, beside the framed brief: <out>-second.md.
export const secondBriefPath = (brief) => String(brief).replace(/(\.md)?$/, '-second.md');
const SECOND_PROMPT = (brief, extra = '') => `You are the independent reviewer — SECOND REVIEWER, a fresh process. Read and follow only the brief at ${brief}. Do not open any other file in that folder; read the repository's code as you need. Find the bug first, then try to break the work; ${EVERY_CALLER}.${extra} Read-only: no builds, no tests, no edits. Your final message is the report in the shape the brief gives.`;
// The second reviewer's launch block, writing <dir>/<name>.md; a blocker line when Sonnet cannot be used.
function secondBlock({ title, other, repo, brief, dir, name, extra = '' }) {
  if (other.blocker) return [`## ${title} — blocked`, '', other.blocker, ''];
  return [`## ${title} — Bash, run_in_background (claude -p)`, '',
    '```bash', `cd "${shq(repo)}" && ${SECOND_REVIEWER(other.agent)} "${shq(SECOND_PROMPT(brief, extra))}" < /dev/null > "${shq(`${dir}/${name}.md`)}" 2> "${shq(`${dir}/${name}.log`)}"`, '```', '',
    `(The second reviewer: ${other.why}. Codex is not on this machine.)`, ''];
}

// `look` (1.6.5 item 4): the plan's big LOOK lines (planRisk), on a Small or Medium task's first round: the risk-files seat joins it.
export function buildLaunch({ brief, fresh, repo, branch, size = '', sizeNote = '', facts = null, changed = [], designerDone = '', engine = 'claude', codexHome = '', env = process.env, other = 'codex', guides = null, base = '', workRepo = '', look = null }) {
  if (!ENGINES.includes(engine)) throw new Error('--engine must be one of ' + ENGINES.join(', '));
  if (engine === 'codex') return buildCodexLaunch({ brief, fresh, repo, branch, size, sizeNote, facts, changed, designerDone, codexHome, env, guides, base, workRepo, look });
  const two = TWO_REVIEWS[size];
  const lookRisk = LOOK_SIZES.has(size) && look ? look : null;
  const dir = path.posix.dirname(String(brief).replace(/\\/g, '/'));
  // -m comes from the fresh-eyes role's settings file (codexRoleModel), read when the plan is written.
  // 2026-11-18 (audit finding 5): every value goes through shq, as in the Codex plan. The folder is escaped first and
  // joined after, so an ordinary path keeps the separators it had.
  // 2026-11-28 (owner, batch c note 23): the Codex fresh eyes names its role on every size, so the role's rules (a file
  // outside the change and behavior the ticket asks for are not notes; a missing test is an EXTRA TEST line, or a Gap for
  // a correctness or security rule the change adds, widens or newly exposes: review-checklist.md) reach it.
  const otherBlock = () => {
    if (other !== 'codex') return secondBlock({ title: 'Second reviewer (Claude, the other engine)', other, repo, brief: secondBriefPath(brief), dir, name: 'second-review' });
    const freshModel = codexModel(CODEX_ROLE.fresh, codexHome, env);
    return ['## Fresh eyes (Codex) — Bash, run_in_background', '',
      '```bash', `cd "${shq(repo)}" && codex exec -s read-only -c model_reasoning_effort="xhigh" -C "${shq(repo)}" -o "${shqPath(path.join(path.dirname(brief), 'codex-review.md'))}"${freshModel.flag} "${shq(`You are the independent reviewer — FRESH EYES. Read and follow only the brief at ${fresh}, including its Rules section. Do not open any other file in that folder. ${roleSentence(CODEX_ROLE.fresh)} Read-only: no builds, no tests, no edits. Your final message is the report in the shape the brief gives.`)}" < /dev/null > "${shqPath(path.join(path.dirname(brief), 'codex.log'))}" 2>&1`, '```', '', ...freshModel.note];
  };
  const engineLine = other === 'codex' ? 'Engine: Claude — the reviewers below are Claude agents; Codex is the one other engine.'
    : 'Engine: Claude — the reviewers below are Claude agents; Codex is not on this machine, so the second reviewer (a fresh claude -p process, never on Opus) is the one other engine.';
  return [
    '# Launch lines (copy as they are)', '',
    engineLine, '',
    ...(sizeNote ? [sizeNote, ''] : []),
    // The Test designer is a Big-task seat (loop-rare-cases.md, the expert panel); a tiny, small or medium change
    // listed it too, and the line looked like a step to run (2026-11-13).
    ...(two ? [] : designerDone ? [`Test designer: already ran before code (${designerDone})`, ''] : [`## Test designer — Agent sanad:braintrust-expert-sonnet${agentModel('practical', env)}, run_in_background`, '',
    `Seat: Test designer. Read your role guide first: ${BRAINTRUST}/experts/test-designer.md. ${playbookSentence(guides)} Read-only. The task's brief: ${brief} — read its Ticket, Check and Rules sections. Code: ${repo}, branch ${branch}. ${areaLine(changed)} Deliver per your guide.`, '', DESIGNER_AGAIN, '']),
    `## Fresh eyes (Claude) — Agent sanad:independent-reviewer${agentModel('risk', env)}, run_in_background`, '',
    `You are the independent reviewer — FRESH EYES whole-PR review. Read and follow only the brief at ${fresh}, including its Rules section. Do not open any other file in that folder. ${size === 'medium' ? WHOLE_DIFF_FULL + ' ' : ''}Read-only: no builds, no tests, no edits.`, '',
    // 2026-11-28 (owner, batch c task 2): no Claude whole-diff seat; the risk files, fresh eyes and the other engine.
    ...(two ? [...(lookRisk ? riskLaunch({ brief, facts, changed, env, look: lookRisk }) : []), ...otherBlock(), two, ...(lookRisk ? [LOOK_SEAT] : []), ''] : [
      ...riskLaunch({ brief, facts, changed, env }),
      ...otherBlock(),
    ]),
    ...promiseLaunch({ repo: workRepo || repo, notes: dir, base, engine: 'claude', env }),
  ].join('\n');
}

// 2026-12-15 (owner, 1.5.0 item 48): "One reviewer gets only the final code and the list of promises … and has one job:
// break a promise. It runs beside the other reviewers." With promises in the notes folder (promises.md), launch.md ends
// with the promise breaker: its brief is written for the final commit (promises.mjs brief), then it is launched. It reads
// the work folder (workRepo), never the read-only copy of a pinned commit: "ready" counts it only for the final tree. It is no
// seat: the seats, the review store and the push guard are as before; "ready" reads its report (promises.mjs breakerWhy).
function promiseLaunch({ repo, notes, base, engine, env }) {
  try { return launchBlock({ repo, notes, base, engine, env }); } catch { return []; }
}

// ---- Pinned rounds and the re-check (2026-11-19) ----
//
// A review round is pinned to one commit (--pin). The round is saved in the notes folder (review-pin.json, addPin) and
// the commit is kept alive under a local ref, refs/sanad/review/<task>/<round>: a fix round amends the one commit of
// the PR, and without the ref the reviewed commit could be collected. The refs are local and never pushed;
// --drop-pins removes them when the task is done.
//
// The re-check (--recheck) was typed by hand, or ran as a full review (209 to 470 s where a narrow one took 30 s).
// The tool makes it now, from the last pinned commit to HEAD: the fix's diff between the two exact commits, its new
// files, the callers of the changed functions, the earlier notes with their answers, the decided list and the round
// number. The round number is information only: the brief never tells a reviewer to stop reporting.

// Files that can change what the product does: code, tests, markup, styles, settings. Prose and logs are not.
const CODE_LIKE = /\.(?:cs|[cm]?[jt]sx?|py|go|java|kt|rb|php|sql|razor|cshtml|vue|svelte|css|scss|less|html?|json|ya?ml|toml|xml|resx|csproj|props|targets|sln|sh|ps1|cmd|bat)$/i;
export const isCodeFile = name => CODE_LIKE.test(String(name)) || TEST_FILE.test(String(name).replace(/\\/g, '/'));

// The name of a task in its refs: the notes folder's name and a short hash of its full path, so two tasks whose
// folders have the same name keep their own refs.
export function pinTask(notesDir) {
  const full = path.resolve(notesDir).replace(/\\/g, '/');
  const slug = path.posix.basename(full).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'task';
  return `${slug}-${crypto.createHash('sha1').update(process.platform === 'win32' ? full.toLowerCase() : full).digest('hex').slice(0, 8)}`;
}
export const pinRef = (task, round) => `refs/sanad/review/${task}/${round}`;

// This task's review notes from the session log, as notes.mjs reads them: { list } or { failed: <why> }. `taskOnly`
// (attack 2026-11-22): only a session log written since this task started (task.json), so another task's notes in the
// same repository never count (each pin's note count).
async function readSessionNotes(repo, notesDir, { taskOnly = false } = {}) {
  try {
    const tool = await import('./notes.mjs');
    if (typeof tool.sessionNotes !== 'function') throw new Error('notes.mjs has no sessionNotes');
    // A folder with no task.json (no `sanad.mjs start`) cannot be scoped to one task: the repository's newest log, as before.
    const scoped = taskOnly && fs.existsSync(path.join(notesDir, 'task.json'));
    const got = await tool.sessionNotes(scoped ? { notes: notesDir } : { repo, notes: notesDir });
    return { list: Array.isArray(got) ? got : (got && Array.isArray(got.notes) ? got.notes : []) };
  } catch (e) { return { failed: e.code === 'ERR_MODULE_NOT_FOUND' ? 'the notes tool notes.mjs is not installed' : String(e.message || e).split(/\r?\n/)[0] }; }
}

// 2026-12-12 (owner, PR 2 FAST PATH item 6: "Budgets are shown, never enforced"): the review round count is shown, never
// a stop. The old round limit (git config sanad.stopRound, a refusal past it, and "the other notes wait for the end
// list") is gone: review rounds go on until every note is closed. What stays is the check that fits the change
// (2026-11-25, owner): on a tiny, text, small or medium task (one review round) every re-check after the first round is
// the short check of the fix's own lines; a Big task gets a re-check round each time. What the next check is: 'round' or
// 'short'. `kind`: 'full' (a --pin round) or 'recheck'; `round`: the number this check would have; `size`: the task's size.
export function nextCheck({ kind, round, size }) {
  return kind === 'recheck' && Number(round) > 1 && ONE_ROUND.includes(String(size || '')) ? 'short' : 'round';
}
// The rounds a task has had: its pins, but for the short checks (they are no round).
export const countedRounds = (pins) => (pins || []).filter((p) => p && !p.short).length;
// 2026-12-16 (Codex review PR 113, family 24): a pin carries the split PR it was made under (`pr`, the field every record
// of the task uses; sanad.mjs readFacts reads it the same way). On a split task (`current`, the current PR of readSplit)
// only that PR's pins count, so PR K starts with no pins and a first-round review. A pin with no `pr` was made before the
// split or before the field: it is PR 1's. No split (`current` 0): every pin counts.
export const pinsOf = (pins, current) => (current ? (pins || []).filter((p) => p && (Number.isInteger(p.pr) ? p.pr : 1) === current) : (pins || []));
// The current PR of a split task, or 0. readSplit's throw (a bad split.json) is not caught: the brief is refused by name.
// (readSplit gives null for a restored split; the restored check stays for a reader that gives it.)
export function splitPrOf(notesDir) {
  const split = readSplit(notesDir);
  return split && !split.restored && Number.isInteger(split.current) ? split.current : 0;
}

// The files a pin refuses: code that is not in the pinned commit. A reviewer of that commit would never see them.
export function pinRefusal(set) {
  if (set.foreign && set.foreign.length) return foreignLine(set);
  const loose = [...new Set([...(set.uncommitted || []), ...(set.untracked || [])])].filter(isCodeFile);
  if (!loose.length) return '';
  const shown = loose.slice(0, 20).join(', ') + (loose.length > 20 ? `, and ${loose.length - 20} more` : '');
  return `--pin: ${loose.length} code file(s) are not in commit ${String(set.at).slice(0, 12)}: ${shown}. Commit them, or add a file that is not this task's to .git/info/exclude, then run this again. No brief was written.`;
}

// A fix over one of these is not a re-check: it gets the full brief again. The numbers are first guesses to tune.
export const RECHECK_LIMIT = { lines: 150, files: 8 };
// `files`: the fix's files [{ name, lines }]; `newSignals`: risk signals the fix brought that the round before
// did not have. Tests are not counted: they are the proof of the fix, not the fix. Returns the reasons, [] when it fits.
export function recheckTooLarge({ files = [], newSignals = [] }) {
  const code = files.filter(f => isCodeFile(f.name) && !TEST_FILE.test(f.name));
  const lines = code.reduce((sum, f) => sum + (f.lines || 0), 0);
  return [
    ...(lines > RECHECK_LIMIT.lines ? [`${lines} changed code lines (limit ${RECHECK_LIMIT.lines})`] : []),
    ...(code.length > RECHECK_LIMIT.files ? [`${code.length} code files (limit ${RECHECK_LIMIT.files})`] : []),
    ...(newSignals.length ? [`a new risk signal: ${newSignals.map(k => (SIGNALS[k] && SIGNALS[k].label) || k).join('; ')}`] : []),
  ];
}

// The files between two exact commits: [{ name, added (a new file), deleted, lines }]. Renames show as a delete and a new file.
export function rangeFiles(repo, from, to) {
  const run = args => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
  const status = new Map();
  const st = run(['diff', '--name-status', '-z', '--no-renames', from, to, '--']).split('\0').filter(Boolean);
  for (let i = 0; i + 1 < st.length; i += 2) status.set(st[i + 1], st[i][0]);
  return run(['diff', '--numstat', '-z', '--no-renames', from, to, '--']).split('\0').filter(Boolean).map((row) => {
    const [add, del, ...rest] = row.split('\t');
    const name = rest.join('\t');
    return { name, added: status.get(name) === 'A', deleted: status.get(name) === 'D', lines: (Number(add) || 0) + (Number(del) || 0) };
  });
}

// The signals of the size check that name a file of the fix, with those files only.
export function fixSignals(signals, files = []) {
  const out = {};
  for (const [key, names] of Object.entries(signals || {})) {
    if (!TRACE[key]) continue;
    const hit = (names || []).filter(n => files.some(f => f.name === n || path.posix.basename(f.name) === n));
    if (hit.length) out[key] = hit;
  }
  return out;
}

// One earlier note as the re-check brief shows it: its number, seat, kind, place and text, then its answer.
function noteRows(notes) {
  const one = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  return notes.flatMap((n) => {
    const number = one(n.number ?? n.n ?? n.id);
    const head = [number ? (/^\d+$/.test(number) ? 'N' + number : number) : '', n.seat ? `[${one(n.seat)}]` : '', one(n.kind)].filter(Boolean).join(' ');
    const body = [one(n.place), one(n.text ?? n.note)].filter(Boolean).join(' — ');
    const answer = [one(n.state), one(n.answer)].filter(Boolean).join(' — ');
    return [`- ${[head, body].filter(Boolean).join(' — ')}`, `  Answer: ${answer || 'none yet (open)'}`];
  });
}

// `notes`: { list: [...] } from sessionNotes (notes.mjs), or { failed: <why> }. With no readable note the brief says
// so and tells the reviewer where the reports are; it never shows an empty list as "no earlier notes".
// `callers`: { text } from the size check's range form, or { failed }.
// `short` (2026-11-25): the short check after the last round, { afterRound, testsOnly, tooLarge }. It is no round.
// What the short check reads and may raise (2026-11-29, owner, task 2).
export const SHORT_SCOPE = 'Read the fix\'s own lines and what they call or feed. Raise only a Blocker or a Bug that this fix causes, also on a line the fix did not change; a ticket line the change does not meet is a Bug. Raise no Gap, Question, EXTRA TEST or OUTSIDE PR line here, and nothing the fix did not cause: the rest of the change was reviewed in the rounds before.';
// `bigFix` (2026-11-29): the reasons a fix within the limit is large; its own diff is read whole, never the whole change.
// 2026-12-15 (owner, 1.5.0 item 3): "A recheck reviews only what changed since the last review. Yesterday a recheck read the
// whole PR and took 13 minutes." The brief names the files and the new-side line ranges of `git diff <from> <to>` (`ranges`:
// changedRanges of that range's --unified=0 diff) and says plainly not to read the whole PR.
// 2026-12-16 (Codex review PR 113, family 31): a recheck never narrows below the first round. The callers the brief names
// are what the size check found, a minimum; the reviewer always searches once for every other caller and reads it
// (EVERY_CALLER, near the top of this file).
export const RECHECK_ONLY = (from, to) => `Read only the change since the last review: \`git diff ${from} ${to}\`, the files and line ranges below, and the callers this brief names. Do not read the whole PR: the rest of the change was reviewed in the rounds before. The callers this brief names are a minimum: ${EVERY_CALLER}.`;
function onlyBlock({ from, to, files = [], ranges = null }) {
  const span = ([s, e]) => (s === e ? `${s}` : `${s}-${e}`);
  return ['## Read only the change since the last review', '', RECHECK_ONLY(from, to), '',
    ...(files.length ? files.map((f) => {
      if (f.deleted) return `- ${f.name}: deleted by this fix`;
      const got = ranges && typeof ranges.get === 'function' ? ranges.get(f.name) : null;
      return `- ${f.name}: ${got && got.length ? `lines ${got.map(span).join(', ')}` : 'its changed lines in that diff'}`;
    }) : ['- none']), ''];
}
// 2026-12-15 (owner, 1.5.0 items 2 and 3): `scope` (readScope) adds the scope block; `ranges` names the line ranges to read.
// 2026-12-15 (owner, 1.5.0 item 8): the SPLIT block of a split task (split.mjs); none when the task is not split.
// 2026-12-16 (Codex review PR 113, family 23): no catch here: the main run read the split once (splitPrOf) and stops on a bad one.
// Round 4: the block names that read's PR (`pr`), never the PR of a later read.
async function splitLinesFor(notesDir, pr) {
  return splitBriefLines(notesDir, pr);
}

export function buildRecheckBrief({ repo, branch, from, to, round, fromRound = '', files = [], callers = {}, notes = {}, decided = [], decisions = [], notesDir = '', code = [], short = null, bigFix = [], size = '', pr, scope = null, ranges = null, split = [] }) {
  const list = Array.isArray(notes.list) ? notes.list : [];
  const why = notes.failed || (list.length ? '' : 'the notes reader gave no note for this task');
  // The task's size (task 2 cap): given, else the size saved in the notes folder; none known gives no cap. `pr`: the split
  // PR of the main run's one read (round 4); not given, the split is read here.
  let sized = size;
  if (!sized && notesDir) { try { sized = resolveSize(notesDir, undefined, pr) || ''; } catch { sized = ''; } }
  return tidy([
    'You are a code reviewer on a re-check after a fix. Read-only: no builds, no tests, no edits. Report: `RECOMMEND: PASS|FAIL` first, then the NOTES block, most severe first. ' + NOTE_BLOCK + '. ' + TEST_IN_NOTE + ' Then `OUTSIDE PR:` lines, if any.' + noteCap(sized), '',
    ...(short ? [
      // 2026-11-29 (owner, task 2): past the stop round the re-check reads the fix's lines and what they call or feed, and
      // raises only a Blocker or a Bug that the fix causes, also on a line the fix did not change.
      `Short check after round ${short.afterRound}, the last review round: it is no new round. ${SHORT_SCOPE}`,
      ...(short.testsOnly ? ['Only test files changed in this fix: read each changed test and the product code it tests; can each changed test still fail?'] : []),
      ...(short.tooLarge && short.tooLarge.length ? [`This fix is large (${short.tooLarge.join('; ')}): read every changed file whole, as the fix's own diff; it is still no review of the whole change.`] : []),
    ] : [`Re-check, round ${round}. The round number is information only: report every finding you have.`,
      ...(bigFix && bigFix.length ? [`This fix is large (${bigFix.join('; ')}): read every changed file whole, as the fix's own diff; it is still no review of the whole change.`] : [])]), '',
    `Repo: ${repo}, branch ${branch}. The fix is the change from commit ${from}${fromRound ? ` (round ${fromRound}, already reviewed)` : ''} to commit ${to}: \`git diff ${from} ${to}\`. Only these two commits count. When a file in the folder differs from the new commit, the commit counts: \`git show ${to}:<path>\`.`, '',
    '## Files the fix changed', '',
    ...(files.length ? files.map(f => `- ${f.name}${f.added ? ' (new in this fix: read the whole file)' : f.deleted ? ' (deleted by this fix)' : ` — ${f.lines} changed line(s)`}`) : ['- none']), '',
    // 2026-12-15 (owner, 1.5.0 items 3 and 2): only the change since the last review, then the owner's scope.
    ...onlyBlock({ from, to, files, ranges }),
    ...scopeBlock(scope, { short: Boolean(short) }),
    // 2026-12-15 (owner, 1.5.0 item 8): a split task's re-check also reviews the current PR only.
    ...(Array.isArray(split) && split.length ? [...split, ''] : []),
    '## Callers of the changed functions', '',
    // 2026-12-16 (Codex review PR 113, family 31): the callers found are a minimum, never the list to stop at.
    callers.tests ? `Only test files changed: no product function changed, so there is no caller to read. If a changed file holds a function that product code calls, ${EVERY_CALLER}.`
      : callers.failed ? `The size check gave no callers for this range (${callers.failed}). Find the callers of each changed function yourself, by search, before you pass a fix: ${EVERY_CALLER}.`
      : callers.text ? `Callers: ${callers.text} — what the size check found, a minimum, not the list to stop at: ${EVERY_CALLER}.` : `The size check found no caller of a changed function in this range: ${EVERY_CALLER}.`, '',
    '## Earlier notes and their answers', '',
    ...(why ? [`The earlier notes could not be read here (${why}). Read the reviewers' reports${notesDir ? ' in ' + notesDir : ' in the notes folder'} and the author's NOTE lines before you judge the fix; say in your report which notes you checked.`]
      : noteRows(list)), '',
    ...decidedBlock({ decided, decisions }),
    '## What to check', '',
    '- Each `fixed` answer: follow the note\'s own input through the new code. A fix that hides the case, or moves it, is a `Bug`.',
    '- Each caller of a changed function: does the fix change a result that caller relies on? A hole the fix opens outside the changed lines is a finding.',
    '- Each new file and each new test: can the test fail? Name the product change it would let through.',
    '- A `refuted` or `user` answer is not a fix: check only that the code still matches what the answer says.',
    // 2026-12-15 (owner, 1.5.0 item 3): no search of the rest of the PR; a problem seen anyway is still reported.
    ...(short ? [`- ${SHORT_SCOPE}`] : ['- Do not search the rest of the PR for problems: it was reviewed in the rounds before. A problem you see outside the fix is still reported, on its own line, with the words "outside the fix".']), '',
    ...code,
  ]);
}

// The re-check's launch lines. Every prompt starts with the reviewer words and holds "re-check", so the guards count
// the run and give its notes the re-check seat (hooks/lib/transcript-scan.js REVIEWER_PROMPT, reviewerSeat).
// `risk`: the fix's risk signals with their files (fixSignals); with one, the risk reviewer re-checks too.
// `bigFix` (2026-11-29, owner, task 2): a fix over RECHECK_LIMIT is no new review of the whole change. Its own diff is read
// in full, once, by the other engine's fresh-eyes seat, launched beside the task engine's re-check.
// 2026-12-12 (PR 3, D2): on a Claude task without Codex the other engine is the second reviewer: it reads the fix's own
// second brief (<brief>-second.md: the ticket and the fix's diff) and writes second-bigfix-<round>.md.
// 2026-12-16 (Codex review PR 113, family 31): `early` — the same seat after an early round (--pin --early): the change
// since the early pin holds the remaining tests no reviewer read, so the other engine reads it too, as that round had it.
// Its report keeps the large fix's file name (<engine>-bigfix-<round>.md), the one "ready" reads for a re-check's seat.
function bigFixSeat({ brief, repo, round, engine, codexHome, env = process.env, other = 'codex', early = false }) {
  const dir = path.posix.dirname(String(brief).replace(/\\/g, '/'));
  const what = early ? 'the change since the early round' : 'this large fix';
  const title = early ? 'After the early round' : 'Large fix';
  const prompt = `You are the independent reviewer — re-check, FRESH EYES of the other engine on ${what} as its own diff (never the whole change). Read and follow only the brief at ${brief}. Do not open any other file in that folder. Read every file the fix changed, whole; the callers the brief names are a minimum: ${EVERY_CALLER}. Read-only: no builds, no tests, no edits. Your final message is the report in the shape the brief gives.`;
  if (engine === 'codex') return [`## ${title}, fresh eyes of the other engine (Claude) — Bash, run_in_background (claude -p), once`, '',
    '```bash', `cd "${shq(repo)}" && ${CLAUDE_REVIEWER(env)} "${shq(prompt)}" < /dev/null > "${shq(`${dir}/claude-bigfix-${round}.md`)}" 2> "${shq(`${dir}/claude-bigfix-${round}.log`)}"`, '```', ''];
  if (other !== 'codex') return secondBlock({ title: `${title}, the second reviewer (Claude, the other engine), once`, other, repo, brief: secondBriefPath(brief), dir, name: `second-bigfix-${round}`, extra: ` This is ${what}, read as its own diff (never the whole change): read every file it changed, whole.` });
  return [`## ${title}, fresh eyes of the other engine (Codex) — Bash, run_in_background, once`, '',
    ...codexRun({ repo, out: `${dir}/codex-bigfix-${round}.md`, log: `${dir}/codex-bigfix-${round}.log`, prompt: `${prompt} ${roleSentence(CODEX_ROLE.fresh)}`, role: CODEX_ROLE.fresh, codexHome, env })];
}

// 2026-12-16 (Codex review PR 113, family 31): `early` — the seats of the early round this re-check follows (its pin's
// seats), or null. The re-check then launches the same seats: the risk reviewer when that round had it, and the other
// engine (or the second reviewer) always, on the whole diff since the early pin.
export function buildRecheckLaunch({ brief, repo, round, engine = 'claude', risk = {}, files = [], codexHome = '', short = false, bigFix = false, env = process.env, other = 'codex', base = '', early = null }) {
  if (!ENGINES.includes(engine)) throw new Error('--engine must be one of ' + ENGINES.join(', '));
  const earlySeats = Array.isArray(early) ? early.map((s) => String(s || '').trim().toLowerCase()) : null;
  // `risk` null: the size check gave no signals, so the risk reviewer gets every changed file and every question.
  const withRisk = risk === null || Object.keys(risk).length > 0 || Boolean(earlySeats && earlySeats.includes('risk files'));
  const otherAfterEarly = Boolean(earlySeats && earlySeats.includes('other engine'));
  // Round 2: an early round with both a fresh-eyes and a whole-diff seat of the task's engine (a Codex Big round) keeps both.
  const freshAfterEarly = Boolean(earlySeats && earlySeats.includes('fresh eyes') && earlySeats.includes('whole diff'));
  // 2026-12-15 (owner, 1.5.0 item 3): every re-check prompt says it reads only the change since the last review.
  // 2026-12-16 (Codex review PR 113, family 31): every recheck prompt also says to find and read every other caller.
  const only = `Read only the change since the last review that the brief names; do not read the whole PR. The callers it names are a minimum: ${EVERY_CALLER}.`;
  const whole =`You are the independent reviewer — re-check (whole-diff pass on the fix only). Read and follow only the brief at ${brief}. Do not open any other file in that folder. ${only} Read-only: no builds, no tests, no edits.`;
  const riskPrompt = [`You are the independent reviewer — re-check (risk files pass on the fix only). Read and follow only the brief at ${brief}. Do not open any other file in that folder. ${only} Review the risk files below with their callers and writers: answer each trace question for each file by following real inputs through the changed code. Read-only: no builds, no tests, no edits.`,
    ...riskBody({ facts: { signals: risk }, changed: files })];
  const dir = path.posix.dirname(String(brief).replace(/\\/g, '/'));
  const tail = ' Your final message is the report in the shape the brief gives.';
  const codex = (name, prompt, role) => codexRun({ repo, out: `${dir}/codex-recheck-${round}${name}.md`, log: `${dir}/codex-recheck-${round}${name}.log`, prompt, role, codexHome, env });
  const fresh = `You are the independent reviewer — re-check, FRESH EYES on the change since the early round. Read and follow only the brief at ${brief}. Do not open any other file in that folder. ${only} Read-only: no builds, no tests, no edits.`;
  const freshSeat = !freshAfterEarly ? [] : engine === 'codex' ? ['## Re-check, fresh eyes (Codex) — Bash, run_in_background', '', ...codex('-fresh', `${fresh} ${roleSentence(CODEX_ROLE.fresh)}${tail}`, CODEX_ROLE.fresh)]
    : [`## Re-check, fresh eyes (Claude) — Agent sanad:independent-reviewer${agentModel('risk', env)}, run_in_background`, '', fresh, ''];
  return [
    '# Launch lines (copy as they are)', '',
    `Engine: ${engine === 'codex' ? 'Codex' : 'Claude'} — ${short ? 'the short check after the last round (no new round)' : `re-check, round ${round}`}: ${withRisk ? 'the whole-diff reviewer and the risk reviewer (a changed file carries a risk signal)' : 'the whole-diff reviewer'}.`, '',
    ...(engine === 'codex'
      ? ['## Re-check, whole diff (Codex) — Bash, run_in_background', '', ...codex('', `${whole} ${roleSentence(CODEX_ROLE.whole)}${tail}`, CODEX_ROLE.whole),
        ...(withRisk ? ['## Re-check, risk files (Codex) — Bash, run_in_background', '', ...codex('-risk', [`${riskPrompt[0]} ${roleSentence(CODEX_ROLE.risk)}${tail}`, ...riskPrompt.slice(1)].join('\n'), CODEX_ROLE.risk)] : [])]
      : [`## Re-check, whole diff (Claude) — Agent sanad:recheck-reviewer${agentModel('recheck', env)}, run_in_background`, '', whole, '',
        ...(withRisk ? [`## Re-check, risk files (Claude) — Agent sanad:independent-reviewer${agentModel('risk', env)}, run_in_background`, '', ...riskPrompt, ''] : [])]),
    ...freshSeat,
    ...(bigFix || otherAfterEarly ? bigFixSeat({ brief, repo, round, engine, codexHome, env, other, early: !bigFix && otherAfterEarly }) : []),
    // 2026-12-15 (owner, 1.5.0 item 48): the promise breaker reads every new commit after a fix, beside the re-check.
    ...promiseLaunch({ repo, notes: dir, base, engine, env }),
  ].join('\n');
}

// 2026-11-18 (finding 1): the task's engine is kept in the notes folder (engine.txt, the folder of --out). The tool runs
// twice per task and the written command carries no --engine: a given value is saved, an absent one is read back
// (default claude), and a given value that differs from the saved one is refused, never silently replaced.
export function resolveEngine(notesDir, given) {
  const file = path.join(notesDir, 'engine.txt');
  let saved = '';
  // 2026-11-18: only a missing file means "nothing saved"; an unreadable or empty one is refused.
  try { saved = fs.readFileSync(file, 'utf8').trim(); if (!saved) throw new Error(`${file} is empty; it must hold one of ${ENGINES.join(', ')}. Fix or delete the file.`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (saved && !ENGINES.includes(saved)) throw new Error(`${file} holds "${saved}"; it must be one of ${ENGINES.join(', ')}. Fix or delete the file.`);
  if (given && saved && given !== saved) throw new Error(`this task's engine is ${saved} (saved in ${file}); --engine ${given} differs. Keep ${saved}, or delete the file to start a new task.`);
  if (given && !saved) fs.writeFileSync(file, given + '\n');
  return given || saved || 'claude';
}

// 2026-11-18 (audit finding 2): the size given with --size is kept in the notes folder (size.txt), as engine.txt keeps the
// engine. The tool runs twice per task and the written command has no --size, so a chosen Big review became the measured
// size's plan. A later run reads it back; the size used is never smaller than the saved one (chooseSize still raises it
// to the measured size). An unreadable saved value is refused, never ignored.
/** The size the task saved (the larger of size.txt and size.json's saved size), or '' when none is saved. It writes nothing. */
// 2026-12-17 (Codex review PR 113, round 4): `pr`, the split PR of the caller's one read of the split (the PR its pin is
// stamped with); not given, the split is read here.
export function savedSize(notesDir, pr = splitPrOf(notesDir)) {
  const read = (n) => { try { return fs.readFileSync(path.join(notesDir, n), 'utf8'); } catch { return ''; } };
  // 2026-12-16 (Codex recheck PR 113, family 24, round 2): on a split task only PR k's own record (size-pr<k>.json, pr k)
  // counts; missing, unreadable or of another PR: '' (no size known: the full Big round, the safe side). Round 2 recheck:
  // size.txt is one file for every PR of the split, so on a split task it is never read.
  let json = ''; try { const rec = JSON.parse(read(pr ? `size-pr${pr}.json` : 'size.json') || '{}'); json = !pr || rec.pr === pr ? rec.saved || '' : ''; } catch { json = ''; }
  if (pr) return SIZES.includes(json) ? json : '';
  const got = [read('size.txt').trim(), json].filter((x) => SIZES.includes(x));
  return got.length ? got.reduce((a, b) => (SIZES.indexOf(b) > SIZES.indexOf(a) ? b : a)) : '';
}
export function resolveSize(notesDir, given, pr = splitPrOf(notesDir)) {
  // Round 2 recheck: on a split task the size is this PR's own record (savedSize), else Big; a --size given never lowers
  // it, and size.txt (shared by every PR) is neither read nor written. Round 4: a raise is saved in that record, as size.txt
  // keeps it on a task with no split, so the next printed command (steps.mjs --size, the record's size) keeps it.
  // Round 4 recheck: PR 1's record may still be the size check of before the split (size.json, no pr), as sanad.mjs reads
  // it; the raise is then saved as PR 1's own record. The record is read again just before the write and a larger size
  // saved meanwhile is kept.
  if (pr) {
    const own = savedSize(notesDir, pr) || 'big';
    const used = SIZES.includes(given) ? SIZES[Math.max(SIZES.indexOf(given), SIZES.indexOf(own))] : own;
    if (used === given) {
      const rec = (n) => { try { const r = JSON.parse(fs.readFileSync(path.join(notesDir, n), 'utf8')); return r && typeof r === 'object' && !Array.isArray(r) ? r : null; } catch { return null; } };
      const mine = rec(`size-pr${pr}.json`), before = pr === 1 && !mine ? rec('size.json') : null;
      const base = mine && mine.pr === pr ? mine : before && !('pr' in before) ? before : null;
      if (base && SIZES.indexOf(used) > SIZES.indexOf(base.saved)) fs.writeFileSync(path.join(notesDir, `size-pr${pr}.json`), JSON.stringify({ ...base, pr, saved: used }, null, 2) + '\n');
    }
    return used;
  }
  const file = path.join(notesDir, 'size.txt');
  let saved = '';
  // 2026-11-18: only a missing file means "nothing saved"; an unreadable or empty one is refused.
  try { saved = fs.readFileSync(file, 'utf8').trim(); if (!saved) throw new Error(`${file} is empty; it must hold one of ${SIZES.join(', ')}. Fix or delete the file.`); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (saved && !SIZES.includes(saved)) throw new Error(`${file} holds "${saved}"; it must be one of ${SIZES.join(', ')}. Fix or delete the file.`);
  const used = given && saved ? SIZES[Math.max(SIZES.indexOf(given), SIZES.indexOf(saved))] : given || saved || undefined;
  if (given && used !== saved) fs.writeFileSync(file, used + '\n');
  return used;
}

function parse(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    // The one option with no value (2026-11-17).
    if (k === '--designer-done') { o['designer-done'] = true; continue; }
    // 2026-11-19: the options of a pinned round, each with no value.
    // 2026-12-15 (owner, 1.5.0 item 44): --early marks a first round that starts before the remaining tests (with --pin only).
    if (['--pin', '--recheck', '--drop-pins', '--no-frozen', '--early'].includes(k)) { o[k.slice(2)] = true; continue; }
    if (!['--out', '--ticket', '--lines', '--check', '--repo', '--base', '--outside', '--places', '--missed', '--size', '--proof-log', '--engine', '--notes'].includes(k) || argv[i + 1] === undefined) throw new Error('Unknown or empty option: ' + k);
    // --proof-log may come more than once: a server proof and a page proof give two logs.
    // 2026-11-20 (timed task: a page proof and a server proof made two logs, and the printed command took one): a comma list
    // is several logs. A value that is itself a file stays one log, so a comma inside a folder name still works.
    if (k === '--proof-log') { const v = argv[++i]; (o['proof-log'] ||= []).push(...(fs.existsSync(v) ? [v] : v.split(',').map((s) => s.trim()).filter(Boolean))); }
    else o[k.slice(2)] = argv[++i];
  }
  // 2026-11-19: --notes <dir> stands for --out, --ticket, --lines, --check and --places, by the names of the notes
  // folder (notes-dir.mjs). An option given beside it wins; the places list is used when its file is there.
  if (o.notes) {
    const p = notePaths(o.notes);
    o.out ||= p.brief; o.ticket ||= p.ticket; o.lines ||= p.lines; o.check ||= p.check;
    if (!o.places && fs.existsSync(p.places)) o.places = p.places;
  }
  if (o['drop-pins']) { if (!o.out) throw new Error('--drop-pins needs --notes <dir> (or --out <brief.md>) to name the task'); return o; }
  for (const need of ['out', 'ticket', 'lines', 'check']) if (!o[need]) throw new Error('--' + need + ' is required');
  if (o.size && !SIZES.includes(o.size)) throw new Error('--size must be one of ' + SIZES.join(', '));
  if (o.early && !o.pin) throw new Error('--early goes with --pin only: it marks the first round, started before the remaining tests');
  // 2026-11-18: the task's engine; no saved file names it (engines.md keeps it in the task record), so absent means claude.
  if (o.engine !== undefined && !ENGINES.includes(o.engine)) throw new Error('--engine must be one of ' + ENGINES.join(', '));
  return o;
}

// `--coverage --lines <file> --check <file>`: only the Check lines' cover of the ticket, for pre-review (2026-11-16:
// a Check line in the wrong shape passed both pre-review runs and was refused only here, after the proof).
function coverageMain(argv) {
  const at = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  if (!at('--lines') || !at('--check')) throw new Error('--coverage needs --lines <file> and --check <file>');
  const rows = checkRowsOf(at('--check')), checks = rows.map((r) => r.text);
  const linesText = fs.readFileSync(at('--lines'), 'utf8');
  const ticketLines = readLines(linesText);
  // 2026-12-09 (owner, sanad-last-4 item 5; test 12 problem 1): `lines.mjs --drop T2` was honoured by the ticket-lines
  // check, but this check asked a Check line for T2 and the first pre-review failed. A dropped line needs none here too,
  // as the brief reads it (droppedLines). Which wins: the owner's drop wins over "every ticket line has a Check line".
  // 2026-12-16 (Codex review PR 113, F30): a set-aside mark counts only as the saved split of the lines file's folder holds it.
  const dropped = typeof ticketLinesTool.droppedLines === 'function' ? ticketLinesTool.droppedLines(linesText, path.dirname(path.resolve(at('--lines')))) : [];
  const gaps = !checks.length ? ['the check file has no lines'] : coverageProblems(ticketLines, checks, dropped, new Set(rows.filter((r) => r.aside).map((r) => r.n)));
  process.stdout.write(gaps.length ? gaps.join('\n') + '\n' : `CHECK LINES: ${checks.length} line(s), each with its source; T1..T${ticketLines.length} covered\n`);
  process.exitCode = gaps.length ? 1 : 0;
}

if (isMain(import.meta.url) && process.argv.includes('--coverage')) {
  try { coverageMain(process.argv.slice(2)); }
  catch (error) { process.stderr.write('REVIEW-BRIEF: ' + error.message + '\n'); process.exitCode = 2; }
} else if (isMain(import.meta.url)) {
  // 2026-11-19: the run is one async function (the notes tool is loaded only by a re-check), so an early end is a return.
  try { await (async () => {
    const o = parse(process.argv.slice(2));
    const repo = git(path.resolve(o.repo || process.cwd()), ['rev-parse', '--show-toplevel']);
    if (!repo) throw new Error('not inside a git repository: ' + (o.repo || process.cwd()));
    const notesDir = path.dirname(path.resolve(o.out));
    const task = pinTask(notesDir);
    if (o['drop-pins']) {
      const refs = git(repo, ['for-each-ref', '--format=%(refname)', `refs/sanad/review/${task}/`]).split(/\r?\n/).filter(Boolean);
      for (const ref of refs) execFileSync('git', ['update-ref', '-d', ref], { cwd: repo, windowsHide: true, stdio: 'ignore' });
      let copies = 0;
      try { copies = dropCopies(task); } catch { /* a folder in use stays; the refs are gone */ }
      process.stdout.write(`PINS DROPPED: ${refs.length} ref(s) under refs/sanad/review/${task}/, ${copies} copy folder(s). The saved rounds stay in ${notePaths(notesDir).pins}.\n`);
      return;
    }
    const base = o.base || 'origin/' + (git(repo, ['config', '--get', 'sanad.integration']) || 'staging');
    const mergeBase = git(repo, ['merge-base', base, 'HEAD']);
    if (!mergeBase) throw new Error('no merge base with ' + base);
    // 2026-12-16 (Codex review PR 113, families 23 and 24): the current PR of a split task, through readSplit only (a bad
    // split.json stops the brief by name). Only this PR's pins count (pinsOf), and each new pin carries the PR. A
    // --recheck with no full round of this PR (the step printed it from PR 1's pins) is this PR's first round.
    const splitPr = splitPrOf(notesDir);
    const myPins = () => pinsOf(readPins(notesDir), splitPr);
    const stamp = splitPr ? { pr: splitPr, branch: git(repo, ['branch', '--show-current']) || '(detached)' } : {};
    let splitFirst = '';
    if (o.recheck && splitPr && !myPins().some((p) => p.kind === 'full')) {
      o.recheck = false; o.pin = true;
      splitFirst = `SPLIT: PR ${splitPr} of ${readSplit(notesDir).prs} has no review round of its own yet: this is its first round (the full brief), not a re-check of another PR's round\n`;
    }
    // A pinned round (--pin, --recheck) reviews HEAD and nothing else: code that is not in that commit stops it.
    const pinning = Boolean(o.pin || o.recheck);
    const head = pinning ? git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']) : '';
    if (pinning && !head) throw new Error('--pin: there is no commit to pin yet');
    const set = pinning ? changeSet(repo, base, { at: head }) : null;
    const pinStop = set ? pinRefusal(set) : '';
    if (pinStop) throw new Error(pinStop.startsWith('FOREIGN?') ? '--pin: no brief was written\n' + pinStop : pinStop);
    // Each pin keeps the count of notes known then (`notes`), so the next check can tell the last round's notes.
    let taskList = null;
    const taskNotes = async () => (taskList ||= await readSessionNotes(repo, notesDir, { taskOnly: true }));
    // 2026-11-25: it answers what the save is: 'round', or 'short' (the short check of the fix, no round; nextCheck). A
    // repeat at one commit and a new round are told apart the way addPin tells them. Rounds are counted without the
    // short checks (countedRounds). A short check made twice at one commit stays one. 2026-12-12 (item 6): no round
    // limit: it never refuses.
    const guardRound = async (kind) => {
      const pins = myPins();
      if (!pins.length) return 'round';
      const last = pins[pins.length - 1];
      const again = last.kind === kind && last.commit === head && last.tree === git(repo, ['rev-parse', head + '^{tree}']);
      if (again && last.short) return 'short';
      const counted = countedRounds(pins);
      // Review of light path A (2026-12-01): on a one-round size every fix after the review gets the short check, with or
      // without a note (a fix found in the final checks has none); the push guard needs a reviewer run after it.
      return nextCheck({ kind, round: again ? counted : counted + 1, size: savedSize(notesDir, splitPr) });
    };
    const noteCount = async () => { const got = await taskNotes(); return got.failed ? undefined : got.list.reduce((max, n) => Math.max(max, Number(n.n) || 0), 0); };
    // 2026-12-16 (Codex review PR 113, family 25, round 2): the check lines with the saved split of the notes folder: a line
    // it holds for another PR keeps its C number, closes no place and is asked no tag; any other mark counts for nothing.
    // Round 2 recheck: the split as check-ticket-lines keeps it (splitOf): an entry for a line lines.md no longer has holds nothing.
    const checkRowsNow = checkRows(fs.readFileSync(o.check, 'utf8'), splitOf(notesDir));
    const checks = checkRowsNow.map((r) => r.text);
    if (!checks.length) throw new Error('the check file has no lines');
    const checkAside = new Set(checkRowsNow.filter((r) => r.aside).map((r) => r.n));
    const linesText = fs.readFileSync(o.lines, 'utf8');
    const ticketLines = readLines(linesText);
    if (!ticketLines.length) throw new Error('the ticket lines file has no lines');
    // The lines the owner dropped (lines.mjs --drop): no Check line is asked for them, and the briefs list them.
    // 2026-12-16 (Codex review PR 113, F30): only a set-aside mark the saved split of the notes folder holds counts.
    const dropped = (typeof ticketLinesTool.droppedLines === 'function' ? ticketLinesTool.droppedLines(linesText, notesDir) : [])
      .map(d => Number(String(d && typeof d === 'object' ? d.n ?? d.number : d).replace(/^T/i, ''))).filter(n => Number.isInteger(n) && n >= 1 && n <= ticketLines.length)
      .map(n => ({ n, text: ticketLines[n - 1] }));
    const gaps = coverageProblems(ticketLines, checks, dropped.map(d => d.n), checkAside);
    if (gaps.length) throw new Error('the Check lines do not cover the ticket:\n  ' + gaps.join('\n  '));
    // 2026-11-18: a requested --outside file that is missing is refused; the default stays lenient.
    if (o.outside && !fs.existsSync(o.outside)) throw new Error('--outside file not found: ' + o.outside);
    // 2026-12-12 (owner, PR 2 FAST PATH item 14: "One backlog file"): the default is the repository's backlog file
    // (backlog.mjs), at its fixed place under the Sanad state folder; `git config sanad.outsideList` is no longer read.
    const outsideFile = path.resolve(o.outside || backlogFile(repo)).replace(/\\/g, '/');
    const listFile = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
    // With a pin the changed files are the pinned commit's own (changeSet); nothing untracked is under review.
    const tracked = set ? set.files : git(repo, ['diff', '--name-only', '-z', mergeBase]).split('\0').filter(Boolean);
    const untracked = set ? [] : git(repo, ['ls-files', '-z', '--others', '--exclude-standard']).split('\0').filter(Boolean);
    const changedFiles = [...tracked.map(name => ({ name })), ...untracked.filter(n => !tracked.includes(n)).map(name => ({ name, untracked: true }))];
    const changed = changedFiles.map(f => f.name);
    const outsideText = listFile(outsideFile);
    // This task's own decisions (decisions.json). A broken file stops the brief by name; it is never read as "none".
    const decisions = decisionLines(readDecisions(notesDir));
    // F14: the default list is the backlog: its items are open and not decided in this task (BACKLOG_HEAD).
    const outside = { ...splitOutside(outsideItems(outsideText, { backlog: !o.outside }), changed), decided: decidedItems(outsideText, { backlog: !o.outside }), decisions, backlog: !o.outside };
    // 2026-12-15 (owner, 1.5.0 item 2): the owner's scope for every brief: <notes>/scope.md, else the ticket text.
    let ticketText = '';
    try { ticketText = fs.readFileSync(o.ticket, 'utf8'); } catch { ticketText = ''; }
    const scope = readScope(notesDir, ticketText, splitPr);
    // 2026-12-15 (owner, 1.5.0 item 3): the new-side line ranges of the change since the last review. Unreadable: none
    // (the brief then names the files and the diff command only).
    const fixRanges = (from, to) => {
      try { return changedRanges(execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-renames', from, to, '--'], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })); }
      catch { return null; }
    };
    // 2026-11-18 (audit finding 4): a proof log that was asked for and is not there is a usage error, never skipped.
    const missingLog = (o['proof-log'] || []).find(f => !fs.existsSync(f));
    if (missingLog) throw new Error('--proof-log file not found: ' + missingLog);
    const logs = (o['proof-log'] || []).map(f => ({ name: path.basename(f), text: fs.readFileSync(f, 'utf8') }));
    const proof = proofLines(logs, logs.length ? treeId(repo) : '');
    const lightLane = !proof.length && onLightLane(repo, base);
    const facts = sizeFacts(repo, base);
    const signalKeys = Object.keys(facts.signals || {}).filter(k => TRACE[k]);
    const keepPin = (round) => {
      const ref = pinRef(task, round);
      try { execFileSync('git', ['update-ref', ref, head], { cwd: repo, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' }); return ''; }
      catch (e) { return `NOTE: the ref ${ref} could not be written (${String(e.stderr || e.message).trim().split(/\r?\n/)[0]}): commit ${head.slice(0, 12)} is not kept alive after an amend.\n`; }
    };
    // 2026-12-12 (PR 3, D2): a large fix on a Claude task without Codex is read by the second reviewer, from its own brief
    // (the ticket and the fix's diff, <brief>-second.md). { other, line }: the seat for the launch and the line to print.
    const bigFixSecond = ({ engine: eng, bigFix, briefFile, branch: br, from }) => {
      if (eng !== 'claude' || !bigFix) return { other: 'codex', line: '' };
      const seat = otherSeat(process.env, notesDir);
      if (seat === 'codex') return { other: seat, line: '' };
      if (seat.blocker) return { other: seat, line: seat.blocker + '\n' };
      const file = secondBriefPath(briefFile);
      fs.writeFileSync(file, buildSecondBrief({ repo, branch: br, ticket: fs.readFileSync(o.ticket, 'utf8'), diff: secondDiff({ repo, from, to: head }), size: savedSize(notesDir, splitPr), scope }));
      return { other: seat, line: `SECOND: ${file} · ${seat.agent} (${seat.why})\n` };
    };
    if (o.recheck) {
      const pins = myPins();
      if (!pins.some(p => p.kind === 'full')) throw new Error(`--recheck needs a full review round first, and ${notePaths(notesDir).pins} holds none: run the review with --pin, make the fix, commit it, then --recheck`);
      // The brief made twice at one commit is one round: the fix still starts at the pin before it.
      const again = pins.length > 1 && pins[pins.length - 1].kind === 'recheck' && pins[pins.length - 1].commit === head;
      const last = pins[pins.length - (again ? 2 : 1)];
      if (last.commit === head) throw new Error(`--recheck: nothing to re-check, HEAD is still commit ${head.slice(0, 12)} of round ${last.round}. Commit the fix first.`);
      if (!git(repo, ['rev-parse', '--verify', '--quiet', last.commit + '^{commit}'])) throw new Error(`--recheck: commit ${last.commit.slice(0, 12)} of round ${last.round} is not in this repository any more (its ref ${pinRef(task, last.round)} is gone), so the fix cannot be told from the rest. Run a full round with --pin.`);
      const files = rangeFiles(repo, last.commit, head);
      const before = Array.isArray(last.signals) ? last.signals : null;
      const tooLarge = recheckTooLarge({ files, newSignals: before ? signalKeys.filter(k => !before.includes(k)) : [] });
      // 2026-11-25 (owner): after a one-round size's review, the tool picks the check from what changed (nextCheck). A short check
      // is no round: one whole-diff reviewer on the fix (and the risk reviewer when a changed file carries a risk
      // signal); a fix of test files only gets its changed test lines read. Every finding is still written.
      // 2026-12-15 (owner, 1.5.0 item 44): after an early round (--pin --early) the change since its pin holds the remaining
      // tests, which no reviewer read yet: it goes back as the re-check round's diff only, never as the short check (which
      // takes the rest as reviewed).
      const kindOfCheck = last.kind === 'full' && last.early === true ? 'round' : await guardRound('recheck');
      if (kindOfCheck === 'short') {
        // Test files only, judged on the two commits themselves (`git diff <last checked commit> HEAD`, the files above),
        // never against a common ancestor (review: an amend that puts product code back to the base looked tests-only).
        // And the size check's own tests-only rule on that same range: a test-named file that product code imports is
        // product code (review: a fix of test/helpers.js, imported by a.js, looked tests-only). Unsure is product code.
        let testsOnly = files.length > 0 && files.every((f) => TEST_FILE.test(f.name));
        if (testsOnly) { try { testsOnly = sizeTask({ repo, range: { from: last.commit, at: head } }).testsOnly === true; } catch { testsOnly = false; } }
        const range = testsOnly ? { rows: [], callers: '' } : sizeFacts(repo, base, { extra: ['--from', last.commit, '--at', head] });
        const notes = await readSessionNotes(repo, notesDir);
        const risk = testsOnly ? {} : facts.signals ? fixSignals(facts.signals, files) : null;
        const withRisk = risk === null || Object.keys(risk).length > 0;
        const afterRound = countedRounds(pins);
        // Review (2026-11-29, Codex note 2): a large fix's other-engine read is a seat of the check, so it counts only once it reported.
        const saved = addPin(notesDir, { kind: 'recheck', short: true, testsOnly, commit: head, tree: git(repo, ['rev-parse', head + '^{tree}']), mergeBase, seats: ['whole diff', ...(withRisk ? ['risk files'] : []), ...(tooLarge.length ? ['other engine'] : [])], frozen: '', signals: signalKeys, noteCount: await noteCount(), ...stamp });
        const refNote = keepPin(saved.round);
        const branchNow = git(repo, ['branch', '--show-current']) || '(detached)';
        const briefFile = path.join(notesDir, `brief-short-${saved.round}.md`), launchFile = path.join(notesDir, 'launch.md');
        const engineNow = resolveEngine(notesDir, o.engine);
        fs.writeFileSync(briefFile, buildRecheckBrief({ repo, branch: branchNow, from: last.commit, to: head, code: codeBlock({ repo, mergeBase: last.commit, pin: head, rows: range.rows || [] }), round: saved.round, fromRound: last.round, files, callers: testsOnly ? { tests: true } : range.failed ? { failed: range.failed } : { text: range.callers }, notes, decided: outside.decided, decisions, notesDir: notesDir.replace(/\\/g, '/'), pr: splitPr, short: { afterRound, testsOnly, tooLarge }, scope, ranges: fixRanges(last.commit, head), split: await splitLinesFor(notesDir, splitPr) }));
        const second = bigFixSecond({ engine: engineNow, bigFix: tooLarge.length > 0, briefFile, branch: branchNow, from: last.commit });
        fs.writeFileSync(launchFile, buildRecheckLaunch({ brief: briefFile.replace(/\\/g, '/'), repo, round: saved.round, engine: engineNow, risk, files, short: true, bigFix: tooLarge.length > 0, other: second.other, base }));
        const code = files.filter(f => isCodeFile(f.name) && !TEST_FILE.test(f.name));
        process.stdout.write(refNote + `ENGINE: ${engineNow}\n` + second.line +
          `SHORT CHECK: after round ${afterRound}, the last round (no new round) · ${testsOnly ? 'test files only' : 'product code'} · git diff ${last.commit.slice(0, 12)} ${head.slice(0, 12)} · ${files.length} file(s), ${code.reduce((s, f) => s + f.lines, 0)} code line(s) · seats: ${saved.seats.join(', ')}\n` +
          `BRIEF: ${briefFile}\nLAUNCH: ${launchFile}\n`);
        return;
      }
      // 2026-11-29 (owner, task 2): a fix over the limit is no new review of the whole change any more. It is re-checked as
      // its own diff, read whole, and the other engine's fresh-eyes seat reads it in full once, beside the re-check.
      {
        if (tooLarge.length) process.stdout.write(`LARGE FIX: ${tooLarge.join('; ')}. The fix is re-checked as its own diff, read whole, and the other engine's fresh eyes reads it once; no review of the whole change.\n`);
        // The callers of what the fix changed, from the size check's range form. No answer is said, never shown as "none".
        const range = sizeFacts(repo, base, { extra: ['--from', last.commit, '--at', head] });
        const notes = await readSessionNotes(repo, notesDir);
        // With no signals (the size check failed) the risk reviewer re-checks too: nothing says the fix is free of risk.
        const risk = facts.signals ? fixSignals(facts.signals, files) : null;
        // 2026-12-16 (Codex review PR 113, family 31): after an early round the re-check launches that round's seats on the
        // whole diff since its pin: the risk reviewer when it had one, and the other engine (or the second reviewer).
        const early = last.kind === 'full' && last.early === true ? (Array.isArray(last.seats) ? last.seats : reviewSeats(savedSize(notesDir, splitPr), resolveEngine(notesDir, o.engine))) : null;
        const earlyRisk = Boolean(early && early.includes('risk files')), earlyOther = Boolean(early && early.includes('other engine'));
        const earlyFresh = Boolean(early && early.includes('fresh eyes') && early.includes('whole diff'));
        const withRisk = risk === null || Object.keys(risk).length > 0 || earlyRisk;
        const saved = addPin(notesDir, { kind: 'recheck', commit: head, tree: git(repo, ['rev-parse', head + '^{tree}']), mergeBase, seats: ['whole diff', ...(withRisk ? ['risk files'] : []), ...(earlyFresh ? ['fresh eyes'] : []), ...(tooLarge.length || earlyOther ? ['other engine'] : [])], frozen: '', signals: signalKeys, noteCount: await noteCount(), ...stamp });
        const refNote = keepPin(saved.round);
        const branchNow = git(repo, ['branch', '--show-current']) || '(detached)';
        const briefFile = path.join(notesDir, `brief-recheck-${saved.round}.md`), launchFile = path.join(notesDir, 'launch.md');
        const engineNow = resolveEngine(notesDir, o.engine);
        fs.writeFileSync(briefFile, buildRecheckBrief({ repo, branch: branchNow, from: last.commit, to: head, code: codeBlock({ repo, mergeBase: last.commit, pin: head, rows: range.rows }), round: saved.round, fromRound: last.round, files, callers: range.failed ? { failed: range.failed } : { text: range.callers }, notes, decided: outside.decided, decisions, notesDir: notesDir.replace(/\\/g, '/'), pr: splitPr, bigFix: tooLarge, scope, ranges: fixRanges(last.commit, head), split: await splitLinesFor(notesDir, splitPr) }));
        const second = bigFixSecond({ engine: engineNow, bigFix: tooLarge.length > 0 || earlyOther, briefFile, branch: branchNow, from: last.commit });
        fs.writeFileSync(launchFile, buildRecheckLaunch({ brief: briefFile.replace(/\\/g, '/'), repo, round: saved.round, engine: engineNow, risk, files, bigFix: tooLarge.length > 0, other: second.other, base, early }));
        const code = files.filter(f => isCodeFile(f.name) && !TEST_FILE.test(f.name));
        process.stdout.write(refNote + (facts.failed ? `SIZE CHECK FAILED: ${facts.failed}\n` : '') + `ENGINE: ${engineNow}\n` + second.line +
          `RECHECK: round ${saved.round} · git diff ${last.commit.slice(0, 12)} ${head.slice(0, 12)} · ${files.length} file(s), ${code.reduce((s, f) => s + f.lines, 0)} code line(s) in ${code.length} code file(s) · seats: ${saved.seats.join(', ')} · notes: ${notes.failed ? 'not read (' + notes.failed + ')' : notes.list.length} · callers: ${range.failed ? 'not given' : range.callers ? 'yes' : 'none found'}\n` +
          `BRIEF: ${briefFile}\nLAUNCH: ${launchFile}\n`);
        return;
      }
    }
    // The places list is searched again in this folder first, so a place that appeared after it was written
    // is on it (and open) before any brief is written.
    const placesFile = o.places && path.resolve(o.places);
    const places = placesFile ? refreshPlaces(placesFile, { repo }) : null;
    const refusal = placesRefusal({ measured: measuredSize(facts), list: places, file: placesFile, checkCount: checks.length, repo, aside: checkAside });
    if (refusal) throw new Error(refusal);
    const placesState = places && checkPlaces(places, { checkCount: checks.length, aside: checkAside });
    const branch = git(repo, ['branch', '--show-current']) || '(detached)';
    const ticket = fs.readFileSync(o.ticket, 'utf8');
    const out = path.resolve(o.out), fresh = out.replace(/(\.md)?$/, '-fresh.md'), launch = path.join(path.dirname(out), 'launch.md');
    // 2026-12-19 (owner, 1.6.3 item 3): the size is measured again once the code is written, before the first review: a
    // lower answer is saved (size-recheck.mjs) and its seats are used. The --size of a step printed before that answer is
    // the plan's old size, so it does not raise it again; a larger --size still does. This line wins over "the size used
    // is never smaller than the saved one" (resolveSize), here only.
    let sizeDown = '';
    if (o.pin && !myPins().length && measuredSize(facts)) {
      const file = splitPr ? `size-pr${splitPr}.json` : 'size.json';
      let rec = null, typed = '';
      try { rec = JSON.parse(fs.readFileSync(path.join(notesDir, file), 'utf8')); } catch { rec = null; }
      try { typed = splitPr ? '' : fs.readFileSync(path.join(notesDir, 'size.txt'), 'utf8').trim(); } catch { typed = ''; }
      const mine = rec && (splitPr ? rec.pr === splitPr : true) ? rec : null;
      const again = recheckSize({ notesDir, file, rec: mine, typed, commit: head, live: () => ({ size: measuredSize(facts), signals: facts.signals || {} }), split: Boolean(splitPr) });
      const went = again.rec && again.rec.recheck && again.rec.recheck.commit === head ? again.rec.recheck : null;
      if (went && went.from) {
        sizeDown = went.line + '\n';
        if (SIZES.indexOf(o.size) <= SIZES.indexOf(went.from)) o.size = undefined;
      }
    }
    // 2026-12-22 (third read of 1.6.5, `--pin` typed by hand): the first review waits for the Database optimizer's report here
    // too, as in the printed steps (database-seat.mjs): its pin ends that wait. Read by the saved size, before a --size counts.
    if (o.pin && !myPins().length) {
      const sizeRec = planRecord(notesDir, splitPr || 0);
      const seat = databaseSeat({ notes: notesDir, repo, lane: savedSize(notesDir, splitPr), sizeRec, damaged: Boolean(sizeRec) && !SIZES.includes(sizeRec.saved), begun: true, quick: false });
      if (seat && !seat.ok) throw new Error(`--pin: no round was started: the first review comes after the database report (${seat.why})${seat.launch ? `. Launch this line, save its whole answer as ${path.join(notesDir, SEAT_REPORT).replace(/\\/g, '/')}, then run this again:\n${seat.launch}` : seat.first ? `; first: ${seat.first}` : ''}`);
    }
    const routed = resolveSize(path.dirname(out), o.size, splitPr);
    const chosen = chooseSize(facts, routed);
    const engine = resolveEngine(path.dirname(out), o.engine);
    // 2026-12-21 (owner, 1.6.5 item 4, corrected): the plan's big LOOK lines add the risk-files seat to a Small or Medium
    // task's first round (the same round written again at its own commit included); later rounds and re-checks keep their seats.
    const fulls = myPins().filter((p) => p.kind === 'full');
    const look = LOOK_SIZES.has(chosen.size) && (!fulls.length || (fulls.length === 1 && head && fulls[0].commit === head)) ? planRisk(notesDir, repo, splitPr) : null;
    // A pinned round is saved before its briefs are written, and its commit is kept alive under a local ref. Big
    // only (or a size not known): one read-only folder of the commit, so the author may fix early notes while the
    // reviewers read. When it cannot be made, the pinned diff stays and one NOTE line says so.
    let pinLines = splitFirst + sizeDown, copy = '';
    if (pinning) {
      // The read-only copy is for Big only (the round the author may fix during); a tiny, small or medium round has two
      // seats and no copy.
      const one = Boolean(TWO_REVIEWS[chosen.size]);
      await guardRound('full');
      // 2026-12-15 (owner, 1.5.0 item 44): an early round (--early) has the same seats and is marked on its pin (early), and
      // gets the read-only copy on every size, so the remaining tests and proofs are written while the reviewers read.
      const pin = { kind: 'full', commit: head, tree: git(repo, ['rev-parse', head + '^{tree}']), mergeBase, seats: reviewSeats(chosen.size, engine, { look }), frozen: '', signals: signalKeys, noteCount: await noteCount(), ...(o.early ? { early: true } : {}), ...stamp };
      let saved = addPin(notesDir, pin);
      pinLines += keepPin(saved.round);
      if (o.early && o['no-frozen']) pinLines += `NOTE: no read-only copy (--no-frozen): the reviewers read the pinned commit in the work folder, so no source edit while they read.\n`;
      if ((!one || o.early) && !o['no-frozen']) {
        try { copy = makeCopy({ repo, commit: head, task, round: saved.round }); saved = addPin(notesDir, { ...pin, frozen: copy }); }
        catch (e) { pinLines += `NOTE: the read-only copy of commit ${head.slice(0, 12)} could not be made (${String(e.message || e).split(/\r?\n/)[0]}): the reviewers read the pinned commit in the work folder, so no source edit while they read.\n`; }
      }
      pinLines += `PIN: round ${saved.round} · commit ${head} · ref ${pinRef(task, saved.round)}${copy ? ` · copy ${copy}` : ''}\n`;
      if (o.early) pinLines += `EARLY: round ${saved.round} starts before the remaining tests and the proofs; ${copy ? 'they read the read-only copy, so write the remaining tests and the proofs now' : 'with no copy, no source edit while they read'}; fix each finding as it arrives; whatever changes after their read goes back to them as a diff only (--recheck, once they reported); the final reviewer still reads the final commit\n`;
    }
    // 2026-11-22: the code under review, read at the pinned commit, goes into both briefs.
    const code = codeBlock({ repo, mergeBase, pin: head, rows: facts.rows });
    // 2026-11-22: the second look's hints and how the author answered each one (a not: carries its reason).
    let hints = [];
    try { const sf = notePaths(notesDir).siblings; if (fs.existsSync(sf)) hints = hintsBlock(fs.readFileSync(sf, 'utf8')); } catch { /* no list: no hints */ }
    // 2026-12-15 (owner, 1.5.0 item 8) BEGIN split block: a task split into PRs (<notes>/split.json, split.mjs) reviews the
    // current PR only. Both briefs carry one SPLIT block before the hints: the PR, the ticket lines it reviews, and that the
    // lines of other PRs are set aside, not findings. No split.json (or its lines restored): nothing is added.
    try { const { splitBriefLines } = await import('./split.mjs'); hints = [...splitBriefLines(notesDir, splitPr), ...hints]; } catch { /* no split tool: no block */ }
    // 2026-12-15 (owner, 1.5.0 item 8) END split block.
    fs.writeFileSync(out, buildBrief({ repo, branch, base, mergeBase, ticket, ticketLines, checks, aside: checkAside, outside, facts, size: routed, proof, changed: changedFiles, places, pin: head, copy, dropped, lightLane, code, hints, scope }));
    // The check lines the second look never read (siblings.md in the notes folder). No list, or a list of an earlier
    // release, gives none.
    let lateChecks = [];
    try {
      const siblingsFile = notePaths(notesDir).siblings;
      if (fs.existsSync(siblingsFile)) {
        lateChecks = lateCheckLines(fs.readFileSync(siblingsFile, 'utf8'), fs.readFileSync(o.check, 'utf8'), splitOf(notesDir)) || [];
      }
    } catch { /* a list that cannot be read is the second look's own check to report */ }
    fs.writeFileSync(fresh, buildFreshBrief({ repo, branch, base, mergeBase, ticket, outside: { ...outside, file: outsideFile }, facts, size: routed, changed: changedFiles, places, checks, pin: head, copy, dropped, lateChecks, code, hints, scope }));
    // 2026-11-17: the notes folder is the folder of --out; a saved report names itself, the flag only says so.
    const reqTime = Math.max(fs.statSync(o.lines).mtimeMs, fs.statSync(o.check).mtimeMs);
    const designerDone = designerReport(path.dirname(out), reqTime) || (o['designer-done'] ? '--designer-done' : '');
    // 2026-12-12 (PR 3, D1/D2): a Claude task without Codex gets the second reviewer and its own brief; with Codex, today's plan.
    const other = engine === 'claude' ? otherSeat(process.env, notesDir) : 'codex';
    let secondLine = '';
    if (other !== 'codex' && !other.blocker) {
      const second = secondBriefPath(out);
      fs.writeFileSync(second, buildSecondBrief({ repo: copy || repo, branch, ticket, diff: secondDiff({ repo, from: mergeBase, to: head }), size: chosen.size, scope }));
      secondLine = `SECOND: ${second} · ${other.agent} (${other.why})\n`;
    } else if (other !== 'codex') secondLine = other.blocker + '\n';
    // With a copy, the launch lines name it: the reviewers (and the Codex -C path) read the pinned commit there.
    fs.writeFileSync(launch, buildLaunch({ brief: out.replace(/\\/g, '/'), fresh: fresh.replace(/\\/g, '/'), repo: copy || repo, branch, size: chosen.size, sizeNote: chosen.note, facts, changed: changedFiles, designerDone, engine, other, guides: stackGuides(repo), base, workRepo: repo, look }));
    process.stdout.write((chosen.note ? chosen.note + '\n' : '') + (facts.failed ? `SIZE CHECK FAILED: ${facts.failed}\n` : '') + `ENGINE: ${engine}\n` + pinLines + secondLine +
      (look ? `LOOK: the plan's LOOK lines add the risk files seat to this first ${chosen.size} round (${Object.keys(look.signals).map((k) => SIGNALS[k].label).join('; ') || 'the saved size record does not say which, so the seat is added'})\n` : '') +
      `BRIEF: ${out} · ${checks.length} check line(s) C1..C${checks.length} · ${outside.other.length + outside.touched.length} known item(s), ${outside.touched.length} in touched files, ${outside.decided.length + decisions.length} decided · callers: ${facts.failed ? 'SIZE CHECK FAILED' : facts.callers ? 'yes' : 'none yet'} · proof: ${proof.length ? 'yes' : lightLane ? 'none (light path)' : 'none yet'} · ${changedFiles.length} changed file(s), ${changedFiles.length - tracked.length} new untracked · places: ${placesState ? `${placesState.count}, ${placesState.open.length} open` : 'none (text-only change)'}\n` +
      `FRESH: ${fresh}\nLAUNCH: ${launch}\n`);
  })(); } catch (error) {
    process.stderr.write('REVIEW-BRIEF: ' + error.message + '\nUsage: node review-brief.mjs (--notes <dir> | --out <brief.md> --ticket <file> --lines <file> --check <file>) [--repo <path>] [--base <ref>] [--outside <file>] [--places <file>] [--size <size>] [--proof-log <file>] [--designer-done] [--engine claude|codex] [--pin [--early] [--no-frozen] | --recheck | --drop-pins]\n');
    process.exitCode = 2;
  }
}
