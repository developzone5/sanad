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

// 2026-12-16 (Codex review PR 113, family 1; coordinator: the one narrow `cd` case of item 36). A failure written exactly
// `cd <dir> && <check>` is answered for the push by a later passing receipt of <check> (or a round of the same words whose
// receipts all passed) only when <dir> names the receipt's own folder, the arguments are identical and the tree did not
// change during the run; the push guard still counts the failure unless the outgoing tree is that run's tree. Any other
// shape (another folder, `;`, a second `&&`, a second `cd`, `||`, a quoted folder, a bare pass) keeps main's rule. Every
// session log and repository is in this test's own temp folder; nothing is pushed.
const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plugin = path.resolve(hooks, '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-v15-fix-cd-'))).replace(/\\/g, '/');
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
const receiptLine = (cwd, executable, args, before = TREE, after = before) => 'CHECK_COMPLETED ' + JSON.stringify({ runId: crypto.randomUUID(), cwd, executable, args, status: 'passed', nativeExitCode: 0, source: { toplevel: cwd, treeBefore: before, treeAfter: after } });
const receiptRun = (cwd, executable, args, before, after) => shell(cwd, 'node ' + evidence + ' --spec ' + root + '/gate-check.json', GREEN + '\n' + receiptLine(cwd, executable, args, before, after));
const start = () => edit(repoA, repoA + '/calc.py');
const ARGS = ['-q', 'tests/test_calc.py'];

test('[1 cd] `cd <the receipt\'s folder> && <check>` that failed is answered by a later passing receipt of the same arguments, on its tree', () => {
  const pass = receiptRun(repoA, 'pytest', ARGS);
  const r = scanOf([...start(), ...shell(repoA, 'cd ' + repoA + ' && pytest -q tests/test_calc.py', RED, 1), ...pass]);
  assert.equal(r.lastFailedVerify, -1, 'the same folder and arguments passed later');
  assert.deepEqual(r.answeredFailures.map((a) => a.trees), [[TREE]], 'answered only on the tree the receipt ran on');
  // A relative folder, joined to the tool's own folder, and the same folder written with `..`.
  assert.equal(scanOf([...start(), ...shell(root, 'cd plain && pytest -q tests/test_calc.py', RED, 1), ...pass]).lastFailedVerify, -1, 'a relative cd');
  assert.equal(scanOf([...start(), ...shell(other, 'cd ../plain && pytest -q tests/test_calc.py', RED, 1), ...pass]).lastFailedVerify, -1, 'a cd through ..');
  if (process.platform === 'win32') {
    // Windows folders are case-insensitive: the same folder in other letters is the same folder.
    assert.equal(scanOf([...start(), ...shell(repoA, 'cd ' + repoA.toUpperCase() + ' && pytest -q tests/test_calc.py', RED, 1), ...pass]).lastFailedVerify, -1, 'other letters, Windows');
  }
});

