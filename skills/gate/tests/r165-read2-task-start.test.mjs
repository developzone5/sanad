import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (second review of 1.6.5): what a task's start saves about itself. The timer (a relative state folder, a copied
// timer-dir.txt), the forms and the first save under one lock, and the work tree's pointer of two folders that differ only
// in letter case. Everything is written under this test's own temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { paths, setTaskDir, taskDirOf, writeTask } from '../scripts/notes-dir.mjs';
import { readRecord, writeEntry } from '../scripts/proof-record.mjs';
import { taskDir } from '../scripts/sanad.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-start-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const FORMS = ['before-now.md', 'plan-short.md', 'plan.md', 'promises.md', 'rests-on.md'];
// Every git command names its temp repository by its full path (git -C), never by the folder it happens to run in.
const gitIn = (repo, ...args) => {
  assert.ok(path.isAbsolute(repo) && path.resolve(repo).startsWith(root + path.sep), `${repo} is not in this test's temp folder`);
  const r = spawnSync('git', ['-C', repo, ...args], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
function repoAt(repo) {
  fs.mkdirSync(repo, { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'base');
  fs.writeFileSync(path.join(repo, 'a.mjs'), 'export const a = 1;\n');
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  return repo;
}
let cases = 0;
// A box with a repository, a state folder, and the tools run in it as a session would (`state`: SANAD_STATE_DIR as given).
function box({ state, sid = 'r165-read2' } = {}) {
  const dir = path.join(root, `case-${++cases}`);
  const repo = repoAt(path.join(dir, 'shop'));
  const env = { ...process.env, SANAD_STATE_DIR: state || path.join(dir, 'state'), CLAUDE_CODE_SESSION_ID: sid };
  const tool = (name, args, more = {}) => spawnSync(process.execPath, [path.join(scripts, name), ...args], { cwd: dir, encoding: 'utf8', env: { ...env, ...more }, windowsHide: true });
  const startArgs = (notes) => ['start', '--repo', repo, '--notes', notes, '--base', 'base', '--engine', 'claude'];
  const start = (notes, more) => tool('sanad.mjs', startArgs(notes), more);
  const timer = (...args) => tool('sanad-timer.mjs', args);
  return { dir, repo, env, start, startArgs, timer, notes: (name) => path.join(dir, name), saved: (notes) => fs.readFileSync(path.join(notes, 'timer-dir.txt'), 'utf8').trim() };
}
const ok = (r) => { assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
const steps = (timerDir) => fs.readFileSync(path.join(timerDir, 'timer.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t').slice(1).join(' '));

test('[timer] with a relative state folder, start saves a full timer path and `end --notes` ends that timer', () => {
  const b = box({ state: '.state' }), notes = b.notes('notes');
  ok(b.start(notes));
  const saved = b.saved(notes);
  assert.ok(path.isAbsolute(saved), `the saved timer path is ${saved}`);
  ok(b.timer('end', '--notes', notes));
  assert.ok(!fs.existsSync(path.join(notes, 'timer.tsv')), 'no second timer in the notes folder');
  assert.equal(steps(saved).at(-1), 'step end');
});

test('[timer] a relative path an older version saved is read as the timer of that name in the state folder', () => {
  const b = box({ state: '.state' }), notes = b.notes('notes');
  const timer = path.join(b.dir, '.state', 'timers', '2026-12-21T1000-shop');
  fs.mkdirSync(timer, { recursive: true });
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(timer, 'timer.tsv'), '2026-12-21T10:00:00.000Z\tstep\tcode\n');
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), path.join('.state', 'timers', '2026-12-21T1000-shop') + '\n');
  ok(b.timer('mark', '--notes', notes, 'proof'));
  assert.deepEqual(steps(timer), ['step code', 'step proof']);
  assert.ok(!fs.existsSync(path.join(notes, 'timer.tsv')));
});

test('[timer] ending a task whose timer-dir.txt is a copy leaves the other task\'s timer running', () => {
  const b = box(), mine = b.notes('notes-b'), copy = b.notes('notes-a');
  ok(b.start(mine));
  const timer = b.saved(mine), before = steps(timer);
  const active = path.join(b.env.SANAD_STATE_DIR, 'sanad-timer-active-r165-read2');
  fs.mkdirSync(copy);
  fs.copyFileSync(path.join(mine, 'timer-dir.txt'), path.join(copy, 'timer-dir.txt'));
  const out = ok(b.timer('end', '--notes', copy));
  assert.deepEqual(steps(timer), before, 'the other task\'s marks are as they were');
  assert.equal(fs.readFileSync(active, 'utf8').trim(), timer, 'and its timer is still the active one');
  assert.match(out, /names the timer of another task/);
  // The start of the copy's own task gives it a timer of its own, in the same minute and session too.
  ok(b.start(copy));
  assert.notEqual(b.saved(copy), timer);
  // The task's own end still ends its own timer, and a notes folder that was moved keeps its timer.
  const moved = b.notes('notes-moved');
  fs.renameSync(mine, moved);
  ok(b.timer('end', '--notes', moved));
  assert.equal(steps(timer).at(-1), 'step end');
});

test('[timer] a timer an older version saved, with no record of its task, is still not touched through a copy', () => {
  const b = box(), mine = b.notes('notes-b'), copy = b.notes('notes-a');
  ok(b.start(mine));
  const timer = b.saved(mine), before = steps(timer);
  fs.rmSync(path.join(timer, 'notes-dir.txt'), { force: true });
  fs.mkdirSync(copy);
  fs.copyFileSync(path.join(mine, 'timer-dir.txt'), path.join(copy, 'timer-dir.txt'));
  ok(b.timer('end', '--notes', copy));
  assert.deepEqual(steps(timer), before);
  ok(b.timer('mark', '--notes', mine, 'code'));
  assert.deepEqual(steps(timer), [...before, 'step code'], 'the task itself still marks it');
});

test('[timer] a saved path that is no timer of the state folder is refused, and nothing is written there', () => {
  const b = box(), notes = b.notes('notes'), other = b.notes('some-folder');
  fs.mkdirSync(notes);
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(notes, 'timer-dir.txt'), other + '\n');
  const r = b.timer('mark', '--notes', notes, 'code');
  assert.deepEqual(fs.readdirSync(other), [], 'nothing is written in a folder that is no timer');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /is no timer of this state folder .*nothing was written/);
});

