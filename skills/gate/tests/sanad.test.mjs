import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import cp, { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { main, readFacts, evidenceBlock, openCount, proofStartedEarly } from '../scripts/sanad.mjs';
import { writeEntry, codeFingerprint } from '../scripts/proof-record.mjs';
import { rememberFullRun, notesInputs, BEFORE_PROOF_FILES } from '../scripts/pre-review-cache.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'sanad.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-next-'));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const gitEnv = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
Object.assign(process.env, gitEnv);
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
// A repository whose path has a space, with a base branch and a task branch; notes and state outside it.
function fixture() {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'my repo');
  fs.mkdirSync(repo, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  // 2026-12-08 (last fix part 2, C6): "left to CI" needs the repo's CI to run the suite; these cases say so.
  // 2026-12-13 (owner, CI answer): the owner's saved answer says it (git config sanad.suiteInCi); no CI file is read.
  gitIn(repo, 'config', '--local', 'sanad.suiteInCi', 'yes');
  gitIn(repo, 'add', 'a.js');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'checkout', '-q', '-b', 'feat');
  return { dir, repo, notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
}
function run(fx, ...args) {
  const env = { ...process.env, ...gitEnv, SANAD_STATE_DIR: fx.state };
  delete env.CLAUDE_CODE_SESSION_ID; // a Codex host has no session id
  const r = spawnSync(process.execPath, [script, ...args], { cwd: fx.cwd || fx.repo, encoding: 'utf8', windowsHide: true, env });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
// In this process, with the session's notes given by the test: the notes come from the session log, which a
// test folder does not have. fx.notesList is what the scanner would say: { known, all: [{ n, kind, state, text }] }.
async function runIn(fx, cmd, ...args) {
  process.env.SANAD_STATE_DIR = fx.state;
  const lines = [];
  const status = await main([cmd, '--repo', fx.repo, ...args], (l) => lines.push(l), { sessionNotes: () => fx.notesList });
  return { status, out: lines.join('\n') };
}
const start = (fx) => run(fx, 'start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'base', '--suite', 'node run full-suite', '--side', 'page', '--fix-files', 'a.js', '--', 'node', '--test', 'a.test.mjs');
const note = (fx, name, text) => fs.writeFileSync(path.join(fx.notes, name), text);
// A whole `pre-review --before-proof` run that passed on the work tree as it is now (pre-review-cache.mjs).
async function beforeProofPassedHere(fx) {
  const cache = await import('../scripts/pre-review-cache.mjs');
  const keep = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = fx.state;
  // For the task's base, as sanad.mjs reads it (re-check 4: a pass is for one base).
  let base = '';
  try { base = JSON.parse(fs.readFileSync(path.join(fx.notes, 'task.json'), 'utf8')).base || ''; } catch { /* none */ }
  if (!base) { let i = ''; try { i = cp.execFileSync('git', ['-C', fx.repo, 'config', '--get', 'sanad.integration'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* unset */ } base = 'origin/' + (i || 'staging'); }
  try { cache.rememberBeforeProof(fx.repo, cache.workTree(fx.repo), true, cache.notesInputs(cache.BEFORE_PROOF_FILES.map((n) => path.join(fx.notes, n))), undefined, base); } finally { if (keep === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = keep; }
}
// The author's own read of its diff (the self-read step), recorded for the commit at HEAD.
const selfRead = (fx, found = 'none') => run(fx, 'self-read', '--repo', fx.repo, '--notes', fx.notes, '--found', found);
// A commit the author has read (the steps after the self-read step); `read: false` leaves the step due.
const commit = (fx, text, { read = true } = {}) => {
  fs.writeFileSync(path.join(fx.repo, 'a.js'), text); gitIn(fx.repo, 'add', 'a.js'); gitIn(fx.repo, 'commit', '-q', '-m', 'change');
  if (read && fs.existsSync(path.join(fx.notes, 'task.json'))) selfRead(fx);
  return gitIn(fx.repo, 'rev-parse', 'HEAD');
};
const stepsOf = (out) => [...out.matchAll(/^STEP (\S+)/gm)].map((m) => m[1]);
const proved = (fx, extra = {}) => { process.env.SANAD_STATE_DIR = fx.state; writeEntry(fx.repo, 'k1', { ok: true, breaks: 2, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {}, ...extra }); };
const receipt = (fx, tree, name = 'check-1') => { fs.mkdirSync(path.join(fx.notes, 'evidence', name), { recursive: true }); fs.writeFileSync(path.join(fx.notes, 'evidence', name, 'metadata.json'), JSON.stringify({ runId: 'r1', status: 'passed', executable: 'node', args: ['run', 'full-suite'], source: { treeBefore: tree, treeAfter: tree } })); };
const pinFile = (fx, pins) => note(fx, 'review-pin.json', JSON.stringify({ version: 1, pins }));
// The lists of a task that reached the size line.
function upToSize(fx) {
  note(fx, 'lines.md', 'T1 the list shows the due date\n');
  note(fx, 'places.md', 'P1 · a.js · lines 1 → C1\n');
  note(fx, 'siblings.md', 'S1 · b.js:3 the same rule → none: not the same rule\n');
  note(fx, 'check.md', '[T1] the due date is shown\n');
  note(fx, 'size.txt', 'small\n');
  // 2026-12-16 (Codex review PR 113, family 22): the plan stop's two checks pass; their steps are done only by these files
  // now, never by a commit.
  note(fx, 'rests-on.md', '# What this change rests on\n- [rests on it] the list reads the due date from a.js today | checked: a.js, the only reader of the date\n');
  note(fx, 'promises.md', '# What this change promises\n- the due date is shown on every row of the list | test: a.test.mjs, the due date test\n');
}

// 2026-11-30 (owner, light path A): the small path has no break plan, the one-run proof, and its suite is left to CI.
test('each state of a small task prints its due step, with every path filled', async () => {
  const fx = fixture();
  const first = start(fx);
  assert.equal(first.status, 0, first.out);
  const n = fx.notes.replace(/\\/g, '/');
  // 2026-11-28 (batch b task 3): the places search is printed beside the start, for a helper while the builder reads.
  assert.deepEqual(stepsOf(first.out), ['start', 'places']);
  assert.ok(first.out.includes(`--out ${n}/lines.md`), first.out);
  note(fx, 'lines.md', 'T1 the list shows the due date\n');
  let r = run(fx, 'next');
  assert.deepEqual(stepsOf(r.out), ['places']);
  // The repository path has a space: it is one quoted word, and the notes path is whole.
  assert.ok(r.out.includes(`--repo '${fx.repo.replace(/\\/g, '/')}'`) || r.out.includes(`--repo '`), r.out);
  assert.ok(r.out.includes(`--out ${n}/places.md`), r.out);
  note(fx, 'places.md', 'P1 · a.js · lines 1 → \n');
  assert.deepEqual(stepsOf(run(fx, 'next').out), ['check-lines', 'second-look']);
  note(fx, 'siblings.md', 'S1 · b.js:3 the same rule → none: not the same rule\n');
  note(fx, 'check.md', '[T1] the due date is shown\n');
  r = run(fx, 'next');
  assert.deepEqual(stepsOf(r.out), ['places-closed']);
  assert.match(r.out, /open: 1 place\(s\), 0 second-look line\(s\)/);

  // A list marked closed by hand in task.json is printed again: its own file says it is open.
  const task = JSON.parse(fs.readFileSync(path.join(fx.notes, 'task.json'), 'utf8'));
  fs.writeFileSync(path.join(fx.notes, 'task.json'), JSON.stringify({ ...task, done: { 'places-closed': true, proof: true, review: true }, closed: ['places'], placesClosed: true }));
  assert.deepEqual(stepsOf(run(fx, 'next').out), ['places-closed']);

  note(fx, 'places.md', 'P1 · a.js · lines 1 → C1\n');
  assert.deepEqual(stepsOf(run(fx, 'next').out), ['size']);
  note(fx, 'size.txt', 'small\n');
  // 2026-12-15 (owner, 1.5.0 item 38): the plan's "What this change rests on" section comes before any code.
  assert.deepEqual(stepsOf(run(fx, 'next').out), ['rests-on']);
  note(fx, 'rests-on.md', '# What this change rests on\n- [rests on it] the list reads the due date from a.js today | checked: a.js, the only reader of the date\n');
  // 2026-12-15 (owner, 1.5.0 item 48): then the plan's promises, each with its test.
  assert.deepEqual(stepsOf(run(fx, 'next').out), ['promises']);
  note(fx, 'promises.md', '# What this change promises\n- the due date is shown on every row of the list | test: a.test.mjs, the due date test\n');
  assert.deepEqual(stepsOf(run(fx, 'next').out), ['tests-fix']);
  fs.writeFileSync(path.join(fx.repo, 'a.js'), 'export const a = 2;\n');
  r = run(fx, 'next');
  assert.deepEqual(stepsOf(r.out), ['new-tests-once', 'commit']);
  assert.match(r.out, /\$ cd '[^']*my repo' && node --test a\.test\.mjs/);
  gitIn(fx.repo, 'commit', '-q', '-am', 'fix');
  // 2026-11-22 (owner, PR 3 item 1): the author reads its own diff before the checks, the proof and the review.
  r = run(fx, 'next');
  assert.deepEqual(stepsOf(r.out), ['self-read']);
  assert.match(r.out, /\$ git -C \S+.* diff base\.\.\.HEAD/);
  assert.match(r.out, /"Every change" lines of \S*review-checklist\.md/);
  assert.match(r.out, /\$ node \S*sanad\.mjs self-read --repo .* --found FOUND/);
  // An uncommitted edit: nothing is recorded, and the step stays due.
  fs.writeFileSync(path.join(fx.repo, 'a.js'), 'export const a = 3;\n');
  const dirty = selfRead(fx);
  assert.equal(dirty.status, 1, dirty.out);
  assert.match(dirty.out, /SELF-READ: not recorded — commit the change first/);
  gitIn(fx.repo, 'checkout', '--', 'a.js');
  assert.equal(selfRead(fx, '').status, 2);
  const read = selfRead(fx, 'none');
  assert.equal(read.status, 0, read.out);
  assert.match(read.out, /^SELF-READ: recorded for commit [0-9a-f]{10} — none$/m);
  r = run(fx, 'next');
  // 2026-12-12 (owner, PR 2 item 1, D1): the checks before the proof, the proof and the review are due together.
  assert.deepEqual(stepsOf(r.out), ['checks-before-proof', 'proof', 'review']);
  // A later commit makes the step due again: the record is for the commit read. (2026-12-08, C5: a commit with the same
  // tree, such as a squash, carries the read over; this one changes a file.)
  fs.writeFileSync(path.join(fx.repo, 'a.js'), 'export const a = 22;\n');
  gitIn(fx.repo, 'commit', '-q', '-am', 'one more');
  assert.deepEqual(stepsOf(run(fx, 'next').out), ['self-read']);
  assert.equal(selfRead(fx, 'fixed the empty-list case; test a.test.mjs').status, 0);
  r = run(fx, 'next');
  assert.deepEqual(stepsOf(r.out), ['checks-before-proof', 'proof', 'review']);
  // 2026-11-23 (owner, one proof per round): every part, in the foreground. 2026-12-12 (PR 2 item 1, D1): the proof no
  // longer waits for its pass.
  assert.match(r.out, /^ {2}\$ node \S*pre-review\.mjs --before-proof --repo '[^']*my repo' --base \S+ --was small/m);
  assert.doesNotMatch(r.out, /--part code/);
  note(fx, 'breaks.json', JSON.stringify([{ name: 'b1', file: 'a.js', find: 'a = 2', put: 'a = 1', mustFail: ['x'] }]));
  r = run(fx, 'next');
  assert.deepEqual(stepsOf(r.out), ['checks-before-proof', 'proof', 'review'], 'D1: the proof is printed beside checks that have not passed');
  // The checks passed on this code (what a passing `pre-review --before-proof` keeps): the proof is due, and
  // (2026-11-30, owner, part D task 1) the first review starts beside it.
  await beforeProofPassedHere(fx);
  r = run(fx, 'next');
  assert.deepEqual(stepsOf(r.out), ['proof', 'review']);
  assert.ok(r.out.includes(`--old base --files a.js --then-green --strict-tests --log ${n}/proof-page.log -- node --test a.test.mjs`), r.out);
  // No printed command keeps a path to fill in.
  for (const line of r.out.split(/\r?\n/).filter((l) => l.includes('$ '))) assert.doesNotMatch(line, /<[a-z ]+>/i, line);

  proved(fx);
  assert.deepEqual(stepsOf(run(fx, 'next').out), ['review']);
  const head = gitIn(fx.repo, 'rev-parse', 'HEAD');
  pinFile(fx, [{ round: 1, kind: 'full', commit: head, ref: 'refs/sanad/review/t/1' }]);
  // The notes list cannot be read yet: the step is printed, with the next ones, and nothing is called done.
  assert.deepEqual(stepsOf(run(fx, 'next').out).slice(0, 2), ['notes', 'verdict']);
  fx.notesList = { known: true, all: [{ n: 1, kind: 'Bug', text: 'the date is a day off', state: 'open' }] };
  assert.deepEqual(stepsOf((await runIn(fx, 'next')).out), ['notes']);

  // A fix commit after the review: the fix round, with the last pin's ref.
  commit(fx, 'export const a = 3;\n');
  r = run(fx, 'next');
  assert.deepEqual(stepsOf(r.out), ['fix-round']);
  assert.match(r.out, /pre-review\.mjs --before-proof /);
  // 2026-11-23 (owner, one proof per round): the proof and the re-check wait for every note the builder can fix to be
  // answered. 2026-12-12 (PR 2 item 1, D1): no longer for the checks before the proof.
  assert.doesNotMatch(r.out, /the checks before the proof have not passed on this code/);
  assert.match(r.out, /the proof and the re-check wait: /);
  assert.doesNotMatch(r.out, /--changed-since/);
  await beforeProofPassedHere(fx);
  assert.match((await runIn(fx, 'next')).out, /the proof and the re-check wait: 1 note\(s\) still to fix and answer \(notes\.mjs answer\): NOTE 1/);
  fx.notesList = { known: true, all: [{ n: 1, kind: 'Bug', text: 'the date is a day off', state: 'fixed' }] };
  r = await runIn(fx, 'next');
  // The small path reruns its one-run proof in a fix round: no partial run, since it has no breaks.
  assert.match(r.out, /red-proof\.mjs [^\n]*--then-green --strict-tests[^\n]*\n {2}the one-run proof again, on the fixed code/);
  assert.doesNotMatch(r.out, /--changed-since/);
  const lastRound = (await runIn(fx, 'next', '--last')).out;
  assert.doesNotMatch(lastRound, /--changed-since/);
  assert.doesNotMatch(lastRound, /the last round: the full proof/);

  // A clean re-check of that commit: the full proof (the record is for the older tree), the suite, the checks.
  const fixed = gitIn(fx.repo, 'rev-parse', 'HEAD');
  pinFile(fx, [{ round: 1, kind: 'full', commit: head, ref: 'refs/sanad/review/t/1' }, { round: 2, kind: 'recheck', commit: fixed, ref: 'refs/sanad/review/t/2' }]);
  fx.notesList = { known: true, all: [{ n: 1, kind: 'Bug', text: 'the date is a day off', state: 'fixed' }] };
  r = await runIn(fx, 'next');
  assert.deepEqual(stepsOf(r.out), ['last-round']);
  assert.match(r.out, /red-proof\.mjs .*--then-green/);
  assert.doesNotMatch(r.out, /--changed-since/);
  // A small change runs no full suite on the test machine: it is left to CI.
  assert.doesNotMatch(r.out, /the full suite, once/);
  proved(fx);
  r = await runIn(fx, 'next');
  assert.doesNotMatch(r.out, /the full suite, once/);
  // 2026-12-07 (owner, speed part 1, task 3): the last round holds the full checks once, until a whole run passed on this tree.
  assert.deepEqual(stepsOf(r.out), ['last-round']);
  assert.match(r.out, /pre-review\.mjs(?![^\n]*--before-proof)[^\n]*--was/);
  rememberFullRun(fx.repo, { tree: gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}'), head: gitIn(fx.repo, 'rev-parse', 'HEAD'), base: 'base', inputs: notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(fx.notes, n))), notes: fx.notes });
  r = await runIn(fx, 'next');
  // The gate stays printed beside the verdict: with the suite left to CI no record shows it done (it is "unknown").
  assert.deepEqual(stepsOf(r.out), ['verdict', 'gate', 'ready']);
  // The whole run passed on this tree: the verdict prints no pre-review line again (the checks run twice, not four times).
  assert.doesNotMatch(r.out.split(/^STEP gate/m)[0], /pre-review\.mjs/);
});


test('a push-now decision with the owner words moves the open items to owed; the author words do not', () => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  commit(fx, 'export const a = 2;\n');
  assert.match(run(fx, 'owed').out, /OWED: none \(no push-now decision\)/);
  note(fx, 'decisions.json', JSON.stringify({ version: 1, decisions: [{ id: 'D1', kind: 'push-now', words: 'I will push, the proof can finish later', source: 'author' }] }));
  assert.match(run(fx, 'owed').out, /OWED: none \(no push-now decision\)/);
  note(fx, 'decisions.json', JSON.stringify({ version: 1, decisions: [{ id: 'D1', kind: 'push-now', words: 'push it now', source: 'user' }] }));
  const r = run(fx, 'owed');
  assert.equal(r.status, 1);
  assert.match(r.out, /OWED — proof: no proof record/);
  assert.match(r.out, /OWED — ticket lines: /);
  // A small change leaves the full suite to CI; since review round 2 (H2) it still owes its focused tests' run.
  assert.match(r.out, /OWED — suite: left to CI: [^\n]*but the focused tests have no passing receipt on this tree/);
  assert.match(r.out, /A green CI run clears none of them/);
  // The proof done on this tree leaves the list; the rest stays owed.
  proved(fx);
  assert.doesNotMatch(run(fx, 'owed').out, /OWED — proof/);
  assert.match(run(fx, 'status').out, /owed: .*ticket lines/);
});

test('status prints real numbers: the proof progress file, the rounds and the open notes by group', async () => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  note(fx, 'size.txt', 'big\n');
  const head = commit(fx, 'export const a = 2;\n');
  note(fx, 'proof-page.log.progress.json', JSON.stringify({ done: 7, total: 48, minutesLeft: 28 }));
  pinFile(fx, [{ round: 1, kind: 'full', commit: head }]);
  fx.notesList = { known: true, all: [{ n: 1, kind: 'Bug', state: 'open' }, { n: 2, kind: 'Bug', state: 'open' }, { n: 3, kind: 'Gap', state: 'open' }, { n: 4, kind: 'Gap', state: 'fixed' }] };
  // With no session log the notes are not read, and nothing is called answered.
  assert.match(run(fx, 'status').out, /open notes: not read/);
  const out = (await runIn(fx, 'status')).out;
  assert.match(out, /proof: 7 of 48, about 28 min left/);
  // 2026-12-12 (owner, PR 2 item 6, D6): the round count is shown, never a limit.
  assert.match(out, /^rounds: 1 \(no round limit: review goes on until every note is closed\)/m);
  assert.match(out, /open notes: Bug 2, Gap 1/);
  // The retired stop-round switch changes nothing (D8), and a small task shows the same line.
  gitIn(fx.repo, 'config', 'sanad.stopRound', '2');
  assert.match((await runIn(fx, 'status')).out, /^rounds: 1 \(no round limit: review goes on until every note is closed\)/m);
  note(fx, 'size.txt', 'small\n');
  assert.match((await runIn(fx, 'status')).out, /^rounds: 1 \(no round limit: review goes on until every note is closed\)/m);
});

test('two work trees of one repository hold two tasks, and next in one never reads the other', () => {
  const a = fixture();
  const b = { ...a, repo: path.join(a.dir, 'second tree'), notes: path.join(a.dir, 'notes-b') };
  gitIn(a.repo, 'worktree', 'add', '-q', '-b', 'feat-b', b.repo, 'base');
  assert.equal(start(a).status, 0);
  assert.equal(start(b).status, 0);
  note(a, 'lines.md', 'T1 one\n');
  const na = run(a, 'next').out, nb = run(b, 'next').out;
  assert.deepEqual(stepsOf(na), ['places']);
  assert.deepEqual(stepsOf(nb), ['start', 'places']);
  assert.ok(!na.includes('notes-b') && nb.includes('notes-b'), na + nb);
  // A folder with no task says so and exits 0: nothing here stops the author.
  const none = fixture();
  const r = run(none, 'next');
  assert.equal(r.status, 0);
  assert.match(r.out, /NEXT: no task here/);
});

test('a deleted or broken task.json stops nothing: next still answers from the other records', () => {
  const fx = fixture();
  start(fx);
  note(fx, 'lines.md', 'T1 one\n');
  fs.writeFileSync(path.join(fx.notes, 'task.json'), '{ broken');
  let r = run(fx, 'next');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(stepsOf(r.out), ['places']);
  fs.rmSync(path.join(fx.notes, 'task.json'));
  note(fx, 'review-pin.json', 'not json');
  r = run(fx, 'next');
  assert.equal(r.status, 0, r.out);
  assert.equal(run(fx, 'ready').status, 1);
  assert.equal(run(fx, 'status').status, 0);
});

test('sanad.mjs starts no process but git, at every step', async () => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  const head = commit(fx, 'export const a = 2;\n');
  proved(fx);
  const seen = [];
  const names = ['execFileSync', 'spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'fork'];
  const real = Object.fromEntries(names.map((k) => [k, cp[k]]));
  for (const k of names) cp[k] = (file, ...rest) => { seen.push(k === 'exec' || k === 'execSync' ? String(file).split(' ')[0] : String(file)); return real[k](file, ...rest); };
  syncBuiltinESMExports();
  const lines = [];
  try {
    process.env.SANAD_STATE_DIR = fx.state;
    for (const cmd of ['next', 'status', 'ready', 'owed', 'pr-body']) await main([cmd, '--repo', fx.repo, '--notes', fx.notes], (l) => lines.push(l));
    pinFile(fx, [{ round: 1, kind: 'full', commit: head }]);
    await main(['next', '--repo', fx.repo], (l) => lines.push(l));
    await main(['start', '--repo', fx.repo, '--notes', fx.notes], (l) => lines.push(l));
  } finally {
    for (const k of names) cp[k] = real[k];
    syncBuiltinESMExports();
  }
  assert.ok(seen.length > 5, 'git was asked');
  assert.deepEqual([...new Set(seen)], ['git']);
  assert.ok(lines.some((l) => l.startsWith('STEP ')) && lines.some((l) => l.startsWith('READY')));
});

// 2026-12-20 (owner, 1.6.3): "make it stable without hiding a real slowdown: measure what the bound really protects". The
// old bound was 1,000 ms. `next` is 20 git starts and almost no work of its own, and GitHub's Windows machines need 722 to
// 1,760 ms for them (Linux 38 to 68, macOS 166 to 523), so the bound judged the machine: red there with nothing slower,
// and on Linux green with `next` fifteen times slower. What it protects is measured now on its own: none of the 1,500
// files is read or hashed, the number of git starts, and the time beside as many plain git starts on this machine.
test('next stays quick on a repository with 1,500 untracked files: few git starts, little time beside them, and no proof read', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async (t) => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  commit(fx, 'export const a = 2;\n');
  proved(fx);
  const other = path.join(fx.repo, 'other session');
  fs.mkdirSync(other);
  for (let i = 0; i < 1500; i++) fs.writeFileSync(path.join(other, `f${i}.txt`), 'x' + i);
  const r = run(fx, 'next');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /FOREIGN\? other session\/ holds 1500 untracked files: add it to \.git\/info\/exclude/);
  // The tool's own work, measured in this process: the start of Node is the host's, not the tool's. The first call warms
  // the disk cache and is the one watched: its git commands, and which of the 1,500 files it opens.
  process.env.SANAD_STATE_DIR = fx.state;
  const lines = [], gits = [], opened = [];
  const real = { execFileSync: cp.execFileSync, spawnSync: cp.spawnSync }, realFs = { readFileSync: fs.readFileSync, openSync: fs.openSync };
  for (const k of Object.keys(real)) cp[k] = (file, args, ...rest) => { gits.push(args.join(' ')); return real[k](file, args, ...rest); };
  for (const k of Object.keys(realFs)) fs[k] = (file, ...rest) => { if (path.basename(path.dirname(String(file))) === 'other session') opened.push(String(file)); return realFs[k](file, ...rest); };
  syncBuiltinESMExports();
  try { await main(['next', '--repo', fx.repo], (l) => lines.push(l)); } finally { Object.assign(cp, real); Object.assign(fs, realFs); syncBuiltinESMExports(); }
  assert.deepEqual(opened, [], 'none of the 1,500 files is read');
  assert.deepEqual(gits.filter((g) => /\b(?:add|hash-object|write-tree|stash)\b/.test(g)), [], 'and git hashes none of them');
  assert.ok(gits.length > 0 && gits.length <= 24, `${gits.length} git starts (20 on 2026-12-20): each one costs up to 90 ms on Windows`);
  // Taken in turns, each `next` beside its own plain git starts, so both see the same load. The middle one of five pairs
  // counts: other work on the machine may hold up one or two, and a slowdown that comes back is in at least three.
  const timeOf = async (work) => { const t0 = process.hrtime.bigint(); await work(); return Number(process.hrtime.bigint() - t0) / 1e6; };
  const pairs = [];
  for (let i = 0; i < 5; i++) {
    const took = await timeOf(() => main(['next', '--repo', fx.repo], () => {}));
    pairs.push([took, await timeOf(() => { for (let n = 0; n < gits.length; n++) gitIn(fx.repo, 'rev-parse', 'HEAD'); })]);
  }
  const [ms, beside] = pairs.sort((a, b) => (a[0] - 2 * a[1]) - (b[0] - 2 * b[1]))[2].map(Math.round);
  t.diagnostic(`next took ${ms} ms in process; ${gits.length} plain git starts took ${beside} ms`);
  assert.ok(ms < 2 * beside + 100, `next took ${ms} ms, and ${gits.length} plain git starts here take ${beside} ms`);
  assert.ok(lines.some((l) => l.startsWith('FOREIGN? ')));
  assert.equal(readFacts({ repo: fx.repo, notes: fx.notes }).proof.done, false);
});

test('pr-body prints the evidence between two lines that name the tree; open list lines are counted from the file', async () => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  note(fx, 'size.txt', 'big\n');
  const head = commit(fx, 'export const a = 2;\n');
  const tree = gitIn(fx.repo, 'rev-parse', 'HEAD^{tree}');
  proved(fx);
  receipt(fx, tree);
  pinFile(fx, [{ round: 1, kind: 'full', commit: head }]);
  fx.notesList = { known: true, all: [{ n: 1, kind: 'Bug', state: 'fixed' }, { n: 2, kind: 'Gap', state: 'user' }] };
  note(fx, 'decisions.json', JSON.stringify({ version: 1, decisions: [{ id: 'D1', kind: 'note', question: 'a rare case on a slow network', words: 'leave it for now', source: 'user' }] }));
  const out = (await runIn(fx, 'pr-body')).out.split(/\r?\n/).filter(Boolean);
  assert.equal(out[0], `<!-- sanad-evidence tree=${tree} -->`);
  assert.ok(out.includes('- Breaks caught: 2, on this tree'));
  // 2026-12-12 (owner, PR 2 item 2): a big change whose repo CI runs the suite leaves it to CI too. (Review, task 1 PR: a
  // receipt file in the notes folder alone is still no suite; the line never says "passed" from it.)
  // 2026-12-13 (Codex re-check r4, PR 110 F4): the line carries the saved answer's reason.
  assert.ok(out.includes("- Suite: left to CI: the PR's CI checks (the full suite runs on the repo's CI, not on the test machine) — CI: the full suite is left to CI — the owner said yes (git config sanad.suiteInCi)"), out.join('\n'));
  assert.ok(out.includes('- Review rounds: 1 (full)'));
  assert.ok(out.includes('- Notes: 1 fixed, 1 decided by the user, 0 refuted, 0 open'));
  assert.ok(out.includes('- Decided by the user: a rare case on a slow network — the user said "leave it for now"'), out.join('\n'));
  assert.ok(out.includes('<!-- /sanad-evidence -->'));
  process.env.SANAD_STATE_DIR = fx.state;
  // The block from the plain facts is the same, but for the suite line: with no trusted reading it says NOT RUN, never
  // "left to CI" or "passed" (2026-12-12, PR 2 item 2: the trusted reading above leaves a big change to CI).
  const plain = evidenceBlock(readFacts({ repo: fx.repo, notes: fx.notes, deep: true, sessionNotes: () => fx.notesList }));
  assert.ok(plain.includes('- Suite: NOT RUN on this tree'), plain.join('\n'));
  const noSuite = (lines) => lines.filter((l) => !l.startsWith('- Suite: '));
  assert.deepEqual(noSuite(plain), noSuite(out.slice(0, out.indexOf('<!-- /sanad-evidence -->') + 1)));
  // With no session log the block says the notes were not read; it never prints a count it did not read.
  assert.match(run(fx, 'pr-body').out, /- Notes: not read/);
  assert.equal(openCount('P1 · a → C1\nP2 · b → \n- P3 · c →\nnot a place → \n', 'P'), 2);
});

test('P20: next, ready and the PR block show an owner switch with its origin, and the lane', async () => {
  const fx = fixture();
  start(fx);
  gitIn(fx.repo, 'config', 'sanad.stopRound', '1');
  gitIn(fx.repo, 'config', 'sanad.designChoice', 'true');
  const next = run(fx, 'next').out;
  // 2026-12-12 (owner, PR 2 item 8, D8): the stop-round switch is retired: next no longer reads or shows it.
  assert.doesNotMatch(next, /sanad\.stopRound/);
  assert.match(next, /Owner switch on: sanad\.designChoice = true \(local;/);
  assert.match(run(fx, 'ready').out, /READY lane: normal/);
  assert.match((await runIn(fx, 'pr-body')).out, /- Lane: normal/);
});


test('ready: a task with two sides needs a proof of each side', async () => {
  const fx = fixture();
  start(fx);
  run(fx, 'start', '--repo', fx.repo, '--notes', fx.notes, '--side', 'server', '--', 'dotnet', 'test');
  upToSize(fx);
  commit(fx, 'export const a = 2;\n');
  const { recordKey } = await import('../scripts/proof-record.mjs');
  proved(fx, { command: ['node', '--test', 'a.test.mjs'], cwd: '' });
  const out = (await runIn(fx, 'ready')).out;
  assert.match(out, /READY NOT DONE — proof: no proof of the side\(s\): server/, out);
  process.env.SANAD_STATE_DIR = fx.state;
  writeEntry(fx.repo, recordKey(['dotnet', 'test'], ''), { ok: true, breaks: 1, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {}, command: ['dotnet', 'test'], cwd: '' });
  assert.match((await runIn(fx, 'ready')).out, /READY done     — proof:/);
});


test('pr-body shows the full text of a finding a decision covers', async () => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  const head = commit(fx, 'export const a = 2;\n');
  pinFile(fx, [{ round: 1, kind: 'full', commit: head }]);
  fx.notesList = { known: true, all: [{ n: 4, kind: 'Gap', state: 'user', text: 'a slow network drops the second save of the same row' }] };
  note(fx, 'decisions.json', JSON.stringify({ version: 1, decisions: [{ id: 'D1', kind: 'note', question: 'slow network', words: 'leave it for now', source: 'user', notes: ['N4'] }] }));
  const out = (await runIn(fx, 'pr-body')).out;
  assert.match(out, /slow network — the user said "leave it for now" \[N4: a slow network drops the second save of the same row\]/, out);
});


test('ready: a suite argument with an apostrophe, written the way q() writes it, is accepted', async () => {
  const { q } = await import('../scripts/steps.mjs');
  const { markWords, sameCommand } = await import('../scripts/sanad.mjs');
  const arg = "spec files/user's test.mjs";
  const line = ['node', 'run', arg].map(q).join(' ');
  assert.match(line, /user'\\''s test\.mjs'/);
  assert.deepEqual(markWords(line), ['node', 'run', arg]);
  assert.equal(sameCommand(['node', 'run', arg], line), true);
  assert.equal(sameCommand(['node', 'run', 'spec', 'files/user', 's test.mjs'], line), false);
});

// A commit the author has read, as commit() above.
const addFile = (fx, name, text) => { fs.writeFileSync(path.join(fx.repo, name), text); gitIn(fx.repo, 'add', name); gitIn(fx.repo, 'commit', '-q', '-m', 'add ' + name); if (fs.existsSync(path.join(fx.notes, 'task.json'))) selfRead(fx); };

test('ready: the tests-only lane asks for no proof entry; the normal lane still does', async () => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  addFile(fx, 'a.test.js', "import test from 'node:test';\ntest('a', () => {});\n");
  fx.notesList = { known: true, all: [] };
  assert.match((await runIn(fx, 'ready')).out, /READY NOT DONE — proof:/);
  gitIn(fx.repo, 'config', 'sanad.testsOnlyLane', 'true');
  const out = (await runIn(fx, 'ready')).out;
  assert.doesNotMatch(out, /— proof:/);
  assert.match(out, /READY lane: tests-only/);
});

test('ready: the tests-only lane is judged on the code now; a saved label and a product file in the diff bring the proof back', async () => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  gitIn(fx.repo, 'config', 'sanad.testsOnlyLane', 'true');
  addFile(fx, 'a.test.js', "import test from 'node:test';\ntest('a', () => {});\n");
  note(fx, 'size.json', JSON.stringify({ testsOnly: true }));
  fx.notesList = { known: true, all: [] };
  assert.doesNotMatch((await runIn(fx, 'ready')).out, /— proof:/);
  addFile(fx, 'b.js', 'export const b = 1;\n');
  const out = (await runIn(fx, 'ready')).out;
  assert.match(out, /READY NOT DONE — proof:/);
  assert.match(out, /READY lane: normal/);
  // A saved label alone never makes the lane light.
  const fy = fixture();
  start(fy);
  upToSize(fy);
  gitIn(fy.repo, 'config', 'sanad.testsOnlyLane', 'true');
  commit(fy, 'export const a = 2;\n');
  note(fy, 'size.json', JSON.stringify({ testsOnly: true }));
  fy.notesList = { known: true, all: [] };
  assert.match((await runIn(fy, 'ready')).out, /READY NOT DONE — proof:/);
});

