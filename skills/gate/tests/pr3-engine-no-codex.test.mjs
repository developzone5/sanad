// 2026-12-12 (owner, PR 3 items 1, 2 and 5):
//   D3: with no Codex on this machine (`codex` on PATH and its home folder) and no sanad.engine, the engine is Claude and
//       nobody is asked: `ENGINE: claude — Codex is not on this machine; not asked`. With Codex here, today's question.
//   D4: `sanad.mjs start` prints the model probe as a background line when <state>/models.json is missing or older than
//       30 days.
//   D7: the task's facts say whether this is the first task (no <state>/first-task.json yet).
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFacts } from '../scripts/sanad.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-pr3-engine-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const emptyConfig = path.join(root, 'empty-gitconfig');
fs.writeFileSync(emptyConfig, '');
const SANAD = decodeURIComponent(new URL('../scripts/sanad.mjs', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const win = process.platform === 'win32';
// The folder of git, alone on PATH beside a folder of fakes: no real codex can be found.
const gitDir = (() => {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  for (const d of String(process.env[key] || '').split(path.delimiter)) {
    for (const name of win ? ['git.exe', 'git.cmd'] : ['git']) { try { if (fs.statSync(path.join(d, name)).isFile()) return d; } catch { /* next */ } }
  }
  return '';
})();
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
function fixture({ codex = false } = {}) {
  const dir = path.join(root, 'case-' + (++cases));
  const repo = path.join(dir, 'repo');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  gitIn(repo, 'add', 'a.js');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  const codexHome = path.join(dir, 'codex-home');
  if (codex) {
    fs.mkdirSync(codexHome, { recursive: true });
    fs.writeFileSync(path.join(bin, win ? 'codex.cmd' : 'codex'), win ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  return { dir, repo, bin, notes: path.join(dir, 'notes'), state: path.join(dir, 'state'), codexHome };
}
function start(fx, extraEnv = {}) {
  const env = { ...process.env, PATH: [fx.bin, gitDir].join(path.delimiter), SANAD_STATE_DIR: fx.state, SANAD_CODEX_HOME: fx.codexHome, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', ...extraEnv };
  for (const k of Object.keys(env)) if (k !== 'PATH' && k.toUpperCase() === 'PATH') delete env[k];
  if (!('SANAD_ACCOUNT_MODELS' in extraEnv)) delete env.SANAD_ACCOUNT_MODELS;
  const r = spawnSync(process.execPath, [SANAD, 'start', '--repo', fx.repo, '--notes', fx.notes, '--base', 'base'], { encoding: 'utf8', windowsHide: true, env });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test('[D3] no Codex and no sanad.engine: Claude, not asked; with Codex on the machine, today\'s question', () => {
  assert.ok(gitDir, 'git is on PATH');
  const none = fixture();
  const r = start(none);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /^ENGINE: claude — Codex is not on this machine; not asked$/m, r.out);
  assert.doesNotMatch(r.out, /Which engine for this task/);
  assert.equal(fs.readFileSync(path.join(none.notes, 'engine.txt'), 'utf8').trim(), 'claude');
  assert.equal(JSON.parse(fs.readFileSync(path.join(none.notes, 'task.json'), 'utf8')).engine, 'claude');
  // A start again reads the saved engine.
  assert.match(start(none).out, /^ENGINE: claude — saved for this task$/m);
  // `codex` on PATH but no Codex home folder: not on this machine either.
  const half = fixture();
  fs.writeFileSync(path.join(half.bin, win ? 'codex.cmd' : 'codex'), win ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.match(start(half).out, /^ENGINE: claude — Codex is not on this machine; not asked$/m);
  // Codex here (a fake on PATH and its home): today's question, and no engine is saved.
  const cx = fixture({ codex: true });
  const q = start(cx);
  assert.match(q.out, /^ENGINE: not set — ask the owner "Which engine for this task\?", then start again with --engine <claude\|codex>$/m, q.out);
  assert.equal(fs.existsSync(path.join(cx.notes, 'engine.txt')), false);
  // The owner's setting still wins, with or without Codex.
  const set = fixture();
  gitIn(set.repo, 'config', 'sanad.engine', 'codex');
  assert.match(start(set).out, /^ENGINE: codex — from the owner's setting sanad.engine; not asked$/m);
});

test('[D4] start prints the model probe in the background only when the saved model list is missing or older than 30 days', () => {
  const fx = fixture();
  const probe = /^BACKGROUND \$ node .*models\.mjs"? probe — the account's model list \(.*models\.json\) (is missing|is \d+ days old|has no probe time): start this probe in the background now; nothing waits on it$/m;
  const first = start(fx);
  assert.match(first.out, probe, first.out);
  assert.equal(probe.exec(first.out)[1], 'is missing');
  // The probe line comes right after the engine line, before the mode line.
  const lines = first.out.split('\n');
  assert.equal(lines.findIndex((l) => l.startsWith('BACKGROUND $')), lines.findIndex((l) => l.startsWith('ENGINE:')) + 1);
  fs.mkdirSync(fx.state, { recursive: true });
  const file = path.join(fx.state, 'models.json');
  fs.writeFileSync(file, JSON.stringify({ claude: { have: ['opus', 'sonnet'] }, codex: { have: null }, at: new Date(Date.now() - 2 * 86400000).toISOString() }));
  assert.doesNotMatch(start(fx).out, /BACKGROUND \$ .*models\.mjs/, 'probed two days ago');
  fs.writeFileSync(file, JSON.stringify({ claude: { have: ['opus'] }, at: new Date(Date.now() - 31 * 86400000).toISOString() }));
  assert.equal(probe.exec(start(fx).out)?.[1], 'is 31 days old');
  fs.writeFileSync(file, JSON.stringify({ claude: { have: ['opus'] } }));
  assert.equal(probe.exec(start(fx).out)?.[1], 'has no probe time', 'a list a drop wrote, never probed');
  // The test seam stands for a known list.
  fs.rmSync(file);
  assert.doesNotMatch(start(fx, { SANAD_ACCOUNT_MODELS: 'opus,sonnet' }).out, /BACKGROUND \$ .*models\.mjs/);
});

test('[D7] the task\'s facts say it is the first task until <state>/first-task.json exists', () => {
  const fx = fixture();
  const was = process.env.SANAD_STATE_DIR;
  const wasConfig = [process.env.GIT_CONFIG_GLOBAL, process.env.GIT_CONFIG_NOSYSTEM];
  Object.assign(process.env, { SANAD_STATE_DIR: fx.state, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' });
  try {
    assert.equal(start(fx).status, 0);
    assert.equal(readFacts({ repo: fx.repo, notes: fx.notes }).firstTask, true);
    fs.mkdirSync(fx.state, { recursive: true });
    fs.writeFileSync(path.join(fx.state, 'first-task.json'), JSON.stringify({ firstTaskDone: new Date().toISOString() }));
    assert.equal(readFacts({ repo: fx.repo, notes: fx.notes }).firstTask, false);
  } finally {
    if (was === undefined) delete process.env.SANAD_STATE_DIR; else process.env.SANAD_STATE_DIR = was;
    [process.env.GIT_CONFIG_GLOBAL, process.env.GIT_CONFIG_NOSYSTEM] = wasConfig;
    if (wasConfig[0] === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    if (wasConfig[1] === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
  }
});
