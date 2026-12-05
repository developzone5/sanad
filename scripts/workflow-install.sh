#!/usr/bin/env bash
# workflow-install.sh — install a tested workflow candidate as one versioned release.
#
# Usage: bash ~/.claude/scripts/workflow-install.sh <candidate> <base> <release-name>
#   <candidate>  scratch copy with claude/... (mirrors ~/.claude), agents/skills/... (mirrors ~/.agents/skills), and codex/... (config.toml, AGENTS.md and agents/ in ~/.codex)
#   <base>       the untouched copy the candidate was made from (the drift reference)
#
# 1. Changed = files that differ between base and candidate (added, edited or removed).
# 2. Drift guard: every changed live file must still equal its base copy; otherwise abort untouched.
#    Then the end-to-end runs on the test machine (sanad.e2eRun), with the candidate's own proof script,
#    and the drift guard once more, right before the first live write.
# 3. Back up every replaced/removed live file to ~/.claude/backups/<release-name>/, with manifest.txt:
#    every replaced, added and removed path.
# 4. Install and run the hook and gate suites. Both pass: one line in ~/.claude/backups/RELEASES.md.
#    One fails, or the install breaks half way: the manifest is undone (old files back, added files gone)
#    and the exit is non-zero. The backup folder and both suite logs stay for reading.
#    With another PC set (git config --global sanad.remoteHost), both suites run BEFORE step 3, on a copy of the files
#    this PC will hold after the install: the gate suite on the other PC, the hook suite here. A failing test then
#    stops the install with nothing changed, and after the write only the test files that need this PC run here.
#    No other PC, or no answer from it: one `SUITES: run here — <why>` line, and both suites run here as above.
# One install at a time: the lock is the folder ~/.claude/backups/.install.lock.
set -euo pipefail
# This script keeps its shell options to itself, turns pattern expansion on, and turns off an inherited "fail when a
# pattern matches nothing" (failglob), which would end it at a loop that finds no file. A shell that got SHELLOPTS or
# BASHOPTS from its environment keeps them exported, and so hands every option of this script (errexit, nounset, no
# pattern expansion) to each bash it starts. Fifth short check, 2026-12-05: started with pattern expansion off, an
# install found no TypeScript, its copy held no Codex role file, the copy of the suites' logs ("$SW"/tests-*.log)
# failed, and the backup folder stayed.
set +f; shopt -u failglob; export -n SHELLOPTS BASHOPTS

# A candidate may contain this very script. Bash reads a script as it runs, so
# overwriting it mid-install corrupts the run: always execute from a scratch copy.
if [ -z "${WORKFLOW_INSTALL_COPY:-}" ]; then
  _copy="$(mktemp "${TMPDIR:-/tmp}/workflow-install.XXXXXX")"
  cp "${BASH_SOURCE[0]}" "$_copy"
  WORKFLOW_INSTALL_COPY=1 exec bash "$_copy" "$@"
fi

CAND="${1:?candidate dir}"; BASE="${2:?base dir}"; NAME="${3:?release name}"
C="$HOME/.claude"; A="$HOME/.agents/skills"; X="$HOME/.codex"
B="$C/backups/$NAME"

