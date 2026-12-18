// 2026-12-17 (owner, item A after 1.6.0): "A check run saves its receipt by itself, for the exact tree it ran on, no
// matter how the caller pipes, filters or shortens the output, and no matter whether it ran on this PC or on the second
// PC. If a receipt cannot be saved, the run says so at once, in one line, with the command that fixes it. Never at push
// or PR time. The guard stays exactly as strict as today: same tree, same completed check, bare output or a written PASS
// still do not count. ... A test that is red on the old code first: a filtered run, then the guarded command, and the
// guard accepts without a second run."
// The real evidence.mjs runs through a real shell pipe that drops its receipt line; the real scanner reads the session
// log as the guard does; the guard runs in the sandbox of pr1-draft-pr-evidence.test.mjs (scripted git answers) on the
// real receipt's tree. Temp folders only.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bashEnv, gitBash } from '../../skills/gate/scripts/git-bash.mjs';

const require = createRequire(import.meta.url);
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.resolve(hooks, '..', 'skills', 'gate', 'scripts', 'evidence.mjs');
const shell = require(path.join(hooks, 'lib', 'shell-command.cjs'));
const scan = require(path.join(hooks, 'lib', 'transcript-scan.js'));
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v162-filtered-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
process.env.SANAD_CHECK_LOCK_DIR = path.join(root, 'locks');
process.env.SANAD_STATE_DIR = path.join(root, 'state');
fs.mkdirSync(process.env.SANAD_STATE_DIR, { recursive: true });
fs.writeFileSync(path.join(root, 'empty.gitconfig'), '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'empty.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });
const slash = (p) => String(p).replace(/\\/g, '/');

// A repository with a test runner that prints as vitest does; the spec and its output folder sit outside it.
const repo = path.join(root, 'repo');
fs.mkdirSync(path.join(repo, 'node_modules', 'vitest'), { recursive: true });
const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true }).stdout.trim();
git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
fs.writeFileSync(path.join(repo, 'app.js'), 'export const value = 1;\n');
const runner = path.join(repo, 'node_modules', 'vitest', 'vitest.mjs');
const PASS = 'for (let i = 0; i < 3; i++) console.log(" ✓ src/app.test.js > case " + i);\nconsole.log("\\n Test Files  1 passed (1)\\n      Tests  3 passed (3)");';
fs.writeFileSync(runner, PASS);
git('add', 'app.js', '.gitignore'); git('commit', '-qm', 'fixture');
const TREE = git('rev-parse', 'HEAD^{tree}');
const REPO = slash(fs.realpathSync.native(repo));

let k = 0;
/** One evidence run of its own spec and output folder, typed as `typed(specPath)`; its session log, and the scan of it. */
function filteredRun(pipe, { runs = 1 } = {}) {
  const dir = path.join(root, `run-${++k}`);
  fs.mkdirSync(dir, { recursive: true });
  const spec = path.join(dir, 'spec.json');
  fs.writeFileSync(spec, JSON.stringify({ executable: process.execPath, args: ['node_modules/vitest/vitest.mjs', 'run', 'src/app.test.js'], cwd: repo, outputRoot: path.join(dir, 'out') }));
  const typed = `node ${slash(script)} --spec ${slash(spec)} ${pipe}`;
  const line = `"${slash(process.execPath)}" "${slash(script)}" --spec "${slash(spec)}" ${pipe}`;
  const from = new Date().toISOString();
  let r;
  for (let i = 0; i < runs; i++) r = spawnSync(gitBash().exe, ['-c', line], { encoding: 'utf8', windowsHide: true, env: bashEnv() });
  const to = new Date(Date.now() + 1).toISOString();
  const rows = [
    { type: 'assistant', timestamp: from, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'e1', name: 'Bash', input: { command: typed } }] } },
    { type: 'user', timestamp: to, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: r.stdout, is_error: false }] } },
  ];
  const log = path.join(dir, 'session.jsonl');
  fs.writeFileSync(log, rows.map((x) => JSON.stringify(x) + '\n').join(''));
  return { out: r.stdout, status: r.status, spec, res: scan.scanTranscript(log) };
}

