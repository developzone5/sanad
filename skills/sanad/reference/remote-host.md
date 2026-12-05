# Work on another PC (remote Orca host)

Read before the first command that runs on another machine through Orca (`--environment <name>`) or SSH. The session that talks to the user stays the watcher and approver; the remote host runs builds, tests, containers and agents. Per-machine facts (paths, accounts, ports, signed-in tools) live in the project's `memory/`, not here.

## Split every round into parallel parts (user rule 2026-10-28)

The remote host is there to work in parallel, not in sequence. Every build or fix round with more than one item is split by files into as many parts as it has independent items (no fixed cap; the load limit in loop-rare-cases.md, "Machine load", applies), one helper each, every helper in its own worktree (keep spare worktrees with dependencies installed, so a part starts at once). Give each part its own brief that names its items and the files it must not touch, and its own build output folder. Items that share a file go in the same part. When all parts report, join them in one merge, run the final checks once on the joined tree, then one re-check of the changed lines. Reviews in a round also start together (loop.md Step 3.5). A single helper doing a whole list one item after another is the exception, named with its reason.

Each part follows the **Fast test loop** and is re-checked as soon as it reports (**Review finished parts early**), both in [loop-rare-cases.md](loop-rare-cases.md), in its own worktree.

## Start agents only through the launcher

`bash ~/.claude/scripts/remote/orca-launch.sh --engine <claude|codex> --role <role> <environment> <remote-worktree> <remote-brief> ["one-line note"]`

- Remote launches start Claude agents only (2026-11-18). Always pass the task's engine: for `codex` the launcher refuses in one line, so a Codex task never gets a Claude agent without the user knowing; run that part on this machine instead.

