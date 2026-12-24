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
//   node series.mjs closes --repo <repo> --pr https://github.com/<owner>/<repo>/pull/<n> --by <m> --where <file:line>
//                          [--combined <tree> --result gone|still [--how "<what the recheck read>"]]
//       the check behind "closed by".
//       2026-12-16 (Codex review PR 113, family 27; owner update): a sibling PR never closes a finding by itself, and diff
//       text never closes one (a reindent, a moved line or a header inside a hunk closed findings it did not fix). Only a
//       recheck of the finding on the combined code (this PR and PR #m applied together) can, run by the reviewer itself.
//       The tool reads PR #n and PR #m from GitHub (`gh api repos/<o>/<r>/pulls/<n>`: text, state, head commit). Closed
//       only in the plain certain case: PR #n's series block lists PR #m as opened; GitHub says PR #m is open; both head
//       commits are in <repo>; `git merge-tree --write-tree` combines them with no conflict; and --combined names that
//       very tree with --result gone (and --how). Without --combined/--result, the line names the combined tree for the
//       reviewer to recheck itself (`git show <tree>:<path>`), then run this again with the result. Anything else (no
//       block, not in it, PR #m closed, merged or unknown, a head missing here, a conflict, a recheck of other code, or
//       the fault still there) keeps the finding a blocker, with one line saying why.
//       Exit 0: CLOSED BY. 1: BLOCKER STAYS. 2: usage.
// GitHub is asked through the GitHub CLI (`gh`); tests name a script in SANAD_GH (pr-watch.mjs gh).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { readLines, droppedOf } from './check-ticket-lines.mjs';
import { readSplit } from './split.mjs';
import { gh } from './pr-watch.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `series.mjs — the PRs of one split task as a series: the block at the top of every PR text, its update, and the "closed by" check.
Usage: node series.mjs --notes <dir> [--pr K]     prints the block of PR K (default: the current PR of split.json)
       node series.mjs opened --notes <dir> --pr K --url https://github.com/<owner>/<repo>/pull/<n>   saves PR K's address
       node series.mjs post --notes <dir>         puts the block of now in each opened PR's text on GitHub (run by the owner)
       node series.mjs closes --repo <repo> --pr https://github.com/<owner>/<repo>/pull/<n> --by <m> --where <file:line>
            [--combined <tree> --result gone|still --how "<what the recheck read>"]   the check behind "closed by"
Exit 0: done (closes: closed by). 1: closes: the finding stays a blocker. 2: usage error.
Example: node {script} opened --notes /work/notes/shop-142 --pr 1 --url https://github.com/acme/shop/pull/77`);

