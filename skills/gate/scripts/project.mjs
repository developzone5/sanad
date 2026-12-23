#!/usr/bin/env node
// project.mjs — what Sanad knows about a repository, learned once and kept for every task.
//
// 2026-11-30 (owner, part D task 2; test 6 and test 5: several minutes of every task went to facts about the project
// that each task found out again: the side folders and test commands, a missing package install, the pinned Node,
// the suite test that always times out, the browser check's accounts, the values a screen shows in more than one
// place). One run per repository saves them; `sanad.mjs start` reads the record and prints it.
//
// The record lives in the state folder, keyed by the repository's git common folder, so every work tree of the same
// clone shares it. The state folder is per machine, so the record is too: another machine learns its own. It prints
// and prepares only; no guard reads it to say pass.
//
// 2026-12-11 (owner: "On the first task in a repo say whether its stack is proven or not."): the lines always say
// whether stack.mjs calls the stack proven, even before the first record.
// 2026-12-11 (owner, later the same day: "Do not ask the developer first. Sanad finds the test command and the build
// command by itself, in this order: the project's own files; the project's own GitHub workflow or other CI file, which
// names the real commands; then the usual commands of that language. It runs what it found once to see that it works.
// It asks the developer only when all three fail, and then once."): a stack that is not proven gets one RUN line for
// `detect`, which tries the candidates (commandCandidates) and saves the first that works, per kind, with its source.
//
// Usage: node project.mjs learn --repo <repo> [--accounts "<where the test accounts are, the owner's words>"]
//                           [--set base=<branch>] [--set node.local=<node path>]
//                           [--set test=<the owner's test command>] [--set build=<the owner's build command>]
//        node project.mjs detect --repo <repo> [--timeout-min <minutes for each command, default 15>]
//        node project.mjs show --repo <repo>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { lineCommand, lineStop } from './win-command.mjs';
import { spawnInJob, spawnLineInJob } from './win-job.mjs';
import { readStack, PYTHON_MARKERS } from './stack.mjs';
import { learningLines } from './learnings.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `project.mjs — what Sanad knows about a repository, learned once and kept for every task.
Usage: node project.mjs learn --repo <repo> [--accounts "<where the test accounts are, the owner's words>"]
            [--set base=<branch>] [--set node.local=<node path>] [--set test=<the owner's test command>] [--set build=<the owner's build command>]
       node project.mjs detect --repo <repo> [--timeout-min <minutes for each command, default 15>]
       node project.mjs show --repo <repo>
