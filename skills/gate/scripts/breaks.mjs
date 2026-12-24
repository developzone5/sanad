// Write a break list from source lines. The proof checks and runs the list.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { isMain } from './is-main.mjs';
import { breakHits, markNewTests } from './red-proof.mjs';
import { changedTestFiles, declaredTests, defaultBase, testSpans } from './proof-record.mjs';
import { partNames } from './test-names.mjs';
// 2026-12-07 (bench 10, problem 1): a Small or text task has no break plan; add, replace and seed are refused there in one
// line (siblings.mjs noBreakPlan, SMALL_ADVICE).
import { noBreakPlan, SMALL_ADVICE, NO_BREAK_SIZES } from './siblings.mjs';
import { answerHelp } from './help.mjs';

// 2026-12-21 (owner, 1.6.5 item 12): --help is answered before anything else runs (help.mjs).
answerHelp(import.meta.url, `breaks.mjs — writes the proof's break list from source lines; the proof checks and runs the list.
Usage: node breaks.mjs add --breaks <file> --repo <repo> --file <f> --line <n> [--to <n>] (--put <text> | --put-file <file> | --put-from <reviewed commit>:<a>[-<b>]) --must-fail <words> [--base <ref>]
       node breaks.mjs replace --breaks <file> --repo <repo> <the add options> [--nth <k>]   the break of the --must-fail test, rewritten in place
       node breaks.mjs remove --breaks <file> --repo <repo> --name <test title> [--nth <k>]
       node breaks.mjs seed --breaks <file> --repo <repo> --base <ref>
--base: the ref this change starts from, the same one the proof takes (without it, origin/<sanad.integration or staging>).
Exit 0: written. 2: usage error, or a refused break.
Example: node {script} add --breaks /work/notes/shop-142/breaks.json --repo /work/shop --file src/cart.mjs --line 42 --put "return 0;" --must-fail "the total counts each line once"`);

export { noBreakPlan, SMALL_ADVICE, NO_BREAK_SIZES };

const COMMON = ['--breaks', '--repo'];
const ADD = ['--file', '--line', '--to', '--put', '--put-file', '--put-from', '--must-fail', '--base'];
const PUTS = ['--put', '--put-file', '--put-from'];
// 2026-11-29 (owner, task 4 items 9-10; test 5: one wrong line or a stale break forced a rebuild of the whole list three
// times): one break is removed or replaced in place. `--nth <k>` picks the k-th break of that test when it has several.
const REMOVE = ['--name', '--nth'];
const REPLACE = [...ADD, '--nth'];
const USAGE = [
  'Usage: breaks.mjs add --breaks <file> --repo <repo> --file <f> --line <n> [--to <n>] (--put <text> | --put-file <file> | --put-from <reviewed commit>:<a>[-<b>]) --must-fail <words> [--base <ref>]',
  '       breaks.mjs replace --breaks <file> --repo <repo> <the add options> [--nth <k>]   (the break of the --must-fail test, rewritten in place)',
  '       breaks.mjs remove --breaks <file> --repo <repo> --name <test title> [--nth <k>]',
  '       breaks.mjs seed --breaks <file> --repo <repo> --base <ref>',
].join('\n');

function options(args) {
  const [command, ...rest] = args;
  const allowed = command === 'add' ? ADD : command === 'replace' ? REPLACE : command === 'remove' ? REMOVE : command === 'seed' ? ['--base'] : null;
  if (!allowed) throw new Error(USAGE);
  const flags = [...COMMON, ...allowed];
  const opts = new Map();
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i], value = rest[i + 1];
    if (!flags.includes(flag)) throw new Error(`Unknown option: ${flag}`);
    if (opts.has(flag)) throw new Error(`Repeated option: ${flag}`);
    if (value === undefined || (flag !== '--put' && (!value || flags.includes(value)))) {
      throw new Error(`${flag} needs a value.`);
    }
    opts.set(flag, value);
  }
  const required = [...COMMON, ...(command === 'add' || command === 'replace' ? ['--file', '--line', '--must-fail'] : command === 'remove' ? ['--name'] : ['--base'])];
  for (const flag of required) if (!opts.has(flag)) throw new Error(`Missing ${flag}.\n${USAGE}`);
  if (opts.has('--nth')) lineNumber(opts.get('--nth'), '--nth');
  if ((command === 'add' || command === 'replace') && PUTS.filter((f) => opts.has(f)).length !== 1) {
    throw new Error('Supply one of --put, --put-file or --put-from. Use --put-file for code with quotes or shell symbols.');
  }
  return { command, opts };
}