export const SERIES_FILE = 'series.json';
export const OPEN = '<!-- sanad-series -->';
export const CLOSE = '<!-- /sanad-series -->';
export const PR_URL = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)$/;
const GIT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const slash = (p) => String(p).replace(/\\/g, '/');
const quote = (p) => `'${slash(p).replace(/'/g, `'\\''`)}'`;
const usage = (message) => Object.assign(new Error(message), { usage: true });
const readOr = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const one = (text) => String(text).replace(/\s+/g, ' ').replace(/<!--|-->/g, '').trim();

/** The saved addresses of the opened PRs: { "1": url, … }. */
// 2026-12-16 (Codex review PR 113, family 23, round 2): read strictly. An entry that is not "<PR number>": "<PR address>"
// (a PR number of 1.., of the split's PRs when `prs` is given) makes the whole file an error naming it; it is never
// dropped, so a broken address never reads as "not opened yet".
export function readUrls(notes, prs) {
  const file = slash(path.join(notes, SERIES_FILE));
  // Round 2: only a missing file is "nothing opened yet"; any other read error is said.
  let text;
  try { text = fs.readFileSync(path.join(notes, SERIES_FILE), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw usage(`${file} could not be read (${e.code || e.message})`); }
  const again = 'save each opened PR again with "series.mjs opened", or delete the file';
  let rec;
  try { rec = JSON.parse(text); } catch { throw usage(`${file} is not JSON: ${again}`); }
  const plain = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
  if (!plain(rec) || !plain(rec.urls)) throw usage(`${file} holds no "urls" map: ${again}`);
  const urls = Object.values(rec.urls);
  const bad = Object.entries(rec.urls).filter(([k, u]) => !/^[1-9]\d*$/.test(k) || (prs !== undefined && Number(k) > prs) || typeof u !== 'string' || !PR_URL.test(u) || urls.indexOf(u) !== urls.lastIndexOf(u));
  if (bad.length) throw usage(`${file} holds an entry that is not "<PR number>": "<PR address>"${prs !== undefined ? ` for PR 1..${prs}` : ''}: ${bad.map(([k, u]) => `${k}=${JSON.stringify(u)}`).join(', ')}; ${again}`);
  return { ...rec.urls };
}

/** The block of PR k of a split task, as lines, or null when the task is not split. */
// 2026-12-16 (Codex review PR 113, family 23): the split counts only through readSplit: null (no split.json, or its lines
// restored) is no split; a split.json that exists but is bad throws, and the throw reaches the caller, never "not split".
export function seriesBlock(notes, k) {
  const split = readSplit(notes);
  if (!split || split.restored) return null;
  const pr = k === undefined ? split.current : Number(k);
  if (!Number.isInteger(pr) || pr < 1 || pr > split.prs) throw usage(`--pr: PR ${k} is not one of PR 1..${split.prs}`);
  const urls = readUrls(notes, split.prs);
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
    list.push({ k: Number(m[1]), prs: Number(m[2]), self: m[3].trim() === 'this PR', text: m[3].trim(), url: u ? m[3].trim() : null, number: u ? Number(u[3]) : null, owner: u ? u[1] : null, repo: u ? u[2] : null });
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
  if (!split || split.restored) throw usage(`no split task in ${slash(notes)} (no split.json, or its lines restored): a series is a split task (split.mjs)`);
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
  if (!split || split.restored) throw usage(`no split task in ${slash(notes)} (no split.json, or its lines restored)`);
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

// 2026-12-16 (Codex review PR 113, family 27; owner update): the diff-text match (removedLines, judgeClose) is gone. A
// trimmed text match against any removed line of the file closed findings a reindent, a moved line or a "--- " line
// inside a hunk only seemed to fix, and it never asked whether the sibling PR was still open. What closes a finding now is
// the reviewer's own recheck of it on the combined code of now, below.

/** One PR as GitHub gives it: { ok, body, state: open|closed|merged|unknown, head } or { ok: false, err }. */
function readPrJson(repo, owner, name, n) {
  const got = gh(repo, ['api', `repos/${owner}/${name}/pulls/${n}`]);
  if (!got.ok) return { ok: false, err: one(got.err || 'no answer').slice(0, 160) };
  let pr;
  try { pr = JSON.parse(got.out); } catch { return { ok: false, err: 'GitHub did not answer with the PR as JSON' }; }
  if (!pr || typeof pr !== 'object' || Array.isArray(pr)) return { ok: false, err: 'GitHub did not answer with the PR' };
  const head = pr.head && typeof pr.head.sha === 'string' ? pr.head.sha.trim().toLowerCase() : '';
  const state = pr.merged === true || (typeof pr.merged_at === 'string' && pr.merged_at) ? 'merged' : pr.state === 'open' ? 'open' : pr.state === 'closed' ? 'closed' : 'unknown';
  return { ok: true, body: typeof pr.body === 'string' ? pr.body : '', state, head: GIT_ID.test(head) ? head : '' };
}

const git = (repo, args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
const hasCommit = (repo, id) => git(repo, ['cat-file', '-e', `${id}^{commit}`]).status === 0;

/** The combined code of two commits, as git merges them (no work tree, no ref): { tree } | { conflict: true } | { err }. */
export function combinedTree(repo, a, b) {
  const r = git(repo, ['merge-tree', '--write-tree', '--no-messages', a, b]);
  const first = String(r.stdout || '').split(/\r?\n/)[0].trim();
  if (r.status === 0 && GIT_ID.test(first)) return { tree: first };
  if (r.status === 1) return { conflict: true };
  return { err: one(r.stderr || (r.error && r.error.message) || `git merge-tree ended with ${r.status}`).slice(0, 160) };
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

export const RESULTS = ['gone', 'still'];

/**
 * The check behind "closed by" (see the head of this file). { repo, pr (this PR's address), by (the sibling's number),
 * where (file:line), combined (the tree the reviewer rechecked), result (gone|still), how }. Returns { closed: true,
 * combined, heads: { pr, by }, lines } or { closed: false, line }. A usage error throws.
 */
export function closes({ repo, pr, by, where, combined = '', result = '', how = '' }) {
  const u = PR_URL.exec(String(pr || ''));
  if (!u) throw usage('--pr: this PR\'s address, https://github.com/<owner>/<repo>/pull/<n>');
  const m = Number(String(by || '').replace(/^#/, ''));
  if (!Number.isInteger(m) || m < 1) throw usage('--by: the number of the PR of the series that may close the finding');
  const w = parseWhere(where);
  const res = String(result || '').trim().toLowerCase(), tree = String(combined || '').trim().toLowerCase();
  if (Boolean(res) !== Boolean(tree)) throw usage('--combined <tree> and --result gone|still go together: they record your recheck of the finding on the combined code');
  if (res && !RESULTS.includes(res)) throw usage(`--result: gone or still (what your recheck on the combined code found), not "${result}"`);
  if (tree && !GIT_ID.test(tree)) throw usage('--combined: the git tree of the combined code, as the BLOCKER STAYS line names it');
  if (res === 'gone' && !String(how || '').trim()) throw usage('--result gone needs --how "<what you read in the combined code that shows the fault gone>"');
  const thisPr = { owner: u[1], repo: u[2], number: Number(u[3]) };
  const n = thisPr.number, both = `PR #${n} and PR #${m}`;
  const stays = (why) => ({ closed: false, line: `BLOCKER STAYS: ${w.file}:${w.n} — ${why}` });
  // 2026-12-16 (Codex review PR 113, family 27, round 2): this PR is never its own sibling, whatever its block lists.
  if (m === n) return stays(`PR #${m} is this PR: a PR never closes its own finding`);
  const me = readPrJson(repo, thisPr.owner, thisPr.repo, n);
  if (!me.ok) return stays(`PR #${n}'s text could not be read (${me.err})`);
  const list = readBlock(me.body);
  if (!list) return stays(`PR #${n}'s text has no series block, so no other PR is known to close it`);
  // Round 2 recheck: a whole series only: every PR of 2 or more once, by its number, and this PR one of them. Round 4: every
  // PR address once too (this PR's own included): a block that lists #12 at two places is no whole series.
  const prs = list.length ? list[0].prs : 0;
  // Round 4 recheck: a row's PR is read from any GitHub PR link in it (a link into the PR's page, a trailing slash, any case).
  const prOf = (p) => { const x = /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?!\d)/i.exec(p.text || ''); return x ? `${x[1]}/${x[2]}#${Number(x[3])}` : ''; };
  const ids = list.map((p) => (p.self ? `${thisPr.owner}/${thisPr.repo}#${n}` : prOf(p))).filter(Boolean).map((x) => x.toLowerCase());
  if (prs < 2 || list.length !== prs || list.some((p) => p.prs !== prs || p.k < 1 || p.k > prs) || new Set(list.map((p) => p.k)).size !== prs || list.filter((p) => p.self).length !== 1 || new Set(ids).size !== ids.length) {
    return stays(`PR #${n}'s text has no whole series block (every PR of the series once, this PR one of them), so no other PR is known to close it`);
  }
  const sib = list.find((p) => !p.self && p.number === m && p.owner === thisPr.owner && p.repo === thisPr.repo);
  if (!sib) return stays(`PR #${m} is not an opened PR of this series in PR #${n}'s block (not opened yet, or not of this task)`);
  const other = readPrJson(repo, thisPr.owner, thisPr.repo, m);
  if (!other.ok) return stays(`PR #${m}'s state could not be read (${other.err}); only an open sibling PR, with the finding rechecked on the combined code, can close it`);
  if (other.state !== 'open') return stays(`PR #${m} is ${other.state}, not open: only a recheck with an open sibling PR can close a finding`);
  if (!me.head || !other.head) return stays(`GitHub gave no head commit for PR #${me.head ? m : n}, so the combined code cannot be made`);
  const missing = [[n, me.head], [m, other.head]].filter(([, id]) => !hasCommit(repo, id));
  if (missing.length) return stays(`the head commit of ${missing.map(([k, id]) => `PR #${k} (${id.slice(0, 12)})`).join(' and ')} is not in ${slash(repo)}: fetch it yourself (git -C ${quote(repo)} fetch origin ${missing.map(([k]) => `pull/${k}/head`).join(' ')}), then run this again`);
  const c = combinedTree(repo, me.head, other.head);
  if (c.conflict) return stays(`${both} conflict, so there is no combined code to recheck: they cannot be merged together as they are`);
  if (!c.tree) return stays(`the combined code of ${both} could not be made (${c.err})`);
  if (!res) return { ...stays(`PR #${m} is open and may fix it, but no recheck on the combined code is recorded: recheck the finding yourself on the combined code (${both} applied together), git tree ${c.tree} — read a file of it with git -C ${quote(repo)} show ${c.tree}:<path> — then run this again with --combined ${c.tree} --result gone|still --how "<what you read>"`), combined: c.tree };
  if (tree !== c.tree) return stays(`the recheck was on ${tree}, but the combined code of ${both} now is git tree ${c.tree} (a PR moved): recheck it again there`);
  if (res === 'still') return stays(`the recheck on the combined code (git tree ${c.tree}) found the fault still there`);
  // 2026-12-16 (Codex review PR 114, family 49): the two heads the recheck read, so a findings record of another commit of
  // this PR never takes the closure (pr-findings.mjs).
  return { closed: true, combined: c.tree, heads: { pr: me.head, by: other.head }, lines: closedLines({ thisPr, by: m, where: w, sib, list, how: `the recheck on the combined code (git tree ${c.tree}: PR #${n} at ${me.head.slice(0, 12)} with PR #${m} at ${other.head.slice(0, 12)}) found the fault gone: ${one(how).slice(0, 200)}` }) };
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

export const USAGE = 'Usage: series.mjs --notes <dir> [--pr K]\n       series.mjs opened --notes <dir> --pr K --url https://github.com/<owner>/<repo>/pull/<n>\n       series.mjs post --notes <dir>\n       series.mjs closes --repo <repo> --pr https://github.com/<owner>/<repo>/pull/<n> --by <m> --where <file:line> [--combined <tree> --result gone|still --how "<what the recheck read>"]';

export function main(argv, print = (s) => process.stdout.write(s + '\n')) {
  try {
    const o = args(argv);
    const cmd = o._[0] || 'show';
    if (cmd === 'closes') {
      if (!o.repo) throw usage('--repo <repo> is needed');
      const r = closes({ repo: o.repo, pr: o.pr, by: o.by, where: o.where, combined: o.combined || '', result: o.result || '', how: o.how || '' });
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
