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
// Not checked at all: a suite on the test machine, a suite that exited other than 1, a task with no base, a change to a
// dependency file. Round 4: installed packages (each ignored node_modules folder) are linked into the base copy (the
// dependency files are unchanged, so the base needs the same packages); the links go before the copy is removed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { failureReasons } from './red-proof.mjs';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { oldFailuresOf, OLD_FAILURE_WORDS as END_LIST_WORDS, OLD_FAILURES_FILE } from './notes.mjs';

export { oldFailuresOf, END_LIST_WORDS };
/** The end list's line of one old failure. */
export const endListLine = (id) => `${END_LIST_WORDS}: ${id}`;

const MAX_FILES = 5;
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
    return rerunArgs(spec.executable, args.filter((a) => !/^--coverage(?:$|[.=])/.test(a)), [file], runner, '');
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
  const PY = new RegExp(`^(?:FAILED|ERROR) (\\S+?)::${CASE}(?: - .*)?$`), PY_PROGRESS = new RegExp(`^(\\S+?)::${CASE}\\s+(?:FAILED|ERROR)(?:\\s+\\[\\s*\\d+%\\])?\\s*$`);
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
 * checked (the top of this file). `run` is evidence.mjs runCommand unless given.
 */
export async function checkOldFailures({ receipt, spec, notesDir, run = null, note = () => {} }) {
  if (!receipt || receipt.status !== 'failed' || receipt.reason || receipt.signal || !Number.isInteger(receipt.nativeExitCode) || receipt.nativeExitCode === 0) return null;
  if (!notesDir || !spec || typeof spec.executable !== 'string') return null;
  const not = (why) => ({ receipt, lines: [`OLD FAILURES NOT CHECKED: ${why}; the suite stays failed`] });
  const top = receipt.source && typeof receipt.source.toplevel === 'string' ? path.resolve(receipt.source.toplevel) : '';
  // The task's notes folder is the repository's own (evidence.mjs names the folder of the suite's wait record).
  if (top) { try { notesDir = (await import('./notes-dir.mjs')).taskDirOf(top) || notesDir; } catch { /* the folder given */ } }
  // A record of an earlier run says nothing about this one.
  fs.rmSync(path.join(notesDir, OLD_FAILURES_FILE), { force: true });
  if (receipt.nativeExitCode !== 1) return not(`the suite exited ${receipt.nativeExitCode}, not 1 (tests that failed), so it stopped for another reason`);
  const remote = word(spec.executable) === 'ssh' || Boolean(spec.remote);
  if (!top) return not(remote ? 'the suite ran on the test machine' : 'the run names no repository');
  let task = null;
  try { task = JSON.parse(fs.readFileSync(path.join(notesDir, 'task.json'), 'utf8')); } catch { /* no task */ }
  if (!task || typeof task.base !== 'string' || !task.base || task.base.startsWith('-')) return not('the task names no base (task.json)');
  const git = (...a) => execFileSync('git', a, { cwd: top, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let head, base, changed, tracked, ignored;
  try {
    head = git('rev-parse', 'HEAD');
    base = git('merge-base', 'HEAD', task.base);
    const list = (...a) => git(...a).split('\0').filter(Boolean).map(fold);
    changed = [...list('diff', '--name-only', '--no-renames', '-z', base, '--'), ...list('ls-files', '--others', '--exclude-standard', '-z')];
    tracked = new Set(list('ls-files', '-z'));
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
  const suiteCwd = path.resolve((remote && spec.here && spec.here.cwd) || spec.cwd || top), inRepo = [...tracked];
  const trackedOf = (name) => {
    const n = fold(name), at = fold(fromTop(name, suiteCwd, top));
    if (at && (!remote || tracked.has(at))) return at;
    return inRepo.filter((t) => n === t || n.endsWith('/' + t)).sort((a, b) => b.length - a.length)[0] || '';
  };
  const isFile = (name, f) => trackedOf(name) === fold(f);
  const seen = (f) => { const now = failing.filter((w) => isFile(w.file, f)); return now.length > 0 && now.every((w) => w.title && (store.tests[f] || []).includes(w.title)); };
  const listed = store && store.base === base ? store.files.filter((f) => tracked.has(fold(f)) && !changed.includes(fold(f))) : [];
  const known = new Set(listed.filter(seen));
  const knownLine = (file) => `OLD FAILURE: ${file} — on this repository's list of tests that already fail on the base commit ${at} (Sanad's own state folder, from an earlier run alone there): ${END_LIST_WORDS}; not compared again; the suite stays failed`;
  if (remote) {
    // The test machine's runner prints its own paths: a name counts only when it ends with "/<a known file>" or is it.
    const hits = [...known].filter((f) => raw.some((n) => isFile(n, f)));
    if (!hits.length) return not('the suite ran on the test machine, and no failing test file is on this repository\'s list of known failures for this base');
    fs.writeFileSync(path.join(notesDir, OLD_FAILURES_FILE), JSON.stringify({ kind: 'sanad-old-failures', top, head, base, files: hits }, null, 2) + '\n');
    return { receipt, lines: [...hits.map(knownLine), 'OLD FAILURES NOT CHECKED: any other failing test file — the suite ran on the test machine, where no base copy is run; the suite stays failed'] };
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
  // An option value that names this tree absolutely, or a file this change changed or added.
  const bad = (v) => { const rel = fromTop(v, cwd, top); return Boolean(rel) && (path.isAbsolute(v) || /^file:/i.test(v) || changed.includes(fold(rel))); };
  const named = raw.map((n) => fromTop(n, cwd, top));
  const all = [...new Set(named.filter((f) => f && TEST_FILE.test(f) && tracked.has(fold(f)) && !changed.includes(fold(f))))];
  if (!all.length) return not('the runner names no failing test file of this repository that this change leaves as it was');
  // 1.6.4 item 7: a file on the known list is reported once, with no run alone here or on the base.
  const lines = [], old = [], links = [], from = [], tests = {};
  for (const f of all.filter((x) => known.has(x))) { old.push(f); lines.push(knownLine(f)); }
  const files = all.filter((x) => !known.has(x));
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
    const id = (r) => (r && r.runId) || 'none';
    for (const [k, file] of files.slice(0, MAX_FILES).entries()) {
      const args = await aloneArgs({ ...spec, cwd }, slash(path.relative(cwd, path.join(top, file))), bad);
      if (!args) { lines.push(`OLD FAILURES NOT CHECKED: ${file} — the suite command has no certain way to run one file alone; the suite stays failed`); continue; }
      const once = async (where, name) => { try { return await runner({ ...spec, args, cwd: where, outputRoot: path.join(notesDir, 'evidence', 'old-failures', `${name}-${k + 1}`), note }); } catch { return null; } };
      const here = await once(cwd, 'here');
      // Round 4: the run alone here must see the code the suite saw at its end.
      if (!here || !here.source || !here.source.treeBefore || here.source.treeBefore !== (receipt.source && receipt.source.treeAfter)) { lines.push(`OLD FAILURES NOT CHECKED: ${file} — the code changed after the suite ran; the suite stays failed`); continue; }
      const there = failedRun(here) ? await once(path.join(copy, path.relative(top, cwd)), 'base') : null;
      const onBase = failsOf(there).map((w) => w.title), fresh = failedRun(there) ? failsOf(here).find((w) => !onBase.includes(w.title)) : null;
      // The second read: a test of this file that failed in the whole suite and not alone here was compared with nothing.
      const beside = failing.find((w) => isFile(w.file, file) && !failsOf(here).some((x) => x.title === w.title));
      if (failedRun(here) && failedRun(there) && beside) {
        lines.push(`OLD FAILURES NOT CHECKED: ${file} — "${beside.title || file}" failed in the whole suite and not when this file ran alone; the suite stays failed`);
      } else if (failedRun(here) && failedRun(there) && fresh) {
        lines.push(`OLD FAILURES NOT CHECKED: ${file} — it fails on the base commit ${at} too, but "${fresh.title || file}" fails here and not there; the suite stays failed`);
      } else if (failedRun(here) && failedRun(there)) {
        old.push(file); tests[file] = [...new Set(onBase)];
        lines.push(`OLD FAILURE: ${file} — fails alone here (receipt ${id(here)}) and alone on the base commit ${at} (receipt ${id(there)}): ${END_LIST_WORDS}; the suite stays failed`);
      } else if (failedRun(here) && passedRun(there)) {
        from.push(file);
        lines.push(`FROM THIS CHANGE: ${file} — fails alone here (receipt ${id(here)}) and passes alone on the base commit ${at} (receipt ${id(there)})`);
      } else {
        lines.push(`OLD FAILURES NOT CHECKED: ${file} — ${passedRun(here) ? `it passes alone here (receipt ${id(here)}), so it fails only beside other tests` : 'its runs alone gave no plain pass or fail'}; the suite stays failed`);
      }
    }
    if (files.length > MAX_FILES) lines.push(`OLD FAILURES NOT CHECKED: ${files.length - MAX_FILES} more failing test file(s), only the first ${MAX_FILES} run alone; the suite stays failed`);
  } catch (e) { if (!(e && e.none)) lines.push('OLD FAILURES NOT CHECKED: no copy of the base commit could be made; the suite stays failed'); } finally {
    // The links into this tree's packages go first; while one stays, the copy stays too (a removal never reaches through).
    const kept = links.filter((l) => { try { fs.unlinkSync(l); } catch { /* checked below */ } try { fs.lstatSync(l); return true; } catch { return false; } });
    if (!kept.length) fs.rmSync(work, { recursive: true, force: true });
  }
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
