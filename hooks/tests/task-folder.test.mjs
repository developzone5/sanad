// task-folder.mjs (2026-12-06, owner, part 2: "one folder per task on the other PC"): the name, the folder made beside the
// clone as a git worktree, its packages linked or installed, its cleaning, and its removal, with real git in a temp folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { taskName, taskFolder, taskOf, prepare, remove, stale } from '../../scripts/remote/task-folder.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'task-folder-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[core]\n\tautocrlf = false\n');
process.env.GIT_CONFIG_GLOBAL = env.GIT_CONFIG_GLOBAL;
process.env.GIT_CONFIG_NOSYSTEM = '1';
const git = (cwd, ...a) => execFileSync('git', a, { cwd, env, encoding: 'utf8', windowsHide: true }).trim();
const slash = (p) => p.replace(/\\/g, '/');
let n = 0;

// The project's clone "there": one package with a lock file and installed packages (a marker file stands for them).
function project() {
  const p = path.join(root, 'App' + (++n));
  fs.mkdirSync(path.join(p, 'web'), { recursive: true });
  git(p, 'init', '-q');
  fs.writeFileSync(path.join(p, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(p, 'web', 'package.json'), '{"name":"web","version":"1.0.0"}\n');
  fs.writeFileSync(path.join(p, 'web', 'package-lock.json'), JSON.stringify({ name: 'web', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'web', version: '1.0.0' } } }, null, 2) + '\n');
  fs.writeFileSync(path.join(p, 'web', 'a.js'), 'a\n');
  git(p, 'add', '-A'); git(p, 'commit', '-qm', 'one');
  fs.mkdirSync(path.join(p, 'web', 'node_modules'));
  fs.writeFileSync(path.join(p, 'web', 'node_modules', 'INSTALLED'), 'the project\'s packages\n');
  return { p: slash(p), head: git(p, 'rev-parse', 'HEAD') };
}
const lines = () => { const out = []; return { say: (l) => out.push(l), out }; };

test('the name: the branch, then 6 letters from the work folder; another folder or another branch is another name; the folder sits beside the clone', () => {
  const a = taskName('C:/work/one', 'feat/x y'), b = taskName('C:/work/two', 'feat/x y');
  assert.match(a, /^feat-x-y-[0-9a-f]{6}$/);
  assert.notEqual(a, b, 'two work folders on one branch name never share a folder');
  assert.equal(taskName('C:/work/one', 'feat/x y'), taskName('C:\\work\\one', 'feat/x y'), 'one folder, either slash');
  assert.match(taskName('C:/work/one', ''), /^one-[0-9a-f]{6}$/, 'a detached HEAD: the folder name');
  assert.equal(taskFolder('C:/r/App/', 'feat-x-abc123'), 'C:/r/App-sanad-feat-x-abc123');
  assert.equal(taskFolder('/srv/app', 'b-abc123'), '/srv/app-sanad-b-abc123');
  const here = path.join(root, 'here' + (++n));
  fs.mkdirSync(here); git(here, 'init', '-q'); git(here, 'checkout', '-qb', 'feat/task');
  assert.equal(taskOf(here), null, 'no test machine set: no folder');
  git(here, 'config', 'sanad.remoteHost', 'pc2'); git(here, 'config', 'sanad.remoteRepo', 'C:\\r\\App');
  const t = taskOf(here);
  assert.equal(t.host, 'pc2');
  assert.equal(t.project, 'C:/r/App');
  assert.match(t.folder, /^C:\/r\/App-sanad-feat-task-[0-9a-f]{6}$/);
  assert.equal(t.node, 'node');
});

test('prepare makes the folder beside the clone at the commit, links the packages when the lock file is the same, and names the tree', () => {
  const { p, head } = project();
  const name = 'feat-a-abc123', folder = taskFolder(p, name);
  const { say, out } = lines();
  assert.equal(prepare({ project: p, folder, name, commit: head, owner: 'C:/work/a', machine: 'PC1' }, say), 0, out.join('\n'));
  assert.match(out[0], new RegExp(`^TASK-FOLDER: made ${folder} for C:/work/a$`));
  assert.ok(out.includes("PACKAGES web: linked from the project's folder (the same lock file)"), out.join('\n'));
  assert.equal(out.find((l) => l.startsWith('TREE ')), 'TREE ' + git(p, 'rev-parse', 'HEAD^{tree}'));
  assert.equal(fs.readFileSync(path.join(folder, 'web', 'node_modules', 'INSTALLED'), 'utf8'), "the project's packages\n", 'the link reaches the project\'s packages');
  assert.ok(fs.lstatSync(path.join(folder, 'web', 'node_modules')).isSymbolicLink(), 'a link, not a copy');
  assert.equal(git(folder, 'status', '--porcelain'), '', 'the link is ignored by git: the folder is clean');
  assert.equal(git(p, 'rev-parse', 'HEAD'), head, 'the clone itself is not moved');
});

