import './safe-env.mjs';
// 2026-12-16 (Codex recheck PR 113, family 21, round 2 — the one-commit step made narrower): "fold into one commit only
// when: the branch name and HEAD are read in one git call and read again at the end with the same answer; the remote has
// no separate push URL (remote.<name>.pushurl unset) and the branch does not exist on it; --base equals the integration
// branch recorded for the task (git config sanad.integration, else task.json's base), else no fold. The ship page gives
// the upstream command on the path without the GitHub CLI too."
// Items: sanad.mjs:1959 (a checkout paired another branch's commit with the push destination), sanad.mjs:1925 (ls-remote
// asked the fetch URL while the push goes to another one), sanad.mjs:1911 (--base staging on a task recorded for
// develop), ship/SKILL.md:40 (no upstream command without gh). Temp folders; the remote is a bare repository: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-r2-one-commit-')));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
fs.writeFileSync(path.join(scratch, 'gitconfig'), '[user]\n\tname = t\n\temail = t@e.x\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(scratch, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', HOME: scratch, USERPROFILE: scratch, SANAD_STATE_DIR: path.join(scratch, 'state') });
const here = path.dirname(fileURLToPath(import.meta.url));
const sanad = await import(pathToFileURL(path.resolve(here, '..', 'scripts', 'sanad.mjs')).href);

const git = (cwd, args) => cp.execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).trim();
let repos = 0;
function fixture({ integration = 'staging' } = {}) {
  const dir = path.join(scratch, `r${++repos}`), repo = path.join(dir, 'repo'), bare = path.join(dir, 'origin.git');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(bare);
  git(bare, ['init', '-q', '--bare']);
  git(repo, ['init', '-q', '-b', 'staging']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'Fixture only.\n');
  git(repo, ['add', '--', 'README.md']); git(repo, ['commit', '-q', '-m', 'test: baseline']);
  git(repo, ['remote', 'add', 'origin', bare.replace(/\\/g, '/')]);
  git(repo, ['push', '-q', 'origin', 'staging']);
  git(repo, ['push', '-q', 'origin', 'staging:develop']);
  git(repo, ['fetch', '-q', 'origin']);
  if (integration) git(repo, ['config', 'sanad.integration', integration]);
  git(repo, ['checkout', '-q', '-b', 'feature/one']);
  fs.mkdirSync(path.join(repo, 'src'));
  for (let i = 1; i <= 3; i++) {
    fs.writeFileSync(path.join(repo, 'src', `a${i}.ts`), `export const step${i} = ${i};\n`);
    git(repo, ['add', '--', `src/a${i}.ts`]); git(repo, ['commit', '-q', '-m', i === 1 ? 'feat: one (T-42)' : `fix: step ${i}`]);
  }
  git(repo, ['branch', 'feature/two', 'staging']);
  return { repo, bare: bare.replace(/\\/g, '/'), top: git(repo, ['rev-parse', '--show-toplevel']).replace(/\\/g, '/') };
}
const ALLOW = { decision: 'allow', reason: '', checks: [], denied: [], asked: [] };
async function pushCheck(top, extra = [], guard = () => ALLOW) {
  const lines = [];
  const code = await sanad.pushCheck(['--repo', top, '--session-log', path.join(scratch, 'none.jsonl'), ...extra], (l) => lines.push(l), { guard });
  return { code, lines, text: lines.join('\n') };
}
const left = (text, why) => text.split('\n').filter((l) => /^PUSH CHECK: one commit — left as it is: /.test(l) && why.test(l));

test('[family 21, sanad.mjs:1959] HEAD that moves to another branch while push-check runs: no push command is handed over', async () => {
  const { repo, top } = fixture();
  let moved = false;
  const r = await pushCheck(top, ['--base', 'staging'], () => { if (!moved) { moved = true; git(repo, ['checkout', '-q', 'feature/two']); } return ALLOW; });
  assert.notEqual(r.code, 0, r.text);
  assert.doesNotMatch(r.text, /^PUSH COMMAND: /m, r.text);
  assert.match(r.text, /HEAD moved/, r.text);
});

