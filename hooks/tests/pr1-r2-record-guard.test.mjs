// CI of PR 109 (2026-12-12): notes-dir.test "no guard reads these records" failed, because the F12 fix of check-lock-guard.js
// told the real second-pc.json from a fixture by a task record in its folder. The author can write that record, so a
// second-pc.json written into a folder before it counted as a fixture. A fixture is now told by git alone.
import '../../skills/gate/tests/safe-env.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const hooks = process.env.WORKFLOW_HOOKS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = path.join(hooks, 'check-lock-guard.js');

test('[r2 109 record] a second-pc.json outside a repository is refused before any task record exists; a repository fixture is not', () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pr1-r2-record-guard-')));
  try {
    const locks = path.join(root, 'locks'), state = path.join(root, 'state'), home = path.join(root, 'home');
    const notes = path.join(root, 'notes'), repo = path.join(root, 'repo');
    for (const d of [locks, state, home, notes, path.join(repo, 'tests')]) fs.mkdirSync(d, { recursive: true });
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: repo, windowsHide: true }).status, 0);
    fs.writeFileSync(path.join(repo, '.gitignore'), 'notes/\n');
    fs.mkdirSync(path.join(repo, 'notes'));
    const env = { ...process.env, SANAD_CHECK_LOCK_DIR: locks, SANAD_STATE_DIR: state, HOME: home, USERPROFILE: home, TEMP: root, TMP: root };
    const ask = (tool_name, tool_input) => {
      const run = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's-1', tool_name, tool_input, cwd: repo }),
        encoding: 'utf8', windowsHide: true, env,
      });
      assert.equal(run.status, 0, run.stderr);
      return ((run.stdout.trim() ? JSON.parse(run.stdout) : {}).hookSpecificOutput || {}).permissionDecision || 'allow';
    };
    // A notes folder with no task record yet, outside every repository: the record written first must not pass.
    assert.equal(ask('Write', { file_path: path.join(notes, 'second-pc.json'), content: '{}' }), 'deny', 'outside a repository');
    // A notes folder inside a repository that git ignores: still the record.
    assert.equal(ask('Write', { file_path: path.join(repo, 'notes', 'second-pc.json'), content: '{}' }), 'deny', 'ignored by git');
    // A fixture of the repository: edited freely.
    assert.equal(ask('Write', { file_path: path.join(repo, 'tests', 'second-pc.json'), content: '{}' }), 'allow', 'a fixture');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
