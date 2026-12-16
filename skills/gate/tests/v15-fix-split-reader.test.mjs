import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 23): a split counts only through split.mjs readSplit. Its contract: null when
// split.json is absent or restored, a throw when it exists but is bad. Here: the series block and the review scope treat
// null as no split and never swallow the throw; check-ticket-lines honours a `[set aside: PR k of N]` mark only when the
// saved split maps that line to PR k, k is not the current PR and N is its PR count (else the line is live); before-now
// saves a per-PR summary only for a split readSplit gives.
// Temp folders only; an empty git config; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { seriesBlock } from '../scripts/series.mjs';
import { readScope } from '../scripts/review-brief.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-split-reader-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
write(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n');
const env = { ...process.env, HOME: `${root}/home`, USERPROFILE: `${root}/home`, GIT_CONFIG_GLOBAL: `${root}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1' };
const run = (script, ...args) => {
  const r = spawnSync(process.execPath, [path.join(scripts, script), ...args], { encoding: 'utf8', env, windowsHide: true });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
};
let n = 0;
const LINES = 'T1. The limit comes from the setting.\nT2. [set aside: PR 2 of 2] The page shows the limit.\n';
function notes(split) {
  const dir = `${root}/notes-${++n}`;
  write(`${dir}/lines.md`, LINES);
  if (split !== undefined) write(`${dir}/split.json`, typeof split === 'string' ? split : JSON.stringify(split) + '\n');
  return dir;
}
const SPLIT = { prs: 2, current: 1, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-16T10:00:00Z' };

test('[family 23] the series block and the review scope: a restored split is no split; a bad split.json is refused by name, never read as "not split"', () => {
  assert.ok(Array.isArray(seriesBlock(notes(SPLIT))));
  assert.equal(seriesBlock(notes()), null, 'no split.json: no block');
  const restored = notes({ ...SPLIT, restored: true });
  assert.equal(seriesBlock(restored), null, 'restored: no block');
  write(`${restored}/scope.md`, 'Words.\n');
  assert.equal(readScope(restored, '').series, undefined, 'restored: the scope carries no series block');
  for (const bad of ['{ not json', JSON.stringify({ prs: 2 })]) {
    const dir = notes(bad);
    write(`${dir}/scope.md`, 'Words.\n');
    assert.throws(() => seriesBlock(dir), /split\.json/);
    assert.throws(() => readScope(dir, ''), /split\.json/, 'readScope never swallows a bad split.json');
  }
});

test('[family 23] check-ticket-lines honours a set-aside mark only when the saved split maps that line to that PR, not the current one, of that many PRs', () => {
  const repo = `${root}/repo`;
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo, env, windowsHide: true, stdio: 'ignore' });
  const check = (dir) => run('check-ticket-lines.mjs', '--lines', `${dir}/lines.md`, '--repo', repo);
  const aside = /^ {2}– T2 set aside for PR 2 of 2 \(split task\)$/m;
  const live = /^ {2}✗ L2 "T2: The page shows the limit\." — no test quotes it/m;
  const honoured = check(notes(SPLIT));
  assert.match(honoured.out, aside, honoured.out);
  for (const [name, split] of [
    ['no split.json', undefined],
    ['restored', { ...SPLIT, restored: true }],
    ['the mark names the current PR', { ...SPLIT, current: 2, lines: { T1: 1, T2: 2 } }],
    ['the line maps to another PR', { ...SPLIT, prs: 2, current: 1, lines: { T1: 2, T2: 1 } }],
  ]) {
    const r = check(notes(split));
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, live, `${name}: the line is live\n${r.out}`);
    assert.doesNotMatch(r.out, aside, name);
  }
  // 2026-12-16 (round 2): a split that leaves a PR with no ticket line is a bad record, refused like one that is not JSON.
  for (const split of ['{ not json', { ...SPLIT, lines: { T1: 1, T2: 1 } }, { ...SPLIT, prs: 3, lines: { T1: 1, T2: 2 } }]) {
    const bad = check(notes(split));
    assert.equal(bad.code, 2, bad.out);
    assert.match(bad.out, /split\.json/, bad.out);
  }
});

const SUMMARY = ['| before | now |', '|---|---|', '| the limit is fixed | the limit comes from the setting |', '',
  'Files worth reading:', '- src/limit.mjs — the limit is read here', '', 'Outside the repo for deploy:', '- nothing', ''].join('\n');
test('[family 23] before-now saves a per-PR summary only for a split readSplit gives: not for a restored split, never for a bad one', () => {
  const repo = `${root}/bn-repo`;
  write(`${repo}/src/limit.mjs`, 'export const x = 1;\n');
  execFileSync('git', ['init', '-q'], { cwd: repo, env, windowsHide: true, stdio: 'ignore' });
  const show = (dir) => run('before-now.mjs', 'show', '--repo', repo, '--notes', dir);
  const live = notes(SPLIT);
  write(`${live}/before-now.md`, SUMMARY);
  const ok = show(live);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /^BEFORE \/ NOW SAVED: PR 1 of 2/m, ok.out);
  const restored = notes({ ...SPLIT, restored: true });
  write(`${restored}/before-now.md`, SUMMARY);
  const r = show(restored);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /SAVED/, r.out);
  assert.equal(fs.existsSync(`${restored}/before-now-prs.json`), false);
  const bad = notes('{ not json');
  write(`${bad}/before-now.md`, SUMMARY);
  const b = show(bad);
  assert.equal(b.code, 2, b.out);
  assert.match(b.out, /split\.json/, b.out);
  assert.equal(fs.existsSync(`${bad}/before-now-prs.json`), false);
});
