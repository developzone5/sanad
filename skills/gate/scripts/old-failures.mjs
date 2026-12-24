// old-failures.mjs — what the task's failed full suite says about old failures.
//
// 2026-12-15 (owner, 1.5.0 item 40): "An old failing test stops the work. ... A failure in a test the change does not
// touch is rerun once on the base commit by the tool ... if it fails there too it goes to the end list as "old failure, not
// from this change" with one line, and never blocks. If it passes on the base, it is ours and blocks. No guessing from the
// test's name or text." Built by reading the runner's printed failure lines of both runs.
//
// 2026-12-16 (Codex review PR 113, family 3: old-failure credit, D1-D4, F16-F25, F28, and 13 more in round 2). The owner:
// "simpler means stop understanding free text; trust only a receipt that Sanad's own tool writes when it acts". Which test
// failed is said only by the runner's printed lines (and two runs' lines never match for certain: times, parameters,
// reasons, targets, masked values, installs, caches all broke it). No receipt of Sanad's names a failing test, so no
// failure is ever counted as old: the tool runs nothing on the base commit, the suite stays failed (main's behaviour), and
// one line says so. A baseline.json an earlier build wrote is never read again.
//
// Round 3 (hand-over item 40, owner: "receipts, not text"; the feature comes back): the printed lines only point at test
// files, and the answer comes from receipts this helper writes. After the task's full suite failed (exit 1):
//   1. Each test file the runner's failure lines name (red-proof.mjs failureReasons) that is a tracked test file of this
//      repository, left unchanged by this change, is a candidate (at most MAX_FILES). Text only points; it decides nothing.
//   2. Each candidate runs alone (the suite command with that one file in place of its files: node --test and pytest when
//      every other word is an option or a path that exists, Vitest and Jest by evidence.mjs rerunArgs) through evidence.mjs
//      runCommand, here and in a copy of the base commit (the merge base of HEAD with task.json's base) in a temp folder.
//   3. Both runs' receipts say failed (exit 1): `OLD FAILURE:` and the end list names the file (<notes>/old-failures.json,
//      bound to HEAD; notes.mjs oldFailuresOf). Failed here, passed on the base: `FROM THIS CHANGE:`. Anything else: not
//      checked, with the reason.
//   4. The suite's receipt is never changed: it stays failed and blocks the push as on main. No guard reads this.
// Not checked at all: a suite that exited other than 1, a task with no base, a change to a dependency file. Round 4:
// installed packages (each ignored node_modules folder) are linked into the base copy (the dependency files are
// unchanged, so the base needs the same packages); the links go before the copy is removed.
//
// 2026-12-21 (owner, 1.6.5 item 3): "when the suite ran on the test machine, the tool runs each untouched failing test
// file alone there, on the task's copy there and on a copy of the base commit there, by the same receipt rules, fills the
// list, and removes only the base copy it made. Nothing runs on the main PC. The suite still stays failed, as today."
// Before, a suite on the test machine got "OLD FAILURES NOT CHECKED … where no base copy is run", so the known-failures
// list never filled with two PCs and old failures were compared by hand. Now (compareThere): each candidate runs alone in the
// task's folder there through evidence.mjs runCommand (the same bound, proven run as every check there); the base copy is
// made from the clone there by task-folder.mjs prepare (the tool remote-sync.sh puts in the clone: a worktree at the base
// commit, its own packages, its tree checked against the base commit's), and each run there is judged by the same rules
// as here (exit 1 and no reason; its tree the base commit's before and after, nothing changed). Only that copy is removed
// (task-folder.mjs remove: a folder with the tool's own record of that name); one the removal misses is owned by this
// work folder, so its next sync removes it. Which rule wins: this over "Not checked at all: a suite on the test machine".
//
// 2026-12-22 (owner, 1.6.5 item 3; review findings B10 to B17). On the test machine every candidate is compared, one after
// the other, for at most THERE_LIMIT_MS in all, and the files not reached are named (the limit of MAX_FILES files stays for
// this PC). The run on the base copy there keeps the rules of every other check: its logs and its saved command are masked and
// bounded by evidence.mjs's own evidenceLog and redactCommand, and the pinned Node goes first on its path. No word of its
// command may name a place that is not plainly inside the copy (leavesCopy). On both PCs a failure is an old one only when
// the same test of the same file failed on the base: each failure is read with the file its line names (fileIn), and a
// name that was masked, or a file that cannot be told, is never compared. A task saved with no base uses the base every other
// step uses (proof-record.mjs defaultBase).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { failureReasons } from './red-proof.mjs';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { oldFailuresOf, OLD_FAILURE_WORDS as END_LIST_WORDS, OLD_FAILURES_FILE } from './notes.mjs';

export { oldFailuresOf, END_LIST_WORDS };
/** The end list's line of one old failure. */
export const endListLine = (id) => `${END_LIST_WORDS}: ${id}`;

const MAX_FILES = 5;
/** The whole time the comparison on the test machine may take, once that machine is free (only the removal of the copy comes after). */
export const THERE_LIMIT_MS = 30 * 60 * 1000;
const slash = (p) => String(p).replace(/\\/g, '/');
const fold = (p) => (process.platform === 'win32' || process.platform === 'darwin' ? slash(p).toLowerCase() : slash(p));
const word = (w) => slash(w).split('/').pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
const DEPENDENCY = /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|requirements[^/]*\.txt|requirements\/[^/]+\.txt|constraints[^/]*\.txt|pyproject\.toml|setup\.(?:py|cfg)|Pipfile(?:\.lock)?|poetry\.lock|uv\.lock|[^/]+\.(?:cs|fs|vb)proj|Directory\.(?:Build|Packages)\.props|packages\.lock\.json|go\.(?:mod|sum)|Gemfile(?:\.lock)?|Cargo\.(?:toml|lock))$/i;
const failedRun = (r) => Boolean(r) && r.status === 'failed' && r.nativeExitCode === 1 && !r.reason && !r.signal;
const passedRun = (r) => Boolean(r) && r.status === 'passed' && r.nativeExitCode === 0 && !r.reason && !r.signal;
// The options that take the next word as their value. node: every `--opt=...` of `node --help` (v25). pytest: every option
// with an argument in pytest -h ("Complete Help Output", optional ones too: argparse takes the next word), pytest-xdist and
// pytest-cov. Vitest and Jest: evidence.mjs rerunArgs.
const VALUE_OPTIONS = {
  node: new Set(('--allow-fs-read --allow-fs-write --build-sea --build-snapshot-config -C --conditions --cpu-prof-dir --cpu-prof-interval --cpu-prof-name '
    + '--diagnostic-dir --disable-proto --disable-warning --dns-result-order --env-file --env-file-if-exists -e --eval --experimental-config-file --loader '
    + '--experimental-loader --experimental-sea-config --heap-prof-dir --heap-prof-interval --heap-prof-name --heapsnapshot-near-heap-limit --heapsnapshot-signal '
    + '--icu-data-dir --import --input-type --debug-port --inspect-port --inspect-publish-uid --localstorage-file --max-http-header-size '
    + '--max-old-space-size-percentage --network-family-autoselection-attempt-timeout --openssl-config --redirect-warnings --report-directory --report-dir '
    + '--report-filename --report-signal -r --require --run --secure-heap --secure-heap-min --snapshot-blob --test-concurrency --test-coverage-branches '
    + '--test-coverage-exclude --test-coverage-functions --test-coverage-include --test-coverage-lines --test-global-setup --experimental-test-isolation '
    + '--test-isolation --test-name-pattern --test-reporter --test-reporter-destination --test-rerun-failures --test-shard --test-skip-pattern --test-timeout '
    + '--title --tls-cipher-list --tls-keylog --trace-event-categories --trace-event-file-pattern --trace-require-module --unhandled-rejections '
    + '--use-largepages --v8-pool-size --watch-kill-signal --watch-path').split(' ')),
  pytest: new Set(('-k -m --maxfail --pdbcls --capture --lfnf --last-failed-no-failures --cache-show --durations --durations-min --verbosity -r --report-chars '
    + '--show-capture --tb --color --code-highlight --pastebin --junitxml --junit-xml --junitprefix --junit-prefix -W --pythonwarnings --max-warnings --ignore '
    + '--ignore-glob --deselect --confcutdir --import-mode --doctest-report --doctest-glob -c --config-file --rootdir --basetemp -p --debug -o --override-ini '
    + '--assert --log-level --log-format --log-date-format --log-cli-level --log-cli-format --log-cli-date-format --log-file --log-file-mode --log-file-level '
    + '--log-file-format --log-file-date-format --log-auto-indent --log-disable -n --numprocesses --maxprocesses --max-worker-restart --ramp --dist '
    + '--maxschedchunk --cov --cov-report --cov-config --cov-fail-under --cov-precision --cov-context').split(' ')),
};

