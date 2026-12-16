// old-failures.mjs — a failing test this change does not touch, checked once on the base commit.
//
// 2026-12-15 (owner, 1.5.0 item 40): "An old failing test stops the work. Two old time-dependent tests failed in the full
// suite and Sanad spent minutes proving they were not ours. Rule: the baseline run at the start of the task is kept. A
// failure in a test the change does not touch is rerun once on the base commit by the tool, in the background: if it fails
// there too it goes to the end list as "old failure, not from this change" with one line, and never blocks. If it passes on
// the base, it is ours and blocks. No guessing from the test's name or text."
//
// What it does, after the task's full suite failed (evidence.mjs, the suite spec in <notes>/evidence):
//   1. It names every failing test of the run from the runner's own lines (node --test, Vitest, Jest, pytest, dotnet test):
//      its id and its test file. Only the plain certain case: every file is a file of this repository that exists, and the
//      runner's own failed total equals the tests named (a parent that failed by its children is counted for node). A run
//      that shows a machine failure (a database, a connection, the test host, memory), a failure that names no file, or
//      totals that do not add up: nothing is checked, and the suite stays failed.
//   2. A test whose test file is a file this change changed is ours: it blocks, with no base run. Nothing else is read from a
//      test's name or text: a test whose file is unchanged goes to the base commit, whatever it is called.
//   3. Every other failing test is run once on the base commit (the merge base of HEAD with the task's base): the same
//      command, in a copy of that commit in a temp folder outside the repository (git clone --shared), through evidence.mjs
//      runCommand, so it holds this PC's heavy-job lock and core limit like any check.
//      Vitest and Jest run only those files (evidence.mjs rerunArgs); any other runner runs the same command whole. It runs
//      inside the suite's own run, so it is in the background whenever the suite is.
//   4. The result is kept in the baseline record, <notes>/baseline.json, for the task: the base commit, and for each test it
//      checked whether it fails there. A later suite run on the same base reads it and runs nothing again.
//   5. Every failing test failed on the base too: the suite's receipt is written as passed, with `oldFailures` (the tests,
//      the base commit, the first exit code, the base runs), one `OLD FAILURE:` line each, and the end list names each one as
//      "old failure, not from this change". Any test that does not fail on the base, or that could not be checked there:
//      the receipt stays failed, and one line says which test is ours and why.
//
// 2026-12-16 (Codex review PR 113, family 3: old-failure credit, D1-D4, F16-F25, F28): a head failure counts as old ONLY in
// the plain certain case; any other case keeps the suite failed with the NOT CHECKED wording. All of these must hold:
//   1. The base is the task's (task.json `base`), never the spec's, and the merge base it gives is a commit strictly before
//      HEAD (a base equal to HEAD made every failure of the change look old).
//   2. The change touches no dependency file (MANIFEST), and the repository has no installed packages (node_modules): the
//      base copy has no install of its own and never borrows this work tree's (a link let the base run use the head's
//      packages, and wrote its caches there).
//   3. The suite is one direct call of a known runner (directRunner) with no early-stop word (-x, --bail, ...); both logs
//      hold exactly that one runner's mark, no early-stop or interrupt line, no build, load, collection or unhandled
//      error line; both runs exited 1 (a runner's plain "tests failed").
//   4. Each log's own failed total (run-summary countLog, the whole log) equals the failures it names, on both runs.
//   5. The base run exited non-zero and its reading is certain: a base exit 0 excuses nothing.
//   6. A head failure is excused only by a base failure line that is the same after ANSI codes, times and the root path
//      are taken out (`key`): the same FAILED/ERROR word, parameters, project, file and name.
//   7. Both base logs are copied into the receipt's run folder (a kept result reused later is copied there again).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// evidence.mjs's runCommand, taskFiles and rerunArgs come from the caller (checkOldFailures `tools`): evidence.mjs calls this
// file while its own top-level await still runs, so a static import of it here would wait on itself and never end.
import { failureReasons, moduleFolders, ENV_ERR } from './red-proof.mjs';
import { testCount, countLog } from './run-summary.mjs';

export const BASELINE_NAME = 'baseline.json';
export const BASELINE_KIND = 'sanad-baseline';
export const END_LIST_WORDS = 'old failure, not from this change';

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const slash = (p) => String(p).replace(/\\/g, '/');
// Windows and macOS read a file name in any case.
const fold = (p) => (process.platform === 'win32' || process.platform === 'darwin' ? slash(p).toLowerCase() : slash(p));
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const readText = (f) => { try { return f ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; } };

