import './safe-env.mjs';
// 2026-12-22 (third review of 1.6.5): what a sync sends, and to whom.
//   - every run used one reference name; when it could not be written, the commit an earlier run had left under it was sent, and
//     no check for secrets had read that one;
//   - a clone that took the folder's place after the look got the files before anybody asked for its id again;
//   - packages that could not be installed there stopped the run, or were passed over: the work runs on this PC now.
// The second PC is a stand-in (read2-stand-in.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gitIn, newRoot, repository, standIn, windowsOnly, write } from './read2-stand-in.mjs';

const root = newRoot('r165-read3-sync-');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });
const listing = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();
/** Runs `code` once, right before the first call of `tool` is answered. */
function before(p, tool, code) {
  const fake = path.join(p.bin, 'fake.mjs'), mark = path.join(p.bin, 'before.mjs');
  write(p.bin, { 'before.mjs': code });
  fs.writeFileSync(fake, `import * as fs0 from 'node:fs';\nif (process.argv[3] === ${JSON.stringify(tool)} && fs0.existsSync(${JSON.stringify(mark)})) { await import(${JSON.stringify('file:///' + mark.replace(/\\/g, '/'))}); fs0.rmSync(${JSON.stringify(mark)}); }\n${fs.readFileSync(fake, 'utf8')}`);
}
const typeThere = (clone, commit) => { try { return gitIn(clone)('cat-file', '-t', commit); } catch { return 'not there'; } };
const boxes = (clone) => fs.readdirSync(path.dirname(clone)).filter((f) => /-in-\d+-/.test(f));

test('[1.6.5 read 3] a reference of an earlier run that cannot be written over: the checked commit is sent, never the earlier one', windowsOnly, async () => {
  const p = standIn(root), w = repository(root);
  assert.equal((await p.setup(w.repo)).code, 0);
  const clone = w.config('sanad.remoteRepo');
  // The commit an earlier run named and never sent, and the lock file a stopped git left beside that name.
  write(w.repo, { 'draft.txt': 'never checked\n' });
  w.git('add', '-A');
  const earlier = w.git('commit-tree', w.git('write-tree'), '-p', 'HEAD', '-m', 'earlier');
  w.git('rm', '-q', '--cached', 'draft.txt'); fs.rmSync(path.join(w.repo, 'draft.txt'));
  w.git('update-ref', 'refs/sanad/remote-run', earlier);
  write(w.repo, { '.git/refs/sanad/remote-run.lock': '', 'app.js': 'export const a = 2;\n' });
  w.git('commit', '-qam', 'the change');
  const r = await p.sync(w.repo);
  // The message quotes the sync; git's own `error:` line in it would be read by the proof tool as a compiler's.
  assert.equal(typeThere(clone, earlier), 'not there', r.all.replace(/\berror:/g, 'git error,'));
  assert.match(r.out, new RegExp(`^SYNCED .* ${w.git('rev-parse', 'HEAD')} tree `, 'm'), r.all);
  assert.deepEqual(w.git('for-each-ref', '--format=%(refname)', 'refs/sanad').split(/\r?\n/), ['refs/sanad/remote-run'], 'this run\'s own name is gone again');
  // No name at all can be made: nothing leaves this PC.
  const v = repository(root), q = standIn(root);
  assert.equal((await q.setup(v.repo)).code, 0);
  write(v.repo, { '.git/refs/sanad': 'in the way', 'app.js': 'export const a = 3;\n' });
  const count = q.calls().filter((c) => c[0] === 'scp').length, none = await q.sync(v.repo);
  assert.equal(none.code, 1, none.all);
  assert.match(none.out, /^FAILED: /m);
  assert.equal(q.calls().filter((c) => c[0] === 'scp').length, count);
});

