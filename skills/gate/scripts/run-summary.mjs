// run-summary.mjs — the totals and the failing tests of a finished test run, read from its saved output.
//
// 2026-11-13: a full page suite run straight over ssh printed 600 lines; the tool showing it cut the middle,
// the run said "exit 1", and the failing test could not be seen, so the whole suite ran again. evidence.mjs
// saves the full output to its log files and, when a check fails, prints this short summary above its
// CHECK_COMPLETED line: the runner's own total lines and every line that names a failing test, with the path
// of the full log. A passing check prints nothing more (its receipt says passed).
//
// Runners read: Vitest/Jest (Test Files / Tests totals, FAIL and × lines), dotnet test (Passed!/Failed! total,
// "  Failed <name> [..]" and [FAIL] lines), node --test (ℹ tests/pass/fail, ✖ lines). Anything else still gets
// its last lines, so a failure is never shown as nothing.
import fs from 'node:fs';

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const TOTALS = [
  /^\s*Test Files\s+\d/,                    // vitest
  /^\s*Tests\s+\d+\s+(?:failed|passed)/,    // vitest
  /^\s*(?:Test Suites|Tests):\s+\d/,        // jest
  /^\s*(?:Passed|Failed)!\s+-\s/,           // dotnet test
  /^\s*Total tests:\s*\d/,                  // dotnet (older output)
  /^ℹ (?:tests|pass|fail) \d+$/,            // node --test
  /^# (?:tests|pass|fail) \d+$/,            // node --test, TAP (its output is not a terminal)
];
const FAILS = [
  /^\s*FAIL\s+\S/,                          // vitest / jest: FAIL  src/a.test.ts > name
  /^\s*[×✗]\s+\S/,                          // vitest: × name
  /^\s*Failed\s+\S.*\[[^\]]*\]\s*$/,        // dotnet: Failed Ns.Class.Test [12 ms]
  /\[FAIL\]/,                               // xunit console
  /^\s*✖\s+\S/,                             // node --test
  /^\s*not ok \d+(?!.*#\s*(?:TODO|SKIP)\b)/,   // node --test, TAP, a nested test too (a TODO or SKIP one is no failure)
  /^\s*(?:Error|AssertionError|TestingLibraryElementError|Expected|Received|expected)\b.{0,200}$/, // the first reason lines
];
// Lines of Sanad's own that a summary always keeps (second read of PR 118): a run at normal priority, and an inner summary's
// log path and count, which the outer one would lose.
// The mark a round puts before each line of a job it ran ("  | ", run-steps.mjs) is read past, so every line of a round's
// job counts as the job printed it (third and last read of PR 118: its kept lines, then its failing tests, were lost).
const ROUND_MARK = /^\s*\| /;
const KEPT = [/^PRIORITY: normal/, /^CHECK_SUMMARY — full output:/, /^… \d+ more failing lines? in/];
const TAIL = 8;
// 2026-12-20 (owner, 1.6.4 item 1): "Small outputs. Test, build and remote-run output goes to a log file; only a short
// summary comes back (counts, first failures, log path). A big task must not fill the context again and again." The summary
// shows the runner's totals, the FIRST_FAILS first failing lines and how many more are in the log, and the log's path.
// Which rule wins: this one over 2026-11-13's "every line that names a failing test" (up to 30): the rest stays in the log.
export const FIRST_FAILS = 5;
// An output of at most SHORT_LINES lines is short already: a tool shows it as it is (pre-review's own checks, a short build).
export const SHORT_LINES = 20;

