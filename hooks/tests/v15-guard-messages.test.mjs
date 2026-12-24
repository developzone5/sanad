// 2026-12-15 (owner, 1.5.0 item 35): "When the guard refuses, its message names the exact check that is missing, failed
// or still running, and the one command that produces it. Sanad runs that command by itself before it tries the push
// again, and never reads or works around the guard's code. What the guard accepts and refuses does not change at all:
// only the text of the refusal."
// For every push and PR refusal whose text changed, the same scripted state runs through the guard of origin/main and
// through this one: the decision must be the same, and the new text must name the check (" Check: <check> — <state>")
// and the one command (" Run: <command>"). The dry-run marker of item 28 (sanad.mjs push-check) must not change the
// answer either, and its list must carry the same command.
// The guard runs in a sandbox, as in pr1-draft-pr-evidence.test.mjs: scripted git answers and a scripted scan; no
// process, file or network is touched, and no folder of a real session is read or written.
// 2026-12-16 (Codex review PR 113, family 20): text only, the decisions are unchanged. " Run: <command>" and the run-it
// line are given only for a Sanad tool command with every word filled; a command with a <placeholder> is a form to fill
// in; another command (git push -u, gh pr create) is shown as " Command: "; the session's own check is named, with
// " Next: " and no command (its stored words lost their quotes and joins). The dry run's entry says the same (`run`).
import { blobNoFetch } from '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shell = require(path.join(hooks, 'lib', 'shell-command.cjs'));
const PLUGIN = path.resolve(hooks, '..').replace(/\\/g, '/');
const TOOLS = PLUGIN + '/skills/gate/scripts';
const word = (s) => (/^[A-Za-z0-9_\/.:=,@%+~-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'");
const tool = (name) => 'node ' + word(TOOLS + '/' + name);

// The guard of origin/main, read from git (never written to disk). Without that ref (a shallow CI checkout) the
// comparison is skipped and said so; the expected decision of each case is still asserted on this guard.
// 2026-12-16 (Codex check f10, PR 113, family 10): read with safe-env blobNoFetch, so a partial clone fetches nothing.
const OLD = blobNoFetch(path.resolve(hooks, '..'), 'origin/main:hooks/policy-guard.js');
const NEW = fs.readFileSync(path.join(hooks, 'policy-guard.js'), 'utf8');

const REPO = 'C:/repos/example';
const TP = 'C:/virtual/transcript.jsonl';
const STATE = 'C:/virtual/state';
const NOTES = 'C:/virtual/notes/task one';            // a space: the command must quote it as one shell word
const TREE = '1'.repeat(40);
const RUN_IT = "never read or work around this guard's code";
const receipt = (cwd, tree = TREE, toplevel = REPO, seq = 2) => ({ toplevel, treeBefore: tree, treeAfter: tree, cwd, seq });
const passing = (over = {}) => ({
  lastEdit: 1, lastEditPath: REPO + '/src/App.cs', lastNonGitEdit: 1, lastNonRemoteEdit: 1, remoteCheckouts: [], passedTrees: [TREE],
  lastVerify: 2, lastVerifyResult: 2, lastFailedVerify: -1, lastPendingVerify: -1, lastCancelledVerify: -1, lastCancelledVerifyCommand: '',
  completedCheck: { cwd: REPO, source: { toplevel: REPO, treeBefore: TREE, treeAfter: TREE } }, lastBoundCheck: 2, passingReceipts: [receipt(REPO)],
  lastReviewerRun: 3, lastReviewerResult: 4, lastReview: 5, lastReviewVerdict: 'PASS', lastReviewText: 'REVIEW: PASS', lastRangeDiff: -1,
  lastGate: 6, lastGateVerdict: 'PASS', lastProviderRun: -1, lastProviderResult: -1, lastFailedProvider: -1, lastPendingProvider: -1,
  openReviewNotes: [], reviewRefutable: [], ...over,
});
const slashed = (p) => String(p).replace(/\\/g, '/');
// The repository folder as the guard resolves it (on Linux and macOS 'C:/…' resolves under the current folder).
const REPO_ABS = slashed(path.resolve(REPO));
const POINTER = path.join(STATE, 'sanad-task', crypto.createHash('sha1').update(REPO_ABS.toLowerCase()).digest('hex').slice(0, 16) + '.json');

/** One run of a guard source in the sandbox. task: a Sanad task pointer for REPO (notes folder NOTES) exists. */
function guard(src, { command, scan = passing(), codePaths = ['src/App.cs'], branch = 'feature/check', transcript = true, transcriptText = '', upstream = 'a'.repeat(40), task = false, dry = false } = {}) {
  const input = { cwd: REPO, transcript_path: TP, hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command } };
  if (dry) input.sanad_push_check = true;
  const lower = (p) => slashed(p).toLowerCase();
  const fakeFs = {
    readFileSync(p) {
      if (p === 0) return JSON.stringify(input);
      if (p === TP && transcriptText) return transcriptText;
      if (task && p === POINTER) return JSON.stringify({ top: REPO_ABS.toLowerCase(), notes: NOTES });
      throw Error('Unexpected read: ' + p);
    },
    existsSync: (p) => (transcript && p === TP) || (task && lower(p) === lower(path.join(path.resolve(REPO), '.git'))),
    realpathSync: Object.assign((p) => p, { native: (p) => p }),
    statSync(p) { if (task && p === NOTES) return { isDirectory: () => true }; throw Error('Unexpected stat'); },
    readdirSync(p) { if (task && p === NOTES) return ['task.json', 'review-codex.md', 'review-claude.md']; throw Error('Unexpected readdir'); },
  };
  const answer = (args) => {
    if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return REPO + '/.git';
    if (args[0] === 'rev-parse' && args.includes('--show-toplevel')) return REPO;
    if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref' && args[2] === 'HEAD') return branch;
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
  const scanLib = {
    scanTranscript: () => { if (scan === 'throw') throw Error('unreadable'); return scan; },
    openNotesMessage: (open) => 'Open reviewer notes:\n' + open.map((n) => '  N' + n.n + ' — ' + (n.text || 'a note')).join('\n'),
  };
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
    }, { timeout: 5000 });
  } catch (e) { if (e !== halt) throw e; }
  const o = stdout ? JSON.parse(stdout) : {};
  const h = o.hookSpecificOutput || {};
  return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '', dry: o.sanad_push_check || null };
}

