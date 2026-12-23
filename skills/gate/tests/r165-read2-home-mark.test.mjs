import './safe-env.mjs';
// 2026-12-22 (second read of 1.6.5): "An unrelated `~/sanad-walk-backup` folder older than one day gets deleted recursively."
// Six letters after the prefix were taken as the test's own folder. Now only a folder with the mark its test wrote goes.
// Everything here stands in a home folder of this test's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as home from './home-leftovers.mjs';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read2-home-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const PREFIX = 'sanad-walk-';
const old = (dir) => { const at = new Date(Date.now() - 48 * 3600 * 1000); fs.utimesSync(dir, at, at); };
/** An old folder of this name with one file in it. */
const folder = (at, name) => {
  const dir = path.join(at, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'x');
  return dir;
};

test('an old folder of someone else stays, also when its name is the prefix and six letters', () => {
  const at = fs.mkdtempSync(path.join(root, 'a-')), dir = folder(at, 'sanad-walk-backup');
  old(dir);
  assert.deepEqual(home.clearHomeLeftovers(PREFIX, at), []);
  assert.equal(fs.existsSync(path.join(dir, 'keep.txt')), true);
});

test('only the folder that holds its own mark goes: a copy under another name, another text and a folder as the mark stay', () => {
  const at = fs.mkdtempSync(path.join(root, 'b-')), own = folder(at, 'sanad-walk-aB3dE6');
  home.markHomeFolder?.(own);
  const mark = fs.readdirSync(own).find((n) => n !== 'keep.txt');
  assert.ok(mark, 'the test marks the folder it makes');
  const copy = path.join(at, 'sanad-walk-backup');
  fs.cpSync(own, copy, { recursive: true });
  const text = folder(at, 'sanad-walk-Notes1'), dirMark = folder(at, 'sanad-walk-Notes2');
  fs.writeFileSync(path.join(text, mark), 'mine');
  fs.mkdirSync(path.join(dirMark, mark));
  for (const dir of [own, copy, text, dirMark]) old(dir);
  assert.deepEqual(home.clearHomeLeftovers(PREFIX, at), ['sanad-walk-aB3dE6']);
  for (const dir of [copy, text, dirMark]) assert.equal(fs.existsSync(path.join(dir, 'keep.txt')), true, dir);
});

test('the test\'s folder is made with its mark; one the owner keeps has none and stays', (t) => {
  const at = fs.mkdtempSync(path.join(root, 'c-'));
  t.mock.method(os, 'homedir', () => at);
  assert.equal(typeof home.makeHomeFolder, 'function', 'the two tests make their folder through the helper');
  const made = home.makeHomeFolder(PREFIX), kept = home.makeHomeFolder(PREFIX, { keep: true });
  assert.deepEqual([path.dirname(made), fs.readdirSync(kept)], [at, []]);
  for (const dir of [made, kept]) old(dir);
  assert.deepEqual(home.clearHomeLeftovers(PREFIX), [path.basename(made)]);
  assert.equal(fs.existsSync(kept), true);
});

test('a removal that stops half way keeps the mark, so a later run still knows the folder', (t) => {
  const at = fs.mkdtempSync(path.join(root, 'd-')), dir = folder(at, 'sanad-walk-Held12');
  home.markHomeFolder?.(dir);
  old(dir);
  const real = fs.rmSync;
  const held = t.mock.method(fs, 'rmSync', (p, o) => {
    if (path.basename(p) === 'keep.txt') throw Object.assign(new Error('held'), { code: 'EBUSY' });
    // A recursive removal takes what it can before it stops at the held file.
    if (p === dir) { for (const n of fs.readdirSync(dir)) if (n !== 'keep.txt') real(path.join(dir, n)); throw Object.assign(new Error('held'), { code: 'EBUSY' }); }
    return real(p, o);
  });
  assert.deepEqual(home.clearHomeLeftovers(PREFIX, at), []);
  held.mock.restore();
  assert.equal(fs.readdirSync(dir).length, 2, 'the held file and the mark are both still there');
  old(dir);
  assert.deepEqual(home.clearHomeLeftovers(PREFIX, at), ['sanad-walk-Held12']);
});
