import './safe-env.mjs';
// 2026-12-20 (Codex attack on PR 117; owner, 1.6.3 items 2 and 4): the long runs wait for a review that really is whole, also
// when they run under another name, and the final check counts every chosen run by what its own log shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as steps from '../scripts/steps.mjs';
import * as sanadTool from '../scripts/sanad.mjs';
import { gateRecords, sessionNotes, unreadReports } from '../scripts/notes.mjs';
import { startRoundRecord } from '../scripts/run-record.mjs';
import { canonicalPath } from '../scripts/project.mjs';
import { openPoints } from '../scripts/open-points.mjs';
import { sessionRuns } from '../scripts/trusted.mjs';

const { fillSpecs, nextLines, otherReports, readFacts, reviewProgress, suiteState, withRoles } = sanadTool;

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r163-last-review-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const PIN = { round: 1, kind: 'full', commit: 'h2', ref: 'refs/sanad/review/t/1' };
const SUITE = 'node /g/evidence.mjs --spec /n/evidence/auto-suite.json', SIDE = 'node /g/evidence.mjs --spec /n/evidence/auto-tests-server.json';
function facts(over = {}) {
  const base = {
    lane: 'big', size: 'big', testsOnly: false, round: 1, stop: 1, base: 'origin/staging', installs: [], switches: {}, quick: null,
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: true }, open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [PIN], lastPin: PIN, pinAtHead: true, reviewReported: false, otherRead: null, unread: [],
    proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] }, checks: { beforeProof: true },
    suite: { done: false, receipt: null, ci: '', mark: 'dotnet test', run: SUITE, runs: [], focused: null, focusedRun: SIDE, focusedRuns: [SIDE] },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h2', restsOn: { ok: true }, promises: { ok: true },
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? { ...base[k], ...v } : v;
  return base;
}
const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'c33e1cb', engine: 'claude', size: 'big', lane: 'big', sides: [{ name: 'server', cwd: '/r', test: 'dotnet test', fixFiles: ['a.cs'] }] };
const round = (f, c = ctx) => steps.roundPlan(c, f);
const ran = (p) => p.lines.map((l) => l.step);

test('[1.6.3 2] the review has not passed while the other engine still reads the large fix, or a failing report is not read', () => {
  const done = facts({ reviewReported: true });
  assert.equal(steps.reviewPassed(done), true);
  assert.equal(steps.reviewPassed(facts({ reviewReported: true, otherRead: false })), false);
  assert.equal(steps.reviewPassed(facts({ reviewReported: true, unread: ['codex-review.md'] })), false);
});

test('[1.6.3 2] two runs of one reviewer never stand for the other engine, or for another seat', () => {
  const at = (m) => new Date(Date.UTC(2026, 11, 20, 10, m)).toISOString();
  const pin = { kind: 'full', at: at(0), seats: ['fresh eyes', 'risk files', 'other engine'] };
  const run = (id, seat, m) => ({ id, seat, launchAt: at(m), doneAt: at(m + 1) });
  const twice = [run('a', 'fresh eyes', 1), run('b', 'fresh eyes', 3), run('c', 'risk files', 1)];
  const have = (reviews, reports = []) => { const r = reviewProgress(pin, reviews, reports, reports); return [r.need, r.have]; };
  assert.deepEqual(have(twice), [3, 2], 'the other engine has not reported');
  assert.deepEqual(have(twice, [Date.parse(at(5))]), [3, 3]);
  assert.deepEqual(have(twice.slice(0, 2), [Date.parse(at(5))]), [3, 2], 'the risk reviewer has not reported');
  // A re-check's runs carry no seat of the pin: with no launch text to read, each own run fills one seat, as before.
  const twoSeats = { kind: 'recheck', at: at(0), seats: ['whole diff', 'risk files'] };
  const re = reviewProgress(twoSeats, [run('a', 're-check', 1), run('b', 're-check', 1)]);
  assert.deepEqual([re.need, re.have], [2, 2]);
  // 2026-12-20 (second Codex read): the launch text names the role, so the whole-diff reviewer twice is one seat.
  const as = (id, role) => ({ ...run(id, 're-check', 1), role });
  assert.equal(reviewProgress(twoSeats, [as('a', 'whole diff'), as('b', 'whole diff')]).have, 1);
  assert.equal(reviewProgress(twoSeats, [as('a', 'whole diff'), as('b', 'risk files')]).have, 2);
  // A notes folder named re-check: both first-round reviewers read as re-checks by the folder's name alone.
  assert.deepEqual(have([as('a', 'fresh eyes'), as('b', 'risk files')], [Date.parse(at(5))]), [3, 3]);
  // No session log (a task run in Codex): four files of its own engine never stand for the other engine.
  const four = ['fresh eyes', 'risk files', 'whole diff', 'other engine'], own = [1, 2, 3, 4].map((m) => Date.parse(at(m)));
  assert.equal(reviewProgress({ ...pin, seats: four }, null, [], own).have, 3);
  assert.equal(reviewProgress({ ...pin, seats: four }, null, [Date.parse(at(5))], [...own.slice(0, 3), Date.parse(at(5))]).have, 4);
});

