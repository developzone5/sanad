import './safe-env.mjs';
// 2026-12-17 (Codex review PR 113, round 4, records): a record a tool writes takes every split fact from ONE read of the
// split. A PR switch while the tool runs never gives a record one PR's pin and another PR's number or size. A raised
// --size on a split task is saved in the PR's own record (main saved it in size.txt). A series block that lists one PR
// twice is no whole series. A refused close run removes the old closed-by mark first, whatever the refusal.
// Temp folders only; GitHub is a script of this test's own (SANAD_GH); no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveSize, savedSize, reviewSeats } from '../scripts/review-brief.mjs';
import { taskSize } from '../scripts/siblings.mjs';
import { readPins } from '../scripts/notes-dir.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r4-records-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const SPLIT = (current) => JSON.stringify({ prs: 2, current, lines: { T1: 1, T2: 2 } });
let k = 0;
function notes(current, files = {}) {
  const dir = path.join(root, `notes-${++k}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'lines.md'), 'T1. One line.\nT2. Another line.\n');
  if (current) fs.writeFileSync(path.join(dir, 'split.json'), SPLIT(current));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}
const rec = (saved, pr) => JSON.stringify({ tool: saved, saved, pr, risk: [] });
// A preload for a child process: every read of split.json after the first says PR 2 is current (the owner moved the task
// to PR 2 while the tool ran).
const preload = path.join(root, 'switch-after-first-read.mjs');
fs.writeFileSync(preload, [
  "import fs from 'node:fs';",
  'const real = fs.readFileSync; let reads = 0;',
  'fs.readFileSync = function (p, ...rest) {',
  '  const out = real.call(this, p, ...rest);',
  '  if (!/split\\.json$/.test(String(p)) || ++reads === 1) return out;',
  '  const s = JSON.parse(String(out)); s.current = 2;',
  '  return typeof out === "string" ? JSON.stringify(s) : Buffer.from(JSON.stringify(s));',
  '};', ''].join('\n'));

// Finding 1 (note-check.mjs redRun): the red run's record takes the pin and the PR from one read of the split.
test('[r4 records 1] a red run records the PR its pin was read under, when the PR switches while it runs', () => {
  const repo = path.join(root, 'red-repo'), dir = notes(1), state = path.join(root, 'red-state');
  fs.mkdirSync(repo); fs.mkdirSync(state);
  const env = { ...process.env, SANAD_STATE_DIR: state };
  delete env.CLAUDE_CODE_SESSION_ID;
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older test', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    'if (require("./app.cjs") !== 2) { console.log(" FAIL  app.test.cjs > app > keeps the total\\nAssertionError: expected 1 to be 2"); process.exit(1); }',
    'process.exit(0);', ''].join('\n'));
  git('add', '-A'); git('commit', '-qm', 'reviewed');
  const pin = git('rev-parse', 'HEAD'), tree = git('rev-parse', 'HEAD^{tree}');
  fs.writeFileSync(path.join(repo, 'app.test.cjs'), "describe('app', () => {\n  it('older test', () => {});\n  it('keeps the total', () => {});\n});\n");
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({ version: 1, repo, top: repo.toLowerCase().replace(/\\/g, '/'), sides: [{ name: 'node', cwd: repo, testCommand: [process.execPath, 'check.cjs'], server: false, fixFiles: [] }], base: pin, branch: 'main' }));
  fs.writeFileSync(path.join(dir, 'review-pin.json'), JSON.stringify({ version: 1, pins: [{ kind: 'full', commit: pin, tree, mergeBase: pin, seats: ['fresh eyes'], frozen: '', at: new Date().toISOString(), round: 1, pr: 1 }] }));
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, path.join(scripts, 'note-check.mjs'), '--red', 'N1', '--test', 'keeps the total', '--notes', dir], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const runs = JSON.parse(fs.readFileSync(path.join(dir, 'note-red.json'), 'utf8')).runs;
  assert.deepEqual(runs.map((x) => [x.pin, x.pr]), [[pin, 1]], 'the PR of the pin the run proved, never the PR switched to later');
  assert.match(runs[0].log, /note-red-N1-pr1\.log$/);
});

// Finding 2 (review-brief.mjs): the size is the size of the PR the pin is stamped with.
test('[r4 records 2] resolveSize and savedSize take the PR they are given, not a later read of the split', () => {
  const dir = notes(2, { 'size-pr1.json': rec('big', 1), 'size-pr2.json': rec('small', 2) });
  assert.equal(resolveSize(dir, undefined, 1), 'big', 'PR 1\'s own record');
  assert.equal(savedSize(dir, 1), 'big');
  assert.equal(resolveSize(dir), 'small', 'no PR given: the split read now (PR 2)');
});

test('[r4 records 2] a review pin of PR 1 is sized by PR 1\'s record when the task moves to PR 2 during the brief', () => {
  const repo = path.join(root, 'pin-repo'), state = path.join(root, 'pin-state');
  // 2026-12-19 (1.6.3 item 3): the size check measures the finished change again before the first pin and may lower a size
  // it set itself; a size raised by a fact it cannot see stays. PR 1's big is such a size here, so the pin keeps it.
  const dir = notes(1, { 'size-pr1.json': JSON.stringify({ tool: 'small', saved: 'big', pr: 1, risk: [], up: { to: 'big', fact: 'PR 1 changes the export that every report reads' } }), 'size-pr2.json': rec('small', 2) });
  const bin = path.join(root, 'pin-bin'), PATH_KEY = Object.keys(process.env).find((x) => x.toUpperCase() === 'PATH') || 'PATH';
  fs.mkdirSync(repo); fs.mkdirSync(state); fs.mkdirSync(bin);
  // A stub codex on PATH, never run: no real model lookup.
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 0\r\n');
  fs.writeFileSync(path.join(dir, 'lines.md'), 'T1. One line.\nT2. [set aside: PR 2 of 2] Another line.\n');
  const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_CODEX_HOME: state, HOME: state, USERPROFILE: state, [PATH_KEY]: bin + path.delimiter + (process.env[PATH_KEY] || '') };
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
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, path.join(scripts, 'review-brief.mjs'), '--notes', dir, '--repo', repo, '--base', 'main', '--outside', path.join(dir, 'none.md'), '--engine', 'claude', '--pin'], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(readPins(dir).map((p) => [p.pr, p.seats]), [[1, reviewSeats('big', 'claude')]], 'PR 1\'s pin with PR 1\'s size (big), never PR 2\'s small');
  // Round 4 recheck: the brief's SPLIT block names the PR of the pin, never the PR switched to.
  assert.match(fs.readFileSync(path.join(dir, 'brief.md'), 'utf8'), /^SPLIT: this task has 2 PRs; this is PR 1\. Review only these ticket lines: T1;/m);
  // The re-check of a fix: its brief names PR 1 too.
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const valueOfA = 3;\n');
  git('commit', '-qam', 'fix');
  const again = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, path.join(scripts, 'review-brief.mjs'), '--notes', dir, '--repo', repo, '--base', 'main', '--outside', path.join(dir, 'none.md'), '--engine', 'claude', '--recheck'], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(again.status, 0, again.stdout + again.stderr);
  const recheck = fs.readdirSync(dir).find((f) => /^brief-(?:recheck|short)-2\.md$/.test(f));
  assert.ok(recheck, fs.readdirSync(dir).join(', '));
  assert.match(fs.readFileSync(path.join(dir, recheck), 'utf8'), /^SPLIT: this task has 2 PRs; this is PR 1\. /m);
});

// Finding 3 (review-brief.mjs resolveSize): a raised --size on a split task is saved in the PR's own record.
test('[r4 records 3] a --size raised on a split task is saved in size-pr<k>.json, so the next printed command keeps it', () => {
  const dir = notes(1, { 'size-pr1.json': rec('small', 1) });
  assert.equal(resolveSize(dir, 'big'), 'big');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'size-pr1.json'), 'utf8'));
  assert.equal(saved.saved, 'big', 'the raise is saved');
  assert.deepEqual([saved.pr, saved.tool], [1, 'small'], 'the rest of the record is kept');
  // The next run passes the record's size (steps.mjs --size): the round stays Big.
  assert.equal(resolveSize(dir, 'small'), 'big');
  assert.deepEqual([savedSize(dir), taskSize(dir)], ['big', 'big']);
  assert.equal(fs.existsSync(path.join(dir, 'size.txt')), false, 'size.txt, shared by every PR, is not written');
  // A --size that does not raise writes nothing; no record of the PR: Big, nothing written.
  const same = notes(1, { 'size-pr1.json': rec('medium', 1) });
  const before = fs.readFileSync(path.join(same, 'size-pr1.json'), 'utf8');
  assert.equal(resolveSize(same, 'small'), 'medium');
  assert.equal(fs.readFileSync(path.join(same, 'size-pr1.json'), 'utf8'), before);
  const none = notes(2);
  assert.equal(resolveSize(none, 'small'), 'big');
  assert.equal(fs.existsSync(path.join(none, 'size-pr2.json')), false);
});

test('[r4 records 3] PR 1 with the size check made before the split: a --size big is saved in PR 1\'s own record', () => {
  const before = { tool: 'small', saved: 'small', branch: 'feature/one', head: 'b'.repeat(40) };
  const dir = notes(1, { 'size.json': JSON.stringify(before) });
  assert.equal(resolveSize(dir, 'big'), 'big');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'size-pr1.json'), 'utf8')), { ...before, pr: 1, saved: 'big' }, 'the record sanad.mjs reads for PR 1, raised');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'size.json'), 'utf8')).saved, 'small', 'the record of before the split is kept');
  // A --size that is not used (below the Big of no own record) writes nothing.
  const lower = notes(1, { 'size.json': JSON.stringify(before) });
  assert.equal(resolveSize(lower, 'medium'), 'big');
  assert.equal(fs.existsSync(path.join(lower, 'size-pr1.json')), false);
});

test('[r4 records 3] a raise never writes over a larger size another run saved meanwhile', () => {
  const dir = notes(1, { 'size-pr1.json': rec('small', 1) });
  const file = path.join(dir, 'size-pr1.json');
  const real = fs.readFileSync;
  let reads = 0;
  // Another run saves Big right after this run read Small.
  fs.readFileSync = function (p, ...rest) {
    const out = real.call(this, p, ...rest);
    if (path.resolve(String(p)) === path.resolve(file) && ++reads === 1) fs.writeFileSync(file, rec('big', 1));
    return out;
  };
  try { assert.equal(resolveSize(dir, 'medium'), 'medium'); } finally { fs.readFileSync = real; }
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).saved, 'big', 'the larger size stays');
});

// Findings 4 and 5: the series block and the close command (series.mjs closes, pr-findings.mjs close).
const fakeGh = path.join(root, 'fake-gh.cjs');
fs.writeFileSync(fakeGh, [
  "const fs = require('fs');",
  'const sc = JSON.parse(fs.readFileSync(process.env.SERIES_SCENARIO, "utf8"));',
  'const api = process.argv.slice(2).find((x) => /^repos\\//.test(x)) || "";',
  'const pr = sc[(/pulls\\/(\\d+)$/.exec(api) || [])[1]];',
  'if (!pr) { process.stderr.write("HTTP 404: Not Found"); process.exit(1); }',
  'process.stdout.write(JSON.stringify(pr) + "\\n");', ''].join('\n'));
const URL1 = 'https://github.com/shop/api/pull/11';
const body = (rows) => ['<!-- sanad-series -->', '**This PR is PR 1 of 3 of one task.**', '- PR 1 of 3: this PR', ...rows, '<!-- /sanad-series -->', '', '## What changed'].join('\n');
const HEAD = 'a'.repeat(40);
function run(script, args, prs) {
  const sc = path.join(root, `sc-${++k}.json`), cwd = path.join(root, `gh-cwd-${k}`);
  fs.writeFileSync(sc, JSON.stringify(prs)); fs.mkdirSync(cwd);
  const r = spawnSync(process.execPath, [path.join(scripts, script), ...args.map((a) => (a === '<repo>' ? cwd : a))], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, SANAD_GH: fakeGh, SERIES_SCENARIO: sc } });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
const pr = (text) => ({ body: text, state: 'open', merged: false, head: { sha: HEAD } });

test('[r4 records 4] a series block that lists one PR at two places, or this PR again, is no whole series', () => {
  const cases = [
    ['#12 twice', body(['- PR 2 of 3: https://github.com/shop/api/pull/12', '- PR 3 of 3: https://github.com/shop/api/pull/12']), '12'],
    ['this PR again', body([`- PR 2 of 3: ${URL1}`, '- PR 3 of 3: https://github.com/shop/api/pull/13']), '13'],
    ['#12 twice, once as a link into its page', body(['- PR 2 of 3: https://github.com/shop/api/pull/12', '- PR 3 of 3: https://github.com/shop/api/pull/12#discussion_r1']), '12'],
    ['#12 twice, once with a slash', body(['- PR 2 of 3: https://github.com/shop/api/pull/12', '- PR 3 of 3: https://github.com/Shop/api/pull/12/']), '12'],
  ];
  for (const [name, text, by] of cases) {
    const r = run('series.mjs', ['closes', '--repo', '<repo>', '--pr', URL1, '--by', by, '--where', 'src/a.js:3'], { 11: pr(text), 12: pr('PR 2'), 13: pr('PR 3') });
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, /^BLOCKER STAYS: src\/a\.js:3 — PR #11's text has no whole series block/m, `${name}: ${r.out}`);
  }
  // A whole series with three PRs, each once, still goes on to the sibling.
  const ok = run('series.mjs', ['closes', '--repo', '<repo>', '--pr', URL1, '--by', '12', '--where', 'src/a.js:3'], { 11: pr(body(['- PR 2 of 3: https://github.com/shop/api/pull/12', '- PR 3 of 3: https://github.com/shop/api/pull/13'])), 12: pr('PR 2') });
  assert.doesNotMatch(ok.out, /no whole series block/, ok.out);
});

test('[r4 records 5] a close run refused for a bare word removes the earlier closed-by mark first', () => {
  const file = path.join(root, 'findings-bare.json');
  fs.writeFileSync(file, JSON.stringify({ findings: [{ severity: 'P0', where: 'src/a.js:3', text: 'resets every account', verified: 'session', session: 's1', closedBy: { pr: 13, order: 'MERGE ORDER: old' } }], skipped: [] }) + '\n');
  const r = run('pr-findings.mjs', ['close', 'now', '--file', file, '--id', 'F1', '--repo', '<repo>', '--pr', URL1, '--by', '13'], {});
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /^REFUSED: a bare word \(now\) is not read/m, r.out);
  assert.match(r.out, /F1's earlier closed-by mark is removed\./, r.out);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).findings[0].closedBy, undefined, 'the old mark is gone');
  // Another command keeps its refusal at once, with the usage.
  const add = run('pr-findings.mjs', ['add', 'P1', '--file', path.join(root, 'findings-add.json')], {});
  assert.equal(add.code, 2, add.out);
  assert.match(add.out, /^REFUSED: a bare word \(P1\) is not read: give the severity as --severity P0\|P1\|P2/m, add.out);
});
