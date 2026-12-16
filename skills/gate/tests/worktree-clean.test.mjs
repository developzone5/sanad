// worktree-clean.mjs through `sanad.mjs clean` (2026-12-08, owner, install-scope part 5): "a merged task cleans up after
// itself". Real temp git repositories: a bare "origin", a main clone, real `git worktree add`, real merges and squash merges,
// and the tool's own `git worktree remove`. The task records live in this test's own state folder.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTaskDir } from '../scripts/notes-dir.mjs';
import { STEPS, render, q, GATE_DIR } from '../scripts/steps.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sanad = path.join(here, '..', 'scripts', 'sanad.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-clean-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// No setting of this machine plays a part (an owner's sanad.integration would change the target), and the task records
// are written to this test's own state folder, never to the machine's.
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_STATE_DIR: path.join(root, 'state') });
for (const who of ['AUTHOR', 'COMMITTER']) { process.env[`GIT_${who}_NAME`] = 'Fixture'; process.env[`GIT_${who}_EMAIL`] = 'fixture@example.invalid'; }

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const slash = (p) => p.replace(/\\/g, '/');
let n = 0;

// A bare origin and a main clone with one pushed commit on main.
function repoWithOrigin() {
  const dir = path.join(root, `r${++n}`);
  const origin = path.join(dir, 'origin.git'), main = path.join(dir, 'main');
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'init', '-q', '-b', 'main', main);
  fs.writeFileSync(path.join(main, 'README.md'), 'base\n');
  git(main, 'add', '-A'); git(main, 'commit', '-qm', 'base');
  git(main, 'remote', 'add', 'origin', origin);
  git(main, 'push', '-q', '-u', 'origin', 'main');
  return { dir, origin, main };
}

// A task worktree on feat/<name> from origin/<from>: one commit, pushed with its upstream, and a Sanad task record.
function taskTree(fx, name, { record = true, commit = true, from = 'main' } = {}) {
  const wt = path.join(fx.dir, `wt-${name}`), branch = `feat/${name}`;
  git(fx.main, 'worktree', 'add', '-q', '-b', branch, wt, `origin/${from}`);
  if (commit) {
    fs.writeFileSync(path.join(wt, `${name}.txt`), `${name}\n`);
    git(wt, 'add', '-A'); git(wt, 'commit', '-qm', `work ${name}`);
    git(wt, 'push', '-q', '-u', 'origin', branch);
  }
  if (record) { const notes = path.join(fx.dir, `notes-${name}`); fs.mkdirSync(notes); setTaskDir(wt, notes); }
  return { wt, branch };
}

// The owner squashes every PR: one commit on main with the branch's whole change.
function squashMerge(fx, branch, into = 'main') {
  git(fx.main, 'checkout', '-q', into);
  git(fx.main, 'merge', '-q', '--squash', branch);
  git(fx.main, 'commit', '-qm', `squash ${branch}`);
  git(fx.main, 'push', '-q', 'origin', into);
}
function plainMerge(fx, branch) {
  git(fx.main, 'merge', '-q', '--no-ff', '-m', `merge ${branch}`, branch);
  git(fx.main, 'push', '-q', 'origin', 'main');
}

// `node sanad.mjs clean <args>`, run from `cwd` (by default a folder outside every worktree).
function clean(args, cwd = root) {
  const r = spawnSync(process.execPath, [sanad, 'clean', ...args], { cwd, encoding: 'utf8', windowsHide: true, env: process.env });
  return { code: r.status, lines: String(r.stdout || '').split(/\r?\n/).filter(Boolean), err: String(r.stderr || '') };
}
const branchExists = (fx, branch) => git(fx.main, 'branch', '--list', branch) !== '';
const listed = (fx, wt) => git(fx.main, 'worktree', 'list', '--porcelain').split(/\r?\n/).includes(`worktree ${slash(wt)}`);

// "When it is, the tool removes the task's worktree and its local branch with one command each and full paths, and says so
// in one line." Case (a): a merged clean worktree, squash-merged into origin/main.
test('(a) a squash-merged clean task worktree is removed with its branch, in one CLEANED line', () => {
  const fx = repoWithOrigin();
  const { wt, branch } = taskTree(fx, 'a');
  squashMerge(fx, branch);
  const r = clean(['--task', '--repo', wt]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.lines, [`CLEANED: removed ${slash(wt)} and branch feat/a — merged into origin/main`]);
  assert.equal(fs.existsSync(wt), false);
  assert.equal(listed(fx, wt), false);
  assert.equal(branchExists(fx, branch), false);
});

