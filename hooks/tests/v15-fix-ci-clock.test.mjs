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

// 2026-12-16 (Codex review PR 113, family 14, round 2): a listed test runs again alone only when its failure is the time
// limit's own assertion (a measured time over its bound, or a tool's own timeout words). A wait for something that never
// came (it may have crashed), a lock that was not had, or a helper that died (exit null): never run again.
test('C12: the v15-stale-run tests are run again alone only when the measured time was over its bound', () => {
  assert.deepEqual(lists.retryFiles(log(STOP, 'AssertionError [ERR_ASSERTION]: the old 90 s run was not waited for (61022 ms)'), 'gate'), [FILE]);
});

test('C12: any other failure of the v15-stale-run tests is real', () => {
  const real = [
    // R2: a wait that ran out for a record, a start, a helper, or a job that still runs: a crash or a stop that never came
    // gives the same words, so it is no certain clock.
    [STOP, 'AssertionError [ERR_ASSERTION]: the running suite is recorded with its commit and tree'],
    [STOP, 'AssertionError [ERR_ASSERTION]: the old run started'],
    [STOP, 'AssertionError [ERR_ASSERTION]: SUITE WAIT: /x/notes/suite-wait.json\n  JOB STILL RUNS: suite-3 after 60 s — run this command again\n\n3 !== 0\n'],
    [CLEAN, 'AssertionError [ERR_ASSERTION]: the running suite is recorded'],
    [CLEAN, 'AssertionError [ERR_ASSERTION]: the first run took its mark and started its helper'],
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

// A failing test of any listed file, as the spec reporter prints it.
const logOf = (file, title, text) => ['ℹ tests 9', 'ℹ pass 8', 'ℹ fail 1', '', '✖ failing tests:', '',
  `test at ${file.replace(/\//g, '\\')}:1:1`, `✖ ${title} (1234.5ms)`, `  ${text}`, '      at TestContext.<anonymous> (file:///x:1:1)', ''].join('\n');
const suiteOf = (file) => (file.startsWith('hooks/') ? 'hooks' : 'gate');

test('R2 C161: a lock that was not had (EACCES) is no clock: the child-hold test is never run again', () => {
  const file = 'skills/gate/tests/v15-fix-process-stop.test.mjs';
  const title = 'C9: a process that inherits this PC\'s hold writes its own live lock file while it holds, and hands its own mark on';
  assert.equal(lists.retryFiles(logOf(file, title, "AssertionError [ERR_ASSERTION]: the child goes on at once under its parent's hold"), 'gate'), null);
  const c11 = 'C11, C10: a timeout stops the whole tree of the command, and this PC is freed only once it is gone';
  assert.equal(lists.retryFiles(logOf(file, c11, "Error: ENOENT: no such file or directory, open '/tmp/x/c11-helper.pid'"), 'gate'), null);
});

test('R2 C195: a helper that died (exit null, SIGSEGV) is no clock; only a timeout the runner names is', () => {
  const file = 'skills/gate/tests/v15-try-it.test.mjs';
  assert.ok(lists.HELPER_LIMIT_FILES.includes(file));
  for (const text of ['AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n  null !== 1\n', 'AssertionError [ERR_ASSERTION]: Native probe must complete, not time out.'])
    assert.equal(lists.retryFiles(logOf(file, 'any test', text), 'gate'), null, text);
  for (const text of ['Error: spawnSync C:\\node.exe ETIMEDOUT', "Error: test timed out after 5000ms"])
    assert.deepEqual(lists.retryFiles(logOf(file, 'any test', text), 'gate'), ['v15-try-it.test.mjs'], text);
});

// 2026-12-16 (owner, round 2): "Give every time-limited entry that lost its retry a clock-only pattern again." An entry
// with no pattern of its own runs again only on the clock's own words: the runner's or a child's timeout, or the
// `TIME LIMIT: <ms> ms > <bound> ms` line of a measured bound. A lock error, a crash, a signal or other words: never.
test('R2: an entry with no pattern of its own runs again on the clock\'s own words only', () => {
  const bare = lists.TIME_LIMIT_TESTS.filter((t) => !t.timing);
  assert.ok(bare.length > 60, String(bare.length));
  const clock = ['AssertionError [ERR_ASSERTION]: no wait for a writer that is gone: TIME LIMIT: 2210 ms > 1500 ms',
    "Error: test timed out after 5000ms", 'Error: spawnSync C:\\node.exe ETIMEDOUT'];
  const real = ['AssertionError [ERR_ASSERTION]: took 99999 ms', 'Error: EACCES: permission denied, mkdir \'/x/lock\'',
    'Error: ERR locked /x/decisions.json', 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n  null !== 0\n',
    'AssertionError [ERR_ASSERTION]: the proof did not wait', 'Error: process exited with signal SIGSEGV'];
  for (const t of bare) {
    const file = t.file, name = file.replace(/^(?:hooks|skills\/gate)\/tests\//, ''), title = t.title || 'any test';
    for (const text of clock) assert.deepEqual(lists.retryFiles(logOf(file, title, text), suiteOf(file)), [name], `${name}: ${title}: ${text}`);
    for (const text of real) assert.equal(lists.retryFiles(logOf(file, title, text), suiteOf(file)), null, `${name}: ${title}: ${text}`);
  }
});

test('R2: the measured bounds of three untimed entries print the TIME LIMIT line', async () => {
  const fs = await import('node:fs');
  for (const [file, line] of [['skills/gate/tests/notes-dir.test.mjs', /TIME LIMIT: \$\{waited\} ms > 1500 ms/],
    ['skills/gate/tests/red-proof-stuck-db.test.mjs', /TIME LIMIT: \$\{took\} ms > 55000 ms/],
    ['skills/gate/tests/project.test.mjs', /TIME LIMIT: \$\{took\} ms > 60000 ms/]])
    assert.match(fs.readFileSync(path.join(top, file), 'utf8'), line, file);
});

test('R2 family 19: the slow push-identity test runs on GitHub only and runs again only at its scan limit', () => {
  const file = 'hooks/tests/v15-fix-commit-identity.test.mjs';
  const title = '[19] a commit made as the snapshot identity by any route is refused at push (the push reads the commit objects)';
  assert.deepEqual(lists.retryFiles(logOf(file, title, 'AssertionError [ERR_ASSERTION]: --author: allow the 300 s scan limit was reached'), 'hooks'), ['v15-fix-commit-identity.test.mjs']);
  assert.equal(lists.retryFiles(logOf(file, title, "AssertionError [ERR_ASSERTION]: --author: allow \n\n'allow' !== 'deny'\n"), 'hooks'), null);
});

test('R2: a web check is the clock only when the wait ran out (WEB-DOWN), never on an HTTP error', () => {
  const file = 'hooks/tests/remote-web.test.mjs', title = 'a persistent HTTP error prints the last code and logs, and stops the link and server';
  assert.equal(lists.retryFiles(logOf(file, title, 'The input did not match. Input:\n\n"WEB-ERROR: HTTP 500 from localhost:39411."\n'), 'hooks'), null);
  assert.deepEqual(lists.retryFiles(logOf(file, title, 'WEB-DOWN: localhost:39411 did not answer within 30s'), 'hooks'), ['remote-web.test.mjs']);
});
