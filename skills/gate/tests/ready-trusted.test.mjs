// 2026-11-28 (owner, batch b task 1): "ready" says yes only on records the guards trust — the evidence receipt of the exact
// tree the session shows and the scanner read as passing, the proof record, the hooks' review record and the scanner's
// reviewer runs, and a whole pre-review run whose run the session shows. Never on a file in the notes folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../scripts/sanad.mjs';
import { writeEntry, codeFingerprint } from '../scripts/proof-record.mjs';
import { rememberFullRun, notesInputs, BEFORE_PROOF_FILES } from '../scripts/pre-review-cache.mjs';
import { recordLine, firstRound, seenReceipts, seenRecord } from '../scripts/trusted.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-ready-trusted-'));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
function fixture({ ci = true } = {}) {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  // 2026-12-08 (last fix part 2, C6): "left to CI" needs the repo's CI to run the suite; these cases say so.
  // 2026-12-12 (PR 2 item 2): every size leaves the suite to that CI; `ci: false` makes a repo whose CI runs no suite,
  // so its suite runs here once, whatever the size.
  // 2026-12-13 (owner, CI answer): the owner's saved answer says it (git config sanad.suiteInCi); no CI file is read.
  gitIn(repo, 'config', '--local', 'sanad.suiteInCi', ci ? 'yes' : 'no');
  gitIn(repo, 'add', 'a.js');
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
// A task that reached the size line, with one commit of the fix.
async function task(fx) {
  await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--suite', 'node run full-suite', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs');
  note(fx, 'lines.md', 'T1. the list shows the due date\n');
  note(fx, 'places.md', 'P1 · a.js · lines 1 → C1\n');
  note(fx, 'siblings.md', 'S1 · b.js:3 the same rule → none: not the same rule\n');
  note(fx, 'check.md', '[T1] the due date is shown\n');
  note(fx, 'size.txt', 'small\n');
  fs.writeFileSync(path.join(fx.repo, 'a.js'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix');
  fx.head = gitIn(fx.repo, 'rev-parse', 'HEAD');
  fx.tree = gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}');
  // 2026-12-16 (Codex review PR 113, family 5, D13): once code exists, a missing promises.md holds the review item; the
  // task states its promise, and the promise breaker held it on this tree (its exact report: the tree and the promises'
  // sha256, then one verdict line).
  note(fx, 'promises.md', '# What this change promises\n- the list shows the due date of every order | test: a.test.mjs, the due date test\n');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(fx.notes, 'promises.md'))).digest('hex');
  note(fx, 'promise-breaker.md', `PROMISES TREE: ${fx.tree} ${sha}\nPROMISES: none broken\n`);
  // Round 3: only the receipt the breaker's run writes counts.
  note(fx, 'promise-breaker-receipt.json', JSON.stringify({ tree: fx.tree, sha, at: new Date().toISOString(), exit: 0, state: 'held', breaks: [] }));
  // The task started before the fixed reviewer times below (start wrote today's time).
  const file = path.join(fx.notes, 'task.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), startedAt: '2026-11-28T07:00:00.000Z' }));
}
const RUN_ID = '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';
// The tools' own folder: a run counts only as `node <the installed tool>` (trusted.mjs isToolRun).
const GATE = decodeURIComponent(new URL('../scripts/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const evidenceRun = (fx, args = ['run', 'full-suite'], tree = fx.tree) => ({ id: 'e1', at: '2026-11-28T10:00:00Z',
  command: `node ${GATE}/evidence.mjs --spec s.json`,
  output: 'CHECK_COMPLETED ' + JSON.stringify({ runId: RUN_ID, status: 'passed', nativeExitCode: 0, cwd: fx.repo, executable: 'node', args, source: { treeBefore: tree, treeAfter: tree } }) });
const passingFor = (fx, tree = fx.tree) => [{ toplevel: fx.repo.replace(/\\/g, '/'), treeBefore: tree, treeAfter: tree, cwd: fx.repo.replace(/\\/g, '/') }];
const fullRun = (fx) => {
  process.env.SANAD_STATE_DIR = fx.state;
  const inputs = notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(fx.notes, n)));
  const record = rememberFullRun(fx.repo, { tree: fx.tree, head: fx.head, base: 'base', inputs, notes: fx.notes });
  return { id: 'p1', at: '2026-11-28T10:01:00Z', command: `node ${GATE}/pre-review.mjs --notes ${fx.notes.replace(/\\/g, '/')}`, output: `PRE-REVIEW: 9 of 9 checks passed\n${recordLine('pre-review', fx.tree, record)}` };
};
// The session's own start of this task (hole 5): `sanad.mjs start` printed the notes folder.
const startRun = (fx, at = '2026-11-28T08:00:00Z') => ({ id: 's0', at, command: `node ${GATE}/sanad.mjs start --repo ${fx.repo.replace(/\\/g, '/')} --notes ${fx.notes.replace(/\\/g, '/')}`, output: `START: task notes ${fx.notes.replace(/\\/g, '/')} for ${fx.repo}\nFILES in …` });
const store = (fx, head = fx.head, tree = fx.tree) => ({ identity: () => 'dir:x', load: () => [{ repo: 'dir:x', commits: [head], head, tree, base: 'b' }] });
const fresh = { id: 'r1', seat: 'fresh eyes', launchAt: '2026-11-28T09:00:00Z', doneAt: '2026-11-28T09:10:00Z' };
const recheck = { id: 'r2', seat: 're-check', launchAt: '2026-11-28T09:30:00Z', doneAt: '2026-11-28T09:35:00Z' };
// The reviewer launch prompts of the session (review, task 1 PR): each names a brief in this task's notes folder.
class Prompts extends Map { constructor(text) { super(); this.text = text; } get(id) { return super.has(id) ? super.get(id) : this.text; } }
const promptsFor = (fx) => new Prompts(`You are the independent reviewer — FRESH EYES. Read the brief at ${fx.notes.replace(/\\/g, '/')}/brief-fresh.md`);
// The other engine's report file in the notes folder, finished at `at` (codex-review.md on a Claude task).
function otherReport(fx, at, name = 'codex-review.md') {
  const file = path.join(fx.notes, name);
  fs.writeFileSync(file, 'RECOMMEND: PASS\n');
  fs.utimesSync(file, new Date(at), new Date(at));
  return file;
}
// Everything trusted for a small task: the review record, the fresh-eyes run, the other engine's report, the suite
// receipt and the whole pre-review run.
function allTrusted(fx) {
  fx.notesList = { known: true, all: [], reviews: [fresh], passing: passingFor(fx), transcript: '' };
  fx.trust = { size: 'small', reviewStore: store(fx), runs: [startRun(fx), evidenceRun(fx), fullRun(fx)], prompts: promptsFor(fx) };
  // 2026-11-28 (owner, batch c task 2): a small change has the other engine's seat too: its report file, after the
  // first round began.
  otherReport(fx, '2026-11-28T09:15:00Z');
  process.env.SANAD_STATE_DIR = fx.state;
  writeEntry(fx.repo, 'k1', { ok: true, breaks: 2, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {} });
}
const item = (out, id) => (new RegExp(`^READY (done    |NOT DONE) — ${id}: (.*)$`, 'm').exec(out) || [])[0] || '';

test('ready: every item is done on the trusted records alone', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const out = (await cmd(fx, 'ready')).out;
  for (const id of ['review', 'notes', 'proof', 'suite', 'ticket lines', 'one commit']) assert.match(item(out, id), /^READY done/, `${id}\n${out}`);
  assert.match(item(out, 'suite'), /passed on this tree: `node run full-suite` \(from task\.json; receipt 0f8b5c9e/);
  // 2026-12-16 (Codex review PR 113, family 5, D13): with code, a missing promises.md is never read as "no promise".
  fs.rmSync(path.join(fx.notes, 'promises.md'));
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE — review: \S*promises\.md is missing, empty, unreadable or not plain/);
});

test('ready: a pin in the notes folder and a finished run are no review without the hooks\' review record', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  note(fx, 'review-pin.json', JSON.stringify({ version: 1, pins: [{ round: 1, kind: 'full', commit: fx.head, at: '2026-11-28T08:00:00Z' }] }));
  fx.trust.reviewStore = { identity: () => 'dir:x', load: () => [] };
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE — review: no accepted REVIEW: PASS is on the review record for HEAD .*write the REVIEW line/);
  // A record of another commit is not this one's.
  fx.trust.reviewStore = store(fx, 'f'.repeat(40));
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE/);
});

