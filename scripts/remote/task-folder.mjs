#!/usr/bin/env node
// task-folder.mjs — one folder per task on the test machine (2026-12-06, owner, part 2: "one folder per task on the other
// PC"). Before, every work folder of a repository shared ONE clone there (git config sanad.remoteRepo): a task waited
// while another task's check ran in it (REMOTE-BUSY), and each sync moved the clone to other code.
//
// The task's folder sits beside the project's folder, named after the task's branch:
//   <project>-sanad-<branch>-<id>    (<id>: 6 letters from this work folder's path, so two folders never share one)
// It is a git worktree of the project's clone there (shared objects: no second download). Packages: each package-lock.json
// of the task's code is installed in the task's own folder (npm ci, from npm's cache when it can), once per lock file.
// 2026-12-06 (owner: "a build in a task folder can never delete or change the packages of the main project folder on
// the other PC"): until then a lock file equal to the project's was LINKED to the project's node_modules, so a build
// that ran `npm ci`, or wrote a cache into node_modules, changed the project's own packages. Nothing is shared now; a
// link an earlier version made is removed (never followed) at the next prepare.
//
// Commands (paths with forward slashes):
//   where <work folder here>                 → "<name>\t<task folder there>\t<this machine>" (or nothing: no test machine)
//   prepare --project P --folder F --name N --commit C --owner O --machine M      (runs ON the test machine)
//            makes or reuses F at commit C; prints TASK-FOLDER, PACKAGES and FAILED lines, then "TREE <tree>", then one
//            "TASK\t<name>\t<folder>\t<owner>\t<machine>" line for each other task folder the tool made
//   stale --top O --name N --machine M     reads those TASK lines on stdin (here); prints "<name>\t<why>" for each folder
//            whose work folder here is gone, or that this work folder left for another branch
//   remove --project P --name N            (on the test machine) removes a folder the tool made; prints REMOVED or FAILED
// Only a folder with the tool's own record (<project>/.git/sanad-tasks/<name>.json) is cleaned or removed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const flat = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
const realTop = (top) => { try { return fs.realpathSync.native(top); } catch { return path.resolve(top); } };
// A sign the shell on either machine reads: such a path is never sent.
export const UNSAFE = /["&|<>^%`$!;\r\n]/;

export function taskName(top, branch) {
  const slug = String(branch || path.basename(flat(top))).replace(/^refs\/heads\//, '').replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40).replace(/[-.]+$/, '') || 'task';
  const id = crypto.createHash('sha1').update(flat(realTop(top)).toLowerCase()).digest('hex').slice(0, 6);
  return `${slug}-${id}`;
}

export function taskFolder(project, name) {
  const p = flat(project);
  return path.posix.join(path.posix.dirname(p), `${path.posix.basename(p)}-sanad-${name}`);
}

const gitIn = (cwd, args) => { try { return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };

/** The name of the work folder `top`'s folder there: its branch now, or its folder's name on a detached HEAD. */
export const nameOf = (top) => taskName(top, gitIn(top, ['symbolic-ref', '--short', '-q', 'HEAD']));

/** The test machine's folder for the work folder `top`, or null when no test machine is set for its repository. */
export function taskOf(top) {
  const host = gitIn(top, ['config', '--get', 'sanad.remoteHost']);
  const project = flat(gitIn(top, ['config', '--get', 'sanad.remoteRepo']));
  if (!host || !project) return null;
  const name = nameOf(top);
  return { host, project, name, folder: taskFolder(project, name), node: gitIn(top, ['config', '--get', 'sanad.remoteNode']) || 'node' };
}

// ---- on the test machine ----

/**
 * 2026-12-20 (owner, 1.6.4 item 8: "Start each pc2 job with its whole process tree at above-normal priority."; Codex review of
 * PR 118): the words for Node that run `words` (a script and its arguments) raised, through the raise tool remote-sync.sh put
 * in the clone just before (raised-run.mjs, one base64 word); the words as they are when it is not there, off Windows, or
 * when a word holds a sign cmd.exe reads.
 */
export function raisedWords(project, words, { platform = process.platform, node = process.execPath } = {}) {
  const tool = path.join(String(project || ''), '.git', 'sanad-run', 'raised-run.mjs');
  if (platform !== 'win32' || [node, ...words].some((w) => UNSAFE.test(w)) || !fs.existsSync(tool)) return words;
  return [tool, Buffer.from([node, ...words].map((w) => `"${w}"`).join(' '), 'utf8').toString('base64')];
}
const git = (cwd, args, opts = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
const recordDir = (project) => path.join(project, '.git', 'sanad-tasks');
const readRecord = (project, name) => { try { return JSON.parse(fs.readFileSync(path.join(recordDir(project), name + '.json'), 'utf8')); } catch { return null; } };
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const locksOf = (folder) => git(folder, ['ls-tree', '-r', '--name-only', 'HEAD']).split(/\r?\n/)
  .filter((f) => /(^|\/)package-lock\.json$/.test(f) && !/(^|\/)node_modules\//.test(f));
// How long one npm ci may take there. The syncs that wait for it (pre-review, red-proof) wait longer: SYNC_LIMIT_MS.
export const INSTALL_LIMIT_MS = 15 * 60 * 1000;
// The npm of the Node that runs this script (the pinned one), on Windows and elsewhere.
const npmCli = () => [path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')].find((f) => fs.existsSync(f));

export function prepare({ project, folder, name, commit, owner, machine }, say = console.log) {
  project = flat(project); folder = flat(folder);
  if (folder !== taskFolder(project, name) || folder.toLowerCase() === project.toLowerCase()) { say(`FAILED: ${folder} is not the task folder of ${name}`); return 1; }
  fs.mkdirSync(recordDir(project), { recursive: true });
  const record = path.join(recordDir(project), name + '.json');
  try {
    if (!fs.existsSync(folder)) {
      try { git(project, ['worktree', 'prune']); } catch { /* nothing to prune */ }
      git(project, ['-c', 'advice.detachedHead=false', 'worktree', 'add', '--detach', folder, commit]);
      fs.writeFileSync(record, JSON.stringify({ folder, owner, machine, made: new Date().toISOString() }) + '\n');
      say(`TASK-FOLDER: made ${folder} for ${owner}`);
    } else {
      const mine = readRecord(project, name);
      if (!mine || flat(mine.folder) !== folder) { say(`FAILED: ${folder} exists and was not made by Sanad; move or rename it there, then sync again`); return 1; }
      // The tool's own folder: whatever an earlier run left in it is put back, so it holds the task's code only.
      git(folder, ['reset', '-q', '--hard']);
      git(folder, ['clean', '-fdq']);
      git(folder, ['-c', 'advice.detachedHead=false', 'checkout', '-q', '--detach', commit]);
    }
  } catch (e) { say(`FAILED: the task folder ${folder}: ${String(e.stderr || e.message).split(/\r?\n/).find((l) => l.trim()) || 'git failed'}`); return 1; }
  const locks = locksOf(folder);
  // Every node_modules link (an earlier version's, or one a build made) goes first, itself only, before any npm runs: an
  // install at the top (npm workspaces) reaches into the packages' folders, and a proof copies the links it finds
  // (review, 2026-12-06). The places: the top, each folder of a lock file, and each first-level folder.
  const spots = new Set(['node_modules', ...locks.map((l) => path.posix.join(path.posix.dirname(l), 'node_modules'))]);
  try { for (const d of fs.readdirSync(folder)) spots.add(d + '/node_modules'); } catch { /* the top alone */ }
  for (const rel of spots) { const p = path.join(folder, rel); if (isLink(p)) fs.unlinkSync(p); }
  for (const lock of locks) {
    const dir = path.posix.dirname(lock) === '.' ? '' : path.posix.dirname(lock);
    const own = path.join(folder, dir, 'node_modules');
    const label = dir || '.';
    // Installed for this lock file AND this package.json: npm ci refuses a package.json the lock file does not match, and
    // that answer must come here too, not a pass on the packages of before (review, 2026-12-06).
    let manifest = '';
    try { manifest = git(folder, ['rev-parse', `HEAD:${dir ? dir + '/' : ''}package.json`]); } catch { /* no package.json */ }
    const want = git(folder, ['rev-parse', `HEAD:${lock}`]) + ' ' + manifest;
    let installed = '';
    try { installed = fs.readFileSync(path.join(own, '.sanad-lock'), 'utf8').trim(); } catch { /* not installed by the tool */ }
    if (installed === want) continue;
    const cli = npmCli();
    if (!cli) { say(`FAILED: no npm beside ${process.execPath}, so the packages of ${label} cannot be installed`); return 1; }
    const env = { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + (process.env.PATH || process.env.Path || '') };
    const words = [cli, 'ci', '--prefer-offline', '--no-audit', '--no-fund', '--loglevel=error'];
    const r = spawnSync(process.execPath, raisedWords(project, words), { cwd: path.join(folder, dir), env, encoding: 'utf8', windowsHide: true, timeout: INSTALL_LIMIT_MS });
    if (r.status !== 0) { say(`FAILED: npm ci in ${label} of the task folder: ${String(r.stderr || r.stdout || r.error?.message || '').split(/\r?\n/).find((l) => l.trim()) || 'exit ' + r.status}`); return 1; }
    fs.mkdirSync(own, { recursive: true });
    fs.writeFileSync(path.join(own, '.sanad-lock'), want + '\n');
    say(`PACKAGES ${label}: installed in the task folder (its own copy: the project's packages are never shared)`);
  }
  let changed = '';
  try { changed = git(folder, ['status', '--porcelain', '--untracked-files=all']).trim(); } catch (e) { changed = 'git status failed'; }
  if (changed) {
    const first = changed.split(/\r?\n/).slice(0, 3).map((l) => l.slice(3)).join(', ');
    say(`FAILED: the package install changed files in the task folder (${first}); the checks cannot run on the task's code there`);
    return 1;
  }
  say(`TREE ${git(folder, ['rev-parse', 'HEAD^{tree}'])}`);
  let names = [];
  try { names = fs.readdirSync(recordDir(project)).filter((n) => n.endsWith('.json') && n !== name + '.json'); } catch { /* none */ }
  for (const n of names) {
    const r = readRecord(project, n.slice(0, -5));
    if (r && r.folder && r.owner) say(`TASK\t${n.slice(0, -5)}\t${flat(r.folder)}\t${r.owner}\t${r.machine || ''}`);
  }
  return 0;
}

export function remove({ project, name }, say = console.log) {
  project = flat(project);
  const r = readRecord(project, name);
  const folder = taskFolder(project, name);
  if (!r || flat(r.folder) !== folder || folder.toLowerCase() === project.toLowerCase()) { say(`FAILED: no task folder record for ${name}`); return 1; }
  // The links go first, so nothing below can reach the project's own packages through them.
  if (fs.existsSync(folder)) {
    try { for (const lock of locksOf(folder)) { const own = path.join(folder, path.posix.dirname(lock), 'node_modules'); if (isLink(own)) fs.unlinkSync(own); } } catch { /* no HEAD: nothing linked */ }
    try { git(project, ['worktree', 'remove', '--force', folder]); } catch { /* removed below */ }
    if (fs.existsSync(folder)) fs.rmSync(folder, { recursive: true, force: true });
  }
  try { git(project, ['worktree', 'prune']); } catch { /* nothing to prune */ }
  if (fs.existsSync(folder)) { say(`FAILED: ${folder} could not be removed (a file there is open)`); return 1; }
  fs.rmSync(path.join(recordDir(project), name + '.json'), { force: true });
  say(`REMOVED ${folder}`);
  return 0;
}

// ---- here ----
export function stale(lines, { top, name, machine, exists = fs.existsSync }) {
  const out = [];
  for (const line of String(lines).split(/\r?\n/)) {
    const [tag, other, , owner, from] = line.split('\t');
    if (tag !== 'TASK' || !other || !owner || String(from || '').toLowerCase() !== String(machine).toLowerCase()) continue;
    if (!exists(owner)) out.push(`${other}\tits work folder ${flat(owner)} is gone`);
    else if (flat(realTop(owner)).toLowerCase() === flat(realTop(top)).toLowerCase() && other !== name) out.push(`${other}\tits work folder ${flat(owner)} is on another branch now`);
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k) => { const i = rest.indexOf('--' + k); return i >= 0 ? rest[i + 1] || '' : ''; };
  if (cmd === 'where') {
    const t = rest[0] ? taskOf(rest[0]) : null;
    if (t) console.log(`${t.name}\t${t.folder}\t${os.hostname()}`);
  } else if (cmd === 'prepare') {
    process.exitCode = prepare({ project: opt('project'), folder: opt('folder'), name: opt('name'), commit: opt('commit'), owner: opt('owner'), machine: opt('machine') });
  } else if (cmd === 'remove') {
    process.exitCode = remove({ project: opt('project'), name: opt('name') });
  } else if (cmd === 'stale') {
    const input = fs.readFileSync(0, 'utf8');
    for (const l of stale(input, { top: opt('top'), name: opt('name'), machine: opt('machine') })) console.log(l);
  } else { console.error('usage: task-folder.mjs where <folder> | prepare … | stale … | remove …'); process.exitCode = 2; }
}
