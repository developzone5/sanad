// 2026-12-07 (owner, bench 10 problem 9): the gate (notes.mjs verdict --gate) and "ready" (sanad.mjs) count the runs the
// round job made with its output sent to a file, by the record the round job writes itself, and a whole pre-review run
// whose output was filtered, by pre-review's own record written while that call ran. A run that never happened, failed,
// or was on another tree still does not count; a receipt counts only beside the scanner's own pass of this tree (the push
// guard's condition).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as sanad from '../scripts/sanad.mjs';
import { gateRecords } from '../scripts/notes.mjs';
import { writeEntry, codeFingerprint } from '../scripts/proof-record.mjs';
import { rememberFullRun, notesInputs, BEFORE_PROOF_FILES } from '../scripts/pre-review-cache.mjs';
import { recordLine } from '../scripts/trusted.mjs';
import * as runRecord from '../scripts/run-record.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-gate-round-runs-'));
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
  gitIn(repo, 'add', 'a.js');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const fx = { dir, repo: fs.realpathSync.native(repo), notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
  process.env.SANAD_STATE_DIR = fx.state;
  return fx;
}
const note = (fx, name, text) => fs.writeFileSync(path.join(fx.notes, name), text);
async function cmd(fx, name, ...args) {
  process.env.SANAD_STATE_DIR = fx.state;
  const lines = [];
  const status = await sanad.main([name, '--repo', fx.repo, ...args], (l) => lines.push(l), { sessionNotes: () => fx.notesList, trust: fx.trust });
  return { status, out: lines.join('\n') };
}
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
  process.env.SANAD_STATE_DIR = fx.state;
  writeEntry(fx.repo, 'k1', { ok: true, breaks: 2, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {} });
}
const GATE = decodeURIComponent(new URL('../scripts/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const fwd = (p) => p.replace(/\\/g, '/');
const iso = (ms) => new Date(ms).toISOString();
const RUN_ID = '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';
const receiptLine = (fx, { tree = fx.tree, status = 'passed', args = ['run', 'full-suite'] } = {}) => 'CHECK_COMPLETED ' + JSON.stringify({ runId: RUN_ID, status, nativeExitCode: status === 'passed' ? 0 : 1, cwd: fx.repo, executable: 'node', args, source: { treeBefore: tree, treeAfter: tree } });
const passingFor = (fx, tree = fx.tree) => [{ toplevel: fwd(fx.repo), treeBefore: tree, treeAfter: tree, cwd: fwd(fx.repo) }];
const startRun = (fx) => ({ id: 's0', at: iso(Date.now() - 3600e3), command: `node ${GATE}/sanad.mjs start --repo ${fwd(fx.repo)} --notes ${fwd(fx.notes)}`, output: `START: task notes ${fwd(fx.notes)} for ${fx.repo}` });
// The round call as the builder ran it in the bench: in the background, its output sent to a file.
const roundCall = (fx, launchAt, at) => ({ id: 'r9', launchAt: iso(launchAt), at: iso(at), output: 'round exit 0\n',
  command: `node ${GATE}/sanad.mjs round --repo ${fwd(fx.repo)} --notes ${fwd(fx.notes)} > ${fwd(fx.notes)}/round-4.log 2>&1; echo "round exit $?"` });
const filteredCall = (fx, launchAt, at, extra = '') => ({ id: 'p9', launchAt: iso(launchAt), at: iso(at), output: '  ✓ lint\n  ✓ places\n',
  command: `node ${GATE}/pre-review.mjs --repo ${fwd(fx.repo)} --base base --notes ${fwd(fx.notes)}${extra} 2>&1 | grep -E "✓|✗|PRE-REVIEW" | cut -c1-140` });
const fullRecord = (fx, tree = fx.tree) => {
  process.env.SANAD_STATE_DIR = fx.state;
  return rememberFullRun(fx.repo, { tree, head: fx.head, base: 'base', inputs: notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(fx.notes, n))), notes: fx.notes });
};
// A round record as `sanad.mjs round` writes it, with the lines it printed as they are.
function roundRecord(fx, lines, tree = fx.tree) {
  process.env.SANAD_STATE_DIR = fx.state;
  runRecord.startRoundRecord({ argv: ['round', '--repo', fx.repo, '--notes', fx.notes], top: fx.repo, tree: () => tree })(0, lines);
}
function trusted(fx, runs, passing = passingFor(fx)) {
  fx.notesList = { known: true, all: [], reviews: [], passing, transcript: '' };
  fx.trust = { size: 'small', reviewStore: { identity: () => 'dir:x', load: () => [] }, runs: [startRun(fx), ...runs], prompts: new Map() };
}
const item = (out, id) => (new RegExp(`^READY (done    |NOT DONE) — ${id}: (.*)$`, 'm').exec(out) || [])[0] || '';