// 2026-12-16 (Codex review PR 113, family 3): the plain certain case (see the top of this file).
// The record's matching rule: a kept result of another rule (an older record) is never reused.
const MATCH = 'line';
// Dependency files: a change to one runs the base commit with other packages than it had, so nothing is checked there.
const MANIFEST = /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb?|\.npmrc|\.yarnrc(?:\.yml)?|[^/]+\.(?:cs|fs|vb)proj|Directory\.(?:Packages|Build)\.props|Directory\.Build\.targets|packages\.config|packages\.lock\.json|nuget\.config|global\.json|requirements[^/]*\.txt|constraints[^/]*\.txt|pyproject\.toml|poetry\.lock|Pipfile(?:\.lock)?|setup\.py|setup\.cfg|uv\.lock|pdm\.lock)$/i;
// Each runner's own mark (a trimmed line). A log with no mark, or the marks of two runners, is not read for certain.
const MARKS = [
  ['jest', /^Test Suites:\s/],
  ['vitest', /^Test Files\s+\d/],
  ['pytest', /^=+ (?:test session starts|short test summary info) =+$/],
  ['node', /^(?:TAP version \d+|ℹ tests \d+|# tests \d+)$/],
  ['dotnet', /^(?:(?:Passed|Failed)!\s+-\s|Test summary:\s+total:|Total tests:\s*\d)/],
];
const runnersIn = (lines) => [...new Set(lines.flatMap((l) => MARKS.filter(([, re]) => re.test(l.trim())).map(([name]) => name)))];
// A run that stopped early or was cut off: some tests never ran, so a failure the change made may be missing from it.
const STOPPED = [/\bstopping after \d+ failures?\b/i, /\bInterrupted\b/, /\bKeyboardInterrupt\b/, /\b\d+ of \d+ total\b/, /^\s*(?:#|ℹ) cancelled [1-9]\d*\s*$/, /\btest run (?:was )?aborted\b/i];
// A failure that belongs to no test: a build, a load, a collection or an unhandled error.
const BROKEN = [/\berror (?:CS|TS|FS|BC)\d{3,5}\b/, /\bBuild FAILED\b/, /\bTransform failed with \d+ errors?\b/, /\bSyntaxError\b/, /\bCannot find module\b/, /\bERR_MODULE_NOT_FOUND\b/,
  /\bModuleNotFoundError\b/, /\bImportError while importing\b/, /\berrors? during collection\b/, /\bERROR collecting\b/, /\bTest suite failed to run\b/, /\bFailed Suites \d+/,
  /\bUnhandled (?:Errors?|Rejections?)\b/i, /\bunhandled ?rejection\b/i, /\buncaught ?exception\b/i];
// Command words that stop a run at a failure, or run only some tests by the state of a cache or of git.
const STOP_ARGS = /^(?:-x|-b|--exitfirst|--maxfail(?:=.*)?|--bail(?:=.*)?|--sw|--stepwise(?:-skip)?|--lf|--last-failed|-o|--onlyChanged|--changedSince(?:=.*)?|--lastCommit|--findRelatedTests|--related|--changed(?:=.*)?|--passWithNoTests)$/;
const programWord = (w) => String(w || '').split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
/** The runner the suite command calls directly ('node', 'pytest', 'dotnet', 'vitest', 'jest'), or '' for any other command. */
function directRunner(executable, args) {
  const a = Array.isArray(args) ? args : [];
  if (a.some((w) => typeof w !== 'string' || /[;&|`<>]|\$\(/.test(w))) return '';
  const word = programWord(executable);
  if (word === 'pytest' || word === 'py.test') return 'pytest';
  if (/^(?:python(?:\d+(?:\.\d+)?)?|py)$/.test(word)) return a[0] === '-m' && a[1] === 'pytest' ? 'pytest' : '';
  if (word === 'dotnet') return a[0] === 'test' ? 'dotnet' : '';
  if (word === 'vitest' || word === 'jest') return word;
  if (word === 'npx') { const w = programWord(a.find((x) => !x.startsWith('-'))); return w === 'vitest' || w === 'jest' ? w : ''; }
  if (word === 'node') {
    const first = a.findIndex((w) => !w.startsWith('-'));
    const script = first >= 0 ? slash(a[first]) : '';
    if (/(?:^|\/)node_modules\/vitest\/vitest\.mjs$/i.test(script)) return 'vitest';
    if (/(?:^|\/)node_modules\/(?:jest|jest-cli)\/bin\/jest(?:\.js)?$/i.test(script)) return 'jest';
    const at = a.indexOf('--test');
    return at >= 0 && (first < 0 || at < first) ? 'node' : '';
  }
  return '';
}
// A failure line as compared between the head and the base: the root folders and a trailing time taken out.
function lineKey(text, roots) {
  let k = String(text).replace(ANSI, '');
  for (const r of roots) for (const p of new Set([slash(r), slash(real(r))])) if (p && p.length > 1) k = k.split(p).join('<root>');
  return k.replace(/\s+[[(]\d+(?:\.\d+)?\s*m?s[\])]\s*$/, '').trim();
}
// The task's base (task.json `base` in the notes folder), or '' when it names none that reads as a plain ref.
function taskBase(notesDir) {
  let t;
  try { t = JSON.parse(fs.readFileSync(path.join(notesDir, 'task.json'), 'utf8').replace(/^﻿/, '')); } catch { return ''; }
  const b = t && typeof t.base === 'string' ? t.base.trim() : '';
  return /^[\w./-]+$/.test(b) && !b.startsWith('-') && !b.includes('..') ? b : '';
}

/** A file as a runner printed it (relative to `cwd`, absolute, or a file: URL), as its path from `top`; '' when outside. */
export function fromTop(file, cwd, top) {
  let f = String(file || '').trim();
  if (!f) return '';
  if (/^file:\/\//i.test(f)) { try { f = fileURLToPath(f); } catch { return ''; } }
  const abs = path.resolve(real(cwd), f);
  const rel = slash(path.relative(real(top), real(abs)));
  return !rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel) ? '' : rel;
}

// One count from the run's own total lines (each line's number, summed over every run in the output), or null when none.
function summed(lines, re) {
  const found = lines.map((l) => re.exec(l)).filter(Boolean);
  return found.length ? found.reduce((n, m) => n + Number(m[1]), 0) : null;
}

// Jest: " FAIL  <file> (6.1 s)", then a "  ● <describe> › <test>" block per failing test; "Summary of all failing tests"
// repeats them. A whole file that failed to run, or a run that stopped early ("N of M total"), is not the certain case.
function jestRun(lines) {
  const failed = summed(lines.filter((l) => /^\s*Tests:\s/.test(l)), /^\s*Tests:\s+(\d+) failed\b/);
  const out = [];
  const seen = new Set();
  let file = null, why = '';
  if (lines.some((l) => /^\s*(?:Test Suites|Tests):\s.*\b\d+ of \d+ total\b/.test(l))) why = 'the Jest run stopped early (a bail): some tests never ran';
  for (const l of lines) {
    const head = /^\s*(FAIL|PASS)\s+(\S.*)$/.exec(l);
    if (head) {
      const name = head[2].replace(/\s+\(\d+(?:\.\d+)?\s*m?s\)$/, '').trim();
      file = head[1] === 'FAIL' ? (/\s/.test(name) ? null : name) : null;
      if (head[1] === 'FAIL' && !file) why ||= `a failing Jest file has a name that cannot be read for certain (${name})`;
      continue;
    }
    if (/^\s*(?:Test Suites|Tests|Snapshots|Time):\s/.test(l) || /^\s*Summary of all failing tests\b/.test(l)) { file = null; continue; }
    const title = /^\s*●\s+(.+)$/.exec(l);
    if (!title || !file) continue;
    if (/^Test suite failed to run\b/.test(title[1].trim())) { why ||= `the Jest file ${file} failed to run as a whole`; continue; }
    const id = `${file} > ${title[1].trim()}`;
    if (!seen.has(id)) { seen.add(id); out.push({ shown: file, rest: title[1].trim(), word: 'FAIL' }); }
  }
  return { runner: 'jest', tests: out, failed, parents: 0, why };
}

// pytest: the short test summary's "FAILED <node id> - <reason>" and "ERROR <node id> - <reason>" lines, and the closing
// "== 1 failed, 2 passed in 0.12s ==" line. A node id with a space cannot be read for certain.
// 2026-12-16 (Codex review PR 113, family 3, D4, F22, F23): exactly one closing totals line (two sessions in one log are not
// one run); the id is the word right after FAILED/ERROR, with its brackets paired (a lazy read cut "test_p[a - b]" at
// " - "); an id with no "::" is a file that did not load (a collection error); the FAILED/ERROR word is kept.
function pytestRun(lines) {
  const closing = lines.map((l) => /^=+ (.*\bin \d+(?:\.\d+)?s\b.*?) =+\s*$/.exec(l.trim())).filter(Boolean);
  if (closing.length !== 1) return null;
  const last = closing[0];
  const n = (w) => Number((new RegExp(`(\\d+) ${w}\\b`).exec(last[1]) || [0, 0])[1]);
  const out = [];
  const seen = new Set();
  let why = '';
  const count = (s, c) => s.split(c).length - 1;
  for (const l of lines) {
    if (!/^(?:FAILED|ERROR) /.test(l)) continue;
    const m = /^(FAILED|ERROR) (\S+)(?: - .*)?$/.exec(l.trimEnd());
    if (!m || count(m[2], '[') !== count(m[2], ']')) { why ||= `a pytest failure line cannot be read for certain (${l.trim().slice(0, 120)})`; continue; }
    if (!m[2].includes('::')) { why ||= `the pytest file ${m[2]} did not load as a whole (a collection error)`; continue; }
    if (seen.has(m[2])) continue;
    seen.add(m[2]);
    const [shown, ...rest] = m[2].split('::');
    out.push({ shown, rest: rest.join('::'), sep: '::', word: m[1] });
  }
  return { runner: 'pytest', tests: out, failed: n('failed') + n('errors?'), parents: 0, why };
}

// dotnet test: a failing test's file is the file of its own frame in its stack trace ("at Ns.Class.Method() in <file>:line
// N"), the runner's own line. A test with no such frame (no symbols, a display name) has no certain file.
const dotnetBare = (name) => { const m = /^([\w.`+]+)\s*\(.*\)\s*$/s.exec(String(name)); return m ? m[1] : String(name).trim(); };
function dotnetFile(lines, name) {
  const want = dotnetBare(name);
  const files = new Set();
  for (const l of lines) {
    const m = /^\s*at (.+?)\(.*\) in (.+):line \d+\s*$/.exec(l);
    if (m && m[1].trim() === want) files.add(m[2].trim());
  }
  return files.size === 1 ? [...files][0] : '';
}
// 2026-12-16 (Codex review PR 113, family 3, F25): the project and target a dotnet failure belongs to, from the first totals
// line after its own "Failed <name> [..]" line ("... - Shop.Tests.dll (net8.0)"); '' when that line names none.
function dotnetProject(lines, name) {
  const at = lines.findIndex((l) => { const m = /^\s*Failed\s+(\S.*?)\s*\[[^\]]*\]\s*$/.exec(l); return m && m[1] === name; });
  for (let i = at < 0 ? lines.length : at + 1; i < lines.length; i++) {
    if (!/^\s*(?:Passed|Failed)!\s+-\s/.test(lines[i])) continue;
    const m = /\s-\s+([^,]+?)\s*$/.exec(lines[i].replace(/^\s*(?:Passed|Failed)!\s+-\s+/, ''));
    return m && !/^Duration:/.test(m[1]) ? m[1] : '';
  }
  return '';
}

// node --test (TAP): parents that failed only because a subtest failed (failureType subtestsFailed, type test). They are in
// node's fail total, and are no test of their own.
function nodeParents(lines) {
  let n = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^( *)not ok \d+\b/.exec(lines[i]);
    if (!m) continue;
    const key = ' '.repeat(m[1].length + 2);
    if ((lines[i + 1] || '').trimEnd() !== key + '---') continue;
    let parent = false, test = false;
    for (let j = i + 2; j < lines.length && lines[j].trimEnd() !== key + '...'; j++) {
      if (lines[j] === `${key}failureType: 'subtestsFailed'`) parent = true;
      if (lines[j] === `${key}type: 'test'`) test = true;
    }
    if (parent && test) n++;
  }
  return n;
}

/**
 * The failing tests of a run's output: { runner, tests: [{ id, key, file, shown }], certain, failed, parents, why }. `key`
 * is the failure line as compared with the base run's (lineKey). `id` is the test's
 * file from `top`, then its suites and title as the runner printed them; `file` its test file from `top`; `shown` the file
 * as the runner printed it. `certain`: every failure of the run is named, each with a file of this repository that exists
 * (`root`: where the files are looked for, the run's own copy), and the runner's own total says the same.
 */
export function readFailures(text, { cwd, top, root = top }) {
  const plain = String(text || '').replace(ANSI, '');
  const lines = plain.split(/\r?\n/);
  const none = (why) => ({ runner: '', tests: [], certain: false, failed: null, parents: 0, why });
  if (ENV_ERR.test(plain)) return none('the run shows a machine failure (a database, a connection, the test host or memory), not only failing tests');
  // 2026-12-16 (Codex review PR 113, family 3, D1, D2, D4, F20, F21): exactly one runner's own mark (a node run that quotes
  // Jest's "Test Suites:" line was read as Jest), no early-stop or interrupt line, and no line of a failure that belongs to
  // no test. Any of them: not certain.
  const marks = runnersIn(lines);
  if (marks.length !== 1) return none(marks.length ? `the output holds the marks of more than one runner (${marks.join(', ')})` : 'the output holds no test runner\'s own totals');
  const stopped = lines.find((l) => STOPPED.some((re) => re.test(l)));
  if (stopped !== undefined) return none(`the run stopped early or was cut off, so some tests never ran (${stopped.trim().slice(0, 120)})`);
  const broken = lines.find((l) => BROKEN.some((re) => re.test(l)));
  if (broken !== undefined) return none(`the output shows a build, load, collection or unhandled error, which belongs to no test (${broken.trim().slice(0, 120)})`);
  let run = null;
  if (marks[0] === 'jest') run = jestRun(lines);
  else if (marks[0] === 'pytest') { run = pytestRun(lines); if (!run) return none('pytest\'s closing totals line is not in the output once'); }
  if (!run) {
    const reasons = failureReasons(plain);
    const runners = [...new Set(reasons.map((r) => r.runner))];
    if (runners.length > 1) return none(`the output holds failures of more than one runner (${runners.join(', ')})`);
    const runner = runners[0] || '';
    const tests = [];
    let why = '', failed = null, parents = 0;
    for (const r of reasons) {
      const name = String(r.name || '').trim();
      // F25: a dotnet failure keeps its full name as printed, its file and its project and target.
      if (runner === 'dotnet') { tests.push({ shown: dotnetFile(lines, name), rest: name, own: true, word: 'Failed', label: dotnetProject(lines, name) }); continue; }
      // A whole test file that failed (it did not load) ran none of its tests: not certain.
      if (/^(\S+) \[ \1 \]$/.test(name)) { why ||= `the test file ${name.split(' ')[0]} failed as a whole, so its tests never ran`; continue; }
      // F24: a Vitest project's label stays in the failure line.
      const label = runner === 'vitest' ? (/^\|[^|]*\|\s+/.exec(name) || [''])[0] : '';
      const parts = name.slice(label.length).split(' > ');
      if (parts.length < 2 || /\s/.test(parts[0])) { why ||= `a failing test names no file that can be read for certain (${name})`; continue; }
      tests.push({ shown: parts[0], rest: parts.slice(1).join(' > '), word: runner === 'node' ? 'not ok' : 'FAIL', label });
    }
    if (runner === 'node') {
      const tap = lines.some((l) => /^TAP version \d+\s*$/.test(l));
      failed = summed(lines, tap ? /^# fail (\d+)\s*$/ : /^ℹ fail (\d+)\s*$/);
      parents = tap ? nodeParents(lines) : 0;
    } else if (runner === 'vitest') {
      if (lines.some((l) => /\bUnhandled (?:Errors?|Rejection)\b/i.test(l))) why ||= 'the Vitest run shows an unhandled error, which belongs to no test';
      failed = summed(lines, /^\s*Tests\s+(\d+) failed\b/) || 0;
      failed += summed(lines.filter((l) => l.includes('⎯')), /Failed Suites (\d+)/) || 0;
    } else if (runner === 'dotnet') {
      failed = summed(lines, /^\s*(?:Passed|Failed)!\s+-\s+Failed:\s+(\d+),/) ?? summed(lines, /^\s*Test summary:\s+total:\s+\d+,\s+failed:\s+(\d+)/i);
    }
    run = { runner, tests, failed, parents, why };
  }
  const out = [];
  let why = run.why;
  if (run.runner && run.runner !== marks[0]) why ||= `the failures read are ${run.runner}'s, and the output's totals are ${marks[0]}'s`;
  for (const t of run.tests) {
    // A dotnet test is named by the runner as itself; every other runner's id starts with its file from the repository top.
    const file = t.shown ? fromTop(t.shown, cwd, top) : '';
    if (!file || !fs.existsSync(path.join(root, file))) { why ||= `a failing test's file cannot be found in this repository (${t.rest || t.shown || '?'})`; continue; }
    const id = t.own ? t.rest : `${file}${t.sep || ' > '}${t.rest}`;
    // F22-F25: the failure line compared with the base run's: its word, project, file and full name, the roots taken out.
    const key = lineKey(`${t.word} ${t.label || ''}${t.own ? `${t.rest} in ${file}` : id}`, [cwd, top, root]);
    out.push({ id, key, file, shown: slash(t.shown) });
  }
  const ids = new Set(out.map((t) => t.id)), keys = new Set(out.map((t) => t.key));
  if (!why && (ids.size !== out.length || keys.size !== out.length)) why = 'two failing tests have the same name';
  if (!why && !out.length) why = 'no failing test is named in the runner\'s own lines';
  if (!why && !Number.isInteger(run.failed)) why = 'the runner\'s own failed total is not in the output';
  if (!why && run.failed !== out.length + run.parents) why = `the runner's own total says ${run.failed} failing, and ${out.length + run.parents} were named`;
  // D4: the whole log's own failed total (every totals line of every run in it) is the runner's own. pytest's closing line
  // is read once above (countLog reads no pytest line).
  const whole = countLog(plain);
  if (!why && run.runner !== 'pytest' && (!whole || whole.failed !== run.failed)) why = `the whole output's failed total (${whole ? whole.failed : 'none'}) is not the runner's own (${run.failed})`;
  return { runner: run.runner, tests: out, certain: !why, failed: run.failed, parents: run.parents, why };
}

/** The baseline record of a notes folder, or null. */
export function readBaseline(notesDir) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(notesDir, BASELINE_NAME), 'utf8'));
    return r && typeof r === 'object' && !Array.isArray(r) && r.kind === BASELINE_KIND && r.tests && typeof r.tests === 'object' ? r : null;
  } catch { return null; }
}
function writeBaseline(notesDir, record) {
  const file = path.join(notesDir, BASELINE_NAME), temp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(temp, JSON.stringify(record, null, 1) + '\n'); fs.renameSync(temp, file); return true; }
  catch { try { fs.unlinkSync(temp); } catch { /* gone */ } return false; }
}
/** The tests of the task's last suite run that the tool found old (the end list's lines read them). */
export function oldFailuresOf(notesDir) {
  const r = notesDir ? readBaseline(notesDir) : null;
  return r && r.last && Array.isArray(r.last.old) && r.last.passed === true ? r.last.old.filter((x) => typeof x === 'string' && x) : [];
}
/** A later suite run that passed by itself: the old failures of an earlier run are no longer this task's to name. */
export function forgetLastRun(notesDir) {
  const r = notesDir ? readBaseline(notesDir) : null;
  if (r && r.last) { delete r.last; writeBaseline(notesDir, r); }
}
/** The end list's line of one old failure. */
export const endListLine = (id) => `${END_LIST_WORDS}: ${id}`;

