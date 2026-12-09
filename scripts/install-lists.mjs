#!/usr/bin/env node
// install-lists.mjs — which install steps a change needs, and which suite failures are only a clock under load.
//
// 2026-11-28 (owner, batch b task 4): every install took 13 to 15 minutes, whatever changed: the proof on the test
// machine, the replay of about 34,000 past commands, then the hook suite and the gate suite one after the other. These
// lists, in this one file, decide what the installer may leave out. The rules:
//   - The proof on the test machine runs when a changed file is one the proof or the test machine uses (PROOF_FILES,
//     PROOF_PREFIXES).
//   - The replay runs when a changed file is under hooks/ or is one the replay reads (REPLAY_PREFIXES).
//   - A changed file on no list (not a proof file, not a replay file, not on NEITHER) means every step runs, as before.
//     When unsure, it runs. The installer and this file themselves always mean every step runs (ALWAYS_ALL).
//   - No suite is ever left out: both suites run on every install, at the same time.
//   - TIME_LIMIT_TESTS and HELPER_LIMIT_FILES: every test with a wall-clock limit, which can fail only because both suites
//     share the machine. A suite that failed only in those runs their files again, alone, and they must pass there; any
//     other failing test is a real failure and the install rolls back.
//   - 2026-12-05 (owner, the fast path): a change to a pass-or-stop file is read by the other engine BEFORE the install
//     (REVIEW_FIRST_PREFIXES, PRINTS_ONLY); a file on no list too. Before the write only the test files the change added
//     or edited run, plus ALWAYS_BEFORE (changedTests, 2026-12-08); both whole suites run after the install, in the
//     background, and every test file that fails there runs once more alone before an undo (failedFiles).
// Paths are the candidate's: claude/... (mirrors ~/.claude), agents/skills/..., codex/...
//
//   node install-lists.mjs decide <file with one changed path per line>   prints E2E=run|skip and REPLAY=run|skip, each with why
//   node install-lists.mjs retry <suite log> <suite: hooks|gate>          prints the files to run again alone, or NONE
//   node install-lists.mjs failed-files <suite log>                       prints every file with a failing test, or NONE
//   node install-lists.mjs concurrency <hooks|gate> [<cores>]              prints the --test-concurrency of that suite
//   node install-lists.mjs concurrency-alone <here|there> [<cores>]        the same for a suite that is alone on its PC
//   node install-lists.mjs run-here <hooks|gate> <log of the run before the write> <its skipped-files report> <tests folder>
//                                                                          the test files that run on this PC after the write, or *
//   node install-lists.mjs review-first <file with one changed path per line>
//                                                                          prints REVIEW=first|after, a tab and why
//   node install-lists.mjs changed-tests <file with one changed path per line> <tree root with claude/hooks/tests and
//                                        claude/skills/gate/tests>         prints hooks<TAB>file and gate<TAB>file lines (the
//                                                                          test files the change added or edited, and
//                                                                          ALWAYS_BEFORE), then END<TAB><their number>
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const GATE = 'claude/skills/gate/scripts/';
// Every script the proof copies to the test machine and loads there: red-proof.mjs and each file it imports, as
// red-proof.mjs proofScripts() follows them, plus the ones it loads with import(). A test keeps this list equal to them.
// Review (batch b): and the hook files those scripts and the test machine's scripts load with require (size-check.mjs
// loads code-paths.cjs, remote-busy.mjs loads process-start.cjs, note-check.mjs loads the scanner and what it requires).
export const PROOF_FILES = [
  ...['change-set.mjs', 'check-ticket-lines.mjs', 'cores.mjs', 'git-bash.mjs', 'is-main.mjs', 'kept.mjs', 'new-lines.mjs', 'note-check.mjs', 'proof-record.mjs',
    'proof-select.mjs', 'red-proof.mjs', 'run-record.mjs', 'size-check.mjs', 'stack.mjs', 'test-machine-lock.mjs', 'test-names.mjs', 'ts-parser.mjs'].map((n) => GATE + n),
  ...['code-paths.cjs', 'process-start.cjs', 'transcript-scan.js', 'verification-target.cjs', 'shell-command.cjs', 'session-root.cjs'].map((n) => 'claude/hooks/lib/' + n),
];
// The test machine's own scripts (the sync, the preflight, the launch and wait helpers).
export const PROOF_PREFIXES = ['claude/scripts/remote/'];
// Everything under hooks/ (the replay loads hooks/lib/transcript-scan.js and what it requires) and the replay itself.
export const REPLAY_PREFIXES = ['claude/hooks/', 'claude/scripts/replay/'];
// The installer and these lists: a change here runs every step.
export const ALWAYS_ALL = ['claude/scripts/workflow-install.sh', 'claude/scripts/install-lists.mjs'];
// Files known to need neither the proof on the test machine nor the replay. Both suites still run.
export const NEITHER = [
  /^claude\/skills\/[^/]+(?:\/[^/]+)*\/[^/]+\.md$/,          // skill pages and their references
  /^claude\/skills\/gate\/tests\/[^/]+$/,                     // the gate suite's own tests
  /^claude\/skills\/gate\/reviewer-cases\//,                  // the reviewer seats' fixed cases
  /^claude\/skills\/gate\/scripts\/[^/]+\.mjs$/,              // a gate script that is not a proof file (checked first)
  /^claude\/agents\/[^/]+\.md$/,                              // agent files
  /^claude\/CLAUDE\.md$/, /^claude\/output-styles\/[^/]+\.md$/,
  /^agents\/skills\//,                                        // the ~/.agents mirrors
  /^codex\//,                                                 // the Codex config and roles
];
// The tests with a wall-clock limit that two suites at once can push past. 2026-12-04 (owner): every hook and gate test with
// such a limit is here, not only the ones that have failed; hooks/tests/time-limit-list.test.mjs reads both suites and names
// a timed test that is missing. A test on the list must still pass when its file runs again alone, after both suites.
//   timing   the words of the check on measured time: only that check is the clock, another failure of the test is real.
//   (none)   the limit is inside the tool or the wait the test starts (`--timeout-min 0.05`, a 5 s container wait, a 200 ms
//            lock wait): when the time runs out first the tool gives another answer, so any check of the test can fail.
//   no title every test of the file runs under such a limit.
const inTool = (file, ...titles) => titles.map((title) => ({ file, title }));
export const TIME_LIMIT_TESTS = [
  { file: 'claude/skills/gate/tests/sanad.test.mjs', title: 'next answers in under 1 second on a repository with 1,500 untracked files, and reads no proof for it', timing: /AssertionError[^\n]*: next took \d+ ms/ },
  { file: 'claude/skills/gate/tests/change-set.test.mjs', title: 'a folder with 1,500 untracked files: a FOREIGN? answer in under 2 seconds that names the folder once', timing: /AssertionError[^\n]*: took \d+ ms/ },
  { file: 'claude/skills/gate/tests/pre-review-stream.test.mjs', title: 'three checks of 0.1 s, 1 s and 3 s print their lines at those times, and the summary comes last', timing: /AssertionError[^\n]*: the (?:0\.1 s check is printed when it ends, not with the slow ones|1 s check at about 1 s): \d+ ms/ },
  { file: 'claude/skills/gate/tests/pre-review-stream.test.mjs', title: 'an instant failure is printed at once, with its lines, while a slow check still runs', timing: /AssertionError[^\n]*: printed long before the slow check ends: / },
  { file: 'claude/skills/gate/tests/test-machine-lock.test.mjs', title: 'two proofs share the machine (the server\'s and the page\'s), and another host is never waited for', timing: /AssertionError[^\n]*: (?:a second proof waited|a check on another host waited)/ },
  { file: 'claude/hooks/tests/scan-incremental.test.mjs', title: 'a large transcript is read in pieces and a later call reads only the new part fast', timing: /AssertionError[^\n]*: a later call took \d+(?:\.\d+)? ms/ },
  { file: 'claude/hooks/tests/guard-gaps.test.mjs', title: 'F4: an unreadable remote or an oversized outgoing set denies within the deadline', timing: /AssertionError[^\n]*: decision arrives before the hook timeout/ },
  { file: 'claude/hooks/tests/guard-nested.test.mjs', title: 'H1 guards: everyday remote and here-document commands stay allowed', timing: /AssertionError[^\n]*: does not hang: \d+ ms/ },
  { file: 'claude/hooks/tests/note-block.test.mjs', title: 'the reader never hangs: a line of 10,000 spaces and other long lines are read in under 100 ms', timing: /AssertionError[^\n]*: [^\n]+: \d+\.\d ms/ },
  { file: 'claude/hooks/tests/remote-sync.test.mjs', title: 'a lock left by a sync that is gone is taken over at once', timing: /AssertionError[^\n]*: no long wait for a process that is gone/ },
  { file: 'claude/hooks/tests/review-store-lock.test.mjs', title: 'eight processes write eight records at once: every acknowledged one is readable', timing: /AssertionError[^\n]*: all eight get the lock within the wait/ },
  { file: 'claude/hooks/tests/workflow-install-rollback.test.mjs', title: 'I2: a second install while one holds the lock aborts untouched; the first finishes and frees the lock', timing: /AssertionError[^\n]*: (?:the first install reached its end-to-end run|the test said go before the first install stopped waiting)/ },
  { file: 'claude/skills/gate/tests/note-check.test.mjs', title: 'one very long line in the answer is read fast, and a verdict on a long line still counts', timing: /AssertionError[^\n]*: three long lines read in \d+ ms/ },
  { file: 'claude/skills/gate/tests/pre-review.test.mjs', title: 'a folder with 1,500 untracked files: one failed check with the FOREIGN? line, in under 5 seconds, and no other check starts', timing: /AssertionError[^\n]*: it took \d+ ms/ },
  { file: 'claude/skills/gate/tests/proof-record-breaks.test.mjs', title: 'a writer killed between the temp file and the rename: the record reads as before and the next writer goes on at once', timing: /AssertionError[^\n]*: the lock of a writer that is gone is taken over at once/ },
  { file: 'claude/skills/gate/tests/sanad-timer.test.mjs', title: 'request starts the new timer itself: named after --repo, the active one, and report reads it', timing: /falsy value:\s+assert\.ok\(Math\.abs\(Date\.now\(\) - first\.at\.getTime\(\)\) < 60000\)/ },
  { file: 'claude/skills/gate/tests/size-check.test.mjs', title: '2026-11-19: 1,500 untracked files end the run with the FOREIGN? line in under 5 seconds, nothing sized', timing: /AssertionError[^\n]*: took \d+ ms/ },
  { file: 'claude/skills/gate/tests/test-machine-lock.test.mjs', title: 'the file of a process that has ended is taken over at once, and an old broken file too', timing: /falsy value:\s+assert\.ok\(Date\.now\(\) - start < 1000\)/ },
  // The limit is inside the tool the test starts, and the tool names it in its answer: only that answer is the clock.
  { file: 'claude/hooks/tests/check-lock-guard.test.mjs', title: 'a real check (evidence.mjs) holds a lock this hook honours while the check runs', timing: /: Timed out/ },
  { file: 'claude/hooks/tests/remote-sync.test.mjs', title: 'two syncs started together both finish: the second waits for the first', timing: /another sync from this machine has run for 10 minutes/ },
  { file: 'claude/hooks/tests/remote-web.test.mjs', timing: /WEB-ERROR: HTTP \d+|WEB-DOWN: \S+ did not answer within \d+s/ },
  { file: 'claude/hooks/tests/review-store-lock-start-together.test.mjs', timing: /answers: false(?:,false){7}/ },
  { file: 'claude/skills/gate/tests/browser-start.test.mjs', title: 'no browser on this PC: the app is not started either; a running app given by --url is not started again', timing: /the app does not answer at/ },
  { file: 'claude/skills/gate/tests/notes-dir.test.mjs', title: 'two processes add pins at once and every pin is kept, each with its own round', timing: /ERR locked / },
  { file: 'claude/skills/gate/tests/proof-record-breaks.test.mjs', title: 'two processes write their breaks at the same time: every result is kept', timing: /RECORD_BUSY|record busy: another writer/ },
  { file: 'claude/skills/gate/tests/proof-record-breaks.test.mjs', title: 'a lock held by a live writer: the second writer waits for it and writes after', timing: /RECORD_BUSY|record busy: another writer/ },
  { file: 'claude/skills/gate/tests/ready-trusted.test.mjs', title: '[A3.1] the budget of the size and the time used: ready, next and the PR report show them; the setting wins', timing: /used 3[1-9] min|BUDGET REACHED: 3[1-9] of/ },
  { file: 'claude/skills/gate/tests/ready-trusted.test.mjs', title: '[A3.1] review: start keeps the task timer folder, so a later session still reads the time used', timing: /used 2[6-9] min/ },
  // The other process holds the lock for 1.2 to 1.5 s: on a busy machine that is over before the test starts to wait.
  { file: 'claude/skills/gate/tests/test-machine-lock.test.mjs', title: 'a test run waits while a proof holds the machine, and goes on when the proof ends', timing: /AssertionError[^\n]*: the check did not wait/ },
  { file: 'claude/skills/gate/tests/test-machine-lock.test.mjs', title: 'a proof waits while a test run holds the machine', timing: /AssertionError[^\n]*: the proof did not wait/ },
  // remote-preflight.sh runs with a 5 s wait there (2 s and 1 s in two tests), and the test stops it after 20 s. Until
  // 2026-12-04 one check of one test was named; three installs then failed on its exit code ("8 !== 0", "null !== 8").
  { file: 'claude/hooks/tests/remote-preflight.test.mjs' },
  ...inTool('claude/hooks/tests/install-only-what-needed.test.mjs',
    'the hook suite and the gate suite run at the same time'),
  ...inTool('claude/hooks/tests/install-suites-other-pc.test.mjs',
    'a proof that holds the other PC is waited for; one that stays past the wait is one line and both suites here',
    'a removal of the copy that hangs on the other PC ends after its limit, and the folder that stays is named'),
  // 2026-12-06: the fast path's tests wait, with a limit, for the background check to start or for a line of the next install.
  ...inTool('claude/hooks/tests/install-fast-path.test.mjs',
    '1. (owner 1, S4-S6) a release with no pass-or-stop file: the tests of the changed files run on the copy before any live write, the install ends with its suites still held, then wait and review close it',
    '8b. review keep while the check still runs: the "not finished" line, exit 0; the later wait closes it as kept with the RELEASES line',
    '9a. (owner 4, S1) a second install while the first one\'s check is held prints WAITING and writes nothing until it ends; then it installs',
    '9b. the first check was killed with its suites open: the second install says LAST INSTALL, runs it, then installs',
    '10. (owner 5) no other PC: the check says so, the gate suite starts only after the hook suite ended, and each run carries --test-concurrency=<concurrency-alone here> [waits 3 s on a clock to see that the gate suite did not start]',
    '12a. (S3) SANAD_INSTALL=whole: the FAST PATH not used line, both suites before the install ends, no .pending while they run; with the review still open the release waits for it, and review keep closes it',
    '13. a killed check is not a failed test: the installed files and .pending stay, no result line; wait runs it again and says KEPT; check on a closed release runs no suite again; an unknown name is exit 2',
    '13b. a killed check and two wait commands at once: only one of them runs the check again; both say KEPT'),
  ...inTool('claude/skills/gate/tests/browser-check.test.mjs',
    'a real run in the installed Edge or Chrome: loaded, console errors, failed requests, ticket lines and one screenshot per row'),
  ...inTool('claude/skills/gate/tests/browser-start.test.mjs',
    'review: a start that hangs ends at its limit; another address than the record, or a server error, is named at once'),
  ...inTool('claude/skills/gate/tests/evidence.test.mjs',
    'process timeout, spawn failure and output overflow cannot pass',
    'HTTP asserts expected rejection, code and persisted state and rejects false smoke success'),
  // 2026-12-09 (one PC is the default): the test waits for a child that was held to one core, with PowerShell's start time.
  ...inTool('claude/skills/gate/tests/last3-recheck-notes.test.mjs',
    'one PC: the hold the install uses reaches the process it names, and every process it starts after that'),
  ...inTool('claude/skills/gate/tests/notes-dir.test.mjs',
    'with a live lock the second writer waits; it never writes without the lock',
    'a lock left by a dead process is taken over; an unsigned or very old one only when it is old enough',
    'a killed writer leaves a whole file, a reader beside it never sees a part, and the next writer goes on'),
  ...inTool('claude/skills/gate/tests/pr-watch.test.mjs',
    'checks still pending at the time limit end as PENDING with their names',
    'a red check with another one still pending at the time limit ends as FAIL and names the pending one',
    'a draft whose only pending check is not an Actions run ends as DRAFT after three looks, exit 3',
    'on a draft, a red Actions check is reported without waiting for a check that has no run',
    'guard: a green list first seen at the time limit still gets its second look and ends PASS',
    'guard: a call that failed before the time limit is "could not ask", never NONE',
    'head changed while watching, time is out: not a PASS, exit 4 and it says the head changed',
    'head changed while watching, checks were green on the old commit: never PASS on the new head',
    'head changed while watching, a red check on the old commit: not a FAIL for the new head either',
    'a head change found just before the time limit ends as PENDING "head changed" (exit 4), not NONE',
    '1: a required check that is never listed stays pending until the time is out: exit 4',
    '1: names match exactly after trim, without case; --require may repeat and holds commas',
    '1: git config sanad.requiredChecks names the required checks (several values, commas inside); --require adds to it',
    'r3: a check name with a comma (a matrix job) can be required: from GitHub, from --require, from git config',
    'r5: a required check that is already skipped is said once, and is in the PENDING line',
    'r6: a required name that matches no listed check shows the real names, once at the first settled look and at the end',
    'r7: a draft with nothing passed and a required name not listed ends on the third look with the DRAFT line',
    'r3-1: a suite required by a ruleset that never started is never a PASS: PENDING, exit 4',
    'r3-1: a suite required by classic branch protection (contexts and checks) that never started is not a PASS',
    'r4-2: a requirement read at look 1 is kept when that source fails at later looks',
    'r4-3: the rules are asked with a page size of 100 and every page; names on a later page count',
    'f1: the required answer says pending while the list is green: keeps waiting, never a PASS'),
  ...inTool('claude/skills/gate/tests/pre-review-wait.test.mjs',
    'two runs started together execute each slow check once: the second waits and reads the answer',
    'must not change: a run on other code never waits for, or reads, the pass of the old code',
    'killing the first run lets the second run the check itself'),
  ...inTool('claude/skills/gate/tests/red-proof-resume.test.mjs',
    'one run past the time limit: that break is saved as timeout, never caught; the finished breaks are kept; NOT PROVED, exit 5'),
  ...inTool('claude/skills/gate/tests/red-proof-stuck-db.test.mjs',
    'a red run still going at twice the slowest finished red run is stopped as stuck, long before the time limit',
    'without two finished red runs there is no stuck stop: only the time limit stops a hang'),
  ...inTool('claude/skills/gate/tests/red-proof-u2.test.mjs',
    'U2-5: the run line of a caught break carries the tail; a proof killed after two caught breaks has left two tails'),
  ...inTool('claude/skills/gate/tests/red-proof.test.mjs',
    '--timeout-min: a run past the limit is stopped with its whole process tree and named as TIMEOUT; files restored',
    '--timeout-min with one --break: the file in the working folder comes back after the stop',
    '--break: SIGINT, SIGTERM and SIGBREAK stop the run, put the file back and end the run',
    'the log holds the green and old-code runs while a slow break still runs'),
  ...inTool('claude/skills/gate/tests/review-brief.test.mjs',
    'a failed size check is named in the brief'),
  ...inTool('claude/skills/gate/tests/small-faults.test.mjs',
    'problem 5: the proof log\'s first line names its test folder'),
  ...inTool('claude/skills/gate/tests/test-machine-lock.test.mjs',
    'a wait past its limit stops the run (null) and says so: it never runs beside the other side',
    'a lock file being written (not readable yet) is waited for, never removed; an old broken one is removed',
    'the command holds a side for a shell script: HELD, a proof waits, and the stop file lets the machine go',
    'the command stops with exit 3 and the reason when the other side stays past the wait, and never says HELD',
    'the command lets the machine go by itself after its hold seconds, and a wrong call is exit 2 with the usage'),
];
// The test files that stop a helper process (git, a hook, a script) after a limit. Any test of them can fail on that stop, so
// these failures are the clock there: the stop itself, or an exit code that is null because the process was stopped.
export const HELPER_LIMIT_FILES = [
  ...[
    'ask-decision.test.mjs', 'check-lock-guard.test.mjs', 'engines.test.mjs', 'guard-gaps.test.mjs', 'guard-nested.test.mjs',
    'install-fast-path.test.mjs', 'install-only-what-needed.test.mjs', 'install-suites-other-pc.test.mjs', 'native-runners.test.mjs', 'notes-go-on-hygiene.test.mjs', 'process-start.test.mjs', 'process.test.mjs',
    'publishing.test.mjs', 'push-guard-promise.test.mjs', 'push-lock.test.mjs', 'remote-busy-start.test.mjs', 'remote-preflight.test.mjs',
    'remote-web.test.mjs', 'review-notes.test.mjs', 'review-reuse-equivalence.test.mjs', 'review-reuse-record.test.mjs',
    'review-reuse-repair.test.mjs', 'session-start-behind.test.mjs', 'session-start-switches.test.mjs', 'stop-gate-environment.test.mjs',
    'stop-gate-lines-alone.test.mjs', 'stop-gate-once.test.mjs', 'stop-gate-promise.test.mjs', 'stop-gate-red-proof.test.mjs',
    'stop-gate-remote-tip.test.mjs', 'stop-gate-switch-other-folder.test.mjs', 'task-folder.test.mjs', 'timer-first-request.test.mjs', 'workflow-install-rollback.test.mjs',
    'workflow.test.js',
  ].map((n) => 'claude/hooks/tests/' + n),
  ...[
    'evidence.test.mjs', 'last3-recheck-notes.test.mjs', 'pr-watch.test.mjs', 'project-checks-other-pc.test.mjs', 'proof-record-identity.test.mjs', 'proof-select.test.mjs', 'real-walk.test.mjs',
    'red-proof-ambiguous.test.mjs', 'red-proof-changed-since.test.mjs', 'red-proof-check-plan.test.mjs', 'red-proof-named-tests.test.mjs',
    'red-proof-nothing.test.mjs', 'red-proof-old-red-facts.test.mjs', 'red-proof-one-run.test.mjs', 'red-proof-resume.test.mjs',
    'red-proof-run-record.test.mjs', 'red-proof-scripts.test.mjs', 'red-proof-stuck-db.test.mjs', 'red-proof-u2.test.mjs', 'red-proof-v1.test.mjs',
    'red-proof-warm-join.test.mjs', 'red-proof-z3.test.mjs', 'red-proof.test.mjs', 'review-brief.test.mjs', 'run-steps.test.mjs',
  ].map((n) => 'claude/skills/gate/tests/' + n),
];
export const HELPER_STOPPED = /\bspawn(?:Sync)? [^\n]* ETIMEDOUT\b|test timed out after \d+ms|Script execution timed out after \d+ms|Native probe must complete, not time out\.|gave no decision before the test stopped it|^\s*null !== \d+\s*$/m;

