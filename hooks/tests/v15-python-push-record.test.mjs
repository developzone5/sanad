import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 2026-12-15 (owner, 1.5.0 item 36): "Today Sanad could not push a finished, correct PR by itself. The push guard refused
// because the session record held 9 failed runs that were not real failures [...]. Fix the record, not the guard":
//  - a run meant to fail (the "before the fix" side of a proof) is recorded as a proof, never as a failed check;
//  - the proof record is made for pytest like for the other runners;
//  - a failed run older than a later passing run of the same check on the current final commit does not count against
//    the push;
//  - a command that is not a check of this task (a docker pull, a setup step) is never recorded as a check.
// What the guard accepts and refuses does not change: hooks/policy-guard.js runs here as it does for a real PreToolUse
// call, on a real git repository, and only the session record (hooks/lib/transcript-scan.js) differs.
// No Python is needed: a small node script stands in for pytest and prints pytest's output for the code it reads. The
// session log is built as the host writes it; every file is in this test's own temp folder; nothing is pushed.
const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plugin = path.resolve(hooks, '..');
const scanPath = path.join(hooks, 'lib', 'transcript-scan.js');
const redProof = path.join(plugin, 'skills', 'gate', 'scripts', 'red-proof.mjs');
const sanadMjs = path.join(plugin, 'skills', 'gate', 'scripts', 'sanad.mjs').replace(/\\/g, '/');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-v15-pyrecord-'))).replace(/\\/g, '/');
const state = root + '/state', tools = root + '/tools', tmp = root + '/tmp';
for (const d of [state, tools, tmp]) fs.mkdirSync(d, { recursive: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gitConfig = root + '/empty.gitconfig';
fs.writeFileSync(gitConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');
const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: root + '/projects', SANAD_CODEX_DIR: root + '/codex',
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp };
for (const k of Object.keys(env)) if (k === 'SANAD_STOP_NOTES' || k.startsWith('ORCA_') || k.startsWith('GIT_DIR') || k === 'GIT_WORK_TREE') delete env[k];
process.env.SANAD_STATE_DIR = state;   // the in-process scans below
const scan = require(scanPath);

// The stand-in for pytest. Tests: tests/test_calc.py::test_older (always passes), ::test_adds (when the file declares it;
// passes when calc.py adds), tests/test_more.py::test_muls (when that file is there; passes when calc.py multiplies).
// Path arguments pick the files; none runs every file. Output as `pytest -q` prints it.
const FAKE_PYTEST = `import fs from 'node:fs';
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const calc = read('calc.py');
const all = [];
all.push({ id: 'tests/test_calc.py::test_older', ok: true });
if (/def test_adds\\(/.test(read('tests/test_calc.py'))) all.push({ id: 'tests/test_calc.py::test_adds', ok: calc.includes('return a + b'), why: 'assert -1 == 5' });
if (/def test_muls\\(/.test(read('tests/test_more.py'))) all.push({ id: 'tests/test_more.py::test_muls', ok: calc.includes('return a * b'), why: 'assert 5 == 6' });
const files = process.argv.slice(2).filter((a) => a.startsWith('tests/'));
const run = files.length ? all.filter((t) => files.some((f) => t.id.startsWith(f))) : all;
const failed = run.filter((t) => !t.ok);
const out = [run.map((t) => (t.ok ? '.' : 'F')).join('') + ' '.repeat(40) + '[100%]'];
if (failed.length) {
  out.push('='.repeat(20) + ' short test summary info ' + '='.repeat(20));
  for (const t of failed) out.push('FAILED ' + t.id + ' - ' + t.why);
}
const passed = run.length - failed.length;
out.push((failed.length ? failed.length + ' failed, ' : '') + passed + ' passed in 0.02s');
console.log(out.join(String.fromCharCode(10)));
process.exit(failed.length ? 1 : 0);
`;
const fakePytest = tools + '/fake_pytest.mjs';
fs.writeFileSync(fakePytest, FAKE_PYTEST);

let seq = 0;
const at = () => new Date(Date.now() - 3600000 + (++seq) * 1000).toISOString();
const entry = (role, content, cwd, extra = {}) => ({ type: role, cwd, timestamp: at(), message: { role, content }, ...extra });
const say = (cwd, text) => [entry('assistant', [{ type: 'text', text }], cwd)];
const edit = (cwd, file) => { const id = 'e' + ++seq; return [entry('assistant', [{ type: 'tool_use', id, name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' } }], cwd), entry('user', [{ type: 'tool_result', tool_use_id: id, content: 'The file ' + file + ' has been updated successfully.', is_error: false }], cwd)]; };
// A shell call and its result as the host records them: a failed run's text starts with its exit code line.
const shell = (cwd, command, output, exit = 0) => {
  const id = 'b' + ++seq;
  return [entry('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command } }], cwd),
    entry('user', [{ type: 'tool_result', tool_use_id: id, content: (exit ? 'Exit code ' + exit + '\n' : '') + output, is_error: exit !== 0 }], cwd)];
};
// A completed independent reviewer run, as publishing.test.mjs records one.
const reviewer = (cwd) => {
  const id = 'reviewer' + ++seq;
  return [entry('assistant', [{ type: 'tool_use', id: id + '-call', name: 'Agent', input: { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.' } }], cwd),
    entry('user', [{ type: 'tool_result', tool_use_id: id + '-call', content: 'Async agent launched successfully.', is_error: false }], cwd, { toolUseResult: { isAsync: true, status: 'async_launched', agentId: id } }),
    { type: 'attachment', cwd, timestamp: at(), attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: '<task-notification>\n<task-id>' + id + '</task-id>\n<status>completed</status>\n<summary>Agent "Independent review" completed</summary>\n</task-notification>' } }];
};

let logs = 0;
const writeLog = (entries) => { const file = root + '/session-' + ++logs + '.jsonl'; fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join('')); return file; };
const scanOf = (entries) => scan.scanTranscript(writeLog(entries));
// The push, judged by the real push guard in a child process, exactly as a PreToolUse call.
function push(repo, entries) {
  const transcript = writeLog(entries);
  const r = spawnSync(process.execPath, [path.join(hooks, 'policy-guard.js')], { cwd: repo, encoding: 'utf8', env, windowsHide: true,
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: repo, transcript_path: transcript, tool_input: { command: 'git push origin HEAD:fix/calc' } }) });
  assert.equal(r.status, 0, r.stderr);
  const o = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput || {} : {};
  return { decision: o.permissionDecision || 'allow', reason: o.permissionDecisionReason || '', record: scan.scanTranscript(transcript) };
}

// A small Python project on its task branch, its base on origin/staging. withBug: the final commit also adds a test of
// a multiply the code gets wrong, so a real test fails on the final commit.
let repos = 0;
function project(withBug) {
  const repo = root + '/repo' + ++repos;
  fs.mkdirSync(repo + '/tests', { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env, windowsHide: true }).trim();
  const write = (f, text) => fs.writeFileSync(repo + '/' + f, text);
  git('init', '-q', '-b', 'staging'); git('config', 'core.autocrlf', 'false');
  write('calc.py', 'def add(a, b):\n    return a - b\n');
  write('tests/test_calc.py', 'from calc import add\n\ndef test_older():\n    assert add(0, 0) == 0\n');
  git('add', '--all'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  git('switch', '-q', '-c', 'fix/calc');
  const pytest = (...args) => { const r = spawnSync(process.execPath, [fakePytest, ...args], { cwd: repo, encoding: 'utf8', windowsHide: true }); return { out: r.stdout, exit: r.status }; };
  // The new test, first (the bug is still in the code).
  write('tests/test_calc.py', 'from calc import add\n\ndef test_older():\n    assert add(0, 0) == 0\n\ndef test_adds():\n    assert add(2, 3) == 5\n');
  if (withBug) write('tests/test_more.py', 'from calc import mul\n\ndef test_muls():\n    assert mul(2, 3) == 6\n');
  const red = pytest('-q', 'tests/test_calc.py');
  // The fix.
  write('calc.py', 'def add(a, b):\n    return a + b\n\ndef mul(a, b):\n    return ' + (withBug ? 'a + b' : 'a * b') + '\n');
  git('add', '--all'); git('commit', '-qm', 'fix: add adds');
  const green = pytest('-q', 'tests/test_calc.py');
  const full = pytest('-q');
  return { repo, git, red, green, full, tree: git('rev-parse', 'HEAD^{tree}') };
}

// The walk, from the first failing test to the push. Its runs, in order:
//  - the on-purpose failing run of the new test before the fix (`pytest -q tests/test_calc.py`, red);
//  - a round run, written with a leading `cd`, that stopped on a failing step (an earlier failed round);
//  - the fix;
//  - a setup command that fails: `docker pull … && pytest -q tests/test_calc.py` (the pull found no registry);
//  - the proof: red-proof.mjs on pytest (its old-code side red, its green side green);
//  - the final round, written without the `cd`: its step's evidence receipt of the exact tree passes, ROUND DONE;
//  - extra (only with withFailure): the full suite on the final commit, which fails for real;
//  - the reviewer, REVIEW: PASS, GATE: PASS.
function walk(p, withFailure) {
  const { repo } = p;
  const notes = root + '/notes' + repos;
  const roundCmd = 'node ' + sanadMjs + ' round --repo ' + repo + ' --notes ' + notes;
  const indent = (text) => text.trimEnd().split(/\r?\n/).map((l) => '  | ' + l).join('\n');
  const receipt = { runId: crypto.randomUUID(), cwd: repo, executable: 'pytest', args: ['-q', 'tests/test_calc.py'], status: 'passed', nativeExitCode: 0, source: { toplevel: repo, treeBefore: p.tree, treeAfter: p.tree } };
  const proofArgs = ['--repo', repo, '--base', 'origin/staging', '--old', 'origin/staging', '--files', 'calc.py', '--then-green', '--parallel', '1', '--', process.execPath, fakePytest, '-q', 'tests/test_calc.py'];
  const proof = spawnSync(process.execPath, [redProof, ...proofArgs], { cwd: repo, encoding: 'utf8', env, windowsHide: true });
  assert.equal(proof.status, 0, 'the pytest proof passes: ' + proof.stdout + proof.stderr);
  assert.match(proof.stdout, /RED-PROOF: RED ✓/);
  assert.match(proof.stdout, /^\s*GREEN ✓/m);
  const q = (w) => (/[\s"]/.test(w) ? '"' + w.replace(/"/g, '\\"') + '"' : w);
  return [
    ...edit(repo, repo + '/tests/test_calc.py'),
    ...shell(repo, 'pytest -q tests/test_calc.py', p.red.out, p.red.exit),
    ...shell(repo, 'cd ' + repo + ' && ' + roundCmd, 'RUN STEP 1 (tests): $ pytest -q tests/test_calc.py\n' + indent(p.red.out) + '\nROUND STOPPED at step 1 (tests): exit 1. Fix what it names (commit the fix), then start the round again; the steps before it are not run again while their records hold.', 1),
    ...edit(repo, repo + '/calc.py'),
    ...shell(repo, 'docker pull python:3.12-slim && pytest -q tests/test_calc.py', 'Error response from daemon: Get "https://registry-1.docker.io/v2/": dial tcp: lookup registry-1.docker.io: no such host', 1),
    ...shell(repo, ['node', redProof.replace(/\\/g, '/'), ...proofArgs.map((w) => w.replace(/\\/g, '/'))].map(q).join(' '), proof.stdout, 0),
    ...shell(repo, roundCmd, 'RUN STEP 1 (tests): $ node ' + plugin.replace(/\\/g, '/') + '/skills/gate/scripts/evidence.mjs --spec ' + notes + '/gate-check.json\n' + indent(p.green.out) + '\nCHECK_COMPLETED ' + JSON.stringify(receipt) + '\nROUND DONE: 1 step(s) ran; nothing more is due now.', 0),
    ...(withFailure ? shell(repo, 'pytest -q', p.full.out, p.full.exit) : []),
    ...reviewer(repo),
    ...say(repo, 'REVIEW: PASS'),
    ...say(repo, 'GATE: PASS'),
  ];
}

test('[36] a Python walk with an on-purpose failing run, a failed setup command and an earlier failed round: the push is allowed', () => {
  const p = project(false);
  assert.equal(p.red.exit, 1, 'the new test fails before the fix: ' + p.red.out);
  assert.equal(p.green.exit, 0, 'and passes after it: ' + p.green.out);
  const entries = walk(p, false);
  const r = push(p.repo, entries);
  assert.equal(r.decision, 'allow', r.reason);
  assert.equal(r.record.lastFailedVerify, -1, 'no failed check is left in the record');
});

test('[36] the same walk with a real failing test on the final commit: the push is refused', () => {
  const p = project(true);
  assert.equal(p.full.exit, 1, 'a test fails on the final commit: ' + p.full.out);
  assert.match(p.full.out, /^FAILED tests\/test_more\.py::test_muls/m);
  const r = push(p.repo, walk(p, true));
  assert.equal(r.decision, 'deny', 'a real failure on the final commit holds the push');
  assert.match(r.reason, /check/);
  assert.notEqual(r.record.lastFailedVerify, -1);
  // Control: the same failing run with a later pass of the very same check on the final commit would answer it, so
  // this refusal is the real failure's, not the walk's.
  const p2 = project(false);
  assert.equal(push(p2.repo, walk(p2, false)).decision, 'allow');
});

test('[36] the proof record is made for pytest: after the pytest proof, each new Python test has its old-code evidence', async () => {
  const p = project(false);
  walk(p, false);   // runs the proof for real (its record goes to this test's state folder)
  const record = await import(pathToFileURL(path.join(plugin, 'skills', 'gate', 'scripts', 'proof-record.mjs')).href);
  const rows = record.evidenceOf(p.repo, { base: 'origin/staging' });
  assert.deepEqual(rows.map((x) => [x.file, x.line, x.title, x.evidence]), [['tests/test_calc.py', 6, 'test_adds', 'old code']]);
});

test("[36] the proof record reads a Python test file's tests as red-proof does: module and Test-class tests, with their lines; skipped ones marked", async () => {
  const record = await import(pathToFileURL(path.join(plugin, 'skills', 'gate', 'scripts', 'proof-record.mjs')).href);
  const text = [
    '"""Module docstring.',           // 1
    'def test_in_docstring():',       // 2
    '"""',                            // 3
    'import pytest',                  // 4
    '',                               // 5
    'def helper():',                  // 6
    '    def test_nested():',         // 7
    '        pass',                   // 8
    '',                               // 9
    'def test_adds(',                 // 10
    '    calc_pair,',                 // 11
    '):',                             // 12
    '    assert add(2, 3) == 5',      // 13
    '',                               // 14
    '# a comment',                    // 15
    '@pytest.mark.skip(reason="later")', // 16
    'async def test_later():',        // 17
    '    assert True',                // 18
    '',                               // 19
    'class TestCalc:',                // 20
    '    def test_neg(self):',        // 21
    '        """Its own docstring."""', // 22
    '        assert add(-1, -2) == -3', // 23
    '',                               // 24
    '    def helper(self):',          // 25
    '        pass',                   // 26
    '',                               // 27
    'class Plain:',                   // 28
    '    def test_not_collected(self):', // 29
    '        pass',                   // 30
  ].join('\n') + '\n';
  assert.deepEqual(record.testSpans(text, 'tests/test_calc.py').map((s) => [s.line, s.end, s.titles, s.suites, s.skipped]), [
    [10, 13, ['test_adds'], [], false],
    [17, 18, ['test_later'], [], true],
    [21, 23, ['test_neg'], ['TestCalc'], false],
  ]);
  assert.deepEqual(record.declaredTests(text, 'tests/test_calc.py').map((d) => [d.line, d.titles]), [[10, ['test_adds']], [21, ['test_neg']]]);
  assert.deepEqual([...record.skippedLines(text, 'tests/test_calc.py')], [17, 18]);
  // The same tests red-proof names (item 21), by the same line and title.
  const proof = await import(pathToFileURL(redProof).href);
  assert.deepEqual(record.declaredTests(text, 'tests/test_calc.py').map((d) => [d.line, d.titles, d.suites]), proof.pythonTests(text, 'tests/test_calc.py').map((d) => [d.line, d.titles, d.suites]));
  // A JavaScript file is read as before.
  assert.deepEqual(record.declaredTests("it('adds', () => {});\n", 'a.test.js').map((d) => d.titles), [['adds']]);
});

// ---- Each rule alone, read straight from the record (the scanner in this process) ----

const repoA = root + '/plain', other = root + '/other';
for (const d of [repoA, other]) { fs.mkdirSync(d, { recursive: true }); execFileSync('git', ['init', '-q', d], { windowsHide: true, env }); }
const RED = 'F.' + ' '.repeat(40) + '[100%]\n' + '='.repeat(20) + ' short test summary info ' + '='.repeat(20) + '\nFAILED tests/test_calc.py::test_adds - assert -1 == 5\n1 failed, 1 passed in 0.02s';
const GREEN = '..' + ' '.repeat(40) + '[100%]\n2 passed in 0.02s';
// 2026-12-16 (Codex review PR 113, family 1; coordinator: "keep only plain certain cases"): the push record is main's again.
// A failure is answered for the push only by a later passing evidence receipt (or a round whose receipts all passed) of the
// same folder and exact arguments, whose tree did not change during the run; the push guard takes that answer only on the
// tree being pushed (answeredFailures). A bare pass, a ROUND DONE line with no receipt or a probe never answers the push.
const TREE = 'a'.repeat(40), TREE2 = 'b'.repeat(40);
const evidenceMjs = plugin.replace(/\\/g, '/') + '/skills/gate/scripts/evidence.mjs';
const receiptLine = (cwd, executable, args, before = TREE, after = before) => 'CHECK_COMPLETED ' + JSON.stringify({ runId: crypto.randomUUID(), cwd, executable, args, status: 'passed', nativeExitCode: 0, source: { toplevel: cwd, treeBefore: before, treeAfter: after } });
const receiptRun = (cwd, executable, args, before, after) => shell(cwd, 'node ' + evidenceMjs + ' --spec ' + root + '/gate-check.json', GREEN + '\n' + receiptLine(cwd, executable, args, before, after));

test('[36] a failure answered by a later passing receipt of the same check does not count for the push; a bare pass, another folder or other words do not answer it', () => {
  const fail = shell(repoA, 'cd ' + repoA + ' && pytest -q tests/test_calc.py', RED, 1);
  const bare = shell(repoA, 'pytest -q tests/test_calc.py', GREEN);
  const pass = receiptRun(repoA, 'pytest', ['-q', 'tests/test_calc.py']);
  const bareOnly = scanOf([...edit(repoA, repoA + '/calc.py'), ...fail, ...bare]);
  assert.notEqual(bareOnly.lastFailedVerify, -1, 'a bare pass (no receipt) answers nothing for the push');
  assert.equal(bareOnly.lastFailedVerifyStop, -1, 'the stop gate is quiet: the same check passed later');
  const r = scanOf([...edit(repoA, repoA + '/calc.py'), ...fail, ...pass]);
  assert.equal(r.lastFailedVerify, -1, '`cd <the same folder> && pytest …`, then a passing receipt of the same arguments');
  assert.deepEqual(r.answeredFailures.map((a) => a.trees), [[TREE]], 'answered only on the tree its receipt ran on');
  // Controls: each keeps the failure.
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...shell(repoA, 'cd ' + other + ' && pytest -q tests/test_calc.py', RED, 1), ...pass]).lastFailedVerify, -1, 'the failure was in another folder');
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...fail, ...receiptRun(repoA, 'pytest', ['-q', 'tests'])]).lastFailedVerify, -1, 'another check passed');
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...pass, ...fail]).lastFailedVerify, -1, 'the pass came before the failure');
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...fail, ...receiptRun(repoA, 'pytest', ['-q', 'tests/test_calc.py'], TREE, TREE2)]).lastFailedVerify, -1, 'the tree changed during the passing run');
});

