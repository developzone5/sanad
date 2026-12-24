// 2026-12-22 (third read of 1.6.5, item P: one red run for all fixed review notes). What still credited a note by mistake:
//  1. a title that is only the end of another test's title ("saves" in "guest > saves"), read as if a group stood before it;
//  2. a failure the proof tool counts and does not show, by a shown longer title that starts with it;
//  3. a proof that ran on other code, put back before the work folder was read again;
//  4. a result saved before runs named their round, older than the round it answered;
//  and a proof of an earlier round that ended late took the newer round's result and log with it;
//  and a tracked file replaced by a folder stopped the run before it began.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { redNotes, newestPin } from '../scripts/note-check.mjs';
import { addPin } from '../scripts/notes-dir.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-note-credit-')));
const stateDir = path.join(root, 'state');
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const env = { ...process.env, SANAD_STATE_DIR: stateDir, SANAD_PROJECTS_DIR: path.join(root, 'projects') };
delete env.CLAUDE_CODE_SESSION_ID;
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const failed = (...titles) => titles.flatMap((t) => [` FAIL  app.test.cjs > app > ${t}`, 'AssertionError: expected 1 to be 2']);
const FULL = (title) => `app.test.cjs > app > ${title}`;
const suite = (...lines) => ["describe('app', () => {", ...lines.map((l) => '  ' + l), '});', ''].join('\n');
const it = (title) => `it('${title}', () => {});`;

let n = 0;
// A task repository: the reviewed commit gives 1, the fix gives 2. check.cjs prints `fails` on the reviewed code; `tests`: the
// test file now; `during`: code it runs there (R: the real repository, N: the notes folder); `now`: code it runs on the fix;
// `reviewed`: more reviewed files.
function fixture({ fails = [], tests = suite(it('older test')), during = '', now = '', reviewed = {} } = {}) {
  const dir = path.join(root, 'case' + (++n)), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(notes);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, env }).trim();
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  write('app.cjs', 'module.exports = 1;\n');
  write('app.test.cjs', suite(it('older test')));
  for (const [f, text] of Object.entries(reviewed)) write(f, text);
  write('check.cjs', [
    "const fs = require('fs'), path = require('path');",
    `const old = require('./app.cjs') !== 2, R = ${JSON.stringify(repo)}, N = ${JSON.stringify(notes)};`,
    `if (old) { ${during} } else { ${now} }`,
    `const lines = old ? ${JSON.stringify(fails)} : [];`,
    'if (lines.length) { console.log(lines.join("\\n")); process.exit(1); }',
    'process.exit(0);', ''].join('\n'));
  git('add', '-A'); git('commit', '-qm', 'reviewed');
  const pin = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  write('app.test.cjs', tests);
  write('app.cjs', 'module.exports = 2;\n');
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, repo, top: repo.toLowerCase().replace(/\\/g, '/'), sides: [{ name: 'node', cwd: repo, testCommand: [process.execPath, 'check.cjs'], server: false, fixFiles: [] }], base: pin, branch: 'main', startedAt: new Date(Date.now() - 60000).toISOString() }));
  addPin(notes, { kind: 'full', commit: pin, tree, mergeBase: pin, seats: ['fresh eyes'], frozen: '', at: new Date().toISOString() });
  const file = path.join(notes, 'note-red.json');
  return {
    repo, notes, pin, tree, file, write, git,
    red: (asks, more = {}) => spawnSync(process.execPath, [path.join(scripts, 'note-check.mjs'), ...asks.flatMap((t, i) => ['--red', `N${i + 1}`, '--test', t]), '--notes', notes, '--local'], { encoding: 'utf8', windowsHide: true, env: { ...env, ...more } }),
    credited: () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).runs.map((x) => [x.notes[0], x.tests]) : []),
  };
}

test('a title that is the end of another test\'s title is not credited by that test\'s failure', () => {
  const fails = failed('guest > saves');
  for (const [why, tests] of [
    ['both titles are written in the test file', suite(it('saves'), it('guest > saves'))],
    ['neither is: the longer title of the other note names that failure', undefined],
  ]) {
    const f = fixture({ fails, tests }), r = f.red(['saves', 'guest > saves']);
    assert.deepEqual(f.credited(), [[2, [FULL('guest > saves')]]], why + '\n' + r.stdout + r.stderr);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^NOT RED: NOTE 1 — "saves" is not for certain the test that failed \(app\.test\.cjs > app > guest > saves\)/m);
    assert.doesNotMatch(r.stdout, /its test passes on the reviewed code/);
  }
});

