#!/usr/bin/env node
// review-reply.mjs — the stages of a PR review with their times, and the short reply the review bot posts.
//
// 2026-12-15 (owner, 1.6.0 items 3, 10, 11 and 12):
//   3. "The verdict line and the report say which level ran and why."
//  10. "The Slack reply is at most five lines: the verdict, one line of why, the count of blockers, the first blocker in
//      plain words, and "details" for the rest. No file paths or line numbers in those five lines. The full report stays in
//      the review notes folder."
//  11. "An incomplete review (a stage failed or was stopped) is never posted as a verdict; the reply says which stage did
//      not finish."
//  12. "The report shows the time of each stage, what ran together, and the level. Aims, reported and never enforced:
//      small 3 to 5 minutes, medium 6 to 8, full 12 to 15."
// The level and its why come from <notes>/review-plan.json (review-level.mjs plan); the verdict from the findings file
// (pr-findings.mjs verdictOf). Nothing here reads free wording: the first blocker's words are the finding's own text, with
// every path, file name and line number taken out.
//
//   node review-reply.mjs stage start --notes <dir> --name <stage> --kind reviewer|check|tests|services|proof|other
//   node review-reply.mjs stage end   --notes <dir> --id <the id stage start printed> [--status done|failed|stopped]
//   node review-reply.mjs times --notes <dir>
//   node review-reply.mjs reply --notes <dir> --findings <findings.json>
//        prints the reply (five lines at most) and writes the full report to <notes>/review-report.md
// Exit 0: done (reply: a verdict). 1: reply: the review is not finished; no verdict. 2: a wrong call.
//
// 2026-12-16 (Codex review PR 114, family 46): stages are written only into the record review-level.mjs plan --notes
// opened for its commit, one writer at a time (a lock file), every field of the record kept. The reply gives a verdict
// only when the plan, the stage record and the findings record are of that one commit, each reviewer counts once by its
// name, and the tests the plan names ran (none needed when CI passed on the commit or no test reaches the change).
// Family 53: the short reply never carries a path, a line number or a file name from free text: such a phrase becomes
// "see the details", and such a stage name is never named.
//
// Round 3 (Codex check f114find and f114level, family 46): a stage ends by the id its start printed, never by its name, so
// a reviewer of an earlier plan never ends this plan's stage of the same name; one reviewer counts once whatever its
// spaces or case; the tests stage runs also when CI passed (the CI-skipped tests that cover the change), unless no test
// reaches the change; each confirmed finding has its own finished proof stage ("proof F1"); a step recorded as not run,
// or a findings record that is not well formed, gives no verdict; the reply reads the stage record before and after the
// findings and gives no verdict when it changed between; the findings file must be in the notes folder it is replied for.
// Family 53: digits of every script, a full-width path sign and a file name with no dot (CODEOWNERS, LICENSE) are
// never shown in the short reply; no reply line holds a line break.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { verdictOf, readFindings, report as findingsReport, readRecord, recordCommit, nameKey, nameWords, reviewTexts, STAGES_FILE } from './pr-findings.mjs';
import { PLAN_FILE } from './review-level.mjs';
import { isMain } from './is-main.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `review-reply.mjs — the stages of a PR review with their times, and the short reply the review bot posts.
Usage: node review-reply.mjs stage start --notes <dir> --name <stage> --kind reviewer|check|tests|services|proof|other
       node review-reply.mjs stage end   --notes <dir> --id <the id stage start printed> [--status done|failed|stopped]
       node review-reply.mjs times --notes <dir>   each run's time, and a RUNNING: line with the id of each stage still running
       node review-reply.mjs reply --notes <dir> --findings <findings.json>   the reply (five lines at most) and <notes>/review-report.md
