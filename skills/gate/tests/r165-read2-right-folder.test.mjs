import './safe-env.mjs';
// 2026-12-22 (review of 1.6.5): is the folder on the second PC the right one, with this code and these packages in it?
//   - a record names a folder; another repository put in its place was reset and cleaned, or removed, as if it were the tool's;
//   - a changed file marked assume-unchanged or skip-worktree stayed there and no look named it;
//   - a frozen install that failed left the packages of the lock file before it, and the tests ran on those; the quick answer
//     of a sync looked at npm's packages only.
// The clone "there" is a real git repository in this test's own temp folder; `dotnet` is a stand-in program there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { prepare, remove, taskFolder } from '../../../scripts/remote/task-folder.mjs';
import { holds } from '../../../scripts/remote/sync-look.mjs';
import { lookAt } from '../scripts/bound-run.mjs';

const WINDOWS = process.platform === 'win32';
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-right-'))));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
// Every git command names its throwaway repository by its full path.
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** Before a step that resets or cleans `dir`: git's top folder there is one of this test's own temp folders. */
const inTemp = (dir) => {
  if (!fs.existsSync(dir)) return;
  const at = slash(fs.realpathSync.native(git(dir, 'rev-parse', '--show-toplevel')));
  assert.ok(at.toLowerCase().startsWith(root.toLowerCase() + '/'), `${at} is not in this test's temp folder`);
};
const write = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
let n = 0;

/** The clone there, one task's folder made by the tool, and the tool's own calls for it. */
function clone(files = { 'a.js': 'one\n', 'b.js': 'two\n' }) {
  const project = `${root}/App${++n}`, name = 'work-abc123', folder = taskFolder(project, name);
  fs.mkdirSync(project);
  git(project, 'init', '-q'); git(project, 'config', 'core.autocrlf', 'false');
  write(project, files); git(project, 'add', '-A'); git(project, 'commit', '-qm', 'one');
  const run = (act) => { const out = []; return { code: act((l) => out.push(l)), out }; };
  const w = {
    project, folder, name,
    commit: () => git(project, 'rev-parse', 'HEAD'),
    tree: () => git(project, 'rev-parse', 'HEAD^{tree}'),
    prepare: () => run((say) => inTemp(folder) || prepare({ project, folder, name, commit: w.commit(), owner: `${root}/here`, machine: 'PC1' }, say)),
    remove: () => run((say) => remove({ project, name }, say)),
    holds: () => { try { return holds({ project, folder, name, tree: w.tree() }); } catch { return ''; } },
  };
  return w;
}

// ---- another repository in the folder's place ----

/** Unfinished work of another repository, at the path the record names. */
function otherRepository(w) {
  fs.renameSync(w.folder, `${w.folder}-moved`);
  fs.mkdirSync(w.folder);
  git(w.folder, 'init', '-q'); git(w.folder, 'config', 'core.autocrlf', 'false');
  write(w.folder, { 'mine.txt': 'saved\n' }); git(w.folder, 'add', '-A'); git(w.folder, 'commit', '-qm', 'mine');
  write(w.folder, { 'mine.txt': 'my unfinished work\n', 'new.txt': 'not in git\n' });
}
const untouched = (w) => { assert.equal(read(w.folder, 'mine.txt'), 'my unfinished work\n'); assert.equal(fs.existsSync(path.join(w.folder, 'new.txt')), true); };

test('[review of 1.6.5] another repository in the place of the task folder is never reset, cleaned or removed, and one line says so', () => {
  const w = clone();
  assert.equal(w.prepare().code, 0);
  otherRepository(w);
  const again = w.prepare();
  untouched(w);
  assert.equal(again.code, 1, again.out.join('\n'));
  assert.match(again.out.join('\n'), /^FAILED: .* is not the work tree Sanad made there .* nothing in it was changed/m);
  const gone = w.remove();
  untouched(w);
  assert.equal(gone.code, 1, gone.out.join('\n'));
  assert.match(gone.out.join('\n'), /^FAILED: .* is not the work tree Sanad made there, so it is left as it is$/m);
});

