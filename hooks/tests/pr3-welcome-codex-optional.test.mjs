// pr3-welcome-codex-optional.test.mjs — PR 3 items 1 and 4 in the welcome (hooks/welcome.js).
// 2026-12-12 (owner, PR 3 item 1): Codex is optional. Without Codex the welcome names the Claude second reviewer (Fable,
// or Sonnet without Fable) and asks for no Codex install; with Codex (codex on PATH and a ~/.codex folder) Codex is named
// as the second engine, as before. Item 4: the welcome carries the reply language rule (the developer's latest message;
// simple Arabic with no English word inside an Arabic sentence).
// Every run gets a temp home, plugin data, state folder and global git config; nothing real is read or written.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOOK = path.join(ROOT, 'hooks', 'welcome.js');
const WIN = process.platform === 'win32';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-welcome-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
function machine({ codex = false } = {}) {
  const base = path.join(tmp, `m${++n}`);
  const m = { home: path.join(base, 'home'), data: path.join(base, 'data'), bin: path.join(base, 'bin'), state: path.join(base, 'state'), gitConfig: path.join(base, 'gitconfig') };
  for (const d of [m.home, m.bin, m.state]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(m.gitConfig, '');
  if (codex) {
    if (WIN) fs.writeFileSync(path.join(m.bin, 'codex.cmd'), '@echo off\r\nexit /b 1\r\n');
    else { fs.writeFileSync(path.join(m.bin, 'codex'), '#!/bin/sh\nexit 1\n'); fs.chmodSync(path.join(m.bin, 'codex'), 0o755); }
    fs.mkdirSync(path.join(m.home, '.codex'));
  }
  return m;
}

/** The welcome text for a first message on machine `m`. The PATH holds only the machine's bin: no real codex. */
function welcomeText(m) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH' || /^(CLAUDE_|SANAD_|GIT_CONFIG|ORCA_)/i.test(k)) delete env[k];
  Object.assign(env, {
    PATH: m.bin, SANAD_SETUP_HOME: m.home, SANAD_STATE_DIR: m.state, GIT_CONFIG_GLOBAL: m.gitConfig, GIT_CONFIG_NOSYSTEM: '1',
    CLAUDE_PLUGIN_ROOT: ROOT, CLAUDE_PLUGIN_DATA: m.data, CLAUDE_CODE_ENTRYPOINT: 'cli',
  });
  const input = { hook_event_name: 'UserPromptSubmit', prompt: 'مرحبا، أريد إصلاح خطأ', session_id: 'pr3-' + n, cwd: tmp };
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', env, windowsHide: true, timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout, 'the first message gets the welcome');
  return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
}
const line4 = (text) => text.split('\n').find((l) => l.startsWith('4. '));

test('no Codex: Codex is optional, the Claude second reviewer is named, and no Codex install is asked', () => {
  const text = welcomeText(machine());
  const line = line4(text);
  assert.equal(line, '4. Who reviews on this machine: Claude reviewers (Opus and Sonnet), a second Claude reviewer as the second engine (Fable, or Sonnet when your account has no Fable). Codex is optional: when the Codex CLI is installed, it becomes the second engine instead.');
  assert.doesNotMatch(text, /install the Codex CLI before/i);
  assert.doesNotMatch(text, /Codex was not found/);
  assert.doesNotMatch(line, /Opus\) as the second|second engine \(Opus/, 'the second reviewer is never Opus');
  // With Codex (on PATH and ~/.codex): Codex is named as the second engine, as before, and no Claude second reviewer.
  const withCodex = line4(welcomeText(machine({ codex: true })));
  assert.equal(withCodex, '4. Who reviews on this machine: Claude reviewers (Opus and Sonnet), Codex as the second engine on every task.');
  assert.doesNotMatch(withCodex, /optional|second Claude reviewer/);
});

test('the welcome carries the reply language rule (PR 3 item 4)', () => {
  const text = welcomeText(machine());
  assert.ok(text.includes('Language: every reply uses the language of the developer\'s latest message. In Arabic, write simple Arabic with no English word inside an Arabic sentence; put a code name, command, file or branch alone on its own line or in a code block.'), text);
});
