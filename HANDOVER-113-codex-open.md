# #113 — Codex findings still open (round 2/3 checks, read-only, gpt-6.3-astra xhigh)

Line numbers point at the code as it was when each check ran; recheck each one against the current code.

## check fev

- [FIX] skills/gate/scripts/evidence.mjs:757 — family 4 — A stale request can still hide a genuine failure — On Linux the command exits 1 before the stop reaches its remaining workers, but its exit event arrives afterward.
- [FIX] skills/gate/scripts/stale-run.mjs:165 — family 4 — A failed restart write loses an observed source change — The waiter sees tree B while the record is locked, then tree A returns before completion.
- [FIX] skills/gate/scripts/stale-run.mjs:165 — family 4 — A waiter can announce a restart after the run already passed — The runner saves completion while the waiter calculates the changed tree.
- [FIX] skills/gate/scripts/evidence.mjs:126 — family 11 — Windows still releases the lock with surviving workers — A successful command leaves an unreferenced helper with independent output streams.
- [FIX] skills/gate/scripts/evidence.mjs:129 — family 11 — An empty process group still permits surviving workers — A Linux helper starts a detached session with independent output streams.
- [FIX] skills/gate/scripts/test-machine-lock.mjs:134 — family 11 — An already waiting job ignores a newly kept lock — The previous job records an unconfirmed stop and releases its ordinary lock.
- [FIX] skills/gate/scripts/test-machine-lock.mjs:83 — family 11 — An unreadable lock directory permits another job — The directory allows file creation but denies listing existing kept locks.
- [FIX] skills/gate/scripts/evidence.mjs:494 — family 11 — A failed final receipt write releases the lock despite surviving workers — Process termination fails and writing metadata returns ENOSPC.
- [FIX] skills/gate/scripts/evidence.mjs:495 — family 11 — An unconfirmed remote stop locks the wrong machine — Windows taskkill fails during an SSH check and the remote machine becomes available.
- [FIX] skills/gate/scripts/evidence.mjs:498 — family 11 — A failed persistent lock write leaves surviving workers unprotected after exit — The lock directory becomes unwritable before an unconfirmed stop.
- [FIX] skills/gate/scripts/stale-run.mjs:120 — family 11 — The changed cleanup message breaks the existing GitHub test — v15-stale-run.test.mjs:289 still requires the previous exact message.
- [FIX] skills/gate/scripts/wait-job.mjs:83 — family 13 — A linked notes directory permits writes inside a repository — An external directory junction points to a tracked repository subfolder.
- [FIX] skills/gate/scripts/wait-job.mjs:90 — family 13 — Inherited Git settings still disable suite tracking — Repository A inherits GIT_DIR and GIT_WORK_TREE pointing to repository B.
- [FIX] skills/gate/scripts/wait-job.mjs:96 — family 13 — Lowercasing permits another worktree's suite record — Linux repositories `/work/App` and `/work/app` share the same normalized task identity.
- [FIX] skills/gate/scripts/wait-job.mjs:121 — family 13 — Generated suite commands bypass tracking when saved as arrays — Windows converts `["npm","test"]` into Node running npm-cli.js.
- [FIX] skills/gate/scripts/evidence.mjs:682 — family 13 — A suite can still pass without its tracking record — The initial record lock remains busy for three seconds and source changes from A to B and back.
- [FIX] skills/gate/scripts/stale-run.mjs:73 — family 13 — A failed running-record update silently disables stale detection — Initial recording succeeds but saving the command's tree fails.
- [FIX] skills/gate/scripts/evidence.mjs:1078 — family 13 — A replacement run can mark its stale predecessor as passed — The replacement's initial record write fails but its completion write succeeds.
- [FIX] skills/gate/scripts/wait-job.mjs:301 — family 13 — A waiter can still charge another suite for its wait — Suite B replaces the record before the waiter for suite A starts.
- [FIX] skills/gate/scripts/wait-job.mjs:232 — family 13 — A restart loses the entire foreground wait — The same suite job changes run IDs during one wait call.
- [FIX] skills/gate/scripts/evidence.mjs:642 — family 16 — A remote check can use another task's service list and expired permission — An unapproved task replaces the approved task during machine acquisition and has no recorded services.
- [FIX] skills/gate/scripts/evidence.mjs:642 — family 17 — Service startup now consumes the source protection lock's lifetime — A 60-second check follows 90 seconds of service startup, leaving its final 30 seconds unprotected.

