// 2026-12-12 (Codex review PR 109, F3 and F4): integration.mjs saves the branch that receives PRs only from the owner's
// own answer. A sentence that turns a branch down ("Do not open PRs against main.") is no answer for that branch, and a
// session log of another repository, or an older session of this one, is not the owner's answer in this session.
// Every repository, origin and session log here is the test's own (temp folders; never ~/.claude).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// A static import, so the red-proof tool sees which tests use it.
import * as integration from '../scripts/integration.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'scripts', 'integration.mjs');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-codex-integ-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const emptyConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
const projects = path.join(root, 'projects');
const codexHome = path.join(root, 'codex');
fs.mkdirSync(projects, { recursive: true });
const baseEnv = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_PROJECTS_DIR: projects, SANAD_CODEX_DIR: codexHome, SANAD_STATE_DIR: path.join(root, 'state') };
delete baseEnv.CLAUDE_CODE_SESSION_ID;
Object.assign(process.env, { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', SANAD_PROJECTS_DIR: projects, SANAD_CODEX_DIR: codexHome });
delete process.env.CLAUDE_CODE_SESSION_ID;

let count = 0;
function repoWith(branches) {
  const dir = path.join(root, `case${++count}`);
  const bare = path.join(dir, 'origin.git'), repo = path.join(dir, 'work');
  fs.mkdirSync(repo, { recursive: true });
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(dir, 'init', '-q', '--bare', bare);
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.name', 'F'); git(repo, 'config', 'user.email', 'f@example.invalid');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a'); git(repo, 'add', 'a.txt'); git(repo, 'commit', '-qm', 'chore: base');
  git(repo, 'remote', 'add', 'origin', bare);
  for (const b of branches) { if (b !== 'main') git(repo, 'branch', b); git(repo, 'push', '-q', 'origin', b); }
  return { repo, git: (...a) => git(repo, ...a) };
}
const typed = (text) => ({ type: 'user', message: { role: 'user', content: text }, origin: { kind: 'human' } });
function logOf(repo, rows, name) {
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  const folder = path.join(projects, path.resolve(top).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${name}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
}
const saved = (git) => { try { return git('config', '--local', '--get', 'sanad.integration'); } catch { return ''; } };
const run = (args, env = {}) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, env: { ...baseEnv, ...env } });

test('[codex 109 F3] a sentence that turns the branch down saves nothing, in English and in Arabic', () => {
  const rejected = [
    ['main', 'Do not open PRs against main.'],
    ['main', 'Never open the PRs against main.'],
    ['main', 'Avoid main as the PR base.'],
    ['main', 'Skip main, the PR base is not main.'],
    ['main', 'Open the PRs against trunk instead of main.'],
    ['main', 'لا تفتح الطلبات على main'],
    ['trunk', 'No PRs to trunk.'],
    ['trunk', "Don't use trunk."],
    ['trunk', 'بدون trunk'],
  ];
  for (const [branch, words] of rejected) {
    const { repo, git } = repoWith(['main', 'trunk']);
    const log = logOf(repo, [typed(words)], `s${++count}`);
    const r = run(['save', '--repo', repo, '--branch', branch, '--transcript', log]);
    assert.equal(r.status, 1, `${words}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^INTEGRATION: not saved — /, words);
    assert.equal(saved(git), '', `${words}: nothing is written`);
    assert.equal(integration.judge({ branch, origin: ['main', 'trunk'], message: words }).ok, false, words);
  }
  // A turned-down word in another sentence of the same message does not touch the answer.
  for (const words of ['There is no staging here. Open the PRs against main.', 'main']) {
    assert.equal(integration.judge({ branch: 'main', origin: ['main'], message: words }).ok, true, words);
  }
  assert.equal(integration.judge({ branch: 'trunk', origin: ['trunk'], message: 'استخدم trunk' }).ok, true);
});

test('[recheck 109 N16] "instead" alone is a yes for the branch it names; only "instead of <branch>" turns that branch down', () => {
  // The re-check's input: only trunk on origin, the owner types "Use trunk instead." It is saved.
  const { repo, git } = repoWith(['trunk']);
  const log = logOf(repo, [typed('Use trunk instead.')], `s${++count}`);
  const r = run(['save', '--repo', repo, '--branch', 'trunk', '--transcript', log]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(saved(git), 'trunk', 'the positive answer is saved');
  for (const words of ['Use trunk instead.', 'Instead, use trunk.', 'Use trunk instead of main.', 'Instead of main, open the PRs against trunk.']) {
    assert.equal(integration.judge({ branch: 'trunk', origin: ['main', 'trunk'], message: words }).ok, true, words);
  }
  // The branch after "instead of" is still turned down, and every other negative word still counts, English and Arabic.
  for (const [branch, words] of [
    ['main', 'Use trunk instead of main.'],
    ['main', 'Instead of main, open the PRs against trunk.'],
    ['main', 'Use trunk instead of the main branch.'],
    ['main', 'Use dev instead of trunk or main.'],
    ['trunk', 'Do not use trunk instead.'],
    ['trunk', 'Avoid trunk.'], ['trunk', 'Skip trunk.'], ['trunk', 'Never trunk.'], ['trunk', 'Use main rather than trunk.'],
    ['trunk', 'لا تستخدم trunk'], ['trunk', 'بدون trunk'],
  ]) assert.equal(integration.judge({ branch, origin: ['main', 'trunk', 'dev'], message: words }).ok, false, words);
});

test('[codex 109 F4] a session log of another repository, or an older session of this one, is not the owner\'s answer', () => {
  // Another repository's log says "Use main"; it does not save main here.
  const other = repoWith(['main']);
  const foreign = logOf(other.repo, [typed('Open the PRs against main.')], 'other-project');
  const { repo, git } = repoWith(['main', 'trunk']);
  let r = run(['save', '--repo', repo, '--branch', 'main', '--transcript', foreign]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^INTEGRATION: not saved — /);
  assert.equal(saved(git), '', 'another project\'s log saves nothing');
  // An older session of this repository said it; this session (CLAUDE_CODE_SESSION_ID) did not.
  const older = logOf(repo, [typed('Open the PRs against main.')], 'older-session');
  logOf(repo, [typed('fix the export button')], 'this-session');
  r = run(['save', '--repo', repo, '--branch', 'main', '--transcript', older], { CLAUDE_CODE_SESSION_ID: 'this-session' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^INTEGRATION: not saved — /);
  assert.equal(saved(git), '', 'an older session saves nothing');
  // This session's own log still saves (the same file the host names).
  const own = logOf(repo, [typed('Open the PRs against trunk.')], 'this-session');
  r = run(['save', '--repo', repo, '--branch', 'trunk', '--transcript', own], { CLAUDE_CODE_SESSION_ID: 'this-session' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(saved(git), 'trunk');
});
