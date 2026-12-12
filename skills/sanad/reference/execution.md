# Execute the agreed scope once

Read once per substantive task. Keep a short task record outside application source: engine/host and model/effort, requested behavior, `Done means` with the proof type per line (test name / request + status / user browser check) and its result, accepted decisions, affected files, current revision/diff, completed evidence and unresolved findings. Reviewers, the gate and the ship brief read this one list; a line without proof blocks the push. Reuse an existing spec/handoff; no competing ledgers.

## Scope and decisions

- Every changed file serves the request or its required correctness/security proof. No optional URLs, recovery features, settings, abstractions or preventive cleanup because a reviewer suggests them: such a suggestion is a note for the end list (loop.md Step 3.5). A small condition change can still need caller and negative tests, without wider product behavior.
- Give all reviewers the same original request, accepted decisions with evidence, supported optional/empty states and prior finding answers. External guarantees stay assumptions until verified; an accepted risk is no proof of safety.
- When reviewers disagree, both notes go on the end list with the evidence and a recommended answer. A new fact that breaks a decision gets a scoped reassessment.
- Inspect removed lines and assertions: passing tests do not detect deleted tests.

## Synchronize before final verification

Before final tests and review, fetch the remote, find the integration branch and check the PR state. If it is merged, use a fresh feature branch. If integration advanced and conflicts with the branch (`git merge-tree --write-tree origin/<integration> HEAD` exits 1), merge it into the feature branch and resolve before freezing source; with no conflict, leave it ([/ship](../../ship/SKILL.md) step 1 names the exceptions). Never merge into a shared branch or rebase a pushed branch. Record the integration commit. Recheck freshness before publishing: unchanged inputs reuse evidence; later integration changes need affected verification and the review scope the helper selects. An unavailable remote is a stated gap; with no remote this step is not applicable.

## Review once, follow up on the fix

Which reviews each size gets, the notes and the re-check: [Sanad Step 3.5](loop.md), their one home. Launch from the tool-written `launch.md` ([engines.md](engines.md) for the roles).

- One owner per review scope. Distinct mandated specialists may run together; a replacement never duplicates an obsolete reviewer still running on the same gap: collect or cancel that run first. On timeout keep findings, checked scope, logs and run ID; hand off only unfinished/changed work. Record the cause and the fix before one retry; if it repeats, stop retrying, report the gap and continue independent work. A new attempt needs a changed condition or approach. An incomplete report never authorizes shipping. A new review never repeats unchanged builds, tests or completed design.
- Reviewers own bug hunting, requirements coverage and relevant DB/security analysis; a security-only report does not replace requirements coverage. A separate boss-model/xhigh reviewer only for a named unresolved issue or expertise gap, with its question and scope recorded first; it checks only that gap, on the same source identity.
- The re-check is a **fresh reviewer launch**, not a SendMessage continuation; its brief comes from `review-brief.mjs --recheck` and carries the earlier notes with their answers, the fix diff, the affected callers and the round number. Completed coverage carries forward regardless of round count; missing coverage, changed boundaries, changed requirements or an expanded request need full scope again. A reviewer may widen scope, never narrow a required full review. Keep every reviewer ID and checked scope in the task record.
- Reviewers inspect source and supplied evidence. They never rebuild the same output tree, recreate known probes, start services or rediscover completed tests without a named evidence gap. Runtime verification stays with the author.
- If user steering needs edits during a review, stop the obsolete review when possible. Keep useful findings; its old snapshot certifies nothing about the new source.
- If a requested reporting tool is absent, return the structure as text; do not keep searching for it. A launch is not completion.
- Trace both sides of a changed condition and the consumers of statuses/ownership: callers, sibling paths, roles/locales, deleted tests. Tell new code from old code made newly reachable.
- For shared entity/model changes, list every writer, including unrelated login/profile updates, jobs and bulk SQL. For exception handlers exercise the intended conflict and a non-matching failure, zero rows and failed retries; a failed write never triggers a success side effect. For every new API error code inspect both EN and AR dictionaries and its consumer.
- Browser acceptance is user-owned ([behavior-proof.md](../../gate/reference/behavior-proof.md)). Carry the user's choice, checklist and result or pending status into the review request. Do not require new browser automation for a browser-only fix.
- The reviewed commit holds the automated regression tests, and the brief carries their exact red and green results; scratch-only tests are no source-backed evidence. Manual browser acceptance stays separately attributed.
- Every check line and every place has a named executable test with an observable assertion, with its real red result on the old code and its green result in the evidence. A logged warning or a list of test names closes no line.
- Missing required proof or an unresolved confirmed blocker means FAIL; draft status and review fatigue never make it PASS. Follow-up debt and accepted product choices do not restart review.

