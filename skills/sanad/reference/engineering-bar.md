# Engineering bar — the detail behind CLAUDE.md

Loaded by the `sanad-implementation` stage (Step 3) and by `/gate`. CLAUDE.md holds the one-line rules; this page holds the detail. Examples are .NET/MySQL; map them to your stack.

## Backend bar — the detail

The bar itself is in CLAUDE.md. Beyond it:
- The bug is usually bad data, not bad logic: check the data.
- Lists sort by a stable, unique `OrderBy`.
- Know the default collation's case rule (it can break unique checks) and choose it on purpose.
- Errors show `Reference: {id}`, never internals.
- Read how the codebase already does a job and match it; no parallel pattern.
- Unsure of a current API: read the live docs for the pinned version.
- Never hand-edit generated or applied artifacts (designer files, model snapshots, applied migrations, lockfiles, build output, vendored libraries). Change the source and re-run the tool: edit the model and add a NEW migration; edit the manifest and re-restore. No `HACK` without a tracked id, no `NotImplementedException`, no stub returning fake data. If something cannot be done now, stop and say what blocks it.

Before DB writes, migrations, transactions, background workers or exports, load [backend-scaling.md](backend-scaling.md).

## Verify fast — the ladder

Default: verify on the host, in seconds. Use the cheapest step that proves the change:

1. Docs/comments only → reason, do not build.
2. Logic / mapping / validation / authz → unit or integration tests on the host, no containers. The default "does it work" check.
3. App behavior → the app under a watcher (`dotnet watch`, `vite`, `nodemon`) or a debugger; a saved edit hot-reloads.
4. Bigger/structural change → incremental build (never `clean` or `--no-incremental`) + restart the ONE service. A build is a heavy job: it holds this PC's lock alone (`node <gate>/test-machine-lock.mjs run -- "<build>"`); lint, format and type checks do not take the lock.
5. Rebuild the container image / full stack → ONLY when deps, lockfile, Dockerfile, compose or env changed.

- Never rebuild a container to run unit tests.
- Bind-mounted dev containers: a host build and the container's watcher must never write the same `bin/obj`. Isolate host output (`dotnet test --artifacts-path <repo>/bin/hosttest`, a gitignored folder INSIDE the repo; a path outside breaks tests that find the repo root by walking up) or stop the container first.
- Filter to what you touched (`--filter "FullyQualifiedName~X"`). The one suite run goes through the evidence helper, so it is also the push receipt. On any size it is left to CI only when the owner answered yes to the CI question (`git config sanad.suiteInCi`); no, or no answer yet, runs it here once, after the last review passed ([execution.md](execution.md)): only the tests that cover the changed code and its callers, or the whole suite for a shared or risky file (data access, migrations, auth, shared services) or when unsure, with one `TESTS CHOSEN:` line (loop-rare-cases.md, Tests chosen; 1.6.3 item 4 wins over "the full suite exactly once"). A change to one helper runs only the tests that read it; a changed file no test reaches, a deleted file, or a package, lock or test-runner config file runs the whole test command.
- The first time in a repo, find the fast commands (test runner, watch script, filter flag, which deps run in containers) and record them in its `memory/`.

## Mechanical checks — the simple classes a script catches

Run before the first review and after every fix round. The project's `memory/` lists the commands; with no script for a class, check by grep and say so in the review request.

- A removed `{{placeholder}}` or format argument while a caller still passes it (i18n strings, log templates).
- A backend DTO or enum changed without its hand-synced frontend type (the comment names the backend file).
- A new or changed state-changing endpoint without negative tests (anonymous → 401, wrong role → 403, not-owner → 404/403).
- A comment or doc naming a number, list or limit the change made stale.
- An i18n key present in one locale and missing in the other.
- Formatting (CSharpier, ESLint on changed files) and the type check actually covering source.

## Proof by change type

