#!/usr/bin/env node
// red-proof.mjs — prove new tests can fail, without leaving a failed check behind. Each run swaps
// files, runs the test command once, and always puts the files back byte for byte.
//
//   old code   (--old <ref> --files <fix files>): the tests fail on the code before the fix.
//   breaks     (--breaks <json>): for each break of the rule under test (one exact text replaced in
//              one product file), the named tests must fail. 2026-11-07: three rounds in a row a
//              "nothing happens" check passed review that no run had ever seen fail; the old code
//              proves only the first failing line of each test. A break proves the rest.
//   green      (--then-green): the same command on the fixed tree passes, before any reviewer reads. It runs
//              FIRST and alone; when it fails, no red run starts (2026-11-11).
//   one break  (--break <file> --find <text> --put <text>): a test of code that already works.
//   fix round  (--breaks <json> --changed-since <git ref>, 2026-11-16: in a fix round of a big task every re-proof
//              ran all 48 breaks, about 15 minutes, though each fix touched one or two files; four rounds lost
//              about an hour): only the breaks the change since <ref> can reach run; the old code and green run
//              as usual. It says RED-PROOF: PARTIAL, never PROVED, and never writes the proof's own entry (it saves
//              the result of each break it ran, see below): run the full proof (without --changed-since) once
//              before the final review.
//
// Why a script: a red run typed as a plain test command is kept as a failed check by the push
// guard forever, and a hand-written "swap; test; restore" compound can never be re-run green.
// Exit 0 = every requested proof held (each failing test named, with its reason), 1 = NOT RED,
// a break the tests did not catch, an invalid break, or a red green run; 2 = usage or restore problem,
// or the run was stopped (Ctrl-C, SIGTERM, Ctrl-Break: files restored); 3 = SETUP (a
// test failed for a setup reason: element not found, type or build error, timeout; or the fixed tree
// does not compile. After a passing green run, an element not found on the old code or under a break
// is the product's failure, caught, not SETUP: green found it with the same query); 4 = REMOTE-DOWN
// (the test machine does not answer); 5 = TIMEOUT (a run passed
// --timeout-min: it and every process it started were stopped, files restored, the run named);
// 6 = ENVIRONMENT (a run failed on the database or the test host, not on the tests).
//
// What counts (2026-11-12, after an audit found proofs that read PROVED on a stopped database):
//   - A run that failed on the environment (no database connection, a crashed test host, out of
//     memory) proves nothing either way: the proof stops with ENVIRONMENT, exit 6.
//   - The old code is normally RED when a named test fails. It can also be red by build when green
//     passes and every compiler error is a test using a new name absent from the old code. A build
//     failure proves a test only with a caught break that names it (2026-11-20).
//   - A break is caught only when every test a mustFail part names fails, matched by the test's own
//     title (vitest, and node --test in its TAP or spec report: the last part of "file > describe > test"; dotnet: the
//     method or DisplayName),
//     and every test in the changed test files whose title holds that part fails. A break that does
//     not compile or run (ReferenceError, SyntaxError, "is not defined", a compiler error) or changes
//     nothing is BREAK INVALID.
//   - A mustFail part whose words are in the title of a test this change added AND of an older test is
//     BREAK AMBIGUOUS (2026-11-14): refused before any run, exit 2. A part may name older tests alone.
//   - A new "nothing happens" check (check-test-asserts.mjs) in a test file this command runs, where no break
//     names the test that holds it, is UNPROVEN: refused before any run, exit 2 (2026-11-15; by test and not by
//     file since 2026-11-17: one caught test certified another rule's check in the same file). Pre-review counts
//     such a check only from a break run that caught a break naming its own test; the old code never counts.
//     --old with no --breaks is refused the same way; one --break is not checked (see the refusal in main).
//   - --files: test code named there stays at the new state (2026-12-15, item 21, above); product files left out of it
//     are named in a WARNING.
//   - --log is emptied when the run starts and written however it ends; its first line names the tree.
//
// Usage:
//   node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/red-proof.mjs --repo <path> [--old <git-ref> --files <a,b>]
//        [--breaks <json> [--changed-since <git ref>]] [--then-green] [--base <ref>] [--cwd <dir>] [--log <file>]
//        [--parallel <n>] [--timeout-min <n>] [--test-env <path>] [--local] [--show-remote] -- <executable> [args...]
//   node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/red-proof.mjs --repo <path> --old <git-ref> --files <a,b> --then-green --red-check
//        [--log <file>] [--cwd <dir>] -- <executable> [args...]   (no breaks, no proof entry: before the last review, 1.6.3)
//   node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/red-proof.mjs --repo <path> --break <file> --find <text> --put <text>
//        [--cwd <dir>] [--log <file>] [--timeout-min <n>] [--test-env <path>] -- <executable> [args...]
//   node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/red-proof.mjs --repo <path> --warm [--parallel <n>] [--cwd <dir>] -- <test command>
//   node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/red-proof.mjs --restore <backup-dir>
//   node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/red-proof.mjs --repo <path> --drop-copies
//   node ${CLAUDE_PLUGIN_ROOT}/skills/gate/scripts/red-proof.mjs --repo <path> [the proof's options] --round <json file>
// 2026-12-15 (owner, 1.5.0 item 21: "The proof tool on Python projects: read pytest results; put only product code back
//   and keep every test file and test helper at the new state; run the proofs of one round together"):
//   - pytest: its failures are read as the other runners' are (pytestFailures: the short summary's FAILED/ERROR lines and
//     -v's progress lines; its totals show a test ran), and a Python test file's tests are read (pythonTests) to name the
//     new tests and match them to those failures.
//   - --files: a file that is test code (isTestCode: a test file, any file in a tests/ or test/ folder, a conftest.py)
//     stays at the new state in the old-code run, and one line names it; only product code goes back. Test code alone
//     in --files is refused (nothing would go back).
//   - --round <json file>: the proofs of one round, one per test command, in this one command (see runRound in main).
// --check-plan (2026-11-19, with the proof's own options and command): only the checks that come before any run
//   (each break filled in, each find matches once, no AMBIGUOUS part, no UNPROVEN check, every mustFail part names a
//   test). It ends with the line `PLAN OK` (exit 0) or the refusal (exit 2); no test machine, no copy, no log, no record.
// --strict-tests (2026-11-19): a new test that is red on no old code and named by no caught break fails the proof (its row
//   TEST NOT PROVEN is always printed).
// --fresh (2026-11-19): run every break again; without it a local run skips the breaks this exact tree already
//   caught (it says RESUMED k of n breaks from saved results of this tree).
// --at <commit> (2026-11-19): the proof is for that commit. It is refused before any run when HEAD is another
//   commit or the work tree differs from it (the sync to the test machine sends the working tree).
// A usage refusal (a bad option, an unknown ref, --at not met, FOREIGN? files) ends with the exact last line
//   `RED-PROOF: REFUSED — nothing ran`, exit 2. A passing green run that ran no test reads `GREEN ✗ no test ran`.
// --breaks file: [{ "name": "...", "file": "<repo-relative>", "find": "<exact text, once>",
//   "put": "<replacement>", "mustFail": ["<part of a test's own title>", ...] }, ...]
//   A mustFail part may come from a test's method name or from its xUnit DisplayName, never from a
//   describe block or a file name; every test in the changed test files whose title holds it must fail.
//   A tag shared with older tests ("[C1]" of an earlier ticket) is refused: name each test by its own words.
//   The find text may be written with LF or CRLF line endings; it matches either.
// --changed-since <git ref> (only with --breaks; a commit, a branch or a tree id such as a proof log's first line
//   names): a break runs when its file differs between <ref> and the working tree (untracked files count), or when
//   a mustFail part names a test in a test file that differs (a declared title holds the part, or the file's text). Before
//   any run: "RED-PROOF: PARTIAL — <k> of <n> break(s) changed since <ref>: <names>; the others are not run." At the
//   end: "RED-PROOF: PARTIAL ✓ — <k> of <n> break(s) caught …" with exit 0, or the usual failure and exit code. No
//   break changed is allowed: the old code and green still run (with neither asked, nothing runs, exit 0). The
//   breaks are checked whole first (each matches once, no ambiguous or unproven part). The run record holds
//   `partial: true`; the proof's entry in the record is left as it is. On the test machine only the kept breaks are sent.
// --old with a fix file that only adds lines, and adds names the tests use (a new message, a new
// constant): that file stays at the fix for the old-code run, so the old code compiles; the run says so.
// 2026-11-20: a related file may hide the fix. Keep it only if its diff also just adds lines.
// 2026-12-07: a file the change added never stays at the fix: the old-code run removes it, as the old tree has
// no such file. A test file that then fails to load because it imports that file counts each of its tests red on
// the old code ("imports <file>, which the old tree does not have"). Any other load failure stays SETUP.
// The tests are read as code: a name only a comment or a string's text holds is not a use (2026-11-15).
// --warm: at the task's start, the kept copies (below) are brought to the tree and built once.
// A passing --breaks run records, under its command and folder, the tests its breaks made fail (each by its
// test file, its title and the full name the runner printed), the files its breaks changed, and one id of the
// code under test (see proof-record.mjs); pre-review's test check reads that record. A --breaks run that starts
// and does not end PROVED leaves that entry as not ok, with the reason (2026-11-17: an older success outlived a
// failed re-proof); a --changed-since run does so only when one of its own runs failed. A run with no --breaks
// (old code only, one --break) leaves the record alone.
// One result per break (2026-11-19: every result was read after all runs, so a stop or one run past the limit lost
// the finished breaks): a run here (--local, or no test machine) judges each break when its own run ends and saves
// its result at once (proof-record.mjs writeBreakResult: caught, not-caught, invalid or timeout, for the exact code
// tree the runs test), and saves that the passing run passed on that tree (writeRunFacts). A machine or database
// failure (exit 6) takes back what its run saved (takeBackRun). On the test machine nothing is stored: a caught
// break's RED-PROOF-CAUGHT line goes out when its run ends. THE LIMITS that stay: the machine that asked still
// writes its record only when the whole proof there ends, and a second start still runs every break again.
// The test command runs without a shell and without typed input. On Windows a .cmd or .bat (npm, npx, pnpm, yarn)
// runs through cmd.exe /d /s /c with each argument escaped (win-command.mjs, 2026-12-12); a command that cannot start
// is a setup stop that leaves no proof entry. cmd.exe without /c is refused
// (2026-11-09: Git Bash turns /c into C:/, and cmd.exe then waited for typed input for 25 minutes):
// write //c in Git Bash, or better, put test settings in --test-env instead of a .cmd wrapper.
//
// --parallel <n> (2026-11-07: eleven runs one after another took 2 minutes): each run gets its own
// copy of the repository (the uncommitted files copied in and every node_modules folder linked), n at
// a time; the working folder is never touched. Kept copies (2026-11-09: 7 copies each built the whole
// .NET solution from scratch, 5 to 13 minutes): the copies live on in <temp>/red-proof-copies/<repo
// id>/<n> with their build output, one run at a time each, and before each run are reset to the tree
// under test, writing only the files that differ. MSBuild then rebuilds only the projects whose files
// changed. Build output copied in from another folder would not help: a build at a new path
// recompiles every project (MSBuild hashes the full reference paths). A copy's first proof is cold;
// a run stopped at the time limit drops its copy. Build once (2026-11-13: each sync to the test machine
// is a new commit, and the SDK writes the commit id into every assembly, so every copy recompiled every
// project at every proof, about 5 minutes a copy): a dotnet run in a copy builds without the commit id
// (copyRunEnv); dotnet runs go only to copies that built before (the first, which the compile check
// builds, and those an earlier proof or --warm built), one run after another in each, so each run
// compiles only what its change touched; a copy that never built sits out. Other commands never take
// a copy a dotnet command built. --drop-copies deletes the kept copies (on the test
// machine, run it there).
//
// Compile check (2026-11-09: a missing `using` failed all 6 copies after full builds): a `dotnet test`
// command first runs once with --list-tests on the fixed tree (in the first copy, which stays warm);
// a build error stops there with the compiler lines (SETUP, exit 3), before any run starts.
//
// --timeout-min <n> (default 15, decimals allowed): the limit for each run and for the compile check.
// A stuck run stops sooner (2026-11-15): once two red runs have finished in their own copies, a red run still
// going at twice the slowest of them (never under a fifth of the limit) is stopped and named stuck (exit 5).
// The database (2026-11-20, skipped tests passed before Docker was ready): start it beside the compile
// check and green run. Before it is ready, only passing green with zero skips can start the red runs.
// Otherwise wait, then run green again. If the database stays down, stop with ENVIRONMENT, exit 6.
// --test-env <path> (2026-11-09: opt-in MySQL tests need a connection string with a password):
// KEY=VALUE lines (# comments, blank lines and a leading `export ` allowed; one pair of quotes around a
// value is removed) added to every run's environment. Only the names are printed; a value of 6 or more
// characters (and a Password= or Pwd= part) that a test prints shows as *** in the output and the log.
// Not named --env-file: Node itself checks a `--env-file <path>` anywhere before `--`, even after the
// script name, and stops with exit 9 when that path is not on this machine.
//
// The test machine (git config sanad.remoteHost, sanad.remoteRepo, sanad.remoteNode): the proof runs
// there, its lines shown as they come. --test-env is then a path on that machine (use forward
// slashes), read there; `git config sanad.remoteTestEnv <path>` sets it once per repository.
// --show-remote prints the command the test machine would run, and stops. --plan <json> is how this
// mode hands a run to the test machine: { old: [{ file, content64|null }], oldLabel, breaks, green,
// commit, testFiles, partial }. `partial` ({ ref, of }, 2026-11-16) marks a --changed-since run: the machine there
// says PARTIAL, not PROVED. `commit` is the commit the sync made (2026-11-12: the proof there read HEAD again
// after the sync, and a second sync in between moved it); the copies are that commit and nothing else.
// The proof record is written by the machine that asked (2026-11-17): for each caught break the test machine
// prints one `RED-PROOF-CAUGHT: <base64 JSON>` line, the failing tests as its runner named them; the machine that
// asked reads it (it is not shown) and matches the names to its own test files. Its code id is taken before the
// sync, and after the sync the working tree must still be the tree the sync sent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { createInterface } from 'node:readline';
import { breakId, breakStates, canonicalTop, changedTestFiles, codeFingerprint, csClassList, declaredTests, defaultBase, earlierCaught, enclosingTest, entryKey, helperCallers, namedBy, proofHint, provenHas, provenTests, pythonBaseTests, pythonSpans, pythonSure, readRecord, recordKey, restoreEntry, siteIds, skippedLines, suitesOf, takeBackRun, testFileHashes, testSpans, withdrawRunFacts, writeBreakResult, writeEntry, writeRunFacts } from './proof-record.mjs';
import { TEST_FILE } from './check-ticket-lines.mjs';
import { newLines, nothingChecks } from './new-lines.mjs';
import { codeLines, codeOnly } from './size-check.mjs';
import { isMain } from './is-main.mjs';
import { keepRunRecord } from './run-record.mjs';
import { bashEnv, gitBash } from './git-bash.mjs';
import { selectCommand } from './proof-select.mjs';
import { changeSet, foreignLine } from './change-set.mjs';
import { holdTestMachine, THIS_PC, touchHeld } from './test-machine-lock.mjs';
import { placeRun } from './place-run.mjs';
import { syntaxProblem } from './ts-parser.mjs';
import { titleMatches } from './test-names.mjs';
import { holdToLimit, heldLine, workerArgs } from './cores.mjs';
import { cmdLineWord, cmdWordUnsure, unsureText, commandFor } from './win-command.mjs';
import { spawnInJob } from './win-job.mjs';
import { loadedNone, loadsAt, loadsFolder, loadsOf, readLoads, readsOthers, report as scopeReport, scopeItems } from './rerun-scope.mjs';
import { chooseSuite, namesMore } from './suite-choice.mjs';

// runRemote's answer when the test machine did not answer at the sync: the proof runs here (2026-12-06).
const RUN_HERE = Symbol('run here');
// The test machine scripts of this plugin, from this file's own place (2026-12-10, plugin PR: never the home folder).
// SANAD_REMOTE_DIR names another folder of stand-in scripts (tests).
const REMOTE_SCRIPTS = fileURLToPath(new URL('../../../scripts/remote/', import.meta.url));
const remoteScript = (name) => path.join(process.env.SANAD_REMOTE_DIR || REMOTE_SCRIPTS, name);
// This work folder's own folder on the test machine (task-folder.mjs, read only on this PC: the copy sent to the test
// machine never runs runRemote, so it needs no remote tools beside it). '' when the tools are missing.
// 2026-12-11 (owner, PR 1 item 3): "Sanad uses the second PC only when I type in plain English that I want it, and only
// for that task. Without that sentence all work runs on this PC, even when the settings name a second PC." Whether this
// proof goes there is second-pc.mjs secondPc: { on, host, folder, why }, loaded lazily (that file is never copied to the
// test machine). No tools: { on: false } and the proof runs here.
async function secondPcOf(repo) {
  try {
    const { secondPc } = await import(new URL('../../../scripts/remote/second-pc.mjs', import.meta.url));
    return secondPc(repo);
  } catch { return { on: false, host: '', why: 'no-tools' }; }
}

