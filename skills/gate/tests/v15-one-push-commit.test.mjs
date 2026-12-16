// 2026-12-15 (owner, 1.5.0 item 50): "When Sanad hands the owner a push command instead of pushing itself, it first
// makes the PR's commits one commit as the "one commit per PR" rule says, so the command it hands over pushes a single
// commit. Test: a hand-over push on a branch with three commits gives a command for one commit with the same tree."
// `sanad.mjs push-check` hands the push command over, so it makes the one commit first (makeOneCommit). Here:
//  1. three commits on a new branch: push-check makes one commit with the same tree, the handed command pushes that
//     one commit, and the old tip is kept with the command that puts it back;
//  2. a branch already on origin (owner audit, item 50): only the commits above origin's tip are folded, by origin's own
//     answer; another push remote, or a remote that does not answer, leaves it as it is;
//  3. the plain certain case only: no integration branch, uncommitted work, a merge among the new commits, and one commit
//     are left as they are;
//  4. the push guard is asked on the current HEAD first (nothing is folded while it does not say ready), gives the same
//     answer before and after (the tree is the same), and is asked on the one commit.
// Every folder is a fresh temp folder; SANAD_STATE_DIR points into it, so no real session or state folder is read or
// written. The "remote" is a bare repository in the same temp folder: no network.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-one-commit-')));
process.env.SANAD_STATE_DIR = path.join(scratch, 'state');
fs.mkdirSync(process.env.SANAD_STATE_DIR, { recursive: true });
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.resolve(here, '..', 'scripts');
const sanad = await import(pathToFileURL(path.join(SCRIPTS, 'sanad.mjs')).href);
const { runCommand } = await import(pathToFileURL(path.join(SCRIPTS, 'evidence.mjs')).href);

const git = (cwd, args) => cp.execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).trim();
let repos = 0;
/** A repository with staging on a bare remote, and a feature branch with `count` commits (src/a1.ts, src/a2.ts, ...). */
function fixture(count, { pushed = 0 } = {}) {
  const dir = path.join(scratch, `r${++repos}`), repo = path.join(dir, 'repo'), bare = path.join(dir, 'origin.git');
  fs.mkdirSync(repo, { recursive: true }); fs.mkdirSync(bare);
  git(bare, ['init', '-q', '--bare']);
  git(repo, ['init', '-q']);
  git(repo, ['symbolic-ref', 'HEAD', 'refs/heads/staging']);
  git(repo, ['config', 'user.name', 'developzone5']); git(repo, ['config', 'user.email', '65265330+developzone5@users.noreply.github.com']);
  git(repo, ['config', 'core.autocrlf', 'false']); git(repo, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'Fixture only.\n');
  git(repo, ['add', '--', 'README.md']); git(repo, ['commit', '-q', '-m', 'test: baseline']);
  git(repo, ['remote', 'add', 'origin', bare.replace(/\\/g, '/')]);
  git(repo, ['push', '-q', 'origin', 'staging']);
  git(repo, ['config', 'sanad.integration', 'staging']);   // round 2 (family 21): --base must be the recorded integration branch
  git(repo, ['checkout', '-q', '-b', 'feature/three']);
  fs.mkdirSync(path.join(repo, 'src'));
  for (let i = 1; i <= count; i++) {
    fs.writeFileSync(path.join(repo, 'src', `a${i}.ts`), `export const step${i} = ${i};\n`);
    git(repo, ['add', '--', `src/a${i}.ts`]);
    git(repo, ['commit', '-q', '-m', i === 1 ? 'feat: show the teacher materials (T-42)\n\nWhy: the page was empty.' : `fix: step ${i}`]);
    if (i === pushed) git(repo, ['push', '-q', '-u', 'origin', 'feature/three']);
  }
  return { repo, top: git(repo, ['rev-parse', '--show-toplevel']).replace(/\\/g, '/') };
}
const ALLOW = { decision: 'allow', reason: '', checks: [], denied: [], asked: [] };
async function pushCheck(top, extra = [], guard = () => ALLOW) {
  const lines = [];
  assert.equal(typeof sanad.makeOneCommit, 'function', 'sanad.mjs makes the PR one commit before it hands the push over');
  const code = await sanad.pushCheck(['--repo', top, '--session-log', path.join(scratch, 'none.jsonl'), ...extra], (l) => lines.push(l), { guard });
  return { code, lines, text: lines.join('\n') };
}
const commandOf = (text) => (text.match(/^PUSH COMMAND: (.+)$/m) || [])[1];
const leftAsIs = (text) => text.split('\n').filter((l) => l.startsWith('PUSH CHECK: one commit — left as it is: '));
// 2026-12-16 (Codex review PR 113, family 21): the handed push pushes the commit id the guard judged
// (git -C <folder> push <remote> <id>:refs/heads/<branch>). Owner audit (item 28): no upstream command is handed over;
// Sanad sets the upstream the PR check reads itself once the push landed (sanad.mjs upstreamAfterPush).
function runHanded(text, top) {
  const push = commandOf(text).split(' ');
  assert.deepEqual([push[0], push[1], push[3], push.length], ['git', '-C', 'push', 6], push.join(' '));
  assert.match(push[5], /^[0-9a-f]{40,64}:refs\/heads\/\S+$/, push.join(' '));
  assert.doesNotMatch(text, /^UPSTREAM COMMAND: /m, text);
  git(push[2], push.slice(3));
  sanad.upstreamAfterPush(top);   // sets it when none is set yet (a branch pushed with -u before already has one)
  assert.equal(git(top, ['rev-parse', '@{u}']), push[5].split(':')[0], 'the upstream the PR check reads is the pushed commit');
}