test('prepare again: the folder is cleaned and moved to the new commit; a changed lock file is installed there, once; the other folders are named', () => {
  const { p, head } = project();
  const name = 'feat-b-abc123', folder = taskFolder(p, name);
  assert.equal(prepare({ project: p, folder, name, commit: head, owner: 'C:/work/b', machine: 'PC1' }, () => {}), 0);
  fs.writeFileSync(path.join(folder, 'web', 'Leftover.js'), 'left by an earlier run\n');
  fs.writeFileSync(path.join(folder, 'web', 'a.js'), 'edited there\n');
  // The task's new code: its lock file differs from the clone's.
  const work = path.join(root, 'work' + (++n));
  git(root, 'clone', '-q', p, work);
  fs.writeFileSync(path.join(work, 'web', 'package-lock.json'), JSON.stringify({ name: 'web', version: '1.0.1', lockfileVersion: 3, requires: true, packages: { '': { name: 'web', version: '1.0.1' } } }, null, 2) + '\n');
  fs.writeFileSync(path.join(work, 'web', 'package.json'), '{"name":"web","version":"1.0.1"}\n');
  git(work, 'commit', '-qam', 'new lock');
  git(p, 'fetch', '-q', work, 'HEAD:refs/sanad/remote-run');
  const next = git(work, 'rev-parse', 'HEAD');
  // Another task's folder, for the TASK line.
  assert.equal(prepare({ project: p, folder: taskFolder(p, 'other-abc124'), name: 'other-abc124', commit: head, owner: 'C:/work/other', machine: 'PC1' }, () => {}), 0);
  const { say, out } = lines();
  assert.equal(prepare({ project: p, folder, name, commit: next, owner: 'C:/work/b', machine: 'PC1' }, say), 0, out.join('\n'));
  assert.ok(!out.some((l) => l.startsWith('TASK-FOLDER: made')), 'reused, not made again');
  assert.equal(git(folder, 'rev-parse', 'HEAD'), next);
  assert.equal(fs.existsSync(path.join(folder, 'web', 'Leftover.js')), false, 'a file an earlier run left is gone');
  assert.equal(fs.readFileSync(path.join(folder, 'web', 'a.js'), 'utf8'), 'a\n', 'a changed file is put back');
  assert.ok(out.includes('PACKAGES web: installed (its lock file differs from the project\'s folder)'), out.join('\n'));
  assert.equal(fs.lstatSync(path.join(folder, 'web', 'node_modules')).isSymbolicLink(), false, 'its own packages, not the link');
  assert.equal(fs.readFileSync(path.join(p, 'web', 'node_modules', 'INSTALLED'), 'utf8'), "the project's packages\n", 'the project\'s packages are untouched');
  assert.ok(out.includes(`TASK\tother-abc124\t${taskFolder(p, 'other-abc124')}\tC:/work/other\tPC1`), out.join('\n'));
  const again = lines();
  assert.equal(prepare({ project: p, folder, name, commit: next, owner: 'C:/work/b', machine: 'PC1' }, again.say), 0);
  assert.ok(!again.out.some((l) => l.startsWith('PACKAGES')), 'installed once: the same lock file is not installed again');
});

test('a folder with that name that the tool did not make is never cleaned; a folder that is not the task\'s own name is refused', () => {
  const { p, head } = project();
  const name = 'mine-abc123', folder = taskFolder(p, name);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'keep.txt'), 'the owner\'s file\n');
  const { say, out } = lines();
  assert.equal(prepare({ project: p, folder, name, commit: head, owner: 'C:/work/c', machine: 'PC1' }, say), 1);
  assert.match(out.join('\n'), /^FAILED: .* exists and was not made by Sanad; move or rename it there, then sync again$/m);
  assert.equal(fs.readFileSync(path.join(folder, 'keep.txt'), 'utf8'), 'the owner\'s file\n');
  const wrong = lines();
  assert.equal(prepare({ project: p, folder: p, name, commit: head, owner: 'C:/work/c', machine: 'PC1' }, wrong.say), 1, 'the clone itself is never a task folder');
  assert.match(wrong.out[0], /^FAILED: .* is not the task folder of mine-abc123$/);
});

test('remove takes the folder away, its links first: the project\'s own packages stay; a name with no record is refused', () => {
  const { p, head } = project();
  const name = 'gone-abc123', folder = taskFolder(p, name);
  assert.equal(prepare({ project: p, folder, name, commit: head, owner: 'C:/work/gone', machine: 'PC1' }, () => {}), 0);
  const { say, out } = lines();
  assert.equal(remove({ project: p, name }, say), 0, out.join('\n'));
  assert.deepEqual(out, [`REMOVED ${folder}`]);
  assert.equal(fs.existsSync(folder), false);
  assert.equal(fs.readFileSync(path.join(p, 'web', 'node_modules', 'INSTALLED'), 'utf8'), "the project's packages\n", 'the packages behind the link are kept');
  assert.doesNotMatch(git(p, 'worktree', 'list'), /gone-abc123/);
  const none = lines();
  assert.equal(remove({ project: p, name: 'never-abc999' }, none.say), 1);
  assert.deepEqual(none.out, ['FAILED: no task folder record for never-abc999']);
});

