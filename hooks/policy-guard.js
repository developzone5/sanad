#!/usr/bin/env node
/*
 * policy-guard.js — PreToolUse(Bash|PowerShell) hook.
 * Mechanically enforces the CLAUDE.md rules that used to live in prose only:
 *
 *   DENY (impossible from Claude; the human can still run it by hand):
 *     - git push whose target is main/master/prod/production/release/*
 *     - outgoing code without completed verification and passing review/gate
 *     - any push or PR while a reviewer note has no outcome (rule 5, 2026-11-12)
 *     - git add . / -A / --all            (stage named files only)
 *     - gh pr merge · gh release *        (never merge, never cut a release)
 *     - gh pr create without --base, or with a prod base
 *     - gh api / graphql calls that merge, release, or delete
 *     - rm -r on a catastrophic target (/, ~, ., ..)
 *     - a shell command that writes a tracked code file (edit with the Edit tool only)
 *   ASK (forces the permission prompt even when an allow rule matches):
 *     - force-push, remote-branch delete, --all/--mirror/--tags
 *     - direct push to the integration branch (bypasses the PR flow)
 *     - non-draft PR, PR base that is not the integration branch, gh pr ready
 *     - git reset --hard · checkout -- / . · restore <path> · clean -f ·
 *       branch -D · stash drop/clear · tag · commit -a / --no-verify /
 *       --amend of a pushed commit · merge/rebase while on a shared branch
 *     - docker compose down -v · docker volume prune/rm · system prune ·
 *       docker push (GHCR auto-pull = a deploy)
 *     - rm -r / Remove-Item -Recurse outside build-output dirs
 *     - dotnet ef database drop · migrations remove · database update <target>
 *     - DROP/TRUNCATE/ALTER…DROP/DELETE-without-WHERE sent to a DB client
 *     - dropdb · kubectl delete · terraform destroy
 *     - a stop by name of node, codex or claude (taskkill /IM, pkill, killall, Stop-Process -Name, ids from pgrep …)
 *   A hidden push (git send-pack, git subtree push, find -exec, Start-Process, a variable subcommand) is judged as
 *   the push it is; a git subcommand that cannot be read is refused.
 *
 * Self-gating: anything else → allow instantly (no git call, no transcript
 * read). Publishing evidence fails closed; other inspection errors preserve an
 * existing denial or leave unrelated commands alone. Deterministic, no LLM.
 * While the owner has turned Sanad off (lib/sanad-off.cjs), only the push and PR
 * checks, a sanad.* or alias config write and the catastrophic delete stay on.
 *
 * Author: Eng. Mohammed Almutairi - Developzone.net
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// 2026-12-15 (owner, 1.5.0 item 28): "every check the push needs runs before the owner is asked." The push check
// (`sanad.mjs push-check`) runs THIS file, exactly as the host runs it, on the push it is going to make, so the dry run
// and the guard can never disagree: there is one decision code, and it is this file. The only difference is a marker in
// the input (DRY_RUN_KEY) that the host never sends: with it the guard writes no review record (a push that did not
// happen is not recorded) and adds every check refusal of the command to its answer. Neither changes an answer.
const DRY_RUN_KEY = 'sanad_push_check';

// ---------------------------------------------------------------------------
// Plumbing
// ---------------------------------------------------------------------------

// 2026-11-12: the host stops a hook after 25 s and then lets the command run, so a
// slow push check (many git calls, a large transcript) ended as a silent allow. The
// guard keeps its own 20 s budget, checked before every git call, and refuses a push
// it could not finish judging. Other commands keep their usual answer.
const BUDGET_MS = 20000;
const DEADLINE = Date.now() + BUDGET_MS;
const TIME_UP = 'Blocked by policy-guard: the push check ran out of time; run the push again.';
let outOfTime = false, publishing = false;
function timeLeft() { const left = DEADLINE - Date.now(); if (left <= 0) outOfTime = true; return left; }
// 2026-12-22 (review of 1.6.5): the reading of a very long command has its own part of that time, and judging its parts is
// watched too. Past it the guard answers by the guarded words in the text (see the end of this file).
const READ_MS = 12000;
// Not `late`: the command was read to its end, and a slow git may have used the time. `git merge` then keeps its question.
function inTime() { if (timeLeft() <= 0) throw new Error('the time to judge it ran out'); }

function allow() { process.exit(0); }
// 2026-12-15 (owner, 1.5.0 item 28): in a dry run (the push check) the answer also carries every check refusal, every
// deny and every ask of the command, in order; the host's own call never has the marker, so its answer is as before.
let dryRun = false;
const pushChecks = [], allDenied = [], allAsked = [];
function emit(decision, reason) {
  const out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } };
  if (dryRun) out[DRY_RUN_KEY] = { checks: pushChecks, denied: allDenied, asked: allAsked };
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

// 2026-12-24 (owner, 1.6.8 item 4: "the refusal itself prints that full list"): one pull request was refused seven times in
// a row, each time for one other thing. The refusal says its first reason as before, then every other one, each with its
// command. Words only: `verdict` still decides the answer.
function everyReason(first) {
  const rest = [...new Set(allDenied)].filter((t) => DENIED + t !== first && !saidTwice.has(t));
  if (!rest.length) return first;
  const once = (t) => t.split(' ' + RUN_IT).join('');
  return once(first) + '\n\nAlso refused (' + rest.length + '), all of it now:\n' + rest.map((t) => '- ' + once(t)).join('\n') + (pushChecks.some((c) => c.run) ? '\n\n' + RUN_ALL : '');
}
// Refusals that an earlier one already covers (missingCheck: the gate line named by two rules).
const saidTwice = new Set();
const DENIED = 'Blocked by policy-guard: ';

// deny outranks ask; the first reason of the winning kind is reported, and every other deny after it (everyReason).
let verdict = null;
// 2026-12-11 (owner, PR 1 item 2): "do not use Sanad" (this session) or "… in this project" turns off every rule here
// but the push and PR checks and the catastrophic delete. Those run inside kept(); every other deny or ask is dropped
// while Sanad is off. The switch is read only when a rule would drop (lib/sanad-off.cjs); a switch that cannot be read
// is "on", so nothing is ever dropped by an error.
let keep = false, _off;
function kept(fn) { const was = keep; keep = true; try { return fn(); } finally { keep = was; } }
function sanadOff() {
  if (_off === undefined) {
    try { _off = !!require(path.join(__dirname, 'lib', 'sanad-off.cjs')).isOff({ session_id: input.session_id, cwd, env: process.env }).off; }
    catch (e) { _off = false; }
  }
  return _off;
}
function dropped() { return !keep && sanadOff(); }
function deny(reason) { if (dropped()) return; allDenied.push(String(reason)); if (!verdict || verdict.d !== 'deny') verdict = { d: 'deny', r: DENIED + reason }; }
function ask(reason) { if (dropped()) return; allAsked.push(String(reason)); if (!verdict) verdict = { d: 'ask', r: 'policy-guard: ' + reason + ' — needs explicit confirmation (CLAUDE.md one-way door).' }; }

function readStdin() {
  try {
    let s = fs.readFileSync(0, 'utf8');
    if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
    return s;
  } catch (e) { return ''; }
}

let input = {};
try { input = JSON.parse(readStdin().trim() || '{}'); } catch (e) { allow(); }
dryRun = !!(input && input[DRY_RUN_KEY] === true);   // 2026-12-15 (owner, 1.5.0 item 28): the push check's own run (see DRY_RUN_KEY)
const cmd = input && input.tool_input && input.tool_input.command;
if (typeof cmd !== 'string' || !cmd.trim()) allow();
const cwd = input.cwd || process.cwd();
let gitCwd = cwd;

let scan = null;
try { scan = require(path.join(__dirname, 'lib', 'transcript-scan.js')); } catch (e) { scan = null; }
let shell = null;
try { shell = require(path.join(__dirname, 'lib', 'shell-command.cjs')); } catch (e) { shell = null; }
// ON_UNKNOWN without the shared grammar: irreversible actions deny, deletes ask,
// everything else passes (a weaker fallback parser would silently misjudge).
if (!shell) {
  if (/\b(?:git|gh)(?:\.exe)?["']?\s[^\n]*\b(?:push|merges?|releases?)\b|\b(?:npm|pnpm|yarn|bun)\S*\s[^\n]*\b(?:un)?publish\b|\bnuget\b[^\n]*\bpush\b/i.test(cmd))
    emit('deny', 'Blocked by policy-guard: its command parser (hooks/lib/shell-command.cjs) could not be loaded, so this publishing/merge command cannot be checked. Restore the library, then retry.');
  if (/(?:^|[\s;&|({"'])(?:rm|rmdir|rd|del|erase|ri|Remove-Item|rimraf)\b/i.test(cmd))
    emit('ask', 'policy-guard: command parser unavailable (hooks/lib/shell-command.cjs) — confirm this delete manually.');
  allow();
}
// 2026-11-18: the one rule of what is code (lib/code-paths.cjs), shared with the scanner. Without it a push cannot be judged.
let codePaths = null;
try { codePaths = require(path.join(__dirname, 'lib', 'code-paths.cjs')); } catch (e) { codePaths = null; }
// 2026-11-18: the review record (lib/review-store.cjs). Without it a "reused" verdict is refused.
let reviewStore = null;
try { reviewStore = require(path.join(__dirname, 'lib', 'review-store.cjs')); } catch (e) { reviewStore = null; }
let acceptedReview = null;
// Called once the push is allowed: the commits being pushed, as reviewed, go on record. Never blocks.
function writeAcceptedReview() {
  try {
    if (!acceptedReview || !reviewStore || remoteContext) return;
    // Repair round: only the reviewed folder is recorded; a HEAD of a reviewed tree and base is added (a squash).
    reviewStore.atPush(acceptedReview.transcript, true, acceptedReview.dir, acceptedReview.cwd, acceptedReview.base, input.session_id);
  } catch (e) { /* a record that cannot be written changes no answer */ }
}
const SHELL_OPTS = { tool: input.tool_name === 'Bash' ? 'Bash' : 'PowerShell', home: require('os').homedir(), tmp: (require('os').tmpdir || (() => ''))() };

function gitRaw(args) {
  const left = timeLeft();
  if (left <= 0) throw new Error('the guard ran out of time');
  return execFileSync('git', args, { cwd: gitCwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.min(8000, left), maxBuffer: 8 * 1024 * 1024, windowsHide: true });
}
// While a command from another machine is judged, this machine's repository says
// nothing about it: lookups answer "unknown" ('') instead of reading the wrong clone.
let remoteContext = false;
function git(args) {
  if (remoteContext) return '';
  try { return gitRaw(args).trim(); } catch (e) { timeLeft(); return ''; }
}
let _branch;
function currentBranch() { if (_branch === undefined) _branch = git(['rev-parse', '--abbrev-ref', 'HEAD']); return _branch; }
function headIsPushed() { return remoteContext || git(['branch', '-r', '--contains', 'HEAD']) !== ''; }
// A saved alias is looked up in the command's own folder, inside the time budget.
function resolveAlias(word, dir) {
  const left = timeLeft();
  if (left <= 0) return '';
  try { return execFileSync('git', ['config', '--get', 'alias.' + word], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.min(3000, left), windowsHide: true }).trim(); }
  catch (e) { return ''; }
}

const PROD_BRANCH = /^(main|master|prod|production|release(\/.+)?)$/i;
const INTEGRATION_BRANCH = /^(staging|develop|dev)$/i;
// A clone may name its own integration branch (`git config sanad.integration main`
// for a solo repo whose only branch is main) and its lane (`sanad.lane workflow`:
// Sanad's own hooks/skills need no independent reviewer, per CLAUDE.md). The human
// sets both in that clone; the guard asks before Claude writes a `sanad.*` key.
let _sanadConfig;
function sanadConfig(key) {
  if (!_sanadConfig || _sanadConfig.cwd !== gitCwd) {   // one command can address several clones (git -C …)
    _sanadConfig = { cwd: gitCwd, integration: git(['config', '--get', 'sanad.integration']), lane: git(['config', '--get', 'sanad.lane']).toLowerCase() };
  }
  return _sanadConfig[key];
}
function isIntegration(b) { const c = sanadConfig('integration'); return INTEGRATION_BRANCH.test(b) || (!!c && String(b).toLowerCase() === c.toLowerCase()); }
function isProd(b) { const c = sanadConfig('integration'); return PROD_BRANCH.test(b) && !(c && String(b).toLowerCase() === c.toLowerCase()); }
const INTEGRATION_HINT = 'staging/develop/dev, or the branch this clone names with `git config sanad.integration`';
// Only untracked build output inside the effective directory (or anything in the
// temp folder) is exempt from delete confirmation — judged on the RESOLVED path.
const GENERATED_DIR = /^(?:bin|obj|node_modules|dist|build|out|coverage|TestResults|\.vite|\.cache|\.next|\.turbo)$/i;
const CATASTROPHIC = /^(\/|\/\*|~|~\/|~\/\*|\.|\.\.|\*|\$HOME|\$env:USERPROFILE|[A-Za-z]:\\?|[A-Za-z]:\/?)$/;
// PowerShell accepts any unambiguous parameter prefix: -r … -Recurse, -Recurse:$true.
const PS_RECURSE = /^-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?(?::\$?true)?$/i;

// ---------------------------------------------------------------------------
// git
// ---------------------------------------------------------------------------

function checkGit(g) {
  const a = g.args;
  const has = (re) => a.some((t) => re.test(t));
  const shortHas = (letter) => a.some((t) => new RegExp('^-[a-zA-Z]*' + letter + '[a-zA-Z]*$').test(t));

  switch (g.sub) {
    case 'push': return kept(() => checkPush(a, g.config || {}));

    case 'add': {
      const bad = a.find((t) => /^(\.|\.\/|\*|-A|--all|:\/|:\/\.|--no-ignore-removal)$/.test(t));
      if (bad) deny('`git add ' + bad + '` stages everything — CLAUDE.md Ground rules: stage named files only.');
      else if (has(/^(-u|--update)$/) || shortHas('u')) ask('`git add -u` stages every tracked change; CLAUDE.md wants named files');
      return;
    }
    case 'commit':
      if (has(/^--no-verify$/) || shortHas('n')) ask('`--no-verify` skips the repo hooks (CLAUDE.md: never bypass a failing check unless asked)');
      if (has(/^--all$/) || shortHas('a')) ask('`git commit -a` commits every tracked change; CLAUDE.md wants named files staged');
      if (has(/^--amend$/) && headIsPushed()) ask('`--amend` of a commit that already exists on a remote rewrites pushed history');
      return;
    case 'reset':
      if (has(/^--hard$/)) ask('`git reset --hard` destroys uncommitted work');
      return;
    case 'checkout': {
      if (has(/^(--|\.|-f|--force)$/) || shortHas('f')) { ask('`git checkout` with `--` / `.` / `-f` discards uncommitted changes'); return; }
      // `git checkout <existing file>` (no --) also discards that file's changes.
      const file = a.find((t) => !t.startsWith('-') && fileExists(t));
      if (file) ask('`git checkout ' + file + '` discards the uncommitted changes in that file');
      return;
    }
    case 'switch':
      // 2026-11-12: like `checkout -f`, a forced switch throws away uncommitted changes.
      if (has(/^(--force|--discard-changes)$/) || shortHas('f')) ask('`git switch --force/--discard-changes` discards uncommitted changes');
      return;
    case 'restore': {
      const staged = has(/^(--staged|-S)$/), worktree = has(/^(--worktree|-W)$/);
      if (!(staged && !worktree)) ask('`git restore` discards working-tree changes (only `--staged` alone is safe)');
      return;
    }
    case 'clean':
      if (has(/^--force$/) || has(/^-[a-zA-Z]*[fdxX]/)) ask('`git clean` deletes untracked files');
      return;
    case 'branch':
      // A listing form never deletes; its arguments can hold any text (a -S"..." search).
      if (has(/^(--contains|--no-contains|--merged|--no-merged|--points-at|--list|--show-current)$/) && !has(/^(-d|-D|--delete)$/)) return;
      if (has(/^(-d|-D|--delete)$/) || shortHas('d') || shortHas('D'))
        ask('deleting a branch — CLAUDE.md: branch deletion needs explicit confirmation (-D also loses unmerged commits)');
      return;
    case 'stash':
      if (has(/^(drop|clear)$/)) ask('`git stash drop/clear` deletes stashed work');
      return;
    case 'tag':
      if (a.some((t) => !t.startsWith('-')) && !has(/^(-l|--list|-n\d*)$/)) ask('creating/deleting a tag — CLAUDE.md: never tag a release');
      return;
    case 'merge':
    case 'rebase': {
      const b = currentBranch();
      if (isProd(b) || isIntegration(b))
        ask('`git ' + g.sub + '` while on shared branch `' + b + '` — CLAUDE.md: never merge into a shared/prod branch locally; use a PR');
      return;
    }
    case 'config': {
      // `sanad.integration` / `sanad.lane` / `sanad.attribution` relax Sanad's guards for the clone: the human sets them.
      // 2026-12-11 (owner, PR 1 items 2 and 7): the ask names any sanad.* key, not only the branch and the lane; it stays
      // on while Sanad is off, since such a key or an alias could loosen the push check itself.
      const reads = has(/^(?:--get|--get-all|--get-regexp|--list|-l|--show-origin|--show-scope)$/);
      const key = a.find((t) => /^sanad\./i.test(t));
      if (key && !reads) kept(() => ask('`git config ' + key + '` changes how Sanad\'s guards treat this clone (a Sanad setting such as the integration branch, the lane or AI attribution) — the human sets it, not Claude'));
      // 2026-11-12: a saved alias puts a push/reset/clean behind a new word.
      const alias = a.findIndex((t) => /^alias\./i.test(t));
      if (alias >= 0 && !reads && /\b(?:push|reset|clean)\b/i.test(a.slice(alias + 1).join(' ')))
        kept(() => ask('`git config ' + a[alias] + '` saves an alias that runs push/reset/clean under a new name'));
      return;
    }
    case 'worktree':
      if (has(/^remove$/) && (has(/^(-f|--force)$/))) ask('force-removing a worktree discards its uncommitted changes');
      return;
    case 'filter-branch':
    case 'filter-repo':
    case 'replace':
      ask('`git ' + g.sub + '` rewrites history');
      return;
    case 'update-ref':
      if (has(/^-d$/)) ask('deleting a ref');
      return;
    default: return;
  }
}