test('[forms] a start refused for a damaged task.json of no known task writes no form', () => {
  const b = box(), notes = b.notes('notes');
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, 'task.json'), '{ "version": 1, "repo":');
  const r = b.start(notes);
  assert.notEqual(r.status, 0, r.stdout);
  assert.deepEqual(fs.readdirSync(notes), ['task.json']);
  // With this work tree's own pointer naming the folder the record is this task's: kept aside, and the forms are written.
  process.env.SANAD_STATE_DIR = b.env.SANAD_STATE_DIR;
  setTaskDir(b.repo, notes);
  ok(b.start(notes));
  assert.deepEqual(FORMS.filter((f) => !fs.existsSync(path.join(notes, f))), []);
  assert.ok(fs.existsSync(path.join(notes, 'task.unreadable-1.json')));
});

test('[forms] two starts at once, one failing on a form: every form is there after the other has saved the task', async () => {
  const b = box(), notes = b.notes('notes'), flag = path.join(b.dir, 'writing'), done = path.join(b.dir, 'done');
  // The first start stops at its third form until the second has ended (or waits long enough for a lock), then fails.
  const preload = path.join(b.dir, 'full-disk.mjs');
  fs.writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const real = fs.writeFileSync, cell = new Int32Array(new SharedArrayBuffer(4));
fs.writeFileSync = (file, text, ...rest) => {
  if (text !== '# What this change rests on\\n') return real(file, text, ...rest);
  real(${JSON.stringify(flag)}, '');
  // 4 seconds by the clock (200 waits of 20 ms took over 10 s on GitHub's Mac: past notes-dir.mjs STUCK_MS the lock is taken from its holder).
  for (const end = Date.now() + 4000; Date.now() < end && !fs.existsSync(${JSON.stringify(done)});) Atomics.wait(cell, 0, 0, 20);
  throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
};
syncBuiltinESMExports();
`);
  const run = (...node) => new Promise((resolve) => {
    const c = spawn(process.execPath, [...node, path.join(scripts, 'sanad.mjs'), ...b.startArgs(notes)], { cwd: b.dir, env: b.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', (status) => resolve({ status, out }));
  });
  let firstEnded = false;
  const first = run('--import', pathToFileURL(preload).href).then((r) => { firstEnded = true; return r; });
  while (!fs.existsSync(flag) && !firstEnded) await new Promise((r) => setTimeout(r, 10));
  const second = await run();
  fs.writeFileSync(done, '');
  const failed = await first;
  assert.notEqual(failed.status, 0, failed.out);
  assert.match(failed.out, /ENOSPC/);
  assert.equal(second.status, 0, second.out);
  assert.deepEqual(FORMS.filter((f) => !fs.existsSync(path.join(notes, f))), [], 'a form is missing though startedAt is saved');
  assert.ok(JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8')).startedAt);
});

test('[forms] a start that finds the task saved meanwhile keeps its start time and writes no form again', () => {
  const b = box(), notes = b.notes('notes');
  process.env.SANAD_STATE_DIR = b.env.SANAD_STATE_DIR;
  const at = '2026-12-21T10:00:00.000Z';
  writeTask(notes, { repo: b.repo, startedAt: at });
  const seen = [];
  const saved = writeTask(notes, { repo: b.repo }, { onOwned: (before) => { seen.push(before && before.startedAt); return { startedAt: before.startedAt }; } });
  assert.deepEqual([seen, saved.startedAt], [[at], at]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8')).startedAt, at);
  ok(b.start(notes));
  assert.deepEqual(FORMS.filter((f) => fs.existsSync(path.join(notes, f))), []);
});

test('[sides] two starts at once, each with its own side: both sides are saved, and the ticket the other start gave', async () => {
  const b = box(), notes = b.notes('notes'), flag = path.join(b.dir, 'read'), go = path.join(b.dir, 'go');
  ok(b.start(notes));
  // The first start waits, after it has read task.json and before it saves, until the second has ended.
  const preload = path.join(b.dir, 'wait.mjs');
  fs.writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const real = fs.readFileSync, cell = new Int32Array(new SharedArrayBuffer(4));
let read = false;
fs.readFileSync = (file, ...rest) => {
  const got = real(file, ...rest);
  if (!read && String(file).endsWith('task.json')) {
    read = true;
    fs.writeFileSync(${JSON.stringify(flag)}, '');
    for (let i = 0; i < 3000 && !fs.existsSync(${JSON.stringify(go)}); i++) Atomics.wait(cell, 0, 0, 20);
  }
  return got;
};
syncBuiltinESMExports();
`);
  const ticket = path.join(b.dir, 'ticket.md');
  fs.writeFileSync(ticket, 'The page shows two.\n');
  const run = (node, more, words) => new Promise((resolve) => {
    const c = spawn(process.execPath, [...node, path.join(scripts, 'sanad.mjs'), ...b.startArgs(notes), ...more, '--', ...words], { cwd: b.dir, env: b.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', (status) => resolve({ status, out }));
  });
  let ended = false;
  const first = run(['--import', pathToFileURL(preload).href], ['--side', 'server'], ['node', '--test', 'server.test.mjs']).then((r) => { ended = true; return r; });
  while (!fs.existsSync(flag) && !ended) await new Promise((r) => setTimeout(r, 10));
  const second = await run([], ['--side', 'page', '--ticket', ticket], ['node', '--test', 'page.test.mjs']);
  fs.writeFileSync(go, '');
  const late = await first;
  assert.deepEqual([second.status, late.status], [0, 0], second.out + late.out);
  const saved = JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8'));
  assert.deepEqual(saved.sides.map((s) => s.name), ['page', 'server']);
  assert.equal(saved.ticket, ticket);
});

// The pointer's name on a system whose file names keep their case. `as(platform, fn)`: this process says it runs there.
const as = (platform, fn) => {
  const was = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...was, value: platform });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', was); }
};
const slash = (p) => p.replace(/\\/g, '/');
const pointer = (text) => path.join(process.env.SANAD_STATE_DIR, 'sanad-task', crypto.createHash('sha1').update(text).digest('hex').slice(0, 16) + '.json');
function tree(name) {
  const dir = path.join(root, `tree-${++cases}`);
  process.env.SANAD_STATE_DIR = path.join(dir, 'state');
  fs.mkdirSync(path.join(dir, 'state', 'sanad-task'), { recursive: true });
  const repo = repoAt(path.join(dir, name));
  const notes = path.join(dir, 'notes');
  fs.mkdirSync(notes);
  return { dir, repo, notes, real: slash(repo), old: pointer(slash(repo).toLowerCase()) };
}
const pointerOf = (t, repo) => JSON.stringify({ version: 1, top: t.real.toLowerCase(), repo, notes: t.notes, at: '2026-12-20T08:00:00.000Z' });

