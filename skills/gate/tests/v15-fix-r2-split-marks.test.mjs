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
  // T2 deleted from lines.md while split.json still maps it: no line is set aside by that entry.
  const stale = notes({ lines: 'T1. The total is saved.\n', split: { prs: 2, current: 1, lines: { T1: 1, T2: 2 } } });
  fs.writeFileSync(path.join(stale, 'check.md'), '- [T1] the total is saved\n- [set aside: PR 2 of 2] [T2] a line the ticket no longer has\n');
  assert.deepEqual(checkRowsOf(path.join(stale, 'check.md')).map((r) => r.aside), [false, false]);
});

test('[family 23 r2] series.json giving one PR address to two PRs of the series is an error', () => {
  const dir = notes({ lines: LINES, split: SPLIT, series: '{"urls":{"1":"https://github.com/o/r/pull/2","2":"https://github.com/o/r/pull/2"}}' });
  assert.throws(() => seriesBlock(dir), /series\.json holds/);
});