test('[36] a setup step is never a check, and is no part of the check it comes before; any other step still is', () => {
  for (const cmd of ['docker pull python:3.12', 'docker compose pull', 'docker-compose pull', 'pip install -r requirements.txt', 'pip3 install -e .', 'python -m pip install -e .',
    'uv sync', 'uv pip install -r requirements.txt', 'poetry install', 'pipenv install', 'npm ci', 'npm install', 'pnpm install', 'yarn install', 'bun install',
    'dotnet restore', 'dotnet tool restore', 'bundle install', 'composer install', 'go mod download', 'cargo fetch']) {
    assert.equal(scan.segmentIsVerify(cmd), false, cmd);
    const r = scanOf([...edit(repoA, repoA + '/calc.py'), ...shell(repoA, cmd, 'error: the setup step failed', 1)]);
    assert.equal(r.lastFailedVerify, -1, cmd + ' alone is no check');
  }
  const pass = receiptRun(repoA, 'pytest', ['-q', 'tests/test_calc.py']);
  const setup = shell(repoA, 'docker pull python:3.12-slim && pytest -q tests/test_calc.py', 'Error response from daemon: pull access denied', 1);
  assert.equal(scanOf([...edit(repoA, repoA + '/calc.py'), ...setup, ...pass]).lastFailedVerify, -1, 'the failed pull is answered by a passing receipt of the check it came before');
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...setup, ...shell(repoA, 'pytest -q tests/test_calc.py', GREEN)]).lastFailedVerify, -1, 'a bare pass answers nothing for the push');
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...shell(repoA, 'cd ' + repoA + ' && uv sync && pytest -q tests/test_calc.py', 'error: no lock file', 1), ...pass]).lastFailedVerify, -1, 'a cd and a setup step: a second && is not the narrow cd case');
  // Controls: a step not on the list stays part of the check; a setup step after the check is not left out.
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...shell(repoA, 'make deps && pytest -q tests/test_calc.py', 'make: *** [deps] Error 2', 1), ...pass]).lastFailedVerify, -1, 'make deps is not on the list');
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...shell(repoA, 'pytest -q tests/test_calc.py && pip install x', RED, 1), ...pass]).lastFailedVerify, -1, 'a setup step after the check');
  assert.equal(scan.segmentIsVerify('npm init'), false);
  assert.equal(scan.segmentIsVerify('docker compose build'), true, 'a build is a check, not a setup step');
});

