// 2026-12-15 (owner, 1.6.0 items 1 to 4): review levels by size and risk, what each level runs, and which tests run.
// Every case is a real git repository in the test's own temp folder; nothing reaches GitHub or the second PC.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo, codeText, cleanRoots } from './v16-fixture.mjs';
import { levelOf, pickLevel, PLANS, LIMITS, selectTests, ciGreen, testsLine, levelPhrase } from '../scripts/review-level.mjs';

test.after(cleanRoots);

test('item 1: at most 100 lines of real code and 8 files is small; at most 400 and 30 medium; anything larger full', () => {
  const r = makeRepo('levels');
  const small = r.write({ 'src/widgets/list.ts': codeText(60) });
  assert.equal(levelOf(r.repo, r.first, small).level, 'small');
  const atLimit = r.write({ 'src/widgets/table.ts': codeText(40, 'row') });
  assert.equal(levelOf(r.repo, r.first, atLimit).level, 'small', '100 lines in 2 files is still small');
  const over = r.write({ 'src/widgets/chart.ts': codeText(1, 'bar') });
  const m = levelOf(r.repo, r.first, over);
  assert.equal(m.level, 'medium', '101 lines is medium');
  assert.match(m.why, /^101 lines changed in 3 files \(medium: at most 400 and 30\), no risky area$/);
  const many = {};
  for (let i = 0; i < 9; i++) many[`src/widgets/w${i}.ts`] = codeText(2, `w${i}_`);
  const nineFiles = r.write(many);
  assert.equal(levelOf(r.repo, over, nineFiles).level, 'medium', '18 lines in 9 files: more than 8 files is medium');
  const big = r.write({ 'src/widgets/huge.ts': codeText(401, 'h') });
  assert.equal(levelOf(r.repo, nineFiles, big).level, 'full', '401 lines is full');
  const files = {};
  for (let i = 0; i < 31; i++) files[`src/parts/p${i}.ts`] = codeText(1, `p${i}_`);
  const wide = r.write(files);
  assert.equal(levelOf(r.repo, big, wide).level, 'full', '31 files is full');
});

test('item 1: prose lines do not count; every other line git counts does, blank and comment lines and tests too', () => {
  // 2026-12-16 (family 43): the lines are git's own numstat count; more lines only give a fuller level.
  const r = makeRepo('prose');
  const doc = r.write({ 'docs/guide.md': 'word\n'.repeat(500), 'src/a.ts': '// only a comment\n\n' });
  const l = levelOf(r.repo, r.first, doc);
  assert.equal(l.level, 'small');
  assert.equal(l.lines, 2);
  const tests = r.write({ 'src/a.test.ts': codeText(120, 't') });
  assert.equal(levelOf(r.repo, doc, tests).level, 'medium', 'test lines count: more lines only give a fuller level');
});

test('item 1: a change size-check sizes past small is always full, whatever its size', () => {
  // 2026-12-16 (family 43): the risk is size-check.mjs's answer for the range, named by its own labels.
  const cases = {
    'server access rules': ['src/Auth/LoginController.cs', 'x = 1\n'],
    'money words': ['src/billing/invoice.ts', 'export const total = (amount: number) => amount * 2;\n'],
    'infrastructure or startup config': ['config/appsettings.Production.json', '{ "a": 1 }\n'],
    'database schema or migration': ['db/Migrations/20261215_AddUser.cs', 'x = 1\n'],
    'the shared API contract': ['src/types/Order.ts', 'export type Order = { id: string };\n'],
  };
  for (const [risk, [file, text]] of Object.entries(cases)) {
    const r = makeRepo(`risk-${risk.split(' ')[0]}`);
    const at = r.write({ [file]: text });
    const l = levelOf(r.repo, r.first, at);
    assert.equal(l.level, 'full', `${file}: one line with a risk is full (${l.why})`);
    assert.match(l.why, new RegExp(`touches a risky area: [^;]*${risk}`));
    assert.match(l.plainWhy, new RegExp(`touches [^;]*${risk}`));
    assert.doesNotMatch(l.plainWhy, /[\\/]/, 'the plain why names no path');
  }
});

test('item 1: anything the tool is not sure about takes the fuller level', () => {
  assert.equal(pickLevel({ files: [{ name: 'src/a.ts', lines: 1 }] }).level, 'full', 'not sized by size-check');
  assert.equal(pickLevel({ files: [{ name: 'src/a.ts', lines: 1 }], size: { size: 'small', signals: {} }, unsure: ['x'] }).level, 'full');
  assert.equal(pickLevel({ size: { size: 'tiny', signals: {} } }).level, 'full', 'no changed file found');
  const r = makeRepo('unsure');
  const l = levelOf(r.repo, r.first, 'no-such-commit');
  assert.equal(l.level, 'full');
  assert.match(l.why, /not sure: the diff could not be read/);
  const bin = r.write({ 'assets/x.bin': Buffer.from([0, 1, 2, 0, 3]) });
  assert.equal(levelOf(r.repo, r.first, bin).level, 'full', 'a binary file');
});