# 2026-11-17 (audit I2): one install at a time, and a failed install undoes itself.
# The lock is a folder: `mkdir` without -p fails when the folder exists, so two installs can never both
# take it. The EXIT trap frees the lock and, while phase=writing (from the first live write until both
# suites pass), rolls the manifest back. A trap, because the rollback must also run when a command fails
# under set -e (a copy that breaks half way) or on Ctrl+C.
LOCK="$C/backups/.install.lock"; locked=0; made_backups=0; phase=check
rollback() {   # undo every live write the manifest names; safe on a half-done install
  local bad=0 kind f L d
  [ -r "$B/manifest.txt" ] || { echo "  manifest missing: $B/manifest.txt"; return 1; }
  while IFS=' ' read -r kind f; do
    case "$kind" in
      replaced|removed)
        L="$(live "$f")"
        { mkdir -p "$(dirname "$L")" && cp -p "$B/$f" "$L" && cmp -s "$B/$f" "$L"; } || { echo "  not restored: $f"; bad=1; } ;;
      added)
        L="$(live "$f")"; rm -f "$L" 2>/dev/null
        if [ -e "$L" ]; then echo "  not removed: $f"; bad=1; fi ;;
    esac
  done < "$B/manifest.txt"
  # Folders the install made, deepest first (reverse order puts a child before its parent).
  # One that is not empty again (somebody else's file) stays.
  { grep '^added-dir ' "$B/manifest.txt" || true; } | cut -d' ' -f2- | LC_ALL=C sort -ru \
    | while IFS= read -r d; do rmdir "$d" 2>/dev/null || true; done
  return "$bad"
}
finish() {
  local status=$?
  trap - EXIT; trap '' INT TERM HUP   # a second Ctrl+C must not cut the rollback short
  set +e
  # A suite still running (an exit while both run at once) is stopped before any file is put back.
  for _pid in "${hooks_pid:-}" "${gate_pid:-}"; do [ -n "$_pid" ] && { kill "$_pid" 2>/dev/null; wait "$_pid" 2>/dev/null; }; done
  # 2026-12-04: whatever ended the install, the other PC is let go and its copy of the files is removed. The logs of a
  # suite that failed before the write stay (suites_keep).
  if [ -n "${SW:-}" ] && [ -d "$SW" ]; then
    if [ -n "${suites_lock_pid:-}" ]; then
      : > "$SW/lock.stop"   # the holder sees it within a moment and takes its lock file away; then it is ended anyway
      for _i in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$suites_lock_pid" 2>/dev/null || break; sleep 0.3; done
      kill "$suites_lock_pid" 2>/dev/null; wait "$suites_lock_pid" 2>/dev/null
    fi
    [ ! -f "$SW/there.txt" ] || bash "$SUITES_SH" clean "$SW" 2>/dev/null | grep '^SUITES: '
    [ "${suites_keep:-0}" = 1 ] || rm -rf "$SW"
  fi
  if [ "$phase" = writing ]; then
    if rollback; then echo "ROLLED BACK: the previous files are live again"
    else
      echo "ROLLBACK NOT COMPLETE: finish it by hand from $B/manifest.txt (copy each 'replaced' and 'removed' path back from $B, delete each 'added' one)"
      status=4
    fi
    [ "$status" -ne 0 ] || status=1
  fi
  if [ "$locked" = 1 ]; then rm -f "$LOCK/owner"; rmdir "$LOCK" 2>/dev/null; fi
  if [ "$made_backups" = 1 ]; then rmdir "$C/backups" 2>/dev/null; fi   # an abort leaves nothing new behind
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP
if [ ! -d "$C/backups" ]; then mkdir -p "$C/backups"; made_backups=1; fi
if mkdir "$LOCK" 2>/dev/null; then
  locked=1; printf '%s, started %s\n' "$NAME" "$(date -u +%Y-%m-%dT%H:%MZ)" > "$LOCK/owner"
elif [ -d "$LOCK" ]; then
  echo "ABORTED: another install is running ($(cat "$LOCK/owner" 2>/dev/null || echo "no owner note")); nothing was changed. If none is running, remove $LOCK"
  exit 1
else
  echo "ABORTED: cannot create the lock folder $LOCK; nothing was changed."; exit 1
fi
[ -e "$B" ] && { echo "ABORTED: $B already exists"; exit 1; }

live() { case "$1" in claude/*) echo "$C/${1#claude/}";; agents/skills/*) echo "$A/${1#agents/skills/}";; codex/config.toml|codex/AGENTS.md|codex/agents/*.toml) echo "$X/${1#codex/}";; *) echo "";; esac; }

changed=(); removed=()
while IFS= read -r f; do
  if [ ! -f "$BASE/$f" ] || ! cmp -s "$BASE/$f" "$CAND/$f"; then changed+=("$f"); fi
done < <(cd "$CAND" && find claude agents codex -type f 2>/dev/null | sort)
while IFS= read -r f; do
  [ -f "$CAND/$f" ] || removed+=("$f")
done < <(cd "$BASE" && find claude agents codex -type f 2>/dev/null | sort)
[ ${#changed[@]} -eq 0 ] && [ ${#removed[@]} -eq 0 ] && { echo "Nothing to install."; exit 0; }
stamp() { echo "TIME: $1 $(date -u +%H:%M:%S)"; }
stamp start

# 2026-11-28 (owner, batch b task 4): the proof on the test machine and the replay run only when the change needs them.
# The candidate's claude/scripts/install-lists.mjs decides, from the changed and removed files: a file on no list, the
# installer itself or the lists file means every step runs; so does a lists file that is missing or cannot answer.
LISTS="$CAND/claude/scripts/install-lists.mjs"
e2e_need=run; e2e_why="every step runs (no lists file in the candidate)"; replay_need=run; replay_why="$e2e_why"
if [ -f "$LISTS" ]; then
  _changed_list="$(mktemp "${TMPDIR:-/tmp}/workflow-install-changed.XXXXXX")"
  printf '%s\n' "${changed[@]}" "${removed[@]}" > "$_changed_list"
  if _decided="$(node "$LISTS" decide "$_changed_list" 2>/dev/null)"; then
    _e2e_line="$(printf '%s\n' "$_decided" | grep '^E2E=' || true)"; _replay_line="$(printf '%s\n' "$_decided" | grep '^REPLAY=' || true)"
    # Only an exact "skip" leaves a step out; anything else (run, a broken line) keeps it.
    case "$_e2e_line" in E2E=skip*) e2e_need=skip;; esac
    case "$_replay_line" in REPLAY=skip*) replay_need=skip;; esac
    [ -n "$_e2e_line" ] && e2e_why="$(printf '%s\n' "$_e2e_line" | cut -f2-)"
    [ -n "$_replay_line" ] && replay_why="$(printf '%s\n' "$_replay_line" | cut -f2-)"
  else e2e_why="every step runs (the lists file could not answer)"; replay_why="$e2e_why"; fi
  rm -f "$_changed_list"
fi

# 2026-11-17 (audit I2): a function, because the guard runs twice: here, and again right before the first
# live write. The end-to-end runs between the two can take minutes, and a live file may change meanwhile.
drift_guard() {
  local drift=0 f L
  for f in "${changed[@]}" "${removed[@]}"; do
    L="$(live "$f")"; [ -n "$L" ] || { echo "UNMAPPED: $f"; drift=1; continue; }
    if [ -f "$BASE/$f" ]; then cmp -s "$L" "$BASE/$f" || { echo "DRIFT: $f changed live since the candidate was made"; drift=1; }
    else [ -e "$L" ] && { echo "DRIFT: $f now exists live"; drift=1; }; fi
  done
  [ "$drift" = 0 ]
}
drift_guard || { echo "ABORTED: nothing was changed."; exit 1; }

# End to end on the test machine, BEFORE anything is installed (2026-11-14: a release passed every local
# suite and CI, and the first real proof on the test machine crashed: a new shared file was missing from what
# the proof copies there). Each run uses the CANDIDATE's red-proof to warm one kept copy on the test machine,
# which copies the candidate's scripts there and loads them. Runs: SANAD_E2E_RUN (one per line) or every
# `git config --global sanad.e2eRun "<repo>|<folder in it>|<test command>"`. None set: said, never silent.
if [ -n "${SANAD_E2E_RUN+set}" ]; then e2e_runs="$SANAD_E2E_RUN"; else e2e_runs="$(git config --global --get-all sanad.e2eRun 2>/dev/null || true)"; fi
[ "$e2e_runs" = "none" ] && e2e_runs=""   # tests: SANAD_E2E_RUN=none skips the machine's own runs
if [ -z "$e2e_runs" ]; then
  echo "E2E: skipped — no run set (git config --global --add sanad.e2eRun \"<repo>|<folder>|<test command>\")"
elif [ "$e2e_need" = skip ]; then
  echo "E2E: left out — $e2e_why"
else
  echo "E2E: runs — $e2e_why"
  while IFS='|' read -r e2e_repo e2e_dir e2e_cmd; do
    [ -n "$e2e_repo" ] || continue
    echo "E2E: $e2e_repo ($e2e_dir): $e2e_cmd"
    # shellcheck disable=SC2086 — the command is words, split on purpose
    if ! node "$CAND/claude/skills/gate/scripts/red-proof.mjs" --repo "$e2e_repo" --warm --parallel 1 --cwd "$e2e_repo/$e2e_dir" -- $e2e_cmd; then
      echo "ABORTED: the candidate's proof did not run end to end on the test machine; nothing was changed."; exit 3
    fi
  done <<< "$e2e_runs"
fi

# Replay (2026-11-19): the base and the candidate readers answer every saved command, reviewer report and
# session; each difference is printed with its command or line. It only prints, unless the owner set
# `git config --global sanad.replayBlocks true`: then a difference not on the release's approved lines
# (claude/scripts/replay/approved.txt) stops the install here, before any live write. SANAD_REPLAY=none skips it.
REPLAY_JS="$CAND/claude/scripts/replay/replay.mjs"
stamp e2e-done
if [ "${SANAD_REPLAY:-}" = "none" ]; then echo "REPLAY: skipped (SANAD_REPLAY=none)"
elif [ ! -f "$REPLAY_JS" ]; then echo "REPLAY: skipped (the candidate has no replay script)"
elif [ "$replay_need" = skip ]; then echo "REPLAY: left out — $replay_why"
else
  echo "REPLAY: runs — $replay_why"
  replay_args=(run --base "$BASE" --cand "$CAND" --corpus "${SANAD_STATE_DIR:-$HOME/.claude/state}/replay-corpus")
  [ -f "$CAND/claude/scripts/replay/approved.txt" ] && replay_args+=(--approved "$CAND/claude/scripts/replay/approved.txt")
  replay_rc=0; node "$REPLAY_JS" "${replay_args[@]}" || replay_rc=$?
  replay_blocks="$(git config --global --get sanad.replayBlocks 2>/dev/null || true)"
  if [ "$replay_rc" = 4 ] && [ "$replay_blocks" = "true" ]; then
    echo "ABORTED: the replay found differences that are not approved; nothing was changed."; exit 3
  fi
  if [ "$replay_rc" != 0 ] && [ "$replay_rc" != 4 ]; then   # 0 = clean or approved, 4 = not approved; the rest is an error
    if [ "$replay_blocks" = "true" ]; then
      echo "ABORTED: the replay crashed (exit $replay_rc); nothing was changed."; exit 3
    fi
    echo "REPLAY: it crashed (exit $replay_rc); the install goes on because sanad.replayBlocks is not true."
  fi
fi

stamp replay-done

# The native-runner test needs a real TypeScript install; use any repo's copy when the caller set none.
if [ -z "${WORKFLOW_TYPESCRIPT_RUNNER:-}" ]; then
  for c in "$HOME"/source/repos/*/node_modules/typescript/bin/tsc "$HOME"/source/repos/*/*/node_modules/typescript/bin/tsc; do
    [ -f "$c" ] && export WORKFLOW_TYPESCRIPT_RUNNER="$c" && break
  done
fi
# 2026-11-28 (owner, batch b task 4): both suites run at the same time, not one after the other. Each keeps its own
# command, log and verdict. So the machine is not busier than with one suite, the hook suite gets 2 test slots and
# the gate suite the rest (install-lists.mjs concurrency); a Node without --test-concurrency runs both as before.
# 2026-12-04: the check asked process.allowedNodeEnvironmentFlags for --test-concurrency. That list holds only the
# flags NODE_OPTIONS may carry, and this one is not among them (Node 25 and 26), so no install ever passed the limit:
# both suites ran about 30 test files at once and kept the PC at 100%. Node is now asked by a run with the flag.
conc_flag() {   # $1 = hooks|gate (both suites on this PC), or alone (the hook suite here, the gate suite on the other PC)
  [ -f "$LISTS" ] || return 0
  node --test-concurrency=1 -e 0 >/dev/null 2>&1 || return 0
  local n
  if [ "$1" = alone ]; then n="$(node "$LISTS" concurrency-alone here 2>/dev/null || true)"
  else n="$(node "$LISTS" concurrency "$1" 2>/dev/null || true)"; fi
  case "$n" in ''|*[!0-9]*) return 0;; esac
  printf -- '--test-concurrency=%s' "$n"
}
# 2026-11-17 (audit I1): a suite passes only with exit 0 AND a finished summary: "ℹ fail 0" and a pass count above 0.
# The summary adds to the exit; it never replaces it.
suite_ok() {   # $1 = the runner's own exit, $2 = its log
  [ "$1" -eq 0 ] && grep -aqE '^ℹ fail 0[[:space:]]*$' "$2" && grep -aqE '^ℹ pass [1-9][0-9]*[[:space:]]*$' "$2" \
    && ! grep -aqE '^ℹ fail [1-9]' "$2"
}
# A suite that failed only in tests with a wall-clock limit (install-lists.mjs TIME_LIMIT_TESTS, HELPER_LIMIT_FILES) runs
# their files again, each alone, after both suites; they must pass there. Any other failing test is a real failure.
again_ok() {   # $1 = hooks|gate, $2 = its tests folder, or `there` (the copy on the other PC), $3 = its log; true when the files ran again alone and passed
  [ -f "$LISTS" ] || return 1
  local files; files="$(node "$LISTS" retry "$3" "$1" 2>/dev/null || echo NONE)"
  { [ -n "$files" ] && [ "$files" != NONE ]; } || return 1
  # 2026-12-04: one file at a time (together they share the machine again), and each test that failed must show a pass:
  # a test that skips itself when it runs again proves nothing.
  local rc file one="${3%.log}-again-one.log" again="${3%.log}-again.log"
  : > "$again"
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    rc=0
    if [ "$2" = there ]; then bash "$SUITES_SH" again "$SW" "$1" "$file" "$one" || rc=$?
    else (cd "$2" && env -u FORCE_COLOR NO_COLOR=1 SANAD_SUITES=here node --test --test-reporter=spec "$file" < /dev/null) > "$one" 2>&1 || rc=$?; fi
    { echo "== $file"; cat "$one"; } >> "$again"
    # No answer from the other PC for this run alone (exit 75) is no verdict: nothing failed, and nothing passed.
    if [ "$2" = there ] && [ "$rc" = 75 ]; then again_lost="$(grep '^SUITES: ' "$one" | tail -1)"; again_lost="${again_lost:-SUITES: run here — the answer for $file, run alone, did not come back from $suites_host}"; return 1; fi
    suite_ok "$rc" "$one" && node "$LISTS" passed-alone "$3" "$one" "$file" || { echo "  $file did not pass alone (log: $again)"; return 1; }
  done <<< "$files"
  echo "SUITE $1: only test files with a wall-clock limit failed under the load of both suites, and they passed alone: $(printf '%s ' $files)(log: $again)"
}
summary() { grep -aE '^ℹ (pass|fail)' "$1" 2>/dev/null | tr '\n' ' ' || true; }   # $1 = a suite's log
name_failures() {   # the failing tests of each log named, ten at most for each
  local log
  for log in "$@"; do
    { grep -aE '^✖ ' "$log" 2>/dev/null || true; } | grep -v '^✖ failing tests:' | sed -E 's/ \([0-9.]+ms\)$//' | sort -u | head -10 \
      | sed "s|^✖ |  failed ($(basename "$log" .log)): |" || true   # a log with no failing line is not an error
  done
}

# 2026-12-04 (owner): "This PC is the manager: it edits, commits and runs the sessions. Everything heavy runs on the
# other PC", and the same day: "the gate group runs there and the hook group runs here, at the same time, so an install
# takes about the time of the longer group. This PC must stay usable while it runs". Both suites of one install kept
# this PC at 100% for 13 to 15 minutes. With another PC set (git config --global sanad.remoteHost), both suites now
# run BEFORE the first live write, on a copy of the files this PC will hold after the install (the candidate's
# scripts/remote/remote-suites.sh builds it): the gate suite on the other PC, the hook suite here with fewer test
# slots (install-lists.mjs concurrency-alone). A failing test stops the install with nothing changed. After the write
# only the test files that need this PC run here (install-lists.mjs run-here). "A second PC is an option, never a
# need": with no other PC, or no answer from it, one line says so and both suites run here after the write, as
# before. SANAD_SUITES=here asks for that.
SUITES_SH="$CAND/claude/scripts/remote/remote-suites.sh"; LOCK_JS="$CAND/claude/skills/gate/scripts/test-machine-lock.mjs"
SW=""; suites_before=0; suites_keep=0; suites_lock_pid=; hooks_pid=; gate_pid=; again_lost=""
suites_host="$(git config --global --get sanad.remoteHost 2>/dev/null || true)"
# A proof and a test run never share the test machine (test-machine-lock.mjs): this install holds its 'check' side
# while the gate suite runs there. A proof that runs there is waited for, SANAD_SUITES_WAIT_SECONDS (1800) at most.
# The hold ends when this install says so (lock.stop) or when this install is gone, never by a clock of its own
# (2026-12-04, review: a suite allowed to run longer than the hold lost the machine to a proof).
hold_machine() {
  local told=0 me
  me="$(cat "/proc/$$/winpid" 2>/dev/null || echo $$)"   # Git Bash numbers its processes its own way; Node needs the Windows one
  : > "$SW/lock.out"
  node "$LOCK_JS" hold "$suites_host" check workflow-install "$SW/lock.stop" "${SANAD_SUITES_WAIT_SECONDS:-1800}" 0 "$me" > "$SW/lock.out" 2>&1 & suites_lock_pid=$!
  until grep -qx 'HELD' "$SW/lock.out" 2>/dev/null; do
    if [ "$told" = 0 ] && grep -q '^TEST MACHINE: waiting' "$SW/lock.out" 2>/dev/null; then grep '^TEST MACHINE: waiting' "$SW/lock.out" || true; told=1; fi
    if ! kill -0 "$suites_lock_pid" 2>/dev/null; then
      wait "$suites_lock_pid" 2>/dev/null || true; suites_lock_pid=
      { grep -v -e '^HELD$' -e '^TEST MACHINE: waiting' "$SW/lock.out" 2>/dev/null || true; }
      echo "SUITES: run here — $suites_host could not be held for this install's gate suite"
      return 1
    fi
    sleep 1
  done
}
drop_machine() {   # lets the other PC go and removes the copy there
  if [ -n "$suites_lock_pid" ]; then : > "$SW/lock.stop"; wait "$suites_lock_pid" 2>/dev/null || true; suites_lock_pid=; fi
  { bash "$SUITES_SH" clean "$SW" 2>/dev/null || true; } | { grep '^SUITES: ' || true; }   # a folder that stays there is said
}
if [ "${SANAD_SUITES:-}" = here ]; then echo "SUITES: run here — SANAD_SUITES=here"
elif [ -z "$suites_host" ]; then echo "SUITES: run here — no other PC is set (git config --global sanad.remoteHost <its ssh name>)"
elif [ ! -f "$SUITES_SH" ] || [ ! -f "$LISTS" ] || [ ! -f "$LOCK_JS" ]; then
  echo "SUITES: run here — the candidate has no remote-suites.sh, install-lists.mjs or test-machine-lock.mjs"
else
  SW="$(mktemp -d "${TMPDIR:-/tmp}/workflow-install-suites.XXXXXX")"
  # Git Bash names its temp folder /tmp, which no Windows program can open: the logs of a failing suite are named by their Windows path.
  if command -v cygpath >/dev/null 2>&1; then SW="$(cygpath -m "$SW")"; fi
  printf '%s\n' "${changed[@]}" "${removed[@]}" > "$SW/changed.txt"
  if bash "$SUITES_SH" stage "$CAND" "$C" "$A" "$X" "$SW/changed.txt" "$SW" && hold_machine && bash "$SUITES_SH" send "$suites_host" "$SW"; then
    echo "SUITES: before the install, on the files this PC will hold after it — the gate suite on $suites_host, the hook suite here"
    hooks_conc="$(conc_flag alone)"; hooks_rc=0; there_rc=0
    stamp suites-before-start
    bash "$SUITES_SH" run "$SW" gate > "$SW/run-gate.out" 2>&1 & gate_pid=$!
    # The second reporter writes the test file of each skipped test (skipped-files.mjs), as the runner on the other PC does.
    # shellcheck disable=SC2086 — an empty flag is no word
    (cd "$SW/stage/claude/hooks/tests" && env -u FORCE_COLOR NO_COLOR=1 SANAD_SUITES=here node --test $hooks_conc --test-reporter=spec --test-reporter-destination=stdout \
      --test-reporter=../../scripts/remote/skipped-files.mjs "--test-reporter-destination=$SW/skipped-hooks.txt") > "$SW/tests-hooks.log" 2>&1 & hooks_pid=$!
    wait "$hooks_pid" || hooks_rc=$?
    wait "$gate_pid" || there_rc=$?
    hooks_pid=; gate_pid=
    stamp suites-before-done
    gate_rc="$(sed -n 's/^RAN .* gate \([0-9][0-9]*\)$/\1/p' "$SW/run-gate.out" | tail -1)"
    if [ "$there_rc" != 0 ] || [ -z "$gate_rc" ]; then
      # No verdict came back from the other PC: nothing is judged from this run, and both suites run here after the write.
      grep '^SUITES: ' "$SW/run-gate.out" || echo "SUITES: run here — the gate suite's run on $suites_host stopped (exit $there_rc) with no result"
    else
      hooks="$(summary "$SW/tests-hooks.log")"; gate="$(summary "$SW/tests-gate.log")"
      echo "hooks: $hooks"; echo "gate: $gate"
      failed=0
      suite_ok "$hooks_rc" "$SW/tests-hooks.log" || again_ok hooks "$SW/stage/claude/hooks/tests" "$SW/tests-hooks.log" || { echo "  suite failed (tests-hooks): exit $hooks_rc, summary: ${hooks:-none}"; failed=1; }
      # A file run again alone there whose answer did not come back (again_lost) is no failed test: the other PC stopped
      # answering, so nothing is judged from the gate run and both suites run here after the write.
      suite_ok "$gate_rc" "$SW/tests-gate.log" || again_ok gate there "$SW/tests-gate.log" || [ -n "$again_lost" ] || { echo "  suite failed (tests-gate): exit $gate_rc, summary: ${gate:-none}"; failed=1; }
      if [ "$failed" = 1 ]; then
        name_failures "$SW/tests-hooks.log" "$SW/tests-gate.log"
        drop_machine; suites_keep=1   # the logs stay in $SW for reading; no backup folder is made, so the same release name can run again
        echo "Full test output: $SW/tests-hooks.log and $SW/tests-gate.log"
        echo "A test that fails only on $suites_host: SANAD_SUITES=here before the same command runs both suites on this PC."
        echo "TESTS FAILED before the install (the gate suite on $suites_host, the hook suite here); nothing was changed."
        exit 2
      fi
      if [ -n "$again_lost" ]; then echo "$again_lost"; else suites_before=1; fi
    fi
  fi
  drop_machine
fi

# The second drift guard (2026-11-17, audit I2): see drift_guard above. Still nothing written here.
drift_guard || { echo "ABORTED: live files changed during the end-to-end runs; nothing was changed."; exit 1; }

# Backup and manifest, complete, before the first live write (2026-11-17, audit I2: the old restore command
# copied the backup over the live folders and so left every ADDED file behind). manifest.txt names what a
# rollback undoes: "replaced <path>" and "removed <path>" (copied back from this folder), "added <path>"
# (deleted) and "added-dir <live folder>" (a folder the install makes; removed when empty again).
mkdir -p "$B"; : > "$B/manifest.txt"
# The logs of both suites, when they ran before this write (2026-12-04): kept beside the backup, as the logs of a run here are.
if [ "$suites_before" = 1 ]; then
  cp "$SW"/tests-*.log "$B/"
  for _f in "$SW"/skipped-*.txt; do [ ! -f "$_f" ] || cp "$_f" "$B/"; done   # the test file of each skipped test, for run-here below
fi
for f in "${changed[@]}"; do
  L="$(live "$f")"
  if [ -f "$L" ]; then mkdir -p "$B/$(dirname "$f")"; cp -p "$L" "$B/$f"; echo "replaced $f" >> "$B/manifest.txt"
  else
    echo "added $f" >> "$B/manifest.txt"
    d="$(dirname "$L")"; while [ ! -d "$d" ]; do echo "added-dir $d" >> "$B/manifest.txt"; d="$(dirname "$d")"; done
  fi
done
for f in "${removed[@]}"; do
  L="$(live "$f")"
  if [ -f "$L" ]; then mkdir -p "$B/$(dirname "$f")"; cp -p "$L" "$B/$f"; echo "removed $f" >> "$B/manifest.txt"; fi
done
phase=writing   # from here until both suites pass, any exit rolls the manifest back (the EXIT trap)
# Only a hard kill (no trap runs) leaves the lock and half-written live files: the note says how to undo it.
printf '%s, writing live files since %s; if it was killed, undo it by hand from %s\n' "$NAME" "$(date -u +%Y-%m-%dT%H:%MZ)" "$B/manifest.txt" > "$LOCK/owner"
for f in "${changed[@]}"; do L="$(live "$f")"; mkdir -p "$(dirname "$L")"; cp "$CAND/$f" "$L"; done
for f in "${removed[@]}"; do rm -f "$(live "$f")"; done
echo "INSTALLED ${#changed[@]} changed, ${#removed[@]} removed. Backup: $B"
# 2026-12-04 (review): the files this PC now holds must be, byte for byte, the files both suites read before the write.
# A candidate file edited while they ran was installed with bytes no test had read, and a live file another session
# changed meanwhile was kept. Then nothing of that run is reused: one line, and both whole suites run here on the
# installed files, as before this change.
still_tested() {   # true when this PC holds the files the suites read; else one line says which file differs
  local out
  if out="$(bash "$SUITES_SH" same "$C" "$A" "$X" "$SW" 2>&1)"; then return 0; fi
  printf '%s\n' "$out" | grep '^SUITES: ' || echo "SUITES: run here — the installed files could not be compared with the files the suites read"
  return 1
}
if [ "$suites_before" = 1 ] && ! still_tested; then suites_before=0; fi

# --test-reporter=spec: Node 22 prints TAP ("# pass N") when stdout is not a terminal; without it
# the "ℹ pass N" lines are missing and the install ends with exit 1 (seen on the Sanad CI).
# `|| rc=$?`: a failing suite exits non-zero, and under pipefail that ended the script silently,
# before the lines below (seen 2026-11-05).
# 2026-11-14: each suite's full output is kept beside the backup, and a failing test is named below (an
# install printed "fail 1" and the output was gone, so nobody could tell which test failed).
# 2026-11-17 (audit I1): both commands ended in `|| true` and only "fail [1-9]" was searched, so a runner
# that could not start (exit 42, no summary at all) read as a clean install. Each suite's own exit is kept
# now, and suite_ok above judges it.
suites_here() {   # what must run on the installed files; a failing test is exit 2, and the EXIT trap puts the old files back
hooks_rc=0; gate_rc=0
# The test files each suite runs here: none named = the whole suite, `-` = no file. With both suites already passed
# before the write (2026-12-04), only the files install-lists.mjs run-here names run now, on the installed files: the
# ones that read what is installed on this PC, and each file with a test that did not run before the write. A list
# that cannot be made means the whole suite.
hooks_files=""; gate_files=""; hooks_log="$B/tests-hooks.log"; gate_log="$B/tests-gate.log"
if [ "$suites_before" = 1 ]; then
  here_files() {   # $1 = hooks|gate, $2 = its installed tests folder → the file names on one line, `*` (the whole suite) or nothing
    local files; files="$(node "$LISTS" run-here "$1" "$B/tests-$1.log" "$B/skipped-$1.txt" "$2" 2>/dev/null)" || files='*'
    files="$(printf '%s' "$files" | tr '\n' ' ')"; printf '%s' "${files% }"
  }
  here_say() {   # $1 = hooks|gate, $2 = its answer of here_files
    case "$2" in
      '*') echo "SUITES: the whole $1 suite runs here again — the files of the tests that were skipped before the write are not known for sure" ;;
      '') echo "SUITES: no $1 test file needs this PC" ;;
      *) echo "SUITES: $1 test files that run here, on the installed files: $2" ;;
    esac
  }
  hooks_files="$(here_files hooks "$C/hooks/tests")"; gate_files="$(here_files gate "$C/skills/gate/tests")"
  here_say hooks "$hooks_files"; here_say gate "$gate_files"
  case "$hooks_files" in '*') hooks_files="" ;; '') hooks_files=- ;; esac
  case "$gate_files" in '*') gate_files="" ;; '') gate_files=- ;; esac
  hooks_log="$B/tests-hooks-here.log"; gate_log="$B/tests-gate-here.log"
