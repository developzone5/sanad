// safe-env.mjs — import this first in a test file: the test then cannot touch the owner's repository, index, git config,
// hooks, Codex, session or lock folders, or the network. 2026-12-16 (Codex review PR 113, family 10, rounds 2-3): ALWAYS,
// every GIT_* variable and the runner's Codex/Claude program seams go; lock and state folders are fresh temp folders; HOME
// is a fresh temp home whose .gitconfig (also GIT_CONFIG_GLOBAL: a child that drops GIT_* still reads it) holds only a test
// identity, no signing, an empty hooks folder, local-file transport; no system config, no lazy fetch. Children inherit it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const KEEP = /^GIT_(?:CONFIG_GLOBAL|CONFIG_NOSYSTEM|NO_LAZY_FETCH)$/i;
/** env without any GIT_* variable except this file's own three. */
export function withoutGit(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !/^GIT_/i.test(k) || KEEP.test(k)));
}
/** The runner's env before this file, only for a read-only lookup of the runner's own settings (ts-parser's TypeScript). */
export const RUNNER_ENV = Object.freeze({ ...process.env });
for (const k of Object.keys(process.env)) if (/^(?:GIT_|SANAD_CODEX_|SANAD_CLAUDE_BIN$|CODEX_HOME$|XDG_CONFIG_HOME$)/i.test(k)) delete process.env[k];
/** The temp folder of this test process (absolute, even for a relative TEMP): lock, state, home and empty hooks folders. */
export const SAFE_ROOT = path.resolve(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-safe-env-')));
const home = path.join(SAFE_ROOT, 'home'), hooks = path.join(SAFE_ROOT, 'no-hooks').replace(/\\/g, '/'), config = path.join(home, '.gitconfig');
for (const d of [home, hooks]) fs.mkdirSync(d);
fs.writeFileSync(config, '[user]\n\tname = Sanad Test\n\temail = sanad-test@example.invalid\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n'
  + `[core]\n\thooksPath = "${hooks}"\n[protocol]\n\tallow = never\n[protocol "file"]\n\tallow = always\n[fetch]\n\trecurseSubmodules = false\n`);
Object.assign(process.env, { HOME: home, SANAD_CHECK_LOCK_DIR: path.join(SAFE_ROOT, 'check-locks'), SANAD_STATE_DIR: path.join(SAFE_ROOT, 'state'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_NO_LAZY_FETCH: '1' });
process.on('exit', () => { try { fs.rmSync(SAFE_ROOT, { recursive: true, force: true }); } catch { /* best effort */ } });
