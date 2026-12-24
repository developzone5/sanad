#!/usr/bin/env node
// places.mjs — every place that uses what a change touches, found by search, each with an outcome.
//
// 2026-11-12: Sanad's rule 1 ("before code, list every place that uses the rule or data you change, by
// search") was text, and it was skipped. A date rule was fixed on the "schedule" path and missed on the
// "publish now" path; a teammate found it. The list is now made by this script, and pre-review.mjs and
// review-brief.mjs refuse to go on while a place on it has no outcome.
//
//   node places.mjs --repo <path> --names <n1,n2,...> --out <places.md>
//       Searches the repository for whole-word uses of each name (a function, a rule or helper name, a
//       constant, an error code, a text key, a field) in tracked and untracked, not ignored, text files.
//       One PLACE per (name, product file, function): `P<n> · <name> · <file> · <function> · lines 12, 40 →
//       <outcome>`. In C#, JS and TS files the function is the one each hit sits in (or defines), named as
//       size-check.mjs names it; a hit outside any function, and every hit in another kind of file (locale
//       data, JSON, Markdown, CSS, SQL), belongs to the file's own place, `(file)`. Test files are listed
//       apart under each name, with no outcome. Run again on an existing list: every place keeps its number
//       and outcome, a place found now gets the next number and `(new)`, a place no longer found gets
//       `(gone)`, and line numbers are refreshed. The names add to the stored ones.
//       2026-11-12: one place per FILE let one outcome close all four calls of a rule in one service file,
//       the same shape as the original miss (the schedule path and the publish-now path of one file). A line
//       in the older shape (no function part) reads as its file's `(file)` place.
//       2026-11-17 (audit, "distinct methods collapse into a single place"): one place per function NAME let
//       one outcome close Schedule.Apply() and PublishNow.Apply() of one file, and two overloads. A place is
//       one DECLARATION now. A name its file declares once reads as before. Declared more than once, each
//       declaration is `<scope>.<function>` (the scope: the function it sits in or, outside any function, its
//       type), with its parameter list after it when another declaration has the same scope (overloads):
//       `Rules.Apply(int id)`; `(line N)` follows only when two have the same parameter list too. A line
//       label is never followed to another line: a place with one is kept only while nothing moved. A place of an older list keeps its number and outcome while it
//       is still exactly one declaration; when it was two, it is `(gone)` with its outcome left on its line,
//       both declarations are new and open, and each OPEN line says so.
//   node places.mjs --repo <path> --names <...> --data <owner.field,...> --out <places.md>
//       2026-11-25: besides the names, the data the change touches (a field or property, as `user.roles`; a text key's
//       last two parts, as `enums.roles`): every function that shows or writes it is a place (searchData, below); the
//       other reads are one folded `read only` line that names every file. Stored as `data:<owner>.<field>` in Names.
//   node places.mjs --refresh <places.md> [--repo <path>]
//       The stored search again, in the stored repo (or in --repo: a task's worktree of it), as above.
//   node places.mjs --check <places.md> [--check-lines <check.md>]
//       Every place that is not gone needs `C<n>` (a check line covers it; with --check-lines, n is one of
//       its lines, numbered as review-brief.mjs numbers them) or `none: <reason>` (at least 12 characters:
//       why the place needs no change and no test). Prints `OPEN: P3 · <name> · <file> · <function>` per open place and
//       `PLACES: <k> place(s), <m> open`. --refresh and --check may be given together: refresh, then check.
//   node places.mjs --close <places.md> --set "<which>=<outcome>" [--set ...]
//       Writes one outcome on many places at once (2026-11-13: 14 places in other components took a hand-made
//       script). <which>: `P3,P7` (those places; an outcome already written is replaced), `file:<path>` (every
//       place in that file; `*` matches within a folder, `**` across folders) or `name:<name>` (every place of
//       that name); file: and name: fill only places with no outcome yet. <outcome> is `C<n>[, C<m>]` or
//       `none: <reason>`, checked as --check checks it. Prints how many places each --set closed; a --set that
//       matches no place is a usage error (a typo would otherwise close nothing without a word).
// 2026-11-18 (audit of the release): a name used in more than 40 product files is no longer refused: it keeps one
// place per declaration, as for any name (a second audit pass, same day: not one per file), and `WIDE: <name> is used in <n> files …` is printed. An attribute line (C#) belongs to
// the method under it; a member of an object literal (JS, TS) and a C# property are declarations of their own
// (`api.create`, `CreateDto.DueDate`). A (gone) place with no outcome stays open while no live place of its name is
// left (`OPEN: P<n> … — no longer found: …`); `--close` writes it by number (`--set P1=none: <reason>`). A label with
// no scope pairs with a row only while the file declares the name once (a list written before 2026-11-17 excepted).
// 2026-11-19 (release 19b, measured: 439 rows for TryParse, Failed and UpdateAsync, 377 closed as none; and a new
// call inside a closed function kept its old "none: no test needed"):
//   - `Uses:` in the header holds a short hash of each place's use lines (their text only: no line numbers, spaces
//     left out). On a refresh a place whose use lines changed and that had an outcome is open again: `(changed)`,
//     with `→ was: <old outcome>`. Code that only moved, or was only re-spaced, keeps its outcome.
//   - A name written `Type.Member`, when the repository declares that type, is searched by the member word. A hit
//     stays a place only when its file names the type, a type derived from it or its interface. Every other hit is
//     folded: one line `F<n> · Type.Member · other type · 377 use(s) in 212 file(s) · e.g. a.cs, b.cs, c.cs`, and
//     all of them in `<list>.folded.md` beside the list. The tool closes an F line itself and counts it apart:
//     `PLACES: 17 place(s), 0 open, 377 folded`. A bare name keeps the whole word search (text keys, error codes).
//     `--refresh <list> --unfold F1` lists the folded uses again as open places, and so does a type that is no
//     longer declared (renamed): nothing folded is ever dropped unseen.
//   - `--add-changed --base <ref>` (with --out or --refresh): every changed function that has callers, as
//     size-check.mjs counts them, joins the names (a C# method as Type.Member) and gives open places. The tool
//     never writes an outcome.
//   - `--set "fn:<function>=<outcome>"` fills every open place of one function.
// 2026-12-08 (owner, last fix part 2, C1): a name of --names in more than TOO_WIDE_FILES product files stops the run at
// once (`TOO WIDE: …`, exit 2, no list written); `--wide "<why>"` lists it anyway and keeps the why on a `Wide:` line.
// Exit 0: written, or no open place. 1: an open place. 2: usage error, a missing file, a name with no hit at all, or a
// name too wide.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { TEST_FILE, checkRowsOf } from './check-ticket-lines.mjs';
import { enclosingFunction, codeOnly } from './size-check.mjs';
// Read by name at call time: derivedTypeNames and the allCallers rows come with the same release (size-check as
// data), and this file must still load beside an older size-check.mjs.
import * as sizeCheck from './size-check.mjs';
import { isMain } from './is-main.mjs';
import { workTreeId, keyOf, readKept, keepIfSame } from './kept.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `places.mjs — every place that uses what a change touches, found by search, each with an outcome.
Usage: node places.mjs --repo <path> --names <n1,n2,...> [--data <owner.field,...>] --out <places.md> [--add-changed --base <ref>] [--wide "<why>"]
       node places.mjs --refresh <places.md> [--repo <path>] [--unfold F<n>]
       node places.mjs --check <places.md> [--check-lines <check.md>]
       node places.mjs --close <places.md> --set "<which>=<outcome>" [--set ...]
  <which>: P3,P7 | file:<path> | name:<name> | fn:<function>. <outcome>: C<n>[, C<m>] or none: <reason>.
