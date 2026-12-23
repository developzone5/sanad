import './safe-env.mjs';
// 2026-12-22 (third review of 1.6.5): what the tool resets, cleans or deletes on the second PC is certainly its own folder.
//   - another work tree of the same clone, put in the task folder's place, lost its unfinished work;
//   - a removal that had stopped half way went on in the folder's place, and deleted what somebody had put there since;
//   - an install that failed over old packages was let through when the note of the earlier install was gone.
// The clone "there" is a real git repository in this test's own temp folder; `dotnet` is a stand-in program there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { prepare, remove, taskFolder } from '../../../scripts/remote/task-folder.mjs';
import { holds } from '../../../scripts/remote/sync-look.mjs';

const WINDOWS = process.platform === 'win32';
const slash = (p) => p.replace(/\\/g, '/');
const root = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-own-folder-'))));
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
// Every git command names its throwaway repository by its full path.
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** Before a step that may reset or clean `dir`: git's top folder there is one of this test's own temp folders. */
const inTemp = (dir) => {
  if (!fs.existsSync(path.join(dir, '.git'))) return;
  const at = slash(fs.realpathSync.native(git(dir, 'rev-parse', '--show-toplevel')));
  assert.ok(at.toLowerCase().startsWith(root.toLowerCase() + '/'), `${at} is not in this test's temp folder`);
};
const write = (dir, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
let n = 0;

/** The clone there, one task's folder made by the tool, and the tool's own calls for it. */
function clone(files = { 'a.js': 'one\n' }) {
  const project = `${root}/App${++n}`, name = 'work-abc123', folder = taskFolder(project, name);
  fs.mkdirSync(project);
  git(project, 'init', '-q'); git(project, 'config', 'core.autocrlf', 'false');
  write(project, files); git(project, 'add', '-A'); git(project, 'commit', '-qm', 'one');
  const run = (act) => { const out = []; const code = act((l) => out.push(l)); return { code, out: out.join('\n') }; };
  const record = path.join(project, '.git', 'sanad-tasks', `${name}.json`);
  const w = {
    project, folder, name, record,
    commit: () => git(project, 'rev-parse', 'HEAD'),
    saved: () => JSON.parse(read(record)),
    save: (r) => fs.writeFileSync(record, JSON.stringify(r)),
    prepare: () => run((say) => inTemp(folder) || prepare({ project, folder, name, commit: w.commit(), owner: `${root}/here`, machine: 'PC1' }, say)),
    remove: () => run((say) => remove({ project, name }, say)),
    holds: () => { try { return holds({ project, folder, name, tree: git(project, 'rev-parse', 'HEAD^{tree}') }); } catch { return ''; } },
    // Everything beside the clone that carries this task's name.
    beside: () => fs.readdirSync(root).filter((f) => f.startsWith(path.basename(folder))),
  };
  return w;
}
/** Somebody's own work tree of the same clone, in the place of the tool's one. */
function otherWorkTree(w) {
  git(w.project, 'worktree', 'remove', '--force', w.folder);
  git(w.project, 'worktree', 'add', '-q', '--detach', w.folder, w.commit());
}
const unfinished = (w) => write(w.folder, { 'a.js': 'my unfinished work\n', 'new.txt': 'not in git\n' });
const kept = (w, why) => {
  assert.equal(fs.existsSync(path.join(w.folder, 'a.js')) && read(w.folder, 'a.js'), 'my unfinished work\n', why);
  assert.equal(fs.existsSync(path.join(w.folder, 'new.txt')), true, why);
};

test('[1.6.5 read 3] another work tree of the same clone in the task folder\'s place is never reset, cleaned or removed, and is no quick answer', () => {
  const w = clone();
  assert.equal(w.prepare().code, 0);
  assert.equal(w.holds(), w.commit(), 'control: the folder the tool made');
  otherWorkTree(w);
  assert.equal(w.holds(), '', 'the same clone, commit and files, and still not the tool\'s');
  unfinished(w);
  const again = w.prepare();
  kept(w, again.out);
  assert.equal(again.code, 1, again.out);
  assert.match(again.out, /^FAILED: .* is not the work tree Sanad made there .* nothing in it was changed/m);
  const gone = w.remove();
  kept(w, gone.out);
  assert.equal(gone.code, 1, gone.out);
  assert.match(gone.out, /^FAILED: .* is not the work tree Sanad made there, so it is left as it is$/m);
});

test('[1.6.5 read 3] a folder made before the ids is still used and removed; one put there after its record is not', () => {
  const old = (w) => {
    const { id, ...r } = w.saved();
    w.save(r);
    fs.rmSync(path.join(git(w.folder, 'rev-parse', '--absolute-git-dir'), 'sanad-task-id'), { force: true });
    return r;
  };
  const w = clone();
  assert.equal(w.prepare().code, 0);
  old(w);
  // 2026-12-23 (last read of 1.6.5): a file nobody saved is no longer cleaned away there: such a folder is not certainly the tool's
  // (r165-read4-there.test.mjs). A clean one is used and gets its id; from then on it is cleaned, as before.
  const again = w.prepare();
  assert.equal(again.code, 0, again.out);
  write(w.folder, { 'left.txt': 'left by a run\n' });
  assert.equal(w.prepare().code, 0);
  assert.equal(fs.existsSync(path.join(w.folder, 'left.txt')), false, 'cleaned, as before');
  assert.equal(w.holds(), w.commit());
  old(w);
  assert.equal(w.remove().code, 0);
  assert.deepEqual(w.beside(), []);
  // The record is a minute older than the work tree that stands there now.
  const v = clone();
  assert.equal(v.prepare().code, 0);
  const r = old(v);
  otherWorkTree(v);
  v.save({ ...r, made: new Date(Date.now() - 60000).toISOString() });
  unfinished(v);
  for (const step of ['prepare', 'remove']) {
    const got = v[step]();
    kept(v, `${step}: ${got.out}`);
    assert.equal(got.code, 1, got.out);
  }
});

test('[1.6.5 read 3] after a removal that stopped half way, what somebody put in the folder\'s place is kept', () => {
  // The record says that a removal began; the tool's folder is gone, and a plain folder of somebody stands there.
  const w = clone();
  assert.equal(w.prepare().code, 0);
  git(w.project, 'worktree', 'remove', '--force', w.folder);
  w.save({ ...w.saved(), removing: true });
  unfinished(w);
  const r = w.remove();
  kept(w, r.out);
  assert.equal(r.code, 1, r.out);
  // Half way as it is now: the tool's folder has the removal's own name, and only that one goes.
  const v = clone();
  assert.equal(v.prepare().code, 0);
  const left = `${v.folder}-gone-${String(v.saved().id).slice(0, 16)}`;
  fs.renameSync(v.folder, left);
  unfinished(v);
  const ended = v.remove();
  kept(v, ended.out);
  assert.equal(ended.code, 0, ended.out);
  assert.deepEqual(v.beside(), [path.basename(v.folder)], 'the tool\'s own one is gone');
  // A new sync in between ends it too, and makes its folder again.
  const u = clone();
  assert.equal(u.prepare().code, 0);
  fs.renameSync(u.folder, `${u.folder}-gone-${String(u.saved().id).slice(0, 16)}`);
  assert.equal(u.prepare().code, 0);
  assert.deepEqual(u.beside(), [path.basename(u.folder)]);
  assert.equal(u.holds(), u.commit());
});

/** A stand-in `dotnet` first on the path; it fails while the file `fails` is beside it. */
function standInDotnet() {
  const bin = `${root}/bin${++n}`;
  fs.mkdirSync(bin);
  if (WINDOWS) write(bin, { 'dotnet.cmd': '@if "%1"=="--version" exit /b 0\r\n@if exist "%~dp0fails" (echo NU1004: the lock file does not fit 1>&2 & exit /b 1)\r\n@exit /b 0\r\n' });
  else { write(bin, { dotnet: '#!/bin/sh\n[ "$1" = "--version" ] && exit 0\n[ -f "$(dirname "$0")/fails" ] && { echo "NU1004: the lock file does not fit" >&2; exit 1; }\nexit 0\n' }); fs.chmodSync(path.join(bin, 'dotnet'), 0o755); }
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH', before = process.env[key];
  process.env[key] = bin + path.delimiter + before;
  return { fails: () => write(bin, { fails: '' }), done: () => { process.env[key] = before; } };
}

test('[1.6.5 read 3] an install that fails stops the copy also when the note of the earlier install is gone', () => {
  const tool = standInDotnet();
  try {
    const w = clone({ 'src/App.csproj': '<Project/>\n', 'src/packages.lock.json': '{"version":1}\n' });
    assert.equal(w.prepare().code, 0, 'control: an install that works');
    fs.rmSync(path.join(git(w.folder, 'rev-parse', '--absolute-git-dir'), 'sanad-installed.json'));
    write(w.project, { 'src/packages.lock.json': '{"version":2}\n' }); git(w.project, 'commit', '-qam', 'other packages');
    tool.fails();
    const r = w.prepare();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /^FAILED: .*NU1004.*nothing runs on them$/m);
    assert.match(r.out, /^NOT-INSTALLED$/m, 'the word that sends the work to the other PC');
    assert.doesNotMatch(r.out, /^TREE /m, 'no tree is named, so nothing runs there');
    assert.equal(w.holds(), '');
  } finally { tool.done(); }
});

test('[1.6.5 read 3] a pnpm or Yarn lock file with no package.json beside it asks for no install, so the copy goes on', () => {
  const w = clone({ 'a.js': '1\n', 'docs/pnpm-lock.yaml': 'x\n', 'old/yarn.lock': 'x\n' });
  const r = w.prepare();
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /pnpm|yarn/i);
});