// A file as a runner printed it (relative to `cwd`, absolute, or a file: URL), as its path from `top`; '' when outside.
function fromTop(file, cwd, top) {
  let f = String(file || '').trim();
  if (/^file:\/\//i.test(f)) f = f.replace(/^file:\/\/(?:localhost)?/i, '').replace(/^\/([A-Za-z]:)/, '$1');
  if (!f) return '';
  const rel = slash(path.relative(top, path.resolve(cwd, f)));
  return !rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel) ? '' : rel;
}

// The file a runner's line names, as git writes it, or '' when it is not certain (B16): read from the folder `rel` of the tree
// the run ran in (`roots`: that tree's folder, in each way it can be written), and only a file of `files` (folded path →
// the path) counts. A longer name that only ends like one is another file.
function fileIn(name, { roots, rel = '', files }) {
  let n = slash(name || '').trim();
  if (/^file:\/\//i.test(n)) {
    n = n.replace(/^file:\/\/(?:localhost)?/i, '').replace(/^\/([A-Za-z]:)/, '$1');
    try { n = decodeURIComponent(n); } catch { /* as printed */ }
  }
  if (!n) return '';
  if (!/^(?:[A-Za-z]:)?\//.test(n)) return files.get(fold(path.posix.join(slash(rel), n))) || '';
  const root = roots.map((r) => slash(r).replace(/\/+$/, '')).find((r) => n.toLowerCase().startsWith(r.toLowerCase() + '/'));
  return root ? files.get(fold(path.posix.normalize(n.slice(root.length + 1)))) || '' : '';
}
// A title two runs can be compared by: named, with nothing masked in it (two tests can differ only in the masked part).
const comparable = (title) => Boolean(title) && !title.includes('[REDACTED]');
// A file as one argument: a name that starts with "-" would be read as an option (B17).
const asArgument = (file) => (file.startsWith('-') ? `./${file}` : file);

// The suite command with one test file (`file`, from `spec.cwd`) in place of the files and folders it named; null when
// there is no certain way to run that file alone.
// Round 4: `bad(value)` is true for an option value that would make the base run load or change this tree (a path into
// it written absolutely, or a file this change changed or added): no rerun then.
async function aloneArgs(spec, file, bad = () => false) {
  const exe = word(spec.executable), args = spec.args || [];
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) return null;
  let lead = -1;
  if (exe === 'node' && args[0] === '--test') lead = 1;
  else if (exe === 'pytest' || exe === 'py.test') lead = 0;
  else if (/^(?:python[\d.]*|py)$/.test(exe) && args[0] === '-m' && args[1] === 'pytest') lead = 2;
  if (lead < 0) {
    // Only a direct Vitest or Jest command: npm or another script may run anything, the whole suite again.
    const first = slash(args[0] || ''), named = word(args.find((a) => !a.startsWith('-')) || '');
    const runner = /^(?:vitest|jest)$/.test(exe) ? exe : exe === 'npx' && /^(?:vitest|jest)$/.test(named) ? named
      : exe !== 'node' ? '' : /(?:^|\/)node_modules\/vitest\/vitest\.mjs$/i.test(first) ? 'vitest' : /(?:^|\/)node_modules\/(?:jest|jest-cli)\/bin\/jest(?:\.js)?$/i.test(first) ? 'jest' : '';
    // Coverage is left out of a run of one file (its thresholds fail a file that passes); `--coverage.x 90` is unclear.
    if (!runner || args.some((a) => /^--coverage./.test(a) && !a.includes('=')) || args.some((a) => !TEST_FILE.test(slash(a)) && bad(a.includes('=') ? a.slice(a.indexOf('=') + 1) : a))) return null;
    const { rerunArgs } = await import('./evidence.mjs');
    const kept = args.filter((a) => !/^--coverage(?:$|[.=])/.test(a));
    if (runner !== 'jest') return rerunArgs(spec.executable, kept, [file], runner, '');
    // 2026-12-22 (review of 1.6.5, still open in its second read): Jest reads a file name as a pattern, so saves.test.js ran
    // web/saves.test.js too, and that file's failure hid this one's answer. --runTestsByPath runs the exact file only. After
    // `--` Jest reads no option, so such a command has no certain way.
    if (kept.indexOf('--') > (exe === 'npx' ? kept.findIndex((a) => word(a) === 'jest') : -1)) return null;
    return rerunArgs(spec.executable, kept.filter((a) => a !== '--runTestsByPath'), ['--runTestsByPath', file], runner, '');
  }
  // An option of the runner's list (VALUE_OPTIONS; node reads `_` as `-`) keeps its value, the next word; any other option
  // is a flag; `--opt=value` is one word. `--` leaves node's shape unclear: no rerun. Coverage and sharding are left out of a
  // run of one file (pytest-cov: --no-cov), and pytest gets the file first, so no option with an optional value takes it.
  // 2026-12-17 (owner, item 3 after 1.6.0: PR 113's "known, safe side", 113-4a): for pytest, `--` ends its options, so
  // every word after it is a file or folder (it must exist, as any other) and is left out like them; node keeps `--`
  // unclear.
  const node = lead === 1, keep = [], values = VALUE_OPTIONS[node ? 'node' : 'pytest'];
  let cov = false, rest = false;
  for (let i = lead; i < args.length; i++) {
    const a = args[i];
    if (a === '--' && !rest) { if (node) return null; rest = true; continue; }
    if (rest || !a.startsWith('-')) { if (!fs.existsSync(path.resolve(spec.cwd || '.', a))) return null; continue; }
    const name = node ? a.split('=')[0].replace(/_/g, '-') : a.split('=')[0];
    const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : values.has(name) && args[i + 1] !== undefined && !args[i + 1].startsWith('-') ? args[++i] : null;
    if (v !== null && bad(v)) return null;
    if (node ? /^--(?:experimental-test-coverage|test-coverage-.+|test-shard)$/.test(name) : /^--cov(?:-|$)/.test(name)) { cov = true; continue; }
    keep.push(a, ...(v !== null && !a.includes('=') ? [v] : []));
  }
  return node ? [...args.slice(0, lead), ...keep, file] : [...args.slice(0, lead), file, ...keep, ...(cov ? ['--no-cov'] : [])];
}

