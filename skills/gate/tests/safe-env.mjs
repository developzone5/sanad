// safe-env.mjs — import this first in a test file: the test then cannot write into a real repository, git index or
// session folder. 2026-12-16 (Codex review of PR 113, family 10): a fixture that inherits GIT_DIR, GIT_WORK_TREE,
// GIT_INDEX_FILE or GIT_OBJECT_DIRECTORY (a suite run from a git hook) sent its `git init`, `add` and `commit` into the
// owner's repository; a fixture that ran evidence.mjs took its lock in the real ~/.claude/state/check-locks.
// On import: every GIT_* variable leaves process.env (a test's own GIT_CONFIG_GLOBAL / GIT_CONFIG_NOSYSTEM stay), and the
// lock and state folders point into one temp folder of this test process. Child processes inherit the clean env.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KEEP = /^GIT_CONFIG_(?:GLOBAL|NOSYSTEM)$/i;

/** env without any GIT_* variable except the test's own global-config pair. */
export function withoutGit(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !/^GIT_/i.test(k) || KEEP.test(k)));
}

for (const k of Object.keys(process.env)) if (/^GIT_/i.test(k) && !KEEP.test(k)) delete process.env[k];

/** The temp folder that holds this test process's lock and state folders. */
export const SAFE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-safe-env-'));
if (!process.env.SANAD_CHECK_LOCK_DIR) process.env.SANAD_CHECK_LOCK_DIR = path.join(SAFE_ROOT, 'check-locks');
if (!process.env.SANAD_STATE_DIR) process.env.SANAD_STATE_DIR = path.join(SAFE_ROOT, 'state');
process.on('exit', () => { try { fs.rmSync(SAFE_ROOT, { recursive: true, force: true }); } catch { /* best effort */ } });
