#!/usr/bin/env bash
# remote-preflight.sh — make the remote test machine ready before the task needs it, in one step.
#
# Usage: bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/remote-preflight.sh --connect | [--db] [--app] [--hold <minutes>]
#        bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/remote-preflight.sh --started [--hold <minutes>] [--task <notes> <startedAt>]
#   --connect checks SSH only.
#   --started (remote-services.sh) takes no names: it reads this task's records itself. 2026-12-16 (family 16, round 2):
#   one complete ssh inspection of exactly the recorded container decides; only exited or created is started (docker
#   start <name>); running with health starting is waited for, or taken at once under SANAD_DB_WATCHED=1 (red-proof's
#   sync). Anything else: one "REMOTE SERVICES: ...; the run was not started" line, non-zero exit.
#   Reaches sanad.remoteHost by name, then by each sanad.remoteAddress; opens the desktop container
#   app through the "Sanad Docker Desktop" task when its engine does not answer; with --db, starts the
#   database and waits until it is healthy. Per repository:
#     git config sanad.remoteDbUp '<command run there that starts the database>'
#     git config sanad.remoteDbContainer <container name>
#     git config sanad.remoteDbHeal '<command run there after a failed start>' (optional)
#   --app does the same for the app (sanad.remoteAppUp, sanad.remoteAppContainer), so a browser check at
#   the end of the task finds it running (2026-11-09: starting it at the end cost about 1.5 minutes).
#   The matching Heal key (sanad.remoteAppHeal for the app) runs once. A successful heal allows one retry.
#   --db or --app also writes a hold (default 120 minutes) that the idle-stop task honours, so the database is
#   not stopped between two test runs of the same task.
# Prints READY <host> ssh, or READY <host> docker <version>[ db <container> <state>][ app <container> <state>]
# (exit 0), or
# NO-REMOTE (3), REMOTE-DOWN (4: ask the user before running here), DOCKER-DOWN (6), DB-DOWN (7),
# APP-DOWN (8), refused (9, --started only), FAILED (1).
# 2026-12-16 (Codex review PR 113, family 16): --db/--app record each service the moment it is up, for the task read at
# the start, only while its pointer still names it; a record that fails: FAILED ... not recorded (exit 1), never READY.
# 2026-11-09 (LRK-838): the task stopped four times for the remote: its name did not resolve, the
# container app was closed, and the idle-stop stopped MySQL twice between two test runs.
# Env: PREFLIGHT_WAIT_SECONDS (240), PREFLIGHT_STEP_SECONDS (10), PREFLIGHT_HEAL_SECONDS (30),
# PREFLIGHT_HOLD_WAIT_SECONDS (10: how long a hold waits for another hold being written there).
set -uo pipefail

connect_only=0; db=0; app=0; hold=120; started=0; said=""; names_text=""; was=(); bound=0; bound_notes=""; bound_start=""
# --started: every non-zero exit ends with one REMOTE SERVICES stop line (stop, or this trap).
stop() { said=1; echo "REMOTE SERVICES: $1; the run was not started"; exit "$2"; }
on_exit() {
  local rc=$? why
  [ "$started" = 1 ] && [ "$rc" -ne 0 ] && [ -z "$said" ] || return 0
  case "$rc" in 3) why="NO-REMOTE: the second PC is not to be used in this task" ;; 4) why="REMOTE-DOWN: the second PC does not answer" ;;
    6) why="DOCKER-DOWN: its container engine does not answer" ;; *) why="remote-preflight.sh ended with exit $rc" ;; esac
  echo "REMOTE SERVICES: ${names_text:-the services this task started} could not be checked — $why; the run was not started"
}
trap on_exit EXIT
while [ "$#" -gt 0 ]; do
  case "$1" in
    --connect) connect_only=1 ;;
    --db) db=1 ;;
    --app) app=1 ;;
    --started) started=1 ;;
    --hold) shift; hold="${1:-}" ;;
    --task) bound=1; bound_notes="${2:-}"; bound_start="${3:-}"; shift 2 || { echo "FAILED: --task needs <notes folder> <startedAt>"; exit 1; } ;;
    *) echo "FAILED: unknown option $1 (usage: remote-preflight.sh --connect | [--db] [--app] [--hold <minutes>] | --started [--hold <minutes>] [--task <notes folder> <startedAt>])"; exit 1 ;;
  esac
  shift
