// Codex re-check of PR 111, round 6 (2026-12-13). The owner's rule: "a result counts only when its record names this task's
// own notes folder by full path". F1: a pre-review run given a relative --notes, its record line shown, counted in "ready"
// and the gate (directly and from a round record), and so did a run for another folder with the same list files. F2: a
// shell line that ran `sanad.mjs status --notes A` before task B's filtered pre-review call was read by its first --notes,
// so task A got the credit. A real pre-review run (its checks faked) writes each record here; temp state, notes and repo
// folders only. Nothing is written in a real session folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main, filteredRunsFor } from '../scripts/sanad.mjs';
import { gateRecords } from '../scripts/notes.mjs';
import { writeEntry, codeFingerprint } from '../scripts/proof-record.mjs';
import { readFullRun } from '../scripts/pre-review-cache.mjs';
import { preReview } from '../scripts/pre-review.mjs';
import * as trusted from '../scripts/trusted.mjs';
import * as runRecord from '../scripts/run-record.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-r6-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state-of-this-file');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
delete process.env.SANAD_PROJECTS_DIR;
let n = 0;
const fwd = (p) => p.replace(/\\/g, '/');
const iso = (ms) => new Date(ms).toISOString();
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const note = (dir, name, text) => fs.writeFileSync(path.join(dir, name), text);

