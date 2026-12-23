// 2026-12-22 (third read of 1.6.5, item 3). The program of a suite, in the comparison with the base commit on this PC:
//   - an unchanged relative tool of the repository (`./tools/pytest`) stands in each copy, so each run starts its own: it was
//     refused with every tracked program;
//   - a program that is this change's own stays refused: written absolutely, changed here, reached by a path that leaves the
//     repository first, or by a link from outside.
// Every run is a stand-in that only answers. Temp folders only.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-old-'))));
for (const d of ['state', 'locks']) fs.mkdirSync(`${root}/${d}`);
process.env.SANAD_STATE_DIR = `${root}/state`;
process.env.SANAD_CHECK_LOCK_DIR = `${root}/locks`;
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = Read Test\n\temail = read@example.invalid\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = `${root}/gitconfig`;
process.env.GIT_CONFIG_NOSYSTEM = '1';
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const tool = (name) => import(pathToFileURL(path.join(scripts, name)).href);
const git = (repo, ...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const FAILED = 'FAILED tests/test_a.py::test_old - assert 1 == 2\n===== 1 failed in 0.02s =====\n';
let n = 0, logs = 0;
/** The runs of a suite whose program is `program(repo)`, run from `sub`; `change`: files the change edits. Every run fails. */
async function compare(program, { sub = '', change = {}, prepare = () => {} } = {}) {
  const repo = `${root}/t${++n}`, notes = `${root}/notes-${n}`;
  const write = (f, text) => { fs.mkdirSync(path.dirname(`${repo}/${f}`), { recursive: true }); fs.writeFileSync(`${repo}/${f}`, text); };
  fs.mkdirSync(repo); git(repo, 'init', '-q');
  for (const f of ['lib.js', 'tools/pytest', 'tests/test_a.py', 'web/tests/test_a.py']) write(f, 'one\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'branch', 'base');
  for (const [f, text] of Object.entries({ 'lib.js': 'two\n', ...change })) write(f, text);
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'the change');
  prepare(repo);
  (await tool('notes-dir.mjs')).writeTask(notes, { repo, base: 'base', sides: [] });
  const tree = git(repo, 'rev-parse', 'HEAD^{tree}');
  const receipt = () => { const stdout = `${root}/log-${++logs}.log`; fs.writeFileSync(stdout, FAILED); return { status: 'failed', nativeExitCode: 1, signal: null, reason: null, runId: `run-${logs}`, stdout, stderr: '', source: { toplevel: repo, treeBefore: tree, treeAfter: tree } }; };
  const ran = [], cwd = sub ? `${repo}/${sub}` : repo;
  const run = async (s) => { const own = fs.realpathSync.native(path.resolve(s.cwd, s.executable)); ran.push({ cwd: slash(fs.realpathSync.native(s.cwd)), program: slash(own), lib: fs.readFileSync(path.join(path.dirname(own), '..', 'lib.js'), 'utf8') }); return receipt(); };
  const { lines } = await (await tool('old-failures.mjs')).checkOldFailures({ receipt: receipt(), notesDir: notes, spec: { executable: program(repo), args: ['tests/'], cwd }, run });
  return { repo, ran, text: lines.join('\n') };
}

test('an unchanged relative tool of the repository runs from inside each copy', async () => {
  for (const [program, sub] of [['./tools/pytest', ''], ['tools/pytest', ''], ['../tools/pytest', 'web']]) {
    const { repo, ran, text } = await compare(() => program, { sub });
    assert.equal(ran.length, 2, `${program}: ${text}`);
    assert.equal(ran[0].program, `${repo}/tools/pytest`);
    assert.ok(!ran[1].program.startsWith(repo + '/') && ran[1].program.endsWith('/base/tools/pytest'), ran[1].program);
    assert.deepEqual(ran.map((r) => r.lib), ['two\n', 'one\n'], 'the base run stands beside the base commit\'s code');
    assert.match(text, /^OLD FAILURE: (?:web\/)?tests\/test_a\.py — fails alone here /m, text);
  }
});

test('a program that is this change\'s own runs nothing', async () => {
  const refused = /^OLD FAILURES NOT CHECKED: the suite's program is a file of this repository/m;
  for (const [why, program, o] of [
    ['an absolute path', (r) => `${r}/tools/pytest`],
    ['a changed tool', () => './tools/pytest', { change: { 'tools/pytest': 'two\n' } }],
    ['a tool the change adds', () => './tools/new/pytest', { change: { 'tools/new/pytest': 'two\n' } }],
    ['a path that leaves the repository first', (r) => `../${path.basename(r)}/tools/pytest`],
    // A link of a folder: a junction on Windows needs no special right.
    ['a folder outside that links into the repository', (r) => `${r}-link/pytest`, { prepare: (r) => fs.symlinkSync(`${r}/tools`, `${r}-link`, 'junction') }],
    ['the same, written relatively', (r) => `../${path.basename(r)}-link/pytest`, { prepare: (r) => fs.symlinkSync(`${r}/tools`, `${r}-link`, 'junction') }],
  ]) {
    const { ran, text } = await compare(program, o);
    assert.equal(ran.length, 0, `${why}: ${text}`);
    assert.match(text, refused, why);
  }
});