- Every launch names its role, so the remote uses the same models as Sanad here (user rule 2026-10-29): `code` and `risk-review` (Pass A, fresh-eyes) → Opus (newest); `review` (Pass B), `recheck` (changed lines after a fix), `chore` (tests, logs, test data, design comparison) and `tests` (adds tests, changes no product code) → Sonnet (newest); `judge` → Fable (newest). All at xhigh, except `recheck` at high (2026-11-25). The launcher checks the terminal banner and prints `MODEL MISMATCH` when the model is wrong.
- A `code` helper builds one part only: code, tests, checks, commit, report. It runs no reviewers of its own (user rule 2026-10-29: a helper's own review loop plus the central review doubled every fix's time). The main session reviews each part as it reports and runs the review round of the task's size (loop.md Step 3.5).
- A network drop must only pause a helper (user rule 2026-10-29: "each network stop should not stop"). Whenever helpers run, keep `bash ~/.claude/scripts/remote/guard-helpers.sh <environment> <list-file>` running in the background: a list line per helper (handle, role, worktree, brief, report name). It restarts a helper that stopped on a connection error with a note to continue from its saved work, and ends when every report exists.
- If SSH cannot connect, the launcher checks the brief through Orca instead.
- One brief file per helper, holding its whole task: its PR, branch, reports and report path (user rule 2026-10-31). A guard restart passes only the brief, so a detail that was in the launch note is lost.
- Watch helpers only with the guard: a hand-made wait loop can time out while a helper still works, and closing that helper loses its work. Never close a helper whose report does not exist yet. The guard restarts a helper stuck on a permission prompt; nobody can answer one, and Sanad never answers it for a helper. It first saves the screen to `<list-file>.stops.log`: read that log after the round and remove the cause.
- If SSH logins reset right after the key exchange while the Orca link still works, this is a known burst on a Windows remote (`ga_init, unable to resolve user` in `wevtutil qe OpenSSH/Admin /c:4 /rd:true /f:text`). Seen 3 times, lasting 10–56 minutes, ending by itself; the cause is not proven, and restarting the service and using the full account name did not stop it. Do not chase it: keep working through Orca (the guard reads each helper's screen and needs no SSH while it works; read files with an Orca shell) and retry file copies later. Connection sharing (ControlMaster) does not work in Git Bash, and Windows ssh.exe rejects `Match exec`.

- Write the brief as a file first and copy it to the remote (`scp`); the prompt only points at it. Write every brief with the file tool, one file per brief, never with a shell heredoc, `printf` or `sed` loop: Windows paths mixed with shell variables get mangled (`\U`, `\r`, `\E`, a literal `$wt`). Before copying, check each brief's path lines by eye. The launcher refuses `$` and backticks: a shell variable in a prompt arrives literally and the agent stops to ask which file was meant.
- The launcher starts the prompt with the engine line (`Engine: Claude (already chosen; do not ask).`), so a remote Sanad never opens its engine picker, and ends it with `Do not push.`
- It reads the new terminal back and prints `LAUNCHED`, `STUCK` (the agent is showing a question) or `NOT SEEN` (prompt not echoed yet). Never assume a launch worked; never loop launches in one command.
- Typing into a remote agent terminal may be blocked. A stuck agent is closed (`orca terminal close --environment <env> --terminal <handle>`) and relaunched with a fixed brief.

## Join branches with the script

`bash ~/.claude/scripts/remote/join-chain.sh <ssh-host> <list-file>` merges a chain of PR branches upward in minutes, with no agent session. It stops at a conflict, and only then does a session start, for that join. The old heads stay in `refs/before-join/<branch>`. Right after the join, start the re-check and the full test run together, not one after the other. If a re-check leads to a fix, rerun only the touched tests.

## Wait only through the waiter

`bash ~/.claude/scripts/remote/wait-files.sh <ssh-host> <remote-file> [<remote-file> ...]` in the background. It prints `READY` only when every file exists, reports a lost connection without giving up, and stops with `TIMEOUT` after `WAIT_MAX_SECONDS` (default 10800). Do not hand-write `if exist … & exit` one-liners: cmd folds the `&` into the `if` and the wait ends at once.

## Builds and containers on the remote

- A host build must never write into a tree that a container bind-mounts: send build and test output outside it (for .NET, `--artifacts-path <outside folder>`). A worktree no container mounts keeps its output inside the repo: some tests find the repo root from the build output path and fail with an outside path. Stale host paths in the build folders are healed by a project command, not by a file list on this page: with `git config sanad.remoteAppHeal` set (`sanad.remoteDbHeal` for the database), `remote-preflight.sh` runs that command once after a failed start, tries the start once more and prints what ran. With no key nothing is healed; the user sets the keys.
- Containers start with images already on the machine (`compose up -d --no-build --pull never`); an SSH session often cannot reach the desktop credential store to pull or build.
- The app stack runs only when needed (user rule 2026-10-29, automatic since 2026-10-30): start it yourself, without asking, only for real-database tests or the user's browser check; it is the largest memory user (with it and 4 helpers the remote had 0.5 GB free, without it 5.5 GB). The "Sanad Docker Idle Stop" task then stops the containers after `idleMinutes` with no test run and no watched request (`scripts/docker/idle-stop.ps1`, settings in `docker-idle.json`, log in `docker-idle.log`). When the desktop container app is closed, `schtasks /run /tn "Sanad Docker Desktop"` opens it, also from SSH; do not ask the user. Before a build that needs memory, stop a running stack yourself.
- Helper limit on a strong remote: measure, do not guess. Check CPU and free memory after each wave of helpers; keep free memory above about 2 GB.
- Close finished helpers: the guard closes a helper's terminal once its report exists. A finished session left open keeps about 200 MB (66 left open held 13.5 GB of 23 GB on 2026-10-29 and blocked new helpers). Before a new wave, list the remote terminals and close the idle ones.
- After a remote reboot, the container engine and Orca may be off, and every remote agent is gone. A desktop app cannot be started from SSH: ask the user for that one click. Then check `git status`, `git log` and the handoff reports before relaunching anything; work is resumed from commits, not from memory.
- Copied environment files keep the other machine's paths; fix them per machine before the first start.

## Moving code and publishing

- If git over SSH to the remote fails, move commits with `git bundle create <file> <base>..<branch>` (always name the branch), copy it, `git bundle verify`, then fetch it into a named ref. Compare the fetched tree id with the one the remote tested before reusing its evidence.
- Pushing stays the user's yes after the ship brief, on whichever machine has the credentials.

## Accounts and models

- A remote Claude may sign in through an environment token that overrides its stored login; usage then lands on the token's account. Check with `claude auth status --text` on the remote; never print a token.
- Confirm the model and effort from the remote terminal's banner after launch; a remote default is not proof.
- A tool signed in only on this machine (for example Codex) runs here: fetch the remote's commits as a bundle into a local worktree first, and write its brief with this machine's paths. Its report is copied to the remote handoff folder when remote agents need it.

## Remote test machine (builds and tests)

Optional, per machine and repository: `git config --global sanad.remoteHost <ssh-alias>` and, in each repository, `git config sanad.remoteRepo <path of its clone there>`. With them set, builds, tests and full suites run on that machine (CLAUDE.md "Verify fast"). `bash ~/.claude/scripts/remote/remote-sync.sh` sends this folder's exact tree as a git bundle, including uncommitted work, without a push, and checks it out detached there. It prints `SYNCED <host>:<path> <commit> tree <tree>`, or `NO-REMOTE` (run here), `REMOTE-DOWN` (ask the user before running here) or `REMOTE-DIRTY` (the remote clone has changes: report them, never discard). Then run each command as `ssh <host> "cd /d <path>\<subfolder> && <command>"`, so its output counts as verification. Use an SSH alias that names the machine, not an IP (`HostName <computer-name>`): a DHCP address changes. When the name stops resolving, `git config --global --add sanad.remoteAddress <ip>` gives the scripts an address to try next.

**Ready check at the task's start (2026-11-09).** `bash ~/.claude/scripts/remote/remote-preflight.sh [--connect] [--db] [--hold <minutes>]` runs in the background beside routing (loop.md Step 1). With `--connect` it answers after the ssh check alone: that is the form for the task's start; `--db` belongs to the proof and `--app` to the browser check (`browser-check.mjs run` starts it through `remote-web.sh`, which waits 60 s for the container app, not 240, and starts nothing without an accounts record). It reaches the machine by name, then by each `sanad.remoteAddress`; opens the container app through the "Sanad Docker Desktop" task when its engine does not answer; with `--db`, starts the database with the repository's `git config sanad.remoteDbUp '<command run there>'` and waits until `git config sanad.remoteDbContainer <name>` is healthy. `--db` also writes `docker-hold.txt` in the remote's Claude folder with an end time (default 120 minutes), which the idle-stop task honours, so the database is not stopped between two test runs of one task. It prints `READY <host> docker <version>[ db <name> <state>]`, or `NO-REMOTE`, `REMOTE-DOWN` (ask the user), `DOCKER-DOWN` (ask the user to open the app there) or `DB-DOWN` (read the container log). TUW-238 stopped four times for these: the name, the closed app, and MySQL stopped twice by the idle stop.

**An install's suites (2026-12-04).** With `sanad.remoteHost` set, the background check of `workflow-install.sh` (it starts right after the install's write; `SANAD_INSTALL=whole` runs it before the write, as before 2026-12-05) runs the gate suite on that machine and the hook suite here, at the same time, on a copy of the installed files (`scripts/remote/remote-suites.sh`; no clone is needed there, the files are copied to a scratch folder and removed after). That machine needs Windows, Git for Windows and the same Node version as this one: `git config --global sanad.suitesNode <path of node.exe there>` names a Node that is not on its PATH (the node.exe of a whole Node install, with npm beside it), and `git config --global sanad.suitesDir <folder there>` names the folder for the copy (default: its temp folder). The install holds the machine's test side while the suite runs, so it waits for a proof there, and a proof waits for it. Whatever cannot be done there is one `SUITES: run here — <why>` line, and both suites then run here.

## Reporting to the user

One short line per remote step (started, done, stuck, lost). A remote failure is reported with its real output and the next step; the user is asked only for what cannot be done remotely (a desktop click, a sign-in, a push).