/** The short summary of a run's whole output: totals, the first failing lines, a count of the rest, the log's path. */
// A build's or a linter's own error line ("a.cs(3,9): error CS1002", "  4:1  error  no-undef", "npm ERR!", "Build FAILED").
const ERROR_LINE = /\berror\b|\bERR!|\bfailed\b/i;
// A compiler's or a linter's error in its own fixed shape. 2026-12-20 (Codex review of PR 118): it is a sure failure, so it
// keeps its place in the output's order beside the runner's failing tests; a line that only holds the word "error" may be a
// test's own log, so it comes after them. A passed test's line and "0 errors" name no failure.
// Third read of PR 118: a C, C++, Go or Rust compiler's "file:line:col: error: ..." is a sure failure too, also with a
// space in the file's name or a drive letter before it (last read).
const SURE_ERROR = /\berror\s+[A-Z]{2,}\d+\b|^\s*\d+:\d+\s+error\b|\bnpm (?:ERR!|error)|^\s*(?:[A-Za-z]:)?[^:\s][^:]*:\d+(?::\d+)?:\s*(?:fatal\s+)?error\b/;
const NO_ERROR = /^\s*(?:[✓✔]|ok \d|Passed\s)|\b0 errors?\b|\b0 Error\(s\)/i;
// `also`: a pattern of the caller's own lines that name a problem (pre-review).
export function shortSummary(text, { log = '', first = FIRST_FAILS, failed = false, also = null } = {}) {
  const { totals, fails, errors } = summarize(text, { also });
  const lines = String(text || '').replace(ANSI, '').split(/\r?\n/).map(l => l.replace(ROUND_MARK, '').trim()).filter(Boolean);
  const kept = [...new Set(lines.filter((l) => KEPT.some((re) => re.test(l))))], isKept = (l) => kept.includes(l);
  const found = [...fails, ...errors].filter((l) => !isKept(l));
  const out = [...totals, ...kept, ...found.slice(0, first)];
  if (found.length > first) out.push(`… ${found.length - first} more failing lines in the log`);
  // Nothing named a failure: the last lines, so a failure is never shown as nothing. 2026-12-20 (Codex attack on PR 118): a
  // failed run (`failed`) whose totals passed ("1 passed", then the compiler died) shows them too.
  // The second read: a line that only speaks of an error ("handled on purpose") hid the crash of a failed run the same way.
  if (!fails.length && (failed || (!totals.length && !errors.length))) out.push(...lines.slice(-TAIL).filter((l) => !out.includes(l)));
  if (log) out.push(`full output: ${log}`);
  return out;
}

/** { totals, fails (sure failures, in the output's order), errors (lines that only speak of an error), tail }. */
export function summarize(text, { also = null } = {}) {
  const lines = String(text || '').replace(ANSI, '').split(/\r?\n/).map(l => l.replace(ROUND_MARK, '').replace(/\s+$/, '')).filter(l => l.trim());
  const totals = [...new Set(lines.filter(l => TOTALS.some(re => re.test(l))).map(l => l.trim()))];
  const sure = (l) => FAILS.some(re => re.test(l)) || (SURE_ERROR.test(l) && !NO_ERROR.test(l)) || Boolean(also && also.test(l.trim()));
  const fails = [...new Set(lines.filter(sure).map(l => l.trim()))].filter((l) => !totals.includes(l));
  const named = new Set([...fails, ...totals]);
  const errors = [...new Set(lines.filter((l) => ERROR_LINE.test(l) && !NO_ERROR.test(l)).map(l => l.trim()))].filter((l) => !named.has(l));
  const tail = fails.length ? [] : lines.slice(-TAIL).map(l => l.trim()).filter((l) => !totals.includes(l));
  return { totals, fails, errors, tail };
}

// The lines evidence.mjs prints for a failed check; [] for a passed one.
export function summaryLines(receipt) {
  if (!receipt || receipt.status === 'passed') return [];
  const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
  const errors = read(receipt.stderr);
  const { totals, fails: sure, errors: spoken, tail } = summarize(read(receipt.stdout) + '\n' + errors);
  // With no failing test named, a line that speaks of an error follows the sure ones (a second compiler's; second read).
  const fails = sure.length && !totals.length ? [...sure, ...spoken] : sure;
  const out = [`CHECK_SUMMARY — full output: ${receipt.stdout || '(no log)'}${errors.trim() ? ` and ${receipt.stderr}` : ''}`];
  if (receipt.reason) out.push(`  reason: ${receipt.reason}`);
  for (const l of totals) out.push('  ' + l);
  // 1.6.4 item 1: the first FIRST_FAILS failing lines, then a count of the rest (they stay in the full output).
  for (const l of fails.slice(0, FIRST_FAILS)) out.push('  ' + l);
  if (fails.length > FIRST_FAILS) out.push(`  … ${fails.length - FIRST_FAILS} more failing lines in the full output`);
  for (const l of tail) out.push('  ' + l);
  return out;
}

