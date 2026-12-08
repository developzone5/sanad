// 2026-12-08 (owner): "the install tests the change only. ... (a) before the write, the installer runs only the test files
// this change added or edited, plus time-limit-list.test.mjs; every other test runs after the write, in the background
// check ..., with the undo on failure as today. (b) Before an undo, every failed test file runs once more alone; the undo
// happens only if it fails again. (c) A lock whose process is gone is cleared with one line said."
// The real installer runs on a fixture tree (its root line is rewritten to the fixture; the real ~/.claude is never
// touched), with one PC (no sanad.remoteHost), so its background check runs both suites here. Every test file of the
// fixture writes one line per run into marks/runs.txt: its tag and the live page a.md at that moment ("old" before the
// write, "new" after it). No test here sets a time limit: each waits for the installer, or for `wait <release>`, to end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const top = path.resolve(here, '../..');
const slash = (v) => v.replaceAll('\\', '/');
const lists = await import(pathToFileURL(path.join(top, 'scripts/install-lists.mjs')).href);

function gitBash() {
  if (process.platform !== 'win32') return { exe: 'bash', tools: '' };
  try {
    const exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
    const tools = path.resolve(exec, '..', '..', '..', 'usr', 'bin');
    if (fs.existsSync(path.join(tools, 'bash.exe'))) return { exe: path.join(tools, 'bash.exe'), tools };
  } catch { /* no git on PATH: plain bash */ }
  return { exe: 'bash', tools: '' };
}
const BASH = gitBash();
const text = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const lines = (s) => String(s).split(/\r?\n/);

// A test file of the fixture: it writes "<tag> <live a.md>" into marks/runs.txt, then fails when `fail` says so.
//   fail: 'never' | 'after-write-once' (fails the first time it runs after the write, passes after) | 'after-write' (always after it)
const markTest = (marks, liveDoc, tag, fail = 'never', esm = false) => [
  esm ? "import fs from 'node:fs'; import { test } from 'node:test';" : "const fs = require('node:fs'); const { test } = require('node:test');",
  `// ${tag}: it names a.md`,
  `test(${JSON.stringify(tag + ' runs')}, () => {`,
  `  const live = fs.readFileSync(${JSON.stringify(liveDoc)}, 'utf8').trim() === 'new text' ? 'new' : 'old';`,
  `  fs.appendFileSync(${JSON.stringify(marks + '/runs.txt')}, ${JSON.stringify(tag)} + ' ' + live + '\\n');`,
  `  const lock = ${JSON.stringify(path.dirname(path.dirname(path.dirname(path.dirname(liveDoc)))) + '/backups/.install.lock')};`,
  "  const read = (n) => { try { return fs.readFileSync(lock + '/' + n, 'utf8').trim(); } catch { return 'none'; } };",
  `  fs.appendFileSync(${JSON.stringify(marks + '/lock.txt')}, ${JSON.stringify(tag)} + ' pid=' + read('pid') + ' owner=' + read('owner') + '\\n');`,
  ...(fail === 'after-write-once' ? [`  if (live === 'new' && !fs.existsSync(${JSON.stringify(marks + '/' + tag + '.failed')})) {`,
    `    fs.writeFileSync(${JSON.stringify(marks + '/' + tag + '.failed')}, '1'); throw new Error('${tag} fails once after the write'); }`] : []),
  ...(fail === 'after-write' ? [`  if (live === 'new') throw new Error('${tag} fails after the write');`] : []),
  '});', ''].join('\n');

