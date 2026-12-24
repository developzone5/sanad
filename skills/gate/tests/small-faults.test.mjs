// 2026-11-29 (owner, task 4: "the small faults that made checks fail"). Test 5 had 15 pre-review runs with 7 failed and
// 13 other failed checks. Each item of its problem list fixed here has its test (item 16 is in notes.test.mjs, item 3's
// printed line in start-side-by-side.test.mjs). These tools only print or prepare; no guard reads what they print.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sanad from '../scripts/sanad.mjs';
import * as steps from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'small-faults-')));
const emptyConfig = path.join(root, 'gitconfig');
fs.writeFileSync(emptyConfig, '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state') };
delete env.CLAUDE_CODE_SESSION_ID;
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: env.SANAD_STATE_DIR });
const git = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const tool = (name, args, cwd = root) => spawnSync(process.execPath, [path.join(scripts, name), ...args], { cwd, encoding: 'utf8', windowsHide: true, env });
let n = 0;
function repo() {
  const top = path.join(root, 'r' + (++n));
  fs.mkdirSync(top);
  git(top, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(top, 'a.js'), 'export const a = 1;\nexport const b = 2;\n');
  git(top, 'add', 'a.js');
  git(top, 'commit', '-q', '-m', 'base');
  return top;
}

// The facts of a medium task after its first commit, before any review.
const facts = (over = {}) => ({
  lane: 'medium', size: 'medium', testsOnly: false, round: 0, stop: 2, base: 'origin/staging',
  switches: { stopRound: '', testsOnlyLane: false, designChoice: false, remoteHost: '' },
  has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true }, open: { places: 0, siblings: 0 },
  git: { head: 'h1', headTree: 't1', tree: 't1', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
  pins: [], lastPin: null, pinAtHead: false, proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] },
  checks: { beforeProof: false }, suite: { done: false, receipt: null, ci: '', mark: 'npx vitest run', run: 'node /g/evidence.mjs --spec /n/evidence/page.json' },
  notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h1', ticket: { hasId: true, marked: false, required: true }, installs: [], ...over,
});
const ctx = (over = {}) => ({ gate: '/g', repo: '/r', notes: '/n', base: 'origin/staging', engine: 'claude', size: 'medium', lane: 'medium', sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }], ...over });
const stepText = (id, c, f) => steps.STEPS.find((s) => s.id === id).lines(c, f).map((l) => l.text).join('\n');

test('[T4.2] a task with no ticket ID is marked at the start: lines.mjs --no-ticket --repo alone marks the branch', () => {
  const top = repo();
  git(top, 'checkout', '-q', '-b', 'feat/no-ticket');
  const r = tool('lines.mjs', ['--no-ticket', '--repo', top]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^NO TICKET: branch feat\/no-ticket — the commit check asks for no ticket ID$/m);
  assert.equal(git(top, 'config', '--get', 'branch.feat/no-ticket.sanadNoTicket'), 'true');
  assert.deepEqual(fs.readdirSync(top).sort(), ['.git', 'a.js'], 'no file written');
});

test('[T4.2] the printed steps name the mark before the commit check asks for an ID', () => {
  const none = { hasId: false, marked: false, required: true };
  assert.match(stepText('commit', ctx(), facts({ ticket: none })), /lines\.mjs --no-ticket --repo \/r$/m);
  assert.match(stepText('checks-before-proof', ctx(), facts({ ticket: none })), /lines\.mjs --no-ticket --repo \/r/);
  for (const ticket of [{ ...none, marked: true }, { ...none, hasId: true }, { ...none, required: false }]) assert.doesNotMatch(stepText('commit', ctx(), facts({ ticket })), /--no-ticket/, JSON.stringify(ticket));
  // Before the ticket text is saved, the first step says how.
  const before = (ticket) => stepText('start', ctx(), facts({ has: { lines: false }, ticket }));
  assert.match(before({ hasId: null, marked: false, required: true }), /--no-ticket --repo \/r/);
  assert.doesNotMatch(before({ hasId: true, marked: false, required: true }), /--no-ticket/);
});