test('[review of 1.6.5] another repository with the very same code is not the task folder for the quick answer either', () => {
  const w = clone();
  w.prepare();
  assert.equal(w.holds(), w.commit(), 'the folder the tool made');
  fs.renameSync(w.folder, `${w.folder}-moved`);
  git(root, 'clone', '-q', w.project, w.folder);
  assert.equal(git(w.folder, 'rev-parse', 'HEAD^{tree}'), w.tree());
  assert.equal(w.holds(), '');
});

test('[review of 1.6.5] a plain folder inside another repository never lets that repository be reset', () => {
  // The clone itself lies inside a bigger repository: git, asked in a folder with no .git, answers for the bigger one.
  const outer = `${root}/outer${++n}`;
  fs.mkdirSync(outer);
  git(outer, 'init', '-q'); git(outer, 'config', 'core.autocrlf', 'false');
  write(outer, { 'notes.txt': 'saved\n' }); git(outer, 'add', '-A'); git(outer, 'commit', '-qm', 'outer');
  const project = `${outer}/App`, name = 'work-abc123', folder = taskFolder(project, name);
  fs.mkdirSync(project);
  git(project, 'init', '-q'); write(project, { 'a.js': 'one\n' }); git(project, 'add', '-A'); git(project, 'commit', '-qm', 'one');
  const go = () => inTemp(folder) || prepare({ project, folder, name, commit: git(project, 'rev-parse', 'HEAD'), owner: root, machine: 'PC1' }, () => {});
  assert.equal(go(), 0);
  fs.rmSync(path.join(folder, '.git'));
  write(outer, { 'notes.txt': 'unfinished\n' });
  const code = go();
  assert.equal(read(outer, 'notes.txt'), 'unfinished\n');
  assert.equal(code, 1);
});

test('[review of 1.6.5] the folder the tool made is still used again and removed, also after a removal that stopped half way', () => {
  const w = clone();
  assert.equal(w.prepare().code, 0);
  write(w.folder, { 'a.js': 'left by a run\n', 'left.txt': 'x\n' });
  assert.equal(w.prepare().code, 0);
  assert.equal(read(w.folder, 'a.js'), 'one\n');
  assert.equal(fs.existsSync(path.join(w.folder, 'left.txt')), false);
  assert.equal(w.remove().code, 0);
  assert.equal(fs.existsSync(w.folder), false);
  // Half way. 2026-12-22 (third review of 1.6.5): a removal moves the folder to a name of its own first and goes on there only
  // (it went on in the folder's place, whatever stood there); the record says that it was the tool's.
  w.prepare();
  const record = path.join(w.project, '.git', 'sanad-tasks', `${w.name}.json`), r = JSON.parse(read(record));
  const left = `${w.folder}-gone-${String(r.id).slice(0, 16)}`;
  fs.renameSync(w.folder, left);
  fs.writeFileSync(record, JSON.stringify({ ...r, moved: true }));
  // 2026-12-23 (last read of 1.6.5): the word in the record is not enough any more; the folder holds the removal's own mark.
  write(left, { [`.sanad-gone-${r.id}`]: '' });
  fs.rmSync(path.join(left, '.git'));
  assert.equal(w.remove().code, 0);
  assert.deepEqual([fs.existsSync(w.folder), fs.existsSync(left), fs.existsSync(record)], [false, false, false]);
});

// ---- a change that git's status does not name ----

test('[review of 1.6.5] a changed file marked assume-unchanged or skip-worktree is named by the look, and the copy step puts it back', () => {
  for (const mark of ['--assume-unchanged', '--skip-worktree']) {
    const w = clone();
    w.prepare();
    assert.deepEqual(lookAt(w.folder), { tree: w.tree(), dirty: '' }, 'clean at first');
    git(w.folder, 'update-index', mark, 'a.js');
    write(w.folder, { 'a.js': 'other code\n' });
    assert.equal(git(w.folder, 'status', '--porcelain'), '', 'git itself says nothing');
    assert.match(String(lookAt(w.folder).dirty), /a\.js/, mark + ': the look before and after a run');
    assert.equal(w.holds(), '', mark + ': the quick answer');
    assert.equal(w.prepare().code, 0);
    assert.equal(read(w.folder, 'a.js'), 'one\n', mark + ': after the copy step');
    assert.equal(lookAt(w.folder).dirty, '');
    assert.equal(w.holds(), w.commit());
  }
});

// ---- the packages of another lock file ----

