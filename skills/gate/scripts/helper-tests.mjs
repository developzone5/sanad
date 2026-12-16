// helper-tests.mjs — the tests that read a change: only those run, not every test file of a side.
//
// 2026-12-12 (owner, PR 2 item 15: "A change to one helper runs only the tests that read it, not a whole slow test
// file"; decision D15). A fix to one helper ran a side's whole test command, slow files and all, though a few tests read
// that helper. Given the changed files, this finds every test file that reads one of them, straight or through a file
// that reads it (one caller level by default; a test folder's own helper files take no level), and, inside such a file,
// the tests that reach it (a test that uses a name the file took from it, or calls a helper of the file that does). The
// test command is then narrowed to those files, and to those tests' titles where every one of them can be named. The
// whole suite still runs on GitHub CI for every size (D2), so a deeper caller's test is never left out of the PR.
//
// "Reads": an import, an export-from, a require() or import() of a literal path, a new URL(<literal>, import.meta.url),
// or the file's own name in the text (a test that runs a script by its name, path.join(scripts, 'red-proof.mjs')). A
// test file and a shell script read every name they hold (a comment too: a test too many runs, never one too few).
// Product code reads a name only on a line that loads, runs or builds the path of a file, not in a comment or a command
// it prints for a person to run.
//
// THE LIMITS that stay (each gives the whole command, never a narrower one):
//   - A changed file of another kind than the ones read here (C#, Python, Go, ...) has readers this file cannot find.
//   - A runner other than node --test, vitest or jest, an option this file does not know, a command that already picks
//     tests by name. (A test file the command never runs, another side's or a copy kept as data, is left out.)
//   - Inside a file, a use of the change outside a test (a hook, a describe body, a helper no test calls, a statement over
//     several lines) runs the whole file; so does a test whose title is not plain text (a placeholder, a table row).
//   - No test found at all: the whole command (a change that no test reads is not proof that nothing must run).
//   - 2026-12-12 (PR 2 review, F3: a changed file no test reads was dropped when another changed file had readers, and a
//     deleted file lost the edges to its readers): ANY changed file that reaches no test, a deleted file, and a package,
//     lock or test runner settings file (package.json, a lock file, tsconfig, a jest/vitest/babel config, .npmrc, ...)
//     each give the whole command. Each changed file is followed on its own, so its own readers are counted.
// A pure reader: it runs nothing and writes nothing. sanad.mjs (focusedRuns) calls narrowRun for each side's command.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { enclosingTest, executableText, helperCallers, testSpans } from './proof-record.mjs';
import { aliasesIn, bareDoubt, importsOf, RELATIVE } from './rerun-scope.mjs';

