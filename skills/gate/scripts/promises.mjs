#!/usr/bin/env node
// promises.mjs — what the change promises, the paths a hidden value travels, and the promise breaker's report.
//
// 2026-12-15 (owner, 1.5.0 item 48): "On a real task the change promised 'the password never appears in a log, a response
// or an error report'. Sanad closed every leak it saw, tested one failed email send, and passed. An outside reviewer then
// found the password in the final error text after the retries run out. Two causes: the last failure of a retried job was
// never tried, and the secret still travelled in the job's data, so any new place that prints that data leaks it. Rule,
// general for every task:
//  - The plan states the change's promises as plain lines ('X never appears in Y', 'only Z may do W'). Each promise gets
//    at least one test.
//  - For a promise about a value that must stay hidden or a rule that must always hold, the plan lists every path the value
//    or the request travels: memory, queue or job data, logs, error reports, responses, and each failure path to its end
//    (first failure, each retry, retries run out, timeout, crash). A path with no test is named 'not tested' at the plan
//    stop. The preferred design is the one where the value does not travel at all.
//  - One reviewer gets only the final code and the list of promises, not the notes, not the list of fixes, not the other
//    reviews, and has one job: break a promise. It runs beside the other reviewers. A broken promise blocks 'ready'."
//
// The planner writes <notes>/promises.md, plain lines only (simple and safe: the tool reads the marks, never the meaning):
//   # What this change promises
//   - <promise in plain words> | test: <the test that proves it>
//   - [hidden] <a value that must stay hidden> | test: <the test>
//   - [always] <a rule that must always hold> | test: <the test>
//     - path: <where it travels> | test: <the test of that path>
//     - path: <where it travels> | not tested
//     - path: <where it travels> | does not travel: <why the value never reaches it>
// Promises are numbered P1, P2… in order. Each promise has one ` | test: ` with at least MIN_WORDS characters. Under a
// [hidden] or [always] promise, the indented `- path:` lines name where the value or the request travels; every name of
// PATHS must be there once (more names may follow). A path line is marked `test: <…>`, `not tested`, or
// `does not travel: <why>`. A `not tested` path is never a refusal: it is named, for the plan stop's NOT CHECKED section.
//
// The promise breaker reads <notes>/promise-breaker-brief.md (written by `brief`: the final commit's whole change and
// promises.md, nothing else) and writes <notes>/promise-breaker.md:
//   PROMISES TREE: <the tree id the brief names>
//   PROMISE BROKEN: P<n> | <file:line> | <how, in one sentence>      (one line per break), or
//   PROMISES: none broken
// `run` writes the brief, runs the breaker itself and writes <notes>/promise-breaker-receipt.json (tree, promises hash,
// time, exit, result); `brief` writes the brief only.
// `ready` (sanad.mjs) holds the review item while promises.md holds a promise and that receipt is missing, is for another
// tree or other promises, or is not "held" (a break the owner accepted in his own words, for this very code, holds no more:
// open-points.mjs answer). The report text alone never counts. The push guard is not touched.
//
//   node promises.mjs check --notes <dir> [--plan]
//       Exit 0 when promises.md reads plainly (paths not tested are named, never refused); 1: refused, each reason on its
//       own line. 2: usage error.
//   node promises.mjs brief|run --notes <dir> --repo <repo> --base <ref> [--engine claude|codex]
//       brief: writes the promise breaker's brief for the committed HEAD. run: the brief, then the breaker and its receipt;
//       exit 0 held, 1 broken. Both exit 1 when refused (no promise, a promises.md that does not read plainly, or
//       uncommitted work). 2: usage error.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { secondReviewer, codexHere } from './models.mjs';
import { bashEnv, gitBash } from './git-bash.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `promises.mjs — what the change promises, the paths a hidden value travels, and the promise breaker's report.
Usage: node promises.mjs check --notes <dir> [--plan]   promises.md reads plainly (paths not tested are named)
       node promises.mjs brief|run --notes <dir> --repo <repo> --base <ref> [--engine claude|codex]
            brief: the promise breaker's brief for the committed HEAD. run: the brief, then the breaker and its receipt.
