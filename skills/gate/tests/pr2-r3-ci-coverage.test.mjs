// 2026-12-13 (Codex re-check r2 of PR 110: finding 4): a local receipt counts for the suite only when it ran in the
// suite's own folder, with the suite's own program.
// 2026-12-13 (owner, CI answer): the CI reader is gone, and with it this file's tests of it (findings 2, 3, 5, 6 and 7):
// whether CI runs the suite is the owner's saved answer now (pr2-r6-ci-answer.test.mjs).
import './safe-env.mjs';
import './neutral-git-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as sanad from '../scripts/sanad.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr2-r3-ci-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
process.env.SANAD_STATE_DIR = path.join(root, 'state');
const gitIn = (repo, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let cases = 0;
// A repository with these files (path → text), committed on `base`.
function repoWith(files) {
  const repo = path.join(root, 'case-' + (++cases));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    fs.writeFileSync(path.join(repo, name), text);
  }
  gitIn(repo, 'init', '-q', '-b', 'base');
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  return repo;
}
const PY = { 'api/a.py': '\n', 'web/b.py': '\n' };

// A task whose suite is `mark`, with a clean tree, and a passing receipt of `executable` run in `cwd` (repository-relative).
async function suiteReceiptCounts(mark, executable, cwd, files = PY) {
  const repo = repoWith(files);
  const notes = path.join(root, 'notes-' + cases), receipts = path.join(root, 'receipts-' + cases);
  const out = [];
  const status = await sanad.main(['start', '--repo', repo, '--notes', notes, '--base', 'base', '--suite', mark, '--receipts', receipts], (l) => out.push(l));
  assert.equal(status, 0, out.join('\n'));
  const tree = gitIn(repo, 'rev-parse', 'HEAD^{tree}');
  const words = sanad.markWords(mark);
  fs.mkdirSync(path.join(receipts, 'check-1'), { recursive: true });
  fs.writeFileSync(path.join(receipts, 'check-1', 'metadata.json'), JSON.stringify({ runId: 'run-1', status: 'passed', executable, args: words.slice(1), cwd: fs.realpathSync.native(path.join(repo, cwd)), source: { treeBefore: tree, treeAfter: tree } }));
  const f = sanad.readFacts({ repo, notes });
  return Boolean(f.suite.receipt);
}

// 2026-12-14 (PR #112, macOS and Windows CI): the control below failed where the temp folder has a second name (/var is
// /private/var on macOS; RUNNER~1 on Windows): the receipt keeps the real folder, the task the name it was given, and the
// program named by a path was compared by those names. Here the repository is reached through a folder link on every system.
test('[r8 110] the suite\'s own program counts when the repository is reached through a folder link', () => {
  const real = repoWith({ 'tools/check': '\n', 'docs/check': '\n', 'web/b.py': '\n' });
  const link = path.join(root, 'link-' + cases);
  fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  const none = { sides: [] };
  const ran = (executable, cwd) => ({ executable, args: [], cwd: fs.realpathSync.native(cwd) });
  // Positive control: the task names the real folder.
  assert.equal(sanad.ranSuite(ran('./tools/check', real), './tools/check', real, none), true, 'real folder');
  // The finding: the task names the link, the receipt the real folder.
  assert.equal(sanad.ranSuite(ran('./tools/check', real), './tools/check', link, none), true, 'through the link');
  assert.equal(sanad.ranSuite(ran('./docs/check', real), './tools/check', link, none), false, 'another program, through the link');
  assert.equal(sanad.ranSuite(ran('./tools/check', path.join(real, 'web')), './tools/check', link, none), false, 'another folder, through the link');
  // The printed run command: a saved spec of the suite counts the same way.
  const dir = path.join(root, 'specs-' + cases);
  fs.mkdirSync(dir, { recursive: true });
  // (Not named suite.json: with no spec found, the line suggests writing one by that name.)
  fs.writeFileSync(path.join(dir, 'saved.json'), JSON.stringify({ executable: './tools/check', args: [], cwd: fs.realpathSync.native(real) }));
  assert.match(sanad.suiteRunCommand([dir], './tools/check', real), /saved\.json/, 'real folder');
  assert.match(sanad.suiteRunCommand([dir], './tools/check', link), /saved\.json/, 'through the link');
  assert.doesNotMatch(sanad.suiteRunCommand([dir], './docs/check', link), /saved\.json/, 'another program, through the link');
});