test('[1.6.3 2] a reviewer\'s role is read from the first sentence of the launch text Sanad wrote, never from a folder name in it', async () => {
  const { launchRole, firstRound } = await import('../scripts/trusted.mjs');
  const { buildRecheckLaunch, wholeDiffPrompt } = await import('../scripts/review-brief.mjs');
  const brief = 'C:/notes/re-check-orders/brief.md';
  assert.deepEqual(launchRole(wholeDiffPrompt(brief)), { role: 'whole diff', recheck: false });
  assert.deepEqual(launchRole(`You are the independent reviewer — FRESH EYES whole-PR review. Read and follow only the brief at ${brief}.`), { role: 'fresh eyes', recheck: false });
  assert.deepEqual(launchRole(`You are the independent reviewer — risk files pass (Pass A). Read ${brief}.`), { role: 'risk files', recheck: false });
  const launch = buildRecheckLaunch({ brief, repo: 'C:/shop', round: 2, risk: { schema: ['a.cs'] }, files: [{ name: 'a.cs' }], base: 'b' });
  const prompts = launch.split('\n').filter((l) => l.startsWith('You are the independent reviewer'));
  assert.deepEqual(prompts.slice(0, 2).map(launchRole), [{ role: 'whole diff', recheck: true }, { role: 'risk files', recheck: true }]);
  assert.deepEqual(launchRole('Look at the code'), { role: '', recheck: false });
  // The final check of the first round stays as strict as it was: a run the scanner calls a re-check fills none of its seats.
  const time = (m) => new Date(Date.UTC(2026, 11, 20, 10, m)).toISOString(), notesDir = 'C:/notes/re-check-orders';
  const seen = (text) => firstRound(['whole diff'], [{ id: 'x', seat: 're-check', launchAt: time(1), doneAt: time(2) }], [], { prompts: new Map([['x', text]]), notesDir }).missing;
  for (const text of [wholeDiffPrompt(`${notesDir}/brief.md`), prompts[0]]) assert.deepEqual(seen(text), ['whole diff']);
  // A folder named FRESH EYES gives every reviewer that name: the launch texts tell them apart.
  const log = path.join(root, 'launches.jsonl'), folder = 'C:/notes/FRESH EYES/brief.md', pin = { at: time(0), kind: 'full', seats: ['fresh eyes', 'risk files'] };
  const texts = { a: `You are the independent reviewer — FRESH EYES whole-PR review. Read ${folder}.`, b: `You are the independent reviewer — risk files pass (Pass A). Read ${folder}.` };
  fs.writeFileSync(log, Object.entries(texts).map(([id, prompt]) => JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'Agent', id, input: { prompt } }] } })).join('\n'));
  const both = ['a', 'b'].map((id) => ({ id, seat: 'fresh eyes', launchAt: time(1), doneAt: time(2) }));
  assert.equal(reviewProgress(pin, withRoles(pin, both, log)).have, 2);
  assert.equal(reviewProgress(pin, withRoles(pin, [both[0], { ...both[0], id: 'c' }], log)).have, 1);
  // Without a session log, a late report of another round is no report of this one.
  const dir = path.join(root, 'late'); fs.mkdirSync(dir);
  for (const name of ['codex-recheck-2.md', 'codex-recheck-1-risk.md', 'codex-bigfix-1.md']) fs.writeFileSync(path.join(dir, name), 'RECOMMEND: PASS\n');
  assert.equal(otherReports(dir, 'codex', true, { round: 2 }).length, 1);
  assert.equal(otherReports(dir, 'codex', true).length, 3);
});

