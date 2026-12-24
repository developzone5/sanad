import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (third read of 1.6.5): whose a timer folder is. A stale timer-dir.txt named an unrelated folder, and start wrote
// its record there; two starts at once took one folder; and of two older tasks that name one timer either could end it.
// Everything is written under this test's own temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requestStart, timerOf } from '../scripts/sanad-timer.mjs';

const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-timer-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
let cases = 0;
function box() {
  const dir = path.join(root, `case-${++cases}`), state = path.join(dir, 'state');
  const folder = (...names) => { const d = path.join(dir, ...names); fs.mkdirSync(d, { recursive: true }); return d; };
  folder('state');
  process.env.SANAD_STATE_DIR = state;
  const env = { ...process.env, SANAD_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: 'r165-read3' };
  const tool = (name, ...args) => spawnSync(process.execPath, [path.join(scripts, name), ...args], { cwd: dir, encoding: 'utf8', env, windowsHide: true });
  const point = (notes, timer) => fs.writeFileSync(path.join(notes, 'timer-dir.txt'), timer + '\n');
  return { dir, state, folder, tool, point };
}
const repoIn = (b) => {
  const repo = b.folder('shop');
  for (const args of [['init', '-q', '-b', 'base'], ['commit', '-q', '--allow-empty', '-m', 'base']]) {
    const r = spawnSync('git', ['-C', repo, ...args], { cwd: root, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
  }
  return repo;
};
const start = (b, repo, notes) => { const r = b.tool('sanad.mjs', 'start', '--repo', repo, '--notes', notes, '--base', 'base', '--engine', 'claude'); assert.equal(r.status, 0, r.stdout + r.stderr); };
const steps = (timer) => fs.readFileSync(path.join(timer, 'timer.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t').slice(1).join(' '));

test('a stale timer path that names an unrelated folder: start and every timer command write nothing there', () => {
  for (const held of [null, 'my own notes\n']) {
    const b = box(), notes = b.folder('notes'), other = b.folder('unrelated');
    if (held) fs.writeFileSync(path.join(other, 'notes-dir.txt'), held);
    b.point(notes, other);
    start(b, repoIn(b), notes);
    const r = b.tool('sanad-timer.mjs', 'mark', '--notes', notes, 'code');
    assert.deepEqual(fs.readdirSync(other), held ? ['notes-dir.txt'] : []);
    if (held) assert.equal(fs.readFileSync(path.join(other, 'notes-dir.txt'), 'utf8'), held);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /is no timer of this state folder .*nothing was written/);
  }
});

test('a timer of another state folder goes on when it holds marks and its own record names this task', () => {
  const b = box(), notes = b.folder('notes'), timer = b.folder('old-state', 'timers', '2026-12-21T1000-shop');
  fs.writeFileSync(path.join(timer, 'timer.tsv'), '2026-12-21T10:00:00.000Z\tstep\tcode\n');
  fs.writeFileSync(path.join(timer, 'notes-dir.txt'), notes + '\n');
  b.point(notes, timer);
  const r = b.tool('sanad-timer.mjs', 'mark', '--notes', notes, 'proof');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(steps(timer), ['step code', 'step proof']);
});

test('two starts at once in repositories of one name get a timer each, before either has saved its path', () => {
  const b = box(), now = new Date(), shops = [b.folder('a', 'shop'), b.folder('b', 'shop')], notes = [b.folder('notes-a'), b.folder('notes-b')];
  const take = (i, opts) => { process.env.CLAUDE_CODE_SESSION_ID = opts.sid; return requestStart(now, { repo: shops[i], notes: notes[i], unlessFresh: true }).dir; };
  const timers = [take(0, { sid: 'one' }), take(1, { sid: 'two' })];
  assert.notEqual(timers[0], timers[1]);
  for (const i of [0, 1]) { b.point(notes[i], timers[i]); assert.deepEqual([timerOf(notes[i]).dir, steps(timers[i]).length], [timers[i], 1]); }
  // The timer of one `request`, asked for by two starts of that session: the first one has it.
  process.env.CLAUDE_CODE_SESSION_ID = 'three';
  const asked = requestStart(now, { repo: shops[0] }).dir;
  assert.equal(take(0, { sid: 'three' }), asked);
  assert.notEqual(take(1, { sid: 'three' }), asked);
});

test('two older tasks that name one timer with no record: neither ends it, and each marks its own folder', () => {
  const b = box(), timer = b.folder('state', 'timers', '2026-12-21T1000-shop'), notes = [b.folder('notes-a'), b.folder('notes-b')];
  fs.writeFileSync(path.join(timer, 'timer.tsv'), '2026-12-21T10:00:00.000Z\tstep\tcode\n');
  b.folder('state', 'sanad-task');
  notes.forEach((n, i) => { b.point(n, timer); fs.writeFileSync(path.join(b.state, 'sanad-task', `${i}.json`), JSON.stringify({ version: 1, notes: n })); });
  for (const n of notes) {
    const r = b.tool('sanad-timer.mjs', 'end', '--notes', n);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(steps(timer), ['step code']);
    assert.match(r.stdout, /names the timer of another task/);
    assert.deepEqual(steps(n), ['step end']);
  }
  // Once only one of them names it, the timer is that task's again.
  fs.rmSync(path.join(notes[1], 'timer-dir.txt'));
  assert.equal(timerOf(notes[0]).dir, timer);
});
