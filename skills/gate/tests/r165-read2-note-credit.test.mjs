// 2026-12-22 (second read of 1.6.5, item P: one red run for all fixed review notes). What credits a note, and for which round:
//  1. a note is credited by the whole name of a test the proof tool counted (its receipt), never by a printed line that may
//     be read two ways ("saves" in the line of "saves — guest") or that the tool does not count (a name printed twice); the
//     same when the runs were on the second PC (a stand-in here: no test reaches a real one);
//  2. a side that could not tell keeps the note "not known", with its reason and its log, until a side names its test;
//  3. a red run belongs to one review round: another round on the same commit during the run voids it, and later rounds on
//     that commit do not take it over;
//  4. a changed permission or a changed large file voids the run; a file that cannot be read in full refuses it before it runs.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redNotes, newestPin } from '../scripts/note-check.mjs';
import { addPin } from '../scripts/notes-dir.mjs';
import { oldRedLine, readOldRedLine, greenLine, greenSkipLine } from '../scripts/red-proof.mjs';
import { gitBash } from '../scripts/git-bash.mjs';
import { askSecondPc } from './second-pc-fixture.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-note-credit-')));
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const env = { ...process.env, SANAD_STATE_DIR: stateDir, SANAD_PROJECTS_DIR: path.join(root, 'projects') };
delete env.CLAUDE_CODE_SESSION_ID;
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const run = (args, more = {}, tool = 'note-check.mjs') => spawnSync(process.execPath, [path.join(scripts, tool), ...args], { encoding: 'utf8', windowsHide: true, env: { ...env, ...more } });

const asserts = (title, why = 'AssertionError: expected 1 to be 2') => [` FAIL  app.test.cjs > app > ${title}`, why];
const FULL = (title) => `app.test.cjs > app > ${title}`;
const others = Array.from({ length: 12 }, (_, i) => asserts('other ' + (i + 1))).flat();

// Every git command names its throwaway repository by its full path, never by the folder it happens to run in.
const gitIn = (repo) => (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, env }).trim();
let n = 0;
// A task repository: the reviewed commit gives 1, the fix gives 2. check.cjs <side> prints fails[side] on the reviewed code;
// during: code it runs there (R: the real repository, N: the notes folder), to change something while the run is going.
function fixture({ fails = {}, sides = ['node'], during = '', command = (side) => ['check.cjs', side] } = {}) {
  const dir = path.join(root, 'case' + (++n)), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes'), runs = path.join(dir, 'runs.txt');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(notes);
  const git = gitIn(repo);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older test', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    "const fs = require('fs'), path = require('path');",
    `const side = process.argv[2], old = require('./app.cjs') !== 2, R = ${JSON.stringify(repo)}, N = ${JSON.stringify(notes)};`,
    `fs.appendFileSync(${JSON.stringify(runs)}, side + (old ? ' old\\n' : ' fixed\\n'));`,
    `if (old) { ${during} }`,
    `const lines = old ? (${JSON.stringify(fails)})[side] || [] : [];`,
    'if (lines.length) { console.log(lines.join("\\n")); process.exit(1); }',
    'process.exit(0);', ''].join('\n'));
  git('add', 'app.cjs', 'app.test.cjs', 'check.cjs'); git('commit', '-qm', 'reviewed');
  const pin = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older test', () => {});\n  it('newer test', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, repo, top: repo.toLowerCase().replace(/\\/g, '/'), sides: sides.map((name) => ({ name, cwd: repo, testCommand: [process.execPath, ...command(name)], server: false, fixFiles: [] })), base: pin, branch: 'main', startedAt: new Date(Date.now() - 60000).toISOString() }));
  const round = (more = {}) => addPin(notes, { kind: 'full', commit: pin, tree, mergeBase: pin, seats: ['fresh eyes'], frozen: '', at: new Date().toISOString(), ...more });
  round();
  const file = path.join(notes, 'note-red.json');
  return {
    dir, repo, notes, pin, tree, git, round,
    red: (...args) => run(['--red', ...args, '--notes', notes, '--local']),
    ran: () => (fs.existsSync(runs) ? fs.readFileSync(runs, 'utf8').trim().split('\n') : []),
    credited: () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).runs.map((x) => [x.notes[0], x.tests]) : []),
    log: (x) => fs.readFileSync(path.join(notes, `note-red-N${x}.log`), 'utf8'),
  };
}

