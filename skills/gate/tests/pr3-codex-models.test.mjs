// Codex review of PR 111, findings 2, 18 and 19 (models.mjs): the second reviewer keeps the task's real code writer, the
// probe runs a claude whose path has a space, and a probe that timed out saves no list. No real model and no network: a
// fake claude (SANAD_CLAUDE_BIN) and temp state, notes and Codex home folders.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as reviewBrief from '../scripts/review-brief.mjs';
import * as models from '../scripts/models.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const temp = (name) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
// An env with an empty state folder, no account seam and no Codex on this machine (an empty PATH folder, no Codex home).
const fresh = (extra = {}) => {
  const env = { ...process.env, SANAD_STATE_DIR: temp('pr3-cm-state-'), [PATH_KEY]: temp('pr3-cm-bin-'), SANAD_CODEX_HOME: path.join(temp('pr3-cm-codex-'), 'none'), ...extra };
  for (const k of ['SANAD_ACCOUNT_MODELS', 'SANAD_ACCOUNT_CODEX_MODELS', 'SANAD_CLAUDE_BIN', 'SANAD_PROBE_TIMEOUT_MS']) if (!(k in extra)) delete env[k];
  return env;
};
const saveList = (env, have) => fs.writeFileSync(models.modelsFile({ env }), JSON.stringify({ claude: { have }, codex: { have: null }, at: new Date().toISOString() }) + '\n');
// A fake claude: a node script behind a .cmd shim (Windows) or a sh script, in `dir`. `body` is the script's code after
// `const a = process.argv.slice(2), family = a[a.indexOf('--model') + 1];`; every call is logged to calls.txt.
function fakeClaude(dir, body) {
  const log = path.join(dir, 'calls.txt');
  const js = path.join(dir, 'fake-claude.mjs');
  fs.writeFileSync(js, `import fs from 'node:fs';\nconst a = process.argv.slice(2), family = a[a.indexOf('--model') + 1];\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');\n${body}\n`);
  const bin = process.platform === 'win32' ? path.join(dir, 'claude.cmd') : path.join(dir, 'claude');
  fs.writeFileSync(bin, process.platform === 'win32' ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  return { bin, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) };
}

test('[codex 111 F2] the second reviewer keeps the task\'s real writer after a later probe finds Opus', () => {
  const env = fresh();
  const notes = temp('pr3-cm-notes-');
  // Task start: the account has no Opus, so Sonnet writes the code. The start records the writer of this task.
  saveList(env, ['sonnet']);
  const start = spawnSync(process.execPath, [path.join(scripts, 'models.mjs'), 'writer', notes], { encoding: 'utf8', env, windowsHide: true });
  // A background probe then finds Opus too, before the review.
  saveList(env, ['opus', 'sonnet']);
  const seat = reviewBrief.otherSeat(env, notes);
  assert.equal(seat.model, undefined, `Sonnet wrote this task's code, so it never reviews it: ${JSON.stringify(seat)}`);
  assert.match(seat.blocker, /^SECOND REVIEWER BLOCKED: Sonnet writes the code of this task/);
  assert.equal(start.status, 0, start.stderr);
  assert.equal(start.stdout, 'sonnet\n');
  assert.equal(models.roleModel('second', { env, notes }).model, null);
  // A new task (no writer saved yet) starts on today's list: Opus writes, Sonnet reviews.
  assert.equal(reviewBrief.otherSeat(env, temp('pr3-cm-notes2-')).model, 'sonnet');
  // The writer stays for the whole task: the saved one is read, never today's list.
  assert.equal(models.taskWriter(notes, { env }), 'sonnet');
});

test('[codex 111 F18] the probe runs a claude whose path has a space, with each argument whole', () => {
  const dir = temp('pr3 cm claude ');
  assert.ok(dir.includes(' '), dir);
  const fake = fakeClaude(dir, 'process.exit(0);');
  const env = fresh({ SANAD_CLAUDE_BIN: fake.bin });
  const got = models.probe({ env });
  assert.deepEqual(got.have, ['opus', 'sonnet'], JSON.stringify(got));
  assert.equal(got.saved, true);
  assert.deepEqual(fake.calls(), [['-p', '--model', 'opus', 'ok'], ['-p', '--model', 'sonnet', 'ok']]);
});

test('[codex 111 F19] a family that timed out or hit a passing error is not saved as missing; a refusal still is', () => {
  // Opus answers; Sonnet hangs past the probe's time limit, or reports an overloaded API.
  for (const body of [
    "if (family === 'sonnet') setTimeout(() => process.exit(0), 4000); else process.exit(0);",
    "if (family === 'sonnet') { process.stderr.write('API Error: 529 {\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}\\n'); process.exit(1); } process.exit(0);",
  ]) {
    const passing = fresh({ SANAD_CLAUDE_BIN: fakeClaude(temp('pr3-cm-claude-'), body).bin, SANAD_PROBE_TIMEOUT_MS: '1000' });
    const one = models.probe({ env: passing });
    assert.equal(fs.existsSync(models.modelsFile({ env: passing })), false, `a passing failure saved an Opus-only list: ${JSON.stringify(one)}`);
    assert.equal(one.saved, false);
    assert.ok(one.temporary.includes('sonnet'), JSON.stringify(one));
  }
  const env = fresh();
  assert.equal(models.secondReviewer({ env }).agent, 'sanad:second-reviewer', 'the list stays unknown: no blocker');
  // A real refusal (the message claude prints for a model the account lacks) is still a missing family.
  const dir2 = temp('pr3-cm-claude2-');
  const refuse = fakeClaude(dir2, "if (family === 'opus') { process.stdout.write(\"There's an issue with the selected model (opus). It may not exist or you may not have access to it.\\n\"); process.exit(1); } process.exit(0);");
  const env2 = fresh({ SANAD_CLAUDE_BIN: refuse.bin });
  assert.deepEqual(models.probe({ env: env2 }).have, ['sonnet']);
  assert.deepEqual(JSON.parse(fs.readFileSync(models.modelsFile({ env: env2 }), 'utf8')).claude.have, ['sonnet']);
});
