# Full PR review

Read when the user asks for a review of any kind, on any project: the user's own PR, a teammate's PR, a branch, or a whole series. It is the strongest review Sanad has. A task's own push uses the review its size requires (loop.md Step 3.5): Small and Medium fresh eyes and the other engine, Big the full round. Delta re-checks and join checks do not replace it.

## How to run it

- One session per PR, never one session across a series. Run all of them at once: they only read, so they are light. A series also gets one session for work that is not in a PR yet.
- Run it when a PR is built, before the next PR starts, not after all of them exist.
- Run it on both engines: this one's reviewers and the other engine (see `engines.md`). The other engine runs where it is signed in.
- Scope for one PR: `git diff <OLD> <NEW>`, where OLD is the PR below it in a series, or the merge base with the integration branch for the first or an independent PR. For a merged PR, OLD is the merge base of NEW and the first parent of its merge commit (`gh pr view <n> --json mergeCommit --jq .mergeCommit.oid`), since today's integration branch already holds NEW. NEW is the revision that will be pushed. Check that NEW is that revision before starting.
- A pushed PR is reviewed and tested on its head commit, never on another commit: NEW is `gh pr view <n> --json headRefOid --jq .headRefOid`. Fetch it (`git fetch origin pull/<n>/head`) and add the review worktree at it (`git worktree add --detach <dir> <NEW>`). A merged PR keeps its head commit. Never the integration branch, the merge commit or a local branch tip. Before the verdict, read the head again: a new head means the review starts again on it.
- Give each session this brief, with PR name, OLD and NEW in the prompt; each session's final message is its report, and the main session saves it (Codex: `codex exec -o <report file>`). Add the project's own stack line, and its specs when it has them. No author framing: never say what the change intends beyond the brief.
- Every step of this page runs on every review, also when the caller asks for a quick look. This page wins over "the smallest relevant check" in `sanad/SKILL.md` for a PR review. A step that did not run is named in the report, with why.

## Who writes and who runs

The reviewer sessions and the checking sessions only read, as the brief says. Only the main review session writes and runs proof tests: new untracked files inside its own review worktree. It never edits a tracked file, commits or pushes. This holds also when the caller says "read only" or "do not change any file": such a proof file is no change to the PR, and it is deleted when the review ends. A fix is never part of the review: on the user's yes, the user's own PR gets it as a task through the loop ([loop.md](loop.md)), and a teammate's PR gets a comment.

## Tests the main session runs

1. In the review worktree at NEW, ask CI about that exact commit, every page of it: `gh api --paginate "repos/{owner}/{repo}/commits/<NEW>/check-runs" --jq '.check_runs[] | [.name, .status, .conclusion, .head_sha] | @tsv'`, with the full hash of NEW in place of `<NEW>`. Read the CI workflow at NEW to know which jobs run the tests, and check that each of them is listed. Ask for the commit statuses too, the newest one of each context: `gh api --paginate "repos/{owner}/{repo}/commits/<NEW>/status" --jq '.statuses[] | [.context, .state] | @tsv'`. Read the list, not the overall `state`: with no status at all, GitHub says `pending`.
2. CI passed on NEW: every check run on NEW has finished, none failed, no context in that status list is `failure`, `error` or `pending`, and every job that runs tests shows `success`. A run of a `pull_request` workflow counts: GitHub lists it on NEW, though it tested NEW merged with its base of that time. Then do not rerun the full suite. Run only the tests of the changed files (the test files the PR changes, and the test files of each changed source file), the CI-skipped tests that cover the PR's changed code, and your proof tests. A CI-skipped test is one CI does not run: a skipped job, or a test gated on a setting CI does not set, such as MySQL-only tests. It covers the changed code when it is in a test file the PR changes, or when its test class uses a type or method from a source file the PR changes. Sharing a test project with such a class is not enough. If you cannot tell whether a CI-skipped test covers the changed code, run it.
3. CI did not pass, did not run, is still running, or passed only on another commit: run the full suite once at NEW, as before, with the groups CI skips turned on. A group that cannot run here is named in `TESTS:`.
4. No time limit or time budget decides what runs. A test is left out only when CI passed it on the same commit, or when CI skips it and it does not cover the changed code (item 2). A slow test that covers the changed code still runs.
5. The report has a `TESTS:` line: what ran here, with the command and its quoted result, and what was taken from CI, with the job name and the commit. It also has a `Not checked:` line that names, in one line, every CI-skipped test class that did not run because item 2 left it out, with the reason "not related to the changed code". A test that should run but could not run here (item 3, or one that covers the changed code) is never on that line: it is named in `TESTS:`, with why.
6. Which rule wins. Item 2 decides which CI-skipped tests run only when CI passed on NEW; item 3 wins whenever it did not, and then every CI-skipped group runs. Item 4 still holds: a CI-skipped test is left out for not covering the changed code, never for being slow. A class left out this way is no step that did not run (Every step of this page): that step ran, so the class goes on the `Not checked:` line, never into the findings command's list of steps that did not run. The `CI-SKIPPED:` line of the review checklist and the gate's CI-skipped proof are about the author's own proof of a task: a CI-skipped test that proves a changed path covers the changed code, so it runs under item 2 too.