// ---- the review's fix round (2026-12-06) ----

test('npm workspaces: the packages are installed in the task folder, never linked (the clone\'s links point at the clone\'s own code)', () => {
  const p = path.join(root, 'Ws' + (++n));
  fs.mkdirSync(path.join(p, 'web', 'pkg'), { recursive: true });
  git(p, 'init', '-q');
  fs.writeFileSync(path.join(p, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(p, 'web', 'package.json'), '{"name":"web","version":"1.0.0","workspaces":["pkg"]}\n');
  fs.writeFileSync(path.join(p, 'web', 'pkg', 'package.json'), '{"name":"pkg","version":"1.0.0"}\n');
  fs.writeFileSync(path.join(p, 'web', 'package-lock.json'), JSON.stringify({ name: 'web', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: { '': { name: 'web', version: '1.0.0', workspaces: ['pkg'] }, 'node_modules/pkg': { resolved: 'pkg', link: true }, pkg: { name: 'pkg', version: '1.0.0' } } }, null, 2) + '\n');
  git(p, 'add', '-A'); git(p, 'commit', '-qm', 'one');
  fs.mkdirSync(path.join(p, 'web', 'node_modules'));
  fs.writeFileSync(path.join(p, 'web', 'node_modules', 'INSTALLED'), 'the project\'s packages\n');
  const project = slash(p), name = 'ws-abc123', folder = taskFolder(project, name);
  const { say, out } = lines();
  assert.equal(prepare({ project, folder, name, commit: git(p, 'rev-parse', 'HEAD'), owner: 'C:/work/ws', machine: 'PC1' }, say), 0, out.join('\n'));
  assert.ok(out.includes("PACKAGES web: installed (its workspace packages must be this folder's own)"), out.join('\n'));
  assert.equal(fs.lstatSync(path.join(folder, 'web', 'node_modules')).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(path.join(p, 'web', 'node_modules', 'INSTALLED'), 'utf8'), "the project's packages\n");
});

test('an install that writes files into the task folder fails the sync: no TREE, so no check runs on code no commit holds', () => {
  const { p, head } = project();
  const work = path.join(root, 'work' + (++n));
  git(root, 'clone', '-q', p, work);
  fs.writeFileSync(path.join(work, 'web', 'make-gen.js'), "require('fs').writeFileSync('gen.js', 'made by the install\\n');\n");
  fs.writeFileSync(path.join(work, 'web', 'package.json'), '{"name":"web","version":"1.0.2","scripts":{"postinstall":"node make-gen.js"}}\n');
  fs.writeFileSync(path.join(work, 'web', 'package-lock.json'), JSON.stringify({ name: 'web', version: '1.0.2', lockfileVersion: 3, requires: true, packages: { '': { name: 'web', version: '1.0.2' } } }, null, 2) + '\n');
  git(work, 'add', '-A'); git(work, 'commit', '-qm', 'postinstall');
  git(p, 'fetch', '-q', work, 'HEAD:refs/sanad/remote-run');
  const name = 'gen-abc123', folder = taskFolder(p, name);
  const { say, out } = lines();
  assert.equal(prepare({ project: p, folder, name, commit: git(work, 'rev-parse', 'HEAD'), owner: 'C:/work/gen', machine: 'PC1' }, say), 1, out.join('\n'));
  assert.ok(out.includes("FAILED: the package install changed files in the task folder (web/gen.js); the checks cannot run on the task's code there"), out.join('\n'));
  assert.ok(!out.some((l) => l.startsWith('TREE ')));
  assert.equal(head, git(p, 'rev-parse', 'HEAD'), 'the clone is not moved');
});

test('stale names a folder whose work folder here is gone, or that this work folder left for another branch; not a live one, nor another machine\'s', () => {
  const live = path.join(root, 'live' + (++n));
  fs.mkdirSync(live);
  const text = [
    'TREE abc',
    'TASK\tgone-a\tC:/r/App-sanad-gone-a\tC:/no/such/folder\tPC1',
    `TASK\tlive-b\tC:/r/App-sanad-live-b\t${slash(live)}\tPC1`,
    `TASK\told-c\tC:/r/App-sanad-old-c\t${slash(live)}\tpc1`,
    'TASK\tfar-d\tC:/r/App-sanad-far-d\tC:/no/such/folder\tPC9',
  ].join('\n');
  assert.deepEqual(stale(text, { top: live, name: 'live-b', machine: 'PC1' }), [
    'gone-a\tits work folder C:/no/such/folder is gone',
    `old-c\tits work folder ${slash(live)} is on another branch now`,
  ]);
});