/**
 * Each failing test as the runner named it: { file, title } ('' for a failure of the whole file). 2026-12-20 (second read of PR
 * 118): failureReasons names a Jest test by its file alone and a pytest case by its test, so a new one looked like an old one;
 * their own lines ("● shop › saves" under its FAIL line, "FAILED file::test[case]") name each.
 */
export function failingTests(text) {
  const list = failureReasons(text).map((w) => { const [f, ...title] = String(w.name).split(' > '); return { file: slash(f).trim(), title: title.join(' > ').trim() }; });
  // Third read of PR 118: the runner's own failure lines are sure, so each counts even when failureReasons missed its file (a
  // Jest file with a space, a pytest case seen only in its progress line); a pytest case name keeps its [ ] part whole,
  // spaces and " - " inside it too.
  const own = new Map(), add = (file, title) => own.set(`${file}\n${title}`, { file, title });
  // Last read: one bracket inside another too ("test_a[arr[0] is empty]").
  const CASE = '((?:[^\\s\\[]|\\[(?:[^\\[\\]]|\\[[^\\]]*\\])*\\])+)';
  // B17: a file with a space in its path too, up to its first "::" (its cases were read as one test).
  const FILE = '(\\S(?:(?!::).)*?)';
  const PY = new RegExp(`^(?:FAILED|ERROR) ${FILE}::${CASE}(?: - .*)?$`), PY_PROGRESS = new RegExp(`^${FILE}::${CASE}\\s+(?:FAILED|ERROR)(?:\\s+\\[\\s*\\d+%\\])?\\s*$`);
  let jest = '';
  for (const raw of String(text).replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    const head = /^\s*(FAIL|PASS)\s+(.+?)(?:\s+\([\d.]+ ?m?s\))?\s*$/.exec(raw), bullet = /^\s*●\s+(.+?)\s*$/.exec(raw), py = PY.exec(raw) || PY_PROGRESS.exec(raw);
    if (head) jest = head[1] === 'FAIL' ? slash(head[2]) : '';
    else if (bullet && jest && bullet[1] !== 'Console') add(jest, bullet[1]);
    else if (py) add(slash(py[1]), py[2].trim().replace(/::/g, ' > '));
  }
  const named = [...own.values()];
  return [...list.filter((w) => !named.some((o) => o.file === w.file)), ...named];
}

/**
 * After a failed run of the task's full suite: null when there is nothing to say (the run passed, or it stopped for another
 * reason than its tests), else { receipt, lines }: the receipt as it was (failed, always) and one line per test file
 * checked (the top of this file). `run` is evidence.mjs runCommand unless given; `limitMs`: the whole comparison there.
 */
