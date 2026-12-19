---
name: gate
description: Run your Definition-of-Done and security gate against the current change, now, with real quoted command output. Use when the user types /gate, asks to "run the gate", "prove it works", or "verify before I ship", or before declaring a task done.
argument-hint: "[scope — defaults to the current diff]"
---

<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->

# /gate — run the Definition of Done now

Run CLAUDE.md's "⛔ Definition of Done" and the whole security checklist on the current change, now. The verdict rests on real output, not on what probably works.

## Before anything

1. **Read `${CLAUDE_PLUGIN_ROOT}/skills/gate/security-checklist.md`** (next to this file): the complete security gate. CLAUDE.md holds only its summary.
2. **Choose behavior evidence.** For a behavior change, read `reference/behavior-proof.md` and the proof-by-change-type and mechanical-checks sections of `../sanad/reference/engineering-bar.md`. Map each failure mechanism and every place on the places list to a real check; record the outcomes in `Done means`.
3. **Pin down the change set.** `git status` + `git diff` (staged and unstaged), or the files edited this session outside a repo. Name that diff in the report.
4. Apply [execution.md](../sanad/reference/execution.md) and the project's verified commands. Reuse its evidence ledger; no second verification plan, no rebuilt runtime rig.
5. An already-reviewed cherry-pick follows [promotion.md](../ship/reference/promotion.md): verified equivalent changes reuse the original reviews, even with new session or commit IDs. Target compatibility, provider checks and required CI still apply.
6. Red-before-green, long command logs and HTTP probes: [command-evidence.md](reference/command-evidence.md). Assert statuses, codes and persisted state; keep native exits; keep setup, test and cleanup apart.

Independent review is the collected reports of the Sanad Step 3.5 round for the task's size ([loop.md](../sanad/reference/loop.md)) plus the fresh re-check after the last fix (every prompt starts `You are the independent reviewer`), or verified promotion reuse (`reused` on the line, after a `git range-diff`). A launched but unfinished reviewer does not count. Write `REVIEW: PASS` only after reading the latest reports and answering every note with its `NOTE <n>:` line, after the last code edit; then finish verification before `GATE: PASS`. The required list comes from `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/sanad.mjs ready`; the numbers of the two verdict lines from `notes.mjs verdict --review` and `notes.mjs verdict --gate --notes <notes>` (gate and ready in one: every result is read from the records, none is typed). The `REVIEW:` and `GATE:` lines are plain chat lines, each in a message with no tool call.

Publishing code or configuration needs completed independent review and a passing source-bound `scripts/evidence.mjs` receipt for the exact outgoing tree ([command-evidence.md](reference/command-evidence.md)); terminal output never replaces it, also for mechanical changes. Only a docs-only diff skips code proof. Failed, pending, missing or stale evidence blocks pushes and draft PRs.

**Browser acceptance is the user's** ([behavior-proof.md](reference/behavior-proof.md)): while it is pending, other checks go on, but there is no full gate pass.

## The gate, in order

Run CLAUDE.md's Done items 1–6 in order; none is optional. Three items have extra rules:

- **Item 3 (Actually run it)** — run your checks with verified project commands and HTTP requests; the user does browser acceptance. Quote the business result and its source, data size/provider, role and locale. Cannot run it here → say so and give exact steps; never imply it ran. **Relational code (ExecuteUpdate / ExecuteDelete / raw SQL / a migration) is proven against the real provider — a MySQL query or a live API request — before the PR opens, not after; the push guard requires a completed provider run after the last edit.** If the integration branch was merged in this session, restart the API container first (hot reload can keep serving old code after const or reference changes) and confirm the new code is live by an observation only it can produce.
- **Item 4 (Red-team)** — the main input is the Step 3.5 review against **Done means** (a boss-model review only for a named open issue or expertise gap): quote its `REVIEW:` line. No review for this diff, or code changed since → run the re-check first. Self-review adds to it and never replaces it when code ships. Then tick each **Done means** line with its evidence (test name / request + status / rendered screen); no evidence = ✗.
- **Item 5 (Security)** — first **`/security-review`** if available, or an independent security review of the pending diff (reuse the completed review if it covers this exact security scope; else request the missing scope). THEN the **whole** `security-checklist.md` for what that review cannot know (tenant query filters, idempotency, shared key-ring, audit rows). Its reading order routes attention; it waives no section. Name each risk + mitigation for the sections the change touches.