test('a title that is only the start of another test\'s title is not credited by that test\'s failure', () => {
  const f = fixture({ fails: { node: asserts('saves — guest') } });
  const r = f.red('N1', '--test', 'saves', '--red', 'N2', '--test', 'saves — guest');
  assert.deepEqual(f.credited(), [[2, [FULL('saves — guest')]]], r.stdout + r.stderr);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^NOT RED: NOTE 1 — no test named "saves" failed on the reviewed code/m);
  // Both fail: each is credited by its own name; a reason that holds the other title and a dash changes nothing.
  const g = fixture({ fails: { node: [...asserts('saves', 'AssertionError: expected guest — to be user'), ...asserts('saves — guest')] } });
  const s = g.red('N1', '--test', 'saves', '--red', 'N2', '--test', 'app > saves — guest', '--red', 'N3', '--test', 'guest');
  assert.deepEqual(g.credited(), [[1, [FULL('saves')]], [2, [FULL('saves — guest')]]], s.stdout + s.stderr);
});

test('a failure the proof tool does not count (one name printed twice) credits no note, beside one it counts', () => {
  const f = fixture({ fails: { node: [...asserts('keeps the total'), ...asserts('keeps the tax'), ...asserts('keeps the tax')] } });
  const r = f.red('N1', '--test', 'keeps the total', '--red', 'N2', '--test', 'keeps the tax');
  assert.deepEqual(f.credited(), [[1, [FULL('keeps the total')]]], r.stdout + r.stderr);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^NOT RED: NOTE 2 — the proof tool does not count the failure of "keeps the tax" on the reviewed code \(two tests with one name/m);
  assert.doesNotMatch(r.stdout, /its test passes on the reviewed code/);
});

test('a note one side could not judge stays not known: a side where its test does not stand never says it passed', () => {
  const f = fixture({ sides: ['page', 'server'], fails: { page: [...others, ...asserts('keeps the tax')] } });
  const r = f.red('N1', '--test', 'keeps the tax');
  assert.equal(f.ran().length, 4, 'each side ran once per code');
  assert.deepEqual(f.credited(), []);
  assert.doesNotMatch(r.stdout, /its test passes on the reviewed code/, r.stdout);
  assert.match(r.stdout, /^NOT RED: NOTE 1 — .*the proof names only 12 of 13 failing tests\)/m);
  assert.match(f.log(1), /other 12/, 'the log it names is the one of that side');
  // Its test crashed on the first side: the second side, where every test passes, does not blame it either.
  const g = fixture({ sides: ['page', 'server'], fails: { page: [...asserts('keeps the total'), ...asserts('keeps the tax', 'RangeError: too far')] } });
  const s = g.red('N1', '--test', 'keeps the tax');
  assert.doesNotMatch(s.stdout, /its test passes on the reviewed code/, s.stdout);
});

test('a side that names the test settles it: the later side credits the note, with its own log', () => {
  const f = fixture({ sides: ['page', 'server'], fails: { page: [...others, ...asserts('keeps the label')], server: asserts('keeps the tax') } });
  const r = f.red('N1', '--test', 'keeps the tax');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(f.credited(), [[1, [FULL('keeps the tax')]]]);
  assert.match(f.log(1), /keeps the tax/);
  assert.doesNotMatch(f.log(1), /other 12/);
  // Both sides judged and passed it: the first line is still the one thing to do.
  const g = fixture({ sides: ['page', 'server'], fails: { page: asserts('a'), server: asserts('b') } });
  assert.match(g.red('N1', '--test', 'keeps the tax').stdout, /^NOTE 1: NOT RED — its test passes on the reviewed code/m);
});

