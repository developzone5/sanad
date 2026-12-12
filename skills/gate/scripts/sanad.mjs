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
// - `next` reads no file of the repository but its CI files (.github/workflows, C6 2026-12-08); with more than 200 untracked files it says so and reads no
//   proof record for that tree.
import cp from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { parseSiblings, jobOpenReason, openSiblingNames } from './siblings.mjs';
import { requestStart, report as timerReport, workMinutes, sessionTimer } from './sanad-timer.mjs';
import { readRecord, codeFingerprint, recordKey, oldEntries } from './proof-record.mjs';
import { foreignLine as foreignText } from './change-set.mjs';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { ticketIdsIn, ticketRule, ticketTextOf } from './check-commits.mjs';
import { beforeProofPassed, notesInputs, BEFORE_PROOF_FILES, readFullRun, fullRunFits, cacheFile, workTree } from './pre-review-cache.mjs';
import { sessionRuns, seenReceipts, seenRecord, reviewRecord, firstRound, taskStartSeen, launchPrompts, recordLinesOf } from './trusted.mjs';
import { codexHere, modelsFile, taskWriter } from './models.mjs';
import { isFirstTask } from './first-task.mjs';
import { startRoundRecord, HELD_LINE, ownRoundCall, launchTimes, seenRounds, roundHolds, roundReceipts, roundReceiptWhy, fullRunTime, filteredRunSeen } from './run-record.mjs';
import { due, render, switchLines, breakPlan, pathFor, pageSide, GATE_DIR, REMOTE_DIR, q } from './steps.mjs';
import { readProject, projectLines } from './project.mjs';
import { planFacts, ADDED_MARK } from './plan-places.mjs';
import { testsReading, narrowRun } from './helper-tests.mjs';
import { browserState } from './browser-check.mjs';
import { specFor, writeSpec } from './specs.mjs';
import { ranCommand, ranTests, remoteWords } from './test-runs.mjs';
import { holdToLimit, heldLine, coreLimit, modeLine } from './cores.mjs';
// The task's own folder on the test machine (2026-12-06, task-folder.mjs); a copy without the remote tools writes local specs.
// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
// for that task. Its name and address stay saved in the settings. Without that sentence all work runs on this PC, even when
// the settings name a second PC." Every remote decision here reads second-pc.mjs: secondPc (is it on for this task, and
// its folder there) and recordAsk (`sanad.mjs remote --words`). A copy without the remote tools has no second PC.
let secondPcOf = (top) => ({ on: false, host: '', why: 'no-tools' });
let remoteTools = null;
try { remoteTools = await import(new URL('../../../scripts/remote/second-pc.mjs', import.meta.url)); secondPcOf = (top, notes) => remoteTools.secondPc(top, { notes }); } catch { /* no remote tools here */ }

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
/** The task's timer folder: the notes folder when it holds timer.tsv, the folder start saved, else this session's timer when it is this repository's. */
export function taskTimer(notes, top) {
  if (notes && fs.existsSync(path.join(notes, 'timer.tsv'))) return notes;
  const saved = notes ? readText(path.join(notes, TIMER_FILE)).trim() : '';
  if (saved && fs.existsSync(path.join(saved, 'timer.tsv'))) return saved;
  const active = sessionTimer();
  const name = path.basename(String(top || '')).replace(/[^A-Za-z0-9_.-]/g, '_');
  return active && name && path.basename(active).endsWith('-' + name) ? active : '';
}
// The suite left to CI with no CI job named (2026-11-30, owner, light path A task 1).
// 2026-12-12 (owner, PR 2 item 2): "The full suite runs on the project's own GitHub CI for every task size; it runs locally
// once only when the project's CI lacks it." So every size leaves it to CI when the repo's CI runs the suite of every side
// (ciCoverage); a text change keeps no suite run at all, CI or not, as before.
export const SMALL_CI = "the PR's CI checks (the full suite runs on the repo's CI, not on the test machine)";
// The sizes whose full suite may be left to CI (lane names and the size check's names).
export const CI_SIZES = ['tiny', 'text', 'small', 'medium', 'big'];
const TEXT_SIZES = ['tiny', 'text'];
/**
 * Whether the full suite of a change of this size is left to CI: a text change always (it runs no suite), a code change
 * when the repo's CI runs the suite of every side (`cover`: ciCoverage). An unknown size is never left to CI. ready,
 * pr-body and the steps read this one rule.
 */
