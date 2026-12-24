#!/usr/bin/env node
// rerun-scope.mjs — after a change, what the change can affect: only that runs again.
//
// 2026-12-15 (owner, 1.5.0 item 39): "A small late change reruns everything. On a real task two small changes after the
// review each reran the whole break-it proof (20 rules), the new tests, the full suite and the type check. Rule: after a
// change, rerun only what the change can affect: the proofs whose rule or code it touches, the tests of the touched files,
// the type check. The full suite and the full proof run once more at the end, on the final commit, before "ready". The
// tool decides "can affect" by the plain certain case only: same file or a direct importer; anything it is not sure about
// is rerun. The report shows what was rerun and what was skipped, with the reason."
//
// 2026-12-16 (Codex review PR 113, family 32, rounds 3 and 4): reading source to find what a change reaches cannot be made
// certain (comments, aliases, folder loads, file: packages each hid a reader), so no source is read here. A break of the
// proof runs again when its own file changed (as main's red-proof.mjs keptSince), when a changed test file names its
// mustFail (main's reading), or when the whole change is not sure (wholeReason); else it is skipped. A Node test file runs
// again when its load record (a receipt of the passing run on the tree the change starts from: the files its process
// loaded, as V8 itself resolved them) holds a changed file, or when it changed; anything the record cannot answer runs
// every test file (testScope). Test files of other runners always run again. The whole proof and the full suite
// run once, on the final commit, from the moment its last re-check starts (2026-12-19, 1.6.3 item 2; 2026-12-22, 1.6.5
// addition U); the type check always runs again.
// Pure decisions (affects, scopeItems, wholeReason, testScope, report): red-proof.mjs (--changed-since) and this report share them.
//
// Usage: node rerun-scope.mjs --repo <path> --since <git ref> [--breaks <breaks.json>] [--proof breaks|whole|one-run|later|now|none]
//   Prints the report: RERUN and SKIPPED lines for the proof's breaks and for the test files, each with its reason, the
//   type check (always), and the FINAL line. Exit 0: the report is printed. 2: usage error or the ref is not known.
// Usage: node rerun-scope.mjs --record --repo <path> -- <executable> [args...]
//   Runs the Node test command (no shell) with a new NODE_V8_COVERAGE folder and, when it passed on a tree that did not
//   change while it ran, keeps its load record for that tree. Prints one LOAD RECORD line; exits with the command's code.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { keepIfSame, keyOf, readKept, workTreeId } from './kept.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `rerun-scope.mjs — after a change, what the change can affect: only that runs again.
Usage: node rerun-scope.mjs --repo <path> --since <git ref> [--breaks <breaks.json>] [--proof breaks|whole|one-run|later|now|none]
            the breaks and test files to run again, each with its reason; exit 0 printed, 2 usage error or an unknown ref
       node rerun-scope.mjs --record --repo <path> -- <executable> [args...]
            runs a Node test command and keeps its load record when it passed on a tree that did not change; exits with its code
