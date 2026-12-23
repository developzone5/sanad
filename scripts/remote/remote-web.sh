#!/usr/bin/env bash
# remote-web.sh — the app for a browser check, in one step: this folder's code on the test machine, its
# app and web server running there, and their ports on this machine's localhost. And one step to stop it.
#
# Usage: bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/remote-web.sh start [--hold <minutes>] | stop | status
#   Per repository (the test machine runs Windows, as for remote-sync.sh):
#     git config sanad.remoteWebUp '<command run there: starts the web server and stays in the foreground>'
#     git config sanad.remoteWebPorts '<web port> [more ports]'   linked to localhost here; the first is the web server's
#     git config sanad.remoteWebCheckPath '/ready'                optional: check this path (default /)
#     git config sanad.remoteAppRestart '<command run there>'      optional: the app picks up the synced code
#   start  1. stops the web server and the link an earlier start left — only its own, by the ids it saved
#          2. refuses a port another process holds (there or here): PORT-BUSY, ask the user
#          3. remote-sync.sh (this folder's exact code), the app restart, remote-preflight.sh (--app when
#             sanad.remoteAppUp is set, --db when sanad.remoteDbUp is set)
#          4. starts the web server there and waits for HTTP 2xx or 3xx over the link
#   stop   stops that web server and the link. Run it when the user reports the browser check.
#   status what a start left, and whether it still runs.
# Prints READY http://localhost:<port> … (exit 0), STOPPED, or NO-REMOTE (3), REMOTE-DOWN (4), PORT-BUSY (9),
# WEB-DOWN or WEB-ERROR (10), FAILED (1); a failed sync or preflight keeps its own word and exit code.
# A FOREIGN? line (exit 1) stops a sync that would copy another task's files.
# 2026-11-11 (LRK-842, LRK-843): every step was typed by hand. A link to an old web server held the ports
# here, the new server came up on another port behind it, and three web servers stayed on the test machine.
# Env: PREFLIGHT_WAIT_SECONDS (60 here, for the browser check only; 240 in remote-preflight.sh);
#      REMOTE_WEB_WAIT_SECONDS (default 90); REMOTE_WEB_SYNC, REMOTE_WEB_PREFLIGHT (tests: stand-ins).
set -uo pipefail

action="${1:-}"; [ "$#" -gt 0 ] && shift
hold=120
while [ "$#" -gt 0 ]; do
  case "$1" in
    --hold) shift; hold="${1:-}" ;;
    *) echo "FAILED: unknown option $1 (usage: remote-web.sh start [--hold <minutes>] | stop | status)"; exit 1 ;;
  esac
  shift
done
case "$action" in start|stop|status) ;; *) echo "FAILED: usage: remote-web.sh start [--hold <minutes>] | stop | status"; exit 1 ;; esac
case "$hold" in ''|*[!0-9]*) echo "FAILED: --hold needs whole minutes"; exit 1 ;; esac
WAIT="${REMOTE_WEB_WAIT_SECONDS:-90}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
state="${SANAD_STATE_DIR:-$HOME/.claude/state}"; mkdir -p "$state"

host=$(git config --get sanad.remoteHost || true)
[ -n "$host" ] || { echo "NO-REMOTE: no sanad.remoteHost is set; run the app here."; exit 3; }
case "$host" in *[!A-Za-z0-9_.-]*) echo "FAILED: sanad.remoteHost must be a plain host name"; exit 1 ;; esac
link_file="$state/remote-web-$host.link"      # this machine: "<pid> <windows pid or -> <ports>"
server_file="$state/remote-web-$host.server"  # the test machine: "<port> <pid>"
log="$state/remote-web-$host.log"
# This machine: the folder whose code the running app serves. remote-sync.sh refuses a sync from ANOTHER
# folder while that app is up (2026-11-12: a second task's sync changed the code under a browser check).
owner_file="$state/remote-web-$host.owner"