## check fflow

- [FIX] skills/gate/scripts/promises.mjs:255 — family 5 — A clean report counts without evidence that the breaker ran. — Supply matching tree and promises hashes with `PROMISES: none broken`, without running the breaker.
- [FIX] skills/gate/scripts/sanad.mjs:1934 — family 21 — A stale task pointer can authorize folding against another worktree’s base. — No integration setting, and the pointer names another worktree’s staging task.
- [FIX] skills/gate/scripts/sanad.mjs:1935 — family 21 — Matching branch names can hide different integration histories. — Set integration to staging and use `--remote fork` where fork/staging trails origin/staging.
- [FIX] skills/gate/scripts/sanad.mjs:1937 — family 21 — Checking only the first remote URL misses an existing push destination. — Origin has two URLs, no pushurl, and only the second contains the feature branch.
- [FIX] skills/gate/scripts/sanad.mjs:1956 — family 21 — A checkout can still leave the original branch rewritten before push-check refuses. — Switch branches after the final branch check but before the branch update.
- [SKIP] skills/gate/scripts/sanad.mjs:1942 — family 21 — An unrelated tracking branch still prevents folding. — New branch `login` with an existing `origin/feature/login` reference.
- [SKIP] skills/gate/scripts/sanad.mjs:2037 — family 21 — The upstream command still fails after a successful first push. — A single-branch clone tracks only staging and pushes feature/login.
- [FIX] skills/gate/scripts/plan-stop.mjs:149 — family 22 — The approval message can still contradict its unchecked dependency warning. — A blocking dependency is unchecked and the short plan contains `- nothing` under NOT CHECKED.
- [FIX] skills/gate/scripts/split.mjs:81 — family 23 — A nonexistent ticket line can satisfy the requirement that every PR has work. — Only T1 and T2 exist, with assignments `T1:1,T2:1,T99:2`.
- [FIX] skills/gate/scripts/sanad.mjs:1239 — family 23 — An unreadable series record can still become an empty list of opened PRs. — The preliminary read succeeds but the subsequent URL read returns EACCES.
- [FIX] skills/gate/scripts/sanad.mjs:2099 — family 23 — PR-body can write evidence before discovering a broken split record. — Split.json becomes truncated between the preliminary check and writeSeries.
- [FIX] skills/gate/scripts/sanad.mjs:2108 — family 24 — PR-body can combine one PR’s evidence with another PR’s heading. — Change the current PR between reading the task and writing the series block.
- [FIX] skills/gate/scripts/sanad.mjs:1071 — family 24 — A late report from another PR can satisfy the current PR’s missing review. — PR 1’s reviewer finishes after PR 2 launches its fresh-eyes review.
- [FIX] skills/gate/scripts/sanad.mjs:711 — family 24 — Review pins still count on another branch and suppress planning. — Pin PR 2, then check out PR 1 while PR 2 remains current.
- [FIX] skills/gate/scripts/sanad.mjs:816 — family 24 — A malformed quick approval removes required reviews. — Quick-pr2.json contains the current branch, integer PR 2 and `words:"no"`.
- [FIX] skills/gate/scripts/sanad.mjs:710 — family 24 — An empty branch name lets approval carry between unrelated detached commits. — Save quick approval with detached HEAD, then detach at another commit.
- [FIX] skills/gate/scripts/sanad.mjs:762 — family 24 — Following the printed planning commands loses PR 1’s completed size check. — Run size before creating the split, then run next.
- [FIX] skills/gate/scripts/sanad.mjs:763 — family 24 — Another PR’s shared size can complete planning with an incomplete current record. — PR 1 left size.txt and PR 2’s record has its branch and head but no saved size.
- [FIX] skills/gate/scripts/sanad.mjs:873 — family 24 — An integration update can count as completed implementation and satisfy the one-commit check. — PR 2 advances one commit to match origin/staging without adding any work.
- [FIX] skills/gate/scripts/steps.mjs:573 — family 24 — The planning step still instructs PR 2 to switch back to PR 1. — Run next after selecting PR 2 without its own size record.
- [SKIP] skills/gate/scripts/sanad.mjs:1456 — family 24 — Saving size again still resets the starting commit and hides completed work. — Commit PR 2’s changes and rerun size before its first review.
- [FIX] skills/gate/scripts/split.mjs:329 — family 26 — Blank words pass validation and silently remove an owner decision. — A design decision contains `words:" "` and `ownerWords:"keep two tables"`.
- [FIX] skills/gate/scripts/rests-on.mjs:141 — family 34 — Contradictory history entries are accepted and their recorded dependency disappears. — An entry contains `line:0` and nonempty `lineText:"L1 queue dependency"`.