test('[36] an earlier failed round is answered by a later round of the same words in the same folder whose receipts passed on one tree; ROUND DONE alone answers nothing', () => {
  const roundCmd = 'node ' + sanadMjs + ' round --repo ' + repoA + ' --notes ' + root + '/n';
  const stopped = shell(repoA, 'cd ' + repoA + ' && ' + roundCmd, 'RUN STEP 1 (tests): $ pytest -q\n  | ' + RED.split('\n').join('\n  | ') + '\nROUND STOPPED at step 1 (tests): exit 1. Fix what it names.', 1);
  const ran = (cmd, before = TREE, after = before) => shell(repoA, cmd, 'RUN STEP 1 (tests): $ node ' + evidenceMjs + ' --spec ' + root + '/n/gate-check.json\n  | ' + GREEN.split('\n').join('\n  | ') + '\n' + receiptLine(repoA, 'pytest', ['-q'], before, after) + '\nROUND DONE: 1 step(s) ran; nothing more is due now.');
  const r = scanOf([...edit(repoA, repoA + '/calc.py'), ...stopped, ...edit(repoA, repoA + '/calc.py'), ...ran(roundCmd)]);
  assert.equal(r.lastFailedVerify, -1);
  assert.deepEqual(r.answeredFailures.map((a) => a.trees), [[TREE]], 'answered only on the tree its receipts ran on');
  // Controls: a round that ran nothing (ROUND DONE alone); one that paused; a round of another notes folder; a tree that
  // changed during the run.
  assert.notEqual(scanOf([...stopped, ...shell(repoA, roundCmd, 'ROUND DONE: nothing is due now')]).lastFailedVerify, -1, 'ROUND DONE with no receipt');
  assert.notEqual(scanOf([...stopped, ...shell(repoA, roundCmd, 'ROUND PAUSE: wait for the reviewer')]).lastFailedVerify, -1, 'paused is not done');
  assert.notEqual(scanOf([...stopped, ...ran(roundCmd.replace(root + '/n', root + '/m'))]).lastFailedVerify, -1, 'another round');
  assert.notEqual(scanOf([...stopped, ...ran(roundCmd, TREE, TREE2)]).lastFailedVerify, -1, 'the tree changed during the round');
});

