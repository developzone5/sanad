import './safe-env.mjs';
// 2026-12-16 (Codex recheck PR 113, family 23, round 2 — the split record read more narrowly): "`restored` counts only as
// the boolean true (restore writes true and the time apart); a split gives every PR at least one ticket line; a series.json
// that exists but cannot be read or parsed is an error, never 'no PRs opened'; pr-body with a bad split record fails
// (non-zero) and writes nothing."
// Items: split.mjs:80 ("restored":"false" turned the split off), split.mjs:83 (a PR with no line), sanad.mjs:1231 (an
// unreadable series.json listed the other PRs as not opened), sanad.mjs:1238 (pr-body wrote and exited 0 on a truncated
// split.json). Temp folders only; no session log, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readSplit } from '../scripts/split.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-split-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const LINES = 'T1. The admin can reset one account.\nT2. The reset is logged.\n';
const GOOD = { prs: 2, current: 1, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-15T10:00:00Z' };
let n = 0;
const notesWith = (split) => { const d = `${root}/n${++n}`; write(`${d}/lines.md`, LINES); write(`${d}/split.json`, typeof split === 'string' ? split : JSON.stringify(split)); return d; };

test('[family 23, split.mjs:80] restored counts only as the boolean true; any other value keeps the split live', () => {
  for (const restored of ['false', 'true', 1, '2026-12-16T10:00:00Z', {}]) {
    const s = readSplit(notesWith({ ...GOOD, restored }));
    assert.ok(s && s.current === 1 && s.restored === false, `restored ${JSON.stringify(restored)}: the split stays live`);
  }
  assert.equal(readSplit(notesWith({ ...GOOD, restored: true })), null, 'restored true: no live split');
});

test('[family 23, split.mjs:80] restore writes restored true and the time apart', () => {
  const d = notesWith(GOOD);
  const r = spawnSync(process.execPath, [path.join(scripts, 'split.mjs'), '--notes', d, '--restore'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const saved = JSON.parse(fs.readFileSync(`${d}/split.json`, 'utf8'));
  assert.equal(saved.restored, true);
  assert.match(saved.restoredAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(readSplit(d), null);
});

test('[family 23, split.mjs:83] a split that leaves a PR with no ticket line is refused, naming the file', () => {
  const d = notesWith({ ...GOOD, lines: { T1: 1, T2: 1 } });
  assert.throws(() => readSplit(d), /split\.json.*PR 2/);
});

function taskRepo(name) {
  const repo = `${root}/${name}-repo`, notes = `${root}/${name}-notes`;
  for (const d of ['home', 'state']) fs.mkdirSync(`${root}/${name}-${d}`, { recursive: true });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^SANAD_|^CLAUDE_CONFIG_DIR$|^CLAUDE_CODE_SESSION_ID$|^NODE_TEST_CONTEXT$/i.test(k)) delete env[k];
  write(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n');
  Object.assign(env, { HOME: `${root}/${name}-home`, USERPROFILE: `${root}/${name}-home`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig`, SANAD_STATE_DIR: `${root}/${name}-state`, SANAD_CHECK_LOCK_DIR: `${root}/${name}-state/locks`, SANAD_CODEX_HOME: `${root}/no-codex` });
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); };
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main'); write(`${repo}/a.mjs`, 'export const a = 1;\n'); git('add', '-A'); git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature/x'); write(`${repo}/a.mjs`, 'export const a = 2;\n'); git('add', '-A'); git('commit', '-qm', 'fix: a');
  write(`${notes}/task.json`, JSON.stringify({ base: 'main' }) + '\n');
  write(`${notes}/lines.md`, LINES);
  write(`${notes}/split.json`, JSON.stringify(GOOD));
  write(`${notes}/pr-body.md`, 'Resets one account.\n');
  const run = (...a) => spawnSync(process.execPath, [path.join(scripts, 'sanad.mjs'), ...a, '--repo', repo, '--notes', notes], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  return { notes, run };
}

test('[family 23, sanad.mjs:1231] a series.json that cannot be read is an error, never "not opened yet"', () => {
  const { notes, run } = taskRepo('series');
  fs.mkdirSync(`${notes}/series.json`);   // exists, cannot be read as a file
  const ready = run('ready');
  assert.match(ready.stdout, /^READY NOT DONE — PR text: .*series\.json/m, ready.stdout + ready.stderr);
  const body = run('pr-body');
  assert.notEqual(body.status, 0, body.stdout);
  assert.doesNotMatch(body.stdout, /not opened yet/);
  assert.equal(fs.readFileSync(`${notes}/pr-body.md`, 'utf8'), 'Resets one account.\n', 'nothing written');
});

test('[family 23, sanad.mjs:1238] pr-body with a truncated split.json fails and writes nothing', () => {
  const { notes, run } = taskRepo('trunc');
  write(`${notes}/split.json`, '{"prs": 2, "cur');
  const body = run('pr-body');
  assert.notEqual(body.status, 0, body.stdout);
  assert.match(body.stdout, /split\.json/);
  assert.equal(fs.readFileSync(`${notes}/pr-body.md`, 'utf8'), 'Resets one account.\n', 'nothing written');
  const out = `${notes}/out.md`;
  assert.notEqual(run('pr-body', '--out', out).status, 0);
  assert.equal(fs.existsSync(out), false, 'no --out file');
});
