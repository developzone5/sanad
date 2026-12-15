// 2026-12-15 (owner, 1.5.0 item 50): "When Sanad hands the owner a push command instead of pushing itself, it first
// makes the PR's commits one commit as the "one commit per PR" rule says, so the command it hands over pushes a single
// commit. Test: a hand-over push on a branch with three commits gives a command for one commit with the same tree."
// `sanad.mjs push-check` hands the push command over, so it makes the one commit first (makeOneCommit). Here:
//  1. three commits on a new branch: push-check makes one commit with the same tree, the handed command pushes that
//     one commit, and the old tip is kept with the command that puts it back;
//  2. a branch already on the remote: only its new commits become one; the pushed commit is never rewritten;
//  3. the plain certain case only: uncommitted work, a merge among the new commits of a pushed branch, and one commit
//     are left as they are;
//  4. the push guard gives the same answer before and after (the tree is the same), and is asked on the one commit.
// Every folder is a fresh temp folder; SANAD_STATE_DIR points into it, so no real session or state folder is read or
// written. The "remote" is a bare repository in the same temp folder: no network.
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
// The printed command, run the way the owner runs it (git -C <folder> push -u <remote> <branch>).
function runHanded(command) {
  const words = command.split(' ');
  assert.deepEqual([words[0], words[1], words[3], words[4]], ['git', '-C', 'push', '-u'], command);
  git(words[2], words.slice(3));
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
  // The command the owner gets pushes exactly that one commit.
  assert.match(r.text, /^PUSH CHECK: ready — ask the owner once$/m);
  const command = commandOf(r.text);
  assert.equal(command, `git -C ${top} push -u origin feature/three`);
  runHanded(command);
  assert.equal(git(repo, ['rev-list', '--count', 'origin/staging..origin/feature/three']), '1', 'the remote got one commit');
  assert.equal(git(repo, ['rev-parse', 'origin/feature/three^{tree}']), oldTree, 'with the same tree');
  // The old tip is kept, with the one command that puts it back.
  assert.equal(git(repo, ['rev-parse', 'refs/sanad/before-one-commit/feature/three']), oldHead);
  assert.ok(r.lines.includes(`PUSH CHECK: the old commits are kept; to put them back: git -C ${top} reset --soft ${oldHead}`), r.text);
});

test('[item 50] the guard is asked about the one commit, and push-check run again changes nothing', async () => {
  const { repo, top } = fixture(3);
  const seen = [];
  const r = await pushCheck(top, ['--base', 'staging'], ({ command, cwd }) => { seen.push({ command, head: git(cwd, ['rev-parse', 'HEAD']) }); return ALLOW; });
  assert.equal(r.code, 0, r.text);
  const one = git(repo, ['rev-parse', 'HEAD']);
  assert.ok(seen.length >= 1 && seen.every((s) => s.head === one), JSON.stringify(seen));
  const again = await pushCheck(top, ['--base', 'staging']);
  assert.doesNotMatch(again.text, /one commit —/, again.text);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), one);
});

test('[item 50] without --base the commits are counted from the base the guard uses (staging here)', async () => {
  const { repo, top } = fixture(3);
  const r = await pushCheck(top);
  assert.match(r.text, /one commit — made: the 3 commits since the merge base with origin\/staging /, r.text);
  assert.equal(git(repo, ['rev-list', '--count', 'origin/staging..HEAD']), '1');
});

// ---- 2. a branch already on the remote ----------------------------------------------------------------------------

test('[item 50] a pushed branch: only the new commits become one, on top of the pushed one, which is never rewritten', async () => {
  const { repo, top } = fixture(4, { pushed: 1 });
  const pushed = git(repo, ['rev-parse', 'origin/feature/three']), oldTree = git(repo, ['rev-parse', 'HEAD^{tree}']);
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.match(r.text, /one commit — made: the 3 commits since origin\/feature\/three are now one commit [0-9a-f]{10}, with the same tree [0-9a-f]{10} and the message of [0-9a-f]{10} \("fix: step 2"\)/, r.text);
  assert.equal(git(repo, ['rev-parse', 'HEAD^']), pushed, 'the pushed commit is its parent');
  assert.equal(git(repo, ['rev-parse', 'HEAD^{tree}']), oldTree);
  runHanded(commandOf(r.text));   // a plain push, no force: the remote moves on by one commit
  assert.equal(git(repo, ['rev-list', '--count', `${pushed}..origin/feature/three`]), '1');
});

// ---- 3. everything else is left as it is ------------------------------------------------------------------------

test('[item 50] uncommitted work: nothing is folded in, and push-check says why', async () => {
  const { repo, top } = fixture(3);
  const head = git(repo, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(repo, 'src', 'later.ts'), 'export const later = 1;\n');
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.ok(r.lines.includes('PUSH CHECK: one commit — left as it is: 3 commits since the merge base with origin/staging, and the work tree has uncommitted or untracked work: commit or put it aside first, then run push-check again'), r.text);
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
});

test('[item 50] a merge among the new commits of a pushed branch is left as it is', async () => {
  const { repo, top } = fixture(2, { pushed: 1 });
  git(repo, ['checkout', '-q', 'staging']);
  fs.writeFileSync(path.join(repo, 'NEWS.md'), 'News.\n');
  git(repo, ['add', '--', 'NEWS.md']); git(repo, ['commit', '-q', '-m', 'docs: news']); git(repo, ['push', '-q', 'origin', 'staging']);
  git(repo, ['checkout', '-q', 'feature/three']);
  git(repo, ['merge', '-q', '--no-edit', 'staging']);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const r = await pushCheck(top, ['--base', 'staging']);
  assert.match(r.text, /^PUSH CHECK: one commit — left as it is: 3 new commits on origin\/feature\/three, and one is a merge commit: one plain commit in their place would drop the merge$/m, r.text);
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
  const ask = () => sanad.askPushGuard({ command: `git -C ${top} push -u origin feature/three`, cwd: top, transcriptPath: log });
  const before = ask();
  const lines = [];
  assert.equal(typeof sanad.makeOneCommit, 'function', 'sanad.mjs makes the PR one commit before it hands the push over');
  await sanad.pushCheck(['--repo', top, '--base', 'staging', '--session-log', log], (l) => lines.push(l));
  assert.match(lines.join('\n'), /one commit — made: the 3 commits/);
  const after = ask();
  assert.equal(after.decision, before.decision, `${before.reason}\n---\n${after.reason}`);
  assert.equal(after.reason, before.reason);
  assert.equal(after.decision, 'deny', 'no review yet: the guard still refuses, as it did for the three commits');
});

// ---- the page ---------------------------------------------------------------------------------------------------

test('[item 50] the ship page says push-check makes the one commit before the owner is asked', () => {
  const page = fs.readFileSync(path.resolve(here, '..', '..', 'ship', 'SKILL.md'), 'utf8');
  assert.match(page, /push-check[^\n]*makes the PR's commits one commit[^\n]*same tree/);
});