// Codex re-check r11 of the fix above: the program's whole path decides, not its folder alone.
test('[r11 110] through a link: a program named by its whole linked path counts; a `..` from a linked folder is another file', () => {
  const real = repoWith({ 'tools/check': '\n', 'packages/app/a.py': '\n', 'packages/tools/check': '\n' });
  const link = path.join(root, 'link-' + cases);
  fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  const none = { sides: [] };
  const ran = (executable, cwd) => ({ executable, args: [], cwd: fs.realpathSync.native(cwd) });
  // Positive control: `..` with no link: the same file.
  const app = path.join(real, 'packages', 'app');
  assert.equal(sanad.ranSuite(ran('../tools/check', app), '../tools/check', app, none), true, '.. in the real folder');
  // F2: the program by its whole path through the link, run in the real folder: the same file.
  assert.equal(sanad.ranSuite(ran(path.join(link, 'tools', 'check'), real), './tools/check', link, none), true, 'whole linked path');
  assert.equal(sanad.ranSuite(ran(path.join(link, 'docs', 'check'), real), './tools/check', link, none), false, 'another whole linked path');
  // F1: a folder link app → packages/app: `..` from the link is the repository's tools/, from the real folder packages/tools/.
  const appLink = path.join(real, 'app');
  fs.symlinkSync(app, appLink, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(sanad.ranSuite(ran('../tools/check', app), '../tools/check', appLink, none), false, '.. from a linked folder');
  const dir = path.join(root, 'specs-' + cases);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'saved.json'), JSON.stringify({ executable: '../tools/check', args: [], cwd: fs.realpathSync.native(app) }));
  assert.match(sanad.suiteRunCommand([dir], '../tools/check', app), /saved\.json/, '.. in the real folder');
  assert.doesNotMatch(sanad.suiteRunCommand([dir], '../tools/check', appLink), /saved\.json/, '.. from a linked folder');
});

test('[r3 110 F4] a receipt of the suite counts only from the suite\'s folder and with the suite\'s own program', async () => {
  // Through the task's facts: the receipt the gate reads for the suite.
  assert.equal(await suiteReceiptCounts('pytest', 'pytest', 'web'), false, 'the root pytest suite run under web/');
  assert.equal(await suiteReceiptCounts('./tools/check', './docs/check', '', { 'tools/check': '\n', 'docs/check': '\n' }), false, './docs/check for ./tools/check');
  // The same rule (ranSuite, which the gate's trusted reading uses too), on folders of a plain repository.
  const top = repoWith({ 'tools/check': '\n', 'docs/check': '\n', 'package.json': '{}\n', 'web/b.py': '\n' });
  const none = { sides: [] };
  const local = (executable, args, cwd) => ({ executable, args, cwd: fs.realpathSync.native(path.join(top, cwd)) });
  assert.equal(sanad.ranSuite(local('./docs/check', [], ''), './tools/check', top, none), false, './docs/check for ./tools/check');
  assert.equal(sanad.ranSuite(local('check', [], ''), './tools/check', top, none), false, 'a bare check found on PATH');
  assert.equal(sanad.ranSuite(local('npm', ['test'], 'web'), 'npm test', top, none), false, 'npm test under web/, the package.json at the top');
  // The test machine: the folder of its line's cd, the program as written.
  const remote = (line) => ({ executable: 'ssh', args: ['-o', 'BatchMode=yes', 'pc', line], remote: { repo: '/srv/repo', treeBefore: 't1', treeAfter: 't1' }, source: { treeBefore: 't1', treeAfter: 't1' } });
  assert.equal(sanad.ranSuite(remote('cd /srv/repo/web && pytest'), 'pytest', top, none), false, 'remote, under web/');
  assert.equal(sanad.ranSuite(remote('cd /srv/repo && ./docs/check'), './tools/check', top, none), false, 'remote, another program');
  // Control: the suite run where it runs, by its own program.
  assert.equal(await suiteReceiptCounts('pytest', 'pytest', ''), true, 'pytest at the top');
  assert.equal(sanad.ranSuite(local('./tools/check', [], ''), './tools/check', top, none), true, './tools/check');
  assert.equal(sanad.ranSuite(local('tools/check.cmd', [], ''), './tools/check', top, none), true, 'tools/check.cmd, written another way');
  assert.equal(sanad.ranSuite(local('npm', ['test'], ''), 'npm test', top, none), true, 'npm test at the top');
  assert.equal(sanad.ranSuite(local(process.execPath, ['--test'], ''), 'node --test', top, none), true, 'node by its full path, as sanad.node writes it');
  assert.equal(sanad.ranSuite(remote('cd /srv/repo && pytest'), 'pytest', top, none), true, 'remote, at the top');
  assert.equal(sanad.ranSuite(remote('cd /srv/repo && ./tools/check'), './tools/check', top, none), true, 'remote, the same program');
});
