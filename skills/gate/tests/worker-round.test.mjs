// 2026-12-02 (owner, test 7 problem 4): the fast worker really runs the routine work. In test 7 its list was empty, because
// it held only the commands of the step due at that second, and an open place was due. The main session ran all 117 tool
// calls itself and waited 25.4 minutes. Now the list is the whole round's, in order, and the tool writes the test specs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const gate = (process.env.SANAD_GATE_SCRIPTS || path.join(here, '..', 'scripts'));
const load = (name) => import(pathToFileURL(path.join(gate, name)).href);
const { choreLines } = await load('chores.mjs');
const steps = await load('steps.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'worker-round-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function facts(over = {}) {
  const base = {
    lane: 'small', size: 'small', testsOnly: false, round: 0, stop: 1, base: 'origin/staging', installs: [],
    switches: { testsOnlyLane: false, designChoice: false, remoteHost: 'pc2' },
    has: { lines: true, places: true, siblings: true, check: true, size: true, breaks: false },
    open: { places: 0, siblings: 0 },
    git: { head: 'h2', headTree: 't2', tree: 't2', clean: true, changed: false, ahead: 1, untracked: 0, foreign: false },
    pins: [], lastPin: null, pinAtHead: false,
    proof: { done: false, early: false, breaks: 0, entries: 0, progress: [], logs: [] },
    checks: { beforeProof: false },
    suite: { done: true, receipt: null, ci: "the PR's own checks", mark: '', focused: null, focusedRun: 'node /g/evidence.mjs --spec /n/evidence/auto-tests-page.json', focusedRuns: ['node /g/evidence.mjs --spec /n/evidence/auto-tests-page.json'], sync: 'cd /r && bash ~/.claude/scripts/remote/remote-sync.sh' },
    notes: { known: true, all: [], open: [] }, decisions: [], pushed: false, selfRead: 'h2',
  };
  for (const [k, v] of Object.entries(over)) base[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? { ...base[k], ...v } : v;
  return base;
}
const ctx = { gate: '/g', repo: '/r', notes: '/n', base: 'c33e1cb', engine: 'claude', size: 'small', lane: 'small', sides: [{ name: 'page', cwd: '/r/web', test: 'npx vitest run a.test.ts', fixFiles: ['web/a.ts'] }] };
const tools = (f, c = ctx) => choreLines(f, c).map((l) => (/(\w[\w-]*)\.(?:mjs|sh)/.exec(l.text) || [, l.text.replace(/^cd \S+ && /, '')])[1] + (/--before-proof/.test(l.text) ? ' before' : ''));

test('an open place does not empty the worker\'s list: the checks of the round are on it', () => {
  assert.deepEqual(tools(facts({ open: { places: 30 }, installs: [{ dir: '/r/web', command: 'npm ci' }] })), ['npm ci', 'places', 'pre-review before']);
});

test('the list is there while the builder reads its own diff', () => {
  assert.deepEqual(tools(facts({ selfRead: '' })), ['places', 'pre-review before']);
  assert.match(steps.render(steps.due(facts({ selfRead: '' })), ctx, facts({ selfRead: '' })).join('\n'), /^STEP self-read[\s\S]*^WORKER: 2 routine command/m);
});

test('after the checks: the proof, the new tests through the evidence helper and the full checks, beside the reviews', () => {
  const f = facts({ checks: { beforeProof: true } });
  assert.deepEqual(tools(f), ['red-proof', 'remote-sync', 'evidence', 'pre-review']);
  const shown = steps.render(steps.due(f), ctx, f).join('\n');
  assert.match(shown, /^WORKER: 4 .*launch the reviews in the same message/m);
});

test('the packages of a new work tree go to the worker at the start, beside the reading', () => {
  assert.deepEqual(tools(facts({ has: { lines: false }, git: { ahead: 0 }, installs: [{ dir: '/r/web', command: 'npm ci' }] }))[0], 'npm ci');
});

test('nothing runs that cannot pass yet: an open note, uncommitted work, a missing break plan or test command', () => {
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' };
  const bug = { n: 1, kind: 'Bug', text: 'x' };
  assert.deepEqual(tools(facts({ checks: { beforeProof: true }, pins: [pin], lastPin: pin, notes: { known: true, all: [bug], open: [bug] } })), ['remote-sync', 'evidence'], 'a fixed answer needs a passing test after the fix');
  assert.deepEqual(tools(facts({ checks: { beforeProof: true }, pins: [pin], lastPin: pin, pinAtHead: true, notes: { known: true, all: [bug], open: [bug] } })), []);
  assert.deepEqual(tools(facts({ git: { clean: false, tree: '' } })), []);
  assert.deepEqual(tools(facts({ lane: 'big', checks: { beforeProof: true } })).filter((t) => /red-proof|^pre-review$/.test(t)), []);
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

test('the guards credit every command of the list that a worker runs: its check, its proof and its test run', () => {
  const scan = createRequire(import.meta.url)(path.join(here, '..', '..', '..', 'hooks', 'lib', 'transcript-scan.js'));
  const home = (process.env.HOME || os.homedir()).replace(/\\/g, '/') + '/.claude/skills/gate/scripts';
  const list = choreLines(facts({ checks: { beforeProof: true } }), { ...ctx, gate: home }).map((l) => l.text.replace('/g/', home + '/'));
  const tree = 'a'.repeat(40), id = '0f8b5c9e-1d2a-4b3c-8d4e-5f6a7b8c9d0e';
  const say = (c) => (/evidence\.mjs/.test(c) ? 'Tests  3 passed (3)\nCHECK_COMPLETED ' + JSON.stringify({ runId: id, status: 'passed', nativeExitCode: 0, cwd: '/r/web', executable: 'npx', args: ['vitest', 'run', 'a.test.ts'], source: { toplevel: '/r', treeBefore: tree, treeAfter: tree } })
    : /red-proof/.test(c) ? 'RED-PROOF: PROVED ✓ — one run (no break plan): every new test failed on the old code, and the fix is green' : 'ok');
  for (const [k, command] of list.entries()) {
    const dir = path.join(root, 'log' + k);
    fs.mkdirSync(path.join(dir, 's', 'subagents'), { recursive: true });
    const row = (o) => JSON.stringify({ cwd: root, ...o }) + '\n';
    fs.writeFileSync(path.join(dir, 's.jsonl'), row({ type: 'assistant', timestamp: '2026-12-02T10:09:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } }));
    fs.writeFileSync(path.join(dir, 's', 'subagents', 'agent-w.meta.json'), '{"agentType":"sonnet-worker"}');
    fs.writeFileSync(path.join(dir, 's', 'subagents', 'agent-w.jsonl'), row({ type: 'assistant', timestamp: '2026-12-02T10:01:00Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command, timeout: 600000 } }] } }) +
      row({ type: 'user', timestamp: '2026-12-02T10:02:00Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: say(command) }] } }));
    const r = scan.scanTranscript(path.join(dir, 's.jsonl'));
    if (/evidence\.mjs/.test(command)) assert.ok(r.passingReceipts.some((x) => x.treeAfter === tree), command);
    if (/red-proof/.test(command)) assert.notEqual(r.lastVerify, -1, command);
    assert.equal(r.lastEdit, -1, 'a routine command is no edit: ' + command);
  }
});

test('next and the worker\'s brief of a real task name the same list, and its spec is on disk', () => {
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
  const said = run('chores.mjs', '--repo', repo, '--notes', notes);
  const count = /^WORKER: (\d+) /m.exec(next);
  assert.ok(count, next);
  assert.match(said, new RegExp(`^CHORES: ${count[1]} command`, 'm'));
  assert.match(fs.readFileSync(notes + '/chores.md', 'utf8'), /pre-review\.mjs --before-proof/);
  const spec = JSON.parse(fs.readFileSync(notes + '/evidence/auto-tests-tests.json', 'utf8'));
  assert.deepEqual(spec.args, ['--test', 'src/a.test.mjs']);
});

test('the printed commit step names the folder, so no permission question opens (test 7 problem 10)', () => {
  const shown = steps.render(steps.due(facts()), ctx, facts()).join('\n');
  assert.match(shown, /git -C \/r add FILES, then git -C \/r commit -m MESSAGE \(each fix: git -C \/r commit --amend --no-edit\)/);
});

// Review (2026-12-02).
test('review: a fix on a Big task gets its focused tests on the list, so its note can be answered', () => {
  const pin = { round: 1, kind: 'full', commit: 'h1', ref: 'refs/sanad/review/t/1' }, bug = { n: 1, kind: 'Bug', text: 'x' };
  const f = facts({ lane: 'big', has: { breaks: true }, checks: { beforeProof: true }, suite: { ci: '', done: false, mark: 'npx vitest run' }, pins: [pin], lastPin: pin, notes: { known: true, all: [bug], open: [bug] } });
  assert.ok(tools(f).includes('evidence'), tools(f).join(','));
});

test('review: the full suite that is still due at the end is on the list beside the full checks', () => {
  const pin = { round: 1, kind: 'full', commit: 'h2', ref: 'refs/sanad/review/t/1' };
  const f = facts({ lane: 'big', has: { breaks: true }, checks: { beforeProof: true }, proof: { done: true, withBreaks: true }, pins: [pin], lastPin: pin, pinAtHead: true,
    suite: { ci: '', done: false, receipt: null, mark: 'dotnet test', run: 'node /g/evidence.mjs --spec /n/evidence/auto-suite.json' } });
  assert.ok(choreLines(f, ctx).some((l) => /auto-suite/.test(l.text)), tools(f).join(','));
  assert.ok(!choreLines(f, ctx).some((l) => /pr-body/.test(l.text)), 'the PR text waits for the round');
});

test('review: a side with no fix files named gives the worker no proof with a blank in it', () => {
  const c = { ...ctx, sides: [{ ...ctx.sides[0], fixFiles: [] }] };
  assert.ok(!choreLines(facts({ checks: { beforeProof: true } }), c).some((l) => /FIX-FILES/.test(l.text)));
});

test('review: npx on Windows runs without a shell, and its receipt still is the named command', { skip: process.platform !== 'win32' }, async () => {
  const { specFor } = await load('specs.mjs');
  const { sameCommand } = await load('sanad.mjs');
  const s = specFor({ words: ['npx', '--version'], cwd: root, top: root, outputRoot: root });
  assert.match(execFileSync(s.executable, s.args, { encoding: 'utf8', windowsHide: true }), /^\d+\./);
  assert.ok(sameCommand([s.executable, ...s.args], 'npx --version'));
});

test('review: the code is sent to the test machine before the full suite runs there', () => {
  const pin = { round: 1, kind: 'full', commit: 'h2', ref: 'refs/sanad/review/t/1' };
  const f = facts({ lane: 'big', has: { breaks: true }, checks: { beforeProof: true }, proof: { done: true, withBreaks: true }, pins: [pin], lastPin: pin, pinAtHead: true,
    suite: { ci: '', done: false, receipt: null, mark: 'dotnet test', run: 'node /g/evidence.mjs --spec /n/evidence/auto-suite.json' } });
  const at = (re) => choreLines(f, ctx).findIndex((l) => re.test(l.text));
  assert.ok(at(/remote-sync/) >= 0 && at(/remote-sync/) < at(/auto-suite/), tools(f).join(','));
});

test('re-check: the printed start line names the fix files, and next says what an empty list waits for', async () => {
  const c = { ...ctx, sides: [{ ...ctx.sides[0], fixFiles: [] }] }, f = facts({ checks: { beforeProof: true } });
  const { render, due } = await load('steps.mjs');
  assert.match(render(due(f), c, f).join('\n'), /^WAITS: the proof waits: name the files of the fix first .*--fix-files/m);
  assert.doesNotMatch(render(due(f), ctx, f).join('\n'), /^WAITS:/m);
  assert.match(fs.readFileSync(new URL('../scripts/steps.mjs', import.meta.url), 'utf8'), /--side <name> --fix-files <the files of the fix, a,b> \[--cwd/);
});
