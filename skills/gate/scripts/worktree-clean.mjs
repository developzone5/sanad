#!/usr/bin/env node
// worktree-clean.mjs — a merged task cleans up after itself: its worktree and its local branch are removed.
//
//   node sanad.mjs clean --task --repo <task worktree>        only that task's worktree (the after-push step prints it)
//   node sanad.mjs clean [--repo <repo>] [--keep <worktree>]  every Sanad worktree of the repository, but the one this
//                                                              command runs in and each one a --keep names
//   (node worktree-clean.mjs takes the same options.)
//
// 2026-12-08 (owner, install-scope part 5): "a merged task cleans up after itself". A task's worktree and branch stayed
// on disk after its PR merged, until someone removed them by hand.
//
// Rules of this file:
// - Merged is read from git alone, after one `git fetch --quiet origin <target>`. The target is origin/main, or
//   origin/<name> when `git config sanad.integration <name>` is set. The branch is merged when its tip is an ancestor of
//   the target (a merge), or when its whole change (merge base to tip) has the patch id of one commit on the target since
//   that merge base (a squash merge: the comparison `git cherry` makes, with no throwaway commit written).
// - A worktree is removed only when its branch is merged and nothing is lost or cut off: no uncommitted or untracked file,
//   no commit that is in neither its upstream nor the target, not the main checkout, not locked, not detached, not the
//   worktree this process runs in, not one a --keep names, and a branch with a commit of its own (a task that has not
//   committed yet sits on the target's commit, so the ancestor test alone would call it merged). Every other one is kept,
//   with one line that says why. A failed fetch keeps everything.
// - Removal is `git -C <main checkout> worktree remove <full path>` (never --force), then `git -C <main checkout> branch -D
//   <branch>`: -D because a squash-merged tip is no ancestor; it runs only after the merged test passed. git runs from the
//   main checkout, so a session inside the worktree holds no git process open there.
// - "A Sanad worktree" is a linked worktree with a Sanad task record (notes-dir.mjs taskDirOf). Others are never touched
//   and never listed.
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { taskDirOf } from './notes-dir.mjs';
import { GATE_DIR, q } from './steps.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `worktree-clean.mjs — a merged task cleans up after itself: its worktree and its local branch are removed.
Usage: node worktree-clean.mjs --task --repo <task worktree>          only that task's worktree
       node worktree-clean.mjs [--repo <repo>] [--keep <worktree>]    every merged Sanad worktree of the repository, but the one
            this command runs in and each one a --keep names (sanad.mjs clean takes the same options)
