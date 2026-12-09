// 2026-12-09 (owner, sanad-last-4 item 8, review text only): a review of PR #784 (a role-sync change) ran all 165
// MySQL-only tests in 33 classes, about 13 of its test minutes, because full-pr-review.md said to run "every test CI
// skips"; the slowest class does not test the PR's code. With CI passed on the head commit, a review now runs only the
// CI-skipped tests that cover the changed code, runs one when it cannot tell, and names every class left out on the
// report's `Not checked:` line. D1's old sentence is gone, and the page says which rule wins.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => fs.readFileSync(path.join(skills, ...p), 'utf8');
const fullReview = () => read('sanad', 'reference', 'full-pr-review.md');
const prReview = () => read('ship', 'reference', 'pr-review.md');

test('[item 8] with CI passed on the head commit, a review runs only the CI-skipped tests that cover the changed code, runs one it cannot judge, and lists the rest under Not checked', () => {
  const page = fullReview();
  // D1's own sentence, rewritten; the old wording is not left beside it, on either page.
  assert.match(page, /Run only the tests of the changed files \(the test files the PR changes, and the test files of each changed source file\), the CI-skipped tests that cover the PR's changed code, and your proof tests\./);
  for (const [name, text] of [['full-pr-review.md', page], ['pr-review.md', prReview()]]) {
    assert.doesNotMatch(text, /every test CI skips/, name);
    assert.doesNotMatch(text, /only the changed files' tests and the tests CI skips/, name);
  }
  // What covers the changed code: a changed test file, or a test class that uses a type or method of a changed source file.
  assert.match(page, /It covers the changed code when it is in a test file the PR changes, or when its test class uses a type or method from a source file the PR changes\. Sharing a test project with such a class is not enough\./);
  assert.match(page, /If you cannot tell whether a CI-skipped test covers the changed code, run it\./);
  // Every class left out is named, in one line, with the one reason.
  assert.match(page, /a `Not checked:` line that names, in one line, every CI-skipped test class that did not run because item 2 left it out, with the reason "not related to the changed code"\./);
  // Review by Codex (2026-12-09, note 9): a test that should run but could not (CI failed, no MySQL here) is never called
  // unrelated: it stays in TESTS:.
  assert.match(page, /A test that should run but could not run here \(item 3, or one that covers the changed code\) is never on that line: it is named in `TESTS:`, with why\./);
  assert.match(prReview(), /Every CI-skipped test class that did not run because it does not cover the changed code goes on the `Not checked:` line, all in one line, with the reason "not related to the changed code"; a test that could not run here is named in `TESTS:` instead/);
  // Time still decides nothing: D4 names the one new way a test is left out, and a slow covering test still runs.
  assert.match(page, /A test is left out only when CI passed it on the same commit, or when CI skips it and it does not cover the changed code \(item 2\)\. A slow test that covers the changed code still runs\./);
  // Which rule wins, against item 3 (CI did not pass), D4 (no time limit), D2 (a step that did not run) and the
  // checklist's CI-SKIPPED line.
  const wins = page.split(/\r?\n/).find((l) => l.startsWith('6. Which rule wins.')) || '';
  assert.match(wins, /Item 2 decides which CI-skipped tests run only when CI passed on NEW; item 3 wins whenever it did not, and then every CI-skipped group runs\./);
  assert.match(wins, /a CI-skipped test is left out for not covering the changed code, never for being slow\./);
  assert.match(wins, /that step ran, so the class goes on the `Not checked:` line, never into the findings command's list of steps that did not run\./);
  assert.match(wins, /The `CI-SKIPPED:` line of the review checklist and the gate's CI-skipped proof are about the author's own proof of a task/);
});
