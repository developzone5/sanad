// welcome.test.mjs — the Sanad welcome, once per machine, with the developer's first message (2026-12-11, owner, any
// machine), and the plugin data folder named in the rulebook header.
// What it proves, by behaviour:
//  - hooks.json runs welcome.js on UserPromptSubmit, in exec form from the plugin root;
//  - the first message gets the welcome context (Sanad on with its version, the six points, how to start, the reviewers,
//    claude -w <name>, the Jira lines with the exact mcp add command, the language rule) and the marker is written;
//  - a second message gets nothing; two first messages at the same moment get one welcome;
//  - nothing, and no marker, for a non-interactive run (sdk-cli), a run without the plugin variables, a plugin root that
//    is another folder, another event;
//  - the reviewer line names Codex only with a codex executable on PATH and a ~/.codex folder (else the Claude second
//    reviewer, Codex optional: PR 3 item 1), and the second PC from
//    git's global sanad.remoteHost;
//  - sanad-context.js names the data folder right after the plugin folder when the host gives CLAUDE_PLUGIN_DATA, and the
//    parts stay under the cap with a hook entry each.
// Every run gets a temp home, a temp data folder and a temp global git config; nothing real is read or written.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOOK = path.join(ROOT, 'hooks', 'welcome.js');
const CONTEXT = path.join(ROOT, 'hooks', 'sanad-context.js');
const WIN = process.platform === 'win32';
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-welcome-test-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** The folder of this test's git, so the hook can read git config; null when git is not on PATH. */
function gitDir() {
  const exts = WIN ? String(process.env.PATHEXT || '.EXE').split(';').filter(Boolean) : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      try { if (fs.statSync(path.join(dir, 'git' + ext)).isFile()) return dir; } catch { /* not here */ }
    }
  }
  return null;
}
const GIT_DIR = gitDir();

let n = 0;
/** A fresh machine: home, plugin data, an empty global git config, and a bin folder for a fake codex. */
function machine() {
  const base = path.join(tmp, `m${++n}`);
  const m = { home: path.join(base, 'home'), data: path.join(base, 'data'), bin: path.join(base, 'bin'), gitConfig: path.join(base, 'gitconfig') };
  fs.mkdirSync(m.home, { recursive: true });
  fs.mkdirSync(m.bin, { recursive: true });
  fs.writeFileSync(m.gitConfig, '');
  return m;
}

function envFor(m, extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.toUpperCase() === 'PATH' || /^(CLAUDE_|SANAD_|GIT_CONFIG)/.test(k)) delete env[k];
  }
  // The PATH holds git (for git config) and the machine's own bin folder; the real codex of this machine is never on it.
  Object.assign(env, {
    PATH: [m.bin, GIT_DIR].filter(Boolean).join(path.delimiter),
    SANAD_SETUP_HOME: m.home, GIT_CONFIG_GLOBAL: m.gitConfig, GIT_CONFIG_NOSYSTEM: '1',
    CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_PLUGIN_DATA: m.data, CLAUDE_CODE_ENTRYPOINT: 'cli',
  });
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete env[k]; else env[k] = v; }
  return env;
}

const PROMPT = { hook_event_name: 'UserPromptSubmit', prompt: 'مرحبا، أريد إصلاح خطأ في صفحة الدخول', session_id: 's1', cwd: ROOT };

function welcome(m, { input = PROMPT, env = {} } = {}) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', env: envFor(m, env), windowsHide: true, timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}
const markerOf = (m) => path.join(m.data, 'welcome.json');
const pendingOf = (m) => path.join(m.data, 'welcome-pending.json');
/** The end of the reply in session `session` (the Stop event): prints nothing. */
function stopEvent(m, session = PROMPT.session_id) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: session, stop_hook_active: false }), encoding: 'utf8', env: envFor(m), windowsHide: true, timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '', 'the Stop event prints nothing');
}