Exit 2: usage error.
Example: node {script} learn --repo /work/shop --set test="npm test"`);

export const VERSION = 1;
// 2026-12-12 (PR 2 item 5, D5): "Questions are asked at the plan stop only": a question this record needs from the owner
// (the test accounts, a test or build command that none of the found ones runs) goes into the plan message, once.
export const PLAN_ASK = 'ASK the owner once, at the plan stop, in the plan message (never in the middle of the task): ';
const stateDir = () => process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
const fwd = (p) => String(p).replace(/\\/g, '/');

function git(repo, args) {
  try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, timeout: 30000 }).replace(/\r?\n$/, ''); }
  catch { return ''; }
}
// Review (2026-12-11, N7): only Windows folders ignore case. On Linux /work/App and /work/app are two clones, and must
// keep two records; macOS keeps the spelling its real path gives. Windows keys stay as they were (lower case).
export const canonicalPath = (dir, platform = process.platform) => {
  let d = dir;
  try { d = fs.realpathSync.native(dir); } catch { /* keep */ }
  const p = fwd(path.resolve(d));
  return platform === 'win32' ? p.toLowerCase() : p;
};
const canonical = (dir) => canonicalPath(dir);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

const keyOf = (common) => crypto.createHash('sha1').update(common).digest('hex').slice(0, 16);
const commonOf = (dir) => git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);

/** The repository's top folder and its git common folder (one per clone, shared by its work trees). */
export function repoKey(repo, platform = process.platform) {
  const top = git(path.resolve(repo), ['rev-parse', '--show-toplevel']);
  if (!top) throw new Error('not a git repository: ' + repo);
  const common = canonicalPath(commonOf(top) || path.join(top, '.git'), platform);
  const key = keyOf(common);
  if (platform !== 'win32') adoptLegacy(common, key, platform);
  return { top: path.resolve(top), common, key };
}
export const recordFile = (key) => path.join(stateDir(), 'project', `${key}.json`);

/**
 * 2026-12-11 (owner, PR 1 item 11, open item 5 of PR #108): before N7 every key was made from the lower-case path, so on
 * Linux and macOS a clone at /work/App lost its saved record after the update. Its old record (under the lower-case key)
 * is taken over, renamed to the new key, only when the folder it was learned in is this same clone (same git common
 * folder). A second clone at a path that differs only by case does not take it.
 */
function adoptLegacy(common, key, platform) {
  const legacy = keyOf(common.toLowerCase());
  const file = recordFile(key), old = recordFile(legacy);
  if (legacy === key || fs.existsSync(file) || !fs.existsSync(old)) return;
  const record = readJson(old);
  const learnedIn = record && typeof record.learnedIn === 'string' ? record.learnedIn : '';
  if (!learnedIn || !fs.existsSync(learnedIn)) return;
  const theirs = commonOf(learnedIn);
  if (!theirs || canonicalPath(theirs, platform) !== common) return;
  try {
    fs.renameSync(old, file);
    const log = path.join(path.dirname(old), `${legacy}-detect.log`);
    if (fs.existsSync(log)) fs.renameSync(log, path.join(path.dirname(old), `${key}-detect.log`));
  } catch { /* another run took it first: the record is read from where it is now */ }
}

// The files a record is learned from; a change in one of them makes the record old.
const SOURCE = /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|\.nvmrc|\.node-version|[^/]+\.csproj|[^/]+\.sln)$/i;
const SKIP = /(?:^|\/)(?:node_modules|\.claude|\.agents|\.codex|vendor|dist|build|bin|obj)\//i;

function tracked(top) { return git(top, ['ls-files', '-z']).split('\0').filter(Boolean); }
/** Blob ids of the source files, from the index of this work tree, with uncommitted edits hashed. '' for a file gone. */
export function sourceIds(top, files) {
  const out = {};
  for (const f of files) {
    try { out[f] = git(top, ['hash-object', '--', f]) || ''; } catch { out[f] = ''; }
  }
  return out;
}

const testRunner = (pkg) => {
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const script = String((pkg.scripts || {}).test || '');
  if ('vitest' in deps || /\bvitest\b/.test(script)) return 'vitest';
  if ('jest' in deps || /\bjest\b/.test(script)) return 'jest';
  return script ? 'npm' : '';
};
const TEST_PROJECT = /Microsoft\.NET\.Test\.Sdk|\bxunit\b|\bnunit\b|MSTest\.TestFramework/i;

/** The pinned Node: its version and where it came from, and the local and test-machine binaries when known. */
function nodePin(top, folders, set) {
  let version = '', from = '';
  for (const dir of ['', ...folders]) {
    for (const name of ['.nvmrc', '.node-version']) {
      const f = path.join(top, dir, name);
      if (!version && fs.existsSync(f)) { version = fs.readFileSync(f, 'utf8').trim().replace(/^v/, ''); from = fwd(path.join(dir, name)); }
    }
    const pkg = readJson(path.join(top, dir, 'package.json'));
    if (!version && pkg && pkg.engines && pkg.engines.node) { version = String(pkg.engines.node); from = fwd(path.join(dir, 'package.json')) + ' engines.node'; }
  }
  const remote = git(top, ['config', '--get', 'sanad.remoteNode']);
  const remoteVersion = (/node-v(\d+\.\d+\.\d+)/.exec(remote) || [])[1] || '';
  if (!version && remoteVersion) { version = remoteVersion; from = 'git config sanad.remoteNode (the test machine)'; }
  let local = set['node.local'] || git(top, ['config', '--get', 'sanad.localNode']);
  if (!local && version) {
    const want = /^\d+\.\d+\.\d+$/.test(version) ? `node-v${version}-` : `node-v${(/\d+/.exec(version) || [''])[0]}.`;
    const tools = path.join(os.homedir(), 'tools');
    let dirs = [];
    try { dirs = fs.readdirSync(tools).filter((d) => d.startsWith(want)).sort().reverse(); } catch { /* no tools folder */ }
    for (const d of dirs) {
      const bin = path.join(tools, d, process.platform === 'win32' ? 'node.exe' : path.join('bin', 'node'));
      if (fs.existsSync(bin)) { local = fwd(bin); break; }
    }
  }
  return { version, from, local: local ? fwd(local) : '', remote: remote ? fwd(remote) : '' };
}

/** Each side: a package folder with a test runner (page) or a .NET test project (server). */
function sidesOf(top, files, node) {
  const sides = [];
  const pkgs = files.filter((f) => /(?:^|\/)package\.json$/.test(f) && !SKIP.test(f));
  for (const f of pkgs) {
    const pkg = readJson(path.join(top, f));
    const runner = pkg && testRunner(pkg);
    if (!runner) continue;
    const dir = path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f);
    const nodeBin = node.local || 'node';
    // The words of the command, one each (a Node path may hold a space); `test` is the same command as one line.
    // Review (2026-11-30): the package's own test script keeps its options (`vitest run --config x.ts`): a plain
    // `vitest run` could run another suite. A script that is not one plain runner call runs through npm as written.
    const script = String((pkg.scripts || {}).test || '').trim();
    const words = /^[\w@./:=,+-]+(?:\s+[\w@./:=,+-]+)*$/.test(script) ? script.split(/\s+/) : null;
    const own = words && (words[0] === 'vitest' || words[0] === 'jest') ? words : null;
    const rest = own ? own.slice(1) : [];
    const command = own && own[0] === 'vitest' ? [nodeBin, 'node_modules/vitest/vitest.mjs', ...(rest[0] === 'run' ? rest : ['run', ...rest.filter((w) => w !== 'run')])]
      : own && own[0] === 'jest' ? [nodeBin, 'node_modules/jest/bin/jest.js', ...rest]
        : !script && runner === 'vitest' ? [nodeBin, 'node_modules/vitest/vitest.mjs', 'run']
          : !script && runner === 'jest' ? [nodeBin, 'node_modules/jest/bin/jest.js'] : ['npm', 'test', '--'];
    sides.push({ name: 'page', cwd: dir, test: command.map(q).join(' '), command, runner, server: false });
  }
  const projects = files.filter((f) => /\.csproj$/i.test(f) && !SKIP.test(f) && TEST_PROJECT.test(fs.readFileSync(path.join(top, f), 'utf8')));
  for (const f of projects) {
    // The folder that holds the solution above the test project, else the folder above the project's own.
    let dir = path.posix.dirname(path.posix.dirname(f));
    for (let d = path.posix.dirname(f); d && d !== '.'; d = path.posix.dirname(d)) if (files.some((x) => path.posix.dirname(x) === d && /\.sln$/i.test(x))) { dir = d; break; }
    if (dir === '.') dir = '';
    const command = ['dotnet', 'test', dir ? path.posix.relative(dir, f) : f];
    sides.push({ name: 'server', cwd: dir, test: command.map(q).join(' '), command, runner: 'dotnet', server: true });
  }
  // Two sides of one kind get their folder's name.
  for (const s of sides) if (sides.filter((o) => o.name === s.name).length > 1) s.name = `${s.name}-${path.posix.basename(s.cwd || 'root')}`;
  return sides;
}

function installsOf(files) {
  const out = [];
  for (const f of files) {
    const dir = path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f);
    if (SKIP.test(f)) continue;
    if (/(?:^|\/)package-lock\.json$/.test(f)) out.push({ dir, command: 'npm ci' });
    else if (/(?:^|\/)pnpm-lock\.yaml$/.test(f)) out.push({ dir, command: 'pnpm install --frozen-lockfile' });
    else if (/(?:^|\/)yarn\.lock$/.test(f)) out.push({ dir, command: 'yarn install --frozen-lockfile' });
  }
  return out;
}

/**
 * The tests that failed only by their timeout in past suites of this repository: the evidence helper writes a
 * `<spec>-rerun-timeouts.json` beside the suite spec, naming those test files, when a suite failed by timeouts only.
 * Read from the notes folders of past tasks of the same clone (the state folder's work tree pointers).
 */
function knownTimeouts(common) {
  const count = new Map();
  let pointers = [];
  try { pointers = fs.readdirSync(path.join(stateDir(), 'sanad-task')).map((n) => readJson(path.join(stateDir(), 'sanad-task', n))).filter(Boolean); } catch { /* none */ }
  const seen = new Set();
  for (const p of pointers) {
    if (!p.notes || seen.has(p.notes)) continue;
    // A past work tree may be gone: then it counts only when its pointer named a folder of this clone's family.
    const repo = typeof p.repo === 'string' ? p.repo : '';
    const theirs = repo && fs.existsSync(repo) ? canonical(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']) || '') : '';
    if (theirs !== common) continue;
    seen.add(p.notes);
    for (const spec of findFiles(p.notes, /-rerun-timeouts\.json$/, 3)) {
      const j = readJson(spec);
      const words = j ? [j.executable, ...(j.args || [])].join(' ').split(/\s+/) : [];
      for (const w of words) if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(w)) count.set(fwd(w), (count.get(fwd(w)) || 0) + 1);
    }
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([file, times]) => ({ file, times }));
}
function findFiles(dir, re, depth) {
  const out = [];
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of list) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth > 0 && e.name !== 'node_modules') out.push(...findFiles(p, re, depth - 1));
    else if (e.isFile() && re.test(e.name)) out.push(p);
  }
  return out;
}

/**
 * The values a screen shows in more than one place: a string union type or an enum whose members (two or more of
 * them) appear in two or more page files. A change to how one place shows such a value is a change for all of them.
 */
const UNION = /\btype\s+(\w+)\s*=\s*((?:\s*\|?\s*(['"])[^'"\n]+\3)+)\s*;/g;
const ENUM = /\benum\s+(\w+)\s*\{([^}]*)\}/g;
const PAGE_FILE = /\.(?:tsx|jsx|vue|svelte)$|\.[cm]?[jt]s$/i;
const NOT_SHOWN = /\.(?:test|spec|d)\.[^/]+$|(?:^|\/)(?:__tests__|tests?|i18n|locales?|types)\//i;
function sharedValues(top, files, sides) {
  const pageDirs = sides.filter((s) => !s.server).map((s) => (s.cwd ? s.cwd + '/' : ''));
  const inPage = (f) => pageDirs.some((d) => f.startsWith(d));
  const sets = [];
  for (const f of files) {
    if (SKIP.test(f) || !/\.(?:[cm]?ts|tsx|cs)$/i.test(f)) continue;
    let text = '';
    try { text = fs.readFileSync(path.join(top, f), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(UNION)) {
      const members = [...m[2].matchAll(/(['"])([^'"\n]+)\1/g)].map((x) => x[2]);
      if (members.length >= 3) sets.push({ name: m[1], members, from: f });
    }
    for (const m of text.matchAll(ENUM)) {
      const members = m[2].split(',').map((s) => s.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '').replace(/=.*$/s, '').replace(/\[[^\]]*\]/g, '').trim()).filter((s) => /^\w+$/.test(s));
      if (members.length >= 3) sets.push({ name: m[1], members, from: f });
    }
  }
  const pages = files.filter((f) => inPage(f) && PAGE_FILE.test(f) && !NOT_SHOWN.test(f) && !SKIP.test(f));
  const texts = new Map();
  for (const f of pages) { try { texts.set(f, fs.readFileSync(path.join(top, f), 'utf8')); } catch { /* skip */ } }
  // A value a screen shows reads like a name (Teacher, DRAFT, InProgress); a plain lower-case word (add, sort, title)
  // is in every file and says nothing. Two lists with the same values are one value: their names are joined.
  const valueLike = (m) => /^[A-Z]/.test(m);
  const byMembers = new Map();
  for (const s of sets) {
    const members = s.members.filter(valueLike);
    if (members.length < 3) continue;
    const key = [...members].sort().join(',');
    const had = byMembers.get(key);
    if (had) { if (!had.names.includes(s.name)) had.names.push(s.name); continue; }
    byMembers.set(key, { names: [s.name], members, from: s.from });
  }
  const out = [];
  for (const s of byMembers.values()) {
    const shownIn = [];
    for (const [f, t] of texts) {
      if (f === s.from) continue;
      const hits = s.members.filter((m) => t.includes(`'${m}'`) || t.includes(`"${m}"`) || t.includes(`\`${m}\``) || s.names.some((n) => t.includes(`${n}.${m}`)));
      if (hits.length >= 2) shownIn.push(f);
    }
    if (shownIn.length >= 2) out.push({ name: s.names.join(' = '), members: s.members, definedIn: s.from, shownIn: shownIn.sort() });
  }
  return out.sort((a, b) => b.shownIn.length - a.shownIn.length || (a.name < b.name ? -1 : 1));
}