test('item 2: each level says exactly which reviewers, tests and proofs run', () => {
  assert.equal(PLANS.small.reviewers, 1);
  assert.equal(PLANS.small.tests, 'touched');
  assert.equal(PLANS.medium.reviewers, 2);
  assert.equal(PLANS.medium.tests, 'affected');
  assert.match(PLANS.medium.reviewersText, /two independent reviewers/);
  assert.equal(PLANS.full.tests, 'full');
  assert.match(PLANS.full.reviewersText, /today's full review/);
  for (const p of Object.values(PLANS)) assert.match(p.proofsText, /separate checking session for each P0 and P1 finding/, 'no level drops the check of a finding');
  assert.deepEqual(LIMITS, { small: { lines: 100, files: 8 }, medium: { lines: 400, files: 30 } });
});

test('item 3: the level phrase names the level and why, with no file name', () => {
  const l = pickLevel({ files: [{ name: 'src/pay/checkout.ts', lines: 1 }], size: { size: 'big', signals: { money: ['checkout.ts'] } } });
  assert.equal(levelPhrase(l), 'full review: 1 line changed in 1 file, touches money words, payments');
});

test('item 4: small and medium run the changed tests and every test file that names a changed file; unsure runs all', () => {
  // 2026-12-16 (family 44): the test files come from a word search of every file at NEW (find), never from parsing imports.
  // f114level: a changed test covers a changed file only when it imports it (read), and no import setting renames files.
  const named = { cart: ['src/cart.test.ts', 'tests/checkout.test.ts'], other: ['tests/other.test.ts'] };
  const find = (w) => named[w] || [];
  const read = (f) => (f === 'src/cart.test.ts' ? "import { add } from './cart';\n" : 'export {};\n');
  const aliases = () => [];
  for (const level of ['small', 'medium']) {
    assert.deepEqual(selectTests({ changed: ['src/cart.ts', 'src/cart.test.ts'], find, read, aliases, level }), { mode: 'some', files: ['src/cart.test.ts', 'tests/checkout.test.ts'], why: [] });
  }
  // Every change has a test the PR changes, or the whole suite runs (owner: "every change has a test").
  assert.equal(selectTests({ changed: ['src/cart.ts'], find, read, aliases, level: 'small' }).mode, 'all');
  // A language whose imports do not name the file: the whole suite.
  assert.equal(selectTests({ changed: ['Tool/Run.cs'], find, level: 'small' }).mode, 'all');
  // Nothing names it: the whole suite (not sure), never nothing.
  assert.equal(selectTests({ changed: ['src/lone.ts'], find, read, aliases, level: 'small' }).mode, 'all');
  // A changed test file runs itself.
  assert.deepEqual(selectTests({ changed: ['tests/other.test.ts'], find, read, aliases, level: 'small' }).files, ['tests/other.test.ts']);
  // Full keeps today's rules.
  assert.equal(selectTests({ changed: ['src/cart.ts'], find, level: 'full' }).mode, 'all');
  // Prose only: no test reaches it.
  assert.equal(selectTests({ changed: ['README.md'], find, level: 'small' }).mode, 'none');
});

test('item 4: tests CI ran green on the same commit are not run again, and the line names the CI run', () => {
  const head = 'a'.repeat(40);
  const run = (o = {}) => ({ name: 'tests (ubuntu)', head_sha: head, status: 'completed', conclusion: 'success', html_url: 'https://github.com/o/r/actions/runs/1/job/2', ...o });
  const checkSuites = [{ app: { slug: 'github-actions' }, head_sha: head, status: 'completed', conclusion: 'success' }];
  const green = ciGreen({ head, checkSuites, checkRuns: [run(), run({ name: 'tests (windows)' })], statuses: [{ context: 'ci/x', state: 'success' }], jobs: [{ name: 'tests (ubuntu)', tests: true }, { name: 'tests (windows)', tests: true }] });
  assert.equal(green.green, true);
  const sel = selectTests({ changed: ['src/cart.ts'], all: ['src/cart.test.ts'], level: 'medium', ci: green });
  assert.equal(sel.mode, 'ci');
  assert.match(testsLine(sel), /^TESTS: none run again — CI passed on this commit: 2 check run\(s\) passed on aaaaaaaaaaaa, for example "tests \(ubuntu\)" \(https:\/\/github\.com\/o\/r\/actions\/runs\/1\/job\/2\); only the CI-skipped tests that cover the changed code run, on this PC$/);
  // A full review keeps today's rule for a green CI: no full suite again, the changed files' tests and the proofs still run.
  const full = selectTests({ changed: ['src/cart.ts'], all: ['src/cart.test.ts'], level: 'full', ci: green });
  assert.equal(full.mode, 'today');
  assert.match(testsLine(full), /^TESTS: today's rules on this PC — CI passed on this commit: .*; the full suite is not run again; the changed files' tests, the CI-skipped tests that cover the changed code and the proof tests run$/);
  // Anything but the plain case is not green: another commit, still running, skipped, failed, a pending status, none.
  assert.equal(ciGreen({ head, checkSuites, checkRuns: [run({ head_sha: 'b'.repeat(40) })] }).green, false);
  assert.equal(ciGreen({ head, checkSuites, checkRuns: [run({ status: 'in_progress', conclusion: null })] }).green, false);
  assert.equal(ciGreen({ head, checkSuites, checkRuns: [run({ conclusion: 'skipped' })] }).green, false);
  assert.equal(ciGreen({ head, checkSuites, checkRuns: [run({ conclusion: 'failure' })] }).green, false);
  assert.equal(ciGreen({ head, checkSuites, checkRuns: [run()], statuses: [{ context: 'ci/x', state: 'pending' }] }).green, false);
  assert.equal(ciGreen({ head, checkSuites, checkRuns: [] }).green, false);
  assert.equal(selectTests({ changed: ['src/cart.ts', 'src/cart.test.ts'], find: () => ['src/cart.test.ts'], read: () => "import './cart';\n", aliases: () => [], level: 'small', ci: ciGreen({ head }) }).mode, 'some');
});
