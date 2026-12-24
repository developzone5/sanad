#!/usr/bin/env node
// sanad-timer.mjs — the task's timer: one mark per step, and the table the user reads at the end.
//
//   node sanad-timer.mjs mark <notes-dir> <step words…>   start a step now (ends the step before it)
//   node sanad-timer.mjs wait <notes-dir> <why…>          start a wait (the user, a machine, a stuck run)
//   node sanad-timer.mjs pause <notes-dir> <why…>         other work in the middle (the user's side request)
//   node sanad-timer.mjs resume <notes-dir>               back to the task: its last step goes on
//   node sanad-timer.mjs report [notes-dir]               print each step's minutes and the total (no folder: this session's timer)
//   node sanad-timer.mjs week [timers-dir]                totals of the saved timers of the last 7 days
//   node sanad-timer.mjs request [--repo <path>]          a new task was routed: end the old timer, start the new one (Sanad Step 0)
//   node sanad-timer.mjs end <notes-dir>                  the task is done: stop the hooks' idle marks
//   node sanad-timer.mjs now                              the local time with its zone and UTC offset, for a report's
//                                                        start or end time (never `date`: Git Bash prints UTC as local)
//   node sanad-timer.mjs task-report <notes-dir> [--transcript <file.jsonl>]   the TASK REPORT lines: wall time per
//                                                        stage and the account's tokens from the session log
//   Each <notes-dir> may also be written `--notes <notes-dir>` (1.6.5 item 9).
//
// 2026-11-09 (LRK-838): the user asked three times "how much time … which parts take too long", and the
// answer had to be rebuilt from the session log. Each Sanad stage marks itself; `report` is the timer
// shown with the ship brief. Marks live in <notes-dir>/timer.tsv (ISO time, kind, words).
// mark and wait also name this timer as the active one, so the hooks mark the session's idle time
// themselves (hooks/lib/timer-idle.cjs): a stop starts a wait, the next tool call ends it.
// 2026-11-10: side work in the middle of a task (a workflow fix the user asked for) was counted as the
// task's work. Only one task's timer runs: marking another task pauses the one that ran, and a mark on
// it again goes on. Side work with no timer of its own uses pause and resume; the session runs them,
// never the user.
// Each session has its own active timer (2026-11-10: a session on another project held the one shared
// pointer, so its marks paused this task, and this session's stops were marked on its timer). The session
// is CLAUDE_CODE_SESSION_ID, the same id the hooks get; with none, the one shared name.
// 2026-11-17 (audit S7): the hooks start a task's timer at its first request, not at the last message before
// the first edit (the time before the user's "go" was lost). `report` names that request and the minutes
// before the first edit; a timer that ends or pauses stays named as the session's timer before
// (sanad-timer-last-<id>), so the hooks never start the next task at a message of this one.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { factsReportLine } from './project-facts.mjs';
import { designChangeLines } from './rests-on.mjs';
import { readWaitRecord, suiteWaitedMs, waitFileOf, SUITE_WAIT_KIND } from './wait-job.mjs';
import { readSplit } from './split.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `sanad-timer.mjs — the task's timer: one mark per step, and the table the user reads at the end.
Usage: node sanad-timer.mjs mark <notes-dir> <step words…>   start a step now (ends the step before it)
       node sanad-timer.mjs wait <notes-dir> <why…>          start a wait (the user, a machine, a stuck run)
       node sanad-timer.mjs pause <notes-dir> <why…>         other work in the middle (the user's side request)
       node sanad-timer.mjs resume <notes-dir>               back to the task: its last step goes on
       node sanad-timer.mjs report [notes-dir]               each step's minutes and the total
       node sanad-timer.mjs week [timers-dir]                totals of the saved timers of the last 7 days
       node sanad-timer.mjs request [--repo <path>]          a new task was routed: end the old timer, start the new one
       node sanad-timer.mjs end <notes-dir>                  the task is done: stop the hooks' idle marks
       node sanad-timer.mjs now                              the local time with its zone and UTC offset
       node sanad-timer.mjs task-report <notes-dir> [--transcript <file.jsonl>]   wall time per stage and the account's tokens
Each <notes-dir> may also be written --notes <notes-dir>.
Example: node {script} mark /work/notes/shop-142 write the failing test`);

const FILE = 'timer.tsv';
/** The pointer file's name for a session id: sanad-timer-active-<id>, or sanad-timer-active with no id. */
export const pointerName = (id) => { const key = String(id || '').replace(/[^A-Za-z0-9_-]/g, ''); return key ? `sanad-timer-active-${key}` : 'sanad-timer-active'; };
// 2026-12-22 (review of 1.6.5: "with SANAD_STATE_DIR=.state, startup saves a relative timer path; ending the task produces
// a zero-minute report"): the state folder is made absolute, so every timer path saved from now on is a full one.
const stateDir = () => path.resolve(process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'));
const pointer = () => path.join(stateDir(), pointerName(process.env.CLAUDE_CODE_SESSION_ID));
// The timer the session had before its active one: the same file name with "last" (hooks/lib/timer-idle.cjs).
const lastPointer = () => path.join(path.dirname(pointer()), path.basename(pointer()).replace('sanad-timer-active', 'sanad-timer-last'));
const PAUSED = 'paused: ';
// The time Sanad routed the task: the hooks start the timer there (hooks/lib/timer-idle.cjs routedAt).
const requestPointer = () => path.join(path.dirname(pointer()), path.basename(pointer()).replace('sanad-timer-active', 'sanad-task-start'));

/** The repo name a timer folder carries: the folder's git top, else the folder's own name (as the hooks name it). */
function repoName(dir) {
  const folder = path.resolve(dir || process.cwd());
  let top = '';
  try {
    let at = folder;
    while (at && !fs.existsSync(at)) { const up = path.dirname(at); if (up === at) break; at = up; }
    top = execFileSync('git', ['-C', at, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true }).trim();
  } catch { /* not in a repository: the folder's own name */ }
  return path.basename(top || folder).replace(/[^A-Za-z0-9_.-]/g, '_') || 'task';
}

/**
 * A new task was routed now: its first request. 2026-11-19: an older task of this session that never ended is
 * ended here, so the new task's marks go to a new timer. 2026-11-20: the new timer starts here too, with the
 * mark "start: the user's request" and as this session's active timer. Before, it waited for the hooks to see
 * a code edit in the session's own folder, and a task in another work tree ran with no timer at all, while
 * `report` showed the old task. `repo` is the task's folder (--repo), else the current folder.
 * `notes` is the task's notes folder, when it is known: a timer of another task (timerClaim) is never taken for this one.
 * Returns { ended, dir }: the timer it ended ('' for none) and the new timer's folder.
 */
export function requestStart(now = new Date(), { repo, notes = '', unlessFresh = false } = {}) {
  const state = stateDir();
  fs.mkdirSync(state, { recursive: true });
  // `sanad.mjs start` asks again for a task whose `request` already ran: the timer of that request is kept
  // (its start is the earlier time). Fresh = the active timer began with a request less than an hour ago.
  if (unlessFresh) {
    try {
      const active = fullTimer(fs.readFileSync(pointer(), 'utf8').trim());
      const first = active ? readMarks(active)[0] : null;
      if (first && /^start: the user's request/.test(first.text) && now - first.at < 3600000 && !timerClaim(active, notes) && takeTimer(active, notes)) return { ended: '', dir: active };
    } catch { /* none active */ }
  }
  let ended = '';
  try {
    const before = fullTimer(fs.readFileSync(pointer(), 'utf8').trim());
    const last = before ? readMarks(before).pop() : null;
    if (last && !(last.kind === 'step' && /^end(?: \(|$)/.test(last.text))) mark(before, 'step', 'end (auto: a new task was routed)', now);
    if (before) { clearActive(before); ended = before; }
  } catch { /* no active timer */ }
  const name = repoName(repo);
  // 2026-12-22 (third read of 1.6.5): the folder is named by the minute, and two starts at once in repositories of one name
  // both took it, as neither had written its record yet. A new timer is now a folder this very call made: one that is there
  // already is left alone, and the next free minute is used.
  const timers = path.join(state, 'timers');
  fs.mkdirSync(timers, { recursive: true });
  let dir = '';
  for (let at = now.getTime(); !dir; at += 60000) {
    const next = path.join(timers, new Date(at).toISOString().replace(/[:.]/g, '').slice(0, 15) + '-' + name);
    try { fs.mkdirSync(next); dir = next; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  takeTimer(dir, notes);
  mark(dir, 'step', `start: the user's request — ${name}`, now);
  fs.writeFileSync(pointer(), dir);
  // The old request file (an older script wrote one) would start another timer at the next edit: gone.
  try { fs.rmSync(requestPointer()); } catch { /* none */ }
  return { ended, dir };
}

/** The folder the report reads with no folder given: this session's active timer, else the one before. */
export function sessionTimer() {
  for (const p of [pointer(), lastPointer()]) {
    try { const dir = fullTimer(fs.readFileSync(p, 'utf8').trim()); if (dir && fs.existsSync(path.join(dir, FILE))) return dir; } catch { /* none */ }
  }
  return '';
}

// 2026-11-22 (owner): no time limit and no time target. The stage budgets (budgets.json) and the OVER line
// are gone; the timer only measures and reports minutes per stage.
// 2026-11-30 (owner, light path A task 3): one budget per size of task, in the settings (sanad.mjs budgetOf). It stops
// nothing: once it is reached, every open item but a Blocker or a Bug goes to the end list and the builder finishes.
// The timer gives the minutes used (workMinutes); the waits for the owner are not counted.