# 2026-12-22 (owner, 1.6.5: "No test may touch the real second PC"): in a test run the ssh on PATH must be a stand-in.
[ -z "${NODE_TEST_CONTEXT:-}" ] || node "$here/second-pc-setup.mjs" real-ssh ssh || { echo "NO-REMOTE: a test run never reaches the real second PC; run the app here."; exit 3; }
# 2026-12-22 (owner, 1.6.5: "Write the machine's address nowhere"): ssh's own messages in the link's log name the address the
# link went to. 2026-12-22 (third review of 1.6.5): the log was cleaned at a few moments only, and held the address in between.
# Each line of the link is read here first, and written with every saved address (the longest first) as the host's name. The
# file $log.end says that the link's last line is written.
write_log() {
  local a line addresses
  addresses=$(git config --get-all sanad.remoteAddress 2>/dev/null | awk '{ print length($0), $0 }' | sort -rn | cut -d' ' -f2-)
  while IFS= read -r line || [ -n "$line" ]; do
    for a in $addresses; do [ "$a" = "$host" ] || line=${line//"$a"/$host}; done
    printf '%s\n' "$line"
  done
  : > "$log.end"
}
# Waits (3 s at most) until the writer of a link that ended is done.
# 2026-12-23: `stop` came back while it still wrote, so a file appeared in a folder its caller was deleting.
log_ended() { for _ in 1 2 3 4 5 6 7 8 9 10; do [ ! -e "$log.end" ] || return 0; sleep 0.3; done; }

via=()
reach() { ssh -o BatchMode=yes -o ConnectTimeout=12 "$@" "$host" "echo ok" >/dev/null 2>&1; }
connect() {
  reach && return 0
  for a in $(git config --get-all sanad.remoteAddress 2>/dev/null); do
    if reach -o "HostName=$a"; then via=(-o "HostName=$a"); return 0; fi
  done
  return 1
}
on() { ssh -o BatchMode=yes -o ConnectTimeout=12 ${via[@]+"${via[@]}"} "$host" "$@" 2>/dev/null | tr -d '\r'; }

# The process that listens on a port of the test machine: its id, or nothing.
listener() { on "netstat -ano" | awk -v p=":$1" '$1 == "TCP" && $4 == "LISTENING" && substr($2, length($2) - length(p) + 1) == p { print $5; exit }'; }
image_of() { on "tasklist /fi \"PID eq $1\" /fo csv /nh" | awk -F'","' 'NR == 1 { gsub(/"/, "", $1); print $1 }'; }

# Is this local process still the link this script started? Its command line names ssh and the host.
is_link() {
  local words
  words=$(tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null || ps -p "$1" -o command= 2>/dev/null || true)
  case "$words" in *ssh*"$host"*) return 0 ;; *) return 1 ;; esac
}
listening_here() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# Stops what an earlier start left, and only that: the saved ids, checked again before each stop.
stop_own() {
  local stopped=""
  if [ -f "$link_file" ]; then
    read -r pid winpid _ < "$link_file" || true
    if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null && is_link "$pid"; then
      kill "$pid" 2>/dev/null || true
      stopped="the link here"
    elif [ -n "${winpid:-}" ] && [ "$winpid" != "-" ] && command -v tasklist >/dev/null 2>&1 &&
         tasklist //FI "PID eq $winpid" //FO CSV //NH 2>/dev/null | grep -qi '^"ssh'; then
      taskkill //PID "$winpid" //T //F >/dev/null 2>&1 || true
      stopped="the link here"
    fi
    [ -z "$stopped" ] || log_ended
    rm -f "$link_file"
  fi
  if [ -f "$server_file" ]; then
    read -r port rpid < "$server_file" || true
    if [ -n "${rpid:-}" ] && [ "$(listener "$port")" = "$rpid" ]; then
      on "taskkill /PID $rpid /T /F" >/dev/null
      stopped="${stopped:+$stopped and }the web server on $host (pid $rpid, port $port)"
    fi
    rm -f "$server_file"
  fi
  rm -f "$owner_file"
  [ -n "$stopped" ] && echo "STOPPED: $stopped"
  return 0
}

