#!/usr/bin/env node
// run-steps.mjs — runs the printed steps of a task in order, as three commands of sanad.mjs:
//   sanad.mjs start ... --names <a,b> [--data <owner.field>]   the lines file, the places search, the check lines, the
//                                                             second-look brief (its LAUNCH line is printed)
//   sanad.mjs round [--repo <repo>] [--notes <dir>]            the round's routine commands (steps.mjs roundPlan)
//   sanad.mjs end   [--repo <repo>] [--notes <dir>]            the PR text and the gate with ready (its PR text item checks it)
//
// 2026-12-07 (owner, speed part 1; test 9: a small task took 190 tool calls, 9 pre-review runs and 12 worker launches that
// each cost 15 to 30 s to start for a command of a few seconds): the printed path becomes a few commands that each run
// their own steps in order and stop at the first failure. The round is one shell job the main session starts itself, in
// the background; no worker agent runs it.
//
// What the guards read (the trust rules, unchanged in kind):
// - Each step runs exactly the command `sanad.mjs next` prints, through bash, in the repository's top folder.
// - Every line a step prints is passed on indented ("  | "), so no output of a test or a tool can start a line the guards
//   read. Only two kinds of line are printed as they are, each after it was checked on disk:
//     CHECK_COMPLETED <receipt>   the last stdout line of an evidence.mjs step, whose receipt file (metadata.json under
//                                 the spec's outputRoot) has the same run id and status;
//     SANAD-RECORD pre-review ... the record line of a whole pre-review run, equal to the line of the saved record.
// - Each step starts with a `RUN STEP <n> (<step>): $ <command>` line, so a reader can tell the steps apart.
// - A step that a record shows done on this tree is not run again (the plan is read from the records before each batch).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { gitBash, bashEnv } from './git-bash.mjs';
import { recordLine } from './trusted.mjs';
import { readFullRun } from './pre-review-cache.mjs';
import { installText, roundPlan, STEPS } from './steps.mjs';
import { commitsSince, squashCommand } from './check-commits.mjs';
import { markFirstTaskDone } from './first-task.mjs';
import { jobOut } from './wait-job.mjs';
import { besideCount } from './evidence.mjs';
import { BESIDE_ENV, HELD_ENV, holdTestMachine } from './test-machine-lock.mjs';
import { readBesideLine } from './cores.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `run-steps.mjs — runs the printed steps of a task in order, and stops at the first failure (sanad.mjs start --names, round, end).
Usage: node run-steps.mjs round|end [--repo <repo>] [--notes <dir>]
       node run-steps.mjs start [--repo <repo>] [--notes <dir>] --names <a,b> [--data <owner.field>]
