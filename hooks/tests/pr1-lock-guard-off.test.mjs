// PR 1 item 2 (owner, 2026-12-11): "do not use Sanad" turns Sanad off for the session or the project; the push guard
// stays on. check-lock-guard.js then allows every edit, even one a live check lock would refuse, and starts no task
// timer (it exits before the timer calls). The switch is the record lib/sanad-off.cjs writes from the owner's typed words.
import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(hooks, 'check-lock-guard.js');
// Loaded only where a test needs the record's file name, so this file loads on a tree without the switch.
const off = { stateFile: (env) => createRequire(import.meta.url)(path.join(hooks, 'lib', 'sanad-off.cjs')).stateFile(env) };
/** The owner types `prompt` in session `session`: the real switch hook (sanad-switch.js) gets it, as the host gives it. */
function typed(prompt, session, cwd, env) {
  const r = spawnSync(process.execPath, [path.join(hooks, 'sanad-switch.js')], {
    input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, cwd, prompt }),
    encoding: 'utf8', windowsHide: true, timeout: 30000, env,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Sanad is (off|on again)/, `the switch hook answered "${prompt}"`);
}

function setup() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-lock-guard-off-')));
  const repo = path.join(root, 'repo'), locks = path.join(root, 'locks'), state = path.join(root, 'state');
  for (const d of [path.join(repo, 'src'), locks, state]) fs.mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo, windowsHide: true });
  const app = path.join(repo, 'src', 'app.js');
  fs.writeFileSync(app, 'export const value = 1;\n');
  // A live, fresh lock on the repository: without the switch every edit there is refused.
  fs.writeFileSync(path.join(locks, 'run-1.json'), JSON.stringify({ toplevel: repo, pid: process.pid, runId: 'run-1', startedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600000).toISOString(), command: 'node vitest.mjs run' }));
  const env = { ...process.env, SANAD_CHECK_LOCK_DIR: locks, SANAD_STATE_DIR: state };
  const decide = (session_id) => {
    const run = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id, tool_name: 'Edit', tool_input: { file_path: app }, cwd: repo }),
      encoding: 'utf8', windowsHide: true, timeout: 30000, env,
    });
    assert.equal(run.status, 0, run.stderr);
    return ((run.stdout.trim() ? JSON.parse(run.stdout) : {}).hookSpecificOutput || {}).permissionDecision || 'allow';
  };
  return { root, repo, env, decide, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('Sanad off for this session: a live lock refuses nothing; another session is still refused', () => {
  const t = setup();
  try {
    assert.equal(t.decide('s-1'), 'deny', 'the lock refuses while Sanad is on');
    typed('do not use Sanad', 's-1', t.repo, t.env);
    assert.equal(t.decide('s-1'), 'allow');
    assert.equal(t.decide('s-2'), 'deny', 'only the session the owner switched off');
    typed('use Sanad again', 's-1', t.repo, t.env);
    assert.equal(t.decide('s-1'), 'deny', '"use Sanad again" brings the guard back');
  } finally { t.done(); }
});

test('Sanad off for this project: every session in it is let through', () => {
  const t = setup();
  try {
    typed('do not use Sanad in this project', 's-1', t.repo, t.env);
    assert.equal(t.decide('s-1'), 'allow');
    assert.equal(t.decide('s-9'), 'allow');
  } finally { t.done(); }
});

test('a tool never writes the records of the owner\'s words (sanad-off.json, second-pc.json); reading them is fine', () => {
  const t = setup();
  try {
    const ask = (tool_name, tool_input) => {
      const run = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-1', tool_name, tool_input, cwd: t.root }),
        encoding: 'utf8', windowsHide: true, timeout: 30000, env: t.env,
      });
      assert.equal(run.status, 0, run.stderr);
      return ((run.stdout.trim() ? JSON.parse(run.stdout) : {}).hookSpecificOutput || {}).permissionDecision || 'allow';
    };
    // The switch's record by its file name (lib/sanad-off.cjs FILE), so this test fails by assertion on a tree without it.
    const record = path.join(t.env.SANAD_STATE_DIR, 'sanad-off.json');
    const pc =path.join(t.root, 'tasks', 't-1', 'second-pc.json');
    for (const [tool, input] of [
      ['Write', { file_path: record, content: '{}' }], ['Edit', { file_path: record, old_string: 'a', new_string: 'b' }],
      ['Write', { file_path: pc, content: '{}' }],
      ['Bash', { command: `echo '{}' > "${record}"` }], ['Bash', { command: `cp x.json "${pc}"` }],
      ['PowerShell', { command: `Set-Content -Path "${record}" -Value '{}'` }],
    ]) assert.equal(ask(tool, input), 'deny', tool + ' ' + JSON.stringify(input));
    typed('do not use Sanad', 's-1', t.repo, t.env);
    assert.equal(ask('Write', { file_path: record, content: '{}' }), 'deny', 'Sanad off changes nothing here');
    assert.equal(ask('Bash', { command: `cat "${record}"` }), 'allow');
    assert.equal(ask('PowerShell', { command: `Get-Content "${pc}"` }), 'allow');
  } finally { t.done(); }
});

test('a switch record that cannot be read leaves the guard on', () => {
  const t = setup();
  try {
    typed('do not use Sanad', 's-1', t.repo, t.env);
    assert.equal(t.decide('s-1'), 'allow', 'the switch is read while its record is whole');
    fs.writeFileSync(off.stateFile(t.env), '{ not json');
    assert.equal(t.decide('s-1'), 'deny');
  } finally { t.done(); }
});
