import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 23, the split/sanad part — strict split record): "split.mjs readSplit is strict:
// every line value an integer in 1..prs, every non-dropped line mapped; a file that exists but fails to read or has the
// wrong shape THROWS a clear error naming the file; a split with `restored` reads as null (no split) for every reader.
// sanad.mjs seriesOf must not swallow that throw: ready refuses with one line naming the file."
// Items: E14 (T3 mapped to the string "1" was set aside in every PR), E17 (an unreadable split record made the series
// check be skipped). Temp folders only; no session log, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readSplit, splitBriefLines } from '../scripts/split.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-split-strict-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const LINES = 'T1. The admin can reset one account.\nT2. The reset is logged.\nT3. The reset asks for a second admin.\n';
let n = 0;
const notesWith = (split, lines = LINES) => { const d = `${root}/n${++n}`; write(`${d}/lines.md`, lines); if (split !== null) write(`${d}/split.json`, typeof split === 'string' ? split : JSON.stringify(split)); return d; };
const GOOD = { prs: 2, current: 1, lines: { T1: 1, T2: 2, T3: 2 }, starts: {}, at: '2026-12-15T10:00:00Z' };

test('[family 23, E14] readSplit is strict: a value that is not an integer in 1..prs, or a live line with no PR, throws naming the file', () => {
  for (const [name, rec] of [
    ['a string PR', { ...GOOD, lines: { T1: 1, T2: 2, T3: '1' } }],
    ['a PR past prs', { ...GOOD, lines: { T1: 1, T2: 2, T3: 3 } }],
    ['PR 0', { ...GOOD, lines: { T1: 1, T2: 2, T3: 0 } }],
    ['a fraction', { ...GOOD, lines: { T1: 1, T2: 2, T3: 1.5 } }],
    ['a live line with no PR', { ...GOOD, lines: { T1: 1, T2: 2 } }],
    ['current past prs', { ...GOOD, current: 3 }],
    ['not JSON', '{"prs": 2, "cur'],
    ['an array', '[]'],
  ]) {
    const d = notesWith(rec);
    assert.throws(() => readSplit(d), (e) => /split\.json/.test(e.message), name);
    assert.throws(() => splitBriefLines(d), /split\.json/, `${name}: the brief block is never read as "not split"`);
  }
  assert.equal(readSplit(notesWith(null)), null, 'no split.json: not split');
  // 2026-12-16 (round 2): restored counts only as the boolean true (v15-fix-r2-split.test.mjs).
  assert.equal(readSplit(notesWith({ ...GOOD, restored: true })), null, 'restored: not split, for every reader');
  assert.deepEqual(splitBriefLines(notesWith({ ...GOOD, restored: true })), []);
  assert.equal(readSplit(notesWith(GOOD)).current, 1);
  const dropped = notesWith({ ...GOOD, lines: { T1: 1, T2: 2 } }, 'T1. The admin can reset one account.\nT2. The reset is logged.\nT3. [dropped by the user: "not now"] The reset asks for a second admin.\n');
  assert.equal(readSplit(dropped).current, 1, 'a line the user dropped needs no PR');
});

test('[family 23, E17] sanad.mjs ready and pr-body refuse a split.json that cannot be read, with one line naming it', () => {
  const repo = `${root}/ready-repo`, notes = `${root}/ready-notes`;
  for (const d of ['home', 'state']) fs.mkdirSync(`${root}/ready-${d}`, { recursive: true });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$/i.test(k)) delete env[k];
  write(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n');
  Object.assign(env, { HOME: `${root}/ready-home`, USERPROFILE: `${root}/ready-home`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig`, SANAD_STATE_DIR: `${root}/ready-state`, SANAD_CHECK_LOCK_DIR: `${root}/ready-state/locks`, SANAD_CODEX_HOME: `${root}/no-codex` });
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main'); write(`${repo}/a.mjs`, 'export const a = 1;\n'); git('add', '-A'); git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature/x'); write(`${repo}/a.mjs`, 'export const a = 2;\n'); git('add', '-A'); git('commit', '-qm', 'fix: a');
  write(`${notes}/task.json`, JSON.stringify({ base: 'main' }) + '\n');
  write(`${notes}/lines.md`, LINES);
  write(`${notes}/split.json`, '{"prs": 2, "current": 1, "lines": {"T1": 1, "T2": 2, "T3": "1"}}');
  write(`${notes}/pr-body.md`, 'Resets one account.\n');
  const run = (...a) => spawnSync(process.execPath, [path.join(scripts, 'sanad.mjs'), ...a, '--repo', repo, '--notes', notes], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  const ready = run('ready');
  const item = ready.stdout.split(/\r?\n/).find((l) => /^READY (?:done    |NOT DONE) — PR text: /.test(l)) || '';
  assert.match(item, /^READY NOT DONE — PR text: .*split\.json/, ready.stdout + ready.stderr);
  const body = run('pr-body');
  assert.match(body.stdout, /^PR TEXT: .*split\.json/m, body.stdout + body.stderr);
});

// 2026-12-16 (family 25 follow-up, the series/review-brief builder): check lines keep their C numbers (checkRows); the split
// tool's own line names this PR's numbers as they are, never "C1..Cn" counted again after the set-aside lines.
test('[family 23/25] the split line names this PR\'s check lines by their kept numbers', () => {
  const d = notesWith(null);
  write(`${d}/check.md`, '- [T2] the reset is logged\n- [T1] one account is reset\n- [change] no other page changes\n- [T3] a second admin is asked\n');
  const r = spawnSync(process.execPath, [path.join(scripts, 'split.mjs'), '--notes', d, '--prs', '2', '--current', '1', '--lines', '1=T1;2=T2,T3'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ {2}CHECK LINES: 2 set aside in check\.md, each keeping its number; this PR's check lines are C2, C3 \(/m, r.stdout);
  assert.doesNotMatch(r.stdout, /C1\.\.C/);
});