test('[T4.2] readFacts reads the ticket text and the branch mark', () => {
  const top = repo();
  git(top, 'checkout', '-q', '-b', 'task');
  const notes = path.join(root, 'notes-' + n);
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, 'ticket-text.md'), 'Show the role in Arabic\n');
  // 2026-12-11 (owner, PR 1 item 8): ticket text with no ID asks for no ID (check-commits.mjs ticketRule).
  assert.deepEqual(sanad.readFacts({ repo: top, notes }).ticket, { hasId: false, marked: false, required: false });
  git(top, 'config', 'branch.task.sanadNoTicket', 'true');
  assert.equal(sanad.readFacts({ repo: top, notes }).ticket.marked, true);
  fs.writeFileSync(path.join(notes, 'ticket-text.md'), 'LRK-851 Show the role in Arabic\n');
  assert.equal(sanad.readFacts({ repo: top, notes }).ticket.hasId, true);
});

// 2026-12-10 (plugin PR, Part 4): the [T4.3] test of the words of agents/sonnet-worker.md and of a printed prose line
// went: no tool acts on them.

test('[T4.4] the printed steps use the work tree\'s real base commit when the base branch moved on', () => {
  const top = repo();
  const fork = git(top, 'rev-parse', 'HEAD');
  git(top, 'checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(top, 'a.js'), 'export const a = 3;\nexport const b = 2;\n');
  git(top, 'commit', '-qam', 'task');
  git(top, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(top, 'c.js'), 'export const c = 1;\n');
  git(top, 'add', 'c.js');
  git(top, 'commit', '-qm', 'main moved on');
  git(top, 'checkout', '-q', 'task');
  assert.equal(sanad.realBase(top, 'main'), fork);
  const notes = path.join(root, 'notes-base-' + n);
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, repo: top, base: 'main', sides: [{ name: 'page', cwd: '', testCommand: ['node', '--test'], fixFiles: ['a.js'] }] }));
  const f = sanad.readFacts({ repo: top, notes });
  assert.equal(f.base, 'main', 'the facts keep the named base');
  assert.equal(sanad.context(f).base, fork, 'the printed steps get the real base');
  assert.match(stepText('breaks', sanad.context(f), f), new RegExp(`seed .* --base ${fork}`));
  // The base branch has not moved: its name stays.
  git(top, 'checkout', '-q', '-b', 'fresh', 'main');
  assert.equal(sanad.realBase(top, 'main'), 'main');
  assert.equal(sanad.realBase(top, 'no-such-branch'), 'no-such-branch');
});