Each step's lines are passed on indented under its own heading line; only checked receipt and record lines are printed as they are.
Example: node {script} round --repo /work/shop --notes /work/notes/shop-142`);

export const STEP_HEAD = 'RUN STEP';
// 2026-12-12 (owner, PR 3 item 5, D7): printed by `end` after END DONE, on every task.
export const EXPLAIN_TASK = 'EXPLAIN THE TASK: three plain lines — what was asked or wrong, what changed, how it was checked';
// 2026-12-12 (Codex review PR 111 F24): `end` promised three lines and printed one that only described them. It now prints
// the three lines too, one per item, each naming where its words come from; the builder says each in the developer's
// language. `notes`: the task's notes folder.
// 2026-12-12 (Codex re-check, PR 111 F24): the three lines still only said where to look and read no result. Each is now
// filled from the task's own results: line 1 from the ticket's text, line 2 from the PR text's "What changed and why"
// part, line 3 from the GATE and READY lines the gate step printed (`said`: the lines the end steps printed). A result
// that is not there, or a PR text line still in <…>, is named as missing on its line, never guessed. Each line keeps
// one line: its words are cut at 200 characters and no line break of a file is printed. options: { ticket (the ticket
// file; default <notes>/ticket-text.md), said (the printed lines) }.
const EXPLAIN_MAX = 200;
const oneLine = (s) => { const t = String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim(); return t.length > EXPLAIN_MAX ? `${t.slice(0, EXPLAIN_MAX - 1)}…` : t; };
const readOr = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const isPlaceholder = (l) => /^<[^>]*>$/.test(l.trim());
// 2026-12-13 (Codex re-check r2, PR 111 F9): a ticket that starts with a template's heading ("# Bug report") explained the
// task as "Bug report" only. A line that is only such a label (a heading or a plain line, with or without bold marks or a
// colon) says nothing of this task: the first line after it with words is used. A label with more words ("Bug 412",
// "Bug report: the due date is wrong") is kept as it is.
const TEMPLATE_LABEL = /^(?:bug(?:\s+report)?|bug\s*fix|defect|incident|issue|ticket|task|story|user\s+story|feature(?:\s+request)?|request|report|description|summary|overview|context|background|details?|problem(?:\s+statement)?|title|what\s+happened)\s*:?$/i;
const isLabel = (l) => TEMPLATE_LABEL.test(l.replace(/^(?:\*\*|__)(.*)(?:\*\*|__)$/, '$1').replace(/(?:\*\*|__)/g, '').trim());
// The first line with words of a text: a heading's or a list item's mark is left out; a line in <…> is a placeholder.
function firstWords(text) {
  let fence = false;
  for (const raw of String(text).split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(raw)) { fence = !fence; continue; }
    if (fence || /^\s*<!--/.test(raw)) continue;
    const l = raw.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|>\s*|\d+[.)]\s+)/, '').trim();
    if (l && !isLabel(l)) return l;
  }
  return '';
}
// The first line of the PR text's "What changed and why" part (any heading level, any case), or of the whole text when it
// has no such heading; '' when there are no words, and the placeholder itself when that line is still the one to fill.
function changedWords(body) {
  const rows = String(body).split(/\r?\n/);
  const head = rows.findIndex((l) => /^\s*#{1,6}\s+what changed\b/i.test(l));
  if (head < 0) return firstWords(rows.filter((l) => !/^\s*#{1,6}\s/.test(l)).join('\n'));
  const next = rows.findIndex((l, i) => i > head && /^\s*#{1,6}\s/.test(l));
  return firstWords(rows.slice(head + 1, next < 0 ? rows.length : next).join('\n'));
}
export const explainTaskLines = (notes, options = {}) => {
  const at = (name) => `${String(notes || '<notes>').replace(/\\/g, '/')}/${name}`;
  const ticketFile = options.ticket ? String(options.ticket).replace(/\\/g, '/') : at('ticket-text.md');
  const bodyFile = at('pr-body.md');
  const ticket = notes || options.ticket ? firstWords(readOr(ticketFile)) : '';
  const changed = notes ? changedWords(readOr(bodyFile)) : '';
  const said = (Array.isArray(options.said) ? options.said : []).map((l) => String(l).replace(/^\s*\|\s?/, '').trim());
  const last = (re) => [...said].reverse().find((l) => re.test(l)) || '';
  const gate = last(/^GATE: /), ready = last(/^READY: /);
  const asked = ticket ? `from the ticket (${ticketFile}): ${oneLine(ticket)}` : `missing — the ticket (${ticketFile}) has no words: ask the developer what was asked`;
  const what = changed && !isPlaceholder(changed) ? `from the PR text (${bodyFile}): ${oneLine(changed)}`
    : `missing — the PR text (${bodyFile}) ${changed ? 'still holds the line in <…> to fill' : 'has no words'}: write what changed and why there first`;
  const how = [gate ? oneLine(gate) : 'missing — no GATE line was printed', ready ? oneLine(ready) : 'missing — no READY line was printed'].join(' · ');
  return [
    `EXPLAIN THE TASK 1/3: what was asked or wrong — ${asked}`,
    `EXPLAIN THE TASK 2/3: what changed — ${what}`,
    `EXPLAIN THE TASK 3/3: how it was checked — from the GATE and READY lines above: ${how}`,
  ];
};
const MAX_BATCHES = 8;

/** Runs one printed command line through bash in `cwd`: { code, stdout: [lines], all: [lines in arrival order] }. `more`: its own variables. */
export function runShell(text, cwd, onLine = () => {}, more = {}) {
  return new Promise((resolve) => {
    let child;
    // 2026-12-08 (last fix part 2, C7): SANAD_RUN_STEP=1 tells evidence.mjs that this runner reads its receipt itself
    // (checkedReceipt), so it prints no PIPED line here.
    // 2026-12-16 (Codex review PR 113, family 13): SANAD_JOB_OUT names this job's output file to a suite step's record
    // (wait-job.mjs jobOut), since the step's own output is piped here.
    try { child = spawn(gitBash().exe, ['-c', text], { cwd, env: { ...bashEnv(process.env), SANAD_RUN_STEP: '1', SANAD_JOB_OUT: jobOut(), ...more }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) { const line = `could not start bash: ${error.message}`; onLine(line); resolve({ code: 127, stdout: [], all: [line] }); return; }
    const stdout = [], all = [];
    const reader = (into) => { let rest = ''; return { push(chunk) { rest += chunk; const parts = rest.split(/\r?\n/); rest = parts.pop(); for (const l of parts) { into?.push(l); all.push(l); onLine(l); } }, end() { if (rest) { into?.push(rest); all.push(rest); onLine(rest); } rest = ''; } }; };
    const out = reader(stdout), err = reader(null);
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => out.push(d)); child.stderr.on('data', (d) => err.push(d));
    child.on('error', (error) => { all.push(`could not start bash: ${error.message}`); });
    child.on('close', (code, signal) => { out.end(); err.end(); resolve({ code: code ?? (signal ? 128 : 1), stdout, all }); });
  });
}

// The spec file of a printed evidence command (`node <gate>/evidence.mjs --spec <file>`), or ''.
function specOf(text) {
  const m = /evidence\.mjs'?\s+--spec\s+('(?:[^']|'\\'')*'|\S+)\s*$/.exec(String(text));
  if (!m) return '';
  const w = m[1];
  return w.startsWith("'") ? w.slice(1, -1).replace(/'\\''/g, "'") : w;
}

/** The last stdout line of an evidence step when it is a receipt line whose receipt file on disk agrees, else ''. */
export function checkedReceipt(text, stdout) {
  const spec = specOf(text);
  const last = [...stdout].reverse().find((l) => l.trim());
  if (!spec || !last || !last.startsWith('CHECK_COMPLETED ')) return '';
  let rec, root;
  try { rec = JSON.parse(last.slice('CHECK_COMPLETED '.length)); root = JSON.parse(fs.readFileSync(spec, 'utf8')).outputRoot; } catch { return ''; }
  if (!rec || typeof rec.runId !== 'string' || typeof root !== 'string' || !root) return '';
  let names = [];
  try { names = fs.readdirSync(root).filter((n) => n.startsWith('check-')); } catch { return ''; }
  for (const n of names) {
    let meta;
    try { meta = JSON.parse(fs.readFileSync(path.join(root, n, 'metadata.json'), 'utf8')); } catch { continue; }
    if (meta && meta.runId === rec.runId && meta.status === rec.status && String(meta.source?.treeAfter || '') === String(rec.source?.treeAfter || '')) return last;
  }
  return '';
}

/** The record line of a whole pre-review run when it is the line of the record saved now for `top`, else ''. */
export function checkedRecord(top, lines) {
  const full = readFullRun(top);
  if (!full || !full.tree) return '';
  const want = recordLine('pre-review', full.tree, full);
  return lines.some((l) => l.trim() === want) ? want : '';
}

// 2026-12-15 (owner, 1.5.0 item 17): "Bookkeeping is done by the tool beside the work. A missing piece of bookkeeping never
// fails a round by itself; the tool names the one command that fixes it and goes on." A fixed list of what counts: each
// entry is one plain, certain case, read from the step's own exit code, its own summary lines and the files on disk. When
// a failed step matches one, the round prints `BOOKKEEPING: <what is missing> — fix: <the one command>` and goes on to
// the next step. Every other failure (a failing test, a refused proof, a guard's refusal, any other check) stops the
// round exactly as before. The record the step leaves still says it failed, so the gate and the push guard still ask for
// the piece before a push: only the round goes on.
//   siblings record — a pre-review run whose one failed check is `siblings`, while <notes>/siblings.md (the record that
//                     `siblings.mjs --record` writes) is missing and the second look's answer <notes>/siblings-report.md
//                     is there: the look was done, only its record was not written.
const PRE_REVIEW_SUMMARY = /^PRE-REVIEW(?: \(before the proof\))?: (\d+) of (\d+) checks passed\b/;
/** The names of the checks a pre-review run printed as failed (its own `  ✗ <name>` lines, never an indented line). */
export function failedChecks(lines) {
  const out = [];
  for (const l of lines || []) {
    const m = /^ {2}✗ (.+?)(?: — NOT RUN| \((?:same code: [^)]*|[\d.]+ s)\))?\s*$/.exec(String(l));
    if (m) out.push(m[1]);
  }
  return out;
}
const nonEmptyFile = (file) => { try { return fs.statSync(file).isFile() && fs.statSync(file).size > 0; } catch { return false; } };
export const BOOKKEEPING = [
  {
    id: 'siblings record',
    applies: ({ text, code, lines, notes }) => {
      if (code !== 1 || !notes || !/pre-review\.mjs'?(?:\s|$)/.test(String(text))) return false;
      const summaries = (lines || []).map((l) => PRE_REVIEW_SUMMARY.exec(String(l))).filter(Boolean);
      if (summaries.length !== 1 || Number(summaries[0][2]) - Number(summaries[0][1]) !== 1) return false;
      const failed = failedChecks(lines);
      if (failed.length !== 1 || failed[0] !== 'siblings') return false;
      return !fs.existsSync(path.join(notes, 'siblings.md')) && nonEmptyFile(path.join(notes, 'siblings-report.md'));
    },
    what: ({ notes }) => `the second look's record ${slash(path.join(notes, 'siblings.md'))} is missing, though its answer ${slash(path.join(notes, 'siblings-report.md'))} is there`,
    fix: ({ notes, gate }) => `node ${sh(slash(path.join(gate, 'siblings.mjs')))} --record ${sh(slash(path.join(notes, 'siblings-report.md')))} --notes ${sh(slash(notes))}`,
  },
];
/**
 * The BOOKKEEPING line for a failed step when its failure is only a missing piece of bookkeeping on the list, else ''.
 * { step, text, code, lines (every line the step printed), notes (the task's notes folder), gate (the gate scripts folder) }.
 */
