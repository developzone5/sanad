// 2026-12-13 (owner, PR 109): "a reviewer-bot session has no owner who types, so today's rule would stop the bot from ever
// using the second PC." The design, changed by the owner the same day: "Do not store the bot setting in git config. Store
// it the way the off switch is stored: the owner types 'the bot may use the second PC' (or 'the bot may not use the second
// PC') as his whole message, the same hook that records 'do not use Sanad' writes the record in the same protected state
// folder, and no tool, file or session can write it. A bot session reads that record. Everything else about the second-PC
// rule stays as it is."
// These tests pin: a bot session with the owner's words uses the second PC; a bot session without them (none, or "may
// not") does not; a normal session still needs the owner's words for each task; only the owner's whole typed message
// writes the record, and no tool, file or settings block does; a repository with no clone there runs here (Codex r3 F1);
// an ordinary Orca terminal reads nothing for this rule (Codex r3 F4). Everything runs in temp folders: Sanad's state
// folder and the Claude settings folder are the test's own; no ssh runs.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { askSecondPc } from './second-pc-fixture.mjs';
// A static import (second-pc.mjs reads the environment only when called), so the red-proof tool sees which tests use it.
import * as pc from '../../../scripts/remote/second-pc.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..', '..');
const req = createRequire(import.meta.url);
const switchHook = req(path.join(ROOT, 'hooks', 'sanad-switch.js'));
const secondPcFile = path.join(ROOT, 'scripts', 'remote', 'second-pc.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-bot-remote-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const claude = path.join(root, 'claude'), none = path.join(root, 'none.gitconfig');
fs.mkdirSync(claude, { recursive: true });
fs.writeFileSync(none, '[user]\n\tname = Fixture\n');

// The environment Sanad's scripts get: no launch variable of a bot unless a test adds one, the test's own folders.
const clean = { ...process.env, CLAUDE_CONFIG_DIR: claude, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: none };
for (const k of Object.keys(clean)) if (/^(ORCA_BOT_TOOLS_TOKEN|ORCA_AGENT_SESSION_ID|ORCA_TERMINAL_HANDLE|ORCA_USER_DATA_PATH|SANAD_STATE_DIR)$/i.test(k)) delete clean[k];
const BOT = { ORCA_BOT_TOOLS_TOKEN: 'bot-run-key' };

let n = 0;
/** A work folder with the second PC saved in its settings, a task the owner did not ask the second PC for, and its own
 *  state folder. `said`: the owner's whole typed message, given to the real switch hook first. */
function work({ asked = false, clone = true, said } = {}) {
  const dir = path.join(root, 'case-' + (++n));
  const repo = path.join(dir, 'repo'), state = path.join(dir, 'state');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  const env = { ...clean, SANAD_STATE_DIR: state };
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  // A repository with no commit is never sent (send-check.mjs cannot read its HEAD).
  git('-c', 'user.email=fixture@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base');
  git('config', 'sanad.remoteHost', 'pc2');
  if (clone) git('config', 'sanad.remoteRepo', 'C:/r/App');
  // The task pointer is read from this process's own state folder (notes-dir.mjs), so it is this case's.
  process.env.SANAD_STATE_DIR = state;
  askSecondPc(repo, { state, notes: path.join(dir, 'notes'), asked });
  const say = (prompt, session_id = 'owner-session') => switchHook.answer({ hook_event_name: 'UserPromptSubmit', prompt, session_id, cwd: repo }, env);
  if (said) say(said);
  return { repo, state, env, git, say };
}
const hostCli = (repo, env) => spawnSync(process.execPath, [secondPcFile, 'host', repo], { encoding: 'utf8', windowsHide: true, env, timeout: 60000 });
const OFF = (host = 'pc2') => ({ on: false, host, why: 'not-asked' });

test('a bot session where the owner typed "the bot may use the second PC" uses the second PC without words for the task', () => {
  const w = work({ said: 'The bot may use the second PC.' });
  const env = { ...w.env, ...BOT };
  const got = pc.secondPc(w.repo, { env });
  assert.equal(got.on, true, JSON.stringify(got));
  assert.equal(pc.botRemote(w.repo, env), true);
  assert.deepEqual([got.host, got.by, got.words], ['pc2', 'bot-setting', '']);
  assert.ok(got.folder.startsWith('C:/r/App'), got.folder);
  // The shell scripts' question gets the host.
  const r = hostCli(w.repo, env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, 'pc2\n');
  // The record sits in the state folder's switch file, beside the off switch.
  const rec = JSON.parse(fs.readFileSync(path.join(w.state, 'sanad-off.json'), 'utf8'));
  assert.equal(rec.bot.remote, true);
});

test('a bot session without those words (none, or "the bot may not use the second PC") does not use the second PC', () => {
  const w = work({ said: 'the bot may use the second pc' });
  const env = { ...w.env, ...BOT };
  // The control: the owner's words alone make the difference.
  assert.equal(pc.secondPc(w.repo, { env }).on, true);
  w.say('The bot may not use the second PC');
  assert.equal(pc.botRemote(w.repo, env), false);
  assert.deepEqual(pc.secondPc(w.repo, { env }), OFF());
  const r = hostCli(w.repo, env);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.equal(r.stdout, 'NO-REMOTE: the owner did not ask for the second PC in this task; run on this PC.\n');
  // Never said: no record, no second PC.
  const fresh = work();
  assert.deepEqual(pc.secondPc(fresh.repo, { env: { ...fresh.env, ...BOT } }), OFF());
  // The old git setting counts no more.
  const old = path.join(root, 'old.gitconfig');
  fs.writeFileSync(old, '[sanad]\n\tbotRemote = true\n');
  assert.equal(pc.botRemote(fresh.repo, { ...fresh.env, ...BOT, GIT_CONFIG_GLOBAL: old }), false);
});

test('a normal session with the owner\'s bot words still needs the owner\'s own words for this task', () => {
  const w = work({ said: 'The bot may use the second PC' });
  // The control: a bot session in the same place uses it; being a bot session alone makes the difference.
  assert.equal(pc.secondPc(w.repo, { env: { ...w.env, ...BOT } }).on, true);
  assert.equal(pc.botRemote(w.repo, w.env), false);
  // 1.6.4 item 6: a normal session with a task uses the second PC by default; the bot words play no part in it.
  const normal = pc.secondPc(w.repo, { env: w.env });
  assert.deepEqual([normal.on, normal.by], [true, 'default']);
  assert.equal(hostCli(w.repo, w.env).status, 0);
  // An ordinary Orca terminal (a session id, no worker handle) is no bot session either (Codex r3 F4).
  assert.equal(pc.botRemote(w.repo, { ...w.env, ORCA_AGENT_SESSION_ID: 'orca-session-1' }), false);
  // The owner's words for this task turn it on, exactly as before, with the words kept and no bot mark.
  const asked = work({ asked: true, said: 'The bot may use the second PC' });
  const got = pc.secondPc(asked.repo, { env: asked.env });
  assert.equal(got.on, true);
  assert.equal(got.by, undefined);
  assert.equal(got.words, 'Use the second PC for this task.');
});

test('only the owner\'s whole typed message writes it: no other wording, tool, file or settings block', () => {
  const w = work();
  const env = { ...w.env, ...BOT };
  // The whole message, case and a closing full stop aside, is the one way in (the control).
  const out = w.say('The bot may use the second PC.');
  assert.ok(out && /bot session may now use the second PC/.test(out.systemMessage), JSON.stringify(out));
  assert.equal(pc.botRemote(w.repo, env), true);
  w.say('the bot may not use the second PC');
  // Other wording changes nothing: a question, a sentence around it, a line of a longer message.
  for (const prompt of ['the bot may use the second PC?', 'I think the bot may use the second PC', 'note:\nthe bot may use the second PC', 'the bot may use the second PC\nthanks', 'the bot may use the PC']) {
    assert.equal(w.say(prompt), null, prompt);
    assert.equal(pc.botRemote(w.repo, env), false, prompt);
  }
  // A tool cannot write the record: the lock guard refuses the file tools and a shell write or a script that saves it.
  const locks = path.join(root, 'locks');
  fs.mkdirSync(locks, { recursive: true });
  const guard = (tool_name, tool_input) => {
    const run = spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'check-lock-guard.js')], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'bot-words', tool_name, tool_input, cwd: w.repo }),
      encoding: 'utf8', windowsHide: true, env: { ...w.env, SANAD_CHECK_LOCK_DIR: locks }, timeout: 60000,
    });
    assert.equal(run.status, 0, run.stderr);
    return ((run.stdout.trim() ? JSON.parse(run.stdout) : {}).hookSpecificOutput || {}).permissionDecision || 'allow';
  };
  const file = path.join(w.state, 'sanad-off.json');
  assert.equal(guard('Write', { file_path: file, content: '{"bot":{"remote":true}}' }), 'deny');
  assert.equal(guard('Edit', { file_path: file, old_string: 'false', new_string: 'true' }), 'deny');
  assert.equal(guard('Bash', { command: `printf '{"bot":{"remote":true}}' > "${file.replace(/\\/g, '/')}"` }), 'deny');
  assert.equal(guard('Bash', { command: `node -e "require('${path.join(ROOT, 'hooks', 'lib', 'sanad-off.cjs').replace(/\\/g, '/')}').record({kind:'bot-on'})"` }), 'deny');
  assert.equal(guard('Bash', { command: `cat "${file.replace(/\\/g, '/')}"` }), 'allow');
  // A Claude settings file that moves the state folder (its env block): the record there is not believed.
  w.say('The bot may use the second PC');
  assert.equal(pc.botRemote(w.repo, env), true);
  const at = path.join(w.repo, '.claude', 'settings.local.json');
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, JSON.stringify({ env: { sanad_state_dir: w.state } }));
  try {
    assert.equal(pc.botRemote(w.repo, env), false);
  } finally { fs.rmSync(path.dirname(at), { recursive: true, force: true }); }
});