// Codex fflow sanad.mjs:1956: a checkout after the last branch check but before the branch moves left the branch folded
// while push-check refused. The same end state, made certain here: HEAD leaves the branch once the fold is made (while the
// guard is asked on the new id). push-check refuses and puts the branch back on its old tip, so a refusal changes nothing.
test('[family 21, fflow sanad.mjs:1956] HEAD that leaves the branch after the fold: the branch is put back, no push command', async () => {
  const { repo, top } = fixture();
  const old = git(repo, ['rev-parse', 'HEAD']);
  let moved = false;
  const r = await pushCheck(top, ['--base', 'staging'], ({ command }) => {
    if (!moved && / push /.test(command) && !command.includes(old)) { moved = true; git(repo, ['checkout', '-q', 'feature/two']); }
    return ALLOW;
  });
  assert.match(r.text, /one commit — made/, r.text);
  assert.notEqual(r.code, 0, r.text);
  assert.doesNotMatch(r.text, /^PUSH COMMAND: /m, r.text);
  assert.equal(git(repo, ['rev-parse', 'refs/heads/feature/one']), old, `the branch is back on its old tip\n${r.text}`);
  assert.match(r.text, /feature\/one is back at [0-9a-f]{10}/, r.text);
});

// Round 3 (owner's rule): the push remote is origin with exactly one push URL; no remote has the branch; the base is the
// merge base with origin/<git config sanad.integration> only. Items: sanad.mjs:1937 (two URLs, the second has the
// branch), :1935 (--remote fork), :1934 (no integration setting: a task pointer chose the base).
const other = (dir, name) => { const b = path.join(dir, `${name}.git`); fs.mkdirSync(b); git(b, ['init', '-q', '--bare']); return b.replace(/\\/g, '/'); };

test('[family 21, round 3, :1937] origin with two push URLs is never folded', async () => {
  const { repo, top } = fixture();
  git(repo, ['remote', 'set-url', '--add', 'origin', other(path.dirname(repo), 'second')]);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head, r.text);
  assert.equal(left(r.text, /origin has 2 push URLs/).length, 1, r.text);
});

test('[family 21, round 3, :1935] another push remote, or another remote that has the branch: no fold', async () => {
  const a = fixture();
  const fork = other(path.dirname(a.repo), 'fork');
  git(a.repo, ['remote', 'add', 'fork', fork]); git(a.repo, ['push', '-q', 'fork', 'staging']); git(a.repo, ['fetch', '-q', 'fork']);
  const head = git(a.repo, ['rev-parse', 'HEAD']);
  const r = await pushCheck(a.top, ['--base', 'staging', '--remote', 'fork']);
  assert.equal(git(a.repo, ['rev-parse', 'HEAD']), head, r.text);
  assert.equal(left(r.text, /the push remote is fork, not origin/).length, 1, r.text);
  const b = fixture();
  const fork2 = other(path.dirname(b.repo), 'fork');
  git(b.repo, ['remote', 'add', 'fork', fork2]); git(b.repo, ['push', '-q', fork2, 'HEAD:refs/heads/feature/one']);
  const head2 = git(b.repo, ['rev-parse', 'HEAD']);
  const r2 = await pushCheck(b.top, ['--base', 'staging']);
  assert.equal(git(b.repo, ['rev-parse', 'HEAD']), head2, r2.text);
  assert.equal(left(r2.text, /fork already has feature\/one/).length, 1, r2.text);
});

// Owner audit (item 50): the base is the integration branch the push guard resolves (integration.mjs), never --base or a
// task pointer; with none saved, the first of staging, develop, dev that origin has; with none at all, no fold.
test('[family 21, round 3, :1934, item 50] the base is the integration branch the push guard resolves', async () => {
  const b = fixture({ integration: 'develop' });
  const r2 = await pushCheck(b.top, ['--base', 'staging']);
  assert.match(r2.text, /one commit — made: the 3 commits since the merge base with origin\/develop/, r2.text);
  assert.equal(r2.code, 0, r2.text);
  const c = fixture({ integration: '' });
  const r3 = await pushCheck(c.top);
  assert.match(r3.text, /one commit — made: the 3 commits since the merge base with origin\/staging/, `none saved: staging, found on origin\n${r3.text}`);
  const a = fixture({ integration: '' });
  for (const b2 of ['staging', 'develop']) git(a.repo, ['update-ref', '-d', `refs/remotes/origin/${b2}`]);
  const r = await pushCheck(a.top, ['--base', 'staging']);
  assert.equal(left(r.text, /no integration branch is saved .* or found on origin/).length, 1, r.text);
});

