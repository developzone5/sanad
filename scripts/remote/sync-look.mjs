#!/usr/bin/env node
// sync-look.mjs — the first connection of remote-sync.sh: does the second PC already hold exactly this code?
//
// 2026-12-22 (owner, 1.6.5 addition): "Fewer connections per run on the second PC. … remote-sync.sh first asks, in one
// connection, whether the task folder there already holds exactly this tree, clean, with the current run tools; when it
// does, it prints SYNCED at once and sends nothing; the other steps of a sync share connections wherever one step does not
// need the answer of another. Every check stays". Before, every sync opened about nine connections one after the other.
//
// remote-sync.sh sends this file itself over the connection's input (`node --input-type=module - <request>`), so the look is
// always this Sanad's own, never an old copy left there. It imports only Node's own modules for that reason. It says yes
// only when all of these hold, the same conditions a full sync (task-folder.mjs prepare) leaves behind:
//   - the folder has the tool's own record, is that work tree of the clone itself, and its commit's tree is exactly the tree
//     asked for;
//   - git shows no changed, staged or new file there, and no file carries a mark that would hide a change;
//   - the packages of every package-lock.json are installed there for this lock file and package.json, with no
//     node_modules link left; with another lock file, task-folder.mjs's own note says the same of this very tree;
//   - every run tool in the clone has the content of this Sanad's own file (sha256, never its name or date).
// Anything else, any error included, is "other": the full sync runs. For that sync the same connection also says whether the
// base commit is there (its origin is fetched only when it is not: 1.6.8) and whether the run tools are current.
//
// Commands:
//   ask <mode> <clone there> <folder there> <name> <tree> <base or ''>   (here) prints "<nonce> <request, base64>"
//   stage <folder here>    (here) copies the run tools to <folder>, laid out as they go to <clone>/.git/
//   -  <request>           (there) prints one line: LOOK <nonce> <same|other> <commit|-> <fetched|-> <base|-> <tools|-> END
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const flat = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');

// ---- here ----

/** The run tools remote-sync.sh keeps in the clone: [path under <clone>/.git/, this Sanad's file]. */
export async function runTools() {
  const gate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'gate', 'scripts');
  const { raisedTools } = await import(new URL('../../skills/gate/scripts/raised-run.mjs', import.meta.url));
  return [['sanad-task-folder.mjs', fileURLToPath(new URL('./task-folder.mjs', import.meta.url))],
    ...[...raisedTools(gate), 'bound-run.mjs'].map((n) => [`sanad-run/${n}`, path.join(gate, n)])];
}

// ---- on the second PC ----

