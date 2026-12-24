import './safe-env.mjs';
import './neutral-git-config.mjs';
// 2026-12-22 (third read of 1.6.5): "Two starts update the same side. One adds `--server`. The other changes fix files and
// removes the server setting." The one that saves last had read the side before the other saved it, and wrote it whole.
// Everything is written under this test's own temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'sanad.mjs');
const root = String(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-read3-side-'))));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const repo = path.join(root, 'shop');
const git = (...args) => { const r = spawnSync('git', ['-C', repo, ...args], { cwd: root, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, r.stderr); };
fs.mkdirSync(path.join(repo, 'web'), { recursive: true });
git('init', '-q', '-b', 'base');
for (const f of ['a.mjs', 'b.mjs', 'web/c.mjs']) fs.writeFileSync(path.join(repo, f), 'export const x = 1;\n');
git('add', 'a.mjs', 'b.mjs', 'web/c.mjs');
git('commit', '-q', '-m', 'base');

let cases = 0;
// The side `page` after two starts of it: `late` reads task.json, waits until `early` has ended, then saves.
async function both(first, late, early) {
  const dir = path.join(root, `case-${++cases}`), notes = path.join(dir, 'notes'), flag = path.join(dir, 'read'), go = path.join(dir, 'go');
  fs.mkdirSync(dir);
  const env = { ...process.env, SANAD_STATE_DIR: path.join(dir, 'state'), CLAUDE_CODE_SESSION_ID: 'r165-read3-side' };
  const preload = path.join(dir, 'wait.mjs');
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
  const start = (node, args) => new Promise((resolve) => {
    const c = spawn(process.execPath, [...node, script, 'start', '--repo', repo, '--notes', notes, '--base', 'base', '--engine', 'claude', '--side', 'page', ...args], { cwd: dir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', (status) => resolve({ status, out }));
  });
  const made = await start([], first);
  assert.equal(made.status, 0, made.out);
  let ended = false;
  const slow = start(['--import', pathToFileURL(preload).href], late).then((r) => { ended = true; return r; });
  while (!fs.existsSync(flag) && !ended) await new Promise((r) => setTimeout(r, 10));
  const quick = await start([], early);
  fs.writeFileSync(go, '');
  const last = await slow;
  assert.deepEqual([quick.status, last.status], [0, 0], quick.out + last.out);
  return JSON.parse(fs.readFileSync(path.join(notes, 'task.json'), 'utf8')).sides;
}
const RUN = ['node', '--test', 'page.test.mjs'], OTHER = ['node', '--test', 'other.test.mjs'];

test('the start that saves last keeps what the other one gave the same side, and adds only its own flags', async () => {
  assert.deepEqual(await both(['--', ...RUN], ['--fix-files', 'a.mjs'], ['--server']), [{ name: 'page', cwd: '', testCommand: RUN, server: true, fixFiles: ['a.mjs'] }]);
  assert.deepEqual(await both(['--fix-files', 'a.mjs', '--', ...RUN], ['--server'], ['--cwd', 'web', '--fix-files', 'b.mjs', '--', ...OTHER]),
    [{ name: 'page', cwd: path.join(repo, 'web'), testCommand: OTHER, server: true, fixFiles: ['b.mjs'] }]);
});

test('what both starts give is the last one\'s', async () => {
  assert.deepEqual((await both(['--', ...RUN], ['--fix-files', 'a.mjs', '--', ...OTHER], ['--fix-files', 'b.mjs']))[0], { name: 'page', cwd: '', testCommand: OTHER, server: false, fixFiles: ['a.mjs'] });
});