A stage that failed or stopped runs again under the same --name and --kind: only its newest run counts.
Exit 0: done (reply: a verdict). 1: reply: the review is not finished; no verdict. 2: a wrong call.
Example: node {script} stage start --notes /work/notes/pr-77 --name "risk reviewer" --kind reviewer`);

export { STAGES_FILE };
export const REPORT_FILE = 'review-report.md';
export const KINDS = Object.freeze(['reviewer', 'check', 'tests', 'services', 'proof', 'other']);
export const STATUSES = Object.freeze(['done', 'failed', 'stopped']);
const ID = /^[0-9a-f]{12}$/; // the id stage start makes
// Item 12: the aims, in minutes. Reported, never enforced: nothing here stops, shortens or skips work by time.
export const AIMS = Object.freeze({ small: [3, 5], medium: [6, 8], full: [12, 15] });

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(temp, file);
}
/**
 * Family 46: runs `fn` while holding the stage record's lock file (<notes>/review-stages.json.lock). Round 3: exported so
 * the plan (review-level.mjs) can move an old record aside and open a new one under the same lock as the stage writers.
 */
export function withRecordLock(notes, fn) {
  const lock = path.join(notes, `${STAGES_FILE}.lock`);
  for (const until = Date.now() + 10000; ;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code === 'ENOENT') throw new Error(`no review record is open in ${notes}: review-level.mjs plan --notes opens it for the commit it reviews`);
      if (e.code !== 'EEXIST' || Date.now() > until) throw new Error(`the stage record is busy (${lock}); nothing recorded. Remove that file only when no stage command runs.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}

/** Family 46: reads, changes and writes the plan's stage record under a lock file, so no writer loses another's stage. */
function inRecord(notes, change) {
  return withRecordLock(notes, () => {
    const rec = readRecord(notes);
    if (!rec.at) throw new Error(`no review record is open in ${notes}: review-level.mjs plan --notes opens it for the commit it reviews`);
    const out = change(rec.stages, rec);
    writeJson(path.join(notes, STAGES_FILE), { ...rec.raw, stages: rec.stages });
    return out;
  });
}

/** Starts a stage and prints its id. A stage of the same name already running is an error (two starts would hide one end). */
export function stageStart(notes, name, kind = 'other', now = Date.now()) {
  if (!nameKey(name)) throw new Error('a stage needs --name');
  if (!KINDS.includes(kind)) throw new Error(`--kind must be one of ${KINDS.join(', ')}`);
  return inRecord(notes, (stages) => {
    const open = stages.find((s) => nameKey(s.name) === nameKey(name) && !s.end);
    if (open) throw new Error(`the stage "${name}" is already running — ${howToClose(stages, open)}`);
    // Round 3 (family 46): the id of this start in this record; only `stage end --id <it>` ends it.
    const id = crypto.randomBytes(6).toString('hex');
    stages.push({ id, name, kind, start: now, end: 0, status: 'running' });
    return `STAGE: ${name} started — id ${id}; end it with: review-reply.mjs stage end --notes <notes> --id ${id}`;
  });
}

/** Ends the running stage that `stage start` gave this id in the record the plan opened now, with its status. */
export function stageEnd(notes, id, status = 'done', now = Date.now()) {
  if (!STATUSES.includes(status)) throw new Error(`--status must be one of ${STATUSES.join(', ')}`);
  if (!ID.test(String(id))) throw new Error('stage end takes --id <the id stage start printed>, never a stage name');
  return inRecord(notes, (stages, rec) => {
    const me = stages.find((s) => s.id === id && !s.end);
    if (!me) throw new Error(`no running stage with id ${id} in the record the plan opened for ${rec.at.slice(0, 12)}: a stage started under an earlier plan, or one that already ended, is not ended here`);
    // 1.6.5 item S: an id that two stages of a damaged record share does not say which one ends.
    if (stages.filter((s) => s.id === id).length > 1) throw new Error(`the id ${id} is on more than one stage of this record, so it does not say which one ends; nothing recorded. A new plan (review-level.mjs plan --notes) opens a clean record.`);
    me.end = now; me.status = status;
    return `STAGE: ${me.name} ${status} after ${clock(me.end - me.start)}`;
  });
}

/** 75000 → "1:15". */
export const clock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** The stages that ran at the same time: groups of two or more whose times overlap (by their real start and end). */
export function together(stages) {
  const ended = stages.filter((s) => s.end).sort((a, b) => a.start - b.start);
  const groups = [];
  let cur = null;
  for (const s of ended) {
    if (cur && s.start < cur.end) { cur.names.push(s.name); cur.end = Math.max(cur.end, s.end); }
    else { cur = { names: [s.name], end: s.end }; groups.push(cur); }
  }
  return groups.filter((g) => g.names.length > 1).map((g) => g.names);
}

