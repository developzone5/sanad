// 2026-12-17 (owner, item D after 1.6.0): "the receipt is tied to the exact outgoing tree (its tree hash), so any real
// change to what is pushed still refuses, whichever work tree made it. Only an edit that does not change the outgoing
// tree stops counting. Test it red on the old code first, both ways: an edit in another work tree is accepted, a change
// to the outgoing tree is refused."
// The case of this task: a helper edited a test file in its own work tree of the same repository while PR 1's tree had
// its passing check, review and gate; the push guard read that edit as "the last change" and refused PR 1's push.
// The guard runs in the sandbox of pr1-draft-pr-evidence.test.mjs (scripted git answers, a scripted scan).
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

// Codex review round 1 of PR 2 (note 10): the folders are absolute on the platform the test runs on (`C:/…` is a relative
// path on Linux and macOS).
const DRIVE = process.platform === 'win32' ? 'C:' : '';
const REPO = DRIVE + '/repos/example';
const OTHER_WT = DRIVE + '/repos/example/.claude/worktrees/agent-1';   // another work tree of the same repository, inside its folder
const SIDE_WT = DRIVE + '/repos/example-wt';                            // another work tree beside it
const TP = 'C:/virtual/transcript.jsonl';
const TREE = '1'.repeat(40);
const receipt = (tree = TREE) => ({ toplevel: REPO, treeBefore: tree, treeAfter: tree, cwd: REPO });
const scanOf = (over = {}) => ({
  lastEdit: 1, lastEditPath: REPO + '/src/App.cs', lastNonGitEdit: 1, lastNonRemoteEdit: 1, remoteCheckouts: [], passedTrees: [TREE],
  lastVerify: 2, lastVerifyResult: 2, lastFailedVerify: -1, lastPendingVerify: -1, lastCancelledVerify: -1, lastCancelledVerifyCommand: '',
  completedCheck: { cwd: REPO, source: { toplevel: REPO, treeBefore: TREE, treeAfter: TREE } }, lastBoundCheck: 2, passingReceipts: [receipt()],
  lastReviewerRun: 3, lastReviewerResult: 4, lastReview: 5, lastReviewVerdict: 'PASS', lastReviewText: 'REVIEW: PASS', lastRangeDiff: -1,
  lastGate: 6, lastGateVerdict: 'PASS', lastProviderRun: -1, lastProviderResult: -1, lastFailedProvider: -1, lastPendingProvider: -1,
  editPaths: [{ seq: 1, path: REPO + '/src/App.cs', dir: '' }], editPathsCut: -1, ...over,
});
/** The git toplevel of a folder, as git answers it: the longest known work tree that holds it. */
const topOf = (cwd) => {
  const d = String(cwd || '').replace(/\\/g, '/').toLowerCase();
  const hit = [OTHER_WT, SIDE_WT, REPO].find((t) => d === t.toLowerCase() || d.includes(t.toLowerCase() + '/') || d.endsWith(t.toLowerCase()));
  if (!hit) throw Object.assign(Error('not a repository'), { status: 128 });
  return hit;
};

function gate(scan, command = 'git push origin feature/check') {
  const input = { cwd: REPO, transcript_path: TP, hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command } };
  const fakeFs = {
    readFileSync(p) { if (p === 0) return JSON.stringify(input); throw Error('Unexpected read: ' + p); },
    existsSync: (p) => p === TP || /^C:[\\/]repos[\\/]/i.test(String(p)) || /[\\/]repos[\\/]/i.test(String(p)),
    statSync() { throw Error('Unexpected stat'); },
  };
  const answer = (args, opts) => {
    if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return REPO + '/.git';
    if (args[0] === 'rev-parse' && args.includes('--show-toplevel')) return opts && opts.cwd ? topOf(opts.cwd) : REPO;
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref' && args[2] === 'HEAD') return 'feature/check';
    if (args[0] === 'rev-parse' && args[1] === 'HEAD^{tree}') return TREE;
    if (args[0] === 'rev-parse' && String(args[2] || '').endsWith('^{commit}')) return 'a'.repeat(40);
    if (args[0] === 'rev-parse' && args.includes('--quiet')) return 'b'.repeat(40);
    if (args[0] === 'merge-base') return 'c'.repeat(40);
    if (args[0] === 'diff' && args.includes('--name-only')) return 'src/App.cs\0';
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
        if (n === 'child_process') return { execFileSync(exe, args, opts) { return answer(args, opts); } };
        throw Error('Unexpected require: ' + n);
      },
      process: { cwd: () => REPO, stdout: { write: (s) => { stdout += s; } }, exit: () => { throw halt; } },
    });
  } catch (e) { if (e !== halt) throw e; }
  const h = (stdout ? JSON.parse(stdout) : {}).hookSpecificOutput || {};
  return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' };
}

