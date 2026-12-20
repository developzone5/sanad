import './safe-env.mjs';
// 2026-12-20: the second Codex read of PR 118 (Sanad 1.6.4). Each test fails on the code before its fix.
// Temp folders only: a state folder, a lock folder and a git config of this test's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { askSecondPc } from './second-pc-fixture.mjs';
import { gitBash } from '../scripts/git-bash.mjs';   // Git's own bash on Windows, never the WSL launcher

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r164-read2-')));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'locks');
const gitconfig = path.join(root, 'gitconfig');
fs.writeFileSync(gitconfig, '[user]\n\tname = Read Two\n\temail = read@example.invalid\n[core]\n\tautocrlf = false\n');
process.env.GIT_CONFIG_GLOBAL = gitconfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
// Loaded inside each test, so an export the old code lacks fails that test alone.
const tool = (name) => import(pathToFileURL(path.join(scripts, name)).href);
const run = (name, ...args) => spawnSync(process.execPath, [path.join(scripts, name), ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
const git = (repo, ...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
let n = 0;
const dir = (name) => { const d = path.join(root, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

// ---------- the owner's words ----------
const at = (k) => new Date(Date.now() + k * 1000).toISOString();
function asked(question, tag, reply) {
  const d = dir('yn'), log = path.join(d, 's.jsonl');
  const r = run('notes.mjs', 'ask-yn', '--question', question, ...(tag ? ['--for', tag] : []), '--notes', d);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  fs.writeFileSync(log, [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `The plan.\n${question}` }] }, timestamp: at(2) },
    { type: 'user', message: { role: 'user', content: reply }, timestamp: at(3), origin: { kind: 'human' }, userType: 'external', promptId: 'p1' },
  ].map((e) => JSON.stringify(e) + '\n').join(''));
  return { d, log };
}

test('[PR 118 second read] a yes with more words is never a push order, whatever sign follows the yes', () => {
  for (const words of ['Yes! Keep it local until tomorrow.', 'Yes… keep it here.', 'Yes / keep it here.', 'نعم! لا ترفع الآن']) {
    const { d, log } = asked('Push it?', 'push-now', words);
    const r = run('notes.mjs', 'decide', '--kind', 'push-now', '--words', words, '--notes', d, '--transcript', log);
    assert.equal(r.status, 1, `${words}\n${r.stdout}${r.stderr}`);
  }
});

test('[PR 118 second read] a yes that asks to stop or wait is recorded for nothing', async () => {
  const { leadingYes } = await tool('notes.mjs');
  for (const w of ['Yes, please stop until I review it.', 'Yes, pause here first.', 'Yes, but not T2.']) assert.equal(leadingYes(w), null, w);
  for (const words of ['Yes, do not start yet.', 'Yes, please stop until I review it.']) {
    const { d, log } = asked('Use this design?', 'design', words);
    const r = run('notes.mjs', 'decide', '--kind', 'design', '--words', words, '--notes', d, '--transcript', log);
    assert.equal(r.status, 1, `${words}\n${r.stdout}${r.stderr}`);
  }
});

test('[PR 118 second read] a part of a sentence that turns its meaning drops no ticket line', () => {
  const { d, log } = asked('Go with this plan?', 'plan', 'Please do not drop the drafts rule.');
  const file = path.join(d, 'lines.md');
  fs.writeFileSync(file, 'T1. The list is sorted\nT2. Drafts are hidden\n');
  const part = run('lines.mjs', '--drop', 'T2', '--words', 'drop the drafts rule.', '--out', file, '--transcript', log);
  assert.equal(part.status, 2, part.stdout + part.stderr);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /dropped by the user/);
});

test('[PR 118 second read] a design question about payment (the Arabic word holds "push") takes a yes with a change', () => {
  const words = 'نعم، مع تغيير واحد: أبق الاسم';
  const pay = asked('هل نغير صفحة الدفع؟', 'design', words);
  assert.equal(run('notes.mjs', 'yes-no', '--words', words, '--notes', pay.d, '--transcript', pay.log).status, 0);
  const push = asked('هل أدفع الفرع الآن؟', '', words);
  assert.equal(run('notes.mjs', 'yes-no', '--words', words, '--notes', push.d, '--transcript', push.log).status, 1);
});