export function bookkeepingOf(o) {
  for (const b of BOOKKEEPING) {
    let hit = false;
    try { hit = b.applies(o) === true; } catch { hit = false; }
    if (hit) return `BOOKKEEPING: ${b.what(o)} — fix: ${b.fix(o)}`;
  }
  return '';
}

// 2026-12-20 (owner, 1.6.4 item 6: "If it is unreachable, run here and say so in one line"; Codex attack on PR 118): the copy to
// a second PC that does not answer (remote-sync.sh exit 4, its REMOTE-DOWN line) stopped the whole round, so the checks never
// reached this PC. The round goes on: each check after it finds the same and runs here. Any other failed copy stops it.
export function secondPcDown(text, code, lines) {
  return code === 4 && /\/remote-sync\.sh['"]?\s*$/.test(String(text)) && (lines || []).some((l) => /^REMOTE-DOWN\b/.test(String(l)))
    ? 'HERE: the second PC does not answer, so the next steps run on this PC' : '';
}

/** Runs one step and prints its lines (indented) and the checked record lines. { code }. */
// 2026-12-15 (owner, 1.5.0 item 17): `kept`, when given, receives every line the step printed (for bookkeepingOf).
// 2026-12-22 (1.6.5 addition U): `more`: the step's own variables; `onLine`: each line as it comes (pairOf).
async function runStep(n, step, text, top, print, kept = null, { more = {}, onLine = () => {} } = {}) {
  print(`${STEP_HEAD} ${n} (${step}): $ ${text}`);
  const began = Date.now();
  const raw = /^LAUNCH: /;
  const held = /^(?:CHECK_COMPLETED |SANAD-RECORD )/;
  const r = await runShell(text, top, (l) => { onLine(l); if (raw.test(l)) print(l); else if (!held.test(l)) print(`  | ${l}`); }, more);
  if (kept) kept.push(...r.all);
  const evidence = specOf(text) ? checkedReceipt(text, r.stdout) : '';
  const record = /pre-review\.mjs/.test(text) && !/--before-proof/.test(text) ? checkedRecord(top, r.all) : '';
  for (const l of r.all.filter((x) => held.test(x))) {
    if ((evidence && l === evidence) || (record && l.trim() === record)) print(l);
    else print(`  | ${l}`);
  }
  print(`${STEP_HEAD} ${n} (${step}): exit ${r.code} in ${Math.round((Date.now() - began) / 1000)} s`);
  return r.code;
}

// 2026-12-22 (owner, 1.6.5 addition U): "The re-check, the full proof and any full suite owed locally start together, on the
// second PC when it is available, within its core limit." A batch that holds the proof and the suite runs them as a pair:
//  - the proof says in one BESIDE line, before its first run, how many cores it leaves (cores.mjs shareCores), or why none;
//  - then the suite (and the tests beside it) starts with exactly that number as its worker count, one run after another. The
//    two carry one pair id, so the heavy-job lock (test-machine-lock.mjs) lets these two share and nobody else;
//  - when the proof cannot share, or the suite's command takes no worker count for certain, they take turns as before: the
//    suite starts after a proof that passed, and one line says why. The tests of the changed code wait for the lock alone.
// A proof that fails brings a fix, so no run of the suite starts after it; one that runs already goes on to its end.
/** The pair of a batch's chains (each [{ l, k }]): { id, proofs, lane, turns: [{ g, why }] }, or null when it holds none. */
export function pairOf(groups) {
  const all = groups.flat(), proofs = all.filter(({ l }) => l.step === 'proof');
  if (!proofs.length || !all.some(({ l }) => l.step === 'suite') && !proofs.some(({ l }) => / --breaks /.test(l.text))) return null;
  const lane = [], turns = [];
  for (const g of groups) {
    if (!g.every(({ l }) => l.step === 'suite' || l.step === 'tests')) continue;
    let counted = false;
    try { counted = g.every(({ l }) => Boolean(besideCount(JSON.parse(fs.readFileSync(specOf(l.text), 'utf8')), 1))); } catch { counted = false; }
    if (counted) lane.push(g);
    else if (g.some(({ l }) => l.step === 'suite')) turns.push({ g, why: 'its test command takes no worker count Sanad knows' });
  }
  // 2026-12-22 (third read of 1.6.5): the lane runs one chain after another, and the tests of the changed code came first: a
  // long one kept the suite waiting till after the proof. The suite goes first.
  const later = (g) => (g.some(({ l }) => l.step === 'suite') ? 0 : 1);
  lane.sort((a, b) => later(a) - later(b));
  return lane.length || turns.length ? { id: `${process.pid}-${crypto.randomBytes(8).toString('hex')}`, proofs, lane, turns } : null;
}

// `s`: the sanad.mjs module. Run from sanad.mjs itself it is handed in: an import of the entry module from inside its own
// top-level await never settles.
async function facts(repo, notes, s0) {
  const s = s0 || await import('./sanad.mjs');
  const ask = { repo: path.resolve(repo || '.'), notes: notes ? path.resolve(notes) : '' };
  let f = s.readFacts(ask);
  // As `next` does: after the first review the notes decide the steps, so they are read.
  if (f.pins && f.pins.length) { await s.loadNotesTools(); f = s.readFacts(ask); }
  s.fillSpecs(f);
  return { f, c: f.notesDir ? s.context(f) : null };
}

// 2026-12-22 (third read of 1.6.5): a round started while another round of the same task still ran on the same commit started
// that round's steps again: each heavy one waited for the machine and then ran a second time. The later round waits here until
// the other has ended, and then reads the records again, so what passed meanwhile is not due any more. Another commit, or
// uncommitted work, waits for nothing. The hold is of the round alone: what it starts still finds its own holder (HELD_ENV).
/** Waits for the other round of this task on this commit: { waited, free }; free null when the wait ended without a hold. */
export async function oneRound(f, print, { waitMs = 6 * 60 * 60 * 1000, stepMs } = {}) {
  if (!f.notesDir || !f.git || !f.git.clean || !f.git.head) return { waited: false, free: () => {} };
  const id = crypto.createHash('sha256').update(`${path.resolve(f.notesDir)}\0${f.git.head}`).digest('hex').slice(0, 16);
  const held = process.env[HELD_ENV];
  let waited = false, last = '';
  const say = (line) => {
    last = line;
    if (!waited && /: waiting for /.test(line)) { waited = true; print('ROUND WAITS: another round of this task runs on this very commit; this one goes on when it ends, and starts nothing a second time'); }
  };
  const free = await holdTestMachine('.rounds', 'check', `round ${id}`, { alone: true, same: true, waitMs, say, ...(stepMs ? { stepMs } : {}) });
  if (held === undefined) delete process.env[HELD_ENV]; else process.env[HELD_ENV] = held;
  if (!free) print(`ROUND STOPPED: ${last}`);
  return { waited, free };
}

// `own.free`: ends this round's hold (oneRound); the caller runs it however the round ends.
async function round(o, print, own) {
  const seen = new Set();
  let n = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    let { f, c } = await facts(o.repo, o.notes, o.sanad);
    if (!c) { print('ROUND: no task for this work tree — run sanad.mjs start first'); return 3; }
    // 2026-12-09 (owner, sanad-last-4 item 2): the fix-file list follows the task. Each product file the task changed after
    // the review is added to its side's list before this batch's steps, so the proof's old-code copy takes it back too.
    const s = o.sanad || await import('./sanad.mjs');
    const grown = typeof s.followFixFiles === 'function' ? s.followFixFiles(f.top, f.notesDir, f.base) : [];
    for (const g of grown) print(`FIX FILES: ${g.side} += ${g.added.join(', ')} — changed after the review and not on the list; the proof's old-code copy takes them back too`);
    if (grown.length) ({ f, c } = await facts(o.repo, o.notes, o.sanad));
    // 2026-12-08 (owner, last fix part 2, C5; test 11 problem 8): the one-commit rule is read first. With more than one
    // commit since the base the round starts no check: a pre-review run would only fail on it, after 90 s or more.
    if (batch === 0) {
      let since = commitsSince(f.top, f.base);
      // 2026-12-21 (owner, 1.6.5 item 5): "with a clean tree and more than one commit since the base, pre-review makes the one
      // commit itself with the function push-check uses". The round does the same before its first check (pre-review.mjs
      // oneCommitFirst: same tree, the first message, every guard of makeOneCommit); when it declines, the stop below stays.
      if (since && since.commits.length > 1) {
        const { oneCommitFirst } = await import('./pre-review.mjs');
        // 2026-12-21 (Codex review of 1.6.5, B1, B2): the one-commit function is handed in (an import of sanad.mjs from
        // inside its own top-level await never settles: `sanad.mjs round` ended with exit 13), and the task's notes folder
        // is named, so its saved base (task.json) is weighed too.
        const folded = await oneCommitFirst({ repo: f.top, base: f.base, notes: f.notesDir || '', makeOneCommit: s.makeOneCommit });
        if (folded) print(folded);
        since = commitsSince(f.top, f.base);
        if (since && since.commits.length < 2) ({ f, c } = await facts(o.repo, o.notes, o.sanad));
      }
      if (since && since.commits.length > 1) {
        print(`SQUASH FIRST: ${since.commits.length} commits since ${f.base}; the round starts no check until there is one`);
        print(`  $ ${squashCommand(f.top, since.from)}`);
        print(`  MESSAGE: one Conventional Commit subject (type(scope): what), then start the round again: node ${sh(slash(`${c.gate}/sanad.mjs`))} round --repo ${sh(slash(c.repo))} --notes ${sh(slash(c.notes))}`);
        return 1;
      }
      const turn = await oneRound(f, print);
      if (!turn.free) return 1;
      own.free = turn.free;
      if (turn.waited) ({ f, c } = await facts(o.repo, o.notes, o.sanad));
    }
    // 2026-12-15 (owner, 1.5.0 item 17): o.roundPlan — tests hand in a plan of their own; the round always uses steps.mjs's.
    const plan = (typeof o.roundPlan === 'function' ? o.roundPlan : roundPlan)(c, f);
    const todo = plan.lines.filter((l) => !seen.has(l.text));
    if (!todo.length) {
      for (const w of plan.waits) print(`ROUND WAITS: ${w}`);
      print(n ? `ROUND DONE: ${n} step(s) ran; nothing more is due now. Next: node ${sh(slash(`${c.gate}/sanad.mjs`))} next --repo ${sh(slash(c.repo))}` : 'ROUND DONE: nothing is due now');
      return 0;
    }
    for (const s of plan.says || []) print(s);   // which tests of the suite start now, and why (1.6.3 item 4)
    // 2026-12-09 (owner, sanad-last-4 item 6): the places check stops the round before pre-review starts; it prints
    // pre-review's own FIX line for it, so the builder closes the places as before.
    const stopped = (k, l, code) => {
      if (l.step === 'places' && code === 1) print(`FIX places: open each OPEN place above, then close it: node ${sh(slash(`${c.gate}/places.mjs`))} --close ${sh(slash(path.join(c.notes, 'places.md')))} --set "P<n>=C<k>" (or "P<n>=none: <why>"); then start the round again`);
      print(`ROUND STOPPED at step ${k} (${l.step}): exit ${code}. Fix what it names (commit the fix), then start the round again; the steps before it are not run again while their records hold.`);
    };
    // 2026-12-15 (owner, 1.5.0 item 17): a step whose only failure is a missing piece of bookkeeping (bookkeepingOf) says
    // so in one BOOKKEEPING line, with the one command that fixes it, and the round goes on; any other failure stops it.
    const bookkeeping = (l, code, lines) => (code === 0 ? '' : secondPcDown(l.text, code, lines) || bookkeepingOf({ step: l.step, text: l.text, code, lines, notes: c.notes, gate: c.gate }));
    // The second PC is down: this PC runs the next steps, so the packages missing here are installed now, once (1.6.4 item 3:
    // none is installed here while the second PC answers). { l, k, code } of an install that failed, else null.
    const installHere = async (say) => {
      for (const i of f.installsIfDown || []) {
        const text = installText(i);
        if (seen.has(text)) continue;
        seen.add(text);
        const k = ++n, code = await runStep(k, 'packages', text, f.top, say);
        if (code !== 0) return { l: { step: 'packages', text }, k, code };
      }
      return null;
    };
    // The lines with no chain first, one after another.
    for (const l of todo.filter((x) => !x.chain)) {
      seen.add(l.text);
      const lines = [];
      const code = await runStep(++n, l.step, l.text, f.top, print, lines);
      const kept = bookkeeping(l, code, lines);
      if (kept) {
        print(kept);
        const failed = secondPcDown(l.text, code, lines) ? await installHere(print) : null;
        if (failed) { stopped(failed.k, failed.l, failed.code); return 1; }
        continue;
      }
      if (code !== 0) { stopped(n, l, code); return 1; }
    }
    // 2026-12-12 (owner, PR 2 item 1, D1: "All checks start together right after the first commit"): then every chain
    // starts at once (the checks before the proof, each side's proof, the tests, later the suite and the full checks),
    // each running its own lines in order. A heavy job waits for this PC's lock inside its own tool, so the heavy ones
    // still run one at a time. Each step's lines are kept and printed whole when it ends, so its RUN STEP line, its own
    // lines and its checked receipt stay together, as the guards read them.
    const chains = new Map();
    for (const l of todo.filter((x) => x.chain)) { if (!chains.has(l.chain)) chains.set(l.chain, []); chains.get(l.chain).push(l); }
    if (chains.size) {
      const groups = [...chains.values()].map((ls) => ls.map((l) => ({ l, k: ++n })));
      for (const g of groups) for (const { l } of g) seen.add(l.text);
      const all = groups.flat();
      if (all.length > 1) print(`ROUND TOGETHER: ${all.length} steps start at once: ${all.map(({ l, k }) => `${k} (${l.step})`).join(', ')}; each step's lines are printed whole when it ends`);
      // 2026-12-22 (addition U): the proof and the suite of this batch, side by side or in turns (pairOf). Each proof answers
      // once: its BESIDE line, or null when it ended (or never ran) without one; `ends`: whether it passed.
      const pair = pairOf(groups);
      const later = () => { let done; const p = new Promise((resolve) => { done = resolve; }); return { p, done }; };
      const proofs = new Map((pair ? pair.proofs : []).map((x) => [x.k, { answer: later(), end: later() }]));
      let broke = false;   // a proof of the pair failed
      const runChain = async (g, more = {}) => {
        for (const { l, k } of g) {
          const kept = [], lines = [];
          const mine = proofs.get(k);
          const onLine = mine ? (line) => { const said = readBesideLine(line); if (said) mine.answer.done(said); } : undefined;
          const code = await runStep(k, l.step, l.text, f.top, (line) => kept.push(line), lines, { more: mine ? { [BESIDE_ENV]: `${pair.id}:${proofs.size}` } : more, onLine });
          if (mine) { if (code !== 0) broke = true; mine.answer.done(null); mine.end.done(code === 0); }
          for (const line of kept) print(line);
          // 2026-12-15 (owner, 1.5.0 item 17): bookkeeping alone does not stop the chain; its line follows the step's lines.
          const note = bookkeeping(l, code, lines);
          if (note) {
            print(note);
            const failed = secondPcDown(l.text, code, lines) ? await installHere(print) : null;
            if (failed) return failed;
            continue;
          }
          if (code !== 0) return { l, k, code };
        }
        return null;
      };
      // A chain that stops before its proof ran answers for it: nothing waits for a proof that never starts.
      const answered = async (g) => {
        try { return await runChain(g); }
        finally { for (const { k } of g) { const mine = proofs.get(k); if (mine) { mine.answer.done(null); mine.end.done(false); } } }
      };
      const names = (gs) => gs.flat().map(({ l, k }) => `step ${k} (${l.step})`).join(', ');
      const turn = async (gs, why) => {
        print(`ROUND TURNS: ${names(gs)} after the proof, not beside it — ${why}`);
        const passed = (await Promise.all([...proofs.values()].map((x) => x.end.p))).every(Boolean);
        if (!passed) { print(`ROUND TURNS: ${names(gs)} not started: the proof did not pass, and its fix changes the code`); return []; }
        return Promise.all(gs.map((g) => answered(g)));
      };
      const beside = async () => {
        const answers = await Promise.all([...proofs.values()].map((x) => x.answer.p));
        const no = answers.find((a) => !a || !a.suite);
        if (no !== undefined) {
          const suites = pair.lane.filter((g) => g.some(({ l }) => l.step === 'suite')), rest = pair.lane.filter((g) => !suites.includes(g));
          return (await Promise.all([...rest.map((g) => answered(g)), ...(suites.length ? [turn(suites, no ? no.why : 'the proof ended without naming its part of the cores')] : [])])).flat();
        }
        const cores = Math.min(...answers.map((a) => a.suite));
        print(`ROUND BESIDE: ${names(pair.lane)} beside the proof now, one after another, with ${cores} worker(s); together they use no more than one heavy job may`);
        const out = [];
        for (const g of pair.lane) {
          if (broke) { print(`ROUND BESIDE: ${names([g])} not started: the proof did not pass, and its fix changes the code`); continue; }
          out.push(await runChain(g, { [BESIDE_ENV]: `${pair.id}:${cores}` }));
        }
        return out;
      };
      const paired = pair ? [...pair.lane, ...pair.turns.map((t) => t.g)] : [];
      const failed = (await Promise.all([
        ...groups.filter((g) => !paired.includes(g)).map((g) => answered(g)),
        ...(pair && pair.lane.length ? [beside()] : []),
        ...(pair ? pair.turns.map((t) => turn([t.g], t.why)) : []),
      ])).flat().filter(Boolean);
      if (failed.length) { for (const x of failed.sort((a, b) => a.k - b.k)) stopped(x.k, x.l, x.code); return 1; }
    }
    if (plan.pause) { print(`ROUND PAUSE: ${plan.pause}`); return 0; }
  }
  print(`ROUND STOPPED: ${MAX_BATCHES} batches ran and steps are still due: run sanad.mjs next and read what holds`);
  return 1;
}

