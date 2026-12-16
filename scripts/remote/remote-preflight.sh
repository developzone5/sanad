#!/usr/bin/env bash
# remote-preflight.sh — make the remote test machine ready before the task needs it, in one step.
#
# Usage: bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/remote-preflight.sh --connect | [--db] [--app] [--hold <minutes>]
#        bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/remote-preflight.sh --started <label>:<container>... [--hold <minutes>]
#   --connect checks SSH only.
#   --started (remote-services.sh, before a run): only the containers this task recorded (remote-services.mjs names).
#   2026-12-16 (Codex review PR 113, family 16, B1 B2): before a run it starts a recorded container only when it is plainly
#   stopped (exited or created), by its recorded name (docker start <name>); it never runs an Up or Heal command and never
#   opens the container engine. A container that is running but not ready (health starting or unhealthy), restarting,
#   paused, dead or missing, or a git config name other than the recorded one, gives one REFUSED line (exit 9).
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
# APP-DOWN (8), REFUSED (9, --started only), FAILED (1).
# 2026-12-16 (Codex review PR 113, family 16, B9-B12): --db/--app read this work folder's task once at the start
# (remote-services.mjs task) and record each service the moment it is up (remote-services.mjs record), only while the task
# pointer still names that task. No task at the start: nothing is started. A record that fails: FAILED ... not recorded
# (exit 1), never READY.
# 2026-11-09 (LRK-838): the task stopped four times for the remote: its name did not resolve, the
# container app was closed, and the idle-stop stopped MySQL twice between two test runs.
# Env: PREFLIGHT_WAIT_SECONDS (240), PREFLIGHT_STEP_SECONDS (10), PREFLIGHT_HEAL_SECONDS (30),
# PREFLIGHT_HOLD_WAIT_SECONDS (10: how long a hold waits for another hold being written there).
set -uo pipefail

connect_only=0; db=0; app=0; hold=120; started=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --connect) connect_only=1 ;;
    --db) db=1 ;;
    --app) app=1 ;;
    --started) shift; started+=("${1:-}") ;;
    --hold) shift; hold="${1:-}" ;;
    *) echo "FAILED: unknown option $1 (usage: remote-preflight.sh --connect | [--db] [--app] [--hold <minutes>] | --started <label>:<container>... [--hold <minutes>])"; exit 1 ;;
  esac
  shift
done
case "$hold" in ''|*[!0-9]*) echo "FAILED: --hold needs whole minutes"; exit 1 ;; esac
if [ "$connect_only" = 1 ] && { [ "$db" = 1 ] || [ "$app" = 1 ]; }; then
  echo "FAILED: --connect cannot be used with --db or --app"; exit 1
fi
if [ "${#started[@]}" -gt 0 ]; then
  { [ "$connect_only" = 1 ] || [ "$db" = 1 ] || [ "$app" = 1 ]; } && { echo "FAILED: --started cannot be used with --connect, --db or --app"; exit 1; }
  for s in "${started[@]}"; do
    case "$s" in
      db:*|app:*) case "${s#*:}" in ''|*[!A-Za-z0-9_.-]*) echo "FAILED: --started $s: not a plain container name"; exit 1 ;; esac ;;
      *) echo "FAILED: --started needs db:<container> or app:<container>, not $s"; exit 1 ;;
    esac
  done
fi
MAX="${PREFLIGHT_WAIT_SECONDS:-240}"; STEP="${PREFLIGHT_STEP_SECONDS:-10}"

host=$(git config --get sanad.remoteHost || true)
[ -n "$host" ] || { echo "NO-REMOTE: no sanad.remoteHost is set; run locally."; exit 3; }
# 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
# for that task. Without that sentence all work runs on this PC, even when the settings name a second PC." The saved host
# counts only when second-pc.mjs says the owner asked for it in this task; otherwise NO-REMOTE (3: run on this PC).
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
top=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
asked=$(node "$here/second-pc.mjs" host "$top" 2>/dev/null); rc=$?
asked=$(printf '%s' "$asked" | tr -d '\r' | tail -1)
if [ "$rc" -eq 3 ]; then echo "$asked"; exit 3; fi
[ "$rc" -eq 0 ] && [ -n "$asked" ] || { echo "NO-REMOTE: whether the owner asked for the second PC in this task could not be read (node $here/second-pc.mjs host); run on this PC."; exit 3; }
host=$asked

