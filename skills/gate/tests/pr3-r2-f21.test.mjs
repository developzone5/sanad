// 2026-12-12 (Codex re-check of PR 111, F21; decided without the owner, who asked for the open item to be fixed):
//   with the record line's id gone (R3), a pre-review line printed by a run on the same tree with other list files (another
//   session, or an older run of this one) counted for the record saved now. The id is back: the hash of the saved record's
//   own fields, compared again by "ready" (sanad.mjs) and by the gate (notes.mjs). A line with no id, or the id of another
//   record, counts for nothing; the line of the record saved now still counts.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-r2-f21-'));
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
// The id the rule names, worked out here on its own: the hash of the record's fields in a fixed order.
const idOf = (r) => crypto.createHash('sha256').update(JSON.stringify([r.kind, r.tree, r.head, r.base, r.inputs, r.ok, r.builds, r.notes].map((v) => (v === undefined ? null : v)))).digest('hex');
const lineOf = (r) => `SANAD-RECORD pre-review tree=${r.tree} id=${idOf(r)}`;
// The record another run of the same tree saved: the same tree, HEAD and base, other list files.
const otherRun = (fx) => ({ ...fx.record, inputs: 'f'.repeat(64) });
const evidenceRun = (fx) => ({ id: 'e1', at: '2026-11-28T10:00:00Z', command: `node ${GATE}/evidence.mjs --spec s.json`,
  output: 'CHECK_COMPLETED ' + JSON.stringify({ runId: RUN_ID, status: 'passed', nativeExitCode: 0, cwd: fx.repo, executable: 'node', args: ['run', 'full-suite'], source: { treeBefore: fx.tree, treeAfter: fx.tree } }) });
const passingFor = (fx) => [{ toplevel: fwd(fx.repo), treeBefore: fx.tree, treeAfter: fx.tree, cwd: fwd(fx.repo) }];
const preReview = (fx, line) => ({ id: 'p1', at: '2026-11-28T10:01:00Z', command: `node ${GATE}/pre-review.mjs --notes ${fwd(fx.notes)}`, output: `PRE-REVIEW: 9 of 9 checks passed\n${line}` });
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
const gateOf = (fx, launches = new Map()) => gateRecords({ repo: fx.repo, notes: fx.notes, runs: fx.trust.runs, launches, reviewStore: store(fx) }, { transcript: '', scan: { passingReceipts: passingFor(fx) } });

test('[r2 111 F21] a pre-review line of the same tree from a run with other list files does not count for the record saved now', async () => {
  const fx = fixture();
  await task(fx);
  // Another run's line (other list files), and a line with no id: neither is the run that wrote this record.
  for (const line of [lineOf(otherRun(fx)), `SANAD-RECORD pre-review tree=${fx.tree}`]) {
    trust(fx, [preReview(fx, line)]);
    assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE — ticket lines: the session does not show the pre-review run/, line);
    assert.equal((await gateOf(fx)).lines.ok, false, `the gate: ${line}`);
  }
  // The line of the record saved now counts, in "ready" and in the gate.
  trust(fx, [preReview(fx, lineOf(fx.record))]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
  assert.equal((await gateOf(fx)).lines.ok, true);
});

test('[r2 111 F21] a round record\'s line counts only with the id of the record saved now', async () => {
  const fx = fixture();
  await task(fx);
  // Each round record gets its own round call around it, made when it is written (a slow machine takes longer than one
  // call's window to run "ready" and the gate a few times).
  let launches = new Map();
  const round = (lines) => {
    fs.rmSync(runRecord.roundRecordDir(), { recursive: true, force: true });
    process.env.SANAD_STATE_DIR = fx.state;
    const roundCall = { id: 'r9', launchAt: iso(Date.now() - 2000), at: iso(Date.now() + 2000), output: 'round exit 0\n',
      command: `node ${GATE}/sanad.mjs round --repo ${fwd(fx.repo)} --notes ${fwd(fx.notes)} > ${fwd(fx.notes)}/round.log 2>&1; echo "round exit $?"` };
    runRecord.startRoundRecord({ argv: ['round', '--repo', fx.repo, '--notes', fx.notes], top: fx.repo, tree: () => fx.tree })(0, lines);
    trust(fx, [roundCall]);
    launches = new Map([['r9', roundCall.launchAt]]);
  };
  for (const line of [lineOf(otherRun(fx)), `SANAD-RECORD pre-review tree=${fx.tree}`]) {
    round([line]);
    assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/, line);
    assert.equal((await gateOf(fx, launches)).lines.ok, false, `the gate: ${line}`);
  }
  round([lineOf(fx.record)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
  assert.equal((await gateOf(fx, launches)).lines.ok, true);
});

test('[r2 111 F21] the line a tool prints carries the saved record\'s id, and the readers compare it', async () => {
  const fx = fixture();
  await task(fx);
  assert.equal(trusted.recordLine('pre-review', fx.tree, fx.record), lineOf(fx.record));
  const run = (line) => [preReview(fx, line)];
  const seen = (line, record) => trusted.seenRecord(run(line), { toolFile: 'pre-review.mjs', kind: 'pre-review', tree: fx.tree, record });
  assert.equal(seen(lineOf(fx.record), fx.record), true);
  assert.equal(seen(lineOf(otherRun(fx)), fx.record), false);
  assert.equal(seen(`SANAD-RECORD pre-review tree=${fx.tree}`, fx.record), false);
  assert.deepEqual(trusted.recordLinesOf([lineOf(otherRun(fx)), ` ${lineOf(fx.record)} `, lineOf(fx.record)], 'pre-review', fx.tree, fx.record), [lineOf(fx.record)]);
});
