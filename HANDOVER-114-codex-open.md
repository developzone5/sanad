# #114 — Codex findings still open (read-only, gpt-6.3-astra xhigh)

Line numbers point at the code as it was when each check ran; recheck each one against the current code.

## check s114

- [FIX] skills/gate/scripts/review-services.mjs:114 — family 40 — Local Docker calls can reach the second PC without checking permission — `DOCKER_HOST=ssh://pc2` remains set after permission is revoked.
- [FIX] skills/gate/scripts/review-services.mjs:127 — family 50 — Shell output can become unrelated deletion targets despite the label filter — SSH prints another container’s full 64-character ID before every listing.
- [FIX] skills/gate/scripts/review-services.mjs:164 — family 50 — Failed discovery erases cleanup evidence and falsely reports successful removal — Permission is revoked immediately after Compose starts successfully.
- [FIX] skills/gate/scripts/review-services.mjs:165 — family 50 — Concurrent starts can overwrite another run’s cleanup record — Down removes the empty initial record before a second up with the same ID.
- [FIX] skills/gate/scripts/review-services.mjs:201 — family 50 — An incomplete record silently directs cleanup to the local machine — A version-two record contains matching IDs and project but lacks `place`.
- [FIX] skills/gate/scripts/review-services.mjs:206 — family 50 — Container removal also deletes unrecorded anonymous volumes without checking their labels — A database image creates an anonymous data volume.
- [FIX] skills/gate/scripts/review-services.mjs:209 — family 50 — Cleanup can delete a replacement volume carrying another project’s label — The volume is recreated between listing and removal.
- [FIX] skills/gate/scripts/review-services.mjs:209 — family 50 — Cleanup can remove resources on a machine where ownership was never checked — Permission checks return pc2 during listing and pc3 during removal.
- [FIX] skills/gate/scripts/review-services.mjs:211 — family 50 — Partial deletion retains successfully removed IDs for another attempt — Docker removes the first volume but fails on the second.
- [FIX] skills/gate/scripts/review-services.mjs:218 — family 50 — Changing the configured machine loses the original cleanup record — Up runs on pc2 and down finds nothing on pc3.
- [FIX] skills/gate/scripts/review-services.mjs:94 — family 51 — The parser ignores later Compose documents that add host mounts — A second YAML document after `---` adds a writable bind mount to Redis.
- [FIX] skills/gate/scripts/review-services.mjs:92 — family 51 — Image selection trusts an unresolved default instead of the actual image — `${CACHE_IMAGE:-bitnami/redis:7}` resolves to `mongo-express:1`.
- [FIX] skills/gate/scripts/review-services.mjs:29 — family 51 — The host restrictions permit writable access to host devices — A picked database declares `devices: ["/dev/test:/dev/test"]`.
- [FIX] skills/gate/scripts/review-services.mjs:162 — family 51 — Compose can interpret a selected service name as an option — The only selected service is named `--quiet-pull`, leaving no service argument.
- [FIX] skills/gate/scripts/review-services.mjs:169 — family 51 — Repeated Docker output can falsely prove a missing service is running — Cache is absent and SSH prints the database container ID before each listing.
- [FIX] skills/gate/scripts/review-services.mjs:94 — family 51 — A project-owned Docker volume prevents every selected service from starting — PostgreSQL uses `pgdata:/data` with `pgdata: {}` and Redis has no mounts.
- [SKIP] skills/gate/scripts/review-services.mjs:73 — family 51 — Valid YAML lists at their parent key’s indentation cause refusal — An environment list places `- A=B` directly beneath `environment:` at equal indentation.
- [FIX] skills/gate/scripts/review-services.mjs:247 — family 52 — The default command can start services from a different commit — The saved review plan names commit A, HEAD moves to B, and `--at` is omitted.
- [FIX] skills/gate/scripts/review-services.mjs:150 — family 52 — Inherited Git settings can redirect Compose reads outside the reviewed worktree — `GIT_DIR` points to another checkout containing the same Compose filename.
- [FIX] skills/gate/scripts/review-services.mjs:118 — family 52 — Remote Compose resolves additional files from the login folder — A selected database declares `label_file: ./compose.labels` and the remote folder contains another copy.
- [FIX] skills/gate/scripts/review-place.mjs:64 — family 52 — Concurrent calls can run both commands in the second worktree — Two `runAtPlace` calls overlap while awaiting their runners.
- [FIX] skills/gate/tests/v16-fix-review-folder.test.mjs:76 — family 52 — The new test can write or remove real machine lock files — An inherited `SANAD_STATE_DIR` points to the owner’s state folder.
- [FIX] skills/gate/tests/v16-fix-remote-check.test.mjs:1 — family 40 — All four new test files fail the required test registration check — `parts.mjs matrix` reports each file as “in no part” and exits 1.