test('[T4.8] a new work tree gets its package install as a printed step before the first check', () => {
  const top = repo();
  const web = path.join(top, 'web');
  fs.mkdirSync(web);
  fs.writeFileSync(path.join(web, 'package-lock.json'), JSON.stringify({ packages: { '': {}, 'node_modules/exceljs': {}, 'node_modules/vitest': {} } }));
  const sides = [{ name: 'page', cwd: web }];
  assert.deepEqual(sanad.packageInstalls(top, sides), [{ dir: web.replace(/\\/g, '/'), command: 'npm ci' }], 'no node_modules');
  fs.mkdirSync(path.join(web, 'node_modules'));
  fs.writeFileSync(path.join(web, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/vitest': {} } }));
  assert.equal(sanad.packageInstalls(top, sides).length, 1, 'a borrowed folder that lacks exceljs');
  fs.writeFileSync(path.join(web, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/vitest': {}, 'node_modules/exceljs': {} } }));
  assert.deepEqual(sanad.packageInstalls(top, sides), [], 'every lock package is there');
  assert.deepEqual(sanad.packageInstalls(top, []), [], 'the root has no lock file');
  const installs = [{ dir: 'C:/w/web', command: 'npm ci' }];
  assert.match(stepText('start', ctx(), facts({ has: { lines: false }, installs })), /^cd C:\/w\/web && npm ci$/m);
  const checks = stepText('checks-before-proof', ctx(), facts({ installs }));
  assert.ok(checks.indexOf('npm ci') < checks.indexOf('pre-review.mjs'), 'before the first check');
});

test('[T4.9] breaks.mjs removes or replaces one break; the rest of the list stays as it was', () => {
  const top = repo();
  const list = path.join(root, 'breaks-' + n + '.json');
  // 2026-12-23 (third read of 1.6.5, A12): with no base to compare with, add and replace take only words a file here holds,
  // as the plan check does. So the two tests these breaks name are written in the repository.
  fs.writeFileSync(path.join(top, 'a.test.js'), "test('[C1] a is one', () => {});\ntest('[C2] b is two', () => {});\n");
  const add = (line, put, name) => tool('breaks.mjs', ['add', '--breaks', list, '--repo', top, '--file', 'a.js', '--line', String(line), '--put', put, '--must-fail', name]);
  assert.equal(add(1, 'export const a = 0;\n', '[C1] a is one').status, 0);
  assert.equal(add(2, 'export const b = 0;\n', '[C2] b is two').status, 0);
  const before = JSON.parse(fs.readFileSync(list, 'utf8'));
  const rep = tool('breaks.mjs', ['replace', '--breaks', list, '--repo', top, '--file', 'a.js', '--line', '1', '--put', 'export const a = 9;\n', '--must-fail', '[C1] a is one']);
  assert.equal(rep.status, 0, rep.stdout + rep.stderr);
  assert.match(rep.stdout, /Replaced 1 break\./);
  const after = JSON.parse(fs.readFileSync(list, 'utf8'));
  assert.equal(after.length, 2);
  assert.equal(after[0].put, 'export const a = 9;\n');
  assert.deepEqual(after[1], before[1], 'the other break is untouched');
  const rm = tool('breaks.mjs', ['remove', '--breaks', list, '--repo', top, '--name', '[C2] b is two']);
  assert.equal(rm.status, 0, rm.stdout + rm.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(list, 'utf8')).map((b) => b.name), ['[C1] a is one']);
  // A test with no break, and a test with two breaks and no --nth, are refused by name; nothing is written.
  const missing = tool('breaks.mjs', ['remove', '--breaks', list, '--repo', top, '--name', '[C9] none']);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /No break names the test "\[C9\] none"/);
  assert.equal(add(2, 'export const b = 7;\n', '[C1] a is one').status, 0);
  const two = tool('breaks.mjs', ['remove', '--breaks', list, '--repo', top, '--name', '[C1] a is one']);
  assert.equal(two.status, 2);
  assert.match(two.stderr, /has 2 breaks; pick one with --nth <k>:\n {2}1\. a\.js/);
  assert.equal(tool('breaks.mjs', ['remove', '--breaks', list, '--repo', top, '--name', '[C1] a is one', '--nth', '2']).status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(list, 'utf8')).map((b) => b.put), ['export const a = 9;\n']);
});

test('[T4.10] breaks.mjs refuses a comma list of tags where it takes one test title, with a line that says so', () => {
  const top = repo();
  const list = path.join(root, 'breaks-tags-' + n + '.json');
  for (const words of ['[C1],[C2]', 'C1, C2', '[C1], [T2]']) {
    const r = tool('breaks.mjs', ['add', '--breaks', list, '--repo', top, '--file', 'a.js', '--line', '1', '--put', 'x\n', '--must-fail', words]);
    assert.equal(r.status, 2, words);
    assert.match(r.stderr, /--must-fail takes one test title per break, not a list .*: add one break per test/);
  }
  assert.equal(fs.existsSync(list), false, 'nothing written');
  // A title with a comma among its words is one title. (2026-12-23, A12: a test of the repository, as in [T4.9].)
  fs.writeFileSync(path.join(top, 'a.test.js'), "test('[C1] shows Teacher, Student and Parent', () => {});\n");
  const ok = tool('breaks.mjs', ['add', '--breaks', list, '--repo', top, '--file', 'a.js', '--line', '1', '--put', 'x\n', '--must-fail', '[C1] shows Teacher, Student and Parent']);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

test('[T4.22] the step that names the proof\'s test command is printed before the first pre-review', () => {
  const none = stepText('checks-before-proof', ctx({ sides: [] }), facts());
  assert.match(none, /sanad\.mjs start --repo \/r --notes \/n --side <name> --fix-files <the files of the fix, a,b> \[--cwd <the side's folder, full path or inside the repo>\] -- <test command for the changed test files>/);
  assert.ok(none.indexOf('--side <name>') < none.indexOf('pre-review.mjs'), 'before the pre-review line');
  assert.match(stepText('new-tests-once', ctx({ sides: [] }), facts()), /--side <name>/);
  assert.doesNotMatch(stepText('checks-before-proof', ctx(), facts()), /--side <name>/, 'a named side needs no step');
});

test('[T4.23] the fast suite line names the exact evidence command: the spec whose command is the suite', () => {
  const dir = path.join(root, 'evidence-' + (++n));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'page.json'), JSON.stringify({ executable: 'node', args: ['node_modules/vitest/vitest.mjs', 'run'], cwd: '/r/web', outputRoot: dir }));
  fs.writeFileSync(path.join(dir, 'one.json'), JSON.stringify({ executable: 'node', args: ['node_modules/vitest/vitest.mjs', 'run', 'a.test.ts'], cwd: '/r/web', outputRoot: dir }));
  assert.match(sanad.suiteRunCommand([dir], 'node node_modules/vitest/vitest.mjs run'), /^node \S*evidence\.mjs --spec \S*\/page\.json$/);
  assert.match(sanad.suiteRunCommand([dir], 'dotnet test'), /--spec \S*\/suite\.json \(write that spec first/);
});

test('[T4.23] the page suite no longer runs right after the first build: it waits for the last review (1.6.3 item 2)', () => {
  // 2026-12-19 (owner, 1.6.3 item 2): "The full suites and the final proofs start once, after the last review round passes
  // and no fix is pending, on the final commit." That rule wins over item 23 (a fast page suite right after the first build).
  const suiteRun = /evidence\.mjs --spec \/n\/evidence\/page\.json/;
  assert.doesNotMatch(stepText('checks-before-proof', ctx(), facts()), suiteRun, 'not before the review');
  const server = ctx({ sides: [{ name: 'server', cwd: '/r', test: 'dotnet test', fixFiles: ['a.cs'] }] });
  assert.doesNotMatch(stepText('checks-before-proof', server, facts()), suiteRun, 'a server suite neither');
  // Once the review of the final commit reported with no note open, the last round prints it, after the proof.
  const recheck = { round: 2, kind: 'recheck', commit: 'h1' };
  // 2026-12-22 (third read of 1.6.5): the round before it is in too (roundsIn), which a passed re-check no longer skips.
  const passed = facts({ pins: [{ round: 1, kind: 'full', commit: 'h0' }, recheck], lastPin: recheck, pinAtHead: true, reviewReported: true, roundsIn: true, proof: { done: true, withBreaks: true, early: false, breaks: 1, entries: 1, progress: [], logs: [] }, checks: { beforeProof: true } });
  assert.match(stepText('last-round', ctx(), passed), suiteRun, 'after the last review');
});

// ---- 2026-11-30 (owner, light path C, task 3): the small tool faults of test 6 ----

// Problem 5: a proved run saved as proof-tests.log did not count for the side "page"; the full proof ran again.
test('problem 5: a proof log of this tree counts whatever its name; with two sides, each side by its name or its folder', () => {
  const top = repo();
  const notes = path.join(root, 'notes-p5-' + n);
  fs.mkdirSync(notes);
  const tree = git(top, 'rev-parse', 'HEAD^{tree}');
  const web = path.join(top, 'web'), api = path.join(top, 'api');
  const side = (name, cwd) => ({ name, cwd, testCommand: ['node', '--test'], server: false, fixFiles: [] });
  const task = (sides) => fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, repo: top, top: top.split(path.sep).join('/').toLowerCase(), base: 'main', branch: 'main', startedAt: new Date().toISOString(), sides }));
  const log = (name, cwd, at = tree) => fs.writeFileSync(path.join(notes, name), `RED-PROOF-LOG: tree ${at} at 2026-11-30T00:00:00.000Z cwd ${cwd.split(path.sep).join('/')}\n  ran green: exit 0\n  ran old code: exit 1\n`);
  const early = () => sanad.readFacts({ repo: top, notes }).proof.early;
  log('proof-tests.log', web);
  task([side('page', web)]);
  assert.equal(early(), true, 'one side: proof-tests.log counts for "page"');
  task([side('page', web), side('server', api)]);
  assert.equal(early(), false, 'two sides: the page log stands for the page only');
  log('proof-run2.log', api);
  assert.equal(early(), true, 'two sides: each by the folder its log names');
  task([side('page', top), side('server', top)]);
  assert.equal(early(), false, 'two sides in one folder: only the logs named after them tell them apart');
  log('proof-tests.log', web, '0'.repeat(40));
  fs.rmSync(path.join(notes, 'proof-run2.log'));
  task([side('page', web)]);
  assert.equal(early(), false, 'a log of another tree counts for nothing');
});

test('problem 5: the proof log\'s first line names its test folder', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const top = repo();
  const log = path.join(root, 'stamp-' + n + '.log');
  const r = tool('red-proof.mjs', ['--repo', top, '--break', 'a.js', '--find', 'export const a = 1;', '--put', 'export const a = 0;', '--log', log, '--timeout-min', '1', '--', process.execPath, '-e', 'process.exit(1)'], top);
  assert.ok(fs.existsSync(log), r.stdout + r.stderr);
  assert.match(fs.readFileSync(log, 'utf8').split(/\r?\n/)[0], new RegExp(`^RED-PROOF-LOG: tree [0-9a-f]{40} at \\S+ cwd ${top.split(path.sep).join('/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
});

// Problem 11: breaks.mjs add --must-fail takes words of a title, and left the seeded empty entries beside the new break.
test('problem 11: breaks add fills the one seeded empty entry whose title holds its words; several such titles are named, none filled', () => {
  const top = repo();
  git(top, 'branch', 'base');
  fs.writeFileSync(path.join(top, 'a.test.js'), "it('shows the total once', () => {});\nit('shows the total in Arabic', () => {});\nit('hides the badge', () => {});\n");
  const list = path.join(root, 'breaks-p11-' + n + '.json');
  assert.equal(tool('breaks.mjs', ['seed', '--breaks', list, '--repo', top, '--base', 'base']).status, 0);
  const r = tool('breaks.mjs', ['add', '--breaks', list, '--repo', top, '--file', 'a.js', '--line', '1', '--put', 'export const a = 0;', '--must-fail', 'total once']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^Filled the seeded empty entry: "shows the total once"$/m);
  const saved = JSON.parse(fs.readFileSync(list, 'utf8'));
  assert.deepEqual(saved.map((b) => [b.name, b.file]), [['total once', 'a.js'], ['shows the total in Arabic', ''], ['hides the badge', '']], 'the break in that entry\'s place');
  // Review (2026-11-30): words that two seeded titles hold may need two breaks: added, none filled, both named.
  fs.writeFileSync(path.join(top, 'b.test.js'), "it('lists the role in English', () => {});\nit('lists the role in Arabic', () => {});\n");
  const list2 = path.join(root, 'breaks-p11b-' + n + '.json');
  assert.equal(tool('breaks.mjs', ['seed', '--breaks', list2, '--repo', top, '--base', 'base']).status, 0);
  const two = tool('breaks.mjs', ['add', '--breaks', list2, '--repo', top, '--file', 'a.js', '--line', '2', '--put', 'export const b = 0;', '--must-fail', 'lists the role']);
  assert.equal(two.status, 0, two.stdout + two.stderr);
  assert.doesNotMatch(two.stdout, /^Filled/m);
  assert.match(two.stdout, /^Not filled: 2 seeded empty entries hold these words \("lists the role in Arabic", "lists the role in English"\)|^Not filled: 2 seeded empty entries hold these words \("lists the role in English", "lists the role in Arabic"\)/m);
  assert.equal(JSON.parse(fs.readFileSync(list2, 'utf8')).filter((b) => b.file === '' && /lists the role/.test(b.name)).length, 2);
});

// Problem 12: a new test that cannot fail on the old code was found only by the pre-review run after the proof.
test('problem 12: the printed proof runs with --strict-tests on a one-side task, so the proof itself fails such a test by name', () => {
  // The checks before the proof passed on this code and (2026-12-19, 1.6.3 item 2) the review of it reported with no note
  // open: the break proof line is due.
  const passed = (over = {}) => facts({ checks: { beforeProof: true }, pins: [{ round: 1, kind: 'full', commit: 'h1' }], lastPin: { round: 1, kind: 'full', commit: 'h1' }, pinAtHead: true, reviewReported: true, ...over });
  assert.match(stepText('proof', ctx(), passed()), /red-proof\.mjs .* --then-green --strict-tests --log \/n\/proof-page\.log/);
  // Review (2026-11-30): with two sides each proof runs one folder's tests; strict there would fail on the other side's new tests.
  const twoSides = ctx({ sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run', fixFiles: ['web/a.ts'] }, { name: 'server', cwd: '/r/api', test: 'dotnet test', fixFiles: ['api/A.cs'] }] });
  assert.doesNotMatch(stepText('proof', twoSides, passed()), /--strict-tests/);
  // Before the review passed, the red check runs in its place: never --strict-tests, no break.
  assert.doesNotMatch(stepText('proof', ctx(), facts({ checks: { beforeProof: true } })), /--strict-tests|--breaks/);
});

// Problem 13: ready asked for <notes>/pr-body.md, and pr-body only printed the block.
test('problem 13: pr-body writes the PR text file ready reads; a file with a block gets the new block, other lines kept', () => {
  const dir = path.join(root, 'notes-p13-' + n);
  fs.mkdirSync(dir);
  const file = path.join(dir, 'pr-body.md');
  const block = (tree) => [sanad.EVIDENCE_OPEN(tree), '- Suite: passed on this tree', sanad.EVIDENCE_CLOSE];
  assert.match(sanad.writePrBody(file, block('aaa')), /^PR TEXT: /);
  const first = fs.readFileSync(file, 'utf8');
  assert.ok(first.includes('<what changed and why, in plain words>') && first.includes(block('aaa').join('\n')), first);
  fs.writeFileSync(file, first.replace('<what changed and why, in plain words>', 'The total shows once.'));
  assert.match(sanad.writePrBody(file, block('bbb')), /^PR TEXT: /);
  const second = fs.readFileSync(file, 'utf8');
  assert.ok(second.includes('The total shows once.') && second.includes(block('bbb').join('\n')) && !second.includes('tree=aaa'), second);
  fs.writeFileSync(file, 'My own text, no block.\n');
  sanad.writePrBody(file, block('ccc'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'My own text, no block.\n', 'left alone');
});

test('problem 13: the end step prints pr-body before ready, which reads the file it writes', () => {
  const end = steps.STEPS.find((s) => s.lines && /pr-body --repo/.test(s.lines(ctx(), facts()).map((l) => l.text).join('\n')));
  const text = end.lines(ctx(), facts()).map((l) => l.text).join('\n');
  // 2026-12-07 (speed part 3): ready is read by the gate's one command, notes.mjs verdict --gate.
  assert.ok(text.indexOf('sanad.mjs pr-body') > -1 && text.indexOf('sanad.mjs pr-body') < text.indexOf('notes.mjs verdict --gate'), text);
});