function workingFile(repo, name) {
  const absolute = path.resolve(repo, name.replace(/\\/g, '/'));
  const inTree = (p) => {
    const relative = path.relative(repo, p);
    const first = relative.split(path.sep)[0].toLowerCase();
    return relative && !path.isAbsolute(relative) && first !== '..' && first !== '.git';
  };
  if (!inTree(absolute)) throw new Error(`--file must be inside the working tree: ${name}`);
  const real = fs.realpathSync.native(absolute);
  if (!inTree(real)) throw new Error(`--file must be inside the working tree: ${name}`);
  if (!fs.statSync(real).isFile()) throw new Error(`--file must be a regular file: ${name}`);
  return real;
}

function readText(file) {
  if (!fs.statSync(file).isFile()) throw new Error(`Expected a regular file: ${file}`);
  const bytes = fs.readFileSync(file);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error(`Expected UTF-8 text: ${file}`);
  return text;
}

function lineNumber(value, flag) {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1) throw new Error(`${flag} needs a positive whole line number.`);
  return n;
}

// 2026-11-29 (owner, task 4 item 10; test 5: `--must-fail "[C1],[C2]"` silently made one useless entry): --must-fail
// takes one test title. A comma list of tags ([C1],[C2] or C1, T2) is refused with a line that says so. A title that
// only holds a comma among its words ("shows A, B and C") is still one title.
function refuseTagList(value) {
  const parts = String(value).split(',').map((s) => s.trim());
  if (parts.length > 1 && parts.filter((s) => /^\[?[CT]\d+\]?$/i.test(s)).length >= 2) {
    throw new Error(`--must-fail takes one test title per break, not a list (${value}): add one break per test, each with --must-fail "<that test's title>".`);
  }
}

function addEntry(repo, output, opts) {
  const source = workingFile(repo, opts.get('--file'));
  const replacement = opts.has('--put-file') ? fs.realpathSync.native(opts.get('--put-file')) : null;
  const file = path.relative(repo, source).split(path.sep).join('/');
  if (!path.relative(output, source) || (replacement && !path.relative(output, replacement))) {
    throw new Error('--breaks must be a separate file from the source and replacement.');
  }
  const from = lineNumber(opts.get('--line'), '--line');
  const to = opts.has('--to') ? lineNumber(opts.get('--to'), '--to') : from;
  const text = readText(source);
  // Keep the separators inside the range. Leave the last one in the source.
  const lines = text.split(/(\r?\n)/);
  const count = Math.floor(lines.length / 2) + (lines.at(-1) === '' ? 0 : 1);
  if (to < from || to > count) throw new Error(`Line range ${from}-${to} is outside ${file} (${count} lines).`);
  const find = lines.slice(2 * (from - 1), 2 * to - 1).join('');
  const hits = find ? breakHits(text, find) : 0;
  if (hits !== 1) throw new Error(`Selected text matches ${hits} time(s) in ${file}; it must match exactly once. Use --to to add more lines.`);
  const name = opts.get('--must-fail');
  if (!name.trim()) throw new Error('--must-fail needs words from a test title.');
  refuseTagList(name);
  const put = replacement ? readText(replacement) : opts.has('--put-from') ? reviewedLines(repo, file, opts.get('--put-from')) : opts.get('--put');
  return { name, file, find, put, mustFail: [name] };
}