done
case "$hold" in ''|*[!0-9]*) echo "FAILED: --hold needs whole minutes"; exit 1 ;; esac
case "$bound$started" in 0?|11) ;; *) echo "FAILED: --task is used with --started only"; exit 1 ;; esac
[ "$bound" = 0 ] || { [ -n "$bound_notes" ] && [ -n "$bound_start" ]; } || { echo "FAILED: --task needs <notes folder> <startedAt>"; exit 1; }
case "$connect_only$db$app$started" in 1000|0001|0[01][01]0) ;; *) echo "FAILED: --connect and --started are each used alone (or with --hold)"; exit 1 ;; esac
MAX="${PREFLIGHT_WAIT_SECONDS:-240}"; STEP="${PREFLIGHT_STEP_SECONDS:-10}"

host=$(git config --get sanad.remoteHost || true)
[ -n "$host" ] || { echo "NO-REMOTE: no sanad.remoteHost is set; run locally."; exit 3; }
# 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
# for that task. Without that sentence all work runs on this PC, even when the settings name a second PC." The saved host
# counts only when second-pc.mjs says the owner asked for it in this task; otherwise NO-REMOTE (3: run on this PC).
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
top=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
# 2026-12-16 (Codex review PR 113, family 16, B9 B12; round 2: preflight:81): the task is read once, here, BEFORE the
# owner's ask is checked; each service is later recorded, or read, for this task only, while the pointer still names it.
# A task that cannot be read: nothing is started.
task_start=""; task_notes=""; trc=1
# 2026-12-16 (Codex review PR 113, family 16, round 4): --started --task <notes> <startedAt> is the task the run was
# bound to (evidence.mjs, through remote-services.sh), never the one the folder's pointer names now; `names` below answers
# only while the pointer still names that very task.
if [ "$bound" = 1 ]; then task_notes="$bound_notes"; task_start="$bound_start"; trc=0
elif [ "$db$app$started" != 000 ]; then
  task=$(node "$here/remote-services.mjs" task "$top"); trc=$?
  [ "$trc" -eq 0 ] && IFS=$'\t' read -r task_start task_notes <<<"${task%$'\r'}"
fi
asked=$(node "$here/second-pc.mjs" host "$top" 2>/dev/null); rc=$?
asked=$(printf '%s' "$asked" | tr -d '\r' | tail -1)
if [ "$rc" -eq 3 ]; then echo "$asked"; exit 3; fi
[ "$rc" -eq 0 ] && [ -n "$asked" ] || { echo "NO-REMOTE: whether the owner asked for the second PC in this task could not be read (node $here/second-pc.mjs host); run on this PC."; exit 3; }
host=$asked
# 2026-12-22 (owner, 1.6.5: "No test may touch the real second PC"): in a test run the ssh on PATH must be a stand-in.
[ -z "${NODE_TEST_CONTEXT:-}" ] || node "$here/second-pc-setup.mjs" real-ssh ssh || { echo "NO-REMOTE: a test run never reaches the real second PC; run on this PC."; exit 3; }
if [ "$db$app$started" != 000 ] && { [ "$trc" -ne 0 ] || [ -z "$task_start" ] || [ -z "$task_notes" ]; }; then
  echo "FAILED: not recorded — the task of this work folder could not be read (node $here/remote-services.mjs task), so a service started now would not be recorded for it; nothing was started"; exit 1
fi
pairs=()
if [ "$started" = 1 ]; then
  recs=$(node "$here/remote-services.mjs" names "$top" "$task_notes" "$task_start" "$host"); nrc=$?
  [ "$nrc" -eq 0 ] && [ -n "$recs" ] || stop "the services this task started on $host could not be read for certain (remote-services.mjs names: exit $nrc, or no record)" 9
  while read -r l n; do pairs+=("$l:$n"); names_text="${names_text:+$names_text, }$n"; done <<<"${recs//$'\r'/}"
fi

via=()
reach() { ssh -o BatchMode=yes -o ConnectTimeout=12 "$@" "$host" "echo ok" >/dev/null 2>&1; }
if ! reach; then
  found=""
  for a in $(git config --get-all sanad.remoteAddress 2>/dev/null); do
    if reach -o "HostName=$a"; then found=$a; break; fi
  done
  [ -n "$found" ] || { echo "REMOTE-DOWN: $host does not answer by name or by any sanad.remoteAddress. Ask the user before running on this machine."; exit 4; }
  via=(-o "HostName=$found")
  # 2026-12-22 (owner, 1.6.5: "Write the machine's address nowhere"): this line goes into logs, so it does not name it.
  echo "NOTE: $host answered at a saved address (sanad.remoteAddress), not by its name"