Example: node {script} --repo /work/shop --since 1a2b3c4 --breaks /work/notes/shop-142/breaks.json --proof later`);

const slash = (p) => String(p == null ? '' : p).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
const JS = /\.[cm]?[jt]sx?$/i;
// A page of text, and JS or TS: a change to one reruns only the breaks of that file (as main). Test files: testScope.
const PAGE = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i;
// A settings, lock, build or CI file of any stack: it changes how everything builds, loads or runs, and no import names it.
const SETTINGS = /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|\.yarnrc(?:\.ya?ml)?|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb?|\.npmrc|\.nvmrc|\.node-version|\.tool-versions|lerna\.json|nx\.json|turbo\.json|[jt]sconfig(?:\.[\w.-]+)?\.json|[\w.-]+\.config\.[cm]?[jt]s|[\w.-]+\.config\.json|[\w.-]+\.workspace\.[\w]+|\.babelrc(?:\.[\w]+)?|\.swcrc|\.mocharc(?:\.[\w]+)?|\.eslintrc(?:\.[\w]+)?|\.c8rc(?:\.json)?|\.nycrc(?:\.[\w]+)?|\.env(?:\.[\w-]+)?|appsettings(?:\.[\w-]+)?\.json|launchSettings\.json|[\w.-]+\.(?:csproj|fsproj|vbproj|sln|slnx|props|targets|runsettings)|global\.json|nuget\.config|packages\.lock\.json|Directory\.[\w.]+|pyproject\.toml|setup\.py|setup\.cfg|requirements[\w.-]*\.txt|Pipfile(?:\.lock)?|poetry\.lock|uv\.lock|tox\.ini|pytest\.ini|conftest\.py|go\.mod|go\.sum|Cargo\.toml|Cargo\.lock|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|gradle\.properties|Makefile|Dockerfile[\w.-]*|\.dockerignore|docker-compose[\w.-]*\.ya?ml|compose[\w.-]*\.ya?ml)$/i;
const CI = /(?:^|\/)\.(?:github|gitlab|circleci|azure-pipelines)\//i;
// Test code (as red-proof.mjs isTestCode): a test file, any file in a folder named tests or test, or conftest.py.
const TEST_CODE = (f) => TEST_FILE.test(f) || /(?:^|\/)tests?\//i.test(f) || /(?:^|\/)conftest\.py$/i.test(f);
// A test file by its own name. Test code without such a name is a helper (a fixture, shared setup, test data).
const TEST_NAMED = /(?:[._-](?:test|spec)s?\.[cm]?[jt]sx?$|Tests?\.cs$|_test\.(?:go|py)$|(?:^|\/)test_[^/]*\.py$)/i;
export const SKIP_WHY = 'its file did not change';
export const LOADS_SKIP = 'its recorded loads hold no changed file';
export const OTHER_WHY = 'every test file of another runner runs: only a Node test run keeps a load record';
export const TYPES_LINE = 'RERUN: type check — always, after every change';
export const FINAL_LINE = 'FINAL: the whole proof and the full suite run once, on the final commit, from the moment its last re-check starts (with nothing to fix: once the first review has passed), before "ready"';

const extOf = (f) => (/\.([\w]+)$/.exec(f) || [, ''])[1].toLowerCase();

/**
 * Why the whole change is not sure, so every item runs again: '' when each changed file can be traced. `exists(file)`
 * says whether a changed file is still there (a deleted one cannot be traced).
 */
export function wholeReason(changed, { exists = () => true } = {}) {
  for (const raw of changed || []) {
    const c = slash(raw);
    if (!c) continue;
    if (SETTINGS.test(c) || CI.test(c)) return `${c} changed: a settings, lock, build or CI file changes how everything runs`;
    if (TEST_CODE(c) && !TEST_NAMED.test(c)) return `${c} changed: a test helper can change every test`;
    if (!exists(c)) return `${c} was deleted: the files that read it can no longer be traced`;
    if (JS.test(c) || PAGE.test(c)) continue;
    return `${c} changed: the readers of a .${extOf(c) || 'file without extension'} file are not traced here`;
  }
  return '';
}

/**
 * Why the load record cannot answer for this change ('' when it can): no record, or a changed file that is not JS or TS
 * (a page, data or a picture is read, not loaded), was loaded by a process that ran no test file, or was loaded by no
 * recorded test file (built or untested code). A changed test file is its own answer.
 */
export function recordDoubt(changed, record, platform = process.platform) {
  if (!record) return 'no load record of a passing Node test run on the tree the change starts from';
  const fold = (f) => { const s = slash(f); return platform === 'win32' ? s.toLowerCase() : s; };
  const loaded = new Set(Object.values(record.tests).flat().map(fold)), shared = new Set(record.shared.map(fold));
  for (const c of (changed || []).map(slash)) {
    if (!JS.test(c)) return `${c} is not JS or TS: a load record does not show who reads it`;
    if (shared.has(fold(c))) return `${c} was loaded by a process that ran no test file`;
    if (!TEST_NAMED.test(c) && !loaded.has(fold(c))) return `${c} was loaded by no recorded test file`;
  }
  return '';
}

/**
 * Whether one break can be affected by the change: { rerun, why }. `file` the break's file; `changed` the changed files
 * (repository paths); `whole` why nothing is sure (wholeReason or recordDoubt); `record` the load record. A break runs
 * again when its file changed, or when one recorded test file loaded both its file and a changed file.
 */
export function affects(file, changed, { whole = '', record = null, platform = process.platform } = {}) {
  const fold = (f) => { const s = slash(f); return platform === 'win32' ? s.toLowerCase() : s; };
  const doubt = whole || recordDoubt(changed, record, platform);
  if (doubt) return { rerun: true, why: `not sure: ${doubt}` };
  const hit = (changed || []).find((c) => fold(c) === fold(file));
  if (hit) return { rerun: true, why: `${slash(hit)} changed` };
  let seen = false;
  for (const [t, l] of Object.entries(record.tests)) {
    const set = new Set(l.map(fold)), with_ = (changed || []).find((c) => set.has(fold(c)));
    seen ||= set.has(fold(file));
    if (with_ && set.has(fold(file))) return { rerun: true, why: `${t} loaded ${slash(file)} and ${slash(with_)}` };
  }
  // Round 4 (r4 f2): the record cannot answer for a break whose own file no recorded test loaded: that break reruns. Nor
  // for one a process that ran no test file loaded (a child a test started, which a changed file may start too).
  if (!seen) return { rerun: true, why: `not sure: ${slash(file)} was loaded by no recorded test file` };
  if ((record.shared || []).some((f) => fold(f) === fold(file))) return { rerun: true, why: `not sure: ${slash(file)} was also loaded by a process that ran no test file` };
  return { rerun: false, why: SKIP_WHY };
}

function safe(textOf, f) { try { return String(textOf(f)); } catch { return ''; } }

/**
 * Each item with its answer: [{ item, rerun, why }]. `items` [{ file, ... }]; `extra(item)` an own reason to rerun ('' for
 * none), checked before the import rules (red-proof.mjs: a changed test file holds a test the break's mustFail names).
 */
export function scopeItems(items, changed, opts = {}) {
  const whole = opts.whole ?? (wholeReason(changed, opts) || recordDoubt(changed, opts.record, opts.platform));
  return (items || []).map((item) => {
    const own = opts.extra ? opts.extra(item) : '';
    if (own && !whole) return { item, rerun: true, why: own };
    return { item, ...affects(item.file, changed, { ...opts, whole }) };
  });
}

/**
 * Each test file with its answer: { node: [{ item, rerun, why }], other: [...] }. A Node test file runs again when it
 * changed or its recorded loads hold a changed file; every one runs when `whole` (wholeReason or recordDoubt) says the
 * change is not sure, or when `record` has no entry for it. Other runners keep no record: they all run.
 */
export function testScope(testFiles, changed, record, { whole = '', platform = process.platform } = {}) {
  const fold = (f) => { const s = slash(f); return platform === 'win32' ? s.toLowerCase() : s; };
  const changedSet = new Set((changed || []).map(fold));
  const sets = new Map(Object.entries(record ? record.tests : {}).map(([t, l]) => [fold(t), new Set(l.map(fold))]));
  const node = testFiles.filter((f) => JS.test(f));
  const notSure = whole || recordDoubt(changed, record, platform)
    || node.filter((t) => !changedSet.has(fold(t)) && !sets.has(fold(t))).map((t) => `${t} has no load record`)[0] || '';
  return {
    node: node.map((file) => {
      if (changedSet.has(fold(file))) return { item: { file }, rerun: true, why: `${file} changed` };
      if (notSure) return { item: { file }, rerun: true, why: `every test file runs: ${notSure}` };
      const hit = (changed || []).find((c) => sets.get(fold(file)).has(fold(c)));
      return hit ? { item: { file }, rerun: true, why: `${file} loaded ${slash(hit)}` } : { item: { file }, rerun: false, why: LOADS_SKIP };
    }),
    other: testFiles.filter((f) => !JS.test(f)).map((file) => ({ item: { file }, rerun: true, why: OTHER_WHY })),
  };
}

// ---- The load record ----
// 2026-12-16 (owner, round 4: "restore every feature; simplify how it works, never what it does"): which test files read
// a change comes from a receipt of the run itself. With NODE_V8_COVERAGE=<folder>, Node writes per process a JSON whose
// result[].url lists every script that process loaded, dynamic loads included, and passes the setting to child processes
// (nodejs.org/api/cli.html). node --test runs each test file in its own process: a file's set is the repository files of
// the process that ran it. A process that ran no test file (the runner, a child a test started) gives the shared set.
// The record is kept (kept.mjs) for the exact tree of the run, only when the run passed and the tree did not change.
const LOADS = 'node test loads';
export const NODE_TEST = (f) => TEST_FILE.test(f) && TEST_NAMED.test(f) && JS.test(f);
const validRecord = (v) => (v && v.tests && typeof v.tests === 'object' && Array.isArray(v.shared)
  && Object.values(v.tests).every((l) => Array.isArray(l) && l.every((f) => typeof f === 'string')) ? v : null);

// Round 4 (r4 f1): a run that picks tests by name (as helper-tests.mjs NODE_PICKS) still starts every file, so it passes
// the every-file check, but its skipped tests load nothing: it keeps no record. The flag it holds, or ''.
// Node takes `_` for `-` in a flag, and NODE_OPTIONS reaches every node process of the run: both are read too.
const PICKS = /^--test[-_](?:name[-_]pattern|skip[-_]pattern|only|shard)(?:=|$)/;
export const picksTests = (args, env = process.env) => ([...(args || []), ...String(env.NODE_OPTIONS || '').split(/\s+/)]
  .map(String).find((a) => PICKS.test(a)) || '').split('=')[0].replace(/_/g, '-');

/** A new folder for one run's NODE_V8_COVERAGE: each run its own, left in place. */
export function loadsFolder() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-loads-')); }

/** The record of the run whose NODE_V8_COVERAGE was `dir`: { tests: { <test file>: [repository files] }, shared: [...] },
 *  or null when a file there cannot be read or no test file is in it. `from`: the repository `top` is a copy of, when it is
 *  one: a linked package folder of the copy leads there, and its files count as the copy's own. */
export function readLoads(top, dir, from = '') {
  const realOf = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  const bases = [...new Set([realOf(top), top, ...(from ? [realOf(from), from] : [])])];
  const rel = (url) => {
    let p;
    try { p = fileURLToPath(url.replace(/[?#].*$/, '')); } catch { return ''; }
    // A file loaded through a link (a file: package's node_modules entry, a Windows junction) counts as the repository
    // file it points to: Windows keeps the link's path in the record (CI, 2026-12-16), and dropping it as node_modules
    // skipped a test that loaded the changed file.
    const seen = [p];
    try { seen.unshift(fs.realpathSync.native(p)); } catch { /* gone: as recorded */ }
    for (const q of seen) for (const base of bases) {
      const r = slash(path.relative(base, q));
      if (r && r !== '..' && !r.startsWith('../') && !path.isAbsolute(r) && !/(?:^|\/)node_modules\//.test(r)) return r;
    }
    return '';
  };
  let names;
  try { names = fs.readdirSync(dir).filter((n) => /^coverage-.*\.json$/.test(n)); } catch { return null; }
  const tests = {}, shared = new Set();
  for (const n of names) {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { return null; }
    if (!j || !Array.isArray(j.result)) return null;
    const files = [...new Set(j.result.map((r) => (r && /^file:/i.test(String(r.url)) ? rel(String(r.url)) : '')).filter(Boolean))];
    const ran = files.filter(NODE_TEST);
    if (!ran.length) for (const f of files) shared.add(f);
    for (const t of ran) tests[t] = [...new Set([...(tests[t] || []), ...files])];
  }
  return Object.keys(tests).length ? { tests, shared: [...shared] } : null;
}

/** The files one run loaded for the tests of `files`: those test files' own processes and every process that ran no test
 *  file, or null when one of them has no process in the record `loads` (readLoads). */
export function loadsOf(loads, files, platform = process.platform) {
  const fold = (f) => (platform === 'win32' ? slash(f).toLowerCase() : slash(f));
  const tests = new Map(Object.entries((loads && loads.tests) || {}).map(([t, l]) => [fold(t), l]));
  const mine = [...new Set((files || []).map(fold))];
  return mine.length && mine.every((f) => tests.has(f)) ? [...new Set([...mine.flatMap((f) => tests.get(f)), ...loads.shared])].sort() : null;
}

/** Whether a kept list of loaded files (loadsOf) holds none of the changed files; no list is never sure. */
export function loadedNone(list, changed, platform = process.platform) {
  const fold = (f) => (platform === 'win32' ? slash(f).toLowerCase() : slash(f));
  if (!Array.isArray(list) || !list.length) return false;
  const had = new Set(list.map(fold));
  return !(changed || []).some((c) => had.has(fold(c)));
}

// 2026-12-20 (second Codex read of PR 117): a load record holds what a process loaded as code. A file read as text, or read
// by a process the test starts (its coverage may be off), is not in it. So code that can do either is never traced: the
// module names that read files or start a process, written anywhere in a loaded file's text.
const READS = /['"`](?:node:)?(?:fs|fs\/promises|fs-extra|graceful-fs|child_process|worker_threads|cluster|vm|module|glob|globby|fast-glob|tinyglobby|execa|cross-spawn)['"`]|\bprocess\.(?:binding|getBuiltinModule)\b|\b(?:Bun|Deno)\./;
// A package is another such way (typescript.sys.readFile). Only the plain ones known to read nothing by themselves are trusted.
const PACKAGE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`]([^'"`./\s][^'"`]*)['"`]/g;
const PLAIN = /^(?:node:)?(?:assert|path|url|util|events|crypto|test|buffer|string_decoder|querystring|timers|perf_hooks)(?:\/|$)|^(?:vitest|@jest\/globals|chai|react|react-dom|vue|preact|lodash|lodash-es|date-fns|dayjs|zod)(?:\/|$)|^@testing-library\//;
/** Whether a loaded file can read other files in a way no load record shows; a file that cannot be read counts as one. */
export function readsOthers(files, textOf) {
  return (files || []).some((f) => { try { const text = String(textOf(f)); return READS.test(text) || [...text.matchAll(PACKAGE)].some((m) => !PLAIN.test(m[1])); } catch { return true; } });
}

/** Keeps the record of the run in `dir` for `tree` when it passed (`code` 0) and ran every Node test file of the folder
 *  (a break's catching test is then always in it); the LOAD RECORD line. */
export function saveLoads(top, dir, tree, code) {
  if (code !== 0) return `LOAD RECORD: not saved — the run did not pass (exit ${code})`;
  const loads = readLoads(top, dir);
  if (!loads) return `LOAD RECORD: not saved — ${slash(dir)} holds no readable record of a test file`;
  const fold = (f) => (process.platform === 'win32' ? f.toLowerCase() : f);
  const ran = new Set(Object.keys(loads.tests).map(fold));
  const left = repoFiles(top).filter((f) => NODE_TEST(f) && !/(?:^|\/)node_modules\//.test(f) && !ran.has(fold(f)));
  if (left.length) return `LOAD RECORD: not saved — the run did not run every Node test file (${names(left, 5)})`;
  if (!keepIfSame('loads', top, [[keyOf('loads', tree, LOADS), loads]], tree)) return 'LOAD RECORD: not saved — git gave no tree, or the code changed while the tests ran';
  return `LOAD RECORD: saved for tree ${tree} (${Object.keys(loads.tests).length} test file(s), from ${slash(dir)})`;
}

/** The Node test files a change since `since` can affect (testScope on the record of `since`), in helper-tests.mjs
 *  narrowRun's shape: { tests: [{ file, names: null }], whole: [{ file, why }] }; `whole` is set when nothing is sure.
 *  `reads`: for a run no whole run follows (the suite after a later fix), a test that can read other files runs too. */
export function affectedTests(top, since, { reads = false } = {}) {
  const changed = changedSince(top, since), record = loadsAt(top, since);
  const files = repoFiles(top).filter((f) => NODE_TEST(f) && !/(?:^|\/)node_modules\//.test(f));
  const whole = wholeReason(changed, { exists: (f) => fs.existsSync(path.join(top, f)) });
  const { node } = testScope(files, changed, record, { whole });
  const doubt = node.find((a) => a.why.startsWith('every test file runs: '));
  if (doubt) return { tests: [], whole: [{ file: since, why: doubt.why }] };
  const fold = (f) => (process.platform === 'win32' ? slash(f).toLowerCase() : slash(f));
  const loaded = new Map(Object.entries(record ? record.tests : {}).map(([t, l]) => [fold(t), l]));
  const reader = (f) => reads && readsOthers(loaded.get(fold(f)) || [f], (x) => fs.readFileSync(path.join(top, x), 'utf8'));
  return { tests: node.filter((a) => a.rerun || reader(a.item.file)).map((a) => ({ file: a.item.file, names: null })), whole: [] };
}

/** The kept record of the tree at `since`, or null. */
export function loadsAt(top, since) {
  let tree = '';
  try { tree = git(top, ['rev-parse', `${since}^{tree}`]).trim(); } catch { return null; }
  const kept = readKept('loads', top, keyOf('loads', tree, LOADS));
  return kept ? validRecord(kept.value) : null;
}

// The names of a list, the first `max` with the count of the rest.
const names = (list, max = 30) => (list.length > max ? `${list.slice(0, max).join(', ')} (+${list.length - max} more)` : list.join(', '));

/** The report's lines for one kind of item: one RERUN line, and one SKIPPED line per reason. `label` e.g. 'proofs'. */
export function report(label, answers, nameOf = (a) => a.item.name || a.item.file) {
  const out = [];
  const rerun = answers.filter((a) => a.rerun), skipped = answers.filter((a) => !a.rerun);
  if (rerun.length) {
    const whys = [...new Set(rerun.map((a) => a.why))];
    out.push(`RERUN: ${label} ${names(rerun.map(nameOf))} (${whys.slice(0, 6).join('; ')}${whys.length > 6 ? `; +${whys.length - 6} more reasons` : ''})`);
  }
  const by = new Map();
  for (const a of skipped) { if (!by.has(a.why)) by.set(a.why, []); by.get(a.why).push(nameOf(a)); }
  for (const [why, list] of by) out.push(`SKIPPED: ${label} ${names(list)} — ${why}`);
  if (!answers.length) out.push(`RERUN: ${label} — none on this path`);
  return out;
}

// ---- The command ----

function git(repo, args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

/** The changed files since `since` (tracked, against the working tree) and the untracked ones; repository paths. */
export function changedSince(repo, since) {
  const list = (...a) => git(repo, a).split('\0').filter(Boolean).map(slash);
  return [...new Set([...list('diff', '--name-only', '--no-renames', '--relative', '-z', since, '--'), ...list('ls-files', '--others', '--exclude-standard', '-z')])];
}

/** The repository's files (tracked and untracked, not ignored), repository paths. */
export function repoFiles(repo) {
  return [...new Set(git(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean).map(slash))];
}

export async function main(argv = process.argv.slice(2), print = (l) => console.log(l)) {
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  if (argv[0] === '--record') {
    const cmd = argv.indexOf('--') >= 0 ? argv.slice(argv.indexOf('--') + 1) : [];
    let at = '';
    try { at = git(path.resolve(opt('--repo') || '.'), ['rev-parse', '--show-toplevel']).trim(); } catch { /* below */ }
    if (!opt('--repo') || !cmd.length || !at) { print('usage: rerun-scope.mjs --record --repo <git repository> -- <executable> [args...]'); return 2; }
    const tree = workTreeId(at), dir = loadsFolder();
    const r = spawnSync(cmd[0], cmd.slice(1), { cwd: at, stdio: 'inherit', windowsHide: true, env: { ...process.env, NODE_V8_COVERAGE: dir } });
    const code = typeof r.status === 'number' ? r.status : 1;
    const picked = picksTests(cmd);
    print(picked ? `LOAD RECORD: not saved — the run picks tests (${picked}): its skipped tests loaded nothing` : saveLoads(at, dir, tree, code));
    return code;
  }
  const repoArg = opt('--repo'), since = opt('--since');
  const proof = opt('--proof') || (opt('--breaks') ? 'breaks' : 'none');
  if (!repoArg || !since || since.startsWith('-') || !['breaks', 'whole', 'one-run', 'later', 'now', 'none'].includes(proof) || (proof === 'breaks' && !opt('--breaks'))) {
    print('usage: rerun-scope.mjs --repo <path> --since <git ref> [--breaks <breaks.json>] [--proof breaks|whole|one-run|later|now|none]');
    return 2;
  }
  let top;
  try { top = git(path.resolve(repoArg), ['rev-parse', '--show-toplevel']).trim(); } catch { print(`RERUN SCOPE: ${repoArg} is not a git repository; nothing was decided.`); return 2; }
  try { git(top, ['rev-parse', '--verify', '-q', `${since}^{tree}`]); } catch { print(`RERUN SCOPE: unknown ref ${since}; nothing was decided.`); return 2; }
  const changed = changedSince(top, since);
  const files = repoFiles(top);
  const fold = (f) => (process.platform === 'win32' ? slash(f).toLowerCase() : slash(f));
  const knownSet = new Set(files.map(fold));
  const textOf = (f) => fs.readFileSync(path.join(top, f), 'utf8');
  const exists = (f) => knownSet.has(fold(f)) && fs.existsSync(path.join(top, f));
  const record = loadsAt(top, since);
  const opts = { exists, record };
  const whole = wholeReason(changed, opts) || recordDoubt(changed, record);
  print(`RERUN SCOPE: ${changed.length} file(s) changed since ${since}${changed.length ? `: ${names(changed, 12)}` : ''}`);
  // The proof.
  if (proof === 'breaks') {
    let breaks;
    try { breaks = JSON.parse(fs.readFileSync(opt('--breaks'), 'utf8')); } catch { breaks = null; }
    if (!Array.isArray(breaks)) print(`RERUN: proofs — every break: ${opt('--breaks')} cannot be read`);
    else {
      const items = breaks.filter((b) => b && typeof b.file === 'string').map((b) => ({ ...b, name: String(b.name || b.file) }));
      const tests = changed.filter((c) => TEST_FILE.test(c));
      const extra = (b) => (tests.length && (b.mustFail || []).some((m) => tests.some((t) => safe(textOf, t).includes(String(m)))) ? 'a changed test file holds a test its mustFail names' : '');
      for (const l of report('proofs', scopeItems(items, changed, { ...opts, whole, extra }))) print(l);
    }
  } else if (proof === 'whole') print('RERUN: proofs — every break: no break run of this task has passed yet');
  // 2026-12-19 (owner, 1.6.3 item 2): while a review can still bring a fix, no break runs at all.
  else if (proof === 'later') print('RERUN: proofs — none now: the whole proof runs once, on the final commit, from the moment its last re-check starts; only the check that the new tests fail on the old code runs again');
  // 2026-12-22 (owner, 1.6.5 addition U): the last re-check reads this commit, so the whole proof runs beside it.
  else if (proof === 'now') print('RERUN: proofs — the whole proof runs now, beside the last re-check; it names each break it keeps from an earlier commit and why');
  else if (proof === 'one-run') print('RERUN: proof — the one-run proof (no break plan): it is one run, with no part to skip');
  else print('RERUN: proof — none on this path');
  // The test files: from the load record of the tree at --since (testScope).
  const testFiles = files.filter((f) => TEST_FILE.test(f) && TEST_NAMED.test(f) && !/(?:^|\/)node_modules\//.test(f));
  const { node, other } = testScope(testFiles, changed, record, { whole });
  if (node.length || !other.length) for (const l of report('tests', node)) print(l);
  if (other.length) for (const l of report('tests', other)) print(l);
  print(TYPES_LINE);
  print(FINAL_LINE);
  return 0;
}

if (isMain(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`RERUN SCOPE: ${e && e.message}`); process.exitCode = 2; });
}