test('[PR 118 second read] "Not on build.lan." turns down a second PC whose name holds dots', async () => {
  const pc = await import('../../../scripts/remote/second-pc.mjs');
  for (const w of ['Not on build.lan.', 'Not on build.lan for this task. Add a test.']) assert.equal(pc.turnsDownSecondPc(w, 'build.lan'), true, w);
  assert.equal(pc.turnsDownSecondPc('Use build.lan. Not this PC.', 'build.lan'), false);
});

// ---------- the ticket's lines ----------
test('[PR 118 second read] an Arabic list item, a code block, "Expected: ..." and a + item are never left out', async () => {
  const { ticketParts } = await tool('lines.mjs');
  const kinds = (...rows) => Object.fromEntries(ticketParts(rows.join('\n')).map((p) => [p.text, p.kind]));
  const ar = kinds('## Acceptance criteria', '- بصفتي مديرا امنع حذف السجلات.', '- Log every change.');
  assert.equal(ar['بصفتي مديرا امنع حذف السجلات.'], '', JSON.stringify(ar));
  const code = kinds('## Background', 'The school asked for it.', '```json', '{"allowDelete":false}', '# not a heading', '```', '- Log every change.');
  assert.equal(Object.entries(code).filter(([t, k]) => /allowDelete|not a heading/.test(t) && k).length, 0, JSON.stringify(code));
  const inline = kinds('## Background', 'The school asked for it.', 'Expected: Hide the Delete button.', '- Log every change.');
  assert.equal(inline['Expected: Hide the Delete button.'], '', JSON.stringify(inline));
  assert.equal(inline['The school asked for it.'], 'background');
  const plus = kinds('## Background', '+ Hide Delete.', '- Log changes.');
  assert.equal(plus['Hide Delete.'], '', JSON.stringify(plus));
});

