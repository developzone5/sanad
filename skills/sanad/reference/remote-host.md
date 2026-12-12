# Work on another PC (remote Orca host)

Read before the first command that runs on another machine through Orca (`--environment <name>`) or SSH. The session that talks to the user watches and approves; the remote runs builds, tests, containers and agents. Per-machine facts (paths, accounts, ports, signed-in tools) live in the project's `memory/`.

## Split every round into parallel parts

A build or fix round with more than one item is split by files into one part per independent item (no fixed cap; "Machine load" in [loop-rare-cases.md](loop-rare-cases.md) applies). Items that share a file go in one part. Each part gets one helper, its own worktree (keep spare worktrees with dependencies installed), its own build output folder and its own brief naming its items and the files it must not touch. Each part follows the **Fast test loop** and is re-checked as soon as it reports (**Review finished parts early**), both in loop-rare-cases.md. When all parts report: one merge, the final checks once on the joined tree, then one re-check of the changed lines. Reviews in a round start together (loop.md Step 3.5). One helper doing a whole list in sequence is the exception, named with its reason.

## Start agents only through the launcher

`bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/orca-launch.sh --engine <claude|codex> --role <role> <environment> <remote-worktree> <remote-brief> ["one-line note"]`

- Remote launches start Claude agents only. Always pass the task's engine: for `codex` the launcher refuses in one line; run that part on this machine.
- Roles set the models: `code` and `risk-review` (Pass A, fresh-eyes) → Opus (newest); `review` (Pass B), `recheck` (changed lines after a fix), `chore` (tests, logs, test data, design comparison) and `tests` (adds tests, no product code) → Sonnet (newest); `judge` → Fable (newest). All at xhigh, `recheck` at high. The launcher checks the terminal banner and prints `MODEL MISMATCH` when the model is wrong.
- A `code` helper builds one part only (code, tests, checks, commit, report) and runs no reviewers. The main session reviews each part as it reports and runs the round of the task's size (loop.md Step 3.5).
- A network drop only pauses a helper. While helpers run, keep `bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/guard-helpers.sh <environment> <list-file>` in the background, one list line per helper (handle, role, worktree, brief, report name). It restarts a helper stopped by a connection error, telling it to continue from its saved work, and ends when every report exists.
- Watch helpers only with the guard; never close a helper whose report does not exist. The guard also restarts a helper stuck on a permission prompt (nobody answers it; Sanad never does), after saving the screen to `<list-file>.stops.log`: read that log after the round and remove the cause.
- One brief file per helper holds its whole task: PR, branch, reports and report path (a guard restart passes only the brief). Write each with the file tool, never a shell heredoc, `printf` or `sed` loop (paths get mangled: `\U`, `\r`, `\E`, a literal `$wt`). Check its path lines by eye, copy it with `scp`; the prompt only points at it. The launcher refuses `$` and backticks.
- If SSH cannot connect, the launcher checks the brief through Orca.
- The launcher starts the prompt with `Engine: Claude (already chosen; do not ask).` and ends it with `Do not push.` It reads the terminal back and prints `LAUNCHED`, `STUCK` (the agent shows a question) or `NOT SEEN` (prompt not echoed yet). Never assume a launch worked; never loop launches in one command.
- Typing into a remote agent terminal may be blocked: close a stuck agent (`orca terminal close --environment <env> --terminal <handle>`) and relaunch it with a fixed brief.
- SSH logins that reset right after the key exchange while Orca still works are a known burst on a Windows remote (`ga_init, unable to resolve user` in `wevtutil qe OpenSSH/Admin /c:4 /rd:true /f:text`); it ends by itself. Do not chase it: keep working through Orca (the guard needs no SSH; read files with an Orca shell) and retry file copies later. ControlMaster does not work in Git Bash, and Windows ssh.exe rejects `Match exec`.

## Join branches with the script

`bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/join-chain.sh <ssh-host> <list-file>` merges a chain of PR branches upward with no agent session; a session starts only for a conflict. Old heads stay in `refs/before-join/<branch>`. Then start the re-check and the full test run together. A fix after a re-check reruns only the touched tests.

## Wait only through the waiter

`bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/wait-files.sh <ssh-host> <remote-file> [<remote-file> ...]` in the foreground, with `WAIT_MAX_SECONDS=540` before it, again after each `TIMEOUT` while helpers work. Never end the turn to wait for helpers; `guard-helpers.sh` stays in the background beside it. It prints `READY` only when every file exists, reports a lost connection without giving up, and stops with `TIMEOUT` after `WAIT_MAX_SECONDS` (default 10800). No hand-written `if exist … & exit` one-liners: cmd folds the `&` into the `if`.

## Builds and containers on the remote

- A host build never writes into a tree a container bind-mounts: send output outside it (.NET: `--artifacts-path <outside folder>`). A worktree no container mounts keeps output inside the repo (some tests find the repo root from the output path). Stale host paths in build folders: with `git config sanad.remoteAppHeal` (`sanad.remoteDbHeal` for the database) set by the user, `remote-preflight.sh` runs that command once after a failed start, retries the start once and prints what ran. No key, no heal.
- Containers start from images already there (`compose up -d --no-build --pull never`); SSH often cannot reach the credential store.
- Start the app stack yourself, without asking, only for real-database tests or the user's browser check: it uses the most memory. The "Sanad Docker Idle Stop" task stops it after `idleMinutes` with no test run and no watched request (`scripts/docker/idle-stop.ps1`, settings `docker-idle.json`, log `docker-idle.log`). A closed desktop container app opens with `schtasks /run /tn "Sanad Docker Desktop"`, also from SSH; do not ask the user. Stop a running stack before a build that needs memory.
- Helper count: measure CPU and free memory after each wave; keep free memory above about 2 GB.
- The guard closes a helper's terminal once its report exists; a finished session left open keeps about 200 MB. Before a new wave, list the remote terminals and close the idle ones.
- After a remote reboot, the container engine and Orca may be off and every remote agent is gone. A desktop app cannot start from SSH: ask the user for that click. Check `git status`, `git log` and the handoff reports before relaunching; resume from commits.
- Copied environment files keep the other machine's paths; fix them per machine before the first start.

