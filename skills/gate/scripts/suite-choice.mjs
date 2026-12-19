// suite-choice.mjs — which tests of the full suite a change needs: the ones that cover the changed code and its callers,
// or the whole suite.
//
// 2026-12-19 (owner, 1.6.3 item 4): "run the database tests that cover the changed code and its callers; run the whole
// suite only when the change touches shared or risky files (data access, migrations, auth, shared services) or when Sanad
// cannot tell what is affected. When unsure, run the whole suite. Say in one line which choice was made and why."
//
// Which rule wins: this one over "the full suite runs once per task" (CLAUDE.md "Verify fast", loop.md, execution.md),
// where the suite runs here. "Left to CI" comes first and is unchanged. The whole suite's own receipt always counts too.
//
// The plain certain case only, read from git's own objects (never the working folder), so the same two trees always give
// the same answer. `dotnet test` with no --filter is the one command narrowed here. The tests picked are a superset: every
// test class whose file names a type declared in a changed file, a type or interface such a type is built on, or a type
// declared in a product file that names one (a direct caller); test helpers between them are followed, and a class built on
// a picked test class comes too. With a controller or route among them, every test that drives the app over HTTP comes too, and
// a test that reads the app's types by reflection always comes.
// Database tests are ordinary test classes, so they are picked with the rest. Any doubt is the whole suite.
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const slash = (p) => String(p || '').replace(/\\/g, '/');
// The same number the size check calls "many callers" (size-check.mjs callersMany).
export const MANY_CALLERS = 10;
// A filter longer than this does not pass every shell the command may run in (cmd.exe on the test machine: 8191), so a longer
// list is cut into runs of its own; more runs than this cost more than they save.
export const FILTER_MAX = 6000;
export const RUNS_MAX = 2;