test('[1.6.5 read 3] another repository that takes the clone\'s place right before the copy gets no file; the run stays on this PC', windowsOnly, async () => {
  const p = standIn(root), w = repository(root);
  assert.equal((await p.setup(w.repo)).code, 0);
  const clone = w.config('sanad.remoteRepo'), theirs = `${clone}-theirs`;
  fs.mkdirSync(theirs);
  const other = gitIn(theirs);
  other('init', '-q'); write(theirs, { 'theirs.txt': 'x\n' }); other('add', '-A'); other('commit', '-qm', 'theirs'); other('remote', 'add', 'origin', '.');
  const was = [listing(theirs), other('for-each-ref')];
  write(w.repo, { 'app.js': 'two\n' });
  before(p, 'scp', `import fs from 'node:fs';\nfs.renameSync(${JSON.stringify(clone)}, ${JSON.stringify(clone + '-moved')});\nfs.renameSync(${JSON.stringify(theirs)}, ${JSON.stringify(clone)});\n`);
  const r = await p.sync(w.repo);
  assert.equal(fs.existsSync(theirs), false, 'control: it took the place ' + r.all);
  assert.deepEqual([listing(clone), gitIn(clone)('for-each-ref')], was, r.all);
  assert.equal(r.code, 3, r.all);
  assert.match(r.out, /^NO-REMOTE: the folder .* is not the one Sanad made for this repository any more.*; run on this PC\.$/m);
  assert.deepEqual(boxes(clone), [], 'and the files that were on their way are gone');
});

test('[1.6.5 read 3] the copy into Sanad\'s own clone still brings the code and the run tools, with a look first and without one', windowsOnly, async () => {
  const p = standIn(root), w = repository(root);
  assert.equal((await p.setup(w.repo)).code, 0);
  const clone = w.config('sanad.remoteRepo');
  for (const how of ['with a look', 'without one']) {
    write(w.repo, { 'app.js': `// ${how}\n` });
    if (how === 'without one') {
      // Another sync's lock with no owner, a while old: this sync does not look first, and takes the lock over.
      const lock = path.join(p.state, 'remote-sync.lock'), old = new Date(Date.now() - 300000);
      fs.mkdirSync(lock); fs.utimesSync(lock, old, old);
      fs.rmSync(path.join(clone, '.git', 'sanad-run'), { recursive: true });
    }
    const r = await p.sync(w.repo), there = /^SYNCED [^:]+:(.+) [0-9a-f]{40} tree /m.exec(r.out);
    assert.ok(there, `${how}: ${r.all}`);
    assert.equal(fs.readFileSync(path.join(there[1], 'app.js'), 'utf8'), `// ${how}\n`);
    assert.ok(fs.existsSync(path.join(clone, '.git', 'sanad-run', 'raised-run.mjs')), how);
    assert.ok(fs.existsSync(path.join(clone, '.git', 'sanad-run', 'bound-run.mjs')), how);
    assert.equal(fs.existsSync(path.join(clone, '.git', 'sanad-run.bundle')), false, how);
    assert.deepEqual(boxes(clone), [], how);
  }
  // A copy that fails leaves nothing of it there either.
  write(w.repo, { 'app.js': 'three\n' });
  p.flag('no-copy');
  const broke = await p.sync(w.repo);
  assert.match(broke.out, /^FAILED: copy to /m, broke.all);
  assert.deepEqual(boxes(clone), []);
});

test('[1.6.5 read 3] packages that cannot be installed there: nothing is said to be synced, and the work runs on this PC with the reason', windowsOnly, async () => {
  const p = standIn(root), w = repository(root, { files: { 'src/App.csproj': '<Project/>\n', 'src/packages.lock.json': '{"version":1}\n' } });
  write(p.bin, { 'dotnet.cmd': '@if "%1"=="--version" exit /b 0\r\n@if exist "%~dp0no-packages" (echo NU1004: the lock file does not fit 1>&2 & exit /b 1)\r\n@exit /b 0\r\n' });
  assert.equal((await p.setup(w.repo)).code, 0);
  p.flag('no-packages');
  const r = await p.sync(w.repo);
  assert.doesNotMatch(r.out, /^SYNCED /m, r.all);
  assert.equal(r.code, 3, r.all);
  assert.match(r.out, /^NO-REMOTE: the packages could not be installed on .*NU1004.*; run on this PC\.$/m);
  assert.doesNotMatch(r.out, /^FAILED/m);
  p.flag('no-packages', false);
  assert.match((await p.sync(w.repo)).out, /^SYNCED /m, 'control: with packages that can be installed it goes there');
});