// 2026-12-13 (Codex re-check r12 of PR 109, 103f96a).
test('[r12 109 F1] the bot words keep every switch record, an old session record too', () => {
  const w = work();
  const file = path.join(w.state, 'sanad-off.json');
  const old = new Date(Date.now() - 31 * 86400000).toISOString();
  fs.writeFileSync(file, JSON.stringify({ sessions: { s1: { state: 'on', at: old } }, projects: { p1: { at: old } } }));
  w.say('The bot may use the second PC');
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(rec.bot.remote, true);
  assert.deepEqual(rec.sessions, { s1: { state: 'on', at: old } });
  assert.deepEqual(rec.projects, { p1: { at: old } });
});

test('[r12 109 F2] the bot words never count as the owner\'s ask for this task', () => {
  // The control: a plain ask names the second PC.
  assert.equal(pc.asksForSecondPc('Use the second PC for this task.', 'pc2'), '');
  for (const words of ['the bot may use the second PC', 'The bot may use the second PC for this task.']) {
    assert.match(pc.asksForSecondPc(words, 'pc2'), /bot/, words);
  }
});

test('[r13 109] an ask that mentions bot tests still counts for the task', () => {
  assert.match(pc.asksForSecondPc('the bot may use the second PC', 'pc2'), /bot/);
  assert.equal(pc.asksForSecondPc('Run the bot tests on the second PC.', 'pc2'), '');
});

test('[r14 109] words that say only a bot may use it never count for the task', () => {
  // The control: the same words without the bot ask for the second PC.
  assert.equal(pc.asksForSecondPc('Only I use the second PC for this task.', 'pc2'), '');
  for (const words of ['Only the reviewer bot may use the second PC.', 'A bot may use the second PC']) {
    assert.match(pc.asksForSecondPc(words, 'pc2'), /bot/, words);
  }
});

test('[r3 109 F1] a bot session the owner allowed, in a repository with no clone there, runs here', () => {
  // The control: with a clone named, the bot uses the second PC.
  const c = work({ said: 'The bot may use the second PC' });
  assert.equal(pc.secondPc(c.repo, { env: { ...c.env, ...BOT } }).on, true);
  const w = work({ clone: false, said: 'The bot may use the second PC' });
  const env = { ...w.env, ...BOT };
  assert.deepEqual(pc.secondPc(w.repo, { env }), OFF());
  const r = hostCli(w.repo, env);
  assert.equal(r.status, 3, r.stdout + r.stderr);
});
