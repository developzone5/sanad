#!/usr/bin/env bash
# remote-suites.sh — an install's test suite on the other PC, on the files this PC will hold after the install.
#
# 2026-12-04 (owner): "This PC is the manager: it edits, commits and runs the sessions. Everything heavy runs on the
# other PC." Both suites of one install kept this PC at 100% for 13 to 15 minutes. With another PC set
# (git config --global sanad.remoteHost), workflow-install.sh runs the gate suite there and the hook suite here, at the
# same time, before it writes any file here. "A second PC is an option, never a need": whenever a step here cannot be
# done, or its answer does not come back, it says why in one line and the installer runs both suites here, as before.
#
# Usage:
#   remote-suites.sh stage <candidate> <live .claude> <live .agents/skills> <live .codex> <changed list> <work dir>
#   remote-suites.sh reach <host>                                            does the other PC answer? (an install asks first)
#   remote-suites.sh send <host> <work dir>
#   remote-suites.sh same <live .claude> <live .agents/skills> <live .codex> <work dir>
#   remote-suites.sh run <work dir> <hooks|gate>
#   remote-suites.sh again <work dir> <hooks|gate> <test file> <out log>   one test file alone, there; its exit is the runner's,
#                                                                            or 75 when no answer came back for this very run
#   remote-suites.sh clean <work dir>                                        removes the copy there and the tree here
#
# `stage` builds <work dir>/stage: the live folders the suites read, the release's changed files over them and its
# removed files taken out (<changed list>: one path per line, as the installer names them). That is the tree this PC
# will hold after the install. A test under it reads that tree, not a machine's own install (it sits three folders
# under a claude/skills/sanad/SKILL.md). From ~/.codex only the files an install writes are copied: config.toml,
# AGENTS.md and agents/*.toml. It writes down what the suites read: staged.sums, each file of the tree, and
# release.sums, each file of the release (its hash in the tree, or `gone` for a removed one).
# `same` is asked after the install's write: are the files this PC now holds, byte for byte, the files the suites read?
# Each file of the release is compared at the place the install wrote it, then the whole tree. A candidate file edited
# while they ran, or a live file another session changed meanwhile, means the verdict is not about the installed files,
# and both suites run here on them.
# `send` checks the other PC (it answers, runs Windows, has Git for Windows and the same Node version as this PC),
# copies the tree to a scratch folder there as one archive and unpacks it.
# `run` runs one suite there under Git's own bash and brings back <work dir>/tests-<suite>.log, <suite>.exit and
# skipped-<suite>.txt (skipped-files.mjs: the test file of each test that was skipped there).
#   exit 0, last line `STAGED`, `REACHED <host>[ (at <the way that answered>)]`, `SENT <host>`, `SAME` or `RAN <host> <suite> <the runner's exit>`
#   exit 3, last line `SUITES: run here — <why>`: nothing was judged there
#   exit 4 (`reach` only), last line `SUITES: run here — <host> does not answer at …`: no way to the other PC answered
# The other PC runs Windows, as for remote-sync.sh. It is reached by its ssh name (at the address its ssh config saves),
# then by its machine name (sanad.remoteName, kept each time it answers) and that name with .local, then by each
# sanad.remoteAddress.
# Node there: `node` on its PATH, or `git config --global sanad.suitesNode <path of node.exe there>` (the node.exe of a
# whole Node install: a test runs npx, which sits beside it).
# The copy's folder there: that PC's temp folder, or `git config --global sanad.suitesDir <folder there>` (for example
# one the virus scanner leaves out: the tests start thousands of small programs and write thousands of small files).
# Env: SANAD_SUITES_LIMIT_SECONDS (3600): the longest wait for one suite. SANAD_SUITES_STEP_SECONDS (120): the longest
# wait for any other step on the other PC; unpacking the tree there and removing it may take five times that, the copy
# of the archive 900. No step waits for ever (where the `timeout` command exists).
set -uo pipefail
# This script keeps its shell options to itself, turns pattern expansion on, and turns off an inherited "fail when a
# pattern matches nothing" (failglob), which would end it at a loop that finds no file, such as no Codex role file. A
# shell that got SHELLOPTS or BASHOPTS from its environment keeps them exported, and so hands every option of this
# script (nounset, no pattern expansion) to each bash it starts (fifth short check, 2026-12-05: started with pattern
# expansion off, the copy held no Codex role file).
set +f; shopt -u failglob; export -n SHELLOPTS BASHOPTS