test('[1.6.3 2] a test command that is the whole suite does not run before the last review; one line says how to name a narrower one', () => {
  const same = { suite: { focusedRun: SUITE, focusedRuns: [SUITE] } };
  const wait = /^the tests and the proof of server wait for the last review: its test command is the whole suite \(dotnet test\)\. To run them now, name the command of the changed test files: node \/g\/sanad\.mjs start --repo \/r --notes \/n --side server -- <test command for the changed test files>$/;
  for (const lane of ['big', 'small']) {
    const c = { ...ctx, lane, size: lane };
    const p = round(facts({ lane, size: lane, ...same }), c);
    assert.deepEqual(ran(p), [], `${lane}: ${JSON.stringify(p.lines)}`);
    assert.ok(p.waits.some((w) => wait.test(w)), `${lane}: ${p.waits.join('\n')}`);
    const shown = steps.render(steps.due(facts({ lane, size: lane, ...same })), c, facts({ lane, size: lane, ...same })).join('\n');
    assert.doesNotMatch(shown, /red-proof\.mjs/, lane);
    assert.match(shown, /the tests and the proof of server wait for the last review/, lane);
  }
  // A narrower command runs beside the review, as before.
  assert.deepEqual(ran(round(facts())), ['red check', 'tests']);
  // After the last review everything runs: the proof first, and the suite's command once.
  // 2026-12-22 (third read of 1.6.5): it is named the suite, not the tests: under that name it was no partner of the proof, so
  // the two ran one after the other. It is still one run of one command.
  const passed = facts({ ...same, reviewReported: true });
  assert.deepEqual(ran(round(passed)), ['proof', 'suite']);
  assert.equal(round(passed).lines.filter((l) => l.text === SUITE).length, 1);
  assert.deepEqual(round(passed).waits, []);
  // That command is the suite's run too: the line that says which tests, and why, is said when the round starts it.
  const why = 'TESTS CHOSEN: the whole suite — src/Shop/Data/OrderRepository.cs is data access';
  assert.deepEqual(round(facts({ ...same, reviewReported: true, suite: { ...same.suite, choice: why } })).says, [why]);
  // 2026-12-20 (second Codex read): a fix whose notes are open runs no whole suite either. Its "fixed" answer needs a
  // passing test after the fix, so the line says how to name a narrower command; a narrower one runs at once.
  const bug = { n: 1, kind: 'Bug', text: 'x' }, old = { ...PIN, commit: 'h1' };
  const fix = { pins: [old], lastPin: old, pinAtHead: false, notes: { known: true, all: [bug], open: [bug] } };
  const held = round(facts({ ...same, ...fix }));
  assert.deepEqual(ran(held), []);
  assert.ok(held.waits.some((w) => wait.test(w)), held.waits.join('\n'));
  const fixFacts = facts({ ...same, ...fix }), printed = steps.render(steps.due(fixFacts), ctx, fixFacts).filter((l) => wait.test(l.replace(/^(?:WAITS: | {2})/, '')));
  assert.equal(printed.length, 1, `next says the wait once: ${printed.join('\n')}`);
  assert.deepEqual(ran(round(facts(fix))), ['tests']);
  // The fix's own fast check keeps a side that cannot be narrowed whole: never when that is the suite.
  const fast = round(facts({ ...fix, suite: { focusedRun: SUITE, focusedRuns: [SUITE, SIDE], fastRuns: [SUITE, 'node /g/evidence.mjs --spec /n/evidence/fast-web.json'] } }));
  assert.deepEqual(fast.lines.filter((l) => l.step === 'tests').map((l) => l.text), ['node /g/evidence.mjs --spec /n/evidence/fast-web.json']);
  // The same suite with an option that picks no test (--no-restore) is the whole suite too (sanad.mjs wholeSides).
  const option = facts({ suite: { wholeSides: [true] } });
  assert.deepEqual(ran(round(option)), []);
  // Left to CI, the step does not print it as "the focused tests" either.
  const ci = facts({ ...same, lane: 'small', size: 'small', lastPin: { ...PIN, kind: 'recheck' }, suite: { ...same.suite, ci: 'the PR checks' } });
  const shown = steps.render(steps.due(ci), { ...ctx, lane: 'small', size: 'small' }, ci).join('\n');
  assert.doesNotMatch(shown, /the focused tests, once/, shown);
  // Nor does any other printed step offer it: the proof of a re-check beside a suite left to CI, the run before the commit.
  const recheck = facts({ ...same, lastPin: { ...PIN, kind: 'recheck' }, has: { breaks: false }, lane: 'small', size: 'small', suite: { ...same.suite, done: true, ci: 'the PR checks' } });
  const uncommitted = facts({ ...same, pins: [], lastPin: null, pinAtHead: false, git: { ahead: 0, clean: false, changed: true } });
  for (const f of [recheck, uncommitted]) {
    const lines = steps.render(steps.due(f), { ...ctx, lane: f.lane, size: f.size }, f);
    assert.deepEqual(lines.filter((l) => /^ +\$ .*dotnet test/.test(l)), [], lines.join('\n'));
    assert.ok(lines.some((l) => wait.test(l.replace(/^(?:WAITS: | {2})/, ''))), lines.join('\n'));
  }
});

test('[1.6.3 1] a failing report whose notes are not settled is named as the step to do, and the round waits for it', () => {
  const said = 'codex-bigfix-1.md fails the change and its notes are not read in this session: read the file, then answer each note';
  const f = facts({ reviewReported: true, unread: [said] });
  assert.ok(steps.due(f).some((s) => s.id === 'notes'));
  assert.ok(steps.render(steps.due(f), ctx, f).join('\n').includes(`the report ${said}`));
  const p = round(f);
  assert.deepEqual(ran(p), []);
  assert.deepEqual(p.waits, [`the round waits: the report ${said}`]);
});