const PUSH = 'git push origin feature/check';
const DRAFT = 'gh pr create --draft --base staging --title t --body b';
const RUN_CHECK = tool('evidence.mjs') + ' --spec <gate-check.json>';
const ROUND = tool('sanad.mjs') + ' round --repo ' + word(REPO_ABS) + ' --notes ' + word(NOTES);
const GATE = (task) => tool('notes.mjs') + ' verdict --gate --notes ' + (task ? word(NOTES) : '<notes dir>');
const REVIEW = (task) => tool('notes.mjs') + ' verdict --review --notes ' + (task ? word(NOTES) : '<notes dir>');
const REVIEWER = (task) => (task ? ROUND : tool('review-brief.mjs') + ' --pin --notes <notes dir>');
const CHECK = (task) => (task ? ROUND : RUN_CHECK);
const RANGE = 'git range-diff <old-base>..<old-head> <new-base>..<new-head>, by itself so its output can be read';
const PR_FORM = 'gh pr create --draft --base <integration branch> --title "<title>" --body "<body>"';
const switchLog = [
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c', content: 'CHECK_COMPLETED ' + TREE }] } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 's', name: 'Bash', input: { command: 'git switch main' } }] } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'GATE: PASS' }] } },
].map((e) => JSON.stringify(e)).join('\n');
const reused = { lastReviewText: 'REVIEW: PASS — reused', lastReviewerRun: 0.5, lastReviewerResult: 0.6 };
// How a refusal shows its command (family 20): 'run' (a Sanad tool, every word filled), 'form' (a <placeholder> left),
// 'shown' (another command), 'named' (the session's own check: no command).
const shownAs = (command) => (command === null ? 'named' : /<[^<>\s][^<>]*>/.test(command) ? 'form'
  : command.startsWith('node ') && command.slice(5).replace(/^'/, '').startsWith(TOOLS + '/') ? 'run' : 'shown');

// Each refusal reason whose text changed: the state, the expected decision (the same on origin/main), the words of the
// check and the one command. `cmd(task)`: the command without and with a Sanad task of this repository.
const CASES = [
  { id: 'no session log', run: { transcript: false }, check: /Check: a passing evidence\.mjs check of the outgoing tree, in this session's log — missing/, cmd: CHECK },
  { id: 'session log unreadable', run: { scan: 'throw' }, check: /Check: this session's log `C:\/virtual\/transcript\.jsonl` — could not be read/, cmd: CHECK },
  { id: 'session log unscanned', run: { scan: null }, check: /Check: this session's log `C:\/virtual\/transcript\.jsonl` — could not be scanned/, cmd: CHECK },
  { id: 'open reviewer note', run: { scan: passing({ openReviewNotes: [{ n: 2, text: 'null input crashes' }] }) }, check: /Check: an outcome for reviewer note N2 — open/,
    cmd: (task) => (task ? tool('note-check.mjs') + ' --brief --notes ' + word(NOTES) + ' --reports ' + word(NOTES + '/review-claude.md,' + NOTES + '/review-codex.md') + ' --repo ' + word(REPO_ABS) : tool('notes.mjs') + ' list --open --repo ' + word(REPO_ABS)) },
  { id: 'refuted note without its answer line', run: { scan: passing({ openReviewNotes: [{ n: 3 }], reviewRefutable: [{ n: 3 }] }) }, check: /Check: an outcome for reviewer note N3 — open/,
    cmd: () => tool('notes.mjs') + ' answer --refuted N3 --repo ' + word(REPO_ABS) },
  { id: 'verdicts after a check of another tree', run: { scan: passing({ passingReceipts: [receipt(REPO), receipt(REPO, '9'.repeat(40), REPO, 4.5)] }) }, check: /Check: the evidence check, the reviewer run and the gate of the outgoing tree 1111111111 — given after a check of another tree/, cmd: CHECK },
  { id: 'verdicts after a branch switch', run: { transcriptText: switchLog, scan: passing({ passingReceipts: [receipt(REPO)] }) }, check: /— given after a branch switch/, cmd: CHECK },
  { id: 'no evidence receipt of this tree', run: { scan: passing({ passingReceipts: [] }) }, check: /Check: a passing evidence\.mjs check of tree 1111111111 in this repository — missing/, cmd: CHECK },
  // A receipt with no place in the log (no seq) anchors nothing, so an edit after it is not forgiven.
  { id: 'evidence older than the last change', run: { scan: passing({ lastEdit: 2.5, passingReceipts: [{ ...receipt(REPO), seq: undefined }] }) }, check: /— older than the last change \(last edit: App\.cs\)/, cmd: CHECK },
  { id: 'no check in a changed folder', run: { codePaths: ['Api/Program.cs', 'web/src/App.tsx'], scan: passing({ passingReceipts: [receipt(REPO + '/Api')] }) }, check: /that ran in web\/ or at the repository root — missing/, cmd: CHECK },
  // The session's own check: named only (cmd null), never handed back as a command.
  { id: 'a failed check (its command known)', run: { scan: passing({ lastFailedVerify: 2.1, lastFailedVerifyStop: 2.1, lastFailedVerifyStopCommand: 'npm test -- --run' }) }, check: /Check: the check `npm test -- --run` — failed/, cmd: () => null },
  { id: 'a failed check (its command not on record)', run: { scan: passing({ lastFailedVerify: 2.1 }) }, check: /Check: a check in the session log \(its command is not on record\) — failed/, cmd: CHECK },
  { id: 'a stopped check', run: { scan: passing({ lastCancelledVerify: 2.1, lastCancelledVerifyCommand: 'dotnet test' }) }, check: /Check: the check `dotnet test` — stopped before it finished/, cmd: () => null },
  { id: 'a check still running', run: { scan: passing({ lastPendingVerify: 2.1, lastPendingVerifyStop: 2.1, lastPendingVerifyStopCommand: 'npm run build' }) }, check: /Check: the check `npm run build` — still running/, cmd: () => null },
  { id: 'no build or test run after the last change', run: { scan: passing({ lastVerify: 0.5 }) }, check: /Check: a build or test run after the last change \(last edit: App\.cs\) — missing/, cmd: CHECK },
  { id: 'gate line missing', run: { scan: passing({ lastGate: -1, lastGateVerdict: '' }) }, check: /Check: the gate line `GATE: PASS` — missing/, cmd: GATE },
  { id: 'gate line failed', run: { scan: passing({ lastGateVerdict: 'FAIL' }) }, check: /Check: the gate line `GATE: PASS` — failed \(the last gate line says FAIL\)/, cmd: GATE },
  { id: 'gate line older than the check', run: { scan: passing({ lastGate: 1.5, lastReview: 1.4, lastReviewerResult: 1.3, lastReviewerRun: 1.2 }) }, check: /— older than the last change or the last check/, cmd: GATE },
  { id: 'review line missing', run: { scan: passing({ lastReview: -1, lastReviewVerdict: '', lastReviewText: '' }) }, check: /Check: the review line `REVIEW: PASS` — missing/, cmd: REVIEW },
  { id: 'review line failed', run: { scan: passing({ lastReviewVerdict: 'FAIL' }) }, check: /— failed \(the last review line says FAIL\)/, cmd: REVIEW },
  { id: 'review line after the gate', run: { scan: passing({ lastReview: 7 }) }, check: /— written after the last `GATE: PASS`/, cmd: GATE },
  { id: 'reused review not on record', run: { scan: passing({ ...reused, lastRangeDiffProof: 3, lastRangeDiffChanged: -1, lastRangeDiffNew: ['ddddddd'] }) }, check: /— missing \(no review record holds the old commits\)/, cmd: REVIEWER },
  { id: 'range-diff shows a changed commit', run: { scan: passing({ ...reused, lastRangeDiff: 3, lastRangeDiffChanged: 3 }) }, check: /— missing \(the range-diff shows a changed or new commit\)/, cmd: REVIEWER },
  { id: 'range-diff proves no equal series', run: { scan: passing({ ...reused, lastRangeDiff: 3, lastRangeDiffChanged: -1 }) }, check: /Check: a `git range-diff` of the reviewed commits against the commits being pushed — its output proves no equal series/, cmd: () => RANGE },
  { id: 'range-diff missing', run: { scan: passing({ ...reused }) }, check: /Check: a `git range-diff` of the reviewed commits against the commits being pushed — missing/, cmd: () => RANGE },
  { id: 'reviewer run missing', run: { scan: passing({ lastReviewerRun: -1, lastReviewerResult: -1 }) }, check: /Check: a completed independent reviewer run after the last change — missing/, cmd: REVIEWER },
  { id: 'reviewer run older than the last change', run: { scan: passing({ lastReviewerRun: 0.5, lastReviewerResult: 0.6 }) }, check: /— older than the last change \(last edit: App\.cs\)/, cmd: REVIEWER },
  { id: 'reviewer still running', run: { scan: passing({ lastReviewerResult: -1, lastRunningReviewer: 3 }) }, check: /— still running \(its report has not come back\)/, cmd: REVIEW },
  { id: 'reviewer report after the review line', run: { scan: passing({ lastReviewerResult: 5.5 }) }, check: /— its report came after the last `REVIEW:` line/, cmd: REVIEW },
  { id: 'PR without --base', run: { command: 'gh pr create --draft --title t --body b' }, check: /Check: the `--base` of this `gh pr create` — missing/, cmd: () => PR_FORM },
  { id: 'PR upstream is not HEAD', run: { command: DRAFT, upstream: 'e'.repeat(40) }, check: /Check: the remote branch of feature\/check at the checked-out HEAD aaaaaaaaaa — behind or apart \(the upstream is eeeeeeeeee\)/, cmd: () => 'git push -u origin feature/check' },
  { id: 'PR upstream missing', run: { command: DRAFT, upstream: '' }, check: /— missing \(the branch has no upstream\)/, cmd: () => 'git push -u origin feature/check' },
  { id: 'PR base not an integration branch', run: { command: 'gh pr create --draft --base feature/x --title t --body b' }, check: /Check: the `--base` of this `gh pr create` — not an integration branch/, cmd: () => PR_FORM },
];

for (const c of CASES) {
  for (const task of [false, true]) {
    test(`[item 35] ${c.id}${task ? ' (with a Sanad task)' : ''}: same answer as origin/main; the text names the check and its one command`, (t) => {
      const opts = { command: PUSH, ...c.run, task };
      const now = guard(NEW, opts);
      assert.equal(now.decision, 'deny', now.reason);
      if (OLD === null) t.diagnostic('origin/main is not in this checkout: the comparison with the old guard was skipped');
      else {
        const old = guard(OLD, opts);
        assert.equal(now.decision, old.decision, 'the answer is the same as origin/main');
        // Only the text grows: the old refusal's opening words are still there.
        const head = old.reason.split(/\. Run: |\n|\(/)[0].trim();
        assert.ok(now.reason.includes(head), 'the old words "' + head + '" stay in: ' + now.reason);
      }
      assert.ok(now.reason.startsWith('Blocked by policy-guard: '), now.reason);
      assert.match(now.reason, c.check);
      const command = c.cmd(task);
      const kind = shownAs(command);
      if (kind === 'run') {
        assert.ok(now.reason.includes('. Run: ' + command), 'Run: ' + command + '\nin: ' + now.reason);
        assert.ok(now.reason.includes(RUN_IT), 'it says to run the command and never work around the guard: ' + now.reason);
      } else {
        assert.ok(!now.reason.includes('. Run: ') && !now.reason.includes(RUN_IT), 'no command to run as it stands: ' + now.reason);
        if (kind === 'form') assert.ok(now.reason.includes(' Command form (fill in each <…> first; this guard cannot fill it): ' + command), now.reason);
        else if (kind === 'shown') assert.ok(now.reason.includes(' Command: ' + command), now.reason);
        else assert.match(now.reason, / Next: .*run that check again yourself|read the running job's output first/);
      }
      // The push check's dry run: the same answer, and the same command in its list, marked runnable or not.
      const dry = guard(NEW, { ...opts, dry: true });
      assert.equal(dry.decision, now.decision);
      assert.equal(dry.reason, now.reason, 'the dry-run marker changes no text');
      assert.ok(dry.dry && dry.dry.checks.some((k) => k.command === (command ?? '') && k.run === (kind === 'run')), JSON.stringify(dry.dry));
      assert.equal(guard(NEW, opts).dry, null, 'without the marker the answer carries no list');
    });
  }
}

test('[item 35] an accepted push stays accepted, with or without the dry-run marker', (t) => {
  for (const command of [PUSH, DRAFT]) {
    const now = guard(NEW, { command });
    assert.equal(now.decision, 'allow', now.reason);
    if (OLD !== null) assert.equal(guard(OLD, { command }).decision, 'allow');
    const dry = guard(NEW, { command, dry: true });
    assert.equal(dry.decision, 'allow');
  }
  if (OLD === null) t.diagnostic('origin/main is not in this checkout: the comparison with the old guard was skipped');
});

test('[item 35] refusals of the push form and its target keep their text exactly (no check, no command to run)', (t) => {
  if (OLD === null) { t.skip('origin/main is not in this checkout'); return; }
  for (const command of ['git push origin HEAD:main', 'git push --force origin feature/check', 'gh pr create --draft --base main --title t --body b']) {
    const old = guard(OLD, { command }), now = guard(NEW, { command });
    assert.equal(now.decision, old.decision, command);
    // 2026-12-24 (owner, 1.6.8 item 4): a PR base of main is refused by two rules, and the second one is said too now.
    if (command.startsWith('gh pr')) assert.match(now.reason.slice(old.reason.length), /^\n\nAlso refused \(1\), all of it now:\n- Missing: an integration base for the PR/, command);
    assert.equal(command.startsWith('gh pr') ? now.reason.slice(0, old.reason.length) : now.reason, old.reason, command);
  }
});

test('[item 35] several missing checks: the first is shown as before, and the dry run lists every one with its command', () => {
  const scan = passing({ lastVerify: 0.5, lastGate: -1, lastGateVerdict: '', lastReviewerRun: -1, lastReviewerResult: -1 });
  const now = guard(NEW, { command: PUSH, scan });
  assert.equal(now.decision, 'deny');
  if (OLD !== null) assert.equal(guard(OLD, { command: PUSH, scan }).decision, 'deny');
  const dry = guard(NEW, { command: PUSH, scan, dry: true });
  assert.ok(dry.dry, 'the dry run carries the list of checks');
  // The review line is there but no gate line follows it: that needs the gate command too.
  assert.deepEqual(dry.dry.checks.map((k) => k.kind), ['verify', 'gate', 'gate', 'reviewer']);
  assert.match(dry.dry.checks[2].state, /written, but no `GATE: PASS` follows it/);
  for (const k of dry.dry.checks) assert.ok(k.command && k.check && k.state, JSON.stringify(k));
  assert.deepEqual([...new Set(dry.dry.checks.map((k) => k.command))], [RUN_CHECK, GATE(false), REVIEWER(false)]);
});
