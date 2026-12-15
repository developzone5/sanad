#!/usr/bin/env bash
# remote-services.sh — before a run on the second PC: the services this task started there are up, and held for the run.
#
# Usage: bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/remote-services.sh [--hold <minutes>]   (run in the work folder)
#
# 2026-12-15 (owner, 1.5.0 item 37): "The second PC's idle timer stops the task's test containers after 30 quiet minutes.
# That is fine. The fault: Sanad starts a run there without checking that the services the run needs are up. On 2026-12-15
# a proof round ran without its database and was wasted, and the services had stopped twice before with nobody knowing
# why. Rule: before every run on the second PC, the tool checks that the services this task started are up, starts the
# stopped ones, and holds them for the length of the run, by itself. A run never starts against a stopped service; if a
# service cannot be started, the run is not started and one line says which service and why. The idle timer itself does
# not change."
# The services this task started: remote-services.mjs list (remote-preflight.sh records each one it brought up for the
# task). For them, remote-preflight.sh runs again: it checks each one, starts a stopped one (its sanad.remote<Db|App>Up,
# then its Heal once), and writes the hold the idle timer honours (docker-hold.txt) for --hold minutes, never shortening a
# later hold. The run's caller gives its length as --hold (default 120, as remote-preflight.sh). remote-sync.sh and
# evidence.mjs call this before a run there; the idle timer (scripts/docker/idle-stop.ps1) is unchanged.
# Prints, exit 0:  nothing (this task started no service there, the owner did not ask for the second PC in this task, or
#                  it does not answer: the caller's own NO-REMOTE / REMOTE-DOWN path decides), or
#                  REMOTE SERVICES: <name> was <state>; started before the run   (one line per service it started), then
#                  REMOTE SERVICES: up — <what remote-preflight.sh found> (held until <time>)
# Prints, exit 12: REMOTE SERVICES: <service> could not start — <why>; the run was not started
# Exit 2: a wrong option.
set -uo pipefail

hold=120
while [ "$#" -gt 0 ]; do
  case "$1" in
    --hold) shift; hold="${1:-}" ;;
    *) echo "FAILED: unknown option $1 (usage: remote-services.sh [--hold <minutes>])"; exit 2 ;;
  esac
  shift
done
case "$hold" in ''|*[!0-9]*) echo "FAILED: --hold needs whole minutes"; exit 2 ;; esac

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
top=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
labels=$(node "$here/remote-services.mjs" list "$top" 2>/dev/null | tr -d '\r')
flags=()
for l in $labels; do
  case "$l" in db) flags+=(--db) ;; app) flags+=(--app) ;; esac
done
[ "${#flags[@]}" -gt 0 ] || exit 0
names=$(printf '%s ' $labels | sed 's/ $//')

out=$(cd "$top" && bash "$here/remote-preflight.sh" "${flags[@]}" --hold "$hold" 2>&1); rc=$?
out=$(printf '%s\n' "$out" | tr -d '\r')
stop() { echo "REMOTE SERVICES: $1 could not start — $2; the run was not started"; exit 12; }
case "$rc" in
  0)
    # remote-preflight.sh's "NOTE: <name> is <state>; starting it" for each service it started.
    printf '%s\n' "$out" | sed -n 's/^NOTE: \([A-Za-z0-9_.-]*\) is \(.*\); starting it$/REMOTE SERVICES: \1 was \2; started before the run/p'
    ready=$(printf '%s\n' "$out" | grep -m1 '^READY ')
    echo "REMOTE SERVICES: up — ${ready#READY }"
    exit 0 ;;
  3|4) exit 0 ;;
esac
# DB-DOWN / APP-DOWN: "<word>: <name> on <host> is <failure>. Its last lines:"
down=$(printf '%s\n' "$out" | grep -m1 -E '^(DB|APP)-DOWN: ')
if [ -n "$down" ]; then
  svc=$(printf '%s' "$down" | sed 's/^[A-Z]*-DOWN: \([^ ]*\) on .*$/\1/')
  why=$(printf '%s' "$down" | sed -e 's/^[A-Z]*-DOWN: [^ ]* on [^ ]* is //' -e 's/\. Its last lines:$//')
  stop "$svc" "it is $why"
fi
engine=$(printf '%s\n' "$out" | grep -m1 '^DOCKER-DOWN: ')
[ -z "$engine" ] || stop "the container engine (for $names)" "$(printf '%s' "${engine#DOCKER-DOWN: }" | sed 's/\. .*$//')"
failed=$(printf '%s\n' "$out" | grep -m1 '^FAILED: ')
[ -z "$failed" ] || stop "$names" "${failed#FAILED: }"
stop "$names" "remote-preflight.sh ended with exit $rc"