// Owner audit (item 50): a branch origin already has is folded above origin's tip only; nothing pushed is rewritten.
test('[family 21, round 3, item 50] a pushed branch: only the commits above origin\'s tip become one commit', async () => {
  const { repo, top } = fixture();
  const first = git(repo, ['rev-list', '--reverse', 'staging..HEAD']).split(/\r?\n/)[0];
  git(repo, ['push', '-q', 'origin', `${first}:refs/heads/feature/one`]);
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.match(r.text, /one commit — made: the 2 commits since origin's feature\/one \([0-9a-f]{10}, already pushed\)/, r.text);
  const one = git(repo, ['rev-parse', 'HEAD']);
  assert.equal(git(repo, ['rev-parse', `${one}^`]), first, 'the pushed commit stays, the one commit sits on it');
  assert.equal(r.code, 0, r.text);
  git(repo, ['push', '-q', 'origin', `${one}:refs/heads/feature/one`]);   // a plain fast-forward push, no force
  const other = fixture();
  git(other.repo, ['push', '-q', 'origin', 'staging:refs/heads/feature/one']);
  git(other.repo, ['commit', '-q', '--allow-empty', '-m', 'test: elsewhere']);
  const elsewhere = git(other.repo, ['rev-parse', 'HEAD']);
  git(other.repo, ['push', '-q', '-f', 'origin', `${elsewhere}:refs/heads/feature/one`]);
  git(other.repo, ['reset', '-q', '--hard', 'HEAD~1']);
  const r2 = await pushCheck(other.top, ['--base', 'staging']);
  assert.equal(left(r2.text, /origin has feature\/one at [0-9a-f]{10}, which is not in the history/).length, 1, r2.text);
});

// Owner audit (item 28): the owner's block is the push and the PR only; Sanad sets the upstream once the push landed.
test('[family 21, round 3, item 28] no upstream command is handed over; Sanad sets the upstream after the push', async () => {
  const { repo, top } = fixture();
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.equal(r.code, 0, r.text);
  assert.doesNotMatch(r.text, /UPSTREAM COMMAND/, r.text);
  const push = (r.text.match(/^PUSH COMMAND: git -C \S+ (push .+)$/m) || [])[1];
  git(repo, push.split(' '));
  assert.equal(sanad.upstreamAfterPush(top), `UPSTREAM: set — feature/one now tracks origin/feature/one, where your push of ${git(repo, ['rev-parse', 'HEAD']).slice(0, 10)} landed`);
  assert.equal(git(repo, ['rev-parse', '@{u}']), git(repo, ['rev-parse', 'HEAD']));
  assert.equal(sanad.upstreamAfterPush(top), '', 'once set, nothing more');
  // CI round 2 (Windows, `next` under a second): the check runs on every step, so it reads with one git process.
  const spawned = [];
  const real = cp.execFileSync;
  cp.execFileSync = function (...a) { spawned.push(a[1]); return real.apply(this, a); };
  try { assert.equal(sanad.upstreamAfterPush(top), ''); } finally { cp.execFileSync = real; }
  assert.equal(spawned.length, 1, JSON.stringify(spawned));
  // An upstream set to a ref that does not exist is no upstream (as `@{u}` reads it): set again to origin's ref.
  git(repo, ['config', 'branch.feature/one.merge', 'refs/heads/gone']);
  assert.match(sanad.upstreamAfterPush(top), /^UPSTREAM: set — feature\/one now tracks origin\/feature\/one/);
  // A detached HEAD names no branch: nothing is set.
  git(repo, ['config', '--unset', 'branch.feature/one.merge']);
  git(repo, ['switch', '-q', '--detach', 'HEAD']);
  assert.equal(sanad.upstreamAfterPush(top), '');
  git(repo, ['switch', '-q', 'feature/one']);
  const page = fs.readFileSync(path.resolve(here, '..', '..', 'ship', 'SKILL.md'), 'utf8');
  assert.doesNotMatch(page, /UPSTREAM COMMAND|upstream command/, 'the ship page hands over no upstream command');
});