export function leftToCi(size, cover) {
  if (!CI_SIZES.includes(String(size || ''))) return false;
  return TEXT_SIZES.includes(size) || Boolean(cover && cover.all);
}
// 2026-12-12 (owner, PR 2 item 8): "Delete the old slow path and the old sanad.* switches it used." sanad.stopRound,
// sanad.lateCheckLines and sanad.outsideList are read by nothing any more: one still set changes nothing and blocks
// nothing. Session start names each one once, with what took its place; its RETIRED_KEYS list (hooks/session-start.js) is
// the one source (review F15: the unused copy here is gone).
// 2026-12-08 (owner, last fix part 2, C6; test 11 problem 12): "The PR text says 'left to CI' for a side only when the
// repo's CI really runs that side's suite. Where it does not, a Small task runs that side's suite once and the text says
// so." The repo's CI files are read, simply: a workflow that runs on a push or a pull request, with a step whose `run:`
// holds a test command, in the side's folder (`working-directory:` of the step or the job, or `cd <folder>` before it),
// or at the top naming a path in the folder (`dotnet test Larkspur/Larkspur.sln`). What it cannot tell is not left to CI.
const TEST_RUN = /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::\S+)?|npx\s+vitest|vitest|jest|mocha|node\s+--test|dotnet\s+test|pytest|go\s+test|cargo\s+test|mvn\b[^\n]*\btest|gradlew?\b[^\n]*\btest)\b/;
const cleanDir = (d) => String(d || '').trim().replace(/^['"]|['"]$/g, '').replace(/\\/g, '/').replace(/^\.\/?/, '').replace(/\/+$/, '');
// Review by Codex (2026-12-08): a test command that names one test file or a test filter runs part of the suite, never
// the suite (`npx vitest run smoke.test.ts`, `dotnet test --filter Smoke`).
// 2026-12-09 (review by Codex, note 8): a test file of another language too (test_x.py, x_test.py, x_test.go, x_spec.rb,
// FooTest.java, FooTests.cs), a pytest node id (file.py::name), and the filters of go, maven and gradle (-run, -Dtest=,
// --tests). A project or a solution (`dotnet test Api/Api.Tests.csproj`) is still the whole suite.
const PART_RUN = /(?:^|[\s/'"=])(?:test_[\w.-]*\.py|[\w.-]+_test\.(?:py|go)|[\w.-]+_spec\.rb|[\w.-]*(?:Tests?|Spec)\.(?:java|kt|cs|scala|php))\b|\S+\.(?:test|spec)\.[cm]?[jt]sx?\b|\S+\.py::\S+|\s(?:-t|--grep|--filter|--testNamePattern|--test-name-pattern|-k|-run|--tests|-Dtest|-m|--lf|--last-failed|--deselect|--changed|--onlyChanged|--findRelatedTests|--shard|--testPathPattern|--testPathPatterns)(?:[\s=]|$)/;
// Review by Codex (2026-12-09, note 9): the rule is "a flag that selects tests", so the selecting flags of pytest (-m, --lf,
// --deselect), jest and vitest (--changed, --onlyChanged, --findRelatedTests, --shard, --testPathPattern) count too.
/**
 * The test command of a step's run, from its first word: its own line, and each next line a trailing backslash joins to it
 * (2026-12-09, review by Codex, note 9: a test file on the continuation line was not read).
 */
function testCommand(run) {
  const ls = run.slice(run.search(TEST_RUN)).split('\n');
  let cmd = ls[0];
  // Review by Codex (2026-12-09, note 10): a PowerShell backtick and a cmd caret end a line that goes on too.
  for (let i = 1; /[\\`^]\s*$/.test(cmd) && i < ls.length; i++) cmd = cmd.replace(/[\\`^]\s*$/, ' ') + ls[i];
  return cmd;
}
/**
 * The workflow's triggers that run on a pull request of the task: { pr: boolean } read from its `on:` part. Review by
 * Codex (2026-12-08): a push only to main runs nothing on a feature PR. A pull_request trigger counts when it has no
 * branch filter or its filter names `base` (the PR's base branch); a push counts only with no branch filter (it runs on
 * the feature branch's own push). A filter with no known base, or a form it cannot read, does not count.
 */
// 2026-12-12 (Codex re-check, PR 110 N3): a path filter (`paths:`, `paths-ignore:`) can keep the workflow from starting at
// all. A pull_request trigger with one counts only when the PR's changed files (`changed`: { committed, all } or a function
// that gives it; both the committed files and those with the uncommitted ones must start it) start it, read as GitHub reads
// them (at most 300 files); a push with one never counts (it compares with the previous push, not the PR). A `types:` list
// without `synchronize` does not run on the PR's newer commits, and an inline `on:` mapping cannot be read: neither counts.
export function ciRunsOnPr(head, base = '', changed = null) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const inline = /^(?:on|"on"|'on'|true):[ \t]*([^\s#].*)$/m.exec(head);
  if (inline) return !/[{:]/.test(inline[1]) && inline[1].replace(/\s+#.*$/, '').replace(/[[\]"']/g, ' ').split(/[\s,]+/).some((w) => /^(?:pull_request(?:_target)?|push)$/.test(w));
  const ls = head.split(/\r?\n/);
  const at = ls.findIndex((l) => /^(?:on|"on"|'on'|true):\s*$/.test(l));
  if (at < 0) return false;
  const trig = [];
  let cur = null;
  for (const l of ls.slice(at + 1)) {
    if (!l.trim() || /^\s*#/.test(l)) continue;
    const ind = l.length - l.trimStart().length;
    if (ind === 0) break;
    // 2026-12-09 (review by Codex, note 6): the rest of the trigger's own line is its text too, so the flow form
    // `push: {branches: [main]}` keeps its filter.
    const t = /^\s*['"]?([\w-]+)['"]?\s*:(.*)$/.exec(l);
    if (!cur || ind <= cur.ind) { if (t) { cur = { name: t[1], ind, text: t[2].trim() ? t[2] + '\n' : '' }; trig.push(cur); } continue; }
    cur.text += l + '\n';
  }
  // Review by Codex (2026-12-09, notes 7 and 8): a key may be quoted ('tags':), and only the values of `branches` or
  // `branches-ignore` name branches: a `paths: [staging]` beside them is no branch. Their values are read in each YAML form
  // (`[a, b]`, one value, or a `- a` list under the key) and matched as GitHub matches them: * within a name, ** across
  // slashes, ? one sign, and a later !pattern takes a name out. A list that cannot be read counts for nothing.
  const key = (k) => new RegExp(`(?:^|[\\s{,])['"]?${k}['"]?\\s*:`, 'm');
  const unq = (s) => s.trim().replace(/^['"]|['"]$/g, '').trim();
  const values = (text, k) => {
    const flow = new RegExp(`(?:^|[\\s{,])['"]?${k}['"]?\\s*:\\s*\\[([^\\]]*)\\]`, 'm').exec(text);
    if (flow) return flow[1].split(',').map(unq).filter(Boolean);
    const one = new RegExp(`(?:^|[\\s{,])['"]?${k}['"]?\\s*:[ \\t]*([^\\s,{}\\[\\]#][^,{}\\n#]*)`, 'm').exec(text);
    if (one) return [unq(one[1])].filter(Boolean);
    const ls = text.split('\n');
    const i = ls.findIndex((l) => new RegExp(`^\\s*['"]?${k}['"]?\\s*:\\s*(?:#.*)?$`).test(l));
    if (i < 0) return [];
    const ind = ls[i].length - ls[i].trimStart().length, out = [];
    for (const l of ls.slice(i + 1)) {
      if (!l.trim() || /^\s*#/.test(l)) continue;
      const m = /^(\s*)-\s+(.+?)\s*(?:#.*)?$/.exec(l);
      if (!m || m[1].length < ind) break;
      out.push(unq(m[2]));
    }
    return out.filter(Boolean);
  };
  const glob = (p) => new RegExp('^' + p.split(/(\*\*|\*|\?)/).map((s) => (s === '**' ? '.*' : s === '*' ? '[^/]*' : s === '?' ? '.' : esc(s))).join('') + '$');
  const hits = (list, b) => { let r = false; for (const p of list) { if (p.startsWith('!')) { if (glob(p.slice(1)).test(b)) r = false; } else if (glob(p).test(b)) r = true; } return r; };
  // A path pattern as GitHub reads it (`**/` also at the top); a form it cannot be sure of (a class, a brace, +, a
  // backslash, a leading slash) is null. `wide` (paths-ignore): a folder name also takes in what is under it.
  const pathRe = (p) => new RegExp('^' + p.split(/(\*\*\/|\*\*|\*|\?)/).map((s) => (s === '**/' ? '(?:.*/)?' : s === '**' ? '.*' : s === '*' ? '[^/]*' : s === '?' ? '[^/]' : esc(s))).join('') + '$');
  const pathHits = (list, f, wide) => { let r = false; for (const p of list) { const neg = p.startsWith('!'), x = neg ? p.slice(1) : p; if (pathRe(x).test(f) || (wide && pathRe(x.replace(/\/+$/, '') + '/**').test(f))) r = !neg; } return r; };
  const pathsStart = (t) => {
    const inc = key('paths').test(t.text), exc = key('paths-ignore').test(t.text);
    if (!inc && !exc) return true;
    if (inc && exc) return false;
    const list = values(t.text, inc ? 'paths' : 'paths-ignore');
    if (!list.length || list.some((p) => !p.replace(/^!/, '') || /[[\]{}+\\]/.test(p) || /^!?\//.test(p)) || (exc && list.some((p) => p.startsWith('!')))) return false;
    const files = typeof changed === 'function' ? changed() : changed;
    if (!files || !Array.isArray(files.committed) || !Array.isArray(files.all)) return false;
    const starts = (fl) => fl.length > 0 && fl.length <= 300 && (inc ? fl.some((f) => pathHits(list, f, false)) : fl.some((f) => !pathHits(list, f, true)));
    return starts(files.committed) && starts(files.all);
  };
  return trig.some((t) => {
    const only = key('branches').test(t.text), ignore = key('branches-ignore').test(t.text);
    if (/^pull_request(?:_target)?$/.test(t.name)) {
      if (key('types').test(t.text) && !values(t.text, 'types').includes('synchronize')) return false;
      if (only || ignore) {
        const list = values(t.text, only ? 'branches' : 'branches-ignore');
        if (!base || !list.length) return false;
        if (only ? !hits(list, base) : hits(list, base)) return false;
      }
      return pathsStart(t);
    }
    // 2026-12-09 (review by Codex, note 7): a push with a tags filter and no branch filter runs on tags only.
    return t.name === 'push' && !only && !ignore && !key('tags(?:-ignore)?').test(t.text) && !key('paths(?:-ignore)?').test(t.text);
  });
}
/**
 * 2026-12-12 (Codex re-check, PR 110 N3): the files of the task's PR, for the path filters: { committed, all } — the
 * files changed since the merge base with the PR's base branch, and the same with the uncommitted and new files added.
 * null when the base or the files cannot be read.
 */
function prFiles(top, into) {
  if (!into) return null;
  const ref = [`origin/${into}`, into].find((r) => git(top, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`]));
  const mb = ref ? git(top, ['merge-base', ref, 'HEAD']) : null;
  if (!mb) return null;
  const names = (args) => { const o = git(top, args); return o === null ? null : o.split('\0').filter(Boolean); };
  const committed = names(['diff', '--name-only', '-z', '--no-renames', mb, 'HEAD']);
  const work = names(['diff', '--name-only', '-z', '--no-renames', 'HEAD']);
  const loose = names(['ls-files', '-z', '--others', '--exclude-standard']);
  if (!committed || !work || !loose) return null;
  return { committed, all: [...new Set([...committed, ...work, ...loose])] };
}
const once = (fn) => { let done = false, v; return () => { if (!done) { v = fn(); done = true; } return v; }; };
// 2026-12-12 (Codex re-check, PR 110 F1, N4, N9, N10): the workflow is read key by key, each key with its place (the
// path of the keys above it, '-' for a list item), so a key counts only where GitHub reads it: a quoted key ("if": false)
// is that key; an environment variable or an action input named `run` or `working-directory` is not the step's own; a job
// may be indented by any width and carry a comment (`test: # suite`); a quoted value ("npm test") is its YAML text. A key
// that cannot be read for sure (an escape in a quoted key, a merge key `<<`, a line that is no key) turns its job or step
// off: no suite is counted from it.
/** A YAML key line: { key, raw } (key null: a quoted key with an escape, not read), or null when the line has no key. */
function yamlKey(text) {
  const m = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s"'#{}[\],&*!|>%@`?][^#]*?))[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/.exec(text);
  if (!m) return null;
  const key = m[1] !== undefined ? (/\\/.test(m[1]) ? null : m[1]) : m[2] !== undefined ? m[2].replace(/''/g, "'") : m[3].trim();
  return { key, raw: String(m[4] || '').trim() };
}
/** A YAML value as written: { text, sure } — quotes taken off and escapes decoded, a plain value's comment cut. */
function yamlValue(raw) {
  const v = String(raw || '').trim();
  if (!v || v.startsWith('#')) return { text: '', sure: true };
  if (v.startsWith("'")) { const m = /^'((?:[^']|'')*)'[ \t]*(?:#.*)?$/.exec(v); return m ? { text: m[1].replace(/''/g, "'"), sure: true } : { text: '', sure: false }; }
  if (v.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"[ \t]*(?:#.*)?$/.exec(v);
    if (!m) return { text: '', sure: false };
    const esc = { '\\': '\\', '"': '"', '/': '/', n: '\n', t: '\t', ' ': ' ' };
    let text = '';
    for (let i = 0; i < m[1].length; i++) {
      const c = m[1][i];
      if (c !== '\\') { text += c; continue; }
      const e = m[1][++i];
      if (!Object.hasOwn(esc, e)) return { text: '', sure: false };
      text += esc[e];
    }
    return { text, sure: true };
  }
  // An anchor, alias, tag, flow collection or block scalar: not a plain value read here.
  if (/^[&*!%@`{[|>]/.test(v)) return { text: v, sure: false };
  return { text: v.replace(/[ \t]+#.*$/, '').trim(), sure: true };
}
/**
 * The key lines of lines[from, to): [{ path, key, raw, more, item, scalar }]. `path`: the keys from the block's top to this
 * one ('-' for a list item; a line with no key has its parent's path and key undefined); `item`: the path index of the list
 * item this line opens (-1: none); `scalar`: a list item with no key; `more`: the next lines of a value that goes on (a
 * block scalar, or a plain or quoted value on more lines).
 */
function yamlEntries(lines, from, to) {
  const out = [], stack = [];
  const indent = (l) => l.length - l.trimStart().length;
  const top = () => stack[stack.length - 1];
  for (let i = from; i < to; i++) {
    const l = lines[i];
    if (!l.trim() || /^\s*#/.test(l)) continue;
    let at = indent(l), text = l.trim(), item = -1, d;
    while ((d = /^-(?:[ \t]+|$)/.exec(text))) {
      while (stack.length && (top().ind > at || (top().ind === at && top().key === '-'))) stack.pop();
      item = stack.length;
      stack.push({ ind: at, key: '-' });
      at += d[0].length;
      text = text.slice(d[0].length);
      if (!text) break;
    }
    const kv = text ? yamlKey(text) : null;
    if (item < 0) while (stack.length && top().ind >= at) stack.pop();
    if (kv) stack.push({ ind: at, key: kv.key });
    const e = { path: stack.map((s) => s.key), key: kv ? kv.key : undefined, raw: kv ? kv.raw : text, more: [], item, scalar: !kv && item >= 0 };
    if (e.raw && !e.raw.startsWith('#') && !/^&\S+(?:[ \t]+#.*)?$/.test(e.raw)) {
      while (i + 1 < to && (!lines[i + 1].trim() || indent(lines[i + 1]) > at)) e.more.push(lines[++i].trim());
    }
    out.push(e);
  }
  return out;
}
// A value that cannot be told (an expression, or a form not read here): its folder and shell are unknown.
const UNSURE = '${{ unsure }}';
const valueOf = (e) => { const v = yamlValue(e.raw); return v.sure && !e.more.some(Boolean) ? v.text : UNSURE; };
/**
 * 2026-12-12 (Codex re-check, PR 110 N6, N8): the shell a step's run goes to, as GitHub picks it: `bash-e` (bash or sh,
 * which stop at a failed command: the default on Linux and macOS runners, `shell: bash`, a custom bash with -e), `bash`
 * (a custom bash without -e), `pwsh` (the default on Windows runners), `cmd`, `other` (a shell not read here: nothing in it
 * counts), or null (the runner, so the default shell, cannot be told: bash-e or pwsh).
 */
function shellKind(shell, runsOn) {
  if (shell !== undefined) {
    const s = String(shell).trim();
    if (/^(?:bash|sh)$/.test(s)) return 'bash-e';
    if (/^(?:pwsh|powershell)$/.test(s)) return 'pwsh';
    if (s === 'cmd') return 'cmd';
    const m = /^(?:bash|sh)((?:[ \t]+--?[a-z]+|[ \t]+-o[ \t]+[a-z]+)*)[ \t]+\{0\}$/.exec(s);
    if (m) return /[ \t]-[a-z]*e/.test(m[1]) || /-o[ \t]+errexit/.test(m[1]) ? 'bash-e' : 'bash';
    return 'other';
  }
  const r = String(runsOn || '');
  if (/^(?:ubuntu|macos)-[\w.-]+$/.test(r)) return 'bash-e';
  if (/^windows-[\w.-]+$/.test(r)) return 'pwsh';
  return null;
}
/**
 * The test steps of one workflow file: [{ dir, run, shell }] (dir: '' for the top, null when it cannot be told; shell:
 * shellKind). `base`: the PR's base branch, for the triggers' branch filters (ciRunsOnPr); `changed`: the PR's files, for
 * their path filters.
 */
export function ciTestSteps(text, base = '', { all = false, changed = null } = {}) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  const jobsAt = lines.findIndex((l) => /^(?:jobs|"jobs"|'jobs')[ \t]*:[ \t]*(?:#.*)?$/.test(l));
  if (jobsAt < 0) return out;
  if (!ciRunsOnPr(lines.slice(0, jobsAt).join('\n'), base, changed)) return out;
  let end = lines.findIndex((l, i) => i > jobsAt && l.trim() && !/^\s*#/.test(l) && !/^\s/.test(l));
  if (end < 0) end = lines.length;
  const is = (p, ...ks) => p.length === ks.length && ks.every((k, j) => p[j] === k);
  // The workflow's own `defaults: run:` (working-directory, shell) holds for every job that sets none.
  const file = { wd: '', shell: undefined };
  for (const e of [...yamlEntries(lines, 0, jobsAt), ...yamlEntries(lines, end, lines.length)]) {
    if (e.path[0] !== 'defaults') continue;
    if (e.key === undefined || e.key === null || e.key === '<<') { file.wd = UNSURE; file.shell = UNSURE; }
    else if (is(e.path, 'defaults', 'run', 'working-directory')) file.wd = valueOf(e);
    else if (is(e.path, 'defaults', 'run', 'shell')) file.shell = valueOf(e);
  }
  // 2026-12-12 (Codex review PR 110 F1): a job or step that may not run, or whose failure is ignored, runs no suite for
  // sure: an `if:` other than an always-true one (`if: false`, or a condition that cannot be told on this PR), or
  // `continue-on-error:` other than false. A job's keys may stand anywhere among its parts, its `if:` after its steps.
  const sure = (key, e) => {
    const v = yamlValue(e.raw);
    if (!v.sure || e.more.some(Boolean)) return false;
    const bare = (/^\$\{\{\s*([\s\S]*?)\s*\}\}$/.exec(v.text) || [null, v.text])[1].trim();
    return key === 'if' ? /^(?:true|always\(\)|success\(\)|!\s*cancelled\(\))$/.test(bare) : /^false$/.test(bare);
  };
  // 2026-12-12 (Codex re-check, PR 110 N2): the jobs a job needs (`needs: a`, `[a, b]` or a list); null when not read.
  const needsOf = (e) => {
    const flow = /^\[([^\]]*)\][ \t]*(?:#.*)?$/.exec(e.raw);
    const words = flow ? flow[1].split(',').map((x) => x.trim()).filter(Boolean) : [e.raw];
    if (e.more.some(Boolean)) return null;
    const got = words.map(yamlValue);
    return got.every((v) => v.sure && v.text && !/\$\{\{/.test(v.text)) ? got.map((v) => v.text) : null;
  };
  // 2026-12-09 (review by Codex, note 9): every line of the run is read: a literal `|` block keeps its lines, a folded `>`
  // block and a plain value on more lines join with spaces. N10: a quoted value is its YAML text (its lines folded).
  const runOf = (e) => {
    if (/^\|[-+0-9]*[ \t]*(?:#.*)?$/.test(e.raw)) return e.more.join('\n');
    if (/^>[-+0-9]*[ \t]*(?:#.*)?$/.test(e.raw)) return e.more.join('\n').replace(/([^\n])\n(?=[^\n])/g, '$1 ');
    if (/^["']/.test(e.raw)) {
      const v = yamlValue([e.raw, ...e.more].reduce((a, x) => (!x ? a + '\n' : a && !a.endsWith('\n') ? `${a} ${x}` : a + x), ''));
      return v.sure ? v.text : '';
    }
    const v = yamlValue(e.raw);
    if (!v.sure) return '';
    return /[ \t]#/.test(e.raw) ? v.text : [v.text, ...e.more].filter((x) => x.trim()).join(' ');
  };
  const jobs = new Map();
  let job = null, step = null;
  const flush = () => { if (job && step) job.steps.push(step); step = null; };
  for (const e of yamlEntries(lines, jobsAt + 1, end)) {
    const p = e.path, k = p[p.length - 1];
    if (e.key === undefined && !e.scalar) {
      // A line that is no key: its job (or its step) cannot be read for sure.
      if (job && p[0] === job.id && (p.length === 1 || p[1] === 'defaults')) job.off = true;
      else if (job && step && is(p, job.id, 'steps', '-')) step.off = true;
      continue;
    }
    if (p.length === 1) {
      // A job: its key alone (a comment after it is fine, an anchor too); a value on its line is not read.
      flush();
      if (e.item >= 0) { job = null; continue; }
      const v = e.raw;
      job = { id: e.key, steps: [], needs: [], off: e.key === null || jobs.has(e.key) || !(!v || v.startsWith('#') || /^&\S+(?:[ \t]+#.*)?$/.test(v)), wd: undefined, shell: undefined, runsOn: undefined };
      if (jobs.has(e.key)) jobs.get(e.key).off = true;
      jobs.set(e.key, job);
      continue;
    }
    if (!job || p[0] !== job.id) continue;
    if (p.length === 2 && e.item < 0) {
      if (e.key === null || e.key === '<<') { job.off = true; continue; }
      if (k === 'if' || k === 'continue-on-error') { if (!sure(k, e)) job.off = true; }
      else if (k === 'needs') job.needs = e.raw && !e.raw.startsWith('#') ? needsOf(e) : [];
      else if (k === 'runs-on') job.runsOn = valueOf(e);
      continue;
    }
    if (is(p, job.id, 'needs', '-')) {
      if (job.needs === null) continue;
      const v = yamlValue(e.raw);
      if (e.scalar && v.sure && v.text && !e.more.some(Boolean) && !/\$\{\{/.test(v.text)) job.needs.push(v.text); else job.needs = null;
      continue;
    }
    if (p[1] === 'defaults') {
      if (e.key === null || e.key === '<<') { job.wd = UNSURE; job.shell = UNSURE; }
      else if (is(p, job.id, 'defaults', 'run', 'working-directory')) job.wd = valueOf(e);
      else if (is(p, job.id, 'defaults', 'run', 'shell')) job.shell = valueOf(e);
      continue;
    }
    if (p[1] === 'steps' && p[2] === '-') {
      if (e.item === 2) { flush(); step = { run: '', wd: undefined, shell: undefined, off: e.scalar && Boolean(e.raw) }; }
      // Only the step's own keys (N4): an `env:` variable or a `with:` input named `run` is deeper.
      if (!step || p.length !== 4) continue;
      if (e.key === null || e.key === '<<') { step.off = true; continue; }
      if (k === 'if' || k === 'continue-on-error') { if (!sure(k, e)) step.off = true; }
      else if (k === 'working-directory') step.wd = valueOf(e);
      else if (k === 'shell') step.shell = valueOf(e);
      else if (k === 'run') step.run = runOf(e);
    }
  }
  flush();
  // N2: a job runs only when every job it needs runs (a skipped or unknown job it needs skips it).
  const runs = (id, seen) => { const j = jobs.get(id); return Boolean(j && !j.off && j.needs && !seen.includes(id) && j.needs.every((n) => runs(n, [...seen, id]))); };
  for (const [id, j] of jobs) {
    if (!runs(id, [])) continue;
    const jobWd = j.wd !== undefined ? j.wd : file.wd, jobShell = j.shell !== undefined ? j.shell : file.shell;
    for (const s of j.steps) {
      // all (review F11): every run step, its `cd` left in the run for the reader (ciRunsCommand).
      if (s.off || (!all && !TEST_RUN.test(s.run))) continue;
      const wd = s.wd !== undefined ? s.wd : jobWd;
      const dir = /\$\{\{/.test(wd) ? null : cleanDir(wd);
      const shell = shellKind(s.shell !== undefined ? s.shell : jobShell, j.runsOn);
      if (all) { out.push({ dir, run: s.run, shell }); continue; }
      // A `cd <folder>` before the test command moves it there (a cd with a variable cannot be told).
      const cdm = /(?:^|[;&|\n]\s*)cd\s+([^\s;&|]+)/.exec(s.run.slice(0, s.run.search(TEST_RUN)));
      const cd = cdm ? (/[$`]/.test(cdm[1]) ? null : cleanDir(cdm[1])) : '';
      out.push({ dir: dir === null || cd === null ? null : [dir, cd].filter(Boolean).join('/'), run: s.run, shell });
    }
  }
  return out;
}
/**
 * Whether the repo's CI runs the suite of every side of the task (the top when it has none): { all, missing: [{ name, why }] }.
 * One side CI does not run is enough to run the full suite here once.
 */
export function ciCoverage(top, task, base = '', suite = null) {
  // Review F11 (2026-12-12): with a suite command set (sanad.suite or start --suite), "left to CI" needs the CI to run that
  // same command (normalCommand). Any other test command in the CI (a lint job's `node --test`, one side's tests) is not
  // that suite: the suite then runs here once. `suite.folder`: repository-relative folder it must run in (null: any).
  // 2026-12-12 (Codex review PR 110 F16, F3; owner D2): with a suite command set, that command decides alone: CI runs it
  // exactly, in the folder the suite runs in here (suiteFolders; `suite.folder` given: that one, null: any), or the suite
  // runs here. A configured suite no usual test command pattern knows (`node tools/all.mjs`) is still recognised. The
  // sides are still read for the words of what is missing.
  const sides = sidesOfTask(task);
  const missing = [];
  const r = suite && suite.mark ? ciRunsCommand(top, suite.mark, suite.folder === undefined ? suiteFolders(top, task, suite.mark) : suite.folder, base) : null;
  if (r && r.runs) return { all: true, missing };
  for (const s of sides.length ? sides : [{ name: 'tests', cwd: '' }]) { const c = ciRunsSuite(top, s, base); if (!c.runs) missing.push({ name: s.name, why: c.why }); }
  if (!missing.length && r) missing.push({ name: 'the suite command', what: `the suite command \`${Array.isArray(suite.mark) ? suite.mark.join(' ') : suite.mark}\` (no pull-request job in .github/workflows runs it as written; another test command in the CI is not that suite)` });
  return { all: !missing.length, missing };
}
/** The PR text's words for a suite CI does not run: which side, and why (or which suite command, F11). */
const notByCi = (cover) => `the repo's CI does not run ${cover.missing.map((m) => m.what || `the suite of ${m.name} (${m.why})`).join('; ')}`;
/**
 * Whether the repo's CI runs the suite of a side: { runs, why }. `side`: a side ({ cwd }) or a folder; '' is the top.
 * The check reads `.github/workflows/*.yml|yaml` of the repository at its top. `base`: the PR's base branch (a remote
 * ref such as origin/staging is read as staging); with none, `git config sanad.integration`.
 */
export function ciRunsSuite(repo, side, base = '') {
  const top = git(repo, ['rev-parse', '--show-toplevel']) || path.resolve(repo);
  const into = String(base || git(top, ['config', '--get', 'sanad.integration']) || '').trim().replace(/^(?:refs\/remotes\/)?origin\//, '');
  const folder = typeof side === 'string' ? side : side && side.cwd ? side.cwd : '';
  const rel = cleanDir(folder ? path.relative(top, path.resolve(top, folder)) : '');
  const where = rel || 'the repository top';
  const dir = path.join(top, '.github', 'workflows');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /\.ya?ml$/i.test(n)).sort(); } catch { return { runs: false, why: `the repo has no CI files (.github/workflows), so no CI job is known to run the tests in ${where}` }; }
  // 2026-12-12 (Codex re-check, PR 110 N3): the PR's files, read once and only for a workflow with a path filter.
  const changed = once(() => prFiles(top, into));
  for (const n of names) {
    for (const s of ciTestSteps(readText(path.join(dir, n)), into, { changed })) {
      if (s.dir === null) continue;
      // The test command's own line: one naming a test file or a filter runs part of the suite only.
      if (PART_RUN.test(testCommand(s.run))) continue;
      const named = !s.dir && rel && new RegExp(`(?:^|[\\s'"=])(?:\\./)?${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:/|\\s|$)`).test(s.run.slice(s.run.search(TEST_RUN)));
      if (s.dir === rel || named) return { runs: true, why: `.github/workflows/${n} runs \`${s.run.split('\n').find((x) => TEST_RUN.test(x)).trim().slice(0, 100)}\` in ${where}` };
    }
  }
  return { runs: false, why: `no CI job in .github/workflows runs a test command in ${where}` };
}
/**
 * One command written the same way (F11): its words (markWords), the program by its file name in lower case (no folder,
 * no .exe/.cmd/.bat), each path with forward slashes and no leading ./, joined by one space.
 * 2026-12-12 (Codex re-check, PR 110 N5): a program named by a path inside the repository (`./tools/check`,
 * `tools\check.cmd`) keeps that path (`tools/check`): `./docs/check` is another program. A bare name and an absolute path
 * are still compared by their file name.
 */
export const normalCommand = (text) => normalWords(markWords(text)).join(' ');
// 2026-12-12 (Codex review PR 110 F4): commands are compared word by word, never as one joined line, so
// `node --test "integration tests"` (two arguments) is not `node --test integration tests` (three).
const programWord = (w) => {
  const s = String(w).replace(/\\/g, '/');
  if (!s.includes('/') || /^(?:\/|[A-Za-z]:\/)/.test(s)) return program(w);
  return path.posix.normalize(s).replace(/^(?:\.\/)+/, '').replace(/\.(?:exe|cmd|bat)$/i, '');
};
const normalWords = (words) => words.map((w, i) => (i === 0 ? programWord(w) : String(w).replace(/\\/g, '/').replace(/^\.\//, '')));
const sameWords = (a, b) => a.length > 0 && a.length === b.length && a.every((w, i) => w === b[i]);
// Shell words that make what follows conditional, repeated, skipped or no longer stop on a failure: the read stops there.
// 2026-12-12 (Codex re-check, PR 110 N6, N8): PowerShell's and cmd's too (foreach, switch, try, throw, goto…), in any case.
const SHELL_FLOW = /^(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|select|function|!|exit|return|trap|eval|exec|source|\.|pushd|popd|foreach|switch|try|catch|finally|throw|break|continue|goto|filter|workflow|parallel)$/i;
/**
 * 2026-12-12 (Codex review PR 110 F2): a step's run script read as the shell reads it, for the commands it surely runs:
 * [{ words, prev, op }] — the words with quotes taken off (a quoted part is one word, never a command), and the
 * operators before and after (`&&`, `||`, `;`, `|`, `&`, a new line, '' at the ends). A backslash at a line end joins the
 * lines. The read stops (the rest is not counted) at what it cannot follow for sure: a `$(`, a backtick or `(` outside
 * single quotes, a here-document (`<<`), a quote never closed, a flow word (SHELL_FLOW), or `set +e` / `set +o`.
 * 2026-12-12 (Codex re-check, PR 110 N6, N7, N8): the list has `complete` true only when the whole script was read. A new
 * line after `&&`, `||` or `|` goes on with that operator (`true ||` then the suite on the next line is still after `||`).
 * The read also stops at a group or block (`{ suite; } || true`, a PowerShell `{ }`) and at a `${{ }}` expression (its
 * text is not known). `shell` (shellKind): a script for PowerShell, cmd or a shell not told (null) is not read at all when it
 * holds what bash does not read the same way: a `<# … #>` block comment or a here-string (`@'`, `@"`), and in cmd a `^`.
 */
export function shellCommands(script, shell = 'bash-e') {
  const s = String(script || '').replace(/\r\n?/g, '\n');
  const out = [];
  out.complete = false;
  if (shell === 'other' || (!/^bash/.test(String(shell)) && /<#|@'|@"/.test(s)) || (shell === 'cmd' && /\^/.test(s))) return out;
  let words = [], cur = '', has = false, prev = '';
  const word = () => { if (has) words.push(cur); cur = ''; has = false; };
  // (N6: PowerShell's error setting changes what a failed command does: the read stops there too.)
  const stops = (w) => SHELL_FLOW.test(w[0]) || (w[0] === 'set' && w.slice(1).some((x) => /^\+[a-z]*[eo]/.test(x))) || w.some((x) => /ErrorActionPreference|PSNativeCommandUseErrorActionPreference/i.test(x));
  // false: the read stops here.
  const end = (op) => {
    word();
    if (words.length) { if (stops(words)) return false; out.push({ words, prev, op }); }
    words = []; prev = op;
    return true;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") { const j = s.indexOf("'", i + 1); if (j < 0) return out; cur += s.slice(i + 1, j); has = true; i = j; continue; }
    if (c === '"') {
      let j = i + 1;
      for (; j < s.length && s[j] !== '"'; j++) {
        if (s[j] === '`' || (s[j] === '$' && s[j + 1] === '(')) return out;
        if (s[j] === '\\' && /["\\$`\n]/.test(s[j + 1] || '')) { if (s[j + 1] !== '\n') cur += s[j + 1]; j++; continue; }
        cur += s[j];
      }
      if (j >= s.length) return out;
      has = true; i = j; continue;
    }
    if (c === '\\') { if (s[i + 1] === '\n') { i++; continue; } if (i + 1 < s.length && !/[A-Za-z0-9_.]/.test(s[i + 1])) { cur += s[++i]; has = true; continue; } cur += c; has = true; continue; }
    if (c === '`' || c === '(' || c === ')' || (c === '$' && s[i + 1] === '(')) return out;
    if (c === '<' && s[i + 1] === '<') return out;
    // A `${name}` is one word's part; any other brace opens or closes a group or block, and `${{` is an expression.
    if (c === '$' && s[i + 1] === '{') { const j = s.indexOf('}', i); if (s[i + 2] === '{' || j < 0 || /[\s{]/.test(s.slice(i + 2, j))) return out; cur += s.slice(i, j + 1); has = true; i = j; continue; }
    if (c === '{' || c === '}') return out;
    if (c === '#' && !has) { const j = s.indexOf('\n', i); i = j < 0 ? s.length : j - 1; continue; }
    if (c === '\n') { if (!has && !words.length && (prev === '&&' || prev === '||' || prev === '|')) continue; if (!end('\n')) return out; continue; }
    if (c === ' ' || c === '\t') { word(); continue; }
    const two = s.slice(i, i + 2);
    if (two === '&&' || two === '||') { if (!end(two)) return out; i++; continue; }
    if (c === ';' || c === '|' || c === '&') { if (!end(c)) return out; continue; }
    cur += c; has = true;
  }
  if (end('')) out.complete = true;
  return out;
}
/**
 * Whether a pull-request workflow of the repository runs this very command (word by word, normalWords) in `folder`
 * (repository-relative, '' for the top; a list: any of those; null for any folder): { runs, why }. A step's run is read by
 * shellCommands; a `cd <folder>` among its commands moves the commands after it. A command counts only when its failure
 * fails the step: not after `||`, not before `||` or `|`, not sent to the background with `&`.
 * 2026-12-12 (Codex re-check, PR 110 N6): and only when it surely runs and its failure surely fails the step. Its chain
 * (commands joined by `&&`, `||`, `|`) holds no `||`, `|` or `&` at all (`false && suite && echo ok || true` ends well
 * whatever the suite does), and either the chain is the script's last (the step ends with its result, in every shell) or,
 * in a shell that stops at a failed command (bash-e), it stands alone. A `cd` moves the folder only under the same rule
 * (in pwsh too when it stands alone: a failed cd stops the script there); a cd not sure to have run ends the read.
 */
export function ciRunsCommand(repo, mark, folder = '', base = '') {
  const top = git(repo, ['rev-parse', '--show-toplevel']) || path.resolve(repo);
  const into = String(base || git(top, ['config', '--get', 'sanad.integration']) || '').trim().replace(/^(?:refs\/remotes\/)?origin\//, '');
  const want = normalWords(markWords(mark)), shown = Array.isArray(mark) ? mark.join(' ') : String(mark);
  const rels = folder === null ? null : (Array.isArray(folder) ? folder : [folder]).map(cleanDir);
  const where = rels === null ? 'any folder' : rels.map((r) => r || 'the repository top').join(' or ');
  const dir = path.join(top, '.github', 'workflows');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /\.ya?ml$/i.test(n)).sort(); } catch { return { runs: false, why: `the repo has no CI files (.github/workflows), so no CI job is known to run the suite \`${shown}\`` }; }
  // 2026-12-12 (Codex re-check, PR 110 N3): the PR's files, read once and only for a workflow with a path filter.
  const changed = once(() => prFiles(top, into));
  const joins = (o) => o === '&&' || o === '||' || o === '|';
  for (const n of names) {
    for (const s of ciTestSteps(readText(path.join(dir, n)), into, { all: true, changed })) {
      if (s.dir === null || s.shell === 'other') continue;
      const cmds = shellCommands(s.run, s.shell);
      // N6: each command's chain, the chains that hold a `||`, `|` or `&`, and the last chain of a script read to its end.
      const chain = [], bad = new Set();
      cmds.forEach((c, i) => { chain.push(i && joins(c.prev) ? chain[i - 1] : i ? chain[i - 1] + 1 : 0); if (c.prev === '||' || c.prev === '|' || c.op === '||' || c.op === '|' || c.op === '&') bad.add(chain[i]); });
      const last = cmds.complete && cmds.length ? chain[cmds.length - 1] : -1;
      const sure = (i, stops) => !bad.has(chain[i]) && (chain[i] === last || (stops && !joins(cmds[i].prev) && !joins(cmds[i].op)));
      let at = s.dir;
      for (const [i, { words }] of cmds.entries()) {
        if (words[0] === 'cd') {
          // A cd that may not have run, or to a folder that cannot be told: what follows runs in a folder not known.
          const to = words.length === 2 && sure(i, s.shell === 'bash-e' || s.shell === 'pwsh' || s.shell === null) && !/[$~`*?]/.test(words[1]) && words[1] !== '-' ? words[1].replace(/\\/g, '/') : null;
          const next = to === null || to.startsWith('/') ? null : path.posix.normalize([at, to].filter(Boolean).join('/'));
          at = next === null || next === '..' || next.startsWith('../') ? null : cleanDir(next === '.' ? '' : next);
          if (at === null) break;
          continue;
        }
        if (!sure(i, s.shell === 'bash-e')) continue;
        if ((rels === null || rels.includes(at)) && sameWords(normalWords(words), want)) return { runs: true, why: `.github/workflows/${n} runs the suite \`${shown}\`${at ? ` in ${at}` : ''}` };
      }
    }
  }
  return { runs: false, why: `no CI job in .github/workflows runs the suite command \`${shown}\` in ${where}` };
}
/** One folder, written either way (slashes, a trailing slash, and on Windows the letter case). */
// 2026-12-01 (CI on main, the Windows runner): a receipt keeps the folder's real path (C:/Users/runneradmin/...) and a
// task the short spelling of the same folder (C:/Users/RUNNER~1/...); a link or junction is another such pair. The real
// folders are compared; a folder that does not exist is compared by its written path, as before.
const realFolder = (x) => { const r = path.resolve(String(x || '.')); try { return fs.realpathSync.native(r); } catch { return r; } };
export const sameFolder = (a, b) => { const n = (x) => realFolder(x).replace(/\\/g, '/').replace(/\/+$/, ''); return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b); };
export const QUICK_RECORD = 'quick.json';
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
    const filed = (Array.isArray(reportFiles) ? reportFiles : []).filter((t) => Number.isFinite(t) && t > from).length;
    return { need, have: Math.min(need, filed), matched: true, fromFiles: filed > 0 };
  }
  const after = reviews.filter((r) => Date.parse(r.launchAt) >= from && Number.isFinite(Date.parse(r.doneAt)));
  const wantsOther = [...new Set(seats)].some((s) => OTHER_SEAT.test(s));
  const filed = wantsOther && (Array.isArray(reports) ? reports : []).some((t) => Number.isFinite(t) && t > from);
  if (!after.length) return { need, have: filed ? 1 : 0, matched: true };
  if (after.every((r) => runId(r))) return { need, have: Math.min(need, new Set(after.map(runId)).size + (filed ? 1 : 0)), matched: true };
  if (after.every((r) => typeof r.seat === 'string' && r.seat.trim())) {
    const named = new Set(after.map((r) => r.seat.trim().toLowerCase()));
    return { need, have: Math.min(need, named.size + (filed && ![...named].some((s) => OTHER_SEAT.test(s)) ? 1 : 0)), matched: true };
  }
  return { need, have: need, matched: need <= 1 };
}
export function reviewReported(pin, reviews, reports, reportFiles) {
  const { need, have } = reviewProgress(pin, reviews, reports, reportFiles);
  return have >= need;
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
export function otherReports(dir, engine, every = false, { firstRoundOnly = false } = {}) {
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
  const j = readJson(pointerFile(top));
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

/**
 * The exact evidence command of the suite `mark`, for the printed steps (2026-11-29, owner, task 4 item 23): the spec
 * file in `dirs` (the task's evidence folders, one level) whose command is the suite word for word; with none, the line
 * says to write one there. It only prints; no record or check reads it.
 */
export function suiteRunCommand(dirs, mark) {
  const tool = `node ${q(`${GATE_DIR}/evidence.mjs`)} --spec`;
  for (const dir of (Array.isArray(dirs) ? dirs : []).filter(Boolean)) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.json') && n !== 'metadata.json').sort(); } catch { continue; }
    for (const n of names) {
      const spec = readJson(path.join(dir, n));
      if (spec && typeof spec.executable === 'string' && Array.isArray(spec.args) && (sameCommand([spec.executable, ...spec.args], mark) || sameCommand(remoteWords(spec), mark))) return `${tool} ${q(path.join(dir, n).replace(/\\/g, '/'))}`;
    }
  }
  const where = (Array.isArray(dirs) && dirs.find(Boolean)) || '<notes>/evidence';
  return `${tool} ${q(`${String(where).replace(/\\/g, '/')}/suite.json`)} (write that spec first: {"executable","args","cwd","outputRoot"} for \`${Array.isArray(mark) ? mark.join(' ') : mark}\`)`;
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
 * 2026-12-12 (Codex review PR 110 F3): the repository-relative folders the suite `mark` may run in, for ciRunsCommand:
 * the one folder the suite runs in here (suiteFolder). Never a folder of the repository no part of the task names
 * (`npm test` under docs/ is another suite).
 * 2026-12-12 (Codex re-check, PR 110 N1): when its files do not tell that folder, the suite runs here at the top
 * (suiteFolder), so CI must run it there too: a side's folder (`pytest` under web/ only) runs part of it, never all of it.
 */
export function suiteFolders(repo, task, mark) {
  const top = git(repo, ['rev-parse', '--show-toplevel']) || path.resolve(repo);
  const { known } = suiteDirs(top, task, markWords(mark));
  return [cleanDir(path.relative(top, known || top))];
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
  const machine = pc.on && pc.host && pc.folder ? { host: pc.host, repo: pc.folder } : null;
  const run = (file) => `node ${q(`${GATE_DIR}/evidence.mjs`)} --spec ${q(file)}`;
  const make = (name, mark, cwd) => {
    const words = markWords(mark);
    const kept = suiteRunCommand([dir], words);
    if (!kept.includes('(write that spec first') && !/\/auto-[\w-]+\.json/.test(kept)) return kept;
    return run(writeSpec(dir, name, specFor({ words, cwd, top: f.top, outputRoot: dir, machine, node: get('sanad.node'), base: f.base })));
  };
  try {
    f.suite.focusedRuns = (f.suite.focusSides || []).map((s, i) => make(`tests-${sidesOfTask(f.task)[i]?.name || i + 1}`, s.test, s.cwd));
    if (f.suite.focusedRuns.length) f.suite.focusedRun = f.suite.focusedRuns[0];
    f.suite.fastRuns = fastRuns(f, make);
    if (f.suite.mark) f.suite.run = make('suite', f.suite.mark, suiteFolder(f, markWords(f.suite.mark)));
    // The test machine runs the code that was last sent there: it is sent first.
    f.suite.sync = machine && (f.suite.focusedRuns.length || f.suite.run) ? `cd ${q(f.top.replace(/\\/g, '/'))} && bash ${q(`${REMOTE_DIR}/remote-sync.sh`)}` : '';
  } catch { /* the printed line says how to write the spec */ }
  return f;
}

/**
 * 2026-12-12 (owner, PR 2 item 15, D15: "A change to one helper runs only the tests that read it, not a whole slow test
 * file"): on a fix after a review (a pin that is not HEAD), each side's test command narrowed to the tests that read the
 * files the fix changed (helper-tests.mjs testsReading + narrowRun). [] when no side's command can be narrowed for sure.
 * These are the fix's fast check only: the focused tests' receipt the gate and ready count stays the side's whole
 * command (test-runs.mjs ranTests is unchanged), so a narrowed run never stands in for it, and what the push guard and
 * the gate accept stays the same.
 */
function fastRuns(f, make) {
  if (!f.lastPin || f.pinAtHead || !f.lastPin.commit || !(f.suite.focusSides || []).length) return [];
  const changed = (git(f.top, ['diff', '--name-only', '-z', f.lastPin.commit, '--']) || '').split('\0').filter(Boolean);
  if (!changed.length) return [];
  const picked = testsReading({ top: f.top, changed });
  const out = [];
  let narrowed = false;
  f.suite.focusSides.forEach((s, i) => {
    const r = narrowRun(markWords(s.test), picked.tests, { cwd: s.cwd, top: f.top, whole: picked.whole });
    const name = sidesOfTask(f.task)[i]?.name || i + 1;
    // 2026-12-12 (Codex review PR 110 F15): a side that cannot be narrowed for sure keeps its whole command in the fast
    // check, beside the sides that are narrowed; it never drops out of it.
    if (!r.narrowed) { out.push(make(`fast-${name}-whole`, s.test, s.cwd)); return; }
    narrowed = true;
    r.runs.forEach((words, k) => out.push(make(`fast-${name}-${k + 1}`, words, s.cwd)));
  });
  return narrowed ? out : [];
}

// The receipts evidence.mjs wrote that `ran` accepts (the suite, or a side's tests): passed, the same tree before and after.
function suiteReceipt(dirs, ran, tree) {
  if (!ran || !tree) return null;
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.startsWith('check-')); } catch { continue; }
    for (const n of names) {
      const r = readJson(path.join(dir, n, 'metadata.json'));
      if (!r || r.status !== 'passed' || !r.source || r.source.treeBefore !== tree || r.source.treeAfter !== tree) continue;
      if (ran(r)) return r;
    }
  }
  return null;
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

/** Every fact the steps and the lists read, from the notes folder, the state folder and git. */
export function readFacts({ repo, notes, last = false, deep = false, sessionNotes = sessionNotesOf, trust = null }) {
  const head = (git(repo, ['rev-parse', '--show-toplevel', 'HEAD', 'HEAD^{tree}']) || '').split(/\r?\n/);
  const top = head[0] || path.resolve(repo);
  const dir = notes || taskDir(top);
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

  const pins = listOf(readJson(at('review-pin.json')), 'pins');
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
  const sizeRec = readJson(at(SIZE_RECORD));
  const typed = readText(at('size.txt')).trim();
  const size = sizeRec && SIZE_ORDER.includes(sizeRec.saved) && SIZE_ORDER.indexOf(sizeRec.saved) > SIZE_ORDER.indexOf(typed) ? sizeRec.saved : typed;
  // 2026-11-20: the tests-only lane is judged on the code as it is now, each time. A saved size.json label is
  // never trusted: with product code in the diff the proof is on the required list again.
  // 2026-11-20: a saved `tiny` (the text path) is judged again on the code as it is now, and so is the tests-only
  // switch. Nothing else is judged, and a tree called foreign never is, so `next` stays fast.
  let judged;
  // 2026-11-28 (review, batch b task 2): the lane decides whether the proof is on the required list, so it never reads a
  // kept size from the state folder: the change is sized now (`fresh`), as before the kept sizes.
  const judge = () => { if (judged === undefined) { try { judged = sizeTool?.sizeTask ? sizeTool.sizeTask({ repo: top, base, fresh: true }) : null; } catch { judged = null; } } return judged; };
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
  const receipt = suiteReceipt(receiptDirs, suiteMark && ((r) => ranCommand(r, suiteMark)), tree);
  // The time budget of the size (2026-11-30, owner, light path A task 3) and the work minutes the task's timer counted.
  // 2026-12-12 (owner, PR 2 item 6): shown, never enforced: `over` only says the minutes used passed it, for the shown lines;
  // no step, note or stop reads it.
  const budget = { ...budgetOf(lane, sw), used: null, over: false };
  budget.used = workMinutes(taskTimer(dir, top) || path.join(os.tmpdir(), 'sanad-no-timer'));
  budget.over = Number.isFinite(budget.used) && budget.used >= budget.minutes;
  // 2026-11-30 (owner, light path A task 1): a small change runs no full suite on the test machine: it is left to CI,
  // the CI job the task names or else the PR's own checks. Review (2026-12-01, hole 5): a text change too.
  // 2026-12-08 (owner, last fix part 2, C6): and only when the repo's CI runs the suite of every side (ciCoverage).
  // Where it does not, the suite step is due: once, through the evidence helper, on the final tree. A text change keeps no
  // suite run at all (loop.md "Text only": lint, a look at the screen, the two reviews), CI or not.
  // 2026-12-12 (owner, PR 2 item 2): every size, not only small (leftToCi). The CI files are read for every task, since
  // the size sized now at the gate may differ from the lane.
  // Review F11: with a suite command set, the CI must run that same command (written the same way), in the folder the
  // suite runs in here (Codex review PR 110 F3: ciCoverage reads suiteFolders).
  const ciCover = ciCoverage(top, task, base, suiteMark ? { mark: suiteMark } : null);
  const ci = leftToCi(lane, ciCover) ? ciJob || SMALL_CI : '';
  // Review (2026-12-01, hole 2): with the suite left to CI the gate reads a passing receipt of a side's own test command
  // (the focused tests) on this tree, which also is the evidence check the push guard asks for.
  // Each side's command and the folder it runs in (review round 2, H2: the same command in another folder is another run).
  const focusSides = sidesOfTask(task).map((s) => ({ test: s.test, cwd: path.resolve(top, String(s.cwd || '.')) }));
  const focusTests = focusSides.map((s) => s.test);
  // Review (2026-12-07, Codex note 5): each side's own receipt, so the round reruns only the sides with none on this tree.
  const focusedEach = focusSides.map((s) => suiteReceipt(receiptDirs, (r) => ranTests(r, s, top), tree) || null);
  const focused = focusedEach.find(Boolean) || null;
  const focusedRun = focusTests.length ? suiteRunCommand(receiptDirs, focusTests[0]) : '';
  // Medium has the break plan only when the change carries a risk signal (steps.mjs breakPlan). Read from the size check
  // on the change as it is now; a check that cannot be read counts as a risk (null).
  let riskSignals = [];
  if (lane === 'medium') riskSignals = foreign ? null : riskOf(judge());
  // "go quick": the owner's words at the plan stop (sanad.mjs quick).
  const quickRec = readJson(at(QUICK_RECORD));
  let quick = quickRec && String(quickRec.words || '').trim() ? { words: String(quickRec.words).trim(), at: quickRec.at || '', ...(quickRec.by === 'setting' ? { by: 'setting' } : {}) } : null;
  // 2026-12-09 (owner, sanad.quickUpTo): the quick lane the setting took holds only while the task still has no risk signal
  // and its size, saved or of the change as it is now, is within the setting. The owner's own "go quick" words stay as before.
  if (quick && quick.by === 'setting') {
    const now = foreign ? null : judge();
    const largest = SIZE_ORDER[Math.max(SIZE_ORDER.indexOf(size), SIZE_ORDER.indexOf(now && now.size))] || size;
    if (!laneAdvice({ size: largest, risk: now ? riskOf(now) : null, up: sizeRec && sizeRec.up, upTo: quickUpToOf(top) }).auto) quick = null;
  }

  // The notes matter from the first review on; before it the session log is not read at all.
  let read = { known: false, all: [], reviews: null, transcript: '', passing: [] };
  if (deep || pins.length) { try { const got = sessionNotes(top, dir); read ={ known: Boolean(got && got.known), all: Array.isArray(got?.all) ? got.all.filter(Boolean) : [], reviews: Array.isArray(got?.reviews) ? got.reviews : null, transcript: typeof got?.transcript === 'string' ? got.transcript : '', passing: Array.isArray(got?.passing) ? got.passing : [] }; } catch { /* not known */ } }
  const all = read.all;
  // The other engine's report files count as a seat's report when they are newer than the pin.
  const engine = task.engine || readText(at('engine.txt')).trim() || 'claude';
  const reports = pins.length && dir ? otherReports(dir, engine) : [];
  // No session scan (a task run natively in Codex): the seats are counted from the report files of the notes folder.
  const reportFiles = pins.length && dir && !Array.isArray(read.reviews) ? otherReports(dir, engine, true) : [];
  const isOpen = (n) => !n.state || n.state === 'open';
  let breaks = null;
  try { breaks = JSON.parse(fs.readFileSync(at('breaks.json'), 'utf8')); } catch { /* none, or half written */ }
  const breakList = Array.isArray(breaks) ? breaks : Array.isArray(breaks?.breaks) ? breaks.breaks : [];

  let pushed = false;
  if (deep || (receipt || ci) && pinAtHead) { const up = git(top, ['rev-parse', '--verify', '-q', '@{u}']); pushed = Boolean(up && head[1] && up === head[1]); }

  return {
    top, notesDir: dir, task, lane, size, typedSize: typed, last, base, printBase, sizeRecord: sizeRec, ticket, installs: packageInstalls(top, sidesOfTask(task)),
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
      check: /\S/.test(readText(at('check.md'))), size: Boolean(size),
      breaks: breakList.length > 0 && breakList.every((b) => b && String(b.find || '').length && b.put !== undefined && b.put !== ''),
    },
    open: { places: openCount(readText(at('places.md')), 'P'), siblings: openCount(readText(at('siblings.md')), 'SJ') + refusedJobs(readText(at('siblings.md')), dir) },
    siblingAdds: openSiblingNames(readText(at('siblings.md'))),
    git: { head: head[1] || '', headTree: head[2] || '', tree, clean, changed: tracked > 0 || untracked > 0, ahead, untracked, foreign, foreignDirs: foreign ? foreignDirs(loose) : [] },
    // A short check after the last round is no round (review-brief.mjs nextCheck, 2026-11-25).
    // Review of light path A (2026-12-01, hole 8): the last check had the other engine's seat (a fix over the limit) and its
    // finished report is newer than that check; null when the last check had no such seat. Review round 2: the report of that
    // very check (its file <other engine>-bigfix-<round>.md), so a late report of an earlier fix never counts for this one.
    // 2026-12-07 (speed part 1, the clean walk): only a check after a fix; the first round's "other engine" seat is read
    // from its own report (codex-review.md), so a clean Small task never waited here for a fix report that cannot come.
    otherRead: lastPin && lastPin.kind !== 'full' && Array.isArray(lastPin.seats) && lastPin.seats.some((s) => OTHER_SEAT.test(String(s || ''))) ? bigFixRead(dir, engine, lastPin.round, Date.parse(lastPin.at)) : null,
    pins, lastPin, pinAtHead, round: pins.filter((p) => p && !p.short).length, reviewReported: pinAtHead && reviewReported(lastPin, read.reviews, reports, reportFiles), reviewSeats: reviewProgress(lastPin, read.reviews, reports, reportFiles),
    // 2026-11-20 (timed task): every proof log of the folder (proof*.log), so the review step names them all.
    proofLogs: dir ? (() => { try { return fs.readdirSync(dir).filter((n) => /^proof.*\.log$/i.test(n)).sort().map((n) => at(n)); } catch { return []; } })() : [],
    proof: { done: proofDone, withBreaks: current.some((e) => Number(e.breaks) > 0), breaksEver: ents.some((e) => e.ok === true && Number(e.breaks) > 0), missingSides, entries: ents.length, oldBlocking: current.length ? oldBlocking : [], oldStuck, breaks: current.reduce((s, e) => s + (Number(e.breaks) || 0), 0), early: clean && earlyProof(head[2] || ''), progress, logs },
    // beforeProof (2026-11-23): the last whole `pre-review --before-proof` run passed on the work tree as it is now.
    checks: { code: undefined, all: undefined, beforeProof: !foreign && ahead > 0 && dir ? beforeProofPassed(top, undefined, notesInputs(BEFORE_PROOF_FILES.map((n) => at(n))), base) : false,
      // full (2026-12-07, owner, speed part 1, task 3): a whole pre-review run passed on this very tree, base and list files,
      // so no step prints it again. "ready" still asks the session to show that run (trustedFacts).
      full: Boolean(tree) && !foreign && Boolean(dir) && fullRunFits(top, readFullRun(top), { tree, inputs: notesInputs(BEFORE_PROOF_FILES.map((n) => at(n))), base }) },
    // run: the exact evidence command of the suite, for the printed steps (2026-11-29, task 4 item 23).
    config: sw,
    suite: { done: Boolean(receipt || ci), receipt, ci, ciCover, ciJob, mark: suiteMark, from: suiteFrom, ciFrom, run: suiteMark ? suiteRunCommand(receiptDirs, suiteMark) : '', focused, focusedEach: focusedEach.map(Boolean), focusTests, focusSides, focusedRun },
    // recheckWait (2026-12-08, review by Codex): the notes a no-behavior answer left waiting for the re-check (notes.mjs
    // RECHECK_WAIT); they hold neither the proof nor the re-check (steps.mjs proofHold).
    notes: { known: read.known, all, open: read.known ? all.filter(isOpen) : [], recheckWait: dir ? ((readJson(at('recheck-wait.json')) || {}).notes || []).filter((w) => w && typeof w === 'object') : [] },
    // The session as the scanner read it (batch b task 1): its log, its finished reviewer runs and its passing receipts.
    session: { transcript: read.transcript, reviews: read.reviews, passing: read.passing }, engine, trust,
    decisions, pushed,
    // 2026-12-08 (owner, last fix part 2, A2): the plan's place block and the places added after the go (plan-places.mjs).
    plan: dir ? planFacts(dir) : null,
    selfRead: dir ? selfReadFor(top, String((readJson(at(SELF_READ)) || {}).commit || ''), head[1] || '', head[2] || '') : '',
    // The change as sized now for the lane, when it was (review, task 1 PR): "ready" reads it, so it sizes once.
    sizedNow: judged && typeof judged === 'object' ? judged : null,
  };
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

export function nextLines(f) {
  if (!f.notesDir) return ['NEXT: no task here — run: node ' + q(`${GATE_DIR}/sanad.mjs`) + ' start --repo ' + q(f.top.replace(/\\/g, '/')) + ' --notes NOTES-DIR'];
  const steps = due(f);
  const out = [`NEXT — size ${f.size || 'not set (the small path until size.txt exists)'} · round ${f.round} · tree ${f.git.tree ? f.git.tree.slice(0, 10) : 'uncommitted work'}`];
  if (f.git.foreign) out.push(foreignLine(f));
  out.push(...switchLines(f));
  // 2026-12-12 (owner, PR 2 item 6): past the budget is shown, never a stop.
  const b = f.budget || {};
  if (b.over) out.push(`TIME: ${Math.round(b.used)} of ${b.minutes} min (${b.size}, ${b.from}) — past the budget; shown only, the work goes on`);
  // 2026-11-25 (owner, run 3): a size the size check did not save is said, with the way to save it.
  const rec = f.sizeRecord && typeof f.sizeRecord === 'object' ? f.sizeRecord : null;
  if (f.typedSize && (!rec || rec.saved !== f.typedSize)) out.push(`SIZE NOT FROM THE SIZE CHECK: size.txt says ${f.typedSize}${rec ? `, the size check saved ${rec.saved}` : ', and the size check saved none'}; save it with the size step (${q(`${GATE_DIR}/sanad.mjs`)} size --files PLANNED-FILES --names NAMES, and --up <size> --fact "<the fact it missed>" to size up)`);
  if (!steps.length) out.push('NEXT: nothing is due.');
  return [...out, ...render(steps, context(f), f)];
}

// 2026-11-28 (owner, batch b task 1): what "ready" says yes on, read only from records the guards trust (trusted.mjs).
// `f.trust` (tests): { runs, reviewStore, size } stand for the session's shell calls, the hooks' review record and the
// size of the change. A notes-folder value may only make an item stricter (a larger size, one more side).
const SIZE_RANK = ['tiny', 'small', 'medium', 'big'];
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
  if (size) { try { seats = (await import('./review-brief.mjs')).reviewSeats(size, f.engine); } catch { seats = []; } }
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
  const round = firstRound(seats, f.session?.reviews, f.notesDir ? otherReports(f.notesDir, f.engine, false, { firstRoundOnly: true }) : [], { since, prompts, notesDir: f.notesDir });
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
  let receipt = tree && f.suite.mark ? seenReceipts(runs, f.session?.passing).find((r) => r.source.treeAfter === tree && ranCommand(r, f.suite.mark)) || null : null;
  const roundSuite = tree && f.suite.mark && !receipt ? fromRounds.find((r) => ranCommand(r, f.suite.mark)) || null : null;
  const suiteWhy = roundSuite ? roundWhy(roundSuite, (r) => ranCommand(r, f.suite.mark)) : '';
  if (roundSuite && !suiteWhy) receipt = { ...roundSuite, fromRound: true };
  // Review round 2 (H2): with the suite left to CI, the focused tests' receipt (a side's command, in its folder) on this tree.
  const sides = sidesOfTask(f.task).map((x) => ({ test: x.test, cwd: path.resolve(f.top, String(x.cwd || '.')) }));
  let focused = tree && sides.length ? seenReceipts(runs, f.session?.passing).find((r) => r.source.treeAfter === tree && sides.some((x) => ranTests(r, x, f.top))) || null : null;
  const roundFocus = tree && sides.length && !focused ? fromRounds.find((r) => sides.some((x) => ranTests(r, x, f.top))) || null : null;
  const focusWhy = roundFocus ? roundWhy(roundFocus, (r) => sides.some((x) => ranTests(roundFocus, x, f.top) && ranTests(r, x, f.top))) : '';
  if (roundFocus && !focusWhy) focused = { ...roundFocus, fromRound: true };
  // A receipt a round record holds that does not count: why, named in the "no" line ('' when none).
  const roundUnseen = (!receipt && roundSuite && suiteWhy) || (!focused && roundFocus && focusWhy) || '';
  const full = readFullRun(f.top);
  const listsNow = notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(f.notesDir || '.', n)));
  const fullFits = Boolean(tree) && fullRunFits(f.top, full, { tree, inputs: listsNow, base: f.base });
  // The run that wrote the record: its line in the session, or in a round record the session shows a call for, or a whole
  // pre-review call with its output filtered during which pre-review wrote the record (run-record.mjs).
  // 2026-12-12 (Codex re-check of PR 111, F21): a round record's line counts by its kind, tree and the saved record's id
  // (trusted.mjs recordId); a line with no id, or another record's id, counts for nothing.
  const fullSeen = fullFits && (seenRecord(runs, { toolFile: 'pre-review.mjs', kind: 'pre-review', tree, record: full })
    || recordLinesOf(rounds.flatMap((x) => (Array.isArray(x?.record?.lines) ? x.record.lines : [])), 'pre-review', tree, full).some((line) => roundHolds(rounds, line, { runs, top: f.top }))
    || filteredRunSeen(runs, { top: f.top, at: fullRunTime(full, cacheFile()), launches }));
  // Review (task 1 PR, hole 2): a projects folder named by SANAD_PROJECTS_DIR is a session log the caller chose.
  const override = !Array.isArray(inj.runs) && process.env.SANAD_PROJECTS_DIR ? 'SANAD_PROJECTS_DIR is set, so the session log is one the caller chose: run ready without it' : '';
  // 2026-11-30 (light path C review): every passing receipt of this tree with a timeout the tool retired, a focused check's
  // too, so the PR text names each retired test, not only one in the suite's own receipt.
  const retired = tree ? seenReceipts(runs, f.session?.passing).filter((r) => r.retired && r.source && r.source.treeAfter === tree) : [];
  f.trustedFacts = { size, live, riskSignals: liveRisk, focused, seats, review, round, startSeen, since, receipt, full, fullFits, fullSeen, override, retired, roundUnseen };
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
  const reviewDone = f.git.clean && t.review.ok && t.size && t.seats.length > 0 && Array.isArray(f.session?.reviews) && Number.isFinite(t.since) && !t.round.missing.length && !otherWhy;
  // "go quick" (owner, light path A task 1): no review ran, so the list has no review and no notes item; the first line of
  // the output says the change was not reviewed.
  if (!f.quick) add('review', reviewDone, reviewDone ? `the review record holds an accepted REVIEW: PASS for HEAD, and each of the ${t.round.need} first-round seat(s) of a ${t.size} change (${t.seats.join(', ')}) has a finished run`
    : [!f.git.clean ? 'uncommitted or untracked work: no review record can be for this tree' : !t.review.ok ? t.review.why : '', seatsWhy, otherWhy].filter(Boolean).join('; '));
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
  const cover = f.suite.ciCover || { all: true, missing: [] };
  const ci = leftToCi(t.size, cover) ? f.suite.ciJob || SMALL_CI : '';
  const ciRefused = CI_SIZES.includes(t.size) && !ci ? ` (not left to CI: ${notByCi(cover)}; run the full suite here once)`
    : !ci && f.suite.ciJob ? ` (not left to CI: the size of the change cannot be judged now)` : '';
  // Review round 2 (H2): left to CI, "ready" asks for what the path ran instead: the focused tests' receipt on this tree,
  // as the gate does (a change with no test command, a text change, has none to ask for).
  const focusNeeded = Boolean(ci) && !t.receipt && sidesOfTask(f.task).length > 0;
  // 2026-12-07 (bench 10 problem 9): a receipt only a round record holds is named, with why it does not count yet.
  const roundWhy = t.roundUnseen ? ` (a round job's record holds a passing receipt of it on this tree, but ${t.roundUnseen})` : '';
  add('suite', t.receipt || (ci && (!focusNeeded || t.focused)), t.receipt ? `passed on this tree: \`${f.suite.mark}\` (from ${f.suite.from}; receipt ${t.receipt.runId}, ${t.receipt.fromRound ? 'run by a round job the session shows (its record)' : 'seen passing in the session'})`
    : ci && focusNeeded && !t.focused ? `left to CI: ${ci}, but the focused tests have no passing receipt on this tree seen in the session${roundWhy}: run a side's test command once through the evidence helper (${f.suite.focusedRun || `node ${q(`${GATE_DIR}/evidence.mjs`)} --spec <its spec>`})`
    : ci ? `left to CI: ${ci}${f.suite.ciJob ? ` (named in ${f.suite.ciFrom}; the change sized now is ${t.size})` : ` (the change sized now is ${t.size})`}${t.focused ? `; the focused tests passed on this tree (receipt ${t.focused.runId})` : ''}`
      : !f.git.tree ? 'uncommitted or untracked work: no receipt can be for this tree'
        : !f.suite.mark ? 'no suite command named: set it with git config sanad.suite "<the full suite command>" (or start --suite)'
          : `no passing receipt of \`${f.suite.mark}\` (from ${f.suite.from}) on this tree is seen in the session${roundWhy}: run it once on this tree, alone: node ${q(`${GATE_DIR}/evidence.mjs`)} --spec <its spec>${ciRefused}`);
  // The ticket lines and the places: a whole pre-review run that passed on this tree, with these list files, whose run the
  // session shows (it prints the record's line). The lines file must be there too (a notes file only ever adds a "no").
  // Review (task 1 PR): with no check lines the whole run checked none, so a code change also needs check.md.
  add('ticket lines', f.has.lines && (text || f.has.check) && t.fullSeen, !f.has.lines ? 'no lines file'
    : !text && !f.has.check ? 'no check lines (check.md is missing or blank), so the whole pre-review run checked none'
    : !t.full ? `no whole pre-review run has passed for this work tree: run ${preReviewCmd}`
      : !t.fullFits ? `the last whole pre-review run that passed was on other code, another base or other list files: run ${preReviewCmd}`
        : !t.fullSeen ? `the session does not show the pre-review run that wrote its record for this tree: run ${preReviewCmd} in this session (no record line in a call's output, no round job of this tree the session shows holds it, and no whole pre-review call ran when it was written)`
          : `a whole pre-review run passed on this tree with these lists (${text ? 'lines file kept' : light ? 'tests-only lane' : `${f.open.places} place(s) and ${f.open.siblings} second-look line(s) open`})`);
  add('one commit', f.git.ahead === 1 && f.git.clean, `${f.git.ahead} commit(s) on ${f.base}${f.git.clean ? '' : ', with uncommitted or untracked work'}`);
  // Review (task 1 PR, hole 2): under SANAD_PROJECTS_DIR the session log is the caller's choice: no item read from it is done.
  if (t.override) for (const i of items) if (['review', 'suite', 'ticket lines'].includes(i.id)) { i.done = false; i.why = `${t.override}; ${i.why}`; }
  const body = readText(path.join(f.notesDir || '.', 'pr-body.md'));
  let bodyWhy = 'no pr-body.md in the notes folder', bodyOk = false;
  if (body) {
    const { check, placeholders, evidenceProblems, missingOneJob } = await import('./check-pr-body.mjs');
    const { keptWords } = await import('./one-job.mjs');
    const ev = evidenceProblems(body, f, evidenceBlock(f));
    // The kept-as-one-job line was checked only by the removed step: it is checked here now (review note 1).
    const kept = f.top ? keptWords(f.top) : '';
    const bad = [...(missingOneJob(body, kept) ? [`no "One job: <why this is one PR>" line, and the user kept this change as one PR ("${kept}")`] : []),
      ...check(body).map((x) => `parked line ${x.line}`), ...placeholders(body, { blockChecked: !ev.length }).map((x) => `placeholder on line ${x.line}`), ...ev];
    // 2026-12-12 (owner, PR 3 item 7, R1): the PR text is checked here only (the check-pr-body step is gone), so this item
    // names every problem, never the first four.
    bodyOk = !bad.length; bodyWhy = bad.length ? `${bad.length} problem(s): ${bad.join('; ')}` : 'clean, the evidence block is for this tree';
  }
  add('PR text', bodyOk, bodyWhy);
  return items;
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
    return `PR TEXT: wrote ${shown} — fill the line in <…> with your words; the evidence block is in it`;
  }
  const rows = text.split(/\r?\n/);
  const from = rows.findIndex((l) => /^<!-- sanad-evidence tree=[0-9a-f]* -->$/.test(l.trimEnd()));
  const to = from < 0 ? -1 : rows.findIndex((l, i) => i > from && l.trimEnd() === EVIDENCE_CLOSE);
  if (from < 0 || to < 0) return `PR TEXT: ${shown} has your text and no evidence block: paste the block above into it`;
  fs.writeFileSync(file, [...rows.slice(0, from), ...block, ...rows.slice(to + 1)].join(text.includes('\r\n') ? '\r\n' : '\n'));
  return `PR TEXT: the evidence block in ${shown} is now the block above; your other lines are kept`;
}

/** The evidence block of the PR text: every line from a record, between two lines that name the tree. */
// The suite line of the evidence block (review, task 1 PR): only what the trusted reading shows (trustedFacts, which
// ready and pr-body read first); a receipt file in the notes folder alone never makes it "passed".
function suiteText(f) {
  const t = f.trustedFacts;
  const cover = f.suite.ciCover || { all: true, missing: [] };   // as readyItems reads it, so the two always agree
  if (t && !t.override && t.receipt) {
    // 2026-11-30 (light path C, task 2): a timeout the tool retired (evidence.mjs retireTimeouts) is named in the report.
    // Review (2026-11-30): a focused check's retired timeout on this tree is named too (t.retired: every such receipt seen).
    const all = [t.receipt, ...(Array.isArray(t.retired) ? t.retired : [])].map((x) => x && x.retired).filter(Boolean);
    const files = [...new Set(all.flatMap((r) => (Array.isArray(r.files) ? r.files : [])).filter((x) => typeof x === 'string' && x))].join(', ');
    const retiredText = files ? ` (retired by the tool: ${files} timed out in the full run and passed when run again alone)` : '';
    // 2026-12-08 (owner, last fix part 2, C6): a change whose suite CI does not run says so, never "left to CI".
    // 2026-12-12 (owner, PR 2 item 2): the same rule as ready (leftToCi), for every size.
    if (CI_SIZES.includes(t.size) && !leftToCi(t.size, cover)) return `full suite: run once here (receipt ${t.receipt.runId})${retiredText} — ${notByCi(cover)}`;
    return `passed on this tree${retiredText}`;
  }
  if (t && !t.override && CI_SIZES.includes(t.size) && !leftToCi(t.size, cover)) return `NOT RUN on this tree — ${notByCi(cover)}, so the full suite runs here once`;
  if (t && !t.override && leftToCi(t.size, cover)) return `left to CI: ${f.suite.ciJob || SMALL_CI}`;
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
  out.push(`suite: ${f.suite.ci ? `left to CI: ${f.suite.ci}` : f.suite.receipt ? 'passed on this tree' : 'no passing receipt for this tree'}`);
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

export const USAGE = 'Usage: sanad.mjs start --repo <repo> --notes <dir> [--base <ref>] [--engine claude|codex] [--ticket <file>] [--suite <words>] [--suite-ci <job>] [--receipts <dir>] [--names <a,b> [--data <owner.field>]] [--side <name> [--cwd <dir>] [--server] [--fix-files <a,b>] -- <test command>]\n       sanad.mjs round|end [--repo <repo>] [--notes <dir>]\n       sanad.mjs next|status|ready|owed|pr-body [--repo <repo>] [--notes <dir>] [--last] [--out <file>]\n       sanad.mjs self-read [--repo <repo>] [--notes <dir>] --found <what you found and fixed, or none>\n       sanad.mjs size [--repo <repo>] [--notes <dir>] --files <planned files> [--names <names>] [--up <size> --fact "<the fact the size check missed>" | --down <size> --words "<the owner\'s words>" [--transcript <session log>]]\n       sanad.mjs quick [--repo <repo>] [--notes <dir>] --words "<the owner\'s words at the plan stop>"\n       sanad.mjs remote [--repo <repo>] [--notes <dir>] --words "<the owner\'s words that ask for the second PC>"\n       sanad.mjs clean [--task] [--repo <repo>] [--keep <worktree>]';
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
function saveSize(f, o, print) {
  if (!f.notesDir) { print('SANAD: no task for this work tree — run start first'); return 3; }
  if (typeof sizeTool?.sizeTask !== 'function') { print('SIZE: not saved — size-check.mjs could not be loaded'); return 3; }
  const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
  const files = list(o.files), names = list(o.names);
  if (!files.length) { print('SIZE: not saved — give --files <the planned files, comma-separated>: the size check sizes the plan before code'); return 2; }
  if (o.up && o.down) { print('SIZE: not saved — give --up or --down, not both'); return 2; }
  const r = sizeTool.sizeTask({ repo: f.top, files, names: names.length ? names : null });
  const tool = r.size, at = SIZE_ORDER.indexOf(tool);
  let saved = tool, up = null, down = null;
  if (o.up) {
    const fact = String(o.fact || '').replace(/\s+/g, ' ').trim();
    if (SIZE_ORDER.indexOf(o.up) <= at) { print(`SIZE: not saved — --up needs a size above the size check's ${tool} (${SIZE_ORDER.slice(at + 1).join(', ') || 'none'})`); return 2; }
    if (fact.length < MIN_FACT) { print(`SIZE: not saved — --up needs --fact "<the fact the size check missed>" (at least ${MIN_FACT} characters), in one line the owner sees`); return 2; }
    saved = o.up; up = { to: o.up, fact };
  }
  if (o.down) {
    const words = String(o.words || '').replace(/\s+/g, ' ').trim();
    if (SIZE_ORDER.indexOf(o.down) < 0 || SIZE_ORDER.indexOf(o.down) >= at) { print(`SIZE: not saved — --down needs a size below the size check's ${tool} (${SIZE_ORDER.slice(0, Math.max(0, at)).join(', ') || 'none'})`); return 2; }
    if (!words) { print('SIZE: not saved — sizing down needs the owner\'s words: --words "<the owner\'s words>"'); return 2; }
    // Review F8 (2026-12-12): short words count only as the owner's whole newest message in this repository's session.
    const why = notesTool && typeof notesTool.shortWordsRefusal === 'function' ? notesTool.shortWordsRefusal(words, { repo: f.top, notes: f.notesDir, transcript: o.transcript })
      : words.length < 8 ? 'short words cannot be checked: notes.mjs could not be loaded' : '';
    if (why) { print(`SIZE: not saved — ${why}`); return 2; }
    saved = o.down; down = { to: o.down, words };
  }
  fs.writeFileSync(path.join(f.notesDir, 'size.txt'), saved + '\n');
  fs.writeFileSync(path.join(f.notesDir, SIZE_RECORD), JSON.stringify({ tool, saved, mode: r.mode, ...(up ? { up } : {}), ...(down ? { down } : {}), files, names, at: new Date().toISOString() }, null, 2) + '\n');
  if (typeof sizeTool.format === 'function') print(sizeTool.format(r));
  print(up ? `SIZE UP: ${tool} → ${saved} — the fact the size check missed: ${up.fact}`
    : down ? `SIZE DOWN: ${tool} → ${saved} — the owner's words: "${down.words}"`
      : `SIZE SAVED: ${saved} — the size check's own answer; the printed steps carry it`);
  // 2026-12-09 (owner, sanad.quickUpTo): the plan's first line, and the quick lane the setting takes by itself. The owner's
  // own "go quick" words are never replaced; a quick lane the setting took ends when the task no longer fits it.
  const upTo = quickUpToOf(f.top);
  const adv = laneAdvice({ size: saved, risk: riskOf(r), up, upTo });
  const quickFile = path.join(f.notesDir, QUICK_RECORD), had = readJson(quickFile);
  const ownWords = had && had.by !== 'setting' && String(had.words || '').trim();
  if (adv.auto && !ownWords) fs.writeFileSync(quickFile, JSON.stringify({ words: `sanad.quickUpTo = ${upTo.value}`, by: 'setting', size: saved, at: new Date().toISOString() }, null, 2) + '\n');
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
function saveQuick(f, o, print) {
  if (!f.notesDir) { print('SANAD: no task for this work tree — run start first'); return 3; }
  const words = String(o.words || '').replace(/\s+/g, ' ').trim();
  // Review of light path A (2026-12-01, hole 7): "No quick pass, keep both reviews" was saved as a go quick. Only words
  // that say "go quick" and hold no "no" or "not" are a go quick; anything else keeps the review.
  if (!isGoQuick(words)) { print('QUICK: not saved — --words needs the owner\'s own words at the plan stop that say "go quick", with no "no" or "not" in them; anything else keeps the review'); return 2; }
  fs.writeFileSync(path.join(f.notesDir, QUICK_RECORD), JSON.stringify({ words, at: new Date().toISOString() }, null, 2) + '\n');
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

function start(o) {
  if (!o.notes) throw new Error('start needs --notes <dir>');
  const top = git(o.repo, ['rev-parse', '--show-toplevel']);
  if (!top) throw new Error('--repo is not a git repository: ' + o.repo);
  const notes = path.resolve(o.notes);
  fs.mkdirSync(notes, { recursive: true });
  const file = path.join(notes, 'task.json');
  const old = readJson(file) || {};
  const task = { version: 1, ...old, repo: top, top: canonical(top), sides: Array.isArray(old.sides) ? old.sides : [], base: o.base || old.base || '', branch: git(top, ['rev-parse', '--abbrev-ref', 'HEAD']) || '', startedAt: old.startedAt || new Date().toISOString() };
  for (const [key, from] of [['engine', 'engine'], ['ticket', 'ticket'], ['suite', 'suite'], ['suiteCi', 'suiteCi'], ['receipts', 'receipts']]) if (o[from]) task[key] = key === 'ticket' || key === 'receipts' ? path.resolve(o[from]) : o[from];
  // 2026-11-29 (owner, task 1): the engine comes from the owner's setting; it is asked only when none is set.
  const setting = engineSetting(top);
  if (!task.engine && setting.engine) task.engine = setting.engine;
  // 2026-12-12 (owner, PR 3 item 1, D3): with no Codex on this machine (models.mjs codexHere: `codex` on PATH and its home
  // folder) and no sanad.engine, the engine is Claude and nobody is asked: the other seat is the second reviewer (D2).
  const noCodex = !task.engine && !setting.engine && !setting.bad && !codexHere(process.env);
  if (noCodex) task.engine = 'claude';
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
  }
  // 2026-11-30 (owner, part D task 2): every task starts from the project record (project.mjs learn, once per
  // repository); its lines are printed below. Review (2026-11-30, both reviewers): the record's sides are printed as
  // ready start lines, never copied into the task: a page-only fix needs no server proof, and a side's proof runs the
  // changed test files, not the whole suite.
  const project = readProject(top);
  if (notesDir?.writeTask) { const { top: _top, version: _version, ...mine } = task; notesDir.writeTask(notes, mine); }
  else {
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(task, null, 2));
    fs.renameSync(temp, file);
  }
  if (task.engine && !fs.existsSync(path.join(notes, 'engine.txt'))) fs.writeFileSync(path.join(notes, 'engine.txt'), task.engine + '\n');
  setTaskDir(top, notes);
  // 2026-12-12 (Codex review PR 111 F2): the family that writes this task's code is saved now (models.mjs taskWriter,
  // <notes>/writer.json), before the background probe printed below can change the account's list: the second reviewer
  // is then chosen against the real writer for the whole task. The first save wins; one that cannot be written is tried
  // again when the plan names the second reviewer (review-brief.mjs otherSeat).
  try { taskWriter(notes); } catch { /* secondReviewer saves it at the plan */ }
  if (!old.startedAt) {
    const timer = requestStart(new Date(), { repo: top, unlessFresh: true });
    // 2026-11-30 (light path A task 3, review): the timer folder is kept with the task, so a later session still finds it.
    if (timer && timer.dir && !fs.existsSync(path.join(notes, TIMER_FILE))) fs.writeFileSync(path.join(notes, TIMER_FILE), timer.dir + '\n');
  }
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
  // 2026-12-09 (owner): "Say in one line at the start of a task or install which mode is in use" (cores.mjs).
  // 2026-12-11 (owner, PR 1 item 3): two PCs only when the owner asked for the second PC in this task; a saved host alone
  // is said, and the task runs on this PC.
  let pc = { on: false, host: '' };
  try { pc = secondPcOf(top, notes); } catch { /* no second PC */ }
  const mode = pc.on ? modeLine(coreLimit({ cwd: top, host: pc.host }))
    : pc.host ? `MODE: one PC — ${pc.host} is saved; the owner did not ask for it in this task` : modeLine(coreLimit({ cwd: top }));
  return [`START: task notes ${shown} for ${top} (base ${task.base || 'the integration branch'})`, engineLine, ...(probe ? [probe] : []), mode,
    `FILES in ${shown}: ticket-text.md (the ticket's words you save) · ticket.md (made by lines.mjs) · lines.md · check.md · places.md · siblings-report.md · siblings.md · breaks.json (one file, all sides) · proof logs: ${logs} (one per side) — use these names, the later steps read them`,
    ...projectLines(project, GATE_DIR, { notes })];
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

export async function main(argv, print = (line) => process.stdout.write(line + '\n'), { sessionNotes, trust, notesTools } = {}) {
  // 2026-12-07 (speed part 1, the end command): notes.mjs verdict --gate runs ready through this main while notes.mjs is
  // still the entry module; importing it again here waited for itself and the process ended with exit 13. It hands its
  // own functions in instead.
  if (notesTools) { notesTool ||= notesTools.notes || null; noteCheck ||= notesTools.noteCheck || null; }
  // 2026-12-08 (owner, install-scope part 5): a merged task cleans up after itself; worktree-clean.mjs reads its own options.
  if (argv[0] === 'clean') return (await import('./worktree-clean.mjs')).main(argv.slice(1), print);
  let o;
  try { o = parse(argv); } catch (error) { process.stderr.write(`SANAD: ${error.message}\n${USAGE}\n`); return 2; }
  if (!['start', 'next', 'status', 'ready', 'owed', 'pr-body', 'self-read', 'size', 'quick', 'remote', 'round', 'end'].includes(o.cmd)) { process.stderr.write(USAGE + '\n'); return 2; }
  if (o.cmd === 'remote') return saveRemote(o, print);
  // 2026-12-07 (owner, speed part 1): the three commands that run the printed steps themselves (run-steps.mjs).
  if (o.cmd === 'round') return roundWithRecord(o, print);
  if (o.cmd === 'end') return (await import('./run-steps.mjs')).runCommand(o.cmd, { repo: o.repo, notes: o.notes, sanad: SELF }, print);
  try {
    if (o.cmd === 'start' && o.names) {
      for (const l of start(o)) print(l);
      return (await import('./run-steps.mjs')).runCommand('start', { repo: o.repo, notes: o.notes, names: o.names, data: o.data, sanad: SELF }, print);
    }
    if (o.cmd === 'start') { for (const l of [...start(o), ...nextLines(readFacts({ repo: o.repo, notes: path.resolve(o.notes) }))]) print(l); return 0; }
    const ask = { repo: path.resolve(o.repo), notes: o.notes ? path.resolve(o.notes) : '', last: Boolean(o.last), deep: o.cmd !== 'next', ...(sessionNotes ? { sessionNotes } : {}), ...(trust ? { trust } : {}) };
    if (ask.deep && !sessionNotes) await loadNotesTools();
    let f = readFacts(ask);
    // After the first review the notes decide the step: read them, with the scanner's reader.
    if (!ask.deep && !sessionNotes && f.pins.length) { await loadNotesTools(); f = readFacts(ask); }
    if (o.cmd === 'next') { fillSpecs(f); for (const l of nextLines(f)) print(l); return 0; }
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
    await trustedFacts(f);   // the evidence block's suite line comes from the trusted reading (review, task 1 PR)
    const block = evidenceBlock(f);
    if (f.quick) print(quickLine(f));
    if (o.out) fs.writeFileSync(path.resolve(o.out), block.join('\n') + '\n');
    for (const l of block) print(l);
    if (o.cmd === 'pr-body') print(`(${timeLine(f)})`);
    if (o.cmd === 'pr-body' && !o.out && f.notesDir) print(writePrBody(path.join(f.notesDir, 'pr-body.md'), block));
    if (o.cmd === 'pr-body' && f.notesDir) { const t = timerReport(f.notesDir).split('\n').pop(); if (t && !/no marks/.test(t)) print(`(timer, for the task-metrics line: ${t.trim()})`); }
    return 0;
  } catch (error) {
    // A broken record never stops the author: say it, and print nothing as done.
    print(`SANAD: could not read the task (${String(error && error.message || error).split(/\r?\n/)[0]}). Nothing is shown as done.`);
    return 3;
  }
}

export { pathFor };

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
