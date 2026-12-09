#!/usr/bin/env bash
# workflow-install.sh — install a tested workflow candidate as one versioned release.
#
# Usage: bash ~/.claude/scripts/workflow-install.sh <candidate> <base> <release-name>     install
#        bash ~/.claude/scripts/workflow-install.sh check <release-name>                  the background check (the install starts it)
#        bash ~/.claude/scripts/workflow-install.sh wait <release-name>                   waits for the background check, prints its answer
#        bash ~/.claude/scripts/workflow-install.sh review <release-name> keep <report file>
#        bash ~/.claude/scripts/workflow-install.sh review <release-name> undo <report file> <why>
#   <candidate>  scratch copy with claude/... (mirrors ~/.claude), agents/skills/... (mirrors ~/.agents/skills), and codex/... (config.toml, AGENTS.md and agents/ in ~/.codex)
#   <base>       the untouched copy the candidate was made from (the drift reference)
#   Env: SANAD_INSTALL=whole (the install of before: every suite before the install counts), SANAD_REVIEW=<the other
#   engine's review report, read before the install>, SANAD_CHECK_WAIT_SECONDS (7200: the longest wait for a running
#   background check).
#
# 0. The last release first: when ~/.claude/backups/.pending names one whose background check is not closed, this install
#    waits for that check, or runs it, and goes on only once that release is kept or undone.
# 1. Changed = files that differ between base and candidate (added, edited or removed).
#    Review first: a change to a pass-or-stop file (install-lists.mjs review-first) is read by the other engine BEFORE the
#    install; without SANAD_REVIEW=<its report> it stops here, exit 5, nothing changed. Any other change is read after the
#    install, and its answer is recorded with `review`.
# 2. Drift guard: every changed live file must still equal its base copy; otherwise abort untouched.
#    With another PC set (sanad.remoteHost) and SANAD_SUITES not `here`, it is asked whether it answers, before any test:
#    at its saved address, by its name, at each sanad.remoteAddress (remote-suites.sh reach). None answers: one ASK line
#    with the command that saves its new address and the command that runs this install on this PC; exit 6, nothing changed.
#    Then the end-to-end runs on the test machine (sanad.e2eRun), with the candidate's own proof script,
#    and the drift guard once more, right before the first live write.
# 3. The fast path: only the test files the change added or edited, plus time-limit-list.test.mjs (install-lists.mjs
#    changed-tests), run before the write, on a copy of the files this PC will hold after the install. One fails: exit 2,
#    nothing changed. Every other test runs after the write, in the background check.
# 4. Back up every replaced/removed live file to ~/.claude/backups/<release-name>/, with manifest.txt:
#    every replaced, added and removed path. Install.
# 5. The fast path: both whole suites run after the install, in the background (`check`: on the other PC when one is set,
#    else here, one after the other). A failing test, or a review by the other engine that says undo, puts the previous
#    files back, except a file that changed after the install (it is named); before that undo, every test file that failed
#    runs once more alone, and the undo happens only when one fails again. `wait` prints the answer. The line in
#    ~/.claude/backups/RELEASES.md is written once both suites passed and the review is done.
#    The whole install (SANAD_INSTALL=whole, or a step of the fast path that cannot be done): install and run the hook
#    and gate suites. Both pass: one line in ~/.claude/backups/RELEASES.md.
#    One fails, or the install breaks half way: the manifest is undone (old files back, added files gone)
#    and the exit is non-zero. The backup folder and both suite logs stay for reading.
#    With another PC set (git config --global sanad.remoteHost), both suites run BEFORE step 4, on a copy of the files
#    this PC will hold after the install: the gate suite on the other PC, the hook suite here. A failing test then
#    stops the install with nothing changed, and after the write only the test files that need this PC run here.
#    No other PC, or no answer from it: one `SUITES: run here — <why>` line, and both suites run here as above.
# One install at a time: the lock is the folder ~/.claude/backups/.install.lock, with the process id of its holder; a lock
# whose process is gone is cleared with one LOCK line (take_install_lock). One background check at a time:
# ~/.claude/backups/.check.lock, with the process id of its holder.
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
SELF="${BASH_SOURCE[0]}"   # this scratch copy: the background check runs from it, so the version that wrote its state reads it

