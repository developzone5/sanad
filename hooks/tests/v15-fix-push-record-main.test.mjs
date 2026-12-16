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
// command, or a receipt's folder and exact argument list) is run again. A setup step alone is no check (as on main).
// Round 2 (Codex recheck; owner: "trust only receipts; no receipt means not sure"): item 36's answers that matched a
// shell failure's command text to a later receipt (a plain command, a setup step before it, a leading `cd`, a round's
// words) are gone: no Sanad receipt names that failure, so it counts until main's own key runs again. Answers by other
// spellings quiet the stop gate only (main's checkId). Every session log is built in this test's own temp folder; the
// push guard runs on a temp repository.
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
// 2026-12-16 (Codex check f10, PR 113 family 10): every path in a command is one shell word (quoted when it holds a space or
// another special character), as a session writes it, so the scan reads the same command under a temp folder with spaces.
const word = (s) => (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'");
const evRun = (spec = 'gate-check.json') => 'node ' + word(evidence) + ' --spec ' + word(root + '/' + spec);
const roundOf = () => 'node ' + word(sanadMjs) + ' round --repo ' + word(repoA) + ' --notes ' + word(root + '/n');
const cdA = () => 'cd ' + word(repoA) + ' && ';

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
  return shell(cwd, evRun(), (text || (passed ? GREEN : RED)) + '\nCHECK_COMPLETED ' + JSON.stringify(receipt), passed ? 0 : 1);
};
const start = () => edit(repoA, repoA + '/calc.py');

// ---- the push field is main's: answers of other spellings never clear it (the stop gate keeps its quieter answer) ----

test('[A1] a failed check is not answered for the push by a pass of a command that joins a setup step with ||', () => {
  const r = scanOf([...start(), ...shell(repoA, 'pytest -q', RED, 1), ...shell(repoA, 'npm ci || pytest -q', GREEN)]);
  assert.notEqual(r.lastFailedVerify, -1, 'push: the failed `pytest -q` was never run again as itself');
});

test('[A2] a failed check written with a leading cd is not answered for the push by a bare pass in that folder; the stop gate is quiet', () => {
  const r = scanOf([...start(), ...shell(repoA, cdA() + 'npm test', RED, 1), ...shell(repoA, 'npm test', GREEN)]);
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
  const roundCmd = roundOf();
  const stopped = shell(repoA, cdA() + roundCmd, 'RUN STEP 1 (tests): $ pytest -q\n  | ' + RED.split('\n').join('\n  | ') + '\nROUND STOPPED at step 1 (tests): exit 1. Fix what it names.', 1);
  const r = scanOf([...start(), ...stopped, ...start(), ...shell(repoA, roundCmd, 'ROUND DONE: nothing is due now')]);
  assert.notEqual(r.lastFailedVerify, -1, 'push: the round of the same spelling never ran again');
  // Main's own rule stays: the round of the very same command that ends without a stop answers it.
  const same = scanOf([...start(), ...stopped, ...start(), ...shell(repoA, cdA() + roundCmd, 'ROUND DONE: 1 step(s) ran; nothing more is due now.')]);
  assert.equal(same.lastFailedVerify, -1, 'push: the same round command ran to its end');
});

test('[A7] an evidence run with no receipt and a REMOTE SERVICES or STALE RUN line is a failed check for the push, as on main; the stop gate is quiet', () => {
  for (const line of ['REMOTE SERVICES: db could not start — exit 1; the run was not started', 'STALE RUN: the code changed 3 times while the suite ran; no result is counted']) {
    const run = shell(repoA, evRun(), line, 1);
    const r = scanOf([...start(), ...run, ...receiptRun(repoA, 'npm', ['run', 'build'], { text: 'built' })]);
    assert.notEqual(r.lastFailedVerify, -1, 'push: ' + line);
    assert.equal(r.lastFailedVerifyStop, -1, 'stop gate: ' + line);
  }
  // An earlier real failure of the same command stays a failure for the stop gate too (the line does not hide it).
  const crash = shell(repoA, evRun(), 'EVIDENCE: the test command ended with exit 1', 1);
  const notStarted = shell(repoA, evRun(), 'REMOTE SERVICES: db could not start — exit 1; the run was not started', 1);
  const both = scanOf([...start(), ...crash, ...notStarted]);
  assert.notEqual(both.lastFailedVerify, -1);
  assert.notEqual(both.lastFailedVerifyStop, -1, 'stop gate: the earlier real failure still holds');
});

// ---- round 2: only a receipt answers a receipt; a shell failure counts until main's own key runs again ----

