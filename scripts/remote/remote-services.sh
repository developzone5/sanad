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
recorded=$(node "$here/remote-services.mjs" list "$top"); lrc=$?
[ "$lrc" -eq 0 ] || { echo "REMOTE SERVICES: the services this task started could not be checked — remote-services.mjs list ended with exit $lrc; the run was not started"; exit 12; }
[ -n "$recorded" ] || exit 0
(cd "$top" && bash "$here/remote-preflight.sh" --started --hold "$hold") || exit 12
[ "$given" = 1 ] || echo "REMOTE SERVICES: the run's length was not given, so this hold of $hold minutes may end before the run does"
