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
//   fill --project P --commit C --tree T   (on the test machine) fills the new clone P from its bundle, once
//            (second-pc-setup.mjs); prints PACKAGES and FAILED lines, then "FILLED <tree>"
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
// 2026-12-22 (review of 1.6.5): a record names a folder, and another repository put in its place was reset, cleaned or removed
// as if it were the tool's. True only when git, asked in `folder`, names that very folder as its top, the clone `project` as
// its owner, and this folder as the place of that work tree. sync-look.mjs holds the same check (it goes there alone).
// 2026-12-22 (third review of 1.6.5): another work tree of the same clone, put in the folder's place, passed all of that, and its
// unfinished work was reset. So the tool writes a random id into the work tree's own git folder when it makes it, and into the
// record: only the work tree that holds the record's id is the tool's. It goes with the work tree, never to the next one there.
const realFold = (p) => { const at = flat(realTop(p)); return process.platform === 'win32' ? at.toLowerCase() : at; };
const ID_FILE = 'sanad-task-id', isId = (id) => /^[0-9a-f]{32}$/.test(String(id || ''));
const idOf = (gitDir) => { try { return fs.readFileSync(path.join(gitDir, ID_FILE), 'utf8').trim(); } catch { return ''; } };
/** The git folder of the work tree of `project` that stands in `folder`, or '' when anything about it is not so. */
function gitDirOf(project, folder) {
  try {
    const own = git(folder, ['rev-parse', '--absolute-git-dir']);
    return realFold(git(folder, ['rev-parse', '--show-toplevel'])) === realFold(folder)
      && realFold(path.resolve(folder, git(folder, ['rev-parse', '--git-common-dir']))) === realFold(path.join(project, '.git'))
      && realFold(path.resolve(own, fs.readFileSync(path.join(own, 'gitdir'), 'utf8').trim())) === realFold(path.join(folder, '.git')) ? own : '';
  } catch { return ''; }
}
export function ownWorkTree(project, folder, id) {
  const own = gitDirOf(project, folder);
  return Boolean(own) && isId(id) && idOf(own) === id;
}
const saveRecord = (project, name, r) => fs.writeFileSync(path.join(recordDir(project), name + '.json'), JSON.stringify(r) + '\n');
/**
 * 2026-12-23 (last read of 1.6.5): whether nothing can be lost when the work tree in `folder` is taken as the tool's own. git names a
 * work tree's git folder (`own`) after the place it was made in and keeps that name when it is moved, so one that somebody
 * moved here has another. And the tool never leaves a branch, a commit made there, a changed file or a new one.
 */
function nothingToLose(folder, own) {
  const plain = (p) => path.basename(p).replace(/[^A-Za-z0-9]/g, '-').toLowerCase();
  try {
    return plain(own) === plain(folder)
      && /^[0-9a-f]{40,64}$/.test(fs.readFileSync(path.join(own, 'HEAD'), 'utf8').trim())
      && fs.readFileSync(path.join(own, 'logs', 'HEAD'), 'utf8').split('\n').filter(Boolean).every((l) => /^(?:$|(?:checkout|reset): )/.test(l.split('\t')[1] || ''))
      && !/^(?:[a-z]|S) /m.test(git(folder, ['-c', 'core.fsmonitor=false', 'ls-files', '-v'], { maxBuffer: 256 * 1024 * 1024 }))
      && git(folder, ['-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'], { maxBuffer: 256 * 1024 * 1024 }) === '';
  } catch { return false; }
}
/**
 * The record with the id of the tool's own work tree in `folder`, or null when it is not certainly that one. A folder made before
 * the ids gets its id here, once, and only when git made this work tree just before the record was written (the record says when:
 * a work tree put there later is younger than the record) and nothing in it can be lost (nothingToLose).
 */
