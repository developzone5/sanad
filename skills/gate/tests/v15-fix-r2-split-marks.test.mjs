import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 23, round 2): the rule made narrower. A `[set aside: PR k of N]` mark counts only
// when split.json (written by split.mjs) exists, is valid, and holds that very line for PR k; a check line counts only when
// every one of its [T<n>] sources is held for PR k. Anything else (no split, a mark typed by hand, two marks on one line)
// is a normal line: its test, tag and evidence are asked. series.json with any invalid entry is an error, never "not
// opened yet". Temp folders only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkRows, checkRowsOf, bindSetAside, readLines, droppedOf } from '../scripts/check-ticket-lines.mjs';
import { readSplit } from '../scripts/split.mjs';
import { seriesBlock } from '../scripts/series.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-split-marks-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'empty.gitconfig'), '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
let k = 0;
function notes({ lines, split, series }) {
  const dir = path.join(root, `notes-${++k}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'lines.md'), lines);
  if (split) fs.writeFileSync(path.join(dir, 'split.json'), JSON.stringify(split));
  if (series) fs.writeFileSync(path.join(dir, 'series.json'), series);
  return dir;
}
const LINES = 'T1. The total is saved.\nT2. [set aside: PR 2 of 2] The label is shown.\n';
const SPLIT = { prs: 2, current: 1, lines: { T1: 1, T2: 2 } };

test('[family 23 r2] a check line mark counts only with the saved split holding its sources for that PR', () => {
  const text = '- [T1] the total is saved\n- [set aside: PR 2 of 2] [T2] the label is shown\n- [set aside: PR 1 of 1] [T1] typed by hand\n- [set aside: PR 2 of 2] [set aside: PR 2 of 2] [T2] two marks\n- [set aside: PR 2 of 2] [T1] held for PR 1\n';
  // No split: no mark counts, and the line is read without its mark.
  assert.deepEqual(checkRows(text).map((r) => r.aside), [false, false, false, false, false]);
  assert.deepEqual(checkRows(text, null).map((r) => r.aside), [false, false, false, false, false]);
  assert.equal(checkRows(text)[2].text, '[T1] typed by hand');
  // The saved split: only C2 is held for PR 2.
  const split = readSplit(notes({ lines: LINES, split: SPLIT }));
  assert.deepEqual(checkRows(text, split).map((r) => r.aside), [false, true, false, false, false]);
  assert.equal(checkRows(text, split)[3].text, '[T2] two marks');
});

test('[family 23 r2] two marks on one ticket line are not sure: a normal line, without its marks', () => {
  const rows = readLines('T1. The total is saved.\nT2. [set aside: PR 2 of 2] [set aside: PR 2 of 2] The label is shown.\n');
  for (const split of [null, readSplit(notes({ lines: LINES, split: SPLIT }))]) {
    const bound = bindSetAside(rows, split);
    assert.equal(bound[1], 'T2: The label is shown.');
    assert.equal(droppedOf(bound[1]), null);
  }
});

test('[family 23 r2] check-ticket-lines: a doubled mark without split.json asks its test', () => {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo], { env, windowsHide: true });
  fs.writeFileSync(path.join(repo, 'a.test.mjs'), "// The total is saved.\ntest('total', () => {});\n");
  const dir = notes({ lines: 'T1. The total is saved.\nT2. [set aside: PR 2 of 2] [set aside: PR 2 of 2] The label is shown.\n' });
  const r = spawnSync(process.execPath, [path.join(scripts, 'check-ticket-lines.mjs'), '--lines', path.join(dir, 'lines.md'), '--repo', repo], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^TICKET LINES: 1 of 2 covered$/m, r.stdout);
  assert.match(r.stdout, /✗ L2 "T2: The label is shown\." — no test quotes it/, r.stdout);
});

test('[family 23 r2] series.json with an invalid entry is an error, never "not opened yet"', () => {
  for (const series of ['{"urls":{"2":"invalid"}}', '{"urls":{"x":"https://github.com/o/r/pull/2"}}', '{"urls":{"3":"https://github.com/o/r/pull/2"}}', '{"urls":[]}', '{}', '[]']) {
    const dir = notes({ lines: LINES, split: SPLIT, series });
    assert.throws(() => seriesBlock(dir), /series\.json holds/, series);
    const r = spawnSync(process.execPath, [path.join(scripts, 'series.mjs'), '--notes', dir], { encoding: 'utf8', env, windowsHide: true });
    assert.equal(r.status, 2, series + ': ' + r.stdout + r.stderr);
  }
  const ok = notes({ lines: LINES, split: SPLIT, series: '{"urls":{"2":"https://github.com/o/r/pull/2"}}' });
  assert.ok(seriesBlock(ok).includes('- PR 2 of 2: https://github.com/o/r/pull/2'));
  // A series.json that cannot be read (here a folder) is an error too; only a missing one is "nothing opened yet".
  const unreadable = notes({ lines: LINES, split: SPLIT });
  fs.mkdirSync(path.join(unreadable, 'series.json'));
  assert.throws(() => seriesBlock(unreadable), /series\.json could not be read/);
});

// 2026-12-16 (Codex review PR 113, family 23, round 2): a kept ticket-lines or check-lines result is tied to the split.json
// beside the files it read: a split saved, changed or deleted after the run means another key, so the check runs again.
test('[family 23 r2] the kept result of the ticket and check lines checks is tied to the split.json beside them', async () => {
  const { checkKey } = await import('../scripts/pre-review-cache.mjs');
  const dir = notes({ lines: LINES, split: SPLIT });
  fs.writeFileSync(path.join(dir, 'check.md'), '- [T1] the total is saved\n');
  const ident = { head: 'a'.repeat(40), tree: 'b'.repeat(40), base: 'c'.repeat(40), node: 'v0' };
  const key = (name) => checkKey({ name, cmd: process.execPath, args: [path.join(scripts, 'review-brief.mjs'), '--coverage', '--lines', path.join(dir, 'lines.md'), '--check', path.join(dir, 'check.md')], cwd: dir }, ident);
  const withSplit = key('check lines');
  assert.ok(withSplit);
  fs.writeFileSync(path.join(dir, 'split.json'), JSON.stringify({ ...SPLIT, current: 2 }));
  const changed = key('check lines');
  assert.notEqual(changed, withSplit, 'a changed split.json is another key');
  fs.rmSync(path.join(dir, 'split.json'));
  assert.notEqual(key('check lines'), changed, 'a deleted split.json is another key');
  assert.notEqual(key('check lines'), withSplit);
  // A split.json that cannot be read (here a folder) is never the key of "no split".
  fs.mkdirSync(path.join(dir, 'split.json'));
  assert.notEqual(key('check lines'), withSplit);
  assert.notEqual(key('check lines'), changed);
  const none = notes({ lines: LINES });
  fs.writeFileSync(path.join(none, 'check.md'), '- [T1] the total is saved\n');
  const keyIn = (d) => checkKey({ name: 'check lines', cmd: process.execPath, args: ['--lines', path.join(d, 'lines.md')], cwd: d }, ident);
  const plain = keyIn(none);
  fs.mkdirSync(path.join(none, 'split.json'));
  assert.notEqual(keyIn(none), plain, 'an unreadable split.json is not "no split"');
});

// 2026-12-16 (Codex recheck PR 113, family 23, round 2): the held check line, made plain. A mark anywhere after the first
// makes the line not sure (a normal line); a source the lines file no longer has holds nothing aside; a line whose sources
// belong to other PRs (none to the current one) is aside, the mark naming one of them.
test('[family 23 r2] a set-aside check line: no second mark anywhere, every source a live ticket line of another PR', () => {
  const three = { prs: 3, current: 1, lines: { T1: 1, T2: 2, T3: 3 } };
  const dir = notes({ lines: 'T1. The total is saved.\nT2. The label is shown.\nT3. The list is sorted.\n', split: three });
  const split = readSplit(dir);
  const rows = checkRows([
    '- [set aside: PR 2 of 3] [T2] [set aside: PR 1 of 3] two marks, one later',
    '- [set aside: PR 2 of 3] [T2,T3] the label and the order',
    '- [set aside: PR 2 of 3] [T1,T2] one source of this PR',
    '- [set aside: PR 2 of 3] [T3] the mark names a PR no source has',
  ].join('\n'), split);
  assert.deepEqual(rows.map((r) => r.aside), [false, true, false, false]);
  // T2 deleted from lines.md while split.json still maps it: no line is set aside by that entry. Round 3 (Codex fflow
  // split.mjs:81): such a map is refused by name (split.mjs readSplit), never read with the entry left out.
  const stale = notes({ lines: 'T1. The total is saved.\n', split: { prs: 2, current: 1, lines: { T1: 1, T2: 2 } } });
  fs.writeFileSync(path.join(stale, 'check.md'), '- [T1] the total is saved\n- [set aside: PR 2 of 2] [T2] a line the ticket no longer has\n');
  assert.throws(() => checkRowsOf(path.join(stale, 'check.md')), /split\.json maps T2, a line that is not in lines\.md/);
});

test('[family 23 r2] series.json giving one PR address to two PRs of the series is an error', () => {
  const dir = notes({ lines: LINES, split: SPLIT, series: '{"urls":{"1":"https://github.com/o/r/pull/2","2":"https://github.com/o/r/pull/2"}}' });
  assert.throws(() => seriesBlock(dir), /series\.json holds/);
});

// 2026-12-16 (Codex recheck PR 113, family 23, pre-review-cache.mjs:121, :122, :175): the kept passes and the before-proof
// id follow the split too. A notes path over 1,000 characters still keys its files and the split beside them; a pass made
// while split.json appeared or went away is kept under neither key; a split.json that is there, even empty or unreadable,
// is never the id of no split.
test('[family 23 r2] a notes path over 1,000 characters still keys its file and the split beside it', async () => {
  const { checkKey } = await import('../scripts/pre-review-cache.mjs');
  // Long enough to pass 1,000 characters, short enough for every system (macOS allows 1,024).
  let dir = fs.mkdtempSync(path.join(root, 'long-'));
  while (path.join(dir, 'lines.md').length <= 1000) dir = path.join(dir, 'n'.repeat(Math.min(100, Math.max(1, 1004 - path.join(dir, 'lines.md').length))));
  fs.mkdirSync(dir, { recursive: true });
  const lines = path.join(dir, 'lines.md');
  assert.ok(lines.length > 1000 && lines.length < 1020, String(lines.length));
  fs.writeFileSync(lines, LINES);
  const ident = { head: 'a'.repeat(40), tree: 'b'.repeat(40), base: 'c'.repeat(40), node: 'v0' };
  const key = () => checkKey({ name: 'ticket lines', cmd: process.execPath, args: ['--lines', lines], cwd: root }, ident);
  const before = key();
  fs.writeFileSync(path.join(dir, 'split.json'), JSON.stringify(SPLIT));
  assert.notEqual(key(), before, 'a split.json beside a long path is another key');
  fs.rmSync(path.join(dir, 'split.json'));
  fs.writeFileSync(lines, 'T1. The total is saved.\n');
  assert.notEqual(key(), before, 'a changed file at a long path is another key');
});

test('[family 23 r2] a pass made while split.json appeared beside the check\'s files is kept under neither key', () => {
  const dir = path.join(root, 'cache-run'), repo = path.join(dir, 'repo'), counts = path.join(dir, 'runs.txt');
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env, windowsHide: true });
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'sanad.ticketRequired', 'false');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('branch', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 2;\n');
  git('commit', '-qam', 'fix: two');
  // The project's own check: it counts its runs and saves split.json beside itself while it runs.
  const mech = path.join(dir, 'mech.cjs');
  fs.writeFileSync(mech, `const fs = require('fs'); fs.appendFileSync(${JSON.stringify(counts)}, 'x'); fs.writeFileSync(${JSON.stringify(path.join(dir, 'split.json'))}, ${JSON.stringify(JSON.stringify(SPLIT))}); console.log('MECHANICAL: 0 bugs');\n`);
  git('config', 'sanad.mechanical', mech);
  const runs = () => { try { return fs.readFileSync(counts, 'utf8').length; } catch { return 0; } };
  const run = () => spawnSync(process.execPath, [path.join(scripts, 'pre-review.mjs'), '--repo', repo, '--base', 'base'], { encoding: 'utf8', windowsHide: true, env: { ...env, SANAD_STATE_DIR: path.join(dir, 'state') } });
  run();
  assert.equal(runs(), 1);
  fs.rmSync(path.join(dir, 'split.json'));
  const second = run();
  assert.equal(runs(), 2, `the first pass was made while split.json appeared: not kept under the key without it\n${second.stdout}`);
  // split.json stays from here on: the key does not move during the run, so the pass is kept and read.
  run();
  const fourth = run();
  assert.equal(runs(), 3, fourth.stdout);
  assert.match(fourth.stdout, /✓ mechanical \(same code: passed at/, fourth.stdout);
});

test('[family 23 r2] the before-proof id: a split.json that is there, even empty or unreadable, is never the id of no split', async () => {
  const { notesInputs, BEFORE_PROOF_FILES } = await import('../scripts/pre-review-cache.mjs');
  assert.ok(BEFORE_PROOF_FILES.includes('split.json'));
  const dir = notes({ lines: LINES });
  const id = () => notesInputs(BEFORE_PROOF_FILES.map((n) => path.join(dir, n)));
  const none = id();
  fs.writeFileSync(path.join(dir, 'split.json'), '');
  const empty = id();
  assert.notEqual(empty, none, 'an empty split.json');
  fs.rmSync(path.join(dir, 'split.json'));
  assert.equal(id(), none);
  fs.mkdirSync(path.join(dir, 'split.json'));
  assert.notEqual(id(), none, 'a split.json that cannot be read');
});

// 2026-12-16 (Codex recheck PR 113, family 23, round 2): the review brief reads the check lines with the split of its notes
// folder as check-ticket-lines.mjs keeps it (splitOf): a split entry for a ticket line lines.md no longer has sets nothing
// aside, so a check line naming that line is a normal line and the brief refuses it.
test('[family 23 r2] the review brief: a split entry for a deleted ticket line sets no check line aside', () => {
  const repo = path.join(root, 'brief-repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env, windowsHide: true });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const total = 1;\n');
  git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'feature');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const total = 2;\n');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'task');
  const dir = notes({ lines: 'T1. The total is saved.\n', split: SPLIT });
  fs.writeFileSync(path.join(dir, 'ticket.md'), 'The total is saved.\n');
  fs.writeFileSync(path.join(dir, 'check.md'), '- [T1] the total is saved\n- [set aside: PR 2 of 2] [T2] a line the ticket no longer has\n');
  fs.writeFileSync(path.join(dir, 'none.md'), '');
  const r = spawnSync(process.execPath, [path.join(scripts, 'review-brief.mjs'), '--notes', dir, '--repo', repo, '--base', 'main', '--outside', path.join(dir, 'none.md'), '--engine', 'claude'],
    { encoding: 'utf8', windowsHide: true, env: { ...env, SANAD_STATE_DIR: path.join(root, 'brief-state') } });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  // Round 4 (Codex fflow split.mjs:81): the split itself is now refused first, by name, for its entry for T2.
  assert.match(r.stderr, /split\.json maps T2, a line that is not in lines\.md \(it has T1\.\.T1\)/, r.stdout + r.stderr);
});