Only a worktree whose branch is merged is removed (never --force); every other one is kept, with one line that says why.
Example: node {script} --repo /work/shop`);

export const USAGE = 'Usage: sanad.mjs clean [--task] [--repo <repo>] [--keep <worktree>]';
// A fetch whose network never answers is stopped here, and everything is kept.
const FETCH_WAIT_MS = 120000;
// The same diff on both sides of the squash test, whatever the owner's diff settings.
const DIFF = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--binary'];

const firstLine = (s) => String(s || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';

// git with the repository named by -C: a GIT_DIR left by a hook never points it elsewhere, and no prompt waits for a password.
function git(args, { input, timeout } = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k];
  const r = cp.spawnSync('git', args, { encoding: 'utf8', windowsHide: true, env, input, timeout, maxBuffer: 512 * 1024 * 1024 });
  const raw = String(r.stdout || '');
  const why = firstLine(r.stderr) || (r.error ? (r.error.code === 'ETIMEDOUT' ? `no answer in ${Math.round(timeout / 1000)} s` : r.error.message) : `exit ${r.status}`);
  return { ok: r.status === 0 && !r.error, raw, out: raw.replace(/\r?\n$/, ''), why };
}

// A folder as it is shown: full, with forward slashes.
const shown = (p) => path.resolve(String(p)).replace(/\\/g, '/');
// A folder as it is compared: its real path (links and short names resolved), and on Windows without case.
function folderKey(p) {
  let r = path.resolve(String(p));
  try { r = fs.realpathSync.native(r); } catch { /* a folder that is gone keeps its written path */ }
  r = r.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
}
const sameFolder = (a, b) => folderKey(a) === folderKey(b);
const within = (dir, p) => { const a = folderKey(dir), b = folderKey(p); return b === a || b.startsWith(a + '/'); };

/** The worktrees of a repository, main checkout first: [{ path, branch, detached, bare, locked, lockReason, prunable }]; null when git cannot list them. */
export function listWorktrees(repo) {
  const r = git(['-C', repo, 'worktree', 'list', '--porcelain']);
  if (!r.ok) return null;
  const out = [];
  let w = null;
  for (const line of r.out.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) { w = { path: line.slice('worktree '.length), branch: '', detached: false, bare: false, locked: false, lockReason: '', prunable: false }; out.push(w); continue; }
    if (!w) continue;
    if (line.startsWith('branch ')) w.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
    else if (line === 'detached') w.detached = true;
    else if (line === 'bare') w.bare = true;
    else if (line === 'locked' || line.startsWith('locked ')) { w.locked = true; w.lockReason = line.slice('locked'.length).trim(); }
    else if (line === 'prunable' || line.startsWith('prunable ')) w.prunable = true;
  }
  return out;
}

/** The branch tasks merge into: `git config sanad.integration`, else main. */
export function targetOf(main) {
  return git(['-C', main, 'config', '--get', 'sanad.integration']).out.trim().replace(/^origin\//, '') || 'main';
}

// The patch ids of a diff text, one per commit in it; none for a diff with no change. Review (2026-12-08, Codex):
// --verbatim keeps the spaces, so a branch that adds "A B" never matches a commit that adds "AB" (--stable strips them).
function patchIds(main, diff) {
  if (!diff.ok || !diff.raw.trim()) return [];
  const r = git(['-C', main, 'patch-id', '--verbatim'], { input: diff.raw });
  return r.ok ? r.out.split(/\r?\n/).map((l) => l.split(' ')[0]).filter(Boolean) : [];
}

/** How the commit `tip` is in the commit `target`: 'merge' (an ancestor), 'squash' (its whole change is one commit there), or ''. */
export function mergedInto(main, tip, target) {
  if (git(['-C', main, 'merge-base', '--is-ancestor', tip, target]).ok) return 'merge';
  const base = git(['-C', main, 'merge-base', target, tip]).out;
  if (!base) return '';
  const names = (lines) => lines.filter(Boolean).sort().join('\n');
  const files = git(['-C', main, 'diff', '--no-renames', '--name-only', base, tip]);
  if (!files.ok || !files.out) return '';
  const want = names(files.out.split(/\r?\n/));
  // Only a commit that changes the same files can carry the same patch, so only those are read in full.
  const log = git(['-C', main, 'log', '--no-merges', '--no-renames', '--name-only', '--format=%x00%H', `${base}..${target}`]);
  if (!log.ok) return '';
  const same = log.raw.split('\0').slice(1).map((block) => block.split(/\r?\n/)).filter(([, ...rest]) => names(rest) === want).map(([sha]) => sha.trim());
  if (!same.length) return '';
  const own = patchIds(main, git(['-C', main, 'diff', ...DIFF, base, tip]));
  const theirs = patchIds(main, git(['-C', main, 'log', '-p', '--no-walk=unsorted', '--stdin', ...DIFF, '--format=commit %H'], { input: same.join('\n') + '\n' }));
  return own.length === 1 && theirs.includes(own[0]) ? 'squash' : '';
}

// The commits of the branch that are on neither its upstream nor the target: { count, where }. A branch with no upstream
// (or one that is gone) counts every commit that no remote branch holds.
function unpushedOf(main, branch, tip, target) {
  const up = git(['-C', main, 'for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`]).out.trim();
  const has = Boolean(up) && git(['-C', main, 'rev-parse', '--verify', '--quiet', `${up}^{commit}`]).ok;
  const r = has ? git(['-C', main, 'rev-list', '--count', tip, '--not', up, target]) : git(['-C', main, 'rev-list', '--count', tip, '--not', target, '--remotes']);
  return { count: r.ok ? Number(r.out) || 0 : 0, where: has ? up.replace(/^refs\/remotes\//, '') : 'any remote branch' };
}

// True when the branch never moved since it was made: its reflog holds only "branch: Created from ...".
function neverMoved(main, branch) {
  const r = git(['-C', main, 'reflog', 'show', '--format=%gs', `refs/heads/${branch}`]);
  const subjects = r.ok ? r.out.split(/\r?\n/).filter(Boolean) : [];
  return subjects.length > 0 && subjects.every((s) => /^branch: Created from /.test(s));
}

/**
 * Removes the merged Sanad worktrees of the repository of `repo` (with `task`, only the worktree `repo` is in).
 * Returns { lines, removed, kept }, or { error } when `repo` is not in a git worktree. `cwd`: the folder this runs in.
 */
export function clean({ repo = '.', task = false, keep = [], cwd = process.cwd() } = {}) {
  const top = git(['-C', path.resolve(String(repo)), 'rev-parse', '--show-toplevel']).out;
  if (!top) return { error: `--repo is not inside a git worktree: ${shown(repo)}` };
  const list = listWorktrees(top);
  if (!list || !list.length) return { error: `git worktree list failed in ${shown(top)}` };
  const main = list[0].path, name = targetOf(main), target = `origin/${name}`;
  const lines = [];
  let removed = 0, kept = 0;
  const keepLine = (label, why) => { lines.push(`KEPT: ${label} — ${why}`); kept++; };
  const finish = () => ({ lines: task ? lines : [...lines, `CLEAN: ${removed} removed, ${kept} kept`], removed, kept });

  const picked = task ? list.filter((w) => sameFolder(w.path, top)) : list.slice(1).filter((w) => !w.bare);
  if (task && !picked.length) { keepLine(shown(top), 'git worktree list does not name it, so nothing is removed'); return finish(); }
  const open = [];
  for (const w of picked) {
    const label = `${shown(w.path)} (${w.branch || 'detached HEAD'})`;
    if (w === list[0]) { keepLine(label, 'the main checkout'); continue; }
    let record = '';
    try { record = taskDirOf(w.path); } catch (e) { keepLine(label, `its Sanad task record cannot be read: ${firstLine(e && e.message)}`); continue; }
    if (!record) { if (task) keepLine(label, 'no Sanad task record: not a Sanad worktree, never touched'); continue; }
    open.push({ w, label });
  }
  if (!open.length) return finish();

  // Review (2026-12-08, Codex): the refspec is named, so origin/<target> is the commit this fetch brought, whatever the
  // repository's own fetch setting covers (a narrow one would leave an old origin/main and only move FETCH_HEAD).
  const fetched = git(['-C', main, 'fetch', '--quiet', 'origin', `+refs/heads/${name}:refs/remotes/origin/${name}`], { timeout: FETCH_WAIT_MS });
  const at = fetched.ok ? git(['-C', main, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}^{commit}`]).out : '';
  if (!at) {
    const why = `${fetched.ok ? `${target} is not known after git fetch origin ${name}` : `git fetch origin ${name} failed (${fetched.why})`}, so nothing is removed`;
    if (task) keepLine(open[0].label, why);
    else { lines.push(`KEPT: ${open.length} Sanad worktree(s) of ${shown(main)} — ${why}`); kept += open.length; }
    return finish();
  }

  for (const { w, label } of open) {
    if (w.prunable || !fs.existsSync(w.path)) { keepLine(label, 'its folder is gone: git worktree prune clears the entry; the branch is kept'); continue; }
    if (w.locked) { keepLine(label, `locked${w.lockReason ? ` (${w.lockReason})` : ''}: unlock it first (git worktree unlock)`); continue; }
    if (!w.branch) { keepLine(label, `detached HEAD: no branch to check against ${target}`); continue; }
    if (w.branch === name) { keepLine(label, `it is on ${name}, the branch tasks merge into`); continue; }
    const tip = git(['-C', main, 'rev-parse', '--verify', '--quiet', `refs/heads/${w.branch}^{commit}`]).out;
    if (!tip) { keepLine(label, `its branch ${w.branch} cannot be read`); continue; }
    const how = mergedInto(main, tip, at);
    const fresh = how === 'merge' && neverMoved(main, w.branch);
    const state = fresh ? 'no commit of its own yet' : how ? `merged into ${target}` : `not merged into ${target}`;
    // Untracked files count too, whatever status.showUntrackedFiles says.
    const status = git(['-C', w.path, 'status', '--porcelain', '--untracked-files=normal']);
    if (!status.ok) { keepLine(label, `git status failed (${status.why})`); continue; }
    const dirty = status.out.split(/\r?\n/).filter(Boolean).length;
    if (dirty) { keepLine(label, `uncommitted work: ${dirty} file(s) changed or untracked (${state})`); continue; }
    // Review (2026-12-08, Codex): git worktree remove deletes ignored files too. An ignored FILE (a local .env, a key)
    // is work that lives nowhere else, so it keeps the worktree; an ignored folder (node_modules/, bin/, obj/) is build
    // output that is made again, and goes.
    const ignored = git(['-C', w.path, 'status', '--porcelain', '--ignored', '--untracked-files=normal']);
    if (!ignored.ok) { keepLine(label, `git status --ignored failed (${ignored.why})`); continue; }
    const kept = ignored.out.split(/\r?\n/).filter((l) => l.startsWith('!! ') && !l.endsWith('/')).map((l) => l.slice(3).replace(/^"|"$/g, ''));
    if (kept.length) { keepLine(label, `ignored file(s) only here: ${kept.slice(0, 3).join(', ')}${kept.length > 3 ? ` and ${kept.length - 3} more` : ''} (${state})`); continue; }
    const up = unpushedOf(main, w.branch, tip, at);
    if (!how) {
      keepLine(label, up.count > 0 ? `unpushed work: ${up.count} commit(s) not on ${up.where} (${state})` : `${state} yet`);
      continue;
    }
    // Review (2026-12-08, Codex): a squash-merged branch with a commit after its push (an empty one keeps the same patch)
    // is unpushed work while its upstream still exists.
    if (how === 'squash' && up.where !== 'any remote branch') {
      const ahead = git(['-C', main, 'rev-list', '--count', tip, '--not', `refs/remotes/${up.where}`]);
      if (!ahead.ok || Number(ahead.out) > 0) { keepLine(label, `unpushed work: ${ahead.ok ? ahead.out : 'some'} commit(s) not on ${up.where} (${state})`); continue; }
    }
    if (fresh) { keepLine(label, `${state}: the branch has not moved since it was made`); continue; }
    if (keep.some((k) => sameFolder(k, w.path))) { keepLine(label, `--keep names it (${state})`); continue; }
    if (within(w.path, cwd)) {
      keepLine(label, `${state}, but the session runs in it: run this from the main checkout: cd ${q(shown(main))} && node ${q(`${GATE_DIR}/sanad.mjs`)} clean --task --repo ${q(shown(w.path))}`);
      continue;
    }
    const gone = git(['-C', main, 'worktree', 'remove', w.path]);
    let leftover = '';
    if (!gone.ok) {
      // On Windows git may delete the worktree's record and most files, and fail on one a program holds open.
      const still = listWorktrees(main);
      if (!still || still.some((x) => sameFolder(x.path, w.path))) { keepLine(label, `git worktree remove failed: ${gone.why} (${state})`); continue; }
      leftover = `; git could not delete every file (${gone.why}): delete ${shown(w.path)} once nothing holds it`;
    }
    removed++;
    // Review (2026-12-08, Codex): the branch goes in one step that names the tip the merged test read (git update-ref -d
    // <ref> <old>): a commit made on it after that test, through the worktree before it was removed or anywhere else,
    // keeps the branch. Its settings (upstream) go with it, as git branch -D does.
    const del = git(['-C', main, 'update-ref', '-d', `refs/heads/${w.branch}`, tip]);
    if (del.ok) git(['-C', main, 'config', '--remove-section', `branch.${w.branch}`]);
    lines.push(del.ok ? `CLEANED: removed ${shown(w.path)} and branch ${w.branch} — ${state}${leftover}`
      : `CLEANED: removed ${shown(w.path)} — ${state}; branch ${w.branch} kept: ${del.why} (it moved after the merged test, or git refused). Delete it once you have checked it: git -C ${q(shown(main))} branch -D ${w.branch}${leftover}`);
  }
  if (removed) git(['-C', main, 'worktree', 'prune']);
  return finish();
}

function parse(argv) {
  const o = { repo: '.', task: false, keep: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--task') o.task = true;
    else if (a === '--repo' && argv[i + 1]) o.repo = argv[++i];
    else if (a === '--keep' && argv[i + 1]) o.keep.push(argv[++i]);
    else throw new Error('Unknown or empty option: ' + a);
  }
  return o;
}

/** The command. Prints one line per worktree, and without --task a last count line. 0 when it ran, whether it removed or kept; 2 on a usage error. */
export function main(argv, print = (line) => process.stdout.write(line + '\n')) {
  let o;
  try { o = parse(argv); } catch (e) { process.stderr.write(`SANAD: ${e.message}\n${USAGE}\n`); return 2; }
  const r = clean(o);
  if (r.error) { process.stderr.write(`SANAD: ${r.error}\n${USAGE}\n`); return 2; }
  for (const l of r.lines) print(l);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
