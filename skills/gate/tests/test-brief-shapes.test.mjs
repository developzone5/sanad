// 2026-12-07 (owner, test 10 problems 1, 2, 3, 5): the proof refused sound tests for their assert shape: range asserts,
// "nothing happens" asserts (toBeNull) and tests of a new helper file alone. The test brief the 'tests-fix' step prints
// now names the shapes the proof accepts, before any test is written. This file checks the printed brief names all four,
// and that test lines written to the brief pass the real checks while lines that break it are found.
import test from 'node:test';
import assert from 'node:assert/strict';
import { due, render } from '../scripts/steps.mjs';
import { rangeAsserts, nothingChecks } from '../scripts/check-test-asserts.mjs';

const ctx = { gate: '/g', repo: '/r/repo', notes: '/n', base: 'origin/main', engine: 'claude', size: 'small', lane: 'small', sides: [{ name: 'page', cwd: '/r/repo/web', test: 'npx vitest run src/a.test.ts', fixFiles: ['web/src/a.ts'] }] };

// A Small task after the plan's go: the lines, places, check lines, second look and size are done; no code yet.
const facts = () => ({
  lane: 'small', size: 'small', testsOnly: false, last: false, round: 0, stop: 1, base: 'origin/main', textProof: false,
  switches: { stopRound: '', testsOnlyLane: false, designChoice: false, remoteHost: '' },
  has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: false },
  open: { places: 0, siblings: 0 },
  git: { head: 'h1', headTree: 't1', tree: 't1', clean: true, changed: false, ahead: 0, untracked: 0, foreign: false },
  pins: [], lastPin: null, pinAtHead: false,
  proof: { done: false, withBreaks: false, early: false, breaks: 0, entries: 0, progress: [], logs: [], missingSides: [], oldBlocking: [] },
  checks: { code: undefined, all: undefined, beforeProof: false },
  suite: { done: true, receipt: null, ci: "the PR's CI checks", ciJob: '', mark: 'npx vitest run', run: '', focused: null, focusTests: [], focusedRun: '' },
  notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: '',
  riskSignals: [], quick: null,
  budget: { size: 'small', minutes: 20, from: 'default', used: 1, reached: false },
  // 2026-12-15 (owner, 1.5.0 item 38): after the go, the plan's "What this change rests on" section was checked.
  restsOn: { ok: true },
  // 2026-12-15 (owner, 1.5.0 item 48): and its promises.
  promises: { ok: true },
});

function brief() {
  const f = facts();
  const steps = due(f);
  assert.ok(steps.some((s) => s.id === 'tests-fix'), `tests-fix is due after the go: ${steps.map((s) => s.id).join(', ')}`);
  const line = render(steps, ctx, f).find((l) => /side by side: a sanad:sonnet-worker writes the tests/.test(l));
  assert.ok(line, 'the test brief line is printed');
  return line;
}

test('the printed test brief names the four assert shapes the proof accepts, before any test is written', () => {
  const text = brief();
  assert.match(text, /assert shapes the proof accepts, before any test is written/);
  // (1) exact text or value. Review (2026-12-07): toHaveTextContent('Save') also matches 'Save draft', so the brief asks
  // for the whole text through toBe.
  assert.match(text, /\(1\) assert the exact text or value: toBe or toEqual, and for a screen's text expect\(el\.textContent\)\.toBe\('<the full text>'\)/);
  assert.doesNotMatch(text, /toHaveTextContent with the full exact string/);
  // (2) no "nothing happens" assert, even beside others; assert what IS shown instead.
  assert.match(text, /\(2\) no "nothing happens" assert \(not called, null, empty, zero, never: toBeNull, not\.toBeInTheDocument/);
  assert.match(text, /not even beside other asserts/);
  assert.match(text, /Assert the exact full text that IS shown instead/);
  // (3) no range assert.
  assert.match(text, /\(3\) no range assert \(toBeLessThan, toBeGreaterThan, Assert\.InRange\)/);
  // (4) a new helper file goes through a real screen or public entry point.
  assert.match(text, /\(4\) test a new helper file through a real screen or public entry point that uses it, never the helper alone/);
  // The earlier points stay.
  assert.match(text, /quotes its ticket line word for word in a comment above it, with the \[Cn\] tag in its title/);
  assert.match(text, /a plain it\(…\) that loops over its rows, never an it\.each table/);
  assert.match(text, /read and own its diff before the commit/);
});

// Test lines as { file, line, text }, the shape new-lines.mjs gives the checks.
const asLines = (file, src) => src.split('\n').map((text, i) => ({ file, line: i + 1, text }));

test('test 10 style asserts written to the brief pass the range and "nothing happens" checks', () => {
  const file = 'web/src/components/Topbar.test.tsx';
  const good = asLines(file, [
    "// The top bar shows the user's role in Arabic.",
    "it('[C1] shows the role in Arabic', () => {",
    '  for (const [role, words] of [["Admin", "مدير النظام"], ["Teacher", "معلم"]]) {',
    '    render(<Topbar user={{ name: "Sara", roles: [role] }} lang="ar" />);',
    "    expect(screen.getByTestId('topbar-role')).toHaveTextContent(`Sara — ${words}`);",
    "    expect(screen.getAllByTestId('topbar-role')).toHaveLength(1);",
    '    expect(roleCount).toBe(1);',
    '    cleanup();',
    '  }',
    '});',
  ].join('\n'));
  assert.deepEqual(rangeAsserts(good), []);
  assert.deepEqual(nothingChecks(good), []);
});

test('lines that break the brief are found: a range assert, and a toBeNull even beside an exact-text assert', () => {
  const file = 'web/src/components/Topbar.test.tsx';
  const bad = asLines(file, [
    "it('[C2] shows one role line', () => {",
    "  expect(screen.getAllByTestId('topbar-role').length).toBeLessThanOrEqual(1);",
    "  expect(screen.getByTestId('topbar-role')).toHaveTextContent('Sara — معلم');",
    "  expect(screen.queryByTestId('topbar-role-en')).toBeNull();",
    "  expect(screen.queryByText('Teacher')).not.toBeInTheDocument();",
    '});',
  ].join('\n'));
  assert.deepEqual(rangeAsserts(bad).map((l) => l.line), [2]);
  assert.deepEqual(nothingChecks(bad).map((l) => l.line), [4, 5]);
  // The backend form of a range assert is found too.
  assert.deepEqual(rangeAsserts(asLines('Larkspur.Tests/RoleTests.cs', 'Assert.InRange(count, 0, 1);')).map((l) => l.line), [1]);
});
