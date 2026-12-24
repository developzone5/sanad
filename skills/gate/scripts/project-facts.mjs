#!/usr/bin/env node
// project-facts.mjs — the setup facts of a repository, learned once and reused at the start of the next task.
//
// 2026-12-15 (owner, 1.5.0 item 45): "Sanad rediscovers the project in every task: how to run its tests, how to start
// its services, which test helpers exist, how long the suite takes. Rule: these facts are saved once per repository,
// outside the repository, each with the commit and date it was verified on, and reused at the start of the next task. A
// fact is checked again only when the files it came from changed, or when using it fails. The task report says which
// facts were reused and which were learned again." His preface: "for speed with the same quality. The final full run,
// the final proof and the final reviewer still judge the final commit; nothing here removes a check."
//
// The record: <state>/project-facts/<repository key>.json (the key project.mjs repoKey gives, one per clone). <state> is
// SANAD_STATE_DIR, else ~/.claude/state; a state folder inside the repository is refused (nothing is written there).
// Each fact keeps its value, the commit and the ISO date it was learned on, the files it was read from (`read`), and its
// sources: every file that could change it (`watch` below, a superset of what it reads, names that only had to exist
// included), each with its git blob id at HEAD.
//
// The check at task start, plain and certain only: a fact is reused when the same source files exist as when it was
// learned, each one's blob at HEAD equals the saved blob, none of them has an uncommitted change (git status), it was not
// learned from uncommitted files, and its use did not fail since. Anything else (git cannot read the commit, a file
// added, removed or changed, an uncommitted edit, a fact marked stale) → learned again, from the files, and saved.
// The suite's time is not copied here: it stays in item 41's record (<state>/job-times/<key>.json, wait-status.mjs), the
// one place that saves it, and is read from there.
//
// A saved fact is a starting point for the task's work, never a check result: no guard reads it, and the final full
// run, the proofs and the reviewers still run on the final commit.
//
// Usage: node project-facts.mjs show --repo <repo>                    the facts, reused or learned again (and saved)
//        node project-facts.mjs stale --repo <repo> --fact <name> --why "<what failed>"   a fact whose use failed
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { repoKey, commandCandidates } from './project.mjs';
import { PYTHON_MARKERS } from './stack.mjs';
import { lastRun } from './wait-status.mjs';
import { within } from './browser-check.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `project-facts.mjs — the setup facts of a repository, learned once and reused at the start of the next task.
Usage: node project-facts.mjs show --repo <repo>                                      the facts, reused or learned again (and saved)
       node project-facts.mjs stale --repo <repo> --fact <name> --why "<what failed>"   a fact whose use failed