// "a merged clean worktree is removed" — case (b): the same with a plain merge.
test('(b) a plainly merged clean task worktree is removed with its branch', () => {
  const fx = repoWithOrigin();
  const { wt, branch } = taskTree(fx, 'b');
  plainMerge(fx, branch);
  const r = clean(['--task', '--repo', wt]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.lines, [`CLEANED: removed ${slash(wt)} and branch feat/b — merged into origin/main`]);
  assert.equal(fs.existsSync(wt), false);
  assert.equal(branchExists(fx, branch), false);
});

// "It never removes a worktree whose branch is not merged ... then it says in one line why it kept it." Case (c).
test('(c) an unmerged task worktree is kept: not merged into origin/main yet', () => {
  const fx = repoWithOrigin();
  const { wt, branch } = taskTree(fx, 'c');
  const r = clean(['--task', '--repo', wt]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.lines, [`KEPT: ${slash(wt)} (feat/c) — not merged into origin/main yet`]);
  assert.equal(fs.existsSync(path.join(wt, 'c.txt')), true);
  assert.equal(branchExists(fx, branch), true);
});

// "... or one with uncommitted or unpushed work". Case (d): merged, but an untracked file is in it.
test('(d) a merged task worktree with uncommitted work is kept: uncommitted', () => {
  const fx = repoWithOrigin();
  const { wt, branch } = taskTree(fx, 'd');
  squashMerge(fx, branch);
  fs.writeFileSync(path.join(wt, 'draft.txt'), 'not committed\n');
  const r = clean(['--task', '--repo', wt]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.lines, [`KEPT: ${slash(wt)} (feat/d) — uncommitted work: 1 file(s) changed or untracked (merged into origin/main)`]);
  assert.equal(fs.readFileSync(path.join(wt, 'draft.txt'), 'utf8'), 'not committed\n');
  assert.equal(branchExists(fx, branch), true);
});

// "... or one with uncommitted or unpushed work". Case (e): merged, then a commit that was never pushed.
test('(e) a task worktree with an unpushed commit after its merge is kept: unpushed', () => {
  const fx = repoWithOrigin();
  const { wt, branch } = taskTree(fx, 'e');
  squashMerge(fx, branch);
  fs.writeFileSync(path.join(wt, 'later.txt'), 'after the merge\n');
  git(wt, 'add', '-A'); git(wt, 'commit', '-qm', 'after the merge');
  const r = clean(['--task', '--repo', wt]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.lines, [`KEPT: ${slash(wt)} (feat/e) — unpushed work: 1 commit(s) not on origin/feat/e (not merged into origin/main)`]);
  assert.equal(fs.existsSync(path.join(wt, 'later.txt')), true);
  assert.equal(branchExists(fx, branch), true);
});