const STALE = /a completed evidence\.mjs check of this repository and the exact outgoing tree.*older than the last change/;
// The helper's edit, in its own work tree, after the check of the outgoing tree and before the gate.
const helperEdit = (file, over = {}) => scanOf({ lastEdit: 4.5, lastEditPath: file, editPaths: [{ seq: 1, path: REPO + '/src/App.cs', dir: '' }, { seq: 4.5, path: file, dir: '' }], ...over });

test('[item D] an edit in another work tree of the repository no longer makes the outgoing tree\'s check old', () => {
  for (const file of [OTHER_WT + '/skills/gate/tests/v15-fix-old-failure-r4.test.mjs', SIDE_WT + '/src/App.cs']) {
    const g = gate(helperEdit(file));
    assert.equal(g.decision, 'allow', file + ': ' + g.reason);
  }
  // The same edit named by its folder and a relative path.
  assert.equal(gate(scanOf({ lastEdit: 4.5, lastEditPath: 'src/App.cs', editPaths: [{ seq: 4.5, path: 'src/App.cs', dir: SIDE_WT }] })).decision, 'allow');
});

test('[item D] every change to what goes out still refuses, whichever work tree made it', () => {
  // An edit inside the outgoing work tree.
  assert.match(gate(helperEdit(REPO + '/src/App.cs')).reason, STALE);
  // The outgoing tree is not the tree the check ran on: refused whatever made the edit.
  const other = gate(helperEdit(SIDE_WT + '/src/App.cs', { passingReceipts: [receipt('9'.repeat(40))], passedTrees: ['9'.repeat(40)], completedCheck: { cwd: REPO, source: { toplevel: REPO, treeBefore: '9'.repeat(40), treeAfter: '9'.repeat(40) } } }));
  assert.equal(other.decision, 'deny');
  assert.match(other.reason, /exact outgoing tree/);
  // A git move or a generated write names no file: it counts, even with another work tree's folder.
  for (const p of ['<git>', '<generated>']) assert.match(gate(scanOf({ lastEdit: 4.5, lastNonGitEdit: 4.5, lastEditPath: p, editPaths: [{ seq: 4.5, path: p, dir: SIDE_WT }] })).reason, STALE, p);
  // A file inside this work tree's folder whose folder is new (no git toplevel of its own yet): it counts.
  assert.match(gate(helperEdit(REPO + '/src/new-folder/a.cs')).reason, STALE);
  // The scanner dropped an edit after the check (editPathsCut): not known, so it counts.
  assert.match(gate(helperEdit(SIDE_WT + '/src/App.cs', { editPathsCut: 4 })).reason, STALE);
  // A file whose folder is in no repository, or a relative path with no folder: it counts.
  assert.match(gate(scanOf({ lastEdit: 4.5, lastEditPath: DRIVE + '/elsewhere/a.cs', editPaths: [{ seq: 4.5, path: DRIVE + '/elsewhere/a.cs', dir: '' }] })).reason, STALE);
  assert.match(gate(scanOf({ lastEdit: 4.5, lastEditPath: 'src/a.cs', editPaths: [{ seq: 4.5, path: 'src/a.cs', dir: '' }] })).reason, STALE);
  // An edit elsewhere and one inside, after the check: the one inside counts.
  assert.match(gate(scanOf({ lastEdit: 4.6, lastEditPath: SIDE_WT + '/b.cs', editPaths: [{ seq: 4.5, path: REPO + '/src/App.cs', dir: '' }, { seq: 4.6, path: SIDE_WT + '/b.cs', dir: '' }] })).reason, STALE);
  // A scan with no kept edit paths is judged as before.
  assert.match(gate(scanOf({ lastEdit: 4.5, lastEditPath: SIDE_WT + '/b.cs', editPaths: undefined })).reason, STALE);
});

test('[codex r1-15] an edit and a passing check in another work tree after the gate: the outgoing tree is still allowed, as on main', () => {
  const late = { toplevel: SIDE_WT, treeBefore: '9'.repeat(40), treeAfter: '9'.repeat(40), cwd: SIDE_WT, seq: 8 };
  const g = gate(scanOf({
    passingReceipts: [{ ...receipt(), seq: 2 }, late], lastVerify: 8, lastVerifyResult: 8, lastBoundCheck: 8,
    lastEdit: 7, lastNonGitEdit: 7, lastEditPath: SIDE_WT + '/b.cs', editPaths: [{ seq: 1, path: REPO + '/src/App.cs', dir: '' }, { seq: 7, path: SIDE_WT + '/b.cs', dir: '' }],
  }));
  assert.equal(g.decision, 'allow', g.reason);
});
