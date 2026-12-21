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

// 2026-12-21 (third Codex read): the name said "when the tests wait for the last review"; the round here waits for the
// builder's own read, and runs the checks before the proof meanwhile: that is the path that needs the packages.
test('[PR 118 second read] packages missing here are asked of the copy step first, also while the round waits for the builder\'s own read', async () => {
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

test('[PR 118 third read] choosing only the new file inside a deleted file\'s place stages nothing more than asked', () => {
  const repo = dir('stage-child');
  git(repo, 'init', '-q'); write(path.join(repo, 'c'), 'x\n'); git(repo, 'add', 'c'); git(repo, 'commit', '-q', '-m', 'c');
  fs.unlinkSync(path.join(repo, 'c')); write(path.join(repo, 'c', 'new.js'), '1\n');
  const r = run('stage.mjs', '--repo', repo, '--only', 'c/new.js');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /STAGE: not staged: c is changed too/);
  assert.equal(run('stage.mjs', '--repo', repo, '--only', 'c', 'c/new.js').status, 0, 'both named: fine');
});

// ---------- 2026-12-20: the third Codex read, of the fixes above and of "Yes to all"; each red on 11731c5 ----------
function planned(reply, { plan = 'T1: background, no check\nT2: background, no check\n', check = '', tag = 'plan', question = 'Go with this plan?' } = {}) {
  const { d, log } = asked(question, tag, reply), file = path.join(d, 'lines.md');
  fs.writeFileSync(file, 'T1. The list is sorted by date\nT2. The shop asked in May\nT3. Log every change\n');
  fs.writeFileSync(path.join(d, 'plan.md'), plan);
  if (check) fs.writeFileSync(path.join(d, 'check.md'), check);
  return { drop: (...args) => run('lines.mjs', '--drop', ...args, '--out', file, '--transcript', log), text: () => fs.readFileSync(file, 'utf8') };
}

test('[PR 118 third read] "Yes to all" never drops a line the plan shows with its own check', () => {
  const p = planned('Yes to all', { check: '- [T1] the newest exam is first\n- [T3] the log holds one row\n' });
  assert.equal(p.drop('T1', '--go', 'Yes to all').status, 2, 'T1 has its own check, so the plan did not leave it out');
  const ok = p.drop('T2', '--go', 'Yes to all');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

test('[PR 118 third read] "Yes, keep T2." to "Drop T2?" drops nothing; a plain yes still drops it', () => {
  for (const reply of ['Yes, keep T2.', 'Yes, but leave it.', 'Yes, the shop asked is needed.']) {
    const p = planned(reply, { tag: 'drop-line T2', question: 'Drop T2?' });
    assert.equal(p.drop('T2', '--words', reply).status, 2, reply);
    assert.doesNotMatch(p.text(), /dropped by the user/, reply);
  }
  assert.equal(planned('yes', { tag: 'drop-line T2', question: 'Drop T2?' }).drop('T2', '--words', 'yes').status, 0);
});

test('[PR 118 third read] a reply on two lines drops the line as the same words on one line do', () => {
  const p = planned('Yes to all, with one change:\nUse blue.');
  const r = p.drop('T2', '--go', 'Yes to all, with one change:\nUse blue.');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('[PR 118 third read] a refusal after a yes with no sign between is no push order; "Yes to all" answers only its own question', () => {
  for (const words of ['Yes to all but do not push.', 'Yes but keep it here for now', 'نعم لكن لا ترفع الآن']) {
    const { d, log } = asked('Push it?', 'push-now', words);
    assert.equal(run('notes.mjs', 'decide', '--kind', 'push-now', '--words', words, '--notes', d, '--transcript', log).status, 1, words);
  }
  const order = 'go ahead and push it now', o = asked('Push it?', 'push-now', order);
  assert.equal(run('notes.mjs', 'decide', '--kind', 'push-now', '--words', order, '--notes', o.d, '--transcript', o.log).status, 0, 'a typed push order still counts');
  const { d, log } = asked('Go with this plan?', 'plan', 'Yes to all');
  assert.equal(run('notes.mjs', 'decide', '--kind', 'one-job', '--words', 'Yes to all', '--notes', d, '--transcript', log).status, 1);
});

test('[PR 118 third read] "Yes, but split it." keeps no job as one; "emergency" is no merge question', async () => {
  const { shortWordsRefusal, PUSH_QUESTION } = await tool('notes.mjs');
  assert.notEqual(shortWordsRefusal('Yes, but split it.', { for: 'one-job' }), '');
  assert.equal(PUSH_QUESTION.test('Use an emergency contact field?'), false);
  for (const q of ['Merge it?', 'Is it merged now?', 'Start merging?']) assert.equal(PUSH_QUESTION.test(q), true, q);
});

test('[PR 118 third read] a list item in story words, "Expected:" inside a paragraph and a nested code block stay', async () => {
  const { ticketParts } = await tool('lines.mjs');
  const kindOf = (text, re) => ticketParts(text).filter((p) => re.test(p.text)).map((p) => p.kind);
  for (const mark of ['+', '-']) assert.deepEqual(kindOf(`## Acceptance criteria\n${mark} As an admin, I want to export invoices.\n- Log exports.`, /export invoices/), [''], mark);
  assert.deepEqual(kindOf('## Background\nThe old screen is slow. Expected: Hide Delete.\n- Log actions.', /Hide Delete/), ['']);
  assert.deepEqual(kindOf('## Background\n````md\n```js\nx\n```\nHide Delete.\n````\n- Log actions.', /Hide Delete/), ['']);
});

test('[PR 118 third read] pytest cases with " - " or only a progress line, and a Jest file with a space, keep their names', async () => {
  const { failingTests } = await tool('old-failures.mjs');
  const end = '\n===== 1 failed in 0.02s =====\n';
  assert.deepEqual(failingTests(`FAILED tests/test_api.py::test_api[sales - new] - assert 1 == 2${end}`).map((w) => w.title), ['test_api[sales - new]']);
  assert.deepEqual(failingTests(`tests/test_api.py::test_api[new] FAILED [100%]${end}`).map((w) => w.title), ['test_api[new]']);
  assert.deepEqual(failingTests(' FAIL  user profile.test.js\n  ● new\n\n    expect(1).toBe(2)\n').map((w) => w.title), ['new']);
});

test('[PR 118 third read] a suite run in a subfolder on the second PC names that folder\'s file', async () => {
  const oldTool = await tool('old-failures.mjs'), notesDir = await tool('notes-dir.mjs');
  const repo = dir('remote-sub'), notes = dir('remote-sub-notes');
  git(repo, 'init', '-q');
  for (const f of ['user.test.js', 'web/user.test.js']) write(path.join(repo, f), '1;\n');
  git(repo, 'add', 'user.test.js', 'web/user.test.js'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'branch', 'base');
  write(path.join(repo, 'a.js'), '1;\n'); git(repo, 'add', 'a.js'); git(repo, 'commit', '-q', '-m', 'change');
  notesDir.writeTask(notes, { repo, base: 'base', sides: [], suite: 'jest' }); notesDir.setTaskDir(repo, notes);
  const store = await oldTool.knownStore(repo), stdout = path.join(dir('log'), 'o.log');
  write(store.file, JSON.stringify({ kind: 'sanad-known-failures', base: git(repo, 'rev-parse', 'base'), files: ['user.test.js'], tests: { 'user.test.js': ['old'] } }));
  fs.writeFileSync(stdout, ' FAIL  user.test.js > old\nAssertionError: x\n');
  const at = async (sub) => (await oldTool.checkOldFailures({ receipt: { status: 'failed', nativeExitCode: 1, stdout, stderr: '', source: { toplevel: repo, treeAfter: 't' } }, notesDir: notes,
    spec: { executable: 'ssh', args: ['pc2', 'x'], cwd: repo, here: { executable: 'jest', args: [], cwd: path.join(repo, sub) } } })).lines.join('\n');
  assert.match(await at(''), /^OLD FAILURE: user\.test\.js/m);
  assert.doesNotMatch(await at('web'), /^OLD FAILURE: /m);
});

test('[PR 118 third read] the summary shows five errors and one count, a lone C error, and lines a round printed with "| "', async () => {
  const { shortSummary, summaryLines } = await tool('run-summary.mjs');
  const many = shortSummary(Array.from({ length: 25 }, (_, i) => `src/b.c:${i}:9: error: expected expression ${i}`).join('\n'), { failed: true });
  assert.equal(many.length, 6, many.join('\n'));
  const out = path.join(root, 'one-c.log');
  fs.writeFileSync(out, ['src/b.c:2:9: error: expected expression', ...Array.from({ length: 30 }, (_, i) => `note ${i}`)].join('\n'));
  assert.match(summaryLines({ status: 'failed', stdout: out, stderr: '' }).join('\n'), /src\/b\.c:2:9: error: expected expression/);
  const round = shortSummary(['  | PRIORITY: normal - Windows refused (5)', '  | CHECK_SUMMARY — full output: C:/l/o.log', ...Array.from({ length: 30 }, (_, i) => `note ${i}`)].join('\n'), { failed: true }).join('\n');
  assert.match(round, /PRIORITY: normal/); assert.match(round, /C:\/l\/o\.log/);
});

test('[PR 118 third read] on a Windows second PC the type cache path is quoted, and a file named like the old placeholder keeps its name', async () => {
  const { planChecks } = await tool('pre-review.mjs');
  const repo = dir('temp-name');
  git(repo, 'init', '-q');
  write(path.join(repo, 'app/package.json'), '{"name":"app","devDependencies":{"eslint":"^9.0.0","typescript":"~5.9.0"}}\n');
  write(path.join(repo, 'app/tsconfig.json'), '{}\n');
  git(repo, 'add', 'app/package.json', 'app/tsconfig.json'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'branch', 'base');
  write(path.join(repo, 'app/src/__SANAD_TEMP_THERE__.ts'), 'export const a = 1;\n');
  const { checks } = planChecks({ repo, base: 'base', node: process.execPath, remote: { host: 'pc2', repo: 'C:/r/app', node: 'C:/n/node.exe' } });
  const line = (kind) => String((checks.find((c) => c.name.startsWith(kind)) || { args: [''] }).args.at(-1));
  assert.match(line('lint'), /eslint\.js src\/__SANAD_TEMP_THERE__\.ts$/, line('lint'));
  assert.match(line('types'), /--tsBuildInfoFile "%TEMP%\\sanad-tsc-[0-9a-f]{12}\.tsbuildinfo"$/, line('types'));
});

test('[PR 118 third read] packages missing here are asked of the copy step before the full checks too', async () => {
  const { roundPlan } = await tool('steps.mjs');
  const c = { gate: '/g', repo: '/r/app', notes: '/n', base: 'origin/staging', engine: 'claude', size: 'small', lane: 'small', platform: 'linux', sides: [{ name: 'page', cwd: '/r/app', test: 'npm test', fixFiles: ['a.ts'] }] };
  const pin = { round: 1, kind: 'full', commit: 'h', ref: 'r' };
  const f = { lane: 'small', size: 'small', secondPc: { on: true, host: 'pc2', folder: 'C:/r/x' }, installs: [], installsIfDown: [{ dir: '/r/app', command: 'npm ci' }], suite: { done: true, mark: 'npm test', sync: 'bash /p/remote-sync.sh', focused: true, focusedRuns: ['run-tests'], focusedEach: [true] },
    git: { ahead: 1, clean: true, head: 'h', headTree: 't', tree: 't' }, has: { places: true, breaks: true }, switches: {}, checks: { beforeProof: true, full: false }, pins: [pin], lastPin: pin, pinAtHead: true, reviewReported: true, selfRead: 'h',
    notes: { known: true, all: [], open: [] }, proof: { done: true, breaks: 1, entries: 1, progress: [], logs: [] } };
  const lines = roundPlan(c, f).lines, at = (re) => lines.findIndex((l) => re.test(l.text));
  assert.ok(at(/pre-review\.mjs/) >= 0, JSON.stringify(lines));
  assert.ok(at(/remote-sync\.sh$/) >= 0 && at(/remote-sync\.sh$/) < at(/pre-review\.mjs/), JSON.stringify(lines));
});

// ---------- 2026-12-21: the last Codex read, of the third-read fixes only; each red on 987630c ----------
test('[PR 118 last read] a push or a ticket-line drop with a word that turns anywhere decides nothing', () => {
  for (const words of ['Go ahead but do not push.', 'go ahead, keep it local for now']) {
    const { d, log } = asked('Push it?', 'push-now', words);
    assert.equal(run('notes.mjs', 'decide', '--kind', 'push-now', '--words', words, '--notes', d, '--transcript', log).status, 1, words);
  }
  for (const words of ['OK, but keep T2.', 'Okay, do not drop it.']) {
    const p = planned(words, { tag: 'drop-line T2', question: 'Drop T2?' });
    assert.equal(p.drop('T2', '--words', words).status, 2, words);
    assert.doesNotMatch(p.text(), /dropped by the user/, words);
  }
});

test('[PR 118 last read] "Republish the package now?" keeps the plain yes; a plain go drops no line with its own check', async () => {
  const { PUSH_QUESTION } = await tool('notes.mjs');
  for (const q of ['Republish the package now?', 'Redeploy it?', 'Prerelease it?']) assert.equal(PUSH_QUESTION.test(q), true, q);
  const p = planned('yes', { check: '- [T2] the shop history shows the May order\n' });
  assert.equal(p.drop('T2', '--go', 'yes').status, 2, 'T2 has its own check line');
  assert.doesNotMatch(p.text(), /dropped by the user/);
  assert.equal(planned('yes').drop('T2', '--go', 'yes').status, 0, 'a line with no check of its own still drops');
});

test('[PR 118 last read] a pytest case with brackets inside brackets keeps its whole name', async () => {
  const { failingTests } = await tool('old-failures.mjs');
  const out = 'FAILED tests/test_a.py::test_a[old] - assert 1\nFAILED tests/test_a.py::test_a[arr[0] is empty] - assert 2\n===== 2 failed in 0.02s =====\n';
  assert.deepEqual(failingTests(out).map((w) => w.title).sort(), ['test_a[arr[0] is empty]', 'test_a[old]']);
});

test('[PR 118 last read] choosing only a file that replaced a folder stages nothing more than asked', () => {
  const repo = dir('stage-parent');
  git(repo, 'init', '-q'); write(path.join(repo, 'c', 'tracked.js'), 'x\n'); git(repo, 'add', 'c/tracked.js'); git(repo, 'commit', '-q', '-m', 'c');
  fs.rmSync(path.join(repo, 'c'), { recursive: true }); write(path.join(repo, 'c'), 'now a file\n');
  const r = run('stage.mjs', '--repo', repo, '--only', 'c');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /STAGE: not staged: c\/tracked\.js is changed too/);
});

test('[PR 118 last read] a bold "Expected:" inside a background paragraph keeps its sentence', async () => {
  const { ticketParts } = await tool('lines.mjs');
  const kinds = ticketParts('## Background\nThe old screen is slow. **Expected:** Hide Delete.\n- Log actions.').filter((p) => /Hide Delete/.test(p.text)).map((p) => p.kind);
  assert.deepEqual(kinds, ['']);
});

test('[PR 118 last read] a round\'s failing test after "| " and a compiler error in a file with a space are shown', async () => {
  const { shortSummary, summaryLines } = await tool('run-summary.mjs');
  const round = shortSummary(['  | CHECK_SUMMARY — full output: /log', '  |   FAIL my.test.js > saves', '  |   Tests: 1 failed, 1 total', ...Array.from({ length: 30 }, (_, i) => `note ${i}`)].join('\n'), { failed: true }).join('\n');
  assert.match(round, /FAIL my\.test\.js > saves/, round);
  const out = path.join(root, 'space-c.log');
  fs.writeFileSync(out, ['src/my file.c:2:9: error: missing expression', ...Array.from({ length: 30 }, (_, i) => `note ${i}`)].join('\n'));
  assert.match(summaryLines({ status: 'failed', stdout: out, stderr: '' }).join('\n'), /src\/my file\.c:2:9: error: missing expression/);
});