test('U3: a saved tiny size with a test file in the change gets the breaks and proof steps, and ready lists the proof', async () => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  note(fx, 'size.txt', 'tiny\n');
  fx.notesList = { known: true, all: [] };
  addFile(fx, 'a.test.js', "import test from 'node:test';\ntest('a', () => {});\n");
  const facts = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.equal(facts.lane, 'text');
  assert.equal(facts.textProof, true);
  const next = run(fx, 'next').out;
  assert.ok(stepsOf(next).some((s) => ['breaks', 'proof', 'checks-before-proof'].includes(s)), next);
  assert.match((await runIn(fx, 'ready')).out, /READY NOT DONE — proof:/);
  // With the lane switch on and tests only, the light lane is back: no proof.
  gitIn(fx.repo, 'config', 'sanad.testsOnlyLane', 'true');
  assert.doesNotMatch((await runIn(fx, 'ready')).out, /— proof:/);
  // A doc-only tiny change has no proof, switch off.
  const fy = fixture();
  start(fy);
  upToSize(fy);
  note(fy, 'size.txt', 'tiny\n');
  addFile(fy, 'README.md', '# hi\n');
  assert.equal(readFacts({ repo: fy.repo, notes: fy.notes }).textProof, false);
  fy.notesList = { known: true, all: [] };
  assert.doesNotMatch((await runIn(fy, 'ready')).out, /— proof:/);
});

