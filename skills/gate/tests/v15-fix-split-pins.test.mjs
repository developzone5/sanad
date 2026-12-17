import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 24): review pins carry the split PR number they were made under; on a split
// task only the current PR's pins count, so PR K starts with no pins and a first-round review, even when the printed
// step says --recheck. A task that is not split (or whose split is restored) counts every pin, as before.
// Nothing here calls a model: a stub codex on PATH (never run). Every repository, notes and state folder is a temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readPins } from '../scripts/notes-dir.mjs';
import { pinsOf } from '../scripts/review-brief.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-split-pins-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('[family 24] pinsOf: on a split task only the current PR\'s pins count (a pin with no PR is PR 1\'s); with no split every pin counts', () => {
  const pins = [{ round: 1, kind: 'full' }, { round: 2, kind: 'full', pr: 1 }, { round: 3, kind: 'recheck', pr: 1 }, { round: 4, kind: 'full', pr: 2 }];
  assert.deepEqual(pinsOf(pins, 2).map((p) => p.round), [4]);
  assert.deepEqual(pinsOf(pins, 1).map((p) => p.round), [1, 2, 3]);
  assert.deepEqual(pinsOf(pins, 3), []);
  assert.deepEqual(pinsOf(pins, 0).map((p) => p.round), [1, 2, 3, 4]);
});

test('[family 24] PR 2 of a split task: the --recheck the step prints starts PR 2\'s first round; its next --recheck re-checks from PR 2\'s own pin', () => {
  const repo = path.join(root, 'repo'), notes = path.join(root, 'notes'), state = path.join(root, 'state'), bin = path.join(root, 'bin'), home = path.join(root, 'codex-home');
  for (const d of [repo, notes, state, bin, home]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 0\r\n');
  fs.writeFileSync(path.join(root, 'gitconfig'), '');
  const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_CODEX_HOME: home, HOME: state, USERPROFILE: state, GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', [PATH_KEY]: bin + path.delimiter + (process.env[PATH_KEY] || '') };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  write('a.js', 'export const valueOfA = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  git('checkout', '-q', '-b', 'task');
  write('a.js', 'export const valueOfA = 2;\n');
  git('add', '-A'); git('commit', '-qm', 'task');
  fs.writeFileSync(path.join(notes, 'ticket.md'), 'The value is 2. The page shows it.\n');
  fs.writeFileSync(path.join(notes, 'lines.md'), 'T1. The value is 2.\nT2. The page shows it.\n');
  fs.writeFileSync(path.join(notes, 'check.md'), '- [T1] the value is 2\n- [T2] the page shows it\n');
  fs.writeFileSync(path.join(notes, 'none.md'), '');
  const split = (current) => fs.writeFileSync(path.join(notes, 'split.json'), JSON.stringify({ prs: 2, current, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-16T10:00:00Z' }) + '\n');
  split(1);
  const places = path.join(notes, 'places.md');
  const made = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--repo', repo, '--names', 'valueOfA', '--out', places], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(made.status, 0, made.stdout + made.stderr);
  fs.writeFileSync(places, fs.readFileSync(places, 'utf8').replace(/→ $/gm, '→ C1'));
  const run = (...extra) => spawnSync(process.execPath, [path.join(scripts, 'review-brief.mjs'), '--notes', notes, '--repo', repo, '--base', 'main', '--outside', path.join(notes, 'none.md'), ...extra], { encoding: 'utf8', windowsHide: true, env });

  const one = run('--pin');
  assert.equal(one.status, 0, one.stdout + one.stderr);
  assert.equal(readPins(notes)[0].pr, 1,'the pin carries the split PR it was made under');
  // PR 2 is current now; its code is a new commit.
  split(2);
  write('b.js', 'export const page = 2;\n');
  git('add', '-A'); git('commit', '-qm', 'PR 2');
  const pr2 = git('rev-parse', 'HEAD');
  const first = run('--recheck');
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /^SPLIT: PR 2 of 2 has no review round of its own yet: this is its first round \(the full brief\), not a re-check of another PR's round$/m, first.stdout);
  let pins = readPins(notes);
  assert.deepEqual(pins.map((p) => [p.kind, p.pr, p.commit === pr2]), [['full', 1, false], ['full', 2, true]]);
  assert.ok(!fs.existsSync(path.join(notes, `brief-recheck-${pins[1].round}.md`)), 'no re-check brief for PR 2\'s first round');
  // A fix in PR 2: the re-check starts at PR 2's own pin, never at PR 1's.
  write('b.js', 'export const page = 3;\n');
  git('commit', '-qam', 'fix');
  const fix = git('rev-parse', 'HEAD');
  const again = run('--recheck');
  assert.equal(again.status, 0, again.stdout + again.stderr);
  pins = readPins(notes);
  assert.deepEqual(pins.map((p) => [p.kind, p.pr]), [['full', 1], ['full', 2], ['recheck', 2]]);
  assert.match(again.stdout, new RegExp(`git diff ${pr2.slice(0, 12)} ${fix.slice(0, 12)}`), again.stdout);
});