# 2026-12-05: the modes. Without a mode word the arguments are an install's.
MODE=install
case "${1:-}" in check|wait|review) MODE="$1"; shift ;; esac
if [ "$MODE" = install ]; then
CAND="${1:?candidate dir}"; BASE="${2:?base dir}"; NAME="${3:?release name}"
else NAME="${1:-}"; CAND=""; BASE=""; fi
C="$HOME/.claude"; A="$HOME/.agents/skills"; X="$HOME/.codex"
B="$C/backups/$NAME"
HOW="bash ~/.claude/scripts/workflow-install.sh"; TAB=$'\t'
# The settings of this run are read once and taken out of the environment: a test of a suite that starts an installer
# of its own must not inherit them. WORKFLOW_INSTALL_HANDED=1: the install made the check lock for this check.
INSTALL_MODE="${SANAD_INSTALL:-}"; review_given=0; review_value=""
if [ -n "${SANAD_REVIEW+set}" ]; then review_given=1; review_value="$SANAD_REVIEW"; fi
CHECK_WAIT="${SANAD_CHECK_WAIT_SECONDS:-7200}"; case "$CHECK_WAIT" in ''|*[!0-9]*) CHECK_WAIT=7200 ;; esac
handed="${WORKFLOW_INSTALL_HANDED:-0}"
unset SANAD_INSTALL SANAD_REVIEW SANAD_CHECK_WAIT_SECONDS WORKFLOW_INSTALL_HANDED
# A release name is one folder name in every mode (2026-12-06, review: an install named docs/update was installed, and
# check, wait and review refused that name, so its printed commands could not close it).
case "$NAME" in
  ''|.|..|*/*|*\\*)
    echo "usage: $HOW <candidate> <base> <release-name>"
    echo "       $HOW check|wait <release-name>"
    echo "       $HOW review <release-name> keep <report file>"
    echo "       $HOW review <release-name> undo <report file> <why>"
    echo "  (a release name is one folder name: no / or \\)"
    exit 2 ;;
esac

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
  # 2026-12-05: the copy the tests of the changed files read is removed; after a failing test their logs stay (fast_keep).
  if [ -n "${FW:-}" ] && [ -d "$FW" ]; then
    if [ "${fast_keep:-0}" = 1 ]; then rm -rf "$FW/stage"; else rm -rf "$FW"; fi
  fi
  if [ -n "${said_out:-}" ]; then [ "${said_shown:-1}" = 1 ] || cat "$said_out" 2>/dev/null; rm -f "$said_out"; fi
  if [ "$phase" = writing ]; then
    if rollback; then echo "ROLLED BACK: the previous files are live again"
    else
      echo "ROLLBACK NOT COMPLETE: finish it by hand from $B/manifest.txt (copy each 'replaced' and 'removed' path back from $B, delete each 'added' one)"
      status=4
    fi
    [ "$status" -ne 0 ] || status=1
    # 2026-12-05: a release with a state file (the fast path, or since 2026-12-06 a whole install whose review is open) that
    # an install rolled back is closed by that rollback: no check runs for it, and no review closes it.
    if [ -f "$B/check.txt" ]; then
      if [ "$status" = 4 ]; then state_add "$B" result "undo-not-complete the install ended with exit $status before it was done, and its rollback is not complete"
      else state_add "$B" result "undone the install ended with exit $status before it was done, and it was rolled back"; fi
    fi
  fi
  # 2026-12-05 (spec of the fast path): only a failing test undoes a release that is live. A background check that ends any
  # other way (a signal, a killed process, a step that breaks) writes "suites error <exit>" and changes no file; .pending
  # stays, so `wait` or the next install runs the check again.
  if [ "${check_running:-0}" = 1 ]; then
    state_add "$B" suites "error $status"
    echo "CHECK ERROR $NAME: the background check ended with exit $status and gave no answer (log: $B/check.log)"
  fi
  [ "${check_locked:-0}" != 1 ] || free_check_lock
  if [ "$locked" = 1 ]; then rm -f "$LOCK/owner" "$LOCK/pid"; rmdir "$LOCK" 2>/dev/null; fi
  if [ "$made_backups" = 1 ]; then rmdir "$C/backups" 2>/dev/null; fi   # an abort leaves nothing new behind
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP

# 2026-12-05 (owner): "The fast path for a change to Sanad itself:
# 1. A change that touches no pass-or-stop file: once the tests of the changed files pass, it is installed at once and I
#    get the push commands. The full test groups and one review by the other engine then run in the background, on the
#    other PC when one is set.
# 2. If a background test fails, or the review finds that a builder who follows the printed steps gets a wrong pass, the
#    install is undone by itself and I get one line that says why.
# 3. A change that touches a pass-or-stop file (anything under hooks/, the proof tools, pre-review, evidence, the size
#    check, the "ready" check, the installer itself) keeps one review by the other engine before the install. Its full
#    test groups still run in the background after it.
# 4. A new install waits for the background check of the last one.
# 5. With one PC only it works the same, and the background run uses at most half the cores."
# The state of a release whose whole suites run after its install is in its backup folder: check.txt holds lines
# "<key> <value>", added one after the other; the last line of a key wins (suites, review, result, line, here). A release is
# closed when it has a result. .pending names the release whose check is not closed. The process that runs a check holds
# .check.lock, with its process id in it; a lock whose process is gone is taken over.
PENDING="$C/backups/.pending"; CHECK_LOCK="$C/backups/.check.lock"; check_locked=0; check_running=0
summary() { grep -aE '^ℹ (pass|fail)' "$1" 2>/dev/null | tr '\n' ' ' || true; }   # $1 = a suite's log
stamp() { echo "TIME: $1 $(date -u +%H:%M:%S)"; }
# 2026-12-09 (owner: "One PC is the default and must stay usable"; cores.mjs): self_pid is the Windows process number of
# this shell (Git Bash keeps it in /proc/$$/winpid), so cores.mjs can hold it to the core limit; the processes it starts
# later inherit the limit.
self_pid() { if [ -r "/proc/$$/winpid" ]; then cat "/proc/$$/winpid"; else echo "$$"; fi; }
hold_cores() {   # $1 = cores.mjs, $2 = what is held, $3 = --here when it runs here because the other PC could not be used
  [ -f "$1" ] || return 0
  node "$1" apply --pid "$(self_pid)" --what "$2" ${3:+"$3"} || true
}
state_get() {   # $1 = a release folder, $2 = a key: the value of its last line, or nothing
  { sed -n "s/^$2 //p" "$1/check.txt" 2>/dev/null || true; } | tail -1 | tr -d '\r'
}
state_add() {   # $1 = a release folder, $2 = a key, $3 = its value, kept on one line
  printf '%s %s\n' "$2" "$(printf '%s' "$3" | tr '\r\n' '  ')" >> "$1/check.txt"
}
file_name() { local n="${1##*/}"; printf '%s' "${n##*\\}"; }   # a report file's name: the part after the last / or \
readable_report() {   # $1 = a report file: there, readable and not empty, its name on one line
  case "$1" in ''|*$'\n'*|*$'\r'*) return 1 ;; esac
  [ -f "$1" ] && [ -r "$1" ] && [ -s "$1" ]
}
abs_path() { case "$1" in /*|[A-Za-z]:[\\/]*) printf '%s' "$1" ;; *) printf '%s/%s' "$PWD" "$1" ;; esac; }
same_command() {   # this install's command, to paste again from any folder: its settings, then its paths, each quoted for bash
  local out="" p
  [ -z "$INSTALL_MODE" ] || out="SANAD_INSTALL=$(printf '%q' "$INSTALL_MODE") "
  [ "$review_given" != 1 ] || out="${out}SANAD_REVIEW=$(printf '%q' "$(abs_path "$review_value")") "
  out="$out$HOW"
  for p in "$CAND" "$BASE"; do out="$out $(printf '%q' "$(abs_path "$p")")"; done
  printf '%s %s' "$out" "$(printf '%q' "$NAME")"
}
is_release() { [ -f "$B/check.txt" ]; }
check_lock_live() {   # true while a live process holds the check lock; a lock with no process id yet counts for one minute
  [ -d "$CHECK_LOCK" ] || return 1
  local p; p="$(tr -d '\r\n ' < "$CHECK_LOCK/pid" 2>/dev/null || true)"
  if [ -n "$p" ]; then
    case "$p" in *[!0-9]*) return 1 ;; esac
    if kill -0 "$p" 2>/dev/null; then return 0; fi
    return 1
  fi
  [ -z "$(find "$CHECK_LOCK" -maxdepth 0 -mmin +1 2>/dev/null)" ]
}
# A lock whose process is gone is taken over by one process at a time: the taker holds .check.take (a folder, so two can
# never both make it) and looks again under it (2026-12-06, review: two `wait` commands after a killed check both removed
# the dead lock and both took it; one recorded KEPT while the other undid the release). A .check.take older than a minute
# was left by a taker that was killed, and is removed.
take_check_lock() {   # true when this process holds the check lock now; false while a live process holds it
  local i take="$CHECK_LOCK.take"
  for i in 1 2 3 4 5; do
    if mkdir "$CHECK_LOCK" 2>/dev/null; then echo "$$" > "$CHECK_LOCK/pid"; check_locked=1; return 0; fi
    if [ "$(tr -d '\r\n ' < "$CHECK_LOCK/pid" 2>/dev/null || true)" = "$$" ]; then check_locked=1; return 0; fi
    ! check_lock_live || return 1
    if mkdir "$take" 2>/dev/null; then
      if [ -d "$CHECK_LOCK" ] && ! check_lock_live; then rm -rf "$CHECK_LOCK"; fi
      if mkdir "$CHECK_LOCK" 2>/dev/null; then echo "$$" > "$CHECK_LOCK/pid"; check_locked=1; rmdir "$take" 2>/dev/null || true; return 0; fi
      rmdir "$take" 2>/dev/null || true
    else
      [ -z "$(find "$take" -maxdepth 0 -mmin +1 2>/dev/null)" ] || rmdir "$take" 2>/dev/null || true
      sleep 1
    fi
  done
  return 1
}
free_check_lock() {
  if [ "$(tr -d '\r\n ' < "$CHECK_LOCK/pid" 2>/dev/null || true)" = "$$" ]; then rm -rf "$CHECK_LOCK"; fi
  check_locked=0
}
wait_check_free() {   # waits while a live process holds the check lock; false after SANAD_CHECK_WAIT_SECONDS
  local start=$SECONDS
  while check_lock_live; do
    [ $((SECONDS - start)) -lt "$CHECK_WAIT" ] || return 1
    sleep 1
  done
}
drop_pending() {   # $1 = a release name: .pending is removed when it names that release
  if [ "$(head -1 "$PENDING" 2>/dev/null | tr -d '\r\n')" = "$1" ]; then rm -f "$PENDING"; fi
}
kept_line() {   # $1 = a release name, $2 = its folder
  echo "KEPT $1: both whole suites passed in the background (hooks: $(summary "$2/tests-hooks.log")· gate: $(summary "$2/tests-gate.log"))"
}
answer() {   # $1 = a release name, $2 = its folder, $3 = the exit of a check that gave no answer: its answer line(s), and the exit
  local result suites review moved rc="${3:-}"
  result="$(state_get "$2" result)"; suites="$(state_get "$2" suites)"; review="$(state_get "$2" review)"
  # 2026-12-08 (owner): "It never moves the suites to this PC without telling me." A check that ran the whole suites here
  # while another PC is set (check.txt `here <why>`) says so before its verdict; a check with no verdict says nothing of it.
  moved="$(state_get "$2" here)"
  case "$result" in kept|"undone "*|"undo-not-complete "*) ;; *) [ "$suites" = passed ] || moved="" ;; esac
  [ -z "$moved" ] || echo "SUITES: ran on this PC — $moved"
  case "$result" in
    kept) kept_line "$1" "$2"; return 0 ;;
    "undone "*) echo "UNDONE $1: ${result#undone } — the previous files are live again"; return 2 ;;
    "undo-not-complete "*) echo "UNDO NOT COMPLETE $1: ${result#undo-not-complete }. Settle them by hand from $2/manifest.txt"; return 4 ;;
  esac
  if [ "$suites" = passed ]; then
    kept_line "$1" "$2"
    case "$review" in "before "*|"kept "*|"undo "*) ;; *) echo "REVIEW: still open for $1 — $HOW review $1 keep|undo <report file> [\"why\"]" ;; esac
    return 0
  fi
  case "$suites" in "error "*) rc="${suites#error }" ;; esac
  echo "CHECK ERROR $1: the background check ended with exit ${rc:-unknown} and gave no answer (log: $2/check.log)"
  return 3
}
# S1 (owner 4): the release .pending names is closed before this install changes anything. A check that runs is waited
# for; one that nobody runs (its process was killed) runs now, here. An undone release lets this install go on (its drift
# guard judges this candidate against the files that are live again); a review that is still open, an undo that is not
# complete, or a check with no answer stops it.
last_release_first() {
  [ -f "$PENDING" ] || return 0
  local last LB start=$SECONDS waited=0 ran=0 rc="" result suites review
  last="$(head -1 "$PENDING" 2>/dev/null | tr -d '\r\n' || true)"
  LB="$C/backups/$last"
  case "$last" in ''|.|..|*/*|*\\*) LB="" ;; esac
  if [ -z "$LB" ] || [ ! -f "$LB/check.txt" ]; then
    echo "ABORTED: $PENDING names no release with a background check (${last:-an empty line}); settle it by hand, then remove $PENDING; nothing was changed."
    exit 1
  fi
  while [ -z "$(state_get "$LB" result)" ]; do
    if check_lock_live; then
      if [ "$waited" = 0 ]; then echo "WAITING: the background check of $last still runs; this install goes on when it ends"; waited=1; fi
      if [ $((SECONDS - start)) -ge "$CHECK_WAIT" ]; then
        echo "ABORTED: the background check of $last still runs after $CHECK_WAIT s; nothing was changed. If none runs, remove $CHECK_LOCK"
        exit 1
      fi
      sleep 1; continue
    fi
    [ "$ran" = 0 ] || break
    suites="$(state_get "$LB" suites)"; review="$(state_get "$LB" review)"
    case "$suites" in
      passed) case "$review" in "before "*|"kept "*|"undo "*) ;; *) break ;; esac ;;   # it waits for its review only
      "failed "*) ;;   # its undo did not end: the check ends it
      *) echo "LAST INSTALL: the background check of $last had not finished; it runs now" ;;
    esac
    ran=1; rc=0
    bash "$SELF" check "$last" >> "$LB/check.log" 2>&1 < /dev/null || rc=$?
  done
  result="$(state_get "$LB" result)"; suites="$(state_get "$LB" suites)"; review="$(state_get "$LB" review)"
  case "$result" in
    kept) drop_pending "$last"; return 0 ;;
    "undone "*) answer "$last" "$LB" || true; drop_pending "$last"; return 0 ;;
  esac
  if [ -z "$result" ] && [ "$suites" = passed ]; then
    case "$review" in "before "*|"kept "*|"undo "*) ;; *)
      echo "ABORTED: $last still waits for the answer of its review by the other engine: $HOW review $last keep|undo <report file> [\"why\"]; nothing was changed."
      exit 1 ;;
    esac
  fi
  answer "$last" "$LB" "$rc" || true
  echo "ABORTED: settle $last by hand first ($LB/manifest.txt), then remove $PENDING; nothing was changed."
  exit 1
}