/** A codex the hook can find on PATH: codex.cmd on Windows, an executable codex elsewhere. */
function fakeCodex(m) {
  if (WIN) fs.writeFileSync(path.join(m.bin, 'codex.cmd'), '@echo off\r\nexit /b 1\r\n');
  else { fs.writeFileSync(path.join(m.bin, 'codex'), '#!/bin/sh\nexit 1\n'); fs.chmodSync(path.join(m.bin, 'codex'), 0o755); }
}

test('hooks.json runs welcome.js on every prompt, in exec form from the plugin root', () => {
  const groups = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks.UserPromptSubmit;
  const hit = groups.flatMap((g) => g.hooks).find((h) => h.args && h.args[0] === '${CLAUDE_PLUGIN_ROOT}/hooks/welcome.js');
  assert.ok(hit);
  assert.equal(hit.command, 'node');
  assert.ok(hit.timeout > 0 && hit.timeout <= 15, 'a short timeout: it runs with every prompt');
  // Review 2026-12-11 (Codex): the end of the reply marks the welcome done, so it runs on Stop too.
  const stop = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks.Stop
    .flatMap((g) => g.hooks).find((h) => h.args && h.args[0] === '${CLAUDE_PLUGIN_ROOT}/hooks/welcome.js');
  assert.ok(stop && stop.command === 'node' && stop.timeout > 0 && stop.timeout <= 15);
});

test('the first message gets the welcome with every required line, and the marker is written first', () => {
  const m = machine();
  const out = welcome(m);
  assert.equal(out.hookEventName, 'UserPromptSubmit');
  const text = out.additionalContext;
  for (const line of [
    'Before you answer this message, show the developer the Sanad welcome below. Write it in the language of the developer\'s message.',
    `1. Sanad is on (version ${VERSION}).`,
    '- finds every place your request touches;',
    '- shows a short plan before any code;',
    '- proves a fix with a test that fails before and passes after;',
    '- independent reviewers check the change;',
    '- tries the changed page in a browser;',
    '- never pushes without your yes.',
    '3. How to start: write the task, or give a Jira ticket.',
    '5. A second task at the same time: claude -w <name> (it opens a separate work folder, a git worktree).',
    '- if you have Atlassian or Jira tools (names like mcp__atlassian__*), say: give the Jira ticket key;',
    '- if you do not, say: paste the ticket text, and offer to connect Jira.',
    '(1) In a terminal: claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp',
    '(2) Restart Claude Code, type /mcp, choose atlassian, choose Authenticate, and sign in in the browser.',
  ]) assert.ok(text.includes(line), `missing: ${line}`);
  assert.match(text, /Then answer the message as usual\./);
  assert.match(text, /This hook cannot see claude\.ai connectors/);
  // The developer's message is never copied into the context.
  assert.ok(!text.includes(PROMPT.prompt));
  // Claimed for this session before the reply; done when the reply ends (the Stop event of the same session).
  assert.deepEqual(fs.readdirSync(m.data), ['welcome-pending.json'], 'no temp file is left behind');
  assert.equal(JSON.parse(fs.readFileSync(pendingOf(m), 'utf8')).session, PROMPT.session_id);
  stopEvent(m);
  const marker = JSON.parse(fs.readFileSync(markerOf(m), 'utf8'));
  assert.equal(marker.version, VERSION);
  assert.ok(!Number.isNaN(Date.parse(marker.shownAt)));
  assert.deepEqual(fs.readdirSync(m.data), ['welcome.json']);
});

test('a second message gets nothing: once per machine', () => {
  const m = machine();
  assert.ok(welcome(m));
  assert.equal(welcome(m, { input: { ...PROMPT, prompt: 'next' } }), null, 'the same session, before its reply ended');
  stopEvent(m);
  const before = fs.readFileSync(markerOf(m), 'utf8');
  assert.equal(welcome(m), null);
  assert.equal(welcome(m, { input: { ...PROMPT, session_id: 's2' } }), null, 'another session after the welcome was done');
  stopEvent(m, 's2');
  assert.equal(fs.readFileSync(markerOf(m), 'utf8'), before, 'the marker is not written again');
});