// 2026-12-22 (owner, 1.6.5 item S): "For stages with the same name key and the same kind, only the newest run counts. An
// earlier failed or stopped run is replaced only by a later run that ended done." A reviewer that stopped once held the
// verdict for good, though it ran again and finished. The newest is the last one started: its place in the record, which
// every start adds to at the end under the lock, never a time (a clock can go back). A run with no name or no known kind
// (an odd record) is a stage of its own: it replaces nothing and nothing replaces it.
const sameStage = (a, b) => a === b || (KINDS.includes(a.kind) && a.kind === b.kind && nameKey(a.name) !== '' && nameKey(a.name) === nameKey(b.name));
const newestRun = (stages, s) => stages.filter((x) => sameStage(x, s)).at(-1);
/** An ended run that a later run of the same stage, ended done, replaced. */
const ranAgain = (stages, s) => { const last = newestRun(stages, s); return Boolean(s.end) && last !== s && Boolean(last.end) && last.status === 'done'; };
/** How a running stage whose session is gone is closed: as stopped, never done, by an id that names it alone. */
const howToClose = (stages, s) => (ID.test(String(s.id)) && stages.filter((x) => x.id === s.id).length === 1
  ? `id ${s.id}; only when its session is gone, close it: review-reply.mjs stage end --notes <notes> --id ${s.id} --status stopped; then run the stage again`
  : 'it has no id of its own, so it cannot be closed; a new plan (review-level.mjs plan --notes) opens a clean record');

/** Item 12: the time lines of the report. 1.6.5 item S: every run stays listed, a replaced one marked "ran again", and
 *  each running stage has a RUNNING line with its id. */
export function timeLines(stages, level = '') {
  const lines = [];
  for (const s of stages) lines.push(`TIME: ${s.name} (${s.kind}) ${s.end ? `${clock(s.end - s.start)}, ${s.status}${ranAgain(stages, s) ? ', ran again' : ''}` : 'did not end'}`);
  for (const s of stages) if (!s.end) lines.push(`RUNNING: ${s.name} (${s.kind}) — ${howToClose(stages, s)}`);
  for (const g of together(stages)) lines.push(`RAN TOGETHER: ${g.join(', ')}`);
  const ended = stages.filter((s) => s.end);
  const total = ended.length ? Math.max(...ended.map((s) => s.end)) - Math.min(...stages.map((s) => s.start)) : 0;
  const aim = AIMS[level];
  lines.push(`TOTAL: ${clock(total)}${level ? ` — ${level} review` : ''}${aim ? `; aim ${aim[0]} to ${aim[1]} minutes (reported, never enforced)` : ''}`);
  return lines;
}