test('ready: the pre-review run made inside a round job whose output went to a file counts by the round job\'s own record', async () => {
  const fx = fixture();
  await task(fx);
  const t0 = Date.now() - 1000;
  const record = fullRecord(fx);
  roundRecord(fx, [recordLine('pre-review', fx.tree, record), '  | an indented line is no record line']);
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
  // No round call in the session: the record alone is a run that never happened.
  trusted(fx, []);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE — ticket lines: the session does not show the pre-review run/);
  // A round call launched after the record was written is not the run that wrote it.
  trusted(fx, [roundCall(fx, Date.now() + 60e3, Date.now() + 120e3)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
  // A call that only names the round and the record words (an echo) is no round.
  trusted(fx, [{ ...roundCall(fx, t0 - 1000, Date.now() + 2000), command: `echo "SANAD-RECORD pre-review" # sanad.mjs round` }]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
  // A round of another repository.
  trusted(fx, [{ ...roundCall(fx, t0 - 1000, Date.now() + 2000), command: `node ${GATE}/sanad.mjs round --repo ${fwd(fx.dir)}/other --notes ${fwd(fx.notes)} > x.log 2>&1` }]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
  // A round that ran on another tree (the tree changed while it ran): its record holds no run of this tree.
  fs.rmSync(runRecord.roundRecordDir(), { recursive: true, force: true });
  roundRecord(fx, [recordLine('pre-review', fx.tree, record)], 'b'.repeat(40));
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
});

test('ready: the test receipt inside a round job counts beside the scanner\'s pass of this tree; without that pass it is named, not counted', async () => {
  const fx = fixture();
  await task(fx);
  const t0 = Date.now() - 1000;
  roundRecord(fx, [receiptLine(fx)]);
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY done\s+— suite: passed on this tree: `node run full-suite` .*receipt 0f8b5c9e.*run by a round job the session shows/);
  // The push guard reads its receipts from the session alone: with no scanner pass of this tree, no yes.
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000)], []);
  const out = item((await cmd(fx, 'ready')).out, 'suite');
  assert.match(out, /^READY NOT DONE/);
  assert.match(out, /a round job's record holds a passing receipt of it on this tree, but the scanner read no pass of this tree in that folder/);
  // A failed receipt, or one of another tree, inside a round job does not count.
  fs.rmSync(runRecord.roundRecordDir(), { recursive: true, force: true });
  roundRecord(fx, [receiptLine(fx, { status: 'failed' }), receiptLine(fx, { tree: 'c'.repeat(40) })]);
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE/);
  // A pass followed by a failure of the same command on this tree in a later round: the pass is taken back.
  fs.rmSync(runRecord.roundRecordDir(), { recursive: true, force: true });
  roundRecord(fx, [receiptLine(fx)]);
  for (const t = Date.now(); Date.now() === t;);   // the next record starts in a later millisecond (its own file)
  roundRecord(fx, [receiptLine(fx, { status: 'failed' })]);
  assert.equal(runRecord.readRoundRecords().length, 2);
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY NOT DONE/);
});

// Review (2026-12-07, Blocker): a receipt of the round's record leaned on any scanner pass of the tree, of any command,
// and a later direct failure of the same command on the same tree did not take it back.
const evidenceCall = (fx, at, line) => ({ id: 'e' + at, at: iso(at), command: `node ${GATE}/evidence.mjs --spec ${fwd(fx.notes)}/suite.json`, output: line + '\n' });
const preReviewCall = (fx, launchAt, at, output) => ({ id: 'w' + at, launchAt: iso(launchAt), at: iso(at), output,
  command: `node ${GATE}/pre-review.mjs --repo ${fwd(fx.repo)} --base base --notes ${fwd(fx.notes)}` });

