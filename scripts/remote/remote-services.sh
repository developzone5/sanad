#!/usr/bin/env bash
# remote-services.sh — before a run on the second PC: the services this task started there are up, and held for the run.
#
# Usage: bash ${CLAUDE_PLUGIN_ROOT}/scripts/remote/remote-services.sh [--hold <minutes>] [--task <notes> <startedAt>]
#        (run in the work folder)
#
# 2026-12-15 (owner, 1.5.0 item 37): "The second PC's idle timer stops the task's test containers after 30 quiet minutes.
# That is fine. The fault: Sanad starts a run there without checking that the services the run needs are up. On 2026-12-15
# a proof round ran without its database and was wasted, and the services had stopped twice before with nobody knowing
# why. Rule: before every run on the second PC, the tool checks that the services this task started are up, starts the
# stopped ones, and holds them for the length of the run, by itself. A run never starts against a stopped service; if a
# service cannot be started, the run is not started and one line says which service and why. The idle timer itself does
# not change."
# The services this task started: remote-services.mjs list (remote-preflight.sh records each one it brought up for the
# task). For them, remote-preflight.sh --started runs: it checks each one, starts a plainly stopped one by its recorded
# name, and writes the hold the idle timer honours (docker-hold.txt) for --hold minutes, never shortening a later hold.
# remote-sync.sh and evidence.mjs call this before a run there; the idle timer (scripts/docker/idle-stop.ps1) is unchanged.
# 2026-12-16 (Codex review PR 113, family 16, B1 B2 B6 B7 B8): a run goes on only after a certain answer: no record (this
# task started nothing there), or a valid record and remote-preflight.sh --started exit 0; anything else refuses (12).
# 2026-12-16 (Codex review PR 113, family 17, B13): without --hold the hold is 120 minutes, and a line says the run's
# length was not given, so it never claims to cover the run.
# 2026-12-16 round 2 (Codex recheck, family 16): this script reads no printed text. remote-preflight.sh --started reads
# this task's records itself, prints the REMOTE SERVICES lines and exits 0 only when every recorded service is up and
# held; its exit code alone decides. Exit 0: nothing recorded, or that exit 0. Exit 12: anything else. Exit 2: wrong option.
set -uo pipefail

# 2026-12-16 (Codex review PR 113, family 16, round 4): --task <notes> <startedAt> (evidence.mjs) is the task the run was
# bound to, read before its wait for the machine: its services are the ones held, never those of a task that took the
# folder's pointer since (remote-preflight.sh --started --task answers only while the pointer still names that task).
hold=120; given=0; task=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --hold) shift; hold="${1:-}"; given=1 ;;
    --task) [ -n "${2:-}" ] && [ -n "${3:-}" ] || { echo "FAILED: --task needs <notes folder> <startedAt>"; exit 2; }; task=(--task "$2" "$3"); shift 2 ;;
    *) echo "FAILED: unknown option $1 (usage: remote-services.sh [--hold <minutes>] [--task <notes folder> <startedAt>])"; exit 2 ;;
  esac
  shift
done
case "$hold" in ''|*[!0-9]*) echo "FAILED: --hold needs whole minutes"; exit 2 ;; esac

# Round 4: a run bound to its task (evidence.mjs) has no --db run watching its database: it is waited for, always.
[ "${#task[@]}" -eq 0 ] || unset SANAD_DB_WATCHED
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
top=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
if [ "${#task[@]}" -eq 0 ]; then
  recorded=$(node "$here/remote-services.mjs" list "$top"); lrc=$?
  [ "$lrc" -eq 0 ] || { echo "REMOTE SERVICES: the services this task started could not be checked — remote-services.mjs list ended with exit $lrc; the run was not started"; exit 12; }
  [ -n "$recorded" ] || exit 0
fi
# "$BASH" (2026-12-18, owner): the bash that runs this script, never the one PATH names (on Windows it can be WSL's launcher).
(cd "$top" && "$BASH" "$here/remote-preflight.sh" --started --hold "$hold" ${task[@]+"${task[@]}"}) || exit 12   # bash 3.2 (macOS): no empty "${a[@]}" under set -u
[ "$given" = 1 ] || echo "REMOTE SERVICES: the run's length was not given, so this hold of $hold minutes may end before the run does"