const ARGS = ['-q', 'tests/test_calc.py'];
// A shell command run in the background, its launch result and its finish notice (output in a file of this test).
let bgs = 0;
const background = (cwd, command, output, exit) => {
  const id = 'bg' + ++bgs, tool = 'b' + ++seq, file = root + '/' + id + '.output';
  fs.writeFileSync(file, output);
  return {
    launch: [entry('assistant', [{ type: 'tool_use', id: tool, name: 'Bash', input: { command, run_in_background: true } }], cwd),
      entry('user', [{ type: 'tool_result', tool_use_id: tool, content: 'Command running in background with ID: ' + id + '. Output is being written to: ' + file, is_error: false }], cwd, { toolUseResult: { backgroundTaskId: id } })],
    done: [{ type: 'attachment', cwd, timestamp: at(), attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: '<task-notification>\n<task-id>' + id + '</task-id>\n<output-file>' + file + '</output-file>\n<status>' + (exit ? 'failed' : 'completed') + '</status>\n<summary>Background command "' + command + '" ' + (exit ? 'failed' : 'completed') + ' (exit code ' + exit + ')</summary>\n</task-notification>' } }],
  };
};

test('[r2] a shell failure is never answered for the push by a receipt matched to its command text (main)', () => {
  const pass = receiptRun(repoA, 'pytest', ARGS);
  const keeps = {
    'the plainest command': [...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1), ...pass],
    'a listed setup step before it': [...shell(repoA, 'docker pull python:3.12-slim && pytest -q tests/test_calc.py', 'Error response from daemon: pull access denied', 1), ...pass],
    'a leading cd to the receipt\'s folder': [...shell(repoA, cdA() + 'pytest -q tests/test_calc.py', RED, 1), ...pass],
    // The recheck's findings (transcript-scan.js 1351, 1353, 1354, 1355, 3586).
    '`npm ci:bad` before it': [...shell(repoA, 'npm ci:bad && pytest -q tests/test_calc.py', 'npm ERR! unknown command', 1), ...pass],
    'a no-break space': [...shell(repoA, 'pytest -q tests/a' + String.fromCharCode(160) + 'b.py', RED, 1), ...receiptRun(repoA, 'pytest', ['-q', 'tests/a', 'b.py'])],
    'a `~` the shell expands': [...shell(repoA, 'node --test ~/test.js', 'not ok 1 - adds', 1), ...receiptRun(repoA, 'node', ['--test', '~/test.js'])],
    'two spellings of one check': [...shell(repoA, 'pytest -q "tests/a b.py"', RED, 1), ...shell(repoA, 'pytest -q tests/a b.py', RED, 1), ...receiptRun(repoA, 'pytest', ['-q', 'tests/a', 'b.py'])],
    'a pass of a tree that changed during the run': [...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1), ...receiptRun(repoA, 'pytest', ARGS, { after: TREE2 })],
    'a bare pass, then the same failure again': [...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1), ...shell(repoA, 'pytest -q tests/test_calc.py', GREEN), ...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1)],
  };
  for (const [name, list] of Object.entries(keeps)) assert.notEqual(scanOf([...start(), ...list]).lastFailedVerify, -1, name);
  // Linux folders: `/repo/a\b` and `/repo/a/b` are two folders (1355).
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
  try {
    assert.notEqual(scanOf([...start(), ...shell('/repo/a\\b', 'pytest -q tests/test_calc.py', RED, 1), ...receiptRun('/repo/a/b', 'pytest', ARGS)]).lastFailedVerify, -1, 'a backslash folder on Linux');
  } finally { Object.defineProperty(process, 'platform', real); }
  // Main's own rule stays: the very same command run again and passing clears it; a failed receipt is cleared by a later
  // passing receipt of the same folder and argument list.
  assert.equal(scanOf([...start(), ...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1), ...shell(repoA, 'pytest -q tests/test_calc.py', GREEN)]).lastFailedVerify, -1, 'main: the same command passed');
  assert.equal(scanOf([...start(), ...receiptRun(repoA, 'pytest', ARGS, { passed: false }), ...pass]).lastFailedVerify, -1, 'main: a receipt answers a receipt');
  assert.equal(scanOf([...start(), ...shell(repoA, 'pytest -q tests/test_calc.py', RED, 1), ...pass]).answeredFailures, undefined, 'no answered list is kept');
});