test('ready: a re-check never fills a first-round seat', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  fx.notesList.reviews = [recheck];
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE — review: .*0 of 2 first-round seat\(s\) of a small change .*missing fresh eyes/);
  // A run that names no seat ('reviewer') is no fresh-eyes run either.
  fx.notesList.reviews = [{ ...fresh, seat: 'reviewer' }, recheck];
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /missing fresh eyes/);
  fx.notesList.reviews = [fresh, recheck];
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY done/);
});

// 2026-11-28 (owner, batch c task 2): a Claude task's big round is fresh eyes, the risk files and the other engine (no
// whole-diff seat); a Codex task keeps its whole diff, four seats.
test('ready: a big change needs each of its first-round seats; the other engine is its report file after the first round began', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  fx.trust.size = 'big';
  const seat = (s, id) => ({ id, seat: s, launchAt: '2026-11-28T09:00:00Z', doneAt: '2026-11-28T09:20:00Z' });
  const file = otherReport(fx, '2026-11-28T08:00:00Z');
  fx.notesList.reviews = [seat('fresh eyes', 'a'), recheck];
  let out = item((await cmd(fx, 'ready')).out, 'review');
  assert.match(out, /1 of 3 first-round seat\(s\) of a big change .*missing risk files, other engine/);
  fx.notesList.reviews.push(seat('risk files', 'b'));
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /missing other engine/);
  fs.utimesSync(file, new Date('2026-11-28T09:15:00Z'), new Date('2026-11-28T09:15:00Z'));
  out = item((await cmd(fx, 'ready')).out, 'review');
  assert.match(out, /^READY done/, out);
  // A Codex task: its own whole-diff seat is still needed, and the other engine is a claude-* report.
  note(fx, 'engine.txt', 'codex\n');
  const task2 = path.join(fx.notes, 'task.json');
  fs.writeFileSync(task2, JSON.stringify({ ...JSON.parse(fs.readFileSync(task2, 'utf8')), engine: 'codex' }));
  out = item((await cmd(fx, 'ready')).out, 'review');
  assert.match(out, /of 4 first-round seat\(s\) of a big change .*missing whole diff, other engine/, out);
  fx.notesList.reviews.push(seat('whole diff', 'c'));
  otherReport(fx, '2026-11-28T09:15:00Z', 'claude-fresh.md');
  out = item((await cmd(fx, 'ready')).out, 'review');
  assert.match(out, /^READY done/, out);
  // A size typed into the notes folder may raise the seats, never lower them.
  fx.trust.size = 'small';
  note(fx, 'size.txt', 'big\n');
  fx.notesList.reviews = [seat('fresh eyes', 'a')];
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /of a big change/);
});

test('ready: a suite receipt file in the notes folder is no suite; the session must show it and the scanner read it as passing', async () => {
  const fx = fixture({ ci: false });   // 2026-12-12 (PR 2 item 2): a CI that runs no suite: its suite runs here
  await task(fx);
  allTrusted(fx);
  fx.trust.size = 'medium'; fx.trust.riskSignals = [];
  fs.mkdirSync(path.join(fx.notes, 'evidence', 'check-1'), { recursive: true });
  fs.writeFileSync(path.join(fx.notes, 'evidence', 'check-1', 'metadata.json'), JSON.stringify({ runId: 'r1', status: 'passed', executable: 'node', args: ['run', 'full-suite'], source: { treeBefore: fx.tree, treeAfter: fx.tree } }));
  fx.trust.runs = [fullRun(fx)];
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE — suite: no passing receipt of `node run full-suite` \(from task\.json\) on this tree is seen in the session/);
  // Shown in the session, but the scanner did not read it as passing.
  fx.trust.runs = [evidenceRun(fx), fullRun(fx)];
  fx.notesList.passing = [];
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE/);
  // A receipt of another tree, and a filtered command, are not the suite of this tree.
  fx.notesList.passing = passingFor(fx, 'a'.repeat(40));
  fx.trust.runs = [evidenceRun(fx, ['run', 'full-suite'], 'a'.repeat(40)), fullRun(fx)];
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE/);
  fx.notesList.passing = passingFor(fx);
  fx.trust.runs = [evidenceRun(fx, ['run', 'full-suite', '--grep', 'one']), fullRun(fx)];
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE/);
  // An echo of the receipt line is no evidence.mjs run.
  fx.trust.runs = [{ ...evidenceRun(fx), command: 'echo CHECK_COMPLETED evidence.mjs' }, fullRun(fx)];
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE/);
});

test('ready: the repository setting names the suite before task.json, and ready prints the command it accepted', async () => {
  const fx = fixture({ ci: false });   // 2026-12-12 (PR 2 item 2): a CI that runs no suite: its suite runs here
  await task(fx);
  allTrusted(fx);
  fx.trust.size = 'medium'; fx.trust.riskSignals = [];
  gitIn(fx.repo, 'config', 'sanad.suite', "node run 'spec files/all.mjs'");
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE — suite: no passing receipt of `node run 'spec files\/all\.mjs'` \(from git config sanad\.suite\)/);
  fx.trust.runs = [evidenceRun(fx, ['run', 'spec', 'files/all.mjs']), fullRun(fx)];
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE/);
  fx.trust.runs = [evidenceRun(fx, ['run', 'spec files/all.mjs']), fullRun(fx)];
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY done     — suite: passed on this tree: `node run 'spec files\/all\.mjs'` \(from git config sanad\.suite;/);
});

test('ready: the ticket lines need a whole pre-review run of this tree that the session shows; the record alone or an echo is not enough', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const real = fullRun(fx);
  fx.trust.runs = [evidenceRun(fx)];
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE — ticket lines: the session does not show the pre-review run that wrote its record for this tree: run node .*pre-review\.mjs/);
  fx.trust.runs = [evidenceRun(fx), { ...real, command: `echo "${real.output.split('\n')[1]}"  # pre-review.mjs` }];
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
  // A list file changed after the run: the record is for other lists.
  fx.trust.runs = [evidenceRun(fx), real];
  note(fx, 'check.md', '[T1] the due date is shown\n[change] the list is sorted\n');
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE — ticket lines: the last whole pre-review run that passed was on other code, another base or other list files/);
  // Open places in a list file are no longer read as the answer: the run's record is.
  note(fx, 'check.md', '[T1] the due date is shown\n');
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
});

test('ready: the base is the repository\'s integration branch; task.json\'s base counts only when none is set', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  assert.match(item((await cmd(fx, 'ready')).out, 'one commit'), /^READY done     — one commit: 1 commit\(s\) on base/);
  gitIn(fx.repo, 'branch', 'other', 'base');
  gitIn(fx.repo, 'update-ref', 'refs/remotes/origin/other', 'base');
  gitIn(fx.repo, 'config', 'sanad.integration', 'other');
  assert.match(item((await cmd(fx, 'ready')).out, 'one commit'), /on origin\/other/);
});

test('trusted.mjs: the small readers fail closed', () => {
  assert.deepEqual(firstRound(['fresh eyes'], null).missing, ['fresh eyes']);
  assert.deepEqual(firstRound(['other engine'], [fresh], [Date.parse('2026-11-28T09:05:00Z')]).missing, []);
  assert.deepEqual(firstRound(['other engine'], [recheck], [Date.parse('2026-11-28T09:40:00Z')]).missing, ['other engine'], 'a re-check is not the first round');
  assert.deepEqual(seenReceipts([{ command: 'node evidence.mjs -- x', output: 'CHECK_COMPLETED {broken' }], []), []);
  assert.equal(seenRecord([], { toolFile: 'pre-review.mjs', kind: 'pre-review', tree: 'a'.repeat(40), record: { a: 1 } }), false);
});

// ---- The five holes of the review (2026-11-28, task 1 as its own PR) ----

// Hole 1 (owner: count only in this PR). The plain shapes; everything else is counted, never refused.
test('hole 1: the plain shapes of a tool call, and the shapes that are not plain', async () => {
  const { isToolRun } = await import('../scripts/trusted.mjs');
  const T = `${GATE}/pre-review.mjs`;
  const plain = (c) => isToolRun(c, 'pre-review.mjs');
  for (const c of [`node ${T} --notes N`, `cd C:/x && node ${T} --notes N`, `N=C:/notes && node ${T} --notes $N/x`, `cd /c/x && N=C:/n && node ${T} --was small 2>&1`,
    `node ${T} --notes N 2>&1 | tail -40`, `node ${T} | tail -5`, `"node" '${T}' --notes 'a b'`,
    // 2026-11-29 (owner, task 3 fix d): one shape rule with the scanner; its display tails are plain too.
    `node ${T} --notes N 2>&1 | grep -v ok`, `node ${T} | head -30`, `cd /d C:/x && node ${T}`]) assert.equal(plain(c), true, 'plain: ' + c);
  for (const c of [`node ${T} | sed s/a/b/`, `HOME=C:/tmp && node ${T}`, `node ${T}; echo done`, `git add a && node ${T}`, `node ${T} --notes $(pwd)`,
    `node -e "console.log(1)" # ${T}`, `cat ${T}`, `NODE_OPTIONS=x node ${T}`, `node /elsewhere/pre-review.mjs`, `node $GATE/pre-review.mjs`, `node ${T} || true`, `node ${T}\nnode ${T}`])
    assert.equal(plain(c), false, 'not plain: ' + c);
});

