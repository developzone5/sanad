import './safe-env.mjs';
// 2026-12-23 (last read of 1.6.5): what happens on the second PC.
//   - a work tree that somebody moved into the place of a folder made before the ids was taken as the tool's own, and reset;
//   - a removal that was tried again deleted what somebody had put under the removal's own name since;
//   - a sync filled and removed a folder that already had the name of its transfer folder;
//   - two tests of one title counted as one, so a failure nothing explained was replaced by the run on this PC;
//   - the lock file of a pnpm workspace with no package.json at its top was passed over, and old packages stayed.
// The clone "there" is a git repository in this test's own temp folder; ssh, scp and pnpm are stand-in programs there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { prepare, remove, taskFolder } from '../../../scripts/remote/task-folder.mjs';
import { missingThere } from '../../../scripts/remote/second-pc-run.mjs';
import { specFor } from '../scripts/specs.mjs';
import { gitIn, newRoot, repository, standIn, windowsOnly, write } from './read2-stand-in.mjs';

const WINDOWS = process.platform === 'win32';
const root = newRoot('r165-read4-there-').replace(/\\/g, '/');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left to the temp cleaner */ } });
const git = (dir, ...a) => gitIn(path.resolve(dir))(...a);
const read = (...p) => { try { return fs.readFileSync(path.join(...p), 'utf8'); } catch { return 'not there'; } };
let n = 0;

/** The clone there, one task's folder of it, and the tool's own calls. */
function clone(files = { 'a.js': 'one\n' }) {
  const project = `${root}/App${++n}`, name = 'work-abc123', folder = taskFolder(project, name), record = `${project}/.git/sanad-tasks/${name}.json`;
  fs.mkdirSync(project);
  git(project, 'init', '-q'); git(project, 'config', 'core.autocrlf', 'false'); git(project, 'config', 'user.name', 'There'); git(project, 'config', 'user.email', 'there@example.invalid');
  write(project, files); git(project, 'add', '-A'); git(project, 'commit', '-qm', 'one');
  const run = (act) => { const out = []; const code = act((l) => out.push(l)); return { code, out: out.join('\n') }; };
  return {
    project, folder, name,
    saved: () => JSON.parse(read(record)), save: (r) => fs.writeFileSync(record, JSON.stringify(r)),
    prepare: () => run((say) => prepare({ project, folder, name, commit: git(project, 'rev-parse', 'HEAD'), owner: `${root}/here`, machine: 'PC1' }, say)),
    remove: () => run((say) => remove({ project, name }, say)),
  };
}
/** The folder and its record as a Sanad from before the ids left them. */
function beforeIds(w) {
  const { id, ...r } = w.saved();
  fs.rmSync(path.join(git(w.folder, 'rev-parse', '--absolute-git-dir'), 'sanad-task-id'), { force: true });
  w.save({ ...r, made: new Date(Date.now() + 1000).toISOString() });
}
const LEFT = /^FAILED: .* was made before Sanad marked its folders, .* nothing in it was changed; rename or delete it there$/m;

test('[1.6.5 read 4] a work tree moved into the place of a folder made before the ids is never taken as the tool\'s own', () => {
  for (const unfinished of [true, false]) {
    const w = clone();
    assert.equal(w.prepare().code, 0);
    git(w.project, 'worktree', 'remove', '--force', w.folder);
    // Made by somebody, under another name, right before the record was written; then moved here.
    git(w.project, 'worktree', 'add', '-q', '--detach', `${root}/mine${n}`, 'HEAD');
    git(w.project, 'worktree', 'move', `${root}/mine${n}`, w.folder);
    const { id, ...r } = w.saved();
    w.save({ ...r, made: new Date(Date.now() + 1000).toISOString() });
    if (unfinished) write(w.folder, { 'a.js': 'my unfinished work\n' });
    const got = w.prepare();
    assert.equal(read(w.folder, 'a.js'), unfinished ? 'my unfinished work\n' : 'one\n', got.out);
    assert.equal(w.saved().id, undefined, `it was taken as the tool's: ${got.out}`);
    assert.equal(got.code, 1, got.out);
    assert.match(got.out, LEFT);
    assert.match(got.out, /^NOT-INSTALLED$/m, 'the word that sends the work to the other PC');
    assert.equal(w.remove().code, 1);
    assert.ok(fs.existsSync(path.join(w.folder, 'a.js')), 'never removed either');
  }
});