const IGNORED = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i;
const RISKY = [
  [/(?:^|\/)(?:Migrations?|db\/migrate)\/|\.sql$|ModelSnapshot\.cs$/i, 'a migration'],
  [/DbContext\w*\.cs$|(?:EntityTypeConfiguration|Configuration)s?\.cs$|(?:^|\/)(?:Configurations?|Repositor(?:y|ies)|Persistence|DataAccess|Interceptors?)\/|(?:Repository|UnitOfWork|Interceptor)\.cs$/i, 'data access'],
  // An access-rule file by its name or folder (as size-check.mjs AUTH_FILE), and a name such as HomeworkAccess.cs.
  [/(?:^|\/)[^/]*(?:Auth|Permission|Policy|Tenant|Identity|Access)[^/]*\.cs$|(?:^|\/)(?:Auth|Authorization|Security|Permissions?|Access)\//i, 'access rules'],
  [/(?:^|\/)(?:Program|Startup|GlobalUsings|AssemblyInfo)\.cs$|(?:Extensions?|Middleware|Filter|ServiceCollection\w*|Module|Behaviou?r)\.cs$|(?:^|\/)(?:Shared|Common|Middleware|Extensions)\//i, 'shared code'],
];
// Text that makes a file shared or risky whatever its name.
const RISKY_TEXT = [
  [/:\s*(?:\w+\.)*\w*DbContext\b|\bIEntityTypeConfiguration\s*<|\bmodelBuilder\b|\bDbSet\s*</, 'data access'],
  [/\[(?:Authorize|AllowAnonymous)\b(?=[^\]]*\]\s*(?:\[[^\]]*\]\s*)*(?:public\s+)?(?:sealed\s+|abstract\s+)*class\s+\w*(?:Base|Attribute)\b)|\bIAuthorizationHandler\b|\bAuthorizationHandler\s*</, 'access rules'],
  [/\(\s*this\s+[\w.<>?[\],\s]+\s+\w+/, 'shared code (extension methods are called without naming their class)'],
];
const TEST_MARK = /\[\s*(?:\w+\s*\(\s*\)\s*,\s*)?(?:\w*(?:Fact|Theory)|Test|TestCase\w*|TestMethod|DataTestMethod)\s*[\](,]/;
const TEST_PLACE = /(?:^|\/)[^/]*\.?Tests?(?:\.[^/]*)?\/|(?:^|\/)tests?\//i;
const HTTP_TEST = /\b(?:WebApplicationFactory|TestServer|HttpClient|CreateClient)\b/;
// A test that reads the app's types by reflection (a layer rule, a registration check) reads every change.
const SCAN_TEST = /\bGet(?:Exported|Loadable)?Types\s*\(|\.Assembly\b/;
const ENTRY = /\[(?:ApiController|Route|Http(?:Get|Post|Put|Delete|Patch))\b|\bMap(?:Get|Post|Put|Delete|Patch|Group)\s*\(|:\s*(?:Controller|ControllerBase|Hub|PageModel)\b/;

const noComments = (text) => String(text).replace(/("(?:\\.|[^"\\\n])*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m, str) => str || ' ');
/** The C# text with its comments and strings emptied, so a word in them names nothing. */
export function plainCs(text) {
  return String(text).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|@"(?:[^"]|"")*"|\$?"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])'/g, (m) => (m.startsWith('/') ? ' ' : '""'));
}
const DECLARED = /\b(?:class|record(?:\s+(?:class|struct))?|struct|interface|enum)\s+([A-Za-z_]\w*)\s*(?:<[^>{]*>)?\s*(?:\([^)]*\))?\s*(?::\s*([^{;]+))?/g;
/** The types a C# text declares: [{ name, bases: [names in its base list] }]. */
export function declaredTypes(plain) {
  const out = [];
  for (const m of plain.matchAll(DECLARED)) {
    const bases = m[2] ? [...m[2].replace(/\bwhere\b[\s\S]*$/, '').matchAll(/[A-Za-z_]\w*/g)].map((x) => x[0]) : [];
    out.push({ name: m[1], bases });
  }
  return out;
}

const git = (top, args, input) => execFileSync('git', args, { cwd: top, encoding: 'buffer', windowsHide: true, maxBuffer: 1024 * 1024 * 1024, ...(input === undefined ? { stdio: ['ignore', 'pipe', 'ignore'] } : { input: Buffer.from(input), stdio: ['pipe', 'pipe', 'ignore'] }) });

/** Every file name of a tree, and the text of its C# files: { names, texts: Map(name → text) }. */
function readTree(top, tree) {
  const names = [], blobs = [];
  for (const row of git(top, ['ls-tree', '-r', '-z', '--full-tree', tree]).toString('utf8').split('\0')) {
    const m = /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(row);
    if (!m) continue;
    names.push(m[2]);
    if (/\.cs$/i.test(m[2])) blobs.push([m[2], m[1]]);
  }
  const texts = new Map();
  if (blobs.length) {
    const out = git(top, ['cat-file', '--batch'], blobs.map((b) => b[1]).join('\n') + '\n');
    let at = 0;
    for (const [name] of blobs) {
      const eol = out.indexOf(10, at);
      const size = Number(out.toString('latin1', at, eol).split(' ')[2]);
      if (!Number.isInteger(size)) throw new Error(`git gave no text for ${name}`);
      texts.set(name, out.toString('utf8', eol + 1, eol + 1 + size));
      at = eol + 1 + size + 1;
    }
  }
  return { names, texts };
}

const dirOf = (f) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '');
const up = (d) => { const out = []; for (let x = d; ; x = dirOf(x)) { out.push(x); if (!x) return out; } };

const whole = (why) => ({ whole: true, why, runs: [], tests: [], files: [], changed: 0 });

/**
 * What the suite `words` (a command, word by word) must run for the change between two commits or trees: { whole, why,
 * runs: [words, …], tests: [class names], files: [their files], changed }. whole: the whole command. Not whole: `runs` hold the narrowed
 * command; an empty `runs` says every changed file is prose or a page file no test of this suite names.
 */
