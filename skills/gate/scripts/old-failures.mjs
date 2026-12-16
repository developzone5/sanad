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
// one line says so. Round 3: a baseline.json an earlier build wrote is never read again, so the end list names no old
// failure (oldFailuresOf is always empty).
export const END_LIST_WORDS = 'old failure, not from this change';

/** The old failures the end list names: none, ever (no failure is credited as old). */
export const oldFailuresOf = () => [];
/** The end list's line of one old failure. */
export const endListLine = (id) => `${END_LIST_WORDS}: ${id}`;

/**
 * After a failed run of the task's full suite: null when there is nothing to say (the run passed, or it stopped for another
 * reason than its tests), else { receipt, lines } with the receipt as it was (failed) and one line that says no failure is
 * counted as old. Nothing runs on the base commit and no log is read (the top of this file).
 */
export async function checkOldFailures({ receipt, spec, notesDir }) {
  if (!receipt || receipt.status !== 'failed' || receipt.reason || receipt.signal || !Number.isInteger(receipt.nativeExitCode) || receipt.nativeExitCode === 0) return null;
  if (!notesDir || !spec || typeof spec.executable !== 'string') return null;
  return { receipt, lines: ['OLD FAILURES NOT CHECKED: a failing test is named only by the runner\'s printed lines, which are no receipt of Sanad\'s, so no failure counts as old; the suite stays failed'] };
}