test('[pointer] where file names keep their case, the pointer\'s name is not the folded one; on Windows it is as before', () => {
  const t = tree('CaseTree');
  as('linux', () => setTaskDir(t.repo, t.notes));
  assert.equal(fs.existsSync(t.old), false, 'the pointer is written under the name both spellings share');
  assert.equal(as('linux', () => taskDirOf(t.repo)), t.notes);
  as('win32', () => setTaskDir(t.repo, t.notes));
  assert.equal(fs.existsSync(t.old), true);
});

test('[pointer] an older pointer under the folded name is followed only when its repo is this very tree', () => {
  const t = tree('CaseTree'), other = repoAt(path.join(t.dir, 'other'));
  fs.writeFileSync(t.old, pointerOf(t, t.repo));
  assert.equal(as('linux', () => taskDirOf(t.repo)), t.notes, 'its own older pointer is still found');
  assert.equal(as('linux', () => taskDir(t.repo)), t.notes);
  fs.writeFileSync(t.old, pointerOf(t, other));
  assert.equal(as('linux', () => taskDirOf(t.repo)), '', 'the pointer of the tree with the other spelling');
  assert.equal(as('linux', () => taskDir(t.repo)), '');
  // A notes folder whose record names that other tree under the same folded top is not this tree's either.
  fs.writeFileSync(paths(t.notes).task, JSON.stringify({ version: 1, repo: other, top: t.real.toLowerCase(), base: '', branch: '', startedAt: '2026-12-20T08:00:00.000Z', sides: [] }));
  as('linux', () => assert.throws(() => writeTask(t.notes, { repo: t.repo }), (e) => e.code === 'other-task'));
});

