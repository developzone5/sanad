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
// dependency file, a repository with installed packages (node_modules: the base copy would borrow this tree's).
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
async function aloneArgs(spec, file) {
  const exe = word(spec.executable), args = spec.args || [];
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) return null;
  let lead = -1;
  if (exe === 'node' && args[0] === '--test') lead = 1;
  else if (exe === 'pytest' || exe === 'py.test') lead = 0;
  else if (/^(?:python[\d.]*|py)$/.test(exe) && args[0] === '-m' && args[1] === 'pytest') lead = 2;
  if (lead < 0) {
    const { rerunArgs } = await import('./evidence.mjs');
    for (const runner of ['vitest', 'jest']) { const a = rerunArgs(spec.executable, args, [file], runner, ''); if (a) return a; }
    return null;
  }
  const rest = args.slice(lead);
  if (rest.some((a) => !a.startsWith('-') && !fs.existsSync(path.resolve(spec.cwd || '.', a)))) return null;
  return [...args.slice(0, lead), ...rest.filter((a) => a.startsWith('-')), file];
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
  if (word(spec.executable) === 'ssh' || spec.remote) return not('the suite ran on the test machine');
  if (!top) return not('the run names no repository');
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
    ignored = list('ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z');
  } catch { return not('git cannot read the base commit of the task'); }
  if (base === head) return not('the base commit is this commit');
  if (changed.some((f) => DEPENDENCY.test(f))) return not('this change changes a dependency file, so the base commit needs other packages');
  if (ignored.some((f) => /(?:^|\/)node_modules(?:\/|$)/.test(f))) return not('the repository has installed packages (node_modules), which a copy of the base commit would not have');
  const cwd = spec.cwd ? path.resolve(spec.cwd) : top;
  const read = (f) => { try { return f ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; } };
  const named = failureReasons(read(receipt.stdout) + '\n' + read(receipt.stderr)).map((w) => fromTop(String(w.name).split(' > ')[0], cwd, top));
  const files = [...new Set(named.filter((f) => f && TEST_FILE.test(f) && tracked.has(fold(f)) && !changed.includes(fold(f))))];
  if (!files.length) return not('the runner names no failing test file of this repository that this change leaves as it was');
  const runner = run || (await import('./evidence.mjs')).runCommand;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-base-'));
  const lines = [], old = [];
  try {
    const copy = path.join(work, 'base');
    execFileSync('git', ['clone', '--shared', '--no-checkout', '--quiet', top, copy], { stdio: 'ignore', windowsHide: true });
    execFileSync('git', ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', base], { cwd: copy, stdio: 'ignore', windowsHide: true });
    const at = base.slice(0, 7), id = (r) => (r && r.runId) || 'none';
    for (const [k, file] of files.slice(0, MAX_FILES).entries()) {
      const args = await aloneArgs({ ...spec, cwd }, slash(path.relative(cwd, path.join(top, file))));
      if (!args) { lines.push(`OLD FAILURES NOT CHECKED: ${file} — the suite command has no certain way to run one file alone; the suite stays failed`); continue; }
      const once = async (where, name) => { try { return await runner({ ...spec, args, cwd: where, outputRoot: path.join(notesDir, 'evidence', 'old-failures', `${name}-${k + 1}`), note }); } catch { return null; } };
      const here = await once(cwd, 'here');
      const there = failedRun(here) ? await once(path.join(copy, path.relative(top, cwd)), 'base') : null;
      if (failedRun(here) && failedRun(there)) {
        old.push(file);
        lines.push(`OLD FAILURE: ${file} — fails alone here (receipt ${id(here)}) and alone on the base commit ${at} (receipt ${id(there)}): ${END_LIST_WORDS}; the suite stays failed`);
      } else if (failedRun(here) && passedRun(there)) {
        lines.push(`FROM THIS CHANGE: ${file} — fails alone here (receipt ${id(here)}) and passes alone on the base commit ${at} (receipt ${id(there)})`);
      } else {
        lines.push(`OLD FAILURES NOT CHECKED: ${file} — ${passedRun(here) ? `it passes alone here (receipt ${id(here)}), so it fails only beside other tests` : 'its runs alone gave no plain pass or fail'}; the suite stays failed`);
      }
    }
    if (files.length > MAX_FILES) lines.push(`OLD FAILURES NOT CHECKED: ${files.length - MAX_FILES} more failing test file(s), only the first ${MAX_FILES} run alone; the suite stays failed`);
  } catch { lines.push('OLD FAILURES NOT CHECKED: no copy of the base commit could be made; the suite stays failed'); } finally { fs.rmSync(work, { recursive: true, force: true }); }
  if (old.length) fs.writeFileSync(path.join(notesDir, OLD_FAILURES_FILE), JSON.stringify({ kind: 'sanad-old-failures', top, head, base, files: old }, null, 2) + '\n');
  return { receipt, lines };
}
