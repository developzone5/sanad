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
// 2026-12-11 (owner: "On the first task in a repo say whether its stack is proven or not. Not proven: ask once for the
// test command and the build command, save them per machine, go on."): the lines always say whether stack.mjs calls
// the stack proven, even before the first record; a stack that is not gets one ASK line until the owner's commands
// are saved (--set test=…, --set build=…).
//
// Usage: node project.mjs learn --repo <repo> [--accounts "<where the test accounts are, the owner's words>"]
//                           [--set base=<branch>] [--set node.local=<node path>]
//                           [--set test=<the owner's test command>] [--set build=<the owner's build command>]
//        node project.mjs show --repo <repo>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { readStack } from './stack.mjs';

export const VERSION = 1;
const stateDir = () => process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state');
const fwd = (p) => String(p).replace(/\\/g, '/');

function git(repo, args) {
  try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, timeout: 30000 }).replace(/\r?\n$/, ''); }
  catch { return ''; }
}
const canonical = (dir) => { let d = dir; try { d = fs.realpathSync.native(dir); } catch { /* keep */ } return fwd(path.resolve(d)).toLowerCase(); };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** The repository's top folder and its git common folder (one per clone, shared by its work trees). */
export function repoKey(repo) {
  const top = git(path.resolve(repo), ['rev-parse', '--show-toplevel']);
  if (!top) throw new Error('not a git repository: ' + repo);
  const common = git(top, ['rev-parse', '--path-format=absolute', '--git-common-dir']) || path.join(top, '.git');
  return { top: path.resolve(top), common: canonical(common), key: crypto.createHash('sha1').update(canonical(common)).digest('hex').slice(0, 16) };
}
export const recordFile = (key) => path.join(stateDir(), 'project', `${key}.json`);

// The files a record is learned from; a change in one of them makes the record old.
const SOURCE = /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|\.nvmrc|\.node-version|[^/]+\.csproj|[^/]+\.sln)$/i;
const SKIP = /(?:^|\/)(?:node_modules|\.claude|\.agents|\.codex|vendor|dist|build|bin|obj)\//i;

function tracked(top) { return git(top, ['ls-files', '-z']).split('\0').filter(Boolean); }
/** Blob ids of the source files, from the index of this work tree, with uncommitted edits hashed. */
function sourceIds(top, files) {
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
 * `set.test` and `set.build` are the owner's commands for a stack Sanad has no playbook for; a later learn without them
 * keeps the saved ones, as it keeps `accounts`. They are this machine's: the record is in this machine's state folder.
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
    commands: { test: String(set.test || (old.commands && old.commands.test) || ''), build: String(set.build || (old.commands && old.commands.build) || '') },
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
  if (!p.record) return [`PROJECT: no record for this repository yet — run it once: ${learnCmd(p.top)}`, stackLine(p, learnCmd)];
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
  out.push(r.accounts ? `PROJECT test accounts: ${r.accounts}` : `ASK the owner once: where are the browser check's test accounts? Then: ${learnCmd(p.top)} --accounts "<the owner's words>"`);
  for (const v of r.sharedValues.slice(0, 8)) out.push(`PROJECT shown in ${v.shownIn.length} places: ${v.name} (${v.members.slice(0, 6).join(', ')}${v.members.length > 6 ? ', …' : ''}) — ${v.shownIn.slice(0, 6).join(', ')}${v.shownIn.length > 6 ? ', …' : ''}`);
  return out;
}
const q = (s) => (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/**
 * The stack line of every task start, with or without a record (stack.mjs readStack). Proven: said. Not proven: the
 * owner is asked once for the test and build commands; once one is saved, they are printed as the owner gave them.
 * A stack that cannot be read is said, and the task goes on.
 */
function stackLine(p, learnCmd) {
  let s;
  try { s = readStack(p.top); } catch (e) { return `PROJECT stack: not read here (${String(e && e.message).split('\n')[0]})`; }
  if (s.proven) return `PROJECT stack: proven (${s.line})`;
  const c = (p.record && p.record.commands) || {};
  if (c.test || c.build) return `PROJECT stack: not proven (${s.line}) — the owner's commands: test: ${c.test || 'not given'} · build: ${c.build || 'not given'}`;
  return `ASK the owner once: this stack is not proven in Sanad (${s.line}; ${(s.unproven || []).join('; ')}). What is the test command and the build command? Then: ${learnCmd(p.top)} --set test="<test command>" --set build="<build command>" — then go on with the task.`;
}

function parse(argv) {
  const o = { cmd: argv[0] || '', repo: '.', accounts: '', set: {} };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (v === undefined || !['--repo', '--accounts', '--set'].includes(a)) throw new Error('Unknown or empty option: ' + a);
    if (a === '--set') {
      // test= and build= keep the owner's command as given (one line; an `=` inside it stays).
      const m = /^(base|node\.local|test|build)=(.+)$/.exec(v);
      if (!m || ((m[1] === 'test' || m[1] === 'build') && !m[2].trim())) throw new Error('--set takes base=<branch>, node.local=<path>, test=<command> or build=<command>');
      o.set[m[1]] = m[1] === 'test' || m[1] === 'build' ? m[2].trim() : m[2];
    } else o[a.slice(2)] = v;
    i++;
  }
  return o;
}

export function main(argv, print = (l) => process.stdout.write(l + '\n')) {
  let o;
  try { o = parse(argv); } catch (e) { process.stderr.write(`PROJECT: ${e.message}\nUsage: project.mjs learn|show --repo <repo> [--accounts "<words>"] [--set base=<branch>|node.local=<path>|test=<command>|build=<command>]\n`); return 2; }
  if (!['learn', 'show'].includes(o.cmd)) { process.stderr.write('Usage: project.mjs learn|show --repo <repo>\n'); return 2; }
  try {
    if (o.cmd === 'learn') learn({ repo: o.repo, accounts: o.accounts, set: o.set });
    for (const l of projectLines(readProject(o.repo))) print(l);
    return 0;
  } catch (e) { process.stderr.write(`PROJECT: ${e.message}\n`); return 2; }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