# 2026-12-16 (Codex review PR 113, family 16, B9 B12): the task is read once, here, before anything starts; each service is
# later recorded for this task only. A task that cannot be read: nothing is started, since it could not be recorded.
task_start=""; task_notes=""
if [ "$db" = 1 ] || [ "$app" = 1 ]; then
  task=$(node "$here/remote-services.mjs" task "$top" 2>&1); trc=$?
  task=$(printf '%s' "$task" | tr -d '\r')
  [ "$trc" -eq 0 ] && IFS=$'\t' read -r task_start task_notes <<<"$task"
  [ "$trc" -eq 0 ] && [ -n "$task_start" ] && [ -n "$task_notes" ] || { echo "FAILED: not recorded — the task of this work folder could not be read (${task:-node $here/remote-services.mjs task}), so a service started now would not be recorded for it; nothing was started"; exit 1; }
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
  echo "NOTE: $host answered at $found, not by its name"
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
if [ -z "$version" ] && [ "${#started[@]}" -gt 0 ]; then
  # 2026-12-16 (Codex review PR 113, family 16): before a run, nothing but a stopped recorded container is started.
  echo "DOCKER-DOWN: the container engine on $host does not answer; a run does not open it. Ask the user to open it there."; exit 6
fi
if [ -z "$version" ]; then
  echo "NOTE: the container engine on $host is not running; opening it"
  on 'schtasks /run /tn "Sanad Docker Desktop"' >/dev/null
  version=$(wait_for engine) || { echo "DOCKER-DOWN: the container engine on $host did not start within ${MAX}s. Ask the user to open it there."; exit 6; }
fi

if [ "$db" = 0 ] && [ "$app" = 0 ] && [ "${#started[@]}" -eq 0 ]; then echo "READY $host docker $version"; exit 0; fi

# Each service to bring up: label, its two git config keys, the exit code when it does not come up, and (--started) the
# container name this task recorded.
services=()
[ "$db" = 1 ] && services+=("db:remoteDb:7:DB-DOWN:")
[ "$app" = 1 ] && services+=("app:remoteApp:8:APP-DOWN:")
for s in ${started[@]+"${started[@]}"}; do
  case "$s" in db:*) services+=("db:remoteDb:7:DB-DOWN:${s#db:}") ;; app:*) services+=("app:remoteApp:8:APP-DOWN:${s#app:}") ;; esac
done
for s in "${services[@]}"; do
  IFS=: read -r label key _ _ recorded <<<"$s"
  up=$(git config --get "sanad.${key}Up" || true); name=$(git config --get "sanad.${key}Container" || true)
  if [ -n "$recorded" ]; then
    # 2026-12-16 (Codex review PR 113, family 16, B2): only the container this task recorded, by that exact name.
    [ "$name" = "$recorded" ] || { echo "REFUSED: $recorded is the $label this task started, but sanad.${key}Container now names ${name:-nothing}"; exit 9; }
    continue
  fi
  [ -n "$up" ] && [ -n "$name" ] || { echo "FAILED: --$label needs git config sanad.${key}Up and sanad.${key}Container in this repository"; exit 1; }
  case "$name" in *[!A-Za-z0-9_.-]*) echo "FAILED: sanad.${key}Container must be a plain container name"; exit 1 ;; esac
done