/**
 * Learn the record of a repository and save it. `accounts` and `set` are the owner's words and corrections.
 * `set.test` and `set.build` are the owner's answer when `detect` found no working command (from: "the owner"). The
 * saved commands, found or given, are kept by a later learn, as `accounts` is. They are this machine's: the record is
 * in this machine's state folder.
 */
export function learn({ repo, accounts = '', set = {} }) {
  const { top, common, key } = repoKey(repo);
  const file = recordFile(key);
  const old = readJson(file) || {};
  const files = tracked(top);
  const node = nodePin(top, files.filter((f) => /(?:^|\/)package\.json$/.test(f) && !SKIP.test(f)).map((f) => path.posix.dirname(f)).filter((d) => d !== '.'), set);
  const sides = sidesOf(top, files, node);
  const integration = git(top, ['config', '--get', 'sanad.integration']);
  const base = set.base || integration || git(top, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, '') || 'main';
  // Review (2026-11-30): Sanad's checks read the base from git config sanad.integration; a base learned elsewhere is
  // only a fact here, and the printed line says how to set it.
  const baseFrom = set.base ? 'the owner (--set base)' : integration ? 'git config sanad.integration' : 'origin HEAD';
  const sources = files.filter((f) => SOURCE.test(f) && !SKIP.test(f));
  const record = {
    version: VERSION, learnedAt: new Date().toISOString(), common, learnedIn: fwd(top),
    base, baseFrom, sanadBase: integration || '', sides, installs: installsOf(files), node,
    knownTimeouts: knownTimeouts(common),
    accounts: String(accounts || old.accounts || '').trim(),
    commands: mergeCommands(old.commands, set),
    sharedValues: sharedValues(top, files, sides),
    sources: sourceIds(top, sources),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(record, null, 2));
  fs.renameSync(temp, file);
  return { record, file };
}

/** The saved record of the repository holding `repo`, with the source files that changed since: { record, file, old }. */
export function readProject(repo) {
  let k;
  try { k = repoKey(repo); } catch { return null; }
  const file = recordFile(k.key);
  const record = readJson(file);
  if (!record || record.version !== VERSION) return { record: null, file, old: [], top: k.top };
  const now = sourceIds(k.top, Object.keys(record.sources || {}));
  const current = tracked(k.top).filter((f) => SOURCE.test(f) && !SKIP.test(f));
  const old = [...new Set([...Object.keys(record.sources || {}).filter((f) => now[f] !== record.sources[f]), ...current.filter((f) => !(f in (record.sources || {})))])].sort();
  return { record, file, old, top: k.top };
}