const norm = (f) => String(f || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
const isProof = (f) => PROOF_FILES.includes(f) || PROOF_PREFIXES.some((p) => f.startsWith(p));
const isReplay = (f) => REPLAY_PREFIXES.some((p) => f.startsWith(p));

/** What the change needs: { e2e: { run, why }, replay: { run, why }, onNoList: [...] }. */
export function decide(changedFiles) {
  const files = [...new Set((changedFiles || []).map(norm).filter(Boolean))];
  const always = files.filter((f) => ALWAYS_ALL.includes(f));
  const onNoList = files.filter((f) => !ALWAYS_ALL.includes(f) && !isProof(f) && !isReplay(f) && !NEITHER.some((re) => re.test(f)));
  if (!files.length) return { e2e: { run: true, why: 'no changed file was named, so every step runs' }, replay: { run: true, why: 'no changed file was named, so every step runs' }, onNoList };
  if (always.length) { const why = `${always[0]} changed, so every step runs`; return { e2e: { run: true, why }, replay: { run: true, why }, onNoList }; }
  if (onNoList.length) { const why = `${onNoList[0]} is on no list (${onNoList.length} such file(s)), so every step runs`; return { e2e: { run: true, why }, replay: { run: true, why }, onNoList }; }
  const proof = files.filter(isProof), replay = files.filter(isReplay);
  return {
    e2e: proof.length ? { run: true, why: `${proof[0]} is used by the proof or the test machine` } : { run: false, why: 'no changed file is used by the proof or the test machine' },
    replay: replay.length ? { run: true, why: `${replay[0]} is under hooks/ or read by the replay` } : { run: false, why: 'no changed file is under hooks/ or read by the replay' },
    onNoList,
  };
}

// The failing tests of a spec-reporter log: [{ file, title, text }], one per block of the "failing tests:" part, each
// from its `test at <file>:<line>:<col>` line and the `✖ <title> (<n>ms)` line under it. null when the part is missing,
// a failure has no such lines, or the count differs from the run's own `ℹ fail <n>` (review, batch b: a log cut short).
export function failingTests(log) {
  const text = String(log || '').replace(/\r\n/g, '\n');
  const at = text.indexOf('\n✖ failing tests:');
  if (at < 0) return null;
  const summary = [...text.matchAll(/^ℹ fail (\d+)\s*$/gm)].map((m) => Number(m[1]));
  if (summary.length !== 1 || !(summary[0] > 0)) return null;
  const part = text.slice(at + 1);
  const heads = (part.match(/^✖ /gm) || []).length - 1;   // the heading itself is one
  const blocks = part.split(/\n(?=test at )/).slice(1);
  const out = [];
  for (const b of blocks) {
    const m = /^test at (.+?):\d+:\d+\n✖ (.+?) \(\d+(?:\.\d+)?m?s\)\n/.exec(b);
    if (!m) return null;
    out.push({ file: m[1].replace(/\\/g, '/'), title: m[2], text: b });
  }
  if (!out.length || out.length !== heads || out.length !== summary[0]) return null;
  return out;
}

// The path of a failing test file in its suite's tests folder. The runner names it from the folder it runs in
// ("sub/x.test.mjs"); a path that holds a suite folder ("hooks/tests/x.test.mjs", an absolute one) is cut after it.
// Review (2026-12-08, Codex): the cut after the first "tests/" turned "checks/tests/basic.test.mjs" into "basic.test.mjs",
// another file, whose pass could keep a release. A path that starts with "tests/" was printed from the suite's own parent
// folder (skills/gate, hooks): that first folder is the suite's, and is cut too.
export function suiteFile(file) {
  const f = String(file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const m = /(?:^|\/)(?:claude\/)?(?:hooks|skills\/gate)\/tests\/(.+)$/.exec(f) || /^tests\/(.+)$/.exec(f);
  return m ? m[1] : f;
}

/** The files of a failed suite to run again alone, as paths in its tests folder, or null when any failure is real. */
export function retryFiles(log, suite) {
  const failed = failingTests(log);
  if (!failed) return null;
  const folder = suite === 'hooks' ? 'claude/hooks/tests/' : 'claude/skills/gate/tests/';
  const names = [];
  for (const f of failed) {
    const name = suiteFile(f.file);
    const clock = TIME_LIMIT_TESTS.some((t) => t.file === folder + name && (t.title === undefined || t.title === f.title) && (!t.timing || t.timing.test(f.text)));
    if (!clock && !(HELPER_LIMIT_FILES.includes(folder + name) && HELPER_STOPPED.test(f.text))) return null;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Every test file with a failing test in a suite's log, as paths in its tests folder, each once; null when the log does not
 * name each failure (failingTests). The background check runs each of them once more alone before it undoes a release
 * (2026-12-08, owner: "Before an undo, every failed test file runs once more alone; the undo happens only if it fails
 * again"); a failure the log does not name undoes the release, as before.
 */
export function failedFiles(log) {
  const failed = failingTests(log);
  if (!failed) return null;
  return [...new Set(failed.map((f) => suiteFile(f.file)))];
}

/**
 * Does the run of one file alone show a pass for each of its tests that failed in the suite? A skipped test is no pass.
 * Review (2026-12-08, Codex): two tests of a file may share a title; each failed one needs a pass of its own, and a title
 * that is skipped in the run alone is no pass, even when another test of that title passed.
 */
export function passedAlone(log, again, file) {
  const failed = (failingTests(log) || []).filter((f) => suiteFile(f.file) === file);
  const text = String(again || '').replace(/\r\n/g, '\n');
  const passed = new Map();
  for (const m of text.matchAll(/^ *✔ (.+?) \(\d+(?:\.\d+)?m?s\)$/gm)) passed.set(m[1], (passed.get(m[1]) || 0) + 1);
  const skipped = new Set([...text.matchAll(/^ *﹣ (.+?) \(\d+(?:\.\d+)?m?s\)/gm)].map((m) => m[1]));
  const need = new Map();
  for (const f of failed) need.set(f.title, (need.get(f.title) || 0) + 1);
  return failed.length > 0 && [...need].every(([title, n]) => (passed.get(title) || 0) >= n && !skipped.has(title));
}

/** The --test-concurrency of a suite when both run at once: the hook suite gets 2 slots, the gate suite the rest. */
export function concurrency(suite, cores) {
  const n = Math.max(2, Number.isFinite(cores) && cores > 0 ? Math.floor(cores) : 4);
  return suite === 'hooks' ? 2 : Math.max(1, n - 2);
}

/**
 * The --test-concurrency of a suite that is alone on its PC (2026-12-04, owner: with another PC set, "the gate group runs
 * there and the hook group runs here, at the same time ... This PC must stay usable while it runs: the hook group uses at
 * most half the cores"). `here`: the hook suite on the PC the user works on. A test slot is not one core: a test file
 * starts git, node and bash, and the virus scanner reads each. Measured that day on 16 cores: 8 slots kept 14 cores busy,
 * 4 slots 10, 3 slots 8. So a fifth of the cores, as slots, keeps about half of them busy. `there`: the gate suite on the
 * other PC, which keeps 2 cores free.
 */
export function concurrencyAlone(where, cores) {
  const n = Math.max(1, Number.isFinite(cores) && cores > 0 ? Math.floor(cores) : 4);
  return where === 'here' ? Math.max(1, Math.floor(n / 5)) : Math.max(1, n - 2);
}

// 2026-12-04 (owner: "everything heavy runs on the other PC"): with a test machine set, both suites run before the first
// live write, on a copy of the files this PC will hold after the install (scripts/remote/remote-suites.sh): the gate suite
// on the other PC, the hook suite here. These test files run once more on THIS PC after the write: outside a copied tree
// each reads what is installed on the machine it runs on (the Codex roles in ~/.codex, the mirrors in ~/.agents/skills,
// the installed rule and agent files), and a copy cannot show that the write itself went right.
// hooks/tests/install-suites-other-pc.test.mjs reads both suites and names a file that is missing here.
export const RUN_HERE_FILES = [
  ...['engines.test.mjs', 'grade-first-text.test.mjs', 'one-home.test.mjs', 'skills.test.js'].map((n) => 'claude/hooks/tests/' + n),
  ...['bad-data-source.test.mjs', 'design-before-code.test.mjs', 'small-both-engines.test.mjs'].map((n) => 'claude/skills/gate/tests/' + n),
];

/**
 * The test file of each skipped test, from a skipped-files report (scripts/remote/skipped-files.mjs: the runner itself
 * names the file). null when the report is not whole: no END line, a line that names no file, or another number of lines
 * than END says.
 */
export function skippedFiles(report) {
  const lines = String(report || '').replace(/\r\n/g, '\n').split('\n').filter(Boolean);
  const end = lines.length ? /^END\t(\d+)$/.exec(lines[lines.length - 1]) : null;
  const files = lines.slice(0, -1).map((l) => /^S\t(.+)$/.exec(l));
  if (!end || files.some((m) => !m) || Number(end[1]) !== files.length) return null;
  return files.map((m) => m[1]);
}

/**
 * The test files of one suite that run on this PC after the write, when the suite ran before it on the copied tree: the
 * listed ones, every file with a test that run skipped, and every file that reported no test (on the other PC a tool may
 * be missing; a test that did not run is not lost: its file runs here, as it did before). `all` when the files of the
 * skipped tests are not known for sure: the whole suite then runs here.
 * 2026-12-04 (review): the file comes from the runner (`report`), not from a search for the test's title: a title built
 * from two strings was found in another file, and the real test never ran.
 * `log`: the spec log of the run; `report`: its skipped-files report; `names`: the installed test files of the suite.
 */
export function runHere(suite, log, report, names) {
  const folder = suite === 'hooks' ? 'claude/hooks/tests/' : 'claude/skills/gate/tests/';
  const all = (why) => ({ all: true, files: [], why });
  if (names.some((f) => /[^\w./-]/.test(f))) return all('a test file name holds a space or a sign the command line cannot carry');
  const files = new Set(RUN_HERE_FILES.filter((f) => f.startsWith(folder)).map((f) => f.slice(folder.length)).filter((f) => names.includes(f)));
  const said = [...String(log || '').replace(/\r\n/g, '\n').matchAll(/^ℹ skipped (\d+)\s*$/gm)].map((m) => Number(m[1]));
  if (said.length !== 1) return all('the log of the run before the write does not say once how many tests were skipped');
  const skipped = skippedFiles(report);
  if (!skipped) return all('the list of the tests skipped before the write is missing or was cut short');
  // A skipped group is one more line and no test in the count, so the list may be longer than the count, never shorter.
  if (skipped.length < said[0]) return all(`the run before the write skipped ${said[0]} test(s) and named the file of ${skipped.length}`);
  for (const f of skipped) {
    if (!names.includes(f)) return all(`a test was skipped before the write in a file that is not installed: ${f}`);
    files.add(f);
  }
  return { all: false, files: [...files].sort() };
}

// The files `node --test` runs in a tests folder, in every folder below it.
const isTestFile = (f) => /(?:^|\/)(?:test|test-[^/]+|[^/]+[._-]test)\.[cm]?js$/.test(f);
function testFiles(dir) {
  return fs.readdirSync(dir, { recursive: true }).map((entry) => String(entry).replace(/\\/g, '/'))
    .filter((f) => isTestFile(f) && !f.split('/').includes('node_modules') && fs.statSync(dir + '/' + f).isFile());
}

// 2026-12-05 (owner): "3. A change that touches a pass-or-stop file (anything under hooks/, the proof tools, pre-review,
// evidence, the size check, the "ready" check, the installer itself) keeps one review by the other engine before the
// install. Its full test groups still run in the background after it." A file under these folders is a pass-or-stop file.
export const REVIEW_FIRST_PREFIXES = ['claude/hooks/', 'claude/scripts/', 'claude/skills/gate/scripts/'];
// The gate scripts that only print or prepare, and that no other gate script loads: a change to one of them passes or stops
// nothing, so its review comes after the install (base names in claude/skills/gate/scripts/).
export const PRINTS_ONLY = ['breaks.mjs', 'guard-score.mjs', 'lines.mjs', 'review-score.mjs', 'reviewer-test.mjs'];
const isPrintsOnly = (f) => f.startsWith(GATE) && PRINTS_ONLY.includes(f.slice(GATE.length));

/**
 * Does the other engine read the release before the install? { first, why }. First for a pass-or-stop file (a file under
 * REVIEW_FIRST_PREFIXES that is not on PRINTS_ONLY), for a file on no list (decide().onNoList: when unsure, the review comes
 * first), and when no file is named.
 */
export function reviewFirst(changedFiles) {
  const files = [...new Set((changedFiles || []).map(norm).filter(Boolean))];
  if (!files.length) return { first: true, why: 'no changed file was named, so the review comes first' };
  const stops = files.filter((f) => REVIEW_FIRST_PREFIXES.some((p) => f.startsWith(p)) && !isPrintsOnly(f));
  if (stops.length) return { first: true, why: `${stops[0]} is a pass-or-stop file (${stops.length} such file(s) in this release)` };
  const { onNoList } = decide(files);
  if (onNoList.length) return { first: true, why: `${onNoList[0]} is on no list (${onNoList.length} such file(s)), so the review comes first` };
  return { first: false, why: 'no changed file is a pass-or-stop file' };
}

// The hook test that keeps TIME_LIMIT_TESTS and HELPER_LIMIT_FILES equal to the timed tests of both suites: it runs before
// every write, so a change that adds a timed test without its entry stops before the install.
export const ALWAYS_BEFORE = { hooks: ['time-limit-list.test.mjs'], gate: [] };

/**
 * The test files of each suite that run before the write on the fast path: the test files this change added or edited, plus
 * ALWAYS_BEFORE. Every other test runs after the write, in the background check, which undoes the release when one fails.
 * 2026-12-08 (owner): "before the write, the installer runs only the test files this change added or edited, plus
 * time-limit-list.test.mjs; every other test runs after the write, in the background check". Until then a test file also
 * ran before the write when its text held the base name of a changed file: an install of 22 changed files ran 1,300 tests
 * on this PC for 55 minutes before it wrote a file, twice.
 * `suites`: { hooks: [{ name }], gate: [...] }, every test file of the tree (name: its path in its tests folder). A removed
 * test file is not in the tree, so it is not named. null when a test file name holds a sign the command line cannot carry
 * (as in runHere).
 */
export function changedTests(changedFiles, suites) {
  const files = new Set((changedFiles || []).map(norm).filter(Boolean));
  const folders = { hooks: 'claude/hooks/tests/', gate: 'claude/skills/gate/tests/' };
  const tests = { hooks: (suites && suites.hooks) || [], gate: (suites && suites.gate) || [] };
  if ([...tests.hooks, ...tests.gate].some((t) => /[^\w./-]/.test(String(t.name)))) return null;
  const out = { hooks: [], gate: [] };
  for (const suite of ['hooks', 'gate']) {
    out[suite] = tests[suite].map((t) => String(t.name))
      .filter((name) => files.has(folders[suite] + name) || ALWAYS_BEFORE[suite].includes(name)).sort();
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === fs.realpathSync(process.argv[1]).toLowerCase()) {
  const [cmd, a, b, c, d] = process.argv.slice(2);
  try {
    if (cmd === 'decide') {
      const d = decide(fs.readFileSync(a, 'utf8').split('\n'));
      process.stdout.write(`E2E=${d.e2e.run ? 'run' : 'skip'}\t${d.e2e.why}\nREPLAY=${d.replay.run ? 'run' : 'skip'}\t${d.replay.why}\n`);
    } else if (cmd === 'retry') {
      const r = retryFiles(fs.readFileSync(a, 'utf8'), b);
      process.stdout.write(r ? r.join('\n') + '\n' : 'NONE\n');
    } else if (cmd === 'failed-files') {
      const r = failedFiles(fs.readFileSync(a, 'utf8'));
      process.stdout.write(r ? r.join('\n') + '\n' : 'NONE\n');
    } else if (cmd === 'passed-alone') {
      process.exitCode = passedAlone(fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8'), c) ? 0 : 1;
    } else if (cmd === 'concurrency') {
      process.stdout.write(String(concurrency(a, b ? Number(b) : (os.availableParallelism ? os.availableParallelism() : os.cpus().length))) + '\n');
    } else if (cmd === 'concurrency-alone') {
      if (a !== 'here' && a !== 'there') throw new Error('concurrency-alone needs here or there');
      // 2026-12-09 (one PC is the default): the slots of a suite alone here are a fifth of ALL this PC's cores, as measured
      // on 2026-12-04; a check held to half of them (cores.mjs) sees only those, and would get too few slots to fill them.
      // Review by Codex (2026-12-09, note 15): the other PC is never held by Sanad, so there the cores it may use count, as
      // before (a runner given 4 of its 32 cores gets 2 slots, not 30).
      const usable = os.availableParallelism ? os.availableParallelism() : os.cpus().length || 4;
      process.stdout.write(String(concurrencyAlone(a, b ? Number(b) : a === 'here' ? os.cpus().length || usable : usable)) + '\n');
    } else if (cmd === 'run-here') {
      if (a !== 'hooks' && a !== 'gate') throw new Error('run-here needs hooks or gate');
      let report = ''; try { report = fs.readFileSync(c, 'utf8'); } catch { /* no report: the whole suite */ }
      const r = runHere(a, fs.readFileSync(b, 'utf8'), report, testFiles(d));
      if (r.all) process.stderr.write(`install-lists: the whole ${a} suite runs here: ${r.why}\n`);
      process.stdout.write(r.all ? '*\n' : r.files.map((f) => f + '\n').join(''));
    } else if (cmd === 'review-first') {
      const r = reviewFirst(fs.readFileSync(a, 'utf8').split('\n'));
      process.stdout.write(`REVIEW=${r.first ? 'first' : 'after'}\t${r.why}\n`);
    } else if (cmd === 'changed-tests') {
      if (!a || !b) throw new Error('changed-tests needs <changed list file> <tree root>');
      const listed = fs.readFileSync(a, 'utf8').split('\n');
      const suites = {};
      for (const [suite, rel] of [['hooks', 'claude/hooks/tests'], ['gate', 'claude/skills/gate/tests']]) {
        suites[suite] = testFiles(b + '/' + rel).map((name) => ({ name }));
      }
      const r = changedTests(listed, suites);
      if (!r) throw new Error('a test file name holds a space or a sign the command line cannot carry');
      const found = [...r.hooks.map((f) => `hooks\t${f}`), ...r.gate.map((f) => `gate\t${f}`)];
      process.stdout.write(found.map((l) => l + '\n').join('') + `END\t${found.length}\n`);
    } else { process.stderr.write('usage: install-lists.mjs decide <file> | retry <log> <hooks|gate> | failed-files <log> | passed-alone <log> <again log> <test file> | concurrency <hooks|gate> [<cores>] | concurrency-alone <here|there> [<cores>] | run-here <hooks|gate> <log> <skipped-files report> <tests folder> | review-first <file> | changed-tests <file> <tree root>\n'); process.exitCode = 2; }
  } catch (e) { process.stderr.write('install-lists: ' + String(e && e.message) + '\n'); process.exitCode = 2; }
}
