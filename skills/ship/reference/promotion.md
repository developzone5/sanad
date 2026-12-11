# Promote a reviewed PR without repeating its review

For a requested cherry-pick/promotion of an already-reviewed PR, including a human-approved promotion toward main. It moves reviewed changes: do not restart braintrust, implementation or the independent review just because the session, branch or commit hashes differ. Production, push/PR approval and no-merge controls still apply; this page grants no permission to publish.

1. Read the source PR and its completed review record (the original `REVIEW:` verdict and its report). Record the source PR URL, full source base/head hashes, reviewed scope and how each finding was settled. Confirm every required original review really completed and covers the promoted changes; a clean PR status, title or cherry-pick trailer alone is not enough. Get the existing evidence before thinking of a new review.
2. Fetch the target and pin its base hash. Prepare the promotion on its own branch/worktree, inside the existing approval, keeping the requested PR scope. Resolve conflicts explicitly and commit the result. Never use the shared production branch as a scratch checkout.
3. Prove the promoted patch equals the reviewed patch with one standalone read-only Git call, using full commit hashes:

```powershell
git range-diff <source-base-sha>..<reviewed-source-head-sha> <target-base-sha>..HEAD
```

   Every commit pair must be `=` (identical), or `!` with only context/line-number changes. Any `!` pair that changes added or removed lines, and any unmatched `<`/`>` commit, is an uncovered delta.
4. Check the context: `git diff --name-only <source-base-sha> <target-base-sha>` lists files that differ between the two bases. Check whether callers, contracts, dependencies, configuration or migration state change how the promoted patch behaves. Matching patches prove the transfer, not that the whole target is compatible. Author reading and focused integration checks normally cover this step; a material unresolved behavior/security/DB risk gets an independent review of that context only.
5. Quote the range-diff result in the gate, then write `REVIEW: PASS` only after confirming original coverage, settled findings and target compatibility; cite the original PR/review and target SHA, and put the word `reused` on the `REVIEW:` line. The push guard accepts a reused verdict only when both hold: the hooks hold a record of a completed review of the source commits (written when a normal review verdict is accepted, on this machine), and a `git range-diff` run after the last change shows every pair equal. With no record, run one fresh-eyes review on the promoted commits (the same diff, so it is short) and write `REVIEW: PASS` without `reused`. Run the affected build/tests and smoke/provider checks on the target result. Required CI must pass on the promotion PR's real head. Reuse unaffected evidence with its original command/output; do not repeat unrelated checks or rebuild containers without changed inputs. Migration-order/partial-apply proof only when the change or target state makes it relevant.
6. Run `/gate` with that evidence and give the normal ship brief. A later code edit or a changed target HEAD ends the reuse: recheck equivalence and affected checks. Approval to cherry-pick or reuse a review does not approve a push, a production target or a merge.

An uncovered delta (a conflict resolution, an added edit, a missing prerequisite or changed behavior) gets a focused Sanad Step 3.5 review of that delta only; the original review of unchanged code stands. Do not order a new full-branch review just to repair missing evidence. A missing or unresolved original review is never called passed.

A review with no record (made on another machine, by hand, or before records were kept; the legacy Codex reports in `~/.claude/codex-reviews/<run-id>/` are of this kind) is reading material for step 1, not proof for the guard: it cannot carry a `reused` verdict. Never invent coverage a report does not show.