function ownRecord(project, folder, name, r) {
  if (r.id !== undefined) return ownWorkTree(project, folder, r.id) ? r : null;
  const own = gitDirOf(project, folder), made = Date.parse(r.made || '');
  if (!own || !Number.isFinite(made)) return null;
  // git writes this file once, when it makes the work tree.
  let born = NaN;
  try { born = fs.statSync(path.join(own, 'commondir')).mtimeMs; } catch { /* not known: not the tool's */ }
  if (!(born <= made && made - born < 60 * 60 * 1000) || !nothingToLose(folder, own)) return null;
  const now = { ...r, id: crypto.randomBytes(16).toString('hex'), removing: undefined };
  fs.writeFileSync(path.join(own, ID_FILE), now.id + '\n');
  saveRecord(project, name, now);
  return now;
}
// Where a removal deletes: a name of its own beside the folder, made of the id. Nothing else ever stands under that name, so a
// removal that stopped half way is ended there and nowhere else (it went on in the folder's own place, whatever stood there by then).
const graveOf = (folder, id) => `${folder}-gone-${id.slice(0, 16)}`;
const isThere = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
// The file that says what stands under that name is still what the removal moved there. It holds the id in its name and goes last.
const graveMark = (id) => `.sanad-gone-${id}`;
/**
 * Deletes the folder a removal moved away; false when something still stands there. Before the first file goes, what was moved is
 * asked for the record's id once more, and the record says so (`moved`): after that git can no longer be asked.
 * 2026-12-23 (last read of 1.6.5): a retry took that word alone and deleted what somebody had put there since. The folder gets a
 * mark of its own before the first file goes, and without it nothing is deleted.
 */