// ---- 1. the owner's test ----------------------------------------------------------------------------------------

test('[item 50] a hand-over push on a branch with three commits gives a command for one commit with the same tree', async () => {
  const { repo, top } = fixture(3);
  const oldHead = git(repo, ['rev-parse', 'HEAD']), oldTree = git(repo, ['rev-parse', 'HEAD^{tree}']);
  assert.equal(git(repo, ['rev-list', '--count', 'origin/staging..HEAD']), '3');
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /^PUSH CHECK: one commit — made: the 3 commits since the merge base with origin\/staging are now one commit [0-9a-f]{10}, with the same tree [0-9a-f]{10} and the message of [0-9a-f]{10} \("feat: show the teacher materials \(T-42\)"\); the push sends this one commit$/m);
  assert.equal(git(repo, ['rev-list', '--count', 'origin/staging..HEAD']), '1', 'one commit on the base');
  assert.equal(git(repo, ['rev-parse', 'HEAD^{tree}']), oldTree, 'the same tree');
  assert.equal(git(repo, ['rev-parse', 'HEAD^']), git(repo, ['rev-parse', 'origin/staging']), 'on the base');
  assert.equal(git(repo, ['log', '-1', '--format=%B']).trim(), 'feat: show the teacher materials (T-42)\n\nWhy: the page was empty.', 'the first commit\'s whole message');
  assert.equal(git(repo, ['log', '-1', '--format=%an <%ae>']), 'developzone5 <65265330+developzone5@users.noreply.github.com>', 'the developer\'s own identity');
  assert.equal(git(repo, ['status', '--porcelain']), '', 'nothing left uncommitted');
  // The command the owner gets pushes exactly that one commit, by its id (family 21); Sanad sets the upstream (item 28).
  assert.match(r.text, /^PUSH CHECK: ready — ask the owner once$/m);
  const one = git(repo, ['rev-parse', 'HEAD']);
  assert.equal(commandOf(r.text), `git -C ${top} push origin ${one}:refs/heads/feature/three`);
  runHanded(r.text, top);
  assert.equal(git(repo, ['rev-list', '--count', 'origin/staging..origin/feature/three']), '1', 'the remote got one commit');
  assert.equal(git(repo, ['rev-parse', 'origin/feature/three^{tree}']), oldTree, 'with the same tree');
  assert.equal(git(repo, ['rev-parse', '@{u}']), one, 'the upstream is set, on that one commit');
  // The old tip is kept, with the one command that puts it back.
  assert.equal(git(repo, ['rev-parse', 'refs/sanad/before-one-commit/feature/three']), oldHead);
  assert.ok(r.lines.includes(`PUSH CHECK: the old commits are kept; to put them back: git -C ${top} reset --soft ${oldHead}`), r.text);
});

