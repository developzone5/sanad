import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 2026-12-24 (owner, 1.6.8 item 4): opening one pull request was refused more than seven times in a row, each time for one
// other missing thing. The refusal itself now says all of it: every open note, every open failed check and every missing
// receipt, each with its command. What the guard asks for and when it refuses is as before: these tests settle exactly what
// one refusal names, and the next try is accepted. Real git and the real guard process; nothing is pushed.
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_JS = path.resolve(hooks, '..', 'skills/gate/scripts/evidence.mjs').replace(/\\/g, '/');
const EVIDENCE = 'node ' + (/\s/.test(EVIDENCE_JS) ? '"' + EVIDENCE_JS + '"' : EVIDENCE_JS);
let n = 0;
const at = () => new Date(Date.UTC(2026, 11, 24, 6, 0, 0) + (++n) * 1000).toISOString();
const msg = (role, content, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(), ...rest });
const say = (text) => msg('assistant', [{ type: 'text', text }]);
const run = (command, content, isError = false) => {
  const id = 'c' + n;
  return [msg('assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command } }]), msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }])];
};
const fails = (command) => run(command, 'Exit code 1\n# tests 4\n# pass 3\n# fail 1', true);
const passes = (command) => run(command, '# tests 4\n# pass 4\n# fail 0');
const human = (text) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: at(), origin: { kind: 'human' }, userType: 'external', promptId: 'p' + n });
const reviewer = (rows) => {
  const id = 'reviewer' + n;
  const report = [rows.length ? 'RECOMMEND: FIX' : 'RECOMMEND: PASS', '', 'NOTES:', ...(rows.length ? rows : ['none']), 'END NOTES', '', 'NOT VERIFIED: none'].join('\n');
  return [
    msg('assistant', [{ type: 'tool_use', id: id + '-call', name: 'Agent', input: { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.' } }]),
    msg('user', [{ type: 'tool_result', tool_use_id: id + '-call', content: 'Async agent launched successfully.', is_error: false }], { toolUseResult: { isAsync: true, status: 'async_launched', agentId: id } }),
    { type: 'attachment', timestamp: at(), attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: '<task-notification>\n<task-id>' + id + '</task-id>\n<status>completed</status>\n<summary>Agent "Independent review" completed</summary>\n<result>' + report + '</result>\n</task-notification>' } },
  ];
};

function fixture(t) {
  const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'guard-all-')));
  t.after(() => { try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* temp */ } });
  const repo = path.join(scratch, 'repo'), state = path.join(scratch, 'state');
  fs.mkdirSync(repo); fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).trim();
  git('init', '-q', '--initial-branch=staging'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('config', 'core.autocrlf', 'false');
  const commit = (...files) => {
    for (const f of files) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), 'export const x = ' + (++n) + ';\n'); git('add', '--', f); }
    git('commit', '-q', '-m', 'test: change');
    return git('rev-parse', 'HEAD^{tree}');
  };
  commit('README.md');
  git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
  git('switch', '-q', '-c', 'fix/probe');
  const tree = commit('api/App.ts', 'web/page.ts', 'jobs/run.ts');
  const receipt = (folder = '') => {
    const cwd = path.join(repo, folder);
    const rec = { runId: crypto.randomUUID(), cwd, executable: 'node', args: ['--test', 'spec' + n + '.json'], status: 'passed', nativeExitCode: 0, source: { toplevel: repo, treeBefore: tree, treeAfter: tree } };
    return run(EVIDENCE + ' --spec fixture' + n + '.json', 'CHECK_COMPLETED ' + JSON.stringify(rec));
  };
  const transcript = path.join(scratch, 'transcript.jsonl');
  const ask = (command, entries) => {
    fs.writeFileSync(transcript, entries.map((e) => JSON.stringify(e)).join('\n'));
    const out = execFileSync(process.execPath, [path.join(hooks, 'policy-guard.js')], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 40000, env: { ...process.env, SANAD_STATE_DIR: state },
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: repo, transcript_path: transcript, tool_input: { command } }) });
    const h = out ? JSON.parse(out).hookSpecificOutput : {};
    return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' };
  };
  return { repo, git, receipt, ask };
}
const PUSH = 'git push origin HEAD:refs/heads/fix/probe';
const DRAFT = 'gh pr create --draft --base staging --title t --body b';
const count = (text, part) => text.split(part).length - 1;

