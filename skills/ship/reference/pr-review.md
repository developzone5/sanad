# Reviewing a PR

When handed a PR to review, the human approves and merges, so end in a decision they can act on, as short points: what it does, what to fix, why. Run the review itself as [full-pr-review.md](../../sanad/reference/full-pr-review.md) (one session per PR, both engines, every finding confirmed in the code); its rules win over this page.

- **Lead with the verdict** — "Merge it" / "Don't merge — fix X first." One line, up top, from the proven findings only; the same line names how many release questions to answer before production: "Merge it — 1 question to answer before production".
- **A fact you cannot check is a question, not a P1** ([full-pr-review.md](../../sanad/reference/full-pr-review.md), Release questions): here it is a Question under "Before production release", with the fact that would make it a Bug.
- **Don't review the diff alone.** First pull approval state + CI (review decision, reviews, mergeability, checks), then read the surrounding source — callers, helpers, the whole method — not just the changed hunks. Trace each new branch with concrete inputs.
- **Red-team it** — null/empty/huge/malformed input, edge values, concurrency/duplicate, off-by-one. Findings come from attacking it, not reading it.
- **Each issue = problem + fix + why**, one bullet.
- **Keep blockers apart from minor/follow-up notes**; a non-blocker must not read like a blocker.
- **Tell this PR's faults from older ones** — do not block a merge on debt the PR did not create; mention it apart. A place with the same fault the PR fixes, left unfixed, is not debt: it is a finding of this PR.
- **Say what you did NOT verify**, with the `TESTS:` and `Not checked:` lines ([full-pr-review.md](../../sanad/reference/full-pr-review.md), Tests the main session runs, items 2, 5 and 6).
- Offer the next action (approve now, or open a follow-up); do not do it unasked, and never merge yourself (`ship/SKILL.md`, Push only to the integration branch).
- **The review bot's Slack reply (1.6.0)** is exactly what `review-reply.mjs reply` prints ([full-pr-review.md](../../sanad/reference/full-pr-review.md), Levels): at most five lines — the verdict with the level and why, one line of why, the count of blockers, the first blocker in plain words, and "details" for the rest. No file path or line number in it; the full report stays in the review notes folder. When it exits 1 the review is not finished: post its lines as they are (they name the stage that did not finish), never a verdict. The review stays read-only on the reviewed repository: no commit, no push, no GitHub comment unless the owner asked for one.

## Walking the user through the findings

The user wants to understand every problem well enough to discuss it with the PR's authors, and posts the comments themselves.

- **One problem per message**, in one fixed layout: `## 🔴|🟡|🔵 Problem N — title` (🔴 Blocker, 🟡 Bug, 🔵 Question) · **What happens** (2–3 bullets, ≤ ~20 words each, plain words, no method/class names) · **Where** (file + line + that line's code, inside the PR diff; if the real cause is outside the diff, say so and anchor on the nearest changed line) · **Proof** (the real result in one line, or "code only") · **See it** (numbered steps, only when the user should run it) · **Comment** (code block, same plain words). Wait for the user's result before the next problem. No multi-problem checklists.
- **Run every repro step yourself before giving it** (browser-console snippet, API call, SQL, UI path) and quote the real result. Never write "Reproduced locally" or "Tested" in a comment before that check ran; a helper agent's claim is a lead until you confirm it in the source or live. A step needs data or an account you lack → "code only", and why.
- **Comment template — same words every time, no `**` bold, plain English a teammate reads in 10 seconds:**

  ```
  Blocker|Bug|Question: <short title — a Question is phrased as a real question ending in "?">

  Problem: <one or two sentences, at most 1–2 code refs, optional "(tested: …)" with the real result>

  Fix: <one sentence>
  ```

  Blocker = must fix before merge; Bug = wrong behavior, should fix; Question = the author must decide; a release question is a Question that names the fact that would make it a Bug. Older issues the PR did not add get no comment, unless the PR newly exposes them to more users: then they are a finding of this PR, a Bug or Blocker by their effect (`review-checklist.md` Report item 5). A place with the same fault the PR fixes, left unfixed, gets a Bug comment.
- **Submit** as one GitHub review ("Start a review" per comment, then "Finish your review" → Request changes when any Blocker exists) with a short summary: blockers numbered, counts of bugs/gaps/questions, one design suggestion if any. Posting stays the user's action unless they ask you to post.

## A teammate reviewed our PR

Answer every comment a teammate leaves on the user's own PR with evidence, not a first impression.

1. **Collect everything:** review bodies, inline comments and PR comments (`gh pr view <n> --json reviews`, `gh api repos/<owner>/<repo>/pulls/<n>/comments`, `.../issues/<n>/comments`), plus PR state, CI and whether it still merges.
2. **Check each comment in the code and the ticket** at the PR head: open the lines, trace the case it names, quote the ticket when it decides the rule. A comment naming a reader, screen or field gets a reader-by-reader search, API fields and DTO projections included, never only the frontend callers.
3. **Report to the user, one line per comment:** correct / partly / not correct, with the reason, before any fix. Wait for the yes.
4. **Fix on yes:** prove each real bug red before green, fix it on every path its places list names, add the fixes as new commits on the same PR; squash only when the user asks.
5. **Re-check** the changed lines (whole-diff reviewer) and run the fresh-eyes review on the whole PR, then the full suite once, with no edits while it runs.
6. **Before the push:** update the PR body (`gh pr edit <n> --body-file`), run the PR body check (it must print clean), run `sanad.mjs push-check` and every command it names until it prints ready ([SKILL.md](../SKILL.md) Pre-flight 6), then give the push command with the one question. Reply drafts for the teammate only when the user wants them.

## Testing a PR locally

- Proof tests are written and run only in the review worktree at the PR's head commit ([full-pr-review.md](../../sanad/reference/full-pr-review.md), Who writes and who runs).
- Probe tests written to prove the PR's bugs are expected to fail. After the red run, declare each one on its own line in plain text (not inside a code block): `PROBE EXPECTED: {"command":"<the exact test command>","reason":"<the PR bug it proves>"}`. The stop hook then stops blocking on it; the push guard still refuses while it fails, so a probe never ships. Keep probe files untracked and delete them when the review ends.
- The probe's red run is a proof run: its output is kept in a file ([full-pr-review.md](../../sanad/reference/full-pr-review.md), Tests the main session runs, item 7), and the `PROBE EXPECTED:` line still names the exact test command without the `> file` part.