const PIN = (more) => `const p = path.join(N, 'review-pin.json'), j = JSON.parse(fs.readFileSync(p)); ${more} fs.writeFileSync(p, JSON.stringify(j));`;
test('a new review round on the same commit while it runs: nothing is credited; the same round written again is no new one', () => {
  const fails = { node: asserts('keeps the total') };
  const f = fixture({ fails, during: PIN("j.pins.push({ ...j.pins[0], round: 2, at: new Date().toISOString() });") });
  const r = f.red('N1', '--test', 'keeps the total');
  assert.deepEqual(f.credited(), [], r.stdout + r.stderr);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^NOT COUNTED: NOTE 1 — the review pin changed while the red run was going/m);
  const g = fixture({ fails, during: PIN("j.pins[0].seats = ['fresh eyes', 'risk files'];") });
  const s = g.red('N1', '--test', 'keeps the total');
  assert.equal(s.status, 0, s.stdout + s.stderr);
});

test('a red run counts for its own round only, also when a later round stands on the same commit', () => {
  const f = fixture({ fails: { node: asserts('keeps the total') } });
  assert.equal(f.red('N1', '--test', 'keeps the total').status, 0);
  assert.deepEqual([...redNotes(f.notes, f.pin).keys()], [1]);
  f.round({ seats: ['fresh eyes', 'risk files'] });
  assert.deepEqual([...redNotes(f.notes, f.pin).keys()], [1], 'the brief made again is the same round');
  f.round({ kind: 'recheck' });
  assert.deepEqual([...redNotes(f.notes, f.pin).keys()], [], 'N1 of the next round is another note');
  assert.deepEqual([...redNotes(f.notes, newestPin(f.notes)).keys()], []);
});

test('a run saved before runs named their round counts while one round stands on its commit, and not once a second one does', () => {
  const f = fixture();
  // 2026-12-22 (third read of 1.6.5): and only when it was saved after that round began (r165-read3-note-credit.test.mjs).
  fs.writeFileSync(path.join(f.notes, 'note-red.json'), JSON.stringify({ version: 1, runs: [{ notes: [1], pin: f.pin, files: ['app.cjs'], tests: ['t'], log: 'x.log', at: new Date(Date.now() + 1000).toISOString() }] }));
  assert.deepEqual([...redNotes(f.notes, f.pin).keys()], [1]);
  f.round({ kind: 'recheck' });
  assert.deepEqual([...redNotes(f.notes, f.pin).keys()], []);
});

// ---- the runs on a second PC: ssh and scp print what they are given (as red-proof-v1.test.mjs), the sync is a script ----
const standIn = (() => {
  const bin = fs.mkdtempSync(path.join(root, 'bin-'));
  if (process.platform !== 'win32') {
    for (const name of ['ssh', 'scp']) { fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nprintf \'%s\\n\' "$*"\n'); fs.chmodSync(path.join(bin, name), 0o755); }
    return bin;
  }
  const tools = gitBash().tools;
  if (!tools || !fs.existsSync(path.join(tools, 'echo.exe'))) return null;
  for (const name of ['ssh', 'scp']) fs.copyFileSync(path.join(tools, 'echo.exe'), path.join(bin, name + '.exe'));
  return bin + path.delimiter + tools;
})();
const skip = !standIn && 'no stand-in for ssh on this machine (Git for Windows has no echo.exe)';
/** A red run whose runs are "on the second PC", which answers `said`; `then`: shell lines the sync runs once the tree is sent. */
function there(f, args, then = []) {
  for (const [k, v] of [['sanad.remoteHost', 'pc-test'], ['sanad.remoteRepo', 'C:/r/repo']]) f.git('config', k, v);
  askSecondPc(f.repo, { state: stateDir, notes: f.notes });
  const dir = path.join(f.dir, 'remote');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'remote-sync.sh'), ['#!/usr/bin/env bash', 'set -e', `R='${f.repo.replace(/\\/g, '/')}'`, 'tmp=$(mktemp -d)', 'export GIT_INDEX_FILE="$tmp/index"', 'git -C "$R" read-tree HEAD', 'git -C "$R" add --all -- . 2>/dev/null',
    'tree=$(git -C "$R" write-tree)', 'unset GIT_INDEX_FILE', 'rm -f "$tmp/index"', 'rmdir "$tmp"', ...then, 'echo "SYNCED pc-test $(git -C "$R" rev-parse HEAD) tree $tree"', ''].join('\n'));
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return run(['--red', ...args, '--notes', f.notes], { SANAD_REMOTE_DIR: dir, [key]: standIn + path.delimiter + process.env[key] });
}
const answered = (printed, counted) => '\n' + [greenLine(), greenSkipLine([]), ...printed.map((t) => `  ✓ assert  ${t} — AssertionError: expected 1 to be 2`),
  `RED-PROOF: RED ✓ — the tests fail on the old code for app.cjs (exit 1; ${printed.length} of ${printed.length} failing test(s) by an assertion); files restored.`,
  oldRedLine(counted, counted), '  GREEN ✓ the tests pass on the fixed tree'].join('\n') + '\n';

