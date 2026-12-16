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
// The one place that decides "can affect" for an item (a break of the proof, a test file):
//   - the item's file is a changed file                                        → rerun
//   - the item's file imports a changed file, by a plain static line           → rerun
//     (import … from '<path>', import '<path>', export … from '<path>', require('<path>'), import('<path>'),
//      new URL('<path>', import.meta.url): a written-out relative path that names a file of the repository)
//   - the item's file names a changed file (its file name in its text)          → rerun (it may read or run it by name)
//   - anything else that is not certain                                         → rerun, with the reason:
//       the whole change: a settings, lock, build or CI file (package.json, tsconfig, a .csproj, pyproject.toml, …), a
//         test helper (test code that is not itself a test file), a deleted file, a file of a kind whose readers are
//         not traced here (C#, Python, Go, JSON, styles, …: only the JS and TS family has file imports read here);
//       one item: its file cannot be read, its imports are not read here (not JS or TS), it loads a path that is not
//         written out (a dynamic import or require), an import that may be a file of this repository under another
//         name (an alias such as @/x, ~/x or #x, a workspace package, a tsconfig paths name), or a relative import
//         that names no file here.
//       2026-12-16 (Codex review PR 113, family 32): also a relative import that may name several files (none of them
//         changed; one changed is a direct import of it), and a require or import word that is not one plain load of a
//         written-out path (importsOf).
//   - otherwise                                                                  → skipped: no changed file and no
//                                                                                   direct importer of one.
// A changed text page (.md, .txt, …) is imported by no code: an item reaches it only by naming it.
// One level only (the owner's words): a file that imports a direct importer is not followed. The whole proof and the full
// suite still run once more on the final commit, in the last round, before "ready", so nothing skipped here is left
// unproved at the end. The type check always runs again.
//
// Pure decisions (affects, scopeItems, wholeReason, report) read files only through the functions they are given, so
// red-proof.mjs (--changed-since, on this PC) and this file's report share them. The tests of the touched files come from
// helper-tests.mjs (testsReading: the test files that read a changed file, or read a file that reads it; a test file that
// loads a path not written out reads every change), the same ones the fix round's fast check runs (sanad.mjs fastRuns):
// the report's test lines are that answer, so they say what runs.
//
// Usage: node rerun-scope.mjs --repo <path> --since <git ref> [--breaks <breaks.json>] [--proof breaks|whole|one-run|none]
//   Prints the report: RERUN and SKIPPED lines for the proof's breaks and for the test files, each with its reason, the
//   type check (always), and the FINAL line. Exit 0: the report is printed. 2: usage error or the ref is not known.
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { execFileSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { executableText } from './proof-record.mjs';

const slash = (p) => String(p == null ? '' : p).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
const JS = /\.[cm]?[jt]sx?$/i;
// A page of text: no code imports it; an item reaches it only by naming it.
const PAGE = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i;
// A settings, lock, build or CI file of any stack: it changes how everything builds, loads or runs, and no import names it.
const SETTINGS = /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|\.yarnrc(?:\.ya?ml)?|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb?|\.npmrc|\.nvmrc|\.node-version|\.tool-versions|lerna\.json|nx\.json|turbo\.json|[jt]sconfig(?:\.[\w.-]+)?\.json|[\w.-]+\.config\.[cm]?[jt]s|[\w.-]+\.config\.json|[\w.-]+\.workspace\.[\w]+|\.babelrc(?:\.[\w]+)?|\.swcrc|\.mocharc(?:\.[\w]+)?|\.eslintrc(?:\.[\w]+)?|\.c8rc(?:\.json)?|\.nycrc(?:\.[\w]+)?|\.env(?:\.[\w-]+)?|appsettings(?:\.[\w-]+)?\.json|launchSettings\.json|[\w.-]+\.(?:csproj|fsproj|vbproj|sln|slnx|props|targets|runsettings)|global\.json|nuget\.config|packages\.lock\.json|Directory\.[\w.]+|pyproject\.toml|setup\.py|setup\.cfg|requirements[\w.-]*\.txt|Pipfile(?:\.lock)?|poetry\.lock|uv\.lock|tox\.ini|pytest\.ini|conftest\.py|go\.mod|go\.sum|Cargo\.toml|Cargo\.lock|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|gradle\.properties|Makefile|Dockerfile[\w.-]*|\.dockerignore|docker-compose[\w.-]*\.ya?ml|compose[\w.-]*\.ya?ml)$/i;
const CI = /(?:^|\/)\.(?:github|gitlab|circleci|azure-pipelines)\//i;
// Test code (as red-proof.mjs isTestCode): a test file, any file in a folder named tests or test, or conftest.py.
const TEST_CODE = (f) => TEST_FILE.test(f) || /(?:^|\/)tests?\//i.test(f) || /(?:^|\/)conftest\.py$/i.test(f);
// A test file by its own name. Test code without such a name is a helper (a fixture, shared setup, test data).
const TEST_NAMED = /(?:[._-](?:test|spec)s?\.[cm]?[jt]sx?$|Tests?\.cs$|_test\.(?:go|py)$|(?:^|\/)test_[^/]*\.py$)/i;
const EXTS = ['', '.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.mts', '.cts', '.json'];
const BUILTIN = new Set(builtinModules);
export const SKIP_WHY = 'no changed file and no direct importer of one';
export const TYPES_LINE = 'RERUN: type check — always, after every change';
export const FINAL_LINE = 'FINAL: the whole proof and the full suite run once more on the final commit, in the last round, before "ready"';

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
 * The plain import lines of a JS or TS text: { specs, unsure, loads }. `specs` the written-out paths; `unsure` the reason a
 * load that is not plain was found ('' when none). Comments are read too: a commented import only makes a rerun more
 * likely, never less. `loads` the plain loads in the code itself (not in a comment or a string), each
 * { spec, start, end, kind: 'import' | 'export' | 'call', clause } (start/end: indexes in the text; clause: the binding
 * text of an import), which helper-tests.mjs reads as its own: one reading of a load for both files.
 * 2026-12-16 (Codex review PR 113, family 32, D21): a require with a comment before its "(" was not seen as a load. Every
 * require, import or createRequire word in the code must now be one plain form: a static import or export-from line, a
 * require()/import() of a written-out path, `const require = createRequire(import.meta.url)`, createRequire taken from
 * 'node:module' (`const { createRequire } = await import('node:module')`), a
 * createRequire(import.meta.url)('<path>') call, or import.meta.url/dirname/filename/env/main. Any other (a comment inside
 * the call, the word held in a variable, require.resolve, import.meta.glob) is not sure.
 */
