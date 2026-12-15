#!/usr/bin/env node
// series.mjs — the PRs of one split task as a series: the fixed block at the top of every PR text, its update in the
// earlier PRs, and the check that a later PR of the series really closes a review finding.
//
// 2026-12-15 (owner, 1.5.0 item 49): "A reviewer judged PR 1 of a three-PR task alone and said "do not merge" for two
// faults that PR 3 of the same task removes. Nothing told it the task was split. Rule:
// - For a split task, Sanad writes a fixed block at the top of every PR text: "PR k of N", the links of the other PRs of
//   the series (or "not opened yet"), and one line for each thing left to another PR of the series, naming which. When a
//   later PR of the series opens, the tool updates this block in the earlier PRs' texts and gives the owner the one
//   command that posts the change.
// - The reviewer reads the block. A finding that the block assigns to another PR of the series is checked against that
//   PR's real diff: when the diff removes or fixes it, the finding is reported as "closed by PR #x; merge together or in
//   order" and does not make the verdict "do not merge" by itself. When that PR does not exist yet or its diff does not
//   close the finding, the finding stays a blocker, with one line saying so. The reviewer never takes the block's word
//   without the diff."
//
// The series is the saved split (split.mjs: <notes>/split.json, PRs and the PR of each ticket line) and the addresses of
// the PRs opened so far: <notes>/series.json = { "urls": { "1": "https://github.com/<owner>/<repo>/pull/<n>", … } }.
//
//   node series.mjs --notes <dir> [--pr K]
//       prints the block of PR K (default: the current PR of split.json).
//   node series.mjs opened --notes <dir> --pr K --url https://github.com/<owner>/<repo>/pull/<n>
//       saves PR K's address. When an earlier PR of the series is open, its block is out of date: prints the one command
//       that posts the change (`post`), for the owner to run.
//   node series.mjs post --notes <dir>
//       for each opened PR of the series: reads its text from GitHub, puts the block of now in place of the old one (or
//       at the top), and writes the text back when it changed. Run by the owner: it changes PR texts on GitHub.
//   node series.mjs closes --repo <repo> --pr https://github.com/<owner>/<repo>/pull/<n> --by <m> --where <file:line> [--head <ref>]
//       the check behind "closed by": reads PR #n's text from GitHub, takes its series block, and asks GitHub for PR #m's
//       real diff. Closed only in the plain certain case: PR #m is an opened PR of the series in that block, and its diff
//       deletes the finding's file or removes or changes the finding's own line (the line at <file:line> in <repo> at
//       --head, default HEAD, matched by its text, so a line moved by earlier PRs still matches). Anything else keeps
//       the finding a blocker, with one line saying why: no block, PR #m not opened or not in the block, or a diff that
//       does not touch that line. A line too short to be told apart (under 12 letters or digits, such as "}" or
//       "return null;") is never matched: name the longer line of the same fault.
//       Exit 0: CLOSED BY. 1: BLOCKER STAYS. 2: usage.
// GitHub is asked through the GitHub CLI (`gh`); tests name a script in SANAD_GH (pr-watch.mjs gh).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { readLines, droppedOf } from './check-ticket-lines.mjs';
import { readSplit } from './split.mjs';
import { gh } from './pr-watch.mjs';