test('[1.6.3 4] a change that needs no test of the suite never starts the whole suite; its side\'s own tests run', () => {
  const none = 'TESTS CHOSEN: none of this suite — only pages changed';
  const f = facts({ reviewReported: true, proof: { done: true }, suite: { none: true, choice: none } });
  assert.deepEqual(round(f).lines.filter((l) => /evidence/.test(l.text)).map((l) => l.text), [SIDE]);
  const shown = steps.render(steps.due(f), ctx, f).join('\n');
  assert.doesNotMatch(shown, /auto-suite\.json|the full suite, once/, shown);
  assert.ok(shown.includes(none), shown);
});

test('[1.6.3 4] the chosen tests passed: no step asks for the suite again; a suite the round starts says which tests and why', () => {
  const gate = steps.STEPS.find((s) => s.id === 'gate');
  const line = 'TESTS CHOSEN: only the tests that cover the change — 2 test class(es) cover the changed code and its callers; no shared or risky file changed';
  const quick = facts({ quick: { words: 'go quick' }, suite: { done: true, covered: true, choice: line } });
  const shown = gate.lines(ctx, quick).map((l) => l.text).join('\n');
  assert.doesNotMatch(shown, /auto-suite\.json|the full suite, once/, shown);
  assert.match(shown, /^the suite's tests passed on this tree: TESTS CHOSEN: only the tests that cover the change/m);
  const why = 'TESTS CHOSEN: the whole suite — src/Shop/Data/OrderRepository.cs is data access';
  const p = round(facts({ reviewReported: true, proof: { done: true }, suite: { choice: why, focused: { runId: 'r' } } }));
  assert.ok(ran(p).includes('suite'), JSON.stringify(p));
  assert.deepEqual(p.says, [why]);
  // Beside chosen tests, the line on CI does not say that the full suite runs.
  const some = facts({ reviewReported: true, suite: { runs: ['node /g/evidence.mjs --spec /n/evidence/suite-a.json'], choice: line, ciAnswer: { line: 'CI: the full suite runs here once — the owner said no (x)' } } });
  const step = gate.lines(ctx, some).map((l) => l.text).join('\n');
  assert.match(step, /^CI: the suite runs here, only the tests the change needs — the owner said no \(x\)$/m, step);
});

// The gate's own reading (notes.mjs gateRecords) on a real repository, its receipts in the notes folder and in the session.
const GATE = path.join(import.meta.dirname, '..', 'scripts').replace(/\\/g, '/');
const fwd = (x) => x.replace(/\\/g, '/');
function gateCase(name, commits) {
  const dir = path.join(root, name), repo = path.join(dir, 'repo'), notes = path.join(dir, 'notes');
  fs.mkdirSync(path.join(notes, 'evidence'), { recursive: true });
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  write('src/Shop/Price.cs', 'namespace Shop;\npublic class Price\n{\n    public int Total() => 1;\n}\n');
  write('tests/Shop.Tests/PriceTests.cs', 'using Shop;\nusing Xunit;\npublic class PriceTests\n{\n    [Fact]\n    public void One() => Assert.Equal(1, new Price().Total());\n}\n');
  git('init', '-q', '-b', 'base'); git('config', 'core.autocrlf', 'false'); git('add', '-A'); git('commit', '-qm', 'base'); git('switch', '-qc', 'task');
  const trees = commits.map((files) => { for (const [f, text] of Object.entries(files)) write(f, text); git('add', '-A'); git('commit', '-qm', 'change'); return git('rev-parse', 'HEAD^{tree}'); });
  fs.writeFileSync(path.join(notes, 'task.json'), JSON.stringify({ version: 1, repo, top: canonicalPath(repo), base: 'base', suite: 'dotnet test', sides: [{ name: 'server', cwd: '', testCommand: ['dotnet', 'test', 'tests/Shop.Tests'], fixFiles: ['src/Shop/Price.cs'] }] }));
  fs.writeFileSync(path.join(notes, 'size.txt'), 'medium\n');
  fs.writeFileSync(path.join(notes, 'quick.json'), JSON.stringify({ words: 'go quick', at: new Date().toISOString() }));
  let k = 0;
  const receipt = (tree, args, passed, status = 'passed') => {
    const runId = `r-${++k}`, stdout = path.join(dir, `${runId}.log`), at = new Date(Date.now() - 60000 + k * 1000).toISOString();
    fs.writeFileSync(stdout, `${status === 'passed' ? 'Passed' : 'Failed'}!  - Failed:     ${status === 'passed' ? 0 : 1}, Passed:     ${passed}, Skipped:     0, Total:     ${passed + (status === 'passed' ? 0 : 1)}, Duration: 1 ms - Shop.Tests.dll (net8.0)\n`);
    const rec = { runId, status, nativeExitCode: status === 'passed' ? 0 : 1, executable: 'dotnet', args, cwd: repo, stdout, startedAt: at, endedAt: at, source: { treeBefore: tree, treeAfter: tree } };
    fs.mkdirSync(path.join(notes, 'evidence', `check-${runId}`)); fs.writeFileSync(path.join(notes, 'evidence', `check-${runId}`, 'metadata.json'), JSON.stringify(rec));
    return rec;
  };
  const call = (rec) => ({ id: `e-${rec.runId}`, at: rec.endedAt, command: `node ${GATE}/evidence.mjs --spec ${fwd(notes)}/s.json`, output: `CHECK_COMPLETED ${JSON.stringify(rec)}\n` });
  const pass = (rec) => ({ toplevel: fwd(repo), treeBefore: rec.source.treeBefore, treeAfter: rec.source.treeAfter, cwd: fwd(repo) });
  const gate = async (runs, passing) => (await gateRecords({ repo, notes, runs, sizedNow: 'medium', reviewStore: { identity: () => 'dir:x', load: () => [] } }, { transcript: 'x.jsonl', scan: { passingReceipts: passing } })).tests;
  return { repo, notes, trees, receipt, call, pass, gate };
}
const PRICE = (n) => ({ 'src/Shop/Price.cs': `namespace Shop;\npublic class Price\n{\n    public int Total() => ${n} - ${n - 1};\n}\n` });

test('[1.6.3 4] the final check adds up the counts of every chosen run, and refuses them after a whole run that failed', async () => {
  const c = gateCase('counts', [{ 'src/Shop/Data/PriceStore.cs': 'namespace Shop.Data;\npublic class PriceStore\n{\n    public int Count() => 0;\n}\n' }, PRICE(5)]);
  const [first, last] = c.trees;
  const whole = c.receipt(first, ['test'], 5), chosen = c.receipt(last, CHOSEN, 1);
  const runs = [c.call(whole), c.call(chosen)], passing = [c.pass(whole), c.pass(chosen)];
  const ok = await c.gate(runs, passing);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  // The live try: the closing command ran in the same call as the wait for the background round, so the session did not show
  // that run's end yet, and the line sent the builder to run the whole suite. It says to ask again in a new call.
  const early = await c.gate([], []);
  assert.equal(early.ok, false);
  assert.match(early.why, /the chosen tests passed and their run is saved, but the session does not show its end yet .*run this command again in a new call.* never the whole suite/);
  assert.doesNotMatch(early.why, /run it once, alone/);
  assert.deepEqual(ok.count, { passed: 6, failed: 0, total: 6 });
  // The whole suite then fails on this very code: the chosen run no longer covers it.
  const failed = c.receipt(last, ['test'], 4, 'failed');
  const no = await c.gate([...runs, c.call(failed)], passing);
  assert.equal(no.ok, false, JSON.stringify(no));
  assert.match(no.why, /^no passing receipt of `dotnet test`/);
});

// 2026-12-20 (second Codex read of PR 117).
test('[1.6.3 4] a whole run that failed on this very code blocks, though a whole run of another code passed later', async () => {
  const c = gateCase('failed-here', [{ 'docs/a.md': 'words\n' }, PRICE(5)]);
  const [first, last] = c.trees;
  const failed = c.receipt(last, ['test'], 4, 'failed'), other = c.receipt(first, ['test'], 5), chosen = c.receipt(last, CHOSEN, 1);
  const got = await c.gate([failed, other, chosen].map(c.call), [c.pass(other), c.pass(chosen)]);
  assert.equal(got.ok, false, JSON.stringify(got));
});

test('[1.6.3 4] the newest result of a command on one code decides: a chosen run that then failed is due again', () => {
  const c = gateCase('again', [PRICE(5)]);
  c.receipt(c.trees[0], CHOSEN, 1);
  const facts = () => readFacts({ repo: c.repo, notes: c.notes }).suite;
  assert.equal(facts().covered, true);
  c.receipt(c.trees[0], CHOSEN, 0, 'failed');
  const now = facts();
  assert.equal(now.covered, false);
  assert.deepEqual(now.chosen, [['dotnet', ...CHOSEN]]);
  // The same for a side's own tests.
  c.receipt(c.trees[0], ['test', 'tests/Shop.Tests'], 3);
  assert.ok(facts().focused);
  c.receipt(c.trees[0], ['test', 'tests/Shop.Tests'], 0, 'failed');
  assert.equal(facts().focused, null);
  // `dotnet` and `dotnet.exe` are one command.
  const d = gateCase('again-exe', [PRICE(5)]);
  d.receipt(d.trees[0], CHOSEN, 1);
  const late = d.receipt(d.trees[0], CHOSEN, 0, 'failed');
  fs.writeFileSync(path.join(d.notes, 'evidence', `check-${late.runId}`, 'metadata.json'), JSON.stringify({ ...late, executable: 'dotnet.exe' }));
  assert.equal(readFacts({ repo: d.repo, notes: d.notes }).suite.covered, false);
});

test('[1.6.3 4] a whole run that failed and was saved elsewhere blocks, as the session shows it; a whole run with no test is none', async () => {
  const c = gateCase('elsewhere', [PRICE(5)]), tree = c.trees[0];
  const chosen = c.receipt(tree, CHOSEN, 1), failed = c.receipt(tree, ['test'], 4, 'failed');
  fs.rmSync(path.join(c.notes, 'evidence', `check-${failed.runId}`), { recursive: true });
  assert.equal((await c.gate([c.call(chosen)], [c.pass(chosen)])).ok, true);
  assert.equal((await c.gate([chosen, failed].map(c.call), [c.pass(chosen)])).ok, false);
  const e = gateCase('no-test', [PRICE(5)]), empty = e.receipt(e.trees[0], ['test'], 0);
  fs.writeFileSync(empty.stdout, 'No test is available in Shop.Tests.dll. Make sure that test discoverer & executors are registered.\n');
  assert.equal(readFacts({ repo: e.repo, notes: e.notes }).suite.done, false);
  assert.equal((await e.gate([e.call(empty)], [e.pass(empty)])).ok, false);
});

// 2026-12-20 (the live try of 1.6.3): the host writes a sentence after the output path ("….output. You will be notified …"). Its
// full stop was read into the path, so no background run was ever counted and the chosen tests ran again as the whole suite.
test('[1.6.3 2] a run in the background counts when the host\'s message goes on after the output path, also with a space in it', () => {
  const dir = path.join(root, 'back ground'); fs.mkdirSync(dir);
  for (const after of ['', '. You will be notified when it completes. To check interim output, use Read on that file path.']) {
    const file = path.join(dir, 'b1.output'), log = path.join(dir, `log${after.length}.jsonl`), row = (type, content, more = {}) => JSON.stringify({ type, timestamp: '2026-12-20T07:36:02Z', message: { role: type, content }, ...more });
    fs.writeFileSync(file, 'RUN STEP 1 (suite): exit 0\n');
    const note = `<task-notification>\n<task-id>b1</task-id>\n<output-file>${file}</output-file>\n<status>completed</status>\n<summary>Background command "x" completed (exit code 0)</summary>\n</task-notification>`;
    fs.writeFileSync(log, [row('assistant', [{ type: 'tool_use', id: 'r1', name: 'Bash', input: { command: 'node sanad.mjs round' } }]),
      row('user', [{ type: 'tool_result', tool_use_id: 'r1', content: `Command running in background with ID: b1. Output is being written to: ${file}${after}` }], { toolUseResult: { backgroundTaskId: 'b1' } }),
      JSON.stringify({ type: 'attachment', timestamp: '2026-12-20T07:36:17Z', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: note } })].join('\n'));
    assert.deepEqual(sessionRuns(log).map((r) => [r.command, r.output]), [['node sanad.mjs round', 'RUN STEP 1 (suite): exit 0\n']], after);
  }
});

