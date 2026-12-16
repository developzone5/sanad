import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 2026-12-16 (Codex review PR 113, family 20: A13, A14, A15; and the push guard's half of family 1). The push guard's
// refusals keep their decision; only their text changes: `Run:` and its "run it yourself" line are given only for a Sanad
// tool command with every word filled from what the guard knows (the task's round, notes folder and the reviewer reports
// as they are named there). A command with a placeholder is a form to fill in; a check the session ran itself is named,
// never handed back as a command (the scanner keeps it without its quotes and `&&`/`||`). The guard runs in a sandbox, as
// in v15-guard-messages.test.mjs: scripted git answers and a scripted scan; no real process, file or session is touched.
const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shell = require(path.join(hooks, 'lib', 'shell-command.cjs'));
const PLUGIN = path.resolve(hooks, '..').replace(/\\/g, '/');
const TOOLS = PLUGIN + '/skills/gate/scripts';
const word = (s) => (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'");
const tool = (name) => 'node ' + word(TOOLS + '/' + name);
// 2026-12-16 (Codex review PR 113, family 10, rounds 2-3): origin/main's guard is read only where git cannot fetch it. Only
// a partial clone (a promisor remote) fetches a missing object on demand, on any git version: a partial clone is not read
// at all, and a missing object skips the comparison with a plain reason, never a download into the real repository.
const gitHere = (args) => execFileSync('git', args, { cwd: path.resolve(hooks, '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024, windowsHide: true });
let OLD = null;
try { OLD = gitHere(['config', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.promisor)$']).trim() ? null : 'unread'; } catch { OLD = 'unread'; }
try { if (OLD) OLD = gitHere(['cat-file', 'blob', 'origin/main:hooks/policy-guard.js']); } catch { OLD = null; }
const NEW = fs.readFileSync(path.join(hooks, 'policy-guard.js'), 'utf8');

const REPO = 'C:/repos/example';
const TP = 'C:/virtual/transcript.jsonl';
const STATE = 'C:/virtual/state';
const NOTES = 'C:/virtual/notes/task';
const TREE = '1'.repeat(40);
const RUN_IT = "never read or work around this guard's code";
const receipt = (cwd, tree = TREE, seq = 2) => ({ toplevel: REPO, treeBefore: tree, treeAfter: tree, cwd, seq });
const passing = (over = {}) => ({
  lastEdit: 1, lastEditPath: REPO + '/src/App.cs', lastNonGitEdit: 1, lastNonRemoteEdit: 1, remoteCheckouts: [], passedTrees: [TREE],
  lastVerify: 2, lastVerifyResult: 2, lastFailedVerify: -1, lastPendingVerify: -1, lastCancelledVerify: -1, lastCancelledVerifyCommand: '',
  completedCheck: { cwd: REPO, source: { toplevel: REPO, treeBefore: TREE, treeAfter: TREE } }, lastBoundCheck: 2, passingReceipts: [receipt(REPO)],
  lastReviewerRun: 3, lastReviewerResult: 4, lastReview: 5, lastReviewVerdict: 'PASS', lastReviewText: 'REVIEW: PASS', lastRangeDiff: -1,
  lastGate: 6, lastGateVerdict: 'PASS', lastProviderRun: -1, lastProviderResult: -1, lastFailedProvider: -1, lastPendingProvider: -1,
  openReviewNotes: [], reviewRefutable: [], ...over,
});
const REPO_ABS = path.resolve(REPO).replace(/\\/g, '/');
const POINTER = path.join(STATE, 'sanad-task', crypto.createHash('sha1').update(REPO_ABS.toLowerCase()).digest('hex').slice(0, 16) + '.json');

function guard(src, { scan = passing(), codePaths = ['src/App.cs'], task = false, files = ['task.json'], dry = false, command = 'git push origin feature/check', upstream = 'a'.repeat(40) } = {}) {
  const input = { cwd: REPO, transcript_path: TP, hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command } };
  if (dry) input.sanad_push_check = true;
  const lower = (p) => String(p).replace(/\\/g, '/').toLowerCase();
  const fakeFs = {
    readFileSync(p) {
      if (p === 0) return JSON.stringify(input);
      if (task && p === POINTER) return JSON.stringify({ top: REPO_ABS.toLowerCase(), notes: NOTES });
      throw Error('Unexpected read: ' + p);
    },
    existsSync: (p) => p === TP || (task && lower(p) === lower(path.join(path.resolve(REPO), '.git'))),
    realpathSync: Object.assign((p) => p, { native: (p) => p }),
    statSync(p) { if (task && p === NOTES) return { isDirectory: () => true }; throw Error('Unexpected stat'); },
    readdirSync(p) { if (task && p === NOTES) return files; throw Error('Unexpected readdir'); },
  };
  const answer = (args) => {
    if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return REPO + '/.git';
    if (args[0] === 'rev-parse' && args.includes('--show-toplevel')) return REPO;
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref' && args[2] === 'HEAD') return 'feature/check';
    if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') return TREE;
    if (args[0] === 'rev-parse' && args[2] === '@{u}^{commit}') return upstream;
    if (args[0] === 'rev-parse' && String(args[2] || '').endsWith('^{commit}')) return 'a'.repeat(40);
    if (args[0] === 'rev-parse' && args.includes('--quiet')) return 'b'.repeat(40);
    if (args[0] === 'merge-base') return 'c'.repeat(40);
    if (args[0] === 'rev-list') return 'd'.repeat(40) + '\n';
    if (args[0] === 'diff' && args.includes('--name-only')) return codePaths.join('\0') + '\0';
    if (args[0] === 'diff') return '';
    if (args[0] === 'ls-tree') return '100644 blob ' + '2'.repeat(40) + '\t' + args.at(-1);
    if (args[0] === 'status') return '';
    if (args[0] === 'config') throw Object.assign(Error('exit 1'), { status: 1 });
    throw Error('Unexpected git call: ' + args.join(' '));
  };
  const scanLib = { scanTranscript: () => scan, openNotesMessage: (open) => 'Open reviewer notes:\n' + open.map((n) => '  N' + n.n).join('\n') };
  let stdout = '';
  const halt = Symbol('exit');
  try {
    vm.runInNewContext(src.replace(/^#!.*/, ''), {
      __dirname: hooks, Buffer, Date: { now: () => 1_000_000 },
      require(n) {
        if (n === 'fs') return fakeFs;
        if (n === 'path') return path;
        if (n === 'os') return { homedir: () => 'C:/virtual/home', tmpdir: () => 'C:/virtual/tmp' };
        if (n === 'crypto') return crypto;
        if (n.endsWith('shell-command.cjs')) return shell;
        if (n.endsWith('verification-target.cjs')) return require(path.join(hooks, 'lib', 'verification-target.cjs'));
        if (n.endsWith('code-paths.cjs')) return require(path.join(hooks, 'lib', 'code-paths.cjs'));
        if (n.endsWith('transcript-scan.js')) return scanLib;
        if (n === 'child_process') return { execFileSync(exe, args) { return answer(args); } };
        throw Error('Unexpected require: ' + n);
      },
      process: { cwd: () => REPO, env: task ? { SANAD_STATE_DIR: STATE } : {}, stdout: { write: (s) => { stdout += s; } }, exit: () => { throw halt; } },
    });
  } catch (e) { if (e !== halt) throw e; }
  const o = stdout ? JSON.parse(stdout) : {};
  const h = o.hookSpecificOutput || {};
  return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '', dry: o.sanad_push_check || null };
}
// The same decision as origin/main (when that ref is in this checkout), and as the expected one.
function same(t, opts, expected) {
  const now = guard(NEW, opts);
  assert.equal(now.decision, expected, now.reason);
  if (OLD === null) t.diagnostic('origin/main\'s policy-guard.js is not in this checkout, or this is a partial clone (nothing is fetched): the comparison with the old guard was skipped');
  else assert.equal(guard(OLD, opts).decision, now.decision, 'the decision is origin/main\'s');
  return now;
}
const noRun = (reason) => { assert.ok(!reason.includes('. Run: '), 'no Run: ' + reason); assert.ok(!reason.includes(RUN_IT), 'no run-it line: ' + reason); };
const ROUND = tool('sanad.mjs') + ' round --repo ' + word(REPO_ABS) + ' --notes ' + word(NOTES);

test('[A13] the note check is given with the reviewer reports as the notes folder names them', (t) => {
  const scan = passing({ openReviewNotes: [{ n: 2 }] });
  const files = ['task.json', 'codex-review.md', 'claude-fresh.md', 'second-review.md', 'review-extra.md', 'codex.log', 'notes.md', 'second-review-old.md'];
  const now = same(t, { scan, task: true, files }, 'deny');
  const reports = ['claude-fresh.md', 'codex-review.md', 'review-extra.md', 'second-review.md'].map((n) => NOTES + '/' + n).join(',');
  assert.ok(now.reason.includes('. Run: ' + tool('note-check.mjs') + ' --brief --notes ' + word(NOTES) + ' --reports ' + word(reports) + ' --repo ' + word(REPO_ABS)), now.reason);
  assert.ok(now.reason.includes(RUN_IT));
  // No report in the folder: the command keeps its placeholder, so it is a form, never a command to run.
  const none = same(t, { scan, task: true, files: ['task.json'] }, 'deny');
  noRun(none.reason);
  assert.match(none.reason, /Command form \(fill in each <…> first; this guard cannot fill it\): .*--reports <the saved reviewer reports, comma-separated>/);
});

test('[A14] a folder with no check of its own: the task\'s round with a task; a form to fill in without one', (t) => {
  const opts = { codePaths: ['Api/Program.cs', 'web/src/App.tsx'], scan: passing({ passingReceipts: [receipt(REPO + '/Api')] }) };
  const withTask = same(t, { ...opts, task: true }, 'deny');
  assert.ok(withTask.reason.includes('. Run: ' + ROUND + ' (it must leave a passing check that ran in web/ or at the repository root). ' ), withTask.reason);
  assert.ok(withTask.reason.includes(RUN_IT));
  const without = same(t, opts, 'deny');
  noRun(without.reason);
  assert.match(without.reason, /Command form \(fill in each <…> first; this guard cannot fill it\): node \S+evidence\.mjs --spec <gate-check\.json>/);
  const dry = guard(NEW, { ...opts, dry: true });
  assert.ok(dry.dry.checks.some((c) => c.kind === 'folder' && c.run === false), JSON.stringify(dry.dry));
});

test('[A15] a failed, stopped or running check of the session is named, never handed back as a command', (t) => {
  const cases = [
    [passing({ lastFailedVerify: 2.1, lastFailedVerifyStop: 2.1, lastFailedVerifyStopCommand: 'pytest -k add or multiply' }), /Check: the check `pytest -k add or multiply` — failed\. Next: fix the cause, then run that check again yourself/, 'failed'],
    [passing({ lastCancelledVerify: 2.1, lastCancelledVerifyCommand: 'dotnet test ; echo done' }), /Check: the check `dotnet test ; echo done` — stopped before it finished\. Next: run that check again yourself/, 'stopped'],
    [passing({ lastPendingVerify: 2.1, lastPendingVerifyStop: 2.1, lastPendingVerifyStopCommand: 'npm run build' }), /Check: the check `npm run build` — still running, or its result was never read\. Next: read the running job/, 'running'],
  ];
  for (const [scan, text, kind] of cases) {
    for (const task of [false, true]) {
      const now = same(t, { scan, task }, 'deny');
      assert.match(now.reason, text);
      noRun(now.reason);
      const dry = guard(NEW, { scan, task, dry: true });
      const entry = dry.dry.checks.find((c) => c.kind === kind);
      assert.ok(entry && entry.command === '' && entry.run === false, JSON.stringify(dry.dry));
    }
  }
  // Its command not on record: the task's round is the command (with a task), a form without one.
  const unknown = passing({ lastFailedVerify: 2.1 });
  assert.ok(same(t, { scan: unknown, task: true }, 'deny').reason.includes('. Run: ' + ROUND), 'the round');
  noRun(same(t, { scan: unknown }, 'deny').reason);
});

test('[20] a placeholder never gets the run-it line: gate, review, reviewer and range-diff refusals without a task', (t) => {
  const reused = { lastReviewText: 'REVIEW: PASS — reused', lastReviewerRun: 0.5, lastReviewerResult: 0.6 };
  for (const scan of [passing({ lastGate: -1, lastGateVerdict: '' }), passing({ lastReview: -1, lastReviewVerdict: '', lastReviewText: '' }),
    passing({ lastReviewerRun: -1, lastReviewerResult: -1 }), passing({ ...reused })]) {
    const now = same(t, { scan }, 'deny');
    noRun(now.reason);
    assert.match(now.reason, /Command form \(fill in each <…> first; this guard cannot fill it\)/);
    // With a task every word is filled (the range-diff's refs never are).
    const task = guard(NEW, { scan, task: true });
    assert.equal(task.decision, 'deny');
    if (!/range-diff/.test(task.reason)) assert.ok(task.reason.includes(RUN_IT), task.reason);
    else noRun(task.reason);
  }
  // A command that is no Sanad tool (the PR's upstream push) is shown, never with the run-it line.
  const draft = 'gh pr create --draft --base staging --title t --body b';
  const up = same(t, { command: draft, upstream: 'e'.repeat(40) }, 'deny');
  noRun(up.reason);
  assert.match(up.reason, / Command: git push -u origin feature\/check\./);
});

test('[family 1] a failure the scanner saw answered counts again unless its answer ran on the outgoing tree', (t) => {
  const answered = (trees) => passing({ answeredFailures: [{ seq: 2.1, command: 'pytest -q tests/test_calc.py', trees }] });
  assert.equal(guard(NEW, { scan: answered([TREE]) }).decision, 'allow', 'answered on the tree being pushed');
  const other = guard(NEW, { scan: answered(['9'.repeat(40)]) });
  assert.equal(other.decision, 'deny');
  assert.match(other.reason, /Check: the check `pytest -q tests\/test_calc\.py` \(its later pass ran on another tree\) — failed/);
  // Without the field (an older scanner), the guard is main's.
  assert.equal(guard(NEW, { scan: passing() }).decision, 'allow');
});