test('U3: a saved tiny size is judged again on the code now; product code brings the full path back', async () => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  note(fx, 'size.txt', 'tiny\n');
  addFile(fx, 'README.md', '# hi\n');
  assert.equal(readFacts({ repo: fx.repo, notes: fx.notes }).lane, 'text');
  addFile(fx, 'b.js', 'export const b = 1;\n');
  const f = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.notEqual(f.lane, 'text');
  fx.notesList = { known: true, all: [] };
  assert.match((await runIn(fx, 'ready')).out, /READY NOT DONE — proof:/);
});

test('U3: a tree called foreign is not judged again: the saved tiny stays and next stays fast', () => {
  const fx = fixture();
  start(fx);
  upToSize(fx);
  note(fx, 'size.txt', 'tiny\n');
  addFile(fx, 'b.js', 'export const b = 1;\n');
  const other = path.join(fx.repo, 'other session');
  fs.mkdirSync(other);
  for (let i = 0; i < 250; i++) fs.writeFileSync(path.join(other, `f${i}.txt`), 'x' + i);
  const f = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.equal(f.git.foreign, true);
  assert.equal(f.lane, 'text');
});


// 2026-11-20 (timed task): the author named ticket-text.md, breaks-page.json and proof-page.log; later steps asked for
// ticket.md, breaks.json and proof-tests.log, and files were copied by hand. start prints the file names once, and the
// review step passes every proof log that is in the folder.
test('start prints the task folder file names once, one proof log per side; next passes every proof*.log to the review brief', async () => {
  const fx = fixture();
  const first = start(fx);
  assert.equal(first.status, 0, first.out);
  const n = fx.notes.replace(/\\/g, '/');
  const files = first.out.split('\n').filter((l) => l.startsWith('FILES in '));
  assert.equal(files.length, 1, first.out);
  for (const name of ['ticket-text.md', 'ticket.md', 'lines.md', 'check.md', 'places.md', 'siblings-report.md', 'siblings.md', 'breaks.json', 'proof-page.log']) assert.ok(files[0].includes(name), name + ' in ' + files[0]);
  assert.ok(files[0].startsWith(`FILES in ${n}:`), files[0]);
  const second = run(fx, 'start', '--repo', fx.repo, '--notes', fx.notes, '--side', 'server', '--', 'dotnet', 'test');
  assert.match(second.out, /^FILES in .*proof-page\.log, proof-server\.log/m);
  // Two logs in the folder: the printed review-brief command names both.
  upToSize(fx);
  note(fx, 'breaks.json', JSON.stringify([{ find: 'a', put: 'b' }]));
  note(fx, 'proof-page.log', 'x\n');
  note(fx, 'proof-server.log', 'x\n');
  commit(fx, 'export const a = 2;\n');
  proved(fx, { command: ['node', '--test', 'a.test.mjs'], cwd: '' });
  const { recordKey } = await import('../scripts/proof-record.mjs');
  process.env.SANAD_STATE_DIR = fx.state;
  writeEntry(fx.repo, recordKey(['dotnet', 'test'], ''), { ok: true, breaks: 1, code: codeFingerprint(fx.repo), files: {}, targets: {}, caught: {}, command: ['dotnet', 'test'], cwd: '' });
  const out = (await runIn(fx, 'next')).out;
  assert.ok(out.includes(`--proof-log ${n}/proof-page.log --proof-log ${n}/proof-server.log `), out);
});