const unquoteList = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean).join(',');
const sh = (v) => (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(String(v)) ? String(v) : `'${String(v).replace(/'/g, `'\\''`)}'`);
// 2026-12-09 (owner: "every path in a printed command is quoted"): the round's own SQUASH and DONE lines, as steps.mjs p.
const slash = (v) => String(v).replace(/\\/g, '/');

async function begin(o, print) {
  const { f, c } = await facts(o.repo, o.notes, o.sanad);
  if (!c) { print('START: no task for this work tree'); return 3; }
  const step = (id) => STEPS.find((s) => s.id === id).lines(c, f).filter((l) => !l.plain);
  let n = 0;
  // 2026-12-21 (owner, 1.6.5 item 13; a real task ran start four times in a row: the ticket file not saved, then names that do
  // not exist): "a tool that refuses names every problem of that run in one answer". A missing ticket file no longer ends the
  // run before the places search, which needs no ticket: both are said in the one stop line, and places.mjs names every name
  // it could not find.
  const waits = [];
  // 2026-12-21 (Codex review of 1.6.5, C6): a lines step that fails (an empty ticket file) no longer ends the run before the
  // places search, which needs no ticket: the failed steps are kept and named together in the one stop line.
  const failed = [];
  const stop = () => {
    print(`START STOPPED at ${failed.map((x) => `step ${x.k} (${x.name}): exit ${x.code}`).join(', and at ')}. Fix what ${failed.length > 1 ? 'they name' : 'it names'}${waits.length ? `, and ${waits.join('; and ')}` : ''}, then run this start command again: the steps that are done are not run again.`);
    return failed[0].code;
  };
  const go = async (name, text) => {
    const code = await runStep(++n, name, text, f.top, print);
    if (code !== 0) failed.push({ k: n, name, code });
    return code;
  };
  const at = (name) => path.join(c.notes, name);
  if (!fs.existsSync(at('lines.md'))) {
    const ticket = c.ticket || at('ticket-text.md');
    if (!fs.existsSync(ticket)) waits.push(`save the ticket's words in ${ticket.replace(/\\/g, '/')}`);
    else await go('lines', step('start')[0].text);
  }
  // Review (2026-12-07, Codex note 8): a start run again with names (a new name or data field found before coding) runs
  // the search again; places.mjs keeps every place's number and outcome and adds the names to the stored ones.
  if (!fs.existsSync(at('places.md')) || unquoteList(o.names) || unquoteList(o.data)) {
    const names = unquoteList(o.names);
    let text = step('places')[0].text.replace('--names NAMES', `--names ${sh(names)}`);
    text = o.data ? text.replace('--data DATA', `--data ${sh(unquoteList(o.data))}`) : text.replace(' --data DATA', '');
    await go('places', text);
  } else print('START: places.md is there: kept (the round refreshes it for the changed code)');
  if (failed.length) return stop();
  // The check lines and the second look need the lines file: with no ticket saved, start waits here.
  if (waits.length) { print(`START WAITS: ${waits.join('; and ')}, then run this start command again`); return 0; }
  if (!/\S/.test(fs.existsSync(at('check.md')) ? fs.readFileSync(at('check.md'), 'utf8') : '')) {
    const code = await go('check lines', STEPS.find((s) => s.id === 'check-lines').lines(c, f)[0].text);
    if (code) return stop();
  }
  if (!fs.existsSync(at('siblings.md'))) {
    const size = String(f.size || '');
    if (size !== 'big' && !fs.existsSync(at('design.md'))) {
      print(`START WAITS: write ${at('design.md').replace(/\\/g, '/')} (the design in three lines, then NOT: <one way you turned down> — <why>), and the check lines in check.md; then run this start command again: the second look judges the design with the places list`);
      return 0;
    }
    const brief = step('second-look').find((l) => /siblings\.mjs'? --brief/.test(l.text));
    const code = await go('second look', brief.text);
    if (code) return stop();
    // Review (2026-12-07, Codex note 9): the paths of the printed command are quoted, so a folder with a space works.
    print(`START DONE: launch the LAUNCH line above; save its answer as ${slash(at('siblings-report.md'))}, then: node ${sh(slash(path.join(c.gate, 'siblings.mjs')))} --record ${sh(slash(at('siblings-report.md')))} --notes ${sh(slash(c.notes))}`);
    return 0;
  }
  print('START DONE: the lines, the places, the check lines and the second look are there');
  return 0;
}

