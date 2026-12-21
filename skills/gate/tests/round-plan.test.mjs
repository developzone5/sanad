// 2026-12-02 (owner, test 7 problem 4): the round's routine commands are the whole round's, in order, and the tool writes
// the test specs. 2026-12-07 (owner, speed part 1, tasks 1 and 2): they run in one shell job, `sanad.mjs round`, that the
// main session starts itself in the background; no worker agent runs them. roundPlan gives each batch of that job.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const gate = (process.env.SANAD_GATE_SCRIPTS || path.join(here, '..', 'scripts'));
const load = (name) => import(pathToFileURL(path.join(gate, name)).href);
const steps = await load('steps.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'round-plan-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
// The sync line sanad.mjs reads into the facts: the plugin's own remote-sync.sh, by its real path (2026-12-10, plugin PR).
const pluginRoot = path.resolve(here, '..', '..', '..').replace(/\\/g, '/');
const SYNC = `cd /r && bash ${pluginRoot}/scripts/remote/remote-sync.sh`;

function facts(over = {}) {
  const base = {
    lane: 'small', size: 'small', testsOnly: false, round: 0, stop: 1, base: 'origin/staging', installs: [],
    switches: { testsOnlyLane: false, designChoice: false, remoteHost: 'pc2' },
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: false },
    open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false, reviewReported: false,
    proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] },
    checks: { beforeProof: false },
    suite: { done: true, receipt: null, ci: "the PR's own checks", mark: '', focused: null, focusedRun: 'node /g/evidence.mjs --spec /n/evidence/auto-tests-page.json', focusedRuns: ['node /g/evidence.mjs --spec /n/evidence/auto-tests-page.json'], sync: SYNC },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h2',
    // 2026-12-16 (Codex review PR 113, family 22): the plan stop passed (rests-on.mjs and promises.mjs ok records); the
    // two steps are done only by these records now, never by a commit.
    restsOn: { ok: true }, promises: { ok: true },
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? { ...base[k], ...v } : v;
  return base;
}
const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'c33e1cb', engine: 'claude', size: 'small', lane: 'small', sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }] };
const plan = (f, c = ctx) => steps.roundPlan(c, f);
const tools = (f, c = ctx) => plan(f, c).lines.map((l) => (/(\w[\w-]*)\.(?:mjs|sh)/.exec(l.text) || [, l.text.replace(/^cd \S+ && /, '')])[1] + (/--before-proof/.test(l.text) ? ' before' : ''));
const pinned = { round: 1, kind: 'full', commit: 'h2', ref: 'refs/sanad/review/t/1' };

// 2026-12-12 (owner, PR 2 item 1, D1): the checks before the proof no longer come before the review brief; they start
// together with the proof and the tests once the reviews are launched. The places check still comes first.
test('an open place does not empty the round: the places check comes first, then the review brief', () => {
  assert.deepEqual(tools(facts({ open: { places: 30 }, installs: [{ dir: '/r/web', command: 'npm ci' }] })), ['npm ci', 'places', 'review-brief']);
});

test('the round is there while the builder reads its own diff, and next names it in one ROUND line with no worker', () => {
  assert.deepEqual(tools(facts({ selfRead: '' })), ['places', 'pre-review before']);
  const shown = steps.render(steps.due(facts({ selfRead: '' })), ctx, facts({ selfRead: '' })).join('\n');
  assert.match(shown, /^STEP self-read[\s\S]*^ROUND: 2 routine command\(s\) are due; .*start node \/g\/sanad\.mjs round --repo \/r --notes \/n once, as a background shell job \(run_in_background\)/m);
  assert.doesNotMatch(shown, /^WORKER:|chores\.mjs|sonnet-worker/m);
});

test('after the checks: the review brief and a pause, so the reviews start beside the proof', () => {
  const p = plan(facts({ checks: { beforeProof: true } }));
  assert.deepEqual(p.lines.map((l) => l.step), ['review']);
  assert.match(p.lines[0].text, /review-brief\.mjs --pin /);
  assert.match(p.pause, /^launch every line of \/n\/launch\.md in one message, and in that same message start this round again in the background: node \/g\/sanad\.mjs round --repo \/r --notes \/n$/);
});

test('once the review reads this commit: the proof, the new tests through the evidence helper and the full checks', () => {
  const f = facts({ checks: { beforeProof: true }, pins: [pinned], lastPin: pinned, pinAtHead: true });
  // 2026-12-12 (owner, PR 2 item 1, D1): the proof and the tests start together; the full checks read the proof's result,
  // so they come in the next batch, once the proof is done.
  assert.deepEqual(tools(f), ['red-proof', 'remote-sync', 'evidence']);
  assert.equal(plan(f).pause, '');
  assert.deepEqual(tools({ ...f, proof: { ...f.proof, done: true } }), ['remote-sync', 'evidence', 'pre-review']);
});