ROOTS="CLAUDE.md agents hooks output-styles scripts skills"
# Two folders under ~/.claude/skills are the Claude app's own: the skills it syncs on its own clock, and its bin of
# removed ones. 2026-12-04: a sync round rewrote two files there while a trial's suites ran; the comparison after the
# write would have sent both suites back to this PC for files no install writes. They stay in the copy the suites read,
# and the comparison of the two trees leaves them out. A file of the release is compared by itself, at the place the
# install writes it (release.sums), so no spelling of its path matters: another case, a short name such as TRASH~1, a
# link, a folder the suites do not read (third short check, 2026-12-05: each spelling refused let one more through).
APP_OWNED='^claude/skills/(synced|[.]trash)/'
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=12 -o ServerAliveInterval=30 -o ServerAliveCountMax=6)
SCP=(scp -q -o BatchMode=yes -o ConnectTimeout=12 -o ServerAliveInterval=30 -o ServerAliveCountMax=6)
host=""; rdir=""; rbash=""; via=(); via_addr=""; tried=()
STEP="${SANAD_SUITES_STEP_SECONDS:-120}"; case "$STEP" in ''|*[!0-9]*|0*) STEP=120 ;; esac

here() { echo "SUITES: run here — $1"; exit 3; }
# A value that goes into a command line of the other PC (cmd.exe) holds none of these.
unsafe() { case "$1" in *[\"\&\|\<\>\^%\'\`\$\;\!]*|*$'\n'*|*$'\r'*) return 0;; esac; return 1; }
# A command that ends after $1 seconds at the latest (2026-12-04, review: a clean-up that hung on the other PC kept the
# install, and its lock, for ever).
bounded() { if command -v timeout >/dev/null 2>&1; then timeout "$@"; else shift; "$@"; fi; }
on_for() { local s="$1"; shift; bounded "$s" "${SSH[@]}" ${via[@]+"${via[@]}"} "$host" "$@" 2>/dev/null < /dev/null | tr -d '\r'; }
on() { on_for "$STEP" "$@"; }
LONG=$((STEP * 5))   # unpacking the tree there and removing it: thousands of small files

# 2026-12-08 (owner): "its address changed from 10.20.40.46 to 10.20.40.52 and the whole suites ran on this PC with no
# word to me. New rule: when the saved address does not answer, the installer tries the PC by its name." The ways to the
# other PC, in order: its ssh name (the address its ssh config saves), the machine name it gave the last time it answered
# (sanad.remoteName) and that name with .local, then each sanad.remoteAddress. Each try is bounded. A way is given to ssh
# as `-o HostName=<way>`, so one with any sign but a letter, a digit or . _ : - is left out.
answers() { bounded "$STEP" "${SSH[@]}" "$@" "$host" "echo ok" 2>/dev/null < /dev/null | tr -d '\r' | grep -qx ok; }
saved_name() {   # sanad.remoteName, when it is a machine name
  local n; n="$(git config --global --get sanad.remoteName 2>/dev/null | tr -d '\r')"
  [[ "$n" =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,62}$ ]] && printf '%s' "$n"
}
saved_address() {   # the address the ssh config gives $host (ssh -G reads it without a connection); nothing when it gives none
  local a; a="$(bounded "$STEP" ssh -G "$host" 2>/dev/null < /dev/null | tr -d '\r' | sed -n 's/^hostname //p' | head -1)"
  [ "$a" != "$host" ] && [[ "$a" =~ ^[A-Za-z0-9._:-]+$ ]] && printf '%s' "$a"
}
way_in() {   # sets via_addr and via to the first way that answers (none for the ssh name itself); false when none answers
  via_addr=""; via=(); tried=()
  answers && return 0
  local name a seen ways=()
  name="$(saved_name)"; seen=" $(saved_address) "
  [ -z "$name" ] || ways=("$name" "$name.local")
  while IFS= read -r a; do [ -z "$a" ] || ways+=("${a%$'\r'}"); done <<< "$(git config --global --get-all sanad.remoteAddress 2>/dev/null)"
  for a in ${ways[@]+"${ways[@]}"}; do
    case "$a" in ''|*[!A-Za-z0-9._:-]*) continue ;; esac
    case "$seen" in *" $a "*) continue ;; esac
    seen="$seen$a "
    case "$a" in "$name"|"$name.local") ;; *) tried+=("$a") ;; esac
    if answers -o "HostName=$a"; then via_addr="$a"; via=(-o "HostName=$a"); return 0; fi
  done
  return 1
}
lost_why() {   # after way_in found none: the ways that were tried, in one line
  local addr name parts=() why
  addr="$(saved_address)"; name="$(saved_name)"
  parts=("at its saved address${addr:+ ($addr)}")
  [ -z "$name" ] || parts+=("by its name ($name)")
  [ ${#tried[@]} -eq 0 ] || parts+=("at sanad.remoteAddress ($(printf '%s, ' "${tried[@]}" | sed 's/, $//'))")
  case ${#parts[@]} in
    1) why="${parts[0]}" ;;
    2) why="${parts[0]} or ${parts[1]}" ;;
    *) why="${parts[0]}, ${parts[1]} or ${parts[2]}" ;;
  esac
  [ -n "$name" ] || why="$why; its name is not known yet"
  printf '%s does not answer %s' "$host" "$why"
}
keep_name() {   # the other PC answered: the machine name it gives (`hostname` there) is kept for the next time its address fails
  local n; n="$(on hostname)"
  [[ "$n" =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,62}$ ]] || return 0
  [ "$(git config --global --get sanad.remoteName 2>/dev/null | tr -d '\r')" = "$n" ] \
    || git config --global --replace-all sanad.remoteName "$n" > /dev/null 2>&1 || true
}