test('[1.6.3 2] the suite\'s command and a side\'s are the same run when only options that pick no test differ, on either side', () => {
  const c = gateCase('options', [PRICE(5)]), file = path.join(c.notes, 'task.json'), task = JSON.parse(fs.readFileSync(file, 'utf8'));
  const whole = (suite, words) => {
    fs.writeFileSync(file, JSON.stringify({ ...task, suite, sides: [{ ...task.sides[0], testCommand: words }] }));
    return readFacts({ repo: c.repo, notes: c.notes }).suite.wholeSides;
  };
  assert.deepEqual(whole('dotnet test', ['dotnet', 'test', '--no-restore', '-c', 'Release']), [true]);
  assert.deepEqual(whole('dotnet test --no-restore', ['dotnet', 'test']), [true]);
  assert.deepEqual(whole('dotnet test --no-restore', ['dotnet', 'test', 'tests/Shop.Tests']), [false]);
  // The live try: the same project named from another folder, or by its own folder, is the same run; another project is not.
  const from = (cwd, suite, words) => {
    fs.writeFileSync(file, JSON.stringify({ ...task, suite, sides: [{ ...task.sides[0], cwd: path.join(c.repo, cwd), testCommand: words }] }));
    return readFacts({ repo: c.repo, notes: c.notes }).suite.wholeSides;
  };
  for (const d of ['tests/Shop.Tests', 'tests/Web.Tests']) { fs.mkdirSync(path.join(c.repo, d), { recursive: true }); fs.writeFileSync(path.join(c.repo, d, `${path.basename(d)}.csproj`), '<Project />'); }
  const SUITE_PROJECT = 'dotnet test tests/Shop.Tests/Shop.Tests.csproj';
  assert.deepEqual(from('tests', SUITE_PROJECT, ['dotnet', 'test', 'Shop.Tests/Shop.Tests.csproj']), [true]);
  assert.deepEqual(from('tests', SUITE_PROJECT, ['dotnet', 'test', 'Shop.Tests', '--no-build']), [true]);
  assert.deepEqual(from('tests/Shop.Tests', SUITE_PROJECT, ['dotnet', 'test']), [true]);
  assert.deepEqual(from('tests', SUITE_PROJECT, ['dotnet', 'test', 'Web.Tests/Web.Tests.csproj']), [false]);
  // 2026-12-20 (the live try of 1.6.3): no suite was named, so the only test project ran whole beside the reviews. A command
  // that may be the whole suite waits too; one that picks its tests does not.
  assert.deepEqual(whole('', ['dotnet', 'test', 'tests/Shop.Tests']), [true]);
  for (const words of [['dotnet', 'test', '--filter', 'FullyQualifiedName~Price'], ['node', '--test', 'src/price.test.mjs'], ['npx', 'vitest', 'run', '-t', 'price']]) assert.deepEqual(whole('', words), [false], words.join(' '));
  const unnamed = facts({ suite: { mark: '', run: '', wholeSides: [true] } });
  assert.deepEqual(ran(round(unnamed)), []);
  assert.ok(round(unnamed).waits.some((w) => /^the tests and the proof of server wait for the last review: no suite command is named, so its test command \(dotnet test\) may be the whole suite\. To run them now, name the suite: node \/g\/sanad\.mjs start --repo \/r --notes \/n --suite "<the full suite command>"/.test(w)), round(unnamed).waits.join('\n'));
  assert.deepEqual(ran(round(facts({ reviewReported: true, suite: { mark: '', run: '', wholeSides: [true] } }))).includes('proof'), true);
});

