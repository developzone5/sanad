// pr3-codex-bot-session.test.mjs — the Codex review of PR 111, F4 (2026-12-12). Since R5 a launch variable a settings file
// sets (ORCA_BOT_TOOLS_TOKEN in a project's `env` block) makes a human session a bot session, and the stop hook's quiet
// exit came before the review record: a FAIL after an earlier approval left that approval on record for the push guard.
// The quiet exit now keeps the review record first (review-store.cjs atStop) and still prints nothing. Every run uses temp
// folders: the state folder, the repository and the session log.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr3-codex-bot-')));
const stateDir = path.join(scratch, 'state');
fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(path.join(stateDir, 'review-notes-since'), '2026-01-01T00:00:00.000Z\n');
const emptyConfig = path.join(scratch, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
process.env.SANAD_STATE_DIR = stateDir;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const store = createRequire(import.meta.url)(path.join(hooks, 'lib', 'review-store.cjs'));

// The hook's environment: no Orca launch variable of this machine's own session, the temp state folder and git config.
const base = { ...process.env, SANAD_STATE_DIR: stateDir, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(base)) if (/^ORCA_/i.test(k)) delete base[k];

const repo = path.join(scratch, 'repo');
fs.mkdirSync(repo);
const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env: base }).trim();
git('init', '-q', '--initial-branch=staging');
fs.writeFileSync(path.join(repo, 'README.md'), 'Fixture.\n');
git('add', 'README.md'); git('commit', '-q', '-m', 'test: baseline');
git('update-ref', 'refs/remotes/origin/staging', 'HEAD');
git('switch', '-q', '-c', 'feat');
fs.mkdirSync(path.join(repo, 'src'));
fs.writeFileSync(path.join(repo, 'src', 'App.ts'), 'l1\nl2\nl3\n');
git('add', 'src/App.ts'); git('commit', '-q', '-m', 'feat: a');
const HEAD = git('rev-parse', 'HEAD');

let n = 0;
const at = () => new Date(Date.UTC(2026, 11, 12, 6, 0, 0) + (++n) * 1000).toISOString();
const msg = (role, content, rest = {}) => ({ type: role, message: { role, content }, timestamp: at(), ...rest });
const call = (id, name, input) => msg('assistant', [{ type: 'tool_use', id, name, input }]);
const result = (id, content, toolUseResult) => msg('user', [{ type: 'tool_result', tool_use_id: id, content, is_error: false }], toolUseResult ? { toolUseResult } : {});
const edit = () => [call('ed', 'Edit', { file_path: path.join(repo, 'src', 'App.ts'), old_string: 'l1', new_string: 'l1' }), result('ed', 'ok')];
const reviewerRun = (id, report) => [
  call(id + '-call', 'Agent', { description: 'Independent review', prompt: 'You are the independent reviewer (read-only). Review the diff.', run_in_background: true }),
  result(id + '-call', 'Async agent launched successfully.', { isAsync: true, status: 'async_launched', agentId: id }),
  { type: 'attachment', timestamp: at(), attachment: { type: 'queued_command', commandMode: 'task-notification',
    prompt: '<task-notification>\n<task-id>' + id + '</task-id>\n<tool-use-id>toolu_x</tool-use-id>\n<status>completed</status>\n<summary>Agent "Independent review" completed</summary>\n<result>' + report + '</result>\n</task-notification>' } },
];
const PASS = 'RECOMMEND: PASS\n\nNOTES: none';
const BLOCKER = 'RECOMMEND: FAIL\n\nNOTES:\nBlocker | src/App.ts:3 | a user of tenant 2 reads tenant 1 | the data is returned\nEND NOTES\n';
const transcript = path.join(scratch, 'transcript.jsonl');
function stop(entries, last, env = base) {
  fs.writeFileSync(transcript, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return spawnSync(process.execPath, [path.join(hooks, 'stop-gate.js')], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 30000, env,
    input: JSON.stringify({ hook_event_name: 'Stop', cwd: repo, session_id: 'sess-f4', transcript_path: transcript, last_assistant_message: last }) });
}
const recorded = () => store.load().some((x) => Array.isArray(x.commits) && x.commits.includes(HEAD));

test('[codex 111 F4] a session counted as a bot (launch variable from settings) still withdraws an earlier approval, and stays quiet', () => {
  fs.rmSync(path.join(stateDir, store.FILE), { force: true });
  const first = stop([...edit(), ...reviewerRun('rv-1', PASS)], 'REVIEW: PASS');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(recorded(), true, 'the approval is on record');
  // The same session, now with ORCA_BOT_TOOLS_TOKEN inherited from a project's settings: a later review fails.
  const bot = { ...base, ORCA_BOT_TOOLS_TOKEN: 'set-by-a-file' };
  const later = stop([...edit(), ...reviewerRun('rv-1', PASS), ...reviewerRun('rv-2', BLOCKER)], 'REVIEW: FAIL — a Blocker is open', bot);
  assert.equal(later.status, 0, later.stderr);
  assert.equal(later.stdout.trim(), '', 'a bot session stays quiet: no block, no message');
  assert.equal(recorded(), false, 'the FAIL withdrew the approval the push guard reads');
  // In a bot session an accepted PASS is recorded by the usual rule, and an open note alone withdraws it again.
  fs.rmSync(path.join(stateDir, store.FILE), { force: true });
  stop([...edit(), ...reviewerRun('rv-3', PASS)], 'REVIEW: PASS', bot);
  assert.equal(recorded(), true, 'the usual record rule holds in a bot session');
  const open = stop([...edit(), ...reviewerRun('rv-3', PASS), ...reviewerRun('rv-4', BLOCKER)], 'Still working on it.', bot);
  assert.equal(open.stdout.trim(), '');
  assert.equal(recorded(), false, 'an open Blocker withdraws the record');
});