test('ready: a round\'s passing receipt loses to a newer failure of the same command on this tree run directly', async () => {
  const fx = fixture();
  await task(fx);
  const t0 = Date.now() - 1000;
  roundRecord(fx, [receiptLine(fx)]);
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000), evidenceCall(fx, Date.now() + 3000, receiptLine(fx, { status: 'failed' }))]);
  const out = item((await cmd(fx, 'ready')).out, 'suite');
  assert.match(out, /^READY NOT DONE/);
  assert.match(out, /a later run of the same command on this tree that failed \(the latest result wins\)/);
  // A failure that ended before the round began is older: the round's pass is the latest result.
  trusted(fx, [evidenceCall(fx, t0 - 60e3, receiptLine(fx, { status: 'failed' })), roundCall(fx, t0 - 1000, Date.now() + 2000)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY done\s+— suite: .*run by a round job the session shows/);
  // A newer failure of the same command on another tree is not this tree's result.
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000), evidenceCall(fx, Date.now() + 3000, receiptLine(fx, { status: 'failed', tree: 'e'.repeat(40) }))]);
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY done/);
});

test('ready: a round\'s passing receipt does not lean on a scanner pass of another command', async () => {
  const fx = fixture();
  await task(fx);
  const t0 = Date.now() - 1000;
  roundRecord(fx, [receiptLine(fx)]);
  const lint = evidenceCall(fx, Date.now() + 3000, receiptLine(fx, { args: ['run', 'lint'] }));
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000), lint]);
  const out = item((await cmd(fx, 'ready')).out, 'suite');
  assert.match(out, /^READY NOT DONE/);
  assert.match(out, /the scanner's pass of this tree in that folder is another command's/);
  // A second scanner pass there is left for the round's receipt.
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000), lint], [...passingFor(fx), ...passingFor(fx)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'suite'), /^READY done/);
});