function fileExists(t) {
  if (remoteContext) return false;
  try { return fs.statSync(path.resolve(cwd, t)).isFile(); } catch (e) { return false; }
}

// 2026-11-12: a push that runs on another machine (inside `ssh host "…"`) cannot be
// covered by this machine's evidence, review and gate: it always asks. A refspec
// that names a production branch is refused wherever the push runs.
const REMOTE_PUSH = 'this runs a push on another machine; the local checks cannot cover it';
function checkRemoteGit(g) {
  if (g.sub !== 'push') { checkGit(g); return; }
  kept(() => checkRemotePush(g));
}
function checkRemotePush(g) {
  const a = g.args;
  if (a.some((t) => /^(--dry-run|-n)$/.test(t)) && !a.includes('--no-dry-run')) return;
  const words = [];
  for (let i = 0; i < a.length; i++) {
    if (/^(-o|--push-option|--receive-pack|--repo|--exec)$/.test(a[i]) || /^(\d*>>?|&>>?|\d*<)$/.test(a[i])) { i++; continue; }
    if (!a[i].startsWith('-') && !/^(\d*>>?|&>>?|\d*<)\S/.test(a[i])) words.push(a[i]);
  }
  const prod = words.slice(1).map((r) => r.replace(/^\+/, '')).map((r) => (r.includes(':') ? r.slice(r.indexOf(':') + 1) : r).replace(/^refs\/heads\//, ''))
    .find((d) => PROD_BRANCH.test(d));
  if (prod) deny('this push targets `' + prod + '` — CLAUDE.md: push feature branches to the integration branch (' + INTEGRATION_HINT + ') via a PR, never main/master/prod/release/*.');
  ask(REMOTE_PUSH);
}

// 2026-11-18 (guard.json finding 1): the guard judges the HEAD that exists before the command runs. A git part
// that changes HEAD (or the files) earlier in the same command makes a different tree go out than the one that
// was verified, so a push or `gh pr create` after such a part is refused: it must be its own command.
// Round 2 (finding 3): the rule is turned around. A push or `gh pr create` in one command is allowed only
// after parts from a short read-only list; every other earlier part (also a git part behind if/while/!, a
// `gh pr checkout`, `npm version`, `git update-ref`, `git fetch --update-head-ok`) must be its own command first.
const SAFE_GIT_SUBS = /^(?:status|log|diff|fetch|add|rev-parse|show|rev-list|merge-base|range-diff|ls-remote|ls-files|push)$/;
const SAFE_PROGRAMS = /^(?:cd|pushd|popd|echo|printf|pwd|true|:|set-location|write-output|write-host)$/;
const SAFE_GH = /^(?:pr\s+(?:create|view|status|list|checks|diff)|run\s+(?:view|list))$/;
let earlierUnsafe = '';
function partIsReadOnly(rec) {
  if (rec.remote) return false;
  if (rec.git) {
    const g = rec.git;
    if (!SAFE_GIT_SUBS.test(g.sub || '')) return false;
    if (g.sub === 'fetch' && g.args.some((t) => /^--update-head-ok$|^-u$/.test(t))) return false;
    return true;
  }
  if (rec.gh) return SAFE_GH.test(String(rec.gh.command || '') + ' ' + String(rec.gh.sub === 'new' ? 'create' : rec.gh.sub || ''));
  return SAFE_PROGRAMS.test(String(rec.program || '').toLowerCase());
}
function refuseAfterHeadMove(pr = false) {
  if (earlierUnsafe) deny('this command runs `' + earlierUnsafe + '` before it publishes, so the tree that goes out may not be the tree that was verified. Run the push as its own command after the check, the review and the gate: run the push as its own command.' +
    (pr ? ' A pull request takes its text from a file: `--body-file <file>`.' : ''));
}

function checkPush(a, cliConfig) {
  // The last dry-run flag wins in git; a mix of both is ambiguous, so deny it.
  const dryFlags = a.filter((t) => /^(--dry-run|-n|--no-dry-run)$/.test(t));
  if (dryFlags.length && dryFlags.every((t) => t !== '--no-dry-run')) return;
  publishing = true;
  refuseAfterHeadMove();
  if (dryFlags.some((t) => t !== '--no-dry-run') && dryFlags.includes('--no-dry-run')) {
    deny('conflicting dry-run flags (`--dry-run`/`-n` with `--no-dry-run`) make it unclear whether this push publishes. Use one form.');
    return;
  }
  // Push-affecting configuration given on the command line changes where a
  // refspec lands; it cannot be checked against the saved configuration.
  if (Object.keys(cliConfig).some((k) => /^(?:push\.|remote\..*\.push$|branch\..*\.merge$)/.test(k)) || a.some((t) => /^--config-env(?:=|$)/.test(t))) {
    deny('this push overrides push configuration on the command line (`-c push.*` / `remote.<name>.push` / `--config-env`). Push with an explicit `HEAD:refs/heads/<branch>` and no overrides.');
    return;
  }
  let force = false, del = false, wide = false, remote = null;
  const refspecs = [];
  for (let i = 0; i < a.length; i++) {
    const t = a[i];
    if (/^(--force|--force-with-lease(=.*)?|--force-if-includes)$/.test(t) || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(t)) { force = true; continue; }
    if (/^(--delete|-d)$/.test(t)) { del = true; continue; }
    if (/^(--mirror|--all|--tags|--prune|--follow-tags)$/.test(t)) { wide = true; continue; }
    if (/^(-o|--push-option|--receive-pack|--repo|--exec)$/.test(t)) { i++; continue; }
    // Shell redirections are not refspecs: `> out.txt`, `2> err`, `>file`, `2>&1`.
    if (/^(\d*>>?|&>>?|\d*<)$/.test(t)) { i++; continue; }
    if (/^(\d*>>?|&>>?|\d*<)\S/.test(t) || /^\d*>&\d+$/.test(t)) continue;
    if (t.startsWith('-')) continue;
    if (remote === null) remote = t; else refspecs.push(t);
  }

  const deleteMode = del; // --delete applies to all following refs; :ref applies only to itself.
  let publishesCode = refspecs.length === 0 && !deleteMode;
  const dsts = [];
  // A saved remote.<name>.push refspec or push.default=upstream silently remaps
  // a colon-less refspec (`git push origin feat/x` can land on main). Resolve the
  // real destination; when the saved mapping cannot be judged, require src:dst.
  const remoteName = remote || 'origin';
  const mappedPush = git(['config', '--get-all', 'remote.' + remoteName + '.push']);
  const pushDefault = (git(['config', '--get', 'push.default']) || 'simple').toLowerCase();
  const colonless = refspecs.some((r) => !deleteMode && !r.replace(/^\+/, '').includes(':'));
  if (mappedPush && (colonless || refspecs.length === 0) && !deleteMode) {
    deny('`remote.' + remoteName + '.push` is configured, so this push may land on a different branch than it names. Push with an explicit `HEAD:refs/heads/<branch>`.');
  }
  if (pushDefault === 'matching' && refspecs.length === 0 && !deleteMode) {
    deny('`push.default=matching` pushes every matching branch. Push the checked-out branch explicitly: `git push origin HEAD:refs/heads/<branch>`.');
  }
  let tagPush = false;
  for (let r of refspecs) {
    // 2026-11-18: a leading + forces that one refspec, exactly like --force.
    if (r.startsWith('+')) force = true;
    r = r.replace(/^\+/, '');
    // A destination under refs/tags/ (or a colon-less refs/tags/<name>) pushes a tag, like `git tag` + push.
    if (/^refs\/tags\//.test(r.includes(':') ? r.slice(r.indexOf(':') + 1) : r)) tagPush = true;
    if (r === ':') {
      deny('matching-branch pushes cannot be verified as one code change. Push the explicit checked-out feature branch after its review and gate.');
      continue;
    }
    if (r.startsWith(':')) { del = true; continue; }
    const i = r.indexOf(':');
    const src = i >= 0 ? r.slice(0, i) : r;
    // Round 2 (finding 8): a tag named as the source goes to refs/tags/ by git's own rule, so it asks too.
    if (src && src !== 'HEAD' && /^refs\/tags\//.test(git(['rev-parse', '--symbolic-full-name', src]))) tagPush = true;
    if (!deleteMode) publishesCode = true;
    if (!deleteMode && src !== 'HEAD') {
      const sourceCommit = git(['rev-parse', '--verify', src + '^{commit}']);
      const headCommit = git(['rev-parse', '--verify', 'HEAD^{commit}']);
      if (!sourceCommit || !headCommit || sourceCommit !== headCommit) {
        deny('push source `' + src + '` is not the verified checked-out HEAD (or cannot be resolved). Check out the intended source branch, review and gate it, then push.');
      }
    }
    let d = i >= 0 ? r.slice(i + 1) : r;
    d = d.replace(/^refs\/heads\//, '');
    if (d === 'HEAD') d = currentBranch();
    // push.default=upstream/tracking sends a colon-less branch to its upstream.
    if (i < 0 && src !== 'HEAD' && /^(?:upstream|tracking)$/.test(pushDefault)) {
      const upstream = git(['config', '--get', 'branch.' + src + '.merge']).replace(/^refs\/heads\//, '');
      if (upstream) d = upstream;
    }
    if (d) dsts.push(d);
  }
  if (refspecs.length === 0) {
    const up = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    const d = up ? up.replace(/^[^/]+\//, '') : currentBranch();
    if (d && d !== 'HEAD') dsts.push(d);
  }

  // 1.6.5: a branch name held in a variable or a substitution could be a protected one.
  if (dsts.some((d) => /[$`]/.test(d))) deny('the branch this push goes to is a variable or a substitution, so it cannot be checked. Push with the branch name written out: `HEAD:refs/heads/<branch>`.');
  const prod = dsts.find((d) => isProd(d));
  if (prod) deny('this push targets `' + prod + '` — CLAUDE.md: push feature branches to the integration branch (' + INTEGRATION_HINT + ') via a PR, never main/master/prod/release/*.');

  // Deleting a remote ref publishes no code; retain its separate approval below.
  if (publishesCode) {
    try { gateCheck(); }
    catch (e) { deny('push verification could not be completed. Resolve the missing or unreadable evidence before publishing.'); }
  }

  const integ = dsts.find((d) => isIntegration(d));
  if (integ) ask('direct push to the integration branch `' + integ + '` bypasses the PR flow');
  if (force) ask('force-push rewrites pushed history (never on a shared branch)');
  if (tagPush) ask('pushing a tag (a refs/tags/ destination) — CLAUDE.md: never tag a release');
  if (del) ask('deleting a remote branch');
  if (wide) ask('`--all` / `--mirror` / `--tags` pushes more than this branch');
}

// 2026-12-11 (owner, PR 1 item 6): a refusal for something missing is one line, "Missing: <what>. Run: <one command>",
// with the command that fixes it, written with this plugin's own folder.
const PLUGIN = path.resolve(__dirname, '..').replace(/\\/g, '/');
// 2026-12-15 (owner, 1.5.0 item 35): "when the guard refuses, its message names the exact check that is missing, failed
// or still running, and the one command that produces it. Sanad runs that command by itself before it tries the push
// again, and never reads or works around the guard's code. What the guard accepts and refuses does not change at all:
// only the text of the refusal." Every refusal below is given exactly where and when it was before; only its words grow:
//   Missing: <what, as before>. Check: <the exact check> — <missing | failed | still running | stopped | …>. Run: <command>. <RUN_IT>
// A command is written with this plugin's own folder and, when this work tree has a Sanad task (the pointer that
// sanad.mjs and notes-dir.mjs keep in the state folder), with the task's real repository and notes folder; each path is
// one shell word for Git Bash (steps.mjs q). Without a task the placeholders stay as they were. Reading the task only
// fills words: it makes no git call and any error leaves the placeholders, so no answer can change.
const GATE_SCRIPTS = PLUGIN + '/skills/gate/scripts';
function shellWord(s) { const v = String(s); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v) ? v : "'" + v.replace(/'/g, "'\\''") + "'"; }
const gateTool = (name) => 'node ' + shellWord(GATE_SCRIPTS + '/' + name);
const RUN_CHECK = gateTool('evidence.mjs') + ' --spec <gate-check.json>';
const RUN_REVIEWER = gateTool('review-brief.mjs') + ' --pin --notes <notes dir>';
const RUN_RANGE_DIFF = 'git range-diff <old-base>..<old-head> <new-base>..<new-head>';
const RUN_IT = 'Run that command yourself now (by itself, as its own command), then push again; never read or work around this guard\'s code.';
const RUN_ALL = 'Settle all of them before the next push: the checks first, then the reviewer, then `REVIEW: PASS`, and `GATE: PASS` last. Run each command above that stands after "Run:" yourself now (by itself, as its own command); never read or work around this guard\'s code.';
let taskKnown;
function taskOf() {
  if (taskKnown !== undefined) return taskKnown;
  taskKnown = { repo: '', notes: '', reviews: [] };
  try {
    let dir = path.resolve(gitCwd || cwd);
    for (let i = 0; i < 64 && dir && !fs.existsSync(path.join(dir, '.git')); i++) { const up = path.dirname(dir); dir = up === dir ? '' : up; }
    if (!dir) return taskKnown;
    taskKnown.repo = dir.replace(/\\/g, '/');
    const realOf = (d) => { let r = d; try { r = fs.realpathSync.native(d); } catch (e) { r = d; } return path.resolve(r).replace(/\\/g, '/'); };
    const real = realOf(dir), key = real.toLowerCase();
    const state = (process.env && process.env.SANAD_STATE_DIR) || path.join(require('os').homedir(), '.claude', 'state');
    const pointer = (text) => JSON.parse(fs.readFileSync(path.join(state, 'sanad-task', require('crypto').createHash('sha1').update(text).digest('hex').slice(0, 16) + '.json'), 'utf8'));
    // 2026-12-22 (review of 1.6.5: two folders that differ only in letter case shared one pointer): off Windows the
    // pointer's name keeps the case (notes-dir.mjs pointerPath); an older one counts only when its `repo` is this tree.
    let ptr = null;
    if (process.platform !== 'win32') { try { ptr = pointer(real + '/'); } catch (e) { ptr = null; } }
    if (!ptr) {
      ptr = pointer(key);
      if (process.platform !== 'win32' && ptr && typeof ptr.repo === 'string' && ptr.repo && !(realOf(ptr.repo) + '/').startsWith(real + '/')) ptr = null;
    }
    if (ptr && ptr.top === key && typeof ptr.notes === 'string' && ptr.notes && fs.statSync(ptr.notes).isDirectory()) {
      taskKnown.notes = ptr.notes.replace(/\\/g, '/');
      // 2026-12-16 (Codex review PR 113, family 20, A13): the reviewer reports as they are really named in the notes folder
      // (review-brief.mjs writes codex-review.md, claude-fresh.md, second-review.md, codex-fresh/-risk/-whole.md, the
      // -bigfix-<r> and -recheck-<r> reports; notes.mjs reads recheck-review.md; the main session saves review-<name>.md:
      // loop-rare-cases.md), by name as the folder lists them.
      const REPORT = /^(?:review-.+|(?:codex|claude)-.+|second-(?:review|bigfix-\d+)|recheck-review)\.md$/i;
      taskKnown.reviews = fs.readdirSync(ptr.notes).filter((n) => REPORT.test(n)).sort().map((n) => taskKnown.notes + '/' + n);
    }
  } catch (e) { /* the placeholders stay */ }
  return taskKnown;
}
const notesWord = () => (taskOf().notes ? shellWord(taskOf().notes) : '<notes dir>');
const repoWord = () => shellWord(taskOf().repo || String(gitCwd || cwd).replace(/\\/g, '/'));
// The round runs the task's due checks itself, in order, through the evidence helper (sanad.mjs round): with a task it is
// the one command that produces a missing check or reviewer run; without one, the helper's own form as before.
const roundCmd = () => gateTool('sanad.mjs') + ' round --repo ' + repoWord() + ' --notes ' + notesWord();
const checkCmd = () => (taskOf().notes ? roundCmd() : RUN_CHECK);
const gateCmd = () => gateTool('notes.mjs') + ' verdict --gate --notes ' + notesWord();
const reviewCmd = () => gateTool('notes.mjs') + ' verdict --review --notes ' + notesWord();
const reviewerCmd = () => (taskOf().notes ? roundCmd() : RUN_REVIEWER);
const VERDICT_LINE = 'then send the line it prints alone, in a message with no tool call';
// One check refusal: the old "Missing: <what>" first, then the check, its state and the one command; also kept for the
// push check's dry run (kind: a short id the push check reads).
// 2026-12-16 (Codex review PR 113, family 20; text only, every refusal stays where and when it was): `Run:` and RUN_IT are
// given only for a Sanad tool command this file wrote with every word filled from what it knows (the task's round, notes
// and reviewer report files, the repository). A command with a placeholder left (`<notes dir>`, `<gate-check.json>`, a
// range-diff's refs) is shown as a form to fill in, never as one to run. A check the session ran itself (its command as the
// scanner stored it: quotes and `&&`/`||` lost) is named as the check only (command null): its own words, as first written,
// are the ones to run again. Any other command (a `git push -u` for a PR's upstream) is shown, never with RUN_IT: it is no
// Sanad tool, and a push keeps its own approval. pushChecks keep the same entry; `run` says whether its command is one
// to run as it stands.
const PLACEHOLDER = /<[^<>\s][^<>]*>/;
const sanadTool = (command) => command.startsWith('node ') && command.slice(5).replace(/^'/, '').startsWith(GATE_SCRIPTS + '/');
const runnable = (command) => !!command && sanadTool(command) && !PLACEHOLDER.test(command);
function runPart(command, after) {
  const tail = after ? ' (' + after + ')' : '';
  if (!command) return after ? ' Next: ' + after + '.' : '';
  if (PLACEHOLDER.test(command)) return ' Command form (fill in each <…> first; this guard cannot fill it): ' + command + tail + '.';
  if (!runnable(command)) return ' Command: ' + command + tail + '.';
  return ' Run: ' + command + tail + '. ' + RUN_IT;
}
function missingCheck(kind, what, check, state, command, after) {
  const text = 'Missing: ' + what + '. Check: ' + check + ' — ' + state + '.' + runPart(command, after);
  // The same thing named by a second rule; and a reviewer run beside a missing range-diff, which stands in its place.
  const LINES = /^(?:gate|review|reviewer|pr-base)$/;
  if (LINES.test(kind) && !allDenied.includes(text) &&
    pushChecks.some((c) => (LINES.test(c.kind) && c.command === command) || (kind === 'reviewer' && c.kind === 'range-diff'))) saidTwice.add(text);
  pushChecks.push({ kind, check, state, command: command || '', after: after || '', run: runnable(command) });
  deny(text);
}
// A check named in the session log, as one short piece of text.
const named = (c, max = 200) => '`' + String(c || '').replace(/\s+/g, ' ').trim().slice(0, max) + '`';
// Every check of one state, the newest first and each once, so a second one is not found only at the next push (1.6.8
// item 4). `list`: the scanner's own ({ seq, command }); `newest`: the one command the message named before.
const namedAll = (list, newest) => {
  const rows = (Array.isArray(list) ? list : []).filter((c) => c && c.command).sort((a, b) => b.seq - a.seq).map((c) => String(c.command));
  const all = [...new Set([newest, ...rows].filter(Boolean))].map((c) => named(c, 1000));
  return (all.length > 1 ? 'each of the ' + all.length + ' checks ' : 'the check ') + all.join('; ');
};

// Outgoing code requires current verification and passing review/gate verdicts.
// opts.draft (2026-12-11, owner, PR 1 item 6): a DRAFT `gh pr create` accepts a passing receipt of this exact tree
// recorded in any folder of this repository, also in another work tree of it; the rule "each top-level folder with
// changed code needs a check that ran there" is skipped for it. `git push` keeps every rule.
function gateCheck(base, opts = {}) {
  const draft = !!opts.draft;
  if (!scan) { deny('verification scanner is unavailable; restore it before publishing.'); return; }
  publishBase = base || null;
  cachedBase = undefined; cachedPaths = undefined;
  const files = pushCodePaths();
  const tp = input.transcript_path;
  if (files.length === 0) {                            // prose-only publish: nothing to verify
    // Open reviewer notes hold a prose push too (a note can be about the PR text). A transcript that
    // cannot be read keeps today's answer for prose (2026-11-12).
    let notes = null;
    try { notes = tp && fs.existsSync(tp) ? scan.scanTranscript(tp) : null; } catch (e) { notes = null; }
    openNotesCheck(notes);
    return;
  }
  if (!tp || !fs.existsSync(tp)) {
    // 2026-12-15 (owner, 1.5.0 item 35): the check and its state are named (words only).
    missingCheck('no-log', 'session verification evidence for the outgoing code (this session has no log to read)', 'a passing evidence.mjs check of the outgoing tree, in this session\'s log', 'missing (the guard was given no session log)', checkCmd());
    return;
  }
  let r;
  // 2026-12-15 (owner, 1.5.0 item 35): the check and the command are named (words only).
  const unreadable = (how) => {
    pushChecks.push({ kind: 'log', check: 'this session\'s log ' + named(tp), state: 'could not be ' + how, command: checkCmd(), after: 'then run this push again', run: runnable(checkCmd()) });
    return 'verification transcript could not be ' + how + '. Re-run review and /gate before pushing. Check: this session\'s log ' + named(tp) + ' — could not be ' + how + '.' + runPart(checkCmd(), 'then this push again, as its own command');
  };
  try { r = scan.scanTranscript(tp); } catch (e) { deny(unreadable('read')); return; }
  if (!r) { deny(unreadable('scanned')); return; }
  openNotesCheck(r);
  const checked = r.completedCheck;
  const root = gitRaw(['rev-parse', '--show-toplevel']).trim().replace(/\\/g, '/').toLowerCase();
  const tree = gitRaw(['rev-parse', 'HEAD^{tree}']).trim();
  // 2026-11-12: with the scanner's list of every passing receipt, ANY receipt of this
  // repository and this exact tree proves it (evidence on PR B no longer hides PR A's
  // own receipt), and each top-level folder with changed code needs a receipt that ran
  // there or at the root (a lint in one folder does not prove another folder's code).
  const slash = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  // A draft PR also takes a receipt of this exact tree from another work tree of this repository (item 6). The
  // repository is asked only for such a receipt, so a push makes no extra git call.
  const thisRepository = (c) => slash(c.toplevel) === root || (draft && !!c.toplevel && sameRepository(c.toplevel));
  const receipts = Array.isArray(r.passingReceipts)
    ? r.passingReceipts.filter((c) => c && c.treeBefore === tree && c.treeAfter === tree && thisRepository(c))
    : null;
  const treeMatches = receipts ? receipts.length > 0 : !!checked && String(checked.source?.toplevel || '').replace(/\\/g, '/').toLowerCase() === root &&
    checked.source?.treeBefore === tree && checked.source?.treeAfter === tree;
  // Same-tree memo: a git switch/pull/merge that left HEAD identical to the tree the
  // last passing evidence check verified needs no rerun; only earlier real edits count.
  let status = null;
  try { status = gitRaw(['status', '--porcelain']); } catch (e) { status = null; }
  // Remote-ref memo (as in stop-gate.js): a move to a fetched remote ref after every other
  // change, in folders left clean, only shows upstream code; earlier changes still count.
  const moves = Array.isArray(r.remoteCheckouts) ? r.remoteCheckouts : [];
  const remoteOnly = r.lastEditPath === '<git-remote>' && moves.length > 0 && [...new Set(moves.map((m) => m.repo))].every((dir) => {
    const left = timeLeft();
    if (left <= 0) return false;
    try { return !!dir && execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.min(8000, left), windowsHide: true }) === ''; } catch (e) { return false; }
  });
  const treeVerified = !remoteOnly && treeMatches && r.lastEditPath === '<git>' && status === '';
  let lastEdit = remoteOnly ? r.lastNonRemoteEdit : treeVerified ? r.lastNonGitEdit : r.lastEdit;
  let lateVerifyOk = false;
  // 2026-11-18 (guard.json finding 3): the review, the gate and the reviewer run must belong to the tree that
  // goes out. When this exact tree has its own passing receipt, they are ordered against THAT receipt, not
  // against the session's last edit (which may be work on another branch):
  //  - anchor = the newest receipt of this tree before the reviewer run (before the gate in the workflow lane);
  //  - a passing receipt of this repository for another tree between the anchor and the gate means the
  //    verdicts were given for that other tree: refuse;
  //  - otherwise, with a clean work tree, edits made after the anchor were made elsewhere (the receipt
  //    proves this tree), so they no longer hold back a verdict that follows the anchor.
  // A flow without such an anchor (a reused review, a reviewer run before the check) is judged as before.
  if (receipts && receipts.length && status === '' && !remoteOnly && Array.isArray(r.passingReceipts)) {
    const workflowLane = sanadConfig('lane') === 'workflow';
    const mark = workflowLane ? r.lastGate : r.lastReviewerRun;
    const own = receipts.map((c) => c.seq).filter((s) => typeof s === 'number' && s < mark);
    if (own.length) {
      const anchor = Math.max(...own);
      // 2026-11-18 (round 2, findings 1 and 2): "another tree" also covers a work tree of the same repository
      // (same git common dir, another folder), and a branch switch between the anchor and the gate means the
      // verdicts may belong to the other branch. An edit between the anchor and the gate is never forgiven.
      const inWindow = (s) => typeof s === 'number' && s > anchor && s < r.lastGate;
      const otherTree = (c) => c && !(c.treeBefore === tree && c.treeAfter === tree);
      const foreign = r.passingReceipts.some((c) => otherTree(c) && inWindow(c.seq) && (slash(c.toplevel) === root || sameRepository(c.toplevel)));
      const switched = switchedBetweenCheckAndGate(tp, tree, root);
      const editedInWindow = (Array.isArray(r.reviewChangeSeqs) && r.reviewChangeSeqs.some((c) => c && c.path && inWindow(c.seq))) || (Array.isArray(r.reviewEditSeqs) && r.reviewEditSeqs.some(inWindow));
      // 2026-12-15 (owner, 1.5.0 item 35): the check and the command are named (words only); the conditions are unchanged.
      const again = (why) => { pushChecks.push({ kind: 'other-tree', check: 'the evidence check, the reviewer run and the gate of tree ' + tree.slice(0, 10), state: why, command: checkCmd(), after: '', run: runnable(checkCmd()) }); return ' Check: the evidence check, the reviewer run and the gate of the outgoing tree ' + tree.slice(0, 10) + ' — ' + why + '.' + runPart(checkCmd(), 'then the reviewer, `REVIEW: PASS` and `GATE: PASS` again on this tree'); };
      if (foreign) deny('the review and the gate were given for a different tree: a check of another tree of this repository (this folder or another work tree of it) ran after the check of the outgoing tree and before the gate. Run the check, the reviewer and the gate on the tree that goes out (this branch), then push.' + again('given after a check of another tree'));
      else if (switched) deny('the review and the gate may belong to another branch: a `git switch` or `git checkout` ran after the check of the outgoing tree and before the gate. Check the tree that goes out again, run the reviewer and the gate on it, then push.' + again('given after a branch switch'));
      else if (!editedInWindow && lastEdit >= anchor) {
        lastEdit = anchor - 0.001;
        // A check of another tree that came AFTER the gate is work elsewhere; it does not make this tree's gate stale (finding 6).
        if (r.passingReceipts.some((c) => otherTree(c) && typeof c.seq === 'number' && c.seq > r.lastGate)) lateVerifyOk = true;
      }
    }
  }
  // Item D, after the anchor rule above (Codex review round 1 of PR 2, note 15): that rule sees main's last edit, and an
  // edit made in another work tree only lowers it further, never raises it.
  if (treeMatches) lastEdit = Math.min(lastEdit, countedEdit(r, root, slash, lastEdit));
  // 2026-12-15 (owner, 1.5.0 item 35): `file` is computed here, before its first use in a message (it was computed just below; same value).
  const file = /^<git(?:-remote)?>$/.test(r.lastEditPath) ? ' (last change: a git merge/reset/switch/stash)' : r.lastEditPath && r.lastEditPath !== '<generated>' ? ' (last edit: ' + path.basename(r.lastEditPath) + ')' : '';
  const treeCheck = 'a passing evidence.mjs check of tree ' + tree.slice(0, 10) + ' in this repository';
  if (!treeMatches || r.lastBoundCheck <= lastEdit) {
    missingCheck('evidence', 'a completed evidence.mjs check of this repository and the exact outgoing tree, after the last change (bare output or a written PASS does not count; commit or ignore unrelated untracked files first)',
      treeCheck, treeMatches ? 'older than the last change' + file : 'missing (no passing receipt of this tree in the session log)', checkCmd());
  } else if (receipts && !draft) {
    for (const folder of uncheckedFolders(files, receipts, root, slash)) missingCheck('folder', 'a passing check in ' + folder + '/ for this code (a check from another folder does not prove it)', 'a passing evidence.mjs check of tree ' + tree.slice(0, 10) + ' that ran in ' + folder + '/ or at the repository root', 'missing', checkCmd(), 'it must leave a passing check that ran in ' + folder + '/ or at the repository root');   // family 20, A14: the task's round when the task is known
  }
  // A check stopped with TaskStop is neither a pass nor running: it is cleared by a later pass of
  // the same command (in the scanner) or a passing evidence receipt of this exact tree after it.
  const stopped = (r.lastCancelledVerify ?? -1) !== -1 && !(treeMatches && r.lastBoundCheck > r.lastCancelledVerify);
  // 2026-12-16 (Codex review PR 113, family 1; owner, item 36 "the plain certain cases only"): the scanner leaves out of
  // lastFailedVerify a plain check's failure that a later passing receipt of the same folder and exact arguments answered
  // (answeredFailures, with the trees those receipts ran on). It is answered only on the tree that goes out: on any other
  // tree it counts again here, exactly as main counted it.
  const elsewhere = Array.isArray(r.answeredFailures) ? r.answeredFailures.filter((a) => !(a && Array.isArray(a.trees) && a.trees.includes(tree))) : [];
  const seqOf = (a) => (a && Number.isFinite(a.seq) ? a.seq : 0);
  const lastFailed = Math.max(r.lastFailedVerify, ...elsewhere.map(seqOf));
  const failedElsewhere = elsewhere.find((a) => seqOf(a) === lastFailed && lastFailed > r.lastFailedVerify);
  // 2026-12-15 (owner, 1.5.0 item 35): one refusal of this condition became up to four, one per state the session log shows, each with its check
  // and command, in this order: failed, stopped, still running, missing. The condition is the same, so the answer is too.
  // The command of a failed or a still-running check is the scanner's when it gives one (lastFailedVerifyCommand,
  // lastPendingVerifyCommand), else the stop gate's (the same seq), else the task's round / the evidence helper.
  // 2026-12-16 (Codex review PR 113, family 20, A15): a check the session ran itself is named, never given as the command to
  // run: the scanner stores it without its quotes and `&&`/`||`, so those words can be another command.
  if (r.lastVerify <= lastEdit || lastFailed !== -1 || r.lastPendingVerify !== -1 || stopped) {
    const what = 'a finished, passing check after the last change' + file;
    const recover = 'a malformed check or lost result that cannot be retried takes the recovery procedure in skills/gate/reference/command-evidence.md, never a rerun of destructive setup';
    const own = 'written exactly as you first ran it (not as quoted here)';
    let shown = 0;
    if (lastFailed !== -1) {
      const newest = (failedElsewhere && failedElsewhere.command) || r.lastFailedVerifyCommand || (r.lastFailedVerifyStop === r.lastFailedVerify ? r.lastFailedVerifyStopCommand : '') || '';
      const failed = newest || (Array.isArray(r.failedVerifies) && r.failedVerifies.some((c) => c && c.command));
      missingCheck('failed', what, failed ? namedAll(r.failedVerifies, newest) + (failedElsewhere ? ' (its later pass ran on another tree)' : '') : 'a check in the session log (its command is not on record)', 'failed',
        failed ? null : checkCmd(),
        (failed ? 'fix the cause, then run that check again yourself on the final code, ' + own + '; it must pass. If the guard still names this failure after it passed, send `CHECK RETIRED: {"failed":"<that command>","replacement":"<that command>","reason":"<the fix>"}` alone, then run it once more; ' : '') + recover);
      shown++;
    }
    if (stopped) {
      const cancelled = String(r.lastCancelledVerifyCommand || '').replace(/\s+/g, ' ').trim();
      // The ones a passing check of this tree has not cleared, as `stopped` above says it of the newest.
      const all = (Array.isArray(r.cancelledVerifies) ? r.cancelledVerifies : []).filter((c) => c && !(treeMatches && r.lastBoundCheck > c.seq));
      missingCheck('stopped', what, cancelled ? namedAll(all, r.lastCancelledVerifyCommand) : 'the check ' + named(r.lastCancelledVerifyCommand), 'stopped before it finished',
        cancelled ? null : checkCmd(), (cancelled ? 'run that check again yourself, ' + own + ', ' : '') + 'in the foreground (in the background while another part of the task is ready), to the end; it must pass; ' + recover);
      shown++;
    }
    if (r.lastPendingVerify !== -1) {
      const newest = r.lastPendingVerifyCommand || (r.lastPendingVerifyStop === r.lastPendingVerify ? r.lastPendingVerifyStopCommand : '') || '';
      const pending = newest || (Array.isArray(r.pendingVerifies) && r.pendingVerifies.some((c) => c && c.command));
      missingCheck('running', what, pending ? namedAll(r.pendingVerifies, newest) : 'a check in the session log (its command is not on record)', 'still running, or its result was never read',
        pending ? null : checkCmd(), 'read the running job\'s output first (TaskOutput); if it is gone, run ' + (pending ? 'that check again yourself, ' + own + ',' : 'it again') + ' in the foreground (in the background while another part of the task is ready); ' + recover);
      shown++;
    }
    if (r.lastVerify <= lastEdit || !shown) {
      missingCheck('verify', what, 'a build or test run after the last change' + file, 'missing', checkCmd(), recover);
    }
  }
  if (r.lastGate <= Math.max(lastEdit, lateVerifyOk ? -1 : r.lastVerifyResult) || r.lastGateVerdict !== 'PASS') {
    // 2026-12-15 (owner, 1.5.0 item 35): the gate line's state is named (words only).
    const state = r.lastGate === -1 ? 'missing' : r.lastGateVerdict !== 'PASS' ? 'failed (the last gate line says ' + (r.lastGateVerdict || 'no verdict') + ')' : 'older than the last change or the last check';
    missingCheck('gate', '`GATE: PASS` after the last change and the passing check' + file, 'the gate line `GATE: PASS`', state, gateCmd(), VERDICT_LINE);
  }
  // Workflow lane (`git config sanad.lane workflow`, set by the human): Sanad's own
  // hooks/skills skip the independent reviewer per CLAUDE.md; evidence and gate stay.
  if (sanadConfig('lane') !== 'workflow') {
    if (r.lastReview <= lastEdit || r.lastReviewVerdict !== 'PASS' || r.lastGate <= r.lastReview) {
      // 2026-12-15 (owner, 1.5.0 item 35): the review line's state is named; a review line written after the gate needs the gate again (words only).
      const late = r.lastReview > lastEdit && r.lastReviewVerdict === 'PASS' && r.lastGate <= r.lastReview;
      const state = r.lastReview === -1 ? 'missing' : r.lastReviewVerdict !== 'PASS' ? 'failed (the last review line says ' + (r.lastReviewVerdict || 'no verdict') + ')' : late ? (r.lastGate === -1 ? 'written, but no `GATE: PASS` follows it' : 'written after the last `GATE: PASS`, so the gate line must come again after it') : 'older than the last change' + file;
      missingCheck(late ? 'gate' : 'review', '`REVIEW: PASS` after the last change and before the passing gate' + file, 'the review line `REVIEW: PASS`', state, late ? gateCmd() : reviewCmd(), VERDICT_LINE);
    }
    // The verdict must rest on a real reviewer run: an agent whose prompt starts
    // "You are the independent reviewer", launched (or continued) after the last
    // change and completed before the verdict. A reused review (promotion) instead
    // needs a `git range-diff` equivalence check after the last change.
    // 2026-11-17 (audit F1/F3): the newest readable range-diff decides, and its new side must be exactly the commits being pushed.
    let reused = /\breused\b/i.test(r.lastReviewText || '') && (r.lastRangeDiffProof ?? -1) > lastEdit && (r.lastRangeDiffProof ?? -1) > (r.lastRangeDiffChanged ?? -1) && rangeDiffCoversPush(r.lastRangeDiffNew);
    // 2026-11-18 (audit finding 2): equal patches prove sameness, never that a review happened. Every old-side
    // commit of the range-diff must be in a review record (lib/review-store.cjs) of this repository.
    let unrecorded = '';
    if (reused) {
      const found = reviewStore ? reviewStore.reviewed(tp, gitCwd, r.lastRangeDiffOld) : { ok: false, last: '' };
      if (!found.ok) { reused = false; unrecorded = found.last || 'the old commits'; }
    }
    if (!reused && /reused/i.test(r.lastReviewText || '') && r.lastReviewerRun <= lastEdit) {
      // 2026-12-15 (owner, 1.5.0 item 35): the check and the command are named (words only); the conditions are unchanged.
      const fresh = (why) => { pushChecks.push({ kind: 'reviewer', check: 'a completed independent reviewer run of the commits being pushed', state: why, command: reviewerCmd(), after: '', run: runnable(reviewerCmd()) }); return ' Check: a completed independent reviewer run of the commits being pushed — ' + why + '.' + runPart(reviewerCmd(), 'then `REVIEW: PASS` without "reused"'); };
      if (unrecorded) deny('no completed review is on record for ' + unrecorded + ' (the old side of the range-diff)' + file + ': equal patches show the code is the same, not that anyone reviewed it. Run the independent reviewer on these commits and write `REVIEW: PASS` without "reused".' + fresh('missing (no review record holds the old commits)'));
      else if ((r.lastRangeDiff ?? -1) > lastEdit && (r.lastRangeDiffChanged ?? -1) > lastEdit) deny('the range-diff shows a changed or new commit: this is a new patch and needs its own review' + file + '.' + fresh('missing (the range-diff shows a changed or new commit)'));
      else if ((r.lastRangeDiff ?? -1) > lastEdit) missingCheck('range-diff', 'a range-diff whose output proves an equal series of the commits being pushed' + file + ' (a "reused" review needs a range-diff that shows equal patches)', 'a `git range-diff` of the reviewed commits against the commits being pushed', 'its output proves no equal series', RUN_RANGE_DIFF + ', by itself so its output can be read');
      else missingCheck('range-diff', 'a range-diff after the last change' + file + ' (a "reused" review needs a range-diff that shows equal patches)', 'a `git range-diff` of the reviewed commits against the commits being pushed', 'missing', RUN_RANGE_DIFF + ', by itself so its output can be read');
    }
    if (!reused && (r.lastReviewerRun <= lastEdit || r.lastReviewerResult === -1 || r.lastReview <= r.lastReviewerResult)) {
      // 2026-12-15 (owner, 1.5.0 item 35): the reviewer run's state is named (words only).
      const running = (r.lastRunningReviewer ?? -1) > lastEdit || (r.lastReviewerRun > lastEdit && r.lastReviewerResult === -1);
      const state = running ? 'still running (its report has not come back)' : r.lastReviewerRun <= lastEdit ? (r.lastReviewerRun === -1 ? 'missing' : 'older than the last change' + file) : 'its report came after the last `REVIEW:` line';
      missingCheck('reviewer', 'a completed independent reviewer run after the last change' + file + ', for `REVIEW: PASS`', 'a completed independent reviewer run after the last change', state,
        running || !(r.lastReviewerRun <= lastEdit) ? reviewCmd() : reviewerCmd(), running ? 'once the running reviewer has reported; ' + VERDICT_LINE : r.lastReviewerRun <= lastEdit ? 'then launch the reviewers it names and wait for their reports' : VERDICT_LINE);
    }
    // A normal verdict accepted here is written down when the push goes through (see writeAcceptedReview).
    // lastEdit: the change the guard really judged by (a verified tree relaxes it), so a squash is a normal review here too.
    if (reviewStore && reviewStore.accepted(r, null, lastEdit)) acceptedReview = { transcript: tp, cwd: gitCwd, base: pushBase(), dir: reviewStore.reviewedDir(r, gitCwd) };
  }
  const relational = relationalCodeChanged();
  if (relational && (r.lastProviderRun <= lastEdit || r.lastFailedProvider !== -1 || r.lastPendingProvider !== -1 || r.lastGate <= r.lastProviderResult)) {
    deny('code adds ExecuteUpdate/ExecuteDelete, raw SQL or a migration and has no completed real-provider run after the last edit' + file + '. ' +
         'Exercise the affected flow against MySQL (docker exec … mysql, a live API request, or the smoke script), quote it in the gate, then re-review and re-gate. Unrepeatable malformed checks require the documented recovery procedure in skills/gate/reference/command-evidence.md.');
  }
}

// Rule 5 (2026-11-12): every reviewer note is fixed, or the user decides it; the author never decides
// alone. Three notes were once dropped without being shown to the user, so a push waits while any
// reviewer note in this session has no outcome (`NOTE n: fixed — …` / `NOTE n: user — "…"`). With no
// reviewer report in the session there are no notes, and nothing changes.
// An error here keeps the push guard's other answers as they were.
function openNotesCheck(r) {
  let list = '';
  try {
    const open = r && Array.isArray(r.openReviewNotes) ? r.openReviewNotes : [];
    if (open.length && typeof scan.openNotesMessage === 'function') list = scan.openNotesMessage(open);
  } catch (e) { list = ''; }
  // 2026-12-15 (owner, 1.5.0 item 35): the first line also names the check, the notes and the one command (words only; the list stays as it was).
  // A note the note check already refuted only needs its answer line (notes.mjs answer prints it); any other open note
  // needs the independent note check first (note-check.mjs, with the task's saved reviewer reports), unless it is fixed
  // in code with a passing test, or the owner decides it.
  if (list) {
    let line = '';
    try {
      const open = r.openReviewNotes;
      const refuted = new Set((Array.isArray(r.reviewRefutable) ? r.reviewRefutable : []).map((x) => x && x.n));
      const ids = (xs) => xs.map((n) => 'N' + n.n).join(', ');
      const done = open.filter((n) => refuted.has(n.n)), left = open.filter((n) => !refuted.has(n.n));
      const t = taskOf();
      const answer = gateTool('notes.mjs') + ' answer --refuted ' + done.map((n) => 'N' + n.n).join(',') + ' --repo ' + repoWord();
      const check = t.notes ? gateTool('note-check.mjs') + ' --brief --notes ' + notesWord() + ' --reports ' + (t.reviews.length ? shellWord(t.reviews.join(',')) : '<the saved reviewer reports, comma-separated>') + ' --repo ' + repoWord()
        : gateTool('notes.mjs') + ' list --open --repo ' + repoWord();
      if (left.length) pushChecks.push({ kind: 'notes', check: 'an outcome for reviewer note' + (left.length > 1 ? 's ' : ' ') + ids(left), state: 'open', command: check, after: t.notes ? 'launch its LAUNCH line; a note it refutes is answered with its `NOTE <n>: refuted — …` line, a real one is fixed with a test, a Question waits for the owner' : '', run: runnable(check) });
      if (done.length) pushChecks.push({ kind: 'notes-answer', check: 'the answer line of refuted note' + (done.length > 1 ? 's ' : ' ') + ids(done), state: 'refuted by the note check, not answered yet', command: answer, after: 'then send the lines it prints alone, in a message with no tool call', run: runnable(answer) });
      line = ' Check: an outcome for reviewer note' + (open.length > 1 ? 's ' : ' ') + ids(open) + ' — open.' + (left.length && done.length
        // Both kinds are open: each has its own command (only the first kind's was given; 1.6.8 item 4).
        ? runPart(check, 'for ' + ids(left)).split(' ' + RUN_IT).join('') + runPart(answer, 'for ' + ids(done)) : runPart(left.length ? check : answer, ''));
    } catch (e) { line = ''; }
    deny('a reviewer note has no outcome yet, so this cannot be published.' + line + '\n' + list);
  }
}

// The top-level folders that hold changed code but no matching receipt whose
// folder is inside it or is the repository root. Code at the root itself is covered
// by any matching receipt. (1.6.8 item 4: all of them; only the first was named.)
function uncheckedFolders(files, receipts, root, slash) {
  const folders = [...new Set(files.filter((f) => f.includes('/')).map((f) => f.split('/')[0]))];
  const dirs = receipts.map((c) => slash(c.cwd));
  return folders.filter((f) => {
    const top = root + '/' + f.toLowerCase();
    return !dirs.some((d) => d === root || d === top || d.startsWith(top + '/'));
  });
}

// 2026-11-18 (round 2, finding 2): is another work tree of the same repository (same git common dir)?
const commonDirs = new Map();
function commonDirOf(dir) {
  const key = String(dir || '');
  if (commonDirs.has(key)) return commonDirs.get(key);
  let out = '';
  const left = timeLeft();
  if (key && left > 0) {
    try { out = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: key, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.min(5000, left), windowsHide: true }).trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(); } catch (e) { out = ''; }
  }
  commonDirs.set(key, out);
  return out;
}
function sameRepository(dir) { const mine = commonDirOf(gitCwd); return !!mine && mine === commonDirOf(dir); }
// 2026-12-17 (owner, item D after 1.6.0): "the receipt is tied to the exact outgoing tree (its tree hash), so any real
// change to what is pushed still refuses, whichever work tree made it. Only an edit that does not change the outgoing
// tree stops counting." A helper's edit in another work tree of the same repository (another git toplevel, the same
// common dir) was "the last change" for this tree, so a passing check of the outgoing tree read as older than it.
// Called only when a passing receipt of the outgoing tree is in the log (treeMatches): the last edit that still counts.
// An edit stops counting only when it names a file (never a git move or a generated write) and the git toplevel of its
// nearest existing folder is another one than the outgoing work tree's (a work tree under .claude/worktrees inside this
// folder is such another one; a new folder inside this work tree finds this toplevel, so it counts). Every other edit
// counts as before. Only when the scanner kept every edit after the oldest it dropped (editPathsCut) and holds the last
// edit itself; else, or when git cannot answer in time, `fallback` (the last edit as before).
function countedEdit(r, root, slash, fallback) {
  try {
    const list = Array.isArray(r.editPaths) ? r.editPaths.filter((e) => e && Number.isFinite(e.seq)) : [];
    if (!list.length || !list.some((e) => e.seq >= fallback)) return fallback;
    const cut = Number.isFinite(r.editPathsCut) ? r.editPathsCut : -1;
    const tops = new Map();
    const topOf = (dir) => {
      if (!tops.has(dir)) {
        const left = timeLeft();
        let top = null;
        if (left > 0) { try { top = slash(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.min(5000, left), windowsHide: true }).trim()); } catch (e) { top = null; } }
        tops.set(dir, top);
      }
      return tops.get(dir);
    };
    const elsewhere = (e) => {
      const p = String(e.path || ''), dir = String(e.dir || '');
      if (!p || /^<[a-z-]+>$/.test(p)) return false;
      const file = path.isAbsolute(p) ? p : dir && path.isAbsolute(dir) ? path.resolve(dir, p) : '';
      if (!file) return false;
      let folder = path.dirname(path.resolve(file));
      while (!fs.existsSync(folder)) { const up = path.dirname(folder); if (up === folder) return false; folder = up; }
      const top = topOf(folder);
      return !!top && top !== root;
    };
    const counted = list.filter((e) => !elsewhere(e)).map((e) => e.seq);
    return Math.max(cut, ...counted);
  } catch (e) { return fallback; }
}

// 2026-11-18 (round 2, finding 2): did a `git switch` / `git checkout` of another branch run after the last
// passing check of the outgoing tree and before the last `GATE: PASS`? Then the verdicts may belong to that
// other branch. Read in transcript order (the entries are in order; no scanner numbers are needed). A switch
// that creates a branch from the current HEAD (`switch -c name`), a file checkout (`-- path`) and a commit are no switch.
function switchedBetweenCheckAndGate(tp, tree, root) {
  try {
    const events = [];   // { i, kind: 'receipt' | 'cut' | 'gate' | 'switch' }
    const checks = new Set();   // the ids of evidence.mjs calls
    let i = 0;
    for (const line of fs.readFileSync(tp, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      let entry; try { entry = JSON.parse(line); } catch (e) { continue; }
      const content = entry && entry.message && Array.isArray(entry.message.content) ? entry.message.content : [];
      for (const blk of content) {
        i++;
        if (!blk || typeof blk !== 'object') continue;
        if (blk.type === 'tool_result') {
          const text = typeof blk.content === 'string' ? blk.content : Array.isArray(blk.content) ? blk.content.map((x) => (x && x.text) || '').join('\n') : '';
          if (text.includes('CHECK_COMPLETED') && text.includes(tree)) events.push({ i, kind: 'receipt' });
          else if (checks.has(blk.tool_use_id)) events.push({ i, kind: 'cut' });   // a check whose output shows no receipt of this tree
        } else if (blk.type === 'text' && entry.message.role === 'assistant' && /(?:^|\n)\W*GATE:\s*PASS/.test(String(blk.text || ''))) {
          events.push({ i, kind: 'gate' });
        }
        // An evidence.mjs run (with its --spec) is noted apart, so a command that also switches is still read as a switch, and
        // a command that only names the file (git log -- …/evidence.mjs) is no check (round 2 of PR 2).
        if (blk.type === 'tool_use' && blk.input && typeof blk.input.command === 'string' && /\bevidence\.mjs["']?\s+--spec\b/.test(blk.input.command)) checks.add(blk.id);
        if (blk.type === 'tool_use' && blk.input && typeof blk.input.command === 'string' && /\b(?:switch|checkout)\b/.test(blk.input.command)) {
          let recs = [];
          try { recs = shell.parseCommand(blk.input.command, { ...SHELL_OPTS, tool: blk.name === 'PowerShell' ? 'PowerShell' : 'Bash', cwd, resolveAlias: () => '' }); } catch (e) { recs = []; }
          for (const rec of recs) {
            const g = rec.git;
            if (!g || (g.sub !== 'switch' && g.sub !== 'checkout')) continue;
            const flags = g.args.filter((x) => x.startsWith('-')), plain = g.args.filter((x) => !x.startsWith('-'));
            if (g.args.includes('--') || g.args.includes('.')) continue;
            if (flags.length === 1 && /^-[cCbB]$/.test(flags[0]) && plain.length === 1) continue;
            events.push({ i, kind: 'switch' });
          }
        }
      }
    }
    const gates = events.filter((e) => e.kind === 'gate');
    if (!gates.length) return false;
    const gate = gates[gates.length - 1].i;
    // 1.6.2 (Codex review round 1 of PR 2, note 8): a check whose output was filtered shows no receipt line, yet the scanner
    // reads it from its own record (item A). With no shown receipt of this tree before the gate, the last such check is the
    // anchor: a switch after it still refuses.
    let receipts = events.filter((e) => e.kind === 'receipt' && e.i < gate);
    if (!receipts.length) receipts = events.filter((e) => e.kind === 'cut' && e.i < gate);
    if (!receipts.length) return false;
    const anchor = receipts[receipts.length - 1].i;
    return events.some((e) => e.kind === 'switch' && e.i > anchor && e.i < gate);
  } catch (e) { return false; }
}

// Non-test .cs lines this push changes that only the real provider can prove:
// set-based writes, raw SQL, or migration DDL. InMemory tests never run them.
const RELATIONAL_RE = /\b(ExecuteUpdate|ExecuteDelete|FromSqlRaw|FromSqlInterpolated|FromSql|ExecuteSqlRaw|ExecuteSqlInterpolated|ExecuteSql|SqlQueryRaw|SqlQuery)(Async)?\s*[<(]|\bmigrationBuilder\./;
function relationalCodeChanged() {
  const mb = pushBase();
  if (!mb) return false;
  if (pushCodePaths().some(file => /\.sql$|(?:^|\/)Migrations\//i.test(file))) return true;
  const diff = gitRaw(['diff', '--unified=0', mb, 'HEAD', '--', '*.cs']);
  let file = '';
  for (const line of diff.split('\n')) {
    if (line.startsWith('--- ')) { file = line.slice(4).replace(/^a\//, ''); continue; }
    if (line.startsWith('+++ ')) {
      if (line !== '+++ /dev/null') file = line.slice(4).replace(/^b\//, '');
      continue;
    }
    if (!/^[+-]/.test(line) || /^\+\+\+|^---/.test(line)) continue;
    if (!file || /(^|\/)(?:[^/]*Tests?(\.[^/]*)?|tests?)\//.test(file)) continue;
    if (RELATIONAL_RE.test(line)) return true;
  }
  return false;
}

// Check the full branch against its integration merge-base, even after an
// earlier push. Fall back to the upstream only when no integration ref exists.
let publishBase = null, cachedBase, cachedPaths;
function pushBase() {
  if (cachedBase !== undefined) return cachedBase;
  if (publishBase) return cachedBase = gitRaw(['merge-base', 'origin/' + publishBase, 'HEAD']).trim();
  for (const b of [sanadConfig('integration'), 'staging', 'develop', 'dev'].filter(Boolean)) {
    if (git(['rev-parse', '--verify', '--quiet', 'origin/' + b])) return cachedBase = gitRaw(['merge-base', 'origin/' + b, 'HEAD']).trim();
  }
  const base = git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (!base) return '';
  return cachedBase = gitRaw(['merge-base', base, 'HEAD']).trim();
}

// The new-side commits of an equal range-diff must be exactly the rev-list of the push base..HEAD (same count, same order, last = HEAD);
// otherwise a commit added after the run, or a range that stops below HEAD, would ride on the proof.
function rangeDiffCoversPush(hashes) {
  try {
    const base = pushBase();
    if (!base || !Array.isArray(hashes) || hashes.length === 0) return false;
    const list = gitRaw(['rev-list', '--reverse', base + '..HEAD']).split(/\r?\n/).filter(Boolean);
    return list.length === hashes.length && list.every((full, i) => hashes[i].length >= 7 && full.toLowerCase().startsWith(hashes[i].toLowerCase()));
  } catch (e) { return false; }
}

function pushCodePaths() {
  if (cachedPaths) return cachedPaths;
  const base = pushBase();
  if (!base) throw new Error('Missing comparison base.');
  // Inspect both sides of a rename, including code renamed to a non-code suffix.
  // Paths also retain mode-only, empty-file and binary changes with zero text lines.
  const changed = gitRaw(['diff', '--no-renames', '--name-only', '-z', base, 'HEAD']).split('\0').filter(Boolean);
  return cachedPaths = changed.filter(file => {
    // 2026-11-18 (guard.json findings 2 and 4): WHAT is code is the one rule of lib/code-paths.cjs, the same
    // the scanner uses. Only positively identified prose is exempt; configuration and executable
    // policy files require the same proof as code, wherever they live.
    // Round 2 (finding 4): a tracked file in the outgoing diff is judged by isProsePath only. The never-project
    // list of isCodePath (.codex, node_modules, .claude state folders) is for edit paths on disk, not for these files.
    if (!codePaths.isProsePath(file)) return true;
    if (/(?:^|\/)(?:requirements[^/]*\.txt|CMakeLists\.txt|AGENTS\.md|CLAUDE\.md|SKILL\.md)$/i.test(file) || (/\.(md|txt|rst|adoc)$/i.test(file) && /(?:^|\/)\.(?:claude|github|gitlab)(?:\/|$)/i.test(file))) return true;
    const entries = [base, 'HEAD'].flatMap(ref => gitRaw(['ls-tree', '-z', ref, '--', file]).split('\0').filter(Boolean));
    return !entries.length || entries.some(entry => !entry.startsWith('100644 blob '));
  }).sort();
}

// ---------------------------------------------------------------------------
// gh
// ---------------------------------------------------------------------------

// g: shell-command ghInvocation — { command, sub, args, repo } with inherited
// -R/--repo already removed wherever it appeared.
function checkGh(g, raw) {
  const sub = g.command;
  const act = g.sub === 'new' ? 'create' : g.sub;
  // 2026-12-11 (owner, PR 1 item 2): the PR, release and API checks stay on while Sanad is off (kept), and so does the
  // alias ask, as a gh alias can hide a merge behind a new name (review, PR 1: the git alias ask is kept too); so do the
  // repo delete and the workflow run (Codex review F1, below). The order of the checks is unchanged: each sub-command
  // reaches one branch only.
  if (sub === 'pr' || sub === 'release' || sub === 'api' || (g.repo !== null && /^(?:create|edit)$/.test(act))) return kept(() => checkGhPublish(g, raw));
  if (sub === 'alias' && /^(?:set|import)$/.test(act)) return kept(() => ask('`gh alias ' + act + '` can hide a merge/release command behind a new name'));
  // 2026-12-12 (Codex review PR 1 F1): a repo delete and a workflow run (a deploy) act on GitHub and cannot be undone
  // from here; they keep main's answers while Sanad is off, like the push and PR checks.
  if (sub === 'repo' && /^(delete|archive|rename)$/.test(act)) return kept(() => deny('`gh repo ' + act + '` is destructive and out of scope.'));
  if ((sub === 'workflow' && act === 'run') || (sub === 'run' && /^(rerun|cancel)$/.test(act))) return kept(() => ask('triggering/cancelling a workflow run can deploy'));
}
function checkGhPublish(g, raw) {
  const sub = g.command;
  const act = g.sub === 'new' ? 'create' : g.sub;
  const t = g.args;
  if (g.repo !== null && /^(?:create|edit)$/.test(act)) return deny('cross-repository PR publishing cannot use local evidence. Run gh pr create from the verified repository without --repo.');

  if (sub === 'pr' && act === 'merge') return deny('`gh pr merge` — CLAUDE.md: never merge a PR; promotion is the human\'s call, per action.');
  if (sub === 'pr' && act === 'ready') return ask('marking a PR ready — only after the full gate is green (CLAUDE.md "Draft until proven")');
  if (sub === 'pr' && (act === 'create' || act === 'edit')) {
    let base = null, draft = false, head = null, draftOff = false;
    for (let i = 0; i < t.length; i++) {
      const x = t[i];
      // Option values are data even when they look like another option. In
      // particular, a title/body must never replace the actual head or base.
      if (/^(?:--title|-t|--body|-b|--body-file|-F|--assignee|-a|--label|-l|--milestone|-m|--project|-p|--reviewer|-r|--template|-T|--recover|--add-assignee|--remove-assignee|--add-label|--remove-label|--add-project|--remove-project|--add-reviewer|--remove-reviewer)$/.test(x)) { i++; continue; }
      if (x === '--base' || x === '-B') base = t[++i] || '';
      else if (x.startsWith('--base=')) base = x.slice(7);
      else if (/^-B.+/.test(x)) base = x.slice(2);
      else if (x === '--head' || x === '-H') head = t[++i] || '';
      else if (x.startsWith('--head=')) head = x.slice(7);
      else if (/^-H.+/.test(x)) head = x.slice(2);
      else if (x === '--draft' || x === '-d') draft = true;
      // Review (PR 1): `--draft=false` opens a ready PR. The ask below reads the flag as before (the guard's answers
      // stay as they were); only the draft-only evidence rule (item 6) is withheld.
      else if (/^--draft=(?:false|0|no|off)$/i.test(x)) draftOff = true;
    }
    // 2026-12-15 (owner, 1.5.0 item 35): the three PR refusals below name their check and state too (words only).
    if (act === 'create' && base === null) missingCheck('pr-base', 'an explicit `--base` on `gh pr create` (never rely on the default base; the base is ' + INTEGRATION_HINT + ')', 'the `--base` of this `gh pr create`', 'missing', 'gh pr create --draft --base <integration branch> --title "<title>" --body "<body>"');
    if (base !== null) {
      if (isProd(base)) deny('PR base `' + base + '` — CLAUDE.md: PRs target the integration branch only, never main/master/prod/release/*.');
      else if (!isIntegration(base)) ask('PR base `' + base + '` is not the integration branch (' + INTEGRATION_HINT + ')');
    }
    if (act === 'create' && !draft) ask('non-draft PR — CLAUDE.md "Draft until proven": open as DRAFT unless every Definition-of-Done item passed');
    if (act === 'create' && remoteContext) { ask('this opens a PR from another machine; the local checks cannot cover it'); return; }
    if (act === 'create') {
      publishing = true;
      refuseAfterHeadMove(true);
      try {
        const branch = currentBranch();
        if (!branch || branch === 'HEAD' || (head !== null && head !== branch)) deny('PR head must be the verified checked-out branch.');
        const commit = gitRaw(['rev-parse', '--verify', 'HEAD^{commit}']).trim();
        const upstream = git(['rev-parse', '--verify', '@{u}^{commit}']);
        if (!upstream || upstream !== commit) missingCheck('upstream', 'the verified branch on the remote: the PR upstream must be the checked-out HEAD', 'the remote branch of ' + (branch && branch !== 'HEAD' ? branch : 'this branch') + ' at the checked-out HEAD ' + commit.slice(0, 10), !upstream ? 'missing (the branch has no upstream)' : 'behind or apart (the upstream is ' + upstream.slice(0, 10) + ')', 'git push -u origin ' + (branch && branch !== 'HEAD' ? branch : '<branch>'));
        if (base && isIntegration(base)) gateCheck(base, { draft: draft && !draftOff });
        else {
          missingCheck('pr-base', 'an integration base for the PR, so its evidence can be checked (' + INTEGRATION_HINT + ')', 'the `--base` of this `gh pr create`', 'not an integration branch', 'gh pr create --draft --base <integration branch> --title "<title>" --body "<body>"');
          // Refused already: what else is missing is said now, not once the base is right (1.6.8 item 4). An error adds nothing.
          try { gateCheck(null, { draft: draft && !draftOff }); } catch (e) { /* the refusals above stand */ }
        }
      } catch { deny('PR verification could not be completed. Resolve missing repository or evidence before publishing.'); }
    }
    return;
  }
  if (sub === 'release' && /^(create|delete|upload|edit|delete-asset)$/.test(act)) return deny('`gh release ' + act + '` — CLAUDE.md: never tag/cut a release.');
  if (sub === 'api') return checkGhApi(t, raw);
}

function checkGhApi(t, raw) {
  let method = 'GET', endpoint = '';
  for (let i = 0; i < t.length; i++) {
    const x = t[i];
    if (x === '-X' || x === '--method') method = (t[++i] || '').toUpperCase();
    else if (/^-X.+/.test(x)) method = x.slice(2).replace(/^=/, '').toUpperCase();
    else if (x.startsWith('--method=')) method = x.slice(9).toUpperCase();
    else if (/^(-f|-F|--field|--raw-field|--input)$/.test(x)) { if (method === 'GET') method = 'POST'; i++; }
    else if (/^-[fF].+/.test(x)) { if (method === 'GET') method = 'POST'; }
    else if (/^--(field|raw-field|input)=/.test(x)) { if (method === 'GET') method = 'POST'; }
    else if (/^(-H|--header|-q|--jq|-t|--template|--hostname|-p|--preview|--cache)$/.test(x)) i++;
    else if (!x.startsWith('-') && !endpoint) endpoint = x;
  }
  if (/^graphql$/i.test(endpoint)) {
    if (/createPullRequest/i.test(raw) || /(?:--input|query=@)/i.test(raw)) return deny('create pull requests through the evidence-checked gh pr create command.');
    if (/mergePullRequest|enablePullRequestAutoMerge|createRelease|deleteRef|deleteBranch|updateRefs?\b/i.test(raw)) return deny('GraphQL mutation that merges, releases, moves or deletes refs — never from Claude.');
    // A query held in a variable or file cannot be inspected here.
    for (let i = 0; i < t.length; i++) {
      const field = /^(?:-f|-F|--field|--raw-field)$/.test(t[i]) ? t[i + 1] : (/^--(?:field|raw-field)=/.test(t[i]) ? t[i].slice(t[i].indexOf('=') + 1) : null);
      if (field && /^query=/i.test(field) && /[$@`%]/.test(field.slice(6))) return deny('`gh api graphql` with a query taken from a variable or file cannot be checked — pass the literal query text.');
    }
    // Review (PR 1): a mutation can write a PR (ready, base, merge settings), so its ask stays on while Sanad is off.
    if (/\bmutation\b/i.test(raw)) return ask('GraphQL mutation via `gh api graphql`');
    return;
  }
  if (method === 'GET') return;
  if (/\/pulls\/?(?:\?|$)/i.test(endpoint)) return deny('create pull requests through the evidence-checked gh pr create command.');
  if (/\/merges?\b/i.test(endpoint)) return deny('`gh api` on a merge endpoint — CLAUDE.md: never merge.');
  if (/\/releases\b/i.test(endpoint)) return deny('`gh api` on a releases endpoint — CLAUDE.md: never cut a release.');
  if (/\/git\/refs\b/i.test(endpoint)) return deny('`gh api ' + method + '` on git refs can move or delete a branch — never from Claude.');
  if (method === 'DELETE') return ask('`gh api DELETE ' + endpoint + '`');
  // 2026-12-12 (Codex review PR 1 F1): every `gh api` write keeps main's ask while Sanad is off, as the PR text promises
  // ("kept always: every push, PR, release and gh api write check"); a deploy trigger is a one-way door.
  if (/\/(dispatches|deployments)\b/.test(endpoint)) return ask('`gh api ' + method + ' ' + endpoint + '` can trigger a deploy');
  // Review (PR 1): a write to a pull request (its base, state or reviewers) is a PR check: kept while Sanad is off.
  if (/\/pulls\//i.test(endpoint)) return ask('mutating `gh api ' + method + ' ' + endpoint + '`');
  ask('mutating `gh api ' + method + ' ' + endpoint + '`');
}

// ---------------------------------------------------------------------------
// docker / rm / Remove-Item / dotnet ef / raw SQL
// ---------------------------------------------------------------------------

// SQL a database client receives: its command line plus any heredoc/here-string/piped input.
function sqlText(rec) { return rec.text + (rec.stdin ? '\n' + rec.stdin : ''); }

function checkDocker(rec) {
  const seg = sqlText(rec);
  const t = rec.tokens.map((x) => x.toLowerCase());
  const isCompose = t[0].startsWith('docker-compose') || t[1] === 'compose';
  const hasVol = t.some((x) => /^(-v|--volumes)$/.test(x));
  // `docker exec`, `docker run`, `docker compose run` and their long forms: the program inside gets the same ask.
  if (t.some((x) => x === 'exec' || x === 'run') && DROPDB_INSIDE.test(rec.text)) ask(DROPDB);
  if (isCompose) {
    const start = t[0].startsWith('docker-compose') ? 1 : 2;
    let sub = '';
    for (let i = start; i < t.length; i++) {
      if (/^(-f|--file|-p|--project-name|--env-file|--profile|--project-directory)$/.test(t[i])) { i++; continue; }
      if (t[i].startsWith('-')) continue;
      sub = t[i]; break;
    }
    if (sub === 'down' && hasVol) ask('`docker compose down -v` deletes the named volumes (local DB data)');
    if (sub === 'rm' && hasVol) ask('`docker compose rm -v` deletes anonymous volumes');
    if (sub === 'exec') checkSql(seg);
    return;
  }
  if (t[1] === 'volume' && /^(prune|rm|remove)$/.test(t[2] || '')) ask('deleting docker volumes destroys local DB data');
  if (t[1] === 'system' && t[2] === 'prune') ask('`docker system prune` is a mass delete');
  if (t[1] === 'push') ask('`docker push` publishes an image — staging auto-pulls from GHCR, so this is a deploy outside CI');
  if (t[1] === 'rm' && hasVol) ask('`docker rm -v` deletes the container\'s volumes');
  if (t[1] === 'exec') checkSql(seg);
}

// rec: a shell-command segment record. Recursive deletes of anything other than
// disposable output ask; catastrophic targets deny. Any doubt (unresolvable path,
// link/junction, pattern-driven delete, git unreadable) asks.
function checkDelete(rec) {
  let tokens = rec.tokens, recursive = false;
  const p = rec.program;
  if (p === 'npx' || p === 'rimraf') {
    if (p === 'npx') { if (String(rec.args[0] || '').toLowerCase() !== 'rimraf') return; tokens = rec.args; }
    recursive = true;
  } else if (p === 'rm') {
    recursive = tokens.slice(1).some((x) => /^-[a-zA-Z]*[rR][a-zA-Z]*$|^--recursive$/.test(x) || PS_RECURSE.test(x));
  } else if (/^(?:remove-item|ri|del|erase|rd|rmdir)$/.test(p)) {
    const slashS = tokens.some((x) => /^\/s$/i.test(x));
    if (SHELL_OPTS.tool === 'Bash' && !rec.nested && (p === 'rmdir' || p === 'rd') && !slashS) return;   // coreutils rmdir: empty dirs only
    recursive = slashS || tokens.slice(1).some((x) => PS_RECURSE.test(x));
  } else return;
  if (!recursive) return;

  const targets = [];
  let pattern = false;
  for (let i = 1; i < tokens.length; i++) {
    const x = tokens[i];
    if (/^-(?:path|literalpath)$/i.test(x)) { if (tokens[i + 1] !== undefined) targets.push(tokens[++i]); continue; }
    if (/^-(?:include|exclude|filter)$/i.test(x)) { pattern = true; i++; continue; }
    if (/^-(?:stream|credential)$/i.test(x)) { i++; continue; }
    if (x === '--' || x.startsWith('-')) continue;
    if (/^\/[a-z]$/i.test(x) && /^(?:rd|rmdir|del|erase)$/.test(p)) continue;   // cmd switches (/s /q); in Git Bash /c is drive C
    targets.push(x);
  }
  // The catastrophic delete stays refused while Sanad is off (item 2).
  const boom = targets.find((x) => CATASTROPHIC.test(x));
  if (boom) return kept(() => deny('recursive delete of `' + boom + '` — catastrophic target.'));
  if (rec.remote) {
    // 2026-11-12: a delete on another machine: this machine's folders say nothing about
    // it, so only a plain relative build-output folder (bin, obj, node_modules…) is exempt.
    const plain = (x) => !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(x) && !/^(?:[\\/~$%]|[A-Za-z]:)/.test(x) && GENERATED_DIR.test(x.replace(/[\\/]+$/, '').split(/[\\/]/).pop());
    const odd = pattern || !targets.length ? (targets.join(' ') || '(unparsed target)') : targets.find((x) => !plain(x));
    if (odd !== undefined) ask('recursive delete of `' + odd + '` on another machine — only a plain build-output folder there is exempt from confirmation');
    return;
  }
  const resolved = targets.map((x) => shell.shellPath(x, rec.cwd, SHELL_OPTS));
  const root = resolved.find((r) => r && catastrophicPath(r));
  if (root) return kept(() => deny('recursive delete of `' + root + '` — catastrophic target.'));
  if (pattern || !targets.length) return ask('recursive delete of ' + (targets.join(' ') || '(unparsed target)') + ' with a pattern or unparsed target — mass file delete');
  // 2026-11-12: a folder holding a `.git` entry (a clone, or a worktree's .git file) has
  // its own commits and uncommitted work: deleting it asks, also in the temp folder.
  const repoDir = targets.find((x, i) => resolved[i] && hasGitEntry(resolved[i]));
  if (repoDir !== undefined) return ask('recursive delete of `' + repoDir + '` — this folder is a git work tree; unpushed work in it would be lost');
  const unsafe = targets.find((x, i) => !disposable(resolved[i], rec.cwd));
  if (unsafe !== undefined) ask('recursive delete of `' + unsafe + '` — only untracked build output inside the current directory, or the temp folder, is exempt from confirmation');
}

function hasGitEntry(dir) { try { return fs.existsSync(path.join(dir, '.git')); } catch (e) { return false; } }
// Inside a work tree below `stop` (the temp folder): a parent folder holds `.git`.
function insideWorkTree(real, stop) {
  for (let p = path.dirname(real); inside(p, stop); p = path.dirname(p)) if (hasGitEntry(p)) return true;
  return false;
}

// `find … -delete` and `find … -exec rm …` delete everything the expression matches.
function checkFind(rec) {
  const t = rec.tokens;
  if (t.includes('-delete')) return ask('`find … -delete` deletes every file it matches');
  for (let i = 1; i < t.length - 1; i++) {
    if (/^-(?:exec|execdir|ok|okdir)$/.test(t[i]) && /^(?:rm|rmdir|unlink|shred|rimraf|del|remove-item)(?:\.exe)?$/i.test(path.basename(t[i + 1])))
      return ask('`find … ' + t[i] + ' ' + t[i + 1] + '` deletes every file it matches');
  }
}

function samePath(a, b) { return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase(); }
function inside(child, parent) {
  const c = path.resolve(child).toLowerCase(), p = path.resolve(parent).toLowerCase();
  return c !== p && c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}
function catastrophicPath(r) {
  const home = SHELL_OPTS.home;
  // A drive root, or on Linux and macOS the file system root (`rm -rf /usr/..`); on Windows shellPath never returns '/'.
  return /^[A-Za-z]:\\?$/.test(r) || r === '/' || (home && (samePath(r, home) || samePath(r, path.dirname(home)))) || (SHELL_OPTS.tmp && samePath(r, SHELL_OPTS.tmp));
}
// The same check on a text that could not be read as commands: the catastrophic target of a recursive delete in it, or ''.
// Over-inclusive: quotes are taken out (and in a second pass backslashes, for `r\m`), and a printed delete counts too.
function catastropheIn(text) {
  const plain = String(text).replace(/[\\`]\r?\n/g, ' ').replace(/["'^`]/g, '');
  for (const t of [plain, plain.replace(/\\/g, '')]) {
    for (const m of t.matchAll(/(?<![\w.-])(rm|rmdir|rd|del|erase|ri|remove-item|rimraf)(?:\.exe)?(?![\w.-])([^\r\n;&|]*)/gi)) {
      const words = m[2].split(/[\s(){}]+/).filter(Boolean);
      if (!/^rimraf$/i.test(m[1]) && !words.some((x) => /^-[a-z]*r[a-z]*$|^--recursive$|^\/s$/i.test(x) || PS_RECURSE.test(x))) continue;
      const target = words.find((x) => { if (x.startsWith('-')) return false; const p = CATASTROPHIC.test(x) ? '/' : shell.shellPath(x, cwd, SHELL_OPTS); return p && (p === '/' || catastrophicPath(p)); });
      if (target) return target;
    }
  }
  return '';
}
function disposable(target, base) {
  if (!target) return false;
  let real;
  try {
    if (fs.lstatSync(target).isSymbolicLink()) return false;          // symlinks and junctions: the delete could follow them
    real = fs.realpathSync.native(target);                            // judge the real folder: short 8.3 names and linked ancestors resolved
  } catch (e) { return false; }                                       // missing or unreadable: never assume harmless
  const realOf = (p) => { try { return fs.realpathSync.native(p); } catch (e) { return p; } };
  // The temp folder is exempt, except inside a git work tree there (worktrees live in Temp too).
  const tmp = SHELL_OPTS.tmp && realOf(SHELL_OPTS.tmp);
  if (tmp && inside(real, tmp) && !insideWorkTree(real, tmp)) return true;
  if (!base || !inside(real, realOf(base)) || !GENERATED_DIR.test(path.basename(real))) return false;
  const left = timeLeft();
  if (left <= 0) return false;
  try {
    return execFileSync('git', ['ls-files', '-z', '--', target], { cwd: base, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: Math.min(8000, left), windowsHide: true }) === '';
  } catch (e) { return /not a git repository/i.test(String(e.stderr || '')); }   // tracked content is never build output
}

// Package managers: publishing and new dependencies need the human (CLAUDE.md),
// whatever the executable spelling (npm.cmd, quoted paths, node …/npm-cli.js).
const PM_VALUE_OPTS = /^(?:--registry|--workspace|-w|--prefix|--cache|--userconfig|--tag|--save-prefix|--omit|--include|--install-strategy|--otp|--access|-C|--cwd|--dir|--filter|-F|--index-url|-i|--extra-index-url|-r|--requirement|-c|--constraint|--target|-t)$/;
function positionals(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (PM_VALUE_OPTS.test(args[i])) { i++; continue; }
    if (!String(args[i]).startsWith('-')) out.push(String(args[i]));
  }
  return out;
}
function checkPackageManager(rec) {
  const p = rec.program, lower = rec.args.map((a) => String(a).toLowerCase());
  if (/^(?:npm|pnpm|yarn|bun)$/.test(p)) {
    if (lower.some((a) => /^(?:publish|unpublish|deprecate)$/.test(a))) return ask('publishing/unpublishing a package');
    const [verb, ...packages] = positionals(rec.args);
    const v = String(verb || '').toLowerCase();
    if (v === 'add' || (/^(?:install|i|in|ins|inst|insta|instal|isnt|isnta|isntal|isntall)$/.test(v) && packages.length))
      return ask('adding a dependency (`' + p + ' ' + rec.args.join(' ') + '`) — CLAUDE.md: no new dependencies without asking');
    return;
  }
  if (p === 'dotnet') {
    if (lower.includes('nuget') && lower.includes('push')) return ask('publishing a package');
    const pos = positionals(rec.args).map((a) => a.toLowerCase());
    if ((pos[0] === 'add' && pos.includes('package')) || (pos[0] === 'package' && pos[1] === 'add'))
      return ask('adding a NuGet dependency — CLAUDE.md: no new dependencies without asking');
    return;
  }
  const viaPython = /^(?:python3?|py)$/.test(p) && lower[0] === '-m' && /^pip3?$/.test(lower[1] || '');
  if (/^pip3?$/.test(p) || viaPython) {
    const pos = positionals(viaPython ? rec.args.slice(2) : rec.args);
    if (String(pos[0] || '').toLowerCase() === 'install' && pos.length > 1) return ask('installing a Python package — CLAUDE.md: no new dependencies without asking');
  }
}

// 2026-12-22 (owner, 1.6.5): "dropdb, kubectl delete and terraform destroy ask first, like the other destructive commands."
// A dry run deletes nothing and passes, like `git push --dry-run`; a help flag gets the ask, as it does for the others here.
const DROPDB = '`dropdb` destroys a database';
const DROPDB_INSIDE = /(?:^|[\s;&|"'\/])dropdb(?:\.exe)?\s+[^\s;&|]/i;   // dropdb run inside a container
const KUBECTL_VALUE = /^(?:-n|-s|-v|--(?:v|namespace|context|cluster|kubeconfig|server|user|token|as|as-group|as-uid|request-timeout|certificate-authority|client-certificate|client-key|cache-dir|tls-server-name|username|password|profile|profile-output|log-flush-frequency|vmodule))$/;
const KUBECTL_VERB = /^(?:annotate|api-resources|api-versions|apply|attach|auth|autoscale|certificate|cluster-info|completion|config|cordon|cp|create|debug|delete|describe|diff|drain|edit|events|exec|explain|expose|get|help|kustomize|label|logs|options|patch|plugin|port-forward|proxy|replace|rollout|run|scale|set|taint|top|uncordon|version|wait)$/i;
function checkKubectl(rec) {
  const all = rec.tokens.slice(1), end = all.indexOf('--');
  const a = end < 0 ? all : all.slice(0, end);
  let i = 0;
  // After an option that is not known to take a value (`-l app=web delete`), a word that is no kubectl verb is its value.
  while (i < a.length && !KUBECTL_VERB.test(a[i])) i += KUBECTL_VALUE.test(a[i]) ? 2 : 1;
  const verb = String(a[i] || '').toLowerCase();
  if (verb === 'delete') {
    const dry = a.filter((x) => /^--dry-run(?:=|$)/.test(x)).pop();         // the last one wins; `none` deletes for real
    if (dry === undefined || !/^--dry-run(?:=(?:client|server))?$/.test(dry)) ask('`kubectl delete` deletes resources of the cluster');
  }
  if (verb === 'exec') checkSql(sqlText(rec));
  if (/^(?:exec|run|debug)$/.test(verb) && DROPDB_INSIDE.test(rec.text)) ask(DROPDB);
}
function checkTerraform(rec) {
  const a = rec.tokens.slice(1).map((x) => x.toLowerCase());
  const verb = a.find((x) => !x.startsWith('-'));
  if (verb === 'destroy' || (verb === 'apply' && a.some((x) => /^--?destroy(?:=true)?$/.test(x)))) ask('`terraform ' + verb + '` destroys the infrastructure it manages');
}

// 2026-12-22 (owner, 1.6.5): "Stopping programs by name (taskkill /IM node.exe, pkill node, killall node, Stop-Process
// -Name node, and the same for codex and claude) asks the owner first, because it kills his other sessions; stopping by
// process id works as today." The name can stand in the stop command itself, or in what gives it its ids (`pgrep node |
// xargs kill`, `kill $(pidof node)`, `$p = Get-Process node; Stop-Process $p`): the pipeline the stop stands in and the
// statements that set the variables it uses. An id typed as a number never asks.
const SESSION_PROGRAMS = ['node', 'codex', 'claude'];
// The folder in `node_modules/.bin/vite` or `node_modules/vite/…` is no program: what stands after it is the name. The
// folder alone (`pkill -f node_modules`) still counts: codex and claude run from one too.
// 2026-12-22 (review of 1.6.5): so does `node_modules/@anthropic-ai` or `node_modules/@openai`, which stops claude or codex
// without naming them. A name with an `@` is a folder of packages, so it asks again, whichever it is.
const NAMES_SESSION = /(?<![A-Za-z0-9])(?:node(?!_modules(?:\/|\\{1,2})(?:\.bin(?:\/|\\{1,2}))?[A-Za-z0-9])|codex|claude)(?![A-Za-z0-9])|@(?:anthropic|openai)/i;
// Where claude and codex run from: a pattern that matches one of these stops them.
const SESSION_PATHS = ['node_modules/@anthropic-ai/claude-code/cli.js', 'node_modules/@openai/codex/bin/codex.js', 'node_modules/.bin/claude', 'node_modules/.bin/codex'];
const LISTS_PROGRAMS = /(?<![\w-])(?:pgrep|pidof|ps|tasklist|get-process|gps|wmic|get-ciminstance|gcim|get-wmiobject|gwmi|win32_process|getprocessesbyname)(?![\w-])/i;
const plainName = (s) => String(s).replace(/\[(\w)\]/g, '$1').replace(/^["']+|["']+$/g, '').split(/[\\/]/).pop().replace(/\.exe$/i, '');
// An exact name or a pattern with * and ? (taskkill, Stop-Process, killall).
function namesSession(value) {
  const re = new RegExp('^' + plainName(value).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
  return SESSION_PROGRAMS.some((n) => re.test(n) || re.test(n + '.exe'));
}
// A regular expression matched anywhere (pkill, pgrep, killall -r). full: against the whole command line (pkill -f).
function patternNamesSession(value, full = false) {
  if (!value) return false;
  if (NAMES_SESSION.test(plainName(value)) || NAMES_SESSION.test(value)) return true;
  try { const re = new RegExp(value, 'i'); return [...SESSION_PROGRAMS, ...(full ? SESSION_PATHS : [])].some((n) => re.test(n)); } catch (e) { return false; }
}
const stopAsk = (how) => ask('`' + how + '` stops programs by name, so it can stop every `node`, `codex` or `claude` on this machine, other sessions too; stop the one program by its process id');
// Whether the ids this stop gets come from a list of programs picked by one of those names.
function idsFromName(rec, words) {
  const seen = new Set();
  const texts = [rec.pipeline || rec.raw];
  const use = (text) => {
    for (const m of String(text).matchAll(/\$\{?(?:env:)?([A-Za-z_]\w*)|(\$_)/gi)) {
      const name = m[1] || '_';
      if (seen.has(name.toLowerCase()) || seen.size > 32) continue;
      seen.add(name.toLowerCase());
      const given = name === '_' || /^psitem$/i.test(name) ? /(?:%|\bforeach(?:-object)?)\s*\{/i
        : new RegExp('(?<![\\w-])' + name + '\\s*(?:[-+*/]?=|\\s+in\\b)|\\b(?:read|mapfile|readarray)\\b[^|]*\\b' + name + '\\b', 'i');
      for (const line of rec.level || []) { inTime(); if (given.test(line)) { texts.push(line); use(line); } }
    }
  };
  use(words.join(' ') + ' ' + rec.raw);
  return texts.some((t) => LISTS_PROGRAMS.test(t) && (NAMES_SESSION.test(t.replace(/\[(\w)\]/g, '$1')) ||
    t.split(/[\s'"=,()]+/).some((w) => /[^*?]/.test(w) && /[*?]/.test(w) && namesSession(w))));
}
function checkStopByName(rec) {
  const p = rec.program, comment = rec.tokens.findIndex((x) => String(x).startsWith('#'));
  const args = rec.tokens.slice(1, comment < 0 ? undefined : comment).map(String);
  // A name held in a variable is read when the command sets it; one that cannot be read asks.
  const named = (value, test) => {
    if (!/[$`%]/.test(value)) return test(value);
    const values = shell.wordValues(value, rec.vars);
    return !values || values.some((v) => /[$`%]/.test(v) || v.split(/\s+/).some(test));
  };
  const literalId = (w) => /^%?\d+(?:,\d+)*,?$/.test(w);
  if (p === 'taskkill') {
    const ids = [];
    for (let i = 0; i < args.length; i++) {
      const flag = (/^(?:\/{1,2}|-)([a-z]+)$/i.exec(args[i]) || [])[1];
      if (/^im$/i.test(flag || '') && named(args[i + 1] || '', namesSession)) return stopAsk('taskkill /IM');
      if (/^fi$/i.test(flag || '')) {
        const f = /imagename\s+(eq|ne)\s+(\S+)/i.exec(args[i + 1] || '');
        if (f && (f[1].toLowerCase() === 'ne' || named(f[2], namesSession))) return stopAsk('taskkill /FI');
      }
      if (/^pid$/i.test(flag || '')) ids.push(args[i + 1] || '');
    }
    if (ids.some((w) => !literalId(w)) && idsFromName(rec, ids)) stopAsk('taskkill /PID');
    return;
  }
  if (p === 'pkill' || p === 'killall') {
    if (args.some((x) => x === '-0')) return;                                 // signal 0 only looks
    const regex = p === 'pkill' || args.some((x) => /^(?:-[a-zA-Z]*[rm][a-zA-Z]*|--regexp)$/.test(x));
    const full = args.some((x) => /^(?:-[a-zA-Z]*f[a-zA-Z]*|--full)$/.test(x));
    for (let i = 0; i < args.length; i++) {
      if (/^(?:-[uUGtPgsF]|--(?:signal|euid|uid|group|terminal|parent|pgroup|session|pidfile|user|older-than|younger-than|ns|nslist))$/.test(args[i])) { i++; continue; }
      if (args[i].startsWith('-') || /^\d*[<>&]/.test(args[i])) continue;
      if (named(args[i], regex ? (v) => patternNamesSession(v, full) : namesSession)) return stopAsk(p);
    }
    return;
  }
  if (/^(?:stop-process|spps|kill)$/.test(p)) {
    const ids = [];
    for (let i = 0; i < args.length; i++) {
      const name = /^-(?:n|na|nam|name|pr\w*)(?::(.*))?$/i.exec(args[i]);
      if (name) {
        const list = name[1] ? [name[1]] : [];
        while (i + 1 < args.length && !args[i + 1].startsWith('-')) list.push(args[++i]);
        if (list.flatMap((w) => w.split(',')).filter(Boolean).some((w) => named(w, namesSession))) return stopAsk(p + ' -Name');
        if (list.length) continue;
      }
      if (/^-(?:s|signal)$/i.test(args[i])) { i++; continue; }
      if (args[i].startsWith('-') || /^\d*[<>&]/.test(args[i])) continue;
      if (args[i].split(',').some((w) => w && namesSession(w) && /\w/.test(w))) return stopAsk(p);
      ids.push(args[i]);
    }
    if ((!ids.length || ids.some((w) => !literalId(w))) && idsFromName(rec, ids)) stopAsk(p);
    return;
  }
  if (p === 'wmic') {
    if (/\bprocess\b/i.test(rec.text) && /\b(?:delete|terminate)\b/i.test(rec.text) && NAMES_SESSION.test(rec.text)) stopAsk('wmic process');
    return;
  }
  // PowerShell's other ways: $x.Kill(), and a WMI/CIM process object that is terminated or removed.
  const code = rec.raw.replace(/'[^']*'|"[^"]*"/g, '');
  const cim = /^(?:invoke-cimmethod|icim|invoke-wmimethod|iwmi|remove-ciminstance|rcim|remove-wmiobject|rwmi)$/.test(p) && (/^r/.test(p) || /\bterminate\b/i.test(rec.text));
  if ((cim || /\.(?:kill|terminate|closemainwindow)\s*\(/i.test(code)) && idsFromName(rec, [])) stopAsk(cim ? p : '.Kill()');
}

function checkEf(rec) {
  const t = rec.tokens.map((x) => x.toLowerCase());
  const i = t.indexOf('ef');
  const area = t[i + 1] || '', verb = t[i + 2] || '';
  if (area === 'database' && verb === 'drop') return ask('`dotnet ef database drop` destroys the database');
  if (area === 'migrations' && verb === 'remove') return ask('`dotnet ef migrations remove` — CLAUDE.md: never remove/down an applied migration without confirmation');
  if (area === 'database' && verb === 'update') {
    const target = t.slice(i + 3).find((x) => !x.startsWith('-') && !/^(--|-)/.test(x));
    if (target !== undefined && !/^--/.test(target)) ask('`dotnet ef database update ' + target + '` targets a specific migration — that can run Down() on applied migrations');
  }
}

function checkSql(seg) {
  const s = String(seg);
  if (/\b(DROP\s+(TABLE|DATABASE|SCHEMA|INDEX)|TRUNCATE(\s+TABLE)?\s+\S+|ALTER\s+TABLE\s+\S+\s+DROP)\b/i.test(s)) return ask('destructive SQL (DROP/TRUNCATE/ALTER…DROP) sent to a database');
  const del = /\bDELETE\s+FROM\s+\S+([^;"']*)/i.exec(s);
  if (del && !/\bWHERE\b/i.test(del[1])) return ask('`DELETE FROM` without WHERE sent to a database');
  const upd = /\bUPDATE\s+\S+\s+SET\b([^;"']*)/i.exec(s);
  if (upd && !/\bWHERE\b/i.test(upd[1])) return ask('`UPDATE … SET` without WHERE sent to a database');
}

// ---------------------------------------------------------------------------
// Walk every segment; deny outranks ask; first reason of the winning kind wins.
// ---------------------------------------------------------------------------

function checkTypeScriptProject(tokens, directory) {
  if (!scan) return; // Publishing fails closed in gateCheck when a module is missing.
  const { invalidVerificationTarget, isInspection } = require(path.join(__dirname, 'lib', 'verification-target.cjs'));
  if (isInspection(tokens.slice(1))) return;
  const reason = invalidVerificationTarget(tokens[0], tokens.slice(1), directory);
  if (reason) deny(reason);
}

// 2026-12-11 (owner, PR 1 item 4): CLAUDE.md "edit files with the Edit tool only, never through scripts" is enforced.
// A shell command that writes a file tracked by git that is code (lib/code-paths.cjs) is refused: a redirection, tee,
// sed -i, cp / Copy-Item, Set-Content / Out-File / Add-Content, WriteAllText, and an interpreter (node -e, python -c or
// fed a heredoc, perl -i, ruby) whose text writes a file named in it. Allowed as before: git and gh, deletes (they keep
// their own ask), renames (mv, Move-Item, git mv), touch / New-Item, package managers, formatters and build tools
// (dotnet, npx …), Sanad's own node scripts, a file git ignores or does not track (a new file), and every place that is
// never the project (the temp folder outside a work tree, ~/.claude, /dev/null). Git is asked only for a file that
// exists and is code. Not caught: a path held in a variable, a script run by its file name, a redirection of a whole
// `bash -c` / `pwsh -Command` wrapper (the commands inside it are judged).
const KEEP_WRITERS = /^(?:rm|rmdir|rd|del|erase|ri|remove-item|rimraf|unlink|mv|move|move-item|mi|ren|rename|rename-item|rni|touch|new-item|ni)$/;
const TOOL_RUNNERS = /^(?:npm|pnpm|yarn|bun|npx|pnpx|bunx|dotnet|pip3?|uv|poetry|prettier|eslint|csharpier|black|ruff|isort|gofmt|go|cargo|rustfmt|clang-format|terraform|make)$/;
const WRAPPERS = /^(?:bash|sh|zsh|dash|ksh|fish|cmd|pwsh|powershell|wsl|xargs|ssh|scp)$/;   // their inner commands are records of their own
const INTERPRETERS = /^(?:node|nodejs|python\d*(?:\.\d+)?|py|perl|ruby)$/;
function sanadScript(rec) {
  if (!/^(?:node|nodejs)$/.test(rec.program)) return false;
  const first = rec.args.find((a) => !String(a).startsWith('-'));
  const file = first === undefined ? null : shell.shellPath(first, rec.cwd, SHELL_OPTS);
  return !!file && inside(file, path.resolve(__dirname, '..'));
}
// 2026-12-12 (owner, PR 1 live try): "It refuses only a hand rewrite of a code file from the shell." A tool's output sent
// into a file (`npx openapi-typescript api.yaml > src/api.ts`, `node scripts/gen.mjs > x`, `protoc … | Out-File x`) is a
// build writing generated files, not a hand rewrite: its redirection or pipe sink is not refused. Text typed by hand
// stays refused: echo/printf/cat and other text tools, sed/awk/perl, an interpreter given its code inline (-e, -c, a
// heredoc), git (`git show x > a.js` restores by hand), and a PowerShell value or literal at the pipeline's start.
// 2026-12-12 (re-check of PR 109, N4): a GitHub read sent into a file (`gh pr view 109 --json title > settings.json`) is
// GitHub's output, as on main; only a gh template or jq string typed into the command is hand text (ghTypedText).
const HAND_SOURCES = /^(?:echo|printf|cat|type|tac|rev|head|tail|cut|tr|sort|uniq|paste|fold|sed|awk|gawk|mawk|nawk|perl|ruby|xxd|base64|jq|yq|envsubst|write-output|write|write-host|get-content|gc|select-string|sls|git)$/;
// 2026-12-12 (re-check of PR 109, N10): a bare redirection (`> a.js`) or a program that prints nothing (`: > a.js`,
// `true > a.js`) empties the file: no tool produced its content.
const NO_OUTPUT = /^(?::|true|false)$/;
const BARE_REDIRECT = /^(?:\d*[<>]|&>)/;   // read on the part's text: the parser takes the redirection as the program
// 2026-12-12 (re-check of PR 109, N7): whether an interpreter runs code given in the command (or on stdin) rather than
// a script file. Read up to the script's name only: the words after it are the script's own arguments
// (`node gen.mjs -e` passes -e to gen.mjs). Attached forms count: `--eval=…`, `-e"…"`, `-p1`, `python -c"…"`.
// Returns the code's place: { at: index of the arg, from: where the code starts in it } (from -1: the next arg), or
// { stdin: true } when no script file is named, or null for a script (or `python -m <module>`).
const NODE_VALUE = /^(?:-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--input-type|--env-file|--title|--stack-size)$/;
function interpreterCode(program, args) {
  const node = /^(?:node|nodejs)$/.test(program), py = /^(?:python\d*(?:\.\d+)?|py)$/.test(program);
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '-') return { stdin: true };
    if (/^(?:\d*>>?|&>>?|\d*<)$/.test(a)) { i++; continue; }                    // a redirection and its file
    if (/^(?:\d*>>?|&>>?|\d*<)\S|^\d*>&\d+$/.test(a)) continue;
    if (a === '--') return i + 1 < args.length ? null : { stdin: true };
    if (!a.startsWith('-')) return null;                                         // the script file
    if (node) {
      const long = /^--(?:eval|print)(=?)/.exec(a);
      if (long) return long[1] ? { at: i, from: long[0].length } : { at: i, from: -1 };
      if (/^-(?:pe|ep|[ep])$/.test(a) || /^-[a-zA-Z]*c$/.test(a)) return { at: i, from: -1 };
      if (/^-[ep]./.test(a)) return { at: i, from: 2 };
      if (NODE_VALUE.test(a)) i++;
      continue;
    }
    if (py) {
      const c = /^-[bBdEiIOqRsSuvx3]*c/.exec(a);
      if (c) return c[0].length < a.length ? { at: i, from: c[0].length } : { at: i, from: -1 };
      if (/^-[bBdEiIOqRsSuvx3]*m/.test(a)) return null;                          // a module, run like a script
      if (/^-[bBdEiIOqRsSuvx3]*[WXQ]$/.test(a)) i++;
      continue;
    }
    if (/^(?:-[a-zA-Z]*[ecp]|--eval|--print)$/.test(a)) return { at: i, from: -1 };   // perl -e/-pi, ruby -e
  }
  return { stdin: true };                                                        // no script file: reads its code
}
// 2026-12-12 (re-check of PR 109, N4): a gh template, or a jq filter holding a string, writes text typed in the command.
// `-t` is a template only for `gh api` and the read sub-commands (elsewhere it is a title, as in `gh issue create -t`).
// A jq string used as a key (`.["a b"]`) is no typed text.
function ghTypedText(args) {
  const a = (args || []).map(String);
  const words = a.filter((x, i) => !x.startsWith('-') && !/^(?:-R|--repo)$/.test(a[i - 1] || ''));
  const templateT = words[0] === 'api' || /^(?:view|list|ls|status|checks)$/.test(words[1] || '');
  for (let i = 0; i < a.length; i++) {
    const m = /^(--template|-t|--jq|-q)(?:=([\s\S]*))?$/.exec(a[i]);
    if (!m || (m[1] === '-t' && !templateT)) continue;
    const v = m[2] !== undefined ? m[2] : String(a[i + 1] || '');
    if (/^(?:--template|-t)$/.test(m[1]) || /"/.test(v.replace(/\[\s*"(?:[^"\\]|\\.)*"\s*\]/g, ''))) return true;
  }
  return false;
}
function handSource(r) {
  if (!r || !r.program) return true;
  // 2026-12-12 (re-check of PR 109, N10): redirections written before the program (`> a.js`, `< in.txt npx gen`) are
  // set aside and the program after them is judged; with none after them the part only empties the file.
  const raw = String(r.raw || '').trim();
  if (BARE_REDIRECT.test(raw)) {
    const words = shell.tokenize(raw, SHELL_OPTS.tool);
    let k = 0;
    while (k < words.length && /^(?:\d*[<>]|&>)/.test(words[k])) k += /^(?:\d*>>?|&>>?|\d*<)$/.test(words[k]) ? 2 : 1;
    if (k >= words.length) return true;
    const rest = shell.programName(words[k], words.slice(k + 1));
    return handSource({ ...r, raw: words.slice(k).join(' '), program: String(rest.program).toLowerCase(), args: rest.args });
  }
  // 2026-12-12 (re-check of PR 109, N8): a signed number (`-1`, `+2`, `-1.5`) is a PowerShell value too.
  if (/^(?:['"$@(\[{0-9]|[-+]\.?\d)/.test(raw)) return true;   // a PowerShell value or expression, not a program
  // 2026-12-12 (re-check of PR 109, N9): a producer fed by a heredoc or a here-string writes the text typed there.
  if (r.here) return true;
  if (NO_OUTPUT.test(r.program)) return true;
  if (HAND_SOURCES.test(r.program)) return true;
  if (r.program === 'gh') return ghTypedText(r.args);
  if (INTERPRETERS.test(r.program)) {
    if (r.stdin === true || (typeof r.stdin === 'string' && r.stdin)) return true;   // code fed on stdin or a heredoc
    if (interpreterCode(r.program, r.args || [])) return true;
  }
  return false;
}
// 2026-12-12 (re-check of PR 109, N12): a comment in inline code is no write call. JavaScript (node) `/* … */` and
// `// …` to the line end, Python `# …` to the line end, each outside strings; a `//` or `/*` counts as a comment only at
// the start or after a space or one of ; { } ( ) , = (so a regular expression such as /a\/\// is never cut). Python `//`
// is a division and stays.
function stripComments(code, lang) {
  let out = '', q = null;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (q) { out += ch; if (ch === '\\' && i + 1 < code.length) out += code[++i]; else if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || (lang === 'js' && ch === '`')) { q = ch; out += ch; continue; }
    const opens = lang === 'js' && (i === 0 || /[\s;{}(),=]/.test(code[i - 1]));
    if (opens && code.startsWith('/*', i)) { const e = code.indexOf('*/', i + 2); out += ' '; i = e === -1 ? code.length : e + 1; continue; }
    if ((opens && code.startsWith('//', i)) || (lang === 'py' && ch === '#')) { const e = code.indexOf('\n', i); if (e === -1) break; i = e - 1; continue; }
    out += ch;
  }
  return out;
}
// The interpreter part with the comments of its inline code (or of the code it reads from a heredoc) removed:
// { shell: the command text for the scanner, plain: the words as the interpreter receives them }, or null when
// nothing was removed (then the part is read as before).
function withoutComments(rec) {
  const lang = /^(?:node|nodejs)$/.test(rec.program) ? 'js' : /^(?:python\d*(?:\.\d+)?|py)$/.test(rec.program) ? 'py' : '';
  const args = (rec.args || []).map(String);
  if (!lang || rec.tokens.length !== args.length + 1) return null;
  const place = interpreterCode(rec.program, args);
  if (!place) return null;
  let stdin = typeof rec.stdin === 'string' ? rec.stdin : '';
  if (place.stdin) stdin = stripComments(stdin, lang);
  else {
    const i = place.from === -1 ? place.at + 1 : place.at, from = place.from === -1 ? 0 : place.from;
    if (i < args.length) args[i] = args[i].slice(0, from) + stripComments(args[i].slice(from), lang);
  }
  const before = rec.text + (rec.stdin ? '\n' + rec.stdin : '');
  const words = [rec.tokens[0], ...args];
  const quote = (w) => /^(?:\d*>>?|&>>?|\d*<|\d*>&\d+|<<<|<<-?\\?[A-Za-z_]\w*)$/.test(w) || !/[\s'"`$\\;&|()<>]/.test(w) ? w
    : !w.includes("'") ? "'" + w + "'" : '"' + w.replace(/["\\$`]/g, '\\$&') + '"';
  const shellText = words.map(quote).join(' ') + (stdin ? '\n' + stdin : '');
  const unchanged = args.every((a, k) => a === String(rec.args[k])) && stdin === (typeof rec.stdin === 'string' ? rec.stdin : '');
  return unchanged || shellText === before ? null : { shell: shellText, plain: words.join(' ') + (stdin ? '\n' + stdin : '') };
}
// Whether the output this part writes comes from tools only (every part feeding it, and the part itself when it
// redirects its own output).
const generatedOutput = (rec, self) => [...(rec.pipeFrom || []), ...(self ? [rec] : [])].every((r) => !handSource(r)) && (self || (rec.pipeFrom || []).length > 0);
const PIPE_SINK = /^(?:tee|tee-object|out-file|set-content|sc|add-content|ac)$/;
// The files of `files` that git tracks: one `git ls-files` per folder. 2026-12-12 (Codex review PR 1 F14, F15): every
// target is asked (no cap of eight), and a tracked file missing from the working tree counts too (git's index lists it).
// A folder that does not exist, a folder in no git work tree or the time running out leaves its files out, as before.
// 2026-12-12 (re-check of PR 109, N15): names are literal (GIT_LITERAL_PATHSPECS: `:(bad)x.js` or `*.js` is a file
// name, never pathspec magic or a pattern), and any other git failure counts the folder's files as tracked (fail
// closed), so one odd name never drops the other targets.
function trackedFiles(files) {
  const byDir = new Map();
  for (const f of files) { const d = path.dirname(f); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(f); }
  const out = new Set();
  for (const [dir, list] of byDir) {
    try { if (!fs.statSync(dir).isDirectory()) continue; } catch (e) { continue; }
    const left = timeLeft();
    if (left <= 0) break;
    let listed = '';
    try {
      listed = execFileSync('git', ['ls-files', '-z', '--', ...list.map((f) => path.basename(f))], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: Math.min(5000, left), windowsHide: true, env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' } });
    } catch (e) {
      if (!/not a git repository/i.test(String(e && e.stderr || ''))) for (const f of list) out.add(f);
      continue;
    }
    const names = new Set(listed.split('\0').filter(Boolean));
    for (const f of list) if (names.has(path.basename(f))) out.add(f);   // exact names only: a folder's files never count for it
  }
  return out;
}
function checkShellSourceWrites(records) {
  if (!scan || typeof scan.shellWriteTargets !== 'function' || !codePaths || (verdict && verdict.d === 'deny')) return;
  if (sanadOff()) return;                                             // a dropped deny needs no git call
  const found = new Map();                                            // resolved path -> the name as written
  // 2026-12-22 (review of 1.6.5): where the folder is not known (in Start-Job, a function that does a cd, after a script it
  // loads) a write passed. It is judged against each folder the command may stand in, the last known one included.
  const placed = records.flatMap((rec) => [rec, ...(rec.cwd ? [] : rec.near || []).map((dir) => ({ ...rec, cwd: dir }))]);
  for (const rec of placed) {
    inTime();
    if (rec.remote || !rec.tokens.length) continue;
    const p = rec.program;
    const aim = (n) => { const file = n ? shell.shellPath(n, rec.cwd, SHELL_OPTS) : null; if (file && !found.has(file)) found.set(file, n); };
    // Review (PR 1): a move, dd, truncate or patch onto a file is a write to it (a rename of a tracked file goes through
    // `git mv`, which is git's own). The destination is the last word that is not an option.
    const plainArgs = (rec.args || []).map(String).filter((a) => !a.startsWith('-'));
    if (/^(?:mv|move|move-item|mi)$/.test(p) && plainArgs.length >= 2) aim(plainArgs[plainArgs.length - 1]);
    if (p === 'dd') for (const a of rec.args || []) if (/^of=/.test(String(a))) aim(String(a).slice(3));
    if (p === 'truncate') for (const a of plainArgs) aim(a);
    if (p === 'patch' && plainArgs.length) aim(plainArgs[0]);
    // 2026-12-12 (Codex review PR 1 F19): a delete, rename or touch keeps its own answer, but its redirection
    // (`touch x > src/app.js` empties the file) is a write like any other.
    if (KEEP_WRITERS.test(p) && typeof scan.shellRedirectTargets === 'function') {
      for (const t of scan.shellRedirectTargets(rec.text, { ...SHELL_OPTS, cwd: rec.cwd || undefined })) if (!found.has(t.path)) found.set(t.path, t.shown);
    }
    if (KEEP_WRITERS.test(p) || WRAPPERS.test(p) || sanadScript(rec)) continue;
    // Review (PR 1): git, gh and tool runners keep their own writes, but a redirection of theirs (`git show x > a.js`,
    // `npm --version > a.js`) writes like any other, so only their redirections are read.
    const own = rec.git || rec.gh || TOOL_RUNNERS.test(p);
    const redirects = typeof scan.shellRedirectTargets === 'function' ? scan.shellRedirectTargets : () => [];
    const targets = own ? redirects : scan.shellWriteTargets;
    const topts = { ...SHELL_OPTS, cwd: rec.cwd || undefined };
    // A tool's output is no hand rewrite (owner, 2026-12-12): its redirections, and a pipe sink fed only by tools, pass.
    const generated = new Set();
    if (generatedOutput(rec, true)) for (const t of redirects(rec.text, topts)) generated.add(t.path);
    const sinkFedByTools = PIPE_SINK.test(p) && generatedOutput(rec, false) && !(rec.args || []).some((a) => /^-(?:value|inputobject)$/i.test(String(a)));
    for (const t of targets(rec.text, topts)) {
      if (generated.has(t.path)) continue;
      if (sinkFedByTools && !redirects(rec.text, topts).some((r) => r.path === t.path)) continue;
      if (!found.has(t.path)) found.set(t.path, t.shown);
    }
    if (own) continue;
    if (INTERPRETERS.test(p) && typeof scan.shellEditPaths === 'function') {
      // N12 (2026-12-12): the code is read without its comments; a part without comments is read exactly as before.
      const bare = withoutComments(rec);
      const text = bare ? bare.plain : rec.text + (rec.stdin ? '\n' + rec.stdin : '');
      const named = scan.shellEditPaths(bare ? bare.shell : text);
      const names = named.filter((x) => !/^<[^>]*>$/.test(x));
      // The scanner knows that the interpreter writes, not always where. The file a write call names comes first
      // (writeFileSync('a.js', …), open('a.py', 'w'), Path('a.py').write_text, copyFileSync(from, 'a.js')); only when no
      // such call is seen is each file the text names a candidate, so a file the script only reads is not refused.
      // 2026-12-12 (Codex review PR 1 F16, F17, F18): a write call is read even when the scanner did not flag the text
      // (createWriteStream), a quoted name may hold spaces, and Path(x).open() writes only with a w/a/x/+ mode.
      const Q = `(['"\`])([^'"\`$\\r\\n]+)\\1`;
      const writes = [
        new RegExp(`\\b(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|WriteAllText|WriteAllLines|WriteAllBytes|AppendAllText)\\s*\\(\\s*${Q}`, 'g'),
        new RegExp(`\\b(?:copyFileSync|copyFile|cpSync|renameSync|rename|copy|copyfile|copy2|move)\\s*\\(\\s*[^,()]+,\\s*${Q}`, 'g'),
        new RegExp(`\\bopen\\s*\\(\\s*${Q}\\s*,\\s*(['"])[^'"]*[wax+][^'"]*\\3`, 'g'),
        new RegExp(`\\bPath\\s*\\(\\s*${Q}\\s*\\)\\s*\\.\\s*(?:write_text\\b|write_bytes\\b|open\\s*\\(\\s*(?:mode\\s*=\\s*)?(['"])[^'"]*[wax+][^'"]*\\3)`, 'g'),
      ];
      const hits = [];
      for (const re of writes) for (const m of text.matchAll(re)) hits.push(m[2]);
      if (!hits.length && named.includes('<generated>')) for (const m of text.matchAll(new RegExp(Q, 'g'))) hits.push(m[2]);
      names.push(...hits);
      for (const n of names) {
        const file = shell.shellPath(n, rec.cwd, SHELL_OPTS);
        if (file && !generated.has(file) && !found.has(file)) found.set(file, n);
      }
    }
  }
  const code = [...found.keys()].filter((file) => codePaths.isCodePath(file.replace(/\\/g, '/')));
  if (!code.length) return;
  const tracked = trackedFiles(code);
  for (const file of code) {
    if (tracked.has(file)) { deny('Edit ' + found.get(file) + ' with the Edit tool, not a shell command (CLAUDE.md: edit files with the Edit tool only).'); return; }
  }
}

// Judges each part of one reading of the command. A part marked `seen` was judged with the first reading already; here it
// only counts as something that ran before a push.
function judge(records) {
  let prevRec = null;
  earlierUnsafe = '';
  for (const rec of records) {
    inTime();
    if (!rec.tokens.length) continue;
    // Round 2 (finding 3): the part before this one is judged now, so a part never counts against itself.
    if (prevRec && !earlierUnsafe && !(prevRec.inner ? readsValue : partIsReadOnly)(prevRec)) earlierUnsafe = String(prevRec.tokens.slice(0, 3).join(' ')).slice(0, 60);
    prevRec = rec;
    if (rec.seen) continue;
    // A command from another machine (rec.remote) gets the same text checks; this
    // machine's files and repository are never read for it.
    remoteContext = !!rec.remote;
    if (!rec.remote) checkTypeScriptProject(rec.tokens, rec.cwd || cwd);

    if (rec.git) {
      const g = rec.git;
      gitCwd = g.cwd || cwd; _branch = undefined;
      // 1.6.5: a git subcommand nobody can read may be a push: refused (on another machine it asks, like a push there).
      if (g.unread) {
        kept(() => (rec.remote ? ask('the git command `' + g.unread + '` cannot be read, so it may be a push on another machine; the local checks cannot cover it')
          : deny('the git command `' + g.unread + '` cannot be read here, so it may be a push that was not checked. Write the git command in plain words, as its own command.')));
        continue;
      }
      if (rec.remote) { checkRemoteGit(g); continue; }
      // A push whose repository cannot be resolved cannot be verified: deny.
      if (g.sub === 'push' && !g.certain) { kept(() => deny('this push cannot be checked (' + g.why + '). Run plain `git push` from the repository directory, as its own command.')); continue; }
      checkGit(g);
      continue;
    }
    if (rec.gh) { gitCwd = rec.cwd || cwd; _branch = undefined; checkGh(rec.gh, rec.text); continue; }

    const p = rec.program;
    checkStopByName(rec);
    if (p === 'dropdb') { ask(DROPDB); continue; }
    if (p === 'kubectl') { checkKubectl(rec); continue; }
    if (p === 'terraform') { checkTerraform(rec); continue; }
    if (p === 'docker' || p === 'docker-compose') { checkDocker(rec); continue; }
    if (/^(?:rm|rmdir|rd|del|erase|remove-item|ri|rimraf|npx)$/.test(p)) { checkDelete(rec); if (p !== 'npx') continue; }
    if (p === 'find') { checkFind(rec); continue; }
    if (p === 'dotnet' && String(rec.args[0] || '').toLowerCase() === 'ef') { checkEf(rec); continue; }
    if (/^(?:mysql|mysqlsh|psql|sqlcmd|sqlite3)$/.test(p)) { checkSql(sqlText(rec)); continue; }
    checkPackageManager(rec);
  }
  remoteContext = false;
}

// 2026-12-22 (review of 1.6.5): what stands in a substitution runs before the push beside or after it, as in
// `echo "$(git commit -m x)"; git push`. Only what reads a value may stand there; the rest is refused like a part of its own.
const VALUE_READ = /^(?:cat|head|tail|date|wc|grep|cut|tr|ls|basename|dirname|hostname|whoami|jq|get-(?:content|date|location|item|childitem)|select-(?:object|string)|join-path|split-path|test-path|\?)$/;
// `sed -n '1,20p' notes.md` prints lines, as in `--body "$(sed -n …)"`: only with -n first, print commands and file names.
const LINE = '(?:\\d+|\\$|/[^/\\\\;{}]*/)';
const SED_PRINTS = new RegExp('^(?:' + LINE + '(?:,(?:\\+?\\d+|\\$|/[^/\\\\;{}]*/))?p;?)+$');
const printsLines = (a) => a[0] === '-n' && SED_PRINTS.test(a[1] || '') && !a.slice(2).some((x) => /^-|[<>]/.test(x));
function readsValue(rec) {
  if (rec.remote) return false;
  if (partIsReadOnly(rec)) return true;
  const g = rec.git, a = ((g || rec).args || []).map(String);
  if (!g) return rec.program === 'sed' ? printsLines(a) : VALUE_READ.test(String(rec.program || '').toLowerCase());
  return (g.sub === 'branch' && a.length === 1 && a[0] === '--show-current') || /^(?:describe|for-each-ref|cat-file|name-rev)$/.test(g.sub || '')
    || (g.sub === 'config' && /^--get(?:-all)?$/.test(a[0] || '')) || (g.sub === 'remote' && a[0] === 'get-url');
}
function judgeInside(exact) {
  let inside = null;
  exact.forEach((rec, k) => {
    const sends = (rec.git && rec.git.sub === 'push' && !(rec.git.args || []).some((a) => /^(?:--dry-run|-n)$/.test(String(a)))) || (rec.gh && rec.gh.command === 'pr' && /^(?:create|new)$/.test(String(rec.gh.sub || '')));
    const unsafe = (r) => r.inner && !r.seen && r.tokens.length && !readsValue(r);
    if (sends) for (let j = k + 1; !inside && j < exact.length && exact[j].inner; j++) if (unsafe(exact[j])) inside = exact[j];
    if (sends && inside) { earlierUnsafe = String(inside.tokens.slice(0, 3).join(' ')).slice(0, 60); kept(() => refuseAfterHeadMove(!!rec.gh)); }
    if (!inside && unsafe(rec)) inside = rec;
  });
}
// 2026-12-22 (review of 1.6.5): what could not be read for certain (a program nobody can name, a command too deep) and holds
// a guarded word: a push, pull request, merge, release or publish is refused, a delete asks. A commit there is
// precommit-guard's.
const PUBLISHES = ['push', 'pull request', 'merge', 'release', 'publish'];
function judgeUnreadable(exact) {
  for (const rec of exact) {
    const words = rec.unreadable || [], sends = PUBLISHES.filter((w) => words.includes(w)), what = '`' + String(rec.text).replace(/\s+/g, ' ').slice(0, 60) + '`';
    const said = 'this part of the command cannot be read for certain: ' + what;
    if (sends.length) kept(() => (rec.remote ? ask(said + ', and it may be a ' + sends[0] + ' on another machine; the local checks cannot cover it')
      : deny(said + ', and it may be a ' + sends[0] + ' that was not checked. Write that command in plain words, as its own command.')));
    if (words.includes('destroy')) ask(said + ', and it holds a word that deletes or stops something');
  }
}

try {
  const until = shell.readBy(READ_MS);                   // the library's clock: it compares with it
  const records = shell.parseCommand(cmd, { ...SHELL_OPTS, cwd, resolveAlias, guard: true, until });
  // 2026-12-22 (review of 1.6.5): the exact reading (lib/shell-command.cjs): without comments, and with what runs inside
  // `$( … )`, backticks and a PowerShell ( … ). It only adds refusals and questions to those of the first reading.
  const exact = shell.exactCommand(cmd, { ...SHELL_OPTS, cwd, resolveAlias, until }, records);
  judgeInside(exact);
  judge(records);
  judge(exact);
  judgeUnreadable(exact);
  // Item 4: only for a command that publishes nothing, so a push or PR answer stays exactly as before.
  // Review (PR 1): only a part that can publish counts: a push that is no dry run, any `gh pr` or `gh release`, and a
  // `gh api` call that sends data or names a method (a plain GET read publishes nothing).
  // 2026-12-22: only a part that was read before 1.6.5 counts too: a push found in a hand-off never lifts the write check.
  const publishes = (r) => (r.git && r.git.sub === 'push' && !(r.git.args || []).some((a) => /^(?:--dry-run|-n)$/.test(String(a))))
    // 2026-12-12 (Codex review PR 1 F13): a `gh pr` / `gh release` read (view, list, status, diff, checks, download)
    // publishes nothing, so it no longer lifts the write check from the rest of the command.
    || (r.gh && /^(?:pr|release)$/.test(String(r.gh.command || '')) && !/^(?:view|list|ls|status|diff|checks|download)$/.test(String(r.gh.sub || '')))
    || (r.gh && r.gh.command === 'api' && (r.gh.args || []).some((a) => /^(?:-X|--method|-f|-F|--field|--raw-field|--input)(?:=|$)|^-[XfF].+/.test(String(a))));
  // The reading from before 1.6.5 is judged for writes as well: it still knows the folder where the newer ones may not.
  const plain = shell.parseCommand(cmd, { ...SHELL_OPTS, cwd, resolveAlias, until });
  if (!records.some(publishes) || !plain.some(publishes)) for (const list of [records, plain, exact.filter((r) => !r.seen)]) { try { checkShellSourceWrites(list); } catch (e) { /* a write that cannot be judged keeps today's answer */ } }
} catch (e) {
  // A parser/check failure on a guarded action must not fall through to allow.
  if (publishing && outOfTime) emit('deny', TIME_UP);
  // 2026-12-22 (review of 1.6.5): a question found before the reading broke off no longer hides that a push may follow.
  if (verdict && verdict.d === 'deny') emit(verdict.d, everyReason(verdict.r));
  const boom = catastropheIn(cmd);
  if (boom) emit('deny', 'Blocked by policy-guard: recursive delete of `' + boom + '` — catastrophic target (the command could not be read whole).');
  // 2026-12-23: `gh pr create` was in none of these words, so one behind a very long text passed. A command that was not
  // read to its end is refused when it names git or gh at all: nobody knows what it does with it.
  const hits = shell.tripwire(cmd), words = shell.guardedWords(cmd);
  if ((e && e.late && shell.namesGit(cmd)) || hits.has('push') || hits.has('gh-merge') || hits.has('gh-release') || hits.has('publish') || PUBLISHES.some((w) => words.has(w))) emit('deny', 'Blocked by policy-guard: the command could not be checked (' + String(e && e.message || e).slice(0, 120) + '). Split it into simple commands and retry.');
  if (verdict) emit(verdict.d, verdict.r);
  if (hits.has('delete') || words.has('destroy')) emit('ask', 'policy-guard: this delete could not be checked — confirm it manually.');
  // 2026-12-23 (last read of 1.6.5): a `DROP TABLE` or `find … -delete` behind a very long pipe passed, since no list of words
  // holds everything that destroys. A command that was not read to its end always asks.
  if (e && e.late && !sanadOff()) emit('ask', 'policy-guard: this command could not be read to its end (' + String(e.message).slice(0, 120) + '). Split it into shorter commands, or confirm it yourself.');
  allow();
}

if (publishing && outOfTime) emit('deny', TIME_UP);
// 2026-12-15 (owner, 1.5.0 item 28): the push check's dry run writes no review record; the push that follows writes it, as before.
if (!dryRun && (!verdict || verdict.d !== 'deny')) writeAcceptedReview();
if (verdict) emit(verdict.d, verdict.d === 'deny' ? everyReason(verdict.r) : verdict.r);
allow();