async function end(o, print) {
  const { f, c } = await facts(o.repo, o.notes, o.sanad);
  if (!c) { print('END: no task for this work tree'); return 3; }
  // 2026-12-12 (owner, PR 3 item 7, D9 R1): no PR text check step: the gate's ready item "PR text" checks it and names
  // every problem, so the check ran twice before.
  const lines = STEPS.find((s) => s.id === 'ready').lines(c, f).filter((l) => !l.plain && /sanad\.mjs'? (?:pr-body|ready)\b|notes\.mjs'? verdict --gate\b/.test(l.text));
  let n = 0, gateRan = false;
  // 2026-12-12 (Codex re-check, PR 111 F24): the steps' printed lines, so EXPLAIN THE TASK 3/3 reads the real GATE and READY lines.
  const said = [];
  // Review (2026-12-07, Codex note 10): every step reads the same task: the PR text and ready get this notes folder too.
  const withNotes = (text) => (/--notes /.test(text) ? text : `${text} --notes ${sh(String(c.notes).replace(/\\/g, '/'))}`);
  for (const l of lines) {
    // 2026-12-07 (rebase on speed part 3): the ready step ends with notes.mjs verdict --gate, the gate and ready in one.
    const name = /pr-body/.test(l.text) ? 'PR text' : /verdict --gate/.test(l.text) ? 'gate and ready' : 'ready';
    const code = await runStep(++n, name, withNotes(l.text), f.top, (line) => { if (/^\s*\|?\s*TASK REPORT:/.test(line)) gateRan = true; said.push(line); print(line); });
    if (code !== 0) {
      print(`END STOPPED at step ${n} (${name}): exit ${code}. Do what it names (a PR text line it names: fill it in ${c.notes.replace(/\\/g, '/')}/pr-body.md with your words), then run end again.`);
      // 2026-12-15 (owner, 1.5.0 item 9): a split task that stops here gets its handover file too.
      await handover(c, f, print);
      return 1;
    }
  }
  // 2026-12-15 (owner, 1.5.0 item 9): "On pause or stop of a split task, the tool writes one handover file." A task with
  // <notes>/split.json (split.mjs) ends with <notes>/handover.md; a task that is one PR gets none.
  await handover(c, f, print);
  // 2026-12-12 (owner, PR 3 item 5, D7): every task ends with three plain lines, and the ship brief opens with them.
  print('END DONE: follow the NEXT lines above: the GATE line alone, then the ship brief (it opens with the three EXPLAIN THE TASK lines), and wait for the yes');
  print(EXPLAIN_TASK);
  for (const line of explainTaskLines(c.notes, { ticket: c.ticket, said })) print(line);
  // 2026-12-15 (owner, 1.5.0 item 42): "For a split task the table is kept per PR and shown again in the handover and the
  // final report." Every PR's before / now summary as saved (before-now.mjs show), after the three lines.
  await beforeNowTables(c, print);
  // The first task is over: from now on `next` prints no EXPLAIN lines (first-task.mjs). Written only here, after END DONE.
  try { markFirstTaskDone(process.env); }
  catch (error) { print(`FIRST TASK: the marker could not be written (${String(error && error.message || error).split(/\r?\n/)[0]}); the EXPLAIN lines show again next task`); }
  // 2026-12-12 (owner, PR 2 item 13, D13): after every task one report of wall time per stage and account usage, read from
  // the task's timer (through its notes folder) and the session logs. A report that cannot be made is one line, never a stop.
  // Review F10 (2026-12-12): printed once. The gate step (notes.mjs verdict --gate) prints it already; only when no step
  // here printed a TASK REPORT line does end print it itself.
  if (!gateRan) print(await taskReportText(c.notes, f.top));
  return 0;
}