test('[1.6.5 read 4] a folder made before the ids that holds a change, a new file, a hidden change, a branch or a commit of its own is left as it is; a clean one is used', () => {
  for (const [why, change, kept] of [
    ['a changed file', (f) => write(f, { 'a.js': 'mine\n' }), (f) => read(f, 'a.js') === 'mine\n'],
    ['a new file', (f) => write(f, { 'new.txt': 'mine\n' }), (f) => read(f, 'new.txt') === 'mine\n'],
    ['a change git does not name', (f) => { git(f, 'update-index', '--assume-unchanged', 'a.js'); write(f, { 'a.js': 'mine\n' }); }, (f) => read(f, 'a.js') === 'mine\n'],
    ['a branch', (f) => git(f, 'checkout', '-q', '-b', 'mine'), (f) => git(f, 'symbolic-ref', '--short', 'HEAD') === 'mine'],
    ['a commit made there', (f) => { write(f, { 'a.js': 'mine\n' }); git(f, 'commit', '-qam', 'mine'); }, (f) => read(f, 'a.js') === 'mine\n'],
  ]) {
    const w = clone();
    assert.equal(w.prepare().code, 0);
    beforeIds(w);
    change(w.folder);
    for (const step of ['prepare', 'remove']) {
      const got = w[step]();
      assert.ok(fs.existsSync(w.folder) && kept(w.folder), `${why}, ${step}: ${got.out}`);
      assert.equal(got.code, 1, `${why}, ${step}: ${got.out}`);
    }
  }
  const w = clone();
  assert.equal(w.prepare().code, 0);
  assert.equal(w.prepare().code, 0);
  beforeIds(w);
  const again = w.prepare();
  assert.equal(again.code, 0, again.out);
  assert.match(String(w.saved().id), /^[0-9a-f]{32}$/);
  beforeIds(w);
  assert.equal(w.remove().code, 0);
  assert.equal(fs.existsSync(w.folder), false);
});

test('[1.6.5 read 4] such a folder there: the sync leaves it, and the work runs on this PC with one line', windowsOnly, async () => {
  const p = standIn(root), w = repository(root);
  assert.equal((await p.setup(w.repo)).code, 0);
  const first = await p.sync(w.repo), there = /^SYNCED [^:]+:(.+) [0-9a-f]{40} tree /m.exec(first.out)?.[1];
  assert.ok(there, first.all);
  const records = path.join(w.config('sanad.remoteRepo'), '.git', 'sanad-tasks'), record = path.join(records, fs.readdirSync(records)[0]);
  const { id, ...r } = JSON.parse(read(record));
  fs.writeFileSync(record, JSON.stringify(r));
  write(there, { 'app.js': 'my unfinished work\n' });
  const got = await p.sync(w.repo);
  assert.equal(read(there, 'app.js'), 'my unfinished work\n', got.all);
  assert.equal(got.code, 3, got.all);
  assert.equal((got.out.match(/^NO-REMOTE: .* was made before Sanad marked its folders, .*; run on this PC\.$/gm) || []).length, 1, got.all);
});

/** A removal that stops half way: the first file it cannot delete is `name`. */
function stopsAt(name, act) {
  const real = fs.rmSync;
  fs.rmSync = (p, o) => {
    const at = path.basename(String(p));
    if (at === name) throw Object.assign(new Error('open'), { code: 'EBUSY' });
    if (/-gone-/.test(at) && fs.existsSync(path.join(String(p), name))) { real(path.join(String(p), '.git'), { force: true }); throw Object.assign(new Error('open'), { code: 'EBUSY' }); }
    return real(p, o);
  };
  try { return act(); } finally { fs.rmSync = real; }
}

