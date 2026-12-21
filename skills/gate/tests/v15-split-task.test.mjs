// 2026-12-15 (owner, 1.5.0 item 8): "'This task has N PRs, PR k is the current one' becomes a saved fact. Checks,
// ticket-line mapping, places and reviews work on the current PR only. The tool sets aside the lines of later PRs and
// restores them."
// split.mjs saves <notes>/split.json and marks the lines of other PRs in place (lines.md and check.md), each keeping its
// number; check-ticket-lines.mjs asks no test for them and names them; review-brief.mjs carries one SPLIT block. Temp
// folders only (a temp SANAD_STATE_DIR); split.mjs runs as a child process.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as ctl from '../scripts/check-ticket-lines.mjs';
import * as linesTool from '../scripts/lines.mjs';
import * as siblings from '../scripts/siblings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SPLIT = path.join(here, '..', 'scripts', 'split.mjs');
const BRIEF = path.join(here, '..', 'scripts', 'review-brief.mjs');
const PLACES = path.join(here, '..', 'scripts', 'places.mjs');
const CHECK_LINES = path.join(here, '..', 'scripts', 'check-ticket-lines.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-split-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, SANAD_STATE_DIR: `${root}/state`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig` };
for (const k of Object.keys(env)) if (/^SANAD_(?!STATE_DIR)|^NODE_TEST_CONTEXT$/.test(k)) delete env[k];
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n');
// The review brief reads its role models from a codex home: an empty one, and a stub `codex` (never run) on PATH.
env.SANAD_CODEX_HOME = fs.realpathSync(fs.mkdtempSync(path.join(root, 'codex-home-')));
{
  const bin = fs.mkdtempSync(path.join(root, 'codex-bin-'));
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 0\r\n');
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = bin + path.delimiter + (env[key] || '');
}

const LINES = [
  '# Lines (the ticket, verbatim, 2026-12-15)',
  '',
  'T1. An order with no due date shows "No date".',
  'T2. [dropped by the user: "not in this task"] The old banner stays.',
  'T3. The order list is sorted by the due date.',
  'T4. The export holds the due date column.',
  '',
].join('\n');
const CHECK = [
  '# Check lines',
  '',
  '- [T1] the row of an order with no due date reads No date',
  '- [T3] the list shows the earliest due date first',
  '- [T4] [design] the export has a due date column',
  '- [change] no other screen changes',
  '',
].join('\n');

let n = 0;
function notesDir() {
  const dir = `${root}/notes-${++n}`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${dir}/lines.md`, LINES);
  fs.writeFileSync(`${dir}/check.md`, CHECK);
  return dir;
}
const split = (...a) => spawnSync(process.execPath, [SPLIT, ...a], { encoding: 'utf8', env, windowsHide: true });
const json = (dir) => JSON.parse(fs.readFileSync(`${dir}/split.json`, 'utf8'));
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

test('[1.5.0 8] split saves "this task has N PRs, PR k is the current one" and sets aside the lines of later PRs in place', () => {
  const dir = notesDir();
  const r = split('--notes', dir, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T3,T4');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^SPLIT: this task has 2 PRs, PR 1 is the current one$/m);
  assert.match(r.stdout, /^ {2}SET ASIDE: T3 \(PR 2\), T4 \(PR 2\)$/m);
  const saved = json(dir);
  assert.equal(saved.prs, 2);
  assert.equal(saved.current, 1);
  assert.deepEqual(saved.lines, { T1: 1, T3: 2, T4: 2 });
  assert.deepEqual(Object.keys(saved.starts), ['1'], 'the start of PR 1 is saved, in the shape the timer reads');
  assert.match(saved.starts['1'], ISO);
  assert.match(saved.at, ISO);
  const lines = fs.readFileSync(`${dir}/lines.md`, 'utf8').split('\n');
  assert.equal(lines[2], 'T1. An order with no due date shows "No date".', 'the current PR\'s line is as it was');
  assert.equal(lines[3], 'T2. [dropped by the user: "not in this task"] The old banner stays.', 'a dropped line is not touched');
  assert.equal(lines[4], 'T3. [set aside: PR 2 of 2] The order list is sorted by the due date.', 'T3 keeps its number');
  assert.equal(lines[5], 'T4. [set aside: PR 2 of 2] The export holds the due date column.');
  const check = fs.readFileSync(`${dir}/check.md`, 'utf8').split('\n');
  assert.equal(check[2], '- [T1] the row of an order with no due date reads No date');
  assert.equal(check[3], '- [set aside: PR 2 of 2] [T3] the list shows the earliest due date first');
  assert.equal(check[4], '- [set aside: PR 2 of 2] [T4] [design] the export has a due date column');
  assert.equal(check[5], '- [change] no other screen changes', 'a check line with no ticket line holds for every PR');
});

test('[1.5.0 8] check-ticket-lines asks no test for a set-aside line and names it as set aside for its PR, never as dropped', () => {
  const dir = notesDir();
  const r = split('--notes', dir, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T3,T4');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const linesText = fs.readFileSync(`${dir}/lines.md`, 'utf8');
  const lines = ctl.readLines(linesText);
  assert.deepEqual(ctl.droppedOf(lines[2]), { words: '', text: 'The order list is sorted by the due date.', setAside: { pr: 2, prs: 2 } });
  const repo = `${root}/repo-${n}`;
  fs.mkdirSync(`${repo}/tests`, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env });
  fs.writeFileSync(`${repo}/tests/due.test.mjs`, "import test from 'node:test';\n// An order with no due date shows \"No date\".\ntest('no date', () => {});\n");
  const out = ctl.report(lines, ctl.testFiles(repo));
  assert.equal(out.missing, 0, out.text);
  assert.match(out.text, /^TICKET LINES: 1 of 1 covered · 1 dropped by the user · 2 set aside for other PRs \(split task\)$/m);
  assert.match(out.text, /^ {2}– T3 set aside for PR 2 of 2 \(split task\)$/m);
  assert.match(out.text, /^ {2}– T4 set aside for PR 2 of 2 \(split task\)$/m);
  assert.doesNotMatch(out.text, /T3 dropped by the user/);
  assert.deepEqual(out.dropped, [2]);
  assert.deepEqual(out.setAside, [3, 4]);
  const cli = spawnSync(process.execPath, [CHECK_LINES, '--lines', `${dir}/lines.md`, '--repo', repo], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  // The check lines of other PRs are no check lines of this PR; a seeded check file and the second look leave them out.
  // 2026-12-16 (Codex review PR 113, family 25): check line numbers never change: a set-aside line keeps its place and its C
  // number, marked aside (checkRows), and every tool skips it by that mark.
  const rows = ctl.checkRowsOf(`${dir}/check.md`);
  assert.deepEqual(rows.filter((r) => !r.aside).map((r) => r.text), ['[T1] the row of an order with no due date reads No date', '[change] no other screen changes']);
  assert.deepEqual(rows.map((r) => [r.n, r.aside]), [[1, false], [2, true], [3, true], [4, false]], 'the set-aside lines keep their places; C4 stays C4');
  assert.deepEqual(linesTool.seedCheck(linesText).numbers, [1]);
  assert.deepEqual(siblings.ticketRows(linesText).filter((t) => t.setAside).map((t) => t.n), [3, 4]);
  // A lines file whose every line is set aside or dropped is a PR with nothing to prove: refused.
  // 2026-12-16 (Codex review PR 113, family 23, F30): a set-aside mark counts only when the saved split beside the lines file
  // maps that very line to that other PR; so this one sits in a notes folder whose split.json puts T1 on PR 2 of 2.
  const aside = `${dir}/all-aside`;
  fs.mkdirSync(aside, { recursive: true });
  fs.writeFileSync(`${aside}/lines.md`, 'T1. [set aside: PR 2 of 2] one line here\nT2. [dropped by the user: "no"] two line here\n');
  fs.writeFileSync(`${aside}/split.json`, JSON.stringify({ prs: 2, current: 1, lines: { T1: 2 }, starts: {}, at: '2026-12-16T10:00:00.000Z' }) + '\n');
  const none = spawnSync(process.execPath, [CHECK_LINES, '--lines', `${aside}/lines.md`, '--repo', repo], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(none.status, 2, none.stdout + none.stderr);
  // Round 2 (family 23): a split that gives PR 1 no line is refused by the split reader itself, naming split.json.
  assert.match(none.stderr, /split\.json gives no ticket line to PR 1/);
  // The same mark where the saved split puts T1 on the current PR (this notes folder: T1 on PR 1): no set-aside, the line
  // is live and asks its test.
  fs.writeFileSync(`${dir}/all-aside.md`, 'T1. [set aside: PR 2 of 2] one line here\nT2. [dropped by the user: "no"] two line here\n');
  const live = spawnSync(process.execPath, [CHECK_LINES, '--lines', `${dir}/all-aside.md`, '--repo', repo], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(live.status, 1, live.stdout + live.stderr);
  assert.match(live.stdout, /^ {2}✗ L1 "T1: one line here" — no test quotes it/m, live.stdout);
});

test('[1.5.0 8] restore brings the set-aside lines back with the same numbers', () => {
  const dir = notesDir();
  assert.equal(split('--notes', dir, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T3,T4').status, 0);
  assert.notEqual(fs.readFileSync(`${dir}/lines.md`, 'utf8'), LINES);
  const r = split('--notes', dir, '--restore');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(`${dir}/lines.md`, 'utf8'), LINES, 'every line back, every number the same');
  assert.equal(fs.readFileSync(`${dir}/check.md`, 'utf8'), CHECK);
  const saved = json(dir);
  assert.equal(saved.restored, true);   // round 2 (family 23): `restored` is a boolean; the time is restoredAt
  assert.match(saved.restoredAt, ISO);
  assert.deepEqual(saved.lines, { T1: 1, T3: 2, T4: 2 }, 'the map stays');
  assert.match(saved.starts['1'], ISO, 'the starts stay for the timer');
  assert.deepEqual(ctl.readLines(LINES).map((l, i) => ctl.droppedOf(l) ? i + 1 : 0).filter(Boolean), [2], 'only the user\'s drop is left');
});

test('[1.5.0 8] moving to PR 2 sets aside the lines of PR 1 and records the start of PR 2', () => {
  const dir = notesDir();
  assert.equal(split('--notes', dir, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T3,T4').status, 0);
  const first = json(dir).starts['1'];
  const r = split('--notes', dir, '--current', '2');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^SPLIT: this task has 2 PRs, PR 2 is the current one$/m);
  assert.match(r.stdout, /^ {2}SET ASIDE: T1 \(PR 1\)$/m);
  const saved = json(dir);
  assert.equal(saved.current, 2);
  assert.equal(saved.starts['1'], first, 'the start of PR 1 is kept');
  assert.match(saved.starts['2'], ISO);
  assert.ok(Date.parse(saved.starts['2']) >= Date.parse(first));
  const lines = fs.readFileSync(`${dir}/lines.md`, 'utf8').split('\n');
  assert.equal(lines[2], 'T1. [set aside: PR 1 of 2] An order with no due date shows "No date".');
  assert.equal(lines[4], 'T3. The order list is sorted by the due date.');
  assert.equal(lines[5], 'T4. The export holds the due date column.');
  const check = fs.readFileSync(`${dir}/check.md`, 'utf8').split('\n');
  assert.equal(check[2], '- [set aside: PR 1 of 2] [T1] the row of an order with no due date reads No date');
  assert.equal(check[3], '- [T3] the list shows the earliest due date first');
  // Back to PR 1: its start is not written again.
  assert.equal(split('--notes', dir, '--current', '1').status, 0);
  assert.equal(json(dir).starts['1'], first);
});

test('[1.5.0 8] a bad map is refused, names the lines, and writes nothing', () => {
  const cases = [
    [['--prs', '2', '--current', '1', '--lines', '1=T1;2=T3'], /missing from the map: T4/],
    [['--prs', '2', '--current', '1', '--lines', '1=T1,T3;2=T3,T4'], /in the map twice: T3/],
    [['--prs', '2', '--current', '1', '--lines', '1=T1,T9;2=T3,T4'], /not in lines\.md: T9 \(it has T1\.\.T4\)/],
    // 2026-12-21 (PR 118): the reason names both kinds of a line that is out (1.6.4 item 5 added "left out on its own").
    [['--prs', '2', '--current', '1', '--lines', '1=T1,T2;2=T3,T4'], /dropped by the user, or left out on its own: T2/],
    [['--prs', '3', '--current', '1', '--lines', '1=T1;2=T3,T4'], /no ticket line in PR 3/],
    [['--prs', '2', '--current', '3', '--lines', '1=T1;2=T3,T4'], /--current: PR 3 is not one of PR 1\.\.2/],
    [['--prs', '2', '--current', '1', '--lines', 'T1 and T3 first'], /is not "<PR>=T<n>,T<m>"/],
    [['--current', '1'], /no split\.json in .* yet: give the map the first time/],
  ];
  for (const [args, why] of cases) {
    const dir = notesDir();
    const r = split('--notes', dir, ...args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, why, args.join(' '));
    assert.equal(fs.existsSync(`${dir}/split.json`), false, 'no split saved');
    assert.equal(fs.readFileSync(`${dir}/lines.md`, 'utf8'), LINES, 'lines.md unchanged');
    assert.equal(fs.readFileSync(`${dir}/check.md`, 'utf8'), CHECK, 'check.md unchanged');
  }
});

test('[1.5.0 8] the review brief carries the SPLIT block on a split task, and no block on a task that is one PR', () => {
  const repo = `${root}/brief-repo`;
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  fs.mkdirSync(`${repo}/src`, { recursive: true });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(`${repo}/src/due.mjs`, 'export function dueLabel(d) { return d ? `Due ${d}` : ""; }\n');
  git('add', '-A'); git('commit', '-qm', 'base'); git('switch', '-qc', 'fix/due');
  fs.writeFileSync(`${repo}/src/due.mjs`, 'export function dueLabel(d) { return d ? `Due ${d}` : "No date"; }\n');
  const brief = (splitIt) => {
    const dir = notesDir();
    fs.writeFileSync(`${dir}/ticket.md`, 'An order with no due date shows "No date". The order list is sorted by the due date. The export holds the due date column.\n');
    if (splitIt) assert.equal(split('--notes', dir, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T3,T4').status, 0);
    else fs.writeFileSync(`${dir}/check.md`, CHECK.replace('- [T3]', '- [T3, T4]'));
    const made = spawnSync(process.execPath, [PLACES, '--repo', repo, '--names', 'dueLabel', '--out', `${dir}/places.md`], { encoding: 'utf8', env, windowsHide: true });
    assert.equal(made.status, 0, made.stdout + made.stderr);
    fs.writeFileSync(`${dir}/places.md`, fs.readFileSync(`${dir}/places.md`, 'utf8').replace(/→ $/gm, '→ C1'));
    fs.writeFileSync(`${dir}/none.md`, '');
    const r = spawnSync(process.execPath, [BRIEF, '--out', `${dir}/brief.md`, '--ticket', `${dir}/ticket.md`, '--lines', `${dir}/lines.md`, '--check', `${dir}/check.md`, '--repo', repo, '--base', 'main', '--outside', `${dir}/none.md`, '--places', `${dir}/places.md`], { encoding: 'utf8', env, windowsHide: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return [fs.readFileSync(`${dir}/brief.md`, 'utf8'), fs.readFileSync(`${dir}/brief-fresh.md`, 'utf8')];
  };
  const SPLIT_LINE = 'SPLIT: this task has 2 PRs; this is PR 1. Review only these ticket lines: T1; lines of other PRs are set aside, not findings.';
  for (const text of brief(true)) assert.ok(text.split('\n').includes(SPLIT_LINE), text);
  for (const text of brief(false)) assert.doesNotMatch(text, /^SPLIT: /m);
});

test('[1.5.0 8] the re-check brief of a split task carries the SPLIT block too, and both re-check paths pass it', async () => {
  const { buildRecheckBrief } = await import('../scripts/review-brief.mjs');
  const { splitBriefLines } = await import('../scripts/split.mjs');
  const dir = notesDir();
  assert.equal(split('--notes', dir, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T3,T4').status, 0);
  const base = { repo: '/r', branch: 'fix/due', from: 'a'.repeat(40), to: 'b'.repeat(40), round: 2, files: [{ name: 'src/due.mjs', lines: 1 }] };
  const SPLIT_LINE = 'SPLIT: this task has 2 PRs; this is PR 1. Review only these ticket lines: T1; lines of other PRs are set aside, not findings.';
  assert.ok(buildRecheckBrief({ ...base, split: splitBriefLines(dir) }).split('\n').includes(SPLIT_LINE));
  assert.doesNotMatch(buildRecheckBrief(base), /^SPLIT: /m);
  const src = fs.readFileSync(BRIEF, 'utf8');
  assert.equal((src.match(/buildRecheckBrief\(\{[^\n]*split: await splitLinesFor\(notesDir, splitPr\)/g) || []).length, 2, 'the short check and the full re-check both pass the split block');
});

test('[1.5.0 8] the places advice the split tool prints is a none: reason the places check accepts', async () => {
  const { DEFER } = await import('../scripts/places.mjs');
  const r = split('--notes', notesDir(), '--prs', '2', '--current', '1', '--lines', '1=T1;2=T3,T4');
  assert.equal(r.status, 0, r.stderr);
  const advice = /"(none: [^"]+)"/.exec(r.stdout);
  assert.ok(advice, r.stdout);
  assert.ok(!DEFER.test(advice[1]), advice[1]);
});