// 2026-12-12 (PR 3 item 7, R3): the count of such calls ("READY note — records") is gone; the record still counts.
test('hole 1: a record line from a call that ran other commands too still counts, and ready prints no count of shapes', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const real = fullRun(fx);
  fx.trust.runs = [startRun(fx), evidenceRun(fx), { ...real, command: `cd ${fx.repo.replace(/\\/g, '/')} && git add a.js && node ${GATE}/pre-review.mjs --notes x` }];
  const out = (await cmd(fx, 'ready')).out;
  assert.match(item(out, 'ticket lines'), /^READY done/, 'nothing is refused for its shape');
  assert.doesNotMatch(out, /READY note — records/);
  fx.trust.runs = [startRun(fx), evidenceRun(fx), fullRun(fx)];
  assert.doesNotMatch((await cmd(fx, 'ready')).out, /READY note — records/, 'plain calls give no line');
});

// A session log holding one evidence.mjs run that printed a passing receipt of `args` on `tree`.
function sessionLog(fx, args, tree = fx.tree) {
  const file = path.join(fx.dir, 'session-' + (++cases) + '.jsonl');
  const rec = { runId: RUN_ID, status: 'passed', nativeExitCode: 0, cwd: fx.repo, executable: 'node', args, source: { treeBefore: tree, treeAfter: tree } };
  fs.writeFileSync(file, [
    { type: 'assistant', timestamp: '2026-11-28T10:00:00Z', message: { content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: `node ${GATE}/evidence.mjs --spec s.json` } }] } },
    { type: 'user', timestamp: '2026-11-28T10:01:00Z', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'CHECK_COMPLETED ' + JSON.stringify(rec) }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  return { transcript: file, scan: { passingReceipts: passingFor(fx, tree) } };
}

test('hole 2: the gate never reads its records from a session log or report files the caller names', async () => {
  const fx = fixture();
  await task(fx);
  const { gateRecords } = await import('../scripts/notes.mjs');
  const list = sessionLog(fx, ['run', 'full-suite']);
  for (const o of [{ repo: fx.repo, notes: fx.notes, transcript: list.transcript }, { repo: fx.repo, notes: fx.notes, reports: 'r.md' }]) {
    const r = await gateRecords(o, list);
    assert.equal(r.tests.ok, false, JSON.stringify(o));
    assert.match(r.tests.why, /reads its records only from this repository's own session log/);
  }
  assert.equal((await gateRecords({ repo: fx.repo, notes: fx.notes }, list)).tests.ok, true, 'the log the tool found itself is read');
});

test('hole 3: the gate\'s test receipt is the suite command\'s, not any passing receipt of the tree', async () => {
  const fx = fixture();
  await task(fx);
  const { gateRecords } = await import('../scripts/notes.mjs');
  const one = await gateRecords({ repo: fx.repo, notes: fx.notes }, sessionLog(fx, ['--test', 'one.test.mjs']));
  assert.equal(one.tests.ok, false);
  assert.match(one.tests.why, /no passing receipt of `node run full-suite` \(from task\.json\) on this tree/);
  const suite = await gateRecords({ repo: fx.repo, notes: fx.notes }, sessionLog(fx, ['run', 'full-suite']));
  assert.equal(suite.tests.ok, true);
  assert.equal(suite.tests.command, 'node run full-suite (from task.json)');
  // The repository's own setting comes first.
  gitIn(fx.repo, 'config', 'sanad.suite', 'npm test');
  assert.equal((await gateRecords({ repo: fx.repo, notes: fx.notes }, sessionLog(fx, ['run', 'full-suite']))).tests.ok, false);
});

test('hole 4: "left to CI" follows the change sized now, at every size the repo\'s CI runs the suite of (PR 2 item 2)', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const file = path.join(fx.notes, 'task.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), suiteCi: 'ci: full' }));
  fx.trust.runs = [startRun(fx), fullRun(fx)];
  fx.trust.size = 'big';
  // 2026-12-12 (owner, PR 2 item 2): a big change leaves the suite to the repo's CI too; the focused tests are asked for.
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE — suite: left to CI: ci: full, but the focused tests have no passing receipt on this tree/);
  fx.trust.size = 'small';
  // Review round 2 (H2): left to CI, "ready" asks for the focused tests' receipt, which the path runs at the gate.
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE — suite: left to CI: ci: full, but the focused tests have no passing receipt on this tree/);
  fx.trust.runs = [startRun(fx), fullRun(fx), evidenceRun(fx, ['--test', 'a.test.mjs'])];
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY done {5}— suite: left to CI: ci: full \(named in task\.json; the change sized now is small\); the focused tests passed on this tree/);
  // The same command run in another folder is another run.
  fx.trust.runs = [startRun(fx), fullRun(fx), { ...evidenceRun(fx, ['--test', 'a.test.mjs']), output: evidenceRun(fx, ['--test', 'a.test.mjs']).output.replace(JSON.stringify(fx.repo), JSON.stringify(path.join(fx.repo, 'web'))) }];
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE — suite: left to CI/);
});

test('hole 4: the gate sizes the change now, once, never from a kept answer', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  delete fx.trust.size;
  const { keptSizeKey } = await import('../scripts/size-check.mjs');
  const { writeKept } = await import('../scripts/kept.mjs');
  process.env.SANAD_STATE_DIR = fx.state;
  writeKept('size', fx.repo, keptSizeKey(fx.repo, 'base').key, { size: 'big', roles: [], signals: {}, callers: [] });
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /of a small change/, 'the kept "big" answer is not read');
});