test('[1.6.5 read 4] a removal tried again deletes only what the first one moved there, never what somebody put in its place', () => {
  for (const replaced of [false, true]) {
    const w = clone();
    assert.equal(w.prepare().code, 0);
    const left = `${w.folder}-gone-${w.saved().id.slice(0, 16)}`;
    const first = stopsAt('a.js', () => w.remove());
    assert.equal(first.code, 1, first.out);
    assert.match(first.out, /^FAILED: .* could not be removed \(a file there is open\); what is left of it is in /m);
    assert.equal(read(left, 'a.js'), 'one\n', 'control: it stopped half way');
    if (replaced) { fs.rmSync(left, { recursive: true }); write(left, { 'mine.txt': 'my work\n' }); }
    const again = w.remove();
    if (!replaced) {
      assert.equal(again.code, 0, again.out);
      assert.equal(fs.existsSync(left), false);
      continue;
    }
    assert.equal(read(left, 'mine.txt'), 'my work\n', again.out);
    assert.equal(again.code, 1, again.out);
    assert.match(again.out, /^FAILED: .* is not what the removal of .* left there, so it is left as it is$/m);
    // A new sync makes the task's folder and leaves that one too.
    const made = w.prepare();
    assert.equal(made.code, 0, made.out);
    assert.equal(read(left, 'mine.txt'), 'my work\n', made.out);
  }
});

test('[1.6.5 read 4] a folder that already has the name of the transfer folder is neither filled nor removed', windowsOnly, async () => {
  const p = standIn(root), w = repository(root);
  assert.equal((await p.setup(w.repo)).code, 0);
  const near = path.dirname(w.config('sanad.remoteRepo')), fake = path.join(p.bin, 'fake.mjs');
  // Somebody's folder of that very name, there from right before the first line that names it.
  fs.writeFileSync(fake, `import * as fs1 from 'node:fs';\nconst its = /([^\\\\/":]+-in-\\d+-\\d+)/.exec(process.argv.at(-1));\nif (its) { const at = ${JSON.stringify(near.replace(/\\/g, '/') + '/')} + its[1]; if (!fs1.existsSync(at)) { fs1.mkdirSync(at); fs1.writeFileSync(at + '/mine.txt', 'my work'); } }\n${read(fake)}`);
  write(w.repo, { 'app.js': 'two\n' });
  const r = await p.sync(w.repo), names = fs.readdirSync(near).filter((f) => /-in-\d+-\d+$/.test(f));
  assert.equal(names.length, 1, `somebody's folder is gone: ${r.all}`);
  assert.deepEqual(fs.readdirSync(path.join(near, names[0])), ['mine.txt'], r.all);
  assert.equal(r.code, 1, r.all);
  assert.match(r.out, /^FAILED: copy to .*: no new folder for it could be made there$/m);
});

