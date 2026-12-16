import '../../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113): the last steps notes.mjs prints (shipSteps).
// Family 21, E7: the handed push pushes the commit the gate passed, pinned by its id:
// `git -C <top> push <remote> <id>:refs/heads/<branch>`, then `git -C <top> branch --set-upstream-to=<remote>/<branch> <branch>`;
// HEAD read once as a commit id; HEAD that cannot be read gives no push command, and the line says so.
// Family 23, G14: the split task's step reads the split only through split.mjs readSplit: a restored split is no split,
// and a split.json that is there but bad throws (never read as "not split").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { shipSteps } from '../scripts/notes.mjs';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-ship-pin-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const genv = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
const word = (s) => (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'");
const GIT_LINE = /^\s+git (?:-C (?:'[^']*'|\S+) )?(?:push|branch) /;
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', windowsHide: true, env: genv, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('[E7] the push command pushes the pinned commit id to the branch', () => {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  git(repo, 'init', '-q');
  git(repo, 'checkout', '-q', '-b', 'fix/pinned');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'fix: one');
  const id = git(repo, 'rev-parse', 'HEAD');
  const lines = shipSteps({ repo, base: 'origin/staging', notes: path.join(root, 'notes-a') });
  // The flow builder's ask: both lines name the top folder (git -C), and the second sets the upstream the bare id does not
  // (the PR check reads @{u}).
  // Round 4 (Codex check f10): a top folder with a space is one quoted shell word, as notes.mjs writes it.
  const top = word(git(repo, 'rev-parse', '--show-toplevel').replace(/\\/g, '/'));
  const push = lines.filter((l) => GIT_LINE.test(l)).map((l) => l.trim());
  assert.deepEqual(push, [
    `git -C ${top} push origin ${id}:refs/heads/fix/pinned`,
    `git -C ${top} branch --set-upstream-to=origin/fix/pinned fix/pinned`,
  ]);
});

test('[E7] HEAD that cannot be read as a commit id: no push command, and the line says so', () => {
  const repo = fs.mkdtempSync(path.join(root, 'empty-repo-'));
  git(repo, 'init', '-q');
  git(repo, 'checkout', '-q', '-b', 'fix/none');
  const lines = shipSteps({ repo, base: 'origin/staging', notes: path.join(root, 'notes-b') });
  assert.ok(!lines.some((l) => GIT_LINE.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /no push command: HEAD cannot be read as a commit id/.test(l)), lines.join('\n'));
});

test('[G14] a split.json that is there but bad is never read as "not split": shipSteps throws', () => {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  fs.writeFileSync(path.join(notes, 'split.json'), '{ not json');
  assert.throws(() => shipSteps({ repo, base: 'origin/staging', notes }));
});

test('[G14] a split that was restored is no split: no split step', () => {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  const notes = fs.mkdtempSync(path.join(root, 'notes-'));
  // readSplit checks the split's map against the lines file beside it.
  fs.writeFileSync(path.join(notes, 'lines.md'), '# Lines\n\nT1. Fix the title\nT2. [set aside: PR 2 of 2] Show it once\n');
  fs.writeFileSync(path.join(notes, 'split.json'), JSON.stringify({ prs: 2, current: 1, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-16T09:00:00.000Z', restored: true, restoredAt: '2026-12-16T10:00:00.000Z' }));
  assert.ok(!shipSteps({ repo, base: 'origin/staging', notes }).some((l) => /series\.mjs/.test(l)));
  // Not restored: the split step is there.
  fs.writeFileSync(path.join(notes, 'split.json'), JSON.stringify({ prs: 2, current: 1, lines: { T1: 1, T2: 2 }, starts: {}, at: '2026-12-16T09:00:00.000Z' }));
  assert.ok(shipSteps({ repo, base: 'origin/staging', notes }).some((l) => /series\.mjs'? opened --notes .* --pr 1 /.test(l)));
});