fi
hooks_conc="$(conc_flag hooks)"; gate_conc="$(conc_flag gate)"
stamp suites-start
# Colour off (audit I1 follow-up): FORCE_COLOR put a colour code before each summary line, so a green suite read as "no summary".
# SANAD_SUITES=here (2026-12-04): a test that runs an installer of its own never sends a suite to another PC.
if [ "$hooks_files" != - ]; then
  # shellcheck disable=SC2086 — an empty flag is no word, and the file names are words
  (cd "$C/hooks/tests" && env -u FORCE_COLOR NO_COLOR=1 SANAD_SUITES=here node --test $hooks_conc --test-reporter=spec $hooks_files) > "$hooks_log" 2>&1 & hooks_pid=$!
fi
if [ "$gate_files" != - ]; then
  # shellcheck disable=SC2086
  (cd "$C/skills/gate/tests" && env -u FORCE_COLOR NO_COLOR=1 SANAD_SUITES=here node --test $gate_conc --test-reporter=spec $gate_files) > "$gate_log" 2>&1 & gate_pid=$!
fi
[ -z "$hooks_pid" ] || wait "$hooks_pid" || hooks_rc=$?
[ -z "$gate_pid" ] || wait "$gate_pid" || gate_rc=$?
hooks_pid=; gate_pid=
stamp suites-done
# The summary of each whole suite: this run, or the one before the write (its logs are in the backup folder).
hooks="$(summary "$B/tests-hooks.log")"; gate="$(summary "$B/tests-gate.log")"
if [ "$suites_before" = 1 ]; then echo "hooks here: $(summary "$hooks_log")"; echo "gate here: $(summary "$gate_log")"
else echo "hooks: $hooks"; echo "gate: $gate"; fi
failed=0
if [ "$hooks_files" != - ]; then
  suite_ok "$hooks_rc" "$hooks_log" || again_ok hooks "$C/hooks/tests" "$hooks_log" || { hooks_sum="$(summary "$hooks_log")"; echo "  suite failed ($(basename "$hooks_log" .log)): exit $hooks_rc, summary: ${hooks_sum:-none}"; failed=1; }
