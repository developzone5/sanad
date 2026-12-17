// 2026-12-11 (owner, PR 1 item 6): "Opening a draft PR: the publish guard accepts evidence recorded from any folder of
// the repository. When it refuses, one line says exactly what is missing and the one command that fixes it."
// A draft `gh pr create` skips only the per-top-level-folder rule and also takes a passing receipt of this exact tree
// from another work tree of the same repository; `git push` and a non-draft PR are judged exactly as before.
// The guard runs in a sandbox (as guard-nested.test.mjs H8): scripted git answers and a scripted scan; no process, file
// or network is touched.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shell = require(path.join(hooks, 'lib', 'shell-command.cjs'));
const PLUGIN = path.resolve(hooks, '..').replace(/\\/g, '/');

const REPO = 'C:/repos/example';
const OTHER_WT = 'C:/repos/example-wt';          // another work tree of the same repository
const STRANGER = 'C:/repos/stranger';            // another repository
const TP = 'C:/virtual/transcript.jsonl';
const TREE = '1'.repeat(40);
const receipt = (cwd, tree = TREE, toplevel = REPO) => ({ toplevel, treeBefore: tree, treeAfter: tree, cwd });
const passing = (over = {}) => ({
  lastEdit: 1, lastEditPath: REPO + '/src/App.cs', lastNonGitEdit: 1, lastNonRemoteEdit: 1, remoteCheckouts: [], passedTrees: [TREE],
  lastVerify: 2, lastVerifyResult: 2, lastFailedVerify: -1, lastPendingVerify: -1, lastCancelledVerify: -1, lastCancelledVerifyCommand: '',
  completedCheck: { cwd: REPO, source: { toplevel: REPO, treeBefore: TREE, treeAfter: TREE } }, lastBoundCheck: 2,
  lastReviewerRun: 3, lastReviewerResult: 4, lastReview: 5, lastReviewVerdict: 'PASS', lastReviewText: 'REVIEW: PASS', lastRangeDiff: -1,
  lastGate: 6, lastGateVerdict: 'PASS', lastProviderRun: -1, lastProviderResult: -1, lastFailedProvider: -1, lastPendingProvider: -1, ...over,
});
const commonDir = (cwd) => {
  // On Linux and macOS the parser resolves 'C:/…' under the current folder, so the folder is matched inside the path.
  const d = String(cwd || '').replace(/\\/g, '/').toLowerCase();
  if (d.includes(REPO.toLowerCase())) return REPO + '/.git';              // REPO and REPO-wt share one git common dir
  if (d.includes(STRANGER.toLowerCase())) return STRANGER + '/.git';
  throw Object.assign(Error('not a repository'), { status: 128 });
};

function gate({ command, scan = passing(), codePaths = ['src/App.cs'], branch = 'feature/check', transcript = true, upstream = 'a'.repeat(40) } = {}) {
  const input = { cwd: REPO, transcript_path: TP, hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command } };
  const calls = [];
  const fakeFs = {
    readFileSync(p) { if (p === 0) return JSON.stringify(input); throw Error('Unexpected read: ' + p); },
    existsSync: (p) => transcript && p === TP,
    statSync() { throw Error('Unexpected stat'); },
  };
  const answer = (args, opts) => {
    if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return commonDir(opts && opts.cwd);
    if (args[0] === 'rev-parse' && args.includes('--show-toplevel')) return REPO;
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref' && args[2] === 'HEAD') return branch;
    if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') return TREE;
    if (args[0] === 'rev-parse' && args[2] === '@{u}^{commit}') return upstream;
    if (args[0] === 'rev-parse' && String(args[2] || '').endsWith('^{commit}')) return 'a'.repeat(40);
    if (args[0] === 'rev-parse' && args.includes('--quiet')) return 'b'.repeat(40);
    if (args[0] === 'merge-base') return 'c'.repeat(40);
    if (args[0] === 'diff' && args.includes('--name-only')) return codePaths.join('\0') + '\0';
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
        if (n.endsWith('transcript-scan.js')) return { scanTranscript: () => scan };
        if (n === 'child_process') return { execFileSync(exe, args, opts) { calls.push(args.join(' ')); return answer(args, opts); } };
        throw Error('Unexpected require: ' + n);
      },
      process: { cwd: () => REPO, stdout: { write: (s) => { stdout += s; } }, exit: () => { throw halt; } },
    }, { timeout: 5000 });
  } catch (e) { if (e !== halt) throw e; }
  const h = (stdout ? JSON.parse(stdout) : {}).hookSpecificOutput || {};
  return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '', calls };
}