A build failure (item 1) stops the gate: fix, then restart at item 1. Any other failure: keep going, then report FAIL with everything found, in one round.

## Rules of evidence

- **No writes during the gate.** No formatter, no source edit: a write (csharpier too) resets the guard's last-edit marker. Format changed C# once before the final checks (Sanad Step 3).
- **Real proof or no claim, proof by change type:** [engineering-bar.md](../sanad/reference/engineering-bar.md); an endpoint's negative case here is 401, 403 or 404. Quote the decisive lines (error/warning count, test tally, HTTP status + body, row counts); trim, never fabricate.
- **Reuse, type-check coverage and native exits:** [execution.md](../sanad/reference/execution.md), "Evidence that can be reused". Cite a reused check's original command and output. Bare `tsc --noEmit` on a root with `files: []` checks nothing; `--listFilesOnly` and `--showConfig` only inspect. A passing `tail`, `head` or later command proves nothing about the one before it.
- **Left to CI** (execution.md): on any size, a full suite left to the repo's CI (only when the owner said yes, `git config sanad.suiteInCi`) is named on the gate line, `GATE: PASS — left to CI: <job name>`, and never called passed. It waives no gate item or hook. It stays unverified until `pr-watch.mjs --require "<job name>"` prints `PASS`.
- **Fresh, completed evidence only.** It covers the code after the last edit. Collect background commands to completion (their notification, or TaskOutput where the host has it). A launched process, a pending CI check, or a passing build before failed tests is unverified. Record branch/HEAD and the diff checked.
- **CI-skipped proof runs here** (behavior-proof.md, opt-in real-provider tests). Not run → ✗ on tests.
- **UI:** after the last relevant edit, give the click, navigation or error-path steps and quote the user's result with the tested flow and revision. A compiler check does not prove an interaction. A user-confirmed result can satisfy ran it/goals, with attribution; no reply or a failure cannot.
- **No silent skips.** Name any skipped step and why (`–` in the verdict).
- **Ready means ready (1.6.3 item 1).** The gate passes no "ready" by hand: `open-points.mjs show` must print READY on the final code (every review and the promise check pass); a point still failing is fixed, or the owner accepts it in his own words after the NOT READY list (`open-points.mjs answer`), and only then is it a known limit. The stop gate holds a chat text that says ready while a point is open (SG-READY). It touches no push or publish guard.
- **The suite's tests (1.6.3 item 4).** Where the suite runs here, the receipts of the tests chosen for the change (`TESTS CHOSEN:` line, loop-rare-cases.md, Tests chosen) count as the suite on the final tree, as the whole suite's receipt does; a shared or risky file, or any doubt, asks for the whole suite.
- Verify at the cheapest correct rung (CLAUDE.md "Verify fast"): rigorous about proof, never rebuild everything to get it.

## On failure

FAIL is a valid verdict, not an error to hide. Fix the cause where you can and rerun only the affected step. If a fix is out of reach now (missing env, a human decision), report `GATE: FAIL` with the exact blocking item and what would turn it to PASS. Never hide a ✗ in a footnote under a PASS.

## Report format

End with a verdict block, not prose:

- One line per Definition-of-Done item: `✓ / ✗ / –  <item> — <command> → <quoted result>` (`–` = skipped, with why).
- **Security:** which checklist sections applied, each risk + mitigation in one line.
- **Gate summary**, one line, exactly this shape — `/ship` quotes it in the teach-back and proceeds only on PASS:

  `GATE: PASS|FAIL — build ✓, tests <n>/<n> ✓, attack tests ✓, security ✓, ran it ✓, review ✓, goals <k>/<k> ✓`

  Write the real verdict on its own line, outside a code fence, after verification and the review verdict. Quoting this template is not a gate result.

  `attack tests` = the 401/403/404 + red-team probes from DoD items 4–5, quoted. `review` = the `REVIEW:` verdict is newer than the last code edit. `goals` = Done-means lines ticked with evidence. The line before it is one plain sentence for the user (Sanad Reporting contract). PASS needs every part ✓ or a justified `–` (e.g. docs-only → tests/review `–`); a ✗ anywhere = FAIL.

- The final verdict goes in the conversation and the saved evidence record, never in tracked files after review (even bookkeeping changes the checked snapshot). Spec timing is owned by `/ship` pre-flight 4.