// "A command "sanad.mjs clean" does the same for every older Sanad worktree of the repo and lists what it removed and what
// it kept." Case (f): a worktree with no Sanad task record is never touched and never listed.
test('(f) clean lists what it removed and what it kept, and the count line; a non-Sanad worktree is not touched', () => {
  const fx = repoWithOrigin();
  const merged = taskTree(fx, 'f1');
  const open = taskTree(fx, 'f2');
  const other = taskTree(fx, 'f3', { record: false });
  const locked = taskTree(fx, 'f4');
  for (const t of [merged, other, locked]) squashMerge(fx, t.branch);
  git(fx.main, 'worktree', 'lock', locked.wt);
  const r = clean(['--repo', fx.main]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual([...r.lines.slice(0, -1)].sort(), [
    `CLEANED: removed ${slash(merged.wt)} and branch feat/f1 — merged into origin/main`,
    `KEPT: ${slash(open.wt)} (feat/f2) — not merged into origin/main yet`,
    `KEPT: ${slash(locked.wt)} (feat/f4) — locked: unlock it first (git worktree unlock)`,
  ].sort());
  assert.equal(r.lines[r.lines.length - 1], 'CLEAN: 1 removed, 2 kept');
  assert.equal(fs.existsSync(merged.wt), false);
  assert.equal(branchExists(fx, merged.branch), false);
  for (const t of [open, other, locked]) { assert.equal(fs.existsSync(t.wt), true, t.wt); assert.equal(branchExists(fx, t.branch), true, t.branch); }
  // A wrong option is a usage error: exit 2, and nothing is printed on stdout.
  const bad = clean(['--repo', fx.main, '--nope']);
  assert.equal(bad.code, 2);
  assert.deepEqual(bad.lines, []);
  assert.match(bad.err, /Usage: sanad\.mjs clean \[--task\] \[--repo <repo>\] \[--keep <worktree>\]/);
});

// "The after-push step checks with git whether the task's branch is merged into origin/main." Case (g): the step prints the
// command, as a command line of its own, for the task's repository.
test('(g) the after-push step prints the clean --task command for the task repository', () => {
  const c = { gate: '/g', repo: '/r/my repo', notes: '/n', base: 'origin/staging', engine: 'claude', sides: [] };
  const text = render([STEPS.find((s) => s.id === 'after-push')], c, {}).join('\n');
  assert.match(text, /^ {2}\$ node \/g\/sanad\.mjs clean --task --repo '\/r\/my repo'$/m);
  assert.match(text, /^ {2}git says whether the branch is merged: merged, it removes this worktree and its branch; not yet, it keeps them and says why in one line$/m);
});

// "the task's session usually runs inside it": a merged worktree the command runs in is kept, with the full command to run
// from the main checkout; that command, run there, removes it.
test('(h) a merged worktree the session runs in is kept with the command to run from the main checkout', () => {
  const fx = repoWithOrigin();
  const { wt, branch } = taskTree(fx, 'h');
  squashMerge(fx, branch);
  const inside = clean(['--task', '--repo', wt], wt);
  assert.equal(inside.code, 0, inside.err);
  assert.deepEqual(inside.lines, [`KEPT: ${slash(wt)} (feat/h) — merged into origin/main, but the session runs in it: run this from the main checkout: cd ${q(slash(fx.main))} && node ${q(`${GATE_DIR}/sanad.mjs`)} clean --task --repo ${q(slash(wt))}`]);
  assert.equal(fs.existsSync(wt), true);
  const fromMain = clean(['--task', '--repo', wt], fx.main);
  assert.deepEqual(fromMain.lines, [`CLEANED: removed ${slash(wt)} and branch feat/h — merged into origin/main`]);
  assert.equal(fs.existsSync(wt), false);
});

// A task that has not committed yet sits on the target's own commit: the ancestor test alone would call it merged.
test('(i) a task worktree with no commit of its own yet is kept', () => {
  const fx = repoWithOrigin();
  const { wt, branch } = taskTree(fx, 'i', { commit: false });
  const r = clean(['--task', '--repo', wt]);
  assert.deepEqual(r.lines, [`KEPT: ${slash(wt)} (feat/i) — no commit of its own yet: the branch has not moved since it was made`]);
  assert.equal(fs.existsSync(wt), true);
  assert.equal(branchExists(fx, branch), true);
});

// Review (2026-12-08, Codex): git worktree remove deletes ignored files too. An ignored file (a local .env) keeps the
// worktree; an ignored folder of build output does not.
test('(k) a merged worktree with an ignored file is kept; one with only an ignored build folder is removed', () => {
  const fx = repoWithOrigin();
  const env = taskTree(fx, 'k1'), build = taskTree(fx, 'k2');
  // Each branch adds an ignore list of its own (the same file on both would make the second squash hold less than its branch).
  for (const [t, file, text] of [[env, '.gitignore', '.env\n'], [build, 'app/.gitignore', 'node_modules/\n']]) {
    fs.mkdirSync(path.dirname(path.join(t.wt, file)), { recursive: true });
    fs.writeFileSync(path.join(t.wt, file), text);
    git(t.wt, 'add', '-A'); git(t.wt, 'commit', '-qm', 'ignore list'); git(t.wt, 'push', '-q');
    squashMerge(fx, t.branch);
  }
  fs.writeFileSync(path.join(env.wt, '.env'), 'SECRET=only-here\n');
  fs.mkdirSync(path.join(build.wt, 'app', 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(build.wt, 'app', 'node_modules', 'x', 'index.js'), '\n');
  const kept = clean(['--task', '--repo', env.wt]);
  assert.deepEqual(kept.lines, [`KEPT: ${slash(env.wt)} (feat/k1) — ignored file(s) only here: .env (merged into origin/main)`]);
  assert.equal(fs.readFileSync(path.join(env.wt, '.env'), 'utf8'), 'SECRET=only-here\n');
  assert.equal(branchExists(fx, env.branch), true);
  const gone = clean(['--task', '--repo', build.wt]);
  assert.deepEqual(gone.lines, [`CLEANED: removed ${slash(build.wt)} and branch feat/k2 — merged into origin/main`]);
});

// Review (2026-12-08, Codex): the squash test keeps spaces. A branch that adds "A B" is not merged by a commit on main
// that adds "AB" at the same place.
test('(l) a branch whose change differs from a main commit only in spaces is not merged', () => {
  const fx = repoWithOrigin();
  const { wt, branch } = taskTree(fx, 'l', { commit: false });
  fs.writeFileSync(path.join(wt, 'say.js'), 'export const s = "A B";\n');
  git(wt, 'add', '-A'); git(wt, 'commit', '-qm', 'say A B'); git(wt, 'push', '-q', '-u', 'origin', branch);
  fs.writeFileSync(path.join(fx.main, 'say.js'), 'export const s = "AB";\n');
  git(fx.main, 'add', '-A'); git(fx.main, 'commit', '-qm', 'say AB'); git(fx.main, 'push', '-q', 'origin', 'main');
  const r = clean(['--task', '--repo', wt]);
  assert.deepEqual(r.lines, [`KEPT: ${slash(wt)} (feat/l) — not merged into origin/main yet`]);
  assert.equal(branchExists(fx, branch), true);
});

// Review (2026-12-08, Codex): a squash-merged branch with a commit after its push (empty: the patch stays the same) is
// unpushed work while its upstream exists.
test('(m) a squash-merged branch with an unpushed empty commit is kept: unpushed', () => {
  const fx = repoWithOrigin();
  const { wt, branch } = taskTree(fx, 'm');
  squashMerge(fx, branch);
  git(wt, 'commit', '-q', '--allow-empty', '-m', 'a note to self');
  const r = clean(['--task', '--repo', wt]);
  assert.deepEqual(r.lines, [`KEPT: ${slash(wt)} (feat/m) — unpushed work: 1 commit(s) not on origin/feat/m (merged into origin/main)`]);
  assert.equal(branchExists(fx, branch), true);
});

// Review (2026-12-08, Codex): the fetch names its refspec, so a repository whose own fetch setting leaves origin/main out
// still judges against the main the fetch brought (here merged from another clone, so the local origin/main is old).
test('(n) a narrow fetch setting: the merged test reads the main this fetch brought', () => {
  const fx = repoWithOrigin();
  const { wt, branch } = taskTree(fx, 'n');
  git(fx.main, 'config', 'remote.origin.fetch', '+refs/heads/feat/*:refs/remotes/origin/feat/*');
  const other = path.join(fx.dir, 'other');
  git(fx.dir, 'clone', '-q', fx.origin, other);
  git(other, 'fetch', '-q', 'origin', `${branch}:${branch}`);
  git(other, 'merge', '-q', '--squash', branch); git(other, 'commit', '-qm', `squash ${branch}`); git(other, 'push', '-q', 'origin', 'main');
  const r = clean(['--task', '--repo', wt]);
  assert.deepEqual(r.lines, [`CLEANED: removed ${slash(wt)} and branch feat/n — merged into origin/main`]);
});

// "if the fetch fails, keep everything and say why in one line" (the brief); the target comes from sanad.integration.
test('(j) a failed fetch keeps everything; sanad.integration names the target', () => {
  const fx = repoWithOrigin();
  git(fx.main, 'push', '-q', 'origin', 'main:staging');
  git(fx.main, 'fetch', '-q', 'origin');
  git(fx.main, 'config', 'sanad.integration', 'staging');
  const { wt, branch } = taskTree(fx, 'j', { from: 'staging' });
  git(fx.main, 'checkout', '-q', '-b', 'staging', 'origin/staging');
  squashMerge(fx, branch, 'staging');
  const good = fx.origin;
  git(fx.main, 'remote', 'set-url', 'origin', path.join(fx.dir, 'no-such-origin.git'));
  const failed = clean(['--task', '--repo', wt]);
  assert.equal(failed.code, 0, failed.err);
  assert.equal(failed.lines.length, 1);
  assert.match(failed.lines[0], new RegExp(`^KEPT: ${slash(wt).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(feat/j\\) — git fetch origin staging failed \\(.+\\), so nothing is removed$`));
  assert.equal(fs.existsSync(wt), true);
  git(fx.main, 'remote', 'set-url', 'origin', good);
  const r = clean(['--task', '--repo', wt]);
  assert.deepEqual(r.lines, [`CLEANED: removed ${slash(wt)} and branch feat/j — merged into origin/staging`]);
  assert.equal(branchExists(fx, branch), false);
});