// ---- the guard, in the sandbox of pr1-draft-pr-evidence.test.mjs, on the real repository's path and tree ----------------
const passing = (over = {}) => ({
  lastEdit: 0, lastEditPath: REPO + '/app.js', lastNonGitEdit: 0, lastNonRemoteEdit: 0, remoteCheckouts: [], passedTrees: [],
  lastVerify: -1, lastVerifyResult: -1, lastFailedVerify: -1, lastPendingVerify: -1, lastCancelledVerify: -1, lastCancelledVerifyCommand: '',
  completedCheck: null, lastBoundCheck: -1, passingReceipts: [],
  lastReviewerRun: 3, lastReviewerResult: 4, lastReview: 5, lastReviewVerdict: 'PASS', lastReviewText: 'REVIEW: PASS', lastRangeDiff: -1,
  lastGate: 6, lastGateVerdict: 'PASS', lastProviderRun: -1, lastProviderResult: -1, lastFailedProvider: -1, lastPendingProvider: -1, ...over,
});
const EVIDENCE = ['passedTrees', 'lastVerify', 'lastVerifyResult', 'lastFailedVerify', 'lastPendingVerify', 'completedCheck', 'lastBoundCheck', 'passingReceipts'];
function guard(res, command = 'git push origin feature/check', transcript = null) {
  const s = passing(Object.fromEntries(EVIDENCE.filter((key) => res[key] !== undefined).map((key) => [key, res[key]])));
  const TP = 'C:/virtual/transcript.jsonl';
  const input = { cwd: REPO, transcript_path: TP, hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command } };
  const fakeFs = {
    readFileSync(p) { if (p === 0) return JSON.stringify(input); if (p === TP && transcript !== null) return transcript; throw Error('Unexpected read: ' + p); },
    existsSync: (p) => p === TP,
    statSync() { throw Error('Unexpected stat'); },
  };
  const answer = (args) => {
    if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return REPO + '/.git';
    if (args[0] === 'rev-parse' && args.includes('--show-toplevel')) return REPO;
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref' && args[2] === 'HEAD') return 'feature/check';
    if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') return TREE;
    if (args[0] === 'rev-parse' && String(args[2] || '').endsWith('^{commit}')) return 'a'.repeat(40);
    if (args[0] === 'rev-parse' && args.includes('--quiet')) return 'b'.repeat(40);
    if (args[0] === 'merge-base') return 'c'.repeat(40);
    if (args[0] === 'diff' && args.includes('--name-only')) return 'app.js\0';
    if (args[0] === 'diff') return '';
    if (args[0] === 'ls-tree') return '100644 blob ' + '2'.repeat(40) + '\t' + args.at(-1);
    if (args[0] === 'status') return '';
    if (args[0] === 'config') throw Object.assign(Error('exit 1'), { status: 1 });
    throw Error('Unexpected git call: ' + args.join(' '));
  };
  let stdout = '';
  const halt = Symbol('exit');
  try {
    vm.runInNewContext(fs.readFileSync(path.join(hooks, 'policy-guard.js'), 'utf8').replace(/^#!.*/, ''), {
      __dirname: hooks, Buffer, Date: { now: () => 1_000_000 },
      require(n) {
        if (n === 'fs') return fakeFs;
        if (n === 'path') return path;
        if (n === 'os') return { homedir: () => 'C:/Users/dev', tmpdir: () => 'C:/Users/dev/AppData/Local/Temp' };
        if (n.endsWith('shell-command.cjs')) return shell;
        if (n.endsWith('verification-target.cjs')) return require(path.join(hooks, 'lib', 'verification-target.cjs'));
        if (n.endsWith('code-paths.cjs')) return require(path.join(hooks, 'lib', 'code-paths.cjs'));
        if (n.endsWith('transcript-scan.js')) return { scanTranscript: () => s };
        if (n === 'child_process') return { execFileSync(exe, args) { return answer(args); } };
        throw Error('Unexpected require: ' + n);
      },
      process: { cwd: () => REPO, stdout: { write: (x) => { stdout += x; } }, exit: () => { throw halt; } },
    });
  } catch (e) { if (e !== halt) throw e; }
  const h = (stdout ? JSON.parse(stdout) : {}).hookSpecificOutput || {};
  return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' };
}