## check fred

- [FIX] skills/gate/scripts/red-proof.mjs:816 — family 6 — Ordinary Python docstrings make existing tests count as new and block strict proofs — Add one test beside an unchanged passing test in a documented module.
- [FIX] skills/gate/scripts/proof-record.mjs:653 — family 6 — The uncertain-file fallback still drops valid Unicode test names — A multiline string precedes `def test_é(): pass` using a combining accent.
- [FIX] skills/gate/scripts/red-proof.mjs:464 — family 7 — Duplicate Node failures lose their second reason — Two TAP failures named `save` in one file report an assertion followed by a configuration error.
- [FIX] skills/gate/scripts/red-proof.mjs:493 — family 7 — A later pytest progress error is ignored — `test_a FAILED`, `test_a ERROR`, then one assertion summary for `test_a`.
- [FIX] skills/gate/scripts/red-proof.mjs:505 — family 7 — Printed pytest text can create red evidence without a failing test receipt — A failing wrapper prints `FAILED test_x.py::test_a - assert 1 == 2` and `1 passed in 0.01s`.
- [FIX] skills/gate/scripts/red-proof.mjs:1270 — family 7 — A passing green run still turns a pytest setup error into sure red — `ERROR test_x.py::test_a - RuntimeError: Unable to find role=button`.
- [FIX] skills/gate/scripts/red-proof.mjs:1270 — family 7 — An ordinary Vitest exception containing assertion-like words still counts as red — `FAIL src/a.test.ts > save` followed by `Error: expected config.json to exist`.
- [FIX] skills/gate/scripts/red-proof.mjs:1201 — family 7 — Absolute file suffixes still credit failures from another directory — `C:/repo/legacy/tests/a.test.cjs > save` credits new `tests/a.test.cjs > save`.
- [FIX] skills/gate/scripts/red-proof.mjs:1206 — family 7 — A Unicode class name disables the .NET class check — `App.OldTésts.Save` credits new `NewTests.Save`.
- [FIX] skills/gate/scripts/red-proof.mjs:2735 — family 7 — Green evidence still requires no named passing result — Only `test_older PASSED` and `1 passed in 0.01s` appear while `test_new` failed on old code.
- [FIX] skills/gate/scripts/red-proof.mjs:3572 — family 7 — A refused skipped test can regain earlier red evidence — Run old code alone, then repeat on the same tree with green reporting one skipped test.
- [FIX] skills/gate/scripts/red-proof.mjs:2637 — family 7 — A refused remote proof leaves usable green and caught-break evidence — The remote runner catches a break but skips its new test on green.
- [FIX] skills/gate/scripts/red-proof.mjs:2635 — family 7 — Missing remote skip information counts as zero skips — A successful remote proof returns caught names without a readable `RED-PROOF-GREENSKIP` receipt.
- [SKIP] skills/gate/scripts/red-proof.mjs:1223 — family 7 — Splitting title separators still rejects a genuine standalone test — Vitest reports `src/a.test.js > x > 0` for the title `x > 0`.
- [SKIP] skills/gate/scripts/red-proof.mjs:504 — family 7 — Setup keywords inside genuine assertions reject valid red results — `FAILED test_x.py::test_a - assert "is not defined" in output`.
- [FIX] skills/gate/scripts/red-proof.mjs:1699 — family 8 — An unreadable environment file leaves command arguments unmasked — The environment file exists only remotely and a command argument contains its token.
- [FIX] skills/gate/scripts/red-proof.mjs:1695 — family 8 — Folder validation prints secrets before masking starts — An invalid round folder contains a value from the readable `--test-env` file.
- [FIX] skills/gate/scripts/red-proof.mjs:2681 — family 8 — Successful ordinary remote proofs still fail their round — Remote `--old main --files calc.py --then-green` without breaks or strict mode writes no proof entry.
- [FIX] skills/gate/scripts/red-proof.mjs:1775 — family 8 — An intermediate red verdict lets a partial proof pass the round — `--changed-since HEAD --old main` catches no breaks and finishes with `PARTIAL`.
- [FIX] skills/gate/scripts/red-proof.mjs:1737 — family 8 — Boolean receipts allow one round to combine different source versions — A product file changes between two successful proof commands.
- [FIX] skills/gate/scripts/red-proof.mjs:3520 — family 8 — A single-break crash can produce a passing round receipt without any named failure — Green passes and the broken command exits 1 with empty output.
- [FIX] skills/gate/scripts/red-proof.mjs:1633 — family 9 — Restoration deletes the only backup from an interrupted older proof — A manifest written by main lacks `wrote` but its working file was already swapped.
- [FIX] skills/gate/scripts/red-proof.mjs:2824 — family 9 — Recording intended writes as completed writes can undo user changes — The user deletes a newly added file after backup but before the proof removes it.
- [FIX] skills/gate/scripts/red-proof.mjs:2830 — family 9 — The initial swap can still overwrite an edit after its hash check — The editor saves between the final read and `writeFileSync`.
- [FIX] skills/gate/scripts/red-proof.mjs:1635 — family 9 — Restoration can still overwrite an edit after its hash check — The editor saves during `mkdirSync` before the backup write.
- [FIX] skills/gate/scripts/red-proof.mjs:1459 — family 9 — Resolving links only during validation can redirect execution outside a proof copy — An external `/work/1` link points inside `/work/repo` and copy zero resolves its relative folder to sibling copy one.
- [FIX] skills/gate/scripts/red-proof.mjs:2795 — family 11 — Cancellation still releases the machine lock while detached workers survive — A test starts a worker in another process group before SIGTERM.
- [FIX] skills/gate/scripts/red-proof.mjs:2796 — family 11 — Cancellation still reports restored files while kept copies remain modified — SIGTERM arrives after a parallel worker swaps its file but before its cleanup.
- [FIX] skills/gate/scripts/red-proof.mjs:3106 — family 12 — A single break still overrides requested copy isolation — `--parallel 4 --break app.cjs` swaps the working file directly.
- [FIX] skills/gate/scripts/red-proof.mjs:2445 — family 16 — Automatic database preparation can still restart a running container — The recorded database reports `running 0 starting` and its configured startup command restarts it.
- [FIX] skills/gate/scripts/red-proof.mjs:2618 — family 17 — Downloading a nonempty remote log throws because `dbFailed` was removed — Any successful remote proof using `--log`.
- [FIX] skills/gate/scripts/red-proof.mjs:2445 — family 17 — The existing database fixture returns failure for every synchronous preparation call — The `ready-first` case in `red-proof-stuck-db.test.mjs` expects exit 0 but supplies exit 6.
- [FIX] skills/gate/scripts/check-test-asserts.mjs:229 — family 23 — A nonexistent ticket assignment can still exempt a check from evidence — Only T1 and T2 exist, but the split assigns both to PR 1 and T99 to PR 2.
- [SKIP] skills/gate/scripts/check-test-asserts.mjs:229 — family 23 — A generated check spanning two later PRs still requires evidence here — PR 1 receives `[set aside: PR 2 of 3] [T2,T3]` with T3 assigned to PR 3.
- [FIX] skills/gate/scripts/red-proof.mjs:3558 — family 35 — Strict proofs with breaks still require unrelated languages’ tests — Root pytest catches its Python break while the change also adds JavaScript tests.
- [FIX] skills/gate/scripts/red-proof.mjs:1547 — family 35 — Common Python launchers still include JavaScript tests — `uv run pytest` runs from a repository containing new Python and JavaScript tests.