// 2026-11-20 (fix round 1b): the best design closed "not:" by a hand edit of siblings.md is open for `next` too.
// 2026-11-22 (owner): a hint is advice; an older list's BEST DESIGN line locks nothing, and only a too-short reason is open.
test('next counts a J line closed not: with a too-short reason as open, and a BEST DESIGN line of an older list locks nothing', async () => {
  const fx = fixture();
  start(fx);
  note(fx, 'lines.md', 'T1 the list shows the due date\n');
  note(fx, 'places.md', 'P1 · a.js · lines 1 → C1\n');
  const list = (outcome) => 'Recorded: 2026-11-20T10:00:00.000Z\n\nSIBLINGS: none\n\nJ1 · src/a.ts:1 · a — one read → reuse\nJ2 · src/b.ts:2 · b — one worker → ' + outcome + '\n\nBEST DESIGN: J2 — one worker drains everything\n';
  note(fx, 'siblings.md', list('not: it sends to another system with its own order'));
  note(fx, 'check.md', '[T1] the due date is shown\n');
  note(fx, 'size.txt', 'small\n');
  const f = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.equal(f.open.siblings, 0, 'a not: with its reason is closed, BEST DESIGN line or not');
  note(fx, 'siblings.md', list('not: no'));
  assert.equal(readFacts({ repo: fx.repo, notes: fx.notes }).open.siblings, 1, 'a too-short reason is open');
});