A saved fact is a starting point, never a check result: no guard reads it. Exit 2: usage error.
Example: node {script} show --repo /work/shop`);

export const VERSION = 1;
export const KIND = 'sanad-project-facts';
export const NOTES_FILE = 'project-facts.json';
export const FILE_FACTS = ['test-command', 'service-start', 'test-helpers'];
export const FACTS = [...FILE_FACTS, 'suite-duration'];
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_HELPERS = 40;

const stateDir = () => path.resolve(process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'));
const fwd = (p) => String(p).replace(/\\/g, '/');
export const factsFile = (key) => path.join(stateDir(), 'project-facts', `${key}.json`);

function git(top, args) {
  try {
    return execFileSync('git', args, { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024, timeout: 60000,
      // Reading only: git status must not rewrite the index of the repository.
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  } catch { return null; }
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(temp, JSON.stringify(value, null, 1) + '\n'); fs.renameSync(temp, file); return true; }
  catch { try { fs.unlinkSync(temp); } catch { /* gone */ } return false; }
}
const realUp = (p) => {
  let d = path.resolve(p);
  const rest = [];
  while (!fs.existsSync(d)) { const up = path.dirname(d); if (up === d) break; rest.unshift(path.basename(d)); d = up; }
  try { d = fs.realpathSync.native(d); } catch { /* keep */ }
  return path.join(d, ...rest);
};
/** True when `file` would lie inside the repository's top folder (Sanad never writes its files there). */
export function insideRepo(file, top) {
  let t = path.resolve(top);
  try { t = fs.realpathSync.native(t); } catch { /* keep */ }
  // 2026-12-16 (Codex review PR 113, family 37, F34): !rel.startsWith('..') read a folder named "..cache" inside the
  // repository as outside it. The one containment helper (browser-check.mjs within): only a first part exactly "..".
  return within(process.platform === 'win32' ? t.toLowerCase() : t, process.platform === 'win32' ? realUp(file).toLowerCase() : realUp(file));
}

// ---- the facts: what can change each one, and how it is learned ------------------------------------------------------

// Every name commandCandidates (project.mjs) reads or only looks for at the top folder, its CI files, and the .NET
// solution and project files it picks from. A superset: a file in it that does not change the command only costs a
// learn again.
const TEST_TOP = new Set(['package.json', 'pnpm-lock.yaml', 'yarn.lock', 'GNUmakefile', 'makefile', 'Makefile', 'justfile', 'Justfile', '.justfile',
  'Taskfile.yml', 'Taskfile.yaml', 'composer.json', 'tox.ini', 'pom.xml', 'mvnw', 'mvnw.cmd', 'build.gradle.kts', 'build.gradle', 'gradlew',
  'gradlew.bat', 'Cargo.toml', 'go.mod', 'Gemfile', ...PYTHON_MARKERS]);
const CI_FILE = /^(?:\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.ya?ml|azure-pipelines\.ya?ml|\.circleci\/config\.ya?ml)$/;
const COMPOSE = /(?:^|\/)(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml$/i;
const TEST_DIR = /(?:^|\/)(?:tests?|__tests__|specs?|testing|[^/]*Tests?|[^/]*\.Tests?)\//;
const TEST_FILE = /(?:\.(?:test|spec)\.[^/]+|(?:^|\/)test_[^/]+\.py|_test\.(?:py|go)|Tests?\.cs)$/;
const CODE = /\.(?:[cm]?[jt]sx?|py|cs|go|rb)$/i;
const SETUP = /(?:^|\/)(?:conftest\.py|(?:jest|vitest)\.setup\.[cm]?[jt]s|setupTests\.[cm]?[jt]sx?|test-?utils?\.[cm]?[jt]sx?|testUtils\.[cm]?[jt]sx?)$/;

const shellWord = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

/** The top-level keys under a compose file's `services:` (enough to name them; not a YAML reader). */
export function composeServices(text) {
  const lines = String(text).split(/\r?\n/);
  const at = lines.findIndex((l) => /^services:\s*(?:#.*)?$/.test(l));
  if (at < 0) return [];
  const out = [];
  let indent = -1;
  for (const l of lines.slice(at + 1)) {
    if (!l.trim() || /^\s*#/.test(l)) continue;
    if (!/^\s/.test(l)) break;
    const ind = /^\s*/.exec(l)[0].length;
    if (indent < 0) indent = ind;
    const k = ind === indent ? /^\s+["']?([A-Za-z0-9._-]+)["']?\s*:/.exec(l) : null;
    if (k) out.push(k[1]);
  }
  return out;
}

/** The names a helper file gives its tests (exported functions and classes, top-level Python and Go functions). */
export function helperNames(file, text) {
  const t = String(text);
  const res = /\.py$/i.test(file) ? [/^def\s+([A-Za-z]\w*)/gm] : /\.cs$/i.test(file) ? [/\b(?:public|internal)\s+(?:static\s+|sealed\s+|abstract\s+|partial\s+)*class\s+(\w+)/g]
    : /\.go$/i.test(file) ? [/^func\s+([A-Z]\w*)/gm] : /\.rb$/i.test(file) ? [/^\s*def\s+(?:self\.)?(\w+)/gm]
      : [/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm, /^export\s*\{([^}]*)\}/gm];
  const out = [];
  for (const re of res) {
    for (const m of t.matchAll(re)) {
      for (const n of m[1].split(',').map((x) => x.trim().split(/\s+as\s+/).pop().trim()).filter((x) => /^[A-Za-z_$][\w$]*$/.test(x))) if (!out.includes(n)) out.push(n);
    }
  }
  return out.slice(0, 8);
}

export const DEFS = {
  'test-command': {
    watch: (f) => TEST_TOP.has(f) || CI_FILE.test(f) || /\.(?:sln|csproj)$/i.test(f),
    learn: ({ files, read, platform }) => {
      const t = commandCandidates(files, read, platform).test;
      return t.length ? { command: t[0].command, from: t[0].from, others: t.slice(1, 3).map((c) => c.command) } : { command: '', from: '', others: [] };
    },
  },
  'service-start': {
    watch: (f) => COMPOSE.test(f),
    learn: ({ files, read }) => files.filter((f) => COMPOSE.test(f)).sort().slice(0, 10)
      .map((file) => ({ file, command: `docker compose -f ${shellWord(file)} up -d`, services: composeServices(read(file)) })),
  },
  'test-helpers': {
    watch: (f) => CODE.test(f) && !TEST_FILE.test(f) && (TEST_DIR.test(f) || SETUP.test(f)),
    learn: ({ files, read }) => {
      const helpers = files.filter((f) => DEFS['test-helpers'].watch(f)).sort();
      return { files: helpers.slice(0, MAX_HELPERS).map((file) => ({ file, names: helperNames(file, read(file)) })), more: Math.max(0, helpers.length - MAX_HELPERS) };
    },
  },
};

// ---- what git says about the source files -----------------------------------------------------------------------------

/** The repository's files (tracked and untracked, git's ignore rules kept), relative with "/". null when git fails. */
function listFiles(top) {
  const out = git(top, ['ls-files', '-co', '--exclude-standard', '-z']);
  return out === null ? null : [...new Set(out.split('\0').filter(Boolean))].sort();
}
/** path → blob id of every file in HEAD; null with no commit or when git fails. */
function headBlobs(top) {
  const out = git(top, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD']);
  if (out === null) return null;
  const map = new Map();
  for (const entry of out.split('\0').filter(Boolean)) {
    const m = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
    if (m) map.set(m[2], m[1]);
  }
  return map;
}
/** Every path with an uncommitted change (staged, unstaged, untracked, deleted); null when git fails. */
function changedPaths(top) {
  const out = git(top, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames']);
  if (out === null) return null;
  return new Set(out.split('\0').filter((e) => e.length > 3).map((e) => e.slice(3)));
}

const defaultReader = (file) => { try { return fs.statSync(file).size > MAX_BYTES ? '' : fs.readFileSync(file, 'utf8'); } catch { return ''; } };

/** Why a saved fact cannot be reused ('' when it can): first time, use failed, a source file changed, not certain. */
function staleWhy(old, sources, dirtyHere, certain) {
  if (!old || typeof old !== 'object' || !old.sources || typeof old.sources !== 'object' || !('value' in old)) return 'first time';
  if (old.stale) return `use failed: ${String(old.stale.why || 'its command could not run')}`;
  if (!certain) return 'not certain: git could not read the commit or the work tree';
  if (Array.isArray(old.dirty) && old.dirty.length) return `not certain: it was learned from uncommitted files (${old.dirty.slice(0, 3).join(', ')})`;
  const few = (list) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ', …' : ''}`;
  if (dirtyHere.length) return `a source file changed: ${few(dirtyHere)} (not committed)`;
  const names = [...new Set([...Object.keys(old.sources), ...Object.keys(sources)])].sort();
  const changed = names.filter((f) => old.sources[f] !== sources[f]);
  return changed.length ? `a source file changed: ${few(changed)}` : '';
}