if [ "$action" = status ]; then
  [ -f "$link_file" ] || [ -f "$server_file" ] || { echo "NOTHING: no web server or link from this script"; exit 0; }
  if [ -f "$link_file" ]; then read -r pid _ ports < "$link_file"; if kill -0 "$pid" 2>/dev/null && is_link "$pid"; then echo "LINK up (pid $pid, ports $ports)"; else echo "LINK gone (pid $pid)"; fi; fi
  if [ -f "$server_file" ]; then read -r port rpid < "$server_file"; connect || { echo "REMOTE-DOWN: $host does not answer"; exit 4; }
    if [ "$(listener "$port")" = "$rpid" ]; then echo "WEB up on $host (pid $rpid, port $port)"; else echo "WEB gone on $host (pid $rpid)"; fi; fi
  exit 0
fi

# 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
# for that task. Without that sentence all work runs on this PC, even when the settings name a second PC." A start uses the
# saved host only when second-pc.mjs says the owner asked for it in this task; otherwise NO-REMOTE (3: run the app here).
# stop and status keep the saved host, so what an earlier start left is always cleaned up.
if [ "$action" = start ]; then
  top=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
  asked=$(node "$here/second-pc.mjs" host "$top" 2>/dev/null); rc=$?
  asked=$(printf '%s' "$asked" | tr -d '\r' | tail -1)
  if [ "$rc" -eq 3 ]; then echo "$asked"; exit 3; fi
  [ "$rc" -eq 0 ] && [ "$asked" = "$host" ] || { echo "NO-REMOTE: whether the owner asked for the second PC in this task could not be read (node $here/second-pc.mjs host); run the app here."; exit 3; }
fi

connect || { echo "REMOTE-DOWN: $host does not answer by name or by any sanad.remoteAddress. Ask the user before running the app on this machine."; exit 4; }

if [ "$action" = stop ]; then
  out=$(stop_own)
  if [ -n "$out" ]; then echo "$out"; else echo "NOTHING: no web server or link from this script to stop"; fi
  exit 0
fi

