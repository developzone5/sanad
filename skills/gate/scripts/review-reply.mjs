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
//   node review-reply.mjs stage end   --notes <dir> --name <stage> [--status done|failed|stopped]
//   node review-reply.mjs times --notes <dir>
//   node review-reply.mjs reply --notes <dir> --findings <findings.json>
//        prints the reply (five lines at most) and writes the full report to <notes>/review-report.md
// Exit 0: done (reply: a verdict). 1: reply: the review is not finished; no verdict. 2: a wrong call.
//
// 2026-12-16 (Codex review PR 114, family 46): stages are written only into the record review-level.mjs plan --notes
// opened for its commit, one writer at a time (a lock file), every field of the record kept. The reply gives a verdict
// only when the plan, the stage record and the findings record are of that one commit, each reviewer counts once by its
// name, and the tests the plan names ran (none needed when CI passed on the commit or no test reaches the change).
// Family 53: the short reply never carries a path, a number or a file name from free text: such a phrase becomes
// "see the details", and such a stage name is never named.
import fs from 'node:fs';
import path from 'node:path';
import { verdictOf, readFindings, report as findingsReport, readRecord, recordCommit, STAGES_FILE } from './pr-findings.mjs';
import { PLAN_FILE } from './review-level.mjs';
import { isMain } from './is-main.mjs';