/**
 * The facts of the repository holding `repo`: each saved fact reused when its sources are certainly unchanged, else
 * learned again and saved. `reader(absolutePath)` reads a file's text (tests hand in one that records the reads).
 * Returns { top, file, saved, facts, reused, learned: [{ name, why }], unknown, read: [relative files read] }.
 */
export function refreshFacts({ repo, reader = defaultReader, now = new Date(), platform = process.platform } = {}) {
  const { top, key } = repoKey(repo);
  const file = factsFile(key);
  const inside = insideRepo(file, top);
  const saved = inside ? null : readJson(file);
  const old = saved && saved.kind === KIND && saved.version === VERSION && saved.facts && typeof saved.facts === 'object' ? saved.facts : {};
  const files = listFiles(top);
  const listed = files || [];
  const blobs = headBlobs(top);
  const dirty = changedPaths(top);
  const certain = Boolean(blobs) && Boolean(dirty) && files !== null;
  const commit = (git(top, ['rev-parse', '--verify', '-q', 'HEAD']) || '').trim();
  const allRead = new Set();
  const facts = {}, reused = [], learned = [];
  for (const name of FILE_FACTS) {
    const def = DEFS[name];
    const watched = listed.filter(def.watch);
    const sources = Object.fromEntries(watched.map((f) => [f, (blobs && blobs.get(f)) || '']));
    const dirtyHere = dirty ? watched.filter((f) => dirty.has(f)) : watched;
    const why = staleWhy(old[name], sources, dirtyHere, certain);
    if (!why) { facts[name] = old[name]; reused.push(name); continue; }
    const read = new Set();
    const value = def.learn({ top, files: listed, platform, read: (rel) => { read.add(rel); allRead.add(rel); return reader(path.join(top, rel)); } });
    facts[name] = { value, commit, verifiedAt: now.toISOString(), sources, read: [...read].sort(), dirty: dirtyHere.slice(0, 20) };
    learned.push({ name, why });
  }
  // The suite's time: item 41's record, read where it is kept (never copied).
  const last = lastRun(key, 'suite');
  const unknown = [];
  if (last) { facts['suite-duration'] = { value: { ms: last.ms }, verifiedAt: String(last.endedAt || ''), from: 'job-times' }; reused.push('suite-duration'); }
  else unknown.push('suite-duration');
  const record = { kind: KIND, version: VERSION, repo: fwd(top), facts: Object.fromEntries(FILE_FACTS.map((n) => [n, facts[n]])) };
  const wrote = !inside && learned.length ? writeJson(file, record) : false;
  return { top, file, inside, saved: wrote, facts, reused, learned, unknown, read: [...allRead].sort() };
}