/** A stand-in `dotnet` first on the path; it fails while the file `fails` is beside it. */
function standInDotnet() {
  const bin = `${root}/bin${++n}`;
  fs.mkdirSync(bin);
  if (WINDOWS) write(bin, { 'dotnet.cmd': '@if "%1"=="--version" exit /b 0\r\n@if exist "%~dp0fails" (echo NU1004: the lock file does not fit 1>&2 & exit /b 1)\r\n@exit /b 0\r\n' });
  else { write(bin, { dotnet: '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\n[ -f "$(dirname "$0")/fails" ] && { echo "NU1004: the lock file does not fit" >&2; exit 1; }\nexit 0\n' }); fs.chmodSync(path.join(bin, 'dotnet'), 0o755); }
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH', before = process.env[key];
  process.env[key] = bin + path.delimiter + before;
  return { fails: (on) => (on ? write(bin, { fails: '' }) : fs.rmSync(path.join(bin, 'fails'), { force: true })), done: () => { process.env[key] = before; } };
}
const withLock = (text) => ({ 'src/App.csproj': '<Project/>\n', 'src/packages.lock.json': text });

// 2026-12-22 (third review of 1.6.5): with no note of an earlier install the run went on without the packages, also when old ones lay
// there. A failed install stops the copy each time now, and its last line sends the work to the other PC.
test('[review of 1.6.5] an install that fails stops the copy, over the packages of another lock file and with none before it', () => {
  const tool = standInDotnet();
  try {
    const w = clone(withLock('{"version":1}\n'));
    tool.fails(true);
    const first = w.prepare();
    assert.equal(first.code, 1, first.out.join('\n'));
    assert.match(first.out.join('\n'), /^FAILED: dotnet restore --locked-mode in src: .*NU1004/m);
    assert.equal(w.holds(), '', 'packages that were not installed are no quick answer');
    tool.fails(false);
    const good = w.prepare();
    assert.match(good.out.join('\n'), /^PACKAGES src: installed from packages\.lock\.json/m);
    assert.equal(w.holds(), w.commit(), 'everything is there now: the quick answer');
    write(w.project, withLock('{"version":2}\n')); git(w.project, 'commit', '-qam', 'other packages');
    tool.fails(true);
    for (const time of ['the first copy', 'the copy after it']) {
      const r = w.prepare();
      assert.equal(r.code, 1, `${time}: ${r.out.join('\n')}`);
      assert.match(r.out.join('\n'), /^FAILED: .*NU1004.*nothing runs on them$/m);
      assert.doesNotMatch(r.out.join('\n'), /^TREE /m, 'no tree is named, so nothing runs there');
      assert.equal(w.holds(), '');
      if (time === 'the first copy') continue;
      tool.fails(false);
      assert.equal(w.prepare().code, 0, 'an install that works makes it whole again');
      assert.equal(w.holds(), w.commit());
    }
  } finally { tool.done(); }
});

test('[review of 1.6.5] the quick answer needs the word of the copy step for pnpm, Yarn and .NET packages too', () => {
  for (const lock of ['pnpm-lock.yaml', 'web/yarn.lock', 'src/packages.lock.json']) {
    // Beside a package-lock.json (npm's own folder) the tool installs nothing from the other file; only the note is asked here.
    const w = clone({ 'a.js': '1\n', [lock]: 'x\n' });
    git(w.project, 'worktree', 'add', '-q', '--detach', w.folder);
    // 2026-12-22 (third review of 1.6.5): the record and the work tree hold the same id; the quick answer asks for it.
    const id = 'a1'.repeat(16), own = git(w.folder, 'rev-parse', '--absolute-git-dir');
    write(w.project, { [`.git/sanad-tasks/${w.name}.json`]: JSON.stringify({ folder: w.folder, id }) });
    write(own, { 'sanad-task-id': id + '\n' });
    assert.equal(w.holds(), '', lock);
    write(own, { 'sanad-installed.json': JSON.stringify({ ':ready': { tree: w.tree(), modules: ['web/node_modules'] } }) });
    assert.equal(w.holds(), '', lock + ': its node_modules is gone');
    fs.mkdirSync(path.join(w.folder, 'web', 'node_modules'), { recursive: true });
    assert.equal(w.holds(), w.commit(), lock);
  }
});