test('the red line of the second PC carries the names it counted by an assertion', () => {
  const line = oldRedLine(['a', 'b'], ['C:/r/a']);
  assert.deepEqual(readOldRedLine(line), ['a', 'b']);
  assert.deepEqual(readOldRedLine(line, 'asserts'), ['C:/r/a']);
  assert.deepEqual(readOldRedLine(oldRedLine(['a']), 'asserts'), [], 'none said: none counted');
});

test('the runs on the second PC: a note is credited by the names it counted there, not by every line it printed', { skip }, () => {
  const said = answered(['keeps the total', 'keeps the tax'], ['keeps the total']);
  const f = fixture({ command: (side) => ['check.cjs', side, said] });
  const r = there(f, ['N1', '--test', 'keeps the total', '--red', 'N2', '--test', 'keeps the tax']);
  assert.deepEqual(f.credited(), [[1, ['keeps the total']]], r.stdout + r.stderr);
  assert.deepEqual(f.ran(), [], 'nothing ran here');
});

const oneRed = answered(['keeps the total'], ['keeps the total']), command = (side) => ['check.cjs', side, oneRed];
test('a permission changed while the second PC runs: nothing is credited', { skip }, () => {
  const same = fixture({ command }), ok = there(same, ['N1', '--test', 'keeps the total']);
  assert.equal(ok.status, 0, 'the same call with no change is credited\n' + ok.stdout + ok.stderr);
  // On Windows the index holds the permission, elsewhere the file does.
  const mode = fixture({ command }), r = there(mode, ['N1', '--test', 'keeps the total'], ['git -C "$R" update-index --chmod=+x app.cjs', 'chmod +x "$R/app.cjs"']);
  assert.deepEqual(mode.credited(), [], r.stdout + r.stderr);
  assert.match(r.stdout, /^NOT COUNTED: NOTE 1 — app\.cjs changed while the red run was going/m);
});

test('a file over 64 MiB changed to other bytes of the same size while the second PC runs: nothing is credited', { skip }, () => {
  const big = fixture({ command });
  fs.writeFileSync(path.join(big.repo, 'big.bin'), Buffer.alloc(64 * 1024 * 1024 + 1));
  const s = there(big, ['N1', '--test', 'keeps the total'], ['printf x | dd of="$R/big.bin" bs=1 seek=100 conv=notrunc 2>/dev/null']);
  assert.deepEqual(big.credited(), [], s.stdout + s.stderr);
  assert.match(s.stdout, /^NOT COUNTED: NOTE 1 — big\.bin changed while the red run was going/m);
});

test('a path that cannot be read in full refuses the run before it starts; a repository git does not track here is no such path', () => {
  const nested = (f) => {
    const sub = path.join(f.repo, 'sub');
    fs.mkdirSync(sub);
    const git = gitIn(sub);
    git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(sub, 'x.txt'), '1\n'); git('add', 'x.txt'); git('commit', '-qm', 'sub');
    fs.writeFileSync(path.join(sub, 'x.txt'), '2\n');
    return git('rev-parse', 'HEAD');
  };
  const fails = { node: asserts('keeps the total') };
  const f = fixture({ fails }), id = nested(f);
  f.git('update-index', '--add', '--cacheinfo', `160000,${id},sub`);
  const r = f.red('N1', '--test', 'keeps the total');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /sub cannot be read in full, so a change of it during the red run would not be seen/);
  assert.deepEqual(f.ran(), []);
  // Only that this check lets it start: the proof tool's own copy of such a folder is not this test's subject.
  const g = fixture({ fails });
  nested(g);
  assert.match(g.red('N1', '--test', 'keeps the total').stdout, /^RED RUN: NOTE 1 — /m);
});