## Moving code and publishing

- If git over SSH fails, `git bundle create <file> <base>..<branch>` (always name the branch), copy it, `git bundle verify`, fetch it into a named ref. Compare the fetched tree id with the one the remote tested before reusing its evidence.
- Pushing stays the user's yes after the ship brief, on the machine with the credentials.

## Accounts and models

- A remote Claude may sign in through an environment token that overrides its stored login, billing the token's account. Check with `claude auth status --text` there; never print a token.
- Confirm model and effort from the remote terminal's banner after launch.
- A tool signed in only here (for example Codex) runs here: fetch the remote's commits as a bundle into a local worktree and write its brief with local paths. Copy its report to the remote handoff folder when remote agents need it.

## Remote test machine (builds and tests)

Optional: `git config --global sanad.remoteHost <ssh-alias>` and, per repository, `git config sanad.remoteRepo <path of its clone there>`. These settings only say where the second PC is. Sanad uses it only when the owner asks for it in plain words for this task. Record that ask after `sanad.mjs start`, with the owner's exact typed words: `node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/sanad.mjs remote --repo <repo> --notes <notes> --words "<the owner's exact words>"`. It prints `MODE: two PCs — <host>, asked by the owner for this task`, or `REMOTE: not saved — <why>` (the words do not ask for the second PC, hold "not", are a question, are not the owner's own typed sentences, or came before this task). The ask counts for this task only (`second-pc.json` in its notes folder). Without it every script below prints `NO-REMOTE` and the task runs on this PC. With it, builds, tests and full suites run there. `bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/remote-sync.sh` sends this folder's exact tree (uncommitted work included, no push) as a git bundle and checks it out detached in its own task folder there, `<clone>-sanad-<branch>-<id>` beside the clone (`task-folder.mjs`). Packages install in the task folder once per lock file (`npm ci`, from cache when it can); the clone's packages are never shared. A task folder whose local work folder is gone is removed, one line each. `--project` (the browser-check app) uses the clone itself. It prints `SYNCED <host>:<path> <commit> tree <tree>`, `NO-REMOTE` (run here), `REMOTE-DOWN` (the work runs here, and one line says so) or `REMOTE-DIRTY` (`--project` only: report the changes, never discard). Pre-review runs lint, types, format and the build there first (build per side: `git config --add sanad.build "<folder>|<command>"`). Run each check through the evidence helper, with `ssh` as the spec's `executable` and `<host>`, `cd /d <path>\<subfolder> && <command>` as its `args` ([command-evidence.md](../../gate/reference/command-evidence.md)): the helper binds the run to this task's folder there. A bare `ssh <host> "…"` is a quick look, never evidence. The SSH alias names the machine (`HostName <computer-name>`), not a DHCP IP; when the name stops resolving, `git config --global --add sanad.remoteAddress <ip>` adds an address to try next.

**Ready check at the task's start.** Once the owner asked for the second PC in this task, `bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/remote-preflight.sh [--connect] [--db] [--hold <minutes>]` runs in the background beside routing (loop.md Step 1). The task's start uses `--connect` (answers after the ssh check alone); `--db` belongs to the proof and `--app` to the browser check (`browser-check.mjs run` starts it through `remote-web.sh`, which waits 60 s for the container app and starts nothing without an accounts record). It tries the name, then each `sanad.remoteAddress`; opens the container app through the "Sanad Docker Desktop" task when its engine does not answer. `--db` starts the database with `git config sanad.remoteDbUp '<command run there>'`, waits until `git config sanad.remoteDbContainer <name>` is healthy, and writes `docker-hold.txt` in the remote's Claude folder with an end time (default 120 minutes) that the idle stop honours. It prints `READY <host> docker <version>[ db <name> <state>]`, `NO-REMOTE`, `REMOTE-DOWN` (ask the user), `DOCKER-DOWN` (ask the user to open the app there) or `DB-DOWN` (read the container log).

**One PC is the default.** A task finishes on one PC with no setting. With no `sanad.remoteHost`, with one saved that the owner did not ask for in this task, or when it does not answer and the owner chose "run on this PC", every heavy run Sanad starts uses at most half of this PC's cores, or `git config --global sanad.cores <n>`: the round's checks and tests, pre-review's checks and the proof's old and new copies (`skills/gate/scripts/cores.mjs` holds the run to its first cores; its child processes inherit them). One `MODE:` line at the task's start (`sanad.mjs start`) names the mode (`MODE: one PC — <host> is saved; the owner did not ask for it in this task` when only the setting is there); a held run says `CORES: <run> uses at most <n> of <all> cores`. Which wins: with the second PC asked for in this task and answering, the rules above win. When it does not answer, a check or proof that falls back here is held too.

## Reporting to the user

One short line per remote step (started, done, stuck, lost). A failure is reported with its real output and the next step; ask the user only for what cannot be done remotely (a desktop click, a sign-in, a push).