fi
if [ "$connect_only" = 1 ]; then echo "READY $host ssh"; exit 0; fi

remote_ssh=(ssh -o BatchMode=yes -o ConnectTimeout=12 ${via[@]+"${via[@]}"} "$host")
on() { "${remote_ssh[@]}" "$@" 2>/dev/null | tr -d '\r'; }

# Waits until `$1` (a function) prints a ready word, or the time is up.
wait_for() {
  local start=$SECONDS
  while :; do
    out=$("$1")
    [ -n "$out" ] && { echo "$out"; return 0; }
    [ $((SECONDS - start)) -ge "$MAX" ] && return 1
    sleep "$STEP"
  done
}

engine() { on 'docker info --format "{{.ServerVersion}}"' | grep -E '^[0-9]+\.' | head -1; }
version=$(engine)
if [ -z "$version" ] && [ "$started" = 1 ]; then
  # 2026-12-16 (Codex review PR 113, family 16): before a run, nothing but a stopped recorded container is started.
  echo "DOCKER-DOWN: the container engine on $host does not answer; a run does not open it. Ask the user to open it there."; exit 6
fi
if [ -z "$version" ]; then
  echo "NOTE: the container engine on $host is not running; opening it"
  on 'schtasks /run /tn "Sanad Docker Desktop"' >/dev/null
  version=$(wait_for engine) || { echo "DOCKER-DOWN: the container engine on $host did not start within ${MAX}s. Ask the user to open it there."; exit 6; }
fi

if [ "$db$app$started" = 000 ]; then echo "READY $host docker $version"; exit 0; fi

# Each service to bring up: label, its two git config keys, the exit code when it does not come up, and (--started) the
# container name this task recorded.
services=()
[ "$db" = 1 ] && services+=("db:remoteDb:7:DB-DOWN:")
[ "$app" = 1 ] && services+=("app:remoteApp:8:APP-DOWN:")
for s in ${pairs[@]+"${pairs[@]}"}; do
  case "$s" in db:?*) services+=("db:remoteDb:7:DB-DOWN:${s#db:}") ;; app:?*) services+=("app:remoteApp:8:APP-DOWN:${s#app:}") ;; *) stop "a record of this task names no service: $s" 9 ;; esac
done
for s in "${services[@]}"; do
  IFS=: read -r label key _ _ recorded <<<"$s"
  up=$(git config --get "sanad.${key}Up" || true); name=$(git config --get "sanad.${key}Container" || true)
  if [ -n "$recorded" ]; then
    # 2026-12-16 (Codex review PR 113, family 16, B2): only the container this task recorded, by that exact name.
    [ "$name" = "$recorded" ] || stop "$recorded is the $label this task started, but sanad.${key}Container now names ${name:-nothing}" 9
    continue
  fi
  [ -n "$up" ] && [ -n "$name" ] || { echo "FAILED: --$label needs git config sanad.${key}Up and sanad.${key}Container in this repository"; exit 1; }
  case "$name" in *[!A-Za-z0-9_.-]*) echo "FAILED: sanad.${key}Container must be a plain container name"; exit 1 ;; esac
done