test('[item A] a run filtered by grep down to its status: the guarded push accepts it without a second run', () => {
  const run = filteredRun(`2>&1 | grep -oE '"status":"[a-z]+"'`);
  assert.equal(run.status, 0, run.out);
  assert.doesNotMatch(run.out, /runId/, 'the filter dropped the receipt line');
  assert.equal(run.res.passingReceipts.length, 1, 'counted from the run\'s own record');
  assert.equal(run.res.passingReceipts[0].treeBefore, TREE, 'for the exact tree it ran on');
  const g = guard(run.res);
  assert.equal(g.decision, 'allow', g.reason);
  // As strict as before: the guard asks for the same tree; a push of another tree is refused.
  const other = guard({ ...run.res, passingReceipts: run.res.passingReceipts.map((c) => ({ ...c, treeBefore: '9'.repeat(40), treeAfter: '9'.repeat(40) })), passedTrees: ['9'.repeat(40)] });
  assert.equal(other.decision, 'deny');
  assert.match(other.reason, /a completed evidence\.mjs check of this repository and the exact outgoing tree/);
});

test('[item A] a filtered failed run is a failure; two runs inside one command, or a forged runId, earn no credit', () => {
  fs.writeFileSync(runner, 'console.log(" FAIL  src/app.test.js > case 1\\nAssertionError: expected 1 to be 2\\n\\n Test Files  1 failed (1)\\n      Tests  1 failed (1)"); process.exitCode = 1;');
  try {
    const bad = filteredRun(`2>&1 | grep -oE '"status":"[a-z]+"'`);
    assert.equal(bad.res.passingReceipts.length, 0);
    assert.equal(guard(bad.res).decision, 'deny');
  } finally { fs.writeFileSync(runner, PASS); }
  const twice = filteredRun(`2>&1 | grep -c x`, { runs: 2 });
  assert.equal(twice.res.passingReceipts.length, 0, 'two records in the window: which one is unknown, so neither counts');
  // A cut line that shows a runId of no record is no credit, as before (the window is read only when no runId shows).
  const pipe = '2>&1 | tail -4 | cut -c1-300';
  const shown = filteredRun(pipe);
  assert.equal(shown.res.passingReceipts.length, 1, 'the real cut line counts, as before');
  const forged = shown.out.replace(/"runId":"[a-f0-9-]{36}"/, '"runId":"00000000-0000-4000-8000-000000000000"');
  const dir = path.dirname(shown.spec);
  const log = path.join(dir, 'forged.jsonl');
  const at = (ms) => new Date(Date.now() + ms).toISOString();
  fs.writeFileSync(log, [
    { type: 'assistant', timestamp: at(-60000), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'e1', name: 'Bash', input: { command: `node ${slash(script)} --spec ${slash(shown.spec)} ${pipe}` } }] } },
    { type: 'user', timestamp: at(1000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: forged, is_error: false }] } },
  ].map((x) => JSON.stringify(x) + '\n').join(''));
  assert.equal(scan.scanTranscript(log).passingReceipts.length, 0);
});