function fixture(t, { flaky = 'never' } = {}) {
  const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-install-scope-'))));
  const base = root + '/base', cand = root + '/candidate', live = root + '/live', marks = root + '/marks';
  fs.mkdirSync(marks); fs.mkdirSync(root + '/home');
  const put = (folder, rel, content) => { const target = path.join(folder, rel); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content); };
  const liveDoc = live + '/claude/skills/gate/reference/a.md';
  for (const folder of [base, cand, live]) {
    put(folder, 'claude/skills/gate/reference/a.md', 'old text\n');
    put(folder, 'claude/hooks/tests/time-limit-list.test.mjs', markTest(marks, liveDoc, 'time-limit-list', 'never', true));
    put(folder, 'claude/hooks/tests/names-a.test.cjs', markTest(marks, liveDoc, 'hooks-names-a'));
    put(folder, 'claude/skills/gate/tests/names-a.test.cjs', markTest(marks, liveDoc, 'gate-names-a'));
    put(folder, 'claude/skills/gate/tests/edited.test.cjs', markTest(marks, liveDoc, 'edited'));
    put(folder, 'claude/skills/gate/tests/flaky.test.cjs', markTest(marks, liveDoc, 'flaky', flaky));
    for (const rel of ['scripts/install-lists.mjs', 'scripts/remote/remote-suites.sh', 'scripts/remote/skipped-files.mjs', 'skills/gate/scripts/test-machine-lock.mjs', 'skills/gate/scripts/is-main.mjs']) {
      put(folder, 'claude/' + rel, fs.readFileSync(path.join(top, rel), 'utf8').replaceAll('\r\n', '\n'));
    }
  }
  // The change: the page a.md and the test file edited.test.cjs (one line more).
  put(cand, 'claude/skills/gate/reference/a.md', 'new text\n');
  put(cand, 'claude/skills/gate/tests/edited.test.cjs', markTest(marks, liveDoc, 'edited') + '// edited with a.md\n');
  const source = fs.readFileSync(path.join(top, 'scripts/workflow-install.sh'), 'utf8').replaceAll('\r\n', '\n');
  const rootLine = 'C="$HOME/.claude"; A="$HOME/.agents/skills"; X="$HOME/.codex"';
  assert.equal(source.split(rootLine).length, 2);
  fs.writeFileSync(root + '/install.sh', source.replace(rootLine, `C='${live}/claude'; A='${live}/agents/skills'; X='${live}/codex'`));
  fs.writeFileSync(root + '/gitconfig', '');
  const env = { ...process.env, SANAD_E2E_RUN: 'none', SANAD_REPLAY: 'none', GIT_CONFIG_GLOBAL: root + '/gitconfig', GIT_CONFIG_NOSYSTEM: '1',
    SANAD_STATE_DIR: root + '/state', WORKFLOW_TYPESCRIPT_RUNNER: 'fixture', HOME: root + '/home', USERPROFILE: root + '/home' };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH' || ['NODE_TEST_CONTEXT', 'SANAD_INSTALL', 'SANAD_REVIEW', 'WORKFLOW_INSTALL_COPY'].includes(key) || key.startsWith('SANAD_SUITES')) delete env[key];
  }
  env.PATH = [BASH.tools, process.env.PATH ?? process.env.Path].filter(Boolean).join(path.delimiter);
  const names = [];
  const cmd = (args) => {
    const r = spawnSync(BASH.exe, [root + '/install.sh', ...args], { env, encoding: 'utf8', windowsHide: true });
    return { status: r.status, stdout: r.stdout, all: r.stdout + r.stderr };
  };
  t.after(() => {
    for (const n of names) cmd(['wait', n]);   // a background check of the fixture ends before its folder goes
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  });
  const backups = live + '/claude/backups';
  return {
    root, live, marks, backups, cmd,
    lock: backups + '/.install.lock',
    install: (name) => { names.push(name); return cmd([cand, base, name]); },
    runs: () => lines(text(marks + '/runs.txt')).filter(Boolean),
    doc: () => text(liveDoc),
    log: (name) => text(`${backups}/${name}/check.log`),
    releases: () => text(backups + '/RELEASES.md'),
    report: () => { fs.writeFileSync(root + '/report.md', 'The other engine read the release.\n'); return root + '/report.md'; },
  };
}
const hasLine = (out, line) => assert.ok(lines(out).includes(line), `missing line: ${line}\n${out}`);

