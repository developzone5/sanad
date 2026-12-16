// 2026-12-12 (owner, PR 3 item 1, D2): on a Claude task with no Codex on the machine, the other engine's seat is the second
// reviewer, a fresh `claude -p` process. Its reports are second-review.md and second-bigfix-<r>.md.
// "ready" fills the other seat from a finished second-review.md newer than the task's first round, as it does from
// codex-review.md; a report under any other name never fills a first-round seat; the read of a large fix is second-bigfix-<r>.md.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { main, otherReports, bigFixRead, reviewReported } from '../scripts/sanad.mjs';
import { writeEntry, codeFingerprint } from '../scripts/proof-record.mjs';
import { rememberFullRun, notesInputs, BEFORE_PROOF_FILES } from '../scripts/pre-review-cache.mjs';
import { recordLine } from '../scripts/trusted.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-ready-second-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
delete process.env.SANAD_PROJECTS_DIR;
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
function fixture() {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), 'on: pull_request\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node --test\n      - run: node run full-suite\n');
  gitIn(repo, 'add', 'a.js', '.github');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const fx = { dir, repo, notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
  process.env.SANAD_STATE_DIR = fx.state;
  return fx;
}
const note = (fx, name, text) => fs.writeFileSync(path.join(fx.notes, name), text);
async function cmd(fx, name, ...args) {
  process.env.SANAD_STATE_DIR = fx.state;
  const lines = [];
  const status = await main([name, '--repo', fx.repo, ...args], (l) => lines.push(l), { sessionNotes: () => fx.notesList, trust: fx.trust });
  return { status, out: lines.join('\n') };
}
async function task(fx, engine = 'claude') {
  await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--engine', engine, '--suite', 'node run full-suite', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs');
  note(fx, 'lines.md', 'T1. the list shows the due date\n');
  note(fx, 'places.md', 'P1 · a.js · lines 1 → C1\n');
  note(fx, 'siblings.md', 'S1 · b.js:3 the same rule → none: not the same rule\n');
  note(fx, 'check.md', '[T1] the due date is shown\n');
  note(fx, 'size.txt', 'small\n');
  fs.writeFileSync(path.join(fx.repo, 'a.js'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix');
  fx.head = gitIn(fx.repo, 'rev-parse', 'HEAD');
  fx.tree = gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}');
  // 2026-12-16 (Codex review PR 113, family 5, D12/D13): once code exists, "ready" holds the review until promises.md
  // is there and the promise breaker's exact report holds it for this tree; the fixture gives both, as a finished task has.
  const promises = '# What this change promises\n- the list shows the due date of every order | test: a.test.mjs shows the due date\n';
  note(fx, 'promises.md', promises);
  const sha = createHash('sha256').update(promises).digest('hex');
  note(fx, 'promise-breaker.md', `PROMISES TREE: ${fx.tree} ${sha}\nPROMISES: none broken\n`);
  // Round 3: only the receipt the breaker's run writes counts.
  note(fx, 'promise-breaker-receipt.json', JSON.stringify({ tree: fx.tree, sha, at: new Date().toISOString(), exit: 0, state: 'held', breaks: [] }));
  const file = path.join(fx.notes, 'task.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), startedAt: '2026-11-28T07:00:00.000Z' }));
}
const RUN_ID = '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';
const GATE = decodeURIComponent(new URL('../scripts/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const fwd = (p) => p.replace(/\\/g, '/');
const evidenceRun = (fx) => ({ id: 'e1', at: '2026-11-28T10:00:00Z', command: `node ${GATE}/evidence.mjs --spec s.json`,
  output: 'CHECK_COMPLETED ' + JSON.stringify({ runId: RUN_ID, status: 'passed', nativeExitCode: 0, cwd: fx.repo, executable: 'node', args: ['run', 'full-suite'], source: { treeBefore: fx.tree, treeAfter: fx.tree } }) });
const passingFor = (fx) => [{ toplevel: fwd(fx.repo), treeBefore: fx.tree, treeAfter: fx.tree, cwd: fwd(fx.repo) }];
const fullRun = (fx) => {
  process.env.SANAD_STATE_DIR = fx.state;
  const record = rememberFullRun(fx.repo, { tree: fx.tree, head: fx.head, base: 'base', inputs: notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(fx.notes, n))), notes: fx.notes });
  // F21 (2026-12-12): the line carries the saved record's id, as pre-review prints it.
  return { id: 'p1', at: '2026-11-28T10:01:00Z', command: `node ${GATE}/pre-review.mjs --notes ${fwd(fx.notes)}`, output: `PRE-REVIEW: 9 of 9 checks passed\n${recordLine('pre-review', fx.tree, record)}` };
};
const startRun = (fx) => ({ id: 's0', at: '2026-11-28T08:00:00Z', command: `node ${GATE}/sanad.mjs start --repo ${fwd(fx.repo)} --notes ${fwd(fx.notes)}`, output: `START: task notes ${fwd(fx.notes)} for ${fx.repo}` });
const store = (fx) => ({ identity: () => 'dir:x', load: () => [{ repo: 'dir:x', commits: [fx.head], head: fx.head, tree: fx.tree, base: 'b' }] });
const fresh = { id: 'r1', seat: 'fresh eyes', launchAt: '2026-11-28T09:00:00Z', doneAt: '2026-11-28T09:10:00Z' };
class Prompts extends Map { constructor(text) { super(); this.text = text; } get(id) { return super.has(id) ? super.get(id) : this.text; } }
function report(fx, name, at, text = 'RECOMMEND: PASS\nNOTES: none\n') {
  const file = path.join(fx.notes, name);
  fs.writeFileSync(file, text);
  fs.utimesSync(file, new Date(at), new Date(at));
  return file;
}
// Every record trusted for a small Claude task, with no other-engine report yet.
function trustedBut(fx) {
  fx.notesList = { known: true, all: [], reviews: [fresh], passing: passingFor(fx), transcript: '' };
  fx.trust = { size: 'small', reviewStore: store(fx), runs: [startRun(fx), evidenceRun(fx), fullRun(fx)], prompts: new Prompts(`Read the brief at ${fwd(fx.notes)}/brief-fresh.md`) };
  process.env.SANAD_STATE_DIR = fx.state;
  writeEntry(fx.repo, 'k1', { ok: true, breaks: 2, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {} });
}
const item = (out, id) => (new RegExp(`^READY (done    |NOT DONE) — ${id}: (.*)$`, 'm').exec(out) || [])[0] || '';

test('[D2] a finished second-review.md newer than the first round fills the other seat of a Claude task', async () => {
  const fx = fixture();
  await task(fx);
  trustedBut(fx);
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE — review: .*missing other engine/, 'no report yet');
  // A report under any other name never fills the first round.
  report(fx, 'second-recheck-1.md', '2026-11-28T09:20:00Z');
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /missing other engine/, 'a re-check is not the first round');
  // A half-written report (no verdict line) is no report.
  report(fx, 'second-review.md', '2026-11-28T09:15:00Z', 'NOTES:\n1. half\n');
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /missing other engine/, 'no RECOMMEND line');
  report(fx, 'second-review.md', '2026-11-28T09:15:00Z');
  const out = (await cmd(fx, 'ready')).out;
  assert.match(item(out, 'review'), /^READY done\s+— review: .*2 first-round seat\(s\) of a small change \(fresh eyes, other engine\)/, out);
});

