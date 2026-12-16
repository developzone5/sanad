---
name: ship
description: Walk the change through the teach-back brief, then push to staging and open a DRAFT PR — never main/master/prod. Use when the user types /ship or asks to push, open a PR, or ship the change. Stops for explicit approval before pushing.
---

<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->

# /ship — teach-back, then push to staging

This file is the one home of the shipping flow: the teach-back brief, the integration-branch and draft rules, and the after-deploy smoke. CLAUDE.md's self-review still comes before the brief.

**Pushing and opening a PR need the explicit yes. Brief first, ask, wait for the yes, then push. A yes to the task is not a yes to the push; approval is per action and expires.**

## Pre-flight — check all six before the brief

1. **Fresh base** (the last freshness check; the first is in [execution.md](../sanad/reference/execution.md)). `git fetch origin` must succeed; a failed or timed-out fetch is a stop (report it; never publish on stale remote data). Then: (a) `gh pr view --json number,state,baseRefName` — this branch's PR is **MERGED** → push no more commits to it: branch off `origin/<integration>` (`git checkout -b <type>/<name> origin/<integration>`), re-apply the work, re-brief; (b) the branch is **behind** `origin/<integration>` (`git rev-list --left-right --count origin/<integration>...HEAD`) → check for a conflict without changing anything: `git merge-tree --write-tree origin/<integration> HEAD` (exit 1 = conflict, exit 0 = none; no `--quiet`, which only recent git takes). **No conflict → no merge**: push as it is; the PR's checks test the combined code, and the brief says `behind <n>, no conflict — the PR checks test the merge`. Merge only on a conflict, when the change needs code only the integration branch has, or when the repository has no PR checks (no workflow under `.github/workflows` that runs on pull requests). Then merge into the feature branch (never rebase a pushed branch), collect affected checks and the required review, and re-run `/gate`; unchanged inputs reuse the evidence. `session-start.js` shows this state at startup; it changes mid-session, so check again here.
2. **Review + gate.** Both PASS for the current result, per `/gate` (it owns the evidence rules), each verdict line plain at line start in a text-only message. Cherry-pick of a reviewed PR: [promotion.md](reference/promotion.md). Missing, pending or failed required checks block the push, drafts too; the one exception is a full suite *left to CI* on any size ([execution.md](../sanad/reference/execution.md), "Left to CI"; item 5).
3. **Identity.** Check `git config user.name` / `user.email` before the first commit (CLAUDE.md Ground rules).
4. **Spec.** Finish its milestones, real evidence and `In review` status before independent review, so it ships in the reviewed snapshot. No edit to it here or after the gate; a needed later change needs review again. Final results live in the conversation, saved evidence and PR body. Mark `Shipped` only after the feature ships, in a later docs update.
5. **Required list.** Print it in the brief, each item `done` or `not done`, from `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/notes.mjs verdict --gate --notes <notes>` (gate and ready in one: it reads what ran on the final revision from the saved records, never from memory, and prints the last steps); the review numbers come from `notes.mjs verdict --review`. The items:
   - the review this task's size requires (loop.md Step 3.5; a review the user asked for: [full-pr-review.md](../sanad/reference/full-pr-review.md));
   - every note answered (notes the note check closed as wrong are listed in the brief with their evidence, so the user can reopen one);
   - the full suite on the final tree. A suite left to CI (any size, only when the owner said yes, `git config sanad.suiteInCi`) is listed as `left to CI: <job name>`, not `not done`, and does not hold the push line (the push starts CI). The PR is not called ready, and no merge is advised, until `pr-watch.mjs --require "<job name>"` prints PASS for the final commit; a PASS that does not name that job proves nothing about it;
   - every push line's branch;
   - the PR text (the verdict's `PR text` item checks `pr-body.md` and names every problem; only the user parks a finding);
   - the ticket-lines check when the task has a ticket (`check-ticket-lines.mjs` printed every line `✓`);
   - one commit per PR.

   Any `not done` item means no push line, even when the user runs the push: the push guard does not see the user's own commands, so this list is the check. Never say "all checks are done" without it.
6. **Push check — everything checked before the one question** (1.5.0 item 28). Run `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/sanad.mjs push-check --repo <repo> --base <integration>`. push-check makes the PR's commits one commit (one commit per PR, 1.5.0 item 50) only when every fact is certain: the commits since the merge base with the task's own `--base` become one commit with the same tree and the message of the first one, so the push command it hands over sends a single commit. Every other case is left as it is, said in one `PUSH CHECK: one commit —` line: a production or integration branch, no `--base`, a branch the remote may already have (`git ls-remote` says so or cannot answer, a tracking ref, an upstream setting), a merge commit in the range, uncommitted work, or a push the guard does not yet call ready on the current commit. It reads HEAD once as a commit id, asks the push guard itself on a push of that id before it folds, and again on the new id after. The push command it hands over pushes that exact id: `git -C <repo> push <remote> <id>:refs/heads/<branch>`, never whatever the branch holds later; its `UPSTREAM COMMAND:` line (`git -C <repo> branch --set-upstream-to=<remote>/<branch> <branch>`) runs after that push, so the PR check finds the remote branch. Not ready: it prints one `PUSH CHECK:` line per missing, failed or still-running check, each with the one command that produces it — leftover review notes and their note check included. Run every command it names yourself, then run push-check again; repeat until it prints `PUSH CHECK: ready — ask the owner once`. Only then give the brief and ask the one question. Never ask the owner anything a command can settle, and never ask twice for one push. A note only the owner can decide (a Question) is not a push question: the guard refuses while it is open, so it is asked with the review results, before push-check can print ready.

## Flow

1. **Branch & commit.** On `main`/`master` or the integration branch → create a feature branch first. Stage named files only; Conventional Commits (CLAUDE.md Ground rules).
   **One commit per PR.** Before every push, the PR's own commits become one Conventional Commit whose tree is the tested tree. Keep a `backup/<branch>-before-squash` branch, then build the commit with `git commit-tree <tested HEAD>^{tree} -p <merge base with origin/<integration>>`: the PR title is the subject and the why is the body. An integration merge already in the tree is folded in, never redone. Check that the new tree id equals the tested one, so no check reruns. Before the first push, amending the one commit does the same. Once the PR is pushed, the squash needs a force push with lease on the old head: the brief says so, and the user runs it after the yes.
2. **Discover the PR base — never assume.** Read the repo's branches (default-branch ref, branch list): `staging` → `develop` → `dev`, the first that exists is the base. **Never** `main` / `master` / `prod` / `production` / `release/*`, even if checked out on one. If no integration branch exists (only `main`/`master`), STOP and ask which branch is the integration target; never default to `main`.
3. **Self-review the staged diff** (CLAUDE.md), then give the **teach-back brief** (below), with the target said out loud: `Pushing <branch> → PR base <integration branch>`. Give it only after push-check printed ready (Pre-flight 6): it is the owner's one question for this push. Wait for the explicit yes; do not push while waiting. A plain "yes" is enough.
   **When the guard refuses anyway**, its message names the check (`Check: … — missing | failed | still running …`) and the one command (`Run: …`). Run that command yourself, by itself, then run push-check again; never ask the owner again for the same push, and never read, quote or work around the guard's code.
4. **The user pushes; the PR opens as DRAFT** with an explicit base. After the yes, give one fenced block with the commands push-check printed (`git -C <repo> push <remote> <id>:refs/heads/<branch>`, the upstream command, and `gh pr create --draft --base <integration> …`) for the user to run (loop.md rule 6; run them yourself only when the user says so in this conversation). Never rely on the repo's default base. The PR body follows "Draft until proven" below.
   **No GitHub CLI** (`gh --version` does not run; it is optional): give the push command push-check printed (`git -C <repo> push <remote> <id>:refs/heads/<branch>`), then the link from `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/pr-link.mjs --repo <repo> --base <integration>`, and the PR body as a file to paste. The developer opens the link, pastes the body and chooses "Create draft pull request". Later steps that read the PR through `gh` say they are skipped. Step 5's `pr-watch.mjs` cannot run without `gh`: say so; its proof is `NOT PROVEN`, never a pass. The PR stays draft until the developer reads the required checks on the PR page and says in their own words that they passed on the final commit; record that as human-provided. A required check that waits, or is skipped, because the PR is a draft cannot pass while it stays a draft: say so; the developer marks the PR ready for review to start it, and does not merge until it passes on the final commit.
   **Follow-up push to an existing PR: update the body** (`gh pr edit <n> --body-file`) from the current brief and gate. Read the existing body, remove claims that no longer hold; keep valid evidence with its original command/output, checked revision and source link, labelled as reused, never as run again. Add a `## Review` section with findings, their answers and reused source reviews when they apply.
5. **Check the PR head.** Right after the user's push, start `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/pr-watch.mjs --repo <repo>` in the background. It passes only when the required jobs ran and passed on the final commit; their names come from `--require "<job name>"` or `git config sanad.requiredChecks`. `NOT PROVEN` (none named, or a required job skipped) is never a pass. `FAIL` prints the failing lines as soon as a job fails: reproduce them in a test, fix through the loop, and tell the user before they merge. Name every red or running check before a merge. After pushing, read the head SHA, required CI and review findings. Pending or failing required checks keep it draft. `DRAFT` (checks do not run on a draft) → say so: the user marks it ready to start them; a red result goes back through the loop. Re-check the head SHA before calling CI green; after a new commit, repeat affected local proof and check CI on the new head. Never merge or change repository protection settings.
6. **Report** the PR URL and what stays unverified (e.g. UI not browser-tested). Push rejected (non-fast-forward) → fetch and merge locally (never rebase a pushed branch), re-brief if the diff changed; never force-push a shared branch.
   **Record task metrics:** append one line to the project's `memory/task-metrics.md` — `date · task · PR · route (direct/review/braintrust) · agents (boss/panel/reviewer runs) · review rounds · full-suite runs · elapsed (first request → PR) · escaped bugs: 0`, real counts, unknown `?`. Add the totals line of `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/review-score.mjs --repo <repo> --log` (notes per reviewer seat and how many led to a change), and offer what its `--repeats` names in the end list. Compare these lines before tuning the workflow; no unmeasured speed or quality claims.

7. **Deferred expert maintenance.** Pending boss coaching notes follow [expert-learning.md](../braintrust/reference/expert-learning.md), only after the PR is open and the handoff delivered. No pending notes → skip.

## Rules

### Teach before you push

Before a push, stop and tell the human **what you fixed and why**: that is the point of the brief. It opens with the three plain lines that `sanad.mjs end` prints under `EXPLAIN THE TASK:` (what was asked or wrong, what changed, how it was checked), in the developer's language; they carry the first two items below. Then add only what approval needs:

- **What I changed and why** — the heart of the brief: each change and its reason, one clear line each. Not a diff dump, not an essay. Name a rejected tradeoff if it was not obvious.
- **How I checked it** — what you ran → what you saw (build, tests, the real run).
- **Risk** — migrations, config/env, deleted code, anything needing a manual step. `none` if nothing.
- **Not done** — what you didn't touch, guessed, or left for the human.
- **Time** — when the task kept a timer: the `TASK REPORT:` lines that `sanad.mjs end` and `notes.mjs verdict --gate` print (else `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/sanad-timer.mjs task-report <notes>`): the wall time with its longest stage, e.g. `52 min (work 44, waiting 8); longest: review 14 min`, and the tokens used. Then one plain sentence on WHY: the costliest stage and its cause, e.g. "Two fix rounds: the review found a timing bug, so the proof ran three times." The size's aim is shown beside the time, never a limit: no target is checked and no check is cut for time. The full report goes into the task-metrics line's notes.
- **Lane and known limits** — the lane name (Small, Medium, Big or tests-only) and every rare case left as a known limit.
- **My choices** — every `DECIDED: <choice> — <reason>` line of the task (`sanad.mjs pr-body` lists them), so the owner can overturn one. `none` if there were none.
- **Where it goes** — `Pushing <branch> → PR base <staging>. Approve?`

Talk like a peer explaining a change, not a form or a wall of text, in the plain words of CLAUDE.md "How you talk": no Sanad labels, each line clear without asking. Then **wait for the yes.** Told to "just push" with the task → still give the what-and-why first.

### Push only to the integration branch

The base rules are Flow step 2. Never merge a PR or into a shared/prod branch, never tag a release, never trigger a prod deploy: promotion to prod is the human's call, per action. Told to target prod directly → restate the target and get a one-time confirmation first.

#### Draft until proven
Open as a DRAFT unless every Definition-of-Done item passed. Mark ready only after the full gate is green, saying which items you verified and which you could not (e.g. UI not browser-tested). A branch that cannot deploy cleanly stays draft. The PR body reuses the teach-back; no new prose:
- `## Summary` — what + why.
- `## Test plan` — only what really ran, per the gate. Opt-in tests that CI skips (environment-gated real-provider tests) are listed with their local result and the note "not run by CI".
- `## Risk / migrations / config` — migrations? new env/config keys? a manual step? Write "none" when there are none.
- `## Rollback` — how to undo; for an applied migration, the down/expand-contract path. "Irreversible" is a blocker: flag it.

No AI attribution (CLAUDE.md Publishing), no internal agent notes.

### After the deploy

Merging is not the end. Once it deploys, smoke the one flow this change touches, end to end, against the deployed URL, and scan the logs for new errors/warnings right after; paste the result. Cannot reach the environment → list the exact manual smoke steps; do not mark it verified.

A new flow that crosses a boundary (HTTP in, external call, background job, multi-step write) is traceable without a debugger: a correlation/request id on every log line, a structured info event at the business start and end with key ids, an error event with that id on the catch (never a bare "failed"). Show the correlation id in the user-facing error so a report maps to a log line. No secrets/PII in any of it.
