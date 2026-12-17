// code-paths.cjs: "everything but prose is code" holds inside a repository. Outside one, and for a string that
// is no file name at all, only the known code kinds count (2026-11-18: the old and the new scanner were run over
// 19 real sessions; a browser tool's input text and ~/.ssh/config had become code edits that asked for a test).
import { RUNNER_ENV } from '../../skills/gate/tests/safe-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isCodePath, isProsePath } = require('../lib/code-paths.cjs');
const slash = (p) => p.replace(/\\/g, '/');

// A real folder outside the temp folder (the temp folder has its own rule) with no repository above it. safe-env's home
// is inside the temp folder, so the folder is made in the runner's own home and removed after the test.
function homeFolder(t) {
  const dir = fs.mkdtempSync(path.join(RUNNER_ENV.HOME || os.homedir(), '.sanad-code-paths-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (let up = dir; ; up = path.dirname(up)) {
    if (fs.existsSync(path.join(up, '.git'))) return null; // the home folder is itself inside a repository: cannot test here
    if (path.dirname(up) === up) break;
  }
  return dir;
}

test('a string that is no file name is never a code file', () => {
  assert.equal(isCodePath("evaluate('document.documentElement.scrollWidth > window.innerWidth')"), false);
  assert.equal(isCodePath('window.scrollTo(0, 500); return document.title'), false);
  assert.equal(isCodePath('a=1'), false);
});

test('outside a repository only the known code kinds are code', (t) => {
  const dir = homeFolder(t);
  if (!dir) return t.skip('the home folder is inside a repository');
  const plain = path.join(dir, 'plain');
  fs.mkdirSync(plain);
  assert.equal(isCodePath(slash(path.join(plain, 'config'))), false, 'a file with no ending, such as ~/.ssh/config');
  assert.equal(isCodePath(slash(path.join(plain, 'nginx.conf'))), false, 'an unknown kind outside a repository');
  assert.equal(isCodePath(path.join(plain, 'config')), false, 'the same with backslashes');
  assert.equal(isCodePath(slash(path.join(plain, 'tool.mjs'))), true, 'a script is code wherever it is');
  assert.equal(isCodePath(slash(path.join(plain, 'App.cs'))), true);
  assert.equal(isCodePath(slash(path.join(plain, 'package.json'))), true, 'a dependency manifest is code wherever it is');
});

test('must not change: inside a repository everything but prose is code', (t) => {
  const dir = homeFolder(t);
  if (!dir) return t.skip('the home folder is inside a repository');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'conf'));
  fs.mkdirSync(path.join(repo, 'bin'));
  assert.equal(isCodePath(slash(path.join(repo, 'conf', 'nginx.conf'))), true);
  assert.equal(isCodePath(slash(path.join(repo, 'bin', 'run'))), true, 'a script with no ending');
  assert.equal(isCodePath(slash(path.join(repo, 'index.html'))), true);
  assert.equal(isCodePath(slash(path.join(repo, 'requirements.txt'))), true);
  assert.equal(isCodePath(slash(path.join(repo, 'README.md'))), false);
  assert.equal(isProsePath(slash(path.join(repo, 'README.md'))), true);
});

// 2026-12-10 (plugin PR): the user's own ~/.claude (settings, state, the installed plugin cache) is no project; a clone of
// the plugin's repository (a folder loaded with --plugin-dir) is a project like any other, so its edits are code.
test('the installed plugin under ~/.claude is no project code; a clone of the plugin repository is', (t) => {
  for (const p of ['C:/Users/example/.claude/plugins/cache/sanad/sanad/1.0.0/hooks/stop-gate.js', '/home/dev/.claude/plugins/cache/sanad/sanad/1.0.0/hooks/lib/transcript-scan.js',
    '/c/Users/example/.claude/plugins/cache/sanad/sanad/1.0.0/skills/gate/scripts/evidence.mjs', '~/.claude/settings.json', 'C:/Users/example/.claude/state/x.json',
    'C:\\Users\\example\\.claude\\plugins\\data\\sanad-sanad\\root']) assert.equal(isCodePath(p), false, p);
  const dir = homeFolder(t);
  if (!dir) return t.skip('the home folder is inside a repository');
  const clone = path.join(dir, 'sanad');
  fs.mkdirSync(path.join(clone, '.git'), { recursive: true });
  fs.mkdirSync(path.join(clone, 'hooks', 'lib'), { recursive: true });
  assert.equal(isCodePath(slash(path.join(clone, 'hooks', 'stop-gate.js'))), true);
  assert.equal(isCodePath(slash(path.join(clone, 'hooks', 'hooks.json'))), true, 'the hook list is code in the repository');
  assert.equal(isCodePath(slash(path.join(clone, 'skills', 'gate', 'SKILL.md'))), false, 'its pages are prose');
});

test('must not change: a path that cannot be judged on disk stays code, and so does a relative path', () => {
  assert.equal(isCodePath('C:/repos/example-that-does-not-exist/index.html'), true);
  assert.equal(isCodePath('C:/repos/example-that-does-not-exist/nginx.conf'), true);
  assert.equal(isCodePath('nginx.conf'), true);
  assert.equal(isCodePath('data/seed.json'), true);
  assert.equal(isCodePath('src/App.ts'), true);
  assert.equal(isCodePath('docs/guide.md'), false);
});

test('media and fonts are assets like images; archives and binaries stay code; a glob is still a file name', () => {
  for (const p of ['out/larkspur-services-ar.mp4', 'docs/demo.mov', 'public/fonts/Inter.woff2', 'assets/click.mp3', 'public/favicon.ico']) {
    assert.equal(isCodePath(p), false, p);
    assert.equal(isProsePath(p), true, p);
  }
  for (const p of ['tools/setup.zip', 'lib/vendor.jar', 'bin/tool.dll', 'public/logo.svg']) assert.equal(isCodePath(p), true, p);
  assert.equal(isCodePath('scripts/remote/*.sh'), true);
  assert.equal(isCodePath('src/file?.ts'), true);
});

// 2026-11-18: a .log file is output, never product code or product input (replay false alarm).
test('a .log file is no code, and a .log name is not touched in the nearest code kinds', () => {
  for (const p of ['gate.log', 'logs/gate.log', 'C:/repo/out/run.LOG', 'run.log.1', 'run.log.old', 'run.log.bak']) {
    assert.equal(isCodePath(p), false, p);
    assert.equal(isProsePath(p), true, p);
  }
  for (const p of ['src/app.ts', 'src/logger.ts', 'logs/config.json', 'run.log.ts', 'run.log.txt', 'run.log.1.ts', 'tests/fixtures/access.log', 'test/data/a.log', 'src/__fixtures__/x.log.1']) assert.equal(isCodePath(p), true, p);
});
