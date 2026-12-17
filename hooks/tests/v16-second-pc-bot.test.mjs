// 2026-12-15 (owner, 1.6.0 item 7): "Today the second-PC guard refused the owner's permission because the bot relayed his
// words, and the worker then ran on the second PC anyway. Both are wrong. Fix both: the owner's standing setting 'the bot
// may use the second PC' is the one accepted way for a bot session, recorded by the guard as such; words that a bot, a
// prompt file or a tool passes on stay refused, as today; and when the guard refuses, the worker does not use the second
// PC by any other route. Do not weaken the guard for any other case. Tests for each of the three."
// These tests pin the three: (1) a bot session with the owner's standing setting is accepted by `remote --words`
// (second-pc.mjs recordAsk) and the record says 'bot-setting'; (2) a bot session without it is refused, even when the
// relayed words sit in its own session log as a typed message, and nothing is recorded; (3) the new hook
// second-pc-guard.js refuses a shell route to the second PC in that refused bot session, and allows it for a normal
// session and for a bot session the setting allows. Everything runs in temp folders: the state folder, the Claude settings
// folder and the session log are the test's own; no ssh runs (the hook only decides).
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { askSecondPc, OWNER_WORDS } from '../../skills/gate/tests/second-pc-fixture.mjs';
// A static import (second-pc.mjs reads the environment only when called), so the red-proof tool sees which tests use it.
import * as pc from '../../scripts/remote/second-pc.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const req = createRequire(import.meta.url);
const switchHook = req(path.join(ROOT, 'hooks', 'sanad-switch.js'));
const guardFile = path.join(ROOT, 'hooks', 'second-pc-guard.js');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v16-second-pc-bot-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const claude = path.join(root, 'claude'), none = path.join(root, 'none.gitconfig');
fs.mkdirSync(claude, { recursive: true });
fs.writeFileSync(none, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n');

// The environment Sanad's scripts get: no launch variable of a bot unless a case adds one, the test's own folders.
const clean = { ...process.env, CLAUDE_CONFIG_DIR: claude, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: none };
for (const k of Object.keys(clean)) if (/^(ORCA_BOT_TOOLS_TOKEN|ORCA_AGENT_SESSION_ID|ORCA_TERMINAL_HANDLE|ORCA_USER_DATA_PATH|SANAD_STATE_DIR|SANAD_PROJECTS_DIR)$/i.test(k)) delete clean[k];
const BOT = { ORCA_BOT_TOOLS_TOKEN: 'bot-run-key' };

let n = 0;
/** A work folder with the second PC saved, its clone named there, a task the owner did not ask it for, and its own state
 *  folder. `said`: the owner's whole typed message, given to the real switch hook first. */
function work({ said } = {}) {
  const dir = path.join(root, 'case-' + (++n));
  const repo = path.join(dir, 'repo'), state = path.join(dir, 'state'), notes = path.join(dir, 'notes');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const env = { ...clean, SANAD_STATE_DIR: state, SANAD_PROJECTS_DIR: path.join(dir, 'projects') };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  // 2026-12-17 (114-1): git by a plain name passes in a refused bot session only to a saved remote, as `origin` is here.
  git('remote', 'add', 'origin', 'https://example.invalid/r.git');
  git('config', 'sanad.remoteHost', 'pc2');
  git('config', 'sanad.remoteRepo', 'C:/r/App');
  // The task pointer is read from this process's own state folder (notes-dir.mjs), so it is this case's.
  process.env.SANAD_STATE_DIR = state;
  askSecondPc(repo, { state, notes, asked: false });
  const task = JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8'));
  if (said) switchHook.answer({ hook_event_name: 'UserPromptSubmit', prompt: said, session_id: 'owner-session', cwd: repo }, env);
  return { dir, repo, state, notes, env, startedAt: task.startedAt };
}
/** The bot session's own log: the bot's prompt, which relays the owner's words, as a typed message of this task. */
function botLog(w, text) {
  const file = path.join(w.dir, 'bot-session.jsonl');
  const at = new Date(Date.parse(w.startedAt) + 1000).toISOString();
  fs.writeFileSync(file, JSON.stringify({ type: 'user', message: { role: 'user', content: text }, timestamp: at, origin: { kind: 'human' } }) + '\n');
  return file;
}
/** The hook as Claude Code runs it: the event on stdin, its decision on stdout. */
function guard(w, env, command, tool_name = 'Bash') {
  const r = spawnSync(process.execPath, [guardFile], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name, tool_input: { command }, cwd: w.repo }),
    encoding: 'utf8', windowsHide: true, env, timeout: 60000,
  });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  const h = out.hookSpecificOutput || {};
  return { decision: h.permissionDecision || 'allow', reason: h.permissionDecisionReason || '' };
}
const recordOf = (w) => { try { return JSON.parse(fs.readFileSync(path.join(w.notes, 'second-pc.json'), 'utf8')); } catch { return null; } };

