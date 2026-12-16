import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, families 25 and 24, follow-ups): the helpers that read check lines and ticket lines
// follow the two approved rules.
// Family 25: a check line set aside for another PR keeps its C number, and no tool asks a tag, a place or evidence for it
// (places.mjs, plan-places.mjs, siblings.mjs).
// F30: a `[set aside: PR k of N]` mark on a ticket line counts only when the saved split maps that line to PR k, k is not
// the current PR and N is the split's PR count (siblings.mjs, linked-tickets.mjs).
// Family 24: only the current split PR's review pins count (note-check.mjs newestPin; a pin with no `pr` is PR 1's).
// Every folder is a temp folder of this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-aside-helpers-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'empty.gitconfig'), '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
let count = 0;
const folder = (name) => { const d = path.join(root, `${name}-${++count}`); fs.mkdirSync(d, { recursive: true }); return d; };
const write = (dir, name, text) => fs.writeFileSync(path.join(dir, name), text);
const placesText = (repo, rows) => [`# Places`, '', `Repo: ${repo.replace(/\\/g, '/')}`, 'Names: dueLabel', '',
  ...rows.map(([n, file, outcome]) => `P${n} · dueLabel · ${file} · (file) · lines 1 → ${outcome}`), ''].join('\n');
const SET_ASIDE_REASON = 'none: set aside for a later part of this split task';