## Collect actual completion

- Use the returned task ID and the real completion result. Agent and shell tasks differ in output format: never poll an empty file for an assumed `type: result` marker, and use no sleep jobs as timers. Read a delivered report promptly.
- Keep long output visible: short bounded status checks, progress at least once a minute. Never rerun a task because its output is not collected yet.
- Start development services in the background with a kept PID and a bounded readiness probe; a healthy server keeps running, so never wait for its exit. Reuse the working runner's environment and content root.
- Stop only the process/service this task owns; restore a deliberately paused development service after all rework. Never restart a shared-output watcher between build/test rounds.

## Evidence that can be reused

- Record command, cwd, native exit status, output/log path, source revision/diff and relevant inputs. Source, dependency, config, toolchain or test-data changes void the checks they affect. Passing unrelated commands never clear a failed or pending check.
- Focused checks while editing (a change to one helper runs only the tests that read it: `helper-tests.mjs`); the full relevant suite **exactly once** per task, unless it is left to CI (below) (a suite that runs in well under a minute also once right after the first build, before review): after the last edit and commit, through `gate/scripts/evidence.mjs`, so that one run is also the push receipt — never a bare full run and then a receipt run. A test timeout in a test file the change does not touch is rerun alone by the tool (`RETIRED:`, loop-rare-cases.md). Any other environment-only failure is no reason to repeat the run: retire it at once with `CHECK RETIRED` naming the filtered rerun of only the failed tests, then run that exact command text (no `cd` prefix; display tails such as `| grep`, `| head`, `| tee` and redirections such as `2>&1` are ignored, so only the verify command, its environment prefix and setup/cleanup segments must match). A backend-only delta does not need unchanged frontend lint; a frontend-only delta does not need unchanged backend tests. Run the affected proof after real changes.
- **Left to CI — one state, defined here; `/gate` and `/ship` use it.** On every size (Small, Medium and Big) the full suite is *left to CI* under its CI job name (`left to CI: <job name>`), only when the repo's CI really runs that side's suite (a push or pull_request job that runs a test command in the side's folder; `sanad.mjs` reads `.github/workflows`). With a set suite command (`sanad.suite`, or `start --suite`), the CI must also run that same command, written the same way; another test command in the CI is not that suite. Otherwise the task runs that suite here once, through `evidence.mjs`, and the PR text says so. A text change runs no suite. Everything else still runs here before the push (focused tests through `evidence.mjs`, lint, types, the proof, the review). A check left to CI is never called passed and never counts as a failed or pending gate check: the push starts it. It is complete only when `pr-watch.mjs --require "<job name>"` prints `PASS` for the final commit; until then the PR is not called ready and no merge is advised. A repository names its required jobs once: `git config sanad.requiredChecks "<job name>[,<job name>]"`.
- Batch purely mechanical cleanup before the final checks. Hooks classify edits by file path; they do not prove a C#/TS edit is comment-only. If a hook needs a fresh check, run the cheapest applicable one and disclose reused proof. Never disable it or claim a semantic exemption.
- Confirm a typecheck covers source. For referenced TypeScript projects use the named application config or the repository build command.
- Keep the compiler/test exit code. Prefer standalone commands with the tool's structured exit status. If output must be redirected, save the native exit before any display command; never infer it from the last process in a pipeline.
- [command-evidence.md](../../gate/reference/command-evidence.md): saved native exits, red/green matching, HTTP/state assertions. Separate setup/check/cleanup; never rerun stash/pop only to match an old compound command.
- One build-output owner. Reuse compatible binaries for `--no-build` tests/probes only while inputs and build options match. For .NET, use an isolated artifacts directory when compatible; if tests need in-tree output, pause the bind-mounted watcher for the whole verification window.
- Reuse a verified API runner with an explicit API-project content root. Check the effective non-secret configuration and readiness before runtime results count. Silent or missing logs can mean wrong configuration, not buffering.

## Cheap discovery

- Search named source roots with `rg` (`rg --files` for paths). Exclude dependencies, generated output and other worktrees before traversal, not after. Expand to more named paths when needed.
- Read package scripts and the handoff's verified commands before inventing script names. Store useful project commands in project memory (working directory, output isolation, readiness/cleanup); never tokens or credentials.
- Use UTF-8 message files for multiline commit/PR text (`git commit -F`, `gh ... --body-file`).