// 2026-11-14: the only failure of a 1759-test Vitest suite was a 5000 ms timeout in a test file the task never
// touched, and its rerun was written by hand. timeoutFailures says when EVERY failing test of a Vitest or Jest
// run failed by its test timeout, and in which test files; evidence.mjs then offers a rerun of only those files
// with a longer timeout. Anything it cannot account for (an assertion, a hook timeout in Vitest, a suite that
// failed to load, an unhandled error, counts that do not add up, another runner) gives null: no rerun offer.
const VITEST_TIMEOUT = /^Error: Test timed out in \d+ms\b/;   // "Hook timed out" is not raised by --testTimeout
// Jest hooks without a timeout of their own use the test timeout, so a hook timeout counts there.
const JEST_TIMEOUT = /^(?:thrown: "|\w*Error: )?Exceeded timeout of [\d.]+ ?m?s for a (?:test|hook)\b/;
const JEST_OTHER_ERROR = /^(?:thrown:|\w*Error\b|expect\(|Expected\b|Received\b)/;

export function timeoutFailures(text) {
  const lines = String(text || '').replace(ANSI, '').split(/\r?\n/).map(l => l.replace(/\s+$/, ''));
  const vitest = lines.some(l => /^\s*Test Files\s+\d/.test(l)), jest = lines.some(l => /^\s*Test Suites:\s/.test(l));
  if (vitest === jest) return null;
  return vitest ? vitestTimeouts(lines) : jestTimeouts(lines);
}

// One count from the run's own total line (the same number wherever that line repeats), else null.
function total(lines, re) {
  const found = new Set(lines.map(l => (re.exec(l) || [])[1]).filter(Boolean));
  return found.size === 1 ? Number([...found][0]) : null;
}
// Every test ran (2026-11-14): a run stopped early by a bail or a cancel never ran some tests, and a rerun of
// the timed-out files alone cannot stand for them. Vitest keeps a file it never ran in the "(N)" total only,
// with no state, so the states stop adding up to it.
function vitestComplete(lines, title) {
  const found = lines.map(l => new RegExp('^\\s*' + title + '\\s+(.*)\\((\\d+)\\)\\s*$').exec(l)).filter(Boolean);
  return found.length > 0 && found.every(m => {
    const parts = m[1].split('|').map(p => /^\s*(\d+) (?:failed|passed|skipped|todo)\s*$/.exec(p));
    return parts.every(Boolean) && parts.reduce((n, p) => n + Number(p[1]), 0) === Number(m[2]);
  });
}
// The file a FAIL line names, or null when unsure (2026-11-14): a path with a space, read as its last word,
// named a shorter path that looked untouched next to the changed one. Vitest puts a project's label in
// |bars| before the path; Jest a display name, which holds no path sign.
function vitestFile(text) {
  const file = text.trim().replace(/^\|[^|]*\|\s+/, '');
  return /\s/.test(file) ? null : file.replace(/\\/g, '/');
}
function jestFile(text) {
  const words = text.trim().split(/\s+/);
  return words.length > 2 || (words.length === 2 && /[\\/]/.test(words[0])) ? null : words[words.length - 1].replace(/\\/g, '/');
}

// Vitest 3 writes the "Failed Tests N" section to stderr: one or more " FAIL  <file> > <test>" lines, then
// their one shared error. Any other section (Failed Suites, Unhandled Errors) means another kind of failure.
function vitestTimeouts(lines) {
  const tests = total(lines, /^\s*Tests\s+(\d+) failed\b/), files = total(lines, /^\s*Test Files\s+(\d+) failed\b/);
  if (!tests || !files || !vitestComplete(lines, 'Test Files') || !vitestComplete(lines, 'Tests')) return null;
  if (lines.some(l => /^\s*(?:Type )?Errors\s+\d+ (?:errors?|failed)\b/.test(l) || /unhandled errors? during the test run/i.test(l))) return null;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('⎯')) continue;
    const label = lines[i].replace(/⎯/g, '').trim();
    if (label === '' || /^\[\d+\/\d+\]$/.test(label)) continue;   // the dividers between errors
    const banner = /^Failed Tests (\d+)$/.exec(label);
    if (!banner || start !== -1 || Number(banner[1]) !== tests) return null;
    start = i + 1;
  }
  if (start === -1) return null;
  const groups = [];
  let group = null;
  for (const l of lines.slice(start)) {
    if (/^\s*(?:Test Files|Tests)\s+\d/.test(l)) break;
    const fail = /^\s*FAIL\s+(\S.*)$/.exec(l);
    if (fail) {
      if (!group || group.reason !== undefined) groups.push(group = { names: [], reason: undefined });
      group.names.push(fail[1].trim());
    } else if (group && group.reason === undefined && l.trim()) group.reason = l.trim();
  }
  const names = new Set(groups.flatMap(g => g.names));
  const failing = [...new Set([...names].map(n => vitestFile(n.split(' > ')[0])))];
  if (!groups.length || groups.some(g => !VITEST_TIMEOUT.test(g.reason || '')) || names.size !== tests || failing.includes(null) || failing.length !== files) return null;
  return { runner: 'vitest', files: failing };
}