## Release questions

Two reviews of one PR gave MERGE and DO NOT MERGE: its Major hung on whether any server deploys with DEPLOY.md and docker compose, a fact the reviewer could not know, and one run rated it P1 as if the answer were yes.

- If a finding's harm depends on a fact the reviewer cannot check from the repo, CI or the PR (for example how production is deployed, or whether a file is used outside the repo), it is not P0 or P1. It is reported under "Before production release" as a question, with the fact that would make it P1.
- The reviewer first looks for the answer in the repo (deploy files, CI config, docs) and writes where it looked. "I cannot know" with no search named is not accepted.
- A finding proven inside the repo (a failing test, repro steps run, a separate checking session) keeps its severity.
- The verdict does not change with such a question: it is MERGE or DO NOT MERGE from the proven findings, and its first line names the count of release questions to answer before production.
- Record each one: `node ~/.claude/skills/gate/scripts/pr-findings.mjs add --file <notes>/findings-<NEW>.json --severity release --where <file:line> --text "<the question>" --fact "<the fact that would make it P1>" --searched "<the files and folders searched>"`. The command refuses it without the fact or without a searched place, and refuses one that names a proof inside the repo. Its report prints the "Before production release" section and its count.
- Which rule wins: this rule decides first whether a finding is P0 or P1 at all. So a release question gets no checking session of its own (After the reports, item 2), is never a `code only` P1 (item 3), and does not hold the finish line (item 5). Once the fact is known and makes the harm real, the finding is a P1 and all of those apply. A proof inside the repo wins over this rule: that finding keeps its severity. The brief's severities stay P0, P1 and P2; a release question is a fourth value beside them. In [pr-review.md](../../ship/reference/pr-review.md) it is a Question comment, never a Blocker or a Bug.

## Brief