test('[r2 3508 3952] a background run never answers: a killed round, a background failure after a pass', () => {
  const roundCmd = roundOf();
  const stopped = shell(repoA, cdA() + roundCmd, 'RUN STEP 1 (tests): $ pytest -q\n  | ' + RED.split('\n').join('\n  | ') + '\nROUND STOPPED at step 1 (tests): exit 1. Fix what it names.', 1);
  const receipt = 'CHECK_COMPLETED ' + JSON.stringify({ runId: crypto.randomUUID(), cwd: repoA, executable: 'pytest', args: ['-q'], status: 'passed', nativeExitCode: 0, source: { toplevel: repoA, treeBefore: TREE, treeAfter: TREE } });
  const killed = background(repoA, roundCmd, 'RUN STEP 1 (tests): $ ' + evRun('n/gate-check.json') + '\n  | ' + GREEN.split('\n').join('\n  | ') + '\n' + receipt + '\nRUN STEP 2 (review): $ node review.mjs\n', 137);
  assert.notEqual(scanOf([...start(), ...stopped, ...start(), ...killed.launch, ...killed.done]).lastFailedVerify, -1, 'killed in the background (exit 137)');
  const bg = background(repoA, 'pytest -q tests/test_calc.py', RED, 1);
  assert.notEqual(scanOf([...start(), ...bg.launch, ...receiptRun(repoA, 'pytest', ARGS), ...bg.done]).lastFailedVerify, -1, 'its failure came after the pass');
});

test('[r2 family 3] a receipt carrying `oldFailures` (written only by an earlier 1.5.0 build) is no pass, for the scanner and for trusted.mjs', async () => {
  const withOld = (extra) => { const receipt = { runId: crypto.randomUUID(), cwd: repoA, executable: 'pytest', args: ['-q'], status: 'passed', nativeExitCode: 0, source: { toplevel: repoA, treeBefore: TREE, treeAfter: TREE }, ...extra }; return { receipt, line: 'CHECK_COMPLETED ' + JSON.stringify(receipt) }; };
  const old = withOld({ oldFailures: ['tests/test_calc.py::test_adds'] }), plain = withOld({});
  const run = (line) => shell(repoA, evRun(), GREEN + '\n' + line);
  const r = scanOf([...start(), ...run(old.line)]);
  assert.notEqual(r.lastFailedVerify, -1, 'the scanner reads it as a failed run');
  assert.equal(r.passedTrees.length, 0, 'and credits no tree');
  assert.equal(scanOf([...start(), ...run(plain.line)]).lastFailedVerify, -1, 'control: the same receipt without the field passes');
  const { pathToFileURL } = await import('node:url');
  const trusted = await import(pathToFileURL(plugin + '/skills/gate/scripts/trusted.mjs').href);
  const passing = [{ cwd: repoA, treeBefore: TREE, treeAfter: TREE }];
  const seen = (line) => trusted.seenReceipts([{ command: evRun(), output: line }], passing);
  assert.deepEqual(seen(old.line), [], 'trusted.mjs counts it as no passing receipt');
  assert.equal(seen(plain.line).length, 1, 'control: without the field it counts');
});

test('[r2 3584] a STALE RUN of a retired command after its replacement passed counts for the push', () => {
  const a = evRun('a.json'), b = evRun('b.json');
  const failed = shell(repoA, a, 'EVIDENCE: the test command ended with exit 1', 1);
  const retire = say(repoA, 'CHECK RETIRED: ' + JSON.stringify({ failed: a, replacement: b, reason: 'the spec named the wrong tests' }));
  const replaced = receiptRun(repoA, 'pytest', ['-q']).map((e) => (e.message.content[0].type === 'tool_use' ? { ...e, message: { ...e.message, content: [{ ...e.message.content[0], input: { command: b } }] } } : e));
  assert.equal(scanOf([...start(), ...failed, ...retire, ...replaced]).lastFailedVerify, -1, 'control: the retirement holds');
  const stale = shell(repoA, a, 'STALE RUN: the code changed 3 times while the suite ran; no result is counted', 1);
  const r = scanOf([...start(), ...failed, ...retire, ...replaced, ...stale]);
  assert.notEqual(r.lastFailedVerify, -1, 'the newer failure is not retired');
  assert.notEqual(r.lastFailedVerifyStop, -1, 'and it follows a real failure, so the stop gate counts it too');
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

test('[r2] the push guard: a shell failure with only a receipt of its words is refused; a failed receipt answered by a passing receipt of the same check is allowed (main)', () => {
  const p = project();
  const d = push(p.repo, walk(p, p.tree));
  assert.equal(d.decision, 'deny', 'no receipt names the shell failure');
  assert.match(d.reason, /failed/);
  const q = project();
  const viaReceipts = walk(q, q.tree);
  // The same walk, its failing run made through evidence.mjs (Sanad's receipt of the failure).
  viaReceipts.splice(2, 2, ...receiptRun(q.repo, 'pytest', ['-q', 'tests/test_calc.py'], { passed: false, before: q.tree, after: q.tree }));
  const ok = push(q.repo, viaReceipts);
  assert.equal(ok.decision, 'allow', ok.reason);
});