// Family 53: what a phrase may not hold in the short reply: a digit, a dot, a slash, a colon, a backtick, a line break, or
// a file name with no dot.
// Round 3 (Codex check f114find, family 53): a digit of any script (٤٢, ४२), a full-width path sign (read through NFKC), a
// known file name with no dot (CODEOWNERS, LICENSE, README, CHANGELOG).
// Round 4 (verified Codex finding 1): "Guests can DELETE any order", "Profile edits delete every account" and "returns 500"
// read as "see the details". Plain words stay: a number is cut only as a line number (":12", "line 12"), and capitals
// or a word ending in "file" are no file name by themselves.
// Codex check of round 4: "line number 42" is a line number too, and the known file names with no dot stay cut.
const UNPLAIN_SIGNS = /[.\\/:`#@\r\n]|\blines?(?:\s+numbers?)?\s*\p{N}/iu;
const UNPLAIN_NAMES = /\b(?:Dockerfile|Containerfile|Makefile|Procfile|Jenkinsfile|Gemfile|Rakefile|Vagrantfile|Brewfile|Podfile|Berksfile|Guardfile|Capfile|Fastfile|Appfile|Snakefile|Justfile|Earthfile|Tiltfile|Caddyfile|Pipfile)\b/i;
const UNPLAIN_CAPS = /\b(?:CODEOWNERS|LICEN[CS]E|README|CHANGELOG|NOTICE|AUTHORS|CONTRIBUTING|COPYING|VERSION|OWNERS)\b/;
const unplain = (text) => { const t = String(text).normalize('NFKC'); return UNPLAIN_SIGNS.test(t) || UNPLAIN_NAMES.test(t) || UNPLAIN_CAPS.test(t); };
const named = (name) => (unplain(name) || String(name).length > 40 ? 'a stage (see the details)' : `the stage "${name}"`);

/** Plain words for Slack: the text in phrases (cut at commas, semicolons and sentence ends); a phrase that holds a path, a
 * line number or a file name becomes "see the details" whole. Nothing is cut out of a phrase. */
export function plainWords(text, max = 160) {
  const parts = String(text || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '').split(/([,;.!?] )/);
  let t = parts.map((p, i) => (i % 2 || !unplain(p) ? p : 'see the details')).join('').replace(/see the details(?:[,;.!?] see the details)+/g, 'see the details');
  if (t.length > max) t = t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return t;
}

/**
 * Round 4 (finding 3, owner: "Add it."): the passed test runs of the commit `at`, from the receipts evidence.mjs wrote in
 * <notes>/evidence (check-<id>/metadata.json): each the list of its arguments as paths from the repository's top. A run
 * counts only when it passed, its tree did not change during the run, and that tree is the commit's own, with nothing
 * changed and at most new files beside it (the review's proof tests, untracked in its worktree).
 */
export function testRuns(notes, at) {
  let names = [];
  try { names = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(String(at)) ? fs.readdirSync(path.join(notes, 'evidence')).filter((n) => n.startsWith('check-')) : []; } catch { /* none */ }
  const out = [];
  for (const n of names) {
    const r = readJson(path.join(notes, 'evidence', n, 'metadata.json'));
    const s = r && r.source;
    if (!r || r.status !== 'passed' || r.nativeExitCode !== 0 || r.reason || !s || typeof s.toplevel !== 'string' || !/^[0-9a-f]{40,64}$/.test(String(s.treeBefore)) || s.treeBefore !== s.treeAfter || !Array.isArray(r.args)) continue;
    let diff;
    try { diff = execFileSync('git', ['-C', s.toplevel, 'diff-tree', '-r', '--no-renames', '--name-status', `${at}^{tree}`, s.treeBefore], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }); } catch { continue; }
    if (diff.split('\n').some((l) => l.trim() && !l.startsWith('A\t'))) continue;
    out.push(r.args.map((a) => path.relative(s.toplevel, path.resolve(typeof r.cwd === 'string' ? r.cwd : s.toplevel, String(a))).replace(/\\/g, '/')));
  }
  return out;
}

/**
 * Why the stages of a record give no verdict, or '' when each one's newest run ended done.
 * 1.6.5 item S: the newest run of each stage ended done, and no run of any stage is still open (an earlier one too: it may
 * still record a finding). An ended run with a status that is none of STATUSES is never passed over.
 * 2026-12-22 (second read of 1.6.5, a repeated stage id): a damaged record held a failed run's id again on a later "done"
 * entry, and that entry replaced the failed run. An id that two stages share names neither, so such a record gives no
 * verdict. A record from before stage ids holds none and is read as before.
 */
export function stagesOpen(stages) {
  const ids = stages.map((s) => String(s.id ?? '').trim()).filter(Boolean);
  if (new Set(ids).size !== ids.length) return 'the stage record is damaged (two of its stages have one id); a new review plan opens a clean record';
  const bad = stages.find((s) => !s.end || !STATUSES.includes(s.status) || (s.status !== 'done' && newestRun(stages, s) === s));
  return bad ? `${named(bad.name)} ${!bad.end ? 'did not end' : bad.status === 'stopped' ? 'was stopped' : 'failed'}` : '';
}

/** Item 11: why the review is not finished, or '' when every stage it needs finished. */
export function unfinished({ plan, record = { at: '', stages: [] }, findings, findingsAt = '', busy = false, runs = [] }) {
  if (!plan) return 'the plan stage (the level and what runs) did not finish';
  // Round 3 (family 46): the stage record changed while the reply read the findings (a reviewer recorded a finding and
  // ended): what was read may miss it.
  if (busy) return 'the plan, the stage record or the findings changed while they were read; run it again';
  // Family 46: the plan, the stage record and the findings record are of one commit, the one the plan opened them for.
  if (!record.at || record.at !== plan.at) return 'the stage record is not the one the plan opened for its commit';
  const stages = record.stages;
  const open = stagesOpen(stages);
  if (open) return open;
  // Round 3: one reviewer is one name, whatever its spaces, case or invisible characters.
  const reviewers = new Set(stages.filter((s) => s.kind === 'reviewer').map((s) => nameKey(s.name))).size;
  const need = plan.reviewers >= 1 ? plan.reviewers : 2;
  if (reviewers < need) return `the reviewer stage did not finish (${reviewers} of ${need} reviewers)`;
  // Round 3: with CI green the tests stage still runs the CI-skipped tests that cover the change (full-pr-review.md, Tests
  // the main session runs, item 2); only a plan no test reaches needs none.
  if (!(plan.tests && plan.tests.mode === 'none')) {
    if (!stages.some((s) => s.kind === 'tests')) return 'the tests stage the plan names did not run';
    // Round 4 (finding 3, owner: "Add it."): the tests ran only with evidence.mjs's own passed receipt of this commit
    // (testRuns), for each test file the plan names; a plan that names none (CI green, whole suite) needs one such run.
    if (!runs.length) return 'the tests stage has no passed test run of this commit saved by the evidence helper';
    const files = Array.isArray(plan.tests && plan.tests.files) ? plan.tests.files : [];
    if (files.some((f) => !runs.some((args) => args.some((a) => a === '' || a === f || f.startsWith(`${a}/`))))) return 'a test file the plan names has no passed run of this commit saved by the evidence helper';
  }
  if (!findings) return 'the findings stage did not finish (no findings were recorded)';
  if (findingsAt !== record.at) return 'the findings record is not the one the plan opened for its commit';
  if (findings.malformed) return 'the findings record is not well formed';
  const v = verdictOf(findings, record);
  if (v.codeOnly.length) return `the checking session of ${v.codeOnly.map((f) => f.id).join(', ')} did not finish`;
  // Round 3: a failing proof test for each real finding, at every level: a finished proof stage named for it.
  const proofs = stages.filter((s) => s.kind === 'proof').map((s) => nameWords(s.name));
  const unproven = v.real.filter((f) => !proofs.some((w) => w.includes(f.id.toLowerCase())));
  if (unproven.length) return `the proof stage of ${unproven.map((f) => f.id).join(', ')} did not run (one proof stage named for each confirmed finding, such as "proof ${unproven[0].id}")`;
  // Round 4 (Codex check): the line may name a reviewer stage; it is plain words like the rest of the reply.
  if (v.verdict === 'NOT COMPLETE') return `the findings are not sure: ${plainWords(v.unsure[0])}`;
  return '';
}

/**
 * The reply and the full report. { ok, lines, report }: ok false is an unfinished review (no verdict in the lines).
 * `plan`: review-plan.json; `record`: the stage record (pr-findings.mjs readRecord); `findings`: the findings file's data,
 * or null; `findingsAt`: the commit that findings file is the record of (pr-findings.mjs recordCommit).
 */
export function buildReply({ plan, record = { at: '', stages: [] }, findings = null, findingsAt = '', busy = false, runs = [] } = {}) {
  const missing = unfinished({ plan, record, findings, findingsAt, busy, runs });
  const level = plan ? plan.level : '';
  const levelWhy = plan ? `${plan.level} review: ${plan.plainWhy}` : '';
  const times = timeLines(record.stages, level);
  let lines;
  let ok = true;
  if (missing) {
    ok = false;
    lines = [`Review not finished: ${missing}.`, 'No verdict is posted until every stage finishes.', ...(levelWhy ? [`Level: ${levelWhy}.`] : []), 'Details: in the review notes folder.'];
  } else {
    const v = verdictOf(findings, record);
    // Family 49: a sibling's closure gives "MERGE only with PR #x", with its merge order.
    const closed = v.closed.length ? `; ${v.closed.length} closed by ${v.withPrs}: ${v.orders.map((o) => o.replace(/^MERGE ORDER:\s*/, '')).join('; ')}` : '';
    const why = v.blockers.length
      ? `${v.blockers.length === 1 ? 'one bug' : `${v.blockers.length} bugs`} confirmed by a checking session or a failing test${closed}`
      : `no open bug${closed}${v.dismissed.length ? `; ${v.dismissed.length} dismissed by a checking session` : ''}`;
    const first = v.blockers[0];
    lines = [
      `Verdict: ${v.verdict}${v.verdict === 'MERGE' && v.withPrs ? ` only with PR ${v.withPrs}` : ''} (${levelWhy}).`,
      `Why: ${why}.`,
      `Blockers: ${v.blockers.length}.`,
      `First blocker: ${first ? plainWords(first.text).replace(/[.!]+$/, '') || 'see the details' : 'none'}.`,
      `Details: in the review notes folder${v.questions.length ? `, with ${v.questions.length} question(s) before production release` : ''}.`,
    ];
  }
  // Round 3 (family 53): five lines means five lines: no line of the reply holds a line break (\p{Zl}, \p{Zp} included).
  lines = lines.map((l) => l.replace(/[\r\n\p{Zl}\p{Zp}]+/gu, ' '));
  const full = [
    '# Review report', '',
    ...lines, '',
    '## Level and plan', '',
    ...(plan && Array.isArray(plan.lines) ? plan.lines : ['LEVEL: none — no plan was saved']), '',
    '## Times', '',
    ...times, '',
    '## Findings', '',
    findings ? findingsReport(findings, record) : 'none recorded', '',
  ].join('\n');
  return { ok, lines, report: full, times };
}

function argsOf(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`); o[a.slice(2)] = v; i++; }
    else o._.push(a);
  }
  return o;
}