export const SERIES_FILE = 'series.json';
export const OPEN = '<!-- sanad-series -->';
export const CLOSE = '<!-- /sanad-series -->';
export const PR_URL = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)$/;
// A line with fewer letters or digits than this is never matched in another PR's diff ("}", "return null;").
export const MIN_LINE = 12;
const slash = (p) => String(p).replace(/\\/g, '/');
const quote = (p) => `'${slash(p).replace(/'/g, `'\\''`)}'`;
const usage = (message) => Object.assign(new Error(message), { usage: true });
const readOr = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const one = (text) => String(text).replace(/\s+/g, ' ').replace(/<!--|-->/g, '').trim();

/** The saved addresses of the opened PRs: { "1": url, … }. */
export function readUrls(notes) {
  const text = readOr(path.join(notes, SERIES_FILE));
  if (text === null) return {};
  let rec;
  try { rec = JSON.parse(text); } catch { throw usage(`${slash(path.join(notes, SERIES_FILE))} is not JSON: save each opened PR again with "series.mjs opened"`); }
  const urls = rec && rec.urls && typeof rec.urls === 'object' ? rec.urls : {};
  return Object.fromEntries(Object.entries(urls).filter(([k, u]) => /^\d+$/.test(k) && PR_URL.test(String(u))));
}

/** The block of PR k of a split task, as lines, or null when the task is not split. */
export function seriesBlock(notes, k) {
  const split = readSplit(notes);
  if (!split) return null;
  const pr = k === undefined ? split.current : Number(k);
  if (!Number.isInteger(pr) || pr < 1 || pr > split.prs) throw usage(`--pr: PR ${k} is not one of PR 1..${split.prs}`);
  const urls = readUrls(notes);
  const rows = readLines(readOr(path.join(notes, 'lines.md')) || '');
  const out = [OPEN, `**This PR is PR ${pr} of ${split.prs} of one task.**`];
  for (let j = 1; j <= split.prs; j++) out.push(`- PR ${j} of ${split.prs}: ${j === pr ? 'this PR' : urls[j] || 'not opened yet'}`);
  const left = Object.entries(split.lines)
    .map(([t, j]) => ({ n: Number(String(t).slice(1)), j }))
    .filter(({ j }) => j > pr)
    .sort((a, b) => a.j - b.j || a.n - b.n);
  if (!left.length) out.push('Left to another PR of this task: none');
  else {
    out.push('Left to another PR of this task:');
    for (const { n, j } of left) {
      const row = rows[n - 1] || '';
      const d = droppedOf(row);
      out.push(`- T${n} → PR ${j} of ${split.prs}${urls[j] ? ` (${urls[j]})` : ' (not opened yet)'}: ${one(d ? d.text : row.replace(/^T\d+:\s*/i, ''))}`);
    }
  }
  out.push(CLOSE);
  return out;
}

/** The block of a text, as { from, to } line indexes (both markers), or null. Only the exact markers count. */
function blockAt(rows) {
  const from = rows.findIndex((l) => l.trimEnd() === OPEN);
  const to = from < 0 ? -1 : rows.findIndex((l, i) => i > from && l.trimEnd() === CLOSE);
  return from < 0 || to < 0 ? null : { from, to };
}

/** A PR text with `block` (lines) in place of its old block, or at the top when it has none. */
export function withBlock(text, block) {
  const nl = String(text || '').includes('\r\n') ? '\r\n' : '\n';
  const rows = String(text || '').split(/\r?\n/);
  const at = blockAt(rows);
  if (at) return [...rows.slice(0, at.from), ...block, ...rows.slice(at.to + 1)].join(nl);
  return [...block, '', ...rows].join(nl).replace(/(\r?\n)+$/, '') + nl;
}

/** True when the text opens with exactly this block (blank lines before it allowed). */
export function opensWith(text, block) {
  const rows = String(text || '').split(/\r?\n/);
  const first = rows.findIndex((l) => l.trim());
  return first >= 0 && block.every((l, i) => (rows[first + i] || '').trimEnd() === l);
}

/** The PRs listed in a text's block: [{ k, prs, self, url, number, owner, repo }] (self: "this PR"; url null: not opened yet or this PR). */
export function readBlock(text) {
  const rows = String(text || '').split(/\r?\n/);
  const at = blockAt(rows);
  if (!at) return null;
  const list = [];
  for (const row of rows.slice(at.from + 1, at.to)) {
    const m = /^- PR (\d+) of (\d+): (\S+.*)$/.exec(row.trim());
    if (!m) continue;
    const u = PR_URL.exec(m[3].trim());
    list.push({ k: Number(m[1]), prs: Number(m[2]), self: m[3].trim() === 'this PR', url: u ? m[3].trim() : null, number: u ? Number(u[3]) : null, owner: u ? u[1] : null, repo: u ? u[2] : null });
  }
  return list;
}

function saveUrl(notes, k, url) {
  const file = path.join(notes, SERIES_FILE);
  const urls = readUrls(notes);
  urls[String(k)] = url;
  fs.writeFileSync(file, JSON.stringify({ urls }, null, 2) + '\n');
}

const here = path.dirname(fileURLToPath(import.meta.url));
const postCommand = (notes) => `node ${quote(path.join(here, 'series.mjs'))} post --notes ${quote(path.resolve(notes))}`;

export function opened({ notes, pr, url }) {
  const split = readSplit(notes);
  if (!split) throw usage(`no split task in ${slash(notes)} (no split.json): a series is a split task (split.mjs)`);
  const k = Number(pr);
  if (!Number.isInteger(k) || k < 1 || k > split.prs) throw usage(`--pr: PR ${pr} is not one of PR 1..${split.prs}`);
  if (!PR_URL.test(String(url || ''))) throw usage('--url: the PR\'s address, https://github.com/<owner>/<repo>/pull/<n>');
  saveUrl(notes, k, String(url));
  const urls = readUrls(notes);
  const earlier = Object.keys(urls).map(Number).filter((j) => j !== k).sort((a, b) => a - b);
  const out = [`SERIES: PR ${k} of ${split.prs} opened: ${url}`];
  if (!earlier.length) { out.push('SERIES: no other PR of the series is open; nothing to update'); return out; }
  out.push(`SERIES: the block in the text of ${earlier.map((j) => `PR ${j} (${urls[j]})`).join(', ')} is out of date. The one command that posts the change, for the owner:`);
  out.push(postCommand(notes));
  return out;
}

export function post({ notes }) {
  const split = readSplit(notes);
  if (!split) throw usage(`no split task in ${slash(notes)} (no split.json)`);
  const urls = readUrls(notes);
  const out = [];
  let failed = 0;
  for (const j of Object.keys(urls).map(Number).sort((a, b) => a - b)) {
    const [, owner, repo, n] = PR_URL.exec(urls[j]);
    const api = `repos/${owner}/${repo}/pulls/${n}`;
    const got = gh(notes, ['api', api, '--jq', '.body']);
    if (!got.ok) { failed++; out.push(`SERIES NOT POSTED: PR ${j} (#${n}) — could not read its text: ${one(got.err).slice(0, 200)}`); continue; }
    // gh prints the text with a line end of its own: trailing line ends never count as a change.
    const body = got.out.replace(/(?:\r?\n)+$/, '');
    const next = withBlock(body, seriesBlock(notes, j)).replace(/(?:\r?\n)+$/, '');
    if (next === body) { out.push(`SERIES: PR ${j} (#${n}) is up to date`); continue; }
    const file = path.join(notes, `series-pr-${n}.md`);
    fs.writeFileSync(file, next + '\n');
    const put = gh(notes, ['api', '-X', 'PATCH', api, '-F', `body=@${file}`, '--jq', '.number']);
    if (!put.ok) { failed++; out.push(`SERIES NOT POSTED: PR ${j} (#${n}) — ${one(put.err).slice(0, 200)}`); continue; }
    out.push(`SERIES POSTED: PR ${j} (#${n}) has the block of now`);
  }
  if (!out.length) out.push('SERIES: no opened PR is saved (series.mjs opened)');
  return { out, failed };
}

