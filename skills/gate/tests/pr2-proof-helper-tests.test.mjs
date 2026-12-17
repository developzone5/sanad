// PR 2 item 15 (D15): a change to one helper runs only the tests that read it, found through its callers, and inside a
// test file only the tests that reach it (by name), not the whole slow file. When readers cannot be found for sure, the
// whole command runs.
import './safe-env.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { testsReading, narrowRun } from '../scripts/helper-tests.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-proof-helper-tests-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'gitconfig');
fs.writeFileSync(emptyConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };

const FILES = {
  'src/util.mjs': 'export function add(a, b) { return a + b; }\nexport function shout(s) { return s.toUpperCase(); }\n',
  'src/calc.mjs': "import { add } from './util.mjs';\nexport const total = (xs) => xs.reduce(add, 0);\n",
  'src/far.mjs': "import { total } from './calc.mjs';\nexport const mean = (xs) => total(xs) / xs.length;\n",
  'src/Rule.cs': 'class Rule {}\n',
  'src/lonely.mjs': 'export const alone = 1;\n',
  'test/helpers/fixture.mjs': "import { shout } from '../../src/util.mjs';\nexport const loud = () => shout('a');\n",
  // A slow file: one test reads util through `add`, the other reads nothing of it.
  'test/util.test.mjs': [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from '../src/util.mjs';",
    "const twice = (x) => add(x, x);",
    "test('adds two numbers', () => { assert.equal(add(1, 2), 3); });",
    "test('doubles through a helper', () => { assert.equal(twice(2), 4); });",
    "test('slow and unrelated', () => { assert.equal(1, 1); });",
    ''].join('\n'),
  'test/calc.test.mjs': "import test from 'node:test';\nimport { total } from '../src/calc.mjs';\ntest('totals', () => { if (total([1, 2]) !== 3) throw new Error('no'); });\n",
  'test/far.test.mjs': "import test from 'node:test';\nimport { mean } from '../src/far.mjs';\ntest('means', () => { if (mean([2, 4]) !== 3) throw new Error('no'); });\n",
  'test/loud.test.mjs': "import test from 'node:test';\nimport { loud } from './helpers/fixture.mjs';\ntest('is loud', () => { if (loud() !== 'A') throw new Error('no'); });\n",
  'test/unrelated.test.mjs': "import test from 'node:test';\ntest('stands alone', () => {});\n",
};

function fixture() {
  const repo = fs.mkdtempSync(path.join(root, 'repo-'));
  for (const [file, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: gitEnv });
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'base');
  return repo;
}