test('a session closed before its reply does not use up the welcome (review 2026-12-11, Codex)', () => {
  const m = machine();
  assert.ok(welcome(m));
  // Session s1 closed: no Stop event. Another session's Stop does not mark it done.
  stopEvent(m, 's9');
  assert.equal(fs.existsSync(markerOf(m)), false);
  // A new session at once: s1 might still be showing it, so nothing yet.
  assert.equal(welcome(m, { input: { ...PROMPT, session_id: 's2' } }), null);
  // Once the claim is older than ten minutes, the next session shows the welcome and is the one that marks it done.
  const old = JSON.parse(fs.readFileSync(pendingOf(m), 'utf8'));
  fs.writeFileSync(pendingOf(m), JSON.stringify({ ...old, at: new Date(Date.now() - 11 * 60 * 1000).toISOString() }));
  assert.ok(welcome(m, { input: { ...PROMPT, session_id: 's2' } }));
  stopEvent(m, 's1');
  assert.equal(fs.existsSync(markerOf(m)), false, 'the old session no longer owns the claim');
  stopEvent(m, 's2');
  assert.equal(fs.existsSync(markerOf(m)), true);
  assert.deepEqual(fs.readdirSync(m.data), ['welcome.json']);
});

test('two runs that judged the same old claim: only one takes it over, the new claim is never removed (re-check, Codex)', () => {
  const { pendingFree, claimMarker } = require(HOOK);
  const m = machine();
  fs.mkdirSync(m.data, { recursive: true });
  const file = pendingOf(m);
  const now = Date.now();
  const stale = JSON.stringify({ session: 's1', at: new Date(now - 11 * 60 * 1000).toISOString(), version: VERSION }) + '\n';
  fs.writeFileSync(file, stale);
  // Run A takes it over and puts its own claim in place.
  assert.equal(pendingFree(file, 'sA', now), true);
  const fresh = JSON.stringify({ session: 'sA', at: new Date(now).toISOString(), version: VERSION }) + '\n';
  assert.equal(claimMarker(file, fresh), true);
  // Run B read the old claim before A replaced it: it must not go on, and A's claim stays.
  assert.equal(pendingFree(file, 'sB', now, stale), false);
  assert.equal(fs.readFileSync(file, 'utf8'), fresh);
  // A's reply ends: done, and the take-over mark is cleaned away.
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'sA' }), encoding: 'utf8', env: envFor(m), windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(m.data), ['welcome.json']);
});

test('a host that gives no session id: the welcome is done at once, as before', () => {
  const m = machine();
  const { session_id, ...noSession } = PROMPT;
  assert.ok(welcome(m, { input: noSession }));
  assert.equal(fs.existsSync(markerOf(m)), true);
  assert.equal(welcome(m, { input: noSession }), null);
});

test('two first messages at the same moment: exactly one welcome', async () => {
  const m = machine();
  const once = () => new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK], { env: envFor(m), windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(JSON.stringify(PROMPT));
  });
  const runs = await Promise.all([once(), once(), once(), once()]);
  for (const r of runs) assert.equal(r.code, 0);
  assert.equal(runs.filter((r) => r.out).length, 1, JSON.stringify(runs.map((r) => r.out.length)));
  assert.deepEqual(fs.readdirSync(m.data), ['welcome-pending.json']);
});

