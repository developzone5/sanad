// v16-fixture.mjs — the repositories and folders of the 1.6.0 review tests (2026-12-15).
//
// Every folder is the test's own temporary folder, read by its real path (a temp folder with a second name, such as a
// Windows short name or macOS's /var → /private/var, broke #112 off Windows).
// 2026-12-16 (Codex review PR 114, family 42, Q26): gitEnv stripped only GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE, so an
// inherited GIT_OBJECT_DIRECTORY sent the fixture's commits into a real repository, and the fixture's own global config
// replaced safe-env's. Now safe-env.mjs, family 10's shared helper, is the first import here too: no inherited GIT_*
// variable, and git reads safe-env's global config (test identity, no signing, no hooks) and no system config. The
// fixture sets no git setting over it; each repository it makes names its own first branch and line endings.
import { withoutGit } from './safe-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const roots = [];
export function tempRoot(name) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`)));
  roots.push(dir);
  return dir;
}
export function cleanRoots() {
  for (const d of roots.splice(0)) { try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } }
}

/** The environment of every git call of these tests: safe-env's (no GIT_* but its own), no Sanad state of the owner. */
export const gitEnv = (extra = {}) => {
  const env = { ...withoutGit(process.env), ...extra };
  for (const k of Object.keys(env)) if (/^(ORCA_BOT_TOOLS_TOKEN|ORCA_AGENT_SESSION_ID|ORCA_TERMINAL_HANDLE|ORCA_USER_DATA_PATH)$/i.test(k) && !(k in extra)) delete env[k];
  return env;
};

/** A repository with a first commit. `write(files)` writes { name: text | null } (null deletes) and commits; returns the sha. */
export function makeRepo(name = 'repo', files = { 'README.md': '# app\n' }) {
  const repo = path.join(tempRoot(`v16-${name}`), 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const env = gitEnv();
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  const write = (set, message = 'change') => {
    for (const [f, text] of Object.entries(set)) {
      const p = path.join(repo, f);
      if (text === null) { fs.rmSync(p, { force: true }); continue; }
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, text);
    }
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const first = write(files, 'first');
  return { repo, git, write, first, env };
}

/** `n` lines of plain code, each different. */
export const codeText = (n, word = 'value') => Array.from({ length: n }, (_, i) => `export const ${word}${i} = ${i};`).join('\n') + '\n';