// ---- Codex review round 1 of PR 2 (notes 6, 7, 9, 13): the record read must be this command's own ------------------
/** A session log of one filtered evidence command of `spec`, given at `from` (ms) and answered at `to` (ms). */
function windowLog(spec, from, to, name) {
  const log = path.join(path.dirname(spec), name + '.jsonl');
  fs.writeFileSync(log, [
    { type: 'assistant', timestamp: new Date(from).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w1', name: 'Bash', input: { command: `node ${slash(script)} --spec ${slash(spec)} 2>&1 | grep -c x` } }] } },
    { type: 'user', timestamp: new Date(to).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', content: '1', is_error: false }] } },
  ].map((x) => JSON.stringify(x) + '\n').join(''));
  return scan.scanTranscript(log);
}
/** The one record of a real passing filtered run, with its file, rewritten by `change`. */
function realRecord(change = (m) => m) {
  const run = filteredRun(`2>&1 | grep -c x`);
  const out = path.join(path.dirname(run.spec), 'out');
  const file = path.join(out, fs.readdirSync(out).find((n) => n.startsWith('check-')), 'metadata.json');
  const meta = change(JSON.parse(fs.readFileSync(file, 'utf8')));
  fs.writeFileSync(file, JSON.stringify(meta));
  return { run, meta, out };
}

test('[codex r1-8] a filtered check, then a branch switch before the gate: refused, as for a check whose receipt shows', () => {
  const run = filteredRun(`2>&1 | grep -oE '"status":"[a-z]+"'`);
  assert.equal(run.res.passingReceipts.length, 1);
  const row = (role, content) => JSON.stringify({ type: role, message: { role, content } }) + '\n';
  const log = (between) => [
    row('assistant', [{ type: 'tool_use', id: 'c1', name: 'Bash', input: { command: `node ${slash(script)} --spec s.json 2>&1 | grep -oE '"status":"[a-z]+"'` } }]),
    row('user', [{ type: 'tool_result', tool_use_id: 'c1', content: '"status":"passed"' }]),
    ...between,
    row('assistant', [{ type: 'text', text: 'GATE: PASS' }]),
  ].join('');
  const switched = log([row('assistant', [{ type: 'tool_use', id: 's1', name: 'Bash', input: { command: 'git switch other' } }]), row('user', [{ type: 'tool_result', tool_use_id: 's1', content: '' }])]);
  const g = guard(run.res, undefined, switched);
  assert.equal(g.decision, 'deny', g.reason);
  assert.match(g.reason, /a `git switch` or `git checkout` ran after the check of the outgoing tree/);
  // With no switch, the same filtered check is accepted.
  assert.equal(guard(run.res, undefined, log([])).decision, 'allow');
  // Codex review round 2 of PR 2: a switch in a command that also names evidence.mjs is still a switch, and a cut that
  // leaves only the words CHECK_COMPLETED (no tree) is still a filtered check.
  const sneaky = log([row('assistant', [{ type: 'tool_use', id: 's2', name: 'Bash', input: { command: 'git switch other && git log -1 -- skills/gate/scripts/evidence.mjs' } }]), row('user', [{ type: 'tool_result', tool_use_id: 's2', content: '' }])]);
  assert.equal(guard(run.res, undefined, sneaky).decision, 'deny');
  const cut = switched.replace('"status":"passed"', 'CHECK_COMPLETED').replace('\\"status\\":\\"passed\\"', 'CHECK_COMPLETED');
  assert.ok(cut.includes('CHECK_COMPLETED'), 'the cut output');
  assert.equal(guard(run.res, undefined, cut).decision, 'deny');
});

test('[codex r1-6] a run that ended just before the command was given is not its result', () => {
  const T = Date.parse('2026-12-17T10:00:00.000Z');
  const { run } = realRecord((m) => ({ ...m, startedAt: new Date(T).toISOString(), completedAt: new Date(T + 100).toISOString() }));
  // The next command of the same spec starts 800 ms after that run ended, and saves no record of its own.
  assert.equal(windowLog(run.spec, T + 900, T + 5000, 'later').passingReceipts.length, 0);
  // Its own window still finds it.
  assert.equal(windowLog(run.spec, T - 1, T + 5000, 'own').passingReceipts.length, 1);
});

test('[codex r1-7] two specs sharing one output folder: a record of the other command is no credit', () => {
  const { run, meta, out } = realRecord();
  const other = path.join(path.dirname(run.spec), 'other-spec.json');
  fs.writeFileSync(other, JSON.stringify({ executable: process.execPath, args: ['node_modules/vitest/vitest.mjs', 'run', 'src/other.test.js'], cwd: repo, outputRoot: out }));
  const from = Date.parse(meta.startedAt) - 1, to = Date.parse(meta.completedAt) + 1;
  assert.equal(windowLog(other, from, to, 'other').passingReceipts.length, 0);
  assert.equal(windowLog(run.spec, from, to, 'same').passingReceipts.length, 1);
});

test('[codex r1-13] a run whose timed-out files passed alone (retired) is judged by that rerun\'s own output', () => {
  const { run, meta } = realRecord();
  const dir = path.dirname(run.spec);
  const first = path.join(dir, 'first.log'), again = path.join(dir, 'again.log');
  fs.writeFileSync(first, ' FAIL  src/app.test.js > case 1\nError: Test timed out in 5000ms.\n\n Test Files  1 failed (1)\n      Tests  1 failed | 2 passed (3)\n');
  fs.writeFileSync(again, ' ✓ src/app.test.js > case 1\n\n Test Files  1 passed (1)\n      Tests  1 passed (1)\n');
  const file = path.join(dir, 'out', fs.readdirSync(path.join(dir, 'out')).find((n) => n.startsWith('check-')), 'metadata.json');
  fs.writeFileSync(file, JSON.stringify({ ...meta, stdout: first, retired: { files: ['src/app.test.js'], firstExitCode: 1, rerunRunId: '11111111-1111-4111-8111-111111111111', rerunStdout: again, at: meta.completedAt } }));
  const res = windowLog(run.spec, Date.parse(meta.startedAt) - 1, Date.parse(meta.completedAt) + 1, 'retired');
  assert.equal(res.passingReceipts.length, 1, 'passed when run again alone, as its receipt says');
});

test('[codex r1-9] a pass read from a run\'s own record never stands for a receipt line the session shows', async () => {
  const run = filteredRun(`2>&1 | grep -oE '"status":"[a-z]+"'`);
  assert.equal(run.res.passingReceipts.length, 1);
  assert.equal(run.res.passingReceipts[0].window, true, 'marked as read from the record');
  const scripts = path.resolve(hooks, '..', 'skills', 'gate', 'scripts');
  const { seenReceipts } = await import(new URL('file:///' + slash(path.join(scripts, 'trusted.mjs')).replace(/^\/+/, '')).href);
  const { scannerPassed } = await import(new URL('file:///' + slash(path.join(scripts, 'run-record.mjs')).replace(/^\/+/, '')).href);
  // An empty suite's receipt line the session shows, passed by its exit code, on the same tree and folder.
  const shown = { runId: '22222222-2222-4222-8222-222222222222', status: 'passed', nativeExitCode: 0, executable: 'npm', args: ['test'], cwd: REPO, source: { toplevel: REPO, treeBefore: TREE, treeAfter: TREE } };
  const runs = [{ command: `node ${slash(path.join(scripts, 'evidence.mjs'))} --spec s.json`, output: 'CHECK_COMPLETED ' + JSON.stringify(shown), at: new Date().toISOString() }];
  const passing = run.res.passingReceipts.map((p) => ({ ...p, cwd: REPO }));
  assert.deepEqual(seenReceipts(runs, passing, { installedDir: scripts }), []);
  assert.equal(scannerPassed(passing, shown), false);
});

test('[codex r1-12] a worker\'s filtered check is read from its own record too', () => {
  const { run, meta } = realRecord();
  const dir = path.dirname(run.spec);
  const main = path.join(dir, 'with-worker.jsonl');
  const line = (o) => JSON.stringify(o);
  const t0 = Date.parse(meta.startedAt);
  const at = (ms) => new Date(t0 + ms).toISOString();
  fs.writeFileSync(main, [
    line({ type: 'assistant', timestamp: at(-60000), cwd: repo, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w1', name: 'Agent', input: { subagent_type: 'sanad:sonnet-worker', prompt: 'Run the check.' } }] } }),
    line({ type: 'user', timestamp: at(-59000), cwd: repo, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'agentId: abc' }] }, toolUseResult: { agentId: 'abc', status: 'completed' } }),
    line({ type: 'assistant', timestamp: at(600000), cwd: repo, message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] } }),
  ].join('\n') + '\n');
  const sub = path.join(dir, 'with-worker', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'agent-abc.meta.json'), JSON.stringify({ agentType: 'sanad:sonnet-worker' }));
  fs.writeFileSync(path.join(sub, 'agent-abc.jsonl'), [
    line({ type: 'assistant', isSidechain: true, timestamp: at(-1), cwd: repo, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'h1', name: 'Bash', input: { command: `node ${slash(script)} --spec ${slash(run.spec)} 2>&1 | grep -c x` } }] } }),
    line({ type: 'user', isSidechain: true, timestamp: new Date(Date.parse(meta.completedAt) + 1).toISOString(), cwd: repo, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'h1', content: '1' }] }, toolUseResult: { exitCode: 0 } }),
  ].join('\n') + '\n');
  const res = scan.scanTranscript(main);
  assert.equal(res.passingReceipts.length, 1, JSON.stringify(res.passingReceipts));
  assert.equal(res.passingReceipts[0].treeAfter, TREE);
});

