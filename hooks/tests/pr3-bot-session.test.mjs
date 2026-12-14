// pr3-bot-session.test.mjs — PR 3 item 7, R5: the settings-file disbelief in hooks/lib/bot-session.cjs is gone.
// 2026-12-12 (owner, PR 3 item 7): a check that exists only against forgery and that no push-guard module reads goes.
// bot-session.cjs decides only the stop hook's quiet mode; the push guard never loads it. So a launch variable that is
// present is believed even when a settings file also names it. Everything else stays: no variable or an empty one is no
// bot session. Every run uses temp folders for the user's config and the session's folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'bot-session.cjs');
const { botSession, botSessionBounded } = require(LIB);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-bot-'));
const config = path.join(root, 'config'), work = path.join(root, 'work');
fs.mkdirSync(config, { recursive: true });
fs.mkdirSync(path.join(work, '.claude'), { recursive: true });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const base = { ...process.env };
for (const k of Object.keys(base)) if (/^(ORCA_|CLAUDE_CONFIG_DIR$)/i.test(k)) delete base[k];
const envWith = (extra) => ({ ...base, CLAUDE_CONFIG_DIR: config, ...extra });

test('a bot run whose launch variable a user settings file also names is now a bot session', () => {
  fs.writeFileSync(path.join(config, 'settings.json'), JSON.stringify({ env: { ORCA_BOT_TOOLS_TOKEN: 'x' } }));
  try {
    assert.deepEqual(botSession(work, envWith({ ORCA_BOT_TOOLS_TOKEN: 'bot-run-key' })), { bot: true, why: 'bot run' });
    assert.equal(botSessionBounded(work, envWith({ ORCA_BOT_TOOLS_TOKEN: 'bot-run-key' })).bot, true, 'the bounded child gives the same answer');
    // Unchanged: no launch variable, or an empty one, is no bot session, settings file or not.
    assert.deepEqual(botSession(work, envWith({})), { bot: false });
    assert.deepEqual(botSession(work, envWith({ ORCA_BOT_TOOLS_TOKEN: '  ' })), { bot: false });
    assert.deepEqual(botSessionBounded(work, envWith({})), { bot: false });
  } finally { fs.rmSync(path.join(config, 'settings.json'), { force: true }); }
});

test('a bot run whose launch variable the project settings name, in another case, is now a bot session', () => {
  const file = path.join(work, '.claude', 'settings.local.json');
  fs.writeFileSync(file, JSON.stringify({ env: { orca_bot_tools_token: 'x' } }));
  try {
    assert.deepEqual(botSession(work, envWith({ ORCA_BOT_TOOLS_TOKEN: 'bot-run-key' })), { bot: true, why: 'bot run' });
  } finally { fs.rmSync(file, { force: true }); }
});