# The hold first, so the idle-stop does not stop what is starting.
# GNU date (Linux, Git Bash) takes -d; macOS date takes -v instead (2026-12-11, the macOS run: an empty hold).
hold_until() {
  until=$(date -u -d "+${hold} minutes" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v+"${hold}"M +%Y-%m-%dT%H:%M:%SZ)
  case "$until" in [0-9][0-9][0-9][0-9]-*) ;; *) echo "FAILED: could not work out the hold time with this system's date command"; exit 1 ;; esac
}
hold_until
# 2026-12-15 (owner, 1.5.0 item 37): "before every run on the second PC, the tool ... holds them for the length of the run".
# remote-services.sh now writes this hold before each run, for that run's length. The file is one per machine, so a hold
# is only ever made longer: a later end time already there (another task's, or a longer run's) is kept. Both are UTC in
# the same form (YYYY-MM-DDTHH:MM:SSZ), so the later one is the larger string.
# 2026-12-16 (Codex review PR 113, family 17): the hold is ONE encoded PowerShell command there, under the lock folder
# %USERPROFILE%\.claude\docker-hold.lock. It writes only over a missing or earlier real time (ParseExact: 2099-02-30 is
# none), through a temp file and [IO.File]::Replace, and prints one word: HELD/KEPT <time>, BUSY (tried again for
# PREFLIGHT_HOLD_WAIT_SECONDS), UNREADABLE or FAILED. Anything else, an ssh failure or a stray CR refuses. The holder
# writes "<time 60 s ahead> <PID>" in the lock's owner file (CreateNew); a lock past its time whose PID is gone, or with no
# owner for a minute, is taken over in place, never removed by hand. The hold is written again right before READY.
HOLD_PS=$(cat <<'PS'
$ErrorActionPreference = 'Stop'
$u = '@UNTIL@'
$w = 'FAILED'
$mine = $false
$d = $null
$t = $null
function Test-Time($s) {
  try { [void][datetime]::ParseExact($s, 'yyyy-MM-ddTHH:mm:ssZ', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal) } catch { return $false }
  return $s -cmatch '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$'
}
try {
  if (-not (Test-Time $u)) { throw 'no time' }
  $d = Join-Path $env:USERPROFILE '.claude'
  Set-Location -LiteralPath $d
  $k = Join-Path $d 'docker-hold.lock'; $o = Join-Path $k 'owner'
  cmd.exe /d /c "mkdir docker-hold.lock 2>nul" | Out-Null
  $take = $LASTEXITCODE -eq 0
  if (-not $take -and (Test-Path -LiteralPath $k)) {
    $old = $null; try { $old = [System.IO.File]::ReadAllText($o) } catch { }
    if ($null -eq $old) { $take = (Get-Item -LiteralPath $k).LastWriteTimeUtc -lt [datetime]::UtcNow.AddSeconds(-60) }
    else {
      $p = $old -split ' '; $x = $null
      try { $x = [datetime]::ParseExact($p[0], 'yyyy-MM-ddTHH:mm:ssZ', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal) } catch { }
      if (($null -eq $x -or $x -lt [datetime]::UtcNow) -and -not ($p[1] -match '^[0-9]+$' -and (Get-Process -Id $p[1] -ErrorAction SilentlyContinue))) {
        try { [System.IO.File]::Move($o, "$o.$PID"); if ([System.IO.File]::ReadAllText("$o.$PID") -ceq $old) { Remove-Item -LiteralPath "$o.$PID"; $take = $true } else { [System.IO.File]::Move("$o.$PID", $o) } } catch { }
      }
    }
  }
  if ($take) { try { $s = [System.IO.File]::Open($o, [System.IO.FileMode]::CreateNew); $b = [Text.Encoding]::ASCII.GetBytes([datetime]::UtcNow.AddSeconds(60).ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture) + ' ' + $PID); $s.Write($b, 0, $b.Length); $s.Close(); $mine = $true } catch { } }
  if (-not $mine) {
    if (Test-Path -LiteralPath $k) { $w = 'BUSY' }
  } else {
    $f = Join-Path $d 'docker-hold.txt'
    $h = $null
    if (Test-Path -LiteralPath $f) { $h = ([System.IO.File]::ReadAllText($f)).Trim() }
    if ($null -ne $h -and -not (Test-Time $h)) { $w = 'UNREADABLE' }
    elseif ($null -ne $h -and [string]::CompareOrdinal($h, $u) -ge 0) { $w = 'KEPT ' + $h }
    else {
      $t = $f + '.tmp'
      [System.IO.File]::WriteAllText($t, $u + "`r`n")
      if (Test-Path -LiteralPath $f) { [System.IO.File]::Replace($t, $f, [NullString]::Value) } else { [System.IO.File]::Move($t, $f) }
      if (([System.IO.File]::ReadAllText($f)).Trim() -ceq $u) { $w = 'HELD ' + $u }
    }
  }
} catch { $w = 'FAILED'; if ($t) { Remove-Item -LiteralPath $t -Force -ErrorAction SilentlyContinue } }
if ($mine) { try { Remove-Item -LiteralPath $o -Force; Remove-Item -LiteralPath $k -Force } catch { $w = 'FAILED' } }
$w
PS
)
hold_failure=""; hold_out="${TMPDIR:-/tmp}/sanad-hold.$$"
write_hold() {
  local enc res rc waited=0 wait="${PREFLIGHT_HOLD_WAIT_SECONDS:-10}" kept
  case "$wait" in ''|*[!0-9]*) wait=10 ;; esac
  enc=$(node -e "process.stdout.write(Buffer.from(process.argv[1], 'utf16le').toString('base64'))" "${HOLD_PS//@UNTIL@/$until}" 2>/dev/null)
  case "$enc" in ''|*[!A-Za-z0-9+/=]*) hold_failure="its command could not be made (node)"; return 1 ;; esac
  while :; do
    # Through a file: Git Bash's $(...) drops a CR before each LF, so only the file has the exact bytes.
    "${remote_ssh[@]}" "powershell -NoProfile -NonInteractive -EncodedCommand $enc" >"$hold_out" 2>/dev/null; rc=$?
    res=""; IFS= read -r -d '' res <"$hold_out"; rm -f "$hold_out"; res=${res%$'\n'}; res=${res%$'\r'}
    [ "$rc" -eq 0 ] || { hold_failure="ssh ended with exit $rc"; return 1; }
    case "$res" in
      "HELD $until") return 0 ;;
      KEPT\ [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z)
        kept=${res#KEPT }
        [[ "$kept" < "$until" ]] && { hold_failure="it answered $res, earlier than $until"; return 1; }
        until=$kept; return 0 ;;
      BUSY)
        [ "$waited" -lt "$wait" ] || { hold_failure="another hold was being written there for ${wait}s (its lock clears itself a minute after its holder is gone; try again then)"; return 1; }
        sleep 1; waited=$((waited + 1)) ;;
      UNREADABLE) hold_failure="%USERPROFILE%\\.claude\\docker-hold.txt there holds no time it can read"; return 1 ;;
      *) hold_failure="it answered ${res:-nothing}"; return 1 ;;
    esac
  done
}
write_hold || { echo "FAILED: the hold on $host was not written — $hold_failure; nothing was started"; exit 1; }