// Why each test failed (2026-11-06). An assertion about behavior proves the code is wrong. A
// missing element, a type, reference or build error, or a timeout means the test itself (or the
// machine) is wrong, so the run proves nothing yet: exit 3, SETUP.
const SETUP_ERR = /TestingLibraryElementError|Unable to find (?:an? )?(?:accessible )?element|Found multiple elements|\bTypeError\b|\bReferenceError\b|\bSyntaxError\b|Cannot read propert|is not a function|is not defined|Test timed out|Hook timed out|Cannot find module|Failed to resolve import|NullReferenceException|\berror (?:CS|TS)\d{3,5}\b/;
// A jest-dom matcher prints `expect(element).toBeInTheDocument()`, Moq and NSubstitute their own
// exceptions (2026-11-12: with the old code red only by an assertion, these must read as one).
// Round 3 (Codex fred red-proof:1270): chai's "expected … to …" only as the line's start (after AssertionError it reads
// anyway): "Error: expected config.json to exist" is a plain Error that holds the words, no assertion.
const ASSERT_ERR = /AssertionError|^expected\b.*\bto\b|Assert\.\w+\(\) Failure|Xunit\.Sdk\.\w+Exception|AssertFailedException|Shouldly|^Expected:|^(?:Error:\s*)?expect\(\w*\)\.(?:not\.)?\w+\(|MockException|ReceivedCallsException|\bDid not expect\b/i;
const SETUP_OUTPUT = /\berror (?:CS|TS)\d{3,5}\b|Build FAILED|Failed to resolve import|Cannot find module|SyntaxError/;
// A Testing Library query that found no element (or not the one element it wants). After a passing green run
// the same query found its element on the fixed tree, so on the old code (or under a break) this is the
// product's own failure, not a broken test (2026-11-13: the old code did not render the notice the fix
// renders, and the proof stopped as SETUP).
const ELEMENT_ERR = /TestingLibraryElementError|Unable to find (?:an? |a label )?(?:accessible )?(?:element|role|label)\b|Unable to find role=/;
// The machine, not the tests (2026-11-12, S2): a stopped database or a crashed test host failed every
// red run, and the proof read PROVED. ENV_ERR reads a failing test's reason; ENV_OUTPUT the whole output
// of a failed run (a host crash names no test). A MySqlException counts only with a connection reason:
// a duplicate key under a break is a real catch.
// 2026-12-15 (owner, 1.5.0 item 40): exported, so old-failures.mjs reads a machine failure the same way.
export const ENV_ERR = /Unable to connect|MySqlException\b.*\b(?:Connect Timeout|Too many connections|Access denied for user)|\bECONNREFUSED\b|\bETIMEDOUT\b|Connection refused|No connection could be made|A connection attempt failed|Test host process crashed|testhost(?:\.exe)? process (?:exited|crashed)|The active test run was aborted|OutOfMemoryException|JavaScript heap out of memory|\bout of memory\b/i;
const ENV_OUTPUT = /The active test run was aborted|Test host process crashed|testhost(?:\.exe)? process (?:exited|crashed)|JavaScript heap out of memory|OutOfMemoryException|Unable to connect to any of the specified MySQL hosts|Worker exited unexpectedly/i;
// A break that does not compile or run (2026-11-12, S6): it fails every test, so it isolates no rule.
// Read from a failing test's reason (not an assertion's text), and from the output for a build that failed.
const INVALID_REASON = /\bReferenceError\b|\bSyntaxError\b|\bis not defined\b|Cannot find name\b|\berror CS\d{3,5}\b/;
const INVALID_OUTPUT = /\berror CS\d{3,5}\b|\berror TS\d{3,5}\b|Build FAILED|Transform failed with \d+ errors?/;
// A run in which no test ran (2026-11-12, S7: a test file in --files made "No test files found" read red).
// 2026-12-15 (owner, 1.5.0 item 21): pytest's own words for a run that collected no test ("no tests ran in 0.01s").
const NO_TESTS = /No test files found|No tests found|No test matches the given testcase filter|No test is available in|\bno tests ran in \d+(?:\.\d+)?s\b/;
// Signs that a runner ran at least one test: the dotnet totals of a project, the vitest totals.
const TESTS_RAN = /^\s*(?:Passed!|Failed!)\s|^\s*Total tests:\s*[1-9]|^\s*Test Run (?:Successful|Failed)|^\s*Tests\s+\d+ (?:passed|failed)/m;
// 2026-11-30 (owner, light path A task 2): the node runner's totals ("# tests 3", "ℹ tests 3") count too. A file that
// fails to load counts as a test there, so such a run reads as one where a test ran: the safe side.
const NODE_TESTS_RAN = /^\s*(?:#|ℹ)\s*tests\s+[1-9]/m;
// 2026-12-15 (owner, 1.5.0 item 21: "the proof tool on Python projects: read pytest results"): pytest's closing totals,
// with its = rule ("==== 2 failed, 3 passed in 0.12s ====") or without it (-q: "2 failed, 3 passed in 0.12s"). PYTEST_RAN:
// such a line that counts a test that passed or failed (errors alone are a file that did not load: no test ran).
const PYTEST_SUMMARY = /^=*\s*(?:\d+ (?:failed|passed|errors?|skipped|deselected|xfailed|xpassed|warnings?|rerun)|no tests ran)\b[^=\n]*\bin \d+(?:\.\d+)?s\b[^=\n]*?=*\s*$/;
const PYTEST_RAN = /^=*\s*(?:[^=\n]*?\b)?[1-9]\d* (?:passed|failed)\b[^=\n]*\bin \d+(?:\.\d+)?s\b/m;
// Python's own setup errors (as SETUP_ERR is for the other runners): a module or a name the code does not have, a fixture
// pytest cannot find, a test stopped at its time limit (pytest-timeout).
const PY_SETUP = /^(?:ModuleNotFoundError|ImportError|NameError|AttributeError|IndentationError|TabError|UnboundLocalError)\b|^fixture '[^']*' not found|^Failed: Timeout\b/;
// remote-sync.sh's line `SYNCED <host>:<folder> <commit> tree <tree>`: the commit, then the tree. The folder may hold a
// space (review, 2026-12-06).
// The longest a sync may take: longer than one package install there (task-folder.mjs INSTALL_LIMIT_MS, 15 minutes), so
// a slow first install ends with its own line, not a sync cut off with none (review, 2026-12-06).
export const SYNC_LIMIT_MS = 20 * 60 * 1000;
// The machine that asked waits this long for the test machine's result: each run's own limit, two more, and 10 minutes.
export const remoteWaitMinutes = (timeoutMin, runs) => Math.ceil(timeoutMin * (runs + 2) + 10);
// 2026-12-16 (Codex review PR 113, family 17: B13): a remote proof's upper limit in minutes, the sync's and the wait's.
// The sync holds the second PC's services that long (SANAD_SERVICES_HOLD_MINUTES).
export const remoteHoldMinutes = (timeoutMin, runs) => Math.ceil(SYNC_LIMIT_MS / 60000) + remoteWaitMinutes(timeoutMin, runs);

export const SYNCED_PROOF = /^SYNCED .+ ([0-9a-f]{7,}) tree ([0-9a-f]{7,})\s*$/m;
// The folder of that line (`<host>:<folder>`); a line without one names none.
export const SYNCED_FOLDER = /^SYNCED [^:\s]+:(.+) [0-9a-f]{7,} tree [0-9a-f]{7,}\s*$/m;

// Every node_modules folder of the repository's top and its first-level folders, a link to one included (a task
// folder on the test machine links its packages to the clone's: review, 2026-12-06).
export function moduleFolders(repo) {
  return ['node_modules', ...fs.readdirSync(repo).map(d => d + '/node_modules')]
    .filter(m => { try { const st = fs.lstatSync(path.join(repo, m)); return st.isDirectory() || (st.isSymbolicLink() && fs.statSync(path.join(repo, m)).isDirectory()); } catch { return false; } });
}

// 2026-12-15 (owner, 1.5.0 item 21: "put only product code back and keep every test file and test helper at the new
// state"). Test code: a test file (TEST_FILE of check-ticket-lines.mjs: *.test.js, *Tests.cs, tests/…, test_*.py,
// *_test.py, …), any file in a folder named tests or test (a helper, a fixture, test data), or pytest's conftest.py in
// any folder. The old-code run never puts such a file back.
export function isTestCode(file) {
  const f = String(file).replace(/\\/g, '/');
  return TEST_FILE.test(f) || /(?:^|\/)tests?\//i.test(f) || /(?:^|\/)conftest\.py$/i.test(f);
}

/** True when the run's output shows no test that ran: no totals and no failing test but setup ones. */
export function noTestRan(r) {
  const output = String(r && r.output || '');
  // Review of light path A (2026-12-01, task 2 hole 5): a test file that failed to load (vitest names it "file [ file ]",
  // a setup failure) ran no test; any other failure read from the output is a test that ran.
  // A test that never ran because its file imports an added file (absentImports, kind 'unrun') is no test that ran either.
  // 2026-12-15 (owner, 1.5.0 item 21): pytest's totals ("1 failed, 2 passed in 0.1s") show a test that ran too.
  return !TESTS_RAN.test(output) && !NODE_TESTS_RAN.test(output) && !PYTEST_RAN.test(output) && !(r && Array.isArray(r.why) && r.why.some((w) => !fileLoadFailure(w) && w.kind !== 'unrun'));
}
/** True for a runner's failure of a whole test file before any of its tests ran (vitest: "FAIL  a.test.ts [ a.test.ts ]"). */
export function fileLoadFailure(w) {
  // Whatever the error (a missing import, or a plain Error thrown while the file loads): the header names the file alone.
  return Boolean(w) && /^(\S+) \[ \1 \]$/.test(String(w.name || '').trim());
}
// The local names a test file binds from its imports of `added` (a file the change added): an import or require whose
// specifier is `spec` (the one the runner printed) or a relative path to that file. A named, default or namespace import
// and a plain or destructured require each bind theirs. null when no import of the file is written there.
export function addedImportNames(text, file, added, spec = '') {
  const slash = (p) => String(p).replace(/\\/g, '/');
  const bare = (p) => slash(p).replace(/^(?:\.\/)+/, '').replace(/\.[cm]?[jt]sx?$/i, '');
  const names = (clause) => {
    const c = String(clause || '').replace(/^\s*type\s+/, '');
    const out = [];
    const brace = /\{([^}]*)\}/.exec(c);
    if (brace) for (const part of brace[1].split(',')) {
      const m = /^\s*(?:type\s+)?([\w$]+)(?:\s*(?:\bas\b|:)\s*([\w$]+))?\s*$/.exec(part);
      if (m) out.push(m[2] || m[1]);
    }
    const ns = /\*\s*as\s+([\w$]+)/.exec(c);
    if (ns) out.push(ns[1]);
    for (const part of c.replace(/\{[^}]*\}/, '').replace(/\*\s*as\s+[\w$]+/, '').split(',')) if (/^\s*[\w$]+\s*$/.test(part)) out.push(part.trim());
    return out;
  };
  const isAdded = (s) => s === spec || (s.startsWith('.') && bare(path.posix.normalize(path.posix.join(path.posix.dirname(slash(file)), slash(s)))) === bare(added));
  const src = String(text);
  let found = false;
  const out = [];
  for (const m of src.matchAll(/\bimport\s+([^'"`;]+?)\s+from\s*(['"])([^'"]+)\2/g)) if (isAdded(m[3])) { found = true; out.push(...names(m[1])); }
  for (const m of src.matchAll(/\bimport\s*(['"])([^'"]+)\1/g)) if (isAdded(m[2])) found = true;
  for (const m of src.matchAll(/(?:\b(?:const|let|var)\s+([\w$]+|\{[^}]*\})\s*=\s*)?\brequire\s*\(\s*(['"])([^'"]+)\2\s*\)/g)) if (isAdded(m[3])) { found = true; out.push(...names(m[1])); }
  return found ? [...new Set(out)] : null;
}
// The old-code run's failing tests, where a test file that failed to load (fileLoadFailure) because it imports a file the
// change added (`added`: the old tree does not have it) stands for its tests (2026-12-07, bench 10 problem 2: such a file
// stopped the proof as SETUP). Review (2026-12-07): no test of that file ran, so a test is red on the old code only when
// its own lines (its span, as red by build counts) use a name the file imports from that file, with the reason "imports
// <file>, which the old tree does not have". Every other test of the file is kind 'unrun': it never ran on the old code,
// so it is not proven. A load failure for any other reason, or a file whose tests cannot be read, stays as it is (SETUP).
// `testFiles` are the repository paths of the test files; `textOf` reads one.
export function absentImports(why, added, testFiles, textOf) {
  if (!Array.isArray(why) || !added?.length) return why;
  const slash = (p) => String(p).replace(/\\/g, '/');
  const bare = (p) => slash(p).replace(/^(?:\.\/)+/, '').replace(/\.[cm]?[jt]sx?$/i, '');
  return why.flatMap((w) => {
    if (!fileLoadFailure(w)) return [w];
    const printed = /^(\S+) \[ \1 \]$/.exec(String(w.name).trim())[1];
    const spec = /(?:Failed to resolve import|Cannot find module)\s+["']([^"']+)["']/.exec(String(w.why || ''));
    const file = (testFiles || []).find((f) => sameFile(printed, f));
    if (!spec || !file) return [w];
    const want = slash(spec[1]).startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(slash(file)), slash(spec[1]))) : slash(spec[1]);
    // A full path (node's "Cannot find module 'C:/…/x.js'") may carry the folder of the repository before the file.
    const full = /^(?:[A-Za-z]:)?\//.test(want);
    const hit = added.find((a) => bare(want) === bare(a) || (full && bare(want).endsWith('/' + bare(a))));
    if (!hit) return [w];
    let text;
    try { text = textOf(file); } catch { return [w]; }
    const tests = declaredTests(text, file);
    if (!tests.length) return [w];
    const names = addedImportNames(text, file, hit, spec[1]) || [];
    return tests.map((d) => {
      const name = [file, ...suitesOf(text, file, d.line), ...d.titles].join(' > ');
      if (!usesNames(text, file, d, names)) return { name, kind: 'unrun', why: `never ran: its file imports ${hit}, which the old tree does not have, and this test uses no name it imports`, runner: 'vitest' };
      // 2026-12-16 (Codex review PR 113 round 2, family 7: F5): no test of the file ran, so this is never a sure red
      // (sureRedNames): a name in a comment or a test that asserts something else read as red. The ABSENT_RED credit is gone.
      return { name, kind: 'other', why: `imports ${hit}, which the old tree does not have`, runner: 'vitest' };
    });
  });
}
// The lines of a setup stop before any test ran (the proof's exit reads them, here or from the test machine).
export const NO_TEST_SETUP_LINE = 'RED-PROOF: SETUP — no test ran before this stop, so it leaves no proof entry behind';
// 2026-12-13 (Codex re-check r2, PR 110 F1): on Windows a .cmd (npm, npx) runs through cmd.exe, which reads at most 8191
// characters of its command line. A longer one (155 test paths with spaces, each escaped) made cmd.exe print
// "The command line is too long." and exit 1 with no spawn error: no test ran, yet the proof left a failed entry that
// blocked the finish. Such a line is now refused before it starts, and that cmd.exe answer is read the same way: both
// are a command that could not start (couldNotStart: a setup stop that leaves no proof entry). A real test failure
// still reads as before.
export const CMD_LINE_LIMIT = 8191;
const CMD_TOO_LONG = /^\s*The command line is too long\.\s*$/;
const tooLongError = (why) => Object.assign(new Error(`${why}: run fewer test files at once (a folder or a name pattern instead of each file)`), { code: 'E2BIG' });
/**
 * How `argv` starts here: { viaCmd, error }. viaCmd: through cmd.exe (a .cmd or .bat on Windows, win-command.mjs);
 * error: an E2BIG error when that cmd.exe line is longer than cmd.exe reads, else null. Node writes the verbatim line as
 * the program and its arguments joined by spaces.
 */
export function cmdLaunch(argv, options = {}) {
  let plan;
  try { plan = commandFor(argv, options); } catch { return { viaCmd: false, error: null }; }
  if (!plan.verbatim) return { viaCmd: false, error: null };
  const length = [plan.file, ...plan.args].join(' ').length;
  return { viaCmd: true, error: length > CMD_LINE_LIMIT ? tooLongError(`the command line through cmd.exe is ${length} characters, over its limit of ${CMD_LINE_LIMIT}`) : null };
}
// 2026-12-13 (Codex re-check r2, PR 110 F10): cmd.exe counts its whole own command line, its start included (measured
// here: `cmd.exe /d /c ` + 8177 characters runs, one more is "The command line is too long."). The test machine's ssh
// server starts it as `"C:\Windows\System32\cmd.exe" /c "<command>"`, so an 8,190-character command passed the check
// and failed there. That start is now counted (assumed from Win32-OpenSSH's build of the line; not run against an sshd).
export const SSH_CMD_START = '"C:\\Windows\\System32\\cmd.exe" /c ""';
/**
 * 2026-12-13 (Codex re-check r2, PR 110 F3): the proof's ssh command for a Windows test machine runs through cmd.exe
 * there, which reads at most CMD_LINE_LIMIT characters. 155 test paths made it longer: "The command line is too long."
 * and a failed proof before any test ran. An E2BIG error for such a line, else null; another test machine has no limit.
 */
export function remoteLineError(line, { windows = false } = {}) {
  const length = String(line ?? '').length;
  if (!windows || length + SSH_CMD_START.length <= CMD_LINE_LIMIT) return null;
  return tooLongError(length > CMD_LINE_LIMIT ? `the command for the test machine is ${length} characters, over the ${CMD_LINE_LIMIT} its cmd.exe reads`
    : `the command for the test machine is ${length} characters, and with the ${SSH_CMD_START.length} of cmd.exe's own start there it is over the ${CMD_LINE_LIMIT} its cmd.exe reads`);
}
/** A run through cmd.exe that ended with cmd.exe's own "The command line is too long." and nothing else: no test ran. */
export function cmdSaidTooLong(result) {
  return Boolean(result && !result.error && !result.timedOut && result.status !== 0 && result.status != null
    && CMD_TOO_LONG.test(`${result.stdout || ''}${result.stderr || ''}`));
}
// The one-run proof's PROVED line (2026-11-30, light path A task 2). Review (2026-12-01, task 2 hole 1): at module level, as
// the test machine's path (runRemote) says it before main's own lines would have set it.
// 2026-12-19 (owner, 1.6.3 item 2): the red check's own line. It never says PROVED: the proof runs on the final commit.
// `open` of `all` new tests have no failing result of their own on the old code (a TEST OPEN line each): it says so.
export const redCheckLine = (all, open) => (open ? `RED-PROOF: RED CHECK ✓ — ${all - open} of ${all} new tests fail on the old code, and all pass on the fix; ${open} still open (TEST OPEN above): the whole proof needs a break for each. No break ran: it runs once, on the final commit, after the last review; files restored.` : RED_CHECK_OK);
export const RED_CHECK_OK = 'RED-PROOF: RED CHECK ✓ — the new tests fail on the old code and pass on the fix; no break ran: the whole proof runs once, on the final commit, after the last review; files restored.';
export const ONE_RUN_PROVED = 'RED-PROOF: PROVED ✓ — one run (no break plan): every new test failed on the old code, and the fix is green; files restored.';
const NO_TEST_SETUP = /^RED-PROOF: SETUP — no test ran before this stop|^RED-PROOF: SETUP ✗ — the fixed tree does not compile/;
// A run that passed and ran no test (2026-11-19: a filter that matches nothing exits 0, and it read GREEN). The
// runner says so (NO_TESTS) and nothing in the output shows a test that ran: in a solution run, one project with
// no matching test prints the same words while another project runs its tests, and that run is a real one.
export function ranNoTest(result) {
  if (!result || result.timedOut || result.error || result.status !== 0) return false;
  const output = (result.stdout || '') + (result.stderr || '');
  return NO_TESTS.test(output) && !TESTS_RAN.test(output) && !failureReasons(output).length;
}
// Round 2 (families 16/17, the 2026-11-20 early green): a `dotnet test` command with vstest's TRX logger into a fresh
// folder; null when the command is not `dotnet test` or already names a logger or a results folder (then it is not sure).
export function withTrx(argv) {
  if (!isDotnetCommand(argv) || argv[1] !== 'test' || argv.some((a) => /^(?:-l|-r|--logger|--results-directory)(?:[:=].*)?$/i.test(String(a)))) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-proof-trx-'));
  const add = ['--logger', 'trx;LogFilePrefix=green', '--results-directory', dir];
  const dash = argv.indexOf('--', 2);
  return { dir, argv: dash < 0 ? [...argv, ...add] : [...argv.slice(0, dash), ...add, ...argv.slice(dash)] };
}
// True only when the folder holds at least one .trx report and each has one Counters element whose total, executed and
// passed are equal numbers (a skipped test is in total, never in executed), with at least one test in all.
export function trxAllPassed(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /\.trx$/i.test(f)); } catch { return false; }
  let total = 0;
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return false; }
    const counters = text.match(/<Counters\b[^>]*>/g) || [];
    if (counters.length !== 1) return false;
    const n = (k) => { const m = new RegExp(`\\s${k}="(\\d+)"`).exec(counters[0]); return m ? Number(m[1]) : NaN; };
    if (!(n('total') >= 0) || n('executed') !== n('total') || n('passed') !== n('total')) return false;
    total += n('total');
  }
  return files.length > 0 && total > 0;
}
// A run whose output shows its build finished (2026-11-19: a copy was marked built after any run that ended, also
// one whose build failed, and the next run in that copy compiled the whole solution): the run passed, or tests
// ran (a failing test is named, or the runner printed its totals) and no build error is in the output.
export function buildFinished(result) {
  if (!result || result.timedOut || result.error) return false;
  if (result.status === 0) return true;
  const output = (result.stdout || '') + (result.stderr || '');
  if (INVALID_OUTPUT.test(output)) return false;
  return TESTS_RAN.test(output) || failureReasons(output).length > 0;
}
export function failureReasons(text) {
  const lines = String(text).replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  const found = new Map();
  // 2026-12-11 (owner, PR 1, node:test proofs): the details node prints for a failing test (nodeDetails) can quote another runner's lines, as
  // Sanad's own tests of this tool do: they are that test's reason, never a vitest or dotnet failure.
  const quoted = nodeDetails(lines);
  for (let i = 0; i < lines.length; i++) {
    if (quoted.has(i)) continue;
    const vitest = /^\s*FAIL\s+(.+?)\s*$/.exec(lines[i]);
    const dotnet = /^\s*Failed\s+(\S.*?)\s*\[[^\]]*\]\s*$/.exec(lines[i]);
    const name = vitest ? vitest[1] : dotnet ? dotnet[1] : null;
    if (!name || /\(\d+ tests?\b/.test(name)) continue; // a file's summary line
    // 2026-12-16 (Codex review PR 113 round 2, family 7: F4): a name the runner printed twice may carry a second reason this
    // reading never saw (an AssertionError, then a missing setting): the test is then not a sure red (sureRedNames).
    if (found.has(name)) { found.get(name).dup = true; continue; }
    let kind = 'other', why = '';
    // Tests that fail the same way are listed together, one FAIL line each, above one shared error
    // (vitest groups them): skip the FAIL lines right below this one and read that error.
    let grouped = true;
    for (let j = i + 1; j < Math.min(lines.length, i + 60); j++) {
      const l = lines[j].trim();
      if (!l || /^(?:[⎯─-]{3,}|Error Message:|Stack Trace:)/.test(l)) continue;
      if (/^\s*(?:FAIL|Failed)\s/.test(lines[j])) { if (grouped) continue; break; }
      grouped = false;
      // An assertion or a missing element that only names a connection error (a screen text, an expected
      // error code) is the test's own failure, not the machine's.
      if (ENV_ERR.test(l) && !ASSERT_ERR.test(l) && !/TestingLibraryElementError|Unable to find/.test(l)) { kind = 'env'; why = l; break; }
      if (SETUP_ERR.test(l)) { kind = 'setup'; why = l; break; }
      if (ASSERT_ERR.test(l)) { kind = 'assert'; why = l; break; }
    }
    found.set(name, { name, kind, why: why.slice(0, 140), runner: vitest ? 'vitest' : 'dotnet' });
  }
  // Round 3 (Codex fred red-proof:464): a node name failing twice (two tests of one title in one file) is a dup too.
  for (const w of nodeFailures(lines)) if (found.has(w.name)) found.get(w.name).dup = true; else found.set(w.name, w);
  // 2026-12-15 (owner, 1.5.0 item 21): pytest's failures, read only from lines that are not a node test's quoted details.
  for (const w of pytestFailures(lines, quoted)) if (!found.has(w.name)) found.set(w.name, w);
  return [...found.values()];
}

// 2026-12-15 (owner, 1.5.0 item 21: "the proof tool on Python projects: read pytest results"). A failing pytest test is
// named as vitest names one: "<file> > <class> > <test>", runner 'pytest', from its node id "<file>::<class>::<test>"
// (a parametrised case "test_a[1-2]" by its test). Read only when the output is pytest's (its totals),
// and only its short summary lines ("FAILED <id> - <reason>", "ERROR <id> - <reason>") and -v progress lines ("<id>
// FAILED", no reason). An ERROR of a whole file (an id with no "::") is "<file> [ <file> ]", a setup failure.
// 2026-12-16 (Codex review PR 113 round 2, family 7, strict rule): a test is 'assert' (a sure red) only when it has ONE
// FAILED summary line whose reason starts with an assertion (`assert …` or `AssertionError`), no ERROR line and no
// parametrised case. Anything else is not sure: an ERROR is 'setup' (or 'env' for the machine's errors), a Python setup
// error is 'setup', a second line, a case or any other reason is 'other'.
export function pytestFailures(lines, skip = new Set()) {
  const mine = (i) => !skip.has(i);
  // Round 3 (Codex fred red-proof:505): only when pytest's own last totals line counts a failure or an error: FAILED lines
  // a wrapper printed under "1 passed in 0.01s" (or with no totals at all) are no failing test.
  const totals = lines.filter((l, i) => mine(i) && PYTEST_SUMMARY.test(l.trim())).pop();
  if (!totals || !/\b[1-9]\d* (?:failed|errors?)\b/.test(totals)) return [];
  // Each case (its full id) once: its summary line replaces its -v line; a second summary line of it is counted.
  const cases = new Map();
  for (let i = 0; i < lines.length; i++) {
    if (!mine(i)) continue;
    const l = lines[i].trimEnd();
    const sm = /^(FAILED|ERROR) (\S.*?)(?: - (.*))?$/.exec(l);
    const pr = sm ? null : /^(\S+::\S+) (FAILED|ERROR)\b/.exec(l);
    if (!sm && !pr) continue;
    const [word, id, reason] = sm ? [sm[1], sm[2].trim(), sm[3]] : [pr[2], pr[1], ''];
    const summary = Boolean(sm);
    const had = cases.get(id);
    // Round 3 (Codex fred red-proof:493): a later -v ERROR of a case (its teardown failed) is kept, as a summary ERROR is.
    if (had && !summary) { if (word === 'ERROR') had.word = 'ERROR'; continue; }
    cases.set(id, { word: had?.word === 'ERROR' ? 'ERROR' : word, why: String(reason || '').trim(), n: (had?.summary ? had.n : 0) + 1, summary });
  }
  // Round 4: more FAILED (or ERROR) cases than the totals count ("1 error" counts no failed test) means some were printed
  // by the tests themselves, and no line tells which: none of that word is read (no failing test, no sure red).
  for (const [word, re] of [['FAILED', /\b(\d+) failed\b/], ['ERROR', /\b(\d+) errors?\b/]]) {
    const of = [...cases].filter(([, c]) => c.word === word);
    if (of.length > Number((re.exec(totals) || [])[1] || 0)) for (const [id] of of) cases.delete(id);
  }
  const RANK = { assert: 1, other: 2, setup: 3, env: 4 };
  const found = new Map();
  for (const [id, c] of cases) {
    const parts = id.split('::');
    const rest = parts.slice(1).filter(Boolean);
    if (!parts[0]) continue;
    const name = rest.length ? [parts[0], ...rest.slice(0, -1), rest[rest.length - 1].replace(/\[.*$/, '')].join(' > ') : `${parts[0]} [ ${parts[0]} ]`;
    const env = ENV_ERR.test(c.why) && !ASSERT_ERR.test(c.why) && !/^assert\b/.test(c.why);
    const kind = env ? 'env' : c.word === 'ERROR' || !rest.length || PY_SETUP.test(c.why) || SETUP_ERR.test(c.why) ? 'setup'
      : c.n === 1 && !id.includes('[') && /^(?:AssertionError\b|assert\b)/.test(c.why) ? 'assert' : 'other';
    const had = found.get(name);
    // A second case of one test (a parametrised test) is never sure, whatever its kind.
    if (had) { if (RANK[kind] > RANK[had.kind] || had.kind === 'assert') Object.assign(had, { kind: RANK[kind] > RANK[had.kind] ? kind : 'other' }); continue; }
    found.set(name, { name, kind, why: c.why.slice(0, 140), runner: 'pytest' });
  }
  return [...found.values()];
}

// 2026-12-11 (owner, PR 1, node:test proofs): "Every change gets tests. Prove each new test with the red-proof tool." Sanad's own tests
// are node:test files, and this tool named no failure of `node --test`: its TAP report (the default) read as NOT RED or SETUP,
// its spec report (--test-reporter=spec) as NOT RED. A failing node:test test is named here as vitest names one: "<file> >
// <suite> > <title>" (the file when the report gives it; TAP gives the full path), runner 'node'. A whole test file that
// failed (it did not load: a missing module, a SyntaxError, a crash) is named "<file> [ <file> ]" (fileLoadFailure) and is
// a setup failure, never a test red on the old code. A failing suite or parent test (one of its subtests failed) is no test.
// Only a report that is node's is read: TAP with node's "# Subtest:" lines, or spec with node's "ℹ tests N" totals.
// A timed-out, cancelled or hook-stopped test is a setup failure (node's own words for it).
const NODE_SETUP = /\btest timed out after\b|did not finish before its parent and was cancelled|^'?test failed'?$/i;
function nodeKind(header) {
  const h = String(header).trim();
  if (/^AssertionError\b|\[ERR_ASSERTION\]/.test(h)) return 'assert';
  if (ENV_ERR.test(h) && !ASSERT_ERR.test(h)) return 'env';
  if (SETUP_ERR.test(h) || NODE_SETUP.test(h)) return 'setup';
  if (ASSERT_ERR.test(h)) return 'assert';
  return 'other';
}
// A test file that failed as a whole: the reason is in the lines node printed for it just before its result (its stderr).
function nodeFileFailure(title, before) {
  const text = before.map((l) => l.replace(/^#\s?/, '').trim()).filter(Boolean);
  const env = text.find((l) => ENV_ERR.test(l) && !ASSERT_ERR.test(l));
  const why = env || text.find((l) => SETUP_ERR.test(l)) || text.find((l) => /^\w*Error\b.*:/.test(l)) || 'test failed';
  // A missing module keeps its whole path (an ESM error names it in full, long under a Windows or macOS temp folder), so
  // absentImports can read which file the old tree lacks.
  const keep = /Cannot find module|Failed to resolve import/.test(why) ? 600 : 140;
  return { name: `${title} [ ${title} ]`, kind: env ? 'env' : 'setup', why: why.slice(0, keep), runner: 'node' };
}
const nodeName = (file, suites, title) => [file, ...suites, title].filter(Boolean).join(' > ');
const slashed = (p) => String(p).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
const nodeReport = (lines) => (lines.some((l) => /^TAP version \d+\s*$/.test(l)) && lines.some((l) => /^\s*# Subtest: /.test(l)) ? 'tap'
  : lines.some((l) => /^\s*ℹ tests \d+\s*$/.test(l)) ? 'spec' : '');
export function nodeFailures(lines) {
  const kind = nodeReport(lines);
  return kind === 'tap' ? nodeTap(lines) : kind === 'spec' ? nodeSpec(lines) : [];
}
// The line numbers of node's failure details: in TAP each result's YAML block (`---` right after an ok/not ok line, to the
// `...` at its indent), in spec every line after "✖ failing tests:". Empty for any other output.
function nodeDetails(lines) {
  const kind = nodeReport(lines), out = new Set();
  if (kind === 'spec') { const end = lines.findIndex((l) => /^✖ failing tests:\s*$/.test(l)); if (end >= 0) for (let i = end + 1; i < lines.length; i++) out.add(i); }
  if (kind === 'tap') {
    for (let i = 1; i < lines.length; i++) {
      if (!/^\s*---\s*$/.test(lines[i]) || !/^\s*(?:not )?ok \d+\b/.test(lines[i - 1])) continue;
      const close = lines[i].replace(/-+\s*$/, '...');
      let j = i;
      for (; j < lines.length && (j === i || lines[j].trimEnd() !== close); j++) out.add(j);
      out.add(j);
      i = j;
    }
  }
  return out;
}
// TAP: "# Subtest: <title>" opens a test (4 spaces per level), "not ok N - <title>" ends a failing one, and its YAML block
// (between --- and ...) holds location, failureType, error, code, name and, for a whole file, exitCode.
function nodeTap(lines) {
  const out = [], open = [];
  let after = 0; // the line after the last result's block: a file's own stderr lines start there
  const scalar = (v) => {
    const s = String(v).trim();
    if (/^'.*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'");
    if (/^".*"$/.test(s)) { try { return JSON.parse(s); } catch { return s.slice(1, -1); } }
    return s === '~' ? '' : s;
  };
  for (let i = 0; i < lines.length; i++) {
    const sub = /^( *)# Subtest: (.*)$/.exec(lines[i]);
    if (sub) { const d = Math.floor(sub[1].length / 4); open.length = d; open[d] = { title: sub[2].replace(/\\([\\#])/g, '$1'), at: i }; continue; }
    const res = /^( *)(not ok|ok) \d+(?: - (.*))?$/.exec(lines[i]);
    if (!res) continue;
    const depth = Math.floor(res[1].length / 4);
    const raw = res[3] || '';
    const directive = /(?<!\\)\s#\s*(?:SKIP|TODO)\b/i.test(' ' + raw);
    const title = raw.replace(/(?<!\\)\s#\s*(?:SKIP|TODO)\b.*$/i, '').replace(/\\([\\#])/g, '$1').trim();
    const yaml = {};
    let j = i; // the result line, or the last line of its YAML block
    const keyIndent = res[1].length + 2, close = ' '.repeat(keyIndent) + '...';
    if ((lines[i + 1] || '').trimEnd() === ' '.repeat(keyIndent) + '---') {
      for (j = i + 2; j < lines.length && lines[j].trimEnd() !== close; j++) {
        const kv = new RegExp(`^ {${keyIndent}}(\\w+):(?: (.*))?$`).exec(lines[j]);
        if (!kv) continue;
        let value = kv[2] ?? '';
        if (/^[|>][-+]?\s*$/.test(value)) {
          value = '';
          for (let k = j + 1; k < lines.length && (lines[k].length - lines[k].trimStart().length > keyIndent || !lines[k].trim()); k++) {
            if (lines[k].trim()) { value = lines[k].trim(); break; }
          }
        }
        yaml[kv[1]] = scalar(value);
      }
    }
    const fileStart = (open[depth] && open[depth].at) || i;
    if (res[2] === 'not ok' && !directive && yaml.failureType !== 'subtestsFailed') {
      if (depth === 0 && 'exitCode' in yaml) out.push(nodeFileFailure(title, lines.slice(after, fileStart)));
      else {
        // 2026-12-15 (1.5.0, Windows CI): node writes the location as a quoted JS string, so a Windows path reaches here
        // with each \ doubled ('C:\\Users\\...\\src\\a.test.mjs'); read as written, it never ended in src/a.test.mjs and a
        // new test in a sub-folder failed on the old code without being credited. The doubled \ is read as one.
        const file = /^(.*?):\d+:\d+$/.exec(String(yaml.location || '').replace(/\\\\/g, '\\'))?.[1] || '';
        const header = `${yaml.name || 'Error'}${yaml.code && yaml.code !== 'ERR_TEST_FAILURE' ? ` [${yaml.code}]` : ''}: ${yaml.error || ''}`;
        const stopped = /^(?:testTimeoutFailure|cancelledByParent|hookFailed)$/.test(yaml.failureType || '');
        const kind = yaml.code === 'ERR_ASSERTION' || yaml.name === 'AssertionError' ? 'assert' : stopped ? 'setup' : nodeKind(header);
        // 2026-12-12 (Codex review PR 109 F21): a test that timed out or was cancelled ran no check to its end, so it
        // never catches a break (failingTests drops it).
        const unfinished = /^(?:testTimeoutFailure|cancelledByParent)$/.test(yaml.failureType || '');
        out.push({ name: nodeName(slashed(file), open.slice(0, depth).map((o) => o.title), title), kind, why: header.slice(0, 140), runner: 'node', ...(unfinished ? { unfinished: true } : {}) });
      }
    }
    open.length = depth;
    after = j + 1;
    i = j;
  }
  return out;
}
// spec: the tree ("▶ <suite>" opens a suite or a parent test, closed by "✔|✖ <suite>" at its own indent; "✖ <title> (1.2ms)"
// is a failing test), then "✖ failing tests:" with each failure's "test at <file>:<line>:<col>" and reason. A Node with no
// such list prints the reason under the test in the tree.
function nodeSpec(lines) {
  const mark = /^( *)([▶✔✖﹣])\s(.*)$/;
  const bare = (t) => t.replace(/(?<!\S)#\s*(?:SKIP|TODO)\b.*$/i, '').replace(/\s\(\d+(?:\.\d+)?m?s\)\s*$/, '').trim();
  const end = lines.findIndex((l) => /^✖ failing tests:\s*$/.test(l));
  const tree = end < 0 ? lines : lines.slice(0, end);
  const leaves = [], open = [];
  let last = -1; // the last tree line with a mark: a file's own stderr lines come after it
  for (let i = 0; i < tree.length; i++) {
    const m = mark.exec(tree[i]);
    if (!m) continue;
    const indent = m[1].length, title = bare(m[3]);
    const todo = /(?<!\S)#\s*(?:SKIP|TODO)\b/i.test(m[3]);
    if (m[2] === '▶') { while (open.length && open[open.length - 1].indent >= indent) open.pop(); open.push({ indent, title }); last = i; continue; }
    while (open.length && open[open.length - 1].indent > indent) open.pop();
    if (open.length && open[open.length - 1].indent === indent && open[open.length - 1].title === title) { open.pop(); last = i; continue; }
    if (m[2] === '✖' && !todo) {
      const below = [];
      for (let k = i + 1; k < tree.length && !mark.test(tree[k]); k++) if (tree[k].trim()) below.push(tree[k].trim());
      leaves.push({ title, suites: open.map((o) => o.title), at: i, before: tree.slice(last + 1, i), below });
    }
    last = i;
  }
  const listed = [];
  for (let i = end + 1; end >= 0 && i < lines.length; i++) {
    const at = /^test at (.+):(\d+):(\d+)\s*$/.exec(lines[i]);
    if (at) { listed.push({ file: slashed(at[1]), first: at[2] === '1' && at[3] === '1', title: null, below: [] }); continue; }
    const x = /^✖ (.*)$/.exec(lines[i]);
    if (x) { if (!listed.length || listed[listed.length - 1].title !== null) listed.push({ file: '', first: false, title: null, below: [] }); listed[listed.length - 1].title = bare(x[1]); continue; }
    if (listed.length && lines[i].trim()) listed[listed.length - 1].below.push(lines[i].trim());
  }
  const used = new Set();
  return leaves.map((leaf) => {
    const k = listed.findIndex((e, n) => !used.has(n) && e.title === leaf.title);
    const entry = k >= 0 ? (used.add(k), listed[k]) : null;
    const whole = !leaf.suites.length && (entry ? entry.first && sameFile(entry.file, leaf.title) : !/\s/.test(leaf.title) && TEST_FILE_PART.test(leaf.title));
    if (whole) return nodeFileFailure(leaf.title, leaf.before);
    const header = (entry ? entry.below : leaf.below)[0] || '';
    // 2026-12-12 (Codex review PR 109 F21): node's words for a timed-out or cancelled test, as in nodeTap.
    // 2026-12-12 (Codex re-check PR 109 N18): only the runner's own report counts, never the same words in a test's
    // message: `assert.fail('test timed out after retries')` printed "AssertionError [ERR_ASSERTION]: test timed out
    // after retries" and was taken for a timeout. node's spec reporter prints a runner stop (ERR_TEST_FAILURE) as its
    // cause alone, a quoted string on its own line: 'test timed out after 50ms', 'test did not finish before its parent
    // and was cancelled' (TAP says it by failureType, read in nodeTap).
    const unfinished = /^'test (?:timed out after \d+(?:\.\d+)?ms|did not finish before its parent and was cancelled)'$/.test(header.trim());
    return { name: nodeName(entry ? entry.file : '', leaf.suites, leaf.title), kind: nodeKind(header), why: header.slice(0, 140), runner: 'node', ...(unfinished ? { unfinished: true } : {}) };
  });
}

// A failing test's own names, lower case (2026-11-12, S22: a mustFail part matched the full name, so a
// tag on a describe or a file name let any failing test in it stand for all). vitest: the last part of
// "file > describe > test" (a file-level failure "file [ file ]" has none); dotnet: the method (the
// last part of Namespace.Class.Method, arguments dropped) or the DisplayName as printed and without its
// arguments. xUnit prints a test's DisplayName, not its method, in its Failed line (2026-11-10: four
// breaks read "not seen failing" although their tests had failed: mustFail named the methods), so `pairs`
// ({display, method}, from displayNames) add the other name.
// A dotnet printed name without its arguments (2026-11-18, audit: an argument text with a parenthesis, `Refuses(role: "a (b)")`,
// was never cut): the arguments start at the first `(` after a dotted name; any other name loses a last `(...)` group.
function dotnetBare(name) {
  const m = /^([\w.`+]+)\s*\(.*\)\s*$/s.exec(String(name));
  return m ? m[1] : String(name).replace(/\s*\([^()]*\)\s*$/, '');
}
export function ownNames(reason, pairs = []) {
  const name = String(reason.name).toLowerCase();
  const names = new Set();
  // A node:test name has vitest's shape (nodeFailures, 2026-12-11).
  // 2026-12-15 (owner, 1.5.0 item 21): a pytest name has it too (pytestFailures).
  const vitest = reason.runner ? reason.runner === 'vitest' || reason.runner === 'node' || reason.runner === 'pytest' : name.includes(' > ');
  if (vitest) { if (!/\s\[\s.*\s\]$/.test(name)) names.add(name.split(' > ').pop()); }
  else {
    const bare = dotnetBare(name);
    if (/^[\w.`+]+$/.test(bare)) names.add(bare.split('.').pop());
    else { names.add(name); names.add(bare); }
  }
  for (const p of pairs) {
    const display = p.display.toLowerCase(), method = p.method.toLowerCase();
    if (names.has(display)) names.add(method);
    if (names.has(method)) names.add(display);
  }
  return names;
}

// titleMatches (a declared title against a failing test's own names) lives in test-names.mjs (2026-11-25): the break
// plan check reads test names the same way.

// The failing tests a runner printed, each with its own names, its full printed name and the test file it printed
// (a vitest "file > ... > test" head), for failingFor.
function printedIn(r) {
  // 2026-12-11 (owner, PR 1, node:test proofs): node's TAP names the file by its full path, which may hold a space: the whole head is the file.
  const node = r.runner === 'node';
  const head = (node ? String(r.name).split(' > ')[0].trim() : String(r.name).split(' > ')[0].trim().split(/\s+/).pop()).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').toLowerCase();
  return String(r.name).includes(' > ') && /\.\w+$/.test(head) ? head : '';
}
// 2026-12-12 (Codex review PR 109 F21): a node test that timed out or was cancelled under a break is a setup failure: it
// does not show the broken behavior, so it never counts as a failing test that caught the break.
function failingTests(reasons, pairs = []) {
  return reasons.filter(r => r.kind !== 'env' && !r.unfinished).map(r => ({ name: String(r.name), own: ownNames(r, pairs), file: printedIn(r), full: r.runner === 'node' && /^(?:[a-z]:)?\//.test(printedIn(r)) }));
}
// A dotnet name printed as Namespace.Class.Method (nested: Outer+Inner): its class must be the class of the test.
// A test the class has by inheritance is printed with the derived class. It is credited only by a failing test whose
// class is the declaring class or is known to derive from it, directly or through other classes, in the test files
// read for this run (2026-11-18, audit: any class was accepted for a test marked inherited, so an unrelated class's
// failure credited an abstract base's test). `derived` is a Set of lower-case class names that derive from d.klass
// (derivedOf). THE LIMIT that stays: a derived class in a file this run does not read, or two classes of the same
// name in different namespaces, cannot be told apart here.
function classFits(name, d, derived = new Set()) {
  const bare = dotnetBare(name);
  if (!d.klass) return true;
  // 2026-11-18 (audit): a failure that prints no class (xUnit prints a DisplayName only) can come from any class, so it
  // cannot credit a test that is inherited while no derived class is known; a plain test is still credited by it.
  if (!/^[\w.`+]+$/.test(bare) || !bare.includes('.')) return !(d.inherited && !derived.size);
  const parts = bare.split('.');
  const printed = parts[parts.length - 2].split('+').pop().toLowerCase();
  return printed === d.klass.toLowerCase() || derived.has(printed);
}
// The base map across all the test files read: for each declared test, the names of the classes that derive from its
// class (transitively). `items` are declaredTests / testSpans items (each carries its file's classes); `extra` are
// further class lists ({ name, bases }) from files read that hold no test.
function derivedOf(items, extra = []) {
  const all = [...extra];
  for (const it of items) if (it && it.classes) all.push(...it.classes);
  const bases = new Map();
  for (const c of all) {
    const set = bases.get(c.name.toLowerCase()) || new Set();
    for (const b of c.bases) set.add(b.toLowerCase());
    bases.set(c.name.toLowerCase(), set);
  }
  return (klass) => {
    const want = String(klass || '').toLowerCase(), out = new Set();
    let grew = true;
    while (grew) {
      grew = false;
      for (const [n, bs] of bases) if (!out.has(n) && n !== want && (bs.has(want) || [...bs].some(b => out.has(b)))) { out.add(n); grew = true; }
    }
    return out;
  };
}
// THE ONE IDENTITY MATCHER (2026-11-18, audit finding 5: the result that is shown and the record that is saved must
// take the same failing test for a declared test). The index of the failing test that is test `d`, or -1: its title
// matches; a failure printed with a test file is that file's test, never another file's; a failure printed with no
// file may stand for it only when a dotnet name that holds its class names the class that really holds the test. A
// failure printed with the test's own file is taken first. `d` comes from declaredTests or testSpans (file, klass).
function failingFor(failing, used, d, derivedFor = () => new Set()) {
  const is = (f, i) => !used.has(i) && d.titles.some(t => titleMatches(t, f.own));
  // A full path (node's TAP, f.full) is that test file when it ends with the file's repository path.
  const here = (f) => ('/' + String(d.file).toLowerCase()).endsWith('/' + f.file) || (f.full && f.file.endsWith('/' + String(d.file).toLowerCase().replace(/\\/g, '/')));
  let k = failing.findIndex((f, i) => is(f, i) && f.file && (!d.file || here(f)));
  if (k < 0) { const derived = derivedFor(d.klass); k = failing.findIndex((f, i) => is(f, i) && !f.file && classFits(f.name, d, derived)); }
  return k;
}

// The mustFail parts a break run did not see failing. Under a break, any failure of a named test
// catches it, an error as well as an assertion (2026-11-07: a test that crashed because the break
// removed its element was called a broken test, and the whole proof ran again, twice), except an
// environment failure. A part is matched against each failing test's own names (ownNames). When the
// changed test files declare tests whose title holds the part (`declared`, from declaredTests), each
// of them must fail; when they declare none, one failing test whose own name holds the part is enough.
export function survivors(mustFail, reasons, pairs = [], declared = [], classes = []) {
  const failing = failingTests(reasons, pairs);
  const derivedFor = derivedOf(declared, classes);
  const seen = (p) => failing.some(f => [...f.own].some(n => n.includes(p)));
  const left = [];
  for (const part of mustFail) {
    const p = String(part).toLowerCase();
    const wanted = declared.filter(d => d.titles.some(t => String(t).toLowerCase().includes(p)));
    if (!wanted.length) { if (!seen(p)) left.push(String(part)); continue; }
    const used = new Set(), missing = [], orphan = [];
    for (const d of wanted) {
      const k = failingFor(failing, used, d, derivedFor);
      if (k < 0) missing.push(d.titles[d.titles.length - 1]); else used.add(k);
      // An inherited test with no derived class known cannot be matched to any failure: say so and name the base class.
      if (k < 0 && d.inherited && !derivedFor(d.klass).size) orphan.push(d.klass);
    }
    const note = orphan.length ? ` (cannot be matched: the test is inherited from ${[...new Set(orphan)].join(', ')} and no class that derives from it is in the test files read, so no failing test can be tied to it)` : '';
    if (missing.length) left.push(seen(p) ? `${part} (not failing: ${missing.map(t => `"${t}"`).join(', ')})${note}` : String(part) + note);
  }
  return left;
}

// Each test a changed test file declares, marked new or older (2026-11-14). Older: the file at the merge
// base declared a test with the same titles (an it()/test() title; a C# method and its DisplayName), counted
// once per time it did. New: this change added the test or changed its title. `baseText` is null for a file
// the base did not have.
export function markNewTests(text, baseText, file = '') {
  const before = new Map();
  // 2026-12-15 (owner, 1.5.0 item 21): a Python test file's tests come from pythonTests, its class as the suite.
  const py = PY_FILE.test(String(file));
  // 2026-12-16 (owner, item 21, round 3): a Python file not read for certain (pythonSure) at the base or now is read wide at
  // the base (pythonBaseTests): only a name the base lacked is new.
  const testsIn = (src) => (py ? pythonTests(src, file) : declaredTests(src, file));
  const suitesAt = (src, d) => (py ? d.suites || [] : suitesOf(src, file, d.line));
  // A test is known by its suites and titles (light path A review, 2026-12-01): a new "adds" in suite A is new even
  // when suite B already had an "adds".
  const key = (src, d) => JSON.stringify([...suitesAt(src, d), ...d.titles]);
  for (const d of baseText == null ? [] : py ? pythonBaseTests(text, baseText, file) : testsIn(baseText)) {
    const k = key(baseText, d);
    before.set(k, (before.get(k) || 0) + 1);
  }
  return testsIn(text).map(d => {
    const k = key(text, d), n = before.get(k) || 0;
    if (n) before.set(k, n - 1);
    const item = { file, line: d.line, titles: d.titles, isNew: !n };
    // The class of a C# test rides on the item without showing in its fields (2026-11-20: two classes with one method name).
    if (d.klass) Object.defineProperty(item, 'klass', { value: d.klass, enumerable: false });
    // Its suites ride the same way: redOldMatches tells same-title tests of two suites apart.
    const suites = suitesAt(text, d);
    if (suites.length) Object.defineProperty(item, 'suites', { value: suites, enumerable: false });
    return item;
  });
}

// 2026-12-15 (owner, 1.5.0 item 21: "the proof tool on Python projects"). The tests a Python test file declares, as pytest
// collects them in the plain case, so the proof can name the new tests and match them to pytest's failures:
//   - a `def test…(` (or `async def test…(`) at the start of a line: { titles: [name], suites: [] };
//   - a `def test…(` at the body's own indent inside a class at the start of a line whose name starts with Test or whose
//     bases name TestCase: { titles: [name], suites: [class] } (pytest names it "<file>::<class>::<name>").
// A test (or a class) with an unconditional skip decorator right above it is left out (it never fails), as declaredTests
// leaves out a skipped test. Lines inside a triple-quoted string are not read. Anything else (a nested function, a test made
// at run time, a class inside a function) is not read: no test, the old path.
// 2026-12-16 (Codex review PR 113, family 6: D24, DS1, F7): read by proof-record.mjs pythonSpans, the one reader both files
// use (a triple quote opens a string only at a statement's start; quotes that cannot be paired for certain make every
// `def test…` a running test; only @pytest.mark.skip / @unittest.skip skip). This file kept a copy that read a comment's """.
const PY_FILE = /\.py$/i;
export function pythonTests(text, file = '') {
  return pythonSpans(text, file).filter((s) => !s.skipped).map((s) => ({ file: s.file, line: s.line, titles: s.titles, suites: s.suites }));
}

// The mustFail parts that hold a new test's title and an older test's title at once (2026-11-14: "[C1]" held
// the task's new test and an older "[C1]" test of an earlier ticket in the same file; every test whose title
// holds a part must fail, so the proof read NOT PROVED after a full run of every copy). Matched as survivors()
// matches: the part, in lower case, inside a declared title. A part with only older titles may name an
// existing test of the rule. A part that is a matched test's whole title is left alone: no narrower words
// name that test, so refusing it would leave no way through.
export function ambiguousParts(breaks, tests) {
  const shown = (d) => d.titles[d.titles.length - 1];
  const found = [];
  for (const b of breaks) {
    if (!b || b.single || !Array.isArray(b.mustFail)) continue;
    for (const part of b.mustFail) {
      const p = String(part).toLowerCase();
      const hits = tests.filter(d => d.titles.some(t => String(t).toLowerCase().includes(p)));
      if (hits.some(d => d.titles.some(t => String(t).toLowerCase() === p))) continue;
      const fresh = hits.filter(d => d.isNew), older = hits.filter(d => !d.isNew);
      if (fresh.length && older.length) found.push({ name: String(b.name), part: String(part), fresh: fresh.map(shown), older: older.map(shown) });
    }
  }
  return found;
}

// A break's text in a file whose line endings may differ from the break's (2026-11-12, S6: a copy that
// checked the file out with CRLF never matched an LF break, so the break changed nothing and read as
// "still pass"). The pairs to try: as written, then with the file's line endings.
function breakVariants(text, find, put) {
  const crlf = String(text).includes('\r\n');
  const to = (s) => (crlf ? String(s).replace(/\r?\n/g, '\r\n') : String(s).replace(/\r\n/g, '\n'));
  return [[find, put], [to(find), to(put)]];
}
// How many times a break's text is in a file (the first form that is there at all).
export function breakHits(text, find) {
  for (const [f] of breakVariants(text, find, '')) { const n = String(text).split(f).length - 1; if (n) return n; }
  return 0;
}
// The file with the break applied, or null when the break would change nothing (its text is not there
// exactly once, or the new text is the old one).
export function applyBreak(text, find, put) {
  const src = String(text);
  for (const [f, p] of breakVariants(src, find, put)) {
    if (src.split(f).length - 1 !== 1) continue;
    const next = src.replace(f, () => p);
    return next === src ? null : next;
  }
  return null;
}

// The line that shows a failed run failed on the environment, or null.
function environmentFailure(r) {
  const w = r.why.find(x => x.kind === 'env');
  if (w) return { named: true, line: `${w.name} — ${w.why}` };
  const line = String(r.output).split(/\r?\n/).find(l => ENV_OUTPUT.test(l));
  return line ? { named: false, line: line.trim().slice(0, 200) } : null;
}
// The line that shows a break run failed because the break does not compile or run, or null.
function breakInvalid(r) {
  const w = r.why.find(x => x.kind !== 'assert' && INVALID_REASON.test(x.why));
  if (w) return `${w.name} — ${w.why}`;
  const line = String(r.output).split(/\r?\n/).find(l => INVALID_OUTPUT.test(l));
  return line ? line.trim().slice(0, 200) : null;
}

// The changed test files that hold a test a mustFail part names (2026-11-12, S4/C5). A part found in no declared
// title names the files whose text holds it. 2026-11-17: the proof record no longer credits these whole files (one
// caught test certified every check of its file); it names the caught tests themselves (caughtTests below). This
// reading stays for --changed-since, which only picks the breaks to run again (keptSince).
export function caughtTestFiles(files, parts, textOf) {
  const docs = files.map(f => {
    let text = '';
    try { text = String(textOf(f)); } catch { /* a file gone since: not credited */ }
    return { f, text: text.toLowerCase(), titles: declaredTests(text, f).flatMap(d => d.titles.map(t => String(t).toLowerCase())) };
  });
  const credited = new Set();
  for (const part of parts) {
    const p = String(part).toLowerCase();
    const hits = docs.filter(d => d.titles.some(t => t.includes(p)));
    for (const d of (hits.length ? hits : docs.filter(d => d.text.includes(p)))) credited.add(d.f);
  }
  return [...credited].sort();
}

// The tests a caught break made fail, each by its own identity (2026-11-17, audit "one caught test certifies
// another rule's vacuous negative check": the record held whole test files, so a caught test proved every
// "nothing happens" check of its file, another rule's vacuous one too). A test counts when a mustFail part names
// it (namedBy: its declared title holds the part, as survivors() matches) and a failing test the runner printed is
// that test (titleMatches on the failing test's own names; a .each row fills its title's placeholders). `spans`
// are the tests the changed test files declare (testSpans of proof-record.mjs). Each result is { file, line,
// title, ran }: the test file, the test's line and title there, and the full name as the runner printed it. One
// failing test stands for one declared test; a failing test printed with the same file is taken first, and a
// title written out before a title with placeholders, so a row is not taken for a test it only resembles.
export function caughtTests(mustFail, reasons, pairs = [], spans = [], classes = []) {
  const failing = failingTests(reasons, pairs);
  const derivedFor = derivedOf(spans, classes);
  const open = (d) => d.titles.some(t => /\$\{|%[sdifjoc#]|\$\w/.test(String(t)));
  const found = new Map();
  for (const part of mustFail) {
    const used = new Set();
    const wanted = spans.filter(d => namedBy([part], d)).sort((a, b) => Number(open(a)) - Number(open(b)));
    for (const d of wanted) {
      // A failure printed with another test file is that file's test, never this one's (2026-11-17, audit: an older
      // test with the same title in an unchanged file certified a new vacuous test); a dotnet name must name the class
      // that holds this test. The same matcher the shown result uses (failingFor, 2026-11-18).
      const k = failingFor(failing, used, d, derivedFor);
      if (k < 0) continue;
      used.add(k);
      found.set(d.file + '\n' + d.line, { file: d.file, line: d.line, title: d.titles[d.titles.length - 1], ran: failing[k].name });
    }
  }
  return [...found.values()];
}

// One caught break as the test machine says it to the machine that asked (2026-11-17): the break's place in the
// plan and the failing tests as the runner named them, as base64 JSON, so a title with quotes or in any script
// crosses ssh as it is. readCaughtLine gives { i, failed: [{ name, runner, kind }] } back, or null for any other line.
// 2026-12-20: `loads`, when known, is what the run's test processes loaded (rerun-scope.mjs readLoads); one too long for a
// line is left out, and that break runs again after a later fix.
const LOADS_MAX = 200000;
export function caughtLine(index, failed, loads = null) {
  const kept = loads && JSON.stringify(loads).length <= LOADS_MAX ? { loads } : {};
  return 'RED-PROOF-CAUGHT: ' + Buffer.from(JSON.stringify({ i: index, failed: failed.map(f => ({ name: String(f.name), runner: f.runner })), ...kept }), 'utf8').toString('base64url');
}
export function readCaughtLine(line) {
  const m = /^RED-PROOF-CAUGHT: ([A-Za-z0-9_-]+)$/.exec(String(line).trim());
  if (!m) return null;
  try {
    const sent = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
    if (!sent || !Number.isInteger(sent.i) || !Array.isArray(sent.failed)) return null;
    const l = sent.loads, loads = l && typeof l.tests === 'object' && l.tests && Array.isArray(l.shared) && Object.values(l.tests).every(Array.isArray) ? { loads: l } : {};
    return { i: sent.i, ...loads, failed: sent.failed.filter(f => f && typeof f.name === 'string')
      // 2026-12-15 (owner, 1.5.0 item 21): a pytest failure crosses with its runner too.
      .map(f => ({ name: f.name, runner: f.runner === 'vitest' || f.runner === 'dotnet' || f.runner === 'node' || f.runner === 'pytest' ? f.runner : undefined, kind: 'other' })) };
  } catch { return null; }
}

// The failing test names of the old-code run, as the test machine says them to the machine that asked (the old
// code run there, the new tests known here): base64 JSON, like caughtLine. readOldRedLine gives the names, or null.
/** True when the test's own lines (its span) use one of `names` as a whole word (red by build; light path A review). */
export function usesNames(text, file, test, names) {
  const span = enclosingTest(testSpans(text, file), test.line);
  if (!span || !Array.isArray(names) || !names.length) return false;
  // Its code only: a name inside a string (its own title, a message) is no use of it (review round 2: a test titled
  // "adds a Total" counted as red by build while another test failed to compile on Total).
  const body = String(text).split(/\r?\n/).slice(span.line - 1, span.end).join('\n').replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""');
  const esc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return names.some(n => new RegExp(`(?<![\\w$])${esc(n)}(?![\\w$])`).test(body));
}
export function oldRedLine(names) {
  return 'RED-PROOF-OLDRED: ' + Buffer.from(JSON.stringify({ names: names.map(String) }), 'utf8').toString('base64url');
}
// The skipped-test lines of a passing run (light path A review, round 2): a runner's own skip mark, never a word in a test
// title (a passing "shows skipped rows" is no skip). vitest/jest: "↓ name" or "name [skipped]"; dotnet: "Skipped name";
// node --test: "# SKIP". The test machine sends them after its passing run, as it sends the old-red names.
// 2026-12-15 (owner, 1.5.0 item 21): pytest -v: "<file>::<test> SKIPPED".
// 2026-12-16 (family 7: F5): jest's verbose "○ skipped <title>" is a named skip too.
export const SKIP_MARK = /^\s*↓\s|^\s*○\s|\s\[skipped\]\s*$|\s\(skipped\)\s*$|#\s*SKIP\b|^\s*Skipped\s|::\S+ SKIPPED\b/i;
export const skipLinesOf = (output) => String(output || '').split(/\r?\n/).filter((l) => SKIP_MARK.test(l));
// Round 3 (Codex fred red-proof:2735): the titles (lower case) a passing run names as passed, one by one: pytest -v
// "<file>::<test> PASSED" (a case's [params] cut) and node's TAP "ok N - <title>". null when it names none.
export function passedTitles(output) {
  const out = new Set();
  for (const l of String(output || '').split(/\r?\n/)) {
    const py = /^(\S+::\S+) PASSED\b/.exec(l.trim());
    const tap = /^\s*ok \d+ - (.*?)\s*$/.exec(l);
    if (py) out.add(py[1].split('::').pop().replace(/\[.*$/, '').toLowerCase());
    else if (tap && !/(?<!\\)\s#\s*(?:SKIP|TODO)\b/i.test(' ' + tap[1])) out.add(tap[1].replace(/\\([\\#])/g, '$1').trim().toLowerCase());
  }
  return out.size ? out : null;
}
// 2026-12-16 (Codex review PR 113, family 7: F5): a runner's totals line that counts skipped tests (pytest "1 skipped" with
// or without its = rule, vitest/jest "Tests …", dotnet "Passed! - … Skipped: 1" or a bare "Skipped: 1", node "# skipped 1").
// Each line gives { kind, n }: a dotnet project's own totals line ("Passed! - …", "Test summary: …") and the bare
// "Skipped: 1" of its longer summary count the same tests, so the bare one counts only when no totals line is there.
const skipCount = (line) => {
  const l = String(line).replace(/\x1b\[[0-9;]*m/g, '');
  const sum = (re) => [...l.matchAll(re)].reduce((n, m) => n + Number(m[1] ?? m[2]), 0);
  if (/^\s*(?:Passed!|Failed!|Skipped!)\s*-|^\s*Test summary:/i.test(l)) return { kind: 'dotnet', n: sum(/\bSkipped:\s*(\d+)/gi) };
  // 2026-12-16 (round 2, family 7: F11): a test left out (pytest "1 deselected", an xfailed or a todo test) is hidden too.
  if (PYTEST_SUMMARY.test(l) || /^\s*Tests:?\s/.test(l)) return { kind: 'run', n: sum(/\b(\d+)\s+(?:skipped|deselected|xfailed|todo)\b/gi) };
  const bare = /^\s*Skipped:\s*(\d+)\s*$/i.exec(l);
  if (bare) return { kind: 'dotnet-bare', n: Number(bare[1]) };
  const own = /^\s*(?:#|ℹ)\s*(?:skipped|todo)\s+(\d+)\s*$/i.exec(l);
  return { kind: 'run', n: own ? Number(own[1]) : 0 };
};
const skipTotal = (output) => {
  const by = { run: 0, dotnet: 0, 'dotnet-bare': 0 };
  for (const l of String(output || '').split(/\r?\n/)) { const c = skipCount(l); by[c.kind] += c.n; }
  return by.run + (by.dotnet || by['dotnet-bare']);
};
/** True when the run's totals count more skipped tests than it names one by one: any new test may be one of them. */
export function unnamedSkips(output) {
  return skipTotal(output) > skipLinesOf(output).length;
}
// The lines the test machine sends about its passing run's skips: each named skip and each totals line that counts some.
// Round 4: with the lines that name a passed test (passedTitles), so the machine that asked checks them as the local path does.
export const skipFactLines = (output) => String(output || '').split(/\r?\n/).filter((l) => SKIP_MARK.test(l) || skipCount(l).n > 0 || passedTitles(l) !== null);
export function greenSkipLine(lines) {
  return 'RED-PROOF-GREENSKIP: ' + Buffer.from(JSON.stringify({ lines: lines.map(String) }), 'utf8').toString('base64url');
}
export function readGreenSkipLine(line) {
  const m = /^RED-PROOF-GREENSKIP: ([A-Za-z0-9_-]+)$/.exec(String(line).trim());
  if (!m) return null;
  try { const sent = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); return sent && Array.isArray(sent.lines) ? sent.lines.filter((l) => typeof l === 'string') : null; } catch { return null; }
}
// Review round 2 (T4): the name the test machine sends for a test red by build: a C# test with its class (two classes may
// share a method name), any other test by its own title.
export const buildRedName = (t) => (t.klass ? `${t.klass}.` : '') + String(t.titles[0]);
// The new tests a plan carries to the test machine, each C# test with its class (a field JSON would drop otherwise).
export const planBuildTests = (list) => (list || []).map((t) => (t.klass ? { ...t, klass: t.klass } : t));
// Review round 2 (T1): the saved log of a test machine's run: the downloaded log, and after it the one-run proof's verdict
// lines this machine said once the log came back (review-brief.mjs --proof-log reads them).
// 2026-12-20 (second read of PR 118): `refused`: this machine refused the proof after the test machine proved it (a new test
// nothing proved): the log holds the refusal, never the PROVED line a reviewer would read.
export function remoteLogBody(remoteLog, said, oneRun, redCheck = false, refused = false) {
  if (refused && !redCheck) {
    const own = (said || []).filter((l) => /^\s*TEST NOT PROVEN|^RED-PROOF: NOT PROVED/.test(l));
    if (own.length) return String(remoteLog).split(/\r?\n/).filter((l) => !/^RED-PROOF: PROVED/.test(l)).join('\n') + '\n' + own.join('\n') + '\n';
  }
  // A red check is judged here only (the machine does not know the new tests): its own verdict lines are left out of the log.
  if (redCheck) {
    const mine = /^\s*TEST (?:✓|OPEN)|^RED-PROOF: (?:RED CHECK ✓|NOT PROVED|could not write)/;
    const own = (said || []).filter((l) => mine.test(l)), rest = String(remoteLog).split(/\r?\n/).filter((l) => !/^\s*TEST (?:✓|OPEN)|^RED-PROOF: RED CHECK ✓/.test(l)).join('\n');
    return rest + (own.length ? '\n' + own.join('\n') + '\n' : '');
  }
  const verdict = oneRun ? (said || []).filter((l) => /^\s*TEST (?:✓|NOT PROVEN)|^RED-PROOF: (?:PROVED|NOT PROVED|could not write)/.test(l)) : [];
  return String(remoteLog) + (verdict.length ? '\n' + verdict.join('\n') + '\n' : '');
}
export function readOldRedLine(line) {
  const m = /^RED-PROOF-OLDRED: ([A-Za-z0-9_-]+)$/.exec(String(line).trim());
  if (!m) return null;
  try {
    const sent = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
    return sent && Array.isArray(sent.names) ? sent.names.filter(n => typeof n === 'string') : null;
  } catch { return null; }
}
// 2026-11-20 (V1): the passing run's own line. The test machine prints it when its passing run ends well, so the machine
// that asked saves the passing-run fact then, not only when the whole command ends (a stopped proof kept nothing).
export const greenLine = () => 'RED-PROOF-GREEN: passed';
export const isGreenLine = (line) => String(line).trim() === 'RED-PROOF-GREEN: passed';

// 2026-11-20 (V1): every caught-break line the proof prints ends in a fixed tail with the break's id and the id of the
// code tree it was caught on: `[break=<16 hex> tree=<40-64 hex>]`. A later run skips a break only when the session log
// holds such a line from an earlier red-proof command (sessionCaught). The record alone is a file the author can write.
export const caughtTail = (id, tree) => ` [break=${id} tree=${tree}]`;
const TAIL_LINE = /^[ \t]*(?:BREAK ✓|ran) .*\[break=([0-9a-f]{16}) tree=([0-9a-f]{40,64})\][ \t]*\r?$/gm;
// The break ids and tree ids of the caught lines in a text, as "<id> <tree>" keys.
export function caughtTails(text) {
  // A caught break has its tail on its run line and again on the report line: each key once (2026-11-20, U2).
  return [...new Set([...String(text).matchAll(TAIL_LINE)].map(m => m[1] + ' ' + m[2]))];
}
// The caught lines this session's log holds, from the results of earlier red-proof commands only (a tool call whose
// command runs red-proof, or a `sanad.mjs round` that ran it, and the result that answers it). Reads the newest session log of the repository, the way
// note-check.mjs finds it (transcriptCandidates), in chunks, and looks at tool results the way the hooks' scanner does
// (the result's content and the host's stdout/stderr fields). { found, why, keys }: found is false when no log is
// found or it cannot be read; then no break is resumed. THE LIMIT that stays: a command that names red-proof can print
// such a line by hand; the author writes that command in the open, where the review reads it.
// 2026-11-20 (U2): does a shell command RUN red-proof.mjs: a command word `node` (or `node.exe`, after env, timeout, time or
// nohup) with red-proof.mjs as its script argument. A mention inside cat, grep, echo, type, Get-Content, a comment or a
// quoted string given to another program is no run. Words are split at ; && || | and line breaks outside quotes.
export function runsRedProof(command) {
  const text = String(command ?? '');
  const segs = [];
  let words = [], cur = '', has = false, quote = '', i = 0;
  const endWord = () => { if (has) words.push(cur); cur = ''; has = false; };
  const endSeg = () => { endWord(); if (words.length) segs.push(words); words = []; };
  for (; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = '';
      else if (c === '\\' && quote === '"' && i + 1 < text.length && /[\\$"`]/.test(text[i + 1])) cur += text[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; has = true; continue; }
    if (c === '#' && !has) { while (i < text.length && text[i] !== '\n') i++; endSeg(); continue; }
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '\r') {
      // A lone `&` at the start of a segment is the PowerShell call operator; any other of these ends the segment.
      if (c === '&' && !has && !words.length && text[i + 1] !== '&') continue;
      endSeg(); while (i + 1 < text.length && (text[i + 1] === c || (c === '&' && text[i + 1] === '&'))) i++; continue;
    }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    cur += c; has = true;
  }
  endSeg();
  const base = (w) => String(w).split(/[\\/]/).pop().toLowerCase();
  const WRAP = new Set(['env', 'timeout', 'time', 'nohup', 'command', 'exec']);
  return segs.some(w => {
    let k = 0;
    while (k < w.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[k]) || WRAP.has(base(w[k])) || (k > 0 && /^-?[0-9.]+[smhd]?$/.test(w[k])))) k++;
    if (k >= w.length || !/^(node|nodejs)(\.exe)?$/.test(base(w[k]))) return false;
    for (let j = k + 1; j < w.length; j++) {
      if (w[j] === '--') continue;
      if (/^-/.test(w[j]) || /^[0-9]+$/.test(w[j])) continue;
      return base(w[j]) === 'red-proof.mjs';
    }
    return false;
  });
}
export async function sessionCaught(repo) {
  const out = { found: false, why: '', keys: new Set() };
  let file = '';
  try { file = (await import('./note-check.mjs')).transcriptCandidates(repo)[0] || ''; }
  catch { out.why = 'the session log finder could not be loaded'; return out; }
  if (!file) { out.why = 'no session log was found'; return out; }
  // 2026-12-20 (Codex attack on PR 117): the steps run the proof inside `sanad.mjs round`, which shows each line of a step
  // behind "  | ". The one form of that call the push guard credits counts (trusted.mjs isRoundRun), by those lines only.
  // A run in the background ends in its finish notice: its output file is read as trusted.mjs reads it for the receipts.
  let trusted = null;
  try { trusted = await import('./trusted.mjs'); } catch { /* only plain runs of this session are read */ }
  const kindOf = (command, msys = true) => (runsRedProof(command) ? 'plain' : trusted && trusted.isRoundRun(command, { msys }) ? 'round' : '');
  const read = (text, kind) => {
    const s = kind === 'round' ? String(text).split(/\r?\n/).filter((l) => l.startsWith('  | ')).map((l) => l.slice(4)).join('\n') : String(text);
    // The result must hold a report line of the run itself (a RED-PROOF: line), not only text that looks like a caught line.
    if (/^[ 	]*RED-PROOF: /m.test(s)) for (const k of caughtTails(s)) out.keys.add(k);
  };
  const ids = new Map();
  const feed = (l) => {
    if (l.startsWith('{"type":"api-request')) return;
    const call = l.includes('"tool_use"') && (l.includes('red-proof') || l.includes('sanad.mjs'));
    const result = l.includes('"tool_result"') && l.includes('tree=');
    if (!call && !result) return;
    let entry; try { entry = JSON.parse(l); } catch { return; }
    const content = entry && entry.message && entry.message.content;
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'tool_use' && b.id && b.input && typeof b.input.command === 'string') { const kind = kindOf(b.input.command, b.name === 'Bash'); if (kind) ids.set(b.id, kind); }
      else if (b.type === 'tool_result' && b.tool_use_id && ids.has(b.tool_use_id)) {
        let s = '';
        if (typeof b.content === 'string') s += b.content;
        else if (Array.isArray(b.content)) for (const c of b.content) if (c && typeof c.text === 'string') s += c.text + '\n';
        const r = entry.toolUseResult;
        if (r && typeof r === 'object') { if (typeof r.stdout === 'string') s += '\n' + r.stdout; if (typeof r.stderr === 'string') s += '\n' + r.stderr; }
        read(s, ids.get(b.tool_use_id));
      }
    }
  };
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const dec = new StringDecoder('utf8'), buf = Buffer.alloc(4 * 1024 * 1024);
    let carry = '';
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      const parts = (carry + dec.write(buf.subarray(0, n))).split('\n');
      carry = parts.pop();
      parts.forEach(feed);
    }
    feed(carry + dec.end());
  } catch { out.keys.clear(); out.why = 'the session log could not be read'; return out; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ } }
  try { for (const r of trusted ? trusted.sessionRuns(file) : []) { const kind = kindOf(r.command, r.tool === 'Bash'); if (kind) read(r.output, kind); } } catch { /* the runs read above stand */ }
  out.found = true;
  return out;
}
// What the resume line says about the breaks the record holds but that were not resumed.
const refusedWhy = (sess) => sess.why || "no earlier line of this session's log shows them caught";
export const resumeNote = (refused, why) => (refused > 0 ? '; ' + refused + ' more saved for this tree but refused: ' + why : '');

// The new tests the old-code run failed (2026-11-20): a failing name IS the test, never merely holds its title. The
// name equals the test's last title or its full title path (joined by a separator a runner uses), or ends with one
// of them right after such a separator (a file or suite prefix), compared whole and without case. A name that fits
// two new tests credits neither of them. Gives { file, line, title } for each credited test.
const NAME_SEPARATORS = [' > ', ' › ', '::', '.'];
// A parameterized .NET test fails as `Class.Method(quantity: 2)` (2026-11-20): its argument list is cut before matching.
// A vitest or jest name that starts with a test file ("a.test.js > suite > test") names that file: the new test must be
// in the same file (an old test file's failure never credits a test of another file). No file in the name: any file.
const TEST_FILE_PART = /\.[cm]?[jt]sx?$/i;
const sameFile = (a, b) => {
  const x = String(a).split(String.fromCharCode(92)).join('/').toLowerCase(), y = String(b).split(String.fromCharCode(92)).join('/').toLowerCase();
  return x === y || x.endsWith('/' + y) || y.endsWith('/' + x);
};
// 2026-12-16 (Codex review PR 113 round 2, family 7: F7, F8, F9): names match exactly, case included (TestApi never credits
// TestAPI); a name's test file credits only that file: a relative path equals the test's file (or the file under the
// proof's folder `cwd`, as the runner prints it from there), an absolute path (node's TAP, a kept copy) ends with "/" and
// the test's file; a suffix of a relative path (legacy/tests/x.py for tests/x.py) is another file. A .NET name that carries
// its class (Namespace.Class.Method) credits only a test of that exact class (OldTests.Save never credits NewTests.Save).
// Round 3 (Codex fred red-proof:1201, 1206): `roots`, the folders the run ran in (the repository, its kept copies): an
// absolute path then credits only <root>/<the test's file>, never a file of another folder that ends the same way
// (C:/repo/legacy/tests/a.test.cjs for tests/a.test.cjs). A class name is read with any letter (OldTésts is a class).
export function redOldMatches(newTests, names, { cwd = '', roots = null } = {}) {
  const tests = (newTests || []).filter(t => Number.isInteger(t.line) && Array.isArray(t.titles) && t.titles.length);
  const forms = tests.map(t => {
    const titles = [...(Array.isArray(t.suites) ? t.suites : []), ...t.titles].map(x => String(x).trim());
    return [...new Set([titles[titles.length - 1], ...NAME_SEPARATORS.map(sep => titles.join(sep))])];
  });
  const slash = (p) => String(p).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  const under = slash(cwd).replace(/\/+$/, '');
  const rootsAt = Array.isArray(roots) ? rootForms(roots) : null;
  const fileIs = (printed, file) => {
    const p = slash(printed), f = slash(file);
    if (/^(?:[A-Za-z]:)?\//.test(p)) return rootsAt ? rootsAt.some((r) => samePath(p, r + '/' + f)) : p.endsWith('/' + f);
    return p === f || (Boolean(under) && under !== '.' && path.posix.normalize(under + '/' + p) === f);
  };
  const classOk = (n, t) => {
    const bare = dotnetBare(n).trim();
    if (!t.klass || !/^[\p{L}\p{M}\p{N}_.`+]+$/u.test(bare) || !bare.includes('.')) return true;
    const parts = bare.split('.');
    return parts[parts.length - 2].split('+').pop() === String(t.klass);
  };
  const credited = new Set();
  // The tests a name fits: the longest form wins (a name with its suite in it belongs to the test with that suite).
  // Review of light path A (2026-12-01, task 2 hole 7): a name that carries more than the bare title (its suites, its file)
  // fits a test that sits in suites only when it carries those suites too: an older test of another suite with the same
  // title never proves a new one. A C# test's second title is its display name, not a suite, so it is left as before.
  const ends = (n, f) => n === f || NAME_SEPARATORS.some(sep => n.endsWith(sep + f));
  // 2026-12-16 (Codex review PR 113, family 7: F6): a test that is not .NET is credited only by a name whose suite path is
  // the test's own, exactly, both ways: the name split at one runner separator, a leading test file taken off, equals the
  // test's suites and titles. "TestOld > test_save" credited a module-level test_save (a name only had to end with the
  // title); a bare title credited a test inside a suite. A .NET test keeps its class reading below.
  const dotnetFile = (t) => /\.(?:cs|fs|vb)$/i.test(String(t.file || ''));
  const paths = tests.map(t => [...(Array.isArray(t.suites) ? t.suites : []), ...t.titles].map(x => String(x).trim()));
  const exact = (n, i) => [null, ...NAME_SEPARATORS].some((sep) => {
    const parts = (sep ? n.split(sep) : [n]).map(p => p.trim());
    if (parts.length > 1 && (TEST_FILE_PART.test(parts[0]) || PY_FILE.test(parts[0]))) parts.shift();
    return parts.length === paths[i].length && parts.every((p, k) => p === paths[i][k]);
  });
  const fits = (n, t, i, f) => (dotnetFile(t) ? ends(n, f) && classOk(n, t) : f === forms[i][0] && exact(n, i));
  const fitting = (n, file) => {
    const fit = tests.map((t, i) => ({ t, len: Math.max(0, ...forms[i].filter(f => fits(n, t, i, f)).map(f => f.length)) }))
      .filter(x => x.len > 0 && (!file || fileIs(file, x.t.file)));
    const best = Math.max(0, ...fit.map(x => x.len));
    return fit.filter(x => x.len === best);
  };
  for (const raw of names || []) {
    let n = String(raw).trim();
    let file = null;
    const parts = n.split(' > ');
    // 2026-12-15 (owner, 1.5.0 item 21): a pytest name starts with its .py test file (pytestFailures).
    if (parts.length > 1 && (TEST_FILE_PART.test(parts[0].trim()) || PY_FILE.test(parts[0].trim()))) file = parts[0].trim();
    // 2026-11-20: the exact name first; a trailing `(...)` is cut as an argument list only when the exact name fits no test.
    let top = fitting(n, file);
    if (!top.length && !n.includes(' > ')) { const bare = dotnetBare(n).trim(); if (bare !== n) { n = bare; top = fitting(n, file); } }
    // 2026-11-20: two tests with one method name in different classes: the class the name carries tells them apart.
    // The name can tell them apart only when it carries a class (Namespace.Class.Method) that fits just one of them.
    if (top.length > 1) {
      const segs = n.split(/[.+]/);
      const byClass = top.filter(x => x.t.klass && segs.slice(0, -1).includes(String(x.t.klass)));
      if (byClass.length === 1) top = byClass;
    }
    if (top.length === 1) credited.add(top[0].t);
  }
  return tests.filter(t => credited.has(t));
}
// A path compared as the file system compares it: a drive letter (Windows) in any case.
const samePath = (a, b) => (/^[A-Za-z]:\//.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b);
// Each root as given and as the file system resolves it (a runner prints the real path: /private/var for /var on macOS),
// with forward slashes and no trailing one.
const rootForms = (roots) => [...new Set((roots || []).flatMap((r) => { let real = r; try { real = fs.realpathSync.native(r); } catch { /* not there */ } return [r, real]; })
  .map((r) => String(r).replace(/\\/g, '/').replace(/\/+$/, '')))];
// The failing names with a file under one of `roots` given relative to it: the test machine sends them so, since the
// machine that asked knows no folder of the test machine's (redOldMatches with no root credits no absolute path).
export function relativeNames(names, roots) {
  const bases = rootForms(roots).map((r) => r + '/');
  return (names || []).map((n) => {
    const parts = String(n).split(' > ');
    const p = parts[0].replace(/\\/g, '/');
    const base = /^(?:[A-Za-z]:)?\//.test(p) && bases.find((b) => samePath(p.slice(0, b.length), b));
    return base ? [p.slice(base.length), ...parts.slice(1)].join(' > ') : String(n);
  });
}
export function redOldTests(newTests, names, opts = {}) {
  return redOldMatches(newTests, names, opts).map(t => ({ file: t.file, line: t.line, title: String(t.titles[t.titles.length - 1]) }));
}
// 2026-12-16 (Codex review PR 113, family 7: F1, F2, F3): the old-code run's failing names that count as red. A test is red
// on the old code only when every failure line its runner printed for it (each parameter case: a dotnet theory prints one
// name per case, the same name without its arguments) names it and gives an assertion reason, or is 'missing' (an element
// green found). 'other' (a FileNotFoundError, any exception), 'setup', 'unrun' or a failure with no reason is not sure: it
// is not counted, and it takes every other line of the same test with it.
// The RED ✓ verdict, the one-run list, the saved facts and the names the test machine sends all read this list.
// 2026-12-16 (Codex review PR 113 round 2, family 7): also never sure: a dotnet name with an argument list (a theory case:
// a parametrised test), a name the runner printed twice (dup), a test absentImports names (no test of its file ran), and a
// pytest test outside its strict rule (pytestFailures).
export function sureRedNames(why) {
  const list = (Array.isArray(why) ? why : []).filter(Boolean);
  const base = (w) => (w.runner === 'dotnet' ? dotnetBare(w.name) : String(w.name)).trim().toLowerCase();
  const sure = (w) => !w.dup && !(w.runner === 'dotnet' && dotnetBare(w.name).trim() !== String(w.name).trim())
    && (w.kind === 'assert' || w.kind === 'missing') && String(w.why || '').trim() !== '';
  const doubt = new Set(list.filter((w) => !sure(w)).map(base));
  return list.filter((w) => sure(w) && !doubt.has(base(w))).map((w) => String(w.name));
}

// The breaks a --changed-since run keeps (2026-11-16): a break whose file is among `changed` (repository paths, as
// git prints them), or whose mustFail names a test in a changed test file (caughtTestFiles: a declared title holds
// the part, or, when no title does, the file's text). On Windows a path matches in any case.
// 2026-12-15 (owner, 1.5.0 item 39: "rerun only what the change can affect … same file or a direct importer; anything it
// is not sure about is rerun"): every break when the change is not sure (a settings or lock file, a test helper, a deleted
// file, a kind of file whose readers are not traced) or the break's own file is not (rerun-scope.mjs affects). sinceScope
// gives each break with its reason, for the RERUN and SKIPPED lines. `known(file)` whether a repository file is there,
// `exists(file)` whether a changed file is still there; `record` the load record of the tree at the ref (rerun-scope.mjs
// loadsAt): without one nothing is sure, so every break runs again.
export function sinceScope(breaks, changed, textOf, platform = process.platform, { known = null, exists, record = null } = {}) {
  const tests = changed.filter(f => TEST_FILE.test(String(f).replace(/\\/g, '/')));
  const extra = (b) => (tests.length > 0 && caughtTestFiles(tests, (b.mustFail || []).map(String), textOf).length > 0 ? 'a changed test file holds a test its mustFail names' : '');
  return scopeItems(breaks, changed, { textOf, known, platform, extra, record, exists: exists || (() => true) });
}
export function keptSince(breaks, changed, textOf, platform = process.platform, opts = {}) {
  return sinceScope(breaks, changed, textOf, platform, opts).filter(a => a.rerun).map(a => a.item);
}

// The id of the tree a proof runs on: the working tree as git would commit it (the same temporary-index
// way remote-sync.sh builds the tree it sends), or a commit's tree. When that fails: HEAD's tree, marked
// "dirty" when the folder has changes.
export function treeId(repo, commit = '') {
  const g = (args, env = {}) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...env } }).trim();
  if (commit) { try { return g(['rev-parse', commit + '^{tree}']); } catch { return 'unknown'; } }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-proof-index-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
    g(['read-tree', 'HEAD'], env);
    g(['add', '-A'], env);
    return g(['write-tree'], env);
  } catch {
    try { return g(['rev-parse', 'HEAD^{tree}']) + (g(['status', '--porcelain']) ? ' dirty' : ''); } catch { return 'unknown'; }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// A round's trees (a Set) do not name one known version: more than one, or one that is unknown. Round 4: treeId's fallback
// "<HEAD tree> dirty" names no version (two different edits read the same), so it is unknown too.
export const roundMixed = (trees) => trees.size !== 1 || [...trees].some((t) => !t || t === 'unknown' || / dirty$/.test(t));

// The DisplayName of each test method in a C# test file, with the method it names.
export function displayNames(text) {
  const src = String(text);
  const names = [...src.matchAll(/DisplayName\s*=\s*"((?:[^"\\]|\\.)*)"/g)];
  const methods = [...src.matchAll(/\b(?:public|internal|private|protected)\s+(?:static\s+)?(?:async\s+)?(?:void|Task|ValueTask)(?:<[^>]*>)?\s+(\w+)\s*\(/g)];
  const pairs = [];
  names.forEach((n, i) => {
    const m = methods.find(x => x.index > n.index);
    if (m && (i + 1 >= names.length || m.index < names[i + 1].index)) pairs.push({ display: n[1].replace(/\\(.)/g, '$1'), method: m[1] });
  });
  return pairs;
}

// The names a fix file adds that the tests use, when the file only adds lines (2026-11-10: a file in --files
// only added the new error message; the old code could not compile against the new tests, SETUP, and the
// whole proof ran again). Such a file stays at the fixed version for the old-code run: its new names exist,
// and every line the old code had is the same. A name counts when it is declared in an added line (`Name =`,
// `Name(`, `Name {`, or `Name:` in a script file), not in the old file, and a whole word in the test files'
// code (`testText` as testCode reads it).
export function addedNames(diff, oldText, testText, file = '') {
  return namesOnAddedLines(addedLines(diff), oldText, testText, file);
}

function addedLines(diff) {
  const lines = String(diff).split(/\r?\n/);
  const hunk = lines.findIndex(l => l.startsWith('@@ '));
  if (hunk >= 0 && lines.slice(0, hunk).some(l => l.startsWith('old mode '))) return [];
  const body = hunk < 0 ? lines : lines.slice(hunk + 1);
  if (body.some(l => l.startsWith('-'))) return []; // A changed or deleted line may hold the fix.
  return body.filter(l => l.startsWith('+')).map(l => l.slice(1));
}

function namesOnAddedLines(added, oldText, testText, file) {
  const colon = /\.(?:[cm]?[jt]sx?)$/i.test(file) ? '|:' : '';
  const word = (n) => new RegExp(`(?<![\\w$])${n}(?![\\w$])`);
  const names = new Set();
  for (const line of added) {
    for (const m of line.matchAll(/\b[A-Za-z_]\w*[A-Z_]\w*\b/g)) {
      const n = m[0];
      if (n.length < 6 || names.has(n)) continue;
      const declared = new RegExp(`(?:^|[^.\\w$])${n}\\s*(?:=(?![=>])|=>|\\{|\\(${colon})`).test(line);
      if (declared && !word(n).test(oldText) && word(n).test(testText)) names.add(n);
    }
  }
  return [...names];
}

// A test file as code only (2026-11-15: a comment, `// … (QuestionService.PictureNotAllowedMessage).`, kept a fix
// file at the fix for the old-code run; it called a helper of another file that went back, and the old code did
// not compile: SETUP). Comments (//, ///, /* */) and the text of strings are left out (size-check.mjs codeLines and
// codeOnly): a name there is no compile-time use. The code inside an interpolated string stays: `${X}` in a
// template, {X} in a C# $"…" string. A test file without // comments (Python) is read whole.
export function testCode(text, file = '') {
  const src = String(text);
  if (!/\.(?:cs|[cm]?[jt]sx?|go)$/i.test(file)) return src;
  const code = codeLines(src);
  const cs = /\.cs$/i.test(file);
  return src.split(/\r?\n/).map((line, i) => (code[i] ? [codeOnly(line), ...interpolated(line, cs)].join(' ') : '')).join('\n');
}
// The code inside one line's interpolated strings.
function interpolated(line, cs) {
  if (!cs) return [...line.matchAll(/\$\{([^{}]*)\}/g)].map(m => m[1]);
  const at = line.search(/\$@?"|@\$"/);
  return at < 0 ? [] : [...line.slice(at).matchAll(/(?<!\{)\{(?!\{)([^{}]+)\}/g)].map(m => m[1]);
}

function codeNames(text) {
  return new Set(text.match(/[$_\p{ID_Start}][$\p{ID_Continue}]*/gu) || []);
}

// 2026-12-11 (owner, PR 1, node:test proofs): a TAP report (node --test) writes each failure's details as YAML after its result line,
// `  error: |-` and `  error: 'test failed'` among them; those are a test's failure, not a compiler's, so a TAP report's
// YAML blocks (from a `---` right after an `ok`/`not ok` line to its `...`) are not read here.
export function compilerErrors(output) {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  const tap = lines.some(l => /^TAP version \d+\s*$/.test(l));
  let yamlEnd = null; // the `...` line that ends the YAML block being skipped (at the `---` line's indent)
  return lines.filter((l, i) => {
    if (tap && yamlEnd === null && /^\s*---\s*$/.test(l) && /^\s*(?:not )?ok \d+\b/.test(lines[i - 1] || '')) { yamlEnd = l.replace(/-+\s*$/, '...'); return false; }
    if (yamlEnd !== null) { if (l.trimEnd() === yamlEnd) yamlEnd = null; return false; }
    return /(?:^|:\s*|\s+-\s+)\s*(?:fatal\s+)?error\s+[A-Z]+\d+\s*:/i.test(l) ||
      /(?:^|:\s*|\s+-\s+)\s*(?:fatal\s+)?error\s*:/.test(l);
  });
}

// 2026-11-20: a missing name hid a second compiler error. Account for each error at its own location.
function missingTestNames(errors, names, testNames, textAt) {
  if (!names.size) return [];
  const missing = new Set();
  const sites = new Map(), inference = [];
  for (const line of errors) {
    const at = /^\s*(.+?)(?:\((\d+),(\d+)(?:,\d+,\d+)?\)|:(\d+):(\d+))\s*(?::| -)?\s*error\s+(CS\d+|TS\d+)\s*:\s*(.*)$/i.exec(line);
    if (!at) return [];
    const [, file, csLine, csCol, tsLine, tsCol, rawCode, message] = at;
    const code = rawCode.toUpperCase();
    const refs = [...testNames].filter(([f]) => sameFile(file, f));
    if (refs.length !== 1) return [];
    const [testFile, namesInTest] = refs[0];
    const row = Number(csLine || tsLine), column = Number(csCol || tsCol);
    const project = /\[[^\]]+\.(?:cs|fs|vb)proj\]\s*$/.exec(message)?.[0] || '';
    const site = `${file.replace(/\\/g, '/')}:${row} ${project}`;
    // C# cannot infer a deconstruction or an out variable when the call itself cannot resolve.
    if (/^CS(?:8130|8183|8197)$/.test(code)) { inference.push({ site, code, testFile, row, column }); continue; }
    let name;
    if (/^CS(?:0103|0234|0246|0117|1061|1739)$/.test(code)) {
      name = /(?:The (?:type or namespace )?name|definition for|parameter named) '([^']+)'/.exec(message)?.[1];
    } else if (/^TS(?:2304|2305|2339|2459|2551|2614|2694|2724)$/.test(code)) {
      name = /(?:Cannot find name|(?:has no|no) exported member|Property|declares) '([^']+)'/.exec(message)?.[1];
    }
    if (!name || !names.has(name) || !namesInTest.has(name)) return [];
    missing.add(name);
    if (!sites.has(site)) sites.set(site, []);
    sites.get(site).push({ code, column });
  }
  for (const { site, code, testFile, row, column } of inference) {
    const causes = code === 'CS8130' ? ['CS0103', 'CS0117', 'CS1061', 'CS1739'] : ['CS0117', 'CS1061', 'CS1739'];
    let source;
    try { source = textAt(testFile).split(/\r?\n/)[row - 1]; } catch { return []; }
    if (!source || !sites.get(site)?.some(primary => {
      const start = Math.min(column, primary.column), end = Math.max(column, primary.column);
      return causes.includes(primary.code) && start > 0 && end <= source.length && !source.slice(start - 1, end - 1).includes(';');
    })) return [];
  }
  return [...missing];
}

// The KEY=VALUE lines of an env file. `bad` holds the numbers of the lines that are not, never their
// text: a line may hold a password.
export function parseEnvFile(text) {
  const vars = {}, bad = [];
  String(text).replace(/^﻿/, '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!m) { bad.push(i + 1); return; }
    let value = m[2].trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1);
    vars[m[1]] = value;
  });
  return { vars, bad };
}

// 2026-12-16 (Codex review PR 113, family 9: F10): a folder is inside the repository when the path from the repository to
// it is the repository itself or goes down only (its first part is not "..", and it is not on another drive).
// Round 2 (F19): both are read through their links (realpath); a folder that cannot be read so is not inside.
// Round 3 (Codex fred red-proof:1459): repoPath gives the folder spelled from the repository (null: not inside), so a
// --cwd reached through a link (/work/1 → /work/repo/sub) is <repo>/sub in every later use: a kept copy joins `sub`, never
// `../1` (another copy beside it).
export function repoPath(repo, dir) {
  let rel;
  try { rel = path.relative(fs.realpathSync(path.resolve(repo)), fs.realpathSync(path.resolve(dir))); } catch { return null; }
  return !path.isAbsolute(rel) && rel.split(/[\\/]/)[0] !== '..' ? path.join(path.resolve(repo), rel) : null;
}
export const insideRepo = (repo, dir) => repoPath(repo, dir) !== null;

// Round 3 (Codex fred red-proof:2830, 1635, 2824): writes `next` (null: removes the file) only when the file is still
// `expect` (its sha-256; null: no file), and says whether it did. The file is first moved aside in its own folder (one
// rename), read there and written new only if no file took its place ('wx'), so an editor's save between the check and the
// write is never overwritten: a save made before the move is moved back, one made after it stays. A file that cannot be
// moved (held open on Windows) is checked and written as before.
// Round 4: a link written to is never moved: the file it points to is swapped (main wrote through it); a link that points to
// another link that does not exist is refused. A link removed is the link itself, never its file (as main removed it). A file
// written new gets the moved file's mode back (an executable stays one); one that did not exist gets `mode` when given (the
// put-back of a file the proof removed: its mode in the backup's manifest).
export function swapIf(target, expect, next, mode = null) {
  const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
  if (next !== null && isLink(target)) {
    let real;
    try { real = fs.realpathSync(target); } catch { real = path.resolve(path.dirname(target), fs.readlinkSync(target)); }
    if (real === target || isLink(real)) throw new Error(`${target} is a link whose file cannot be found, so the proof does not write it`);
    return swapIf(real, expect, next, mode);
  }
  const shaOf = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const aside = `${target}.red-proof-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  if (expect !== null) {
    try { mode = fs.statSync(target).mode & 0o7777; fs.renameSync(target, aside); } catch (e) {
      if (e.code === 'ENOENT') return false;
      if (shaOf(target) !== expect) return false;
      if (next === null) fs.rmSync(target); else fs.writeFileSync(target, next);
      return true;
    }
    if (shaOf(aside) !== expect) {
      try { fs.linkSync(aside, target); } catch { if (!fs.existsSync(target)) { fs.renameSync(aside, target); return false; } }
      fs.rmSync(aside, { force: true });
      return false;
    }
  }
  if (next !== null) {
    try { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, next, { flag: 'wx' }); if (mode !== null) fs.chmodSync(target, mode); } catch (e) {
      if (e.code !== 'EEXIST' && expect !== null) fs.renameSync(aside, target);
      else if (expect !== null) fs.rmSync(aside, { force: true });
      if (e.code === 'EEXIST') return false;
      throw e;
    }
  }
  if (expect !== null) fs.rmSync(aside, { force: true });
  return true;
}

// Hides each env value of 6 or more characters, and each Password=/Pwd= part of a connection string,
// wherever a test prints it. Only what is shown or logged is hidden; failing tests are read unhidden.
export function hider(values) {
  const secrets = new Set();
  for (const value of values) {
    if (value.length >= 6) secrets.add(value);
    for (const part of value.split(';')) {
      const m = /^\s*(?:password|pwd)\s*=\s*(.+?)\s*$/i.exec(part);
      if (m && m[1].length >= 3) secrets.add(m[1]);
    }
  }
  const list = [...secrets].sort((a, b) => b.length - a.length);
  return (text) => list.reduce((t, s) => t.split(s).join('***'), String(text));
}

// The scripts the test machine needs: this one and every script it imports, followed through their own
// imports (2026-11-14: a new shared import, is-main.mjs, was missing from a hand-written list, and every
// proof on the test machine stopped with "Cannot find module").
export function proofScripts(dir) {
  const list = ['red-proof.mjs'];
  for (let i = 0; i < list.length; i++) {
    const text = fs.readFileSync(path.join(dir, list[i]), 'utf8');
    for (const m of text.matchAll(/^\s*import\b[^;]*?\bfrom\s+['"]\.\/([\w.-]+\.mjs)['"]/gm)) if (!list.includes(m[1])) list.push(m[1]);
  }
  return list;
}

// A `dotnet` command: its executable is dotnet or dotnet.exe, by any path.
export function isDotnetCommand(command) {
  return /^dotnet(?:\.exe)?$/i.test(String(command[0] || '').split(/[\\/]/).pop());
}

// The tests a command picks by name (light path A review, round 2): a vitest/jest `-t`/`--testNamePattern`, a node
// `--test-name-pattern`, or a dotnet `--filter`. A function that says whether a test (titles, suites, C# class) is picked;
// null when the command picks no tests by name (every test of its files runs), or the pick cannot be read.
// Round 4: a dotnet --filter picks only as `FullyQualifiedName` or `Name` with `=` or `~` (a bare word is
// `FullyQualifiedName~`), joined by `|`. The namespace is not known, so a test "may" run by a clause when the clause could
// name it (= : the full name ends with class.method; ~ : a dotted tail of the word is in class.method), and is picked only
// when the word names its class. With `tests` (the new tests the pick is for), each clause must may-name exactly one of
// them, and name its class; anything else (another property, !=, !~, &, a clause that may run two or none) gives no pick
// (null): every new test stays, as main kept them all.
export function nameFilterOf(command, tests = null) {
  const args = (command || []).slice(1).map(String);
  const value = (names) => {
    for (let i = 0; i < args.length; i++) for (const n of names) {
      if (args[i] === n && args[i + 1] !== undefined) return args[i + 1];
      if (args[i].startsWith(n + '=')) return args[i].slice(n.length + 1);
    }
    return null;
  };
  const pattern = value(['-t', '--testNamePattern', '--test-name-pattern']);
  if (pattern !== null) {
    let rx;
    try { rx = new RegExp(pattern); } catch { return null; }
    return (t) => rx.test([...(t.suites || []), ...t.titles].join(' ')) || rx.test(String(t.titles[t.titles.length - 1]));
  }
  const filter = isDotnetCommand(command) ? value(['--filter']) : null;
  if (filter === null) return null;
  const clauses = filter.split('|').map((c) => {
    const m = /^\s*(?:FullyQualifiedName|Name)\s*(=|~)\s*([^=~!&()]+?)\s*$/.exec(c);
    return m ? { op: m[1], w: m[2] } : /^\s*[^=~!&()\s][^=~!&()]*$/.test(c) ? { op: '~', w: c.trim() } : null;
  });
  if (clauses.some((c) => !c)) return null;
  const nameOf = (t) => `${t.klass ? t.klass + '.' : ''}${t.titles[0]}`;
  const may = (c, t) => (c.op === '=' ? c.w === nameOf(t) || c.w.endsWith('.' + nameOf(t))
    : c.w.split('.').some((_, i, s) => nameOf(t).includes(s.slice(i).join('.'))));
  const picks = (c, t) => may(c, t) && Boolean(t.klass) && c.w.split('.').includes(t.klass);
  if (tests && clauses.some((c) => { const hit = tests.filter((t) => may(c, t)); return hit.length !== 1 || !picks(c, hit[0]); })) return null;
  return (t) => clauses.some((c) => picks(c, t));
}

// The changed test files a test command runs (2026-11-15). A dotnet command runs the C#, F# and VB tests and any
// other command the rest, so the server proof and the page proof of one task each answer for their own files.
// A command that runs in a subfolder of the repository (`cwd`, as --cwd gives it) runs the test files under it.
// When the command's own words name some of them (a file or folder path; for dotnet also a test class by its
// file's name, as a --filter does), only those: one side may be proved by two commands, each its own record entry.
// 2026-12-16 (Codex review PR 113, family 35: F8): a command keeps only its own language's test files (proofLanguage): a
// pytest proof kept every file that was not .NET, so it answered for the page's tests too. A program of no known language
// keeps every file that is not .NET, as every command that is not dotnet did before (more is asked of it, never less);
// so does `node <a script of the project>`, which may run any runner (a stand-in for pytest, a project's own test script).
const LANGUAGE_FILES = { py: /\.py$/i, js: /\.[cm]?[jt]sx?$/i, dotnet: /\.(?:cs|fs|vb)$/i };
export function proofLanguage(command) {
  const words = (command || []).map(String);
  const program = String(words[0] || '').split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
  if (program === 'dotnet') return 'dotnet';
  // Round 3 (Codex fred red-proof:1547): a Python project's launcher (`uv run pytest`, `poetry run …`) is read by the
  // program it runs.
  if (/^(?:uv|poetry|pipenv|pdm|hatch|rye|pipx)$/.test(program) && words[1] === 'run') return proofLanguage(words.slice(2));
  if (program === 'uvx') return proofLanguage(words.slice(1));
  if (/^(?:python[\d.]*|py|pytest)$/.test(program)) return 'py';
  if (/^(?:npm|npx|pnpm|yarn|bun|vitest|jest|tsx|mocha)$/.test(program)) return 'js';
  if (/^(?:node|nodejs)$/.test(program)) {
    const script = words.slice(1).find((w) => !w.startsWith('-'));
    if (words.slice(1).includes('--test') || (script && /(?:^|[\\/])node_modules[\\/]/.test(script))) return 'js';
  }
  return '';
}
export function proofScope(command, files, cwd = '') {
  const dotnet = isDotnetCommand(command);
  const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const under = fold(String(cwd).replace(/\\/g, '/').replace(/^(?:\.\/)+|\/+$/g, ''));
  const inCwd = (f) => !under || under === '.' || under === '..' || under.startsWith('../') || fold(f).startsWith(under + '/');
  const language = LANGUAGE_FILES[dotnet ? 'dotnet' : proofLanguage(command)];
  const mine = files.filter(f => (language ? language.test(f) : !LANGUAGE_FILES.dotnet.test(f)) && inCwd(f));
  const words = command.slice(1).map(a => String(a).replace(/\\/g, '/'))
    .map(a => (a.startsWith('-') ? a.slice(a.indexOf('=') + 1 || a.length) : a).replace(/^(?:\.\/)+|\/+$/g, '')).filter(Boolean);
  const paths = words.filter(a => a.includes('/') || /\.\w+$/.test(a));
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = mine.filter(f => paths.some(a => ('/' + f).endsWith('/' + a) || ('/' + a).endsWith('/' + f) || ('/' + f).includes('/' + a + '/')) ||
    (dotnet && words.some(a => new RegExp(`(?<![\\w$])${esc(path.posix.basename(f).replace(/\.\w+$/, ''))}(?![\\w$])`).test(a))));
  return named.length ? named : mine;
}

// The environment of a dotnet run in a kept copy (2026-11-13). The SDK writes the commit id into every
// assembly ("1.0.0+<commit>"), and each sync to the test machine is a new commit, so every copy recompiled
// every project at every proof, about 5 minutes a copy (checked on a two-project build: a new commit with no
// file change recompiled both). Built without it, a new commit recompiles nothing, and a change recompiles
// only its project and those that depend on it. A value the env file or the machine sets is kept. Other
// runners, and the working folder, are left alone.
const SOURCE_REVISION = 'IncludeSourceRevisionInInformationalVersion';
export function copyRunEnv(command, env, platform = process.platform) {
  if (!isDotnetCommand(command)) return env;
  const same = (k) => (platform === 'win32' ? k.toUpperCase() === SOURCE_REVISION.toUpperCase() : k === SOURCE_REVISION);
  if (Object.keys(env).some(same)) return env;
  return { ...env, [SOURCE_REVISION]: 'false' };
}

// A `dotnet test` command's compile check: the same command listing its tests instead of running
// them, so it builds the tree once. Other runners have none (null).
export function compileCheckCommand(command) {
  if (!isDotnetCommand(command) || command[1] !== 'test' || command.includes('--list-tests') || command.includes('-t')) return null;
  const dash = command.indexOf('--', 2);
  return dash < 0 ? [...command, '--list-tests'] : [...command.slice(0, dash), '--list-tests', ...command.slice(dash)];
}

// This run's lines and outputs, for --log. Kept outside main() so a thrown error's line reaches the log too.
const state = { said: [], logs: [], logPath: null, head: '', remoteLog: null };

// A red run is stuck at STUCK_FACTOR times the slowest finished red run, once STUCK_PEERS of them finished.
const STUCK_FACTOR = 2, STUCK_PEERS = 2;
// The unproven check lines a refusal shows before it only counts the rest.
const UNPROVEN_SHOWN = 40;

if (isMain(import.meta.url)) {
  main().catch((e) => { const line = 'RED-PROOF: failed — ' + e.message; state.said.push(line); process.stdout.write(line + '\n'); process.exit(2); });
}

async function main() {
  const argv = process.argv.slice(2);
  const dash = argv.indexOf('--');
  const opts = dash >= 0 ? argv.slice(0, dash) : argv;
  const command = dash >= 0 ? argv.slice(dash + 1) : [];
  const opt = (name) => { const i = opts.indexOf(name); return i >= 0 ? opts[i + 1] : undefined; };
  // 2026-12-20 (owner, 1.6.4 item 8): on the second PC every run of the proof starts in a job box with its whole process
  // tree at above-normal priority (win-job.mjs SANAD_JOB_PRIORITY). The proof sends --above-normal to its copy there only.
  if (opts.includes('--above-normal')) process.env.SANAD_JOB_PRIORITY = 'abovenormal';
  const said = state.said;
  let hide = (text) => text; // set by --test-env: every line shown or logged passes through it
  const runFailed = (r) => !r || r.timedOut || r.error || r.status !== 0;
  // --check-plan (2026-11-19): only the checks that come before any run. No log, no run record, no test machine, no copy.
  const checkPlan = opts.includes('--check-plan');
  // 2026-11-22: each line also goes into the --log file as it is said (the exit handler still writes the whole log
  // again), so `sanad next` sees the passing run and the old-code run while the breaks still run (early review).
  const say = (line) => {
    line = hide(line); said.push(line); process.stdout.write(line + '\n');
    if (state.logPath) { try { fs.appendFileSync(state.logPath, line + '\n'); } catch { /* the exit handler writes it */ } }
  };
  const verdict = (line) => { state.verdict = true; say(line); };
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  // A file swapped in the working folder right now (its backup folder), and the test processes running:
  // a stop or an exit puts the file back and stops them (2026-11-12, S13).
  // 2026-12-16 (Codex review PR 113, family 11: F13): `running` holds each started process's own handle (ChildProcess),
  // so a stop ends exactly the processes this proof started (guardStops).
  let swapped = null;
  const running = new Set();
  // Round 2 (family 11: F23, C12): a process leaves `running` when it exits, and stopLive signals only one that has not
  // exited yet: its number may belong to another process after that.
  const track = (child) => { if (child && child.pid) { running.add(child); child.on('exit', () => running.delete(child)); } return child; };
  const stopLive = (child) => { if (child.exitCode === null && child.signalCode === null) stopTree(child.pid); };
  // Round 3 (Codex fred red-proof:2796): each file a kept copy's run swapped, until that run's clean-up puts it back; a stop
  // puts these back too before it says "files restored".
  const copySwaps = new Set();
  const putCopyBack = (s) => { try { if (s.before === null) fs.rmSync(s.target, { force: true }); else fs.writeFileSync(s.target, s.before); return true; } catch { return false; } };

  function restore(dir) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const problems = [], changed = [];
    for (const entry of manifest.files) {
      const target = path.join(manifest.repo, entry.file);
      // 2026-12-16 (Codex review PR 113, family 9: F11): a file is put back only when it is still what the proof wrote
      // (`wrote`: its sha, or null for a file the proof removed). Already the version before the proof: nothing to do. Any
      // other content is the user's (an edit saved while the proof ran): it is kept, with the backup, and the restore
      // fails (exit 2). It used to be overwritten with the backup. A manifest written before `wrote` restores as before.
      // Round 2 (F22, F21): an entry with no `wrote` was never written (the proof stopped before its first write), so it is
      // left alone; the backup is read before the file's last check, so the check and the write are as close as they can be.
      // Round 3 (Codex fred red-proof:1633, 1635, 2824): a manifest of this version says `v: 2`, and an entry gets `wrote`
      // only once its write is done. An entry with no `wrote` in such a manifest was never written: a file that still is
      // the version before the proof needs nothing, any other is the user's (kept, with its backup). A manifest of an
      // older proof (no `v`) wrote no `wrote`: its files are put back as that proof did. The put-back itself is swapIf, so
      // a save between its check and its write is kept.
      const saved = entry.existed ? fs.readFileSync(path.join(dir, entry.backup)) : null;
      const now = fs.existsSync(target) ? sha(fs.readFileSync(target)) : null;
      const before = entry.existed ? entry.sha : null;
      if (now === before) continue;
      const older = manifest.v !== 2 && !('wrote' in entry);
      if (!older && (!('wrote' in entry) || now !== entry.wrote)) { changed.push(entry.file); continue; }
      if (!swapIf(target, now, saved, Number.isInteger(entry.mode) ? entry.mode : null)) { changed.push(entry.file); continue; }
      if (entry.existed && sha(fs.readFileSync(target)) !== entry.sha) problems.push(entry.file);
    }
    if (changed.length) throw new Error(`${changed.join(', ')} changed while the proof ran, so ${changed.length === 1 ? 'it was' : 'they were'} not put back: your version is kept${problems.length ? `; restore mismatch: ${problems.join(', ')}` : ''}; the version before the proof is in the backup — backups kept in ${dir}`);
    if (problems.length) throw new Error('restore mismatch: ' + problems.join(', ') + ' — backups kept in ' + dir);
    fs.rmSync(dir, { recursive: true, force: true });
    return manifest.files.length;
  }

  if (opt('--restore')) {
    try { say(`RED-PROOF: restored ${restore(opt('--restore'))} file(s)`); process.exit(0); }
    catch (e) { say('RED-PROOF: RESTORE FAILED — ' + e.message); process.exit(2); }
  }
  // 2026-12-15 (owner, 1.5.0 item 21: "run the proofs of one round together"): --round <file> runs every proof of a round
  // in this one command (runRound below), before this process reads anything else, keeps a log or a run record.
  if (opts.includes('--round')) return runRound();

  // --round <file> (2026-12-15, owner, 1.5.0 item 21). Until now a round ran its proofs (one per test command: the page
  // side and the server side, each with the same --old) as separate commands, one after another, each waiting for this PC
  // in turn. One proof sharing a single old-code run among several commands is not simple and safe here: everything a
  // proof reads after its runs (the failing names, the new tests of its command, its record entry, its log, its run record)
  // is for one command. So the round is the smallest version that holds: the file is a JSON list of test commands, each a
  // list of words, or { "command": [words], "cwd": "<folder>" }; every other option of this command (--old, --files,
  // --then-green, --strict-tests, --breaks, …) goes to each of them. This process holds this PC once for the whole round
  // (each proof inherits the hold, so nothing else runs between them), then runs each proof as its own red-proof process,
  // one after another, in the file's order: each is exactly the proof that command would be alone (its own checks, lines,
  // record entry and run record). --log <file> gives proof k the log <file name>-k<ext> beside it; an entry's cwd replaces
  // --cwd for that proof. Every proof runs, also after one that failed. The last line: `RED-PROOF: ROUND ✓ — …` (exit 0)
  // or `RED-PROOF: ROUND ✗ — …` with the exit code of the first proof that did not pass. A stop (Ctrl-C, SIGTERM) stops
  // the running proof (it puts its files back) and runs no later one (exit 2).
  async function runRound() {
    const no = (line) => { say(line); say('RED-PROOF: REFUSED — nothing ran'); process.exit(2); };
    const file = opt('--round');
    if (!file || file.startsWith('--')) no('RED-PROOF: --round needs a file: a JSON list of test commands, each a list of words or { "command": [words], "cwd": "<folder>" }. Nothing ran.');
    if (command.length) no('RED-PROOF: --round takes its test commands from its file, so no command may follow --. Nothing ran.');
    if (opts.includes('--plan')) no('RED-PROOF: --round is not for a plan the test machine runs. Nothing ran.');
    let list;
    // Round 2, family 8 (F15): the reason never quotes the file (a parse error shows its text, which may hold a secret).
    try { list = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')); } catch (e) { no(`RED-PROOF: cannot read --round ${file} — ${e.code || 'it is not valid JSON'}. Nothing ran.`); }
    const words = (a) => Array.isArray(a) && a.length > 0 && a.every((w) => typeof w === 'string') && a[0] !== '';
    const entries = Array.isArray(list) ? list.map((x) => (words(x) ? { command: x, cwd: '' }
      : x && typeof x === 'object' && !Array.isArray(x) && words(x.command) && (x.cwd === undefined || (typeof x.cwd === 'string' && x.cwd !== '')) ? { command: x.command, cwd: x.cwd || '' } : null)) : null;
    if (!entries || !entries.length || entries.some((x) => !x)) no(`RED-PROOF: --round ${file} must be a JSON list of one or more test commands, each a list of words or { "command": [words], "cwd": "<folder>" }. Nothing ran.`);
    // 2026-12-16 (Codex review PR 113, family 8: F9; family 9: F10): every proof's folder (an entry's cwd, else --cwd) is
    // checked before anything runs: one that starts with "-" would be read as an option of the proof, and one outside
    // --repo would run (and put back files) in another repository. --repo is needed to know which folder is inside.
    const top = opt('--repo') && path.resolve(opt('--repo'));
    if (!top) no('RED-PROOF: --round needs --repo: every proof of the round runs inside that repository. Nothing ran.');
    // 2026-12-16 (family 8: F12): the --test-env values are masked before a command word is printed, as each proof masks its
    // own lines. Round 2 (F14): a file not on this PC (a test machine's) is left to each proof, which judges it.
    // Round 3 (Codex fred red-proof:1695, 1699): masked before the folder check prints a folder; and when the file is not
    // readable here its values are not known, so no command word is printed at all.
    let masked = !opt('--test-env');
    try { hide = hider(Object.values(parseEnvFile(fs.readFileSync(path.resolve(opt('--test-env')), 'utf8')).vars)); masked = true; } catch { /* none here */ }
    for (const [k, e] of entries.entries()) {
      const cwd = e.cwd || opt('--cwd') || '';
      if (!cwd) continue;
      if (cwd.startsWith('-')) no(`RED-PROOF: the folder of proof ${k + 1} starts with "-", so the proof would read it as an option. Nothing ran.`);
      if (!insideRepo(top, path.resolve(cwd))) no(`RED-PROOF: the folder of proof ${k + 1} (${cwd}) is not inside --repo ${top}: a proof runs only inside its own repository. Nothing ran.`);
    }
    // The options every proof shares: all but --round, --log and --result, and --cwd, which each proof gets for itself.
    const shared = [];
    for (let i = 0; i < opts.length; i++) {
      if (opts[i] === '--round' || opts[i] === '--log' || opts[i] === '--cwd' || opts[i] === '--result') { i++; continue; }
      shared.push(opts[i]);
    }
    const receipts = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-round-'));
    const logOf = (k) => { const p = path.parse(path.resolve(opt('--log'))); return path.join(p.dir, `${p.name}-${k}${p.ext}`); };
    const held = await holdTestMachine(THIS_PC, 'proof', 'red-proof round', { say, alone: true });
    if (!held) { say('RED-PROOF: this PC stayed busy with another heavy job (a proof or a test run); nothing ran. Run it again when that job ends.'); process.exit(2); }
    const script = fileURLToPath(import.meta.url);
    let child = null, stopped = '';
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
      process.on(signal, () => {
        stopped = signal;
        // On Windows the console sends Ctrl-C to the running proof too, and a kill there would not let it put its files back.
        if (child && process.platform !== 'win32') { try { child.kill(signal); } catch { /* gone */ } }
      });
    }
    const ended = [];
    for (const [k, e] of entries.entries()) {
      if (stopped) break;
      const cwd = e.cwd || opt('--cwd') || '';
      const log = opt('--log') ? logOf(k + 1) : '';
      const result = path.join(receipts, `proof-${k + 1}.json`);
      const args = [...shared, ...(cwd ? ['--cwd', cwd] : []), ...(log ? ['--log', log] : []), '--result', result, '--', ...e.command];
      say(`RED-PROOF: ROUND ${k + 1} of ${entries.length} — ${masked ? `${e.command.join(' ')}${cwd ? ` (in ${cwd})` : ''}` : 'its command is not shown: the --test-env file is not on this PC, so its values cannot be masked'}${log ? `; its log: ${log}` : ''}`);
      // 2026-12-16 (Codex review PR 113 round 2, family 8): the proof passes only by the receipt it writes (--result), never
      // by its printed lines; each line it prints is shown through this round's mask (F16).
      const code = await new Promise((resolve) => {
        child = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) createInterface({ input: from, crlfDelay: Infinity }).on('line', (l) => to.write(hide(l) + '\n'));
        child.on('error', (error) => { say(`RED-PROOF: proof ${k + 1} could not start — ${error.message}`); resolve(2); });
        child.on('close', (status) => resolve(status ?? 2));
      });
      child = null;
      let receipt = {};
      try { receipt = JSON.parse(fs.readFileSync(result, 'utf8')) || {}; } catch { /* no receipt: not passed */ }
      ended.push({ k: k + 1, code, verdict: receipt.passed === true, trees: [receipt.tree, receipt.end] });
    }
    // Round 3 (Codex fred red-proof:1737): every proof started and ended on one tree, the tree the round ends on.
    const trees = new Set([...ended.flatMap((x) => x.trees), treeId(top)].map((t) => String(t || '')));
    const mixed = roundMixed(trees);
    held();
    fs.rmSync(receipts, { recursive: true, force: true });
    if (stopped) { say(`RED-PROOF: ROUND ✗ — stopped by ${stopped} during proof ${ended.length} of ${entries.length}; no later proof ran.`); process.exit(2); }
    // 2026-12-16 (family 8: F14): exit 0 alone does not pass: a proof that ran nothing (every break deferred to another
    // folder, a plan check) ends with exit 0 and no verdict. Such a proof fails the round with exit 1.
    const bad = ended.filter((x) => x.code !== 0 || !x.verdict);
    say(bad.length
      ? `RED-PROOF: ROUND ✗ — ${bad.length} of ${entries.length} proof(s) did not pass: ${bad.map((x) => `proof ${x.k} (exit ${x.code}${x.code === 0 ? ', no passing proof receipt' : ''})`).join(', ')}; each proof's own lines are above.`
      : mixed ? `RED-PROOF: ROUND ✗ — the code changed between the proofs (their receipts name ${trees.size} trees), so they do not prove one version together; run the round again on code that does not change.`
        // 2026-12-20 (Codex attack on PR 117): a round of red checks never says "proof".
        : opts.includes('--red-check') ? `RED-PROOF: ROUND ✓ — all ${entries.length} red check(s) passed (exit 0), one after another in this one command; no break ran, so this is not the proof: it runs once, after the last review. Each check's own lines are above.`
        : `RED-PROOF: ROUND ✓ — all ${entries.length} proof(s) passed (exit 0), one after another in this one command; each proof's own lines are above.`);
    process.exit(bad.length ? bad[0].code || 1 : mixed ? 1 : 0);
  }

  const repo = opt('--repo') && path.resolve(opt('--repo'));
  const cwdHere = opt('--cwd') ? (repo && repoPath(repo, opt('--cwd'))) || path.resolve(opt('--cwd')) : repo;
  // The folders this proof's runs run in (the repository, then each kept copy): an absolute failing path credits a new
  // test only under one of them (redOldMatches roots).
  const runRoots = repo ? [repo] : [];
  if (opt('--result') && repo) state.tree = treeId(repo);
  let plan = null;
  if (opt('--plan')) {
    try { plan = JSON.parse(fs.readFileSync(path.resolve(opt('--plan')), 'utf8')); }
    catch (e) { say('RED-PROOF: cannot read --plan — ' + e.message); process.exit(2); }
  }
  // The log (2026-11-12, S5): emptied now, before anything can stop the run, and written on every exit
  // (process.exit included), so an older run's PROVED never stays in it. Its first line names the tree
  // this run proves (on the test machine, the synced commit's); review-brief.mjs can compare it with the
  // tree under review.
  // 2026-11-30 (light path C review): the first line also names the test folder (--cwd, else the repo), so a log with any
  // name counts for its own side of a two-side task (sanad.mjs).
  const stamp = (tree) => `RED-PROOF-LOG: tree ${tree} at ${new Date().toISOString()} cwd ${String(cwdHere || '').replace(/\\/g, '/')}`;
  if (opt('--log') && !checkPlan) {
    state.logPath = path.resolve(opt('--log'));
    state.head = stamp(repo ? treeId(repo, plan?.commit || '') : 'unknown (no --repo)');
    fs.writeFileSync(state.logPath, state.head + '\n');
  }
  process.on('exit', (code) => {
    if (swapped) putBack();
    // 2026-12-16 (Codex review PR 113 round 2, family 8): --result <file> is the receipt a round reads: passed only when
    // this proof reached its own verdict (verdict(), never a printed line) and ends with exit 0.
    // Round 3 (Codex fred red-proof:1737): with the tree the proof started on and the tree it ended on, so a round passes
    // only when all its proofs ran on one version of the code.
    if (opt('--result')) { try { fs.writeFileSync(path.resolve(opt('--result')), JSON.stringify({ passed: state.verdict === true && code === 0, tree: state.tree || '', end: repo ? treeId(repo) : '' })); } catch { /* no receipt: not passed */ } }
    if (!state.logPath) return;
    // Review of light path A (round 2, T1): the one-run proof's verdict is said here after the test machine's log came back,
    // so its TEST and RED-PROOF verdict lines are kept after the downloaded log (review-brief.mjs --proof-log reads them).
    const body = state.remoteLog != null ? remoteLogBody(state.remoteLog, said, state.oneRun, state.redCheck, code === 1) : said.join('\n') + '\n\n' + state.logs.join('\n');
    try { fs.writeFileSync(state.logPath, state.head + '\n' + body); } catch { /* the output above stands */ }
  });
  // The run record the stop hook reads (run-record.mjs, 2026-11-15): a green run's result, kept when its output
  // went to a file. Written on exit, after the handler above put any swapped file back. The test machine's plan
  // run leaves it to the machine that asked. A --changed-since run's record says partial (2026-11-16).
  if (repo && !plan && !checkPlan && opts.includes('--then-green')) {
    // Round 4: after a second-PC run the end tree is the tree the sync sent (state.testedTree): a tree here that is not the
    // one at the start or the one tested leaves no passing green in the record.
    keepRunRecord({ argv: process.argv.slice(2), said: state.said, tree: () => state.testedTree || treeId(repo), startTree: (/^RED-PROOF-LOG: tree ([0-9a-f]{40,64}) /.exec(state.head) || [])[1],
      partial: opts.includes('--changed-since'), placed: () => state.placed || '' });
  }
  // Puts the swapped file back; false (with the reason said) when that fails.
  function putBack() {
    const dir = swapped;
    swapped = null;
    if (!dir) return true;
    try { restore(dir); return true; } catch (e) { say('RED-PROOF: RESTORE FAILED — ' + e.message); return false; }
  }
  // A usage refusal (2026-11-19): nothing ran, and the last line says so in one fixed text the stop hook reads.
  // The refusals that judge the break plan (a find that matches twice, AMBIGUOUS, UNPROVEN) keep their own text.
  const refuse = (line) => { say(line); say('RED-PROOF: REFUSED — nothing ran'); process.exit(2); };
  // 2026-12-16 (Codex review PR 113, family 9: F10): the tests run only inside --repo. A --cwd outside it ran another
  // folder's tests against this repository's swapped files (or a kept copy's path that does not exist).
  if (repo && opt('--cwd') && !insideRepo(repo, cwdHere)) refuse(`RED-PROOF: --cwd ${opt('--cwd')} is not inside --repo ${repo}: a proof runs its tests only inside its own repository. Nothing ran.`);
  const oldRef = opt('--old');
  // 2026-12-15 (owner, 1.5.0 item 21): the old-code run puts back only product code. A file of --files that is test code
  // (isTestCode: a test file or a test helper) stays at the new state; one line below names it.
  const namedFiles = (opt('--files') || '').split(',').map((f) => f.trim().replace(/\\/g, '/')).filter(Boolean);
  const oldFiles = namedFiles.filter((f) => !isTestCode(f));
  const keptTestCode = namedFiles.filter((f) => isTestCode(f));
  const usage = () => {
    say('usage: red-proof.mjs --repo <path> [--old <git-ref> --files <a,b>] [--breaks <json> [--changed-since <git ref>]] [--then-green] [--base <ref>] [--cwd <dir>] [--log <file>] -- <executable> [args...]');
    say('   or: red-proof.mjs --repo <path> --break <file> --find <text> --put <text> [--cwd <dir>] [--log <file>] -- <executable> [args...]');
    say('   options: [--parallel <n>] [--timeout-min <n>] [--test-env <path>] [--local] [--show-remote]; or --repo <path> --drop-copies');
    say('   or: red-proof.mjs --repo <path> --warm [--parallel <n>] [--cwd <dir>] -- <executable> [args...]');
    // 2026-12-15 (owner, 1.5.0 item 21): the round of several test commands.
    say('   or: red-proof.mjs --repo <path> [the proof options above] --round <json file: a list of test commands>');
    say('RED-PROOF: REFUSED — nothing ran');
    process.exit(2);
  };

  // The kept copies of this repository (see the header): one folder per slot, each with a lock file
  // naming the process that uses it.
  const slotsRoot = repo && path.join(os.tmpdir(), 'red-proof-copies', crypto.createHash('sha1').update(canonicalTop(repo)).digest('hex').slice(0, 12));
  const alive = (pid) => { if (pid === process.pid) return true; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  const lockOwner = (lock) => {
    let pid = 0;
    try { pid = Number.parseInt(fs.readFileSync(lock, 'utf8'), 10) || 0; } catch { return null; }
    // A lock with no number yet is being written, unless it is older than 10 seconds.
    if (!pid) { try { return Date.now() - fs.statSync(lock).mtimeMs > 10000 ? null : -1; } catch { return null; } }
    return alive(pid) ? pid : null;
  };
  // A copy a dotnet command has built in (its first build there compiled the whole solution): a marker in the
  // copy's .git folder, which a sync never touches; dropping the copy drops it.
  const builtIn = (copy) => fs.existsSync(path.join(copy, '.git', 'red-proof-built'));
  const markBuilt = (copy) => { try { fs.writeFileSync(path.join(copy, '.git', 'red-proof-built'), new Date().toISOString() + '\n'); } catch { /* not a copy */ } };
  function dropCopy(dir) {
    if (!fs.existsSync(dir)) return false;
    // Links into the working folder's node_modules go first, so removing a copy never reaches through them.
    let names = []; try { names = fs.readdirSync(dir); } catch { /* removed below */ }
    for (const m of ['node_modules', ...names.map(d => d + '/node_modules')]) {
      const p = path.join(dir, m);
      try { if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p); } catch { /* not a link */ }
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return true;
  }
  if (opts.includes('--drop-copies')) {
    if (!repo) usage();
    let removed = 0;
    for (const name of (fs.existsSync(slotsRoot) ? fs.readdirSync(slotsRoot) : []).filter(n => /^\d+$/.test(n))) {
      const lock = path.join(slotsRoot, name + '.lock');
      if (lockOwner(lock)) { say(`RED-PROOF: copy ${name} is in use by a running proof; kept.`); continue; }
      if (dropCopy(path.join(slotsRoot, name))) removed++;
      fs.rmSync(lock, { force: true });
    }
    try { fs.rmdirSync(slotsRoot); } catch { /* not empty, or not there */ }
    say(`RED-PROOF: removed ${removed} kept copy folder(s) of ${repo}`);
    process.exit(0);
  }
  // The breaks to run: from --breaks, or the single --break.
  let breaks = [];
  try {
    if (opt('--breaks')) breaks = JSON.parse(fs.readFileSync(path.resolve(opt('--breaks')), 'utf8'));
    else if (opt('--break')) breaks = [{ name: 'break', file: opt('--break'), find: opt('--find'), put: opt('--put'), single: true }];
  } catch (e) { say('RED-PROOF: cannot read --breaks — ' + e.message); process.exit(2); }
  if (plan) breaks = plan.breaks || [];
  // 2026-11-20: one break file held both page and server rules. Check only this proof's files.
  const inProofCwd = file => {
    if (!opt('--cwd')) return true;
    const rel = path.relative(cwdHere, path.resolve(repo, file.replace(/\\/g, '/')));
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  };
  const deferredBreaks = [];
  if (repo && opt('--cwd') && Array.isArray(breaks)) {
    breaks = breaks.filter(b => {
      if (typeof b?.file !== 'string' || !b.file || inProofCwd(b.file)) return true;
      const file = b.file.replace(/\\/g, '/');
      const line = `  BREAK DEFERRED ${b.name || 'break'} (${file}): outside --cwd; left for another proof.`.replace(/[\r\n]/g, ' ');
      deferredBreaks.push(line);
      say(line);
      return false;
    });
  }
  const scopeFiltered = Boolean(plan?.scopeFiltered || deferredBreaks.length);
  // An entry that is not filled in (2026-11-19: `breaks.mjs seed` writes one entry per new test with file, find and put
  // left empty): each is named, so a half-written list is found at once. An empty put is named only by --check-plan:
  // a real run still takes it (a break that deletes text).
  if (Array.isArray(breaks)) {
    const emptyOf = (b) => ['file', 'find', ...(checkPlan ? ['put'] : [])].filter(k => b && !b.single && (b[k] === '' || b[k] == null));
    const unfilled = breaks.map((b, i) => ({ b, i, empty: emptyOf(b) })).filter(x => x.empty.length);
    for (const x of unfilled) say(`  BREAK EMPTY ✗ ${x.b.name || `entry ${x.i + 1}`}: its ${x.empty.join(', ')} ${x.empty.length === 1 ? 'is' : 'are'} empty; write the file, the exact text to find and the text to put`);
    if (unfilled.length) { say(`RED-PROOF: NOT PROVED ✗ — ${unfilled.length} of ${breaks.length} break(s) are not filled in. Nothing ran; files untouched.`); process.exit(2); }
  }
  if (!Array.isArray(breaks) || breaks.some(b => !b || typeof b.file !== 'string' || typeof b.find !== 'string' || !b.find || typeof b.put !== 'string' ||
    ((plan || !b.single) && (!Array.isArray(b.mustFail) || !b.mustFail.length)))) {
    say('RED-PROOF: each break needs file, find, put and a non-empty mustFail list.'); process.exit(2);
  }
  // --changed-since <ref> (2026-11-16, see the header) picks which of the --breaks run again, so it needs them; its
  // ref is checked below, once git is at hand. The test machine gets the kept breaks in its plan, not the option.
  const since = !plan && opts.includes('--changed-since') ? String(opt('--changed-since') ?? '') : null;
  if (since !== null && !opt('--breaks')) refuse('RED-PROOF: --changed-since needs --breaks: it picks which of those breaks run again. Nothing ran.');
  if (since !== null && (!since || since.startsWith('-'))) refuse('RED-PROOF: --changed-since needs a git ref (a commit, a branch or a tree id). Nothing ran.');
  // A break that puts back its own text changes nothing, so it proves nothing (2026-11-12, S6).
  const same = breaks.filter(b => b.put === b.find);
  if (same.length) {
    for (const b of same) say(`  BREAK INVALID ✗ ${b.name}: the break changes nothing (its put text is its find text); write a break that changes one rule`);
    say(`RED-PROOF: ${breaks[0].single ? 'NOT RED' : 'NOT PROVED'} ✗ — a break changes nothing, so nothing ran.`);
    process.exit(1);
  }
  const green = opts.includes('--then-green') || Boolean(plan?.green);
  const warm = opts.includes('--warm') || Boolean(plan?.warm);
  // 2026-12-19 (owner, 1.6.3 item 2): --red-check, before the last review has passed: the new tests run on the old code and
  // on the fix, with no break. A new test the old code does not fail, and an old code that does not build, are named and
  // left to the break proof of the final commit. It writes no proof entry, so it never counts as the proof.
  const redCheck = opts.includes('--red-check') || Boolean(plan?.redCheck);
  if (redCheck && !plan && (!oldRef || !green || breaks.length || opts.includes('--strict-tests'))) refuse('RED-PROOF: --red-check needs --old with --files and --then-green, and takes no --breaks and no --strict-tests. Nothing ran.');
  // Each run tests a few files, so half the machine's cores run at once (8 on a 16-core machine).
  // 2026-12-16 (family 12): lowered to the hold's worker count below, once the hold is set (coreHold).
  let parallel = Math.max(1, Number.parseInt(opt('--parallel') || '', 10) || Math.max(2, Math.floor(os.cpus().length / 2)));
  // Round 2 (family 12: F26, C17): the mode is the one asked: a core hold that lowers `parallel` to 1 runs the kept copies
  // one at a time, never in the working folder.
  const inCopies = parallel > 1;
  let coreHold = null;
  const oldPlan = Array.isArray(plan?.old) && plan.old.length ? plan.old : null;
  const oldLabel = oldPlan ? String(plan.oldLabel || 'the old code') : oldRef;
  const oldNames = oldPlan ? oldPlan.map(o => o.file) : oldFiles;
  const hasOld = Boolean(oldPlan || oldRef);
  // A plan with no break left to run and no old code still runs green on the test machine (2026-11-16, 2026-12-20).
  if (!repo || !command.length || (oldRef ? !namedFiles.length : false) || (!hasOld && !breaks.length && !warm && !scopeFiltered && !(plan && green))) usage();
  if (warm && (hasOld || breaks.length)) { say('RED-PROOF: --warm only prepares the kept copies; run it alone, before the proof.'); process.exit(2); }
  // The time each run (and the compile check) may take (2026-11-09: a run hung 25 minutes, unseen).
  const timeoutMin = opt('--timeout-min') === undefined ? 15 : Number(opt('--timeout-min'));
  if (!(timeoutMin > 0)) { say('RED-PROOF: --timeout-min needs a number of minutes above 0.'); process.exit(2); }
  const limitMs = Math.round(timeoutMin * 60000);
  // cmd.exe without /c opens a prompt that runs nothing (2026-11-09: Git Bash turned /c into C:/).
  if (/^cmd(?:\.exe)?$/i.test(String(command[0]).split(/[\\/]/).pop()) && !command.slice(1).some(a => /^\/c$/i.test(a))) {
    refuse('RED-PROOF: cmd.exe without /c runs nothing and waits for typed input. Git Bash turns /c into C:/; write //c there. Better: pass test settings with --test-env, not a .cmd wrapper. Nothing ran.');
  }
  // The old-code run swaps product files only; a test file there would run the old tests (2026-11-12, S7:
  // "No test files found" then read as red). A plan the test machine gets names product files only.
  const testsNamed = oldNames.filter(f => TEST_FILE.test(f));
  if (testsNamed.length) {
    refuse(`RED-PROOF: --files names test file(s): ${testsNamed.join(', ')}. The old-code run puts back the fix's product files, and the new tests must stay; list only the product files of the fix. Nothing ran.`);
  }
  // 2026-12-15 (owner, 1.5.0 item 21: "put only product code back and keep every test file and test helper at the new
  // state"): test code named in --files is no longer refused; it stays at the new state, and one line says so. Only when
  // --files names test code alone is nothing left to put back: that is refused, as before.
  if (oldRef && keptTestCode.length) {
    const list = keptTestCode.join(', ');
    if (!oldFiles.length) refuse(`RED-PROOF: --files names only test code (a test file or a test helper): ${list}. The old-code run puts back only product code, and test code stays at the new state, so nothing would go back; list the product files of the fix. Nothing ran.`);
    say(`RED-PROOF: ${list} ${keptTestCode.length === 1 ? 'is' : 'are'} test code (a test file or a test helper), so the old-code run keeps ${keptTestCode.length === 1 ? 'it' : 'them'} at the new state; only product code goes back.`);
  }
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'buffer', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  // The --changed-since ref: a commit or a tree git knows (2026-11-16).
  if (since !== null) {
    let known = false;
    try { known = Boolean(git('rev-parse', '--verify', '-q', since + '^{tree}').toString('utf8').trim()); } catch { /* not known */ }
    if (!known) refuse(`RED-PROOF: unknown --changed-since ref ${since}; nothing ran.`);
  }
  // --at <commit> (2026-11-19): a proof for a pinned commit is true only when the work tree is that commit at the
  // start. The sync to the test machine sends the working tree, so a dirty tree or another HEAD is refused here.
  const at = !plan && opts.includes('--at') ? String(opt('--at') ?? '') : null;
  if (at !== null) {
    const one = (...a) => { try { return git(...a).toString('utf8').trim(); } catch { return null; } };
    const pin = !at || at.startsWith('-') ? null : one('rev-parse', '--verify', '-q', at + '^{commit}');
    if (!pin) refuse(`RED-PROOF: --at needs a commit git knows${at && !at.startsWith('-') ? ` (unknown: ${at})` : ''}. Nothing ran.`);
    const head = one('rev-parse', '--verify', '-q', 'HEAD^{commit}');
    if (head !== pin) refuse(`RED-PROOF: --at ${pin.slice(0, 12)}: the work tree is at ${head ? head.slice(0, 12) : 'no commit'}, not at that commit. Check out the pinned commit, or pin the commit you are on. Nothing ran.`);
    const dirty = one('status', '--porcelain', '--untracked-files=all');
    if (dirty === null || dirty) {
      const names = (dirty || '').split(/\r?\n/).filter(Boolean).map(l => l.slice(3));
      refuse(`RED-PROOF: --at ${pin.slice(0, 12)}: the work tree is not that commit${names.length ? `: ${names.length} file(s) differ (${names.slice(0, 4).join(', ')}${names.length > 4 ? ', …' : ''})` : ' (git status failed)'}. Commit them and pin the new commit. Nothing ran.`);
    }
  }
  // On the test machine, the commit its sync made (2026-11-12, S3): it must be there.
  if (plan?.commit) {
    let there = false;
    try { there = /^[0-9a-f]{7,64}$/i.test(String(plan.commit)) && Boolean(git('cat-file', '-e', plan.commit + '^{commit}')); } catch { /* not there */ }
    if (!there) { say(`RED-PROOF: the synced commit ${String(plan.commit).slice(0, 12)} is not on this machine; run the proof again (it syncs again).`); process.exit(2); }
  }
  // A file as the runs will see it: the synced commit's on the test machine, else the working folder's.
  const textAt = (file) => (plan?.commit ? git('show', `${plan.commit}:${file}`).toString('utf8') : fs.readFileSync(path.join(repo, file), 'utf8'));
  for (const b of breaks) {
    b.file = b.file.replace(/\\/g, '/');
    let hits = 0;
    try { hits = breakHits(textAt(b.file), b.find); } catch { /* no such file */ }
    if (hits !== 1) { say(`RED-PROOF: ${b.single ? '--find' : `break "${b.name}"`} matches ${hits} time(s) in ${b.file}; it must match exactly once. Nothing changed.`); process.exit(2); }
  }
  let oldSha = '';
  if (oldRef) {
    try { oldSha = String(git('rev-parse', '--verify', oldRef + '^{commit}')).trim(); }
    catch { say(`RED-PROOF: unknown --old ref ${oldRef}`); process.exit(2); }
  }
  // The test files proved, and the files the breaks change: hashed before anything changes.
  const base = opt('--base') || defaultBase(repo);
  // The FOREIGN? guard (change-set.mjs, 2026-11-19), before any run: a folder that is most likely another session's
  // is named with the one shared text. Read only on the machine that asks. Any git error skips it.
  if (!plan) {
    let foreign = [];
    try { foreign = changeSet(repo, base).foreign || []; } catch { foreign = []; }
    if (foreign.length) {
      for (const l of String(foreignLine(foreign)).split(/\r?\n/).filter(Boolean)) say(l);
      refuse('RED-PROOF: the work tree holds files that are most likely not this task\'s (FOREIGN? above); a proof of that tree would not be this change\'s. Nothing ran.');
    }
  }
  const testFiles = changedTestFiles(repo, base);
  const fileHashes = testFiles ? testFileHashes(repo, testFiles) : null;
  let targetHashes = {};
  try { targetHashes = plan ? {} : testFileHashes(repo, [...new Set(breaks.filter(b => !b.single).map(b => b.file))]); } catch { /* checked above */ }
  // A mustFail part that holds a new test and an older one stops here, before the test machine, the compile
  // check or any copy (2026-11-14, see ambiguousParts). New means new since the merge base with --base. Read
  // only on the machine that asks: the test machine's base is the synced commit, where no test is new. Any
  // git or read error skips the check (the proof then reads as before), so it never refuses by mistake.
  let newTests = null; // the tests this change added, for the evidence rows at the end (2026-11-19)
  let newSkipped = []; // the tests this change added as skipped (review round 2)
  if (!plan && testFiles?.length && (hasOld || breaks.some(b => !b.single))) {
    let tests = [];
    try {
      const from = git('merge-base', base, 'HEAD').toString('utf8').trim();
      const had = new Set(git('--literal-pathspecs', 'ls-tree', '-r', '--full-tree', '--name-only', '-z', from, '--', ...testFiles).toString('utf8').split('\0').filter(Boolean));
      tests = testFiles.flatMap(f => markNewTests(textAt(f), had.has(f) ? git('show', `${from}:${f}`).toString('utf8') : null, f));
      // Review round 2 (T8): the tests this change added as skipped (it.skip, todo, Skip=). They never run, so they are
      // left out of the new tests above; the one-run proof names them instead of reading "every new test passed".
      newSkipped = testFiles.flatMap(f => {
        const now = testSpans(textAt(f), f).filter(s => s.skipped);
        if (!now.length) return [];
        // Round 4: a Python base not read for certain marks nothing skipped: there, a name it had is not newly skipped.
        const baseText = had.has(f) ? git('show', `${from}:${f}`).toString('utf8') : null;
        const wide = baseText !== null && PY_FILE.test(f) && !pythonSure(baseText);
        const before = baseText !== null ? testSpans(baseText, f).filter(s => wide || s.skipped).map(s => JSON.stringify(s.titles)) : [];
        return now.filter(s => { const i = before.indexOf(JSON.stringify(s.titles)); if (i >= 0) { before.splice(i, 1); return false; } return true; });
      });
    } catch { tests = []; newSkipped = []; }
    newTests = tests.filter(t => t.isNew);
    const unclear = ambiguousParts(breaks, tests);
    if (unclear.length) {
      const list = (titles) => titles.slice(0, 4).map(t => `"${t}"`).join(', ') + (titles.length > 4 ? ` (+${titles.length - 4} more)` : '');
      for (const u of unclear) say(`  BREAK AMBIGUOUS ✗ ${u.name}: mustFail part "${u.part}" holds new test(s) ${list(u.fresh)} and older test(s) ${list(u.older)}`);
      say('RED-PROOF: NOT PROVED ✗ — every test whose title holds a mustFail part must fail, so each older test above would have to fail under that break too; name each test by words of its own title (a part may still name an older test alone). Nothing ran; files untouched.');
      process.exit(2);
    }
  }
  // A new "nothing happens" check this proof would leave unproven stops here too, before the test machine, the
  // compile check or any copy (2026-11-15: one test file's checks were proven only by the old-code run; after a
  // full PROVED proof pre-review said UNPROVEN ×6, and the whole proof ran again with one more break). Pre-review
  // (check-test-asserts.mjs) counts such a check only when a current record entry names the test that holds its
  // line among the tests its breaks made fail (2026-11-17, audit "one caught test certifies another rule's vacuous
  // negative check": it went by whole test file, so an unrelated caught test in the file passed the check, and
  // this refusal let the proof run). So the lines it would refuse are the new "nothing happens" lines (newLines and
  // nothingChecks of new-lines.mjs, which it reads too) in the test files this command runs (proofScope), less the
  // lines whose own test a mustFail part of this run names (namedBy: a caught break makes every test it names fail)
  // and those whose own test another entry proves as the code is now. A line in no test (a helper, a hook) can be
  // proven by no break, so it is refused too. A run with
  // --breaks replaces its own entry (same command and folder), so that entry does not count; --old alone leaves
  // the record as it is, so with such checks unproven it is refused the same way, and a test an earlier break run
  // of this command proved still counts. One --break is not checked: it is for a test of code that already works
  // and never writes the record. Any git or read error skips the check, so it never refuses by mistake.
  // 2026-12-19 (owner, 1.6.3 item 2): not before a red check: the break proof of the final commit asks it, with the break plan.
  if (!plan && !redCheck && testFiles?.length && (hasOld || breaks.some(b => !b.single))) {
    let unproven = [];
    try {
      const parts = breaks.filter(b => !b.single).flatMap(b => b.mustFail.map(String));
      const entries = readRecord(repo);
      const cwdRel = path.relative(repo, cwdHere).replace(/\\/g, '/');
      if (entries && parts.length) delete entries.entries[entryKey(command, cwdRel, breaks)];
      const scope = new Set(proofScope(command, testFiles, cwdRel));
      const spans = new Map();
      const ownOf = (l) => { if (!spans.has(l.file)) spans.set(l.file, testSpans(textAt(l.file), l.file)); return enclosingTest(spans.get(l.file), l.line); };
      let proven = null;
      // Review of light path A (2026-12-01, task 2 hole 3): the one-run proof (no breaks, --strict-tests) proves each new
      // test by its failure on the old code, so a "nothing happens" line in a new test (or in a helper a new test calls) is
      // left to that run, never refused before it: the run fails when that test did not fail on the old code.
      const oneRunNow = since === null && hasOld && green && !breaks.length && opts.includes('--strict-tests');
      const isNew = (s) => Boolean(s) && (newTests || []).some(t => t.file === s.file && t.line === s.line);
      for (const l of nothingChecks(newLines(repo, base) || [])) {
        if (!scope.has(l.file)) continue;
        const own = ownOf(l);
        if (oneRunNow && (own ? isNew(own) : helperCallers(textAt(l.file), spans.get(l.file) || [], l.line).some(isNew))) continue;
        if (namedBy(parts, own)) continue;
        if (own && provenHas((proven ??= provenTests(repo, entries)).get(l.file), own)) continue;
        // A line in a helper: a test of the file that calls the helper and is named here (or proven) counts (2026-11-17).
        if (!own && helperCallers(textAt(l.file), spans.get(l.file) || [], l.line).some(c => namedBy(parts, c)
          || provenHas((proven ??= provenTests(repo, entries)).get(l.file), c))) continue;
        unproven.push({ ...l, own });
      }
    } catch { unproven = []; }
    if (unproven.length) {
      const byFile = new Map();
      for (const l of unproven) byFile.set(l.file, [...(byFile.get(l.file) || []), l]);
      for (const [file, lines] of byFile) {
        say(`  UNPROVEN ✗ ${file}: ${lines.length} new "nothing happens" check(s) whose own test no break here names`);
      }
      // Every line, up to 40, then a count (2026-11-19: three lines per file were shown, and 8 unproven checks took two tries).
      for (const l of unproven.slice(0, UNPROVEN_SHOWN)) say(`    ${l.file}:${l.line} — ${l.text.trim().slice(0, 160)} → ${proofHint(l.own)}`);
      if (unproven.length > UNPROVEN_SHOWN) say(`    … and ${unproven.length - UNPROVEN_SHOWN} more line(s) not shown`);
      say('RED-PROOF: NOT PROVED ✗ — pre-review counts a new "nothing happens" check only when a --breaks run caught a break whose mustFail names the test that holds that check; another caught test in the same file does not count. Add a break of each such test\'s rule whose mustFail names that test (a run on the old code does not count for these lines). Nothing ran; files untouched.');
      process.exit(2);
    }
  }
  // 2026-11-23 (owner): each break's file, with the break put in, must parse, before any run (run 3 of the small task: two
  // breaks with an unbalanced `.catch(` ended BREAK INVALID after a full run, twice). Syntax only: a missing name or a
  // type error parses, and the run finds those. Here only, on this machine: the test machine's copy (--plan) skips it.
  let syntaxNote = '';
  if (!plan && repo && Array.isArray(breaks)) {
    const broken = [], unparsed = new Set();
    let parsed = 0;
    for (const b of breaks) {
      let text;
      try { text = textAt(b.file); } catch { continue; }
      const next = applyBreak(text, b.find, b.put);
      if (next === null) continue;   // the find check above names it
      // Only a break that makes a parsable file unparsable is refused: a file that did not parse before the break (a
      // fixture of plain text, a language this reader does not know) is left to the run, as before.
      const before = syntaxProblem(repo, b.file, text);
      if (before !== '') { unparsed.add(b.file); continue; }
      const problem = syntaxProblem(repo, b.file, next);
      if (problem === null) { unparsed.add(b.file); continue; }
      parsed++;
      if (problem) broken.push({ b, problem });
    }
    for (const x of broken) say(`  BREAK INVALID ✗ ${x.b.name}: with the break put in, ${x.b.file} does not parse (${x.problem}); write a break that keeps the file valid code`);
    if (broken.length) { say(`RED-PROOF: NOT PROVED ✗ — ${broken.length} break(s) leave their file unparsable. Nothing ran; files untouched.`); process.exit(2); }
    syntaxNote = ` Each break's file was parsed with the break put in (${parsed} parsed${unparsed.size ? `, ${unparsed.size} file(s) not parsed: ${[...unparsed].slice(0, 3).join(', ')}` : ''}): syntax only — a missing name or a type error is not caught here; the run finds those.`;
  }
  // --check-plan ends here (2026-11-19): every check above ran, and nothing else does. One more check is its own:
  // every mustFail part must name a test. A part in no title of the changed test files may still name an older
  // test, so it is refused only when no file of the repository holds its words (the breaks file itself left out).
  // 2026-11-25 (owner, "the checks pass the first time"): this name check runs before every proof too, not only with
  // --check-plan, so a break that names no test stops before any run (test 4: one proof run was lost to it). It reads a
  // title as the proof does (test-names.mjs titleMatches): a .each title with placeholders names each of its rows.
  if (checkPlan || !plan) {
    const lost = [];
    try {
      // The titles as the proof's record reads its tests (testSpans: a .each title with its placeholders) and as
      // survivors() reads them (declaredTests).
      const titles = (testFiles || []).flatMap(f => { try { const t = textAt(f); return [...declaredTests(t, f), ...testSpans(t, f)]; } catch { return []; } }).flatMap(d => d.titles.map(x => String(x).toLowerCase()));
      const own = opt('--breaks') ? path.relative(repo, path.resolve(opt('--breaks'))).replace(/\\/g, '/') : '';
      const spec = ['--', '.', ...(own && !own.startsWith('..') && !path.isAbsolute(own) ? [`:(exclude)${own}`] : [])];
      for (const b of breaks.filter(x => !x.single)) for (const part of b.mustFail.map(String)) {
        if (part && titles.some(x => x.includes(part.toLowerCase()) || titleMatches(x, new Set([part.toLowerCase()])))) continue;
        let held = Boolean(part);
        if (held) { try { git('grep', '-q', '-i', '-F', '--untracked', '-e', part, ...spec); } catch (e) { held = e.status !== 1; } }
        if (!held) lost.push({ name: b.name, part });
      }
    } catch { lost.length = 0; }
    if (lost.length) {
      for (const l of lost) say(`  BREAK UNNAMED ✗ ${l.name}: mustFail part "${l.part}" names no test: no test title and no file here holds these words`);
      say('RED-PROOF: NOT PROVED ✗ — every mustFail part must be words of the own title of a test this command runs. Nothing ran; files untouched.');
      process.exit(2);
    }
  }
  if (checkPlan) {
    const count = breaks.filter(x => !x.single).length;
    say(`RED-PROOF: plan checked — ${count} break(s): each is filled in and its find matches once, no mustFail part is ambiguous or names no test, and no new "nothing happens" check is left unproven.${syntaxNote} No run started, no test machine contacted, no copy taken.`);
    say('PLAN OK');
    process.exit(0);
  }
  // Fix files that only add names the tests use stay at the fixed version for the old-code run (addedNames).
  const buildTests = plan ? (plan.buildTests || []) : (newTests || []).filter(t => inProofCwd(t.file));
  // The new tests of this run whose own lines use a name the old code lacks (red by build; oldMissing is set once read).
  const buildRedTests = () => buildTests.filter(t => { try { return usesNames(textAt(t.file), t.file, t, oldMissing); } catch { return false; } });
  const keptAtFix = [];
  const oldMissingNames = new Set(Array.isArray(plan?.oldMissingNames) ? plan.oldMissingNames : []);
  const oldTestCode = new Map();
  const oldTestFiles = plan ? plan.testFiles : testFiles;
  if (hasOld && Array.isArray(oldTestFiles)) for (const f of oldTestFiles) {
    try { oldTestCode.set(f, testCode(textAt(f), f)); } catch { /* no test code to check */ }
  }
  if (oldRef && !plan && oldTestCode.size) {
    const testText = [...oldTestCode.values()].join('\n');
    const namesUsedByTests = codeNames(testText);
    const files = [];
    for (const f of oldFiles) {
      let oldText = null, fixedText = '', diff;
      try { oldText = git('show', `${oldRef}:${f}`).toString('utf8'); } catch { /* a new file: the old tree does not have it */ }
      try { fixedText = textAt(f); } catch { /* a removed file has no code now */ }
      // 2026-12-07 (bench 10, problem 2): a file the change added is never kept at the fix, nor as a related file. The
      // old-code run removes it, as the old tree has no such file, so a test of a new helper fails there as it should.
      if (oldText === null) { files.push({ file: f, beforeNames: new Set(), fixedNames: codeNames(testCode(fixedText, f)), addOnly: false }); continue; }
      try { diff = git('diff', '--no-color', '-U0', oldRef, '--', f).toString('utf8'); } catch { continue; }
      if (!diff) continue;
      const before = testCode(oldText, f);
      const beforeNames = codeNames(before), fixedNames = codeNames(testCode(fixedText, f));
      const added = addedLines(diff);
      files.push({ file: f, beforeNames, fixedNames, addOnly: added.length > 0 });
      const names = namesOnAddedLines(added, before, testText, f).filter(n => fixedNames.has(n));
      if (names.length) keptAtFix.push({ file: f, names });
    }
    // 2026-11-20: a related caller with edited lines hid the real old behavior.
    const shared = [...new Set(keptAtFix.flatMap(k => k.names))];
    for (const f of files) {
      if (!f.addOnly || keptAtFix.some(k => k.file === f.file)) continue;
      const names = shared.filter(n => f.fixedNames.has(n) || f.beforeNames.has(n));
      if (names.length) keptAtFix.push({ file: f.file, names, related: true });
    }
    if (keptAtFix.length === files.length) keptAtFix.length = 0; // no changed file would go back
    for (const f of files) if (!keptAtFix.some(k => k.file === f.file)) {
      for (const name of namesUsedByTests) if (f.fixedNames.has(name) && !f.beforeNames.has(name)) oldMissingNames.add(name);
    }
  }
  const oldRun = oldFiles.filter(f => !keptAtFix.some(k => k.file === f));
  // The files the change added: the old-code run removes them (here: absent at --old; on the test machine: no old content).
  const addedFiles = !hasOld ? [] : oldPlan ? oldPlan.filter(o => o.content64 == null).map(o => o.file)
    : oldRun.filter(f => { try { git('cat-file', '-e', `${oldRef}:${f}`); return false; } catch { return true; } });
  for (const k of keptAtFix) say(`RED-PROOF: ${k.file} stays at the fix for the old-code run: ${k.related ? 'it declares or uses the same new names' : 'it only adds lines, and the tests use its new names'} (${k.names.slice(0, 4).join(', ')}).`);
  // Product files that differ from the old code but are not in --files stay at the fix for the old-code
  // run (2026-11-12, S7: a fix file left out made a mix of old and new read as "fails on the old code").
  if (oldRef && !plan) {
    const list = (...a) => { try { return git(...a).toString('utf8').split(/\r?\n/); } catch { return []; } };
    const differ = [...new Set([...list('diff', '--name-only', oldRef), ...list('ls-files', '--others', '--exclude-standard')])]
      // 2026-12-15 (owner, 1.5.0 item 21): test code (isTestCode, a test helper too) is no product file.
      .filter(f => f && !isTestCode(f) && !/\.md$/i.test(f) && !oldFiles.includes(f)).sort();
    if (differ.length) say(`RED-PROOF: WARNING — product file(s) differ from ${oldRef} but are not in --files, so the old-code run keeps them at the fix: ${differ.slice(0, 8).join(', ')}${differ.length > 8 ? ` (+${differ.length - 8} more)` : ''}. If the fix is in one of them, add it to --files.`);
  }
  // --changed-since (2026-11-16): only the breaks the change since <ref> can reach run (keptSince), here or on the
  // test machine: the list is cut before its plan is built. Every break was checked above (it matches once, no part
  // is ambiguous or leaves a check unproven), so the full proof later refuses nothing new. `partial` ({ ref, of })
  // makes the verdict PARTIAL and keeps the proof record as it is; on the test machine it comes in the plan.
  const partial = since !== null ? { ref: since, of: breaks.length }
    : plan?.partial ? { ref: String(plan.partial.ref || ''), of: Number(plan.partial.of) || 0 } : null;
  if (since !== null) {
    let changed;
    try {
      const list = (...a) => git(...a).toString('utf8').split('\0').filter(Boolean);
      changed = [...new Set([...list('diff', '--name-only', '--no-renames', '--relative', '-z', since, '--'), ...list('ls-files', '--others', '--exclude-standard', '-z')])];
    } catch (e) {
      say(`RED-PROOF: could not list the files changed since ${since} — ${(String(e.stderr || '').trim().split(/\r?\n/).pop() || e.message)}; nothing ran.`);
      process.exit(2);
    }
    // 2026-12-15 (owner, 1.5.0 item 39): the breaks the change can affect (sinceScope: same file or a direct importer,
    // and every break the tool is not sure about), and one RERUN line and one SKIPPED line per reason, so the report shows
    // what runs again and what is skipped, and why.
    let files = [];
    try { files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').toString('utf8').split('\0').filter(Boolean).map(f => f.replace(/\\/g, '/')); } catch { /* no list: a relative import is compared by its names */ }
    const fold = (f) => (process.platform === 'win32' ? String(f).toLowerCase() : String(f));
    const knownSet = new Set(files.map(fold));
    const scoped = sinceScope(breaks, changed, textAt, process.platform, {
      known: files.length ? (f) => knownSet.has(fold(f)) : null,
      exists: (f) => fs.existsSync(path.join(repo, f)),
      record: loadsAt(repo, since),
    });
    const kept = scoped.filter(a => a.rerun).map(a => a.item);
    for (const l of scopeReport('proofs', scoped, (a) => a.item.name)) say(l);
    const also = [hasOld && 'the old code', green && 'green'].filter(Boolean).join(' and ');
    say(kept.length
      ? `RED-PROOF: PARTIAL — ${kept.length} of ${breaks.length} break(s) changed since ${since}: ${kept.map(b => b.name).join(', ')}; ${kept.length === breaks.length ? 'that is every break' : 'the others are not run'}.`
      : `RED-PROOF: PARTIAL — 0 of ${breaks.length} break(s) changed since ${since}; no break is run${also ? `, only ${also}` : ''}.`);
    breaks = kept;
    if (!kept.length && !hasOld && !green) {
      say(`RED-PROOF: PARTIAL ✓ — 0 of ${partial.of} break(s) run (none changed since ${since}), and no --old or --then-green run was asked, so nothing ran; run the full proof (without --changed-since) once before the final review.`);
      process.exit(0);
    }
  }

  // The proof record's entry of this proof, and whether an older success in it may stand (2026-11-17, audit "stale
  // mutation proof survives dependency edits and even a failed re-proof": a later run of the same proof that failed
  // left the older success in the record, and pre-review went on counting it). Only a --breaks run on the machine
  // that asked keeps an entry (the old code alone, one --break and the test machine's plan run never did). Once its
  // runs start (proofStarts), a full proof marks its entry not ok at once, so a run that is stopped or killed leaves
  // no older success behind. When the process ends without PROVED written, the entry says why. A --changed-since
  // run writes no success and no mark at its start: it takes the entry back only when it ends in a failure after
  // its runs started. `code` is the id of the code under test a full proof will record (codeFingerprint), taken
  // before any file is swapped here, or before the sync when the runs go to the test machine.
  if (scopeFiltered && !hasOld && !breaks.length && !green && !warm) process.exit(0);
  const recordCwd = path.relative(repo, cwdHere).replace(/\\/g, '/');
  // 2026-11-30 (owner, light path A task 2): "the proof fits the risk". On a path without the break plan the proof is one
  // run: --old with --then-green and --strict-tests, no breaks (the line sanad.mjs prints). It keeps an entry too, written
  // only when every new test failed on the old code and the fix is green (a test that cannot fail never passes it); the
  // run's start marks it not ok, as for breaks. Without --strict-tests an --old run keeps no entry, as before.
  const oneRun = !plan && !partial && hasOld && green && !breaks.length && opts.includes('--strict-tests');
  state.redCheck = redCheck && !plan;
  state.oneRun = oneRun;   // read by the exit handler (the test machine's log keeps the one-run verdict)
  const keepsRecord = !plan && (partial ? partial.of > 0 : breaks.some(b => !b.single) || oneRun);
  // The run facts (green on this tree, red on the old code) are kept for a proof with breaks and also for one with only an
  // old-code run (2026-11-19): else an honest --old proof left nothing for the checks before review to read.
  const keepsFacts = !plan && !partial && (keepsRecord || hasOld);
  // `key`: the break results and run facts of this command (recordKey). `entry`: this proof's own entry, kept apart from
  // another proof of the same command by the spots its breaks change (entryKey, 2026-11-28, batch b task 1 item 5).
  const proof = { key: recordKey(command, recordCwd), entry: entryKey(command, recordCwd, breaks), sites: siteIds(breaks), proved: false, code: '', why: '' };
  // The whole tree's id, documents too, saved with the green fact: a load record is kept under it (carriedOver below).
  let fullTree = '';
  const wholeTree = (id) => (/^[0-9a-f]{40,64}$/.test(id) ? id : '');
  // 2026-12-19 (owner, 1.6.3 item 2): "If a fix comes after that, only the affected parts rerun." A break caught by an
  // earlier full proof of this command is kept when the change since that tree cannot affect it: Map { index → its saved
  // result }. A Node test: by the load record of that tree (sinceScope) and by the files the catching test loaded while the
  // break was in (2026-12-20, Codex attack on PR 117). A .NET test: by the tests that cover the change
  // (suite-choice.mjs chooseSuite, a superset): the break's own file did not change, the break names nothing new to that
  // file, and no test that caught it is among them. No record, another runner, a shared or risky file, any doubt: the break
  // runs again. `sess`: the session's caught lines, so a result counts only when the session shows it caught on that tree, as for the same tree.
  // Which rule wins: this one over "a proof of another code id counts for nothing", for a full proof's own saved breaks
  // only; the old code and the passing run always run again, and the entry is written for today's code by this run alone.
  function carriedOver(rec, sess, tree) {
    const out = new Map();
    const earlier = earlierCaught(repo, proof.key, breaks, tree, rec);
    const scopes = new Map();
    const scopeOf = (e) => {
      if (scopes.has(e.tree)) return scopes.get(e.tree);
      let safe = () => false;
      try {
        const changed = git('diff', '--name-only', '--no-renames', '-z', e.tree, tree, '--').toString('utf8').split('\0').filter(Boolean);
        if (/^dotnet(?:\.exe)?$/i.test(path.basename(String(command[0]))) && command[1] === 'test') {
          const c = chooseSuite({ top: repo, from: e.tree, to: tree, words: ['dotnet', 'test'] });
          const hit = new Set([...c.files, ...changed]);
          // A word the file holds only with the break in it may reach the changed code, and no test list shows it. The whole
          // broken file is read, never the words put in alone (2026-12-20: a 2 in place of the 1 of Tier1).
          const same = (b) => { const own = textAt(b.file), broken = applyBreak(own, b.find, b.put); return broken !== null && !namesMore(broken, own); };
          if (!c.whole) safe = (b, r) => same(b) && !hit.has(String(b.file).replace(/\\/g, '/')) && Object.keys(r.caught || {}).every((f) => !hit.has(f));
        } else {
          const record = e.full ? loadsAt(repo, e.full) : null;
          const kept = new Set(!record ? [] : sinceScope(breaks, changed, textAt, process.platform, { exists: (f) => fs.existsSync(path.join(repo, f)), record }).filter((a) => !a.rerun).map((a) => a.item));
          // The load record is the passing run's; what only the broken code loads is in the break's own run (runForJob).
          // A file read as text, or by a process a test starts, is in no record: such a break is never kept (readsOthers).
          safe = (b, r) => kept.has(b) && loadedNone(r.loads, changed) && !readsOthers(r.loads, textAt) && !readsOthers([b.file], () => `${b.put}`);
        }
      } catch { safe = () => false; }
      scopes.set(e.tree, safe);
      return safe;
    };
    earlier.forEach((e, i) => { if (e && sess.keys.has(e.id + ' ' + e.tree) && scopeOf(e)(breaks[i], e.result)) out.set(i, e.result); });
    return out;
  }
  const carriedNote = (n) => (n ? `; ${n} of them caught on an earlier commit, and the change since cannot affect them` : '');
  // 2026-11-23 (owner): after BREAK INVALID the same proof does not run again until a break or a file changed (run 3 of
  // the small task ran the same invalid breaks twice). A break saved as invalid on this exact code (its result, by break
  // id: name, file, find, put and mustFail; by code id: codeFingerprint) stops the run before any copy or sync.
  function refuseRepeatInvalid(tree) {
    // --fresh too (re-check 3): it reruns saved results, but a break that does not compile on this code stays invalid.
    if (!keepsRecord || !tree) return;
    let bad = [];
    try { bad = breakStates(repo, proof.key, breaks, tree, readRecord(repo)).filter((s) => s.saved === 'invalid'); } catch { return; }
    if (!bad.length) return;
    for (const s of bad) say(`  BREAK INVALID ✗ ${s.name}: it was invalid on this exact code the last time, and neither the break nor the code changed since`);
    say(`RED-PROOF: NOT RUN ✗ — ${bad.length} break(s) already ended BREAK INVALID on this code. Change the break (breaks.mjs) or the code first. Nothing ran; files untouched.`);
    process.exit(2);
  }
  function takeBack(reason) {
    try { writeEntry(repo, proof.entry, { ok: false, reason: String(reason).slice(0, 300), base, command, cwd: recordCwd, sites: proof.sites, ...(partial ? { partial: true } : {}) }); }
    catch { /* not written: an entry's code id still voids it after any edit */ }
  }
  function proofStarts() {
    if (!keepsRecord) return;
    // The entry as it was before this run (undefined: none), put back when the run stops in setup before any test ran.
    let before;
    try { before = readRecord(repo)?.entries?.[proof.entry]; } catch { before = null; }
    if (!partial) takeBack('the proof started and did not end: it was stopped or killed before its result');
    process.on('exit', (code) => {
      // A --changed-since run takes a full proof back only on a real test verdict (exit 1: a break not caught, or red
      // on the fix); a machine, timeout or connection stop (3/4/5/6/255) says nothing about the tests (2026-11-17, audit).
      if (proof.proved || (partial && code !== 1)) return;
      // 2026-11-30 (owner, light path A task 2): a run that stopped in setup before any test ran (the build, the compile
      // check, a test file that did not load) says nothing about the tests: it leaves no entry that blocks "ready", and
      // an older entry is left as it was. A setup stop after a test ran still marks the entry not ok.
      // 2026-12-12 (owner, PR 110: the npm spawn bug on Windows): a command that could not start says the same line and
      // ends with exit 2 (couldNotStart); it leaves no entry either.
      if ((code === 3 || code === 2) && !partial && before !== null && said.some((l) => NO_TEST_SETUP.test(l))) {
        try { restoreEntry(repo, proof.entry, before); } catch { /* not put back: the not-ok mark stays, as before */ }
        return;
      }
      takeBack(proof.why || [...said].reverse().find(l => /^RED-PROOF: /.test(l)) || `the proof ended with exit ${code}`);
    });
  }

  // On the test machine when there is one, by itself (2026-11-07: the rule "tests run on the test
  // machine" was written, but this script only ran here, so the proof ran on the busy desktop).
  // `--local` runs here instead (only when the user says so, or there is no test machine). 2026-12-06 (owner: "if the other
  // PC does not answer, the work runs here as today, with one line that says so"): a machine that does not answer at the
  // sync, before anything is sent, runs the proof here too.
  const gitText = (args) => { try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  // The new tests this command answers for: those of its own test files (proofScope) that it picks by name too (review
  // round 2: two commands that pick different tests of one file). Round 3 (Codex fred red-proof:3558): a break proof of a
  // known language reads the same list for its TEST lines, so a pytest proof never asks for the page's new JavaScript tests.
  // Round 4: set before runRemote, whose one-run path reads them (they were set after it: a ReferenceError there).
  // A dotnet --filter word that names none of the tests (a namespace-qualified class) picks nothing: all stay (nameFilterOf).
  const scope = new Set(proofScope(command, testFiles || [], path.relative(repo, cwdHere).replace(/\\/g, '/')));
  const ownTests = (list) => { const mine = (Array.isArray(list) ? list : []).filter((t) => scope.has(t.file)); const pick = nameFilterOf(command, mine); return mine.filter((t) => !pick || pick(t)); };
  // The second PC only when the owner asked for it in this task (second-pc.mjs). A plan sent by the other PC (this is the
  // test machine) never asks.
  const pc = plan ? { on: false, host: '', why: 'plan' } : await secondPcOf(repo);
  const remoteHost = pc.on ? pc.host : '';
  if (!pc.on && pc.host && pc.why !== 'no-setting' && !opts.includes('--local') && !breaks.some(b => b.single)) {
    // 1.6.4 item 6: with a task the second PC is on by default; off only by the owner's "not on pc2" (or no task, a bot).
    say(`RED-PROOF: this proof runs on this PC — ${pc.host} is saved; ${pc.why === 'owner-off' ? 'the owner said not to use it in this task' : pc.why === 'no-task' ? 'there is no Sanad task for this work folder' : pc.reason || 'the owner did not ask for it in this task'}`);
  }
  let fellBack = false;
  guardStops();   // 2026-12-16 (family 11: F13): before the first process of any run mode starts (the test machine's too)
  // Family 54: where the proof runs, and why, for its run record; runRemote replaces it with its own choice.
  state.placed = `this PC — ${!remoteHost ? 'no second PC for this task' : opts.includes('--local') ? 'run with --local' : 'one --break runs here'}`;
  if (remoteHost && !opts.includes('--local') && !plan && !breaks.some(b => b.single)) {
    const went = await runRemote();
    if (went !== RUN_HERE) return went;
    fellBack = true;
  }
  if (opts.includes('--show-remote')) { say('RED-PROOF: this proof runs here (no git config sanad.remoteHost, the owner said not to use the second PC in this task, no task, --local, or one --break); there is no remote command to show.'); process.exit(2); }
  // 2026-12-09 (owner: "One PC is the default and must stay usable"): the old and new copies run under the core limit
  // (cores.mjs), set once here before the first copy; every copy inherits it. A proof that runs here because the other
  // PC did not answer, or by --local, is held too. With another PC set, nothing else changes; a plan sent by the other PC
  // (this is the test machine) runs as before.
  if (!plan) {
    coreHold = holdToLimit({ cwd: repo, host: remoteHost, here: Boolean(remoteHost) && (fellBack || opts.includes('--local')) });
    const line = heldLine(coreHold, 'the proof');
    if (line) say(`RED-PROOF: ${line}`);
    // 2026-12-16 (Codex review PR 113, family 12: C1, F15): the hold's worker count is used, as evidence.mjs uses it.
    // When it hands one (free memory under the floor, macOS, a hold that could not be set), the side-by-side copies
    // (--parallel, --warm) are at most that many, and every test command and build the proof starts goes through
    // workerArgs with it (runProcess). The count was printed and then dropped: 4 copies ran under the memory floor, each
    // runner with its own default workers. With no count (0), nothing changes.
    if (coreHold.workers > 0) parallel = Math.max(1, Math.min(parallel, coreHold.workers));
  }
  // 2026-12-12 (owner, PR 2 items 1 and 10, D1: "one heavy job at a time"): a proof that runs on this PC, --warm and one
  // --break included, holds this PC alone (test-machine-lock.mjs THIS_PC) before its first copy, build or run, and until it
  // ends: it waits while the suite or another proof runs here, and they wait for it. A --warm started at the plan stop thus
  // ends before the proof takes its copies, so the proof finds them built. Held before the env file is read, so every
  // process the proof starts inherits the holder and never waits for it. A plan sent by the other PC runs as before.
  if (!plan) {
    const heldHere = await holdTestMachine(THIS_PC, 'proof', 'red-proof', { say, alone: true });
    if (!heldHere) { say('RED-PROOF: this PC stayed busy with another heavy job (a proof or a test run); nothing ran. Run it again when that job ends.'); process.exit(2); }
  }

  // The env file's variables for every run, read where the tests run. Only the names are shown.
  let runEnv = process.env;
  if (opt('--test-env')) {
    const file = path.resolve(opt('--test-env'));
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { say(`RED-PROOF: cannot read --test-env ${file} (${e.code || 'error'}); nothing ran.`); process.exit(2); }
    const { vars, bad } = parseEnvFile(text);
    if (bad.length) { say(`RED-PROOF: --test-env ${file}: line(s) ${bad.join(', ')} are not KEY=VALUE (lines not shown); nothing ran.`); process.exit(2); }
    runEnv = { ...process.env };
    for (const [key, value] of Object.entries(vars)) {
      // Windows names are one variable in any case: drop the old spelling so the file's value wins.
      if (process.platform === 'win32') for (const old of Object.keys(runEnv)) if (old !== key && old.toUpperCase() === key.toUpperCase()) delete runEnv[old];
      runEnv[key] = value;
    }
    hide = hider(Object.values(vars));
    say(`RED-PROOF: environment from ${file}: ${Object.keys(vars).join(', ') || 'no variables'} (values hidden)`);
  }

  async function runRemote() {
    const remoteRepo = String(pc.project || '').replace(/\\/g, '/').replace(/\/$/, '');
    if (!remoteRepo) { say('RED-PROOF: git config sanad.remoteHost is set but sanad.remoteRepo is not; set it, or run with --local.'); process.exit(2); }
    const remoteNode = pc.node || 'node';
    const windows = /^[A-Za-z]:\//.test(remoteRepo);
    // The proof's own files stay in the clone's .git (a task folder's .git is a file); the proof runs in this work
    // folder's own folder there (2026-12-06, task-folder.mjs), where remote-sync.sh puts the code.
    const dir = remoteRepo + '/.git/sanad-proof';
    const taskDir = pc.folder || '';
    if (!taskDir) { say('RED-PROOF: the task folder on the test machine cannot be named (' + path.join(REMOTE_SCRIPTS, 'task-folder.mjs').replace(/\\/g, '/') + ' is missing); nothing ran.'); process.exit(2); }
    // Each proof has its own plan and log there (2026-11-11: two proofs started together, the server's and
    // the page's, shared one plan.json and one proof.log). Both are removed when the proof ends.
    const runId = `${process.pid}-${Date.now().toString(36)}`;
    const planName = `plan-${runId}.json`, logName = `proof-${runId}.log`;
    // 2026-12-13 (Codex re-check r2, PR 110 F10): on a Windows clone cmd.exe expanded a %VAR% of the test command (win-command.mjs cmdLineWord).
    const q = (a) => (windows ? cmdLineWord(a) : /[\s"&|<>^()]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a);
    const exe = /^node(?:\.exe)?$/i.test(path.basename(command[0])) ? remoteNode : command[0];
    const rel = recordCwd;
    // The env file is read on the test machine: only its path crosses over, never a value. The repository's default
    // (sanad.remoteTestEnv, a database connection) goes only to `dotnet` runs; --test-env always applies.
    const dotnetRun = isDotnetCommand(command);
    const envFile = (opt('--test-env') || (dotnetRun ? gitText(['config', '--get', 'sanad.remoteTestEnv']) : '')).replace(/\\/g, '/');
    // 2026-11-25 (owner, test 4): only a bare `node` became the pinned Node (sanad.remoteNode), so an `npm` or `npx` test
    // command, and every program the tests start, took the test machine's own Node (26, not the pinned 20). The pinned
    // Node's folder now goes first on the path of the whole remote command. A folder with a sign the shell reads is left
    // off, and said: the run itself goes on as before.
    const nodeDir = /[\\/]/.test(remoteNode) ? path.posix.dirname(remoteNode.replace(/\\/g, '/')) : '';
    const plainDir = Boolean(nodeDir) && !/["'%&|<>^`$!;\r\n]/.test(nodeDir);
    if (nodeDir && !plainDir) say(`RED-PROOF: the pinned Node's folder (${nodeDir}) holds a sign the shell reads, so it is not put first on the path of the test machine; only a bare \`node\` uses the pinned Node.`);
    const pathFirst = !plainDir ? '' : windows ? `set "PATH=${nodeDir.replace(/\//g, '\\')};%PATH%" && ` : `PATH='${nodeDir}':"$PATH" `;
    // The folder the code is in there: this task's own folder, or the one the sync names (`remoteIn` below).
    const remoteIn = (taskDir) => pathFirst + [q(remoteNode), q(dir + '/red-proof.mjs'), '--repo', q(taskDir), '--local', ...(windows ? ['--above-normal'] : []), '--plan', q(dir + '/' + planName),
      ...(opt('--parallel') ? ['--parallel', String(parallel)] : []), '--timeout-min', String(timeoutMin), ...(envFile ? ['--test-env', q(envFile)] : []),
      // 2026-11-30 (light path C review): --strict-tests reaches the test machine too (it was dropped there).
      ...(opts.includes('--strict-tests') ? ['--strict-tests'] : []),
      '--base', 'HEAD', '--cwd', q(rel ? taskDir + '/' + rel : taskDir), '--log', q(dir + '/' + logName),
      '--', q(exe), ...command.slice(1).map(q)].join(' ');
    let remoteCmd = remoteIn(taskDir);
    if (opts.includes('--show-remote')) { say(`RED-PROOF: on ${remoteHost} this runs: ${remoteCmd}`); process.exit(0); }
    // 2026-12-13 (Codex re-check r2, PR 110 F3): a command too long for cmd.exe on a Windows test machine is a setup stop
    // before the machine is held, the code synced or the proof's runs start (remoteLineError): it leaves no proof entry.
    const refuseLong = (cmd) => {
      const e = remoteLineError(cmd, { windows });
      if (!e) return;
      say(`RED-PROOF: SETUP ✗ — ${e.message}, or run it on this PC with --local. Nothing ran; files untouched.`);
      say(NO_TEST_SETUP_LINE);
      process.exit(2);
    };
    // 2026-12-13 (Codex re-check r2, PR 110 F7, F9): a test command word cmd.exe there cannot get literally for certain (a
    // word with " and a % or a sign it reads, or an odd count of ": win-command.mjs cmdWordUnsure) is a setup stop that
    // names the word, before the machine is held or synced, as the over-long line is.
    const unsure = windows ? command.find(cmdWordUnsure) : undefined;
    if (unsure !== undefined) {
      say(`RED-PROOF: SETUP ✗ — ${unsureText(unsure)}, or run it on this PC with --local. Nothing ran; files untouched.`);
      say(NO_TEST_SETUP_LINE);
      process.exit(2);
    }
    refuseLong(remoteCmd);
    // 2026-12-16 (owner, family 54): the proof itself chooses where it runs, before it holds or syncs the second PC
    // (place-run.mjs placeRun, measured load of both PCs). Placed here, it runs as one the second PC did not answer.
    const place = await placeRun({ host: remoteHost, sshArgs: ['-o', 'BatchMode=yes', remoteHost], windows, cwd: repo, say: (l) => say(`RED-PROOF: ${l}`) });
    state.placed = place.line;
    say(`RED-PROOF: PLACED: ${place.line}`);
    // Round 4: both PCs still full at placeRun's hard limit: its STOPPED line was said; the proof never runs on a busy PC.
    if (place.where === 'none') process.exit(2);
    if (place.where === 'here') return RUN_HERE;
    // 2026-12-18 (owner): the sync runs in Git Bash; with none on this PC the proof stops before it holds the machine.
    try { gitBash(); } catch (e) {
      say(`RED-PROOF: SETUP ✗ — ${e.message}. Nothing ran; files untouched.`);
      say(NO_TEST_SETUP_LINE);
      process.exit(2);
    }
    // 2026-11-22 (owner): never beside a test run on the test machine; held until this process ends. A wait that runs
    // out stops the proof (exit 2); it never runs beside the other run.
    const heldMachine = await holdTestMachine(remoteHost, 'proof', 'red-proof', { say });
    if (!heldMachine) process.exit(2);
    const dbContainer = gitText(['config', '--get', 'sanad.remoteDbContainer']);
    const watchDb = dotnetRun && !warm && Boolean(dbContainer);
    // 2026-12-16 (Codex review PR 113, family 17: B13): the sync starts the second PC's services and holds them for the
    // run's own upper limit in minutes (the sync's limit and the longest wait for the result, every break counted, as no
    // break is dropped yet), not remote-sync.sh's default of 120: a longer proof lost its database, a shorter one held it.
    const holdMinutes = remoteHoldMinutes(timeoutMin, (hasOld ? 1 : 0) + breaks.length + (green ? (watchDb ? 2 : 1) : 0) + (warm ? 1 : 0));
    // 2026-11-20: the database starts beside the compile check and the first green run.
    // Round 2 (families 16/17: B18, F27): the check holds what it starts for this proof's own minutes (--hold), so the
    // sync's hold no longer depends on which of the two records the service first. Its receipt is its exit code alone
    // (0: ready); the proof is judged only after it (B19, F28: runRemote's end).
    let dbReady = false, dbPreflight = null;
    if (watchDb) {
      const pre = track(spawn(gitBash().exe, [remoteScript('remote-preflight.sh'), '--db', '--hold', String(holdMinutes)],
        { cwd: repo, env: bashEnv(), windowsHide: true, detached: process.platform !== 'win32', stdio: 'ignore' }));
      process.once('exit', () => stopLive(pre));
      dbPreflight = new Promise((resolve) => {
        const timer = setTimeout(() => { stopLive(pre); resolve({ ready: false, why: 'it did not end in 8 min' }); }, 8 * 60 * 1000);
        pre.on('error', (error) => { clearTimeout(timer); resolve({ ready: false, why: error.message }); });
        pre.on('exit', (status) => { clearTimeout(timer); dbReady = status === 0; resolve({ ready: dbReady, down: status === 4, why: `exit ${status}` }); });
      });
    }
    // The code id this machine will record (2026-11-17): the code as it is when the proof is sent. It is taken
    // before the sync, and after the sync the working tree must still be the tree the sync sent (below), so the id
    // is of the code the test machine runs; an edit in between leaves an id no later check will match.
    // 2026-11-20 (V1): the tree as git builds it (the way the sync does) is taken on both sides of the code id. When the
    // folder moved between them, or the sync sent another tree, the code id is of other code than the one sent.
    let treeBefore = '';
    if (keepsFacts || keepsRecord) { treeBefore = treeId(repo); proof.code = codeFingerprint(repo); if (treeId(repo) !== treeBefore) treeBefore = ''; fullTree = wholeTree(treeBefore); }
    refuseRepeatInvalid(proof.code);
    const sync = spawnSync(gitBash().exe, [remoteScript('remote-sync.sh')], { cwd: repo, env: bashEnv({ ...process.env, SANAD_SERVICES_HOLD_MINUTES: String(holdMinutes), SANAD_DB_WATCHED: watchDb ? '1' : '' }), encoding: 'utf8', windowsHide: true, timeout: SYNC_LIMIT_MS });
    const syncOut = (sync.stdout || '') + (sync.stderr || '') + (sync.error?.code === 'ETIMEDOUT' ? `\nFAILED: the sync did not end in ${SYNC_LIMIT_MS / 60000} minutes; run the proof again (npm's cache makes a second package install there faster)` : '');
    const remoteDown = 'RED-PROOF: REMOTE-DOWN — the test machine stopped answering during the proof; run it again (with the machine still down, it runs on this PC).';
    if (sync.status === 4 || /^REMOTE-DOWN\b/m.test(syncOut)) {
      // Nothing was sent: the same proof runs here, as with --local, and one line says so (2026-12-06).
      say(`RED-PROOF: HERE — ${remoteHost} does not answer, so this proof runs on this PC`);
      state.placed = `this PC — ${remoteHost} did not answer at the sync`;
      heldMachine();
      return RUN_HERE;
    }
    const synced = SYNCED_PROOF.exec(syncOut);
    // The proof runs where the sync put the code: a sync of before (2026-12-06: the installer's own end-to-end run of a
    // new proof uses the live sync) puts it in the clone, not in the task folder.
    const syncedDir = SYNCED_FOLDER.exec(syncOut)?.[1];
    if (synced && syncedDir) { remoteCmd = remoteIn(syncedDir); refuseLong(remoteCmd); }
    if (synced) state.testedTree = synced[2];
    if (!synced) { say('RED-PROOF: the test machine was not synced — ' + (syncOut.split(/\r?\n/).find(l => /REMOTE SERVICES|NO-REMOTE|REMOTE-DIRTY|FAILED|fatal|error/i.test(l)) || 'no SYNCED line')); process.exit(2); }
    // The address remote-sync reached when the machine's name did not answer (its VIA line).
    const via = /^VIA (\S+)/m.exec(syncOut);
    const viaOpt = via ? ['-o', 'HostName=' + via[1]] : [];
    say(`RED-PROOF: on ${remoteHost}${via ? ' at ' + via[1] : ''} (${synced[1].slice(0, 12)})`);
    // The log names the tree the sync sent: the one the runs there test.
    if (state.logPath) state.head = stamp(synced[2]);
    // The record is about this machine's code: its tree now (built the way the sync builds the tree it sends) must
    // be the tree the sync sent (2026-11-17).
    // 2026-12-20 (owner, 1.6.4 item 2: "If the copy fails or differs, stop that run and say so in one line. A result from
    // another tree never counts."; Codex review of PR 118): a copy of other code stops the proof here, before anything runs
    // there. Which rule wins: this one over "the proof still runs, and no success is recorded" (2026-11-17).
    if (keepsFacts || keepsRecord) {
      const here = treeId(repo), moved = treeBefore !== synced[2] ? treeBefore : here !== synced[2] ? here : null;
      if (moved !== null) { say(`RED-PROOF: the copy on ${remoteHost} is not this code (tree ${synced[2].slice(0, 12)} there, ${moved ? `${moved.slice(0, 12)} here` : 'the folder here changed while the proof began'}): a file changed while the proof was sent. Nothing ran; run the proof again.`); process.exit(2); }
    }
    // 2026-11-19: a break already caught on this exact tree (the rule the local resume uses) is not sent again. Any
    // doubt, or nothing at all left to run there, sends them all. sendIdx maps a break's place in the plan back to its place here.
    let sendBreaks = breaks, sendIdx = breaks.map((_, i) => i);
    const droppedCaught = [];
    const remoteRun = `${Date.now().toString(36)}-${process.pid}`;
    if (keepsRecord && !partial && !proof.why && !opts.includes('--fresh') && !breaks.some(b => b.single)) {
      try {
        const rec = readRecord(repo);
        const states = breakStates(repo, proof.key, breaks, proof.code, rec);
        // 2026-11-20 (V1): as the local resume, only a break this session's log shows caught on this tree is not sent.
        const held = states.map((s, i) => i).filter(i => states[i].state === 'proved' && states[i].counts);
        const sess = held.length || earlierCaught(repo, proof.key, breaks, proof.code, rec).some(Boolean) ? await sessionCaught(repo) : { why: '', keys: new Set() };
        const skip = new Set(held.filter(i => sess.keys.has(states[i].id + ' ' + proof.code)));
        const refusedHere = held.length - skip.size;
        const older = carriedOver(rec, sess, proof.code);
        for (const i of older.keys()) skip.add(i);
        const kept = states.map((s, i) => i).filter(i => !skip.has(i));
        if (!skip.size && refusedHere) say(`Resume refused for ${refusedHere} of ${breaks.length} breaks: saved for this tree, but ${refusedWhy(sess)}; sending all ${breaks.length}`);
        // 2026-12-20 (second Codex read of PR 117): with every break kept, none is sent; the old-code and the passing run are.
        if (kept.length < breaks.length && (kept.length || hasOld || green)) {
          states.forEach((s, i) => {
            if (!skip.has(i)) return;
            for (const [file, list] of Object.entries(rec.perBreak[proof.key][s.id].caught || {})) for (const t of list) droppedCaught.push({ file, ...t, by: String(breaks[i].name) });
          });
          sendBreaks = kept.map(i => breaks[i]); sendIdx = kept;
          say(`RESUMED ${breaks.length - kept.length} of ${breaks.length} breaks from saved results${older.size ? '' : ' of this tree'}${carriedNote(older.size)}; sending the other ${kept.length}${resumeNote(refusedHere, refusedWhy(sess))}`);
        }
      } catch { sendBreaks = breaks; sendIdx = breaks.map((_, i) => i); droppedCaught.length = 0; }
    }
    // A new run for this tree starts: the saved pass of the tree is withdrawn first (written again only on success).
    if (green && (keepsRecord || keepsFacts) && proof.code) { try { withdrawRunFacts(repo, proof.key, proof.code); } catch (e) { if (e && e.code === 'RECORD_BUSY') refuse('RED-PROOF: the saved pass of this tree cannot be withdrawn: the proof record is busy. Run the command again.'); } }
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-proof-'));
    // The commit this sync made goes with the plan: the test machine tests it, not whatever HEAD it has by
    // then (2026-11-12, S3). The changed test files go too: there, nothing differs from that commit.
    fs.writeFileSync(path.join(local, planName), JSON.stringify({
      oldLabel: oldRef, green, breaks: sendBreaks, commit: synced[1], testFiles: testFiles || [],
      warm, kept: keptAtFix.map(k => k.file), ...(partial ? { partial } : {}), ...(oneRun ? { oneRun: true } : {}), ...(redCheck ? { redCheck: true } : {}), ...(scopeFiltered ? { scopeFiltered } : {}),
      ...(oldMissingNames.size ? {
        oldMissingNames: [...oldMissingNames], buildTests: planBuildTests(buildTests),
        resumedBreaks: breaks.filter((_, i) => !sendIdx.includes(i)).map(({ name, mustFail }) => ({ name, mustFail })),
      } : {}),
      ...(watchDb ? { watchDb: true } : {}),
      old: hasOld ? oldRun.map(f => { try { return { file: f, content64: git('show', `${oldRef}:${f}`).toString('base64') }; } catch { return { file: f, content64: null }; } }) : [],
    }));
    const here = path.dirname(fileURLToPath(import.meta.url));
    const scripts = proofScripts(here);
    for (const f of scripts) fs.copyFileSync(path.join(here, f), path.join(local, f));
    // BatchMode: a password prompt nobody can answer fails at once instead of waiting.
    const sshOpts = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', ...viaOpt];
    spawnSync('ssh', [...sshOpts, remoteHost, windows ? `if not exist "${dir.replace(/\//g, '\\')}" mkdir "${dir.replace(/\//g, '\\')}"` : `mkdir -p '${dir}'`], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
    // scp reads "C:/..." as a host name, so it copies by file name from inside the folder.
    const scp = spawnSync('scp', ['-q', ...sshOpts, planName, ...scripts, `${remoteHost}:${dir}/`], { cwd: local, encoding: 'utf8', windowsHide: true, timeout: 120000 });
    if (scp.status !== 0) { say('RED-PROOF: could not copy the proof to the test machine — ' + ((scp.stderr || '').trim().split(/\r?\n/).pop() || 'scp failed')); process.exit(2); }
    // Each line as it comes, so a long proof is never silent. The runs there stop at their own limit;
    // this wait is the backstop for a lost connection.
    const runs = (hasOld ? 1 : 0) + sendBreaks.length + (green ? (watchDb ? 2 : 1) : 0) + (warm ? 1 : 0);
    const waitMin = remoteWaitMinutes(timeoutMin, runs);
    // The proof is sent: its runs start there now (2026-11-17, see proofStarts).
    proofStarts();
    // The failing tests of each caught break, as the test machine's runner named them (its RED-PROOF-CAUGHT lines).
    const sentCaught = [];
    // Round 3 (Codex fred red-proof:2635): no skip receipt (RED-PROOF-GREENSKIP) from the green run is no "0 skipped":
    // skipText() is then null, and every new test reads not green there (skippedOnFix 'unsent').
    let sentOldRed = null, sentSkips = null, reportedCaught = 0, sawGreen = false;
    const skipText = () => (sentSkips === null ? null : sentSkips.join('\n'));
    let dbUnavailable;
    // Round 3: the machine's own PROVED line waits for the database check's end; a failed check drops it (ENVIRONMENT ✗).
    const heldProved = [];
    const r = await new Promise((resolve) => {
      // 2026-12-16 (family 11: F13): tracked, so a stop here ends the ssh session too (guardStops).
      const child = track(spawn('ssh', ['-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=6', ...sshOpts, remoteHost, remoteCmd], { windowsHide: true, stdio: [watchDb ? 'pipe' : 'ignore', 'pipe', 'pipe'] }));
      if (watchDb) child.stdin.on('error', () => { /* ssh's exit reports a lost connection */ });
      const show = (l) => {
        // The proof worker asks for the database (2026-11-20): Sanad's own two processes, the answer from the check's exit.
        if (watchDb && l === 'RED-PROOF-DB-START: ready?') { child.stdin.write(dbReady ? 'ready\n' : 'pending\n'); return; }
        if (watchDb && l === 'RED-PROOF-DB-WAIT: ready?') {
          dbPreflight.then((result) => {
            if (child.stdin.destroyed || child.stdin.writableEnded) return;
            if (!result.ready) dbUnavailable = result;
            child.stdin.end(result.ready ? 'ready\n' : 'unavailable\n');
          });
          return;
        }
        const oldNames = readOldRedLine(l);
        if (oldNames) { sentOldRed = oldNames; return; }
        const skipsSent = readGreenSkipLine(l);
        if (skipsSent) { sentSkips = skipsSent; return; }
        // The passing run's line: its fact is saved now, under the code id taken before the sync (2026-11-20, V1).
        if (isGreenLine(l)) {
          sawGreen = true;
          if (green && (keepsRecord || keepsFacts) && proof.code && !proof.why) { try { writeRunFacts(repo, proof.key, { tree: proof.code, run: remoteRun, green: true }); } catch { /* not saved */ } }
          return;
        }
        const sent = readCaughtLine(l);
        if (sent) {
          sent.i = sendIdx[sent.i];
          sentCaught.push(sent);
          // Saved now, as its line arrives (2026-11-19), not only when the whole proof ends.
          if (keepsRecord && !partial && proof.code && !proof.why && breaks[sent.i] && !breaks[sent.i].single) {
            try {
              const b = breaks[sent.i];
              const sp = (testFiles || []).flatMap(f => { try { return testSpans(textAt(f), f); } catch { return []; } });
              const by = caughtTests(b.mustFail, sent.failed, namePairs(), sp);
              writeBreakResult(repo, proof.key, b, { state: 'caught', tree: proof.code, run: remoteRun, ms: null, caught: by, loads: loadsOf(sent.loads, by.map((t) => t.file)) });
            } catch { /* not saved: the end of the proof still records it */ }
          }
          // The caught result's own line, with the tail (2026-11-20, U2): a proof stopped before its report still shows it.
          if (keepsRecord && !partial && proof.code && !proof.why && breaks[sent.i] && !breaks[sent.i].single) say(`  BREAK ✓ ${breaks[sent.i].name}: caught on the test machine${caughtTail(breakId(breaks[sent.i]), proof.code)}`);
          return;
        } // read for the record: the BREAK ✓ line of the report says it again
        // A caught line of the report gets the tail of this machine's own break id and code id (the test machine does not
        // know them). The report lists the caught breaks in the plan's order, as the RED-PROOF-CAUGHT lines named them.
        const caughtRow = /^(\s*BREAK ✓ )(.+?): all \d+ named test\(s\) fail\s*$/.exec(l);
        if (caughtRow && keepsRecord && proof.code && !proof.why) {
          const order = [...new Set(sentCaught.map(c => c.i))].sort((a, b) => a - b);
          const at = order[reportedCaught++];
          if (at !== undefined && breaks[at] && !breaks[at].single && String(breaks[at].name) === caughtRow[2]) l += caughtTail(breakId(breaks[at]), proof.code);
        }
        // 2026-11-23: an invalid break the test machine names is saved here too, so the same proof does not run again on
        // the same code with the same break (refuseRepeatInvalid).
        // The break is found by its whole name (attack, 2026-11-23: a name that holds ": " was cut at it): the longest
        // name of the list that the line names, followed by ": ".
        const invalidRow = /^\s*BREAK INVALID ✗ (.*)$/.exec(l);
        if (invalidRow && keepsRecord && proof.code && !proof.why) {
          const named = breaks.filter((x) => !x.single && invalidRow[1].startsWith(String(x.name) + ': ')).sort((x, y) => String(y.name).length - String(x.name).length);
          // Two breaks of that same name: the line cannot tell which one, so neither is saved (re-check 3).
          const b = named.length && named.filter((x) => String(x.name) === String(named[0].name)).length === 1 ? named[0] : null;
          if (b) { try { writeBreakResult(repo, proof.key, b, { state: 'invalid', tree: proof.code, run: remoteRun, ms: null }); } catch { /* not saved: the run may start again */ } }
        }
        if (redCheck && /^\s*TEST (?:✓|OPEN)|^RED-PROOF: RED CHECK ✓/.test(l)) return;   // said here, below: the new tests are known here only
        if (watchDb && /^RED-PROOF: PROVED/.test(l)) heldProved.push(l);
        else if (l.trim() && !/post-quantum|store now|openssh\.com\/pq/.test(l)) say(l);
      };
      const rest = { stdout: '', stderr: '' };
      for (const key of ['stdout', 'stderr']) {
        child[key].setEncoding('utf8');
        child[key].on('data', (d) => { const parts = (rest[key] + d).split(/\r?\n/); rest[key] = parts.pop(); parts.forEach(show); });
      }
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, waitMin * 60000);
      child.on('error', (error) => { clearTimeout(timer); resolve({ status: null, error }); });
      child.on('close', (status) => { clearTimeout(timer); show(rest.stdout); show(rest.stderr); resolve({ status, timedOut }); });
    });
    // Round 2 (B19, F28): a proof whose green was trusted while the database still started is judged only once the check
    // ended: a check that did not end with exit 0 makes it ENVIRONMENT ✗ (exit 6), and what it saved is taken back.
    const preEnd = watchDb && !r.timedOut && (r.status === 0 || r.status === 6) ? await dbPreflight : null;
    const dbFailed = preEnd && !preEnd.ready ? preEnd : (!r.timedOut && r.status === 6 ? dbUnavailable : null);
    const status = r.timedOut ? 5 : r.status === 255 || dbFailed?.down ? 4 : dbFailed ? 6 : r.status ?? 2;
    const dbVerdict = status === 6 && dbFailed ? `RED-PROOF: ENVIRONMENT ✗ — the database on the test machine was not ready (its check ended with ${dbFailed.why}); nothing proved.` : '';
    if (!dbFailed) heldProved.forEach(say);
    if (dbVerdict) say(dbVerdict);
    if (status === 4) say(remoteDown);
    // A machine or database stop (exit 6) says nothing about the code: what this run saved is taken back, as the local path does.
    if (status === 6 && (keepsRecord || keepsFacts)) { try { takeBackRun(repo, remoteRun); } catch { /* an entry's tree still voids it after any edit */ } }
    if (r.error) say('RED-PROOF: could not start ssh — ' + r.error.message);
    if (r.timedOut) say(`RED-PROOF: TIMEOUT ✗ — ${remoteHost} sent no result within ${waitMin} min; each run there stops at its own ${timeoutMin} min limit.`);
    // The test machine's log, with its runs' output, becomes this log under this run's first line; when it
    // cannot be fetched, this run's own lines are written instead (by the exit handler).
    if (state.logPath) {
      spawnSync('scp', ['-q', ...sshOpts, `${remoteHost}:${dir}/${logName}`, logName], { cwd: local, windowsHide: true, timeout: 120000 });
      try { state.remoteLog = fs.readFileSync(path.join(local, logName), 'utf8'); } catch { /* not fetched */ }
      if (state.remoteLog && dbFailed) state.remoteLog = state.remoteLog.split(/\r?\n/).filter((l) => !/^RED-PROOF: PROVED/.test(l)).join('\n');
      if (state.remoteLog) state.remoteLog = [...deferredBreaks, ...(dbFailed ? [dbVerdict || remoteDown] : []), state.remoteLog].join('\n');
    }
    const there = windows ? dir.split('/').join('\\') + '\\' : dir + '/';
    const mine = [planName, logName].map(n => `"${there}${n}"`).join(' ');
    spawnSync('ssh', [...sshOpts, remoteHost, windows ? `del /q ${mine} 2>nul` : `rm -f ${mine}`], { stdio: 'ignore', windowsHide: true, timeout: 60000 });
    fs.rmSync(local, { recursive: true, force: true });
    // The record is this machine's: the test files and break targets proved are the ones here, unchanged since the sync.
    // 2026-11-17: a passing run that cannot be recorded says why, and its entry stays not ok (proofStarts), so the
    // success of an earlier run does not stand in for it.
    const same = (hashes) => { try { return JSON.stringify(testFileHashes(repo, Object.keys(hashes))) === JSON.stringify(hashes); } catch { return false; } };
    const targets = (() => { try { return testFileHashes(repo, [...new Set(breaks.map(b => b.file))]); } catch { return null; } })();
    // Round 4: the green fact saved as its line came carries no skip list (the receipt comes later). A proof that does not
    // reach the full write below adds it now, so a later old-code run of this run id never credits a test green skipped.
    if (sawGreen && status !== 0 && status !== 6 && green && (keepsRecord || keepsFacts) && proof.code && !proof.why) {
      try { writeRunFacts(repo, proof.key, { tree: proof.code, run: remoteRun, notGreen: (newTests || []).filter((t) => skippedOnFix(t, skipText())) }); } catch { /* not saved */ }
    }
    // 2026-12-20 (last Codex read of PR 117): an end with exit 0 alone proves nothing. The machine sends a line of its own for
    // the passing run, and one for the old code; without it nothing is proved and nothing is kept.
    const silent = status !== 0 ? '' : green && !sawGreen ? 'the passing run' : hasOld && !sendBreaks.length && !sentOldRed ? 'the old-code run' : '';
    if (silent) {
      if (keepsRecord || keepsFacts) { try { takeBackRun(repo, remoteRun); } catch { /* an entry's tree still voids it after any edit */ } }
      say(`RED-PROOF: NOT PROVED ✗ — the test machine sent no result of ${silent}, so nothing is proved and nothing was recorded. Run it again.`); process.exit(1);
    }
    // The run facts (2026-11-19): green on this tree, and the new tests red on the old code (the machine says the failing
    // names of its old-code run). Saved under the code id taken before the sync, never the tree as it is now.
    // 2026-12-16 (Codex review PR 113 round 2, family 7: F13): the skip lines the test machine sent are applied here, with
    // breaks too: a new test skipped on the fixed tree (or hidden by unnamed skips) is not proven, and with --strict-tests the
    // proof is not proved and records nothing, as the local path reads its own green run.
    if (status === 0 && keepsRecord && !partial && !oneRun && green) {
      // Third read of PR 118: a test of another command (a Python test beside node --test) is held back only when the run
      // itself says it skipped it; that the run does not name it, or hides skips, says nothing of a test it never runs.
      const mine = new Set(judgedTests(newTests) || []);
      const hidden = (newTests || []).filter((t) => { const why = skippedOnFix(t, skipText()); return why && (why === 'skipped' || mine.has(t)); });
      for (const t of hidden) say(`  TEST NOT PROVEN ✗ ${String(t.titles[t.titles.length - 1])}: ${skipWhy(skippedOnFix(t, skipText()))}`);
      // Round 3 (Codex fred red-proof:2637): what this run saved as it came in (the green fact, each caught break) is taken
      // back, so a refused proof leaves no evidence a later check could use.
      if (hidden.length && opts.includes('--strict-tests')) {
        try { takeBackRun(repo, remoteRun); } catch { /* an entry's tree still voids it after any edit */ }
        say('RED-PROOF: NOT PROVED ✗ — a new test did not run on the fixed tree (see above), so --strict-tests records nothing.'); process.exit(1);
      }
    }
    // 2026-12-20 (Codex review of PR 118): the test machine knows no new tests (they are new only against the base here), so
    // a new test that no break names and that never failed on the old code passed there, while the same proof here says NOT
    // PROVEN. The second PC is the default now, so this machine reads it as the local path does.
    if (status === 0 && keepsRecord && !partial && !oneRun && !redCheck && opts.includes('--strict-tests')) {
      const red = sentOldRed ? redOldMatches(newTests || [], sentOldRed, { cwd: recordCwd, roots: [] }) : [];
      // Only the tests this command runs, as the local path reads them (judgedTests; second read of PR 118).
      const open = (judgedTests(newTests) || []).filter((t) => !red.includes(t) && !breaks.some((b) => namedBy(b.mustFail, t)));
      for (const t of open) say(`  TEST NOT PROVEN ✗ ${String(t.titles[t.titles.length - 1])}: it has no failing test result on the old code and no caught break names it; add a break whose mustFail names it`);
      if (open.length) {
        try { takeBackRun(repo, remoteRun); } catch { /* an entry's tree still voids it after any edit */ }
        say('RED-PROOF: NOT PROVED ✗ — a new test is not proven (see above), so --strict-tests records nothing.'); process.exit(1);
      }
    }
    if (status === 0 && (keepsFacts || keepsRecord) && proof.code && !proof.why) {
      if (green) {
        const mineGreen = new Set(judgedTests(newTests) || []);
        const notGreen = (newTests || []).filter((t) => { const why = skippedOnFix(t, skipText()); return why && (why === 'skipped' || mineGreen.has(t)); });
        try { writeRunFacts(repo, proof.key, { tree: proof.code, run: remoteRun, green: true, full: fullTree, ...(redCheck ? { redCheck: true } : {}), notGreen, ...(hasOld && sentOldRed ? { redOld: redOldKept(sentOldRed, skipText(), []), old: oldSha } : {}) }); } catch { /* not saved */ }
      } else if (keepsFacts && hasOld && sentOldRed) {
        // No passing run in this call (2026-11-20): the red-on-old facts are saved beside the pass an earlier run left
        // for this same tree (its run id is kept), as the local path does.
        const red = redOldKept(sentOldRed, '', []);
        if (red.length) {
          try {
            const prev = readRecord(repo)?.runs?.[proof.key]?.[proof.code];
            const factsRun = prev && typeof prev.run === 'string' && prev.run ? prev.run : remoteRun;
            writeRunFacts(repo, proof.key, { tree: proof.code, run: factsRun, redOld: red, old: oldSha });
          } catch { /* not saved */ }
        }
      }
    }
    // The one-run proof (2026-11-30, light path A task 2): this machine knows the new tests, the test machine sent the
    // names that failed on the old code. Every new test must be among them, else the proof is not proved (exit 1).
    if (status === 0 && oneRun) {
      const list = oneRunList(sentOldRed ? redOldMatches(newTests || [], sentOldRed, { cwd: recordCwd, roots: [] }) : [], { greenOutput: green ? skipText() : '' });
      if (!list) { proof.why = 'TEST NOT PROVEN: a new test did not fail on the old code'; say('RED-PROOF: NOT PROVED ✗ — the one-run proof needs every new test red on the old code; see the lines above; files restored.'); process.exit(1); }
      if (!proof.why && !fileHashes) proof.why = `there is no merge base with ${base}, so the changed test files are not known`;
      if (!proof.why && !same(fileHashes)) proof.why = 'a test file here changed after the proof was sent';
      if (proof.why) say(`RED-PROOF: could not write the proof record — ${proof.why}. Run the proof again.`);
      else { record({}, list, { remote: remoteHost, oneRun: true }); verdict(ONE_RUN_PROVED); }
      process.exit(proof.proved ? 0 : 1);
    }
    if (status === 0 && keepsRecord && !partial) {
      if (!proof.why && !fileHashes) proof.why = `there is no merge base with ${base}, so the changed test files are not known`;
      if (!proof.why && !same(fileHashes)) proof.why = 'a test file here changed after the proof was sent';
      if (!proof.why && !(targets && breaks.length)) proof.why = 'a file a break changes is not here any more';
      if (proof.why) say(`RED-PROOF: could not write the proof record — ${proof.why}. Run the proof again.`);
      else {
        // The names the test machine's runner printed, matched to the tests this machine's test files declare.
        const pairsHere = namePairs();
        const spansHere = (testFiles || []).flatMap(f => { try { return testSpans(textAt(f), f); } catch { return []; } });
        record(targets, [...sentCaught.flatMap(c => (breaks[c.i] && !breaks[c.i].single
          ? caughtTests(breaks[c.i].mustFail, c.failed, pairsHere, spansHere).map(t => ({ ...t, by: String(breaks[c.i].name) })) : [])), ...droppedCaught], { remote: remoteHost });
        // With no break sent, the test machine had no proof to name: this machine says the verdict.
        if (!sendBreaks.length && proof.proved) verdict(`RED-PROOF: PROVED ✓ — ${hasOld ? 'red on the old code, ' : ''}${breaks.length} break(s) caught${green ? ', green on the fix' : ''}; files restored.`);
      }
    }
    // The red check's new tests are known here only: each is judged by the names the test machine sent (2026-12-20).
    if (status === 0 && redCheck) {
      const tests = judgedTests(newTests) || [];
      verdict(redCheckLine(tests.length, redRows(tests, sentOldRed ? redOldMatches(tests, sentOldRed, { cwd: recordCwd, roots: [] }) : [])));
    }
    // Round 2, family 8: on the test machine the receipt is the proof record this machine wrote (the machine's own verdict
    // line is printed text, never read); a run that writes none does not pass a round.
    // Round 3 (Codex fred red-proof:2681): a proof that keeps no record (--old and/or --then-green, no break plan) passes by
    // the machine's own structured lines instead: the green line when it ran green, sure red names when it ran the old code.
    const ordinary = !keepsRecord && !partial && !breaks.length && (hasOld || green);
    state.verdict = status === 0 && (proof.proved || (ordinary && !proof.why && (!green || sawGreen) && (!hasOld || Boolean(sentOldRed?.length))));
    process.exit(status);
  }

  // The proof record entry of a passing --breaks run (2026-11-12, S4/C5/S12/S8): under this command and
  // folder, the tests its breaks made fail and the files the breaks changed. 2026-11-17 (audit): `caught` names
  // those tests one by one ({ line, title, ran, by } per test file; `files` holds the hash of each such file) in
  // place of every changed test file that held one, and `code` is the id of the code under test (proofStarts).
  // `caught` comes from caughtTests: here from each caught break's own run, after a test machine's run from the
  // names it sent.
  function record(targets, caught, extra = {}) {
    // A --changed-since run proved only the breaks it kept: it never writes the record, so pre-review never takes it
    // for the full proof (2026-11-16). Here and after a test machine's run.
    if (partial) return;
    const parts = breaks.filter(b => !b.single).flatMap(b => b.mustFail.map(String));
    if ((!parts.length && !oneRun) || !testFiles) return;
    if (!proof.code) {
      proof.why = 'git could not give one id of the code under test (its add or write-tree failed)';
      say(`RED-PROOF: could not write the proof record — ${proof.why}`);
      return;
    }
    const byFile = {};
    for (const t of caught) if (fileHashes[t.file]) (byFile[t.file] ||= []).push({ line: t.line, title: t.title, ran: t.ran, by: t.by });
    const files = Object.keys(byFile).sort();
    try {
      writeEntry(repo, proof.entry, { ok: true, base, command, cwd: recordCwd, sites: proof.sites, breaks: breaks.length, old: hasOld, green,
        files: Object.fromEntries(files.map(f => [f, fileHashes[f]])), targets, caught: Object.fromEntries(files.map(f => [f, byFile[f]])), code: proof.code, ...extra });
      proof.proved = true;
    } catch (e) { say('RED-PROOF: could not write the proof record — ' + e.message); }
  }
  // The one-run proof's list (2026-11-30, light path A task 2): `red` holds the new tests that failed on the old code.
  // One row per new test; null when a new test is not among them, or when the change has no new test at all (a proof
  // with no test proves nothing). Each test is recorded as caught by the old code.
  // Review of light path A (2026-12-01, task 2 hole 2): only the new tests this command runs (proofScope): with a page
  // side and a server side, each proof answers for its own side's new tests, never the other's.
  // Review of light path A (2026-12-01, task 2 hole 8): true when a new test is skipped on the fixed tree: skipped in its
  // source (skip, todo, Skip=), or named on a skipped line of the green run. Such a test did not pass there.
  // 2026-12-16 (Codex review PR 113, family 7: F5): it says why: 'skipped' (its source or a named skip line), 'unnamed' (the
  // green totals count skipped tests the runner did not name one by one, so any new test may be one: pytest -q "1 skipped"
  // passed a skipped new test), or '' (it ran).
  function skippedOnFix(t, greenOutput) {
    if (greenOutput === null) return 'unsent';
    const title = String(t.titles[t.titles.length - 1]).toLowerCase();
    try { if (skippedLines(textAt(t.file), t.file).has(t.line)) return 'skipped'; } catch { /* not read: the run lines decide */ }
    if (skipLinesOf(greenOutput).some((l) => l.toLowerCase().includes(title))) return 'skipped';
    // Round 3 (Codex fred red-proof:2735): a green run that names the tests it passed (pytest -v, node's TAP) must name it.
    const passed = passedTitles(greenOutput);
    if (passed && !passed.has(title)) return 'not-named';
    return unnamedSkips(greenOutput) ? 'unnamed' : '';
  }
  function skipWhy(why) {
    if (why === 'unsent') return "the test machine sent no receipt of its green run's skipped tests, so no new test counts as green there";
    if (why === 'not-named') return 'the green run names the tests that passed, and this one is not among them, so it did not pass there';
    return why === 'unnamed'
      ? 'the green run counts skipped or left-out (deselected, todo) tests it does not name one by one, so it may be one of them and is not counted green: run green without a filter, with a report that names each skipped test'
      : 'it is skipped on the fixed tree, so it did not pass there';
  }
  // 2026-12-16 (Codex review PR 113 round 2, family 7: F12): the new tests red on the old code that the saved facts may
  // name: a test skipped on the fixed tree (its source, a named skip, or a green run that hides tests) saves no evidence.
  function redOldKept(names, greenOutput, roots = runRoots) {
    return redOldMatches(newTests || [], names, { cwd: recordCwd, roots }).filter((t) => !skippedOnFix(t, greenOutput))
      .map((t) => ({ file: t.file, line: t.line, title: String(t.titles[t.titles.length - 1]) }));
  }
  // Round 3 (Codex fred red-proof:3558): a command of a known language answers only for its own tests (ownTests); a
  // program of no known language (a project's own script) may run any runner, so it still answers for every new test.
  function judgedTests(list) { return proofLanguage(command) ? ownTests(list) : list; }
  /** The red check's row of each new test (`red`: those with a failing result of their own on the old code); how many are open. */
  function redRows(tests, red, byBuild = false) {
    let open = 0;
    for (const t of tests) {
      const name = String(t.titles[t.titles.length - 1]);
      if (red.includes(t)) { say(`  TEST ✓ ${name}: old code RED`); continue; }
      open++;
      say(`  TEST OPEN ◦ ${name}: no failing result of its own on the old code${byBuild ? ' (the old code does not build with it)' : ''}; the break plan needs a break whose mustFail names it`);
    }
    return open;
  }
  function oneRunList(red, { byBuild = false, greenOutput = '' } = {}) {
    const fresh = ownTests(newTests);
    const titleOf = (t) => String(t.titles[t.titles.length - 1]);
    // 2026-12-11 (owner, PR 1, node:test proofs): a new test file counts whether it is committed or not (changedTestFiles reads the
    // untracked files too). With no merge base (the base ref is not in this clone) no file reads as changed at all: say so.
    if (!fresh.length && !testFiles) { say(`  TEST NOT PROVEN ✗ no merge base of ${base} and HEAD here, so no test file reads as changed and no test as new: pass --base <the branch or commit this change starts from>`); return null; }
    if (!fresh.length) { say('  TEST NOT PROVEN ✗ the changed test files this command runs hold no new test, so this one-run proof proves nothing: add the test that fails on the old code'); return null; }
    const skipped = (t) => skippedOnFix(t, greenOutput);
    // The file the change added that the test's file imports ('' for none), read here, as the test machine sends no reason.
    const importsAdded = (t) => { try { const text = textAt(t.file); return addedFiles.find((a) => addedImportNames(text, t.file, a)) || ''; } catch { return ''; } };
    let all = true;
    for (const s of newSkipped.filter((x) => scope.has(x.file))) { say(`  TEST NOT PROVEN ✗ ${String(s.titles[s.titles.length - 1] ?? 'a test')}: this change adds it skipped, so it never runs and cannot fail`); all = false; }
    for (const t of fresh) {
      const skip = skipped(t);
      if (skip) { say(`  TEST NOT PROVEN ✗ ${titleOf(t)}: ${skipWhy(skip)}`); all = false; }
      else if (red.includes(t)) say(`  TEST ✓ ${titleOf(t)}: old code RED${byBuild ? ' (by build: it uses a name the old code lacks)' : ''}`);
      else if (byBuild) { say(`  TEST NOT PROVEN ✗ ${titleOf(t)}: the old code did not build, and this test uses no name the old code lacks, so it never ran there: prove it with a break whose mustFail names it (breaks.mjs, then this proof with --breaks)`); all = false; }
      // Review (2026-12-07): its file imports a file the change added, so the file did not load on the old tree and this
      // test, which uses no name imported from that file, never ran there (absentImports).
      else if (importsAdded(t)) { const via = importsAdded(t); say(`  TEST NOT PROVEN ✗ ${titleOf(t)}: it never ran on the old code, because its file imports ${via}, which the old tree does not have: move it to a test file that does not import ${via}, or prove it with a break whose mustFail names it`); all = false; }
      else { say(`  TEST NOT PROVEN ✗ ${titleOf(t)}: it did not fail on the old code, so it cannot fail`); all = false; }
    }
    return all ? fresh.map((t) => ({ file: t.file, line: t.line, title: titleOf(t), ran: titleOf(t), by: 'old code' })) : null;
  }

  // One run with some files changed: back up, change, run, always restore. This changes the WORKING FOLDER
  // (one --break, or --parallel 1), so a stop must put the file back (2026-11-12, S13: Ctrl-C or a stopped
  // task left the product file broken; only a --restore hint was printed). Ctrl-C, SIGTERM and Ctrl-Break
  // stop the test run, put the files back and end the proof (exit 2); a thrown error or any other exit puts
  // them back through the exit handler. A hard kill (taskkill /F) runs no handler: the --restore hint stays.
  // The command for one break (2026-11-19): only the tests its mustFail names, built on the machine that runs it.
  // The passing run and the old-code run keep the full command. A narrowed run that ran no test runs once more in
  // full. Any doubt gives the full command (selectCommand). The record key stays the full command.
  async function runForJob(job, cwd, env, control = null) {
    let cmd = command;
    if (job && job.kind === 'break' && !job.b.single) {
      try { const sel = selectCommand(command, job.b.mustFail, selectable, { cwd: path.relative(repo, cwdHere) }); if (sel.narrowed && Array.isArray(sel.command)) cmd = sel.command; } catch { cmd = command; }
    }
    // 2026-12-20 (Codex attack on PR 117): a break's own Node run notes the files each test process loaded, broken code and
    // all (NODE_V8_COVERAGE, as evidence.mjs does for a suite). carriedOver reads them; without them the break runs again.
    let seen = '';
    if (job && job.kind === 'break' && !job.b.single && !env.NODE_V8_COVERAGE && /^(?:node|npm|npx|pnpm|yarn)(?:\.(?:exe|cmd))?$/i.test(path.basename(String(command[0])))) {
      try { seen = loadsFolder(); env = { ...env, NODE_V8_COVERAGE: seen }; } catch { seen = ''; }
    }
    let r = await runProcess(cmd, cwd, env, control);
    // 2026-11-19: a narrowed run that missed a failure the break names is judged only after the full command ran once.
    // 2026-12-13 (Codex re-check r2, PR 110 F1): a narrowed command too long for cmd.exe runs the full command instead.
    if (cmd !== command && (ranNoTest(r) || r.error?.code === 'E2BIG' || (!r.timedOut && !r.error && breakState(job.b, r).state === 'not-caught'))) r = await runProcess(command, cwd, env, control);
    if (seen) {
      try { r.loads = readLoads(path.resolve(cwd, path.relative(cwdHere, repo)), seen, repo); } catch { /* not known: the break runs again after a later fix */ }
      try { fs.rmSync(seen, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* this run's own temp folder */ }
    }
    return r;
  }
  // 2026-12-16 (Codex review PR 113, family 11: F13): one stop handler for every run mode (one copy after another, the
  // kept copies side by side, --warm, the test machine's ssh), set before the first process starts. A stop (Ctrl-C,
  // SIGTERM, Ctrl-Break) ends every process the proof started, through its own handle and the processes under it, puts a
  // swapped file back, says so and exits 2. Only the one-after-another mode had it (set at its first swap): stopped while
  // its kept copies ran, a proof died at once and left their test processes (each in its own process group) running.
  function guardStops() {
    if (guardStops.set) return;
    guardStops.set = true;
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
      process.on(signal, () => {
        for (const child of running) { stopLive(child); try { child.kill('SIGKILL'); } catch { /* already gone */ } }
        const back = [putBack(), ...[...copySwaps].map(putCopyBack)].every(Boolean);
        copySwaps.clear();
        say(`RED-PROOF: NOT PROVED ✗ — stopped by ${signal}; ${back ? 'files restored' : 'the files could NOT be restored (see above)'}.`);
        process.exit(2);
      });
    }
  }
  async function swapRun(changes, job = null) {
    guardStops();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'red-proof-'));
    const manifest = { repo, v: 2, files: [] };
    changes.forEach((c, i) => {
      const target = path.join(repo, c.file);
      const existed = fs.existsSync(target);
      const entry = { file: c.file, existed, backup: `file-${i}` };
      if (existed) { const buf = fs.readFileSync(target); fs.writeFileSync(path.join(dir, entry.backup), buf); entry.sha = sha(buf); entry.mode = fs.statSync(target).mode & 0o7777; }
      manifest.files.push(entry);
    });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    // 2026-12-09 (owner: "every path in a printed command is quoted"): one shell word each, as steps.mjs q.
    const word = (p) => { const v = String(p).replace(/\\/g, '/'); return /^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`; };
    say(`RED-PROOF: backups in ${dir} (if this run is killed: node ${word(process.argv[1])} --restore ${word(dir)})`);
    let result, swapError = null;
    swapped = dir;
    try {
      // 2026-12-16 (Codex review PR 113, family 9: F11): every new content is worked out first, and the manifest names what
      // the proof writes (`wrote`) before the first write, so a put-back can tell the proof's bytes from an edit saved
      // while the proof ran (restore).
      // Round 3 (Codex fred red-proof:2824, 2830): `wrote` is saved once its write is done (a write recorded before it ran
      // let a put-back undo a delete the user made first), and the write is swapIf: a save after the check is kept.
      const nexts = changes.map((c) => c.content(path.join(repo, c.file)));
      changes.forEach((c, i) => {
        const next = nexts[i];
        // Round 2 (F20): a file saved after its backup is the user's: it is not written, and the swap stops.
        if (!swapIf(path.join(repo, c.file), manifest.files[i].existed ? manifest.files[i].sha : null, next)) throw new Error(`${c.file} changed while the proof ran, so the proof did not write it`);
        manifest.files[i].wrote = next === null ? null : sha(Buffer.from(next));
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
      });
      result = await runForJob(job, cwdHere, runEnv);
    } catch (e) {
      swapError = e;
    } finally {
      if (!putBack()) process.exit(2);
    }
    if (swapError?.noop) return { status: null, stdout: '', stderr: '', noop: true, why: swapError.message };
    if (swapError) { say('RED-PROOF: could not swap the files — ' + swapError.message + '; files restored.'); process.exit(2); }
    return result;
  }
  // One process: no typed input (2026-11-09: an open input pipe let cmd.exe wait for ever), the env
  // file's variables (a kept copy's run: copyRunEnv), and the time limit, past which it and every process it
  // started are stopped.
  // `control` (a kept copy's run): runParallel's stuck watch gets control.stop, which ends the run like the limit.
  // 2026-12-16 (Codex review PR 113, family 12: C1): with the hold's worker count (coreHold.workers > 0), the command goes
  // through cores.mjs workerArgs first; its CORES line is said once per command shape.
  const workerLines = new Set();
  function withWorkers(argv) {
    if (!coreHold || !(coreHold.workers > 0)) return argv;
    // Round 2 (family 12: C16): the copies that run side by side share the count; each gets its part, at least 1.
    const planned = workerArgs(argv, Math.max(1, Math.floor(coreHold.workers / (inCopies ? parallel : 1))), { held: coreHold.held });
    if (!workerLines.has(planned.line)) { workerLines.add(planned.line); say(`RED-PROOF: ${planned.line}`); }
    return planned.flag ? planned.argv : argv;
  }
  function runProcess(argv, cwd, env = runEnv, control = null) {
    argv = withWorkers(argv);
    return new Promise((resolve) => {
      let stdout = '', stderr = '', settled = false, timedOut = false, grace = null, timer = null;
      // 2026-12-13 (Codex re-check r2, PR 110 F1): a cmd.exe line over its limit does not start, and cmd.exe's own
      // "The command line is too long." is a start that failed (cmdLaunch, cmdSaidTooLong): both end as a spawn error.
      const launch = cmdLaunch(argv, { env, cwd });
      const end = (r) => {
        if (settled) return;
        settled = true; clearTimeout(timer); clearTimeout(grace);
        const got = { stdout, stderr, timedOut, ...r };
        if (launch.viaCmd && cmdSaidTooLong(got)) got.error = tooLongError('cmd.exe said "The command line is too long."');
        resolve(got);
      };
      if (launch.error) { end({ status: null, error: launch.error }); return; }
      let child;
      try {
        // 2026-12-12 (owner, PR 110: the npm spawn bug on Windows): npm, npx, pnpm and yarn are .cmd files there, which
        // start only through cmd.exe (win-command.mjs); an .exe and every other platform start as before.
        // 2026-12-17 (owner, item 1 after 1.6.0): on Windows the run starts in a job box (win-job.mjs): what it leaves
        // behind ends with it, and stopTree's taskkill of the box's wrapper (by its process id) ends the whole box.
        child = spawnInJob(argv, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      } catch (error) { end({ status: null, error }); return; }
      track(child);
      timer = setTimeout(() => { timedOut = true; stopLive(child); }, limitMs);
      if (control) control.stop = () => { timedOut = true; stopLive(child); };
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', (error) => end({ status: null, error }));
      // A process the run started can hold the output open after the run ends: wait 2 s for it, no more.
      child.on('exit', (status) => { grace = setTimeout(() => end({ status }), 2000); });
      child.on('close', (status) => end({ status }));
    });
  }
  function stopTree(pid) {
    if (!pid) return;
    if (process.platform === 'win32') { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); return; }
    // Round 3 (Codex fred red-proof:2795): every process under it is found by its parent (ps) before any is stopped, so a
    // worker a test moved to its own process group is stopped too, each with its group (taskkill /T does this on Windows).
    const all = [pid];
    try {
      const kids = new Map();
      for (const row of execFileSync('ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8' }).split('\n')) {
        const [p, pp] = row.trim().split(/\s+/).map(Number);
        if (p && pp) kids.set(pp, [...(kids.get(pp) || []), p]);
      }
      for (let i = 0; i < all.length; i++) all.push(...(kids.get(all[i]) || []));
    } catch { /* no ps: the group alone */ }
    for (const p of all) { try { process.kill(-p, 'SIGKILL'); } catch { try { process.kill(p, 'SIGKILL'); } catch { /* already gone */ } } }
  }
  const logs = state.logs;
  function read(result, label) {
    const output = (result.stdout || '') + (result.stderr || '');
    logs.push(`===== ${label} =====\n${hide(output)}`);
    // 2026-12-12 (owner, PR 110: the npm spawn bug on Windows): a command that could not start (ENOENT, EACCES, EINVAL,
    // any spawn error) ran no test, so it is a setup stop, not a test result: before any test ran it leaves no proof entry
    // (NO_TEST_SETUP_LINE; proofStarts puts an older entry back). It once left a not-ok entry that kept the
    // task not ready, and only a passing proof of a command that could never start would have cleared it.
    if (result.error) { couldNotStart('the test command', result.error); }
    const got = { output, code: result.status, why: result.status !== 0 ? failureReasons(output) : [] };
    // A passing run, or one whose output shows a test that ran, means a test ran in this proof (setupStop reads it).
    if (got.code === 0 || !noTestRan(got)) testsSeen = true;
    return got;
  }
  let testsSeen = false;
  function couldNotStart(what, error) {
    say(`RED-PROOF: ${what} could not run — ${error.message}`);
    say(`RED-PROOF: SETUP ✗ — ${what} could not start (${error.code || 'spawn error'}): a setup failure, not a test result. Check the command and PATH, then run again; files restored.`);
    if (!testsSeen) say(NO_TEST_SETUP_LINE);
    // Exit 2, as every stop where nothing ran (no caller reads it as a test result); proofStarts reads the line above.
    finish(2);
  }
  // The log opens with its tree line and this run's own lines (review-brief.mjs --proof-log reads them),
  // then each run's output; the exit handler writes it, on this exit and on every other.
  function finish(code) { process.exit(code); }
  function setupStop(r, { oldCode = false, buildError = false } = {}) {
    // A whole test file that failed to load, whatever its error, is a setup failure too (review round 2, T5).
    const setup = r.why.filter((w) => w.kind === 'setup' || fileLoadFailure(w));
    if (setup.length || buildError || (!r.why.length && r.code !== 0 && SETUP_OUTPUT.test(r.output))) {
      showWhy(r);
      // The old code without names the new tests use: say which, and the way out.
      const missing = oldCode ? [...new Set([...r.output.matchAll(/error CS\d+:.*?(?:definition for|The name|namespace name) '(\w+)'/g)].map(m => m[1]))] : [];
      if (missing.length) say(`RED-PROOF: the old code lacks names the tests use: ${missing.slice(0, 6).join(', ')}. The fix file that declares them also changes lines, so it cannot stay at the fix: prove that file with --breaks alone, or move the new names into a file that only adds lines.`);
      say(`RED-PROOF: SETUP ✗ — ${setup.length || 'the run'} failed for a setup reason (element not found, type or build error, timeout), not because of the code. Fix the test or the machine, then run again; files restored.`);
      // No run read so far showed a test that ran (2026-11-30, light path A task 2): the stop leaves no proof entry.
      if (!testsSeen && noTestRan(r)) say(NO_TEST_SETUP_LINE);
      finish(3);
    }
  }
  function showWhy(r) { for (const w of r.why.slice(0, 12)) say(`  ${w.kind === 'assert' ? '✓ assert' : w.kind === 'setup' ? '✗ setup ' : w.kind === 'env' ? '✗ env   ' : w.kind === 'missing' ? '? missing' : w.kind === 'unrun' ? '- not run' : '? other '}  ${w.name}${w.why ? ' — ' + w.why : ''}`); }

  // The DisplayName ↔ method pairs of the C# files that hold a mustFail part (see survivors).
  function namePairs() {
    const parts = [...new Set(breaks.filter(b => !b.single).flatMap(b => b.mustFail.map(String)))];
    if (!parts.length) return [];
    let files = [];
    try {
      files = execFileSync('git', ['grep', '-l', '--untracked', '-F', ...parts.flatMap(p => ['-e', p]), '--', '*.cs'],
        { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/).filter(Boolean);
    } catch { return []; } // no file holds one
    return files.flatMap(f => { try { return displayNames(fs.readFileSync(path.join(repo, f), 'utf8')); } catch { return []; } });
  }

  // --warm (2026-11-10: a task's first proof found its copies cold; each run built the whole solution, 5 to
  // 13 minutes): at the task's start, bring the kept copies to the tree and build each once, so the proof
  // later rebuilds only the projects whose files changed. Run it alone, in the background, beside the
  // test machine's ready check, with the same --parallel as the proof.
  if (warm) {
    const started = Date.now();
    const tree = treeUnderTest();
    const cwdRel = path.relative(repo, cwdHere);
    const check = compileCheckCommand(command);
    const dotnet = isDotnetCommand(command);
    const slots = Array.from({ length: parallel }, () => takeSlot(dotnet));
    say(`RED-PROOF: warming ${slots.length} kept cop${slots.length === 1 ? 'y' : 'ies'}${check ? ', each built once' : ''}`);
    const lines = await Promise.all(slots.map(async (copy, k) => {
      const t0 = Date.now();
      const secs = () => `${Math.round((Date.now() - t0) / 1000)} s`;
      try { syncCopy(copy, tree.head, tree.dirty, tree.commonDir); }
      catch (e) { return `  copy ${k}: could not prepare — ${e.message}`; }
      if (!check) return `  copy ${k}: ready (${secs()})`;
      const r = await runProcess(check, path.join(copy, cwdRel), copyRunEnv(command, runEnv));
      logs.push(`===== warm copy ${k} =====\n${hide((r.stdout || '') + (r.stderr || ''))}`);
      if (r.timedOut || r.error) { try { dropCopy(copy); } catch { /* the next sync clones it again */ } }
      // Only a build that ended with exit 0 marks the copy built (2026-11-19: a failed build marked it too).
      else if (r.status === 0) markBuilt(copy);
      return `  copy ${k}: ${r.timedOut ? 'stopped at the time limit' : r.error ? 'could not build' : r.status === 0 ? 'built' : `build failed (exit ${r.status}); the proof will show why`} (${secs()})`;
    }));
    lines.forEach(l => say(l));
    say(`RED-PROOF: WARM ✓ — ${slots.length} cop${slots.length === 1 ? 'y' : 'ies'} ready in ${Math.round((Date.now() - started) / 1000)} s; the proof rebuilds only what changes.`);
    finish(0);
  }

  // What a break's result is judged against, read once before any run (2026-11-19: it was read after all runs, and
  // a break is now judged when its own run ends). A mustFail part may name a test's method or its DisplayName, and
  // is matched against the tests the changed test files declare (survivors).
  const pairs = namePairs();
  const titleFiles = (Array.isArray(plan?.testFiles) ? plan.testFiles : testFiles) || [];
  // 2026-12-15 (owner, 1.5.0 item 21): a Python test file's tests too (pythonTests), so a break's mustFail part names each of them.
  const declared = titleFiles.flatMap(f => { try { return PY_FILE.test(f) ? pythonTests(textAt(f), f) : declaredTests(textAt(f), f); } catch { return []; } });
  // The tests each caught break made fail (2026-11-17, see caughtTests): here they go into the proof record. On the
  // test machine each caught break says the failing tests as its runner named them (caughtLine; an env value in a
  // name is hidden first), and the machine that asked matches them to its own test files.
  const spans = plan ? [] : titleFiles.flatMap(f => { try { return testSpans(textAt(f), f); } catch { return []; } });
  // The test spans of every covered file, also on the test machine, for the narrowed run (selectCommand, 2026-11-19).
  const selectable = (() => { const all = titleFiles.flatMap(f => { try { return testSpans(textAt(f), f); } catch { return []; } }); return all.length ? all : declared; })();
  // The classes of every C# test file read, also one with no test of its own (a derived class), for the base map.
  const fileClasses = titleFiles.filter(f => /\.cs$/i.test(f)).flatMap(f => { try { return csClassList(textAt(f), f); } catch { return []; } });

  // The proof's runs start here (2026-11-17, see proofStarts): from now on an older success of this proof stands
  // only when this run ends PROVED. The code id is taken now, before a run swaps a file in the working folder.
  if (keepsFacts) { proof.code = codeFingerprint(repo); fullTree = wholeTree(treeId(repo)); }
  proofStarts();
  // One result per break, saved when its own run ends (2026-11-19: every result was read after all runs, so a stop,
  // a lost link or one run past the limit lost the finished breaks too). `saveTree` is the code the runs test, taken
  // before any file is swapped; a --changed-since run saves its results too, and still writes no success entry.
  // The state is the one the report gives the break at the end: caught, not-caught, invalid or timeout. A machine
  // or database failure saves nothing, and takes back what this run saved (see the ENVIRONMENT stop).
  const runId = `${Date.now().toString(36)}-${process.pid}`;
  let saveTree = '';
  if (keepsRecord || keepsFacts) { try { saveTree = proof.code || codeFingerprint(repo); } catch { saveTree = ''; } }
  refuseRepeatInvalid(saveTree);
  const savedState = new Map(), sentNow = new Set();
  function breakState(b, res) {
    if (res.noop) return { state: 'invalid', why: [] };
    if (res.timedOut) return { state: 'timeout', why: [] };
    const output = (res.stdout || '') + (res.stderr || '');
    const r = { output, code: res.status, why: res.status !== 0 ? failureReasons(output) : [] };
    if (r.code !== 0 && environmentFailure(r)) return { state: 'machine', why: r.why };
    if (r.code !== 0 && breakInvalid(r)) return { state: 'invalid', why: r.why };
    return { state: r.code !== 0 && !survivors(b.mustFail, r.why, pairs, declared, fileClasses).length ? 'caught' : 'not-caught', why: r.why };
  }
  function saveBreak(i, state, why = [], ms = null, loads = null) {
    if (plan || !keepsRecord || !saveTree) return;
    const b = breaks[i];
    try {
      const by = state === 'caught' ? caughtTests(b.mustFail, why, pairs, spans, fileClasses) : [];
      writeBreakResult(repo, proof.key, b, { state, tree: saveTree, run: runId, ms, caught: by, loads: loadsOf(loads, by.map((t) => t.file)) });
      savedState.set(i, state);
    } catch { /* not saved: the report at the end still reads this run */ }
  }
  // Called when one break's run ends. On the test machine nothing is stored: a caught break's line goes out at once.
  // Gives the tail for the run's own line when the break was judged caught and saved (2026-11-20, U2): a proof that is
  // stopped later has still left this break's tail in its output, so a later run can resume it.
  function judgeNow(job, res, ms = null) {
    const i = breaks.indexOf(job.b);
    if (job.kind !== 'break' || i < 0 || job.b.single || !res || res.error) return '';
    let judged;
    try { judged = breakState(job.b, res); } catch { return ''; }
    if (judged.state === 'machine') return '';
    if (plan) {
      // 2026-12-12 (Codex review PR 109 F21): a timed-out or cancelled test is not sent as a test that caught the break.
      if (judged.state === 'caught' && !partial) { process.stdout.write(caughtLine(i, judged.why.filter(w => w.kind !== 'env' && !w.unfinished).map(w => ({ name: w.name, runner: w.runner })), res.loads) + '\n'); sentNow.add(i); }
      return '';
    }
    saveBreak(i, judged.state, judged.why, ms, res.loads);
    return judged.state === 'caught' && !partial && savedState.get(i) === 'caught' ? tailOf(job.b) : '';
  }
  // The tail of a caught line: this break's id and the tree it ran on (only where the result is saved: not on the test machine).
  const tailOf = (b) => (!plan && keepsRecord && saveTree && !b.single ? caughtTail(breakId(b), saveTree) : '');
  // The passing run passed on this tree: a break's own result counts as proof only beside this fact (proof-record.mjs).
  function greenNow(res) {
    // On the test machine the passing run says so at once (greenLine); the machine that asked saves the fact.
    if (plan) { if (!runFailed(res) && !ranNoTest(res)) process.stdout.write(greenLine() + '\n'); return; }
    if (!(keepsRecord || keepsFacts) || !saveTree || runFailed(res) || ranNoTest(res)) return;
    // Round 3 (Codex fred red-proof:3572): the new tests this green did not pass (skipped, hidden or not named) lose the red
    // an earlier run of this tree saved for them.
    const notGreen = (newTests || []).filter((t) => skippedOnFix(t, (res.stdout || '') + '\n' + (res.stderr || '')));
    try { writeRunFacts(repo, proof.key, { tree: saveTree, run: runId, green: true, full: fullTree, notGreen }); } catch { /* not saved */ }
  }
  // The runs: the old code, each break, then green on the fixed tree (the order the report reads them in).
  // Green RUNS first (2026-11-11, LRK-842: an older test still expected the old behavior, and the proof
  // said so only after its four red runs, 7 minutes in). It takes about a minute in the copy the compile
  // check warmed; when the fixed tree fails, the red runs are skipped and the proof ends at once.
  const jobs = [];
  if (hasOld) jobs.push({ kind: 'old', label: 'old code', changes: oldPlan
    ? oldPlan.map(o => ({ file: o.file, content: () => (o.content64 == null ? null : Buffer.from(o.content64, 'base64')) }))
    : oldRun.map(file => ({ file, content: () => { try { return git('show', `${oldRef}:${file}`); } catch { return null; } } })) });
  // A break that would change nothing in the file the run sees (its text not there once, or the same text)
  // is not run: its result says so (`noop`), and it reads BREAK INVALID (2026-11-12, S6).
  const breakContent = (b) => (target) => {
    const next = applyBreak(fs.readFileSync(target, 'utf8'), b.find, b.put);
    if (next !== null) return next;
    const e = new Error(`its find text is not there once, or its put text is the same, in ${b.file} as this run sees it`);
    e.noop = true;
    throw e;
  };
  // Resume (2026-11-19): a break this tree already caught (saved when its run ended, see saveBreak) is not run again.
  // Only a local run that keeps the record, and not --fresh, and never a --changed-since run. The passing run and
  // the old-code run always run. Any doubt (no tree id, a changed test file, a changed break) runs the break.
  const resumedBy = new Map(), carried = new Set();   // carried: kept from an earlier tree (carriedOver)
  if (!plan && keepsRecord && !partial && saveTree && !opts.includes('--fresh') && !breaks.some(b => b.single)) {
    // 2026-11-20 (V1): the record alone is not enough. A break is skipped only when an earlier tool result of this
    // session's log shows it caught on this same tree (sessionCaught); no log, or no line, runs the break again.
    let refused = 0, sess = { why: '' };
    try {
      const rec = readRecord(repo);
      const states = breakStates(repo, proof.key, breaks, saveTree, rec);
      const held = states.map((s, i) => i).filter(i => states[i].state === 'proved' && states[i].counts);
      if (held.length || earlierCaught(repo, proof.key, breaks, saveTree, rec).some(Boolean)) {
        sess = await sessionCaught(repo);
        for (const i of held) { if (sess.keys.has(states[i].id + ' ' + saveTree)) resumedBy.set(i, rec.perBreak[proof.key][states[i].id]); else refused++; }
        for (const [i, r] of carriedOver(rec, sess, saveTree)) { carried.add(i); resumedBy.set(i, r); }
      }
    } catch { resumedBy.clear(); carried.clear(); }
    if (resumedBy.size) say(`RESUMED ${resumedBy.size} of ${breaks.length} breaks from saved results${carried.size ? '' : ' of this tree'}${carriedNote(carried.size)}; running the other ${breaks.length - resumedBy.size}${resumeNote(refused, refusedWhy(sess))}`);
    else if (refused) say(`Resume refused for ${refused} of ${breaks.length} breaks: saved for this tree, but ${refusedWhy(sess)}; running all ${breaks.length}`);
  }
  // A new run for this tree starts: the saved pass of the tree is withdrawn first (after the resume reading above).
  // It is written again only when this run's passing run succeeds (greenNow), so a failed run leaves no pass.
  if (!plan && green && (keepsRecord || keepsFacts) && saveTree) { try { withdrawRunFacts(repo, proof.key, saveTree); } catch (e) { if (e && e.code === 'RECORD_BUSY') refuse('RED-PROOF: the saved pass of this tree cannot be withdrawn: the proof record is busy. Run the command again.'); } }
  breaks.forEach((b, i) => jobs.push({ kind: 'break', b, label: b.single ? 'break' : 'break ' + b.name, changes: [{ file: b.file, content: breakContent(b) }], ...(resumedBy.has(i) ? { resumed: resumedBy.get(i) } : {}) }));
  if (green) jobs.push({ kind: 'green', label: 'green', changes: [] });
  const greenAt = green ? jobs.length - 1 : -1;
  function ensureSyncedCommit() {
    if (plan?.commit && gitText(['rev-parse', 'HEAD']) !== plan.commit) {
      say(`RED-PROOF: this folder is no longer at the synced commit ${plan.commit.slice(0, 12)} (another sync moved it); run the proof again.`);
      finish(2);
    }
  }
  // 2026-11-20: ask the caller about its database check. Only the proof worker uses this input pipe.
  function askDb(when) {
    return new Promise(resolve => {
      const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
      input.once('line', line => { resolve(line); input.close(); });
      input.once('close', () => resolve(''));
      process.stdout.write(`RED-PROOF-DB-${when}: ready?\n`);
    });
  }
  async function waitForDb() {
    say('RED-PROOF: waiting for the database before judging the proof.');
    return (await askDb('WAIT')) === 'ready';
  }
  // 2026-11-20: green runs while the database still starts, and counts when no test was left out for it.
  // Round 2 (owner: "never read 0 skipped from printed output"): that is read from dotnet test's own TRX report (vstest's
  // trx logger, LogFilePrefix into a fresh --results-directory: one file per project), never from its printed lines. The
  // run counts only when it passed, at least one report is there, and every report's Counters say executed = passed =
  // total (a skipped test is counted in total, never in executed). Anything else (no report, a command that already names
  // a logger or a results folder, a run that failed) waits for the database and runs green again.
  async function runGreen(cwd, env, control) {
    const readiness = plan?.watchDb ? await askDb('START') : 'ready';
    if (readiness !== 'ready' && readiness !== 'pending') throw new Error('no database status from the machine that started the proof');
    if (readiness === 'ready') return runProcess(command, cwd, env, control);
    const trx = withTrx(command);
    const result = await runProcess(trx ? trx.argv : command, cwd, env, control);
    const clean = trx && !runFailed(result) && !ranNoTest(result) && trxAllPassed(trx.dir);
    if (trx) { try { fs.rmSync(trx.dir, { recursive: true, force: true }); } catch { /* the test machine's temp folder */ } }
    if (clean) return result;
    logs.push(`===== green before database was ready =====\n${hide((result.stdout || '') + (result.stderr || ''))}`);
    if (!(await waitForDb())) return { ...result, dbBlocked: true };
    if (cwd === cwdHere) ensureSyncedCommit();
    say('RED-PROOF: the database is ready; running green again.');
    return runProcess(command, cwd, env, control);
  }
  let results;
  // Round 3 (Codex fred red-proof:3106): one --break runs in the working folder only when no --parallel above 1 asks for
  // copies; asked for, it runs in a kept copy as every other proof does.
  if (inCopies && (!breaks.some(b => b.single) || Boolean(opt('--parallel')))) results = await runParallel(jobs);
  else {
    // The working folder must be the commit the sync made (2026-11-12, S3): another sync may have moved it.
    ensureSyncedCommit();
    await compileCheck(cwdHere);
    if (!green && plan?.watchDb) {
      if (!(await waitForDb())) finish(6);
      ensureSyncedCommit();
    }
    results = new Array(jobs.length);
    if (green) {
      const result = await runGreen(cwdHere);
      if (result.dbBlocked) finish(6);
      results[greenAt] = result;
      greenNow(result);
    }
    if (!green || !(runFailed(results[greenAt]) || ranNoTest(results[greenAt]))) {
      for (let i = 0; i < jobs.length; i++) {
        if (i === greenAt) continue;
        if (jobs[i].resumed) { results[i] = { status: 0, stdout: '', stderr: '', resumed: true }; continue; }
        const t0 = Date.now();
        const result = await swapRun(jobs[i].changes, jobs[i]);
        results[i] = result;
        const tail = judgeNow(jobs[i], result, Date.now() - t0);
        if (tail) say(`  ran ${jobs[i].label}: caught${tail}`);
      }
    }
  }
  if (results[greenAt]?.dbBlocked) finish(6);

  // A `dotnet test` command builds the fixed tree once before any run (2026-11-09: a missing `using`
  // failed all 6 copies after full builds). A build error stops here: SETUP, with the compiler lines.
  async function compileCheck(cwd, env = runEnv) {
    const check = compileCheckCommand(command);
    if (!check) return;
    const started = Date.now();
    say('RED-PROOF: compile check — the fixed tree builds once (--list-tests) before any run');
    const r = await runProcess(check, cwd, env);
    const output = (r.stdout || '') + (r.stderr || '');
    logs.push(`===== compile check =====\n${hide(output)}`);
    if (r.timedOut) { say(`RED-PROOF: TIMEOUT ✗ — the compile check ran past ${timeoutMin} min; it and every process it started were stopped. No run started.`); finish(5); }
    // 2026-12-12 (owner, PR 110): a compile check that could not start is a setup stop before any test ran (couldNotStart).
    if (r.error) couldNotStart('the compile check', r.error);
    if (r.status !== 0) {
      const lines = output.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const errors = [...new Set(lines.filter(l => /\berror [A-Z]+\d+\s*:/.test(l)))];
      for (const l of (errors.length ? errors : lines.slice(-8)).slice(0, 12)) say('  ' + l.slice(0, 400));
      say(`RED-PROOF: SETUP ✗ — the fixed tree does not compile (exit ${r.status}); no run started. Fix the build, then run again.`);
      finish(3);
    }
    say(`RED-PROOF: compile check ✓ in ${Math.round((Date.now() - started) / 1000)} s`);
  }

  // Each run in its own kept copy, `parallel` at a time; the working folder is never touched.
  // The tree under test: HEAD, the folder's uncommitted files, and the repository's object store. On the
  // test machine (a plan with a commit), that commit alone: the folder's HEAD may have moved since the sync.
  function treeUnderTest() {
    const listed = (args) => { try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean); } catch { return []; } };
    if (plan?.commit) return { dirty: [], head: plan.commit, commonDir: path.resolve(repo, gitText(['rev-parse', '--git-common-dir'])) };
    return {
      dirty: [...new Set([...listed(['diff', '--name-only', '-z', 'HEAD']), ...listed(['ls-files', '--others', '--exclude-standard', '-z'])])],
      head: gitText(['rev-parse', 'HEAD']),
      commonDir: path.resolve(repo, gitText(['rev-parse', '--git-common-dir'])),
    };
  }

  async function runParallel(list) {
    const { dirty, head, commonDir } = treeUnderTest();
    const modules = moduleFolders(repo);
    const cwdRel = path.relative(repo, cwdHere);
    const width = Math.min(parallel, list.length);
    const dotnet = isDotnetCommand(command);
    const env = copyRunEnv(command, runEnv);
    let slots = Array.from({ length: width }, () => takeSlot(dotnet));
    runRoots.push(...slots);
    if (compileCheckCommand(command)) {
      try { syncCopy(slots[0], head, dirty, commonDir); }
      catch (e) { say('RED-PROOF: could not prepare a copy for the compile check — ' + e.message); finish(2); }
      await compileCheck(path.join(slots[0], cwdRel), env);
      markBuilt(slots[0]);
    }
    // Build once (2026-11-13): a dotnet build in a folder that never built compiles the whole solution, and
    // build output copied in from another folder does not help (checked: MSBuild hashes the full reference
    // paths, so every project recompiled). So dotnet runs go only to copies that built before (the first,
    // which the compile check just built, and copies an earlier proof or --warm built), one run after another
    // in each; there a change recompiles only its project and those that depend on it. A copy that never
    // built is handed back unused.
    // 2026-11-19: the proof builds the cold copies itself first (the --warm build, side by side; at most `parallel`
    // of them), so every built copy takes runs. A copy whose build fails sits out, with the reason.
    const sitOut = [], sitWhy = [];
    if (dotnet) {
      const cold = slots.slice(1).filter(c => !builtIn(c));
      const check = compileCheckCommand(command);
      if (cold.length && check) {
        say(`RED-PROOF: building ${cold.length} cold cop${cold.length === 1 ? 'y' : 'ies'} side by side before the runs`);
        const why = await Promise.all(cold.map(async (c, k) => {
          try {
            syncCopy(c, head, dirty, commonDir);
            const r = await runProcess(check, path.join(c, cwdRel), env);
            logs.push(`===== cold copy ${k} build =====\n${hide((r.stdout || '') + (r.stderr || ''))}`);
            if (r.timedOut || r.error) { try { dropCopy(c); } catch { /* the next sync clones it again */ } return r.timedOut ? 'the build ran past the time limit' : 'the build could not start'; }
            if (r.status !== 0) return `the build failed (exit ${r.status})`;
            markBuilt(c);
            return '';
          } catch (e) { return `could not prepare it (${e.message})`; }
        }));
        cold.forEach((c, k) => { if (why[k]) { sitOut.push(c); sitWhy.push(why[k]); } });
      } else sitOut.push(...cold);
    }
    for (const c of sitOut) releaseSlot(c);
    slots = slots.filter(c => !sitOut.includes(c));
    if (!green && plan?.watchDb && !(await waitForDb())) finish(6);
    const out = new Array(list.length);
    let next = 0;
    // Green first, in the first copy (the one the compile check warmed); the other runs start when it
    // passes, and none starts when it fails.
    const order = [...list.keys()].sort((a, b) => Number(list[b].kind === 'green') - Number(list[a].kind === 'green'));
    let releaseGreen = () => {}, stopped = false;
    const greenGate = list.some(j => j.kind === 'green') ? new Promise(r => { releaseGreen = r; }) : null;
    say(`RED-PROOF: ${list.length} run(s), ${slots.length} at a time, each in its own copy${greenGate ? '; green first' : ''}` +
      (sitOut.length ? `; ${sitOut.length} cop${sitOut.length === 1 ? 'y' : 'ies'} sit out (${sitWhy.length ? [...new Set(sitWhy)].join('; ') : 'never built here, and no build command to build it'})` : ''));
    // Progress (2026-11-19): at the start and after every few runs, from the measured time per run.
    const todo = list.filter(j => !j.resumed).length;
    let doneRuns = 0, doneMs = 0;
    const progress = () => {
      const left = todo - doneRuns;
      const min = doneRuns && slots.length ? Math.max(1, Math.round((doneMs / doneRuns) * left / slots.length / 60000)) : null;
      say(`  done ${doneRuns} of ${todo}${min === null ? '' : `, about ${left ? min : 0} min left`}`);
    };
    progress();
    // The stuck watch (2026-11-15, role-sync task: one break kept a lock held, so its run waited the full 15
    // minutes while its peers had each finished in about 4). Once two red runs have finished, a red run still
    // going at twice the slowest of them, and never under a fifth of the time limit, is stuck: it is stopped
    // like a run past the limit. The green run runs alone and has no peer: only the limit stops it.
    const active = new Map(), peerMs = [];
    const watch = setInterval(() => {
      if (peerMs.length < STUCK_PEERS) return;
      const stuckMs = Math.max(limitMs / 5, STUCK_FACTOR * Math.max(...peerMs));
      if (stuckMs >= limitMs) return;
      for (const [i, a] of active) if (a.control.stop && Date.now() - a.started > stuckMs) { a.control.stuckMs = stuckMs; active.delete(i); a.control.stop(); }
    }, 500);
    async function worker(copy) {
      while (next < list.length) {
        const i = order[next++];
        if (list[i].resumed) { out[i] = { status: 0, stdout: '', stderr: '', resumed: true }; continue; }
        if (greenGate && list[i].kind !== 'green') { await greenGate; if (stopped) return; }
        const started = Date.now();
        const control = {};
        if (list[i].kind !== 'green') active.set(i, { started, control });
        const links = [], saved = [];
        let unsure = false;
        try {
          syncCopy(copy, head, dirty, commonDir);
          for (const m of modules) { const to = path.join(copy, m); if (!fs.existsSync(to)) { fs.symlinkSync(path.join(repo, m), to, 'junction'); links.push(to); } }
          for (const c of list[i].changes) {
            const target = path.join(copy, c.file);
            const s = { target, before: fs.existsSync(target) ? fs.readFileSync(target) : null };
            saved.push(s); copySwaps.add(s);
            const text = c.content(target);
            if (text === null) { if (fs.existsSync(target)) fs.rmSync(target); }
            else { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, text); }
          }
          const cwd = path.join(copy, cwdRel);
          out[i] = list[i].kind === 'green' ? await runGreen(cwd, env, control) : await runForJob(list[i], cwd, env, control);
          if (control.stuckMs && out[i].timedOut) out[i].stuckMs = control.stuckMs;
          if (dotnet && buildFinished(out[i])) markBuilt(copy);
        } catch (e) {
          out[i] = e.noop ? { status: null, stdout: '', stderr: '', noop: true, why: e.message } : { status: null, stdout: '', stderr: '', error: e };
        } finally {
          // The copy goes back to the tree under test; its build output stays for the next run.
          for (const s of saved) { copySwaps.delete(s); if (!putCopyBack(s)) unsure = true; }
          for (const l of links) { try { fs.unlinkSync(l); } catch { /* a link that is gone needs nothing */ } }
          // A stopped or failed run can leave half-written build output: that copy starts over.
          if (unsure || out[i].timedOut || out[i].error) { try { dropCopy(copy); } catch { /* the next sync clones it again */ } }
          active.delete(i);
        }
        const ms = Date.now() - started;
        if (list[i].kind !== 'green' && !out[i].timedOut && !out[i].error && !out[i].noop) peerMs.push(ms);
        const ranLine = `  ran ${list[i].label}: ${out[i].stuckMs ? `stopped as stuck (twice the slowest finished run: ${Math.round(out[i].stuckMs / 1000)} s)` : out[i].timedOut ? 'stopped at the time limit' : out[i].error ? 'could not run' : out[i].noop ? 'not run, the break changes nothing there' : 'exit ' + out[i].status} (${Math.round(ms / 1000)} s)`;
        // Judged and saved now, when this run ends (2026-11-19), not after every run has ended.
        const caughtTailNow = judgeNow(list[i], out[i], ms);
        say(ranLine + caughtTailNow);
        doneRuns++; doneMs += ms;
        if (doneRuns % 3 === 0 || doneRuns === todo) progress();
        if (list[i].kind === 'green') {
          stopped = out[i].dbBlocked || runFailed(out[i]) || ranNoTest(out[i]);
          if (!out[i].dbBlocked) greenNow(out[i]);
          releaseGreen();
        }
      }
    }
    try { await Promise.all(slots.map(worker)); } finally { clearInterval(watch); }
    return out;
  }

  // A kept copy for this proof: the first slot no running proof holds (its lock names this process,
  // released when this process ends). A dotnet command takes a copy it built in first (2026-11-13: there its
  // next build compiles only what changed); any other command never takes one, so a page proof that runs
  // beside a server proof leaves the built copies to it.
  function takeSlot(dotnet = false) {
    fs.mkdirSync(slotsRoot, { recursive: true });
    if (!takeSlot.held) {
      takeSlot.held = [];
      process.on('exit', () => { for (const l of takeSlot.held) { try { fs.rmSync(l, { force: true }); } catch { /* gone */ } } });
    }
    const take = (k) => {
      const lock = path.join(slotsRoot, `${k}.lock`);
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
          takeSlot.held.push(lock);
          return path.join(slotsRoot, String(k));
        } catch (e) {
          if (e.code !== 'EEXIST' || lockOwner(lock)) return null; // in use: the next slot
          try { fs.rmSync(lock, { force: true }); } catch { return null; } // a stale lock: take it over
        }
      }
      return null;
    };
    if (dotnet) {
      const built = fs.readdirSync(slotsRoot).filter(n => /^\d+$/.test(n)).map(Number).sort((a, b) => a - b)
        .filter(k => builtIn(path.join(slotsRoot, String(k))));
      for (const k of built) { const copy = take(k); if (copy) return copy; }
    }
    for (let k = 0; ; k++) {
      if (!dotnet && builtIn(path.join(slotsRoot, String(k)))) continue;
      const copy = take(k);
      if (copy) return copy;
    }
  }
  // A copy this proof took but will not use goes back at once, so another proof can take it.
  function releaseSlot(copy) {
    const lock = copy + '.lock';
    takeSlot.held = takeSlot.held.filter(l => l !== lock);
    try { fs.rmSync(lock, { force: true }); } catch { /* gone */ }
  }
  // Brings a kept copy to the tree under test (HEAD plus the folder's uncommitted files). Only files
  // that differ are written, so an unchanged file keeps its time and MSBuild skips its project.
  // 2026-12-12 (PR 2 review, F1): each git step here blocks this thread; the lock files this run holds are touched before
  // each one and after the copy (test-machine-lock.mjs touchHeld), beside the heartbeat's worker thread, so a lost worker
  // never lets a waiter take this PC while the copy is brought up to date.
  function syncCopy(copy, head, dirty, commonDir) {
    try { return syncCopySteps(copy, head, dirty, commonDir); } finally { touchHeld(); }
  }
  function syncCopySteps(copy, head, dirty, commonDir) {
    const g = (args, input) => { touchHeld(); return execFileSync('git', args, { cwd: copy, encoding: 'utf8', windowsHide: true, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }); };
    const norm = (p) => { const r = path.resolve(p).replace(/\\/g, '/'); return process.platform === 'win32' ? r.toLowerCase() : r; };
    let fresh = false;
    let alternates = [];
    try { alternates = fs.readFileSync(path.join(copy, '.git', 'objects', 'info', 'alternates'), 'utf8').split(/\r?\n/).filter(Boolean).map(norm); } catch { /* not a copy yet */ }
    if (!alternates.includes(norm(path.join(commonDir, 'objects')))) {
      // A clone that reads this repository's objects: not a worktree, so `git worktree list` stays clean.
      dropCopy(copy);
      touchHeld();
      execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', commonDir, copy], { stdio: 'ignore', windowsHide: true });
      for (const key of ['core.autocrlf', 'core.eol', 'core.longpaths']) { const value = gitText(['config', '--get', key]); if (value) g(['config', key, value]); }
      fresh = true;
    }
    try { g(['update-index', '-q', '--refresh']); } catch { /* exit 1 names files that differ: handled below */ }
    let current = '';
    try { current = g(['rev-parse', '-q', '--verify', 'HEAD']).trim(); } catch { /* no commit checked out */ }
    if (fresh || current !== head) g(['checkout', '-q', '--force', '--detach', head]);
    const want = new Set(dirty);
    const back = g(['diff', '--name-only', '-z', 'HEAD']).split('\0').filter(f => f && !want.has(f));
    if (back.length) g(['checkout', '-q', 'HEAD', '--pathspec-from-file=-', '--pathspec-file-nul'], back.join('\0'));
    for (const f of g(['ls-files', '--others', '--exclude-standard', '-z']).split('\0')) if (f && !want.has(f)) fs.rmSync(path.join(copy, f), { recursive: true, force: true });
    for (const f of dirty) {
      const from = path.join(repo, f), to = path.join(copy, f);
      if (!fs.existsSync(from)) { fs.rmSync(to, { force: true }); continue; }
      const buf = fs.readFileSync(from);
      let same = false;
      try { same = fs.readFileSync(to).equals(buf); } catch { /* not there yet */ }
      if (!same) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, buf); }
    }
  }

  // Every run's output, read once, in the order the report reads them (a run not started reads null).
  const reads = jobs.map((j, i) => (results[i] && !results[i].noop && !results[i].resumed ? read(results[i], j.label) : null));
  // The environment first (2026-11-12, S2): a run that failed on the database or the test host proves
  // nothing, red or caught; the whole proof stops so it is run again on a working machine.
  for (let i = 0; i < jobs.length; i++) {
    const r = reads[i];
    const env = r && !results[i].timedOut && r.code !== 0 ? environmentFailure(r) : null;
    if (!env) continue;
    if (env.named) showWhy(r); else say(`  ✗ env     ${jobs[i].label}: ${env.line}`);
    say('RED-PROOF: ENVIRONMENT ✗ — the test machine failed (database or host), not the tests; fix it and run the same proof again.');
    // What this run saved says nothing about the code: it is taken back (2026-11-19).
    if (!plan && keepsRecord) { try { takeBackRun(repo, runId); } catch { /* an entry's tree still voids it after any edit */ } }
    finish(6);
  }
  // Green ran first and failed: the fixed tree fails its own tests, so no red run started.
  if (green && runFailed(results[greenAt])) {
    const g = results[greenAt];
    if (g.timedOut) { say(`RED-PROOF: TIMEOUT ✗ — green ran past ${timeoutMin} min; it and every process it started were stopped; no red run started; files restored.`); finish(5); }
    const r = reads[greenAt];
    setupStop(r); showWhy(r);
    say('  GREEN ✗ the tests fail on the fixed tree');
    say('RED-PROOF: NOT PROVED ✗ — the fixed tree fails its own tests, so the red runs were skipped. An older test may still expect the old behavior: fix the tests or the code, then run again; files restored.');
    finish(1);
  }
  // Green ran first, passed and ran no test (2026-11-19): it shows nothing, so it is never green and no red run started.
  if (green && ranNoTest(results[greenAt])) {
    const none = NO_TESTS.exec(reads[greenAt].output);
    say(`  GREEN ✗ no test ran on the fixed tree (exit 0: "${none[0]}")`);
    say('RED-PROOF: NOT PROVED ✗ — the green run ran no test, so it shows nothing and the red runs were skipped. Check the test command and its filter, then run again; files restored.');
    finish(1);
  }
  // Green passed (when it ran): every test of the command passed on the fixed tree. A test that then fails on
  // the old code, or under a break, because a Testing Library query found no element is caught: the query is
  // proven, the element is what the old code lacks. Read as 'missing'; without a green run it stays SETUP.
  const greenPassed = green && !runFailed(results[greenAt]);
  const foundByGreen = (r) => {
    if (!greenPassed) return 0;
    let n = 0;
    // Round 3 (Codex fred red-proof:1270): never a pytest ERROR (a fixture or a setup step failed, not the test's query).
    for (const w of r.why) if (w.kind === 'setup' && w.runner !== 'pytest' && ELEMENT_ERR.test(w.why)) { w.kind = 'missing'; n++; }
    return n;
  };
  const missingNote = (n) => (n ? `${n} by another error (an element green found on the fixed tree is missing)` : '');
  let ok = true, oldRedByBuild = false, oldMissing = [];
  // 0. A run past the time limit proves nothing: named first, the others still read.
  const late = jobs.filter((j, i) => results[i]?.timedOut);
  const stuck = jobs.filter((j, i) => results[i]?.stuckMs);
  for (const j of late) {
    const s = results[jobs.indexOf(j)].stuckMs;
    say(s ? `RED-PROOF: TIMEOUT ✗ — ${j.label} was stuck: still running after ${Math.round(s / 1000)} s, twice the slowest finished run; it and every process it started were stopped; files restored.`
      : `RED-PROOF: TIMEOUT ✗ — ${j.label} ran past ${timeoutMin} min; it and every process it started were stopped; files restored.`);
  }
  // 1. The old code: red only when a named test fails by an assertion (2026-11-12, S2/S7: a crash, a run
  // with no test, or a runner whose failures are not read used to print RED ✓).
  if (hasOld) {
    const r = reads[0];
    const errors = !results[0].timedOut && r.code !== 0 ? compilerErrors(r.output) : [];
    const missingNames = errors.length
      ? missingTestNames(errors, oldMissingNames, new Map([...oldTestCode].map(([f, code]) => [f, codeNames(code)])), textAt) : [];
    // 2026-11-20: another project's missing name can appear inside a named test's assertion output.
    if (missingNames.length && r.why.some(w => w.kind === 'setup')) {
      const buildLines = new Set(errors);
      r.why = failureReasons(r.output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).filter(l => !buildLines.has(l)).join('\n'));
    }
    // A test file that could not load because it imports a file the change added: each of its tests that uses a name it
    // imports from that file is red on the old code (bench 10, problem 2); the others never ran there (kind 'unrun').
    // reads[0].why carries the red ones on to the one-run list, the saved facts and the test machine's line.
    if (!results[0].timedOut && r.code !== 0) r.why = absentImports(r.why, addedFiles, oldTestFiles || [], textAt);
    const failedOld = r.why.filter((w) => w.kind !== 'unrun').length;
    const buildRed = greenPassed && missingNames.length && !r.why.length
      && !/^\s*(?:Failed!|Test Run Failed|Tests\s+\d+ failed)/m.test(r.output);
    if (results[0].timedOut) ok = false;
    else if (buildRed) {
      oldRedByBuild = true;
      oldMissing = missingNames;
      verdict(`RED-PROOF: RED ✓ — red by build: the old code has no ${missingNames.join(', ')}; files restored.`);
    }
    else if (r.code !== 0) {
      const missing = foundByGreen(r);
      const asserts = r.why.filter((w) => w.kind === 'assert').length;
      setupStop(r, { oldCode: true, buildError: errors.length > 0 && !missingNames.length }); showWhy(r);
      // A NAMED test that fails by a product error (an exception the old code throws) is the bug too. It
      // counts, and the line says so, so a reader checks the reason printed above is the bug and not a
      // broken test. Setup and environment failures never reach this line.
      // 2026-12-16 (Codex review PR 113, family 7: F1, F2, F3): only a sure red counts (sureRedNames: every failure line of
      // the test gives an assertion reason, or is an element green found); a failure by another error, by setup or with no
      // reason is named and not counted. "A product error counts" (2026-11-12) let a FileNotFoundError read RED ✓.
      const sure = sureRedNames(r.why);
      const notCounted = failedOld - sure.length;
      const none = NO_TESTS.exec(r.output);
      const extra = missingNote(missing);
      if (sure.length) verdict(`RED-PROOF: RED ✓ — the tests fail on ${oldLabel} for ${(oldPlan ? oldNames : oldRun).join(', ')} (exit ${r.code}; ${asserts} of ${failedOld} failing test(s) by an assertion${extra ? `, ${extra}: check above that it is the bug` : ''}${notCounted > 0 ? `; ${notCounted} not counted: another error, a setup failure, no assertion reason, a parametrised case, a name printed twice or a test whose file did not load is not a sure red` : ''}${failedOld < r.why.length ? `; ${r.why.length - failedOld} never ran there, as their file imports a file the change added` : ''}); files restored.`);
      else if (r.why.length && !failedOld) say(`RED-PROOF: NOT RED ✗ — no test ran on ${oldLabel} (exit ${r.code}): their file imports a file the change added, and none of its tests uses a name it imports from that file; files restored.`);
      else if (none) say(`RED-PROOF: NOT RED ✗ — no test ran on ${oldLabel} (exit ${r.code}: "${none[0]}"); check the test command and its file filter; files restored.`);
      else if (!r.why.length) say(`RED-PROOF: NOT RED ✗ — the run fails on ${oldLabel} (exit ${r.code}), but no failing test was named (failure reasons not read from this runner); a crash or a run with no test proves nothing. Run the tests with a runner that names its failures (vitest, dotnet test, node --test with its TAP or spec report, pytest); files restored.`);
      else say(`RED-PROOF: NOT RED ✗ — ${failedOld} test(s) fail on ${oldLabel} (exit ${r.code}), but none is a sure red (${[...new Set(r.why.filter(w => w.kind !== 'unrun').map(w => (w.why ? w.kind : `${w.kind}, no reason`)))].join('; ')}): a test counts only when every failure line its runner printed for it gives an assertion reason, and another error or a crash proves nothing. Make the test assert the behavior; files restored.`);
      if (!sure.length) ok = false;
    } else {
      say(`RED-PROOF: NOT RED ✗ — the tests pass on ${oldLabel}, so they do not prove the fix; files restored.`); ok = false;
      const kept = plan ? (Array.isArray(plan.kept) ? plan.kept : []) : keptAtFix.map(k => k.file);
      if (kept.length) say(`RED-PROOF: ${kept.join(', ')} stayed at the fix (see above). If the fix itself is in there, prove it with --breaks alone.`);
    }
  }
  // The old code was red: the failing names go to the machine that asked, which knows the new tests (oldRedLine).
  if (plan && hasOld && !partial && reads[0] && reads[0].code !== 0 && !results[0].timedOut) {
    // Review of light path A (2026-12-01, task 2 hole 4): red by build, the new tests that use a name the old code lacks are the red ones.
    process.stdout.write(oldRedLine(oldRedByBuild ? buildRedTests().map(buildRedName) : relativeNames(sureRedNames(reads[0].why), runRoots)) + '\n');
  }
  // 2. Each break of the rule under test, judged against the titles read before the runs (pairs, declared, spans).
  // A result saved when its run ended must be the one this report gives: a saved 'caught' that the report does
  // not confirm is written again as not caught (settle), so a saved result never says more than the report.
  const settle = (i, state) => { if (savedState.has(i) && savedState.get(i) !== state) saveBreak(i, state); };
  const caught = [], caughtIdx = new Set();
  for (let i = 0; i < breaks.length; i++) {
    const b = breaks[i];
    const res = results[(hasOld ? 1 : 0) + i];
    const r = reads[(hasOld ? 1 : 0) + i];
    const notRed = (why) => { if (b.single) say(`RED-PROOF: NOT RED ✗ — ${why}, so it proves nothing; files restored.`); ok = false; };
    if (res.resumed) {
      // Caught earlier on this exact tree: its saved tests go into the record entry as if it ran now.
      // A result of an earlier tree gets no tail: the tail says "caught on this tree", and only a run here may say it.
      say(carried.has(i) ? `  BREAK ✓ ${b.name}: caught on an earlier commit (tree ${String(resumedBy.get(i).tree).slice(0, 10)}), and the change since cannot affect it (saved result, not run again)`
        : `  BREAK ✓ ${b.name}: caught earlier on this exact tree (saved result, not run again)${tailOf(b)}`);
      caughtIdx.add(i);
      for (const [file, list] of Object.entries(jobs[(hasOld ? 1 : 0) + i].resumed.caught || {})) for (const t of list) caught.push({ file, ...t, by: String(b.name) });
      continue;
    }
    if (res.noop) {
      logs.push(`===== ${jobs[(hasOld ? 1 : 0) + i].label} =====\n(not run: ${res.why})`);
      say(`  BREAK INVALID ✗ ${b.name}: the break changes nothing (${res.why}); write a break that changes one rule`);
      notRed('the break changes nothing');
      settle(i, 'invalid');
      continue;
    }
    if (res.timedOut) { ok = false; settle(i, 'timeout'); continue; }
    // A break that does not compile or run fails every test: it isolates no rule (2026-11-12, S6).
    const invalid = r.code !== 0 ? breakInvalid(r) : null;
    if (invalid) {
      say(`  BREAK INVALID ✗ ${b.name}: the break does not compile/run; write a break that changes one rule`);
      say(`    ${invalid}`);
      notRed('the break does not compile or run');
      settle(i, 'invalid');
      continue;
    }
    if (b.single) {
      const none = r.code !== 0 && NO_TESTS.exec(r.output);
      if (none) { say(`RED-PROOF: NOT RED ✗ — no test ran with ${b.file} broken (exit ${r.code}: "${none[0]}"); check the test command; files restored.`); ok = false; }
      else if (r.code !== 0) {
        const missing = foundByGreen(r);
        setupStop(r); showWhy(r);
        // Round 3 (Codex fred red-proof:3520): a named test must fail by an assertion (sureRedNames), as on the old code:
        // a crash with no named failure (exit 1, nothing printed) proves nothing.
        if (sureRedNames(r.why).length) verdict(`RED-PROOF: RED ✓ — the test fails with ${b.file} broken (exit ${r.code}${missing ? `; ${missingNote(missing)}: check above that it is the bug` : ''}); files restored.`);
        else { say(`RED-PROOF: NOT RED ✗ — the run fails with ${b.file} broken (exit ${r.code}), but no named test fails by an assertion there; a crash, a setup failure or a run whose failures are not read proves nothing; files restored.`); ok = false; }
      }
      else { say(`RED-PROOF: NOT RED ✗ — the test passes with ${b.file} broken, so it does not check that code; files restored.`); ok = false; }
      continue;
    }
    const left = survivors(b.mustFail, r.why, pairs, declared, fileClasses);
    if (r.code !== 0 && !left.length) {
      say(`  BREAK ✓ ${b.name}: all ${b.mustFail.length} named test(s) fail${tailOf(b)}`);
      caughtIdx.add(i);
      if (!plan) caught.push(...caughtTests(b.mustFail, r.why, pairs, spans, fileClasses).map(t => ({ ...t, by: String(b.name) })));
      // The names go unhidden (2026-11-17, audit: a test named with an env value came back as *** and matched no
      // test) and straight to stdout, not through say(): the line is base64, read by the machine that asked and
      // never shown or logged here.
      else if (!partial && !sentNow.has(i)) process.stdout.write(caughtLine(i, r.why.filter(w => w.kind !== 'env' && !w.unfinished).map(w => ({ name: w.name, runner: w.runner }))) + '\n');
      settle(i, 'caught');
    }
    else {
      say(`  BREAK ✗ ${b.name}: still pass (or not seen failing): ${(left.length ? left : b.mustFail).join(' | ')}`);
      ok = false;
      settle(i, 'not-caught');
    }
  }
  // 2b. One row per new test (2026-11-19: a new test no break named and the old code did not fail slipped through):
  // 2026-11-20: a build failure ran no named test. Each new test in this proof needs its own caught break.
  const caughtBreaks = [...(plan?.resumedBreaks || []), ...[...caughtIdx].map(i => breaks[i]).filter(b => !b.single)];
  const reportedTests = judgedTests(oldRedByBuild ? buildTests : newTests);
  if (oldRedByBuild && !partial && !caughtBreaks.length && !oneRun && !plan?.oneRun && !redCheck) ok = false;
  let openTests = 0;   // a red check's new tests with no failing result of their own on the old code
  // The one-run proof (2026-11-30, light path A task 2): every new test must fail on the old code; one row per new test.
  let oneRunCaught = null;
  if (oneRun && !late.length) {
    // Review of light path A (2026-12-01, task 2 hole 4): red by build counts for each new test that uses a name the old
    // code lacks (its own lines name it); another new test of that build never ran on the old code, so it is not proven.
    const byBuild = oldRedByBuild ? buildRedTests() : [];
    const red = oldRedByBuild ? (newTests || []).filter(t => byBuild.includes(t))
      : (reads[0] && reads[0].code !== 0 && !results[0].timedOut) ? redOldMatches(newTests || [], sureRedNames(reads[0].why), { cwd: recordCwd, roots: runRoots }) : [];
    oneRunCaught = oneRunList(red, { byBuild: oldRedByBuild, greenOutput: green ? String(reads[reads.length - 1]?.output || '') : '' });
    if (!oneRunCaught) ok = false;
  } else if (reportedTests?.length && !partial && !late.length && !plan?.oneRun) {
    const oldRed = (hasOld && reads[0] && reads[0].code !== 0 && !results[0].timedOut) ? redOldMatches(reportedTests, sureRedNames(reads[0].why), { cwd: recordCwd, roots: runRoots }) : [];
    if (redCheck) openTests = redRows(reportedTests, oldRed, oldRedByBuild);
    else for (const t of reportedTests) {
      const title = String(t.titles[t.titles.length - 1]);
      const by = caughtBreaks.find(b => namedBy(b.mustFail, t));
      const skip = plan ? '' : skippedOnFix(t, green ? String(reads[reads.length - 1]?.output || '') : '');
      if (skip) { say(`  TEST NOT PROVEN ✗ ${title}: ${skipWhy(skip)}`); if (oldRedByBuild || opts.includes('--strict-tests')) ok = false; }
      else if (hasOld && oldRed.includes(t)) say(`  TEST ✓ ${title}: old code RED`);
      else if (by) say(`  TEST ✓ ${title}: break ${by.name}`);
      else { say(`  TEST NOT PROVEN ✗ ${title}: it has no failing test result on the old code and no caught break names it; add a break whose mustFail names it`); if (oldRedByBuild || opts.includes('--strict-tests')) ok = false; }
    }
  }
  // The new tests red on the old code are saved beside the green fact (2026-11-19), so the checks before review read
  // "old code" for them. Only when the old run was red; the green fact is the one greenNow saved for this run.
  if (hasOld && keepsFacts && saveTree && newTests?.length && !late.length && reads[0] && reads[0].code !== 0 && !results[0].timedOut) {
    const red = redOldKept(sureRedNames(reads[0].why), green ? String(reads[reads.length - 1]?.output || '') : '');
    // Without a green run here, the facts of the run that already passed on this tree are kept (its run id), not replaced.
    if (red.length) {
      try {
        let factsRun = runId;
        if (!green) { const prev = readRecord(repo)?.runs?.[proof.key]?.[saveTree]; if (prev && typeof prev.run === 'string' && prev.run) factsRun = prev.run; }
        writeRunFacts(repo, proof.key, { tree: saveTree, run: factsRun, redOld: red, old: oldSha });
      } catch { /* not saved */ }
    }
  }
  // 3. Green on the fixed tree.
  if (green) {
    const r = reads[reads.length - 1];
    if (results[results.length - 1].timedOut) ok = false;
    else if (r.code === 0) {
      say('  GREEN ✓ the tests pass on the fixed tree');
      // The test machine sends its passing run's skip lines to the machine that asked (review round 2, T8).
      // 2026-12-16 (family 7: F5): with the totals lines that count skips, so the machine that asked sees unnamed skips too.
      if (plan) process.stdout.write(greenSkipLine(skipFactLines(r.output)) + '\n');
    }
    else { setupStop(r); showWhy(r); say('  GREEN ✗ the tests fail on the fixed tree'); ok = false; }
  }
  if (late.length) {
    say(stuck.length
      ? `RED-PROOF: NOT PROVED ✗ — ${late.length} run(s) did not finish (${stuck.length} stuck at twice the slowest finished run), so nothing is proved. Fix the hang (a test with no time bound of its own), then run again; a slow run that is not stuck: raise --timeout-min, which raises the stuck floor too. Files restored.`
      : `RED-PROOF: NOT PROVED ✗ — ${late.length} run(s) did not finish within ${timeoutMin} min, so nothing is proved. Fix the hang or raise --timeout-min, then run again; files restored.`);
    finish(5);
  }
  // A --changed-since run says PARTIAL, never PROVED (2026-11-16): it ran only the breaks the change reached.
  if (partial) {
    // Round 3 (Codex fred red-proof:1775): a partial proof is never a round's pass, whatever an earlier line said (the
    // old code's RED ✓): it says to run the full proof.
    state.verdict = false;
    const ran = breaks.length ? `${breaks.length} of ${partial.of} break(s) caught` : `0 of ${partial.of} break(s) run (none changed since ${partial.ref})`;
    say(ok ? `RED-PROOF: PARTIAL ✓ — ${ran}${hasOld ? ', red on the old code' : ''}${green ? ', green on the fix' : ''}; files restored; run the full proof (without --changed-since) once before the final review.` : 'RED-PROOF: NOT PROVED ✗ — see the lines above; files restored.');
  } else if (breaks.length && !breaks[0].single) (ok ? verdict : say)(ok ? `RED-PROOF: PROVED ✓ — ${hasOld ? 'red on the old code, ' : ''}${breaks.length} break(s) caught${green ? ', green on the fix' : ''}; files restored.` : 'RED-PROOF: NOT PROVED ✗ — see the lines above; files restored.');
  else if (redCheck) {
    if (ok && !plan && saveTree) { try { writeRunFacts(repo, proof.key, { tree: saveTree, run: runId, redCheck: true }); } catch { /* not saved: the check runs again */ } }
    (ok ? verdict : say)(ok ? redCheckLine(reportedTests?.length || 0, openTests) : 'RED-PROOF: RED CHECK ✗ — see the lines above; files restored.');
  }
  else if (oldRedByBuild && !oneRun && !plan?.oneRun) say('RED-PROOF: NOT PROVED ✗ — red by build needs a caught break that names the test; files restored.');
  // The record pre-review reads: only a run that proved at least one break of the rule under test, written
  // here (the test machine's plan run leaves it to the machine that asked, see runRemote). 2026-11-17: with the
  // tests the breaks made fail; a run that does not get here PROVED leaves its entry not ok (proofStarts).
  if (ok && keepsRecord && !partial) {
    if (fileHashes) record(targetHashes, oneRun ? oneRunCaught : caught, oneRun ? { oneRun: true } : {});
    else proof.why = `PROVED, but there is no merge base with ${base}, so the changed test files are not known and nothing is recorded`;
  }
  // The one-run proof says PROVED only once its entry is written (2026-11-30, light path A task 2).
  if (oneRun) {
    if (ok && proof.proved) verdict(ONE_RUN_PROVED);
    else { say(`RED-PROOF: NOT PROVED ✗ — ${ok ? proof.why || 'the proof record was not written' : 'the one-run proof needs every new test red on the old code and the fix green; see the lines above'}; files restored.`); ok = false; }
  }
  finish(ok ? 0 : 1);
}