test('[proof record] where file names keep their case, a proof in the tree with the other spelling takes nothing from this tree\'s record', () => {
  const t = tree('CaseTree'), other = repoAt(path.join(t.dir, 'other'));
  const older = path.join(process.env.SANAD_STATE_DIR, 'proof', path.basename(t.old));
  fs.mkdirSync(path.dirname(older), { recursive: true });
  const save = (top) => fs.writeFileSync(older, JSON.stringify({ top, entries: { theirs: { ok: true } } }));
  // The older record under the folded name was last written by the other tree: this tree has no proof there.
  save(other);
  assert.equal(as('linux', () => readRecord(t.repo)), null, 'the other tree\'s proof is read as this tree\'s');
  as('linux', () => writeEntry(t.repo, 'mine', { ok: true }));
  assert.deepEqual(Object.keys(as('linux', () => readRecord(t.repo)).entries), ['mine']);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(older, 'utf8')).entries), ['theirs'], 'and it is left as it was');
  // Its own older record goes on.
  const u = tree('CaseTree'), own = path.join(process.env.SANAD_STATE_DIR, 'proof', path.basename(u.old));
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, JSON.stringify({ top: u.repo, entries: { before: { ok: true } } }));
  as('linux', () => writeEntry(u.repo, 'mine', { ok: true }));
  assert.deepEqual(Object.keys(as('linux', () => readRecord(u.repo)).entries), ['before', 'mine']);
});

// Two real trees whose names differ only in case can stand side by side only where names keep their case (Linux in CI).
fs.mkdirSync(path.join(root, 'CaseProbe'));
if (!fs.existsSync(path.join(root, 'caseprobe'))) test('[pointer] two trees whose names differ only in case each keep their own task', () => {
  const t = tree('App'), lower = repoAt(path.join(t.dir, 'app')), theirs = path.join(t.dir, 'notes-lower');
  fs.mkdirSync(theirs);
  fs.writeFileSync(t.old, pointerOf(t, t.repo));   // written by an older version
  setTaskDir(lower, theirs);
  assert.deepEqual([taskDirOf(t.repo), taskDirOf(lower)], [t.notes, theirs]);
  setTaskDir(t.repo, t.notes);
  assert.deepEqual([taskDirOf(t.repo), taskDirOf(lower)], [t.notes, theirs]);
});