/** The work minutes of a timer folder (total minus waits, as `report` counts them), or null with no marks. */
export function workMinutes(dir, now = new Date()) {
  const marks = readMarks(dir).filter((m) => m.kind !== 'side');
  if (!marks.length) return null;
  const isEnd = (m) => m.kind === 'step' && /^end(?: \(|$)/.test(m.text);
  let work = 0;
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].at : isEnd(m) ? m.at : now;
    if (m.kind !== 'wait') work += Math.max(0, (end - m.at) / 60000);
  });
  return work;
}

/** Names the timer the hooks mark idle time on. A different timer that was running pauses. */
export function setActive(dir, now = new Date()) {
  let before = '';
  try { before = fs.readFileSync(pointer(), 'utf8').trim(); } catch { /* none */ }
  if (before && path.resolve(before) !== path.resolve(dir)) {
    const last = readMarks(before).pop();
    // A timer last marked more than 8 hours ago is a finished or forgotten task: left as it is.
    if (last && last.kind !== 'wait' && now - last.at < 8 * 3600000) mark(before, 'wait', `${PAUSED}other task (${path.basename(path.resolve(dir))})`, now);
  }
  fs.mkdirSync(path.dirname(pointer()), { recursive: true });
  fs.writeFileSync(pointer(), path.resolve(dir));
}

/** Side work starts: this task waits, and the hooks stop marking it. */
export function pause(dir, why, now = new Date()) {
  mark(dir, 'wait', PAUSED + (String(why || '').trim() || 'other work'), now);
  clearActive(dir);
}

/** Back to the task: the last step before the pause goes on, and the timer is the active one again. */
export function resume(dir, now = new Date()) {
  const steps = readMarks(dir).filter((m) => m.kind === 'step' && m.text !== 'resumed' && !/^end(?: \(|$)/.test(m.text));
  const last = steps.length ? steps[steps.length - 1].text.replace(/^resumed: /, '') : 'work';
  setActive(dir, now);
  mark(dir, 'step', `resumed: ${last}`, now);
  return last;
}

/** The task is done: no more idle marks, for this timer only. */
// 2026-11-17: the pointer is kept as the timer before (lastPointer), not deleted; no timer is active either way.
export function clearActive(dir) {
  try {
    if (path.resolve(fs.readFileSync(pointer(), 'utf8').trim()) !== path.resolve(dir)) return;
    try { fs.renameSync(pointer(), lastPointer()); } catch { fs.rmSync(pointer()); }
  } catch { /* none */ }
}

export function mark(dir, kind, words, now = new Date()) {
  fs.mkdirSync(dir, { recursive: true });
  const text = String(words || '').replace(/[\t\r\n]+/g, ' ').trim() || '(unnamed)';
  fs.appendFileSync(path.join(dir, FILE), `${now.toISOString()}\t${kind}\t${text}\n`);
}

export function readMarks(dir) {
  const file = path.join(dir, FILE);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => {
    const [at, kind, ...rest] = line.split('\t');
    return { at: new Date(at), kind, text: rest.join(' ') };
  }).filter((m) => !Number.isNaN(m.at.getTime()));
}

// 2026-12-08 (owner, last fix part 2, C9; test 11): "The timer books the loop's work under its own stages, not under
// 'code'." Test 11 said code 30 min, though most of it was the loop's tools run by `sanad.mjs round` (the hooks mark a
// stage only for a tool the session types itself). The loop's tools leave records with a start and an end:
//   proof                  <state>/proof/runs/*.json (red-proof.mjs, run-record.mjs keepRunRecord)
//   tests                  each CHECK_COMPLETED receipt a round record holds (<state>/proof/rounds/*.json), and the
//                          receipts in the notes folder's evidence/check-*/metadata.json (report given the notes folder)
//   checks before review   <state>/pre-review-runs/*.json (pre-review.mjs, pre-review-cache.mjs rememberRunTime)
//   round job              the rest of a round record (sanad.mjs round: its own reading and printing)
// The report splits each "code" stretch by them: the minutes under a record go to its stage (the first in this list
// when two overlap), the rest stays code. Only "code" stretches are split; the total, the waits and the work minutes
// (workMinutes, the budget) stay the same. A record counts for this timer when its folder is the timer's repository:
// the name in the timer's folder, a "side repo <path>" mark, or the task.json of the notes folder given.
const LOOP_STAGES = ['proof', 'tests', 'checks before review', 'round job'];
// The notes folder's pointer to its timer (sanad.mjs TIMER_FILE).
const TIMER_POINTER = 'timer-dir.txt';
/**
 * The timer folder a command writes and reads: { dir, notes }. A notes folder's timer is the one its saved pointer
 * (timer-dir.txt, a full path) names; `notes` is then the notes folder. A folder with no pointer is the timer itself.
 */
// 2026-12-21 (Codex review of 1.6.5, C2): "After normal task startup, `end --notes N` can make the report show zero
// minutes." `sanad.mjs start` saves the task's timer in N/timer-dir.txt; mark, wait, pause, resume and end wrote a new
// N/timer.tsv beside it, and the report, which took a folder's own timer.tsv first, read only that. Every command and
// the report now find the timer here, the saved one first, so a stray N/timer.tsv an older run left hides nothing. A
// saved timer whose marks are gone is started again in its own folder; only when N holds the marks do they go on in N.
// Either way there is never a second timer.tsv.
// 2026-12-22 (review of 1.6.5: "a copied timer-dir.txt makes ending task A stop task B's active timer"): a saved timer that
// another notes folder holds (timerClaim) is not this folder's: `other` names that folder, and the marks stay in this one.
export function timerOf(dir) {
  const saved = savedTimer(dir);
  if (!saved || (!fs.existsSync(path.join(saved, FILE)) && fs.existsSync(path.join(dir, FILE)))) return { dir, notes: '' };
  const other = timerClaim(saved, dir);
  return other ? { dir, notes: '', other } : { dir: saved, notes: dir };
}
// A timer path as it was saved, in full. A relative one (an older version, with a relative SANAD_STATE_DIR) is the timer of
// that name in this state folder, only when it is there; else ''.
function fullTimer(saved) {
  if (!saved || path.isAbsolute(saved)) return saved;
  const dir = path.join(stateDir(), 'timers', path.basename(saved.replace(/\\/g, '/')));
  return fs.existsSync(path.join(dir, FILE)) ? dir : '';
}
function savedTimer(notes) {
  let saved = '';
  try { saved = fs.readFileSync(path.join(notes, TIMER_POINTER), 'utf8').trim(); } catch { /* a timer folder, or none */ }
  return /[\r\n]/.test(saved) ? '' : fullTimer(saved);
}
// The timer folder's own record of its task: the notes folder start gave it to (bindTimer).
const TIMER_TASK = 'notes-dir.txt';
const realFolder = (dir) => { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } };
/**
 * The notes folder that holds `timer`, when it is not `notes`; '' when `timer` is free or this task's. Its holder is the
 * folder its own record names; a timer of an older version has none, so there it is the folder of each task the work
 * trees' pointers name. A holder counts only while its own timer-dir.txt names this timer: a notes folder that was moved,
 * or that has another timer now, holds nothing.
 */
// 2026-12-22 (third read of 1.6.5): "Two older task pointers can claim the same timer. Either task can end it." When two
// tasks name a timer with no record of its own, nobody can say whose it is: each is told of the other, and marks its own folder.
function timerClaim(timer, notes) {
  const own = recordOf(timer);
  const holders = own ? [own] : jsonFiles(path.join(stateDir(), 'sanad-task')).map((p) => p && p.notes);
  const at = realFolder(timer);
  return holders.find((n) => typeof n === 'string' && n && !(notes && realFolder(n) === realFolder(notes)) && savedTimer(n) && realFolder(savedTimer(n)) === at) || '';
}
const recordOf = (timer) => { try { return fs.readFileSync(path.join(timer, TIMER_TASK), 'utf8').trim(); } catch { return ''; } };
/** Makes `timer` this task's, by a record only one task can make: false when another one made it first. No notes: nothing to record. */
function takeTimer(timer, notes) {
  if (!notes) return true;
  try { fs.writeFileSync(path.join(timer, TIMER_TASK), path.resolve(notes) + '\n', { flag: 'wx' }); return true; }
  catch (e) { if (e.code !== 'EEXIST') throw e; }
  const own = recordOf(timer);
  return Boolean(own) && realFolder(own) === realFolder(notes);
}
/**
 * Whether a command may write in the saved timer of `notes`: a timer of this state folder (by its real place), or one that
 * holds marks and whose own record names this notes folder; any other path is refused.
 */