test('hole 5: a seat counts only for a run after this task\'s start in this session, or a linked one', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  // No start of this task in the session: no seat, and the line names the one command that fixes it.
  fx.trust.runs = [evidenceRun(fx), fullRun(fx)];
  const none = item((await cmd(fx, 'ready')).out, 'review');
  assert.match(none, /^READY NOT DONE — review: .*this session shows no start of this task, so no reviewer run can be tied to it: run node \S*sanad\.mjs start --repo \S+ --notes \S+ in this session, then the first-round reviews/);
  // A start after the fresh-eyes run: that run was another task's.
  fx.trust.runs = [startRun(fx, '2026-11-28T09:20:00Z'), evidenceRun(fx), fullRun(fx)];
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /missing fresh eyes/);
  // A start of another notes folder is not this task's.
  fx.trust.runs = [{ ...startRun(fx), output: 'START: task notes C:/other/notes for x' }, evidenceRun(fx), fullRun(fx)];
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /no start of this task/);
  // task.json's start time, when later than the start call, is the bound.
  fx.trust.runs = [startRun(fx), evidenceRun(fx), fullRun(fx)];
  const file = path.join(fx.notes, 'task.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), startedAt: '2026-11-28T09:30:00.000Z' }));
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /missing fresh eyes/);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), startedAt: '2026-11-28T07:00:00.000Z' }));
  // The start found in a linked earlier session of the same notes folder counts (the owner's link, once it exists).
  const linked = path.join(fx.dir, 'linked.jsonl');
  const s = startRun(fx);
  fs.writeFileSync(linked, [
    { type: 'assistant', timestamp: s.at, message: { content: [{ type: 'tool_use', id: 'x1', name: 'Bash', input: { command: s.command } }] } },
    { type: 'user', timestamp: s.at, message: { content: [{ type: 'tool_result', tool_use_id: 'x1', content: s.output }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  fx.trust.runs = [evidenceRun(fx), fullRun(fx)];
  fx.trust.linkedLogs = [linked];
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY done/);
});

// ---- The holes the two reviews of the task 1 PR found (each test fails on the code before its fix) ----

test('review: no check lines is no ticket-lines pass, in ready and at the gate, even with a whole pre-review run', async () => {
  const fx = fixture();
  await task(fx);
  fs.writeFileSync(path.join(fx.notes, 'check.md'), '   \n');
  allTrusted(fx);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE — ticket lines: no check lines \(check\.md is missing or blank\)/);
  const { gateRecords } = await import('../scripts/notes.mjs');
  const log = sessionLog(fx, ['run', 'full-suite']);
  fs.appendFileSync(log.transcript, [
    { type: 'assistant', timestamp: '2026-11-28T10:02:00Z', message: { content: [{ type: 'tool_use', id: 'p9', name: 'Bash', input: { command: fullRun(fx).command } }] } },
    { type: 'user', timestamp: '2026-11-28T10:03:00Z', message: { content: [{ type: 'tool_result', tool_use_id: 'p9', content: fullRun(fx).output }] } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const r = await gateRecords({ repo: fx.repo, notes: fx.notes }, log);
  assert.equal(r.lines.ok, false);
  assert.match(r.lines.why, /no check lines/);
});

test('review: the gate\'s review is the review record of HEAD; its proof is the proof record', async () => {
  const fx = fixture();
  await task(fx);
  const { gateRecords } = await import('../scripts/notes.mjs');
  const list = sessionLog(fx, ['run', 'full-suite']);
  const none = await gateRecords({ repo: fx.repo, notes: fx.notes, reviewStore: { identity: () => 'dir:x', load: () => [] } }, list);
  assert.equal(none.review.ok, false);
  assert.match(none.review.why, /no accepted REVIEW: PASS is on the review record for HEAD/);
  assert.equal((await gateRecords({ repo: fx.repo, notes: fx.notes, reviewStore: store(fx) }, list)).review.ok, true);
  // No PROVED entry of this tree: no proof; one of this tree: proof.
  process.env.SANAD_STATE_DIR = fx.state;
  assert.equal(none.proof.ok, false);
  writeEntry(fx.repo, 'k1', { ok: true, breaks: 2, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {} });
  assert.equal((await gateRecords({ repo: fx.repo, notes: fx.notes, reviewStore: store(fx) }, list)).proof.ok, true);
});

test('review: SANAD_PROJECTS_DIR makes the session log one the caller chose: no record, in ready and at the gate', async () => {
  const fx = fixture();
  await task(fx);
  const { gateRecords } = await import('../scripts/notes.mjs');
  const list = sessionLog(fx, ['run', 'full-suite']);
  process.env.SANAD_PROJECTS_DIR = path.join(fx.dir, 'projects');
  try {
    const r = await gateRecords({ repo: fx.repo, notes: fx.notes }, list);
    assert.equal(r.tests.ok, false);
    assert.match(r.tests.why, /SANAD_PROJECTS_DIR is set/);
    allTrusted(fx);
    delete fx.trust.runs;   // read from the session log, as a real run does
    fx.notesList.transcript = list.transcript;
    assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE — suite: SANAD_PROJECTS_DIR is set/);
  } finally { delete process.env.SANAD_PROJECTS_DIR; }
});

test('review: one scanner pass never stands for two receipts of one tree and folder; a later failure takes the pass back', async () => {
  const { seenReceipts } = await import('../scripts/trusted.mjs');
  const T = 'c'.repeat(40);
  const rec = (runId, args, status = 'passed') => ({ runId, status, nativeExitCode: status === 'passed' ? 0 : 1, cwd: 'C:/r', executable: 'node', args, source: { treeBefore: T, treeAfter: T } });
  const call = (r) => ({ command: `node ${GATE}/evidence.mjs --spec s.json`, output: 'CHECK_COMPLETED ' + JSON.stringify(r) });
  const one = [{ treeBefore: T, treeAfter: T, cwd: 'C:/r' }];
  const lintAndSuite = [call(rec('11111111-1111-1111-1111-111111111111', ['lint'])), call(rec('22222222-2222-2222-2222-222222222222', ['run', 'full-suite']))];
  assert.deepEqual(seenReceipts(lintAndSuite, one), [], 'two passing receipts, one scanner pass: none counts');
  assert.equal(seenReceipts(lintAndSuite, [...one, ...one]).length, 2, 'one scanner pass each: both count');
  const passThenFail = [call(rec('33333333-3333-3333-3333-333333333333', ['run', 'full-suite'])), call(rec('44444444-4444-4444-4444-444444444444', ['run', 'full-suite'], 'failed'))];
  assert.deepEqual(seenReceipts(passThenFail, one), [], 'the later failure of the same command on the same tree takes the pass back');
});

test('review: a reviewer run counts for this task only when its launch prompt names this task\'s notes folder', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  fx.trust.prompts = new Map([['r1', 'You are the independent reviewer — FRESH EYES. Read the brief at C:/other-task/notes/brief-fresh.md']]);
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /missing fresh eyes/);
  fx.trust.prompts = new Map();
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /missing fresh eyes/, 'a run with no prompt on record');
  fx.trust.prompts = promptsFor(fx);
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY done/);
});

// 2026-11-28 (owner, batch c note 7): a stopped run of the other engine can leave an error text or half a report in its
// file; only a report with its verdict line is a finished review.
test('review: the other engine\'s file without its verdict line (a stopped run) is no finished review', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  for (const text of ['Error: the run was stopped (rate limit)\n', 'Reading the brief...\nBug — a.js:1 — the count', '   \n']) {
    fs.writeFileSync(path.join(fx.notes, 'codex-review.md'), text);
    fs.utimesSync(path.join(fx.notes, 'codex-review.md'), new Date('2026-11-28T09:15:00Z'), new Date('2026-11-28T09:15:00Z'));
    assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE — review: .*missing other engine/, JSON.stringify(text));
  }
  otherReport(fx, '2026-11-28T09:15:00Z');
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY done/);
});

// 2026-11-28 (owner, batch c note 8): seats are counted by each run's own seat, so two fresh-eyes runs and the other
// engine's report never fill a big round's risk-files seat.
test('review: two fresh-eyes runs and a Codex report are no big round', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  fx.trust.size = 'big';
  const seat = (s, id) => ({ id, seat: s, launchAt: '2026-11-28T09:00:00Z', doneAt: '2026-11-28T09:20:00Z' });
  fx.notesList.reviews = [seat('fresh eyes', 'a'), seat('fresh eyes', 'b')];
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE — review: .*2 of 3 first-round seat\(s\) of a big change .*missing risk files/);
});

test('review: the other engine\'s re-check report never fills its first-round seat', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  fx.trust.size = 'medium';
  fs.rmSync(path.join(fx.notes, 'codex-review.md'));   // the setup's first-round report: this test adds its own
  const file = path.join(fx.notes, 'codex-recheck-2.md');
  fs.writeFileSync(file, 'RECOMMEND: PASS\n');
  fs.utimesSync(file, new Date('2026-11-28T09:40:00Z'), new Date('2026-11-28T09:40:00Z'));
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /missing other engine/);
  const first = path.join(fx.notes, 'codex-review.md');
  fs.writeFileSync(first, 'RECOMMEND: PASS\n');
  fs.utimesSync(first, new Date('2026-11-28T09:20:00Z'), new Date('2026-11-28T09:20:00Z'));
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY done/);
});

test('review: a seat list that cannot be read is no finished review', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  fx.trust.seats = [];   // stands for review-brief.mjs that could not be loaded
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE — review: the seats of a small change cannot be read/);
});

test('review: the PR text\'s suite line comes from the trusted reading, not from a receipt file in the notes folder', async () => {
  const fx = fixture({ ci: false });   // 2026-12-12 (PR 2 item 2): a CI that runs no suite: its suite runs here
  await task(fx);
  allTrusted(fx);
  fx.trust.size = 'medium'; fx.trust.riskSignals = [];
  fs.mkdirSync(path.join(fx.notes, 'evidence', 'check-1'), { recursive: true });
  fs.writeFileSync(path.join(fx.notes, 'evidence', 'check-1', 'metadata.json'), JSON.stringify({ runId: 'r1', status: 'passed', executable: 'node', args: ['run', 'full-suite'], source: { treeBefore: fx.tree, treeAfter: fx.tree } }));
  fx.trust.runs = [startRun(fx), fullRun(fx)];   // the session shows no suite receipt
  // 2026-12-13 (owner, CI answer): the one CI line, which and why.
  assert.match((await cmd(fx, 'pr-body')).out, /^- Suite: NOT RUN on this tree — CI: the full suite runs here once — the owner said no \(git config sanad\.suiteInCi\)$/m);
  fx.trust.runs = [startRun(fx), evidenceRun(fx), fullRun(fx)];
  assert.match((await cmd(fx, 'pr-body')).out, /^- Suite: full suite: run once here \(receipt [0-9a-f-]+\) — CI: the full suite runs here once — the owner said no/m);
});

