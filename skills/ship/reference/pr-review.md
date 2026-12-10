# Reviewing a PR

When handed a PR to review, the human's job is to approve and merge — so end in a decision they can act on, as short points: what it does, what to fix, why. Run the review itself as [full-pr-review.md](../../sanad/reference/full-pr-review.md): one session per PR, both engines, every finding confirmed in the code. Its rules win over this page: every step on every review, tests on the PR's head commit only (with CI's test jobs passed on that same commit, a failed job that runs no tests set aside, only the changed files' tests and the CI-skipped tests whose code really uses the changed code (a name in a comment or a string does not count); when unsure whether one covers it, it runs), a separate checking session for each P0 and P1, started from each engine as soon as that engine's review ends, without waiting for the other (a P0 or P1 both engines report is checked once, in one joined session, and recorded once; the verdict still waits for both engines and every check), the full output of every proof run saved to a file in the review's notes folder and its result read from that file, never run again just to read it, and only the main session writes proof tests, untracked, in its own review worktree.

- **Lead with the verdict** — "Merge it" / "Don't merge — fix X first." One line, up top. The verdict comes from the proven findings only, and the same line names how many release questions to answer before production: "Merge it — 1 question to answer before production".
- **A fact you cannot check is a question, not a P1** — when a finding's harm depends on a fact outside the repo, CI and the PR (how production is deployed, a file used outside the repo), first look for it in the repo (deploy files, CI config, docs) and say where you looked; "I cannot know" with no search named is not accepted. Then it is a Question under "Before production release", with the fact that would make it a Bug, and it never changes the verdict. A finding proven inside the repo keeps its severity. The details: [full-pr-review.md](../../sanad/reference/full-pr-review.md), Release questions.
- **Don't review the diff alone.** First pull approval state + CI (review decision, reviews, mergeability, checks), then read the surrounding source — callers, helpers, the whole method — not just the changed hunks. Trace each new branch with concrete inputs.
- **Red-team it** — null/empty/huge/malformed input, edge values, concurrency/duplicate, off-by-one. Findings come from attacking it, not reading it.
- **Each issue = problem + fix + why**, one bullet.
- **Separate blockers from low-severity/follow-up notes** — a non-blocker must not read like a blocker.
- **Distinguish introduced-by-this-PR from pre-existing/out-of-scope** — don't block a merge on debt the PR didn't create; mention it separately. A place with the same fault the PR fixes, left unfixed, is not debt: it is a finding of this PR.
- **State what you did NOT verify** and which tests ran here or were taken from CI on the head commit (the `TESTS:` line). Every CI-skipped test class that did not run because it does not cover the changed code goes on the `Not checked:` line, all in one line, with the reason "not related to the changed code"; a test that could not run here is named in `TESTS:` instead. A failed CI job that runs no tests goes on that same line, with its name and the reason from its log, or is a finding when that reason points at a file the PR changed; a failed job you cannot tell runs tests is a test job ([full-pr-review.md](../../sanad/reference/full-pr-review.md), Tests the main session runs, items 2, 5 and 6).
- Offer the next action (approve now, or open a follow-up) — don't do it unasked, and never perform the merge yourself (see Push only to the integration branch).

## Walking the user through the findings

The user reviews to understand every problem well enough to discuss it with the PR's authors, and posts the comments themselves.