test('[1.6.3 4] a change no test of the suite reads has no chosen run, and says so; one line tells where the suite runs', () => {
  const c = gateCase('none', [{ 'docs/a.md': 'words\n' }]);
  execFileSync('git', ['config', 'sanad.suiteInCi', 'no'], { cwd: c.repo });
  const f = readFacts({ repo: c.repo, notes: c.notes });
  assert.deepEqual([f.suite.none, f.suite.chosen, f.suite.done], [true, [], false]);
  const p = gateCase('one-line', [PRICE(5)]);
  execFileSync('git', ['config', 'sanad.suiteInCi', 'no'], { cwd: p.repo });
  const said = nextLines(fillSpecs(readFacts({ repo: p.repo, notes: p.notes })), { identity: false }).filter((l) => /\bCI: the (?:full )?suite runs here/.test(l));
  assert.equal(said.length, 1, said.join('\n'));
  assert.match(said[0], /only the tests the change needs/);
  // The chosen tests passed: the line still does not announce the full suite.
  p.receipt(p.trees[0], CHOSEN, 1);
  const after = nextLines(fillSpecs(readFacts({ repo: p.repo, notes: p.notes })), { identity: false });
  assert.deepEqual(after.filter((l) => /the full suite runs here/.test(l)), []);
});