test('review: with the tests-only switch on, ready sizes the change once (the lane\'s sizing is reused)', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  delete fx.trust.size;
  gitIn(fx.repo, 'config', 'sanad.testsOnlyLane', 'true');
  const { readFacts, trustedFacts } = await import('../scripts/sanad.mjs');
  process.env.SANAD_STATE_DIR = fx.state;
  const f = readFacts({ repo: fx.repo, notes: fx.notes, deep: true, sessionNotes: () => fx.notesList, trust: fx.trust });
  assert.ok(f.sizedNow && f.sizedNow.size, 'the lane sized the change');
  f.sizedNow = { ...f.sizedNow, size: 'medium' };   // a marker: trustedFacts reads this answer, it does not size again
  assert.equal((await trustedFacts(f)).live, 'medium');
});

// 2026-11-30 (owner, light path A task 3): a time budget per size, in the settings, with the targets as defaults.
test('[A3.1] the budget of the size and the time used: ready, next and the PR report show them; the setting wins', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);

  // The timer start saved for the task: 30 minutes of work, and 10 of waiting for the owner.
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString(), timer = fs.readFileSync(path.join(fx.notes, 'timer-dir.txt'), 'utf8').trim();
  fs.writeFileSync(path.join(timer, 'timer.tsv'), [`${ago(40)}\tstep\tstart: the user's request`, `${ago(30)}\twait\tthe owner reads the plan`, `${ago(20)}\tstep\tcode`, ''].join('\n'));
  let out = (await cmd(fx, 'ready')).out;
  // 2026-12-12 (owner, PR 2 item 6): past the budget is shown only; nothing stops and nothing moves to the end list.
  assert.match(out, /^READY time: budget 20 min \(small, default\), used 30 min — past the budget; shown only, the work goes on$/m, out);
  const nextOut = (await cmd(fx, 'next', '--notes', fx.notes)).out;
  assert.match(nextOut, /^TIME: 30 of 20 min \(small, default\) — past the budget; shown only, the work goes on$/m, nextOut);
  assert.doesNotMatch(nextOut, /BUDGET REACHED/);
  assert.match((await cmd(fx, 'pr-body')).out, /^\(time: budget 20 min \(small, default\), used 30 min/m);
  gitIn(fx.repo, 'config', 'sanad.budgetSmall', '45');
  out = (await cmd(fx, 'ready')).out;
  assert.match(out, /^READY time: budget 45 min \(small, git config sanad\.budgetSmall\), used 30 min$/m, out);
  assert.doesNotMatch((await cmd(fx, 'next', '--notes', fx.notes)).out, /past the budget/);
  // Medium and Big have their own defaults.
  note(fx, 'size.txt', 'big\n');
  assert.match((await cmd(fx, 'ready')).out, /^READY time: budget 75 min \(big, default\), used 30 min$/m);
  note(fx, 'size.txt', 'medium\n');
  assert.match((await cmd(fx, 'ready')).out, /^READY time: budget 40 min \(medium, default\)/m);
});

test('[A3.1] review: start keeps the task timer folder, so a later session still reads the time used', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const saved = fs.readFileSync(path.join(fx.notes, 'timer-dir.txt'), 'utf8').trim();
  assert.ok(saved && fs.existsSync(path.join(saved, 'timer.tsv')), 'start saved the timer folder: ' + saved);
  // The timer of that folder: 25 minutes of work. Another session has no pointer to it.
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  fs.writeFileSync(path.join(saved, 'timer.tsv'), [`${ago(25)}\tstep\tstart: the user's request`, ''].join('\n'));
  const keep = process.env.CLAUDE_CODE_SESSION_ID;
  process.env.CLAUDE_CODE_SESSION_ID = 'another-session';
  try { assert.match((await cmd(fx, 'ready')).out, /^READY time: budget 20 min \(small, default\), used 25 min — past the budget; shown only, the work goes on$/m); }
  finally { if (keep === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = keep; }
});

// 2026-11-30 (owner, light path A tasks 1 and 2): "ready" asks each size for exactly what its path ran.
const oneRun = (fx) => { process.env.SANAD_STATE_DIR = fx.state; writeEntry(fx.repo, 'k1', { ok: true, breaks: 0, old: true, green: true, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {} }); };

test('[A1.5] a small task is never ready without its tests proven; the one-run proof proves them', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  process.env.SANAD_STATE_DIR = fx.state;
  writeEntry(fx.repo, 'k1', { ok: false, reason: 'a new test passed on the old code' });
  let out = (await cmd(fx, 'ready')).out;
  assert.match(item(out, 'proof'), /^READY NOT DONE/, out);
  assert.match(out, /^READY: no — /m);
  oneRun(fx);
  out = (await cmd(fx, 'ready')).out;
  assert.match(item(out, 'proof'), /^READY done {5}— proof: the one-run proof ended PROVED on this tree: every new test failed on the old code and passes on the new \(a small change: no break plan\)/, out);
});

test('[A1.5] a small task is never ready without both reviews finished', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  oneRun(fx);
  fs.rmSync(path.join(fx.notes, 'codex-review.md'));
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE — review: .*1 of 2 first-round seat\(s\) of a small change .*missing other engine/);
  otherReport(fx, '2026-11-28T09:15:00Z');
  fx.notesList.reviews = [];
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE — review: .*missing fresh eyes/);
  fx.notesList.reviews = [fresh];
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY done/);
});

test('[A2.7] the break proof is asked only on Big and on a Medium with a risk signal', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  oneRun(fx);
  fx.trust.size = 'medium'; fx.trust.riskSignals = ['query'];
  assert.match(item((await cmd(fx, 'ready')).out, 'proof'), /^READY NOT DONE — proof: a medium change with a risk signal \(query\) needs the break proof \(breaks\.json\); the one-run proof is not enough/);
  fx.trust.riskSignals = [];
  assert.match(item((await cmd(fx, 'ready')).out, 'proof'), /^READY done .*\(a medium change with no risk signal: no break plan\)/);
  fx.trust.size = 'big';
  assert.match(item((await cmd(fx, 'ready')).out, 'proof'), /^READY NOT DONE — proof: a big change needs the break proof/);
  process.env.SANAD_STATE_DIR = fx.state;
  writeEntry(fx.repo, 'k1', { ok: true, breaks: 2, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {} });
  assert.match(item((await cmd(fx, 'ready')).out, 'proof'), /^READY done {5}— proof: 2 break\(s\) caught on this tree/);
});

test('[A1.4] a small change runs no full suite on the test machine: with no CI job named it is left to the PR checks', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  fx.trust.runs = [startRun(fx), fullRun(fx), evidenceRun(fx, ['--test', 'a.test.mjs'])];   // no full-suite receipt; the focused tests ran (review round 2, H2)
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY done {5}— suite: left to CI: the PR's CI checks \(the full suite runs on the repo's CI, not on the test machine\) \(the change sized now is small\)/);
  assert.match((await cmd(fx, 'pr-body')).out, /^- Suite: left to CI: the PR's CI checks/m);
  // 2026-12-12 (owner, PR 2 item 2): a medium change is left to the repo's CI too.
  fx.trust.size = 'medium'; fx.trust.riskSignals = [];
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY done {5}— suite: left to CI: the PR's CI checks .*\(the change sized now is medium\)/);
});

// 2026-12-02 (test 7, problem 14): the new tests passed in a wider run, and "ready" sent the builder to run them again.
test('[T5] ready, next and the gate take a wider passing run that holds the side\'s tests, and one on the test machine', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const ready = async () => item((await cmd(fx, 'ready')).out, 'suite');
  fx.trust.runs = [startRun(fx), fullRun(fx), evidenceRun(fx, ['--test', 'b.test.mjs', 'a.test.mjs'])];
  assert.match(await ready(), /^READY done {5}— suite: left to CI: .*; the focused tests passed on this tree/);
  const { gateRecords } = await import('../scripts/notes.mjs');
  const gate = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'small' }, sessionLog(fx, ['--test', 'b.test.mjs', 'a.test.mjs']));
  assert.equal(gate.tests.ok, true, gate.tests.why);
  // The same tests on the test machine, on the same tree; with another tree there it is no receipt.
  const far = (treeThere) => {
    const run = evidenceRun(fx);
    const rec = JSON.parse(run.output.slice('CHECK_COMPLETED '.length));
    Object.assign(rec, { executable: 'C:/Git/ssh.exe', args: ['pc2', 'cd /d C:\\r\\app && C:/n/node.exe --test a.test.mjs'], remote: { host: 'pc2', repo: 'C:/r/app', treeBefore: treeThere, treeAfter: treeThere } });
    return { ...run, output: 'CHECK_COMPLETED ' + JSON.stringify(rec) };
  };
  fx.trust.runs = [startRun(fx), fullRun(fx), far(fx.tree)];
  assert.match(await ready(), /^READY done/);
  fx.trust.runs = [startRun(fx), fullRun(fx), far('b'.repeat(40))];
  assert.match(await ready(), /^READY NOT DONE/);
  fx.trust.runs = [startRun(fx), fullRun(fx), evidenceRun(fx, ['--test', '--test-name-pattern=x', 'a.test.mjs'])];
  assert.match(await ready(), /^READY NOT DONE/, 'a name filter');
});