// A started task with its lists, one commit and a proof entry; no pre-review record yet.
async function fixture() {
  const dir = path.join(root, `case-${++n}`);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  gitIn(repo, 'add', 'a.js');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  const fx = { dir, repo: fs.realpathSync.native(repo), notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
  process.env.SANAD_STATE_DIR = fx.state;
  await cmd(fx, 'start', '--notes', fx.notes, '--base', 'base', '--engine', 'claude', '--suite', 'node run full-suite', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs');
  note(fx.notes, 'lines.md', 'T1. the list shows the due date\n');
  note(fx.notes, 'places.md', 'P1 · a.js · lines 1 → C1\n');
  note(fx.notes, 'siblings.md', 'S1 · b.js:3 the same rule → none: not the same rule\n');
  note(fx.notes, 'check.md', '[T1] the due date is shown\n');
  note(fx.notes, 'size.txt', 'small\n');
  fs.writeFileSync(path.join(fx.repo, 'a.js'), 'export const a = 2;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix');
  fx.head = gitIn(fx.repo, 'rev-parse', 'HEAD');
  fx.tree = gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}');
  const file = path.join(fx.notes, 'task.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), startedAt: '2026-11-28T07:00:00.000Z' }));
  process.env.SANAD_STATE_DIR = fx.state;
  writeEntry(fx.repo, 'k1', { ok: true, breaks: 2, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {} });
  return fx;
}
async function cmd(fx, name, ...args) {
  process.env.SANAD_STATE_DIR = fx.state;
  const lines = [];
  const status = await main([name, '--repo', fx.repo, ...args], (l) => lines.push(l), { sessionNotes: () => fx.notesList, trust: fx.trust });
  return { status, out: lines.join('\n') };
}
// A whole pre-review run of the folder `folder`, every check passing (faked); `word` is --notes as typed (the CLI passes it
// as notesArg, and the folder it names as notes). It saves the record as the real tool does.
async function preReviewRun(fx, folder, word) {
  process.env.SANAD_STATE_DIR = fx.state;
  const at = (f) => path.join(folder, f);
  const r = await preReview({ repo: fx.repo, base: 'base', node: process.execPath, remote: null, noCache: true, notes: folder, notesArg: word,
    lines: at('lines.md'), check: at('check.md'), places: at('places.md'), siblings: at('siblings.md'), run: (c) => Promise.resolve({ ...c, code: 0, out: '', ms: 1 }) });
  assert.equal(r.ok, true, r.text);
  fx.savedAt = Date.now();
  return r.text;
}
const GATE = decodeURIComponent(new URL('../scripts/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/$/, '');
const RUN_ID = '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';
const evidenceRun = (fx) => ({ id: 'e1', at: '2026-11-28T10:00:00Z', command: `node ${GATE}/evidence.mjs --spec s.json`,
  output: 'CHECK_COMPLETED ' + JSON.stringify({ runId: RUN_ID, status: 'passed', nativeExitCode: 0, cwd: fx.repo, executable: 'node', args: ['run', 'full-suite'], source: { treeBefore: fx.tree, treeAfter: fx.tree } }) });
const passingFor = (fx) => [{ toplevel: fwd(fx.repo), treeBefore: fx.tree, treeAfter: fx.tree, cwd: fwd(fx.repo) }];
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
const gateOf = (fx, notes = fx.notes, launches = new Map()) => gateRecords({ repo: fx.repo, notes, runs: fx.trust.runs, launches, reviewStore: store(fx) }, { transcript: '', scan: { passingReceipts: passingFor(fx) } });
// A pre-review call that printed its whole output, the record line last.
const direct = (fx, word, output) => ({ id: 'p1', at: '2026-11-28T10:01:00Z', command: `node ${GATE}/pre-review.mjs --repo ${fwd(fx.repo)} --base base --notes ${word}`, output });
const recordLineNow = (fx) => { const r = readFullRun(fx.repo); return trusted.recordLine('pre-review', r.tree, r); };
// A round record that holds `lines`, with the round call the session shows around it.
function round(fx, lines) {
  fs.rmSync(runRecord.roundRecordDir(), { recursive: true, force: true });
  process.env.SANAD_STATE_DIR = fx.state;
  const roundCall = { id: 'r9', launchAt: iso(Date.now() - 2000), at: iso(Date.now() + 2000), output: 'round exit 0\n',
    command: `node ${GATE}/sanad.mjs round --repo ${fwd(fx.repo)} --notes ${fwd(fx.notes)} > ${fwd(fx.notes)}/round.log 2>&1; echo "round exit $?"` };
  runRecord.startRoundRecord({ argv: ['round', '--repo', fx.repo, '--notes', fx.notes], top: fx.repo, tree: () => fx.tree })(0, lines);
  trust(fx, [roundCall]);
  return new Map([['r9', roundCall.launchAt]]);
}
const NAMES_NO_FOLDER = /^READY NOT DONE — ticket lines: the last whole pre-review run that passed does not name this task's notes folder by full path: run /;

test('[r4 111 F1] a pre-review run given a relative --notes counts for no task, its record line shown or held by a round', async () => {
  const fx = await fixture();
  // The run as typed from the task's parent folder: `--notes notes`.
  const text = await preReviewRun(fx, fx.notes, 'notes');
  assert.equal(readFullRun(fx.repo).notes, '', 'the record names no folder');
  assert.match(text, /^NOT COUNTED: --notes is not a full path/m);
  trust(fx, [direct(fx, 'notes', text)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), NAMES_NO_FOLDER);
  assert.equal((await gateOf(fx)).lines.ok, false, 'the gate');
  // The same line held by a round record.
  const launches = round(fx, [recordLineNow(fx)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), NAMES_NO_FOLDER, 'a round record');
  assert.equal((await gateOf(fx, fx.notes, launches)).lines.ok, false, 'the gate, a round record');
});

test('[r4 111 F1] a run for another folder with the same list files does not count for this task; its own full path does', async () => {
  const fx = await fixture();
  const other = path.join(fx.dir, 'other-notes');
  fs.cpSync(fx.notes, other, { recursive: true });
  const text = await preReviewRun(fx, other, fwd(other));
  assert.equal(readFullRun(fx.repo).notes, fwd(other), 'the record names the folder it ran on');
  trust(fx, [direct(fx, fwd(other), text)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), NAMES_NO_FOLDER);
  assert.equal((await gateOf(fx)).lines.ok, false, 'the gate');
  const launches = round(fx, [recordLineNow(fx)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), NAMES_NO_FOLDER, 'a round record');
  assert.equal((await gateOf(fx, fx.notes, launches)).lines.ok, false, 'the gate, a round record');
  // Still working: this task's own full path, shown directly or held by a round record.
  const own = await preReviewRun(fx, fx.notes, fwd(fx.notes));
  assert.equal(readFullRun(fx.repo).notes, fwd(fx.notes));
  assert.doesNotMatch(own, /NOT COUNTED/);
  trust(fx, [direct(fx, fwd(fx.notes), own)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
  assert.equal((await gateOf(fx)).lines.ok, true, 'the gate');
  const held = round(fx, [recordLineNow(fx)]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/, 'a round record');
  assert.equal((await gateOf(fx, fx.notes, held)).lines.ok, true, 'the gate, a round record');
});

test('[r4 111 F2] task A\'s status call before task B\'s filtered pre-review call gives A no credit; B\'s own call counts', async () => {
  const fx = await fixture();
  const b = path.join(fx.dir, 'notes-b');
  fs.cpSync(fx.notes, b, { recursive: true });
  await preReviewRun(fx, b, fwd(b));
  const record = readFullRun(fx.repo);
  const call = (command) => ({ id: 'p7', launchAt: iso(fx.savedAt - 60e3), at: iso(fx.savedAt + 600e3), output: '  ✓ lint\n  ✓ places\n', command });
  const preB = `node ${GATE}/pre-review.mjs --repo ${fwd(fx.repo)} --base base --notes ${fwd(b)} 2>&1 | tail -n 3`;
  const both = call(`node ${GATE}/sanad.mjs status --repo ${fwd(fx.repo)} --notes ${fwd(fx.notes)} && ${preB}`);
  assert.deepEqual(filteredRunsFor([both], record, fx.notes), [], 'task A');
  trust(fx, [both]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY NOT DONE/);
  assert.equal((await gateOf(fx)).lines.ok, false, 'the gate, task A');
  // B: its own call's --notes, after the status call of A.
  assert.deepEqual(filteredRunsFor([both], record, b), [both], 'task B');
  assert.equal((await gateOf(fx, b)).lines.ok, true, 'the gate, task B');
  // Two pre-review calls in one line: which one wrote the record is not certain.
  const twice = call(`${preB}; ${preB}`);
  assert.deepEqual(filteredRunsFor([twice], record, b), [], 'two pre-review calls');
});

// 2026-12-13 (Codex re-check r5 of PR 111).
test('[r5 111 F2] a pre-review call whose script path and repository are quoted, with a space and ( ), counts', async () => {
  const fx = await fixture();
  await preReviewRun(fx, fx.notes, fwd(fx.notes));
  const record = readFullRun(fx.repo);
  const call = (command) => ({ id: 'p8', launchAt: iso(fx.savedAt - 60e3), at: iso(fx.savedAt + 600e3), output: '  ✓ lint\n', command });
  // The control: the same call with nothing quoted counts (a path is quoted only when it holds a space, as under a temp
  // folder in C:/Users/Jane Doe/: Codex re-check r6, PR 111).
  const q = (p) => (/\s/.test(p) ? `"${p}"` : p);
  const plain = call(`node ${q(`${GATE}/pre-review.mjs`)} --repo ${q(fwd(fx.repo))} --base base --notes ${q(fwd(fx.notes))} 2>&1 | tail -n 3`);
  assert.deepEqual(filteredRunsFor([plain], record, fx.notes), [plain]);
  const quoted = call(`node "C:/Users/Jane Doe/sanad/skills/gate/scripts/pre-review.mjs" --repo "C:/Users/Jane Doe/repo (1)" --base "base" --notes "${fwd(fx.notes)}" 2>&1 | tail -n 3`);
  assert.deepEqual(filteredRunsFor([quoted], record, fx.notes), [quoted]);
  // Still refused: another task's folder in the same quoted shape.
  const other = call(`node "C:/Users/Jane Doe/sanad/skills/gate/scripts/pre-review.mjs" --repo "C:/Users/Jane Doe/repo (1)" --base "base" --notes "${fwd(path.join(fx.dir, 'notes-b'))}"`);
  assert.deepEqual(filteredRunsFor([other], record, fx.notes), []);
});

test('[r4 111 F1] the pre-review line "ready" prints names the notes folder by full path, and a run of it counts', async () => {
  const fx = await fixture();
  trust(fx, []);
  const why = item((await cmd(fx, 'ready')).out, 'ticket lines');
  // 2026-12-13 (Codex re-check r5, PR 111 F3): the script's path may be quoted (a checkout under C:/Users/Jane Doe/).
  const printed = /: run (node (?:"[^"]*pre-review\.mjs"|'[^']*pre-review\.mjs'|\S+pre-review\.mjs\S*) .*--notes ("[^"]+"|'[^']+'|\S+))$/.exec(why);
  assert.ok(printed, why);
  const word = printed[2].replace(/^(["'])(.*)\1$/, '$2');
  assert.ok(path.isAbsolute(word), word);
  assert.equal(path.resolve(word), path.resolve(fx.notes));
  // The run of that very line, as the CLI gives it (notes: the folder; notesArg: the word as typed).
  const text = await preReviewRun(fx, path.resolve(word), word);
  assert.equal(readFullRun(fx.repo).notes, fwd(path.resolve(word)), 'the record names the folder');
  trust(fx, [{ id: 'p1', at: '2026-11-28T10:01:00Z', command: printed[1], output: text }]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/);
  assert.equal((await gateOf(fx)).lines.ok, true, 'the gate');
  // Its output filtered: the call's own --notes and the record name this folder.
  const cut = { id: 'p2', launchAt: iso(fx.savedAt - 60e3), at: iso(fx.savedAt + 600e3), output: '  ✓ lint\n', command: `${printed[1]} 2>&1 | tail -n 3` };
  trust(fx, [cut]);
  assert.match(item((await cmd(fx, 'ready')).out, 'ticket lines'), /^READY done/, 'filtered');
  assert.equal((await gateOf(fx)).lines.ok, true, 'the gate, filtered');
});
