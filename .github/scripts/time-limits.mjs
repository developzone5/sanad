#!/usr/bin/env node
// time-limits.mjs — the tests with a wall-clock limit, and how CI judges a suite that failed only in them.
//
// 2026-12-10 (owner, plugin PR, Part 4): "Tests with a time limit run on GitHub only." Each test on TIME_LIMIT_TESTS is
// skipped unless GITHUB_ACTIONS is "true" (a `skip` option on the test itself); hooks/tests/time-limit-list.test.mjs keeps
// this list equal to the timed tests of both suites and checks that each one carries that skip. On GitHub a suite that
// failed only in those tests, or only in a helper stopped at its limit (HELPER_LIMIT_FILES), runs their files again,
// alone, and each must pass there (run-suite.mjs). Any other failing test fails the step.
// The list and its rules came from scripts/install-lists.mjs, which went with the installer; paths are now the plugin's
// own (hooks/tests/..., skills/gate/tests/...).
//
//   timing   the words of the time limit's own assertion (a measured time over its bound, or a tool's own timeout words):
//            only that failure is the clock and runs the file again alone; any other failure of the test is real.
//   (none)   the limit is inside the tool or the wait the test starts. 2026-12-16 (Codex review PR 113, family 14, round 2):
//            only the clock's own words run it again (HELPER_STOPPED: the runner's or a child's timeout); a lock error, a
//            crash or a signal never does.
//   no title every test of the file runs under such a limit.
// Codex check fcores (family 14): the `TIME LIMIT: <ms> ms > <bound> ms` line of a measured bound was the clock in any
// test, also inside captured output. It is now the clock only on its own test's entry (`measured`): that test's own
// words before it and its own bound, or the runner's or a child's timeout.
const inTool = (file, ...titles) => titles.map((title) => ({ file, title }));
const STOPPED = /\bspawn(?:Sync)? [^\n]* ETIMEDOUT\b|test timed out after \d+ms|Script execution timed out after \d+ms|gave no decision before the test stopped it/m;
const measured = (words, bound) => new RegExp(`^\\s*AssertionError \\[ERR_ASSERTION\\]: ${words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: TIME LIMIT: \\d+ ms > ${bound} ms$|${STOPPED.source}`, 'm');
export const TIME_LIMIT_TESTS = [
  { file: 'skills/gate/tests/sanad.test.mjs', title: 'next stays quick on a repository with 1,500 untracked files: few git starts, little time beside them, and no proof read', timing: /AssertionError[^\n]*: next took \d+ ms/ },
  { file: 'skills/gate/tests/change-set.test.mjs', title: 'a folder with 1,500 untracked files: a FOREIGN? answer in under 2 seconds that names the folder once', timing: /AssertionError[^\n]*: took \d+ ms/ },
  // 2026-12-16 (family 14, round 2): only an upper bound of measured time is the clock; "at about 1 s" fails low too, and
  // "printed long before" fails with no line printed at all (undefined).
  { file: 'skills/gate/tests/pre-review-stream.test.mjs', title: 'three checks of 0.1 s, 1 s and 3 s print their lines at those times, and the summary comes last', timing: /AssertionError[^\n]*: the 0\.1 s check is printed when it ends, not with the slow ones: \d+ ms/ },
  { file: 'skills/gate/tests/pre-review-stream.test.mjs', title: 'an instant failure is printed at once, with its lines, while a slow check still runs', timing: /AssertionError[^\n]*: printed long before the slow check ends: \{/ },
  { file: 'skills/gate/tests/test-machine-lock.test.mjs', title: 'two proofs share the machine (the server\'s and the page\'s), and another host is never waited for', timing: /AssertionError[^\n]*: (?:a second proof waited|a check on another host waited)/ },
  { file: 'hooks/tests/scan-incremental.test.mjs', title: 'a large transcript is read in pieces and a later call reads only the new part fast', timing: /AssertionError[^\n]*: a later call took \d+(?:\.\d+)? ms/ },
  { file: 'hooks/tests/guard-gaps.test.mjs', title: 'F4: an unreadable remote or an oversized outgoing set denies within the deadline', timing: /AssertionError[^\n]*: decision arrives before the hook timeout/ },
  { file: 'hooks/tests/guard-nested.test.mjs', title: 'H1 guards: everyday remote and here-document commands stay allowed', timing: /AssertionError[^\n]*: does not hang: \d+ ms/ },
  { file: 'hooks/tests/note-block.test.mjs', title: 'the reader never hangs: a line of 10,000 spaces and other long lines are read in under 100 ms', timing: /AssertionError[^\n]*: [^\n]+: \d+\.\d ms/ },
  { file: 'hooks/tests/r165-read2-comments-inside.test.mjs', title: 'a command of 100,000 characters is judged long before the hooks\' own limit', timing: /AssertionError[^\n]*: [^\n]+: took \d+ ms/ },
  { file: 'hooks/tests/r165-read3-long-command.test.mjs', title: '100,000 characters of functions, blocks or variables are judged long before the hooks\' own limit', timing: /AssertionError[^\n]*: [^\n]+: took \d+ ms/ },
  { file: 'hooks/tests/r165-read2-config-speed.test.mjs', title: 'a line of 100,000 characters is read in one pass', timing: /AssertionError[^\n]*: [^\n]+: took \d+ ms/ },
  { file: 'hooks/tests/remote-sync.test.mjs', title: 'a lock left by a sync that is gone is taken over at once', timing: /AssertionError[^\n]*: no long wait for a process that is gone/ },
  { file: 'hooks/tests/review-store-lock.test.mjs', title: 'eight processes write eight records at once: every acknowledged one is readable' },
  { file: 'skills/gate/tests/note-check.test.mjs', title: 'one very long line in the answer is read fast, and a verdict on a long line still counts', timing: /AssertionError[^\n]*: three long lines read in \d+ ms/ },
  { file: 'skills/gate/tests/pre-review.test.mjs', title: 'a folder with 1,500 untracked files: one failed check with the FOREIGN? line, in under 5 seconds, and no other check starts', timing: /AssertionError[^\n]*: it took \d+ ms/ },
  { file: 'skills/gate/tests/proof-record-breaks.test.mjs', title: 'a writer killed between the temp file and the rename: the record reads as before and the next writer goes on at once', timing: /AssertionError[^\n]*: the lock of a writer that is gone is taken over at once/ },
  { file: 'skills/gate/tests/sanad-timer.test.mjs', title: 'request starts the new timer itself: named after --repo, the active one, and report reads it', timing: /falsy value:\s+assert\.ok\(Math\.abs\(Date\.now\(\) - first\.at\.getTime\(\)\) < 60000\)/ },
  { file: 'skills/gate/tests/size-check.test.mjs', title: '2026-11-19: 1,500 untracked files end the run with the FOREIGN? line in under 5 seconds, nothing sized', timing: /AssertionError[^\n]*: took \d+ ms/ },
  { file: 'skills/gate/tests/test-machine-lock.test.mjs', title: 'the file of a process that has ended is taken over at once, and an old broken file too', timing: /falsy value:\s+assert\.ok\(Date\.now\(\) - start < 1000\)/ },
  // The limit is inside the tool the test starts, and the tool names it in its answer: only that answer is the clock.
  { file: 'hooks/tests/check-lock-guard.test.mjs', title: 'a real check (evidence.mjs) holds a lock this hook honours while the check runs', timing: /: Timed out/ },
  { file: 'hooks/tests/remote-sync.test.mjs', title: 'two syncs started together both finish: the second waits for the first', timing: /another sync from this machine has run for 10 minutes/ },
  // Only the tests that wait for the web server to answer (review 2026-12-10, Codex note 15: the other tests of the file
  // stop before that wait and run everywhere).
  ...['start brings the app up in one step; a second start and a stop end only what this script started',
    'only the empty 200 response makes the configured check path ready after 500 and 404',
    'a redirect on the default path is ready',
    'a persistent HTTP error prints the last code and logs, and stops the link and server',
  ].map((title) => ({ file: 'hooks/tests/remote-web.test.mjs', title, timing: /WEB-DOWN: \S+ did not answer within \d+s/ })),
  { file: 'hooks/tests/review-store-lock-start-together.test.mjs' },
  { file: 'skills/gate/tests/browser-start.test.mjs', title: 'no browser on this PC: the app is not started either; a running app given by --url is not started again' },
  { file: 'skills/gate/tests/notes-dir.test.mjs', title: 'two processes add pins at once and every pin is kept, each with its own round' },
  { file: 'skills/gate/tests/proof-record-breaks.test.mjs', title: 'two processes write their breaks at the same time: every result is kept' },
  { file: 'skills/gate/tests/proof-record-breaks.test.mjs', title: 'a lock held by a live writer: the second writer waits for it and writes after' },
  { file: 'skills/gate/tests/ready-trusted.test.mjs', title: '[A3.1] the budget of the size and the time used: ready, next and the PR report show them; the setting wins', timing: /used 3[1-9] min/ },
  { file: 'skills/gate/tests/ready-trusted.test.mjs', title: '[A3.1] review: start keeps the task timer folder, so a later session still reads the time used', timing: /used 2[6-9] min/ },
  // The other process holds the lock for 1.2 to 1.5 s: on a busy machine that is over before the test starts to wait.
  { file: 'skills/gate/tests/test-machine-lock.test.mjs', title: 'a test run waits while a proof holds the machine, and goes on when the proof ends' },
  { file: 'skills/gate/tests/test-machine-lock.test.mjs', title: 'a proof waits while a test run holds the machine' },
  // remote-preflight.sh runs with a 5 s wait there (2 s and 1 s in two tests), and the test stops it after 20 s.
  { file: 'hooks/tests/remote-preflight.test.mjs' },
  ...inTool('skills/gate/tests/browser-check.test.mjs',
    'a real run in the installed Edge or Chrome: loaded, console errors, failed requests, ticket lines and one screenshot per row'),
  ...inTool('skills/gate/tests/browser-start.test.mjs',
    'review: a start that hangs ends at its limit; another address than the record, or a server error, is named at once'),
  ...inTool('skills/gate/tests/evidence.test.mjs',
    'process timeout, spawn failure and output overflow cannot pass',
    'HTTP asserts expected rejection, code and persisted state and rejects false smoke success'),
  ...inTool('skills/gate/tests/notes-dir.test.mjs',
    'with a live lock the second writer waits; it never writes without the lock',
    'a killed writer leaves a whole file, a reader beside it never sees a part, and the next writer goes on'),
  { file: 'skills/gate/tests/notes-dir.test.mjs', title: 'a lock left by a dead process is taken over; an unsigned or very old one only when it is old enough', timing: measured('no wait for a writer that is gone', 1500) },
  ...inTool('skills/gate/tests/pr-watch.test.mjs',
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
  ...inTool('skills/gate/tests/pre-review-wait.test.mjs',
    'two runs started together execute each slow check once: the second waits and reads the answer',
    'must not change: a run on other code never waits for, or reads, the pass of the old code',
    'killing the first run lets the second run the check itself'),
  // A test of the fixture's own 20 ms limit (a 400 ms wait that must time out): red-proof must read it as a timeout.
  ...inTool('skills/gate/tests/pr1-red-proof-node-test.test.mjs',
    '[N9] node\'s reports are read: suites, escaped titles, kinds; a failing suite or parent test is no test'),
  // PR 2 (owner, one heavy job at a time; checks start together): waits on this PC's lock and steps that run at once.
  ...inTool('skills/gate/tests/pr2-proof-machine-lock.test.mjs',
    'a hold of this PC alone waits for a run of its own side; a two-sided hold does not',
    'a proof waits for a check on this PC, and goes on once the check ends',
    'a process the holder started goes on at once; a named holder without a live lock file does not count',
    'two holds in one process take this PC in turn: the second waits for the first release'),
  ...inTool('skills/gate/tests/pr2-codex-lock-round-timer.test.mjs',
    '[codex 110 F13] two local builds started together by one process run one at a time on this PC'),
  ...inTool('skills/gate/tests/pr2-proof-heavy-jobs.test.mjs',
    'red-proof --warm waits while a test run holds this PC (one PC, no second PC), then warms'),
  ...inTool('skills/gate/tests/pr2-review-lock.test.mjs',
    'F2: a build in pre-review waits while a proof holds this PC, and runs once it ends',
    'F2: test-machine-lock.mjs run waits while another heavy job holds this PC'),
  ...inTool('skills/gate/tests/pr2-steps-together.test.mjs',
    '[D1] the round starts the checks, the proof and the tests at once, and prints each step whole'),
  // PR 3 (owner, item 6): the sign-in check of a page that holds no form waits its own short limit.
  ...inTool('skills/gate/tests/pr3-browser-login.test.mjs',
    'a wrong password with a found form: the row says "sign-in not proven"'),
  ...inTool('skills/gate/tests/red-proof-resume.test.mjs',
    'one run past the time limit: that break is saved as timeout, never caught; the finished breaks are kept; NOT PROVED, exit 5'),
  { file: 'skills/gate/tests/red-proof-stuck-db.test.mjs', title: 'a red run still going at twice the slowest finished red run is stopped as stuck, long before the time limit', timing: measured('stopped as stuck, before the 60 s limit', 55000) },
  ...inTool('skills/gate/tests/red-proof-stuck-db.test.mjs',
    'without two finished red runs there is no stuck stop: only the time limit stops a hang'),
  ...inTool('skills/gate/tests/red-proof-u2.test.mjs',
    'U2-5: the run line of a caught break carries the tail; a proof killed after two caught breaks has left two tails'),
  ...inTool('skills/gate/tests/red-proof.test.mjs',
    '--timeout-min: a run past the limit is stopped with its whole process tree and named as TIMEOUT; files restored',
    '--timeout-min with one --break: the file in the working folder comes back after the stop',
    '--break: SIGINT, SIGTERM and SIGBREAK stop the run, put the file back and end the run',
    'the log holds the green and old-code runs while a slow break still runs'),
  ...inTool('skills/gate/tests/review-brief.test.mjs',
    'a failed size check is named in the brief'),
  ...inTool('skills/gate/tests/small-faults.test.mjs',
    'problem 5: the proof log\'s first line names its test folder'),
  ...inTool('skills/gate/tests/test-machine-lock.test.mjs',
    'a wait past its limit stops the run (null) and says so: it never runs beside the other side',
    'a lock file being written (not readable yet) is waited for, never removed; an old broken one is removed'),
  // 2026-12-11 (owner, any machine): detect stops a command at --timeout-min; a slow runner can cross it first.
  { file: 'skills/gate/tests/project.test.mjs', title: 'detect: a command that runs past the time limit is stopped with what it started, and the next one is tried', timing: measured('the run did not wait for the hanging command', 60000) },
  // 2026-12-11 (owner, any machine): the edit must land in the second of the commit; a slow runner can miss that second.
  ...inTool('skills/gate/tests/proof-record-breaks.test.mjs',
    'a same-size edit in the second of the commit is seen after that second has passed, by every tree builder'),
  // 2026-12-12 (Codex re-check PR 110 N16): add and close try the backlog lock once (waitMs 0) while the test holds it.
  ...inTool('skills/gate/tests/pr2-r2-backlog.test.mjs',
    '[r2 110 N16] add and close wait for the same lock: while another run holds it, neither writes'),
  // 2026-12-16 (Codex review PR 113, families 16 and 17): three preflight runs, each under the fixture's 90 s limit per
  // script (v15-fix-remote-fixture.mjs) with a 5 s wait for the database; about 49 s on a slow PC, 3 s on a quiet one.
  { file: 'skills/gate/tests/v15-fix-remote-services.test.mjs', title: '[r2 preflight:288-292] only a complete inspection of exactly the recorded container counts: another container (ID prefix), a failed ssh or a short answer refuses and starts nothing', timing: STOPPED },
  // 2026-12-16 (Codex review PR 113, family 11): a hold under the parent's mark waits at most 2 s, and the check's command
  // is stopped at 3 s.
  { file: 'skills/gate/tests/v15-fix-process-stop.test.mjs', title: 'C9: a process that inherits this PC\'s hold writes its own live lock file while it holds, and hands its own mark on' },
  // Round 4 (fred family 11): the test waits up to 60 s for the three held processes; a wait that runs out is no certain
  // clock (a crash gives the same), so only the runner's or a child's own timeout runs it again.
  { file: 'skills/gate/tests/v15-fix-fred-red-proof.test.mjs', title: '[fred family 11, red-proof:2795/2796] a stop ends a worker in its own process group and puts back the kept copy\'s file', timing: STOPPED },
  { file: 'skills/gate/tests/v15-fix-process-stop.test.mjs', title: 'C11, C10: a timeout stops the whole tree of the command, and this PC is freed only once it is gone' },
  // 2026-12-16 (Codex review PR 113, family 19): about 70 s on a slow PC; the hook's scan limit is raised to 300 s there.
  { file: 'hooks/tests/v15-fix-commit-identity.test.mjs', title: '[19] a commit made as the snapshot identity by any route is refused at push (the push reads the commit objects)',
    timing: /the 300 s scan limit was reached/ },
  // 2026-12-16 (Codex review PR 113, family 31): 55 s and 29 s on a slow PC, with no limit of their own.
  ...inTool('skills/gate/tests/v15-fix-recheck-callers.test.mjs',
    '[family 31] the recheck after an early round launches the same seats as that round, the other engine included, on the whole diff since the early pin',
    '[family 31 r2] after an early Big round of four reviewers (a Codex task), the recheck keeps four: its own fresh eyes too'),
  // 2026-12-17 (item 1 after 1.6.0): the check's command is stopped at 4 s; the held run waits at most 20 s for this PC.
  ...inTool('skills/gate/tests/v161-win-job.test.mjs',
    'evidence: a timeout ends a helper whose parent had already ended (taskkill /T cannot reach it)',
    'the held run (`test-machine-lock.mjs run --`): a helper the command leaves behind is gone when it returns'),
  { file: 'skills/gate/tests/v161-win-job.test.mjs', title: '[CI PR 115] a boxed run costs under 0.5 s more than a run with no box (the number is printed)', timing: /AssertionError[^\n]*: \d+ ms more per run/ },
  // 2026-12-22 (1.6.5): the limit is in the tool or the wait the test starts (the browser rows' wait for a text, a proof's
  // own time limit per run, a second hold's wait for the machine, a command's timeout there). Three of the browser tests
  // also assert how long a row took: only those words are the clock.
  { file: 'skills/gate/tests/r165-browser-waits.test.mjs', title: 'texts that never come are "not seen", and all texts of the row share one limit', timing: /AssertionError[^\n]*: one limit of 3 s for the row, not one per text: the row took \d+ ms/ },
  { file: 'skills/gate/tests/r165-browser-waits.test.mjs', title: 'signed out, an open event stream does not lengthen the watch', timing: /AssertionError[^\n]*: two pages of 5 s each were watched: \d+ ms/ },
  { file: 'skills/gate/tests/r165-browser-waits.test.mjs', title: 'a page that is sent on late: the address is read again, and a text seen on another page does not count', timing: /AssertionError[^\n]*: the row waited for texts on a page that is not its own: \d+ ms/ },
  ...inTool('skills/gate/tests/r165-browser-waits.test.mjs',
    'any shown copy of a text counts: a hidden first copy before a shown second one; hidden copies alone do not'),
  ...inTool('skills/gate/tests/r165-fewer-connections.test.mjs',
    '[1.6.5 fewer connections] real: a check there in one connection, its exit code its own, and what it started has ended'),
  ...inTool('skills/gate/tests/r165-fix-old-failures.test.mjs',
    '[1.6.5 B11] a hold added to a live one still waits for a kept lock (control)'),
  ...inTool('skills/gate/tests/r165-fix-retry.test.mjs',
    '[A5] a run again on edited code: nothing is proved, nothing is saved, and the proof fails',
    '[A5] an edit during a first run, with no run again: the same, and the other run is stopped',
    '[A5] control: a document edited while the proof runs changes no code, so the runs again count',
    '[A9] a .NET break proof without green on the test machine: the database\'s one "ready" holds for the runs again',
    '[A10] eight copies asked, six breaks resumed, two run together and time out: they run again one at a time',
    '[A10] the worker count is the machine\'s cores over the runs that really go side by side, and the width said is the halved one'),
  ...inTool('skills/gate/tests/r165-read3-one-code.test.mjs',
    'four run together, one does not finish and runs again alone: no width is said to save'),
  ...inTool('skills/gate/tests/r165-proof-width.test.mjs',
    '[1.6.5 item 2b] a run that timed out beside another runs again at half the width; only then is the proof judged',
    '[1.6.5 item 2b] a run that times out alone (width 1) is TIMEOUT, with no run again',
    '[1.6.5 item 2c] the width that finished clean on this PC starts the next proof of the command; a typed --parallel wins'),
];
// The test files that stop a helper process (git, a hook, a script) after a limit. Any test of them can fail on that stop, so
// these failures are the clock there: the stop itself, named by the runner or the test as a timeout (a measured bound's
// `TIME LIMIT:` line only on its own entry). An exit code that is null is no clock (family 14, round 2): a crash has it too.
// These run everywhere (the limit only stops a hang); CI runs a file again alone when only such a stop failed it.
export const HELPER_LIMIT_FILES = [
  ...[
    'ask-decision.test.mjs', 'check-lock-guard.test.mjs', 'guard-gaps.test.mjs', 'guard-nested.test.mjs', 'heartbeat.test.mjs',
    'machine-check.test.mjs', 'native-runners.test.mjs', 'notes-go-on-hygiene.test.mjs', 'pr1-draft-pr-evidence.test.mjs', 'pr1-lock-guard-off.test.mjs',
    'pr1-meant-to-fail.test.mjs', 'pr1-sanad-off.test.mjs', 'pr1-second-pc-scripts.test.mjs', 'pr1-session-start-lines.test.mjs', 'pr2-retired-settings.test.mjs', 'pr3-welcome-codex-optional.test.mjs', 'process.test.mjs',
    'publishing.test.mjs', 'push-guard-promise.test.mjs', 'push-lock.test.mjs', 'remote-busy-start.test.mjs', 'remote-preflight.test.mjs',
    'remote-web.test.mjs', 'review-notes.test.mjs', 'review-reuse-equivalence.test.mjs', 'review-reuse-record.test.mjs',
    'review-reuse-repair.test.mjs', 'session-start-behind.test.mjs', 'session-start-switches.test.mjs', 'stop-gate-environment.test.mjs',
    'stop-gate-lines-alone.test.mjs', 'stop-gate-once.test.mjs', 'stop-gate-promise.test.mjs', 'stop-gate-red-proof.test.mjs',
    'stop-gate-remote-tip.test.mjs', 'stop-gate-switch-other-folder.test.mjs', 'task-folder.test.mjs', 'timer-first-request.test.mjs',
    'welcome.test.mjs', 'workflow.test.js', 'pr1-codex-scan-stop.test.mjs', 'pr1-codex-switch-lock.test.mjs',
    'pr2-codex-retired-notice.test.mjs',
    'pr3-codex-bot-session.test.mjs', 'v15-guard-messages.test.mjs', 'v15-retired-once.test.mjs',
    'v16-second-pc-bot.test.mjs', 'v16-second-pc-bot-routes.test.mjs', 'r168-guard-says-all.test.mjs',
  ].map((n) => 'hooks/tests/' + n),
  ...[
    'evidence.test.mjs', 'last3-recheck-notes.test.mjs', 'pr-watch.test.mjs', 'pr1-lock-heartbeat.test.mjs', 'pr1-red-proof-node-test.test.mjs', 'pr1-second-pc.test.mjs', 'project-checks-other-pc.test.mjs', 'proof-record-identity.test.mjs', 'proof-select.test.mjs', 'pr2-walk.test.mjs', 'pr2-walk-again.test.mjs', 'real-walk.test.mjs',
    'red-proof-ambiguous.test.mjs', 'red-proof-changed-since.test.mjs', 'red-proof-check-plan.test.mjs', 'red-proof-named-tests.test.mjs',
    'red-proof-nothing.test.mjs', 'red-proof-old-red-facts.test.mjs', 'remote-no-timeout.test.mjs', 'red-proof-one-run.test.mjs', 'red-proof-resume.test.mjs',
    'red-proof-run-record.test.mjs', 'red-proof-scripts.test.mjs', 'red-proof-stuck-db.test.mjs', 'red-proof-u2.test.mjs', 'red-proof-v1.test.mjs',
    'red-proof-warm-join.test.mjs', 'red-proof-z3.test.mjs', 'red-proof.test.mjs', 'review-brief.test.mjs', 'run-steps.test.mjs',
    'pr1-codex-redproof-project.test.mjs', 'pr1-codex-second-pc.test.mjs', 'pr2-r2-win-command.test.mjs',
    'pr2-r3-win-wrappers.test.mjs', 'pr2-r3-proof-launch.test.mjs', 'pr1-r4-bot-remote.test.mjs', 'pr2-r4-win-launch.test.mjs',
    'pr2-r6-win-literal.test.mjs', 'v15-one-push-commit.test.mjs', 'v15-one-push-question.test.mjs', 'v15-red-proof-python.test.mjs',
    'v15-rerun-scope.test.mjs', 'v15-try-it.test.mjs', 'v16-findings-reply.test.mjs',
    // 2026-12-16 (Codex review PR 113, wave 1 tests): each stops a helper process (git, a script) after a limit.
    'v15-fix-check-asserts-aside.test.mjs', 'v15-fix-one-commit.test.mjs', 'v15-fix-proof-hold-minutes.test.mjs', 'v15-fix-proof-in-copy.test.mjs',
    'v15-fix-proof-round.test.mjs', 'v15-fix-proof-workers-redproof.test.mjs', 'v15-fix-red-green-reading.test.mjs', 'v15-fix-rerun-guess.test.mjs', 'v15-fix-suite-record.test.mjs',
    'v15-fix-try-it-proof.test.mjs', 'v15-fix-owed-import.test.mjs', 'v15-fix-safe-env.test.mjs',
    'v15-fix-r2-one-commit.test.mjs', 'v15-fix-r2-put-back.test.mjs',
    // Round 4: each stops a helper process (a proof, a script) after a limit.
    'v15-fix-fred-red-proof.test.mjs', 'v15-fix-proof-placement.test.mjs',
    // PR 114, round 2: each stops git or a fake ssh or docker helper after a limit.
    'v16-fix-fixture-git.test.mjs', 'v16-fix-review-folder.test.mjs', 'v16-fix-services-folder.test.mjs',
    // 2026-12-17 (round 4 of the Codex review): each stops a helper process (a script, git, a CLI) after a limit.
    'r4-runs.test.mjs', 'r4-try-it.test.mjs', 'v15-fix-r4-flow.test.mjs', 'v16-fix-review-level-r4.test.mjs',
    // 2026-12-17 (item 1 after 1.6.0): it stops a proof run after a limit.
    'v161-win-job.test.mjs',
    // 2026-12-19 (1.6.3, item 2): it stops each red-proof run after a limit.
    'r163-red-check.test.mjs',
    // 2026-12-20 (1.6.4, item 6): it stops each sanad.mjs and notes.mjs run after a limit.
    'r164-pc2-default.test.mjs',
    // 2026-12-20 (1.6.4, items 1, 4 and 5): they stop each helper run (git, stage.mjs, lines.mjs, plan-stop.mjs) after a limit.
    'r164-named-files.test.mjs', 'r164-short-ticket.test.mjs', 'r164-small-outputs.test.mjs',
    // 2026-12-21 (PR 118, the later Codex reads): it stops each notes.mjs, lines.mjs and stage.mjs run after a limit.
    'r164-second-read.test.mjs',
    // 2026-12-22 (1.6.5): each stops a helper process (git, a script, a test command) after a limit.
    'r165-database-seat.test.mjs', 'r165-early-proof.test.mjs', 'r165-final-checks-together.test.mjs', 'r165-fix-commit.test.mjs', 'r165-fix-forms.test.mjs',
    'r165-fix-names.test.mjs', 'r165-fix-retry.test.mjs', 'r165-fix-size-look.test.mjs', 'r165-forms.test.mjs',
    'r165-help.test.mjs', 'r165-narrow-node-test.test.mjs', 'r165-one-build.test.mjs', 'r165-one-commit.test.mjs', 'r165-plan-readable.test.mjs',
    'r165-read3-named-alone.test.mjs', 'r165-read3-one-code.test.mjs', 'r165-read3-names-base.test.mjs',
    'r165-proof-width.test.mjs', 'r165-read3-early-proof.test.mjs', 'r165-read3-pair-turns.test.mjs', 'r165-round-one-commit.test.mjs', 'r165-run-analyzers.test.mjs',
    'r165-second-pc-default.test.mjs', 'r165-size-look.test.mjs', 'r165-table-names.test.mjs', 'r165-ticket-headings.test.mjs',
    'r165-read3-round-record.test.mjs', 'r165-read4-oldcode.test.mjs', 'r165-read4-proof.test.mjs',
    // 2026-12-24 (1.6.8, item 3): it stops each red-proof run after a limit.
    'r168-plan-faults-together.test.mjs',
  ].map((n) => 'skills/gate/tests/' + n),
];
export const HELPER_STOPPED = STOPPED;

// The failing tests of a spec-reporter log: [{ file, title, text }], one per block of the "failing tests:" part, each
// from its `test at <file>:<line>:<col>` line and the `✖ <title> (<n>ms)` line under it. null when the part is missing,
// a failure has no such lines, or the count differs from the run's own `ℹ fail <n>` (a log cut short).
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
// 2026-12-08 (Codex review): the cut after the first "tests/" turned "checks/tests/basic.test.mjs" into "basic.test.mjs",
// another file. A path that starts with "tests/" was printed from the suite's own parent folder (skills/gate, hooks).
export function suiteFile(file) {
  const f = String(file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const m = /(?:^|\/)(?:hooks|skills\/gate)\/tests\/(.+)$/.exec(f) || /^tests\/(.+)$/.exec(f);
  return m ? m[1] : f;
}

/** The files of a failed suite to run again alone, as paths in its tests folder, or null when any failure is real. */
export function retryFiles(log, suite) {
  const failed = failingTests(log);
  if (!failed) return null;
  const folder = suite === 'hooks' ? 'hooks/tests/' : 'skills/gate/tests/';
  const names = [];
  for (const f of failed) {
    const name = suiteFile(f.file);
    const clock = TIME_LIMIT_TESTS.some((t) => t.file === folder + name && (t.title === undefined || t.title === f.title) && (t.timing || HELPER_STOPPED).test(f.text));
    if (!clock && !(HELPER_LIMIT_FILES.includes(folder + name) && HELPER_STOPPED.test(f.text))) return null;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Does the run of one file alone show a pass for each of its tests that failed in the suite? A skipped test is no pass.
 * Two tests of a file may share a title; each failed one needs a pass of its own.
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
