import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 26 — hand-over "Done"): "split.mjs writeHandover never writes 'Done' from its own
// reading; it states only what it knows ('a test quotes it — not proven here', 'PR k — earlier PR, not checked here')."
// Items: E15 (a line a test only quotes, even a failing test, was listed as Done), E16 (every line of an earlier PR was
// listed as Done, also when that PR was never built). A temp repository and notes folder only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SPLIT = path.join(here, '..', 'scripts', 'split.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-handover-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n');
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${root}/gitconfig`, SANAD_STATE_DIR: `${root}/state` };
const split = (...a) => spawnSync(process.execPath, [SPLIT, ...a], { encoding: 'utf8', env, windowsHide: true });

test('[family 26, E15, E16] the handover says only what it knows: an earlier PR is not checked here, a quoted line is not proven here', () => {
  const repo = `${root}/shop`, notes = `${root}/notes`;
  fs.mkdirSync(`${repo}/tests`, { recursive: true }); fs.mkdirSync(notes, { recursive: true });
  const git = (...a) => { const r = spawnSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); };
  git('init', '-q', '-b', 'main');
  // A failing test that quotes T2: it quotes the line, it proves nothing.
  fs.writeFileSync(`${repo}/tests/sort.test.mjs`, "import test from 'node:test';\nimport assert from 'node:assert';\n// The order list is sorted by the due date.\ntest('sorted', () => { assert.equal(1, 2); });\n");
  git('add', '-A'); git('commit', '-qm', 'base');
  fs.writeFileSync(`${notes}/lines.md`, 'T1. An order with no due date shows "No date".\nT2. The order list is sorted by the due date.\nT3. The export holds the due date column.\n');
  // The split starts at PR 2: PR 1 was never built.
  assert.equal(split('--notes', notes, '--prs', '3', '--current', '2', '--lines', '1=T1;2=T2;3=T3').status, 0);
  const r = split('--handover', '--notes', notes, '--repo', repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const text = fs.readFileSync(`${notes}/handover.md`, 'utf8');
  assert.doesNotMatch(text, /^## Done\s*$/m, 'no section claims lines are done');
  assert.doesNotMatch(text, /an earlier PR\)$/m, text);
  assert.match(text, /^- T1\. An order with no due date shows "No date"\. — PR 1 — earlier PR, not checked here$/m, text);
  assert.match(text, /^- T2\. The order list is sorted by the due date\. — PR 2 — a test quotes it — not proven here \(tests\/sort\.test\.mjs:3\)$/m, text);
  assert.doesNotMatch(r.stdout, /\bdone \d/, r.stdout);
});