// git, without the variables of a hook or another repository (GIT_DIR, GIT_INDEX_FILE, ...); a test's own git config stays.
function git(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k) || /^GIT_CONFIG_(?:GLOBAL|NOSYSTEM|SYSTEM)$/i.test(k)));
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

// The run of `tests` on the base commit: { ok, why, failed: Set of failure keys, runId, stdout, stderr }. A copy of the
// commit in a temp folder outside the repository, removed after the run; the logs are kept beside the suite's receipt.
// 2026-12-16 (Codex review PR 113, family 3, F16, F18, F19, F28): ok only in the plain certain case: the copy borrows no
// installed packages of this work tree (no link), both logs are kept beside the receipt, and the run either exited 0 with
// tests that ran (nothing fails there: `failed` is empty, whatever its lines say) or exited 1 with a certain reading of the
// same runner. Anything else: not ok, and nothing is judged on the base.
async function runOnBase({ top, base, spec, cwd, tests, runner, run, rerunArgs, note, keepDir }) {
  const scratch = real(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-base-run-')));
  const copy = path.join(scratch, 'copy');
  try {
    const rel = path.relative(real(top), real(cwd));
    if (rel.split(/[\\/]/)[0] === '..' || path.isAbsolute(rel)) return { ok: false, why: 'the suite runs outside the repository' };
    const common = path.resolve(top, git(top, ['rev-parse', '--git-common-dir']));
    git(scratch, ['clone', '-q', '--shared', '--no-checkout', common, copy]);
    for (const key of ['core.autocrlf', 'core.eol', 'core.longpaths']) {
      let value = '';
      try { value = git(top, ['config', '--get', key]); } catch { value = ''; }
      if (value) git(copy, ['config', key, value]);
    }
    git(copy, ['checkout', '-q', '--force', '--detach', base]);
    const baseTree = git(copy, ['rev-parse', 'HEAD^{tree}']);
    // Vitest and Jest run only the failing files; any other runner, or a command those words cannot narrow, runs whole.
    let args = spec.args || [];
    if (runner === 'vitest' || runner === 'jest') {
      const narrowed = rerunArgs(spec.executable, args, [...new Set(tests.map((t) => t.shown))], runner, '');
      if (narrowed) args = narrowed;
    }
    const r = await run({ executable: spec.executable, args, cwd: path.join(copy, rel), outputRoot: path.join(scratch, 'out'),
      timeoutMs: Number.isInteger(spec.timeoutMs) ? spec.timeoutMs : 300000, ...(Array.isArray(spec.secrets) ? { secrets: spec.secrets } : {}), note });
    const keep = (from, name) => { try { const to = path.join(keepDir, name); fs.copyFileSync(from, to); return to; } catch { return ''; } };
    const stdout = keepDir && r && r.stdout ? keep(r.stdout, `base-${r.runId}-stdout.log`) : '';
    const stderr = keepDir && r && r.stderr ? keep(r.stderr, `base-${r.runId}-stderr.log`) : '';
    if (!r || r.reason || r.signal || !Number.isInteger(r.nativeExitCode)) return { ok: false, why: `the base run did not finish as a test run (${(r && (r.reason || r.signal)) || 'no exit code'})` };
    if (!r.source || r.source.treeBefore !== baseTree || r.source.treeAfter !== baseTree) return { ok: false, why: 'the base run was not bound to the base commit\'s own code' };
    if (!stdout || !stderr) return { ok: false, why: 'the base run\'s logs could not be kept beside the suite\'s receipt' };
    const ran = testCount(r);
    if (r.nativeExitCode === 0) return ran && ran.total > 0 ? { ok: true, failed: new Set(), ids: new Set(), runId: r.runId, stdout, stderr } : { ok: false, why: 'the base run shows no test that ran' };
    if (r.nativeExitCode !== 1) return { ok: false, why: `the base run exited with code ${r.nativeExitCode}, not 1 (a plain run with failing tests)` };
    const read = readFailures(readText(r.stdout) + '\n' + readText(r.stderr), { cwd: path.join(copy, rel), top: copy });
    if (!read.certain) return { ok: false, why: `the base run's failures cannot be named for certain (${read.why})` };
    if (read.runner !== runner) return { ok: false, why: `the base run's output is ${read.runner}'s, not ${runner}'s` };
    if (ran ? ran.failed !== read.failed : runner !== 'pytest') return { ok: false, why: 'the base run\'s whole failed total is not the failures it names' };
    return { ok: true, failed: new Set(read.tests.map((t) => t.key)), ids: new Set(read.tests.map((t) => t.id)), runId: r.runId, stdout, stderr };
  } catch (error) {
    return { ok: false, why: `the base commit could not be run (${String((error && (error.stderr || error.message)) || error).split(/\r?\n/).find(Boolean) || 'error'})` };
  } finally {
    try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* the temp folder is the system's to clear */ }
  }
}

/**
 * After a failed run of the task's full suite: which failing tests are old (they fail on the base commit too). Returns
 * null when there is nothing to check (the run passed, or it stopped for another reason than its tests), else
 * { receipt, lines }: the receipt passed with `oldFailures` when every failing test is old, else the receipt as it was.
 * `tools`: evidence.mjs's { runCommand, taskFiles, rerunArgs } (evidence.mjs hands in its own; read from it otherwise).
 * `run`: tests only (in place of runCommand). The receipt's own run folder gets the base run's logs.
 */
export async function checkOldFailures({ receipt, spec, notesDir, tools, run, note }) {
  if (!receipt || receipt.status !== 'failed' || receipt.reason || receipt.signal || !Number.isInteger(receipt.nativeExitCode) || receipt.nativeExitCode === 0) return null;
  const stay = (lines) => ({ receipt, lines });
  const notChecked = (why) => stay([`OLD FAILURES NOT CHECKED: ${why}; the suite stays failed`]);
  if (!notesDir || !spec || typeof spec.executable !== 'string') return null;
  const src = receipt.source;
  if (!src || typeof src.toplevel !== 'string' || !src.treeAfter || src.treeBefore !== src.treeAfter) return null;
  if (receipt.remote || /^ssh(?:\.exe)?$/i.test(path.basename(String(spec.executable)))) return notChecked('the suite ran on the second PC, and its tests are not run on the base commit here');
  const top = src.toplevel;
  // 2026-12-16 (Codex review PR 113, family 3): the plain certain case only (the top of this file). D1, D2: exit 1 and one
  // direct runner call with no early-stop word.
  if (receipt.nativeExitCode !== 1) return notChecked(`the suite exited with code ${receipt.nativeExitCode}, not 1 (a plain run with failing tests), so it may have stopped before every test ran`);
  const command = directRunner(spec.executable, spec.args);
  if (!command) return notChecked('the suite is not one direct call of a known test runner (node --test, pytest, dotnet test, Vitest, Jest), so its output may hold more than test failures');
  const stopWord = (spec.args || []).find((w) => STOP_ARGS.test(w) || (command === 'pytest' && /^-[A-Za-z]*x[A-Za-z]*$/.test(w)));
  if (stopWord) return notChecked(`the suite command stops at a failure or runs only some tests (${stopWord})`);
  if (!receipt.runDir) return notChecked('the suite\'s receipt has no run folder to keep the base run\'s logs in');
  // D3: the task's base, never the spec's, strictly before HEAD.
  const named = taskBase(notesDir);
  if (!named) return notChecked(`the task names no base (task.json base in ${slash(notesDir)}), so the base commit of this change cannot be read`);
  const { runCommand, taskFiles, rerunArgs } = tools || await import('./evidence.mjs');
  const files = taskFiles(top, named);
  if (!files || !files.base) return notChecked('the base commit of this change cannot be read');
  let head = '';
  try { head = git(top, ['rev-parse', 'HEAD']); git(top, ['merge-base', '--is-ancestor', files.base, head]); } catch { head = ''; }
  if (!head || head === files.base) return notChecked(`the base commit ${files.base.slice(0, 12)} is not a commit before HEAD, so a failure of this change would look old`);
  // F17, F16: no dependency file changed, and no installed packages a copy of the base would lack.
  const manifest = files.changed.find((f) => MANIFEST.test(slash(f)));
  if (manifest) return notChecked(`this change touches the dependency file ${slash(manifest)}, so the base commit would run with other packages than its own`);
  let modules;
  try { modules = moduleFolders(top); } catch { modules = ['(the repository folder cannot be read)']; }
  if (modules.length) return notChecked(`the repository has installed packages (${slash(modules[0])}) that a copy of the base commit has not, and the base run never borrows this work tree's`);
  const ours = readFailures(readText(receipt.stdout) + '\n' + readText(receipt.stderr), { cwd: receipt.cwd, top });
  if (!ours.certain) return notChecked(ours.why || 'its failing tests cannot be named for certain');
  if (ours.runner !== command) return notChecked(`the output is ${ours.runner}'s, not that of the ${command} run the suite command names`);
  // D4: the whole log's own failed total is the failures named (pytest: its one closing line, read by readFailures).
  const count = testCount(receipt);
  if (count ? count.failed !== ours.failed : ours.runner !== 'pytest') return notChecked('the whole output\'s failed total is not the failures it names');
  const changed = new Set(files.changed.map(fold));
  const touched = ours.tests.filter((t) => changed.has(fold(t.file)));
  const others = ours.tests.filter((t) => !changed.has(fold(t.file)));
  const short = files.base.slice(0, 12);
  // The kept baseline: the base commit's results of every failure line checked so far in this task, by its key. Another
  // base, or a record of an older rule, starts anew.
  const kept = readBaseline(notesDir);
  const record = kept && kept.base === files.base && kept.match === MATCH ? kept : { kind: BASELINE_KIND, base: files.base, match: MATCH, tests: {} };
  const unknown = others.filter((t) => !record.tests[t.key]);
  const lines = [];
  const baseRuns = [];
  let notRun = '';
  if (unknown.length) {
    lines.push(`BASE RUN: ${unknown.length} failing test(s) in test files this change does not touch run once on the base commit ${short}`);
    const r = await runOnBase({ top, base: files.base, spec, cwd: receipt.cwd, tests: unknown, runner: ours.runner, run: run || runCommand, rerunArgs, note, keepDir: receipt.runDir });
    if (!r.ok) notRun = r.why;
    else {
      baseRuns.push({ runId: r.runId, stdout: r.stdout, stderr: r.stderr });
      const at = new Date().toISOString();
      for (const t of unknown) {
        // F22-F25: failed there too only by the same failure line. Else it does not fail there (that run named every failure).
        if (r.failed.has(t.key)) record.tests[t.key] = { id: t.id, onBase: 'failed', runId: r.runId, at, stdout: r.stdout, stderr: r.stderr };
        else record.tests[t.key] = { id: t.id, onBase: 'not-failed', runId: r.runId, at, ...(r.ids.has(t.id) ? { other: true } : {}) };
      }
    }
  }
  // F28: a kept result of an earlier run counts only when its base logs are copied beside this receipt too.
  const bring = (seen) => {
    if (baseRuns.some((b) => b.runId === seen.runId)) return true;
    if (typeof seen.runId !== 'string' || !/^[\w.-]+$/.test(seen.runId) || typeof seen.stdout !== 'string' || typeof seen.stderr !== 'string') return false;
    try {
      const out = path.join(receipt.runDir, `base-${seen.runId}-stdout.log`), err = path.join(receipt.runDir, `base-${seen.runId}-stderr.log`);
      fs.copyFileSync(seen.stdout, out);
      fs.copyFileSync(seen.stderr, err);
      baseRuns.push({ runId: seen.runId, stdout: out, stderr: err, kept: true });
      return true;
    } catch { return false; }
  };
  const old = [], mine = [];
  for (const t of touched) mine.push(`FROM THIS CHANGE: ${t.id} — its test file ${t.file} is changed by this change`);
  for (const t of others) {
    const seen = record.tests[t.key];
    if (seen && seen.onBase === 'failed' && bring(seen)) old.push(t.id);
    else if (seen && seen.onBase === 'failed') mine.push(`NOT CHECKED ON THE BASE: ${t.id} — the base run's logs could not be copied beside this suite's receipt`);
    else if (seen && seen.onBase === 'not-failed') mine.push(`FROM THIS CHANGE: ${t.id} — ${seen.other ? `on the base commit ${short} it fails with another failure line (word, project or name), not this one` : `it passes on the base commit ${short}`}, so it comes from this change`);
    else mine.push(`NOT CHECKED ON THE BASE: ${t.id} — ${notRun || 'the base run did not name every failure, so this test could not be judged'}`);
  }
  const passed = !mine.length && old.length > 0;
  record.last = { runId: receipt.runId, tree: src.treeAfter, at: new Date().toISOString(), old, passed };
  const recordFile = path.join(notesDir, BASELINE_NAME);
  const saved = writeBaseline(notesDir, record);
  for (const id of old) lines.push(`OLD FAILURE: ${id} — ${END_LIST_WORDS}: it fails on the base commit ${short} too; it goes on the end list and does not block`);
  if (!passed) return stay([...lines, ...mine, `OLD FAILURES: ${old.length} old, ${mine.length} from this change or not checked; the suite stays failed${saved ? ` (base results kept in ${slash(recordFile)})` : ''}`]);
  if (!saved) return stay([...lines, `OLD FAILURES NOT CHECKED: the baseline record ${slash(recordFile)} cannot be written; the suite stays failed`]);
  // D4: `certain` and `parents` let the gate's count (run-summary testCount) set the failed tests apart only for this result.
  const done = { ...receipt, status: 'passed', nativeExitCode: 0,
    oldFailures: { tests: old, base: files.base, firstExitCode: receipt.nativeExitCode, counted: count ? count.failed : null, parents: ours.parents, certain: true, baseRuns, record: slash(recordFile), at: new Date().toISOString() } };
  delete done.runDir;
  if (receipt.runDir) fs.writeFileSync(path.join(receipt.runDir, 'metadata.json'), JSON.stringify(done, null, 2));
  return { receipt: { ...done, ...(receipt.runDir ? { runDir: receipt.runDir } : {}) },
    lines: [...lines, `OLD FAILURES: every failing test fails on the base commit ${short} too; the suite counts as passed, and the end list names each (base results kept in ${slash(recordFile)})`] };
}