test('[A1.6] "go quick": the owner words are saved; ready and the PR text start with NOT REVIEWED and ask no review', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  oneRun(fx);
  fx.notesList.reviews = [];
  fs.rmSync(path.join(fx.notes, 'codex-review.md'));
  const refused = await cmd(fx, 'quick', '--notes', fx.notes, '--words', 'go');
  assert.equal(refused.status, 2, refused.out);
  assert.match(refused.out, /QUICK: not saved/);
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /^READY NOT DONE/, 'without the owner words the review is asked');
  const saved = await cmd(fx, 'quick', '--notes', fx.notes, '--words', 'go quick');
  assert.equal(saved.status, 0, saved.out);
  const out = (await cmd(fx, 'ready')).out;
  assert.match(out.split('\n')[0], /^READY NOT REVIEWED — the owner said "go quick" at the plan: no reviewer read this change$/);
  assert.equal(item(out, 'review'), '');
  assert.equal(item(out, 'notes'), '');
  assert.match(item(out, 'proof'), /^READY done/, 'the tests are still proven');
  const body = (await cmd(fx, 'pr-body')).out.split('\n');
  assert.match(body[0], /^NOT REVIEWED — the owner said "go quick"/);
  assert.ok(body.includes('- NOT REVIEWED — the owner said "go quick" at the plan: no reviewer read this change'), body.join('\n'));
});

// ---- Review of light path A (2026-12-01): the holes of tasks 1 and 2, each with a test that fails before its fix ----

test('[H1.2] a small change: the gate takes the focused tests\' receipt (a side\'s test command), the full suite is left to CI', async () => {
  const fx = fixture();
  await task(fx);
  const { gateRecords } = await import('../scripts/notes.mjs');
  const focused = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'small' }, sessionLog(fx, ['--test', 'a.test.mjs']));
  assert.equal(focused.tests.ok, true, focused.tests.why);
  assert.match(focused.tests.command, /^node --test a\.test\.mjs \(the focused tests; the full suite is left to CI: a small change\)$/);
  // A text change too (the size check calls it tiny).
  assert.equal((await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'tiny' }, sessionLog(fx, ['--test', 'a.test.mjs']))).tests.ok, true);
  // 2026-12-12 (PR 2 item 2): sized now medium, the repo's CI (this fixture's ci.yml) runs the suite: left to CI too.
  const medium = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'medium' }, sessionLog(fx, ['--test', 'a.test.mjs']));
  assert.equal(medium.tests.ok, true, medium.tests.why);
  assert.match(medium.tests.command, /the full suite is left to CI: a medium change\)$/);
  // Another command's receipt is still no receipt on Small.
  const other = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'small' }, sessionLog(fx, ['--test', 'other.test.mjs']));
  assert.equal(other.tests.ok, false);
  assert.match(other.tests.why, /A small change leaves the full suite to CI: a passing receipt of a side's test command on this tree counts too \(`node --test a\.test\.mjs`\)/);
});

test('[H1.3] go quick: the gate asks for no review record and its PASS line says NOT REVIEWED', async () => {
  const fx = fixture();
  await task(fx);
  const { gateRecords, gateLine } = await import('../scripts/notes.mjs');
  const list = sessionLog(fx, ['--test', 'a.test.mjs']);
  assert.equal((await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'small' }, list)).review.ok, false, 'no review record, no go quick');
  note(fx, 'quick.json', JSON.stringify({ words: 'go quick', at: '2026-11-28T08:30:00Z' }));
  const r = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'small' }, list);
  assert.deepEqual(r.review, { ok: true, quick: 'go quick' });
  const ok = { ok: true };
  const v = gateLine([], { goals: 1, reviewed: true, trusted: { tests: { ok: true, command: 'x', count: { passed: 3, failed: 0, total: 3 } }, lines: ok, review: r.review, proof: ok } });
  assert.equal(v.pass, true);
  assert.match(v.line, /proof ✓, NOT REVIEWED \(go quick: the owner said "go quick"\), goals 1\/1 ✓$/);
});

test('[H1.7] "No quick pass, keep both reviews" is no go quick: nothing is saved', async () => {
  const fx = fixture();
  await task(fx);
  const { isGoQuick } = await import('../scripts/sanad.mjs');
  for (const words of ['No quick pass, keep both reviews', 'do not go quick', "don't go quick", 'not quick', 'quick question: why?']) {
    assert.equal(isGoQuick(words), false, words);
    const r = await cmd(fx, 'quick', '--notes', fx.notes, '--words', words);
    assert.equal(r.status, 2, words + '\n' + r.out);
    assert.equal(fs.existsSync(path.join(fx.notes, 'quick.json')), false, words);
  }
  for (const words of ['go quick', 'Go quick.', 'ok, go quick']) assert.equal(isGoQuick(words), true, words);
  assert.equal((await cmd(fx, 'quick', '--notes', fx.notes, '--words', 'go quick')).status, 0);
  assert.equal(fs.existsSync(path.join(fx.notes, 'quick.json')), true);
});

test('[H1.9] the NOT REVIEWED line keeps the owner\'s words whole (no letter s dropped)', async () => {
  const { quickLine } = await import('../scripts/sanad.mjs');
  assert.equal(quickLine({ quick: { words: 'go quick,   yes  sir' } }), 'NOT REVIEWED — the owner said "go quick, yes sir" at the plan: no reviewer read this change');
});

test('[H1.8] a fix over the limit: ready waits for the other engine\'s report on it', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const pins = [
    { round: 1, kind: 'full', commit: 'a'.repeat(40), at: '2026-11-28T08:30:00Z', seats: ['fresh eyes', 'other engine'] },
    { round: 2, kind: 'recheck', short: true, commit: fx.head, at: '2026-11-28T09:20:00Z', seats: ['whole diff', 'other engine'] },
  ];
  note(fx, 'review-pin.json', JSON.stringify({ version: 1, pins }));
  const before = (await cmd(fx, 'ready')).out;
  assert.match(item(before, 'review'), /^READY NOT DONE — review: .*the other engine's read of the fix over the limit \(check 2\) has no finished report/, before);
  otherReport(fx, '2026-11-28T09:40:00Z', 'codex-bigfix-2.md');
  const after = (await cmd(fx, 'ready')).out;
  assert.doesNotMatch(item(after, 'review'), /the other engine's read of the fix/, after);
});

test('[H1.6] a text change (sized now tiny) leaves the full suite to CI, as a small one does', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  note(fx, 'size.txt', 'tiny\n');
  fx.trust.runs = [startRun(fx), fullRun(fx), evidenceRun(fx, ['--test', 'a.test.mjs'])];   // the focused tests (review round 2, H2)
  fx.trust.size = 'tiny';
  const out = (await cmd(fx, 'ready')).out;
  // 2026-12-13 (Codex re-check r4, PR 110 F5): a text-only change says it runs no suite, not "left to CI".
  assert.match(item(out, 'suite'), /^READY done +— suite: none needed \(text only\): a text-only change runs no suite \(the change sized now is tiny\); the focused tests passed on this tree/, out);
  // 2026-12-12 (owner, PR 2 item 2): a medium change with the same CI is left to CI too, on the same focused receipt.
  fx.trust.size = 'medium';
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY done +— suite: left to CI: .*\(the change sized now is medium\); the focused tests passed on this tree/);
});

// The walk's last step on real records (light-path-walk.test.mjs): "ready" says yes for each path on what that path ran.
const oneRunEntry = (fx) => { process.env.SANAD_STATE_DIR = fx.state; writeEntry(fx.repo, 'k1', { ok: true, breaks: 0, old: true, green: true, oneRun: true, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {} }); };
const allDone = (out) => { for (const id of ['proof', 'suite', 'ticket lines', 'one commit']) assert.match(item(out, id), /^READY done/, `${id}\n${out}`); };