test('[1 cd] every other shape keeps main\'s rule: another folder, `;`, a second `&&` or `cd`, `||`, a quoted folder, other arguments, a bare pass, another tree during the run', () => {
  const pass = receiptRun(repoA, 'pytest', ARGS);
  const keeps = {
    'a cd to another folder': [...shell(repoA, 'cd ' + other + ' && pytest -q tests/test_calc.py', RED, 1), ...pass],
    'cd x; cmd': [...shell(repoA, 'cd ' + repoA + '; pytest -q tests/test_calc.py', RED, 1), ...pass],
    'cd x && a && b': [...shell(repoA, 'cd ' + repoA + ' && pytest -q tests/test_calc.py && echo done', RED, 1), ...pass],
    'cd x && setup && check': [...shell(repoA, 'cd ' + repoA + ' && uv sync && pytest -q tests/test_calc.py', 'error: no lock file', 1), ...pass],
    'two cds': [...shell(root, 'cd ' + root + ' && cd plain && pytest -q tests/test_calc.py', RED, 1), ...pass],
    'cd x || cmd': [...shell(repoA, 'cd ' + repoA + ' || pytest -q tests/test_calc.py', RED, 1), ...pass],
    'a quoted folder': [...shell(repoA, 'cd "' + repoA + '" && pytest -q tests/test_calc.py', RED, 1), ...pass],
    'a variable folder': [...shell(repoA, 'cd $REPO && pytest -q tests/test_calc.py', RED, 1), ...pass],
    'other arguments': [...shell(repoA, 'cd ' + repoA + ' && pytest -q tests', RED, 1), ...pass],
    'a bare pass': [...shell(repoA, 'cd ' + repoA + ' && pytest -q tests/test_calc.py', RED, 1), ...shell(repoA, 'pytest -q tests/test_calc.py', GREEN)],
    'the tree changed during the passing run': [...shell(repoA, 'cd ' + repoA + ' && pytest -q tests/test_calc.py', RED, 1), ...receiptRun(repoA, 'pytest', ARGS, TREE, TREE2)],
    'the pass came first': [...pass, ...shell(repoA, 'cd ' + repoA + ' && pytest -q tests/test_calc.py', RED, 1)],
  };
  for (const [name, list] of Object.entries(keeps)) assert.notEqual(scanOf([...start(), ...list]).lastFailedVerify, -1, name);
});

test('[1 cd] a stopped round written `cd <dir> && <round>` is answered by a later round of the same words in that folder whose receipts passed on one tree', () => {
  const roundCmd = 'node ' + sanadMjs + ' round --repo ' + repoA + ' --notes ' + root + '/n';
  const stopped = (dir) => shell(repoA, 'cd ' + dir + ' && ' + roundCmd, 'RUN STEP 1 (tests): $ pytest -q\n  | ' + RED.split('\n').join('\n  | ') + '\nROUND STOPPED at step 1 (tests): exit 1. Fix what it names.', 1);
  const ran = (before = TREE, after = before) => shell(repoA, roundCmd, 'RUN STEP 1 (tests): $ node ' + evidence + ' --spec ' + root + '/n/gate-check.json\n  | ' + GREEN.split('\n').join('\n  | ') + '\n' + receiptLine(repoA, 'pytest', ['-q'], before, after) + '\nROUND DONE: 1 step(s) ran; nothing more is due now.');
  const r = scanOf([...start(), ...stopped(repoA), ...start(), ...ran()]);
  assert.equal(r.lastFailedVerify, -1);
  assert.deepEqual(r.answeredFailures.map((a) => a.trees), [[TREE]]);
  assert.notEqual(scanOf([...start(), ...stopped(other), ...ran()]).lastFailedVerify, -1, 'the stopped round ran in another folder');
  assert.notEqual(scanOf([...start(), ...stopped(repoA), ...ran(TREE, TREE2)]).lastFailedVerify, -1, 'the tree changed during the round');
  assert.notEqual(scanOf([...start(), ...stopped(repoA), ...shell(repoA, roundCmd, 'ROUND DONE: nothing is due now')]).lastFailedVerify, -1, 'a round that ran nothing');
});

// ---- the push guard: the answer counts only on the tree being pushed ----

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
  ...shell(p.repo, 'cd ' + p.repo + ' && pytest -q tests/test_calc.py', RED, 1),
  ...receiptRun(p.repo, 'pytest', ARGS, answerTree, answerTree),
  ...receiptRun(p.repo, 'pytest', ['-q'], p.tree, p.tree),
  ...reviewer(p.repo),
  ...say(p.repo, 'REVIEW: PASS'),
  ...say(p.repo, 'GATE: PASS'),
];

test('[1 cd] the push guard takes the cd answer only when its receipt ran on the outgoing tree', () => {
  const p = project();
  const yes = push(p.repo, walk(p, p.tree));
  assert.equal(yes.decision, 'allow', yes.reason);
  const q = project();
  const no = push(q.repo, walk(q, TREE2));
  assert.equal(no.decision, 'deny', 'its pass ran on another tree');
  assert.match(no.reason, /failed/);
});
