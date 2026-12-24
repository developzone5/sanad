import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 31): a recheck never narrows below the first round. The recheck brief lists the
// callers it found as a minimum and always tells the reviewer to search once for every other caller of each changed
// function and read it (the brief and every launch prompt). The recheck after an early round launches the same seats as
// that round (its size's seats, the other engine included) on the whole diff since the early pin.
// Nothing here calls a model: a stub codex on PATH (never run). Every repository, notes and state folder is a temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readPins } from '../scripts/notes-dir.mjs';
import { RECHECK_ONLY, buildRecheckBrief, buildRecheckLaunch, buildSecondBrief } from '../scripts/review-brief.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const temp = (name) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
const EVERY_CALLER = 'search once for every other caller of each changed function and read it';
const roots = [];
test.after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

test('[family 31] the recheck brief lists the callers it found as a minimum and always says to search for every other caller', () => {
  assert.ok(RECHECK_ONLY('aaa', 'bbb').includes(`The callers this brief names are a minimum: ${EVERY_CALLER}.`), RECHECK_ONLY('aaa', 'bbb'));
  const base = { repo: '/r', branch: 'b', from: 'a'.repeat(40), to: 'b'.repeat(40), round: 2, files: [{ name: 'src/a.js', lines: 2 }], notes: { list: [] } };
  for (const callers of [{ text: 'src/b.js:4 calls orderLimit' }, {}, { failed: 'size check timed out' }]) {
    for (const short of [null, { afterRound: 1, testsOnly: false, tooLarge: [] }]) {
      const brief = buildRecheckBrief({ ...base, callers, short });
      const sec = brief.slice(brief.indexOf('## Callers of the changed functions')).split(/\n(?=## )/)[0];
      assert.ok(sec.toLowerCase().includes(EVERY_CALLER), `${JSON.stringify(callers)} ${Boolean(short)}:\n${sec}`);
      if (callers.text) assert.ok(sec.includes('Callers: src/b.js:4 calls orderLimit — what the size check found, a minimum, not the list to stop at'), sec);
    }
  }
  // Round 2 (H-tests, family 10): the Codex model lookup reads only this test's own empty Codex home and state folder.
  const iso = temp('v15-fix-recheck-iso-');
  roots.push(iso);
  const env = { ...process.env, SANAD_CODEX_HOME: iso, SANAD_STATE_DIR: iso, HOME: iso, USERPROFILE: iso, [PATH_KEY]: iso };
  for (const engine of ['claude', 'codex']) {
    const launch = buildRecheckLaunch({ brief: '/n/brief-recheck-2.md', repo: '/r', round: 2, engine, risk: { access: ['src/a.js'] }, files: [{ name: 'src/a.js' }], codexHome: iso, env });
    const prompts = launch.split('\n').filter((l) => /You are the independent reviewer/.test(l));
    assert.ok(prompts.length >= 2, launch);
    for (const p of prompts) assert.ok(p.toLowerCase().includes(EVERY_CALLER), `${engine}: ${p}`);
  }
});

// A task branch off main; a stub codex on PATH and a Codex home that exists, so the other engine is Codex (never run).
function fixture() {
  const root = temp('v15-fix-recheck-');
  roots.push(root);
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
  write('b.js', 'export const first = 1;\nexport const second = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  git('checkout', '-q', '-b', 'task');
  write('a.js', 'export const valueOfA = 2;\n');
  git('add', '-A'); git('commit', '-qm', 'task');
  fs.writeFileSync(path.join(notes, 'ticket.md'), 'The value is 2.\n');
  fs.writeFileSync(path.join(notes, 'lines.md'), '- The value is 2.\n');
  fs.writeFileSync(path.join(notes, 'check.md'), '- [T1] the value is 2\n');
  fs.writeFileSync(path.join(notes, 'none.md'), '');
  const places = path.join(notes, 'places.md');
  const made = spawnSync(process.execPath, [path.join(scripts, 'places.mjs'), '--repo', repo, '--names', 'valueOfA', '--out', places], { encoding: 'utf8', windowsHide: true, env });
  assert.equal(made.status, 0, made.stdout + made.stderr);
  fs.writeFileSync(places, fs.readFileSync(places, 'utf8').replace(/→ $/gm, '→ C1'));
  const run = (...extra) => spawnSync(process.execPath, [path.join(scripts, 'review-brief.mjs'), '--notes', notes, '--repo', repo, '--base', 'main', '--outside', path.join(notes, 'none.md'), ...extra], { encoding: 'utf8', windowsHide: true, env });
  return { repo, notes, git, write, run, read: (n) => fs.readFileSync(path.join(notes, n), 'utf8'), head: () => git('rev-parse', 'HEAD') };
}

// About 55 s on a slow PC (two repositories, a review round each): a time limit, so it runs on GitHub only.
test('[family 31] the recheck after an early round launches the same seats as that round, the other engine included, on the whole diff since the early pin', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  for (const size of ['small', 'big']) {
    const f = fixture();
    const a = f.head();
    const early = f.run('--pin', '--early', '--no-frozen', '--size', size);
    assert.equal(early.status, 0, early.stdout + early.stderr);
    const first = readPins(f.notes)[0];
    assert.equal(first.early, true);
    assert.ok(first.seats.includes('other engine'), first.seats.join(', '));
    // The remaining tests, written while the early round read: one small change, no risk signal.
    f.write('b.js', 'export const first = 1;\nexport const second = 2;\n');
    f.git('commit', '-qam', 'the remaining work');
    const b = f.head();
    const r = f.run('--recheck');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const pins = readPins(f.notes);
    assert.equal(pins.length, 2);
    for (const seat of first.seats.filter((s) => s !== 'fresh eyes')) assert.ok(pins[1].seats.includes(seat), `${size}: ${seat} is a seat of the recheck after the early round: ${pins[1].seats.join(', ')}`);
    const launch = f.read('launch.md');
    assert.match(launch, /fresh eyes of the other engine \(Codex\)/i, `${size}:\n${launch}`);
    assert.match(launch, /codex exec /, launch);
    if (first.seats.includes('risk files')) assert.match(launch, /## Re-check, risk files/, launch);
    const brief = fs.readdirSync(f.notes).find((n) => /^brief-recheck-2\.md$/.test(n));
    assert.ok(brief, fs.readdirSync(f.notes).join(', '));
    assert.ok(f.read(brief).includes(`\`git diff ${a} ${b}\``), 'the whole diff since the early pin');
  }
});

// 2026-12-16 (Codex review PR 113, family 31, round 2): every second reviewer brief and launch, the fallback included, says
// to search every caller; a recheck after an early Big round keeps as many reviewers as that round had.
test('[family 31 r2] the second reviewer (Codex not here) is told to search every caller, in its brief and in each launch', () => {
  assert.ok(buildSecondBrief({ repo: '/r', branch: 'b', ticket: 't', diff: { diff: '', failed: '', untracked: [], range: 'a b' } }).toLowerCase().includes(EVERY_CALLER));
  const other = { agent: 'sanad:second-reviewer', why: 'Sonnet is in the account' };
  for (const extra of [{ bigFix: true }, { early: ['fresh eyes', 'risk files', 'other engine'] }]) {
    const launch = buildRecheckLaunch({ brief: '/n/brief-recheck-2.md', repo: '/r', round: 2, engine: 'claude', risk: {}, files: [{ name: 'src/a.js' }], other, ...extra });
    const second = launch.split('\n').filter((l) => /SECOND REVIEWER/.test(l));
    assert.equal(second.length, 1, launch);
    assert.ok(second[0].toLowerCase().includes(EVERY_CALLER), second[0]);
  }
});

// About 29 s on a slow PC: a time limit, so it runs on GitHub only.
test('[family 31 r2] after an early Big round of four reviewers (a Codex task), the recheck keeps four: its own fresh eyes too', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {
  const f = fixture();
  const early = f.run('--pin', '--early', '--no-frozen', '--size', 'big', '--engine', 'codex');
  assert.equal(early.status, 0, early.stdout + early.stderr);
  const first = readPins(f.notes)[0];
  assert.deepEqual(first.seats, ['fresh eyes', 'risk files', 'whole diff', 'other engine']);
  f.write('b.js', 'export const first = 1;\nexport const second = 2;\n');
  f.git('commit', '-qam', 'the remaining work');
  const r = f.run('--recheck');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const again = readPins(f.notes)[1];
  assert.equal(again.seats.length, first.seats.length, again.seats.join(', '));
  assert.ok(again.seats.includes('fresh eyes'), again.seats.join(', '));
  const launch = f.read('launch.md');
  assert.match(launch, /^## Re-check, fresh eyes \(Codex\)/m, launch);
  const fresh = launch.split('\n').find((l) => /re-check, FRESH EYES/.test(l));
  assert.ok(fresh && fresh.toLowerCase().includes(EVERY_CALLER), launch);
});
