# Sanad settings — every setting that remains

The user sets each one with `git config` (in the repository, or `--global` where it says so); the author never does. One line each: the name, its values, the default, what it does. A key not listed here is read by nothing.

## The task and the review

- `sanad.engine` — `claude` or `codex` (any scope) · not set: Step 0 asks once per task · the engine of every new task, said in one line ([engines.md](engines.md)).
- `sanad.quickUpTo` — `none`, `small` or `medium` · `none` · a Small or Medium task up to that size with no risk signal takes the quick lane by itself (no review); Big never does ([loop-rare-cases.md](loop-rare-cases.md), the user's switches).
- `sanad.testsOnlyLane` — `true` · off · a change that touches only tests takes the light path: no places, no second look, no breaks.
- `sanad.designChoice` — `true` · off · on Big, the user picks between the two designs before code, when the pick adds a table, a migration or a worker, or is about twice the other's size.
- `sanad.carryDecision` — `true` · off · an answer the user already gave in this task may close a later note on the same thing (the note check's `SAME` line).
- `sanad.ticketRequired` — `true` or `false` · not set: a commit needs a ticket ID only when the ticket text holds one · `true` asks for an ID on every task; `false` never.
- `sanad.budgetSmall`, `sanad.budgetMedium`, `sanad.budgetBig` — minutes · 20, 40, 75 · the time budget of each size. Shown by `ready`, `pr-body`, and `next` once past it; never enforced: nothing stops at it. The `TASK REPORT:` shows the owner's aims beside the time (Small about 15 minutes of work, Medium 25 to 30, Medium in a risky area 45 to 55, Big 45 to 55 per PR), also never limits.

## Checks and proof

- `sanad.suite` — the full suite command (`--local`) · not set: `task.json`, or `start --suite` · the one full suite run, through the evidence helper.
- `sanad.suiteInCi` — `yes` or `no` (`--local`; only the owner's typed reply, saved by `sanad.mjs ci-answer`; read with `--no-includes`) · not set: the plan asks once "Does this repository's CI run the full test suite on every pull request? yes or no", and the suite runs here once · `yes`: on any size the full suite is left to CI; `no` or anything else: it runs here once ([execution.md](execution.md)).
- `sanad.suiteCi` — the CI job name (`--local`) · not set: `task.json` · the job named on `left to CI: <job name>`.
- `sanad.requiredChecks` — job names, split by commas (`--add` for more) · none: `pr-watch.mjs` needs `--require` · the PR checks that must pass on the final commit.
- `sanad.build` — `"<folder>|<command>"`, one per side (`--add`) · none: `pre-review` lists the build as skipped · each side's build, run by `pre-review` when a changed code file is under that folder (on the second PC, when the task uses it). The plan stop's background build, on one PC only, uses the command the project record saved (`project.mjs`). Both builds hold this PC's heavy-job lock alone (the plan's through `test-machine-lock.mjs run -- <build>`), and both are the build tool's own incremental build.
- `sanad.mechanical` — the path of the project's own check script · none · run by `pre-review` as its mechanical check.
- `sanad.strictEvidence` — `false` · on · `false` turns the missing-evidence rows of the test asserts check into warnings; a tag on no test, or on a skipped test, still fails.
- `sanad.node` — the path of a Node program · the Node that runs Sanad · the Node that runs the package tools in `pre-review`.
- `sanad.localNode` — the path of a Node program · found from the repo's Node version under `~/tools` · the project's Node on this PC.
- `sanad.cores` — a whole number (`--global`) · half of this PC's cores · how many cores a heavy run may use on one PC. Heavy jobs still run one at a time on this PC. The number is handed to test runners and builds as their worker count; on macOS a heavy run also gets background priority.
- `sanad.memoryFloor` — megabytes (`--global`) · 2048 · before a heavy run on one PC, free memory under this floor makes the run hand one worker only to the test runners and builds whose own `CORES` line says so (any other command picks its own worker count), and one line says so; `0` turns the check off. Memory is never limited, only read.
- `sanad.browserSite` — the path of the browser check's site file · `<state>/browser-sites/<repository>-<hash of its git folder>.json` · where the browser check reads its accounts and pages.

## Publishing

- `sanad.integration` — a branch name · not set: the first of `staging`, `develop`, `dev` that exists · the PR base. `integration.mjs save` saves the branch the owner names.
- `sanad.attribution` — `allow` (in one repository, or `--global`) · AI attribution lines are refused · `allow` lets them through the commit and push guards.
- `sanad.lane` — `workflow` · not set · a clone of Sanad itself: a push needs no independent reviewer; the evidence receipt and `GATE: PASS` still hold.

## The second PC (used by default once a task starts; the owner's "not on <host>" keeps a task here)

- `sanad.remoteHost` — an ssh alias (`--global`) · none · where the second PC is. Since 1.6.4 a task uses it by default when it answers; a session with no task, and a bot session, keep their own rules ([remote-host.md](remote-host.md)).
- `sanad.remoteRepo` — the path of this repository's clone there · none · the second PC's clone.
- `sanad.remoteAddress` — an IP address (`--global --add`, one or more) · none · tried when the alias's name does not answer.
- `sanad.remoteNode` — the path of Node there · `node` · the Node that runs Sanad's tools there.
- `sanad.remoteTestEnv` — the path of an env file there · none · given to `dotnet` proof runs there (a database connection).
- `sanad.remoteDbUp`, `sanad.remoteDbContainer` — the start command run there, the container name · none · `remote-preflight.sh --db` starts the database and waits until it is healthy.
- `sanad.remoteDbHeal` — a command run there · none · runs once after a failed database start, then one retry.
- `sanad.remoteAppUp`, `sanad.remoteAppContainer`, `sanad.remoteAppHeal` — the same three for the app (`--app`).
- `sanad.remoteWebUp`, `sanad.remoteWebPorts` — the web server's start command there, its ports (the web port first) · none · `remote-web.sh start` starts the web app for the browser check.
- `sanad.remoteWebCheckPath` — a path that starts with `/` · `/` · the page `remote-web.sh` checks before it says `READY`.
- `sanad.remoteAppRestart` — a command run there · none · makes the app pick up the synced code.

## Retired

These keys are read by nothing. One still set changes nothing and blocks nothing; session start says it once per plugin version:

- `sanad.stopRound` — `Sanad setting sanad.stopRound is no longer used: review rounds now go on until every note is closed.`
- `sanad.lateCheckLines` — `Sanad setting sanad.lateCheckLines is no longer used: the second look no longer waits for check lines.`
- `sanad.outsideList` — `Sanad setting sanad.outsideList is no longer used: items outside the ticket go to the one backlog file.` (`node backlog.mjs path` names that file.)

To clear one: `git config --unset sanad.<key>` (add `--global` where it was set globally).