test('[W.5] Small: ready says yes with the one-run proof and the suite left to CI, after one review', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  fx.trust.runs = [startRun(fx), fullRun(fx), evidenceRun(fx, ['--test', 'a.test.mjs'])];   // the focused tests (review round 2, H2)
  oneRunEntry(fx);
  const out = (await cmd(fx, 'ready')).out;
  allDone(out);
  for (const id of ['review', 'notes']) assert.match(item(out, id), /^READY done/, `${id}\n${out}`);
  assert.match(item(out, 'proof'), /the one-run proof ended PROVED on this tree/);
  assert.match(item(out, 'suite'), /left to CI/);
});

test('[W.6] Medium with no risk signal: ready says yes with the one-run proof and the full suite\'s receipt', async () => {
  const fx = fixture();
  await task(fx);
  note(fx, 'size.txt', 'medium\n');
  allTrusted(fx);
  fx.trust.size = 'medium';
  fx.trust.riskSignals = [];
  oneRunEntry(fx);
  const out = (await cmd(fx, 'ready')).out;
  allDone(out);
  assert.match(item(out, 'proof'), /a medium change with no risk signal: no break plan/);
  assert.match(item(out, 'suite'), /passed on this tree: `node run full-suite`/);
  // With a risk signal the one-run proof is not enough.
  fx.trust.riskSignals = ['query'];
  assert.match(item((await cmd(fx, 'ready')).out, 'proof'), /^READY NOT DONE — proof: a medium change with a risk signal \(query\) needs the break proof/);
});

test('[W.7] go quick: ready says yes with no review, and its first line says the change was not reviewed', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  fx.trust.runs = [startRun(fx), fullRun(fx), evidenceRun(fx, ['--test', 'a.test.mjs'])];   // the focused tests (review round 2, H2)
  fx.trust.reviewStore = { identity: () => 'dir:x', load: () => [] };
  fx.notesList = { known: true, all: [], reviews: [], passing: passingFor(fx), transcript: '' };
  oneRunEntry(fx);
  note(fx, 'quick.json', JSON.stringify({ words: 'go quick', at: '2026-11-28T08:30:00Z' }));
  // The last printed step before ready: the PR text, which starts with the same NOT REVIEWED line.
  const body = await cmd(fx, 'pr-body', '--out', path.join(fx.notes, 'pr-body.md'));
  assert.match(body.out.split('\n')[0], /^NOT REVIEWED — the owner said "go quick"/);
  const out = (await cmd(fx, 'ready')).out;
  assert.match(out.split('\n')[0], /^READY NOT REVIEWED — the owner said "go quick" at the plan/);
  allDone(out);
  assert.equal(item(out, 'review'), '', 'no review item');
  assert.equal(item(out, 'notes'), '', 'no notes item');
  assert.doesNotMatch(out, /READY NOT DONE/, out);
});

// ---- Review round 2 (the other engine on the fix diff, 2026-12-01): task 1's findings ----

test('[R1.2] a text change with no test command: the gate takes any passing check of the tree', async () => {
  const fx = fixture();
  await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base');
  note(fx, 'lines.md', 'T1. fix the label\n');
  note(fx, 'size.txt', 'tiny\n');
  fs.writeFileSync(path.join(fx.repo, 'a.js'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix');
  fx.tree = gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}');
  const { gateRecords } = await import('../scripts/notes.mjs');
  const r = await gateRecords({ repo: fx.repo, notes: fx.notes, sizedNow: 'tiny' }, sessionLog(fx, ['run', 'lint']));
  assert.equal(r.tests.ok, true, r.tests.why);
  assert.match(r.tests.command, /\(a text change: a passing check of this tree; it has no test command\)$/);
});

test('[R1.3] go quick words: "but keep both reviews" keeps the review; "no need for reviews" is a go quick', async () => {
  const { isGoQuick } = await import('../scripts/sanad.mjs');
  assert.equal(isGoQuick('Go quick, but keep both reviews'), false);
  assert.equal(isGoQuick('go quick with one review'), false);
  assert.equal(isGoQuick('Go quick, no need for reviews'), true);
  assert.equal(isGoQuick('go quick, skip the review'), true);
  assert.equal(isGoQuick('go quick'), true);
});

test('[R1.4] the other engine\'s read counts only for the fix it was asked about', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const pins = [
    { round: 1, kind: 'full', commit: 'a'.repeat(40), at: '2026-11-28T08:30:00Z', seats: ['fresh eyes', 'other engine'] },
    { round: 2, kind: 'recheck', short: true, commit: 'b'.repeat(40), at: '2026-11-28T09:00:00Z', seats: ['whole diff', 'other engine'] },
    { round: 3, kind: 'recheck', short: true, commit: fx.head, at: '2026-11-28T09:20:00Z', seats: ['whole diff', 'other engine'] },
  ];
  note(fx, 'review-pin.json', JSON.stringify({ version: 1, pins }));
  otherReport(fx, '2026-11-28T09:40:00Z', 'codex-bigfix-2.md');   // the read of fix 2, late
  assert.match(item((await cmd(fx, 'ready')).out, 'review'), /the other engine's read of the fix over the limit \(check 3\) has no finished report/);
  otherReport(fx, '2026-11-28T09:45:00Z', 'codex-bigfix-3.md');
  assert.doesNotMatch(item((await cmd(fx, 'ready')).out, 'review'), /the other engine's read/);
});

test('[R1.5] the owner\'s go-quick words are shown whole, however long', async () => {
  const { quickLine } = await import('../scripts/sanad.mjs');
  const long = 'go quick ' + 'and keep the old screen exactly as it is '.repeat(5).trim();
  assert.ok(quickLine({ quick: { words: long } }).includes(long));
  const { gateLine } = await import('../scripts/notes.mjs');
  const ok = { ok: true };
  const v = gateLine([], { goals: 1, trusted: { tests: { ok: true, command: 'x' }, lines: ok, review: { ok: true, quick: long }, proof: ok } });
  assert.ok(v.line.includes(long), v.line);
});

// 2026-11-30 (owner, light path C, task 2): a timeout the evidence tool retired (it failed once, in a test file the change
// does not touch, and passed when run again alone) is named in the final report's suite line.
test('pr-body: a suite receipt with a timeout the tool retired names it in the suite line', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const retired = { files: ['src/utils/slow.test.ts'], firstExitCode: 1, rerunRunId: 'r2', rerunStdout: '', at: '2026-11-28T10:00:30Z' };
  const run = evidenceRun(fx);
  run.output = run.output.replace('"nativeExitCode":0', '"nativeExitCode":0,"retired":' + JSON.stringify(retired));
  fx.trust.runs = [startRun(fx), run, fullRun(fx)];
  // 2026-12-13 (Codex re-check r4, PR 110 F4): the saved answer's CI line follows a pass too.
  assert.match((await cmd(fx, 'pr-body')).out, /^- Suite: passed on this tree \(retired by the tool: src\/utils\/slow\.test\.ts timed out in the full run and passed when run again alone\) — CI: the full suite is left to CI — the owner said yes \(git config sanad\.suiteInCi\)$/m);
});

// Review (2026-11-30): a timeout the tool retired in a focused check of this tree is named too, beside a plain suite pass.
test('pr-body: a focused check\'s retired timeout on this tree is named in the suite line', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const focused = evidenceRun(fx, ['run', 'focused']);
  focused.id = 'e2';
  focused.output = focused.output.replace(RUN_ID, '1f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e')
    .replace('"nativeExitCode":0', '"nativeExitCode":0,"retired":' + JSON.stringify({ files: ['src/a/slow.test.ts'], firstExitCode: 1, rerunRunId: 'r9' }));
  fx.trust.runs = [startRun(fx), focused, evidenceRun(fx), fullRun(fx)];
  fx.notesList.passing = [...passingFor(fx), ...passingFor(fx)];
  // 2026-12-13 (Codex re-check r4, PR 110 F4): the saved answer's CI line follows a pass too.
  assert.match((await cmd(fx, 'pr-body')).out, /^- Suite: passed on this tree \(retired by the tool: src\/a\/slow\.test\.ts timed out in the full run and passed when run again alone\) — CI: the full suite is left to CI — the owner said yes \(git config sanad\.suiteInCi\)$/m);
});