const JS = /\.[cm]?[jt]sx?$/i;
// Files whose readers are found here: code by its imports, any of these by its name.
const TRACED = /\.(?:[cm]?[jt]sx?|json|md|sh|ps1|cmd|bat|ya?ml|txt|toml)$/i;
// Files that can read another file: code and shell scripts.
const READER = /\.(?:[cm]?[jt]sx?|sh|ps1|cmd|bat)$/i;
const SKIP = /(?:^|\/)(?:node_modules|dist|build|bin|obj|\.git)\//i;
const NAME_IN_TEXT = /[\w.@+-]+\.(?:[cm]?[jt]sx?|json|md|sh|ps1|cmd|bat|ya?ml|txt|toml)(?![\w$])/gi;
const EXTS = ['', '.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.mts', '.cts', '.json'];
// Caller levels followed: the tests of the changed file and of its direct callers. A deeper caller's tests reach the
// change only through code that already has its own tests here; the whole suite on CI (D2) still runs them all.
const DEPTH = 1;
// A package, lock or test runner settings file: it changes how every test loads or runs, and no import names it (F3).
const RUNNER_FILE = /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|\.yarnrc(?:\.ya?ml)?|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb?|\.npmrc|\.nvmrc|\.node-version|\.tool-versions|[jt]sconfig(?:\.[\w.-]+)?\.json|(?:jest|vitest|vite|babel|playwright|ava|c8|nyc|mocha|karma)\.(?:config|workspace)(?:\.[\w-]+)?\.[cm]?[jt]s(?:on)?|vitest\.workspace\.[\w]+|\.babelrc(?:\.[cm]?js(?:on)?)?|\.mocharc(?:\.[\w]+)?|\.c8rc(?:\.json)?|\.nycrc(?:\.[\w]+)?|\.swcrc|\.env(?:\.[\w-]+)?)$/i;
const PLACEHOLDER = /\$\{|%[sdifjoc#p$%]|\$[$\p{ID_Continue}]/u;
// A product line that loads or runs a file, or builds the path of one.
const LOADS = /(?<![\w$])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|Worker|require|import|createRequire|join|resolve|URL|fileURLToPath|pathToFileURL|readFileSync|readFile|copyFileSync|cpSync)\b/;
// A shell line that runs, sources or finds a file.
const RUNS_SH = /(?<![\w$-])(?:node|bash|sh|source|pwsh|powershell|exec|dirname)\b|\$\(|^\s*\.\s/;
// A command printed for a person or an agent to run (`node ${...}/x.mjs --flag`): it runs nothing here.
const PRINTED = /`[^`]*\bnode\s+\$\{|['"]node\s/;

const slash = (p) => String(p == null ? '' : p).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The repository's files, tracked and not ignored.
function repoFiles(top) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  return [...new Set(out.split('\0').filter(Boolean).map(slash))].filter((f) => !SKIP.test(f));
}

// The repository files a relative import path from `from` may name: [] when none, or when it is not relative.
// 2026-12-16 (Codex review PR 113, family 32, D20): every file that is there, not the first in a fixed order: with
// price.mjs and price.js both there, require('./price') loads price.js. A path with several files reads each of them,
// and its test file is not sure (testsReading: loose).
function resolveSpec(spec, from, known) {
  if (!RELATIVE.test(spec)) return [];
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec.replace(/[?#].*$/, '')));
  const hits = [];
  for (const ext of EXTS) if (known.has(base + ext)) hits.push(base + ext);
  for (const ext of EXTS.slice(1)) if (known.has(base + '/index' + ext)) hits.push(base + '/index' + ext);
  // TypeScript writes the .js name of a .ts file.
  const ts = base.replace(/\.([cm]?)js$/, '.$1ts');
  if (ts !== base) for (const t of [ts, ts + 'x']) if (known.has(t)) hits.push(t);
  return [...new Set(hits)];
}

// Every place a reader reads another file: { target, start, end, kind, clause } (start/end: indexes in the text).
// kind 'import' (clause: the import's binding text), 'call' (require/import()/new URL), 'name' (the file's name).
function readsOf(file, text, known, byName) {
  const exec = JS.test(file) ? executableText(text, file) : text;
  const live = (i) => exec[i] === text[i];
  const out = [];
  if (JS.test(file)) {
    // 2026-12-16 (Codex review PR 113, family 32): the loads are rerun-scope.mjs importsOf's, so a load it reads as plain
    // is a read here too (a literal import('x', { with }) was plain there and no read here).
    for (const l of importsOf(text).loads) {
      for (const target of resolveSpec(l.spec, file, known)) out.push({ target, start: l.start, end: l.end, kind: l.kind, clause: l.clause });
    }
    // new URL('x', import.meta.url), and a call of a loader made on the line: createRequire(import.meta.url)('x').
    const taken = (i) => out.some((r) => r.start <= i && i < r.end);
    for (const m of text.matchAll(/new\s+URL\s*\(\s*(['"`])([^'"`\n$]+)\1\s*,\s*import\.meta\.url\s*\)|\)\s*\(\s*(['"`])(\.{1,2}\/[^'"`\n$]+)\3\s*\)/g)) {
      if (!live(m.index) || taken(m.index)) continue;
      for (const target of resolveSpec(m[2] || m[4], file, known)) out.push({ target, start: m.index, end: m.index + m[0].length, kind: 'call' });
    }
  }
  // A file's own name: in a string or a template (or a comment: the safe side). The path of an import read above is
  // that import, not a second read. In product code a name is read only on a line that loads or runs a file or builds a
  // path (a printed command or a scan for a tool's name in a log reads nothing): a test file and a shell script read
  // every name they hold.
  const inRead = (i) => out.some((r) => r.start <= i && i < r.end);
  const shell = !JS.test(file);
  const rows = TEST_FILE.test(file) ? null : text.split('\n');
  let row = 0, rowEnd = text.indexOf('\n');
  for (const m of text.matchAll(NAME_IN_TEXT)) {
    if (inRead(m.index)) continue;
    while (rowEnd >= 0 && rowEnd < m.index) { row++; rowEnd = text.indexOf('\n', rowEnd + 1); }
    const line = rows ? rows[row] || '' : '';
    if (rows && (/^\s*(?:\/\/|\/\*|\*|#)/.test(line) || !(shell ? RUNS_SH : LOADS).test(line) || PRINTED.test(line))) continue;
    // The whole path written before the name: a relative one is read from this file's folder only; one with folders
    // must end the target's path; a bare name is any file of that name.
    let from = m.index;
    while (from > 0 && /[\w.@+/\\-]/.test(text[from - 1])) from--;
    const token = text.slice(from, m.index + m[0].length).replace(/\\/g, '/');
    let targets;
    if (/^\.{1,2}\//.test(token) || /(?:^|\/)\.{1,2}\//.test(token)) {
      const at = path.posix.normalize(path.posix.join(path.posix.dirname(file), token.replace(/^.*?(?=\.{1,2}\/)/, '')));
      targets = known.has(at) ? [at] : [];
    } else {
      const tail = token.replace(/^\/+/, '').toLowerCase();
      targets = (byName.get(path.posix.basename(tail)) || []).filter((t) => !tail.includes('/') || t.toLowerCase() === tail || t.toLowerCase().endsWith('/' + tail));
    }
    for (const target of targets) if (target !== file) out.push({ target, start: m.index, end: m.index + m[0].length, kind: 'name' });
  }
  return out;
}

/**
 * The tests that read `changed` (repository paths). `top`: the repository's top folder. `slow(file)`: whether to name
 * tests inside that test file (default: every file). `depth`: how many levels of callers are followed (default 1: the
 * tests that read a changed file, or a file that reads it). Returns
 *   { tests: [{ file, names: string[] | null, via: string[] }], whole: [{ file, why }] }
 * `names` null runs the whole file. `whole` lists the changed files whose readers cannot be found: run the whole command.
 */
export function testsReading({ top, changed, slow = () => true, depth = DEPTH, files: given = null, read = null }) {
  const files = given || repoFiles(top);
  const known = new Set(files);
  const textOf = read || ((f) => { try { return fs.readFileSync(path.join(top, f), 'utf8'); } catch { return ''; } });
  const byName = new Map();
  for (const f of files) { const n = path.posix.basename(f).toLowerCase(); if (!byName.has(n)) byName.set(n, []); byName.get(n).push(f); }
  const texts = new Map(), reads = new Map(), spansOf = new Map();
  const text = (f) => { if (!texts.has(f)) texts.set(f, textOf(f)); return texts.get(f); };
  const spans = (f) => { if (!spansOf.has(f)) { let s = []; try { s = JS.test(f) ? testSpans(text(f), f) : []; } catch { s = []; } spansOf.set(f, s); } return spansOf.get(f); };
  const runnable = (f) => TEST_FILE.test(f) && JS.test(f) && spans(f).length > 0;
  // Who reads each file (one pass over every reader).
  const readers = new Map();
  for (const f of files) {
    if (!READER.test(f)) continue;
    const list = readsOf(f, text(f), known, byName);
    reads.set(f, list);
    for (const r of list) { if (!readers.has(r.target)) readers.set(r.target, new Set()); readers.get(r.target).add(f); }
  }
  const whole = [];
  // Each reached file with the caller levels it took: a changed file 0, a product file that reads it 1, and so on. A
  // test folder's helper file (not a test file itself) takes no level: it is the tests' own code.
  // Each changed file is followed on its own (F3): one that reaches no test gives the whole command.
  const reached = new Map();
  const tests = new Map();   // test file → { via: Set, changedItself }
  const gone = (c) => !known.has(c) || (!given && !fs.existsSync(path.join(top, c)));
  // 2026-12-15 (owner, 1.5.0 item 39: "anything it is not sure about is rerun"): a test file that loads a path that is not
  // written out (a dynamic import or require of a variable) may read any file, so it reads every change: it always runs.
  // 2026-12-16 (Codex review PR 113, family 32, D20 D21 D23 F29): the same rule as rerun-scope.mjs affects. A test file
  // is read for sure only when every require/import in it is a written-out relative path that names exactly one file
  // here, or a built-in or a package while the repository has no alias source (aliasesIn). A require or import that is
  // not plain (a comment inside the call, a variable), a path with no file or with several, and an alias (`@/x`, or any
  // bare import beside a tsconfig paths, a workspace or a bundler alias) are not sure: the file reads every change and
  // runs whole, never narrowed to the tests of its plain imports.
  const aliases = aliasesIn(files, text);
  const unsure = (f) => {
    const { unsure: why, loads } = importsOf(text(f));
    if (why) return true;
    return loads.some((l) => (RELATIVE.test(l.spec) ? resolveSpec(l.spec, f, known).length !== 1 : !!bareDoubt(l.spec, aliases)));
  };
  const loose = files.filter((f) => TEST_FILE.test(f) && JS.test(f) && runnable(f) && unsure(f));
  const looseSet = new Set(loose);
  for (const c of [...new Set((changed || []).map(slash))]) {
    if (RUNNER_FILE.test(c)) { whole.push({ file: c, why: 'a package, lock or test runner settings file changes how every test runs' }); continue; }
    if (!TRACED.test(c)) { whole.push({ file: c, why: 'the readers of this kind of file are not traced here' }); continue; }
    if (gone(c)) { whole.push({ file: c, why: 'the file is deleted, so the files that read it can no longer be traced' }); continue; }
    const mine = new Map([[c, 0]]), queue = [c];
    let hits = 0;
    if (runnable(c)) {
      if (!tests.has(c)) tests.set(c, { via: new Set(), changedItself: true });
      tests.get(c).changedItself = true;
      tests.get(c).via.add(c);
      hits++;
    }
    while (queue.length) {
      const f = queue.shift();
      for (const r of readers.get(f) || []) {
        if (runnable(r)) {
          if (!tests.has(r)) tests.set(r, { via: new Set(), changedItself: false });
          tests.get(r).via.add(f);
          hits++;
          continue;
        }
        const level = mine.get(f) + (TEST_FILE.test(r) ? 0 : 1);
        if (level > depth || (mine.has(r) && mine.get(r) <= level)) continue;
        mine.set(r, level);
        queue.push(r);
      }
    }
    // Not a reader found for sure, so it never stands in for one: a change no other test reads still runs the whole command.
    for (const t of loose) {
      if (!tests.has(t)) tests.set(t, { via: new Set(), changedItself: false });
      tests.get(t).via.add(c);
    }
    for (const [f, level] of mine) if (!reached.has(f) || reached.get(f) > level) reached.set(f, level);
    if (!hits) whole.push({ file: c, why: 'no test reads it, straight or through a caller, so the tests it needs cannot be named' });
  }
  const out = [];
  for (const [file, t] of [...tests].sort(([a], [b]) => a.localeCompare(b))) {
    const names = t.changedItself || looseSet.has(file) || !slow(file) ? null : namedTests(file, text(file), spans(file), (reads.get(file) || []).filter((r) => reached.has(r.target)));
    out.push({ file, names, via: [...t.via].sort() });
  }
  return { tests: out, whole };
}

// The names a binding text declares: `a`, `{ a, b: c, d = 1, ...e }`, `[a, b]`, `X, { a as b }`, `* as ns`.
function boundNames(pattern) {
  const p = String(pattern).replace(/^\s*type\s+/, '').trim();
  if (/^[A-Za-z_$][\w$]*$/.test(p)) return [p];
  const out = [];
  const ns = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(p);
  if (ns) out.push(ns[1]);
  const def = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(p);
  if (def) out.push(def[1]);
  const inner = /[{[]([\s\S]*)[}\]]/.exec(p);
  if (inner) {
    for (const part of inner[1].split(',')) {
      const w = part.replace(/^\s*(?:type\s+)?\.\.\./, '').replace(/=[\s\S]*$/, '').trim();
      if (!w) continue;
      const alias = /(?:\s+as\s+|:\s*)([A-Za-z_$][\w$]*)\s*$/.exec(w);
      const name = alias ? alias[1] : /^(?:type\s+)?([A-Za-z_$][\w$]*)$/.exec(w)?.[1];
      if (name) out.push(name);
    }
  }
  return out;
}

// One line of a top-level `const|let|var <pattern> = …` that starts at the left edge: its names; else null. `code` is the
// same line with its strings and comments blanked. A second declaration on the line (`const a = 1, b = f(x)`) is not
// read: null, so its use counts for the whole file.
function topBinding(code) {
  const m = /^(?:export\s+)?(?:const|let|var)\s+([\s\S]+?)\s*=(?![=>])/.exec(code);
  if (!m) return null;
  let depth = 0;
  for (const c of code.slice(m[0].length)) {
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth <= 0) return null;
  }
  return boundNames(m[1]);
}

// The titles of the tests of a test file that reach the change (through `uses`, its reads of a reached file), or null
// for the whole file.
function namedTests(file, text, spans, uses) {
  if (!uses.length) return null;
  const rows = text.split('\n');
  const exec = executableText(text, file).split('\n');
  const picked = new Set(), names = new Set(), done = new Set();
  const skipLines = new Set();
  let whole = false;
  // A line that reaches the change: its test, the tests that call its helper, or a new top-level name.
  const reach = (line) => {
    const own = enclosingTest(spans, line);
    if (own) { if (!own.skipped) picked.add(own); return; }
    const row = rows[line - 1] || '';
    if (row && !/^\s/.test(row)) {
      const bound = topBinding(exec[line - 1] || '');
      if (bound && bound.length) { for (const n of bound) names.add(n); skipLines.add(line); return; }
    }
    let callers = [];
    try { callers = helperCallers(text, spans, line); } catch { callers = []; }
    if (callers.length) { for (const c of callers) if (!c.skipped) picked.add(c); return; }
    whole = true;
  };
  for (const u of uses) {
    const first = lineAt(text, u.start), last = lineAt(text, u.end);
    if (u.kind === 'import') {
      for (let l = first; l <= last; l++) skipLines.add(l);
      const bound = boundNames(u.clause);
      if (!bound.length) return null;   // `import './x.mjs'`: it runs when the file loads
      for (const n of bound) names.add(n);
    } else if (u.kind === 'export') return null;
    else reach(first);
    if (whole) return null;
  }
  // The uses of every bound name, until no new name is bound.
  for (let grew = true; grew && !whole;) {
    grew = false;
    for (const n of [...names]) {
      if (done.has(n)) continue;
      done.add(n);
      grew = true;
      const word = new RegExp(`(?<![\\w$])${escapeRegex(n)}(?![\\w$])`);
      for (let i = 0; i < exec.length && !whole; i++) if (!skipLines.has(i + 1) && word.test(exec[i])) reach(i + 1);
    }
  }
  if (whole) return null;
  const titles = [...picked].map((s) => s.titles[0]);
  if (!titles.length || titles.some((t) => !t || PLACEHOLDER.test(String(t)) || /[\r\n]/.test(String(t)))) return null;
  // Every test of the file is named: the whole file says the same, with nothing left out.
  const running = spans.filter((s) => !s.skipped);
  if (running.every((s) => picked.has(s))) return null;
  return [...new Set(titles)].sort();
}

// ---- The command ----

const program = (w) => slash(w).split('/').pop().toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
const NODE_NO_VALUE = new Set(['--test', '--no-warnings', '--enable-source-maps', '--experimental-test-coverage', '--experimental-vm-modules',
  '--test-force-exit', '--experimental-strip-types', '--experimental-test-module-mocks']);
const NODE_PICKS = /^--(?:test-name-pattern|test-skip-pattern|test-only|test-shard)(?:=|$)/;
const JS_NO_VALUE = new Set(['--run', '--passWithNoTests', '--globals', '--silent', '--ci', '--runInBand', '-i', '--verbose', '--no-coverage',
  '--color', '--no-color', '--forceExit', '--detectOpenHandles']);
const JS_PICKS = /^(?:-t|--testNamePattern|--testPathPattern|--listTests|--findRelatedTests|--runTestsByPath|--onlyChanged|-o|--changed|--changedSince|--lastCommit|--onlyFailures|-f|--shard|--project|--projects|--root|-r|--dir|--rootDir|--roots|--workspace|--selectProjects)(?:=|$)/;
// node --test's own file search when the command names no file (Node 22).
const NODE_DEFAULT = /(?:^|\/)(?:[^/]*[.\-_]test|test-[^/]*|test)\.[cm]?js$|(?:^|\/)test\/(?:.+\/)?[^/]+\.[cm]?js$/;

// A word of the command's own file list holds `file` (both as the command's folder sees them).
function covers(word, file) {
  const w = slash(word).replace(/\/+$/, '');
  if (!w || w === '.') return true;
  if (/[*?{}[\]]/.test(w)) {
    let re = '';
    for (let i = 0; i < w.length; i++) {
      const c = w[i];
      if (c === '*' && w[i + 1] === '*') { re += '.*'; i++; if (w[i + 1] === '/') i++; }
      else if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else if (c === '{') re += '(?:';
      else if (c === '}') re += ')';
      else if (c === ',' && re.lastIndexOf('(?:') > re.lastIndexOf(')')) re += '|';
      else re += escapeRegex(c);
    }
    try { return new RegExp('^' + re + '$').test(file); } catch { return false; }
  }
  return file === w || file.startsWith(w + '/');
}

/**
 * The side's test command `words`, narrowed to `picked` (testsReading's tests). `cwd` is the folder it runs in and
 * `top` the repository's top folder (both absolute). Returns { runs: [words, ...], narrowed, why }: one run of the whole
 * files and one of the named tests (a name pattern applies to every file of a run); the command as it is (one run,
 * narrowed false) when it cannot be narrowed for sure.
 */
export function narrowRun(words, picked, { cwd, top, whole = [] } = {}) {
  const command = (Array.isArray(words) ? words : []).map(String);
  const full = (why) => ({ runs: [command], narrowed: false, why });
  if (!command.length) return full('there is no test command');
  if (whole.length) return full(`${whole[0].file}: ${whole[0].why}`);
  const found = Array.isArray(picked) ? picked : [];
  if (!found.length) return full('no test file was found that reads the change; the whole command runs');
  if (!cwd || !top) return full('the folder the command runs in is not known');
  const rel = new Map();
  for (const t of found) {
    const r = slash(path.relative(cwd, path.join(top, t.file)));
    if (!r || r.startsWith('../') || path.isAbsolute(r)) continue;   // outside this command's folder: not its test
    if (/^-|[\x00-\x1f]/.test(r)) return full(`${t.file} is not a plain test file path`);
    rel.set(t.file, r);
  }
  const exe = program(command[0]);
  const node = /^node$/.test(exe);
  let head, kind;
  if (node && command.slice(1).includes('--test') && !/node_modules\//i.test(slash(command[1] || ''))) { kind = 'node'; head = 1; }
  else {
    let at = -1;
    if (exe === 'vitest' || exe === 'jest') { kind = exe; at = 0; }
    else if (exe === 'npx' && /^(?:vitest|jest)$/.test(command[1] || '')) { kind = command[1]; at = 1; }
    else if (node && /(?:^|\/)node_modules\/(?:vitest\/vitest\.mjs|jest(?:-cli)?\/bin\/jest(?:\.js)?)$/i.test(slash(command[1] || ''))) { kind = /vitest/i.test(command[1]) ? 'vitest' : 'jest'; at = 1; }
    if (at < 0) return full('the runner is not known (node --test, vitest or jest)');
    head = at + 1;
    if (kind === 'vitest' && command[head] === 'run') head++;
    else if (kind === 'vitest' && /^(?:watch|dev|related|bench|list|typecheck)$/.test(command[head] || '')) return full(`"vitest ${command[head]}" is not a plain run of the tests`);
  }
  const options = [], fileWords = [];
  for (let k = head; k < command.length; k++) {
    const a = command[k];
    if (!a.startsWith('-')) { fileWords.push(a); continue; }
    if (a === '--') return full('the command has a bare --');
    if ((kind === 'node' ? NODE_PICKS : JS_PICKS).test(a)) return full(`the command already picks tests (${a.split('=')[0]})`);
    if ((kind === 'node' ? NODE_NO_VALUE : JS_NO_VALUE).has(a) || (a.startsWith('--') && a.includes('='))) { options.push(a); continue; }
    return full(`the command has an option whose value cannot be told from a file (${a})`);
  }
  // A test file this command never runs (another side's, a copy kept as data) stays out: the narrowed run is always a
  // part of the command's own run. When none is left, the whole command runs.
  const held = (r) => (fileWords.length ? fileWords.some((w) => (kind === 'node' ? covers(w, r) : r.toLowerCase().includes(slash(w).toLowerCase().replace(/\/+$/, '')))) : kind !== 'node' || NODE_DEFAULT.test(r));
  const tests = found.filter((t) => rel.has(t.file) && held(rel.get(t.file)));
  if (!tests.length) return full('no test file of this command reads the change; the whole command runs');
  const lead = command.slice(0, head);
  const fileArg = (r) => (kind === 'jest' ? escapeRegex(r) : r);
  const runs = [];
  const wholeFiles = tests.filter((t) => !t.names).map((t) => fileArg(rel.get(t.file)));
  if (wholeFiles.length) runs.push([...lead, ...options, ...wholeFiles]);
  const named = tests.filter((t) => t.names);
  if (named.length) {
    const titles = [...new Set(named.flatMap((t) => t.names))];
    const pattern = '(?:' + titles.map(escapeRegex).join('|') + ')';
    const files = named.map((t) => fileArg(rel.get(t.file)));
    runs.push(kind === 'node' ? [...lead, ...options, `--test-name-pattern=${pattern}`, ...files] : [...lead, ...options, ...files, '-t', pattern]);
  }
  const count = named.reduce((n, t) => n + t.names.length, 0);
  return { runs, narrowed: true, why: `${tests.length} test file(s) read the change${named.length ? `; ${count} named test(s) in ${named.length} of them` : ''}` };
}
