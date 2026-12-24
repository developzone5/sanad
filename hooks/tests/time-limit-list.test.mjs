// 2026-12-04 (owner: "find every hook and gate test that has a wall-clock limit and put them all on the list now, so this
// does not come back with a fifth one"): the installer runs both suites at once, and a test with a time limit can fail
// there only because the machine is busy. Three installs in a row were rolled back that way, each time by a test that was
// not on TIME_LIMIT_TESTS (scripts/install-lists.mjs). This file reads every test of both suites and names each one with a
// time limit that is not on the list, and each entry of the list that names no such test.
// 2026-12-10 (owner, plugin PR, Part 4: "Tests with a time limit run on GitHub only"): the installer and its lists are
// gone; the list lives in .github/scripts/time-limits.mjs, which CI's run-suite.mjs reads. Each listed test is skipped
// unless GITHUB_ACTIONS is "true", and no other test is: this file checks both.
import '../../skills/gate/tests/safe-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const top = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lists = await import(pathToFileURL(path.join(top, '.github', 'scripts', 'time-limits.mjs')).href);
const SUITES = { hooks: 'hooks/tests/', gate: 'skills/gate/tests/' };
const SELF = 'time-limit-list.test.mjs';

// A check on measured time that a busy machine can push past: an upper bound, or the gap between two moments.
const MEASURED = /Date\.now\(\) - [\w.]+(?:\.getTime\(\))?\)?|performance\.now\(\) - \w+\)?|\b(?:\w+\.)?ms|\btook|\bat\('[^']+'\)|\b\w+\.at|\w+At - \w+At/;
const TIME_CHECK = [
  new RegExp(`assert\\b.*(?:${MEASURED.source}) *<=? *\\d`),
  /assert\b.*\w+At - \w+At *>=? *\d/,
  /assert\b.*Date\.now\(\) <=? *\w+/,
];
// A short limit the test gives to a tool or to its own wait: the answer is another one when the time runs out first.
const SHORT_LIMIT = [
  /'--timeout-min', '(?:0\.\d+|1)'/, /\bwaitMs: *\d/, /\btimeoutMs: *\d{1,4}\b/, /\btimeout: *\d{1,3}\b/, /_LIMIT_MS: *'\d+'/,
  /_WAIT_SECONDS: *'\d+'/, /_HEAL_SECONDS: *'\d+'/, /\bfixture\(\d{4,5}\)/, /'together'\)/, /\bwhile *\([^\n]*Date\.now\(\)/, /\bawait until\(/, /\bPromise\.race\(/,
  /within the wait/,
];

/** The tests of one file that have a time limit: [{ title, line, words }]. A title is the first argument of test( or it(. */
export function timedTests(source) {
  const out = [];
  let title = null;
  const all = source.split(/\r?\n/);
  // A name that holds a measured time, whatever it is called: `const elapsed = Date.now() - start`.
  const times = new Set([...source.matchAll(/\b(?:const|let)? *(\w+) = [^\n;]*(?:Date\.now\(\)|performance\.now\(\)|hrtime\.bigint\(\)) *- /g)].map((m) => m[1]));
  const measured = times.size ? new RegExp(`assert\\b.*\\b(?:${[...times].join('|')})\\b *<=? *\\d`) : null;
  all.forEach((first, i) => {
    // An assertion over several lines is read as one.
    let line = first;
    if (/^\s*assert\b/.test(first)) for (let k = i + 1; k < all.length && k <= i + 6 && (line.match(/\(/g) || []).length > (line.match(/\)/g) || []).length; k++) line += ' ' + all[k].trim();
    const head = /^ {0,4}(?:await )?(?:t\.)?(?:test|it)\((?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`)/.exec(line);
    if (head) title = (head[1] ?? head[2] ?? head[3]).replace(/\\(.)/g, '$1');
    else if (/^(?:const|let|function|async function|export|describe)\b/.test(line)) title = null;   // a helper between two tests
    if (/^\s*\/\//.test(line)) return;
    if (title !== null && [...TIME_CHECK, ...SHORT_LIMIT, ...(measured ? [measured] : [])].some((re) => re.test(line)) && !out.some((o) => o.title === title && o.line === i + 1)) out.push({ title, line: i + 1, words: line.trim() });
  });
  return out;
}
// The names `node --test` runs, in every folder below the suite's.
const isTestFile = (f) => /(?:^|\/)(?:test|test-[^/]+|[^/]+[._-]test)\.[cm]?js$/.test(f);
const testFiles = (suite) => fs.readdirSync(path.join(top, SUITES[suite]), { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).filter((f) => isTestFile(f) && f !== SELF).sort();
const read = (suite, f) => fs.readFileSync(path.join(top, SUITES[suite], f), 'utf8');
const named = (file, title) => lists.TIME_LIMIT_TESTS.some((t) => t.file === file && (t.title === undefined || t.title === title));

// A limit after which the test stops a helper process (git, a hook, a script).
const HELPER_LIMIT = /\btimeout: *[A-Za-z0-9]|\btimeout *= *\d|setTimeout\(\(\) => (?:\{ *killed = true; )?child\.kill/;

if (process.env.SANAD_PRINT_TIMED) {
  for (const suite of Object.keys(SUITES)) for (const f of testFiles(suite)) for (const t of timedTests(read(suite, f))) {
    console.log(`${named(SUITES[suite] + f, t.title) ? 'listed ' : 'MISSING'} ${f}:${t.line} | ${t.title}\n          ${t.words.slice(0, 190)}`);
  }
}

test('every hook and gate test with a time limit is on the time-limit list', () => {
  const missing = [];
  for (const suite of Object.keys(SUITES)) for (const f of testFiles(suite)) for (const t of timedTests(read(suite, f))) {
    if (!named(SUITES[suite] + f, t.title)) missing.push(`${SUITES[suite]}${f}:${t.line} — "${t.title}": ${t.words}`);
  }
  assert.deepEqual(missing, [], 'add each to TIME_LIMIT_TESTS in .github/scripts/time-limits.mjs:\n' + missing.join('\n'));
});

// The declaration of each test: [{ title, head }], head being the text from the title to the end of the next line (where
// its options are).
function declarations(source) {
  const out = [];
  const text = source.replace(/\r\n/g, '\n');
  for (const m of text.matchAll(/^ {0,4}(?:await )?(?:t\.)?(?:test|it)\((?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`)/gm)) {
    const title = (m[1] ?? m[2] ?? m[3]).replace(/\\(.)/g, '$1');
    const end = text.indexOf('\n', text.indexOf('\n', m.index) + 1);
    out.push({ title, head: text.slice(m.index, end < 0 ? text.length : end) });
  }
  return out;
}
const GITHUB_ONLY = /\bskip:\s*process\.env\.GITHUB_ACTIONS\s*!==\s*'true'/;

test('every listed test runs on GitHub only, and no other test is skipped that way', () => {
  const wrong = [];
  for (const suite of Object.keys(SUITES)) for (const f of testFiles(suite)) for (const d of declarations(read(suite, f))) {
    const listed = named(SUITES[suite] + f, d.title), marked = GITHUB_ONLY.test(d.head);
    if (listed && !marked) wrong.push(`${SUITES[suite]}${f} — "${d.title}": on the list, but it also runs off GitHub`);
    if (!listed && marked) wrong.push(`${SUITES[suite]}${f} — "${d.title}": skipped off GitHub, but it has no time limit on the list`);
  }
  assert.deepEqual(wrong, [], `a listed test takes { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }:\n` + wrong.join('\n'));
});

test('the GitHub-only mark is read where it stands, and only there', () => {
  const src = [
    "test('timed', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {});",
    "test('plain', () => {",
    "  const skip = process.env.GITHUB_ACTIONS !== 'true';",
    '});',
    'test("two lines", {',
    "  skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, () => {});",
  ].join('\n');
  assert.deepEqual(declarations(src).map((d) => [d.title, GITHUB_ONLY.test(d.head)]), [['timed', true], ['plain', false], ['two lines', true]]);
});

// 2026-12-23 (1.6.5): a walk in two test files keeps its steps, and their limits, in a file beside them (pr2-walk-steps.mjs).
const withSteps = (suite, f) => { const own = read(suite, f); return [own, ...[...own.matchAll(/ from '\.\/([\w-]+-steps\.mjs)';/g)].map((m) => read(suite, m[1]))].join('\n'); };
test('every test file that stops a helper process after a limit is on the helper list, and no other file', () => {
  const found = Object.keys(SUITES).flatMap((suite) => testFiles(suite).filter((f) => HELPER_LIMIT.test(withSteps(suite, f))).map((f) => SUITES[suite] + f));
  assert.deepEqual([...lists.HELPER_LIMIT_FILES].sort(), found.sort());
});

test('an entry of the list that names no test is named: a renamed test leaves no dead entry', () => {
  const dead = lists.TIME_LIMIT_TESTS.filter((t) => {
    const suite = t.file.startsWith('hooks/') ? 'hooks' : 'gate', f = t.file.slice(SUITES[suite].length);
    if (!testFiles(suite).includes(f)) return true;
    return t.title !== undefined && !read(suite, f).replace(/\\(['"`])/g, '$1').includes(t.title);
  });
  assert.deepEqual(dead, []);
});

// 2026-12-16 (Codex review PR 113, family 14, round 2): an entry with no `timing` pattern runs again only on the clock's own
// words (HELPER_STOPPED): hooks/tests/v15-fix-ci-clock.test.mjs checks that for every such entry.
test('a timing pattern, where an entry has one, is a regular expression', () => {
  assert.deepEqual(lists.TIME_LIMIT_TESTS.filter((t) => t.timing !== undefined && !(t.timing instanceof RegExp)), []);
});

test('the reader finds a new time limit, and takes no plain check for one', () => {
  const one = (body) => timedTests(`test('a new test', () => {\n${body}\n});\n`).length;
  for (const line of ["  assert.ok(Date.now() - started < 3000, 'fast');", '  assert.ok(took < 5000);', '  assert.ok(ms < 100, name);', "  const r = run('--timeout-min', '0.05');",
    "  const t = setup({ PREFLIGHT_WAIT_SECONDS: '2' });", '  add(x, { waitMs: 200 });', '  while (!done() && Date.now() < end) await sleep(5);']) assert.equal(one(line), 1, line);
  assert.equal(one("  const elapsed = Date.now() - start;\n  assert.ok(elapsed < 1000, 'fast');"), 1, 'a measured time under any name');
  assert.equal(one("  assert.ok(\n    Date.now() - start < 1000,\n    'fast');"), 1, 'an assertion over several lines');
  assert.deepEqual(['a.test.mjs', 'locks/wait.test.mjs', 'locks/test-wait.js', 'a_test.cjs', 'helper.mjs', 'latest.mjs'].filter(isTestFile), ['a.test.mjs', 'locks/wait.test.mjs', 'locks/test-wait.js', 'a_test.cjs']);
  for (const line of ["  assert.ok(Date.now() - started >= 300, 'it waited');", '  assert.ok(items.length < 5);', '  // assert.ok(took < 5000);', "  assert.equal(r.status, 0);"]) assert.equal(one(line), 0, line);
});

// What the installs of 2026-12-03 and 2026-12-04 printed. Each failure alone rolled an install back.
const log = (...fails) => ['ℹ tests 99', `ℹ pass ${99 - fails.length}`, `ℹ fail ${fails.length}`, '', '✖ failing tests:', '',
  ...fails.flatMap(([file, title, text]) => [`test at hooks\\tests\\${file}:1:1`, `✖ ${title} (36618.0579ms)`, `  AssertionError [ERR_ASSERTION]: ${text}`, '      at TestContext.<anonymous> (file:///x:1:1)', ''])].join('\n');
const PREFLIGHT = 'remote-preflight.test.mjs';
const REAL = [
  ['remote-sync.test.mjs', 'a lock left by a sync that is gone is taken over at once', 'no long wait for a process that is gone'],
  [PREFLIGHT, 'starting health is waited for, and a container without a health check can be ready', 'NOTE: larkspur-api is exited (health unhealthy); starting it\n  APP-DOWN: larkspur-api on pc2 is running (health starting) after 5s. Its last lines:\n  \n  8 !== 0\n'],
  [PREFLIGHT, 'starting health still has a time limit', 'NOTE: larkspur-api is exited (health unhealthy); starting it\n  \n  null !== 8\n'],
  ['note-block.test.mjs', 'the reader never hangs: a line of 10,000 spaces and other long lines are read in under 100 ms', '5,000 note lines: 139.3 ms'],
];
// 2026-12-16 (family 14, round 2): remote-preflight's failures (an exit code of 8 or null) are no clock words: an app that
// never comes up says the same, so they are not run again; the measured-time failures still are.
test('the failures that rolled three installs back run again alone, one by one and together, but remote-preflight\'s never', () => {
  const timed = REAL.filter((f) => f[0] !== PREFLIGHT);
  for (const f of timed) assert.deepEqual(lists.retryFiles(log(f), 'hooks'), [f[0]], f[1]);
  assert.deepEqual(lists.retryFiles(log(...timed), 'hooks'), ['remote-sync.test.mjs', 'note-block.test.mjs']);
  for (const f of REAL.filter((x) => x[0] === PREFLIGHT)) assert.equal(lists.retryFiles(log(f), 'hooks'), null, f[1]);
  assert.equal(lists.retryFiles(log(...REAL), 'hooks'), null);
});

test('any other failure is real: another check of a timed test, a test not on the list, or one beside a timed one', () => {
  const sync = REAL[0];
  const real = [[sync[0], sync[1], 'Expected values to be strictly equal:\n\n  5 !== 0\n'], [sync[0], 'a dirty clone there is refused', 'no long wait for a process that is gone'],
    ['note-block.test.mjs', REAL[3][1], 'a blank line in the block is no note'], ['stop-gate-once.test.mjs', 'a held stop', 'Expected values to be strictly equal:\n\n  1 !== 0\n']];
  for (const f of real) {
    assert.equal(lists.retryFiles(log(f), 'hooks'), null, f.join(' | '));
    assert.equal(lists.retryFiles(log(sync, f), 'hooks'), null, 'beside a timed failure: ' + f.join(' | '));
  }
});

test('a helper process stopped by its limit is the clock only in a file that has such a limit', () => {
  const stopped = ['spawnSync C:\\Program Files\\nodejs\\node.exe ETIMEDOUT', 'Script execution timed out after 1000ms', 'test timed out after 5000ms'];
  assert.equal(lists.retryFiles(log(['red-proof.test.mjs', 'any test', "+ actual - expected\n+ 'ETIMEDOUT'\n- 'ECONNREFUSED'\n"]), 'gate'), null, 'a compared error code is no stopped process');
  // Round 2: an exit code that is null is also a crash or a signal: no clock.
  assert.equal(lists.retryFiles(log(['stop-gate-once.test.mjs', 'any test', '\n  null !== 0\n']), 'hooks'), null);
  for (const text of stopped) {
    assert.deepEqual(lists.retryFiles(log(['stop-gate-once.test.mjs', 'any test', '\n  ' + text + '\n']), 'hooks'), ['stop-gate-once.test.mjs'], text);
    assert.equal(lists.retryFiles(log(['code-paths.test.mjs', 'any test', '\n  ' + text + '\n']), 'hooks'), null, text);
  }
});

// 2026-12-04 (review): limits that sit inside the tool, or in words the first list did not match.
test('a tool that names its own time limit is the clock, and the same test failing otherwise is real', () => {
  const rows = [
    ['hooks', 'scan-incremental.test.mjs', 'a large transcript is read in pieces and a later call reads only the new part fast', 'a later call took 455.125 ms'],
    ['hooks', 'check-lock-guard.test.mjs', 'a real check (evidence.mjs) holds a lock this hook honours while the check runs', 'failed: Timed out after 60000 ms\n'],
    ['hooks', 'remote-sync.test.mjs', 'two syncs started together both finish: the second waits for the first', 'FAILED: another sync from this machine has run for 10 minutes (x)\n\n1 !== 0\n'],
    ['hooks', 'remote-web.test.mjs', 'a persistent HTTP error prints the last code and logs, and stops the link and server', 'WEB-DOWN: localhost:39411 did not answer within 30s'],
    ['gate', 'test-machine-lock.test.mjs', "two proofs share the machine (the server's and the page's), and another host is never waited for", 'a check on another host waited'],
    ['gate', 'ready-trusted.test.mjs', '[A3.1] the budget of the size and the time used: ready, next and the PR report show them; the setting wins', 'READY time: budget 20 min (small, default), used 31 min'],
  ];
  for (const [suite, file, title, text] of rows) {
    assert.deepEqual(lists.retryFiles(log([file, title, text]), suite), [file], title);
    assert.equal(lists.retryFiles(log([file, title, 'another check of it\n\n  5 !== 0\n']), suite), null, title);
  }
  // Round 2 (family 14): an HTTP error, a wait that did not happen, a lock not had: a real fault says the same. Not the clock.
  for (const [suite, file, title, text] of [
    ['hooks', 'remote-web.test.mjs', 'a persistent HTTP error prints the last code and logs, and stops the link and server', 'The input did not match. Input:\n\n"WEB-ERROR: HTTP 500 from localhost:39411. Its last lines:"\n'],
    ['gate', 'test-machine-lock.test.mjs', 'a proof waits while a test run holds the machine', 'the proof did not wait'],
    ['gate', 'notes-dir.test.mjs', 'two processes add pins at once and every pin is kept, each with its own round', 'ERR locked the lock is held\n\n3 !== 0\n'],
  ]) assert.equal(lists.retryFiles(log([file, title, text]), suite), null, title);
});

test('run again alone: each failed test must show a pass; a skipped or missing one is no pass', () => {
  const [file, title, text] = REAL[0], full = log([file, title, text]);
  assert.equal(lists.passedAlone(full, `✔ ${title} (12.5ms)\nℹ pass 1\n`, file), true);
  assert.equal(lists.passedAlone(full, `▶ a group\n  ✔ ${title} (12.5ms)\n`, file), true, 'a test inside a group');
  assert.equal(lists.passedAlone(full, `﹣ ${title} (0.2ms) # no browser here\n✔ another test (1ms)\nℹ pass 1\nℹ fail 0\n`, file), false, 'skipped');
  assert.equal(lists.passedAlone(full, '✔ another test (1ms)\n', file), false, 'not there');
  assert.equal(lists.passedAlone(full, `✔ ${title} (12.5ms)\n`, 'note-block.test.mjs'), false, 'another file');
});
