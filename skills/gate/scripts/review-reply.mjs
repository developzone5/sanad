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
import fs from 'node:fs';
import path from 'node:path';
import { verdictOf, readFindings, report as findingsReport } from './pr-findings.mjs';
import { PLAN_FILE } from './review-level.mjs';
import { isMain } from './is-main.mjs';

export const STAGES_FILE = 'review-stages.json';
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
export const readStages = (notes) => { const d = readJson(path.join(notes, STAGES_FILE)); return d && Array.isArray(d.stages) ? d.stages : []; };

/** Starts a stage. A stage of the same name already running is an error (two starts would hide one end). */
export function stageStart(notes, name, kind = 'other', now = Date.now()) {
  if (!name) throw new Error('a stage needs --name');
  if (!KINDS.includes(kind)) throw new Error(`--kind must be one of ${KINDS.join(', ')}`);
  const stages = readStages(notes);
  if (stages.some((s) => s.name === name && !s.end)) throw new Error(`the stage "${name}" is already running`);
  stages.push({ name, kind, start: now, end: 0, status: 'running' });
  writeJson(path.join(notes, STAGES_FILE), { version: 1, stages });
  return `STAGE: ${name} started`;
}

/** Ends the newest running stage of that name, with its status. */
export function stageEnd(notes, name, status = 'done', now = Date.now()) {
  if (!STATUSES.includes(status)) throw new Error(`--status must be one of ${STATUSES.join(', ')}`);
  const stages = readStages(notes);
  const me = [...stages].reverse().find((s) => s.name === name && !s.end);
  if (!me) throw new Error(`no running stage "${name}"`);
  me.end = now; me.status = status;
  writeJson(path.join(notes, STAGES_FILE), { version: 1, stages });
  return `STAGE: ${name} ${status} after ${clock(me.end - me.start)}`;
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

/** Plain words for Slack: every path, file name and line number taken out. Nothing else changes. */
export function plainWords(text, max = 160) {
  let t = String(text || '').replace(/\s+/g, ' ');
  // A bracket that holds a path, a file name or a line number goes whole: "(see lib/auth.ts line 10)".
  t = t.replace(/\([^()]*\)/g, (m) => (/[\\/]|\.[A-Za-z]\w{0,6}\b|:\d+|\b(?:lines?|L)\s*\d+/i.test(m) ? '' : m));
  t = t.replace(/`[^`]*`/g, (m) => (/[\\/]|\.\w{1,6}\b|:\d+/.test(m) ? '' : m.slice(1, -1)));
  t = t.replace(/\S*[\\/]\S*/g, '');                                   // anything with a slash: a path or a URL
  t = t.replace(/\b[\w-]+(?:\.[\w-]+)*\.[A-Za-z][A-Za-z0-9]{0,6}(?::\d+(?:-\d+)?)?\b/g, '');   // a file name, with its line
  t = t.replace(/\b(?:lines?|L)\s*\d+(?:\s*(?:-|to|and)\s*\d+)?\b/gi, '').replace(/:\d+\b/g, '').replace(/#L\d+/g, '');
  t = t.replace(/\(\s*\)|\[\s*\]/g, '').replace(/\s+([,.;:)])/g, '$1').replace(/\s{2,}/g, ' ').replace(/^[\s,.;:-]+|[\s,;:-]+$/g, '').trim();
  if (t.length > max) t = t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return t;
}

/** Item 11: why the review is not finished, or '' when every stage it needs finished. */
export function unfinished({ plan, stages, findings }) {
  if (!plan) return 'the plan stage (the level and what runs) did not finish';
  const bad = stages.find((s) => !s.end || s.status !== 'done');
  if (bad) return `the stage "${bad.name}" ${!bad.end ? 'did not end' : bad.status === 'stopped' ? 'was stopped' : 'failed'}`;
  const reviewers = stages.filter((s) => s.kind === 'reviewer').length;
  if (reviewers < (plan.reviewers || 1)) return `the reviewer stage did not finish (${reviewers} of ${plan.reviewers} reviewers)`;
  if (!findings) return 'the findings stage did not finish (no findings were recorded)';
  const v = verdictOf(findings);
  if (v.codeOnly.length) return `the checking session of ${v.codeOnly.map((f) => f.id).join(', ')} did not finish`;
  return '';
}

/**
 * The reply and the full report. { ok, lines, report }: ok false is an unfinished review (no verdict in the lines).
 * `plan`: review-plan.json; `stages`: review-stages.json's; `findings`: the findings file's data, or null.
 */
export function buildReply({ plan, stages = [], findings = null } = {}) {
  const missing = unfinished({ plan, stages, findings });
  const level = plan ? plan.level : '';
  const levelWhy = plan ? `${plan.level} review: ${plan.plainWhy}` : '';
  const times = timeLines(stages, level);
  let lines;
  let ok = true;
  if (missing) {
    ok = false;
    lines = [`Review not finished: ${missing}.`, 'No verdict is posted until every stage finishes.', ...(levelWhy ? [`Level: ${levelWhy}.`] : []), 'Details: in the review notes folder.'];
  } else {
    const v = verdictOf(findings);
    const closed = v.closed.length ? `; ${v.closed.length} closed by ${[...new Set(v.closed.map((f) => `#${f.closedBy.pr}`))].join(', ')}, merge together or in order` : '';
    const why = v.blockers.length
      ? `${v.blockers.length === 1 ? 'one bug' : `${v.blockers.length} bugs`} confirmed by a checking session or a failing test${closed}`
      : `no open bug${closed}${v.dismissed.length ? `; ${v.dismissed.length} dismissed by a checking session` : ''}`;
    const first = v.blockers[0];
    lines = [
      `Verdict: ${v.verdict} (${levelWhy}).`,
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
  if (cmd === 'times') return { code: 0, out: timeLines(readStages(notes), plan ? plan.level : '').join('\n') };
  if (cmd === 'reply' && o.findings) {
    const findings = fs.existsSync(o.findings) ? readFindings(o.findings) : null;
    const r = buildReply({ plan, stages: readStages(notes), findings });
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