# What `send` found: where the copy is and how the other PC is reached (run, again and clean read it).
state() { sed -n "s/^$2=//p" "$1/there.txt" 2>/dev/null | head -1; }
load() {   # $1 = work dir
  host="$(state "$1" host)"; rdir="$(state "$1" dir)"; rbash="$(state "$1" bash)"
  local a; a="$(state "$1" via)"; via=(); [ -z "$a" ] || via=(-o "HostName=$a")
  [ -n "$host" ] && [ -n "$rdir" ] && [ -n "$rbash" ]
}

# One line for each file of a tree the suites read: "<path as the installer names it><TAB><hash of its content>".
sums() {   # $1 = a .claude folder, $2 = a skills mirror, $3 = a .codex folder
  local r f
  for r in $ROOTS; do
    [ -e "$1/$r" ] || continue
    (cd "$1" && find -L "$r" -type f -print0 | xargs -0 -r sha1sum) | sed -E 's|^\\?([0-9a-f]{40}) [ *](.*)$|claude/\2\t\1|' \
      | awk -F'\t' -v own="$APP_OWNED" '$1 !~ own' || return 1
  done
  if [ -d "$2" ]; then
    (cd "$2" && find -L . -type f -print0 | xargs -0 -r sha1sum) | sed -E 's|^\\?([0-9a-f]{40}) [ *]\./(.*)$|agents/skills/\2\t\1|' || return 1
  fi
  for f in "$3/config.toml" "$3/AGENTS.md" "$3"/agents/*.toml; do
    [ -f "$f" ] || continue
    (cd "$3" && sha1sum "${f#"$3"/}") | sed -E 's|^\\?([0-9a-f]{40}) [ *](.*)$|codex/\2\t\1|' || return 1
  done
}

# The sha1 of one file's bytes, read from stdin so that no file name is in the output; fails when there is no file to
# read or the tool gives no hash, so a failure never reads as "the same".
hash_of() { local h; h="$(sha1sum < "$1" 2>/dev/null)" || return 1; h="${h%% *}"; [[ "$h" =~ ^[0-9a-f]{40}$ ]] || return 1; printf '%s' "$h"; }
# The lines of a list file, into `rows`, all read before one is used; fails when the file cannot be opened or read, and
# an empty file is no lines (fourth short check, 2026-12-05: a `while … done < file` whose file could not be opened
# skipped its loop in silence, and `same` could say SAME). The text is split at its newlines in the shell itself, with
# no pattern expanded: bash 3.2 has no mapfile, and a here-string is one more redirection that could fail in silence.
# A blank line is no line; neither list says anything on one. The script turns pattern expansion on at its start, so
# the `set +f` here gives back the state the script set.
lines_of() { local t; t="$(cat -- "$1" 2>/dev/null)" || return 1; local IFS=$'\n'; set -f; rows=($t); set +f; }

cmd_stage() {
  local cand="${1:?candidate}" c="${2:?live .claude}" a="${3:?live .agents/skills}" x="${4:?live .codex}" list="${5:?changed list}" work="${6:?work dir}"
  local stage="$work/stage" r f h
  rm -rf "$stage"; mkdir -p "$stage/claude" || here "the tree cannot be made in $work"
  for r in $ROOTS; do
    [ -e "$c/$r" ] || continue
    cp -rL "$c/$r" "$stage/claude/$r" || here "the live folder $r could not be copied"
  done
  if [ -d "$a" ]; then { mkdir -p "$stage/agents" && cp -rL "$a" "$stage/agents/skills"; } || here "the live folder of the Codex skills could not be copied"; fi
  for f in config.toml AGENTS.md; do
    [ -f "$x/$f" ] || continue
    { mkdir -p "$stage/codex" && cp "$x/$f" "$stage/codex/$f"; } || here "the live Codex file $f could not be copied"
  done
  for f in "$x"/agents/*.toml; do
    [ -f "$f" ] || continue
    { mkdir -p "$stage/codex/agents" && cp "$f" "$stage/codex/agents/"; } || here "the live Codex role files could not be copied"
  done
  # The same paths as the installer's own write: claude/…, agents/skills/…, and from codex the three kinds above.
  local rows=() kept=()
  lines_of "$list" || here "the list of the changed files cannot be read: $list"
  for f in ${rows[@]+"${rows[@]}"}; do
    f="${f%$'\r'}"
    case "$f" in claude/*|agents/skills/*|codex/config.toml|codex/AGENTS.md|codex/agents/*.toml) ;; *) continue ;; esac
    case "$f" in *..*) here "a changed path holds two dots: $f" ;; esac
    if [ -f "$cand/$f" ]; then { mkdir -p "$(dirname "$stage/$f")" && cp "$cand/$f" "$stage/$f"; } || here "the changed file $f could not be copied"
    else rm -f "$stage/$f"; fi
    kept+=("$f")
  done
  # release.sums: each of those paths as the tree holds it after all the writes above, "<path><TAB><hash>", or
  # "<path><TAB>gone" when nothing is there (fourth short check, 2026-12-05: two paths of one release can reach one file
  # of the tree, and the suites read the last bytes written to it, not the bytes of an earlier copy).
  : > "$work/release.sums" || here "the list of the release's files cannot be written in $work"
  for f in ${kept[@]+"${kept[@]}"}; do
    if [ ! -e "$stage/$f" ]; then h=gone; else h="$(hash_of "$stage/$f")" || here "the tree holds a folder or an unreadable file at $f, a path of the release"; fi
    printf '%s\t%s\n' "$f" "$h" >> "$work/release.sums" || here "the list of the release's files cannot be written in $work"
  done
  { [ -d "$stage/claude/hooks/tests" ] && [ -d "$stage/claude/skills/gate/tests" ] && [ -f "$stage/claude/scripts/install-lists.mjs" ] \
    && [ -f "$stage/claude/scripts/remote/skipped-files.mjs" ]; } || here "the tree has no hook tests, gate tests, lists file or skipped-files.mjs"
  # What the suites read, file by file, written before any test can add a file to the tree: `same` compares this PC with it.
  { sums "$stage/claude" "$stage/agents/skills" "$stage/codex" > "$work/staged.sums" && [ -s "$work/staged.sums" ]; } \
    || here "the files of the tree could not be listed (find, xargs, sha1sum and sed are needed)"
  echo "STAGED"
}

cmd_same() {
  local c="${1:?live .claude}" a="${2:?live .agents/skills}" x="${3:?live .codex}" work="${4:?work dir}"
  [ -s "$work/staged.sums" ] || here "the list of the files the suites read is missing in $work"
  [ -f "$work/release.sums" ] || here "the list of the release's files is missing in $work"
  # Each file of the release at the place the install wrote it (the places of live() in workflow-install.sh), wherever
  # that is; then the two trees. The whole list is read first: a list that cannot be read is no answer, never SAME.
  local rows=() line p h L now
  lines_of "$work/release.sums" || here "the list of the release's files cannot be read in $work"
  for line in ${rows[@]+"${rows[@]}"}; do
    p="${line%$'\t'*}"; h="${line##*$'\t'}"
    { [ "$p" != "$line" ] && { [ "$h" = gone ] || [[ "$h" =~ ^[0-9a-f]{40}$ ]]; }; } || here "the list of the release's files cannot be read in $work"
    case "$p" in
      claude/*) L="$c/${p#claude/}" ;;
      agents/skills/*) L="$a/${p#agents/skills/}" ;;
      codex/config.toml|codex/AGENTS.md|codex/agents/*.toml) L="$x/${p#codex/}" ;;
      *) here "the list of the release's files names a path the install does not write: $p" ;;
    esac
    # What the place holds now, in the words of the list: `gone`, or its hash (a hash that cannot be made is neither).
    if [ ! -e "$L" ]; then now=gone; else now="$(hash_of "$L")" || now=unread; fi
    [ "$now" = "$h" ] || here "the installed files are not the files the suites read ($p differs): a file changed while they ran"
  done
  { sums "$c" "$a" "$x" > "$work/live.sums" && [ -s "$work/live.sums" ]; } || here "the installed files could not be listed"
  { LC_ALL=C sort "$work/staged.sums" > "$work/staged.sorted" && LC_ALL=C sort "$work/live.sums" > "$work/live.sorted" \
    && [ -s "$work/staged.sorted" ] && [ -s "$work/live.sorted" ]; } || here "the two lists of files could not be compared"
  if ! cmp -s "$work/staged.sorted" "$work/live.sorted"; then
    local first; first="$(diff "$work/staged.sorted" "$work/live.sorted" | sed -n 's/^[<>] \([^\t]*\)\t.*$/\1/p' | head -1)"
    here "the installed files are not the files the suites read (${first:-a file that is not named} differs): a file changed while they ran"
  fi
  echo "SAME"
}

# `reach` is asked by an install before its first test: when no way answers, the install stops and asks the owner, so the
# suites never move to this PC without a word (exit 4, its own code: any other failure is not a lost PC).
cmd_reach() {
  host="${1:?host}"
  unsafe "$host" && here "the name of the other PC holds a shell character"
  way_in || { echo "SUITES: run here — $(lost_why)"; exit 4; }
  keep_name
  echo "REACHED $host${via_addr:+ (at $via_addr)}"
}

cmd_send() {
  host="${1:?host}"; local work="${2:?work dir}" stage="$2/stage"
  [ -d "$stage/claude" ] || here "there is no tree in $work"
  unsafe "$host" && here "the name of the other PC holds a shell character"
  way_in || here "$(lost_why)"
  keep_name

  [ "$(on 'echo %OS%')" = Windows_NT ] || here "$host is not a Windows PC, and a suite runs there on Windows only"
  # Where the copy goes there: the folder sanad.suitesDir names, else that PC's temp folder. Every scratch folder a
  # test makes is inside the copy too (the runner below), so one folder holds all the work and `clean` removes all of it.
  local rroot; rroot="$(git config --global --get sanad.suitesDir 2>/dev/null || true)"
  if [ -n "$rroot" ]; then
    rroot="${rroot//\//\\}"; rroot="${rroot%\\}"
    unsafe "$rroot" && here "sanad.suitesDir holds a shell character"
    on "if not exist \"$rroot\\\" mkdir \"$rroot\"" >/dev/null
    [ "$(on "if exist \"$rroot\\\" echo there")" = there ] || here "the folder sanad.suitesDir names ($rroot) is not on $host and could not be made"
  else
    rroot="$(on 'echo %TEMP%')"
    { [ -n "$rroot" ] && [ "$rroot" != '%TEMP%' ] && ! unsafe "$rroot"; } || here "$host named no usable temp folder"
  fi
  local gitexec; gitexec="$(on 'git --exec-path')"
  case "$gitexec" in
    ?:/*/libexec/git-core) rbash="${gitexec%/*/libexec/git-core}/bin/bash.exe"; rbash="${rbash//\//\\}" ;;
    *) here "$host has no Git for Windows, and its bash runs the suite" ;;
  esac
  unsafe "$rbash" && here "the path of Git on $host holds a shell character"
  [ "$(on "if exist \"$rbash\" echo there")" = there ] || here "$host has no $rbash"

  local rnode; rnode="$(git config --global --get sanad.suitesNode 2>/dev/null || true)"; rnode="${rnode:-node}"
  unsafe "$rnode" && here "sanad.suitesNode holds a shell character"
  local nhere nthere; nhere="$(node --version 2>/dev/null || true)"; nthere="$(on "\"${rnode//\//\\}\" --version")"
  { [ -n "$nhere" ] && [ "$nhere" = "$nthere" ]; } \
    || here "Node differs: ${nhere:-none} here, ${nthere:-none} on $host. Install Node ${nhere:-of this PC} there, or name one that is there: git config --global sanad.suitesNode <path of node.exe on $host>"
  # A named node.exe is the one of a whole Node install: a gate test runs npx, which sits beside it.
  case "$rnode" in *[\\/]*)
    local nhome="${rnode//\//\\}"; nhome="${nhome%\\*}"
    [ "$(on "if exist \"$nhome\\node_modules\\npm\\bin\\npx-cli.js\" echo there")" = there ] \
      || here "sanad.suitesNode names a node.exe with no npm beside it on $host ($nhome): name the node.exe of a whole Node install" ;;
  esac

  printf '%s\n' "$rnode" > "$stage/node.txt"
  runner > "$stage/run-suites.sh"
  rm -f "$work/stage.tgz"
  (cd "$stage" && tar -czf ../stage.tgz .) || here "the tree could not be packed"

  rdir="$rroot\\sanad-suites-$(date +%m%d%H%M%S)-$$"
  local rfwd="${rdir//\\//}"
  # The folder's name is written down before it is made (re-check, 2026-12-04: a folder that was made, but whose check
  # got no answer, stayed there and nobody named it): `clean` removes what this file names, or says that it stays.
  printf 'host=%s\nvia=%s\ndir=%s\nbash=%s\n' "$host" "$via_addr" "$rdir" "$rbash" > "$work/there.txt" || here "$work cannot be written"
  on "mkdir \"$rdir\"" >/dev/null
  [ "$(on "if exist \"$rdir\\\" echo there")" = there ] || here "a scratch folder could not be made on $host"
  (cd "$work" && bounded 900 "${SCP[@]}" ${via[@]+"${via[@]}"} stage.tgz "$host:$rfwd/stage.tgz" < /dev/null) || here "the copy to $host failed"
  [ "$(on_for "$LONG" "cd /d \"$rdir\" && tar -xzf stage.tgz && del stage.tgz && echo unpacked")" = unpacked ] || here "the tree could not be unpacked on $host"
  rm -f "$work/stage.tgz"
  echo "SENT $host${via_addr:+ (at $via_addr)}"
}