/** The lines a unified diff removes, per old path, and the paths it deletes. */
export function removedLines(diff) {
  const removed = new Map(), deleted = new Set();
  let file = null, del = false;
  for (const raw of String(diff || '').split(/\r?\n/)) {
    if (raw.startsWith('diff --git ')) { file = null; del = false; continue; }
    if (raw.startsWith('--- ')) { const p = raw.slice(4).trim(); file = p === '/dev/null' ? null : p.replace(/^a\//, ''); continue; }
    if (raw.startsWith('+++ ')) { del = raw.slice(4).trim() === '/dev/null'; if (del && file) deleted.add(file); continue; }
    if (file && raw.startsWith('-')) {
      if (!removed.has(file)) removed.set(file, []);
      removed.get(file).push(raw.slice(1));
    }
  }
  return { removed, deleted };
}

const letters = (s) => (String(s).match(/[\p{L}\p{N}]/gu) || []).length;

/** The verdict of a "closed by" claim, from the texts GitHub and git gave. Pure: the tests call it as well. */
export function judgeClose({ thisPr, by, where, line, body, diff, diffErr }) {
  const stays = (why) => ({ closed: false, line: `BLOCKER STAYS: ${where} — ${why}` });
  const list = readBlock(body);
  if (!list) return stays(`PR #${thisPr.number}'s text has no series block, so no other PR is known to close it`);
  const sib = list.find((p) => p.number === by && p.owner === thisPr.owner && p.repo === thisPr.repo);
  if (!sib) return stays(`PR #${by} is not an opened PR of this series in PR #${thisPr.number}'s block (not opened yet, or not of this task)`);
  if (diffErr) return stays(`PR #${by}'s diff could not be read (${one(diffErr).slice(0, 160)}); the block's word alone closes nothing`);
  const file = slash(where.file);
  const { removed, deleted } = removedLines(diff);
  if (deleted.has(file)) return { closed: true, lines: closedLines({ thisPr, by, where, sib, list, how: `PR #${by}'s diff deletes ${file}` }) };
  if (letters(line) < MIN_LINE) return stays(`the line at ${where} ("${one(line)}") is too short to be told apart in another diff; name the longer line of the same fault`);
  const hit = (removed.get(file) || []).some((r) => r.trim() === String(line).trim());
  if (!hit) return stays(`PR #${by}'s diff does not remove or change this line ("${one(line).slice(0, 120)}"), so it does not close the finding`);
  return { closed: true, lines: closedLines({ thisPr, by, where, sib, list, how: `PR #${by}'s diff removes or changes this line ("${one(line).slice(0, 120)}")` }) };
}

function closedLines({ thisPr, by, where, sib, list, how }) {
  const mine = list.find((p) => p.self);
  const first = mine && mine.k < sib.k ? `PR #${thisPr.number} (PR ${mine.k} of ${sib.prs})` : `PR #${by} (PR ${sib.k} of ${sib.prs})`;
  const then = mine && mine.k < sib.k ? `PR #${by} (PR ${sib.k} of ${sib.prs})` : `PR #${thisPr.number}${mine ? ` (PR ${mine.k} of ${sib.prs})` : ''}`;
  return [
    `CLOSED BY PR #${by}: ${where.file}:${where.n} — closed by PR #${by}; merge together or in order`,
    `MERGE ORDER: merge them together, or in order: ${first}, then ${then}`,
    `CHECKED: ${how}`,
  ];
}

export function parseWhere(text) {
  const m = /^(.+):(\d+)$/.exec(String(text || '').trim());
  if (!m || Number(m[2]) < 1) throw usage('--where: the finding\'s place, <file>:<line> (the line at the reviewed commit)');
  return { file: slash(m[1]).replace(/^\.\//, ''), n: Number(m[2]) };
}

export function closes({ repo, pr, by, where, head = 'HEAD' }) {
  const u = PR_URL.exec(String(pr || ''));
  if (!u) throw usage('--pr: this PR\'s address, https://github.com/<owner>/<repo>/pull/<n>');
  const m = Number(String(by || '').replace(/^#/, ''));
  if (!Number.isInteger(m) || m < 1) throw usage('--by: the number of the PR of the series that closes the finding');
  const w = parseWhere(where);
  const thisPr = { owner: u[1], repo: u[2], number: Number(u[3]) };
  let text;
  try { text = execFileSync('git', ['show', `${head}:${w.file}`], { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }); }
  catch { throw usage(`--where: ${w.file} is not in ${slash(repo)} at ${head}`); }
  const line = text.split(/\r?\n/)[w.n - 1];
  if (line === undefined) throw usage(`--where: ${w.file} has no line ${w.n} at ${head}`);
  const where2 = { ...w, toString: () => `${w.file}:${w.n}` };
  const got = gh(repo, ['api', `repos/${thisPr.owner}/${thisPr.repo}/pulls/${thisPr.number}`, '--jq', '.body']);
  if (!got.ok) return { closed: false, line: `BLOCKER STAYS: ${where2} — PR #${thisPr.number}'s text could not be read (${one(got.err).slice(0, 160)})` };
  const list = readBlock(got.out);
  const sib = list && list.find((p) => p.number === m && p.owner === thisPr.owner && p.repo === thisPr.repo);
  const diff = sib ? gh(repo, ['api', '-H', 'Accept: application/vnd.github.v3.diff', `repos/${thisPr.owner}/${thisPr.repo}/pulls/${m}`]) : { ok: true, out: '' };
  return judgeClose({ thisPr, by: m, where: where2, line, body: got.out, diff: diff.out, diffErr: diff.ok ? '' : (diff.err || 'no answer') });
}

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw usage(`${a} needs a value`);
      o[a.slice(2)] = v; i++;
    } else o._.push(a);
  }
  return o;
}

export const USAGE = 'Usage: series.mjs --notes <dir> [--pr K]\n       series.mjs opened --notes <dir> --pr K --url https://github.com/<owner>/<repo>/pull/<n>\n       series.mjs post --notes <dir>\n       series.mjs closes --repo <repo> --pr https://github.com/<owner>/<repo>/pull/<n> --by <m> --where <file:line> [--head <ref>]';

export function main(argv, print = (s) => process.stdout.write(s + '\n')) {
  try {
    const o = args(argv);
    const cmd = o._[0] || 'show';
    if (cmd === 'closes') {
      if (!o.repo) throw usage('--repo <repo> is needed');
      const r = closes({ repo: o.repo, pr: o.pr, by: o.by, where: o.where, head: o.head || 'HEAD' });
      for (const l of r.closed ? r.lines : [r.line]) print(l);
      return r.closed ? 0 : 1;
    }
    if (!o.notes) throw usage('--notes <dir> is needed');
    if (cmd === 'show') {
      const block = seriesBlock(o.notes, o.pr);
      if (!block) { print(`SERIES: no split task in ${slash(o.notes)} (no split.json): no block`); return 0; }
      for (const l of block) print(l);
      return 0;
    }
    if (cmd === 'opened') { for (const l of opened({ notes: o.notes, pr: o.pr, url: o.url })) print(l); return 0; }
    if (cmd === 'post') { const r = post({ notes: o.notes }); for (const l of r.out) print(l); return r.failed ? 1 : 0; }
    throw usage(`unknown command: ${cmd}`);
  } catch (e) {
    if (!e.usage) throw e;
    print(`SERIES: ${e.message}`);
    print(USAGE);
    return 2;
  }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
