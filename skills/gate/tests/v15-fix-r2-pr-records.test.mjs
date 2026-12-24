import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 24, round 2): on a split task the review records are kept per PR, the PR an
// integer in the record, and another PR's record never counts. A note's red run (note-red.json) counts only for the PR it
// was run under; a review pin of PR k is never written over a pin of another PR at the same commit (the brief refuses).
// Temp folders only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redNotes } from '../scripts/note-check.mjs';
import { addPin, readPins } from '../scripts/notes-dir.mjs';
import { savedSize, resolveSize } from '../scripts/review-brief.mjs';
import { taskSize } from '../scripts/siblings.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-pr-records-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const A = 'a'.repeat(40), T = 'c'.repeat(40);
let k = 0;
function notes({ current, runs }) {
  const dir = path.join(root, `notes-${++k}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'lines.md'), 'T1. One line.\nT2. Another line.\n');
  if (current) fs.writeFileSync(path.join(dir, 'split.json'), JSON.stringify({ prs: 2, current, lines: { T1: 1, T2: 2 } }));
  fs.writeFileSync(path.join(dir, 'note-red.json'), JSON.stringify({ version: 1, runs }));
  return dir;
}

test('[family 24 r2] a red run of PR 1 never skips the note check of PR 2 at the same commit', () => {
  // 2026-12-22 (third read of 1.6.5): a run that names no round counts only after its one round began, so each run here has a
  // time and each folder the review round of its PR.
  const run = (pr) => ({ notes: [1], pin: A, files: ['a.js'], tests: ['t'], at: '2026-12-16T11:00:00.000Z', ...(pr === undefined ? {} : { pr }) });
  const pinned = (o) => { const dir = notes(o); addPin(dir, { kind: 'full', commit: A, tree: T, mergeBase: A, seats: ['fresh eyes'], frozen: '', at: '2026-12-16T10:00:00.000Z', ...(o.current ? { pr: o.current } : {}) }); return dir; };
  assert.deepEqual([...redNotes(pinned({ current: 2, runs: [run(1)] }), A).keys()], [], 'PR 1\'s run, PR 2 current');
  assert.deepEqual([...redNotes(pinned({ current: 2, runs: [run()] }), A).keys()], [], 'a run with no PR, on a split task');
  assert.deepEqual([...redNotes(pinned({ current: 2, runs: [run('2')] }), A).keys()], [], 'a PR that is no integer');
  assert.deepEqual([...redNotes(pinned({ current: 2, runs: [run(2)] }), A).keys()], [1]);
  // No split: a run with no PR counts, as before.
  assert.deepEqual([...redNotes(pinned({ runs: [run()] }), A).keys()], [1]);
});

test('[family 24 r2] a pin of PR 2 at the commit of PR 1\'s last pin is a new round, never written over PR 1\'s', () => {
  const dir = notes({ runs: [] });
  const pin = { kind: 'full', commit: A, tree: T, mergeBase: A, seats: ['fresh eyes'], frozen: '' };
  const first = addPin(dir, { ...pin, at: '2026-12-16T10:00:00.000Z' });
  assert.equal(addPin(dir, { ...pin, at: '2026-12-16T11:00:00.000Z' }).round, first.round, 'no pr twice: the same round made again');
  const two = addPin(dir, { ...pin, pr: 2, at: '2026-12-16T12:00:00.000Z' });
  assert.equal(two.round, first.round + 1, 'PR 2 gets its own round');
  assert.deepEqual(readPins(dir).map((p) => [p.round, p.pr, p.at]), [[1, undefined, '2026-12-16T10:00:00.000Z'], [2, 2, '2026-12-16T12:00:00.000Z']]);
  // PR 2 made again: its own round, its first time kept. A pin with pr 1 is the same PR as a pin with none.
  assert.equal(addPin(dir, { ...pin, pr: 2, at: '2026-12-16T13:00:00.000Z' }).round, 2);
  assert.equal(addPin(dir, { ...pin, pr: 1, at: '2026-12-16T14:00:00.000Z' }).round, 3);
  assert.equal(readPins(dir)[1].at, '2026-12-16T12:00:00.000Z');
});

// 2026-12-16 (Codex recheck PR 113, family 24, round 2): on a split task the size check's record is size-pr<k>.json
// (sanad.mjs size). The review brief and the second look read that file only; missing, unreadable or of another PR: no
// size is known, which is the full Big review and the design asked (the safe side). No split: size.json, as before.
test('[family 24 r2] on a split task the review brief and the second look read the size of this PR\'s own record', () => {
  const sized = (current, files) => {
    const dir = notes({ current, runs: [] });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    return [savedSize(dir), taskSize(dir)];
  };
  const rec = (saved, pr) => JSON.stringify({ tool: saved, saved, ...(pr ? { pr } : {}), risk: ['query'] });
  assert.deepEqual(sized(2, { 'size.json': rec('small'), 'size-pr2.json': rec('big', 2) }), ['big', 'big'], 'PR 2\'s own record');
  assert.deepEqual(sized(2, { 'size.json': rec('small'), 'size-pr2.json': rec('medium', 2) }), ['medium', 'medium']);
  assert.deepEqual(sized(2, { 'size.json': rec('small') }), ['', ''], 'no record of PR 2: not known');
  assert.deepEqual(sized(2, { 'size.json': rec('small'), 'size-pr2.json': '{ not json' }), ['', ''], 'unreadable');
  assert.deepEqual(sized(2, { 'size-pr2.json': rec('small', 1) }), ['', ''], 'a record of another PR');
  assert.deepEqual(sized(2, { 'size-pr2.json': rec('small', 2), 'size.txt': 'small\n' }), ['small', 'small']);
  assert.deepEqual(sized(0, { 'size.json': rec('medium'), 'size-pr2.json': rec('big', 2) }), ['medium', 'medium'], 'no split: size.json');
  // Round 2 recheck: size.txt is one file for every PR of the split, so it counts for none of them; a saved size that is
  // not one of the size words is no size.
  assert.deepEqual(sized(1, { 'size-pr1.json': rec('small', 1), 'size.txt': 'big\n' }), ['small', 'small'], 'another PR\'s size.txt');
  assert.deepEqual(sized(2, { 'size-pr2.json': JSON.stringify({ pr: 2, saved: ['small'] }) }), ['', ''], 'a saved size that is a list');
});

test('[family 24 r2] the size a review pin is chosen by on a split task: this PR\'s own record, else Big', () => {
  const routed = (files) => {
    const dir = notes({ current: 1, runs: [] });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    return resolveSize(dir);
  };
  assert.equal(routed({ 'size-pr1.json': JSON.stringify({ saved: 'big', pr: 1 }), 'size.txt': 'small\n' }), 'big', 'PR 2 left size.txt at small');
  assert.equal(routed({ 'size.txt': 'small\n' }), 'big', 'no record of PR 1: the safe side');
  assert.equal(routed({ 'size-pr1.json': JSON.stringify({ saved: 'small', pr: 1 }), 'size.txt': 'big\n' }), 'small');
});

test('[family 24 r2] addPin: a last pin whose pr is not a whole number is never this pin made again', () => {
  const dir = notes({ runs: [] });
  const pin = { kind: 'full', commit: A, tree: T, mergeBase: A, seats: ['fresh eyes'], frozen: '' };
  addPin(dir, { ...pin, pr: '2', at: '2026-12-16T10:00:00.000Z' });
  const next = addPin(dir, { ...pin, pr: 1, at: '2026-12-16T11:00:00.000Z' });
  assert.equal(next.round, 2);
  assert.equal(readPins(dir)[0].at, '2026-12-16T10:00:00.000Z');
});

// The proof of a note records the PR it was started under, and keeps one log per PR. The test runner here moves the task
// to PR 2 while the proof runs.
test('[family 24 r2] a red run is recorded for the PR it started under, with a log of that PR', () => {
  const repo = path.join(root, 'red-repo'), dir = notes({ current: 1, runs: [] }), state = path.join(root, 'red-state');
  fs.mkdirSync(repo); fs.mkdirSync(state);
  fs.writeFileSync(path.join(root, 'red.gitconfig'), '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'red.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: state };
  delete env.CLAUDE_CODE_SESSION_ID;
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('config', 'user.name', 't'); git('config', 'user.email', 't@example.com'); git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older test', () => {});\n});\n");
  const splitFile = path.join(dir, 'split.json').replace(/\\/g, '/');
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    `require('fs').writeFileSync(${JSON.stringify(splitFile)}, JSON.stringify({ prs: 2, current: 2, lines: { T1: 1, T2: 2 } }));`,
    'if (require("./app.cjs") !== 2) { console.log(" FAIL  app.test.cjs > app > keeps the total\\nAssertionError: expected 1 to be 2"); process.exit(1); }',
    'process.exit(0);', ''].join('\n'));
  git('add', '-A'); git('commit', '-qm', 'reviewed');
  const pin = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older test', () => {});\n  it('keeps the total', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({ version: 1, repo, top: repo.toLowerCase().replace(/\\/g, '/'), sides: [{ name: 'node', cwd: repo, testCommand: [process.execPath, 'check.cjs'], server: false, fixFiles: [] }], base: pin, branch: 'main' }));
  fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: pin, tree, mergeBase: pin, seats: ['fresh eyes'], frozen: '', at: new Date().toISOString(), round: 1, pr: 1 }] }));
  const r = spawnSync(process.execPath, [path.join(scripts, 'note-check.mjs'), '--red', 'N1', '--test', 'keeps the total', '--notes', dir], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const runs = JSON.parse(fs.readFileSync(path.join(dir, 'note-red.json'), 'utf8')).runs;
  assert.deepEqual(runs.map((x) => [x.notes, x.pr]), [[[1], 1]], 'the PR the proof started under');
  assert.match(runs[0].log, /note-red-N1-pr1\.log$/);
});

test('[family 24 r2] a review pin of a split task carries its branch', () => {
  const repo = path.join(root, 'pin-repo'), dir = notes({ current: 1, runs: [] }), state = path.join(root, 'pin-state');
  const bin = path.join(root, 'pin-bin'), PATH_KEY = Object.keys(process.env).find((x) => x.toUpperCase() === 'PATH') || 'PATH';
  fs.mkdirSync(repo); fs.mkdirSync(state); fs.mkdirSync(bin);
  // A stub codex on PATH, never run: no real model lookup.
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 0\r\n');
  fs.writeFileSync(path.join(root, 'pin.gitconfig'), '');
  fs.writeFileSync(path.join(dir, 'lines.md'), 'T1. One line.\nT2. [set aside: PR 2 of 2] Another line.\n');
  const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_CODEX_HOME: state, HOME: state, USERPROFILE: state, GIT_CONFIG_GLOBAL: path.join(root, 'pin.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', [PATH_KEY]: bin + path.delimiter + (process.env[PATH_KEY] || '') };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const valueOfA = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  git('checkout', '-q', '-b', 'feature/one');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const valueOfA = 2;\n');
  git('commit', '-qam', 'task');
  fs.writeFileSync(path.join(dir, 'ticket.md'), 'One line. Another line.\n');
  fs.writeFileSync(path.join(dir, 'check.md'), '- [T1] one line\n- [set aside: PR 2 of 2] [T2] another line\n');
  fs.writeFileSync(path.join(dir, 'none.md'), '');
  const places = path.join(dir, 'places.md');
  const made = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--repo', repo, '--names', 'valueOfA', '--out', places], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(made.status, 0, made.stdout + made.stderr);
  fs.writeFileSync(places, fs.readFileSync(places, 'utf8').replace(/→ $/gm, '→ C1'));
  const r = spawnSync(process.execPath, [path.join(scripts, 'review-brief.mjs'), '--notes', dir, '--repo', repo, '--base', 'main', '--outside', path.join(dir, 'none.md'), '--engine', 'claude', '--pin'], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(readPins(dir).map((p) => [p.pr, p.branch]), [[1, 'feature/one']]);
});