/** Marks a saved fact stale (its use failed): the next task start learns it again. False when there is none to mark. */
export function markStale(repo, name, why) {
  if (!FILE_FACTS.includes(name)) return false;
  let k;
  try { k = repoKey(repo); } catch { return false; }
  const file = factsFile(k.key);
  if (insideRepo(file, k.top)) return false;
  const saved = readJson(file);
  if (!saved || saved.kind !== KIND || !saved.facts || !saved.facts[name]) return false;
  saved.facts[name] = { ...saved.facts[name], stale: { why: String(why || 'its command could not run').slice(0, 200), at: new Date().toISOString() } };
  return writeJson(file, saved);
}

// A run that failed before the command itself ran: the program was not found or could not start (ENOENT, EACCES), or
// the shell said so (127 command not found, 126 not runnable; cmd.exe 9009). A test that fails is never one.
export function setupFailure(receipt) {
  if (!receipt || receipt.status !== 'failed') return '';
  const m = /^Could not start process: (ENOENT|EACCES|ENOTDIR)\b/.exec(String(receipt.reason || ''));
  if (m) return `the command could not start: ${m[1]}`;
  if (!receipt.reason && [126, 127, 9009].includes(receipt.nativeExitCode)) return `the command was not found or not runnable (exit ${receipt.nativeExitCode})`;
  return '';
}
// The command line a run ran: the shell's script when it ran one (bash -c / -lc, sh -c, cmd /c), else its words.
function runLine(executable, args) {
  const exe = path.basename(fwd(executable || '')).toLowerCase().replace(/\.exe$/, '');
  const a = Array.isArray(args) ? args.map(String) : [];
  const at = ['bash', 'sh', 'zsh'].includes(exe) ? a.findIndex((x) => /^-l?c$/.test(x)) : exe === 'cmd' ? a.findIndex((x) => /^\/c$/i.test(x)) : -1;
  return (at >= 0 ? a.slice(at + 1).join(' ') : [executable, ...a].join(' ')).trim().replace(/\s+/g, ' ');
}

/**
 * After a check ran (evidence.mjs): when it failed for a setup reason and its command is a saved fact's command (the same
 * words, more words after them allowed), that fact is marked stale. Returns the line to print, or ''.
 */
export function noteUse({ cwd, executable, args, receipt }) {
  const why = setupFailure(receipt);
  if (!why || !cwd) return '';
  let k;
  try { k = repoKey(cwd); } catch { return ''; }
  const saved = readJson(factsFile(k.key));
  if (!saved || saved.kind !== KIND || !saved.facts) return '';
  const line = runLine(executable, args);
  const uses = (cmd) => Boolean(cmd) && (line === cmd || line.startsWith(cmd + ' '));
  const hit = FILE_FACTS.filter((n) => {
    const v = saved.facts[n] && saved.facts[n].value;
    if (n === 'test-command') return v && (uses(v.command) || (v.others || []).some(uses));
    if (n === 'service-start') return Array.isArray(v) && v.some((s) => uses(s.command));
    return false;
  });
  const marked = hit.filter((n) => markStale(cwd, n, why));
  return marked.length ? `FACTS: the saved ${marked.join(' and ')} fact${marked.length > 1 ? 's' : ''} could not be used (${why}): learned again at the next task start` : '';
}

// ---- the lines -------------------------------------------------------------------------------------------------------