// 2026-12-15 (owner, 1.5.0 item 9): the handover file of a split task (split.mjs writeHandover), one HANDOVER line. Only
// when <notes>/split.json exists; a handover that cannot be written is one line, never a stop.
async function handover(c, f, print) {
  if (!c || !c.notes || !fs.existsSync(path.join(c.notes, 'split.json'))) return;
  try {
    const { writeHandover } = await import('./split.mjs');
    const h = await writeHandover({ notes: c.notes, repo: f.top });
    // 2026-12-16 (Codex review PR 113, family 26): split.mjs's own line (h.line). The handover judges nothing done, so
    // a "done" count here printed "done not judged here".
    print(h.line);
  } catch (error) { print(`HANDOVER: not written (${String(error && error.message || error).split(/\r?\n/)[0]})`); }
}

// 2026-12-15 (owner, 1.5.0 item 42): the before / now table of every PR of a split task, for the final report. Only when
// <notes>/split.json exists; a table that cannot be read is one line, never a stop.
async function beforeNowTables(c, print) {
  if (!c || !c.notes || !fs.existsSync(path.join(c.notes, 'split.json'))) return;
  try {
    const { readSplit } = await import('./split.mjs');
    const { prTableLines } = await import('./before-now-prs.mjs');
    const split = readSplit(c.notes);
    print('BEFORE / NOW, every PR: the final report shows these tables as they are, in the owner\'s language');
    for (const line of prTableLines(c.notes, { upTo: split ? split.current : 0 })) print(line);
  } catch (error) { print(`BEFORE / NOW: not read (${String(error && error.message || error).split(/\r?\n/)[0]})`); }
}

/** The TASK REPORT lines (sanad-timer.mjs taskReport) of a task: its notes folder and every session log of its repo. */
export async function taskReportText(notes, top) {
  try {
    const { taskReport, projectLogs } = await import('./sanad-timer.mjs');
    return taskReport(notes, { transcripts: await projectLogs(top) });
  } catch (error) { return `TASK REPORT: not made (${String(error && error.message || error).split(/\r?\n/)[0]})`; }
}

/** sanad.mjs start --names, round and end. */
export async function runCommand(cmd, o, print = (l) => process.stdout.write(l + '\n')) {
  const own = { free: () => {} };
  try {
    if (cmd === 'round') return await round(o, print, own);
    if (cmd === 'end') return await end(o, print);
    if (cmd === 'start') return await begin(o, print);
  } catch (error) { print(`${cmd.toUpperCase()}: could not run (${String(error && error.message || error).split(/\r?\n/)[0]}); nothing was marked done`); return 3; }
  finally { own.free(); }
  return 2;
}

if (isMain(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const o = {};
  for (let i = 0; i < rest.length; i += 2) o[rest[i].replace(/^--/, '')] = rest[i + 1];
  process.exitCode = await runCommand(cmd, o);
}