test('[item 50] the guard is asked about the one commit, and push-check run again changes nothing', async () => {
  const { repo, top } = fixture(3);
  const old = git(repo, ['rev-parse', 'HEAD']);
  const seen = [];
  const r = await pushCheck(top, ['--base', 'staging'], ({ command, cwd }) => { seen.push({ command, head: git(cwd, ['rev-parse', 'HEAD']) }); return ALLOW; });
  assert.equal(r.code, 0, r.text);
  const one = git(repo, ['rev-parse', 'HEAD']);
  // 2026-12-16 (Codex review PR 113, family 21): the guard is asked first on the current HEAD (nothing is folded until it
  // says ready there), then again on the one commit; the last answer, the one the handed command rests on, is on that id.
  const pushes = seen.filter((s) => / push /.test(s.command));
  assert.ok(pushes.length >= 2, JSON.stringify(seen));
  assert.ok(pushes[0].command.includes(`${old}:refs/heads/feature/three`) && pushes[0].head === old, JSON.stringify(seen));
  const last = pushes[pushes.length - 1];
  assert.ok(last.command.includes(`${one}:refs/heads/feature/three`) && last.head === one, JSON.stringify(seen));
  const again = await pushCheck(top, ['--base', 'staging']);
  assert.doesNotMatch(again.text, /one commit —/, again.text);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), one);
});

// Owner audit (item 50): the base is the integration branch the push guard itself resolves (integration.mjs integrationOf:
// the saved branch, else the first of staging, develop, dev on origin); with none at all nothing is folded, and the push
// of the current id is still handed over.
test('[item 50] with no integration branch saved or on origin nothing is folded: there is no other base', async () => {
  const { repo, top } = fixture(3);
  git(repo, ['config', '--unset', 'sanad.integration']);
  git(repo, ['update-ref', '-d', 'refs/remotes/origin/staging']);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const r = await pushCheck(top);
  assert.deepEqual(leftAsIs(r.text), ['PUSH CHECK: one commit — left as it is: no integration branch is saved (git config sanad.integration) or found on origin: the base of the one commit is not certain'], r.text);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
  assert.equal(commandOf(r.text), `git -C ${top} push origin ${head}:refs/heads/feature/three`);
});

// ---- 2. a branch already on the remote ----------------------------------------------------------------------------
// Owner audit (item 50): what origin already has is never rewritten. Only the commits above origin's tip become one commit,
// on top of the pushed one, so the handed push stays a plain fast-forward. origin's own answer (git ls-remote) decides,
// with or without a tracking ref or an upstream setting.