/** The lines `start` and `show` print. */
export function projectLines(p, gate = path.dirname(fileURLToPath(import.meta.url)), { notes = '' } = {}) {
  const learnCmd = (top) => `node ${q(fwd(path.join(gate, 'project.mjs')))} learn --repo ${q(fwd(top))}`;
  if (!p) return [];
  // 2026-12-12 (PR 2 item 11, D11): the learnings of earlier tasks in this repository, printed at every task start with the
  // record; one whose file changed since is marked OLD, to check against the code before it is used. None: no line.
  const learned = learningLines(p.top, gate);
  if (!p.record) return [`PROJECT: no record for this repository yet — run it once: ${learnCmd(p.top)}`, stackLine(p, learnCmd), ...learned];
  const r = p.record;
  const out = [`PROJECT: record of ${r.learnedAt.slice(0, 10)} (${fwd(p.file)})${p.old.length ? ` — OLD, these changed since: ${p.old.slice(0, 5).join(', ')}${p.old.length > 5 ? ', …' : ''}; learn again: ${learnCmd(p.top)}` : ''}`];
  out.push(stackLine(p, learnCmd));
  out.push(`PROJECT base: ${r.base}${r.baseFrom === 'origin HEAD' && !r.sanadBase ? ` (from origin HEAD; Sanad's checks read git config sanad.integration, which is not set: git -C ${q(fwd(p.top))} config sanad.integration ${r.base})` : ''}`);
  // Review (2026-11-30): each side is a ready start line for the side the change touches, never a side of every task
  // (a page-only fix needs no server proof); its command runs the changed test files, named at its end.
  for (const s of r.sides) out.push(`PROJECT side ${s.name} (name it only when the change touches it): node ${q(fwd(path.join(gate, 'sanad.mjs')))} start --repo ${q(fwd(p.top))} --notes ${notes ? q(fwd(notes)) : 'NOTES'} --side ${s.name}${s.cwd ? ` --cwd ${q(fwd(path.join(p.top, s.cwd)))}` : ''}${s.server ? ' --server' : ''} -- ${s.test} <the changed test files>`);
  for (const i of r.installs) out.push(`PROJECT packages: cd ${q(fwd(path.join(p.top, i.dir)))} && ${i.command}`);
  if (r.node.version || r.node.local) out.push(`PROJECT node: ${r.node.version || 'unknown'} (${r.node.from || 'no pin file'})${r.node.local ? `; here: ${r.node.local}` : ''}${r.node.remote ? `; test machine: ${r.node.remote}` : ''}`);
  // Review (2026-11-30): a pinned version with no copy here runs on whatever `node` the PATH holds; said, never silent.
  if (r.node.version && !r.node.local && r.sides.some((s) => Array.isArray(s.command) && s.command[0] === 'node')) out.push(`PROJECT WARNING: Node ${r.node.version} is pinned but no copy of it was found here: the side commands run the PATH's node, which may be another version. Point at it: ${learnCmd(p.top)} --set node.local=<path to node ${r.node.version}>`);
  if (r.knownTimeouts.length) out.push(`PROJECT known timeouts (failed only by time in past suites, not by a change): ${r.knownTimeouts.map((t) => `${t.file} ×${t.times}`).join(', ')}`);
  // 2026-12-12 (PR 2 item 5, D5: questions come at the plan stop only): the one question goes with the plan, never mid-task.
  out.push(r.accounts ? `PROJECT test accounts: ${r.accounts}` : `${PLAN_ASK}where are the browser check's test accounts? (only when the change touches a page) Then: ${learnCmd(p.top)} --accounts "<the owner's words>"`);
  for (const v of r.sharedValues.slice(0, 8)) out.push(`PROJECT shown in ${v.shownIn.length} places: ${v.name} (${v.members.slice(0, 6).join(', ')}${v.members.length > 6 ? ', …' : ''}) — ${v.shownIn.slice(0, 6).join(', ')}${v.shownIn.length > 6 ? ', …' : ''}`);
  out.push(...learned);
  return out;
}
const q = (s) => (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/**
 * The stack line of every task start, with or without a record (stack.mjs readStack). Proven: said. Not proven: the
 * saved commands and where they came from; none saved yet, a RUN line for `detect` (never a question first); detect
 * found none and asked the owner, said. A stack that cannot be read is said, and the task goes on.
 */
function stackLine(p, learnCmd) {
  let s;
  try { s = readStack(p.top); } catch (e) { return `PROJECT stack: not read here (${String(e && e.message).split('\n')[0]})`; }
  if (s.proven) return `PROJECT stack: proven (${s.line})`;
  const c = (p.record && p.record.commands) || {};
  if (c.test || c.build) return `PROJECT stack: not proven (${s.line}) — commands: ${KINDS.map((k) => commandPart(c, k, 'none found')).join(' · ')}`;
  if (Array.isArray(c.asked) && c.asked.length) return `PROJECT stack: not proven — no working commands found; the owner was asked (${c.asked.join(', ')})`;
  return `RUN once, before the task's code (do not ask the owner): ${learnCmd(p.top).replace(/ learn --repo /, ' detect --repo ')}`;
}

const KINDS = ['test', 'build'];
const commandPart = (c, k, none) => (c[k] ? `${k}: ${c[k]} (from ${c[`${k}From`] || 'the owner'})` : `${k}: ${none}`);

/** The saved commands with the owner's answer (--set test=/build=) put in: kept by every later learn. */
function mergeCommands(old, set) {
  const c = { ...(old && typeof old === 'object' ? old : {}) };
  for (const k of KINDS) {
    if (set[k]) { c[k] = String(set[k]); c[`${k}From`] = 'the owner'; }
    else { c[k] = String(c[k] || ''); c[`${k}From`] = c[k] ? String(c[`${k}From`] || 'the owner') : ''; }
  }
  return c;
}

/**
 * The test and build commands to try, in the owner's order: (a) the project's own files that name a command, (b) the
 * project's CI files, (c) the usual commands of the language its marker files show. Each kind: [{ command, from }],
 * the first source of a command kept. `files`: the tracked file names (forward slashes); `read(name)`: a file's text.
 * The commands are for this machine's shell (`platform`): a wrapper script is `./mvnw` on one and `mvnw.cmd` on another.
 */
export function commandCandidates(files, read, platform = process.platform) {
  const out = { test: [], build: [] };
  const add = (kind, command, from) => { const c = String(command || '').trim(); if (c && !out[kind].some((x) => x.command === c)) out[kind].push({ command: c, from }); };
  const kept = files.filter((f) => !SKIP.test(f));
  const has = (n) => kept.includes(n);
  const json = (n) => { try { return JSON.parse(read(n)); } catch { return null; } };
  const win = platform === 'win32';
  const py = win ? 'python' : 'python3';

  // (a) The project's own files that name a command.
  if (has('package.json')) {
    const scripts = (json('package.json') || {}).scripts || {};
    const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
    // npm init's own test script only fails ("no test specified"): it names no command.
    if (typeof scripts.test === 'string' && scripts.test.trim() && !/no test specified/i.test(scripts.test)) add('test', `${pm} test`, 'package.json scripts.test');
    if (typeof scripts.build === 'string' && scripts.build.trim()) add('build', pm === 'yarn' ? 'yarn build' : `${pm} run build`, 'package.json scripts.build');
  }
  const make = ['GNUmakefile', 'makefile', 'Makefile'].find(has);
  if (make) { const t = read(make); for (const k of KINDS) if (new RegExp(`^${k}\\s*:(?!=)`, 'm').test(t)) add(k, `make ${k}`, `${make} target ${k}`); }
  const just = ['justfile', 'Justfile', '.justfile'].find(has);
  if (just) { const t = read(just); for (const k of KINDS) if (new RegExp(`^${k}(?:[ \\t][^:=\\n]*)?:(?!=)`, 'm').test(t)) add(k, `just ${k}`, `${just} recipe ${k}`); }
  const taskfile = ['Taskfile.yml', 'Taskfile.yaml'].find(has);
  if (taskfile) {
    const tasks = /^tasks:[ \t]*\r?\n([\s\S]*)/m.exec(read(taskfile));
    if (tasks) for (const k of KINDS) if (new RegExp(`^[ ]{2}${k}:`, 'm').test(tasks[1])) add(k, `task ${k}`, `${taskfile} task ${k}`);
  }
  if (has('composer.json')) {
    const scripts = (json('composer.json') || {}).scripts || {};
    if (scripts.test) add('test', 'composer test', 'composer.json scripts.test');
    if (scripts.build) add('build', 'composer run-script build', 'composer.json scripts.build');
  }
  if (has('pyproject.toml')) {
    const sections = tomlSections(read('pyproject.toml'));
    for (const [section, runner] of [['tool.pdm.scripts', 'pdm run'], ['tool.hatch.envs.default.scripts', 'hatch run'], ['tool.poe.tasks', 'poe'], ['tool.taskipy.tasks', 'task']]) {
      for (const k of KINDS) {
        if (new RegExp(`^${k}\\s*=`, 'm').test(sections.get(section) || '') || sections.has(`${section}.${k}`)) add(k, `${runner} ${k}`, `pyproject.toml [${section}] ${k}`);
      }
    }
    if (sections.has('tool.pytest.ini_options')) add('test', `${py} -m pytest`, 'pyproject.toml [tool.pytest.ini_options]');
    if (sections.has('build-system')) add('build', `${py} -m build`, 'pyproject.toml [build-system]');
  }
  if (has('tox.ini')) add('test', 'tox', 'tox.ini');

  // (b) The CI files: the commands the project's own pipeline runs.
  for (const c of ciCommands(kept, read, platform)) add(c.kind, c.command, c.from);

  // (c) The usual commands of the language, by its marker files.
  const usual = (lang, marker) => `usual command for ${lang} (${marker})`;
  if (has('package.json')) add('test', 'npm test', usual('Node.js', 'package.json'));
  if (has('pom.xml')) {
    const mvn = win ? (has('mvnw.cmd') ? 'mvnw.cmd' : 'mvn') : (has('mvnw') ? './mvnw' : 'mvn');
    add('test', `${mvn} -B test`, usual('Java with Maven', 'pom.xml'));
    add('build', `${mvn} -B package -DskipTests`, usual('Java with Maven', 'pom.xml'));
  }
  const gradle = ['build.gradle.kts', 'build.gradle'].find(has);
  if (gradle) {
    const g = win ? (has('gradlew.bat') ? 'gradlew.bat' : 'gradle') : (has('gradlew') ? './gradlew' : 'gradle');
    add('test', `${g} test`, usual('Java with Gradle', gradle));
    add('build', `${g} build -x test`, usual('Java with Gradle', gradle));
  }
  if (has('Cargo.toml')) { add('test', 'cargo test', usual('Rust', 'Cargo.toml')); add('build', 'cargo build', usual('Rust', 'Cargo.toml')); }
  if (has('go.mod')) { add('test', 'go test ./...', usual('Go', 'go.mod')); add('build', 'go build ./...', usual('Go', 'go.mod')); }
  const depth = (f) => f.split('/').length;
  const dotnet = kept.filter((f) => /\.sln$/i.test(f)).sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))[0]
    || kept.filter((f) => /\.csproj$/i.test(f)).sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))[0];
  // A root .csproj needs no argument, so its name is never quoted (2026-12-11, owner, PR 1 item 11, open item 3 of PR
  // #108: on Windows a root `100%.csproj` lost the plain commands). Any other name this shell cannot quote safely
  // (Windows: " or %) gives no candidate.
  const bare = dotnet && depth(dotnet) === 1 && /\.csproj$/i.test(dotnet);
  const dotnetArg = !dotnet ? null : bare ? '' : shellQuote(dotnet, platform);
  if (dotnetArg !== null) {
    const target = dotnetArg ? ` ${dotnetArg}` : '';
    add('test', `dotnet test${target}`, usual('.NET', dotnet));
    add('build', `dotnet build${target}`, usual('.NET', dotnet));
  }
  const pyMarker = PYTHON_MARKERS.find(has);
  if (pyMarker) add('test', `${py} -m pytest`, usual('Python', pyMarker));
  if (has('Gemfile')) add('test', 'bundle exec rake test', usual('Ruby', 'Gemfile'));
  return out;
}

