// 2026-12-15 (owner, 1.5.0 item 3): "A recheck reviews only what changed since the last review. Yesterday a recheck read the
// whole PR and took 13 minutes." The re-check brief names only the files and line ranges changed since the last review pin,
// carries that diff range, and says plainly not to read the whole PR; a full review still covers the whole PR.
// Nothing here calls a model. Every repository, notes folder and state folder is a fresh temp folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readPins } from '../scripts/notes-dir.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const temp = (name) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
const ONLY_HEAD = '## Read only the change since the last review';
const NOT_WHOLE = 'Do not read the whole PR: the rest of the change was reviewed in the rounds before.';

// A task branch that changes two files (a.js and b.js) off main; a stub codex on PATH (never run) keeps the plan stable.
function fixture() {
  const root = temp('v15-recheck-');
  const repo = path.join(root, 'repo'), notes = path.join(root, 'notes'), state = path.join(root, 'state'), bin = path.join(root, 'bin'), home = path.join(root, 'codex-home');
  for (const d of [repo, notes, state, bin, home]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 0\r\n');
  const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_CODEX_HOME: home, [PATH_KEY]: bin + path.delimiter + (process.env[PATH_KEY] || '') };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  write('a.js', 'export const valueOfA = 1;\n');
  write('b.js', 'export const first = 1;\nexport const second = 1;\nexport const third = 1;\n');
  git('add', '-A'); git('commit', '-qm', 'one');
  git('checkout', '-q', '-b', 'task');
  write('a.js', 'export const valueOfA = 2;\n');
  write('b.js', 'export const first = 2;\nexport const second = 2;\nexport const third = 2;\n');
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
const section = (text, head) => { const at = text.indexOf(head); return at < 0 ? '' : text.slice(at).split(/\n(?=## )/)[0]; };

test('[item 3] a re-check brief names only the files and line ranges changed since the pin, carries the range, and says not to read the whole PR; a full review still covers the whole PR', () => {
  const f = fixture();
  const a = f.head();
  const mb = f.git('merge-base', 'main', 'HEAD');
  const pinned = f.run('--pin');
  assert.equal(pinned.status, 0, pinned.stdout + pinned.stderr);
  const full = f.read('brief.md');
  // The fix changes one line of b.js only.
  f.write('b.js', 'export const first = 2;\nexport const second = 3;\nexport const third = 2;\n');
  f.git('commit', '-qam', 'fix');
  const b = f.head();
  const r = f.run('--recheck');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const brief = f.read('brief-recheck-2.md');
  const only = section(brief, ONLY_HEAD);
  assert.ok(only, `no "${ONLY_HEAD}" section\n${brief.slice(0, 1500)}`);
  assert.ok(only.includes(`Read only the change since the last review: \`git diff ${a} ${b}\`, the files and line ranges below, and the callers this brief names. ${NOT_WHOLE}`), only);
  assert.match(only, /^- b\.js: lines 2$/m);
  assert.doesNotMatch(only, /a\.js/, 'a file the fix did not change is not named');
  assert.doesNotMatch(section(brief, '## Files the fix changed'), /a\.js/);
  assert.ok(brief.includes('- Do not search the rest of the PR for problems: it was reviewed in the rounds before.'));
  const launch = f.read('launch.md');
  const prompt = launch.split('\n').find((l) => l.startsWith('You are'));
  assert.ok(prompt.includes('Read only the change since the last review that the brief names; do not read the whole PR.'), prompt);
  // The full review of round 1 still covers the whole PR: both changed files and the diff from the merge base.
  assert.ok(full.includes(`\`git diff ${mb} ${a}\``), 'the whole PR range');
  assert.match(full, /^- a\.js$/m);
  assert.match(full, /^- b\.js$/m);
  assert.ok(!full.includes(ONLY_HEAD), 'a full review has no re-check limit');
});

test('[item 3] the next re-check starts at the last review pin, not at the first round', () => {
  const f = fixture();
  assert.equal(f.run('--pin').status, 0);
  f.write('b.js', 'export const first = 2;\nexport const second = 3;\nexport const third = 2;\n');
  f.git('commit', '-qam', 'fix one');
  const b = f.head();
  assert.equal(f.run('--recheck').status, 0);
  f.write('a.js', 'export const valueOfA = 2; // fixed\n');
  f.git('commit', '-qam', 'fix two');
  const c = f.head();
  const r = f.run('--recheck');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(readPins(f.notes).map((p) => [p.round, p.kind]), [[1, 'full'], [2, 'recheck'], [3, 'recheck']]);
  const only = section(f.read('brief-recheck-3.md'), ONLY_HEAD);
  assert.ok(only.includes(`\`git diff ${b} ${c}\``), only);
  assert.match(only, /^- a\.js: lines 1$/m);
  assert.doesNotMatch(only, /b\.js/, 'the fix reviewed in round 2 is not read again');
});