test('[1.6.3 1] a bug a later report finds again is open again, though its first note was answered as fixed', () => {
  const dir = path.join(root, 'again-notes'), file = path.join(dir, 'codex-bigfix-2.md');
  fs.mkdirSync(dir);
  fs.writeFileSync(file, 'RECOMMEND: FAIL\n\nNOTES:\nBug | src/list.mjs:1 | an order saved twice | one of the two is lost\nEND NOTES\n\nNOT VERIFIED: none\n');
  const [note] = sessionNotes({ reports: [file] });
  const list = (state) => unreadReports(dir, 0, [{ ...note, state }]);
  assert.deepEqual(list('open'), []);
  assert.deepEqual(list('user'), [], 'a note the owner decided stays decided');
  assert.deepEqual(list('fixed'), ['codex-bigfix-2.md finds again what was answered as fixed: fix it, then the re-check reads it again']);
  const notRead = ['codex-bigfix-2.md fails the change and its notes are not read in this session: read the file, then answer each note'];
  assert.deepEqual(unreadReports(dir, 0, []), notRead);
  // Two findings that start with the same 300 characters are two findings.
  const long = (end) => `RECOMMEND: FAIL\n\nNOTES:\nBug | src/list.mjs:1 | ${'an order saved twice '.repeat(20)}| ${end}\nEND NOTES\n\nNOT VERIFIED: none\n`;
  fs.writeFileSync(file, long('one of the two is lost'));
  const [known] = sessionNotes({ reports: [file] });
  fs.writeFileSync(file, long('the price is wrong'));
  assert.deepEqual(unreadReports(dir, 0, [{ ...known, state: 'user' }]), notRead);
  // "go quick" skips the reviews, never a failing report that is there.
  const quick = openPoints({ git: { clean: true, headTree: 't' }, notesDir: dir, notes: { known: true, open: [] }, quick: { words: 'go quick' }, unread: notRead });
  assert.deepEqual(quick.run, notRead.map((x) => `the report ${x}`));
});

