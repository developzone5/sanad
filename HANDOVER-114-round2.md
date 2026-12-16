# Hand-over — PR #114 (1.6.0), fix wave round 2

Branch of this file: `wip/114-round2` (a WIP commit, not the PR branch).
PR branch: `claude/sanad-review-levels-6u0a4v`, stacked on #113.
This branch was built as: #113 round-1 WIP `ab8baaf` + cherry-pick of #114's own diff → `b35114a` ("feat: review levels, second-PC place and short reply for the review bot"), then the #114 fixes on top.
It is NOT yet on the new #113 work (`wip/113-round2`). Next step after #113 is final: rebase this branch onto the final #113 and resolve conflicts with Edit (`.github/scripts/parts.mjs`, `.github/scripts/time-limits.mjs`, `skills/gate/scripts/pr-findings.mjs` conflicted last time).
Compare a family's work with `git diff b35114a -- <files>`.
Codex findings still open, in full: `HANDOVER-114-codex-open.md` (next to this file).

The owner's rules, the three latest decisions and the #113 features table are in `HANDOVER-113-round2.md` on branch `wip/113-round2`; they apply here unchanged. The ones that matter most here:

- Receipts, not text. Simplify how a feature works; never remove what it does. Guards never looser than main.
- Do not change the second-PC guard (`hooks/second-pc-guard.js`, `scripts/remote/second-pc.mjs`, `hooks/lib/bot-session.cjs`) or any test of it, except where an item proves it lets a refused case through.
- Each fix: a test red on `b35114a` first, then green. Edit tool only. Register new tests in `parts.mjs`.
- Owner decision 2: the saved CI-results file (`--ci-json`) stays removed; reuse only through GitHub's own record for the exact commit.
- Owner decision 3: a review service with relative paths on the second PC is brought back (see family 40/50–52 below).

## Families — done and open

- **38, 39, P19, R1:** not built; they go back to main's behaviour (they would have changed what a guard accepts). Tell the owner in the final report.
- **41 (timer, stage workers, second-PC fixture):** paused. `second-pc.mjs` `writeRecord`/`boundHost` done, accept/refuse unchanged. Waits for the rebase onto final #113 for its NEEDS in `sanad-timer.mjs`, `v15-stage-workers` and the second-PC fixture.
- **42 (fixture git):** done. Needs #113's `safe-env.mjs` after the rebase. The bot test's `GIT_CONFIG_GLOBAL` is left alone (second-PC guard test).
- **43–46 review level:** done. Name lists restored as substrings that only raise the level to full; narrowing only when a changed test names the file. `--ci-json` removed (owner decision 2). 42 tests pass. SIZE removed=201 added=196. Codex f114level: 21 FIX, 1 SKIP — not started.
- **46–49, 53 findings and reply** (`pr-findings.mjs`, `review-reply.mjs`): done. pr-findings removed 26 / added 65; review-reply removed 35 / added 69. 49 of 52 tests pass (3 walk tests fail). NEEDS after the rebase: `isClosed` must also require `stillClosed(f).ok`. Also from #113 F27: `args()` records missing values; `close` refuses a close without a started recheck; `stillClosed` returns the fresh MERGE ORDER line. Codex f114find: 24 FIX — not started.
- **40, 50–52 review services** (`review-services.mjs`, `review-place.mjs`): done and green 30/30 (v16-fix-remote-check, v16-fix-service-cleanup, v16-fix-service-start, v16-fix-review-folder, v16-review-services-place, v16-review-walk). Every docker call asks the real second-PC check at that moment; per-run project and record; `down` removes only recorded ids docker still lists under the exact label; image names exact; each picked service running and healthy; unsafe volume kinds refused; compose read from the reviewed commit. SIZE removed=96 added=169 (keeps named volumes and `depends_on`).
  Open:
  1. Owner decision 3 (R4): put the reviewed commit in one new uniquely named folder on the second PC (from `git archive <at>` or the existing sync path; never deleted by the tool), run compose there with `--project-directory`, and write a receipt of the commit and folder. If that fails, run the service on this PC and print one line saying so. Never refuse silently. Red/green with the fake ssh/docker (`skills/gate/tests/v16-fix-fake-docker.mjs`).
  2. The builder was in the middle of rewriting the core of `review-services.mjs` around docker's resolved model, docker's own label output and a host pinned per step when it was stopped. The file loads (`node --check`), but rerun the 6 test files above before anything else.
  3. Codex s114: 22 FIX, 1 SKIP — check each against the current code; fix or answer NOT REAL with the line.
  4. NEEDS `skills/sanad/reference/full-pr-review.md` line 22: `--file` is relative to `--repo` and read from `--at` (default HEAD); `down` also takes `--repo`.
  5. Old records written by `b35114a` (version 1) are refused by the new `down`; decide a safe read of them so containers are not left for the owner by hand (keep-features rule).
- **New test files registered in `parts.mjs`:** v16-fix-fixture-git, -remote-check, -service-cleanup, -service-start, -review-folder, -review-risk, -review-tests, -review-ci, -review-record, -record-reply, -severity-floor, -dismiss, -merge-order, -reply-text. Check: 426 files, 8 parts. Helpers (not tests): `v16-fix-fake-docker.mjs`, `v16-fix-plan-record.mjs`.

## Final steps still to do

Rebase onto final #113 → apply NEEDS → walk tests → Codex per family until only [SKIP] → full suite once → final commit(s) by the owner's identity → push command for #114 (forward slashes). Push nothing yourself.