- **Endpoint:** the real request + status + body, plus one negative case (401/403/400/404).
- **DB/query:** the generated SQL + row counts before/after.
- **UI:** the user's reported actions and observed result for the affected roles/locales, tied to the checked branch/diff. A screenshot only to resolve a visual ambiguity. This is manual evidence, not an automated run.
- **Job/migration:** log lines start → finish + affected-row count.

Never predict a pass, narrate what a test "would" print, or summarize a run you skipped. A command that failed or could not run: name the exact step and stop.

## Self-review the staged diff

Read the whole staged diff as a hostile reviewer before the hand-off. The list is in CLAUDE.md. Also look for:
- Debug leftovers: stray prints, log spam, commented-out blocks, temporary anonymous-access attributes, hardcoded test data.
- Secrets in any tracked file, config and migrations included.
- Scope: restate the agreed task in one line; the diff does that and ONLY that.

## Agents and effort

Models and effort: the role table in [engines.md](engines.md). The pinned agent files carry the effort. Verify the actual run metadata; a settings edit does not switch a running session. Spawn a helper only when it saves work, never one per command; read small things yourself.

## Hooks — what each one enforces

All under `${CLAUDE_PLUGIN_ROOT}/hooks/`. CLAUDE.md lists them. The detail:

- `policy-guard.js` (Bash/PowerShell): a push/PR needs completed passing verification with no unresolved failure, also in a new session. "Clean tree equals the last verified tree" means HEAD is clean and identical to the tree the last passing evidence check verified. A `sanad.lane workflow` clone (Sanad's own hooks/skills) still needs the evidence receipt and `GATE: PASS`. The human sets `sanad.*` keys, never Claude.
  - Edit tool only: a shell command that writes a code file git tracks is refused (a redirection, `tee`, `sed -i`, a copy, `Set-Content`, or `node -e` / `python -c` that writes a named file). Use the Edit tool. Deletes, renames, new untracked files, package managers, formatters, build tools and Sanad's own scripts still run.
  - A DRAFT `gh pr create` takes a passing receipt of this exact tree from any work tree of the same repository. A `git push` and a ready PR keep every rule.
  - A missing item is refused in one line: `Missing: <what>. Run: <one command>`.
- `sanad-switch.js` (UserPromptSubmit): the owner's off switch. "do not use Sanad" turns Sanad off for this session; "do not use Sanad in this project" turns it off for every session in this repository. "use Sanad again" (or "… in this project") turns it back on. Only words the owner typed count, never a file, page or tool result. While off, the push and PR checks and the catastrophic delete stay on; the other guards and the stop gate step aside.
- `precommit-guard.js`: secrets include new files. AI attribution (a Claude co-author trailer or footer) is refused unless the human sets `git config sanad.attribution allow` (in the repository or `--global`); every secret scan stays on either way. While Sanad is off, a commit is not scanned; a push always is.
- `check-lock-guard.js`: no edit inside a repository while a source-bound check runs there. The check touches its lock file every 3 seconds (a heartbeat). A lock untouched for 15 seconds, or whose process id is free, is dead and never blocks. The same 15-second rule holds for this PC's heavy-job lock (test-machine-lock.mjs). Its heartbeat runs in a worker thread, so a run whose main thread is busy with long copy work still touches its file; the proof also touches it between copy steps. No lookup of when a process started.
- `csharpier-guard.js`: format changed C# once before the final checks (Sanad Step 3).
- `second-pc-guard.js` (1.6.0): in a bot session that the owner's standing setting ("the bot may use the second PC") does not allow, every remote tool is refused, whatever host it names: the ssh family (ssh, scp, sftp, plink, pscp, …), rsync to a remote path, git to any remote but a remote's plain name or a local path (an address, a URL, a `$variable`, or a setting that rewrites it), PowerShell remoting, winrs, psexec, or a script of `scripts/remote/`. Git to a remote by its name (`origin`) stays allowed. Every other session is answered at once. It stays on while Sanad is off.
- `stop-gate.js`:
  - Missing, failed or pending verification blocks once, then it warns honestly. A git-only change that leaves the clean tree identical to the last passing evidence check needs no rerun. A background run counts once its completion is collected; a dev server or arbitrary script is not verification.
  - Inside a Sanad task (the task timer from Step 0 is active), a stop is refused while a background job the session started still runs or ended with its result unread (SG-WAIT). Its line names the job and the foreground wait (`wait-job.mjs <output file>`). A stop whose last line asks the user a question passes only where SG-ASK allows it (below). A session with no Sanad task is never refused. A dev server, port link or log follower is no such job. SG-WAIT wins over the "still running: wait" exit of a background check and over SG-PENDING inside a task; a helper agent keeps its old wait exit.
  - Inside a Sanad task, a stop that asks the user a question is refused once (SG-ASK). A question is a sentence ending in `?`, `؟` or `？` in the last 3 non-empty lines. It passes when it is the plan stop (the plan's own message while no code is written yet, or a size line that shows a size change; or any stop before the first code edit) or one of the exceptions, named inside the question sentence itself: a one-way door, a push or PR approval, the browser check, a blocker with no safe default, or the end list; and a message that shows the NOT READY list of this very code (open-points.mjs, below). A review note or broken promise left unfixed is never a safe default: the refusal names `open-points.mjs show`. The one-way doors are those of CLAUDE.md: a new dependency or package, a migration down or remove, a git reset, force-push or history rewrite, a git identity not set, a secret rotation, a production or shared database, a drop, delete or prune; in English or Arabic. It also passes when the user's newest typed message came after the task's last step: the user asked, and the author answers. The line says: take the safe default, record it (`notes.mjs decide --kind mine`) and go on. The same text sent again passes, and it never locks a session. A turn never ends with a step left to do.
  - Inside a Sanad task, once code is written, a final text that claims the change is ready (English or Arabic, not negated: "ready", "you can try it", "the task is done", "جاهز") is held while the saved ready check (`open-points.mjs show`, `<notes>/ready-check.json`) is missing, is for another tree, is older than the last review pin or promise check, or sees work not committed (SG-READY); it is held too while that check found points, and the reason lists them. A text that says "not ready" while points are open is held unless it shows the list: its id and one numbered line per point. That list is the owner's to answer, so SG-ASK lets its question through. The same 5-in-a-row count as the locks above; no release for the same text. Which wins: SG-WAIT, SG-GO-ON and SG-ASK come first, then SG-READY, before every other exit. It only holds a text: no push or publish guard reads it. No task, no notes folder or any error: no block.
  - A PR-review probe test that fails on purpose is declared once, after its red run, with `PROBE EXPECTED: {"command":…,"reason":…}`. The push guard still refuses while it fails.
  - A session a bot started (an Orca bot chat, a Slack reply, a PR review worker a bot started) gets a quiet stop hook: it refuses no stop and prints nothing. It is known by its launch: `ORCA_BOT_TOOLS_TOKEN` in the hook's environment, or a worker's own launch handle (`ORCA_TERMINAL_HANDLE`, with its `ORCA_AGENT_SESSION_ID`) whose launch dispatch both of Orca's own stores give to a bot. A check past 3 s counts as no bot (`hooks/lib/bot-session.cjs`). Which wins: the quiet hook comes before every `stop-gate.js` rule, SG-WAIT included, also inside a Sanad task. The push guard holds in every session, and a review worker still follows full-pr-review.md and pr-review.md.
- `session-start.js`: the ahead/behind is against upstream and integration, labelled stale when fetch fails. A retired setting still set (`sanad.stopRound`, `sanad.lateCheckLines`, `sanad.outsideList`) gets one line, `Sanad setting sanad.<key> is no longer used: <replacement>.`, once per plugin version; it never blocks ([settings.md](settings.md)).
