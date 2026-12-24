#!/usr/bin/env bash
# remote-sync.sh — put exactly the code of this folder on the remote test machine, without a push.
#
# Usage: bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/remote-sync.sh [--project]
#   Optional setting (none set = run everything locally, as before):
#     git config --global sanad.remoteHost <ssh-alias>      the remote test machine
#     git config sanad.remoteRepo <path-on-remote>          this repository's clone there (per repo)
#     git config --global --add sanad.remoteAddress <ip>   tried when the alias's name does not answer
#   The commit here plus every uncommitted, not-ignored change goes over as a git bundle (your index
#   and branch are untouched). 2026-12-06 (owner, part 2): the code goes to THIS work folder's own folder there,
#   beside the clone and named after the branch (task-folder.mjs: <clone>-sanad-<branch>-<id>), made on the first
#   sync; two tasks no longer wait for one clone. A task folder whose work folder here is gone is removed (one line
#   each). --project (the browser-check app, remote-web.sh) checks the exact tree out in the clone itself, which
#   must be clean, as before. Then run builds and tests there as a plain command, judged by its output:
#     ssh <alias> "cd /d <folder-on-remote>\<subfolder> && <command>"
#   2026-12-22 (1.6.5): a task folder that already holds exactly this code, clean, with the current run tools is answered
#   in one connection (sync-look.mjs) and nothing is sent; the task folders of gone work folders wait for the next full sync.
# Prints SYNCED <alias>:<path> <commit> tree <tree> (exit 0), or NO-REMOTE (3: run locally),
# REMOTE-DOWN (4: run on this machine and say so in one line), REMOTE-DIRTY (5), FAILED (1),
# REMOTE-BUSY (11: another task's check or browser-check app uses the folder now; wait or stop it),
# 12 (a service this task started there could not start: one "REMOTE SERVICES: ... the run was not started" line).
# A fetch on the remote that fails is tried once more after 5 s; it prints RETRY: <what> on <alias> (stderr).
# 2026-11-06: the user's desktop ran a full suite at a third of its speed with timeouts: the remote machine first.
# 2026-12-04 (owner): "if the other PC does not answer, the work runs here as today, with one line that says so".
set -uo pipefail