# 2026-12-08 (owner): "A lock whose process is gone is cleared with one line said." The holder writes its process id into
# $LOCK/pid. A lock whose process is gone is cleared by one process at a time (it holds $LOCK.take, as take_check_lock
# does), with one LOCK line. It stays, and the install stops as before, when it names no process (a lock of an installer
# from before this rule, or one still being made), when its process still runs, or when its note says the stopped run was
# writing live files: those may be half written, and only the manifest the note names can undo them.
lock_pid() { tr -d '\r\n ' < "$LOCK/pid" 2>/dev/null || true; }
lock_gone() {   # true when the lock names a process id and that process is gone
  local p; p="$(lock_pid)"
  case "$p" in ''|*[!0-9]*) return 1 ;; esac
  ! kill -0 "$p" 2>/dev/null
}
# Review (2026-12-08, Codex): the note is read again only once its process is known to be gone (a dead process writes no
# note), so a holder that wrote "writing live files" just before it died is never cleared; and $LOCK.take names its own
# process, so a taker that is slow but alive keeps it, and only the lock whose dead process was read is removed.
take_gone() {   # true when $LOCK.take names a process that is gone, or names none and is older than a minute
  local t; t="$(tr -d '\r\n ' < "$LOCK.take/pid" 2>/dev/null || true)"
  case "$t" in
    ''|*[!0-9]*) [ -n "$(find "$LOCK.take" -maxdepth 0 -mmin +1 2>/dev/null)" ] ;;
    *) ! kill -0 "$t" 2>/dev/null ;;
  esac
}
take_install_lock() {   # $1 = the note; 0 = held, 1 = a live holder (its note in lock_note), 2 = the folder cannot be made, 3 = a stopped writer (said)
  local note take="$LOCK.take" p
  for _try in 1 2 3; do
    if mkdir "$LOCK" 2>/dev/null; then
      locked=1; printf '%s\n' "$$" > "$LOCK/pid"; printf '%s\n' "$1" > "$LOCK/owner"; return 0
    fi
    [ -d "$LOCK" ] || return 2
    lock_note="$(cat "$LOCK/owner" 2>/dev/null || echo "no owner note")"
    lock_gone || return 1
    if mkdir "$take" 2>/dev/null; then
      printf '%s\n' "$$" > "$take/pid"
      p="$(lock_pid)"
      if [ -d "$LOCK" ] && lock_gone; then
        note="$(cat "$LOCK/owner" 2>/dev/null || echo "no owner note")"; lock_note="$note"
        case "$note" in *"writing live files"*)
          rm -rf "$take"
          echo "ABORTED: a stopped install left its lock while it wrote live files ($note); nothing was changed. Undo that install by hand from the manifest its note names, then remove $LOCK"
          return 3 ;;
        esac
        if [ "$(lock_pid)" = "$p" ]; then
          rm -rf "$LOCK"
          echo "LOCK: cleared the lock of a stopped install ($note); its process $p is gone"
        fi
      fi
      rm -rf "$take"
    else
      if take_gone; then rm -rf "$take"; else sleep 1; fi
    fi
  done
  lock_note="$(cat "$LOCK/owner" 2>/dev/null || echo "no owner note")"
  return 1
}
lock_note=""
if [ "$MODE" = install ]; then
if [ ! -d "$C/backups" ]; then mkdir -p "$C/backups"; made_backups=1; fi
_lock_rc=0; take_install_lock "$NAME, started $(date -u +%Y-%m-%dT%H:%MZ)" || _lock_rc=$?
case "$_lock_rc" in
  0) ;;
  1) echo "ABORTED: another install is running ($lock_note); nothing was changed. If none is running, remove $LOCK"; exit 1 ;;
  3) exit 1 ;;
  *) echo "ABORTED: cannot create the lock folder $LOCK; nothing was changed."; exit 1 ;;
esac
[ -e "$B" ] && { echo "ABORTED: $B already exists"; exit 1; }
last_release_first
fi