export { STAGES_FILE };
export const REPORT_FILE = 'review-report.md';
export const KINDS = Object.freeze(['reviewer', 'check', 'tests', 'services', 'proof', 'other']);
export const STATUSES = Object.freeze(['done', 'failed', 'stopped']);
// Item 12: the aims, in minutes. Reported, never enforced: nothing here stops, shortens or skips work by time.
export const AIMS = Object.freeze({ small: [3, 5], medium: [6, 8], full: [12, 15] });

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(temp, file);
}
/** Family 46: reads, changes and writes the plan's stage record under a lock file, so no writer loses another's stage. */
function inRecord(notes, change) {
  const none = `no review record is open in ${notes}: review-level.mjs plan --notes opens it for the commit it reviews`;
  const lock = path.join(notes, `${STAGES_FILE}.lock`);
  for (const until = Date.now() + 10000; ;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code === 'ENOENT') throw new Error(none);
      if (e.code !== 'EEXIST' || Date.now() > until) throw new Error(`the stage record is busy (${lock}); nothing recorded. Remove that file only when no stage command runs.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    const rec = readRecord(notes);
    if (!rec.at) throw new Error(none);
    const out = change(rec.stages);
    writeJson(path.join(notes, STAGES_FILE), { ...rec.raw, stages: rec.stages });
    return out;
  } finally { fs.rmSync(lock, { force: true }); }
}

/** Starts a stage. A stage of the same name already running is an error (two starts would hide one end). */
export function stageStart(notes, name, kind = 'other', now = Date.now()) {
  if (!name) throw new Error('a stage needs --name');
  if (!KINDS.includes(kind)) throw new Error(`--kind must be one of ${KINDS.join(', ')}`);
  return inRecord(notes, (stages) => {
    if (stages.some((s) => s.name === name && !s.end)) throw new Error(`the stage "${name}" is already running`);
    stages.push({ name, kind, start: now, end: 0, status: 'running' });
    return `STAGE: ${name} started`;
  });
}

/** Ends the newest running stage of that name, with its status. */
export function stageEnd(notes, name, status = 'done', now = Date.now()) {
  if (!STATUSES.includes(status)) throw new Error(`--status must be one of ${STATUSES.join(', ')}`);
  return inRecord(notes, (stages) => {
    const me = [...stages].reverse().find((s) => s.name === name && !s.end);
    if (!me) throw new Error(`no running stage "${name}"`);
    me.end = now; me.status = status;
    return `STAGE: ${name} ${status} after ${clock(me.end - me.start)}`;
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

/** Item 12: the time lines of the report. */
export function timeLines(stages, level = '') {
  const lines = [];
  for (const s of stages) lines.push(`TIME: ${s.name} (${s.kind}) ${s.end ? `${clock(s.end - s.start)}, ${s.status}` : 'did not end'}`);
  for (const g of together(stages)) lines.push(`RAN TOGETHER: ${g.join(', ')}`);
  const ended = stages.filter((s) => s.end);
  const total = ended.length ? Math.max(...ended.map((s) => s.end)) - Math.min(...stages.map((s) => s.start)) : 0;
  const aim = AIMS[level];
  lines.push(`TOTAL: ${clock(total)}${level ? ` — ${level} review` : ''}${aim ? `; aim ${aim[0]} to ${aim[1]} minutes (reported, never enforced)` : ''}`);
  return lines;
}

// Family 53: what a phrase may not hold in the short reply: a digit, a dot, a slash, a colon, a backtick, a line break, or
// a file name with no dot.
const UNPLAIN = /[\d.\\/:`#@\r\n]|\b(?:Dockerfile|Containerfile|Makefile|Procfile|Jenkinsfile|Gemfile|Rakefile|Vagrantfile)\b/i;
const named = (name) => (UNPLAIN.test(String(name)) || String(name).length > 40 ? 'a stage (see the details)' : `the stage "${name}"`);

/** Plain words for Slack: the text in phrases (cut at commas, semicolons and sentence ends); a phrase that holds a path, a
 * number or a file name becomes "see the details" whole. Nothing is cut out of a phrase. */
export function plainWords(text, max = 160) {
  const parts = String(text || '').replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '').split(/([,;.!?] )/);
  let t = parts.map((p, i) => (i % 2 || !UNPLAIN.test(p) ? p : 'see the details')).join('').replace(/see the details(?:[,;.!?] see the details)+/g, 'see the details');
  if (t.length > max) t = t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return t;
}

/** Item 11: why the review is not finished, or '' when every stage it needs finished. */
export function unfinished({ plan, record = { at: '', stages: [] }, findings, findingsAt = '' }) {
  if (!plan) return 'the plan stage (the level and what runs) did not finish';
  // Family 46: the plan, the stage record and the findings record are of one commit, the one the plan opened them for.
  if (!record.at || record.at !== plan.at) return 'the stage record is not the one the plan opened for its commit';
  const stages = record.stages;
  const bad = stages.find((s) => !s.end || s.status !== 'done');
  if (bad) return `${named(bad.name)} ${!bad.end ? 'did not end' : bad.status === 'stopped' ? 'was stopped' : 'failed'}`;
  const reviewers = new Set(stages.filter((s) => s.kind === 'reviewer').map((s) => s.name)).size;
  const need = plan.reviewers >= 1 ? plan.reviewers : 2;
  if (reviewers < need) return `the reviewer stage did not finish (${reviewers} of ${need} reviewers)`;
  if (!['ci', 'none'].includes(plan.tests && plan.tests.mode) && !stages.some((s) => s.kind === 'tests')) return 'the tests stage the plan names did not run';
  if (!findings) return 'the findings stage did not finish (no findings were recorded)';
  if (findingsAt !== record.at) return 'the findings record is not the one the plan opened for its commit';
  const v = verdictOf(findings);
  if (v.codeOnly.length) return `the checking session of ${v.codeOnly.map((f) => f.id).join(', ')} did not finish`;
  if (v.verdict === 'NOT COMPLETE') return `the findings are not sure: ${v.unsure[0]}`;
  return '';
}

/**
 * The reply and the full report. { ok, lines, report }: ok false is an unfinished review (no verdict in the lines).
 * `plan`: review-plan.json; `record`: the stage record (pr-findings.mjs readRecord); `findings`: the findings file's data,
 * or null; `findingsAt`: the commit that findings file is the record of (pr-findings.mjs recordCommit).
 */
export function buildReply({ plan, record = { at: '', stages: [] }, findings = null, findingsAt = '' } = {}) {
  const missing = unfinished({ plan, record, findings, findingsAt });
  const level = plan ? plan.level : '';
  const levelWhy = plan ? `${plan.level} review: ${plan.plainWhy}` : '';
  const times = timeLines(record.stages, level);
  let lines;
  let ok = true;
  if (missing) {
    ok = false;
    lines = [`Review not finished: ${missing}.`, 'No verdict is posted until every stage finishes.', ...(levelWhy ? [`Level: ${levelWhy}.`] : []), 'Details: in the review notes folder.'];
  } else {
    const v = verdictOf(findings);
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
  const full = [
    '# Review report', '',
    ...lines, '',
    '## Level and plan', '',
    ...(plan && Array.isArray(plan.lines) ? plan.lines : ['LEVEL: none — no plan was saved']), '',
    '## Times', '',
    ...times, '',
    '## Findings', '',
    findings ? findingsReport(findings) : 'none recorded', '',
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

export const USAGE = 'usage: review-reply.mjs stage start --notes <dir> --name <stage> --kind reviewer|check|tests|services|proof|other\n       review-reply.mjs stage end --notes <dir> --name <stage> [--status done|failed|stopped]\n       review-reply.mjs times --notes <dir>\n       review-reply.mjs reply --notes <dir> --findings <findings.json>';

/** The command line. Returns { code, out }. */
export function main(argv, now = Date.now()) {
  const o = argsOf(argv);
  const [cmd, sub] = o._;
  if (!o.notes) throw new Error(USAGE);
  const notes = path.resolve(o.notes);
  if (cmd === 'stage' && sub === 'start') return { code: 0, out: stageStart(notes, o.name, o.kind || 'other', now) };
  if (cmd === 'stage' && sub === 'end') return { code: 0, out: stageEnd(notes, o.name, o.status || 'done', now) };
  const plan = readJson(path.join(notes, PLAN_FILE));
  if (cmd === 'times') return { code: 0, out: timeLines(readRecord(notes).stages, plan ? plan.level : '').join('\n') };
  if (cmd === 'reply' && o.findings) {
    const findings = fs.existsSync(o.findings) ? readFindings(o.findings) : null;
    const r = buildReply({ plan, record: readRecord(notes), findings, findingsAt: recordCommit(o.findings) });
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