fi
if [ "$gate_files" != - ]; then
  suite_ok "$gate_rc" "$gate_log" || again_ok gate "$C/skills/gate/tests" "$gate_log" || { gate_sum="$(summary "$gate_log")"; echo "  suite failed ($(basename "$gate_log" .log)): exit $gate_rc, summary: ${gate_sum:-none}"; failed=1; }
fi
if [ "$failed" = 1 ]; then
  name_failures "$hooks_log" "$gate_log"
  echo "Full test output: $hooks_log and $gate_log"
  echo "TESTS FAILED after install."
  exit 2   # phase is still "writing": the EXIT trap rolls the install back and says so (2026-11-17, audit I2)
fi
}
suites_here
# 2026-12-04 (re-check): a live file that changed while only the chosen test files ran here was kept, and the release was
# recorded on the verdict of the run before the write. The files are compared once more: when they are no longer the
# tested ones, both whole suites run here on them, as an install with no other PC runs them.
if [ "$suites_before" = 1 ] && ! still_tested; then suites_before=0; suites_here; fi
# The release line is written only now, for an install that stays (2026-11-17, audit I2: it used to be
# written before the verdict, so a failed install was logged as a release).
{ printf -- '- %s · %s · changed: %s' "$(date -u +%Y-%m-%dT%H:%MZ)" "$NAME" "${changed[*]}"
  [ ${#removed[@]} -gt 0 ] && printf ' · removed: %s' "${removed[*]}"
  printf ' · hooks: %s· gate: %s' "$hooks" "$gate"
  [ "$suites_before" = 1 ] && printf '· before the write: the gate suite on %s, the hook suite here' "$suites_host"
  printf '\n'; } >> "$C/backups/RELEASES.md"
phase=done