const day = (iso) => String(iso || '').slice(0, 10) || 'an unknown date';
const minutes = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`; };
function valueWords(name, fact) {
  const v = fact && fact.value;
  if (name === 'test-command') return v && v.command ? `${v.command} (from ${v.from})` : 'none named in the project\'s files (project.mjs detect finds one and runs it)';
  if (name === 'service-start') return Array.isArray(v) && v.length ? v.map((s) => `${s.command}${s.services.length ? ` (${s.services.join(', ')})` : ''}`).join(' · ') : 'none (no compose file)';
  if (name === 'test-helpers') {
    if (!v || !Array.isArray(v.files) || !v.files.length) return 'none found';
    const shown = v.files.slice(0, 5).map((h) => `${h.file}${h.names.length ? ` (${h.names.join(', ')})` : ''}`);
    const rest = v.files.length - shown.length + (v.more || 0);
    return shown.join(' · ') + (rest ? ` · +${rest} more` : '');
  }
  return v && v.ms ? `${minutes(v.ms)} (the last passing full suite, ended ${day(fact.verifiedAt)}; from the job times)` : 'not known yet';
}
/** One FACT line per fact: its value, and whether it was reused (with its commit and date) or learned again (why). */
export function factLines(r) {
  const out = [];
  if (r.inside) out.push('FACTS: not saved — the Sanad state folder is inside the repository; set SANAD_STATE_DIR to a folder outside it');
  for (const name of FACTS) {
    const fact = r.facts[name];
    const learnedAgain = r.learned.find((l) => l.name === name);
    const how = learnedAgain ? `learned again: ${learnedAgain.why}` : r.reused.includes(name)
      ? (name === 'suite-duration' ? 'reused' : `reused, verified on ${String(fact.commit || '').slice(0, 7) || 'no commit'} ${day(fact.verifiedAt)}`) : 'no passing full suite recorded in this repository';
    out.push(`FACT ${name}: ${valueWords(name, fact)} — ${how}`);
  }
  return out;
}

/**
 * Task start (sanad.mjs start): the facts, and this task's use of them in <notes>/project-facts.json for its report. A
 * start run again in the same task keeps what the first one learned (a fact learned once in the task stays learned).
 */
export function factsAtStart({ top, notes, reader } = {}) {
  const r = refreshFacts({ repo: top, reader });
  if (notes) {
    const file = path.join(notes, NOTES_FILE);
    const was = readJson(file);
    const before = was && was.kind === KIND && Array.isArray(was.learned) ? was.learned.filter((l) => l && FACTS.includes(l.name)) : [];
    const learned = [...before, ...r.learned.filter((l) => !before.some((b) => b.name === l.name))];
    const reused = r.reused.filter((n) => !learned.some((l) => l.name === n));
    const read = [...new Set([...(was && Array.isArray(was.read) ? was.read : []), ...r.read])].sort();
    writeJson(file, { kind: KIND, version: VERSION, at: new Date().toISOString(), reused, learned, unknown: r.unknown, read });
  }
  return { ...r, lines: factLines(r) };
}

/** The TASK REPORT line of a notes folder's facts, or '' when the task saved none. */
export function factsReportLine(notes) {
  const rec = notes ? readJson(path.join(notes, NOTES_FILE)) : null;
  if (!rec || rec.kind !== KIND) return '';
  const reused = Array.isArray(rec.reused) ? rec.reused : [];
  const learned = Array.isArray(rec.learned) ? rec.learned : [];
  const unknown = Array.isArray(rec.unknown) ? rec.unknown.filter((n) => !reused.includes(n)) : [];
  const parts = [`reused: ${reused.length ? reused.join(', ') : 'none'}`, `learned again: ${learned.length ? learned.map((l) => `${l.name} (${l.why})`).join(', ') : 'none'}`];
  if (unknown.length) parts.push(`not known yet: ${unknown.join(', ')}`);
  return `TASK REPORT: project facts — ${parts.join(' · ')}`;
}

export function main(argv, print = (l) => process.stdout.write(l + '\n')) {
  const [cmd, ...rest] = argv;
  const o = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!/^--(repo|fact|why)$/.test(rest[i]) || rest[i + 1] === undefined) { process.stderr.write(`FACTS: unknown or empty option ${rest[i]}\n`); return 2; }
    o[rest[i].slice(2)] = rest[i + 1];
  }
  if (!['show', 'stale'].includes(cmd) || !o.repo) { process.stderr.write('Usage: project-facts.mjs show --repo <repo> | stale --repo <repo> --fact <name> --why "<what failed>"\n'); return 2; }
  try {
    if (cmd === 'stale') {
      if (!FILE_FACTS.includes(o.fact)) { process.stderr.write(`FACTS: --fact takes ${FILE_FACTS.join(', ')}\n`); return 2; }
      const ok = markStale(o.repo, o.fact, o.why);
      print(ok ? `FACTS: ${o.fact} marked stale — learned again at the next task start` : `FACTS: no saved ${o.fact} fact for this repository; it is learned at the next task start`);
      return 0;
    }
    for (const l of factLines(refreshFacts({ repo: o.repo }))) print(l);
    return 0;
  } catch (e) { process.stderr.write(`FACTS: ${e.message}\n`); return 2; }
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
