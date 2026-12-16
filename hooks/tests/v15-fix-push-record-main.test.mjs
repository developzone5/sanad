import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 2026-12-16 (Codex review PR 113, family 1: A1, A2, A3, A5, A6, A7). The push record (res.lastFailedVerify, the field the
// push guard refuses on) is main's again: a failed check counts until the same check (main's key: the folder and the whole
// command, or a receipt's folder and exact argument list) is run again. Of item 36 only the plain certain cases stay:
// a setup step alone is no check, and a plain one-command check that failed is answered by a later passing evidence
// receipt of the same folder and exact argument list whose tree did not change during the run, and only when that tree
// is the tree being pushed (the push guard compares it). Answers by other spellings (a folded `cd`, a setup step joined
// with `||`, a bare pass, a ROUND DONE line, words joined by spaces, a run with no receipt excused by its text) quiet the
// stop gate only. Every session log is built in this test's own temp folder; the push guard runs on a temp repository.
const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plugin = path.resolve(hooks, '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-v15-fix-push-'))).replace(/\\/g, '/');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const state = root + '/state';
fs.mkdirSync(state, { recursive: true });
process.env.SANAD_STATE_DIR = state;
const scan = require(path.join(hooks, 'lib', 'transcript-scan.js'));
const evidence = (plugin + '/skills/gate/scripts/evidence.mjs').replace(/\\/g, '/');
const sanadMjs = (plugin + '/skills/gate/scripts/sanad.mjs').replace(/\\/g, '/');

const repoA = root + '/plain', other = root + '/other';
for (const d of [repoA, other]) fs.mkdirSync(d, { recursive: true });

