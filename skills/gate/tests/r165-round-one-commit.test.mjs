// 2026-12-21 (owner, 1.6.5 item 5): "with a clean tree and more than one commit since the base, pre-review makes the one
// commit itself with the function push-check uses (same tree, first message), prints one line and goes on; when that
// function declines, today's failure stays." The round stopped on the commit count before pre-review ever ran
// (SQUASH FIRST), so it makes the one commit the same way first; a task it cannot fold still gets SQUASH FIRST
// (last2-start-round.test.mjs C5b: no origin, so the function declines).
// Every folder is a fresh temp folder (safe-env.mjs); the "remote" is a bare repository there: no network.
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { main } from '../scripts/sanad.mjs';
import { runCommand } from '../scripts/run-steps.mjs';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-round-one-commit-')));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const git = (cwd, args) => cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).trim();

function fixture() {
  const dir = path.join(scratch, `r${Date.now()}-${process.pid}`), repo = path.join(dir, 'repo'), bare = path.join(dir, 'origin.git');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true }); fs.mkdirSync(bare);
  git(bare, ['init', '-q', '--bare']);
  git(repo, ['init', '-q', '-b', 'staging']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  git(repo, ['add', '--', 'src/a.ts']); git(repo, ['commit', '-q', '-m', 'test: baseline']);
  git(repo, ['remote', 'add', 'origin', bare.replace(/\\/g, '/')]);
  git(repo, ['push', '-q', 'origin', 'staging']);
  git(repo, ['config', 'sanad.integration', 'staging']);
  git(repo, ['config', 'sanad.ticketRequired', 'false']);
  git(repo, ['checkout', '-q', '-b', 'feature/round']);
  const fx = { repo, notes: path.join(dir, 'notes'), state: path.join(dir, 'state') };
  process.env.SANAD_STATE_DIR = fx.state;
  return fx;
}

test('[item 5] round: two commits on a clean tree become one commit before any check, and the round goes on', async () => {
  const fx = fixture();
  const said = [];
  const started = await main(['start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'origin/staging', '--side', 'app', '--cwd', fx.repo, '--fix-files', 'src/a.ts', '--', process.execPath, '--test'], (l) => said.push(l), { sessionNotes: () => ({ known: true, all: [] }) });
  assert.equal(started, 0, said.join('\n'));
  fs.writeFileSync(path.join(fx.repo, 'src', 'a.ts'), 'export const a = 2;\n');
  git(fx.repo, ['commit', '-q', '-am', 'feat: change a\n\nWhy: a was wrong.']);
  fs.writeFileSync(path.join(fx.repo, 'src', 'b.ts'), 'export const b = 2;\n');
  git(fx.repo, ['add', '--', 'src/b.ts']); git(fx.repo, ['commit', '-q', '-m', 'fix: add b']);
  const tree = git(fx.repo, ['rev-parse', 'HEAD^{tree}']);
  const lines = [];
  const code = await runCommand('round', { repo: fx.repo, notes: fx.notes, roundPlan: () => ({ lines: [], waits: [] }) }, (l) => lines.push(l));
  const out = lines.join('\n');
  assert.doesNotMatch(out, /SQUASH FIRST/, out);
  assert.match(out, /^PRE-REVIEW: one commit — made: the 2 commits/m, out);
  assert.equal(code, 0, out);
  assert.equal(git(fx.repo, ['rev-list', '--count', 'origin/staging..HEAD']), '1', 'one commit on the base');
  assert.equal(git(fx.repo, ['rev-parse', 'HEAD^{tree}']), tree, 'the same tree');
  assert.equal(git(fx.repo, ['log', '-1', '--format=%s']), 'feat: change a', 'the first message');
});
