import '../../skills/gate/tests/safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// 2026-12-22 (second review of 1.6.5: "/work/App and /work/app still overwrite the same task pointer"): where file names
// keep their case, the work tree's pointer is named with the case (skills/gate/scripts/notes-dir.mjs pointerPath). The two
// hook files that read it themselves, the ready check and the push guard's taskOf, read the same file, and follow an older
// pointer under the folded name only when it is this very tree's. The system is given as linux; every file is in a temp folder.
const require = createRequire(import.meta.url);
const hooks = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { taskNotes } = require(path.join(hooks, 'lib', 'ready-check.cjs'));
const slash = (p) => p.replace(/\\/g, '/');
const tmp = slash(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sanad-r165-read2-'))));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const state = process.env.SANAD_STATE_DIR;
fs.mkdirSync(path.join(state, 'sanad-task'), { recursive: true });
for (const d of ['App/.git', 'other/.git', 'notes-mine', 'notes-theirs']) fs.mkdirSync(`${tmp}/${d}`, { recursive: true });
const top = tmp + '/App', other = tmp + '/other', mine = tmp + '/notes-mine', theirs = tmp + '/notes-theirs';
const file = (text) => path.join(state, 'sanad-task', crypto.createHash('sha1').update(text).digest('hex').slice(0, 16) + '.json');
const older = file(top.toLowerCase()), today = file(top + '/');
const save = (at, repo, notes) => fs.writeFileSync(at, JSON.stringify({ version: 1, top: top.toLowerCase(), repo, notes }));

const onLinux = (fn) => {
  const was = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...was, value: 'linux' });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', was); }
};
// The guard's own taskOf, cut out of its source and run alone: the rest of the guard is not needed to read a pointer.
const guard = fs.readFileSync(path.join(hooks, 'policy-guard.js'), 'utf8').replace(/\r\n/g, '\n');
const from = guard.indexOf('let taskKnown;\n'), end = '\n  return taskKnown;\n}\n', to = guard.indexOf(end, from);
const guardNotes = (platform) => {
  assert.ok(from > 0 && to > from, 'taskOf is found in the guard');
  return vm.runInNewContext(guard.slice(from, to + end.length) + 'taskOf().notes', { require, fs, path, gitCwd: top, cwd: top, process: { platform, env: { SANAD_STATE_DIR: state } } });
};
const read = { 'the ready check': () => onLinux(() => taskNotes(top)), 'the push guard': () => guardNotes('linux') };

for (const [name, notes] of Object.entries(read)) test(`${name}: the pointer of the tree with the other spelling is not this tree's`, () => {
  fs.rmSync(today, { force: true });
  save(older, other, theirs);
  assert.equal(notes(), '', 'an older pointer of another tree');
  save(older, top, mine);
  assert.equal(notes(), mine, 'its own older pointer is still found');
  // A new pointer of this tree, beside an older one the other tree wrote last.
  save(older, other, theirs);
  save(today, top, mine);
  assert.equal(notes(), mine);
});

// Registered on Windows only, so a run elsewhere counts no skipped test.
if (process.platform === 'win32') test('on Windows both read the pointer under the folded name, as before', () => {
  fs.rmSync(today, { force: true });
  save(older, top, mine);
  assert.deepEqual([taskNotes(top), guardNotes('win32')], [mine, mine]);
});