export function chooseSuite(ask) {
  // Pure over two fixed trees and one command, so one process asks git once for it.
  const key = JSON.stringify([ask.top, ask.from, ask.to, ask.words]);
  const fixed = [ask.from, ask.to].every((x) => /^[0-9a-f]{40,64}$/.test(String(x)));
  if (fixed && KNOWN.has(key)) return KNOWN.get(key);
  const answer = choose(ask);
  if (fixed) KNOWN.set(key, answer);
  return answer;
}
const KNOWN = new Map();
function choose({ top, from, to, words }) {
  const command = (Array.isArray(words) ? words : []).map(String);
  if (!/^dotnet(?:\.exe)?$/i.test(path.posix.basename(slash(command[0]))) || command[1] !== 'test') return whole('the command is not a plain "dotnet test", so Sanad cannot tell which tests the change affects');
  if (command.some((w) => /^(?:--filter|--test-adapter-path|-s|--settings|--|--list-tests|-t)(?:$|[=:])/.test(w))) return whole('the suite command already picks its tests');
  let changed, tree;
  try {
    changed = git(top, ['diff', '--name-status', '--no-renames', '-z', from, to, '--']).toString('utf8').split('\0').filter(Boolean);
    tree = readTree(top, to);
  } catch { return whole('git could not read the change'); }
  const files = [];
  for (let i = 0; i + 1 < changed.length; i += 2) files.push({ status: changed[i][0], name: changed[i + 1] });
  const all = new Set(tree.names);
  const projects = tree.names.filter((n) => /\.(?:csproj|sln|slnx|props|targets)$/i.test(n)).map(dirOf), packages = new Set(tree.names.filter((n) => /(?:^|\/)package\.json$/.test(n)).map(dirOf));
  const projectDirs = new Set(projects);
  const plain = new Map();
  const textOf = (n) => { if (!plain.has(n)) plain.set(n, plainCs(tree.texts.get(n) || '')); return plain.get(n); };
  const kept = [];
  for (const f of files) {
    if (IGNORED.test(f.name)) continue;
    if (!/\.cs$/i.test(f.name)) {
      // A page file: inside a folder with its own package.json and no .NET project at or above it, and no C# test names it.
      const above = up(dirOf(f.name));
      const page = above.some((d) => packages.has(d)) && !above.slice(0, above.findIndex((d) => packages.has(d)) + 1).some((d) => projectDirs.has(d));
      const base = path.posix.basename(f.name);
      if (page && ![...tree.texts].some(([n, t]) => TEST_PLACE.test(n) && noComments(t).includes(base))) continue;
      return whole(`${f.name} changed, and Sanad cannot tell which tests read it`);
    }
    if (f.status === 'D' || !all.has(f.name)) return whole(`${f.name} was removed, so its callers can no longer be traced`);
    kept.push(f.name);
  }
  if (!kept.length) return { whole: false, why: 'every changed file is prose or a page file that no test of this suite reads', runs: [], tests: [], files: [], changed: 0 };
  const isTest = (n) => TEST_MARK.test(textOf(n)), inTests = (n) => isTest(n) || TEST_PLACE.test(n);
  for (const n of kept) {
    if (inTests(n)) continue;
    const named = RISKY.find(([re]) => re.test(n));
    if (named) return whole(`${n} is ${named[1]}`);
    const said = RISKY_TEXT.find(([re]) => re.test(textOf(n)));
    if (said) return whole(`${n} holds ${said[1]}`);
  }
  // Every file's declared types and every word it uses, once.
  const types = new Map(), uses = new Map(), declared = new Map();
  for (const n of tree.texts.keys()) {
    const t = declaredTypes(textOf(n));
    types.set(n, t);
    for (const x of t) declared.set(x.name, [...(declared.get(x.name) || []), n]);
    // The words of the strings count too: $"{Helper.Name(x)}" uses Helper. A word too many only picks a test too many.
    uses.set(n, new Set(noComments(tree.texts.get(n)).match(/[A-Za-z_]\w*/g) || []));
  }
  const namesOf = (n, bases) => types.get(n).flatMap((t) => [t.name, ...(bases ? t.bases.filter((b) => declared.has(b)) : [])]);
  const wanted = new Set();
  for (const n of kept) {
    const own = namesOf(n, !inTests(n));
    if (!own.length && !inTests(n)) return whole(`${n} declares no type Sanad can read, so its callers cannot be traced`);
    for (const x of own) wanted.add(x);
  }
  const hit = (n, set) => { const u = uses.get(n); for (const x of set) if (u.has(x)) return true; return false; };
  const product = [...tree.texts.keys()].filter((n) => !inTests(n)), tests = [...tree.texts.keys()].filter(inTests);
  const seeds = new Set([...wanted].filter((x) => kept.some((n) => !inTests(n) && namesOf(n, true).includes(x))));
  const callers = product.filter((n) => !kept.includes(n) && hit(n, seeds));
  if (callers.length > MANY_CALLERS) return whole(`${callers.length} other files use the changed code, so it is shared`);
  for (const n of callers) for (const x of namesOf(n, true)) wanted.add(x);
  const http = [...kept.filter((n) => !inTests(n)), ...callers].some((n) => ENTRY.test(textOf(n)));
  // The test files that name one of them; a helper on the way is followed, until nothing new is reached.
  const picked = new Set(kept.filter(inTests));
  for (let grew = true; grew;) {
    grew = false;
    for (const n of tests) {
      if (picked.has(n) || !(hit(n, wanted) || (http && HTTP_TEST.test(textOf(n))) || SCAN_TEST.test(textOf(n)))) continue;
      picked.add(n);
      for (const x of types.get(n)) wanted.add(x.name);
      grew = true;
    }
  }
  const classes = [...new Set([...picked].flatMap((n) => types.get(n).filter((t) => isTest(n) || t.bases.some((b) => wanted.has(b))).map((t) => t.name)))].sort();
  if (!classes.length || ![...picked].some(isTest)) return whole('no test was found that covers the changed code');
  const filters = [];
  for (const c of classes.map((x) => `FullyQualifiedName~${x}`)) {
    const last = filters[filters.length - 1];
    if (last && last.length + 1 + c.length <= FILTER_MAX) filters[filters.length - 1] = `${last}|${c}`; else filters.push(c);
  }
  if (filters.length > RUNS_MAX) return whole(`${classes.length} test classes cover the change, so most of the suite runs anyway`);
  return { whole: false, why: `${classes.length} test class(es) cover the changed code and its callers`, runs: filters.map((x) => [...command, '--filter', x]), tests: classes, files: [...picked].sort(), changed: kept.length };
}