// Codex review of speed part 3 (2026-12-07): a whole pre-review run made before the build was named never counts as
// the build's pass.
test('review: the gate\'s checks need a whole pre-review run made with today\'s build setting', async () => {
  const fx = fixture();
  await task(fx);
  allTrusted(fx);
  const { gateRecords } = await import('../scripts/notes.mjs');
  const withRun = () => {
    const log = sessionLog(fx, ['run', 'full-suite']);
    fs.appendFileSync(log.transcript, [
      { type: 'assistant', timestamp: '2026-11-28T10:02:00Z', message: { content: [{ type: 'tool_use', id: 'p9', name: 'Bash', input: { command: fullRun(fx).command } }] } },
      { type: 'user', timestamp: '2026-11-28T10:03:00Z', message: { content: [{ type: 'tool_result', tool_use_id: 'p9', content: fullRun(fx).output }] } },
    ].map((x) => JSON.stringify(x)).join('\n') + '\n');
    return log;
  };
  const log = withRun();
  const before = await gateRecords({ repo: fx.repo, notes: fx.notes }, log);
  assert.doesNotMatch(String(before.lines.why || ''), /build setting/, JSON.stringify(before.lines));
  // The build is named after that run: its record holds no build, so the gate asks for the run again.
  execFileSync('git', ['config', '--add', 'sanad.build', '.|node -e 0'], { cwd: fx.repo });
  const after = await gateRecords({ repo: fx.repo, notes: fx.notes }, log);
  assert.equal(after.lines.ok, false);
  assert.match(after.lines.why, /the build setting \(git config sanad\.build\) is not the one the last whole pre-review run ran with/);
});

// 2026-12-07 (owner, speed part 1, task 2): "The guards credit the job's runs as they credit the main session's." The round
// job (`sanad.mjs round`) runs in the background; "ready" reads its output from the finish notice, and counts the receipt
// and record lines the job printed itself (run-steps.mjs checked each on disk), never one a step printed (indented).
test('task 2: ready reads a background round run from its finish notice, and counts its own record lines only', async () => {
  const { sessionRuns, isRoundRun } = await import('../scripts/trusted.mjs');
  const dir = path.join(root, 'round-bg');
  fs.mkdirSync(dir, { recursive: true });
  // 2026-12-10 (plugin PR): the scanner credits only this plugin's own sanad.mjs (its root, not any `.claude` copy),
  // so the round runs the real gate scripts folder.
  const installed = GATE;
  const at = installed.replace(/\\/g, '/');
  const command = `node ${at}/sanad.mjs round --repo C:/r --notes C:/n`;
  assert.equal(isRoundRun(command, { installedDir: installed }), true);
  for (const loose of [command + ' > C:/n/x.txt', command + ' --size big', `node ${at}/sanad.mjs next --repo C:/r`]) assert.equal(isRoundRun(loose, { installedDir: installed }), false, loose);
  const tree = 'b'.repeat(40), record = { pass: true, tree };
  const line = recordLine('pre-review', tree, record);
  const outFile = path.join(dir, 'rd1.output');
  fs.writeFileSync(outFile, ['RUN STEP 1 (full checks): $ node ' + at + '/pre-review.mjs --was small', '  | PRE-REVIEW: PASS', line, 'RUN STEP 1 (full checks): exit 0 in 9 s', 'ROUND DONE'].join('\n'));
  const log = path.join(dir, 'session.jsonl');
  const row = (o) => JSON.stringify({ cwd: dir, ...o });
  fs.writeFileSync(log, [
    row({ type: 'assistant', timestamp: '2026-12-07T10:00:00Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'r1', name: 'Bash', input: { command, run_in_background: true } }] } }),
    row({ type: 'user', timestamp: '2026-12-07T10:00:01Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r1', content: 'Command running in background with ID: rd1' }] }, toolUseResult: { backgroundTaskId: 'rd1' } }),
    row({ type: 'attachment', timestamp: '2026-12-07T10:05:00Z', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: `<task-notification>\n<task-id>rd1</task-id>\n<output-file>${outFile.replace(/\\/g, '/')}</output-file>\n<status>completed</status>\n<summary>Background command "round" completed (exit code 0)</summary>\n</task-notification>` } }),
  ].join('\n') + '\n');
  const runs = sessionRuns(log);
  assert.ok(runs.some((r) => r.id === 'r1' && r.output.includes(line)), JSON.stringify(runs));
  assert.equal(seenRecord(runs, { toolFile: 'pre-review.mjs', kind: 'pre-review', tree, record, installedDir: installed }), true);
  // A record line a step printed (indented) is not the job's own.
  const stepSaid = runs.map((r) => ({ ...r, output: r.output.replace(line, '  | ' + line) }));
  assert.equal(seenRecord(stepSaid, { toolFile: 'pre-review.mjs', kind: 'pre-review', tree, record, installedDir: installed }), false);
  // Another tool's record (the proof) never comes through the round's credit.
  assert.equal(seenRecord(runs, { toolFile: 'red-proof.mjs', kind: 'pre-review', tree, record, installedDir: installed }), false);
  // 2026-12-10 (plugin PR, Codex re-check note 6): the Git Bash /c/ form counts as the transcript reader counts it, only
  // for the Bash tool; PowerShell reads /c/Users/... as C:\c\Users\..., another file.
  const drive = /^([A-Za-z]):\/(.*)$/.exec(at);
  if (drive && process.platform === 'win32') {
    const gitBash = `node "/${drive[1].toLowerCase()}/${drive[2]}/sanad.mjs" round --repo C:/r --notes C:/n`;
    assert.equal(isRoundRun(gitBash, { installedDir: installed }), true, 'a bare command: Git Bash');
    const asTool = (tool) => runs.map((r) => ({ ...r, command: gitBash, tool }));
    assert.equal(seenRecord(asTool('Bash'), { toolFile: 'pre-review.mjs', kind: 'pre-review', tree, record, installedDir: installed }), true, 'Bash');
    assert.equal(seenRecord(asTool('PowerShell'), { toolFile: 'pre-review.mjs', kind: 'pre-review', tree, record, installedDir: installed }), false, 'PowerShell');
    assert.equal(runs.find((r) => r.id === 'r1').tool, 'Bash', 'a session run knows its tool');
  }

  // Review (2026-12-07, Codex note 3): a notice that names another job's output file adds nothing to this launch.
  const launchNamed = (log2, notice) => fs.writeFileSync(log2, [
    row({ type: 'assistant', timestamp: '2026-12-07T10:00:00Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'r2', name: 'Bash', input: { command, run_in_background: true } }] } }),
    row({ type: 'user', timestamp: '2026-12-07T10:00:01Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r2', content: `Command running in background with ID: rd2. Output is being written to: ${path.join(dir, 'rd2.output').replace(/\\/g, '/')}` }] }, toolUseResult: { backgroundTaskId: 'rd2' } }),
    notice,
  ].join('\n') + '\n');
  const noticeOf = (file) => row({ type: 'attachment', timestamp: '2026-12-07T10:05:00Z', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: `<task-notification>\n<task-id>rd2</task-id>\n<output-file>${file.replace(/\\/g, '/')}</output-file>\n<status>completed</status>\n<summary>Background command "round" completed (exit code 0)</summary>\n</task-notification>` } });
  const other = path.join(dir, 'other.jsonl');
  launchNamed(other, noticeOf(outFile));
  assert.equal(sessionRuns(other).some((r) => r.id === 'r2'), false, 'another job\'s output file');
  fs.copyFileSync(outFile, path.join(dir, 'rd2.output'));
  launchNamed(other, noticeOf(path.join(dir, 'rd2.output')));
  assert.ok(sessionRuns(other).some((r) => r.id === 'r2' && r.output.includes(line)), 'its own output file');

  // Review (2026-12-07, Codex note 7): a round collected through TaskOutput counts when the task completed.
  const collected = (status) => {
    const f2 = path.join(dir, `collect-${status}.jsonl`);
    fs.writeFileSync(f2, [
      row({ type: 'assistant', timestamp: '2026-12-07T10:00:00Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'r3', name: 'Bash', input: { command, run_in_background: true } }] } }),
      row({ type: 'user', timestamp: '2026-12-07T10:00:01Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r3', content: 'Command running in background with ID: rd3' }] }, toolUseResult: { backgroundTaskId: 'rd3' } }),
      row({ type: 'assistant', timestamp: '2026-12-07T10:05:00Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'c3', name: 'TaskOutput', input: { task_id: 'rd3' } }] } }),
      row({ type: 'user', timestamp: '2026-12-07T10:05:01Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c3', content: fs.readFileSync(outFile, 'utf8') }] }, toolUseResult: { task: { status, exitCode: status === 'completed' ? 0 : undefined } } }),
    ].join('\n') + '\n');
    return sessionRuns(f2);
  };
  assert.ok(seenRecord(collected('completed'), { toolFile: 'pre-review.mjs', kind: 'pre-review', tree, record, installedDir: installed }));
  assert.equal(seenRecord(collected('running'), { toolFile: 'pre-review.mjs', kind: 'pre-review', tree, record, installedDir: installed }), false, 'still running: nothing yet');
});