```text
You are the independent reviewer of one pull request. Read-only: do not edit, commit, push, switch branches, build or run tests.

Read with `git diff <OLD> <NEW>`, `git show <NEW>:<path>` and `git grep ... <NEW>`. The diff OLD..NEW is exactly what this PR adds. Read the callers and callees of changed code at NEW before you judge it.

Check everything in this PR. Give special care to:
- CORRECTNESS: nulls, empties, failures, concurrency and retries; every changed state and error path; server and page agree.
- OLD DATA: rows written before this PR (missing or odd values) still load, edit and display; a new rule does not lock them out; migrations are guarded and safe to re-run.
- ACCESS PAIRS: for each endpoint or query touched, role and owner checks hold on every path, including the sibling endpoint that reaches the same data. Tenant isolation holds.
- EVERY READER: for each rule this PR adds or changes, search every page, report, export, dashboard and role that reads the same data, including roles the ticket does not name. Each reader follows the rule. A place with the same fault this PR fixes, left unfixed, is a finding of this PR, never out of scope.
- REAL USE: a page left open for minutes, data changed by someone else meanwhile, refresh, back, two tabs; older data saved through the new form loses nothing.
- CLIENT STATE: cached queries, autosave, offline, retries, two tabs, a stale page after a server refusal; cache keys carry user scope.
- NEW BLOCKS: any new disabled or refused state must not stop a valid action.
- NUMBERS: money-like values use decimal, respect the column limits, with no rounding or overflow.
- DATABASE: no N+1, needed columns only, stable paging, an index in the same migration for each new filter or sort, multi-step writes are atomic, concurrent duplicates are handled by the database.
- UI TEXT: every new text exists in each language, placeholders and plural forms match.
- TESTS: each new behavior has a test that would fail on the old code.
Do not report style or personal taste. Do not report a problem that exists only because of a later PR's unfinished work unless it breaks users at this PR.
A finding whose harm depends on a fact you cannot check from the repo, CI or the PR (for example how production is deployed, or whether a file is used outside the repo) is not P0 or P1. First look for the answer in the repo (deploy files, CI config, docs) and write where you looked; "I cannot know" with no search named is not accepted. Report it under "Before production release" as a question, with the fact that would make it P1. A finding proven inside the repo keeps its severity. Such a question does not change your verdict.

Your final message is the report; write no file. One entry per finding, most severe first, with severity (P0 blocker, P1 bug, P2 minor), file:line at NEW, the concrete input and the wrong result, and the fix idea. If none: "none". After the findings, the line "Before production release:" with each question, the fact that would make it P1 and where you looked, or "none". The last line is exactly "VERDICT: PASS" or "VERDICT: FIX".
```

## After the reports

1. Decide each finding at NEW. In a series, a finding a later PR removes is still a finding of this PR; report it with the later PR that removes it.
2. Confirm or dismiss each one, and record why. A finding is a lead until then. Each P0 and P1 gets its own separate checking session: a new read-only session gets the finding and the code at NEW, not your view, and answers confirmed or dismissed with file:line. A P2 needs no separate checking session: write its test first, and if the test cannot fail, the finding is not real.
3. Record every finding with the findings command, which keeps how each one was verified and prints the report: `node ~/.claude/skills/gate/scripts/pr-findings.mjs add --file <notes>/findings-<NEW>.json --severity P0|P1|P2 --where <file:line> --text "<the finding>" --verified session|test|repro|code-only [--session <its own checking session>] [--how "<the failing test and its line, or the repro steps run and their result>"]`. The four values are a separate session, a failing test, repro steps run, and code only. `session` needs `--session`; `test` and `repro` need `--how`; with none of them, use `code-only`. One findings file per head: a review that starts again on a new head starts a new file. A P0 or P1 with no checking session of its own is shown as `code only`, whatever value was typed, and its missing session is listed as a step that did not run. Record every other step that did not run: `node ~/.claude/skills/gate/scripts/pr-findings.mjs skip --file <notes>/findings-<NEW>.json --step "<the step>" --why "<why>"`.
4. Prove each real one with a test that fails at NEW, written as the main session's untracked proof file (Who writes and who runs). The review writes no fix. When the user's own PR gets fixes later, through the loop, each fix and the code around it is re-checked, callers included: a fix can open a new hole, and changed lines alone do not show that. Run the full review again when the fixes changed a large part of a PR.
5. Finish line: a PR passes at 0 confirmed bugs in normal use and 0 that lose data or give wrong access. A P0 or P1 left `code only` is not dismissed: while one is open, the review is not complete and the PR does not pass. Rare display items get fixed or are listed for the user to decide. Report the real count: confirmed, dismissed, gone, code only, and how many happen in normal use.
6. Report with the required list in `ship/SKILL.md`, pre-flight item 5, the `TESTS:` line, and the output of `node ~/.claude/skills/gate/scripts/pr-findings.mjs report --file <notes>/findings-<NEW>.json`: each finding with how it was verified, and every step that did not run, with why.