# The script that runs on the other PC, inside the copied tree (Git's bash, a login shell: its tools and that PC's PATH).
runner() {
  cat <<'RUNNER'
#!/usr/bin/env bash
# Written by remote-suites.sh. `run <hooks|gate>`: that suite, with its log and its exit code.
# `again <hooks|gate> <test file>`: one test file alone.
# Pattern expansion on: the search for TypeScript below needs it, whatever this PC's shell began with (fifth short
# check, 2026-12-05: with it off the search finds nothing, the native-runner test is skipped here, and its file runs
# again on the PC that sent this copy). An inherited "fail when a pattern matches nothing" (failglob) would end this
# script at that search when it finds nothing, so it is off. The test files start bash themselves, and SHELLOPTS or
# BASHOPTS that came from this PC's environment stay exported: they are kept from those shells, as the installer keeps
# its own options.
set +f; shopt -u failglob; export -n SHELLOPTS BASHOPTS
R="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Each test's scratch folder is made inside this copy, not in the PC's temp folder: one folder holds all the work.
win() { if command -v cygpath >/dev/null 2>&1; then cygpath "$@"; else printf '%s\n' "${@: -1}"; fi; }
mkdir -p "$R/t" && export TMPDIR="$R/t" TEMP="$(win -w "$R/t")" TMP="$(win -w "$R/t")"
node_exe="$(head -1 "$R/node.txt" 2>/dev/null | tr -d '\r')"
case "$node_exe" in *[\\/]*) PATH="$(dirname "$(win -u "$node_exe")"):$PATH" ;; esac
# The native-runner test needs a real TypeScript install: the same search as workflow-install.sh.
if [ -z "${WORKFLOW_TYPESCRIPT_RUNNER:-}" ]; then
  for c in "$HOME"/source/repos/*/node_modules/typescript/bin/tsc "$HOME"/source/repos/*/*/node_modules/typescript/bin/tsc; do
    [ -f "$c" ] && export WORKFLOW_TYPESCRIPT_RUNNER="$c" && break
  done