// Jest: " FAIL  <file> (6.1 s)", then a "  ● <describe> › <test>" block per failing test, its first line the
// error. "Summary of all failing tests" repeats the blocks; each test counts once.
function jestTimeouts(lines) {
  const tests = total(lines, /^\s*Tests:\s+(\d+) failed\b/), files = total(lines, /^\s*Test Suites:\s+(\d+) failed\b/);
  // Jest names a run that stopped early "N of M total" (a bail): some suites never ran.
  if (!tests || !files || lines.some(l => /^\s*(?:Test Suites|Tests):\s.*\b\d+ of \d+ total\b/.test(l))) return null;
  const seen = new Map();
  let file = null, block = null;
  for (const l of lines) {
    const head = /^\s*(FAIL|PASS)\s+(\S.*)$/.exec(l);
    if (head) {
      file = head[1] === 'FAIL' ? jestFile(head[2].replace(/\s+\(\d+(?:\.\d+)?\s*m?s\)$/, '')) : null;
      if (head[1] === 'FAIL' && !file) return null;
      block = null; continue;
    }
    if (/^\s*(?:Test Suites|Tests|Snapshots|Time):\s/.test(l) || /^\s*Summary of all failing tests\b/.test(l)) { file = null; block = null; continue; }
    const title = /^\s*●\s+(.+)$/.exec(l);
    if (title) {
      if (!file || /^Test suite failed to run\b/.test(title[1].trim())) return null;
      block = { key: file + '\n' + title[1].trim(), first: true };
      if (!seen.has(block.key)) seen.set(block.key, { file, ok: true });
      continue;
    }
    if (!block || !l.trim()) continue;
    const entry = seen.get(block.key);
    if (block.first) { block.first = false; if (!JEST_TIMEOUT.test(l.trim())) entry.ok = false; }
    else if (JEST_OTHER_ERROR.test(l.trim())) entry.ok = false;   // a second error in the same test
  }
  const failing = [...new Set([...seen.values()].map(e => e.file))];
  if (!seen.size || [...seen.values()].some(e => !e.ok) || seen.size !== tests || failing.length !== files) return null;
  return { runner: 'jest', files: failing };
}

