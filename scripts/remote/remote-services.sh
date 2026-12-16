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
# The services this task started: remote-services.mjs names (remote-preflight.sh records each one it brought up for the
# task, with its container name). For them, remote-preflight.sh --started runs: it checks each one, starts a plainly
# stopped one by its recorded name, and writes the hold the idle timer honours (docker-hold.txt) for --hold minutes, never
# shortening a later hold. The run's caller gives its length as --hold. remote-sync.sh and evidence.mjs call this before a
# run there; the idle timer (scripts/docker/idle-stop.ps1) is unchanged.
# 2026-12-16 (Codex review PR 113, family 16, B1 B2 B6 B7 B8): a run goes on only after a certain answer: no record (this
# task started nothing there), or a valid record and remote-preflight.sh --started exit 0 with its READY line. Anything
# else — the record cannot be read or is of another version, remote-preflight.sh says NO-REMOTE (3), REMOTE-DOWN (4) or
# ends any other way — refuses the run (exit 12). Before a run only a container this task recorded, by that exact name, is
# started, and only when it is plainly stopped (exited, created); never an Up or Heal command, never one that is running,
# starting, unhealthy, restarting or missing, or whose git config name is no longer the recorded one.
# 2026-12-16 (Codex review PR 113, family 17, B13): without --hold the hold is 120 minutes, and its line says the run's
# length was not given, so it never claims to cover the run.
# Prints, exit 0:  nothing (this task started no service there), or
#                  REMOTE SERVICES: <name> was <state>; started before the run   (one line per service it started), then
#                  REMOTE SERVICES: up — <what remote-preflight.sh found> (held until <time>)
# Prints, exit 12: REMOTE SERVICES: <service> could not start — <why>; the run was not started, or
#                  REMOTE SERVICES: <service> on <host> is <state>; ...; the run was not started, or
#                  REMOTE SERVICES: <services> could not be checked — <why>; the run was not started
# Exit 2: a wrong option.
set -uo pipefail

hold=120; given=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --hold) shift; hold="${1:-}"; given=1 ;;
    *) echo "FAILED: unknown option $1 (usage: remote-services.sh [--hold <minutes>])"; exit 2 ;;
  esac
  shift
done
case "$hold" in ''|*[!0-9]*) echo "FAILED: --hold needs whole minutes"; exit 2 ;; esac

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
top=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
unsure() { echo "REMOTE SERVICES: $1 could not be checked — $2; the run was not started"; exit 12; }
recorded=$(node "$here/remote-services.mjs" names "$top" 2>&1); lrc=$?
recorded=$(printf '%s\n' "$recorded" | tr -d '\r')
[ "$lrc" -eq 0 ] || unsure "the services this task started" "$(printf '%s\n' "$recorded" | grep -m1 . || echo "remote-services.mjs names ended with exit $lrc")"
flags=(); names=""
while read -r l n; do
  [ -n "$l" ] || continue
  case "$l:$n" in
    db:?*|app:?*) flags+=(--started "$l:$n"); names="${names:+$names, }$n" ;;
    *) unsure "the services this task started" "remote-services.mjs names printed \"$l $n\"" ;;
  esac
done <<<"$recorded"
[ "${#flags[@]}" -gt 0 ] || exit 0

out=$(cd "$top" && bash "$here/remote-preflight.sh" "${flags[@]}" --hold "$hold" 2>&1); rc=$?
out=$(printf '%s\n' "$out" | tr -d '\r')
stop() { echo "REMOTE SERVICES: $1 could not start — $2; the run was not started"; exit 12; }
ready=$(printf '%s\n' "$out" | grep -m1 '^READY ')
if [ "$rc" -eq 0 ] && [ -n "$ready" ]; then
  # remote-preflight.sh's "NOTE: <name> is <state>; starting it" for each service it started.
  printf '%s\n' "$out" | sed -n 's/^NOTE: \([A-Za-z0-9_.-]*\) is \(.*\); starting it$/REMOTE SERVICES: \1 was \2; started before the run/p'
  if [ "$given" = 1 ]; then echo "REMOTE SERVICES: up — ${ready#READY }"
  else echo "REMOTE SERVICES: up — ${ready#READY }; the run's length was not given, so this hold of $hold minutes may end before the run does"; fi
  exit 0
fi
# REFUSED (exit 9): "<name> on <host> is <state>; ..." or "<name> is the <label> this task started, but ..."
refused=$(printf '%s\n' "$out" | grep -m1 '^REFUSED: ')
[ "$rc" -ne 9 ] || [ -z "$refused" ] || { echo "REMOTE SERVICES: ${refused#REFUSED: }; the run was not started"; exit 12; }
# DB-DOWN / APP-DOWN: "<word>: <name> on <host> is <failure>. Its last lines:"
down=$(printf '%s\n' "$out" | grep -m1 -E '^(DB|APP)-DOWN: ')
if [ "$rc" -eq 7 ] || [ "$rc" -eq 8 ]; then
  if [ -n "$down" ]; then
    svc=$(printf '%s' "$down" | sed 's/^[A-Z]*-DOWN: \([^ ]*\) on .*$/\1/')
    why=$(printf '%s' "$down" | sed -e 's/^[A-Z]*-DOWN: [^ ]* on [^ ]* is //' -e 's/\. Its last lines:$//')
    stop "$svc" "it is $why"
  fi
fi
# Anything else (NO-REMOTE, REMOTE-DOWN, DOCKER-DOWN, FAILED, READY without exit 0, no line at all): not sure.
said=$(printf '%s\n' "$out" | grep -m1 -E '^(NO-REMOTE|REMOTE-DOWN|DOCKER-DOWN|FAILED|REFUSED|READY)' || true)
unsure "$names" "${said:-remote-preflight.sh ended with exit $rc}"