fi
case "${2:-}" in
  hooks) tests="$R/claude/hooks/tests"; reporter=../../scripts/remote/skipped-files.mjs ;;
  gate) tests="$R/claude/skills/gate/tests"; reporter=../../../scripts/remote/skipped-files.mjs ;;
  *) exit 2 ;;
esac
rc=0
if [ "${1:-}" = again ]; then
  # $4 names this very run: its log and its exit code are never those of another file's run.
  case "${4:-}" in ''|*[!A-Za-z0-9]*) exit 2 ;; esac
  (cd "$tests" && env -u FORCE_COLOR NO_COLOR=1 SANAD_SUITES=here node --test --test-reporter=spec "$3" < /dev/null) > "$R/again-$4.log" 2>&1 || rc=$?
  echo "$rc" > "$R/again-$4.exit"
  exit 0
fi
[ "${1:-}" = run ] || exit 2
# The suite is alone on this PC: its test slots come from this PC's own cores (install-lists.mjs concurrency-alone).
# SANAD_SUITES=here: a test that runs an installer of its own never sends a suite to another PC.
conc=""
if node --test-concurrency=1 -e 0 >/dev/null 2>&1; then
  n="$(node "$R/claude/scripts/install-lists.mjs" concurrency-alone there 2>/dev/null || true)"
  case "$n" in ''|*[!0-9]*) ;; *) conc="--test-concurrency=$n" ;; esac