/** The one line that says which choice was made and why. */
export function choiceLine(c) {
  if (!c) return '';
  if (c.whole) return `TESTS CHOSEN: the whole suite — ${c.why}`;
  if (!c.runs.length) return `TESTS CHOSEN: none of this suite — ${c.why}`;
  return `TESTS CHOSEN: only the tests that cover the change — ${c.why}; no shared or risky file changed`;
}

/**
 * Whether the suite is covered on tree `to`, and what is still due: { done, receipts, choice, due: [words, …], line }.
 * Covered by: a passing receipt of the whole suite there; or of every run chosen for the whole change (base → to); or,
 * after a later fix (item 2: "If a fix comes after that, only the affected parts rerun"), one of those two on an earlier
 * tree, with every run chosen for the change since that tree passing on `to`.
 * `passed(words, tree)` gives the passing receipt of exactly that command on that tree, or null; `trees` the earlier
 * trees with receipts, newest first; `narrow` a chooser for other runners (a Node suite with a load record).
 */
export function suiteCover({ top, base, to, words, trees = [], passed, narrow = null }) {
  const pick = (from, at, later) => {
    const c = chooseSuite({ top, from, to: at, words });
    if (!c.whole || !later || !narrow || /^dotnet/i.test(path.posix.basename(slash(words[0])))) return c;
    return narrow(from) || c;
  };
  const all = (c, at) => { const got = c.whole ? [passed(words, at)] : c.runs.map((w) => passed(w, at)); return got.every(Boolean) ? got : null; };
  const full = passed(words, to);
  if (full) return { done: true, receipts: [full], choice: null, due: [], line: '' };
  const first = pick(base, to, false);
  const own = first.whole ? null : all(first, to);
  if (own) return { done: true, receipts: own, choice: first, due: [], line: choiceLine(first) };
  for (const t of trees.filter((x) => x && x !== to).slice(0, 5)) {
    let before = null;
    try { git(top, ['cat-file', '-e', `${t}^{tree}`]); before = passed(words, t) ? [passed(words, t)] : null; } catch { continue; }
    if (!before) { const was = pick(base, t, false); before = was.whole ? null : all(was, t); }
    if (!before) continue;
    const since = pick(t, to, true);
    if (since.whole) continue;
    const got = all(since, to);
    const line = `${choiceLine(since)} (since the run that passed on ${t.slice(0, 10)})`;
    return got ? { done: true, receipts: [...got, ...before], choice: since, due: [], line } : { done: false, receipts: [], choice: since, due: since.runs, line };
  }
  return { done: false, receipts: [], choice: first, due: first.whole ? [words] : first.runs, line: choiceLine(first) };
}