test('[codex r1-14] a refused check whose record cannot be saved says RECEIPT NOT SAVED too', async (t) => {
  const { runCommand } = await import(new URL('file:///' + slash(script).replace(/^\/+/, '')).href);
  const dir = path.join(root, 'refused');
  fs.mkdirSync(dir, { recursive: true });
  const real = fs.writeFileSync;
  let writes = 0;
  // The first record write works; the refused check's own record write fails, as a full disk would.
  t.mock.method(fs, 'writeFileSync', function (file, ...rest) {
    if (String(file).endsWith('metadata.json') && ++writes === 2) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    return real.call(this, file, ...rest);
  });
  await assert.rejects(runCommand({ executable: 'bash', args: ['-c', 'true | false'], cwd: repo, outputRoot: path.join(dir, 'out') }),
    (e) => e.receiptNotSaved === true && /^RECEIPT NOT SAVED: .* cannot be written \(ENOSPC\); this run cannot count$/.test(e.message));
  assert.equal(writes, 2, 'the refused check wrote its record');
});

test('[item A] a receipt that cannot be saved is said at once, in one line, with the command that fixes it', () => {
  const dir = path.join(root, 'unsaved');
  fs.mkdirSync(dir, { recursive: true });
  const blocked = path.join(dir, 'out');
  fs.writeFileSync(blocked, 'a file where the receipt folder should be');
  const spec = path.join(dir, 'spec.json');
  fs.writeFileSync(spec, JSON.stringify({ executable: process.execPath, args: ['node_modules/vitest/vitest.mjs', 'run'], cwd: repo, outputRoot: blocked }));
  const r = spawnSync(process.execPath, [script, '--spec', spec], { encoding: 'utf8', windowsHide: true, env: process.env });
  assert.notEqual(r.status, 0);
  const lines = r.stderr.split(/\r?\n/).filter((l) => /RECEIPT NOT SAVED/.test(l));
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], /^CHECK_FAILED RECEIPT NOT SAVED: .*out.* cannot be written \(E[A-Z]+\); this run cannot count\. Fix: /);
  assert.ok(lines[0].endsWith(`then run it again: node ${slash(script)} --spec ${slash(spec)}`), lines[0]);
});