- **One problem per message**, in the same fixed layout: `## 🔴|🟡|🔵 Problem N — title` (🔴 Blocker, 🟡 Bug, 🔵 Question) · **What happens** (2–3 bullets, ≤ ~20 words each, plain words — no method/class names) · **Where** (file + line + that line's code, a line that is inside the PR diff; if the real cause is outside the diff, say so and anchor on the nearest changed line) · **Proof** (the real result in one line, or "code only") · **See it** (numbered steps, only when the user should run it) · **Comment** (code block, same plain words). Wait for the user's result before the next problem. No multi-problem checklists.
- **Run every repro step yourself before giving it** (browser-console snippet, API call, SQL, UI path). Quote the real result you got. Never write "Reproduced locally" or "Tested" in a comment until that check actually ran; a claim from a helper agent is a lead until you confirm it in the source or live. If a step needs data or an account you don't have, say "code only" and why.
- **Comment template — same words every time, no `**` bold, plain English a teammate reads in 10 seconds:**

  ```
  Blocker|Bug|Question: <short title — a Question is phrased as a real question ending in "?">

  Problem: <one or two sentences, at most 1–2 code refs, optional "(tested: …)" with the real result>

  Fix: <one sentence>
  ```

  Blocker = must fix before merge; Bug = wrong behavior, should fix; Question = the author must decide; a release question is a Question that names the fact that would make it a Bug. Pre-existing issues not introduced by the PR get no comment unless the PR newly exposes them to more users; then they are a finding of this PR, a Bug or a Blocker by their effect, as `review-checklist.md` Report item 5 says. A place with the same fault the PR fixes, left unfixed, is not pre-existing: it gets a Bug comment.
- **Submit** as one GitHub review ("Start a review" per comment, then "Finish your review" → Request changes when any Blocker exists) with a short summary: blockers numbered, counts of bugs/gaps/questions, one design suggestion if any. Posting stays the user's action unless they ask you to post.

## A teammate reviewed our PR

When a teammate leaves comments on the user's own PR, answer every comment with evidence, not with a first impression.

1. **Collect everything:** the review bodies, the inline comments and the PR comments (`gh pr view <n> --json reviews`, `gh api repos/<owner>/<repo>/pulls/<n>/comments`, `.../issues/<n>/comments`), plus the PR state, CI and whether it still merges.
2. **Check each comment in the code and the ticket**, at the PR head: open the lines, trace the case it names, and quote the ticket when it decides the rule. A comment that names a reader, a screen or a field gets a reader-by-reader search, API fields and DTO projections included, never only the frontend callers.
3. **Report to the user, one line per comment:** correct / partly / not correct, with the reason, before any fix. Wait for the user's yes.
4. **Fix on yes:** prove each real bug red before green, fix it on every path its places list names, and add the fixes as new commits on the same PR; squash only when the user asks.
5. **Re-check** the changed lines (whole-diff reviewer) and run the fresh-eyes review on the whole PR, then the full suite once, with no edits while it runs.
6. **Before the push:** update the PR body (`gh pr edit <n> --body-file`), run the PR body check (it must print clean), and give the push command. Reply drafts for the teammate only when the user wants them.

## Testing a PR locally

- Proof tests are written and run only in the review worktree at the PR's head commit ([full-pr-review.md](../../sanad/reference/full-pr-review.md), Who writes and who runs). The script below only runs the app for the browser; it gets no test file.
- EduQuest: `bash ~/.claude/scripts/eduquest/review-local.sh start <PR#> [--account email:Role[:campusId]]...` then `... done` to return. It refuses a dirty tree, checks out `pr-<N>`, restarts the bind-mounted API (the PR's migrations apply to the local DB) and creates test accounts with password `Review@1234` without reading any secret out of the containers. **It switches the branch and restarts the shared API — run it only after the user says go, never as a dry run, and check `git status` and the current branch first: another session may be working in the same repo.**
- Probe tests written to prove the PR's bugs are expected to fail. After the red run, declare each one on its own line in plain text (not inside a code block): `PROBE EXPECTED: {"command":"<the exact test command>","reason":"<the PR bug it proves>"}`. The stop hook then stops blocking on it; the push guard still refuses while it fails, so a probe never ships. Keep probe files untracked and delete them when the review ends.
- The probe's red run is a proof run: its full output goes to `<notes>/proof-<n>.txt` in the review's notes folder, and its result is read from that file ([full-pr-review.md](../../sanad/reference/full-pr-review.md), Tests the main session runs, item 7). Which rule wins: the `PROBE EXPECTED:` line still names the exact test command, without the `> file` part, because the stop hook ignores redirections when it matches a command.