// 2026-11-22 (owner, PR 3 item 3): a bug the fix itself brought in passes on the base, so "red on the old code" cannot
// prove the reviewer's test for it. The break puts the REVIEWED commit's lines back instead: --put-from
// <commit>:<a>[-<b>] reads lines a..b of the same file as that commit holds them, never typed. The commit must be a
// review pin (refs/sanad/review/<task>/<round>, written by review-brief --pin), so the text is what the reviewer read.
function reviewedLines(repo, file, spec) {
  const m = /^([^:\s]+):(\d+)(?:-(\d+))?$/.exec(String(spec));
  if (!m) throw new Error('--put-from needs <reviewed commit>:<first line>[-<last line>], e.g. 4f52a6d0:38-41.');
  const sha = gitOut(repo, ['rev-parse', '--verify', '-q', `${m[1]}^{commit}`]);
  if (!sha) throw new Error(`--put-from: ${m[1]} is not a commit of this repository.`);
  const pins = gitOut(repo, ['for-each-ref', '--format=%(objectname)', 'refs/sanad/review/']).split(/\r?\n/).filter(Boolean);
  if (!pins.includes(sha)) throw new Error(`--put-from: ${m[1]} is not a reviewed commit (no review pin under refs/sanad/review/ holds it). Use the commit the reviewers read.`);
  // A file, not a folder: `git show` of a folder prints its listing (attack, 2026-11-22).
  if (gitOut(repo, ['cat-file', '-t', `${sha}:${file}`]) !== 'blob') throw new Error(`--put-from: ${file} is not a file in the reviewed commit ${sha.slice(0, 10)}.`);
  let text;
  try { text = execFileSync('git', ['-C', repo, 'cat-file', 'blob', `${sha}:${file}`], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }); }
  catch { throw new Error(`--put-from: ${file} is not a file in the reviewed commit ${sha.slice(0, 10)}.`); }
  const from = lineNumber(m[2], '--put-from'), to = m[3] ? lineNumber(m[3], '--put-from') : from;
  const lines = text.split(/(\r?\n)/);
  const count = Math.floor(lines.length / 2) + (lines.at(-1) === '' ? 0 : 1);
  if (to < from || to > count) throw new Error(`--put-from: lines ${from}-${to} are outside ${file} at ${sha.slice(0, 10)} (${count} lines).`);
  return lines.slice(2 * (from - 1), 2 * to - 1).join('');
}
function gitOut(repo, args) {
  try { return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
}

function seedEntries(repo, base) {
  const git = (...args) => execFileSync('git', args, {
    cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  let from;
  try {
    const commit = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}').trim();
    from = git('merge-base', commit, 'HEAD').trim();
  } catch {
    throw new Error(`No merge base with ${base}.`);
  }
  const top = fs.realpathSync.native(git('rev-parse', '--show-toplevel').trimEnd());
  if (path.relative(repo, top)) throw new Error('--repo must point to the repository root for seed.');
  const changes = git('diff', '--name-status', '-z', '--diff-filter=ADMRT', '--find-renames',
    '--no-ext-diff', '--no-textconv', from, '--').split('\0');
  const files = new Map();
  for (let i = 0; i < changes.length - 1;) {
    const status = changes[i++];
    const old = changes[i++];
    const file = status.startsWith('R') ? changes[i++] : old;
    files.set(file, { old: status === 'A' ? null : old, deleted: status === 'D' });
  }
  for (const file of git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)) {
    files.set(file, { old: files.get(file)?.old ?? null, deleted: false });
  }
  const entries = [];
  for (const file of [...files.keys()].sort()) {
    const { old, deleted } = files.get(file);
    if (deleted || !TEST_FILE.test(file)) continue;
    const text = readText(workingFile(repo, file));
    const before = old === null ? null : git('show', `${from}:${old}`);
    for (const test of markNewTests(text, before, file)) {
      if (!test.isNew) continue;
      const name = test.titles.at(-1);
      if (name?.trim()) entries.push({ name, file: '', find: '', put: '', mustFail: [name] });
    }
  }
  return entries;
}

function readList(file) {
  let contents;
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error('--breaks must be a regular file.');
    contents = readText(file);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const list = JSON.parse(contents);
  if (!Array.isArray(list)) throw new Error('--breaks must hold a JSON array.');
  return list;
}

function updateList(file, update) {
  const lock = file + '.lock';
  const temp = file + '.' + randomUUID() + '.tmp';
  let fd;
  try { fd = fs.openSync(lock, 'wx'); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Break list is locked: ${lock}`);
    throw error;
  }
  try {
    const list = readList(file);
    const written = update(list);
    if (written.length || !fs.existsSync(file)) {
      fs.writeFileSync(temp, JSON.stringify(list, null, 2) + '\n', { flag: 'wx' });
      fs.renameSync(temp, file);
    }
    return written;
  } finally {
    fs.closeSync(fd);
    fs.rmSync(lock, { force: true });
    fs.rmSync(temp, { force: true });
  }
}

const namesTest = (entry, name) => entry?.name === name && Array.isArray(entry.mustFail) &&
  entry.mustFail.length === 1 && entry.mustFail[0] === name;

function add(list, entry) {
  if (list.some(b => namesTest(b, entry.name) && b.file === entry.file && b.find === entry.find && b.put === entry.put)) {
    throw new Error(`Break already exists: ${JSON.stringify(entry.name)}`);
  }
  const empty = (b) => b && b.file === '' && b.find === '' && b.put === '' && namesTest(b, b.name);
  const slot = list.findIndex(b => namesTest(b, entry.name) && empty(b));
  if (slot >= 0) {
    list[slot] = { ...list[slot], ...entry };
    return [list[slot]];
  }
  // 2026-11-30 (light path C, test 6 problem 11): --must-fail takes words of a title, and a seeded empty entry was
  // filled only by its whole title, so 9 empty entries stayed beside the new ones and were removed by hand. The new
  // break takes the place of the ONE seeded empty entry whose title holds its words (as red-proof matches a part: case
  // aside), and the CLI names it. Review (2026-11-30): when several seeded titles hold the words, each test may need its
  // own break, so none is filled: the break is added, and the CLI names the entries it left.
  // 2026-12-21 (owner, 1.6.5 item 8): "one reading of a test's name": the words name a seeded title as the proof reads a
  // mustFail part (test-names.mjs partNames: words of the title, or of one row's title of a table test).
  const covered = list.map((b, i) => (empty(b) && partNames(entry.name, b.name) ? i : -1)).filter((i) => i >= 0);
  if (covered.length !== 1) { list.push(entry); return [entry, [], covered.map((i) => list[i].name)]; }
  const filled = [list[covered[0]].name];
  list[covered[0]] = entry;
  return [entry, filled, []];
}

// The breaks of one test title, with their place in the list; `nth` (1-based) picks one when there are several.
function pick(list, name, nth, verb) {
  const hits = list.map((b, i) => ({ b, i })).filter(({ b }) => namesTest(b, name));
  if (!hits.length) throw new Error(`No break names the test ${JSON.stringify(name)}${verb === 'replace' ? ': use add for a new one' : ''}.`);
  if (nth) {
    if (nth > hits.length) throw new Error(`--nth ${nth}: the test ${JSON.stringify(name)} has ${hits.length} break(s).`);
    return hits[nth - 1].i;
  }
  if (hits.length > 1) {
    throw new Error(`The test ${JSON.stringify(name)} has ${hits.length} breaks; pick one with --nth <k>:\n` +
      hits.map(({ b }, k) => `  ${k + 1}. ${b.file || '(empty slot)'} — ${JSON.stringify(String(b.find || '').split(/\r?\n/)[0].slice(0, 80))}`).join('\n'));
  }
  return hits[0].i;
}

function replace(list, entry, nth) {
  const at = pick(list, entry.name, nth, 'replace');
  if (list.some((b, i) => i !== at && namesTest(b, entry.name) && b.file === entry.file && b.find === entry.find && b.put === entry.put)) {
    throw new Error(`Break already exists: ${JSON.stringify(entry.name)}`);
  }
  list[at] = { ...list[at], ...entry };
  return [list[at]];
}

function remove(list, name, nth) {
  const at = pick(list, name, nth, 'remove');
  return list.splice(at, 1);
}

function seed(list, entries) {
  const counts = new Map();
  for (const b of list) if (namesTest(b, b?.name)) counts.set(b.name, (counts.get(b.name) || 0) + 1);
  const written = entries.filter(b => {
    const count = counts.get(b.name) || 0;
    if (count) counts.set(b.name, count - 1);
    return !count;
  });
  for (const entry of written) list.push(entry);
  return written;
}

// 2026-12-21 (owner, 1.6.5 item 8): "a table test named in mustFail by its template title or by a row's real title gets the
// same answer from `breaks.mjs add`, `red-proof.mjs --check-plan` and the proof's own judgement, before any run." add and
// replace refuse the words red-proof's name check refuses (BREAK UNNAMED): no title of the test files changed since the
// base holds them (read as the proof reads a part: test-names.mjs partNames, so a table test's template title and a row's
// title both name it), and no file of the repository holds them (the break list itself left out).
// 2026-12-21 (Codex review of 1.6.5, A12): `asked` is the ref of --base, as the proof takes it: with a proof that starts from
// another ref than the integration branch, add refused a row's title the plan check of the same proof named. A ref that was
// asked for and has no merge base is refused, as seed refuses it.
// 2026-12-22 (third read of 1.6.5, A12): the plan check refuses such a ref too, and with no ref asked for and no merge base
// with the integration branch add and replace now look in the files alone, as the plan check does: they took any words then,
// and the plan check refused the break they wrote.
// Returns the refusal, or '' when the words name a test or this cannot be told.
export function unnamedPart(repo, output, part, asked = '') {
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  let top, base, files;
  try {
    top = fs.realpathSync.native(git('rev-parse', '--show-toplevel').trim());
    base = asked || defaultBase(top);
    files = changedTestFiles(top, base);
  } catch { return ''; }
  if (!files && asked) return `No merge base with ${asked}. Nothing was written.`;
  const titles = (files || []).flatMap((f) => { try { const t = readText(path.join(top, f)); return [...declaredTests(t, f), ...testSpans(t, f)]; } catch { return []; } }).flatMap((d) => d.titles);
  if (titles.some((t) => partNames(part, t))) return '';
  const own = path.relative(top, output).replace(/\\/g, '/');
  const spec = ['--', '.', ...(own && !own.startsWith('..') && !path.isAbsolute(own) ? [`:(exclude)${own}`] : [])];
  try { execFileSync('git', ['grep', '-q', '-i', '-F', '--untracked', '-e', part, ...spec], { cwd: top, windowsHide: true, stdio: 'ignore' }); return ''; }
  catch (e) { if (e.status !== 1) return ''; }
  return `--must-fail ${JSON.stringify(part)} names no test: no title of the test files changed since ${base} holds these words (nor one row's title of a table test), and no file here holds them; red-proof refuses it the same way (BREAK UNNAMED). Write words of the test's own title, or of one row's title as the runner prints it${asked ? '' : ' (a proof that takes --base <ref>: give the same --base here)'}. Nothing was written.`;
}

function main(args) {
  const { command, opts } = options(args);
  const repo = fs.realpathSync.native(opts.get('--repo'));
  if (!fs.statSync(repo).isDirectory()) throw new Error('--repo must be a directory.');
  const target = path.resolve(opts.get('--breaks'));
  const output = path.join(fs.realpathSync.native(path.dirname(target)), path.basename(target));
  const nth = opts.has('--nth') ? Number(opts.get('--nth')) : 0;
  // A Small task writes no break list: refused before anything is read or locked. remove still works, so a list made
  // by mistake can be emptied.
  if (command !== 'remove' && noBreakPlan(path.dirname(output))) throw new Error(`REFUSED — ${SMALL_ADVICE[0].toUpperCase()}${SMALL_ADVICE.slice(1)}`);
  // After addEntry's own checks of the entry (one title, a real line), before anything is written.
  const named = (entry) => { const refused = unnamedPart(repo, output, entry.mustFail[0], opts.get('--base')); if (refused) throw new Error(refused); return entry; };
  if (command === 'add') {
    const entry = named(addEntry(repo, output, opts));
    const [written, filled, left] = updateList(output, list => add(list, entry));
    console.log(JSON.stringify(written));
    if (filled && filled.length) console.log(`Filled the seeded empty entry: ${JSON.stringify(filled[0])}`);
    if (left && left.length) console.log(`Not filled: ${left.length} seeded empty entries hold these words (${left.map((n) => JSON.stringify(n)).join(', ')}); give each its own break with its whole title, or remove the ones this break covers: breaks.mjs remove --name "<title>"`);
  } else if (command === 'replace') {
    const entry = named(addEntry(repo, output, opts));
    const [written] = updateList(output, list => replace(list, entry, nth));
    console.log(JSON.stringify(written));
    console.log('Replaced 1 break.');
  } else if (command === 'remove') {
    const name = opts.get('--name');
    const [gone] = updateList(output, list => remove(list, name, nth));
    console.log(JSON.stringify(gone));
    console.log('Removed 1 break.');
  } else {
    const entries = seedEntries(repo, opts.get('--base'));
    const written = updateList(output, list => seed(list, entries));
    for (const entry of written) console.log(JSON.stringify(entry));
    console.log(`Seeded ${written.length} break(s).`);
  }
}

if (isMain(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(`BREAKS: ${error.message}`); process.exitCode = 2; }
}