## check f114find

- [FIX] skills/gate/scripts/pr-findings.mjs:77 — family 46 — A nonexistent commit can receive MERGE — Plan with forty zeroes as the commit, then finish both reviewers and tests.
- [FIX] skills/gate/scripts/pr-findings.mjs:128 — family 46 — A malformed findings record counts as a clean review — The plan’s findings file contains `{}`.
- [FIX] skills/gate/scripts/pr-findings.mjs:317 — family 46 — The standalone verdict returns MERGE without checking planned stages — Open a clean plan and run verdict before any reviewer starts.
- [FIX] skills/gate/scripts/review-reply.mjs:85 — family 46 — An earlier reviewer can finish a replacement commit’s stage — Start Claude on A, replan B, start Claude again, then receive A’s completion.
- [FIX] skills/gate/scripts/review-reply.mjs:141 — family 46 — Whitespace differences let one reviewer count twice — Complete medium-review stages named `claude` and `claude `.
- [FIX] skills/gate/scripts/review-reply.mjs:144 — family 46 — A partial test run satisfies a whole-suite plan — Finish unit tests and record integration tests as skipped because the database failed.
- [FIX] skills/gate/scripts/review-reply.mjs:144 — family 46 — Successful CI removes the requirement for relevant tests that CI skipped — A changed MySQL test is disabled in CI and never runs locally.
- [FIX] skills/gate/scripts/review-reply.mjs:147 — family 46 — MERGE ignores the required proof stage for a real finding — Record a confirmed P2, finish reviewers and ordinary tests, but run no proof stage.
- [FIX] skills/gate/scripts/review-reply.mjs:220 — family 46 — Reading findings before stages can publish MERGE while losing a new blocker — A reviewer records P0 and finishes between those two reads.
- [FIX] skills/gate/scripts/review-reply.mjs:221 — family 46 — Another review’s empty findings can hide current blockers — Two notes folders review the same commit, and reply combines the first folder’s stages with the second folder’s empty findings.
- [FIX] skills/gate/scripts/pr-findings.mjs:122 — family 47 — A lowercase saved severity escapes blocker counting despite its reviewer’s P1 — The saved finding has severity `p1` and reviewer severity `P1`.
- [FIX] skills/gate/scripts/pr-findings.mjs:239 — family 47 — Omitting the strongest reviewer still lowers a finding — Claude reports P1 and Codex reports P2, but add receives only `--by codex:P2 --severity P2`.
- [FIX] skills/gate/scripts/pr-findings.mjs:204 — family 48 — Saved dismissals count without a finished check in the current record — Replan the same commit after dismissal, finish reviewers and tests, and omit the check stage.
- [FIX] skills/gate/scripts/pr-findings.mjs:294 — family 48 — Concurrent dismissals overwrite the first checking evidence — Two finished check sessions dismiss F1 before either saves.
- [FIX] skills/gate/scripts/pr-findings.mjs:300 — family 48 — One checking session can dismiss multiple independent blockers — Finish one check stage and use its name to dismiss both F1 and F2.
- [FIX] skills/gate/scripts/pr-findings.mjs:310 — family 48 — Saving a dismissal can erase another reviewer’s newly recorded blocker — Add P0 while dismissal reads Git, then let dismissal save its older findings.
- [FIX] skills/gate/scripts/pr-findings.mjs:203 — family 49 — An unrelated merge-order line clears a blocker — Saved closure names PR #13, while its order names only PR #11 and PR #15.
- [FIX] skills/gate/scripts/pr-findings.mjs:170 — family 49 — The full report still declares a blocker closed without its merge order — A saved P1 has `closedBy.pr` 13 and an empty order.
- [FIX] skills/gate/scripts/pr-findings.mjs:203 — family 49 — An abandoned sibling still clears a blocker — Close F1 through PR #13, abandon #13, then request the verdict.
- [FIX] skills/gate/scripts/pr-findings.mjs:203 — family 49 — A PR can satisfy its own sibling requirement — PR #11 lists itself as its sibling and records a merge order naming #11 twice.
- [FIX] skills/gate/scripts/pr-findings.mjs:203 — family 49 — A recheck of another commit can clear the reviewed commit’s blocker — Review A, advance the PR to B, then record B’s combined-tree recheck against A’s findings.
- [FIX] skills/gate/scripts/review-reply.mjs:121 — family 53 — Common extensionless filenames remain visible in bot replies — A blocker says `Check CODEOWNERS before release` or `The LICENSE file is missing`.
- [FIX] skills/gate/scripts/review-reply.mjs:121 — family 53 — Non-ASCII digits remain visible in blocker text and stage names — A finding says `Fails at line ٤٢`.
- [FIX] skills/gate/scripts/review-reply.mjs:171 — family 53 — Unchecked merge-order text can expose paths and exceed five reply lines — A saved order contains `MERGE ORDER: x\ninternal/path.js:3\nthird line`.