// 2026-11-22 (attack): the early review waited for a log line no proof ever wrote. It now reads the lines the proof
// writes as it runs, for the tree under review only, and needs every side.
test('early review: a log of this tree with the passing run and the old-code run red; another tree or a missing side is not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'early-'));
  const tree = 'a'.repeat(40), other = 'b'.repeat(40);
  const log = (name, t, body) => { const p = path.join(dir, name); fs.writeFileSync(p, 'RED-PROOF-LOG: tree ' + t + ' at 2026-11-22T05:00:00.000Z\n' + body); return p; };
  const both = '  ran green: exit 0 (5 s)\n  ran old code: exit 1 (6 s)\n';
  const page = log('proof-page.log', tree, both);
  assert.equal(proofStartedEarly([page], tree, 1), true);
  assert.equal(proofStartedEarly([log('proof-old.log', other, both)], tree, 1), false, 'a log of another tree');
  assert.equal(proofStartedEarly([log('proof-green.log', tree, '  ran green: exit 0 (5 s)\n')], tree, 1), false, 'old code not run yet');
  assert.equal(proofStartedEarly([log('proof-same.log', tree, '  ran green: exit 0 (5 s)\n  ran old code: exit 0 (6 s)\n')], tree, 1), false, 'old code passed: no red');
  assert.equal(proofStartedEarly([page], tree, 2), false, 'a page and a server side need two logs');
  assert.equal(proofStartedEarly([page, log('proof-server.log', tree, both)], tree, 2), true);
  assert.equal(proofStartedEarly([page], '', 1), false, 'no tree');
});