# The hold first, so the idle-stop does not stop what is starting.
# GNU date (Linux, Git Bash) takes -d; macOS date takes -v instead (2026-12-11, the macOS run: an empty hold).
until=$(date -u -d "+${hold} minutes" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v+"${hold}"M +%Y-%m-%dT%H:%M:%SZ)
case "$until" in [0-9][0-9][0-9][0-9]-*) ;; *) echo "FAILED: could not work out the hold time with this system's date command"; exit 1 ;; esac
# 2026-12-15 (owner, 1.5.0 item 37): "before every run on the second PC, the tool ... holds them for the length of the run".
# remote-services.sh now writes this hold before each run, for that run's length. The file is one per machine, so a hold
# is only ever made longer: a later end time already there (another task's, or a longer run's) is kept. Both are UTC in
# the same form (YYYY-MM-DDTHH:MM:SSZ), so the later one is the larger string.
# 2026-12-16 (Codex review PR 113, family 17, B3 B4 B5): the read and the write were two ssh calls with no lock, a failed
# read looked like "no hold" (so a longer hold was cut short), and a failed write still said "held". The hold is now ONE
# command on the second PC (Windows PowerShell there, sent encoded so no quoting is in the way), run under a lock folder
# made with mkdir (%USERPROFILE%\.claude\docker-hold.lock): it reads the time, writes only when the file is missing or
# holds an earlier valid time, reads the write back, and prints one word: HELD <time> (written), KEPT <time> (a later
# valid hold is there; nothing written), BUSY (another hold is being written: tried again for PREFLIGHT_HOLD_WAIT_SECONDS),
# UNREADABLE (the file holds no time; nothing written) or FAILED. Anything but HELD of this time or KEPT of a time not
# earlier than it — an ssh failure included — stops here: nothing is started.
HOLD_PS=$(cat <<'PS'
$ErrorActionPreference = 'Stop'
$u = '@UNTIL@'
$w = 'FAILED'
$mine = $false
$d = $null
try {
  $d = Join-Path $env:USERPROFILE '.claude'
  Set-Location -LiteralPath $d
  cmd.exe /d /c "mkdir docker-hold.lock 2>nul" | Out-Null
  if ($LASTEXITCODE -ne 0) {
    if (Test-Path -LiteralPath (Join-Path $d 'docker-hold.lock')) { $w = 'BUSY' }
  } else {
    $mine = $true
    $f = Join-Path $d 'docker-hold.txt'
    $h = $null
    if (Test-Path -LiteralPath $f) { $h = ([System.IO.File]::ReadAllText($f)).Trim() }
    if ($null -ne $h -and $h -cnotmatch '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$') { $w = 'UNREADABLE' }
    elseif ($null -ne $h -and [string]::CompareOrdinal($h, $u) -ge 0) { $w = 'KEPT ' + $h }
    else {
      [System.IO.File]::WriteAllText($f, $u + "`r`n")
      if (([System.IO.File]::ReadAllText($f)).Trim() -ceq $u) { $w = 'HELD ' + $u }
    }
  }
} catch { $w = 'FAILED' }
if ($mine) { try { Remove-Item -LiteralPath (Join-Path $d 'docker-hold.lock') -Force } catch { $w = 'FAILED' } }
$w
PS
)
hold_failure=""
write_hold() {
  local enc res rc waited=0 wait="${PREFLIGHT_HOLD_WAIT_SECONDS:-10}" kept
  case "$wait" in ''|*[!0-9]*) wait=10 ;; esac
  enc=$(node -e "process.stdout.write(Buffer.from(process.argv[1], 'utf16le').toString('base64'))" "${HOLD_PS//@UNTIL@/$until}" 2>/dev/null)
  case "$enc" in ''|*[!A-Za-z0-9+/=]*) hold_failure="its command could not be made (node)"; return 1 ;; esac
  while :; do
    res=$("${remote_ssh[@]}" "powershell -NoProfile -NonInteractive -EncodedCommand $enc" 2>/dev/null); rc=$?
    res=$(printf '%s' "$res" | tr -d '\r')
    [ "$rc" -eq 0 ] || { hold_failure="ssh ended with exit $rc"; return 1; }
    case "$res" in
      "HELD $until") return 0 ;;
      KEPT\ [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z)
        kept=${res#KEPT }
        [[ "$kept" < "$until" ]] && { hold_failure="it answered $res, earlier than $until"; return 1; }
        until=$kept; return 0 ;;
      BUSY)
        [ "$waited" -lt "$wait" ] || { hold_failure="another hold was being written there for ${wait}s (its lock: %USERPROFILE%\\.claude\\docker-hold.lock; if no run is starting there, remove that folder)"; return 1; }
        sleep 1; waited=$((waited + 1)) ;;
      UNREADABLE) hold_failure="%USERPROFILE%\\.claude\\docker-hold.txt there holds no time it can read"; return 1 ;;
      *) hold_failure="it answered ${res:-nothing}"; return 1 ;;
    esac
  done
}
write_hold || { echo "FAILED: the hold on $host was not written — $hold_failure; nothing was started"; exit 1; }

inspect_service() {
  local snapshot
  snapshot=$(on "docker inspect -f \"{{.State.Status}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}\" $name" | head -1)
  read -r status restarts health <<< "$snapshot"
  st=""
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
  on "$up" >/dev/null
  start=$SECONDS
  while :; do
    inspect_service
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
    name=$recorded; up="docker start $name"
    inspect_service
    if [ -z "$st" ]; then
      case "$status" in
        exited|created)
          echo "NOTE: $name is $(state_text); starting it"
          if ! start_service; then
            echo "$word: $name on $host is $failure. Its last lines:"
            container_logs
            exit "$code"
          fi ;;
        *) echo "REFUSED: $name on $host is $(state_text); before a run only a stopped container this task started is started"; exit 9 ;;
      esac
    fi
    line="$line $label $name $st"
    continue
  fi
  up=$(git config --get "sanad.${key}Up"); name=$(git config --get "sanad.${key}Container")
  inspect_service
  if [ -z "$st" ]; then
    echo "NOTE: $name is $(state_text); starting it"
    if ! start_service && ! heal_service; then
      echo "$word: $name on $host is $failure. Its last lines:"
      container_logs
      exit "$code"
    fi
  fi
  # 2026-12-15 (owner, 1.5.0 item 37): the services that came up for this task are recorded in its notes folder
  # (remote-services.mjs), so remote-services.sh checks them, and starts a stopped one, before every later run there.
  # 2026-12-16 (Codex review PR 113, family 16, B9-B12): each one the moment it is up, with its container name, for the
  # task read at the start only; a record that fails ends here without READY.
  rec=$(node "$here/remote-services.mjs" record "$top" "$task_notes" "$task_start" "$label" "$name" 2>&1); rrc=$?
  if [ "$rrc" -ne 0 ]; then
    echo "FAILED: not recorded — $name on $host is up, but it could not be recorded for this task ($(printf '%s' "$rec" | tr -d '\r' | tail -1))"
    exit 1
  fi
  line="$line $label $name $st"
done
echo "$line (held until $until)"