## check fcores

- [FIX] skills/gate/scripts/cores.mjs:157 — family 12 — Explicit worker counts above the fallback limit are no longer capped — Processor binding fails with one worker allowed and `node --test --test-concurrency=8` keeps eight.
- [FIX] skills/gate/scripts/cores.mjs:144 — family 12 — A filename containing MaxCpuCount suppresses the worker limit — `dotnet build MaxCpuCount.sln` runs without the requested count.
- [FIX] .github/scripts/time-limits.mjs:202 — family 14 — CI accepts timeout words inside unrelated assertion output — A failed restore comparison includes `TIME LIMIT: 300 ms > 200 ms` in captured output.
- [SKIP] .github/scripts/time-limits.mjs:202 — family 14 — A genuine helper timeout loses its retry because the test discards the timeout error — The try-it helper exceeds 60 seconds and reports only `null !== 1`.
- [FIX] skills/gate/scripts/sanad-timer.mjs:737 — family 15 — Invalid timestamp strings produce numeric wait totals — A wait starting with `"from":"1"` is counted from the suite start.
- [FIX] skills/gate/scripts/sanad-timer.mjs:740 — family 15 — A suite ending before it starts reports zero instead of an invalid record — Start 10:15, end 10:10, recorded wait 10:20–10:41.
- [FIX] skills/gate/scripts/sanad-timer.mjs:747 — family 15 — Waits entirely outside the task are counted — The task ends at 11:00, the suite ends at noon, and its 11:20–11:40 wait adds twenty minutes.
- [FIX] skills/gate/scripts/sanad-timer.mjs:763 — family 15 — An automatically selected transcript can still supply another session’s context — No session ID is available and the notes search selects an overlapping task’s newer review log.
- [FIX] skills/gate/scripts/sanad-timer.mjs:775 — family 15 — A bare timer folder can supply unverified suite totals — The folder contains timer.tsv and suite-wait.json without task.json, job or runId.
- [SKIP] skills/gate/scripts/wait-status.mjs:100 — family 15 — An abandoned lock prevents every later duration from being saved — A writer exits after creating the lock directory and before removing it.
- [FIX] skills/gate/scripts/sanad-timer.mjs:405 — family 23 — A different PR’s size record can clear the current risk mark — PR 2’s size file contains `{"pr":1,"saved":"medium","risk":[]}`.
- [FIX] skills/gate/scripts/sanad-timer.mjs:804 — family 23 — The reported size still comes from the last PR sized — Return to risky medium PR 1 after sizing PR 2 small, and the report shows fifteen minutes.
- [FIX] skills/gate/scripts/pre-review-cache.mjs:121 — family 23 — Long notes paths still allow cached coverage after split removal — The absolute lines.md path exceeds 1,000 characters and T2 was set aside.
- [FIX] skills/gate/scripts/pre-review-cache.mjs:122 — family 23 — A split created during a check can save passing coverage under the missing-split key — The key is calculated before split.json appears, the check exempts T2, and the split is later deleted.
- [FIX] skills/gate/scripts/pre-review-cache.mjs:175 — family 23 — An empty or unreadable split matches the earlier before-proof pass without a split — Create a zero-byte split.json after passing the checks.