# A recorded container (--started): one ssh call that exits 0 with one line naming exactly "/<name>" and every field, or
# it returns 1 (nothing counts). Others: as before.
inspect_service() {
  local snapshot rc=0 seen extra
  st=""
  if [ -n "$recorded" ]; then
    snapshot=$("${remote_ssh[@]}" "docker inspect --type container -f \"{{.Name}} {{.State.Status}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}\" $name" 2>/dev/null) || rc=$?
    snapshot=${snapshot%$'\r'}
    read -r seen status restarts health extra <<< "$snapshot"
    [ "$rc" -eq 0 ] && [ "$seen" = "/$name" ] && [ -n "$health" ] && [ -z "$extra" ] && [[ "$restarts" =~ ^[0-9]+$ ]] && [[ "$snapshot" != *[$'\r\n']* ]] || { status=""; return 1; }
  else
    snapshot=$(on "docker inspect -f \"{{.State.Status}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}\" $name" | head -1)
    read -r status restarts health <<< "$snapshot"
  fi
  case "$status:$health" in running:healthy) st=healthy ;; running:-) st=running ;; esac
}

state_text() {
  printf '%s' "${status:-missing}"
  case "$health" in ''|-) ;; *) printf ' (health %s)' "$health" ;; esac
}

container_logs() {
  "${remote_ssh[@]}" "docker logs --tail 20 $name" 2>&1 | tr -d '\r' | tail -20 | sed 's/^/  /'
}

start_service() {
  local start previous=$restarts stalled=0
  [ "${live:-0}" = 1 ] || on "$up" >/dev/null
  start=$SECONDS
  while :; do
    inspect_service || { failure="no complete answer about exactly that container"; return 1; }
    if [[ "$restarts" =~ ^[0-9]+$ ]]; then
      if [[ "$previous" =~ ^[0-9]+$ ]] && [ "$restarts" -gt "$previous" ]; then
        failure="$(state_text); restart count grew from $previous to $restarts"
        return 1
      fi
      previous=$restarts
    fi
    [ -z "$st" ] || return 0
    case "$status" in exited|dead|restarting) stalled=$((stalled + 1)) ;; *) stalled=0 ;; esac
    if [ "$stalled" -ge 2 ]; then failure="$(state_text) on two polls"; return 1; fi
    if [ $((SECONDS - start)) -ge "$MAX" ]; then failure="$(state_text) after ${MAX}s"; return 1; fi
    sleep "$STEP"
  done
}