test('[PR 118 second read] an old "left out" mark falls when the line became a list item; a network path is no change', async () => {
  const { ticketCover } = await tool('plan-stop.mjs');
  const { ticketParts, renderLines, leftOutKinds } = await tool('lines.mjs');
  const linesOf = (t) => { const p = ticketParts(t); return renderLines(p.map((x) => x.text), { kinds: leftOutKinds(p) }); };
  const errors = (was, now) => ticketCover({ lines: linesOf(was), check: '- [T4] the log holds one row\n', ticket: now }).errors.join('\n');
  const was = '## Background\nHide Delete.\n## Requirements\n- Log every change.\n';
  assert.doesNotMatch(errors(was, was), /left out/);
  assert.match(errors(was, was.replace('Hide Delete.', '- Hide Delete.')), /the ticket's line 2 is now/);
  const net = '## Background\n\\\\server\\share holds the files.\n## Requirements\n- Log every change.\n';
  assert.doesNotMatch(errors(net, net), /left out another text|is now/);
});

test('[PR 118 second read] a line kept for another PR is not named the owner\'s drop in the review brief', async () => {
  const { buildFreshBrief } = await tool('review-brief.mjs');
  const text = buildFreshBrief({ repo: 'C:/r', branch: 'b', base: 'origin/staging', mergeBase: 'a'.repeat(40), ticket: 't', outside: { other: [], decided: [] }, facts: {}, size: 'small', changed: [], checks: ['C1'],
    dropped: [{ n: 2, text: '[set aside: PR 2 of 2] Export PDF' }, { n: 3, text: 'Print it' }] });
  assert.match(text, /## Dropped by the owner[^\n]*\n\n- T3\. Print it\n/);
  assert.match(text, /## In another PR of this task[^\n]*\n\n- T2\. \[set aside: PR 2 of 2\] Export PDF\n/);
});

// ---------- the short summary ----------
test('[PR 118 second read] the summary shows a second compiler\'s error, a crash after a handled error, and an inner summary\'s own count', async () => {
  const { shortSummary, summaryLines } = await tool('run-summary.mjs');
  const out = path.join(root, 'two.log');
  fs.writeFileSync(out, ['src/a.ts(1,1): error TS2322: wrong', 'src/b.c:2:9: error: expected expression', ...Array.from({ length: 30 }, (_, i) => `note ${i}`)].join('\n'));
  const two = summaryLines({ status: 'failed', stdout: out, stderr: '' }).join('\n');
  assert.match(two, /src\/a\.ts\(1,1\): error TS2322/); assert.match(two, /src\/b\.c:2:9: error: expected expression/);
  const crash = shortSummary(['error: handled on purpose', ...Array.from({ length: 30 }, (_, i) => `line ${i}`), '      Tests  1 passed (1)', 'Segmentation fault (core dumped)'].join('\n'), { failed: true });
  assert.ok(crash.includes('Segmentation fault (core dumped)'), crash.join('\n'));
  const inner = shortSummary([...Array.from({ length: 30 }, (_, i) => `line ${i}`), 'CHECK_SUMMARY — full output: C:/log/out.log', '  FAIL  a.test.ts > x', '  … 3 more failing lines in the full output'].join('\n'), { failed: true }).join('\n');
  assert.match(inner, /CHECK_SUMMARY — full output: C:\/log\/out\.log/); assert.match(inner, /… 3 more failing lines in the full output/);
  // The totals of Jest are read as totals, above the failing lines.
  assert.equal(shortSummary('some failed line\nTests:       1 failed, 4 passed, 5 total')[0], 'Tests:       1 failed, 4 passed, 5 total');
});

test('[PR 118 second read] a long build shows why its pass was not counted, and a passed check still says it ran at normal priority', async () => {
  const m = await tool('pre-review.mjs'), tree = 'a'.repeat(40), long = Array.from({ length: 30 }, (_, i) => `progress ${i}`).join('\n');
  const held = m.treeHeld({ tree }, { name: 'build web', code: 0, ms: 0, out: long }, 'b'.repeat(40));
  assert.match(m.resultLines(held).join('\n'), /NOT COUNTED: the code in the folder there changed/);
  const normal = m.resultLines({ name: 'lint app', code: 0, ms: 0, out: 'PRIORITY: normal, the line is too long to be raised\nall fine' }).join('\n');
  assert.match(normal, /PRIORITY: normal, the line is too long/); assert.doesNotMatch(normal, /all fine/);
  const { shortSummary } = await tool('run-summary.mjs');
  assert.ok(shortSummary(`PRIORITY: normal - Windows refused the box's priority (5)\n${long}\n      Tests  1 passed (1)`).some((l) => /^PRIORITY: normal/.test(l)));
});

// ---------- the known failures ----------
test('[PR 118 second read] Jest titles and pytest cases are read as their own tests', async () => {
  const { failingTests } = await tool('old-failures.mjs');
  assert.equal(typeof failingTests, 'function', 'old-failures.mjs names the failing tests');
  const jest = ' FAIL  ./user.test.js\n  ● shop › saves\n\n    expect(received).toBe(expected)\n\nTests:       1 failed, 1 total\n';
  assert.deepEqual(failingTests(jest).map((w) => w.title), ['shop › saves']);
  const py = (x) => `FAILED tests/test_api.py::test_api[${x}] - assert 1 == 2\n===== 1 failed in 0.02s =====\n`;
  assert.deepEqual(failingTests(py('new')), [{ file: 'tests/test_api.py', title: 'test_api[new]' }]);
});

test('[PR 118 second read] a new failure is never called old: from a subfolder, beside a file of the same name, or only beside other tests', async () => {
  const oldTool = await tool('old-failures.mjs'), notesDir = await tool('notes-dir.mjs');
  const repo = dir('known'), notes = dir('known-notes'), T = "import test from 'node:test';\ntest('old', () => { throw new Error('x'); });\n";
  git(repo, 'init', '-q');
  for (const f of ['user.test.mjs', 'ui/user.test.mjs', 'web/src/p.test.mjs']) write(path.join(repo, f), T);
  write(path.join(repo, 'lib.mjs'), 'export const a = 1;\n');
  git(repo, 'add', 'user.test.mjs', 'ui/user.test.mjs', 'web/src/p.test.mjs', 'lib.mjs'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'branch', 'base');
  write(path.join(repo, 'lib.mjs'), 'export const a = 2;\n'); git(repo, 'add', 'lib.mjs'); git(repo, 'commit', '-q', '-m', 'change');
  notesDir.writeTask(notes, { repo, base: 'base', sides: [], suite: 'node --test' }); notesDir.setTaskDir(repo, notes);
  const base = git(repo, 'rev-parse', 'base'), store = await oldTool.knownStore(repo);
  const list = (files) => write(store.file, JSON.stringify({ kind: 'sanad-known-failures', base, files, tests: Object.fromEntries(files.map((f) => [f, ['old']])) }));
  const receipt = (text) => { const stdout = path.join(dir('log'), 'o.log'); fs.writeFileSync(stdout, text); return { status: 'failed', nativeExitCode: 1, signal: null, reason: null, stdout, stderr: '', runId: 'r', source: { toplevel: repo, treeBefore: 't', treeAfter: 't' } }; };
  const fails = (...names) => names.map((x) => ` FAIL  ${x}\nAssertionError: wrong\n\n`).join('');
  const check = async (text, spec, runner) => (await oldTool.checkOldFailures({ receipt: receipt(text), spec, notesDir: notes, run: runner || (async () => null) })).lines.join('\n');
  const local = (cwd) => ({ executable: process.execPath, args: ['--test', 'src/p.test.mjs'], cwd });
  list(['web/src/p.test.mjs']);
  assert.match(await check(fails('src/p.test.mjs > old'), local(path.join(repo, 'web'))), /^OLD FAILURE: web\/src\/p\.test\.mjs — on this repository's list/m, 'the known failure is still read from a subfolder');
  assert.doesNotMatch(await check(fails('src/p.test.mjs > brand new'), local(path.join(repo, 'web'))), /^OLD FAILURE: /m);
  list(['user.test.mjs']);
  assert.doesNotMatch(await check(fails('ui/user.test.mjs > old'), { executable: 'ssh', args: ['pc2', 'x'], remote: true }), /^OLD FAILURE: /m);
  assert.match(await check(fails('C:/r/app/user.test.mjs > old'), { executable: 'ssh', args: ['pc2', 'x'], remote: true }), /^OLD FAILURE: user\.test\.mjs/m);
  // The whole suite names "old" and "only beside others"; alone, here and on the base, only "old" fails.
  list([]);
  const alone = async () => receipt(fails('web/src/p.test.mjs > old'));
  const text = await check(fails('web/src/p.test.mjs > old', 'web/src/p.test.mjs > only beside others'), { executable: process.execPath, args: ['--test', 'web/src/p.test.mjs'], cwd: repo }, alone);
  assert.doesNotMatch(text, /^OLD FAILURE: /m, text);
  assert.match(text, /^OLD FAILURES NOT CHECKED: web\/src\/p\.test\.mjs — .*"only beside others"/m, text);
});

// ---------- the second PC ----------
test('[PR 118 second read] a run goes to the second PC by the saved address that answered', async () => {
  const place = await tool('place-run.mjs'), { placeSpec } = await tool('evidence.mjs'), { taskOf } = await import('../../../scripts/remote/task-folder.mjs');
  const there = async (args) => (args.includes('HostName=10.0.0.7') ? { answered: true, cpu: 10 } : { answered: false, cpu: null });
  const p = await place.placeRun({ host: 'pc2', sshArgs: ['pc2'], windows: true, cwd: root, there, here: async () => '', addresses: ['10.0.0.7'], say: () => {} });
  assert.deepEqual([p.where, p.address], ['there', '10.0.0.7']);
  const repo = dir('app');
  git(repo, 'init', '-q'); git(repo, 'config', 'sanad.remoteHost', 'pc2'); git(repo, 'config', 'sanad.remoteRepo', 'C:/w/App');
  write(path.join(repo, 'a.js'), '1\n'); git(repo, 'add', 'a.js'); git(repo, 'commit', '-q', '-m', 'a');
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR });
  const line = `cd /d ${taskOf(repo).folder.replace(/\//g, '\\')} && node --test a.js`;
  const spec = { executable: 'ssh', args: ['-o', 'BatchMode=yes', 'pc2', line], cwd: repo, outputRoot: root, here: { executable: process.execPath, args: ['--test', 'a.js'], cwd: repo } };
  const got = await placeSpec(spec, { place: async () => p });
  assert.deepEqual(got.spec.args, ['-o', 'HostName=10.0.0.7', '-o', 'BatchMode=yes', 'pc2', line]);
  assert.deepEqual((await placeSpec(spec, { place: async () => ({ where: 'there', line: 'x' }) })).spec.args, spec.args, 'the name answered: as written');
});

test('[PR 118 second read] packages missing here are asked of the copy step first, also when the tests wait for the last review', async () => {
  const { roundPlan } = await tool('steps.mjs');
  const c = { gate: '/g', repo: '/r/app', notes: '/n', base: 'origin/staging', engine: 'claude', size: 'small', lane: 'small', platform: 'linux', sides: [{ name: 'page', cwd: '/r/app', test: 'npm test', fixFiles: ['a.ts'] }] };
  const f = (installsIfDown) => ({ lane: 'small', secondPc: { on: true, host: 'pc2', folder: 'C:/r/x' }, installs: [], installsIfDown, suite: { mark: 'npm test', sync: 'bash /p/remote-sync.sh', focusedRuns: ['run-tests'], focusedEach: [false] },
    git: { ahead: 1, clean: true, head: 'h', headTree: 't', tree: 't' }, has: { places: true }, switches: {}, checks: {}, pins: [], notes: { known: true, all: [], open: [] }, proof: { breaks: 0, entries: 0, progress: [], logs: [] } });
  const at = (plan, re) => plan.lines.findIndex((l) => re.test(l.text));
  const plan = roundPlan(c, f([{ dir: '/r/app', command: 'npm ci' }]));
  assert.ok(at(plan, /remote-sync\.sh$/) >= 0 && at(plan, /remote-sync\.sh$/) < at(plan, /--before-proof/), JSON.stringify(plan.lines));
  assert.equal(at(roundPlan(c, f([])), /remote-sync\.sh$/), -1, 'nothing to install: no copy of its own');
});

test('[PR 118 second read] the saved log of a refused proof on the test machine never ends in PROVED', async () => {
  const { remoteLogBody } = await tool('red-proof.mjs');
  const log = remoteLogBody('green run\nRED-PROOF: PROVED ✓ — 1 break(s) caught\n', ['  TEST NOT PROVEN ✗ rule two: x', 'RED-PROOF: NOT PROVED ✗ — a new test is not proven'], false, false, true);
  assert.doesNotMatch(log, /PROVED ✓/);
  assert.match(log, /TEST NOT PROVEN ✗ rule two[^]*RED-PROOF: NOT PROVED ✗/);
});

// ---------- staging ----------
test('[PR 118 second read] a deleted file whose name is a folder now stages alone', () => {
  const repo = dir('stage');
  git(repo, 'init', '-q'); write(path.join(repo, 'c'), 'x\n'); git(repo, 'add', 'c'); git(repo, 'commit', '-q', '-m', 'c');
  fs.unlinkSync(path.join(repo, 'c')); write(path.join(repo, 'c', 'new.js'), '1\n');
  const line = run('stage.mjs', '--repo', repo, '--only', 'c').stdout.trim().split(/\r?\n/).pop();
  const ran = spawnSync(gitBash().exe, ['-c', line], { encoding: 'utf8', windowsHide: true });
  assert.equal(ran.status, 0, line + ran.stderr);
  assert.equal(git(repo, 'diff', '--cached', '--name-status', '--no-renames'), 'D\tc', line);
});
