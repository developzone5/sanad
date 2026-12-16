// 2026-12-12 (owner, PR 2 item 11: "Learning from each task is saved, and checked against the code before it is used."; D11):
// lessons are saved per repository under the Sanad state folder (never in the repository), each anchored to the git blob id
// of the file it was learned from; at task start one whose file changed, or is gone, is shown OLD with "check it against
// the code before using it".
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { addLearning, listLearnings, dropLearning, learningLines, storeOf, OLD_ADVICE } from '../scripts/learnings.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-learn-'));
const state = path.join(root, 'state');
process.env.SANAD_STATE_DIR = state;
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const { readProject, projectLines } = await import('../scripts/project.mjs');

function repo() {
  const dir = fs.mkdtempSync(path.join(root, 'repo-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'export.mjs'), 'export const rows = 1;\n');
  fs.writeFileSync(path.join(dir, 'src', 'roles.mjs'), 'export const role = "admin";\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  return dir;
}
const cli = (...args) => spawnSync(process.execPath, [path.join(gate, 'learnings.mjs'), ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_STATE_DIR: state } });
const blobOf = (dir, f) => execFileSync('git', ['hash-object', '--', f], { cwd: dir, encoding: 'utf8' }).trim();

test('[D11] add saves a lesson in the state folder, anchored to the file\'s blob id, never inside the repository', () => {
  const dir = repo();
  const { entry, again, store } = addLearning({ repo: dir, file: 'src/export.mjs', text: '  the export   reads rows once  ' });
  assert.equal(again, false);
  assert.deepEqual([entry.id, entry.file, entry.text], [1, 'src/export.mjs', 'the export reads rows once']);
  assert.equal(entry.blob, blobOf(dir, 'src/export.mjs'));
  assert.ok(path.resolve(store).startsWith(path.resolve(state) + path.sep), store);
  assert.equal(execFileSync('git', ['status', '--porcelain', '--ignored'], { cwd: dir, encoding: 'utf8' }), '', 'nothing is added to the repository');
  // A file given by its absolute path is the same file.
  const two = addLearning({ repo: dir, file: path.join(dir, 'src', 'roles.mjs'), text: 'roles are English words in the database' });
  assert.equal(two.entry.file, 'src/roles.mjs');
  assert.deepEqual(listLearnings({ repo: dir }).entries.map((e) => [e.id, e.state]), [[1, 'ok'], [2, 'ok']]);
});

test('[D11] list marks a lesson OLD when its file changed or is gone, with the advice; the same lesson added again anchors it to the file as it is now', () => {
  const dir = repo();
  addLearning({ repo: dir, file: 'src/export.mjs', text: 'the export reads rows once' });
  addLearning({ repo: dir, file: 'src/roles.mjs', text: 'roles are English words' });
  fs.appendFileSync(path.join(dir, 'src', 'export.mjs'), 'export const more = 2;\n');
  fs.rmSync(path.join(dir, 'src', 'roles.mjs'));
  const r = cli('list', '--repo', dir);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.match(lines[0], /^LEARNINGS: 2 from earlier tasks in this repository, 2 OLD \(/);
  assert.equal(lines[1], `LEARNED L1 · OLD: src/export.mjs changed since it was learned, ${OLD_ADVICE} · the export reads rows once`);
  assert.equal(lines[2], `LEARNED L2 · OLD: src/roles.mjs is gone since it was learned, ${OLD_ADVICE} · roles are English words`);
  assert.equal(OLD_ADVICE, 'check it against the code before using it');
  // Checked and still true: added again, it is the same lesson on the new blob, not a second one.
  const again = cli('add', '--repo', dir, '--file', 'src/export.mjs', '--text', 'the export reads rows once');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^LEARNED AGAIN: L1 · src\/export\.mjs — anchored to the file as it is now/);
  const now = listLearnings({ repo: dir }).entries;
  assert.deepEqual(now.map((e) => [e.id, e.state]), [[1, 'ok'], [2, 'gone']]);
  assert.equal(now[0].blob, blobOf(dir, 'src/export.mjs'));
});

test('[D11] drop removes one lesson by its number; an unknown number, a missing file, a file outside the repository and an empty text are refused', () => {
  const dir = repo();
  addLearning({ repo: dir, file: 'src/export.mjs', text: 'first' });
  addLearning({ repo: dir, file: 'src/export.mjs', text: 'second' });
  const d = cli('drop', '--repo', dir, '--id', 'L1');
  assert.equal(d.status, 0, d.stderr);
  assert.match(d.stdout, /^DROPPED: L1 · src\/export\.mjs · first$/m);
  assert.deepEqual(listLearnings({ repo: dir }).entries.map((e) => e.id), [2]);
  assert.throws(() => dropLearning({ repo: dir, id: '1' }), /no lesson L1/);
  assert.equal(cli('drop', '--repo', dir, '--id', 'L9').status, 2);
  assert.equal(cli('add', '--repo', dir, '--file', 'src/nope.mjs', '--text', 'x').status, 2);
  const outside = path.join(root, 'outside.txt');
  fs.writeFileSync(outside, 'x\n');
  const o = cli('add', '--repo', dir, '--file', outside, '--text', 'x');
  assert.equal(o.status, 2);
  assert.match(o.stderr, /is not a file inside the repository/);
  assert.equal(cli('add', '--repo', dir, '--file', '../outside.txt', '--text', 'x').status, 2);
  assert.equal(cli('add', '--repo', dir, '--file', 'src/export.mjs', '--text', '   ').status, 2);
  assert.equal(cli('list', '--repo', dir, '--id', '2').status, 2, 'list takes no --id');
  // A new lesson after a drop gets a new number, never a dropped one.
  assert.equal(addLearning({ repo: dir, file: 'src/export.mjs', text: 'third' }).entry.id, 3);
});

test('[D11] a state folder inside the repository is refused: Sanad never adds its files to a repository', () => {
  const dir = repo();
  const r = spawnSync(process.execPath, [path.join(gate, 'learnings.mjs'), 'add', '--repo', dir, '--file', 'src/export.mjs', '--text', 'x y'], { encoding: 'utf8', env: { ...process.env, SANAD_STATE_DIR: path.join(dir, '.sanad-state') } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /would be inside the repository/);
  assert.equal(fs.existsSync(path.join(dir, '.sanad-state')), false);
  // The store's own reader refuses it too, so no caller of the helper writes there.
  process.env.SANAD_STATE_DIR = path.join(dir, '.sanad-state');
  try { assert.throws(() => storeOf(dir), /would be inside the repository/); }
  finally { process.env.SANAD_STATE_DIR = state; }
  assert.equal(fs.existsSync(path.join(dir, '.sanad-state')), false);
});

test('[D11] the task start shows the lessons with the project lines, OLD ones marked; none saved prints nothing; work trees of one clone share them', () => {
  const dir = repo();
  const before = projectLines(readProject(dir));
  assert.ok(!before.some((l) => /^LEARN/.test(l)), 'no lesson: no line');
  addLearning({ repo: dir, file: 'src/export.mjs', text: 'the export reads rows once' });
  fs.appendFileSync(path.join(dir, 'src', 'export.mjs'), '// changed\n');
  const lines = projectLines(readProject(dir));
  assert.ok(lines.some((l) => /^LEARNINGS: 1 from earlier tasks in this repository, 1 OLD \(.*\) — notes to check, not orders$/.test(l)), lines.join('\n'));
  assert.ok(lines.includes(`LEARNED L1 · OLD: src/export.mjs changed since it was learned, ${OLD_ADVICE} · the export reads rows once`), lines.join('\n'));
  assert.deepEqual(learningLines(path.join(root, 'no-such-folder')), [], 'no repository: nothing, the other start lines say so');
  // A second work tree of the same clone reads the same store.
  const wt = path.join(root, path.basename(dir) + '-wt');
  execFileSync('git', ['worktree', 'add', '-q', '--detach', wt], { cwd: dir, stdio: 'ignore' });
  assert.equal(storeOf(wt).file, storeOf(dir).file);
  assert.deepEqual(listLearnings({ repo: wt }).entries.map((e) => [e.id, e.state]), [[1, 'ok']], 'the other work tree has the file as it was learned');
});

test('[D11] a broken store is never overwritten: add refuses, the start line says it was not read', () => {
  const dir = repo();
  const { file } = storeOf(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ not json');
  assert.throws(() => addLearning({ repo: dir, file: 'src/export.mjs', text: 'x y' }), /is not JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json');
  assert.match(learningLines(dir)[0], /^LEARNINGS: not read \(.*is not JSON/);
});