test('[family 25] places.mjs --check: a set-aside C number closes no place of this PR; a live one still does', () => {
  const dir = folder('places');
  write(dir, 'places.md', placesText(dir, [[1, 'src/a.mjs', 'C2'], [2, 'src/b.mjs', 'C1'], [3, 'src/c.mjs', 'C3']]));
  write(dir, 'check.md', '- [T1] one line of this PR\n- [set aside: PR 2 of 2] [T2] a line of the later PR\n- [T1] [change] another line of this PR\n');
  // Round 2 (family 23): the mark counts only with the saved split that holds T2 for PR 2.
  write(dir, 'lines.md', 'T1. One line.\nT2. [set aside: PR 2 of 2] A later line.\n');
  write(dir, 'split.json', JSON.stringify({ prs: 2, current: 1, lines: { T1: 1, T2: 2 } }));
  const r = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--check', path.join(dir, 'places.md'), '--check-lines', path.join(dir, 'check.md')], { encoding: 'utf8', env, windowsHide: true });
  const open = r.stdout.split(/\r?\n/).filter((l) => l.startsWith('OPEN:'));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(open.length, 1, r.stdout);
  assert.match(open[0], /^OPEN: P1 · dueLabel · src\/a\.mjs · \(file\) — C2 is set aside for another PR of this split task/);
  assert.match(r.stdout, /^PLACES: 3 place\(s\), 1 open$/m);
  // The split's own advice closes it.
  write(dir, 'places.md', placesText(dir, [[1, 'src/a.mjs', SET_ASIDE_REASON], [2, 'src/b.mjs', 'C1'], [3, 'src/c.mjs', 'C3']]));
  const ok = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--check', path.join(dir, 'places.md'), '--check-lines', path.join(dir, 'check.md')], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

test('[family 25] plan-places: a place closed only by a set-aside C number keeps the plan open and is asked nothing; marking a line keeps its hash', async () => {
  const { savePlan, planFacts } = await import('../scripts/plan-places.mjs');
  const dir = folder('plan');
  write(dir, 'check.md', '- [T1] one line of this PR\n- [T2] a line of the later PR\n');
  write(dir, 'places.md', placesText(dir, [[1, 'src/a.mjs', 'C1'], [2, 'src/b.mjs', 'C2']]));
  savePlan(dir);
  // The split marks C2 for PR 2; P2 follows the split's advice; P3 is new and names only the set-aside C2; P4 names C1.
  write(dir, 'check.md', '- [T1] one line of this PR\n- [set aside: PR 2 of 2] [T2] a line of the later PR\n');
  write(dir, 'places.md', placesText(dir, [[1, 'src/a.mjs', 'C1'], [2, 'src/b.mjs', SET_ASIDE_REASON], [3, 'src/c.mjs', 'C2'], [4, 'src/d.mjs', 'C1']]));
  // Round 2 (family 23): no split.json holds T2 for PR 2, so the typed mark counts for nothing: C2 is a normal line of this
  // PR and closes P3 (plan-places reading the saved split is a change of that file, outside this test's files).
  const f = planFacts(dir);
  assert.equal(f.closed, true, 'with no split.json, C2 is a normal line: P3 is closed by it');
  assert.deepEqual(f.asks, [], f.asks.join('\n'));
  // P3 to the split's advice: the plan closes, and its block names no set-aside C number.
  write(dir, 'places.md', placesText(dir, [[1, 'src/a.mjs', 'C1'], [2, 'src/b.mjs', SET_ASIDE_REASON], [3, 'src/c.mjs', SET_ASIDE_REASON], [4, 'src/d.mjs', 'C1']]));
  const g = planFacts(dir);
  assert.equal(g.closed, true);
  assert.ok(!g.block.some((l) => /C2/.test(l)), g.block.join('\n'));
  assert.deepEqual(g.asks, [], 'C1 kept its words: P4 closed with it is no addition');
});

function gitRepo() {
  const repo = folder('repo');
  execFileSync('git', ['init', '-q', repo], { env, windowsHide: true });
  write(repo, 'a.mjs', 'export const dueLabel = 1;\n');
  return repo;
}

test('[family 25] siblings brief: a set-aside check line is not shown; the others keep their C numbers; no late NOTE for it', async () => {
  const siblings = await import('../scripts/siblings.mjs');
  const repo = gitRepo();
  const dir = folder('sib');
  write(dir, 'lines.md', 'T1. The order list shows the due date.\n');
  write(dir, 'check.md', '- [T1] one line of this PR\n- [set aside: PR 2 of 2] [T1] a line of the later PR\n- [T1] [change] another line of this PR\n');
  write(dir, 'places.md', placesText(repo, [[1, 'a.mjs', '']]));
  const b = siblings.writeBrief({ notes: dir, repo });
  const brief = fs.readFileSync(b.brief, 'utf8');
  assert.match(brief, /^- C1\. \[T1\] one line of this PR$/m);
  assert.match(brief, /^- C3\. \[T1\] \[change\] another line of this PR$/m);
  // Round 2 (family 23): no saved split holds this line for PR 2 (no split.json; T1 is no line of PR 2 anyway), so the typed
  // mark counts for nothing: C2 is a normal line, shown and asked, at its own number.
  assert.match(brief, /^- C2\. \[T1\] a line of the later PR$/m);
  const list = { checkHashes: [siblings.lineHash('[T1] one line of this PR'), siblings.lineHash('[T1] [change] another line of this PR')] };
  assert.deepEqual(siblings.lateCheckLines(list, fs.readFileSync(path.join(dir, 'check.md'), 'utf8')).map((c) => c.n), [2]);
});

test('[F30] siblings: a set-aside mark on a ticket line counts only when the saved split holds it', async () => {
  const siblings = await import('../scripts/siblings.mjs');
  const { saveSplit } = await import('../scripts/split.mjs');
  const dir = folder('sib-f30');
  const typed = 'T1. The order list shows the due date.\nT2. [set aside: PR 2 of 2] The export holds the due date.\n';
  write(dir, 'lines.md', typed);
  // No split.json: the typed mark is no set-aside; T2 is a live line of this task.
  assert.deepEqual(siblings.ticketRows(typed, dir).map((t) => [t.n, t.dropped]), [[1, false], [2, false]]);
  assert.deepEqual(siblings.sourcesOf(typed, '', dir).live.map((l) => l.n), [1, 2]);
  // Without the notes folder: the marks as written, as before.
  assert.deepEqual(siblings.ticketRows(typed).filter((t) => t.dropped).map((t) => t.n), [2]);
  // A saved split that maps T2 to PR 2 (PR 1 current): the mark counts.
  write(dir, 'lines.md', 'T1. The order list shows the due date.\nT2. The export holds the due date.\n');
  saveSplit({ notes: dir, prs: 2, current: 1, map: '1=T1;2=T2' });
  const marked = fs.readFileSync(path.join(dir, 'lines.md'), 'utf8');
  assert.deepEqual(siblings.ticketRows(marked, dir).filter((t) => t.setAside).map((t) => t.n), [2]);
  assert.deepEqual(siblings.sourcesOf(marked, '', dir).live.map((l) => l.n), [1]);
  // A bad split.json is never read as "no split".
  write(dir, 'split.json', '{ not json');
  assert.throws(() => siblings.ticketRows(marked, dir), /split\.json is not JSON/);
  assert.throws(() => siblings.sourcesOf(marked, '', dir), /split\.json is not JSON/);
});

test('[F30] linked-tickets: a typed set-aside mark hides no clash; a mark the split holds does', async () => {
  const { readLinked } = await import('../scripts/linked-tickets.mjs');
  const { saveSplit } = await import('../scripts/split.mjs');
  const dir = folder('linked');
  write(dir, 'ticket.md', 'ABC-1 the order list\nRelated: ABC-2 changes the "Total" row\n');
  write(dir, 'lines.md', 'T1. The list shows a count.\nT2. [set aside: PR 2 of 2] The "Total" row stays.\n');
  const clashOf = () => readLinked(dir).linked.find((l) => l.id === 'ABC-2').clashes.map((c) => `${c.what} ${c.why}`);
  assert.deepEqual(clashOf(), ['"Total" as ticket line T2 does'], 'no split.json: T2 is live, its clash is said');
  write(dir, 'lines.md', 'T1. The list shows a count.\nT2. The "Total" row stays.\n');
  saveSplit({ notes: dir, prs: 2, current: 1, map: '1=T1;2=T2' });
  assert.deepEqual(clashOf(), [], 'T2 is set aside for PR 2 by the saved split');
  // A bad split.json: every mark is live (this block decides nothing; saying more is the safe side).
  write(dir, 'split.json', '{ not json');
  assert.deepEqual(clashOf(), ['"Total" as ticket line T2 does']);
});

test('[family 24] note-check newestPin: only the current split PR\'s pins count; a pin with no pr is PR 1\'s', async () => {
  const { newestPin } = await import('../scripts/note-check.mjs');
  const { saveSplit } = await import('../scripts/split.mjs');
  const dir = folder('pins');
  write(dir, 'lines.md', 'T1. The order list shows the due date.\nT2. The export holds the due date.\n');
  const a = 'a'.repeat(40), b = 'b'.repeat(40);
  write(dir, 'review-pin.json', JSON.stringify({ pins: [{ commit: a, at: '2026-12-16T10:00:00.000Z' }] }));
  assert.equal(newestPin(dir).commit, a, 'no split: every pin counts');
  saveSplit({ notes: dir, prs: 2, current: 2, map: '1=T1;2=T2' });
  assert.equal(newestPin(dir), null, 'PR 2 starts with no pin: the PR 1 pin is not the code its reviewer read');
  write(dir, 'review-pin.json', JSON.stringify({ pins: [{ commit: a }, { commit: b, pr: 2 }, { commit: a, pr: 1 }] }));
  assert.equal(newestPin(dir).commit, b);
  saveSplit({ notes: dir, current: 1 });
  assert.equal(newestPin(dir).commit, a);
  write(dir, 'split.json', '{ not json');
  assert.throws(() => newestPin(dir), /split\.json is not JSON/);
});
