// 2026-12-22 (owner, 1.6.5): the walk test and the bot-quiet test make their folder in the user's home and could leave it
// there. Each first removes its own leftovers older than one day, and nothing else. Both files are run here with a stand-in
// home folder and a name filter no test has, so only their start runs.
import './safe-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { markHomeFolder } from './home-leftovers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'r165-home-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

for (const [file, own, other] of [
  ['skills/gate/tests/real-walk.test.mjs', 'sanad-walk-', 'sanad-botquiet-'],
  ['hooks/tests/stop-gate-bot-quiet.test.mjs', 'sanad-botquiet-', 'sanad-walk-'],
]) {
  test(`${file} first removes its own folders older than one day from the home folder, and only those`, () => {
    const home = path.join(root, own + 'home');
    const make = (name, hours) => {
      const dir = path.join(home, name);
      fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'work', 'a.txt'), 'x');
      // 2026-12-22 (second read of 1.6.5): a folder goes only with the mark its test wrote in it. Every folder here has its
      // own mark, so what stays below stays for its name or its age alone.
      markHomeFolder(dir);
      const at = new Date(Date.now() - hours * 3600 * 1000);
      fs.utimesSync(dir, at, at);
      return name;
    };
    const old = [make(own + 'aB3dE6', 25), make(own + 'Zz9Yy8', 24 * 30)];
    const stay = [make(own + 'aB3dE7', 23), make(other + 'aB3dE6', 48), make(own + 'notes', 48), make(own + 'aB3dE6-copy', 48), make('my-' + own + 'aB3dE6', 48), make('sanad', 48)];
    // A file and a link with a leftover's name are not the test's folder; what the link points at stays too.
    const day = new Date(Date.now() - 48 * 3600 * 1000);
    fs.writeFileSync(path.join(home, own + 'File12'), 'x');
    fs.utimesSync(path.join(home, own + 'File12'), day, day);
    const target = path.join(root, own + 'target');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'keep.txt'), 'x');
    fs.utimesSync(target, day, day);
    fs.symlinkSync(target, path.join(home, own + 'Link12'), process.platform === 'win32' ? 'junction' : 'dir');

    const env = { ...process.env, HOME: home, USERPROFILE: home };
    for (const k of Object.keys(env)) if (/^NODE_TEST_CONTEXT$|^SANAD_WALK_/i.test(k)) delete env[k];
    const r = spawnSync(process.execPath, ['--test', '--test-name-pattern', 'no test has this name', path.join(ROOT, file)], { cwd: root, env, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const name of old) assert.equal(fs.existsSync(path.join(home, name)), false, `${name} is still there`);
    for (const name of [...stay, own + 'File12', own + 'Link12']) assert.equal(fs.existsSync(path.join(home, name)), true, `${name} was removed`);
    assert.equal(fs.existsSync(path.join(target, 'keep.txt')), true);
  });
}