export async function checkOldFailures({ receipt, spec, notesDir, sessionBase = '', run = null, note = () => {}, limitMs = THERE_LIMIT_MS }) {
  if (!receipt || receipt.status !== 'failed' || receipt.reason || receipt.signal || !Number.isInteger(receipt.nativeExitCode) || receipt.nativeExitCode === 0) return null;
  if (!notesDir || !spec || typeof spec.executable !== 'string') return null;
  const not = (why) => ({ receipt, lines: [`OLD FAILURES NOT CHECKED: ${why}; the suite stays failed`] });
  const top = receipt.source && typeof receipt.source.toplevel === 'string' ? path.resolve(receipt.source.toplevel) : '';
  // The task's notes folder is the repository's own (evidence.mjs names the folder of the suite's wait record). 2026-12-22 (third
  // review of 1.6.5): with `sessionBase` there is no task: a task.json in the given folder is another one's, and its base was used.
  if (top && !sessionBase) { try { notesDir = (await import('./notes-dir.mjs')).taskDirOf(top) || notesDir; } catch { /* the folder given */ } }
  // A record of an earlier run says nothing about this one.
  fs.rmSync(path.join(notesDir, OLD_FAILURES_FILE), { force: true });
  if (receipt.nativeExitCode !== 1) return not(`the suite exited ${receipt.nativeExitCode}, not 1 (tests that failed), so it stopped for another reason`);
  const remote = word(spec.executable) === 'ssh' || Boolean(spec.remote);
  if (!top) return not(remote ? 'the suite ran on the test machine' : 'the run names no repository');
  let task = null;
  if (!sessionBase) try { task = JSON.parse(fs.readFileSync(path.join(notesDir, 'task.json'), 'utf8')); } catch { /* no task */ }
  // B14: a task started without --base saves an empty one: the integration branch every other step then uses is the base.
  // 2026-12-22 (review of 1.6.5): a session with no task names no base either; the caller then gives that same branch (`sessionBase`).
  const taskBase = !task ? sessionBase : typeof task.base === 'string' && task.base ? task.base : (await import('./proof-record.mjs')).defaultBase(top);
  if (!taskBase || taskBase.startsWith('-')) return not('the task names no base (task.json)');
  const git = (...a) => execFileSync('git', a, { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let head, base, changed, tracked, ignored, names, baseNames, baseTree;
  try {
    head = git('rev-parse', 'HEAD');
    base = git('merge-base', 'HEAD', taskBase);
    baseTree = git('rev-parse', `${base}^{tree}`);
    const list = (...a) => git(...a).split('\0').filter(Boolean).map(fold);
    changed = [...list('diff', '--name-only', '--no-renames', '-z', base, '--'), ...list('ls-files', '--others', '--exclude-standard', '-z')];
    tracked = new Set(list('ls-files', '-z'));
    // 1.6.5 item 3: each tracked file as git writes it (a name read from the test machine's lines is folded on Windows).
    const named = (...a) => new Map(git(...a).split('\0').filter(Boolean).map((f) => [fold(f), slash(f)]));
    names = named('ls-files', '-z');
    baseNames = named('ls-tree', '-r', '--name-only', '--full-tree', '-z', base);
    ignored = git('ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z').split('\0').filter(Boolean)
      .filter((f) => /(?:^|\/)node_modules(?:\/|$)/.test(f)).map((f) => f.replace(/\/+$/, ''));
  } catch { return not('git cannot read the base commit of the task'); }
  if (base === head) return not('the base commit is this commit');
  if (changed.some((f) => DEPENDENCY.test(f))) return not('this change changes a dependency file, so the base commit needs other packages');
  const at = base.slice(0, 7);
  const read = (f) => { try { return f ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; } };
  // Each failing test as the runner named it: its file, and its own title ('' for a failure of the whole file).
  const failsOf = (r) => failingTests(read(r && r.stdout) + '\n' + read(r && r.stderr));
  const failing = failsOf(receipt), raw = failing.map((w) => w.file);
  // 1.6.4 item 7: the repository's known failures on this very base commit (none when the base changed).
  const store = await knownStore(top);
  // 2026-12-20 (Codex attack on PR 118): a new failure inside a listed file was called old. A file counts as known only when
  // every test of it that fails now is one the list saw fail on the base; any other failure is compared as a new one.
  // The second read: a name is one tracked file only, the longest path it ends with ("ui/user.test.js" is never "user.test.js");
  // here it is read from the folder the suite ran in. A file with no failing test of its own, or a failure with no title, is
  // never known from the list.
  // Third read: a suite on the second PC runs in the folder its command for this PC names (`here`), so a relative name is read
  // from that folder first ("user.test.js" run in web/ is web/user.test.js).
  // 1.6.5 item 3: a suite whose line names its folder there is read from the same folder here (suitePlace).
  const place = remote ? await suitePlace(spec, top) : null;
  const suiteCwd = path.resolve((place && place.cwd) || (remote && spec.here && spec.here.cwd) || spec.cwd || top), inRepo = [...tracked];
  const trackedOf = (name) => {
    // B16: with the suite's folder there known, a name is read from that folder only, never from how a longer path ends.
    if (place && !place.why) return fold(fileIn(name, { roots: [place.target.repo], rel: place.rel, files: names }));
    const n = fold(name), at = fold(fromTop(name, suiteCwd, top));
    if (at && (!remote || tracked.has(at))) return at;
    return inRepo.filter((t) => n === t || n.endsWith('/' + t)).sort((a, b) => b.length - a.length)[0] || '';
  };
  const isFile = (name, f) => trackedOf(name) === fold(f);
  const seen = (f) => { const now = failing.filter((w) => isFile(w.file, f)); return now.length > 0 && now.every((w) => comparable(w.title) && (store.tests[f] || []).includes(w.title)); };
  const listed = store && store.base === base ? store.files.filter((f) => tracked.has(fold(f)) && !changed.includes(fold(f))) : [];
  const known = new Set(listed.filter(seen));
  const knownLine = (file) => `OLD FAILURE: ${file} — on this repository's list of tests that already fail on the base commit ${at} (Sanad's own state folder, from an earlier run alone there): ${END_LIST_WORDS}; not compared again; the suite stays failed`;
  const isKnown = (f) => [...known].some((k) => fold(k) === fold(f));
  const lines = [], old = [], from = [], tests = {};
  const id = (r) => (r && r.runId) || 'none';
  // One candidate's two runs alone, judged by the same rules on both PCs (`on`: '' here, ' on <host>' on the test machine).
  // `hereRoots` and `baseRoots`: the folder of the tree each run ran in, `rel`: the suite's folder inside it.
  // B16: a runner can run more than the one file (Jest and Vitest read it as part of a name), so each failure counts with the
  // file its own line names: an old failure is one whose file and title both failed on the base.
  const judge = (file, here, there, { on = '', hereRoots, baseRoots, rel }) => {
    const failsIn = (r, roots, files) => failsOf(r).map((w) => ({ ...w, at: fileIn(w.file, { roots, rel, files }) }));
    const all = failsIn(here, hereRoots, names), mine = all.filter((w) => fold(w.at) === fold(file));
    const onBase = failsIn(there, baseRoots, baseNames).filter((w) => fold(w.at) === fold(file)).map((w) => w.title);
    const lost = all.find((w) => !w.at), masked = mine.find((w) => !comparable(w.title)), fresh = mine.find((w) => !onBase.includes(w.title));
    const alone = on ? `alone${on}` : 'alone here';
    // The second read: a test of this file that failed in the whole suite and not alone here was compared with nothing.
    const beside = failing.find((w) => isFile(w.file, file) && !mine.some((x) => x.title === w.title));
    const unsure = (why) => lines.push(`OLD FAILURES NOT CHECKED: ${file} — ${why}; the suite stays failed`);
    if (failedRun(here) && failedRun(there) && lost) {
      unsure(`"${lost.title || lost.file}" failed in the run alone, and its line names no file of this repository for sure`);
    } else if (failedRun(here) && beside && (failedRun(there) || (passedRun(there) && all.length && all.every((w) => w.at) && !mine.length))) {
      unsure(`"${beside.title || file}" failed in the whole suite and not when this file ran alone`);
    } else if (failedRun(here) && failedRun(there) && masked) {
      unsure(`the name of a failing test ${masked.title ? 'holds a masked value' : 'is not in the output'}, so it cannot be compared with the base commit ${at}`);
    } else if (failedRun(here) && failedRun(there) && fresh) {
      unsure(onBase.length ? `it fails on the base commit ${at} too, but "${fresh.title}" fails here and not there` : `"${fresh.title}" fails here, and the failed run on the base commit ${at} names no failing test of this file`);
    } else if (failedRun(here) && failedRun(there)) {
      old.push(file); tests[file] = [...new Set(onBase)].filter(comparable);
      lines.push(`OLD FAILURE: ${file} — fails ${alone} (receipt ${id(here)}) and alone on the base commit ${at}${on} (receipt ${id(there)}): ${END_LIST_WORDS}; the suite stays failed`);
    } else if (failedRun(here) && passedRun(there)) {
      from.push(file);
      lines.push(`FROM THIS CHANGE: ${file} — fails ${alone} (receipt ${id(here)}) and passes alone on the base commit ${at}${on} (receipt ${id(there)})`);
    } else {
      unsure(passedRun(here) ? `it passes ${alone} (receipt ${id(here)}), so it fails only beside other tests` : 'its runs alone gave no plain pass or fail');
    }
  };
  // Round 4: the run alone must see the code the suite saw at its end.
  const sameCode = (here) => Boolean(here && here.source && here.source.treeBefore && here.source.treeBefore === (receipt.source && receipt.source.treeAfter));
  const changedLine = (file) => `OLD FAILURES NOT CHECKED: ${file} — the code changed after the suite ran; the suite stays failed`;
  const noWay = (file) => `OLD FAILURES NOT CHECKED: ${file} — the suite command has no certain way to run one file alone; the suite stays failed`;
  const moreLine = (n) => `OLD FAILURES NOT CHECKED: ${n} more failing test file(s), only the first ${MAX_FILES} run alone; the suite stays failed`;
  if (remote) {
    // The test machine's runner prints its own paths: a name counts only when it is a tracked file read from the suite's
    // folder there; with that folder not known, also one that ends with "/<a tracked file>" (the longest).
    const all = [...new Set(raw.map(trackedOf).filter((f) => f && TEST_FILE.test(f) && !changed.includes(f)))].map((f) => names.get(f) || f);
    if (!all.length) return not('the runner names no failing test file of this repository that this change leaves as it was');
    if (place.why && !all.some(isKnown)) return not(place.why);
    for (const f of all.filter(isKnown)) { old.push(f); lines.push(knownLine(f)); }
    const files = all.filter((x) => !isKnown(x));
    if (files.length && place.why) lines.push(`OLD FAILURES NOT CHECKED: any other failing test file — ${place.why}; the suite stays failed`);
    else if (files.length) {
      const cwd = place.cwd;
      // A value that names a file this change changed or added; a place outside the copy is leavesCopy's to refuse.
      const bad = (v) => changed.includes(fold(fromTop(v, cwd, top)));
      await compareThere({ spec, place, top, base, baseTree, files, notesDir, note, run, limitMs,
        alone: (file) => aloneArgs({ executable: place.words[0], args: place.words.slice(1), cwd }, asArgument(slash(path.relative(cwd, path.join(top, file)))), bad),
        judge, sameCode, out: { push: (l) => lines.push(l), changed: changedLine, noWay } });
    }
    return finish({ receipt, lines, old, from, tests, notesDir, top, head, base, store, tracked });
  }
  if (ignored.some((f) => !/(?:^|\/)node_modules$/.test(f))) return not('the repository has installed packages (node_modules) only partly ignored, which a copy of the base commit cannot borrow whole');
  // A package that links back into this repository (a workspace) would load this change's code in the base run too.
  const inside = (p, dir) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
  try {
    const realTop = fs.realpathSync.native(top), mods = ignored.map((m) => fs.realpathSync.native(path.join(top, m)));
    const entries = (dir) => fs.readdirSync(dir).flatMap((n) => (n.startsWith('@') ? fs.readdirSync(path.join(dir, n)).map((s) => path.join(dir, n, s)) : [path.join(dir, n)]));
    const back = (p) => fs.lstatSync(p).isSymbolicLink() && (() => { try { const r = fs.realpathSync.native(p); return inside(r, realTop) && !mods.some((m) => inside(r, m)); } catch { return false; } })();
    if (mods.some((m) => entries(m).some(back))) return not('a package in node_modules links back into this repository, so the base commit would load this change\'s code');
  } catch { return not('the installed packages (node_modules) cannot be read'); }
  const cwd = spec.cwd ? path.resolve(spec.cwd) : top;
  // 2026-12-22 (second read of 1.6.5, the same leak as programLeaves on this PC): a program that is a file of this repository
  // would be this change's own in the base run too. One the repository ignores (node_modules, a virtual environment) is not.
  // 2026-12-22 (third read of 1.6.5): a relative one this change leaves as it was (`./tools/pytest`) was refused too. It is a
  // file of each copy, so each run starts its own, by its full path there. A path that is written absolutely, that leaves the
  // repository on its way, or that leads into the repository's code by a link, still names this change's own.
  const own = (f) => Boolean(f) && (tracked.has(f) || changed.includes(f)), hasPath = /[\\/]/.test(spec.executable);
  const program = hasPath ? fold(fromTop(spec.executable, cwd, top)) : '';
  let real = '';
  if (hasPath) try { real = fold(fromTop(fs.realpathSync.native(path.resolve(cwd, spec.executable)), cwd, fs.realpathSync.native(top))); } catch { /* no such file here */ }
  const ownTool = own(program) && !path.isAbsolute(spec.executable) && fold(path.posix.join(slash(path.relative(top, cwd)), slash(spec.executable))) === program && !changed.includes(program) && !changed.includes(real);
  if ((own(program) || own(real)) && !ownTool) return not('the suite\'s program is a file of this repository, so the base commit would run this change\'s own');
  // An option value that names this tree absolutely, or a file this change changed or added.
  const bad = (v) => { const rel = fromTop(v, cwd, top); return Boolean(rel) && (path.isAbsolute(v) || /^file:/i.test(v) || changed.includes(fold(rel))); };
  const named = raw.map((n) => fromTop(n, cwd, top));
  const all = [...new Set(named.filter((f) => f && TEST_FILE.test(f) && tracked.has(fold(f)) && !changed.includes(fold(f))))];
  if (!all.length) return not('the runner names no failing test file of this repository that this change leaves as it was');
  // 1.6.4 item 7: a file on the known list is reported once, with no run alone here or on the base.
  const links = [];
  for (const f of all.filter(isKnown)) { old.push(f); lines.push(knownLine(f)); }
  const files = all.filter((x) => !isKnown(x));
  const runner = files.length ? run || (await import('./evidence.mjs')).runCommand : null;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-base-'));
  try {
    if (!files.length) throw Object.assign(new Error('nothing to compare'), { none: true });
    const copy = path.join(work, 'base');
    execFileSync('git', ['clone', '--shared', '--no-checkout', '--quiet', top, copy], { stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', base], { cwd: copy, stdio: 'ignore', windowsHide: true });
    fs.mkdirSync(path.join(copy, '.git', 'info'), { recursive: true });
    fs.appendFileSync(path.join(copy, '.git', 'info', 'exclude'), ignored.map((m) => `/${m}\n`).join(''));
    // Each link is made only in a folder of the copy itself, never through a link of the base commit into this tree.
    const realCopy = fs.realpathSync.native(copy), there = (p) => { try { return Boolean(fs.lstatSync(p)); } catch { return false; } };
    for (const m of ignored) {
      const to = path.join(copy, m);
      let up = path.dirname(to);
      while (!there(up)) up = path.dirname(up);
      if (!inside(fs.realpathSync.native(up), realCopy)) throw new Error('a folder of the base copy leads out of it');
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.symlinkSync(path.join(top, m), to, 'junction'); links.push(to);
    }
    if (ownTool && !inside(fs.realpathSync.native(path.join(copy, path.relative(top, cwd), spec.executable)), realCopy)) throw new Error('the suite\'s program leads out of the base copy');
    const programIn = (where) => (ownTool ? path.join(where, spec.executable) : spec.executable);
    for (const [k, file] of files.slice(0, MAX_FILES).entries()) {
      const args = await aloneArgs({ ...spec, cwd }, asArgument(slash(path.relative(cwd, path.join(top, file)))), bad);
      // B13: a word that holds this tree's own path in any shape (`-c<path>`) would load this change's code in the base run.
      if (!args || args.some((w) => oneSlash(fold(w)).includes(oneSlash(fold(top)) + '/'))) { lines.push(noWay(file)); continue; }
      const once = async (where, name) => { try { return await runner({ ...spec, executable: programIn(where), args, cwd: where, outputRoot: path.join(notesDir, 'evidence', 'old-failures', `${name}-${k + 1}`), note }); } catch { return null; } };
      const here = await once(cwd, 'here');
      if (!sameCode(here)) { lines.push(changedLine(file)); continue; }
      const there = failedRun(here) ? await once(path.join(copy, path.relative(top, cwd)), 'base') : null;
      judge(file, here, there, { hereRoots: [top], baseRoots: [copy, realCopy], rel: path.relative(top, cwd) });
    }
    if (files.length > MAX_FILES) lines.push(moreLine(files.length - MAX_FILES));
  } catch (e) { if (!(e && e.none)) lines.push('OLD FAILURES NOT CHECKED: no copy of the base commit could be made; the suite stays failed'); } finally {
    // The links into this tree's packages go first; while one stays, the copy stays too (a removal never reaches through).
    const kept = links.filter((l) => { try { fs.unlinkSync(l); } catch { /* checked below */ } try { fs.lstatSync(l); return true; } catch { return false; } });
    if (!kept.length) fs.rmSync(work, { recursive: true, force: true });
  }
  return finish({ receipt, lines, old, from, tests, notesDir, top, head, base, store, tracked });
}

// The end of both paths: the task's old failures (bound to HEAD), and the repository's known list.
async function finish({ receipt, lines, old, from, tests, notesDir, top, head, base, store, tracked }) {
  if (old.length) fs.writeFileSync(path.join(notesDir, OLD_FAILURES_FILE), JSON.stringify({ kind: 'sanad-old-failures', top, head, base, files: old }, null, 2) + '\n');
  // 1.6.4 item 7: the list keeps every file that failed alone here and on this base; a file that passed on the base leaves
  // it; a new base starts a new list. Kept only in Sanad's own state folder; a save that fails changes nothing else.
  if (store) {
    // Read again just before the save: another work folder of this repository may have saved its own finds meanwhile.
    const now = (await knownStore(top)) || store, same = now.base === base;
    const all = { ...(same ? now.tests : {}), ...tests };
    const next = [...new Set([...(same ? now.files : []), ...old])].filter((f) => !from.includes(f) && tracked.has(fold(f)) && all[f]).sort();
    const rec = { kind: KNOWN_KIND, base, files: next, tests: Object.fromEntries(next.map((f) => [f, all[f]])) };
    if (now.base !== base || JSON.stringify([next, rec.tests]) !== JSON.stringify([now.files, now.tests])) {
      try { saveKnown(store, top, rec); } catch (e) { lines.push(`KNOWN FAILURES NOT SAVED: ${e && e.message ? e.message : e}`); }
    }
  }
  return { receipt, lines };
}

// ---- 1.6.5 item 3: the comparison on the test machine ----
// A word of a line for cmd.exe there that is read as it is: no quote or sign cmd reads. B17: a plain space is the one sign
// taken, and such a word goes there inside double quotes, as the folders in these lines do: cmd.exe and the program's own
// reading of its line then keep it one word (the last \ of a quoted word would escape its quote, so it is refused).
const PLAIN_WORD = /^(?:[^\s"'`&|;<>^%()!]| )+$/;
const plainWord = (w) => PLAIN_WORD.test(w) && !(w.includes(' ') && w.endsWith('\\'));
const q = (p) => `"${p}"`;
const lineWord = (w) => (w.includes(' ') ? q(w) : w);
const LINE_WORDS = /^(?:"[^"]*"|[^\s"]+)(?:[ \t]+(?:"[^"]*"|[^\s"]+))*$/;

// True when a word of the command could name a place outside the copy it runs in (folder `rel` of the copy): a drive, a path
// from the root, a file: address, `~` (a home folder, a short Windows name), or `..` that leads out or cannot be read (B13).
// The task's folder sits beside the copy, so such a word could load the task's changed code in the run on the base commit.
function leavesCopy(word, rel) {
  const w = slash(word), v = w.startsWith('-') && w.includes('=') ? w.slice(w.indexOf('=') + 1) : w;
  if (/[A-Za-z]:\/|(?:^|[^A-Za-z0-9_])[A-Za-z]:|file:|~|(?:^(?:-[A-Za-z])?|[=,:])\//i.test(v)) return true;
  if (!/(?:^(?:-[A-Za-z])?|[/=,:])\.\.(?:\/|$)/.test(v)) return false;
  return /^-|[=,:]/.test(v) || /^\.\.(?:\/|$)/.test(path.posix.join(slash(rel) || '.', v));
}
// A path with each row of slashes as one: Windows reads C:/R//task and C:/R/task as the same folder.
const oneSlash = (p) => slash(p).replace(/\/{2,}/g, '/');
// The program: its bare name, a path inside the copy, or a full path that is not in the task's folder there. 2026-12-22 (second
// read of 1.6.5: C:/R//task/bin/node.exe passed as another folder than C:/R/task): rows of slashes are read as one, and a
// full path whose folder Windows may read as another one is refused: `~`, `.`, `..`, a name that ends in a dot or a space
// (Windows drops both), a second ":".
function programLeaves(word, { target, rel }) {
  const w = oneSlash(word);
  if (!/^[A-Za-z]:\//.test(w)) return leavesCopy(slash(word), rel);
  return /~|[. ](?:\/|$)/.test(w) || w.indexOf(':', 2) >= 0 || w.toLowerCase().startsWith(oneSlash(target.repo).toLowerCase() + '/');
}

/**
 * The suite's place on the test machine, read from its own line (`ssh … <host> "cd /d <folder> && <command>"`, the line
 * evidence.mjs bound to this task's folder there): { target (evidence.mjs remoteTarget), cd (the cd word as written), rel
 * (that folder from the task's folder), cwd (the same folder here), words (the command) }, or { why } when it cannot be read
 * for sure. Only one plain command after one cd: anything else is not guessed.
 */
async function suitePlace(spec, top) {
  let target = null;
  try { target = (await import('./evidence.mjs')).remoteTarget(spec.executable, spec.args || [], top); } catch { target = null; }
  if (!target) return { why: 'the suite\'s line is not bound to this task\'s folder on the test machine' };
  const repo = slash(target.repo).replace(/\/+$/, ''), project = slash(target.project).replace(/\/+$/, '');
  if (!/^[A-Za-z]:\//.test(repo) || !/^[A-Za-z]:\//.test(project)) return { why: 'the test machine\'s folder is not a Windows path, and Sanad runs there only on Windows (cmd.exe)' };
  const line = spec.args.slice(target.sshArgs.length).join(' ');
  const m = /^\s*cd\s+\/d\s+("[^"%^&|<>]+"|[^\s"%^&|<>]+)\s*&&\s*(.+?)\s*$/i.exec(line);
  const words = m && LINE_WORDS.test(m[2]) ? m[2].match(/"[^"]*"|[^\s"]+/g).map((w) => w.replace(/"/g, '')) : [];
  if (!m || !words.length || !words.every(plainWord)) return { why: 'the suite\'s line there is not one plain command after its cd' };
  const dir = slash(m[1].replace(/"/g, '')).replace(/\/+$/, '');
  const inside = dir.toLowerCase() === repo.toLowerCase() || dir.toLowerCase().startsWith(repo.toLowerCase() + '/');
  const rel = inside ? dir.slice(repo.length).replace(/^\/+/, '') : '';
  if (!inside || rel.split('/').some((p) => p === '..' || p === '.')) return { why: 'the suite\'s cd there is not a folder of this task\'s folder' };
  return { target: { ...target, repo, project }, cd: m[1], rel, cwd: path.join(top, rel), words };
}

/**
 * The command a suite spec for the test machine runs, as the same command here ({ executable, args, cwd }), read from its
 * own line (suitePlace), or null. evidence.mjs asks it for a spec with no `here` (one written by hand), so such a suite is
 * known as the task's suite by the same test as any other (wait-job.mjs suiteRecordFile).
 */
export async function suiteCommandHere(spec) {
  try {
    if (!spec || word(spec.executable) !== 'ssh' || !Array.isArray(spec.args) || typeof spec.cwd !== 'string') return null;
    const top = fs.realpathSync.native(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: spec.cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    const place = await suitePlace(spec, top);
    return place.why ? null : { executable: place.words[0], args: place.words.slice(1), cwd: place.cwd };
  } catch { return null; }
}

/**
 * Each candidate (`files`, all of them, one after the other) alone on the test machine: in the task's folder there through
 * `run` (evidence.mjs runCommand: the same bound, proven run as every check there), and when it fails there, in a copy of the
 * base commit there. The copy is made once, at the first file that needs it, by task-folder.mjs prepare from the clone
 * there (remote-sync.sh put that tool in the clone), and removed at the end by task-folder.mjs remove (only that name).
 * Nothing runs on this PC: every line goes through the suite's own ssh words. `limitMs` bounds the whole comparison: no
 * step starts after it, a step still running at it is stopped, and one line names the files not reached (B15).
 */
async function compareThere({ spec, place, top, base, baseTree, files, notesDir, note, run, limitMs, alone, judge, sameCode, out }) {
  const { target } = place, host = target.host, project = target.project, node = String(target.node || 'node');
  const tool = `${project}/.git/sanad-task-folder.mjs`;
  const name = `old-${base.slice(0, 7)}-${crypto.randomBytes(3).toString('hex')}`;
  const { taskFolder, UNSAFE } = await import(new URL('../../../scripts/remote/task-folder.mjs', import.meta.url));
  const copy = taskFolder(project, name);
  const owner = slash(top), machine = os.hostname();
  if ([project, node, copy, owner, machine].some((w) => UNSAFE.test(w))) { out.push(`OLD FAILURES NOT CHECKED: ${files.join(', ')} — a path for the copy on ${host} holds a sign cmd.exe reads; the suite stays failed`); return; }
  const { runCommand, redact } = await import('./evidence.mjs'), runner = run || runCommand;
  const { holdTestMachine } = await import('./test-machine-lock.mjs');
  // The copy tool's own FAILED line, with the suite's secrets masked as in every log (B10).
  const failedLine = (r) => { const said = String(r.out || '').split(/\r?\n/).find((l) => /^FAILED/.test(l.trim())); return said ? redact(said.trim(), spec.secrets || []) : ''; };
  // Never beside a proof there: held for the whole comparison (checks share the machine, so each run inside holds it too).
  const free = await holdTestMachine(host, 'check', 'old-failures', { say: (l) => { try { note(l); } catch { /* a note never fails */ } } });
  if (!free) { out.push(`OLD FAILURES NOT CHECKED: ${files.join(', ')} — ${host} stayed busy with a proof; the suite stays failed`); return; }
  const ssh = (line, opts) => sshLine(spec.executable, [...target.sshArgs, line], opts);
  const toolLine = (verb, more) => `cd /d ${q(project)} && ${q(node)} ${q(tool)} ${verb} --project ${q(project)} ${more}`;
  // The copy's tree and its changed files, as evidence.mjs reads the task's folder there before and after a run.
  const look = async (dir) => {
    const r = await ssh(`cd /d ${q(dir)} && git rev-parse HEAD^^{tree} && git diff HEAD --name-status --no-renames && git ls-files --others --exclude-standard -t`, { timeoutMs: 60000 });
    const rows = String(r.out || '').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
    const i = rows.findIndex((l) => /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(l.trim()));
    return r.code === 0 && i >= 0 ? { tree: rows[i].trim(), dirty: rows.slice(i + 1).join('\n') } : null;
  };
  let made = false, broken = '';
  const end = Date.now() + limitMs, late = () => Date.now() >= end, missed = [];
  const within = (ms) => Math.max(1, Math.min(ms, end - Date.now())), plain = (r) => failedRun(r) || passedRun(r);
  const timeoutMs = spec.timeoutMs || 300000;
  try {
    for (const [k, file] of files.entries()) {
      if (late()) { missed.push(...files.slice(k)); break; }
      const args = await alone(file);
      // B13: the same words run in the base copy, so not one of them may name a place outside it.
      if (!args || !args.every(plainWord) || programLeaves(place.words[0], place) || args.some((w) => leavesCopy(w, place.rel))) { out.push(out.noWay(file)); continue; }
      const command = [place.words[0], ...args].map(lineWord).join(' ');
      const outputRoot = (side) => path.join(notesDir, 'evidence', 'old-failures', `${side}-${k + 1}`);
      let here = null;
      try { here = await runner({ ...spec, args: [...target.sshArgs, `cd /d ${place.cd} && ${command}`], cwd: spec.cwd || top, outputRoot: outputRoot('here'), timeoutMs: within(timeoutMs), note }); } catch { here = null; }
      if (late() && !passedRun(here)) { missed.push(file); continue; }
      if (!sameCode(here)) { out.push(out.changed(file)); continue; }
      let there = null;
      if (failedRun(here) && !broken) {
        if (!made) {
          const r = await ssh(toolLine('prepare', `--folder ${q(copy)} --name ${name} --commit ${base} --owner ${q(owner)} --machine ${q(machine)}`), { timeoutMs: within(20 * 60 * 1000) });
          // What the tool made is removed below, even a copy it did not finish (its packages failed, or it was stopped).
          made = /^TASK-FOLDER: made /m.test(String(r.out || '')) || Boolean(r.signal);
          const tree = /^TREE ([0-9a-f]{40,64})\s*$/m.exec(String(r.out || ''));
          if (r.code !== 0 || !tree || tree[1] !== baseTree) {
            broken = failedLine(r) || (r.code !== 0 ? `the copy tool ended with exit ${r.code}` : `its tree is ${tree ? tree[1].slice(0, 12) : 'not named'}, not the base commit's ${baseTree.slice(0, 12)}`);
          }
        }
        // A receipt that cannot be written is no run: "no plain pass or fail" below.
        if (!broken && !late()) there = await runBase({ ssh, look, copy, place, command, baseTree, host, raise: Boolean(here.remote && here.remote.raised), target, note, spec, outputRoot: outputRoot('base'), timeoutMs: within(timeoutMs) }).catch(() => null);
        if (late() && !plain(there)) { missed.push(file); continue; }
      }
      if (broken && failedRun(here)) { out.push(`OLD FAILURES NOT CHECKED: ${file} — no copy of the base commit could be made on ${host} (${broken}); the suite stays failed`); continue; }
      judge(file, here, there, { on: ` on ${host}`, hereRoots: [target.repo], baseRoots: [copy], rel: place.rel });
    }
    if (missed.length) out.push(`OLD FAILURES NOT CHECKED: ${missed.join(', ')} — not reached: the comparison on ${host} stops after ${Number((limitMs / 60000).toFixed(1))} minutes in all; the suite stays failed`);
  } finally {
    if (made) {
      const r = await ssh(toolLine('remove', `--name ${name}`), { timeoutMs: 5 * 60 * 1000 });
      // "no task folder record": the tool made nothing (it stopped before the copy), so there is nothing to remove.
      if (!/^REMOVED |^FAILED: no task folder record for /m.test(String(r.out || ''))) out.push(`BASE COPY NOT REMOVED: ${host}:${copy} — ${failedLine(r) || 'no answer'}; the next sync of this work folder removes it`);
    }
    free();
  }
}

// One run of the command in the base copy there, with its own receipt (metadata.json, stdout.log, stderr.log) in
// `outputRoot`, by the rules of evidence.mjs: the copy holds the base commit's tree with nothing changed before and after
// the run, else the receipt names why (and is no plain pass or fail); a run past the time limit is stopped. B10 and B12: its
// logs are evidence.mjs's own (the suite's `secrets` and `maxBytes`: masked before they reach the disk, and a run over the
// limit is stopped), the saved command is masked the same way, and the pinned Node goes first on its path as there.
async function runBase({ ssh, look, copy, place, command, baseTree, host, raise, target, note, spec, outputRoot, timeoutMs }) {
  const { evidenceLog, redactCommand, withPinnedNode } = await import('./evidence.mjs'), { raisedLine } = await import('./raised-run.mjs');
  const secrets = spec.secrets || [], bounds = { maxBytes: spec.maxBytes, secrets };
  const runDir = (fs.mkdirSync(outputRoot, { recursive: true }), fs.mkdtempSync(path.join(outputRoot, 'check-')));
  const line = `cd /d ${q(copy + (place.rel ? `/${place.rel}` : ''))} && ${command}`;
  const pinned = withPinnedNode([...target.sshArgs, line], target, target.node, (l) => { try { note(l); } catch { /* a note never fails */ } }).slice(target.sshArgs.length).join(' ');
  const receipt = { runId: crypto.randomUUID(), executable: 'ssh', args: [host, line].map((a) => redactCommand(a, secrets)), cwd: copy,
    remote: { host, repo: copy, treeBefore: null, treeAfter: null, base: true, ...(pinned !== line ? { pinnedNodeFirst: true } : {}) },
    startedAt: new Date().toISOString(), status: 'running', stdout: path.join(runDir, 'stdout.log'), stderr: path.join(runDir, 'stderr.log') };
  const logs = [evidenceLog(receipt.stdout, bounds), evidenceLog(receipt.stderr, bounds)];
  const save = () => fs.writeFileSync(path.join(runDir, 'metadata.json'), JSON.stringify(receipt, null, 2));
  save();
  let reason = null, r = { code: null, signal: null };
  const before = await look(copy);
  receipt.remote.treeBefore = before ? before.tree : null;
  if (!before) reason = `Cannot read the copy of the base commit on ${host} before the run.`;
  else if (before.tree !== baseTree || before.dirty) reason = `The copy on ${host} is not the base commit's code before the run.`;
  else {
    const sent = raise ? raisedLine(pinned, { node: target.node, project: target.project }) : pinned;
    r = await ssh(sent, { timeoutMs, logs });
    if (r.problem) reason = r.problem;
    else if (r.lost) reason = `${host} stopped answering during the run.`;
    else if (r.signal) reason = 'Timed out';
    const after = await look(copy);
    receipt.remote.treeAfter = after ? after.tree : null;
    if (!after) reason ||= `Cannot read the copy of the base commit on ${host} after the run.`;
    else if (after.tree !== baseTree || after.dirty) reason ||= `The copy on ${host} changed during the run, so the result is not for the base commit's code.`;
  }
  Object.assign(receipt, { completedAt: new Date().toISOString(), nativeExitCode: r.code, signal: r.signal, reason, status: !reason && r.code === 0 ? 'passed' : 'failed' });
  save();
  return receipt;
}

// One line through ssh: { code, signal ('TIMEOUT' when stopped at the limit), lost (exit 255: no answer), out }. With
// `logs` (two evidenceLog, stdout and stderr) the output goes there instead of `out`; a log that refuses it (over its limit,
// or not writable) stops the line, and `problem` says why.
function sshLine(executable, args, { timeoutMs = 300000, logs = null } = {}) {
  return new Promise((resolve) => {
    let out = '', done = false;
    const child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const end = (v) => {
      if (done) return;
      done = true; clearTimeout(timer);
      for (const log of logs || []) { try { log.close(); } catch (e) { v = { ...v, problem: v.problem || e.message }; } }
      resolve(v);
    };
    const stop = (v) => { try { child.kill(); } catch { /* ended */ } end({ code: null, signal: null, out, ...v }); };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    // Output after the end (a stopped run's last bytes) is dropped: its log is closed.
    const keep = (log) => (d) => { if (done) return; try { log.write(d); } catch (e) { stop({ problem: e.message }); } };
    child.stdout.on('data', logs ? keep(logs[0]) : (d) => { if (!done) out = (out + d).slice(-1024 * 1024); });
    child.stderr.on('data', logs ? keep(logs[1]) : () => {});
    const timer = setTimeout(() => stop({ signal: 'TIMEOUT' }), timeoutMs);
    child.once('error', () => end({ code: null, signal: null, lost: true, out }));
    child.once('close', (code, signal) => end({ code, signal: signal || null, lost: code === 255, out }));
  });
}

// 2026-12-20 (owner, 1.6.4 item 7): "Known failures. Per repo, keep in Sanad's own state folder (never in the repo) the
// tests that fail on the base commit. A failure on that list is reported once as already failing before the change, with
// no comparison rounds. The list is refreshed when the base changes."
// One file per repository (project.mjs repoKey: the same for every worktree of one clone): <state>/known-failures/<key>.json
// { kind, base (the full merge-base commit), files (test files from the repository's top), tests (each file's failing titles) }. Only this helper writes it,
// and only from its own receipts: a file is added when it failed alone here and alone on the base. A list for another base
// is never read, and the next save replaces it. Which rule wins: this list over round 3's "each candidate runs alone ...
// here and in a copy of the base commit" for a file already on it (no run at all); every other rule of this helper stays,
// and the suite's receipt still stays failed and blocks the push as before.
export const KNOWN_DIR = 'known-failures';
export const KNOWN_KIND = 'sanad-known-failures';
const stateRoot = () => path.resolve(process.env.SANAD_STATE_DIR || path.join(os.homedir(), '.claude', 'state'));
const inside = (p, dir) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const realUp = (p) => { let at = path.resolve(p), tail = []; for (;;) { try { return path.join(fs.realpathSync.native(at), ...tail); } catch { const up = path.dirname(at); if (up === at) return path.resolve(p); tail = [path.basename(at), ...tail]; at = up; } } };

/** The repository's known-failures record: { file, base, files, tests } (base '' when none is saved), or null when it cannot be kept. */
export async function knownStore(top) {
  try {
    const { stateInside } = await import('./backlog.mjs');
    if (stateInside(top)) return null;
    const { repoKey } = await import('./project.mjs');
    const file = path.join(stateRoot(), KNOWN_DIR, `${repoKey(top).key}.json`);
    if (inside(realUp(file), realUp(top))) return null;
    let rec = null;
    try { rec = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
    const ok = rec && rec.kind === KNOWN_KIND && typeof rec.base === 'string' && /^[0-9a-f]{40,64}$/.test(rec.base) && Array.isArray(rec.files);
    const files = ok ? rec.files.filter((f) => typeof f === 'string' && f && TEST_FILE.test(f)).map(slash) : [];
    const titles = (f) => (rec.tests && Array.isArray(rec.tests[f]) ? rec.tests[f].filter((t) => typeof t === 'string') : []);
    return { file, base: ok ? rec.base : '', files, tests: Object.fromEntries(files.map((f) => [f, titles(f)])) };
  } catch { return null; }
}

function saveKnown(store, top, rec) {
  fs.mkdirSync(path.dirname(store.file), { recursive: true });
  if (inside(realUp(store.file), realUp(top))) throw new Error('the state folder leads into the repository: Sanad never writes its own files there');
  const tmp = `${store.file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n');
  fs.renameSync(tmp, store.file);
}
