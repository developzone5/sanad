import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 25, round 2): the rule made narrower. A check line the saved split holds for
// another PR (check-ticket-lines.mjs checkRows with the split) never closes a place, explicitly (--close, --check) or by
// itself (a changed test titled with its [C<n>] tag), and the review brief asks no test tag for it. The check file is the
// one given (--check-lines), else check.md beside the places list. Temp folders and repositories only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildBrief, coverageProblems } from '../scripts/review-brief.mjs';
import { checkLines, checkRows } from '../scripts/check-ticket-lines.mjs';
import { readSplit } from '../scripts/split.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-aside-places-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(path.join(root, 'empty.gitconfig'), '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
const slash = (p) => p.replace(/\\/g, '/');
let k = 0;
// A notes folder of PR 1 of 2: T2 and its check line C2 belong to PR 2.
function notes(repo, placeRows) {
  const dir = path.join(root, `notes-${++k}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'lines.md'), 'T1. The total is saved.\nT2. [set aside: PR 2 of 2] The label is shown.\n');
  fs.writeFileSync(path.join(dir, 'split.json'), JSON.stringify({ prs: 2, current: 1, lines: { T1: 1, T2: 2 } }));
  fs.writeFileSync(path.join(dir, 'check.md'), '- [T1] the total is saved\n- [set aside: PR 2 of 2] [T2] the label is shown\n');
  fs.writeFileSync(path.join(dir, 'places.md'), ['# Places', '', `Repo: ${slash(repo)}`, 'Names: dueLabel', '',
    ...placeRows.map(([n, file, outcome]) => `P${n} · dueLabel · ${file} · (file) · lines 1 → ${outcome}`), ''].join('\n'));
  return dir;
}
const places = (...args) => spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), ...args], { encoding: 'utf8', env, windowsHide: true });

test('[family 25 r2] --close refuses a set-aside check line as the outcome, with or without --check-lines', () => {
  const repo = path.join(root, 'plain');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'a.mjs'), 'export const dueLabel = 1;\n');
  for (const extra of [['--check-lines', 'CHECK'], []]) {
    const dir = notes(repo, [[1, 'src/a.mjs', '']]);
    const before = fs.readFileSync(path.join(dir, 'places.md'), 'utf8');
    const r = places('--close', path.join(dir, 'places.md'), '--set', 'P1=C2', ...extra.map((a) => (a === 'CHECK' ? path.join(dir, 'check.md') : a)));
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /C2 is set aside for another PR of this split task/, r.stderr);
    assert.equal(fs.readFileSync(path.join(dir, 'places.md'), 'utf8'), before, 'nothing written');
    // A check line of this PR still closes it.
    const ok = places('--close', path.join(dir, 'places.md'), '--set', 'P1=C1', ...extra.map((a) => (a === 'CHECK' ? path.join(dir, 'check.md') : a)));
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  }
});

test('[family 25 r2] a changed test titled with a set-aside tag closes no place by itself; a tag of this PR does', () => {
  const repo = path.join(root, 'auto');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env, windowsHide: true });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'src', 'a.mjs'), 'export const dueLabel = 1;\n');
  git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  fs.writeFileSync(path.join(repo, 'src', 'a.mjs'), 'export const dueLabel = 2;\n');
  const write = (tag) => fs.writeFileSync(path.join(repo, 'src', 'a.test.mjs'), `import { dueLabel } from './a.mjs';\ntest('[${tag}] the label', () => dueLabel);\n`);
  write('C2');
  const dir = notes(repo, [[1, 'src/a.mjs', '']]);
  const r = places('--check', path.join(dir, 'places.md'), '--base', 'main');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^OPEN: P1 · dueLabel · src\/a\.mjs/m, r.stdout);
  write('C1');
  const ok = places('--check', path.join(dir, 'places.md'), '--base', 'main');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /closed by the tool/, ok.stdout);
  // Round 2 recheck: a test file with a set-aside [C2] test beside a [C1] test closes nothing by itself: the file's load of
  // a.mjs may be the other PR's test's alone.
  fs.writeFileSync(path.join(repo, 'src', 'a.test.mjs'), "import { dueLabel } from './a.mjs';\ntest('[C1] the total', () => 1);\ntest('[C2] the label', () => dueLabel);\n");
  const both = notes(repo, [[1, 'src/a.mjs', '']]);
  const mixed = places('--check', path.join(both, 'places.md'), '--base', 'main');
  assert.equal(mixed.status, 1, mixed.stdout + mixed.stderr);
  assert.match(mixed.stdout, /^OPEN: P1 · dueLabel · src\/a\.mjs/m, mixed.stdout);
});

test('[family 25 r2] --refresh alone counts a place closed only by a set-aside line as open', () => {
  const repo = path.join(root, 'refresh');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'src', 'a.mjs'), 'export const dueLabel = 1;\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, env, windowsHide: true });
  execFileSync('git', ['add', '-A'], { cwd: repo, env, windowsHide: true });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base'], { cwd: repo, env, windowsHide: true });
  const dir = notes(repo, [[1, 'src/a.mjs', 'C2']]);
  const r = places('--refresh', path.join(dir, 'places.md'), '--repo', repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^PLACES: .*1 open/m, r.stdout);
});

test('[family 25 r2] the review brief asks no test tag for a set-aside check line and lists it apart', () => {
  const dir = notes(root, []);
  const checkText = fs.readFileSync(path.join(dir, 'check.md'), 'utf8');
  const aside = new Set(checkRows(checkText, readSplit(dir)).filter((r) => r.aside).map((r) => r.n));
  assert.deepEqual([...aside], [2]);
  const brief = buildBrief({ repo: root, branch: 'b', base: 'main', mergeBase: '0'.repeat(40), ticket: 'ticket', ticketLines: ['T1: The total is saved.', 'T2: The label is shown.'],
    checks: checkLines(checkText), aside, outside: { touched: [], other: [], decided: [], decisions: [] }, facts: {}, size: 'small', changed: [], dropped: [{ n: 2, text: 'T2: The label is shown.' }] });
  const tagged = brief.split('## Check')[1].split('\n## ')[0];
  assert.match(tagged, /^- C1\. \[T1\] the total is saved$/m);
  assert.doesNotMatch(tagged, /^- C2\./m, tagged);
  assert.match(brief, /^- C2 set aside for another PR \(split task\): no test and no \[C2\] tag in this PR$/m, brief);
  // The coverage check skips the held line only.
  assert.deepEqual(coverageProblems(['T1: a', 'T2: b'], checkLines(checkText), [2], aside), []);
  assert.deepEqual(coverageProblems(['T1: a', 'T2: b'], checkRows(checkText).map((r) => r.text), [], new Set()), [], 'not held: a normal line that covers T2');
});

// 2026-12-16 (Codex review PR 113, family 25, round 2): plan-places and the second look read the check lines with the saved
// split of their notes folder, as every other tool does.
test('[family 25 r2] plan-places and the second look read the check lines with the saved split', async () => {
  const { planFacts } = await import('../scripts/plan-places.mjs');
  const siblings = await import('../scripts/siblings.mjs');
  const dir = notes(root, [[1, 'src/a.mjs', 'C1'], [2, 'src/b.mjs', 'C2']]);
  assert.equal(planFacts(dir).closed, false, 'P2 names only C2, held for PR 2: the plan stays open');
  const checkText = fs.readFileSync(path.join(dir, 'check.md'), 'utf8');
  const lines = fs.readFileSync(path.join(dir, 'lines.md'), 'utf8');
  assert.deepEqual(siblings.sourcesOf(lines, checkText, dir).checkAside, [2]);
  assert.deepEqual(siblings.lateCheckLines({ checkHashes: [] }, checkText, readSplit(dir)).map((c) => c.n), [1]);
});
