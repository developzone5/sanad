// 2026-12-22 (third read of 1.6.5): a timer folder is named by the minute and the repository. The timer the hooks start at a
// code edit (lib/timer-idle.cjs autoStart) went into the folder a task's start had made in that minute in another session.
import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { requestStart } from '../../skills/gate/scripts/sanad-timer.mjs';

const { autoStart } = createRequire(import.meta.url)('../lib/timer-idle.cjs');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-hook-timer-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('a timer the hooks start leaves the timer a task\'s start made in the same minute alone', () => {
  const repo = path.join(root, 'shop'), log = path.join(root, '.claude', 'projects', 'p', 'editor.jsonl'), now = new Date('2026-12-22T10:00:30.000Z');
  for (const d of [repo, path.dirname(log)]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(log, '');
  const git = spawnSync('git', ['-C', repo, 'init', '-q'], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(git.status, 0, git.stderr);
  const edit = { session_id: 'editor', transcript_path: log, cwd: repo, tool_name: 'Edit', tool_input: { file_path: path.join(repo, 'a.cs') } };
  for (const notes of ['', path.join(root, 'notes')]) {   // made by `request`, and by `start`
    process.env.SANAD_STATE_DIR = path.join(root, notes ? 'state-start' : 'state-request');
    process.env.CLAUDE_CODE_SESSION_ID = 'task';
    const task = requestStart(now, { repo, notes }).dir, before = fs.readFileSync(path.join(task, 'timer.tsv'), 'utf8');
    const mine = autoStart(edit, now, { isCode: (f) => f.endsWith('.cs') });
    assert.ok(mine, 'the hooks started a timer');
    assert.notEqual(mine, task);
    assert.equal(fs.readFileSync(path.join(task, 'timer.tsv'), 'utf8'), before);
  }
});