## check f114level

- [FIX] skills/gate/scripts/review-level.mjs:134 — family 43 — A binary file can receive small review — A one-line file contains 8,000 printable bytes followed by a NUL byte.
- [FIX] skills/gate/scripts/review-level.mjs:176 — family 43 — The level ignores size-check’s warning that caller counts use different files — Eleven callers exist at NEW but their file is locally deleted.
- [FIX] skills/gate/scripts/review-level.mjs:176 — family 43 — Matching file counts conceal unreadable changed code — A sparse checkout excludes a newly added Orders.cs containing `[AllowAnonymous]`.
- [FIX] skills/gate/tests/v16-fix-review-risk.test.mjs:14 — family 43 — The new tests write stack records into real user state — An inherited SANAD_STATE_DIR points to the owner’s state folder.
- [FIX] skills/gate/scripts/review-level.mjs:199 — family 44 — Unrelated free text counts as test coverage — An unrelated changed test contains only `// list` mentioning the changed list.js.
- [FIX] skills/gate/scripts/review-level.mjs:202 — family 44 — The test filename filter drops genuine direct importers — Changed cart.test.js imports cart.js alongside unchanged Jest test `__tests__/basket.js`.
- [FIX] skills/gate/scripts/review-level.mjs:229 — family 44 — A helper counts as a runnable changed test — Only cart.js and tests/fixtures.js change, and the fixture imports cart.js.
- [FIX] skills/gate/scripts/review-level.mjs:231 — family 44 — Removing test prefixes hides direct Python importers — Changed tests/test_utils.py is imported using `from tests.test_utils import make`.
- [FIX] skills/gate/scripts/review-level.mjs:234 — family 44 — Aliases that omit the source filename still hide direct importers — Changed cart.test.ts imports cart.ts directly while another test imports it through `@basket`.
- [FIX] skills/gate/scripts/review-level.mjs:236 — family 44 — One changed test can falsely cover two different modules — Both east/cart.ts and west/cart.ts change, but only east/cart.test.ts changes.
- [FIX] skills/gate/scripts/review-level.mjs:257 — family 45 — Successful non-test checks still suppress local tests — GitHub reports one completed successful lint suite and no test jobs.
- [FIX] skills/gate/scripts/review-level.mjs:288 — family 45 — Duplicate page entries can conceal failed checks — Among 101 statuses, page two repeats a successful context after the failed context moves to page one.
- [FIX] skills/gate/scripts/review-level.mjs:319 — family 45 — The exported planner accepts unverified CI success — Calling planReview with `ci: {green:true}` skips tests without any GitHub record.
- [FIX] skills/gate/scripts/review-level.mjs:375 — family 45 — CI and the plan can resolve different commits — HEAD moves from A to B while GitHub checks for A are being fetched.
- [SKIP] skills/gate/scripts/review-level.mjs:263 — family 45 — A failed non-test job prevents reuse of passing tests — Every test succeeds but a publish-only job fails.
- [FIX] skills/gate/scripts/review-level.mjs:339 — family 46 — An unresolved hexadecimal identifier opens a review record — `--at` contains forty zeros and Git cannot resolve it as a commit.
- [FIX] skills/gate/scripts/review-level.mjs:338 — family 46 — Plan replacement ignores the stage writer’s lock and can restore old completions — A previous stage writer saves its pending update after the same commit is replanned.
- [FIX] skills/gate/scripts/review-reply.mjs:85 — family 46 — A previous commit’s completion can finish a new reviewer stage — Reviewer A finishes after the replacement plan starts its identically named reviewer.
- [FIX] skills/gate/scripts/pr-findings.mjs:317 — family 46 — The standalone verdict returns MERGE before any planned stage runs — Request the verdict immediately after the plan creates its empty findings file.
- [FIX] skills/gate/scripts/review-reply.mjs:221 — family 46 — Findings from another review folder can hide confirmed blockers — Two folders hold the same commit, and the blocked review uses the other folder’s empty findings.
- [FIX] skills/gate/scripts/review-level.mjs:341 — family 46 — An existing malformed findings record can produce MERGE — The existing JSON stores a P1 under a findings object instead of an array.
- [FIX] skills/gate/scripts/review-reply.mjs:144 — family 46 — CI mode permits MERGE without required locally skipped tests — CI passes, a changed MySQL test was excluded from CI, and only the reviewer finishes.