test('(a) before the write only the test file the change edited and time-limit-list.test.mjs run; a test that only names a changed file runs after the write, in the background check', (t) => {
  const f = fixture(t);
  const r = f.install('scope');
  assert.equal(r.status, 0, r.all);
  hasLine(r.stdout, 'FAST PATH: the test files this change added or edited, and time-limit-list.test.mjs, run now; every other test runs in the background check after the install');
  hasLine(r.stdout, 'TESTS: hooks: time-limit-list.test.mjs');
  hasLine(r.stdout, 'TESTS: gate: edited.test.cjs');
  const w = f.cmd(['wait', 'scope']);
  assert.equal(w.status, 0, w.all);
  assert.match(w.stdout, /^KEPT scope: /m);
  const runs = f.runs();
  // before the write (the live page still old): the edited test and the time-limit list, nothing else
  assert.deepEqual(runs.filter((l) => l.endsWith(' old')).sort(), ['edited old', 'time-limit-list old'], runs.join('\n'));
  // after the write, in the background check: every test file of both suites
  for (const tag of ['time-limit-list', 'hooks-names-a', 'gate-names-a', 'edited', 'flaky']) assert.ok(runs.includes(`${tag} new`), `${tag} did not run in the background check\n${runs.join('\n')}`);
});

test('(a) changedTests: a changed or added test file and time-limit-list.test.mjs; a test that only names a changed file, a removed test file and a missing time-limit list are not named', () => {
  const t = (name) => ({ name });
  const suites = { hooks: [t('time-limit-list.test.mjs'), t('reads-a.test.mjs'), t('new.test.mjs')], gate: [t('g.test.mjs'), t('sub/n.test.mjs'), t('other.test.mjs')] };
  const changed = ['claude/skills/gate/reference/a.md', 'claude/hooks/lib/code-paths.cjs', 'claude/hooks/tests/new.test.mjs', 'claude/skills/gate/tests/sub/n.test.mjs',
    'claude/skills/gate/tests/gone.test.mjs', 'claude/hooks/tests/time-limit-list.test.mjs'];
  assert.deepEqual(lists.changedTests(changed, suites), { hooks: ['new.test.mjs', 'time-limit-list.test.mjs'], gate: ['sub/n.test.mjs'] });
  assert.deepEqual(lists.changedTests(['claude/hooks/stop-gate.js'], suites), { hooks: ['time-limit-list.test.mjs'], gate: [] }, 'a code change alone: the time-limit list only');
  assert.deepEqual(lists.changedTests(['claude/hooks/stop-gate.js'], { hooks: [t('reads-a.test.mjs')], gate: [] }), { hooks: [], gate: [] }, 'no time-limit list in the tree: nothing');
  assert.equal(lists.changedTests(['claude/hooks/tests/my test.test.mjs'], { hooks: [t('my test.test.mjs')], gate: [] }), null, 'a name the command line cannot carry');
});