function emptyGrave(project, folder, name, r) {
  const grave = graveOf(folder, r.id), mark = graveMark(r.id), gone = { recursive: true, force: true, maxRetries: 3, retryDelay: 200 };
  if (!isThere(grave)) return true;
  if (isLink(grave)) return false;
  if (r.moved !== true) {
    try {
      if (idOf(git(grave, ['rev-parse', '--absolute-git-dir'])) !== r.id || realFold(git(grave, ['rev-parse', '--show-toplevel'])) !== realFold(grave)) return false;
      fs.writeFileSync(path.join(grave, mark), '');
    } catch { return false; }
    saveRecord(project, name, { ...r, moved: true });
  } else if (!isThere(path.join(grave, mark))) return false;
  try {
    for (const f of fs.readdirSync(grave)) if (f !== mark) fs.rmSync(path.join(grave, f), gone);
    fs.rmSync(grave, gone);
  } catch { /* a file there is open: said by the caller */ }
  return !isThere(grave);
}
const locksOf = (folder) => git(folder, ['ls-tree', '-r', '--name-only', 'HEAD']).split(/\r?\n/)
  .filter((f) => /(^|\/)package-lock\.json$/.test(f) && !/(^|\/)node_modules\//.test(f));
// How long one npm ci may take there. The syncs that wait for it (pre-review, red-proof) wait longer: SYNC_LIMIT_MS.
export const INSTALL_LIMIT_MS = 15 * 60 * 1000;
// The npm of the Node that runs this script (the pinned one), on Windows and elsewhere.
const npmCli = () => [path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')].find((f) => fs.existsSync(f));

// The packages of the code in `folder`, from its lock files only: 0, or another number after a FAILED line (NOT_INSTALLED below).
function installPackages({ project, folder }, say) {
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
  const others = otherPackages(project, folder, say);
  if (others) return others;
  let changed = '';
  try { changed = git(folder, ['status', '--porcelain', '--untracked-files=all']).trim(); } catch (e) { changed = 'git status failed'; }
  if (changed) {
    const first = changed.split(/\r?\n/).slice(0, 3).map((l) => l.slice(3)).join(', ');
    say(`FAILED: the package install changed files in the task folder (${first}); the checks cannot run on the task's code there`);
    return 1;
  }
  return 0;
}

// 2026-12-22 (owner, 1.6.5: "Install dependencies there from the lock file only."): the other lock files with one sure
// command, which never writes the lock file. npm keeps its own way above; a folder that holds package-lock.json is npm's.
// packages.lock.json counts only beside exactly one project file (dotnet restores that one).
const DOTNET_PROJECT = /\.(?:cs|fs|vb)proj$/i;
export function sureInstall(lock, { text = '', beside = [] } = {}) {
  const base = path.posix.basename(lock);
  if (beside.includes('package-lock.json') && base !== 'packages.lock.json') return null;
  if (base === 'pnpm-lock.yaml') return { program: 'pnpm', line: 'pnpm install --frozen-lockfile', modules: true };
  if (base === 'yarn.lock') return /^__metadata:/m.test(text) ? { program: 'yarn', line: 'yarn install --immutable' } : { program: 'yarn', line: 'yarn install --frozen-lockfile --non-interactive', modules: true };
  if (base === 'packages.lock.json' && beside.filter((f) => DOTNET_PROJECT.test(f)).length === 1) return { program: 'dotnet', line: 'dotnet restore --locked-mode' };
  return null;
}
// Installs them in `folder`; NOT_INSTALLED (after its FAILED line) when one of these installs does not work. What is installed is
// kept in the folder's own git folder (it goes with the folder), so a lock file is installed once.
// 2026-12-22 (review of 1.6.5): a frozen install that failed left the packages of the lock file before it, and the tests ran on
// those. READY names the tree whose packages were all looked at with nothing left out, and the node_modules folders that belong
// to it: sync-look.mjs answers "same" for such a repository only on that.
// 2026-12-22 (third review of 1.6.5): that was seen only while the note of the earlier install was there; without the note the run
// went on over old packages. Whether the folder holds some, and whose, cannot be known then: every install that fails stops the
// copy (NOT-INSTALLED for remote-sync.sh: the work runs on the other PC, and one line says why).
// 2026-12-23 (last read of 1.6.5): a pnpm workspace needs no package.json at its top; its lock file was passed over there, and the
// tests ran on the packages of before. A lock file answers for each package.json below it that has no nearer lock file.
const READY = ':ready', NOT_INSTALLED = 3;
function otherPackages(project, folder, say) {
  const ids = new Map(git(folder, ['ls-tree', '-r', 'HEAD'], { maxBuffer: 256 * 1024 * 1024 }).split(/\r?\n/).filter(Boolean).map((l) => [l.slice(l.indexOf('\t') + 1), l.split(/[ \t]/)[2]]));
  const files = [...ids.keys()].filter((f) => !/(^|\/)node_modules\//.test(f));
  const lockDirs = new Set(files.filter((f) => /(^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(f)).map((f) => path.posix.dirname(f)));
  const lockDirOf = (f) => { let d = path.posix.dirname(f); while (d !== '.' && !lockDirs.has(d)) d = path.posix.dirname(d); return d; };
  const keep = path.join(git(folder, ['rev-parse', '--absolute-git-dir']), 'sanad-installed.json');
  let done = {};
  try { done = JSON.parse(fs.readFileSync(keep, 'utf8')) || {}; } catch { /* nothing installed by the tool yet */ }
  const save = () => fs.writeFileSync(keep, JSON.stringify(done) + '\n'), locks = files.filter((f) => /(^|\/)(?:pnpm-lock\.yaml|yarn\.lock|packages\.lock\.json)$/.test(f));
  const modules = [];
  for (const lock of locks) {
    const dir = path.posix.dirname(lock) === '.' ? '' : path.posix.dirname(lock), label = dir || '.';
    const beside = files.filter((f) => path.posix.dirname(f) === (dir || '.')).map((f) => path.posix.basename(f));
    let text = '';
    try { text = fs.readFileSync(path.join(folder, lock), 'utf8').slice(0, 4000); } catch { /* read as another kind */ }
    const how = sureInstall(lock, { text, beside });
    if (!how) continue;
    const below = how.program === 'dotnet' ? [] : files.filter((f) => path.posix.basename(f) === 'package.json' && path.posix.dirname(f) !== (dir || '.') && lockDirOf(f) === (dir || '.'));
    // A pnpm or Yarn lock file with no package and no workspace asks for no install: neither program has anything to do there.
    if (how.program !== 'dotnet' && !below.length && !beside.includes('package.json') && !(how.program === 'pnpm' && beside.includes('pnpm-workspace.yaml'))) continue;
    const want = [...beside.filter((f) => path.posix.basename(lock) === f || f === 'package.json' || f === 'pnpm-workspace.yaml' || DOTNET_PROJECT.test(f)).map((f) => path.posix.join(dir, f)), ...below].map((f) => ids.get(f)).join(' ');
    if (how.modules) modules.push(path.posix.join(dir || '.', 'node_modules'));
    if (done[lock] === want && (!how.modules || fs.existsSync(path.join(folder, dir, 'node_modules')))) continue;
    // From here the folder's packages are no lock file's for certain, until the install below ends well.
    if (done[lock] || done[READY]) { delete done[lock]; delete done[READY]; save(); }
    const env = { ...process.env, CI: 'true', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' }, key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    env[key] = path.dirname(process.execPath) + path.delimiter + (env[key] || '');
    const o = { cwd: path.join(folder, dir), env, encoding: 'utf8', windowsHide: true, timeout: INSTALL_LIMIT_MS };
    // Each line is one of the fixed lines above: nothing of the repository is in it.
    const missing = spawnSync(`${how.program} --version`, { ...o, shell: true, timeout: 60000 }).status !== 0;
    const tool = path.join(String(project), '.git', 'sanad-run', 'raised-run.mjs');
    const r = missing ? { status: 1, stderr: `${how.program} is not on this PC` }
      : process.platform === 'win32' && fs.existsSync(tool) ? spawnSync(process.execPath, [tool, Buffer.from(how.line, 'utf8').toString('base64')], o) : spawnSync(how.line, { ...o, shell: true });
    if (r.status !== 0) {
      const why = `${how.line} in ${label}: ${String(r.stderr || r.stdout || r.error?.message || '').split(/\r?\n/).find((l) => l.trim()) || 'exit ' + r.status}`;
      say(`FAILED: ${why}; the packages there are not the ones of this lock file, so nothing runs on them`);
      return NOT_INSTALLED;
    }
    done[lock] = want;
    save();
    say(`PACKAGES ${label}: installed from ${path.posix.basename(lock)} (${how.line})`);
  }
  const tree = locks.length ? git(folder, ['rev-parse', 'HEAD^{tree}']) : '';
  if (tree && done[READY]?.tree !== tree) { done[READY] = { tree, modules }; save(); }
  return 0;
}

/**
 * 2026-12-22 (owner, 1.6.5): the first filling of a new clone on the second PC (second-pc-setup.mjs made the folder and put the
 * bundle in its .git): the one commit of the bundle checked out, its packages installed from the lock files, and "FILLED
 * <tree>" only when the files there are that commit's. Its `origin` is the clone itself: no address of a repository, and so no
 * login, goes there; remote-sync.sh sends every later commit in a bundle. Returns 0, or 1 after one FAILED line.
 */
export function fillClone({ project, commit, tree, autocrlf = '' }, say = console.log) {
  project = flat(project);
  const bundle = path.join(project, '.git', 'sanad-setup.bundle');
  try {
    if (!fs.existsSync(bundle)) { say('FAILED: the copy of the repository did not arrive'); return 1; }
    git(project, ['config', 'core.longpaths', 'true']);
    if (/^(?:true|false|input)$/.test(autocrlf)) git(project, ['config', 'core.autocrlf', autocrlf]);
    git(project, ['fetch', '-q', '.git/sanad-setup.bundle', 'HEAD']);
    if (git(project, ['rev-parse', 'FETCH_HEAD']) !== commit) { say('FAILED: the copy holds another commit'); return 1; }
    // A branch of its own keeps the history there when the clone moves to other code.
    git(project, ['branch', 'sanad-setup', commit]);
    git(project, ['remote', 'add', 'origin', '.']);
    git(project, ['fetch', '-q', 'origin']);
    git(project, ['-c', 'advice.detachedHead=false', 'checkout', '-q', '--detach', commit]);
    fs.rmSync(bundle, { force: true });
  } catch (e) { say(`FAILED: git there: ${String(e.stderr || e.message).split(/\r?\n/).find((l) => l.trim()) || 'git failed'}`); return 1; }
  if (installPackages({ project, folder: project }, say)) return 1;
  const got = git(project, ['rev-parse', 'HEAD^{tree}']);
  if (got !== tree) { say(`FAILED: the copy has tree ${got}, expected ${tree}`); return 1; }
  say(`FILLED ${got}`);
  return 0;
}

export function prepare({ project, folder, name, commit, owner, machine }, say = console.log) {
  project = flat(project); folder = flat(folder);
  if (folder !== taskFolder(project, name) || folder.toLowerCase() === project.toLowerCase()) { say(`FAILED: ${folder} is not the task folder of ${name}`); return 1; }
  fs.mkdirSync(recordDir(project), { recursive: true });
  const mine = readRecord(project, name);
  try {
    if (!fs.existsSync(folder)) {
      // What a removal that stopped half way left under its own name goes first: the record of it is written over below.
      if (mine && flat(mine.folder) === folder && isId(mine.id) && !emptyGrave(project, folder, name, mine)) say(`TASK-FOLDER: ${graveOf(folder, mine.id)} stands where an earlier removal stopped, and was left as it is (a file there is open, or it is not Sanad's any more)`);
      try { git(project, ['worktree', 'prune']); } catch { /* nothing to prune */ }
      git(project, ['-c', 'advice.detachedHead=false', 'worktree', 'add', '--detach', folder, commit]);
      const id = crypto.randomBytes(16).toString('hex');
      fs.writeFileSync(path.join(git(folder, ['rev-parse', '--absolute-git-dir']), ID_FILE), id + '\n');
      saveRecord(project, name, { folder, owner, machine, made: new Date().toISOString(), id });
      say(`TASK-FOLDER: made ${folder} for ${owner}`);
    } else {
      if (!mine || flat(mine.folder) !== folder) { say(`FAILED: ${folder} exists and was not made by Sanad; move or rename it there, then sync again`); return 1; }
      const own = ownRecord(project, folder, name, mine);
      // The word sends the work to the other PC, with this line as its reason (remote-sync.sh).
      if (!own && mine.id === undefined) { say(`FAILED: ${folder} was made before Sanad marked its folders, and it is not certain that nothing in it can be lost, so nothing in it was changed; rename or delete it there`); say('NOT-INSTALLED'); return 1; }
      if (!own) { say(`FAILED: ${folder} is not the work tree Sanad made there (something else stands in its place), so nothing in it was changed; move or rename it there, then sync again`); return 1; }
      // The tool's own folder: whatever an earlier run left in it is put back, so it holds the task's code only.
      // 2026-12-22 (review of 1.6.5): a file marked assume-unchanged or skip-worktree keeps its change through the reset and
      // out of git's status. A new index holds no such mark, so the reset below writes every file again.
      if (/^(?:[a-z]|S) /m.test(git(folder, ['-c', 'core.fsmonitor=false', 'ls-files', '-v'], { maxBuffer: 256 * 1024 * 1024 }))) git(folder, ['read-tree', 'HEAD']);
      git(folder, ['reset', '-q', '--hard']);
      git(folder, ['clean', '-fdq']);
      git(folder, ['-c', 'advice.detachedHead=false', 'checkout', '-q', '--detach', commit]);
    }
  } catch (e) { say(`FAILED: the task folder ${folder}: ${String(e.stderr || e.message).split(/\r?\n/).find((l) => l.trim()) || 'git failed'}`); return 1; }
  const packages = installPackages({ project, folder }, say);
  if (packages) { if (packages === NOT_INSTALLED) say('NOT-INSTALLED'); return 1; }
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
  let r = readRecord(project, name);
  const folder = taskFolder(project, name);
  if (!r || flat(r.folder) !== folder || folder.toLowerCase() === project.toLowerCase()) { say(`FAILED: no task folder record for ${name}`); return 1; }
  const other = () => { say(`FAILED: ${folder} is not the work tree Sanad made there, so it is left as it is`); return 1; };
  // The tool's folder is under the removal's own name already: the removal ends there, and what stands in the folder's place
  // now, if anything, is another's.
  const moved = isId(r.id) && (r.moved === true || isThere(graveOf(folder, r.id)));
  if (!moved && fs.existsSync(folder)) {
    // 2026-12-22 (review of 1.6.5): only the tool's own work tree is removed.
    r = ownRecord(project, folder, name, r);
    if (!r) return other();
    // The links go first, so nothing below can reach the project's own packages through them.
    try { for (const lock of locksOf(folder)) { const own = path.join(folder, path.posix.dirname(lock), 'node_modules'); if (isLink(own)) fs.unlinkSync(own); } } catch { /* no HEAD: nothing linked */ }
    try { fs.renameSync(folder, graveOf(folder, r.id)); } catch { say(`FAILED: ${folder} could not be removed (a file there is open)`); return 1; }
  }
  if (isId(r.id) && !emptyGrave(project, folder, name, r)) {
    const grave = graveOf(folder, r.id);
    const begun = readRecord(project, name)?.moved === true;
    if (begun && !isThere(path.join(grave, graveMark(r.id)))) { say(`FAILED: ${grave} is not what the removal of ${folder} left there, so it is left as it is`); return 1; }
    if (begun) { say(`FAILED: ${folder} could not be removed (a file there is open); what is left of it is in ${grave}`); return 1; }
    // Something else took the folder's place after the look above: it goes back and is kept.
    try { if (!isThere(folder)) fs.renameSync(grave, folder); } catch { /* it stays under this name */ }
    if (isThere(grave)) { say(`FAILED: ${grave} is not the work tree Sanad made there, so it is left as it is`); return 1; }
    return other();
  }
  try { git(project, ['worktree', 'prune']); } catch { /* nothing to prune */ }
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
  } else if (cmd === 'fill') {
    process.exitCode = fillClone({ project: opt('project'), commit: opt('commit'), tree: opt('tree'), autocrlf: opt('autocrlf') });
  } else if (cmd === 'stale') {
    const input = fs.readFileSync(0, 'utf8');
    for (const l of stale(input, { top: opt('top'), name: opt('name'), machine: opt('machine') })) console.log(l);
  } else { console.error('usage: task-folder.mjs where <folder> | prepare … | stale … | remove …'); process.exitCode = 2; }
}
