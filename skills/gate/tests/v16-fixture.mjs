// v16-fixture.mjs — the repositories and folders of the 1.6.0 review tests (2026-12-15).
//
// Every folder is the test's own temporary folder, read by its real path (a temp folder with a second name, such as a
// Windows short name or macOS's /var → /private/var, broke #112 off Windows). git runs with the test's own global config
// and no system config, so no machine setting (safe.directory, a hook path, an identity) changes what the tests see.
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

const base = tempRoot('v16-git-home');
const globalFile = path.join(base, 'gitconfig');
fs.writeFileSync(globalFile, '[user]\n\tname = Fixture\n\temail = fixture@invalid\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n');
// The tools under test run git in this process too (size-check.mjs, review-level.mjs): the same config for them.
process.env.GIT_CONFIG_GLOBAL = globalFile;
process.env.GIT_CONFIG_NOSYSTEM = '1';
/** The environment of every git call of these tests: their own global config, no system config, no Sanad state of the owner. */
export const gitEnv = (extra = {}) => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: globalFile, GIT_CONFIG_NOSYSTEM: '1', ...extra };
  for (const k of Object.keys(env)) if (/^(ORCA_BOT_TOOLS_TOKEN|ORCA_AGENT_SESSION_ID|ORCA_TERMINAL_HANDLE|ORCA_USER_DATA_PATH|GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE)$/i.test(k) && !(k in extra)) delete env[k];
  return env;
};

/** A repository with a first commit. `write(files)` writes { name: text | null } (null deletes) and commits; returns the sha. */
export function makeRepo(name = 'repo', files = { 'README.md': '# app\n' }) {
  const repo = path.join(tempRoot(`v16-${name}`), 'repo');
  fs.mkdirSync(repo, { recursive: true });
  const env = gitEnv();
  const git = (...a) => execFileSync('git', a, { cwd: repo, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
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