mode=task
case "${1:-}" in --project) mode=project ;; '') ;; *) echo "FAILED: usage: remote-sync.sh [--project]"; exit 1 ;; esac
host=$(git config --get sanad.remoteHost || true)
[ -n "$host" ] || { echo "NO-REMOTE: no sanad.remoteHost is set; run locally."; exit 3; }
top=$(git rev-parse --show-toplevel 2>/dev/null) || { echo "FAILED: not inside a git repository"; exit 1; }
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
# for that task. Without that sentence all work runs on this PC, even when the settings name a second PC." The saved host
# counts only when second-pc.mjs says the owner asked for it in this task; otherwise NO-REMOTE (3: run on this PC).
asked=$(node "$here/second-pc.mjs" host "$top" 2>/dev/null); rc=$?
asked=$(printf '%s' "$asked" | tr -d '\r' | tail -1)
if [ "$rc" -eq 3 ]; then echo "$asked"; exit 3; fi
[ "$rc" -eq 0 ] && [ -n "$asked" ] || { echo "NO-REMOTE: whether the owner asked for the second PC in this task could not be read (node $here/second-pc.mjs host); run on this PC."; exit 3; }
host=$asked
rrepo=$(git -C "$top" config --get sanad.remoteRepo || true)
[ -n "$rrepo" ] || { echo "NO-REMOTE: sanad.remoteHost is $host, but this repository has no sanad.remoteRepo; run locally or set it."; exit 3; }
case "$rrepo" in *[\"\&\|\<\>\^%]*) echo "FAILED: sanad.remoteRepo holds a shell character"; exit 1;; esac
# 2026-12-22 (owner, 1.6.5: "No test may touch the real second PC"): in a test run the ssh and scp on PATH must be stand-ins.
[ -z "${NODE_TEST_CONTEXT:-}" ] || node "$here/second-pc-setup.mjs" real-ssh scp || { echo "NO-REMOTE: a test run never reaches the real second PC; run on this PC."; exit 3; }
# 2026-12-22 (owner, 1.6.5: "Never reuse or overwrite an existing folder"): a clone Sanad made (sanad.remoteMade) holds an id
# of its own in its .git, and every command in it first checks that id: a folder that another repository took over is never
# written to. A clone the owner made has none, and its commands are as before.
inrepo="cd /d \"$rrepo\" && "
made=$(git -C "$top" config --get sanad.remoteMade || true); ours=""
flat_path() { local p=${1//\\//}; printf '%s' "${p%/}"; }
not_ours() {
  node "$here/second-pc-setup.mjs" unseen "$top" >/dev/null 2>&1
  echo "NO-REMOTE: the folder $rrepo on $host is not the one Sanad made for this repository any more, so nothing is written there; run on this PC."
  exit 3
}
if [ -n "$made" ] && [ "$(flat_path "${made%%|*}")" = "$(flat_path "$rrepo")" ]; then
  ours=${made#*|}
  [[ "$ours" =~ ^[0-9a-f]{32,64}$ ]] || not_ours
  inrepo+="(findstr /x /c:\"$ours\" .git\\sanad-clone-id >nul 2>nul || (echo SANAD-NOT-OURS& exit 3)) && "
fi
integ=$(git -C "$top" config --get sanad.integration || echo staging)
target=$rrepo
if [ "$mode" = task ]; then
  where=$(node "$here/task-folder.mjs" where "$top" 2>/dev/null | tr -d '\r')
  IFS=$'\t' read -r tname tdir tmach <<< "$where"
  [ -n "${tdir:-}" ] && [ -n "${tmach:-}" ] || { echo "FAILED: the task folder could not be named (node $here/task-folder.mjs where $top)"; exit 1; }
  case "$tdir$top$tmach" in *[\"\&\|\<\>\^%\`\$\!\;]*) echo "FAILED: the task folder, this folder or this machine's name holds a shell character"; exit 1;; esac
  rnode=$(git -C "$top" config --get sanad.remoteNode || echo node)
  case "$rnode" in *[\"\&\|\<\>\^%]*) echo "FAILED: sanad.remoteNode holds a shell character"; exit 1;; esac
  target=$tdir
fi

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
lock="${SANAD_STATE_DIR:-$HOME/.claude/state}/remote-sync.lock"
# The working tree as git builds it, through a temporary index (the real index is never touched): sets `tree`. 1, with the
# step's name in snap_why, when it cannot be read. A second call reads again only what changed since the first.
tree=""; snap_head=""; snap_why=""
snapshot() {
  local at; at=$(git -C "$top" rev-parse HEAD 2>/dev/null) || at=""
  snap_why=""
  export GIT_INDEX_FILE="$tmp/index"
  if [ -z "$at" ] || [ "$at" != "$snap_head" ]; then git -C "$top" read-tree HEAD || snap_why="read-tree"; fi
  [ -n "$snap_why" ] || git -C "$top" add -A -- . 2>/dev/null || snap_why="could not read the working tree"
  [ -n "$snap_why" ] || tree=$(git -C "$top" write-tree) || snap_why="write-tree"
  unset GIT_INDEX_FILE
  [ -z "$snap_why" ] || { snap_head=""; return 1; }
  snap_head=$at
}

# 2026-12-22 (owner, 1.6.5 addition): "Fewer connections per run on the second PC. … remote-sync.sh first asks, in one
# connection, whether the task folder there already holds exactly this tree, clean, with the current run tools; when it
# does, it prints SYNCED at once and sends nothing; the other steps of a sync share connections wherever one step does not
# need the answer of another. Every check stays". The first connection is that look (sync-look.mjs, sent over its input):
# it also says that the machine answers, and for a full sync whether the base is there (fetched only when it is not). Its
# answer is one line with this look's own random word; without that whole line (`looked` empty) every step below runs in
# its own connection, as before. While another sync from this machine runs there is no look: this one waits for it.
looked=""; l_state=""; l_commit=""; l_fetched=""; l_base=""; l_tools=""; l_end=""
nonce=""; ask=""
rnode=${rnode:-$(git -C "$top" config --get sanad.remoteNode || echo node)}
case "$rnode" in *[\"\&\|\<\>\^%]*) ;; *)
  if [ ! -e "$lock" ] && snapshot 2>/dev/null; then
    l_base=$(git -C "$top" merge-base "origin/$integ" HEAD 2>/dev/null || true)
    IFS=' ' read -r nonce ask <<< "$(node "$here/sync-look.mjs" ask "$mode" "$rrepo" "$target" "${tname:--}" "$tree" "$l_base" 2>/dev/null | tr -d '\r')"
    l_base=""
  fi ;;
esac
look() { # [ssh options]: 0 the look answered in full · 255 no answer from the machine · 1 anything else
  local said rc
  said=$(ssh -o BatchMode=yes -o ConnectTimeout=12 "$@" "$host" "$inrepo\"$rnode\" --input-type=module - $ask" < "$here/sync-look.mjs" 2>/dev/null); rc=$?
  [ "$rc" -ne 255 ] || return 255
  case "$said" in *SANAD-NOT-OURS*) not_ours ;; esac
  IFS=' ' read -r _ _ l_state l_commit l_fetched l_base l_tools l_end <<< "$(printf '%s\n' "$said" | tr -d '\r' | grep "^LOOK $nonce ")"
  if [ "$rc" -eq 0 ] && [ "$l_end" = END ]; then looked=1; return 0; fi
  l_state=""; l_commit=""; l_fetched=""; l_base=""; l_tools=""
  return 1
}

# The machine by its name first, then by each saved address (2026-11-08: the name stopped resolving
# while the address answered): git config --global --add sanad.remoteAddress <ip>.
via=()
reach() { # [ssh options]
  if [ -n "$ask" ]; then look "$@"; case $? in 0) return 0 ;; 255) return 1 ;; esac; fi
  ssh -o BatchMode=yes -o ConnectTimeout=12 "$@" "$host" "echo ok" >/dev/null 2>&1
}
# 2026-12-22 (owner, 1.6.5: "Write the machine's address nowhere"): this script's lines go into logs and records, so they name
# an address only by its place in the saved list; what scp says is shown with every saved address replaced by the host.
addresses=$(git config --get-all sanad.remoteAddress 2>/dev/null || true); via_at=0
copy() { # <scp's words>
  local rc said a
  scp "$@" 2>"$tmp/scp-said"; rc=$?
  said=$(cat "$tmp/scp-said")
  for a in $addresses; do [ "$a" = "$host" ] || said=${said//"$a"/$host}; done
  [ -z "$said" ] || printf '%s\n' "$said" >&2
  return "$rc"
}
if ! reach; then
  found=""
  for a in $addresses; do
    via_at=$((via_at + 1))
    if reach -o "HostName=$a"; then found=$a; break; fi
  done
  [ -n "$found" ] || { echo "REMOTE-DOWN: $host does not answer by name or by any sanad.remoteAddress. Run the work on this machine, and say so in one line."; exit 4; }
  via=(-o "HostName=$found")
fi
ssh_q() { ssh -o BatchMode=yes -o ConnectTimeout=12 ${via[@]+"${via[@]}"} "$host" "$@"; }
# 2026-11-14: "FAILED: git fetch on pc2" stopped a proof, and the same sync a minute later worked. A fetch on
# the test machine gets one more try after a short pause (SANAD_SYNC_RETRY_SECONDS, default 5). RETRY goes to stderr, so a
# caller reading stdout alone still sees FAILED or SYNCED first.
fetch_twice() { # <what, for the RETRY line> <command run there>
  ssh_q "$2" >/dev/null 2>&1 && return 0
  echo "RETRY: $1 on $host" >&2
  sleep "${SANAD_SYNC_RETRY_SECONDS:-5}"
  ssh_q "$2" >/dev/null 2>&1
}

# 2026-11-12: a sync while another task's check runs in the folder, or while another task's browser-check app is
# served from the clone, changes the code under that task: its tests then ran on mixed code and still "passed".
# Refuse, and say who holds it (remote-busy.mjs). This folder's own check or app does not block. A task folder is
# this work folder's alone: only a check in it counts, never the app (2026-12-06).
busy=$(node "$here/remote-busy.mjs" "$top" "$host" "$target" ${tdir:+--checks-only} 2>/dev/null || true)
[ -z "$busy" ] || { echo "REMOTE-BUSY: $busy"; exit 11; }

# 2026-12-15 (owner, 1.5.0 item 37): "before every run on the second PC, the tool checks that the services this task
# started are up, starts the stopped ones, and holds them for the length of the run, by itself. A run never starts against
# a stopped service; if a service cannot be started, the run is not started and one line says which service and why." A
# sync comes right before a run there (a proof, a pre-review, the suite), so it asks remote-services.sh first. Its hold:
# SANAD_SERVICES_HOLD_MINUTES (the caller's run length), else 120 minutes. A service that cannot start stops the sync
# before anything is sent (exit 12): no SYNCED line, so no run starts on it. A task that started no service there pays one
# node call.
# 2026-12-16 (Codex review PR 113, family 17, B13): the length goes on only when the caller gave it; without it
# remote-services.sh holds its default and its line says the run's length was not given (it never claims to cover the run).
hold_args=()
[ -z "${SANAD_SERVICES_HOLD_MINUTES:-}" ] || hold_args=(--hold "$SANAD_SERVICES_HOLD_MINUTES")
svc=$(cd "$top" && "$BASH" "$here/remote-services.sh" ${hold_args[@]+"${hold_args[@]}"} 2>&1); svc_rc=$?
svc=$(printf '%s' "$svc" | tr -d '\r')
[ -z "$svc" ] || printf '%s\n' "$svc"
[ "$svc_rc" -eq 0 ] || exit 12

synced() { # the lines of a finished sync: <the commit there>
  echo "SYNCED $host:$target $1 tree $tree"
  # Read by saved-address.mjs syncedVia, which finds the address in the settings again.
  [ ${#via[@]} -eq 0 ] || echo "VIA saved-address-$via_at (the name $host did not answer; this saved address did)"
  # 1.6.4 item 1 ("test, build and remote-run output goes to a log file; only a short summary comes back"): the run there goes
  # through the evidence helper, whose output stays in its log, never as a bare ssh whose whole output lands in the session.
  echo "Run there only through the evidence helper (its output goes to its log; a short summary comes back), never a bare ssh: ssh $host \"cd /d $target\\<subfolder> && <command>\""
}
# The quick answer: the look found exactly this tree there, and nothing changed here since (the services may have taken
# minutes to start). Nothing is written there, so it needs no lock. The commit named is the one there (same tree).
if [ "$l_state" = same ] && [[ "$l_commit" =~ ^[0-9a-f]{40,64}$ ]]; then
  asked_tree=$tree
  if snapshot && [ "$tree" = "$asked_tree" ]; then synced "$l_commit"; exit 0; fi
fi

# One sync at a time from this machine (2026-11-11: two proofs started together, the server's and the page's,
# shared the bundle's file name and the run ref; one deleted the bundle the other was fetching: "FAILED: fetch
# the bundle"). The second waits for the first. A lock whose process is gone is taken over.
mkdir -p "$(dirname "$lock")"
# 2026-12-11 (owner, PR 1 item 10): "the process that holds a lock touches the lock file every few seconds; a lock not
# touched for 15 seconds is dead. One way on all three systems." The holder touches its lock file every 3 s (below); a waiter
# judges it with hooks/lib/heartbeat.cjs (`fresh`, by the file's age only: bash's own process id is not the one Node sees on
# Windows, so the id is asked here with kill -0). Without Node or the helper (a copy without the hooks), the id alone
# decides, as before.
beat_tool="$here/../../hooks/lib/heartbeat.cjs"
# 2026-12-12 (Codex review PR 109 F28; re-check: the owner check and the removal were still two steps, so a pause between
# them removed a new holder's lock). Each step that acts on the lock as one owner's is now one atomic step:
#   - the beat touches $lock/beat.<its id> with touch -c (never makes a file): in another holder's lock that file does
#     not exist, so nothing there is touched. A waiter judges a holder by its beat file, or by $lock/pid when it has none;
#   - drop_lock renames the whole lock to a name of this process first (one rename), reads the owner in that copy, and
#     removes the copy only when it names the owner expected; another holder's lock is put back under its name.
# Plain bash, mv and touch: the same on Git Bash, macOS and Linux.
stale_owner() { # <owner pid>: 0 when the lock's holder is gone or has not touched it for 15 s
  kill -0 "$1" 2>/dev/null || return 0
  if [ -f "$beat_tool" ] && command -v node >/dev/null 2>&1; then
    local file="$lock/pid"
    [ -e "$lock/beat.$1" ] && file="$lock/beat.$1"
    # 2026-12-20 (owner, 1.6.3): only the word DEAD hands the lock over. A look that fails (Node ends with 1 then too) is
    # no answer: the holder keeps its lock and the next look, 2 s later, asks again.
    [ "$(node "$beat_tool" fresh "$file" 2>/dev/null | tr -d '\r')" = DEAD ] && return 0
  fi
  return 1
}
drop_lock() { # <expected owner, '' = none written>: 0 when the lock was that owner's and is gone
  local grave="$lock.gone.$$.${RANDOM:-0}" tries=0
  # A rename fails while another process has a file of the lock open (Windows): a few more tries.
  until mv "$lock" "$grave" 2>/dev/null; do
    [ -e "$lock" ] || return 1
    tries=$((tries + 1)); [ "$tries" -lt 5 ] || return 1
    sleep 1
  done
  if [ "$(cat "$grave/pid" 2>/dev/null)" = "$1" ]; then rm -rf "$grave"; return 0; fi
  # Another holder's lock: back under its name. A lock made in that instant wins; the moved copy then goes.
  if [ -e "$lock" ] || ! mv "$grave" "$lock" 2>/dev/null; then rm -rf "$grave"; fi
  return 1
}
waited=0
until mkdir "$lock" 2>/dev/null; do
  owner=$(cat "$lock/pid" 2>/dev/null || true)
  if [ -n "$owner" ] && stale_owner "$owner"; then drop_lock "$owner"; continue; fi
  # No owner written yet: its sync is starting. One left that way for a minute was killed there.
  if [ -z "$owner" ] && [ -n "$(find "$lock" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then drop_lock ''; continue; fi
  [ "$waited" -lt 600 ] || { echo "FAILED: another sync from this machine has run for 10 minutes ($lock)"; exit 1; }
  sleep 2; waited=$((waited + 2))
done
: > "$lock/beat.$$"
echo $$ > "$lock/pid"
beat=""
ref=""; box=""   # this run's own reference here, and its own folder of copied files there, while they stand (below)
tidy() {
  [ -z "$ref" ] || git -C "$top" update-ref -d "$ref" 2>/dev/null
  [ -z "$box" ] || ssh_q "rmdir /s /q \"${box//\//\\}\"" </dev/null >/dev/null 2>&1
  [ -z "$beat" ] || kill "$beat" 2>/dev/null
  rm -rf "$tmp"; drop_lock $$ || true
}
trap tidy EXIT
# The beat: touch this sync's own beat file every 3 s while it runs ($$ is this script's id in the subshell too). Its
# output goes nowhere, so a caller that reads this script's output never waits for it.
( while kill -0 $$ 2>/dev/null; do touch -c "$lock/beat.$$" 2>/dev/null; sleep 3; done ) </dev/null >/dev/null 2>&1 &
beat=$!
# The working tree as a commit, read after the wait for the lock.
snapshot || { echo "FAILED: $snap_why"; exit 1; }
head=$(git -C "$top" rev-parse HEAD)
# 2026-12-15 (owner, 1.5.0 item 24): "The snapshot sent to the second PC uses a throwaway identity." The snapshot commit is
# made with this fixed identity, set only for the one commit-tree command below (never in git config), so the owner's
# name is never on it. hooks/precommit-guard.js refuses any commit or push that carries it, so it never lands on the
# owner's branch. The same literal is SNAPSHOT_IDENTITY in second-pc.mjs and precommit-guard.js (checked by a test).
snap_name="sanad-snapshot"; snap_email="sanad-snapshot@invalid"
if [ "$tree" = "$(git -C "$top" rev-parse 'HEAD^{tree}')" ]; then commit=$head
else commit=$(GIT_AUTHOR_NAME="$snap_name" GIT_AUTHOR_EMAIL="$snap_email" GIT_COMMITTER_NAME="$snap_name" GIT_COMMITTER_EMAIL="$snap_email" git -C "$top" commit-tree "$tree" -p "$head" -m "sanad remote run (uncommitted work)") || { echo "FAILED: commit-tree"; exit 1; }; fi
# 2026-12-22 (owner, 1.6.5: "Copy no login, token, credential or env file"): the early check read the folder before the wait
# for the services and the lock, so a file made meanwhile went there. This very commit is checked, by file name and by
# content, before anything of it leaves this PC; only this commit is sent below, from the base on (the whole history without one).
base=$(git -C "$top" merge-base "origin/$integ" "$commit" 2>/dev/null || true)
why=$(node "$here/send-check.mjs" "$top" "$commit" "$head" "${base:-whole}" 2>/dev/null | tr -d '\r' | tail -1)
[ "$why" = OK ] || { echo "NO-REMOTE: this repository is not sent to $host: ${why:-its files could not be checked}; run on this PC."; exit 3; }
# With no look, the clone's own id is asked for once here, so nothing at all is copied to a PC where the clone is another's.
if [ -n "$ours" ] && [ -z "$looked" ]; then
  said=$(ssh_q "${inrepo}echo SANAD-OURS" 2>/dev/null | tr -d '\r' | tail -1)
  case "$said" in SANAD-OURS) ;; SANAD-NOT-OURS) not_ours ;; *) echo "REMOTE-DOWN: $host did not answer which clone $rrepo is. Run the work on this machine, and say so in one line."; exit 4 ;; esac
fi

# The bundle carries only what the clone there lacks.
# Files there that are not in git count too (2026-11-12): the checkout below keeps them, and a leftover
# source or test file is compiled into the run, so the result is not for this folder's code alone.
# A task folder is cleaned by task-folder.mjs instead: only the tool writes there.
if [ "$mode" = project ]; then
  # 2026-12-22 (review of 1.6.5): no answer was read as "clean".
  dirty=$(ssh_q "${inrepo}git status --porcelain" 2>/dev/null | tr -d '\r') || { echo "FAILED: $host did not say whether $rrepo has uncommitted changes"; exit 1; }
  [ -z "$dirty" ] || { echo "REMOTE-DIRTY: $host:$rrepo has uncommitted changes or files that are not in git:"; echo "$dirty" | head -5; exit 5; }
fi
# 2026-12-20 (owner, 1.6.4 item 2): "Copy must be proven. Before any run on pc2, check that pc2 holds exactly the local tree
# (same tree id), including a base commit pc2 does not have yet (send what is missing). If the copy fails or differs, stop
# that run and say so in one line." A bundle from the base on needs the base there; when the second PC does not have it
# (its clone fetched another remote, or the base is not on its origin yet), the bundle starts after the newest commits it does
# have, or carries the whole history when there are none, so the fetch there never fails for a missing base. The tree check below
# still decides (TREE / FAILED).
# 2026-12-24 (owner, 1.6.8 item 1): "look for the base commit there first and fetch only when it is missing; a failed fetch is
# no stop." Every sync fetched the clone's origin first, and one with no way to its origin (no login, no network) stopped it.
starts=""
has_base() { [ "$(ssh_q "${inrepo}git cat-file -t $base" 2>/dev/null | tr -d '\r' | tail -1)" = commit ]; }
if [ -n "$base" ] && [ "$l_base" != "$base" ]; then
  has=""; ! has_base || has=yes
  if [ -z "$has" ] && [ "$l_fetched" != fetched ]; then
    fetch_twice "git fetch" "${inrepo}git fetch -q origin"
    ! has_base || has=yes
  fi
  if [ -z "$has" ]; then
    # 2026-12-23 (1.6.5): a clone there that lacked only the newest commits of the integration branch was sent the whole history, so
    # one old settings file with a password kept all the work on this PC. Its own references, and the newest commits behind them (each
    # may have a commit this PC does not know), name what it holds: of those that are here too, the copy starts after the last commits
    # this one is built on. A clone that is cut short there (shallow) says nothing for certain, so it gets the whole history as before.
    there=$(ssh_q "${inrepo}git rev-parse --is-shallow-repository && git for-each-ref \"--format=%(objectname)\" && git rev-list --all --max-count=5000" 2>/dev/null | tr -d '\r')
    case "$there" in false*)
      starts=$( export GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE="$tmp/no-grafts" GIT_NO_LAZY_FETCH=1
        { echo "$commit"; printf '%s\n' "$there" | grep -E '^[0-9a-f]{40,64}$' | sort -u |
        git -C "$top" cat-file --batch-check='%(objecttype) %(objectname)' 2>/dev/null | sed -n 's/^commit /^/p'; } |
        git -C "$top" rev-list --boundary --stdin 2>/dev/null | sed -n 's/^-//p') ;;
    esac
    # For a clone the owner made, the check above starts after the base. What goes before it is read first too.
    if [ -n "$starts" ]; then
      echo "BASE: $host does not have the base commit ${base:0:12}; the copy sends what comes after the newest commit it has"; what="the commits $host lacks"
    else echo "BASE: $host does not have the base commit ${base:0:12}; the copy sends the whole history it needs"; base=""; what="the whole history"; fi
    why=$(node "$here/send-check.mjs" "$top" "$commit" "$head" "$(printf '%s' "${starts:-whole}" | tr '\n' ',')" 2>/dev/null | tr -d '\r' | tail -1)
    [ "$why" = OK ] || { echo "NO-REMOTE: $what would go to $host, and it is not sent: ${why:-its files could not be checked}; run on this PC."; exit 3; }
  fi
fi
# 2026-12-22 (third review of 1.6.5): every run used one reference name, and a write of it that failed was not seen: the bundle
# then held the commit an earlier run had left under that name, which this run's check for secrets never read. Each run has a
# name of its own, which must not exist yet, and the bundle must hold exactly the checked commit before it goes anywhere.
own_ref="refs/sanad/remote-run-$$-$RANDOM$RANDOM"
git -C "$top" update-ref "$own_ref" "$commit" "" || { echo "FAILED: git could not name the commit to send ($own_ref)"; exit 1; }
ref=$own_ref
range=("$ref")
if [ -n "$starts" ]; then for c in $starts; do range+=("^$c"); done
elif [ -n "$base" ] && [ "$base" != "$commit" ]; then range=("$base..$ref"); fi
bundle=yes
[ -n "$starts" ] || [ "$base" != "$commit" ] || bundle=""   # the commit is already on the integration branch: nothing to send
made=0
[ -z "$bundle" ] || GIT_NO_REPLACE_OBJECTS=1 GIT_GRAFT_FILE="$tmp/no-grafts" git -C "$top" bundle create "$tmp/run.bundle" "${range[@]}" >/dev/null 2>&1 || made=1
git -C "$top" update-ref -d "$ref"; ref=""   # only the bundle's name for the commit
[ "$made" -eq 0 ] || { echo "FAILED: bundle"; exit 1; }
[ -z "$bundle" ] || [ "$(git -C "$top" bundle list-heads "$tmp/run.bundle" 2>/dev/null | tr -d '\r')" = "$commit $own_ref" ] || { echo "FAILED: the bundle does not hold the checked commit $commit, so nothing was sent"; exit 1; }
# 2026-12-24 (owner, 1.6.8 item 2): "after the pack is made and before it is sent, check every file and commit the pack itself
# holds. What cannot be read is not sent." The checks above read what this copy should hold; this one reads what it does hold.
if [ -n "$bundle" ]; then
  why=$(node "$here/send-check.mjs" "$top" "$commit" "$head" "$(printf '%s' "${starts:-${base:-whole}}" | tr '\n' ',')" "$tmp/run.bundle" 2>/dev/null | tr -d '\r' | tail -1)
  [ "$why" = OK ] || { echo "NO-REMOTE: the copy made for $host is not sent: ${why:-what it holds could not be checked}; run on this PC."; exit 3; }
fi
fetch_bundle="git fetch -q -f .git/sanad-run.bundle +$own_ref:refs/sanad/remote-run && del .git\\sanad-run.bundle"
# What the files need there before the next step; empty when nothing was sent.
arrive=""; [ -z "$bundle" ] || arrive="$inrepo$fetch_bundle"
shared=$looked; [ -z "$ours" ] || shared=1   # one copy, and its fetch in one connection with the next step
if [ -n "$shared" ]; then
  # One copy: the bundle, and the run tools when the look found another content there, laid out as they go to .git/.
  mkdir "$tmp/send"
  [ -z "$bundle" ] || mv "$tmp/run.bundle" "$tmp/send/sanad-run.bundle"
  [ "$mode" = project ] || [ "$l_tools" = tools ] || node "$here/sync-look.mjs" stage "$tmp/send" || { echo "FAILED: the run tools could not be read ($here/sync-look.mjs stage)"; exit 1; }
  if [ -z "$(ls -A "$tmp/send")" ]; then :
  elif [ -n "$ours" ]; then
    # 2026-12-22 (third review of 1.6.5): scp cannot ask whose clone it writes to, and minutes can lie between the look and the
    # copy (services start in between): a clone that took the folder's place got the files. They go to a new folder of this
    # run beside the clone, and one command line there enters the clone, asks for its id and only then takes them in: the
    # folder a command line stands in cannot be replaced under it. An id that is not Sanad's leaves the clone as it is.
    # 2026-12-23 (last read of 1.6.5): a folder that already had this name was filled, and removed at the end. It is made there
    # first: mkdir fails when the name is taken, and only a folder this run made is used or removed.
    new_box="$(flat_path "$rrepo")-in-$$-$RANDOM$RANDOM"
    said=$(ssh_q "mkdir \"${new_box//\//\\}\" && echo SANAD-MADE" </dev/null 2>/dev/null | tr -d '\r' | tail -1)
    [ "$said" = SANAD-MADE ] || { echo "FAILED: copy to $host: no new folder for it could be made there"; exit 1; }
    box=$new_box   # from here the end of this script removes it, whatever happens
    ( cd "$tmp/send" && copy -q -r -o BatchMode=yes ${via[@]+"${via[@]}"} * "$host:$box/" ) || { echo "FAILED: copy to $host"; exit 1; }
    box_there=${box//\//\\}
    arrive="$inrepo(if exist \"$box_there\" (xcopy /e /q /y \"$box_there\" .git <nul >nul && rmdir /s /q \"$box_there\"))"
    [ -z "$bundle" ] || arrive+=" && $fetch_bundle"
  else
    ( cd "$tmp/send" && copy -q -r -o BatchMode=yes ${via[@]+"${via[@]}"} * "$host:$rrepo/.git/" ) || { echo "FAILED: copy to $host"; exit 1; }
  fi
elif [ -n "$bundle" ]; then
  copy -q -o BatchMode=yes ${via[@]+"${via[@]}"} "$tmp/run.bundle" "$host:$rrepo/.git/sanad-run.bundle" || { echo "FAILED: copy to $host"; exit 1; }
  fetch_twice "fetch the bundle" "$arrive" || { echo "FAILED: fetch the bundle on $host"; exit 1; }
fi
# After a look: the bundle's fetch and the next step in one connection; that step's output in `out`. The word after the
# fetch says that it worked; without it the fetch gets its one more try, as fetch_twice gives it, and the step follows alone.
# 2026-12-22 (review of 1.6.5): `ended` is that connection's own exit code (pipefail is on, and tr does not fail). A connection
# that was lost after the tree was printed said SYNCED; every path below now also asks for a 0 here.
ended=0
whole_answer() { # the step's own FAILED line stays the reason; a lost connection has none
  [ "$ended" -eq 0 ] || printf '%s\n' "$out" | grep -q '^FAILED' || { echo "FAILED: the connection to $host ended with $ended before its answer was complete"; exit 1; }
  [ "$ended" -eq 0 ] || exit 1
}
with_fetch() { # <command>
  local again
  if [ -n "$arrive" ]; then
    ended=0; out=$(ssh_q "$arrive && echo SANAD-FETCHED && $1" 2>&1 | tr -d '\r') || ended=$?
    if printf '%s\n' "$out" | grep -q '^SANAD-FETCHED'; then box=""; still_ours "$out"; return 0; fi
    still_ours "$out"
    echo "RETRY: fetch the bundle on $host" >&2
    sleep "${SANAD_SYNC_RETRY_SECONDS:-5}"
    again=$(ssh_q "$arrive" 2>&1 | tr -d '\r') || { still_ours "$again"; echo "FAILED: fetch the bundle on $host"; exit 1; }
    box=""
  fi
  ended=0; out=$(ssh_q "$1" 2>&1 | tr -d '\r') || ended=$?
  still_ours "$out"
}
still_ours() { # <what a command there said>: the clone's id was asked for in it, and the answer was another's
  if [ -n "$ours" ] && printf '%s\n' "$1" | grep -q '^SANAD-NOT-OURS'; then not_ours; fi
}
if [ "$mode" = project ]; then
  checkout="${inrepo}git -c advice.detachedHead=false checkout -q --detach $commit"
  if [ -n "$shared" ]; then
    with_fetch "$checkout && git rev-parse HEAD^^{tree}"
    got=$(printf '%s\n' "$out" | grep -E '^[0-9a-f]{40,64}$' | tail -1)
    [ -n "$got" ] || { echo "FAILED: checkout on $host"; exit 1; }
    whole_answer
  else
    ssh_q "$checkout" >/dev/null 2>&1 || { echo "FAILED: checkout on $host"; exit 1; }
    got=$(ssh_q "${inrepo}git rev-parse HEAD^^{tree}" 2>/dev/null | tr -d '\r' | tail -1) || { echo "FAILED: $host did not name the tree of $rrepo"; exit 1; }
  fi
  [ "$got" = "$tree" ] || { echo "FAILED: $host has tree $got, expected $tree"; exit 1; }
else
  # The task folder: made or reused there by task-folder.mjs, run with the pinned Node (one call), its packages linked
  # or installed. Its lines (TASK-FOLDER, PACKAGES, FAILED) are shown; TREE is checked; TASK names the other folders.
  tool="$rrepo/.git/sanad-task-folder.mjs"
  # 2026-12-20 (owner, 1.6.4 item 8): "Start each pc2 job with its whole process tree at above-normal priority." The run
  # tool (raised-run.mjs) and the files it imports go to <clone>/.git/sanad-run/ there, so evidence.mjs and pre-review.mjs
  # can start each run through it. The list is raised-run.mjs raisedTools() (a test keeps the two equal), and
  # bound-run.mjs (1.6.5: evidence.mjs's run in one connection). After a look they went with the bundle, when they changed.
  # scp reads "C:/..." as a host name, so it copies by file name from inside the folder (as the proof does).
  # 2026-12-21 (owner, 1.6.5 item 12): raised-run.mjs and win-command.mjs answer --help through help.mjs (and is-main.mjs).
  if [ -z "$shared" ]; then
    copy -q -o BatchMode=yes ${via[@]+"${via[@]}"} "$here/task-folder.mjs" "$host:$tool" || { echo "FAILED: copy task-folder.mjs to $host"; exit 1; }
    run_dir="$rrepo/.git/sanad-run"
    ssh_q "if not exist \"${run_dir//\//\\}\" mkdir \"${run_dir//\//\\}\"" >/dev/null 2>&1
    ( cd "$here/../../skills/gate/scripts" && copy -q -o BatchMode=yes ${via[@]+"${via[@]}"} raised-run.mjs win-job.mjs help.mjs win-command.mjs git-bash.mjs is-main.mjs bound-run.mjs "$host:$run_dir/" ) || { echo "FAILED: copy the run tools (raised-run.mjs) to $host"; exit 1; }
  fi
  tool_line() { printf '%s' "$inrepo\"$rnode\" \"$tool\" $*"; }
  prepare=$(tool_line prepare --project "\"$rrepo\"" --folder "\"$tdir\"" --name "$tname" --commit "$commit" --owner "\"$top\"" --machine "\"$tmach\"")
  if [ -n "$shared" ]; then with_fetch "$prepare"; else ended=0; out=$(ssh_q "$prepare" 2>&1 | tr -d '\r') || ended=$?; fi
  # 2026-12-22 (third review of 1.6.5): packages that a lock file asks for and that machine cannot install: nothing runs there on
  # what may be the packages of before. The code is fine, so the work runs here (every caller does that on NO-REMOTE).
  if printf '%s\n' "$out" | grep -q '^NOT-INSTALLED$'; then
    printf '%s\n' "$out" | grep -E '^(TASK-FOLDER|PACKAGES)' || true
    why=$(printf '%s\n' "$out" | sed -n 's/^FAILED: //p' | tail -1)
    echo "NO-REMOTE: the packages could not be installed on $host (${why:-no reason given}); run on this PC."
    exit 3
  fi
  printf '%s\n' "$out" | grep -E '^(TASK-FOLDER|PACKAGES|FAILED)' || true
  whole_answer
  got=$(printf '%s\n' "$out" | sed -n 's/^TREE //p' | tail -1)
  [ "$got" = "$tree" ] || { printf '%s\n' "$out" | grep -q '^FAILED' || echo "FAILED: $host:$tdir has tree ${got:-none}, expected $tree"; exit 1; }
fi
synced "$commit"
# 2026-12-06 (owner, part 2): a task folder whose work folder here is gone (or that this work folder left for another
# branch) is removed; only one the tool made, one line each. A removal that fails is said and changes nothing above.
if [ "$mode" = task ]; then
  printf '%s\n' "$out" | node "$here/task-folder.mjs" stale --top "$top" --name "$tname" --machine "$tmach" 2>/dev/null | tr -d '\r' |
  while IFS=$'\t' read -r oname why; do
    case "$oname" in ''|*[!A-Za-z0-9._-]*) continue ;; esac
    said=$(ssh_q "$(tool_line remove --project "\"$rrepo\"" --name "$oname")" 2>&1 < /dev/null | tr -d '\r' | grep -m1 -E '^(REMOVED|FAILED)')
    case "$said" in
      REMOVED*) echo "TASK-FOLDER: removed $host:${said#REMOVED } ($why)" ;;
      *) echo "TASK-FOLDER: not removed $oname on $host ($why): ${said:-no answer}" ;;
    esac
  done
fi