test('[1.6.3 4] a side\'s own run that only a round record holds counts in the final check, as it does in ready', async () => {
  const c = gateCase('side', [{ 'docs/a.md': 'words\n' }]);
  const side = c.receipt(c.trees[0], ['test', 'tests/Shop.Tests'], 3);
  process.env.SANAD_STATE_DIR = path.join(root, 'side', 'state');
  const t0 = Date.now() - 1000;
  startRoundRecord({ argv: ['round', '--repo', c.repo, '--notes', c.notes], top: c.repo, tree: () => c.trees[0] })(0, [`CHECK_COMPLETED ${JSON.stringify(side)}`]);
  const round = { id: 'r9', launchAt: new Date(t0 - 1000).toISOString(), at: new Date(Date.now() + 2000).toISOString(), output: 'round exit 0\n', command: `node ${GATE}/sanad.mjs round --repo ${fwd(c.repo)} --notes ${fwd(c.notes)} > ${fwd(c.notes)}/round.log 2>&1` };
  const got = await c.gate([round], [c.pass(side)]);
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.count, { passed: 3, failed: 0, total: 3 });
  assert.equal((await c.gate([], [c.pass(side)])).ok, false, 'no round call in the session: the record alone counts for nothing');
});

// One C# shop of two classes, and a change of the price: its chosen run names PriceTests.
let n = 0;
function shop() {
  const top = path.join(root, `shop-${++n}`);
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(top, f)), { recursive: true }); fs.writeFileSync(path.join(top, f), text); };
  const git = (...a) => execFileSync('git', a, { cwd: top, encoding: 'utf8', windowsHide: true }).trim();
  write('src/Shop/Price.cs', 'namespace Shop;\npublic class Price\n{\n    public int Total() => 1;\n}\n');
  write('tests/Shop.Tests/PriceTests.cs', 'using Shop;\nusing Xunit;\npublic class PriceTests\n{\n    [Fact]\n    public void One() => Assert.Equal(1, new Price().Total());\n}\n');
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('add', '-A'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'task'); write('src/Shop/Price.cs', 'namespace Shop;\npublic class Price\n{\n    public int Total() => 0 + 1;\n}\n');
  git('commit', '-qam', 'change');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const receipt = (runId, args, log, status = 'passed') => {
    const stdout = path.join(top, '..', `${runId}-${n}.log`);
    fs.writeFileSync(stdout, log);
    return { runId, status, executable: 'dotnet', args, cwd: top, stdout, source: { treeBefore: tree, treeAfter: tree }, startedAt: new Date().toISOString() };
  };
  const state = (receipts, extra = {}) => suiteState({ top, task: {}, mark: 'dotnet test', base, tree, receipts, ...extra });
  return { receipt, state };
}
const CHOSEN = ['test', '--filter', 'FullyQualifiedName~PriceTests'];
const PASSED = 'Passed!  - Failed:     0, Passed:     1, Skipped:     0, Total:     1, Duration: 1 ms - Shop.Tests.dll (net8.0)\n';
delete process.env.SANAD_PROJECTS_DIR;   // the gate reads no log the caller chose

test('[1.6.3 4] a chosen run that ran no test covers nothing, and stays due', () => {
  const s = shop();
  assert.equal(s.state([s.receipt('ran', CHOSEN, PASSED)]).done, true);
  for (const [what, log] of [['no test matches', 'No test matches the given testcase filter `FullyQualifiedName~PriceTests` in Shop.Tests.dll\n'],
    ['every test skipped', 'Passed!  - Failed:     0, Passed:     0, Skipped:     1, Total:     1, Duration: 1 ms - Shop.Tests.dll (net8.0)\n']]) {
    const got = s.state([s.receipt('empty', CHOSEN, log)]);
    assert.equal(got.done, false, what);
    assert.deepEqual(got.due, [['dotnet', ...CHOSEN]], what);
    // Nor does a whole run that ran none (second Codex read).
    assert.equal(s.state([s.receipt('whole-empty', ['test'], log)]).done, false, what);
  }
});

test('[1.6.3 4] after a whole run that failed, only a whole run that passes covers the suite', () => {
  const s = shop();
  const chosen = s.receipt('chosen', CHOSEN, PASSED);
  const got = s.state([chosen], { broken: true });
  assert.equal(got.done, false);
  assert.deepEqual(got.due, [['dotnet', 'test']]);
  assert.equal(got.line, 'TESTS CHOSEN: the whole suite — its last whole run failed, so only a whole run that passes clears that');
  assert.equal(s.state([chosen, s.receipt('whole', ['test'], PASSED)], { broken: true }).done, true);
});