test('(b) a test file that fails in the background check runs once more alone; it passes there, so the release is kept', (t) => {
  const f = fixture(t, { flaky: 'after-write-once' });
  const r = f.install('flaky-kept');
  assert.equal(r.status, 0, r.all);
  const w = f.cmd(['wait', 'flaky-kept']);
  assert.equal(w.status, 0, w.all);
  assert.match(w.stdout, /^KEPT flaky-kept: /m);
  assert.match(f.log('flaky-kept'), /^SUITE gate: every test file that failed in the background check ran once more alone and passed, so the release is not undone: flaky\.test\.cjs \(log: /m);
  assert.equal(f.doc(), 'new text\n', 'the release stays');
  assert.deepEqual(f.runs().filter((l) => l.startsWith('flaky ')), ['flaky new', 'flaky new'], 'it ran in the suite, then once alone');
  hasLine(w.stdout, 'REVIEW: still open for flaky-kept — bash ~/.claude/scripts/workflow-install.sh review flaky-kept keep|undo <report file> ["why"]');
});

test('(b) a test file that fails again when it runs alone undoes the release, as before; it ran twice after the write', (t) => {
  const f = fixture(t, { flaky: 'after-write' });
  const r = f.install('flaky-undone');
  assert.equal(r.status, 0, r.all);
  const w = f.cmd(['wait', 'flaky-undone']);
  assert.equal(w.status, 2, w.all);
  hasLine(w.stdout, 'UNDONE flaky-undone: a test of the gate suite failed in the background check: flaky runs — the previous files are live again');
  assert.equal(f.doc(), 'old text\n', 'the old page is back');
  assert.equal(f.runs().filter((l) => l === 'flaky new').length, 2, 'once in the suite, once alone: ' + f.runs().join('\n'));
  assert.equal(f.releases(), '');
});

test('(b) failedFiles: every file with a failing test, each once; a log that does not name each failure is null', () => {
  const log = ['ℹ tests 9', 'ℹ pass 6', 'ℹ fail 3', '', '✖ failing tests:', '',
    'test at hooks\\tests\\a.test.mjs:1:1', '✖ one (5ms)', '  boom', '',
    'test at hooks\\tests\\sub\\b.test.mjs:2:1', '✖ two (5ms)', '  boom', '',
    'test at hooks\\tests\\a.test.mjs:9:1', '✖ three (5ms)', '  boom', ''].join('\n');
  assert.deepEqual(lists.failedFiles(log), ['a.test.mjs', 'sub/b.test.mjs']);
  assert.equal(lists.failedFiles(log.replace('ℹ fail 3', 'ℹ fail 4')), null, 'a count that differs');
  assert.equal(lists.failedFiles('ℹ fail 1\n'), null, 'no failing-tests part');
  // review (Codex): a file in a folder named tests inside the suite keeps its whole path
  const nested = ['ℹ tests 2', 'ℹ pass 1', 'ℹ fail 1', '', '✖ failing tests:', '', 'test at checks\\tests\\basic.test.mjs:1:1', '✖ one (5ms)', '  boom', ''].join('\n');
  assert.deepEqual(lists.failedFiles(nested), ['checks/tests/basic.test.mjs']);
  assert.equal(lists.suiteFile('C:/x/live/claude/hooks/tests/sub/a.test.mjs'), 'sub/a.test.mjs');
  assert.equal(lists.suiteFile('hooks\\tests\\a.test.mjs'), 'a.test.mjs');
  // the background check of 2026-12-08: a log printed from the suite's parent folder names "tests\x"
  assert.equal(lists.suiteFile('tests\\change-set.test.mjs'), 'change-set.test.mjs');
  assert.equal(lists.suiteFile('./tests/sub/b.test.mjs'), 'sub/b.test.mjs');
});

test('(b) review: two failed tests that share a title each need a pass of their own in the run alone; a skipped one is no pass', () => {
  const log = ['ℹ tests 3', 'ℹ pass 1', 'ℹ fail 2', '', '✖ failing tests:', '',
    'test at a.test.mjs:1:1', '✖ same (5ms)', '  boom', '', 'test at a.test.mjs:9:1', '✖ same (5ms)', '  boom', ''].join('\n');
  assert.equal(lists.passedAlone(log, '✔ same (1ms)\n✔ same (2ms)\nℹ pass 2\nℹ fail 0\n', 'a.test.mjs'), true);
  assert.equal(lists.passedAlone(log, '✔ same (1ms)\nℹ pass 1\nℹ fail 0\n', 'a.test.mjs'), false, 'one pass for two failures');
  const one = log.replace('ℹ fail 2', 'ℹ fail 1').split('test at a.test.mjs:9:1')[0];
  assert.equal(lists.passedAlone(one, '✔ same (1ms)\n﹣ same (0.1ms) # SKIP\nℹ pass 1\nℹ fail 0\n', 'a.test.mjs'), false, 'the same title skipped');
});

// A process id of the shell that runs the installer: one that has ended, or one that still runs (its stdin held open).
const endedPid = () => spawnSync(BASH.exe, ['-c', 'echo $$'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
function livePid() {
  const child = spawn(BASH.exe, ['-c', 'echo $$; read x'], { windowsHide: true });
  const pid = new Promise((resolve) => child.stdout.setEncoding('utf8').on('data', (c) => resolve(c.trim())));
  return { pid, end: () => new Promise((resolve) => { child.on('close', resolve); child.stdin.end('\n'); }) };
}
const leaveLock = (f, pid, note) => { fs.mkdirSync(f.lock, { recursive: true }); fs.writeFileSync(f.lock + '/owner', note + '\n'); if (pid !== null) fs.writeFileSync(f.lock + '/pid', pid + '\n'); };

test('(c) a lock whose process is gone is cleared with one LOCK line, and the install goes on', (t) => {
  const f = fixture(t);
  const pid = endedPid();
  assert.match(pid, /^\d+$/);
  leaveLock(f, pid, 'stopped-one, started 2026-12-07T21:00Z');
  const r = f.install('after-stop');
  assert.equal(r.status, 0, r.all);
  hasLine(r.stdout, `LOCK: cleared the lock of a stopped install (stopped-one, started 2026-12-07T21:00Z); its process ${pid} is gone`);
  assert.match(r.stdout, /^INSTALLED 2 changed, 0 removed\./m);
  assert.equal(fs.existsSync(f.lock), false, 'the lock is free when the install ends');
});

test('(c) a lock that stays: its process still runs, it names no process, or its stopped run was writing live files', async (t) => {
  const f = fixture(t);
  const holder = livePid();
  const pid = await holder.pid;
  try {
    leaveLock(f, pid, 'running-one, started 2026-12-08T05:00Z');
    const live = f.install('blocked-live');
    assert.equal(live.status, 1, live.all);
    hasLine(live.stdout, `ABORTED: another install is running (running-one, started 2026-12-08T05:00Z); nothing was changed. If none is running, remove ${f.lock}`);
    assert.ok(fs.existsSync(f.lock + '/pid'), 'a live holder keeps its lock');
  } finally { await holder.end(); }
  fs.rmSync(f.lock, { recursive: true, force: true });
  leaveLock(f, null, 'no-pid-one, started 2026-12-08T05:00Z');
  const none = f.install('blocked-none');
  assert.equal(none.status, 1, none.all);
  hasLine(none.stdout, `ABORTED: another install is running (no-pid-one, started 2026-12-08T05:00Z); nothing was changed. If none is running, remove ${f.lock}`);
  fs.rmSync(f.lock, { recursive: true, force: true });
  const note = 'half, writing live files since 2026-12-08T05:00Z; if it was killed, undo it by hand from /x/manifest.txt';
  leaveLock(f, endedPid(), note);
  const half = f.install('blocked-half');
  assert.equal(half.status, 1, half.all);
  hasLine(half.stdout, `ABORTED: a stopped install left its lock while it wrote live files (${note}); nothing was changed. Undo that install by hand from the manifest its note names, then remove ${f.lock}`);
  assert.ok(fs.existsSync(f.lock + '/owner'), 'the lock of a half-written install stays');
  assert.equal(f.doc(), 'old text\n', 'nothing was installed');
});

test('(c) review: a dead lock that another live process is taking over is not cleared by a second install', async (t) => {
  const f = fixture(t);
  leaveLock(f, endedPid(), 'stopped-one, started 2026-12-07T21:00Z');
  const taker = livePid();
  const pid = await taker.pid;
  try {
    fs.mkdirSync(f.lock + '.take');
    fs.writeFileSync(f.lock + '.take/pid', pid + '\n');
    const old = new Date('2026-12-07T21:00:00Z');   // older than a minute: its age alone no longer frees it, its live process keeps it
    fs.utimesSync(f.lock + '.take', old, old);
    const r = f.install('second-taker');
    assert.equal(r.status, 1, r.all);
    hasLine(r.stdout, `ABORTED: another install is running (stopped-one, started 2026-12-07T21:00Z); nothing was changed. If none is running, remove ${f.lock}`);
    assert.ok(fs.existsSync(f.lock + '/owner') && fs.existsSync(f.lock + '.take/pid'), 'the lock and the live taker\'s folder stay');
    assert.equal(f.doc(), 'old text\n');
  } finally { await taker.end(); }
});

test('(c) while an install runs, its lock names its process id', (t) => {
  const f = fixture(t);
  const r = f.install('noted');
  assert.equal(r.status, 0, r.all);
  // the edited test ran before the write, under the install's lock, and wrote what the lock held
  const seen = lines(text(f.marks + '/lock.txt')).filter((l) => l.startsWith('edited '));
  assert.ok(seen.length > 0, 'the edited test ran under the lock');
  assert.match(seen[0], /^edited pid=\d+ owner=noted, started \d{4}-\d\d-\d\dT\d\d:\d\dZ$/);
  assert.equal(fs.existsSync(f.lock), false, 'the lock is free when the install ends');
});