test('[item 50] a pushed branch with a tracking ref: only the commits above origin\'s tip become one; the pushed commit is never rewritten', async () => {
  const { repo, top } = fixture(4, { pushed: 1 });
  const pushed = git(repo, ['rev-parse', 'origin/feature/three']), tree = git(repo, ['rev-parse', 'HEAD^{tree}']);
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.deepEqual(leftAsIs(r.text), [], r.text);
  assert.match(r.text, /^PUSH CHECK: one commit — made: the 3 commits since origin's feature\/three \([0-9a-f]{10}, already pushed\) are now one commit /m, r.text);
  const one = git(repo, ['rev-parse', 'HEAD']);
  assert.equal(git(repo, ['rev-parse', `${one}^`]), pushed, 'the one commit sits on the pushed commit');
  assert.equal(git(repo, ['rev-parse', 'HEAD^{tree}']), tree);
  runHanded(r.text, top);   // a plain push, no force: the remote moves on to the one commit
  assert.equal(git(repo, ['rev-parse', 'origin/feature/three']), one);
});

test('[item 50] a branch the remote has, with no tracking ref and no upstream setting: origin\'s own answer keeps the pushed commit (git ls-remote)', async () => {
  const { repo, top } = fixture(3, { pushed: 1 });
  const pushed = git(repo, ['rev-parse', 'origin/feature/three']);
  git(repo, ['update-ref', '-d', 'refs/remotes/origin/feature/three']);
  git(repo, ['branch', '--unset-upstream', 'feature/three']);
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.match(r.text, /^PUSH CHECK: one commit — made: the 2 commits since origin's feature\/three \([0-9a-f]{10}, already pushed\)/m, r.text);
  assert.equal(git(repo, ['rev-parse', 'HEAD^']), pushed, 'the pushed commit is never rewritten');
});

// Round 3 (owner's rule): only the remotes' own answer says "pushed"; an upstream setting alone is no push.
test('[item 50] a branch with only an upstream setting (never pushed) is folded', async () => {
  const { repo, top } = fixture(3);
  git(repo, ['config', 'branch.feature/three.remote', 'origin']);
  git(repo, ['config', 'branch.feature/three.merge', 'refs/heads/feature/three']);
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.match(r.text, /one commit — made: the 3 commits/, r.text);
});

test('[item 50] a remote that does not answer whether it has the branch: left as it is', async () => {
  const { repo, top } = fixture(3);
  const head = git(repo, ['rev-parse', 'HEAD']);
  // Round 3 (owner's rule): the push goes to origin only, and every remote is asked whether it has the branch.
  const r = await pushCheck(top, ['--base', 'staging', '--remote', 'nowhere']);
  assert.deepEqual(leftAsIs(r.text), ['PUSH CHECK: one commit — left as it is: the push remote is nowhere, not origin'], r.text);
  git(repo, ['remote', 'add', 'nowhere', path.join(path.dirname(repo), 'no-such-remote.git').replace(/\\/g, '/')]);
  const r2 = await pushCheck(top, ['--base', 'staging']);
  assert.deepEqual(leftAsIs(r2.text), ['PUSH CHECK: one commit — left as it is: nowhere did not answer whether it has feature/three (git ls-remote)'], r2.text);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
});

// ---- 3. everything else is left as it is ------------------------------------------------------------------------

test('[item 50] uncommitted work: nothing is folded in, and push-check says why', async () => {
  const { repo, top } = fixture(3);
  const head = git(repo, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(repo, 'src', 'later.ts'), 'export const later = 1;\n');
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.ok(r.lines.includes('PUSH CHECK: one commit — left as it is: 3 commits since the merge base with origin/staging, and the work tree has uncommitted or untracked work (or its state cannot be read): commit or put it aside first, then run push-check again'), r.text);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
});

// 2026-12-16 (Codex review PR 113, family 21): a pushed branch is now left as it is for being pushed, so the merge is shown
// on a branch never pushed, where the merge alone stops the fold; the range is counted from the task's base.
test('[item 50] a merge among the new commits is left as it is', async () => {
  const { repo, top } = fixture(2);
  git(repo, ['checkout', '-q', 'staging']);
  fs.writeFileSync(path.join(repo, 'NEWS.md'), 'News.\n');
  git(repo, ['add', '--', 'NEWS.md']); git(repo, ['commit', '-q', '-m', 'docs: news']); git(repo, ['push', '-q', 'origin', 'staging']);
  git(repo, ['checkout', '-q', 'feature/three']);
  git(repo, ['merge', '-q', '--no-edit', 'staging']);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.deepEqual(leftAsIs(r.text), ['PUSH CHECK: one commit — left as it is: 3 commits since the merge base with origin/staging, and one is a merge commit (or the range cannot be read): one plain commit in their place would drop the merge'], r.text);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
});

test('[item 50] one commit: nothing is changed and nothing is said', async () => {
  const { repo, top } = fixture(1);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.equal(r.code, 0, r.text);
  assert.doesNotMatch(r.text, /one commit —/);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
  assert.throws(() => git(repo, ['rev-parse', '--verify', '--quiet', 'refs/sanad/before-one-commit/feature/three']), 'no old tip is kept: nothing was changed');
});

// ---- 4. the push guard's answer does not change -----------------------------------------------------------------

test('[item 50] the real push guard answers the same for the three commits and for the one commit', async () => {
  const { repo, top } = fixture(3);
  const check = await runCommand({ executable: process.execPath, args: ['--check', 'src/a1.ts'], cwd: repo, outputRoot: path.join(scratch, 'checks') });
  assert.equal(check.status, 'passed', JSON.stringify(check));
  const msg = (role, content) => ({ type: role, message: { role, content } });
  const log = path.join(scratch, 'session-real.jsonl');
  const evidence = 'node ' + path.join(SCRIPTS, 'evidence.mjs').replace(/\\/g, '/');
  fs.writeFileSync(log, [
    msg('assistant', [{ type: 'tool_use', id: 'edit', name: 'Edit', input: { file_path: path.join(repo, 'src', 'a1.ts'), old_string: 'step1', new_string: 'step1' } }]),
    msg('user', [{ type: 'tool_result', tool_use_id: 'edit', content: 'File edited successfully.', is_error: false }]),
    msg('assistant', [{ type: 'tool_use', id: 'bound', name: 'Bash', input: { command: `${evidence} --spec fixture.json` } }]),
    msg('user', [{ type: 'tool_result', tool_use_id: 'bound', content: 'CHECK_COMPLETED ' + JSON.stringify(check), is_error: false }]),
  ].map((e) => JSON.stringify(e)).join('\n') + '\n');
  // 2026-12-16 (Codex review PR 113, family 21): the guard judges the push of one commit id (the handed command), and the
  // branch is folded only after the guard already says ready on the current HEAD.
  const ask = (id) => sanad.askPushGuard({ command: `git -C ${top} push origin ${id}:refs/heads/feature/three`, cwd: top, transcriptPath: log });
  const old = git(repo, ['rev-parse', 'HEAD']);
  const before = ask(old);
  assert.equal(before.decision, 'deny', 'no review yet: the real guard refuses the three commits');
  // The real guard does not say ready: nothing is folded (a change that is not ready is never rewritten first).
  const lines = [];
  assert.equal(typeof sanad.makeOneCommit, 'function', 'sanad.mjs makes the PR one commit before it hands the push over');
  await sanad.pushCheck(['--repo', top, '--base', 'staging', '--session-log', log], (l) => lines.push(l));
  assert.deepEqual(leftAsIs(lines.join('\n')), ['PUSH CHECK: one commit — left as it is: the push guard does not say ready on this commit yet: run the checks below on it, then push-check again'], lines.join('\n'));
  assert.equal(git(repo, ['rev-parse', 'HEAD']), old);
  // Folded where the guard says ready (a stand-in), the real guard answers the one commit as it answered the three.
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.match(r.text, /one commit — made: the 3 commits/, r.text);
  const one = git(repo, ['rev-parse', 'HEAD']);
  assert.notEqual(one, old);
  const after = ask(one);
  assert.equal(after.decision, before.decision, `${before.reason}\n---\n${after.reason}`);
  // The same reason, but for the commit id each push names.
  const plain = (text, id) => text.split(id).join('<id>').split(id.slice(0, 10)).join('<id>').split(id.slice(0, 7)).join('<id>');
  assert.equal(plain(after.reason, one), plain(before.reason, old));
});

// ---- the page ---------------------------------------------------------------------------------------------------

test('[item 50] the ship page says push-check makes the one commit before the owner is asked', () => {
  const page = fs.readFileSync(path.resolve(here, '..', '..', 'ship', 'SKILL.md'), 'utf8');
  assert.match(page, /push-check[^\n]*makes the PR's commits one commit[^\n]*same tree/);
});