test('task 3: a whole run that passed on this tree is not run again', () => {
  const f = facts({ checks: { beforeProof: true, full: true }, proof: { done: true }, pins: [pinned], lastPin: pinned, pinAtHead: true, suite: { focused: { runId: 'r' } } });
  assert.deepEqual(tools(f), []);
});

test('the packages of a new work tree come first, beside the reading', () => {
  assert.deepEqual(tools(facts({ has: { lines: false }, git: { ahead: 0 }, installs: [{ dir: '/r/web', command: 'npm ci' }] }))[0], 'npm ci');
});

test('nothing runs that cannot pass yet: an open note, uncommitted work, a missing break plan or test command', () => {
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' };
  const bug = { n: 1, kind: 'Bug', text: 'x' };
  assert.deepEqual(tools(facts({ checks: { beforeProof: true }, pins: [pin], lastPin: pin, notes: { known: true, all: [bug], open: [bug] } })), ['remote-sync', 'evidence'], 'a fixed answer needs a passing test after the fix');
  assert.deepEqual(tools(facts({ checks: { beforeProof: true }, pins: [pinned], lastPin: pinned, pinAtHead: true, reviewReported: true, notes: { known: true, all: [bug], open: [bug] } })), []);
  assert.deepEqual(tools(facts({ git: { clean: false, tree: '' } })), []);
  // 2026-12-19 (owner, 1.6.3 item 2): with no break plan made, only the red check runs (no break); after the last review the
  // whole proof waits for that plan.
  const red = plan(facts({ lane: 'big', checks: { beforeProof: true }, pins: [pinned], lastPin: pinned, pinAtHead: true })).lines.filter((l) => /red-proof|pre-review\.mjs/.test(l.text));
  assert.deepEqual(red.map((l) => l.step), ['red check']);
  assert.match(red[0].text, /--red-check/);
  assert.doesNotMatch(red[0].text, /--breaks/);
  assert.deepEqual(tools(facts({ lane: 'big', checks: { beforeProof: true }, pins: [pinned], lastPin: pinned, pinAtHead: true, reviewReported: true })).filter((t) => /red-proof|^pre-review$/.test(t)), []);
  assert.ok(!tools(facts(), { ...ctx, sides: [] }).includes('pre-review before'));
});

test('the tool writes the test spec itself: for the test machine when there is one, else with the pinned Node here', async () => {
  const { specFor, writeSpec } = await load('specs.mjs');
  const words = ['node', 'node_modules/vitest/vitest.mjs', 'run', 'src/a.test.tsx'];
  const at = { words, cwd: root + '/web', top: root, outputRoot: root + '/notes/evidence' };
  const there = specFor({ ...at, machine: { host: 'pc2', repo: 'C:/Users/M/App' } });
  assert.equal(there.args.at(-1), 'cd /d C:\\Users\\M\\App\\web && node node_modules/vitest/vitest.mjs run src/a.test.tsx');
  assert.equal(there.args.at(-2), 'pc2');
  const mine = specFor({ ...at, node: 'C:\\tools\\node.exe' });
  assert.deepEqual([mine.executable, mine.args], ['C:/tools/node.exe', words.slice(1)]);
  const file = writeSpec(root + '/notes/evidence', 'tests-page', mine);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), mine);
});