Exit 0: written, or no open place. 1: an open place. 2: usage error, a missing file, a name with no hit, or a name too wide.
Example: node {script} --repo /work/shop --names cartTotal,applyDiscount --out /work/notes/shop-142/places.md`);

// More product files than this and nobody can judge each one (2026-11-12): name the rule, not the word.
export const MAX_FILES = 40;
// 2026-12-08 (owner, last fix part 2, C1; test 11 problem 1): `UserRole` hit 150 files and gave 162 extra places to
// close by name. A name the author writes that hits more product files than this stops the search at once, before any
// listing: TOO WIDE, with a narrower kind of term to give. Above MAX_FILES, not at it: a changed function with 41
// caller files has no narrower name (2026-11-18, finding 9), so 41 to 100 files still list with a WIDE line.
// `--wide "<why>"` lists it anyway and keeps the why in the list.
export const TOO_WIDE_FILES = 100;
const MIN_REASON = 12;
const SHOWN_LINES = 12;
// The files whose functions can be named (size-check.mjs reads C-style code); any other file is one place.
const NAMED_FUNCTIONS = /\.(?:cs|[cm]?[jt]sx?)$/i;
export const FILE_PART = '(file)';

class UsageError extends Error {}
const usage = (message) => new UsageError(message);

function toplevel(dir) {
  try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return ''; }
}

// One folder can have two names (a junction, or Windows' short RUNNER~1 spelling of CI's temp folder),
// so files are compared by their real path (2026-11-13: the same trap broke Sanad's CI in PR #43).
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const same = (a, b) => real(a).toLowerCase() === real(b).toLowerCase();

// One name's whole-word uses: product files with their line numbers, and test files. `skip` is a file the
// search never counts (the list itself, when it sits inside the repository).
export function searchName(repo, name, { skip = '' } = {}) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', 'grep', '-n', '-w', '-I', '-F', '--untracked', '-z', '-e', name],
    { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw usage(`git grep failed in ${repo}: ${r.error.message}`);
  // git grep exits 1 when nothing matches; 2 or more is a real error.
  if (r.status !== 0 && r.status !== 1) throw usage(`git grep failed in ${repo}: ${String(r.stderr).trim() || 'exit ' + r.status}`);
  const product = new Map(), tests = new Set();
  // `skip`: one file or several (the list and its folded file).
  const skips = [].concat(skip).filter(Boolean), skipped = new Map();
  const isSkipped = (file) => { if (!skipped.has(file)) skipped.set(file, skips.some(s => same(path.join(repo, file), s))); return skipped.get(file); };
  for (const row of String(r.stdout).split('\n')) {
    const a = row.indexOf('\0'), b = a < 0 ? -1 : row.indexOf('\0', a + 1);
    if (b < 0) continue;
    const file = row.slice(0, a), line = Number(row.slice(a + 1, b));
    if (skips.length && isSkipped(file)) continue;
    if (TEST_FILE.test(file)) { tests.add(file); continue; }
    if (!product.has(file)) product.set(file, []);
    product.get(file).push(line);
  }
  return { product, tests: [...tests].sort() };
}

// 2026-12-08 (owner, last fix part 2, C1): the author's names that are too wide, counted cheaply (one `git grep -l` per
// name, product files only, as MAX_FILES counts them), before any listing work: [{ name, files, example }]. Only a bare
// name is counted: a Type.Member name folds other types and a data name folds plain reads, so each is already the
// narrow form. `example`: the Type.Member use most often found in the hits (e.g. `UserRole.Admin`), or ''.
export function tooWideNames(repo, names, { skip = [], limit = TOO_WIDE_FILES } = {}) {
  const top = toplevel(repo);
  if (!top) throw usage('not inside a git repository: ' + repo);
  const skips = [].concat(skip).filter(Boolean);
  const out = [];
  for (const name of names.map((s) => s.trim()).filter(Boolean)) {
    if (DATA.test(name) || TYPE_MEMBER.test(name)) continue;
    const r = spawnSync('git', ['-c', 'core.quotepath=off', 'grep', '-l', '-w', '-I', '-F', '--untracked', '-z', '-e', name],
      { cwd: top, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (r.error || (r.status !== 0 && r.status !== 1)) throw usage(`git grep failed in ${top}: ${r.error ? r.error.message : String(r.stderr).trim() || 'exit ' + r.status}`);
    const files = String(r.stdout).split('\0').filter(Boolean).filter((f) => !TEST_FILE.test(f) && !skips.some((s) => same(path.join(top, f), s)));
    if (files.length <= limit) continue;
    let example = '';
    if (/^[A-Za-z_]\w*$/.test(name)) {
      const m = spawnSync('git', ['grep', '-h', '-o', '-w', '-I', '-E', '--untracked', '-e', `${name}\\.[A-Za-z_][A-Za-z0-9_]*`],
        { cwd: top, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
      const counts = new Map();
      for (const w of String(m.stdout || '').split(/\r?\n/).filter(Boolean)) counts.set(w, (counts.get(w) || 0) + 1);
      example = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([w]) => w)[0] || '';
    }
    out.push({ name, files: files.length, example });
  }
  return out;
}
export const tooWideLine = (w) => `TOO WIDE: ${w.name} is in ${w.files} files — give a narrower term: the function, field or key the change touches (e.g. ${w.example || 'none found in the hits'})`;

// 2026-11-25 (owner, test 4): the list missed the Settings badges and the view-as strip, which showed the same role value
// by another path than the function names searched. A data name, `data:<owner>.<field>` (from --data user.roles), lists
// the places that read the value: `<owner>.<field>` on any receiver whose name ends in the owner word (`user`,
// `currentUser`, `state.user?.`, the owner's first letter in either case), outside test files. A read is an open place
// only when its function shows or writes the value: the read is on a JSX line (`{…}` or a `<tag`) or inside t(…); it is
// written (`= …`); or it is kept in a name that the function shows (`{name`, `${name`). A value passed into a call counts
// when the function shows what the call gives back (`const a = f(user.roles)` … `{a`). Every other read (a yes/no check
// such as `.includes(`, a value kept and never shown) is folded: one `read only` line with every file named, all in the
// folded file, `--unfold F<n>` lists them as open places. The whole-word search of --names is unchanged.
export const DATA = /^data:([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/;
// Whether the end of `prefix` (the start of one line) is inside a quoted text: '…', "…" or `…`, but not inside a `${…}` hole
// of a template, which is code. One line only: a text that opened on a line above is not seen.
function insideText(prefix) {
  let quote = null;
  const holes = [];
  for (let i = 0; i < prefix.length; i++) {
    const c = prefix[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (quote === '`' && c === '$' && prefix[i + 1] === '{') { holes.push(0); quote = null; i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (holes.length && c === '{') { holes[holes.length - 1]++; continue; }
    if (holes.length && c === '}') { if (holes[holes.length - 1]) holes[holes.length - 1]--; else { holes.pop(); quote = '`'; } continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
  }
  return quote !== null;
}
// A yes/no check of the value. Review (2026-11-25): `.length` is no check, since `{user.roles.length}` shows a count.
const CHECK_CALL = /^\s*(?:\?\.|\.)\s*(?:includes|some|every|indexOf)\b/;
export function searchData(repo, name, { skip = '' } = {}) {
  const [, owner, field] = DATA.exec(name);
  // Either case of the first letter, for the owner word and for the field (review 2026-11-25: a C# `user.Roles`).
  const cased = (w) => `[${w[0].toLowerCase()}${w[0].toUpperCase()}]${escapeRe(w.slice(1))}`;
  const ownerRe = `[\\w$]*${cased(owner)}`, fieldRe = cased(field);
  // A plain extended pattern for git (no Perl patterns on every git build): every line that holds the owner word and the
  // field word; the exact read, destructuring or write is told below.
  const ere = (w) => `[${w[0].toLowerCase()}${w[0].toUpperCase()}]${w.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;
  const r = spawnSync('git', ['-c', 'core.quotepath=off', 'grep', '-n', '-I', '-E', '--untracked', '-z', '-e', ere(owner), '--and', '-e', ere(field)],
    { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw usage(`git grep failed in ${repo}: ${r.error.message}`);
  if (r.status !== 0 && r.status !== 1) throw usage(`git grep failed in ${repo}: ${String(r.stderr).trim() || 'exit ' + r.status}`);
  const skips = [].concat(skip).filter(Boolean);
  const product = new Map(), tests = new Set(), folded = new Map();
  // A read: `user.roles`, `user?.roles`, `user['roles']`, `user?.['roles']` (review 2026-11-25: the bracket form was missed).
  const read = new RegExp(`${ownerRe}(?:[?!]?\\s*\\.\\s*${fieldRe}(?![\\w$])|\\s*(?:\\?\\.)?\\s*\\[\\s*(['"\`])${fieldRe}\\1\\s*\\])`, 'g');
  // Destructuring from the owner (`const { roles } = user`, `{ roles: r } = currentUser`): the name it keeps.
  const unpack = new RegExp(`\\{([^{}]*)\\}\\s*=\\s*(?:await\\s+)?[\\w$.?]*${ownerRe}(?![\\w$])`);
  // A write inside an object built from the owner (`{ ...user, roles: next }`).
  const spread = new RegExp(`\\.\\.\\.\\s*[\\w$.?]*${ownerRe}(?![\\w$])[^}]*(?<![\\w$])${fieldRe}\\s*:`);
  const texts = new Map();
  const linesOf = (file) => { if (!texts.has(file)) { let t = null; try { t = fs.readFileSync(path.join(repo, file), 'utf8').split(/\r?\n/); } catch { /* gone */ } texts.set(file, t); } return texts.get(file); };
  for (const row of String(r.stdout).split('\n')) {
    const a = row.indexOf('\0'), b = a < 0 ? -1 : row.indexOf('\0', a + 1);
    if (b < 0) continue;
    const file = row.slice(0, a), line = Number(row.slice(a + 1, b)), text = row.slice(b + 1);
    if (skips.some(s => same(path.join(repo, file), s))) continue;
    if (TEST_FILE.test(file)) { tests.add(file); continue; }
    const code = codeOnly(text);
    const add = (map) => { if (!map.has(file)) map.set(file, []); if (!map.get(file).includes(line)) map.get(file).push(line); };
    // The line as written, with its comment taken off (a comment line, a `// …` tail): a match there is no read.
    const live = text.replace(/\r$/, '').replace(/^\s*(?:\/\/|\/\*|\*).*$/, '').replace(/(?:^|\s)\/\/\s.*$/, '');
    const reads = [...live.matchAll(read)];
    const lines = linesOf(file);
    const bodyOf = () => { const span = lines && typeof sizeCheck.functionSpan === 'function' ? sizeCheck.functionSpan(lines, line - 1) : null; return lines ? (span ? lines.slice(span.start, span.end + 1) : lines).join('\n') : ''; };
    // Shown: a kept name inside the braces of a JSX line (also passed into a call there: `{renderBadge(roles)}`, review
    // 2026-11-25), or inside a `${…}` hole.
    const shows = (keptName) => {
      const word = `(?<![\\w$.])${escapeRe(keptName)}(?![\\w$])`, body = bodyOf();
      return body.split('\n').some((l) => /^\s*[{)]|<[A-Za-z/]/.test(l) && new RegExp(`\\{[^{}]*${word}`).test(l)) || new RegExp(`\\$\\{[^}]*${word}`).test(body);
    };
    if (!reads.length) {
      if (spread.test(codeOnly(live))) { add(product); continue; }
      const u = unpack.exec(codeOnly(live));
      const entry = u && u[1].split(',').map((s) => s.trim()).find((s) => new RegExp(`^${fieldRe}(?![\\w$])`).test(s));
      if (!entry) continue;
      const alias = /:\s*([A-Za-z_$][\w$]*)/.exec(entry);
      add(shows(alias ? alias[1] : entry.split(/[\s=]/)[0]) ? product : folded);
      continue;
    }
    // A match inside a quoted text (not inside a `${…}` hole): a text key (`t(\`users.enums.roles.${r}\`)`), read to be shown.
    if (reads.some(m => insideText(live.slice(0, m.index)))) { add(product); continue; }
    const tail = (m) => live.slice(m.index + m[0].length);
    if (reads.some(m => /^\s*=(?!=)/.test(tail(m)))) { add(product); continue; }
    if (reads.every(m => CHECK_CALL.test(tail(m).replace(/^\s*\?\.\s*\[[^\]]*\]/, '')))) { add(folded); continue; }
    if (/^\s*\{|<[A-Za-z]/.test(text) || /\bt\(/.test(code)) { add(product); continue; }
    const kept = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(code);
    // A value kept in a name: open when the function shows that name. A value passed on (returned, a call's argument, an
    // array's item: `displayList(user.roles.map(…))`, review 2026-11-25) can be shown by what gets it: open.
    add(!kept || shows(kept[1]) ? product : folded);
  }
  return { product, tests: [...tests].sort(), folded };
}

// 2026-11-17 (audit, "distinct methods collapse into a single place"): hits were grouped by the bare name
// size-check.mjs gives, so Schedule.Apply() and PublishNow.Apply() of one file, and two overloads, were ONE
// place and one outcome closed two entry paths. A place is one declaration: the line it starts on and the type
// or function it sits in. size-check.mjs returns the name only, so the line and the scope are found here.

// What each line of a file defines ('' = nothing), as size-check.mjs reads it: a line alone has no function
// to sit in, so the name that comes back for it is the one it defines. Read once per file text.
const definedBy = new WeakMap();
function definedNames(lines) {
  if (!definedBy.has(lines)) definedBy.set(lines, lines.map(l => enclosingFunction([l], 0)));
  return definedBy.get(lines);
}

// The declaration a hit line (0-based) belongs to: `{ bare, at }`, at = the line it starts on; null outside any
// function. It is the nearest line, the hit's own or one above, that defines the name size-check.mjs gives the
// hit and, read as the top of the file, still holds the hit: a same-named function that ended before the hit
// is passed over. A name with no such line is no declaration found: the hit is the file's own.
function declarationOf(lines, hit) {
  const bare = enclosingFunction(lines, hit);
  if (!bare) return null;
  const defs = definedNames(lines);
  for (let i = hit; i >= 0; i--) {
    if (defs[i] === bare && (i === hit || enclosingFunction(lines.slice(i), hit - i) === bare)) return { bare, at: i };
  }
  return null;
}

// `class X`, `record X`, `struct X` or `interface X`, with the C# or TS words that may stand before it.
const TYPE_LINE = /^\s*(?:(?:export|default|declare|public|private|protected|internal|static|sealed|abstract|partial|readonly|ref|unsafe|file|new)\s+)*(?:class|record(?:\s+(?:class|struct))?|struct|interface)\s+(?!extends\b)([A-Za-z_$][\w$]*)/;
const braces = (line) => { let n = 0; for (const c of codeOnly(line)) { if (c === '{') n++; else if (c === '}') n--; } return n; };

// The type whose body holds line `at` (0-based): the nearest type line above whose `{` (on that line, or below
// it after a base list) is still open there; '' when there is none.
function containingType(lines, at) {
  // open[i]: braces opened from line i down to the declaration, less those closed; a brace opened on line j
  // still holds the declaration when open[j] is above every open[k] below it.
  const open = [], maxBelow = [];
  let sum = 0, best = 0;
  for (let i = at - 1; i >= 0; i--) {
    maxBelow[i] = best; sum += braces(lines[i]); open[i] = sum; best = Math.max(best, sum);
    const type = TYPE_LINE.exec(lines[i]);
    if (!type) continue;
    let j = i;
    while (j < at - 1 && j < i + 12 && !/[{;]/.test(codeOnly(lines[j]))) j++;
    if (codeOnly(lines[j]).includes('{') && open[j] > maxBelow[j]) return type[1];
  }
  return '';
}

// The scope of the declaration on line `at`: the function it sits in (a local function, a handler inside a
// component) or, outside any function, its type; '' at the top level. The function is read with a plain
// statement put where the declaration is, since the line itself names only what it defines. Read once per
// declaration.
const scopes = new WeakMap();
function scopeOf(lines, at) {
  if (!scopes.has(lines)) scopes.set(lines, new Map());
  const known = scopes.get(lines);
  if (!known.has(at)) known.set(at, enclosingFunction([...lines.slice(0, at), /^\s*/.exec(lines[at])[0] + ';', ...lines.slice(at)], at) || containingType(lines, at));
  return known.get(at);
}

// 2026-11-17 (audit): overloads were told apart by the line they start on, and a line moves with every edit
// above it, so an outcome followed a line onto another overload (a new overload took over the outcome written
// for its neighbour). An overload is told apart by its parameter list now, which does not move.
// The parameter list of the declaration that starts on line `at` (0-based), on one line, as the code reads it:
// the text between the first `(` after the name and its `)`. null when it cannot be read.
function signatureOf(lines, at, bare) {
  let text = '';
  for (let i = at; i < lines.length && i < at + 12; i++) text += ' ' + codeOnly(lines[i]);
  const name = new RegExp(`(?<![\\w$])${bare.replace(/[$]/g, '\\$&')}(?![\\w$])`).exec(text);
  if (!name) return null;
  const from = name.index + bare.length;
  const open = text.indexOf('(', from);
  if (open < 0 || /[{;]/.test(text.slice(from, open))) return null;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i).replace(/[·→]/g, '-').replace(/\s+/g, ' ').trim();
  }
  return null;
}

// 2026-11-18 (audit, "one (file) place covers several entry points"): a hit on a C# attribute line
// (`[Authorize(Policy = …)]` above Create, PublishNow and Delete), on a member of an exported API object
// (`export const api = { create: (…) => …, schedule: … }`) or on a C# property was "outside any function", so
// every such hit of a file was one `(file)` place and one outcome closed them all, as on 2026-11-12. An
// attribute line now belongs to the method under it; an object member and a C# property are declarations of
// their own (`api.create`, `CreateDto.DueDate`). Only a hit that is truly top level stays `(file)`.
const SKIP_WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'await', 'new', 'typeof', 'delete', 'void', 'throw', 'else', 'do', 'try', 'super', 'import', 'export', 'case', 'with', 'yield', 'var', 'let', 'const', 'using', 'lock']);
// `name: (…`, `name: async (…`, `name: function`, `name: x =>`, and a method `name(…`, with `async`, `get`, `set`.
const JS_MEMBER = /^\s*(?:async\s+)?(?:(?:get|set)\s+)?([A-Za-z_$][\w$]*)\s*(?::\s*(?:async\s*)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)|\()/;
// A C# property: `public DateTime? DueDate { get; set; }`, `public bool IsLate => …`.
const CS_PROPERTY = /^\s*(?:(?:public|private|protected|internal|static|required|virtual|override|abstract|new|readonly|sealed|unsafe)\s+)*[A-Za-z_][\w.]*(?:<[^>]*>)?(?:\[\])*\??\s+([A-Za-z_]\w*)\s*(?:\{\s*(?:get|set|init|private|protected|internal)\b|=>)/;
const CS_FILE = /\.cs$/i;

// The unmatched `{` above line i (0-based): the text before it, or null. Read up to 400 lines up.
function openerAbove(lines, i) {
  let need = 0;
  for (let k = i - 1; k >= 0 && k >= i - 400; k--) {
    const code = codeOnly(lines[k]);
    for (let c = code.length - 1; c >= 0; c--) {
      if (code[c] === '}') need++;
      else if (code[c] === '{') {
        if (need) { need--; continue; }
        const before = code.slice(0, c).trimEnd();
        return before || (k > 0 ? codeOnly(lines[k - 1]).trimEnd() : '');
      }
    }
  }
  return null;
}

// The member declared on line i (0-based), as `{ bare, owner }`, or null. JS and TS: a function-valued member
// of an object literal (the `{` around it opens after `=`, `:`, `(`, `,`, `[`, `return` or `default`, never
// after `)`, `=>` or a word: that is a function or a type body); owner = the name the literal is given.
// C#: a property of a type; owner = the type.
// 2026-11-18 (repair round): a C# method with no access modifier (`void Apply(H h)`) or an explicit interface method
// (`void IRule.Apply(H h)`), a TS class field with an arrow function (`create = (x) => …`) and a one-line class
// method were still "outside any function": the file's one `(file)` place, closed by one outcome for several
// functions. Each is a declaration of its own now (`Schedule.Apply`, `AssignmentsApi.create`).
const CS_METHOD = /^\s*(?:(?:public|private|protected|internal|static|virtual|override|abstract|sealed|async|partial|extern|unsafe|new|readonly)\s+)*[A-Za-z_][\w.]*(?:<[^()]*?>)?(?:\[\])*\??\s+(?:[A-Za-z_]\w*\.)*([A-Za-z_]\w*)\s*(?:<[^()]*?>)?\s*\(/;
const CS_NOT_A_TYPE = new Set(['select', 'where', 'from', 'orderby', 'group', 'join', 'let', 'on', 'into', 'equals', 'by', 'in', 'is', 'as', 'not', 'and', 'or', 'out', 'ref', 'goto', 'break', 'continue', 'default', 'params', 'checked', 'unchecked', 'fixed', 'foreach', 'when']);
const CLASS_FIELD = /^\s*(?:(?:public|private|protected|static|readonly|override|declare)\s+)*(?:async\s+)?([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|function\b|[A-Za-z_$][\w$]*\s*=>)/;
function memberAt(file, lines, i) {
  const code = codeOnly(lines[i] || '');
  if (CS_FILE.test(file)) {
    const first = /^\s*(\w+)/.exec(code);
    if (!first || (SKIP_WORDS.has(first[1]) && first[1] !== 'void') || CS_NOT_A_TYPE.has(first[1])) return null;
    const m = CS_PROPERTY.exec(code);
    const method = m ? null : CS_METHOD.exec(code);
    if (!m && !(method && !SKIP_WORDS.has(method[1]))) return null;
    const owner = containingType(lines, i);
    return owner ? { bare: (m || method)[1], owner, method: !m } : null;
  }
  const before = openerAbove(lines, i);
  const cls = before !== null && /\bclass\s+([A-Za-z_$][\w$]*)/.exec(before);
  if (cls && !/[=:(,[]$/.test(before)) {
    const f = CLASS_FIELD.exec(code), meth = JS_MEMBER.exec(code);
    const bare = f ? f[1] : meth && !SKIP_WORDS.has(meth[1]) ? meth[1] : '';
    return bare ? { bare, owner: cls[1] } : null;
  }
  const m = JS_MEMBER.exec(code);
  if (!m || SKIP_WORDS.has(m[1])) return null;
  if (before === null || !/(?:[=:(,[]|\breturn|\bdefault)$/.test(before)) return null;
  const owner = /([A-Za-z_$][\w$]*)(?:\s*:\s*[^=:]+)?\s*[=:]\s*$/.exec(before);
  return { bare: m[1], owner: owner ? owner[1] : '' };
}

// The last line (0-based) of the C# method that starts on line i: its body's closing brace, or the `;` that ends an
// expression-bodied or body-less one.
function methodEnd(lines, i) {
  let paren = 0, brace = 0, seen = false, arrow = false;
  for (let k = i; k < lines.length && k < i + 400; k++) {
    const code = codeOnly(lines[k]);
    for (let c = 0; c < code.length; c++) {
      const ch = code[c];
      if (ch === '(') paren++;
      else if (ch === ')') paren--;
      else if (paren > 0) continue;
      else if (ch === '=' && code[c + 1] === '>' && !seen) arrow = true;
      else if (ch === ';' && brace === 0 && !seen) return k;
      else if (ch === ';' && brace === 0 && arrow) return k;
      else if (ch === '{' && !arrow) { brace++; seen = true; }
      else if (ch === '}' && !arrow && --brace === 0 && seen) return k;
    }
  }
  return i;
}

// The last line (0-based) of the member that starts on line i: where its brackets are closed again and the
// line ends with `;`, `,` or a closing bracket.
function memberEnd(lines, i) {
  let depth = 0;
  for (let k = i; k < lines.length && k < i + 200; k++) {
    const code = codeOnly(lines[k]);
    for (const c of code) { if ('({['.includes(c)) depth++; else if (')}]'.includes(c)) depth--; }
    if (depth <= 0 && /[;,})\]]\s*$/.test(code.trimEnd())) return k;
  }
  return i;
}

// The member whose lines hold the hit line (0-based), as a declaration `{ bare, at, owner, member: true }`; null
// when the hit sits in no member.
function memberOf(file, lines, hit) {
  for (let i = hit; i >= 0 && i >= hit - 200; i--) {
    const m = memberAt(file, lines, i);
    if (m && (m.method ? methodEnd(lines, i) : memberEnd(lines, i)) >= hit) return { ...m, at: i, member: true };
  }
  return null;
}

// C#: the line (0-based) of the method or property that the attribute line `i` (one of several stacked, or one
// that runs over several lines) sits above; -1 when line i is no attribute or nothing follows. As size-check.mjs
// attributeTarget reads it, with a property as a target too.
function attributeUnder(lines, i) {
  const defs = definedNames(lines);
  let depth = 0;
  for (let k = i; k < Math.min(lines.length, i + 30); k++) {
    const line = String(lines[k] || '');
    if (depth === 0) {
      if (k > i && (defs[k] || memberAt('x.cs', lines, k))) return k;
      if (!/^\s*\[/.test(line)) return -1;
    }
    for (const c of codeOnly(line)) { if (c === '[') depth++; else if (c === ']') depth--; }
  }
  return -1;
}

// A member's row: `Owner.name`, or the bare name with no owner; ` (line N)` follows when the file has another
// member or function of that same label.
function labelledMember(file, lines, d) {
  const fn = d.owner ? `${d.owner}.${d.bare}` : d.bare;
  let same = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = memberAt(file, lines, i);
    if (m && m.bare === d.bare && m.owner === d.owner) same++;
  }
  if (!d.owner) definedNames(lines).forEach(n => { if (n === d.bare) same++; });
  return { fn: same > 1 ? `${fn} (line ${d.at + 1})` : fn, bare: d.bare, scope: d.owner, at: d.at, sig: null, member: true };
}

// A declaration's row: `fn` is its name on the list. The function's own name when the file declares it once;
// else `<scope>.<name>`. When another declaration of the name has the same scope (overloads, or two of one
// name with no type around them), its parameter list follows the name: `Rules.Apply(int id)`; and `(line N)`
// follows that when two of them have the same parameter list too. `sig`: the parameter list (null: unknown).
// `scope` is null while nobody has asked.
function labelled(lines, { bare, at }) {
  const all = [];
  definedNames(lines).forEach((n, i) => { if (n === bare) all.push(i); });
  const sig = signatureOf(lines, at, bare);
  if (all.length < 2) return { fn: bare, bare, scope: null, at, sig };
  const scope = scopeOf(lines, at);
  const same = all.filter(i => scopeOf(lines, i) === scope);
  const head = `${scope ? scope + '.' : ''}${bare}`;
  if (same.length === 1) return { fn: head, bare, scope, at, sig };
  const withSig = (s) => (s === null ? head : `${head}(${s})`);
  const twins = same.filter(i => withSig(signatureOf(lines, i, bare)) === withSig(sig));
  return { fn: withSig(sig) + (twins.length > 1 ? ` (line ${at + 1})` : ''), bare, scope, at, sig };
}

// One file's hit lines (1-based) grouped by the declaration each sits in, in the order of each row's first
// line: `{ fn, bare, scope, at, peers, lines }`. A hit outside any function, and every hit of a file whose
// functions cannot be named, is the file's own row, `(file)`. `lines` is the file's text as lines, or null
// when it is not readable.
export function declarations(file, hitLines, lines) {
  const named = lines && NAMED_FUNCTIONS.test(file);
  const rows = new Map();
  for (const line of hitLines) {
    let d = null;
    if (named) {
      // An attribute line reads as the method under it (2026-11-18).
      const under = CS_FILE.test(file) ? attributeUnder(lines, line - 1) : -1;
      const at = under >= 0 ? under : line - 1;
      d = declarationOf(lines, at) || memberOf(file, lines, at);
    }
    const key = d ? d.at : FILE_PART;
    if (!rows.has(key)) rows.set(key, d ? { ...(d.member ? labelledMember(file, lines, d) : labelled(lines, d)), lines: [] } : { fn: FILE_PART, bare: '', scope: '', at: -1, sig: null, lines: [] });
    rows.get(key).lines.push(line);
  }
  return [...rows.values()];
}

// The same rows as Map(function part → lines).
export function byFunction(file, hitLines, lines) {
  return new Map(declarations(file, hitLines, lines).map(r => [r.fn, r.lines]));
}

// "Type.name(int a) (line 12)" → { scope: 'Type', bare: 'name', sig: 'int a', line: 12 }; sig is undefined when
// the label has none, and line 0 when it has none; null for `(file)` and any other text.
const LABEL = /^(?:([A-Za-z_$][\w$]*)\.)?([A-Za-z_$][\w$]*)(?:\((.*?)\))?(?: \(line (\d+)\))?$/;
export const readLabel = (fn) => { const m = LABEL.exec(fn || ''); return m ? { scope: m[1] || '', bare: m[2], sig: m[3], line: Number(m[4] || 0) } : null; };

// Which row found now each place of an older list continues: Map(place → row). `mine`: the list's places of one
// searched name in one file; `rows`: that name's rows in that file; `scope(row)`: the row's scope.
//   1. A label with no line: the same label is the same place.
//   2. A label with a line (two declarations with the same parameter list: a line moves with every edit above
//      it, so it tells nothing alone): the places of one name, scope and parameter list continue under their
//      labels only while every one of them has its row under the same label, none more and none less, as when
//      nothing above them moved. Otherwise they are gone and the declarations are new: no line is followed.
//   3. A label with no line that is not found again (a twin came or went, or the list is from before
//      2026-11-17): a place and a row with the same function name, the same scope when the label names one and
//      the same parameter list when it has one, continue each other when each is the only candidate of the other.
//   2b. 2026-12-07 (bench 10, problem 6: closed places reopened after lines were added above them): when rule 2
//      fails, a place of such a label continues the row of the same name, scope and parameter list whose use lines
//      read the same (the stored `Uses:` hash: the text without spaces, no line number). Places and rows of one
//      text pair in file order, and only when there are as many of each: a twin with the same text that came or
//      went pairs none of them. A place whose use text changed finds no row and is gone, its declaration new.
//   4. Any other place is gone and any other row is new and open: an outcome is never moved to a declaration it
//      may not have been written for. A gone place comes back only under its own label, and never by a line.
// `text`: { place(p) → its stored use hash or '', row(r) → the hash of its use lines now }; without it no 2b.
function continued(mine, rows, scope, legacy = false, text = null) {
  const to = new Map(), used = new Set();
  const pair = (p, r) => { to.set(p, r); used.add(r); };
  const label = (p) => p.fn || FILE_PART;
  const live = mine.filter(p => p.mark !== 'gone').map(p => ({ p, l: readLabel(label(p)) }));
  // 2026-11-18 (audit): a label with no scope was written while its file declared the name once; it pairs with a
  // row only while the file still does (the row's own label is the bare name). A second class with the same
  // method name is a new declaration, not the old one under a longer label.
  const fits = (l, r) => !used.has(r) && l.bare === r.bare && (l.scope ? l.scope === scope(r) : legacy || r.fn === r.bare) && (l.sig === undefined || l.sig === r.sig);
  for (const { p, l } of live) { const r = !(l && l.line) && rows.find(row => row.fn === label(p)); if (r) pair(p, r); }
  const key = (l) => `${l.scope}.${l.bare}(${l.sig ?? '\0'})`;
  const byLine = new Map();
  for (const x of live) if (x.l && x.l.line) byLine.set(key(x.l), [...(byLine.get(key(x.l)) || []), x]);
  for (const xs of byLine.values()) {
    const rs = rows.filter(r => { const l = readLabel(r.fn); return l && l.line && key(l) === key(xs[0].l); });
    if (rs.length === xs.length && xs.every(x => rs.some(r => r.fn === label(x.p)))) {
      for (const x of xs) pair(x.p, rs.find(r => r.fn === label(x.p)));
      continue;
    }
    if (!text) continue;
    const same = new Map();
    const group = (h) => { if (!same.has(h)) same.set(h, { xs: [], rs: [] }); return same.get(h); };
    for (const x of xs) { const h = text.place(x.p); if (h) group(h).xs.push(x); }
    for (const r of rs) if (!used.has(r)) group(text.row(r)).rs.push(r);
    for (const g of same.values()) {
      if (!g.xs.length || g.xs.length !== g.rs.length) continue;
      g.xs.sort((a, b) => a.l.line - b.l.line);
      g.rs.sort((a, b) => a.at - b.at);
      g.xs.forEach((x, i) => pair(x.p, g.rs[i]));
    }
  }
  const rest = live.filter(x => x.l && !x.l.line && !to.has(x.p)).map(x => ({ ...x, rows: rows.filter(r => fits(x.l, r)) }));
  for (const x of rest) if (x.rows.length === 1 && rest.filter(y => y.rows.includes(x.rows[0])).length === 1) pair(x.p, x.rows[0]);
  for (const p of mine) {
    const l = readLabel(label(p));
    const r = p.mark === 'gone' && !(l && l.line) && rows.find(row => !used.has(row) && row.fn === label(p));
    if (r) pair(p, r);
  }
  return to;
}

// 2026-11-19: the hash of a place's use lines, stored in the list's `Uses:` line. Only the text of the lines that
// hold the name counts, in file order: no line number (code that moved keeps its outcome) and no space (an
// indent, a tab, a line ending or a re-spaced call changes nothing). A file that cannot be read hashes its count.
export function useHash(fileLines, hitLines) {
  const text = fileLines ? hitLines.map(n => String(fileLines[n - 1] ?? '').replace(/\s+/g, '')).join('\n') : '?' + hitLines.length;
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 10);
}
// An outcome the tool set aside when the place's use lines changed: `was: none: …`. It is no outcome.
const WAS = /^was:\s*/i;
// 2026-12-07 (speed part 3): an outcome that a test covers: check lines, or the tool's own auto close.
const COVERED = /^(?:C\d+(?:\s*,\s*C\d+)*(?![\w])|auto:)/i;
const AUTO = /^auto:/i;
const KEEP = /^keep:\s*(.*)$/i;
// 2026-12-07 (owner, speed part 3 task 4: test 9 left "Applicant" in English in the Excel export and the view-as strip,
// two places its search had found, "for a separate PR"): a place the search found is never put off to other work. An
// outcome that says so is refused; the one way to leave a place with the ticket's fault is `keep: <what fixing it
// breaks>`, shown to the owner in the plan before code.
export const DEFER = /\b(?:separate|another|other|own|new|next|later|future|follow[- ]?up|subsequent)\s+(?:PR|pull request|ticket|task|branch|story|issue)s?\b|\bfollow[- ]?ups?\b|\bout of (?:the )?scope\b|\boutside (?:the |this )?(?:PR|ticket|scope|task)\b|\b(?:not|never) (?:in )?(?:this|the) (?:PR|ticket|task)\b|\b(?:fix|do|handle|address|change|move)(?:ed)? (?:it |them |this )?later\b|\bdefer(?:red)?\b|\b(?:PR|pull request|ticket|issue)\s*#?\d+|#\d{2,}\b|\b(?:will|to|should|can) be (?:fixed|done|handled|changed|addressed|cleaned up)\b/i;

// 2026-11-19: a name written Type.Member.
const TYPE_MEMBER = /^([A-Za-z_]\w*)\.([A-Za-z_]\w*)$/;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function grepWord(repo, words, globs = []) {
  const args = ['-c', 'core.quotepath=off', 'grep', '-n', '-w', '-I', '-F', '--untracked', '--no-color', '-z'];
  for (const w of words) args.push('-e', w);
  if (globs.length) args.push('--', ...globs);
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  if (r.error || (r.status !== 0 && r.status !== 1)) throw usage(`git grep failed in ${repo}: ${r.error ? r.error.message : String(r.stderr).trim() || 'exit ' + r.status}`);
  const rows = [];
  for (const row of String(r.stdout).split('\n')) {
    const a = row.indexOf('\0'), b = a < 0 ? -1 : row.indexOf('\0', a + 1);
    if (b >= 0) rows.push({ file: row.slice(0, a), line: Number(row.slice(a + 1, b)), text: row.slice(b + 1) });
  }
  return rows;
}
// The names a base list gives: C# `: Base, IFoo<T>` (interfaces by their I name, as size-check.mjs reads them) and
// TS `implements A, B`.
function listedInterfaces(rest) {
  const flat = rest.replace(/<[^<>]*>/g, '');
  const cs = (/:\s*([^{]+)/.exec(flat) || ['', ''])[1].split(/[\s,]+/).filter(b => /^I[A-Z]\w*$/.test(b));
  const ts = (/\bimplements\s+([^{]+)/.exec(flat) || ['', ''])[1].split(/[\s,]+/).filter(b => /^[A-Za-z_$][\w$]*$/.test(b));
  return [...cs, ...ts];
}
// The types that derive from the given ones, with the interfaces each lists, through three levels: the rule of
// size-check.mjs derivedTypeNames (C# only), read here for TS `extends` and `implements` too. typeFamily asks both
// when size-check.mjs exports its own.
function derivedHere(repo, names) {
  const out = new Set(), known = new Set(names);
  let level = [...names];
  for (let pass = 0; pass < 3 && level.length; pass++) {
    const next = new Set();
    for (const row of grepWord(repo, level)) {
      const decl = TYPE_LINE.exec(row.text);
      if (!decl) continue;
      const rest = codeOnly(row.text).slice(decl[0].length).replace(/<[^<>]*>/g, '');
      const bases = (/(?::|\bextends\b|\bimplements\b)\s*([^{]+)/.exec(rest) || ['', ''])[1].split(/[\s,]+/).filter(b => /^[A-Za-z_$][\w$]*$/.test(b));
      if (!bases.some(b => level.includes(b))) continue;
      for (const t of [decl[1], ...listedInterfaces(rest)]) if (!known.has(t)) { known.add(t); out.add(t); }
      next.add(decl[1]);
    }
    level = [...next];
  }
  return [...out];
}
// The names through which a member of `type` is reached: the type, I<Type>, the interfaces its declarations list
// (every partial file) and the types that derive from it. null when the repository declares no such type: the name
// is then a text key or an object member, and keeps the plain search. `extension`: the member is a C# extension
// method (`this` first parameter): it is called on any value, so no use of it is folded.
// The family of a type from its names (as typeFamily builds it), for a kept answer.
const familyOf = (names, extension) => ({ names, extension, re: new RegExp(`(?<![\\w$])(?:${names.map(escapeRe).join('|')})(?![\\w$])`) });
// The line a run prints when its searches were kept (batch b task 2).
export const keptLine = (list) => !list || !list.kept ? ''
  : list.kept.all ? `places: kept — the same code and inputs, searched ${list.kept.at}; not searched again\n`
    : list.kept.searches ? `places: ${list.kept.searches} search(es) kept for the same code and inputs, ${list.kept.searchedNow} run now\n` : '';
export function typeFamily(repo, type, member = '') {
  const names = new Set();
  const files = new Set();
  for (const row of grepWord(repo, [type])) {
    const decl = TYPE_LINE.exec(row.text);
    if (!decl || decl[1] !== type) continue;
    files.add(row.file);
    names.add(type);
    for (const i of listedInterfaces(codeOnly(row.text).slice(decl[0].length))) names.add(i);
  }
  if (!names.size) return null;
  names.add('I' + type);
  const theirs = typeof sizeCheck.derivedTypeNames === 'function' ? sizeCheck.derivedTypeNames(repo, [...names]) : [];
  for (const d of [...theirs, ...derivedHere(repo, [...names])]) names.add(d);
  let extension = false;
  if (member) {
    const ext = new RegExp(`(?<![\\w$])${escapeRe(member)}\\s*(?:<[^()]*>)?\\s*\\(\\s*this\\s`);
    for (const f of files) { try { if (ext.test(fs.readFileSync(path.join(repo, f), 'utf8'))) extension = true; } catch { /* not readable: not an extension */ } }
  }
  return { names: [...names], extension, re: new RegExp(`(?<![\\w$])(?:${[...names].map(escapeRe).join('|')})(?![\\w$])`) };
}

// The folded uses of a list sit beside it: places.md → places.folded.md.
export const foldedPath = (out) => path.resolve(out).replace(/\.md$/i, '') + '.folded.md';
// "F1 · RoleService.UpdateAsync · other type · 377 use(s) in 212 file(s) · e.g. a.cs, b.cs, c.cs"
// 2026-11-25: a data name's line reads `read only` and names every file: "F2 · data:user.roles · read only · 92 use(s) in
// 60 file(s) · files: a.tsx, b.tsx, …".
const FOLD = /^F(\d+) · (.+?) · (other type|read only) · (\d+) use\(s\) in (\d+) file\(s\)/;
export const foldLine = (f) => f.kind === 'read only'
  ? `F${f.n} · ${f.name} · read only · ${f.uses} use(s) in ${f.files} file(s)${f.samples && f.samples.length ? ' · files: ' + f.samples.join(', ') : ''}`
  : `F${f.n} · ${f.name} · other type · ${f.uses} use(s) in ${f.files} file(s)${f.samples && f.samples.length ? ' · e.g. ' + f.samples.join(', ') : ''}`;

// "P3 (new) · name · file · function · lines 12, 40 → outcome"; the older shape has no function part and
// reads as the file's own place. The outcome is all text after the first arrow that follows the lines field,
// so an outcome may hold an arrow of its own.
const PLACE = /^P(\d+)(?: \((new|gone|changed)\))? · (.+?) · (.+?) · (?:(.+?) · )?lines ([^→]*?) ?→ ?(.*)$/;

export function parsePlaces(text) {
  const rows = String(text).split(/\r?\n/);
  const field = (key) => { const m = new RegExp(`^${key}: (.*)$`).exec(rows.find(l => l.startsWith(key + ': ')) || ''); return m ? m[1].trim() : ''; };
  const repo = field('Repo'), names = field('Names').split(',').map(s => s.trim()).filter(Boolean);
  if (!repo || !names.length) return null;
  const places = [], folded = [];
  let called = {};
  try { const c = JSON.parse(field('Callers only') || '{}'); if (c && typeof c === 'object' && !Array.isArray(c)) called = c; } catch { /* not readable: the plain word search */ }
  for (const row of rows) {
    const m = PLACE.exec(row);
    if (m) places.push({ n: Number(m[1]), mark: m[2] || '', name: m[3], file: m[4], fn: m[5] || FILE_PART, lines: m[6].trim(), outcome: m[7].trim() });
    const f = m ? null : FOLD.exec(row);
    if (f) folded.push({ n: Number(f[1]), name: f[2], uses: Number(f[4]), files: Number(f[5]), samples: (/ · (?:e\.g\.|files:) (.*)$/.exec(row) || ['', ''])[1].split(', ').filter(Boolean), ...(f[3] === 'read only' ? { kind: f[3] } : {}) });
  }
  // `Uses:` place number → hash of its use lines; a list of an older release has none, and keeps every outcome.
  let uses = {};
  try { const u = JSON.parse(field('Uses') || '{}'); if (u && typeof u === 'object' && !Array.isArray(u)) uses = u; } catch { /* not readable: as a list with no hashes */ }
  // 2026-12-08 (C1): `Wide:` name → why the author listed a too-wide name anyway (--wide).
  let wideWhy = {};
  try { const w = JSON.parse(field('Wide') || '{}'); if (w && typeof w === 'object' && !Array.isArray(w)) wideWhy = w; } catch { /* not readable: no why kept */ }
  const byCode = field('Found by the changed code').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return { repo, names, searched: field('Searched'), places, uses, folded, called, wideWhy, byCode, unfolded: field('Unfolded').split(',').map(s => s.trim()).filter(Boolean) };
}

const linesText = (lines) => lines.length
  ? lines.slice(0, SHOWN_LINES).join(', ') + (lines.length > SHOWN_LINES ? ` (+${lines.length - SHOWN_LINES} more)` : '')
  : 'none';

const where = (p) => `${p.name} · ${p.file} · ${p.fn || FILE_PART}`;
export const placeLine = (p) => `P${p.n}${p.mark ? ` (${p.mark})` : ''} · ${where(p)} · lines ${p.lines} → ${p.outcome}`;

export function renderPlaces({ repo, names, searched, places, tests, uses = {}, folded = [], unfolded = [], called = {}, wideWhy = {}, byCode = [] }) {
  const out = [
    '# Places that use what this change touches', '',
    `Repo: ${repo.replace(/\\/g, '/')}`,
    `Names: ${names.join(', ')}`,
    `Searched: ${searched} (git grep -w -I -F --untracked, one search per name)`,
    // 2026-11-19: the tool's own lines. Uses: the hash of each place's use lines. Unfolded: the Type.Member names
    // whose other-type uses are listed as places.
    ...(Object.keys(uses).length ? [`Uses: ${JSON.stringify(uses)}`] : []),
    ...(unfolded.length ? [`Unfolded: ${unfolded.join(', ')}`] : []),
    // 2026-12-02: the names the tool added itself, each with the changed file that declares it (searchCallers).
    ...(Object.keys(called).length ? [`Callers only: ${JSON.stringify(called)}`] : []),
    // 2026-12-08 (C1): each too-wide name listed anyway, with the author's why.
    ...(Object.keys(wideWhy).length ? [`Wide: ${JSON.stringify(wideWhy)}`] : []),
    // 2026-12-23 (last read of 1.6.5): the places a search of the changed code put here (writePlaces `found`), by number:
    // the database report may be older than those, never than a place the author added (database-seat.mjs).
    ...(byCode.length ? [`Found by the changed code: ${byCode.join(', ')}`] : []), '',
    'Write the outcome after each →: `C<n>` (check line n covers this place) or `none: <why this place needs no change and no test>`.',
    'A place the change touches closes by itself (`auto:`) when a changed test is tagged `[P<n>]` for it. A place with the ticket\'s fault is fixed in this task, never put off to another PR; the only other outcome is `keep: <what fixing it breaks>`, shown in the plan before code.',
    'places.mjs rewrites this file on each run and keeps every outcome; write nothing else here.', '',
  ];
  for (const name of names) {
    const mine = places.filter(p => p.name === name).sort((a, b) => a.n - b.n);
    out.push(`## ${name}`, '', ...(mine.length ? mine.map(placeLine) : ['No product file uses it.']),
      ...folded.filter(f => f.name === name).map(foldLine),
      `Tests that mention it: ${(tests.get(name) || []).join(', ') || 'none'}`, '');
  }
  return out.join('\n');
}

// The folded uses, every one: a file per line with its line numbers. The reviewer reads this file.
function renderFolded(list, out) {
  const rows = ['# Folded uses — the same member word in files that do not name the type, and reads of a data name that do not show or write it', '',
    `List: ${path.resolve(out).replace(/\\/g, '/')}`,
    'places.mjs writes this file on each run. `places.mjs --refresh <list> --unfold F<n>` lists a group again as open places.', ''];
  for (const f of list.folded) {
    rows.push(`## ${foldLine({ ...f, samples: [] })}`, '', ...f.rows.map(r => `- ${r.file} · lines ${r.lines.join(', ')}`),
      ...(f.tests.length ? [`Tests of another type that mention it: ${f.tests.join(', ')}`] : []), '');
  }
  return rows.join('\n');
}

// 2026-12-02 (test 7, problem 5): --add-changed searched the bare word of each changed JS or TS function, so a changed
// page component opened every import, route, comment and document that holds its word (30, then 48 places that had
// nothing to do with the change). A name the TOOL adds is now listed where the change reaches: its own declaration and
// its real callers, as size-check.mjs counts them (imports followed, also under another name). null = not sure (the
// file no longer declares it once, an object member, a caller that cannot be resolved): the plain word search stays.
const JS_FILE = /\.[cm]?[jt]sx?$/i;
export function searchCallers(repo, name, files) {
  if (!Array.isArray(files) || !files.length || !/^[A-Za-z_$][\w$]*$/.test(name)) return null;
  const product = new Map();
  const add = (file, line) => product.set(file, [...new Set([...(product.get(file) || []), line])].sort((a, b) => a - b));
  for (const file of files) {
    let lines;
    try { lines = fs.readFileSync(path.join(repo, file), 'utf8').split(/\r?\n/); } catch { return null; }
    const at = definedNames(lines).map((d, i) => (d === name ? i : -1)).filter((i) => i >= 0);
    if (at.length !== 1) return null;
    let row;
    try { [row] = sizeCheck.callers(repo, [{ name, file, shared: true, at: at[0] }]); } catch { return null; }
    if (!row || !Array.isArray(row.places) || (row.unresolved && row.unresolved.length)) return null;
    add(file, at[0] + 1);
    for (const p of row.places) { const m = /^(.+):(\d+)$/.exec(p); if (m) add(m[1], Number(m[2])); }
  }
  return { product };
}

// Search every name and merge with the list already in `out` (if any). Throws a usage error for a name
// that is too wide, and for a newly given name with no hit; a stored name with no hit now only marks its
// places gone (the change may have renamed or removed it).
// `dry`: search and merge as always, write nothing (stampUses reads the hashes of the code as it is now).
// `unknownOnly`: search only, list and write nothing: { unknown } (the names no file uses).
export const unknownLine = (unknown) => (unknown.length === 1 ? `no place uses ${unknown[0]}: check the spelling` : `no place uses any of these ${unknown.length} names: ${unknown.join(', ')}: check the spelling of each`);
// `found`: { names, files }: the names the search of the changed code adds in this run, and the files the change touches.
// A new place of such a name, or of a name the list already had in such a file, is marked as found by the changed code.
export function writePlaces({ repo, names = [], out, now = new Date(), unfold = [], dry = false, called = {}, wideWhy = {}, unknownOnly = false, found: byChange = {} }) {
  const top = toplevel(repo);
  if (!top) throw usage('not inside a git repository: ' + repo);
  const old = fs.existsSync(out) ? parsePlaces(fs.readFileSync(out, 'utf8')) : null;
  if (fs.existsSync(out) && !old) throw usage(`${out} is not a places list (no Repo: and Names: header); give another --out`);
  const stored = old ? old.names : [];
  const all = [...new Set([...stored, ...names.map(s => s.trim()).filter(Boolean)])];
  if (!all.length) throw usage('--names is required: the function, rule, constant, error code, text key or field the change touches');
  const found = new Map(), tests = new Map(), wide = new Map(), unknown = [];
  // A name the author wrote keeps the word search; only a name the tool adds now (or added before) is callers only.
  const callersOnly = { ...(old ? old.called : {}), ...Object.fromEntries(Object.entries(called).filter(([n]) => all.includes(n) && !stored.includes(n))) };
  // The same name changed later in another file: its callers there are places too.
  for (const [n, files] of Object.entries(called)) if (old && old.called[n]) callersOnly[n] = [...new Set([...old.called[n], ...files])];
  for (const n of names) if (!Object.hasOwn(called, n.trim())) delete callersOnly[n.trim()];
  // 2026-11-18 (audit): a list written before 2026-11-17 gave a place a bare function name whatever the file held.
  const legacy = Boolean(old && old.searched && old.searched < '2026-11-17');
  // 2026-11-19: folding. `unfolded`: the Type.Member names whose other-type uses are places (--unfold, or a type
  // that is no longer declared). `folds`: name → the uses in files that do not name the type.
  const skip = [path.resolve(out), foldedPath(out)];
  const unfolded = new Set(old ? old.unfolded : []);
  for (const f of unfold) {
    const row = (old ? old.folded : []).find(x => 'F' + x.n === String(f).trim().toUpperCase());
    if (!row) throw usage(`--unfold ${f}: the list has no such folded line`);
    unfolded.add(row.name);
  }
  const folds = new Map(), reopened = [], extensions = [];
  // 2026-11-28 (owner, batch b task 2): each search is kept for the exact code (the working folder's tree) and its exact
  // inputs (kept.mjs); the same search on the same code reads the kept answer. One changed byte is another tree: every
  // search runs again. The lists' outcomes and hashes below are worked out on every run, as before.
  const tree = workTreeId(top);
  const skipKey = skip.map((s) => path.relative(top, s).replace(/\\/g, '/'));
  const keptAt = [], toKeep = [];
  let searchedNow = 0;
  const mapOut = (m) => [...m].map(([k, v]) => [k, v]);
  const keptSearch = (kind, args, compute, enc, dec) => {
    const key = keyOf('places', tree, { kind, args, skip: skipKey });
    const hit = readKept('places', top, key);
    if (hit) { keptAt.push(hit.at); return dec(hit.value); }
    searchedNow++;
    const v = compute();
    toKeep.push([key, enc(v)]);
    return v;
  };
  const keptName = (term) => keptSearch('name', [term], () => searchName(top, term, { skip }), (v) => ({ product: mapOut(v.product), tests: v.tests }), (v) => ({ product: new Map(v.product), tests: v.tests }));
  const keptData = (name) => keptSearch('data', [name], () => searchData(top, name, { skip }), (v) => ({ product: mapOut(v.product), tests: v.tests, folded: mapOut(v.folded) }), (v) => ({ product: new Map(v.product), tests: v.tests, folded: new Map(v.folded) }));
  const keptFamily = (type, member) => keptSearch('family', [type, member], () => typeFamily(top, type, member), (v) => (v ? { names: v.names, extension: v.extension } : null), (v) => (v ? familyOf(v.names, v.extension) : null));
  for (const name of all) {
    const tm = TYPE_MEMBER.exec(name);
    const family = tm ? keptFamily(tm[1], tm[2]) : null;
    const wasFolded = Boolean(old && old.folded.some(f => f.name === name));
    // A name that was folded and whose type is gone (renamed) has nothing to fold by: its uses are places again.
    if (tm && !family && wasFolded && !unfolded.has(name)) { unfolded.add(name); reopened.push(name); }
    const byMember = Boolean(tm && (family || unfolded.has(name)));
    // 2026-11-25: a data name (data:<owner>.<field>) lists the functions that show or write the value; the other reads fold.
    const data = DATA.test(name) ? keptData(name) : null;
    if (data && unfolded.has(name)) for (const [file, lines] of data.folded) data.product.set(file, [...new Set([...(data.product.get(file) || []), ...lines])].sort((a, b) => a - b));
    else if (data && data.folded.size) folds.set(name, { kind: 'read only', rows: [...data.folded].map(([file, lines]) => ({ file, lines })).sort((a, b) => (a.file < b.file ? -1 : 1)), tests: [] });
    const hit = data ? { product: data.product, tests: data.tests } : keptName(byMember ? tm[2] : name);
    const reached = Object.hasOwn(callersOnly, name) ? keptSearch('callers', [name, callersOnly[name]], () => searchCallers(top, name, callersOnly[name]), (v) => (v ? { product: mapOut(v.product) } : null), (v) => (v ? { product: new Map(v.product) } : null)) : null;
    if (reached) hit.product = reached.product;
    if (byMember && family && family.extension) extensions.push(name);
    if (byMember && family && !family.extension && !unfolded.has(name)) {
      // A file stays when it names the type, a derived type or its interface; a file that cannot be read stays.
      const namesType = (file) => { try { return family.re.test(fs.readFileSync(path.join(top, file), 'utf8')); } catch { return true; } };
      const rows = [], otherTests = [];
      for (const [file, lines] of [...hit.product]) if (!namesType(file)) { rows.push({ file, lines }); hit.product.delete(file); }
      hit.tests = hit.tests.filter(file => namesType(file) || (otherTests.push(file), false));
      if (rows.length || otherTests.length) folds.set(name, { rows: rows.sort((a, b) => (a.file < b.file ? -1 : 1)), tests: otherTests });
    }
    // 2026-11-18 (audit): a name in more files than the limit is never refused (a changed function with 41 caller
    // files has no narrower name, and was then left off the list); it gets one place per file.
    if (hit.product.size > MAX_FILES) wide.set(name, hit.product.size);
    // 2026-12-21 (owner, 1.6.5 item 13): "a tool that refuses names every problem of that run in one answer … each name it
    // could not find, so one fix round is enough". The search goes on through every name; the refusal below names them all.
    if (!stored.includes(name) && !hit.product.size && !hit.tests.length && !folds.has(name)) unknown.push(name);
    found.set(name, hit.product);
    tests.set(name, hit.tests);
  }
  // Review (batch b): a file that changed while the searches ran gives answers of other code than the key's tree: the new
  // searches are kept only when the working folder is still that tree.
  keepIfSame('places', top, toKeep, tree);
  // `unknownOnly` (C7): the searches only, for the run that a too-wide name refuses: it names the missing names too.
  if (unknownOnly) return { unknown };
  if (unknown.length) throw usage(unknownLine(unknown));
  // Each file is read once per run, however many names and hits it has.
  const texts = new Map();
  const linesOf = (file) => {
    if (!texts.has(file)) { let t = null; try { t = fs.readFileSync(path.join(top, file), 'utf8').split(/\r?\n/); } catch { /* removed meanwhile */ } texts.set(file, t); }
    return texts.get(file);
  };
  // name → [{ file, fn, bare, scope, at, peers, lines }], files in path order, each file's declarations in the
  // order they first appear.
  const hits = new Map();
  for (const name of all) {
    const rows = [];
    for (const file of [...found.get(name).keys()].sort()) {
      // 2026-11-18 (audit): a wide name is listed exactly as a narrow one: one place per declaration. A (file) row
      // for a wide name let one outcome close two functions of one file.
      for (const row of declarations(file, found.get(name).get(file), linesOf(file))) rows.push({ file, ...row });
    }
    hits.set(name, rows);
  }
  // 2026-11-17: a place of the list is matched to a declaration, not to a name (continued, above).
  const scope = (r) => (r.scope ??= scopeOf(linesOf(r.file), r.at));
  const spots = new Map();
  for (const p of old ? old.places : []) { const k = p.name + '\0' + p.file; spots.set(k, [...(spots.get(k) || []), p]); }
  const rowOf = new Map();
  // Rule 2b of continued: a place whose label carries a line follows the row whose use lines read the same.
  const sameText = { place: (p) => (old && old.uses[p.n]) || '', row: (r) => useHash(linesOf(r.file), r.lines) };
  for (const [k, mine] of spots) {
    const [name, file] = k.split('\0');
    for (const [p, r] of continued(mine, (hits.get(name) || []).filter(row => row.file === file), scope, legacy, sameText)) rowOf.set(p, r);
  }
  // 2026-11-19: an outcome stays on a place only while that place's own use lines are unchanged. Before, the same
  // declaration found again kept its outcome whatever changed inside it: a new call in a closed function inherited
  // "none: no test needed". The hash of every live place is stored on each run; a place that had an outcome and
  // whose hash differs is open again, `(changed)`, with its old outcome kept after `was:`. A list with no hash yet
  // (an older release) keeps every outcome and gets its hashes now.
  const hashOf = (r) => useHash(linesOf(r.file), r.lines);
  const uses = {};
  const places = [];
  for (const p of old ? old.places : []) {
    const r = rowOf.get(p);
    if (!r) {
      places.push({ ...p, fn: p.fn || FILE_PART, lines: 'none', mark: 'gone' });
      if (old.uses[p.n]) uses[p.n] = old.uses[p.n];
      continue;
    }
    const hash = hashOf(r), judged = Boolean(p.outcome) && !WAS.test(p.outcome);
    // 2026-12-07 (owner, speed part 3 task 2: test 9 reopened 12 and 13 places after each change, each closed by hand):
    // after a change only new places open. A place a check line covers (`C<n>`) or the tool closed (`auto:`) keeps its
    // outcome when its use lines change: its tagged test covers the new code. A `none:` or `keep:` place still reopens:
    // its reason was written about the code before, and a new use inside it may not fit that reason (2026-11-19 rule).
    const changed = judged && Boolean(old.uses[p.n]) && old.uses[p.n] !== hash && !COVERED.test(p.outcome);
    uses[p.n] = hash;
    const mark = changed ? 'changed' : p.mark === 'gone' || (p.mark === 'changed' && judged) ? '' : p.mark;
    places.push({ ...p, fn: r.fn, lines: linesText(r.lines), mark, outcome: changed ? `was: ${p.outcome}` : p.outcome });
  }
  const kept = new Set(rowOf.values());
  let next = places.reduce((n, p) => Math.max(n, p.n), 0) + 1;
  // A name whose folded uses this run lists as places again (--unfold) was opened by hand.
  const wasUnfolded = new Set(old ? old.unfolded : []), byCode = [...(old ? old.byCode : [])];
  const ofChange = (name, file) => (byChange.names || []).includes(name) || (stored.includes(name) && (byChange.files || []).includes(file) && (!unfolded.has(name) || wasUnfolded.has(name)));
  for (const name of all) {
    for (const r of hits.get(name)) {
      if (kept.has(r)) continue;
      if (ofChange(name, r.file)) byCode.push(next);
      uses[next] = hashOf(r);
      places.push({ n: next++, mark: old ? 'new' : '', name, file: r.file, fn: r.fn, lines: linesText(r.lines), outcome: '' });
    }
  }
  // One F line per folded name; a name keeps its number.
  let nextF = (old ? old.folded : []).reduce((n, f) => Math.max(n, f.n), 0) + 1;
  const folded = [];
  for (const name of all) {
    const f = folds.get(name);
    if (!f) continue;
    const had = old && old.folded.find(x => x.name === name);
    // A data name's folded line names every file of its other reads (2026-11-25, owner: none is hidden).
    folded.push({ n: had ? had.n : nextF++, name, uses: f.rows.reduce((n, r) => n + r.lines.length, 0), files: f.rows.length, samples: (f.kind ? f.rows : f.rows.slice(0, 3)).map(r => r.file), rows: f.rows, tests: f.tests, ...(f.kind ? { kind: f.kind } : {}) });
  }
  // Every search kept: the list says when it was really searched, and the run prints one line that says so.
  const allKept = searchedNow === 0 && keptAt.length > 0;
  const searched = allKept ? keptAt.sort()[0] : now.toISOString();
  const list = { repo: top, names: all, searched, places, tests, wide, uses, folded, called: callersOnly, unfolded: [...unfolded], reopened, extensions,
    wideWhy: { ...(old ? old.wideWhy : {}), ...wideWhy }, byCode,
    kept: { searches: keptAt.length, searchedNow, all: allKept, at: allKept ? searched : '' } };
  if (dry) return list;
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, renderPlaces(list));
  // The folded file is the tool's own: written when a name is folded, and taken away when none is any more.
  const beside = foldedPath(out);
  if (folded.length) fs.writeFileSync(beside, renderFolded(list, out));
  else if (fs.existsSync(beside) && fs.readFileSync(beside, 'utf8').startsWith('# Folded uses')) fs.rmSync(beside, { force: true });
  return list;
}

// 2026-11-19 (--add-changed): the changed functions that have callers, as size-check.mjs counts them against `base`,
// each as the name to search: a C# method as Type.Member (its other types fold), anything else as it is named.
// `more`: how many changed functions an older size-check.mjs did not hand over (it gave only its printed rows).
export function changedNames(repo, base) {
  const r = sizeCheck.sizeTask({ repo, base });
  const rows = r.allCallers || r.callers || [];
  const top = toplevel(repo) || repo;
  const names = new Set(), called = {};
  for (const c of rows) {
    if (!(c.count > 0 || (c.unresolved && c.unresolved.length))) continue;
    const types = new Set();
    if (CS_FILE.test(c.file || '') && /^[A-Za-z_]\w*$/.test(c.name)) {
      let lines = [];
      try { lines = fs.readFileSync(path.join(top, c.file), 'utf8').split(/\r?\n/); } catch { /* removed: the bare name */ }
      const defs = definedNames(lines);
      lines.forEach((_, i) => {
        const m = defs[i] === c.name ? null : memberAt(c.file, lines, i);
        if (defs[i] === c.name || (m && m.bare === c.name)) { const t = containingType(lines, i); if (t) types.add(t); }
      });
    }
    if (types.size) for (const t of types) names.add(`${t}.${c.name}`);
    else {
      names.add(c.name);
      if (JS_FILE.test(c.file || '') && /^[A-Za-z_$][\w$]*$/.test(c.name)) called[c.name] = [...new Set([...(called[c.name] || []), c.file])];
    }
  }
  return { names: [...names], called, more: r.allCallers ? 0 : r.moreSymbols || 0 };
}

export function readPlaces(file) {
  if (!fs.existsSync(file)) throw usage('no such places list: ' + file);
  const list = parsePlaces(fs.readFileSync(file, 'utf8'));
  if (!list) throw usage(`${file} is not a places list (no Repo: and Names: header): make it with --repo --names --out`);
  // 2026-12-07 (speed part 3 task 2): the base the auto close reads the change against: the task's, beside the list.
  list.base = taskBase(file);
  return list;
}

/** The files the change against `base` touches; [] when that cannot be read (nothing is then taken as found by it). */
export function changedFiles(repo, base) {
  try { return base ? sizeCheck.readDiff(toplevel(repo) || repo, base).map((f) => f.name) : []; } catch { return []; }
}

// The stored search again, in the stored repo or in `repo` (a worktree of the same repository). `names`: those the search of
// the changed code adds (--add-changed); `base`: what the change is read against (default: the task's).
export function refreshPlaces(file, { repo, names = [], unfold = [], called = {}, base } = {}) {
  const list = readPlaces(file);
  const where = repo || list.repo;
  if (!fs.existsSync(where)) throw usage(`the stored repo is gone: ${where}; give --repo`);
  const now = writePlaces({ repo: where, out: file, names, unfold, called, found: { names, files: changedFiles(where, base || list.base) } });
  now.base = list.base;
  return now;
}

// Why a place is still open ('' = closed). `checkCount`: how many check lines there are, when known.
// `auto`: Map(place number → why it closes itself now) from autoClosed; without it no place closes itself.
// `aside` (2026-12-16, Codex review PR 113, family 25): the C numbers of the check lines set aside for another PR of a
// split task (check-ticket-lines.mjs checkRows: aside). Such a line keeps its number but is no check line of this PR, so
// it closes no place here: the split's own advice (`none: set aside for a later part of this split task`) does.
export function openReason(p, checkCount, auto, aside) {
  if (p.mark === 'gone') return '';
  const o = p.outcome.trim();
  // 2026-12-07 (speed part 3 task 2): a place with no outcome of the builder's that the change touched and that a test
  // tagged [P<n>] covers is closed by the tool. An `auto:` outcome is proved again on every check: typed by hand, or
  // no longer true (the test or the change went away), it counts as no outcome.
  if ((!o || WAS.test(o) || AUTO.test(o)) && auto && auto.has(p.n)) return '';
  if (AUTO.test(o)) return 'its auto close no longer holds (the change does not touch it, or no changed test is tagged [P' + p.n + '] or loads its file): tag a test [P' + p.n + '], or write C<n> or none: <reason>';
  if (!o) return 'no outcome';
  // 2026-11-19: an outcome the tool set aside is shown, never counted.
  if (WAS.test(o)) return `its use lines changed after its outcome was written (${o.length > SHOWN_OUTCOME + 5 ? o.slice(0, SHOWN_OUTCOME + 4) + '…' : o}): read it again and write C<n> or none: <reason>`;
  // 2026-12-07 (speed part 3 task 4): no place is put off to other work.
  if (DEFER.test(o)) return 'a place the search found is fixed in this task, with its test (C<n>): it is never put off to another PR or later work. If it does not have the ticket\'s fault, say why in none: <reason>; if fixing it breaks something else, write keep: <what it breaks> and show that line in the plan';
  const keep = KEEP.exec(o);
  if (keep) return keep[1].trim().length >= MIN_REASON ? '' : `the reason after keep: needs at least ${MIN_REASON} characters: what fixing this place breaks`;
  const none = /^none:\s*(.*)$/i.exec(o);
  if (none) return none[1].trim().length >= MIN_REASON ? '' : `the reason after none: needs at least ${MIN_REASON} characters`;
  const cs = /^(C\d+(?:\s*,\s*C\d+)*)(?![\w])/i.exec(o);
  if (!cs) return 'write C<n> or none: <reason>';
  const bad = cs[1].split(',').map(s => Number(s.trim().slice(1))).filter(n => n < 1 || (checkCount !== undefined && n > checkCount));
  const known = checkCount === undefined ? 'check lines start at C1' : checkCount ? `C1..C${checkCount}` : 'the check file has none';
  if (bad.length) return `${bad.map(n => 'C' + n).join(', ')} ${bad.length === 1 ? 'is' : 'are'} not a check line (${known})`;
  const away = aside ? cs[1].split(',').map(s => Number(s.trim().slice(1))).filter(n => aside.has(n)) : [];
  if (away.length) return `${away.map(n => 'C' + n).join(', ')} ${away.length === 1 ? 'is' : 'are'} set aside for another PR of this split task, no check line of this PR: name a check line of this PR, or write "${SPLIT_ASIDE_REASON}"`;
  return '';
}
// 2026-12-16 (Codex review PR 113, family 25, round 2): the C numbers the saved split holds for another PR (check-ticket-lines
// checkRowsOf: the check file with the split of its own folder). The check file is the one given, else check.md beside the
// list; none there: no line is set aside. Every --close, --check and auto close of this file uses it.
export function asideOf(listFile, checkFile) {
  const file = checkFile || path.join(path.dirname(path.resolve(listFile)), 'check.md');
  if (checkFile && !fs.existsSync(checkFile)) throw usage('no such check file: ' + checkFile);
  return fs.existsSync(file) ? new Set(checkRowsOf(file).filter((r) => r.aside).map((r) => r.n)) : new Set();
}
// The none: reason split.mjs advises for a place that only another PR of a split task changes (its statusLines).
const SPLIT_ASIDE_REASON = 'none: set aside for a later part of this split task';

// 2026-12-07 (owner, speed part 3 task 2): the places that close by themselves. A place closes when the change (the
// diff against `base`, untracked files too) touches it — a changed line inside the function that holds its first use
// line, or, for a `(file)` place, one of its own use lines — and a test file of the change has an added line tagged
// `[P<n>]`. Returns Map(n → the auto outcome). No base, no repo or no readable diff: an empty map, and every place
// waits for the builder as before. A deleted line marks its neighbours as changed.
export const AUTO_TAG = /\[P(\d+)\]/g;
// 2026-12-07 (speed part 3, Codex review): the tag counts only on the line that declares a test (its title), never in
// a comment or a helper: it(...), test(...), describe(...) and their .each/.only forms, or a .NET DisplayName.
export const TEST_TITLE = /(?:^|[^\w.])(?:it|test|describe|context|specify)(?:\.\w+)*(?:\([^)]*\))?\s*\(\s*[`'"]|\b(?:DisplayName|Description)\s*=\s*"/;
// 2026-12-16 (Codex review PR 113, family 25, round 2): `aside` (asideOf) — a test titled with a set-aside check line's tag
// closes no place by itself.
export function autoClosed(list, { base, aside } = {}) {
  const auto = new Map();
  if (!base || !list || !list.repo || !fs.existsSync(list.repo)) return auto;
  let files;
  try { files = sizeCheck.readDiff(list.repo, base); } catch { return auto; }
  const tagged = new Map(), changed = new Map(), loaders = [];
  for (const f of files) {
    if (f.deleted) continue;
    if (TEST_FILE.test(f.name)) {
      for (const line of f.added) if (TEST_TITLE.test(String(line))) for (const m of String(line).matchAll(AUTO_TAG)) if (!tagged.has(Number(m[1]))) tagged.set(Number(m[1]), f.name);
      // 2026-12-09 (owner, sanad-last-4 item 6; test 12 problem 2): a test file of the change with an added test titled
      // with a check line's tag [C<k>] (the brief asks one in every title) loads files; see loadsFile below.
      // Round 2 recheck: a file holding any test titled with a set-aside tag loads nothing by itself (its load of a file may
      // be that other PR's test's alone), whatever other tags it has.
      const check = f.added.map((line) => (TEST_TITLE.test(String(line)) ? CHECK_TAG.exec(String(line)) : null)).find(Boolean);
      if (check) {
        let text = ''; try { text = fs.readFileSync(path.join(list.repo, f.name), 'utf8'); } catch { text = ''; }
        const other = aside && text.split(/\r?\n/).some((l) => TEST_TITLE.test(l) && [...l.matchAll(/\[C(\d+)\]/g)].some((m) => aside.has(Number(m[1]))));
        if (text && !other) loaders.push({ name: f.name, tag: 'C' + check[1], text });
      }
      continue;
    }
    // A deletion leaves no line of its own: it counts inside a function's span only, never as a changed use line.
    const set = new Set(), gone = new Set();
    for (const h of f.hunks || []) {
      if (h.count === 0) { gone.add(Math.max(1, h.start)); gone.add(h.start + 1); }
      for (let i = 0; i < h.count; i++) set.add(h.start + i);
    }
    changed.set(f.name, { set, gone });
  }
  const texts = new Map();
  const linesOf = (file) => { if (!texts.has(file)) { let t = null; try { t = fs.readFileSync(path.join(list.repo, file), 'utf8').split(/\r?\n/); } catch { /* gone */ } texts.set(file, t); } return texts.get(file); };
  for (const p of list.places) {
    // A place with no [P<n>] tag of its own: a test file that loads its file and has a test titled [C<k>] (loadsFile).
    const loader = tagged.has(p.n) ? null : loaders.find((t) => loadsFile(t, p.file));
    if (p.mark === 'gone' || (!tagged.has(p.n) && !loader)) continue;
    const { set, gone } = changed.get(p.file) || { set: new Set(), gone: new Set() };
    if (!set.size && !gone.size) continue;
    const nums = [...String(p.lines).replace(/\(\+\d+ more\)/, '').matchAll(/\d+/g)].map(m => Number(m[0]));
    if (!nums.length) continue;
    let touched = nums.some(n => set.has(n));
    const lines = linesOf(p.file);
    if (!touched && p.fn && p.fn !== FILE_PART && lines && typeof sizeCheck.functionSpan === 'function') {
      const span = sizeCheck.functionSpan(lines, nums[0] - 1);
      if (span) for (const n of [...set, ...gone]) if (n >= span.start + 1 && n <= span.end + 1) { touched = true; break; }
    }
    if (touched) auto.set(p.n, loader ? `auto: changed here, test [${loader.tag}] in ${loader.name} loads ${p.file}` : `auto: changed here, test [P${p.n}] in ${tagged.get(p.n)}`);
  }
  return auto;
}
// 2026-12-09 (owner, sanad-last-4 item 6; test 12 problem 2): each commit opened new caller places (P33-P54, then P55-P60)
// whose numbers did not exist when the tests were written, so no test could carry their [P<n>] tag; two pre-review runs
// failed on them. A place the change touched also closes when a test file of the change has an added test titled with a
// check line's tag [C<k>] and loads the place's file: a JS or TS import or require of it (its name without the extension,
// or its folder for an index file), or, for a C# file, its type name as a word. Every other new place stays open and the
// round lists it before the checks start (steps.mjs roundPlan). Which wins: a [P<n>] tag names its place and wins; an
// outcome the builder wrote (C<n>, none:, keep:) wins over both, as before.
export const CHECK_TAG = /\[C(\d+)\]/;
export function loadsFile(test, file) {
  const base = path.posix.basename(String(file).replace(/\\/g, '/'));
  const ext = /\.([A-Za-z]+)$/.exec(base);
  if (!ext) return false;
  const stem = base.slice(0, -ext[0].length);
  if (/^cs$/i.test(ext[1])) {
    if (!/^[A-Za-z_]\w*$/.test(stem)) return false;
    const word = new RegExp(`(?<![\\w.])${stem}(?!\\w)`);
    return String(test.text).split(/\r?\n/).some((l) => !/^\s*(?:\/\/|\/\*|\*)/.test(l) && word.test(l.replace(/"(?:[^"\\]|\\.)*"/g, '""')));
  }
  if (!/^(?:[cm]?[jt]sx?)$/i.test(ext[1])) return false;
  // Review by Codex (2026-12-09, note 6): the import must name the place's own file, never another file of the same name
  // ('./admin/svc' is not public/svc.ts). A relative path is resolved from the test file's folder and must equal the
  // place's path; any other path (an alias such as '@/utils/x') must end with the place's path from a folder on, a
  // folder and a file at least ('@/svc' or a bare package name could be any file: never counted). The extension may be
  // left out; an index file is its folder. A place no import counts for stays open and is listed before the checks.
  const own = String(file).replace(/\\/g, '/').replace(/\.[^./]+$/, '');
  const targets = stem === 'index' ? [own, path.posix.dirname(own)] : [own];
  const from = path.posix.dirname(String(test.name || '').replace(/\\/g, '/'));
  // A mock of the file (vi.mock, jest.mock) replaces it: no load. Only an import or a require counts.
  const specs = [...String(test.text).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"\n]+)['"]/gm)].map((m) => m[1].replace(/[?#].*$/, '').replace(/\.[cm]?[jt]sx?$/i, ''));
  return specs.some((s) => {
    if (s.startsWith('.')) return targets.includes(path.posix.normalize(path.posix.join(from, s)));
    const tail = s.replace(/^(?:@|~|#)\//, '');
    if (!tail.includes('/')) return false;
    return targets.some((t) => t === tail || t.endsWith('/' + tail));
  });
}

// The base of the task whose notes folder holds the list (task.json `base`), or ''.
export function taskBase(listFile) {
  let t;
  try { t = JSON.parse(fs.readFileSync(path.join(path.dirname(path.resolve(listFile)), 'task.json'), 'utf8')); } catch { return ''; }
  // 2026-12-09 (sanad-last-4 item 6; review by Codex, note 7): the base the printed steps use, in the same order as
  // sanad.mjs facts and ready (`ready: the base is the repository's integration branch; task.json's base counts only
  // when none is set`): origin/<sanad.integration>, else the task's own base, else origin/staging. The checks that read
  // this list (pre-review's places check, the review brief) then prove a place the round's places step closed against
  // the base it was closed on. Which wins: this order wins over the older "task.json's base only" here.
  let into = '';
  if (typeof t.repo === 'string' && t.repo) {
    try { into = execFileSync('git', ['config', '--get', 'sanad.integration'], { cwd: t.repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { into = ''; }
  }
  if (/^[\w./-]+$/.test(into) && !into.startsWith('-')) return 'origin/' + into.replace(/^(?:refs\/remotes\/)?origin\//, '');
  if (typeof t.base === 'string' && t.base) return t.base.startsWith('-') ? '' : t.base;
  return 'origin/staging';
}

// Writes the auto outcome on each place that has none of the builder's (empty, `was:` or an older `auto:`); every
// other line of the file stays. The check proves each one again; the line is there for the reader.
export function writeAuto(file, auto) {
  if (!auto.size) return 0;
  const text = fs.readFileSync(file, 'utf8');
  const rows = text.split(/\r?\n/);
  let n = 0;
  for (let i = 0; i < rows.length; i++) {
    const m = PLACE.exec(rows[i]);
    if (!m || !auto.has(Number(m[1]))) continue;
    const p = { n: Number(m[1]), mark: m[2] || '', name: m[3], file: m[4], fn: m[5] || FILE_PART, lines: m[6].trim(), outcome: m[7].trim() };
    if (p.mark === 'gone' || (p.outcome && !WAS.test(p.outcome) && !AUTO.test(p.outcome)) || p.outcome === auto.get(p.n)) continue;
    rows[i] = placeLine({ ...p, mark: p.mark === 'changed' ? '' : p.mark, outcome: auto.get(p.n) });
    n++;
  }
  if (n) fs.writeFileSync(file, rows.join(text.includes('\r\n') ? '\r\n' : '\n'));
  return n;
}

// "file:web/src/**/x.ts" as a regular expression over a list path.
function globRe(glob) {
  const body = glob.replace(/\\/g, '/').split(/(\*\*|\*)/)
    .map(part => (part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join('');
  return new RegExp('^' + body + '$');
}

// Which places one --set names: pick(place) → boolean; explicit (P-numbers) replaces a written outcome.
export function selector(which) {
  const w = String(which).trim();
  if (/^P\d+(?:\s*,\s*P\d+)*$/i.test(w)) {
    const nums = new Set(w.split(',').map(x => Number(x.trim().slice(1))));
    return { pick: p => nums.has(p.n), explicit: true };
  }
  const file = /^file:(.+)$/i.exec(w);
  if (file) { const re = globRe(file[1].trim()); return { pick: p => re.test(p.file), explicit: false }; }
  const name = /^name:(.+)$/i.exec(w);
  if (name) return { pick: p => p.name === name[1].trim(), explicit: false };
  // 2026-11-19: every place of one function, by its label on the list or by its bare or Type.name form.
  const fn = /^fn:(.+)$/i.exec(w);
  if (fn) {
    const want = fn[1].trim();
    return { pick: p => { const l = readLabel(p.fn); return p.fn === want || Boolean(l && (l.bare === want || (l.scope && `${l.scope}.${l.bare}` === want))); }, explicit: false };
  }
  throw usage(`--set: "${w}" is not P<n>[,P<m>], file:<path>, name:<name> or fn:<function>`);
}

// Writes the outcome of each --set into the list's own lines; every other line of the file stays as it is.
export function closePlaces(file, sets, { checkCount, aside } = {}) {
  const text = fs.readFileSync(file, 'utf8');
  if (!parsePlaces(text)) throw usage(`${file} is not a places list (no Repo: and Names: header)`);
  const rows = text.split(/\r?\n/);
  const counts = [];
  for (const { which, outcome } of sets) {
    const sel = selector(which);
    const reason = openReason({ mark: '', outcome }, checkCount, undefined, aside);
    if (reason) throw usage(`--set ${which}: ${reason}`);
    let n = 0;
    const closed = [], nums = [];
    for (let i = 0; i < rows.length; i++) {
      const m = PLACE.exec(rows[i]);
      if (!m) continue;
      const p = { n: Number(m[1]), mark: m[2] || '', name: m[3], file: m[4], fn: m[5] || FILE_PART, lines: m[6].trim(), outcome: m[7].trim() };
      // A (gone) place is written only when it is named by number (2026-11-18: one that no file uses any more has
      // no outcome and stays open until `none: <reason>` is written on it).
      // An outcome set aside by the tool (`was: …`, 2026-11-19) is no outcome: file:, name: and fn: fill it too.
      if ((p.mark === 'gone' && !sel.explicit) || !sel.pick(p) || (!sel.explicit && p.outcome && !WAS.test(p.outcome))) continue;
      if (p.mark === 'changed') p.mark = '';
      rows[i] = placeLine({ ...p, outcome });
      closed.push(`P${p.n} · ${where(p)}`);
      nums.push(p.n);
      n++;
    }
    if (!n) throw usage(`--set ${which}: no ${sel.explicit ? '' : 'open '}place matches`);
    counts.push({ which, outcome, n, closed, nums });
  }
  fs.writeFileSync(file, rows.join(text.includes('\r\n') ? '\r\n' : '\n'));
  return counts;
}

// 2026-11-19: an outcome written with --close was judged on the code as it is now, so the hash of that code is
// stored for each place it closed: a later change of its use lines reopens it, and the edits made between the last
// refresh and the close do not. Only the `Uses:` line of the file changes. false when the stored repo is gone: the
// hashes of the last refresh then stand. (An outcome typed by hand has no such moment: it is compared with the code
// of the last refresh.)
export function stampUses(file, numbers) {
  const text = fs.readFileSync(file, 'utf8');
  const list = parsePlaces(text);
  if (!list || !numbers.length || !fs.existsSync(list.repo)) return false;
  const now = writePlaces({ repo: list.repo, out: file, dry: true });
  const uses = { ...list.uses };
  for (const n of numbers) if (now.uses[n]) uses[n] = now.uses[n];
  const rows = text.split(/\r?\n/);
  const at = rows.findIndex(l => l.startsWith('Uses: ')), after = rows.findIndex(l => l.startsWith('Searched: '));
  if (at < 0 && after < 0) return false;
  if (at >= 0) rows[at] = `Uses: ${JSON.stringify(uses)}`; else rows.splice(after + 1, 0, `Uses: ${JSON.stringify(uses)}`);
  fs.writeFileSync(file, rows.join(text.includes('\r\n') ? '\r\n' : '\n'));
  return true;
}

// 2026-11-17 (audit, "distinct methods collapse into a single place"): why an open place has no outcome of its
// own, when a gone place used to cover it together with another function of the same name (a list from before
// a place was one declaration, or a second function of that name that now uses the searched name). '' when
// that is not so. The old outcome stays on the gone line; it is never taken for either function.
const SHOWN_OUTCOME = 60;
function splitNote(p, places) {
  const mine = readLabel(p.fn);
  if (!mine) return '';
  const covers = (was, l) => l && l.bare === was.bare && (!was.scope || was.scope === l.scope);
  for (const g of places) {
    const was = g.mark === 'gone' && g.name === p.name && g.file === p.file && String(g.outcome || '').trim() ? readLabel(g.fn) : null;
    if (!was || was.line || was.sig !== undefined || !covers(was, mine)) continue;
    const parts = places.filter(q => q.mark !== 'gone' && q.name === p.name && q.file === p.file && covers(was, readLabel(q.fn)));
    const had = g.outcome.trim().length > SHOWN_OUTCOME ? g.outcome.trim().slice(0, SHOWN_OUTCOME - 1) + '…' : g.outcome.trim();
    if (parts.length > 1) return `split from P${g.n} (${g.fn} → ${had}): ${parts.length} functions named ${was.bare} use ${p.name} in this file, and each is its own place with its own outcome`;
  }
  return '';
}

// 2026-11-18 (repair round): does this live place still use its name as code? A doc or text file never does; in any
// other file, at least one of its listed lines holds the name outside a comment and a string. A file or line that
// cannot be read counts as code (the old rule), never as a leftover.
const DOC_FILE = /\.(?:md|mdx|markdown|txt|rst|adoc|csv|json|ya?ml|html?)$/i;
function liveCode(repo, p) {
  if (DOC_FILE.test(p.file)) return false;
  let lines;
  try { lines = fs.readFileSync(path.join(repo, p.file), 'utf8').split(/\r?\n/); } catch { return true; }
  const nums = [...String(p.lines).matchAll(/\d+/g)].map(m => Number(m[0]));
  if (!nums.length || String(p.lines).includes('more')) return true;
  // A Type.Member name is searched by its member word (2026-11-19), so that word as code counts too.
  const tm = TYPE_MEMBER.exec(p.name) || DATA.exec(p.name);
  const re = new RegExp(`(?<![\\w$])(?:${escapeRe(p.name)}${tm ? '|' + escapeRe(tm[2]) : ''})(?![\\w$])`);
  return nums.some(n => n < 1 || n > lines.length || re.test(codeOnly(lines[n - 1])));
}

export function checkPlaces(list, { checkCount, auto, aside } = {}) {
  // A caller that names no auto map gets the one of the list's own task base (readPlaces and refreshPlaces set it).
  if (auto === undefined) auto = autoClosed(list, { base: list.base, aside });
  const live = list.places.filter(p => p.mark !== 'gone');
  const open = live.map(p => ({ p, why: openReason(p, checkCount, auto, aside) })).filter(x => x.why).map(x => {
    const split = x.why === 'no outcome' ? splitNote(x.p, list.places) : '';
    return split ? { ...x, why: split, split: true } : x;
  });
  // 2026-11-18 (audit): a name that was renamed turned every one of its places (gone) with no outcome, and the
  // check read "0 place(s), 0 open" though the callers still use the rule under its new name. A (gone) place with
  // no outcome stays open while no live place of its name is left: write none: <reason> after its →, or add the
  // new name with --names (its places are then listed) and say so in the reason. One of several places of a name
  // that lost its file is still gone and needs nothing.
  // 2026-11-18 (repair round): one leftover mention of the old name (a spec text, a comment, an alias) kept a live
  // place of the name and switched this off, so P2..P8 stayed (gone) with no outcome and unjudged. A (gone) place
  // with no outcome is open whatever else is live: it never had an outcome, so nobody judged it. A gone place that
  // has an outcome stays closed.
  // The older rule stays for a name whose other places are real code (a name that lost one of its files). A leftover
  // that is no code does not count as live: a doc file (a spec text), or a line that is only a comment or a string.
  const liveNames = new Set(live.filter(p => liveCode(list.repo, p)).map(p => p.name));
  for (const p of list.places) {
    if (p.mark === 'gone' && !liveNames.has(p.name) && !String(p.outcome || '').trim()) {
      open.push({ p, why: 'no longer found: add its new name with --names, or write none: <reason> after its →', vanished: true });
    }
  }
  const lines = open.map(({ p, why }) => `OPEN: P${p.n} · ${where(p)}${why === 'no outcome' ? '' : ' — ' + why}`);
  // 2026-12-07 (speed part 3 task 4): every place left with the ticket's fault is named, for the plan before code.
  const kept = live.filter(p => KEEP.test(p.outcome.trim()) && !open.some(x => x.p === p));
  for (const p of kept) lines.push(`KEEP: P${p.n} · ${where(p)} — ${KEEP.exec(p.outcome.trim())[1].trim()} (show this line in the plan, before code)`);
  // 2026-12-07 (speed part 3 task 2): how many places the tool closed itself.
  const autoN = auto ? live.filter(p => auto.has(p.n) && !open.some(x => x.p === p) && (!p.outcome.trim() || WAS.test(p.outcome.trim()) || AUTO.test(p.outcome.trim()))).length : 0;
  // 2026-11-19: an F line is closed by the tool and counted apart; a place is never shrunk to a count.
  const folded = (list.folded || []).reduce((n, f) => n + f.uses, 0);
  lines.push(`PLACES: ${tally(live.length, open.length, folded)}${autoN ? `, ${autoN} closed by the tool (changed here, tagged test)` : ''}`);
  return { ok: !open.length, open, count: live.length, folded, kept, auto: autoN, text: lines.join('\n') };
}
// "17 place(s), 0 open, 377 folded"; a list with nothing folded reads as before.
const tally = (count, open, folded) => `${count} place(s), ${open} open${folded ? `, ${folded} folded` : ''}`;

function parse(argv) {
  const o = { set: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--add-changed') { o['add-changed'] = true; continue; }
    if (!['--repo', '--names', '--data', '--out', '--refresh', '--check', '--check-lines', '--close', '--set', '--unfold', '--base', '--wide'].includes(k) || argv[i + 1] === undefined) throw usage('Unknown or empty option: ' + k);
    if (k === '--set') {
      const v = argv[++i], eq = v.indexOf('=');
      if (eq < 1) throw usage('--set needs "<which>=<outcome>", e.g. --set "file:src/Other.tsx=none: another screen\'s own state"');
      o.set.push({ which: v.slice(0, eq), outcome: v.slice(eq + 1).trim() });
      continue;
    }
    o[k.slice(2)] = argv[++i];
  }
  // 2026-11-25: --data <owner.field,...> adds data names (data:<owner>.<field>) to --names.
  if (o.data !== undefined) {
    const items = o.data.split(',').map(s => s.trim()).filter(Boolean);
    const bad = items.filter(s => !DATA.test('data:' + s));
    if (!items.length || bad.length) throw usage(`--data: "${bad.join(', ') || o.data}" is not <owner>.<field> (the owner word and the field, e.g. user.roles)`);
    o.names = [...(o.names ? o.names.split(',') : []), ...items.map(s => 'data:' + s)].join(',');
    delete o.data;
  }
  if (o.close) {
    if (o.out || o.refresh || o.check || o.unfold || o['add-changed'] || o.base) throw usage('--close goes alone, with its --set options');
    if (!o.set.length) throw usage('--close needs at least one --set "<which>=<outcome>"');
    return o;
  }
  if (o.set.length) throw usage('--set goes with --close');
  if (!o.out && !o.refresh && !o.check) throw usage('give --out (make or update a list), --refresh <list>, --check <list> or --close <list>');
  if (o.out && (o.refresh || o.check)) throw usage('--out makes a list; use --refresh or --check on it in another run');
  if (o['add-changed'] && !o.base) throw usage('--add-changed and --base <ref> go together');
  // 2026-12-07 (speed part 3 task 2): --base alone names the base the auto close reads the change against (default: the
  // task's base in task.json beside the list).
  if (o.base && !o['add-changed'] && !o.refresh && !o.check) throw usage('--base goes with --add-changed, --refresh or --check');
  if (o.base && o.base.startsWith('-')) throw usage('--base names a commit, not an option: ' + o.base);
  if (o['add-changed'] && !o.out && !o.refresh) throw usage('--add-changed goes with --out or --refresh: it adds names and searches them');
  if (o.out && (!o.repo || (!o.names && !o['add-changed']))) throw usage('--out needs --repo and --names');
  if (o.unfold && !o.refresh) throw usage('--unfold F<n> goes with --refresh <list>');
  if (o.unfold && !/^F\d+(?:\s*,\s*F\d+)*$/i.test(o.unfold.trim())) throw usage(`--unfold: "${o.unfold}" is not F<n>[,F<m>]`);
  if (o['check-lines'] && !o.check) throw usage('--check-lines goes with --check');
  // 2026-12-08 (C1): --wide "<why>" lists a too-wide name anyway; the why is kept in the list.
  if (o.wide !== undefined && !o.out) throw usage('--wide "<why>" goes with --out: it lets a too-wide name of --names be listed');
  if (o.wide !== undefined && o.wide.trim().length < MIN_REASON) throw usage(`--wide needs a why of at least ${MIN_REASON} characters: why this wide name is the right one`);
  return o;
}

const USAGE = 'Usage: node places.mjs --repo <path> --names <n1,n2,...> [--data <owner.field,...>] --out <places.md> [--add-changed --base <ref>] [--wide "<why>"]\n' +
  '       node places.mjs --refresh <places.md> [--repo <path>] [--unfold <F1,F2>] [--add-changed --base <ref>] [--check <places.md> [--check-lines <check.md>]]\n' +
  '       node places.mjs --check <places.md> [--check-lines <check.md>]\n' +
  '       node places.mjs --close <places.md> --set "<P1,P2 | file:<path> | name:<name> | fn:<function>>=<C<n> | none: <reason>>" [--set ...]\n';

// Not a top-level await (2026-11-12): review-brief.mjs imports this file, so this file's own import of
// review-brief.mjs must wait until this module has finished loading, or the two wait on each other (exit 13).
async function main() {
  try {
    const o = parse(process.argv.slice(2));
    if (o.close) {
      const file = path.resolve(o.close);
      // Each place a --set closed is named (2026-11-14: one file: outcome closed 8 places, and one of them, a
      // function the author had not opened, did not fit the reason; listed, it is seen before review).
      const closedNow = [];
      const aside = asideOf(file, o['check-lines']);
      for (const c of closePlaces(file, o.set, { aside })) {
        process.stdout.write(`CLOSED: ${c.n} place(s) — ${c.which} → ${c.outcome}\n`);
        for (const p of c.closed) process.stdout.write(`  ${p}\n`);
        closedNow.push(...c.nums);
      }
      // The outcomes are written; a search that fails here only leaves the hashes of the last refresh in place.
      try { stampUses(file, closedNow); } catch { /* the stricter hashes stand */ }
      const { count, open, folded } = checkPlaces(readPlaces(file), { aside });
      process.stdout.write(`PLACES: ${tally(count, open.length, folded)} — ${file}\n`);
      return;
    }
    // 2026-12-08 (owner, last fix part 2, C1; test 11 problem 1): a name the author wrote that is too wide stops the run
    // here, before --add-changed and any listing: no places.md is written. A name the list already holds was let in
    // before (with --wide), and a name the tool adds (--add-changed) has no narrower form: neither is counted.
    let wideWhy = {};
    if (o.out && o.names) {
      const outFile = path.resolve(o.out);
      const stored = fs.existsSync(outFile) ? (parsePlaces(fs.readFileSync(outFile, 'utf8')) || { names: [] }).names : [];
      const asked = o.names.split(',').map((s) => s.trim()).filter((n) => n && !stored.includes(n));
      const wide = tooWideNames(path.resolve(o.repo), asked, { skip: [outFile, foldedPath(outFile)] });
      if (wide.length && o.wide === undefined) {
        // 2026-12-21 (Codex review of 1.6.5, C7): "a tool that refuses names every problem of that run in one answer": the
        // names no file uses are searched too (the searches only, nothing listed or written) and named in this same refusal.
        let missing = '';
        try { const { unknown } = writePlaces({ repo: path.resolve(o.repo), names: asked, out: outFile, unknownOnly: true }); missing = unknown.length ? `PLACES: ${unknownLine(unknown)}\n` : ''; }
        catch (error) { if (!(error instanceof UsageError)) throw error; missing = `PLACES: ${error.message}\n`; }
        process.stderr.write(wide.map((w) => tooWideLine(w) + '\n').join('') + missing +
          `No places.md was written. Run again with the narrower name in --names. If ${wide.length > 1 ? 'these names are' : 'this name is'} right, add --wide "<why>": it lists ${wide.length > 1 ? 'them' : 'it'} and keeps the why in places.md.\n`);
        process.exitCode = 2;
        return;
      }
      for (const w of wide) wideWhy[w.name] = o.wide.trim();
    }
    // 2026-11-19 (--add-changed): the changed functions with callers join the names. Names only add, every outcome
    // stays, and the tool writes none.
    let added = [], addNote = '', called = {};
    if (o['add-changed']) {
      const repo = path.resolve(o.repo || readPlaces(path.resolve(o.refresh)).repo);
      const has = new Set([...(o.names ? o.names.split(',') : []), ...(o.refresh ? readPlaces(path.resolve(o.refresh)).names : [])].map(s => s.trim()));
      // A bare name already on the list searches every type: its Type.Member form would only repeat places.
      const changed = changedNames(repo, o.base);
      called = Object.fromEntries(Object.entries(changed.called).filter(([n]) => !(o.names || '').split(',').map((s) => s.trim()).includes(n)));
      added = changed.names.filter(n => !has.has(n) && !has.has(n.slice(n.lastIndexOf('.') + 1)));
      addNote = `ADDED: ${added.length ? added.join(', ') : 'no name'} — ${changed.names.length} changed function(s) with callers against ${o.base}${added.length ? '; each of their places is open' : ', all on the list already'}\n`
        + (changed.more ? `NOTE: ${changed.more} more changed function(s) were not handed over by size-check.mjs (it gave only its printed rows); add them with --names\n` : '');
    }
    // What a run folded, reopened or could not fold, one line each.
    const folds = (list) => !list ? '' : [
      ...(list.folded || []).map(f => `FOLDED: ${foldLine(f)} — all in ${foldedPath(o.out || o.refresh).replace(/\\/g, '/')}; places.mjs --refresh <list> --unfold F${f.n} lists them as open places\n`),
      ...(list.reopened || []).map(n => `UNFOLDED: ${n} — its type is no longer declared, so its folded uses are open places again; add the new Type.Member with --names\n`),
      ...(list.extensions || []).map(n => `NOT FOLDED: ${n} is an extension method (called on any value): every use of the member word is a place\n`),
    ].join('');
    // 2026-11-17: a run that only writes the list still says which open places an older place was split into.
    // 2026-11-18: and which places of a name no file uses any more (the name may have been renamed).
    const splits = (open) => open.filter(x => x.split || x.vanished).map(({ p, why }) => `OPEN: P${p.n} · ${where(p)} — ${why}\n`).join('');
    // 2026-11-18: a name past the file limit says so: it has one place per file.
    // 2026-11-19: a bare wide name is told how to fold the other types.
    const widths = (wide) => [...(wide || [])].map(([name, n]) => `WIDE: ${name} is used in ${n} files (more than ${MAX_FILES}): one place per declaration, as for any name; close many at once with --close <list> --set "name:${name}=<outcome>"${TYPE_MEMBER.test(name) ? '' : '; write it as Type.Member to fold other types'}\n`).join('');
    if (o.out) {
      const list = writePlaces({ repo: path.resolve(o.repo), names: [...(o.names ? o.names.split(',') : []), ...added], out: path.resolve(o.out), called, wideWhy, ...(o['add-changed'] ? { found: { names: added, files: changedFiles(path.resolve(o.repo), o.base) } } : {}) });
      const { count, open, folded } = checkPlaces(list);
      process.stdout.write(`${keptLine(list)}${addNote}${widths(list.wide)}${folds(list)}${splits(open)}PLACES: ${tally(count, open.length, folded)} — written to ${path.resolve(o.out)}; write C<n> or none: <reason> after each →\n`);
    } else {
      let refreshed;
      if (o.refresh) refreshed = refreshPlaces(path.resolve(o.refresh), { repo: o.repo && path.resolve(o.repo), names: added, unfold: o.unfold ? o.unfold.split(',') : [], called, base: o.base });
      // 2026-12-07 (speed part 3 task 2): the places the change touched and a tagged test covers are closed by the tool,
      // written on the list for the reader, and proved again by the check below.
      const listFile = path.resolve(o.check || o.refresh);
      const readNow = () => { const l = readPlaces(listFile); if (o.base) l.base = o.base; return l; };
      const aside = asideOf(listFile, o['check-lines']);
      const autoNow = autoClosed(readNow(), { base: o.base || taskBase(listFile), aside });
      const wrote = writeAuto(listFile, autoNow);
      const autoNote = wrote ? `AUTO: ${wrote} place(s) closed by the tool — the change touched each one, and a changed test is tagged [P<n>] for it, or a changed test file with a test titled [C<k>] loads its file\n` : '';
      if (!o.check) {
        // Round 2 recheck: --refresh alone counts a place closed only by a set-aside line as open, as --check does.
        const { count, open, folded } = checkPlaces(readNow(), { auto: autoNow, aside });
        process.stdout.write(`${keptLine(refreshed)}${addNote}${autoNote}${widths(refreshed && refreshed.wide)}${folds(refreshed)}${splits(open)}PLACES: ${tally(count, open.length, folded)} — refreshed ${path.resolve(o.refresh)}\n`);
      } else {
        // The brief's own numbering, so C<n> here is C<n> in the brief (family 25: every line keeps its number).
        const checkCount = o['check-lines'] ? checkRowsOf(o['check-lines']).length : undefined;
        const r = checkPlaces(readNow(), { checkCount, auto: autoNow, aside });
        process.stdout.write(keptLine(refreshed) + addNote + autoNote + widths(refreshed && refreshed.wide) + folds(refreshed) + r.text + '\n');
        process.exitCode = r.ok ? 0 : 1;
      }
    }
  } catch (error) {
    process.stderr.write('PLACES: ' + error.message + '\n' + USAGE);
    process.exitCode = 2;
    if (!(error instanceof UsageError)) process.stderr.write(String(error.stack || '') + '\n');
  }
}

if (isMain(import.meta.url)) main();