Exit 0: plain / held. 1: refused (each reason on its own line), or broken. 2: usage error.
Example: node {script} check --notes /work/notes/shop-142 --plan`);

export const PROMISES_FILE = 'promises.md';
export const BRIEF_FILE = 'promise-breaker-brief.md';
export const REPORT_FILE = 'promise-breaker.md';
export const HEADING = '# What this change promises';
export const MIN_WORDS = 8;
// Every path a [hidden] or [always] promise names, in the owner's words, in his order.
export const PATHS = Object.freeze(['memory', 'queue or job data', 'logs', 'error reports', 'responses', 'first failure', 'each retry', 'retries run out', 'timeout', 'crash']);
export const KINDS = Object.freeze({ '[hidden]': 'hidden', '[always]': 'always' });
export const PREFERRED = 'the preferred design is the one where the hidden value does not travel at all';
const PATH_MARK = /^(?:test: (.+)|(not tested)|does not travel: (.+))$/;
const here = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = path.resolve(here, '..', '..', '..').replace(/\\/g, '/');

/**
 * promises.md as written: { exists, promises: [{ n, kind, what, test, paths: [{ name, mark, on }] }], errors, untested }.
 * `kind`: 'plain', 'hidden' or 'always'. `untested`: [{ n, name }] for each `not tested` path. Nothing is guessed.
 */
// 2026-12-16 (Codex recheck PR 113, family 22, round 2): `text` is the file as one caller read it once (plan-stop.mjs), so
// its checks and its plan use that same read; null: it could not be read. Not given: the file is read here.
export function readPromises(notesDir, { text: given } = {}) {
  const file = path.join(notesDir, PROMISES_FILE);
  let text = given;
  try { if (text === undefined) text = fs.readFileSync(file, 'utf8'); if (typeof text !== 'string') throw new Error('not read'); } catch { return { exists: false, promises: [], errors: [`the plan states no promises: write ${file.replace(/\\/g, '/')} (first line "${HEADING}", then one "- <promise> | test: <the test>" line per promise)`], untested: [] }; }
  const rows = text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trimEnd());
  const errors = [], promises = [];
  // 2026-12-21 (owner, 1.6.5 item 13): "a tool that refuses names every problem of that run in one answer, each with the
  // exact line or value it wants". The heading refusal quotes the line that stands there; a first line that is a promise
  // (no heading at all) is read as a promise too, so its own problems show in this same answer, not after the next fix.
  const first = rows.findIndex((l) => l.trim() !== '');
  const headed = first >= 0 && rows[first] === HEADING;
  if (!headed) errors.push(`its first line must be "${HEADING}" (${first < 0 ? 'the file is empty' : `line ${first + 1} is "${rows[first].slice(0, 80)}"`})`);
  const skip = headed || (first >= 0 && rows[first].trim().startsWith('#')) ? first : -1;
  rows.forEach((raw, i) => {
    if (i === skip || raw.trim() === '') return;
    if (raw.startsWith('  - path: ')) {
      const owner = promises[promises.length - 1];
      if (!owner || owner.kind === 'plain') { errors.push(`line ${i + 1} is a path line with no [hidden] or [always] promise above it`); return; }
      const parts = raw.slice('  - path: '.length).split(' | ');
      const name = (parts[0] || '').trim();
      const m = parts.length === 2 ? PATH_MARK.exec(parts[1].trim()) : null;
      if (!name || !m) { errors.push(`P${owner.n}: line ${i + 1} must be "  - path: <where> | test: <the test>", "| not tested" or "| does not travel: <why>"`); return; }
      const on = (m[1] || m[3] || '').trim();
      const mark = m[1] ? 'test' : m[2] ? 'not tested' : 'does not travel';
      if (mark !== 'not tested' && on.length < MIN_WORDS) { errors.push(`P${owner.n} path "${name}": "${mark}" needs ${mark === 'test' ? 'the test' : 'why the value never reaches it'} (at least ${MIN_WORDS} characters; it has ${on.length})`); return; }
      if (owner.paths.some((x) => x.name === name)) { errors.push(`P${owner.n} names the path "${name}" twice`); return; }
      owner.paths.push({ name, mark, on });
      return;
    }
    if (!raw.startsWith('- ')) { errors.push(`line ${i + 1} is not a "- " promise line or an indented "  - path: " line: ${raw.slice(0, 80)}`); return; }
    const n = promises.length + 1;
    const parts = raw.slice(2).split(' | ');
    // 2026-12-21 (Codex review of 1.6.5, C8): the promise side and the test side are read apart, so a wrong test label no
    // longer hides the promise's own problems (its length, a [hidden] or [always] promise's missing paths): a side that
    // cannot be read plainly is refused and only its own checks are skipped; a known mark keeps its kind either way.
    const testOk = parts.length === 2 && parts[1].trim().startsWith('test: ');
    if (!testOk) errors.push(`P${n} needs one " | test: <the test that proves it>" after the promise (line ${i + 1}: ${parts.length === 1 ? 'it has no " | "' : parts.length > 2 ? `it has ${parts.length - 1} " | "` : `after its " | " comes "${parts[1].trim().slice(0, 20)}", not "test: "`}): ${raw.slice(2, 82)}`);
    let what = parts[0].trim(), kind = 'plain', whatOk = true;
    // 2026-12-16 (Codex review PR 113, family 33): a text that starts with "[" is read only when it starts with one known
    // mark exactly as written and one space, then words. Any other bracket start (a tab, another case, an unknown mark, no
    // space, two marks) is refused as not plain, never read as a plain promise.
    if (what.startsWith('[')) {
      const mark = Object.keys(KINDS).find((m) => what.startsWith(m + ' ') && /^\S/.test(what.slice(m.length + 1)) && !what.slice(m.length + 1).startsWith('['));
      if (!mark) { errors.push(`P${n} starts with "[" but not with one mark exactly as written and one space ("[hidden] " or "[always] "): ${what.slice(0, 80)}`); whatOk = false; }
      else { kind = KINDS[mark]; what = what.slice(mark.length + 1); }
    }
    // Under a wrong label ("tests: foo") the words after the label are counted, so a test too short is named now too.
    const test = parts.length === 2 ? parts[1].trim().replace(testOk ? /^test: / : /^[A-Za-z]+:\s*/, '').trim() : '';
    // The promise's length is not read when the line has several " | ": where the promise ends is not certain.
    if (whatOk && parts.length <= 2 && what.length < MIN_WORDS) errors.push(`P${n} does not say what the change promises (at least ${MIN_WORDS} characters; it has ${what.length})`);
    if (parts.length === 2 && test.length < MIN_WORDS) errors.push(`P${n} needs the test that proves it (at least ${MIN_WORDS} characters; it has ${test.length})`);
    promises.push({ n, kind, what: whatOk ? what : '', test: testOk ? test : '', paths: [] });
  });
  for (const pr of promises) {
    if (pr.kind === 'plain') continue;
    const missing = PATHS.filter((name) => !pr.paths.some((x) => x.name === name));
    if (missing.length) errors.push(`P${pr.n} [${pr.kind}] has no path line for: ${missing.join(', ')} (each one "  - path: <name> | test: …", "| not tested" or "| does not travel: …")`);
  }
  if (!errors.length && !promises.length) errors.push('the file has no promise: write one "- <promise> | test: <the test>" line for each thing the change promises');
  const untested = promises.flatMap((pr) => pr.paths.filter((x) => x.mark === 'not tested').map((x) => ({ n: pr.n, name: x.name })));
  return { exists: true, promises, errors, untested };
}

/** The state `sanad.mjs next` reads: ok when promises.md reads plainly. */
export function promisesState(notesDir) {
  const r = readPromises(notesDir);
  return { ...r, ok: r.errors.length === 0 };
}

const promiseText = (pr) => `P${pr.n}${pr.kind === 'plain' ? '' : ` [${pr.kind}]`} ${pr.what} | test: ${pr.test}`;
const pathText = (x) => `path: ${x.name} | ${x.mark === 'test' ? `test: ${x.on}` : x.mark === 'not tested' ? 'not tested' : `does not travel: ${x.on}`}`;

/** The printed lines of `check`, and whether it passes. */
export function checkLines(notesDir, { plan = false, text } = {}) {
  const r = readPromises(notesDir, { text });
  const out = [];
  if (r.errors.length) {
    out.push(`PROMISES: refused — ${r.errors.length} problem${r.errors.length === 1 ? '' : 's'}; no code until the promises read plainly`);
    for (const e of r.errors) out.push(`PROMISES PROBLEM: ${e}`);
    return { ok: false, out };
  }
  const guarded = r.promises.filter((pr) => pr.kind !== 'plain');
  const paths = guarded.flatMap((pr) => pr.paths);
  out.push(`PROMISES: ${r.promises.length} promise${r.promises.length === 1 ? '' : 's'}, each with its test; ${guarded.length} must stay hidden or always hold${guarded.length ? `, with ${paths.length} path(s): ${paths.filter((x) => x.mark === 'test').length} tested, ${r.untested.length} not tested, ${paths.filter((x) => x.mark === 'does not travel').length} the value does not travel` : ''}`);
  for (const pr of r.promises) { out.push(`  ${promiseText(pr)}`); for (const x of pr.paths) out.push(`    ${pathText(x)}`); }
  for (const u of r.untested) out.push(`PROMISE PATH NOT TESTED: P${u.n} ${u.name}${plan ? ' — the plan stop names it under NOT CHECKED; add its test, or the owner accepts it' : ''}`);
  if (guarded.length) out.push(`PROMISES: ${PREFERRED}`);
  return { ok: true, out };
}

/** The one line the plan stop adds under NOT CHECKED, plain words only ('' when every path has a test or no path). */
export function notCheckedLine(notesDir, { text } = {}) {
  const r = readPromises(notesDir, { text });
  if (r.errors.length || !r.untested.length) return '';
  const known = [...new Set(r.untested.map((u) => u.name).filter((name) => PATHS.includes(name)))];
  const other = r.untested.filter((u) => !PATHS.includes(u.name)).length;
  return `promise paths with no test: ${[...known, ...(other ? [`${other} more in the full plan`] : [])].join(', ')}`;
}

// ---- The promise breaker ----

export const BREAKER_ROLE = 'You are the PROMISE BREAKER, a fresh reviewer. You get only the final code and the change\'s promises: not the notes, not the list of fixes, not the other reviews. You have one job: break a promise. For each promise, follow every path the value or the request travels in this code: memory, queue or job data, logs, error reports, responses, and each failure path to its end (first failure, each retry, retries run out, timeout, crash), and find one place where the promise does not hold. A path the promises list marks "not tested" or "does not travel" is a claim to check, never a reason to skip it. Read-only: no builds, no tests, no edits.';
// 2026-12-16 (Codex review PR 113, family 5): the report is bound to the tree AND to the promises it was given: its first
// line names both (the sha256 of promises.md as the brief read it), so a promise added later is never held by an old report.
export const REPORT_SHAPE = (tree, sha = '<sha256 of promises.md>') => ['Your final message is the report, these lines and nothing else:', '', '```', `PROMISES TREE: ${tree} ${sha}`, 'PROMISE BROKEN: P<n> | <file:line> | <how it breaks, in one sentence>', '```', '', 'The first line is the tree line above, copied exactly, once. Then one "PROMISE BROKEN" line for each break you found. When you found none, write exactly one line "PROMISES: none broken" after the tree line instead. Write no other line at all: a report of any other shape counts as broken.'];
/** The sha256 of promises.md's bytes as they are now ('' when it cannot be read). */
export function promisesHash(notesDir) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(notesDir, PROMISES_FILE))).digest('hex'); } catch { return ''; }
}
const fence = (text) => (String(text).includes('```') ? '~~~~' : '```');

/**
 * The promise breaker's brief: the role, the tree, the promises as written, and the whole change. Nothing else, but one
 * thing (2026-12-19, owner, 1.6.3 item 1): the breaks the owner accepted as known limits, so a new run after a fix does not
 * ask him about the same one again.
 */
export function buildBreakerBrief({ repo, tree, sha, range, promisesText, diff, failed = '', accepted = [] }) {
  return [BREAKER_ROLE, '', ...REPORT_SHAPE(tree, sha), '', `Repo: ${repo}. The final code is the commit with tree ${tree}; the change is \`git diff ${range}\`, shown whole below. Read any file of the repository you need to follow a path.`, '',
    '## The promises (verbatim, as the plan states them)', '', String(promisesText).trim(), '',
    ...(accepted.length ? ['## Known limits the owner accepted', '', 'Do not report these very breaks again. Any other way to break the same promise is a break.', '', ...accepted.map((l) => `- ${l.replace(/^PROMISE BROKEN: /, '')}`), ''] : []),
    '## The change', '',
    ...(String(diff).trim() ? [fence(diff) + 'diff', String(diff).replace(/\s+$/, ''), fence(diff)] : failed ? [`The diff could not be read here (${failed}): read it yourself with \`git diff ${range}\`.`] : ['- no change in git yet']), ''].join('\n');
}