test('[1.6.8 item 4] one refusal names every open note, every failed check, every unchecked folder and every missing line, each with its command; settling them is enough', (t) => {
  const f = fixture(t);
  const notes = reviewer(['Gap | api/App.ts:1 | the empty name | is accepted', 'Gap | web/page.ts:1 | the closed page | still saves']);
  const log = [...f.receipt('api'), ...fails('npm run lint'), ...fails('npm test -- --run'), ...notes];
  const first = f.ask(PUSH, log);
  assert.equal(first.decision, 'deny');
  assert.ok(first.reason.startsWith('Blocked by policy-guard: a reviewer note has no outcome yet'), first.reason);
  for (const what of [/^NOTE 1 \(Gap\): api\/App\.ts:1/m, /^NOTE 2 \(Gap\): web\/page\.ts:1/m, /`npm test -- --run`; `npm run lint` — failed\. Next: fix the cause, then run that check again yourself/,
    /that ran in jobs\/ or at the repository root — missing/, /that ran in web\/ or at the repository root — missing/, /the gate line `GATE: PASS` — missing\. .*notes\.mjs'? verdict --gate/,
    /the review line `REVIEW: PASS` — missing\. .*notes\.mjs'? verdict --review/]) assert.match(first.reason, what);
  assert.doesNotMatch(first.reason, /that ran in api\//, 'api has its check');
  assert.doesNotMatch(first.reason, /a completed independent reviewer run after the last change — /, 'the reviewer ran');
  // Said once each, though the command is read by two readers; and the word to push again stands once, at the end.
  assert.equal(count(first.reason, 'the gate line `GATE: PASS` — missing'), 1);
  assert.equal(count(first.reason, 'that ran in web/ or at the repository root — missing'), 1);
  assert.equal(count(first.reason, "never read or work around this guard's code"), 1);
  assert.match(first.reason.split('\n').pop(), /`GATE: PASS` last/);
  // Exactly what it named, and nothing else: accepted at the next try.
  const settled = [...log, human('leave both notes for later'), say('NOTE 1: user — "leave both notes for later"\nNOTE 2: user — "leave both notes for later"'),
    ...passes('npm run lint'), ...passes('npm test -- --run'), ...f.receipt('web'), ...f.receipt('jobs'), ...reviewer([]), say('REVIEW: PASS'), say('GATE: PASS')];
  const next = f.ask(PUSH, settled);
  assert.equal(next.decision, 'allow', next.reason);
});

test('[1.6.8 item 4] a pull request with no remote branch and no --base says what else is missing in the same refusal', (t) => {
  const f = fixture(t);
  const log = [...f.receipt(), ...fails('npm test')];
  const noBase = f.ask('gh pr create --draft --title t --body b', log);
  assert.equal(noBase.decision, 'deny');
  assert.match(noBase.reason, /^Blocked by policy-guard: Missing: an explicit `--base`/);
  for (const what of [/the remote branch of fix\/probe at the checked-out HEAD .* — missing .*git push -u origin fix\/probe/, /the check `npm test` — failed/, /the gate line `GATE: PASS` — missing/, /a completed independent reviewer run after the last change — missing/]) assert.match(noBase.reason, what);
  assert.doesNotMatch(noBase.reason, /not an integration branch/, 'the base is named once');
  const draft = f.ask(DRAFT, log);
  assert.equal(draft.decision, 'deny');
  assert.match(draft.reason, /^Blocked by policy-guard: Missing: the verified branch on the remote/);
  for (const what of [/the check `npm test` — failed/, /the review line `REVIEW: PASS` — missing/]) assert.match(draft.reason, what);
});

test('[1.6.8 item 4] one missing thing reads as before: one line, with its own word to run it', (t) => {
  const f = fixture(t);
  const ready = [...f.receipt(), ...reviewer([]), say('REVIEW: PASS'), say('GATE: PASS')];
  assert.equal(f.ask(PUSH, ready).decision, 'allow', 'control');
  const failed = f.ask(PUSH, [...fails('npm test'), ...ready]);
  assert.equal(failed.decision, 'deny');
  assert.match(failed.reason, /Check: the check `npm test` — failed\. Next: fix the cause, then run that check again yourself on the final code/);
  assert.doesNotMatch(failed.reason, /\n|Also refused/);
  // Two failed checks are one missing thing with both names; the one that passed since is not named.
  const both = f.ask(PUSH, [...fails('npm run lint'), ...fails('npm run build'), ...fails('npm test'), ...passes('npm run build'), ...ready]);
  assert.match(both.reason, /each of the 2 checks `npm test`; `npm run lint` — failed/);
  assert.doesNotMatch(both.reason, /\n|npm run build/);
});
