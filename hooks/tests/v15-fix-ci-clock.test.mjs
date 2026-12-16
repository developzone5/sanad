import '../../skills/gate/tests/safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 14, item C12): a test on TIME_LIMIT_TESTS with no `timing` pattern had any failure
// read as the clock, and CI accepted a pass of its file run again alone. Every new entry carries a pattern that matches
// only the clock's own failure words; the v15-stale-run entries are the case: their real failures (a process, a lock or a
// temp file left behind, a wrong result) fail the step, and only a wait that ran out is run again.
// No process is started: the logs are built as the spec reporter prints them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const top = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lists = await import(pathToFileURL(path.join(top, '.github', 'scripts', 'time-limits.mjs')).href);
const FILE = 'v15-stale-run.test.mjs';
const STOP = 'a commit made during the suite run stops it, the run starts again on the new commit, and the old result is no check';
const CLEAN = 'a run started right after a stopped one passes with no manual cleanup: the stopped run\'s processes, temp files and lock are gone';
// One failing test of the gate suite, as the spec reporter prints it.
const log = (title, text) => ['ℹ tests 9', 'ℹ pass 8', 'ℹ fail 1', '', '✖ failing tests:', '',
  `test at skills\\gate\\tests\\${FILE}:115:1`, `✖ ${title} (61234.5ms)`, `  ${text}`, '      at TestContext.<anonymous> (file:///x:1:1)', ''].join('\n');

test('C12: the v15-stale-run tests are run again alone only when a wait ran out', () => {
  const clock = [
    [STOP, 'AssertionError [ERR_ASSERTION]: the running suite is recorded with its commit and tree'],
    [STOP, 'AssertionError [ERR_ASSERTION]: the old run started'],
    [STOP, 'AssertionError [ERR_ASSERTION]: the old 90 s run was not waited for (61022 ms)'],
    [STOP, 'AssertionError [ERR_ASSERTION]: SUITE WAIT: /x/notes/suite-wait.json\n  JOB STILL RUNS: suite-3 after 60 s — run this command again\n\n3 !== 0\n'],
    [CLEAN, 'AssertionError [ERR_ASSERTION]: the running suite is recorded'],
    [CLEAN, 'AssertionError [ERR_ASSERTION]: the first run took its mark and started its helper'],
  ];
  for (const [title, text] of clock) assert.deepEqual(lists.retryFiles(log(title, text), 'gate'), [FILE], text);
});

test('C12: any other failure of the v15-stale-run tests is real', () => {
  const real = [
    [STOP, 'AssertionError [ERR_ASSERTION]: the old run is gone'],
    [STOP, 'AssertionError [ERR_ASSERTION]: the command the old run started is gone'],
    [STOP, "AssertionError [ERR_ASSERTION]: the old run is no failed check\n\n0 !== -1\n"],
    [STOP, 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n1 !== 0\n'],
    [STOP, 'AssertionError [ERR_ASSERTION]: the old run started too late'],
    [CLEAN, 'AssertionError [ERR_ASSERTION]: the stopped run\'s lock is gone'],
    [CLEAN, 'AssertionError [ERR_ASSERTION]: the stopped run\'s helper is gone'],
    [CLEAN, 'AssertionError [ERR_ASSERTION]: the first run holds its check lock'],
    [CLEAN, "AssertionError [ERR_ASSERTION]: no temp folder or file of any run is left\n+ actual - expected\n+ [ 'sanad-run-1' ]\n"],
    [CLEAN, 'AssertionError [ERR_ASSERTION]: the run right after the stopped one passes'],
  ];
  for (const [title, text] of real) assert.equal(lists.retryFiles(log(title, text), 'gate'), null, text);
});

test('C12: every v15 entry of the list carries a timing pattern', () => {
  const bare = lists.TIME_LIMIT_TESTS.filter((t) => /\/v15-[^/]*$/.test(t.file) && !(t.timing instanceof RegExp));
  assert.deepEqual(bare, []);
});