# ---- start ----
up=$(git config --get sanad.remoteWebUp || true); ports=$(git config --get sanad.remoteWebPorts || true)
[ -n "$up" ] && [ -n "$ports" ] || { echo "FAILED: start needs git config sanad.remoteWebUp (the command that starts the web server there) and sanad.remoteWebPorts (the web port first) in this repository"; exit 1; }
for p in $ports; do case "$p" in ''|*[!0-9]*) echo "FAILED: sanad.remoteWebPorts holds '$p'; it takes port numbers"; exit 1 ;; esac; done
web_port=${ports%% *}
check_path=$(git config --get sanad.remoteWebCheckPath || true)
check_path=${check_path:-/}
if [[ "$check_path" != /* || "$check_path" == *[[:cntrl:]]* ]]; then
  echo "FAILED: sanad.remoteWebCheckPath must start with / and contain no control characters"
  exit 1
fi

# Check before replacing an earlier start or packing the work folder for the sync.
if git rev-parse --verify --quiet HEAD >/dev/null 2>&1; then
  node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    try {
      const { changeSet, foreignLine } = await import(pathToFileURL(process.argv[1]));
      const warning = foreignLine(changeSet(process.cwd(), "HEAD"));
      if (warning) { console.log(warning); process.exitCode = 1; }
    } catch (error) {
      console.log(`FAILED: could not check files before sync: ${error.message}`);
      process.exitCode = 1;
    }
  ' "$here/../../skills/gate/scripts/change-set.mjs" || exit 1
fi

stop_own
other=$(listener "$web_port")
if [ -n "$other" ]; then
  echo "PORT-BUSY: port $web_port on $host is held by pid $other ($(image_of "$other")), which this script did not start. Ask the user before stopping it."
  exit 9
fi
for p in $ports; do
  if listening_here "$p"; then echo "PORT-BUSY: port $p on this machine is in use, not by this script's link. Find it and ask the user before stopping it."; exit 9; fi
done

sync=$("$BASH" "${REMOTE_WEB_SYNC:-$here/remote-sync.sh}" --project 2>&1); code=$?
synced=$(printf '%s\n' "$sync" | grep -m1 '^SYNCED ' || true)
[ "$code" = 0 ] && [ -n "$synced" ] || { printf '%s\n' "$sync" | grep -m1 . || echo "FAILED: the sync printed nothing"; exit $([ "$code" = 0 ] && echo 1 || echo "$code"); }

restart=$(git config --get sanad.remoteAppRestart || true)
if [ -n "$restart" ]; then on "$restart" >/dev/null; fi
flags=()
[ -n "$(git config --get sanad.remoteDbUp || true)" ] && flags+=(--db)
[ -n "$(git config --get sanad.remoteAppUp || true)" ] && flags+=(--app)
ready=""
if [ ${#flags[@]} -gt 0 ]; then
  # 2026-12-02: a browser check waits at most 60 s for the container engine (test 7 waited 240 s for nothing).
  pre=$(PREFLIGHT_WAIT_SECONDS="${PREFLIGHT_WAIT_SECONDS:-60}" "$BASH" "${REMOTE_WEB_PREFLIGHT:-$here/remote-preflight.sh}" "${flags[@]}" --hold "$hold" 2>&1); code=$?
  ready=$(printf '%s\n' "$pre" | grep -m1 '^READY ' || true)
  if [ "$code" != 0 ] || [ -z "$ready" ]; then
    [ -n "$pre" ] && printf '%s\n' "$pre" || echo "FAILED: the preflight printed nothing"
    exit "$((code == 0 ? 1 : code))"
  fi
  printf '%s\n' "$pre" | grep -v '^READY '
fi

forwards=()
for p in $ports; do forwards+=(-L "$p:127.0.0.1:$p"); done
: > "$log"; rm -f "$log.end"
# `exec` first in the writer: it must not keep this script's own output open, or a caller that reads it waits for the link's end.
ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 ${via[@]+"${via[@]}"} "${forwards[@]}" "$host" "$up" < /dev/null > >(exec >> "$log" 2>/dev/null; write_log) 2>&1 &
pid=$!
winpid=$(cat "/proc/$pid/winpid" 2>/dev/null || echo -)
echo "$pid $winpid $ports" > "$link_file"
git rev-parse --show-toplevel > "$owner_file" 2>/dev/null || rm -f "$owner_file"

last_error=""
show_web_failure() {
  if [ -n "$last_error" ]; then
    echo "WEB-ERROR: HTTP $last_error from localhost:$web_port. Its last lines:"
  else
    echo "$1. Its last lines:"
  fi
  # A link that ended: its last lines may still be on their way to the log.
  if ! kill -0 "$pid" 2>/dev/null; then log_ended; fi
  tail -5 "$log" | sed 's/^/  /'
}

start=$SECONDS
while :; do
  http_code=$(curl -q --noproxy '*' --globoff -s -o /dev/null -m 5 -w '%{http_code}' "http://localhost:$web_port$check_path" 2>/dev/null)
  curl_status=$?
  case "$http_code" in [145-9][0-9][0-9]) last_error=$http_code ;; esac
  if ! kill -0 "$pid" 2>/dev/null; then
    show_web_failure "WEB-DOWN: the web server on $host stopped before it answered"
    stop_own >/dev/null
    exit 10
  fi
  case "$curl_status:$http_code" in 0:[23][0-9][0-9]) break ;; esac
  if [ $((SECONDS - start)) -ge "$WAIT" ]; then
    show_web_failure "WEB-DOWN: http://localhost:$web_port did not answer within ${WAIT}s"
    rpid=$(listener "$web_port")
    [ -n "$rpid" ] && echo "$web_port $rpid" > "$server_file"
    stop_own >/dev/null
    exit 10
  fi
  sleep 1
done
rpid=$(listener "$web_port")
[ -n "$rpid" ] && echo "$web_port $rpid" > "$server_file"

echo "READY http://localhost:$web_port · ports $ports linked from $host · web server pid ${rpid:-unknown} there · code ${synced#SYNCED }"
[ -n "$ready" ] && echo "$ready"
echo "Stop it after the browser check: bash \"$here/remote-web.sh\" stop"