/** The commit `folder` stands on when it is the task folder `name` of `project`, holding `tree` with nothing changed and its packages installed; else '' or a throw. */
export function holds({ project, folder, name, tree }) {
  const git = (...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const record = JSON.parse(fs.readFileSync(path.join(project, '.git', 'sanad-tasks', name + '.json'), 'utf8'));
  if (flat(record.folder) !== flat(folder)) return '';
  // 2026-12-22 (review of 1.6.5): the record names the folder only; what stands there now must be that work tree of this clone, as
  // task-folder.mjs ownWorkTree says it (this file goes there alone, so it holds the check itself).
  const real = (p) => { const at = flat(fs.realpathSync.native(p)); return process.platform === 'win32' ? at.toLowerCase() : at; };
  const own = git('rev-parse', '--absolute-git-dir');
  if (real(git('rev-parse', '--show-toplevel')) !== real(folder) || real(path.resolve(folder, git('rev-parse', '--git-common-dir'))) !== real(path.join(project, '.git'))
    || real(path.resolve(own, fs.readFileSync(path.join(own, 'gitdir'), 'utf8').trim())) !== real(path.join(folder, '.git'))) return '';
  // 2026-12-22 (third review of 1.6.5): and the very one the tool made: it holds the id of the record (task-folder.mjs ID_FILE). A
  // record from before the ids gets one in the full sync.
  if (!/^[0-9a-f]{32}$/.test(String(record.id || '')) || fs.readFileSync(path.join(own, 'sanad-task-id'), 'utf8').trim() !== record.id) return '';
  const commit = git('rev-parse', 'HEAD');
  if (!tree || git('rev-parse', 'HEAD^{tree}') !== tree) return '';
  // A file marked assume-unchanged or skip-worktree can hold a change that git's status never names (same review).
  if (/^(?:[a-z]|S) /m.test(git('-c', 'core.fsmonitor=false', 'ls-files', '-v'))) return '';
  // As task-folder.mjs prepare: every lock file's packages, and no node_modules link in the places it clears.
  const files = git('ls-tree', '-r', '--name-only', 'HEAD').split(/\r?\n/).filter((f) => !/(^|\/)node_modules\//.test(f));
  const locks = files.filter((f) => /(^|\/)package-lock\.json$/.test(f));
  // The other lock files: task-folder.mjs looked at the packages of all of them for exactly this tree, and they are still there.
  if (files.some((f) => /(^|\/)(?:pnpm-lock\.yaml|yarn\.lock|packages\.lock\.json)$/.test(f))) {
    const ready = JSON.parse(fs.readFileSync(path.join(own, 'sanad-installed.json'), 'utf8'))[':ready'];
    if (!ready || ready.tree !== tree || !Array.isArray(ready.modules) || !ready.modules.every((m) => fs.existsSync(path.join(folder, m)))) return '';
  }
  const spots = ['node_modules', ...locks.map((l) => path.posix.join(path.posix.dirname(l), 'node_modules')), ...fs.readdirSync(folder).map((d) => d + '/node_modules')];
  for (const rel of spots) { try { if (fs.lstatSync(path.join(folder, rel)).isSymbolicLink()) return ''; } catch { /* none there */ } }
  for (const lock of locks) {
    const dir = path.posix.dirname(lock) === '.' ? '' : path.posix.dirname(lock) + '/';
    let manifest = '';
    try { manifest = git('rev-parse', `HEAD:${dir}package.json`); } catch { /* no package.json */ }
    if (fs.readFileSync(path.join(folder, dir, 'node_modules', '.sanad-lock'), 'utf8').trim() !== `${git('rev-parse', `HEAD:${lock}`)} ${manifest}`.trim()) return '';
  }
  if (git('status', '--porcelain', '--untracked-files=all')) return '';
  // Read last, so a sync that moved the folder during this look shows.
  return git('rev-parse', 'HEAD') === commit ? commit : '';
}

function look(ask) {
  const project = flat(ask.project), out = { state: 'other', commit: '-', fetched: '-', base: '-', tools: '-' };
  const quietly = (run) => { try { return run(); } catch { return ''; } };
  const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (Array.isArray(ask.tools) && ask.tools.length && ask.tools.every(([rel, sum]) => quietly(() => sha256(path.join(project, '.git', rel))) === sum)) out.tools = 'tools';
  if (ask.mode === 'task' && out.tools === 'tools') {
    const commit = quietly(() => holds({ ...ask, project }));
    if (commit) return { ...out, state: 'same', commit };
  }
  // 2026-12-24 (owner, 1.6.8 item 1): "look for the base commit there first and fetch only when it is missing".
  const has = () => quietly(() => git('cat-file', '-t', ask.base)) === 'commit';
  if (ask.base && !has()) out.fetched = quietly(() => { git('fetch', '-q', 'origin'); return 'fetched'; }) || '-';
  if (ask.base && has()) out.base = ask.base;
  return out;
}

const [first, ...rest] = process.argv.slice(1);
if (first === '-') {
  const ask = JSON.parse(Buffer.from(String(rest[0]), 'base64').toString('utf8'));
  const r = look(ask);
  console.log(`LOOK ${ask.nonce} ${r.state} ${r.commit} ${r.fetched} ${r.base} ${r.tools} END`);
} else if (first && path.resolve(first).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()) {
  const [cmd, ...words] = rest;
  if (cmd === 'ask') {
    const [mode, project, folder, name, tree, base] = words;
    const nonce = randomBytes(12).toString('hex');
    const tools = (await runTools()).map(([rel, file]) => [rel, sha256(file)]);
    console.log(`${nonce} ${Buffer.from(JSON.stringify({ nonce, mode, project, folder, name, tree, base: base || '', tools }), 'utf8').toString('base64')}`);
  } else if (cmd === 'stage' && words[0]) {
    for (const [rel, file] of await runTools()) { const to = path.join(words[0], rel); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(file, to); }
  } else { console.error('usage: sync-look.mjs ask <mode> <clone> <folder> <name> <tree> <base> | stage <folder>'); process.exitCode = 2; }
}
