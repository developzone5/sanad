import './safe-env.mjs';
// 2026-12-16 (Codex review PR 114, family 42: P21, Q26): a 1.6.0 test inherited the runner's git settings. The fixture's
// gitEnv stripped only GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE, so an inherited GIT_OBJECT_DIRECTORY sent the fixture's
// commits into a real repository's objects (Q26); the second-PC bot test copied process.env with every GIT_* in it (P21);
// and the tools under test ran git with process.env as it came. The rule is family 10's: one shared helper, safe-env.mjs,
// is the FIRST import of every v16 test file and of v16-fixture.mjs, and the fixture sets no global config of its own over
// it. Here (1) every v16 file is read for that first import, and (2) a child process that imports only the fixture runs
// under a poisoned environment (a real repository, index, object folder, global config with a live hook and signing on, a
// command-line config and a template with a live hook, all decoys in this test's own temp folder): none may be used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..', '..');
const slash = (p) => p.replace(/\\/g, '/');

test('family 42: safe-env.mjs is the first import of every v16 test file and of the v16 fixture', () => {
  const folders = [['skills/gate/tests', './'], ['hooks/tests', '../../skills/gate/tests/']];
  let seen = 0;
  for (const [folder, rel] of folders) {
    const want = new RegExp(`^import (?:\\{[^}]*\\} from )?'${rel.replace(/[.]/g, '\\.')}safe-env\\.mjs';$`);
    for (const f of fs.readdirSync(path.join(ROOT, folder)).filter((n) => /^v16-.*\.test\.mjs$|^v16-fixture\.mjs$/.test(n))) {
      const first = fs.readFileSync(path.join(ROOT, folder, f), 'utf8').split(/\r?\n/).find((l) => /^import\b/.test(l));
      assert.match(String(first), want, `${folder}/${f}: the first import is safe-env.mjs`);
      seen++;
    }
  }
  assert.ok(seen >= 7, `every v16 file was read (${seen})`);
});

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'v16-fix-fixture-git-')));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const files = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

test('family 42: under a poisoned git environment the fixture writes only into its own repository, runs no hook, signs nothing', () => {
  // The owner's "real" repository: one commit, a staged index, its object folder.
  const decoy = path.join(root, 'decoy');
  fs.mkdirSync(decoy);
  git(decoy, 'init', '-q');
  fs.writeFileSync(path.join(decoy, 'keep.txt'), 'owner\n');
  git(decoy, 'add', 'keep.txt');
  const noHooks = path.join(root, 'no-hooks');
  fs.mkdirSync(noHooks);
  git(decoy, '-c', 'user.name=o', '-c', 'user.email=o@example.invalid', '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${slash(noHooks)}`, 'commit', '-q', '-m', 'owner');
  const gitDir = path.join(decoy, '.git'), objects = path.join(gitDir, 'objects'), index = path.join(gitDir, 'index');
  const headBefore = git(decoy, 'rev-parse', 'HEAD'), indexBefore = fs.readFileSync(index), objectsBefore = files(objects);

  // The owner's global config (a live pre-commit hook, signing on with a signer that does not exist) and a template folder
  // whose live hook `git init` would copy into the new repository.
  const hookRan = path.join(root, 'owner-hook-ran'), templateRan = path.join(root, 'template-hook-ran');
  const ownerHooks = path.join(root, 'owner-hooks'), template = path.join(root, 'template');
  fs.mkdirSync(ownerHooks);
  fs.mkdirSync(path.join(template, 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(ownerHooks, 'pre-commit'), `#!/bin/sh\necho ran > "${slash(hookRan)}"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(template, 'hooks', 'pre-commit'), `#!/bin/sh\necho ran > "${slash(templateRan)}"\n`, { mode: 0o755 });
  const ownerConfig = path.join(root, 'owner.gitconfig');
  fs.writeFileSync(ownerConfig, `[user]\n\tname = Owner Real\n\temail = owner@example.invalid\n[core]\n\thooksPath = "${slash(ownerHooks)}"\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = "${slash(path.join(root, 'no-such-signer'))}"\n`);

  const fixture = pathToFileURL(path.join(here, 'v16-fixture.mjs')).href;
  const child = path.join(root, 'child.mjs');
  fs.writeFileSync(child, `import { makeRepo, gitEnv, cleanRoots } from ${JSON.stringify(fixture)};
import { spawnSync } from 'node:child_process';
const out = { vars: Object.keys(gitEnv()).filter((k) => /^GIT_/i.test(k)).sort(), global: gitEnv().GIT_CONFIG_GLOBAL };
try {
  const r = makeRepo('poison');
  out.sha = r.write({ 'a.txt': 'a\\n' });
  out.dir = r.git('rev-parse', '--absolute-git-dir');
  out.repo = r.repo;
  out.name = r.git('log', '-1', '--format=%an');
  // A tool under test runs git with process.env as it is (review-level.mjs, size-check.mjs).
  out.toolTop = String(spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: r.repo, encoding: 'utf8', windowsHide: true }).stdout).trim();
} catch (e) { out.error = String(e.stderr || e.message); }
cleanRoots();
console.log(JSON.stringify(out));
`);
  const env = { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: decoy, GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects,
    GIT_CONFIG_GLOBAL: ownerConfig, GIT_CONFIG_NOSYSTEM: '0', GIT_CONFIG: ownerConfig, GIT_TEMPLATE_DIR: template,
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: slash(ownerHooks),
    GIT_CONFIG_PARAMETERS: `'commit.gpgsign'='true'` };
  const r = spawnSync(process.execPath, [child], { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());

  for (const k of out.vars) assert.match(k, /^GIT_(?:CONFIG_GLOBAL|CONFIG_NOSYSTEM|NO_LAZY_FETCH)$/, `${k} is not passed to git`);
  assert.notEqual(slash(String(out.global)), slash(ownerConfig), 'the owner\'s global config is not read');
  assert.equal(out.error, undefined, 'the fixture commits without the owner\'s config');
  assert.equal(slash(out.dir), slash(path.join(out.repo, '.git')), 'the fixture\'s git folder is its own');
  assert.equal(slash(out.toolTop), slash(out.repo), 'a tool under test sees the fixture\'s repository, not the owner\'s');
  assert.notEqual(out.name, 'Owner Real', 'the commit does not carry the owner\'s identity');
  assert.equal(fs.existsSync(hookRan), false, 'the owner\'s pre-commit hook did not run');
  assert.equal(fs.existsSync(templateRan), false, 'the template\'s hook was not copied and run');
  assert.equal(git(decoy, 'rev-parse', 'HEAD'), headBefore, 'the real repository has no new commit');
  assert.deepEqual(fs.readFileSync(index), indexBefore, 'the real index is unchanged');
  assert.deepEqual(files(objects), objectsBefore, 'nothing was written into the real object folder');
});