// 2026-12-22 (third read of 1.6.5): any folder with a file named notes-dir.txt was trusted, and start wrote that file into
// any folder a stale timer-dir.txt named.
function writable(timer, notes) {
  const parent = fs.existsSync(timer) ? path.dirname(realFolder(timer)) : realFolder(path.dirname(timer));
  if (parent === realFolder(path.join(stateDir(), 'timers'))) return true;
  const own = recordOf(timer);
  return Boolean(own) && realFolder(own) === realFolder(notes) && fs.existsSync(path.join(timer, FILE));
}
/** Writes into the task's timer whose it is (sanad.mjs start), unless it is another task's or no timer of Sanad's. */
export function bindTimer(notes) {
  const t = timerOf(notes);
  if (t.notes && fs.existsSync(t.dir) && writable(t.dir, notes)) fs.writeFileSync(path.join(t.dir, TIMER_TASK), path.resolve(notes) + '\n');
}
const clean = (s) => String(s || '').replace(/[^A-Za-z0-9_.-]/g, '_').toLowerCase();
function jsonFiles(dir) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const n of names) { try { out.push(JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'))); } catch { /* unreadable: not counted */ } }
  return out;
}
/** The repository names this timer's records are matched by. */
function timerRepos(dir, notes) {
  const names = new Set();
  const m = /^\d{4}-\d{2}-\d{2}T\d{4}-(.+)$/.exec(path.basename(path.resolve(dir)));
  if (m) names.add(clean(m[1]));
  // Round 4 (r4): with the task's full repository path known (task.json), records match by full path (it and its side
  // repositories), so another repository with the same folder name is not this task's.
  const sides = [];
  for (const x of readMarks(dir)) if (x.kind === 'side' && x.text.startsWith('repo ')) { const p = x.text.slice(5).trim(); sides.push(p); names.add(clean(path.basename(p.replace(/[\\/]+$/, '')))); }
  const full = new Set();
  if (notes) { try { const t = JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8')); if (t && t.repo) { for (const p of [t.repo, ...sides]) full.add(fullPath(p)); names.add(clean(path.basename(String(t.repo).replace(/[\\/]+$/, '')))); } } catch { /* no task file */ } }
  names.delete('');
  return { names, full };
}
const fullPath = (p) => { const s = path.resolve(String(p)).replace(/\\/g, '/').replace(/\/+$/, ''); return process.platform === 'win32' ? s.toLowerCase() : s; };
/** The loop's timed records for this timer: [{ stage, from, to }] (ms). */
export function loopStretches(dir, { notes = '' } = {}) {
  const { names: repos, full } = timerRepos(dir, notes);
  const ours = (...folders) => folders.some((f) => (full.size
    ? Boolean(f) && [...full].some((r) => fullPath(f) === r || fullPath(f).startsWith(r + '/'))
    : String(f || '').split(/[\\/]+/).some((s) => s && repos.has(clean(s)))));
  const out = [];
  // 2026-12-16 (owner, family 54): a record's `placed` (where the run went and why, written by the tool that ran it) rides along.
  // Round 4 (r4 f7): a receipt's runId rides along too, so a run kept twice (its round record and its own receipt) counts once.
  const add = (stage, a, b, placed, id) => { const from = Date.parse(a), to = Date.parse(b); if (Number.isFinite(from) && Number.isFinite(to) && to > from) out.push({ stage, from, to, ...(typeof placed === 'string' && placed ? { placed } : {}), ...(typeof id === 'string' && id ? { id } : {}) }); };
  const proof = path.join(stateDir(), 'proof');
  for (const r of jsonFiles(path.join(proof, 'runs'))) {
    const argv = Array.isArray(r && r.argv) ? r.argv.map(String) : [];
    if (argv.includes('--round') && !argv.includes('--')) continue;   // 2026-12-22: a round's own record; its proofs have theirs
    const at = argv.indexOf('--repo');
    if (r && ours(r.cwd, at >= 0 ? argv[at + 1] : '')) add('proof', r.startedAt, r.endedAt, r.placed);
  }
  for (const r of jsonFiles(path.join(proof, 'rounds'))) {
    if (!r || r.kind !== 'round' || !ours(r.top)) continue;
    add('round job', r.startedAt, r.endedAt);
    for (const l of Array.isArray(r.lines) ? r.lines : []) {
      if (!String(l).startsWith('CHECK_COMPLETED ')) continue;
      try { const x = JSON.parse(String(l).slice('CHECK_COMPLETED '.length)); add('tests', x.startedAt, x.completedAt, x.placed, x.runId); } catch { /* not a receipt */ }
    }
  }
  for (const r of jsonFiles(path.join(stateDir(), 'pre-review-runs'))) if (r && ours(r.top)) add('checks before review', r.startedAt, r.endedAt, r.placed);
  if (notes) {
    let names = [];
    try { names = fs.readdirSync(path.join(notes, 'evidence')).filter((n) => n.startsWith('check-')); } catch { /* none */ }
    for (const n of names) { try { const x = JSON.parse(fs.readFileSync(path.join(notes, 'evidence', n, 'metadata.json'), 'utf8')); add('tests', x.startedAt, x.completedAt, x.placed, x.runId); } catch { /* none */ } }
  }
  return out;
}
/** The one report line of where the task's runs went and why (each record's own `placed`), or '' when none says. Round 4
 *  (r4 f7): only runs that started inside the task's [from, to] (ms; records are kept 7 days), each runId once. */
export function placedLine(stretches, { from, to } = {}) {
  const counts = new Map(), ids = new Set();
  for (const s of stretches) {
    if (!s.placed || s.from < (Number.isFinite(from) ? from : -Infinity) || s.from > (Number.isFinite(to) ? to : Infinity) || (s.id && ids.has(s.id))) continue;
    if (s.id) ids.add(s.id);
    counts.set(`${s.stage} on ${s.placed}`, (counts.get(`${s.stage} on ${s.placed}`) || 0) + 1);
  }
  return counts.size ? `TASK REPORT: where runs went — ${[...counts].map(([k, n]) => `${n} × ${k}`).join('; ')}` : '';
}
// 2026-12-15 (owner, 1.5.0 item 25): the parts of [from, to) (ms) with their stage, so the task report can place each
// reply of the session log in its stage. splitCode adds them up as before (same parts, same order).
function codeSegments(from, to, stretches) {
  const cuts = new Set([from, to]);
  for (const s of stretches) for (const t of [s.from, s.to]) if (t > from && t < to) cuts.add(t);
  const pts = [...cuts].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const mid = (pts[i] + pts[i + 1]) / 2;
    const stage = LOOP_STAGES.find((st) => stretches.some((s) => s.stage === st && s.from <= mid && s.to > mid)) || 'code';
    out.push({ stage, from: pts[i], to: pts[i + 1] });
  }
  return out;
}
/** The minutes of [from, to) (ms) by stage: each part under a loop record goes to its stage, the rest to 'code'. */
function splitCode(from, to, stretches) {
  const out = new Map();
  for (const s of codeSegments(from, to, stretches)) out.set(s.stage, (out.get(s.stage) || 0) + (s.to - s.from) / 60000);
  return out;
}

// The timeline of a timer folder (or of a notes folder, through its pointer): its marks as rows with minutes, the
// total, the waits and the minutes by stage. null with no marks. `report` and `taskReport` both read it.
function timeline(given, now) {
  // 2026-12-08 (C9): a notes folder is read through its pointer to its timer (steps.mjs prints `report <notes>`), and
  // its task and receipts name the loop's records.
  const { dir, notes } = timerOf(given);
  const all = readMarks(dir);
  // A "side" line is a review that ran beside the stages ("review <start> <end>"): not a step of the timeline.
  const marks = all.filter((m) => m.kind !== 'side');
  if (!marks.length) return null;
  // An end mark is the task's last moment: it takes no time, however much later the report is read.
  const isEnd = (m) => m.kind === 'step' && /^end(?: \(|$)/.test(m.text);
  const rows = marks.map((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].at : isEnd(m) ? m.at : now;
    return { ...m, minutes: Math.max(0, (end - m.at) / 60000) };
  });
  const total = rows.reduce((s, r) => s + r.minutes, 0);
  const waited = rows.filter((r) => r.kind === 'wait').reduce((s, r) => s + r.minutes, 0);
  // A stage that stopped and went on ("resumed: proof") is one stage: its parts added together, the
  // longest first (2026-11-11: the slow part of a task was spread over a dozen lines).
  const byStage = new Map();
  let stage = '';
  const stretches = loopStretches(dir, { notes });
  let moved = 0;
  // 2026-12-15 (owner, 1.5.0 item 25): each stage's own stretches of time ({ stage, from, to } in ms, waits left out).
  const segments = [];
  for (const r of rows) {
    if (r.kind === 'wait') { byStage.set('waiting', (byStage.get('waiting') || 0) + r.minutes); continue; }
    // The automatic timer's first marks, by what happens in them: reading and planning, then code.
    const name = r.text.replace(/^resumed: /, '').replace(/^start(?: \(auto(?:, estimate)?\))?: the user's (?:message|request).*$/, 'read and plan').replace(/^(?:start \(auto\): )?first code edit.*$/, 'code');
    if (name !== 'resumed') stage = name;
    if (isEnd(r)) continue;
    const at = stage || name;
    const from = r.at.getTime(), to = from + r.minutes * 60000;
    // 2026-12-08 (C9): a code stretch gives the loop's records their own stages.
    const parts = at === 'code' && stretches.length ? splitCode(from, to, stretches) : new Map([[at, r.minutes]]);
    for (const [s, n] of parts) { byStage.set(s, (byStage.get(s) || 0) + n); if (s !== at) moved += n; }
    if (at === 'code' && stretches.length) segments.push(...codeSegments(from, to, stretches));
    else if (to > from) segments.push({ stage: at, from, to });
  }
  return { dir, notes, all, marks, rows, total, waited, byStage, moved, isEnd, segments };
}
const fmt = (n) => (n < 10 ? n.toFixed(1) : String(Math.round(n))).padStart(5);

// Each mark lasts until the next one; the last lasts until `now`. Waits are listed apart so the user sees
// what was work and what was waiting.
export function report(dir, now = new Date()) {
  const t = timeline(dir, now);
  if (!t) return 'TIMER: no marks yet';
  const { all, marks, rows, total, waited, byStage, moved, isEnd } = t;
  // A "run" side line is one proof or check start: "run <tool> <tree id>". It counts runs, not minutes.
  const runs = all.filter((m) => m.kind === 'side' && m.text.startsWith('run ')).map((m) => m.text.split(' '));
  const beside = all.filter((m) => m.kind === 'side' && !m.text.startsWith('run ')).map((m) => {
    const [name, from, to] = m.text.split(' ');
    return { name, minutes: Math.max(0, (new Date(to) - new Date(from)) / 60000) };
  }).filter((s) => s.name && Number.isFinite(s.minutes));
  const lines = rows.map((r) => `${fmt(r.minutes)} min  ${r.kind === 'wait' ? 'WAIT ' : ''}${r.text}`);
  for (const s of beside) lines.push(`${fmt(s.minutes)} min  BESIDE ${s.name} (it ran beside the stages above; not added to the total)`);
  lines.push(`${fmt(total)} min  total (work ${fmt(total - waited).trim()}, waiting ${fmt(waited).trim()})`);
  if (byStage.size < rows.filter((r) => !isEnd(r)).length || beside.length || moved > 0) {
    const parts = [...byStage].filter(([, n]) => n >= 0.05).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} ${fmt(n).trim()}`);
    const sideSum = new Map();
    for (const s of beside) sideSum.set(s.name, (sideSum.get(s.name) || 0) + s.minutes);
    for (const [name, n] of sideSum) parts.push(`${name} ${fmt(n).trim()} (beside)`);
    lines.push(`by stage (min): ${parts.join(' · ')}`);
  }
  // 2026-11-17 (audit S7): the automatic timer starts at the task's first request. This line says when that
  // was and how long the reading, the plan and the wait for the user's "go" took before the first edit.
  // The time of day is the reader's own (the one local time here; the marks stay in UTC).
  const edit = marks.find((m) => m.kind === 'step' && m.text === 'first code edit');
  if (edit && /^start \(auto(?:, estimate)?\): the user's message/.test(marks[0].text)) {
    // No start was written down when the task was routed: the time is a guess from the typed messages.
    const estimate = /^start \(auto, estimate\)/.test(marks[0].text) ? ' (estimate)' : '';
    const clock = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    lines.push(`start: first request ${clock(marks[0].at)}${estimate} · first edit after ${fmt((edit.at - marks[0].at) / 60000).trim()} min`);
  }
  const extra = [];
  // 2026-11-19: the workflow minutes are the work that is neither reading and planning nor code. Report only.
  const work = total - waited;
  const read = byStage.get('read and plan') || 0, code = byStage.get('code') || 0;
  extra.push(`workflow minutes ${fmt(Math.max(0, work - read - code)).trim()} (work ${fmt(work).trim()} minus read and plan ${fmt(read).trim()} and code ${fmt(code).trim()})`);
  const perTool = new Map();
  for (const [, tool, tree] of runs) { const e = perTool.get(tool) || { n: 0, trees: new Set() }; e.n++; e.trees.add(tree || '?'); perTool.set(tool, e); }
  for (const [tool, e] of perTool) extra.push(`${tool}: ${e.n} run${e.n === 1 ? '' : 's'} on ${e.trees.size} tree${e.trees.size === 1 ? '' : 's'}`);
  // The start line stays the last line (the ship brief reads it there).
  const startAt = lines.findIndex((l) => l.startsWith('start: first request'));
  lines.splice(startAt < 0 ? lines.length : startAt, 0, ...extra);
  return lines.join('\n');
}

/** The totals of the saved timers of the last 7 days (each <timers-dir>/<stamp>-<repo>/timer.tsv). */
export function week(timersDir, now = new Date()) {
  let names = [];
  try { names = fs.readdirSync(timersDir); } catch { return `WEEK: no timers in ${timersDir}`; }
  const t = { timers: 0, work: 0, workflow: 0, proof: 0, review: 0 };
  for (const name of names) {
    const dir = path.join(timersDir, name);
    const marks = readMarks(dir).filter((m) => m.kind !== 'side');
    if (!marks.length || now - marks[0].at > 7 * 86400000) continue;
    const text = report(dir, now);
    const num = (re) => { const m = re.exec(text); return m ? Number(m[1]) : 0; };
    t.timers++;
    t.work += num(/total \(work (\d+(?:\.\d+)?),/);
    t.workflow += num(/^workflow minutes (\d+(?:\.\d+)?)/m);
    // 2026-11-22: the minutes of a stage are its own rows ("  2.0 min  proof"). The old pattern read them from
    // the OVER line, so a proof under its budget counted 0; with no OVER line it counted 0 always.
    const stage = (name) => [...text.matchAll(new RegExp(`^\\s*(\\d+(?:\\.\\d+)?) min {2}${name}$`, 'gm'))].reduce((s, m) => s + Number(m[1]), 0);
    t.proof += stage('proof');
    t.review += stage('review');
  }
  const f = (n) => n.toFixed(1);
  return `WEEK: ${t.timers} timers · work ${f(t.work)} min · workflow ${f(t.workflow)} min · proof ${f(t.proof)} min · review ${f(t.review)} min`;
}

// 2026-12-12 (owner, PR 2 FAST PATH item 13: "After every task: one report of time and account usage"): one
// `TASK REPORT:` block, printed by `sanad.mjs end` and by `notes.mjs verdict --gate`. Its time line is this timer's own
// minutes (total, work, waiting and each stage, as `report` counts them); its usage line sums the account's tokens
// from the session log: each reply's message.usage (input, output, cache write, cache read), once per reply (the host
// writes one log line per part of a reply, each with the same usage), from every session log of the repository that has
// a reply inside the task's time, and their helpers' logs (<log without .jsonl>/subagents/*.jsonl, as
// hooks/lib/transcript-scan.js reads them), between the task's first mark and its end (review F10: a task that spans two
// sessions counted one; the line now names how many logs were read and counted). A line with no time is counted (it cannot be placed outside the task). The aims per size are the
// owner's (a small task about 15 minutes, a medium one 25 to 30, a big one 45 to 55): shown, never a limit.
export const USAGE_FIELDS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];
// 2026-12-15 (owner, 1.5.0 item 10): four aims — small about 15 minutes, medium 25 to 30, medium in a risky area 45 to 55,
// big 45 to 55 per PR. Shown, never a limit: nothing stops or fails because of them. A medium task is "in a risky area" only
// when its saved size record (<notes>/size.json) carries a non-empty `risk` list (the size check's risk signals, as
// sanad.mjs riskOf gives them) and its `saved` size is medium; with no such field the plain medium aim is shown.
export const AIMS = { tiny: 'about 15', text: 'about 15', small: 'about 15', medium: '25 to 30', 'medium-risky': '45 to 55', big: '45 to 55' };
const AIM_NAMES = { 'medium-risky': 'medium task in a risky area' };
const AIM_PER = { big: ' per PR' };
/** True when the notes folder's size.json says the medium task is in a risky area (a non-empty `risk` list). */
// 2026-12-16 (Codex review PR 113, family 24): on a split task the record is the current PR's own (size-pr<k>.json, as
// sanad.mjs writes it). A split or a record of it that is missing or cannot be read keeps the risky mark on.
// Codex re-check (family 23): the PR's record counts only when it names that PR (sanad.mjs writes `pr`).
// { split, rec }: rec null when there is none, it cannot be read, or it is another PR's; split true when it cannot be read.
function sizeRecord(notes) {
  let s;
  try { s = readSplit(notes); } catch { return { split: true, rec: null }; }
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(path.join(notes, s ? `size-pr${s.current}.json` : 'size.json'), 'utf8')); } catch { /* none */ }
  return { split: Boolean(s), rec: rec && typeof rec === 'object' && (!s || rec.pr === s.current) ? rec : null };
}
export function riskyArea(notes) {
  if (!notes) return false;
  const { split, rec } = sizeRecord(notes);
  if (!rec) return split;
  return Array.isArray(rec.risk) && rec.risk.some((k) => typeof k === 'string' && k.trim()) && (rec.saved === undefined || rec.saved === 'medium');
}
/** The aim words for a size ('' for no known size): "aim for a medium task: 25 to 30 min of work (shown, never a limit)". */
export function aimText(size, { risky = false } = {}) {
  const key = size === 'medium' && risky ? 'medium-risky' : size;
  if (!AIMS[key]) return '';
  return `aim for a ${AIM_NAMES[key] || `${size} task`}: ${AIMS[key]} min of work${AIM_PER[key] || ''} (shown, never a limit)`;
}
// 2026-12-15 (owner, 1.5.0 item 10): the owner's waiting kept apart from Sanad's working. A wait mark is the owner's when it
// names the user or the owner (the hooks' idle mark "waiting for the user or helpers" — it is marked only when nothing of
// the task still runs — and "waiting for the user"); a pause ("paused: …") is other work; any other wait (a machine, a
// stuck run) is named apart. Nothing here changes workMinutes or `report`.
const OWNER_WAIT = /\b(?:user|owner)\b/i;
export function waitKind(text) {
  const t = String(text || '');
  if (t.startsWith(PAUSED)) return 'paused for other work';
  if (OWNER_WAIT.test(t)) return 'waiting for the owner';
  return 'other waits';
}
// The minutes of a timeline inside [from, to) (ms): { wall, work, waits: Map(kind → minutes) }.
function timeIn(t, from = -Infinity, to = Infinity) {
  const out = { wall: 0, work: 0, waits: new Map() };
  for (const r of t.rows) {
    const a = Math.max(r.at.getTime(), from), b = Math.min(r.at.getTime() + r.minutes * 60000, to);
    if (!(b > a)) continue;
    const n = (b - a) / 60000;
    out.wall += n;
    if (r.kind === 'wait') { const k = waitKind(r.text); out.waits.set(k, (out.waits.get(k) || 0) + n); } else out.work += n;
  }
  return out;
}
const timeWords = (x) => {
  const parts = [`Sanad working ${fmt(x.work).trim()}`, `waiting for the owner ${fmt(x.waits.get('waiting for the owner') || 0).trim()}`];
  for (const k of ['paused for other work', 'other waits']) if ((x.waits.get(k) || 0) >= 0.05) parts.push(`${k} ${fmt(x.waits.get(k)).trim()}`);
  return `${fmt(x.wall).trim()} min wall (${parts.join(', ')})`;
};
// 2026-12-15 (owner, 1.5.0 item 10): a task split into PRs keeps <notes>/split.json (written by another tool):
// { prs, current, lines, starts: { "1": ISO, "2": ISO } }. One line per PR with a readable start: its time from its start to
// the next PR's start, the last one to the task's end. null when there is no split.json.
function splitLines(folder, t, end) {
  let rec;
  try { rec = JSON.parse(fs.readFileSync(path.join(folder, 'split.json'), 'utf8')); } catch { return null; }
  if (!rec || typeof rec !== 'object') return null;
  const starts = rec.starts && typeof rec.starts === 'object' ? Object.entries(rec.starts)
    .map(([k, v]) => ({ pr: Number(k), at: Date.parse(String(v || '')) }))
    .filter((s) => Number.isInteger(s.pr) && s.pr > 0 && Number.isFinite(s.at))
    .sort((a, b) => a.at - b.at || a.pr - b.pr) : [];
  const prs = Number.isInteger(Number(rec.prs)) && Number(rec.prs) > 0 ? Number(rec.prs) : starts.length;
  if (!starts.length) return [`TASK REPORT: PRs — the task is split into ${prs || 'several'} PRs; no PR start time is saved, so the time per PR is not shown`];
  const ended = t.isEnd(t.marks[t.marks.length - 1]);
  return starts.map((s, i) => {
    const last = i + 1 >= starts.length;
    const x = timeIn(t, s.at, last ? end : starts[i + 1].at);
    return `TASK REPORT: PR ${s.pr} of ${prs} — ${timeWords(x)}${last && !ended ? ' so far' : ''}`;
  });
}
// 2026-12-15 (owner, 1.5.0 item 25): the context each stage used. The session's context at a reply is that reply's input +
// cache write + cache read tokens (its whole prompt). A stage's context is what it added: the rises of that number over
// the stage's own stretches of time, each against the reply before it (a drop, a compaction, adds nothing). Only the main
// session logs are read (a helper has a context of its own), and only those with a reply inside the task's time. A stage
// with no reply in its time is "not read", never 0.
// 2026-12-16 (Codex review PR 113, family 15, round 2, C482, C501): the context is read from this session's own log only
// (`own`: --transcript, or the log named after CLAUDE_CODE_SESSION_ID), in its own line order: each reply's rise is against
// the reply on the line before it in that log (a reply written twice as it streamed is one point). Another session's log
// is never read for it, and no own log named is "not known".
function contextLine(t, own, lo, hi, order, logs) {
  if (!own) return `TASK REPORT: context by stage — ${logs.length ? 'not known: this session\'s own log is not named' : 'not read: no session log found'}`;
  let text = '';
  try { text = fs.readFileSync(own, 'utf8'); } catch { /* no log */ }
  const points = [], seen = new Set();
  for (const row of text.split(/\r?\n/)) {
    if (!row.includes('"usage"')) continue;
    let entry; try { entry = JSON.parse(row); } catch { continue; }
    const usage = entry && entry.message && entry.message.usage;
    const at = Date.parse((entry && entry.timestamp) || '');
    if (!usage || typeof usage !== 'object' || !Number.isFinite(at)) continue;
    const key = String(entry.message.id || '') + '|' + String(entry.requestId || '');
    if (key !== '|' && seen.has(key)) continue;
    seen.add(key);
    points.push({ key, at, context: num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + num(usage.cache_read_input_tokens) });
  }
  const inTask = points.filter((p) => p.at >= lo && p.at <= hi);
  if (!inTask.length) return `TASK REPORT: context by stage — not read: ${text ? 'no reply of this session\'s log inside the task\'s time' : 'no session log found'}`;
  const added = new Map();
  points.forEach((p, i) => {
    const seg = t.segments.find((s) => p.at >= s.from && p.at < s.to);
    if (seg) added.set(seg.stage, (added.get(seg.stage) || 0) + Math.max(0, p.context - (i ? points[i - 1].context : 0)));
  });
  const parts = order.map((name) => `${name} ${added.has(name) ? count(added.get(name)) : 'not read'}`);
  return `TASK REPORT: context by stage (tokens the stage added to the session's context) — ${parts.join(' · ')} · largest context ${count(Math.max(...inTask.map((p) => p.context)))}`;
}
// 2026-12-15 (owner, 1.5.0 item 30): "in every stage whose workers do not depend on each other (experts, reviewers, note
// checkers, proofs), all of them start at the same time. The task report shows, per stage, how many workers ran, whether
// they ran together, and the stage's wall time. A stage that ran one after another is named in one line with its reason."
// A worker counts only by a certain marker, the same ones the hooks read (hooks/lib/transcript-scan.js):
//   note checkers  an Agent (or Task) launch whose prompt starts "Seat: Note check" (note-check.mjs's LAUNCH line)
//   reviewers      an Agent (or Task) launch whose prompt starts "You are the independent reviewer" (review-brief.mjs); a
//                  reviewer run by a Bash command is not counted (round 2, below)
//   experts        an Agent (or Task) launch of type braintrust-expert or braintrust-expert-sonnet (sanad: prefix or none)
//   proofs         a red-proof run record of this task's repository (<state>/proof/runs, run-record.mjs keepRunRecord)
// Any other launch (a worker, the boss, the second look) is not counted. A launch starts at its log line's time and ends at
// its result's time, or, for one started in the background, at the host's finish notice for its agent id. Only launches
// and proofs that start inside the task's time count. A stage has rounds: an edit (Edit, Write, MultiEdit, NotebookEdit)
// between two launches of one stage starts its next round (the re-check after a fix). Together: a round ran together when
// every worker of it started before the first of them finished. Its wall time is its first start to its last finish.
// Reviewers, experts and note checkers are not heavy on this PC, so they always start together. Proofs take this PC's
// heavy-job lock one at a time (cores.mjs, test-machine-lock.mjs, unchanged), so on one PC proofs one after another are
// named with that reason, not as a fault; with the second PC asked for in this task (<notes>/second-pc.json) they are not.
// The run records' own place comes first (proofsTookLock, family 41).
const REVIEWER_LAUNCH = /^\s*You are the independent reviewer\b/i;
const NOTE_CHECK_LAUNCH = /^\s*Seat:[ \t]*Note check\b/i;
const EXPERT_TYPES = new Set(['braintrust-expert', 'braintrust-expert-sonnet']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
export const LOCK_REASON = 'the heavy-job lock: one at a time on this PC';
export const SEQUENCE_REASON = 'started one after another';
/** The stage of an Agent or Task launch's input: 'note checkers', 'reviewers', 'experts', or '' (not counted). */
export function workerStage(input) {
  if (!input || typeof input !== 'object') return '';
  const prompt = String(input.prompt || '');
  if (NOTE_CHECK_LAUNCH.test(prompt)) return 'note checkers';
  if (REVIEWER_LAUNCH.test(prompt)) return 'reviewers';
  if (EXPERT_TYPES.has(String(input.subagent_type || '').replace(/^sanad:/, ''))) return 'experts';
  return '';
}
// 2026-12-16 (Codex review PR 113, family 15, round 2, C607): a reviewer run by a Bash command (Codex, `claude -p`) is not
// counted: whether it ran shows only in the host's text (a failed `cd` answers the same way), and no Sanad receipt
// records it. Only an Agent (or Task) launch counts.
// The host's finish notices in a log entry: [{ task, call }] (its <task-id> and <tool-use-id>).
function finishNotices(entry) {
  const a = entry && entry.attachment;
  let text = '';
  if (a && a.commandMode === 'task-notification' && typeof a.prompt === 'string') text = a.prompt;
  else if (entry && entry.type === 'user' && entry.message) {
    const c = entry.message.content;
    text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '';
  }
  if (!text.includes('<task-notification>')) return [];
  return [...text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)].map((m) => ({
    task: (/<task-id>([^<]*)<\/task-id>/.exec(m[1]) || [])[1] || '', call: (/<tool-use-id>([^<]*)<\/tool-use-id>/.exec(m[1]) || [])[1] || '' }));
}
const resultWords = (blk) => (typeof blk.content === 'string' ? blk.content : Array.isArray(blk.content) ? blk.content.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n') : '');
/**
 * The counted worker launches and the edit times of the main session logs: { launches: [{ id, stage, at, end }], edits }
 * (ms; end NaN when no result was seen). A launch is counted once, however many logs hold it.
 * 2026-12-17 (owner, item 3 after 1.6.0: PR 114's "known, safe side", 114-10): `session`, when known, is this session's
 * id: an entry that carries another session's id (a log that also holds another session's entries) is not read.
 */
export function workerLaunches(logs, session = '') {
  const launches = new Map(), byAgent = new Map(), edits = [];
  for (const file of [...new Set((logs || []).filter(Boolean).map((f) => path.resolve(f)))]) {
    let text;
    try { if (!fs.statSync(file).isFile()) continue; text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const row of text.split(/\r?\n/)) {
      if (!row.includes('"tool_use"') && !row.includes('"tool_result"') && !row.includes('task-notification')) continue;
      let entry; try { entry = JSON.parse(row); } catch { continue; }
      if (session && entry && typeof entry.sessionId === 'string' && entry.sessionId && entry.sessionId !== session) continue;
      const at = Date.parse((entry && entry.timestamp) || '');
      if (!Number.isFinite(at)) continue;
      for (const n of finishNotices(entry)) {
        const id = launches.has(n.call) ? n.call : byAgent.get(n.task);
        const l = id && launches.get(id);
        if (l && !Number.isFinite(l.end)) l.end = at;
      }
      const content = entry.message && Array.isArray(entry.message.content) ? entry.message.content : [];
      for (const blk of content) {
        if (!blk || typeof blk !== 'object') continue;
        if (blk.type === 'tool_use') {
          if (EDIT_TOOLS.has(blk.name)) edits.push(at);
          const stage = blk.id && !launches.has(blk.id) && (blk.name === 'Agent' || blk.name === 'Task') ? workerStage(blk.input) : '';
          if (stage) launches.set(blk.id, { id: blk.id, stage, at, end: NaN });
        } else if (blk.type === 'tool_result' && launches.has(blk.tool_use_id)) {
          const l = launches.get(blk.tool_use_id);
          const t = entry.toolUseResult && typeof entry.toolUseResult === 'object' ? entry.toolUseResult : {};
          const agent = String(t.agentId || (/agentId:\s*([A-Za-z0-9_-]+)/.exec(resultWords(blk)) || [])[1] || '');
          // Started in the background: it finishes at the host's notice, not at this answer.
          const running = blk.is_error !== true && agent && typeof t.status === 'string' && t.status !== 'completed';
          if (agent) byAgent.set(agent, l.id);
          if (!running && !Number.isFinite(l.end)) l.end = at;
        }
      }
    }
  }
  return { launches: [...launches.values()], edits: edits.sort((a, b) => a - b) };
}
/** Splits one stage's workers ([{ at, end }], ms) into rounds at the edits between two starts. */
export function stageRounds(workers, edits = []) {
  const sorted = [...workers].sort((a, b) => a.at - b.at);
  const rounds = [];
  for (const w of sorted) {
    const cur = rounds[rounds.length - 1];
    const prev = cur && cur[cur.length - 1];
    if (prev && !edits.some((e) => e > prev.at && e < w.at)) cur.push(w); else rounds.push([w]);
  }
  return rounds;
}
/** One round's facts: { count, together, from, to, open } — together: every worker started before the first finished. */
export function roundFacts(round) {
  const ends = round.map((w) => w.end).filter(Number.isFinite);
  const firstEnd = ends.length ? Math.min(...ends) : Infinity;
  const from = Math.min(...round.map((w) => w.at));
  return { count: round.length, together: round.every((w) => w.at < firstEnd), from, to: ends.length ? Math.max(...ends) : NaN, open: round.length - ends.length };
}
// Whether the owner asked for the second PC in this task: the notes folder's second-pc.json (second-pc.mjs RECORD) holds
// the owner's words. Read only to name the reason; a missing or broken record is one PC.
function secondPcAsked(notes) {
  if (!notes) return false;
  // 1.6.4 item 6: the owner's "not on pc2" is an off record (off: true); it never names the second PC as used.
  try { const r = JSON.parse(fs.readFileSync(path.join(notes, 'second-pc.json'), 'utf8')); return Boolean(r && r.off !== true && typeof r.words === 'string' && r.words.trim()); } catch { return false; }
}
/** The TASK REPORT lines of the workers' stages ([] when no counted worker started inside [lo, hi]). */
// `editLogs`: where the edits that split rounds are read, when not `logs` (taskReport: the repository's logs while this
// session's own log is unknown).
// `session`: this session's id, when known (workerLaunches).
export function workerLines(logs, { lo, hi, proofs = [], notes = '', editLogs = null, session = '' } = {}) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  const read = workerLaunches(logs, session), { launches } = read;
  const { edits } = editLogs ? workerLaunches(editLogs) : read;
  const inside = (x) => x.at >= lo && x.at <= hi;
  const byStage = new Map();
  for (const l of launches.filter(inside)) { if (!byStage.has(l.stage)) byStage.set(l.stage, []); byStage.get(l.stage).push(l); }
  const ps = (proofs || []).map((p) => ({ at: p.from, end: p.to, placed: typeof p.placed === 'string' ? p.placed : '' })).filter(inside);
  if (ps.length) byStage.set('proofs', ps);
  const rows = [];
  for (const [stage, workers] of byStage) {
    const rounds = stageRounds(workers, edits);
    rounds.forEach((round, i) => rows.push({ name: rounds.length > 1 ? `${stage} round ${i + 1}` : stage, stage, placed: round.map((w) => w.placed || ''), ...roundFacts(round) }));
  }
  rows.sort((a, b) => a.from - b.from);
  const lines = [];
  for (const r of rows) {
    const how = r.count < 2 ? 'alone' : r.together ? 'together' : 'one after another';
    const wall = Number.isFinite(r.to) ? `${fmt(Math.max(0, (r.to - r.from) / 60000)).trim()} min wall` : 'wall time not read (no result seen)';
    const open = r.open && Number.isFinite(r.to) ? ` (${r.open} without a result)` : '';
    lines.push(`TASK REPORT: stage workers — ${r.name}: ${r.count} worker${r.count === 1 ? '' : 's'}, ${how}, ${wall}${open}`);
  }
  for (const r of rows) {
    if (r.count < 2 || r.together) continue;
    lines.push(`TASK REPORT: ran in sequence — ${r.name}: ${r.stage === 'proofs' && proofsTookLock(r.placed, notes) ? LOCK_REASON : SEQUENCE_REASON}`);
  }
  return lines;
}
/** True when this session's id is known and the log's entries carry session ids, none of them this one. */
function otherSession(file, id) {
  if (!id) return false;
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return false; }
  const ids = new Set([...text.matchAll(/"sessionId"\s*:\s*"([^"]*)"/g)].map((m) => m[1]));
  return ids.size > 0 && !ids.has(id);
}
// 2026-12-16 (PR 114 family 41, Codex P7): whether a round of proofs one after another waited for this PC's heavy-job
// lock. Each run record's own `placed` (place-run.mjs's line, "this PC — <why>" or "<host> — <why>", written by the tool
// that ran it) decides first: a proof placed on another PC did not wait for this PC's lock (a bot session sends its
// proofs to the second PC by the owner's standing setting, with no second-pc.json); proofs all placed on this PC did.
// Records that do not say keep the rule before: the lock, unless the owner asked for the second PC in this task.
const ON_THIS_PC = /^this PC — /;
function proofsTookLock(placed = [], notes = '') {
  if (placed.some((p) => p && !ON_THIS_PC.test(p))) return false;
  if (placed.length && placed.every((p) => ON_THIS_PC.test(p))) return true;
  return !secondPcAsked(notes);
}
const logFiles = (transcript) => {
  const files = [transcript];
  const helpers = String(transcript).replace(/\.jsonl$/i, '') + path.sep + 'subagents';
  try { for (const n of fs.readdirSync(helpers).filter((x) => x.toLowerCase().endsWith('.jsonl')).sort()) files.push(path.join(helpers, n)); } catch { /* no helpers */ }
  return files;
};
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
// One session log and its helpers' logs: { replies: Map(key → usage), files, timed } (timed: replies whose time is inside
// the window), or null when the log cannot be read. A reply is keyed by its message id and request id, so a reply a
// resumed session copied into a second log counts once.
function readUsage(transcript, lo, hi, unnamed) {
  try { if (!fs.statSync(transcript).isFile()) return null; } catch { return null; }
  const replies = new Map();
  let files = 0, timed = 0;
  for (const file of logFiles(transcript)) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    files++;
    for (const row of text.split(/\r?\n/)) {
      if (!row.includes('"usage"')) continue;
      let entry; try { entry = JSON.parse(row); } catch { continue; }
      const usage = entry && entry.message && entry.message.usage;
      if (!usage || typeof usage !== 'object') continue;
      const at = Date.parse(entry.timestamp || '');
      if (Number.isFinite(at) && (at < lo || at > hi)) continue;
      if (Number.isFinite(at)) timed++;
      const id = String(entry.message.id || '') + '|' + String(entry.requestId || '');
      replies.set(id === '|' ? `#${unnamed.n++}` : id, usage);
    }
  }
  return files ? { replies, files, timed } : null;
}
const sumOf = (byReply) => {
  const sum = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, replies: byReply.size };
  for (const u of byReply.values()) {
    sum.input += num(u.input_tokens); sum.output += num(u.output_tokens);
    sum.cacheWrite += num(u.cache_creation_input_tokens); sum.cacheRead += num(u.cache_read_input_tokens);
  }
  return sum;
};
/**
 * The tokens a session log holds: { input, output, cacheWrite, cacheRead, replies, logs } or null when the log cannot be
 * read. `from` and `to` (Date or ms) keep only the lines whose time is inside them.
 */
export function sessionUsage(transcript, { from = null, to = null } = {}) {
  if (!transcript) return null;
  const lo = from === null ? -Infinity : Number(from), hi = to === null ? Infinity : Number(to);
  const r = readUsage(transcript, lo, hi, { n: 0 });
  return r ? { ...sumOf(r.replies), logs: r.files } : null;
}
/**
 * Review F10 (2026-12-12): a task often spans more than one session (a resume, a second window), and the report read one
 * log. The tokens of every given session log (with its helpers' logs) whose rows fall inside the task's time:
 * { input, output, cacheWrite, cacheRead, replies, sessions, helpers, read } — `read`: the session logs that could be read,
 * `sessions`: those with a reply inside the task's time (only they are counted), `helpers`: their helper logs. A reply in
 * two logs counts once. null when no log could be read.
 */
export function logsUsage(transcripts, { from = null, to = null } = {}) {
  const lo = from === null ? -Infinity : Number(from), hi = to === null ? Infinity : Number(to);
  const byReply = new Map(), unnamed = { n: 0 };
  let read = 0, sessions = 0, helpers = 0;
  for (const transcript of [...new Set((transcripts || []).filter(Boolean).map((t) => path.resolve(t)))]) {
    const r = readUsage(transcript, lo, hi, unnamed);
    if (!r) continue;
    read++;
    if (!r.timed) continue;   // no reply inside the task's time: another task's session
    sessions++; helpers += r.files - 1;
    for (const [k, u] of r.replies) byReply.set(k, u);
  }
  return read ? { ...sumOf(byReply), sessions, helpers, read } : null;
}
/**
 * Every session log of a repository (F10): the .jsonl files of its project folder (SANAD_PROJECTS_DIR, else
 * ~/.claude/projects, the folder named after the repository path) and the logs note-check.mjs finds for it (its sibling
 * work trees' folders). [] when there are none.
 */
export async function projectLogs(repo) {
  if (!repo) return [];
  const root = process.env.SANAD_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
  const folder = path.join(root, path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'));
  let own = [];
  try { own = fs.readdirSync(folder).filter((n) => /\.jsonl$/i.test(n)).map((n) => path.join(folder, n)); } catch { own = []; }
  let more = [];
  try { more = (await import('./note-check.mjs')).transcriptCandidates(repo); } catch { more = []; }
  return [...new Set([...own, ...more].map((f) => path.resolve(f)))];
}
const count = (n) => Math.round(n).toLocaleString('en-US');
// 2026-12-16 (Codex review PR 113, family 15, C20): "The task report shows how long the session waited on [the background
// suite]" (1.5.0 item 31), but nothing read the record. The figure comes only from this task's own record,
// (wait-job.mjs waitFileOf, readWaitRecord, suiteWaitedMs), and only when the record's run started inside the task's
// time: a record that cannot be read, or one from before the task started, is "not read", never 0 or an older figure. No
// record (no background suite ran, or the folder is a timer folder): no line. 2026-12-16 (family 13, round 3): the record
// is in Sanad's state folder, and a record marked in doubt (`unknown`, or only its doubt mark) is "not known".
function suiteWaitLine(notes, from, to) {
  let file = '';
  try { file = notes ? waitFileOf(notes) : ''; } catch { return ''; }
  if (!file || (!fs.existsSync(file) && !fs.existsSync(`${file}.unknown`))) return '';
  // 2026-12-16 (family 15, round 2, C782): a figure only when the whole record is valid: real times where times belong
  // and every wait a { from, to } pair of times, to not before from. Anything else: "not known", never a partial total.
  // Codex re-check (family 15): only an ISO time as wait-job writes it (`"1"` parses as a year); a suite that ends
  // before it starts; and only a record wait-job made (its kind, job and runId), never one laid in a bare timer folder.
  const rec = readWaitRecord(file);
  const time = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v) ? Date.parse(v) : NaN);
  const start = rec ? time(rec.startedAt) : NaN;
  const done = rec && rec.doneAt !== null ? time(rec.doneAt) : null;
  const whole = rec && rec.kind === SUITE_WAIT_KIND && !rec.unknown && [rec.job, rec.runId].every((v) => typeof v === 'string' && v)
    && Number.isFinite(start) && !Number.isNaN(done) && (done === null || done >= start) && Array.isArray(rec.waits)
    && rec.waits.every((w) => w && typeof w === 'object' && time(w.from) <= time(w.to));
  if (!whole) return 'TASK REPORT: suite wait — not known: the suite record of this task is not a whole, valid record';
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 'TASK REPORT: suite wait — not read: no task start time to tie the suite record to';
  if (start < from) return 'TASK REPORT: suite wait — not read: the suite record of this task is from before the task started';
  if (start > to) return 'TASK REPORT: suite wait — not read: the suite record of this task is from after the task ended';
  // Round 2: the record is made once this PC is held, so a wait before that has nowhere to go; the line says so.
  // Codex re-check (family 15): only the waits inside the task's time count.
  const inTask = { ...rec, waits: rec.waits.map((w) => ({ from: new Date(Math.max(from, time(w.from))).toISOString(), to: new Date(Math.min(to, time(w.to))).toISOString() })) };
  return `TASK REPORT: suite wait — the session waited ${fmt(suiteWaitedMs(inTask) / 60000).trim()} min on the background suite${done === null ? ' so far (the suite has not ended)' : ''}; waits before this PC was held are not counted`;
}
/**
 * The `TASK REPORT:` lines of a task: a timer folder or a notes folder (through its pointer), and the session log.
 * `size` (tiny, text, small, medium, big): the aim shown beside the time; read from the notes folder's size.txt when
 * not given. Returns the lines joined by a newline.
 */
// `ownLog` (Codex re-check, family 15): the log that is certainly this session's, for the context line; `transcript`
// by default. A caller whose transcript was found by a search, not named, passes ''.
export function taskReport(dir, { transcript = '', transcripts = null, now = new Date(), size = '', ownLog = transcript } = {}) {
  const t = dir ? timeline(dir, now) : null;
  const lines = [];
  let from = null, to = null;
  // 2026-12-15 (owner, 1.5.0 item 25): the stages of the time line, in its order, for the context line (null: no timer).
  let stageOrder = null;
  const withContext = (logs) => {
    // Round 2 (C482, C501): this session's own log only — the one named, else the one named after this session's id.
    const id = String(process.env.CLAUDE_CODE_SESSION_ID || '');
    const own = ownLog || (id && logs.find((f) => path.basename(f) === `${id}.jsonl`)) || '';
    if (t && stageOrder && stageOrder.length) lines.push(contextLine(t, own, from, to, stageOrder, logs));
    // 2026-12-15 (owner, 1.5.0 item 30): the workers of each stage, from this session's log and the proof records; no
    // line when no counted worker started inside the task's time.
    if (t) {
      try {
        const stretches = loopStretches(t.dir, { notes: t.notes });
        // Round 4 (PR 114): the launches come from this session's own log only, as the context line: another session of
        // the repository with reviewers in this task's time is never counted. A named log whose entries carry another
        // session's id (Claude Code writes sessionId on each) while this session's id is known is not its own. No own log:
        // the launched workers are "not known", and the proofs (their own records) still split into rounds at the edits of
        // the repository's logs, as before.
        const mine = own && !otherSession(own, id) ? own : '';
        if (!mine && logs.length) lines.push(`TASK REPORT: stage workers — experts, reviewers, note checkers: not known: ${own ? 'the log named is another session\'s' : 'this session\'s own log is not named'}`);
        lines.push(...workerLines(mine ? [mine] : [], { lo: from, hi: to, proofs: stretches.filter((s) => s.stage === 'proof'), notes: t.notes || t.dir, editLogs: mine ? null : logs, session: id }));
        const where = placedLine(stretches, { from, to });   // 2026-12-16 (owner, family 54)
        if (where) lines.push(where);
      } catch { /* the report stands without it */ }
    }
    // C20: the wait on the background suite, from this task's own notes folder only; round 2 (C806): a notes folder that
    // holds timer.tsv itself is read the same way.
    try { const suite = suiteWaitLine(t ? t.notes || t.dir : dir, from, to); if (suite) lines.push(suite); } catch { /* the report stands without it */ }
    // 2026-12-15 (owner, 1.5.0 item 45): the project facts this task reused and the ones it learned again, and why
    // (<notes>/project-facts.json, written by `sanad.mjs start`); no line when the task saved none.
    try { const facts = factsReportLine(t ? (t.notes || t.dir) : dir); if (facts) lines.push(facts); } catch { /* the report stands without it */ }
    // 2026-12-15 (owner, 1.5.0 item 38): each change of design after coding began, with the line of "What this change
    // rests on" that would have caught it (<notes>/design-changes.json); no line when none was recorded.
    try { lines.push(...designChangeLines(t ? (t.notes || t.dir) : dir)); } catch { /* the report stands without it */ }
    return lines.join('\n');
  };
  if (!t) {
    lines.push('TASK REPORT: time — no timer marks for this task');
    // 2026-12-12 (Codex review PR 110 F23): with no marks the usage had no time bounds and summed every older log of the
    // repository. The task's saved start (task.json startedAt) bounds it now; with none, the usage is not counted.
    const started = dir ? taskStarted(dir) : NaN;
    if (Number.isFinite(started)) { from = started; to = now.getTime(); }
    else if ((Array.isArray(transcripts) && [...transcripts, transcript].some(Boolean)) || (!Array.isArray(transcripts) && transcript)) {
      lines.push('TASK REPORT: usage — unavailable: no timer marks and no saved task start time, so the session logs are not summed');
      return lines.join('\n');
    }
  } else {
    from = t.marks[0].at.getTime();
    const last = t.marks[t.marks.length - 1];
    to = t.isEnd(last) ? last.at.getTime() : now.getTime();
    // Codex re-check (family 23): on a split task the size is the current PR's (its size-pr<k>.json), never the task's
    // size.txt, which holds the last PR sized; with no record of this PR, no size and no aim.
    const split = !size && t.notes ? sizeRecord(t.notes) : { split: false };
    if (split.split) size = split.rec && typeof split.rec.saved === 'string' ? split.rec.saved : '';
    else if (!size && t.notes) { try { size = fs.readFileSync(path.join(t.notes, 'size.txt'), 'utf8').trim().toLowerCase(); } catch { size = ''; } }
    // 2026-12-15 (owner, 1.5.0 item 10): the waits are named in the brackets (the owner's apart from the rest), so they are
    // no longer a stage of the list; the aim has four rows (aimText). The whole-task line keeps the total.
    const shown = [...t.byStage].filter(([name, n]) => name !== 'waiting' && n >= 0.05).sort((a, b) => b[1] - a[1]);
    stageOrder = shown.map(([name]) => name);
    const stages = shown.map(([name, n]) => `${name} ${fmt(n).trim()}`);
    const aimWords = aimText(size, { risky: riskyArea(t.notes || t.dir) });
    lines.push(`TASK REPORT: time — ${timeWords(timeIn(t))}${stages.length ? ` · by stage (min): ${stages.join(' · ')}` : ''}${aimWords ? ` · ${aimWords}` : ''}`);
    // 2026-12-15 (owner, 1.5.0 item 10): a task split into PRs: one line per PR after the whole-task line.
    const perPr = splitLines(t.notes || t.dir, t, to);
    if (perPr) lines.push(...perPr);
  }
  // F10: with the repository's session logs (`transcripts`), every log with a reply inside the task's time is summed, and
  // the line names how many logs were read and counted.
  if (Array.isArray(transcripts)) {
    const all = [...new Set([...transcripts, transcript].filter(Boolean))];
    const m = logsUsage(all, { from, to });
    if (!m) lines.push('TASK REPORT: usage — no session log found, so the tokens are not counted');
    else lines.push(`TASK REPORT: usage — input ${count(m.input)} · output ${count(m.output)} · cache write ${count(m.cacheWrite)} · cache read ${count(m.cacheRead)} tokens (${m.replies} repl${m.replies === 1 ? 'y' : 'ies'} · ${m.sessions} of ${m.read} session log${m.read === 1 ? '' : 's'} read had replies inside the task's time${m.helpers ? ` · ${m.helpers} helper log${m.helpers === 1 ? '' : 's'}` : ''})`);
    return withContext(all);
  }
  const u = sessionUsage(transcript, { from, to });
  if (!u) lines.push(`TASK REPORT: usage — ${transcript ? `the session log cannot be read (${String(transcript).replace(/\\/g, '/')})` : 'no session log found'}, so the tokens are not counted`);
  else {
    const helpers = u.logs - 1;
    lines.push(`TASK REPORT: usage — input ${count(u.input)} · output ${count(u.output)} · cache write ${count(u.cacheWrite)} · cache read ${count(u.cacheRead)} tokens (${u.replies} repl${u.replies === 1 ? 'y' : 'ies'}, from the session log${helpers ? ` and ${helpers} helper log${helpers === 1 ? '' : 's'}` : ''})`);
  }
  return withContext(transcript ? [transcript] : []);
}
// The time (ms) a notes folder's task.json saved as the task's start (sanad.mjs startedAt); NaN when none.
function taskStarted(notes) {
  try { return Date.parse(String(JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8')).startedAt || '')); } catch { return NaN; }
}
// The repository a notes folder's task.json names ('' for a timer folder or no task).
// 2026-12-17 (owner, item B after 1.6.0): "You reported the PR 1 end time as 16:59 Riyadh while the real Riyadh time was
// 19:59. Find where the three hours are lost." The session typed `TZ=Asia/Riyadh date` in Git Bash, which has no zone
// files and prints UTC labelled GMT. Sanad had no command that prints the time for a report; `now` is that command: the
// local time with its zone and UTC offset, read through Intl (Node's own zone data), e.g.
// `2026-12-17 19:59 Asia/Riyadh (UTC+03:00)`. `zone`: an IANA zone name; default this PC's own.
export function nowLine(date = new Date(), zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC') {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset' })
    .formatToParts(date).map((p) => [p.type, p.value]));
  const offset = /^GMT([+-]\d{2}:\d{2})$/.exec(parts.timeZoneName || '');
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${zone} (UTC${offset ? offset[1] : '+00:00'})`;
}
export function taskRepo(notes) {
  try { return String(JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8')).repo || ''); } catch { return ''; }
}

// 2026-12-21 (owner, 1.6.5 item 9): "The timer keeps its marks. Evidence: the TASK REPORT said 'the timer saved no marks'."
// The marks were there (51 of them, across both compacts and every run on the second PC); the session typed
// `task-report --notes <dir>`, as every other Sanad tool takes its notes folder, and this command read the word `--notes`
// as the folder: no folder of that name, so "no timer marks", and no repository, so "no session log found". The folder
// may now be given as `--notes <dir>` too (every command here). task-report refuses, exit 2, an option it does not know, a
// second folder, and a folder that does not exist, so a wrong call is never read as a task with no marks.
/** task-report's words: { notes, transcript (null: none named) }, or { error } for a call it cannot read. */
export function taskReportArgs(args) {
  let notes = '', transcript = null;
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '--notes' || a === '--transcript') {
      const v = args[i + 1];
      if (v === undefined || v === '' || String(v).startsWith('--')) return { error: `${a} needs a value` };
      i++;
      if (a === '--transcript') { if (transcript !== null) return { error: '--transcript is given twice' }; transcript = String(v); continue; }
      if (notes) return { error: `two folders are given: ${notes} and ${v}` };
      notes = String(v);
    } else if (a.startsWith('-')) return { error: `unknown option ${a}` };
    else if (notes) return { error: `two folders are given: ${notes} and ${a}` };
    else notes = a;
  }
  if (!notes) return { error: 'no notes folder is given' };
  if (!fs.existsSync(notes) || !fs.statSync(notes).isDirectory()) return { error: `the folder ${notes} does not exist` };
  return { notes, transcript };
}
const TASK_REPORT_USAGE = 'Usage: sanad-timer.mjs task-report [--notes] <notes-dir> [--transcript <file.jsonl>]';

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  // 1.6.5 item 9: `<cmd> --notes <dir> …` is `<cmd> <dir> …`.
  const [dir, ...words] = argv[1] === '--notes' ? argv.slice(2) : argv.slice(1);
  if (cmd === 'request') {
    const at = process.argv.indexOf('--repo');
    const { ended, dir: started } = requestStart(new Date(), { repo: at > 1 ? process.argv[at + 1] : '' });
    console.log(`TIMER request: the task starts now (${nowLine()}); its timer is ${started}${ended ? `; the timer before (${ended}) was ended` : ''}`);
    process.exit(0);
  }
  if (cmd === 'now') { console.log(`NOW: ${nowLine()}`); process.exit(0); }
  if (cmd === 'report' && !dir) {
    const found = sessionTimer();
    if (!found) { console.log('TIMER: no timer for this session'); process.exit(0); }
    console.log(`TIMER folder: ${found}`);
    console.log(report(found));
    process.exit(0);
  }
  if (cmd === 'week') {
    console.log(week(dir || path.join(stateDir(), 'timers')));
    process.exit(0);
  }
  if (cmd === 'task-report') {
    const o = taskReportArgs(argv.slice(1));
    if (o.error) { console.error(`sanad-timer.mjs task-report: ${o.error}; nothing was read.\n${TASK_REPORT_USAGE}`); process.exit(2); }
    // F10: with no log named, every session log of the task's repository is read.
    console.log(o.transcript !== null ? taskReport(o.notes, { transcript: o.transcript }) : taskReport(o.notes, { transcripts: await projectLogs(taskRepo(o.notes)) }));
    process.exit(0);
  }
  if (!cmd || !dir) {
    console.error('Usage: sanad-timer.mjs mark|wait|pause|resume|report|end|task-report [--notes] <notes-dir> [step words…] | now');
    process.exit(2);
  }
  // C2: `mark code --notes N` read `code` as the folder and made a second timer in it. `--notes` comes first or not at all,
  // and an option is never a folder.
  if (words.includes('--notes') || dir.startsWith('--')) {
    console.error(`sanad-timer.mjs ${cmd}: --notes comes right after ${cmd}: sanad-timer.mjs ${cmd} --notes <notes-dir> [step words…]; nothing was written.`);
    process.exit(2);
  }
  // C2: a notes folder's marks go to the timer its pointer names, the one the report reads.
  const { dir: timer, notes, other } = timerOf(dir);
  if (notes && cmd !== 'report' && !writable(timer, notes)) {
    console.error(`sanad-timer.mjs ${cmd}: ${path.join(dir, TIMER_POINTER)} names ${timer}, which is no timer of this state folder (${stateDir()}); nothing was written. Delete that file to keep this task's marks in its notes folder.`);
    process.exit(2);
  }
  if (other) console.log(`TIMER: ${path.join(dir, TIMER_POINTER)} names the timer of another task (${other}); it is not touched, and this folder's own marks are used`);
  if (cmd === 'mark' || cmd === 'wait') {
    try { setActive(timer); } catch { /* idle marks are a help, never a failure */ }
    mark(timer, cmd === 'wait' ? 'wait' : 'step', words.join(' '));
    console.log(`TIMER ${cmd}: ${words.join(' ')}`);
  }
  else if (cmd === 'pause') { pause(timer, words.join(' ')); console.log(`TIMER paused: ${words.join(' ') || 'other work'}`); }
  else if (cmd === 'resume') console.log(`TIMER resumed: ${resume(timer)}`);
  else if (cmd === 'report') console.log(report(dir));
  else if (cmd === 'end') { mark(timer, 'step', 'end'); clearActive(timer); console.log(report(dir)); }
  else { console.error(`Unknown command: ${cmd}`); process.exit(2); }
}