// 2026-12-07 (owner, Sanad speed part 3 task 1: "the gate asks the builder to type results that the trusted records
// already hold"): the passed, failed and total counts of a passing receipt's run, read from its saved logs, as the gate
// shows them. Vitest/Jest (each `Tests` total line, summed over the runs in the log), dotnet test (each project's
// Passed!/Failed! line, summed) and node --test (ℹ tests / pass / fail). null when no count can be read (another runner,
// a log that is gone): the receipt still stands, and the gate says the count was not read.
export function testCount(receipt) {
  const read = (p) => { try { return p ? fs.readFileSync(p, 'utf8') : ''; } catch { return ''; } };
  const sum = countLog(read(receipt && receipt.stdout) + '\n' + read(receipt && receipt.stderr));
  // 2026-12-07 (speed part 3, Codex review): a timeout the evidence tool retired (rerun alone, passed) is no failure:
  // the rerun's passed tests take the place of the first run's failed ones.
  const again = receipt && receipt.retired && receipt.retired.rerunStdout ? countLog(read(receipt.retired.rerunStdout)) : null;
  if (sum && again && again.failed === 0) { const fixed = Math.min(sum.failed, again.passed); sum.failed -= fixed; sum.passed += fixed; }
  // 2026-12-16 (Codex review PR 113, family 3, round 3): no failure is credited as old. A receipt an earlier 1.5.0 build
  // saved as passed with `oldFailures` on it counts at least one failed test, whatever its logs say or if they are gone.
  if (receipt && receipt.oldFailures !== undefined) return { passed: sum ? sum.passed : 0, failed: Math.max(1, sum ? sum.failed : 0), total: sum ? sum.total : 0 };
  return sum;
}

/** Whether the log of a whole run shows that no test passed: a count of none, or `dotnet test` saying it found no test. A log
 *  with no count Sanad can read (another runner or language, a log that is gone) shows nothing, so the receipt stands. */
export function ranNone(receipt) {
  const c = testCount(receipt);
  if (c) return c.passed === 0;
  return [receipt && receipt.stdout, receipt && receipt.stderr].some((p) => { try { return Boolean(p) && /\bNo test (?:is available in|matches the given)\b/i.test(fs.readFileSync(p, 'utf8')); } catch { return false; } });
}

// The counts of one log: every summary line of every run in it, summed. null when no summary line is read.
function countLog(text) {
  const lines = String(text).replace(ANSI, '').split(/\r?\n/);
  const sum = { passed: 0, failed: 0, total: 0 };
  let seen = false;
  const add = (p, f, t) => { sum.passed += p; sum.failed += f; sum.total += t; seen = true; };
  const num = (text, w) => Number((new RegExp(`(\\d+) ${w}`).exec(text) || [0, 0])[1]);
  for (const l of lines) {
    // vitest: "Tests  8 passed | 1 skipped (9)", and a run with every test skipped: "Tests  3 skipped (3)".
    const v = /^\s*Tests\s+(.*)\((\d+)\)\s*$/.exec(l);
    if (v && /\d+ (?:passed|failed|skipped|todo)/.test(v[1])) { add(num(v[1], 'passed'), num(v[1], 'failed'), Number(v[2])); continue; }
    // jest: "Tests:       1 failed, 11 passed, 12 total".
    const j = /^\s*Tests:\s+(.*?)(\d+) total\s*$/.exec(l);
    if (j) { add(num(j[1], 'passed'), num(j[1], 'failed'), Number(j[2])); continue; }
    // dotnet test: "Passed!  - Failed: 0, Passed: 12, Skipped: 0, Total: 12", and the .NET 9 summary line.
    const d = /^\s*(?:Passed|Failed)!\s+-\s+Failed:\s+(\d+),\s+Passed:\s+(\d+),\s+Skipped:\s+(\d+),\s+Total:\s+(\d+)/.exec(l);
    if (d) { add(Number(d[2]), Number(d[1]), Number(d[4])); continue; }
    const d9 = /^\s*Test summary:\s+total:\s+(\d+),\s+failed:\s+(\d+),\s+succeeded:\s+(\d+)/i.exec(l);
    if (d9) { add(Number(d9[3]), Number(d9[2]), Number(d9[1])); continue; }
  }
  if (!seen) {
    // node --test: the "ℹ tests N" summary (spec) or "# tests N" (TAP); a log with several runs sums each of them.
    const all = (w) => lines.map((l) => new RegExp(`^(?:ℹ|#) ${w} (\\d+)$`).exec(l.trim())).filter(Boolean).map((m) => Number(m[1]));
    const t = all('tests'), p = all('pass'), f = all('fail');
    if (t.length && p.length) add(p.reduce((a, b) => a + b, 0), f.reduce((a, b) => a + b, 0), t.reduce((a, b) => a + b, 0));
  }
  return seen ? sum : null;
}