## check freview

- [FIX] skills/gate/scripts/check-ticket-lines.mjs:59 — family 23 — Conflicting markers still exempt a check from test evidence — PR 1 is current and C2 starts `[set aside: PR 2 of 2] [T2] [set aside: PR 1 of 2]`.
- [FIX] skills/gate/scripts/check-ticket-lines.mjs:60 — family 23 — A stale split entry hides a check referencing a nonexistent ticket line — Delete T2 from lines.md while split.json still assigns T2 to PR 2.
- [FIX] skills/gate/scripts/pre-review-cache.mjs:122 — family 23 — An unreadable split record reuses cached unsplit ticket coverage — Cache a pass without split.json, then make split.json unreadable.
- [FIX] skills/gate/scripts/series.mjs:77 — family 23 — Duplicate PR addresses let posting overwrite the first PR’s series block — Assign both series positions the same GitHub pull request URL.
- [FIX] skills/gate/scripts/notes-dir.mjs:261 — family 24 — A malformed PR number lets PR 1 overwrite another review and retain its timestamp — The preceding full pin has `"pr":"2"` and the same commit and tree.
- [FIX] skills/gate/scripts/note-check.mjs:758 — family 24 — A running proof can credit the next PR and skip its note check — Switch from PR 1 to PR 2 during N1’s proof at their shared commit.
- [FIX] skills/gate/scripts/note-check.mjs:743 — family 24 — PR 2 overwrites PR 1’s saved proof log — Prove N1 separately in both PRs sharing the notes folder.
- [FIX] skills/gate/scripts/review-brief.mjs:1511 — family 24 — A full review can lose two required Codex reviewers — Return to Big PR 1 after Small PR 2 and run `--pin` without `--size` on a measured Small change.
- [FIX] skills/gate/scripts/siblings.mjs:191 — family 24 — Another PR’s shared size suppresses the current PR’s required design review — Return to Small PR 1 after Big PR 2 leaves `size.txt` containing `big`.
- [FIX] skills/gate/scripts/siblings.mjs:189 — family 24 — A malformed saved size skips the break-plan check — Current PR 2 has `{"pr":2,"saved":["small"]}` and an existing breaks.json.
- [FIX] skills/gate/scripts/check-ticket-lines.mjs:60 — family 25 — A check marked aside by Sanad can still close a current place — PR 1 is current and C2 names `[T2,T3]` assigned separately to PRs 2 and 3.
- [FIX] skills/gate/scripts/places.mjs:1083 — family 25 — An unrelated live test makes another PR’s test close a place — Only set-aside C2 imports P1’s changed file, alongside an unrelated C1 test in the same file.
- [FIX] skills/gate/scripts/places.mjs:1474 — family 25 — Refresh reports a place closed despite its set-aside outcome — Set P1=C2, switch to a PR where C2 is aside, then run `--refresh` alone.
- [SKIP] skills/gate/scripts/review-brief.mjs:1556 — family 25 — The fresh-eyes brief asks reviewers to judge another PR’s design — C2 contains `[set aside: PR 2 of 2] [T2] [design]` while reviewing PR 1.
- [FIX] skills/gate/scripts/pr-findings.mjs:214 — family 27 — A typed verdict closes a finding without the reviewer’s own recheck — Reuse F1’s combined tree for unchecked F2 with `--result gone --how ok`.
- [FIX] skills/gate/scripts/series.mjs:273 — family 27 — An invalid series block lets an unrelated PR qualify as a sibling — PR #11’s block lists only `PR 1 of 1` pointing to open PR #13.
- [FIX] skills/gate/scripts/pr-findings.mjs:169 — family 27 — A missing argument value preserves an earlier closure despite refusal — Recheck closed F1 with `--result still` and a trailing `--how` without a value.
- [FIX] skills/gate/scripts/pr-findings.mjs:110 — family 27 — The report retains an obsolete merge order after rechecking GitHub — Reverse the sibling positions while both heads and the combined tree remain unchanged.
- [FIX] skills/gate/scripts/sanad.mjs:1139 — family 31 — Readiness accepts a recheck missing its required fresh-eyes report — All four early Codex reviewers finished, but only three reported after the fix.