// 2026-11-25 (owner, "the check fits the change"): a short check after the last round is no round.
test('the round count leaves out the short checks; the evidence names them', () => {
  const fx = fixture();
  start(fx);
  const head = gitIn(fx.repo, 'rev-parse', 'HEAD');
  pinFile(fx, [{ round: 1, kind: 'full', commit: head }, { round: 2, kind: 'recheck', commit: head }, { round: 3, kind: 'recheck', short: true, commit: head }]);
  const facts = readFacts({ repo: fx.repo, notes: fx.notes });
  assert.equal(facts.round, 2);
  assert.equal(facts.pins.length, 3);
  assert.match(evidenceBlock(facts).join('\n'), /Review rounds: 2 \(full, recheck, short check\)/);
});

// 2026-11-25 (owner, item 5): a before-proof pass counts when the base is the same commit, however it was written.
// Guard: test 4 ran pre-review with --base origin/staging; the task's base was written another way.
test('a before-proof pass counts for the same base commit, written as a name or as the commit', async () => {
  const fx = fixture();
  start(fx);
  commit(fx, 'export const a = 2;\n');
  const cache = await import('../scripts/pre-review-cache.mjs');
  const keep = process.env.SANAD_STATE_DIR;
  process.env.SANAD_STATE_DIR = fx.state;
  try {
    const sha = gitIn(fx.repo, 'rev-parse', 'base');
    cache.rememberBeforeProof(fx.repo, cache.workTree(fx.repo), true, cache.notesInputs(cache.BEFORE_PROOF_FILES.map((n) => path.join(fx.notes, n))), undefined, sha);
    assert.equal(readFacts({ repo: fx.repo, notes: fx.notes }).checks.beforeProof, true, 'the task names the base "base"; the pass was kept for its commit');
  } finally { if (keep === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = keep; }
});