test('ready: the round\'s pre-review record loses to a newer failing whole pre-review run the session shows', async () => {
  const fx = fixture();
  await task(fx);
  const t0 = Date.now() - 1000;
  const record = fullRecord(fx);
  roundRecord(fx, [recordLine('pre-review', fx.tree, record)]);
  const failed = '  ✓ lint\n  ✗ places\nPRE-REVIEW: 1 of 2 checks passed · 1 changed file(s) · x\n';
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000), preReviewCall(fx, Date.now() + 5000, Date.now() + 8000, failed)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
  // A summary alone says it, with the failed check's line cut away.
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000), preReviewCall(fx, Date.now() + 5000, Date.now() + 8000, 'PRE-REVIEW: 3 of 4 checks passed · x\n')]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
  // A failing run that ended before the round began is older: the round's pass is the latest result.
  trusted(fx, [preReviewCall(fx, t0 - 60e3, t0 - 50e3, failed), roundCall(fx, t0 - 1000, Date.now() + 2000)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
  // A newer whole run that passed takes nothing back.
  trusted(fx, [roundCall(fx, t0 - 1000, Date.now() + 2000), preReviewCall(fx, Date.now() + 5000, Date.now() + 8000, '  ✓ lint\nPRE-REVIEW: 2 of 2 checks passed · x\n')]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
});

test('ready: a whole pre-review run with its output filtered counts when its own record was written while it ran', async () => {
  const fx = fixture();
  await task(fx);
  const t0 = Date.now();
  fullRecord(fx);
  trusted(fx, [filteredCall(fx, t0 - 5000, Date.now() + 2000)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
  // The record was written before the call: the filtered call is not the run that wrote it (it may have failed).
  trusted(fx, [filteredCall(fx, Date.now() + 60e3, Date.now() + 120e3)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
  // A before-proof run writes no whole-run record: it is not that run.
  trusted(fx, [filteredCall(fx, t0 - 5000, Date.now() + 2000, ' --before-proof')]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
  // The record written during the call is of another tree: not a run of this one.
  fullRecord(fx, 'd'.repeat(40));
  trusted(fx, [filteredCall(fx, t0 - 5000, Date.now() + 2000)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
});

test('gate: notes.mjs counts the round job\'s pre-review run and test receipt, and a filtered pre-review run', async () => {
  const fx = fixture();
  await task(fx);
  const t0 = Date.now() - 1000;
  const record = fullRecord(fx);
  roundRecord(fx, [recordLine('pre-review', fx.tree, record), receiptLine(fx)]);
  const list = { transcript: '', scan: { passingReceipts: passingFor(fx) } };
  const o = { repo: fx.repo, notes: fx.notes, sizedNow: 'medium', reviewStore: { identity: () => 'dir:x', load: () => [] } };
  let r = await gateRecords({ ...o, runs: [roundCall(fx, t0 - 1000, Date.now() + 2000)] }, list);
  assert.equal(r.lines.ok, true, JSON.stringify(r.lines));
  assert.equal(r.tests.ok, true, JSON.stringify(r.tests));
  // No call in the session: neither counts.
  r = await gateRecords({ ...o, runs: [] }, list);
  assert.equal(r.lines.ok, false);
  assert.match(r.lines.why, /the session does not show the pre-review run that wrote it/);
  assert.equal(r.tests.ok, false);
  // The receipt with no scanner pass of this tree: named, not counted.
  r = await gateRecords({ ...o, runs: [roundCall(fx, t0 - 1000, Date.now() + 2000)] }, { transcript: 'x.jsonl', scan: { passingReceipts: [] } });
  assert.equal(r.tests.ok, false);
  assert.match(r.tests.why, /a round job's record holds a passing receipt of it on this tree, but the scanner read no pass/);
  // A filtered whole pre-review call during which the record was written.
  const fx2 = fixture();
  await task(fx2);
  const t2 = Date.now();
  fullRecord(fx2);
  r = await gateRecords({ ...o, repo: fx2.repo, notes: fx2.notes, runs: [filteredCall(fx2, t2 - 5000, Date.now() + 2000)] }, { transcript: '', scan: { passingReceipts: [] } });
  assert.equal(r.lines.ok, true, JSON.stringify(r.lines));
});

// Review (2026-12-07, Codex finding 3): the gate reads the round's records as "ready" does: the latest result wins, and a
// receipt does not lean on a scanner pass of another command.
test('gate: a round\'s pass loses to a newer failure of the same command, and to a newer failing whole pre-review run', async () => {
  const fx = fixture();
  await task(fx);
  const t0 = Date.now() - 1000;
  const record = fullRecord(fx);
  roundRecord(fx, [recordLine('pre-review', fx.tree, record), receiptLine(fx)]);
  const list = { transcript: 'x.jsonl', scan: { passingReceipts: passingFor(fx) } };
  const o = { repo: fx.repo, notes: fx.notes, sizedNow: 'medium', reviewStore: { identity: () => 'dir:x', load: () => [] } };
  const round = roundCall(fx, t0 - 1000, Date.now() + 2000);
  let r = await gateRecords({ ...o, runs: [round, evidenceCall(fx, Date.now() + 3000, receiptLine(fx, { status: 'failed' }))] }, list);
  assert.equal(r.tests.ok, false, JSON.stringify(r.tests));
  assert.match(r.tests.why, /a later run of the same command on this tree that failed \(the latest result wins\)/);
  r = await gateRecords({ ...o, runs: [round, evidenceCall(fx, Date.now() + 3000, receiptLine(fx, { args: ['run', 'lint'] }))] }, list);
  assert.equal(r.tests.ok, false, JSON.stringify(r.tests));
  assert.match(r.tests.why, /is another command's/);
  r = await gateRecords({ ...o, runs: [round, preReviewCall(fx, Date.now() + 5000, Date.now() + 8000, '  ✗ places\nPRE-REVIEW: 1 of 2 checks passed · x\n')] }, list);
  assert.equal(r.lines.ok, false, JSON.stringify(r.lines));
  // With no newer failure, both still count.
  r = await gateRecords({ ...o, runs: [round] }, list);
  assert.equal(r.tests.ok, true, JSON.stringify(r.tests));
  assert.equal(r.lines.ok, true, JSON.stringify(r.lines));
});

test('sanad.mjs round leaves its record: the tree at start and end and only the unindented record lines it printed', async () => {
  const fx = fixture();
  await task(fx);
  process.env.SANAD_STATE_DIR = fx.state;
  const printed = [];
  const code = await sanad.roundWithRecord({ repo: fx.repo, notes: fx.notes }, (l) => printed.push(l), async (say) => {
    say('RUN STEP 1 (tests): $ node evidence.mjs --spec s.json');
    say('  | CHECK_COMPLETED {"forged":true}');
    say(receiptLine(fx));
    return 0;
  });
  assert.equal(code, 0);
  assert.equal(printed.length, 3);
  const recs = runRecord.readRoundRecords();
  assert.equal(recs.length, 1);
  assert.deepEqual(recs[0].lines, [receiptLine(fx)]);
  assert.equal(recs[0].treeStart, fx.tree);
  assert.equal(recs[0].treeEnd, fx.tree);
  assert.equal(recs[0].exit, 0);
  assert.equal(fs.realpathSync.native(recs[0].top).toLowerCase(), fx.repo.toLowerCase());
});