test('a title made while the test runs, whose end is this title, credits nothing by the short title; the whole name does', () => {
  for (const line of ['for (const who of all) it(`${who} > saves`, () => {});', 'it.each(all)("%s > %s", () => {});', "it('guest > ' + what, () => {});"]) {
    const f = fixture({ fails: failed('guest > saves'), tests: suite(it('saves'), line) }), r = f.red(['saves']);
    assert.deepEqual(f.credited(), [], line + '\n' + r.stdout + r.stderr);
    const s = f.red([FULL('guest > saves')]);
    assert.deepEqual(f.credited(), [[1, [FULL('guest > saves')]]], line + '\n' + s.stdout + s.stderr);
  }
});

test('two tests that print one name: a failure of one of them credits neither', () => {
  const f = fixture({ fails: failed('guest > saves'), tests: suite("describe('guest', () => { it('saves', () => {}); });", it('guest > saves')) });
  const r = f.red(['saves', 'guest > saves', FULL('guest > saves')]);
  assert.deepEqual(f.credited(), [], r.stdout + r.stderr);
});

test('a group before the title is no part of it: the title alone, with its group and as the whole name all count (control)', () => {
  const f = fixture({ fails: failed('guest > saves'), tests: suite("describe('guest', () => { it('saves', () => {}); });") });
  const r = f.red(['saves', 'guest > saves', FULL('guest > saves')]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(f.credited().map(([note]) => note), [1, 2, 3]);
});

test('a failure the proof tool does not show is not credited by a shown longer title that starts with it', () => {
  const f = fixture({ fails: failed('saves — guest', ...Array.from({ length: 11 }, (_, i) => 'other ' + (i + 1)), 'saves') });
  const r = f.red(['saves', 'saves — guest']);
  assert.deepEqual(f.credited(), [[2, [FULL('saves — guest')]]], r.stdout + r.stderr);
  assert.match(r.stdout, /^NOT RED: NOTE 1 — .*the proof names only 12 of 13 failing tests\)/m);
});

