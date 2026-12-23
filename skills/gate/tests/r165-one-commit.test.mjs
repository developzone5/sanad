// 2026-12-21 (owner, 1.6.5 item 5): "with a clean tree and more than one commit since the base, pre-review makes the one
// commit itself with the function push-check uses (same tree, first message), prints one line and goes on; when that
// function declines, today's failure stays. Make loop.md say the same thing as the tools."
//  1. three commits, a clean tree: one PRE-REVIEW line, one commit with the same tree and the first message, the commits
//     check passes in the same run;
//  2. the function declines: uncommitted work, a production branch, and a `--part` run leave the commits as they are, and
//     the commits check still fails as today;
//  3. nothing pushed is rewritten: a branch origin already has is folded only above origin's tip, and another remote that
//     has the branch stops the fold;
//  4. loop.md Step 3 item 3 says what the tools do.
// Every folder is a fresh temp folder (safe-env.mjs); the "remote" is a bare repository there: no network.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-one-commit-')));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.resolve(here, '..', 'scripts');
const { preReview } = await import(pathToFileURL(path.join(SCRIPTS, 'pre-review.mjs')).href);

const git = (cwd, args) => cp.execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).trim();
let repos = 0;
function fixture(count, { branch = 'feature/three', pushed = 0 } = {}) {
  const dir = path.join(scratch, `r${++repos}`), repo = path.join(dir, 'repo'), bare = path.join(dir, 'origin.git');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(bare);
  git(bare, ['init', '-q', '--bare']);
  git(repo, ['init', '-q']);
  git(repo, ['symbolic-ref', 'HEAD', 'refs/heads/staging']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'Fixture only.\n');
  git(repo, ['add', '--', 'README.md']); git(repo, ['commit', '-q', '-m', 'test: baseline']);
  git(repo, ['remote', 'add', 'origin', bare.replace(/\\/g, '/')]);
  git(repo, ['push', '-q', 'origin', 'staging']);
  git(repo, ['config', 'sanad.integration', 'staging']);
  git(repo, ['config', 'sanad.ticketRequired', 'false']);
  git(repo, ['checkout', '-q', '-b', branch]);
  fs.mkdirSync(path.join(repo, 'src'));
  for (let i = 1; i <= count; i++) {
    fs.writeFileSync(path.join(repo, 'src', `a${i}.ts`), `export const step${i} = ${i};\n`);
    git(repo, ['add', '--', `src/a${i}.ts`]);
    git(repo, ['commit', '-q', '-m', i === 1 ? 'feat: show the teacher materials\n\nWhy: the page was empty.' : `fix: step ${i}`]);
    if (i === pushed) git(repo, ['push', '-q', 'origin', branch]);
  }
  return repo;
}
// Every check but the commits check is a stand-in pass; the commits check runs for real (check-commits.mjs).
const run = (c) => {
  if (c.name !== 'commits') return Promise.resolve({ ...c, code: 0, out: '', ms: 1 });
  const r = cp.spawnSync(c.cmd, c.args, { cwd: c.cwd, encoding: 'utf8', windowsHide: true });
  return Promise.resolve({ ...c, code: r.status, out: r.stdout + r.stderr, ms: 1 });
};
async function pre(repo, extra = {}) {
  const said = [];
  const r = await preReview({ repo, base: 'origin/staging', node: process.execPath, remote: null, noCache: true, run, print: (l) => said.push(l), ...extra });
  return { ...r, said: said.join('\n') };
}
const count = (repo, from = 'origin/staging') => Number(git(repo, ['rev-list', '--count', `${from}..HEAD`]));

test('[item 5] three commits on a clean tree: pre-review makes one commit (same tree, first message), says it in one line and goes on', async () => {
  const repo = fixture(3);
  const oldHead = git(repo, ['rev-parse', 'HEAD']), oldTree = git(repo, ['rev-parse', 'HEAD^{tree}']);
  const r = await pre(repo);
  const lines = r.said.split('\n').filter((l) => /^PRE-REVIEW: one commit/.test(l));
  assert.equal(lines.length, 1, r.said);
  assert.match(lines[0], /^PRE-REVIEW: one commit — made: the 3 commits since the merge base with origin\/staging are now one commit [0-9a-f]{10}, with the same tree [0-9a-f]{10} and the message of [0-9a-f]{10} \("feat: show the teacher materials"\); the old commits are kept; to put them back: git -C \S+ reset --soft [0-9a-f]{40}$/);
  assert.equal(count(repo), 1, 'one commit on the base');
  assert.equal(git(repo, ['rev-parse', 'HEAD^{tree}']), oldTree, 'the same tree');
  assert.equal(git(repo, ['log', '-1', '--format=%B']).trim(), 'feat: show the teacher materials\n\nWhy: the page was empty.');
  assert.equal(git(repo, ['rev-parse', 'refs/sanad/before-one-commit/feature/three']), oldHead, 'the old tip is kept');
  assert.match(r.text, /✓ commits/, 'the commits check passed in the same run (no places list is given here: that check is owed)');
  assert.doesNotMatch(r.text, /FIX commits/);
});