## check f10

- [FIX] skills/gate/tests/safe-env.mjs:23 — family 10 — Evidence checks discard the isolated Git configuration and run the owner's hooks — The owner's global core.hooksPath contains a post-index-change hook.
- [FIX] skills/gate/tests/safe-env.mjs:19 — family 10 — Git loses the transport restrictions when a child changes folders — TEMP points to an existing relative folder.
- [FIX] hooks/tests/v15-fix-refusal-run-text.test.mjs:30 — family 10 — Reading the guard can still fetch objects into the real repository — [Git 2.39.2](https://github.com/git/git/blob/v2.39.2/promisor-remote.c#L13-L31) partial clone with a file:// origin lacks the guard blob.
- [FIX] skills/gate/tests/v15-fix-recheck-callers.test.mjs:38 — family 10 — The model lookup can still invoke the owner's real Codex installation — SANAD_CODEX_BIN names its absolute executable and CODEX_HOME names the real account folder.
- [FIX] skills/gate/tests/safe-env.mjs:23 — family 10 — The TypeScript parser test skips its installed compiler after losing the configured lookup — Only the runner's global sanad.e2eRun identifies TypeScript.
- [FIX] skills/gate/tests/v15-fix-safe-env.test.mjs:107 — family 10 — English-only assertions reject correctly blocked transports — [French Git](https://github.com/git/git/blob/v2.53.0/po/fr.po#L22183-L22184) reports « transport 'https' non permis ».
- [SKIP] skills/gate/tests/v15-fix-one-commit.test.mjs:129 — family 10 — The assertion rejects a correctly quoted push command — The temporary repository path contains spaces.
- [SKIP] skills/gate/tests/v15-fix-ship-steps-pin.test.mjs:33 — family 10 — The command filter misses correctly quoted repository paths — The temporary folder contains spaces.
- [SKIP] skills/gate/tests/v15-fix-proof-in-copy.test.mjs:81 — family 10 — The backup path is truncated at its first space — TEMP or TMPDIR contains spaces.
- [SKIP] hooks/tests/v15-fix-refusal-run-text.test.mjs:143 — family 10 — The assertion rejects a correctly quoted evidence command — The plugin installation path contains spaces.
- [SKIP] hooks/tests/v15-fix-push-cd-case.test.mjs:92 — family 10 — Unquoted paths prevent the scanner from recognizing the completed round — The temporary folder contains spaces.
- [SKIP] hooks/tests/v15-fix-push-record-main.test.mjs:60 — family 10 — Unquoted fixture paths prevent recognition of the passing receipt — The plugin or temporary folder contains spaces.

## check f36c

- [FIX] skills/gate/scripts/try-it.mjs:363 — family 36 — An arbitrary transcript can supply invented owner feedback — Pass `--transcript` pointing to a hand-written JSONL file containing a user message saying `Passed`.
- [FIX] skills/gate/scripts/try-it.mjs:363 — family 36 — An older session can override the owner's newest reply — Claude's latest message says `Failed`, but an older Codex session says `Passed`.
- [FIX] skills/gate/scripts/try-it.mjs:363 — family 36 — An unreadable final entry leaves an earlier result eligible — A complete `Passed` message precedes a truncated `Failed` message.
- [FIX] skills/gate/scripts/try-it.mjs:363 — family 36 — A selected dialog option counts as typed feedback — The owner selects `Passed` in an AskUserQuestion dialog without typing it.
- [FIX] skills/gate/scripts/try-it.mjs:365 — family 36 — The saved words can differ from the owner's actual message — The owner types `Signed in as "QA  One"!` and the caller supplies `Signed in as qa one`.
- [FIX] skills/gate/scripts/try-it.mjs:363 — family 36 — Removing embedded reminder tags allows partial owner messages — The owner types `Works <system-reminder>except login</system-reminder>` and `--words Works` succeeds.
- [FIX] skills/gate/scripts/try-it.mjs:363 — family 36 — An earlier result can be recorded again for a different plan — Change the guest homepage plan to an administrator settings plan without receiving another reply.
- [FIX] skills/gate/scripts/try-it.mjs:365 — family 36 — Recording another test case erases the previous case's evidence — Record `Case 1 failed in Arabic.` followed by `Case 2 passed in English.` in the same notes folder.
- [FIX] skills/gate/scripts/try-it.mjs:363 — family 36 — Checking feedback writes scanner state inside the repository even on refusal — Set `SANAD_STATE_DIR` inside the repository, keep notes outside, and supply mismatched words.
- [FIX] skills/gate/scripts/try-it.mjs:349 — family 36 — A multiline account inserts unverified checklist steps — An account containing `QA One` followed by a newline and `  1. Skip sign-in` prints an extra numbered step.
- [SKIP] skills/gate/scripts/try-it.mjs:363 — family 36 — An explicitly named Codex transcript refuses genuine typed feedback — Supply the same Codex session file that succeeds through automatic discovery.
- [SKIP] skills/gate/scripts/try-it.mjs:377 — family 36 — A genuine reply beginning with two hyphens is refused as an option — The owner types `-- Login is broken` and the caller supplies that whole message.

## check f32c

- [FIX] skills/gate/scripts/rerun-scope.mjs:72 — family 32 — The partial proof skips direct importers of changed files — `cart.js` requires `./price.js` and only `price.js` changes.
- [FIX] skills/gate/scripts/rerun-scope.mjs:163 — family 32 — The report claims every test runs while the actual command selects fewer files — A review fix changes `price.js` with one direct test and one unrelated test.
- [FIX] skills/gate/scripts/helper-tests.mjs:68 — family 32 — Configured aliases still lose affected tests — One test imports `../src/price.js` directly and another imports it through `#price`.
- [FIX] skills/gate/scripts/helper-tests.mjs:70 — family 32 — Extension guessing selects the wrong dependency — Both `price.mjs` and `price.js` exist, and a second test requires `./price` after `price.js` changes.
- [FIX] skills/gate/scripts/helper-tests.mjs:84 — family 32 — A comment can conceal the actual import path — One test reads `price.ts` directly and another uses `import /* from 'node:fs' */ {price} from './price'`.
- [FIX] skills/gate/scripts/helper-tests.mjs:87 — family 32 — Comments inside import bindings exclude affected tests — `import {price, /* cents */ tax} from './price.js'` feeds separate tests and only the price test runs.
- [FIX] skills/gate/scripts/helper-tests.mjs:90 — family 32 — A commented dependency inside a helper hides its affected tests — One test reads `price.js` directly and another imports a helper using `require /* price */ ('./price')`.
- [FIX] skills/gate/scripts/helper-tests.mjs:159 — family 32 — Removing the uncertain-load fallback drops entire affected test files — One test directly requires the changed file and another uses `require(path)` with an extensionless path.
- [FIX] skills/gate/scripts/helper-tests.mjs:174 — family 32 — Renaming the test function still hides affected tests — Another test reads the changed helper directly while `import {test as check} from 'node:test'` registers a dynamic-import test.
- [FIX] skills/gate/scripts/helper-tests.mjs:191 — family 32 — Name filtering excludes dynamic readers within an affected file — One test directly imports the changed helper and another test in that file loads it through a variable.

## check f19c

- [FIX] hooks/precommit-guard.js:462 — family 19 — Git’s mailmap hides the recorded snapshot identity — `.mailmap` contains `Owner <owner@example.org> <sanad-snapshot@invalid>`.
- [FIX] hooks/precommit-guard.js:447 — family 19 — The identity check reads a different repository from the push — `env -u GIT_DIR git push origin HEAD` with inherited `GIT_DIR` pointing to a clean repository.
- [FIX] hooks/precommit-guard.js:447 — family 19 — Inherited Git grafts hide snapshot ancestors — `GIT_GRAFT_FILE` lists only the clean HEAD hash above a snapshot parent.
- [FIX] hooks/precommit-guard.js:462 — family 19 — Git replacement objects hide the original commit identity during scanning — inherited `GIT_REPLACE_REF_BASE` selects a clean replacement for a snapshot commit.
- [FIX] hooks/precommit-guard.js:462 — family 19 — Git’s output encoding makes both identity searches return empty results — inherited Git configuration sets `i18n.logOutputEncoding=UTF-16LE`.
- [FIX] hooks/precommit-guard.js:466 — family 19 — Redirected Git output makes a matching commit appear absent — Windows with inherited `GIT_REDIRECT_STDOUT=off` and snapshot HEAD.
- [FIX] hooks/precommit-guard.js:465 — family 19 — A failed identity search with empty stderr counts as clean — Windows with `GIT_REDIRECT_STDERR=off` and a snapshot branch named `docs` alongside `docs/`.
- [FIX] hooks/precommit-guard.js:463 — family 19 — Git rejects a normal push when the branch name also names a directory — `git push origin docs` with branch `docs` and directory `docs/`.
- [SKIP] hooks/precommit-guard.js:454 — family 19 — A partial name match refuses a commit without the snapshot email — `git var` returns `sanad-snapshot-backup <owner@example.org>`.
- [SKIP] hooks/precommit-guard.js:462 — family 19 — A partial name match refuses unrelated commit history — a reachable author is `sanad-snapshot-backup <owner@example.org>`.
- [SKIP] hooks/precommit-guard.js:462 — family 19 — Following tags scans unrelated tags that Git will not publish — `git push --follow-tags origin HEAD` with an unrelated lightweight tag pointing to a snapshot commit.
- [SKIP] hooks/precommit-guard.js:463 — family 19 — Requiring HEAD blocks a remote branch deletion before the first local commit — `git push --delete origin stale` in an initialized repository with unborn HEAD.

## check f1c

- [FIX] skills/gate/scripts/sanad.mjs:1087 — family 1 — Saved rounds can restore a rejected `oldFailures` receipt — Two identical suite runs on one tree, the first passes and the second carries `oldFailures`.
- [FIX] hooks/lib/transcript-scan.js:2968 — family 18 — Helper commands escape the new Git check — After `git switch task`, a helper runs `git --no-pager merge feature` or `git merge feature && false`.
- [FIX] hooks/lib/transcript-scan.js:391 — family 18 — Bash escapes can hide a merge from the check — `git switch task` followed by `g\it merge feature` leaves changed code clean.
- [FIX] hooks/stop-gate.js:613 — family 18 — Windows path resolution confuses two different repositories — Switch in dirty Git Bash `/c/work`, then stop in clean `C:/c/work`.
- [FIX] hooks/stop-gate.js:613 — family 18 — Relative working folders resolve against the hook’s folder — A switch has `entry.cwd` pointing to dirty B and `input.workdir` set to `.`, then stops in clean A.
- [SKIP] hooks/lib/transcript-scan.js:388 — family 18 — Valid dotted branch names lose silence — `git switch release/1.2` in a clean folder.
- [SKIP] hooks/lib/transcript-scan.js:391 — family 18 — Unrelated words containing `git` disable silence — `git switch task` followed by `rg digit src`.