test('[36] a proof that did not prove stays a failed check for the push; a declared probe too', () => {
  const proofCmd = 'node ' + redProof.replace(/\\/g, '/') + ' --repo ' + repoA + ' --old HEAD --files calc.py --then-green -- pytest -q';
  const notProved = shell(repoA, proofCmd, 'RED-PROOF: NOT PROVED ✗ — the new test passes on the old code; files restored.', 1);
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...notProved]).lastFailedVerify, -1);
  const probe = say(repoA, 'PROBE EXPECTED: ' + JSON.stringify({ command: 'pytest -q tests/test_calc.py', reason: 'proves the bug of the PR under review' }));
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1), ...probe]).lastFailedVerify, -1, 'nothing ships red');
  // A probe and a bare pass answer nothing for the push; a passing receipt of the same check answers the probe's red run
  // like any other.
  const red = shell(repoA, 'cd ' + repoA + ' && pytest -q tests/test_calc.py', RED, 1);
  assert.notEqual(scanOf([...edit(repoA, repoA + '/calc.py'), ...red, ...probe, ...shell(repoA, 'pytest -q tests/test_calc.py', GREEN)]).lastFailedVerify, -1, 'probe and a bare pass');
  assert.equal(scanOf([...edit(repoA, repoA + '/calc.py'), ...red, ...probe, ...receiptRun(repoA, 'pytest', ['-q', 'tests/test_calc.py'])]).lastFailedVerify, -1, 'probe and a passing receipt');
});