const shq = (s) => String(s).replace(/[\\"$`]/g, '\\$&');
const PROMPT = (brief) => `You are the PROMISE BREAKER. Read and follow only the brief at ${brief}. Do not open any other file in that folder; read the repository's code as you need. Break a promise. Read-only: no builds, no tests, no edits. Your final message is the report in the shape the brief gives.`;
/**
 * The one launch command, run in the background beside the other reviewers; it writes <notes>/promise-breaker.md. The seat
 * is chosen as the other engine's seat is (review-brief.mjs otherSeat): Codex on a Codex task or when Codex is on this
 * machine; else the second reviewer's own agent (Sonnet; never Opus, never the family that wrote the code).
 * Returns the command, or a line that says why none can run.
 */
export function breakerLaunch({ repo, notes, engine = 'claude', env = process.env }) {
  const dir = String(notes).replace(/\\/g, '/');
  const brief = `${dir}/${BRIEF_FILE}`, report = `${dir}/${REPORT_FILE}`, log = `${dir}/promise-breaker.log`;
  if (engine === 'codex' || codexHere(env)) return `cd "${shq(repo)}" && codex exec -s read-only -c model_reasoning_effort="xhigh" -C "${shq(repo)}" -o "${shq(report)}" "${shq(PROMPT(brief))}" < /dev/null > "${shq(log)}" 2>&1`;
  const seat = secondReviewer({ env, notes });
  if (seat.blocker) return `PROMISE BREAKER BLOCKED: ${seat.blocker.replace(/^SECOND REVIEWER BLOCKED: /, '')}`;
  return `cd "${shq(repo)}" && claude -p --plugin-dir "${shq(PLUGIN)}" --agent ${seat.agent} --permission-mode plan "${shq(PROMPT(brief))}" < /dev/null > "${shq(report)}" 2> "${shq(log)}"`;
}

/** The launch.md block: the one command that writes the brief, runs the breaker and keeps its receipt ([] when no promise). */
export function launchBlock({ repo, notes, base, engine = 'claude' }) {
  const r = readPromises(notes);
  if (!r.promises.length) return [];
  const dir = String(notes).replace(/\\/g, '/');
  return [`## Promise breaker — Bash, run_in_background, beside the reviewers above`, '',
    'It gets only the final commit and the promises, and has one job: break a promise. A broken promise holds "ready". Run it again on every new commit after a fix: "ready" counts only the receipt this command writes, for the tree it read.', '',
    '```bash', `node "${shq(`${here.replace(/\\/g, '/')}/promises.mjs`)}" run --notes "${shq(dir)}" --repo "${shq(repo)}" --base "${shq(base || 'BASE')}" --engine ${engine === 'codex' ? 'codex' : 'claude'}`, '```', ''];
}

// 2026-12-16 (Codex recheck PR 113, family 5, round 3): a clean result counts only from the receipt this tool writes when
// it runs the breaker itself (tree, promises hash, time, exit, result). The report text alone, written by anyone, never counts.
export const RECEIPT_FILE = 'promise-breaker-receipt.json';
const runShell = (command) => spawnSync(gitBash().exe, ['-c', command], { env: bashEnv(), stdio: 'ignore', windowsHide: true }).status;
/** Writes the brief, runs the breaker's launch command, reads the fresh report, and writes the receipt. Returns the receipt. */
export function runBreaker({ notes, repo, base, engine = 'claude', env = process.env, run = gitRun, shell = runShell }) {
  const { tree, sha } = writeBreakerBrief({ notes, repo, base, run });
  const launch = breakerLaunch({ repo: repo.replace(/\\/g, '/'), notes, engine, env });
  if (launch.startsWith('PROMISE BREAKER BLOCKED')) throw new Error(launch);
  fs.rmSync(path.join(notes, REPORT_FILE), { force: true });
  // 2026-12-18: a breaker that could not start (no Git Bash) leaves a broken receipt, never an earlier pass, then says why.
  let exit = null, failed = null;
  try { exit = shell(launch); } catch (error) { failed = error; }
  const rep = exit === 0 ? readReport(notes, tree) : { state: 'broken', breaks: [] };
  const receipt = { tree, sha, at: new Date().toISOString(), exit, state: rep.state === 'held' ? 'held' : 'broken', exact: rep.state === 'broken' && rep.exact === true, breaks: rep.breaks };
  fs.writeFileSync(path.join(notes, RECEIPT_FILE), JSON.stringify(receipt, null, 2) + '\n');
  if (failed) throw failed;
  return receipt;
}

const gitRun = (repo, args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * Writes the brief for the committed HEAD. { file, tree } or throws with the reason. `run`: the git runner (tests hand in
 * their own). 2026-12-16 (Codex recheck PR 113, family 5, round 2): HEAD is read once as a commit id; the tree, the merge
 * base and the diff come from that id, and HEAD's tree is read again after the diff: a HEAD that moved refuses the brief.
 */
export function writeBreakerBrief({ notes, repo, base, run = gitRun }) {
  const git = run;
  // 2026-12-16 (Codex review PR 113, family 5; round 2: one read): the promises are read once, as bytes; that very text is
  // checked, and its sha256 goes into the tree line the breaker must copy, so its report holds only these promises.
  let raw;
  try { raw = fs.readFileSync(path.join(notes, PROMISES_FILE)); } catch { raw = null; }
  const r = readPromises(notes, { text: raw === null ? null : raw.toString('utf8') });
  // 1.6.5 item 13: every problem, in the one line the caller prints.
  if (r.errors.length) throw new Error(`promises.md does not read plainly: ${r.errors.join('; ')}`);
  if (git(repo, ['status', '--porcelain', '--untracked-files=all']).trim()) throw new Error('the work tree has uncommitted or untracked work: the promise breaker reads the final commit only, so commit first');
  const id = git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).trim();
  if (!/^[0-9a-f]{40,64}$/.test(id)) throw new Error('there is no commit to read');
  const tree = git(repo, ['rev-parse', '--verify', '--quiet', `${id}^{tree}`]).trim();
  const from = git(repo, ['merge-base', base, id]).trim();
  let diff = '', failed = '';
  try { diff = git(repo, ['diff', from, id]); } catch (e) { failed = String(e.code || e.message || e).split(/\r?\n/)[0]; }
  let after = '';
  try { after = git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{tree}']).trim(); } catch { after = ''; }
  if (after !== tree) throw new Error(`HEAD moved while the brief was made (its tree was ${tree.slice(0, 10)}, now ${after ? after.slice(0, 10) : 'not read'}): run brief again`);
  const file = path.join(notes, BRIEF_FILE);
  const sha = crypto.createHash('sha256').update(raw).digest('hex');
  fs.writeFileSync(file, buildBreakerBrief({ repo, tree, sha, range: `${from} ${id}`, promisesText: raw.toString('utf8').replace(/^﻿/, ''), diff, failed, accepted: [...new Set(acceptedBreaks(notes).map((d) => d.point.text.replace(/\s+/g, ' ')))] }));
  return { file, tree, sha };
}

/**
 * The breaker's report: { state, breaks, tree, exact }. state: 'none' (no report), 'other tree', 'other promises' (the
 * report read another promises.md), 'broken' or 'held'.
 * 2026-12-16 (Codex recheck PR 113, family 5, round 2): the report is a reviewer's text, not a record Sanad writes, so its
 * meaning is never read. Held only for the exact whole shape: line 1 "PROMISES TREE: <tree> <sha256 of promises.md>",
 * line 2 "PROMISES: none broken", nothing else (a line that is only a code fence mark aside). Broken for every other text:
 * a line that holds "PROMISE BROKEN" anywhere, whatever is around it (also beside "none broken"), and any other shape
 * (`exact` false: prose, a bullet, no verdict, two verdicts, no tree line, an empty file). The tree and the promises are
 * compared only for the two exact shapes (the clean one, and the tree line followed by plain break lines only).
 */
export function readReport(notesDir, tree) {
  let text;
  try { text = fs.readFileSync(path.join(notesDir, REPORT_FILE), 'utf8'); } catch { return { state: 'none', breaks: [], tree: '', exact: false }; }
  const rows = text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^(?:```|~~~~?)$/.test(l));
  const head = /^PROMISES TREE: ([0-9a-f]{40,64}) ([0-9a-f]{64})$/.exec(rows[0] || '');
  const breaks = rows.filter((l) => /PROMISE BROKEN/i.test(l));
  const plainBreaks = Boolean(head) && rows.length > 1 && rows.slice(1).every((l) => /^PROMISE BROKEN: P\d+ \| \S.* \| \S.*$/.test(l));
  const clean = Boolean(head) && rows.length === 2 && rows[1] === 'PROMISES: none broken';
  if (!clean && !plainBreaks) return { state: 'broken', breaks, tree: head ? head[1] : '', exact: false };
  if (tree && head[1] !== tree) return { state: 'other tree', breaks, tree: head[1], exact: true };
  if (head[2] !== promisesHash(notesDir)) return { state: 'other promises', breaks, tree: head[1], exact: true };
  if (plainBreaks) return { state: 'broken', breaks, tree: head[1], exact: true };
  return { state: 'held', breaks, tree: head[1], exact: true };
}

/**
 * Why "ready" waits for the promise breaker ('' when it does not: the report holds every promise, or no code yet and no
 * promise). 2026-12-16 (Codex review PR 113, family 5): once code exists (`code`), a missing, empty or unreadable
 * promises.md, or one that does not read plainly, holds "ready" too; it is never read as "no promise".
 */
export function breakerWhy(notesDir, tree, { repo = '', base = '', code = false } = {}) {
  if (!notesDir) return code ? 'no notes folder, so the change\'s promises (promises.md) cannot be read' : '';
  const r = readPromises(notesDir);
  if (r.errors.length || !r.promises.length) return code ? `${path.join(notesDir, PROMISES_FILE).replace(/\\/g, '/')} is missing, empty, unreadable or not plain (${r.errors.join('; ') || 'no promise'}): write the change's promises as the plan step says, then run the promise breaker` : '';
  const rerun = `node "${here.replace(/\\/g, '/')}/promises.mjs" run --notes "${String(notesDir).replace(/\\/g, '/')}"${repo ? ` --repo "${repo.replace(/\\/g, '/')}"` : ''}${base ? ` --base "${base}"` : ''} (Bash, run_in_background)`;
  // Round 3: only the receipt runBreaker writes counts; a report file with no receipt is no run.
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(path.join(notesDir, RECEIPT_FILE), 'utf8')); } catch { rec = null; }
  if (!rec || typeof rec !== 'object' || typeof rec.tree !== 'string' || typeof rec.sha !== 'string' || !['held', 'broken'].includes(rec.state)) return `the promise breaker has not reported (no receipt of its run): run it beside the reviewers: ${rerun}`;
  if (rec.tree !== tree) return `the promise breaker's run was for another tree (${rec.tree.slice(0, 10)}), not this one: run it again on the final commit: ${rerun}`;
  if (rec.sha !== promisesHash(notesDir)) return `the promise breaker's run read other promises than promises.md holds now: run it again: ${rerun}`;
  if (rec.state === 'held') return '';
  const breaks = Array.isArray(rec.breaks) ? rec.breaks.map(String) : [];
  // 2026-12-19 (owner, 1.6.3 item 1): a break the owner accepted in his own words, for this very code, holds nothing more.
  // The receipt and the promises read above are the ones judged: a later read that fails would count as "no break is open".
  const open = openOf(rec, notesDir, tree);
  if (plainReceipt(rec) && !open.length) return '';
  const left = open.length ? open : breaks;
  return `the promise breaker's run on this tree counts as broken (${left.length ? left.join('; ') : 'its report was not the exact report, or the run failed'}): fix each break with a test, commit, and run it again: ${rerun}`;
}

// 2026-12-19 (owner, 1.6.3 item 1): "Moving a failing point to 'known limits' needs my yes." The owner's yes is a decision of
// this kind (open-points.mjs answer saves it from his own typed reply): the break's exact text and the tree it was found on.
// It clears a break of that tree only. Which rule wins: "a broken promise blocks ready" (item 48) stands for every break he
// did not accept, and for a report that is not the exact report (its breaks may not be all of them). 2026-12-20 (Codex
// attack on PR 117): the check of a later commit is told of it, so it does not report it again; the limit then stays in the
// ready answer, the summary and the PR text, marked as accepted on an earlier commit (carriedLimits), never lost in silence.
export const KNOWN_LIMIT = 'known-limit';
// His yes: a decision saved from his own typed reply (open-points.mjs answer: source "session"), with a word that accepts.
const ACCEPTS = /(?<!\p{L})(?:accept(?:ed)?|و?(?:اقبل|أقبل)|قبول|مقبولة?)(?!\p{L})/iu;
const PLAIN_BREAK = /^PROMISE BROKEN: P\d+ \| \S.* \| \S.*$/;
const plainReceipt = (rec) => Boolean(rec) && rec.state === 'broken' && rec.exact === true && Array.isArray(rec.breaks) && rec.breaks.length > 0 && rec.breaks.every((b) => typeof b === 'string' && PLAIN_BREAK.test(b));
/** The owner's accepted breaks: every one, or only those of `tree`. */
export function acceptedBreaks(notesDir, tree = '') {
  let list = [];
  if (!notesDir) return list;
  try { list = JSON.parse(fs.readFileSync(path.join(notesDir, 'decisions.json'), 'utf8')).decisions; } catch { list = []; }
  return (Array.isArray(list) ? list : []).filter((d) => d && d.kind === KNOWN_LIMIT && d.point && d.point.type === 'promise' && typeof d.point.text === 'string' && d.source === 'session' && ACCEPTS.test(String(d.words || '').replace(/\u0640/g, '')) && (!tree || d.point.tree === tree));
}
/** The breaks he accepted on an earlier commit that are neither accepted nor open on `tree`, once each, the newest answer. */
export function carriedLimits(notesDir, tree) {
  const here = new Set([...acceptedBreaks(notesDir, tree).map((d) => d.point.text), ...openBreaks(notesDir, tree)]);
  return [...new Map(acceptedBreaks(notesDir).filter((d) => d.point.tree !== tree && !here.has(d.point.text)).map((d) => [d.point.text, d])).values()];
}
// The caller has judged the receipt: of this tree, and of the promises as they are now.
const openOf = (rec, notesDir, tree) => {
  if (!plainReceipt(rec)) return [];
  const taken = new Set(acceptedBreaks(notesDir, tree).map((d) => d.point.text));
  return rec.breaks.filter((b) => !taken.has(b));
};
/** The breaks of the exact report on `tree` that the owner did not accept ([] when there is no such report). */
export function openBreaks(notesDir, tree) {
  const rec = receiptOf(notesDir, tree);
  return rec && rec.sha === promisesHash(notesDir) ? openOf(rec, notesDir, tree) : [];
}
/** True when the promise check ran on `tree` and did not hold. */
export const brokenRun = (notesDir, tree) => receiptOf(notesDir, tree)?.state === 'broken';
function receiptOf(notesDir, tree) {
  if (!notesDir || !tree) return null;
  try { const rec = JSON.parse(fs.readFileSync(path.join(notesDir, RECEIPT_FILE), 'utf8')); return rec && rec.tree === tree ? rec : null; } catch { return null; }
}

const USAGE = 'usage: node promises.mjs check --notes <dir> [--plan]\n'
  + '       node promises.mjs brief|run --notes <dir> --repo <repo> --base <ref> [--engine claude|codex]\n';

if (isMain(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const val = (k) => { const i = rest.indexOf(k); return i >= 0 && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--') ? rest[i + 1] : undefined; };
  const notes = val('--notes');
  if (!notes || !['check', 'brief', 'run'].includes(cmd) || (cmd !== 'check' && (!val('--repo') || !val('--base')))) { process.stderr.write(USAGE); process.exitCode = 2; }
  else if (cmd === 'check') {
    const r = checkLines(notes, { plan: rest.includes('--plan') });
    process.stdout.write(r.out.join('\n') + '\n');
    process.exitCode = r.ok ? 0 : 1;
  } else {
    try {
      const repo = path.resolve(val('--repo'));
      const engine = val('--engine') === 'codex' ? 'codex' : 'claude';
      if (cmd === 'brief') {
        const { file, tree } = writeBreakerBrief({ notes, repo, base: val('--base') });
        process.stdout.write(`PROMISE BREAKER BRIEF: ${file.replace(/\\/g, '/')} · tree ${tree}\n`);
      } else {
        const r = runBreaker({ notes, repo, base: val('--base'), engine });
        process.stdout.write(`PROMISE BREAKER: ${r.state} on tree ${r.tree} (exit ${r.exit}) · receipt ${path.join(notes, RECEIPT_FILE).replace(/\\/g, '/')}\n`);
        if (r.state !== 'held') process.exitCode = 1;
      }
    } catch (e) { process.stdout.write(`PROMISE BREAKER: refused — ${String(e.message || e).split(/\r?\n/)[0]}\n`); process.exitCode = 1; }
  }
}