test('[D2] a second-review.md older than the first round, or on a Codex task, fills nothing', async () => {
  const old = fixture();
  await task(old);
  trustedBut(old);
  report(old, 'second-review.md', '2026-11-28T08:30:00Z');
  assert.match(item((await cmd(old, 'ready')).out, 'review'), /missing other engine/, 'older than the first first-round run');
  report(old, 'second-review.md', '2026-11-28T09:15:00Z');
  assert.match(item((await cmd(old, 'ready')).out, 'review'), /^READY done/, 'the same file, finished after the first round began');
  // A Codex task's other engine is Claude (claude-*.md): a second-reviewer file is none of its seats.
  const cx = fixture();
  await task(cx, 'codex');
  report(cx, 'second-review.md', '2026-11-28T09:15:00Z');
  assert.deepEqual(otherReports(cx.notes, 'codex', false, { firstRoundOnly: true }), []);
  assert.equal(otherReports(cx.notes, 'claude', false, { firstRoundOnly: true }).length, 1, 'the same folder read for a Claude task');
  report(cx, 'claude-fresh.md', '2026-11-28T09:16:00Z');
  assert.equal(otherReports(cx.notes, 'codex', false, { firstRoundOnly: true }).length, 1);
});

test('[D2] the read of a large fix: second-bigfix-<round>.md, finished and newer than the check, is the other engine\'s read', () => {
  const dir = fs.mkdtempSync(path.join(root, 'bigfix-'));
  const after = Date.parse('2026-11-28T10:00:00Z');
  assert.equal(bigFixRead(dir, 'claude', 2, after), false, 'no file');
  const file = path.join(dir, 'second-bigfix-2.md');
  fs.writeFileSync(file, 'RECOMMEND: FAIL\nNOTES:\n1. a bug\n');
  fs.utimesSync(file, new Date('2026-11-28T10:05:00Z'), new Date('2026-11-28T10:05:00Z'));
  assert.equal(bigFixRead(dir, 'claude', 2, after), true);
  assert.equal(bigFixRead(dir, 'claude', 3, after), false, 'another check\'s round');
  assert.equal(bigFixRead(dir, 'claude', 2, Date.parse('2026-11-28T11:00:00Z')), false, 'older than the check');
  assert.equal(bigFixRead(dir, 'codex', 2, after), false, 'a Codex task reads claude-bigfix-<round>.md');
  // The first round never reads a large-fix report, the re-check round does (as codex-bigfix-<round>.md).
  assert.deepEqual(otherReports(dir, 'claude', false, { firstRoundOnly: true }), []);
  assert.equal(otherReports(dir, 'claude').length, 1);
  // The pin's seat stays `other engine`: a re-check pin of that seat counts the second reviewer's file.
  const pin = { kind: 'recheck', seats: ['re-check', 'other engine'], at: '2026-11-28T10:00:00Z' };
  const run = { id: 'q1', seat: 're-check', launchAt: '2026-11-28T10:01:00Z', doneAt: '2026-11-28T10:04:00Z' };
  assert.equal(reviewReported(pin, [run], otherReports(dir, 'claude'), []), true);
});