fi
rm -f "$R/$2.exit" "$R/skipped-$2.txt"
# The second reporter writes the test file of each skipped test (skipped-files.mjs): the runner names it, nobody guesses it.
(cd "$tests" && env -u FORCE_COLOR NO_COLOR=1 SANAD_SUITES=here node --test $conc --test-reporter=spec --test-reporter-destination=stdout \
  "--test-reporter=$reporter" "--test-reporter-destination=$(win -m "$R/skipped-$2.txt")" < /dev/null) > "$R/tests-$2.log" 2>&1 || rc=$?
echo "$rc" > "$R/$2.exit"
RUNNER
}

# One command of the runner there; with the `timeout` command, at most SANAD_SUITES_LIMIT_SECONDS.
there() {
  local limit="${SANAD_SUITES_LIMIT_SECONDS:-3600}" line="\"$rbash\" -l \"${rdir//\\//}/run-suites.sh\" $1"
  bounded "$limit" "${SSH[@]}" ${via[@]+"${via[@]}"} "$host" "$line" < /dev/null
}
# Brings files of the copy there into the work dir: $1 = work dir, the rest = file names.
fetch() {
  local work="$1" rfwd="${rdir//\\//}" f from=(); shift
  for f in "$@"; do rm -f "$work/$f"; from+=("$host:$rfwd/$f"); done
  (cd "$work" && bounded "$STEP" "${SCP[@]}" ${via[@]+"${via[@]}"} "${from[@]}" . 2>/dev/null < /dev/null) || return 1
  for f in "$@"; do [ -f "$work/$f" ] || return 1; done
}

