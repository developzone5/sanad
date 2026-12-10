// 2026-12-10 (owner, sanad-last-6 items 1 and 3, review text only).
// Item 1: a review of safcsp/Schools PR #845 had 'Build & test (.NET 10)' passed and 'docker-api / build-and-push' failed
// on a NuGet token, not a test. Since every check had to pass, the review ran the full backend suite with MySQL and the
// frontend suite, about 20 extra minutes. Now only jobs that run tests decide the CI-passed path; a failed job that runs
// no tests goes on the `Not checked:` line with the reason from its log, or is a finding when that reason points at a
// file the PR changed; a failed job you cannot tell runs tests is a test job.
// Item 3: the PR #784 review ran TeacherInvitationBatchMySqlTests because a code comment named UserService, though no
// code used it. Now only a real use in code counts; a comment or a string mention does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => fs.readFileSync(path.join(skills, ...p), 'utf8');
const fullReview = () => read('sanad', 'reference', 'full-pr-review.md');
const prReview = () => read('ship', 'reference', 'pr-review.md');
const line = (text, start) => text.split(/\r?\n/).find((l) => l.startsWith(start)) || '';

test('[item 1] only jobs that run tests decide the CI-passed path; a failed job that runs no tests goes on the Not checked line, or is a finding', () => {
  const page = fullReview();
  const item2 = line(page, '2. CI passed on NEW:');
  assert.match(item2, /^2\. CI passed on NEW: every check run and every status context on NEW that runs tests has finished with `success`\. One that runs tests and is still `queued`, `in_progress` or `pending` means CI did not pass\./);
  assert.match(item2, /A job or context that runs no tests \(build-and-push, deploy, publish, lint-only and similar\) does not decide this, also when it failed \(2026-12-10, owner\)\./);
  assert.match(item2, /Read why such a job failed from its log: `gh run view --job <job id> --log-failed`, where the job id is the check run's `id` \(`gh api --paginate "repos\/\{owner\}\/\{repo\}\/commits\/<NEW>\/check-runs" --jq '\.check_runs\[\] \| \[\.id, \.name, \.conclusion\] \| @tsv'`\); for a status context, read its description and its link\./);
  assert.match(item2, /If that reason points at a file the PR changes, it is a finding of this review\./);
  assert.match(item2, /If you cannot tell whether a failed or unfinished job or context runs tests, treat it as a test job\./);
  // The old rule, where any failed check or context blocked the path, is gone.
  assert.doesNotMatch(page, /none failed, no context in that status list is `failure`, `error` or `pending`/);
  // Item 3 names a failed or unfinished test job, not any running check.
  assert.match(line(page, '3. '), /^3\. CI did not pass on NEW as item 2 says \(a job or context that runs tests failed or has not finished\), did not run, or passed only on another commit: run the full suite once at NEW, as before, with the groups CI skips turned on\./);
  // Item 5: the same one Not checked line names each failed job that runs no tests, with its name and its reason.
  assert.match(line(page, '5. '), /The same one line also names every job or context that runs no tests and failed on NEW \(item 2\), with its name and the reason from its log, unless that reason points at a file the PR changes: then it is a finding, not on that line\./);
  // pr-review.md keeps the summary in step.
  const pr = prReview();
  assert.match(line(pr, 'When handed a PR to review'), /with CI's test jobs passed on that same commit, a failed job that runs no tests set aside/);
  assert.match(line(pr, '- **State what you did NOT verify**'), /A failed CI job that runs no tests goes on that same line, with its name and the reason from its log, or is a finding when that reason points at a file the PR changed; a failed job you cannot tell runs tests is a test job \(\[full-pr-review\.md\]/);
});

test('[item 3] a CI-skipped test covers the changed code only by a real use in code, never by a comment or string mention', () => {
  const page = fullReview();
  const item2 = line(page, '2. CI passed on NEW:');
  assert.match(item2, /Only a real use in code counts \(2026-12-10, owner\): a type or method that is only named in a comment or a string is no use\./);
  // How it fits the "cannot tell" rule: such a mention is no reason to be unsure.
  assert.match(item2, /If you cannot tell whether a CI-skipped test covers the changed code, run it\. A mention in a comment or a string is no reason to be unsure: it does not cover the changed code\./);
  assert.match(line(prReview(), 'When handed a PR to review'), /the CI-skipped tests whose code really uses the changed code \(a name in a comment or a string does not count\)/);
});

test('[items 1 and 3] item 6 says which rule wins for each', () => {
  const wins = line(fullReview(), '6. Which rule wins.');
  assert.match(wins, /For a failed job that runs no tests \(2026-12-10, owner\): item 2 wins and the CI-passed path holds; item 3 is only for a job or context that runs tests, and a failed one you cannot tell runs tests counts as one, so then item 3 wins\./);
  assert.match(wins, /Such a job goes on the `Not checked:` line \(item 5\), never into the findings command's list of steps that did not run, unless its reason points at a file the PR changes: then it is a finding, recorded with the findings command\./);
  assert.match(wins, /This decides only which tests a review runs: the PR watch of a task's own push \(`ship\/SKILL\.md`, Check the PR head\) still needs every required job to pass\./);
  assert.match(wins, /For real code use \(2026-12-10, owner\): item 2's real-use rule decides what covers the changed code, and "If you cannot tell \.\.\., run it" still holds for a real use you cannot judge; a comment or string mention is not such a case\./);
});
