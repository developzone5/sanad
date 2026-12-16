import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, series builder: set-aside check lines keep their C number): check-test-asserts asks a
// check line set aside for another PR of the series (`C2. [set aside: PR 2 of 2] …`, check-ticket-lines checkRows: aside)
// for neither a tag nor evidence; the check lines of this PR keep their own numbers and are still asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-test-asserts.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-asserts-aside-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
const env = { ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' };

test('a typed set-aside mark with no split.json behind it takes no tag away; the check lines keep their numbers', () => {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), "describe('app', () => {\n  it('[C1] saves the total', () => {});\n});\n");
  git('add', '--all'); git('commit', '-qm', 'tests');
  const check = path.join(root, 'check.md');
  fs.writeFileSync(check, ['C1. The total is saved.', 'C2. [set aside: PR 2 of 2] The label is shown.', 'C3. The list is cleared.', ''].join('\n'));
  const r = spawnSync(process.execPath, [script, '--repo', repo, '--base', 'main', '--check', check, '--before-proof'], { encoding: 'utf8', windowsHide: true, timeout: 120000, env });
  const out = r.stdout + r.stderr;
  // Round 2 (family 23): no split.json holds C2's line for PR 2, so the typed mark counts for nothing: C2 is asked its tag.
  assert.match(out, /UNTAGGED: check line C2 has no new test tagged \[C2\]/, 'a typed mark takes no tag away: ' + out);
  assert.match(out, /UNTAGGED: check line C3 has no new test tagged \[C3\]/, out);
  assert.doesNotMatch(out, /UNTAGGED: check line C1\b/, out);
});