export const USAGE = 'usage: review-reply.mjs stage start --notes <dir> --name <stage> --kind reviewer|check|tests|services|proof|other\n       review-reply.mjs stage end --notes <dir> --id <the id stage start printed> [--status done|failed|stopped]\n       review-reply.mjs times --notes <dir>\n       review-reply.mjs reply --notes <dir> --findings <findings.json>';

/** The command line. Returns { code, out }. */
export function main(argv, now = Date.now()) {
  const o = argsOf(argv);
  const [cmd, sub] = o._;
  if (!o.notes) throw new Error(USAGE);
  const notes = path.resolve(o.notes);
  if (cmd === 'stage' && sub === 'start') return { code: 0, out: stageStart(notes, o.name, o.kind || 'other', now) };
  if (cmd === 'stage' && sub === 'end') {
    // Round 3 (family 46): by the id its start printed, never by name (an earlier plan's reviewer has the same name).
    if (o.id === undefined) throw new Error('stage end takes --id <the id stage start printed>, never --name: a stage of an earlier plan may have the same name');
    return { code: 0, out: stageEnd(notes, o.id, o.status || 'done', now) };
  }
  if (cmd === 'times') { const plan = readJson(path.join(notes, PLAN_FILE)); return { code: 0, out: timeLines(readRecord(notes).stages, plan ? plan.level : '').join('\n') }; }
  if (cmd === 'reply' && o.findings) {
    // Round 3 (family 46): a finding recorded by a reviewer that ended while the reply read is never lost. Round 4 (verified
    // Codex finding 2): the plan too (a new plan of the same commit names other reviewers): the plan, the stage record and
    // the findings are read between two readings of all three; any change between gives no verdict (one re-read, no wait).
    // The findings file is this notes folder's own.
    const file = path.resolve(o.findings);
    const before = reviewTexts(file, notes);
    const plan = readJson(path.join(notes, PLAN_FILE));
    const record = readRecord(notes);
    const findings = fs.existsSync(file) ? readFindings(file) : null;
    const busy = reviewTexts(file, notes) !== before;
    const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
    const here = real(path.dirname(file)) === real(notes);
    const r = buildReply({ plan, record, findings, findingsAt: here ? recordCommit(file) : '', busy, runs: plan ? testRuns(notes, plan.at) : [] });
    fs.mkdirSync(notes, { recursive: true });
    fs.writeFileSync(path.join(notes, REPORT_FILE), r.report);
    return { code: r.ok ? 0 : 1, out: r.lines.join('\n') };
  }
  throw new Error(USAGE);
}

if (isMain(import.meta.url)) {
  try { const r = main(process.argv.slice(2)); process.stdout.write(r.out + '\n'); process.exitCode = r.code; }
  catch (e) { process.stderr.write(String(e.message) + '\n'); process.exitCode = 2; }
}