heal_service() {
  local heal_key="sanad.${key}Heal" heal heal_max="${PREFLIGHT_HEAL_SECONDS:-30}" heal_code
  heal=$(git config --local --get "$heal_key" 2>/dev/null || true)
  [ -n "$heal" ] || return 1
  if ! [[ "$heal_max" =~ ^[1-9][0-9]*$ ]]; then
    failure="$failure; PREFLIGHT_HEAL_SECONDS needs positive whole seconds"
    return 1
  fi
  echo "NOTE: $name on $host is $failure. Its last lines:"
  container_logs
  echo "NOTE: running $heal_key once for $name on $host"
  # timeout is GNU coreutils and not on macOS (2026-12-11, the macOS run: exit 127): gtimeout (Homebrew coreutils),
  # else perl's alarm, whose stop is exit 142.
  if command -v timeout >/dev/null 2>&1; then timeout -k 2 -- "$heal_max" "${remote_ssh[@]}" "$heal" >/dev/null 2>&1
  elif command -v gtimeout >/dev/null 2>&1; then gtimeout -k 2 -- "$heal_max" "${remote_ssh[@]}" "$heal" >/dev/null 2>&1
  else perl -e 'alarm shift; exec @ARGV or exit 127' "$heal_max" "${remote_ssh[@]}" "$heal" >/dev/null 2>&1; fi
  heal_code=$?
  [ "$heal_code" = 142 ] && heal_code=124
  case "$heal_code" in
    0) inspect_service; start_service ;;
    124|137) failure="$failure; heal timed out after ${heal_max}s"; return 1 ;;
    *) failure="$failure; heal failed (exit $heal_code)"; return 1 ;;
  esac
}

line="READY $host docker $version"
for s in "${services[@]}"; do
  IFS=: read -r label key code word recorded <<<"$s"
  if [ -n "$recorded" ]; then
    # --started: the recorded container by its name. Up or ready: nothing to do. Plainly stopped (exited, created): docker
    # start of that one container, no Heal after it. Any other state: refused, nothing done to it.
    # Round 4 (Codex review PR 113): running with health "starting" is never started again. Where red-proof's own --db run
    # watches it (SANAD_DB_WATCHED=1, its sync only) it is taken at once, so the green run overlaps the start as on main;
    # elsewhere it is waited for within --db's PREFLIGHT_WAIT_SECONDS. Unhealthy, restarting, paused or missing refuses.
    name=$recorded; up="docker start $name"
    inspect_service || stop "$name on $host could not be inspected as exactly that container (missing there, or no complete answer)" 9
    [ "$status:$health:${SANAD_DB_WATCHED:-}" = running:starting:1 ] && st=starting
    if [ -z "$st" ]; then
      case "$status:$health" in
        exited:*|created:*) live=0; echo "NOTE: $name is $(state_text); starting it"; was+=("REMOTE SERVICES: $name was $(state_text); started before the run") ;;
        running:starting) live=1; echo "NOTE: $name is $(state_text); waiting for it" ;;
        *) stop "$name on $host is $(state_text); before a run only a stopped container this task started is started" 9 ;;
      esac
      start_service || { said=1; echo "REMOTE SERVICES: $name could not start — it is $failure; the run was not started"; echo "Its last lines:"; container_logs; exit "$code"; }
    fi
    line="$line $label $name $st"
    continue
  fi
  up=$(git config --get "sanad.${key}Up"); name=$(git config --get "sanad.${key}Container")
  inspect_service
  if [ -z "$st" ]; then
    # 2026-12-16 round 2 (family 16, red-proof B13): one that is already running (health starting or unhealthy),
    # restarting or paused was not started by this run: it is only waited for, never restarted by Up or Heal.
    case "$status" in running|restarting|paused) live=1; echo "NOTE: $name is $(state_text); waiting for it" ;; *) live=0; echo "NOTE: $name is $(state_text); starting it" ;; esac
    if ! start_service && { [ "$live" = 1 ] || ! heal_service; }; then
      echo "$word: $name on $host is $failure. Its last lines:"
      container_logs
      exit "$code"
    fi
  fi
  # 2026-12-15 (owner, 1.5.0 item 37): the services that came up for this task are recorded in its notes folder
  # (remote-services.mjs), so remote-services.sh checks them, and starts a stopped one, before every later run there.
  # 2026-12-16 (Codex review PR 113, family 16, B9-B12): each one the moment it is up, with its container name, for the
  # task read at the start only; a record that fails ends here without READY.
  node "$here/remote-services.mjs" record "$top" "$task_notes" "$task_start" "$host" "$label" "$name" >/dev/null || { echo "FAILED: not recorded — $name on $host is up, but it could not be recorded for this task (the line above)"; exit 1; }
  line="$line $label $name $st"
done
hold_until
write_hold || { echo "FAILED: the hold on $host was not written again right before READY — $hold_failure"; exit 1; }
if [ "$started" = 0 ]; then echo "$line (held until $until)"; exit 0; fi
printf '%s\n' ${was[@]+"${was[@]}"}
echo "REMOTE SERVICES: up — ${line#READY } (held until $until)"