const byFile = (r) => Object.fromEntries(r.tests.map((t) => [t.file, t.names]));
// The titles of the tests a run really ran (node --test, TAP lines `ok n - title`).
function ran(cwd, words) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;   // a node --test run inside a test file runs its files only without it
  const r = spawnSync(words[0], words.slice(1), { cwd, encoding: 'utf8', windowsHide: true, env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return [...r.stdout.matchAll(/^\s*ok \d+ - (.+)$/gm)].map((m) => m[1]).filter((t) => !/\.test\.mjs$/.test(t)).sort();
}

test('a helper change picks the tests that read it straight, through a caller, or through a test folder helper', () => {
  const repo = fixture();
  const r = testsReading({ top: repo, changed: ['src/util.mjs'] });
  assert.deepEqual(r.whole, []);
  assert.deepEqual(byFile(r), {
    'test/calc.test.mjs': null,                                            // reads calc.mjs, which reads util.mjs
    'test/loud.test.mjs': null,                                            // through the test folder's own helper
    'test/util.test.mjs': ['adds two numbers', 'doubles through a helper'], // the unrelated test stays out
  });
  // A caller two levels away is followed only when asked (the whole suite on CI runs it anyway).
  assert.ok(!('test/far.test.mjs' in byFile(r)));
  assert.ok('test/far.test.mjs' in byFile(testsReading({ top: repo, changed: ['src/util.mjs'], depth: 2 })));
  // A changed test file runs whole.
  assert.deepEqual(byFile(testsReading({ top: repo, changed: ['test/util.test.mjs'] })), { 'test/util.test.mjs': null });
});

test('the narrowed node --test command runs exactly the tests that read the change', () => {
  const repo = fixture();
  const r = testsReading({ top: repo, changed: ['src/util.mjs'] });
  const command = [process.execPath, '--test', '--test-reporter=tap', 'test/*.test.mjs'];
  const n = narrowRun(command, r.tests, { cwd: repo, top: repo, whole: r.whole });
  assert.equal(n.narrowed, true, n.why);
  const titles = n.runs.flatMap((words) => ran(repo, words)).sort();
  assert.deepEqual(titles, ['adds two numbers', 'doubles through a helper', 'is loud', 'totals']);
  // The whole command runs every test, the unrelated ones too.
  assert.ok(ran(repo, command).includes('slow and unrelated'));
});

test('a test file the command never runs stays out; with none left, the whole command runs', () => {
  const repo = fixture();
  const r = testsReading({ top: repo, changed: ['src/util.mjs'] });
  const only = narrowRun([process.execPath, '--test', 'test/calc.test.mjs'], r.tests, { cwd: repo, top: repo });
  assert.deepEqual(only.runs, [[process.execPath, '--test', 'test/calc.test.mjs']]);
  assert.equal(only.narrowed, true);
  const none = narrowRun([process.execPath, '--test', 'test/unrelated.test.mjs'], r.tests, { cwd: repo, top: repo });
  assert.deepEqual(none, { runs: [[process.execPath, '--test', 'test/unrelated.test.mjs']], narrowed: false, why: none.why });
});

test('the whole command runs when the readers cannot be found for sure', () => {
  const repo = fixture();
  const command = [process.execPath, '--test', 'test/*.test.mjs'];
  // A C# file: its readers are not traced here.
  const cs = testsReading({ top: repo, changed: ['src/Rule.cs'] });
  assert.equal(cs.whole.length, 1);
  assert.deepEqual(narrowRun(command, cs.tests, { cwd: repo, top: repo, whole: cs.whole }).runs, [command]);
  // A file no test reads.
  const nobody = testsReading({ top: repo, changed: ['src/lonely.mjs'] });
  assert.deepEqual(nobody.tests, []);
  assert.deepEqual(narrowRun(command, nobody.tests, { cwd: repo, top: repo, whole: nobody.whole }).runs, [command]);
  const r = testsReading({ top: repo, changed: ['src/util.mjs'] });
  // A command that already picks tests, an option it cannot read, a runner it does not know.
  for (const words of [[...command, '--test-name-pattern=x'], [process.execPath, '--test', '--import', 'x.mjs', 'test/*.test.mjs'], ['pytest', 'tests']]) {
    const n = narrowRun(words, r.tests, { cwd: repo, top: repo });
    assert.equal(n.narrowed, false, words.join(' '));
    assert.deepEqual(n.runs, [words]);
  }
});

test('vitest and jest get the files and a -t pattern of the named tests', () => {
  const repo = fixture();
  const r = testsReading({ top: repo, changed: ['src/util.mjs'] });
  const v = narrowRun(['npx', 'vitest', 'run'], r.tests, { cwd: repo, top: repo });
  assert.equal(v.narrowed, true);
  assert.deepEqual(v.runs[0], ['npx', 'vitest', 'run', 'test/calc.test.mjs', 'test/loud.test.mjs']);
  assert.deepEqual(v.runs[1], ['npx', 'vitest', 'run', 'test/util.test.mjs', '-t', '(?:adds two numbers|doubles through a helper)']);
  const j = narrowRun(['jest'], r.tests, { cwd: repo, top: repo });
  assert.deepEqual(j.runs[1], ['jest', 'test/util\\.test\\.mjs', '-t', '(?:adds two numbers|doubles through a helper)']);
});

// PR 2 review, F3: a changed file with no traced reader was dropped when another changed file had readers, and a deleted
// file lost the edges to its readers, so the narrowed run left out tests the fix needed.
test('F3: a changed file no test reads, a deleted file, or a package or runner file beside a read one gives the whole command', () => {
  const repo = fixture();
  const command = [process.execPath, '--test', 'test/*.test.mjs'];
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env: gitEnv });
  const wholeFor = (changed) => {
    const r = testsReading({ top: repo, changed });
    const n = narrowRun(command, r.tests, { cwd: repo, top: repo, whole: r.whole });
    return { files: r.whole.map((w) => w.file), narrowed: n.narrowed, runs: n.runs };
  };
  // The helper alone still narrows.
  assert.equal(wholeFor(['src/util.mjs']).narrowed, true);
  // Beside it, a file no test reads.
  const lonely = wholeFor(['src/util.mjs', 'src/lonely.mjs']);
  assert.deepEqual(lonely.files, ['src/lonely.mjs']);
  assert.equal(lonely.narrowed, false);
  assert.deepEqual(lonely.runs, [command]);
  // Beside it, a package, lock or test runner settings file (no import names one).
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json', 'vitest.config.ts', 'web/jest.config.js', 'pnpm-lock.yaml']) {
    const r = wholeFor(['src/util.mjs', file]);
    assert.deepEqual(r.files, [file], file);
    assert.equal(r.narrowed, false, file);
  }
  // Beside it, a deleted file whose test still imports it: committed, or only gone from the work folder.
  fs.rmSync(path.join(repo, 'src/calc.mjs'));
  git('add', '-A'); git('commit', '-qm', 'drop calc');
  const deleted = wholeFor(['src/util.mjs', 'src/calc.mjs']);
  assert.deepEqual(deleted.files, ['src/calc.mjs']);
  assert.equal(deleted.narrowed, false);
  fs.rmSync(path.join(repo, 'src/far.mjs'));
  const gone = wholeFor(['src/util.mjs', 'src/far.mjs']);
  assert.deepEqual(gone.files, ['src/far.mjs']);
  assert.equal(gone.narrowed, false);
});
