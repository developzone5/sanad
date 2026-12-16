// 2026-12-12 (owner, PR 3 item 7, D9):
//   R3: the record line's id (the record's own hash) and the count of record lines from calls that ran other commands too
//       stood only against a forged line, and no guard reads them: both are gone. A record line with no id, or with an id
//       that is not the record's hash, counts for this tree, and never for another tree.
//       F21 (2026-12-12, Codex re-check of PR 111, decided without the owner): the id is back and compared, so a line with
//       no id or a wrong id now counts for nothing. The count of call shapes stays gone.
//   R1: the PR text is checked only by "ready" now (the check-pr-body step is gone), so its item names every problem, not
//       the first four.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../scripts/sanad.mjs';
import { gateRecords } from '../scripts/notes.mjs';
import { writeEntry, codeFingerprint } from '../scripts/proof-record.mjs';
import { rememberFullRun, notesInputs, BEFORE_PROOF_FILES } from '../scripts/pre-review-cache.mjs';
import * as trusted from '../scripts/trusted.mjs';
import * as runRecord from '../scripts/run-record.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-ready-records-'));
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
  const fx = { dir, repo: fs.realpathSync.native(repo), notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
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
async function task(fx) {
  await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--engine', 'claude', '--suite', 'node run full-suite', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs');
  note(fx, 'lines.md', 'T1. the list shows the due date\n');
  note(fx, 'places.md', 'P1 · a.js · lines 1 → C1\n');
  note(fx, 'siblings.md', 'S1 · b.js:3 the same rule → none: not the same rule\n');
  note(fx, 'check.md', '[T1] the due date is shown\n');
  note(fx, 'size.txt', 'small\n');
  fs.writeFileSync(path.join(fx.repo, 'a.js'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix');
  fx.head = gitIn(fx.repo, 'rev-parse', 'HEAD');
  fx.tree = gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}');
  const file = path.join(fx.notes, 'task.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), startedAt: '2026-11-28T07:00:00.000Z' }));
  process.env.SANAD_STATE_DIR = fx.state;
  writeEntry(fx.repo, 'k1', { ok: true, breaks: 2, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {} });
  fx.record = rememberFullRun(fx.repo, { tree: fx.tree, head: fx.head, base: 'base', inputs: notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(fx.notes, n))), notes: fx.notes });
}
const GATE = decodeURIComponent(new URL('../scripts/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const fwd = (p) => p.replace(/\\/g, '/');
const iso = (ms) => new Date(ms).toISOString();
const RUN_ID = '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';
const HEX64 = '0123456789abcdef'.repeat(4);
const evidenceRun = (fx) => ({ id: 'e1', at: '2026-11-28T10:00:00Z', command: `node ${GATE}/evidence.mjs --spec s.json`,
  output: 'CHECK_COMPLETED ' + JSON.stringify({ runId: RUN_ID, status: 'passed', nativeExitCode: 0, cwd: fx.repo, executable: 'node', args: ['run', 'full-suite'], source: { treeBefore: fx.tree, treeAfter: fx.tree } }) });
const passingFor = (fx) => [{ toplevel: fwd(fx.repo), treeBefore: fx.tree, treeAfter: fx.tree, cwd: fwd(fx.repo) }];
// A pre-review call that printed `line`; `extra` runs another command in the same call.
const preReview = (fx, line, extra = '') => ({ id: 'p1', at: '2026-11-28T10:01:00Z', command: `${extra}node ${GATE}/pre-review.mjs --notes ${fwd(fx.notes)}`, output: `PRE-REVIEW: 9 of 9 checks passed\n${line}` });
const startRun = (fx) => ({ id: 's0', at: '2026-11-28T08:00:00Z', command: `node ${GATE}/sanad.mjs start --repo ${fwd(fx.repo)} --notes ${fwd(fx.notes)}`, output: `START: task notes ${fwd(fx.notes)} for ${fx.repo}` });
const store = (fx) => ({ identity: () => 'dir:x', load: () => [{ repo: 'dir:x', commits: [fx.head], head: fx.head, tree: fx.tree, base: 'b' }] });
const fresh = { id: 'r1', seat: 'fresh eyes', launchAt: '2026-11-28T09:00:00Z', doneAt: '2026-11-28T09:10:00Z' };
class Prompts extends Map { constructor(text) { super(); this.text = text; } get(id) { return super.has(id) ? super.get(id) : this.text; } }
function trust(fx, runs) {
  fx.notesList = { known: true, all: [], reviews: [fresh], passing: passingFor(fx), transcript: '' };
  fx.trust = { size: 'small', reviewStore: store(fx), runs: [startRun(fx), evidenceRun(fx), ...runs], prompts: new Prompts(`Read the brief at ${fwd(fx.notes)}/brief-fresh.md`) };
  const file = path.join(fx.notes, 'codex-review.md');
  fs.writeFileSync(file, 'RECOMMEND: PASS\n');
  fs.utimesSync(file, new Date('2026-11-28T09:15:00Z'), new Date('2026-11-28T09:15:00Z'));
}
const item = (out, id) => (new RegExp(`^READY (done    |NOT DONE) — ${id}: (.*)$`, 'm').exec(out) || [])[0] || '';

// 2026-12-12 (Codex re-check of PR 111, F21; decided without the owner): the id is back and compared (trusted.mjs
// recordId), so the two R3 tests below now hold the F21 rule: a line with no id, or a wrong id, counts for nothing; the
// line of the record saved now counts, and never for another tree. The count of call shapes stays gone (R3).
const ownLine = (fx) => trusted.recordLine('pre-review', fx.tree, fx.record);
test('[R3, F21] a pre-review record line counts only with the saved record\'s id, and never for another tree', async () => {
  const fx = fixture();
  await task(fx);
  trust(fx, [preReview(fx, ownLine(fx))]);
  const done = (await cmd(fx, 'ready')).out;
  assert.match(item(done, 'ticket lines'), /^READY done/, done);
  assert.doesNotMatch(done, /READY note — records/, 'no count of call shapes');
  for (const line of [`SANAD-RECORD pre-review tree=${fx.tree}`, `SANAD-RECORD pre-review tree=${fx.tree} id=${HEX64}`, `SANAD-RECORD pre-review tree=${fx.tree} id=x`]) {
    trust(fx, [preReview(fx, line)]);
    assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE — ticket lines: the session does not show the pre-review run/, line);
  }
  // A line of another tree, or of another kind, is no record of this tree.
  for (const line of [`SANAD-RECORD pre-review tree=${'b'.repeat(40)}`, ownLine(fx).replace(fx.tree, 'b'.repeat(40)), ownLine(fx).replace('pre-review', 'red-proof')]) {
    trust(fx, [preReview(fx, line)]);
    assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE — ticket lines: the session does not show the pre-review run/, line);
  }
  // A call that ran other commands too still counts, and nothing is said about its shape.
  trust(fx, [preReview(fx, ownLine(fx), 'echo go && ')]);
  const out = (await cmd(fx, 'ready')).out;
  assert.match(item(out, 'ticket lines'), /^READY done/);
  assert.doesNotMatch(out, /came from a call that ran other commands too/);
  // An echo of the record words is still no run of the tool.
  trust(fx, [{ ...preReview(fx, ownLine(fx)), command: `echo "${ownLine(fx)}" # pre-review.mjs` }]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
});

test('[R3, F21] the record line a tool prints carries the saved record\'s id; a round record\'s line counts only with it', async () => {
  const fx = fixture();
  await task(fx);
  assert.equal(trusted.recordLine('pre-review', fx.tree, fx.record), `SANAD-RECORD pre-review tree=${fx.tree} id=${trusted.recordId(fx.record)}`);
  // Each round record gets its own round call around it, made at the time it is written: a slow machine (Windows on
  // GitHub) can take longer than one call's window to run "ready" a few times.
  let roundCall = null;
  const round = (lines, tree = fx.tree) => {
    fs.rmSync(runRecord.roundRecordDir(), { recursive: true, force: true });
    process.env.SANAD_STATE_DIR = fx.state;
    roundCall = { id: 'r9', launchAt: iso(Date.now() - 2000), at: iso(Date.now() + 2000), output: 'round exit 0\n',
      command: `node ${GATE}/sanad.mjs round --repo ${fwd(fx.repo)} --notes ${fwd(fx.notes)} > ${fwd(fx.notes)}/round.log 2>&1; echo "round exit $?"` };
    runRecord.startRoundRecord({ argv: ['round', '--repo', fx.repo, '--notes', fx.notes], top: fx.repo, tree: () => tree })(0, lines);
    trust(fx, [roundCall]);
  };
  // A round record whose line carries an id that is not this record's hash, or no id: no run of this record.
  for (const line of [`SANAD-RECORD pre-review tree=${fx.tree} id=${HEX64}`, `SANAD-RECORD pre-review tree=${fx.tree}`]) {
    round([line]);
    assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/, line);
  }
  round([ownLine(fx)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
  // The same verdict in the gate (notes.mjs gateRecords reads it as ready does).
  const gate = await gateRecords({ repo: fx.repo, notes: fx.notes, runs: fx.trust.runs, launches: new Map([['r9', roundCall.launchAt]]), reviewStore: store(fx) }, { transcript: '', scan: { passingReceipts: passingFor(fx) } });
  assert.equal(gate.lines.ok, true, JSON.stringify(gate.lines));
  assert.equal('shapes' in gate, false, 'the gate prints no count of call shapes');
  // A round record of another tree holds no run of this one.
  round([`SANAD-RECORD pre-review tree=${'b'.repeat(40)}`], 'b'.repeat(40));
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
});

test('[R1] ready names every problem of the PR text, not the first four', async () => {
  const fx = fixture();
  await task(fx);
  trust(fx, [preReview(fx, ownLine(fx))]);
  // Six placeholders, on six lines: every one is named.
  note(fx, 'pr-body.md', ['## What changed', '', ...[1, 2, 3, 4, 5, 6].map((n) => `- item ${n}: <fill this in>`), ''].join('\n'));
  const row = item((await cmd(fx, 'ready')).out, 'PR text');
  assert.match(row, /^READY NOT DONE — PR text: /, row);
  const named = row.match(/placeholder on line \d+/g) || [];
  assert.equal(named.length, 6, row);
  assert.deepEqual(named, [3, 4, 5, 6, 7, 8].map((n) => `placeholder on line ${n}`));
});

test('[R1] a change the user kept as one job needs a "One job:" line in the PR text: ready names it', async () => {
  const fx = fixture();
  await task(fx);
  trust(fx, [preReview(fx, ownLine(fx))]);
  gitIn(fx.repo, 'config', 'branch.feat.sanadOneJob', 'keep it as one');
  note(fx, 'pr-body.md', ['## What changed', '', '- the a value', ''].join('\n'));
  const row = item((await cmd(fx, 'ready')).out, 'PR text');
  assert.match(row, /^READY NOT DONE — PR text: .*no "One job: <why this is one PR>" line, and the user kept this change as one PR \("keep it as one"\)/, row);
  // With the line, that problem is gone.
  note(fx, 'pr-body.md', ['## What changed', '', '- the a value', '', 'One job: one value, one test.', ''].join('\n'));
  assert.doesNotMatch(item((await cmd(fx, 'ready')).out, 'PR text'), /One job/);
});
