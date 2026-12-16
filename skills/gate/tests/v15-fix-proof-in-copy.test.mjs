import './safe-env.mjs';
// 2026-12-16 (Codex review PR 113, family 9: F10, F11): a proof stays inside its own repository and never overwrites the
// user's work. --cwd and every --round folder must resolve inside --repo, else nothing runs. A swapped file is put back only
// when its bytes still equal what the proof wrote; a file changed since keeps the user's version, the backup stays, the
// proof says so and ends with exit 2.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'red-proof.mjs');
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v15-fix-proof-in-copy-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const tmp = path.join(root, 'tmp');
fs.mkdirSync(tmp);
const gitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(gitConfig, ['[user]', '\tname = Fixture', '\temail = fixture@example.invalid', ''].join('\n'));
const env = {
  ...process.env, SANAD_STATE_DIR: path.join(root, 'state'), SANAD_PROJECTS_DIR: path.join(root, 'projects'), SANAD_CODEX_DIR: path.join(root, 'codex'),
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmp, TMP: tmp, TEMP: tmp,
};
const lastLine = (r) => r.stdout.trim().split(/\r?\n/).pop();

// app.cjs: 1 on main, 2 on the task (the fix). check.cjs fails its new test when app.cjs is not 2; with EDIT_WHILE_RUN it
// writes app.cjs during the old-code run, as a user saving the file while the proof runs.
let n = 0;
function repoOf() {
  const repo = path.join(root, 'repo' + (++n));
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env }).trim();
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(repo, 'check.cjs'), [
    'const fs = require("node:fs");',
    'const v = Number(/=\\s*(\\d+)/.exec(fs.readFileSync("app.cjs", "utf8"))[1]);',
    'if (v !== 2 && process.env.EDIT_WHILE_RUN) fs.writeFileSync("app.cjs", "module.exports = 3; // the user saved this\\n");',
    'if (v !== 2) { console.log(" FAIL  src/a.test.cjs > app > is two\\nAssertionError: expected 1 to be 2"); process.exit(1); }',
    'console.log("      Tests  1 passed (1)");', ''].join('\n'));
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false');
  git('add', '--all'); git('commit', '-qm', 'base');
  git('checkout', '-q', '-b', 'task');
  fs.writeFileSync(path.join(repo, 'app.cjs'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(repo, 'src', 'a.test.cjs'), "describe('app', () => {\n  it('is two', () => {});\n});\n");
  git('add', '--all'); git('commit', '-qm', 'fix');
  const run = (args, extra = {}) => spawnSync(process.execPath, [script, '--repo', repo, ...args], { encoding: 'utf8', windowsHide: true, timeout: 180000, cwd: repo, env: { ...env, ...extra } });
  return { repo, run, read: (f) => fs.readFileSync(path.join(repo, f), 'utf8') };
}
const oneRun = ['--base', 'main', '--old', 'main', '--files', 'app.cjs', '--then-green', '--strict-tests', '--parallel', '1'];

test('[F10] --cwd outside --repo is refused before anything runs', () => {
  const f = repoOf();
  const outside = fs.mkdtempSync(path.join(root, 'outside-'));
  fs.copyFileSync(path.join(f.repo, 'check.cjs'), path.join(outside, 'check.cjs'));
  for (const cwd of [outside, path.join(f.repo, '..'), path.relative(f.repo, outside)]) {
    const r = f.run([...oneRun, '--cwd', cwd, '--', process.execPath, 'check.cjs']);
    assert.equal(r.status, 2, cwd + ': ' + r.stdout + r.stderr);
    assert.match(r.stdout, /--cwd .* is not inside --repo/);
    assert.equal(lastLine(r), 'RED-PROOF: REFUSED — nothing ran');
    assert.doesNotMatch(r.stdout, /RED ✓|GREEN|backups in/);
  }
});

test('[F10] a --round folder outside --repo is refused before anything runs', () => {
  const f = repoOf();
  const round = path.join(root, `round-${n}.json`);
  fs.writeFileSync(round, JSON.stringify([{ command: [process.execPath, 'check.cjs'], cwd: '../' }]));
  const r = f.run([...oneRun, '--round', round]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /is not inside --repo/);
  assert.equal(lastLine(r), 'RED-PROOF: REFUSED — nothing ran');
  assert.doesNotMatch(r.stdout, /ROUND 1 of/);
});

test('[F11] a file the user changed while the proof ran is kept, with the backup, and the proof ends with exit 2', () => {
  const f = repoOf();
  const r = f.run([...oneRun, '--', process.execPath, 'check.cjs'], { EDIT_WHILE_RUN: '1' });
  assert.equal(f.read('app.cjs'), 'module.exports = 3; // the user saved this\n', 'the user\'s version stays');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  // Round 4 (Codex check f10): the folder ends the line and may hold a space (a temp folder with one).
  const kept = /RESTORE FAILED — .*app\.cjs.*changed while the proof ran.*backups kept in (.+)$/m.exec(r.stdout);
  assert.ok(kept, r.stdout);
  assert.equal(fs.readFileSync(path.join(kept[1], 'file-0'), 'utf8'), 'module.exports = 2;\n', 'the backup holds the version before the proof');
  // Without the edit, the same proof puts the file back and passes.
  fs.writeFileSync(path.join(f.repo, 'app.cjs'), 'module.exports = 2;\n');
  const ok = f.run([...oneRun, '--', process.execPath, 'check.cjs']);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});
