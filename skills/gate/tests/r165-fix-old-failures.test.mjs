// 2026-12-22 (owner, 1.6.5 item 3: "the tool runs each untouched failing test file alone there, on the task's copy and on a
// copy of the base commit there, by the same receipt rules"). Review findings B10 to B17 and B20, one or more tests each:
//   B10 the base run's logs and saved command are masked, and its output is bounded; B11 the test machine stays held for the
//   whole comparison; B12 the base run uses the pinned Node; B13 no word of the base run names a place outside the base copy;
//   B14 a task saved with no base uses the configured one; B15 every file is compared there, inside one total time limit;
//   B16 an old failure is the same test of the same file; B17 a path with a space is compared; B20 the page says so.
// The second PC is Node itself under the name "ssh", playing the machine in this test's own temp folder ("C:/R/..." there is
// <root>/pc2/... here), as r165-old-failures-there.test.mjs. On Windows it hands a test command to the real cmd.exe, as the
// ssh server there does, so the quoting is proven by that shell. Nothing reaches a real host. Temp folders only.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RUN_THERE, askSecondPc } from './second-pc-fixture.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const taskTool = path.resolve(scripts, '..', '..', '..', 'scripts', 'remote', 'task-folder.mjs');
const slash = (p) => String(p).replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-fix-old-'))));
for (const d of ['state', 'locks', 'pc2']) fs.mkdirSync(`${root}/${d}`, { recursive: true });
process.env.SANAD_STATE_DIR = `${root}/state`;
process.env.SANAD_CHECK_LOCK_DIR = `${root}/locks`;
fs.writeFileSync(`${root}/gitconfig`, '[user]\n\tname = There Test\n\temail = there@example.invalid\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = `${root}/gitconfig`;
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.NODE_TEST_CONTEXT;   // the runs alone start node --test themselves; inside a test run it would run nothing
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const tool = (name) => import(pathToFileURL(path.join(scripts, name)).href);

// The stand-in second PC. Each line it gets goes to calls.log with the names of the lock files then held for it here.
const ssh = `${root}/${process.platform === 'win32' ? 'ssh.exe' : 'ssh'}`;
fs.copyFileSync(process.execPath, ssh);
if (process.platform !== 'win32') fs.chmodSync(ssh, 0o755);
const PC2 = `
const fs = require('fs'), cp = require('child_process');
const R = process.env.R165_PC2;
let line = process.argv[process.argv.length - 1], locks = [];
try { locks = fs.readdirSync(process.env.SANAD_STATE_DIR + '/test-machine/pc2'); } catch {}
fs.appendFileSync(process.env.R165_LOG, JSON.stringify({ line, locks }) + '\\n');
line = line.replace(/^set "PATH=[^"]*" && /, '');
const map = (s) => s.replace(/[A-Za-z]:[\\\\/]R(?=[\\\\/])/g, R).replace(/\\\\/g, '/');
const m = /^cd \\/d ("[^"]+"|\\S+) && ([\\s\\S]*)$/.exec(line);
if (!m) process.exit(/^if exist /.test(line) ? 0 : 1);
const dir = map(m[1].replace(/"/g, '')), rest = m[2];
const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
${RUN_THERE}
const run = (exe, args, more) => runThere(exe, args, { cwd: dir, env, ...more });
if (rest.startsWith('git rev-parse HEAD^^{tree}')) {
  const g = (...a) => cp.execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  process.stdout.write(g('rev-parse', 'HEAD^{tree}') + g('diff', 'HEAD', '--name-status', '--no-renames') + g('ls-files', '--others', '--exclude-standard', '-t'));
  process.exit(0);
}
const words = (rest.match(/"[^"]*"|\\S+/g) || []).map((w) => map(w.replace(/"/g, '')));
if (/sanad-task-folder\\.mjs$/.test(words[1] || '')) run(process.execPath, words.slice(1));
if (words[0] === 'node') {
  if (process.platform === 'win32') run(process.env.ComSpec || 'cmd.exe', ['/d', '/c', '"cd /d "' + dir + '" && ' + map(rest) + '"'], { windowsVerbatimArguments: true });
  run(process.execPath, words.slice(1));
}
process.exit(1);
`;
const sshHead = ['-e', PC2, 'pc2'];
process.env.R165_PC2 = `${root}/pc2`;
process.env.R165_LOG = `${root}/calls.log`;
const calls = () => { try { return fs.readFileSync(`${root}/calls.log`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

const git = (repo, ...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const failing = (title, before = '') => `import test from 'node:test';\nimport assert from 'node:assert/strict';\n${before}test('${title}', () => { assert.equal(1, 2); });\n`;
const NODE_LOG = (list) => [...list.map((w) => `✖ ${w[1]} (1ms)`), `ℹ tests ${list.length}`, '', '✖ failing tests:', '',
  ...list.flatMap((w) => [`test at ${w[0]}:3:1`, `✖ ${w[1]} (1ms)`, '  AssertionError [ERR_ASSERTION]: no', ''])].join('\n') + '\n';

let n = 0;
/** A repository whose change adds a line to lib.mjs, its clone and task folder "there"; `base`, `change`: more files. */
async function task({ words, base = {}, change = {}, saved = 'base', config = {}, more = {} }) {
  const name = `t${++n}`, repo = `${root}/${name}`, notes = `${root}/notes-${name}`;
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  for (const [f, t] of Object.entries({ 'lib.mjs': 'export const a = 1;\n', ...base })) write(`${repo}/${f}`, t);
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'branch', 'base');
  for (const [f, t] of Object.entries({ 'lib.mjs': 'export const a = 2;\n', ...change })) { if (t === null) fs.rmSync(`${repo}/${f}`); else write(`${repo}/${f}`, t); }
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'the change');
  const project = `C:/R/App-${name}`;
  for (const [k, v] of Object.entries({ 'sanad.remoteHost': 'pc2', 'sanad.remoteRepo': project, ...config })) git(repo, 'config', k, v);
  (await tool('notes-dir.mjs')).writeTask(notes, { repo, base: saved, sides: [] });
  askSecondPc(repo, { state: process.env.SANAD_STATE_DIR, notes });
  const { taskOf } = await import(pathToFileURL(taskTool).href);
  const t = taskOf(repo), local = (p) => p.replace(/^C:\/R/, `${root}/pc2`);
  execFileSync('git', ['clone', '-q', repo, local(project)], { windowsHide: true, stdio: 'ignore' });
  fs.copyFileSync(taskTool, `${local(project)}/.git/sanad-task-folder.mjs`);
  execFileSync(process.execPath, [taskTool, 'prepare', '--project', local(project), '--folder', local(t.folder), '--name', t.name, '--commit', git(repo, 'rev-parse', 'HEAD'), '--owner', repo, '--machine', 'here'], { windowsHide: true, stdio: 'ignore' });
  const line = typeof words === 'function' ? words(t.folder) : words;
  const spec = { executable: ssh, args: [...sshHead, `cd /d ${t.folder} && ${line}`], cwd: repo, outputRoot: `${notes}/evidence`, timeoutMs: 120000, ...more };
  return { repo, notes, spec, folder: t.folder, tree: git(repo, 'rev-parse', 'HEAD^{tree}') };
}
let logs = 0;
const log = (text) => { const file = `${root}/log-${++logs}.log`; fs.writeFileSync(file, text); return file; };
/** A suite's failed receipt on the test machine that names each [file, title] of `list` as failing. */
const suiteOf = (t, list) => ({ status: 'failed', nativeExitCode: 1, signal: null, reason: null, runId: 'suite', stdout: log(NODE_LOG(list)), stderr: '', source: { toplevel: t.repo, treeBefore: t.tree, treeAfter: t.tree } });
/** The comparison of that suite. The run in the task's folder is a stand-in (`here`) unless `real`; the base runs go to the stand-in PC. */
async function compare(t, list, { real = false, here = (spec) => list.filter((w) => spec.args.at(-1).includes(w[0])), before = () => {}, limitMs } = {}) {
  const { runCommand } = await tool('evidence.mjs');
  const ran = [], from = calls().length;
  const run = async (spec) => {
    ran.push(spec); before(ran.length);
    return real ? runCommand(spec) : { ...suiteOf(t, here(spec)), runId: `here-${ran.length}` };
  };
  const r = await (await tool('old-failures.mjs')).checkOldFailures({ receipt: suiteOf(t, list), spec: t.spec, notesDir: t.notes, run, ...(limitMs === undefined ? {} : { limitMs }) });
  assert.equal(r.receipt.status, 'failed', 'the suite stays failed');
  const mine = calls().slice(from);
  return { text: r.lines.join('\n'), ran, calls: mine, base: mine.filter((c) => /-sanad-old-.* && node /.test(c.line)) };
}
const baseRun = (t, k = 1) => {
  const at = `${t.notes}/evidence/old-failures/base-${k}`, dir = `${at}/${fs.readdirSync(at)[0]}`, read = (f) => fs.readFileSync(`${dir}/${f}`, 'utf8');
  return { meta: JSON.parse(read('metadata.json')), raw: read('metadata.json'), out: read('stdout.log'), err: read('stderr.log') };
};

test('[1.6.5 B10] the base run\'s logs and its saved command are masked, as every other check\'s', async () => {
  const says = "console.log('password=hunter2-value and corp-value-77');\nconsole.error('corp-value-77');\n";
  const t = await task({ words: 'node --test --test-name-pattern=corp-value-77 a.test.mjs', base: { 'a.test.mjs': failing('old corp-value-77', says) }, more: { secrets: ['corp-value-77'] } });
  await compare(t, [['a.test.mjs', 'old [REDACTED]']]);
  const r = baseRun(t);
  assert.match(r.out, /password=\[REDACTED\]/, r.out);
  assert.doesNotMatch(r.out + r.err + r.raw, /hunter2-value|corp-value-77/);
  assert.match(r.raw, /--test-name-pattern=\[REDACTED\]/);
});

test('[1.6.5 B10] a base run over the suite\'s output limit is stopped, says so in its receipt, and nothing is called old', async () => {
  const t = await task({ words: 'node --test a.test.mjs', base: { 'a.test.mjs': failing('old', "console.log(('x'.repeat(99) + '\\n').repeat(400));\n") }, more: { maxBytes: 4000 } });
  const { text } = await compare(t, [['a.test.mjs', 'old']]);
  const r = baseRun(t);
  assert.match(String(r.meta.reason), /Evidence exceeded its byte bound/, r.raw);
  assert.ok(r.out.length < 5000, `${r.out.length} characters kept`);
  assert.doesNotMatch(text, /^OLD FAILURE:/m, text);
});

test('[1.6.5 B10] a name with a masked value is never called old: two tests can differ only there', async () => {
  const t = await task({ words: 'node --test a.test.mjs', base: { 'a.test.mjs': failing('refuses corp-value-77') }, more: { secrets: ['corp-value-77', 'corp-value-88'] } });
  const { text } = await compare(t, [['a.test.mjs', 'refuses [REDACTED]']]);
  assert.match(text, /^OLD FAILURES NOT CHECKED: a\.test\.mjs — the name of a failing test holds a masked value/m, text);
});

test('[1.6.5 B11] a second hold of one process keeps the machine until the last one ends', async () => {
  const { holdTestMachine, lockDir } = await tool('test-machine-lock.mjs');
  const files = () => { try { return fs.readdirSync(lockDir('hold-host')); } catch { return []; } };
  const outer = await holdTestMachine('hold-host', 'check', 'old-failures', { say: () => {} });
  const at = JSON.parse(fs.readFileSync(path.join(lockDir('hold-host'), files()[0]), 'utf8')).at;
  await new Promise((r) => setTimeout(r, 20));
  const [one, two] = await Promise.all([1, 2].map(() => holdTestMachine('hold-host', 'check', 'evidence', { say: () => {} })));
  one(); one();
  assert.deepEqual(files(), [`check-${process.pid}.json`], 'the first inner release keeps the lock');
  two();
  assert.deepEqual(files(), [`check-${process.pid}.json`], 'the inner releases keep the outer lock');
  assert.equal(JSON.parse(fs.readFileSync(path.join(lockDir('hold-host'), files()[0]), 'utf8')).at, at, 'the hold keeps its first time');
  outer();
  assert.deepEqual(files(), [], 'the last release removes it');
  const again = await holdTestMachine('hold-host', 'check', 'evidence', { say: () => {} });
  assert.equal(files().length, 1); again(); assert.deepEqual(files(), []);
});

test('[1.6.5 B11] a hold added to a live one still waits for a kept lock (control)', { skip: process.env.GITHUB_ACTIONS !== 'true' && 'time limit: runs on GitHub only' }, async () => {
  const { holdTestMachine, keepLocked } = await tool('test-machine-lock.mjs');
  const outer = await holdTestMachine('kept-host', 'check', 'old-failures', { say: () => {} });
  const kept = keepLocked('kept-host', { pids: [process.pid] });
  assert.equal(await holdTestMachine('kept-host', 'check', 'evidence', { waitMs: 60, stepMs: 20, say: () => {} }), null);
  fs.rmSync(kept);
  outer();
});

test('[1.6.5 B11, B15] six failing files: each is compared there, and the machine is held from the first run to the removal of the copy', async () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => `${x}.test.mjs`);
  const t = await task({ words: `node --test ${names.join(' ')}`, base: Object.fromEntries(names.map((f) => [f, failing(`old ${f[0]}`)])) });
  const { text, calls: mine, base } = await compare(t, names.map((f) => [f, `old ${f[0]}`]), { real: true });
  for (const c of mine) assert.deepEqual(c.locks, [`check-${process.pid}.json`], `not held during: ${c.line}`);
  assert.equal(base.length, 6, text);
  for (const f of names) assert.match(text, new RegExp(`^OLD FAILURE: ${f.replace(/\./g, '\\.')} — fails alone on pc2 `, 'm'), text);
  assert.doesNotMatch(text, /NOT CHECKED|NOT REMOVED/, text);
});

test('[1.6.5 B15] the whole comparison has one time limit, and the files not reached are named', async () => {
  const names = ['a.test.mjs', 'b.test.mjs', 'c.test.mjs'], now = Date.now;
  const t = await task({ words: `node --test ${names.join(' ')}`, base: Object.fromEntries(names.map((f) => [f, failing('old')])) });
  let passed = 0;
  Date.now = () => now() + passed;
  try {
    // The clock passes the limit while the second file runs.
    const { text, ran, base } = await compare(t, names.map((f) => [f, 'old']), { before: (k) => { if (k === 2) passed = 31 * 60 * 1000; } });
    assert.match(text, /^OLD FAILURE: a\.test\.mjs /m, text);
    assert.match(text, /^OLD FAILURES NOT CHECKED: b\.test\.mjs, c\.test\.mjs — not reached: the comparison on pc2 stops after 30 minutes in all; the suite stays failed$/m, text);
    assert.equal(ran.length, 2); assert.equal(base.length, 1);
    assert.doesNotMatch(text, /NOT REMOVED/, text);
  } finally { Date.now = now; }
});

test('[1.6.5 B12] the base run has the pinned Node first on its path, as the task\'s own runs there', async () => {
  const t = await task({ words: 'node --test a.test.mjs', base: { 'a.test.mjs': failing('old') }, config: { 'sanad.remoteNode': 'C:/node20/node.exe' } });
  const { calls: mine, base } = await compare(t, [['a.test.mjs', 'old']]);
  assert.equal(base.length, 1, mine.map((c) => c.line).join('\n'));
  assert.ok(base[0].line.startsWith('set "PATH=C:\\node20;%PATH%" && cd /d "C:/R/'), base[0].line);
  assert.equal(baseRun(t).meta.remote.pinnedNodeFirst, true);
});

test('[1.6.5 B13] a word that names a place outside the base copy is refused, before any run', async () => {
  const outside = [(f) => `--require ${f}/setup.cjs`, (f) => `--require=${f.replace(/\//g, '\\')}\\setup.cjs`, (f) => `--import file:///${f}/setup.cjs`, (f) => `--require ../${f.split('/').pop()}/setup.cjs`,
    () => '--require /R/setup.cjs', () => '--env-file=C:setup.env', () => '--require C:/R/APP~1/setup.cjs'];
  const t = await task({ words: 'node --test a.test.mjs', base: { 'a.test.mjs': failing('old'), 'setup.cjs': '' }, change: { 'setup.cjs': 'global.x = 1;\n' } });
  // The program itself too: one from the task's folder there (its own packages, an editable install).
  for (const words of [...outside.map((option) => `node --test ${option(t.folder)} a.test.mjs`), `${t.folder}/bin/node.exe --test a.test.mjs`]) {
    const { text, ran, base } = await compare({ ...t, spec: { ...t.spec, args: [...sshHead, `cd /d ${t.folder} && ${words}`] } }, [['a.test.mjs', 'old']]);
    assert.match(text, /^OLD FAILURES NOT CHECKED: a\.test\.mjs — the suite command has no certain way to run one file alone/m, `${words}: ${text}`);
    assert.equal(ran.length + base.length, 0, words);
  }
});

test('[1.6.5 B13] an unchanged file inside the copy is still loaded there (control)', async () => {
  const t = await task({ words: 'node --test --require ./setup.cjs a.test.mjs', base: { 'a.test.mjs': failing('old'), 'setup.cjs': '' } });
  const { text } = await compare(t, [['a.test.mjs', 'old']]);
  assert.match(text, /^OLD FAILURE: a\.test\.mjs /m, text);
});

test('[1.6.5 B13] here: a path of this tree glued to its option (-c<path>) runs nothing', async () => {
  const t = await task({ words: 'node --test a.test.mjs', base: { 'tests/test_a.py': 'x\n', 'conf.ini': '[pytest]\n' } });
  const text = 'FAILED tests/test_a.py::test_old - assert 1 == 2\n===== 1 failed in 0.02s =====\n';
  let ran = 0;
  const r = await (await tool('old-failures.mjs')).checkOldFailures({ receipt: { ...suiteOf(t, []), stdout: log(text) }, notesDir: t.notes,
    spec: { executable: 'pytest', args: [`-c${t.repo}/conf.ini`, 'tests/'], cwd: t.repo }, run: async () => { ran++; return null; } });
  assert.match(r.lines.join('\n'), /no certain way to run one file alone/);
  assert.equal(ran, 0);
});

test('[1.6.5 B14] a task saved with no base is compared with the configured integration branch', async () => {
  const t = await task({ words: 'node --test a.test.mjs', base: { 'a.test.mjs': failing('old') }, saved: '', config: { 'sanad.integration': 'develop' } });
  git(t.repo, 'update-ref', 'refs/remotes/origin/develop', 'base');
  const { text } = await compare(t, [['a.test.mjs', 'old']]);
  assert.match(text, /^OLD FAILURE: a\.test\.mjs — fails alone on pc2 /m, text);
  assert.doesNotMatch(text, /names no base/);
});

// A runner that reads the file as part of a name (Jest, Vitest) can run another file that ends the same way.
const JEST = (list) => list.map(([f, title]) => `FAIL ${f}\n  ● ${title}\n\n    expect(1).toBe(2)\n`).join('\n') + '\nTests:       1 failed, 1 total\n';
async function jestHere(files, { here, base, change = {} }) {
  const t = await task({ words: 'node --test a.test.mjs', base: Object.fromEntries(files.map((f) => [f, '1;\n'])), change });
  const r = await (await tool('old-failures.mjs')).checkOldFailures({ receipt: { ...suiteOf(t, []), stdout: log(JEST(here)) }, notesDir: t.notes, spec: { executable: 'jest', args: [], cwd: t.repo },
    run: async (s) => ({ ...suiteOf(t, []), stdout: log(JEST(slash(s.cwd).startsWith(t.repo) ? here : base)) }) });
  return r.lines.join('\n');
}
test('[1.6.5 B16] the same title failing in another file on the base is no old failure (here)', async () => {
  const text = await jestHere(['saves.test.js', 'web/saves.test.js'], { here: [['saves.test.js', 'saves']], base: [['web/saves.test.js', 'saves']] });
  assert.doesNotMatch(text, /^OLD FAILURE:/m, text);
  assert.match(text, /^OLD FAILURES NOT CHECKED: saves\.test\.js — "saves" fails here, and the failed run on the base commit [0-9a-f]{7} names no failing test of this file/m, text);
});

test('[1.6.5 B16] the same title failing in another file on the base is no old failure (on the test machine), also a file only the base has', async () => {
  // The file passes on the base; what fails there under that title is a file the change removed.
  const t = await task({ words: 'node --test saves.test.mjs',
    base: { 'saves.test.mjs': "import test from 'node:test';\nimport './gone/saves.test.mjs';\ntest('fine', () => {});\n", 'gone/saves.test.mjs': failing('saves') }, change: { 'gone/saves.test.mjs': null } });
  const { text, base } = await compare(t, [['saves.test.mjs', 'saves']]);
  assert.equal(base.length, 1, text);
  assert.doesNotMatch(text, /^OLD FAILURE:/m, text);
  assert.match(text, /^OLD FAILURES NOT CHECKED: saves\.test\.mjs — "saves" fails here/m, text);
});

test('[1.6.5 B16] the same file and title failing on the base is old, beside another file that fails too (control)', async () => {
  const both = [['saves.test.js', 'saves'], ['web/saves.test.js', 'other']];
  const text = await jestHere(['saves.test.js', 'web/saves.test.js'], { here: both, base: both });
  assert.match(text, /^OLD FAILURE: saves\.test\.js /m, text);
  assert.match(text, /^OLD FAILURE: web\/saves\.test\.js /m, text);
});

test('[1.6.5 B17] a test file and a folder with a space are compared there, each as one word', async () => {
  const file = 'my tests/old name.test.mjs';
  const t = await task({ words: `node --test "${file}" b.test.mjs`, base: { [file]: failing('old spaced'), 'b.test.mjs': failing('old b') } });
  const { text, ran, base } = await compare(t, [[file, 'old spaced'], ['b.test.mjs', 'old b']], { real: true });
  assert.match(text, /^OLD FAILURE: my tests\/old name\.test\.mjs — fails alone on pc2 /m, text);
  assert.match(text, /^OLD FAILURE: b\.test\.mjs /m, text);
  assert.ok(ran[0].args.at(-1).endsWith(` && node --test "${file}"`), ran[0].args.at(-1));
  assert.ok(base[0].line.endsWith(` && node --test "${file}"`), base[0].line);
});

test('[1.6.5 B17] a line with any other special character is still not read, and a name that starts with "-" is no option', async () => {
  const old = await tool('old-failures.mjs');
  const t = await task({ words: 'node --test a.test.mjs', base: { 'a.test.mjs': failing('old'), '-dash.test.mjs': failing('old') } });
  const here = (command) => old.suiteCommandHere({ ...t.spec, args: [...sshHead, `cd /d ${t.folder} && ${command}`] });
  assert.deepEqual((await here('node --test "my tests/a b.test.mjs" c.test.mjs') || {}).args, ['--test', 'my tests/a b.test.mjs', 'c.test.mjs'], 'each quoted word stays one word');
  for (const bad of ['"a&b.test.mjs"', '"a %X%.test.mjs"', '"a^b c.test.mjs"', '"a (b).test.mjs"', '"a!b c.test.mjs"', '"my tests\\"', '"a b"c', 'a"b c"', '"a b', "'a b.test.mjs'", '""', '"a\tb.test.mjs"']) {
    assert.equal(await here(`node --test ${bad}`), null, bad);
  }
  const { ran } = await compare(t, [['-dash.test.mjs', 'old']], { here: () => [['-dash.test.mjs', 'old']] });
  assert.ok(ran[0].args.at(-1).endsWith(' && node --test ./-dash.test.mjs'), ran[0].args.at(-1));
});

test('[1.6.5 B17] pytest: a new case of a test in a file with a space is named by its case', async () => {
  const { failingTests } = await tool('old-failures.mjs');
  const out = 'FAILED my tests/test_a.py::test_a[new] - assert 1 == 2\n===== 1 failed in 0.02s =====\n';
  assert.deepEqual(failingTests(out), [{ file: 'my tests/test_a.py', title: 'test_a[new]' }]);
});

test('[1.6.5 B20] the page says a suite on the test machine is compared there', () => {
  const page = fs.readFileSync(path.join(scripts, '..', '..', 'sanad', 'reference', 'loop-rare-cases.md'), 'utf8');
  assert.doesNotMatch(page, /stays not checked there/);
  assert.match(page, /A suite that ran on the test machine is compared there/);
});