test('a proof that ran on other code, put back before it ended for the caller, credits nothing', () => {
  const f = fixture({ fails: failed('keeps the total') });
  // Loaded before the proof tool: it changes the fix first, and puts it back after the tool's own last step.
  const hook = path.join(root, 'other-code.mjs'), app = path.join(f.repo, 'app.cjs');
  fs.writeFileSync(hook, [
    "import fs from 'node:fs';",
    "if (/red-proof\\.mjs$/.test(process.argv[1] || '') && process.argv.includes('--result')) {",
    `  const app = ${JSON.stringify(app)}, was = fs.readFileSync(app, 'utf8'), back = () => fs.writeFileSync(app, was);`,
    "  fs.writeFileSync(app, 'module.exports = 2; // other code\\n');",
    "  process.on('newListener', (name, fn) => { if (name === 'exit' && fn !== back) process.nextTick(() => { process.off('exit', back); process.on('exit', back); }); });",
    "  process.on('exit', back);",
    '}', ''].join('\n'));
  const r = f.red(['keeps the total'], { NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` });
  assert.equal(fs.readFileSync(app, 'utf8'), 'module.exports = 2;\n', 'the fix is back');
  assert.match(r.stdout, /^RED-PROOF: RED ✓/m, r.stdout + r.stderr);
  assert.deepEqual(f.credited(), [], r.stdout + r.stderr);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^NOT COUNTED: NOTE 1 — the code changed while the red run was going/m);
  assert.equal(f.red(['keeps the total']).status, 0, 'the same call on code that stays is credited');
});

test('a result with no round counts only when it was saved after its one round began', () => {
  const f = fixture(), at = Date.parse(newestPin(f.notes).at);
  const saved = (more) => { fs.writeFileSync(f.file, JSON.stringify({ version: 1, runs: [{ notes: [1], pin: f.pin, files: ['app.cjs'], tests: ['t'], log: 'x.log', ...more }] })); return [[...redNotes(f.notes, f.pin).keys()], [...redNotes(f.notes, newestPin(f.notes)).keys()]]; };
  assert.deepEqual(saved({ at: new Date(at - 60000).toISOString() }), [[], []], 'older than the round');
  assert.deepEqual(saved({}), [[], []], 'no time');
  assert.deepEqual(saved({ at: 'soon' }), [[], []], 'no readable time');
  assert.deepEqual(saved({ at: new Date(at + 60000).toISOString() }), [[1], [1]], 'saved in the round');
});

test('a proof of an earlier round that ends late leaves the newer round\'s result and log', () => {
  const during = "const p = path.join(N, 'review-pin.json'), j = JSON.parse(fs.readFileSync(p)), two = { ...j.pins[0], round: 2, at: new Date().toISOString() }; j.pins.push(two); fs.writeFileSync(p, JSON.stringify(j));"
    + " fs.writeFileSync(path.join(N, 'note-red-N1.log'), 'round two'); fs.writeFileSync(path.join(N, 'note-red.json'), JSON.stringify({ version: 1, runs: [{ notes: [1], pin: two.commit, round: ['round', 'kind', 'commit', 'tree', 'at'].map((k) => String(two[k])).join(' '), files: ['app.cjs'], tests: ['of round two'], log: path.join(N, 'note-red-N1.log'), at: two.at }] }));";
  const f = fixture({ fails: failed('keeps the total'), during }), r = f.red(['keeps the total']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(f.credited(), [[1, ['of round two']]], r.stdout + r.stderr);
  assert.deepEqual([...redNotes(f.notes, newestPin(f.notes)).keys()], [1]);
  assert.equal(fs.readFileSync(path.join(f.notes, 'note-red-N1.log'), 'utf8'), 'round two');
});

test('the results are written under their lock: while another run holds it, nothing is written and nothing is credited', () => {
  const f = fixture({ fails: failed('keeps the total') }), lock = f.file + '.lock';
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'of-another-run', at: new Date().toISOString() }));
  // Taken as this run ends: a lock older than 10 s is taken over (notes-dir.mjs), and the proof itself lasts about as long.
  const later = new Date(Date.now() + 300000); fs.utimesSync(lock, later, later);
  const r = f.red(['keeps the total']);
  assert.deepEqual(f.credited(), [], r.stdout + r.stderr);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /note-red\.json cannot be written, so nothing is credited/);
  fs.rmSync(lock, { recursive: true });
  assert.equal(f.red(['keeps the total']).status, 0);
});

test('a tracked file replaced by a folder does not stop the run', () => {
  // Each run says it saw its own version: the file on the reviewed code, the folder on the code now.
  const f = fixture({ fails: failed('keeps the total'), reviewed: { 'src/tool': 'one\n', 'lib/a.js': 'a\n' },
    during: "if (fs.readFileSync('src/tool', 'utf8') !== 'one\\n') process.exit(0);", now: "if (fs.readFileSync('src/tool/index.js', 'utf8') !== 'two\\n') process.exit(1);" });
  fs.unlinkSync(path.join(f.repo, 'src/tool'));
  f.write('src/tool/index.js', 'two\n');
  const r = f.red(['keeps the total']);
  assert.match(r.stdout, /^RED RUN: NOTE 1 — /m, r.stdout + r.stderr);
  assert.deepEqual(f.credited(), [[1, [FULL('keeps the total')]]], r.stdout + r.stderr);
  f.git('add', '-A'); f.git('commit', '-qm', 'fix');
  const s = f.red(['keeps the total']);
  assert.deepEqual([s.status, f.credited()], [0, [[1, [FULL('keeps the total')]]]], 'the fix saved in git: ' + s.stdout + s.stderr);
  assert.equal(fs.readFileSync(path.join(f.repo, 'src/tool/index.js'), 'utf8'), 'two\n', 'the work folder is as it was');
  // A folder given as a file to put back is still refused: git's list of a folder is no file of the old code.
  const p = spawnSync(process.execPath, [path.join(scripts, 'red-proof.mjs'), '--repo', f.repo, '--old', f.pin, '--files', 'lib', '--local', '--', process.execPath, 'check.cjs'], { encoding: 'utf8', windowsHide: true, env });
  assert.notEqual(p.status, 0, p.stdout + p.stderr);
  assert.match(p.stdout, /^RED-PROOF: SETUP ✗/m, p.stdout + p.stderr);
});