live() { case "$1" in claude/*) echo "$C/${1#claude/}";; agents/skills/*) echo "$A/${1#agents/skills/}";; codex/config.toml|codex/AGENTS.md|codex/agents/*.toml) echo "$X/${1#codex/}";; *) echo "";; esac; }

changed=(); removed=()
if [ "$MODE" = install ]; then
while IFS= read -r f; do
  if [ ! -f "$BASE/$f" ] || ! cmp -s "$BASE/$f" "$CAND/$f"; then changed+=("$f"); fi
done < <(cd "$CAND" && find claude agents codex -type f 2>/dev/null | sort)
while IFS= read -r f; do
  [ -f "$CAND/$f" ] || removed+=("$f")
done < <(cd "$BASE" && find claude agents codex -type f 2>/dev/null | sort)
[ ${#changed[@]} -eq 0 ] && [ ${#removed[@]} -eq 0 ] && { echo "Nothing to install."; exit 0; }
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

# S2, review first (2026-12-05, owner 3, quoted above). The candidate's lists file names the pass-or-stop files
# (install-lists.mjs review-first); a lists file that is missing or cannot answer means the review comes first. A report
# in SANAD_REVIEW is that review, read before the install. Asked in both modes, before any test runs.
review_need=first; review_why="the lists file could not answer, so the review comes first"; review_state=open; _review_answer=""
if [ -f "$LISTS" ]; then
  _changed_list="$(mktemp "${TMPDIR:-/tmp}/workflow-install-changed.XXXXXX")"
  printf '%s\n' "${changed[@]}" "${removed[@]}" > "$_changed_list"
  _review_answer="$(node "$LISTS" review-first "$_changed_list" 2>/dev/null)" || _review_answer=""
  rm -f "$_changed_list"
fi
case "$_review_answer" in
  *$'\n'*|*$'\r'*) ;;   # more than one line is no answer
  "REVIEW=first$TAB"?*) review_why="${_review_answer#*"$TAB"}" ;;
  "REVIEW=after$TAB"?*) review_need=after; review_why="${_review_answer#*"$TAB"}" ;;
esac
# The installer and the lists file decide this rule, so a change to either is read first whatever the candidate's lists
# file answers (2026-12-06, review: a lists file that lost its own prefix by mistake answered "after" for itself).
for _f in "${changed[@]}" "${removed[@]}"; do
  case "$_f" in
    claude/scripts/workflow-install.sh|claude/scripts/install-lists.mjs)
      review_need=first; review_why="$_f decides which change is read first, so the review comes first"; break ;;
  esac
done
if [ "$review_given" = 1 ]; then
  readable_report "$review_value" || { echo "ABORTED: SANAD_REVIEW names no readable report file ($review_value); nothing was changed."; exit 1; }
  review_state="before $review_value"
  echo "REVIEW: read before the install by the other engine ($review_value)"
elif [ "$review_need" = first ]; then
  echo "REVIEW FIRST: $review_why. The other engine reads the release before the install; then run the same command with SANAD_REVIEW=<its report file>. Nothing was changed."
  exit 5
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

# 2026-12-08 (owner): "Fact: its address changed from 10.20.40.46 to 10.20.40.52 and the whole suites ran on this PC with
# no word to me. New rule: when the saved address does not answer, the installer tries the PC by its name. If that fails
# too, it stops before any test starts and asks me in one line for the new address, with one command I can paste to save
# it, and offers "run on this PC" as the other answer. It never moves the suites to this PC without telling me."
# Asked here, before the end-to-end, the fast path and the suites. No answer: the ASK line and exit 6; no backup folder is
# made yet, and the EXIT trap frees the lock. Any other failure of `reach` (an older candidate, a name with a shell sign)
# is no lost PC: the install goes on, and the step that cannot use the other PC says why in its own line.
ask_host="$(git config --global --get sanad.remoteHost 2>/dev/null || true)"
if [ -n "$ask_host" ] && [ "${SANAD_SUITES:-}" != here ] && [ -f "$CAND/claude/scripts/remote/remote-suites.sh" ]; then
  _reach_rc=0; _reach="$(bash "$CAND/claude/scripts/remote/remote-suites.sh" reach "$ask_host" 2>/dev/null)" || _reach_rc=$?
  if [ "$_reach_rc" = 4 ]; then
    _why="$(printf '%s\n' "$_reach" | sed -n 's/^SUITES: run here — //p' | tail -1)"
    echo "ASK: ${_why:-$ask_host does not answer}. Send its new address and save it with: git config --global --replace-all sanad.remoteAddress <new address> — or run on this PC: SANAD_SUITES=here $(same_command)"
    exit 6
  fi
  _at="$(printf '%s\n' "$_reach" | sed -n 's/^REACHED .* (at \(.*\))$/\1/p' | tail -1)"
  [ -z "$_at" ] || echo "OTHER PC: $ask_host answers at $_at, not at its saved address"
fi
# 2026-12-09 (owner): "One PC is the default and must stay usable ... Say in one line at the start of a task or install
# which mode is in use." With no other PC set, or SANAD_SUITES=here (the owner's answer to the question above), this
# install holds itself to at most half of this PC's cores, or to sanad.cores (cores.mjs): the fast path's tests and the
# background check with its two suites start from it and inherit the limit. With another PC set and answering, nothing
# changes. The question above comes first: the install never runs here held or not without the owner's answer.
if [ -f "$CAND/claude/skills/gate/scripts/cores.mjs" ]; then
  node "$CAND/claude/skills/gate/scripts/cores.mjs" mode || true
  hold_cores "$CAND/claude/skills/gate/scripts/cores.mjs" "this install, its tests and its background check"
fi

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
fi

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
# 2026-12-08 (owner): "Before an undo, every failed test file runs once more alone; the undo happens only if it fails
# again." In the background check (the only step that undoes a live release) every file with a failing test runs again
# alone (install-lists.mjs failed-files), not only the timed ones. Before the write a failing test still stops the install
# unless it is timed: nothing is live there to undo.
again_ok() {   # $1 = hooks|gate, $2 = its tests folder, or `there` (the copy on the other PC), $3 = its log; true when the files ran again alone and passed
  [ -f "$LISTS" ] || return 1
  local files what="only test files with a wall-clock limit failed under the load of both suites, and they passed alone"
  if [ "$MODE" != install ]; then
    files="$(node "$LISTS" failed-files "$3" 2>/dev/null || echo NONE)"
    what="every test file that failed in the background check ran once more alone and passed, so the release is not undone"
  else files="$(node "$LISTS" retry "$3" "$1" 2>/dev/null || echo NONE)"; fi
  { [ -n "$files" ] && [ "$files" != NONE ]; } || return 1
  # 2026-12-04: one file at a time (together they share the machine again), and each test that failed must show a pass:
  # a test that skips itself when it runs again proves nothing.
  local rc file one="${3%.log}-again-one.log" again="${3%.log}-again.log"
  : > "$again"
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    rc=0
    if [ "$2" = there ]; then bash "$SUITES_SH" again "$SW" "$1" "$file" "$one" || rc=$?
    # Review by Codex (2026-12-09, note 14): the fast path's retry keeps the linked temp folder (tmp_env of fast_path, set
    # only there), so a test that fails only through the link fails again alone. The background check has none.
    else (cd "$2" && env -u FORCE_COLOR NO_COLOR=1 SANAD_SUITES=here ${tmp_env[@]+"${tmp_env[@]}"} node --test --test-reporter=spec "$file" < /dev/null) > "$one" 2>&1 || rc=$?; fi
    { echo "== $file"; cat "$one"; } >> "$again"
    # No answer from the other PC for this run alone (exit 75) is no verdict: nothing failed, and nothing passed.
    if [ "$2" = there ] && [ "$rc" = 75 ]; then again_lost="$(grep '^SUITES: ' "$one" | tail -1)"; again_lost="${again_lost:-SUITES: run here — the answer for $file, run alone, did not come back from $suites_host}"; return 1; fi
    suite_ok "$rc" "$one" && node "$LISTS" passed-alone "$3" "$one" "$file" || { echo "  $file did not pass alone (log: $again)"; return 1; }
  done <<< "$files"
  echo "SUITE $1: $what: $(printf '%s ' $files)(log: $again)"
}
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
# 2026-12-05: a function, because the background check runs the same block on the installed files, with their own tools.
# There the check says the first line and the reason a suite runs here (here_why), and a failing test is answered by the
# check (before_failed), not by an exit.
SAY_BEFORE="SUITES: before the install, on the files this PC will hold after it"; TOOLS_ARE="the candidate has"
say_here() { if [ "$MODE" = install ]; then echo "SUITES: run here — $1"; else here_why="$1"; fi; }
suites_before_write() {
if [ "${SANAD_SUITES:-}" = here ]; then say_here "SANAD_SUITES=here"
elif [ -z "$suites_host" ]; then say_here "no other PC is set (git config --global sanad.remoteHost <its ssh name>)"
elif [ ! -f "$SUITES_SH" ] || [ ! -f "$LISTS" ] || [ ! -f "$LOCK_JS" ]; then
  say_here "$TOOLS_ARE no remote-suites.sh, install-lists.mjs or test-machine-lock.mjs"
else
  SW="$(mktemp -d "${TMPDIR:-/tmp}/workflow-install-suites.XXXXXX")"
  # Git Bash names its temp folder /tmp, which no Windows program can open: the logs of a failing suite are named by their Windows path.
  if command -v cygpath >/dev/null 2>&1; then SW="$(cygpath -m "$SW")"; fi
  printf '%s\n' "${changed[@]}" "${removed[@]}" > "$SW/changed.txt"
  if bash "$SUITES_SH" stage "$CAND" "$C" "$A" "$X" "$SW/changed.txt" "$SW" && hold_machine && bash "$SUITES_SH" send "$suites_host" "$SW"; then
    echo "$SAY_BEFORE — the gate suite on $suites_host, the hook suite here"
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
    # No verdict from the other PC: nothing is judged from the gate run, and both suites run here after the write. The hook
    # suite ran here, so it is judged either way (2026-12-06, review: a failing hook test was dropped when the answer of
    # the gate suite was lost, and the run here afterwards could pass).
    no_verdict=0
    if [ "$there_rc" != 0 ] || [ -z "$gate_rc" ]; then no_verdict=1; fi
    hooks="$(summary "$SW/tests-hooks.log")"
    if [ "$no_verdict" = 1 ]; then
      grep '^SUITES: ' "$SW/run-gate.out" || echo "SUITES: run here — the gate suite's run on $suites_host stopped (exit $there_rc) with no result"
    else
      gate="$(summary "$SW/tests-gate.log")"
      echo "hooks: $hooks"; echo "gate: $gate"
    fi
    {
      failed=0
      suite_ok "$hooks_rc" "$SW/tests-hooks.log" || again_ok hooks "$SW/stage/claude/hooks/tests" "$SW/tests-hooks.log" || { echo "  suite failed (tests-hooks): exit $hooks_rc, summary: ${hooks:-none}"; failed=1; }
      # A file run again alone there whose answer did not come back (again_lost) is no failed test: the other PC stopped
      # answering, so nothing is judged from the gate run and both suites run here after the write.
      [ "$no_verdict" = 1 ] || suite_ok "$gate_rc" "$SW/tests-gate.log" || again_ok gate there "$SW/tests-gate.log" || [ -n "$again_lost" ] || { echo "  suite failed (tests-gate): exit $gate_rc, summary: ${gate:-none}"; failed=1; }
      if [ "$failed" = 1 ]; then
        name_failures "$SW/tests-hooks.log" "$SW/tests-gate.log"
        if [ "$MODE" != install ]; then   # the background check: the logs go beside the backup, and the check answers
          cp "$SW"/tests-*.log "$B/"; drop_machine
          echo "Full test output: $B/tests-hooks.log and $B/tests-gate.log"
          before_failed=1; return 0
        fi
        drop_machine; suites_keep=1   # the logs stay in $SW for reading; no backup folder is made, so the same release name can run again
        echo "Full test output: $SW/tests-hooks.log and $SW/tests-gate.log"
        echo "A test that fails only on $suites_host: SANAD_SUITES=here before the same command runs both suites on this PC."
        echo "TESTS FAILED before the install (the gate suite on $suites_host, the hook suite here); nothing was changed."
        exit 2
      fi
      if [ "$no_verdict" = 1 ]; then :
      elif [ -n "$again_lost" ]; then echo "$again_lost"; else suites_before=1; fi
    }
  fi
  drop_machine
fi
}

# S3 and S4, the fast path (2026-12-05, owner 1: "once the tests of the changed files pass, it is installed at once").
# Before any live write only the test files the change added or edited run, plus time-limit-list.test.mjs (2026-12-08,
# owner; install-lists.mjs changed-tests), on a copy of
# the files this PC will hold after the install (remote-suites.sh stage), the hook files first, then the gate files, each
# with the test slots of a suite alone on this PC. A step that cannot be done means the whole install, as before.
fast=0; FW=""; fast_keep=0; hooks_changed=""; gate_changed=""
fast_not() { echo "FAST PATH: not used — $1; every suite runs before the install counts, as before"; [ -z "$FW" ] || rm -rf "$FW"; FW=""; }
fast_list() {   # $1 = the answer of changed-tests: hooks_changed and gate_changed (file names, space separated); false when it is no answer
  local line file n=0 end=""
  hooks_changed=""; gate_changed=""
  while IFS= read -r line; do
    [ -z "$end" ] || return 1   # nothing comes after the END line
    case "$line" in
      "END$TAB"*) end="${line#*"$TAB"}" ;;
      "hooks$TAB"?*|"gate$TAB"?*)
        file="${line#*"$TAB"}"
        case "$file" in *[!A-Za-z0-9._/-]*|*..*|/*) return 1 ;; esac
        n=$((n + 1))
        case "$line" in hooks*) hooks_changed="${hooks_changed:+$hooks_changed }$file" ;; *) gate_changed="${gate_changed:+$gate_changed }$file" ;; esac ;;
      *) return 1 ;;
    esac
  done <<< "$1"
  [ -n "$end" ] && [ "$end" = "$n" ]
}
fast_path() {   # sets fast=1 when the tests of the changed files passed on the copy; a failing one ends the install, exit 2
  local suites_sh="$CAND/claude/scripts/remote/remote-suites.sh" tests conc h_log g_log h_rc=0 g_rc=0 failed=0 sum
  if [ ! -f "$LISTS" ] || [ ! -f "$suites_sh" ]; then fast_not "the candidate has no install-lists.mjs or remote-suites.sh"; return 0; fi
  FW="$(mktemp -d "${TMPDIR:-/tmp}/workflow-install-fast.XXXXXX")"
  if command -v cygpath >/dev/null 2>&1; then FW="$(cygpath -m "$FW")"; fi
  printf '%s\n' "${changed[@]}" "${removed[@]}" > "$FW/changed.txt"
  if ! bash "$suites_sh" stage "$CAND" "$C" "$A" "$X" "$FW/changed.txt" "$FW" > "$FW/stage.out" 2>&1; then
    grep '^SUITES: ' "$FW/stage.out" || true
    fast_not "the copy of the files could not be made"; return 0
  fi
  tests="$(node "$LISTS" changed-tests "$FW/changed.txt" "$FW/stage" 2>/dev/null)" || tests=""
  if ! fast_list "$tests"; then fast_not "the candidate's lists file does not name the tests of the changed files"; return 0; fi
  echo "FAST PATH: the test files this change added or edited, and time-limit-list.test.mjs, run now; every other test runs in the background check after the install"
  if [ -n "$hooks_changed" ]; then echo "TESTS: hooks: $hooks_changed"; else echo "TESTS: no hooks test file runs before the install"; fi
  if [ -n "$gate_changed" ]; then echo "TESTS: gate: $gate_changed"; else echo "TESTS: no gate test file runs before the install"; fi
  conc="$(conc_flag alone)"; h_log="$FW/tests-hooks-changed.log"; g_log="$FW/tests-gate-changed.log"
  # 2026-12-09 (owner; CI of PR #100 failed on main): on the GitHub runner the temp folder is written C:\Users\RUNNER~1\...
  # (a short name) while git writes C:/Users/runneradmin/..., and two new tests took one for the other. Here and on the
  # other PC the user folder has a short name already, so both spell it the same and the tests passed. The changed tests
  # now run with their temp folder reached through a link (a junction on Windows), which git also writes another way.
  local tmp_link="$FW/temp-link" tmp_env=()
  mkdir -p "$FW/temp-real"
  if node -e "require('fs').symlinkSync(process.argv[1], process.argv[2], 'junction')" "$FW/temp-real" "$tmp_link" >/dev/null 2>&1 && [ -d "$tmp_link" ]; then
    tmp_env=(TMP="$tmp_link" TEMP="$tmp_link" TMPDIR="$tmp_link")
    echo "TESTS: their temp folder is reached through a link, as the GitHub runner's short name RUNNER~1: a test that takes a written path for the one git gives fails here"
  else echo "TESTS: no link could be made for their temp folder; they run with the usual one"; fi
  stamp changed-tests-start
  # Colour off and SANAD_SUITES=here, as the suites below. A suite with no file of the change gets its line as its log.
  if [ -n "$hooks_changed" ]; then
    # shellcheck disable=SC2086 — an empty flag is no word, and the file names are words
    (cd "$FW/stage/claude/hooks/tests" && env -u FORCE_COLOR NO_COLOR=1 SANAD_SUITES=here ${tmp_env[@]+"${tmp_env[@]}"} node --test $conc --test-reporter=spec $hooks_changed < /dev/null) > "$h_log" 2>&1 || h_rc=$?
  else echo "TESTS: no hooks test file runs before the install" > "$h_log"; fi
  if [ -n "$gate_changed" ]; then
    # shellcheck disable=SC2086
    (cd "$FW/stage/claude/skills/gate/tests" && env -u FORCE_COLOR NO_COLOR=1 SANAD_SUITES=here ${tmp_env[@]+"${tmp_env[@]}"} node --test $conc --test-reporter=spec $gate_changed < /dev/null) > "$g_log" 2>&1 || g_rc=$?
  else echo "TESTS: no gate test file runs before the install" > "$g_log"; fi
  stamp changed-tests-done
  if [ -n "$hooks_changed" ]; then
    sum="$(summary "$h_log")"; echo "hooks changed: $sum"
    suite_ok "$h_rc" "$h_log" || again_ok hooks "$FW/stage/claude/hooks/tests" "$h_log" || { echo "  suite failed (tests-hooks-changed): exit $h_rc, summary: ${sum:-none}"; failed=1; }
  fi
  if [ -n "$gate_changed" ]; then
    sum="$(summary "$g_log")"; echo "gate changed: $sum"
    suite_ok "$g_rc" "$g_log" || again_ok gate "$FW/stage/claude/skills/gate/tests" "$g_log" || { echo "  suite failed (tests-gate-changed): exit $g_rc, summary: ${sum:-none}"; failed=1; }
  fi
  if [ "$failed" = 1 ]; then
    name_failures "$h_log" "$g_log"
    fast_keep=1   # the logs stay for reading; no backup folder is made, so the same release name can run again
    echo "Full test output: $h_log and $g_log"
    echo "TESTS FAILED before the install (the tests of the changed files); nothing was changed."
    exit 2
  fi
  fast=1
}

if [ "$MODE" = install ]; then
# S3, the mode: SANAD_INSTALL=whole (any other value too) is the install of before, every suite before the install counts.
if [ -n "$INSTALL_MODE" ]; then
  echo "FAST PATH: not used — SANAD_INSTALL=$INSTALL_MODE; every suite runs before the install counts, as before"
else fast_path; fi
if [ "$fast" != 1 ]; then suites_before_write; fi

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
# S5 (2026-12-05): what the background check and its undo read, written before the first live write: the release's
# paths, the bytes the install writes for each changed file (installed/<path>: the undo's guard compares with them, and
# the write copies from them, so they are the bytes that go live), and check.txt last.
# 2026-12-06 (review): a whole install whose review comes after it (no SANAD_REVIEW) keeps the same state, so the review
# command can close it: kept, or undone with the guard of the undo.
track="$fast"; [ "$review_state" != open ] || track=1
WRITE_FROM="$CAND"
if [ "$track" = 1 ]; then
  : > "$B/changed.txt"; : > "$B/removed.txt"
  for f in "${changed[@]}"; do printf '%s\n' "$f" >> "$B/changed.txt"; mkdir -p "$B/installed/$(dirname "$f")"; cp "$CAND/$f" "$B/installed/$f"; done
  for f in "${removed[@]}"; do printf '%s\n' "$f" >> "$B/removed.txt"; done
  printf 'suites open\nreview %s\n' "$review_state" > "$B/check.txt"
  WRITE_FROM="$B/installed"
fi
phase=writing   # from here until both suites pass, any exit rolls the manifest back (the EXIT trap)
# Only a hard kill (no trap runs) leaves the lock and half-written live files: the note says how to undo it.
printf '%s, writing live files since %s; if it was killed, undo it by hand from %s\n' "$NAME" "$(date -u +%Y-%m-%dT%H:%MZ)" "$B/manifest.txt" > "$LOCK/owner"
for f in "${changed[@]}"; do L="$(live "$f")"; mkdir -p "$(dirname "$L")"; cp "$WRITE_FROM/$f" "$L"; done
for f in "${removed[@]}"; do rm -f "$(live "$f")"; done
# The fast path: right after the write .pending names this release; from here no step undoes it, the background check does.
# Its lock note then says the files are written whole, so a lock this run leaves when it is stopped now can be cleared.
if [ "$fast" = 1 ]; then
  printf '%s\n' "$NAME" > "$PENDING"; phase=installed
  printf '%s, its files written whole at %s; its background check decides\n' "$NAME" "$(date -u +%Y-%m-%dT%H:%MZ)" > "$LOCK/owner"
fi
echo "INSTALLED ${#changed[@]} changed, ${#removed[@]} removed. Backup: $B"
if [ "$fast" = 1 ]; then
  # S5: the files this PC now holds are, byte for byte, the files the tests of the changed files read; else one line,
  # and the background check reads the installed files anyway.
  if ! _same="$(bash "$CAND/claude/scripts/remote/remote-suites.sh" same "$C" "$A" "$X" "$FW" 2>&1)"; then
    _why="$(printf '%s\n' "$_same" | sed -n 's/^SUITES: run here — //p' | tail -1)"
    echo "TESTS: the installed files are not the files the changed tests read (${_why:-they could not be compared}); the background check reads the installed files"
  fi
  # S6 (owner 1): the background check, a process of its own that holds none of this install's streams; a Ctrl+C or a
  # closed window that ends this install does not end it. Its lock is made here, so no `wait` and no next install comes
  # between; the check writes its own process id into it.
  _handed=0; if mkdir "$CHECK_LOCK" 2>/dev/null; then _handed=1; fi
  ( trap '' HUP INT; WORKFLOW_INSTALL_HANDED="$_handed" WORKFLOW_INSTALL_COPY=1 exec bash "$SELF" check "$NAME" ) > "$B/check.log" 2>&1 < /dev/null &
  disown "$!" 2>/dev/null || true
  _how="on this PC, one after the other"
  if [ "${SANAD_SUITES:-}" != here ] && [ -n "$suites_host" ] && [ -f "$C/scripts/remote/remote-suites.sh" ] && [ -f "$C/scripts/install-lists.mjs" ] \
    && [ -f "$C/skills/gate/scripts/test-machine-lock.mjs" ]; then _how="the gate suite on $suites_host, the hook suite here"; fi
  echo "BACKGROUND CHECK: started for $NAME — both whole suites, $_how. Its answer: $HOW wait $NAME"
  case "$review_state" in
    "before "*) echo "REVIEW: read before the install by the other engine (${review_state#before })" ;;
    *) echo "REVIEW: the other engine reads this release now, in the background. Record its answer: $HOW review $NAME keep|undo <report file> [\"why\"]" ;;
  esac
  exit 0
fi
fi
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
# 2026-12-05 (owner 5, quoted above): in the background check the two suites run one after the other, each with the test
# slots of a suite alone on this PC. A log of a check that was killed may still be written by its test run: it is removed,
# and this run writes a new one.
if [ "$MODE" != install ]; then
  hooks_conc="$(conc_flag alone)"; gate_conc="$hooks_conc"
  [ "$hooks_files" = - ] || rm -f "$hooks_log"; [ "$gate_files" = - ] || rm -f "$gate_log"
  # 2026-12-09 (owner: one PC is the default): both suites on this PC (here_why is set) run held to the core limit, also
  # when this check was started again later by `wait` (not from the held install). `--here` when another PC is set:
  # it could not be used. With another PC set and answering, only the hook suite runs here, as before.
  if [ -n "${here_why:-}" ]; then hold_cores "$C/skills/gate/scripts/cores.mjs" "the background check" ${suites_host:+--here}; fi
fi
stamp suites-start
# Colour off (audit I1 follow-up): FORCE_COLOR put a colour code before each summary line, so a green suite read as "no summary".
# SANAD_SUITES=here (2026-12-04): a test that runs an installer of its own never sends a suite to another PC.
if [ "$hooks_files" != - ]; then
  # shellcheck disable=SC2086 — an empty flag is no word, and the file names are words
  (cd "$C/hooks/tests" && env -u FORCE_COLOR NO_COLOR=1 SANAD_SUITES=here node --test $hooks_conc --test-reporter=spec $hooks_files) > "$hooks_log" 2>&1 & hooks_pid=$!
fi
if [ "$MODE" != install ] && [ -n "$hooks_pid" ]; then wait "$hooks_pid" || hooks_rc=$?; hooks_pid=; fi   # the gate suite starts after it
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
  if [ "$MODE" != install ]; then here_failed=1; return 0; fi   # the background check answers a failing test with its undo
  echo "TESTS FAILED after install."
  exit 2   # phase is still "writing": the EXIT trap rolls the install back and says so (2026-11-17, audit I2)
fi
}

# The release line (2026-11-17, audit I2), a function since 2026-12-05: the background check makes it too, once both whole
# suites passed (`line` in check.txt), and RELEASES.md gets it when the review is done.
release_line() {
  local sep='· '
  printf -- '- %s · %s · changed: %s' "$(date -u +%Y-%m-%dT%H:%MZ)" "$NAME" "${changed[*]}"
  [ ${#removed[@]} -gt 0 ] && printf ' · removed: %s' "${removed[*]}"
  printf ' · hooks: %s· gate: %s' "$hooks" "$gate"
  if [ "$MODE" != install ]; then printf '%schecked in the background' "$sep"; sep=' · '
  elif [ "$suites_before" = 1 ]; then printf '· before the write: the gate suite on %s, the hook suite here' "$suites_host"; sep=' · '; fi
  case "$review_state" in "before "*) printf '%sreview: before the install (%s)' "$sep" "$(file_name "${review_state#before }")" ;; esac
  return 0
}

# The undo (2026-12-05, owner 2, quoted above): the manifest is put back as the rollback puts it back, with one guard. A
# live file is put back, or an added one removed, only while it still holds the bytes the install wrote
# (installed/<path>; a removed file: while it is still not there). A file that changed after the install is kept, and
# named. A file that is already back counts as back, so an undo that was cut short can run again.
undo_release() {   # $1 = why
  local kind f L d kept=()
  if [ ! -r "$B/manifest.txt" ]; then
    state_add "$B" result "undo-not-complete $1; the manifest could not be read, so no file was put back"
    drop_pending "$NAME"; return 0
  fi
  while IFS=' ' read -r kind f; do
    case "$kind" in
      replaced)
        L="$(live "$f")"
        if [ -f "$L" ] && cmp -s "$L" "$B/installed/$f"; then { cp -p "$B/$f" "$L" && cmp -s "$B/$f" "$L"; } || kept+=("$f")
        elif ! { [ -f "$L" ] && cmp -s "$L" "$B/$f"; }; then kept+=("$f"); fi ;;
      removed)
        L="$(live "$f")"
        if [ -n "$L" ] && [ ! -e "$L" ]; then { mkdir -p "$(dirname "$L")" && cp -p "$B/$f" "$L" && cmp -s "$B/$f" "$L"; } || kept+=("$f")
        elif ! { [ -f "$L" ] && cmp -s "$L" "$B/$f"; }; then kept+=("$f"); fi ;;
      added)
        L="$(live "$f")"
        if [ -f "$L" ] && cmp -s "$L" "$B/installed/$f"; then rm -f "$L"; [ ! -e "$L" ] || kept+=("$f")
        elif [ -z "$L" ] || [ -e "$L" ]; then kept+=("$f"); fi ;;
    esac
  done < "$B/manifest.txt"
  # Folders the install made, deepest first; one that is not empty again stays.
  { grep '^added-dir ' "$B/manifest.txt" || true; } | cut -d' ' -f2- | LC_ALL=C sort -ru \
    | while IFS= read -r d; do rmdir "$d" 2>/dev/null || true; done
  if [ ${#kept[@]} -eq 0 ]; then state_add "$B" result "undone $1"
  else state_add "$B" result "undo-not-complete $1; ${#kept[@]} file(s) changed after the install and were kept: ${kept[*]}"; fi
  drop_pending "$NAME"
}
close_kept() {   # both whole suites passed and the review is done: the release line, `result kept`, .pending removed
  [ -z "$(state_get "$B" result)" ] || return 0
  local line review
  line="$(state_get "$B" line)"; review="$(state_get "$B" review)"
  [ -n "$line" ] || line="- $(date -u +%Y-%m-%dT%H:%MZ) · $NAME · checked in the background"
  case "$review" in "kept "*) line="$line · review: after the install ($(file_name "${review#kept }"))" ;; esac
  printf '%s\n' "$line" >> "$C/backups/RELEASES.md"
  state_add "$B" result kept
  drop_pending "$NAME"
}
check_settle() {   # true when no suite needs to run: the release is closed, is closed now, or waits for its review only
  [ -z "$(state_get "$B" result)" ] || return 0
  local suites review
  suites="$(state_get "$B" suites)"; review="$(state_get "$B" review)"
  case "$review" in "undo "*) undo_release "the review by the other engine: ${review#undo }"; return 0 ;; esac
  case "$suites" in
    "failed "*) undo_release "${suites#failed }"; return 0 ;;   # an undo that was cut short ends now
    passed) case "$review" in "before "*|"kept "*) close_kept ;; esac; return 0 ;;
  esac
  return 1
}
said() {   # check mode: runs "$@" with its output kept, then prints it; the reason of its last "SUITES: run here — " line is kept
  : > "$said_out"; said_shown=0
  "$@" > "$said_out" 2>&1
  said_shown=1; cat "$said_out"
  local why; why="$(sed -n 's/^SUITES: run here — //p' "$said_out" | tail -1)"
  [ -z "$why" ] || here_why="$why"
}
fail_why() {   # the one-line why of a failing test in the background check, from the output of the step that failed
  local found label rc suite title
  found="$(sed -n 's/^  suite failed (\([^)]*\)): exit \([0-9]*\),.*$/\1 \2/p' "$said_out" | sed -n 1p)"
  label="${found% *}"; rc="${found##* }"
  case "$label" in tests-hooks*) suite=hook ;; tests-gate*) suite=gate ;; *) suite="" ;; esac
  title="$({ grep -aE '^✖ ' "$B/$label.log" 2>/dev/null || true; } | { grep -v '^✖ failing tests:' || true; } | sed -n 1p | sed -E 's/^✖ //; s/ \([0-9.]+ms\)$//' | tr -d '\r')"
  if [ -z "$suite" ]; then echo "a test failed in the background check"
  elif [ -n "$title" ]; then echo "a test of the $suite suite failed in the background check: $title"
  else echo "the $suite suite failed in the background check (exit ${rc:-unknown})"; fi
}
check_failed() {   # a failing test (owner 2): `suites failed <why>`, then the undo; exits by the answer
  local why rc=0
  why="$(fail_why)"
  check_running=0
  state_add "$B" suites "failed $why"
  undo_release "$why"
  answer "$NAME" "$B" || rc=$?
  exit "$rc"
}
moved_here() {   # $1 = why: the whole suites run on this PC while another PC is set; `answer` says it (check.txt `here`)
  [ -z "$suites_host" ] || state_add "$B" here "$1"
}
check_run() {   # both whole suites on the installed files, with their own tools, as an install runs them; exits by the answer
  local f same_out rc=0 rel_changed=() rel_removed=()
  check_running=1
  echo "CHECK $NAME: started $(date -u +%Y-%m-%dT%H:%MZ)"
  LISTS="$C/scripts/install-lists.mjs"; SUITES_SH="$C/scripts/remote/remote-suites.sh"; LOCK_JS="$C/skills/gate/scripts/test-machine-lock.mjs"
  SAY_BEFORE="SUITES: in the background, on a copy of the installed files"; TOOLS_ARE="the installed files have"
  CAND="$B"; changed=(); removed=()   # the copy for the other PC: the installed files as they are (an empty changed list)
  if [ -f "$B/changed.txt" ]; then while IFS= read -r f; do if [ -n "$f" ]; then rel_changed+=("$f"); fi; done < "$B/changed.txt"; fi
  if [ -f "$B/removed.txt" ]; then while IFS= read -r f; do if [ -n "$f" ]; then rel_removed+=("$f"); fi; done < "$B/removed.txt"; fi
  review_state="$(state_get "$B" review)"
  said_out="$(mktemp "${TMPDIR:-/tmp}/workflow-install-check.XXXXXX")"
  here_why="the run on the other PC gave no verdict"; before_failed=0; here_failed=0
  [ -z "$(state_get "$B" here)" ] || state_add "$B" here ""   # what a check that was stopped before this one said is not this run's
  said suites_before_write
  if [ "$before_failed" = 1 ]; then check_failed; fi
  if [ "$suites_before" = 1 ]; then
    cp "$SW"/tests-*.log "$B/"
    for f in "$SW"/skipped-*.txt; do [ ! -f "$f" ] || cp "$f" "$B/"; done
    if ! same_out="$(still_tested)"; then
      printf '%s\n' "$same_out"; suites_before=0
      same_out="$(printf '%s\n' "$same_out" | sed -n 's/^SUITES: run here — //p' | tail -1)"; [ -z "$same_out" ] || here_why="$same_out"
    fi
  fi
  if [ "$suites_before" != 1 ]; then echo "SUITES: in the background on this PC, one after the other — $here_why"; moved_here "$here_why"; fi
  said suites_here
  if [ "$here_failed" = 1 ]; then check_failed; fi
  if [ "$suites_before" = 1 ] && ! same_out="$(still_tested)"; then
    printf '%s\n' "$same_out"; suites_before=0
    same_out="$(printf '%s\n' "$same_out" | sed -n 's/^SUITES: run here — //p' | tail -1)"; [ -z "$same_out" ] || here_why="$same_out"
    echo "SUITES: in the background on this PC, one after the other — $here_why"; moved_here "$here_why"
    said suites_here
    if [ "$here_failed" = 1 ]; then check_failed; fi
  fi
  # Both passed: the line for RELEASES.md first, then `suites passed`, so a reader that sees the pass finds the line.
  changed=(${rel_changed[@]+"${rel_changed[@]}"}); removed=(${rel_removed[@]+"${rel_removed[@]}"})
  hooks="$(summary "$B/tests-hooks.log")"; gate="$(summary "$B/tests-gate.log")"
  state_add "$B" line "$(release_line)"
  check_running=0
  state_add "$B" suites passed
  check_settle || true
  answer "$NAME" "$B" || rc=$?
  exit "$rc"
}
# `check <name>`: started by the install; `wait` and the next install start it again when nobody runs it and it gave no
# answer. A release that is closed only answers; nothing runs again.
check_main() {
  local rc=0
  is_release || { echo "check: $NAME is not a release with a background check"; exit 2; }
  if [ -n "$(state_get "$B" result)" ]; then answer "$NAME" "$B" || rc=$?; exit "$rc"; fi
  if [ "$handed" = 1 ] && [ -d "$CHECK_LOCK" ]; then echo "$$" > "$CHECK_LOCK/pid"; check_locked=1
  elif ! take_check_lock; then echo "check: the background check of $NAME already runs"; exit 0; fi
  if check_settle; then answer "$NAME" "$B" || rc=$?; exit "$rc"; fi
  check_run
}
wait_main() {
  local start=$SECONDS ran=0 run_rc="" rc=0
  is_release || { echo "wait: $NAME is not a release with a background check"; exit 2; }
  while [ -z "$(state_get "$B" result)" ]; do
    if check_lock_live; then
      if [ $((SECONDS - start)) -ge "$CHECK_WAIT" ]; then echo "wait: the background check of $NAME still runs after $CHECK_WAIT s"; exit 3; fi
      sleep 1; continue
    fi
    [ "$ran" = 0 ] || break
    case "$(state_get "$B" suites)" in
      passed) case "$(state_get "$B" review)" in "before "*|"kept "*|"undo "*) ;; *) break ;; esac ;;   # it waits for its review only
      "failed "*) ;;
      *) echo "wait: nobody runs the background check of $NAME; it runs now (log: $B/check.log)" ;;
    esac
    ran=1; run_rc=0
    bash "$SELF" check "$NAME" >> "$B/check.log" 2>&1 < /dev/null || run_rc=$?
  done
  answer "$NAME" "$B" "$run_rc" || rc=$?
  exit "$rc"
}
review_main() {   # keep|undo <report file> [why]
  local verb="${1:-}" report="${2:-}" why="${3:-}" rc=0
  why="$(printf '%s' "$why" | tr '\r\n' '  ')"
  if { [ "$verb" != keep ] && [ "$verb" != undo ]; } || ! readable_report "$report" || { [ "$verb" = undo ] && [ -z "${why// /}" ]; }; then
    echo "usage: $HOW review <release-name> keep <report file>"
    echo "       $HOW review <release-name> undo <report file> <why>"
    echo "  (the report file must be there and not empty; undo needs a why)"
    exit 2
  fi
  is_release || { echo "review: $NAME is not a release with a background check"; exit 2; }
  if [ -n "$(state_get "$B" result)" ]; then
    answer "$NAME" "$B" || rc=$?
    if [ "$verb" = keep ]; then [ "$rc" = 0 ] || exit 2; exit 0; fi
    case "$rc" in 2) exit 0 ;; 4) exit 4 ;; esac
    echo "review: $NAME is closed as kept; this command does not undo it (undo it by hand from $B/manifest.txt)"
    exit 2
  fi
  if [ "$verb" = keep ]; then
    state_add "$B" review "kept $report"
    if take_check_lock; then
      if [ "$(state_get "$B" suites)" = passed ]; then close_kept; answer "$NAME" "$B" || rc=$?; exit "$rc"; fi
      free_check_lock
    fi
    echo "REVIEW: kept for $NAME; its background check is not finished: $HOW wait $NAME"
    exit 0
  fi
  # undo: recorded first, so a check that runs now undoes the release itself when its suites end
  state_add "$B" review "undo $why"
  wait_check_free || { echo "review: the background check of $NAME still runs after $CHECK_WAIT s; it undoes the release when it ends: $HOW wait $NAME"; exit 3; }
  _lock_rc=0; take_install_lock "$NAME, review undo since $(date -u +%Y-%m-%dT%H:%MZ)" || _lock_rc=$?
  case "$_lock_rc" in
    0) ;;
    1) echo "ABORTED: an install runs now ($lock_note); run the same command when it ends"; exit 1 ;;
    3) exit 1 ;;
    *) echo "ABORTED: cannot create the lock folder $LOCK; run the same command again"; exit 1 ;;
  esac
  take_check_lock || { echo "review: a background check of $NAME started again; it undoes the release when it ends: $HOW wait $NAME"; exit 3; }
  [ -n "$(state_get "$B" result)" ] || undo_release "the review by the other engine: $why"
  answer "$NAME" "$B" || rc=$?
  case "$rc" in 2) exit 0 ;; 4) exit 4 ;; 3) exit 3 ;; esac
  echo "review: $NAME is closed as kept; this command does not undo it (undo it by hand from $B/manifest.txt)"
  exit 2
}
case "$MODE" in
  check) check_main ;;
  wait) wait_main ;;
  review) review_main "${@:2}" ;;
esac

suites_here
# 2026-12-04 (re-check): a live file that changed while only the chosen test files ran here was kept, and the release was
# recorded on the verdict of the run before the write. The files are compared once more: when they are no longer the
# tested ones, both whole suites run here on them, as an install with no other PC runs them.
if [ "$suites_before" = 1 ] && ! still_tested; then suites_before=0; suites_here; fi
# The release line is written only now, for an install that stays (2026-11-17, audit I2: it used to be
# written before the verdict, so a failed install was logged as a release).
if [ "$track" = 1 ]; then
  # Both suites passed and the review is still open: the release waits for it, as a release of the fast path does.
  state_add "$B" line "$(release_line)"; state_add "$B" suites passed
  printf '%s\n' "$NAME" > "$PENDING"
  phase=done
  echo "REVIEW: the other engine reads this release now. Record its answer: $HOW review $NAME keep|undo <report file> [\"why\"]"
  exit 0
fi
{ release_line; printf '\n'; } >> "$C/backups/RELEASES.md"
phase=done
