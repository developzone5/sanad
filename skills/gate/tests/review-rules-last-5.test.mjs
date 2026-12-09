// 2026-12-09 (owner, sanad-last-5 items 2 and 3, review text only).
// Item 2, the owner's evidence: "measured on a review of safcsp/Schools PR #784 (15 min 1 s): Codex ended at 15:06:35
// and Claude at 15:08:13; the P1 checks waited for Claude, then ran 2 min 4 s." The rule: the checking session of each
// P0 and P1 starts from one engine as soon as that engine's review ends; a P1 both engines report is checked once (the
// second engine joins the running check) and recorded once, since pr-findings.mjs shows a session named for two P0/P1
// findings as code only. The verdict, the finish line and the report still wait for both engines and every check.
// Item 3, the owner's evidence: "The first proof run's result lines were filtered out, so it ran again." The rule: the
// full output of every proof run is saved to a file in the review's notes folder and its result read from that file; a
// proof run is never repeated just to read its result. It decides how output is kept, never what runs.
// Each test fails on the old pages. No test here has a time limit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => fs.readFileSync(path.join(skills, ...p), 'utf8').replace(/\r\n/g, '\n');
const fullReview = () => read('sanad', 'reference', 'full-pr-review.md');
const prReview = () => read('ship', 'reference', 'pr-review.md');
const line = (text, start) => text.split('\n').find((l) => l.startsWith(start)) || '';

test('[item 2] each P0 and P1 check starts when one engine\'s review ends; a finding both engines report is checked once and recorded once; the verdict still waits for both', () => {
  const item = line(fullReview(), '2. Confirm or dismiss each one');
  // The old sentences stay word for word.
  assert.match(item, /Each P0 and P1 gets its own separate checking session: a new read-only session gets the finding and the code at NEW, not your view, and answers confirmed or dismissed with file:line\. A P2 needs no separate checking session/);
  assert.match(item, /When the checks start \(2026-12-09, owner\): start the checking session of each P0 and P1 from one engine as soon as that engine's review ends; do not wait for the other engine\./);
  assert.match(item, /A P0 or P1 both engines report is checked once: when the second engine reports a finding that is already being checked, it joins that check, and no second checking session starts\./);
  assert.match(item, /Record it once, as one finding that names both engines, with its one joined session: the findings command shows a P0 or P1 as `code only` when the same session is named for another P0 or P1, so two records of it would both be `code only`\./);
  // Which rule wins, against "its own separate checking session", How to run it, items 5 and 6, Release questions and a new head.
  assert.match(item, /Which rule wins: this rule decides only when a checking session starts, and that a finding both engines report is one finding; "its own separate checking session" above still holds for every finding\. Both engines still run, as How to run it says\./);
  assert.match(item, /The verdict, the finish line \(item 5\) and the report \(item 6\) still wait for both engines' reports and every checking session\./);
  assert.match(item, /A release question still gets no checking session \(Release questions\), and a new head still starts the review again, its checking sessions included\./);
  // pr-review.md's list of what full-pr-review.md decides carries the rule, its one joined session and the wait for both.
  const lead = line(prReview(), 'When handed a PR to review');
  assert.match(lead, /a separate checking session for each P0 and P1, started from each engine as soon as that engine's review ends, without waiting for the other \(a P0 or P1 both engines report is checked once, in one joined session, and recorded once; the verdict still waits for both engines and every check\)/);
  assert.match(lead, /Its rules win over this page/);
});

test('[item 3] the full output of every proof run goes to a file in the notes folder and its result is read from there; never run again just to read it; PROBE EXPECTED keeps the bare test command', () => {
  const page = fullReview();
  const item = line(page, '7. Every proof run keeps its full output in a file');
  assert.match(item, /^7\. Every proof run keeps its full output in a file \(2026-12-09, owner\)\. A proof run is every test run of this review: your proof tests, and the tests items 2 and 3 choose\./);
  assert.match(item, /Save the full output of each one to a file in the review's notes folder, `<notes>`, the folder that holds `findings-<NEW>\.json`: `<the test command> > <notes>\/proof-<n>\.txt 2>&1; echo "exit \$\?"`\. Then read its result from that file, with grep or tail\./);
  assert.match(item, /A short view on screen is fine, as long as the file holds everything\. A proof run is never repeated just to read its result\. The `TESTS:` line \(item 5\) quotes the result from that file and names the file\./);
  // Which rule wins, against items 2-6, Who writes and who runs, and pr-review.md's PROBE EXPECTED line.
  assert.match(item, /Which rule wins: this item decides only how the output is kept and read, never what runs; items 2, 3, 4 and 6 still decide what runs\. The file is a review note, like the findings file, not a proof test, so Who writes and who runs is unchanged\./);
  assert.match(item, /the `PROBE EXPECTED:` line still names the test command alone, without the `> file` part: the stop hook ignores redirections when it matches a command\./);
  // Item 7 comes right after item 6, and item 6 keeps its start.
  const lines = page.split('\n');
  assert.equal(lines.indexOf(item), lines.findIndex((l) => l.startsWith('6. Which rule wins.')) + 1);
  // pr-review.md: the summary in line 3, and the line beside PROBE EXPECTED.
  const pr = prReview();
  assert.match(line(pr, 'When handed a PR to review'), /the full output of every proof run saved to a file in the review's notes folder and its result read from that file, never run again just to read it/);
  const probe = line(pr, '- The probe\'s red run is a proof run');
  assert.match(probe, /its full output goes to `<notes>\/proof-<n>\.txt` in the review's notes folder, and its result is read from that file \(\[full-pr-review\.md\]\(\.\.\/\.\.\/sanad\/reference\/full-pr-review\.md\), Tests the main session runs, item 7\)\./);
  assert.match(probe, /Which rule wins: the `PROBE EXPECTED:` line still names the exact test command, without the `> file` part, because the stop hook ignores redirections when it matches a command\./);
  const lines2 = pr.split('\n');
  assert.equal(lines2.indexOf(probe), lines2.findIndex((l) => l.startsWith('- Probe tests written to prove the PR\'s bugs')) + 1);
});