let seq = 0, logs = 0;
const at = () => new Date(Date.now() - 3600000 + (++seq) * 1000).toISOString();
const entry = (role, content, cwd, extra = {}) => ({ type: role, cwd, timestamp: at(), message: { role, content }, ...extra });
const say = (cwd, text) => [entry('assistant', [{ type: 'text', text }], cwd)];
const edit = (cwd, file) => { const id = 'e' + ++seq; return [entry('assistant', [{ type: 'tool_use', id, name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' } }], cwd), entry('user', [{ type: 'tool_result', tool_use_id: id, content: 'The file ' + file + ' has been updated successfully.', is_error: false }], cwd)]; };
const shell = (cwd, command, output, exit = 0) => {
  const id = 'b' + ++seq;
  return [entry('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command } }], cwd),
    entry('user', [{ type: 'tool_result', tool_use_id: id, content: (exit ? 'Exit code ' + exit + '\n' : '') + output, is_error: exit !== 0 }], cwd)];
};
const reviewer = (cwd) => {
  const id = 'reviewer' + ++seq;
  return [entry('assistant', [{ type: 'tool_use', id: id + '-call', name: 'Agent', input: { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.' } }], cwd),
    entry('user', [{ type: 'tool_result', tool_use_id: id + '-call', content: 'Async agent launched successfully.', is_error: false }], cwd, { toolUseResult: { isAsync: true, status: 'async_launched', agentId: id } }),
    { type: 'attachment', cwd, timestamp: at(), attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: '<task-notification>\n<task-id>' + id + '</task-id>\n<status>completed</status>\n<summary>Agent "Independent review" completed</summary>\n</task-notification>' } }];
};
const writeLog = (entries) => { const file = root + '/session-' + ++logs + '.jsonl'; fs.writeFileSync(file, entries.flat().map((e) => JSON.stringify(e) + '\n').join('')); return file; };
const scanOf = (entries) => scan.scanTranscript(writeLog(entries));

const RED = 'F.' + ' '.repeat(40) + '[100%]\n' + '='.repeat(20) + ' short test summary info ' + '='.repeat(20) + '\nFAILED tests/test_calc.py::test_adds - assert -1 == 5\n1 failed, 1 passed in 0.02s';
const GREEN = '..' + ' '.repeat(40) + '[100%]\n2 passed in 0.02s';
const TREE = 'a'.repeat(40), TREE2 = 'b'.repeat(40);
// An evidence.mjs run as the host records it, with its receipt line (status passed/failed, the trees it saw).
const receiptRun = (cwd, executable, args, { passed = true, before = TREE, after = TREE, text } = {}) => {
  const receipt = { runId: crypto.randomUUID(), cwd, executable, args, status: passed ? 'passed' : 'failed', nativeExitCode: passed ? 0 : 1, source: { toplevel: cwd, treeBefore: before, treeAfter: after } };
  return shell(cwd, 'node ' + evidence + ' --spec ' + root + '/gate-check.json', (text || (passed ? GREEN : RED)) + '\nCHECK_COMPLETED ' + JSON.stringify(receipt), passed ? 0 : 1);
};
const start = () => edit(repoA, repoA + '/calc.py');

// ---- the push field is main's: answers of other spellings never clear it (the stop gate keeps its quieter answer) ----

test('[A1] a failed check is not answered for the push by a pass of a command that joins a setup step with ||', () => {
  const r = scanOf([...start(), ...shell(repoA, 'pytest -q', RED, 1), ...shell(repoA, 'npm ci || pytest -q', GREEN)]);
  assert.notEqual(r.lastFailedVerify, -1, 'push: the failed `pytest -q` was never run again as itself');
});

test('[A2] a failed check written with a leading cd is not answered for the push by a bare pass in that folder; the stop gate is quiet', () => {
  const r = scanOf([...start(), ...shell(repoA, 'cd ' + repoA + ' && npm test', RED, 1), ...shell(repoA, 'npm test', GREEN)]);
  assert.notEqual(r.lastFailedVerify, -1, 'push: another spelling of the command');
  assert.equal(r.lastFailedVerifyStop, -1, 'stop gate: the same check passed later (PR 1 item 5)');
});

test('[A3] a failed evidence receipt is not answered for the push by a bare pass of the same words, beside an unrelated passing receipt', () => {
  const r = scanOf([...start(), ...receiptRun(repoA, 'pytest', ['-q'], { passed: false }), ...shell(repoA, 'pytest -q', GREEN), ...receiptRun(repoA, 'npm', ['run', 'build'], { text: 'built' })]);
  assert.notEqual(r.lastFailedVerify, -1, 'push: no receipt of the same check passed');
  assert.equal(r.lastFailedVerifyStop, -1, 'stop gate: the same check passed later');
});

test('[A5] a failed receipt is not answered by a receipt whose arguments only read the same when joined by spaces', () => {
  const r = scanOf([...start(), ...receiptRun(repoA, 'pytest', ['tests/a b.py'], { passed: false }), ...receiptRun(repoA, 'pytest', ['tests/a', 'b.py'])]);
  assert.notEqual(r.lastFailedVerify, -1, 'push: another argument list');
});

test('[A6] a stopped round written with a leading cd is not answered for the push by a bare round that ran nothing (ROUND DONE)', () => {
  const roundCmd = 'node ' + sanadMjs + ' round --repo ' + repoA + ' --notes ' + root + '/n';
  const stopped = shell(repoA, 'cd ' + repoA + ' && ' + roundCmd, 'RUN STEP 1 (tests): $ pytest -q\n  | ' + RED.split('\n').join('\n  | ') + '\nROUND STOPPED at step 1 (tests): exit 1. Fix what it names.', 1);
  const r = scanOf([...start(), ...stopped, ...start(), ...shell(repoA, roundCmd, 'ROUND DONE: nothing is due now')]);
  assert.notEqual(r.lastFailedVerify, -1, 'push: the round of the same spelling never ran again');
  // Main's own rule stays: the round of the very same command that ends without a stop answers it.
  const same = scanOf([...start(), ...stopped, ...start(), ...shell(repoA, 'cd ' + repoA + ' && ' + roundCmd, 'ROUND DONE: 1 step(s) ran; nothing more is due now.')]);
  assert.equal(same.lastFailedVerify, -1, 'push: the same round command ran to its end');
});

test('[A7] an evidence run with no receipt and a REMOTE SERVICES or STALE RUN line is a failed check for the push, as on main; the stop gate is quiet', () => {
  for (const line of ['REMOTE SERVICES: db could not start — exit 1; the run was not started', 'STALE RUN: the code changed 3 times while the suite ran; no result is counted']) {
    const run = shell(repoA, 'node ' + evidence + ' --spec ' + root + '/gate-check.json', line, 1);
    const r = scanOf([...start(), ...run, ...receiptRun(repoA, 'npm', ['run', 'build'], { text: 'built' })]);
    assert.notEqual(r.lastFailedVerify, -1, 'push: ' + line);
    assert.equal(r.lastFailedVerifyStop, -1, 'stop gate: ' + line);
  }
  // An earlier real failure of the same command stays a failure for the stop gate too (the line does not hide it).
  const crash = shell(repoA, 'node ' + evidence + ' --spec ' + root + '/gate-check.json', 'EVIDENCE: the test command ended with exit 1', 1);
  const notStarted = shell(repoA, 'node ' + evidence + ' --spec ' + root + '/gate-check.json', 'REMOTE SERVICES: db could not start — exit 1; the run was not started', 1);
  const both = scanOf([...start(), ...crash, ...notStarted]);
  assert.notEqual(both.lastFailedVerify, -1);
  assert.notEqual(both.lastFailedVerifyStop, -1, 'stop gate: the earlier real failure still holds');
});

// ---- item 36, the plain certain cases only ----

test('[36 certain] a plain failed check is answered by a later passing receipt of the same folder and exact arguments, with its tree', () => {
  const pass = receiptRun(repoA, 'pytest', ['-q', 'tests/test_calc.py']);
  const r = scanOf([...start(), ...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1), ...pass]);
  assert.equal(r.lastFailedVerify, -1);
  assert.deepEqual(r.answeredFailures.map((a) => a.trees), [[TREE]], 'the push guard is given the tree that answered it');
  const setup = scanOf([...start(), ...shell(repoA, 'docker pull python:3.12-slim && pytest -q tests/test_calc.py', 'Error response from daemon: pull access denied', 1), ...pass]);
  assert.equal(setup.lastFailedVerify, -1, 'a setup step joined with && before the check');
  assert.deepEqual(setup.answeredFailures.map((a) => a.trees), [[TREE]]);
  // Controls: each keeps the failure for the push.
  const keeps = {
    'a setup step joined with ||': [...shell(repoA, 'docker pull python:3.12-slim || pytest -q tests/test_calc.py', RED, 1), ...pass],
    // (a leading `cd` to the receipt's own folder is the one narrow case that is answered: v15-fix-push-cd-case.test.mjs)
    'a leading cd to another folder': [...shell(repoA, 'cd ' + other + ' && pytest -q tests/test_calc.py', RED, 1), ...pass],
    'a quoted word': [...shell(repoA, 'pytest -q "tests/test_calc.py"', RED, 1), ...pass],
    'a tree that changed during the run': [...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1), ...receiptRun(repoA, 'pytest', ['-q', 'tests/test_calc.py'], { after: TREE2 })],
    'the pass came first': [...pass, ...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1)],
    'another folder': [...shell(other, 'pytest -q tests/test_calc.py', RED, 1), ...pass],
    'other arguments': [...shell(repoA, 'pytest -q tests', RED, 1), ...pass],
    'a bare pass': [...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1), ...shell(repoA, 'pytest -q tests/test_calc.py', GREEN), ...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1)],
  };
  for (const [name, list] of Object.entries(keeps)) assert.notEqual(scanOf([...start(), ...list]).lastFailedVerify, -1, name);
});

// ---- the push guard: an answer counts only on the tree being pushed ----

const gitConfig = root + '/user.gitconfig';
fs.writeFileSync(gitConfig, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[core]\n\tautocrlf = false\n');
const env = { ...process.env, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: root + '/projects', SANAD_CODEX_DIR: root + '/codex', GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(env)) if (k === 'SANAD_STOP_NOTES' || k.startsWith('ORCA_')) delete env[k];
let repos = 0;
function project() {
  const repo = root + '/repo' + ++repos;
  fs.mkdirSync(repo + '/tests', { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env, windowsHide: true }).trim();
  git('init', '-q', '-b', 'staging');
  fs.writeFileSync(repo + '/calc.py', 'def add(a, b):\n    return a - b\n');
  fs.writeFileSync(repo + '/tests/test_calc.py', 'def test_older():\n    pass\n');
  git('add', '--all'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  git('switch', '-q', '-c', 'fix/calc');
  fs.writeFileSync(repo + '/calc.py', 'def add(a, b):\n    return a + b\n');
  git('add', '--all'); git('commit', '-qm', 'fix: add adds');
  return { repo: fs.realpathSync.native(repo).replace(/\\/g, '/'), tree: git('rev-parse', 'HEAD^{tree}') };
}
function push(repo, entries) {
  const transcript = writeLog(entries);
  const r = spawnSync(process.execPath, [path.join(hooks, 'policy-guard.js')], { cwd: repo, encoding: 'utf8', env, windowsHide: true,
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: repo, transcript_path: transcript, tool_input: { command: 'git push origin HEAD:fix/calc' } }) });
  assert.equal(r.status, 0, r.stderr);
  const o = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput || {} : {};
  return { decision: o.permissionDecision || 'allow', reason: o.permissionDecisionReason || '' };
}
const walk = (p, answerTree) => [
  ...edit(p.repo, p.repo + '/calc.py'),
  ...shell(p.repo, 'pytest -q tests/test_calc.py', RED, 1),
  ...receiptRun(p.repo, 'pytest', ['-q', 'tests/test_calc.py'], { before: answerTree, after: answerTree }),
  ...receiptRun(p.repo, 'pytest', ['-q'], { before: p.tree, after: p.tree }),
  ...reviewer(p.repo),
  ...say(p.repo, 'REVIEW: PASS'),
  ...say(p.repo, 'GATE: PASS'),
];

test('[36 certain] the push guard takes the answer only when its receipt is of the outgoing tree', () => {
  const p = project();
  assert.equal(push(p.repo, walk(p, p.tree)).decision, 'allow', 'answered on the tree being pushed');
  const q = project();
  const d = push(q.repo, walk(q, TREE2));
  assert.equal(d.decision, 'deny', 'answered only on another tree');
  assert.match(d.reason, /failed/);
});