export function importsOf(text) {
  const t = String(text);
  let exec;
  try { exec = executableText(t); } catch { exec = t; }
  // A place in the code itself: not blanked as a comment or a string.
  const live = (i) => exec[i] === t[i];
  const specs = [], loads = [], plain = [];
  for (const m of t.matchAll(/(?<![\w$.])(?:import|export)\s*(?:type\s+)?(?:[^'"`;]*?[\s}*]from\s*)?(['"])([^'"\n]+)\1/g)) specs.push(m[2]);
  // A static line read from each import or export word of the code itself, so a match that starts at the word in a
  // comment above cannot take the real line into it.
  const STATIC = /(import|export)(\s*(?:type\s+)?(?:[^'"`;]*?[\s}*]from\s*)?)(['"])([^'"\n]+)\3/y;
  for (const w of exec.matchAll(/(?<![\w$.])(?:import|export)(?![\w$])/g)) {
    STATIC.lastIndex = w.index;
    const m = STATIC.exec(t);
    if (!m) continue;
    const end = m.index + m[0].length;
    loads.push({ spec: m[4], start: m.index, end, kind: m[1], clause: m[2].replace(/\s*from\s*$/, '').trim() });
    plain.push([m.index, end]);
  }
  for (const m of t.matchAll(/new\s+URL\s*\(\s*(['"`])([^'"`\n$]+)\1\s*,\s*import\.meta\.url\s*\)/g)) specs.push(m[2]);
  let unsure = '';
  for (const m of t.matchAll(/(?<![\w$.])(require|import)\s*\(/g)) {
    const rest = t.slice(m.index + m[0].length);
    const lit = /^\s*(['"`])([^'"`\n]*)\1\s*[,)]/.exec(rest);
    if (lit && !(lit[1] === '`' && lit[2].includes('${'))) {
      specs.push(lit[2]);
      const end = m.index + m[0].length + lit[0].length;
      if (live(m.index)) { loads.push({ spec: lit[2], start: m.index, end, kind: 'call', clause: '' }); plain.push([m.index, end]); }
      continue;
    }
    if (!unsure) unsure = `it loads a path that is not written out (a dynamic ${m[1]})`;
  }
  for (const m of t.matchAll(/(?<![\w$.])createRequire\s*\(\s*import\.meta\.url\s*\)\s*\(\s*(['"`])([^'"`\n$]+)\1\s*\)/g)) {
    specs.push(m[2]);
    if (live(m.index)) { loads.push({ spec: m[2], start: m.index, end: m.index + m[0].length, kind: 'call', clause: '' }); plain.push([m.index, m.index + m[0].length]); }
  }
  for (const m of t.matchAll(/(?<![\w$.])(?:const|let|var)\s+require\s*=\s*createRequire\s*\(\s*import\.meta\.url\s*\)|(?<![\w$.])(?:const|let|var)\s*\{\s*createRequire\s*\}\s*=\s*(?:await\s+)?(?:import|require)\s*\(\s*(['"])(?:node:)?module\1\s*\)|(?<![\w$.])import\s*\.\s*meta\s*\.\s*(?:url|dirname|filename|env|main)(?![\w$])/g)) plain.push([m.index, m.index + m[0].length]);
  if (!unsure) {
    for (const m of exec.matchAll(/(?<![\w$.])(require|import|createRequire)(?![\w$])/g)) {
      if (!live(m.index) || plain.some(([a, b]) => a <= m.index && m.index < b)) continue;
      unsure = `it has a ${m[1]} that is not a plain load of a written-out path (line ${t.slice(0, m.index).split('\n').length})`;
      break;
    }
  }
  return { specs, unsure, loads };
}

/**
 * Why a load that is not relative may be a file of this repository: '' for a built-in module, or a package when the
 * repository has no alias source (`aliases`, aliasesIn's answer).
 */
export function bareDoubt(spec, aliases = '') {
  const s = String(spec);
  const bare = s.replace(/^node:/, '');
  if (s.startsWith('node:') || BUILTIN.has(bare) || BUILTIN.has(bare.split('/')[0])) return '';
  if (/^(?:[@~#]\/|#|\/|[A-Za-z][\w+.-]*:)/.test(s)) return `imports ${s}, which may be a file of this repository under another name`;
  if (aliases) return `imports ${s}, and ${aliases}`;
  return '';
}

/** A relative load (`./x`, `../x`, `.` or `..`): it names a file of this repository. */
export const RELATIVE = /^\.{1,2}(?:\/|$)/;

/**
 * The repository files a relative import may name, or null when none (`known(path)` says whether a repository file is
 * there). TS writes the .js name of a .ts file. With no `known`, the written path and its usual extensions are all given
 * back. 2026-12-16 (Codex review PR 113, family 32, D20): every file that is there, not the first one in a fixed order:
 * with price.mjs and price.js both there, require('./price') loads price.js, and only price.mjs was compared.
 */
export function resolveSpec(spec, from, known) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(slash(from)), String(spec).replace(/[?#].*$/, '')));
  const tries = [...EXTS.map((e) => base + e), ...EXTS.slice(1).map((e) => `${base}/index${e}`)];
  const ts = base.replace(/\.([cm]?)js$/, '.$1ts');
  if (ts !== base) tries.push(ts, ts + 'x');
  if (!known) return tries;
  const hits = [...new Set(tries.filter((f) => known(f)))];
  return hits.length ? hits : null;
}

/**
 * Whether one item can be affected by the change: { rerun, why }. `file` the item's file; `changed` the changed files
 * (repository paths); `textOf(file)` its text (it throws when it cannot be read); `known(file)` whether a repository file
 * is there (null: not checked, and a relative import is compared with every name it may have); `aliases` the reason bare
 * imports may be files of this repository ('' when none: a bare import is a package); `whole` wholeReason's answer.
 */
export function affects(file, changed, { textOf, known = null, aliases = '', whole = '', platform = process.platform } = {}) {
  const fold = (f) => { const s = slash(f); return platform === 'win32' ? s.toLowerCase() : s; };
  if (whole) return { rerun: true, why: `not sure: ${whole}` };
  const me = fold(file);
  const set = new Map((changed || []).map((c) => [fold(c), slash(c)]));
  if (set.has(me)) return { rerun: true, why: `${set.get(me)} changed` };
  if (!set.size) return { rerun: false, why: SKIP_WHY };
  let text;
  try { text = String(textOf(slash(file))); } catch { return { rerun: true, why: `not sure: ${slash(file)} cannot be read` }; }
  const code = [...set.values()].filter((c) => JS.test(c));
  if (code.length) {
    if (!JS.test(me)) return { rerun: true, why: `not sure: the imports of a .${extOf(me) || 'file without extension'} file are not read here` };
    const { specs, unsure } = importsOf(text);
    if (unsure) return { rerun: true, why: `not sure: ${slash(file)} ${unsure}` };
    const has = known ? (f) => known(f) || known(fold(f)) : null;
    for (const spec of specs) {
      if (RELATIVE.test(spec)) {
        const hits = resolveSpec(spec, slash(file), has);
        if (!hits) return { rerun: true, why: `not sure: ${slash(file)} imports ${spec}, which names no file here` };
        const hit = hits.find((h) => set.has(fold(h)));
        if (hit) return { rerun: true, why: `${slash(file)} imports ${set.get(fold(hit))}` };
        // 2026-12-16 (Codex review PR 113, family 32, D20): a path that may name several files, none of them changed,
        // is plain only when it names exactly one.
        if (has && hits.length > 1) return { rerun: true, why: `not sure: ${slash(file)} imports ${spec}, which may be any of ${hits.join(', ')}` };
        continue;
      }
      const doubt = bareDoubt(spec, aliases);
      if (doubt) return { rerun: true, why: `not sure: ${slash(file)} ${doubt}` };
    }
  }
  // A file it names: it may read or run it by that name (a page, a script it starts).
  for (const c of set.values()) {
    const name = path.posix.basename(c);
    const at = text.indexOf(name);
    if (name && at >= 0 && new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`).test(text)) return { rerun: true, why: `${slash(file)} names ${c}` };
  }
  return { rerun: false, why: SKIP_WHY };
}

/**
 * Why a bare import (`lodash`, `@acme/x`) may be a file of this repository: a workspace (package.json workspaces,
 * pnpm-workspace.yaml, lerna.json, nx.json, turbo.json) or a tsconfig/jsconfig with paths or baseUrl. '' when none.
 * 2026-12-16 (Codex review PR 113, family 32, D23): also package.json imports, a jest moduleNameMapper (in package.json or
 * a config file) and a bundler or babel alias (a vite, webpack, rollup, vitest, jest or babel config that names an alias).
 */
export function aliasesIn(files, textOf) {
  for (const raw of files || []) {
    const f = slash(raw);
    if (/(?:^|\/)(?:pnpm-workspace\.yaml|lerna\.json|nx\.json|turbo\.json)$/i.test(f)) return `${f} makes workspace packages`;
    if (/(?:^|\/)package\.json$/i.test(f) && /"workspaces"\s*:/.test(safe(textOf, f))) return `${f} makes workspace packages`;
    if (/(?:^|\/)package\.json$/i.test(f) && /"(?:imports|moduleNameMapper|_moduleAliases|modulePaths|moduleDirectories)"\s*:/.test(safe(textOf, f))) return `${f} maps import names to files`;
    if (/(?:^|\/)[jt]sconfig(?:\.[\w.-]+)?\.json$/i.test(f) && /"(?:paths|baseUrl)"\s*:/.test(safe(textOf, f))) return `${f} maps import names to files`;
    if (/(?:^|\/)(?:[\w.-]+\.config\.[cm]?[jt]s|[\w.-]+\.config\.json|\.babelrc(?:\.[\w]+)?)$/i.test(f)
      && /(?<![\w$])(?:alias|moduleNameMapper|module-resolver|modulePaths|moduleDirectories)(?![\w$])/.test(safe(textOf, f))) return `${f} maps import names to files`;
  }
  return '';
}
function safe(textOf, f) { try { return String(textOf(f)); } catch { return ''; } }

/**
 * Each item with its answer: [{ item, rerun, why }]. `items` [{ file, ... }]; `extra(item)` an own reason to rerun ('' for
 * none), checked before the import rules (red-proof.mjs: a changed test file holds a test the break's mustFail names).
 */
export function scopeItems(items, changed, opts = {}) {
  const whole = opts.whole ?? wholeReason(changed, opts);
  return (items || []).map((item) => {
    const own = opts.extra ? opts.extra(item) : '';
    if (own && !whole) return { item, rerun: true, why: own };
    return { item, ...affects(item.file, changed, { ...opts, whole }) };
  });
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
  const repoArg = opt('--repo'), since = opt('--since');
  const proof = opt('--proof') || (opt('--breaks') ? 'breaks' : 'none');
  if (!repoArg || !since || since.startsWith('-') || !['breaks', 'whole', 'one-run', 'none'].includes(proof) || (proof === 'breaks' && !opt('--breaks'))) {
    print('usage: rerun-scope.mjs --repo <path> --since <git ref> [--breaks <breaks.json>] [--proof breaks|whole|one-run|none]');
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
  const opts = { textOf, known: (f) => knownSet.has(fold(f)), aliases: aliasesIn(files, textOf), exists };
  const whole = wholeReason(changed, opts);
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
  else if (proof === 'one-run') print('RERUN: proof — the one-run proof (no break plan): it is one run, with no part to skip');
  else print('RERUN: proof — none on this path');
  // The tests of the touched files: the ones the fast check runs (helper-tests.mjs testsReading).
  const testFiles = files.filter((f) => TEST_FILE.test(f) && TEST_NAMED.test(f) && !/(?:^|\/)node_modules\//.test(f));
  let picked = { tests: [], whole: [] };
  try { picked = (await import('./helper-tests.mjs')).testsReading({ top, changed }); } catch (e) { picked = { tests: [], whole: [{ file: '', why: `the readers could not be read (${String(e && e.message).split('\n')[0]})` }] }; }
  const reads = new Map(picked.tests.map((t) => [fold(t.file), t]));
  const why = picked.whole.length ? `not sure: ${picked.whole[0].file ? `${picked.whole[0].file}: ` : ''}${picked.whole[0].why}` : '';
  // The fast check's own answer (narrowRun runs the whole command on it), so this report says what runs.
  const answers = testFiles.map((file) => {
    if (why) return { item: { file }, rerun: true, why };
    if (!JS.test(file)) return { item: { file }, rerun: true, why: `not sure: the imports of a .${extOf(file)} file are not read here` };
    const t = reads.get(fold(file));
    if (t) return { item: { file }, rerun: true, why: t.via.includes(file) ? `${file} changed` : `${file} reads ${t.via.join(', ')}${t.names ? ` (${t.names.length} named test(s))` : ''}` };
    return { item: { file }, rerun: false, why: `${SKIP_WHY} (it reads none, straight or through a file that reads one)` };
  });
  for (const l of report('tests', answers)) print(l);
  print(TYPES_LINE);
  print(FINAL_LINE);
  return 0;
}

if (isMain(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`RERUN SCOPE: ${e && e.message}`); process.exitCode = 2; });
}