test('nothing and no marker: a non-interactive run, missing plugin variables, another plugin folder, another event', () => {
  const cases = [
    ['claude -p (sdk-cli)', { env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' } }],
    ['an SDK run (sdk-ts)', { env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' } }],
    ['no CLAUDE_PLUGIN_ROOT', { env: { CLAUDE_PLUGIN_ROOT: undefined } }],
    ['no CLAUDE_PLUGIN_DATA', { env: { CLAUDE_PLUGIN_DATA: undefined } }],
    ['a plugin root that is another folder', { env: { CLAUDE_PLUGIN_ROOT: tmp } }],
    ['SessionStart', { input: { ...PROMPT, hook_event_name: 'SessionStart' } }],
    ['no event name', { input: { prompt: 'hi' } }],
  ];
  for (const [name, opts] of cases) {
    const m = machine();
    assert.equal(welcome(m, opts), null, name);
    assert.equal(fs.existsSync(markerOf(m)), false, name);
  }
  // Input that is not JSON: fail open, no welcome.
  const m = machine();
  const r = spawnSync(process.execPath, [HOOK], { input: 'not json', encoding: 'utf8', env: envFor(m), windowsHide: true });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(fs.existsSync(markerOf(m)), false);
});

test('a data folder that cannot be written: no welcome, exit 0 (never a welcome on every message)', () => {
  const m = machine();
  fs.mkdirSync(path.dirname(m.data), { recursive: true });
  fs.writeFileSync(m.data, 'a file where the data folder should be');
  assert.equal(welcome(m), null);
});

/** Whether the git folder on the test PATH also holds a codex: then "no Codex" cannot be shown on this machine. */
const codexBesideGit = () => !!GIT_DIR && ['', '.exe', '.cmd', '.bat'].some((ext) => fs.existsSync(path.join(GIT_DIR, 'codex' + ext)));

test('who reviews: Claude only without Codex; Codex only with a codex on PATH and a ~/.codex folder', (t) => {
  if (codexBesideGit()) return t.skip('a codex sits in the same folder as git on this machine');
  const only = (m) => welcome(m).additionalContext.split('\n').find((l) => l.startsWith('4. '));
  const none = machine();
  // 2026-12-12 (owner, PR 3 item 1): Codex is optional; without it the second reviewer is a fresh Claude.
  assert.equal(only(none), '4. Who reviews on this machine: Claude reviewers (Opus and Sonnet), a second Claude reviewer as the second engine (Fable, or Sonnet when your account has no Fable). Codex is optional: when the Codex CLI is installed, it becomes the second engine instead.');
  const exeOnly = machine();
  fakeCodex(exeOnly);
  assert.match(only(exeOnly), /Codex is optional/, 'a codex on PATH without ~/.codex is not counted');
  const dirOnly = machine();
  fs.mkdirSync(path.join(dirOnly.home, '.codex'));
  assert.match(only(dirOnly), /Codex is optional/, 'a ~/.codex without codex on PATH is not counted');
  const both = machine();
  fakeCodex(both);
  fs.mkdirSync(path.join(both.home, '.codex'));
  assert.equal(only(both), '4. Who reviews on this machine: Claude reviewers (Opus and Sonnet), Codex as the second engine on every task.');
});

test('who reviews: the second PC from the global git setting sanad.remoteHost', (t) => {
  if (!GIT_DIR) return t.skip('git is not on PATH');
  if (codexBesideGit()) return t.skip('a codex sits in the same folder as git on this machine');
  const m = machine();
  fakeCodex(m);
  fs.mkdirSync(path.join(m.home, '.codex'));
  fs.writeFileSync(m.gitConfig, '[sanad]\n\tremoteHost = build-pc-2\n');
  const line = welcome(m).additionalContext.split('\n').find((l) => l.startsWith('4. '));
  // 2026-12-20 (owner, 1.6.4 item 6): the saved second PC takes heavy work by default; "not on <host>" keeps a task here.
  assert.equal(line, '4. Who reviews on this machine: Claude reviewers (Opus and Sonnet), Codex as the second engine on every task, a second PC (build-pc-2, used by default for heavy work when it answers; say "not on build-pc-2" for a task to keep it on this PC).');
  const noCodex = machine();
  fs.writeFileSync(noCodex.gitConfig, '[sanad]\n\tremoteHost = build-pc-2\n');
  assert.equal(welcome(noCodex).additionalContext.split('\n').find((l) => l.startsWith('4. ')),
    '4. Who reviews on this machine: Claude reviewers (Opus and Sonnet), a second Claude reviewer as the second engine (Fable, or Sonnet when your account has no Fable), a second PC (build-pc-2, used by default for heavy work when it answers; say "not on build-pc-2" for a task to keep it on this PC). Codex is optional: when the Codex CLI is installed, it becomes the second engine instead.');
});

test('the Jira hint follows ~/.claude.json: an atlassian MCP entry, none, or no readable file', () => {
  const hintOf = (m) => welcome(m).additionalContext.split('\n').find((l) => l.startsWith('Hint: '));
  const byName = machine();
  fs.writeFileSync(path.join(byName.home, '.claude.json'), JSON.stringify({ mcpServers: { atlassian: { type: 'http', url: 'https://mcp.atlassian.com/v2/mcp' } } }));
  assert.match(hintOf(byName), /lists an Atlassian MCP server/);
  const byUrl = machine();
  fs.writeFileSync(path.join(byUrl.home, '.claude.json'), JSON.stringify({ mcpServers: { jira: { type: 'http', url: 'https://mcp.Atlassian.com/v1/sse' } } }));
  assert.match(hintOf(byUrl), /lists an Atlassian MCP server/);
  const other = machine();
  fs.writeFileSync(path.join(other.home, '.claude.json'), JSON.stringify({ mcpServers: { github: { url: 'https://api.github.com/mcp' } }, projects: { x: { mcpServers: { atlassian: {} } } } }));
  assert.match(hintOf(other), /lists no Atlassian MCP server; a claude\.ai connector may still give you Jira tools/);
  const broken = machine();
  fs.writeFileSync(path.join(broken.home, '.claude.json'), '{ not json');
  const out = welcome(broken);
  assert.ok(out, 'an unreadable ~/.claude.json still gives the welcome');
  assert.equal(out.additionalContext.split('\n').find((l) => l.startsWith('Hint: ')), undefined);
});

// ---- the data folder in the rulebook header --------------------------------------------------------------------------

function contextPart(part, env) {
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (/^CLAUDE_(PLUGIN_ROOT|PLUGIN_DATA|ENV_FILE)$/.test(k)) delete clean[k];
  const r = spawnSync(process.execPath, [CONTEXT, String(part)], { input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' }), encoding: 'utf8', env: { ...clean, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : null;
}

test('sanad-context.js names the data folder right after the plugin folder, only when the host gives it', () => {
  const data = path.join(tmp, 'plugins', 'data', 'sanad-sanad');
  const slash = data.replace(/\\/g, '/');
  const want = `Sanad's data folder is ${slash}. Learned expert lessons are kept there (experts/<role>.md), never in the plugin folder.`;
  const lines = contextPart(1, { CLAUDE_PLUGIN_DATA: data }).split('\n');
  const at = lines.findIndex((l) => l.startsWith("Sanad's plugin folder is "));
  assert.ok(at > 0);
  assert.equal(lines[at + 1], want);
  assert.ok(!lines[at + 1].includes('\\'), 'forward slashes only');
  const without = contextPart(1, {});
  assert.doesNotMatch(without, /Sanad's data folder is/);
  const { fullText } = require(CONTEXT);
  assert.equal(fullText(ROOT, data).head.split('\n').filter((l) => l === want).length, 1);
  assert.doesNotMatch(fullText(ROOT, '').head, /data folder/);
});

test('with a long data folder the rulebook parts stay under the cap, and hooks.json has an entry for each', () => {
  const { parts, PART_LIMIT } = require(CONTEXT);
  const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks', 'hooks.json'), 'utf8')).hooks;
  const entries = hooks.SessionStart.flatMap((g) => g.hooks).filter((h) => h.args && /sanad-context\.js$/.test(h.args[0]));
  const long = path.join(tmp, 'a'.repeat(200), 'plugins', 'data', 'sanad-sanad');
  const before = process.env.CLAUDE_PLUGIN_DATA;
  process.env.CLAUDE_PLUGIN_DATA = long;
  try {
    const all = parts();
    for (const p of all) assert.ok(p.length <= PART_LIMIT, `a part of ${p.length} characters`);
    assert.ok(all.length <= entries.length, `${all.length} parts, ${entries.length} hook entries`);
    // The parts, joined, still hold CLAUDE.md word for word after the header.
    assert.ok(all.join('').includes(fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8').replace(/\r\n/g, '\n').split('\n')[0]));
    // The same text reaches the session from the hook.
    for (let i = 0; i < all.length; i++) assert.equal(contextPart(i + 1, { CLAUDE_PLUGIN_DATA: long }), all[i]);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_PLUGIN_DATA; else process.env.CLAUDE_PLUGIN_DATA = before;
  }
});