test('1. a bot session with the owner\'s standing setting: the ask is accepted, and recorded as the setting, not as words', async () => {
  const w = work({ said: 'The bot may use the second PC.' });
  const env = { ...w.env, ...BOT };
  process.env.SANAD_STATE_DIR = w.state;
  const r = await pc.recordAsk(w.repo, { notes: w.notes, words: OWNER_WORDS, env });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.line, 'MODE: two PCs — pc2, allowed by the owner\'s standing setting for bot sessions');
  const rec = recordOf(w);
  assert.ok(rec, 'the ask is recorded');
  assert.deepEqual([rec.by, rec.words, rec.startedAt], ['bot-setting', '', w.startedAt]);
  // The same answer with no words at all: the bot's words are never read.
  const quiet = await pc.recordAsk(w.repo, { notes: w.notes, words: '', env });
  assert.equal(quiet.ok, true, JSON.stringify(quiet));
  // Every reader agrees.
  const on = pc.secondPc(w.repo, { env });
  assert.deepEqual([on.on, on.by], [true, 'bot-setting']);
  // The guard lets this bot session reach the second PC.
  assert.equal(guard(w, env, 'ssh pc2 "cd C:/r/App && npm test"').decision, 'allow');
});

test('2. a bot session without the setting: relayed words stay refused, even as a typed line of its own log; nothing is recorded', async () => {
  const w = work();
  const env = { ...w.env, ...BOT };
  process.env.SANAD_STATE_DIR = w.state;
  const transcript = botLog(w, `Review PR 12. ${OWNER_WORDS}`);
  const r = await pc.recordAsk(w.repo, { notes: w.notes, words: OWNER_WORDS, env, transcript });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.code, 2);
  assert.match(r.line, /^REMOTE: not saved — this is a bot session, and words that a bot, a prompt file or a tool passes on never count/);
  assert.match(r.line, /that setting is off here/);
  assert.match(r.line, /no other route reaches the second PC/);
  assert.equal(recordOf(w), null);
  assert.equal(pc.secondPc(w.repo, { env }).on, false);
  // "The bot may not use the second PC" turns an earlier yes off the same way.
  const off = work({ said: 'The bot may use the second PC.' });
  switchHook.answer({ hook_event_name: 'UserPromptSubmit', prompt: 'The bot may not use the second PC', session_id: 'owner-session', cwd: off.repo }, off.env);
  process.env.SANAD_STATE_DIR = off.state;
  const r2 = await pc.recordAsk(off.repo, { notes: off.notes, words: OWNER_WORDS, env: { ...off.env, ...BOT } });
  assert.equal(r2.ok, false);
  assert.equal(recordOf(off), null);
  // The control: a normal session is untouched — its own typed words still go through the old checks (here: no log).
  process.env.SANAD_STATE_DIR = w.state;
  const normal = await pc.recordAsk(w.repo, { notes: w.notes, words: OWNER_WORDS, env: w.env });
  assert.equal(normal.ok, false);
  assert.doesNotMatch(normal.line, /bot session/);
});

test('3. when the guard refuses, the bot session reaches the second PC by no other route; every other session is untouched', () => {
  const w = work();
  const bot = { ...w.env, ...BOT };
  for (const command of [
    'ssh pc2 "cd C:/r/App && npm test"',
    'scp ./build.zip pc2:C:/r/App/',
    'rsync -a ./ pc2:/r/App/',
    'ssh -o BatchMode=yes user@pc2 docker compose up -d',
    'bash scripts/remote/remote-sync.sh',
    `node ${path.join(ROOT, 'scripts', 'remote', 'remote-services.mjs')} list .`,
  ]) {
    const g = guard(w, bot, command);
    assert.equal(g.decision, 'deny', command);
    assert.match(g.reason, /^SECOND-PC: refused — this bot session may not use the second PC \(pc2\)/, command);
  }
  assert.equal(guard(w, bot, 'Invoke-Command -ComputerName pc2 -ScriptBlock { npm test }', 'PowerShell').decision, 'deny');
  // 2026-12-17 (owner, round 4): every remote tool is refused in a refused bot session, whatever host it names, so ssh to
  // another host is refused too (v16-second-pc-bot-routes.test.mjs holds the rest of that rule).
  assert.equal(guard(w, bot, 'ssh git@github.com').decision, 'deny');
  // No remote tool: allowed in the same bot session.
  for (const command of ['npm test', 'git push -u origin topic', 'echo pc2', `node ${path.join(ROOT, 'scripts', 'remote', 'second-pc.mjs')} host .`]) {
    assert.equal(guard(w, bot, command).decision, 'allow', command);
  }
  // A normal session (no bot launch variable) is never refused by this hook: the owner's rule for it is unchanged.
  assert.equal(guard(w, w.env, 'ssh pc2 "cd C:/r/App && npm test"').decision, 'allow');
  assert.equal(guard(w, w.env, 'bash scripts/remote/remote-sync.sh').decision, 'allow');
  // The hook is on for every Bash and PowerShell call, and stays on when Sanad is switched off.
  const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8'));
  for (const tool of ['Bash', 'PowerShell']) {
    const groups = hooks.hooks.PreToolUse.filter((g) => g.matcher && new RegExp(`^(?:${g.matcher})$`).test(tool));
    assert.ok(groups.some((g) => g.hooks.some((h) => (h.args || []).some((a) => /second-pc-guard\.js$/.test(a)))), tool);
  }
  const off = work();
  switchHook.answer({ hook_event_name: 'UserPromptSubmit', prompt: 'do not use Sanad in this project', session_id: 'owner-session', cwd: off.repo }, off.env);
  assert.equal(guard(off, { ...off.env, ...BOT }, 'ssh pc2 npm test').decision, 'deny');
});