/** A TOML file's tables: name → the text under it (enough to see a key; not a TOML reader). */
function tomlSections(text) {
  const out = new Map();
  let name = '';
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/.exec(line);
    if (m) { name = m[1].replace(/["']/g, ''); if (!out.has(name)) out.set(name, ''); continue; }
    if (name) out.set(name, out.get(name) + line + '\n');
  }
  return out;
}

const CI_FILE = /^(?:\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.ya?ml|azure-pipelines\.ya?ml|\.circleci\/config\.ya?ml)$/;
const CI_KEY = /^(\s*)(-\s+)?(run|script|command):[ \t]*(.*)$/;
// A command line of a pipeline that runs tests or builds: never a set-up, install, cache, upload, deploy or print step,
// a lint or format check, a line that needs the pipeline's own values (${{ … }}), or a file command (rm build/…).
// A word after a dash is an option (`--no-restore`, `--no-cache`), not the step's job.
const CI_SKIP = /(?<![-\w])(?:install|setup|cache|upload|download|deploy|publish|push|login|logout|echo|sudo|curl|wget|apt|apt-get|brew|choco|ssh|scp|kubectl|helm|terraform|checkout|restore|lint|eslint|prettier|fmt|format)(?!\w)|\$\{\{|^(?:rm|mkdir|cp|mv|ls|cat|export|set|cd)\s+[^&|;]*$|^(?:rm|mkdir|cp|mv)\s/i;
const CI_TEST = /(?<![-.\w])(?:test|tests|check|pytest|vitest|jest|phpunit|rspec)(?![\w])/i;
const CI_BUILD = /(?<![-.\w])(?:build|compile|package)(?![\w])/i;
// Review (2026-12-11, N3): a CI line is run only when it starts with a known test or build tool. A cleanup step such as
// `git branch -D test` names "test" too; it must never run. One `cd <folder> &&` may come first; nothing else may chain,
// pipe or redirect (`|`, `;`, `&&`, `||`, `&`, `<`, `>`, backticks, `$(`).
// The test runners CI_TEST names are runners too (re-check 2026-12-11, Codex: `run: vitest run` was dropped).
const CI_RUNNER = /^(?:npm|pnpm|yarn|npx|bun|deno|make|just|task|go|cargo|dotnet|mvn|\.\/mvnw|mvnw|mvnw\.cmd|gradle|\.\/gradlew|gradlew|gradlew\.bat|python|python3|py|pytest|tox|nox|poetry|pdm|hatch|uv|bundle|rake|rspec|composer|php|phpunit|vendor\/bin\/phpunit|\.\/vendor\/bin\/phpunit|vitest|jest|mocha|swift|mix|ctest|cmake)$/;
// 2026-12-11 (owner, PR 1 item 11, open item 14 of PR #108): a pipe inside quotes (`go test -run "A|B"`) is one word of
// the command, not a pipe. Quotes protect what this machine's shell lets them protect: POSIX single quotes everything,
// POSIX double quotes all but a backtick or `$(`; cmd.exe (win32) double quotes only. A quote left open is refused.
export function ciRunnable(command, platform = process.platform) {
  // 2026-12-12 (Codex review PR 109 F22): a quoted YAML value decodes "\n" to a line break, and the shell runs each line
  // as its own command (`pytest` then `true`: the last one's pass hides the failure). A line break is never one command.
  if (/[\r\n]/.test(String(command))) return false;
  const cd = /^cd\s+("[^"]*"|'[^']*'|[^\s"'&|;<>`$]+)\s*&&\s*([\s\S]*)$/.exec(command);
  const rest = cd ? cd[2] : command;
  if (!plainShellLine(rest, platform)) return false;
  return CI_RUNNER.test(rest.trim().split(/\s+/)[0]);
}
// True when the line has no chain, pipe, redirect or command substitution outside the quotes this shell honours.
function plainShellLine(line, platform) {
  const posix = platform !== 'win32';
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i], two = line.slice(i, i + 2);
    if (quote === "'") { if (ch === "'") quote = ''; continue; }
    if (quote === '"') {
      if (ch === '"') quote = '';
      else if (posix && (ch === '`' || two === '$(')) return false;
      else if (posix && ch === '\\') i++;
      continue;
    }
    if (ch === '"' || (posix && ch === "'")) { quote = ch; continue; }
    if (/[|;&<>`]/.test(ch) || two === '$(') return false;
    if (posix && ch === '\\') i++;
  }
  return quote === '';
}

/**
 * A YAML scalar written after a key or a list dash, on one line: a quoted value is what is between its quotes ("…" with
 * \" and \\, '…' with '' for one '), and what follows the closing quote (a comment) is dropped; a bare value loses a
 * ` #comment`. 2026-12-11 (owner, PR 1 item 11, open item 2 of PR #108): `working-directory: "web #1"` was read as `"web`.
 */
export function yamlScalar(raw) {
  const s = String(raw || '').trim();
  if (s.startsWith('"')) {
    let out = '';
    for (let i = 1; i < s.length; i++) {
      if (s[i] === '\\' && i + 1 < s.length) { const n = s[++i]; out += n === 'n' ? '\n' : n === 't' ? '\t' : n; continue; }
      if (s[i] === '"') return out;
      out += s[i];
    }
  } else if (s.startsWith("'")) {
    let out = '';
    for (let i = 1; i < s.length; i++) {
      if (s[i] === "'") { if (s[i + 1] === "'") { out += "'"; i++; continue; } return out; }
      out += s[i];
    }
  }
  // A bare value, or a quote that does not close on this line: read as written, without its comment.
  return s.replace(/(?:^|\s+)#.*$/, '').trim();
}

/**
 * The command lines of a folded block (`run: >`), folded the YAML way: lines at the block's first indent join with one
 * space; a blank line ends a paragraph; a line indented deeper stays a line of its own. 2026-12-11 (owner, PR 1 item 11,
 * open item 1 of PR #108): `npm test` / `&& npm run build` was offered as `npm test` alone.
 */
export function foldedLines(lines) {
  const first = lines.find((l) => l.trim());
  if (first === undefined) return [];
  const base = /^\s*/.exec(first)[0].length;
  const out = [];
  let para = '';
  const end = () => { if (para) out.push(para); para = ''; };
  for (const l of lines) {
    if (!l.trim()) { end(); continue; }
    if (/^\s*/.exec(l)[0].length > base) { end(); out.push(l.trim()); continue; }
    para = para ? `${para} ${l.trim()}` : l.trim();
  }
  end();
  return out;
}

/**
 * A word for this machine's shell: as it is when it holds only plain characters; else POSIX single quotes (a ' inside
 * written '\''), or Windows double quotes. null when cmd.exe cannot hold it safely (a " or a %): no candidate then.
 */
export function shellQuote(s, platform = process.platform) {
  const t = String(s);
  if (platform === 'win32') return /^[\w@+:./\\-]+$/.test(t) ? t : /["%\r\n]/.test(t) ? null : `"${t}"`;
  return /^[\w@%+=:,./-]+$/.test(t) ? t : `'${t.replace(/'/g, `'\\''`)}'`;
}

/**
 * The test and build command lines of the CI files: [{ kind, command, from }], in file and line order. A GitHub step's
 * `working-directory` (or its job's or the file's `defaults.run.working-directory`) becomes `cd <folder> && <command>`,
 * which cmd.exe and sh both run (review 2026-12-11, N4).
 */
export function ciCommands(files, read, platform = process.platform) {
  const out = [];
  for (const file of files.filter((f) => CI_FILE.test(f)).sort()) {
    const lines = String(read(file) || '').split(/\r?\n/);
    let inJobs = false, job = '', step = '', stepNo = 0, defaults = -1, fileDir = '';
    const found = [], stepDir = new Map(), jobDir = new Map();
    const from = () => `${file}${job ? ` job ${job}` : ''}${step ? ` step "${step}"` : ''}`;
    // `raw`: the command as the shell gets it (a scalar already read by yamlScalar, or a line of a block).
    const take = (raw) => {
      const command = String(raw).trim();
      if (!command || command.startsWith('#') || CI_SKIP.test(command) || !ciRunnable(command, platform)) return;
      const kind = CI_TEST.test(command) ? 'test' : CI_BUILD.test(command) ? 'build' : '';
      if (kind) found.push({ kind, command, from: from(), stepNo, job });
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const indent = (/^\s*/.exec(line) || [''])[0].length;
      if (defaults >= 0 && line.trim() && indent <= defaults) defaults = -1;
      if (/^\s*defaults:\s*$/.test(line)) { defaults = indent; if (indent === 0) { inJobs = false; job = ''; step = ''; } continue; }
      if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
      if (indent === 0 && /^[\w.-]+:/.test(line)) {
        inJobs = /^jobs:/.test(line);
        const top = /^([\w.-]+):/.exec(line)[1];
        // A GitLab job is a top-level key that is not one of the file's own settings.
        job = /^(?:stages|variables|default|include|workflow|image|services|before_script|after_script|cache|version|orbs|executors|commands|trigger|pr|pool|steps|parameters|resources|name|on|env|permissions|concurrency|defaults)$/.test(top) ? '' : top;
        step = '';
        continue;
      }
      if (inJobs && indent === 2 && /^\s{2}([\w.-]+):\s*$/.test(line)) { job = /^\s{2}([\w.-]+):/.exec(line)[1]; step = ''; continue; }
      const item = /^\s*-\s+(?:(?:name|displayName):\s*(.+))?/.exec(line);
      if (item) { stepNo++; step = item[1] ? yamlScalar(item[1]) : ''; }
      else { const named = /^\s*(?:name|displayName):\s*(.+)$/.exec(line); if (named) step = yamlScalar(named[1]); }
      const wd = /^\s*(?:-\s+)?working-directory:\s*(.*?)\s*$/.exec(line);
      if (wd) {
        const dir = yamlScalar(wd[1]);
        if (defaults === 0) fileDir = dir; else if (defaults > 0) jobDir.set(job, dir); else stepDir.set(stepNo, dir);
        continue;
      }
      // `defaults: run:` holds settings, never a command.
      if (defaults >= 0) continue;
      const m = CI_KEY.exec(line);
      if (!m) continue;
      const column = m[1].length + (m[2] || '').length;
      const quoted = /^["']/.test(m[4].trim());
      const value = yamlScalar(m[4]);
      if (!quoted && /^[|>][-+]?\d*$/.test(value)) {
        // A block: every line indented under the key.
        const block = [];
        for (; i + 1 < lines.length; i++) {
          const next = lines[i + 1];
          if (next.trim() && (/^\s*/.exec(next)[0].length <= column)) break;
          block.push(next);
        }
        if (value.startsWith('>')) { for (const l of foldedLines(block)) take(l); }
        else {
          // A literal block (`|`): each line is a line of the script; a line ending in \ goes on in the next.
          let joined = '';
          for (const next of block) {
            const t = next.trim();
            if (!t) continue;
            if (t.endsWith('\\')) { joined += t.slice(0, -1).trim() + ' '; continue; }
            take(joined + t); joined = '';
          }
          if (joined) take(joined);
        }
      } else if (value) take(value);
      else {
        // A list of command lines (GitLab `script:`).
        for (; i + 1 < lines.length; i++) {
          const next = lines[i + 1];
          if (!next.trim() || /^\s*#/.test(next)) continue;
          const li = /^(\s*)-\s+(.*)$/.exec(next);
          if (!li || li[1].length < m[1].length) break;
          take(yamlScalar(li[2]));
        }
      }
    }
    for (const f of found) {
      const dir = stepDir.get(f.stepNo) || jobDir.get(f.job) || fileDir;
      if (!dir || dir === '.' || dir === './') { out.push({ kind: f.kind, command: f.command, from: f.from }); continue; }
      // A folder named by the pipeline's own values (${{ … }}) or that this shell cannot quote: not a candidate.
      const quoted = /\$\{\{/.test(dir) ? null : shellQuote(dir, platform);
      if (quoted !== null) out.push({ kind: f.kind, command: `cd ${quoted} && ${f.command}`, from: `${f.from} (working-directory ${dir})` });
    }
  }
  return out;
}

/**
 * Stops a command: its process group (POSIX) or its process tree (Windows). A process that left the group (one that
 * started its own session) is not reached; the log says only what was stopped (review 2026-12-11, N6).
 * 2026-12-11 (owner, PR 1 item 11, open item 4 of PR #108): the log said the tree was stopped when taskkill had failed.
 * It now says what really happened: when the tree or group cannot be stopped, only the command itself is asked to stop.
 * Returns the words for the log. `run`: spawnSync's shape (a test gives its own); `kill`: process.kill's.
 */
const ONLY_COMMAND = 'only the command was asked to stop; its child processes may still run';
export function stopTree(child, { platform = process.platform, run = spawnSync, kill = process.kill.bind(process) } = {}) {
  const alone = (why) => { try { child.kill('SIGKILL'); } catch { /* gone */ } return `${why}: ${ONLY_COMMAND}`; };
  if (platform === 'win32') {
    // By its full path: a bare name is looked up in the current folder first, and a project could hold its own taskkill.exe.
    const r = run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true }) || {};
    if (r.status === 0) return 'the command and its process tree were stopped';
    return alone(`taskkill failed (exit ${r.status ?? (r.error && r.error.code) ?? 'unknown'})`);
  }
  try { kill(-child.pid, 'SIGKILL'); return 'the command and its process group were stopped'; }
  catch (e) { return alone(`its process group could not be stopped (${(e && e.code) || 'error'})`); }
}

/**
 * Runs one command line through the system shell in `cwd`, its output into the open log `fd`: { code, timedOut, stopped,
 * ms }; `stopped`: what the timeout stopped, in words for the log.
 */
function runOnce(command, cwd, timeoutMs, fd) {
  return new Promise((resolve) => {
    const started = Date.now();
    let done = false, timedOut = false, stopped = '', child;
    const finish = (code, error = '') => { if (done) return; done = true; clearTimeout(timer); resolve({ code, timedOut, stopped, error, ms: Date.now() - started }); };
    // CI=true: a test runner that would watch for changes runs once.
    // 2026-12-13 (Codex re-check r2, PR 110 F10): on Windows cmd.exe dropped the ^ of `--testNamePattern=^orders` and
    // expanded "%OS%". A line with no shell operator starts with no shell, its words literal (win-command.mjs
    // lineCommand; a .cmd or .bat through the Windows helper); a line with an operator, and every other platform, as before.
    // 2026-12-13 (Codex re-check r2, PR 110 F8): a line cmd.exe must read as written, with a ^ or % it would change, does
    // not start: its error names the word (win-command.mjs lineStop), and detection goes on to the next candidate.
    const stop = lineStop(command);
    if (stop) { resolve({ code: null, timedOut, stopped, error: stop, ms: 0 }); return; }
    const plain = lineCommand(command, { cwd });
    const options = { stdio: ['ignore', fd, fd], windowsHide: true, detached: process.platform !== 'win32', env: { ...process.env, CI: 'true' } };
    // 2026-12-17 (owner, item 1 after 1.6.0): on Windows each try starts in a job box (win-job.mjs): what it leaves
    // behind ends with it, and stopTree's taskkill of the box's wrapper (by its process id) ends the whole box.
    try { child = plain ? spawnInJob(plain.argv, { ...options, cwd: plain.cwd }) : spawnLineInJob(command, { ...options, cwd }); }
    catch (e) { resolve({ code: null, timedOut, stopped, error: e.message, ms: 0 }); return; }
    const timer = setTimeout(() => { timedOut = true; stopped = stopTree(child); }, timeoutMs);
    child.on('error', (e) => finish(null, e.message));
    child.on('exit', (code) => finish(code));
  });
}

/**
 * The work tree's changed files: name → its status and a hash of its bytes (an edit to a file that was already changed
 * counts too). From `git status --porcelain=v1 -z --untracked-files=all`; ignored files are not seen. null when git
 * cannot say.
 */
function workTreeStatus(top) {
  let text;
  try { text = execFileSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, timeout: 60000 }); }
  catch { return null; }
  const out = new Map();
  const parts = text.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const state = entry.slice(0, 2), name = entry.slice(3);
    // A rename or a copy is followed by its old name.
    if (/[RC]/.test(state)) i++;
    let bytes = '';
    try { bytes = crypto.createHash('sha1').update(fs.readFileSync(path.join(top, name))).digest('hex'); } catch { bytes = 'none'; }
    out.set(name, `${state} ${bytes}`);
  }
  return out;
}

/**
 * Finds the build and the test command, by trying the candidates in order, each once, until one exits 0. Saves them in
 * the record (per machine) with where they came from; asks the owner only for a kind with no working command, and only
 * once (`asked`). A kind the owner already answered (--set) is kept, not tried. Returns { lines, commands, log }.
 */
export async function detect({ repo, timeoutMin = 15, platform = process.platform }) {
  const { top, key } = repoKey(repo);
  const file = recordFile(key);
  let record = readJson(file);
  if (!record || record.version !== VERSION) record = learn({ repo }).record;
  const old = mergeCommands(record.commands, {});
  const files = tracked(top);
  const cands = commandCandidates(files, (n) => { try { return fs.readFileSync(path.join(top, n), 'utf8'); } catch { return ''; } }, platform);
  const log = path.join(path.dirname(file), `${key}-detect.log`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const fd = fs.openSync(log, 'w');
  const commands = { ...old, checkedAt: new Date().toISOString(), asked: Array.isArray(old.asked) ? [...old.asked] : [] };
  const tried = { test: [], build: [] };
  // 2026-12-11 (owner, PR 1 item 11, open item 12 of PR #108): a build can leave files in the work tree. What changed is
  // named once; nothing is cleaned up (a file the run left may be the developer's to keep or delete).
  const before = workTreeStatus(top);
  try {
    for (const kind of ['build', 'test']) {
      if (old[kind] && old[`${kind}From`] === 'the owner') continue;
      commands[kind] = ''; commands[`${kind}From`] = '';
      for (const c of cands[kind]) {
        fs.writeSync(fd, `\n$ ${c.command}    (${kind}, from ${c.from})\n`);
        const r = await runOnce(c.command, top, timeoutMin * 60000, fd);
        fs.writeSync(fd, r.timedOut ? `STOPPED after ${timeoutMin} min (timeout): ${r.stopped}\n` : `exit ${r.code}${r.error ? ` (${r.error})` : ''} in ${r.ms} ms\n`);
        tried[kind].push(c);
        if (r.code === 0 && !r.timedOut) { commands[kind] = c.command; commands[`${kind}From`] = c.from; break; }
      }
    }
  } finally { fs.closeSync(fd); }
  const missing = KINDS.filter((k) => !commands[k]);
  const ask = missing.filter((k) => !commands.asked.includes(k));
  commands.asked = [...new Set([...commands.asked, ...ask])].sort();
  const latest = readJson(file) || record;
  latest.commands = commands;
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(latest, null, 2));
  fs.renameSync(temp, file);
  const shown = fwd(log);
  const lines = [`PROJECT commands: ${KINDS.map((k) => commandPart(commands, k, `none works (log: ${shown})`)).join(' · ')}`];
  const after = workTreeStatus(top);
  if (before !== null && after !== null) {
    const left = [...new Set([...after.keys(), ...before.keys()])].filter((name) => before.get(name) !== after.get(name)).sort();
    if (left.length) lines.push(`PROJECT WARNING: detect left these files changed: ${left.slice(0, 10).join(', ')}${left.length > 10 ? `, … (${left.length} in all)` : ''}`);
  }
  if (ask.length) {
    const triedText = ask.flatMap((k) => tried[k]).map((c) => `${c.command} from ${c.from}`);
    const learnCmd = `node ${q(fwd(path.join(path.dirname(fileURLToPath(import.meta.url)), 'project.mjs')))} learn --repo ${q(fwd(top))}`;
    lines.push(`${PLAN_ASK}no working ${ask.join(' or ')} command was found (tried: ${triedText.length ? triedText.slice(0, 8).join('; ') + (triedText.length > 8 ? '; …' : '') : 'nothing found to try'}; log: ${shown}). Then: ${learnCmd}${ask.map((k) => ` --set ${k}="<${k} command>"`).join('')}`);
  }
  return { lines, commands, log };
}

function parse(argv) {
  const o = { cmd: argv[0] || '', repo: '.', accounts: '', set: {}, timeoutMin: 15 };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (v === undefined || !['--repo', '--accounts', '--set', '--timeout-min'].includes(a)) throw new Error('Unknown or empty option: ' + a);
    if (a === '--timeout-min') {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) throw new Error('--timeout-min takes a number of minutes above 0');
      o.timeoutMin = n;
    } else if (a === '--set') {
      // test= and build= keep the owner's command as given (one line; an `=` inside it stays).
      const m = /^(base|node\.local|test|build)=(.+)$/.exec(v);
      if (!m || ((m[1] === 'test' || m[1] === 'build') && !m[2].trim())) throw new Error('--set takes base=<branch>, node.local=<path>, test=<command> or build=<command>');
      o.set[m[1]] = m[1] === 'test' || m[1] === 'build' ? m[2].trim() : m[2];
    } else o[a.slice(2)] = v;
    i++;
  }
  return o;
}

/** Exit 0 or 2; `detect` runs commands, so it answers with a promise of the same. */
export function main(argv, print = (l) => process.stdout.write(l + '\n')) {
  let o;
  try { o = parse(argv); } catch (e) { process.stderr.write(`PROJECT: ${e.message}\nUsage: project.mjs learn|show|detect --repo <repo> [--accounts "<words>"] [--set base=<branch>|node.local=<path>|test=<command>|build=<command>] [--timeout-min <n>]\n`); return 2; }
  if (!['learn', 'show', 'detect'].includes(o.cmd)) { process.stderr.write('Usage: project.mjs learn|show|detect --repo <repo>\n'); return 2; }
  if (o.cmd === 'detect') {
    return detect({ repo: o.repo, timeoutMin: o.timeoutMin })
      .then((r) => { for (const l of r.lines) print(l); return 0; }, (e) => { process.stderr.write(`PROJECT: ${e.message}\n`); return 2; });
  }
  try {
    if (o.cmd === 'learn') learn({ repo: o.repo, accounts: o.accounts, set: o.set });
    for (const l of projectLines(readProject(o.repo))) print(l);
    return 0;
  } catch (e) { process.stderr.write(`PROJECT: ${e.message}\n`); return 2; }
}

if (isMain(import.meta.url)) Promise.resolve(main(process.argv.slice(2))).then((code) => { process.exitCode = code; });