cmd_run() {
  local work="${1:?work dir}" suite="${2:?hooks|gate}"
  case "$suite" in hooks|gate) ;; *) echo "remote-suites: unknown suite $suite"; exit 2 ;; esac
  load "$work" || here "no copy on the other PC is recorded in $work"
  there "run $suite" > "$work/ssh-$suite.out" 2>&1 || true   # what the connection printed; the verdict is the two files below
  fetch "$work" "tests-$suite.log" "$suite.exit" \
    || here "the answer of the $suite suite did not come back from $host (no result within ${SANAD_SUITES_LIMIT_SECONDS:-3600} s, or the connection was lost)"
  local rc; rc="$(tr -d '\r\n ' < "$work/$suite.exit")"
  case "$rc" in ''|*[!0-9]*) here "the answer of the $suite suite from $host names no exit code" ;; esac
  # The list of skipped tests is asked for alone: without it the verdict stands, and the whole suite runs here after the write.
  fetch "$work" "skipped-$suite.txt" || rm -f "$work/skipped-$suite.txt"
  echo "RAN $host $suite $rc"
}

cmd_again() {
  local work="${1:?work dir}" suite="${2:?hooks|gate}" file="${3:?test file}" out="${4:?out log}"
  : > "$out"
  load "$work" || { echo "remote-suites: no copy on the other PC is recorded in $work" >> "$out"; exit 2; }
  case "$suite" in hooks|gate) ;; *) echo "remote-suites: unknown suite $suite" >> "$out"; exit 2 ;; esac
  case "$file" in ''|*[!A-Za-z0-9._/-]*|*..*|/*) echo "remote-suites: not a test file name: $file" >> "$out"; exit 2 ;; esac
  # 2026-12-04 (review): each run alone has its own name there. A run that never started (the connection failed) found
  # the log of the file before it and passed with it; and no answer is no verdict (exit 75), never a failed test.
  # The name is the next number of this work dir, which has one copy there (re-check: a name made from the clock and a
  # random number can come twice).
  local n; n="$(cat "$work/again.count" 2>/dev/null || echo 0)"; case "$n" in ''|*[!0-9]*) n=0 ;; esac
  n=$((n + 1))
  echo "$n" > "$work/again.count" || { echo "SUITES: run here — $work cannot be written" >> "$out"; exit 75; }
  local run="a${n}p$$"
  there "again $suite $file $run" > /dev/null 2>&1 || true
  fetch "$work" "again-$run.log" "again-$run.exit" \
    || { echo "SUITES: run here — the answer for $file, run alone, did not come back from $host" >> "$out"; exit 75; }
  cat "$work/again-$run.log" > "$out"
  local rc; rc="$(tr -d '\r\n ' < "$work/again-$run.exit")"
  rm -f "$work/again-$run.log" "$work/again-$run.exit"
  case "$rc" in ''|*[!0-9]*) echo "SUITES: run here — the answer for $file, run alone on $host, names no exit code" >> "$out"; exit 75 ;; esac
  [ "$rc" != 75 ] || rc=1   # 75 is this script's own word for "no answer"
  exit "$rc"
}

cmd_clean() {
  local work="${1:?work dir}"
  # Only a folder this script made is removed there: its name ends in sanad-suites-<date>-<number>.
  if load "$work" && ! unsafe "$rdir" && [[ "$rdir" =~ [\\]sanad-suites-[0-9]+-[0-9]+$ ]]; then
    on_for "$LONG" "if exist \"$rdir\" rmdir /s /q \"$rdir\"" >/dev/null 2>&1 || true
    # A folder that could not be removed (a test still runs in it, or the other PC stopped answering) is said, not hidden.
    case "$(on "if exist \"$rdir\" (echo there) else (echo gone)")" in
      gone) ;;
      there) echo "SUITES: a folder of this install stays on $host: $rdir" ;;
      *) echo "SUITES: $host did not answer, so a folder of this install may still be there: $rdir" ;;
    esac
  fi
  # staged.sums and release.sums stay: `same` reads them after the install's write, and clean runs before it.
  rm -rf "$work/stage" "$work/stage.tgz" "$work/there.txt" "$work/again.count" "$work/live.sums" "$work/live.sorted" "$work/staged.sorted"
}

case "${1:-}" in
  stage) shift; cmd_stage "$@" ;;
  reach) shift; cmd_reach "$@" ;;
  send) shift; cmd_send "$@" ;;
  same) shift; cmd_same "$@" ;;
  run) shift; cmd_run "$@" ;;
  again) shift; cmd_again "$@" ;;
  clean) shift; cmd_clean "$@" ;;
  *) echo "usage: remote-suites.sh stage <candidate> <live .claude> <live .agents/skills> <live .codex> <changed list> <work dir> | reach <host> | send <host> <work dir> | same <live .claude> <live .agents/skills> <live .codex> <work dir> | run <work dir> <hooks|gate> | again <work dir> <hooks|gate> <test file> <out log> | clean <work dir>"; exit 2 ;;
esac