const DRAFT = 'gh pr create --draft --base staging --title t --body b';
const READY = 'gh pr create --base staging --title t --body b';
const PUSH = 'git push origin feature/check';

// ---- the draft rule ------------------------------------------------------------------------------------------------

test('[item 6] the H8 case: a draft PR passes with a check from one folder; git push and a non-draft PR are still refused', () => {
  const codePaths = ['Larkspur/Larkspur.Api/Program.cs', 'larkspur-frontend/src/App.tsx', 'docs/notes.md'];
  const scan = passing({ passingReceipts: [receipt(REPO + '/Larkspur/Larkspur.Tests')] });
  assert.equal(gate({ command: DRAFT, codePaths, scan }).decision, 'allow', 'a draft takes a passing receipt of this tree from any folder');
  const push = gate({ command: PUSH, codePaths, scan });
  assert.equal(push.decision, 'deny');
  assert.match(push.reason, /Missing: a passing check in larkspur-frontend\/ for this code/);
  const ready = gate({ command: READY, codePaths, scan });
  assert.equal(ready.decision, 'deny', 'a non-draft PR keeps the per-folder rule');
  assert.match(ready.reason, /Missing: a passing check in larkspur-frontend\//);
  // `--draft=false` opens a PR that is not a draft, so it keeps the per-folder rule too.
  const off = gate({ command: 'gh pr create --draft --draft=false --base staging --title t --body b', codePaths, scan });
  assert.equal(off.decision, 'deny', '--draft=false is no draft');
  assert.match(off.reason, /Missing: a passing check in larkspur-frontend\//);
});

test('[item 6] a draft PR takes a receipt of this exact tree from another work tree of the same repository; a push does not', () => {
  const scan = passing({ passingReceipts: [receipt(OTHER_WT, TREE, OTHER_WT)] });
  const draft = gate({ command: DRAFT, scan });
  assert.equal(draft.decision, 'allow', draft.reason + ' | ' + draft.calls.join(' | '));
  const push = gate({ command: PUSH, scan });
  assert.equal(push.decision, 'deny');
  assert.match(push.reason, /Missing: a completed evidence\.mjs check of this repository and the exact outgoing tree/);
  // A push asks git for no other work tree (no extra git call).
  const own = gate({ command: PUSH, scan: passing({ passingReceipts: [receipt(REPO)] }) });
  assert.equal(own.decision, 'allow', own.reason);
  assert.ok(!own.calls.some((c) => c.includes('--git-common-dir')), own.calls.join(' | '));
});

test('[item 6] a draft PR still refuses a receipt of another tree, or one from another repository', () => {
  const otherTree = gate({ command: DRAFT, scan: passing({ passingReceipts: [receipt(OTHER_WT, '9'.repeat(40), OTHER_WT)] }) });
  assert.equal(otherTree.decision, 'deny');
  assert.match(otherTree.reason, /Missing: a completed evidence\.mjs check/);
  const stranger = gate({ command: DRAFT, scan: passing({ passingReceipts: [receipt(STRANGER, TREE, STRANGER)] }) });
  assert.equal(stranger.decision, 'deny', 'the same tree hash in another repository proves nothing here');
});

// ---- one line per missing thing --------------------------------------------------------------------------------------

function oneLine(r, what, command) {
  assert.equal(r.decision, 'deny', r.reason);
  assert.ok(!/\r|\n/.test(r.reason), 'one line: ' + r.reason);
  assert.ok(r.reason.startsWith('Blocked by policy-guard: Missing: '), r.reason);
  assert.match(r.reason, what);
  // 2026-12-16 (Codex review PR 113, family 20; text only): `Run:` only for a Sanad tool command with every word filled.
  // A command with a <placeholder> is a form to fill in; another command (git push -u) is shown, never to run as it stands.
  if (/<[^<>\s][^<>]*>/.test(command)) assert.ok(r.reason.includes('. Command form (fill in each <…> first; this guard cannot fill it): ' + command), 'form: ' + command + ' in: ' + r.reason);
  else assert.ok(r.reason.includes('. Command: ' + command), 'shown: ' + command + ' in: ' + r.reason);
  assert.ok(!r.reason.includes('. Run: '), 'no command to run as it stands: ' + r.reason);
}
const RUN_CHECK = 'node ' + PLUGIN + '/skills/gate/scripts/evidence.mjs --spec <gate-check.json>';

test('[item 6] no session log: Missing evidence. Run: evidence.mjs', () => {
  oneLine(gate({ command: PUSH, transcript: false }), /Missing: session verification evidence/, RUN_CHECK);
});

test('[item 6] no receipt of this tree: Missing a completed evidence.mjs check. Run: evidence.mjs', () => {
  oneLine(gate({ command: PUSH, scan: passing({ passingReceipts: [receipt(REPO, '9'.repeat(40))] }) }), /Missing: a completed evidence\.mjs check of this repository and the exact outgoing tree/, RUN_CHECK);
});

test('[item 6] an unchecked folder: Missing a check in <folder>/. Run: evidence.mjs from that folder', () => {
  const r = gate({ command: PUSH, codePaths: ['api/a.cs', 'web/b.ts'], scan: passing({ passingReceipts: [receipt(REPO + '/api')] }) });
  oneLine(r, /Missing: a passing check in web\/ for this code/, RUN_CHECK + ' (it must leave a passing check that ran in web/ or at the repository root)');
});

test('[item 6] a failed check: Missing a finished, passing check. Run: evidence.mjs', () => {
  oneLine(gate({ command: PUSH, scan: passing({ lastFailedVerify: 3 }) }), /Missing: a finished, passing check after the last change/, RUN_CHECK);
});

test('[item 6] no GATE: PASS: Missing GATE. Run: notes.mjs verdict --gate', () => {
  oneLine(gate({ command: PUSH, scan: passing({ lastGateVerdict: 'FAIL' }) }), /Missing: `GATE: PASS` after the last change/, 'node ' + PLUGIN + '/skills/gate/scripts/notes.mjs verdict --gate --notes <notes dir>');
});

test('[item 6] no REVIEW: PASS: Missing REVIEW. Run: notes.mjs verdict --review', () => {
  oneLine(gate({ command: PUSH, scan: passing({ lastReviewVerdict: 'FAIL' }) }), /Missing: `REVIEW: PASS` after the last change/, 'node ' + PLUGIN + '/skills/gate/scripts/notes.mjs verdict --review --notes <notes dir>');
});

test('[item 6] no reviewer run: Missing a reviewer run. Run: review-brief.mjs --pin', () => {
  oneLine(gate({ command: PUSH, scan: passing({ lastReviewerRun: 0 }) }), /Missing: a completed independent reviewer run after the last change/, 'node ' + PLUGIN + '/skills/gate/scripts/review-brief.mjs --pin --notes <notes dir>');
});

test('[item 6] a reused review without a range-diff, or with one that proves nothing: Missing a range-diff. Run: git range-diff', () => {
  const RANGE = 'git range-diff <old-base>..<old-head> <new-base>..<new-head>, by itself so its output can be read';
  oneLine(gate({ command: PUSH, scan: passing({ lastReviewText: 'REVIEW: PASS (reused)', lastReviewerRun: 0 }) }), /Missing: a range-diff after the last change/, RANGE);
  oneLine(gate({ command: PUSH, scan: passing({ lastReviewText: 'REVIEW: PASS (reused)', lastReviewerRun: 0, lastRangeDiff: 7, lastRangeDiffChanged: -1 }) }), /Missing: a range-diff whose output proves an equal series/, RANGE);
});

test('[item 6] gh pr create without --base: Missing --base. Run: gh pr create --draft --base', () => {
  oneLine(gate({ command: 'gh pr create --draft --title t --body b' }), /Missing: an explicit `--base` on `gh pr create`/, 'gh pr create --draft --base <integration branch>');
});

test('[item 6] a PR whose upstream is not HEAD: Missing the verified branch. Run: git push -u origin <branch>', () => {
  oneLine(gate({ command: DRAFT, upstream: 'd'.repeat(40) }), /Missing: the verified branch on the remote/, 'git push -u origin feature/check');
});

test('[item 6] a PR to a non-integration base: Missing an integration base. Run: gh pr create --draft --base', () => {
  oneLine(gate({ command: 'gh pr create --draft --base feature/x --title t --body b' }), /Missing: an integration base for the PR/, 'gh pr create --draft --base <integration branch>');
});