test('next of a real task names the round, and the round\'s test spec is on disk', () => {
  const repo = root + '/repo', notes = root + '/tasknotes';
  fs.mkdirSync(repo + '/src', { recursive: true }); fs.mkdirSync(notes, { recursive: true });
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@e.x', ...a], { encoding: 'utf8', windowsHide: true });
  execFileSync('git', ['init', '-q', '-b', 'staging', repo]);
  for (const k of ['sanad.remoteHost', 'sanad.remoteRepo']) git('config', k, '');
  fs.writeFileSync(repo + '/src/a.mjs', 'export const a = 1;\n'); git('add', '-A'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/staging', 'HEAD'); git('switch', '-qc', 'feat/x');
  fs.writeFileSync(repo + '/src/a.mjs', 'export const a = 2;\n'); fs.writeFileSync(repo + '/src/a.test.mjs', "import test from 'node:test';\ntest('[C1] a', () => {});\n"); git('add', '-A'); git('commit', '-qm', 'fix: a');
  for (const [n, t] of [['ticket.md', 'a is 2'], ['lines.md', 'T1: a is 2\n'], ['places.md', 'P1 src/a.mjs:1 →\n'], ['siblings.md', ''], ['check.md', '[T1] a is 2\n'], ['size.txt', 'small\n']]) fs.writeFileSync(notes + '/' + n, t);
  const env = { ...process.env, SANAD_STATE_DIR: root + '/state' };
  const run = (tool, ...a) => execFileSync(process.execPath, [path.join(gate, tool), ...a], { encoding: 'utf8', windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
  run('sanad.mjs', 'start', '--repo', repo, '--notes', notes, '--side', 'tests', '--', 'node', '--test', 'src/a.test.mjs');
  const next = run('sanad.mjs', 'next', '--repo', repo, '--notes', notes);
  assert.match(next, /^ROUND: 2 routine command\(s\) are due; .*sanad\.mjs round --repo/m);
  const spec = JSON.parse(fs.readFileSync(notes + '/evidence/auto-tests-tests.json', 'utf8'));
  assert.deepEqual(spec.args, ['--test', 'src/a.test.mjs']);
});

test('the printed commit step names the folder, so no permission question opens (test 7 problem 10)', () => {
  const shown = steps.render(steps.due(facts()), ctx, facts()).join('\n');
  // 1.6.4 item 4: the files are staged by the line stage.mjs prints, every file named.
  assert.match(shown, /the git add line that node \S*stage\.mjs --repo \/r prints \(every file named; never git add -u, -A or \.\), then git -C \/r commit -m MESSAGE \(each fix: git -C \/r commit --amend --no-edit\)/);
});

test('review: a fix on a Big task gets its focused tests in the round, so its note can be answered', () => {
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' }, bug = { n: 1, kind: 'Bug', text: 'x' };
  const f = facts({ lane: 'big', has: { breaks: true }, checks: { beforeProof: true }, suite: { ci: '', done: false, mark: 'npx vitest run' }, pins: [pin], lastPin: pin, notes: { known: true, all: [bug], open: [bug] } });
  assert.ok(tools(f).includes('evidence'), tools(f).join(','));
});

test('review: the full suite that is still due at the end is in the round, after the code is sent, beside the full checks', () => {
  const f = facts({ lane: 'big', has: { breaks: true }, checks: { beforeProof: true }, proof: { done: true, withBreaks: true }, pins: [pinned], lastPin: pinned, pinAtHead: true, reviewReported: true,
    suite: { ci: '', done: false, receipt: null, mark: 'dotnet test', run: 'node /g/evidence.mjs --spec /n/evidence/auto-suite.json' } });
  const lines = plan(f).lines;
  const at = (re) => lines.findIndex((l) => re.test(l.text));
  assert.ok(at(/auto-suite/) >= 0, tools(f).join(','));
  assert.ok(at(/remote-sync/) >= 0 && at(/remote-sync/) < at(/auto-suite/), tools(f).join(','));
  assert.ok(!lines.some((l) => /pr-body/.test(l.text)), 'the PR text is the end command\'s');
  // Before the review reported, the suite waits: it runs once, on the final tree.
  assert.ok(!plan({ ...f, reviewReported: false }).lines.some((l) => /auto-suite/.test(l.text)));
});

test('review: a side with no fix files named gives no proof with a blank in it', () => {
  const c = { ...ctx, sides: [{ ...ctx.sides[0], fixFiles: [] }] };
  assert.ok(!plan(facts({ checks: { beforeProof: true }, pins: [pinned], lastPin: pinned, pinAtHead: true }), c).lines.some((l) => /FIX-FILES/.test(l.text)));
});

test('review: npx on Windows runs without a shell, and its receipt still is the named command', { skip: process.platform !== 'win32' }, async () => {
  const { specFor } = await load('specs.mjs');
  const { sameCommand } = await load('sanad.mjs');
  const s = specFor({ words: ['npx', '--version'], cwd: root, top: root, outputRoot: root });
  assert.match(execFileSync(s.executable, s.args, { encoding: 'utf8', windowsHide: true }), /^\d+\./);
  assert.ok(sameCommand([s.executable, ...s.args], 'npx --version'));
});

test('re-check: the printed start line names the fix files, and next says what an empty list waits for', async () => {
  const c = { ...ctx, sides: [{ ...ctx.sides[0], fixFiles: [] }] }, f = facts({ checks: { beforeProof: true } });
  const { render, due } = await load('steps.mjs');
  assert.match(render(due(f), c, f).join('\n'), /^WAITS: the proof waits: name the files of the fix first .*--fix-files/m);
  assert.doesNotMatch(render(due(f), ctx, f).join('\n'), /^WAITS:/m);
  assert.match(fs.readFileSync(new URL('../scripts/steps.mjs', import.meta.url), 'utf8'), /--side <name> --fix-files <the files of the fix, a,b> \[--cwd/);
});

// Review (2026-12-07, Codex note 5): the page tests passed, the server tests failed; the retry on the same commit runs the
// server tests again and not the page tests.
test('review: a side whose tests passed on this tree is not run again; a side with no receipt is', () => {
  const runs = ['node /g/evidence.mjs --spec /n/evidence/auto-tests-page.json', 'node /g/evidence.mjs --spec /n/evidence/auto-tests-server.json'];
  const at = (each) => plan(facts({ checks: { beforeProof: true }, proof: { done: true }, pins: [pinned], lastPin: pinned, pinAtHead: true,
    suite: { focused: each.some(Boolean) ? { runId: 'r' } : null, focusedEach: each, focusedRuns: runs } })).lines.filter((l) => l.step === 'tests').map((l) => l.text);
  assert.deepEqual(at([true, false]), [SYNC, runs[1]]);
  assert.deepEqual(at([false, false]), [SYNC, ...runs]);
  assert.deepEqual(at([true, true]), []);
});