test('[item 5] the function declines on uncommitted work: nothing moves and the commits check fails as today', async () => {
  const repo = fixture(2);
  fs.writeFileSync(path.join(repo, 'src', 'loose.ts'), 'export const loose = 1;\n');
  const head = git(repo, ['rev-parse', 'HEAD']);
  const r = await pre(repo);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head, 'nothing moved');
  assert.match(r.said, /^PRE-REVIEW: one commit — left as it is: 2 commits since the merge base with origin\/staging, and the work tree has uncommitted or untracked work .*then run pre-review again$/m);
  assert.match(r.text, /✗ commits/);
  assert.match(r.text, /2 commits since origin\/staging: squash them into one/);
  assert.match(r.text, /FIX commits: make one commit/);
});

test('[item 5] a production branch and a --part run are never folded', async () => {
  const prod = fixture(2, { branch: 'release/2' });
  const head = git(prod, ['rev-parse', 'HEAD']);
  const r = await pre(prod);
  assert.equal(git(prod, ['rev-parse', 'HEAD']), head);
  assert.match(r.said, /^PRE-REVIEW: one commit — left as it is: release\/2 is a production or integration branch/m);
  assert.match(r.text, /✗ commits/);
  const part = fixture(2);
  const before = git(part, ['rev-parse', 'HEAD']);
  const p = await pre(part, { part: 'code' });
  assert.equal(git(part, ['rev-parse', 'HEAD']), before, 'a --part run moves nothing');
  assert.doesNotMatch(p.said, /one commit/);
});

test('[item 5] nothing pushed is rewritten: only the commits above origin\'s copy of the branch are folded', async () => {
  const repo = fixture(4, { pushed: 2 });
  const pushedTip = git(repo, ['rev-parse', 'HEAD~2']);
  const r = await pre(repo);
  assert.match(r.said, /^PRE-REVIEW: one commit — made: the 2 commits since origin's feature\/three \([0-9a-f]{10}, already pushed\)/m);
  assert.equal(git(repo, ['rev-parse', 'HEAD^']), pushedTip, 'the pushed commits stay as they are, under the one new commit');
  assert.equal(count(repo), 3);
  assert.match(r.text, /✗ commits[\s\S]*3 commits since origin\/staging/, 'the pushed commits still count: the commits check fails as today');
  // Another remote that has the branch stops the fold.
  const other = fixture(3);
  const bare2 = path.join(path.dirname(other), 'mirror.git');
  fs.mkdirSync(bare2); git(bare2, ['init', '-q', '--bare']);
  git(other, ['remote', 'add', 'mirror', bare2.replace(/\\/g, '/')]);
  git(other, ['push', '-q', 'mirror', 'feature/three']);
  const head = git(other, ['rev-parse', 'HEAD']);
  const o = await pre(other);
  assert.equal(git(other, ['rev-parse', 'HEAD']), head);
  assert.match(o.said, /^PRE-REVIEW: one commit — left as it is: mirror already has feature\/three/m);
});

test('[item 5] a task based on another branch (stacked) is never folded: that branch\'s commits would go in too', async () => {
  const repo = fixture(1, { branch: 'feature/base' });
  git(repo, ['push', '-q', 'origin', 'feature/base']);
  git(repo, ['checkout', '-q', '-b', 'feature/top']);
  for (const i of [7, 8]) {
    fs.writeFileSync(path.join(repo, 'src', `b${i}.ts`), `export const b${i} = ${i};\n`);
    git(repo, ['add', '--', `src/b${i}.ts`]);
    git(repo, ['commit', '-q', '-m', `fix: step ${i}`]);
  }
  const head = git(repo, ['rev-parse', 'HEAD']);
  const r = await pre(repo, { base: 'origin/feature/base' });
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head, 'nothing moved');
  assert.match(r.said, /^PRE-REVIEW: one commit — left as it is: the task's base origin\/feature\/base is not where it leaves origin\/staging/m);
  assert.match(r.text, /✗ commits/);
});

test('[item 5] loop.md Step 3 item 3 says what the tools do', () => {
  const loop = fs.readFileSync(path.resolve(here, '..', '..', 'sanad', 'reference', 'loop.md'), 'utf8');
  const item = loop.split('\n').find((l) => /^3\. \*\*Checks beside the review\.\*\*/.test(l)) || '';
  // loop.md has a size limit (light-path-walk.test.mjs [H1.10]): it says the rule in one sentence, the detail is in rare cases.
  assert.match(item, /Extra commits are fine: the round makes them one\./);
  assert.doesNotMatch(item, /fixed in a commit of its own/, 'the old sentence that the commits check contradicted is gone');
  const rare = fs.readFileSync(path.resolve(here, '..', '..', 'sanad', 'reference', 'loop-rare-cases.md'), 'utf8');
  const one = rare.split(/^## /m).find((s) => s.startsWith('One commit')) || '';
  assert.match(one, /amended/, 'the amend steps.mjs prints is named');
  assert.match(one, /the round and a whole `pre-review\.mjs` run make the task's commits one commit themselves, with the function push-check uses \(same tree, the first message/);
  assert.match(one, /When that function declines .* the round says SQUASH FIRST/);
});