// ---- a failure there that the missing thing does not explain ----
const HOST = 'pc2', THERE = 'C:/r/App-sanad-x';
const only = repository(root, { files: { 'a.js': '1\n', '.gitignore': '.env\n' } }).repo;
write(only, { '.env': 'SHOP_DB_URL=x\n' });
const spec = { ...specFor({ words: ['node', 'a.js'], cwd: only, top: only, outputRoot: root, machine: { host: HOST, repo: THERE } }), here: { executable: 'node', args: ['a.js'], cwd: only } };
async function asked(log) {
  const stdout = path.join(root, `out${++n}.log`), said = [];
  fs.writeFileSync(stdout, log);
  const answer = await missingThere(spec, { status: 'failed', nativeExitCode: 1, reason: null, remote: { host: HOST, repo: THERE }, stdout, stderr: '' }, { asks: () => ({ code: 0, out: 'NOT-THERE\r\n' }), listens: async () => false, say: (l) => said.push(l) });
  return { answer, said };
}
const NOT_SET = 'Error: SHOP_DB_URL is not set', FETCH = 'TypeError: fetch failed';
const node = (...reasons) => `▶ cart\n  ✖ loads (1ms)\n✖ cart (2ms)\n▶ shop\n  ✖ loads (1ms)\n✖ shop (2ms)\nℹ tests ${reasons.length}\nℹ fail ${reasons.length}\n\n✖ failing tests:\n\n${reasons.map((why, i) => `test at x.test.mjs:${i + 4}:3\n✖ loads (1ms)\n  ${why}\n      at TestContext.<anonymous> (file:///C:/r/x.test.mjs:${i + 4}:9)\n\ntest at x.test.mjs:${i + 3}:1\n✖ ${['cart', 'shop'][i]} (2ms)\n  '1 subtest failed'\n`).join('\n')}`;
const vitest = (...reasons) => ` ❯ src/shop.test.ts (2 tests | 2 failed) 5ms\n   × loads 3ms\n   × loads 3ms\n\n⎯⎯⎯ Failed Tests 2 ⎯⎯⎯\n\n${reasons.map((why, i) => ` FAIL  src/shop.test.ts > ${['cart', 'shop'][i]} > loads\n${why}\n ❯ src/shop.ts:3:9\n`).join('\n')}\n Test Files  1 failed (1)\n      Tests  2 failed (2)\n`;
const jest = (...reasons) => `${reasons.map((why, i) => `FAIL src/${['cart', 'shop'][i]}.test.js\n  ● loads\n\n    ${why}\n\n      at url (src/shop.js:3:9)\n`).join('\n')}\nTest Suites: 2 failed, 2 total\nTests:       2 failed, 2 total\n`;
const dotnet = (...reasons) => reasons.map((why) => `  Failed Shop.Tests.Loads [12 ms]\n  Error Message:\n   ${why}\n  Stack Trace:\n     at Shop.Loads() in C:\\x.cs:line 3\n\nFailed!  - Failed:     1, Passed:     0, Skipped:     0, Total:     1, Duration: 12 ms\n`).join('\n');

test('[1.6.5 read 4] two tests of one title are two failures: one that nothing explains keeps the failure there', async () => {
  for (const [why, log] of Object.entries({
    'node, two groups': node(NOT_SET, FETCH),
    'node, the other way round': node(FETCH, NOT_SET),
    'vitest, two groups': vitest(NOT_SET, FETCH),
    'jest, two files': jest(NOT_SET, FETCH),
    'dotnet, two target frameworks': dotnet('SHOP_DB_URL is not set', 'no such cart'),
    'node, two runs in one output': `✖ loads (1ms)\nℹ fail 1\n✖ failing tests:\n✖ loads (1ms)\n  ${FETCH}\n✖ loads (1ms)\nℹ fail 1\n✖ failing tests:\n✖ loads (1ms)\n  ${NOT_SET}\n`,
    'fewer tests named than the runner counted': `✖ loads (1ms)\n✖ failing tests:\n✖ loads (1ms)\n  ${NOT_SET}\nℹ fail 2\n`,
    'a count with no names': `${NOT_SET}\n# fail 2\n`,
  })) {
    const r = await asked(log);
    assert.equal(r.answer, '', why);
    assert.equal(r.said.length, 1, `${why}: ${r.said.join('\n')}`);
    assert.match(r.said[0], /^SECOND PC: the failure on pc2 stays the result\. .*that does not explain every failure in it/, why);
  }
});

test('[1.6.5 read 4] two tests of one title that both need the missing thing still send the check here', async () => {
  const shared = `   × cart > loads 3ms\n     → SHOP_DB_URL is not set\n   × shop > loads 3ms\n     → SHOP_DB_URL is not set\n\n FAIL  src/shop.test.ts > cart > loads\n FAIL  src/shop.test.ts > shop > loads\n${NOT_SET}\n ❯ src/shop.ts:3:9\n\n      Tests  2 failed (2)\n`;
  for (const [why, log] of Object.entries({
    node: node(NOT_SET, NOT_SET), vitest: vitest(NOT_SET, NOT_SET), jest: jest(NOT_SET, NOT_SET), dotnet: dotnet('SHOP_DB_URL is not set', 'SHOP_DB_URL is not set'), 'vitest, one error under two names': shared,
    mocha: `  1) loads\n\n  0 passing (3ms)\n  1 failing\n\n  1) loads:\n     ${NOT_SET}\n      at Context.<anonymous> (test/a.js:3:9)\n`,
  })) {
    const r = await asked(log);
    assert.equal(r.answer, `.env is not on ${HOST} (an env file is never copied)`, `${why}: ${r.said.join('\n')}`);
  }
  // The names under each other share a reason only where their own lines say so too.
  assert.equal((await asked(shared.replace('     → SHOP_DB_URL is not set\n', ''))).answer, '');
});

// ---- the packages of a workspace ----
/** A stand-in `pnpm` first on the path: it writes each install down, and fails while the file `fails` is beside it. Its `yarn` never works. */
function standInPnpm() {
  const bin = `${root}/bin${++n}`;
  fs.mkdirSync(bin);
  write(bin, WINDOWS ? { 'yarn.cmd': '@exit /b 1\r\n' } : { yarn: '#!/bin/sh\nexit 1\n' });
  if (!WINDOWS) fs.chmodSync(path.join(bin, 'yarn'), 0o755);
  if (WINDOWS) write(bin, { 'pnpm.cmd': '@if "%1"=="--version" exit /b 0\r\n@if exist "%~dp0fails" (echo ERR_PNPM_OUTDATED_LOCKFILE 1>&2 & exit /b 1)\r\n@echo %*>>"%~dp0log"\r\n@if not exist node_modules mkdir node_modules\r\n@exit /b 0\r\n' });
  else { write(bin, { pnpm: '#!/bin/sh\nd=$(dirname "$0")\n[ "$1" = "--version" ] && exit 0\n[ -f "$d/fails" ] && { echo ERR_PNPM_OUTDATED_LOCKFILE >&2; exit 1; }\necho "$*" >> "$d/log"\nmkdir -p node_modules\n' }); fs.chmodSync(path.join(bin, 'pnpm'), 0o755); }
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH', before = process.env[key];
  process.env[key] = bin + path.delimiter + before;
  return { installs: () => read(bin, 'log').split(/\r?\n/).filter((l) => /^install /.test(l)).length, fails: () => write(bin, { fails: '' }), done: () => { process.env[key] = before; } };
}

test('[1.6.5 read 4] the lock file of a pnpm workspace with no package.json at its top asks for its install, and a failed one sends the work to this PC', () => {
  const tool = standInPnpm();
  try {
    for (const top of [{ 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n' }, {}]) {
      const w = clone({ '.gitignore': 'node_modules\n', 'pnpm-lock.yaml': 'one\n', 'packages/a/package.json': '{"name":"a"}\n', ...top }), at = tool.installs();
      const change = (files) => { write(w.project, files); git(w.project, 'commit', '-qam', 'other packages'); };
      const first = w.prepare();
      assert.match(first.out, /^PACKAGES \.: installed from pnpm-lock\.yaml/m, first.out);
      assert.equal(first.code, 0, first.out);
      assert.equal(w.prepare().code, 0);
      assert.equal(tool.installs() - at, 1, 'installed once for one lock file');
      change({ 'pnpm-lock.yaml': 'two\n' });
      assert.equal(w.prepare().code, 0);
      assert.equal(tool.installs() - at, 2, 'another lock file');
      change({ 'packages/a/package.json': '{"name":"a","dependencies":{"b":"1"}}\n' });
      assert.equal(w.prepare().code, 0);
      assert.equal(tool.installs() - at, 3, 'a package of it changed: pnpm itself says whether the lock file still fits');
    }
    const w = clone({ '.gitignore': 'node_modules\n', 'pnpm-lock.yaml': 'one\n', 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n', 'packages/a/package.json': '{"name":"a"}\n' });
    tool.fails();
    const r = w.prepare();
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /^NOT-INSTALLED$/m);
    assert.doesNotMatch(r.out, /^TREE /m);
    // A lock file above a package that has a lock file of its own asks for nothing.
    const own = clone({ '.gitignore': 'node_modules\n', 'pnpm-lock.yaml': 'old\n', 'web/package.json': '{"name":"web"}\n', 'web/yarn.lock': 'x\n', 'docs/a.md': 'x\n' });
    const other = own.prepare();
    assert.match(other.out, /^FAILED: yarn install /m, 'control: the nearer lock file is asked');
    assert.doesNotMatch(other.out, /pnpm/);
  } finally { tool.done(); }
});
